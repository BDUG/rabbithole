//! Bounded, read-only search over the current host tool catalogue.
use crate::Result;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const FORMAT: &str = "codingagentlib/tool-discovery-v1";
const NOTE: &str = "Descriptions only. Discovery does not grant permissions or execute tools. Current host catalogue and permission checks remain authoritative.";
const CORE: &[&str] = &[
    "read_project_instructions",
    "discover_tools",
    "discover_host_tools",
    "list_files",
    "read_file",
    "search",
    "read_context",
    "read_history",
    "read_command_output",
    "run_command",
    "nodejs",
    "python3",
    "write_file",
    "replace_text",
    "apply_edits",
    "read_current_project",
    "apply_project",
    "read_script",
    "write_script",
    "run_script",
    "script_run",
    "memory_read",
    "memory_recall",
    "skill_read",
    "catalog_read",
    "workflow_read",
];
fn schema_characters(tools: &[Value]) -> usize {
    serde_json::to_string(tools)
        .map(|value| value.chars().count())
        .unwrap_or(0)
}
const PURPOSE_GROUPS: &[(&str, &str, &[&str])] = &[
    (
        "workspace",
        "Workspace files and code",
        &[
            "file",
            "files",
            "workspace",
            "code",
            "edit",
            "patch",
            "diagnostic",
            "symbol",
            "git",
            "change",
        ],
    ),
    (
        "commands",
        "Commands and runtimes",
        &["command", "terminal", "node", "python", "process"],
    ),
    (
        "web",
        "Web and browser research",
        &["web", "browser", "research", "fetch"],
    ),
    (
        "knowledge",
        "Project knowledge and data",
        &["knowledge", "database", "catalog", "rag", "graph"],
    ),
    (
        "memory",
        "Conversation and project memory",
        &["memory", "history"],
    ),
    (
        "skills_workflows",
        "Skills and workflows",
        &["skill", "workflow"],
    ),
    (
        "scripts",
        "Managed scripts and environments",
        &["script", "python_env"],
    ),
    (
        "agents",
        "Agents and delegation",
        &["agent", "fleet", "delegate"],
    ),
];

fn purpose_group(tool: &Value) -> String {
    for key in ["purposeGroup", "group", "purpose"] {
        if let Some(value) = tool.get(key).and_then(Value::as_str) {
            if value.len() <= 40
                && value
                    .as_bytes()
                    .first()
                    .map_or(false, |b| b.is_ascii_lowercase())
                && value
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            {
                return value.to_owned();
            }
        }
    }
    let name = tool["name"].as_str().unwrap_or("").to_lowercase();
    let parts: BTreeSet<&str> = name.split(|ch: char| !ch.is_ascii_alphanumeric()).collect();
    for (id, _, terms) in PURPOSE_GROUPS {
        if terms
            .iter()
            .any(|term| parts.contains(*term) || (term.contains('_') && name.contains(*term)))
        {
            return (*id).to_owned();
        }
    }
    "other".to_owned()
}

fn groups(tools: &[Value]) -> Vec<Value> {
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for tool in tools.iter().filter(|tool| tool["name"].is_string()) {
        *counts.entry(purpose_group(tool)).or_default() += 1;
    }
    counts
        .into_iter()
        .map(|(id, count)| {
            let label = PURPOSE_GROUPS
                .iter()
                .find(|(key, _, _)| *key == id.as_str())
                .map(|(_, label, _)| (*label).to_owned())
                .unwrap_or_else(|| id.replace('_', " "));
            json!({"id":id,"label":label,"count":count})
        })
        .collect()
}

