"use strict";

const $ = s => document.querySelector(s), esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
}[c]));

// One Name: value pair per line; the server applies strict token and reserved-name validation.
function headerLines(text) {
    const out = Object.create(null), names = new Set();
    for (const line of String(text).split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const at = trimmed.indexOf(":");
        if (at < 1 || !trimmed.slice(at + 1).trim()) throw Error('Use one "Name: value" pair per line in extra request headers.');
        const name = trimmed.slice(0, at).trim();
        const normalizedName = name.toLowerCase();
        if (names.has(normalizedName)) throw Error(`Extra request header “${name}” appears more than once.`);
        names.add(normalizedName);
        out[name] = trimmed.slice(at + 1).trim();
    }
    return out;
}

const templates = {
    openai: [ "OpenAI", "openai", "https://api.openai.com/v1/chat/completions", "gpt-4o-mini" ],
    anthropic: [ "Anthropic Claude", "anthropic", "https://api.anthropic.com/v1/messages", "claude-sonnet-5-5" ],
    cohere: [ "Cohere", "cohere", "https://api.cohere.com/v2/chat", "command-a-plus-05-2026" ],
    "azure-openai": [ "Azure OpenAI", "openai", "https://your-resource.openai.azure.com/openai/v1/chat/completions", "your-deployment" ],
    vertex: [ "Google Vertex AI", "vertex-gemini", "https://{location}-aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent", "gemini-3.8-flash" ],
    gemini: [ "Google Gemini", "gemini", "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", "gemini-2.5-flash" ],
    mistral: [ "Mistral AI", "openai", "https://api.mistral.ai/v1/chat/completions", "mistral-large-latest" ],
    deepseek: [ "DeepSeek", "openai", "https://api.deepseek.com/chat/completions", "deepseek-flash" ],
    xai: [ "xAI Grok", "openai", "https://api.x.ai/v1/chat/completions", "grok-4.3" ],
    huggingface: [ "Hugging Face Inference Providers", "openai", "https://router.huggingface.co/v1/chat/completions", "deepseek-ai/DeepSeek-V4.1-Flash:fastest" ],
    litellm: [ "LiteLLM", "openai", "http://localhost:4000/v1/chat/completions", "gpt-4o-mini" ],
    local: [ "Lighter local hosting", "openai", "http://127.0.0.1:1234/v1/chat/completions", "local-model" ],
    edenai: [ "Eden AI", "openai", "https://api.edenai.run/v3/llm/chat/completions", "openai/gpt-4o-mini" ],
    openrouter: [ "OpenRouter", "openai", "https://openrouter.ai/api/v1/chat/completions", "openai/gpt-4o-mini" ],
    vllm: [ "vLLM", "openai", "http://127.0.0.1:8000/v1/chat/completions", "your-model" ],
    "llama.cpp": [ "llama.cpp", "openai", "http://127.0.0.1:8080/v1/chat/completions", "local-model" ],
    ollama: [ "Ollama", "openai", "http://127.0.0.1:11434/v1/chat/completions", "llama3.2" ],
    bedrock: [ "AWS Bedrock", "bedrock", "https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse", "your-model-id" ],
    baseten: [ "Baseten", "openai", "https://inference.baseten.co/v1/chat/completions", "your-model" ],
    anyscale: [ "Anyscale private deployment", "openai", "https://your-anyscale-endpoint/v1/chat/completions", "meta-llama/Meta-Llama-3.1-8B-Instruct" ],
    together: [ "Together AI", "openai", "https://api.together.ai/v1/chat/completions", "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo" ],
    fireworks: [ "Fireworks AI", "openai", "https://api.fireworks.ai/inference/v1/chat/completions", "accounts/fireworks/models/llama-v3p1-8b-instruct" ],
    groq: [ "Groq", "openai", "https://api.groq.com/openai/v1/chat/completions", "llama-3.3-70b-versatile" ],
    openllm: [ "OpenLLM hosted", "openai", "https://www.openllm.sh/v1/chat/completions", "your-model" ],
    "openllm-local": [ "OpenLLM local daemon", "openai", "http://127.0.0.1:8787/v1/chat/completions", "your-model" ]
};

