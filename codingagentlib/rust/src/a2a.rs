//! A2A (Agent2Agent) protocol server, client, and AgentCard builder.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static SEQ: AtomicU64 = AtomicU64::new(1);

fn next_seq() -> u64 {
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn utc_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let days = (seconds / 86_400) as i64;
    let day_seconds = seconds % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        day_seconds / 3600,
        day_seconds % 3600 / 60,
        day_seconds % 60
    )
}

const V1_STATES: &[(&str, &str)] = &[
    ("submitted", "TASK_STATE_SUBMITTED"),
    ("working", "TASK_STATE_WORKING"),
    ("completed", "TASK_STATE_COMPLETED"),
    ("failed", "TASK_STATE_FAILED"),
    ("canceled", "TASK_STATE_CANCELED"),
    ("input-required", "TASK_STATE_INPUT_REQUIRED"),
    ("rejected", "TASK_STATE_REJECTED"),
    ("auth-required", "TASK_STATE_AUTH_REQUIRED"),
];

fn legacy_part_to_v1(part: &Value) -> Option<Value> {
    match part["kind"]
        .as_str()
        .or_else(|| part["type"].as_str())
        .unwrap_or("text")
    {
        "text" => part["text"]
            .as_str()
            .map(|text| json!({"text":text,"mediaType":"text/plain"})),
        "data" => part["data"]
            .as_object()
            .map(|data| json!({"data":data,"mediaType":"application/json"})),
        _ => {
            let file = &part["file"];
            if let Some(url) = file["fileWithUri"].as_str() {
                Some(
                    json!({"url":url,"mediaType":file["mimeType"].as_str().unwrap_or("application/octet-stream")}),
                )
            } else {
                file["fileWithBytes"].as_str().map(|raw| json!({"raw":raw,"mediaType":file["mimeType"].as_str().unwrap_or("application/octet-stream")}))
            }
        }
    }
}

