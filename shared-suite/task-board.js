(function () {
  "use strict";
  if (window.SuiteTaskBoard) return;
  const base = new URL("../../", document.currentScript.src),
    C = SuiteTaskBoardCore,
    apps = SuiteApps,
    current = apps.find((a) =>
      location.pathname.startsWith(new URL(a.id + "/", base).pathname),
    );
  let data = { books: [], errors: [] },
    rows = [],
    chosen = new Set(),
    limit = 100,
    queryRenderTimer = 0,
    queryAnnouncementTimer = 0,
    storageNotice = "",
    lastChange = null,
    dialogOrigin = null;
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const style = el("link");
  style.rel = "stylesheet";
  style.href = new URL(
    "rabbithole/shared-suite/task-board.css?v=task-board-touch-checkbox-labels-20261213",
    base,
  ).href;
  document.head.append(style);
  const dialog = el("dialog");
  dialog.id = "suite-task-board";
  dialog.setAttribute("aria-labelledby", "tb-title");
  dialog.innerHTML = `
    <header>
      <div>
        <h2 id="tb-title">Tasks across your apps</h2>
        <p>Saved browser notebooks · task status does not certify completed work. Selections stay until cleared or this page is reloaded.</p>
      </div>
      <button id="tb-close" aria-label="Close task dashboard">×</button>
    </header>
    <div class="tb-filters">
      <label>Find work
        <input id="tb-query" type="search" placeholder="Tasks, notes, project titles…">
      </label>
      <label>App
        <select id="tb-app"><option value="">All apps</option></select>
      </label>
      <label>Status
        <select id="tb-filter">
          <option value="open">Unfinished</option>
          <option value="done">Completed</option>
          <option value="all">All tasks</option>
        </select>
      </label>
    </div>
    <p id="tb-count" aria-live="off"></p>
    <p id="tb-filter-status" class="tb-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="tb-actions">
      <button id="tb-add">Add task</button>
      <button id="tb-refresh">Refresh</button>
      <button
        id="tb-undo"
        title="Restore the last dashboard save in this page session. Refuses if the notebook has changed since."
        disabled
      >Undo last dashboard change</button>
      <button id="tb-notes">Current app notes</button>
      <button id="tb-select" aria-describedby="tb-select-help">Add filtered tasks to selection</button>
      <button id="tb-clear">Clear selection</button>
      <button id="tb-ai" aria-describedby="tb-ai-hint">Draft AI brief</button>
      <button id="tb-export">Export filtered Markdown</button>
      <button id="tb-worklist">Export selected JSON</button>
      <button id="tb-import">Import worklist</button>
      <input id="tb-file" type="file" accept=".json,application/json" hidden>
    </div>
    <small id="tb-ai-hint" role="status" aria-live="polite"></small>
    <p id="tb-select-help" class="tb-hint">Adds every task matching the current filters, including tasks beyond the displayed page. Existing selections are kept.</p>
    <div id="tb-list"></div>
    <button id="tb-more" hidden>Show 100 more</button>
    <p id="tb-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(dialog);
  const q = (id) => dialog.querySelector("#" + id);
  for (const app of apps) {
    const option = el("option", app.name);
    option.value = app.id;
    q("tb-app").append(option);
  }
  q("tb-notes").disabled = !current;
  function status(message, isError = false) {
    setLiveStatus(q("tb-status"), message, isError, "tb-error");
  }
  function setLiveStatus(output, message, isError, errorClass) {
    output.classList.toggle(errorClass, isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  }
  const editorStatus = (message, isError = false) =>
    setLiveStatus(e("te-status"), message, isError, "tb-error");
  const importStatus = (message, isError = false) =>
    setLiveStatus(w("wi-status"), message, isError, "tb-error");
  const errorMessage = (error) => error?.message || String(error);
  async function exportDownload(anchor, label) {
    const destination = window.SuiteDiskUI?.getDestination?.() || "computer";
    if (window.SuiteDiskUI) {
      const prepared = await window.SuiteDiskUI.download(anchor);
      if (prepared === false)
        throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
    }
    else anchor.click();
    status(
      destination === "disk"
        ? label + " prepared for saving to Virtual disk."
        : label + " download started.",
    );
  }
  function commitNotebook(tool, beforeRaw, afterRaw, label) {
    const key = C.key(tool),
      record = C.change(tool, beforeRaw, afterRaw, label);
    if (localStorage.getItem(key) !== beforeRaw)
      throw Error("This notebook changed. Refresh and try the action again.");
    if (!record) return;
    localStorage.setItem(key, afterRaw);
    lastChange = record;
  }
  function undoControl() {
    q("tb-undo").disabled = !lastChange;
    q("tb-undo").textContent = lastChange
      ? "Undo " +
        lastChange.label +
        " · " +
        (apps.find((a) => a.id === lastChange.tool)?.name || lastChange.tool)
      : "Undo last dashboard change";
  }
  q("tb-undo").onclick = () => {
    const restoreFocus = document.activeElement === q("tb-undo");
    try {
      const record = lastChange,
        key = record ? C.key(record.tool) : null,
        previous = C.undo(record, key ? localStorage.getItem(key) : null);
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
      lastChange = null;
      read();
      status(
        "Undid " +
          record.label +
          " in " +
          (apps.find((a) => a.id === record.tool)?.name || record.tool) +
          ". Native documents and open note drafts are unchanged.",
      );
      if (restoreFocus) q("tb-refresh").focus({ preventScroll: true });
    } catch (error) {
      status(errorMessage(error), true);
    }
  };
  const editor = el("dialog");
  editor.id = "suite-task-editor";
  editor.setAttribute("aria-labelledby", "te-title");
  editor.innerHTML = `
    <h2 id="te-title">Add task</h2>
    <p>Saved in the app notebook on this browser. App documents are unchanged.</p>
    <label>App<select id="te-app"></select></label>
    <label>Task
      <textarea id="te-text" rows="5" required aria-describedby="te-count te-status te-whitespace-hint"></textarea>
    </label>
    <p id="te-count" class="tb-field-count">0 / 5,000 characters</p>
    <p id="te-whitespace-hint">Leading and trailing whitespace is removed when saved.</p>
    <p id="te-context"></p>
    <div class="tb-actions">
      <button id="te-save">Save task</button>
      <button id="te-cancel">Cancel</button>
    </div>
    <p id="te-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(editor);
  const e = (id) => editor.querySelector("#" + id);
  const taskTextSegmenter =
    typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;
  const characterCount = C.characterCount;
  function accessibleTaskText(value) {
    const text = value.trim();
    const characters = [];
    if (taskTextSegmenter) {
      for (const part of taskTextSegmenter.segment(text)) {
        characters.push(part.segment);
        if (characters.length > 80) break;
      }
    } else {
      for (const character of text) {
        characters.push(character);
        if (characters.length > 80) break;
      }
    }
    const truncated = characters.length > 80;
    if (truncated) characters.pop();
    return characters.join("") + (truncated ? "…" : "");
  }
  function pluralizedCount(count, noun) {
    return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
  }
  let editing = null;
  let editorOriginalText = "";
  const taskRequiredError = "Enter task text containing 1–5,000 characters.";
  const taskLengthError = "Task text can contain at most 5,000 characters.";
  function hasUnsavedTaskEdits() {
    return e("te-text").value !== editorOriginalText;
  }
  function confirmDiscardTaskEdits() {
    if (!hasUnsavedTaskEdits()) return true;
    if (window.confirm("Discard unsaved task text?")) return true;
    status("Change canceled. Your task text is still in the editor.");
    return false;
  }
  window.addEventListener("beforeunload", (event) => {
    if (!editor.open || !hasUnsavedTaskEdits()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  function updateTaskTextCount() {
    const field = e("te-text");
    const text = field.value.trim();
    const count = characterCount(text);
    const output = e("te-count");
    output.textContent = `${count.toLocaleString()} / 5,000 characters`;
    output.classList.toggle("tb-over-limit", count > 5000);
    const requiredErrorPersists =
      field.dataset.validationError === taskRequiredError &&
      !field.value.trim();
    field.toggleAttribute("aria-invalid", count > 5000 || requiredErrorPersists);
  }
  function clearTaskTextError(force = false) {
    const field = e("te-text"), message = field.dataset.validationError;
    const text = field.value.trim();
    if (!force && (
      (message === taskLengthError && characterCount(text) > 5000) ||
      (message === taskRequiredError && !text.trim())
    ))
      return;
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-errormessage");
    delete field.dataset.validationError;
    if (message && e("te-status").textContent === message) {
      editorStatus("");
    }
  }
  function showTaskTextError(message) {
    const field = e("te-text");
    field.dataset.validationError = message;
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-errormessage", "te-status");
    editorStatus(message, true);
    field.focus();
  }
  e("te-text").addEventListener("input", () => {
    clearTaskTextError();
    updateTaskTextCount();
  });
  for (const app of apps) {
    const option = el("option", app.name);
    option.value = app.id;
    e("te-app").append(option);
  }
  function readNotebookRaw(tool) {
    try {
      return localStorage.getItem(C.key(tool));
    } catch (error) {
      throw Error(
        "Browser storage is unavailable. Allow storage access before continuing. " +
          errorMessage(error),
      );
    }
  }
  function captureTarget() {
    const tool = e("te-app").value,
      raw = readNotebookRaw(tool);
    let doc;
    try {
      doc =
        raw === null
          ? SuiteNotebookCore.empty(tool)
          : SuiteNotebookCore.validate(JSON.parse(raw));
    } catch {
      throw Error(
        "This app's saved notebook is unreadable. Choose another app or repair its notebook in Notes & tasks.",
      );
    }
    if (doc.tool !== tool) throw Error("Notebook belongs to another app.");
    editing = {
      tool,
      raw,
      id: editing?.create ? editing.id : crypto.randomUUID(),
      create: true,
    };
    e("te-context").textContent =
      doc.title +
      " · " +
      doc.tasks.length +
      " existing tasks. Notes and completion flags will be preserved.";
  }
  function taskEditor(row) {
    editing = null;
    clearTaskTextError(true);
    editorStatus("");
    e("te-save").disabled = false;
    try {
      if (row) {
        const book = data.books.find((b) => b.app.id === row.tool);
        if (!book)
          throw Error("This notebook is no longer available. Refresh the task list and try again.");
        if (readNotebookRaw(row.tool) !== book.raw)
          throw Error(
            "This notebook changed. Refresh before editing the task.",
          );
        editing = {
          tool: row.tool,
          raw: book.raw,
          id: row.task.id,
          create: false,
        };
        e("te-app").value = row.tool;
        e("te-text").value = row.task.text;
        updateTaskTextCount();
        e("te-context").textContent =
          book.doc.title +
          " · " +
          (row.task.done ? "Completed" : "Unfinished") +
          ". Editing text preserves the completion flag.";
      } else {
        editing = { id: crypto.randomUUID(), create: true };
        e("te-app").value = q("tb-app").value || current?.id || apps[0].id;
        e("te-text").value = "";
        updateTaskTextCount();
        try {
          captureTarget();
        } catch (error) {
          editing = null;
          e("te-save").disabled = true;
          e("te-context").textContent =
            "Choose another app or repair the saved notebook before adding tasks.";
          editorStatus(errorMessage(error), true);
        }
      }
      e("te-app").disabled = !!row;
      e("te-title").textContent = row ? "Edit task" : "Add task";
      editorOriginalText = e("te-text").value;
      if (!editor.open) editor.showModal();
      e("te-text").focus();
    } catch (error) {
      status(errorMessage(error), true);
    }
  }
  e("te-app").onchange = () => {
    clearTaskTextError();
    try {
      captureTarget();
      e("te-save").disabled = false;
      const validationError = e("te-text").dataset.validationError;
      editorStatus(validationError || "", Boolean(validationError));
    } catch (error) {
      editing = null;
      e("te-save").disabled = true;
      editorStatus(errorMessage(error), true);
    }
  };
  e("te-cancel").onclick = () => {
    if (confirmDiscardTaskEdits()) editor.close();
  };
  editor.addEventListener("cancel", (event) => {
    if (!confirmDiscardTaskEdits()) event.preventDefault();
  });
  e("te-save").onclick = () => {
    try {
      if (!editing) throw Error("Reopen the task editor and choose an app.");
      if (!e("te-text").value.trim()) {
        showTaskTextError(taskRequiredError);
        return;
      }
      if (characterCount(e("te-text").value.trim()) > 5000) {
        showTaskTextError(taskLengthError);
        return;
      }
      const savedTask = { ...editing };
      const key = C.key(editing.tool),
        raw = C.saveTask(editing.tool, localStorage.getItem(key), editing.raw, {
          id: editing.id,
          text: e("te-text").value,
          create: editing.create,
        });
      commitNotebook(
        editing.tool,
        editing.raw,
        raw,
        editing.create ? "task creation" : "task text edit",
      );
      editor.close();
      read();
      status(
        "Task saved to " +
          apps.find((a) => a.id === editing.tool).name +
          ". App documents are unchanged. Open notebook drafts will detect this saved change.",
      );
      const savedKey = C.identity(savedTask.tool, savedTask.id);
      const savedRow = [...q("tb-list").querySelectorAll("article")].find(
        (row) => row.dataset.task === savedKey,
      );
      const focusTarget = savedTask.create
        ? q("tb-add")
        : savedRow?.querySelector('button[aria-label^="Edit "]');
      if (focusTarget) focusTarget.focus({ preventScroll: true });
      else {
        q("tb-count").tabIndex = -1;
        q("tb-count").focus();
      }
    } catch (error) {
      editorStatus(errorMessage(error), true);
    }
  };
  q("tb-add").onclick = () => taskEditor();
  function render() {
    undoControl();
    q("tb-list").setAttribute("aria-busy", "false");
    const focused = document.activeElement,
      focusKey = focused?.closest("#tb-list article")?.dataset.task,
      focusedRow = focused?.closest("#tb-list article"),
      focusables = focusedRow
        ? [...focusedRow.querySelectorAll("input[type=checkbox], a, button")]
        : [],
      focusIndex = focusables.indexOf(focused);
    rows = C.search(data.books, {
      query: q("tb-query").value.trim(),
      tool: q("tb-app").value,
      status: q("tb-filter").value,
    });
    const unfinishedCount = data.books.reduce(
      (total, book) =>
        total +
        book.doc.tasks.reduce(
          (count, task) => count + (task.done ? 0 : 1),
          0,
        ),
      0,
    );
    const displayedRows = rows.slice(0, limit);
    const displayedCount = displayedRows.length;
    let selectedMatching = 0;
    let selectedDisplayed = 0;
    rows.forEach((row, index) => {
      if (!chosen.has(row.key)) return;
      selectedMatching++;
      if (index < displayedCount) selectedDisplayed++;
    });
    const selectedHiddenByFilters = chosen.size - selectedMatching;
    const selectedBeyondPage = selectedMatching - selectedDisplayed;
    q("tb-count").textContent =
      `Showing ${displayedCount.toLocaleString()} of ${pluralizedCount(rows.length, "matching task")} · ` +
      `${pluralizedCount(unfinishedCount, "unfinished task")} across ${pluralizedCount(data.books.length, "notebook")} · ` +
      `${pluralizedCount(chosen.size, "task")} selected` +
      (selectedHiddenByFilters
        ? " (" +
          pluralizedCount(selectedHiddenByFilters, "selected task") +
          " hidden by filters)"
        : "") +
      (selectedBeyondPage
        ? " (" +
          pluralizedCount(selectedBeyondPage, "selected task") +
          " beyond the displayed page)"
        : "");
    q("tb-list").replaceChildren();
    for (const row of rows.slice(0, limit)) {
      const item = el("article");
      item.dataset.task = row.key;
      const taskLabel = accessibleTaskText(row.task.text);
      const select = el("input");
      select.type = "checkbox";
      select.checked = chosen.has(row.key);
      select.setAttribute("aria-label", "Select task: " + taskLabel + " in " + row.app);
      const selectLabel = el("label");
      selectLabel.className = "tb-select-label";
      selectLabel.append(select);
      select.onchange = () => {
        if (select.checked) chosen.add(row.key);
        else chosen.delete(row.key);
        render();
        status(chosen.size
          ? `${pluralizedCount(chosen.size, "task")} selected.`
          : "No tasks selected.");
      };
      const text = el("div"),
        heading = el("h3", row.task.text),
        context = el("small", row.app + " · " + row.title),
        visit = el("a", "Open " + row.app);
      visit.href = new URL(row.tool + "/", base).href;
      const edit = el("button", "Edit task");
      edit.setAttribute("aria-label", "Edit task: " + taskLabel + " in " + row.app);
      edit.onclick = () => taskEditor(row);
      text.append(heading, context, visit, edit);
      const label = el("label", "Done "),
        complete = el("input");
      complete.type = "checkbox";
      complete.checked = row.task.done;
      complete.setAttribute("aria-label", "Complete task: " + taskLabel + " in " + row.app);
      complete.onchange = () => {
        try {
          const book = data.books.find((b) => b.app.id === row.tool),
            key = C.key(row.tool),
            raw = C.toggle(
              book,
              row.task.id,
              complete.checked,
              localStorage.getItem(key),
            );
          commitNotebook(row.tool, book.raw, raw, "task status change");
          read();
          status("Task status saved. App documents are unchanged.");
        } catch (error) {
          complete.checked = row.task.done;
          status(errorMessage(error), true);
        }
      };
      label.append(complete);
      item.append(selectLabel, text, label);
      q("tb-list").append(item);
    }
    if (!rows.length) {
      const hasSearchOrAppFilter = Boolean(
        q("tb-query").value.trim() || q("tb-app").value,
      );
      const statusFilter = q("tb-filter").value;
      let emptyMessage;
      if (!data.books.length) {
        emptyMessage = data.errors.length
          ? "No readable task notebooks yet. Check the notebook error below, then refresh."
          : "No saved notebooks yet. Add a task to create your first checklist.";
      } else if (
        !hasSearchOrAppFilter &&
        statusFilter === "open" &&
        unfinishedCount === 0
      ) {
        emptyMessage =
          "No unfinished tasks. Switch Status to Completed or All tasks to review completed work.";
      } else if (!hasSearchOrAppFilter && statusFilter === "done") {
        emptyMessage =
          "No completed tasks yet. Switch Status to Unfinished or All tasks to review other work.";
      } else {
        emptyMessage = "No matching tasks. Adjust the search, app, or status filters.";
      }
      const empty = el("p", emptyMessage);
      q("tb-list").append(empty);
      if (!data.books.length && !data.errors.length) {
        const addFirst = el("button", "Add your first task");
        addFirst.type = "button";
        addFirst.onclick = () => taskEditor();
        q("tb-list").append(addFirst);
      }
      if (
        data.books.length &&
        (q("tb-query").value.trim() || q("tb-app").value || q("tb-filter").value !== "all")
      ) {
        const clearFilters = el("button", "Clear filters and show all tasks");
        clearFilters.type = "button";
        clearFilters.onclick = () => {
          clearTimeout(queryAnnouncementTimer);
          queryAnnouncementTimer = 0;
          q("tb-query").value = "";
          q("tb-app").value = "";
          q("tb-filter").value = "all";
          limit = 100;
          render();
          announceTaskResults();
          q("tb-query").focus();
        };
        q("tb-list").append(clearFilters);
      }
    }
    const remainingRows = rows.length - displayedCount;
    q("tb-more").hidden = remainingRows <= 0;
    if (remainingRows > 0)
      q("tb-more").textContent = `Show ${Math.min(100, remainingRows)} more`;
    const composerSelector =
      current?.id === "codeiX"
        ? "#ag-goal"
        : current?.id === "shelliX"
          ? "#prompt"
          : "#sai-prompt";
    const composer = document.querySelector(composerSelector);
    const composerAvailable = Boolean(
      composer && !composer.disabled && !composer.readOnly,
    );
    q("tb-ai").disabled = !chosen.size || !composerAvailable;
    q("tb-ai-hint").textContent = !chosen.size
      ? "Select one or more tasks to draft a brief."
      : !composerAvailable
        ? "Open an app with an available AI chat to draft a brief."
        : "The brief is added to chat for review; it is not sent automatically.";
    q("tb-clear").disabled = !chosen.size;
    q("tb-worklist").disabled = !chosen.size;
    q("tb-select").disabled = !rows.length;
    if (focusKey) {
      const row = [...q("tb-list").querySelectorAll("article")].find(
          (row) => row.dataset.task === focusKey,
        ),
        target = row?.querySelectorAll("input[type=checkbox], a, button")[focusIndex];
      if (target) target.focus({ preventScroll: true });
      else {
        q("tb-count").tabIndex = -1;
        q("tb-count").focus();
      }
    }
  }
  function read() {
    clearTimeout(queryRenderTimer);
    queryRenderTimer = 0;
    data = C.collect(apps, (key) => localStorage.getItem(key));
    const valid = new Set(
      data.books.flatMap((b) =>
        b.doc.tasks.map((t) => C.identity(b.app.id, t.id)),
      ),
    );
    chosen = new Set([...chosen].filter((key) => valid.has(key)));
    render();
    status(
      [storageNotice, ...data.errors.map((e) => e.tool + ": " + e.message)]
        .filter(Boolean)
        .join("\n"),
      data.errors.length > 0,
    );
  }
  let notebookLoading;
  async function script(name) {
    if (name !== "notebook.js") throw Error("Unsupported task dashboard script.");
    if (typeof window.SuiteNotebook?.open === "function") return window.SuiteNotebook;
    if (window.SuiteNotebook) {
      try {
        delete window.SuiteNotebook;
      } catch {}
      notebookLoading = null;
    }
    if (notebookLoading) return notebookLoading;

    notebookLoading = new Promise((resolve, reject) => {
      const tag = el("script");
      tag.src = new URL(
        "rabbithole/shared-suite/" +
          name +
          "?v=notebook-live-region-order-20261213",
        base,
      ).href;
      let settled = false;
      let timeout;

      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        tag.remove();
        notebookLoading = null;
        reject(Error(message));
      };

      tag.onload = () => {
        if (settled) return;
        if (typeof window.SuiteNotebook?.open !== "function") {
          fail("Notes loaded without initializing. Retry the action.");
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(window.SuiteNotebook);
      };
      tag.onerror = () => fail("Could not load Notes. Retry the action.");
      timeout = setTimeout(() => fail("Loading Notes timed out. Retry the action."), 15000);
      document.head.append(tag);
    });
    return notebookLoading;
  }
  q("tb-notes").onclick = async () => {
    try {
      if (!window.SuiteNotebook) await script("notebook.js");
      if (!window.SuiteNotebook)
        throw Error("Notes are not ready. Refresh this page and retry.");
      dialog.close();
      SuiteNotebook.open();
    } catch (error) {
      status(errorMessage(error), true);
    }
  };
  q("tb-close").onclick = () => dialog.close();
  q("tb-refresh").onclick = () => {
    limit = 100;
    read();
  };
  function renderTaskFilters() {
    clearTimeout(queryRenderTimer);
    clearTimeout(queryAnnouncementTimer);
    queryRenderTimer = 0;
    queryAnnouncementTimer = 0;
    limit = 100;
    render();
    announceTaskResults();
  }
  function announceTaskResults() {
    const query = q("tb-query").value.trim();
    q("tb-filter-status").textContent =
      `${query ? `Search for “${query}”: ` : ""}` +
      `${pluralizedCount(rows.length, "matching task")}. ` +
      `Showing ${Math.min(rows.length, limit).toLocaleString()}.`;
  }
  q("tb-query").addEventListener("input", () => {
    clearTimeout(queryRenderTimer);
    clearTimeout(queryAnnouncementTimer);
    limit = 100;
    q("tb-list").setAttribute("aria-busy", "true");
    queryRenderTimer = setTimeout(() => {
      queryRenderTimer = 0;
      render();
    }, 120);
    queryAnnouncementTimer = setTimeout(() => {
      queryAnnouncementTimer = 0;
      announceTaskResults();
    }, 550);
  });
  for (const id of ["tb-app", "tb-filter"])
    q(id).addEventListener("change", renderTaskFilters);
  q("tb-more").onclick = () => {
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    const firstNewRow = limit;
    limit += 100;
    render();
    announceTaskResults();
    if (q("tb-more").hidden) {
      const key = rows[firstNewRow]?.key;
      const checkbox = [...q("tb-list").querySelectorAll("article")]
        .find((row) => row.dataset.task === key)
        ?.querySelector('input[aria-label^="Select "]');
      if (checkbox) checkbox.focus({ preventScroll: true });
      else {
        q("tb-count").tabIndex = -1;
        q("tb-count").focus();
      }
    }
  };
  q("tb-select").onclick = () => {
    const previousSize = chosen.size;
    for (const row of rows) chosen.add(row.key);
    render();
    const added = chosen.size - previousSize;
    status(
      added
        ? `Added ${added} filtered task${added === 1 ? "" : "s"} to selection. Existing selections were kept.`
        : rows.length
          ? "All filtered tasks were already selected."
          : "No filtered tasks match the current filters.",
    );
  };
  q("tb-clear").onclick = () => {
    chosen.clear();
    render();
    status("Selection cleared.");
    if (q("tb-select").disabled) q("tb-query").focus();
    else q("tb-select").focus({ preventScroll: true });
  };
  q("tb-ai").onclick = () => {
    try {
      const selected = C.search(data.books, { status: "all" }).filter((r) =>
          chosen.has(r.key),
        ),
        brief = C.brief(selected),
        input = document.querySelector(
          current?.id === "codeiX"
            ? "#ag-goal"
            : current?.id === "shelliX"
              ? "#prompt"
              : "#sai-prompt",
        );
      if (!input || input.disabled || input.readOnly)
        throw Error(
          "Open an app with an available AI prompt to draft these tasks.",
        );
      const combined =
        input.value + (input.value.trim() ? "\n\n" : "") + brief;
      const maxLength = input.maxLength > 0 ? input.maxLength : 100000;
      if (combined.length > maxLength)
        throw Error(
          "The current AI draft is too long. Select fewer tasks or shorten the draft.",
        );
      if (
        current?.id === "shelliX" &&
        document.querySelector("#agent-input")?.hidden
      ) {
        window.ShelliXTerminal?.mode("agent", false);
        if (document.querySelector("#agent-input")?.hidden)
          throw Error(
            "Finish the active shell operation before opening the agent composer.",
          );
      }
      if (
        current?.id === "codeiX" &&
        document.body.classList.contains("agent-hidden")
      )
        document.querySelector("#toggleAgent")?.click();
      if (
        current?.id !== "shelliX" &&
        current?.id !== "codeiX" &&
        document.querySelector("#sai-panel")?.hidden
      )
        document.querySelector("#sai-launch")?.click();
      if (current?.id !== "shelliX") {
        document
          .querySelector(
            current?.id === "codeiX" ? "#suite-agent-open" : "#suite-chat-tab",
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
      dialog.close();
      input.value = combined;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    } catch (error) {
      status(errorMessage(error), true);
    }
  };
  q("tb-export").onclick = async () => {
    const blob = new Blob([C.markdown(rows)], { type: "text/markdown" }),
      url = URL.createObjectURL(blob),
      a = el("a");
    a.href = url;
    a.download = "suite-work-list.md";
    try {
      await exportDownload(a, "Filtered worklist");
    } catch (error) {
      status(error?.message || String(error), true);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  };
  q("tb-worklist").onclick = async () => {
    let url = "";
    try {
      const rows = C.search(data.books, { status: "all" }).filter((r) =>
          chosen.has(r.key),
        ),
        packet = C.worklist(rows);
      url = URL.createObjectURL(
          new Blob([JSON.stringify(packet)], { type: "application/json" }),
        );
      const a = el("a");
      a.href = url;
      a.download = "suite-selected-worklist.json";
      await exportDownload(a, "Selected worklist. Review task text before sharing.");
    } catch (error) {
      status(error?.message || String(error), true);
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  };
  const importer = el("dialog");
  importer.id = "suite-worklist-import";
  importer.setAttribute("aria-labelledby", "wi-title");
  importer.innerHTML = `
    <h2 id="wi-title">Import worklist</h2>
    <p>Copy tasks into one app notebook. Tasks with identical text are skipped,
      preserving their existing completion flags. Imported completion flags are notes, not verification.</p>
    <label>Destination app<select id="wi-app"></select></label>
    <p id="wi-count" role="status" aria-live="polite" aria-atomic="true"></p>
    <ol id="wi-preview"></ol>
    <button id="wi-apply">Import reviewed tasks</button>
    <button id="wi-cancel">Cancel</button>
    <p id="wi-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(importer);
  const w = (id) => importer.querySelector("#" + id);
  let pendingImport = null,
    importSerial = 0,
    importOrigin = null;
  for (const app of apps) {
    const option = el("option", app.name);
    option.value = app.id;
    w("wi-app").append(option);
  }
  function restoreImportFocus() {
    const target = importOrigin;
    importOrigin = null;
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (
      target?.isConnected &&
      dialog.open &&
      (!topDialog || topDialog.contains(target))
    )
      target.focus({ preventScroll: true });
  }
  function previewImport() {
    w("wi-apply").disabled = true;
    w("wi-count").textContent = "";
    w("wi-preview").replaceChildren();
    try {
      if (!pendingImport) throw Error("Choose a worklist file first.");
      const tool = w("wi-app").value,
        raw = localStorage.getItem(C.key(tool));
      let plan;
      try {
        plan = C.importWorklist(pendingImport.packet, tool, raw);
      } catch {
        throw Error(
          "This app notebook cannot accept the worklist. Choose another app or repair its saved notes.",
        );
      }
      pendingImport = { packet: pendingImport.packet, tool, raw, plan };
      w("wi-count").textContent =
        pluralizedCount(plan.added, "task") +
        " to add · " +
        pluralizedCount(plan.skipped, "identical-text task") +
        " skipped · " +
        pluralizedCount(pendingImport.packet.tasks.length, "source task") +
        " to review below.";
      w("wi-preview").replaceChildren();
      for (const [index, row] of pendingImport.packet.tasks.entries()) {
        const text = row.task.text.trim();
        const skipped = plan.outcomes[index] === "skipped";
        const item = el("li");
        item.append(
          el("strong", skipped ? "Skipped · identical task exists" : "Will import"),
          el(
            "span",
            row.tool +
              " · " +
              row.title +
              " · " +
              (row.task.done ? "Completed: " : "Unfinished: ") +
              text,
          ),
        );
        w("wi-preview").append(item);
      }
      w("wi-apply").disabled = !plan.added;
      importStatus(
        "Review before importing. Existing notes, titles and tasks will be preserved.",
      );
    } catch (error) {
      importStatus(errorMessage(error), true);
    }
  }
  q("tb-import").onclick = () => {
    importOrigin = q("tb-import");
    q("tb-file").value = "";
    q("tb-file").click();
  };
  q("tb-file").onchange = async () => {
    const file = q("tb-file").files[0];
    if (!file) {
      status("Worklist selection canceled. No notebook changes were made.");
      restoreImportFocus();
      return;
    }
    const serial = ++importSerial;
    try {
      if (file.size > 1000000) throw Error("Worklists are limited to 1 MB.");
      let decoded;
      try {
        decoded = JSON.parse(await file.text());
      } catch {
        throw Error("Choose a valid suite worklist JSON file.");
      }
      const packet = C.validateWorklist(decoded);
      if (serial !== importSerial) return;
      pendingImport = { packet };
      w("wi-app").value = q("tb-app").value || current?.id || apps[0].id;
      previewImport();
      if (!importer.open) importer.showModal();
      w("wi-app").focus();
    } catch (error) {
      status(errorMessage(error), true);
      restoreImportFocus();
    }
  };
  q("tb-file").addEventListener("cancel", () => {
    status("Worklist selection canceled. No notebook changes were made.");
    restoreImportFocus();
  });
  w("wi-app").onchange = previewImport;
  function closeImport() {
    pendingImport = null;
    importSerial++;
    importer.close();
  }
  w("wi-cancel").onclick = closeImport;
  importer.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeImport();
  });
  importer.addEventListener("close", restoreImportFocus);
  w("wi-apply").onclick = () => {
    try {
      if (!pendingImport?.plan || pendingImport.tool !== w("wi-app").value)
        throw Error("Preview the destination before importing.");
      if (localStorage.getItem(C.key(pendingImport.tool)) !== pendingImport.raw)
        throw Error(
          "The destination notebook changed. Choose the destination again to refresh the preview.",
        );
      commitNotebook(
        pendingImport.tool,
        pendingImport.raw,
        JSON.stringify(pendingImport.plan.doc),
        "worklist import",
      );
      const added = pendingImport.plan.added;
      closeImport();
      read();
      status(
        added +
          " tasks imported. Documents and existing notebook drafts are unchanged.",
      );
    } catch (error) {
      importStatus(errorMessage(error), true);
    }
  };

  window.addEventListener("storage", (event) => {
    if (
      dialog.open &&
      (!event.key || event.key.startsWith("suite-notebook-v1:"))
    ) {
      storageNotice =
        "Saved notebooks changed in another window; the dashboard has refreshed.";
      read();
    }
  });
  dialog.addEventListener("close", () => {
    clearTimeout(queryRenderTimer);
    clearTimeout(queryAnnouncementTimer);
    queryRenderTimer = 0;
    queryAnnouncementTimer = 0;
    q("tb-list").setAttribute("aria-busy", "false");
    const origin = dialogOrigin;
    dialogOrigin = null;
    const originIsVisible =
      origin?.isConnected &&
      origin !== document.body &&
      !origin.disabled &&
      origin.getClientRects().length > 0;
    const target = originIsVisible
      ? origin
      : document.getElementById("suite-tasks-open");
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (
      target?.isConnected &&
      target.getClientRects().length > 0 &&
      (!topDialog || topDialog.contains(target))
    )
      target.focus({ preventScroll: true });
  });
  window.SuiteTaskBoard = {
    open: () => {
      storageNotice = "";
      limit = 100;
      read();
      if (!dialog.open) {
        dialogOrigin = document.activeElement;
        dialog.showModal();
      }
      q("tb-query").focus();
    },
  };
})();
