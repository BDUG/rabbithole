//! Portable one-shot session wakeup callbacks; the host owns clocks and delivery.
use crate::{CancelHandle, Result};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_DELAY_MS: u64 = 366 * 24 * 60 * 60 * 1000;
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
        Err("Session wakeup operation cancelled.".into())
    } else {
        Ok(())
    }
}
fn result(value: Value, session: &str, wakeup: &str) -> Result<Value> {
    if value["sessionId"] != session || value["wakeupId"] != wakeup {
        return Err("Host returned a wakeup for a different session or ID.".into());
    }
    Ok(value)
}

/// A session-scoped callback facade. It never schedules a timer or resumes an agent itself.
pub struct SessionWakeups {
    session_id: String,
    schedule: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    claim: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
    cancel: Box<dyn FnMut(Value, &CancelHandle) -> Result<Value> + Send>,
}
impl SessionWakeups {
    pub fn new<S, C, X>(
        session_id: impl Into<String>,
        schedule: S,
        claim: C,
        cancel: X,
    ) -> Result<Self>
    where
        S: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        C: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
        X: FnMut(Value, &CancelHandle) -> Result<Value> + Send + 'static,
    {
        let session_id = session_id.into();
        if !valid_id(&session_id) {
            return Err("Invalid session wakeup session ID.".into());
        }
        Ok(Self {
            session_id,
            schedule: Box::new(schedule),
            claim: Box::new(claim),
            cancel: Box::new(cancel),
        })
    }
    pub fn schedule_wakeup(
        &mut self,
        wakeup_id: &str,
        at_ms: u64,
        reason: &str,
        idempotency_key: &str,
        cancel: &CancelHandle,
    ) -> Result<Value> {
        check(cancel)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
        if !valid_id(wakeup_id)
            || !valid_id(idempotency_key)
            || at_ms < now.saturating_add(1000)
            || at_ms > now.saturating_add(MAX_DELAY_MS)
            || reason.trim().is_empty()
            || reason.len() > 500
        {
            return Err("Invalid one-shot session wakeup.".into());
        }
        let value = (self.schedule)(
            json!({"sessionId":self.session_id,"wakeupId":wakeup_id,"at":at_ms,"reason":reason,"idempotencyKey":idempotency_key}),
            cancel,
        )?;
        check(cancel)?;
        let value = result(value, &self.session_id, wakeup_id)?;
        if value["at"] != at_ms
            || !["scheduled", "already_scheduled", "rejected"]
                .contains(&value["status"].as_str().unwrap_or(""))
        {
            return Err("Host returned an invalid wakeup receipt.".into());
        }
        Ok(value)
    }
    pub fn claim_wakeup(&mut self, wakeup_id: &str, cancel: &CancelHandle) -> Result<Value> {
        check(cancel)?;
        if !valid_id(wakeup_id) {
            return Err("Invalid session wakeup ID.".into());
        }
        let value = (self.claim)(
            json!({"sessionId":self.session_id,"wakeupId":wakeup_id}),
            cancel,
        )?;
        check(cancel)?;
        let value = result(value, &self.session_id, wakeup_id)?;
        if ![
            "due",
            "already_claimed",
            "not_due",
            "cancelled",
            "uncertain",
        ]
        .contains(&value["status"].as_str().unwrap_or(""))
        {
            return Err("Invalid wakeup claim.".into());
        }
        Ok(value)
    }
    pub fn cancel_wakeup(&mut self, wakeup_id: &str, cancel: &CancelHandle) -> Result<Value> {
        check(cancel)?;
        if !valid_id(wakeup_id) {
            return Err("Invalid session wakeup ID.".into());
        }
        let value = (self.cancel)(
            json!({"sessionId":self.session_id,"wakeupId":wakeup_id}),
            cancel,
        )?;
        check(cancel)?;
        let value = result(value, &self.session_id, wakeup_id)?;
        if ![
            "cancelled",
            "already_cancelled",
            "already_claimed",
            "not_found",
            "uncertain",
        ]
        .contains(&value["status"].as_str().unwrap_or(""))
        {
            return Err("Invalid wakeup cancellation.".into());
        }
        Ok(value)
    }
}
