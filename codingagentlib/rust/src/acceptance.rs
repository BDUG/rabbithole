//! Evidence-based run postconditions over recorded generic CoreAgent tool results.
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn valid_json(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => true,
        Value::Array(values) => values.iter().all(valid_json),
        Value::Object(values) => values.values().all(valid_json),
    }
}

fn valid_pointer(path: &str) -> bool {
    if path.len() > 1024 || !path.is_empty() && !path.starts_with('/') {
        return false;
    }
    let mut chars = path.chars();
    while let Some(ch) = chars.next() {
        if ch == '~' && !matches!(chars.next(), Some('0' | '1')) {
            return false;
        }
    }
    true
}

fn validate_checks(value: Option<&Value>, required: bool) -> Result<Vec<Value>, String> {
    let Some(value) = value else {
        return if required {
            Err("Acceptance rule needs result checks".into())
        } else {
            Ok(vec![])
        };
    };
    let checks = value
        .as_array()
        .ok_or("Acceptance checks must be an array")?;
    if checks.len() > 100 {
        return Err("At most 100 checks are allowed per acceptance rule".into());
    }
    if required && checks.is_empty() {
        return Err("Acceptance rule needs at least one result check".into());
    }
    for check in checks {
        let object = check
            .as_object()
            .ok_or("Acceptance check must be an object")?;
        let op = check["op"]
            .as_str()
            .ok_or("Acceptance check needs an operation")?;
        if !["equals", "contains", "exists"].contains(&op) {
            return Err("Acceptance check op must be equals, contains or exists".into());
        }
        let path = check["path"]
            .as_str()
            .ok_or("Acceptance check needs a JSON pointer")?;
        if !valid_pointer(path)
            || !object.contains_key("value")
            || !valid_json(&check["value"])
            || op == "exists" && !check["value"].is_boolean()
        {
            return Err("Acceptance check has an invalid path or expected value".into());
        }
        if check
            .get("label")
            .is_some_and(|label| label.as_str().is_none_or(|text| text.chars().count() > 200))
        {
            return Err("Acceptance check label must be text no longer than 200 characters".into());
        }
    }
    Ok(checks.clone())
}

/// Validate rules against the current registered tool catalog and normalize
/// their defaults. Rule text is descriptive only; checks remain data-only.
pub fn validate(rules: &[Value], tool_names: &BTreeSet<String>) -> Result<Vec<Value>, String> {
    if rules.len() > 100 {
        return Err("At most 100 acceptance rules are allowed".into());
    }
    let mut ids = BTreeSet::new();
    let mut normalized = Vec::with_capacity(rules.len());
    for rule in rules {
        let id = rule["id"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
            .ok_or("Each acceptance rule needs an id")?;
        let title = rule["title"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
            .ok_or("Each acceptance rule needs a title")?;
        let tool = rule["tool"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
            .ok_or("Each acceptance rule needs a tool")?;
        if id.len() > 120 || title.len() > 240 || tool.len() > 120 || !ids.insert(id.to_owned()) {
            return Err("Acceptance rule IDs must be unique and rule fields bounded".into());
        }
        if !tool_names.contains(tool) {
            return Err(format!("Acceptance rule {id} refers to an unknown tool"));
        }
        let match_checks = validate_checks(rule.get("match"), false)?;
        let checks = validate_checks(rule.get("checks"), true)?;
        let after_edits = rule
            .get("afterEdits")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if rule
            .get("afterEdits")
            .is_some_and(|value| !value.is_boolean())
        {
            return Err("Acceptance rule afterEdits must be boolean".into());
        }
        normalized.push(json!({"id":id,"title":title,"tool":tool,"match":match_checks,"checks":checks,"afterEdits":after_edits}));
    }
    if serde_json::to_vec(&normalized)
        .map_err(|error| error.to_string())?
        .len()
        > 128 * 1024
    {
        return Err("Acceptance rules exceed 128 KiB".into());
    }
    Ok(normalized)
}

fn lookup<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() {
        return Some(value);
    }
    let mut current = value;
    for raw in path.strip_prefix('/')?.split('/') {
        let mut token = String::new();
        let mut chars = raw.chars();
        while let Some(ch) = chars.next() {
            if ch == '~' {
                match chars.next()? {
                    '0' => token.push('~'),
                    '1' => token.push('/'),
                    _ => return None,
                }
            } else {
                token.push(ch);
            }
        }
        current = match current {
            Value::Object(object) => object.get(&token)?,
            Value::Array(array) => {
                if token.is_empty()
                    || token.len() > 20
                    || token.starts_with('0') && token != "0"
                    || !token.bytes().all(|byte| byte.is_ascii_digit())
                {
                    return None;
                }
                array.get(token.parse::<usize>().ok()?)?
            }
            _ => return None,
        };
    }
    Some(current)
}

fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => {
            if let (Some(a), Some(b)) = (a.as_i64(), b.as_i64()) {
                a == b
            } else if let (Some(a), Some(b)) = (a.as_u64(), b.as_u64()) {
                a == b
            } else {
                a.as_f64() == b.as_f64()
            }
        }
        _ => left == right,
    }
}

