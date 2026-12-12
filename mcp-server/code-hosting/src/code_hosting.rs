use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
use url::form_urlencoded;

const MAX_RESPONSE_BYTES: usize = 1_000_000;
const GITHUB_API: &str = "https://api.github.com";
const GITLAB_API: &str = "https://gitlab.com/api/v4";

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

fn bounded_text(args: &Value, key: &str, label: &str, max: usize) -> Result<String, String> {
    let value = text(args, key);
    if value.is_empty() || value.chars().count() > max || value.chars().any(char::is_control) {
        return Err(format!("{label} is required (maximum {max} characters)."));
    }
    Ok(value.to_owned())
}

fn token(args: &Value) -> Result<String, String> {
    let value = bounded_text(args, "token", "Access token", 4000)?;
    if value.bytes().any(|byte| byte <= 32 || byte == 127) {
        return Err("Access token must not contain whitespace or control characters.".into());
    }
    Ok(value)
}

fn repo(args: &Value) -> Result<(String, String), String> {
    let target = bounded_text(args, "target", "Repository", 300)?;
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
        return Err("Use owner/repository for GitHub.".into());
    }
    Ok((parts[0].to_owned(), parts[1].to_owned()))
}

fn gitlab_project(args: &Value) -> Result<String, String> {
    let project = bounded_text(args, "target", "GitLab project path or ID", 300)?;
    if project == "." || project == ".." || project.chars().any(|ch| matches!(ch, '?' | '#' | '\\'))
    {
        return Err("Use a GitLab project path or numeric project ID.".into());
    }
    Ok(project)
}

fn segment(input: &str) -> String {
    let mut out = String::new();
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn query(url: &str, values: &[(&str, String)]) -> String {
    let mut serializer = form_urlencoded::Serializer::new(String::new());
    for (key, value) in values {
        serializer.append_pair(key, value);
    }
    let query = serializer.finish();
    if query.is_empty() {
        url.to_owned()
    } else {
        format!("{url}?{query}")
    }
}

fn limit(args: &Value) -> Result<usize, String> {
    match args.get("limit") {
        None => Ok(20),
        Some(value) => value
            .as_u64()
            .filter(|n| (1..=50).contains(n))
            .map(|n| n as usize)
            .ok_or_else(|| "Limit must be an integer from 1 to 50.".into()),
    }
}

fn request_json(url: &str, token: &str) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(25))
        .timeout_write(Duration::from_secs(25))
        .build();
    let response = match agent.request("GET", url)
        .set("Accept", "application/vnd.github+json, application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .set("User-Agent", "suite-code-host-mcp")
        .call() {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => return Err(format!("Code host rejected the request (HTTP {status}). Check token access and repository visibility.")),
        Err(ureq::Error::Transport(_)) => return Err("Could not reach the code host or the request timed out.".into()),
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the code host response.".to_owned())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("Code host response exceeded 1 MB. Reduce the requested result limit.".into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "Code host returned an invalid JSON response.".into())
}

fn request_text(url: &str, token: &str) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(25))
        .timeout_write(Duration::from_secs(25))
        .build();
    let response = match agent
        .request("GET", url)
        .set(
            "Accept",
            "text/plain, application/octet-stream, application/json",
        )
        .set("Authorization", &format!("Bearer {token}"))
        .set("User-Agent", "suite-code-host-mcp")
        .call()
    {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => {
            return Err(format!(
                "Code host rejected the request (HTTP {status}). Check token access and file path."
            ))
        }
        Err(ureq::Error::Transport(_)) => {
            return Err("Could not reach the code host or the request timed out.".into())
        }
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the code host response.".to_owned())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("File content exceeded 1 MB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "File content is not valid UTF-8.".into())
}

fn author(value: &Value, field: &str) -> Value {
    json!({
        "login": value.pointer(field).and_then(|v| v.get("login").or_else(|| v.get("username"))).and_then(Value::as_str),
        "url": value.pointer(field).and_then(|v| v.get("html_url").or_else(|| v.get("web_url"))).and_then(Value::as_str)
    })
}

