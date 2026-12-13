use crate::{
    runtime::{hash, resolve, Runtime},
    Result,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::OpenOptions,
    io::Read,
};
const NOTE:&str="Hashes cover known inspected/edited workspace files and managed scripts, not every dependency or command-side effect. Matching hashes establish input continuity, not test adequacy, hermeticity or an atomic snapshot. Changed inputs need fresh verification; do not replay commands automatically.";
fn stale_reads(runtime: &Runtime, id: &str) -> Value {
    let mut actions = BTreeMap::<String, Value>::new();
    let mut expected = BTreeMap::<(String, String), Value>::new();
    if let Some(events) = runtime.sessions[id]["events"].as_array() {
        for event in events {
            let value = &event["value"];
            if event["kind"] == "action" || event["kind"] == "assistant" && value["status"] == "act"
            {
                let call_id = value["id"].as_str().map(str::to_owned).or_else(|| {
                    value["sessionId"]
                        .as_str()
                        .zip(value["step"].as_u64())
                        .map(|(session, step)| format!("{session}_{step}"))
                });
                if let Some(call_id) = call_id {
                    actions.insert(
                        call_id,
                        if event["kind"] == "assistant" {
                            json!({"tool":value["action"]["tool"],"args":value["action"]["args"]})
                        } else {
                            value.clone()
                        },
                    );
                }
                continue;
            }
            if event["kind"] != "observation" || value["ok"] != true {
                continue;
            }
            let Some(action) = value["id"]
                .as_str()
                .and_then(|call_id| actions.get(call_id))
            else {
                continue;
            };
            let tool = action["tool"].as_str().unwrap_or("");
            if [
                "write_file",
                "replace_text",
                "apply_edits",
                "delete_file",
                "restore_file",
            ]
            .contains(&tool)
            {
                if let Some(path) = action["args"]["path"].as_str() {
                    expected.remove(&("workspace".to_owned(), path.to_owned()));
                }
                continue;
            }
            if ["write_script", "delete_script"].contains(&tool) {
                if let Some(path) = action["args"]["path"].as_str() {
                    expected.remove(&("script".to_owned(), path.to_owned()));
                }
                continue;
            }
            let mut rows = vec![];
            if ["read_file", "read_script"].contains(&tool) {
                if let (Some(path), Some(hash)) = (
                    action["args"]["path"].as_str(),
                    value["result"]["hash"].as_str(),
                ) {
                    rows.push((
                        if tool == "read_script" {
                            "script"
                        } else {
                            "workspace"
                        },
                        path,
                        hash,
                    ));
                }
            } else if tool == "read_files" {
                if let Some(files) = value["result"]["files"].as_array() {
                    for file in files {
                        if let (Some(path), Some(hash)) =
                            (file["path"].as_str(), file["hash"].as_str())
                        {
                            rows.push(("workspace", path, hash));
                        }
                    }
                }
            } else if tool == "parallel_read" {
                if let Some(results) = value["result"]["results"].as_array() {
                    for child in results {
                        if child["ok"] != true || child["tool"] != "read_file" {
                            continue;
                        }
                        if let (Some(path), Some(hash)) = (
                            child["result"]["path"].as_str(),
                            child["result"]["hash"].as_str(),
                        ) {
                            rows.push(("workspace", path, hash));
                        }
                    }
                }
            }
            for (kind, path, hash) in rows {
                let key = (kind.to_owned(), path.to_owned());
                expected.remove(&key);
                if expected.len() >= 256 {
                    if let Some(oldest) = expected.keys().next().cloned() {
                        expected.remove(&oldest);
                    }
                }
                expected.insert(key, json!(hash));
            }
        }
    }
    if expected.is_empty() {
        return json!([]);
    }
    let extra: Vec<Value> = expected
        .keys()
        .map(|(kind, path)| json!({"kind":kind,"path":path}))
        .collect();
    let current = capture_paths(runtime, id, &json!(extra), true);
    let actual: BTreeMap<(String, String), Value> = current["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            Some((
                (
                    row["kind"].as_str()?.to_owned(),
                    row["path"].as_str()?.to_owned(),
                ),
                row["hash"].clone(),
            ))
        })
        .collect();
    json!(expected
        .into_iter()
        .filter_map(|((kind, path), digest)| {
            let current = actual
                .get(&(kind.clone(), path.clone()))
                .cloned()
                .unwrap_or(json!("unavailable"));
            (current != digest).then_some(
                json!({"kind":kind,"path":path,"expectedHash":digest,"actualHash":current}),
            )
        })
        .take(256)
        .collect::<Vec<_>>())
}
fn targets(runtime: &Runtime, id: &str, extra: &Value) -> BTreeSet<(String, String)> {
    let session = &runtime.sessions[id];
    let mut paths = BTreeSet::new();
    if let Some(events) = session["events"].as_array() {
        for event in events {
            let parent = &event["value"];
            if event["kind"] != "observation" {
                continue;
            }
            let mut receipts = vec![parent];
            if parent["tool"] == "parallel_read" {
                if let Some(children) = parent["result"]["results"].as_array() {
                    receipts.extend(children);
                }
            }
            for v in receipts {
                if v["ok"] != true {
                    continue;
                }
                if let (Some(tool), Some(path)) = (v["tool"].as_str(), v["result"]["path"].as_str())
                {
                    let kind = if [
                        "read_file",
                        "write_file",
                        "replace_text",
                        "apply_edits",
                        "delete_file",
                        "restore_file",
                    ]
                    .contains(&tool)
                    {
                        Some("workspace")
                    } else if ["read_script", "write_script", "delete_script"].contains(&tool) {
                        Some("script")
                    } else {
                        None
                    };
                    if let Some(kind) = kind {
                        paths.insert((kind.to_owned(), path.to_owned()));
                    }
                }
            }
        }
    }
    for rows in [
        &session["verificationBinding"]["files"],
        &session["delegationFiles"],
        extra,
    ] {
        if let Some(rows) = rows.as_array() {
            for row in rows {
                if let (Some(kind), Some(path)) = (row["kind"].as_str(), row["path"].as_str()) {
                    if ["workspace", "script"].contains(&kind) {
                        paths.insert((kind.to_owned(), path.to_owned()));
                    }
                }
            }
        }
    }
    paths
}
pub(crate) fn capture(runtime: &Runtime, id: &str, extra: &Value) -> Value {
    capture_paths(runtime, id, extra, false)
}
fn capture_paths(runtime: &Runtime, id: &str, extra: &Value, only_extra: bool) -> Value {
    let paths = if only_extra {
        extra
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| {
                Some((
                    row["kind"].as_str()?.to_owned(),
                    row["path"].as_str()?.to_owned(),
                ))
            })
            .collect()
    } else {
        targets(runtime, id, extra)
    };
    let mut files = vec![];
    let mut warnings = vec![];
    if paths.len() > 256 {
        warnings.push(json!({"reason":"input_count_limit","total":paths.len(),"limit":256}));
    }
    for (kind, path) in paths.iter().take(256) {
        let loaded = (|| -> Result<String> {
            let base = if kind == "script" {
                let base = runtime.state.join(format!("{id}-scripts"));
                if base.is_symlink() {
                    return Err("Symlink script root".into());
                }
                base
            } else {
                runtime.root.clone()
            };
            let target = resolve(&base, path)?;
            let mut options = OpenOptions::new();
            options.read(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
            }
            let file = match options.open(target) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok("missing".to_owned())
                }
                Err(e) => return Err(e.into()),
            };
            let metadata = file.metadata()?;
            if !metadata.is_file() || metadata.len() > 2_000_000 {
                return Err("Unsupported verification input".into());
            }
            let mut bytes = vec![];
            file.take(2_000_001).read_to_end(&mut bytes)?;
            if bytes.len() > 2_000_000 {
                return Err("Verification input exceeded budget".into());
            }
            Ok(hash(&bytes))
        })();
        match loaded {
            Ok(hash) => files.push(json!({"kind":kind,"path":path,"hash":hash})),
            Err(_) => warnings.push(json!({"kind":kind,"path":path,"reason":"unavailable"})),
        }
    }
    json!({"files":files,"complete":warnings.is_empty(),"warnings":warnings})
}
fn changes(before: &Value, after: &Value) -> Vec<Value> {
    fn map(value: &Value) -> BTreeMap<(String, String), Value> {
        value["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                (
                    (
                        r["kind"].as_str().unwrap().to_owned(),
                        r["path"].as_str().unwrap().to_owned(),
                    ),
                    r["hash"].clone(),
                )
            })
            .collect()
    }
    let old = map(before);
    let new = map(after);
    old.keys()
        .chain(new.keys())
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|k| old.get(k) != new.get(k))
        .map(|k| json!({"kind":k.0,"path":k.1,"expectedHash":old.get(&k),"actualHash":new.get(&k)}))
        .collect()
}
pub(crate) fn record(runtime: &mut Runtime, id: &str, before: &Value, result: &mut Value) {
    let after = capture(runtime, id, &before["files"]);
    let changed = changes(before, &after);
    let stable = before["complete"] == true && after["complete"] == true && changed.is_empty();
    let successful = result["exitCode"] == 0
        && result["timedOut"] != true
        && result["cancelled"] != true
        && result["outputLimited"] != true;
    let digest = hash(serde_json::to_string(&after["files"]).unwrap().as_bytes());
    runtime.sessions.get_mut(id).unwrap()["verificationBinding"] = json!({"format":"codingagentlib/verification-binding/v1","jobId":result["jobId"],"inputDigest":digest,"successful":successful,"stable":stable,"files":after["files"],"complete":after["complete"],"warnings":after["warnings"],"changedDuringCommand":changed});
    result["verificationBinding"] = json!({"inputDigest":digest,"inputs":after["files"],"stable":stable,"complete":after["complete"],"boundFiles":after["files"].as_array().unwrap().len(),"changedDuringCommand":changed,"warnings":after["warnings"],"note":NOTE});
}
pub(crate) fn freshness(runtime: &Runtime, id: &str) -> Value {
    let stale = stale_reads(runtime, id);
    let binding = &runtime.sessions[id]["verificationBinding"];
    if !binding.is_object() {
        return json!({"format":"codingagentlib/verification-freshness/v1","status":"none","passed":false,"trackedFiles":0,"changed":[],"staleReads":stale,"note":NOTE});
    }
    let current = capture(runtime, id, &binding["files"]);
    let changed = changes(binding, &current);
    let count = binding["files"].as_array().unwrap().len();
    let status = if binding["successful"] != true {
        "failed"
    } else if binding["complete"] != true || current["complete"] != true {
        "unavailable"
    } else if binding["stable"] != true || !changed.is_empty() {
        "stale"
    } else if count == 0 {
        "unbound"
    } else {
        "current"
    };
    json!({"currentInputDigest":hash(serde_json::to_string(&current["files"]).unwrap().as_bytes()),"currentComplete":current["complete"],"currentTrackedFiles":current["files"].as_array().unwrap().len(),"format":"codingagentlib/verification-freshness/v1","status":status,"passed":(["current","unbound"].contains(&status)),"jobId":binding["jobId"],"inputDigest":binding["inputDigest"],"trackedFiles":count,"changed":if changed.is_empty(){binding["changedDuringCommand"].clone()}else{json!(changed)},"warnings":current["warnings"],"staleReads":stale,"note":NOTE})
}
