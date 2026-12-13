(function () {
  "use strict";

  const apps = SuiteInstalledApps;
  const byId = (id) => document.getElementById(id);
  const appId = new URLSearchParams(location.search).get("id");
  const runButton = byId("installed-run");
  const stopButton = byId("installed-stop");
  const settingsButton = byId("installed-settings");
  const frame = byId("installed-frame");

  let record = null;
  let running = false;
  let starting = false;
  let loadFailed = false;
  let loading = false;
  let loadSequence = 0;
  let focusFrameAfterStart = false;
  let loadFocusTarget = null;

  function status(message, isError = false) {
    const output = byId("installed-status");
    output.classList.toggle("installed-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  }

  function updateControls() {
    const editLink = byId("installed-edit");
    if (starting) runButton.textContent = "Starting…";
    else if (running) runButton.textContent = "Restart app";
    else if (!record && loadFailed) runButton.textContent = "Retry loading";
    else runButton.textContent = "Run app";
    runButton.disabled = loading || starting || (!record && !loadFailed);
    settingsButton.disabled = loading || !record;
    editLink.hidden = !record;
    if (!record) editLink.removeAttribute("href");
    stopButton.disabled = !running && !starting;
    frame.setAttribute("aria-busy", String(loading || starting));
  }

  function runStatus() {
    return record.network
      ? "Running · isolated app · HTTPS fetch and external assets enabled"
      : "Running · isolated app · external assets and fetch blocked";
  }

  function run() {
    if (!record) return;
    focusFrameAfterStart = document.activeElement === runButton;
    frame.srcdoc = apps.documentHTML(record.html, record.network);
    starting = true;
    running = false;
    updateControls();
    status("Starting isolated app…");
  }

  function stop() {
    const restoreFocus = document.activeElement === stopButton || document.activeElement === frame;
    focusFrameAfterStart = false;
    frame.srcdoc = "";
    starting = false;
    running = false;
    updateControls();
    if (restoreFocus) {
      if (record || loadFailed) runButton.focus({ preventScroll: true });
      else document.querySelector('header a[href="../"]')?.focus({ preventScroll: true });
    }
    status("Stopped.");
  }

  function showInvalidAppLink() {
    record = null;
    loadFailed = false;
    loading = false;
    updateControls();
    status(
      "This link does not identify a desktop app. Return to Desktop and choose an app.",
      true,
    );
  }

  async function load() {
    const sequence = ++loadSequence;
    if (!appId) {
      showInvalidAppLink();
      return;
    }
    const activeElement = document.activeElement;
    if (activeElement === frame) loadFocusTarget = runButton;
    else if ([runButton, settingsButton, stopButton].includes(activeElement))
      loadFocusTarget = activeElement;
    loading = true;
    updateControls();
    status(record ? "Refreshing saved app details…" : "Loading installed app…");
    try {
      const latest = await apps.get(appId);
      if (sequence !== loadSequence) return;
      if (!latest) {
        record = null;
        loadFailed = false;
        byId("installed-title").textContent = "App unavailable";
        document.title = "App unavailable · TLAL OS";
        byId("installed-logo").hidden = true;
        stop();
        status("This app has been removed from the desktop.", true);
        return;
      }

      loadFailed = false;
      const changedWhileActive =
        record &&
        (record.html !== latest.html || record.network !== latest.network) &&
        (running || starting);
      if (changedWhileActive) {
        focusFrameAfterStart = false;
        frame.srcdoc = "";
        starting = false;
        running = false;
      }

      record = latest;
      byId("installed-title").textContent = record.name;
      document.title = record.name + " · TLAL OS";
      const logo = byId("installed-logo");
      const logoSource = record.logo || "../assets/icons/" + record.source + ".svg";
      logo.hidden = false;
      logo.onerror = () => {
        if (logo.getAttribute("src") === logoSource) logo.hidden = true;
      };
      logo.src = logoSource;
      byId("installed-edit").href =
        "../" + record.source + "/?desktopApp=" + encodeURIComponent(record.id);

      if (changedWhileActive) {
        status("App changed. Choose Run app to load the new snapshot.");
      } else if (running) {
        status(runStatus());
      } else {
        status("Ready. Run this saved project snapshot in an isolated frame.");
      }
    } catch (error) {
      if (sequence === loadSequence) {
        if (error?.message === "Standard apps cannot be changed or removed.")
          showInvalidAppLink();
        else showLoadError(error);
      }
    } finally {
      if (sequence === loadSequence) {
        loading = false;
        updateControls();
        const target = loadFocusTarget;
        loadFocusTarget = null;
        if (target && document.activeElement === document.body) {
          if (target.isConnected && !target.disabled && target.getClientRects().length) {
            target.focus({ preventScroll: true });
          } else {
            const fallback = !runButton.disabled
              ? runButton
              : document.querySelector('header a[href="../"]');
            fallback?.focus({ preventScroll: true });
          }
        }
      }
    }
  }

  function showLoadError(error) {
    loadFailed = !record;
    updateControls();
    status(
      "Could not load this app: " + (error?.message || String(error)) +
        (loadFailed ? " Choose Run app to retry." : " The loaded snapshot is still available."),
      true,
    );
  }

  frame.addEventListener("load", () => {
    if (!starting) return;
    starting = false;
    running = true;
    updateControls();
    status(runStatus());
    const activeElement = document.activeElement;
    if (
      focusFrameAfterStart &&
      (activeElement === document.body || activeElement === runButton || activeElement === frame)
    ) {
      frame.focus({ preventScroll: true });
    }
    focusFrameAfterStart = false;
  });

  runButton.onclick = () => {
    if (!record) {
      load();
      return;
    }
    try {
      run();
    } catch (error) {
      focusFrameAfterStart = false;
      status(error?.message || String(error), true);
    }
  };
  stopButton.onclick = stop;
  settingsButton.onclick = () => {
    if (record) SuiteProjectAppUI.open(record);
  };

  window.addEventListener("suite-project-apps-change", () => {
    load();
  });

  updateControls();
  load();
})();
