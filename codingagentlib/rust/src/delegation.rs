//! Host-owned delegation receipts. Model claims cannot manufacture child evidence.
use crate::{
    runtime::{hash, text, Runtime},
    CancelHandle, Result, RunOptions,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn response(runtime: &Runtime, id: &str, value: &Value, tools: &[&str]) -> Result<()> {
    let saved = runtime.sessions.get(id).ok_or("Unknown parent session")?;
    if saved["status"] != "running"
        || saved["pending"].is_null()
        || value["sessionId"] != id
        || value["step"] != saved["pending"]
        || !value["step"].is_u64()
    {
        return Err("Delegation requires the current reserved parent turn".into());
    }
    if value["status"] != "act"
        || text(value, "plan")?.trim().is_empty()
        || !tools.contains(&text(&value["action"], "tool")?)
        || !value["action"]["args"].is_object()
    {
        return Err("Invalid host delegation action".into());
    }
    let empty = json!([]);
    let tasks = value
        .get("tasks")
        .or_else(|| crate::planning::latest(&saved["events"]))
        .unwrap_or(&empty);
    crate::planning::validate(tasks)?;
    crate::planning::action(tasks, &value["action"])
}
pub(crate) fn begin(
    runtime: &mut Runtime,
    id: &str,
    value: &Value,
    cancel: &CancelHandle,
) -> Result<Value> {
    if cancel.is_cancelled() {
        return Err("Delegation cancelled".into());
    }
    response(runtime, id, value, &["spawn_agent", "spawn_agents"])?;
    begin_ticket(runtime, id, value, "delegation")
}
pub(crate) fn begin_task_message(
    runtime: &mut Runtime,
    id: &str,
    value: &Value,
    cancel: &CancelHandle,
) -> Result<Value> {
    if cancel.is_cancelled() {
        return Err("Task message cancelled".into());
    }
    response(runtime, id, value, &["send_task_message"])?;
    let args = &value["action"]["args"];
    if args.as_object().is_none_or(|map| {
        map.keys()
            .any(|key| !["targetTaskId", "message", "taskId"].contains(&key.as_str()))
    }) || text(args, "targetTaskId")?.is_empty()
        || text(args, "targetTaskId")?.len() > 100
        || text(args, "message")?.trim().is_empty()
        || text(args, "message")?.chars().count() > 4000
    {
        return Err("Invalid bounded task message action".into());
    }
    begin_ticket(runtime, id, value, "task_message")
}
fn begin_ticket(runtime: &mut Runtime, id: &str, value: &Value, kind: &str) -> Result<Value> {
    if runtime.sessions[id]["delegationUncertain"] == true {
        return Err("Inspect uncertain child work manually before starting a new run".into());
    }
    if !runtime.sessions[id]["delegationPending"].is_null() {
        return Err("Inspect the existing delegation before starting another".into());
    }
    let call = format!("{id}_{}", value["step"]);
    let fingerprint = hash(&serde_json::to_vec(&value["action"])?);
    let ticket = json!({"callId":call,"tool":value["action"]["tool"],"step":value["step"],"fingerprint":fingerprint,"children":[],"manifest":runtime.manifest()?});
    runtime.sessions.get_mut(id).unwrap()["delegationPending"] = ticket.clone();
    runtime.sessions.get_mut(id).unwrap()["pending"] = Value::Null;
    runtime.sessions.get_mut(id).unwrap()["invalid"] = json!(0);
    runtime.sessions.get_mut(id).unwrap()["receipts"][&call] =
        json!({"state":"running","fingerprint":fingerprint,"kind":kind});
    runtime.event(id, "assistant", value.clone())?;
    runtime.event(
        id,
        "action",
        json!({"id":call,"tool":value["action"]["tool"],"args":value["action"]["args"]}),
    )?;
    Ok(json!({"callId":call,"step":ticket["step"]}))
}
pub(crate) fn finish_task_message(runtime: &mut Runtime, id: &str, args: &Value) -> Result<Value> {
    let ticket = runtime.sessions.get(id).ok_or("Unknown parent")?["delegationPending"].clone();
    if ticket.is_null()
        || ticket["callId"] != args["callId"]
        || ticket["tool"] != "send_task_message"
    {
        return Err("Unknown or already finalized task message".into());
    }
    let result = args.get("result").ok_or("Missing task message result")?;
    let message_id = text(result, "messageId")?;
    let target_id = text(result, "targetTaskId")?;
    let status = text(result, "status")?;
    if (status == "delivered" && message_id.is_empty())
        || message_id.len() > 100
        || target_id.is_empty()
        || target_id.len() > 100
        || !["delivered", "failed"].contains(&status)
    {
        return Err("Invalid task message receipt".into());
    }
    let target_title = result
        .get("targetTitle")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(160)
        .collect::<String>();
    let error = result
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(800)
        .collect::<String>();
    let observation = json!({"id":ticket["callId"],"tool":"send_task_message","ok":status=="delivered","result":{"format":"codingagentlib/task-message-receipt/v1","messageId":message_id,"targetTaskId":target_id,"targetTitle":target_title,"status":status,"error":error,"note":"A delivered receipt means the target inbox saved the message. The recipient must accept it and start or resume explicitly; no task was launched."}});
    let call = ticket["callId"]
        .as_str()
        .ok_or("Invalid task message ticket")?;
    runtime.sessions.get_mut(id).unwrap()["receipts"][call] =
        json!({"state":"complete","fingerprint":ticket["fingerprint"],"observation":observation});
    runtime.sessions.get_mut(id).unwrap()["delegationPending"] = Value::Null;
    runtime.event(id, "observation", observation.clone())?;
    Ok(observation)
}
pub(crate) fn child(
    runtime: &mut Runtime,
    parent: &str,
    args: &Value,
    cancel: &CancelHandle,
) -> Result<Value> {
    if cancel.is_cancelled()
        || runtime.sessions.get(parent).ok_or("Unknown parent")?["status"] != "running"
    {
        return Err("Parent delegation is no longer running".into());
    }
    let ticket = runtime.sessions[parent]["delegationPending"].clone();
    if ticket.is_null() || args["callId"] != ticket["callId"] {
        return Err("Unknown delegation ticket".into());
    }
    if ticket["children"]
        .as_array()
        .ok_or("Invalid delegation ticket")?
        .len()
        >= 16
    {
        return Err("Delegation child limit reached".into());
    }
    let role = text(args, "role")?;
    if role.is_empty()
        || role.len() > 64
        || !role
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return Err("Invalid host role".into());
    }
    let id = runtime.start(
        text(args, "goal")?,
        &RunOptions {
            allow_edits: args["allowEdits"] == true
                && runtime.sessions[parent]["allowEdits"] == true,
            allow_commands: args["allowCommands"] == true
                && runtime.sessions[parent]["allowCommands"] == true,
            ..Default::default()
        },
    )?;
    runtime.sessions.get_mut(&id).unwrap()["parentDelegation"] =
        json!({"parent":parent,"callId":ticket["callId"],"role":role});
    runtime.sessions.get_mut(parent).unwrap()["delegationPending"]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!(id));
    runtime.event(&id,"user",json!({"status":"delegation_role","role":role,"parentSession":parent,"note":"Host-assigned role; permissions remain capped by the parent."}))?;
    runtime.event(
        parent,
        "delegation_child",
        json!({"sessionId":id,"role":role,"callId":ticket["callId"]}),
    )?;
    runtime.session(&id)
}
pub(crate) fn finish(runtime: &mut Runtime, id: &str, args: &Value) -> Result<Value> {
    let ticket = runtime.sessions.get(id).ok_or("Unknown parent")?["delegationPending"].clone();
    if ticket.is_null() || ticket["callId"] != args["callId"] {
        return Err("Unknown or already finalized delegation".into());
    }
    let mut children = vec![];
    for child in ticket["children"].as_array().ok_or("Invalid ticket")? {
        let child = child.as_str().ok_or("Invalid child ID")?;
        runtime.pause_owned_processes(child);
        if runtime.sessions[child]["status"] == "running" {
            runtime.pause(child)?;
        }
        let saved = &runtime.sessions[child];
        let receipts=saved["receipts"].as_object().ok_or("Invalid child receipts")?.iter().map(|(call,entry)|{
   let obs=&entry["observation"];let result=&obs["result"];
   json!({"callId":call,"state":entry["state"],"tool":obs["tool"],"ok":obs["ok"],"exitCode":result["exitCode"],"path":result["path"],"hash":result["hash"],"checks":obs["checks"],
    "stdoutPreview":result["stdout"].as_str().unwrap_or("").chars().take(2000).collect::<String>(),"stderrPreview":result["stderr"].as_str().unwrap_or("").chars().take(4000).collect::<String>(),"error":obs["error"]})
  }).collect::<Vec<_>>();
        children.push(json!({"sessionId":child,"role":saved["parentDelegation"]["role"],"status":saved["status"],"outcome":saved["events"].as_array().unwrap().iter().rev().find(|e|e["kind"]=="assistant"&&e["value"]["status"]=="done").map(|e|e["value"]["outcome"].clone()).unwrap_or(Value::Null),"receipts":receipts,"verified":saved["verified"]}));
    }
    let uncertain = children.iter().any(|child| {
        child["receipts"]
            .as_array()
            .is_some_and(|receipts| receipts.iter().any(|receipt| receipt["state"] == "running"))
    });
    if uncertain {
        runtime.sessions.get_mut(id).unwrap()["delegationUncertain"] = json!(true);
    }
    let current = runtime.manifest()?;
    let before = &ticket["manifest"];
    let mut paths = BTreeSet::new();
    for map in [before, &current] {
        for path in map.as_object().ok_or("Invalid manifest")?.keys() {
            if before[path] != current[path] {
                paths.insert(path.clone());
            }
        }
    }
    let changed=paths.iter().map(|path|json!({"kind":"workspace","path":path,"hash":current.get(path).cloned().unwrap_or(json!("missing"))})).collect::<Vec<_>>();
    if !changed.is_empty() {
        let saved = runtime.sessions.get_mut(id).unwrap();
        saved["edited"] = json!(true);
        saved["verified"] = json!(false);
        saved["delegatedChanges"] = json!(true);
        let mut known = saved["delegationFiles"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        known.extend(changed.clone());
        saved["delegationFiles"] = json!(known);
    }
    let observation = json!({"id":ticket["callId"],"tool":ticket["tool"],"ok":args["ok"]==true,"result":{"format":"codingagentlib/agent-group-v1","children":children,"uncertain":uncertain,"observedChanges":changed,"hostResults":args["results"],"resources":args["resources"],"note":"Native child receipts and observed workspace hashes, not a certification of task correctness. Changes require current parent verification; source causes may include concurrent external edits."}});
    let call = ticket["callId"].as_str().unwrap();
    runtime.sessions.get_mut(id).unwrap()["receipts"][call] =
        json!({"state":"complete","fingerprint":ticket["fingerprint"],"observation":observation});
    runtime.sessions.get_mut(id).unwrap()["delegationPending"] = Value::Null;
    runtime.event(id, "observation", observation.clone())?;
    Ok(observation)
}
pub(crate) fn inspect(runtime: &mut Runtime, id: &str, value: &Value) -> Result<Value> {
    response(runtime, id, value, &["read_agent_session"])?;
    let args = &value["action"]["args"];
    let child = text(args, "sessionId")?;
    let saved = runtime.sessions.get(child).ok_or("Unknown child session")?;
    let mut cursor = child;
    let mut valid = false;
    for _ in 0..4 {
        let parent = runtime
            .sessions
            .get(cursor)
            .and_then(|s| s["parentDelegation"]["parent"].as_str());
        match parent {
            Some(parent) if parent == id => {
                valid = true;
                break;
            }
            Some(parent) => cursor = parent,
            None => break,
        }
    }
    if !valid {
        return Err("Session does not belong to this delegation tree".into());
    }
    let offset = args
        .get("offset")
        .map(|v| v.as_u64().ok_or("Invalid offset"))
        .transpose()?
        .unwrap_or(0) as usize;
    let limit = args
        .get("limit")
        .map(|v| v.as_u64().ok_or("Invalid limit"))
        .transpose()?
        .unwrap_or(6000) as usize;
    if !(100..=20000).contains(&limit) {
        return Err("Limit must be 100..20000".into());
    }
    let raw = serde_json::to_string(saved)?;
    let chars = raw.chars().collect::<Vec<_>>();
    if offset > chars.len() {
        return Err("Offset exceeds session length".into());
    }
    let end = (offset + limit).min(chars.len());
    let call = format!("{id}_{}", value["step"]);
    let observation = json!({"id":call,"tool":"read_agent_session","ok":true,"result":{"sessionId":child,"text":chars[offset..end].iter().collect::<String>(),"nextOffset":end,"done":end==chars.len(),"totalCharacters":chars.len()}});
    runtime.sessions.get_mut(id).unwrap()["pending"] = Value::Null;
    runtime.sessions.get_mut(id).unwrap()["invalid"] = json!(0);
    runtime.sessions.get_mut(id).unwrap()["receipts"][&call] = json!({"state":"complete","fingerprint":hash(&serde_json::to_vec(&value["action"])?),"observation":observation});
    runtime.event(id, "assistant", value.clone())?;
    runtime.event(id, "observation", observation.clone())?;
    Ok(json!({"status":"continue","observation":observation,"sessionId":id}))
}

pub(crate) fn reject(runtime: &mut Runtime, id: &str, value: &Value, error: &str) -> Result<Value> {
    let saved = runtime.sessions.get_mut(id).ok_or("Unknown parent")?;
    saved["pending"] = Value::Null;
    let invalid = saved["invalid"].as_u64().unwrap_or(0) + 1;
    saved["invalid"] = json!(invalid);
    runtime.event(
        id,
        "protocol_error",
        json!({"step":value["step"],"error":error}),
    )?;
    if invalid >= 3 {
        runtime.pause(id)?;
    }
    Ok(
        json!({"status":if invalid>=3 {"waiting"}else{"retry"},"error":error,"invalidPlans":invalid,"sessionId":id}),
    )
}
