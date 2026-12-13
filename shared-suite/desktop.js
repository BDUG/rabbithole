(function () {
  "use strict";

  const grid = document.querySelector("#desktop-grid");
  const search = document.querySelector("#desktop-search");
  const categories = document.querySelector("#desktop-categories");
  const clearSearch = document.querySelector("#desktop-clear-search");
  const emptyState = document.querySelector("#desktop-empty");
  const results = document.querySelector("#desktop-results");
  results.removeAttribute("role");
  results.setAttribute("aria-live", "off");
  if (!results.id) results.id = "desktop-results-count";
  search.setAttribute("aria-describedby", results.id);
  const searchStatus = document.createElement("p");
  searchStatus.className = "desktop-sr-only";
  searchStatus.setAttribute("role", "status");
  searchStatus.setAttribute("aria-live", "polite");
  searchStatus.setAttribute("aria-atomic", "true");
  results.after(searchStatus);
  const installedStatus = document.createElement("div");
  installedStatus.id = "desktop-apps-status";
  installedStatus.className = "desktop-apps-status";
  installedStatus.hidden = true;
  grid.before(installedStatus);

  let activeCategory = "All";
  let installedApps = null;
  let installedError = "";
  let installedLoadTicket = 0;
  let installedFocusPending = false;
  let installedLoading = false;
  let searchTimer = 0;
  let searchAnnouncementTimer = 0;
  let searchAnnouncementFrame = 0;

  function cancelSearchAnnouncement() {
    clearTimeout(searchAnnouncementTimer);
    searchAnnouncementTimer = 0;
    if (searchAnnouncementFrame) cancelAnimationFrame(searchAnnouncementFrame);
    searchAnnouncementFrame = 0;
  }

  function announceResults() {
    cancelSearchAnnouncement();
    searchStatus.textContent = "";
    searchAnnouncementFrame = requestAnimationFrame(() => {
      searchAnnouncementFrame = 0;
      searchStatus.textContent = results.textContent;
    });
  }

  function setInstalledStatus(message, isError = false) {
    installedStatus.replaceChildren();
    if (message) {
      const text = document.createElement("span");
      text.textContent = message;
      text.setAttribute("role", isError ? "alert" : "status");
      text.setAttribute("aria-live", isError ? "assertive" : "polite");
      text.setAttribute("aria-atomic", "true");
      installedStatus.append(text);
      if (isError) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "desktop-apps-retry";
        retry.textContent = "Retry";
        retry.setAttribute("aria-label", "Retry loading saved apps");
        retry.onclick = () => loadInstalledApps();
        installedStatus.append(retry);
      }
    }
    installedStatus.classList.toggle("desktop-apps-error", isError);
    installedStatus.hidden = !message;
  }

  function renderCategoryFilters() {
    categories.setAttribute("role", "group");
    categories.setAttribute("aria-label", "Filter apps by category");
    const values = [
      "All",
      ...new Set([...SuiteApps.map((app) => app.category).filter(Boolean), "Your apps"]),
    ];
    categories.replaceChildren();

    for (const value of values) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "desktop-category-filter";
      button.dataset.category = value;
      button.textContent = value;
      button.setAttribute("aria-pressed", String(value === activeCategory));
      button.onclick = () => {
        cancelSearchAnnouncement();
        activeCategory = value;
        categories.querySelectorAll(".desktop-category-filter").forEach((filter) => {
          filter.setAttribute(
            "aria-pressed",
            String(filter.dataset.category === activeCategory),
          );
        });
        render();
        announceResults();
      };
      categories.append(button);
    }
  }

  function matchesSearch(values, query) {
    return values
      .map((value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase())
      .join(" ")
      .includes(query);
  }

  function addSuiteApp(app) {
    const link = document.createElement("a");
    link.href = app.id + "/";
    link.className = "desktop-app";
    link.dataset.app = app.id;

    const icon = document.createElement("img");
    icon.src = "rabbithole/assets/icons/" + app.id + ".svg?v=tlal-mockix-20261031";
    icon.alt = "";
    icon.onerror = () => { icon.hidden = true; };

    const heading = document.createElement("h3");
    heading.textContent = app.name;
    const category = document.createElement("div");
    category.className = "desktop-category";
    category.textContent = app.category;
    const description = document.createElement("p");
    description.textContent = app.description;

    link.append(icon, heading, category, description);
    grid.append(link);
  }

  function addInstalledApp(app) {
    const wrapper = document.createElement("div");
    wrapper.className = "desktop-custom";

    const link = document.createElement("a");
    link.className = "desktop-app";
    link.dataset.customApp = app.id;
    link.href = "shared-suite/app.html?id=" + encodeURIComponent(app.id);

    const image = document.createElement("img");
    image.src = app.logo || "rabbithole/assets/icons/" + app.source + ".svg";
    image.alt = "";
    image.onerror = () => { image.hidden = true; };

    const name = document.createElement("h3");
    name.textContent = app.name;
    const category = document.createElement("div");
    category.className = "desktop-category";
    category.textContent = "Your app · " + app.source;
    const description = document.createElement("p");
    description.textContent = app.description;
    link.append(image, name, category, description);

    const edit = document.createElement("button");
    edit.className = "desktop-custom-settings";
    edit.textContent = "App settings";
    edit.setAttribute("aria-label", "Settings for " + app.name);
    edit.onclick = () => SuiteProjectAppUI.open(app);

    wrapper.append(link, edit);
    grid.append(wrapper);
  }

  function updateEmptyState(query) {
    if (grid.children.length || installedApps === null) {
      emptyState.hidden = true;
      return;
    }

    emptyState.hidden = false;
    if (query && activeCategory !== "All") {
      emptyState.textContent =
        "No apps match these filters. Try another search or clear all filters.";
    } else if (query) {
      emptyState.textContent = "No apps match your search. Try another name or clear the search.";
    } else if (activeCategory === "Your apps") {
      emptyState.textContent = "No saved apps yet. Add a codeiX project to the desktop to see it here.";
    } else if (activeCategory !== "All") {
      emptyState.textContent = "No apps are available in this category.";
    } else {
      emptyState.textContent = "No apps are available.";
    }
  }

  function render() {
    clearTimeout(searchTimer);
    searchTimer = 0;
    grid.inert = false;
    if (!installedLoading) grid.setAttribute("aria-busy", "false");
    const query = search.value.normalize("NFKC").toLocaleLowerCase().trim();
    const displayQuery = search.value.trim();
    const activeElement = document.activeElement;
    const focusedCustom = activeElement?.closest("#desktop-grid .desktop-custom");
    const focusedCard =
      activeElement?.closest("#desktop-grid a.desktop-app") ||
      focusedCustom?.querySelector("a.desktop-app");
    const focusedAppId = focusedCard?.dataset.app || focusedCard?.dataset.customApp;
    const focusedAppSource = focusedCard?.dataset.app ? "suite" : "custom";
    const focusSettings = activeElement?.classList.contains("desktop-custom-settings");
    clearSearch.hidden = !search.value && activeCategory === "All";
    clearSearch.textContent =
      query && activeCategory !== "All"
        ? "Clear all"
        : activeCategory !== "All"
          ? "Clear category"
          : "Clear search";
    grid.replaceChildren();

    const suiteApps = SuiteApps.filter((app) => {
      const inCategory =
        activeCategory === "All" ||
        (activeCategory !== "Your apps" && app.category === activeCategory);
      return inCategory && matchesSearch([app.name, app.category, app.description], query);
    });
    for (const app of suiteApps) addSuiteApp(app);

    if (installedApps) {
      const matchingInstalledApps = installedApps.filter((app) => {
        const inCategory = activeCategory === "All" || activeCategory === "Your apps";
        return inCategory && matchesSearch([app.name, app.description, app.source], query);
      });
      for (const app of matchingInstalledApps) addInstalledApp(app);
    }

    updateEmptyState(query);
    const countLabel = grid.children.length === 1 ? "app" : "apps";
    const resultContext = [
      activeCategory === "All" ? "" : "in " + activeCategory,
      displayQuery ? `matching “${displayQuery}”` : "",
    ].filter(Boolean);
    results.textContent =
      grid.children.length + " " + countLabel + " shown" +
      (resultContext.length ? " · " + resultContext.join(" · ") : "");
    if (focusedCard) {
      const restoredCard = [...grid.querySelectorAll("a.desktop-app")].find((card) =>
        focusedAppSource === "suite"
          ? card.dataset.app === focusedAppId
          : card.dataset.customApp === focusedAppId,
      );
      const target = focusSettings
        ? restoredCard?.parentElement.querySelector(".desktop-custom-settings")
        : restoredCard;
      if (target) target.focus({ preventScroll: true });
      else search.focus();
    }
  }

  async function loadInstalledApps() {
    const ticket = ++installedLoadTicket;
    const previousIds = installedApps?.map((app) => app.id).sort().join("\0") ?? null;
    let appsChanged = false;
    installedLoading = true;
    installedFocusPending ||= installedStatus.contains(document.activeElement);
    setInstalledStatus(installedApps === null ? "Loading saved apps…" : "Refreshing saved apps…");
    grid.setAttribute("aria-busy", "true");

    try {
      const next = await SuiteInstalledApps.list();
      if (ticket !== installedLoadTicket) return;
      const nextIds = next.map((app) => app.id).sort().join("\0");
      appsChanged = previousIds !== nextIds;
      installedApps = next;
      installedError = "";
      setInstalledStatus("");
    } catch (error) {
      if (ticket !== installedLoadTicket) return;
      installedError = error?.message || String(error);
      setInstalledStatus(
        (installedApps === null
          ? "Saved apps could not load: "
          : "Saved apps could not refresh. Showing previously loaded apps. ") +
          installedError,
        true,
      );
    }

    installedLoading = false;
    grid.setAttribute("aria-busy", "false");
    render();
    if (appsChanged) announceResults();
    if (installedFocusPending) {
      installedFocusPending = false;
      const target = installedError
        ? installedStatus.querySelector("button")
        : search;
      target?.focus();
    }
  }

  renderCategoryFilters();
  search.oninput = () => {
    clearTimeout(searchTimer);
    cancelSearchAnnouncement();
    grid.setAttribute("aria-busy", "true");
    grid.inert = true;
    searchTimer = setTimeout(() => {
      searchTimer = 0;
      render();
    }, 120);
    searchAnnouncementTimer = setTimeout(() => {
      searchAnnouncementTimer = 0;
      announceResults();
    }, 650);
  };
  search.onkeydown = (event) => {
    if (
      event.isComposing ||
      event.key !== "Escape" ||
      (!search.value && activeCategory === "All")
    )
      return;
    event.preventDefault();
    cancelSearchAnnouncement();
    search.value = "";
    activeCategory = "All";
    renderCategoryFilters();
    render();
    announceResults();
  };
  clearSearch.onclick = () => {
    cancelSearchAnnouncement();
    search.value = "";
    activeCategory = "All";
    renderCategoryFilters();
    render();
    announceResults();
    search.focus();
  };
  window.addEventListener("suite-project-apps-change", loadInstalledApps);
  render();
  loadInstalledApps();

  const relayDialog = document.querySelector("#desktop-relay-dialog");
  const relayInput = document.querySelector("#desktop-relay-url");
  const relayStatus = document.querySelector("#desktop-relay-status");
  const relayTestButton = document.querySelector("#desktop-relay-test");
  const providerLink = document.querySelector("#desktop-relay-providers");
  let relayTestTicket = 0;
  let relayStorageUnavailable = false;
  relayStatus.setAttribute("role", "status");
  relayStatus.setAttribute("aria-live", "polite");
  const localizedText = (source) => window.TLALI18N?.t(source) || source;
  function setRelayStatus(message, isError = false) {
    relayStatus.textContent = message;
    relayStatus.classList.toggle("desktop-relay-error", isError);
  }

  function relayOrigin(value) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw Error("Enter a complete relay URL, such as https://relay.example.com.");
    }
    const isLocalHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" && !isLocalHttp)
    ) {
      throw Error("Use an HTTPS relay origin, or localhost HTTP, without credentials or a path.");
    }
    return url.origin;
  }

  function saveRelayPreferences(origin) {
    const keys = ["suite-ai-relay", "architex-relay-url-v1"];
    const previous = keys.map((key) => localStorage.getItem(key));
    try {
      for (const key of keys) localStorage.setItem(key, origin);
    } catch (error) {
      keys.forEach((key, index) => {
        try {
          if (previous[index] === null) localStorage.removeItem(key);
          else localStorage.setItem(key, previous[index]);
        } catch {
          // Best-effort rollback; the original save error remains the useful one.
        }
      });
      throw error;
    }
  }

  function updateRelayLink() {
    try {
      providerLink.href = relayOrigin(relayInput.value.trim()) + "/relay";
    } catch {
      providerLink.removeAttribute("href");
    }
  }

  relayDialog.addEventListener("close", () => {
    relayTestTicket++;
    relayDialog.removeAttribute("aria-busy");
    relayTestButton.disabled = false;
  });

  document.querySelector("#desktop-relay").onclick = () => {
    relayTestTicket++;
    relayDialog.removeAttribute("aria-busy");
    relayTestButton.disabled = false;
    try {
      relayInput.value =
        localStorage.getItem("suite-ai-relay") ||
        localStorage.getItem("architex-relay-url-v1") ||
        location.origin;
      relayStorageUnavailable = false;
    } catch {
      relayInput.value = location.origin;
      relayStorageUnavailable = true;
    }
    setRelayStatus(
      relayStorageUnavailable
        ? localizedText(
            "Browser storage is unavailable. The current page origin is selected; saved relay settings could not be loaded.",
          )
        : "For a separate relay, allow this app origin: " + location.origin,
      relayStorageUnavailable,
    );
    updateRelayLink();
    relayDialog.showModal();
    relayInput.focus();
  };

  relayInput.oninput = () => {
    relayTestTicket++;
    relayDialog.removeAttribute("aria-busy");
    relayTestButton.disabled = false;
    setRelayStatus("Relay URL changed. Test this URL to check its connection.");
    updateRelayLink();
  };
  document.querySelector("#desktop-relay-save").onclick = () => {
    try {
      const origin = relayOrigin(relayInput.value.trim());
      try {
        saveRelayPreferences(origin);
        relayStorageUnavailable = false;
      } catch {
        relayStorageUnavailable = true;
        setRelayStatus(
          localizedText(
            "Browser storage is unavailable or full. The relay URL could not be saved.",
          ),
          true,
        );
        return;
      }
      relayInput.value = origin;
      updateRelayLink();
      setRelayStatus("Relay URL saved. Open or reload suite apps to use this connection.");
    } catch (error) {
      setRelayStatus(error?.message || String(error), true);
    }
  };

  relayTestButton.onclick = async () => {
    const ticket = ++relayTestTicket;
    const value = relayInput.value;
    const testHadFocus = document.activeElement === relayTestButton;
    relayTestButton.disabled = true;
    relayDialog.setAttribute("aria-busy", "true");
    setRelayStatus("Checking relay…");
    try {
      const origin = relayOrigin(value.trim());
      const response = await fetch(origin + "/api/health", {
        credentials: "omit",
        signal: AbortSignal.timeout(10000),
      });
      let data;
      try {
        data = await response.json();
      } catch {
        throw Error("The relay returned an invalid health response. Check the URL and try again.");
      }
      if (!response.ok || data.service !== "tlal-relay" || data.protocolVersion !== 2) {
        throw Error("Use a TLAL relay with protocol version 2.");
      }
      if (ticket !== relayTestTicket) return;
      setRelayStatus("Relay connected. Configure and test a provider in its settings.");
    } catch (error) {
      if (ticket === relayTestTicket) {
        const message = error?.name === "TimeoutError"
          ? "Relay check timed out after 10 seconds. Check the relay and try again."
          : error instanceof TypeError
            ? "Could not reach the relay. Check the URL and allow this app origin in the relay settings."
            : error?.message || String(error);
        setRelayStatus("Relay unavailable: " + message, true);
      }
    } finally {
      if (ticket === relayTestTicket) {
        relayDialog.removeAttribute("aria-busy");
        relayTestButton.disabled = false;
        if (
          testHadFocus &&
          document.activeElement === document.body &&
          relayDialog.open
        ) {
          relayTestButton.focus({ preventScroll: true });
        }
      }
    }
  };

  document.querySelector("#desktop-disk").onclick = () => SuiteDiskUI.open();
  let storageRequest = 0;
  async function storage() {
    const request = ++storageRequest;
    try {
      const files = (await SuiteDisk.all()).filter((entry) => entry.kind === "file");
      if (request !== storageRequest) return;
      const bytes = files.reduce((total, entry) => total + entry.size, 0);
      const fileCount = `${files.length} ${files.length === 1 ? "file" : "files"}`;
      document.querySelector("#desktop-storage").textContent =
        fileCount + " · " + (bytes / 1024 / 1024).toFixed(1) + " MB · Open disk →";
    } catch {
      if (request !== storageRequest) return;
      document.querySelector("#desktop-storage").textContent =
        "Open disk to check browser storage →";
    }
  }
  window.addEventListener("suite-disk-change", storage);
  storage();
})();
