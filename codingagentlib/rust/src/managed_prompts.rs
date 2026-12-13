//! Provider-neutral managed-prompt boundary. Hosts own provider clients and credentials.
use crate::{CancelHandle, Result};
use serde_json::{json, Map, Value};

pub const LANGFUSE_MAX_RESPONSE_BYTES: usize = 1024 * 1024;

fn langfuse_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}

fn langfuse_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 9
        && value.as_bytes()[0].is_ascii_digit()
        && value.as_bytes()[0] != b'0'
        && value.bytes().all(|b| b.is_ascii_digit())
}

fn langfuse_origin(base_url: &str) -> Result<String> {
    let (scheme, rest) = base_url
        .split_once("://")
        .ok_or("Langfuse base URL must be an absolute URL")?;
    let authority = rest.split('/').next().unwrap_or_default();
    let local_http = scheme == "http"
        && (authority == "localhost"
            || authority.starts_with("localhost:")
            || authority == "127.0.0.1"
            || authority.starts_with("127.0.0.1:")
            || authority == "[::1]"
            || authority.starts_with("[::1]:"));
    if scheme != "https" && !local_http {
        return Err(
            "Langfuse base URL must use HTTPS (HTTP is allowed only for localhost).".into(),
        );
    }
    if authority.is_empty()
        || authority.contains('@')
        || base_url.contains('?')
        || base_url.contains('#')
        || rest[authority.len()..].trim_matches('/') != ""
    {
        return Err("Langfuse base URL must be an origin without credentials or path.".into());
    }
    Ok(format!("{scheme}://{authority}"))
}

fn percent_encode_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn render_langfuse(value: &Value, variables: &Value) -> Result<String> {
    let mut used = Vec::<String>::new();
    let render = |text: &str, used: &mut Vec<String>| -> Result<String> {
        let mut output = String::new();
        let mut rest = text;
        while let Some(start) = rest.find("{{") {
            output.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let end = after
                .find("}}")
                .ok_or("Langfuse prompt has an unterminated variable")?;
            let name = after[..end].trim();
            if name.is_empty()
                || name.len() > 64
                || !name.as_bytes()[0].is_ascii_alphabetic() && name.as_bytes()[0] != b'_'
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            {
                return Err("Langfuse prompt contains an invalid variable name.".into());
            }
            let item = variables
                .get(name)
                .ok_or_else(|| format!("Langfuse prompt requires missing variable: {name}"))?;
            if !(item.is_string() || item.is_number() || item.is_boolean()) {
                return Err("Langfuse prompt variables must be primitive values.".into());
            }
            used.push(name.to_owned());
            output.push_str(
                item.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| item.to_string())
                    .as_str(),
            );
            rest = &after[end + 2..];
        }
        output.push_str(rest);
        Ok(output)
    };
    if let Some(text) = value.as_str() {
        return render(text, &mut used);
    }
    let messages = value
        .as_array()
        .filter(|items| items.len() <= 256)
        .ok_or("Langfuse prompt has an unsupported content shape.")?;
    let mut normalized = Vec::with_capacity(messages.len());
    for message in messages {
        let role = message["role"].as_str().unwrap_or_default();
        let content = message["content"]
            .as_str()
            .ok_or("Langfuse chat prompts must contain text content.")?;
        if !["system", "developer", "user", "assistant"].contains(&role) {
            return Err("Langfuse chat prompts contain an unsupported role.".into());
        }
        normalized.push(json!({"role":role,"content":render(content,&mut used)?}));
    }
    Ok(serde_json::to_string(&normalized)?)
}

