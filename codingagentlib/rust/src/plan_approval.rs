//! Portable binding between a reviewed plan, session and existing permission ceiling.
use crate::Result;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

pub const FORMAT: &str = "codingagentlib/plan-approval/v1";
fn canonical(value: &Value) -> Result<Value> {
    match value {
        Value::Array(values) => Ok(Value::Array(
            values.iter().map(canonical).collect::<Result<Vec<_>>>()?,
        )),
        Value::Object(values) => {
            let mut sorted = Map::new();
            let mut keys: Vec<_> = values.keys().collect();
            keys.sort();
            for key in keys {
                sorted.insert(key.clone(), canonical(&values[key])?);
            }
            Ok(Value::Object(sorted))
        }
        Value::Number(number)
            if number
                .as_i64()
                .is_none_or(|n| n.unsigned_abs() > 9_007_199_254_740_991)
                && number.as_u64().is_none_or(|n| n > 9_007_199_254_740_991) =>
        {
            Err("Plan must use cross-language safe integer numbers".into())
        }
        _ => Ok(value.clone()),
    }
}
pub fn digest_plan(plan: &Value) -> Result<String> {
    let bytes = serde_json::to_vec(&canonical(plan)?)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
fn permission(value: &Value, key: &str) -> Result<bool> {
    value
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| format!("Plan approval requires explicit {key} permission bounds").into())
}
fn permissions(value: &Value) -> Result<Value> {
    Ok(json!({"edits": permission(value, "edits")?, "commands": permission(value, "commands")?}))
}
pub fn create_plan_approval(
    session_id: &str,
    plan: &Value,
    permission_ceiling: &Value,
    approval_id: &str,
    created_at: &str,
) -> Result<Value> {
    if session_id.is_empty()
        || session_id.len() > 160
        || approval_id.is_empty()
        || approval_id.len() > 160
        || created_at.len() > 40
    {
        return Err("Invalid plan approval identity or timestamp".into());
    }
    Ok(
        json!({"format": FORMAT, "approvalId": approval_id, "sessionId": session_id, "planDigest": digest_plan(plan)?, "permissionCeiling": permissions(permission_ceiling)?, "status": "pending", "createdAt": created_at}),
    )
}
pub fn decide_plan_approval(
    record: &Value,
    decision: &str,
    current_plan: &Value,
    reviewer: &str,
    decided_at: &str,
) -> Result<Value> {
    if record["format"] != FORMAT
        || record["status"] != "pending"
        || !["approved", "rejected"].contains(&decision)
        || reviewer.trim().is_empty()
        || reviewer.len() > 160
        || decided_at.len() > 40
    {
        return Err("Invalid or already decided plan approval".into());
    }
    let mut next = record.clone();
    next["decidedAt"] = json!(decided_at);
    next["reviewer"] = json!(reviewer.trim());
    if digest_plan(current_plan)? != record["planDigest"].as_str().unwrap_or("") {
        next["status"] = json!("stale");
        next["note"] = json!("The reviewed plan changed; create a new approval before Build.");
    } else {
        next["status"] = json!(decision);
        next["note"] = json!("Plan approval does not grant or widen workspace permissions.");
    }
    Ok(next)
}
pub fn assert_plan_runnable(
    record: &Value,
    session_id: &str,
    current_plan: &Value,
    requested_permissions: &Value,
) -> Result<Value> {
    if record["format"] != FORMAT
        || record["status"] != "approved"
        || record["sessionId"] != session_id
        || record["planDigest"] != digest_plan(current_plan)?
    {
        return Err("An approved current plan for this session is required before Build".into());
    }
    let requested = permissions(requested_permissions)?;
    let ceiling = permissions(&record["permissionCeiling"])?;
    for key in ["edits", "commands"] {
        if requested[key] == true && ceiling[key] != true {
            return Err(
                "Plan approval cannot grant permissions beyond the host-approved ceiling".into(),
            );
        }
    }
    Ok(
        json!({"format": FORMAT, "approvalId": record["approvalId"], "sessionId": session_id, "planDigest": record["planDigest"], "permissions": requested, "note": "Permission checks remain enforced by the host for every operation."}),
    )
}
