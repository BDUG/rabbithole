/* Server-backed editor projects. Browser recovery is retained as an independent fallback. */
(function (root) {
  "use strict";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const errorMessage = (error) => error?.message || String(error);
  async function request(app, data) {
    let response;
    try {
      response = await fetch("/api/projects", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Architex-Request": "1",
        },
        body: JSON.stringify({ app, ...data }),
      });
    } catch {
      throw Error(
        "Could not reach the Python suite server. Start server/server.py, then try again.",
      );
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw Error("Project server unavailable. Start the Python suite server.");
    }
    if (!response.ok)
      throw Object.assign(Error(result.error || "Project request failed"), {
        conflict: response.status === 409,
      });
    return result;
  }
  function fileRecord(file) {
    return file.arrayBuffer().then((buffer) => {
      let binary = "";
      const bytes = new Uint8Array(buffer);
      for (let offset = 0; offset < bytes.length; offset += 32768)
        binary += String.fromCharCode(
          ...bytes.subarray(offset, offset + 32768),
        );
      return {
        path: file.webkitRelativePath || file.name,
        encoding: "base64",
        content: btoa(binary),
      };
    });
  }
  function mount(app, adapter) {
    const panel = document.createElement("details");
    panel.className = "server-projects";
    panel.innerHTML = `
      <summary>Server projects &amp; files</summary>
      <div class="sp-actions">
        <select aria-label="Saved server projects"></select>
        <button data-action="refresh">Refresh</button>
        <button data-action="open">Open project</button>
        <button data-action="save">Save now</button>
        <button data-action="copy">Save as new project</button>
      </div>
      <p class="sp-status" role="status"></p>
      <p class="sp-root"></p>
      <div class="sp-actions">
        <input aria-label="Project folder path" placeholder="Folder path, e.g. docs/examples">
        <button data-action="folder">New folder</button>
      </div>
      <div class="sp-tree" aria-label="Server project files"></div>`;
    (document.querySelector("header") || document.body.firstChild).after(panel);
    const status = panel.querySelector(".sp-status"),
      select = panel.querySelector("select"),
      openButton = panel.querySelector('[data-action="open"]'),
      tree = panel.querySelector(".sp-tree"),
      folderInput = panel.querySelector("input");
    let selected = null,
      folders = [],
      timer,
      working = false,
      revision = 0,
      savedRevision = 0,
      suspended = false,
      blocked = false,
      opening = false,
      inFlight = null,
      reportedSaveErrors = new WeakSet(),
      refreshSequence = 0,
      lastObserved;
    function updateOpenButton() {
      openButton.disabled = !select.value || working || opening || adapter.busy();
    }
    const marker = "suite-server-project/" + app;
    const report = (text, isError = false) => {
      status.classList.toggle("sp-error", isError);
      status.setAttribute("role", isError ? "alert" : "status");
      status.setAttribute("aria-live", isError ? "assertive" : "polite");
      status.textContent = text;
    };
    const reportError = (error) => {
      if (error && typeof error === "object" && reportedSaveErrors.has(error))
        return;
      report(error?.message || String(error), true);
    };
    const pending = () => revision !== savedRevision;
    function changed() {
      if (suspended) return;
      const observed = signature();
      if (observed === lastObserved) return;
      lastObserved = observed;
      revision++;
      try {
        localStorage.setItem(marker + "/pending", "1");
      } catch {}
      clearTimeout(timer);
      if (!blocked && !opening)
        timer = setTimeout(
          () => save().catch(reportError),
          500,
        );
    }
    async function refresh() {
      const requestSequence = ++refreshSequence;
      select.setAttribute("aria-busy", "true");
      try {
        const result = await request(app, { action: "list" });
        if (requestSequence !== refreshSequence) return result;

        const placeholder = new Option(
          result.projects.length ? "Select a saved project…" : "No saved projects yet",
          "",
        );
        placeholder.disabled = !result.projects.length;
        select.replaceChildren(
          placeholder,
          ...result.projects.map(
            (project) =>
              new Option(
                project.name +
                  " · " +
                  project.id.slice(-6) +
                  " · revision " +
                  project.revision,
                project.id,
              ),
          ),
        );
        if (selected) select.value = selected.id;
        updateOpenButton();
        return result;
      } finally {
        if (requestSequence === refreshSequence) {
          select.setAttribute("aria-busy", "false");
          updateOpenButton();
        }
      }
    }
    function signature() {
      const value = adapter.snapshot();
      return JSON.stringify({
        state: value.state,
        folders: [...new Set([...folders, ...(value.folders || [])])],
      });
    }
    function snapshot() {
      const value = adapter.snapshot();
      return {
        ...value,
        folders: [...new Set([...folders, ...(value.folders || [])])],
      };
    }
    function renderTree() {
      const activeElement = document.activeElement;
      const focusedRow = activeElement?.closest(".sp-tree [data-path]");
      const focusedPath = focusedRow?.dataset.path;
      const focusedAction = activeElement?.closest("button")?.textContent.trim();
      tree.setAttribute("aria-busy", String(working || opening));
      tree.replaceChildren();
      const value = snapshot(),
        paths = value.files.map((file) => file.path),
        directories = new Set(value.folders || []);
      for (const path of paths) {
        let parts = path.split("/");
        while (parts.length > 1) {
          parts.pop();
          directories.add(parts.join("/"));
        }
      }
      for (const [path, isFolder] of [
        ...[...directories].sort().map((path) => [path, true]),
        ...paths.sort().map((path) => [path, false]),
      ]) {
        const row = document.createElement("div"),
          label = document.createElement("span");
        row.dataset.path = path;
        label.textContent = (isFolder ? "▸ " : "") + path;
        row.append(label);
        if (!isFolder) {
          const download = document.createElement("button");
          download.textContent = "Download";
          download.setAttribute("aria-label", "Download " + path);
          download.disabled = working || opening || adapter.busy();
          download.onclick = async () => {
            const file = value.files.find((f) => f.path === path),
              bytes =
                file.encoding === "base64"
                  ? Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0))
                  : file.content,
              url = URL.createObjectURL(new Blob([bytes])),
              link = document.createElement("a");
            link.href = url;
            link.download = path.split("/").pop();
            const destination =
              root.SuiteDiskUI?.getDestination?.() || "computer";
            download.disabled = true;
            download.textContent = "Preparing…";
            try {
              const prepared = root.SuiteDiskUI
                ? await root.SuiteDiskUI.download(link)
                : (link.click(), true);
              if (prepared === false)
                throw Error("Could not prepare this file for export. Check the Virtual disk status and retry.");
              report(
                (destination === "disk"
                  ? "Export prepared for the Virtual disk: "
                  : "Download started: ") + path,
              );
            } catch (error) {
              reportError(error);
            } finally {
              setTimeout(() => URL.revokeObjectURL(url), 30000);
              if (download.isConnected) {
                download.disabled = false;
                download.textContent = "Download";
              }
            }
          };
          row.append(download);
        }
        for (const action of ["Rename", "Delete"]) {
          const button = document.createElement("button");
          button.textContent = action;
          button.setAttribute("aria-label", action + " " + path);
          button.disabled = working || opening || adapter.busy();
          button.onclick = async () => {
            try {
              if (working || opening || adapter.busy())
                throw Error("Finish the current operation first");
              if (action === "Rename") {
                const form = document.createElement("form"),
                  input = document.createElement("input"),
                  submit = document.createElement("button"),
                  cancel = document.createElement("button");
                input.value = path;
                input.setAttribute("aria-label", "New project-relative path for " + path);
                input.required = true;
                submit.type = "submit";
                submit.textContent = "Save path";
                cancel.type = "button";
                cancel.textContent = "Cancel";
                label.hidden = true;
                button.hidden = true;
                cancel.onclick = () => {
                  form.remove();
                  label.hidden = false;
                  button.hidden = false;
                  button.focus();
                };
                input.onkeydown = (event) => {
                  if (!event.isComposing && event.key === "Escape") {
                    event.preventDefault();
                    cancel.click();
                  }
                };
                form.onsubmit = async (event) => {
                  event.preventDefault();
                  try {
                    if (working || opening || adapter.busy())
                      throw Error("Finish the current operation first");
                    const target = input.value.trim();
                    if (!target || target === path) {
                      cancel.click();
                      return;
                    }
                    if (!safe(target))
                      throw Error("Use a relative path with no empty, dot or parent segments");
                    const all = [...directories, ...paths];
                    if (
                      all.some((p) => p === target || p.startsWith(target + "/")) ||
                      target.startsWith(path + "/") ||
                      paths.some((p) => target.startsWith(p + "/"))
                    )
                      throw Error("Target already exists or is inside the source folder");
                    const map = (p) =>
                      p === path || (isFolder && p.startsWith(path + "/"))
                        ? target + p.slice(path.length)
                        : p;
                    if (paths.some((p) => p === path || (isFolder && p.startsWith(path + "/"))))
                      adapter.repath(map);
                    folders = folders.map(map).filter(Boolean);
                    changed();
                    renderTree();
                    await save();
                    status("Project path renamed.");
                    const renamedRow = [...tree.children].find(
                      (candidate) => candidate.dataset.path === target,
                    );
                    [...(renamedRow?.querySelectorAll("button") || [])]
                      .find((candidate) => candidate.textContent === "Rename")
                      ?.focus();
                  } catch (error) {
                    reportError(error);
                  }
                };
                form.append(input, submit, cancel);
                row.append(form);
                input.focus();
                input.select();
                return;
              }
              if (
                !confirm(
                  "Delete " +
                    path +
                    " from this project? Previous server revisions remain on disk.",
                )
              ) {
                report("Deletion canceled. The server project files are unchanged.");
                return;
              }
              const map = (p) => (p === path || (isFolder && p.startsWith(path + "/")) ? null : p);
              if (
                paths.some(
                  (p) => p === path || (isFolder && p.startsWith(path + "/")),
                )
              )
                adapter.repath(map);
              folders = folders.map(map).filter(Boolean);
              changed();
              renderTree();
              await save();
              (tree.querySelector("button") || panel.querySelector('[data-action="folder"]'))?.focus();
            } catch (error) {
              reportError(error);
            }
          };
          row.append(button);
        }
        tree.append(row);
      }
      if (focusedRow) {
        const restoredRow = [...tree.children].find(
          (row) => row.dataset.path === focusedPath,
        );
        const restoredAction = [...(restoredRow?.querySelectorAll("button") || [])].find(
          (button) => button.textContent.trim() === focusedAction,
        );
        if (restoredAction) restoredAction.focus({ preventScroll: true });
        else (tree.querySelector("button") || panel.querySelector('[data-action="folder"]'))?.focus();
      }
    }
    function save(asCopy = false) {
      if (inFlight)
        return inFlight.then(() =>
          pending() || asCopy ? save(asCopy) : undefined,
        );
      inFlight = performSave(asCopy).finally(() => {
        inFlight = null;
      });
      return inFlight;
    }
    async function performSave(asCopy = false) {
      clearTimeout(timer);
      if (opening) throw Error("Wait for the project to open");
      if (working) {
        if (asCopy) throw Error("Wait for the current save");
        return;
      }
      if (adapter.busy())
        throw Error("Finish the current import or operation before saving");
      if (blocked === "conflict" && !asCopy)
        throw Error(
          "Server save is paused. Reopen the project or save as a new project to preserve your changes.",
        );
      const activeElement = document.activeElement;
      const focusedTreeRow = activeElement?.closest(".sp-tree [data-path]");
      const focusedPath = focusedTreeRow?.dataset.path || "";
      const focusedAction = activeElement?.closest("button")?.textContent.trim() || "";
      const treeHadFocus = tree.contains(activeElement);
      working = true;
      updateOpenButton();
      tree.setAttribute("aria-busy", "true");
      for (const button of tree.querySelectorAll("button")) button.disabled = true;
      const captured = revision;
      try {
        const value = snapshot(),
          result = await request(app, {
            action: "save",
            ...(selected && !asCopy
              ? { id: selected.id, expectedRevision: selected.revision }
              : {}),
            name: adapter.name(),
            ...value,
          });
        selected = result;
        savedRevision = captured;
        blocked = false;
        try {
          localStorage.setItem(marker, result.id);
          if (!pending()) localStorage.removeItem(marker + "/pending");
        } catch {}
        panel.querySelector(".sp-root").textContent =
          "Project root: " + result.root + " · Files: " + result.filesRoot;
        report(
          "Saved on Python server · revision " +
            result.revision +
            (pending() ? " · newer edits waiting" : ""),
        );
        await refresh().catch((error) =>
          report(
            "Saved revision " +
              result.revision +
              "; project list unavailable: " +
              errorMessage(error),
            true,
          ),
        );
        renderTree();
      } catch (error) {
        blocked = error.conflict ? "conflict" : true;
        if (error && typeof error === "object") reportedSaveErrors.add(error);
        const recovery = error.conflict
          ? " Reopen the project or use Save as new project to resolve the conflict."
          : " Use Save now to retry.";
        report(
          "Server save not confirmed: " +
            errorMessage(error) +
            recovery +
            " Browser recovery and downloads remain available.",
          true,
        );
        throw error;
      } finally {
        working = false;
        tree.setAttribute("aria-busy", "false");
        updateOpenButton();
        for (const button of tree.querySelectorAll("button"))
          button.disabled = opening || adapter.busy();
        if (treeHadFocus && document.activeElement === document.body) {
          const row = [...tree.children].find(
            (candidate) => candidate.dataset.path === focusedPath,
          );
          const action = [...(row?.querySelectorAll("button") || [])].find(
            (candidate) => candidate.textContent.trim() === focusedAction,
          );
          if (action && !action.disabled) action.focus({ preventScroll: true });
          else
            (tree.querySelector("button:not(:disabled)") ||
              panel.querySelector('[data-action="folder"]'))?.focus();
        }
        if (pending() && !blocked)
          timer = setTimeout(() => save().catch(reportError), 500);
      }
    }
    async function open(id, automatic = false) {
      if (!id) throw Error("Select a server project");
      if (working || opening || adapter.busy())
        throw Error("Finish the current operation first");
      if (
        !automatic &&
        !confirm(
          "Open this server project? Save the current project or download its recovery first if you need to keep it.",
        )
      ) {
        report("Open canceled. The current project is unchanged.");
        return;
      }
      opening = true;
      updateOpenButton();
      tree.setAttribute("aria-busy", "true");
      for (const button of tree.querySelectorAll("button")) button.disabled = true;
      clearTimeout(timer);
      const before = revision;
      try {
        const result = await request(app, { action: "open", id });
        if (before !== revision)
          throw Error(
            "Editor changed while opening; saved server contents were not applied",
          );
        suspended = true;
        try {
          await adapter.restore(clone(result.state), result.files);
          folders = result.folders;
          selected = result;
          blocked = false;
          savedRevision = revision;
          lastObserved = signature();
          try {
            localStorage.setItem(marker, id);
            localStorage.removeItem(marker + "/pending");
          } catch {}
        } finally {
          suspended = false;
        }
        panel.querySelector(".sp-root").textContent =
          "Project root: " + result.root + " · Files: " + result.filesRoot;
        report("Opened server project · revision " + result.revision);
        renderTree();
        await refresh();
      } finally {
        opening = false;
        updateOpenButton();
        tree.setAttribute("aria-busy", "false");
        for (const button of tree.querySelectorAll("button"))
          button.disabled = working || adapter.busy();
      }
    }
    for (const button of panel.querySelectorAll("[data-action]"))
      button.onclick = async () => {
        try {
          switch (button.dataset.action) {
            case "refresh":
              await refresh();
              renderTree();
              break;
            case "open":
              await open(select.value);
              break;
            case "save":
              await save();
              break;
            case "copy":
              await save(true);
              break;
            case "folder": {
              const path = folderInput.value.trim();
              if (!safe(path)) throw Error("Use a relative folder path");
              if (working || opening)
                throw Error("Wait for the current save or open");
              if (
                snapshot().files.some(
                  (f) => f.path === path || path.startsWith(f.path + "/"),
                )
              )
                throw Error("A file cannot be used as a folder");
              folders.push(path);
              changed();
              renderTree();
              await save();
              folderInput.value = "";
              break;
            }
          }
        } catch (error) {
          reportError(error);
        }
      };
    select.addEventListener("change", updateOpenButton);
    updateOpenButton();
    window.addEventListener("beforeunload", (event) => {
      if (pending() || working) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    lastObserved = signature();
    const ready = (async () => {
      try {
        await refresh();
        const id = cached(marker);
        if (id && !cached(marker + "/pending")) await open(id, true);
        else {
          report(
            id
              ? "Unsaved browser recovery retained. Save as a new project or open a saved project."
              : "Save to create a persistent project on the Python server.",
          );
          renderTree();
        }
      } catch (error) {
        reportError(error);
      }
    })();
    return {
      changed,
      save,
      ready,
      refresh,
      get current() {
        return selected;
      },
      get pending() {
        return pending();
      },
    };
  }
  function safe(path) {
    return (
      typeof path === "string" &&
      path.length <= 512 &&
      !/[\\:\x00-\x1f]/.test(path) &&
      !path.split("/").some((p) => !p || p === "." || p === "..")
    );
  }
  function text(file) {
    if (file.encoding !== "base64") return file.content;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0)),
    );
  }
  function cached(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  root.SuiteServerProjects = { mount, fileRecord, request, text, cached };
})(window);
