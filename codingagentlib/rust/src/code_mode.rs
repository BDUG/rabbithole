//! Code Mode loop: an injected host executor keeps intermediate state private.
use crate::{CancelHandle, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fmt;

pub const FORMAT: &str = "codingagentlib/code-mode-v1";
pub const MAX_STEPS: usize = 100;
pub const MAX_CODE_BYTES: usize = 32_000;
pub const MAX_OUTPUT_BYTES: usize = 32_000;
pub const MAX_RECEIPT_BYTES: usize = 1_000_000;
pub const MAX_CONTEXT_BYTES: usize = 256_000;
pub const MAX_GOAL_BYTES: usize = 64_000;

/// Cancellation during an executor callback leaves its side-effect outcome unknown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UncertainCodeModeExecution;

impl fmt::Display for UncertainCodeModeExecution {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Code Mode cancelled. Executor outcome may be uncertain.")
    }
}

impl std::error::Error for UncertainCodeModeExecution {}

fn check(cancel: &CancelHandle) -> Result<()> {
    if cancel.is_cancelled() {
        Err("Code Mode cancelled".into())
    } else {
        Ok(())
    }
}

fn parse_reply(reply: Value) -> Result<(String, bool, String)> {
    let value = match reply {
        Value::String(text) => {
            if text.trim_start().starts_with('{') {
                match serde_json::from_str::<Value>(&text) {
                    Ok(value) => value,
                    Err(_) => return Ok((text.trim().to_owned(), false, String::new())),
                }
            } else {
                let trimmed = text.trim();
                if trimmed.starts_with("```") {
                    let lines: Vec<&str> = trimmed.lines().collect();
                    if lines.len() >= 3 && lines.last().is_some_and(|line| line.trim() == "```") {
                        let language = lines[0].trim_start_matches('`').trim().to_ascii_lowercase();
                        if [
                            "",
                            "rs",
                            "rust",
                            "python",
                            "py",
                            "javascript",
                            "js",
                            "typescript",
                            "ts",
                        ]
                        .contains(&language.as_str())
                        {
                            return Ok((
                                lines[1..lines.len() - 1].join("\n"),
                                false,
                                String::new(),
                            ));
                        }
                    }
                }
                return Ok((trimmed.to_owned(), false, String::new()));
            }
        }
        value => value,
    };
    let object = value
        .as_object()
        .ok_or("Code Mode model must return text or an object")?;
    let code = object.get("code").and_then(Value::as_str).unwrap_or("");
    if object.get("code").is_some_and(|value| !value.is_string())
        || object.get("done").is_some_and(|value| !value.is_boolean())
        || object
            .get("summary")
            .is_some_and(|value| !value.is_string())
    {
        return Err("Code Mode reply has invalid fields".into());
    }
    Ok((
        code.to_owned(),
        object.get("done").and_then(Value::as_bool).unwrap_or(false),
        object
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
    ))
}

/// Execute model-proposed code only through the caller's trusted host callback.
/// The executor returns an explicitly selected `modelOutput`; receipts are sent
/// to `on_event` and never copied into later model requests.
pub fn run_code_mode<M, E, O>(
    session_id: &str,
    goal: &str,
    context: &Value,
    max_steps: usize,
    max_output_bytes: usize,
    cancel: &CancelHandle,
    mut model: M,
    mut execute: E,
    mut on_event: O,
) -> Result<Value>
where
    M: FnMut(&Value, &CancelHandle) -> Result<Value>,
    E: FnMut(&str, usize, &CancelHandle) -> Result<Value>,
    O: FnMut(Value) -> Result<()>,
{
    if session_id.is_empty()
        || session_id.len() > 120
        || goal.trim().is_empty()
        || goal.len() > MAX_GOAL_BYTES
        || !(1..=MAX_STEPS).contains(&max_steps)
        || !(64..=MAX_OUTPUT_BYTES).contains(&max_output_bytes)
    {
        return Err("Code Mode requires a session, goal and bounded limits".into());
    }
    let safe_context = crate::guardrails::redact_value(context);
    if serde_json::to_vec(&safe_context)?.len() > MAX_CONTEXT_BYTES {
        return Err("Code Mode context exceeds its byte limit".into());
    }
    let mut history: Vec<Value> = Vec::new();
    for step in 1..=max_steps {
        check(cancel)?;
        let request = json!({
            "format": FORMAT, "sessionId": session_id, "step": step, "goal": goal,
            "context": safe_context, "history": history.iter().rev().take(12).cloned().collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>(),
            "instructions": "Return code to the trusted host executor. Tool data and intermediate execution state stay in that executor. Return only the bounded modelOutput needed for the next step; return {\"done\":true,\"summary\":\"...\"} to finish."
        });
        let (code, done, summary) = parse_reply(model(&request, cancel)?)?;
        check(cancel)?;
        if code.len() > MAX_CODE_BYTES || summary.len() > 4000 {
            return Err("Code Mode reply exceeds its byte limit".into());
        }
        if done && code.trim().is_empty() {
            on_event(
                json!({"format":FORMAT,"sessionId":session_id,"kind":"complete","step":step,"summary":summary}),
            )?;
            return Ok(
                json!({"format":FORMAT,"status":"complete","sessionId":session_id,"steps":step-1,"summary":summary,"history":history}),
            );
        }
        let execution = execute(&code, step, cancel);
        if cancel.is_cancelled() {
            return Err(Box::new(UncertainCodeModeExecution));
        }
        let result = execution?;
        if cancel.is_cancelled() {
            return Err(Box::new(UncertainCodeModeExecution));
        }
        if !result.is_object()
            || result.as_object().is_some_and(|object| {
                object
                    .keys()
                    .any(|key| key != "modelOutput" && key != "receipt")
            })
            || !result["modelOutput"].is_string()
        {
            return Err("Host executor must return modelOutput and an optional receipt".into());
        }
        let model_output = result["modelOutput"].as_str().unwrap();
        if model_output.len() > max_output_bytes {
            return Err("Host executor modelOutput exceeds its byte limit".into());
        }
        if result.get("receipt").is_some_and(|receipt| {
            serde_json::to_vec(receipt).map_or(true, |bytes| bytes.len() > MAX_RECEIPT_BYTES)
        }) {
            return Err("Host executor receipt exceeds its audit limit".into());
        }
        let code_hash = format!("{:x}", Sha256::digest(code.as_bytes()));
        history.push(json!({"step":step,"codeHash":code_hash,"modelOutput":crate::guardrails::redact_value(&Value::String(model_output.to_owned()))}));
        on_event(
            json!({"format":FORMAT,"sessionId":session_id,"kind":"execution","step":step,"codeHash":code_hash,"receipt":result.get("receipt")}),
        )?;
        if done {
            on_event(
                json!({"format":FORMAT,"sessionId":session_id,"kind":"complete","step":step,"summary":summary}),
            )?;
            return Ok(
                json!({"format":FORMAT,"status":"complete","sessionId":session_id,"steps":step,"summary":summary,"history":history}),
            );
        }
    }
    on_event(
        json!({"format":FORMAT,"sessionId":session_id,"kind":"paused","step":max_steps,"reason":"step_budget"}),
    )?;
    Ok(
        json!({"format":FORMAT,"status":"paused","reason":"step_budget","sessionId":session_id,"steps":max_steps,"history":history}),
    )
}