fn normalize_pull(value: &Value, provider: &str) -> Value {
    let head_ref = value
        .pointer("/head/ref")
        .or_else(|| value.pointer("/source_branch"));
    let base_ref = value
        .pointer("/base/ref")
        .or_else(|| value.pointer("/target_branch"));
    let number = value.get("number").or_else(|| value.get("iid"));
    let author_field = if provider == "github" {
        "/user"
    } else {
        "/author"
    };
    json!({
        "provider": provider,
        "id": value.get("id"),
        "number": number,
        "title": value.get("title"),
        "state": value.get("state"),
        "draft": value.get("draft").or_else(|| value.get("work_in_progress")),
        "author": author(value, author_field),
        "headBranch": head_ref,
        "baseBranch": base_ref,
        "url": value.get("html_url").or_else(|| value.get("web_url")),
        "createdAt": value.get("created_at"),
        "updatedAt": value.get("updated_at"),
        "mergedAt": value.get("merged_at"),
        "description": value.get("body").or_else(|| value.get("description")),
        "diffUrl": value.get("diff_url")
    })
}

fn pull_list(args: &Value, provider: &str) -> Result<Value, String> {
    let token = token(args)?;
    let limit = limit(args)?;
    let state = match text(args, "state") {
        "" => "open",
        "open" | "closed" | "all" => text(args, "state"),
        _ => return Err("State must be open, closed, or all.".into()),
    };
    let response = if provider == "github" {
        let (owner, repository) = repo(args)?;
        let path = format!(
            "{GITHUB_API}/repos/{}/{}/pulls",
            segment(&owner),
            segment(&repository)
        );
        request_json(
            &query(
                &path,
                &[("state", state.to_owned()), ("per_page", limit.to_string())],
            ),
            &token,
        )?
    } else {
        let project = gitlab_project(args)?;
        let state = match state {
            "open" => "opened",
            other => other,
        };
        let path = format!("{GITLAB_API}/projects/{}/merge_requests", segment(&project));
        request_json(
            &query(
                &path,
                &[("state", state.to_owned()), ("per_page", limit.to_string())],
            ),
            &token,
        )?
    };
    let records = response
        .as_array()
        .ok_or_else(|| "Code host returned an unexpected pull request list.".to_owned())?;
    Ok(json!({
        "provider": provider,
        "items": records.iter().map(|record| normalize_pull(record, provider)).collect::<Vec<_>>(),
        "limit": limit,
        "truncated": records.len() == limit
    }))
}

fn pull_detail(args: &Value, provider: &str) -> Result<Value, String> {
    let token = token(args)?;
    let number = args
        .get("number")
        .and_then(Value::as_u64)
        .filter(|n| *n > 0 && *n <= u32::MAX as u64)
        .ok_or_else(|| {
            "Request a valid positive pull request or merge request number.".to_owned()
        })?;
    let path = if provider == "github" {
        let (owner, repository) = repo(args)?;
        format!(
            "{GITHUB_API}/repos/{}/{}/pulls/{number}",
            segment(&owner),
            segment(&repository)
        )
    } else {
        let project = gitlab_project(args)?;
        format!(
            "{GITLAB_API}/projects/{}/merge_requests/{number}",
            segment(&project)
        )
    };
    let response = request_json(&path, &token)?;
    Ok(normalize_pull(&response, provider))
}

