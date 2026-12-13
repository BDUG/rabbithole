//! Wisper portable conversation archive validation and session projection.
use crate::Result;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const FORMAT: &str = "wisper-conversation/v1";
pub const FORMAT_V2: &str = "wisper-conversation/v2";
pub const LEGACY_FORMAT: &str = "suite-conversation/v1";
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

fn text<'a>(value: &'a Value) -> Option<&'a str> {
    value.as_str().filter(|s| !s.is_empty())
}
fn kind(mime: &str) -> &'static str {
    if mime.starts_with("image/") {
        "image"
    } else if mime.starts_with("audio/") {
        "audio"
    } else if mime.starts_with("video/") {
        "video"
    } else {
        "file"
    }
}
fn valid_mime(value: &str) -> bool {
    let mut parts = value.split('/');
    let Some(a) = parts.next() else { return false };
    let Some(b) = parts.next() else { return false };
    !a.is_empty()
        && !b.is_empty()
        && parts.next().is_none()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".+-/".contains(&c))
}
fn valid_base64(value: &str) -> bool {
    if value.len() % 4 != 0 {
        return false;
    }
    let padding = value.bytes().rev().take_while(|c| *c == b'=').count();
    if padding > 2 {
        return false;
    }
    let body = value.len().saturating_sub(padding);
    let alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let pad_bits_valid = if padding == 0 {
        true
    } else {
        value
            .as_bytes()
            .get(body.saturating_sub(1))
            .and_then(|c| alphabet.find(*c as char))
            .is_some_and(|last| {
                if padding == 1 {
                    last % 4 == 0
                } else {
                    last % 16 == 0
                }
            })
    };
    value
        .bytes()
        .take(value.len().saturating_sub(padding))
        .all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
        && value
            .bytes()
            .skip(value.len().saturating_sub(padding))
            .all(|c| c == b'=')
        && pad_bits_valid
}
fn timestamp(value: &str) -> bool {
    if !value.is_ascii() {
        return false;
    }
    let Some(t) = value.find('T') else {
        return false;
    };
    let (date, time) = value.split_at(t);
    let time = &time[1..];
    if date.len() != 10
        || date.as_bytes().get(4) != Some(&b'-')
        || date.as_bytes().get(7) != Some(&b'-')
    {
        return false;
    }
    let year = date[..4].parse::<u32>().ok();
    let month = date[5..7].parse::<u32>().ok();
    let day = date[8..10].parse::<u32>().ok();
    let Some((year, month, day)) = year.zip(month).zip(day).map(|((y, m), d)| (y, m, d)) else {
        return false;
    };
    let (clock, offset) = if let Some(clock) = time.strip_suffix('Z') {
        (clock, None)
    } else if time.len() >= 7 {
        let index = time.len() - 6;
        let sign = time.as_bytes().get(index);
        if !sign.is_some_and(|c| *c == b'+' || *c == b'-')
            || time.as_bytes().get(index + 3) != Some(&b':')
        {
            return false;
        }
        (&time[..index], Some(&time[index + 1..]))
    } else {
        return false;
    };
    let mut clock_parts = clock.split(':');
    let (Some(hour), Some(minute), Some(second_fraction), None) = (
        clock_parts.next(),
        clock_parts.next(),
        clock_parts.next(),
        clock_parts.next(),
    ) else {
        return false;
    };
    if hour.len() != 2 || minute.len() != 2 {
        return false;
    }
    let (second, fraction) = second_fraction
        .split_once('.')
        .unwrap_or((second_fraction, ""));
    if second.len() != 2
        || (second_fraction.contains('.') && fraction.is_empty())
        || !fraction.bytes().all(|c| c.is_ascii_digit())
    {
        return false;
    }
    let (Some(hour), Some(minute), Some(second)) = (
        hour.parse::<u32>().ok(),
        minute.parse::<u32>().ok(),
        second.parse::<u32>().ok(),
    ) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year == 0
        || month == 0
        || month > 12
        || day == 0
        || day > days[(month - 1) as usize]
        || hour > 23
        || minute > 59
        || second > 59
    {
        return false;
    }
    offset.is_none_or(|offset| {
        offset.len() == 5
            && offset.as_bytes().get(2) == Some(&b':')
            && offset[..2].parse::<u32>().is_ok_and(|n| n <= 23)
            && offset[3..].parse::<u32>().is_ok_and(|n| n <= 59)
    })
}
fn valid_https(value: &str) -> bool {
    let Some(rest) = value
        .get(..8)
        .filter(|prefix| prefix.eq_ignore_ascii_case("https://"))
        .map(|_| &value[8..])
    else {
        return false;
    };
    if value
        .bytes()
        .any(|c| c.is_ascii_whitespace() || c.is_ascii_control() || c == b'\\')
    {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let port_valid = |value: &str| {
        value.is_empty()
            || value
                .strip_prefix(':')
                .is_some_and(|p| !p.is_empty() && p.parse::<u16>().is_ok())
    };
    let host = if authority.starts_with('[') {
        let Some(end) = authority.find(']') else {
            return false;
        };
        let address = &authority[1..end];
        if !address.contains(':')
            || !address
                .bytes()
                .all(|c| c.is_ascii_hexdigit() || c == b':' || c == b'.')
            || !port_valid(&authority[end + 1..])
        {
            return false;
        }
        address
    } else {
        let (host, suffix) = authority.split_once(':').unwrap_or((authority, ""));
        if !port_valid(suffix) || host.contains(':') {
            return false;
        }
        host
    };
    !host.is_empty()
}
fn only_keys(value: &Value, allowed: &[&str], label: &str) -> Result<()> {
    let object = value
        .as_object()
        .ok_or_else(|| format!("Invalid Wisper {label}"))?;
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("Unknown Wisper {label} field: {key}").into());
        }
    }
    Ok(())
}
fn unique<'a>(values: impl Iterator<Item = &'a str>, label: &str) -> Result<BTreeSet<String>> {
    let mut seen = BTreeSet::new();
    for value in values {
        if !seen.insert(value.to_owned()) {
            return Err(format!("Duplicate {label} ID: {value}").into());
        }
    }
    Ok(seen)
}
fn validate_media(item: &Value) -> Result<()> {
    let mime = text(&item["mimeType"]).ok_or("Invalid Wisper attachment")?;
    if text(&item["id"]).is_none()
        || text(&item["name"]).is_none()
        || !["image", "audio", "video", "file"].contains(&item["kind"].as_str().unwrap_or(""))
        || !valid_mime(mime)
        || kind(mime) != item["kind"].as_str().unwrap_or("")
    {
        return Err("Invalid Wisper attachment MIME type".into());
    }
    let data = item["dataUrl"].as_str();
    let url = item["url"].as_str();
    if data.is_some() == url.is_some() {
        return Err("Wisper attachment must have exactly one dataUrl or url".into());
    }
    if let Some(value) = data {
        let Some(rest) = value.strip_prefix("data:") else {
            return Err("Invalid Wisper data URL".into());
        };
        let Some((declared, encoded)) = rest.split_once(";base64,") else {
            return Err("Invalid Wisper data URL".into());
        };
        if declared != mime || !valid_base64(encoded) {
            return Err("Invalid Wisper data URL".into());
        }
        let padding = encoded.bytes().rev().take_while(|c| *c == b'=').count();
        let decoded_len = encoded.len() * 3 / 4 - padding;
        if item
            .get("bytes")
            .and_then(Value::as_u64)
            .is_some_and(|n| n as usize != decoded_len)
        {
            return Err("Wisper attachment byte count does not match data".into());
        }
    }
    if let Some(value) = url {
        if !valid_https(value) {
            return Err("Wisper remote attachments require credential-free HTTPS URLs".into());
        }
    }
    if item
        .get("bytes")
        .is_some_and(|value| value.as_u64().is_none_or(|n| n > MAX_SAFE_INTEGER))
    {
        return Err("Invalid Wisper attachment byte count".into());
    }
    if item.get("sha256").is_some()
        && !item["sha256"]
            .as_str()
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("Invalid Wisper attachment digest".into());
    }
    Ok(())
}

