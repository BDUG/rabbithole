'use strict';

const crypto = require('node:crypto');

class WorkflowDesignerViewProvider {
  constructor({ context, vscode, onMessage, getState }) {
    this.context = context;
    this.vscode = vscode;
    this.onMessage = onMessage;
    this.getState = getState;
    this.view = null;
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    view.webview.html = this.html(view.webview);
    const listener = view.webview.onDidReceiveMessage(message => {
      if (message?.command === 'selectResourceSection') {
        const section = message.section === 'workflow' ? 'workflow' : message.section === 'resources' ? 'resources' : '';
        if (!section) return this.post({ kind: 'error', text: 'Choose a valid Agent Resources tab.' });
        const viewId = section === 'workflow' ? 'workflowDesignerView' : 'resourceManagerView';
        Promise.resolve(this.vscode.commands.executeCommand('setContext', 'codingagent.resourceSection', section))
          .then(() => this.vscode.commands.executeCommand(`codingagent.${viewId}.focus`))
          .catch(error => this.post({ kind: 'error', text: String(error?.message || error) }));
        return;
      }
      Promise.resolve(this.onMessage(message)).then(result => {
        this.post({ kind: 'actionComplete', command: message?.command, result });
        if (!['refreshResources', 'loadVisualWorkflow', 'saveVisualWorkflow', 'deleteVisualWorkflow', 'runRelayWorkflow', 'publishN8nWorkflow'].includes(message?.command)) return;
        return this.refresh();
      }).catch(error => {
        this.post({ kind: 'error', command: message?.command, text: String(error?.message || error) });
      });
    });
    view.onDidDispose(() => {
      listener.dispose();
      if (this.view === view) this.view = null;
    });
    void this.refresh();
  }

  post(message) { this.view?.webview.postMessage(message); }

  async refresh() {
    if (!this.view) return;
    try { this.post({ kind: 'state', state: await this.getState() }); }
    catch (error) { this.post({ kind: 'error', text: String(error?.message || error) }); }
  }

  html(webview) {
    const nonce = crypto.randomBytes(18).toString('base64');
    const media = name => webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, 'media', name));
    return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${media('workflow-designer.css')}"><title>Workflow Designer</title></head>
<body>
<nav id="view-tabs" class="view-tabs" aria-label="Agent Resources sections">
  <button id="view-tab-resources" type="button" data-view-section="resources">Resources</button>
  <button id="view-tab-workflow" type="button" aria-current="page" data-view-section="workflow">Workflow Designer</button>