/// Build a Langfuse prompt resolver using a host-owned HTTP callback.
///
/// The callback receives a bounded GET request and must enforce its timeout,
/// response-size limit, and redirect policy before returning `status` and JSON
/// text in `body`. Credentials remain in the host closure and are never saved.
pub fn create_langfuse_managed_prompt_adapter<'a, F>(
    base_url: &str,
    secret_key: &str,
    project_id: &str,
    timeout_ms: u64,
    transport: &'a mut F,
) -> Result<impl FnMut(Value, &CancelHandle) -> Result<Value> + 'a>
where
    F: FnMut(Value, &CancelHandle) -> Result<Value>,
{
    let origin = langfuse_origin(base_url)?;
    let secret = secret_key.to_owned();
    let project = project_id.to_owned();
    if secret.trim().is_empty()
        || secret.len() > 8192
        || secret.contains('\r')
        || secret.contains('\n')
        || !langfuse_id(&project)
        || !(100..=60000).contains(&timeout_ms)
    {
        return Err("Invalid Langfuse adapter configuration.".into());
    }
    Ok(move |request: Value, cancel: &CancelHandle| {
        if cancel.is_cancelled() {
            return Err("Langfuse prompt resolution cancelled.".into());
        }
        let prompt_id = request["promptId"].as_str().unwrap_or_default();
        if request["providerId"] != "langfuse" || !langfuse_id(prompt_id) {
            return Err(
                "Langfuse adapter requires providerId `langfuse` and a valid prompt name.".into(),
            );
        }
        let version = request.get("version").and_then(Value::as_str);
        if request.get("version").is_some() && !version.is_some_and(langfuse_version) {
            return Err(
                "Langfuse prompt versions must be positive numeric version strings.".into(),
            );
        }
        let variables = request
            .get("variables")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let variable_map = variables
            .as_object()
            .ok_or("Langfuse prompt variables must be an object.")?;
        if variable_map.len() > 64
            || variable_map.iter().any(|(key, value)| {
                key.is_empty()
                    || key.len() > 64
                    || !key.as_bytes()[0].is_ascii_alphabetic() && key.as_bytes()[0] != b'_'
                    || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    || !(value.is_string() || value.is_number() || value.is_boolean())
            })
            || serde_json::to_vec(&variables)?.len() > MAX_VARIABLE_BYTES
        {
            return Err("Langfuse prompt variables are invalid or exceed 16 KiB.".into());
        }
        let query = version
            .map(|value| format!("version={value}"))
            .unwrap_or_else(|| "label=production".into());
        let url = format!(
            "{origin}/api/public/v2/prompts/{}?{query}",
            percent_encode_segment(prompt_id)
        );
        let http_request = json!({
            "method":"GET", "url":url,
            "headers":{"authorization":format!("Bearer {secret}"),"langfuse-project-id":project,"accept":"application/json"},
            "timeoutMs":timeout_ms, "maxResponseBytes":LANGFUSE_MAX_RESPONSE_BYTES, "redirect":"error"
        });
        let response = transport(http_request, cancel)?;
        if cancel.is_cancelled() {
            return Err("Langfuse prompt resolution cancelled.".into());
        }
        if response["status"] != 200 || response["redirected"] == true {
            return Err("Langfuse prompt request failed or was redirected.".into());
        }
        let body = response["body"]
            .as_str()
            .ok_or("Langfuse transport must return JSON text in body.")?;
        if body.len() > LANGFUSE_MAX_RESPONSE_BYTES {
            return Err("Langfuse prompt response exceeds 1 MiB.".into());
        }
        let payload: Value = serde_json::from_str(body)
            .map_err(|_| "Langfuse returned an invalid prompt response.")?;
        let result_version = match payload["version"].as_u64() {
            Some(value) if value > 0 => value.to_string(),
            _ => return Err("Langfuse returned a prompt with an invalid version.".into()),
        };
        if payload["name"] != prompt_id
            || !["text", "chat"].contains(&payload["type"].as_str().unwrap_or_default())
        {
            return Err(
                "Langfuse returned a prompt with an invalid identity or content type.".into(),
            );
        }
        if version.is_some_and(|expected| expected != result_version) {
            return Err("Langfuse returned a different requested prompt version.".into());
        }
        let rendered = render_langfuse(&payload["prompt"], &variables)?;
        Ok(
            json!({"providerId":"langfuse","promptId":prompt_id,"version":result_version,"text":rendered}),
        )
    })
}

const LANGSMITH_MAX_RESPONSE_BYTES: usize = 1024 * 1024;
pub const PROMPTLAYER_MAX_RESPONSE_BYTES: usize = 1024 * 1024;

