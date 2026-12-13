(function () {
  "use strict";
  const base = new URL("../../", document.currentScript.src),
    C = SuiteHubCore,
    apps = window.SuiteApps || [],
    navigableApps = apps.filter(
      (app) =>
        typeof app.id === "string" &&
        /^[a-zA-Z][a-zA-Z0-9]*$/.test(app.id),
    ),
    current = apps.find((a) =>
      location.pathname.startsWith(new URL(a.id + "/", base).pathname),
    ),
    KEY = "suite-navigation-preferences-v1";
  let prefs = C.preferences(),
    storageError = false;
  try {
    prefs = C.preferences(JSON.parse(localStorage.getItem(KEY) || "{}"));
  } catch {
    storageError = true;
  }
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = new URL(
    "rabbithole/shared-suite/hub.css?v=hub-inventory-touch-checkboxes-20261213",
    base,
  ).href;
  document.head.append(style);
  function apply() {
    const resized =
      document.documentElement.dataset.suiteDensity !== prefs.density;
    document.documentElement.dataset.suiteDensity = prefs.density;
    document.documentElement.dataset.suiteMotion = prefs.reduceMotion
      ? "reduce"
      : "system";
    if (resized) window.dispatchEvent(new Event("resize"));
  }
  function save() {
    apply();
    try {
      localStorage.setItem(KEY, JSON.stringify(prefs));
      storageError = false;
    } catch {
      storageError = true;
    }
    message(
      storageError
        ? "Settings apply in this tab; browser storage is unavailable."
        : "Preferences saved.",
    );
  }
  if (current) {
    prefs.recent = [
      current.id,
      ...prefs.recent.filter((id) => id !== current.id),
    ].slice(0, 12);
    try {
      localStorage.setItem(KEY, JSON.stringify(prefs));
    } catch {
      storageError = true;
    }
  }
  apply();
  const dialog = document.createElement("dialog");
  dialog.id = "suite-hub";
  dialog.setAttribute("aria-labelledby", "hub-title");
  dialog.innerHTML = `
    <header>
      <div>
        <small>TLAL OS · WORKSPACE SUITE</small>
        <h2 id="hub-title">Apps &amp; actions</h2>
      </div>
      <button type="button" id="hub-close" aria-label="Close apps and actions">×</button>
    </header>
    <p>Search apps and workspace actions. Use Down/Up to browse, Enter to open
      and Tab for pin controls. Alt + Shift + P opens this window.</p>
    <label for="hub-search">Find an app or action</label>
    <input id="hub-search" type="search" aria-describedby="hub-count"
      placeholder="Search apps, templates, review, tasks…">
    <p id="hub-count" aria-live="off" data-i18n-ignore></p>
    <p id="hub-search-status" class="hub-sr-only" role="status" aria-live="polite" aria-atomic="true" data-i18n-ignore></p>
    <section id="hub-action-section" aria-labelledby="hub-actions-title" hidden>
      <h3 id="hub-actions-title">Current workspace actions</h3>
      <div id="hub-actions"></div>
    </section>
    <h3>Apps</h3>
    <div id="hub-apps"></div>
    <details>
      <summary>Display preferences &amp; keyboard help</summary>
      <label>
        Interface density
        <select id="hub-density">
          <option value="comfortable">Comfortable</option>
          <option value="compact">Compact controls</option>
        </select>
      </label>
      <label>
        <input id="hub-motion" type="checkbox">
        Reduce interface motion
      </label>
      <p>Preferences affect editor controls, not artwork, document text or video
        playback. System reduced-motion settings are always respected.</p>
      <ul>
        <li>Alt + Shift + P: app switcher</li>
        <li>Ctrl / ⌘ + K: workspace commands, when available</li>
        <li>Esc: close the active dialog</li>
      </ul>
      <button type="button" id="hub-reset">Reset display preferences</button>
    </details>
    <footer>
      <button type="button" id="hub-workspace">Workspace commands</button>
      <a id="hub-desktop">Open desktop</a>
    </footer>
    <p id="hub-status" role="status" aria-live="polite"></p>`;
  document.body.append(dialog);
  const q = (s) => dialog.querySelector(s);
  let searchTimer = 0;
  let searchAnnouncementTimer = 0;
  let visibleResultCount = 0;
  let visibleAppCount = 0;
  let visibleActionCount = 0;
  let dialogOrigin = null;
  q("#hub-desktop").href = base.href;
  function message(text) {
    q("#hub-status").textContent = text;
  }
  function localizedText(source, values) {
    return window.TLALI18N?.t(source, values) || source.replace(
      /\{([\w]+)\}/g,
      (token, key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? values[key] : token,
    );
  }
  function searchAnnouncement() {
    const query = q("#hub-search").value.trim(),
      singular = visibleResultCount === 1,
      source = query
        ? singular
          ? "Search for “{query}”: {count} result."
          : "Search for “{query}”: {count} results."
        : singular
          ? "Showing {count} result."
          : "Showing {count} results.",
      values = {
        query,
        count:
          window.TLALI18N?.formatNumber(visibleResultCount) ??
          String(visibleResultCount),
      };
    return localizedText(source, values);
  }
  function renderCount() {
    const format = (value) =>
        window.TLALI18N?.formatNumber(value) ?? String(value),
      values = {
        found: format(visibleAppCount),
        total: format(navigableApps.length),
        actions: format(visibleActionCount),
        current: current?.name || "",
      },
      source = current
        ? "Apps: {found} of {total}. Workspace actions: {actions}. Current app: {current}."
        : "Apps: {found} of {total}. Workspace actions: {actions}.";
    q("#hub-count").textContent = localizedText(source, values);
  }
  const refreshLocalizedStatus = () => {
    render();
    const announcement = q("#hub-search-status");
    if (announcement.textContent) announcement.textContent = searchAnnouncement();
  };
  window.addEventListener("tlal-locale-change", refreshLocalizedStatus);
  window.addEventListener("tlal-locale-ready", refreshLocalizedStatus);
  const appRows = new Map();
  function appRow(app) {
    let view = appRows.get(app.id);
    if (!view) {
      const row = document.createElement("div");
      row.className = "hub-app";
      const link = document.createElement("a");
      link.href = new URL(app.id + "/", base).href;
      if (app.id === current?.id) link.setAttribute("aria-current", "page");
      const icon = document.createElement("img");
      icon.src = new URL(
        "rabbithole/assets/icons/" + app.id + ".svg?v=tlal-mockix-20261031",
        base,
      ).href;
      icon.alt = "";
      icon.decoding = "async";
      const text = document.createElement("span"),
        name = document.createElement("strong"),
        description = document.createElement("small");
      text.append(name, description);
      link.append(icon, text);
      link.onclick = (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return;
        if (
          window.SuiteWorkspaceAdapter?.isBusy?.() ||
          window.SuiteCodingAgent?.running?.() ||
          (current?.id === "shelliX" &&
            document.querySelector("#stop:not(:disabled)"))
        ) {
          event.preventDefault();
          message("Stop active operations before switching apps.");
        }
      };
      const pin = document.createElement("button");
      pin.type = "button";
      pin.onclick = () => {
        const favorite = prefs.favorites.includes(app.id);
        prefs.favorites = favorite
          ? prefs.favorites.filter((id) => id !== app.id)
          : [...prefs.favorites, app.id];
        save();
        render();
        if (pin.isConnected && pin.getClientRects().length) {
          pin.focus({ preventScroll: true });
        } else {
          q("#hub-search").focus();
        }
      };
      row.append(link, pin);
      view = { row, name, description, pin };
      appRows.set(app.id, view);
    }
    view.name.textContent = app.name;
    view.description.textContent = app.category + " · " + app.description;
    view.pin.textContent = app.favorite ? "★" : "☆";
    view.pin.setAttribute(
      "aria-label",
      localizedText(app.favorite ? "Unpin {app}" : "Pin {app}", {
        app: app.name,
      }),
    );
    view.pin.setAttribute("aria-pressed", String(app.favorite));
    return view.row;
  }
  const actionRows = new Map();
  function actionTarget(id) {
    const target = document.getElementById(id);
    if (
      !target ||
      target.hidden ||
      target.closest("[hidden]") ||
      !target.getClientRects().length
    ) {
      return null;
    }
    const visibility = getComputedStyle(target).visibility;
    return visibility === "hidden" || visibility === "collapse" ? null : target;
  }
  function actionRow(action) {
    let view = actionRows.get(action.id);
    if (!view) {
      const launch = document.createElement("button");
      launch.type = "button";
      launch.dataset.hubAction = action.id;
      const label = document.createElement("strong"),
        description = document.createElement("small");
      launch.append(label, description);
      launch.onclick = () => {
        // Recheck live availability; rendering the search must not bypass disabled controls.
        const target = actionTarget(action.target);
        if (!target || target.matches(":disabled")) {
          message(
            "This action is unavailable. Wait for the app to finish loading or its active operation to complete.",
          );
          render();
          q("#hub-search").focus();
          return;
        }
        dialog.close();
        target.click();
      };
      view = { launch, label, description };
      actionRows.set(action.id, view);
    }
    view.label.textContent = localizedText(action.label);
    const target = actionTarget(action.target);
    const unavailable = !target || target.matches(":disabled");
    view.description.textContent =
      localizedText(action.description) +
      (unavailable
        ? " " +
          localizedText(
            "Unavailable while the app loads or another operation is running.",
          )
        : "");
    view.launch.disabled = unavailable;
    return view.launch;
  }
  function renderActions() {
    const available = C.actionTargets().filter((id) => actionTarget(id)),
      actions = C.actionSearch(available, q("#hub-search").value),
      rows = actions.map(actionRow),
      keep = new Set(rows),
      target = q("#hub-actions");
    for (const child of [...target.children])
      if (!keep.has(child)) child.remove();
    rows.forEach((row, index) => {
      if (target.children[index] !== row)
        target.insertBefore(row, target.children[index] || null);
    });
    q("#hub-action-section").hidden = !rows.length;
    return actions.length;
  }
  function render() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = 0;
    }
    q("#hub-actions").setAttribute("aria-busy", "false");
    q("#hub-apps").setAttribute("aria-busy", "false");
    const actionCount = renderActions();
    const found = C.appSearch(navigableApps, q("#hub-search").value, prefs);
    visibleAppCount = found.length;
    visibleActionCount = actionCount;
    visibleResultCount = found.length + actionCount;
    renderCount();
    const target = q("#hub-apps"),
      rows = found.map(appRow),
      keep = new Set(rows);
    for (const child of [...target.childNodes])
      if (!keep.has(child)) child.remove();
    rows.forEach((row, index) => {
      if (target.children[index] !== row)
        target.insertBefore(row, target.children[index] || null);
    });
    if (!rows.length) {
      target.textContent = actionCount
        ? "No apps match; matching workspace actions are shown above."
        : "No apps match. Try a tool name or another capability.";
    }
    q("#hub-density").value = prefs.density;
    q("#hub-motion").checked = prefs.reduceMotion;
    q("#hub-workspace").hidden = !window.SuiteWorkspace;
    q("#hub-workspace").disabled = false;
  }
  const resultControls = () => [
    ...dialog.querySelectorAll(
      "#hub-actions button:not(:disabled), #hub-apps a",
    ),
  ];
  function flushSearch() {
    if (!searchTimer) return;
    clearTimeout(searchTimer);
    searchTimer = 0;
    render();
  }
  q("#hub-search").onkeydown = (event) => {
    if (
      event.isComposing ||
      !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)
    )
      return;
    flushSearch();
    const results = resultControls();
    if (!results.length) return;
    event.preventDefault();
    if (event.key === "Enter") results[0].click();
    else (event.key === "ArrowUp" ? results.at(-1) : results[0]).focus();
  };
  dialog.addEventListener("keydown", (event) => {
    if (
      event.isComposing ||
      !event.target.matches("#hub-actions button, #hub-apps a") ||
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
    )
      return;
    const results = resultControls(),
      index = results.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) {
      q("#hub-search").focus();
      return;
    }
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? results.length - 1
          : Math.min(
              results.length - 1,
              index + (event.key === "ArrowDown" ? 1 : -1),
            );
    results[next]?.focus();
  });

  function open() {
    if (!dialog.open) {
      dialogOrigin = document.activeElement;
      dialog.showModal();
    }
    render();
    message(
      storageError
        ? "Settings apply in this tab; browser storage is unavailable."
        : "",
    );
    q("#hub-search").focus();
  }
  q("#hub-close").onclick = () => dialog.close();
  q("#hub-search").oninput = () => {
    if (searchTimer) clearTimeout(searchTimer);
    if (searchAnnouncementTimer) clearTimeout(searchAnnouncementTimer);
    q("#hub-actions").setAttribute("aria-busy", "true");
    q("#hub-apps").setAttribute("aria-busy", "true");
    searchTimer = setTimeout(() => {
      searchTimer = 0;
      render();
    }, 120);
    searchAnnouncementTimer = setTimeout(() => {
      searchAnnouncementTimer = 0;
      q("#hub-search-status").textContent = searchAnnouncement();
    }, 550);
  };
  q("#hub-density").onchange = () => {
    prefs.density = q("#hub-density").value;
    save();
  };
  q("#hub-motion").onchange = () => {
    prefs.reduceMotion = q("#hub-motion").checked;
    save();
  };
  q("#hub-reset").onclick = () => {
    prefs.density = "comfortable";
    prefs.reduceMotion = false;
    save();
    render();
  };
  q("#hub-workspace").onclick = () => {
    dialog.close();
    window.SuiteWorkspace?.open();
  };
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  const button = document.createElement("button");
  button.type = "button";
  button.id = "suite-hub-open";
  button.textContent = "Apps";
  button.setAttribute(
    "aria-label",
    "Apps, workspace actions and display preferences",
  );
  button.title = "Find apps, actions and display preferences (Alt+Shift+P)";
  (
    document.querySelector(".desktop-header-links") ||
    document.querySelector("body > header") ||
    document.querySelector("#suite-tools")
  ).append(button);
  button.onclick = open;
  dialog.addEventListener("close", () => {
    clearTimeout(searchTimer);
    clearTimeout(searchAnnouncementTimer);
    searchTimer = 0;
    searchAnnouncementTimer = 0;
    const origin = dialogOrigin;
    dialogOrigin = null;
    const originIsAvailable =
      origin?.isConnected &&
      !origin.matches(":disabled") &&
      origin.getClientRects().length > 0 &&
      !origin.closest("[inert]");
    const target = originIsAvailable ? origin : button;
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (
      target?.isConnected &&
      !target.matches(":disabled") &&
      target.getClientRects().length > 0 &&
      (!topDialog || topDialog.contains(target))
    ) {
      target.focus({ preventScroll: true });
    }
  });
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.defaultPrevented &&
        !event.repeat &&
        !event.isComposing &&
        !(event.target instanceof Element &&
          (event.target.closest('input,textarea,select,[role="textbox"]') ||
            event.target.isContentEditable)) &&
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key.toLowerCase() === "p"
      ) {
        if (
          [...document.querySelectorAll("dialog[open]")].some(
            (d) => d !== dialog,
          )
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        open();
      }
    },
    true,
  );
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    try {
      prefs = C.preferences(JSON.parse(event.newValue || "{}"));
      apply();
      if (dialog.open) render();
    } catch {
      message(
        "Saved display settings are invalid; current settings were kept.",
      );
    }
  });
  window.SuiteHub = { open, preferences: () => C.preferences(prefs) };
})();
