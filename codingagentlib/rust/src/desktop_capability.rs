//! Portable desktop screenshot/input callbacks; screen state and approvals stay host-owned.
use crate::{CancelHandle, Result};
use serde_json::{json, Value};

pub const FORMAT: &str = "codingagentlib/desktop-capability-v1";
pub const MAX_ACTION_BYTES: usize = 16 * 1024;
pub const MAX_OBSERVATION_BYTES: usize = 128 * 1024;
pub const MAX_SCREENSHOT_BYTES: usize = 2 * 1024 * 1024;

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}
fn check(cancel: &CancelHandle) -> Result<()> {
    if cancel.is_cancelled() {
        Err("Desktop operation cancelled.".into())
    } else {
        Ok(())
    }
}
fn valid_key(value: &str) -> bool {
    if value.len() > 32 {
        return false;
    }
    let tokens: Vec<String> = value.split('+').map(str::to_ascii_uppercase).collect();
    if tokens.is_empty() || tokens.len() > 4 {
        return false;
    }
    let mut seen = std::collections::BTreeSet::new();
    for (index, token) in tokens.iter().enumerate() {
        if !seen.insert(token) {
            return false;
        }
        if ["CTRL", "ALT", "SHIFT", "META"].contains(&token.as_str()) {
            if index + 1 == tokens.len() {
                return false;
            }
        } else if ![
            "ENTER",
            "TAB",
            "ESC",
            "SPACE",
            "BACKSPACE",
            "DELETE",
            "HOME",
            "END",
            "PAGEUP",
            "PAGEDOWN",
            "ARROWUP",
            "ARROWDOWN",
            "ARROWLEFT",
            "ARROWRIGHT",
        ]
        .contains(&token.as_str())
        {
            let valid_char =
                token.len() == 1 && token.bytes().all(|byte| byte.is_ascii_alphanumeric());
            let function = token
                .strip_prefix('F')
                .and_then(|value| value.parse::<u8>().ok())
                .is_some_and(|number| (1..=12).contains(&number));
            if !valid_char && !function {
                return false;
            }
        }
    }
    true
}
fn coord(value: &Value) -> bool {
    value.as_u64().is_some_and(|number| number <= 8191)
}
fn normalize_action(value: &Value) -> Result<Value> {
    let kind = value["type"].as_str().unwrap_or_default();
    let allowed: &[&str] = match kind {
        "click" => &["type", "screenId", "screenRevision", "x", "y", "button"],
        "type" => &["type", "screenId", "screenRevision", "text"],
        "press" => &["type", "screenId", "screenRevision", "key"],
        "scroll" => &[
            "type",
            "screenId",
            "screenRevision",
            "x",
            "y",
            "deltaX",
            "deltaY",
        ],
        _ => return Err("Unsupported or malformed desktop action.".into()),
    };
    let object = value
        .as_object()
        .ok_or("Unsupported or malformed desktop action.")?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("Unsupported or malformed desktop action.".into());
    }
    let screen = value["screenId"].as_str().unwrap_or_default();
    let revision = value["screenRevision"].as_str().unwrap_or_default();
    if !valid_id(screen)
        || revision.is_empty()
        || revision.len() > 120
        || revision.chars().any(char::is_control)
    {
        return Err("Desktop actions require a current screen ID and revision.".into());
    }
    match kind {
        "click" => {
            if !coord(&value["x"])
                || !coord(&value["y"])
                || value.get("button").is_some_and(|button| {
                    !["left", "middle", "right"].contains(&button.as_str().unwrap_or_default())
                })
            {
                return Err("Desktop click coordinates or button are invalid.".into());
            }
        }
        "type" => {
            let text = value["text"].as_str().unwrap_or_default();
            if text.is_empty() || text.len() > 8000 {
                return Err("Desktop text must contain 1..8000 UTF-8 bytes.".into());
            }
        }
        "press" => {
            if !valid_key(value["key"].as_str().unwrap_or_default()) {
                return Err("Desktop key is unsupported.".into());
            }
        }
        "scroll" => {
            let dx = value["deltaX"].as_i64();
            let dy = value["deltaY"].as_i64();
            if !coord(&value["x"])
                || !coord(&value["y"])
                || dx.is_none_or(|number| !(-10000..=10000).contains(&number))
                || dy.is_none_or(|number| !(-10000..=10000).contains(&number))
                || dx == Some(0) && dy == Some(0)
            {
                return Err("Desktop scroll coordinates or deltas are invalid.".into());
            }
        }
        _ => unreachable!(),
    }
    if serde_json::to_vec(value)?.len() > MAX_ACTION_BYTES {
        return Err("Desktop action exceeds 16 KiB.".into());
    }
    Ok(value.clone())
}
fn base64_len(data: &str) -> Option<usize> {
    if data.is_empty() || data.len() % 4 != 0 {
        return None;
    }
    let padding = if data.ends_with("==") {
        2
    } else if data.ends_with('=') {
        1
    } else {
        0
    };
    let body = &data[..data.len() - padding];
    if !body
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"+/".contains(&byte))
    {
        return None;
    }
    if data[..data.len() - padding].contains('=')
        || padding == 2 && body.len() % 4 != 2
        || padding == 1 && body.len() % 4 != 3
    {
        return None;
    }
    Some(data.len() / 4 * 3 - padding)
}
fn screenshot(value: Value) -> Result<Value> {
    let screen = value["screenId"].as_str().unwrap_or_default();
    let revision = value["revision"].as_str().unwrap_or_default();
    let width = value["width"].as_u64().unwrap_or(0);
    let height = value["height"].as_u64().unwrap_or(0);
    let mime = value["mimeType"].as_str().unwrap_or_default();
    let data = value["dataBase64"].as_str().unwrap_or_default();
    let description = value.get("description");
    let data_len = base64_len(data).ok_or("Desktop screenshot data is invalid or exceeds 2 MiB")?;
    if !value.is_object()
        || !valid_id(screen)
        || revision.is_empty()
        || revision.len() > 120
        || revision.chars().any(char::is_control)
        || !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || !["image/png", "image/jpeg", "image/webp"].contains(&mime)
        || description.is_some_and(|text| text.as_str().is_none_or(|value| value.len() > 8000))
        || data_len == 0
        || data_len > MAX_SCREENSHOT_BYTES
    {
        return Err("Desktop host returned invalid screenshot metadata or oversized data.".into());
    }
    Ok(value)
}
fn observation(value: Value) -> Result<Value> {
    if !value.is_object() || serde_json::to_vec(&value)?.len() > MAX_OBSERVATION_BYTES {
        return Err("Desktop host returned an invalid or oversized observation.".into());
    }
    Ok(value)
}

