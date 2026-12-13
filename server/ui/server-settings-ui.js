/* Server changes are reviewed and explicitly approved before application. */
(() => {
    "use strict";
    const labels = {
        projects_root: "Server project storage root",
        agent_state_dir: "Persistent coding-agent state directory",
        bind: "Listening address",
        port: "Port (0 selects an available port)",
        config: "Provider configuration file",
        search_config: "Google search configuration file",
        skills_db: "Skill catalog database",
        skills_offline: "Keep skill catalog offline",
        allow_origin: "Additional trusted origins (one per line)",
        allow_workflow_command: "Allowed workflow executables (one per line)",
        workflow_cwd: "Workflow working directory",
        agent_workspace: "Coding-agent workspace",
        disable_agent: "Disable coding agent",
        agent_no_commands: "Disable coding-agent commands",
        agent_allow_command: "Allowed agent executables (one per line)",
        agent_navigation_dir: "Code navigation service directory",
        agent_embedding_dir: "Local embedding model directory"
    };
    const lists = new Set([ "allow_origin", "allow_workflow_command", "agent_allow_command" ]);
    const bools = new Set([ "skills_offline", "disable_agent", "agent_no_commands" ]);
    const button = document.createElement("button");
    button.textContent = "Server settings";
    button.type = "button";
    button.className = "server-settings-open";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-controls", "server-settings-dialog");
    document.querySelector("main header").append(button);
    const dialog = document.createElement("dialog");
    dialog.id = "server-settings-dialog";
    dialog.className = "server-settings-dialog";
    dialog.setAttribute("aria-labelledby", "server-settings-title");
    dialog.innerHTML = `
        <form>
            <header>
                <div>
                    <small>Relay administration</small>
                    <h2 id="server-settings-title">Server settings</h2>
                </div>
                <button type="button" data-close aria-label="Close server settings">×</button>
            </header>
            <p>Review changes, then explicitly approve them. Command permissions and additional origins can change live. Other settings take effect after a server restart.</p>
            <p data-file></p>
            <p data-pending role="status"></p>
            <p data-dirty class="small-note" role="status" aria-live="polite" aria-atomic="true"></p>
            <div data-fields class="server-settings-fields"></div>
            <p>Blank optional paths use the server defaults. For agent commands, enable “Use default executables” to use installed Python, Node, npm, Git and sh. Commands run with this server’s operating-system permissions.</p>
            <label>
                <input type="checkbox" data-default>
                Use default agent executables
            </label>
            <section data-review hidden>
                <h3>Review changes</h3>
                <p>Live command changes require agent runs and workflow jobs to be paused or finished. Restart changes are saved; this action does not restart the server.</p>
                <div data-changes></div>
                <label>
                    <input type="checkbox" data-approval>
                    I approve these exact changes, including any command permissions or trusted origins.
                </label>
                <button type="button" data-apply class="primary" disabled>Approve and apply changes</button>
            </section>
            <p data-status role="status" aria-live="polite" tabindex="-1"></p>
            <footer>
                <button type="button" data-reload>Reload settings</button>
                <button type="submit" class="primary">Review changes</button>
                <button type="button" data-cancel>Cancel</button>
            </footer>
        </form>
    `;
    document.body.append(dialog);
    const $ = selector => dialog.querySelector(selector);
    const reviewButton = dialog.querySelector('button[type="submit"]');
    let state, review, busy = false, settingsBaseline = null;
    reviewButton.disabled = true;
    function setStatus(message, isError = false) {
        const output = $("[data-status]");
        output.classList.toggle("server-settings-error", isError);
        output.setAttribute("role", isError ? "alert" : "status");
        output.setAttribute("aria-live", isError ? "assertive" : "polite");
        output.textContent = message;
    }
    function settingsSnapshot() {
        return JSON.stringify({
            fields: [...$('[data-fields]').querySelectorAll('input, textarea, select')].map(control => [
                control.name,
                control.type === 'checkbox' ? control.checked : control.value
            ]),
            useDefaultExecutables: $('[data-default]').checked
        });
    }
    function hasUnsavedSettings() {
        return settingsBaseline !== null && settingsSnapshot() !== settingsBaseline;
    }
    function updateDirtyIndicator() {
        $("[data-dirty]").textContent = hasUnsavedSettings()
            ? "Unsaved server settings. Review and apply changes to save."
            : "";
    }
    function confirmDiscardSettings() {
        return !hasUnsavedSettings() || window.confirm('Discard unsaved server setting changes?');
    }
    window.addEventListener('beforeunload', event => {
        if (!hasUnsavedSettings()) return;
        event.preventDefault();
        event.returnValue = '';
    });
    async function request(data) {
        let response;
        try {
            response = await fetch("/api/admin/server-settings", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Architex-Admin": "1"
                },
                body: JSON.stringify(data)
            });
        } catch {
            throw new Error("Could not reach the relay. Check the connection and try again.");
        }
        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error("The relay returned an invalid server-settings response.");
        }
        if (!result || typeof result !== "object" || Array.isArray(result)) {
            throw new Error("The relay returned an invalid server-settings response.");
        }
        if (!response.ok) throw new Error(result.error || "Server settings request failed");
        return result;
    }
    function invalidate() {
        review = null;
        $("[data-review]").hidden = true;
        $("[data-approval]").checked = false;
        $("[data-apply]").disabled = true;
    }
    function render(next) {
        state = next;
        invalidate();
        $("[data-fields]").replaceChildren();
        $("[data-file]").textContent = `Private settings file: ${state.file} · Listening port: ${state.listeningPort}`;
        $("[data-pending]").textContent = state.restartRequired.length
            ? `Restart pending: ${state.restartRequired.map(key => labels[key]).join(", ")}. Explicit startup flags override saved settings.`
            : "No restart pending. Explicit startup flags override saved settings.";
        for (const [key, label] of Object.entries(labels)) {
            const wrapper = document.createElement("label");
            const timing = state.liveFields.includes(key)
                ? "applies live"
                : "takes effect after restart";
            wrapper.textContent = `${label} · ${timing}`;
            const input = document.createElement(lists.has(key) ? "textarea" : "input");
            input.name = key;
            if (bools.has(key)) {
                input.type = "checkbox";
                input.checked = state.settings[key];
            } else {
                if (key === "port") {
                    input.type = "number";
                    input.min = 0;
                    input.max = 65535;
                }
                input.value = lists.has(key)
                    ? (state.settings[key] || []).join("\n")
                    : state.settings[key] ?? "";
            }
            wrapper.append(input);
            $("[data-fields]").append(wrapper);
        }
        $("[data-default]").checked = state.settings.agent_allow_command === null;
        syncDefaults();
        settingsBaseline = settingsSnapshot();
        updateDirtyIndicator();
    }
    function syncDefaults() {
        const commandField = dialog.querySelector('[name="agent_allow_command"]');
        commandField.disabled = $("[data-default]").checked;
    }
    async function run(callback) {
        if (busy) return;
        const originalFocus = document.activeElement;
        busy = true;
        dialog.setAttribute("aria-busy", "true");
        const output = $("[data-status]");
        setStatus("Working…");
        if (dialog.open) output.focus({ preventScroll: true });

        const controls = [...dialog.querySelectorAll("button, input, select, textarea")];
        const previousDisabled = controls.map(control => control.disabled);
        controls.forEach(control => {
            control.disabled = true;
        });
        let succeeded = false;
        try {
            await callback();
            succeeded = true;
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            controls.forEach((control, index) => {
                if (control.isConnected) control.disabled = previousDisabled[index];
            });
            busy = false;
            dialog.removeAttribute("aria-busy");
            reviewButton.disabled = !state;
            $("[data-apply]").disabled = !review || !$("[data-approval]").checked;
            if (dialog.open) {
                const firstEditableField = dialog.querySelector(
                    "[data-fields] input:not(:disabled), [data-fields] select:not(:disabled), [data-fields] textarea:not(:disabled)",
                );
                const originalFocusIsUsable = originalFocus?.isConnected
                    && !originalFocus.disabled
                    && originalFocus.getClientRects().length > 0
                    && dialog.contains(originalFocus);
                const focusTarget = review
                    ? $("[data-approval]")
                    : !succeeded && originalFocusIsUsable
                        ? originalFocus
                        : firstEditableField || $("[data-reload]");
                focusTarget?.focus({ preventScroll: true });
            }
        }
    }
    async function load() {
        render(await request({ action: "read" }));
        setStatus("Settings loaded.");
    }
    button.onclick = () => {
        dialog.showModal();
        run(load);
    };
    $("[data-reload]").onclick = () => {
        if (confirmDiscardSettings()) run(load);
    };
    $("[data-close]").onclick = $("[data-cancel]").onclick = () => {
        if (!busy && confirmDiscardSettings()) dialog.close();
    };
    dialog.addEventListener("close", () => {
        if (state && hasUnsavedSettings()) render(state);
        else settingsBaseline = settingsSnapshot();
        invalidate();
    });
    dialog.addEventListener("cancel", event => {
        if (busy || !confirmDiscardSettings()) event.preventDefault();
    });
    $("[data-fields]").addEventListener("input", () => {
        invalidate();
        updateDirtyIndicator();
    });
    $("[data-default]").onchange = () => {
        invalidate();
        syncDefaults();
        updateDirtyIndicator();
    };
    $("[data-approval]").onchange = () => {
        $("[data-apply]").disabled = busy || !$("[data-approval]").checked;
    };
    $("form").onsubmit = event => {
        event.preventDefault();
        run(async () => {
            if (!state) throw new Error("Reload server settings first.");
            invalidate();
            const settings = {};
            for (const key of Object.keys(labels)) {
                const input = dialog.querySelector(`[name="${key}"]`);
                if (bools.has(key)) {
                    settings[key] = input.checked;
                } else if (lists.has(key)) {
                    settings[key] = input.value
                        .split(/\r?\n/)
                        .map(value => value.trim())
                        .filter(Boolean);
                } else if (key === "port") {
                    settings[key] = Number(input.value);
                } else {
                    settings[key] = input.value.trim() || null;
                }
            }
            if ($("[data-default]").checked) settings.agent_allow_command = null;
            review = await request({
                action: "review",
                revision: state.revision,
                settings: settings
            });
            const changes = $("[data-changes]");
            changes.replaceChildren();
            for (const change of review.changes) {
                const row = document.createElement("p");
                const title = document.createElement("strong");
                title.textContent = `${labels[change.field]} (${change.mode === "live" ? "apply now" : "after restart"})`;
                const values = document.createElement("pre");
                values.textContent = `${JSON.stringify(change.before)}\n→ ${JSON.stringify(change.after)}`;
                row.append(title, values);
                changes.append(row);
            }
            if (!review.changes.length) {
                invalidate();
                setStatus("No changes to apply.");
                return;
            }
            $("[data-review]").hidden = false;
            setStatus("Review every change and check the approval box to continue.");
            $("[data-review]").scrollIntoView({
                block: "nearest"
            });
        });
    };
    $("[data-apply]").onclick = () => run(async () => {
        if (!review || !$("[data-approval]").checked) throw new Error("Review and explicitly approve the changes first.");
        const next = await request({
            action: "apply",
            revision: review.revision,
            ticket: review.ticket,
            approved: true
        });
        render(next);
        setStatus(next.restartRequired.length
            ? "Approved live settings applied. Other approved changes are saved for restart."
            : "Approved server settings applied and saved.");
    });
})();