let config, selected, editorBaseline = null, actionBusy = false;
const unsavedProfileIds = new Set();
const relayRoot = document.querySelector("main"), disabledBeforeAction = new WeakMap();
function setStatus(message, isError = false) {
    const output = $("#status");
    output.classList.toggle("relay-status-error", isError);
    output.setAttribute("role", isError ? "alert" : "status");
    output.setAttribute("aria-live", isError ? "assertive" : "polite");
    output.textContent = message;
}
$("#tokenLimitEnabled").setAttribute("aria-controls", "maxTokens");
$("#maxTokens").setAttribute("aria-describedby", "tokenLimitHelp");
const profileList = $("#profiles");
const profileNavigationHelp = document.createElement("p");
profileNavigationHelp.id = "profile-navigation-help";
profileNavigationHelp.textContent = "Use arrow keys to browse; press Enter or Space to select.";
profileList.before(profileNavigationHelp);
profileList.setAttribute("role", "group");
profileList.setAttribute("aria-label", "Provider profiles");
profileList.setAttribute("aria-describedby", profileNavigationHelp.id);

function setRelayActionsBusy(value) {
    for (const control of relayRoot.querySelectorAll("button,input,select,textarea")) {
        if (value) {
            if (!disabledBeforeAction.has(control)) disabledBeforeAction.set(control, control.disabled);
            control.disabled = true;
        } else if (disabledBeforeAction.has(control)) {
            control.disabled = disabledBeforeAction.get(control);
            disabledBeforeAction.delete(control);
        }
    }
}

async function api(path, data) {
    let r;
    try {
        r = await fetch("/api/admin/" + path, {
            method: data ? "POST" : "GET",
            headers: {
                "Content-Type": "application/json",
                "X-Architex-Admin": "1"
            },
            ...data ? {
                body: JSON.stringify(data)
            } : {},
            credentials: "omit",
            redirect: "error"
        });
    } catch {
        throw Error("Could not reach the relay. Check the connection and try again.");
    }
    let result;
    try {
        result = await r.json();
    } catch {
        throw Error("The relay returned an invalid response for " + path + ".");
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw Error("The relay returned an invalid response for " + path + ".");
    }
    if (!r.ok) throw Error(result.error || "Relay configuration request failed");
    return result;
}

function providerFormSnapshot() {
    const controls = [
        ...$("#providerFields").querySelectorAll("input, select, textarea")
    ];
    return JSON.stringify(controls.map(control => [
        control.id,
        control.type === "checkbox" ? control.checked : control.value
    ]));
}

function relaySettingsSnapshot() {
    const handoffFields = [
        "handoff-mode",
        "handoff-primary",
        "handoff-continuation",
        "handoff-detector"
    ];
    const collaborationMembers = [
        ...document.querySelectorAll("[data-collaboration-profile]")
    ].map(select => [select.dataset.collaborationProfile, select.value]);

    return {
        provider: providerFormSnapshot(),
        origins: $("#allowedOrigins").value,
        handoff: JSON.stringify(handoffFields.map(id => [id, $("#" + id).value])),
        collaboration: JSON.stringify({
            mode: $("#collaboration-mode").value,
            budget: $("#collaboration-budget").value,
            interval: $("#collaboration-interval").value,
            members: collaborationMembers
        })
    };
}

const relaySectionLabels = {
    provider: "provider profile",
    origins: "allowed origins",
    handoff: "handoff",
    collaboration: "collaboration",
    newProfile: "new provider profile"
};

function unsavedRelaySections(except = []) {
    if (!editorBaseline) return [];
    const current = relaySettingsSnapshot();
    const sections = Object.keys(current).filter(section =>
        !except.includes(section) && current[section] !== editorBaseline[section]
    );
    if (unsavedProfileIds.size && !except.includes("newProfile")) sections.push("newProfile");
    return sections;
}

function confirmDiscardRelaySections(except, action) {
    const sections = unsavedRelaySections(except);
    if (!sections.length) return true;
    const labels = sections.map(section => relaySectionLabels[section]);
    if (window.confirm("Discard unsaved " + labels.join(", ") + " settings before " + action + "?")) return true;
    setStatus("Canceled. Your unsaved " + labels.join(", ") + " settings are unchanged.");
    return false;
}

function hasUnsavedRelaySettings() {
    return unsavedRelaySections().length > 0;
}

