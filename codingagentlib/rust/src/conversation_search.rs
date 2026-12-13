//! Bounded BM25 search over SDK event logs and Wisper conversation archives.
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn tokens(value: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    for character in value.chars() {
        if character.is_alphanumeric() || character == '_' {
            current.extend(character.to_lowercase());
        } else if !current.is_empty() {
            result.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        result.push(current);
    }
    result
}

fn flatten(value: &Value, output: &mut Vec<String>) {
    match value {
        Value::String(text) => output.push(text.clone()),
        Value::Array(values) => values.iter().for_each(|item| flatten(item, output)),
        Value::Object(values) => values.iter().for_each(|(key, item)| {
            output.push(key.clone());
            flatten(item, output);
        }),
        _ => {}
    }
}

fn rows<'a>(source: &'a Value) -> Result<Vec<(&'static str, usize, &'a Value)>, String> {
    let mut result = Vec::new();
    if let Some(events) = source.as_array() {
        result.extend(
            events
                .iter()
                .enumerate()
                .map(|(index, event)| ("event", index, event)),
        );
        return Ok(result);
    }
    let object = source
        .as_object()
        .ok_or("Conversation source must be an event array, session snapshot or Wisper archive")?;
    for (field, kind) in [
        ("events", "event"),
        ("agentEvents", "agentEvent"),
        ("messages", "message"),
    ] {
        if let Some(events) = object.get(field).and_then(Value::as_array) {
            result.extend(
                events
                    .iter()
                    .enumerate()
                    .map(|(index, event)| (kind, index, event)),
            );
        }
    }
    Ok(result)
}

struct Document {
    source: &'static str,
    index: usize,
    event: Value,
    kind: String,
    text: String,
    terms: Vec<String>,
    frequencies: BTreeMap<String, usize>,
}

fn preview(text: &str, query: &[String], maximum: usize) -> String {
    let clean = crate::guardrails::redact_secrets(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean.chars().count() <= maximum {
        return clean;
    }
    let lower = clean.to_lowercase();
    let found = query
        .iter()
        .filter_map(|term| lower.find(term))
        .min()
        .unwrap_or(0);
    let mut start = found.saturating_sub(maximum / 3);
    if !clean.is_char_boundary(start) {
        while start > 0 && !clean.is_char_boundary(start) {
            start -= 1;
        }
    }
    let mut end = (start + maximum).min(clean.len());
    while end > start && !clean.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        &clean[start..end],
        if end < clean.len() { "…" } else { "" }
    )
}

/// Return source-indexed search hits. Scores use Okapi BM25 and previews are secret-redacted.
pub fn search_conversation(
    source: &Value,
    query: &str,
    limit: usize,
    k1: f64,
    b: f64,
) -> Result<Vec<Value>, String> {
    if query.trim().is_empty() || query.chars().count() > 4000 {
        return Err("Conversation search query must contain 1..4000 characters".into());
    }
    if !(1..=100).contains(&limit) {
        return Err("Conversation search limit must be 1..100".into());
    }
    if !k1.is_finite()
        || !(0.0..=3.0).contains(&k1)
        || k1 == 0.0
        || !b.is_finite()
        || !(0.0..=1.0).contains(&b)
    {
        return Err("Invalid BM25 parameters".into());
    }
    let query_terms = tokens(query);
    if query_terms.is_empty() {
        return Ok(Vec::new());
    }
    let mut documents = Vec::new();
    for (source_kind, index, event) in rows(source)? {
        let Some(object) = event.as_object() else {
            continue;
        };
        let kind = object
            .get("kind")
            .or_else(|| object.get("type"))
            .and_then(Value::as_str)
            .unwrap_or(source_kind)
            .to_string();
        let payload = crate::guardrails::redact_value(
            object
                .get("value")
                .or_else(|| object.get("payload"))
                .unwrap_or(event),
        );
        let mut fields = vec![kind.clone()];
        flatten(&payload, &mut fields);
        if source_kind == "message" {
            if let Some(content) = object.get("content") {
                flatten(&crate::guardrails::redact_value(content), &mut fields);
            }
            if let Some(role) = object.get("role") {
                flatten(role, &mut fields);
            }
        }
        let text = fields.join(" ");
        let terms = tokens(&text);
        if terms.is_empty() {
            continue;
        }
        let mut frequencies = BTreeMap::new();
        for term in &terms {
            *frequencies.entry(term.clone()).or_insert(0) += 1;
        }
        documents.push(Document {
            source: source_kind,
            index,
            event: event.clone(),
            kind,
            text,
            terms,
            frequencies,
        });
    }
    if documents.is_empty() {
        return Ok(Vec::new());
    }
    let average_length = documents
        .iter()
        .map(|doc| doc.terms.len() as f64)
        .sum::<f64>()
        / documents.len() as f64;
    let mut document_frequency = BTreeMap::new();
    for document in &documents {
        for term in document.terms.iter().cloned().collect::<BTreeSet<_>>() {
            *document_frequency.entry(term).or_insert(0usize) += 1;
        }
    }
    let document_count = documents.len();
    let mut hits = Vec::new();
    for document in documents {
        let mut score = 0.0;
        for term in &query_terms {
            let frequency = *document.frequencies.get(term).unwrap_or(&0) as f64;
            if frequency == 0.0 {
                continue;
            }
            let df = *document_frequency.get(term).unwrap_or(&0) as f64;
            let idf = (1.0 + (document_count as f64 - df + 0.5) / (df + 0.5)).ln();
            score += idf * frequency * (k1 + 1.0)
                / (frequency + k1 * (1.0 - b + b * document.terms.len() as f64 / average_length));
        }
        if score <= 0.0 {
            continue;
        }
        let event = &document.event;
        let value_call_id = event.get("value").and_then(|value| value.get("callId"));
        let payload_call_id = event
            .get("payload")
            .and_then(|payload| payload.get("callId"));
        let id = event
            .get("id")
            .or(value_call_id)
            .or(payload_call_id)
            .cloned()
            .unwrap_or(Value::Null);
        hits.push((score, document.index, document.source, json!({
            "source": document.source, "index": document.index, "id": id,
            "kind": document.kind, "score": score, "preview": preview(&document.text, &query_terms, 240)
        })));
    }
    hits.sort_by(|left, right| {
        right
            .0
            .total_cmp(&left.0)
            .then(left.1.cmp(&right.1))
            .then(left.2.cmp(right.2))
    });
    Ok(hits.into_iter().take(limit).map(|hit| hit.3).collect())
}
