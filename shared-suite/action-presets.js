/* Saved action parameters are data; application still uses native review. */
(function (root) {
  "use strict";
  const errorMessage = error => error?.message || String(error);

  function validate(app, value, actions) {
    if (
      !value ||
      value.format !== "tlal-editing-presets/v1" ||
      value.app !== app ||
      !Array.isArray(value.presets) ||
      value.presets.length > 100
    ) {
      throw Error("Import editing presets for this app (up to 100).");
    }

    const ids = new Set();
    const knownActions = new Set(actions.map((action) => action.id));
    const presets = value.presets.map((preset) => {
      if (
        !preset ||
        typeof preset.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(preset.id) ||
        ids.has(preset.id) ||
        typeof preset.name !== "string" ||
        !preset.name.trim() ||
        preset.name.length > 100 ||
        !knownActions.has(preset.action) ||
        typeof preset.value !== "string" ||
        preset.value.length > 4000
      ) {
        throw Error("Invalid or unavailable editing preset.");
      }

      const action = actions.find((candidate) => candidate.id === preset.action);
      if (
        action.input?.type === "number" &&
        (!preset.value.trim() || !Number.isFinite(Number(preset.value)))
      ) {
        throw Error("Preset requires a finite numeric setting.");
      }
      if (
        action.input?.type === "color" &&
        !/^#[\da-f]{6}$/i.test(preset.value)
      ) {
        throw Error("Preset requires a six-digit hex color.");
      }

      ids.add(preset.id);
      return {
        id: preset.id,
        name: preset.name.trim(),
        action: preset.action,
        value: preset.value,
        includeInSequence: preset.includeInSequence === true,
      };
    });

    return { format: value.format, app, presets };
  }

  function merge(app, before, incoming, actions) {
    const current = validate(app, before, actions);
    const imported = validate(app, incoming, actions);
    const presetsById = new Map(current.presets.map((preset) => [preset.id, preset]));

    for (const preset of imported.presets) presetsById.set(preset.id, preset);

    return validate(
      app,
      { format: current.format, app, presets: [...presetsById.values()] },
      actions,
    );
  }

  async function sequence(app, config, actions, document, apply, validateDocument) {
    const selected = validate(app, config, actions).presets.filter(
      (preset) => preset.includeInSequence,
    );
    if (!selected.length) throw Error("Select at least one preset for the sequence.");

    const copy = (value) => JSON.parse(JSON.stringify(value));
    let result = copy(document);

    for (const [index, preset] of selected.entries()) {
      try {
        const before = copy(result);
        const candidate = await apply(app, preset.action, copy(result), preset.value);
        result = copy(await validateDocument(candidate, before));
      } catch (error) {
        throw Error("Step " + (index + 1) + " (" + preset.name + "): " + errorMessage(error));
      }
    }

    return result;
  }

  const api = { validate, merge, sequence };
  root.SuiteActionPresets = api;
  if (typeof module === "object") module.exports = api;

  if (!root.document || !root.SuiteWorkspaceAdapter || !root.SuiteWorkspace) return;

  const adapter = root.SuiteWorkspaceAdapter;
  const workspace = root.SuiteWorkspace;
  const capabilities = root.SuiteCapabilities;
  const actions = capabilities.actions(adapter.name);
  const storageKey = "suite-action-presets-v1:" + adapter.name;
  const make = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };

  let value = { format: "tlal-editing-presets/v1", app: adapter.name, presets: [] };
  let editing = null;
  let editorBaseline = null;

  const box = make("details");
  box.id = "sp-presets";
  box.append(make("summary", "Saved editing presets"));

  const panel = make("div");
  panel.innerHTML = `
    <p>Save an editing action and its settings for later documents. Preview before applying.</p>
    <div class="sw-row">
      <input id="sp-name" aria-label="Editing preset name" placeholder="Preset name">
      <select id="sp-action" aria-label="Editing preset action"></select>
      <label id="sp-value-label">Setting <input id="sp-value" aria-label="Editing preset value"></label>
    </div>
    <div class="sw-row">
      <button type="button" id="sp-new">New preset</button>
      <button type="button" id="sp-save">Save preset</button>
      <button type="button" id="sp-export">Export presets</button>
      <button type="button" id="sp-import">Import and merge presets</button>
      <input type="file" id="sp-file" accept=".json,application/json" data-disk-label="Editing presets" hidden>
    </div>
    <p>Select presets and order them to preview one combined edit. Each step uses native document validation.</p>
    <button type="button" id="sp-sequence">Preview selected sequence</button>
    <div id="sp-list"></div>
    <p id="sp-status" role="status" aria-live="polite"></p>
  `;
  box.append(panel);
  document.querySelector("#sc-actions").before(box);

  const q = (selector) => box.querySelector(selector);
  const status = (message, isError = false) => {
    const output = q("#sp-status");
    output.classList.toggle("sw-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  };

  async function run(operation) {
    try {
      await operation();
    } catch (error) {
      status(error?.message || String(error), true);
    }
  }

  for (const action of actions) {
    const option = make("option", action.title);
    option.value = action.id;
    q("#sp-action").append(option);
  }

  function updateInput(defaultValue = true) {
    const action = actions.find((candidate) => candidate.id === q("#sp-action").value);
    const label = q("#sp-value-label");
    const input = q("#sp-value");
    label.hidden = !action?.input;
    input.type = action?.input?.type || "text";
    if (defaultValue) input.value = action?.input?.value || "";
    input.setAttribute("aria-label", action?.input?.label || "Editing preset value");
  }

  function editorSnapshot() {
    return JSON.stringify({
      editing,
      name: q("#sp-name").value,
      action: q("#sp-action").value,
      value: q("#sp-value-label").hidden ? "" : q("#sp-value").value,
    });
  }

  function hasEditorChanges() {
    return editorBaseline !== null && editorSnapshot() !== editorBaseline;
  }

  function confirmEditorDiscard(action) {
    if (!hasEditorChanges()) return true;
    if (window.confirm("Discard unsaved preset changes before " + action + "?")) return true;
    status("Change canceled. Your editing preset draft is still open.");
    return false;
  }

  function resetEditor({ confirmDiscard = true } = {}) {
    if (confirmDiscard && !confirmEditorDiscard("starting a new preset")) return false;
    editing = null;
    q("#sp-name").value = "";
    q("#sp-save").textContent = "Save preset";
    updateInput();
    editorBaseline = editorSnapshot();
    return true;
  }

  function persist(next) {
    const checked = validate(adapter.name, next, actions);
    localStorage.setItem(storageKey, JSON.stringify(checked));
    value = checked;
    render();
  }

  function render() {
    const list = q("#sp-list");
    list.replaceChildren();

    for (const [index, preset] of value.presets.entries()) {
      const row = make("div");
      row.className = "sw-item";
      const actionTitle = actions.find((action) => action.id === preset.action)?.title;
      row.append(
        make("strong", preset.name),
        make("p", actionTitle + (preset.value ? " · " + preset.value : "")),
      );

      const controls = make("div");
      controls.className = "sw-row";
      const preview = make("button", "Preview preset");
      const edit = make("button", "Edit preset");
      const remove = make("button", "Delete preset");
      for (const button of [preview, edit, remove]) button.type = "button";

      preview.onclick = () =>
        run(async () => {
          if (adapter.isBusy()) throw Error("Finish the active operation first.");
          const proposed = capabilities.apply(
            adapter.name,
            preset.action,
            adapter.snapshot(),
            preset.value,
          );
          await workspace.review(proposed, preset.name);
          status("Preset preview ready. Review the proposed changes below.");
        });

      edit.onclick = () => {
        if (!confirmEditorDiscard("editing another preset")) return;
        editing = preset.id;
        q("#sp-name").value = preset.name;
        q("#sp-action").value = preset.action;
        updateInput(false);
        q("#sp-value").value = preset.value;
        q("#sp-save").textContent = "Update preset";
        editorBaseline = editorSnapshot();
        q("#sp-name").focus();
      };

      remove.onclick = () =>
        run(() => {
          const discardsDraft = editing === preset.id && hasEditorChanges();
          const warning = discardsDraft ? " Unsaved editor changes will also be discarded." : "";
          if (!window.confirm("Delete saved preset “" + preset.name + "”?" + warning)) {
            status("Preset deletion canceled. The saved preset and editor draft are unchanged.");
            return;
          }
          persist({ ...value, presets: value.presets.filter((item) => item.id !== preset.id) });
          if (editing === preset.id) resetEditor({ confirmDiscard: false });
          status("Preset deleted. Document content is unchanged.");
        });

      const include = make("input");
      include.type = "checkbox";
      include.checked = preset.includeInSequence;
      include.setAttribute("aria-label", "Include " + preset.name + " in sequence");
      include.onchange = () =>
        run(() =>
          persist({
            ...value,
            presets: value.presets.map((item) =>
              item.id === preset.id
                ? { ...item, includeInSequence: include.checked }
                : item,
            ),
          }),
        );
      const includeLabel = make("label", " Include in sequence");
      includeLabel.prepend(include);
      controls.append(includeLabel);

      for (const [title, offset] of [
        ["Move up", -1],
        ["Move down", 1],
      ]) {
        const move = make("button", title);
        move.type = "button";
        move.disabled = index + offset < 0 || index + offset >= value.presets.length;
        move.onclick = () =>
          run(() => {
            const presets = [...value.presets];
            [presets[index], presets[index + offset]] = [
              presets[index + offset],
              presets[index],
            ];
            persist({ ...value, presets });
          });
        controls.append(move);
      }

      controls.append(preview, edit, remove);
      row.append(controls);
      list.append(row);
    }

    if (!value.presets.length) list.textContent = "No saved presets yet.";
  }

  q("#sp-sequence").onclick = () =>
    run(async () => {
      const button = q("#sp-sequence");
      button.disabled = true;
      try {
        if (adapter.isBusy()) throw Error("Finish the active operation first.");
        if (!document.querySelector("#sw-review").hidden) {
          throw Error("Finish or discard the current review before previewing an editing sequence.");
        }
        const before = JSON.parse(JSON.stringify(adapter.snapshot()));
        const baseline = JSON.stringify(before);
        const result = await sequence(
          adapter.name,
          value,
          actions,
          before,
          (...args) => capabilities.apply(...args),
          (candidate, previous) => adapter.validate(candidate, previous),
        );
        if (adapter.isBusy() || JSON.stringify(adapter.snapshot()) !== baseline) {
          throw Error("The document changed while preparing the sequence. Preview again.");
        }
        await workspace.review(result, "Editing sequence");
        status("Sequence validated. Review the combined changes below before applying.");
      } finally {
        button.disabled = false;
      }
    });

  q("#sp-action").onchange = () => updateInput();
  q("#sp-new").onclick = () => resetEditor();
  q("#sp-save").onclick = () =>
    run(() => {
      const preset = {
        id: editing || "preset-" + (crypto.randomUUID?.() || Date.now().toString(36)),
        includeInSequence:
          value.presets.find((item) => item.id === editing)?.includeInSequence === true,
        name: q("#sp-name").value,
        action: q("#sp-action").value,
        value: q("#sp-value-label").hidden ? "" : q("#sp-value").value,
      };
      persist(merge(adapter.name, value, {
        format: value.format,
        app: adapter.name,
        presets: [preset],
      }, actions));
      resetEditor({ confirmDiscard: false });
      status("Preset saved. Use Preview preset to review its effect on this document.");
    });

  q("#sp-export").onclick = () => run(async () => {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = make("a");
    link.href = url;
    link.download = adapter.name + "-editing-presets.json";
    try {
      const toDisk = root.SuiteDiskUI.getDestination?.() === "disk";
      const prepared = await root.SuiteDiskUI.download(link);
      if (prepared === false)
        throw Error("Could not prepare the preset export. Check the Virtual disk status and retry.");
      status(toDisk
        ? "Editing presets prepared for saving to Virtual disk."
        : "Editing presets download started.");
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  });

  q("#sp-import").onclick = () => q("#sp-file").click();
  q("#sp-file").addEventListener("cancel", () => {
    status("Preset import canceled. Saved presets and your editor draft are unchanged.");
    q("#sp-import").focus({ preventScroll: true });
  });
  q("#sp-file").onchange = () =>
    run(async () => {
      try {
        const file = q("#sp-file").files[0];
        if (!file) {
          status("Preset import canceled. Saved presets and your editor draft are unchanged.");
          return;
        }
        if (!confirmEditorDiscard("importing presets")) return;
        const imported = validate(adapter.name, JSON.parse(await file.text()), actions);
        const existingIds = new Set(value.presets.map((preset) => preset.id));
        const replacements = imported.presets.filter((preset) => existingIds.has(preset.id));
        if (replacements.length) {
          const names = replacements.slice(0, 3).map((preset) => preset.name).join(", ");
          const additional = replacements.length > 3
            ? " and " + (replacements.length - 3) + " more"
            : "";
          if (!window.confirm(
            "This import will replace " + replacements.length +
              " saved preset" + (replacements.length === 1 ? "" : "s") +
              ": " + names + additional + ". Continue?",
          )) {
            status("Import canceled. Saved presets and your editor draft are unchanged.");
            return;
          }
        }
        persist(merge(adapter.name, value, imported, actions));
        resetEditor({ confirmDiscard: false });
        status(replacements.length
          ? "Presets imported; " + replacements.length +
            " existing preset" + (replacements.length === 1 ? " was replaced." : "s were replaced.") +
            " The document is unchanged."
          : "Imported presets merged. The document is unchanged.");
      } finally {
        q("#sp-file").value = "";
        q("#sp-import").focus({ preventScroll: true });
      }
    });

  api.current = () => JSON.parse(JSON.stringify(value));

  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) value = validate(adapter.name, JSON.parse(saved), actions);
  } catch (error) {
    status("Saved presets could not be read: " + (error?.message || String(error)), true);
  }

  updateInput();
  editorBaseline = editorSnapshot();
  render();
})(globalThis);
