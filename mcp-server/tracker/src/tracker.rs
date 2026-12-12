use serde_json::{json, Value};
use std::{io::Read, net::IpAddr, time::Duration};
use url::Url;

const MAX_RESPONSE_BYTES: usize = 1_000_000;

fn str_value<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn field<'a>(value: &'a Value, key: &str, label: &str, max: usize) -> Result<&'a str, String> {
    let text = str_value(value, key).trim();
    if text.is_empty() || text.chars().count() > max {
        return Err(format!("{label} is required (maximum {max} characters)."));
    }
    Ok(text)
}

fn clean_token(value: &Value) -> Result<&str, String> {
    let token = field(value, "token", "Access token", 4000)?;
    if token.bytes().any(|byte| byte <= 32 || byte == 127) {
        return Err("Access token must not contain whitespace or control characters.".into());
    }
    Ok(token)
}

fn base_url(provider: &str, value: &Value) -> Result<String, String> {
    let default = match provider {
        "github" | "github_projects" => "https://api.github.com",
        "gitlab" => "https://gitlab.com",
        "linear" => "https://api.linear.app",
        "shortcut" => "https://api.app.shortcut.com",
        "plane" => "https://api.plane.so",
        "taiga" => "https://api.taiga.io",
        _ => "",
    };
    let supplied = str_value(value, "baseUrl");
    let base = if supplied.trim().is_empty() {
        default
    } else {
        supplied.trim()
    };
    if base.is_empty() {
        return Err("Enter the tracker HTTPS base URL.".into());
    }
    if base.len() > 1000 {
        return Err("Tracker base URL exceeds 1000 characters.".into());
    }
    let parsed = Url::parse(base).map_err(|_| "Use a valid tracker HTTPS base URL.".to_owned())?;
    let host = parsed.host_str().unwrap_or_default();
    let loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false);
    if !matches!(parsed.scheme(), "https") && !(parsed.scheme() == "http" && loopback) {
        return Err("Tracker URLs must use HTTPS, except loopback instances.".into());
    }
    if parsed.username() != ""
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.host_str().is_none()
    {
        return Err("Use a tracker HTTPS base URL without credentials, query, or fragment.".into());
    }
    Ok(base.trim_end_matches('/').to_owned())
}

fn url(base: &str, path: &str) -> String {
    format!("{}{}", base.trim_end_matches('/'), path)
}

fn path_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn request(
    method: &str,
    target: &str,
    headers: &[(&str, String)],
    body: Option<&Value>,
    content_type: Option<&str>,
) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(25))
        .timeout_write(Duration::from_secs(25))
        .build();
    let mut call = agent.request(method, target);
    for (name, value) in headers {
        call = call.set(name, value);
    }
    if let Some(content_type) = content_type {
        call = call.set("Content-Type", content_type);
    }
    let result = if let Some(body) = body {
        let payload = serde_json::to_string(body)
            .map_err(|_| "Could not encode tracker request.".to_owned())?;
        call.send_string(&payload)
    } else {
        call.call()
    };
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => {
            return Err(format!("Tracker rejected the request (HTTP {status}). Check credentials, project access, and required fields."));
        }
        Err(ureq::Error::Transport(_)) => {
            return Err("Could not reach the tracker or the request timed out. Check the URL and connection; an interrupted write may have reached the service.".into());
        }
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the tracker response.".to_owned())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("Tracker response exceeded 1 MB.".into());
    }
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).map_err(|_| "Tracker returned an invalid response.".to_owned())
}

fn json_headers(token: &str) -> Vec<(&'static str, String)> {
    vec![
        ("Accept", "application/json".into()),
        ("Authorization", format!("Bearer {token}")),
    ]
}

fn basic_header(user: &str, token: &str) -> String {
    let raw = format!("{user}:{token}");
    format!("Basic {}", base64(&raw))
}

fn base64(input: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes = input.as_bytes();
    let mut result = String::new();
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as u32;
        let b = chunk.get(1).copied().unwrap_or(0) as u32;
        let c = chunk.get(2).copied().unwrap_or(0) as u32;
        let bits = (a << 16) | (b << 8) | c;
        result.push(TABLE[((bits >> 18) & 63) as usize] as char);
        result.push(TABLE[((bits >> 12) & 63) as usize] as char);
        result.push(if chunk.len() > 1 {
            TABLE[((bits >> 6) & 63) as usize] as char
        } else {
            '='
        });
        result.push(if chunk.len() > 2 {
            TABLE[(bits & 63) as usize] as char
        } else {
            '='
        });
    }
    result
}

fn graph_url(base: &str) -> String {
    if let Some(prefix) = base.strip_suffix("/api/v3") {
        url(prefix, "/api/graphql")
    } else {
        url(base, "/graphql")
    }
}

fn graphql(base: &str, token: &str, query: &str, variables: Value) -> Result<Value, String> {
    let headers = vec![
        ("Accept", "application/json".into()),
        ("Authorization", format!("Bearer {token}")),
        ("User-Agent", "suite-tracker-mcp".into()),
    ];
    let result = request(
        "POST",
        &graph_url(base),
        &headers,
        Some(&json!({"query":query,"variables":variables})),
        Some("application/json"),
    )?;
    if result
        .get("errors")
        .and_then(Value::as_array)
        .is_some_and(|errors| !errors.is_empty())
    {
        return Err("Tracker GraphQL request failed. Check IDs and token permissions.".into());
    }
    Ok(result)
}

fn issue_data(args: &Value) -> Result<(String, String), String> {
    let issue = args
        .get("issue")
        .and_then(Value::as_object)
        .ok_or_else(|| "Select an issue to send.".to_owned())?;
    let title = issue.get("summary").and_then(Value::as_str).unwrap_or("");
    let description = issue
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("");
    if title.trim().is_empty() || title.chars().count() > 240 || description.chars().count() > 8000
    {
        return Err("Issue title or description is invalid.".into());
    }
    Ok((title.trim().to_owned(), description.to_owned()))
}

fn jira_description(version: &str, description: &str) -> Option<Value> {
    if version == "3" {
        (!description.is_empty()).then(|| json!({"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":description}]}]}))
    } else if description.is_empty() {
        None
    } else {
        Some(Value::String(description.to_owned()))
    }
}

fn github_repo(target: &str) -> Result<(), String> {
    let parts: Vec<&str> = target.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            part.is_empty()
                || *part == "."
                || *part == ".."
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
    {
        Err("Use owner/repository for GitHub.".into())
    } else {
        Ok(())
    }
}

fn issue_link(
    provider: &str,
    remote_id: &Value,
    remote_key: &Value,
    remote_url: &Value,
    base: &str,
    target: &str,
    workspace: &str,
    project_id: &str,
    jira_version: &str,
    jira_user: &str,
) -> Result<Value, String> {
    let id = stringify(remote_id);
    let key = stringify(remote_key);
    if id.is_empty() || key.is_empty() || id.len() > 200 || key.len() > 200 {
        return Err("Tracker returned an invalid issue identifier.".into());
    }
    let safe_url = safe_remote_url(remote_url.as_str().unwrap_or_default()).unwrap_or_default();
    let mut link = json!({
        "provider":provider,"id":id,"remoteKey":key,"url":safe_url,
        "baseUrl":base,"target":target,"workspace":workspace,"projectId":project_id
    });
    if provider == "jira" {
        link["jiraVersion"] = json!(jira_version);
        link["jiraUser"] = json!(jira_user);
    }
    Ok(link)
}

fn stringify(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        Value::Number(value) => value.to_string(),
        _ => String::new(),
    }
}

fn safe_remote_url(value: &str) -> Option<String> {
    let parsed = Url::parse(value).ok()?;
    let host = parsed.host_str()?;
    let loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false);
    let safe = parsed.scheme() == "https" || (parsed.scheme() == "http" && loopback);
    if !safe
        || parsed.username() != ""
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }
    Some(value.chars().take(1000).collect())
}

