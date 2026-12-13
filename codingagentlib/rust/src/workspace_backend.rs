//! Host-owned workspace backend lifecycle contract. This module never executes
//! commands, creates isolation, persists handles, or grants workspace access.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

pub const FORMAT: &str = "codingagentlib/workspace-backend-v1";
pub const MAX_BYTES: usize = 256 * 1024;
pub const MAX_OUTPUT: usize = 64 * 1024;
pub type Callback = Arc<dyn Fn(Value) -> Result<Value, String> + Send + Sync>;
const CANCEL_GRACE: Duration = Duration::from_secs(5);

enum RunMessage {
    Finished(Result<Value, String>),
    Cancelled,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}
fn only_keys(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|o| o.keys().all(|key| keys.contains(&key.as_str())))
}
fn text<'a>(value: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let s = value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{key} must be text"))?;
    if s.len() > max {
        return Err(format!("{key} exceeds its byte limit"));
    }
    Ok(s)
}

pub fn normalize_request(value: &Value) -> Result<Value, String> {
    if !only_keys(
        value,
        &[
            "requestId",
            "argv",
            "cwd",
            "stdin",
            "env",
            "timeoutMs",
            "maxOutputBytes",
        ],
    ) {
        return Err("Malformed workspace command request".into());
    }
    let id = text(value, "requestId", 120)?;
    if !valid_id(id) {
        return Err("Workspace command requires a stable request ID".into());
    }
    let argv = value
        .get("argv")
        .and_then(Value::as_array)
        .ok_or("Workspace argv must be an array")?;
    if argv.is_empty()
        || argv.len() > 128
        || argv.iter().any(|a| {
            a.as_str()
                .is_none_or(|s| s.is_empty() || s.len() > 8192 || s.contains('\0'))
        })
    {
        return Err("Workspace argv requires 1–128 bounded strings".into());
    }
    let cwd = match value.get("cwd") {
        None => ".",
        Some(value) => value.as_str().ok_or("Workspace cwd must be text")?,
    };
    if cwd.is_empty()
        || cwd.len() > 4096
        || cwd.starts_with('/')
        || cwd.starts_with('\\')
        || (cwd.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && cwd.as_bytes().get(1) == Some(&b':'))
        || cwd.split(['/', '\\']).any(|p| p == "..")
    {
        return Err("Workspace cwd must be a non-traversing relative path".into());
    }
    let stdin = match value.get("stdin") {
        None => "",
        Some(value) => value.as_str().ok_or("Workspace stdin must be text")?,
    };
    if stdin.len() > MAX_BYTES {
        return Err("Workspace stdin exceeds its byte limit".into());
    }
    let env = value.get("env").cloned().unwrap_or_else(|| json!({}));
    let env_obj = env
        .as_object()
        .ok_or("Workspace environment must be an object")?;
    if env_obj.len() > 64
        || env_obj.iter().any(|(k, v)| {
            k.is_empty()
                || k.len() > 128
                || !k.bytes().enumerate().all(|(i, b)| {
                    if i == 0 {
                        b.is_ascii_alphabetic() || b == b'_'
                    } else {
                        b.is_ascii_alphanumeric() || b == b'_'
                    }
                })
                || v.as_str()
                    .is_none_or(|s| s.len() > 8192 || s.contains('\0'))
        })
    {
        return Err("Workspace environment entry is invalid".into());
    }
    let timeout = match value.get("timeoutMs") {
        None => 60000,
        Some(value) => value
            .as_u64()
            .ok_or("Workspace timeoutMs must be an unsigned integer")?,
    };
    let output = match value.get("maxOutputBytes") {
        None => MAX_OUTPUT as u64,
        Some(value) => value
            .as_u64()
            .ok_or("Workspace maxOutputBytes must be an unsigned integer")?,
    };
    if !(1..=3_600_000).contains(&timeout) || !(1..=MAX_OUTPUT as u64).contains(&output) {
        return Err("Workspace command limits are outside supported bounds".into());
    }
    Ok(
        json!({"requestId":id,"argv":argv,"cwd":cwd,"stdin":stdin,"env":env,"timeoutMs":timeout,"maxOutputBytes":output}),
    )
}