const dirtySettings = document.createElement("p");
dirtySettings.id = "relay-unsaved-settings";
dirtySettings.setAttribute("role", "status");
dirtySettings.setAttribute("aria-live", "polite");
$("#providerSummary").after(dirtySettings);

function updateRelayDirtyState() {
    const sections = unsavedRelaySections();
    dirtySettings.textContent = sections.length
        ? "Unsaved " + sections.map(section => relaySectionLabels[section]).join(", ") + " settings. Save them before leaving or switching profiles."
        : "";
}

const relayDirtyControlSelector = [
    "#allowedOrigins",
    "#handoff-mode",
    "#handoff-primary",
    "#handoff-continuation",
    "#handoff-detector",
    "#collaboration-mode",
    "#collaboration-budget",
    "#collaboration-interval"
].join(",");
function trackRelaySettingsInput(event) {
    const target = event.target;
    if (target.closest?.("#providerFields, #collaboration-members") || target.matches?.(relayDirtyControlSelector))
        updateRelayDirtyState();
}
document.addEventListener("input", trackRelaySettingsInput);
document.addEventListener("change", trackRelaySettingsInput);

window.addEventListener("beforeunload", event => {
    if (!hasUnsavedRelaySettings()) return;
    event.preventDefault();
    event.returnValue = "";
});

function syncProtocolControls() {
    const protocol = $("#protocol").value;
    const profile = config?.profiles.find(item => item.id === selected);
    const anthropic = protocol === "anthropic";
    const cohere = protocol === "cohere";
    const vertex = protocol === "vertex-gemini";
    $("#vertexProjectField").hidden = !vertex;
    $("#vertexLocationField").hidden = !vertex;
    if (vertex) {
        if (!$("#vertexProject").value) $("#vertexProject").value = "your-project-id";
        if (!$("#vertexLocation").value) $("#vertexLocation").value = "us-central1";
    }
    const localProvider = profile?.provider === "local";
    $("#temperature").closest("label").hidden = localProvider || anthropic;

    const tokenLimit = $("#tokenLimitEnabled");
    tokenLimit.disabled = anthropic;
    if (anthropic) tokenLimit.checked = true;
    $("#tokenLimitHelp").textContent = anthropic
        ? "Anthropic Messages requires a maximum output-token value."
        : "Disable to use the provider’s default limit.";
    syncTokenLimitField();

    const apiKeyLabel = $("#apiKeyLabel");
    if (vertex) apiKeyLabel.textContent = "Google OAuth access token";
    else if (profile?.provider === "azure-openai") apiKeyLabel.textContent = "Azure OpenAI API key";
    else apiKeyLabel.textContent = "API key";

    const keyInfo = $("#keyInfo");
    if (vertex) {
        keyInfo.textContent = profile?.hasApiKey
            ? "A Google access token is stored on the relay; it is never sent to this UI."
            : "Paste a Google OAuth access token from gcloud auth print-access-token; refresh it when it expires.";
    } else {
        keyInfo.textContent = profile?.hasApiKey
            ? "A key is stored on the relay; it is never sent to this UI."
            : "No API key stored.";
    }

    for (const type of [ "image", "audio", "video", "file" ]) {
        const control = $("#supports-" + type);
        const unsupported = cohere
            ? type !== "image"
            : (anthropic || vertex) && [ "audio", "video" ].includes(type);
        if (unsupported) control.checked = false;
        control.disabled = unsupported;
    }
    $("#inputSupportHelp").textContent = cohere
        ? "Cohere Chat v2 allows image input here; audio, video and file options are unavailable."
        : anthropic || vertex
            ? "Audio and video options are unavailable for this protocol. Enable only formats supported by the selected model."
            : "Text is always included. Enable only formats supported by the selected model.";
}

function syncTokenLimitField() {
    const enabled = $("#tokenLimitEnabled").checked;
    const field = $("#maxTokens");
    field.disabled = !enabled;
    field.required = enabled;
    if (!enabled) {
        const hadError = field.hasAttribute("aria-invalid");
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-errormessage");
        if (hadError) setStatus("");
    }
}

