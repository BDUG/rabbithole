use codingagentlib::wisper;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../fixtures")
        .join(name);
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn validates_projects_and_migrates_archives() {
    let document = fixture("wisper-conversation-v1.json");
    wisper::validate(&document).unwrap();
    let transcript = wisper::to_transcript(&document).unwrap();
    assert_eq!(transcript[1]["text"], "I found one unclear sentence.");
    assert_eq!(transcript[1]["media"][0]["name"], "review.png");
    assert_eq!(transcript[1]["media"][0]["id"], "image-1");
    assert_eq!(
        transcript[0]["contentBlocks"],
        document["messages"][0]["content"]
    );
    assert_eq!(transcript[1]["interactions"].as_array().unwrap().len(), 2);
    let old = fixture("suite-conversation-v1.json");
    let migrated = wisper::from_legacy(&old, "textiX").unwrap();
    assert_eq!(migrated["format"], wisper::FORMAT);
    assert_eq!(migrated["messages"][0]["id"], "legacy-message-1");
    assert!(!migrated.to_string().contains("PRIVATE provider request"));
    assert!(wisper::from_legacy(&old, "markiX").is_err());
}

#[test]
fn rejects_invalid_order_references_and_urls() {
    let document = fixture("wisper-conversation-v1.json");
    let mut reversed = document.clone();
    reversed["messages"] = json!(document["messages"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .cloned()
        .collect::<Vec<_>>());
    assert!(wisper::validate(&reversed).is_err());
    let mut bad_time = document.clone();
    bad_time["createdAt"] = json!("2026-02-29T03:04:05Z");
    assert!(wisper::validate(&bad_time).is_err());
    let mut bad_padding = document.clone();
    bad_padding["attachments"][0]["dataUrl"] = json!("data:image/png;base64,AB==");
    assert!(wisper::validate(&bad_padding).is_err());
    let mut remote = document.clone();
    remote["attachments"][0]
        .as_object_mut()
        .unwrap()
        .remove("dataUrl");
    remote["attachments"][0]["url"] = json!("http://example.test/a.png");
    assert!(wisper::validate(&remote).is_err());
    let mut broken = document;
    broken["interactions"] = json!([{"id":"bad","messageId":"missing","type":"comment","data":{}}]);
    assert!(wisper::validate(&broken).is_err());
}

#[test]
fn session_projection_preserves_legacy_event_payloads() {
    let session = json!({"id":"session-1","tool":"codeiX","goal":"Inspect safely","events":[
      {"index":0,"time":"2026-01-02T03:04:05Z","kind":"tool_call","value":{"step":1,"callId":"call-1","tool":"lookup","args":{"id":"x"}}},
      {"index":1,"kind":"tool_result","value":{"step":1,"callId":"call-1","ok":true}}
    ]});
    let archive = wisper::from_session(&session, None).unwrap();
    assert_eq!(
        archive["messages"][0]["content"][0]["text"],
        "Inspect safely"
    );
    assert_eq!(archive["agentEvents"][0]["type"], "agent.tool_call");
    assert_eq!(
        archive["agentEvents"][0]["payload"]["legacyValue"]["callId"],
        "call-1"
    );
    assert_eq!(
        archive["agentEvents"][0]["occurredAt"],
        "2026-01-02T03:04:05Z"
    );
}