pub fn validate_receipt(value: &Value, request: &Value) -> Result<Value, String> {
    if !only_keys(
        value,
        &[
            "requestId",
            "exitCode",
            "stdout",
            "stderr",
            "durationMs",
            "status",
        ],
    ) {
        return Err("Workspace backend returned a malformed receipt".into());
    }
    let id = text(value, "requestId", 120)?;
    let status = value
        .get("status")
        .and_then(Value::as_str)
        .ok_or("Workspace receipt status is missing")?;
    let code = value
        .get("exitCode")
        .and_then(Value::as_i64)
        .ok_or("Workspace receipt exit code is missing")?;
    let stdout = match value.get("stdout") {
        None => "",
        Some(value) => value.as_str().ok_or("Workspace stdout must be text")?,
    };
    let stderr = match value.get("stderr") {
        None => "",
        Some(value) => value.as_str().ok_or("Workspace stderr must be text")?,
    };
    let duration = value
        .get("durationMs")
        .and_then(Value::as_f64)
        .ok_or("Workspace receipt duration is missing")?;
    let max = request
        .get("maxOutputBytes")
        .and_then(Value::as_u64)
        .unwrap_or(MAX_OUTPUT as u64) as usize;
    if id != request["requestId"].as_str().unwrap_or("")
        || !["completed", "cancelled", "timed_out"].contains(&status)
        || !(-1..=255).contains(&code)
        || stdout.len() + stderr.len() > max
        || !duration.is_finite()
        || !(0.0..=3_600_000.0).contains(&duration)
    {
        return Err("Workspace backend receipt identity or bounds are invalid".into());
    }
    Ok(
        json!({"format":FORMAT,"requestId":id,"status":status,"exitCode":code,"stdout":stdout,"stderr":stderr,"durationMs":duration}),
    )
}

pub struct WorkspaceBackend {
    pub backend_id: String,
    prepare: Callback,
    execute: Callback,
    cancel: Callback,
    dispose: Callback,
    event: Option<Callback>,
    handle: Option<Value>,
    state: String,
    active: Mutex<BTreeMap<String, mpsc::Sender<RunMessage>>>,
}

fn cancelled_receipt(request: &Value, status: &str, duration: Duration) -> Value {
    json!({
        "format": FORMAT,
        "requestId": request["requestId"],
        "status": status,
        "exitCode": -1,
        "stdout": "",
        "stderr": "",
        "durationMs": duration.as_millis().min(3_600_000),
    })
}

