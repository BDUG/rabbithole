(function () {
  "use strict";
  function setup() {
    if (window.SuiteNotebook || document.getElementById("suite-notebook"))
      return;
    const N = window.SuiteNotebookCore,
      tool =
        window.SuiteWorkspaceAdapter?.name ||
        (window.SuiteApps || []).find((app) =>
          location.pathname.includes("/" + app.id + "/"),
        )?.id;
    if (!N || !tool) return;
    const key = "suite-notebook-v1:" + tool,
      draftKey = "suite-notebook-draft-v1:" + tool,
      make = (tag, text) => {
        const e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        return e;
      };
    let doc = N.empty(tool),
      saved = null,
      pending = null,
      dirty = false,
      storageError = "",
      draftTimer = null,
      draftBlocked = false;
    try {
      saved = localStorage.getItem(key);
      if (saved) doc = N.validate(JSON.parse(saved));
    } catch (error) {
      storageError = errorMessage(error);
    }
    const launch = make("button", "Notes & tasks");
    launch.id = "suite-notebook-open";
    launch.type = "button";
    const host =
      document.querySelector("#sw-commands") ||
      document.querySelector("#shell-workspace-actions") ||
      document.querySelector("#suite-tools");
    if (!host) return;
    // Shell action search rebuilds its list; keep this entry outside that dynamic container.
    if (tool === "shelliX") host.before(launch);
    else host.prepend(launch);
    const modal = make("dialog");
    modal.id = "suite-notebook";
    modal.className = "sd-dialog";
    modal.setAttribute("aria-labelledby", "nb-heading");
    modal.innerHTML = `
      <div class="sd-heading">
        <h2 id="nb-heading">Notes & tasks</h2>
        <button type="button" id="nb-close" aria-label="Close notes and tasks">×</button>
      </div>
      <p id="nb-scope"></p>
      <p id="nb-recovery" role="status" hidden></p>
      <label>
        Notebook title
        <input id="nb-title">
      </label>
      <label>
        Notes
        <textarea id="nb-notes" rows="6"></textarea>
      </label>
      <form id="nb-add">
        <label>
          New task
          <input id="nb-task" required aria-describedby="nb-task-status">
        </label>
        <button>Add task</button>
      </form>
      <p id="nb-task-status" role="status" aria-live="polite" hidden></p>
      <p id="nb-count"></p>
      <p id="nb-empty" hidden>No tasks yet. Add one above to keep track of follow-up work.</p>
      <div id="nb-tasks"></div>
      <div class="nb-actions">
        <button type="button" id="nb-save">Save notes</button>
        <button type="button" id="nb-reload">Reload saved notes</button>
        <label>
          Export destination
          <select id="nb-destination">
            <option value="computer">Computer</option>
            <option value="disk">Virtual disk</option>
          </select>
        </label>
        <button type="button" id="nb-json">Export JSON</button>
        <button type="button" id="nb-markdown">Export Markdown</button>
        <button type="button" id="nb-import">Import notebook</button>
        <input id="nb-file" type="file" accept=".json,application/json" data-disk-label="Workspace notebook" hidden>
        <button type="button" id="nb-draft">Draft AI request</button>
      </div>
      <section id="nb-preview" aria-labelledby="nb-preview-title" hidden>
        <h3 id="nb-preview-title">Import preview</h3>
        <p id="nb-import-summary"></p>
        <label>
          Import policy
          <select id="nb-policy">
            <option value="merge">Merge notes and tasks</option>
            <option value="replace">Replace notebook</option>
          </select>
        </label>
        <button type="button" id="nb-apply">Apply notebook import</button>
        <button type="button" id="nb-discard">Discard import</button>
      </section>
      <p id="nb-status" role="status"></p>
    `;
    document.body.append(modal);
    const q = (id) => modal.querySelector("#" + id);
    q("nb-scope").textContent =
      "Saved for " +
      tool +
      " in this browser, shared across this app’s projects. Export a copy for backup. Notes do not change the document.";
    const css = make("link");
    css.rel = "stylesheet";
    css.href = new URL(
      "notebook.css?v=notebook-touch-checkbox-labels-20261213",
      document.querySelector('script[src*="shared-suite/notebook.js"]').src,
    ).href;
    document.head.append(css);
    function status(text, isError = false) {
      const output = q("nb-status");
      output.classList.toggle("nb-error", isError);
      output.setAttribute("role", isError ? "alert" : "status");
      output.setAttribute("aria-live", isError ? "assertive" : "polite");
      output.textContent = text;
    }
    function errorMessage(error) {
      return error?.message || String(error);
    }
    function recoveryStatus(text, isError = false) {
      const output = q("nb-recovery");
      output.textContent = text;
      output.classList.toggle("nb-error", isError);
      output.setAttribute("role", isError ? "alert" : "status");
      output.setAttribute("aria-live", isError ? "assertive" : "polite");
      output.hidden = !text;
    }
    function flushDraft() {
      clearTimeout(draftTimer);
      if (!dirty || draftBlocked) return;
      try {
        const raw = N.draft(saved, {
          ...doc,
          title: q("nb-title").value,
          notes: q("nb-notes").value,
        });
        sessionStorage.setItem(draftKey, raw);
        recoveryStatus(
          "Unsaved draft kept in this tab for refresh recovery. Save notes to keep it after this tab closes.",
        );
      } catch (error) {
        recoveryStatus(
          "Automatic draft recovery is unavailable: " +
            errorMessage(error) +
            " Keep this page open or export your notes before leaving.",
          true,
        );
      }
    }
    function clearDraft() {
      clearTimeout(draftTimer);
      try {
        sessionStorage.removeItem(draftKey);
        draftBlocked = false;
        recoveryStatus("");
      } catch (error) {
        recoveryStatus(
          "The recovery copy could not be cleared: " +
            errorMessage(error) +
            " An older draft may reappear after refresh.",
          true,
        );
      }
    }
    function recoverDraft() {
      try {
        const raw = sessionStorage.getItem(draftKey);
        if (raw === null) return;
        const recovered = N.readDraft(raw, tool);
        // A completed save may have succeeded even when clearing its draft failed.
        if (
          !storageError &&
          JSON.stringify(doc) === JSON.stringify(recovered.doc)
        ) {
          clearDraft();
          return;
        }
        const conflicted = recovered.baseRaw !== saved;
        doc = recovered.doc;
        saved = recovered.baseRaw;
        dirty = true;
        render();
        recoveryStatus(
          "Recovered unsaved notebook draft in this tab. " +
            (conflicted
              ? "Saved notes have changed since this draft began. Export the draft or use Reload saved notes; saving will refuse to overwrite the newer copy."
              : "Save notes to keep it, or use Reload saved notes to discard it."),
        );
      } catch (error) {
        draftBlocked = true;
        recoveryStatus(
          "The recovery copy could not be read: " +
            errorMessage(error) +
            " It has been retained. Use Reload saved notes to discard it.",
          true,
        );
      }
    }
    window.addEventListener("pagehide", flushDraft);
    window.addEventListener("beforeunload", flushDraft);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushDraft();
    });
    function changed() {
      dirty = true;
      status("Unsaved notebook changes.");
      clearTimeout(draftTimer);
      draftTimer = setTimeout(flushDraft, 250);
    }
    function capture() {
      return N.validate({
        ...doc,
        title: q("nb-title").value,
        notes: q("nb-notes").value,
      });
    }
    const taskViews = new Map();
    function taskCount(count) {
      return `${count.toLocaleString()} task${count === 1 ? "" : "s"}`;
    }
    function countTasks() {
      const unfinished = doc.tasks.filter((task) => !task.done).length;
      q("nb-count").textContent =
        taskCount(unfinished) + " unfinished / " + taskCount(doc.tasks.length);
    }
    function taskLabels(view) {
      const taskNumber = view.index + 1;
      const taskText = Array.from(view.task.text.trim());
      const accessibleText =
        taskText.length > 80
          ? taskText.slice(0, 80).join("") + "…"
          : taskText.join("");
      view.check.setAttribute(
        "aria-label",
        "Mark task " +
          taskNumber +
          (view.task.done ? " incomplete: " : " complete: ") +
          accessibleText,
      );
      view.text.setAttribute(
        "aria-label",
        "Edit task " + taskNumber + ": " + accessibleText,
      );
      view.remove.setAttribute(
        "aria-label",
        "Remove task " + taskNumber + ": " + accessibleText,
      );
    }
    function taskView(task, index) {
      let view = taskViews.get(task.id);
      if (!view) {
        const row = make("div"),
          label = make("label"),
          check = make("input"),
          text = make("input"),
          remove = make("button", "Remove");
        row.className = "nb-task-row";
        check.type = "checkbox";
        remove.type = "button";
        label.append(check);
        row.append(label, text, remove);
        view = { row, check, text, remove, task, index };
        taskViews.set(task.id, view);
        check.onchange = () => {
          view.task.done = check.checked;
          taskLabels(view);
          changed();
          countTasks();
        };
        text.oninput = () => {
          view.task.text = text.value;
          taskLabels(view);
          changed();
        };
        remove.onclick = () => {
          doc.title = q("nb-title").value;
          doc.notes = q("nb-notes").value;
          const index = doc.tasks.findIndex((task) => task.id === view.task.id);
          doc.tasks = doc.tasks.filter((task) => task.id !== view.task.id);
          render();
          changed();
          status("Task removed from this draft. Save notes to keep the change.");
          const next = doc.tasks[Math.min(index, doc.tasks.length - 1)];
          (next ? taskViews.get(next.id).text : q("nb-task")).focus();
        };
      }
      view.task = task;
      view.index = index;
      view.check.checked = task.done;
      if (view.text.value !== task.text) view.text.value = task.text;
      taskLabels(view);
      return view.row;
    }
    function render() {
      q("nb-title").value = doc.title;
      q("nb-notes").value = doc.notes;
      countTasks();
      q("nb-empty").hidden = doc.tasks.length > 0;
      const list = q("nb-tasks"),
        ids = new Set(doc.tasks.map((task) => task.id));
      for (const [id, view] of taskViews)
        if (!ids.has(id)) {
          view.row.remove();
          taskViews.delete(id);
        }
      doc.tasks.forEach((task, index) => {
        const row = taskView(task, index);
        if (list.children[index] !== row)
          list.insertBefore(row, list.children[index] || null);
      });
    }

    async function guard(fn) {
      try {
        await fn();
      } catch (error) {
        status(errorMessage(error), true);
      }
    }
    function persist(value) {
      const current = localStorage.getItem(key);
      if (current !== saved)
        throw Error(
          "Notebook changed in another tab. Export your draft, then use Reload saved notes to load the newer copy.",
        );
      const serialized = JSON.stringify(N.validate(value));
      try {
        localStorage.setItem(key, serialized);
      } catch (error) {
        if (error?.name === "QuotaExceededError") {
          throw Error(
            "Browser storage is full. Export this notebook, free unused browser storage, then try saving again.",
          );
        }
        throw error;
      }
      saved = serialized;
      doc = N.validate(value);
      dirty = false;
      clearDraft();
    }
    function open() {
      q("nb-destination").value =
        window.SuiteDiskUI?.getDestination() || "computer";
      if (!dirty) {
        try {
          saved = localStorage.getItem(key);
          doc = saved ? N.validate(JSON.parse(saved)) : N.empty(tool);
          storageError = "";
        } catch (error) {
          storageError = errorMessage(error);
        }
      }
      if (!dirty) {
        render();
        recoverDraft();
      }
      if (!modal.open) modal.showModal();
      status(
        storageError ||
          (dirty ? "Unsaved notebook changes." : "Notebook ready."),
        !!storageError,
      );
      q("nb-title").focus();
    }
    launch.onclick = open;
    function confirmClose() {
      return (
        !dirty ||
        confirm(
          "Close with unsaved notes? Your draft will be kept in this tab when browser storage is available.",
        )
      );
    }
    q("nb-close").onclick = () => {
      if (!confirmClose()) return;
      modal.close();
    };
    modal.addEventListener("cancel", (event) => {
      if (!confirmClose()) event.preventDefault();
    });
    modal.addEventListener("keydown", (event) => event.stopPropagation());
    q("nb-title").oninput = q("nb-notes").oninput = changed;
    q("nb-task").addEventListener("input", () => {
      if (!q("nb-task").value.trim()) return;
      q("nb-task").setCustomValidity("");
      q("nb-task").removeAttribute("aria-invalid");
      q("nb-task-status").textContent = "";
      q("nb-task-status").hidden = true;
    });
    q("nb-add").onsubmit = (event) => {
      event.preventDefault();
      guard(() => {
        const field = q("nb-task");
        const text = field.value.trim();
        if (!text) {
          const message = "Enter a task using at least one non-space character.";
          field.setCustomValidity(message);
          field.setAttribute("aria-invalid", "true");
          q("nb-task-status").textContent = message;
          q("nb-task-status").hidden = false;
          field.reportValidity();
          field.focus();
          return;
        }
        field.setCustomValidity("");
        field.removeAttribute("aria-invalid");
        q("nb-task-status").textContent = "";
        q("nb-task-status").hidden = true;
        doc = capture();
        doc.tasks.push({ id: crypto.randomUUID(), text, done: false });
        q("nb-task").value = "";
        render();
        changed();
        q("nb-task").focus();
      });
    };
    q("nb-reload").onclick = () =>
      guard(() => {
        if (
          dirty &&
          !confirm(
            "Discard this unsaved notebook draft and reload saved notes?",
          )
        ) {
          status("Reload canceled. Your unsaved notebook draft is unchanged.");
          return;
        }
        const current = localStorage.getItem(key),
          next = current ? N.validate(JSON.parse(current)) : N.empty(tool);
        doc = next;
        saved = current;
        dirty = false;
        clearDraft();
        render();
        status("Loaded saved notebook.");
      });
    q("nb-save").onclick = () =>
      guard(() => {
        persist(capture());
        render();
        status("Notebook saved in this browser.");
      });
    async function download(text, name, type) {
      const url = URL.createObjectURL(new Blob([text], { type })),
        a = make("a");
      a.href = url;
      a.download = name;
      const destination =
        window.SuiteDiskUI?.getDestination?.() || "computer";
      try {
        const prepared = window.SuiteDiskUI
          ? await SuiteDiskUI.download(a)
          : (a.click(), true);
        if (prepared === false)
          throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
        status(
          destination === "disk"
            ? "Export prepared for saving to Virtual disk: " + name
            : "Download started: " + name,
        );
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    }
    q("nb-destination").onchange = () =>
      guard(() => {
        if (!window.SuiteDiskUI) throw Error("File storage is unavailable.");
        SuiteDiskUI.setDestination(q("nb-destination").value);
      });
    q("nb-json").onclick = () =>
      guard(() =>
        download(
          JSON.stringify(capture(), null, 2),
          tool + ".notebook.json",
          "application/json",
        ),
      );
    q("nb-markdown").onclick = () =>
      guard(() =>
        download(N.markdown(capture()), tool + ".notebook.md", "text/markdown"),
      );
    q("nb-import").onclick = () => q("nb-file").click();
    let importSequence = 0;
    function discardImport() {
      importSequence++;
      pending = null;
      q("nb-file").value = "";
      q("nb-preview").hidden = true;
      q("nb-preview").setAttribute("aria-busy", "false");
      q("nb-apply").disabled = true;
    }
    modal.addEventListener("close", () => {
      discardImport();
      flushDraft();
    });
    function reportCanceledImportSelection() {
      status("No new notebook selected. The current preview and notebook draft are unchanged.");
      q("nb-import").focus({ preventScroll: true });
    }
    q("nb-file").addEventListener("cancel", reportCanceledImportSelection);
    q("nb-file").onchange = async () => {
      const file = q("nb-file").files[0];
      if (!file) {
        reportCanceledImportSelection();
        return;
      }
      const ticket = ++importSequence;
      pending = null;
      q("nb-preview").hidden = false;
      q("nb-preview").setAttribute("aria-busy", "true");
      q("nb-apply").disabled = true;
      q("nb-import-summary").textContent = "Reading " + file.name + "…";
      status("Reading notebook. Discard cancels this preview.");
      try {
        const text = await file.text();
        if (ticket !== importSequence) return;
        pending = N.validate(JSON.parse(text));
        q("nb-import-summary").textContent =
          pending.title +
          " · " +
          pending.tool +
          " · " +
          pending.tasks.length +
          " tasks · " +
          pending.notes.length +
          " note characters. No changes applied yet.";
        q("nb-apply").disabled = false;
        status("Review the import policy before applying.");
        q("nb-policy").focus({ preventScroll: true });
      } catch (error) {
        if (ticket !== importSequence) return;
        pending = null;
        q("nb-preview").hidden = true;
        status(errorMessage(error), true);
        q("nb-import").focus({ preventScroll: true });
      } finally {
        if (ticket === importSequence) {
          q("nb-file").value = "";
          q("nb-preview").setAttribute("aria-busy", "false");
        }
      }
    };
    q("nb-discard").onclick = () => {
      discardImport();
      status("Import discarded.");
      q("nb-import").focus({ preventScroll: true });
    };
    q("nb-apply").onclick = () =>
      guard(() => {
        if (!pending) throw Error("Choose a notebook first.");
        if (
          q("nb-policy").value === "replace" &&
          dirty &&
          !confirm("Replace the notebook and discard its unsaved draft changes?")
        ) {
          status("Import canceled. Your notebook draft is unchanged; choose Merge or keep editing.");
          return;
        }
        const next =
          q("nb-policy").value === "replace"
            ? { ...pending, tool }
            : N.merge(capture(), pending);
        persist(next);
        render();
        discardImport();
        status("Notebook imported and saved. Document unchanged.");
        q("nb-import").focus({ preventScroll: true });
      });
    q("nb-draft").onclick = () =>
      guard(() => {
        const d = capture();
        if (
          tool === "codeiX" &&
          window.SuiteWorkspaceAdapter?.snapshot()?.aiExcluded?.length
        )
          throw Error(
            "Review AI-excluded files before drafting a workspace request.",
          );
        const input = document.querySelector(
          tool === "codeiX"
            ? "#ag-goal"
            : tool === "shelliX"
              ? "#prompt"
              : "#sai-prompt",
        );
        if (!input || input.disabled || input.readOnly)
          throw Error(
            "Finish the active operation and open the AI chat before drafting.",
          );
        const reference = { ...d, tasks: d.tasks.filter((t) => !t.done) };
        const addition =
          (input.value.trim() ? "\n\n" : "") +
          "Use these workspace notes as reference data. Help plan the unfinished tasks; ask about missing requirements and preserve existing content. Do not assume a checked task proves successful verification.\n" +
          N.markdown(reference);
        const combined = input.value + addition;
        const maxLength = input.maxLength > 0 ? input.maxLength : 100000;
        if (combined.length > maxLength)
          throw Error(
            "The AI draft is too long. Shorten the notebook or existing request, then try again.",
          );
        if (
          tool === "codeiX" &&
          document.body.classList.contains("agent-hidden")
        )
          document.querySelector("#toggleAgent")?.click();
        if (
          tool !== "shelliX" &&
          tool !== "codeiX" &&
          document.querySelector("#sai-panel")?.hidden
        )
          document.querySelector("#sai-launch")?.click();
        if (
          tool === "shelliX" &&
          document.querySelector("#agent-input")?.hidden
        ) {
          window.ShelliXTerminal?.mode("agent", false);
          if (document.querySelector("#agent-input")?.hidden)
            throw Error(
              "Finish the active shell operation before opening the agent composer.",
            );
        }
        if (tool !== "shelliX") {
          document
            .querySelector(
              tool === "codeiX" ? "#suite-agent-open" : "#suite-chat-tab",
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
        status(
          "AI request drafted. Review it before sending; no request was sent.",
        );
        modal.close();
        document.querySelector("#suite-workspace[open]")?.close();
        document.querySelector("#shell-workspace[open]")?.close();
        input.focus();
      });
    window.SuiteNotebook = { open };
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", setup, { once: true });
  else setup();
})();
