/* Bounded local checkpoints. Restoring always uses the existing native review. */
(function () {
  "use strict";
  const A = window.SuiteWorkspaceAdapter,
    S = window.SuiteWorkspaceStore,
    W = window.SuiteWorkspace;
  if (!A || !S || !W) return;
  const errorMessage = (error) => error?.message || String(error);
  const section = document.querySelector("#sw-history"),
    row = document.createElement("div");
  row.className = "sw-row";
  row.innerHTML = `
    <label>
      <input id="sw-auto-enabled" type="checkbox">
      Automatic recovery checkpoints
    </label>
    <button id="sw-auto-now" type="button">Checkpoint now</button>
    <span id="sw-auto-status" role="status" aria-live="polite"></span>
  `;
  section.prepend(row);
  const input = row.querySelector("input"),
    status = row.querySelector("span"),
    button = row.querySelector("button"),
    key = "suite-auto-recovery:" + A.name;
  let enabled = true,
    preferenceAvailable = true,
    dirty = true,
    timer,
    last = "",
    lastSaved = 0,
    inflight = false,
    disposed = false;
  try {
    enabled = localStorage.getItem(key) !== "off";
  } catch {
    preferenceAvailable = false;
  }
  input.checked = enabled;
  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("sw-error", error);
    document.querySelector("#suite-workspace-open").title =
      "Workspace · " + text;
  }
  async function capture(force = false) {
    if (disposed || inflight || (!enabled && !force) || (!dirty && !force))
      return null;
    if (A.isBusy()) {
      if (force)
        message("Finish the active operation before saving a checkpoint.");
      schedule(5000);
      return null;
    }
    inflight = true;
    const checkpointHadFocus = document.activeElement === button;
    button.disabled = true;
    button.textContent = "Saving checkpoint…";
    try {
      const snapshot = A.snapshot(),
        serialized = JSON.stringify(snapshot);
      if (!force && serialized === last) {
        dirty = false;
        return null;
      }
      const saved = await S.automatic(A.name, snapshot);
      last = serialized;
      lastSaved = Date.now();
      dirty = JSON.stringify(A.snapshot()) !== serialized;
      message(
        "Checkpoint saved " +
          new Date(saved.createdAt).toLocaleTimeString() +
          ".",
      );
      document.dispatchEvent(
        new CustomEvent("suite-recovery-saved", {
          detail: { tool: A.name, id: saved.id },
        }),
      );
      return saved;
    } catch (error) {
      message("Recovery failed: " + errorMessage(error), true);
      return null;
    } finally {
      inflight = false;
      button.disabled = false;
      button.textContent = "Checkpoint now";
      if (
        !force &&
        checkpointHadFocus &&
        document.activeElement === document.body &&
        button.isConnected &&
        button.closest("dialog")?.open
      ) {
        button.focus({ preventScroll: true });
      }
      if (dirty && enabled) schedule(30000);
    }
  }
  function schedule(delay = 5000) {
    clearTimeout(timer);
    if (!enabled || disposed) return;
    timer = setTimeout(
      () => capture(),
      Math.max(delay, 30000 - (Date.now() - lastSaved)),
    );
  }
  function changed(event) {
    const target = event?.target;
    // Shared controls change their own state, not the editor document.
    if (
      event?.type !== "suite-document-changed" &&
      target instanceof Element &&
      target.closest(
        "#suite-workspace,#sai-panel,#suite-hub,#suite-notebook,#suite-disk-dialog,#suite-load-source,#suite-tools,#suite-agent-library",
      )
    )
      return;
    dirty = true;
    schedule();
  }
  input.onchange = () => {
    enabled = input.checked;
    let preferenceSaved = true;
    try {
      localStorage.setItem(key, enabled ? "on" : "off");
    } catch {
      preferenceSaved = false;
    }
    const preferenceNotice = preferenceSaved
      ? ""
      : " This preference could not be saved and may reset after reload.";
    if (enabled) {
      dirty = true;
      schedule(1000);
      message(
        "Automatic recovery enabled." + preferenceNotice,
        !preferenceSaved,
      );
    } else {
      clearTimeout(timer);
      message(
        "Automatic recovery paused. Existing checkpoints are retained." +
          preferenceNotice,
        !preferenceSaved,
      );
    }
  };
  button.onclick = async () => {
    const restoreFocus = document.activeElement === button;
    button.disabled = true;
    try {
      const saved = await capture(true);
      if (saved) {
        try {
          await W.open("history");
        } catch (error) {
          message(
            "Checkpoint saved, but Recovery could not open: " +
              (error?.message || String(error)),
            true,
          );
        }
      }
    } finally {
      button.disabled = inflight;
      if (
        restoreFocus &&
        !button.disabled &&
        button.isConnected &&
        button.closest("dialog")?.open &&
        document.activeElement === document.body
      ) {
        button.focus({ preventScroll: true });
      }
    }
  };
  for (const name of ["input", "change", "pointerup", "suite-document-changed"])
    document.addEventListener(name, changed);
  function visibility() {
    if (document.hidden && enabled) {
      dirty = true;
      capture();
    }
  }
  document.addEventListener("visibilitychange", visibility);
  const interval = setInterval(() => {
    if (enabled) {
      dirty = true;
      capture();
    }
  }, 30000);
  schedule(1500);
  message(
    (enabled
      ? "Automatic recovery enabled; up to 10 rolling checkpoints."
      : "Automatic recovery paused.") +
      (preferenceAvailable
        ? ""
        : " Browser storage could not read this preference, so it may reset after reload."),
    !preferenceAvailable,
  );
  window.SuiteAutoRecovery = {
    capture: () => capture(true),
    status: () => ({ enabled, dirty, inflight, lastSaved }),
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearInterval(interval);
      for (const name of [
        "input",
        "change",
        "pointerup",
        "suite-document-changed",
      ])
        document.removeEventListener(name, changed);
      document.removeEventListener("visibilitychange", visibility);
    },
  };
})();
