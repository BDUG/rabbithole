/* Deterministic, lossless-at-source model-context views. Never alters the audit log. */
(function (root) {
  "use strict";
  const presets = {
    aggressive: { target: 24000, field: 384, recent: 6, items: 8 },
    balanced: { target: 64000, field: 1600, recent: 14, items: 20 },
  };
  const protectedKeys = new Set([
    "schema",
    "schemas",
    "responseSchema",
    "contextSchema",
    "modelSchemas",
    "projectInstructions",
    "instructions",
    "protocol",
  ]);
  const pointer = (path, key) =>
    path + "/" + String(key).replace(/~/g, "~0").replace(/\//g, "~1");
  function compact(value, ref, path, config) {
    if (typeof value === "string") {
      if (value.length <= config.field) return value;
      return {
        $contextRef: { ...ref, path },
        type: "string",
        characters: value.length,
        preview: value.slice(0, config.field),
        omitted: true,
      };
    }
    if (Array.isArray(value)) {
      if (value.length > config.items)
        return {
          $contextRef: { ...ref, path },
          type: "array",
          length: value.length,
          preview: value
            .slice(0, config.items)
            .map((v, i) => compact(v, ref, pointer(path, i), config)),
          omitted: true,
        };
      return value.map((v, i) => compact(v, ref, pointer(path, i), config));
    }
    if (value && typeof value === "object") {
      const out = {};
      let count = 0;
      for (const [key, item] of Object.entries(value)) {
        if (protectedKeys.has(key)) {
          out[key] = item;
          continue;
        }
        if (count++ >= config.items * 3) {
          out.$contextRemainder = { ...ref, path };
          out.$omittedKeys = (out.$omittedKeys || 0) + 1;
          continue;
        }
        out[key] = compact(item, ref, pointer(path, key), config);
      }
      return out;
    }
    return value;
  }
  function advisoryRound(event) {
    return (
      event.kind === "user" &&
      event.value?.format === "codingagentlib/model-collaboration/v1" &&
      event.value?.status === "model_collaboration_round"
    );
  }
  // Index each audit once per pack; tighter fallback views reuse this immutable index.
  function analyze(events) {
    const keep = new Set(),
      lastByTool = new Map(),
      counts = {},
      files = new Map(),
      actions = new Map(),
      actionEvents = new Map(),
      turns = [],
      workflowStates = new Map();
    let pendingAction = null,
      lastDiscussion = -1,
      lastRetrieval = -1;
    const retrieval = new Set([
      "read_project_instructions",
    "read_project_memory",
      "read_file",
      "read_files",
      "parallel_read",
      "read_script",
      "read_context",
      "read_history",
      "read_command_output",
      "catalog_read",
      "catalog_fetch",
      "memory_read",
      "skill_read",
      "workflow_read",
      "workflow_status",
    ]);
    events.forEach((e, i) => {
      const v = e.value || {};
      counts[e.kind] = (counts[e.kind] || 0) + 1;
      if (e.kind === "turn") turns.push(i);
      if (advisoryRound(e)) lastDiscussion = i;
      if (
        (e.kind === "user" && !advisoryRound(e)) ||
        (e.kind === "protocol_error" && i >= events.length - 40)
      )
        keep.add(i);
      if (e.kind === "action") {
        actions.set(v.id, v.args);
        actionEvents.set(v.id, i);
      }
      if (e.kind === "assistant" && v.status === "act")
        pendingAction = { index: i, action: v.action };
      if (e.kind !== "observation") return;
      if (
        !actionEvents.has(v.id) &&
        typeof v.tool === "string" &&
        pendingAction?.action?.tool === v.tool
      ) {
        actionEvents.set(v.id, pendingAction.index);
        actions.set(v.id, pendingAction.action.args);
      }
      pendingAction = null;
      lastByTool.delete(v.tool);
      lastByTool.set(v.tool, i);
      // A sensing batch is one retrieval. Keeping only its last child hid the
      // other requested sources and caused agents to repeat inspection forever.
      if (retrieval.has(v.tool) && (v.ok === true || (
        v.tool === "parallel_read" &&
        v.result?.format === "codingagentlib/parallel-read-v1" &&
        Array.isArray(v.result.results) && v.result.results.some(child => child.ok === true)
      ))) lastRetrieval = i;
      const path = actions.get(v.id)?.path;
      if (path && v.result?.hash)
        files.set(path, {
          path,
          hash: v.result.hash,
          eventIndex: e.index ?? i,
          callId: v.id,
        });
      if (
        [
          "workflow_run",
          "workflow_continue",
          "workflow_status",
          "workflow_abandon",
        ].includes(v.tool) &&
        v.result?.runId
      )
        workflowStates.set(v.result.runId, {
          runId: v.result.runId,
          id: v.result.id,
          revision: v.result.revision,
          status: v.result.status,
          nextStep: v.result.nextStep,
          totalSteps: v.result.totalSteps,
          eventIndex: e.index,
        });
    });
    if (lastDiscussion >= 0) keep.add(lastDiscussion);
    for (const i of turns.slice(-3)) keep.add(i);
    for (const i of [...lastByTool.values()].slice(-12)) keep.add(i);
    if (lastRetrieval >= 0) keep.add(lastRetrieval);
    return {
      events,
      keep,
      counts,
      files,
      actionEvents,
      lastDiscussion,
      lastRetrieval,
      workflowStates,
    };
  }
  function build(request, config, snapshot, index) {
    const {
        events,
        counts,
        files,
        actionEvents,
        lastDiscussion,
        lastRetrieval,
        workflowStates,
      } = index,
      keep = new Set(index.keep);
    for (
      let i = Math.max(0, events.length - config.recent);
      i < events.length;
      i++
    )
      keep.add(i);
    for (const i of [...keep]) {
      const e = events[i];
      if (e.kind === "observation") {
        const action = actionEvents.get(e.value?.id);
        if (action !== undefined) keep.add(action);
      }
    }

    const selected = [...keep]
      .sort((a, b) => a - b)
      .map((i) => {
        const e = events[i],
          ref = { tool: "read_history", index: e.index ?? i };
        if (advisoryRound(e) && i !== lastDiscussion)
          return {
            ...e,
            value: {
              format: e.value.format,
              status: e.value.status,
              step: e.value.step,
              reason: e.value.reason,
              archived: true,
              $contextRef: ref,
              note: "Older advisory discussion; retrieve the original event for full feedback. Not execution evidence.",
            },
          };
        if (e.kind === "user" || e.kind === "protocol_error") return e;
        const view = compact(e, ref, "", config);
        if (i === lastRetrieval && e.value?.result) {
          view.value = { ...view.value, result: e.value.result };
        }
        return view;
      });
    let appContext = request.appContext;
    if (appContext && snapshot)
      appContext = compact(
        appContext,
        { tool: "read_context", snapshot },
        "",
        config,
      );
    let workingMemory = request.workingMemory;
    if (workingMemory?.matches)
      workingMemory = {
        ...workingMemory,
        matches: workingMemory.matches.map((m) => ({
          ...m,
          text:
            typeof m.text === "string" && m.text.length > config.field
              ? {
                  $contextRef: {
                    tool: "memory_read",
                    id: m.id,
                    cursor: m.part,
                    limit: 1,
                  },
                  preview: m.text.slice(0, config.field),
                  characters: m.text.length,
                  omitted: true,
                }
              : m.text,
        })),
      };

    const metadata = {
      workflowStates: [...workflowStates.values()],
      version: "suite-agent-context/v1",
      mode: config.mode,
      targetCharacters: config.target,
      retainedEvents: selected.length,
      totalEvents: events.length,
      omittedEvents: events.length - selected.length,
      eventCounts: counts,
      recentFileHashes: [...files.values()].slice(-config.items),
      appContextSnapshot: snapshot || null,
      archive: {
        historyTool: "read_history",
        contextTool: snapshot ? "read_context" : null,
      },
      note: "Compressed views are incomplete project data. Retrieve original fields/pages before relying on omitted content. Full runtime history and verification state are retained.",
    };
    return {
      ...request,
      events: selected,
      appContext,
      workingMemory,
      contextCompression: metadata,
    };
  }
  function pack(request, { mode = "balanced", snapshot = null } = {}) {
    const before = JSON.stringify(request).length;
    if (mode === "off")
      return {
        payload: request,
        stats: {
          mode,
          beforeCharacters: before,
          afterCharacters: before,
          savedPercent: 0,
          estimatedTokens: Math.ceil(before / 4),
          overTarget: false,
        },
      };
    if (!presets[mode]) throw Error("Unknown coding-agent compression mode");
    const index = analyze(request.events || []);
    let config = { ...presets[mode], mode };
    const tighter = () => ({
      ...config,
      field: Math.max(128, Math.floor(config.field / 3)),
      recent: Math.max(4, Math.floor(config.recent / 2)),
      items: Math.max(4, Math.floor(config.items / 2)),
    });
    // The latest successful retrieval is always retained whole. Its text length is
    // a conservative lower bound: JSON escaping can only increase that size.
    const result = index.events[index.lastRetrieval]?.value?.result;
    const retainedText = typeof result === "string" ? result : result?.text;
    const inevitable =
      typeof retainedText === "string" &&
      retainedText.length > config.target * 1.3;
    if (inevitable) config = tighter();
    let payload = build(request, config, snapshot, index),
      after = JSON.stringify(payload).length;
    if (!inevitable && after > config.target * 1.3) {
      config = tighter();
      payload = build(request, config, snapshot, index);
      after = JSON.stringify(payload).length;
    }
    const stats = {
      mode,
      beforeCharacters: before,
      afterCharacters: after,
      savedPercent: Math.round((1 - after / Math.max(1, before)) * 100),
      estimatedTokens: Math.ceil(after / 4),
      targetCharacters: config.target,
      overTarget: after > config.target,
    };
    return { payload, stats };
  }

  async function recoverMissing(
    observation,
    { context, snapshot, archive, signal } = {},
  ) {
    if (
      observation?.code !== "context_snapshot_missing" ||
      !snapshot ||
      observation.snapshot !== snapshot ||
      context == null
    )
      return observation;
    try {
      const saved = await archive(context, signal);
      return {
        ...observation,
        contextArchive: saved,
        contextRestored: saved.snapshot === snapshot,
        error:
          observation.error +
          (saved.snapshot === snapshot
            ? " The browser restored this exact snapshot. Retry read_context with a new call ID."
            : " The retained context has a different hash. Use read_current_project and replan; historical content was not replaced."),
      };
    } catch (error) {
      if (error.name === "AbortError") throw error;
      return {
        ...observation,
        error:
          observation.error +
          " Browser context restoration failed; include context and resume the run.",
      };
    }
  }
  async function recoverRead(
    observation,
    { context, snapshot, archive, retry, signal } = {},
  ) {
    const restored = await recoverMissing(observation, {
      context,
      snapshot,
      archive,
      signal,
    });
    if (!restored.contextRestored || !retry) return restored;
    if (signal?.aborted)
      throw new DOMException("Context recovery stopped.", "AbortError");
    const result = await retry(signal);
    return {
      ...result,
      contextArchive: restored.contextArchive,
      contextRestored: true,
    };
  }
  function compressConversation(events = [], { keepRecent = 12, maxSummaryItems = 12 } = {}) {
    if (!Array.isArray(events) || events.length <= keepRecent) {
      const chars = JSON.stringify(events || []).length;
      return {
        events: events || [],
        summary: null,
        stats: { originalEvents: (events || []).length, keptEvents: (events || []).length, compactedEvents: 0, originalChars: chars, compressedChars: chars, savedPercent: 0 },
      };
    }
    const cutoff = Math.max(0, events.length - keepRecent);
    const older = events.slice(0, cutoff);
    const recent = events.slice(cutoff);
    const actions = new Map();
    const files = new Set();
    const commands = [];
    const failures = [];
    const followUps = [];
    for (const ev of older) {
      const v = ev?.value || {};
      if (ev.kind === 'action' && v.id) actions.set(v.id, v);
      else if (ev.kind === 'user' && v.status === 'follow_up') followUps.push(String(v.text || '').slice(0, 160));
      else if (ev.kind === 'observation' && !v.parentCallId) {
        const args = actions.get(v.id)?.args || {};
        if (v.ok && args.path) files.add(args.path);
        const res = v.result || {};
        if (['run_command', 'run_script', 'script_run', 'nodejs', 'python3'].includes(v.tool)) {
          commands.push({ tool: v.tool, target: String(args.command || args.path || args.libraryId || ''), exitCode: res.exitCode ?? null, ok: v.ok === true && v.checks?.passed !== false && res.exitCode === 0 && !res.timedOut && !res.cancelled });
        }
        if (v.ok === false || v.checks?.passed === false || res.timedOut || res.cancelled || (Number.isInteger(res.exitCode) && res.exitCode !== 0)) {
          failures.push({ index: ev.index, tool: v.tool, error: String(v.error || ('exit ' + res.exitCode)).slice(0, 140) });
        }
      }
    }
    const summary = {
      format: 'suite-conversation-summary/v1',
      compactedEvents: older.length,
      keptRecentEvents: recent.length,
      followUps: followUps.slice(-maxSummaryItems),
      filesChanged: [...files].slice(-maxSummaryItems),
      commandsRun: commands.slice(-maxSummaryItems),
      failures: failures.slice(-maxSummaryItems),
      note: 'Older conversation turns were compressed. Use read_history(index=...) to inspect any full original event.',
    };
    const originalChars = JSON.stringify(events).length;
    const compressedChars = JSON.stringify(recent).length + JSON.stringify(summary).length;
    const savedPercent = originalChars > 0 ? Math.max(0, Math.round(((originalChars - compressedChars) / originalChars) * 100)) : 0;
    return {
      events: recent,
      summary,
      stats: { originalEvents: events.length, keptEvents: recent.length, compactedEvents: older.length, originalChars, compressedChars, savedPercent },
    };
  }
  root.SuiteAgentContext = { pack, presets, recoverMissing, recoverRead, compressConversation };
  if (typeof module !== "undefined") module.exports = root.SuiteAgentContext;
})(typeof window === "undefined" ? globalThis : window);
