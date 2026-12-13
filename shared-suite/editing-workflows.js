/* Portable native editing recipes. No commands, scripts or provider calls. */
(function (root) {
  "use strict";

  const format = "tlal-editing-workflows/v1";
  const copy = (value) => JSON.parse(JSON.stringify(value));

  function validate(app, value, actions) {
    if (
      !value ||
      value.format !== format ||
      value.app !== app ||
      !Array.isArray(value.workflows) ||
      value.workflows.length > 50
    ) {
      throw Error("Import an editing workflow library for this app (up to 50 workflows).");
    }

    const ids = new Set();
    const workflows = value.workflows.map((workflow) => {
      if (
        !workflow ||
        typeof workflow.id !== "string" ||
        !/^[\w-]{1,100}$/.test(workflow.id) ||
        ids.has(workflow.id) ||
        typeof workflow.name !== "string" ||
        !workflow.name.trim() ||
        workflow.name.length > 100 ||
        !Array.isArray(workflow.steps) ||
        !workflow.steps.length
      ) {
        throw Error("A workflow needs a unique ID, name and ordered steps.");
      }

      ids.add(workflow.id);
      const config = root.SuiteActionPresets.validate(
        app,
        {
          format: "tlal-editing-presets/v1",
          app,
          presets: workflow.steps,
        },
        actions,
      );

      return {
        id: workflow.id,
        name: workflow.name.trim(),
        steps: config.presets.map((preset) => ({
          ...preset,
          includeInSequence: true,
        })),
      };
    });

    return { format, app, workflows };
  }

  function merge(app, before, incoming, actions) {
    const current = validate(app, before, actions);
    const imported = validate(app, incoming, actions);
    const workflowsById = new Map(current.workflows.map((workflow) => [workflow.id, workflow]));

    for (const workflow of imported.workflows) {
      workflowsById.set(workflow.id, workflow);
    }

    return validate(
      app,
      { format, app, workflows: [...workflowsById.values()] },
      actions,
    );
  }

  function edit(app, library, actions, id, change) {
    const next = validate(app, library, actions);
    const index = next.workflows.findIndex((workflow) => workflow.id === id);
    if (index < 0) throw Error("Workflow no longer exists.");

    const workflow = next.workflows[index];
    if (change.type === "rename") {
      workflow.name = change.name;
    } else if (change.type === "duplicate") {
      next.workflows.splice(index + 1, 0, {
        ...copy(workflow),
        id: change.id,
        name: change.name,
      });
    } else if (change.type === "move") {
      const from = change.index;
      const to = from + change.direction;
      if (
        !Number.isInteger(from) ||
        ![-1, 1].includes(change.direction) ||
        from < 0 ||
        from >= workflow.steps.length ||
        to < 0 ||
        to >= workflow.steps.length
      ) {
        throw Error("Choose a valid step position.");
      }
      [workflow.steps[from], workflow.steps[to]] = [
        workflow.steps[to],
        workflow.steps[from],
      ];
    } else if (change.type === "remove") {
      if (
        !Number.isInteger(change.index) ||
        change.index < 0 ||
        change.index >= workflow.steps.length
      ) {
        throw Error("Choose an existing step.");
      }
      if (workflow.steps.length === 1) throw Error("Keep at least one workflow step.");
      workflow.steps.splice(change.index, 1);
    } else {
      throw Error("Unknown workflow edit.");
    }

    return validate(app, next, actions);
  }

  const api = { validate, merge, edit };
  root.SuiteEditingWorkflows = api;
  if (typeof module === "object") module.exports = api;

  if (!root.document || !root.SuiteActionPresets?.current) return;

  const adapter = root.SuiteWorkspaceAdapter;
  const workspace = root.SuiteWorkspace;
  const capabilities = root.SuiteCapabilities;
  const presets = root.SuiteActionPresets;
  const actions = capabilities.actions(adapter.name);
  const storageKey = "suite-editing-workflows-v1:" + adapter.name;
  let library = { format, app: adapter.name, workflows: [] };
  let running = false;

  const box = document.createElement("details");
  box.id = "ew-library";
  box.innerHTML = `
    <summary>Reusable editing workflows</summary>
    <p>Save the selected presets as a named workflow. Saved steps retain their settings even when presets change. Every run previews the result and saves recovery when applied.</p>
    <div class="sw-row">
      <input id="ew-name" aria-label="Editing workflow name" placeholder="Workflow name">
      <button type="button" id="ew-save">Save selected steps as workflow</button>
      <button type="button" id="ew-export">Export workflows</button>
      <button type="button" id="ew-import">Import and merge workflows</button>
      <input id="ew-file" type="file" accept=".json,application/json" data-disk-label="Native editing workflows" hidden>
    </div>
    <div id="ew-list"></div>
    <p id="ew-status" role="status" aria-live="polite"></p>
    <ol id="ew-report" aria-label="Workflow validation report"></ol>
  `;
  document.querySelector("#sp-presets").before(box);

  const q = (selector) => box.querySelector(selector);
  const make = (tag, text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  };

  function status(message, isError = false) {
    const output = q("#ew-status");
    output.classList.toggle("sw-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  }

  async function run(operation) {
    try {
      await operation();
    } catch (error) {
      status(error?.message || String(error), true);
    }
  }

  function persist(next) {
    const active = document.activeElement;
    const oldRow = active?.closest?.(".sw-item");
    const workflowId = oldRow?.dataset.workflowId;
    const oldIndex = library.workflows.findIndex((item) => item.id === workflowId);
    const actionLabel = active?.getAttribute?.("aria-label") || active?.textContent?.trim();
    const controlId = active?.id;
    const checked = validate(adapter.name, next, actions);
    localStorage.setItem(storageKey, JSON.stringify(checked));
    library = checked;
    render();
    if (workflowId) {
      const rows = [...q("#ew-list").children];
      const row = rows.find((item) => item.dataset.workflowId === workflowId) ||
        rows[Math.min(Math.max(oldIndex, 0), rows.length - 1)];
      const target = row && [...row.querySelectorAll("button")].find((button) =>
        (button.getAttribute("aria-label") || button.textContent.trim()) === actionLabel,
      );
      (target || row?.querySelector("button") || q("#ew-save"))?.focus({
        preventScroll: true,
      });
    } else if (controlId) {
      q("#" + controlId)?.focus({ preventScroll: true });
    }
  }

  function selectedSteps() {
    const steps = presets.current().presets.filter((preset) => preset.includeInSequence);
    if (!steps.length) throw Error("Select presets under Saved editing presets first.");
    return copy(steps);
  }

  function newWorkflowId() {
    const randomId = root.crypto?.randomUUID?.();
    const fallbackId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    return "workflow-" + (randomId || fallbackId);
  }

  async function preview(workflow) {
    if (running) throw Error("Wait for the current workflow preview.");
    if (adapter.isBusy()) throw Error("Finish the active operation first.");
    if (!document.querySelector("#sw-review").hidden) {
      throw Error("Finish or discard the current review before previewing a workflow.");
    }

    running = true;
    try {
      const baseline = JSON.stringify(adapter.snapshot());
      const config = {
        format: "tlal-editing-presets/v1",
        app: adapter.name,
        presets: workflow.steps,
      };
      q("#ew-report").replaceChildren();
      status(
        "Validating " + workflow.steps.length +
          " step" + (workflow.steps.length === 1 ? "…" : "s…"),
      );
      let stepIndex = 0;
      const result = await presets.sequence(
        adapter.name,
        config,
        actions,
        JSON.parse(baseline),
        (...args) => capabilities.apply(...args),
        async (candidate, before) => {
          const index = stepIndex++;
          const normalized = await adapter.validate(candidate, before);
          const changedCount = root.SuiteWorkspaceCore.diff(before, normalized).length;
          const noChange = changedCount ? "" : " (no change)";
          const report = make(
            "li",
            (index + 1) + ". " + workflow.steps[index].name +
              " — " + changedCount + " changed " +
              (changedCount === 1 ? "field" : "fields") + noChange,
          );
          q("#ew-report").append(report);
          return normalized;
        },
      );

      if (adapter.isBusy() || JSON.stringify(adapter.snapshot()) !== baseline) {
        throw Error("Document changed during validation. Preview the workflow again.");
      }
      if (!root.SuiteWorkspaceCore.diff(JSON.parse(baseline), result).length) {
        status("Workflow validated; no document changes.");
        return;
      }

      await workspace.review(result, workflow.name);
      status(
        "Validated " + workflow.steps.length +
          " steps. Review the combined result below; the document is unchanged.",
      );
    } finally {
      running = false;
    }
  }

  function render() {
    const list = q("#ew-list");
    list.replaceChildren();

    for (const workflow of library.workflows) {
      const row = make("div", "");
      row.className = "sw-item";
      row.dataset.workflowId = workflow.id;
      const stepSummary = workflow.steps
        .map((step, index) => (index + 1) + ". " + step.name)
        .join(" → ");
      row.append(make("strong", workflow.name), make("p", stepSummary));

      const controls = make("div", "");
      controls.className = "sw-row";
      const actionsForWorkflow = [
        ["Preview workflow", () => preview(copy(workflow))],
        ["Replace steps with current selection", () => {
          if (!window.confirm(
            'Replace the saved steps in “' + workflow.name +
              '” with the current preset selection? This cannot be undone.',
          )) {
            status("Workflow update canceled. Its saved steps are unchanged.");
            return;
          }
          persist({
            ...library,
            workflows: library.workflows.map((item) =>
              item.id === workflow.id
                ? { ...item, steps: selectedSteps() }
                : item,
            ),
          });
          status("Workflow steps updated; document unchanged.");
        }],
        ["Delete workflow", () => {
          if (!window.confirm(
            'Delete the saved workflow “' + workflow.name + '”? This cannot be undone.',
          )) {
            status("Workflow deletion canceled. The saved workflow is unchanged.");
            return;
          }
          persist({
            ...library,
            workflows: library.workflows.filter((item) => item.id !== workflow.id),
          });
          status("Workflow deleted; document unchanged.");
        }],
      ];

      for (const [label, operation] of actionsForWorkflow) {
        const button = make("button", label);
        button.type = "button";
        button.onclick = () => run(operation);
        controls.append(button);
      }

      const name = make("input", "");
      name.value = workflow.name;
      name.maxLength = 100;
      name.setAttribute("aria-label", "Name for " + workflow.name);
      controls.prepend(name);

      const editActions = [
        ["Rename workflow", () => ({ type: "rename", name: name.value })],
        ["Duplicate workflow", () => ({
          type: "duplicate",
          id: newWorkflowId(),
          name: name.value.trim().slice(0, 95) + " copy",
        })],
      ];
      for (const [label, createChange] of editActions) {
        const button = make("button", label);
        button.type = "button";
        button.onclick = () => run(() => {
          persist(edit(adapter.name, library, actions, workflow.id, createChange()));
          status("Workflow saved; document unchanged.");
        });
        controls.append(button);
      }

      const steps = make("ol", "");
      steps.setAttribute("aria-label", "Steps for " + workflow.name);
      workflow.steps.forEach((step, index) => {
        const item = make("li", "");
        const description = step.value || "Default settings";
        item.append(make("span", step.name + " · " + step.action + " · " + description));

        const stepActions = [
          ["Move up", "move", -1, index === 0],
          ["Move down", "move", 1, index === workflow.steps.length - 1],
          ["Remove step", "remove", 0, workflow.steps.length === 1],
        ];
        for (const [label, type, direction, disabled] of stepActions) {
          const button = make("button", label);
          button.type = "button";
          button.disabled = disabled;
          button.setAttribute("aria-label", label + " " + step.name);
          button.onclick = () => run(() => {
            persist(edit(adapter.name, library, actions, workflow.id, {
              type,
              index,
              direction,
            }));
            status("Workflow steps saved; preview again before applying.");
          });
          item.append(button);
        }
        steps.append(item);
      });

      row.append(controls, steps);
      list.append(row);
    }

    if (!library.workflows.length) list.textContent = "No saved workflows yet.";
  }

  q("#ew-save").onclick = () => run(() => {
    persist({
      ...library,
      workflows: [
        ...library.workflows,
        {
          id: newWorkflowId(),
          name: q("#ew-name").value,
          steps: selectedSteps(),
        },
      ],
    });
    q("#ew-name").value = "";
    status("Workflow saved independently of the source presets.");
  });

  q("#ew-export").onclick = () => run(async () => {
    const blob = new Blob([JSON.stringify(library, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = adapter.name + "-editing-workflows.json";
    try {
      const toDisk = root.SuiteDiskUI.getDestination?.() === "disk";
      const prepared = await root.SuiteDiskUI.download(link);
      if (prepared === false)
        throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
      status(toDisk
        ? "Editing workflows prepared for saving to Virtual disk."
        : "Editing workflows download started.");
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  });

  q("#ew-import").onclick = () => q("#ew-file").click();
  q("#ew-file").addEventListener("cancel", () => {
    status("Workflow import canceled. Saved workflows are unchanged.");
    q("#ew-import").focus({ preventScroll: true });
  });
  q("#ew-file").onchange = () => run(async () => {
    try {
      const file = q("#ew-file").files[0];
      if (!file) {
        status("Workflow import canceled. Saved workflows are unchanged.");
        return;
      }
      const imported = validate(adapter.name, JSON.parse(await file.text()), actions);
      const existingIds = new Set(library.workflows.map((workflow) => workflow.id));
      const replacements = imported.workflows.filter((workflow) => existingIds.has(workflow.id));
      const replacementNames = replacements
        .slice(0, 3)
        .map((workflow) => workflow.name)
        .join(", ");
      const additionalNames = replacements.length > 3
        ? " and " + (replacements.length - 3) + " more"
        : "";
      if (replacements.length && !window.confirm(
        "This import will replace " + replacements.length +
          " saved workflow" + (replacements.length === 1 ? "" : "s") +
          ": " + replacementNames + additionalNames + ". Continue?",
      )) {
        status("Import canceled. Saved workflows are unchanged.");
        return;
      }
      persist(merge(adapter.name, library, imported, actions));
      status(replacements.length
        ? "Workflow library merged; " + replacements.length +
          " existing workflow" +
          (replacements.length === 1 ? " was replaced." : "s were replaced.") +
          " Updated: " + replacementNames + additionalNames + "." +
          " The document is unchanged."
        : "Workflow library merged; document unchanged.");
    } finally {
      q("#ew-file").value = "";
      q("#ew-import").focus({ preventScroll: true });
    }
  });

  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) library = validate(adapter.name, JSON.parse(saved), actions);
  } catch (error) {
    status(
      "Saved workflows could not be read: " + (error?.message || String(error)),
      true,
    );
  }

  render();
})(globalThis);
