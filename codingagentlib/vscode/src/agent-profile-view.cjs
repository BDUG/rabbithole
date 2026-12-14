'use strict';

const crypto = require('node:crypto');

class AgentProfileViewProvider {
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
      Promise.resolve(this.onMessage(message)).then(result => {
        this.post({ kind: 'actionComplete', command: message?.command, result });
        if (['captureConfiguration', 'applyConfiguration', 'acceptGeneratedProfileDraft', 'importAgentPackage', 'exportAgentPackage'].includes(message?.command)) return;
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
<link rel="stylesheet" href="${media('agent-profile.css')}"><title>Agent Profile</title></head>
<body><main>
  <header class="top">
    <div><div class="eyebrow">RABBIT HOLE · HARNESS PROFILE</div><h1>Agent profile</h1><p>Define shared terms, working stages and constraints for RabbitHole and Agent Multiplexer.</p></div>
  </header>
  <section class="toolbar" aria-label="Profile actions">
    <p id="status" class="status" role="status" aria-live="polite">Loading profile…</p>
    <div class="toolbar-actions">
      <button id="new-profile" type="button">New profile</button>
      <button id="load-profile" type="button">Load profile…</button>
      <button id="import-package" type="button">Import package…</button>
      <button id="save-profile" class="primary" type="button">Save profile</button>
      <button id="save-profile-as" type="button">Save as…</button>
      <button id="export-package" type="button">Export package…</button>
      <button id="activate-profile" type="button">Activate profile</button>
      <button id="refresh" class="quiet" type="button" title="Reload the active profile">Refresh</button>
    </div>
  </section>
  <section class="profile-fields" aria-label="Profile identity">
    <label>Profile name<input id="profile-name" maxlength="120" autocomplete="off"></label>
    <label>Profile ID<input id="profile-id" maxlength="80" autocomplete="off"></label>
    <label class="wide">Description<textarea id="profile-description" rows="2" maxlength="2000"></textarea></label>
  </section>
  <section class="editor-section run-defaults-section">
    <div class="section-heading"><div><h2>New run defaults</h2><p>Preselect these permissions for new Build runs. The normal run confirmation, command allowlist and approval checks still apply; Plan mode stays read-only.</p></div></div>
    <div class="run-defaults-controls"><label><input id="run-default-edits" type="checkbox"> Allow file edits</label><label><input id="run-default-commands" type="checkbox"> Allow command execution</label></div>
  </section>
  <section class="editor-section resource-selection-section">
    <div class="section-heading"><div><h2>Preferred resources</h2><p>Choose available resources this profile should prefer when relevant. A reference does not enable a resource or grant a capability.</p></div></div>
    <div id="profile-resources" class="resource-groups"></div>
  </section>
  <section class="editor-section worktree-storage-section">
    <div class="section-heading"><div><h2>Task worktree storage</h2><p>Choose where task worktree files and agent session state are synchronized.</p></div></div>
    <label>Backend<select id="worktree-backend">
      <option value="inherit">Follow workspace shared database setting</option>
      <option value="local">Keep task data local</option>
      <option value="database">Use the configured shared database</option>
    </select></label>
    <p class="muted">Database mode requires Shared Database to be configured and enabled in workspace settings. This profile stores no database URL or credential. Git worktree folders and Git metadata remain local.</p>
  </section>
  <section class="editor-section">
    <div class="section-heading"><div><h2>Ontology</h2><p>Map local vocabulary to stable concepts.</p></div><button id="add-term" type="button">Add term</button></div>
    <div id="terms" class="cards"></div>
  </section>
  <section class="editor-section">
    <div class="section-heading"><div><h2>Semantic workflow</h2><p>Describe stages, expected evidence and allowed transitions. These definitions guide planning; they do not execute steps.</p></div><button id="add-stage" type="button">Add stage</button></div>
    <label>Workflow name<input id="workflow-name" maxlength="120"></label>
    <label>Workflow purpose<textarea id="workflow-description" rows="2" maxlength="2000"></textarea></label>
    <div id="stages" class="cards"></div>
    <div class="section-heading subheading"><div><h3>Transitions</h3><p id="transition-help" aria-live="polite">Describe when the agent may move between stages.</p></div><button id="add-transition" type="button" aria-describedby="transition-help">Add transition</button></div>
    <div id="transitions" class="cards"></div>
  </section>
  <section class="editor-section">
    <div class="section-heading"><div><h2>Constraints</h2><p>Write “must” rules and “should” preferences for the harness.</p></div><button id="add-constraint" type="button">Add constraint</button></div>
    <div id="constraints" class="cards"></div>
  </section>
  <section class="editor-section config-section">
    <div class="section-heading"><div><h2>Included configuration</h2><p>Optionally bundle non-secret RabbitHole settings. Run defaults above are separate from settings snapshots; command allowlists and approval controls are excluded.</p></div></div>
    <p id="config-summary" class="muted">This profile does not include a settings snapshot.</p>
    <div class="config-actions">
      <button id="capture-config" type="button">Include current settings</button>
      <button id="apply-config" type="button" hidden>Apply included settings…</button>
      <button id="remove-config" class="quiet" type="button" hidden>Remove snapshot</button>
    </div>
  </section>
  <p class="footnote">Imported profiles are data. Loading adds profile text to model context; it does not run workflows or grant host permissions.</p>
</main><script nonce="${nonce}" src="${media('agent-profile.js')}"></script></body></html>`;
  }
}

module.exports = { AgentProfileViewProvider };