fn provider_issue_url(provider: &str, base: &str, remote_key: &str) -> String {
    match provider {
        "jira" => url(base, &format!("/browse/{remote_key}")),
        "redmine" => url(base, &format!("/issues/{remote_key}")),
        _ => String::new(),
    }
}

fn create_issue(args: &Value) -> Result<Value, String> {
    let provider = field(args, "provider", "Tracker provider", 40)?;
    let base = base_url(provider, args)?;
    let token = clean_token(args)?;
    let (title, description) = issue_data(args)?;
    let mut target = str_value(args, "target").trim().to_owned();
    let workspace = str_value(args, "workspace").trim();
    let project_id = str_value(args, "projectId").trim();
    let mut headers: Vec<(&str, String)> = Vec::new();
    let request_url;
    let body;
    let method = "POST";
    let mut content_type = "application/json";
    let mut jira_version = "3".to_owned();
    let jira_user = str_value(args, "jiraUser").trim().to_owned();

    match provider {
        "jira" => {
            target = field(args, "target", "Jira project key", 500)?.to_owned();
            if !target
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                || target.is_empty()
                || target.len() > 40
                || !target.as_bytes()[0].is_ascii_uppercase()
            {
                return Err("Use a Jira project key such as PROJ.".into());
            }
            jira_version = if str_value(args, "jiraVersion").is_empty() {
                "3".into()
            } else {
                str_value(args, "jiraVersion").to_owned()
            };
            if !["2", "3"].contains(&jira_version.as_str()) {
                return Err("Jira REST version must be 2 or 3.".into());
            }
            if jira_user.len() > 320 || jira_user.bytes().any(|b| b <= 32 || b == 127) {
                return Err("Jira email/user is invalid.".into());
            }
            if jira_version == "3" && jira_user.is_empty() {
                return Err(
                    "Jira Cloud API v3 requires the account email used with the API token.".into(),
                );
            }
            headers.push((
                "Authorization",
                if jira_user.is_empty() {
                    format!("Bearer {token}")
                } else {
                    basic_header(&jira_user, token)
                },
            ));
            let mut fields = json!({"project":{"key":target},"summary":title,"issuetype":{"name":if str_value(args,"issueType").is_empty(){"Task"}else{str_value(args,"issueType")}}});
            if let Some(description) = jira_description(&jira_version, &description) {
                fields["description"] = description;
            }
            body = json!({"fields":fields});
            request_url = url(&base, &format!("/rest/api/{jira_version}/issue"));
        }
        "github" | "github_projects" => {
            target = field(args, "target", "GitHub repository", 500)?.to_owned();
            github_repo(&target)?;
            headers = vec![
                ("Authorization", format!("Bearer {token}")),
                ("X-GitHub-Api-Version", "2022-11-28".into()),
                ("User-Agent", "suite-tracker-mcp".into()),
            ];
            body = json!({"title":title,"body":description});
            request_url = url(&base, &format!("/repos/{target}/issues"));
        }
        "gitlab" => {
            target = field(args, "target", "GitLab project", 500)?.to_owned();
            headers.push(("PRIVATE-TOKEN", token.to_owned()));
            body = json!({"title":title,"description":description});
            request_url = url(
                &base,
                &format!("/api/v4/projects/{}/issues", path_segment(&target)),
            );
        }
        "linear" => {
            target = field(args, "target", "Linear team ID", 500)?.to_owned();
            headers.push(("Authorization", token.to_owned()));
            body = json!({"query":"mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }","variables":{"input":{"teamId":target,"title":title,"description":description}}});
            request_url = url(&base, "/graphql");
        }
        "shortcut" => {
            target = field(args, "target", "Shortcut project ID", 200)?.to_owned();
            if !target.bytes().all(|b| b.is_ascii_digit()) {
                return Err("Shortcut project ID must be numeric.".into());
            }
            headers.push(("Shortcut-Token", token.to_owned()));
            body = json!({"project_id":target.parse::<u64>().map_err(|_|"Shortcut project ID is invalid.")?,"name":title,"description":description,"story_type":"feature"});
            request_url = url(&base, "/api/v3/stories");
        }
        "azure_devops" => {
            target = field(args, "target", "Azure DevOps project", 200)?.to_owned();
            headers.push(("Authorization", basic_header("", token)));
            content_type = "application/json-patch+json";
            let work_type = if str_value(args, "issueType").is_empty() {
                "Task"
            } else {
                str_value(args, "issueType")
            };
            body = json!([
                {"op":"add","path":"/fields/System.Title","value":title},
                {"op":"add","path":"/fields/System.Description","value":description}
            ]);
            request_url = url(
                &base,
                &format!(
                    "/{}/_apis/wit/workitems/${}?api-version=7.1",
                    path_segment(&target),
                    path_segment(work_type)
                ),
            );
        }
        "youtrack" => {
            let project = field(args, "projectId", "YouTrack project ID", 200)?;
            headers = json_headers(token);
            body = json!({"project":{"id":project},"summary":title,"description":description});
            request_url = url(&base, "/api/issues?fields=id,idReadable,url");
        }
        "plane" => {
            target = field(args, "target", "Plane project ID", 200)?.to_owned();
            let workspace = field(args, "workspace", "Plane workspace slug", 200)?;
            headers.push(("X-API-Key", token.to_owned()));
            body = json!({"name":title,"description":description,"priority":"medium"});
            request_url = url(
                &base,
                &format!(
                    "/api/v1/workspaces/{}/projects/{}/work-items/",
                    path_segment(workspace),
                    path_segment(&target)
                ),
            );
        }
        "openproject" => {
            let project = field(args, "projectId", "OpenProject project ID", 200)?;
            headers = vec![
                ("Authorization", basic_header("apikey", token)),
                ("Accept", "application/hal+json".into()),
            ];
            body = json!({"subject":title,"description":{"raw":description},"_links":{"project":{"href":format!("/api/v3/projects/{}",path_segment(project))}}});
            request_url = url(&base, "/api/v3/work_packages");
        }
        "redmine" => {
            target = field(args, "target", "Redmine project ID", 500)?.to_owned();
            headers.push(("X-Redmine-API-Key", token.to_owned()));
            body = json!({"issue":{"project_id":target,"subject":title,"description":description}});
            request_url = url(&base, "/issues.json");
        }
        "taiga" => {
            let project = field(args, "projectId", "Taiga project ID", 200)?.to_owned();
            let project = project
                .parse::<u64>()
                .map_err(|_| "Taiga project ID must be numeric.")?;
            headers = json_headers(token);
            body = json!({"project":project,"subject":title,"description":description});
            request_url = url(&base, "/api/v1/issues");
        }
        _ => return Err("Choose a supported tracker.".into()),
    }

    let result = request(
        method,
        &request_url,
        &headers,
        Some(&body),
        Some(content_type),
    )?;
    if !result.is_object() {
        return Err("Tracker returned an invalid issue record.".into());
    }
    let mut remote_id = result.get("id").cloned().unwrap_or(Value::Null);
    let mut remote_key = result
        .get("id")
        .or_else(|| result.get("number"))
        .or_else(|| result.get("iid"))
        .or_else(|| result.get("identifier"))
        .cloned()
        .unwrap_or(Value::Null);
    let mut remote_url = result
        .get("url")
        .or_else(|| result.get("html_url"))
        .or_else(|| result.get("web_url"))
        .cloned()
        .unwrap_or(Value::Null);
    if provider == "jira" {
        remote_key = result.get("key").cloned().unwrap_or(Value::Null);
        remote_id = result
            .get("id")
            .cloned()
            .unwrap_or_else(|| remote_key.clone());
        remote_url = json!(provider_issue_url(provider, &base, &stringify(&remote_key)));
    } else if provider == "linear" {
        let remote = &result["data"]["issueCreate"]["issue"];
        if result.get("errors").is_some()
            || result
                .pointer("/data/issueCreate/success")
                .and_then(Value::as_bool)
                != Some(true)
        {
            return Err(
                "Linear did not create the issue. Check the team ID and token permissions.".into(),
            );
        }
        remote_id = remote.get("id").cloned().unwrap_or(Value::Null);
        remote_key = remote
            .get("identifier")
            .or_else(|| remote.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
        remote_url = remote.get("url").cloned().unwrap_or(Value::Null);
    } else if provider == "youtrack" {
        remote_key = result.get("id").cloned().unwrap_or(Value::Null);
        remote_id = result
            .get("idReadable")
            .or_else(|| result.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
    } else if provider == "github" || provider == "github_projects" {
        remote_id = result
            .get("number")
            .or_else(|| result.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
        remote_key = remote_id.clone();
        if provider == "github_projects" && !project_id.is_empty() {
            let node_id = result
                .get("node_id")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    "GitHub returned no issue node ID; issue may have been created.".to_owned()
                })?;
            let added = graphql(&base, token, "mutation AddProjectItem($projectId: ID!, $contentId: ID!) { addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) { item { id } } }", json!({"projectId":project_id,"contentId":node_id}))?;
            if added
                .pointer("/data/addProjectV2ItemById/item/id")
                .is_none()
            {
                return Err(format!("GitHub issue {} was created but could not be added to the project. Inspect the repository and project before retrying.", stringify(&remote_key)));
            }
        }
    } else if provider == "gitlab" {
        remote_id = result
            .get("iid")
            .or_else(|| result.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
        remote_key = remote_id.clone();
    } else if provider == "shortcut" {
        remote_id = result.get("id").cloned().unwrap_or(Value::Null);
        remote_key = remote_id.clone();
        remote_url = result.get("app_url").cloned().unwrap_or(Value::Null);
    } else if provider == "azure_devops" {
        remote_id = result.get("id").cloned().unwrap_or(Value::Null);
        remote_key = remote_id.clone();
        remote_url = result
            .pointer("/_links/html/href")
            .cloned()
            .unwrap_or(Value::Null);
    } else if provider == "taiga" {
        remote_key = result.get("id").cloned().unwrap_or(Value::Null);
        remote_id = result
            .get("ref")
            .or_else(|| result.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
    } else if provider == "openproject" {
        remote_id = result.get("id").cloned().unwrap_or(Value::Null);
        remote_key = remote_id.clone();
        remote_url = result
            .pointer("/_links/self/href")
            .cloned()
            .unwrap_or(Value::Null);
        if remote_url
            .as_str()
            .is_some_and(|value| value.starts_with('/'))
        {
            remote_url = json!(url(&base, remote_url.as_str().unwrap_or_default()));
        }
    } else if provider == "redmine" {
        remote_id = result.pointer("/issue/id").cloned().unwrap_or(Value::Null);
        remote_key = remote_id.clone();
        if !remote_id.is_null() {
            remote_url = json!(provider_issue_url(provider, &base, &stringify(&remote_id)));
        }
    }
    if provider == "shortcut" && remote_url.is_null() {
        remote_url = result.get("app_url").cloned().unwrap_or(Value::Null);
    }
    issue_link(
        provider,
        &remote_id,
        &remote_key,
        &remote_url,
        &base,
        &target,
        workspace,
        project_id,
        &jira_version,
        &jira_user,
    )
}

fn update_issue(args: &Value) -> Result<Value, String> {
    let reference = args
        .get("reference")
        .and_then(Value::as_object)
        .ok_or_else(|| "Select a linked issue to update.".to_owned())?;
    let reference = Value::Object(reference.clone());
    let provider = field(&reference, "provider", "Tracker provider", 40)?;
    let base = base_url(provider, &reference)?;
    let token = clean_token(args)?;
    let (title, description) = issue_data(args)?;
    let mut remote_key = str_value(&reference, "remoteKey");
    if remote_key.is_empty() {
        remote_key = str_value(&reference, "id");
    }
    if remote_key.is_empty()
        || remote_key.len() > 200
        || !remote_key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    {
        return Err("Saved tracker issue reference is invalid.".into());
    }
    let target = str_value(&reference, "target");
    let mut headers: Vec<(&str, String)> = Vec::new();
    let request_url;
    let body;
    let mut method = "PUT";
    let mut content_type = "application/json";
    let jira_version = if str_value(&reference, "jiraVersion").is_empty() {
        "3"
    } else {
        str_value(&reference, "jiraVersion")
    };
    match provider {
        "jira" => {
            if !["2", "3"].contains(&jira_version)
                || (jira_version == "3" && !remote_key.contains('-'))
            {
                return Err("Saved Jira issue reference is invalid.".into());
            }
            let jira_user = if str_value(args, "jiraUser").is_empty() {
                str_value(&reference, "jiraUser")
            } else {
                str_value(args, "jiraUser")
            };
            if jira_version == "3" && jira_user.is_empty() {
                return Err(
                    "Jira Cloud API v3 requires the account email used with the API token.".into(),
                );
            }
            headers.push((
                "Authorization",
                if jira_user.is_empty() {
                    format!("Bearer {token}")
                } else {
                    basic_header(jira_user, token)
                },
            ));
            let mut fields = json!({"summary":title});
            if let Some(description) = jira_description(jira_version, &description) {
                fields["description"] = description;
            }
            body = json!({"fields":fields});
            request_url = url(
                &base,
                &format!(
                    "/rest/api/{jira_version}/issue/{}",
                    path_segment(remote_key)
                ),
            );
        }
        "github" | "github_projects" => {
            github_repo(target)?;
            headers = vec![
                ("Authorization", format!("Bearer {token}")),
                ("X-GitHub-Api-Version", "2022-11-28".into()),
                ("User-Agent", "suite-tracker-mcp".into()),
            ];
            body = json!({"title":title,"body":description});
            request_url = url(
                &base,
                &format!("/repos/{target}/issues/{}", path_segment(remote_key)),
            );
            method = "PATCH";
        }
        "gitlab" => {
            headers.push(("PRIVATE-TOKEN", token.to_owned()));
            body = json!({"title":title,"description":description});
            request_url = url(
                &base,
                &format!(
                    "/api/v4/projects/{}/issues/{}",
                    path_segment(target),
                    path_segment(remote_key)
                ),
            );
        }
        "linear" => {
            headers.push(("Authorization", token.to_owned()));
            body = json!({"query":"mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { id identifier url } } }","variables":{"id":remote_key,"input":{"title":title,"description":description}}});
            request_url = url(&base, "/graphql");
        }
        "shortcut" => {
            headers.push(("Shortcut-Token", token.to_owned()));
            body = json!({"name":title,"description":description});
            request_url = url(
                &base,
                &format!("/api/v3/stories/{}", path_segment(remote_key)),
            );
        }
        "azure_devops" => {
            headers.push(("Authorization", basic_header("", token)));
            body = json!([
                {"op":"add","path":"/fields/System.Title","value":title},
                {"op":"add","path":"/fields/System.Description","value":description}
            ]);
            request_url = url(
                &base,
                &format!(
                    "/{}/_apis/wit/workitems/{}?api-version=7.1",
                    path_segment(target),
                    path_segment(remote_key)
                ),
            );
            method = "PATCH";
            content_type = "application/json-patch+json";
        }
        "youtrack" => {
            headers = json_headers(token);
            body = json!({"summary":title,"description":description});
            request_url = url(
                &base,
                &format!(
                    "/api/issues/{}?fields=id,idReadable,url",
                    path_segment(remote_key)
                ),
            );
            method = "POST";
        }
        "plane" => {
            let workspace = field(&reference, "workspace", "Plane workspace slug", 200)?;
            if target.is_empty() {
                return Err("Saved Plane destination is incomplete.".into());
            }
            headers.push(("X-API-Key", token.to_owned()));
            body = json!({"name":title,"description":description});
            request_url = url(
                &base,
                &format!(
                    "/api/v1/workspaces/{}/projects/{}/work-items/{}/",
                    path_segment(workspace),
                    path_segment(target),
                    path_segment(remote_key)
                ),
            );
            method = "PATCH";
        }
        "openproject" => {
            headers = vec![
                ("Authorization", basic_header("apikey", token)),
                ("Accept", "application/hal+json".into()),
            ];
            let current = request(
                "GET",
                &url(
                    &base,
                    &format!("/api/v3/work_packages/{}", path_segment(remote_key)),
                ),
                &headers,
                None,
                None,
            )?;
            let lock_version = current
                .get("lockVersion")
                .and_then(Value::as_i64)
                .ok_or_else(|| "OpenProject returned no lock version.".to_owned())?;
            body = json!({"lockVersion":lock_version,"subject":title,"description":{"raw":description}});
            request_url = url(
                &base,
                &format!("/api/v3/work_packages/{}", path_segment(remote_key)),
            );
            method = "PATCH";
        }
        "redmine" => {
            headers.push(("X-Redmine-API-Key", token.to_owned()));
            body = json!({"issue":{"subject":title,"description":description}});
            request_url = url(&base, &format!("/issues/{}.json", path_segment(remote_key)));
        }
        "taiga" => {
            headers = json_headers(token);
            let current = request(
                "GET",
                &url(
                    &base,
                    &format!("/api/v1/issues/{}", path_segment(remote_key)),
                ),
                &headers,
                None,
                None,
            )?;
            let version = current
                .get("version")
                .and_then(Value::as_i64)
                .ok_or_else(|| "Taiga returned no issue version.".to_owned())?;
            body = json!({"version":version,"subject":title,"description":description});
            request_url = url(
                &base,
                &format!("/api/v1/issues/{}", path_segment(remote_key)),
            );
            method = "PATCH";
        }
        _ => return Err("Choose a supported tracker.".into()),
    }
    let result = request(
        method,
        &request_url,
        &headers,
        Some(&body),
        Some(content_type),
    )?;
    if provider == "linear"
        && (result.get("errors").is_some()
            || result
                .pointer("/data/issueUpdate/success")
                .and_then(Value::as_bool)
                != Some(true))
    {
        return Err("Linear did not update the issue. Check the saved issue reference and token permissions.".into());
    }
    let mut output = json!({"provider":provider,"id":reference.get("id").cloned().unwrap_or(Value::Null),"url":reference.get("url").cloned().unwrap_or(json!(""))});
    if provider == "linear" {
        output["id"] = result
            .pointer("/data/issueUpdate/issue/identifier")
            .cloned()
            .unwrap_or(output["id"].clone());
        output["url"] = result
            .pointer("/data/issueUpdate/issue/url")
            .cloned()
            .unwrap_or(output["url"].clone());
    }
    Ok(output)
}

fn canonical_status(value: &str) -> &'static str {
    let value = value.to_ascii_lowercase();
    if ["done", "closed", "resolved", "complete", "finished"]
        .iter()
        .any(|term| value.contains(term))
    {
        "done"
    } else if ["review", "qa", "testing"]
        .iter()
        .any(|term| value.contains(term))
    {
        "in_review"
    } else if ["progress", "started", "active", "doing"]
        .iter()
        .any(|term| value.contains(term))
    {
        "in_progress"
    } else if value.contains("backlog") {
        "backlog"
    } else if ["todo", "to do", "open", "new", "ready"]
        .iter()
        .any(|term| value.contains(term))
    {
        "todo"
    } else {
        "backlog"
    }
}

fn canonical_priority(value: &str) -> &'static str {
    let value = value.to_ascii_lowercase();
    if ["urgent", "critical", "blocker", "highest"]
        .iter()
        .any(|term| value.contains(term))
    {
        "highest"
    } else if value == "high" || value == "major" {
        "high"
    } else if value == "low" || value == "minor" {
        "low"
    } else if value == "lowest" || value == "trivial" {
        "lowest"
    } else {
        "medium"
    }
}

fn canonical_type(value: &str) -> &'static str {
    let value = value.to_ascii_lowercase();
    if value.contains("bug") || value.contains("defect") {
        "bug"
    } else if value.contains("epic") {
        "epic"
    } else if value.contains("story") || value.contains("feature") {
        "story"
    } else {
        "task"
    }
}