fn promptlayer_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}

/// Build a PromptLayer prompt-template resolver using a host-owned HTTP callback.
/// The callback must enforce the timeout, response cap, and redirect rejection.
pub fn create_promptlayer_managed_prompt_adapter<'a, F>(
    base_url: &str,
    api_key: &str,
    provider: &str,
    timeout_ms: u64,
    transport: &'a mut F,
) -> Result<impl FnMut(Value, &CancelHandle) -> Result<Value> + 'a>
where
    F: FnMut(Value, &CancelHandle) -> Result<Value>,
{
    let origin = langsmith_origin(base_url)?;
    if api_key.trim().is_empty()
        || api_key.len() > 8192
        || api_key.contains('\r')
        || api_key.contains('\n')
        || !["openai", "anthropic"].contains(&provider)
        || !(100..=60000).contains(&timeout_ms)
    {
        return Err("Invalid PromptLayer adapter configuration.".into());
    }
    let key = api_key.to_owned();
    let selected_provider = provider.to_owned();
    Ok(move |request: Value, cancel: &CancelHandle| {
        if cancel.is_cancelled() {
            return Err("PromptLayer prompt resolution cancelled.".into());
        }
        let prompt_id = request["promptId"]
            .as_str()
            .ok_or("PromptLayer promptId is invalid.")?;
        if request["providerId"] != "promptlayer" || !promptlayer_id(prompt_id) {
            return Err(
                "PromptLayer adapter requires providerId `promptlayer` and a valid identifier."
                    .into(),
            );
        }
        let variables = request
            .get("variables")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let vars = variables
            .as_object()
            .ok_or("PromptLayer variables must be an object.")?;
        if vars.len() > 64
            || vars.iter().any(|(name, value)| {
                !valid_prompt_variable(name)
                    || !(value.is_string() || value.is_number() || value.is_boolean())
            })
            || serde_json::to_vec(&variables)?.len() > MAX_VARIABLE_BYTES
        {
            return Err("PromptLayer variables must be bounded primitive values.".into());
        }
        let mut input_variables = Map::new();
        for (name, value) in vars {
            input_variables.insert(
                name.clone(),
                json!(value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string())),
            );
        }
        let requested_version = request.get("version").and_then(Value::as_str);
        if request.get("version").is_some() && !requested_version.is_some_and(langfuse_version) {
            return Err("PromptLayer versions must be positive numeric version strings.".into());
        }
        let mut body = json!({"provider":selected_provider,"input_variables":input_variables});
        if let Some(version) = requested_version {
            body["version"] = json!(version.parse::<u64>()?);
        }
        let encoded_body = serde_json::to_string(&body)?;
        let http_request = json!({"method":"POST","url":format!("{origin}/prompt-templates/{}",percent_encode_segment(prompt_id)),"headers":{"x-api-key":key,"content-type":"application/json","accept":"application/json"},"body":encoded_body,"timeoutMs":timeout_ms,"maxResponseBytes":PROMPTLAYER_MAX_RESPONSE_BYTES,"redirect":"error"});
        let response = transport(http_request, cancel)?;
        if cancel.is_cancelled() {
            return Err("PromptLayer prompt resolution cancelled.".into());
        }
        if response["status"] != 200 || response["redirected"] == true {
            return Err("PromptLayer prompt request failed or was redirected.".into());
        }
        let raw = response["body"]
            .as_str()
            .ok_or("PromptLayer transport must return JSON text in body.")?;
        if raw.len() > PROMPTLAYER_MAX_RESPONSE_BYTES {
            return Err("PromptLayer response exceeds 1 MiB.".into());
        }
        let payload: Value =
            serde_json::from_str(raw).map_err(|_| "PromptLayer returned invalid JSON.")?;
        let actual_version = payload["version"]
            .as_u64()
            .filter(|v| *v > 0)
            .ok_or("PromptLayer returned an invalid version.")?
            .to_string();
        let identity_ok = if langfuse_version(prompt_id) {
            payload["id"].as_u64() == prompt_id.parse::<u64>().ok()
        } else {
            payload["prompt_name"].as_str() == Some(prompt_id)
        };
        if !identity_ok || !payload["llm_kwargs"].is_object() {
            return Err("PromptLayer returned an invalid identity or prompt.".into());
        }
        if requested_version.is_some_and(|version| version != actual_version) {
            return Err("PromptLayer returned a different requested version.".into());
        }
        let kwargs = &payload["llm_kwargs"];
        let text = if let Some(prompt) = kwargs["prompt"].as_str() {
            prompt.to_owned()
        } else {
            let messages = kwargs["messages"]
                .as_array()
                .filter(|items| !items.is_empty() && items.len() <= 256)
                .ok_or("PromptLayer returned an unsupported prompt shape.")?;
            let mut normalized = Vec::new();
            if let Some(system) = kwargs["system"].as_str() {
                normalized.push(json!({"role":"system","content":system}));
            }
            for message in messages {
                let role = message["role"]
                    .as_str()
                    .filter(|role| ["system", "developer", "user", "assistant"].contains(role))
                    .ok_or("PromptLayer chat prompt has an unsupported role.")?;
                let content = message["content"]
                    .as_str()
                    .ok_or("PromptLayer chat prompt content must be text.")?;
                normalized.push(json!({"role":role,"content":content}));
            }
            serde_json::to_string(&normalized)?
        };
        if text.len() > MAX_TEXT_BYTES {
            return Err("PromptLayer resolved prompt exceeds 256 KiB.".into());
        }
        Ok(
            json!({"providerId":"promptlayer","promptId":prompt_id,"version":actual_version,"text":text}),
        )
    })
}