function render() {
    const restoreProfileFocus = $("#profiles").contains(document.activeElement);
    const p = config.profiles.find(p => p.id === selected) || config.profiles[0];
    selected = p.id;
    const enabled = config.profiles.filter(item => item.enabled !== false), local = p.provider === "local";
    $("#providerSummary").textContent = `${enabled.length} of ${config.profiles.length} providers enabled`;
    $("#profiles").innerHTML = config.profiles.map(item => {
        const isSelected = item.id === selected;
        const description = item.provider === "local"
            ? "Lighter host · configure below"
            : `${item.enabled === false ? "Inactive" : "Enabled"}${item.id === config.activeProfileId ? " · default" : ""}`;
        return `
            <button
                type="button"
                data-id="${esc(item.id)}"
                class="${isSelected ? "selected" : ""}"
                aria-pressed="${isSelected}"
            >
                <strong>${esc(item.name)}</strong><br>
                <small>${description}</small>
            </button>
        `;
    }).join("");
    if (restoreProfileFocus) {
        [ ...$("#profiles").querySelectorAll("[data-id]") ].find(button => button.dataset.id === selected)?.focus({ preventScroll: true });
    }
    $("#profileTitle").textContent = p.name;
    $("#activeInfo").textContent = local ? "Lighter-hosted local inference · configure the model and routes below." : `${p.enabled === false ? "Inactive" : "Enabled"} · ${p.id === config.activeProfileId ? "Default provider" : "Available as a selectable profile"}`;
    for (const k of [ "name", "protocol", "endpoint", "model", "upstreamProvider", "maxTokens", "temperature" ]) $("#" + k).value = p[k];
    for (const k of [ "protocol", "endpoint", "model", "upstreamProvider", "apiKey", "clearKey", "headers", "clearHeaders", "tokenLimitEnabled", "maxTokens", "supports-image", "supports-audio", "supports-video", "supports-file", "temperature", "parameters", "awsRegion", "awsAccessKeyId", "awsSecretAccessKey", "awsSessionToken" ]) $("#" + k).closest("label").hidden = local;
    $("#providerFields").classList.toggle("local-provider-fields", local);
    $("#inputSupportFields").hidden = local;
    for (const id of [ "awsRegionField", "awsAccessKeyField", "awsSecretKeyField", "awsSessionTokenField" ]) $("#" + id).hidden = p.provider !== "bedrock";
    $("#awsRegion").value = p.awsRegion || "us-east-1";
    for (const id of [ "awsAccessKeyId", "awsSecretAccessKey", "awsSessionToken" ]) $("#" + id).value = "";
    $("#vertexProject").value = p.vertexProject || "your-project-id";
    $("#vertexLocation").value = p.vertexLocation || "us-central1";
    $("#tokenLimitEnabled").checked = p.tokenLimitEnabled !== false;
    $("#apiKey").value = "";
    $("#clearKey").checked = false;
    $("#headers").value = "";
    $("#clearHeaders").checked = false;
    const storedHeaderNames = p.headerNames || [];
    const headerGuidance = "Use one Name: value pair per line. Header names must be unique, ignoring case. The relay rejects reserved transport and cookie headers.";
    const storedHeaderStatus = storedHeaderNames.length
        ? " Stored names: " + storedHeaderNames.join(", ") + ". Values stay private; matching names entered below replace them."
        : " No extra headers stored.";
    $("#headerInfo").textContent = headerGuidance + storedHeaderStatus;
    $("#parameters").value = JSON.stringify(p.parameters || {}, null, 2);
    $("#allowedOrigins").value = config.allowedOrigins.join("\n");
    $("#delete").disabled = config.profiles.length === 1;
    $("#delete").hidden = false;
    $("#toggleProvider").hidden = local;
    $("#setDefault").hidden = local;
    $("#test").hidden = local;
    $("#save").textContent = local ? "Save profile name" : "Save changes";
    $("#toggleProvider").textContent = p.enabled === false ? "Activate provider" : "Deactivate provider";
    $("#setDefault").disabled = p.enabled === false || p.id === config.activeProfileId;
    $("#toggleProvider").disabled = p.enabled === false && enabled.length === 0;
    for (const type of [ "image", "audio", "video", "file" ]) $("#supports-" + type).checked = (p.inputModalities || [ "text" ]).includes(type);
    syncProtocolControls();
    const h = config.agentHandoff || {
        mode: "shadow"
    };
    $("#handoff-mode").value = h.mode;
    for (const [name, key, empty] of [ [ "primary", "primaryProfileId", "Active profile" ], [ "continuation", "continuationProfileId", "Not configured" ], [ "detector", "detectorProfileId", "Use primary model" ] ]) {
        const select = $("#handoff-" + name);
        select.innerHTML = '<option value="">' + empty + "</option>" + config.profiles.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>").join("");
        select.value = h[key] || "";
    }
    renderCollaboration();
    window.dispatchEvent(new CustomEvent("relay-profile-selected", {
        detail: {
            id: p.id,
            provider: p.provider
        }
    }));
    editorBaseline = relaySettingsSnapshot();
    updateRelayDirtyState();
    if (actionBusy) setRelayActionsBusy(true);
}