/// A session-scoped capability that requires host approval for every screenshot or input action.
pub struct DesktopCapability {
    session_id: String,
    current_screen: Option<(String, String)>,
    capture: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    approve: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    execute: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    on_event: Box<dyn FnMut(Value) -> Result<()> + Send>,
}
impl DesktopCapability {
    pub fn new<C, A, E, H>(
        session_id: impl Into<String>,
        capture: C,
        approve: A,
        execute: E,
        on_event: H,
    ) -> Result<Self>
    where
        C: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        A: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        E: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        H: FnMut(Value) -> Result<()> + Send + 'static,
    {
        let session_id = session_id.into();
        if !valid_id(&session_id) {
            return Err("Invalid desktop capability session ID.".into());
        }
        Ok(Self {
            session_id,
            current_screen: None,
            capture: Box::new(capture),
            approve: Box::new(approve),
            execute: Box::new(execute),
            on_event: Box::new(on_event),
        })
    }
    fn audit(&mut self, kind: &str, action_type: &str) -> Result<()> {
        (self.on_event)(
            json!({"format":FORMAT,"sessionId":self.session_id,"kind":kind,"actionType":action_type}),
        )
    }
    fn matches_screen(&self, action: &Value) -> bool {
        let screen_id = action["screenId"].as_str().unwrap_or_default();
        let revision = action["screenRevision"].as_str().unwrap_or_default();
        self.current_screen
            .as_ref()
            .is_some_and(|(screen, current_revision)| {
                screen == screen_id && current_revision == revision
            })
    }
    pub fn capture_screen(&mut self, cancel: &CancelHandle) -> Result<Value> {
        self.current_screen = None;
        check(cancel)?;
        let action = json!({"type":"screenshot"});
        let request = json!({"format":FORMAT,"sessionId":self.session_id,"action":action});
        let approved = (self.approve)(request, cancel)?;
        check(cancel)?;
        if approved != Value::Bool(true) {
            self.audit("action_denied", "screenshot")?;
            return Ok(
                json!({"format":FORMAT,"sessionId":self.session_id,"status":"denied","untrusted":true}),
            );
        }
        check(cancel)?;
        let captured =
            match (self.capture)(json!({"format":FORMAT,"sessionId":self.session_id}), cancel)
                .and_then(screenshot)
            {
                Ok(value) => value,
                Err(error) => {
                    self.audit("action_uncertain", "screenshot")?;
                    return Err(error);
                }
            };
        self.audit("action_completed", "screenshot")?;
        check(cancel)?;
        self.current_screen = Some((
            captured["screenId"].as_str().unwrap_or_default().to_owned(),
            captured["revision"].as_str().unwrap_or_default().to_owned(),
        ));
        Ok(
            json!({"format":FORMAT,"sessionId":self.session_id,"status":"completed","untrusted":true,"screenshot":captured}),
        )
    }
    pub fn perform(&mut self, raw_action: &Value, cancel: &CancelHandle) -> Result<Value> {
        check(cancel)?;
        let action = normalize_action(raw_action)?;
        let kind = action["type"].as_str().unwrap_or_default().to_owned();
        if !self.matches_screen(&action) {
            return Err(
                "Desktop action does not match the most recently approved screen capture.".into(),
            );
        }
        let request = json!({"format":FORMAT,"sessionId":self.session_id,"action":action});
        let approved = (self.approve)(request, cancel)?;
        check(cancel)?;
        if !self.matches_screen(&action) {
            return Err(
                "Desktop action does not match the most recently approved screen capture.".into(),
            );
        }
        if approved != Value::Bool(true) {
            self.audit("action_denied", &kind)?;
            return Ok(
                json!({"format":FORMAT,"sessionId":self.session_id,"status":"denied","actionType":kind}),
            );
        }
        self.current_screen = None;
        check(cancel)?;
        let result = match (self.execute)(
            json!({"format":FORMAT,"sessionId":self.session_id,"action":action}),
            cancel,
        )
        .and_then(observation)
        {
            Ok(value) => value,
            Err(error) => {
                self.audit("action_uncertain", &kind)?;
                return Err(error);
            }
        };
        self.audit("action_completed", &kind)?;
        check(cancel)?;
        Ok(
            json!({"format":FORMAT,"sessionId":self.session_id,"status":"completed","actionType":kind,"untrusted":true,"observation":result}),
        )
    }
}