fn rich_text(value: &Value) -> String {
    if value.get("type").and_then(Value::as_str) == Some("text") {
        return str_value(value, "text").to_owned();
    }
    let mut result = value
        .get("content")
        .and_then(Value::as_array)
        .map(|items| items.iter().map(rich_text).collect::<String>())
        .unwrap_or_default();
    if ["paragraph", "heading"].contains(&str_value(value, "type")) {
        result.push('\n');
    }
    result
}

fn normalize(
    provider: &str,
    item: &Value,
    base: &str,
    target: &str,
    workspace: &str,
    project_id: &str,
    jira_version: &str,
    jira_user: &str,
) -> Option<Value> {
    let (
        id,
        key,
        title,
        description,
        mut remote_url,
        status,
        priority,
        type_name,
        assignee,
        labels,
    ) = match provider {
        "jira" => {
            let fields = &item["fields"];
            let description = &fields["description"];
            let description = if description.is_object() {
                rich_text(description)
            } else {
                stringify(description)
            };
            let key = item.get("key").cloned().unwrap_or(Value::Null);
            (
                key.clone(),
                key.clone(),
                str_value(fields, "summary").to_owned(),
                description,
                Value::String(provider_issue_url(provider, base, &stringify(&key))),
                str_value(&fields["status"], "name").to_owned(),
                str_value(&fields["priority"], "name").to_owned(),
                str_value(&fields["issuetype"], "name").to_owned(),
                str_value(&fields["assignee"], "displayName").to_owned(),
                fields
                    .get("labels")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "github" | "github_projects" => {
            let content = if item.get("content").is_some() {
                &item["content"]
            } else {
                item
            };
            if content.get("pull_request").is_some()
                || str_value(content, "__typename") == "PullRequest"
            {
                return None;
            }
            let number = content.get("number").cloned().unwrap_or(Value::Null);
            let project_status = item
                .pointer("/fieldValues/nodes")
                .and_then(Value::as_array)
                .and_then(|fields| {
                    fields.iter().find(|field| {
                        str_value(&field["field"], "name").eq_ignore_ascii_case("status")
                    })
                })
                .map(|field| str_value(field, "name").to_owned())
                .unwrap_or_default();
            let status = if project_status.is_empty() {
                str_value(content, "state").to_owned()
            } else {
                project_status
            };
            (
                number.clone(),
                number,
                str_value(content, "title").to_owned(),
                str_value(content, "body").to_owned(),
                content
                    .get("html_url")
                    .or_else(|| content.get("url"))
                    .cloned()
                    .unwrap_or(Value::Null),
                status,
                String::new(),
                String::new(),
                str_value(&content["assignee"], "login").to_owned(),
                content
                    .get("labels")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "gitlab" => {
            let iid = item.get("iid").cloned().unwrap_or(Value::Null);
            (
                iid.clone(),
                iid,
                str_value(item, "title").to_owned(),
                str_value(item, "description").to_owned(),
                item.get("web_url").cloned().unwrap_or(Value::Null),
                str_value(item, "state").to_owned(),
                stringify(&item["weight"]),
                String::new(),
                str_value(&item["assignee"], "name").to_owned(),
                item.get("labels")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "linear" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            let key = item
                .get("identifier")
                .cloned()
                .unwrap_or_else(|| id.clone());
            (
                id,
                key,
                str_value(item, "title").to_owned(),
                str_value(item, "description").to_owned(),
                item.get("url").cloned().unwrap_or(Value::Null),
                str_value(&item["state"], "name").to_owned(),
                stringify(&item["priority"]),
                String::new(),
                str_value(&item["assignee"], "name").to_owned(),
                item.pointer("/labels/nodes")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "shortcut" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            (
                id.clone(),
                id,
                str_value(item, "name").to_owned(),
                str_value(item, "description").to_owned(),
                item.get("app_url").cloned().unwrap_or(Value::Null),
                str_value(item, "workflow_state_name").to_owned(),
                stringify(&item["estimate"]),
                str_value(item, "story_type").to_owned(),
                String::new(),
                item.get("labels")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "azure_devops" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            let fields = &item["fields"];
            (
                id.clone(),
                id,
                str_value(fields, "System.Title").to_owned(),
                str_value(fields, "System.Description").to_owned(),
                item.pointer("/_links/html/href")
                    .cloned()
                    .unwrap_or(Value::Null),
                str_value(fields, "System.State").to_owned(),
                stringify(&fields["Microsoft.VSTS.Common.Priority"]),
                str_value(fields, "System.WorkItemType").to_owned(),
                str_value(&fields["System.AssignedTo"], "displayName").to_owned(),
                str_value(fields, "System.Tags")
                    .split(';')
                    .map(|s| json!(s.trim()))
                    .collect(),
            )
        }
        "youtrack" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            let custom = item
                .get("customFields")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let custom_value = |name: &str| {
                custom
                    .iter()
                    .find(|field| str_value(field, "name").eq_ignore_ascii_case(name))
                    .map(|field| {
                        if field["value"].is_object() {
                            str_value(&field["value"], "name").to_owned()
                        } else {
                            stringify(&field["value"])
                        }
                    })
                    .unwrap_or_default()
            };
            (
                id.clone(),
                item.get("idReadable").cloned().unwrap_or(id),
                str_value(item, "summary").to_owned(),
                str_value(item, "description").to_owned(),
                item.get("url").cloned().unwrap_or(Value::Null),
                custom_value("state"),
                custom_value("priority"),
                custom_value("type"),
                String::new(),
                item.get("tags")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "plane" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            (
                id.clone(),
                item.get("sequence_id").cloned().unwrap_or(id),
                str_value(item, "name").to_owned(),
                if str_value(item, "description").is_empty() {
                    str_value(item, "description_stripped").to_owned()
                } else {
                    str_value(item, "description").to_owned()
                },
                item.get("url").cloned().unwrap_or(Value::Null),
                str_value(&item["state"], "name").to_owned(),
                str_value(item, "priority").to_owned(),
                str_value(&item["type"], "name").to_owned(),
                String::new(),
                item.get("labels")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "openproject" => {
            let links = &item["_links"];
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            let remote_url = links.pointer("/self/href").cloned().unwrap_or(Value::Null);
            let remote_url = if remote_url.as_str().is_some_and(|s| s.starts_with('/')) {
                json!(url(base, remote_url.as_str().unwrap_or_default()))
            } else {
                remote_url
            };
            let labels = links
                .get("labels")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            (
                id.clone(),
                id,
                str_value(item, "subject").to_owned(),
                str_value(&item["description"], "raw").to_owned(),
                remote_url,
                str_value(&links["status"], "title").to_owned(),
                str_value(&links["priority"], "title").to_owned(),
                str_value(&links["type"], "title").to_owned(),
                str_value(&links["assignee"], "title").to_owned(),
                labels,
            )
        }
        "redmine" => {
            let issue = if item["issue"].is_object() {
                &item["issue"]
            } else {
                item
            };
            let id = issue.get("id").cloned().unwrap_or(Value::Null);
            (
                id.clone(),
                id.clone(),
                str_value(issue, "subject").to_owned(),
                str_value(issue, "description").to_owned(),
                Value::String(provider_issue_url(provider, base, &stringify(&id))),
                str_value(&issue["status"], "name").to_owned(),
                str_value(&issue["priority"], "name").to_owned(),
                str_value(&issue["tracker"], "name").to_owned(),
                str_value(&issue["assigned_to"], "name").to_owned(),
                issue
                    .get("tags")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        "taiga" => {
            let id = item.get("id").cloned().unwrap_or(Value::Null);
            (
                id.clone(),
                item.get("ref").cloned().unwrap_or(id),
                str_value(item, "subject").to_owned(),
                str_value(item, "description").to_owned(),
                item.get("url").cloned().unwrap_or(Value::Null),
                str_value(&item["status_extra_info"], "name").to_owned(),
                str_value(&item["priority_extra_info"], "name").to_owned(),
                str_value(&item["type_extra_info"], "name").to_owned(),
                str_value(&item["assigned_to_extra_info"], "full_name").to_owned(),
                item.get("tags")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            )
        }
        _ => return None,
    };
    let id_s = stringify(&id);
    let key_s = stringify(&key);
    if id_s.is_empty() || key_s.is_empty() || title.trim().is_empty() {
        return None;
    }
    if provider == "azure_devops" {
        remote_url = item
            .pointer("/_links/html/href")
            .cloned()
            .unwrap_or(remote_url);
    }
    let safe_url = safe_remote_url(remote_url.as_str().unwrap_or_default()).unwrap_or_default();
    let labels: Vec<String> = labels
        .iter()
        .filter_map(|value| {
            let label = if value.is_string() {
                value.as_str().unwrap_or_default()
            } else {
                str_value(value, "name")
            };
            (!label.trim().is_empty()).then(|| label.chars().take(40).collect())
        })
        .take(20)
        .collect();
    let record_target = if provider == "github_projects" && target.is_empty() {
        str_value(&item["content"]["repository"], "nameWithOwner")
    } else {
        target
    };
    Some(json!({
        "provider":provider,"id":id_s,"remoteKey":key_s,"url":safe_url,
        "baseUrl":base,"target":record_target,"workspace":workspace,"projectId":project_id,
        "summary":title.trim().chars().take(240).collect::<String>(),
        "description":description.chars().take(8000).collect::<String>(),
        "status":canonical_status(&status),"priority":canonical_priority(&priority),
        "type":canonical_type(&type_name),"assignee":assignee.chars().take(120).collect::<String>(),"labels":labels,
        "jiraVersion":if provider=="jira" {json!(jira_version)} else {Value::Null},
        "jiraUser":if provider=="jira" {json!(jira_user)} else {Value::Null}
    }))
}

const TRACKER_PAGE_SIZE: usize = 100;
const TRACKER_MAX_PAGES: u32 = 10;

fn tracker_cursor(args: &Value) -> Result<&str, String> {
    let Some(value) = args.get("cursor") else {
        return Ok("");
    };
    let cursor = value
        .as_str()
        .ok_or_else(|| "Tracker pagination cursor must be text.".to_owned())?;
    if cursor.len() > 4096 || cursor.chars().any(char::is_control) {
        return Err("Tracker pagination cursor is invalid or too long.".into());
    }
    Ok(cursor)
}

fn page_number(args: &Value, provider: &str) -> Result<u32, String> {
    let cursor = tracker_cursor(args)?;
    if cursor.is_empty() {
        return Ok(1);
    }
    let prefix = format!("{provider}:page:");
    let page = cursor
        .strip_prefix(&prefix)
        .ok_or_else(|| "This tracker expects the nextCursor returned by its previous list call.".to_owned())?
        .parse::<u32>()
        .map_err(|_| "Tracker pagination cursor is invalid.".to_owned())?;
    if !(2..=TRACKER_MAX_PAGES).contains(&page) {
        return Err(format!("Tracker pagination is limited to {TRACKER_MAX_PAGES} pages."));
    }
    Ok(page)
}

fn opaque_page<'a>(args: &'a Value, provider: &str) -> Result<(u32, Option<&'a str>), String> {
    let cursor = tracker_cursor(args)?;
    if cursor.is_empty() {
        return Ok((1, None));
    }
    let prefix = format!("{provider}:");
    let rest = cursor
        .strip_prefix(&prefix)
        .ok_or_else(|| "This tracker expects the nextCursor returned by its previous list call.".to_owned())?;
    let (page, token) = rest
        .split_once(':')
        .ok_or_else(|| "Tracker pagination cursor is invalid.".to_owned())?;
    let page = page
        .parse::<u32>()
        .map_err(|_| "Tracker pagination cursor is invalid.".to_owned())?;
    if !(2..=TRACKER_MAX_PAGES).contains(&page) || token.is_empty() {
        return Err(format!("Tracker pagination is limited to {TRACKER_MAX_PAGES} pages."));
    }
    Ok((page, Some(token)))
}

fn page_offset(page: u32) -> usize {
    (page as usize - 1) * TRACKER_PAGE_SIZE
}

fn next_page_cursor(provider: &str, page: u32, has_more: bool) -> Option<String> {
    (has_more && page < TRACKER_MAX_PAGES).then(|| format!("{provider}:page:{}", page + 1))
}

fn opaque_next_cursor(provider: &str, page: u32, token: Option<&str>) -> Option<String> {
    let token = token?.trim();
    if token.is_empty() || page >= TRACKER_MAX_PAGES || token.len() > 4000 || token.chars().any(char::is_control) {
        return None;
    }
    Some(format!("{provider}:{}:{token}", page + 1))
}

fn list_issues(args: &Value) -> Result<Value, String> {
    let provider = field(args, "provider", "Tracker provider", 40)?;
    let base = base_url(provider, args)?;
    let token = clean_token(args)?;
    let mut target = str_value(args, "target").trim().to_owned();
    let workspace = str_value(args, "workspace").trim();
    let project_id = str_value(args, "projectId").trim();
    let mut headers: Vec<(&str, String)> = Vec::new();
    let request_url;
    let mut body = None;
    let mut content_type = None;
    let mut values: Vec<Value> = Vec::new();
    let page;
    let mut next_cursor = None;
    let mut has_more = false;
    let jira_version = if str_value(args, "jiraVersion").is_empty() {
        "3".to_owned()
    } else {
        str_value(args, "jiraVersion").to_owned()
    };
    let jira_user = str_value(args, "jiraUser").trim();

    match provider {
        "jira" => {
            target = field(args, "target", "Jira project key", 500)?.to_owned();
            if !["2", "3"].contains(&jira_version.as_str()) {
                return Err("Jira REST version must be 2 or 3.".into());
            }
            if jira_version == "3" && jira_user.is_empty() {
                return Err(
                    "Jira Cloud API v3 requires the account email used with the API token.".into(),
                );
            }
            headers.push((
                "Authorization",
                if jira_user.is_empty() {
                    format!("Bearer {token}")
                } else {
                    basic_header(jira_user, token)
                },
            ));
            let search_path = if jira_version == "3" {
                "/search/jql"
            } else {
                "/search"
            };
            let jira_cursor = if jira_version == "3" {
                let (cursor_page, token) = opaque_page(args, "jira")?;
                page = cursor_page;
                token
            } else {
                page = page_number(args, "jira")?;
                None
            };
            request_url = url(&base, &format!("/rest/api/{jira_version}{search_path}"));
            let jql = format!(
                "project = \"{}\" ORDER BY created DESC",
                target.replace('"', "\\\"")
            );
            let mut query = json!({
                "jql": jql,
                "maxResults": TRACKER_PAGE_SIZE,
                "fields": ["summary", "description", "status", "priority", "issuetype", "assignee", "labels"],
            });
            if jira_version == "2" {
                query["startAt"] = json!(page_offset(page));
            } else if let Some(token) = jira_cursor {
                query["nextPageToken"] = json!(token);
            }
            body = Some(query);
            content_type = Some("application/json");
        }
        "github" => {
            page = page_number(args, "github")?;
            target = field(args, "target", "GitHub repository", 500)?.to_owned();
            github_repo(&target)?;
            headers = vec![
                ("Authorization", format!("Bearer {token}")),
                ("X-GitHub-Api-Version", "2022-11-28".into()),
                ("User-Agent", "suite-tracker-mcp".into()),
            ];
            request_url = url(
                &base,
                &format!("/repos/{target}/issues?state=all&per_page={TRACKER_PAGE_SIZE}&page={page}"),
            );
        }
        "github_projects" => {
            let (cursor_page, after) = opaque_page(args, "github_projects")?;
            page = cursor_page;
            let project = field(args, "projectId", "GitHub Project V2 node ID", 200)?;
            let result=graphql(&base,token,"query ProjectItems($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id content { __typename ... on Issue { id number title body url state repository { nameWithOwner } } ... on PullRequest { id number title body url state repository { nameWithOwner } } } fieldValues(first: 20) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { name } } } } } } } } } }",json!({"id":project,"after":after}))?;
            let items = result
                .pointer("/data/node/items/nodes")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    "GitHub Project was not found or returned no item list.".to_owned()
                })?;
            values = items.clone();
            let page_info = result.pointer("/data/node/items/pageInfo");
            has_more = page_info
                .and_then(|info| info.get("hasNextPage").and_then(Value::as_bool))
                == Some(true);
            next_cursor = page_info
                .filter(|_| has_more)
                .and_then(|info| info.get("endCursor").and_then(Value::as_str))
                .and_then(|token| opaque_next_cursor("github_projects", page, Some(token)));
            if has_more && page < TRACKER_MAX_PAGES && next_cursor.is_none() {
                return Err("GitHub Projects indicated another page without a usable cursor.".into());
            }
            target = str_value(args, "target").trim().to_owned();
            return normalize_list(
                provider,
                values,
                &base,
                &target,
                workspace,
                project,
                &jira_version,
                jira_user,
                next_cursor,
                has_more,
            );
        }
        "gitlab" => {
            page = page_number(args, "gitlab")?;
            target = field(args, "target", "GitLab project", 500)?.to_owned();
            headers.push(("PRIVATE-TOKEN", token.to_owned()));
            request_url = url(
                &base,
                &format!(
                    "/api/v4/projects/{}/issues?state=all&per_page={TRACKER_PAGE_SIZE}&page={page}",
                    path_segment(&target),
                ),
            );
        }
        "linear" => {
            let (cursor_page, after) = opaque_page(args, "linear")?;
            page = cursor_page;
            target = field(args, "target", "Linear team ID", 500)?.to_owned();
            headers.push(("Authorization", token.to_owned()));
            let result=graphql(&base,token,"query Issues($teamId: String!, $after: String) { team(id: $teamId) { issues(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id identifier url title description priority state { name } labels { nodes { name } } assignee { name } } } } }",json!({"teamId":target,"after":after}))?;
            values=result.pointer("/data/team/issues/nodes").and_then(Value::as_array).cloned().ok_or_else(||"Linear could not list issues for this team. Check the team ID and read permission.".to_owned())?;
            let page_info = result.pointer("/data/team/issues/pageInfo");
            has_more = page_info
                .and_then(|info| info.get("hasNextPage").and_then(Value::as_bool))
                == Some(true);
            next_cursor = page_info
                .filter(|_| has_more)
                .and_then(|info| info.get("endCursor").and_then(Value::as_str))
                .and_then(|token| opaque_next_cursor("linear", page, Some(token)));
            if has_more && page < TRACKER_MAX_PAGES && next_cursor.is_none() {
                return Err("Linear indicated another page without a usable cursor.".into());
            }
            return normalize_list(
                provider,
                values,
                &base,
                &target,
                workspace,
                project_id,
                &jira_version,
                jira_user,
                next_cursor,
                has_more,
            );
        }
        "shortcut" => {
            page = page_number(args, "shortcut")?;
            target = field(args, "target", "Shortcut project ID", 200)?.to_owned();
            if !target.bytes().all(|b| b.is_ascii_digit()) {
                return Err("Shortcut project ID must be numeric.".into());
            }
            headers.push(("Shortcut-Token", token.to_owned()));
            request_url = url(
                &base,
                &format!("/api/v3/projects/{}/stories", path_segment(&target)),
            );
        }
        "azure_devops" => {
            page = page_number(args, "azure_devops")?;
            target = field(args, "target", "Azure DevOps project", 200)?.to_owned();
            headers.push(("Authorization", basic_header("", token)));
            request_url = url(
                &base,
                &format!(
                    "/{}/_apis/wit/wiql?$top={}&api-version=7.1",
                    path_segment(&target),
                    TRACKER_PAGE_SIZE * TRACKER_MAX_PAGES as usize + 1,
                ),
            );
            body = Some(
                json!({"query":"SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.ChangedDate] DESC"}),
            );
            content_type = Some("application/json");
        }
        "youtrack" => {
            page = page_number(args, "youtrack")?;
            let project = field(args, "projectId", "YouTrack project ID", 200)?;
            headers = json_headers(token);
            request_url=url(&base,&format!("/api/admin/projects/{}/issues?fields=id,idReadable,summary,description,url,customFields(name,value(name)),tags(name)&$top={TRACKER_PAGE_SIZE}&$skip={}",path_segment(project),page_offset(page)));
        }
        "plane" => {
            let (cursor_page, plane_cursor) = opaque_page(args, "plane")?;
            page = cursor_page;
            target = field(args, "target", "Plane project ID", 200)?.to_owned();
            let workspace = field(args, "workspace", "Plane workspace slug", 200)?;
            headers.push(("X-API-Key", token.to_owned()));
            let cursor_query = plane_cursor
                .map(|cursor| format!("&cursor={}", path_segment(cursor)))
                .unwrap_or_default();
            request_url = url(
                &base,
                &format!(
                    "/api/v1/workspaces/{}/projects/{}/work-items/?per_page={TRACKER_PAGE_SIZE}{cursor_query}",
                    path_segment(workspace),
                    path_segment(&target)
                ),
            );
        }
        "openproject" => {
            page = page_number(args, "openproject")?;
            let project = field(args, "projectId", "OpenProject project ID", 200)?;
            headers = vec![
                ("Authorization", basic_header("apikey", token)),
                ("Accept", "application/hal+json".into()),
            ];
            request_url = url(
                &base,
                &format!(
                    "/api/v3/projects/{}/work_packages?offset={page}&pageSize={TRACKER_PAGE_SIZE}",
                    path_segment(project),
                ),
            );
        }
        "redmine" => {
            page = page_number(args, "redmine")?;
            target = field(args, "target", "Redmine project ID", 500)?.to_owned();
            headers.push(("X-Redmine-API-Key", token.to_owned()));
            request_url = url(
                &base,
                &format!(
                    "/issues.json?project_id={}&status_id=*&limit={TRACKER_PAGE_SIZE}&offset={}",
                    path_segment(&target),
                    page_offset(page),
                ),
            );
        }
        "taiga" => {
            page = page_number(args, "taiga")?;
            let project = field(args, "projectId", "Taiga project ID", 200)?
                .parse::<u64>()
                .map_err(|_| "Taiga project ID must be numeric.")?;
            headers = json_headers(token);
            request_url = url(
                &base,
                &format!("/api/v1/issues?project={project}&page_size={TRACKER_PAGE_SIZE}&page={page}"),
            );
        }
        _ => return Err("Choose a supported tracker.".into()),
    }
    let result = request(
        if body.is_some() { "POST" } else { "GET" },
        &request_url,
        &headers,
        body.as_ref(),
        content_type,
    )?;
    if provider == "azure_devops" {
        let all_ids = result
            .get("workItems")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|item| item.get("id").and_then(Value::as_i64))
            .collect::<Vec<_>>();
        let start = page_offset(page);
        let end = start + TRACKER_PAGE_SIZE;
        has_more = all_ids.len() > end;
        next_cursor = next_page_cursor("azure_devops", page, has_more);
        let ids = all_ids
            .into_iter()
            .skip(start)
            .take(TRACKER_PAGE_SIZE)
            .collect::<Vec<_>>();
        if ids.is_empty() {
            return Ok(json!({"provider":provider,"issues":[],"nextCursor":next_cursor,"hasMore":has_more}));
        }
        let id_query = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        let fields="System.Id,System.Title,System.Description,System.State,System.WorkItemType,System.AssignedTo,System.Tags,Microsoft.VSTS.Common.Priority";
        let detail_url = url(
            &base,
            &format!("/_apis/wit/workitems?ids={id_query}&fields={fields}&api-version=7.1"),
        );
        let details = request("GET", &detail_url, &headers, None, None)?;
        values = details
            .get("value")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
    } else if provider == "jira" {
        values = result
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if jira_version == "3" {
            let token = result
                .get("nextPageToken")
                .and_then(Value::as_str);
            has_more = token.is_some_and(|token| !token.is_empty());
            next_cursor = opaque_next_cursor("jira", page, token);
            if has_more && page < TRACKER_MAX_PAGES && next_cursor.is_none() {
                return Err("Jira indicated another page without a usable cursor.".into());
            }
        } else {
            let total = result.get("total").and_then(Value::as_u64).map(|total| total as usize);
            has_more = total
                .map(|total| total > page_offset(page) + values.len())
                .unwrap_or(values.len() == TRACKER_PAGE_SIZE);
            next_cursor = next_page_cursor("jira", page, has_more);
        }
    } else if provider == "github" || provider == "gitlab" {
        values = result.as_array().cloned().unwrap_or_default();
        has_more = values.len() == TRACKER_PAGE_SIZE;
        next_cursor = next_page_cursor(provider, page, has_more);
    } else if provider == "shortcut" {
        let all = result.as_array().cloned().unwrap_or_default();
        let start = page_offset(page);
        let end = start + TRACKER_PAGE_SIZE;
        has_more = all.len() > end;
        next_cursor = next_page_cursor("shortcut", page, has_more);
        values = all
            .into_iter()
            .skip(start)
            .take(TRACKER_PAGE_SIZE)
            .collect();
    } else if provider == "youtrack" {
        values = result.as_array().cloned().unwrap_or_default();
        has_more = values.len() == TRACKER_PAGE_SIZE;
        next_cursor = next_page_cursor("youtrack", page, has_more);
    } else if provider == "plane" {
        values = result
            .get("results")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        has_more = result
            .get("next_page_results")
            .and_then(Value::as_bool)
            .unwrap_or(values.len() == TRACKER_PAGE_SIZE);
        if has_more {
            next_cursor = result
                .get("next_cursor")
                .and_then(Value::as_str)
                .and_then(|token| opaque_next_cursor("plane", page, Some(token)));
            if page < TRACKER_MAX_PAGES && next_cursor.is_none() {
                return Err("Plane indicated another page without a usable cursor.".into());
            }
        }
    } else if provider == "openproject" {
        values = result
            .pointer("/_embedded/elements")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        has_more = result.pointer("/_links/next").is_some()
            || values.len() == TRACKER_PAGE_SIZE;
        next_cursor = next_page_cursor("openproject", page, has_more);
    } else if provider == "redmine" {
        values = result
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let total = result
            .get("total_count")
            .and_then(Value::as_u64)
            .map(|total| total as usize);
        has_more = total
            .map(|total| total > page_offset(page) + values.len())
            .unwrap_or(values.len() == TRACKER_PAGE_SIZE);
        next_cursor = next_page_cursor("redmine", page, has_more);
    } else if provider == "taiga" {
        values = result
            .get("results")
            .and_then(Value::as_array)
            .cloned()
            .or_else(|| result.as_array().cloned())
            .unwrap_or_default();
        has_more = result
            .get("next")
            .is_some_and(|next| !next.is_null() && next.as_str() != Some(""))
            || values.len() == TRACKER_PAGE_SIZE;
        next_cursor = next_page_cursor("taiga", page, has_more);
    }
    normalize_list(
        provider,
        values,
        &base,
        &target,
        workspace,
        project_id,
        &jira_version,
        jira_user,
        next_cursor,
        has_more,
    )
}

fn normalize_list(
    provider: &str,
    values: Vec<Value>,
    base: &str,
    target: &str,
    workspace: &str,
    project_id: &str,
    jira_version: &str,
    jira_user: &str,
    next_cursor: Option<String>,
    has_more: bool,
) -> Result<Value, String> {
    let issues: Vec<Value> = values
        .into_iter()
        .take(TRACKER_PAGE_SIZE)
        .filter_map(|item| {
            normalize(
                provider,
                &item,
                base,
                target,
                workspace,
                project_id,
                jira_version,
                jira_user,
            )
        })
        .collect();
    Ok(json!({"provider":provider,"issues":issues,"nextCursor":next_cursor,"hasMore":has_more}))
}

fn github_project_add(args: &Value) -> Result<Value, String> {
    let token = clean_token(args)?;
    let project = field(args, "projectId", "GitHub Project V2 node ID", 200)?;
    let content = field(
        args,
        "contentId",
        "GitHub issue or pull request node ID",
        200,
    )?;
    let base = base_url("github_projects", args)?;
    let result=graphql(&base,token,"mutation AddProjectItem($projectId: ID!, $contentId: ID!) { addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) { item { id } } }",json!({"projectId":project,"contentId":content}))?;
    let item_id = result
        .pointer("/data/addProjectV2ItemById/item/id")
        .cloned()
        .ok_or_else(|| "GitHub did not add the item to the project.".to_owned())?;
    Ok(json!({"projectId":project,"itemId":item_id}))
}

fn github_project_update_field(args: &Value) -> Result<Value, String> {
    let token = clean_token(args)?;
    let project = field(args, "projectId", "GitHub Project V2 node ID", 200)?;
    let item = field(args, "itemId", "GitHub project item node ID", 200)?;
    let field_id = field(args, "fieldId", "GitHub project field node ID", 200)?;
    let value = field(args, "value", "GitHub project field value", 2000)?;
    let value_type = field(args, "valueType", "GitHub project field value type", 30)?;
    let base = base_url("github_projects", args)?;
    let field_value = match value_type {
        "text" => json!({"text":value}),
        "single_select" => json!({"singleSelectOptionId":value}),
        _ => return Err("GitHub Project field type must be text or single_select.".into()),
    };
    let query="mutation UpdateField($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) { updateProjectV2ItemFieldValue(input: {projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: $value}) { projectV2Item { id } } }";
    let variables =
        json!({"projectId":project,"itemId":item,"fieldId":field_id,"value":field_value});
    let result = graphql(&base, token, query, variables)?;
    let id = result
        .pointer("/data/updateProjectV2ItemFieldValue/projectV2Item/id")
        .cloned()
        .ok_or_else(|| "GitHub did not update the project field.".to_owned())?;
    Ok(json!({"projectId":project,"itemId":id,"fieldId":field_id}))
}

pub fn call(name: &str, args: &Value) -> Result<Value, String> {
    if !args.is_object() {
        return Err("Tool arguments must be a JSON object.".into());
    }
    match name {
        "tracker_create_issue" => create_issue(args),
        "tracker_update_issue" => update_issue(args),
        "tracker_list_issues" => list_issues(args),
        "github_projects_add_item" => github_project_add(args),
        "github_projects_update_item_field" => github_project_update_field(args),
        _ => Err("Unknown tracker tool.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_defaults_and_custom_https_urls_are_normalized() {
        assert_eq!(
            base_url("linear", &json!({})).unwrap(),
            "https://api.linear.app"
        );
        assert_eq!(
            base_url(
                "github_projects",
                &json!({"baseUrl":" https://github.com/api/ "})
            )
            .unwrap(),
            "https://github.com/api"
        );
        assert_eq!(
            base_url("redmine", &json!({"baseUrl":"http://127.0.0.1:3000/"})).unwrap(),
            "http://127.0.0.1:3000"
        );
    }

    #[test]
    fn tracker_urls_reject_non_tls_remote_hosts_and_url_credentials() {
        for value in [
            json!({"baseUrl":"http://tracker.example"}),
            json!({"baseUrl":"https://user:secret@tracker.example"}),
            json!({"baseUrl":"https://tracker.example?token=secret"}),
            json!({"baseUrl":"https://tracker.example#fragment"}),
            json!({"baseUrl":"file:///tmp/tracker"}),
        ] {
            assert!(base_url("custom", &value).is_err(), "{value}");
        }
    }

    #[test]
    fn tracker_field_and_token_inputs_are_bounded_and_control_safe() {
        assert_eq!(
            field(&json!({"name":"  issue  "}), "name", "Name", 5).unwrap(),
            "issue"
        );
        assert!(field(&json!({"name":"ééé"}), "name", "Name", 2).is_err());
        assert_eq!(clean_token(&json!({"token":" secret "})).unwrap(), "secret");
        assert!(clean_token(&json!({"token":"two words"})).is_err());
        assert!(clean_token(&json!({"token":""})).is_err());
    }

    #[test]
    fn issue_text_limits_count_unicode_characters() {
        let accepted = json!({"issue":{"summary":"é".repeat(240),"description":"✓".repeat(8000)}});
        let (title, description) = issue_data(&accepted).unwrap();
        assert_eq!(title.chars().count(), 240);
        assert_eq!(description.chars().count(), 8000);
        let rejected = json!({"issue":{"summary":"é".repeat(241)}});
        assert!(issue_data(&rejected).is_err());
    }

    #[test]
    fn github_repository_and_path_segments_reject_ambiguous_paths() {
        for value in ["owner/repo", "org-name/repo.name", "a_b/project"] {
            assert!(github_repo(value).is_ok(), "{value}");
        }
        for value in ["../repo", "owner/../repo", "owner/repo/more", "owner/"] {
            assert!(github_repo(value).is_err(), "{value}");
        }
        assert_eq!(path_segment("ENG/issue 4"), "ENG%2Fissue%204");
    }

    #[test]
    fn authentication_and_provider_helpers_preserve_expected_wire_formats() {
        assert_eq!(base64("user:password"), "dXNlcjpwYXNzd29yZA==");
        assert_eq!(
            basic_header("user@example.test", "token"),
            "Basic dXNlckBleGFtcGxlLnRlc3Q6dG9rZW4="
        );
        assert_eq!(
            graph_url("https://jira.example/api/v3"),
            "https://jira.example/api/graphql"
        );
        assert_eq!(
            graph_url("https://api.github.com"),
            "https://api.github.com/graphql"
        );
    }

    #[test]
    fn jira_descriptions_use_the_versioned_document_shape() {
        assert_eq!(
            jira_description("2", "plain"),
            Some(Value::String("plain".into()))
        );
        assert_eq!(
            jira_description("3", "rich"),
            Some(
                json!({"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"rich"}]}]})
            )
        );
        assert_eq!(jira_description("3", ""), None);
    }

    #[test]
    fn remote_issue_urls_are_safe_and_bounded() {
        assert_eq!(
            safe_remote_url("https://tracker.example/browse/ABC-1").as_deref(),
            Some("https://tracker.example/browse/ABC-1")
        );
        assert_eq!(
            safe_remote_url("http://localhost:3000/issues/1").as_deref(),
            Some("http://localhost:3000/issues/1")
        );
        for value in [
            "javascript:alert(1)",
            "http://tracker.example/issues/1",
            "https://user:secret@tracker.example/issues/1",
            "https://tracker.example/issues/1?token=secret",
            "https://tracker.example/issues/1#private",
        ] {
            assert!(safe_remote_url(value).is_none(), "{value}");
        }
    }

    #[test]
    fn tracker_dispatch_rejects_unknown_tools_and_non_object_arguments() {
        assert!(call("unknown", &json!({})).is_err());
        assert!(call("tracker_list_issues", &json!([])).is_err());
    }
}
