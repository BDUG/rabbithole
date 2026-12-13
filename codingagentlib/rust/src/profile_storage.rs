//! Resolve the portable Agent Profile task-worktree backend preference.
use crate::Result;
use serde_json::Value;

pub const FORMAT: &str = "rabbithole-agent-profile/v1";

pub fn worktree_backend(profile: Option<&Value>) -> Result<&'static str> {
    let Some(profile) = profile else {
        return Ok("inherit");
    };
    if !profile.is_object() || profile["format"].as_str() != Some(FORMAT) {
        return Err("Agent Profile must use rabbithole-agent-profile/v1".into());
    }
    let Some(management) = profile.get("worktreeManagement") else {
        return Ok("inherit");
    };
    let object = management
        .as_object()
        .ok_or("Agent Profile worktree management settings are invalid")?;
    if object.keys().any(|key| key != "backend") {
        return Err("Agent Profile worktree management settings are invalid".into());
    }
    let Some(backend) = object.get("backend") else {
        return Ok("inherit");
    };
    let backend = backend
        .as_str()
        .ok_or("Agent Profile worktree backend must be inherit, local or database")?;
    match backend {
        "inherit" => Ok("inherit"),
        "local" => Ok("local"),
        "database" => Ok("database"),
        _ => Err("Agent Profile worktree backend must be inherit, local or database".into()),
    }
}