/// Select a bounded model-facing slice. Returned definitions remain descriptions
/// only; the runtime must still authorize and validate every call independently.
pub fn progressive(
    tools: &[Value],
    goal: &str,
    events: &[Value],
    target: usize,
    required: &[String],
) -> (Vec<Value>, Value) {
    let target = target.clamp(CORE.len(), 100);
    let full_schema_characters = schema_characters(tools);
    let by_name: std::collections::BTreeMap<&str, &Value> = tools
        .iter()
        .filter_map(|tool| tool["name"].as_str().map(|name| (name, tool)))
        .collect();
    if tools.len() <= target || !by_name.contains_key("discover_tools") {
        return (
            tools.to_vec(),
            json!({"format":FORMAT,"mode":if tools.len()<=target {"full"} else {"runtime-unavailable"},"totalTools":tools.len(),"advertisedTools":tools.len(),"target":target,"overTarget":tools.len()>target,"fullSchemaCharacters":full_schema_characters,"advertisedSchemaCharacters":full_schema_characters,"directory":groups(tools),"note":NOTE}),
        );
    }
    let boundary = events
        .iter()
        .rposition(|event| event["kind"] == "user")
        .map(|index| index + 1)
        .unwrap_or(0);
    let followup = boundary.checked_sub(1).and_then(|index| events.get(index));
    let recent = &events[boundary..];
    let mut chosen = BTreeSet::<String>::new();
    for name in required {
        if chosen.len() < target && by_name.contains_key(name.as_str()) {
            chosen.insert(name.clone());
        }
    }
    for name in CORE {
        if chosen.len() < target && by_name.contains_key(name) {
            chosen.insert((*name).to_owned());
        }
    }
    if let Some(discovery) = recent.iter().rev().find(|event| {
        (event["kind"] == "observation" || event["kind"] == "tool_result")
            && (event["value"]["tool"] == "discover_tools"
                || event["value"]["tool"] == "discover_host_tools")
            && event["value"]["ok"] == true
    }) {
        if let Some(discovered) = discovery["value"]["result"]["tools"].as_array() {
            for tool in discovered {
                if let Some(name) = tool["name"].as_str() {
                    if chosen.len() < target && by_name.contains_key(name) {
                        chosen.insert(name.to_owned());
                    }
                }
            }
        }
    }
    let tool_events = recent
        .iter()
        .filter(|event| event["kind"] == "observation" || event["kind"] == "tool_result")
        .collect::<Vec<_>>();
    for event in tool_events.iter().rev().take(6) {
        if chosen.len() >= target {
            break;
        }
        if let Some(name) = event["value"]["tool"].as_str() {
            if by_name.contains_key(name) {
                chosen.insert(name.to_owned());
            }
        }
    }
    let mut workflows = BTreeMap::<String, String>::new();
    for event in &tool_events {
        let value = &event["value"];
        if let (Some(tool), Some(run_id), Some(status)) = (
            value["tool"].as_str(),
            value["result"]["runId"].as_str(),
            value["result"]["status"].as_str(),
        ) {
            if tool.starts_with("workflow_") {
                workflows.insert(run_id.to_owned(), status.to_owned());
            }
        }
    }
    if workflows
        .values()
        .any(|status| status != "complete" && status != "abandoned")
    {
        for name in ["workflow_status", "workflow_continue", "workflow_abandon"] {
            if chosen.len() < target && by_name.contains_key(name) {
                chosen.insert(name.to_owned());
            }
        }
    }
    let mut query = goal.chars().take(4000).collect::<String>().to_lowercase();
    if let Some(followup) = followup {
        query.push(' ');
        query.push_str(
            followup["value"]["text"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(1000)
                .collect::<String>()
                .to_lowercase()
                .as_str(),
        );
    }
    let terms: BTreeSet<String> = query
        .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_')
        .filter(|term| term.len() >= 3)
        .map(str::to_owned)
        .take(64)
        .collect();
    let mut ranked = tools
        .iter()
        .filter_map(|tool| {
            let name = tool["name"].as_str()?;
            if chosen.contains(name) {
                return None;
            }
            let encoded = serde_json::to_string(tool)
                .unwrap_or_default()
                .chars()
                .take(12000)
                .collect::<String>()
                .to_lowercase();
            let score: usize = terms
                .iter()
                .map(|term| {
                    (if name.to_lowercase().contains(term) {
                        5
                    } else {
                        0
                    }) + (if encoded.contains(term) { 1 } else { 0 })
                })
                .sum();
            Some((score, name.to_owned(), tool.clone()))
        })
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    for (_, name, _) in &ranked {
        if chosen.len() >= target {
            break;
        }
        chosen.insert(name.clone());
    }
    let selected = tools
        .iter()
        .filter(|tool| {
            tool["name"]
                .as_str()
                .is_some_and(|name| chosen.contains(name))
        })
        .cloned()
        .collect::<Vec<_>>();
    let metadata = json!({"format":FORMAT,"mode":"progressive","totalTools":tools.len(),"advertisedTools":selected.len(),"target":target,"overTarget":selected.len()>target,"fullSchemaCharacters":full_schema_characters,"advertisedSchemaCharacters":schema_characters(&selected),"directory":groups(tools),"note":"Tool discovery loads descriptions only, grants no permissions and executes no discovered tool. Use discover_tools to load exact current definitions for a later turn. Only advertised tools are accepted for this turn."});
    (selected, metadata)
}

pub fn search(tools: &[Value], args: &Value) -> Result<Value> {
    let query = match args.get("query") {
        None => String::new(),
        Some(Value::String(value)) if value.chars().count() <= 4000 => value.to_lowercase(),
        _ => return Err("Query must be text no longer than 4000 characters".into()),
    };
    let group = match args.get("group") {
        None => "",
        Some(Value::String(value)) if value.len() <= 40 => value.as_str(),
        _ => return Err("Group must be a name no longer than 40 characters".into()),
    };
    let list_groups = match args.get("listGroups") {
        None => false,
        Some(Value::Bool(value)) => *value,
        _ => return Err("listGroups must be boolean".into()),
    };
    if list_groups && !group.is_empty() {
        return Err("Choose either a purpose group or listGroups".into());
    }
    if list_groups {
        let available = groups(tools);
        let total = available.len();
        return Ok(
            json!({"format":FORMAT,"stage":"groups","groups":available,"totalMatches":total,"done":true,"note":"Purpose groups are descriptive metadata only. Select a group or search for tool definitions; discovery never grants permissions or executes tools."}),
        );
    }
    let requested = match args.get("names") {
        None => vec![],
        Some(Value::Array(values)) if values.len() <= 20 => values
            .iter()
            .map(|value| -> Result<&str> {
                value
                    .as_str()
                    .ok_or_else(|| "Names must contain only strings".into())
            })
            .collect::<Result<Vec<_>>>()?,
        _ => return Err("Names must contain at most 20 exact tool names".into()),
    };
    let offset = match args.get("offset") {
        None => 0usize,
        Some(value) => {
            let value = value
                .as_u64()
                .ok_or("Offset must be a nonnegative integer")?;
            if value > 1_000_000 {
                return Err("Offset must be an integer from 0 to 1000000".into());
            }
            usize::try_from(value)?
        }
    };
    let limit = match args.get("limit") {
        None => 12usize,
        Some(value) => {
            let count = value.as_u64().ok_or("Limit must be a positive integer")?;
            if count == 0 || count > 20 {
                return Err("Limit must be 1–20".into());
            }
            count as usize
        }
    };

    let known: BTreeSet<&str> = tools
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    let unavailable: Vec<&str> = requested
        .iter()
        .copied()
        .filter(|name| !known.contains(name))
        .collect();
    let mut terms = BTreeSet::new();
    let mut token = String::new();
    let flush = |token: &mut String, terms: &mut BTreeSet<String>| {
        if token.len() >= 3 && token.as_bytes()[0].is_ascii_lowercase() {
            terms.insert(std::mem::take(token));
        } else {
            token.clear();
        }
    };
    for ch in query.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '_' {
            token.push(ch);
        } else {
            flush(&mut token, &mut terms);
        }
    }
    flush(&mut token, &mut terms);

    let mut ranked = vec![];
    for tool in tools {
        let name = tool["name"].as_str().unwrap_or("");
        if !requested.is_empty() && !requested.contains(&name) {
            continue;
        }
        if !group.is_empty() && purpose_group(tool) != group {
            continue;
        }
        let encoded = serde_json::to_string(tool)?.to_lowercase();
        let score: usize = terms
            .iter()
            .map(|term| {
                (if name.contains(term) { 5 } else { 0 })
                    + (if encoded.contains(term) { 1 } else { 0 })
            })
            .sum();
        if requested.is_empty() && !terms.is_empty() && score == 0 {
            continue;
        }
        ranked.push((score, name.to_owned(), tool.clone()));
    }
    ranked.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    let total = ranked.len();
    let next = offset.saturating_add(limit).min(total);
    let selected = ranked
        .into_iter()
        .skip(offset.min(total))
        .take(next.saturating_sub(offset.min(total)))
        .map(|(_, _, mut tool)| {
            let group = purpose_group(&tool);
            if let Some(object) = tool.as_object_mut() {
                object.insert("purposeGroup".to_owned(), json!(group));
            }
            tool
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "format": FORMAT,
        "stage": "definitions",
        "group": if group.is_empty() { Value::Null } else { json!(group) },
        "tools": selected,
        "totalMatches": total,
        "nextOffset": next,
        "done": next >= total,
        "unavailableNames": unavailable,
        "note": NOTE
    }))
}
