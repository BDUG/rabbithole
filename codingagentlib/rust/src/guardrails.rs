//! Host-configurable preflight checks and built-in provider-boundary redaction.
use serde_json::{Map, Value};

pub const PHASES: [&str; 5] = [
    "input",
    "model_output",
    "tool_call",
    "tool_result",
    "completion",
];
pub type Check = Box<dyn FnMut(&str, &Value, &Value) -> crate::Result<GuardrailDecision> + Send>;

pub struct Guardrail {
    pub id: String,
    pub phases: Vec<String>,
    pub check: Check,
}

impl Guardrail {
    pub fn new<F>(id: impl Into<String>, phases: Vec<String>, check: F) -> Self
    where
        F: FnMut(&str, &Value, &Value) -> crate::Result<GuardrailDecision> + Send + 'static,
    {
        Self {
            id: id.into(),
            phases,
            check: Box::new(check),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct GuardrailDecision {
    pub allowed: bool,
    pub reason: Option<String>,
}

impl GuardrailDecision {
    pub fn allow() -> Self {
        Self {
            allowed: true,
            reason: None,
        }
    }
    pub fn deny(reason: impl Into<String>) -> Self {
        Self {
            allowed: false,
            reason: Some(reason.into()),
        }
    }
}

pub fn redact_secrets(text: &str) -> String {
    let mut output = redact_private_keys(text);
    output = redact_prefixed_words(&output, "sk-", 16);
    for prefix in ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"] {
        output = redact_prefixed_words(&output, prefix, 20);
    }
    output = redact_prefixed_words(&output, "AKIA", 16);
    redact_bearer(&output)
}

fn redact_private_keys(text: &str) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("-----BEGIN ") {
        output.push_str(&rest[..start]);
        let Some(header_end) = rest[start..].find("PRIVATE KEY-----") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let begin_end = start + header_end + "PRIVATE KEY-----".len();
        let Some(end_at) = rest[begin_end..].find("-----END ") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let Some(end_end) = rest[begin_end + end_at..].find("PRIVATE KEY-----") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let end = begin_end + end_at + end_end + "PRIVATE KEY-----".len();
        output.push_str("[REDACTED]");
        rest = &rest[end..];
    }
    output.push_str(rest);
    output
}

fn redact_prefixed_words(text: &str, prefix: &str, minimum_suffix: usize) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(prefix) {
        let token_start = start + prefix.len();
        let mut token_end = token_start;
        while token_end < rest.len() {
            let byte = rest.as_bytes()[token_end];
            if byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-' {
                token_end += 1;
            } else {
                break;
            }
        }
        output.push_str(&rest[..start]);
        if token_end - token_start >= minimum_suffix {
            output.push_str("[REDACTED]");
            rest = &rest[token_end..];
        } else {
            output.push_str(&rest[start..token_start]);
            rest = &rest[token_start..];
        }
    }
    output.push_str(rest);
    output
}

fn redact_bearer(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut output = String::new();
    let mut from = 0;
    while let Some(relative) = lower[from..].find("bearer ") {
        let start = from + relative;
        let token_start = start + "bearer ".len();
        let mut token_end = token_start;
        while token_end < text.len() {
            let byte = text.as_bytes()[token_end];
            if byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-') {
                token_end += 1;
            } else {
                break;
            }
        }
        if token_end - token_start >= 16 {
            output.push_str(&text[from..token_start]);
            output.push_str("[REDACTED]");
            from = token_end;
        } else {
            output.push_str(&text[from..token_start]);
            from = token_start;
        }
        if from >= text.len() {
            return output;
        }
    }
    output.push_str(&text[from..]);
    output
}

pub fn redact_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact_secrets(text)),
        Value::Array(values) => Value::Array(values.iter().map(redact_value).collect()),
        Value::Object(values) => {
            let mut result = Map::new();
            for (key, child) in values {
                result.insert(
                    key.clone(),
                    if is_secret_field(key) && !child.is_null() {
                        Value::String("[REDACTED]".into())
                    } else {
                        redact_value(child)
                    },
                );
            }
            Value::Object(result)
        }
        _ => value.clone(),
    }
}