fn validate_v2(document: &Value, message_ids: &BTreeSet<String>) -> Result<()> {
    let v2_fields = ["workspace", "tasks", "snapshots", "branch"];
    if document["format"] == FORMAT && v2_fields.iter().any(|field| document.get(field).is_some()) {
        return Err(format!("Wisper v2 fields require format {FORMAT_V2}").into());
    }
    if document["format"] != FORMAT_V2 {
        return Ok(());
    }
    if let Some(workspace) = document.get("workspace") {
        if text(&workspace["id"]).is_none()
            || workspace["id"].as_str().unwrap_or("").len() > 200
            || !workspace["id"]
                .as_str()
                .unwrap_or("")
                .bytes()
                .enumerate()
                .all(|(i, b)| b.is_ascii_alphanumeric() || (i > 0 && b"._:-".contains(&b)))
            || workspace
                .get("label")
                .is_some_and(|v| !v.is_string() || v.as_str().unwrap_or("").chars().count() > 160)
            || workspace.get("extensions").is_some_and(|v| !v.is_object())
        {
            return Err("Invalid Wisper workspace".into());
        }
        only_keys(workspace, &["id", "label", "extensions"], "workspace")?;
    }
    if let Some(tasks) = document.get("tasks") {
        let rows = tasks.as_array().ok_or("Wisper tasks must be an array")?;
        if rows.len() > 100 || !document["workspace"].is_object() {
            return Err("Wisper task snapshots require a workspace and at most 100 tasks".into());
        }
        let task_ids = unique(
            rows.iter().map(|item| text(&item["id"]).unwrap_or("")),
            "task",
        )?;
        let statuses = [
            "proposed",
            "draft",
            "queued",
            "scheduled",
            "running",
            "paused",
            "review",
            "completed",
            "failed",
            "cancelled",
            "interrupted",
        ];
        for task in rows {
            if text(&task["id"]).is_none()
                || task["id"].as_str().unwrap_or("").chars().count() > 100
                || text(&task["title"]).is_none()
                || task["title"].as_str().unwrap_or("").chars().count() > 160
                || text(&task["goal"]).is_none()
                || task["goal"].as_str().unwrap_or("").chars().count() > 20_000
                || !statuses.contains(&task["status"].as_str().unwrap_or(""))
            {
                return Err("Invalid Wisper task".into());
            }
            only_keys(
                task,
                &[
                    "id",
                    "title",
                    "goal",
                    "status",
                    "priority",
                    "labels",
                    "dueDate",
                    "dependsOn",
                    "agentId",
                    "sourceMessageId",
                    "boardRevision",
                    "createdAt",
                    "updatedAt",
                    "extensions",
                ],
                "task",
            )?;
            if task.get("priority").is_some_and(|v| {
                !["urgent", "high", "normal", "low"].contains(&v.as_str().unwrap_or(""))
            }) {
                return Err("Invalid Wisper task priority".into());
            }
            if let Some(labels) = task.get("labels") {
                let values = labels.as_array().ok_or("Invalid Wisper task labels")?;
                if values.len() > 8
                    || values
                        .iter()
                        .any(|v| text(v).is_none() || v.as_str().unwrap_or("").chars().count() > 32)
                    || unique(
                        values.iter().map(|v| v.as_str().unwrap_or("")),
                        "task label",
                    )?
                    .len()
                        != values.len()
                {
                    return Err("Invalid Wisper task labels".into());
                }
            }
            if let Some(date) = task.get("dueDate") {
                let value = date.as_str().unwrap_or("");
                if value.len() != 10
                    || value.as_bytes().get(4) != Some(&b'-')
                    || value.as_bytes().get(7) != Some(&b'-')
                    || !value
                        .bytes()
                        .enumerate()
                        .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
                {
                    return Err("Invalid Wisper task due date".into());
                }
            }
            if let Some(dependencies) = task.get("dependsOn") {
                let values = dependencies
                    .as_array()
                    .ok_or("Invalid Wisper task dependencies")?;
                if values.len() > 20
                    || values.iter().any(|v| {
                        text(v).is_none() || v.as_str().unwrap_or("").chars().count() > 100
                    })
                    || unique(
                        values.iter().map(|v| v.as_str().unwrap_or("")),
                        "task dependency",
                    )?
                    .len()
                        != values.len()
                {
                    return Err("Invalid Wisper task dependencies".into());
                }
            }
            if task
                .get("agentId")
                .is_some_and(|v| !v.is_string() || v.as_str().unwrap_or("").chars().count() > 120)
                || task.get("sourceMessageId").is_some_and(|v| {
                    text(v).is_none() || !message_ids.contains(v.as_str().unwrap_or(""))
                })
                || task.get("boardRevision").is_some_and(|v| {
                    !v.as_str()
                        .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                })
                || ["createdAt", "updatedAt"].iter().any(|key| {
                    task.get(key)
                        .is_some_and(|v| !v.as_str().is_some_and(timestamp))
                })
                || task.get("extensions").is_some_and(|v| !v.is_object())
            {
                return Err("Invalid Wisper task metadata".into());
            }
        }
        let _ = task_ids;
    }
    let snapshots = match document.get("snapshots") {
        Some(value) => value
            .as_array()
            .ok_or("Wisper snapshots must be an array")?
            .as_slice(),
        None => &[],
    };
    if snapshots.len() > 100 {
        return Err("Wisper snapshots must contain at most 100 items".into());
    }
    let snapshot_ids = unique(
        snapshots.iter().map(|item| text(&item["id"]).unwrap_or("")),
        "snapshot",
    )?;
    for snapshot in snapshots {
        let id = text(&snapshot["id"]).unwrap_or("");
        if id.len() < 4
            || id.len() > 80
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            || !["workspace", "conversation"].contains(&snapshot["kind"].as_str().unwrap_or(""))
        {
            return Err("Invalid Wisper snapshot reference".into());
        }
        only_keys(
            snapshot,
            &[
                "id",
                "kind",
                "createdAt",
                "fileCount",
                "manifestSha256",
                "messageSequence",
                "extensions",
            ],
            "snapshot",
        )?;
        if snapshot
            .get("createdAt")
            .is_some_and(|v| !v.as_str().is_some_and(timestamp))
            || snapshot
                .get("fileCount")
                .is_some_and(|v| v.as_u64().is_none_or(|n| n > 1_000_000))
            || snapshot.get("manifestSha256").is_some_and(|v| {
                !v.as_str()
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            })
            || snapshot
                .get("messageSequence")
                .is_some_and(|v| v.as_u64().is_none_or(|n| n > MAX_SAFE_INTEGER))
            || snapshot.get("extensions").is_some_and(|v| !v.is_object())
        {
            return Err("Invalid Wisper snapshot metadata".into());
        }
    }
    if let Some(branch) = document.get("branch") {
        if text(&document["parentConversationId"]).is_none()
            || branch
                .get("forkedAtMessageId")
                .is_some_and(|v| text(v).is_none())
            || branch
                .get("forkedAtSequence")
                .is_some_and(|v| v.as_u64().is_none_or(|n| n > MAX_SAFE_INTEGER))
            || branch.get("snapshotId").is_some_and(|v| {
                text(v).is_none() || !snapshot_ids.contains(v.as_str().unwrap_or(""))
            })
            || branch
                .get("createdAt")
                .is_some_and(|v| !v.as_str().is_some_and(timestamp))
            || branch.get("extensions").is_some_and(|v| !v.is_object())
            || !["forkedAtMessageId", "forkedAtSequence", "snapshotId"]
                .iter()
                .any(|key| branch.get(key).is_some())
        {
            return Err("Invalid Wisper branch metadata".into());
        }
        only_keys(
            branch,
            &[
                "forkedAtMessageId",
                "forkedAtSequence",
                "snapshotId",
                "createdAt",
                "extensions",
            ],
            "branch",
        )?;
    }
    Ok(())
}