fn checks_pass(value: &Value, checks: &[Value]) -> bool {
    checks.iter().all(|check| {
        let actual = lookup(value, check["path"].as_str().unwrap_or(""));
        match check["op"].as_str() {
            Some("exists") => actual.is_some() == (check["value"] == true),
            Some("equals") => actual.is_some_and(|actual| equal(actual, &check["value"])),
            Some("contains") => actual.is_some_and(|actual| match (actual, &check["value"]) {
                (Value::String(text), Value::String(expected)) => text.contains(expected),
                (Value::Array(items), expected) => items.iter().any(|item| equal(item, expected)),
                _ => false,
            }),
            _ => false,
        }
    })
}

/// Evaluate each rule against its latest matching `tool_result`. Successful
/// edits after a matching result make default `afterEdits` rules stale.
pub fn evaluate(rules: &[Value], events: &[Value]) -> Value {
    let edits = [
        "write_file",
        "apply_patch",
        "replace_text",
        "apply_edits",
        "delete_file",
        "restore_file",
        "write_script",
        "delete_script",
        "skill_save",
        "workflow_save",
        "tool_save",
    ];
    let mut actions = BTreeMap::new();
    let mut results = Vec::new();
    let mut last_edit = None;
    for (index, event) in events.iter().enumerate() {
        let value = &event["value"];
        if event["kind"] == "tool_started" {
            if let Some(id) = value["callId"].as_str() {
                actions.insert(id.to_owned(), value.clone());
            }
        }
        if event["kind"] != "tool_result" {
            continue;
        }
        if value["ok"] == true
            && value["tool"]
                .as_str()
                .is_some_and(|tool| edits.contains(&tool))
        {
            last_edit = Some(index);
        }
        results.push((
            index,
            value.clone(),
            value["callId"]
                .as_str()
                .and_then(|id| actions.get(id))
                .cloned(),
        ));
    }
    let rows: Vec<Value> = rules.iter().map(|rule| {
        let tool = rule["tool"].as_str().unwrap_or("");
        let matched = results.iter().rev().find(|(_, value, action)| {
            value["tool"] == tool && (rule["match"].as_array().is_none_or(Vec::is_empty)
                || action.as_ref().is_some_and(|action| action["tool"] == tool && checks_pass(&action["args"], rule["match"].as_array().unwrap())))
        });
        let (status, call_id) = if let Some((index, value, _)) = matched {
            let stale = rule["afterEdits"] != false && last_edit.is_some_and(|edit| *index < edit);
            let status = if stale { "stale" } else if value["ok"] != true || !checks_pass(&value["result"], rule["checks"].as_array().unwrap_or(&vec![])) { "failed" } else { "passed" };
            (status, value["callId"].clone())
        } else { ("pending", Value::Null) };
        json!({"id":rule["id"],"title":rule["title"],"tool":rule["tool"],"status":status,"passed":status=="passed","callId":call_id})
    }).collect();
    json!({"passed":rows.iter().all(|row| row["passed"]==true),"results":rows,"note":"Rules use the latest matching recorded tool result only. Freshness covers recorded edits, not external changes or requirement adequacy."})
}