fn langsmith_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn langsmith_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn langsmith_origin(base_url: &str) -> Result<String> {
    let (scheme, rest) = base_url
        .split_once("://")
        .ok_or("LangSmith base URL must be an absolute URL")?;
    let authority = rest.split('/').next().unwrap_or_default();
    if scheme != "https"
        || authority.is_empty()
        || authority.contains('@')
        || base_url.contains('?')
        || base_url.contains('#')
        || rest[authority.len()..].trim_matches('/') != ""
    {
        return Err(
            "LangSmith base URL must be an HTTPS origin without credentials or path.".into(),
        );
    }
    Ok(format!("https://{authority}"))
}

fn langsmith_segment(value: &str) -> String {
    let mut output = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            output.push(byte as char);
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
    }
    output
}

fn valid_prompt_variable(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

fn langsmith_substitute(template: &str, format: &str, variables: &Value) -> Result<String> {
    if format != "f-string" && format != "mustache" {
        return Err("LangSmith prompt uses an unsupported template format.".into());
    }
    let bytes = template.as_bytes();
    let mut output = String::with_capacity(template.len());
    let mut index = 0;
    while index < bytes.len() {
        let open = if format == "mustache" {
            bytes[index..].starts_with(b"{{")
        } else {
            bytes[index] == b'{'
        };
        if !open {
            let ch = template[index..]
                .chars()
                .next()
                .ok_or("Invalid LangSmith template text.")?;
            output.push(ch);
            index += ch.len_utf8();
            continue;
        }
        if format == "f-string" && bytes[index..].starts_with(b"{{") {
            output.push('{');
            index += 2;
            continue;
        }
        if format == "f-string" && bytes[index..].starts_with(b"}}") {
            output.push('}');
            index += 2;
            continue;
        }
        let prefix = if format == "mustache" { 2 } else { 1 };
        let body_start = index + prefix;
        let closing = if format == "mustache" { "}}" } else { "}" };
        let relative_end = template[body_start..]
            .find(closing)
            .ok_or("LangSmith prompt has an unterminated variable.")?;
        let mut name = template[body_start..body_start + relative_end].trim();
        if format == "f-string" && name.ends_with('}') {
            name = name.trim_end_matches('}');
        }
        if !valid_prompt_variable(name) {
            output.push('{');
            index += 1;
            continue;
        }
        let item = variables
            .get(name)
            .ok_or_else(|| format!("LangSmith prompt requires missing variable: {name}"))?;
        if !(item.is_string() || item.is_number() || item.is_boolean()) {
            return Err("LangSmith prompt variables must be primitive values.".into());
        }
        output.push_str(
            item.as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| item.to_string())
                .as_str(),
        );
        index = body_start + relative_end + closing.len();
    }
    Ok(output)
}