pub fn validate(document: &Value) -> Result<()> {
    if !document.is_object()
        || (document["format"] != FORMAT && document["format"] != FORMAT_V2)
        || text(&document["conversationId"]).is_none()
        || text(&document["app"]).is_none()
        || document["app"].as_str().unwrap_or("").chars().count() > 100
        || !document["messages"].is_array()
    {
        return Err("Invalid Wisper conversation envelope".into());
    }
    only_keys(
        document,
        &[
            "format",
            "conversationId",
            "app",
            "createdAt",
            "exportedAt",
            "parentConversationId",
            "participants",
            "messages",
            "attachments",
            "interactions",
            "agentEvents",
            "workspace",
            "tasks",
            "snapshots",
            "branch",
            "extensions",
        ],
        "document",
    )?;
    for field in ["attachments", "interactions", "agentEvents", "participants"] {
        if document.get(field).is_some() && !document[field].is_array() {
            return Err(format!("Wisper {field} must be an array").into());
        }
    }
    for field in ["createdAt", "exportedAt"] {
        if document.get(field).is_some() && !document[field].as_str().is_some_and(timestamp) {
            return Err("Invalid Wisper timestamp".into());
        }
    }
    if document.get("parentConversationId").is_some()
        && text(&document["parentConversationId"]).is_none()
    {
        return Err("Invalid Wisper parent conversation ID".into());
    }
    if document.get("extensions").is_some() && !document["extensions"].is_object() {
        return Err("Wisper extensions must be an object".into());
    }
    let participants = document
        .get("participants")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    unique(
        participants.iter().map(|v| text(&v["id"]).unwrap_or("")),
        "participant",
    )?;
    for item in participants {
        if text(&item["id"]).is_none() || text(&item["kind"]).is_none() {
            return Err("Invalid Wisper participant".into());
        }
        only_keys(
            item,
            &["id", "kind", "label", "provider", "extensions"],
            "participant",
        )?;
        if ["label", "provider"]
            .iter()
            .any(|key| item.get(key).is_some_and(|v| !v.is_string()))
            || item.get("extensions").is_some_and(|v| !v.is_object())
        {
            return Err("Invalid Wisper participant".into());
        }
    }
    let attachments = document
        .get("attachments")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let attachment_ids = unique(
        attachments.iter().map(|v| text(&v["id"]).unwrap_or("")),
        "attachment",
    )?;
    for item in &attachments {
        validate_media(item)?;
        only_keys(
            item,
            &[
                "id",
                "name",
                "kind",
                "mimeType",
                "bytes",
                "dataUrl",
                "url",
                "sha256",
                "extensions",
            ],
            "attachment",
        )?;
        if item.get("extensions").is_some_and(|v| !v.is_object()) {
            return Err("Invalid Wisper attachment extensions".into());
        }
    }
    let messages = document["messages"].as_array().unwrap();
    let message_ids = unique(
        messages.iter().map(|v| text(&v["id"]).unwrap_or("")),
        "message",
    )?;
    let mut previous: Option<u64> = None;
    for message in messages {
        let seq = message["sequence"]
            .as_u64()
            .ok_or("Invalid or out-of-order Wisper message")?;
        if text(&message["id"]).is_none()
            || seq > MAX_SAFE_INTEGER
            || !["user", "assistant", "system", "tool"]
                .contains(&message["role"].as_str().unwrap_or(""))
            || !message["content"].as_array().is_some_and(|a| !a.is_empty())
            || previous.is_some_and(|p| seq <= p)
        {
            return Err("Invalid or out-of-order Wisper message".into());
        }
        only_keys(
            message,
            &[
                "id",
                "turnId",
                "sequence",
                "role",
                "createdAt",
                "replyTo",
                "status",
                "content",
                "extensions",
            ],
            "message",
        )?;
        previous = Some(seq);
        if message.get("turnId").is_some() && text(&message["turnId"]).is_none() {
            return Err("Invalid Wisper turn ID".into());
        }
        if message.get("status").is_some()
            && !["complete", "incomplete", "failed", "reference"]
                .contains(&message["status"].as_str().unwrap_or(""))
        {
            return Err("Invalid Wisper message status".into());
        }
        if message.get("createdAt").is_some()
            && !message["createdAt"].as_str().is_some_and(timestamp)
        {
            return Err("Invalid Wisper message timestamp".into());
        }
        if message.get("replyTo").is_some()
            && (text(&message["replyTo"]).is_none()
                || !message_ids.contains(text(&message["replyTo"]).unwrap())
                || message["replyTo"] == message["id"])
        {
            return Err("Wisper replyTo must reference another message".into());
        }
        if message.get("extensions").is_some() && !message["extensions"].is_object() {
            return Err("Invalid Wisper message extensions".into());
        }
        for block in message["content"].as_array().unwrap() {
            let block_type = text(&block["type"]).ok_or("Invalid Wisper content block")?;
            match block_type {
                "text" => {
                    only_keys(block, &["type", "text"], "text block")?;
                    if !block["text"].is_string() {
                        return Err("Wisper text blocks require text".into());
                    }
                }
                "attachment" => {
                    only_keys(block, &["type", "attachmentId"], "attachment block")?;
                    if text(&block["attachmentId"]).is_none()
                        || !attachment_ids.contains(block["attachmentId"].as_str().unwrap())
                    {
                        return Err("Wisper content references a missing attachment".into());
                    }
                }
                _ => {
                    only_keys(block, &["type", "data"], "extension content block")?;
                    if block.get("data").is_none() {
                        return Err("Unknown Wisper content blocks require inert data".into());
                    }
                }
            }
        }
    }
    let interactions = document
        .get("interactions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    unique(
        interactions.iter().map(|v| text(&v["id"]).unwrap_or("")),
        "interaction",
    )?;
    for item in interactions {
        if text(&item["id"]).is_none()
            || !message_ids.contains(text(&item["messageId"]).unwrap_or(""))
            || text(&item["type"]).is_none()
            || !item["data"].is_object()
        {
            return Err("Invalid Wisper interaction".into());
        }
        only_keys(
            item,
            &["id", "messageId", "type", "createdAt", "data", "extensions"],
            "interaction",
        )?;
        if item.get("createdAt").is_some() && !item["createdAt"].as_str().is_some_and(timestamp) {
            return Err("Invalid Wisper interaction timestamp".into());
        }
        if item.get("extensions").is_some() && !item["extensions"].is_object() {
            return Err("Invalid Wisper interaction extensions".into());
        }
    }
    let events = document
        .get("agentEvents")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let event_ids = unique(events.iter().map(|v| text(&v["id"]).unwrap_or("")), "event")?;
    let event_sequences: BTreeMap<String, u64> = events
        .iter()
        .filter_map(|v| Some((text(&v["id"])?.to_owned(), v["sequence"].as_u64()?)))
        .collect();
    previous = None;
    for event in events {
        let seq = event["sequence"]
            .as_u64()
            .ok_or("Invalid or out-of-order Wisper agent event")?;
        if text(&event["id"]).is_none()
            || seq > MAX_SAFE_INTEGER
            || text(&event["type"]).is_none()
            || !event["payload"].is_object()
            || previous.is_some_and(|p| seq <= p)
        {
            return Err("Invalid or out-of-order Wisper agent event".into());
        }
        only_keys(
            event,
            &[
                "id",
                "sequence",
                "type",
                "occurredAt",
                "turnId",
                "parentEventId",
                "payload",
                "extensions",
            ],
            "agent event",
        )?;
        previous = Some(seq);
        if event.get("occurredAt").is_some() && !event["occurredAt"].as_str().is_some_and(timestamp)
        {
            return Err("Invalid Wisper event timestamp".into());
        }
        if event.get("turnId").is_some() && text(&event["turnId"]).is_none() {
            return Err("Invalid Wisper event turn ID".into());
        }
        if let Some(parent) = event.get("parentEventId") {
            let parent_id = text(parent).ok_or("Invalid Wisper parent event ID")?;
            if !event_ids.contains(parent_id)
                || parent_id == text(&event["id"]).unwrap()
                || event_sequences.get(parent_id).is_none_or(|p| *p >= seq)
            {
                return Err("Wisper parentEventId must reference an earlier event".into());
            }
        }
        if event.get("extensions").is_some() && !event["extensions"].is_object() {
            return Err("Invalid Wisper event extensions".into());
        }
    }
    validate_v2(document, &message_ids)
}

