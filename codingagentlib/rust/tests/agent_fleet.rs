use codingagentlib::agent_fleet::{
    fleet_from_definition, normalize_fleet_definition, run_fleet, verify_agent_trail,
    docker_command, AgentHandler, AgentTrail, DockerCommandOptions,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

fn manifest() -> Value {
    json!({
        "format":"codingagentlib/agent-fleet-definition-v1",
        "id":"release-review",
        "name":"Release Review",
        "pods":[{"id":"review","agents":[{"id":"security"},{"id":"disabled","enabled":false}]}]
    })
}

#[test]
fn definition_binds_host_callbacks_and_produces_a_verifiable_trail() {
    let definition = normalize_fleet_definition(&manifest()).unwrap();
    let mut handlers: HashMap<String, AgentHandler> = HashMap::new();
    handlers.insert("security".into(), Arc::new(|context| Ok(json!(context.agent_id))));
    let fleet = fleet_from_definition(&definition, &handlers).unwrap();
    let result = run_fleet(fleet, AgentTrail::new("rust-trail").unwrap()).unwrap();
    assert_eq!(result["status"], "completed");
    assert_eq!(result["results"][0]["value"], "security");
    assert!(verify_agent_trail(&result["trail"]));
}

#[test]
fn trail_tampering_is_detected_and_manifest_limits_are_checked() {
    let document = AgentTrail::new("rust-trail").unwrap();
    document.append("agent.started", json!({"agentId":"one"})).unwrap();
    let mut snapshot = document.snapshot().unwrap();
    assert!(verify_agent_trail(&snapshot));
    snapshot["events"][0]["data"]["agentId"] = json!("two");
    assert!(!verify_agent_trail(&snapshot));
    let invalid = json!({"format":"codingagentlib/agent-fleet-definition-v1","id":"too-many","name":"Too Many","pods":(0..9).map(|i|json!({"id":format!("pod-{i}"),"agents":[{"id":format!("agent-{i}")}]})).collect::<Vec<_>>()});
    assert!(normalize_fleet_definition(&invalid).is_err());
    let cross_sdk: Value = serde_json::from_str(include_str!("../../testdata/agent-trail-v1.json")).unwrap();
    assert!(verify_agent_trail(&cross_sdk));
    let host_export: Value = serde_json::from_str(include_str!("../../testdata/agent-trail-session-export-v1.json")).unwrap();
    assert!(verify_agent_trail(&host_export));
}

#[test]
fn docker_adapter_rejects_floating_images_and_network_access_before_launch() {
    let workspace = std::env::current_dir().unwrap();
    let base = |image: &str, network: &str| DockerCommandOptions {
        workspace: workspace.clone(), image: image.into(), command: "/agent".into(), args: vec![],
        timeout_ms: 120_000, max_output_bytes: 1024 * 1024, network: network.into(), cancelled: None,
    };
    assert!(docker_command(base("agent:latest", "none")).unwrap_err().contains("digest-pinned"));
    assert!(docker_command(base(&format!("agent@sha256:{}", "a".repeat(64)), "bridge")).unwrap_err().contains("network=none"));
}

#[cfg(unix)]
#[test]
fn docker_adapter_bounds_output_and_removes_a_timed_out_named_container() {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{SystemTime, UNIX_EPOCH};
    if unsafe { libc::geteuid() } == 0 { return; }
    let root = std::env::temp_dir().join(format!("rabbithole-fake-docker-{}-{}", std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
    fs::create_dir_all(&root).unwrap();
    let executable = root.join("docker");
    let log = root.join("docker.log");
    fs::write(&executable, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$FAKE_DOCKER_LOG\"\nif [ \"$1\" = run ]; then i=0; while [ \"$i\" -lt 6000 ]; do printf x; i=$((i+1)); done; exec sleep 10; fi\n").unwrap();
    let mut permissions = fs::metadata(&executable).unwrap().permissions();
    permissions.set_mode(0o700);
    fs::set_permissions(&executable, permissions).unwrap();
    let old_path = std::env::var_os("PATH");
    let old_log = std::env::var_os("FAKE_DOCKER_LOG");
    let mut paths = vec![root.clone()];
    if let Some(old) = &old_path { paths.extend(std::env::split_paths(old)); }
    let joined = std::env::join_paths(paths).unwrap();
    unsafe { std::env::set_var("PATH", joined); std::env::set_var("FAKE_DOCKER_LOG", &log); }
    let result = docker_command(DockerCommandOptions {
        workspace: std::env::current_dir().unwrap(), image: format!("agent@sha256:{}", "a".repeat(64)),
        command: "/agent".into(), args: vec![], timeout_ms: 1000, max_output_bytes: 1024,
        network: "none".into(), cancelled: None,
    }).unwrap();
    unsafe {
        if let Some(value) = old_path { std::env::set_var("PATH", value); } else { std::env::remove_var("PATH"); }
        if let Some(value) = old_log { std::env::set_var("FAKE_DOCKER_LOG", value); } else { std::env::remove_var("FAKE_DOCKER_LOG"); }
    }
    assert!(result.timed_out);
    assert!(result.stdout.len() <= 1024);
    let calls = fs::read_to_string(&log).unwrap();
    let name = calls.split("--name ").nth(1).unwrap().split_whitespace().next().unwrap();
    assert!(calls.contains(&format!("stop --time 2 {name}")));
    assert!(calls.contains(&format!("rm --force {name}")));
    let _ = fs::remove_dir_all(root);
}
