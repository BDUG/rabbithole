"use strict";
const crypto = require("node:crypto");
const Guardrails = require("./guardrails.cjs");
const copy = (value) => JSON.parse(JSON.stringify(value));
const TOOL_OUTPUT_PREVIEW_BYTES = 12000;
function canonicalJSON(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJSON(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function projectLargeToolOutputs(events, tools) {
  const canRead = (tools || []).some((tool) => (typeof tool === "string" ? tool : tool?.name) === "read_tool_output");
  if (!canRead) return {events, projections: []};
  const projections = [];
  const projected = events.map((event) => {
    const value = event?.value;
    if (event?.kind !== "observation" || value?.ok !== true || typeof value.id !== "string" || !Object.hasOwn(value, "result")) return event;
    const safeResult = Guardrails.redactValue(value.result);
    const serialized = canonicalJSON(safeResult);
    if (typeof serialized !== "string") return event;
    const bytes = Buffer.from(serialized, "utf8");
    const byteLength = Number.isSafeInteger(value.resultBytes) ? value.resultBytes : bytes.length;
    if (byteLength <= TOOL_OUTPUT_PREVIEW_BYTES) return event;
    let end = Math.min(TOOL_OUTPUT_PREVIEW_BYTES, Math.max(0, bytes.length - 1));
    const decoder = new TextDecoder("utf-8", {fatal: true});
    while (end > 0) {
      try { decoder.decode(bytes.subarray(0, end)); break; } catch { end--; }
    }
    const sha256 = typeof value.resultSha256 === "string" ? value.resultSha256 : crypto.createHash("sha256").update(bytes).digest("hex");
    if (projections.length < 24) projections.push({callId:value.id,tool:value.tool||null,bytes:byteLength,sha256});
    const preview = typeof value.resultPreview === "string" ? value.resultPreview : decoder.decode(bytes.subarray(0,end));
    return {...event,value:{...value,result:{format:"codingagentlib/tool-output-ref/v1",preview,bytes:byteLength,sha256,truncated:true,reference:{callId:value.id}}}};
  });
  return {events:projected,projections,count:projected.reduce((count,event,index)=>count+(event!==events[index]?1:0),0)};
}
function prepare(request, { enabled = true, budget = 80000 } = {}) {
  if (
    typeof enabled !== "boolean" ||
    !Number.isInteger(budget) ||
    budget < 8000 ||
    budget > 500000
  )
    throw Error("Invalid model-history budget");
  const original = request.events || [],
    canRead = (request.tools || []).some(
      (t) => t.name === "read_history" || t === "read_history",
    );
  const outputView = enabled ? projectLargeToolOutputs(original, request.tools) : {events:original,projections:[],count:0};
  const modelEvents = outputView.events.map(event => event?.kind === 'host' && event.value?.status === 'code_mode_audit'
    ? { index: event.index, kind: 'host', value: { status: 'code_mode_audit_summary', step: event.value.step, eventKind: event.value.kind, text: 'Code Mode audit receipt is retained in the session. Use read_history with its event index to inspect it explicitly.' } }
    : event);
  // Account one record at a time: never allocate the full archived-history string.
  // Reuse only recent encodings, bounded by the selection window, within this call.
  const encoded = new Map(), sizes = new Map();
  let cachedCharacters=0;
  let characters = 2 + Math.max(0, modelEvents.length - 1), originalCharacters = 2 + Math.max(0, original.length - 1);
  for (let index=0;index<original.length;index++) {
    const originalText=JSON.stringify(original[index]) ?? 'null';
    const text=JSON.stringify(modelEvents[index]) ?? 'null';
    originalCharacters+=originalText.length;
    characters+=text.length;
    if(enabled&&canRead&&index>=original.length-24){
      sizes.set(index,text.length);
      if(cachedCharacters+text.length<=budget){encoded.set(index,text);cachedCharacters+=text.length;}
    }
  }
  const base = {
    format: "codingagentlib/history-view/v1",
    originalEvents: original.length,
    originalCharacters,
    modelCharacters: characters,
    budget,
    toolOutputProjections: outputView.projections,
    toolOutputProjectionCount: outputView.count,
  };
  if (!enabled || characters <= budget || !canRead)
    return {
      request: copy({...request,events:modelEvents}),
      metadata: {
        ...base,
        mode: !enabled ? "off" : !canRead ? "retrieval-unavailable" : "full",
        retainedEvents: original.length,
        retainedCharacters: characters,
        overBudget: characters > budget,
      },
    };
  // Avoid parsing/copying records that will be omitted from the model view.
  // This cache is per request: mutable audit records are never reused across turns.
  const source = copy({ ...request, events: [] });
  const eventJSON = (index) => {
    if (!encoded.has(index))
      encoded.set(index, JSON.stringify(modelEvents[index]));
    return encoded.get(index);
  };
  const pinned = new Set();
  original.forEach((e, i) => {
    if (
      e.kind === "user" &&
      ["follow_up", "reference_files"].includes(e.value?.status)
    )
      pinned.add(i);
  });
  function last(predicate) {
    for (let i = original.length - 1; i >= 0; i--)
      if (predicate(original[i], i)) {
        pinned.add(i);
        break;
      }
  }
  if (original.length) pinned.add(original.length - 1);
  last((e) => e.kind === "user");
  last((e) => e.kind === "assistant" && Array.isArray(e.value?.tasks));
  const lastAccepted = original.findLastIndex((e) => e.kind === "assistant");
  last(
    (e, i) => i > lastAccepted && ["protocol_error", "repair"].includes(e.kind),
  );
  last((e) => e.kind === "observation" && ["read_history", "read_project_memory", "read_tool_output"].includes(e.value?.tool));
  const selected = new Set(pinned);
  let used = 2;
  for (const i of selected) used += eventJSON(i).length + 1;
  for (
    let i = original.length - 1;
    i >= Math.max(0, original.length - 24);
    i--
  ) {
    if (selected.has(i)) continue;
    const size = (sizes.get(i) ?? eventJSON(i).length) + 1;
    if (used + size <= budget) {
      selected.add(i);
      used += size;
    }
  }
  const indexes = [...selected].sort((a, b) => a - b),
    events = JSON.parse("[" + indexes.map(eventJSON).join(",") + "]"),
    omittedRanges = [];
  for (let i = 0; i < original.length; i++) {
    if (selected.has(i)) continue;
    const previous = omittedRanges.at(-1);
    if (previous && previous.offset + previous.count === i) previous.count++;
    else omittedRanges.push({ offset: i, count: 1 });
  }
  const ledger = { lastEdit: null, lastCommand: null, lastFailure: null };
  for (let index = original.length - 1; index >= 0; index--) {
    const event = original[index];
    if (event.kind !== "observation") continue;
    const v = event.value || {},
      r = v.result || {};
    const edit =
      !ledger.lastEdit &&
      v.ok === true &&
      [
        "write_file",
        "replace_text",
        "apply_edits",
        "delete_file",
        "restore_file",
        "write_script",
        "delete_script",
      ].includes(v.tool);
    const command =
      !ledger.lastCommand && ["run_command", "run_script"].includes(v.tool);
    const failure =
      !ledger.lastFailure &&
      (v.ok === false ||
        v.checks?.passed === false ||
        r.timedOut ||
        r.cancelled ||
        (Number.isInteger(r.exitCode) && r.exitCode !== 0));
    if (!edit && !command && !failure) continue;
    const entry = {
      eventIndex: index,
      callId: v.id || null,
      tool: v.tool || null,
      read: { tool: "read_history", args: { offset: index, limit: 1 } },
    };
    if (edit)
      ledger.lastEdit = {
        ...entry,
        path: typeof r.path === "string" ? r.path : null,
      };
    if (command)
      ledger.lastCommand = {
        ...entry,
        ok: v.ok === true,
        exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null,
        timedOut: !!r.timedOut,
        cancelled: !!r.cancelled,
      };
    if (failure) ledger.lastFailure = entry;
    if (ledger.lastEdit && ledger.lastCommand && ledger.lastFailure) break;
  }

  const retainedCharacters = JSON.stringify(events).length,
    metadata = {
      ...base,
      mode: "compacted",
      retainedEvents: events.length,
      retainedCharacters,
      overBudget: retainedCharacters > budget,
      retainedEventIndexes: indexes,
      pinnedEventIndexes: [...pinned].sort((a, b) => a - b),
      omittedRanges,
      ledger,
      note: "events is a selected view, not the complete audit. retainedEventIndexes map each events entry to its original append-only session offset. Use read_history with offset/limit to retrieve omitted events and read_tool_output with the result callId and page offsets to retrieve large successful result content. References and statuses are not execution proof. All explicit reference-file snapshots and follow-up instructions, plus the latest user event, accepted task list, unresolved repair and history-read reply are preserved whole, even above the soft character budget. Reread current source before editing. Native permissions, IDs and completion checks remain authoritative.",
    };
  source.events = events;
  source.historyView = metadata;
  return { request: source, metadata };
}
module.exports = { prepare };