fn is_secret_field(key: &str) -> bool {
    let chars = key.chars().collect::<Vec<_>>();
    let mut normalized = String::new();
    for (index, ch) in chars.iter().copied().enumerate() {
        let previous = index.checked_sub(1).and_then(|at| chars.get(at)).copied();
        let next = chars.get(index + 1).copied();
        let boundary = previous.is_some_and(|before| {
            before.is_ascii_lowercase()
                || before.is_ascii_digit()
                || (before.is_ascii_uppercase()
                    && next.is_some_and(|after| after.is_ascii_lowercase()))
        });
        if ch.is_ascii_uppercase() {
            if boundary && !normalized.ends_with('_') {
                normalized.push('_');
            }
            normalized.push(ch.to_ascii_lowercase());
        } else {
            normalized.push(ch.to_ascii_lowercase());
        }
    }
    [
        "api_key",
        "access_token",
        "refresh_token",
        "id_token",
        "client_secret",
        "secret",
        "secret_key",
        "password",
        "passphrase",
        "passwd",
        "authorization",
        "private_key",
        "token",
        "credential",
        "credentials",
    ]
    .iter()
    .any(|suffix| normalized == *suffix || normalized.ends_with(&format!("_{suffix}")))
}

fn is_root_target(path: &str) -> bool {
    (!path.is_empty() && path.chars().all(|ch| ch == '/'))
        || (path.starts_with("/") && path[1..].chars().all(|ch| ch == '*'))
        || matches!(path, "~" | "$HOME" | "${HOME}")
        || (path.starts_with("~/") && path[2..].chars().all(|ch| ch == '*'))
        || (path.starts_with("$HOME/") && path[6..].chars().all(|ch| ch == '*'))
        || (path.starts_with("${HOME}/") && path[8..].chars().all(|ch| ch == '*'))
}

pub fn check_destructive_action(candidate: &Value) -> Option<(String, String)> {
    let tool = candidate["tool"].as_str()?;
    if tool != "run_command" && tool != "run_script" {
        return None;
    }
    let args = &candidate["args"];
    let mut parts = Vec::new();
    if let Some(value) = args["command"].as_str() {
        parts.push(value.to_owned());
    }
    if let Some(values) = args["args"].as_array() {
        parts.push(
            values
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v.to_string())
                })
                .collect::<Vec<_>>()
                .join(" "),
        );
    }
    for key in ["script", "code"] {
        if let Some(value) = args[key].as_str() {
            parts.push(value.to_owned());
        }
    }
    let command = parts.join(" ");
    let lower = command.to_ascii_lowercase();
    let tokens = command.split_whitespace().collect::<Vec<_>>();
    let mut index = 0;
    while index < tokens.len() {
        if tokens[index]
            .trim_matches(|c| matches!(c, ';' | '&' | '|' | '(' | ')' | '\'' | '"'))
            .rsplit('/')
            .next()
            == Some("rm")
        {
            let mut recursive = false;
            let mut force = false;
            let mut path = None;
            for item in tokens.iter().skip(index + 1).take(6) {
                let clean = item
                    .trim_matches(|c| matches!(c, ';' | '&' | '|' | '(' | ')' | '\'' | '"' | ','));
                if clean == "--recursive" {
                    recursive = true;
                } else if clean == "--force" {
                    force = true;
                } else if clean == "--" || clean.starts_with("--") {
                    continue;
                } else if clean.starts_with('-') {
                    let flags = clean[1..].to_ascii_lowercase();
                    recursive |= flags.contains('r');
                    force |= flags.contains('f');
                } else {
                    path = Some(clean);
                    break;
                }
            }
            if recursive && force && path.is_some_and(is_root_target) {
                return Some(("root_wipe".into(), tool.into()));
            }
        }
        index += 1;
    }
    let rule = if lower.contains("mkfs") || lower.contains("wipefs ") {
        Some("filesystem_format")
    } else if lower.contains("dd ") && lower.contains("of=/dev/") {
        Some("raw_disk_write")
    } else if lower.contains(":() { :|:& };") || lower.contains(":(){:|:&};") {
        Some("fork_bomb")
    } else if lower.contains("git push")
        && (lower.contains("--force") || lower.contains("-f ") || lower.ends_with("-f"))
    {
        Some("git_force_push")
    } else if lower.contains("git reset --hard") {
        Some("git_hard_reset")
    } else if lower.contains("chmod -r 777 /") {
        Some("chmod_root_777")
    } else {
        None
    }?;
    Some((rule.into(), tool.into()))
}

pub fn validate(guardrails: &[Guardrail]) -> Vec<String> {
    let mut issues = Vec::new();
    let mut ids = std::collections::BTreeSet::new();
    for guardrail in guardrails {
        if guardrail.id.is_empty()
            || guardrail.id.len() > 100
            || !guardrail.id.as_bytes()[0].is_ascii_alphabetic()
            || !guardrail
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
            || !ids.insert(&guardrail.id)
        {
            issues.push("Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens".into());
        }
        if guardrail.phases.is_empty()
            || guardrail
                .phases
                .iter()
                .any(|phase| !PHASES.contains(&phase.as_str()))
        {
            issues.push(format!("Invalid phases for guardrail {}", guardrail.id));
        }
    }
    issues
}