async function action(fn) {
    if (actionBusy) {
        setStatus("A relay action is already running. Wait for it to finish.");
        return;
    }
    const origin = document.activeElement;
    const originId = origin?.id;
    actionBusy = true;
    relayRoot.setAttribute("aria-busy", "true");
    setRelayActionsBusy(true);
    try {
        await fn();
    } catch (e) {
        setStatus(e.message, true);
    } finally {
        actionBusy = false;
        setRelayActionsBusy(false);
        relayRoot.removeAttribute("aria-busy");
        const active = document.activeElement;
        if (active === document.body || active === origin || active === $("#file")) {
            let target = origin === $("#file") ? $("#import") : originId ? $("#" + CSS.escape(originId)) : null;
            const isUsableTarget = node => node?.isConnected && !node.matches(":disabled") &&
                node.getClientRects().length > 0 && !node.closest("[inert]");
            if (!isUsableTarget(target)) {
                target = [ ...$("#profiles").querySelectorAll("[data-id]") ]
                    .find(button => button.dataset.id === selected);
            }
            const anotherDialogIsOpen = [...document.querySelectorAll('dialog[open]')]
                .some(dialog => !dialog.contains(target));
            if (isUsableTarget(target) && !anotherDialogIsOpen) {
                target.focus({ preventScroll: true });
            }
        }
    }
}

function renderCollaboration() {
    const value = config.agentCollaboration || {
        mode: "off",
        members: [],
        maxConsultations: 2,
        interval: 5
    };
    $("#collaboration-mode").value = value.mode;
    $("#collaboration-budget").value = value.maxConsultations;
    $("#collaboration-interval").value = value.interval;
    const target = $("#collaboration-members");
    target.replaceChildren();
    for (const profile of config.profiles) {
        const label = document.createElement("label");
        label.textContent = profile.name;
        const select = document.createElement("select");
        select.dataset.collaborationProfile = profile.id;
        select.setAttribute("aria-label", "Collaboration role for " + profile.name);
        for (const [value, text] of [ [ "off", "Not participating" ], [ "solver", "Solver · propose approaches" ], [ "critic", "Critic · challenge and verify" ] ]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = text;
            select.append(option);
        }
        select.value = value.members.find(member => member.profileId === profile.id)?.role || "off";
        label.append(select);
        target.append(label);
    }
}

async function saveConfig() {
    config = await api("config", config);
    unsavedProfileIds.clear();
    render();
}

$("#profiles").onclick = e => {
    const b = e.target.closest("[data-id]");
    if (b && b.dataset.id !== selected && confirmDiscardRelaySections([ "newProfile" ], "switch profiles")) {
        selected = b.dataset.id;
        render();
    }
};
$("#profiles").onkeydown = event => {
    const buttons = [...profileList.querySelectorAll("button[data-id]")];
    const index = buttons.indexOf(event.target.closest("button[data-id]"));
    if (index < 0) return;

    let nextIndex;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = buttons.length - 1;
    else if (["ArrowDown", "ArrowRight"].includes(event.key)) {
        nextIndex = (index + 1) % buttons.length;
    } else if (["ArrowUp", "ArrowLeft"].includes(event.key)) {
        nextIndex = (index + buttons.length - 1) % buttons.length;
    } else {
        return;
    }

    event.preventDefault();
    buttons[nextIndex]?.focus();
};