pub fn from_legacy(value: &Value, app: &str) -> Result<Value> {
    if value["format"] == FORMAT || value["format"] == FORMAT_V2 {
        validate(value)?;
        if value["app"] != app {
            return Err(format!("Choose a conversation archive for {app}").into());
        }
        return Ok(value.clone());
    }
    if (value.get("format").is_some() && value["format"] != LEGACY_FORMAT)
        || value
            .get("app")
            .or_else(|| value.get("tool"))
            .and_then(Value::as_str)
            != Some(app)
        || !value["messages"].is_array()
    {
        return Err(format!("Choose a conversation JSON export for {app}").into());
    }
    let mut attachments = Vec::new();
    let mut interactions = Vec::new();
    let mut messages = Vec::new();
    let mut active_turn = String::new();
    let mut turn = 0usize;
    for (index, item) in value["messages"].as_array().unwrap().iter().enumerate() {
        let role = item["role"].as_str().unwrap_or("");
        let content_text = item["text"]
            .as_str()
            .ok_or("Conversation messages must have user/assistant roles and text")?;
        if role != "user" && role != "assistant" {
            return Err("Conversation messages must have user/assistant roles and text".into());
        }
        if role == "user" {
            turn += 1;
            active_turn = format!("legacy-turn-{turn}");
        }
        if active_turn.is_empty() {
            turn += 1;
            active_turn = format!("legacy-turn-{turn}");
        }
        let id = format!("legacy-message-{}", index + 1);
        let mut content = vec![json!({"type":"text","text":content_text})];
        if let Some(media) = item["media"].as_array() {
            for (mi, source) in media.iter().enumerate() {
                let mime = text(&source["mimeType"]).ok_or("Invalid transcript media")?;
                let aid = format!("{id}-attachment-{}", mi + 1);
                let mut attachment = json!({"id":aid,"name":source["name"].as_str().unwrap_or("attachment"),"kind":source["kind"].as_str().unwrap_or(kind(mime)),"mimeType":mime});
                for key in ["dataUrl", "url", "bytes", "sha256"] {
                    if let Some(value) = source.get(key) {
                        attachment[key] = value.clone();
                    }
                }
                attachments.push(attachment);
                content.push(json!({"type":"attachment","attachmentId":aid}));
            }
        }
        messages.push(json!({"id":id,"turnId":active_turn,"sequence":index,"role":role,"status":"reference","content":content}));
        if let Some(error) = item["error"].as_str().filter(|s| !s.is_empty()) {
            interactions.push(json!({"id":format!("{id}-validation"),"messageId":id,"type":"validation","data":{"status":"rejected","message":error}}));
        }
        if let Some(status) = item["proposalStatus"].as_str().filter(|s| !s.is_empty()) {
            interactions.push(json!({"id":format!("{id}-proposal"),"messageId":id,"type":"proposal","data":{"status":status}}));
        }
    }
    let mut result = json!({"format":FORMAT,"conversationId":value["conversationId"].as_str().unwrap_or("legacy-import"),"app":app,"messages":messages,"attachments":attachments,"interactions":interactions,"agentEvents":[]});
    if result["conversationId"] == "legacy-import" {
        result["conversationId"] = json!(format!("legacy-{}", std::process::id()));
    }
    validate(&result)?;
    Ok(result)
}

