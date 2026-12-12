use codingagentlib::core::{MemorySessionStore, SessionStore};
use codingagentlib::profile_storage::worktree_backend;
use codingagentlib::{create_agent, CoreOptions, RunOptions};
use serde_json::{json, Value};
use std::sync::Arc;

#[test]
fn backend_validation_matches_the_shared_contract_fixture() {
    let fixture: Value = serde_json::from_str(include_str!("../../fixtures/profile-storage-cases.json")).unwrap();
    assert_eq!(fixture["format"], "rabbithole-agent-profile/v1");
    for item in fixture["validCases"].as_array().unwrap() {
        let profile = if item["profilePresent"] == true { Some(&item["profile"]) } else { None };
        assert_eq!(worktree_backend(profile).unwrap(), item["backend"].as_str().unwrap(), "{}", item["name"]);
    }
    for item in fixture["invalidCases"].as_array().unwrap() {
        assert!(worktree_backend(Some(&item["profile"])).is_err(), "{}", item["name"]);
    }
    assert!(worktree_backend(Some(&Value::Null)).is_err());
}

#[test]
fn core_uses_the_profile_selected_store_and_fails_closed_when_missing() -> codingagentlib::Result<()> {
    let profile = json!({
        "format": "rabbithole-agent-profile/v1",
        "worktreeManagement": {"backend": "local"}
    });
    let store = Arc::new(MemorySessionStore::default());
    let mut options = CoreOptions::new(|request, _| {
        Ok(json!({
            "sessionId": request["sessionId"], "step": request["step"], "status": "done",
            "plan": "Finish", "action": null, "summary": "Stored"
        }))
    });
    options.profile = Some(profile.clone());
    options.session_stores.insert("local".into(), store.clone());
    let mut agent = create_agent(options)?;
    let result = agent.run("Use the selected session store", &RunOptions::default())?;
    let session_id = result["sessionId"].as_str().unwrap();
    assert!(store.load("default", session_id)?.is_some());

    let mut missing = CoreOptions::new(|_, _| Ok(Value::Null));
    missing.profile = Some(profile);
    assert!(create_agent(missing).is_err());
    Ok(())
}
