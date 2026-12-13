/* Host-owned model catalogue and explicit lifecycle; saving never starts a model. */
(() => {
    "use strict";
    const root = document.createElement("section");
    root.id = "model-hosting";
    root.hidden = true;
    root.innerHTML = `
        <h3>Lighter local model</h3>
        <p>Configure and start a pinned local model, then choose it as the default or as an input route. This host accepts text only. Starting a model may download weights and consume substantial memory; saving never starts one.</p>
        <p data-enabled></p>
        <div class="actions">
            <button type="button" data-refresh>Refresh status</button>
            <button type="button" data-add>Add model</button>
        </div>
        <form>
            <div data-models></div>
            <h3>Default and input routes</h3>
            <p>Choose a hosted model here, or a saved provider profile. Input overrides inherit the default when empty.</p>
            <div class="fields" data-routes></div>
            <button type="submit">Save model and routes</button>
            <p data-save-state class="small-note"></p>
        </form>
        <p data-status role="status" aria-live="polite"></p>
        <div data-processes></div>
    `;
    document.querySelector("#profileLocalSettings").append(root);
    window.addEventListener("relay-profile-selected", event => {
        root.hidden = event.detail?.provider !== "local";
    });
    const $ = selector => root.querySelector(selector);
    let state, busy = false, dirty = false, selectedLocalProfileId = null;
    const disabledBeforeBusy = new WeakMap();
    function setControlsBusy(value) {
        for (const control of root.querySelectorAll("button, input, select, textarea")) {
            if (value) {
                if (!disabledBeforeBusy.has(control)) disabledBeforeBusy.set(control, control.disabled);
                control.disabled = true;
            } else if (disabledBeforeBusy.has(control)) {
                control.disabled = disabledBeforeBusy.get(control);
                disabledBeforeBusy.delete(control);
            }
        }
    }
    function setDirty(value) {
        dirty = value;
        $("[data-save-state]").textContent = dirty ? "Unsaved changes. Save model and routes to apply them." : "Changes saved.";
    }
    function setStatus(message, isError = false) {
        const output = $("[data-status]");
        output.classList.toggle("model-hosting-error", isError);
        output.setAttribute("role", isError ? "alert" : "status");
        output.setAttribute("aria-live", isError ? "assertive" : "polite");
        output.textContent = message;
    }
    window.addEventListener("beforeunload", event => {
        if (!dirty) return;
        event.preventDefault();
        event.returnValue = "";
    });
    const fields = {
        id: "ID",
        name: "Name",
        repository: "Hugging Face owner/model",
        revision: "Pinned commit SHA (40 hex characters)",
        chatTemplate: "Chat template",
        maxInputTokens: "Maximum input tokens",
        maxTokens: "Maximum output tokens",
        requestTimeoutSeconds: "Inference timeout (seconds)",
        port: "Port (0 chooses an available port)"
    };
    const numeric = {
        maxInputTokens: [ 1, 32768 ],
        maxTokens: [ 1, 4096 ],
        requestTimeoutSeconds: [ 1, 1800 ],
        port: [ 0, 65535 ]
    };
    async function request(data) {
        let response;
        try {
            response = await fetch("/api/model-hosting", {
                method: data ? "POST" : "GET",
                headers: {
                    "X-Architex-Admin": "1",
                    ...data ? {
                        "Content-Type": "application/json"
                    } : {}
                },
                ...data ? {
                    body: JSON.stringify(data)
                } : {}
            });
        } catch {
            throw new Error("Could not reach model hosting on this relay. Check the connection and try again.");
        }
        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error("The relay returned an invalid model-hosting response.");
        }
        if (!result || typeof result !== "object" || Array.isArray(result)) {
            throw new Error("The relay returned an invalid model-hosting response.");
        }
        if (!response.ok) throw new Error(result.error || "Model hosting request failed");
        return result;
    }
    function button(text, action) {
        const node = document.createElement("button");
        node.type = "button";
        node.textContent = text;
        node.onclick = action;
        return node;
    }
    function entries() {
        return [ ...$("[data-models]").children ].map(card => {
            const model = {};
            for (const key of Object.keys(fields)) {
                const input = card.querySelector(`[name="${key}"]`);
                const value = input.value.trim();
                model[key] = numeric[key] ? Number(value) : value;
            }
            model.inputModalities = [ "text" ];
            return model;
        });
    }
    function add(model) {
        const card = document.createElement("fieldset");
        const legend = document.createElement("legend");
        legend.textContent = "New hosted model";
        card.append(legend);
        const grid = document.createElement("div");
        grid.className = "fields";
        card.append(grid);
        const remove = button("Remove from catalogue", () => {
            const models = $("[data-models]");
            const cards = [...models.children];
            const index = cards.indexOf(card);
            const nextCard = cards[index + 1] || cards[index - 1];
            const modelId = card.querySelector('[name="id"]').value.trim();
            const modelName = card.querySelector('[name="name"]').value.trim()
                || modelId
                || "Model";
            const currentRoutes = readRoutes();
            const clearsDefault = currentRoutes.default?.kind === "local"
                && currentRoutes.default.id === modelId;
            const affectedInputs = [];
            for (const [type, target] of Object.entries(currentRoutes.inputs)) {
                if (target?.kind === "local" && target.id === modelId) {
                    affectedInputs.push(type);
                }
            }
            const routeImpacts = [
                clearsDefault ? "the default model selection will be cleared" : "",
                affectedInputs.length
                    ? `${affectedInputs.join(", ")} input overrides will inherit the default`
                    : "",
            ].filter(Boolean);
            if (routeImpacts.length && !window.confirm(
                `Remove ${modelName} from the draft? This will also mean ${routeImpacts.join("; ")}.`,
            )) {
                setStatus("Removal canceled. The model and its routes are unchanged.");
                return;
            }
            card.remove();
            setDirty(true);
            routes(currentRoutes);
            const routeNotes = [
                clearsDefault ? "Choose a replacement default before saving." : "",
                affectedInputs.length
                    ? `${affectedInputs.join(", ")} input overrides will inherit the ${
                        clearsDefault ? "replacement " : ""
                    }default.`
                    : "",
            ].filter(Boolean);
            const routeNote = routeNotes.length ? " " + routeNotes.join(" ") : "";
            setStatus(modelName + " removed from the draft. Save model and routes to apply." + routeNote);
            const nextField = nextCard?.querySelector("input:not(:disabled), select:not(:disabled)");
            (nextField || $("[data-add]")).focus({ preventScroll: true });
        });
        remove.dataset.removeModel = "";
        card.append(remove);

        function updateCardName() {
            const name = card.querySelector('[name="name"]').value.trim()
                || card.querySelector('[name="id"]').value.trim();
            const label = name ? `Hosted model: ${name}` : "New hosted model";
            legend.textContent = label;
            remove.setAttribute("aria-label", name ? `Remove ${name} from catalogue` : "Remove new model from catalogue");
        }

        for (const [key, title] of Object.entries(fields)) {
            const label = document.createElement("label");
            label.textContent = title;
            const input = document.createElement(key === "chatTemplate" ? "select" : "input");
            input.name = key;
            input.required = true;
            if (key === "chatTemplate") for (const value of [ "chatml", "llama3", "lfm3" ]) input.add(new Option(value, value));
            if (numeric[key]) {
                input.type = "number";
                [input.min, input.max] = numeric[key];
            }
            if (key === "revision") input.pattern = "[a-fA-F0-9]{40}";
            if (key === "id") input.pattern = "[a-zA-Z0-9_-]{1,64}";
            input.value = model[key] ?? "";
            if (key === "name" || key === "id") input.addEventListener("input", updateCardName);
            label.append(input);
            grid.append(label);
        }
        updateCardName();
        $("[data-models]").append(card);
        return card;
    }
    function readRoutes() {
        const value = {
            inputs: {}
        };
        for (const select of $("[data-routes]").querySelectorAll("select")) {
            const target = select.value ? JSON.parse(select.value) : null;
            if (select.name === "default") value.default = target; else if (target) value.inputs[select.name] = target;
        }
        return value;
    }
    function profileLabel(model) {
        try {
            const host = new URL(model.endpoint).hostname;
            if ([ "localhost", "[::1]" ].includes(host) || /^127\.\d+\.\d+\.\d+$/.test(host)) return "Local endpoint";
        } catch {}
        return "Remote profile";
    }
    function routes(value) {
        $("[data-routes]").replaceChildren();
        const remoteProfiles = state.remoteProfiles.filter(model => model.provider !== "local");
        const localModels = entries();
        for (const type of [ "default", ...state.inputTypes ]) {
            const label = document.createElement("label");
            label.textContent = type === "default" ? "Default model" : `${type} input override`;
            const select = document.createElement("select");
            select.name = type;
            select.add(new Option(type === "default" ? "Choose a default" : "Inherit default", ""));
            select.required = type === "default";
            const modelGroups = [
                [ "remote", remoteProfiles ],
                [ "local", localModels ],
            ];
            for (const [kind, models] of modelGroups) {
                for (const model of models) {
                    if (type !== "default" && !(model.inputModalities || [ "text" ]).includes(type)) continue;
                    const source = kind === "local" ? "Hosted local" : profileLabel(model);
                    const inactive = model.enabled === false ? " · inactive" : "";
                    const option = new Option(
                        `${source}: ${model.name || model.id}${inactive}`,
                        JSON.stringify({ kind, id: model.id }),
                    );
                    option.disabled = model.enabled === false;
                    select.add(option);
                }
            }
            let target = type === "default" ? value?.default : value?.inputs?.[type];
            if (type === "default" && selectedLocalProfileId && localModels.length) {
                target = { kind: "local", id: localModels[0].id };
            }
            const pointsToHostedProfile = target?.kind === "remote" &&
                state.remoteProfiles.some(model => model.id === target.id && model.provider === "local");
            if (pointsToHostedProfile) {
                target = localModels.length ? { kind: "local", id: localModels[0].id } : null;
            }
            if (target) select.value = JSON.stringify(target);
            label.append(select);
            $("[data-routes]").append(label);
        }
    }
    function render(next, catalogue = false) {
        state = next;
        $("[data-enabled]").textContent = state.enabled ? "Lighter hosting enabled." : "Hosting disabled. Start the server with --lighter-executable /absolute/path/to/lighter-serve to enable start controls.";
        if (catalogue) {
            $("[data-models]").replaceChildren();
            state.models.forEach(add);
            routes(state.routes);
            setDirty(false);
        }
        $("[data-processes]").replaceChildren();
        if (state.routingError) {
            const error = document.createElement("p");
            error.setAttribute("role", "alert");
            error.textContent = state.routingError;
            $("[data-processes]").append(error);
        }
        for (const model of state.models) {
            const process = state.states.find(item => item.id === model.id);
            const row = document.createElement("div");
            row.dataset.modelId = model.id;
            const title = document.createElement("p");
            title.textContent = `${model.name}: ${process?.status || "stopped"}${process?.pid ? ` · PID ${process.pid}` : ""}${process?.error ? ` · ${process.error}` : ""}`;
            row.append(title);
            const active = process && [ "starting", "ready", "stopping" ].includes(process.status);
            const start = button("Start", () => run(async () => render(await request({
                action: "start",
                id: model.id
            })), `Start requested for ${model.name || model.id}.`));
            start.disabled = !state.enabled || active;
            const stop = button("Stop", () => run(async () => render(await request({
                action: "stop",
                id: model.id
            })), `Stop requested for ${model.name || model.id}.`));
            stop.disabled = !active;
            row.append(start, stop);
            if (process?.logs?.length) {
                const details = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = "Process logs";
                const log = document.createElement("pre");
                log.style.whiteSpace = "pre-wrap";
                log.textContent = process.logs.join("\n");
                details.append(summary, log);
                row.append(details);
            }
            $("[data-processes]").append(row);
        }
        if (busy) setControlsBusy(true);
    }
    async function run(action, successMessage = "Model hosting updated.") {
        if (busy) return;
        const origin = root.contains(document.activeElement) ? document.activeElement : null;
        const originAction = origin?.textContent?.trim();
        const modelId = origin?.closest("[data-model-id]")?.dataset.modelId;
        busy = true;
        root.setAttribute("aria-busy", "true");
        setControlsBusy(true);
        try {
            await action();
            setStatus(successMessage);
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            busy = false;
            setControlsBusy(false);
            root.removeAttribute("aria-busy");
            if (!origin?.isConnected || document.activeElement === document.body) {
                const row = modelId && [...root.querySelectorAll("[data-model-id]")]
                    .find(item => item.dataset.modelId === modelId);
                const sameAction = row && [...row.querySelectorAll("button")]
                    .find(node => node.textContent.trim() === originAction && !node.disabled);
                const target = origin?.isConnected && !origin.disabled
                    ? origin
                    : sameAction || row?.querySelector("button:not(:disabled)");
                target?.focus({ preventScroll: true });
            }
        }
    }
    window.addEventListener("relay-profile-selected", event => {
        selectedLocalProfileId = event.detail?.provider === "local" ? event.detail.id : null;
        if (state) {
            const currentRoutes = dirty ? readRoutes() : state.routes;
            const previousRoutes = JSON.stringify(currentRoutes);
            routes(currentRoutes);
            if (JSON.stringify(readRoutes()) !== previousRoutes) setDirty(true);
        }
    });
    $("form").addEventListener("input", () => setDirty(true));
    $("form").addEventListener("change", () => setDirty(true));
    $("[data-models]").addEventListener("change", () => routes(readRoutes()));
    $("[data-add]").onclick = () => {
        if (!state) return;
        const previous = readRoutes();
        const card = add({
            id: "",
            name: "",
            repository: "",
            revision: "",
            chatTemplate: "chatml",
            maxInputTokens: 1024,
            maxTokens: 128,
            requestTimeoutSeconds: 300,
            port: 0
        });
        setDirty(true);
        routes(previous);
        card.querySelector('[name="id"]').focus({ preventScroll: true });
    };
    $("[data-refresh]").onclick = () => run(async () => render(await request(), !dirty), "Model status refreshed.");
    $("form").onsubmit = event => {
        event.preventDefault();
        run(async () => render(await request({
            action: "save",
            config: {
                format: "suite-model-hosting",
                version: 1,
                models: entries(),
                routes: readRoutes()
            }
        }), true), "Model and input routes saved.");
    };
    run(async () => render(await request(), true), "Model hosting settings loaded.");
})();