fn langsmith_template(kwargs: &Value, variables: &Value) -> Result<String> {
    let declared = kwargs
        .get("input_variables")
        .and_then(Value::as_array)
        .ok_or("LangSmith prompt has invalid declared input variables.")?;
    if declared.len() > 64
        || declared.iter().any(|key| {
            key.as_str()
                .is_none_or(|key| !valid_prompt_variable(key) || variables.get(key).is_none())
        })
    {
        return Err("LangSmith prompt has missing or invalid declared input variables.".into());
    }
    let template = kwargs
        .get("template")
        .and_then(Value::as_str)
        .ok_or("LangSmith prompt has an invalid template.")?;
    let format = kwargs
        .get("template_format")
        .and_then(Value::as_str)
        .unwrap_or("f-string");
    langsmith_substitute(template, format, variables)
}

fn langsmith_constructor<'a>(value: &'a Value) -> Result<(&'a str, &'a Value)> {
    if value["type"] != "constructor"
        || value["id"].as_array().is_none_or(Vec::is_empty)
        || !value["kwargs"].is_object()
    {
        return Err("LangSmith prompt manifest has an unsupported structure.".into());
    }
    Ok((
        value["id"]
            .as_array()
            .unwrap()
            .last()
            .and_then(Value::as_str)
            .ok_or("LangSmith prompt manifest has an invalid constructor.")?,
        &value["kwargs"],
    ))
}

fn extract_langsmith_prompt(manifest: &Value, variables: &Value) -> Result<String> {
    let (kind, kwargs) = langsmith_constructor(manifest)?;
    if kind == "RunnableSequence" {
        return extract_langsmith_prompt(
            kwargs
                .get("first")
                .ok_or("LangSmith runnable has no prompt component.")?,
            variables,
        );
    }
    if kind == "PromptTemplate" {
        return langsmith_template(kwargs, variables);
    }
    if kind != "ChatPromptTemplate" {
        return Err("LangSmith manifest is not a supported text or chat prompt.".into());
    }
    let messages = kwargs
        .get("messages")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty() && items.len() <= 256)
        .ok_or("LangSmith chat prompt must contain 1..256 messages.")?;
    let mut normalized = Vec::with_capacity(messages.len());
    for item in messages {
        let (message_kind, message_kwargs) = langsmith_constructor(item)?;
        let role = match message_kind {
            "SystemMessagePromptTemplate" => "system",
            "HumanMessagePromptTemplate" => "user",
            "AIMessagePromptTemplate" => "assistant",
            "ChatMessagePromptTemplate" => message_kwargs
                .get("role")
                .and_then(Value::as_str)
                .filter(|role| ["system", "developer", "user", "assistant"].contains(role))
                .ok_or("LangSmith chat prompt has an unsupported role.")?,
            _ => return Err("LangSmith chat prompt contains an unsupported message type.".into()),
        };
        let content = match message_kwargs.get("prompt") {
            Some(Value::String(text)) => text.clone(),
            Some(value) => {
                let (inner, inner_kwargs) = langsmith_constructor(value)?;
                if inner != "PromptTemplate" {
                    return Err("LangSmith chat message has unsupported content.".into());
                }
                langsmith_template(inner_kwargs, variables)?
            }
            None => return Err("LangSmith chat message has no content.".into()),
        };
        normalized.push(json!({"role":role,"content":content}));
    }
    Ok(serde_json::to_string(&normalized)?)
}