fn legacy_message_to_v1(message: &Value) -> Option<Value> {
    if !message.is_object() {
        return None;
    }
    let role = match message["role"].as_str().unwrap_or("") {
        "user" => "ROLE_USER",
        "agent" => "ROLE_AGENT",
        _ => "ROLE_UNSPECIFIED",
    };
    let parts = message["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(legacy_part_to_v1)
        .collect::<Vec<_>>();
    let message_id = message["messageId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("message-{}", next_seq()));
    let mut result = json!({"messageId":message_id,"role":role,"parts":parts});
    for key in [
        "contextId",
        "taskId",
        "metadata",
        "extensions",
        "referenceTaskIds",
    ] {
        if let Some(value) = message.get(key) {
            result[key] = value.clone();
        }
    }
    Some(result)
}

fn v1_message_to_legacy(message: &Value) -> Result<Value, &'static str> {
    if !message.is_object() || !message["parts"].is_array() {
        return Err("Invalid A2A message");
    }
    for key in ["messageId", "taskId", "contextId"] {
        if message.get(key).is_some() && message[key].as_str().filter(|s| !s.is_empty()).is_none() {
            return Err("A2A message IDs must be non-empty strings");
        }
    }
    let role = match message["role"].as_str().unwrap_or("") {
        "ROLE_USER" | "ROLE_UNSPECIFIED" => "user",
        "ROLE_AGENT" => "agent",
        other => other,
    };
    let parts = message["parts"].as_array().into_iter().flatten().filter_map(|part| {
        if let Some(text) = part["text"].as_str() { Some(json!({"kind":"text","text":text})) }
        else if let Some(data) = part["data"].as_object() { Some(json!({"kind":"data","data":data})) }
        else if let Some(url) = part["url"].as_str() { Some(json!({"kind":"file","file":{"fileWithUri":url,"mimeType":part["mediaType"].as_str().unwrap_or("")}})) }
        else { part["raw"].as_str().map(|raw| json!({"kind":"file","file":{"fileWithBytes":raw,"mimeType":part["mediaType"].as_str().unwrap_or("")}})) }
    }).collect::<Vec<_>>();
    let mut result =
        json!({"role":role,"messageId":message["messageId"].as_str().unwrap_or(""),"parts":parts});
    if result["messageId"] == "" {
        result["messageId"] = json!(format!("message-{}", next_seq()));
    }
    for key in [
        "contextId",
        "taskId",
        "metadata",
        "extensions",
        "referenceTaskIds",
    ] {
        if let Some(value) = message.get(key) {
            result[key] = value.clone();
        }
    }
    Ok(result)
}

fn legacy_task_to_v1(task: &Value) -> Value {
    let state = task["status"]["state"].as_str().unwrap_or("submitted");
    let v1_state = V1_STATES
        .iter()
        .find(|(legacy, _)| *legacy == state)
        .map(|(_, current)| *current)
        .unwrap_or("TASK_STATE_UNSPECIFIED");
    let mut status = json!({"state":v1_state});
    if let Some(value) = task["status"].get("timestamp") {
        status["timestamp"] = value.clone();
    }
    if let Some(message) = task["status"].get("message").and_then(legacy_message_to_v1) {
        status["message"] = message;
    }
    let mut result = json!({"id":task["id"],"contextId":task["contextId"].as_str().or_else(|| task["sessionId"].as_str()).unwrap_or(""),"status":status,
        "history":task["history"].as_array().into_iter().flatten().filter_map(legacy_message_to_v1).collect::<Vec<_>>(),
        "artifacts":task["artifacts"].as_array().into_iter().flatten().map(|artifact| {
            let mut result = artifact.as_object().cloned().unwrap_or_default();
            let artifact_id = result.remove("artifactId").filter(|value| value.as_str().is_some_and(|id| !id.is_empty())).unwrap_or_else(|| json!(format!("artifact-{}", next_seq())));
            let parts = artifact["parts"].as_array().into_iter().flatten().filter_map(legacy_part_to_v1).collect::<Vec<_>>();
            result.insert("artifactId".into(), artifact_id);
            result.insert("parts".into(), json!(parts));
            Value::Object(result)
        }).collect::<Vec<_>>()});
    if let Some(object) = task.as_object() {
        for (key, value) in object {
            if ![
                "id",
                "contextId",
                "sessionId",
                "kind",
                "status",
                "history",
                "artifacts",
            ]
            .contains(&key.as_str())
            {
                result[key] = value.clone();
            }
        }
    }
    result
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
fn b64url_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let a = chunk[0];
        let b = *chunk.get(1).unwrap_or(&0);
        let c = *chunk.get(2).unwrap_or(&0);
        out.push(B64[(a >> 2) as usize] as char);
        out.push(B64[(((a & 3) << 4) | (b >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64[(((b & 15) << 2) | (c >> 6)) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(B64[(c & 63) as usize] as char);
        }
    }
    out
}
fn b64url_decode(value: &str) -> Option<Vec<u8>> {
    if value.len() > 512 || value.contains('=') || value.len() % 4 == 1 {
        return None;
    }
    let mut bits = 0u32;
    let mut count = 0u8;
    let mut out = Vec::new();
    for byte in value.bytes() {
        let value = B64.iter().position(|candidate| *candidate == byte)? as u32;
        bits = (bits << 6) | value;
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
        }
        bits &= if count == 0 { 0 } else { (1u32 << count) - 1 };
    }
    if bits != 0 {
        return None;
    }
    Some(out)
}

fn valid_utc_timestamp(value: &str) -> bool {
    if !value.ends_with('Z') || value.len() < 20 || value.len() > 40 {
        return false;
    }
    let Some((date, time)) = value[..value.len() - 1].split_once('T') else {
        return false;
    };
    let date_parts = date.split('-').collect::<Vec<_>>();
    let time_parts = time.split(':').collect::<Vec<_>>();
    if date_parts.len() != 3
        || time_parts.len() != 3
        || date_parts[0].len() != 4
        || date_parts[1].len() != 2
        || date_parts[2].len() != 2
    {
        return false;
    }
    if !date_parts
        .iter()
        .all(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return false;
    }
    let Ok(month) = date_parts[1].parse::<u32>() else {
        return false;
    };
    let Ok(day) = date_parts[2].parse::<u32>() else {
        return false;
    };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    for (index, part) in time_parts.iter().enumerate() {
        let digits = if index == 2 {
            if let Some((whole, fraction)) = part.split_once('.') {
                if fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
                    return false;
                }
                whole
            } else {
                *part
            }
        } else {
            *part
        };
        if digits.len() != 2 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return false;
        }
    }
    let Ok(hour) = time_parts[0].parse::<u32>() else {
        return false;
    };
    let Ok(minute) = time_parts[1].parse::<u32>() else {
        return false;
    };
    let second = time_parts[2]
        .split('.')
        .next()
        .unwrap_or("")
        .parse::<u32>()
        .ok();
    hour < 24 && minute < 60 && second.is_some_and(|value| value < 60)
}

pub fn agent_card(
    name: &str,
    description: &str,
    url: &str,
    version: &str,
    streaming: bool,
) -> Value {
    json!({
        "name": name,
        "description": description,
        "url": url,
        "version": version,
        "protocolVersion": "0.3.0",
        "capabilities": {
            "streaming": streaming,
            "pushNotifications": false,
            "stateTransitionHistory": true
        },
        "defaultInputModes": ["text/plain", "application/json"],
        "defaultOutputModes": ["text/plain", "application/json"],
        "skills": [{
            "id": "coding-react",
            "name": "ReAct Coding",
            "description": "Plan, inspect, edit, and verify workspace tasks",
            "tags": ["coding", "react"]
        }]
    })
}

/// Build an A2A 1.0 AgentCard with a JSON-RPC interface and no streaming claims.
pub fn agent_card_v1(
    name: &str,
    description: &str,
    url: &str,
    version: &str,
    skills: &[Value],
) -> Value {
    let legacy = agent_card(name, description, url, version, false);
    let interface_url = if url.ends_with("/v1") {
        url.to_owned()
    } else {
        format!("{}/v1", url.trim_end_matches('/'))
    };
    let skills = if skills.is_empty() {
        legacy["skills"].clone()
    } else {
        Value::Array(
            skills
                .iter()
                .enumerate()
                .map(|(index, skill)| {
                    let id = skill
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|value| !value.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("skill_{}", index + 1));
                    json!({
                        "id": id,
                        "name": skill.get("name").and_then(Value::as_str).unwrap_or("Skill"),
                        "description": skill.get("description").and_then(Value::as_str).unwrap_or(""),
                        "tags": skill.get("tags").and_then(Value::as_array).cloned().unwrap_or_default()
                    })
                })
                .collect(),
        )
    };
    json!({
        "name":name,"description":description,
        "supportedInterfaces":[{"url":interface_url,"protocolBinding":"JSONRPC","protocolVersion":"1.0"}],
        "version":version,"capabilities":{"streaming":false,"pushNotifications":false},
        "defaultInputModes":legacy["defaultInputModes"],"defaultOutputModes":legacy["defaultOutputModes"],"skills":skills
    })
}

