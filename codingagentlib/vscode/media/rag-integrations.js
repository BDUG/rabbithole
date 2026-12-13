(function () {
  const vscode = acquireVsCodeApi();
  const providers = [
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
  ];
  const $ = id => document.getElementById(id);
  let state = null;
  let selected = '';
  let contentSignature = '';
  const remoteLists = new Map();
  let remoteBusy = false;
  let proposalRunning = false;
  let pendingProposal = null;
  let chunkPlans = Array.isArray(vscode.getState()?.chunkPlans) ? vscode.getState().chunkPlans : [];

  function status(text, error = false) {
    $('status').textContent = text;
    $('status').dataset.error = error ? 'true' : 'false';
  }

  function profileForm() {
    return {
      id: selected.startsWith('new:') ? connectionId($('profile-name').value, selected.slice(4)) : selected,
      name: $('profile-name').value.trim(),
      provider: selectedProfile().provider || (selected.startsWith('new:') ? selected.slice(4) : selected),
      endpoint: $('endpoint').value.trim(),
      collection: $('collection').value.trim(),
      namespace: $('namespace').value.trim(),
      apiKey: $('api-key').value,
      searchMode: $('search-mode').value,
      topK: Number($('top-k').value || 5),
      minScore: Number($('min-score').value || 0),
      embeddingEndpoint: $('embedding-endpoint').value.trim(),
      embeddingModel: $('embedding-model').value.trim(),
      embeddingApiKey: $('embedding-api-key').value,
      contentEndpoint: $('content-endpoint').value.trim(),
      contentApiKey: $('content-api-key').value,
      contentMode: $('content-mode').value,
    };
  }

  function connectionId(name, provider) {
    const base = (String(name || provider).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || provider);
    if (!state?.profiles?.[base] || selected === base) return base;
    let suffix = 2;
    while (state.profiles[`${base}-${suffix}`] && selected !== `${base}-${suffix}`) suffix++;
    return `${base}-${suffix}`.slice(0, 40);
  }

  function remoteKeyFor(value) {
    return [value.provider, value.endpoint, value.contentEndpoint || '', value.collection, value.namespace || '', value.contentMode || 'native'].join('\u0000');
  }

  function selectedProfile() { return state?.profiles?.[selected] || {}; }
  function selectedProvider() { return selectedProfile().provider || (selected.startsWith('new:') ? selected.slice(4) : selected); }

  function renderContentApiInfo() {
    const gatewayOnly = ['pgvector', 'lancedb', 'faiss'].includes(selectedProvider());
    const gatewayMode = $('content-mode').value === 'gateway';
    $('content-mode-hint').textContent = gatewayMode
      ? 'The content endpoint must be a gateway root exposing POST /records/list, /records/upsert and /records/delete with the provider, collection, namespace and JSON records contract. Set a separate content endpoint when retrieval uses a different API.'
      : 'Uses the provider’s native content API at the content endpoint. Some providers need an embedding endpoint and a collection with matching vector fields.';
    const capabilities = {
      pinecone: 'Pinecone record browsing uses the serverless vector ID listing API; it is unavailable on pod-based indexes.',
      milvus: 'Milvus direct writes expect a collection with numeric id, vector, title, text, content, source and JSON metadata fields; namespace is treated as a partition.',
      chroma: 'Chroma collection must be its collection ID; direct writes require embeddings whose dimensions match the collection.',
      qdrant: 'Qdrant direct writes require embeddings whose dimensions match the collection.',
      pgvector: 'PostgreSQL/pgvector has no standard HTTP CRUD API. Use a gateway backed by a parameterized database adapter.',
      lancedb: 'LanceDB writes use Arrow IPC through its REST API; use a gateway adapter for this JSON-based content manager.',
      faiss: 'FAISS is a library rather than a database HTTP service. Use a gateway backed by your own managed index service.',
      elasticsearch: 'Elasticsearch document APIs use the supplied collection/index and content field mapping.',
      opensearch: 'OpenSearch document APIs use the supplied collection/index and content field mapping.',
      weaviate: 'Weaviate direct writes use the collection as a class name; a configured server-side vectorizer may create vectors automatically. Namespace is used as the tenant.',
    };
    $('provider-capability').textContent = gatewayMode
      ? (gatewayOnly ? capabilities[selectedProvider()] + ' ' : '') + 'Gateway operations receive the configured provider, collection and namespace; the gateway may handle embedding and schema adaptation.'
      : (capabilities[selectedProvider()] || '') + (['pinecone', 'weaviate', 'milvus'].includes(selectedProvider()) ? '' : ' Namespace is not applied by this provider adapter.');
  }

  function currentRemoteKey() {
    const profile = selectedProfile();
    return profile.id || remoteKeyFor({ provider: profile.provider || selectedProvider(), endpoint: profile.endpoint || '', contentEndpoint: profile.contentEndpoint || profile.endpoint || '', collection: profile.collection || 'default', namespace: profile.namespace || '', contentMode: profile.contentMode });
  }

  function selectProvider(id) {
    selected = id;
    const profile = state?.profiles?.[id] || {};
    const providerId = profile.provider || (id.startsWith('new:') ? id.slice(4) : id);
    const provider = providers.find(item => item[0] === providerId);
    $('provider-title').textContent = provider ? provider[1] : 'Provider settings';
    $('profile-name').value = profile.name || '';
    $('endpoint').value = profile.endpoint || '';
    $('collection').value = profile.collection || 'default';
    $('namespace').value = profile.namespace || '';
    $('api-key').value = '';
    $('api-key').placeholder = profile.legacyApiKey ? 'Legacy key · moves to SecretStorage on activation' : profile.hasApiKey ? 'Saved securely · leave blank to keep' : 'Enter an API key if required';
    $('search-mode').value = profile.searchMode || 'hybrid';
    $('top-k').value = profile.topK ?? 5;
    $('min-score').value = profile.minScore ?? 0;
    $('embedding-endpoint').value = profile.embeddingEndpoint || '';
    $('embedding-model').value = profile.embeddingModel || '';
    $('embedding-api-key').value = '';
    $('embedding-api-key').placeholder = profile.hasEmbeddingApiKey ? 'Saved securely · leave blank to keep' : 'Optional · leave blank to use database key';
    $('content-endpoint').value = profile.contentEndpoint || '';
    $('content-api-key').value = '';
    $('content-api-key').placeholder = profile.hasContentApiKey ? 'Saved securely · leave blank to keep' : 'Optional · leave blank to use database key';
    const gatewayOnly = ['pgvector', 'lancedb', 'faiss'].includes(providerId);
    $('content-mode').querySelector('option[value="native"]').disabled = gatewayOnly;
    $('content-mode').value = gatewayOnly ? 'gateway' : profile.contentMode || 'native';
    $('profile-state').textContent = profile.endpoint ? (profile.legacyApiKey ? 'Legacy key' : profile.hasApiKey ? 'Saved · key stored' : 'Saved') : 'Not configured';
    $('forget-api-key').hidden = !profile.hasApiKey;
    $('forget-embedding-api-key').hidden = !profile.hasEmbeddingApiKey;
    $('forget-content-api-key').hidden = !profile.hasContentApiKey;
    $('activate-profile').disabled = !profile.endpoint && !profileForm().endpoint;
    renderContentApiInfo();
    for (const button of $('provider-list').querySelectorAll('[data-connection]')) {
      button.setAttribute('aria-pressed', String(button.dataset.connection === selected));
      button.classList.toggle('active', profile.id === state?.activeConnectionId);
    }
    renderRemoteInfo();
  }

  function renderProviderCards() {
    const list = $('provider-list');
    list.replaceChildren();
    for (const [providerId, name, kind] of providers) {
      const saved = Object.values(state.profiles || {}).filter(profile => profile.provider === providerId && profile.endpoint);
      if (!saved.length) appendProviderCard(list, `new:${providerId}`, providerId, name, kind, null);
      else {
        for (const profile of saved) appendProviderCard(list, profile.id, providerId, name, profile.name || profile.collection || kind, profile);
        appendProviderCard(list, `new:${providerId}`, providerId, name, '＋ Add connection', kind, null);
      }
    }
  }

  function appendProviderCard(list, connectionId, providerId, providerName, sublabel, profile) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'provider-card';
      button.dataset.connection = connectionId;
      button.setAttribute('aria-pressed', String(connectionId === selected));
      const icon = document.createElement('span');
      icon.className = 'provider-mark';
      icon.textContent = providerName.slice(0, 1).toUpperCase();
      const labels = document.createElement('span');
      labels.className = 'provider-labels';
      const title = document.createElement('strong');
      title.textContent = profile ? (profile.name || profile.collection || providerName) : providerName;
      const detail = document.createElement('small');
      detail.textContent = profile ? `${providerName} · ${profile.id === state.activeConnectionId ? 'Active' : 'Configured'}` : sublabel;
      labels.append(title, detail);
      const indicator = document.createElement('span');
      indicator.className = 'provider-indicator';
      indicator.textContent = profile?.id === state.activeConnectionId ? '●' : profile ? '○' : '＋';
      button.append(icon, labels, indicator);
      button.addEventListener('click', () => selectProvider(connectionId));
      list.append(button);
  }

  function renderContents(documents) {
    if (contentSignature && signature(documents) !== contentSignature) {
      pendingProposal = null;
      $('chunk-proposal').hidden = true;
    }
    const list = $('content-list');
    list.replaceChildren();
    $('content-count').textContent = documents.length + (documents.length === 1 ? ' source' : ' sources');
    for (const document of documents) {
      const card = document.createElement('article');
      card.className = 'source-card';
      const head = document.createElement('div');
      head.className = 'source-head';
      const name = document.createElement('strong');
      name.textContent = document.title;
      const size = document.createElement('small');
      size.textContent = document.content.length.toLocaleString() + ' chars · rev ' + document.revision;
      head.append(name, size);
      const title = document.createElement('input');
      title.className = 'source-title';
      title.setAttribute('aria-label', 'Source title');
      title.maxLength = 200;
      title.value = document.title;
      const body = document.createElement('textarea');
      body.className = 'source-content';
      body.setAttribute('aria-label', 'Source content');
      body.maxLength = 200000;
      body.value = document.content;
      const actions = document.createElement('div');
      actions.className = 'source-actions';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'secondary';
      save.textContent = 'Save source';
      save.addEventListener('click', () => {
        vscode.postMessage({ kind: 'saveContent', document: { id: document.id, revision: document.revision, title: title.value, content: body.value } });
        status('Saving source…');
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        vscode.postMessage({ kind: 'deleteContent', id: document.id });
        status('Waiting for removal confirmation…');
      });
      actions.append(save, remove);
      card.append(head, title, body, actions);
      list.append(card);
    }
    contentSignature = signature(documents);
    const revisions = new Map((documents || []).map(item => [item.id, item.revision]));
    chunkPlans = chunkPlans.filter(plan => revisions.get(plan.sourceId) === plan.revision);
    vscode.setState({ chunkPlans });
    if (!pendingProposal && $('chunk-proposal')) $('chunk-proposal').hidden = true;
  }

  function signature(documents) {
    return JSON.stringify((documents || []).map(item => [item.id, item.revision, item.updatedAt]));
  }

  function renderRemoteInfo() {
    if (!$('remote-panel')) return;
    const profile = selectedProfile();
    const form = profileForm();
    const matchesSaved = !!profile.endpoint && profile.endpoint === form.endpoint && (profile.collection || 'default') === (form.collection || 'default') && (profile.namespace || '') === form.namespace && (profile.embeddingEndpoint || '') === form.embeddingEndpoint && (profile.embeddingModel || '') === form.embeddingModel && (profile.contentEndpoint || profile.endpoint) === (form.contentEndpoint || form.endpoint) && (profile.contentMode || 'native') === form.contentMode && !form.apiKey && !form.embeddingApiKey && !form.contentApiKey;
    $('remote-target').textContent = !profile.endpoint
      ? 'Save a provider profile before browsing or writing remote records.'
      : `${selected} · ${profile.collection || 'default'} · ${profile.contentMode === 'gateway' ? 'HTTP gateway adapter' : 'provider REST API'}${matchesSaved ? '' : ' · save the changed profile before using these controls'}`;
    for (const id of ['refresh-remote', 'load-more-remote', 'new-remote-record']) $(id).disabled = remoteBusy || !matchesSaved;
    $('write-staged').disabled = remoteBusy || !state?.ingestTargets?.length || !state?.contents?.length;
    const data = remoteLists.get(currentRemoteKey());
    $('remote-count').textContent = data ? `${data.records.length} loaded` : 'Not loaded';
    $('load-more-remote').disabled = remoteBusy || !matchesSaved || !data?.cursor;
    renderRemoteRecords();
  }

  function renderIngestTargets() {
    const list = $('ingest-target-list');
    list.replaceChildren();
    const targets = new Set(state?.ingestTargets || []);
    const configured = Object.values(state?.profiles || {}).filter(profile => profile.endpoint);
    if (!configured.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'Save a provider profile above to make it an ingestion target.';
      list.append(empty);
      return;
    }
    for (const profile of configured) {
      const id = profile.id;
      const label = document.createElement('label');
      label.className = 'ingest-target';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = targets.has(id);
      checkbox.addEventListener('change', () => {
        const selectedTargets = [...list.querySelectorAll('input:checked')].map(input => input.value);
        vscode.postMessage({ kind: 'setIngestTargets', providers: selectedTargets });
      });
      checkbox.value = id;
      const text = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = (providers.find(item => item[0] === profile.provider)?.[1] || profile.provider) + ' · ' + (profile.name || profile.collection || 'default');
      const detail = document.createElement('small');
      try { detail.textContent = new URL(profile.contentEndpoint || profile.endpoint).origin + (profile.namespace ? ' · ' + profile.namespace : ''); }
      catch { detail.textContent = profile.endpoint; }
      text.append(title, detail);
      label.append(checkbox, text);
      list.append(label);
    }
  }

  function renderChunkProposal(proposals, relayWorker) {
    pendingProposal = Array.isArray(proposals) ? proposals : [];
    const list = $('chunk-proposal-list');
    list.replaceChildren();
    const titleById = new Map((state?.contents || []).map(item => [item.id, item.title]));
    for (const plan of pendingProposal) {
      const card = document.createElement('article');
      card.className = 'chunk-proposal-card';
      card.dataset.sourceId = plan.sourceId;
      const heading = document.createElement('strong');
      heading.textContent = titleById.get(plan.sourceId) || 'Unknown source';
      const detail = document.createElement('small');
      detail.textContent = plan.rationale;
      const controls = document.createElement('div');
      controls.className = 'chunk-proposal-controls';
      const strategyLabel = document.createElement('label');
      strategyLabel.textContent = 'Strategy';
      const strategy = document.createElement('select');
      strategy.dataset.planStrategy = 'true';
      for (const [value, label] of [['markdown', 'Headings'], ['code', 'Code declarations'], ['paragraph', 'Paragraphs'], ['fixed', 'Fixed size']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        strategy.append(option);
      }
      strategy.value = plan.strategy;
      strategyLabel.append(strategy);
      const sizeLabel = document.createElement('label');
      sizeLabel.textContent = 'Chunk size';
      const size = document.createElement('input');
      size.type = 'number';
      size.min = '256';
      size.max = '8000';
      size.value = String(plan.chunkSize);
      size.dataset.planSize = 'true';
      sizeLabel.append(size);
      const overlapLabel = document.createElement('label');
      overlapLabel.textContent = 'Overlap';
      const overlap = document.createElement('input');
      overlap.type = 'number';
      overlap.min = '0';
      overlap.max = String(Math.floor(plan.chunkSize / 2));
      overlap.value = String(plan.overlap);
      overlap.dataset.planOverlap = 'true';
      size.addEventListener('input', () => { overlap.max = String(Math.floor(Math.max(256, Math.min(8000, Number(size.value) || 1500)) / 2)); });
      overlapLabel.append(overlap);
      controls.append(strategyLabel, sizeLabel, overlapLabel);
      card.append(heading, controls, detail);
      list.append(card);
    }
    $('proposal-mode').textContent = relayWorker ? 'Relay workers · read-only' : 'Coding Agent model · no tools';
    $('chunk-proposal').hidden = !pendingProposal.length;
  }

  function renderChunkPreview(preview) {
    const entries = Array.isArray(preview) ? preview : [];
    $('chunk-preview').hidden = !entries.length;
    $('chunk-preview').textContent = entries.map(item => `${item.title} · ${item.strategy} · chunk ${item.index + 1}/${item.count}\n${item.text}`).join('\n\n──────────\n\n');
    status(entries.length ? `Previewing up to ${entries.length} chunks from saved sources.` : 'No content to adapt.');
  }

  function chunkingOptions() {
    return {
      chunkSize: Number($('chunk-size').value) || 1500,
      overlap: Number($('chunk-overlap').value) || 0,
      plans: chunkPlans,
    };
  }

  function sourcesAreSaved() {
    const docs = currentContents();
    return !docs.some((item, index) => item.title !== state.contents[index].title || item.content !== state.contents[index].content);
  }

  function renderRemoteRecords() {
    const list = $('remote-list');
    if (!list) return;
    list.replaceChildren();
    const data = remoteLists.get(currentRemoteKey());
    if (!data) return;
    const filter = $('remote-filter').value.trim().toLocaleLowerCase();
    const records = data.records.filter(record => !filter || `${record.id} ${record.title} ${record.source} ${record.text}`.toLocaleLowerCase().includes(filter));
    for (const record of records) {
      const card = document.createElement('article');
      card.className = 'remote-record';
      const heading = document.createElement('div');
      heading.className = 'source-head';
      const recordTitle = document.createElement('strong');
      recordTitle.textContent = record.title || 'Untitled record';
      const recordId = document.createElement('small');
      recordId.textContent = record.id || 'New record · ID assigned on save';
      heading.append(recordTitle, recordId);
      const title = document.createElement('input');
      title.className = 'source-title';
      title.maxLength = 200;
      title.setAttribute('aria-label', 'Remote record title');
      title.value = record.title || '';
      const source = document.createElement('input');
      source.className = 'source-title';
      source.maxLength = 2000;
      source.setAttribute('aria-label', 'Remote record source');
      source.placeholder = 'Source URL or identifier (optional)';
      source.value = record.source || '';
      const content = document.createElement('textarea');
      content.className = 'source-content';
      content.maxLength = 200000;
      content.setAttribute('aria-label', 'Remote record text');
      content.value = record.text || '';
      const actions = document.createElement('div');
      actions.className = 'source-actions';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'secondary';
      save.textContent = 'Save remote record';
      const rememberDraft = () => {
        record.title = title.value;
        record.source = source.value;
        record.text = content.value;
        recordTitle.textContent = record.title || 'Untitled record';
      };
      title.addEventListener('input', rememberDraft);
      source.addEventListener('input', rememberDraft);
      content.addEventListener('input', rememberDraft);
      save.addEventListener('click', () => {
        rememberDraft();
        remoteBusy = true;
        renderRemoteInfo();
        vscode.postMessage({ kind: 'upsertRemoteRecord', provider: selected, limit: Number($('remote-page-size').value) || 50, record: { id: record.id, title: record.title, source: record.source, text: record.text, metadata: record.metadata || {} } });
        status('Saving record to ' + selected + '…');
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary';
      remove.textContent = record.id ? 'Delete from provider' : 'Discard new record';
      remove.addEventListener('click', () => {
        if (!record.id) {
          const current = remoteLists.get(currentRemoteKey());
          current.records = current.records.filter(item => item !== record);
          renderRemoteRecords();
          return;
        }
        remoteBusy = true;
        renderRemoteInfo();
        vscode.postMessage({ kind: 'deleteRemoteRecord', provider: selected, limit: Number($('remote-page-size').value) || 50, id: record.id, title: record.title });
        status('Waiting for provider deletion confirmation…');
      });
      actions.append(save, remove);
      card.append(heading, title, source, content, actions);
      list.append(card);
    }
    if (data.records.length && !records.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No loaded records match this filter.';
      list.append(empty);
    } else if (!data.records.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No records were returned. Add a record or index selected sources.';
      list.append(empty);
    }
  }

  function render(next) {
    state = next;
    if (!state) return;
    if (!selected || !state.profiles?.[selected] && !selected.startsWith('new:')) selected = state.activeConnectionId || `new:${state.activeProvider || 'qdrant'}`;
    renderProviderCards();
    renderIngestTargets();
    const enabled = state.researchEnabled && state.ragEnabled;
    $('tool-toggle').setAttribute('aria-checked', String(enabled));
    $('tool-toggle').classList.toggle('on', enabled);
    $('tool-state').textContent = enabled ? 'RAG tool on' : 'RAG tool off';
    $('tool-state').classList.toggle('on', enabled);
    const activeName = state.activeConnectionName || providers.find(item => item[0] === state.activeProvider)?.[1] || 'No provider';
    $('summary-copy').textContent = state.ragEnabled
      ? `${activeName} is selected for agent retrieval${state.researchEnabled ? '.' : ', but Research tools are disabled.'}`
      : 'RAG search is disabled. Turn it on when the active provider is ready.';
    selectProvider(selected);
    renderRemoteInfo();
    const incomingSignature = signature(state.contents || []);
    if (incomingSignature !== contentSignature) renderContents(state.contents || []);
  }

  function currentContents() {
    return [...$('content-list').querySelectorAll('.source-card')].map((card, index) => {
      const saved = state.contents[index];
      return { ...saved, title: card.querySelector('.source-title').value, content: card.querySelector('.source-content').value };
    });
  }

  $('profile-form').addEventListener('submit', event => {
    event.preventDefault();
    const profile = profileForm(); selected = profile.id;
    vscode.postMessage({ kind: 'saveProfile', profile });
    status('Saving provider profile…');
  });
  $('activate-profile').addEventListener('click', () => {
    const profile = profileForm(); selected = profile.id;
    vscode.postMessage({ kind: 'activateProfile', profile });
    status('Saving profile and activating RAG search…');
  });
  $('tool-toggle').addEventListener('click', () => {
    const next = $('tool-toggle').getAttribute('aria-checked') !== 'true';
    vscode.postMessage({ kind: 'setToolEnabled', enabled: next });
    status(next ? 'Enabling RAG search…' : 'Disabling RAG search…');
  });
  $('forget-api-key').addEventListener('click', () => {
    vscode.postMessage({ kind: 'forgetApiKey', provider: selected });
    status('Waiting for confirmation…');
  });
  $('forget-embedding-api-key').addEventListener('click', () => {
    vscode.postMessage({ kind: 'forgetEmbeddingApiKey', provider: selected });
    status('Waiting for confirmation…');
  });
  $('forget-content-api-key').addEventListener('click', () => {
    vscode.postMessage({ kind: 'forgetContentApiKey', provider: selected });
    status('Waiting for confirmation…');
  });
  $('refresh').addEventListener('click', () => vscode.postMessage({ kind: 'refresh' }));
  $('endpoint').addEventListener('input', () => { $('activate-profile').disabled = !profileForm().endpoint; renderRemoteInfo(); });
  $('collection').addEventListener('input', renderRemoteInfo);
  $('namespace').addEventListener('input', renderRemoteInfo);
  $('embedding-endpoint').addEventListener('input', renderRemoteInfo);
  $('embedding-model').addEventListener('input', renderRemoteInfo);
  $('content-endpoint').addEventListener('input', renderRemoteInfo);
  $('api-key').addEventListener('input', renderRemoteInfo);
  $('embedding-api-key').addEventListener('input', renderRemoteInfo);
  $('content-api-key').addEventListener('input', renderRemoteInfo);
  $('content-mode').addEventListener('change', () => { renderContentApiInfo(); renderRemoteInfo(); });
  $('remote-filter').addEventListener('input', renderRemoteRecords);
  $('refresh-remote').addEventListener('click', () => {
    remoteBusy = true;
    renderRemoteInfo();
    vscode.postMessage({ kind: 'listRemoteContent', provider: selected, limit: Number($('remote-page-size').value) || 50 });
    status('Loading provider records…');
  });
  $('load-more-remote').addEventListener('click', () => {
    const data = remoteLists.get(currentRemoteKey());
    if (!data?.cursor) return;
    remoteBusy = true;
    renderRemoteInfo();
    vscode.postMessage({ kind: 'listRemoteContent', provider: selected, cursor: data.cursor, limit: Number($('remote-page-size').value) || 50 });
    status('Loading more provider records…');
  });
  $('new-remote-record').addEventListener('click', () => {
    const key = currentRemoteKey();
    const data = remoteLists.get(key) || { records: [], cursor: '' };
    data.records.unshift({ id: '', title: '', source: '', text: '', metadata: {} });
    remoteLists.set(key, data);
    renderRemoteInfo();
    status('Enter the record content, then choose Save remote record.');
  });
  $('write-staged').addEventListener('click', () => {
    if (!sourcesAreSaved()) return status('Save edited sources before indexing them.', true);
    const destinations = state?.ingestTargets || [];
    if (!destinations.length) return status('Select at least one configured RAG database above.', true);
    remoteBusy = true;
    renderRemoteInfo();
    vscode.postMessage({ kind: 'writeStagedContents', providers: destinations, limit: Number($('remote-page-size').value) || 50, options: chunkingOptions() });
    status('Waiting for confirmation to index chunks…');
  });
  $('add-sources').addEventListener('click', () => {
    vscode.postMessage({ kind: 'chooseSources' });
    status('Choose text files or folders in the VS Code file picker…');
  });
  $('propose-chunks').addEventListener('click', () => {
    if (!sourcesAreSaved()) return status('Save edited sources before asking the Coding Agent to analyze them.', true);
    proposalRunning = true;
    $('propose-chunks').disabled = true;
    $('cancel-proposal').hidden = false;
    $('chunk-proposal').hidden = true;
    vscode.postMessage({ kind: 'proposeChunking', relayWorker: $('relay-workers').checked, options: { chunkSize: Number($('chunk-size').value) || 1500, overlap: Number($('chunk-overlap').value) || 0 } });
    status('Preparing bounded source excerpts for the Coding Agent…');
  });
  $('cancel-proposal').addEventListener('click', () => {
    vscode.postMessage({ kind: 'cancelChunkingProposal' });
    status('Stopping chunking analysis…');
  });
  $('use-chunk-proposal').addEventListener('click', () => {
    if (!pendingProposal?.length) return;
    chunkPlans = [...$('chunk-proposal-list').querySelectorAll('.chunk-proposal-card')].map(card => {
      const proposal = pendingProposal.find(item => item.sourceId === card.dataset.sourceId);
      const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(card.querySelector('[data-plan-size]').value) || proposal.chunkSize)));
      return {
        ...proposal,
        strategy: card.querySelector('[data-plan-strategy]').value,
        chunkSize,
        overlap: Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(card.querySelector('[data-plan-overlap]').value) || 0))),
      };
    });
    vscode.setState({ chunkPlans });
    pendingProposal = null;
    $('chunk-proposal').hidden = true;
    vscode.postMessage({ kind: 'previewChunks', options: chunkingOptions() });
    status('Accepted the proposal for preview. Review the chunks before indexing.');
  });
  $('dismiss-chunk-proposal').addEventListener('click', () => {
    pendingProposal = null;
    $('chunk-proposal').hidden = true;
    status('Dismissed the chunking proposal.');
  });
  $('preview-chunks').addEventListener('click', () => {
    if (!sourcesAreSaved()) return status('Save edited sources before previewing their chunks.', true);
    vscode.postMessage({ kind: 'previewChunks', options: chunkingOptions() });
    status('Preparing chunk preview…');
  });
  $('export-content').addEventListener('click', () => {
    const docs = currentContents();
    const dirty = docs.some((item, index) => item.title !== state.contents[index].title || item.content !== state.contents[index].content);
    if (dirty) return status('Save edited sources before exporting the ingest bundle.', true);
    const chunkSize = Number($('chunk-size').value) || 1500;
    const overlap = Number($('chunk-overlap').value) || 0;
    vscode.postMessage({ kind: 'exportContents', options: { chunkSize, overlap, provider: selected, collection: $('collection').value.trim(), plans: chunkPlans } });
    status('Preparing adapted content bundle…');
  });

  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.kind === 'state') render(message.state);
    if (message?.kind === 'error') {
      remoteBusy = false;
      proposalRunning = false;
      $('propose-chunks').disabled = false;
      $('cancel-proposal').hidden = true;
      renderRemoteInfo();
      status(message.text || 'The operation failed.', true);
    }
    if (message?.kind === 'notice') { remoteBusy = false; renderRemoteInfo(); status(message.text || 'Done.'); }
    if (message?.kind === 'contentProgress') status(message.text || 'Writing provider records…');
    if (message?.kind === 'remoteCancelled') { remoteBusy = false; renderRemoteInfo(); status('Provider write cancelled.'); }
    if (message?.kind === 'proposalProgress') status(message.text || 'Analyzing source excerpts…');
    if (message?.kind === 'proposalCancelled') {
      proposalRunning = false;
      $('propose-chunks').disabled = false;
      $('cancel-proposal').hidden = true;
      status('Chunking analysis cancelled.');
    }
    if (message?.kind === 'chunkProposal') {
      proposalRunning = false;
      $('propose-chunks').disabled = false;
      $('cancel-proposal').hidden = true;
      renderChunkProposal(message.proposals, message.relayWorker === true);
      status('Review the Coding Agent proposal, then use it or dismiss it.');
    }
    if (message?.kind === 'chunkPreview') renderChunkPreview(message.preview);
    if (message?.kind === 'remoteRecords') {
      const key = message.connectionId || remoteKeyFor(message);
      const previous = message.append ? remoteLists.get(key)?.records || [] : [];
      const combined = new Map(previous.map(record => [record.id, record]));
      for (const record of message.records || []) combined.set(record.id, record);
      remoteLists.set(key, { records: [...combined.values()], cursor: message.nextCursor || '' });
      remoteBusy = false;
      renderRemoteInfo();
      status('Loaded ' + (message.records || []).length + ' provider record(s).');
    }
  });
  vscode.postMessage({ kind: 'refresh' });
})();