/// Build a LangSmith prompt resolver over a bounded host HTTP callback.
///
/// The callback must enforce timeout, response size, and redirect controls. The
/// adapter reads supported prompt templates from inert JSON and never invokes
/// LangChain deserialization or model constructors.
pub fn create_langsmith_managed_prompt_adapter<'a, F>(
    base_url: &str,
    api_key: &str,
    timeout_ms: u64,
    transport: &'a mut F,
) -> Result<impl FnMut(Value, &CancelHandle) -> Result<Value> + 'a>
where
    F: FnMut(Value, &CancelHandle) -> Result<Value>,
{
    let origin = langsmith_origin(base_url)?;
    if api_key.trim().is_empty()
        || api_key.len() > 8192
        || api_key.contains('\r')
        || api_key.contains('\n')
        || !(100..=60000).contains(&timeout_ms)
    {
        return Err("Invalid LangSmith adapter configuration.".into());
    }
    let key = api_key.to_owned();
    Ok(move |request: Value, cancel: &CancelHandle| {
        if cancel.is_cancelled() {
            return Err("LangSmith prompt resolution cancelled.".into());
        }
        if request["providerId"] != "langsmith" {
            return Err("LangSmith adapter requires providerId `langsmith`.".into());
        }
        let prompt_id = request["promptId"]
            .as_str()
            .ok_or("LangSmith promptId must be owner/name.")?;
        let parts = prompt_id.split('/').collect::<Vec<_>>();
        if parts.len() != 2 || parts.iter().any(|part| !langsmith_name(part)) {
            return Err(
                "LangSmith promptId must be owner/name using safe identifier characters.".into(),
            );
        }
        let variables = request
            .get("variables")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let variable_map = variables
            .as_object()
            .ok_or("LangSmith variables must be an object.")?;
        if variable_map.len() > 64
            || variable_map.iter().any(|(name, value)| {
                !valid_prompt_variable(name)
                    || !(value.is_string() || value.is_number() || value.is_boolean())
            })
            || serde_json::to_vec(&variables)?.len() > MAX_VARIABLE_BYTES
        {
            return Err("LangSmith variables must be bounded primitive values.".into());
        }
        let mut version = request
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("latest")
            .to_owned();
        if !langsmith_version(&version) {
            return Err("LangSmith version must be latest, a commit hash, or a tag.".into());
        }
        let base_path = format!(
            "{}/commits/{}/{}",
            origin,
            langsmith_segment(parts[0]),
            langsmith_segment(parts[1])
        );
        let call = |transport: &mut F, url: String, cancel: &CancelHandle| -> Result<Value> {
            if cancel.is_cancelled() {
                return Err("LangSmith prompt resolution cancelled.".into());
            }
            let response = transport(
                json!({"method":"GET","url":url,"headers":{"x-api-key":key,"accept":"application/json"},"timeoutMs":timeout_ms,"maxResponseBytes":LANGSMITH_MAX_RESPONSE_BYTES,"redirect":"error"}),
                cancel,
            )?;
            if cancel.is_cancelled() {
                return Err("LangSmith prompt resolution cancelled.".into());
            }
            if response["status"] != 200 || response["redirected"] == true {
                return Err("LangSmith prompt request failed or was redirected.".into());
            }
            let body = response["body"]
                .as_str()
                .ok_or("LangSmith transport must return JSON text in body.")?;
            if body.len() > LANGSMITH_MAX_RESPONSE_BYTES {
                return Err("LangSmith response exceeds 1 MiB.".into());
            }
            serde_json::from_str(body).map_err(|_| "LangSmith returned invalid JSON.".into())
        };
        if version == "latest" {
            let listing = call(transport, format!("{base_path}/?limit=1&offset=0"), cancel)?;
            version = listing["commits"][0]["commit_hash"]
                .as_str()
                .ok_or("LangSmith returned no usable prompt commit.")?
                .to_owned();
            if !langsmith_version(&version) || version == "latest" {
                return Err("LangSmith returned no usable prompt commit.".into());
            }
        }
        let payload = call(
            transport,
            format!("{base_path}/{}", langsmith_segment(&version)),
            cancel,
        )?;
        if payload
            .get("owner")
            .and_then(Value::as_str)
            .is_some_and(|owner| owner != parts[0])
            || payload
                .get("repo")
                .and_then(Value::as_str)
                .is_some_and(|repo| repo != parts[1])
            || payload["commit_hash"].as_str() != Some(version.as_str())
            || !payload["manifest"].is_object()
        {
            return Err(
                "LangSmith returned a prompt with a different identity or invalid manifest.".into(),
            );
        }
        let text = extract_langsmith_prompt(&payload["manifest"], &variables)?;
        if text.len() > MAX_TEXT_BYTES {
            return Err("LangSmith rendered prompt exceeds 256 KiB.".into());
        }
        Ok(json!({"providerId":"langsmith","promptId":prompt_id,"version":version,"text":text}))
    })
}

