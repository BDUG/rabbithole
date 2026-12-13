//! Bounded model-facing projections for successful tool results.
use crate::Result;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub type SpillToolOutput = dyn FnMut(&[u8], &Value) -> Result<Value> + Send;

/// Redact and page a retained result using Unicode character offsets.
pub fn page_tool_output(
    result: &Value,
    call_id: &str,
    tool: &str,
    offset: usize,
    limit: usize,
) -> Result<Value> {
    if call_id.is_empty() || call_id.len() > 200 || tool.is_empty() || tool.len() > 100 {
        return Err("Invalid tool-output page identity".into());
    }
    if limit == 0 || limit > 2000 {
        return Err("Tool output page limit must be 1..2000".into());
    }
    let safe_result = crate::guardrails::redact_value(result);
    let content = serde_json::to_string(&safe_result)?;
    let chars = content.chars().collect::<Vec<_>>();
    if offset > chars.len() {
        return Err("Tool output offset exceeds the available result".into());
    }
    let end = offset.saturating_add(limit).min(chars.len());
    Ok(json!({
        "format":"codingagentlib/tool-output-page/v1",
        "callId":call_id,
        "tool":tool,
        "content":chars[offset..end].iter().collect::<String>(),
        "offset":offset,
        "nextOffset":end,
        "totalCharacters":chars.len(),
        "sha256":format!("{:x}", Sha256::digest(content.as_bytes())),
        "done":end==chars.len()
    }))
}

/// Clone an event list and replace oversized successful tool results only in
/// that clone. The session's original receipts remain untouched.
pub fn project_tool_output_events(
    events: &[Value],
    max_bytes: usize,
    mut spill: Option<&mut SpillToolOutput>,
) -> Result<Vec<Value>> {
    if !(64..=1_000_000).contains(&max_bytes) {
        return Err("tool output preview must be between 64 and 1000000 bytes".into());
    }
    let mut projected = Vec::with_capacity(events.len());
    for event in events {
        let mut copy = event.clone();
        if copy["kind"] != "tool_result"
            || copy["value"]["ok"] != true
            || copy["value"]["tool"] == "read_tool_output"
        {
            projected.push(copy);
            continue;
        }
        let Some(result) = copy["value"].get("result") else {
            projected.push(copy);
            continue;
        };
        let safe_result = crate::guardrails::redact_value(result);
        let bytes = serde_json::to_vec(&safe_result)?;
        if bytes.len() <= max_bytes {
            projected.push(copy);
            continue;
        }
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let metadata = json!({
            "sessionId": copy["sessionId"],
            "callId": copy["value"]["callId"],
            "tool": copy["value"]["tool"],
            "bytes": bytes.len(),
            "sha256": digest.clone()
        });
        let reference = match spill.as_deref_mut() {
            Some(store) => Some(store(&bytes, &metadata)?),
            None => None,
        };
        if reference.as_ref().is_some_and(|value| !value.is_object()) {
            return Err("tool output spill callback must return an object reference".into());
        }
        let preview_end = std::str::from_utf8(&bytes[..max_bytes])
            .map(|_| max_bytes)
            .unwrap_or_else(|error| error.valid_up_to());
        let preview = String::from_utf8_lossy(&bytes[..preview_end]).into_owned();
        let has_reference = reference.is_some();
        copy["value"]["result"] = json!({
            "format": "codingagentlib/tool-output-ref/v1",
            "preview": preview,
            "bytes": bytes.len(),
            "sha256": digest,
            "truncated": true,
            "reference": reference.as_ref().map(crate::guardrails::redact_value)
        });
        if !has_reference {
            copy["value"]["result"]
                .as_object_mut()
                .unwrap()
                .remove("reference");
        }
        projected.push(copy);
    }
    Ok(projected)
}
