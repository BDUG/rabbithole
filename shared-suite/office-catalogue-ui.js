(function () {
  "use strict";
  const A = window.SuiteWorkspaceAdapter,
    W = window.SuiteWorkspace,
    T = window.SuiteTemplates,
    C = window.SuiteOfficeCatalogue;
  if (!A || !W || !T || !["textiX", "sheetiX"].includes(A.name)) return;
  const catalog = A.name === "textiX" ? TextixCatalogue : SheetixCatalogue,
    host = document.querySelector("#sw-templates"),
    make = (tag, text) => {
      const e = document.createElement(tag);
      if (text !== undefined) e.textContent = text;
      return e;
    };
  let custom = [],
    selected = null,
    busy = false,
    view = "saved",
    opened = false,
    queryTimer = 0,
    queryAnnouncementTimer = 0;
  const section = make("section");
  const workspaceDialog = document.getElementById("suite-workspace");
  section.id = "office-catalogue";
  section.setAttribute("aria-labelledby", "oc-title");
  section.innerHTML = `
    <h3 id="oc-title"></h3>
    <p>Built-ins contain editable placeholders or illustrative values. Replace or extend through native preview. Layouts restyle existing content. Save editable copies and keep your own variants.</p>
    <label>Find a starting point
      <input id="oc-query" type="search" placeholder="Search templates and layouts">
    </label>
    <div id="oc-templates" class="sw-list"></div>
    <h3>Layout catalogue</h3>
    <div id="oc-layouts" class="sw-list"></div>
    <details id="oc-editor">
      <summary>Edit or extend a layout</summary>
      <label>Layout name<input id="oc-name" maxlength="120"></label>
      <label>Description
        <input id="oc-description" maxlength="4000" aria-describedby="oc-description-count">
      </label>
      <small id="oc-description-count">0 / 4,000 characters</small>
      <div id="oc-fields" class="sw-row"></div>
      <div class="sw-row">
        <button id="oc-preview">Preview layout on current content</button>
        <button id="oc-save">Save as new layout</button>
        <button id="oc-update" disabled>Update selected saved layout</button>
        <button id="oc-export">Export layout</button>
        <button id="oc-import">Import layout</button>
        <input id="oc-file" type="file" accept=".json,application/json" data-disk-label="Office layout" hidden>
      </div>
    </details>
    <p id="oc-dirty" role="status" aria-live="polite"></p>
    <p id="oc-status" role="status"></p>
  `;
  section.querySelector("#oc-title").textContent =
    A.name + " catalogue · templates & layouts";
  host.prepend(section);
  const q = (id) => section.querySelector("#" + id),
    status = (text, isError = false) => {
      const output = q("oc-status");
      output.textContent = text;
      output.classList.toggle("oc-error", isError);
    };
  const waitingMessage = "A catalogue action is already running. Wait for it to finish.";
  let editorBaseline = null;
  const fields = [
    "accent",
    "textColor",
    "headerFill",
    "headerText",
    "bandFill",
    ...(A.name === "textiX" ? ["fontFamily", "fontSize", "lineHeight"] : []),
  ];
  for (const key of fields) {
    const label = make(
        "label",
        {
          accent: A.name === "sheetiX" ? "Formula accent" : "Heading accent",
          textColor: "Body text",
          headerFill: "Header fill",
          headerText: "Header text",
          bandFill: "Alternating rows",
          fontFamily: "Font family",
          fontSize: "Body size",
          lineHeight: "Line height",
        }[key],
      ),
      input = key === "fontFamily" ? make("select") : make("input");
    input.id = "oc-" + key;
    if (key === "fontFamily")
      for (const font of ["Arial", "Georgia", "Verdana", "Courier New"]) {
        const option = make("option", font);
        option.value = font;
        input.append(option);
      }
    else {
      input.type = ["fontSize", "lineHeight"].includes(key)
        ? "number"
        : "color";
      if (key === "lineHeight") {
        input.step = ".1";
        input.min = "1.1";
        input.max = "2";
      }
      if (key === "fontSize") {
        input.min = "12";
        input.max = "24";
      }
    }
    label.append(input);
    q("oc-fields").append(label);
  }
  const savedPanel = make("section");
  savedPanel.id = "oc-saved-templates";
  for (const node of [...host.childNodes])
    if (node !== section) savedPanel.append(node);
  host.append(savedPanel);
  const layoutPanel = make("section");
  layoutPanel.id = "oc-layout-panel";
  const layoutHeading = q("oc-layouts").previousElementSibling;
  layoutPanel.append(layoutHeading, q("oc-layouts"), q("oc-editor"));
  section.append(layoutPanel);
  const tabs = make("div");
  tabs.className = "oc-tabs";
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Office catalogue views");
  const panels = {
    templates: q("oc-templates"),
    layouts: layoutPanel,
    saved: savedPanel,
  };
  const viewButtons = {};
  for (const [id, label] of [
    ["templates", "Built-in templates"],
    ["layouts", "Layouts"],
    ["saved", "My templates"],
  ]) {
    const button = make("button", label);
    button.type = "button";
    button.id = "oc-tab-" + id;
    button.dataset.officeView = id;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", panels[id].id);
    panels[id].setAttribute("role", "tabpanel");
    panels[id].setAttribute("aria-labelledby", button.id);
    button.onclick = () => setView(id);
    viewButtons[id] = button;
    tabs.append(button);
  }
  const count = make("p");
  count.id = "oc-count";
  const searchStatus = make("p");
  searchStatus.id = "oc-search-status";
  searchStatus.className = "sw-sr-only";
  searchStatus.setAttribute("role", "status");
  searchStatus.setAttribute("aria-live", "polite");
  searchStatus.setAttribute("aria-atomic", "true");
  q("oc-query").closest("label").before(tabs);
  tabs.after(count, searchStatus);
  function announceSearchResults() {
    searchStatus.textContent = "";
    requestAnimationFrame(() => {
      if (
        view !== "saved" &&
        workspaceDialog?.open &&
        section.isConnected &&
        !section.closest("[hidden]")
      )
        searchStatus.textContent = count.textContent;
    });
  }
  tabs.onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = Object.keys(panels),
      index = ids.indexOf(view),
      next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? ids.length - 1
            : (index + (event.key === "ArrowLeft" ? -1 : 1) + ids.length) %
              ids.length;
    setView(ids[next]);
    viewButtons[ids[next]].focus();
  };
  function setView(id) {
    if (id === "saved") {
      clearTimeout(queryTimer);
      clearTimeout(queryAnnouncementTimer);
      queryTimer = 0;
      queryAnnouncementTimer = 0;
      searchStatus.textContent = "";
    }
    view = id;
    for (const key of Object.keys(panels)) {
      panels[key].hidden = key !== id;
      viewButtons[key].setAttribute("aria-selected", String(key === id));
      viewButtons[key].tabIndex = key === id ? 0 : -1;
    }
    q("oc-query").closest("label").hidden = id === "saved";
    updateCount();
    status(
      {
        templates:
          "Choose a template to preview replacing or extending the current content.",
        layouts:
          "Edit a layout, then preview its styling on the current content.",
        saved:
          "Manage your saved variants. Previews require review before application.",
      }[id],
    );
  }
  function updateCount() {
    if (view === "saved") {
      count.textContent =
        "Your editable native templates · save, extend, duplicate or update contents";
      return;
    }

    const query = q("oc-query").value.trim();
    const itemCount =
      view === "templates"
        ? q("oc-templates").querySelectorAll("[data-office-template]").length
        : q("oc-layouts").querySelectorAll("[data-office-layout]").length;
    const itemLabel = view === "templates" ? "built-in template" : "layout";
    count.textContent =
      itemCount.toLocaleString() + " " + itemLabel + (itemCount === 1 ? "" : "s") +
      (view === "layouts" ? " · built-ins and saved variants" : "") +
      (query ? ` matching “${query}”` : "");
  }
  function controls() {
    for (const control of section.querySelectorAll("button, input, select, textarea")) {
      control.disabled = busy;
    }
    q("oc-update").disabled = busy || !selected;
  }
  async function run(fn, successMessage = "Catalogue action complete.") {
    if (busy) {
      status(waitingMessage);
      return;
    }
    const origin = section.contains(document.activeElement)
      ? document.activeElement
      : null;
    busy = true;
    section.setAttribute("aria-busy", "true");
    controls();
    status("Working…");
    try {
      await fn();
    } catch (e) {
      status(e?.message || String(e), true);
    } finally {
      busy = false;
      section.removeAttribute("aria-busy");
      controls();
      if (["Working…", waitingMessage].includes(q("oc-status").textContent)) {
        status(successMessage);
      }
      if (origin && document.activeElement === document.body) {
        const isUsable = (target) =>
          target?.isConnected &&
          !target.disabled &&
          target.getClientRects().length > 0 &&
          !target.closest("[inert]");
        const panel = panels[view];
        const fallback = [
          ...(panel?.querySelectorAll(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
          ) || []),
        ].find(isUsable) || viewButtons[view];
        const target = isUsable(origin) ? origin : fallback;
        if (isUsable(target)) {
          if (target === origin) target.focus({ preventScroll: true });
          else target.focus();
        }
      }
    }
  }
  function choose(record, editable = false, reveal = true) {
    if (!confirmEditorDiscard("replace the current layout draft")) {
      status("Layout selection canceled. Your current draft is unchanged.");
      return false;
    }
    selected = editable ? record.id : null;
    q("oc-name").value = record.name;
    q("oc-description").value = record.description || "";
    updateDescriptionCount();
    for (const key of fields) q("oc-" + key).value = record.properties[key];
    editorBaseline = editorSnapshot();
    updateEditorState();
    q("oc-editor").open = true;
    if (reveal) {
      setView("layouts");
      q("oc-editor").scrollIntoView({ block: "nearest" });
    }
    controls();
    status(
      editable
        ? "Editing a saved layout. Preview or save an update."
        : "Built-in layout selected. Edit it and save a new variant.",
    );
    return true;
  }
  function editorSnapshot() {
    return JSON.stringify({
      name: q("oc-name").value,
      description: q("oc-description").value,
      properties: Object.fromEntries(fields.map((key) => [key, q("oc-" + key).value])),
    });
  }
  function hasEditorChanges() {
    return editorBaseline !== null && editorSnapshot() !== editorBaseline;
  }
  function updateEditorState() {
    q("oc-dirty").textContent = hasEditorChanges()
      ? "Unsaved layout changes. Save, or review the layout before applying it."
      : "";
  }
  function confirmEditorDiscard(action) {
    return !hasEditorChanges() || window.confirm("Discard unsaved layout changes to " + action + "?");
  }
  window.addEventListener("beforeunload", (event) => {
    if (!hasEditorChanges()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  function properties() {
    return C.layout(A.name, {
      format: "suite-office-layout/v1",
      tool: A.name,
      properties: Object.fromEntries(
        fields.map((key) => [
          key,
          ["fontSize", "lineHeight"].includes(key)
            ? Number(q("oc-" + key).value)
            : q("oc-" + key).value,
        ]),
      ),
    });
  }
  function metadata() {
    return {
      name: q("oc-name").value,
      description: q("oc-description").value,
      tags: ["layout", A.name],
    };
  }
  function updateDescriptionCount() {
    const length = q("oc-description").value.length;
    q("oc-description-count").textContent =
      length.toLocaleString() + " / 4,000 characters";
  }
  async function refresh() {
    custom = await T.list("layout:" + A.name);
    render();
  }
  function action(label, fn, successMessage) {
    const b = make("button", label);
    b.type = "button";
    b.onclick = () => run(fn, successMessage);
    return b;
  }
  const normalizeSearch = (value) =>
    String(value ?? "").normalize("NFKC").toLocaleLowerCase();
  function appendEmptyState(list, message, canClearSearch) {
    const empty = make("p", message);
    empty.dataset.empty = "true";
    list.append(empty);
    if (!canClearSearch) return;
    const clearSearch = make("button", "Clear search");
    clearSearch.type = "button";
    clearSearch.onclick = () => {
      clearTimeout(queryAnnouncementTimer);
      queryAnnouncementTimer = 0;
      q("oc-query").value = "";
      render();
      announceSearchResults();
      q("oc-query").focus();
    };
    list.append(clearSearch);
  }
  function render() {
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = 0;
    }
    q("oc-templates").setAttribute("aria-busy", "false");
    q("oc-layouts").setAttribute("aria-busy", "false");
    const query = normalizeSearch(q("oc-query").value.trim()),
      matches = (r) =>
        normalizeSearch([r.name, r.description, ...(r.tags || [])].join(" "))
          .includes(query);
    q("oc-templates").replaceChildren();
    for (const item of catalog.templates.filter(matches)) {
      const row = make("article");
      row.className = "sw-item";
      row.dataset.officeTemplate = item.id;
      row.append(make("strong", item.name), make("p", item.description));
      const bar = make("div");
      bar.className = "sw-row";
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", "Actions for template " + item.name);
      bar.append(
        action("Preview replace", () =>
          W.review(catalog.create(item.id), "Replace with " + item.name),
          "Review flow finished. Check the review panel for its result.",
        ),
        action("Preview extend", () =>
          W.review(
            C.extend(A.name, A.snapshot(), catalog.create(item.id)),
            "Extend with " + item.name,
          ),
          "Review flow finished. Check the review panel for its result.",
        ),
        action("Save editable copy", async () => {
          const document = catalog.create(item.id);
          await A.validate(SuiteWorkspaceCore.copy(document), A.snapshot());
          await T.put(
            A.name,
            {
              name: item.name + " copy",
              description: item.description,
              tags: item.tags,
            },
            document,
          );
          documentRefresh();
          setView("saved");
          status(
            "Editable template copy saved in My templates. Preview it, edit the native document and update its saved contents.",
          );
        }),
      );
      row.append(bar);
      q("oc-templates").append(row);
    }
    if (!q("oc-templates").children.length) {
      appendEmptyState(
        q("oc-templates"),
        query
          ? "No templates match this search. Clear it or open My templates."
          : "No templates are available. Open My templates or import a template.",
        Boolean(query),
      );
    }
    q("oc-layouts").replaceChildren();
    for (const item of [
      ...catalog.layouts.map((r) => ({ ...r, builtin: true })),
      ...custom.map((r) => ({ ...r, properties: r.document.properties })),
    ].filter(matches)) {
      const row = make("article");
      row.className = "sw-item";
      row.dataset.officeLayout = item.id;
      row.append(
        make("strong", item.name + (item.builtin ? " · built-in" : " · saved")),
        make("p", item.description),
      );
      const actions = make("div");
      actions.className = "sw-row";
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", "Actions for layout " + item.name);
      actions.append(action("Edit layout", () => choose(item, !item.builtin)));
      if (!item.builtin)
        actions.append(
          action("Delete saved layout", async () => {
            const deletingSelection = selected === item.id;
            const draftNote = deletingSelection
              ? " Its current editor values will remain as an unsaved draft."
              : "";
            if (
              !window.confirm(
                `Delete “${item.name}”? This saved layout cannot be restored from here.${draftNote}`,
              )
            ) {
              status("Saved layout kept.");
              return;
            }
            await T.remove(item.id, "layout:" + A.name);
            if (deletingSelection) {
              selected = null;
              editorBaseline = "";
              updateEditorState();
            }
            await refresh();
            status(
              deletingSelection
                ? "Saved layout removed. Its settings remain as an unsaved draft; current content is unchanged."
                : "Saved layout removed. Current content is unchanged.",
            );
          }),
        );
      row.append(actions);
      q("oc-layouts").append(row);
    }
    if (!q("oc-layouts").children.length) {
      appendEmptyState(
        q("oc-layouts"),
        query
          ? "No layouts match this search. Clear it or import a layout."
          : "No layouts are available. Import a layout to get started.",
        Boolean(query),
      );
    }
    updateCount();
  }
  function documentRefresh() {
    document.querySelector("#st-refresh").click();
  }
  q("oc-query").oninput = () => {
    if (queryTimer) clearTimeout(queryTimer);
    clearTimeout(queryAnnouncementTimer);
    q("oc-templates").setAttribute("aria-busy", "true");
    q("oc-layouts").setAttribute("aria-busy", "true");
    queryTimer = setTimeout(() => {
      queryTimer = 0;
      render();
    }, 120);
    queryAnnouncementTimer = setTimeout(() => {
      queryAnnouncementTimer = 0;
      announceSearchResults();
    }, 650);
  };
  document.getElementById("suite-workspace").addEventListener("close", () => {
    clearTimeout(queryTimer);
    clearTimeout(queryAnnouncementTimer);
    queryTimer = 0;
    queryAnnouncementTimer = 0;
  });
  q("oc-description").oninput = updateDescriptionCount;
  for (const id of ["oc-name", "oc-description", ...fields.map((key) => "oc-" + key)]) {
    q(id).addEventListener("input", updateEditorState);
    q(id).addEventListener("change", updateEditorState);
  }
  q("oc-preview").onclick = () =>
    run(() =>
      W.review(
        C.applyLayout(A.name, A.snapshot(), properties().properties),
        "Apply layout: " + q("oc-name").value,
      ),
      "Review flow finished. Check the review panel for its result.",
    );
  q("oc-save").onclick = () =>
    run(async () => {
      const doc = properties();
      await T.put("layout:" + A.name, metadata(), doc);
      selected = null;
      editorBaseline = editorSnapshot();
      updateEditorState();
      await refresh();
      status(
        "New layout saved. Current content is unchanged until reviewed application.",
      );
    });
  q("oc-update").onclick = () =>
    run(async () => {
      if (!selected) throw Error("Choose a saved layout.");
      await T.edit(selected, "layout:" + A.name, metadata(), properties());
      editorBaseline = editorSnapshot();
      updateEditorState();
      await refresh();
      status("Saved layout updated.");
    });
  q("oc-export").onclick = () =>
    run(async () => {
      const packet = { ...properties(), ...T.metadata(metadata()) },
        url = URL.createObjectURL(
          new Blob([JSON.stringify(packet, null, 2)], {
            type: "application/json",
          }),
        ),
        a = make("a");
      a.href = url;
      a.download = A.name + ".layout.json";
      try {
        const toDisk = SuiteDiskUI.getDestination?.() === "disk";
        const prepared = await SuiteDiskUI.download(a);
        if (prepared === false)
          throw Error("Could not prepare this layout export. Check the Virtual disk status and retry.");
        status(toDisk
          ? "Layout prepared for saving to Virtual disk."
          : "Layout download started.");
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    });
  q("oc-import").onclick = () => q("oc-file").click();
  q("oc-file").addEventListener("cancel", () => {
    status("Layout import canceled. Your current layout draft is unchanged.");
    q("oc-import").focus({ preventScroll: true });
  });
  q("oc-file").onchange = () =>
    run(async () => {
      try {
        const file = q("oc-file").files[0];
        if (!file) {
          status("Layout import canceled. Your current layout draft is unchanged.");
          q("oc-import").focus({ preventScroll: true });
          return;
        }
        if (file.size > 64000) throw Error("Choose a layout JSON under 64 KB.");
        const raw = JSON.parse(await file.text()),
          doc = C.layout(A.name, raw),
          meta = T.metadata(raw);
        if (!choose({ ...meta, properties: doc.properties })) {
          status("Import canceled. Your current layout draft is unchanged.");
          return;
        }
        status(
          "Layout imported into the editor. Save a new variant or preview it; no document changed.",
        );
      } finally {
        q("oc-file").value = "";
      }
    });
  const open = make("button", "Templates & layouts");
  open.id = "office-catalogue-open";
  open.type = "button";
  open.onclick = () => {
    if (!opened) {
      setView("templates");
      opened = true;
    }
    W.open("templates");
    run(refresh, "Catalogue refreshed.");
  };
  (
    document.querySelector("#suite-tools") || document.querySelector("header")
  ).append(open);
  choose(catalog.layouts[0], false, false);
  q("oc-editor").open = false;
  document
    .querySelector(".sw-tabs [data-panel=templates]")
    ?.addEventListener("click", () => setView("saved"));
  setView("saved");
  run(refresh);
})();