$("#addProfile").onclick = () => {
    if (config.profiles.length >= 30 || !confirmDiscardRelaySections([ "newProfile" ], "add a profile")) return;
    const provider = $("#newProvider").value, [name, protocol, endpoint, model] = templates[provider], p = {
        id: provider + "-" + crypto.randomUUID().slice(0, 8),
        provider: provider,
        name: name,
        protocol: protocol,
        endpoint: endpoint,
        model: model,
        maxTokens: 4096,
        tokenLimitEnabled: true,
        temperature: .2,
        upstreamProvider: "openai",
        apiKey: "",
        inputModalities: [ "text", ...provider === "anthropic" || provider === "vertex" ? [ "image", "file" ] : provider === "cohere" ? [ "image" ] : [] ]
    };
    if (provider === "vertex") {
        p.vertexProject = "your-project-id";
        p.vertexLocation = "us-central1";
    }
    config.profiles.push(p);
    unsavedProfileIds.add(p.id);
    selected = p.id;
    render();
    $("#name").focus();
    setStatus(provider === "local" ? "Lighter local hosting profile added. Configure the hosted model and default route below." : "Example added locally. Enter a key, save changes, then activate it or set it as default.");
};

const providerNumberFields = [ $("#maxTokens"), $("#temperature") ];
const collaborationNumberFields = [
    $("#collaboration-budget"),
    $("#collaboration-interval")
];
for (const field of collaborationNumberFields) field.required = true;
function validateRelayNumberFields(fields) {
    const invalidField = fields.find(field =>
        !field.closest("label").hidden && !field.disabled && !field.checkValidity()
    );
    if (invalidField) {
        invalidField.setAttribute("aria-invalid", "true");
        invalidField.setAttribute("aria-errormessage", "status");
        setStatus(invalidField.validationMessage, true);
        invalidField.reportValidity();
        return false;
    }
    for (const field of fields) {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-errormessage");
    }
    return true;
}
function showRelayFieldError(field, message) {
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-errormessage", "status");
    setStatus(message, true);
    field.focus({ preventScroll: true });
}
function clearRelayFieldError(field) {
    if (!field.hasAttribute("aria-invalid")) return;
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-errormessage");
    setStatus("");
}
for (const field of [...providerNumberFields, ...collaborationNumberFields]) {
    field.addEventListener("input", () => {
        if (!field.checkValidity() || !field.hasAttribute("aria-invalid")) return;
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-errormessage");
        setStatus("");
    });
}
const headersField = $("#headers");
const parametersField = $("#parameters");
for (const field of [headersField, parametersField]) {
    field.addEventListener("input", () => clearRelayFieldError(field));
}

$("#save").onclick = () => {
    if (!validateRelayNumberFields(providerNumberFields)) return;
    clearRelayFieldError(headersField);
    clearRelayFieldError(parametersField);
    let parameters;
    try {
        parameters = JSON.parse(parametersField.value || "{}");
    } catch {
        showRelayFieldError(parametersField, "Extra JSON call parameters must be valid JSON.");
        return;
    }
    if (!parameters || Array.isArray(parameters) || typeof parameters !== "object") {
        showRelayFieldError(parametersField, "Extra JSON call parameters must be a JSON object.");
        return;
    }
    let headers;
    if (!$("#clearHeaders").checked && headersField.value.trim()) {
        try {
            headers = headerLines(headersField.value);
        } catch (error) {
            showRelayFieldError(headersField, error.message);
            return;
        }
    }
    return action(async () => {
        if (!confirmDiscardRelaySections([ "provider", "newProfile" ], "save provider changes")) return;
        const p = config.profiles.find(p => p.id === selected);
        for (const k of [ "name", "protocol", "endpoint", "model", "upstreamProvider" ]) p[k] = $("#" + k).value.trim();
        p.inputModalities = [ "text", ...[ "image", "audio", "video", "file" ].filter(type => $("#supports-" + type).checked) ];
        p.tokenLimitEnabled = $("#tokenLimitEnabled").checked;
        const max = Number($("#maxTokens").value);
        p.maxTokens = p.tokenLimitEnabled || Number.isInteger(max) && max >= 1 && max <= 32768 ? max : p.maxTokens || 4096;
        p.temperature = Number($("#temperature").value);
        if ($("#clearKey").checked) p.apiKey = ""; else if ($("#apiKey").value) p.apiKey = $("#apiKey").value; else delete p.apiKey;
        if (p.provider === "bedrock") {
            p.awsRegion = $("#awsRegion").value.trim();
            for (const id of [ "awsAccessKeyId", "awsSecretAccessKey", "awsSessionToken" ]) if ($("#" + id).value) p[id] = $("#" + id).value; else delete p[id];
        }
        if ($("#protocol").value === "vertex-gemini") {
            p.vertexProject = $("#vertexProject").value.trim();
            p.vertexLocation = $("#vertexLocation").value.trim();
        }
        if ($("#clearHeaders").checked) {
            p.headers = {};
            p.clearHeaders = true;
        } else {
            delete p.clearHeaders;
            if (headers) p.headers = headers;
            else delete p.headers;
        }
        p.parameters = parameters;
        await saveConfig();
        setStatus("Provider settings saved.");
    });
};