fn extract_text(message: &Value) -> String {
    if let Some(s) = message.as_str() {
        return s.trim().to_string();
    }
    message
        .get("parts")
        .and_then(|v| v.as_array())
        .map(|parts| {
            parts
                .iter()
                .filter(|p| {
                    p.get("kind")
                        .or_else(|| p.get("type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("text")
                        == "text"
                })
                .filter_map(|p| p.get("text").and_then(|v| v.as_str()))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string()
        })
        .unwrap_or_default()
}

pub type A2AHandler = Box<dyn FnMut(&str, &Value) -> Result<Value, String>>;

pub struct A2AServer {
    pub card: Value,
    pub tasks: HashMap<String, Value>,
    handler: Option<A2AHandler>,
}

impl A2AServer {
    pub fn new(card: Option<Value>, handler: Option<A2AHandler>) -> Self {
        Self {
            card: card.unwrap_or_else(|| {
                agent_card(
                    "CodingAgent",
                    "TLAL OS ReAct Coding Agent",
                    "http://127.0.0.1:8000/api/a2a",
                    "1.0.0",
                    false,
                )
            }),
            tasks: HashMap::new(),
            handler,
        }
    }

    pub fn handle(&mut self, frame: &Value) -> Value {
        if !frame.is_object()
            || frame.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0")
            || !frame.get("method").map(|v| v.is_string()).unwrap_or(false)
        {
            return json!({
                "jsonrpc": "2.0",
                "id": frame.get("id").cloned().unwrap_or(Value::Null),
                "error": { "code": -32600, "message": "Invalid A2A JSON-RPC request" }
            });
        }
        let req_id = frame.get("id").cloned().unwrap_or(Value::Null);
        let method = frame["method"].as_str().unwrap_or("");
        let params = frame.get("params").cloned().unwrap_or_else(|| json!({}));
        if !params.is_object() {
            return json!({"jsonrpc":"2.0","id":req_id,"error":{"code":-32602,"message":"A2A params must be an object"}});
        }

        match method {
            "tasks/send" | "message/send" => {
                let mut msg = params.get("message").cloned().unwrap_or_else(|| {
                    let goal = params.get("goal").and_then(|v| v.as_str()).unwrap_or("");
                    json!({ "role": "user", "parts": [{ "kind": "text", "text": goal }] })
                });
                if let Some(text) = msg.as_str() {
                    msg = json!({"role":"user","parts":[{"kind":"text","text":text}]});
                }
                if !msg.is_object() {
                    return json!({"jsonrpc":"2.0","id":req_id,"error":{"code":-32602,"message":"Invalid A2A message"}});
                }
                msg["kind"] = json!("message");
                if msg.get("messageId").is_none() {
                    msg["messageId"] = json!(format!("message-{}", next_seq()));
                }
                let goal = extract_text(&msg);
                if goal.is_empty() {
                    return json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": { "code": -32602, "message": "A2A message text is required" }
                    });
                }
                let task_id = params
                    .get("id")
                    .or_else(|| msg.get("taskId"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("task-{}", next_seq()));
                let session_id = params
                    .get("sessionId")
                    .or_else(|| msg.get("contextId"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("ctx-{}", next_seq()));
                let existing = self.tasks.contains_key(&task_id);
                let mut task = self.tasks.remove(&task_id).unwrap_or_else(|| {
                    json!({
                        "id": task_id,
                        "sessionId": session_id,
                        "contextId": session_id,
                        "kind": "task",
                        "status": { "state": "submitted", "timestamp": utc_now() },
                        "history": [msg.clone()],
                        "artifacts": []
                    })
                });
                if existing {
                    if let Some(h) = task.get_mut("history").and_then(|v| v.as_array_mut()) {
                        h.push(msg);
                    }
                }
                let updated = self.run_task(task, &goal, &params);
                self.tasks.insert(task_id, updated.clone());
                json!({ "jsonrpc": "2.0", "id": req_id, "result": updated })
            }
            "tasks/get" => {
                let id = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
                match self.tasks.get(id) {
                    Some(task) => json!({ "jsonrpc": "2.0", "id": req_id, "result": task }),
                    None => {
                        json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": -32001, "message": "Task not found" } })
                    }
                }
            }
            "tasks/cancel" => {
                let id = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
                match self.tasks.get_mut(id) {
                    Some(task) => {
                        if ["completed", "failed", "rejected", "canceled"]
                            .contains(&task["status"]["state"].as_str().unwrap_or(""))
                        {
                            return json!({"jsonrpc":"2.0","id":req_id,"error":{"code":-32002,"message":"Task is already terminal and cannot be canceled"}});
                        }
                        task["status"] = json!({ "state": "canceled", "timestamp": utc_now() });
                        json!({ "jsonrpc": "2.0", "id": req_id, "result": task })
                    }
                    None => {
                        json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": -32001, "message": "Task not found" } })
                    }
                }
            }
            "agent/authenticatedExtendedCard" => {
                json!({ "jsonrpc": "2.0", "id": req_id, "result": self.card })
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": { "code": -32601, "message": format!("Unsupported A2A method: {method}") }
            }),
        }
    }

    /// Handle synchronous A2A 1.0 JSON-RPC task methods. Streaming is explicitly unsupported.
    pub fn handle_v1(&mut self, frame: &Value) -> Value {
        let req_id = frame.get("id").cloned().unwrap_or(Value::Null);
        let fail = |code, message: &str| json!({"jsonrpc":"2.0","id":req_id,"error":{"code":code,"message":message}});
        if !frame.is_object()
            || frame["jsonrpc"].as_str() != Some("2.0")
            || frame["method"].as_str().is_none()
        {
            return fail(-32600, "Invalid A2A JSON-RPC request");
        }
        let method = frame["method"].as_str().unwrap_or("");
        let params = frame.get("params").cloned().unwrap_or_else(|| json!({}));
        if !params.is_object() {
            return fail(-32602, "A2A params must be an object");
        }
        if method == "SendStreamingMessage" || method == "SubscribeToTask" {
            return fail(-32004, "A2A streaming is not supported");
        }
        if method == "ListTasks" {
            let page_size = match params.get("pageSize") {
                None => 50,
                Some(value) => value
                    .as_u64()
                    .and_then(|value| usize::try_from(value).ok())
                    .unwrap_or(0),
            };
            if !(1..=100).contains(&page_size) {
                return fail(-32602, "pageSize must be an integer from 1 to 100");
            }
            let history_length = match params.get("historyLength") {
                None => 20,
                Some(value) => value.as_u64().unwrap_or(u64::MAX).min(101) as usize,
            };
            if history_length > 100 {
                return fail(-32602, "historyLength must be an integer from 0 to 100");
            }
            let include_artifacts = match params.get("includeArtifacts") {
                None => false,
                Some(Value::Bool(value)) => *value,
                _ => return fail(-32602, "includeArtifacts must be a boolean"),
            };
            let page_token = match params.get("pageToken") {
                None => "",
                Some(Value::String(value)) if value.len() <= 512 => value.as_str(),
                _ => return fail(-32602, "Invalid pageToken"),
            };
            let cursor = if page_token.is_empty() {
                None
            } else {
                let decoded = match b64url_decode(page_token)
                    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                {
                    Some(value) => value,
                    None => return fail(-32602, "Invalid pageToken"),
                };
                if !decoded.is_object()
                    || decoded.as_object().map(|object| object.len()) != Some(2)
                    || decoded["timestamp"].as_str().is_none()
                    || decoded["id"]
                        .as_str()
                        .filter(|value| !value.is_empty())
                        .is_none()
                {
                    return fail(-32602, "Invalid pageToken");
                }
                Some((
                    decoded["timestamp"].as_str().unwrap_or("").to_owned(),
                    decoded["id"].as_str().unwrap_or("").to_owned(),
                ))
            };
            let context_id = match params.get("contextId") {
                None => None,
                Some(Value::String(value)) if !value.is_empty() => Some(value.as_str()),
                _ => return fail(-32602, "contextId must be a non-empty string"),
            };
            let status = match params.get("status") {
                None => None,
                Some(Value::String(value))
                    if V1_STATES.iter().any(|(_, state)| *state == value) =>
                {
                    Some(value.as_str())
                }
                _ if params.get("status").is_some() => {
                    return fail(-32602, "status must be a valid A2A task state")
                }
                _ => None,
            };
            let timestamp_after = match params.get("statusTimestampAfter") {
                None => None,
                Some(Value::String(value)) if valid_utc_timestamp(value) => Some(value.as_str()),
                _ if params.get("statusTimestampAfter").is_some() => {
                    return fail(
                        -32602,
                        "statusTimestampAfter must be an ISO 8601 UTC timestamp",
                    )
                }
                _ => None,
            };
            let mut selected = self
                .tasks
                .values()
                .filter_map(|task| {
                    let mut wire = legacy_task_to_v1(task);
                    if context_id.is_some_and(|context| wire["contextId"].as_str() != Some(context))
                    {
                        return None;
                    }
                    let state = wire["status"]["state"]
                        .as_str()
                        .unwrap_or("TASK_STATE_UNSPECIFIED");
                    if status.is_some_and(|expected| state != expected) {
                        return None;
                    }
                    let timestamp = wire["status"]["timestamp"]
                        .as_str()
                        .unwrap_or("")
                        .to_owned();
                    if timestamp_after
                        .is_some_and(|after| timestamp.is_empty() || timestamp.as_str() < after)
                    {
                        return None;
                    }
                    if history_length == 0 {
                        wire.as_object_mut()?.remove("history");
                    } else if let Some(history) = wire["history"].as_array_mut() {
                        let start = history.len().saturating_sub(history_length);
                        *history = history[start..].to_vec();
                    }
                    if !include_artifacts {
                        wire.as_object_mut()?.remove("artifacts");
                    }
                    Some((
                        timestamp,
                        wire["id"].as_str().unwrap_or("").to_owned(),
                        wire,
                    ))
                })
                .collect::<Vec<_>>();
            selected.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| right.1.cmp(&left.1)));
            let total_size = selected.len();
            if let Some((timestamp, id)) = cursor {
                selected.retain(|item| item.0 < timestamp || item.0 == timestamp && item.1 < id);
            }
            let has_more = selected.len() > page_size;
            selected.truncate(page_size);
            let next_page_token = if has_more {
                selected
                    .last()
                    .map(|item| {
                        b64url_encode(
                            serde_json::to_string(&json!({"timestamp":item.0,"id":item.1}))
                                .unwrap_or_default()
                                .as_bytes(),
                        )
                    })
                    .unwrap_or_default()
            } else {
                String::new()
            };
            return json!({"jsonrpc":"2.0","id":req_id,"result":{"tasks":selected.into_iter().map(|item| item.2).collect::<Vec<_>>(),"totalSize":total_size,"pageSize":page_size,"nextPageToken":next_page_token}});
        }
        if method == "GetExtendedAgentCard" {
            let name = self.card["name"].as_str().unwrap_or("CodingAgent");
            let description = self.card["description"].as_str().unwrap_or("");
            let url = self.card["url"]
                .as_str()
                .unwrap_or("http://127.0.0.1:8000/api/a2a");
            let version = self.card["version"].as_str().unwrap_or("1.0.0");
            let skills = self.card["skills"].as_array().cloned().unwrap_or_default();
            let mut card = agent_card_v1(name, description, url, version, &skills);
            if let Some(modes) = self.card["defaultInputModes"].as_array() {
                card["defaultInputModes"] = json!(modes);
            }
            if let Some(modes) = self.card["defaultOutputModes"].as_array() {
                card["defaultOutputModes"] = json!(modes);
            }
            return json!({"jsonrpc":"2.0","id":req_id,"result":card});
        }
        let legacy_method = match method {
            "SendMessage" => "message/send",
            "GetTask" => "tasks/get",
            "CancelTask" => "tasks/cancel",
            _ => {
                return json!({"jsonrpc":"2.0","id":req_id,"error":{"code":-32601,"message":format!("Unsupported A2A method: {method}")}})
            }
        };
        let mut legacy_params = params.clone();
        if method == "SendMessage" {
            let mut message = match v1_message_to_legacy(&params["message"]) {
                Ok(value) => value,
                Err(error) => return fail(-32602, error),
            };
            if let Some(task_id) = message["taskId"].as_str() {
                let Some(task) = self.tasks.get(task_id) else {
                    return fail(-32001, "Task not found");
                };
                let context = task["contextId"]
                    .as_str()
                    .or_else(|| task["sessionId"].as_str())
                    .unwrap_or("")
                    .to_owned();
                if message
                    .get("contextId")
                    .and_then(Value::as_str)
                    .is_some_and(|value| value != context)
                {
                    return fail(-32602, "A2A contextId does not match the referenced task");
                }
                message["contextId"] = json!(context);
            }
            legacy_params["message"] = message;
        }
        let legacy = self.handle(
            &json!({"jsonrpc":"2.0","id":req_id,"method":legacy_method,"params":legacy_params}),
        );
        if legacy.get("error").is_some() {
            return legacy;
        }
        if legacy["result"].get("status").is_some() {
            let task = legacy_task_to_v1(&legacy["result"]);
            return json!({"jsonrpc":"2.0","id":req_id,"result":if method=="SendMessage" {json!({"task":task})} else {task}});
        }
        legacy
    }

    fn run_task(&mut self, mut task: Value, goal: &str, params: &Value) -> Value {
        let Some(handler) = self.handler.as_mut() else {
            task["status"] = json!({
                "state": "failed",
                "timestamp": utc_now(),
                "message": { "role": "agent", "parts": [{ "kind": "text", "text": "No A2A task handler configured" }] }
            });
            return task;
        };
        match handler(goal, params) {
            Ok(res) => {
                let status = res
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("complete");
                let state = match status {
                    "ask" | "waiting" | "paused" => "input-required",
                    "complete" | "done" => "completed",
                    _ => "failed",
                };
                let summary = res
                    .get("summary")
                    .or_else(|| res.get("question"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| res.to_string());
                let agent_msg = json!({ "role": "agent", "kind":"message", "messageId":format!("message-{}",next_seq()), "parts": [{ "kind": "text", "text": summary }] });
                if let Some(h) = task.get_mut("history").and_then(|v| v.as_array_mut()) {
                    h.push(agent_msg.clone());
                }
                if let Some(a) = task.get_mut("artifacts").and_then(|v| v.as_array_mut()) {
                    a.push(json!({
                        "artifactId": format!("art-{}", next_seq()),
                        "name": "react-result",
                        "parts": [
                            { "kind": "text", "text": summary },
                            { "kind": "data", "data": res }
                        ]
                    }));
                }
                task["status"] =
                    json!({ "state": state, "timestamp": utc_now(), "message": agent_msg });
            }
            Err(err) => {
                let err_msg =
                    json!({ "role": "agent", "parts": [{ "kind": "text", "text": err }] });
                if let Some(h) = task.get_mut("history").and_then(|v| v.as_array_mut()) {
                    h.push(err_msg.clone());
                }
                task["status"] =
                    json!({ "state": "failed", "timestamp": utc_now(), "message": err_msg });
            }
        }
        task
    }
}