pub fn to_transcript(document: &Value) -> Result<Vec<Value>> {
    validate(document)?;
    let mut attachments = BTreeMap::new();
    for item in document
        .get("attachments")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
    {
        if let Some(id) = text(&item["id"]) {
            attachments.insert(id.to_owned(), item);
        }
    }
    let mut interactions: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for item in document
        .get("interactions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
    {
        interactions
            .entry(item["messageId"].as_str().unwrap().to_owned())
            .or_default()
            .push(item.clone());
    }
    let mut output = Vec::new();
    for message in document["messages"].as_array().unwrap() {
        let mut text_value = String::new();
        let mut media = Vec::new();
        for block in message["content"].as_array().unwrap() {
            match block["type"].as_str().unwrap() {
                "text" => text_value.push_str(block["text"].as_str().unwrap()),
                "attachment" => {
                    if let Some(item) = attachments.get(block["attachmentId"].as_str().unwrap()) {
                        media.push((*item).clone());
                    }
                }
                _ => text_value.push_str(
                    &block["data"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| block["data"].to_string()),
                ),
            }
        }
        let id = message["id"].as_str().unwrap();
        let mut row = json!({"id":id,"turnId":message.get("turnId").cloned().unwrap_or(Value::Null),"sequence":message["sequence"],"role":message["role"],"text":text_value,"contentBlocks":message["content"]});
        if let Some(status) = message.get("status") {
            row["status"] = status.clone();
        }
        for key in ["createdAt", "replyTo", "extensions"] {
            if let Some(value) = message.get(key) {
                row[key] = value.clone();
            }
        }
        if !media.is_empty() {
            row["media"] = Value::Array(media);
        }
        if let Some(values) = interactions.get(id) {
            row["interactions"] = Value::Array(values.clone());
        }
        for item in interactions.get(id).into_iter().flatten() {
            if item["type"] == "validation" {
                row["error"] = item["data"]["message"].clone();
            }
            if item["type"] == "proposal" {
                row["proposalStatus"] = item["data"]["status"].clone();
                if item["data"].get("summary").is_some() {
                    row["proposalSummary"] = item["data"]["summary"].clone();
                }
            }
        }
        output.push(row);
    }
    Ok(output)
}

fn completion_data(value: &Value) -> Value {
    let mut data = serde_json::Map::new();
    if matches!(
        value["outcome"].as_str(),
        Some("complete" | "partial" | "blocked")
    ) {
        data.insert("outcome".into(), value["outcome"].clone());
    }
    if value["summary"]
        .as_str()
        .is_some_and(|summary| !summary.is_empty())
    {
        data.insert("summary".into(), value["summary"].clone());
    }
    if let Some(items) = value["verification"].as_array() {
        data.insert(
            "verification".into(),
            Value::Array(
                items
                    .iter()
                    .filter(|item| item.is_string())
                    .cloned()
                    .collect(),
            ),
        );
    }
    for key in ["evidence", "acceptance"] {
        if value[key].is_object() {
            data.insert(key.into(), value[key].clone());
        }
    }
    Value::Object(data)
}

fn upsert_interaction(interactions: &mut Vec<Value>, message_id: &str, kind: &str, data: Value) {
    let Some(fields) = data.as_object() else {
        return;
    };
    if fields.is_empty() {
        return;
    }
    if let Some(existing) = interactions
        .iter_mut()
        .find(|item| item["messageId"] == message_id && item["type"] == kind)
    {
        if let (Some(target), Some(source)) = (existing["data"].as_object_mut(), data.as_object()) {
            for (key, value) in source {
                target.insert(key.clone(), value.clone());
            }
        }
    } else {
        let safe_kind = kind.replace('.', "-").replace('/', "-");
        interactions.push(json!({"id":format!("{}-{}", message_id, safe_kind),"messageId":message_id,"type":kind,"data":data}));
    }
}

pub fn from_session(session: &Value, app: Option<&str>) -> Result<Value> {
    let session_id = text(&session["id"])
        .or_else(|| text(&session["sessionId"]))
        .ok_or("Session snapshot needs an ID")?;
    let app = app
        .or_else(|| text(&session["tool"]))
        .unwrap_or("codingagentlib");
    let mut messages = Vec::new();
    let mut events = Vec::new();
    let mut interactions = Vec::new();
    let mut latest_assistant: Option<String> = None;
    let mut sequence = 0usize;
    let mut turn = 0usize;
    if let Some(goal) = session["goal"].as_str().filter(|s| !s.is_empty()) {
        turn += 1;
        messages.push(json!({"id":"goal","turnId":format!("turn-{turn}"),"sequence":sequence,"role":"user","text":goal,"status":"complete"}));
        sequence += 1;
    }
    if let Some(source_events) = session["events"].as_array() {
        for (index, source) in source_events.iter().enumerate() {
            let kind_value = source
                .get("kind")
                .and_then(Value::as_str)
                .or_else(|| source.get("type").and_then(Value::as_str))
                .unwrap_or("unknown");
            let value = source.get("value").filter(|v| v.is_object()).or_else(|| source.get("payload").filter(|v| v.is_object())).cloned().unwrap_or_else(|| json!({"value":source.get("value").or_else(|| source.get("payload")).cloned().unwrap_or(Value::Null)}));
            let seq = source
                .get("index")
                .and_then(Value::as_u64)
                .or_else(|| source.get("sequence").and_then(Value::as_u64))
                .unwrap_or(index as u64);
            let mut event = json!({"id":source.get("id").and_then(Value::as_str).unwrap_or(&format!("event-{index}")),"sequence":seq,"type":source.get("type").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(||format!("agent.{kind_value}")),"payload":{"legacyKind":kind_value,"legacyValue":value}});
            if let Some(time) = source
                .get("time")
                .and_then(Value::as_str)
                .or_else(|| source.get("occurredAt").and_then(Value::as_str))
            {
                event["occurredAt"] = json!(time);
            }
            if let Some(step) = value.get("step").and_then(Value::as_u64) {
                event["turnId"] = json!(format!("turn-{step}"));
            }
            events.push(event);
            if kind_value == "user" && value["text"].is_string() {
                turn += 1;
                messages.push(json!({"id":format!("follow-up-{turn}"),"turnId":format!("turn-{turn}"),"sequence":sequence,"role":"user","text":value["text"],"status":"complete"}));
                latest_assistant = None;
                sequence += 1;
            } else if kind_value == "session_status" && value["question"].is_string() {
                messages.push(json!({"id":format!("question-{}",source.get("index").and_then(Value::as_u64).unwrap_or(sequence as u64)),"turnId":format!("turn-{}",source.get("index").and_then(Value::as_u64).unwrap_or(sequence as u64)),"sequence":sequence,"role":"assistant","text":value["question"],"status":"complete"}));
                sequence += 1;
            } else if kind_value == "assistant" {
                let answer = value
                    .get("summary")
                    .or_else(|| value.get("question"))
                    .or_else(|| value.get("plan"));
                if answer
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
                {
                    let message_id = format!(
                        "assistant-{}",
                        source
                            .get("index")
                            .and_then(Value::as_u64)
                            .unwrap_or(sequence as u64)
                    );
                    messages.push(json!({"id":message_id,"turnId":format!("turn-{}",value.get("step").and_then(Value::as_u64).unwrap_or(sequence as u64)),"sequence":sequence,"role":"assistant","text":answer,"status":"complete"}));
                    latest_assistant = Some(message_id.clone());
                    if value["status"] == "done" {
                        upsert_interaction(
                            &mut interactions,
                            &message_id,
                            "agent.completion/v1",
                            completion_data(&value),
                        );
                    }
                    if value["reflection"].is_object()
                        && value["reflection"]["observation"].is_string()
                        && value["reflection"]["adjustment"].is_string()
                    {
                        let reflection = &value["reflection"];
                        let mut data = json!({"observation":reflection["observation"],"adjustment":reflection["adjustment"]});
                        if reflection["evidenceIds"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().all(Value::is_string))
                        {
                            data["evidenceIds"] = reflection["evidenceIds"].clone();
                        }
                        upsert_interaction(
                            &mut interactions,
                            &message_id,
                            "agent.reflection/v1",
                            data,
                        );
                    }
                    sequence += 1;
                }
            } else if kind_value == "completion" {
                let message_id = if let Some(id) = latest_assistant.clone() {
                    id
                } else if let Some(summary) = value["summary"]
                    .as_str()
                    .filter(|summary| !summary.is_empty())
                {
                    let id = format!(
                        "completion-{}",
                        source
                            .get("index")
                            .and_then(Value::as_u64)
                            .unwrap_or(sequence as u64)
                    );
                    messages.push(json!({"id":id,"turnId":format!("turn-{}",source.get("index").and_then(Value::as_u64).unwrap_or(sequence as u64)),"sequence":sequence,"role":"assistant","text":summary,"status":"complete"}));
                    sequence += 1;
                    latest_assistant = Some(id.clone());
                    id
                } else {
                    continue;
                };
                upsert_interaction(
                    &mut interactions,
                    &message_id,
                    "agent.completion/v1",
                    completion_data(&value),
                );
            }
        }
    }
    let mut message_rows = Vec::new();
    for message in messages {
        let mut row = message;
        let text_value = row
            .get("text")
            .cloned()
            .unwrap_or(Value::String(String::new()));
        row.as_object_mut().unwrap().remove("text");
        row["content"] = json!([{"type":"text","text":text_value}]);
        message_rows.push(row);
    }
    let mut document = json!({"format":FORMAT,"conversationId":session_id,"app":app,"messages":message_rows,"attachments":[],"interactions":interactions,"agentEvents":events});
    let mut has_v2_metadata = false;
    for key in ["workspace", "tasks", "snapshots", "branch"] {
        if let Some(value) = session.get(key).filter(|value| !value.is_null()) {
            document[key] = value.clone();
            has_v2_metadata = true;
        }
    }
    let parent = session.get("branchOf").filter(|value| value.is_object());
    let parent_id = session
        .get("parentConversationId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .or_else(|| parent.and_then(|value| text(&value["sessionId"])));
    if let Some(parent_id) = parent_id {
        document["parentConversationId"] = json!(parent_id);
        has_v2_metadata = true;
    }
    if let Some(snapshot_id) = session
        .get("workspaceSnapshotId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        if !document["snapshots"]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["id"] == snapshot_id))
        {
            let mut snapshot = json!({"id":snapshot_id,"kind":"workspace"});
            if let Some(files) = session.get("manifest").and_then(Value::as_object) {
                snapshot["fileCount"] = json!(files.len());
            }
            if let Some(created_at) = parent
                .and_then(|value| value.get("createdAt"))
                .and_then(Value::as_str)
                .filter(|value| timestamp(value))
            {
                snapshot["createdAt"] = json!(created_at);
            }
            if !document["snapshots"].is_array() {
                document["snapshots"] = json!([]);
            }
            document["snapshots"].as_array_mut().unwrap().push(snapshot);
        }
        has_v2_metadata = true;
    }
    if document.get("branch").is_none() {
        if let Some(parent) = parent.filter(|_| parent_id.is_some()) {
            let mut branch = json!({});
            if let Some(message_id) = parent
                .get("forkedAtMessageId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                branch["forkedAtMessageId"] = json!(message_id);
            }
            if let Some(sequence) = parent
                .get("forkedAtSequence")
                .and_then(Value::as_u64)
                .filter(|value| *value <= MAX_SAFE_INTEGER)
            {
                branch["forkedAtSequence"] = json!(sequence);
            }
            if let Some(snapshot_id) = session
                .get("workspaceSnapshotId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                branch["snapshotId"] = json!(snapshot_id);
            }
            if let Some(created_at) = parent
                .get("createdAt")
                .and_then(Value::as_str)
                .filter(|value| timestamp(value))
            {
                branch["createdAt"] = json!(created_at);
            }
            if branch.as_object().is_some_and(|value| !value.is_empty()) {
                document["branch"] = branch;
            }
        }
    }
    if has_v2_metadata {
        document["format"] = json!(FORMAT_V2);
    }
    validate(&document)?;
    Ok(document)
}

pub fn branch_archive(
    document: &Value,
    conversation_id: &str,
    snapshot: &Value,
    exported_at: Option<&str>,
) -> Result<Value> {
    validate(document)?;
    if conversation_id.is_empty()
        || conversation_id == text(&document["conversationId"]).unwrap_or("")
    {
        return Err("A conversation branch needs a new ID".into());
    }
    if !snapshot.is_object() {
        return Err("A conversation branch requires a snapshot reference".into());
    }
    let mut child = document.clone();
    child["format"] = json!(FORMAT_V2);
    child["conversationId"] = json!(conversation_id);
    child["parentConversationId"] = document["conversationId"].clone();
    let mut snapshots = document["snapshots"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    snapshots.retain(|item| item["id"] != snapshot["id"]);
    snapshots.push(snapshot.clone());
    child["snapshots"] = json!(snapshots);
    let mut branch = json!({"snapshotId":snapshot["id"]});
    if let Some(last) = document["messages"]
        .as_array()
        .and_then(|messages| messages.last())
    {
        branch["forkedAtMessageId"] = last["id"].clone();
        branch["forkedAtSequence"] = last["sequence"].clone();
    }
    if let Some(exported_at) = exported_at {
        child["exportedAt"] = json!(exported_at);
        branch["createdAt"] = json!(exported_at);
    }
    child["branch"] = branch;
    validate(&child)?;
    Ok(child)
}