$("#setDefault").onclick = () => action(async () => {
    if (!confirmDiscardRelaySections([ "newProfile" ], "change the default provider")) return;
    const p = config.profiles.find(item => item.id === selected);
    if (p.enabled === false) throw Error("Activate this provider before setting it as default.");
    config.activeProfileId = p.id;
    await saveConfig();
    setStatus("Default provider updated.");
});

$("#toggleProvider").onclick = () => action(async () => {
    if (!confirmDiscardRelaySections([ "newProfile" ], "change provider availability")) return;
    const p = config.profiles.find(item => item.id === selected);
    if (p.enabled !== false) {
        const next = config.activeProfileId === p.id ? config.profiles.find(item => item.id !== p.id && item.enabled !== false) : null;
        if (config.activeProfileId === p.id && !next) throw Error("Enable another provider before deactivating the default provider.");
        p.enabled = false;
        if (next) config.activeProfileId = next.id;
        if (config.agentHandoff) for (const key of [ "primaryProfileId", "continuationProfileId", "detectorProfileId" ]) if (config.agentHandoff[key] === p.id) config.agentHandoff[key] = "";
        if (config.agentCollaboration) config.agentCollaboration.members = config.agentCollaboration.members.filter(member => member.profileId !== p.id);
    } else p.enabled = true;
    await saveConfig();
    setStatus(p.enabled ? "Provider activated and available for routing." : "Provider deactivated; its saved settings are retained.");
});

$("#delete").onclick = () => action(async () => {
    if (config.profiles.length === 1) return;
    const profile = config.profiles.find(item => item.id === selected);
    if (!profile) return;
    const unsaved = unsavedRelaySections([ "newProfile" ]);
    const draftWarning = unsaved.length
        ? " Unsaved " + unsaved.map(section => relaySectionLabels[section]).join(", ") + " settings will also be discarded."
        : "";
    if (!window.confirm(`Delete “${profile.name}”? This removes its saved configuration and clears any handoff or collaboration assignments that use it.${draftWarning}`)) return;
    config.profiles = config.profiles.filter(item => item.id !== selected);
    unsavedProfileIds.delete(selected);
    if (config.agentCollaboration) {
        config.agentCollaboration.members = config.agentCollaboration.members.filter(member => member.profileId !== selected);
    }
    if (config.agentHandoff) {
        for (const key of [ "primaryProfileId", "continuationProfileId", "detectorProfileId" ]) {
            if (config.agentHandoff[key] === selected) config.agentHandoff[key] = "";
        }
    }
    if (config.activeProfileId === selected) config.activeProfileId = config.profiles[0].id;
    selected = config.activeProfileId;
    await saveConfig();
    setStatus("Profile deleted.");
});

$("#saveOrigins").onclick = () => action(async () => {
    if (!confirmDiscardRelaySections([ "origins", "newProfile" ], "save allowed origins")) return;
    config.allowedOrigins = $("#allowedOrigins").value.split("\n").map(s => s.trim()).filter(Boolean);
    await saveConfig();
    setStatus("Allowed app origins saved on the relay.");
});

$("#test").onclick = () => action(async () => {
    $("#test").disabled = true;
    setStatus("Testing the saved active provider without architecture data…");
    try {
        const result = await api("test", {});
        setStatus("Connection succeeded: " + result.text);
    } finally {
        $("#test").disabled = false;
    }
});