pub const FORMAT: &str = "codingagentlib/managed-prompt-v1";
pub const MAX_TEXT_BYTES: usize = 256 * 1024;
pub const MAX_VARIABLE_BYTES: usize = 16 * 1024;

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}

fn request(value: &Value) -> Result<(Value, Vec<String>)> {
    let provider = value["providerId"].as_str().unwrap_or_default();
    let prompt = value["promptId"].as_str().unwrap_or_default();
    let valid_prompt = if provider == "langsmith" {
        let parts = prompt.split('/').collect::<Vec<_>>();
        parts.len() == 2 && parts.iter().all(|part| langsmith_name(part))
    } else {
        valid_id(prompt)
    };
    if !valid_id(provider) || !valid_prompt {
        return Err("Managed prompt reference requires providerId and promptId.".into());
    }
    let version = value.get("version").and_then(Value::as_str);
    if value.get("version").is_some() && version.is_none()
        || version.is_some_and(|v| v.is_empty() || v.len() > 120)
    {
        return Err(
            "Managed prompt version must be a non-empty string up to 120 characters.".into(),
        );
    }
    let variables = value.get("variables").cloned().unwrap_or_else(|| json!({}));
    let object = variables
        .as_object()
        .ok_or("Managed prompt variables must be an object.")?;
    if object.len() > 64
        || object.iter().any(|(key, item)| {
            key.is_empty()
                || key.len() > 64
                || !key.as_bytes()[0].is_ascii_alphabetic() && key.as_bytes()[0] != b'_'
                || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                || !(item.is_string() || item.is_number() || item.is_boolean())
        })
    {
        return Err("Managed prompt variable names or values are invalid.".into());
    }
    let encoded = serde_json::to_vec(&variables)?;
    if encoded.len() > MAX_VARIABLE_BYTES {
        return Err("Managed prompt variables exceed 16 KiB.".into());
    }
    let mut names = object.keys().cloned().collect::<Vec<_>>();
    names.sort();
    let mut normalized = Map::new();
    normalized.insert("format".into(), json!(FORMAT));
    normalized.insert("providerId".into(), json!(provider));
    normalized.insert("promptId".into(), json!(prompt));
    if let Some(version) = version {
        normalized.insert("version".into(), json!(version));
    }
    normalized.insert("variables".into(), variables);
    Ok((Value::Object(normalized), names))
}

/// Resolve one pinned managed prompt through a host callback; no network or auth is built in.
pub fn resolve_managed_prompt<F>(
    adapter: &mut F,
    reference: &Value,
    cancel: &CancelHandle,
) -> Result<Value>
where
    F: FnMut(Value, &CancelHandle) -> Result<Value>,
{
    if cancel.is_cancelled() {
        return Err("Managed prompt resolution cancelled.".into());
    }
    let (request, names) = request(reference)?;
    let result = adapter(request.clone(), cancel)?;
    if cancel.is_cancelled() {
        return Err("Managed prompt resolution cancelled.".into());
    }
    if result["providerId"] != request["providerId"]
        || result["promptId"] != request["promptId"]
        || !result["version"]
            .as_str()
            .is_some_and(|v| !v.is_empty() && v.len() <= 120)
        || !result["text"]
            .as_str()
            .is_some_and(|v| v.len() <= MAX_TEXT_BYTES)
    {
        return Err("Managed-prompt adapter returned an invalid or oversized result.".into());
    }
    if request.get("version").is_some() && result["version"] != request["version"] {
        return Err("Managed-prompt adapter returned a different requested version.".into());
    }
    Ok(
        json!({"format":FORMAT,"providerId":request["providerId"],"promptId":request["promptId"],"version":result["version"],"text":result["text"],"variablesApplied":names}),
    )
}
