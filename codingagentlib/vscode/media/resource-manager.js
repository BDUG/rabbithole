(() => {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const tabs = ['all', 'skills', 'agents', 'workflows', 'mcp', 'sources', 'tools'];
  const tabLabels = { all: 'All', skills: 'Skills', agents: 'Agents', workflows: 'Workflows', mcp: 'MCP servers', sources: 'Sources', tools: 'Tools' };
  let activeTab = 'all';
  let catalog = { skills: [], agents: [], workflows: [], tools: [] };
  let ontology = { format: 'codingagentlib/agent-ontology-v1', version: 1, terms: [] };
  let editingOntologyTerm = -1;
  let sources = [];
  let mcpConnections = [];
  let mcpToolsByConnection = new Map();
  const pendingMcpActions = new Map();
  let selectedSourceId = '';
  let discoveryCandidates = [];
  let discoveryCategory = '';
  let discoveryCursor = '';
  let discoverySearch = '';
  let discoveryBusy = false;
  let discoveryHasResults = false;
  let pendingDiscoveryFocus = null;
  let fetchedDetails = new Map();
  let registryMetadataOpen = new Set();
  let fetchedPreview = null;
  let globalFile = '';
  let workspaceRequired = false;
  let profileIntent = '';
  let profileHistory = [];
  let profileDraft = null;
  let profileBusy = false;
  let filter = '';
  let filterAnnouncementTimer = 0;
  let editingKey = '';
  let editingDraft = null;
  let pendingResourceSave = '';
  let pendingResourceDelete = '';

  function post(command, fields = {}) { vscode.postMessage({ command, ...fields }); }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, onClick, className = '') {
    const node = element('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }
  function setStatus(text, error = false) {
    const target = $('status');
    target.textContent = text;
    target.classList.toggle('is-error', error);
  }
  function showFilterSummary(shown, total, noun = 'resource') {
    if (!filter.trim()) return;
    const summary = `${shown} of ${total} ${noun}${total === 1 ? '' : 's'} match “${filter.trim()}”.`;
    $('filter-count').textContent = summary;
    $('filter-count').hidden = false;
    filterAnnouncementTimer = setTimeout(() => {
      filterAnnouncementTimer = 0;
      $('filter-status').textContent = summary;
    }, 500);
  }
  function setProfileChatStatus(text, error = false) {
    const target = $('profile-chat-status');
    target.textContent = text;
    target.classList.toggle('is-error', error);
  }
  function startMcpAction(server, command, status, control, label, extra = {}) {
    if (pendingMcpActions.has(server.id)) return;
    pendingMcpActions.set(server.id, command);
    for (const button of control.closest('.candidate-card').querySelectorAll('button')) button.disabled = true;
    control.textContent = label;
    control.setAttribute('aria-busy', 'true');
    setStatus(status);
    post(command, { id: server.id, ...extra });
  }
  function renderProfileChat() {
    const panel = $('profile-chat');
    const previousScrollTop = panel.scrollTop;
    const followLatest = panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 24;
    panel.replaceChildren();
    if (!profileHistory.length) panel.append(element('p', 'profile-chat-empty', 'Your profile draft stays here until you open it in the Agent Profile editor and save it.'));
    for (const message of profileHistory) {
      const card = element('article', `profile-chat-message ${message.role}`, message.content);
      if (message.role === 'assistant' && profileDraft) {
        const selected = [];
        for (const category of ['skills', 'workflows', 'agents', 'tools']) {
          const ids = message.resources?.[category] || profileDraft.resources?.[category] || [];
          if (!ids.length) continue;
          const available = new Map((catalog[category] || []).map(item => [String(item.id).toLowerCase(), item.title || item.id]));
          selected.push(`${category}: ${ids.map(id => available.get(String(id).toLowerCase()) || id).join(', ')}`);
        }
        if (selected.length) card.append(element('div', 'profile-chat-selections', `Selected resources · ${selected.join(' · ')}`));
      }
      panel.append(card);
    }
    if (profileBusy) panel.append(element('p', 'muted', 'Drafting a profile from the available resource catalog…'));
    panel.scrollTop = followLatest ? panel.scrollHeight : previousScrollTop;
    $('open-profile-draft').hidden = !profileDraft;
    $('profile-chat-send').disabled = profileBusy;
  }
  function renderOntology() {
    const canvas = $('ontology-canvas');
    if (!canvas) return;
    canvas.replaceChildren();
    canvas.classList.toggle('is-list', $('ontology-mode').value === 'list');
    const center = element('div', 'ontology-root', 'Agent concepts');
    canvas.append(center);
    const terms = Array.isArray(ontology.terms) ? ontology.terms : [];
    canvas.style.height = $('ontology-mode').value === 'mindmap' ? `${Math.max(180, Math.ceil(terms.length / 3) * 112 + 105)}px` : '';
    if (!terms.length) canvas.append(element('p', 'ontology-empty', 'Add a concept to start your ontology.'));
    if ($('ontology-mode').value === 'mindmap' && terms.length) {
      const links = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      links.setAttribute('class', 'ontology-links');
      links.setAttribute('viewBox', `0 0 1000 ${Math.max(150, Math.ceil(terms.length / 3) * 112 + 90)}`);
      links.setAttribute('aria-hidden', 'true');
      terms.forEach((term, index) => {
        const x = 170 + (index % 3) * 330;
        const y = 110 + Math.floor(index / 3) * 112;
        const parentIndex = terms.findIndex(item => item.id.toLowerCase() === String(term.parentId || '').toLowerCase());
        const startX = parentIndex < 0 ? 500 : 170 + (parentIndex % 3) * 330;
        const startY = parentIndex < 0 ? 55 : 110 + Math.floor(parentIndex / 3) * 112;
        const curve = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        curve.setAttribute('d', `M${startX} ${startY} C${startX} ${startY + 28} ${x} ${y - 28} ${x} ${y}`);
        curve.setAttribute('class', 'ontology-link');
        links.append(curve);
      });
      canvas.append(links);
    }
    for (const [index, term] of terms.entries()) {
      const card = button('', () => editOntologyTerm(index), 'ontology-node');
      if ($('ontology-mode').value === 'mindmap') {
        card.style.left = `${16.5 + (index % 3) * 33.5}%`;
        card.style.top = `${84 + Math.floor(index / 3) * 112}px`;
      }
      const title = element('strong', '', term.preferred);
      const id = element('code', '', term.id);
      const aliases = element('span', 'ontology-aliases-view', (term.aliases || []).join(' · ') || 'No aliases');
      const parent = term.parentId ? element('span', 'ontology-parent-view', `Parent · ${terms.find(item => item.id === term.parentId)?.preferred || term.parentId}`) : null;
      card.append(title, id, aliases);
      if (parent) card.append(parent);
      canvas.append(card);
    }
  }
  function editOntologyTerm(index = -1) {
    editingOntologyTerm = index;
    const form = $('ontology-term-form');
    const term = ontology.terms[index] || { id: '', preferred: '', aliases: [], definition: '' };
    $('ontology-id').value = term.id;
    $('ontology-id').readOnly = index >= 0;
    $('ontology-preferred').value = term.preferred;
    $('ontology-aliases').value = (term.aliases || []).join(', ');
    $('ontology-definition').value = term.definition || '';
    const parentPicker = $('ontology-parent');
    parentPicker.replaceChildren(element('option', '', 'Top level'));
    parentPicker.options[0].value = '';
    ontology.terms.forEach((candidate, candidateIndex) => {
      if (candidateIndex === index) return;
      const option = element('option', '', candidate.preferred);
      option.value = candidate.id;
      parentPicker.append(option);
    });
    parentPicker.value = term.parentId || '';
    $('ontology-delete').hidden = index < 0;
    form.hidden = false;
    $('ontology-preferred').focus();
  }
  function sendProfileChat(event) {
    event.preventDefault();
    if (profileBusy) return;
    const content = $('profile-chat-input').value.trim();
    if (!content) { setProfileChatStatus('Describe what this agent profile should help with.', true); return; }
    if (content.length > 4000) { setProfileChatStatus('Keep each message under 4,000 characters.', true); return; }
    const history = [...profileHistory, { role: 'user', content }];
    const historySize = () => history.reduce((total, message) => total + message.content.length, 0);
    while (history.length > 12 || historySize() > 20000) history.shift();
    profileHistory = history;
    if (!profileIntent) profileIntent = content;
    $('profile-chat-input').value = '';
    profileBusy = true;
    renderProfileChat();
    setProfileChatStatus('Drafting a profile from the available resource catalog…');
    post('draftAgentProfile', { intent: profileIntent, history, draft: profileDraft });
  }
  $('ontology-add').addEventListener('click', () => editOntologyTerm());
  $('ontology-mode').addEventListener('change', renderOntology);
  $('ontology-cancel').addEventListener('click', () => { $('ontology-term-form').hidden = true; });
  $('ontology-term-form').addEventListener('submit', event => {
    event.preventDefault();
    const previous = ontology.terms[editingOntologyTerm] || {};
    const parentId = $('ontology-parent').value;
    const term = { id: $('ontology-id').value.trim(), preferred: $('ontology-preferred').value.trim(), aliases: $('ontology-aliases').value.split(',').map(value => value.trim()).filter(Boolean), definition: $('ontology-definition').value.trim(), ...(parentId ? { parentId } : {}) };
    const terms = [...ontology.terms];
    if (editingOntologyTerm < 0) terms.push(term); else terms[editingOntologyTerm] = term;
    ontology = { ...ontology, terms };
    $('ontology-term-form').hidden = true;
    renderOntology();
  });
  $('ontology-delete').addEventListener('click', () => {
    if (editingOntologyTerm < 0) return;
    ontology = { ...ontology, terms: ontology.terms.filter((_, index) => index !== editingOntologyTerm) };
    $('ontology-term-form').hidden = true;
    renderOntology();
  });
  $('ontology-save').addEventListener('click', () => post('saveResourceOntology', { ontology }));
  function itemKey(item) { return `${item.category}:${item.id}`; }
  function focusResourceAction(key, action = 'edit') {
    const controls = [...document.querySelectorAll('[data-resource-action][data-resource-key]')].filter(control => !control.disabled);
    const target = controls.find(control => control.dataset.resourceKey === key && control.dataset.resourceAction === action)
      || controls.find(control => control.dataset.resourceKey === key);
    if (target) { target.focus(); return; }
    const fallback = controls[0] || [$('new-skill'), $('new-agent'), $('new-workflow'), $('refresh')].find(control => control && !control.hidden);
    fallback?.focus();
  }
  function sourceLabel(item) {
    if (item.source === 'global') return 'Global';
    if (item.source === 'rag-integration') return 'RAG database';
    if (item.source === 'mcp') return 'Connected MCP server';
    if (item.category === 'tools') return 'Native tool';
    return String(item.source || 'Workspace').replaceAll('-', ' ');
  }
  function normalizeSearchText(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase();
  }

  function sourceOptions(category) {
    const picker = $('source-picker');
    const available = sources.filter(source => source.category === category);
    if (!available.some(source => source.id === selectedSourceId)) {
      const preferred = category === 'mcp' ? available.find(isMcpRegistrySource) : null;
      selectedSourceId = preferred?.id || available[0]?.id || '';
    }
    picker.replaceChildren();
    for (const source of available) {
      const option = element('option', '', source.title);
      option.value = source.id;
      picker.append(option);
    }
    picker.value = selectedSourceId;
    $('fetch-source').disabled = available.length === 0 || discoveryBusy;
    $('discover-mcp').disabled = available.length === 0 || discoveryBusy;
    picker.disabled = discoveryBusy;
  }

  function isMcpRegistrySource(source) {
    try {
      const url = new URL(source?.url || '');
      return url.hostname === 'registry.modelcontextprotocol.io' && url.pathname.replace(/\/$/, '') === '/v0.1/servers';
    } catch { return false; }
  }

  function renderSources() {
    const list = $('source-items');
    list.replaceChildren();
    const query = normalizeSearchText(filter.trim());
    const visible = sources.filter(source => normalizeSearchText(`${source.title} ${source.category} ${source.url}`).includes(query));
    showFilterSummary(visible.length, sources.length, 'source');
    if (!visible.length) {
      list.append(element('div', 'empty', query ? 'No matching sources.' : 'No sources configured. Add a GitHub repository, direct resource file or MCP API, or restore the defaults.'));
      return;
    }
    for (const source of visible) {
      const card = element('article', 'source-card');
      card.append(element('h2', '', source.title));
      card.append(element('p', '', `${source.category.toUpperCase()}${source.isDefault ? ' · Default source' : ' · Custom source'}`));
      card.append(element('div', 'source-url', source.url));
      const actions = element('div', 'actions');
      actions.append(button(source.category === 'mcp' ? 'Discover servers' : 'Find files', () => {
        activeTab = source.category;
        selectedSourceId = source.id;
        discoveryCandidates = [];
        discoveryHasResults = false;
        discoveryCategory = source.category;
        fetchedPreview = null;
        render();
        discoverSelectedSource();
      }));
      actions.append(button('Open source', () => post('openExternalResource', { url: source.url })));
      actions.append(button('Remove', () => {
        const type = source.isDefault ? 'default' : 'custom';
        const detail = source.isDefault
          ? 'You can restore default sources later. Saved resources will remain available.'
          : 'Saved resources will remain available.';
        if (!globalThis.confirm(`Remove ${type} source “${source.title}”? ${detail}`)) return;
        post('removeResourceSource', { id: source.id });
        setStatus(`Removing ${source.title}…`);
      }));
      card.append(actions);
      list.append(card);
    }
  }

  function resourceItems(category) {
    if (category !== 'all') return catalog[category] || [];
    return ['skills', 'agents', 'workflows', 'tools'].flatMap(name => catalog[name] || []);
  }

  function renderDiscovery() {
    const panel = $('discovery');
    panel.replaceChildren();
    const heading = activeTab === 'mcp' ? 'MCP server discovery' : `Fetched ${activeTab} candidates`;
    panel.append(element('h2', 'discovery-heading', heading));
    const candidates = discoveryCategory === activeTab ? discoveryCandidates : [];
    const previewForTab = fetchedPreview?.category === activeTab ? fetchedPreview : null;
    if (!candidates.length && !previewForTab && !discoveryCursor) {
      if (discoveryHasResults && discoveryCategory === activeTab) {
        const sourceName = sources.find(item => item.id === selectedSourceId)?.title || 'the selected source';
        const query = discoverySearch.trim();
        panel.append(element('p', 'empty', activeTab === 'mcp'
          ? query
            ? `No MCP servers matched “${query}” in ${sourceName}. Try another search or clear the filter to browse.`
            : `No MCP servers were found in ${sourceName}.`
          : `No ${activeTab} candidates were found in ${sourceName}. Choose another source or refresh.`));
        return;
      }
      panel.append(element('p', 'muted', activeTab === 'mcp'
        ? 'Search for MCP servers by name, or leave the search empty to browse the official registry.'
        : 'Choose a source to find public files. Fetched documents open as drafts for review.'));
      return;
    }
    const source = sources.find(item => item.id === selectedSourceId);
    const registrySearchChanged = activeTab === 'mcp'
      && isMcpRegistrySource(source)
      && filter.trim() !== discoverySearch;
    if (registrySearchChanged) {
      panel.append(element('p', 'muted', `These results are for “${discoverySearch || 'all servers'}”. Choose Discover MCP servers to refresh them for the current search.`));
    }
    for (const candidate of candidates) {
      const card = element('article', 'candidate-card');
      card.append(element('h2', '', candidate.title || candidate.url));
      if (candidate.category === 'mcp' && (candidate.name || candidate.version || candidate.status)) {
        card.append(element('p', 'muted', [candidate.name, candidate.version && `v${candidate.version}`, candidate.status].filter(Boolean).join(' · ')));
      }
      if (candidate.description) card.append(element('p', '', candidate.description));
      card.append(element('div', 'source-url', candidate.url));
      if (candidate.previewOnly) card.append(element('p', 'muted', 'Page preview only. This page is not imported as a resource.'));
      const actions = element('div', 'actions');
      if (candidate.registryMetadata) {
        const toggleMetadata = button(registryMetadataOpen.has(candidate.id) ? 'Hide registry metadata' : 'Show registry metadata', () => {
          if (registryMetadataOpen.has(candidate.id)) registryMetadataOpen.delete(candidate.id);
          else registryMetadataOpen.add(candidate.id);
          render();
          focusDiscoveryAction('metadata', candidate.id);
        });
        toggleMetadata.dataset.discoveryAction = 'metadata';
        toggleMetadata.dataset.candidateId = candidate.id;
        actions.append(toggleMetadata);
      } else {
        actions.append(button(activeTab === 'mcp' ? 'Read project details' : candidate.previewOnly ? 'Preview page' : 'Fetch for review', () => {
          post('fetchResourceCandidate', { url: candidate.url, category: candidate.category, candidateId: candidate.id });
          setStatus(activeTab === 'mcp' ? 'Fetching server project details…' : 'Fetching text for review…');
        }));
      }
      actions.append(button('Open source', () => post('openExternalResource', { url: candidate.url })));
      card.append(actions);
      const detail = fetchedDetails.get(candidate.url);
      if (detail) card.append(element('pre', '', detail));
      if (candidate.registryMetadata && registryMetadataOpen.has(candidate.id)) card.append(element('pre', '', candidate.registryMetadata));
      panel.append(card);
    }
    if (previewForTab) {
      const preview = element('article', 'candidate-card');
      preview.append(element('h2', '', previewForTab.title || 'Fetched page preview'));
      preview.append(element('div', 'source-url', previewForTab.url));
      if (previewForTab.truncated) preview.append(element('p', 'muted', 'Preview shortened to the 64 KiB review limit. Use a smaller document or direct section URL for the full text.'));
      if (previewForTab.error) preview.append(element('p', 'source-error', previewForTab.error));
      preview.append(element('pre', '', previewForTab.content || ''));
      panel.append(preview);
    }
    if (activeTab === 'mcp' && discoveryCursor) {
      const loadMore = button('Load more servers', () => discoverSelectedSource({ append: true }), 'load-more');
      loadMore.disabled = discoveryBusy || registrySearchChanged;
      if (registrySearchChanged) loadMore.title = 'Start a new search to load more matching servers.';
      panel.append(loadMore);
    }
  }
  function focusDiscoveryAction(action, candidateId) {
    const target = [...document.querySelectorAll('#discovery [data-discovery-action][data-candidate-id]')]
      .find(control => control.dataset.discoveryAction === action && control.dataset.candidateId === String(candidateId));
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }

  function renderMcpConnections() {
    const panel = $('mcp-connections');
    panel.replaceChildren();
    panel.append(element('h2', 'discovery-heading', 'Connected MCP servers'));
    if (!mcpConnections.length) {
      panel.append(element('p', 'muted', 'Connect an MCP server to discover its tools. Selected tools become available in RabbitHole chat and the native workflow editor; each call asks for approval.'));
      return;
    }
    for (const server of mcpConnections) {
      const card = element('article', 'candidate-card');
      card.append(element('h3', '', server.name));
      card.append(element('p', 'muted', [server.engine, server.transport === 'stdio' ? 'Local stdio' : 'Streamable HTTP', server.authMode === 'vscode' ? 'VS Code sign-in' : server.authMode === 'header' ? 'Header authentication' : server.authMode === 'none' ? 'No authentication' : 'Authentication configured before this update', server.enabled ? 'Enabled' : 'Disabled'].filter(Boolean).join(' · ')));
      if (server.lastError) card.append(element('p', 'source-error', server.lastError));
      const tools = mcpToolsByConnection.get(server.id);
      if (tools?.length) {
        const list = element('ul', 'mcp-tool-list');
        for (const tool of tools) {
          const item = element('li', '', `${tool.name} → ${tool.nativeMatch ? `matches local ${tool.nativeMatch.title}` : 'available as an MCP workflow tool'}`);
          if (tool.description) item.title = tool.description;
          list.append(item);
        }
        card.append(list);
      } else if (server.toolNames?.length) card.append(element('p', 'muted', `${server.toolNames.length} tool(s) discovered. Refresh to load current descriptions and schemas.`));
      const actions = element('div', 'actions');
      const pendingAction = pendingMcpActions.get(server.id) || '';
      const refresh = button(pendingAction === 'refreshMcpConnection' ? 'Refreshing…' : 'Refresh tools', () => {
        startMcpAction(server, 'refreshMcpConnection', `Refreshing tools from ${server.name}…`, refresh, 'Refreshing…');
      });
      if (server.authMode === 'vscode') refresh.title = 'Refresh tool schemas and renew the VS Code authentication session if needed.';
      refresh.disabled = !server.enabled || Boolean(pendingAction);
      actions.append(refresh);
      const toggleLabel = pendingAction === 'toggleMcpConnection'
        ? (server.enabled ? 'Disabling…' : 'Enabling…')
        : server.enabled ? 'Disable' : 'Enable';
      const toggle = button(toggleLabel, () => {
        startMcpAction(
          server,
          'toggleMcpConnection',
          `${server.enabled ? 'Disabling' : 'Enabling'} ${server.name}…`,
          toggle,
          server.enabled ? 'Disabling…' : 'Enabling…',
          { enabled: !server.enabled },
        );
      });
      toggle.disabled = Boolean(pendingAction);
      actions.append(toggle);
      const remove = button(pendingAction === 'removeMcpConnection' ? 'Removing…' : 'Remove', () => {
        if (!globalThis.confirm(`Remove ${server.name}? This also deletes its saved connection secret and removes its tools.`)) return;
        startMcpAction(server, 'removeMcpConnection', `Removing ${server.name}…`, remove, 'Removing…');
      });
      remove.disabled = Boolean(pendingAction);
      actions.append(remove);
      card.append(actions);
      panel.append(card);
    }
  }

  function render() {
    clearTimeout(filterAnnouncementTimer);
    filterAnnouncementTimer = 0;
    $('filter-count').hidden = true;
    $('filter-count').textContent = '';
    $('filter-status').textContent = '';
    for (const tab of tabs) {
      const count = tab === 'all' ? resourceItems('all').length : tab === 'sources' ? sources.length : tab === 'mcp' ? mcpConnections.length : (catalog[tab] || []).length;
      const control = document.querySelector(`[data-tab="${tab}"]`);
      if (control) control.textContent = `${tabLabels[tab]} · ${count}`;
    }
    for (const tab of tabs) {
      const tabButton = document.querySelector(`[data-tab="${tab}"]`);
      tabButton?.setAttribute('aria-selected', String(activeTab === tab));
      tabButton?.setAttribute('tabindex', activeTab === tab ? '0' : '-1');
      const controls = tab === 'sources' ? 'source-items'
        : tab === 'mcp' ? 'mcp-connections discovery'
        : ['skills', 'agents', 'workflows'].includes(tab) ? 'items discovery'
        : 'items';
      tabButton?.setAttribute('aria-controls', controls);
    }
    const ordinary = ['all', 'skills', 'agents', 'workflows', 'tools'].includes(activeTab);
    const sourceTab = activeTab === 'sources';
    const mcpTab = activeTab === 'mcp';
    const activePanel = sourceTab ? 'source-items' : mcpTab ? 'mcp-connections' : 'items';
    $(activePanel).setAttribute('aria-labelledby', `tab-${activeTab}`);
    $('items').hidden = !ordinary;
    $('source-items').hidden = !sourceTab;
    $('source-form-section').hidden = !sourceTab;
    $('discovery').hidden = sourceTab || activeTab === 'all' || activeTab === 'tools';
    if (!$('discovery').hidden) $('discovery').setAttribute('aria-labelledby', `tab-${activeTab}`);
    $('mcp-connections').hidden = !mcpTab;
    if (['skills', 'agents', 'workflows', 'mcp'].includes(activeTab)) sourceOptions(activeTab);
    const activeSource = sources.find(source => source.id === selectedSourceId);
    $('filter').hidden = mcpTab && !isMcpRegistrySource(activeSource);
    $('filter').placeholder = mcpTab ? 'Search MCP servers (3+ characters)' : sourceTab ? 'Filter sources' : activeTab === 'all' ? 'Skills, agents, workflows, tools…' : activeTab === 'tools' ? 'Filter available tools' : 'Filter this category';
    $('filter').setAttribute('aria-label', mcpTab ? 'Search MCP servers by name' : sourceTab ? 'Filter resource sources' : activeTab === 'all' ? 'Search all skills, agents, workflows and tools' : activeTab === 'tools' ? 'Filter available tools' : 'Filter resources');
    $('source-picker').hidden = !['skills', 'agents', 'workflows', 'mcp'].includes(activeTab);
    $('fetch-source').hidden = !['skills', 'agents', 'workflows'].includes(activeTab);
    $('discover-mcp').hidden = !mcpTab;
    $('connect-mcp').hidden = !['all', 'mcp'].includes(activeTab);
    $('restore-sources').hidden = !sourceTab;
    $('new-skill').hidden = !['all', 'skills'].includes(activeTab);
    $('new-agent').hidden = !['all', 'agents'].includes(activeTab);
    $('new-workflow').hidden = !['all', 'workflows'].includes(activeTab);
    $('import-skill-label').hidden = !['all', 'skills'].includes(activeTab);
    $('open-designer').hidden = !['all', 'workflows'].includes(activeTab);
    $('open-designer').disabled = false;
    $('open-designer').title = 'Open the native workflow designer under Agent Resources.';
    if (sourceTab) {
      $('scope-note').textContent = 'Default sources come from the supplied skill, persona and workflow repository lists. Discovery finds matching files inside repositories; web pages and README files are not treated as resources. Imports remain drafts until reviewed and saved.';
      renderSources();
      return;
    }
    if (mcpTab) {
      $('scope-note').textContent = isMcpRegistrySource(activeSource)
        ? 'Searches the official MCP Registry for active latest versions. Connect a server explicitly below; connection secrets use VS Code SecretStorage and every tool call requires approval.'
        : 'Lists public MCP project references from the selected source. Connect an MCP endpoint explicitly below; connection secrets use VS Code SecretStorage and every tool call requires approval.';
      renderMcpConnections();
      renderDiscovery();
      return;
    }
    $('scope-note').textContent = activeTab === 'all'
      ? 'Search skills, agent personas, workflows and available tools together. Each result keeps its source and category; tool visibility never grants run permissions.'
      : activeTab === 'tools'
      ? 'Tools come from the extension runtime and explicitly connected MCP servers. MCP tools are disabled in Plan mode and require approval for every call. Disabling a tool hides it from future model requests.'
      : `Global entries apply across workspaces. Workspace or session resources can be copied into the global library. ${globalFile ? `Global file: ${globalFile}` : ''}${workspaceRequired ? ' Open a workspace to list project resources and native tools.' : ''}`;
    renderDiscovery();
    const query = normalizeSearchText(filter.trim());
    const items = resourceItems(activeTab).filter(item => {
      const haystack = normalizeSearchText(`${item.title} ${item.id} ${item.description} ${item.content}`);
      return !query || haystack.includes(query);
    });
    if (query) {
      const total = resourceItems(activeTab).length;
      const noun = activeTab === 'tools' ? 'tool' : 'resource';
      showFilterSummary(items.length, total, noun);
    }
    const list = $('items');
    list.replaceChildren();
    if (editingDraft?.isNew && (activeTab === 'all' || editingDraft.item.category === activeTab)) list.append(renderEditor(editingDraft.item, true));
    if (!items.length) {
      if (list.children.length) return;
      const empty = element('div', 'empty', query ? 'No matching resources.' : activeTab === 'tools' && workspaceRequired
        ? 'Open a workspace to list native tools. Configured RAG database profiles appear here as search tools.'
        : activeTab === 'all' ? 'No resources found. Create a skill, agent or workflow, or connect an MCP server.' : `No ${activeTab} found. Create one or refresh the view.`);
      list.append(empty);
      return;
    }
    for (const item of items) list.append(renderCard(item));
  }

  function renderCard(item) {
    const card = element('article', 'card');
    const heading = element('div', 'card-heading');
    const main = element('div');
    main.append(element('h2', '', item.title || item.id));
    if (item.description) main.append(element('p', '', item.description));
    const badges = element('div', 'card-badges');
    badges.append(element('span', 'category', ({ skills: 'Skill', agents: 'Agent', workflows: 'Workflow', tools: 'Tool' })[item.category] || item.category));
    badges.append(element('span', 'source', sourceLabel(item)));
    heading.append(main, badges);
    card.append(heading);
    if (item.content) {
      const preview = element('pre');
      preview.textContent = item.category === 'tools' && item.description ? String(item.content).slice(0, 1200) : String(item.content).slice(0, 2400);
      card.append(preview);
    }
    const actions = element('div', 'card-tools');
    const managedGlobally = item.category === 'tools' || item.source === 'global';
    const disabled = managedGlobally ? item.globallyDisabled === true : item.disabled === true;
    const toggleScope = managedGlobally ? undefined : 'session';
    const toggle = button(managedGlobally ? (disabled ? 'Enable globally' : 'Disable globally') : (disabled ? 'Enable for session' : 'Disable for session'), () => post('toggleResource', {
      category: item.category,
      id: item.id,
      source: item.source,
      enabled: disabled,
      scope: toggleScope,
    }));
    toggle.setAttribute('aria-label', `${managedGlobally ? 'Global' : 'Session'} availability for ${item.title || item.id}`);
    toggle.setAttribute('aria-pressed', String(!disabled));
    actions.append(toggle);
    if (item.category === 'agents') {
      const active = item.active === true;
      const choose = button(active ? 'Using in session' : 'Use in session', () => post('setSessionAgent', { name: active ? '' : item.id }));
      choose.setAttribute('aria-label', `Session agent preference for ${item.title || item.id}`);
      choose.setAttribute('aria-pressed', String(active));
      choose.disabled = disabled || workspaceRequired;
      actions.append(choose);
    }
    if (item.category !== 'tools' && item.category !== 'workflows') {
      const editLabel = item.source === 'global' ? 'Edit' : item.category === 'skills' && item.source === 'workspace' ? 'Edit workspace skill' : 'Copy to global';
      const edit = button(editLabel, () => {
        if (editingDraft?.dirty && editingKey !== itemKey(item)) {
          setStatus('Save or cancel the current draft before opening another resource.', true);
          return;
        }
        if (editingKey === itemKey(item)) {
          if (!discardEditingDraft()) return;
        }
        else {
          editingKey = itemKey(item);
          editingDraft = { key: editingKey, item, id: item.id, description: item.description || '', content: item.content || '', dirty: false, isNew: false };
        }
        render();
      });
      edit.dataset.resourceAction = 'edit';
      edit.dataset.resourceKey = itemKey(item);
      actions.append(edit);
    }
    if (item.source === 'global' && ['skills', 'agents', 'workflows'].includes(item.category)) {
      const deleteKey = itemKey(item);
      const deleting = pendingResourceDelete === deleteKey;
      const remove = button(deleting ? 'Deleting…' : 'Delete global', () => {
        if (pendingResourceSave || pendingResourceDelete) return;
        const discardUnsavedDraft = editingDraft?.key === deleteKey && editingDraft.dirty;
        pendingResourceDelete = deleteKey;
        render();
        focusResourceAction(deleteKey, 'delete');
        setStatus(`Waiting for confirmation to delete “${item.title || item.id}”…`);
        post('deleteGlobalResource', {
          category: item.category,
          id: item.id,
          expectedHash: item.expectedHash,
          discardUnsavedDraft,
        });
      });
      remove.dataset.resourceAction = 'delete';
      remove.dataset.resourceKey = deleteKey;
      remove.disabled = Boolean(pendingResourceSave || pendingResourceDelete);
      actions.append(remove);
    }
    if (item.category === 'workflows') {
      const designer = button('Open designer', () => post('openWorkflowDesigner', {
        id: item.id,
        source: item.source,
        path: item.path || undefined,
        expectedHash: item.expectedHash || undefined,
        content: item.content,
      }));
      designer.dataset.resourceAction = 'designer';
      designer.dataset.resourceKey = itemKey(item);
      actions.append(designer);
    }
    const state = element('span', 'state toggle-state', disabled ? 'Disabled' : 'Enabled');
    actions.append(state);
    card.append(actions);
    if (editingKey === itemKey(item)) card.append(renderEditor(editingDraft?.item || item));
    return card;
  }

  function renderEditor(item, isNew = false) {
    const key = isNew ? `${item.category}:__new__` : itemKey(item);
    if (!editingDraft || editingDraft.key !== key) {
      editingDraft = { key, item, id: isNew ? item.id || '' : item.id, description: item.description || '', content: item.content || '', dirty: false, isNew, destination: item.category === 'skills' && !workspaceRequired ? (item.source === 'workspace' || isNew ? 'workspace' : 'global') : 'global' };
    }
    const draft = editingDraft;
    const form = element('form', 'editor');
    const savePending = pendingResourceSave === key;
    const deletePending = pendingResourceDelete === key;
    const operationPending = savePending || deletePending;
    form.inert = operationPending;
    form.setAttribute('aria-busy', String(operationPending));
    form.addEventListener('submit', event => event.preventDefault());
    const id = element('input');
    id.value = draft.id;
    id.placeholder = `${item.category.slice(0, -1)}-id`;
    id.readOnly = !isNew;
    id.maxLength = 100;
    const description = element('input');
    description.value = draft.description;
    description.maxLength = 1000;
    description.placeholder = 'Short description';
    const content = element('textarea');
    content.value = draft.content;
    content.maxLength = 64 * 1024;
    content.rows = item.category === 'workflows' ? 16 : 12;
    content.placeholder = item.category === 'skills' ? 'Skill instructions' : item.category === 'agents' ? 'Agent instructions' : 'Workflow JSON with nodes or steps';
    const validation = element('p', 'validation');
    const idField = element('label', '', 'ID'); idField.append(id);
    const descriptionField = element('label', '', 'Description'); descriptionField.append(description);
    form.append(idField, descriptionField);
    let destination;
    if (item.category === 'skills' && (isNew || item.source !== 'global')) {
      destination = document.createElement('select');
      const workspace = element('option', '', 'Workspace SKILL.md'); workspace.value = 'workspace';
      const global = element('option', '', 'Global library'); global.value = 'global';
      workspace.disabled = workspaceRequired;
      destination.append(workspace, global);
      if (workspaceRequired) destination.value = 'global';
      else destination.value = draft.destination || 'workspace';
      const target = element('label', '', 'Save to'); target.append(destination); form.append(target);
    }
    const syncDraft = () => {
      draft.id = id.value;
      draft.description = description.value;
      draft.content = content.value;
      draft.destination = destination?.value || draft.destination;
      draft.dirty = true;
    };
    id.addEventListener('input', syncDraft);
    description.addEventListener('input', syncDraft);
    content.addEventListener('input', syncDraft);
    destination?.addEventListener('change', syncDraft);
    const contentField = element('label', '', item.category === 'workflows' ? 'Workflow definition' : item.category === 'skills' ? 'Instructions' : 'Persona instructions');
    contentField.append(content);
    form.append(contentField, validation);
    const actions = element('div', 'actions');
    const save = button('Save', () => {
      if (pendingResourceSave || pendingResourceDelete) return;
      validation.textContent = '';
      validation.classList.remove('is-error');
      syncDraft();
      const resourceId = id.value.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(resourceId)) {
        validation.textContent = 'Use a resource ID with letters, numbers, dots, underscores or hyphens.';
        validation.classList.add('is-error');
        id.focus();
        return;
      }
      if (item.category === 'workflows') {
        try {
          const parsed = JSON.parse(content.value);
          const rows = Array.isArray(parsed?.steps) ? parsed.steps : Array.isArray(parsed?.nodes) ? parsed.nodes : null;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !rows || parsed.format !== undefined && parsed.format !== 'suite-tool-workflow/v2' || parsed.inputs !== undefined && (!parsed.inputs || typeof parsed.inputs !== 'object' || Array.isArray(parsed.inputs)) || parsed.name !== undefined && typeof parsed.name !== 'string' || parsed.description !== undefined && typeof parsed.description !== 'string') throw Error();
          if (parsed.id !== undefined && parsed.id !== resourceId) throw Error();
          if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || !['agent', 'skill', 'tool', 'reviewer'].includes(row.kind) || !String(row.ref || row.tool || '').trim() || row.args !== undefined && (!row.args || typeof row.args !== 'object' || Array.isArray(row.args)) || row.dependsOn !== undefined && (!Array.isArray(row.dependsOn) || row.dependsOn.some(id => typeof id !== 'string')) || row.onFailure !== undefined && !['stop', 'continue', 'retry'].includes(row.onFailure) || row.timeoutMs !== undefined && (!Number.isInteger(row.timeoutMs) || row.timeoutMs < 1 || row.timeoutMs > 600000) || row.condition !== undefined && typeof row.condition !== 'string')) throw Error();
          const steps = rows.map((row, index) => {
            const ref = String(row.ref || row.tool).trim();
            return { id: String(row.id || `step-${index + 1}`), kind: row.kind, tool: row.kind === 'tool' ? ref : row.kind === 'reviewer' ? 'summarize_research' : row.kind, ref, label: String(row.label || ref), args: row.args || {}, dependsOn: row.dependsOn || [], ...(row.onFailure && row.onFailure !== 'stop' ? { onFailure: row.onFailure } : {}), ...(row.timeoutMs ? { timeoutMs: row.timeoutMs } : {}), ...(row.condition?.trim() ? { condition: row.condition.trim() } : {}) };
          });
          content.value = JSON.stringify({ format: 'suite-tool-workflow/v2', id: resourceId, name: String(parsed.name || resourceId), description: String(parsed.description || description.value), inputs: parsed.inputs && typeof parsed.inputs === 'object' && !Array.isArray(parsed.inputs) ? parsed.inputs : {}, steps }, null, 2);
          syncDraft();
        } catch {
          validation.textContent = 'Enter suite-tool-workflow/v2 JSON with native agent, skill, tool or reviewer steps and a matching ID.';
          validation.classList.add('is-error');
          content.focus();
          return;
        }
      }
      if (new TextEncoder().encode(content.value).byteLength > 64 * 1024) {
        validation.textContent = 'Keep resource content within 64 KiB when encoded as UTF-8.';
        validation.classList.add('is-error');
        content.focus();
        return;
      }
      let command;
      let request;
      if (item.category === 'skills' && item.source === 'workspace' && !isNew && destination?.value === 'workspace') {
        command = 'saveWorkspaceSkill';
        request = { id: resourceId, path: item.path, expectedHash: item.expectedHash, description: description.value, content: content.value };
      } else if (item.category === 'skills' && isNew && destination?.value === 'workspace') {
        command = 'saveWorkspaceSkill';
        request = { id: resourceId, description: description.value, content: content.value };
      } else {
        command = 'saveGlobalResource';
        request = {
          category: item.category,
          id: resourceId,
          source: item.source === 'global' && !isNew ? 'global' : '',
          expectedHash: item.source === 'global' && !isNew ? item.expectedHash : undefined,
          description: description.value,
          content: content.value,
        };
      }
      pendingResourceSave = key;
      form.inert = true;
      form.setAttribute('aria-busy', 'true');
      save.textContent = 'Saving…';
      save.disabled = true;
      cancel.disabled = true;
      post(command, request);
      setStatus('Saving…');
    });
    const cancel = button('Cancel', () => {
      if (!discardEditingDraft()) return;
      render();
    });
    save.disabled = operationPending;
    if (savePending) save.textContent = 'Saving…';
    else if (deletePending) save.textContent = 'Deleting…';
    cancel.disabled = operationPending;
    actions.append(save, cancel);
    form.append(actions);
    return form;
  }

  function discardEditingDraft() {
    if (editingDraft?.dirty && !globalThis.confirm('Discard unsaved resource changes?')) return false;
    editingKey = '';
    editingDraft = null;
    return true;
  }

  function startNew(category) {
    if (editingDraft?.dirty) {
      setStatus('Save or cancel the current draft before creating another resource.', true);
      return false;
    }
    editingKey = `${category}:__new__`;
    const item = { category, id: '', description: '', content: '', source: '' };
    const content = category === 'workflows' ? '{\n  "format": "suite-tool-workflow/v2",\n  "id": "new-workflow",\n  "name": "New workflow",\n  "description": "",\n  "inputs": {},\n  "steps": []\n}' : '';
    editingDraft = { key: editingKey, item, id: '', description: '', content, dirty: false, isNew: true, destination: workspaceRequired ? 'global' : 'workspace' };
    render();
    setStatus(`Create a ${category.slice(0, -1)}. Imported text is saved as inert reference content.`);
    $('items').querySelector('.editor input')?.focus();
    return true;
  }

  function discoverSelectedSource({ append = false } = {}) {
    if (discoveryBusy) return;
    const id = selectedSourceId || $('source-picker').value;
    const source = sources.find(item => item.id === id);
    if (!source) {
      setStatus('Add or restore a source for this category first.', true);
      return;
    }
    selectedSourceId = source.id;
    discoveryCategory = source.category;
    const searchTerm = append ? discoverySearch : filter.trim();
    if (source.category === 'mcp' && isMcpRegistrySource(source) && searchTerm && [...searchTerm].length < 3) {
      setStatus('MCP Registry search needs at least 3 characters, or leave it empty to browse.', true);
      return;
    }
    if (append && !discoveryCursor) return;
    const activeElement = document.activeElement;
    pendingDiscoveryFocus = append && activeElement?.matches('#discovery .load-more')
      ? { element: activeElement, sourceId: source.id }
      : null;
    if (!append) {
      discoveryCandidates = [];
      discoveryCursor = '';
      discoveryHasResults = false;
      discoverySearch = source.category === 'mcp' && isMcpRegistrySource(source) ? searchTerm : '';
      registryMetadataOpen = new Set();
    }
    fetchedPreview = null;
    if (!append) fetchedDetails = new Map();
    discoveryBusy = true;
    render();
    setStatus(append ? `Loading more from ${source.title}…` : `Fetching ${source.title}…`);
    post('discoverResourceSource', {
      id: source.id,
      ...(source.category === 'mcp' && isMcpRegistrySource(source) && discoverySearch ? { search: discoverySearch } : {}),
      ...(append ? { cursor: discoveryCursor, append: true } : {}),
    });
  }
  function restoreDiscoveryFocus(request) {
    if (!request
      || request.element.isConnected
      || document.activeElement !== document.body
      || activeTab !== 'mcp'
      || selectedSourceId !== request.sourceId) return;
    const target = [
      document.querySelector('#discovery .load-more:not(:disabled)'),
      $('filter'),
      $('discover-mcp'),
    ].find(control => control && !control.disabled && !control.hidden && control.getClientRects().length);
    target?.focus({ preventScroll: true });
  }

  const viewSections = ['resources', 'workflow'];
  for (const section of viewSections) document.querySelector(`[data-view-section="${section}"]`)?.addEventListener('click', () => {
    post('selectResourceSection', { section });
  });
  $('view-tabs').addEventListener('keydown', event => {
    const active = document.querySelector('#view-tabs [aria-current="page"]')?.dataset.viewSection || 'resources';
    const index = viewSections.indexOf(active);
    const next = event.key === 'ArrowRight' ? (index + 1) % viewSections.length
      : event.key === 'ArrowLeft' ? (index + viewSections.length - 1) % viewSections.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? viewSections.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    const section = viewSections[next];
    document.querySelector(`[data-view-section="${section}"]`)?.focus();
    post('selectResourceSection', { section });
  });

  for (const tab of tabs) document.querySelector(`[data-tab="${tab}"]`)?.addEventListener('click', () => {
    activeTab = tab;
    render();
  });
  $('tabs').addEventListener('keydown', event => {
    const index = tabs.indexOf(activeTab);
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    activeTab = tabs[next];
    render();
    document.querySelector(`[data-tab="${activeTab}"]`)?.focus();
  });
  $('filter').addEventListener('input', event => { filter = event.target.value; render(); });
  $('filter').addEventListener('keydown', event => {
    if (event.key === 'Enter' && activeTab === 'mcp' && !event.isComposing) {
      event.preventDefault();
      discoverSelectedSource();
    }
  });
  $('source-picker').addEventListener('change', event => {
    selectedSourceId = event.target.value;
    discoveryCandidates = [];
    discoveryCursor = '';
    discoveryHasResults = false;
    discoverySearch = '';
    registryMetadataOpen = new Set();
    fetchedPreview = null;
    render();
  });
  $('fetch-source').addEventListener('click', discoverSelectedSource);
  $('discover-mcp').addEventListener('click', discoverSelectedSource);
  $('connect-mcp').addEventListener('click', () => { post('connectMcpServer'); setStatus('Opening MCP connection setup…'); });
  $('restore-sources').addEventListener('click', () => { setStatus('Restoring default sources…'); post('restoreDefaultResourceSources'); });
  $('source-form').addEventListener('submit', event => {
    event.preventDefault();
    const category = $('source-category').value;
    const title = $('source-title').value.trim();
    const url = $('source-url').value.trim();
    post('addResourceSource', { category, title, url });
    setStatus('Adding source…');
  });
  $('refresh').addEventListener('click', () => { setStatus('Refreshing…'); post('listResources'); });
  $('open-global-file').addEventListener('click', () => post('openGlobalResourceFile'));
  $('save-resource-profile').addEventListener('click', () => post('saveResourceProfile'));
  $('load-resource-profile').addEventListener('click', () => post('loadResourceProfile'));
  $('profile-chat-form').addEventListener('submit', sendProfileChat);
  $('open-profile-draft').addEventListener('click', () => {
    if (!profileDraft) return;
    post('openGeneratedProfileDraft', { profile: profileDraft });
    setProfileChatStatus('Opening the draft in the Agent Profile editor. Review it and save to activate it.');
  });
  $('new-skill').addEventListener('click', () => { activeTab = 'skills'; render(); startNew('skills'); });
  $('new-agent').addEventListener('click', () => { activeTab = 'agents'; render(); startNew('agents'); });
  $('new-workflow').addEventListener('click', () => {
    activeTab = 'workflows';
    render();
    post('openWorkflowDesigner');
  });
  $('open-designer').addEventListener('click', () => post('openWorkflowDesigner'));
  $('import-skill').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 64 * 1024) throw Error('Skill files are limited to 64 KiB.');
      const raw = await file.text();
      const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
      let id = file.name.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
      let description = '';
      let content = raw;
      if (front) {
        for (const line of front[1].split(/\r?\n/)) {
          const match = /^(name|description)\s*:\s*(.*)$/.exec(line);
          if (!match) continue;
          let value = match[2].trim();
          if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
          if (match[1] === 'name') id = value;
          else description = value;
        }
        content = raw.slice(front[0].length).trim();
      }
      if (editingDraft?.dirty) throw Error('Save or cancel the current draft before importing another skill.');
      activeTab = 'skills';
      editingKey = 'skills:__new__';
      const item = { category: 'skills', id, description, content, source: '' };
      editingDraft = { key: editingKey, item, id, description, content, dirty: false, isNew: true, destination: workspaceRequired ? 'global' : 'workspace' };
      render();
      setStatus('Imported as an inert skill draft. Review it before saving.');
    } catch (error) {
      setStatus(`Could not import skill: ${String(error.message || error)}`, true);
    } finally {
      event.target.value = '';
    }
  });

  window.addEventListener('message', event => {
    const message = event.data || {};
    if (message.kind === 'actionComplete') {
      if (['refreshMcpConnection', 'toggleMcpConnection', 'removeMcpConnection'].includes(message.command) && message.id) {
        pendingMcpActions.delete(message.id);
      }
      const saved = ['saveWorkspaceSkill', 'saveGlobalResource'].includes(message.command);
      const savedFocusKey = saved
        ? `${message.command === 'saveWorkspaceSkill' ? 'skills' : message.category}:${message.id}`
        : '';
      const savedFocusAction = message.category === 'workflows' ? 'designer' : 'edit';
      const deleteFocusKey = message.command === 'deleteGlobalResource' ? `${message.category}:${message.id}` : '';
      const deletedCurrent = message.command === 'deleteGlobalResource'
        && message.result?.deleted === true
        && editingDraft?.item.category === message.category
        && editingDraft.item.id === message.id;
      if (message.command === 'discoverResourceSource') {
        const focusRequest = pendingDiscoveryFocus;
        pendingDiscoveryFocus = null;
        discoveryBusy = false;
        discoveryHasResults = true;
        discoveryCategory = message.result?.category || discoveryCategory;
        const page = Array.isArray(message.result?.candidates) ? message.result.candidates : [];
        if (message.append) {
          const known = new Set(discoveryCandidates.map(candidate => candidate.id));
          discoveryCandidates = [...discoveryCandidates, ...page.filter(candidate => !known.has(candidate.id))];
        } else discoveryCandidates = page;
        discoveryCursor = String(message.result?.nextCursor || '');
        fetchedPreview = null;
        render();
        restoreDiscoveryFocus(focusRequest);
        const sourceName = sources.find(source => source.id === message.id)?.title || 'source';
        const label = discoveryCategory === 'mcp' ? 'server(s)' : 'candidate(s)';
        setStatus(`${page.length} ${label} found${message.append ? `; ${discoveryCandidates.length} loaded` : ''} from ${sourceName}.`);
      } else if (message.command === 'fetchResourceCandidate' && message.result) {
        const result = message.result;
        if (result.category === 'mcp') {
          fetchedDetails.set(message.url || result.url, result.content);
          render();
          setStatus(result.truncated ? 'Server project details loaded; text was shortened to the 64 KiB review limit.' : 'Server project details loaded as text.');
        } else {
          const candidate = discoveryCandidates.find(item => item.id === message.candidateId);
          if (candidate?.previewOnly || result.importError || !result.draft) {
            fetchedPreview = { category: result.category, title: result.title, url: result.url, content: result.content, truncated: result.truncated === true, error: result.importError || 'This page is available as reference text but does not match the selected resource format.' };
            render();
            setStatus(fetchedPreview.truncated ? `${fetchedPreview.error} Text was shortened to the 64 KiB review limit.` : fetchedPreview.error, true);
          } else if (editingDraft?.dirty) {
            setStatus('Save or cancel the current draft before fetching another resource.', true);
          } else {
            const draft = result.draft;
            activeTab = draft.category;
            editingKey = `${draft.category}:__new__`;
            const item = { category: draft.category, id: draft.id, description: draft.description, content: draft.content, source: '' };
            editingDraft = { key: editingKey, item, id: draft.id, description: draft.description, content: draft.content, dirty: false, isNew: true, destination: 'global' };
            fetchedPreview = null;
            render();
            setStatus(draft.truncated ? `Fetched ${draft.category.slice(0, -1)} text, shortened to the 64 KiB review limit. Review and trim the draft before saving.` : `Fetched ${draft.category.slice(0, -1)} text. Review the draft before saving.`);
            $('items').querySelector('.editor input')?.focus();
          }
        }
      } else if (message.command === 'refreshMcpConnection' && message.result) {
        mcpToolsByConnection.set(message.result.server.id, message.result.tools || []);
        setStatus(`${message.result.tools?.length || 0} MCP tools loaded from ${message.result.server.name}.`);
        render();
      } else if (message.command === 'toggleResource') {
        const category = tabLabels[message.category] || message.category || 'Resource';
        const scope = message.source === 'global' || message.category === 'tools' ? 'globally' : 'for this session';
        setStatus(`${category} “${message.id}” ${message.enabled ? 'enabled' : 'disabled'} ${scope}.`);
      } else if (message.command === 'setSessionAgent') {
        setStatus(message.name ? `“${message.name}” is now the agent for this session.` : 'The default agent is now active for this session.');
      } else if (message.command === 'saveResourceOntology') {
        setStatus(message.result?.saved ? `Ontology saved with ${message.result.ontology?.terms?.length || 0} concepts.` : 'Ontology save canceled.');
      } else if (message.command === 'deleteGlobalResource') {
        pendingResourceDelete = '';
        if (message.result?.cancelled) setStatus('Resource deletion canceled. Your edits are still open.');
        else if (message.result?.deleted === false) setStatus('Resource was not deleted. Refresh the library and try again.', true);
        else setStatus('Resource deleted.');
      } else if (message.command === 'connectMcpServer' && message.result) {
        mcpToolsByConnection.set(message.result.server.id, message.result.tools || []);
        setStatus(`Connected ${message.result.server.name} with ${message.result.tools?.length || 0} tools. Review the tools before using them.`);
        render();
      } else if (message.command === 'toggleMcpConnection' || message.command === 'removeMcpConnection') {
        if (message.command === 'removeMcpConnection') {
          if (message.result?.removed && message.id) mcpToolsByConnection.delete(message.id);
          setStatus(message.result?.removed ? 'MCP connection removed.' : 'MCP connection was already removed.');
        } else {
          setStatus('MCP connection updated.');
        }
        render();
      } else if (['addResourceSource', 'removeResourceSource', 'restoreDefaultResourceSources'].includes(message.command)) {
        if (Array.isArray(message.result?.sources)) sources = message.result.sources;
        if (message.command === 'addResourceSource') {
          $('source-form').reset();
          setStatus('Source added.');
        } else if (message.command === 'removeResourceSource') setStatus('Source removed.');
        else setStatus('Default sources restored.');
        render();
      } else if (message.command === 'draftAgentProfile') {
        profileBusy = false;
        if (message.result?.profile) {
          profileDraft = message.result.profile;
          if (message.result.assistantMessage) profileHistory.push({ role: 'assistant', content: message.result.assistantMessage, resources: profileDraft.resources });
          renderProfileChat();
          setProfileChatStatus('Draft ready. Continue the chat to refine it, or review it in the Agent Profile editor.');
        }
      } else if (message.command === 'openGeneratedProfileDraft') {
        setProfileChatStatus('Review the generated profile in the Agent Profile editor. Save it there to activate it.');
      } else if (message.command === 'saveResourceProfile') {
        setStatus(message.result?.saved ? 'Resource profile saved.' : 'Saving resource profile canceled.');
      } else if (message.command === 'loadResourceProfile') {
        const added = Object.values(message.result?.added || {}).reduce((total, count) => total + count, 0);
        const skipped = Object.values(message.result?.skipped || {}).reduce((total, count) => total + count, 0);
        setStatus(message.result?.added
          ? `Resource profile loaded: ${added} added, ${skipped} existing entries kept.`
          : 'Loading resource profile canceled.');
      }
      if (saved || deletedCurrent) {
        if (saved) pendingResourceSave = '';
        editingKey = '';
        editingDraft = null;
        setStatus(saved ? 'Resource saved.' : 'Resource deleted.');
      }
      if (saved || message.command === 'deleteGlobalResource') {
        render();
        if (saved) focusResourceAction(savedFocusKey, savedFocusAction);
        else if (deleteFocusKey) focusResourceAction(deleteFocusKey, 'delete');
      }
    } else if (message.kind === 'state') {
      const state = message.state || {};
      catalog = state.catalog || catalog;
      ontology = state.ontology || ontology;
      sources = Array.isArray(state.sources) ? state.sources : sources;
      mcpConnections = Array.isArray(state.mcpConnections) ? state.mcpConnections : mcpConnections;
      mcpToolsByConnection = new Map(Object.entries(state.mcpToolsByConnection || {}).filter(([, tools]) => Array.isArray(tools)));
      globalFile = String(state.globalFile || '');
      workspaceRequired = state.workspaceRequired === true;
      renderProfileChat();
      const count = activeTab === 'sources' ? sources.length : activeTab === 'all' ? resourceItems('all').length : activeTab === 'mcp' ? mcpConnections.length : (catalog[activeTab] || []).length;
      const label = activeTab === 'sources' ? 'sources' : activeTab === 'all' ? 'resources' : activeTab === 'mcp' ? 'connected MCP servers' : activeTab;
      setStatus(state.globalResourceError ? `Global resource file could not be loaded: ${state.globalResourceError}` : `${count} ${label} · ${workspaceRequired ? 'Global resources loaded; open a workspace for project resources and native tools.' : 'Ready'}`, Boolean(state.globalResourceError));
      render();
      renderOntology();
    } else if (message.kind === 'error') {
      const focusRequest = message.command === 'discoverResourceSource' ? pendingDiscoveryFocus : null;
      if (['saveWorkspaceSkill', 'saveGlobalResource'].includes(message.command)) pendingResourceSave = '';
      if (message.command === 'deleteGlobalResource') pendingResourceDelete = '';
      if (['refreshMcpConnection', 'toggleMcpConnection', 'removeMcpConnection'].includes(message.command) && message.id) {
        pendingMcpActions.delete(message.id);
      }
      if (message.command === 'discoverResourceSource') {
        pendingDiscoveryFocus = null;
        discoveryBusy = false;
      }
      if (message.command === 'draftAgentProfile') {
        profileBusy = false;
        setProfileChatStatus(message.text || 'Could not draft a profile.', true);
        renderProfileChat();
      }
      setStatus(message.text || 'Could not load resources.', true);
      render();
      restoreDiscoveryFocus(focusRequest);
    }
    else if (message.kind === 'busy') setStatus(message.text || 'Working…');
  });

  render();
  post('listResources');
})();