</nav>
<div id="workflow-designer-panel">
<main id="workflow-designer">
  <header class="top">
    <div><div id="designer-eyebrow" class="eyebrow">AGENT RESOURCES · NATIVE WORKFLOWS</div><h1>Workflow designer</h1><p id="designer-intro">Build reusable agent, skill, tool and review workflows. Saved definitions stay inert until a coding agent explicitly uses them.</p></div>
    <button id="refresh" class="quiet" type="button" title="Refresh workflow resources">Refresh</button>
  </header>
  <p id="status" class="status" role="status" aria-live="polite">Loading workflow resources…</p>
  <section class="toolbar" aria-label="Workflow actions">
    <label class="workflow-picker">Workflow<select id="workflow-picker" aria-label="Select a workflow"></select></label>
    <div class="toolbar-actions" id="workflow-actions">
      <button id="new-workflow" type="button">New workflow</button>
      <select id="template-picker" aria-label="Choose a starter workflow"><option value="">Starter…</option><option value="implement-verify-review">Implement, verify and review</option><option value="parallel-audit">Parallel security and quality audit</option></select>
      <button id="apply-template" type="button">Use starter</button>
      <label class="button-label">Import JSON<input id="import-workflow" type="file" accept="application/json,.json" hidden></label>
      <button id="export-workflow" type="button">Export JSON</button>
      <button id="new-n8n-workflow" type="button">New n8n workflow</button>
      <button id="delete-workflow" class="danger" type="button" hidden>Delete</button>
      <button id="draft-workflow" type="button">Draft prompt in RabbitHole</button>
      <button id="run-relay-workflow" type="button">Run in local relay</button>
      <button id="publish-n8n-workflow" type="button">Publish to n8n</button>
      <button id="save-workflow" class="primary" type="button">Save globally</button>
    </div>
  </section>
  <section id="designer" hidden>
    <div class="workflow-fields">
      <label>Name<input id="workflow-name" maxlength="120" autocomplete="off"></label>
      <label>ID<input id="workflow-id" maxlength="100" autocomplete="off"></label>
      <label class="description-field">Description<input id="workflow-description" maxlength="1000" autocomplete="off"></label>
      <label class="inputs-field"><span id="inputs-label">Inputs JSON</span><textarea id="workflow-inputs" rows="3" spellcheck="false"></textarea></label>
    </div>
    <div class="view-switch" role="group" aria-label="Workflow editing view">
      <button id="view-table" type="button" aria-pressed="true">Table</button>
      <button id="view-graph" type="button" aria-pressed="false">Graph</button>
      <span id="view-note" class="muted">The table and graph edit the same workflow.</span>
    </div>
    <div class="designer-layout">
      <section id="table-panel" class="table-panel" aria-label="Workflow steps table">
        <div class="table-toolbar">
          <label>Step type<select id="new-node-kind"><option value="agent">Agent</option><option value="skill">Skill</option><option value="tool">Tool</option><option value="reviewer">Reviewer</option></select></label>
          <label>Target<input id="new-node-ref" list="workflow-targets" maxlength="120" autocomplete="off" placeholder="Choose or enter a target"></label>
          <datalist id="workflow-targets"></datalist>
          <button id="add-node" type="button">Add step</button><span id="step-count" class="muted" aria-live="polite"></span>
        </div>
        <div class="table-scroll"><table><thead><tr><th scope="col">Step</th><th scope="col">ID</th><th scope="col">Label</th><th scope="col">Type</th><th scope="col">Target or parameters</th><th scope="col">Runs after</th></tr></thead><tbody id="workflow-rows"></tbody></table></div>
      </section>
      <section id="graph-panel" class="graph-panel" aria-label="Workflow graph" hidden>
        <p class="graph-hint">Select a node to edit it. Connect steps in the inspector.</p>
        <div id="graph-scroll" class="graph-scroll" tabindex="0" aria-label="Scrollable workflow graph">
          <div id="graph-canvas" class="graph-canvas"><svg id="graph-edges" aria-hidden="true"></svg><div id="graph-nodes"></div></div>
        </div>
      </section>
      <aside class="inspector" aria-label="Selected step settings">
        <h2 id="inspector-title">Step settings</h2>
        <p id="inspector-empty" class="muted">Select a step in the table or graph to edit its settings.</p>
        <div id="inspector-fields" hidden>
          <label>Label<input id="node-label" maxlength="120"></label>
          <label>Type<select id="node-kind"><option value="agent">Agent</option><option value="skill">Skill</option><option value="tool">Tool</option><option value="reviewer">Reviewer</option></select></label>
          <label>Target<input id="node-ref" list="workflow-targets" maxlength="120" autocomplete="off"></label>
          <label><span id="args-label">Arguments JSON</span><textarea id="node-args" rows="6" spellcheck="false"></textarea></label>
          <label>Runs after<select id="node-dependencies" multiple size="5" aria-describedby="dependencies-help"></select></label>
          <p id="dependencies-help" class="muted">Choose prerequisite steps; use Ctrl-click or Command-click on macOS to select more than one. Leave empty to let the step run without prerequisites.</p>
          <label>On failure<select id="node-on-failure"><option value="stop">Stop workflow</option><option value="continue">Continue</option><option value="retry">Retry</option></select></label>
          <label>Timeout in milliseconds<input id="node-timeout" type="number" min="1" max="600000" step="1" placeholder="Use default"></label>
          <label>Condition<input id="node-condition" maxlength="1000" placeholder="Optional condition"></label>
          <div class="inspector-actions"><button id="duplicate-node" type="button">Duplicate</button><button id="remove-node" class="danger" type="button">Remove step</button></div>
        </div>
      </aside>
    </div>
    <p id="validation" class="validation" role="status" aria-live="polite"></p>
    <details id="validation-details" class="validation-details" hidden>
      <summary id="validation-details-summary"></summary>
      <ul id="validation-errors"></ul>
    </details>
  </section>
</main>
</div><script nonce="${nonce}" src="${media('workflow-designer.js')}"></script></body></html>`;
  }
}

module.exports = { WorkflowDesignerViewProvider };
