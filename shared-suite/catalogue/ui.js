(function () {
  "use strict";
  if (window.SuiteCatalogue) return;
  const base = new URL("../../../", document.currentScript.src),
    app = SuiteApps.find((a) =>
      location.pathname.startsWith(new URL(a.id + "/", base).pathname),
    ),
    C = SuiteNativeCatalogue,
    P = SuiteCataloguePreferences,
    errorMessage = (error) => error?.message || String(error),
    el = (t, text) => {
      const n = document.createElement(t);
      if (text !== undefined) n.textContent = text;
      return n;
    };
  if (!app) return;
  const style = el("link");
  style.rel = "stylesheet";
  style.href = new URL(
    "rabbithole/shared-suite/catalogue/style.css?v=catalogue-touch-input-zoom-20261213",
    base,
  );
  document.head.append(style);
  const dialog = el("dialog");
  dialog.id = "suite-native-catalogue";
  dialog.setAttribute("aria-labelledby", "nc-title");
  dialog.innerHTML = `
    <header>
      <h2 id="nc-title">Templates & layouts</h2>
      <button id="nc-close" aria-label="Close catalogue">×</button>
    </header>
    <p>Editable native starting points and layout themes. Templates replace content;
      layouts restyle or arrange current content. Preview before applying. Preparing
      catalogue entries uses no AI or terminal commands.</p>
    <label>Find
      <input id="nc-query" type="search" placeholder="Template or layout name">
    </label>
    <div class="nc-filters">
      <label>View
        <select id="nc-view">
          <option value="all">All entries</option>
          <option value="pinned">Favourites</option>
          <option value="recent">Recent previews</option>
        </select>
      </label>
      <label>Kind
        <select id="nc-kind">
          <option value="">Templates & layouts</option>
          <option value="template">Templates</option>
          <option value="layout">Layouts</option>
        </select>
      </label>
      <button id="nc-clear-recent">Clear recent previews</button>
      <button id="nc-reset-prefs">Reset view preferences</button>
    </div>
    <p id="nc-count" aria-live="off"></p>
    <p id="nc-filter-status" class="nc-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <div id="nc-list"></div>
    <button id="nc-more" hidden>Show 50 more</button>
    <details id="nc-preview" hidden>
      <summary>Inspect complete native candidate</summary>
      <pre id="nc-json"></pre>
    </details>
    <div>
      <button id="nc-apply" hidden>Use reviewed candidate</button>
      <button id="nc-save" disabled>Save editable copy</button>
      <button id="nc-export" disabled>Export candidate JSON</button>
    </div>
    <details id="nc-saved">
      <summary>My saved native templates</summary>
      <label>Copy name
        <input id="nc-copy-name" maxlength="120" placeholder="Name your edited template">
      </label>
      <button id="nc-save-current">Save current as new template</button>
      <button id="nc-refresh-saved">Refresh saved templates</button>
      <div id="nc-saved-list"></div>
    </details>
    <p id="nc-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(dialog);
  const q = (id) => dialog.querySelector("#" + id);
  let seeds = null,
    pending = null,
    busy = false,
    records = [],
    limit = 50,
    queryRenderTimer = 0,
    queryAnnouncementTimer = 0,
    dialogOrigin = null;
  const waitingMessage = "A catalogue action is already running. Wait for it to finish.";
  const preferenceKey = "suite-catalogue-view:" + app.id;
  let prefs = P.parse(null),
    preferenceError = "";
  function readPreferences() {
    try {
      prefs = P.parse(localStorage.getItem(preferenceKey));
      preferenceError = "";
    } catch (error) {
      preferenceError = errorMessage(error);
    }
  }
  function updatePreferences(change) {
    const raw = localStorage.getItem(preferenceKey),
      current = P.parse(raw),
      next = change(current);
    if (localStorage.getItem(preferenceKey) !== raw)
      throw Error("View preferences changed. Retry the action.");
    localStorage.setItem(preferenceKey, JSON.stringify(next));
    prefs = next;
    preferenceError = "";
    render();
  }
  readPreferences();
  function adapter() {
    return window.SuiteWorkspaceAdapter || window.SuiteAgentAdapter;
  }
  async function snapshot() {
    if (app.id === "shelliX")
      return {
        command: document.querySelector("#shell-command").value,
        cwd: document.querySelector("#cwd").value,
        timeout: Number(document.querySelector("#timeout").value),
      };
    const A = adapter();
    if (!A?.snapshot) throw Error("Wait for the app document to load.");
    return JSON.parse(JSON.stringify(await A.snapshot()));
  }
  function status(t, isError = false) {
    const output = q("nc-status");
    output.classList.toggle("nc-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = t;
  }
  const fieldErrors = new WeakMap();
  const watchedFields = new WeakSet();
  function clearFieldError(field) {
    const message = fieldErrors.get(field);
    fieldErrors.delete(field);
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-errormessage");
    if (message && q("nc-status").textContent === message) status("Ready.");
  }
  function markFieldError(field, message) {
    fieldErrors.set(field, message);
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-errormessage", "nc-status");
    if (!watchedFields.has(field)) {
      watchedFields.add(field);
      field.addEventListener("input", () => clearFieldError(field));
    }
    status(message, true);
    field.focus();
  }
  async function run(fn) {
    if (busy) {
      status(waitingMessage);
      return;
    }
    busy = true;
    dialog.setAttribute("aria-busy", "true");
    status("Working…");
    try {
      await fn();
    } catch (e) {
      status(errorMessage(e), true);
      if (!dialog.open) dialog.showModal();
    } finally {
      busy = false;
      dialog.removeAttribute("aria-busy");
      if (["Working…", waitingMessage].includes(q("nc-status").textContent)) {
        status("Action complete.");
      }
    }
  }
  async function preview(entry, stored) {
    if (adapter()?.isBusy?.())
      throw Error("Finish the active app operation first.");
    const before = await snapshot(),
      candidate = stored
        ? JSON.parse(JSON.stringify(stored))
        : C.create(app.id, entry.id, seeds, before);
    let value = candidate;
    if (
      app.id !== "shelliX" &&
      !(app.id === "projectiX" && entry.kind === "layout")
    )
      value = await adapter().validate(candidate, before);
    if (JSON.stringify(await snapshot()) !== JSON.stringify(before))
      throw Error("The document changed. Preview again.");
    pending = { value, before, entry };
    q("nc-json").textContent = JSON.stringify(value, null, 2);
    q("nc-preview").hidden = false;
    q("nc-save").disabled = q("nc-export").disabled = false;
    const viewLayout = app.id === "projectiX" && entry.kind === "layout";
    q("nc-save").disabled = viewLayout;
    q("nc-apply").hidden = !!window.SuiteWorkspace && !viewLayout;
    if (window.SuiteWorkspace && !viewLayout) {
      dialog.close();
      SuiteWorkspace.open("inspector");
      await SuiteWorkspace.review(value, entry.name);
      if (document.querySelector("#sw-review")?.hidden) return;
    } else {
      q("nc-preview").open = true;
      status(
        "Review the native candidate. Use reviewed candidate applies it; shell snippets only load into the command draft.",
      );
    }
    rememberPreview(entry);
  }
  function rememberPreview(entry) {
    try {
      updatePreferences((p) =>
        P.remember(
          p,
          entry.key ||
            (entry.id.startsWith("saved-")
              ? "saved:" + entry.id.slice(6)
              : "builtin:" + entry.id),
        ),
      );
    } catch (error) {
      preferenceError = errorMessage(error);
    }
  }
  function render() {
    clearTimeout(queryRenderTimer);
    queryRenderTimer = 0;
    q("nc-list").setAttribute("aria-busy", "false");
    q("nc-list").replaceChildren();
    const entries = [
      ...(C.names[app.id] ? C.entries(app.id) : []).map((e) => ({
        ...e,
        key: "builtin:" + e.id,
        origin: "Built-in",
      })),
      ...records.map((r) => ({
        id: "saved-" + r.id,
        key: "saved:" + r.id,
        name: r.name,
        description: r.description || "",
        tags: r.tags || [],
        kind: "template",
        origin: "Saved copy",
        document: r.document,
      })),
    ];
    const matches = P.select(entries, prefs, {
      query: q("nc-query").value.trim(),
      view: q("nc-view").value,
      kind: q("nc-kind").value,
    });
    for (const entry of matches.slice(0, limit)) {
      const article = el("article");
      article.dataset.catalogueKey = entry.key;
      article.append(
        el("strong", entry.name + " · " + entry.kind),
        el("small", entry.origin),
        el("p", entry.description),
      );
      const previewButton = el("button", "Preview " + entry.name);
      previewButton.onclick = () => run(() => preview(entry, entry.document));
      const wantedPin = !prefs.pinned.includes(entry.key);
      const pin = el(
        "button",
        prefs.pinned.includes(entry.key) ? "Unpin" : "Pin",
      );
      pin.setAttribute(
        "aria-label",
        (prefs.pinned.includes(entry.key) ? "Unpin " : "Pin ") + entry.name,
      );
      pin.setAttribute(
        "aria-pressed",
        String(prefs.pinned.includes(entry.key)),
      );
      pin.onclick = () =>
        run(() => {
          updatePreferences((p) => P.setPinned(p, entry.key, wantedPin));
          const replacement = [
            ...q("nc-list").querySelectorAll("article"),
          ].find((n) => n.dataset.catalogueKey === entry.key);
          const target =
            replacement?.querySelectorAll("button")[1] || q("nc-view");
          target.focus({ preventScroll: true });
        });
      article.append(previewButton, pin);
      q("nc-list").append(article);
    }
    q("nc-count").textContent =
      matches.length +
      " matching entries · " +
      Math.min(limit, matches.length) +
      " displayed · " +
      records.length +
      " saved copies";
    q("nc-more").hidden = matches.length <= limit;
    q("nc-clear-recent").disabled = !prefs.recent.length;
    if (!matches.length) {
      const noBundledStarters =
        !C.names[app.id] &&
        !records.length &&
        q("nc-view").value === "all" &&
        !q("nc-kind").value &&
        !q("nc-query").value.trim();
      const empty = el(
        "p",
        q("nc-view").value === "pinned"
          ? "No favourites match. Pin entries from All entries."
          : q("nc-view").value === "recent"
            ? "No recent previews match. Preview an entry to add it here."
            : noBundledStarters
              ? "No bundled starters for this app yet. Save the current document as your first reusable template."
              : "No catalogue entries match these filters.",
      );
      q("nc-list").append(empty);
      if (noBundledStarters) {
        const save = el("button", "Save current as a reusable template");
        save.type = "button";
        save.onclick = () => {
          q("nc-saved").open = true;
          q("nc-copy-name").focus();
        };
        q("nc-list").append(save);
      }
      const hasFilters = Boolean(
        q("nc-query").value.trim() ||
          q("nc-kind").value ||
          q("nc-view").value !== "all",
      );
      if (hasFilters) {
        const clear = el("button", "Clear filters and show all entries");
        clear.type = "button";
        clear.onclick = () => {
          clearTimeout(queryAnnouncementTimer);
          queryAnnouncementTimer = 0;
          q("nc-query").value = "";
          q("nc-kind").value = "";
          q("nc-view").value = "all";
          limit = 50;
          render();
          announceCatalogueResults();
          q("nc-query").focus();
        };
        q("nc-list").append(clear);
      }
    }
    if (preferenceError) status(preferenceError, true);
  }
  function announceCatalogueResults() {
    const query = q("nc-query").value.trim();
    q("nc-filter-status").textContent =
      `${query ? `Search for “${query}”: ` : "Filtered catalogue. "}` +
      q("nc-count").textContent + ".";
  }
  q("nc-query").addEventListener("input", () => {
    clearTimeout(queryRenderTimer);
    clearTimeout(queryAnnouncementTimer);
    limit = 50;
    q("nc-list").setAttribute("aria-busy", "true");
    queryRenderTimer = setTimeout(() => {
      queryRenderTimer = 0;
      render();
    }, 140);
    queryAnnouncementTimer = setTimeout(() => {
      queryAnnouncementTimer = 0;
      announceCatalogueResults();
    }, 550);
  });
  for (const id of ["nc-view", "nc-kind"])
    q(id).addEventListener("change", () => {
      clearTimeout(queryRenderTimer);
      clearTimeout(queryAnnouncementTimer);
      queryRenderTimer = 0;
      queryAnnouncementTimer = 0;
      limit = 50;
      render();
      announceCatalogueResults();
    });
  q("nc-more").onclick = () => {
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    limit += 50;
    render();
    announceCatalogueResults();
    if (q("nc-more").hidden) {
      const lastEntry = q("nc-list").lastElementChild;
      (lastEntry?.querySelector("button") || q("nc-query")).focus();
    }
  };
  q("nc-clear-recent").onclick = () =>
    run(async () => {
      updatePreferences((p) => ({ ...p, recent: [] }));
      q("nc-view").focus({ preventScroll: true });
    });
  q("nc-reset-prefs").onclick = () =>
    run(() => {
      clearTimeout(queryAnnouncementTimer);
      queryAnnouncementTimer = 0;
      localStorage.setItem(preferenceKey, JSON.stringify(P.parse(null)));
      readPreferences();
      limit = 50;
      q("nc-view").value = "all";
      q("nc-kind").value = "";
      q("nc-query").value = "";
      render();
      status(
        "View preferences reset. Saved templates and documents are unchanged.",
      );
    });
  window.addEventListener("storage", (event) => {
    if (event.key === preferenceKey || !event.key) {
      readPreferences();
      if (dialog.open) render();
    }
  });
  dialog.addEventListener("close", () => {
    clearTimeout(queryRenderTimer);
    clearTimeout(queryAnnouncementTimer);
    queryRenderTimer = 0;
    queryAnnouncementTimer = 0;
    q("nc-list").setAttribute("aria-busy", "false");
    const origin = dialogOrigin;
    dialogOrigin = null;
    const originIsAvailable =
      origin?.isConnected &&
      !origin.matches(":disabled") &&
      origin.getClientRects().length > 0 &&
      !origin.closest("[inert]");
    const target = originIsAvailable
      ? origin
      : document.getElementById("suite-catalogue-open");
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
  q("nc-close").onclick = () => dialog.close();
  q("nc-apply").onclick = () =>
    run(async () => {
      if (!pending) throw Error("Preview a candidate first.");
      if (adapter()?.isBusy?.())
        throw Error("Finish the active operation first.");
      if (JSON.stringify(await snapshot()) !== JSON.stringify(pending.before))
        throw Error(
          "The current content changed. Preview again before applying.",
        );
      if (app.id === "projectiX" && pending.entry.kind === "layout") {
        const scale = document.querySelector("#scale");
        scale.selectedIndex =
          pending.entry.id === "blue" ? 0 : scale.options.length - 1;
        scale.dispatchEvent(new Event("change", { bubbles: true }));
        status("Timeline view layout updated. Project tasks are unchanged.");
      } else if (app.id === "shelliX") {
        for (const [id, key] of [
          ["shell-command", "command"],
          ["cwd", "cwd"],
          ["timeout", "timeout"],
        ]) {
          const input = document.querySelector("#" + id);
          input.value = pending.value[key];
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        status("Snippet loaded into the command draft. No command was run.");
      } else {
        await adapter().apply(
          await adapter().validate(pending.value, pending.before),
        );
        status(
          "Native candidate applied. Use the app Undo control to restore the previous document.",
        );
      }
      pending = null;
      q("nc-apply").hidden = true;
    });
  q("nc-save").onclick = () =>
    run(async () => {
      if (!pending) throw Error("Preview a candidate first.");
      if (app.id === "projectiX" && pending.entry.kind === "layout")
        throw Error(
          "Timeline layouts are view preferences; save the project template separately.",
        );
      await SuiteTemplates.put(
        app.id,
        {
          name: pending.entry.name + " copy",
          description: "Editable catalogue copy",
          tags: ["catalogue", pending.entry.kind],
        },
        pending.value,
      );
      await saved();
      status("Editable copy saved in this app template/snippet library.");
    });
  q("nc-export").onclick = () =>
    run(async () => {
      if (!pending) throw Error("Preview a candidate first.");
      const url = URL.createObjectURL(
          new Blob([JSON.stringify(pending.value, null, 2)], {
            type: "application/json",
          }),
        ),
        a = el("a");
      a.href = url;
      a.download = app.id + "-" + pending.entry.id + ".json";
      try {
        if (window.SuiteDiskUI?.download) {
          const toDisk = SuiteDiskUI.getDestination?.() === "disk";
          const prepared = await SuiteDiskUI.download(a);
          if (prepared === false)
            throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
          status(
            toDisk
              ? "Choose Save in the virtual disk dialog to finish exporting the candidate."
              : "Candidate JSON download started.",
          );
        } else {
          a.click();
          status("Candidate JSON download started.");
        }
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    });
  async function saved() {
    records = await SuiteTemplates.list(app.id);
    render();
    q("nc-saved-list").replaceChildren();
    for (const record of records.slice(0, 50)) {
      const row = el("article");
      row.append(el("strong", record.name));
      const button = el("button", "Preview saved copy");
      button.setAttribute("aria-label", "Preview saved copy: " + record.name);
      button.onclick = () =>
        run(() =>
          preview(
            { id: "saved-" + record.id, name: record.name, kind: "template" },
            record.document,
          ),
        );
      row.append(button);
      q("nc-saved-list").append(row);
    }
    if (!records.length)
      q("nc-saved-list").append(el("p", "No saved native templates yet."));
    else if (records.length > 50)
      q("nc-saved-list").append(
        el(
          "p",
          "Showing the first 50 saved copies. Search or browse the paged main catalogue for all entries.",
        ),
      );
  }
  q("nc-refresh-saved").onclick = () => run(saved);
  q("nc-saved").addEventListener("toggle", () => {
    if (q("nc-saved").open) run(saved);
  });
  q("nc-save-current").onclick = () =>
    run(async () => {
      const nameField = q("nc-copy-name"), name = nameField.value.trim();
      if (!name) {
        markFieldError(nameField, "Name the edited template before saving.");
        return;
      }
      if (adapter()?.isBusy?.())
        throw Error("Finish the active operation first.");
      const doc = await snapshot();
      if (app.id === "shelliX" && !doc.command.trim()) {
        status(
          "The shell command draft is empty. Close the catalogue, enter a command, then reopen it to save a snippet.",
          true,
        );
        return;
      }
      await SuiteTemplates.put(
        app.id,
        {
          name,
          description: "Native editable catalogue variant",
          tags: ["catalogue", "custom"],
        },
        doc,
      );
      await saved();
      status(
        "Current content saved as a new native template. The document is unchanged.",
      );
    });
  window.SuiteCatalogue = {
    open: () => {
      if (!dialog.open) {
        dialogOrigin = document.activeElement;
        dialog.showModal();
      }
      q("nc-query").focus({ preventScroll: true });
      return run(async () => {
        if (!seeds) {
          let r;
          try {
            r = await fetch(
              new URL("rabbithole/shared-suite/catalogue/seeds.json", base),
            );
          } catch {
            throw Error(
              "Could not reach the suite server to load catalogue examples. Refresh and try again.",
            );
          }
          if (!r.ok) throw Error("Could not load native catalogue examples.");
          seeds = await r.json();
        }
        q("nc-title").textContent = app.name + " · Templates & layouts";
        readPreferences();
        limit = 50;
        try {
          await saved();
        } catch (error) {
          records = [];
          render();
          status(
            "Saved templates are unavailable: " +
              errorMessage(error) +
              " Built-in entries remain available.",
            true,
          );
        }
      });
    },
  };
})();
