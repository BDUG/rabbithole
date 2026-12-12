(function () {
  "use strict";
  const T = window.SuiteTemplates,
    C = window.SuitePromptLibraryCore,
    pathSegments = location.pathname.split("/").filter(Boolean);
  if (!T || !C) return;
  const app =
      window.SuiteWorkspaceAdapter?.name ||
      window.SuiteAgentAdapter?.name ||
      (pathSegments[0] === "webapps" ? pathSegments[1] : pathSegments[0]),
    make = (tag, text) => {
      const n = document.createElement(tag);
      if (text !== undefined) n.textContent = text;
      return n;
    };
  let target = null,
    selected = null,
    records = [],
    inputs = new Map(),
    serial = 0;
  const dialog = make("dialog");
  dialog.id = "suite-prompt-library";
  dialog.className = "sai-dialog";
  dialog.setAttribute("aria-labelledby", "spl-title");
  dialog.innerHTML =
    '<div class="spl-head"><h2 id="spl-title">Reusable AI prompt workflows</h2><button type="button" id="spl-close">Close</button></div><p id="spl-target"></p><p>Save editable instructions for this app or all apps. Placeholders use <code>{{input:name}}</code>; values are inserted as literal text. Insertion adds a draft only. Nothing is sent or executed automatically.</p><div class="spl-layout"><section><input id="spl-search" type="search" aria-label="Search prompt workflows" placeholder="Search names, tags and descriptions"><button type="button" id="spl-refresh">Refresh</button><div id="spl-list"></div></section><section><div class="spl-row"><button type="button" id="spl-new">New workflow</button><button type="button" id="spl-starter">Starter workflow</button><button type="button" id="spl-current">Use current draft</button></div><label>Name<input id="spl-name"></label><label>Description<input id="spl-description"></label><label>Tags<input id="spl-tags" placeholder="Comma separated"></label><label><input id="spl-shared" type="checkbox">Available in all apps</label><label>Workflow prompt<textarea id="spl-body" rows="7" spellcheck="false"></textarea></label><div class="spl-row"><button type="button" id="spl-save">Save as new workflow</button><button type="button" id="spl-update" disabled>Update selected workflow</button><button type="button" id="spl-export">Export workflow</button><button type="button" id="spl-import">Import workflow</button><input id="spl-file" type="file" accept=".json,application/json" data-disk-label="AI prompt workflow" hidden></div><h3>Placeholder values</h3><div id="spl-values"></div><div class="spl-row"><button type="button" id="spl-preview">Preview draft</button><button type="button" id="spl-insert">Insert into current draft</button></div><textarea id="spl-result" rows="6" readonly aria-label="Prompt workflow preview"></textarea></section></div><p id="spl-status" role="status"></p>';
  document.body.append(dialog);
  dialog.addEventListener("keydown", (e) => e.stopPropagation());
  const q = (id) => dialog.querySelector("#" + id),
    status = (text) => (q("spl-status").textContent = text);
  const style = make("style");
  style.textContent =
    "#suite-prompt-library{width:min(1100px,calc(100vw - 24px));max-height:90dvh;overflow:auto;color:#343b43;background:#fff;border:1px solid #d9dde1;border-radius:12px;padding:20px}.spl-head,.spl-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.spl-head h2{flex:1}.spl-layout{display:grid;grid-template-columns:minmax(180px,1fr) minmax(0,2fr);gap:20px}.spl-layout section{min-width:0}.spl-layout input:not([type=checkbox]),.spl-layout select,.spl-layout textarea{display:block;width:100%;box-sizing:border-box;font:inherit;padding:8px;margin:6px 0 12px;border:1px solid #d9dde1;border-radius:6px}.spl-layout button,.spl-head button,.suite-prompt-library-button{font:inherit;padding:7px 10px;border:1px solid #d9dde1;border-radius:6px;background:#fff;color:#343b43;cursor:pointer}.spl-layout button:focus-visible,.spl-layout input:focus-visible,.spl-layout textarea:focus-visible{outline:2px solid #3f6f98;outline-offset:2px}.spl-record{border-bottom:1px solid #d9dde1;padding:10px 0;overflow-wrap:anywhere}#spl-list{max-height:60vh;overflow:auto}#spl-insert{background:#8b1e3f;color:white}.suite-prompt-library-button{margin:6px 0}#suite-prompt-library button:disabled{opacity:.5;cursor:default}@media(max-width:700px){.spl-layout{grid-template-columns:1fr}#spl-list{max-height:200px}}";
  document.head.append(style);
  const briefBox = make("details"),
    briefTitle = make("summary", "Build a structured task brief");
  briefBox.id = "spl-brief";
  briefBox.append(briefTitle);
  briefBox.insertAdjacentHTML(
    "beforeend",
    '<p>Set a clear goal, scope and success criteria. Building changes only the workflow editor; preview and insert when ready.</p><label>Task mode<select id="spl-brief-mode"><option value="edit">Propose edits</option><option value="review">Review only</option><option value="plan">Plan only</option><option value="explain">Explain only</option></select></label><label>Goal<textarea id="spl-brief-goal" rows="3"></textarea></label><label>Scope<textarea id="spl-brief-scope" rows="2" placeholder="Specific sections, objects, files or current content"></textarea></label><label>Constraints<textarea id="spl-brief-constraints" rows="2"></textarea></label><label>Success criteria<textarea id="spl-brief-acceptance" rows="3" placeholder="Observable outcomes and checks"></textarea></label><label><input id="spl-brief-append" type="checkbox" checked>Append to the workflow text</label><button type="button" id="spl-brief-build">Build task brief</button>',
  );
  q("spl-name").closest("label").before(briefBox);
  const startingLabel = make("label", "App-specific starting point"),
    startingSelect = make("select"),
    startingUse = make("button", "Use starting point");
  startingSelect.id = "spl-brief-starter";
  startingUse.id = "spl-brief-use-starter";
  startingUse.type = "button";
  const startingPoints = C.starters(app);
  for (const recipe of startingPoints) {
    const option = make("option", recipe.title);
    option.value = recipe.id;
    startingSelect.append(option);
  }
  startingLabel.append(startingSelect);
  briefBox.querySelector("p").after(startingLabel, startingUse);
  startingUse.disabled = !startingPoints.length;
  startingUse.onclick = () => {
    const recipe = startingPoints.find((r) => r.id === startingSelect.value);
    if (!recipe) return;
    for (const key of ["goal", "scope", "constraints", "acceptance", "mode"])
      q("spl-brief-" + key).value = recipe[key];
    status(
      "Starting-point fields filled. Edit the goal and criteria, then Build task brief. The workflow text and current app draft are unchanged.",
    );
  };
  q("spl-brief-build").onclick = () =>
    run(() => {
      const fields = Object.fromEntries(
          ["goal", "scope", "constraints", "acceptance", "mode"].map((key) => [
            key,
            q("spl-brief-" + key).value,
          ]),
        ),
        text = C.brief(app, fields, target?.id === "ag-goal");
      q("spl-body").value =
        (q("spl-brief-append").checked && q("spl-body").value.trim()
          ? q("spl-body").value + "\n\n"
          : "") + text;
      if (!q("spl-name").value.trim())
        q("spl-name").value = app + " " + fields.mode + " brief";
      placeholders();
      status(
        "Task brief built in the workflow editor. Preview, edit, save or insert it; no request was sent.",
      );
    });
  async function run(fn) {
    try {
      await fn();
    } catch (error) {
      serial++;
      status(error.message);
    }
  }
  function metadata() {
    return T.metadata({
      name: q("spl-name").value,
      description: q("spl-description").value,
      tags: q("spl-tags").value,
    });
  }
  function scope() {
    return selected?.tool || (q("spl-shared").checked ? "*" : app);
  }
  function values() {
    return Object.fromEntries(
      [...inputs].map(([name, input]) => [name, input.value]),
    );
  }
  function placeholders() {
    const old = values();
    inputs = new Map();
    q("spl-values").replaceChildren();
    for (const name of C.variables(q("spl-body").value)) {
      const label = make("label", name),
        input = make("textarea");
      input.rows = 2;
      input.setAttribute("aria-label", "Placeholder " + name);
      input.value = old[name] || "";
      label.append(input);
      q("spl-values").append(label);
      inputs.set(name, input);
    }
    q("spl-result").value = "";
  }
  function populate(record = null) {
    selected = record;
    q("spl-name").value = record?.name || "";
    q("spl-description").value = record?.description || "";
    q("spl-tags").value = record?.tags.join(", ") || "";
    q("spl-body").value = record?.document.prompt || "";
    q("spl-shared").checked = record?.tool === "*";
    q("spl-shared").disabled = !!record;
    q("spl-update").disabled = !record;
    inputs = new Map();
    placeholders();
  }
  function render() {
    const query = q("spl-search").value.toLocaleLowerCase();
    q("spl-list").replaceChildren();
    const rows = records.filter((r) =>
      (r.name + " " + r.description + " " + r.tags.join(" "))
        .toLocaleLowerCase()
        .includes(query),
    );
    for (const record of rows) {
      const row = make("article");
      row.className = "spl-record";
      row.dataset.workflowId = record.id;
      row.append(
        make("strong", record.name),
        make(
          "p",
          (record.tool === "*" ? "All apps" : app) + " · " + record.description,
        ),
        make("small", record.tags.join(" · ")),
      );
      const load = make("button", "Load workflow"),
        remove = make("button", "Delete workflow");
      load.type = remove.type = "button";
      load.onclick = () => {
        populate(record);
        status(
          "Loaded for editing and placeholder entry. No draft was changed.",
        );
      };
      remove.onclick = () =>
        run(async () => {
          await T.remove(record.id, "prompt:" + record.tool);
          if (selected?.id === record.id) populate();
          await refresh();
        });
      row.append(load, remove);
      q("spl-list").append(row);
    }
    status(rows.length + " matching workflows.");
  }
  async function refresh() {
    const ticket = ++serial,
      sets = await Promise.all([T.list("prompt:" + app), T.list("prompt:*")]);
    if (ticket !== serial) return;
    records = sets.flat().map((r) => ({ ...r, tool: r.tool.slice(7) }));
    render();
  }
  q("spl-close").onclick = () => dialog.close();
  q("spl-new").onclick = () => populate();
  q("spl-starter").onclick = () => {
    populate();
    q("spl-name").value = "Focused " + app + " improvement";
    q("spl-body").value =
      "Improve {{input:goal}} in the current " +
      app +
      " content. Constraints: {{input:constraints}}. Preserve unrelated content and stable IDs. Ask when requirements are uncertain. Follow the supplied schema, return reviewable changes and explain verification without claiming execution.";
    placeholders();
  };
  q("spl-current").onclick = () => {
    populate();
    q("spl-body").value = target?.value || "";
    placeholders();
  };
  q("spl-body").oninput = placeholders;
  q("spl-search").oninput = render;
  q("spl-refresh").onclick = () => run(refresh);
  q("spl-save").onclick = () =>
    run(async () => {
      const prompt = q("spl-body").value;
      if (!prompt.trim()) throw Error("Enter workflow prompt text.");
      await T.put(
        "prompt:" + (q("spl-shared").checked ? "*" : app),
        metadata(),
        { prompt },
      );
      await refresh();
    });
  q("spl-update").onclick = () =>
    run(async () => {
      if (!selected) throw Error("Load a workflow first.");
      const prompt = q("spl-body").value;
      if (!prompt.trim()) throw Error("Enter workflow prompt text.");
      await T.edit(selected.id, "prompt:" + selected.tool, metadata(), {
        prompt,
      });
      await refresh();
      status("Saved workflow updates.");
    });
  q("spl-preview").onclick = () =>
    run(() => {
      q("spl-result").value = C.render(q("spl-body").value, values());
      status("Preview only; no request sent.");
    });
  q("spl-insert").onclick = () =>
    run(() => {
      if (!target || !target.isConnected || target.disabled || target.readOnly)
        throw Error("Wait for the target input to become available.");
      const text = C.render(q("spl-body").value, values());
      const combined =
        target.value + (target.value.trim() ? "\n\n" : "") + text;
      if (combined.length > (target.maxLength > 0 ? target.maxLength : 100000))
        throw Error(
          "The combined draft is too long. Shorten the workflow or the current draft.",
        );
      target.value = combined;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      dialog.close();
      target.focus();
    });
  q("spl-export").onclick = () =>
    run(() => {
      const value = C.pack(scope(), metadata(), q("spl-body").value),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(value, null, 2)], {
            type: "application/json",
          }),
        ),
        a = make("a");
      a.href = url;
      a.download = "ai-prompt-workflow.json";
      if (window.SuiteDiskUI) SuiteDiskUI.download(a);
      else a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
  q("spl-import").onclick = () => q("spl-file").click();
  q("spl-file").onchange = () =>
    run(async () => {
      try {
        const file = q("spl-file").files[0];
        if (!file) return;
        const value = C.unpack(JSON.parse(await file.text()), app);
        await T.put("prompt:" + value.tool, T.metadata(value), {
          prompt: value.prompt,
        });
        await refresh();
      } finally {
        q("spl-file").value = "";
      }
    });
  function mount() {
    for (const [selector, label, id] of [
      ["#sai-prompt, #prompt", "chat", "chat"],
      ["#ag-goal", "coding agent", "agent"],
    ]) {
      const input =
        id === "chat"
          ? document.querySelector("#sai-prompt") ||
            document.querySelector("#prompt")
          : document.querySelector(selector);
      if (!input || input.dataset.promptLibraryMounted) continue;
      input.dataset.promptLibraryMounted = "true";
      const launch = make("button", "Prompt workflows");
      launch.type = "button";
      launch.id = "suite-prompt-library-" + id;
      launch.className = "suite-prompt-library-button";
      launch.setAttribute("aria-label", "Prompt workflows for " + label);
      launch.onclick = () => {
        target = input;
        q("spl-target").textContent =
          app + " · insert into " + label + " draft";
        dialog.showModal();
        run(refresh);
      };
      input.after(launch);
    }
  }
  mount();
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", mount, { once: true });
})();
