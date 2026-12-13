(function () {
  "use strict";

  const installedApps = SuiteInstalledApps;
  const adapter = window.SuiteWorkspaceAdapter;
  const scriptUrl = document.currentScript.src;
  const $ = (id) => document.getElementById(id);
  const dialog = document.createElement("dialog");
  dialog.id = "suite-project-app-editor";
  dialog.setAttribute("aria-labelledby", "pa-title");
  dialog.innerHTML = `
    <form id="pa-form">
      <div class="pa-head">
        <h2 id="pa-title">Add project to desktop</h2>
        <button type="button" id="pa-close" aria-label="Close app settings">×</button>
      </div>
      <label id="pa-target-label">Save as
        <select id="pa-target"><option value="">New desktop app</option></select>
      </label>
      <label>Name<input id="pa-name" aria-describedby="pa-name-count" required></label>
      <small id="pa-name-count" class="pa-count"></small>
      <small id="pa-name-error" class="pa-field-error" hidden></small>
      <label>Description<textarea id="pa-description" rows="3" aria-describedby="pa-description-count"></textarea></label>
      <small id="pa-description-count" class="pa-count"></small>
      <small id="pa-description-error" class="pa-field-error" hidden></small>
      <label id="pa-entry-label">HTML entry point<select id="pa-entry"></select></label>
      <label>Logo (PNG, JPEG, WebP or SVG)
        <input id="pa-logo-file" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" aria-describedby="pa-logo-help" data-disk-label="Desktop app logo">
      </label>
      <small id="pa-logo-help">Choose a file up to 10 MB. SVG logos are cleaned and saved as PNG.</small>
      <img id="pa-logo" alt="App logo preview" hidden>
      <button type="button" id="pa-logo-clear">Use default logo</button>
      <label><input id="pa-network" type="checkbox"> Allow HTTPS fetch and external assets</label>
      <p class="pa-note">Runs in an isolated frame. Apps cannot access the desktop, local storage or your workspace. External assets and fetch are off by default. codeiX apps must be bundled static browser projects.</p>
      <div class="pa-actions">
        <button type="submit" id="pa-save">Add to desktop</button>
        <button type="button" id="pa-remove" hidden>Remove from desktop</button>
      </div>
      <small id="pa-dirty" class="pa-count"></small>
      <p id="pa-status" role="status"></p>
    </form>`;
  document.body.append(dialog);

  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = new URL("project-apps.css?v=project-app-touch-checkbox-label-20261213", scriptUrl).href;
  document.head.append(stylesheet);

  let record = null;
  let project = null;
  let baseline = "";
  let logo = "";
  let working = false;
  let canSave = true;
  let logoGeneration = 0;
  let formBaseline = null;
  let targetRequest = 0;
  let dialogOrigin = null;
  const maxLogoBytes = 10 * 1024 * 1024;
  const missingEntryMessage = "Add an .html file in codeiX, then reopen Add to desktop.";
  const textValidationStatus = "Shorten the fields marked in red before saving.";
  function newAppId() {
    if (window.crypto?.randomUUID) return "custom-" + window.crypto.randomUUID();

    const bytes = new Uint8Array(16);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else bytes.forEach((_value, index) => {
      bytes[index] = Math.floor(Math.random() * 256);
    });
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const uuid = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
    return "custom-" + uuid;
  }
  const hasHtmlEntry = (value) =>
    Boolean(value?.files?.some((file) => /\.html?$/i.test(file.path)));

  function status(message, isError = false) {
    const output = $("pa-status");
    output.classList.toggle("pa-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
  }

  function reportLogoSelectionCanceled() {
    const input = $("pa-logo-file");
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-errormessage");
    status("Logo selection canceled. The current logo and app settings are unchanged.");
    input.focus({ preventScroll: true });
  }

  function formSnapshot() {
    return {
      fields: JSON.stringify({
        name: $("pa-name").value,
        description: $("pa-description").value,
        entry: $("pa-entry").value,
        network: $("pa-network").checked,
      }),
      logo,
    };
  }

  function hasUnsavedFormChanges() {
    if (formBaseline === null) return false;
    const current = formSnapshot();
    return current.fields !== formBaseline.fields || current.logo !== formBaseline.logo;
  }

  function updateDirtyState() {
    $("pa-dirty").textContent = hasUnsavedFormChanges()
      ? "Unsaved app settings. Save to apply them."
      : "";
  }

  function setFormBaseline() {
    formBaseline = formSnapshot();
    updateDirtyState();
  }

  function confirmDiscardFormChanges(action) {
    if (!hasUnsavedFormChanges()) return true;
    if (confirm("Discard unsaved app settings and " + action + "?")) return true;
    status("Change canceled. Your unsaved app settings remain in the editor.");
    return false;
  }

  window.addEventListener("beforeunload", (event) => {
    if (!dialog.open || !hasUnsavedFormChanges()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  function errorMessage(error) {
    return error?.message || String(error);
  }

  function updateTextCount(input, output, errorOutput, limit, label) {
    const length = Array.from(input.value).length;
    const overLimit = length > limit;
    output.textContent =
      `${length} / ${limit} ${length === 1 ? "character" : "characters"}` +
      (overLimit ? " · over limit" : "");
    input.toggleAttribute("aria-invalid", overLimit);
    errorOutput.textContent = overLimit
      ? `${label} must be ${limit} characters or fewer.`
      : "";
    errorOutput.hidden = !overLimit;
    if (overLimit) input.setAttribute("aria-errormessage", errorOutput.id);
    else {
      input.removeAttribute("aria-errormessage");
    }
    input.setCustomValidity(overLimit ? `${label} must be ${limit} characters or fewer.` : "");
    output.classList.toggle("pa-count-error", overLimit);
    return !overLimit;
  }

  function updateTextCounts() {
    const nameValid = updateTextCount(
      $("pa-name"),
      $("pa-name-count"),
      $("pa-name-error"),
      150,
      "Name",
    );
    const descriptionValid = updateTextCount(
      $("pa-description"),
      $("pa-description-count"),
      $("pa-description-error"),
      3000,
      "Description",
    );
    return nameValid && descriptionValid;
  }

  function setWorking(value) {
    working = value;
    if (value) dialog.setAttribute("aria-busy", "true");
    else dialog.removeAttribute("aria-busy");
    for (const id of [
      "pa-target", "pa-name", "pa-description", "pa-entry", "pa-logo-file",
      "pa-network", "pa-save", "pa-remove", "pa-close",
    ]) {
      $(id).disabled = value || (id === "pa-save" && !canSave);
    }
    $("pa-logo-clear").disabled = value || !logo;
  }

  function logoPreview() {
    const preview = $("pa-logo");
    $("pa-logo-clear").disabled = working || !logo;
    preview.hidden = !logo;
    if (!logo) {
      preview.removeAttribute("src");
      return;
    }
    const source = logo;
    preview.onerror = () => {
      if (preview.getAttribute("src") !== source) return;
      preview.hidden = true;
      status("The saved logo could not be displayed. Choose a new logo or use the default.", true);
    };
    preview.src = source;
  }

  function sanitizeSvg(source) {
    const document = new DOMParser().parseFromString(source, "image/svg+xml");
    const svg = document.documentElement;
    if (document.querySelector("parsererror") || svg?.localName !== "svg") {
      throw Error("Choose a valid SVG logo.");
    }

    const unsafeElements = new Set([
      "script", "foreignObject", "iframe", "object", "embed", "audio",
      "video", "animate", "animateMotion", "animateTransform", "set", "style",
    ]);
    for (const node of [svg, ...svg.querySelectorAll("*")]) {
      if (unsafeElements.has(node.localName)) {
        node.remove();
        continue;
      }
      for (const attribute of [...node.attributes]) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (name.startsWith("on") || name === "style") {
          node.removeAttribute(attribute.name);
          continue;
        }
        if (
          ["href", "xlink:href", "src"].includes(name) &&
          value &&
          !value.startsWith("#") &&
          !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)
        ) {
          throw Error("SVG logos cannot load external resources.");
        }
        for (const match of value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
          if (!match[2].startsWith("#")) {
            throw Error("SVG logos cannot load external resources.");
          }
        }
      }
    }
    return new XMLSerializer().serializeToString(svg);
  }

  function fields(value) {
    logoGeneration++;
    $("pa-logo-file").value = "";
    $("pa-name").value = value?.name || project?.name || "";
    $("pa-description").value = value?.description || project?.brief || "";
    updateTextCounts();
    $("pa-network").checked = !!value?.network;
    if (!value && $("pa-entry").options.length) $("pa-entry").selectedIndex = 0;
    logo = value?.logo || "";
    logoPreview();
  }

  async function open(existing = null) {
    if (working) {
      if (!dialog.open) dialog.showModal();
      status("Finish the current app operation before opening another app.", true);
      return;
    }
    if (
      dialog.open &&
      !confirmDiscardFormChanges("open another app")
    ) return;
    if (!dialog.open) dialogOrigin = document.activeElement;
    const request = ++targetRequest;
    canSave = true;
    record = existing;
    project = null;
    baseline = "";
    $("pa-target").disabled = false;
    $("pa-save").disabled = false;
    status("");
    $("pa-target-label").hidden = !!existing;
    $("pa-entry-label").hidden = true;
    $("pa-remove").hidden = !existing;
    $("pa-title").textContent = existing ? "App settings" : "Add project to desktop";
    $("pa-save").textContent = existing ? "Save app settings" : "Add to desktop";

    if (!existing) {
      if (adapter?.isBusy?.()) throw Error("Wait for the active edit to finish.");
      project = adapter.snapshot();
      baseline = JSON.stringify(project);
      const targets = $("pa-target");
      targets.replaceChildren(new Option("New desktop app", ""));
      status("Loading saved apps…");
      if (!dialog.open) dialog.showModal();
      setWorking(true);

      let installed;
      try {
        installed = await installedApps.list();
      } catch (error) {
        if (request !== targetRequest) return;
        throw error;
      } finally {
        if (request === targetRequest) setWorking(false);
      }
      if (request !== targetRequest) return;
      for (const app of installed) {
        if (app.source === adapter.name) {
          targets.add(new Option("Update " + app.name, app.id));
        }
      }

      $("pa-entry-label").hidden = adapter.name !== "codeiX";
      $("pa-entry").replaceChildren();
      if (adapter.name === "codeiX") {
        const entries = project.files.filter((file) => /\.html?$/i.test(file.path));
        canSave = hasHtmlEntry(project);
        for (const file of entries) $("pa-entry").add(new Option(file.path, file.path));
        if (!canSave) status(missingEntryMessage);
      }
    }

    if (request !== targetRequest) return;
    fields(existing);
    setFormBaseline();
    $("pa-save").disabled = working || !canSave;
    if (!dialog.open) dialog.showModal();
    $(existing ? "pa-name" : "pa-target").focus();
  }

  $("pa-target").onchange = async () => {
    if (working) {
      $("pa-target").value = record?.id || "";
      return;
    }
    const id = $("pa-target").value;
    if (!confirmDiscardFormChanges("load a different desktop app")) {
      $("pa-target").value = record?.id || "";
      return;
    }
    const request = ++targetRequest;
    setWorking(true);
    status("Loading selected desktop app…");
    try {
      const next = id ? await installedApps.get(id) : null;
      if (request !== targetRequest) return;
      if (id && !next) throw Error("This desktop app was removed. Refresh and choose another project.");
      record = next;
      canSave = Boolean(record) || adapter.name !== "codeiX" || hasHtmlEntry(project);
      fields(record);
      if (record && $("pa-entry").querySelector("option")) $("pa-entry").value = record.entry;
      setFormBaseline();
      $("pa-save").textContent = record ? "Update desktop app" : "Add to desktop";
      status(canSave ? "" : missingEntryMessage);
    } catch (error) {
      if (request === targetRequest) {
        $("pa-target").value = record?.id || "";
        status(errorMessage(error), true);
      }
    } finally {
      if (request === targetRequest) {
        setWorking(false);
      }
    }
  };

  $("pa-logo-clear").onclick = () => {
    logoGeneration++;
    logo = "";
    $("pa-logo-file").value = "";
    $("pa-logo-file").removeAttribute("aria-invalid");
    $("pa-logo-file").removeAttribute("aria-errormessage");
    logoPreview();
    updateDirtyState();
    status("Using the default app logo.");
  };

  for (const id of ["pa-name", "pa-description", "pa-entry", "pa-network"]) {
    $(id).addEventListener("input", () => {
      const textValid = updateTextCounts();
      if (textValid && $("pa-status").textContent === textValidationStatus)
        status("");
      updateDirtyState();
    });
    $(id).addEventListener("change", updateDirtyState);
  }

  $("pa-logo-file").addEventListener("cancel", reportLogoSelectionCanceled);
  $("pa-logo-file").onchange = async (event) => {
    event.target.removeAttribute("aria-invalid");
    event.target.removeAttribute("aria-errormessage");
    if (working) {
      event.target.value = "";
      return;
    }
    const request = ++logoGeneration;
    try {
      const file = event.target.files[0];
      if (!file) {
        reportLogoSelectionCanceled();
        return;
      }
      if (file.size > maxLogoBytes) throw Error("Choose a logo that is 10 MB or smaller.");
      setWorking(true);
      status("Preparing app logo…");
      const blob = /\.svg$/i.test(file.name) || file.type === "image/svg+xml"
        ? new Blob([sanitizeSvg(await file.text())], { type: "image/svg+xml" })
        : file;
      if (request !== logoGeneration) return;

      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        if (request !== logoGeneration) return;
        if (!image.naturalWidth || !image.naturalHeight) {
          throw Error("The selected logo has no usable image dimensions.");
        }
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 256 / image.naturalWidth, 256 / image.naturalHeight);
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        logo = canvas.toDataURL("image/png");
        logoPreview();
        updateDirtyState();
        status("Logo ready. Save to update the desktop app.");
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (request === logoGeneration) {
        event.target.setAttribute("aria-invalid", "true");
        event.target.setAttribute("aria-errormessage", "pa-status");
        status(errorMessage(error), true);
      }
    } finally {
      if (request === logoGeneration) event.target.value = "";
      setWorking(false);
    }
  };

  $("pa-form").onsubmit = async (event) => {
    event.preventDefault();
    if (working) return;
    if (!updateTextCounts()) {
      status(textValidationStatus, true);
      $("pa-form").reportValidity();
      return;
    }
    setWorking(true);
    try {
      const canBuildSnapshot =
        project && (adapter.name !== "codeiX" || hasHtmlEntry(project));
      if (project && !canBuildSnapshot && !record) {
        throw Error(missingEntryMessage);
      }
      if (canBuildSnapshot && JSON.stringify(adapter.snapshot()) !== baseline) {
        throw Error("The source project changed. Close this dialog and reopen Add to desktop.");
      }

      let next;
      if (canBuildSnapshot) {
        const source = adapter.name;
        const entry = source === "codeiX" ? $("pa-entry").value : "";
        next = {
          id: record?.id || newAppId(),
          source,
          project,
          entry,
          html: installedApps.build(source, project, entry),
        };
      } else {
        if (!record) throw Error("Choose a project first.");
        next = { ...record };
      }

      next = {
        ...next,
        name: $("pa-name").value,
        description: $("pa-description").value,
        logo,
        network: $("pa-network").checked,
      };
      record = await installedApps.save(next, record?.revision || 0);
      if (project) {
        const targets = $("pa-target");
        let target = [...targets.options].find((option) => option.value === record.id);
        if (!target) {
          target = new Option("Update " + record.name, record.id);
          targets.add(target);
        } else {
          target.textContent = "Update " + record.name;
        }
        targets.value = record.id;
        $("pa-save").textContent = "Update desktop app";
      } else {
        $("pa-save").textContent = "Save app settings";
      }
      setFormBaseline();
      status(
        project && !canBuildSnapshot
          ? "App settings saved. The installed snapshot is unchanged because this project has no HTML entry."
          : "Saved. Your app is available on the desktop.",
      );
    } catch (error) {
      status(errorMessage(error), true);
    } finally {
      setWorking(false);
    }
  };

  $("pa-remove").onclick = async () => {
    const draftWarning = hasUnsavedFormChanges()
      ? " Unsaved app settings will also be discarded."
      : "";
    if (working || !record) return;
    if (!confirm("Remove " + record.name + " from the desktop? Its installed snapshot will be deleted; the source editor project stays unchanged." + draftWarning)) {
      status("Removal canceled. The installed app and its settings are unchanged.");
      return;
    }
    setWorking(true);
    status("Removing app from the desktop…");
    try {
      await installedApps.remove(record.id, record.revision);
      dialog.close();
    } catch (error) {
      status(errorMessage(error), true);
    } finally {
      setWorking(false);
    }
  };

  $("pa-close").onclick = () => {
    if (!working && confirmDiscardFormChanges("close the editor")) dialog.close();
  };
  dialog.addEventListener("cancel", (event) => {
    if (working || !confirmDiscardFormChanges("close the editor")) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (hasUnsavedFormChanges()) {
      fields(record);
      setFormBaseline();
    }
    const origin = dialogOrigin;
    dialogOrigin = null;
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    const usable = (target) =>
      target?.isConnected &&
      target !== document.body &&
      target !== document.documentElement &&
      !target.matches(":disabled") &&
      target.getClientRects().length &&
      !target.closest("[inert]") &&
      (!topDialog || topDialog.contains(target));
    const target = [
      origin,
      $("installed-settings"),
      document.querySelector("#desktop-search"),
      $("project-add-desktop"),
    ].find(usable);
    target?.focus({ preventScroll: true });
  });
  dialog.addEventListener("keydown", (event) => event.stopPropagation());

  if (adapter?.name === "codeiX") {
    const button = document.createElement("button");
    button.type = "button";
    button.id = "project-add-desktop";
    button.textContent = "Add to desktop";
    button.onclick = () => open().catch((error) => {
      status(errorMessage(error), true);
      if (!dialog.open) dialog.showModal();
    });
    document.querySelector("header").append(button);
  }

  window.SuiteProjectAppUI = { open };

  // Opening an installed snapshot is explicit and uses the editor's native restore path.
  if (adapter?.name === "codeiX") {
    const id = new URLSearchParams(location.search).get("desktopApp");
    const clearDesktopAppLaunch = () => {
      const url = new URL(location.href);
      url.searchParams.delete("desktopApp");
      window.history.replaceState?.(null, "", url.pathname + url.search + url.hash);
    };
    if (id) (async () => {
      try {
        const app = await installedApps.get(id);
        if (!app || app.source !== adapter.name) throw Error("Installed source project not found.");
        if (!confirm("Load " + app.name + " into " + adapter.name + "? Export unsaved editor work first.")) {
          status("Load canceled. The current project is unchanged.");
          clearDesktopAppLaunch();
          return;
        }
        const value = await adapter.validate(app.project, adapter.snapshot());
        await adapter.restore(value);
        clearDesktopAppLaunch();
      } catch (error) {
        status(errorMessage(error), true);
        dialog.showModal();
      }
    })();
  }
})();
