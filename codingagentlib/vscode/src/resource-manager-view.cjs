'use strict';

const crypto = require('node:crypto');

class ResourceManagerViewProvider {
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
      Promise.resolve(this.onMessage(message)).then(async result => {
        if (!['discoverResourceSource', 'fetchResourceCandidate'].includes(message?.command)) await this.refresh();
        this.post({ kind: 'actionComplete', command: message?.command, category: message?.category, id: message?.id, name: message?.name, source: message?.source, enabled: message?.enabled, url: message?.url, candidateId: message?.candidateId, search: message?.search, append: message?.append === true, result });
      }).catch(error => {
        this.post({ kind: 'error', command: message?.command, id: message?.id, text: String(error?.message || error) });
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
<link rel="stylesheet" href="${media('resource-manager.css')}"><title>Agent Resources</title></head>
<body>
<nav id="view-tabs" class="view-tabs" aria-label="Agent Resources sections">
  <button id="view-tab-resources" type="button" aria-current="page" data-view-section="resources">Resources</button>
  <button id="view-tab-workflow" type="button" data-view-section="workflow">Workflow Designer</button>
</nav>
<div id="resource-manager-panel">
<main id="resource-manager">
  <header class="top">
    <div><div class="eyebrow">RABBIT HOLE · RESOURCES</div><h1>Agent resources</h1><p>Manage local resources, fetch public references and discover MCP servers.</p></div>
    <div class="header-actions"><button id="load-resource-profile" type="button">Load resource profile…</button><button id="save-resource-profile" type="button">Save resource profile…</button><button id="open-global-file" class="quiet" type="button">Open global file</button><button id="refresh" class="icon-button" type="button" title="Refresh resources" aria-label="Refresh resources">↻</button></div>
  </header>
  <p id="status" class="status" role="status" aria-live="polite">Loading resources…</p>
  <section class="profile-builder" aria-labelledby="profile-builder-title">
    <div class="profile-builder-heading"><div><h2 id="profile-builder-title">Create an agent profile with AI</h2><p>Describe the agent’s intent, then chat to refine its workflow and preferred skills, agents, workflows and tools.</p></div><button id="open-profile-draft" type="button" hidden>Review profile draft</button></div>
    <div id="profile-chat" class="profile-chat" role="log" aria-live="polite" aria-label="Agent profile builder chat"><p class="profile-chat-empty">Your profile draft stays here until you open it in the Agent Profile editor and save it.</p></div>
    <form id="profile-chat-form" class="profile-chat-form">
      <label class="sr-only" for="profile-chat-input">Describe or refine the agent profile</label>
      <textarea id="profile-chat-input" rows="2" maxlength="4000" placeholder="Example: Help the team triage production incidents, find likely causes, and prepare a verified fix proposal."></textarea>
      <button id="profile-chat-send" class="primary" type="submit">Send to AI</button>
    </form>
    <p id="profile-chat-status" class="profile-chat-status" role="status" aria-live="polite">Uses the configured Research &amp; RAG model with no tools. The generated profile is not saved until you review it.</p>
  </section>
  <section class="ontology-editor" aria-labelledby="ontology-title">
    <div class="ontology-heading"><div><h2 id="ontology-title">Agent ontology and term mapping</h2><p>Map preferred terms and aliases to stable concepts. Switch between a mind map and a compact list.</p></div><div class="ontology-actions"><select id="ontology-mode" aria-label="Ontology view mode"><option value="mindmap">Mind map</option><option value="list">List</option></select><button id="ontology-add" type="button">Add concept</button><button id="ontology-save" class="primary" type="button">Save ontology</button></div></div>
    <div id="ontology-canvas" class="ontology-canvas" role="group" aria-label="Ontology concepts"></div>
    <form id="ontology-term-form" class="ontology-term-form" hidden><label>Concept ID<input id="ontology-id" maxlength="100" required></label><label>Preferred term<input id="ontology-preferred" maxlength="160" required></label><label>Parent concept<select id="ontology-parent"><option value="">Top level</option></select></label><label>Aliases, comma separated<input id="ontology-aliases" maxlength="2000"></label><label>Definition<textarea id="ontology-definition" maxlength="2000" rows="2"></textarea></label><div><button id="ontology-apply" type="submit" class="primary">Apply concept</button><button id="ontology-cancel" type="button">Cancel</button><button id="ontology-delete" type="button" class="quiet">Delete</button></div></form>
  </section>
  <nav id="tabs" class="tabs" role="tablist" aria-label="Resource categories">
    <button id="tab-all" type="button" role="tab" aria-controls="items" data-tab="all" aria-selected="true" tabindex="0">All</button>
    <button id="tab-skills" type="button" role="tab" aria-controls="items discovery" data-tab="skills" aria-selected="false" tabindex="-1">Skills</button>
    <button id="tab-agents" type="button" role="tab" aria-controls="items discovery" data-tab="agents" aria-selected="false" tabindex="-1">Agents</button>
    <button id="tab-workflows" type="button" role="tab" aria-controls="items discovery" data-tab="workflows" aria-selected="false" tabindex="-1">Workflows</button>
    <button id="tab-mcp" type="button" role="tab" aria-controls="mcp-connections discovery" data-tab="mcp" aria-selected="false" tabindex="-1">MCP servers</button>
    <button id="tab-sources" type="button" role="tab" aria-controls="source-items" data-tab="sources" aria-selected="false" tabindex="-1">Sources</button>
    <button id="tab-tools" type="button" role="tab" aria-controls="items" data-tab="tools" aria-selected="false" tabindex="-1">Tools</button>
  </nav>
  <section class="toolbar" aria-label="Resource actions">
    <input id="filter" type="search" placeholder="Filter this category" aria-label="Filter resources">
    <div class="toolbar-actions">
      <select id="source-picker" aria-label="Choose a public source" hidden></select>
      <button id="fetch-source" type="button" hidden>Find files</button>
      <button id="restore-sources" type="button" hidden>Restore default sources</button>
      <button id="discover-mcp" type="button" hidden>Discover MCP servers</button>
      <button id="connect-mcp" type="button" hidden>Connect MCP server</button>
      <button id="new-skill" type="button">New skill</button>
      <button id="new-agent" type="button" hidden>New agent</button>
      <button id="new-workflow" type="button" hidden>New workflow</button>
      <label id="import-skill-label" class="button-label">Import SKILL.md<input id="import-skill" type="file" accept=".md,text/markdown,text/plain" hidden></label>
      <button id="open-designer" type="button" hidden>Open visual designer</button>
    </div>
  </section>
  <p id="filter-count" class="muted" hidden></p>
  <p id="filter-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
  <section id="source-form-section" class="source-form-section" hidden aria-label="Add a source repository or file">
    <form id="source-form" class="source-form">
      <label>Category<select id="source-category"><option value="skills">Skills</option><option value="agents">Agents</option><option value="workflows">Workflows</option><option value="mcp">MCP servers</option></select></label>
      <label>Name<input id="source-title" maxlength="120" placeholder="Optional source name"></label>
      <label>HTTPS URL<input id="source-url" type="url" required placeholder="https://github.com/owner/repository"></label>
      <button type="submit">Add source</button>
    </form>
    <p class="muted">Skills, agents and workflows must come from GitHub repositories or direct resource files. Website pages are not imported as resources. MCP discovery can use public HTTPS APIs.</p>
  </section>
  <p id="scope-note" class="scope-note"></p>
  <section id="mcp-connections" class="discovery" role="tabpanel" tabindex="0" aria-labelledby="tab-mcp" hidden></section>
  <section id="discovery" class="discovery" role="tabpanel" tabindex="0" aria-labelledby="tab-all" aria-live="polite" hidden></section>
  <section id="source-items" class="source-items" role="tabpanel" tabindex="0" aria-labelledby="tab-sources" hidden></section>
  <section id="items" class="items" role="tabpanel" tabindex="0" aria-labelledby="tab-all" aria-live="polite"></section>
</main>
</div><script nonce="${nonce}" src="${media('resource-manager.js')}"></script></body></html>`;
  }
}

module.exports = { ResourceManagerViewProvider };
