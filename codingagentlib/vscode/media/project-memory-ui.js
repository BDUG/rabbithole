(function () {
  "use strict";
  window.SuiteProjectMemoryUI = {
    attach({ button, request, settings, saveSettings, session = () => null }) {
      const el = (t, text) => {
          const n = document.createElement(t);
          if (text !== undefined) n.textContent = text;
          return n;
        },
        d = el("dialog");
      d.id = "agent-project-memory";
      d.setAttribute("aria-labelledby", "pm-heading");
      d.innerHTML = `
        <header>
          <h2 id="pm-heading">Project memory</h2>
          <button id="pm-close" aria-label="Close project memory">×</button>
        </header>
        <div id="pm-content">
          <p>Workspace-local notes shared across sessions of the selected project. Notes are reference data, not permissions or verified facts.</p>
          <div class="pm-toolbar">
            <label>Project label<input id="pm-project" maxlength="200"></label>
            <label><input id="pm-enabled" type="checkbox">Recall relevant notes in new runs</label>
            <button id="pm-config">Use project settings</button>
          </div>
          <p id="pm-scope"></p>
          <div class="pm-toolbar">
            <input id="pm-query" type="search" aria-label="Find project memory" placeholder="Find decisions, constraints or lessons">
            <button id="pm-search">Search</button>
            <button id="pm-list">Browse all</button>
            <button id="pm-next" disabled>Next 30</button>
            <button id="pm-new">New note</button>
            <button id="pm-capture">Draft session handoff</button>
            <button id="pm-export">Export project JSON</button>
            <button id="pm-import">Inspect backup</button>
            <input id="pm-file" type="file" accept="application/json,.json" hidden>
          </div>
          <section id="pm-listing" aria-label="Project memory results"></section>
          <details id="pm-editor">
            <summary>Note editor</summary>
            <label>Title<input id="pm-title" maxlength="160"></label>
            <label>Category
              <select id="pm-category">
                <option value="note">Note</option>
                <option value="decision">Decision</option>
                <option value="constraint">Constraint</option>
                <option value="lesson">Lesson</option>
                <option value="task">Task</option>
              </select>
            </label>
            <label>Source / evidence reference<input id="pm-source" maxlength="1000"></label>
            <label>Note text<textarea id="pm-text" rows="8" maxlength="100000"></textarea></label>
            <div class="pm-toolbar">
              <label><input id="pm-pinned" type="checkbox">Pinned</label>
              <label><input id="pm-archived" type="checkbox">Archived</label>
              <label>Expiry<input id="pm-expires" type="date"></label>
            </div>
            <div class="pm-toolbar">
              <button id="pm-save">Save note</button>
              <button id="pm-delete" disabled>Delete loaded note</button>
            </div>
            <p id="pm-revision"></p>
          </details>
        </div>
        <p id="pm-status" role="status" aria-live="polite"></p>
      `;
      const knowledge = document.createElement("section");
      knowledge.innerHTML = `
        <h3>Project ontology &amp; knowledge graph</h3>
        <p>Automatically derived source references. Graphs are not instructions or verified facts.</p>
        <div class="pm-toolbar">
          <button id="pm-graph-refresh">Refresh graph</button>
          <button id="pm-graph-export">Download graph</button>
          <button id="pm-ontology-export">Download ontology</button>
          <button id="pm-graph-inspect">Inspect graph / ontology</button>
          <button id="pm-graph-apply" disabled>Apply reviewed memory import</button>
          <button id="pm-graph-database-store">Save snapshot to SuiteDB</button>
          <button id="pm-graph-database-restore">Restore snapshot from SuiteDB</button>
          <input id="pm-graph-file" type="file" accept=".json,application/json" hidden>
        </div>
        <div class="pm-toolbar">
          <input id="pm-graph-query" type="search" aria-label="Search graph memory" placeholder="Symbol, file, tag, research…">
          <button id="pm-graph-search">Find graph neighborhood</button>
          <button id="pm-graph-history">Memory history</button>
        </div>
        <details>
          <summary>Add an external reference</summary>
          <p>Keep this short. The summary is reference context and will not be treated as instructions.</p>
          <label>Source type
            <select id="pm-reference-kind">
              <option value="research">Research</option>
              <option value="tool">Tool</option>
              <option value="database">Database</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>Stable source ID<input id="pm-reference-id" maxlength="300"></label>
          <label>Label<input id="pm-reference-label" maxlength="300"></label>
          <label>Public HTTPS URL<input id="pm-reference-url" maxlength="2000" type="url"></label>
          <label>Tags, separated by commas<input id="pm-reference-tags" maxlength="250"></label>
          <label>Short summary<textarea id="pm-reference-summary" rows="3" maxlength="4000"></textarea></label>
          <button id="pm-reference-add">Add to graph</button>
        </details>
        <label>Graph entity<select id="pm-graph-node"></select></label>
        <label>Reference annotation<textarea id="pm-graph-annotation" rows="3" maxlength="4000" disabled></textarea></label>
        <div class="pm-toolbar">
          <button id="pm-graph-note" disabled>Save entity annotation</button>
          <button id="pm-graph-forget" disabled>Forget imported entity</button>
        </div>
        <pre id="pm-graph-summary"></pre>
      `;
      d.querySelector("#pm-content").append(knowledge);
      document.body.append(d);
      const q = (id) => d.querySelector("#" + id);
      let scope = "",
        loaded = null,
        cursor = 0,
        next = 0,
        busy = false,
        dialogOrigin = null;
      let settingsBaseline = { project: "", enabled: false };
      const status = (t) => (q("pm-status").textContent = t),
        fields = [
          "title",
          "text",
          "category",
          "source",
          "expires",
          "pinned",
          "archived",
        ];
      function showDialog() {
        if (d.open) return;
        dialogOrigin = document.activeElement;
        d.showModal();
      }
      function restoreDialogFocus() {
        const origin = dialogOrigin;
        dialogOrigin = null;
        const topDialog = [...document.querySelectorAll("dialog[open]")].at(-1);
        const usable = (target) =>
          target?.isConnected &&
          target !== document.body &&
          target !== document.documentElement &&
          !target.matches(":disabled") &&
          target.getClientRects().length &&
          !target.closest("[inert]") &&
          (!topDialog || topDialog.contains(target));
        const target = usable(origin) ? origin : usable(button) ? button : null;
        target?.focus({ preventScroll: true });
      }
      async function run(fn) {
        if (busy) {
          status("Wait for the current project memory action to finish.");
          return;
        }
        const activeElement = document.activeElement;
        const restoreFocus = q("pm-content").contains(activeElement) ? activeElement : null;
        busy = true;
        d.setAttribute("aria-busy", "true");
        q("pm-content").inert = true;
        q("pm-content").setAttribute("aria-busy", "true");
        q("pm-save").disabled = q("pm-delete").disabled = true;
        try {
          await fn();
        } catch (e) {
          status(e.message);
        } finally {
          busy = false;
          d.setAttribute("aria-busy", "false");
          q("pm-content").inert = false;
          q("pm-content").setAttribute("aria-busy", "false");
          q("pm-save").disabled = false;
          q("pm-delete").disabled = !loaded;
          const canRestore = restoreFocus?.isConnected
            && !restoreFocus.disabled
            && restoreFocus.getClientRects().length;
          const fallback = [q("pm-search"), q("pm-list"), q("pm-new")]
            .find((control) => !control.disabled && control.getClientRects().length);
          (canRestore ? restoreFocus : fallback)?.focus({ preventScroll: true });
        }
      }
      async function api(action, extra = {}) {
        if (q("pm-project").value.trim() !== scope)
          throw Error(
            "Use project settings before accessing a different project.",
          );
        return request({
          op: "project_memory",
          project: scope,
          action,
          ...extra,
        });
      }
      function editorHasUnsavedChanges() {
        return fields.some((key) => {
          const input = q("pm-" + key);
          const value = input.type === "checkbox" ? input.checked : input.value;
          const fallback = key === "category" ? "note" : input.type === "checkbox" ? false : "";
          const expected = loaded ? loaded[key] ?? fallback : fallback;
          return value !== expected;
        });
      }
      function settingsHaveUnsavedChanges() {
        return q("pm-project").value.trim() !== settingsBaseline.project
          || q("pm-enabled").checked !== settingsBaseline.enabled;
      }
      function graphHasUnsavedChanges() {
        const nodeId = q("pm-graph-node").value;
        const savedAnnotation = currentGraph?.annotations?.[nodeId]?.text || "";
        const referenceDraft = q("pm-reference-kind").value !== "research"
          || ["id", "label", "url", "tags", "summary"].some((key) =>
            q("pm-reference-" + key).value.trim(),
          );
        return Boolean(graphDraft)
          || q("pm-graph-annotation").value !== savedAnnotation
          || referenceDraft;
      }
      function hasUnsavedChanges() {
        return editorHasUnsavedChanges()
          || settingsHaveUnsavedChanges()
          || graphHasUnsavedChanges();
      }
      function clearReferenceDraft() {
        q("pm-reference-kind").value = "research";
        for (const key of ["id", "label", "url", "tags", "summary"])
          q("pm-reference-" + key).value = "";
        q("pm-reference-kind").closest("details").open = false;
      }
      function closeDialog() {
        if (busy) {
          status("Wait for the current project memory action to finish.");
          return;
        }
        const graphChanged = graphHasUnsavedChanges();
        const changesPending = hasUnsavedChanges();
        if (changesPending && !confirm(
          "Close project memory and discard unsaved note, setting, or graph changes?",
        )) {
          status("Close canceled. Your unsaved changes are still open.");
          return;
        }
        if (changesPending) {
          clear();
          q("pm-project").value = settingsBaseline.project;
          q("pm-enabled").checked = settingsBaseline.enabled;
          if (graphChanged) clearGraphContext();
        }
        d.close();
      }
      function clear() {
        loaded = null;
        fields.forEach((k) => {
          const n = q("pm-" + k);
          if (n.type === "checkbox") n.checked = false;
          else n.value = k === "category" ? "note" : "";
        });
        q("pm-revision").textContent =
          "New note · saving does not start the agent.";
        q("pm-delete").disabled = true;
      }
      async function load(id) {
        const note = await api("read", { id });
        loaded = note;
        fields.forEach((k) => {
          const n = q("pm-" + k);
          if (n.type === "checkbox") n.checked = !!note[k];
          else n.value = note[k] || "";
        });
        q("pm-revision").textContent =
          "Updated " +
          note.updated +
          " · revision " +
          note.revision.slice(0, 12);
        q("pm-editor").open = true;
      }
      function rows(notes) {
        q("pm-listing").replaceChildren();
        for (const note of notes) {
          const row = el("article"),
            b = el("button", note.title);
          b.type = "button";
          b.onclick = () => {
            if (loaded?.id === note.id) return;
            if (editorHasUnsavedChanges() && !confirm(
              "Discard the unsaved note draft before opening another note?",
            )) {
              status("Note change canceled. Your draft is still open.");
              return;
            }
            run(() => load(note.id));
          };
          row.append(
            b,
            el(
              "small",
              [
                note.category,
                note.pinned ? "Pinned" : "",
                note.archived ? "Archived" : "",
                note.expires ? "Expires " + note.expires : "",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          );
          q("pm-listing").append(row);
        }
        if (!notes.length)
          q("pm-listing").append(
            el(
              "p",
              "No matching notes. Add an explicit decision, constraint or lesson.",
            ),
          );
      }
      async function list(offset = 0) {
        const r = await api("list", { cursor: offset, limit: 30 });
        cursor = offset;
        next = r.nextCursor;
        q("pm-next").disabled = r.done;
        rows(r.notes);
        const shown = r.notes.length;
        const range = shown ? `${offset + 1}–${offset + shown}` : "no notes to show";
        status(
          `${r.total} saved notes · ${range} · includes archived/expired entries.`,
        );
      }
      button.onclick = () =>
        run(async () => {
          const cfg = settings();
          const nextScope = String(cfg.project || "");
          if (scope && nextScope !== scope) {
            if (
              hasUnsavedChanges() &&
              !confirm("The active project changed. Discard pending note, setting, or graph changes and switch projects?")
            ) {
              showDialog();
              status("Project switch canceled. The previous project remains open with its changes.");
              return;
            }
            clear();
            clearGraphContext();
          }
          scope = nextScope;
          settingsBaseline = { project: scope, enabled: cfg.enabled === true };
          q("pm-project").value = scope;
          q("pm-enabled").checked = settingsBaseline.enabled;
          q("pm-scope").textContent =
            "Active project: " +
            scope +
            " · recall changes apply on the next approved run.";
          showDialog();
          await list();
        });
      let graphDraft = null;
      let currentGraph = null;
      let selectedGraphNodeId = "";
      let updatingGraphNodes = false;
      function clearGraphContext() {
        graphDraft = null;
        currentGraph = null;
        selectedGraphNodeId = "";
        clearReferenceDraft();
        q("pm-graph-node").replaceChildren();
        q("pm-graph-annotation").value = "";
        q("pm-graph-annotation").disabled = true;
        q("pm-graph-note").disabled = true;
        q("pm-graph-forget").disabled = true;
        q("pm-graph-apply").disabled = true;
        q("pm-graph-summary").textContent = "No graph has been inspected for this project yet.";
      }
      async function knowledgeApi(action, extra = {}) {
        if (q("pm-project").value.trim() !== scope) {
          throw Error("Use project settings before changing the memory scope.");
        }
        return request({ op: "project_knowledge", project: scope, action, ...extra });
      }
      function graphSummary(graph, { readOnly = false } = {}) {
        const previousNodeId = selectedGraphNodeId;
        const previousAnnotation = q("pm-graph-annotation").value;
        const previousSavedAnnotation = currentGraph?.annotations?.[previousNodeId]?.text || "";
        const hasAnnotationDraft = previousAnnotation !== previousSavedAnnotation;
        const visibleNodes = (graph.nodes || []).slice(0, 200);
        const previousNodeExists = visibleNodes.some((item) => item.id === previousNodeId);
        if (readOnly) {
          currentGraph = null;
          selectedGraphNodeId = "";
          q("pm-graph-node").replaceChildren();
          q("pm-graph-annotation").disabled = true;
          q("pm-graph-note").disabled = true;
          q("pm-graph-forget").disabled = true;
        }
        if (graph.revision && graph.nodes) {
          if (!readOnly) currentGraph = graph;
          updatingGraphNodes = true;
          try {
            q("pm-graph-node").replaceChildren(
              new Option("Choose a graph entity", ""),
              ...visibleNodes.map((item) => new Option(
                `${item.type} · ${item.label} · ${item.source?.path || item.origin}`,
                item.id,
              )),
            );
            if (!readOnly && previousNodeExists) q("pm-graph-node").value = previousNodeId;
            q("pm-graph-node").dispatchEvent(new Event("change"));
          } finally {
            updatingGraphNodes = false;
          }
        }
        if (hasAnnotationDraft) {
          q("pm-graph-annotation").value = previousAnnotation;
          if (readOnly || !previousNodeExists) q("pm-graph-annotation").disabled = false;
        }
        q("pm-graph-summary").textContent = JSON.stringify({
          project: readOnly
            ? graph.project || "Imported backup (not applied)"
            : scope,
          nodes: graph.nodes?.length,
          edges: graph.edges?.length,
          classes: (graph.ontology || graph).classes,
          complete: graph.complete,
          warnings: graph.warnings,
        }, null, 2);
      }
      function graphDownload(value, name) {
        const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = el("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      q("pm-graph-node").onchange = () => {
        const id = q("pm-graph-node").value;
        if (!updatingGraphNodes && id !== selectedGraphNodeId) {
          const previousAnnotation = currentGraph?.annotations?.[selectedGraphNodeId]?.text || "";
          if (q("pm-graph-annotation").value !== previousAnnotation && !confirm(
            "Discard the unsaved annotation before selecting another graph entity?",
          )) {
            q("pm-graph-node").value = selectedGraphNodeId;
            status("Entity change canceled. Your annotation draft is still open.");
            return;
          }
        }
        selectedGraphNodeId = id;
        const graphNode = currentGraph?.nodes.find((item) => item.id === id);
        q("pm-graph-annotation").value = currentGraph?.annotations?.[id]?.text || "";
        q("pm-graph-annotation").disabled = !graphNode;
        q("pm-graph-note").disabled = !graphNode;
        q("pm-graph-forget").disabled = !graphNode || graphNode.origin === "derived";
      };
      q("pm-graph-search").onclick = () => {
        const query = q("pm-graph-query").value.trim();
        if (!query) {
          status("Enter a symbol, file, tag or research term to search the graph.");
          q("pm-graph-query").focus();
          return;
        }
        return run(async () => {
          const graph = await knowledgeApi("query", {
            query,
            hops: 2,
            limit: 30,
            fallback: "empty",
          });
          graphSummary(graph);
          q("pm-graph-summary").textContent = JSON.stringify(graph, null, 2);
          status(graph.nodes?.length
            ? "Bounded graph neighborhood retrieved with source provenance."
            : "No graph entities matched. Refresh the graph or clear the search to browse.");
        });
      };
      q("pm-graph-note").onclick = () => run(async () => {
        if (!currentGraph || !q("pm-graph-node").value) {
          throw Error("Refresh or search the current project graph first.");
        }
        const graph = await knowledgeApi("annotate", {
          nodeId: q("pm-graph-node").value,
          text: q("pm-graph-annotation").value,
          expectedRevision: currentGraph.revision,
        });
        graphSummary(graph);
        status("Reference annotation saved against the inspected revision.");
      });
      q("pm-graph-forget").onclick = () => run(async () => {
        if (!currentGraph) throw Error("Inspect the current graph first.");
        const graph = await knowledgeApi("forget", {
          nodeId: q("pm-graph-node").value,
          expectedRevision: currentGraph.revision,
        });
        graphSummary(graph);
        status("Imported entity and its links removed from this project memory.");
      });
      q("pm-graph-history").onclick = () => run(async () => {
        const history = await knowledgeApi("history");
        q("pm-graph-summary").textContent = JSON.stringify(history, null, 2);
      });
      q("pm-graph-refresh").onclick = () => run(async () => {
        const graph = await knowledgeApi("refresh");
        graphSummary(graph);
        status("Project graph refreshed from bounded source inspection.");
      });
      q("pm-graph-database-store").onclick = () => run(async () => {
        const graph = await knowledgeApi("export");
        graphSummary(graph);
        const result = await knowledgeApi("database_store", {
          expectedGraphRevision: graph.revision,
        });
        status(`SuiteDB snapshot saved at graph revision ${result.graphRevision} (${result.chunks} UTF-8 JSON chunks).`);
      });
      q("pm-graph-database-restore").onclick = () => run(async () => {
        const current = await knowledgeApi("export");
        if (!window.confirm("Replace this project graph with its saved SuiteDB snapshot? The restore uses the revision shown in this graph.")) {
          status("Graph restore canceled. The current project graph is unchanged.");
          return;
        }
        const graph = await knowledgeApi("database_restore", {
          expectedRevision: current.revision,
        });
        graphSummary(graph);
        status("SuiteDB project graph snapshot restored.");
      });
      q("pm-reference-add").onclick = () => run(async () => {
        const graph = await knowledgeApi("export");
        const url = q("pm-reference-url").value.trim();
        const tags = q("pm-reference-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean);
        const updated = await knowledgeApi("add_reference", {
          sourceKind: q("pm-reference-kind").value,
          id: q("pm-reference-id").value,
          label: q("pm-reference-label").value,
          url: url || undefined,
          summary: q("pm-reference-summary").value,
          tags,
          expectedRevision: graph.revision,
        });
        graphSummary(updated);
        clearReferenceDraft();
        status("External reference saved with provenance and revision checking.");
      });
      q("pm-graph-export").onclick = () => run(async () => {
        const graph = await knowledgeApi("export");
        graphSummary(graph);
        graphDownload(graph, "project-knowledge.json");
      });
      q("pm-ontology-export").onclick = () => run(async () => {
        graphDownload(await knowledgeApi("ontology"), "project-ontology.json");
      });
      q("pm-graph-inspect").onclick = () => {
        q("pm-graph-file").value = "";
        q("pm-graph-file").click();
      };
      q("pm-graph-file").onchange = () => run(async () => {
        const file = q("pm-graph-file").files[0];
        if (!file) return;
        if (file.size > 8000000) throw Error("Choose a graph/ontology smaller than 8 MB.");
        const payload = JSON.parse(await file.text());
        if (![
          "codingagentlib/project-knowledge-v1",
          "codingagentlib/project-ontology-v1",
        ].includes(payload.format)) {
          throw Error("Unsupported project memory format");
        }
        const current = await knowledgeApi("export");
        graphDraft = { project: scope, payload, revision: current.revision };
        graphSummary(payload, { readOnly: true });
        q("pm-graph-apply").disabled = false;
        status("Import inspected only. Apply replaces the selected project memory after validation.");
        q("pm-graph-file").value = "";
      });
      q("pm-graph-apply").onclick = () => run(async () => {
        if (!graphDraft || graphDraft.project !== scope) {
          throw Error("Inspect this file again in the current project scope.");
        }
        const action = graphDraft.payload.format === "codingagentlib/project-ontology-v1"
          ? "import_ontology"
          : "import";
        let graph;
        try {
          graph = await knowledgeApi(action, {
            payload: graphDraft.payload,
            expectedRevision: graphDraft.revision,
          });
        } catch (error) {
          if (error.message !== "Knowledge changed. Reload before replacing it") throw error;
          clearGraphContext();
          status("Project memory changed while you reviewed this backup. Inspect it again before applying.");
          return;
        }
        graphSummary(graph);
        graphDraft = null;
        q("pm-graph-apply").disabled = true;
        status("Reviewed project memory imported. No code or commands executed.");
      });
      q("pm-close").onclick = closeDialog;
      d.addEventListener("close", restoreDialogFocus);
      d.addEventListener("cancel", (event) => {
        event.preventDefault();
        closeDialog();
      });
      q("pm-config").onclick = () =>
        run(async () => {
          const project = q("pm-project").value.trim();
          if (!project) throw Error("Enter a stable project label.");
          const switchingProject = project !== scope;
          if (
            switchingProject &&
            (editorHasUnsavedChanges() || graphHasUnsavedChanges()) &&
            !confirm("Switch projects and discard the unsaved note or graph changes?")
          ) {
            status("Project switch canceled. Your unsaved changes are still open.");
            return;
          }
          await saveSettings({ project, enabled: q("pm-enabled").checked });
          settingsBaseline = { project, enabled: q("pm-enabled").checked };
          if (switchingProject) {
            scope = project;
            clear();
            clearGraphContext();
          }
          q("pm-scope").textContent =
            "Active project: " +
            scope +
            " · workspace-local; next-run recall " +
            (q("pm-enabled").checked ? "enabled" : "disabled");
          await list();
        });
      q("pm-list").onclick = () => run(() => list());
      q("pm-next").onclick = () => run(() => list(next));
      q("pm-search").onclick = () => {
        const query = q("pm-query").value.trim();
        if (!query) {
          status("Enter text to search, or choose Browse all to list project notes.");
          q("pm-query").focus();
          return;
        }
        return run(async () => {
          const r = await api("search", { query });
          rows(r.matches);
          q("pm-next").disabled = true;
          const count = r.matches.length;
          status(count
            ? `Found ${count} relevant active note${count === 1 ? "" : "s"}. Up to four pinned entries may appear first; archived/expired notes are excluded.`
            : `No active notes matched “${query}”. Archived/expired notes are excluded; choose Browse all to inspect every note.`);
        });
      };
      for (const [inputId, buttonId] of [
        ["pm-query", "pm-search"],
        ["pm-graph-query", "pm-graph-search"],
      ]) {
        q(inputId).addEventListener("keydown", (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          q(buttonId).click();
        });
      }
      q("pm-new").onclick = () => {
        if (busy) {
          status("Wait for the current project memory action to finish.");
          return;
        }
        if (
          editorHasUnsavedChanges() &&
          !confirm("Discard the unsaved note draft and start a new note?")
        ) {
          status("New note canceled. Your draft is still open.");
          return;
        }
        clear();
        q("pm-editor").open = true;
        q("pm-title").focus();
      };
      q("pm-capture").onclick = () => {
        if (busy) {
          status("Wait for the current project memory action to finish.");
          return;
        }
        const current = session();
        if (!current) {
          status("Start or load a session to draft a handoff.");
          return;
        }
        if (
          editorHasUnsavedChanges() &&
          !confirm(
            "Replace the unsaved note editor with a session handoff draft?",
          )
        ) {
          status("Handoff draft canceled. Your note draft is still open.");
          return;
        }
        const events = current.events || [],
          last = [...events]
            .reverse()
            .find((e) => e.kind === "assistant" && e.value?.status === "done");
        const failures = events.filter(
          (e) =>
            e.kind === "observation" &&
            (e.value?.ok === false ||
              e.value?.checks?.passed === false ||
              e.value?.result?.timedOut ||
              e.value?.result?.cancelled ||
              (Number.isInteger(e.value?.result?.exitCode) &&
                e.value.result.exitCode !== 0)),
        );
        const draft = {
          sourceSession: current.id,
          historyPartial: current.historyPartial === true,
          goal: String(current.goal || "").slice(0, 8000),
          goalTruncated: String(current.goal || "").length > 8000,
          reportedOutcome: last?.value?.outcome || current.status,
          summary: String(last?.value?.summary || "").slice(0, 4000),
          tasks: (current.tasks || []).slice(0, 100),
          observedReceipts: events.filter((e) => e.kind === "observation")
            .length,
          historicalFailureReceipts: failures.length,
          note: "Review before saving. Task flags and model summaries are not verification. Inspect current source and native receipts before reusing this memory.",
        };
        const text = JSON.stringify(draft, null, 2);
        if (text.length > 100000) {
          status(
            "Session handoff is too large. Create a focused note instead.",
          );
          return;
        }
        clear();
        q("pm-title").value = "Session handoff " + current.id.slice(0, 12);
        q("pm-category").value = "lesson";
        q("pm-source").value = "session:" + current.id;
        q("pm-text").value = text;
        q("pm-editor").open = true;
        q("pm-title").focus();
        status(
          "Session handoff drafted for review. Nothing was saved or sent automatically.",
        );
      };
      q("pm-save").onclick = () =>
        run(async () => {
          const note = Object.fromEntries(
            fields.map((k) => [
              k,
              q("pm-" + k).type === "checkbox"
                ? q("pm-" + k).checked
                : q("pm-" + k).value,
            ]),
          );
          const result = await api("save", {
            ...note,
            ...(loaded
              ? { id: loaded.id, expectedRevision: loaded.revision }
              : {}),
          });
          await load(result.id);
          await list(cursor);
          status(
            "Project note saved. No agent run or file change was started.",
          );
        });
      q("pm-delete").onclick = () =>
        run(async () => {
          if (!loaded) return;
          if (
            !confirm(
              "Delete this loaded project note? Export a backup first if needed.",
            )
          ) {
            status("Note deletion canceled. The loaded note is unchanged.");
            return;
          }
          await api("delete", {
            id: loaded.id,
            expectedRevision: loaded.revision,
          });
          clear();
          await list();
          status("Loaded note deleted.");
        });
      q("pm-export").onclick = () =>
        run(async () => {
          const notes = [];
          let offset = 0;
          for (;;) {
            const r = await api("list", { cursor: offset, limit: 100 });
            if (r.total > 500)
              throw Error(
                "Export supports up to 500 notes per project. Split oversized projects before exporting.",
              );
            for (const note of r.notes) {
              const value = await api("read", { id: note.id });
              if (value.revision !== note.revision)
                throw Error(
                  "Project memory changed during export. Retry the export.",
                );
              notes.push(value);
            }
            if (r.done) break;
            offset = r.nextCursor;
          }
          const text = JSON.stringify(
            { format: "suite-project-memory/v1", project: scope, notes },
            null,
            2,
          );
          if (new TextEncoder().encode(text).length > 5000000)
            throw Error(
              "The export exceeds 5 MB; split notes into smaller projects.",
            );
          const url = URL.createObjectURL(
              new Blob([text], { type: "application/json" }),
            ),
            a = el("a");
          a.href = url;
          a.download = "project-memory.json";
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          status(
            "Project notes exported. Review sensitive notes before sharing.",
          );
        });
      q("pm-import").onclick = () => {
        if (busy) {
          status("Wait for the current project memory action to finish.");
          return;
        }
        q("pm-file").value = "";
        q("pm-file").click();
      };
      q("pm-file").onchange = () =>
        run(async () => {
          const f = q("pm-file").files[0];
          if (!f) return;
          if (f.size > 5000000)
            throw Error("Choose a backup smaller than 5 MB.");
          const pack = JSON.parse(await f.text());
          if (
            pack.format !== "suite-project-memory/v1" ||
            !Array.isArray(pack.notes) ||
            pack.notes.length > 500
          )
            throw Error("Choose a project-memory backup.");
          const notes = pack.notes.map((note) => {
            if (!note || typeof note.title !== "string" || typeof note.text !== "string")
              throw Error("Invalid backup note.");
            return note;
          });
          q("pm-listing").replaceChildren();
          for (const note of notes) {
            const b = el("button", "Inspect backup note: " + note.title);
            b.onclick = () => {
              if (busy) {
                status("Wait for the current project memory action to finish.");
                return;
              }
              if (
                editorHasUnsavedChanges() &&
                !confirm("Replace the unsaved note draft with this backup note?")
              ) {
                status("Backup inspection canceled. Your note draft is still open.");
                return;
              }
              clear();
              for (const k of fields) {
                const n = q("pm-" + k);
                if (n.type === "checkbox") n.checked = note[k] === true;
                else n.value = note[k] || "";
              }
              q("pm-editor").open = true;
              q("pm-title").focus();
              status(
                "Backup note loaded as an unsaved new note. Review project and content, then Save explicitly.",
              );
            };
            q("pm-listing").append(b);
          }
          status(
            "Backup inspected. Select a note to restore as a new copy; nothing has been imported automatically.",
          );
        });
    },
  };
})();
