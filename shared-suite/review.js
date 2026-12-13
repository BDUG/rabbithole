(function () {
  "use strict";
  if (window.SuiteReview) return;
  const base = new URL("../../", document.currentScript.src),
    app = SuiteApps.find((a) =>
      location.pathname.startsWith(new URL(a.id + "/", base).pathname),
    ),
    C = SuiteReviewCore;
  let captured = null,
    source = "",
    sourceLabel = "",
    sourceScope = "",
    aiExcluded = false,
    comparison = null,
    states = [],
    removedRows = [],
    removedLimit = 100,
    selected = new Set(),
    announcedSelectionCount = 0,
    limit = 100,
    busy = false,
    filterTimer = 0,
    filterAnnouncementTimer = 0,
    dialogOrigin = null;
  const el = (tag, text) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const css = el("link");
  css.rel = "stylesheet";
  css.href = new URL(
    "rabbithole/shared-suite/review.css?v=review-touch-checkbox-label-cursor-20261213",
    base,
  ).href;
  document.head.append(css);
  const dialog = el("dialog");
  dialog.id = "suite-review";
  dialog.setAttribute("aria-labelledby", "rv-title");
  dialog.innerHTML = `
    <header>
      <div>
        <h2 id="rv-title">Review current work</h2>
        <p id="rv-context"></p>
      </div>
      <button id="rv-close" aria-label="Close work review">×</button>
    </header>
    <p>Advisory checks inspect a snapshot. They do not run commands, apply changes, or certify that work is correct.</p>
    <div class="rv-actions">
      <button id="rv-refresh">Refresh review</button>
      <label>
        Severity
        <select id="rv-severity">
          <option value="">All findings</option>
          <option value="error">Errors</option>
          <option value="warning">Warnings</option>
          <option value="info">Suggestions</option>
        </select>
      </label>
      <label>
        Since previous review
        <select id="rv-change" title="Available after a second review capture in this page." disabled>
          <option value="">All current findings</option>
          <option value="new">Newly reported</option>
          <option value="unchanged">Still reported</option>
        </select>
      </label>
      <label>
        Find
        <input id="rv-query" type="search" aria-describedby="rv-count" placeholder="Finding, location or code">
      </label>
    </div>
    <details id="rv-comparison" hidden aria-label="Changes since previous review">
      <summary id="rv-delta-count" aria-live="polite">Changes since previous review</summary>
      <p id="rv-delta-context"></p>
      <button id="rv-delta-export" disabled>Export captured comparison</button>
      <details id="rv-removed">
        <summary id="rv-removed-summary">No longer reported</summary>
        <p>These are findings from the previous capture. No longer reported does not prove fixed; check that you are comparing the same document and scope.</p>
        <div id="rv-removed-list"></div>
        <button id="rv-removed-more" hidden>Show 100 more</button>
      </details>
    </details>
    <p id="rv-count" aria-live="off"></p>
    <p id="rv-filter-status" class="rv-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <p id="rv-selection-status" class="rv-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="rv-actions">
      <button id="rv-select">Select filtered findings</button>
      <button id="rv-clear">Clear selection</button>
      <button id="rv-tasks" disabled>Add selected as notebook tasks</button>
      <label>
        Export scope
        <select id="rv-export-scope">
          <option value="all">All findings</option>
          <option value="filtered">Filtered findings</option>
          <option value="selected">Selected findings</option>
        </select>
      </label>
      <label>
        Format
        <select id="rv-export-format">
          <option value="json">JSON</option>
          <option value="md">Markdown</option>
        </select>
      </label>
      <button id="rv-export" disabled>Export review</button>
    </div>
    <fieldset class="rv-followup">
      <legend>Follow up on selected findings</legend>
      <label>
        Goal
        <select id="rv-intent">
          <option value="investigate">Investigate</option>
          <option value="improve">Improve</option>
          <option value="verify">Verify</option>
        </select>
      </label>
      <button id="rv-draft" aria-describedby="rv-draft-hint" disabled>Draft in AI chat</button>
      <button id="rv-brief" aria-describedby="rv-draft-hint" disabled>Export AI brief</button>
      <p>Drafts are editable and unsent. Review selected findings and sensitive text before sharing.</p>
      <small id="rv-draft-hint" role="status" aria-live="polite">Select findings to prepare a draft.</small>
    </fieldset>
    <div id="rv-list"></div>
    <button id="rv-more" hidden>Show 100 more</button>
    <p id="rv-limitations"></p>
    <p id="rv-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(dialog);
  const q = (id) => dialog.querySelector("#" + id);
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  function status(text, isError = false) {
    const output = q("rv-status");
    output.classList.toggle("rv-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = text;
  }
  const waitingMessage = "A review action is already running. Wait for it to finish.";
  async function snapshot() {
    if (!app) throw Error("Open an app to review its current work.");
    if (app.id === "shelliX") {
      if (!window.ShelliXDiagnostics)
        throw Error("Wait for shelliX to finish loading.");
      const audit = ShelliXDiagnostics.report();
      return {
        audit: { findings: audit.findings, limitations: audit.limitations },
      };
    }
    const adapter = window.SuiteWorkspaceAdapter || window.SuiteAgentAdapter;
    if (!adapter?.snapshot)
      throw Error("The app document is not ready yet. Try Refresh review.");
    const value = await adapter.snapshot();
    if (!value || typeof value !== "object")
      throw Error("The app did not supply a document snapshot.");
    return JSON.parse(JSON.stringify(value));
  }
  function filtered() {
    return C.search(captured, {
      query: q("rv-query").value.trim(),
      severity: q("rv-severity").value,
      change: q("rv-change").value,
      states,
    });
  }
  function renderComparison() {
    q("rv-comparison").hidden = !comparison;
    q("rv-change").disabled = !comparison;
    if (!comparison) return;
    q("rv-delta-count").textContent =
      comparison.counts.new +
      " newly reported · " +
      comparison.counts.removed +
      " no longer reported · " +
      comparison.counts.unchanged +
      " still reported";
    q("rv-delta-context").textContent =
      comparison.baselineLabel +
      " · " +
      new Date(comparison.baselineAt).toLocaleString() +
      " → " +
      comparison.currentLabel +
      " · " +
      new Date(comparison.currentAt).toLocaleString() +
      ". " +
      comparison.note;
    q("rv-removed-summary").textContent =
      "No longer reported (" + removedRows.length + ")";
    q("rv-removed").hidden = !removedRows.length;
    q("rv-removed-list").replaceChildren();
    for (const f of removedRows.slice(0, removedLimit)) {
      const row = el("article");
      row.append(
        el("strong", f.severity + " · " + f.code),
        el("p", f.message),
        el("small", f.path || "Document"),
      );
      q("rv-removed-list").append(row);
    }
    q("rv-removed-more").hidden = removedRows.length <= removedLimit;
    q("rv-removed-more").disabled = busy || removedRows.length <= removedLimit;
  }
  function render() {
    q("rv-list").setAttribute("aria-busy", "false");
    const rows = filtered();
    q("rv-list").replaceChildren();
    for (const { finding: f, index } of rows.slice(0, limit)) {
      const row = el("article"),
        label = el("label"),
        check = el("input"),
        body = el("div");
      row.dataset.change = states[index] || "";
      check.type = "checkbox";
      check.checked = selected.has(index);
      check.disabled = busy;
      check.setAttribute(
        "aria-label",
        "Select finding " + f.code + " at " + (f.path || "document"),
      );
      check.onchange = () => {
        if (check.checked) selected.add(index);
        else selected.delete(index);
        counts(rows.length, rows);
      };
      if (comparison)
        body.append(
          el(
            "small",
            states[index] === "new" ? "Newly reported" : "Still reported",
          ),
        );
      body.append(
        el("strong", f.severity + " · " + f.code),
        el("p", f.message),
        el("small", f.path || "Document"),
      );
      label.append(check, body);
      row.append(label);
      q("rv-list").append(row);
    }
    if (captured && !rows.length) {
      const hasFilters = Boolean(
        q("rv-query").value.trim() ||
        q("rv-severity").value ||
        q("rv-change").value,
      );
      q("rv-list").append(
        el(
          "p",
          hasFilters
            ? "No findings match these filters."
            : "No findings were reported. A clean report does not establish correctness.",
        ),
      );
      if (hasFilters) {
        const clearFilters = el("button", "Clear review filters");
        clearFilters.type = "button";
        clearFilters.onclick = () => {
          q("rv-query").value = "";
          q("rv-severity").value = "";
          q("rv-change").value = "";
          applyFilters(true);
          q("rv-query").focus();
        };
        q("rv-list").append(clearFilters);
      }
    }
    q("rv-more").hidden = rows.length <= limit;
    q("rv-more").disabled = busy;
    q("rv-select").disabled = busy || !rows.length;
    q("rv-delta-export").disabled = busy || !comparison;
    q("rv-export").disabled = busy || !captured;
    q("rv-limitations").textContent = captured?.limitations || "";
    counts(rows.length, rows);
  }
  function announceReviewResults() {
    const query = q("rv-query").value.trim();
    q("rv-filter-status").textContent =
      `${query ? `Search for “${query}”: ` : "Review filters updated. "}` +
      q("rv-count").textContent + ".";
  }
  function applyFilters(announce = false) {
    clearTimeout(filterTimer);
    filterTimer = 0;
    limit = 100;
    render();
    if (announce) {
      clearTimeout(filterAnnouncementTimer);
      filterAnnouncementTimer = 0;
      announceReviewResults();
    }
  }
  function scheduleSearch() {
    clearTimeout(filterTimer);
    clearTimeout(filterAnnouncementTimer);
    q("rv-list").setAttribute("aria-busy", "true");
    filterTimer = setTimeout(() => {
      filterTimer = 0;
      applyFilters();
    }, 120);
    filterAnnouncementTimer = setTimeout(() => {
      filterAnnouncementTimer = 0;
      announceReviewResults();
    }, 550);
  }
  function flushFilters() {
    if (filterTimer) applyFilters();
    clearTimeout(filterAnnouncementTimer);
    filterAnnouncementTimer = 0;
  }
  function pluralCount(value, singular) {
    return value.toLocaleString() + " " + singular + (value === 1 ? "" : "s");
  }
  function counts(matching, filteredRows = filtered()) {
    const selectedMatching = filteredRows.reduce(
      (count, row) => count + Number(selected.has(row.index)),
      0,
    );
    const selectedHiddenByFilters = selected.size - selectedMatching;
    const selectedBeyondPage = filteredRows
      .slice(limit)
      .reduce((count, row) => count + Number(selected.has(row.index)), 0);
    const countText = captured
      ? pluralCount(captured.counts.error, "error") +
        " · " +
        pluralCount(captured.counts.warning, "warning") +
        " · " +
        pluralCount(captured.counts.info, "suggestion") +
        " · " +
        pluralCount(matching, "matching finding") +
        " · " +
        pluralCount(Math.min(limit, matching), "displayed finding") +
        " · " +
        pluralCount(selected.size, "selected finding") +
        (selectedHiddenByFilters
          ? " (" +
            pluralCount(selectedHiddenByFilters, "selected finding") +
            " hidden by filters)"
          : "") +
        (selectedBeyondPage
          ? " (" +
            pluralCount(selectedBeyondPage, "selected finding") +
            " beyond the displayed page)"
          : "")
      : "Refresh the current snapshot to start.";
    if (q("rv-count").textContent !== countText)
      q("rv-count").textContent = countText;
    if (announcedSelectionCount !== selected.size) {
      announcedSelectionCount = selected.size;
      q("rv-selection-status").textContent =
        pluralCount(selected.size, "finding") +
        " selected." +
        (selectedHiddenByFilters
          ? " " +
            pluralCount(selectedHiddenByFilters, "selected finding") +
            " hidden by filters."
          : "") +
        (selectedBeyondPage
          ? " " +
            pluralCount(selectedBeyondPage, "selected finding") +
            " beyond the displayed page."
          : "");
    }
    q("rv-tasks").disabled = busy || !selected.size;
    const composerSelector =
      app?.id === "codeiX"
        ? "#ag-goal"
        : app?.id === "shelliX"
          ? "#prompt"
          : "#sai-prompt";
    const composer = document.querySelector(composerSelector);
    const composerAvailable = Boolean(
      composer && !composer.disabled && !composer.readOnly,
    );
    q("rv-draft").disabled =
      busy || !selected.size || aiExcluded || !composerAvailable;
    q("rv-draft-hint").textContent = busy
      ? "Wait for the current review action to finish."
      : !selected.size
        ? "Select findings to prepare a draft."
        : aiExcluded
          ? "AI briefs are unavailable while this project has AI-excluded files; export the review report for local inspection."
          : !composerAvailable
            ? "Open this app’s AI chat to make drafting available."
            : "The draft is added to chat for review; it is not sent automatically.";
    q("rv-brief").disabled = busy || !selected.size || aiExcluded;
    q("rv-clear").disabled = busy || !selected.size;
    q("rv-export").disabled =
      busy ||
      !captured ||
      (q("rv-export-scope").value === "selected" && !selected.size);
  }
  async function run(fn) {
    if (busy) {
      status(waitingMessage);
      return;
    }
    const origin = dialog.contains(document.activeElement)
      ? document.activeElement
      : null;
    busy = true;
    dialog.setAttribute("aria-busy", "true");
    q("rv-list").inert = true;
    q("rv-more").disabled = true;
    q("rv-select").disabled = true;
    q("rv-clear").disabled = true;
    q("rv-removed-more").disabled = true;
    status("Working…");
    q("rv-close").disabled = true;
    q("rv-refresh").disabled = true;
    q("rv-tasks").disabled = true;
    q("rv-export").disabled = true;
    q("rv-delta-export").disabled = true;
    q("rv-draft").disabled = q("rv-brief").disabled = true;
    try {
      await fn();
    } catch (error) {
      status(error?.message || String(error), true);
    } finally {
      busy = false;
      clearTimeout(filterTimer);
      filterTimer = 0;
      dialog.removeAttribute("aria-busy");
      q("rv-list").inert = false;
      q("rv-removed-more").disabled = removedRows.length <= removedLimit;
      q("rv-close").disabled = false;
      q("rv-refresh").disabled = false;
      render();
      if (["Working…", waitingMessage].includes(q("rv-status").textContent)) {
        status("Action complete.");
      }
      if (
        origin?.isConnected &&
        !origin.disabled &&
        document.activeElement === document.body
      )
        origin.focus({ preventScroll: true });
    }
  }
  async function refresh() {
    const d = await snapshot(),
      result = C.report(app.id, d),
      label =
        String(
          d.name || d.project?.name || d.metamodel?.name || app.name,
        ).trim() || app.name,
      scope = JSON.stringify([
        label,
        d.id ?? d.project?.id ?? d.metamodel?.id ?? null,
      ]),
      scopeChanged = !!sourceScope && sourceScope !== scope,
      delta = C.reviewDelta(
        captured,
        result,
        scopeChanged ? [] : [...selected],
        sourceLabel || app.name,
      );
    comparison = delta.comparison
      ? { ...delta.comparison, currentLabel: label }
      : null;
    states = comparison
      ? comparison.items.slice(0, result.findings.length).map((f) => f.status)
      : [];
    removedRows = comparison
      ? comparison.items.filter((f) => f.status === "removed")
      : [];
    removedLimit = 100;
    captured = result;
    source = JSON.stringify(d);
    aiExcluded = app.id === "codeiX" && (d.aiExcluded || []).length > 0;
    sourceLabel = label;
    sourceScope = scope;
    selected = new Set(delta.selection);
    limit = 100;
    renderComparison();
    q("rv-context").textContent =
      app.name + " · snapshot " + new Date(result.createdAt).toLocaleString();
    render();
    status(
      "Review refreshed. " +
        (scopeChanged
          ? "Document label or identity changed; previous selections were cleared. "
          : "") +
        "The app document is unchanged.",
    );
  }
  q("rv-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    clearTimeout(filterTimer);
    clearTimeout(filterAnnouncementTimer);
    filterTimer = 0;
    filterAnnouncementTimer = 0;
    q("rv-list").setAttribute("aria-busy", "false");
    const origin = dialogOrigin;
    dialogOrigin = null;
    const originIsAvailable =
      origin?.isConnected &&
      !origin.matches(":disabled") &&
      origin.getClientRects().length > 0 &&
      !origin.closest("[inert]");
    const target = originIsAvailable
      ? origin
      : document.getElementById("suite-review-open");
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (
      target?.isConnected &&
      !target.matches(":disabled") &&
      target.getClientRects().length > 0 &&
      (!topDialog || topDialog.contains(target))
    ) {
      target.focus({ preventScroll: true });
    }
  });
  q("rv-refresh").onclick = () => run(refresh);
  q("rv-query").addEventListener("input", scheduleSearch);
  for (const id of ["rv-severity", "rv-change"])
    q(id).addEventListener("change", () => applyFilters(true));
  q("rv-removed-more").onclick = () => {
    removedLimit += 100;
    renderComparison();
    if (q("rv-removed-more").hidden)
      q("rv-delta-export").focus();
  };
  async function exportFile(filename, contents, type, label) {
    const url = URL.createObjectURL(new Blob([contents], { type }));
    const anchor = el("a");
    anchor.href = url;
    anchor.download = filename;
    try {
      const destination = window.SuiteDiskUI?.getDestination?.() || "computer";
      const prepared = window.SuiteDiskUI
        ? await window.SuiteDiskUI.download(anchor)
        : (anchor.click(), true);
      if (prepared === false)
        throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
      return destination === "disk"
        ? label + " prepared for saving to Virtual disk."
        : label + " download started.";
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }
  q("rv-delta-export").onclick = () => {
    if (!comparison || busy) return;
    run(async () => {
      const message = await exportFile(
        app.id + ".captured-review-comparison.json",
        JSON.stringify(comparison, null, 2),
        "application/json",
        "Review comparison",
      );
      status(message + " Refresh review to capture newer content.");
    });
  };
  q("rv-more").onclick = () => {
    flushFilters();
    if (q("rv-more").hidden) {
      announceReviewResults();
      if (q("rv-select").disabled) q("rv-query").focus();
      else q("rv-select").focus({ preventScroll: true });
      return;
    }
    limit += 100;
    render();
    announceReviewResults();
    if (q("rv-more").hidden) q("rv-select").focus();
  };
  q("rv-select").onclick = () => {
    for (const row of filtered()) selected.add(row.index);
    render();
  };
  q("rv-clear").onclick = () => {
    selected.clear();
    render();
    if (q("rv-select").disabled) q("rv-query").focus();
    else q("rv-select").focus({ preventScroll: true });
  };
  q("rv-tasks").onclick = () =>
    run(async () => {
      if (!captured || !selected.size) throw Error("Select findings first.");
      const current = await snapshot();
      if (JSON.stringify(current) !== source)
        throw Error(
          "The app content changed after this review. Refresh review and select current findings.",
        );
      const key = "suite-notebook-v1:" + app.id,
        raw = localStorage.getItem(key),
        existing = raw === null ? null : JSON.parse(raw),
        title =
          current.name ||
          current.project?.name ||
          current.metamodel?.name ||
          app.name,
        result = C.toNotebook(
          existing,
          app.id,
          title,
          captured.findings.filter((f, i) => selected.has(i)),
        );
      if (localStorage.getItem(key) !== raw)
        throw Error(
          "The saved notebook changed. Retry after checking its current tasks.",
        );
      localStorage.setItem(key, JSON.stringify(result.doc));
      status(
        result.added +
          " review tasks added to " +
          app.name +
          " notes. Existing tasks and unsaved notebook drafts were not overwritten.",
      );
    });
  async function currentBrief() {
    if (!captured || !selected.size) throw Error("Select findings first.");
    const current = await snapshot();
    if (JSON.stringify(current) !== source)
      throw Error(
        "The app content changed after this review. Refresh review and select current findings.",
      );
    if (app.id === "codeiX" && current.aiExcluded?.length)
      throw Error(
        "Review AI-excluded files before preparing an AI review brief. Local review exports remain available.",
      );
    return C.brief(captured, [...selected], q("rv-intent").value);
  }
  q("rv-draft").onclick = () =>
    run(async () => {
      const brief = await currentBrief();
      const input = document.querySelector(
        app.id === "codeiX"
          ? "#ag-goal"
          : app.id === "shelliX"
            ? "#prompt"
            : "#sai-prompt",
      );
      if (!input || input.disabled || input.readOnly)
        throw Error(
          "Finish the active operation and open the AI composer before drafting.",
        );
      const combined = input.value + (input.value.trim() ? "\n\n" : "") + brief;
      if (combined.length > (input.maxLength > 0 ? input.maxLength : 100000))
        throw Error(
          "The AI draft is too long. Select fewer findings or shorten the existing draft.",
        );
      if (
        app.id === "shelliX" &&
        document.querySelector("#agent-input")?.hidden
      ) {
        window.ShelliXTerminal?.mode("agent", false);
        if (document.querySelector("#agent-input")?.hidden)
          throw Error(
            "Finish the active shell operation before opening the agent composer.",
          );
      }
      if (
        app.id === "codeiX" &&
        document.body.classList.contains("agent-hidden")
      )
        document.querySelector("#toggleAgent")?.click();
      if (
        app.id !== "codeiX" &&
        app.id !== "shelliX" &&
        document.querySelector("#sai-panel")?.hidden
      )
        document.querySelector("#sai-launch")?.click();
      if (app.id !== "shelliX") {
        document
          .querySelector(
            app.id === "codeiX" ? "#suite-agent-open" : "#suite-chat-tab",
          )
          ?.click();
      }
      if (
        !input.isConnected ||
        input.disabled ||
        input.readOnly ||
        !input.getClientRects().length
      )
        throw Error(
          "The AI composer did not open. Open it manually and retry the draft.",
        );
      input.value = combined;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      dialog.close();
      input.focus();
      status(
        "Review follow-up drafted. Review before sending; no request was sent.",
      );
    });
  q("rv-brief").onclick = () =>
    run(async () => {
      const message = await exportFile(
        app.id + ".review-" + q("rv-intent").value + ".md",
        await currentBrief(),
        "text/markdown",
        "AI brief",
      );
      status(message + " No request was sent and the document is unchanged.");
    });
  q("rv-export-scope").onchange = () => {
    const rows = filtered();
    counts(rows.length, rows);
  };
  q("rv-export").onclick = () => run(async () => {
    if (!captured) return;
    try {
      const scope = q("rv-export-scope").value;
      const indices =
        scope === "selected"
          ? [...selected]
          : scope === "filtered"
            ? filtered().map((row) => row.index)
            : [];
      const report = C.scopedReport(captured, scope, indices);
      if (scope === "filtered" && q("rv-change").value) {
        report.comparisonFilter = q("rv-change").value;
        report.comparedWith = comparison.baselineAt;
        report.limitations +=
          " Comparison filter: " +
          (q("rv-change").value === "new"
            ? "newly reported"
            : "still reported") +
          " against capture " +
          comparison.baselineAt +
          ".";
      }
      const format = q("rv-export-format").value;
      const text =
        format === "md" ? C.markdown(report) : JSON.stringify(report, null, 2);
      const message = await exportFile(
        app.id + ".work-review." + scope + "." + format,
        text,
        format === "md" ? "text/markdown" : "application/json",
        "Work review",
      );
      status(
        message + " Exported " +
          report.findings.length +
          " " +
          scope +
          " findings. The captured report and document are unchanged.",
      );
    } catch (error) {
      status(error?.message || String(error), true);
    }
  });
  window.SuiteReview = {
    open: async () => {
      if (!dialog.open) {
        dialogOrigin = document.activeElement;
        dialog.showModal();
      }
      q("rv-query").focus();
      await run(refresh);
    },
  };
})();