impl WorkspaceBackend {
    pub fn new(
        backend_id: String,
        prepare: Callback,
        execute: Callback,
        cancel: Callback,
        dispose: Callback,
        event: Option<Callback>,
    ) -> Result<Self, String> {
        if !valid_id(&backend_id) {
            return Err("Workspace backend ID is invalid".into());
        }
        Ok(Self {
            backend_id,
            prepare,
            execute,
            cancel,
            dispose,
            event,
            handle: None,
            state: "new".into(),
            active: Mutex::new(BTreeMap::new()),
        })
    }
    pub fn prepare(&mut self, workspace_id: &str, revision: Option<&str>) -> Result<Value, String> {
        if self.state != "new"
            || workspace_id.is_empty()
            || workspace_id.len() > 120
            || workspace_id.contains('\0')
            || revision.is_some_and(|value| value.len() > 256 || value.contains('\0'))
        {
            return Err("Workspace backend requires a bounded workspace ID and optional bounded revision, and can only be prepared once".into());
        }
        self.state = "preparing".into();
        let req = json!({"format":FORMAT,"backendId":self.backend_id,"workspaceId":workspace_id,"revision":revision});
        match (self.prepare)(req) {
            Ok(handle) if !handle.is_null() => {
                self.handle = Some(handle);
                self.state = "ready".into();
                if let Some(event) = &self.event {
                    if let Err(error) = event(
                        json!({"format":FORMAT,"backendId":self.backend_id,"kind":"prepared"}),
                    ) {
                        self.state = "failed".into();
                        return Err(error);
                    }
                }
                Ok(json!({"format":FORMAT,"backendId":self.backend_id,"status":"ready"}))
            }
            Ok(_) => {
                self.state = "failed".into();
                Err("Workspace backend returned no handle".into())
            }
            Err(e) => {
                self.state = "failed".into();
                Err(e)
            }
        }
    }
    pub fn run(&self, raw: &Value) -> Result<Value, String> {
        if self.state != "ready" {
            return Err("Workspace backend is not ready".into());
        }
        let request = normalize_request(raw)?;
        let request_id = request["requestId"]
            .as_str()
            .ok_or("Workspace request ID is missing")?
            .to_owned();
        let timeout_ms = request["timeoutMs"]
            .as_u64()
            .ok_or("Workspace timeout is missing")?;
        let (sender, receiver) = mpsc::channel();
        {
            let mut active = self
                .active
                .lock()
                .map_err(|_| "Workspace run registry lock poisoned")?;
            if active.contains_key(&request_id) {
                return Err("Workspace request ID is already active".into());
            }
            active.insert(request_id.clone(), sender.clone());
        }
        let callback = Arc::clone(&self.execute);
        let payload = json!({"format":FORMAT,"backendId":self.backend_id,"request":request,"handle":self.handle});
        let worker_sender = sender.clone();
        let spawn = thread::Builder::new()
            .name("codingagent-workspace-backend".into())
            .spawn(move || {
                let _ = worker_sender.send(RunMessage::Finished(callback(payload)));
            });
        if let Err(error) = spawn {
            self.remove_active(&request_id);
            return Err(format!(
                "Could not start workspace backend callback: {error}"
            ));
        }
        let started = Instant::now();
        let response = receiver.recv_timeout(Duration::from_millis(timeout_ms));
        self.remove_active(&request_id);
        match response {
            Ok(RunMessage::Finished(Ok(result))) => validate_receipt(&result, &request),
            Ok(RunMessage::Finished(Err(error))) => Err(error),
            Ok(RunMessage::Cancelled) => {
                Ok(cancelled_receipt(&request, "cancelled", started.elapsed()))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("Workspace backend callback ended without a receipt".into())
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let _ = sender.send(RunMessage::Cancelled);
                let cancel_request = json!({"format":FORMAT,"backendId":self.backend_id,"requestId":request_id,"reason":"timeout","handle":self.handle});
                self.invoke_cancel_bounded(cancel_request)?;
                Ok(cancelled_receipt(
                    &request,
                    "timed_out",
                    Duration::from_millis(timeout_ms),
                ))
            }
        }
    }
    pub fn cancel(&self, request_id: &str, reason: &str) -> Result<Value, String> {
        if !["timeout", "cancelled"].contains(&reason)
            || !valid_id(request_id)
            || self.state != "ready"
        {
            return Err("Invalid workspace cancellation".into());
        }
        if let Some(sender) = self
            .active
            .lock()
            .map_err(|_| "Workspace run registry lock poisoned")?
            .get(request_id)
            .cloned()
        {
            let _ = sender.send(RunMessage::Cancelled);
        }
        (self.cancel)(
            json!({"format":FORMAT,"backendId":self.backend_id,"requestId":request_id,"reason":reason,"handle":self.handle}),
        )
    }
    fn remove_active(&self, request_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            active.remove(request_id);
        }
    }
    fn invoke_cancel_bounded(&self, request: Value) -> Result<(), String> {
        let callback = Arc::clone(&self.cancel);
        let (sender, receiver) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("codingagent-workspace-cancel".into())
            .spawn(move || {
                let _ = sender.send(callback(request));
            })
            .map_err(|error| format!("Could not start workspace cancellation callback: {error}"))?;
        match receiver.recv_timeout(CANCEL_GRACE) {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(error)) => Err(format!(
                "Workspace timeout cancellation was not confirmed: {error}"
            )),
            Err(mpsc::RecvTimeoutError::Timeout) => Err(
                "Workspace timeout cancellation callback did not settle within five seconds".into(),
            ),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("Workspace timeout cancellation callback ended without a receipt".into())
            }
        }
    }
    pub fn dispose(&mut self) -> Result<(), String> {
        if self.state == "disposed" {
            return Ok(());
        }
        if !self
            .active
            .lock()
            .map_err(|_| "Workspace run registry lock poisoned")?
            .is_empty()
        {
            return Err("Cannot dispose a workspace backend while commands are active".into());
        }
        let prior = self.state.clone();
        self.state = "disposed".into();
        if let Some(handle) = self.handle.take() {
            (self.dispose)(
                json!({"format":FORMAT,"backendId":self.backend_id,"priorState":prior,"handle":handle}),
            )?;
        }
        Ok(())
    }
}