fn ci_runs(args: &Value, provider: &str) -> Result<Value, String> {
    let token = token(args)?;
    let limit = limit(args)?;
    let response = if provider == "github" {
        let (owner, repository) = repo(args)?;
        let path = format!(
            "{GITHUB_API}/repos/{}/{}/actions/runs",
            segment(&owner),
            segment(&repository)
        );
        request_json(&query(&path, &[("per_page", limit.to_string())]), &token)?
    } else {
        let project = gitlab_project(args)?;
        let path = format!("{GITLAB_API}/projects/{}/pipelines", segment(&project));
        request_json(&query(&path, &[("per_page", limit.to_string())]), &token)?
    };
    let records = if provider == "github" {
        response.get("workflow_runs").and_then(Value::as_array)
    } else {
        response.as_array()
    }
    .ok_or_else(|| "Code host returned an unexpected CI run list.".to_owned())?;
    let items = records
        .iter()
        .map(|run| {
            let status = run.get("status").or_else(|| run.get("conclusion"));
            json!({
                "provider": provider,
                "id": run.get("id"),
                "name": run.get("name").or_else(|| run.get("ref")),
                "status": status,
                "conclusion": run.get("conclusion"),
                "branch": run.get("head_branch").or_else(|| run.get("ref")),
                "commit": run.get("head_sha").or_else(|| run.get("sha")),
                "url": run.get("html_url").or_else(|| run.get("web_url")),
                "createdAt": run.get("created_at"),
                "updatedAt": run.get("updated_at")
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({"provider":provider,"items":items,"limit":limit,"truncated":records.len() == limit}))
}

fn tree(args: &Value, provider: &str) -> Result<Value, String> {
    let token = token(args)?;
    let reference = bounded_text(args, "ref", "Branch, tag, or commit", 300)?;
    let response = if provider == "github" {
        let (owner, repository) = repo(args)?;
        let path = format!(
            "{GITHUB_API}/repos/{}/{}/git/trees/{}",
            segment(&owner),
            segment(&repository),
            segment(&reference)
        );
        request_json(&query(&path, &[("recursive", "1".into())]), &token)?
    } else {
        let project = gitlab_project(args)?;
        let path = format!(
            "{GITLAB_API}/projects/{}/repository/tree",
            segment(&project)
        );
        request_json(
            &query(
                &path,
                &[
                    ("ref", reference),
                    ("recursive", "true".into()),
                    ("per_page", "100".into()),
                ],
            ),
            &token,
        )?
    };
    let records = if provider == "github" {
        response.get("tree").and_then(Value::as_array)
    } else {
        response.as_array()
    }
    .ok_or_else(|| "Code host returned an unexpected repository tree.".to_owned())?;
    let items = records
        .iter()
        .take(100)
        .map(
            |item| json!({"path":item.get("path"),"type":item.get("type"),"size":item.get("size")}),
        )
        .collect::<Vec<_>>();
    let returned = items.len();
    Ok(
        json!({"provider":provider,"items":items,"returned":returned,"truncated":records.len() >= 100 || response.get("truncated").and_then(Value::as_bool) == Some(true)}),
    )
}

fn read_file(args: &Value, provider: &str) -> Result<Value, String> {
    let token = token(args)?;
    let reference = bounded_text(args, "ref", "Branch, tag, or commit", 300)?;
    let file = bounded_text(args, "path", "Repository file path", 1000)?;
    if file.starts_with('/')
        || file.split('/').any(|part| matches!(part, "" | "." | ".."))
        || file.chars().any(|ch| matches!(ch, '?' | '#' | '\\'))
    {
        return Err(
            "Use a relative repository file path without query, fragment, or traversal segments."
                .into(),
        );
    }
    let content = if provider == "github" {
        let (owner, repository) = repo(args)?;
        let path = format!(
            "{GITHUB_API}/repos/{}/{}/contents/{}",
            segment(&owner),
            segment(&repository),
            file.split('/').map(segment).collect::<Vec<_>>().join("/")
        );
        let response = request_json(&query(&path, &[("ref", reference)]), &token)?;
        if response.get("encoding").and_then(Value::as_str) != Some("base64") {
            return Err("GitHub returned file content in an unsupported encoding.".into());
        }
        let encoded = response
            .get("content")
            .and_then(Value::as_str)
            .ok_or_else(|| "GitHub response did not contain file content.".to_owned())?;
        let compact: String = encoded.chars().filter(|ch| !ch.is_whitespace()).collect();
        let decoded = STANDARD
            .decode(compact)
            .map_err(|_| "GitHub returned invalid base64 file content.".to_owned())?;
        if decoded.len() > MAX_RESPONSE_BYTES {
            return Err("File content exceeded 1 MB.".into());
        }
        String::from_utf8(decoded).map_err(|_| "File content is not valid UTF-8.".to_owned())?
    } else {
        let project = gitlab_project(args)?;
        let api_path = format!(
            "{GITLAB_API}/projects/{}/repository/files/{}/raw",
            segment(&project),
            file.split('/').map(segment).collect::<Vec<_>>().join("%2F")
        );
        request_text(&query(&api_path, &[("ref", reference)]), &token)?
    };
    Ok(
        json!({"provider":provider,"path":file,"content":content,"characters":content.chars().count()}),
    )
}

pub fn call(name: &str, args: &Value) -> Result<Value, String> {
    if !args.is_object() {
        return Err("Tool arguments must be an object.".into());
    }
    let provider = match text(args, "provider") {
        "github" => "github",
        "gitlab" => "gitlab",
        _ => return Err("Choose GitHub or GitLab.".into()),
    };
    match name {
        "code_host_list_pull_requests" => pull_list(args, provider),
        "code_host_get_pull_request" => pull_detail(args, provider),
        "code_host_list_ci_runs" => ci_runs(args, provider),
        "code_host_list_repository_files" => tree(args, provider),
        "code_host_read_file" => read_file(args, provider),
        _ => Err("Unknown code-hosting tool.".into()),
    }
}
