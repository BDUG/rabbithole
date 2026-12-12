mod tracker;

use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

const SERVER_NAME: &str = "suite-task-trackers";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
const MCP_VERSION: &str = "2025-11-25";
const MAX_FRAME_BYTES: usize = 64 * 1024;

fn tool_definitions() -> Value {
    let providers = json!([
        "jira",
        "linear",
        "shortcut",
        "azure_devops",
        "github",
        "github_projects",
        "gitlab",
        "youtrack",
        "plane",
        "openproject",
        "redmine",
        "taiga"
    ]);
    let issue = json!({
        "type": "object",
        "properties": {
            "summary": {"type": "string", "minLength": 1, "maxLength": 240},
            "description": {"type": "string", "maxLength": 8000}
        },
        "required": ["summary"],
        "additionalProperties": false
    });
    let common = json!({
        "type": "object",
        "properties": {
            "provider": {"type": "string", "enum": providers.clone()},
            "baseUrl": {"type": "string", "maxLength": 1000, "description": "Optional HTTPS API/site URL. Required for Jira, YouTrack, OpenProject, Redmine, and Azure DevOps; loopback HTTP is allowed for local instances."},
            "token": {"type": "string", "minLength": 1, "maxLength": 4000, "description": "One-request access token. It is not stored by this server."},
            "target": {"type": "string", "maxLength": 500, "description": "Provider-specific project key, team ID, project, repository, or path."},
            "workspace": {"type": "string", "maxLength": 200},
            "projectId": {"type": "string", "maxLength": 200},
            "jiraUser": {"type": "string", "maxLength": 320},
            "jiraVersion": {"type": "string", "enum": ["2", "3"]},
            "issueType": {"type": "string", "maxLength": 100},
            "issue": issue.clone()
        },
        "required": ["provider", "token", "issue"],
        "additionalProperties": false
    });
    let update = json!({
        "type": "object",
        "properties": {
            "reference": {"type": "object", "description": "Saved remote issue reference returned by tracker_create_issue or tracker_list_issues.", "additionalProperties": true},
            "token": {"type": "string", "minLength": 1, "maxLength": 4000, "description": "One-request access token. It is not stored by this server."},
            "jiraUser": {"type": "string", "maxLength": 320},
            "issue": issue
        },
        "required": ["reference", "token", "issue"],
        "additionalProperties": false
    });
    let list = json!({
        "type": "object",
        "properties": {
            "provider": {"type": "string", "enum": providers},
            "baseUrl": {"type": "string", "maxLength": 1000},
            "token": {"type": "string", "minLength": 1, "maxLength": 4000, "description": "One-request access token. It is not stored by this server."},
            "target": {"type": "string", "maxLength": 500},
            "workspace": {"type": "string", "maxLength": 200},
            "projectId": {"type": "string", "maxLength": 200},
            "jiraUser": {"type": "string", "maxLength": 320},
            "jiraVersion": {"type": "string", "enum": ["2", "3"]},
            "cursor": {"type": "string", "maxLength": 4096, "description": "Opaque next-page cursor returned by the previous tracker_list_issues call."}
        },
        "required": ["provider", "token"],
        "additionalProperties": false
    });

    json!([
        {
            "name": "tracker_create_issue",
            "description": "Create an issue/story/work item in Jira, Linear, Shortcut, Azure DevOps, GitHub Issues, GitHub Projects, GitLab, YouTrack, Plane, OpenProject, Redmine, or Taiga. GitHub Projects creates a repository issue and adds it to the supplied projectId.",
            "inputSchema": common,
            "annotations": {"readOnlyHint": false, "destructiveHint": true, "openWorldHint": true}
        },
        {
            "name": "tracker_update_issue",
            "description": "Update the title and description of an explicitly linked remote issue. Never retries automatically.",
            "inputSchema": update,
            "annotations": {"readOnlyHint": false, "destructiveHint": true, "openWorldHint": true}
        },
        {
            "name": "tracker_list_issues",
            "description": "List up to 100 remote issues from a project/team/repository page. Follow nextCursor to continue, up to 10 pages. Multiplexer imports are additive and leave existing local tasks unchanged. For GitHub Projects, projectId lists Project V2 items.",
            "inputSchema": list,
            "annotations": {"readOnlyHint": true, "openWorldHint": true}
        },
        {
            "name": "github_projects_add_item",
            "description": "Add an existing GitHub issue or pull request node to a GitHub Projects V2 board.",
            "inputSchema": {"type":"object","properties":{"baseUrl":{"type":"string","maxLength":1000},"token":{"type":"string","minLength":1,"maxLength":4000},"projectId":{"type":"string","minLength":1,"maxLength":200},"contentId":{"type":"string","minLength":1,"maxLength":200}},"required":["token","projectId","contentId"],"additionalProperties":false},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "openWorldHint": true}
        },
        {
            "name": "github_projects_update_item_field",
            "description": "Set a GitHub Projects V2 single-select or text field for an existing project item. For a single-select field, pass the option's node ID as value.",
            "inputSchema": {"type":"object","properties":{"baseUrl":{"type":"string","maxLength":1000},"token":{"type":"string","minLength":1,"maxLength":4000},"projectId":{"type":"string","minLength":1,"maxLength":200},"itemId":{"type":"string","minLength":1,"maxLength":200},"fieldId":{"type":"string","minLength":1,"maxLength":200},"value":{"type":"string","maxLength":2000},"valueType":{"type":"string","enum":["text","single_select"]}},"required":["token","projectId","itemId","fieldId","value","valueType"],"additionalProperties":false},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "openWorldHint": true}
        }
    ])
}

