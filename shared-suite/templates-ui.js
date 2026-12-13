(function () {
  "use strict";
  const A = window.SuiteWorkspaceAdapter,
    W = window.SuiteWorkspace,
    T = window.SuiteTemplates;
  if (!A || !W || !T) return;
  const modal = document.querySelector("#suite-workspace"),
    make = (tag, text) => {
      const n = document.createElement(tag);
      if (text !== undefined) n.textContent = text;
      return n;
    },
    tab = make("button", "Templates");
  tab.type = "button";
  tab.id = "sw-tab-templates";
  tab.dataset.panel = "templates";
  tab.setAttribute("aria-controls", "sw-templates");
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-selected", "false");
  tab.tabIndex = -1;
  tab.onclick = () => W.open("templates");
  modal.querySelector(".sw-tabs").append(tab);
  const panel = make("section");
  panel.id = "sw-templates";
  panel.className = "sw-panel";
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);
  panel.tabIndex = 0;
  panel.hidden = true;
  panel.innerHTML = `
    <h3>Reusable document templates</h3>
    <p>Save native starting points in this browser. Applying replaces the document through native review and recovery; it does not run scripts, code, commands or AI. Templates may contain embedded media, scripts and project settings. Inspect exports before sharing.</p>
    <div class="sw-row">
      <input id="st-name" aria-label="Template name" placeholder="Template name" maxlength="120" aria-describedby="st-name-count">
      <input id="st-tags" aria-label="Template tags" placeholder="Tags, comma separated" aria-describedby="st-tags-count">
    </div>
    <small id="st-name-count">0 / 120 characters</small>
    <small id="st-tags-count">0 / 20 unique tags</small>
    <label for="st-description">Template description</label>
    <textarea id="st-description" placeholder="When to use this template" maxlength="4000" aria-describedby="st-description-count"></textarea>
    <small id="st-description-count">0 / 4,000 characters</small>
    <div class="sw-row">
      <button type="button" id="st-save">Save current as new template</button>
      <button type="button" id="st-update" disabled>Update selected metadata</button>
      <button type="button" id="st-import">Import template</button>
      <input id="st-file" type="file" accept=".json,application/json" data-disk-label="Document template" hidden>
    </div>
    <div class="sw-row">
      <input id="st-query" type="search" aria-label="Search templates" placeholder="Search names, descriptions and tags">
      <button type="button" id="st-refresh">Refresh templates</button>
    </div>
    <p id="st-status" role="status"></p>
    <div id="st-list" class="sw-list"></div>
  `;
  modal.querySelector("#sw-review").before(panel);
  const q = (id) => panel.querySelector("#" + id);
  let selected = null,
    records = [],
    searchRows = [],
    serial = 0,
    page = 0,
    queryTimer = 0,
    queryAnnouncementTimer = 0,
    working = false,
    refreshing = false;
  const pageSize = 25;
  const details = () => ({
    name: q("st-name").value,
    description: q("st-description").value,
    tags: q("st-tags").value,
  });
  function searchEntry(record) {
    return {
      record,
      text: (
        record.name +
        " " +
        record.description +
        " " +
        record.tags.join(" ")
      ).normalize("NFKC").toLocaleLowerCase(),
    };
  }
  function hasMetadataChanges() {
    const current = details();
    const record = records.find((item) => item.id === selected);
    return record
      ? current.name !== record.name ||
          current.description !== record.description ||
          current.tags !== record.tags.join(", ")
      : Boolean(
          current.name.trim() ||
            current.description.trim() ||
            current.tags.trim(),
        );
  }
  function confirmMetadataDiscard() {
    if (!hasMetadataChanges()) return true;
    const discard = window.confirm("Discard unsaved template metadata changes?");
    if (!discard)
      status("Canceled; unsaved template metadata remains unchanged in the editor.");
    return discard;
  }
  function loadMetadata(record) {
    selected = record.id;
    q("st-name").value = record.name;
    q("st-description").value = record.description;
    q("st-tags").value = record.tags.join(", ");
    updateNameCount();
    updateDescriptionCount();
    updateTagCount();
  }
  function updateNameCount() {
    q("st-name-count").textContent =
      q("st-name").value.length.toLocaleString() + " / 120 characters";
  }
  function updateDescriptionCount() {
    q("st-description-count").textContent =
      q("st-description").value.length.toLocaleString() +
      " / 4,000 characters";
  }
  const tagLimitMessage = "Use 20 unique tags or fewer for a template.";
  function normalizedTags() {
    return [
      ...new Set(
        q("st-tags")
          .value.split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ];
  }
  function updateTagCount() {
    const count = normalizedTags().length;
    const field = q("st-tags");
    const output = q("st-tags-count");
    output.textContent =
      count.toLocaleString() + " / 20 unique tags";
    output.classList.toggle("sw-error", count > 20);
    field.toggleAttribute("aria-invalid", count > 20);
    if (count > 20) field.setAttribute("aria-errormessage", "st-tags-count");
    else field.removeAttribute("aria-errormessage");
    if (count <= 20 && q("st-status").textContent === tagLimitMessage)
      status("");
  }
  function saveDetails() {
    if (normalizedTags().length > 20) {
      q("st-tags").focus();
      throw Error(tagLimitMessage);
    }
    return details();
  }
  function status(text, error = false) {
    q("st-status").textContent = text;
    q("st-status").classList.toggle("sw-error", error);
  }
  async function run(fn) {
    try {
      await fn();
    } catch (error) {
      serial++;
      q("st-list").setAttribute("aria-busy", "false");
      q("st-refresh").disabled = false;
      status(error?.message || String(error), true);
    }
  }
  const selectionLabel = make("p");
  selectionLabel.id = "st-selection";
  selectionLabel.setAttribute("role", "status");
  const clearSelection = make("button", "Clear template selection");
  clearSelection.type = "button";
  clearSelection.id = "st-clear-selection";
  q("st-description").after(selectionLabel, clearSelection);
  function controls() {
    const busy = working || refreshing;
    panel.setAttribute("aria-busy", String(busy));
    q("st-refresh").disabled = busy;
    for (const id of [
      "st-save",
      "st-import",
      "st-file",
      "st-name",
      "st-tags",
      "st-description",
    ])
      q(id).disabled = busy;
    q("st-update").disabled = busy || !selected;
    const contentUpdate = panel.querySelector("#st-update-content");
    if (contentUpdate) contentUpdate.disabled = busy || !selected;
    clearSelection.disabled = busy || !selected;
    for (const button of q("st-list").querySelectorAll("button"))
      button.disabled = busy;
    const record = records.find((record) => record.id === selected);
    selectionLabel.textContent = record
      ? "Editing template metadata: " + record.name
      : "No saved template selected. Save creates a new template.";
  }
  clearSelection.onclick = () => {
    if (working) return;
    if (!confirmMetadataDiscard()) return;
    selected = null;
    q("st-name").value = q("st-tags").value = q("st-description").value = "";
    updateNameCount();
    updateDescriptionCount();
    updateTagCount();
    controls();
    q("st-name").focus();
  };
  async function perform(fn) {
    if (working) return;
    const origin = panel.contains(document.activeElement)
      ? document.activeElement
      : null;
    working = true;
    controls();
    try {
      await run(fn);
    } finally {
      working = false;
      controls();
      const isUsable = (target) =>
        target?.isConnected &&
        !target.disabled &&
        target.getClientRects().length > 0 &&
        !target.closest("[inert]");
      const focusTarget = isUsable(origin) ? origin : q("st-refresh");
      if (
        isUsable(focusTarget) &&
        document.activeElement === document.body
      ) {
        if (focusTarget === origin) focusTarget.focus({ preventScroll: true });
        else focusTarget.focus();
      }
    }
  }
  async function validate(document) {
    if (A.isBusy()) throw Error("Finish the active operation first.");
    await A.validate(SuiteWorkspaceCore.copy(document), A.snapshot());
  }
  const paging = make("div");
  paging.className = "sw-row";
  paging.hidden = true;
  const previous = make("button", "Previous templates"),
    next = make("button", "Next templates"),
    range = make("span");
  const rangeStatus = make("p");
  previous.type = next.type = "button";
  previous.id = "st-prev";
  next.id = "st-next";
  range.id = "st-range";
  paging.append(previous, range, next);
  rangeStatus.id = "st-range-status";
  rangeStatus.className = "sw-sr-only";
  rangeStatus.setAttribute("role", "status");
  rangeStatus.setAttribute("aria-live", "polite");
  rangeStatus.setAttribute("aria-atomic", "true");
  q("st-list").before(paging);
  paging.after(rangeStatus);
  function announceTemplateRange() {
    rangeStatus.textContent = "";
    requestAnimationFrame(() => {
      if (modal.open && panel.isConnected && !panel.hidden && !panel.closest("[hidden]"))
        rangeStatus.textContent = range.textContent;
    });
  }
  function restorePagingFocus(control) {
    if (!control.disabled) return;
    const other = control === previous ? next : previous;
    if (other.disabled) q("st-query").focus();
    else other.focus({ preventScroll: true });
  }
  previous.onclick = () => {
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
      render();
    }
    if (previous.disabled) return;
    page = Math.max(0, page - 1);
    render();
    announceTemplateRange();
    q("st-list").scrollTop = 0;
    restorePagingFocus(previous);
  };
  next.onclick = () => {
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
      render();
    }
    if (next.disabled) return;
    page++;
    render();
    announceTemplateRange();
    q("st-list").scrollTop = 0;
    restorePagingFocus(next);
  };
  function filteredRecords() {
    const query = q("st-query").value.normalize("NFKC").trim().toLocaleLowerCase(),
      rows = searchRows
        .filter((entry) => entry.text.includes(query))
        .map((entry) => entry.record);
    return rows;
  }
  function showSelectedPage() {
    const index = filteredRecords().findIndex((record) => record.id === selected);
    page = index < 0 ? 0 : Math.floor(index / pageSize);
    render();
    return index >= 0;
  }
  function render() {
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
    }
    if (!refreshing) q("st-list").setAttribute("aria-busy", "false");
    const rows = filteredRecords();
    page = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
    paging.hidden = rows.length <= pageSize;
    previous.disabled = page === 0;
    next.disabled = (page + 1) * pageSize >= rows.length;
    if (rows.length) {
      const first = (page * pageSize + 1).toLocaleString();
      const last = Math.min((page + 1) * pageSize, rows.length).toLocaleString();
      const total = rows.length.toLocaleString();
      const label = rows.length === 1 ? "template" : "templates";
      range.textContent = `${first}–${last} of ${total} ${label}`;
    } else {
      range.textContent = "No matching templates";
    }
    q("st-list").replaceChildren();
    for (const record of rows.slice(page * pageSize, (page + 1) * pageSize)) {
      const row = make("div");
      row.className = "sw-item";
      row.dataset.templateId = record.id;
      row.append(
        make("strong", record.name),
        make("p", record.description),
        make("small", record.tags.join(" · ")),
      );
      const actions = make("div");
      actions.className = "sw-row";
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", "Actions for template " + record.name);
      for (const [title, fn] of [
        [
          "Preview template",
          async () => {
            await validate(record.document);
            await W.review(record.document, "Apply template: " + record.name);
            status("Review document changes below before applying.");
          },
        ],
        ...(["textiX", "sheetiX"].includes(A.name)
          ? [
              [
                "Duplicate saved template",
                async () => {
                  if (!confirmMetadataDiscard()) return;
                  await validate(record.document);
                  const duplicate = await T.put(
                    A.name,
                    {
                      name: record.name.slice(0, 110) + " copy",
                      description: record.description,
                      tags: record.tags,
                    },
                    record.document,
                  );
                  loadMetadata(duplicate);
                  await refreshAfterMutation(
                    "Template duplicated. Edit its metadata or contents independently; the current document is unchanged.",
                    duplicate,
                  );
                },
              ],
              [
                "Preview extend template",
                async () => {
                  if (!window.SuiteOfficeCatalogue)
                    throw Error("Wait for the office catalogue to load.");
                  const extended = SuiteOfficeCatalogue.extend(
                    A.name,
                    A.snapshot(),
                    record.document,
                  );
                  await validate(extended);
                  await W.review(
                    extended,
                    "Extend with saved template: " + record.name,
                  );
                  status("Review the extension below before applying.");
                },
              ],
              [
                "Edit template content",
                async () => {
                  if (!confirmMetadataDiscard()) return;
                  loadMetadata(record);
                  controls();
                  await validate(record.document);
                  await W.review(
                    record.document,
                    "Edit saved template: " + record.name,
                  );
                  status(
                    "Apply this preview, edit the document in the native editor, then use Update selected template with current content.",
                  );
                },
              ],
            ]
          : []),
        [
          "Edit metadata",
          () => {
            if (!confirmMetadataDiscard()) return;
            loadMetadata(record);
            q("st-update").disabled = false;
            controls();
          },
        ],
        [
          "Export template",
          async () => {
            const url = URL.createObjectURL(
                new Blob([JSON.stringify(T.pack(record), null, 2)], {
                  type: "application/json",
                }),
              ),
              a = make("a");
            a.href = url;
            a.download = A.name + ".template.json";
            try {
              const toDisk = SuiteDiskUI.getDestination?.() === "disk";
              const prepared = await SuiteDiskUI.download(a);
              if (prepared === false)
                throw Error("Could not prepare the template export. Check the Virtual disk status and retry.");
              status(
                toDisk
                  ? "Template export prepared for saving to Virtual disk."
                  : "Template export download started.",
              );
            } finally {
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }
          },
        ],
        [
          "Delete saved template",
          async () => {
            if (
              !window.confirm(
                'Delete saved template "' + record.name + '"?',
              )
            ) {
              status("Template deletion canceled. The saved template is unchanged.");
              return;
            }
            await T.remove(record.id, A.name);
            records = records.filter((item) => item.id !== record.id);
            searchRows = searchRows.filter(
              (entry) => entry.record.id !== record.id,
            );
            if (selected === record.id) {
              selected = null;
              q("st-update").disabled = true;
            }
            render();
            try {
              await refresh();
            } catch (error) {
              status(
                'Deleted "' + record.name +
                  '" successfully, but the template list could not refresh. Use Refresh to reload it. ' +
                  (error?.message || String(error)),
                true,
              );
              return;
            }
            status(
              "Saved template deleted; the current document is unchanged.",
            );
          },
        ],
      ]) {
        const b = make("button", title);
        b.type = "button";
        b.onclick = () => perform(fn);
        actions.append(b);
      }
      row.append(actions);
      q("st-list").append(row);
    }
    if (!rows.length) {
      const empty = make(
        "p",
        records.length
          ? "No templates match this search."
          : "No saved templates yet. Save the current document to create one.",
      );
      q("st-list").append(empty);
      if (records.length && query) {
        const clearSearch = make("button", "Clear template search");
        clearSearch.type = "button";
        clearSearch.onclick = () => {
          clearTimeout(queryAnnouncementTimer);
          queryAnnouncementTimer = 0;
          q("st-query").value = "";
          page = 0;
          render();
          announceTemplateRange();
          q("st-query").focus();
        };
        q("st-list").append(clearSearch);
      }
    }
    controls();
  }
  async function refresh() {
    if (refreshing) return;
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
    }
    const ticket = ++serial;
    const refreshHadFocus = document.activeElement === q("st-refresh");
    refreshing = true;
    controls();
    q("st-list").setAttribute("aria-busy", "true");
    q("st-refresh").disabled = true;
    status("Loading templates…");
    try {
      const values = await T.list(A.name);
      if (ticket !== serial) return;
      records = values;
      searchRows = records.map(searchEntry);
      if (selected && !records.some((record) => record.id === selected)) {
        selected = null;
        q("st-update").disabled = true;
      }
      render();
    } finally {
      if (ticket === serial) {
        q("st-list").setAttribute("aria-busy", "false");
        if (refreshHadFocus && document.activeElement === document.body) {
          q("st-refresh").focus({ preventScroll: true });
        }
      }
      refreshing = false;
      controls();
    }
  }
  async function refreshAfterMutation(successMessage, savedRecord = null) {
    page = 0;
    try {
      await refresh();
      const selectedVisible = selected ? showSelectedPage() : false;
      status(
        successMessage +
          (selected && !selectedVisible
            ? " The current search hides the selected template; clear the search to find it."
            : ""),
      );
    } catch (error) {
      if (savedRecord) {
        records = [
          savedRecord,
          ...records.filter((record) => record.id !== savedRecord.id),
        ];
        searchRows = [
          searchEntry(savedRecord),
          ...searchRows.filter((entry) => entry.record.id !== savedRecord.id),
        ];
        render();
      }
      status(
        successMessage +
          " The change was saved, but the template list could not refresh. Use Refresh to reload it. " +
          (error?.message || String(error)),
        true,
      );
    }
  }
  q("st-save").onclick = () =>
    perform(async () => {
      const document = A.snapshot(),
        metadata = saveDetails();
      await validate(document);
      const savedRecord = await T.put(A.name, metadata, document);
      loadMetadata(savedRecord);
      controls();
      await refreshAfterMutation("Template saved.", savedRecord);
    });
  if (["textiX", "sheetiX"].includes(A.name)) {
    const contentUpdate = make(
      "button",
      "Update selected template with current content",
    );
    contentUpdate.id = "st-update-content";
    contentUpdate.type = "button";
    q("st-update").after(contentUpdate);
    contentUpdate.onclick = () =>
      perform(async () => {
        if (!selected)
          throw Error(
            "Choose Edit metadata on the saved template you want to update.",
          );
        const current = A.snapshot();
        await validate(current);
        await T.edit(selected, A.name, saveDetails(), current);
        await refreshAfterMutation(
          "Selected template content updated from the current document. Other templates are unchanged.",
        );
      });
  }
  q("st-update").onclick = () =>
    perform(async () => {
      if (!selected) throw Error("Choose Edit metadata on a saved template.");
      await T.edit(selected, A.name, saveDetails());
      await refreshAfterMutation("Template metadata updated.");
    });
  q("st-query").oninput = () => {
    page = 0;
    if (queryTimer) clearTimeout(queryTimer);
    clearTimeout(queryAnnouncementTimer);
    q("st-list").setAttribute("aria-busy", "true");
    queryTimer = setTimeout(() => {
      queryTimer = 0;
      render();
    }, 120);
    queryAnnouncementTimer = setTimeout(() => {
      queryAnnouncementTimer = 0;
      announceTemplateRange();
    }, 650);
  };
  document.getElementById("suite-workspace").addEventListener("close", () => {
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
      render();
    }
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    rangeStatus.textContent = "";
  });
  q("st-name").oninput = updateNameCount;
  q("st-description").oninput = updateDescriptionCount;
  q("st-tags").oninput = updateTagCount;
  q("st-refresh").onclick = () => run(refresh);
  q("st-import").onclick = () => q("st-file").click();
  q("st-file").addEventListener("cancel", () => {
    status("Template import canceled. Your current editor and saved templates are unchanged.");
    q("st-import").focus({ preventScroll: true });
  });
  q("st-file").onchange = () =>
    perform(async () => {
      try {
        const file = q("st-file").files[0];
        if (!file) {
          status("Template import canceled. Your current editor and saved templates are unchanged.");
          q("st-import").focus({ preventScroll: true });
          return;
        }
        if (!confirmMetadataDiscard("import a template")) return;
        const value = T.unpack(JSON.parse(await file.text()), A.name);
        await validate(value.document);
        const imported = await T.put(A.name, value, value.document);
        loadMetadata(imported);
        controls();
        await refreshAfterMutation("Template imported.", imported);
      } finally {
        q("st-file").value = "";
      }
    });
  new MutationObserver(() => {
    if (!panel.hidden) run(refresh);
  }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  run(refresh);
})();
