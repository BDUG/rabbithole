//! Portable browser callback boundary; the host owns browser sessions and approvals.
use crate::{CancelHandle, Result};
use serde_json::{json, Value};

pub const FORMAT: &str = "codingagentlib/browser-capability-v1";
pub const MAX_SNAPSHOT_BYTES: usize = 128 * 1024;
pub const MAX_ACTION_BYTES: usize = 16 * 1024;

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}
fn check(cancel: &CancelHandle) -> Result<()> {
    if cancel.is_cancelled() {
        Err("Browser operation cancelled.".into())
    } else {
        Ok(())
    }
}
fn bounded(value: Value, label: &str) -> Result<Value> {
    if !value.is_object() || serde_json::to_vec(&value)?.len() > MAX_SNAPSHOT_BYTES {
        return Err(format!("Browser host returned an invalid or oversized {label}.").into());
    }
    Ok(value)
}
fn normalize_action(value: &Value) -> Result<Value> {
    let kind = value["type"].as_str().unwrap_or_default();
    let allowed: &[&str] = match kind {
        "snapshot" => &["type"],
        "navigate" => &["type", "url"],
        "click" => &["type", "selector"],
        "type" => &["type", "selector", "text"],
        "press" => &["type", "selector", "key"],
        "screenshot" | "back" | "forward" => &["type"],
        _ => return Err("Unsupported or malformed browser action.".into()),
    };
    let object = value
        .as_object()
        .ok_or("Unsupported or malformed browser action.")?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("Unsupported or malformed browser action.".into());
    }
    let action = value.clone();
    if kind == "navigate" {
        let url = action["url"].as_str().unwrap_or_default();
        let lower = url.to_ascii_lowercase();
        let scheme_len = if lower.starts_with("https://") {
            8
        } else if lower.starts_with("http://") {
            7
        } else {
            0
        };
        let authority = url
            .get(scheme_len..)
            .unwrap_or_default()
            .split(|c| c == '/' || c == '?' || c == '#')
            .next()
            .unwrap_or_default();
        if scheme_len == 0
            || url.len() > 4096
            || authority.is_empty()
            || authority.contains('@')
            || url.chars().any(char::is_control)
        {
            return Err(
                "Browser navigation requires an HTTP(S) URL without embedded credentials.".into(),
            );
        }
    }
    for (field, limit) in [("selector", 2000), ("text", 8000), ("key", 2000)] {
        if let Some(raw) = action.get(field) {
            let text = raw.as_str().ok_or("Browser action fields must be text.")?;
            if text.trim().is_empty() || text.len() > limit {
                return Err(format!("Browser {field} is empty or exceeds its size limit.").into());
            }
        }
    }
    if kind == "press"
        && ![
            "Enter",
            "Tab",
            "Escape",
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Backspace",
        ]
        .contains(&action["key"].as_str().unwrap_or_default())
    {
        return Err("Browser key is not in the supported set.".into());
    }
    if serde_json::to_vec(&action)?.len() > MAX_ACTION_BYTES {
        return Err("Browser action exceeds 16 KiB.".into());
    }
    Ok(action)
}

/// A session-scoped capability that requires host approval before every action.
pub struct BrowserCapability {
    session_id: String,
    inspect: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    approve: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    execute: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    on_event: Box<dyn FnMut(Value) -> Result<()> + Send>,
}
impl BrowserCapability {
    pub fn new<I, A, E, H>(
        session_id: impl Into<String>,
        inspect: I,
        approve: A,
        execute: E,
        on_event: H,
    ) -> Result<Self>
    where
        I: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        A: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        E: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        H: FnMut(Value) -> Result<()> + Send + 'static,
    {
        let session_id = session_id.into();
        if !valid_id(&session_id) {
            return Err("Invalid browser capability session ID.".into());
        }
        Ok(Self {
            session_id,
            inspect: Box::new(inspect),
            approve: Box::new(approve),
            execute: Box::new(execute),
            on_event: Box::new(on_event),
        })
    }
    pub fn inspect(&mut self, cancel: &CancelHandle) -> Result<Value> {
        check(cancel)?;
        let approved = (self.approve)(
            json!({"format":FORMAT,"sessionId":self.session_id,"action":{"type":"snapshot"}}),
            cancel,
        )?;
        check(cancel)?;
        if approved != Value::Bool(true) {
            (self.on_event)(
                json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_denied","actionType":"snapshot"}),
            )?;
            return Ok(
                json!({"format":FORMAT,"sessionId":self.session_id,"status":"denied","untrusted":true}),
            );
        }
        let value = match (self.inspect)(json!({"sessionId":self.session_id}), cancel) {
            Ok(value) => match bounded(value, "snapshot") {
                Ok(value) => value,
                Err(error) => {
                    (self.on_event)(
                        json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_uncertain","actionType":"snapshot"}),
                    )?;
                    return Err(error);
                }
            },
            Err(error) => {
                (self.on_event)(
                    json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_uncertain","actionType":"snapshot"}),
                )?;
                return Err(error);
            }
        };
        (self.on_event)(
            json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_completed","actionType":"snapshot"}),
        )?;
        check(cancel)?;
        Ok(
            json!({"format":FORMAT,"sessionId":self.session_id,"status":"completed","untrusted":true,"snapshot":value}),
        )
    }
    pub fn perform(&mut self, raw_action: &Value, cancel: &CancelHandle) -> Result<Value> {
        check(cancel)?;
        let action = normalize_action(raw_action)?;
        let kind = action["type"].as_str().unwrap_or_default().to_owned();
        let approved = (self.approve)(
            json!({"format":FORMAT,"sessionId":self.session_id,"action":action}),
            cancel,
        )?;
        check(cancel)?;
        if approved != Value::Bool(true) {
            (self.on_event)(
                json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_denied","actionType":kind}),
            )?;
            return Ok(
                json!({"format":FORMAT,"sessionId":self.session_id,"status":"denied","actionType":kind}),
            );
        }
        let result = match (self.execute)(
            json!({"format":FORMAT,"sessionId":self.session_id,"action":action}),
            cancel,
        ) {
            Ok(value) => match bounded(value, "observation") {
                Ok(value) => value,
                Err(error) => {
                    (self.on_event)(
                        json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_uncertain","actionType":kind}),
                    )?;
                    return Err(error);
                }
            },
            Err(error) => {
                (self.on_event)(
                    json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_uncertain","actionType":kind}),
                )?;
                return Err(error);
            }
        };
        (self.on_event)(
            json!({"format":FORMAT,"sessionId":self.session_id,"kind":"action_completed","actionType":kind}),
        )?;
        check(cancel)?;
        Ok(
            json!({"format":FORMAT,"sessionId":self.session_id,"status":"completed","actionType":kind,"untrusted":true,"observation":result}),
        )
    }
}