fn response(id: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "result":result})
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "error":{"code":code,"message":message}})
}

fn process(frame: &Value, initialized: &mut bool) -> Option<Value> {
    let id = frame.get("id");
    let method = frame.get("method").and_then(Value::as_str);
    if frame.get("jsonrpc").and_then(Value::as_str) != Some("2.0") || method.is_none() {
        return id.map(|id| rpc_error(id, -32600, "Invalid JSON-RPC request"));
    }
    let method = method.unwrap_or_default();
    let id = match id {
        Some(id) => id,
        None => return None,
    };
    match method {
        "initialize" => {
            let requested = frame
                .pointer("/params/protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(MCP_VERSION);
            let version =
                if ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"].contains(&requested) {
                    requested
                } else {
                    MCP_VERSION
                };
            *initialized = true;
            Some(response(
                id,
                json!({
                    "protocolVersion":version,
                    "capabilities":{"tools":{"listChanged":false}},
                    "serverInfo":{"name":SERVER_NAME,"version":SERVER_VERSION},
                    "instructions":"Tracker credentials are supplied per tool call and are never saved. Writes affect external services and may not be reversible. Check uncertain outcomes before retrying."
                }),
            ))
        }
        "notifications/initialized" | "notifications/cancelled" => None,
        "ping" => Some(response(id, json!({}))),
        "tools/list" => {
            if !*initialized {
                return Some(rpc_error(id, -32002, "Initialize the MCP connection first"));
            }
            Some(response(id, json!({"tools":tool_definitions()})))
        }
        "tools/call" => {
            if !*initialized {
                return Some(rpc_error(id, -32002, "Initialize the MCP connection first"));
            }
            let name = frame
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            let args = frame
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match tracker::call(name, &args) {
                Ok(value) => Some(response(
                    id,
                    json!({
                        "content":[{"type":"text","text":serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_owned())}],
                        "structuredContent":value,
                        "isError":false
                    }),
                )),
                Err(error) => Some(response(
                    id,
                    json!({
                        "content":[{"type":"text","text":error}],
                        "isError":true
                    }),
                )),
            }
        }
        _ => Some(rpc_error(id, -32601, "Method not found")),
    }
}

fn main() {
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut initialized = false;
    loop {
        let mut line = Vec::new();
        let mut complete = false;
        loop {
            let buffer = match input.fill_buf() {
                Ok(buffer) => buffer,
                Err(error) => {
                    eprintln!("Could not read MCP input: {error}");
                    return;
                }
            };
            if buffer.is_empty() {
                if line.is_empty() {
                    return;
                }
                break;
            }
            let newline = buffer.iter().position(|byte| *byte == b'\n');
            let count = newline.map_or(buffer.len(), |index| index + 1);
            if line.len() + count > MAX_FRAME_BYTES {
                eprintln!("MCP frame exceeds the 64 KB limit");
                return;
            }
            line.extend_from_slice(&buffer[..count]);
            input.consume(count);
            if newline.is_some() {
                complete = true;
                break;
            }
        }
        if !complete && line.is_empty() {
            return;
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        let frame: Value = match serde_json::from_slice(&line) {
            Ok(frame) => frame,
            Err(_) => {
                let error = rpc_error(&Value::Null, -32700, "Parse error");
                let _ = writeln!(stdout, "{}", error);
                let _ = stdout.flush();
                continue;
            }
        };
        if let Some(reply) = process(&frame, &mut initialized) {
            if writeln!(stdout, "{}", reply).is_err() || stdout.flush().is_err() {
                break;
            }
        }
        if !complete {
            return;
        }
    }
}
