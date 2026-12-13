//! Portable host-owned background task lifecycle callbacks.
use crate::{CancelHandle, Result};
use serde_json::{json, Value};

pub const MAX_OUTPUT_BYTES: usize = 65_536;
const STATES: &[&str] = &[
    "pending",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "uncertain",
];
fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}
fn cancelled(cancel: &CancelHandle) -> Result<()> {
    if cancel.is_cancelled() {
        Err("Background task operation cancelled.".into())
    } else {
        Ok(())
    }
}
fn validate(value: Value, session: &str, job: &str) -> Result<Value> {
    if value["sessionId"] != session
        || value["jobId"] != job
        || !value["status"]
            .as_str()
            .is_some_and(|s| STATES.contains(&s))
        || value
            .get("output")
            .is_some_and(|v| v.as_str().is_none_or(|s| s.len() > MAX_OUTPUT_BYTES))
        || value
            .get("error")
            .is_some_and(|v| v.as_str().is_none_or(|s| s.len() > 2000))
    {
        return Err("Host returned an invalid or oversized background job.".into());
    }
    Ok(value)
}

/// Callback adapter; the host retains responsibility for authorization, scheduling and durable state.
pub struct BackgroundTasks {
    session_id: String,
    start: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    inspect: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    cancel: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
}
impl BackgroundTasks {
    pub fn new<S, I, C>(
        session_id: impl Into<String>,
        start: S,
        inspect: I,
        cancel: C,
    ) -> Result<Self>
    where
        S: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        I: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        C: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
    {
        let session_id = session_id.into();
        if !valid_id(&session_id) {
            return Err("Invalid background task session ID.".into());
        }
        Ok(Self {
            session_id,
            start: Box::new(start),
            inspect: Box::new(inspect),
            cancel: Box::new(cancel),
        })
    }
    pub fn start_task(
        &mut self,
        tool: &str,
        args: Value,
        idempotency_key: &str,
        token: &CancelHandle,
    ) -> Result<Value> {
        cancelled(token)?;
        if !valid_id(tool)
            || !valid_id(idempotency_key)
            || !args.is_object()
            || serde_json::to_vec(&args)?.len() > 16_384
        {
            return Err("Invalid background task request.".into());
        }
        let value = (self.start)(
            json!({"sessionId":self.session_id,"tool":tool,"args":args,"idempotencyKey":idempotency_key}),
            token,
        )?;
        cancelled(token)?;
        let id = value["jobId"]
            .as_str()
            .ok_or("Host returned an invalid background job ID")?
            .to_owned();
        if !valid_id(&id) {
            return Err("Host returned an invalid background job ID.".into());
        }
        validate(value, &self.session_id, &id)
    }
    pub fn inspect_task(&mut self, job_id: &str, token: &CancelHandle) -> Result<Value> {
        cancelled(token)?;
        if !valid_id(job_id) {
            return Err("Invalid background job ID.".into());
        }
        let value = (self.inspect)(json!({"sessionId":self.session_id,"jobId":job_id}), token)?;
        cancelled(token)?;
        validate(value, &self.session_id, job_id)
    }
    pub fn cancel_task(&mut self, job_id: &str, token: &CancelHandle) -> Result<Value> {
        cancelled(token)?;
        if !valid_id(job_id) {
            return Err("Invalid background job ID.".into());
        }
        let value = (self.cancel)(json!({"sessionId":self.session_id,"jobId":job_id}), token)?;
        cancelled(token)?;
        validate(value, &self.session_id, job_id)
    }
}