pub struct A2AClient<F> {
    pub endpoint: String,
    request: F,
    next_id: u64,
    protocol_version: String,
}

/// Options for one bounded A2A v1 task-list page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct A2AListTasksOptions {
    pub context_id: Option<String>,
    pub status: Option<String>,
    pub page_size: Option<usize>,
    pub page_token: Option<String>,
    pub history_length: Option<usize>,
    pub include_artifacts: bool,
    pub status_timestamp_after: Option<String>,
}

impl Default for A2AListTasksOptions {
    fn default() -> Self {
        Self {
            context_id: None,
            status: None,
            page_size: Some(50),
            page_token: None,
            history_length: Some(20),
            include_artifacts: false,
            status_timestamp_after: None,
        }
    }
}

impl A2AListTasksOptions {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn context_id(mut self, value: impl Into<String>) -> Self {
        self.context_id = Some(value.into());
        self
    }
    pub fn status(mut self, value: impl Into<String>) -> Self {
        self.status = Some(value.into());
        self
    }
    pub fn page_size(mut self, value: usize) -> Self {
        self.page_size = Some(value);
        self
    }
    pub fn page_token(mut self, value: impl Into<String>) -> Self {
        self.page_token = Some(value.into());
        self
    }
    pub fn history_length(mut self, value: usize) -> Self {
        self.history_length = Some(value);
        self
    }
    pub fn include_artifacts(mut self, value: bool) -> Self {
        self.include_artifacts = value;
        self
    }
    pub fn status_timestamp_after(mut self, value: impl Into<String>) -> Self {
        self.status_timestamp_after = Some(value.into());
        self
    }
}

