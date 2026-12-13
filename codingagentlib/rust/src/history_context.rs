//! Bounded model-facing history views that leave append-only session receipts intact.
use serde_json::{json, Value};

fn serialized_chars(value: &Value) -> Result<usize, String> {
    serde_json::to_string(value)
        .map(|text| text.chars().count())
        .map_err(|error| format!("Could not serialize model history: {error}"))
}

fn is_read_tool(request: &Value, name: &str) -> bool {
    request["tools"].as_array().is_some_and(|tools| {
        tools
            .iter()
            .any(|tool| tool.as_str() == Some(name) || tool["name"].as_str() == Some(name))
    })
}

/// Apply an opt-in soft character budget to `request.events`. The source session
/// is not mutated. Omitted events remain available in the host's session store;
/// the view carries original event indexes so retrieval never confuses offsets.
pub fn apply_budget(request: &mut Value, budget: usize) -> Result<Value, String> {
    if !(8_000..=500_000).contains(&budget) {
        return Err("Model-history budget must be 8000..500000 characters".into());
    }
    let original = request["events"]
        .as_array()
        .ok_or("Model request events must be an array")?
        .clone();
    let original_chars = serialized_chars(&json!(original))?;
    let can_read_history = is_read_tool(request, "read_history");
    let mut metadata = json!({
        "format":"codingagentlib/history-view/v1",
        "mode":"full",
        "originalEvents":original.len(),
        "originalCharacters":original_chars,
        "budget":budget,
        "retainedEvents":original.len(),
        "retainedCharacters":original_chars,
        "overBudget":original_chars > budget
    });
    if original_chars <= budget {
        request["historyView"] = metadata.clone();
        return Ok(metadata);
    }
    if !can_read_history {
        metadata["mode"] = json!("retrieval-unavailable");
        request["historyView"] = metadata.clone();
        return Ok(metadata);
    }

    let mut pinned = std::collections::BTreeSet::new();
    for (index, event) in original.iter().enumerate() {
        if event["kind"] == "user"
            && matches!(
                event["value"]["status"].as_str(),
                Some("follow_up" | "reference_files")
            )
        {
            pinned.insert(index);
        }
    }
    if !original.is_empty() {
        pinned.insert(original.len() - 1);
    }
    let pin_last = |predicate: &dyn Fn(&Value) -> bool,
                    pinned: &mut std::collections::BTreeSet<usize>| {
        if let Some(index) = original.iter().rposition(predicate) {
            pinned.insert(index);
        }
    };
    pin_last(&|event| event["kind"] == "user", &mut pinned);
    pin_last(
        &|event| event["kind"] == "assistant" && event["value"]["tasks"].is_array(),
        &mut pinned,
    );
    let last_assistant = original
        .iter()
        .rposition(|event| event["kind"] == "assistant");
    if let Some(index) = original
        .iter()
        .enumerate()
        .rev()
        .find_map(|(index, event)| {
            (Some(index) > last_assistant
                && matches!(event["kind"].as_str(), Some("repair" | "protocol_error")))
            .then_some(index)
        })
    {
        pinned.insert(index);
    }
    pin_last(
        &|event| {
            event["kind"] == "observation"
                && matches!(
                    event["value"]["tool"].as_str(),
                    Some("read_history" | "read_tool_output")
                )
        },
        &mut pinned,
    );

    let mut selected = pinned.clone();
    let mut used = 2usize;
    for index in &selected {
        used = used.saturating_add(serialized_chars(&original[*index])?.saturating_add(1));
    }
    let start = original.len().saturating_sub(24);
    for index in (start..original.len()).rev() {
        if selected.contains(&index) {
            continue;
        }
        let size = serialized_chars(&original[index])?.saturating_add(1);
        if used.saturating_add(size) <= budget {
            selected.insert(index);
            used = used.saturating_add(size);
        }
    }

    let indexes: Vec<usize> = selected.iter().copied().collect();
    let events: Vec<Value> = indexes
        .iter()
        .map(|index| original[*index].clone())
        .collect();
    let retained_chars = serialized_chars(&json!(events))?;
    let mut omitted_ranges: Vec<Value> = Vec::new();
    for index in 0..original.len() {
        if selected.contains(&index) {
            continue;
        }
        if let Some(last) = omitted_ranges.last_mut() {
            let offset = last["offset"].as_u64().unwrap_or(0) as usize;
            let count = last["count"].as_u64().unwrap_or(0) as usize;
            if offset.saturating_add(count) == index {
                last["count"] = json!(count + 1);
                continue;
            }
        }
        omitted_ranges.push(json!({"offset":index,"count":1}));
    }
    metadata["mode"] = json!("compacted");
    metadata["retainedEvents"] = json!(events.len());
    metadata["retainedCharacters"] = json!(retained_chars);
    metadata["overBudget"] = json!(retained_chars > budget);
    metadata["retainedEventIndexes"] = json!(indexes);
    metadata["pinnedEventIndexes"] = json!(pinned.into_iter().collect::<Vec<_>>());
    metadata["omittedRanges"] = json!(omitted_ranges);
    metadata["note"] = json!("events is a selected view, not the complete audit. Indexes refer to append-only session event offsets. Use read_history with offset/limit to retrieve omitted events and read_tool_output with the result callId and page offsets to retrieve large successful results. References and statuses are not execution proof. Explicit reference-file snapshots and follow-up instructions, the latest user event, accepted task list, unresolved repair and latest history read are preserved whole, even above this soft budget. Reread current source before editing; native permissions, IDs and completion checks remain authoritative.");
    request["events"] = json!(events);
    request["historyView"] = metadata.clone();
    Ok(metadata)
}
