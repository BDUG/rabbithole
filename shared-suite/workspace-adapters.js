/* Preserve native documents rather than treating every AI proposal as a backup. */
(function () {
  "use strict";
  const agentAdapter = window.SuiteAgentAdapter;
  const workspaceCore = SuiteWorkspaceCore;
  const path = location.pathname;
  const beforeRestore = (...args) => agentAdapter?.beforeApply?.(...args);
  let adapter;

  if (path.includes("/codeiX/")) {
    adapter = {
      name: "codeiX",
      schema: {
        description:
          "Native CodeixProject document: {version,name,files:[{path,content}]}.",
      },
      snapshot: () => workspaceCore.copy(project),
      validate: (value) => CodeixProject.validate(value),
      restore: (value) => {
        window.CodeixDisconnectWorkspace?.();
        checkpoint();
        project = value;
        active = project.files[0]?.path || null;
        tabs = active ? [active] : [];
        save();
        render();
      },
    };
  } else if (!agentAdapter) {
    return;
  } else if (agentAdapter.name === "photiX") {
    adapter = {
      name: agentAdapter.name,
      schema: agentAdapter.schema,
      snapshot: () => workspaceCore.copy(agentAdapter.snapshot()),
      validate: async (value) => {
        const checked = PhotiXModel.validate(value),
          image = await decode(checked.image);
        if (image.width !== checked.width || image.height !== checked.height)
          throw Error("Project image dimensions do not match its document.");
        return checked;
      },
      beforeRestore,
      restore: (...args) => agentAdapter.restore(...args),
    };
  } else if (agentAdapter.name === "vidiX") {
    adapter = {
      name: agentAdapter.name,
      schema: {
        description:
          "Native vidiX backup: {project,assets}; includes embedded media.",
      },
      snapshot: () => workspaceCore.copy(snapshot()),
      validate: readBundle,
      beforeRestore,
      restore: (value) => {
        checkpoint();
        restore(value);
      },
    };
  } else if (agentAdapter.name === "reportiX") {
    adapter = {
      name: agentAdapter.name,
      schema: {
        description:
          "Complete reportiX research: query, brief, source library, selected IDs, report, evidence, research log and settings.",
      },
      snapshot: () => {
        form();
        return workspaceCore.copy(state);
      },
      validate: validateState,
      beforeRestore,
      restore: (value) => {
        state = value;
        inputs();
        save();
        renderSources();
        renderLog();
        renderReport();
      },
    };
  } else {
    adapter = {
      name: agentAdapter.name,
      schema: agentAdapter.nativeSchema || agentAdapter.schema,
      snapshot: () =>
        workspaceCore.copy(
          (agentAdapter.nativeSnapshot || agentAdapter.snapshot).call(agentAdapter),
        ),
      validate: async (value, before) =>
        (agentAdapter.validateImport || agentAdapter.validate).call(
          agentAdapter,
          value,
          before,
        ),
      beforeRestore,
      restore: (...args) => agentAdapter.restore(...args),
    };
  }

  const busyCheck = () =>
    agentAdapter?.isBusy?.() ||
    (typeof busy !== "undefined" && !!busy) ||
    (typeof gesture !== "undefined" && !!gesture) ||
    (typeof controller !== "undefined" && !!controller) ||
    (typeof preparing !== "undefined" && !!preparing) ||
    !!document.querySelector("#sai-send:disabled,#send:disabled");
  adapter.isBusy = busyCheck;
  window.SuiteWorkspaceAdapter = adapter;
})();
