(function () {
  "use strict";
  const A = window.SuiteWorkspaceAdapter;
  const W = window.SuiteWorkspace;
  if (!A || !W) return;

  let working = false;
  let dialogOrigin = null;
  let zipPromise;
  const base = new URL("../", document.currentScript.src);
  const translate = (source, fallback = source) =>
    window.TLALI18N?.t(source, fallback) ?? fallback;
  const make = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const launch = document.querySelector("#suite-project-zip-open") ||
    make("button", translate("Project ZIP"));
  launch.type = "button";
  launch.id = "suite-project-zip-open";
  launch.title = translate("Import or export a complete native project");
  launch.setAttribute("aria-haspopup", "dialog");
  launch.setAttribute("aria-controls", "suite-project-zip");
  if (!launch.isConnected) document.querySelector("header")?.append(launch);

  const dialog = make("dialog");
  dialog.id = "suite-project-zip";
  dialog.className = "sai-dialog";
  dialog.setAttribute("aria-labelledby", "pz-title");
  dialog.innerHTML = `
    <div class="sw-head">
      <h2 id="pz-title"></h2>
      <button type="button" id="pz-close" aria-label="Close project ZIP">×</button>
    </div>
    <p>Save the complete native document, including embedded media. Import into this same app and review before replacing its current project.</p>
    <p>Provider settings, chat history, app preferences, separate virtual-disk files and server workspace files are excluded. External references remain references.</p>
    <p id="pz-size-note">Packages support up to 50 MiB, subject to native app limits.</p>
    <label>Destination
      <select id="pz-destination">
        <option value="computer">Computer</option>
        <option value="disk">Virtual disk</option>
      </select>
    </label>
    <div class="sw-row">
      <button type="button" class="primary" id="pz-export">Export project ZIP</button>
      <button type="button" id="pz-import">Import project ZIP</button>
      <input id="pz-file" type="file" accept=".zip,application/zip" data-disk-label="Project ZIP" hidden>
    </div>
    <progress id="pz-progress" max="100" value="0" aria-label="Project ZIP creation progress" hidden></progress>
    <p id="pz-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(dialog);
  const q = (selector) => dialog.querySelector(selector);
  q("#pz-title").textContent = translate("Project ZIP") + " · " + A.name;
  if (SuiteProjectZip.unbounded(A.name)) {
    q("#pz-size-note").textContent =
      "This editor does not impose a content-size cap on project ZIPs.";
  }
  dialog.addEventListener("keydown", (event) => event.stopPropagation());

  function status(message, isError = false, progressValue = null) {
    const output = q("#pz-status");
    const progress = q("#pz-progress");
    progress.hidden = progressValue === null;
    if (progressValue !== null) progress.value = progressValue;
    output.classList.toggle("pz-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  }
  function idle() {
    if (A.isBusy())
      throw Error("Finish the active operation before importing or exporting a project.");
  }
  function canReceiveFocus(target) {
    return Boolean(
      target?.isConnected &&
      !target.matches(":disabled") &&
      target.getClientRects().length > 0 &&
      !target.closest("[inert]"),
    );
  }
  function open() {
    q("#pz-destination").value = SuiteDiskUI.getDestination();
    if (!dialog.open) {
      const activeElement = document.activeElement;
      dialogOrigin = activeElement && activeElement !== document.body
        ? activeElement
        : launch;
      dialog.showModal();
    }
    q("#pz-export").focus();
  }
  const waitingMessage = "A project ZIP action is already running. Wait for it to finish.";
  async function run(fn, returnFocus = document.activeElement) {
    if (working) {
      status(waitingMessage);
      return;
    }
    working = true;
    dialog.setAttribute("aria-busy", "true");
    q("#pz-export").disabled = q("#pz-import").disabled = true;
    q("#pz-close").disabled = q("#pz-destination").disabled = true;
    status("Working…");
    try {
      await fn();
    } catch (error) {
      if (!dialog.open) dialog.showModal();
      status(error?.message || String(error), true);
    } finally {
      working = false;
      dialog.removeAttribute("aria-busy");
      q("#pz-export").disabled = q("#pz-import").disabled = false;
      q("#pz-close").disabled = q("#pz-destination").disabled = false;
      if (["Working…", waitingMessage].includes(q("#pz-status").textContent)) {
        status("Action complete.");
      }
      const active = document.activeElement;
      if (dialog.open && (active === document.body || active === returnFocus || active === q("#pz-file"))) {
        const target = returnFocus === q("#pz-file") ? q("#pz-import") : returnFocus;
        if (canReceiveFocus(target)) target.focus({ preventScroll: true });
      }
    }
  }
  async function zipLibrary() {
    return SuiteDiskUI.loadZipLibrary();
  }
launch.onclick = open;
q("#pz-close").onclick = () => dialog.close();
dialog.addEventListener("close", () => {
  const origin = dialogOrigin;
  dialogOrigin = null;
  const originIsAvailable = canReceiveFocus(origin);
  const target = originIsAvailable
    ? origin
    : document.querySelector("#suite-project-zip-open");
  const targetIsAvailable = canReceiveFocus(target);
  const topDialog = [...document.querySelectorAll("dialog[open]")].at(-1);

  if (targetIsAvailable && (!topDialog || topDialog.contains(target))) {
    target.focus({ preventScroll: true });
  }
});
dialog.addEventListener("cancel", (event) => {
  if (!working) return;
  event.preventDefault();
  status("Wait for the project ZIP action to finish.");
});
q("#pz-destination").onchange = () =>
  SuiteDiskUI.setDestination(q("#pz-destination").value);

async function exportProject() {
  idle();
  const project = SuiteWorkspaceCore.copy(A.snapshot());
  status("Preparing project ZIP…");
  const destination = SuiteDiskUI.getDestination();
  const Zip = await zipLibrary();
  let lastAnnouncedProgress = -5;
  const bytes = await SuiteProjectZip.pack(Zip, A.name, project, ({ percent = 0 } = {}) => {
    const completed = Math.floor(percent);
    const progress = q("#pz-progress");
    progress.value = completed;
    if (completed - lastAnnouncedProgress < 5 && completed < 100) return;
    lastAnnouncedProgress = completed;
    const progressMessage = "Creating project ZIP: {percent}%";
    status(
      window.TLALI18N?.t(progressMessage, { percent: completed }) ??
        progressMessage.replace("{percent}", String(completed)),
      false,
      completed,
    );
  });
  const anchor = make("a");
  anchor.href = URL.createObjectURL(
    new Blob([bytes], { type: "application/zip" }),
  );
  anchor.download = A.name.replace(/[^\w-]/g, "-") + ".project.zip";
  try {
    const prepared = await SuiteDiskUI.download(anchor);
    if (prepared === false)
      throw Error("Could not prepare the project ZIP. Check the Virtual disk status and retry.");
    status(
      destination === "disk"
        ? "Project ZIP prepared. Complete the virtual disk save."
        : "Project ZIP download started.",
    );
  } finally {
    setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
  }
}
q("#pz-export").onclick = () => run(exportProject);
q("#pz-import").onclick = () => q("#pz-file").click();
q("#pz-file").addEventListener("cancel", () => {
  status("Project ZIP selection canceled. The current workspace is unchanged.");
  q("#pz-import").focus({ preventScroll: true });
});
q("#pz-file").onchange = () =>
  run(async () => {
    try {
      const file = q("#pz-file").files[0];
      if (!file) {
        status("Project ZIP selection canceled. The current workspace is unchanged.");
        q("#pz-import").focus({ preventScroll: true });
        return;
      }
      if (!SuiteProjectZip.unbounded(A.name) && file.size > SuiteProjectZip.MAX) {
        throw Error("Project ZIP must be no larger than 50 MiB.");
      }

      idle();
      const before = SuiteWorkspaceCore.copy(A.snapshot());
      const baseline = JSON.stringify(before);
      status("Reading and validating project ZIP…");
      const imported = await SuiteProjectZip.unpack(
        await zipLibrary(),
        await file.arrayBuffer(),
        A.name,
      );
      const normalized = await A.validate(imported, before);
      idle();
      if (JSON.stringify(A.snapshot()) !== baseline) {
        throw Error("The current project changed while importing. Import again.");
      }

      dialog.close();
      await W.open("history");
      idle();
      if (JSON.stringify(A.snapshot()) !== baseline) {
        throw Error("The current project changed while importing. Import again.");
      }
      discardWorkspaceReview();
      await W.review(normalized, "Import project ZIP");
    } finally {
      q("#pz-file").value = "";
    }
  }, q("#pz-import"));

function discardWorkspaceReview() {
  window.document.querySelector("#sw-discard").click();
}
const recovery = window.document.querySelector("#sw-history");
if (recovery) {
  const row = make("div");
  row.className = "sw-row";
  const button = make("button", "Import / export project ZIP");
  button.type = "button";
  button.onclick = open;
  row.append(button);
  recovery.prepend(row);
}
window.SuiteProjectZipUI = { open };
})();
