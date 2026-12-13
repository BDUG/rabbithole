'use strict';

const crypto = require('node:crypto');

const PROVIDERS = Object.freeze([
  ['qdrant', 'Qdrant', 'Vector database'],
  ['pinecone', 'Pinecone', 'Managed vector database'],
  ['weaviate', 'Weaviate', 'Vector database'],
  ['chroma', 'Chroma', 'Embedding database'],
  ['milvus', 'Milvus', 'Vector database'],
  ['pgvector', 'pgvector', 'PostgreSQL extension'],
  ['elasticsearch', 'Elasticsearch', 'Search and vector engine'],
  ['opensearch', 'OpenSearch', 'Search and vector engine'],
  ['lancedb', 'LanceDB', 'Embedded vector database'],
  ['faiss', 'FAISS', 'Similarity search library'],
]);

class RagIntegrationsViewProvider {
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
      Promise.resolve(this.onMessage(message)).then(() => this.refresh()).catch(error => {
        this.post({ kind: 'error', text: String(error?.message || error) });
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
    if (this.view) this.post({ kind: 'state', state: await this.getState() });
  }

  html(webview) {
    const nonce = crypto.randomBytes(18).toString('base64');
    const media = name => webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, 'media', name));
    const csp = webview.cspSource;
    return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${media('rag-integrations.css')}"><title>RAG Integrations</title></head>
<body><main>
  <header class="top">
    <div><div class="eyebrow">RABBIT HOLE · KNOWLEDGE</div><h1>RAG integrations</h1><p>Connect a knowledge system and control when the agent can search it.</p></div>
    <div class="header-state"><span id="tool-state" class="state-pill">Checking tool</span><button id="refresh" class="icon-button" type="button" title="Refresh integrations" aria-label="Refresh integrations">↻</button></div>
  </header>
  <section class="summary panel"><div class="summary-icon" aria-hidden="true">⌕</div><div><div class="summary-title">Knowledge retrieval</div><div id="summary-copy" class="muted">Choose a provider to configure its connection.</div></div><button id="tool-toggle" class="toggle" type="button" role="switch" aria-checked="false" aria-label="Enable RAG search"><span></span></button></section>
  <nav id="provider-list" class="provider-list" aria-label="RAG systems"></nav>
  <section class="panel config-panel">
    <div class="section-heading"><div><div class="eyebrow">CONNECTION</div><h2 id="provider-title">Provider settings</h2></div><span id="profile-state" class="muted"></span></div>
    <form id="profile-form">
      <label class="field"><span>Connection name</span><input id="profile-name" name="name" maxlength="120" placeholder="Team knowledge base" autocomplete="off"></label>
      <label class="field"><span>Endpoint</span><input id="endpoint" name="endpoint" type="url" placeholder="https://… or a local service URL" autocomplete="url"></label>
      <div class="field-row"><label class="field"><span>Collection or index</span><input id="collection" name="collection" maxlength="200" placeholder="default"></label><label class="field"><span>Namespace or partition</span><input id="namespace" name="namespace" maxlength="200" placeholder="Optional"></label></div>
      <label class="field"><span>Retrieval API key <small>stored in VS Code SecretStorage</small></span><input id="api-key" name="apiKey" type="password" autocomplete="new-password" placeholder="Leave blank to keep the saved key"></label>
      <button id="forget-api-key" class="text-button" type="button" hidden>Forget saved key</button>
      <div class="field-row"><label class="field"><span>Retrieval mode</span><select id="search-mode" name="searchMode"><option value="hybrid">Hybrid</option><option value="dense">Dense</option><option value="sparse">Sparse</option><option value="rerank">Rerank</option></select></label><label class="field"><span>Results per query</span><input id="top-k" name="topK" type="number" min="1" max="50"></label></div>
      <div class="field-row"><label class="field"><span>Minimum score</span><input id="min-score" name="minScore" type="number" min="0" max="1" step="0.01"></label><label class="field"><span>Embedding model</span><input id="embedding-model" name="embeddingModel" maxlength="200" placeholder="Optional"></label></div>
      <label class="field"><span>Embedding endpoint <small>OpenAI-compatible</small></span><input id="embedding-endpoint" name="embeddingEndpoint" type="url" placeholder="Optional /v1/embeddings endpoint"></label>
      <label class="field"><span>Content embedding API key <small>used for content writes; blank uses the retrieval key</small></span><input id="embedding-api-key" name="embeddingApiKey" type="password" autocomplete="new-password" placeholder="Optional · leave blank to keep"></label>
      <button id="forget-embedding-api-key" class="text-button" type="button" hidden>Forget embedding key</button>
      <label class="field"><span>Content management endpoint <small>optional; defaults to the provider endpoint</small></span><input id="content-endpoint" name="contentEndpoint" type="url" placeholder="Leave blank to use the provider endpoint"></label>
      <label class="field"><span>Content management API key <small>separate from the agent retrieval key; blank reuses it</small></span><input id="content-api-key" name="contentApiKey" type="password" autocomplete="new-password" placeholder="Optional · leave blank to keep"></label>
      <button id="forget-content-api-key" class="text-button" type="button" hidden>Forget content management key</button>
      <label class="field"><span>Content management API</span><select id="content-mode"><option value="native">Provider REST API</option><option value="gateway">HTTP gateway adapter</option></select></label>
      <p id="content-mode-hint" class="hint">Provider REST calls use the configured endpoint and saved credentials.</p>
      <p id="provider-capability" class="hint"></p>
      <p class="hint">Save multiple named connections for each provider. Activate one connection for generic RAG search; saved connections are also available individually as read-only Agent Resources.</p>
      <div class="form-actions"><button class="secondary" type="submit">Save profile</button><button id="activate-profile" class="primary" type="button">Activate provider</button></div>
    </form>
  </section>
  <section class="panel remote-panel">
    <div class="section-heading"><div><div class="eyebrow">CONNECTED DATABASE</div><h2>Manage provider records</h2></div><span id="remote-count" class="muted">Not loaded</span></div>
    <p id="remote-target" class="muted">Save a provider profile to browse its records.</p>
    <div class="remote-actions"><button id="refresh-remote" class="secondary" type="button">Load provider records</button><button id="load-more-remote" class="secondary" type="button" disabled>Load more</button><button id="new-remote-record" class="secondary" type="button">New record</button><button id="write-staged" class="primary" type="button">Index selected sources</button></div>
    <label class="field remote-page-size"><span>Records per page</span><select id="remote-page-size"><option value="10">10</option><option value="25">25</option><option value="50" selected>50</option><option value="100">100</option></select></label>
    <label class="field remote-filter"><span>Filter loaded records</span><input id="remote-filter" type="search" placeholder="Title, content or ID"></label>
    <div id="remote-list" class="remote-list"></div>
  </section>
  <section class="panel content-panel">
    <div class="section-heading"><div><div class="eyebrow">CONTENT PREPARATION</div><h2>Manage source content</h2></div><span id="content-count" class="muted">0 sources</span></div>
    <p class="muted">Stage plain-text files or folders, ask the Coding Agent to propose a split, review the proposal and index deterministic chunks to one or more saved databases. Source copies stay in private VS Code storage. Remote writes require confirmation; obsolete chunk IDs remain for manual removal.</p>
    <div class="ingest-targets"><strong>Index into</strong><p class="hint">Select any configured database profiles. This does not change the active provider used by rag_search.</p><div id="ingest-target-list" class="ingest-target-list"></div></div>
    <div class="content-actions"><button id="add-sources" class="secondary" type="button">Add files or folders</button><button id="export-content" class="secondary" type="button">Export ingest bundle</button></div>
    <div class="chunk-settings"><label class="field"><span>Fallback chunk size (characters)</span><input id="chunk-size" type="number" min="256" max="8000" value="1500"></label><label class="field"><span>Fallback overlap (characters)</span><input id="chunk-overlap" type="number" min="0" max="4000" value="200"></label><button id="propose-chunks" class="primary" type="button">Ask Coding Agent to propose</button><button id="cancel-proposal" class="secondary" type="button" hidden>Cancel analysis</button><button id="preview-chunks" class="secondary" type="button">Preview chunks</button></div>
    <label class="relay-worker-option"><input id="relay-workers" type="checkbox"><span><strong>Run read-only workers on the local Suite relay</strong><small>Creates saved relay Coding Agent sessions with no tools. Selected excerpts are retained in relay session history.</small></span></label>
    <section id="chunk-proposal" class="chunk-proposal" hidden><div class="section-heading"><div><div class="eyebrow">AGENT PROPOSAL</div><h3>Review chunking strategy</h3></div><span id="proposal-mode" class="muted"></span></div><div id="chunk-proposal-list"></div><div class="content-actions"><button id="use-chunk-proposal" class="primary" type="button">Use this proposal</button><button id="dismiss-chunk-proposal" class="secondary" type="button">Dismiss</button></div></section>
    <div id="content-list" class="content-list"></div>
    <pre id="chunk-preview" class="chunk-preview" hidden></pre>
  </section>
  <p id="status" class="status" role="status" aria-live="polite">Choose one of the ten supported RAG systems.</p>
</main><script nonce="${nonce}" src="${media('rag-integrations.js')}"></script></body></html>`;
  }
}

module.exports = { RagIntegrationsViewProvider, PROVIDERS };