$("#import").onclick = () => {
    const input = $("#file");
    try {
        if (typeof input.showPicker === "function") {
            input.showPicker();
            return;
        }
    } catch {}
    input.click();
};
$("#file").addEventListener("cancel", () => {
    setStatus("Configuration import canceled. Relay settings are unchanged.");
    $("#import").focus({ preventScroll: true });
});

$("#file").onchange = async () => {
    const f = $("#file").files[0];
    if (!f) {
        setStatus("Configuration import canceled. Relay settings are unchanged.");
        $("#import").focus({ preventScroll: true });
        return;
    }
    await action(async () => {
        if (!confirmDiscardRelaySections([], "load imported configuration")) return;
        if (f.size > 1024 * 1024) throw Error("Configuration exceeds 1 MB");
        config = await api("import", JSON.parse(await f.text()));
        unsavedProfileIds.clear();
        selected = config.activeProfileId;
        render();
        setStatus("Configuration loaded from " + f.name + " and saved on the relay.");
    });
    $("#file").value = "";
};

$("#export").onclick = () => action(async () => {
    const omittedChanges = unsavedRelaySections();
    const includeKeys = $("#includeKeys").checked;
    $("#includeKeys").checked = false;
    const data = await api("export", { includeKeys });
    const blob = new Blob([ JSON.stringify(data, null, 2) ], {
        type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "providers.json";
    const destination = window.SuiteDiskUI?.getDestination?.() || "computer";
    try {
        const prepared = window.SuiteDiskUI
            ? await SuiteDiskUI.download(anchor)
            : (anchor.click(), true);
        if (prepared === false) throw Error("Could not prepare this export. Check the Virtual disk status and retry.");
        const destinationMessage = destination === "disk"
            ? "Relay configuration prepared for saving to Virtual disk."
            : "Relay configuration download started as providers.json.";
        const credentialMessage = includeKeys
            ? " This export includes credentials."
            : " Credentials were omitted from this export.";
        const omittedMessage = omittedChanges.length
            ? " Unsaved " + omittedChanges.map(section => relaySectionLabels[section]).join(", ") + " settings were not included."
            : "";
        setStatus(destinationMessage + credentialMessage + omittedMessage);
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 3e4);
    }
});

action(async () => {
    config = await api("config");
    selected = config.activeProfileId;
    render();
});

$("#tokenLimitEnabled").onchange = () => {
    syncTokenLimitField();
};

$("#protocol").addEventListener("change", syncProtocolControls);

function pagingSummary() {
    const c = SuiteChatPaging.config();
    $("#relayPagingSummary").textContent = c.mode + " · source " + c.inputChars + " characters · output " + c.outputChars + " characters · " + (c.batch ? "pause every " + c.batch + " calls" : "no automatic pause");
}

$("#relayPaging").onclick = () => SuiteChatPaging.open();

window.addEventListener("suite-paging-settings", pagingSummary);

pagingSummary();

$("#saveHandoff").onclick = () => action(async () => {
    if (!confirmDiscardRelaySections([ "handoff", "newProfile" ], "save handoff settings")) return;
    config.agentHandoff = {
        mode: $("#handoff-mode").value,
        primaryProfileId: $("#handoff-primary").value,
        continuationProfileId: $("#handoff-continuation").value,
        detectorProfileId: $("#handoff-detector").value
    };
    await saveConfig();
    setStatus("Handoff settings saved for new agent sessions. Existing runs retain their model policy.");
});

$("#saveCollaboration").onclick = () => {
    if (!validateRelayNumberFields(collaborationNumberFields)) return;
    return action(async () => {
        if (!confirmDiscardRelaySections([ "collaboration", "newProfile" ], "save collaboration settings")) return;
        config.agentCollaboration = {
            mode: $("#collaboration-mode").value,
            members: [ ...document.querySelectorAll("[data-collaboration-profile]") ].filter(select => select.value !== "off").map(select => ({
                profileId: select.dataset.collaborationProfile,
                role: select.value
            })),
            maxConsultations: Number($("#collaboration-budget").value),
            interval: Number($("#collaboration-interval").value)
        };
        await saveConfig();
        setStatus("Collaboration settings saved. New runs use this model team; existing runs retain their policy.");
    });
};