impl<F> A2AClient<F>
where
    F: FnMut(&str, &Value) -> Result<Value, String>,
{
    pub fn new(endpoint: impl Into<String>, request: F) -> Result<Self, String> {
        let endpoint = endpoint.into();
        crate::providers::validate_config(&endpoint, "a2a").map_err(|e| e.message)?;
        Ok(Self {
            endpoint,
            request,
            next_id: 0,
            protocol_version: "0.3".into(),
        })
    }

    /// Select the JSON-RPC method dialect. The injected transport remains responsible
    /// for sending the matching A2A-Version header and targeting the correct endpoint.
    pub fn with_protocol_version(mut self, version: &str) -> Result<Self, String> {
        if !matches!(version, "0.3" | "0.3.0" | "1.0") {
            return Err("A2A protocol version must be 0.3 or 1.0".into());
        }
        self.protocol_version = if version == "1.0" { "1.0" } else { "0.3" }.into();
        Ok(self)
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let frame = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let reply = (self.request)(&self.endpoint, &frame)?;
        if reply.get("id").and_then(|v| v.as_u64()) != Some(id) {
            return Err("A2A response identity mismatch".into());
        }
        if let Some(err) = reply.get("error") {
            return Err(err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("A2A call failed")
                .to_string());
        }
        let result = reply.get("result").cloned().unwrap_or(Value::Null);
        if self.protocol_version == "1.0" && method == "SendMessage" {
            return Ok(result
                .get("task")
                .or_else(|| result.get("message"))
                .cloned()
                .unwrap_or(result));
        }
        Ok(result)
    }

    pub fn send_task(
        &mut self,
        goal: &str,
        task_id: Option<&str>,
        session_id: Option<&str>,
    ) -> Result<Value, String> {
        let message = if self.protocol_version == "1.0" {
            json!({ "role": "ROLE_USER", "messageId": format!("message-{}", next_seq()), "parts": [{ "text": goal, "mediaType": "text/plain" }] })
        } else {
            json!({ "role": "user", "kind": "message", "messageId": format!("message-{}",next_seq()), "parts": [{ "kind": "text", "text": goal }] })
        };
        let mut params = json!({ "message": message });
        if let Some(tid) = task_id {
            params["message"]["taskId"] = json!(tid);
        }
        if let Some(sid) = session_id {
            params["message"]["contextId"] = json!(sid);
        }
        self.call(
            if self.protocol_version == "1.0" {
                "SendMessage"
            } else {
                "message/send"
            },
            params,
        )
    }

    pub fn get_task(&mut self, task_id: &str) -> Result<Value, String> {
        self.call(
            if self.protocol_version == "1.0" {
                "GetTask"
            } else {
                "tasks/get"
            },
            json!({ "id": task_id }),
        )
    }

    pub fn cancel_task(&mut self, task_id: &str) -> Result<Value, String> {
        self.call(
            if self.protocol_version == "1.0" {
                "CancelTask"
            } else {
                "tasks/cancel"
            },
            json!({ "id": task_id }),
        )
    }

    /// List one bounded page of A2A v1 tasks. The injected transport must use the
    /// A2A v1 endpoint and `A2A-Version: 1.0` header.
    pub fn list_tasks(
        &mut self,
        context_id: Option<&str>,
        status: Option<&str>,
        page_size: usize,
        page_token: Option<&str>,
        history_length: usize,
        include_artifacts: bool,
        status_timestamp_after: Option<&str>,
    ) -> Result<Value, String> {
        self.list_tasks_with_options(A2AListTasksOptions {
            context_id: context_id.map(str::to_owned),
            status: status.map(str::to_owned),
            page_size: Some(page_size),
            page_token: page_token.map(str::to_owned),
            history_length: Some(history_length),
            include_artifacts,
            status_timestamp_after: status_timestamp_after.map(str::to_owned),
        })
    }

    /// List one bounded A2A v1 task page using fluent options.
    pub fn list_tasks_with_options(
        &mut self,
        options: A2AListTasksOptions,
    ) -> Result<Value, String> {
        if self.protocol_version != "1.0" {
            return Err("Task listing requires A2A protocol version 1.0".into());
        }
        let page_size = options.page_size.unwrap_or(50);
        let history_length = options.history_length.unwrap_or(20);
        if !(1..=100).contains(&page_size) {
            return Err("A2A page_size must be 1..100".into());
        }
        if history_length > 100 {
            return Err("A2A history_length must be 0..100".into());
        }
        let mut params = json!({
            "pageSize": page_size,
            "historyLength": history_length,
            "includeArtifacts": options.include_artifacts
        });
        if let Some(value) = options.context_id {
            params["contextId"] = json!(value);
        }
        if let Some(value) = options.status {
            params["status"] = json!(value);
        }
        if let Some(value) = options.page_token {
            params["pageToken"] = json!(value);
        }
        if let Some(value) = options.status_timestamp_after {
            params["statusTimestampAfter"] = json!(value);
        }
        self.call("ListTasks", params)
    }
}
