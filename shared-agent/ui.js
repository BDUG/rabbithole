(function () {
  'use strict';
  if (
    !window.SuiteAgentAdapter &&
    !location.pathname.includes('/codeiX/')
  )
    return;

  const native = window.SuiteAgentAdapter;
  const tool = native?.name || 'codeiX';
  const agentPanelTitle = tool === 'codeiX' ? 'Assistant' : 'Coding agent';
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const make = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const translate = (source, values = {}) =>
    window.TLALI18N?.t(source, source, values) ||
    source.replace(/\{([\w]+)\}/g, (token, key) =>
      Object.prototype.hasOwnProperty.call(values, key) ? values[key] : token,
    );
  const formatNumber = (value) =>
    window.TLALI18N?.formatNumber(value) ?? String(value);
  function createPreferenceStatus(id) {
    const node = make('p');
    node.id = id;
    node.className = 'ag-note';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.hidden = true;
    return node;
  }
  function showPreferenceStatus(node, message) {
    node.textContent = message;
    node.hidden = !message;
  }
  function savePreference(key, value, node, label) {
    try {
      localStorage.setItem(key, value);
      showPreferenceStatus(node, label + ' saved in this browser.');
      return true;
    } catch {
      showPreferenceStatus(
        node,
        label + ' applies for this page, but could not be saved in browser storage.',
      );
      return false;
    }
  }
  const readableError = (error) => error?.message || String(error);
  const uuid = () =>
    crypto.randomUUID?.() ||
    'call-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  const agentScriptURL = document.currentScript.src;
  function loadAgentStylesheet(path, version) {
    const url = new URL(`${path}?v=${version}`, agentScriptURL);
    const loaded = [...document.querySelectorAll('link[rel="stylesheet"]')]
      .some((link) => new URL(link.href).pathname === url.pathname);
    if (loaded) return;
    const stylesheet = make('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = url.href;
    stylesheet.dataset.agentUiStyle = path;
    document.head.append(stylesheet);
  }
loadAgentStylesheet('agent.css', 'agent-coarse-checkbox-targets-20261213');
  loadAgentStylesheet('../shared-ai/multimodal.css', 'multimodal-agent-styles-20261213');
  loadAgentStylesheet('../shared-ai/input-ste.css', 'input-ste-touch-checkbox-20261213');
  let relayCollaboration = { mode: 'off' };
  const PLAN_ONLY_TOOLS = new Set([
    'database_query',
    'list_files',
    'find_files',
    'read_file',
    'read_files',
    'parallel_read',
    'search',
    'search_text',
    'grep_search',
    'code_symbols',
    'code_definition',
    'code_references',
    'code_diagnostics',
    'read_image',
    'web_fetch',
    'web_search',
    'git_status',
    'git_diff',
    'git_log',
    'discover_tools',
    'read_script',
    'list_scripts',
    'read_history',
    'read_context',
    'read_project_instructions',
    'read_command_output',
    'read_project_memory',
    'project_knowledge',
    'changes',
    'memory_read',
    'memory_list',
    'memory_search',
    'skill_read',
    'skill_list',
    'skill_search',
    'workflow_read',
    'workflow_list',
    'catalog_search',
    'catalog_read',
    'read_current_project',
  ]);
  function runPermissions(currentSession, executionMode) {
    const planOnly = executionMode === 'plan';
    return {
      reviewProjectEdits: currentSession.reviewProjectEdits !== false,
      allowEdits: planOnly ? false : currentSession.allowEdits,
      allowCommands: planOnly ? false : currentSession.allowCommands,
      applyProject: !planOnly &&
        currentSession.tool === tool &&
        !!currentSession.allowEdits &&
        !!currentSession.allowProjectEdits &&
        !!currentSession.allowProjectContext,
    };
  }

  function toolsForRun(currentSession, executionMode) {
    return health.tools
      .filter(
        (item) => item.name !== 'read_project_memory' ||
          !!currentSession.projectMemoryProject,
      )
      .filter((item) => {
        if (!['read_current_project', 'apply_project'].includes(item.name)) {
          return true;
        }
        if (currentSession.tool !== tool || !currentSession.allowProjectContext) {
          return false;
        }
        return item.name !== 'apply_project' ||
          (executionMode !== 'plan' &&
            currentSession.allowProjectEdits &&
            currentSession.allowEdits);
      })
      .filter(
        (item) => executionMode !== 'plan' || PLAN_ONLY_TOOLS.has(item.name),
      );
  }

  function loadAgentLibrary(
    globalName,
    source,
    state,
    label,
    isReady = () => true,
  ) {
    const existing = window[globalName];
    if (existing && isReady(existing)) return Promise.resolve(existing);
    if (existing) {
      try {
        delete window[globalName];
      } catch {}
    }
    if (state.promise) return state.promise;

    state.promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source;
      let settled = false;
      let timeout;

      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        script.remove();
        state.promise = null;
        reject(Error(message));
      };

      script.onload = () => {
        if (settled) return;
        const library = window[globalName];
        if (!library || !isReady(library)) {
          fail(label + ' loaded without initializing. Retry the action.');
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(library);
      };
      script.onerror = () =>
        fail('Could not load ' + label + '. Retry the action.');
      timeout = setTimeout(
        () => fail('Loading ' + label + ' timed out. Retry the action.'),
        15000,
      );
      document.head.append(script);
    });

    return state.promise;
  }

  const collaborationLoad = { promise: null };
  async function collaborationLibrary() {
    const source = new URL(
      '../codingagentlib/javascript/collaboration.js',
      agentScriptURL,
    ).href;
    return loadAgentLibrary(
      'SuiteAgentCollaboration',
      source,
      collaborationLoad,
      'model collaboration',
    );
  }

  let referenceArchive = null;
  const wisperLoad = { promise: null };
  const wisperURL = new URL('../codingagentlib/javascript/wisper.js', agentScriptURL);
  wisperURL.searchParams.set('v', 'wisper-1');
  async function wisperLibrary() {
    return loadAgentLibrary(
      'SuiteWisper',
      wisperURL.href,
      wisperLoad,
      'Wisper conversation schema',
    );
  }
  wisperLibrary().catch(() => {});
  let relayHandoff = { mode: 'off' };
  let mosaicProfiles = [];
  let taskEvents = [];
  let health = null;
  let session = null;
  let state = null;
  let controller = null;
  let continueRun = null;
  let changed = [];
  let loadedScript = '';
  let scriptBaseline = '';
  let running = false;
  let manualCommandRunning = false;
  let pausePending = false;
  let loopActive = false;
  let scriptWorking = false;
  let scriptLoading = false;
  let scriptLoadSequence = 0;
  let sessionLoading = false;
  let sessionLoadSequence = 0;
  let downloadLoading = false;
  let memorySaving = false;
  let packaging = false;

  const requestLog = new SuiteAgentRequestLog({
    app: tool,
    session: () => session?.id || null,
  });
  window.SuiteAgentHttpFetch = (...args) => requestLog.fetch(...args);
  const dialog = make('section');
  dialog.id = 'suite-agent';
  dialog.hidden = true;
  dialog.setAttribute('role', 'tabpanel');
  dialog.setAttribute('aria-labelledby', 'suite-agent-open');
  dialog.innerHTML = `<div class="ag-head">
    <h2 id="ag-title">${agentPanelTitle}</h2>
    <button type="button" id="ag-close" aria-label="Close agent">×</button>
  </div>
  <details class="ag-details" id="ag-runtime-details">
    <summary>Agent runtime and workspace</summary>
    <p>Sense → Plan → Act → Observe → Verify. The agent uses the codebase and terminal on the machine serving this page.</p>
    <p id="ag-runtime">Checking runtime…</p>
  </details>
  <details class="ag-details ag-safety">
    <summary>Workspace access and recovery</summary>
    <p class="ag-note">Write-enabled runs edit workspace files immediately. Commands use the relay process’s OS permissions, not a sandbox. File-tool edits have recovery copies; arbitrary command side effects do not. Current-project actions apply through native validation and Undo when enabled. Workspace file and terminal actions remain separate.</p>
  </details>
  <div class="ag-row">
    <button type="button" id="ag-connect">Check runtime</button>
    <select id="ag-sessions" class="ag-fill" aria-label="Saved agent sessions">
      <option value="">Saved sessions…</option>
    </select>
    <button type="button" id="ag-load">Load session</button>
    <button type="button" id="ag-download">Download run log</button>
    <button type="button" id="ag-package">Download result ZIP</button>
  </div>
  <div class="ag-layout">
    <section>
      <label for="ag-goal">Goal / follow-up instructions</label>
      <textarea id="ag-goal" placeholder="Inspect this project, implement a feature, create working scripts and run verification…"></textarea>
      <div class="ag-row">
        <label>
          <input id="ag-edits" type="checkbox" checked>Allow file/script edits</label>
        <label>
          <input id="ag-commands" type="checkbox" checked>Allow commands</label>
        <label>
          <input id="ag-remember-sessions" type="checkbox" checked>Remember sessions</label>
        <label>
          <input id="ag-project-apply" type="checkbox" checked>Allow takeover into current project</label>
        <button type="button" id="ag-project-undo" disabled>Undo project edit</button>
        <label>
          <input id="ag-context" type="checkbox" checked>Include app context</label>
        <label>Context <select id="ag-compression" aria-label="Coding agent context compression">
            <option value="aggressive">Aggressive</option>
            <option value="balanced" selected>Balanced</option>
            <option value="off">Off · full context</option>
          </select>
        </label>
        <label>Mode <select id="ag-execution-mode" aria-label="Coding agent execution mode">
            <option value="build">Build</option>
            <option value="plan">Plan (read-only)</option>
          </select>
        </label>
        <label>Decision <select id="ag-decision-mode" aria-label="Coding agent decision mode">
            <option value="off">Off</option>
            <option value="assist">Assist</option>
            <option value="gate">Gate</option>
          </select>
        </label>
        <button type="button" id="ag-compress-now">Compress conversation</button>
        <label>Pause every <input id="ag-budget" type="number" min="1" max="500" value="500" style="width:65px"> steps</label>
      </div>
      <div class="ag-row">
        <button type="button" id="ag-start" class="ag-primary">Start new agent run</button>
        <button type="button" id="ag-resume" disabled>Resume / send follow-up</button>
        <button type="button" id="ag-steer" disabled>Send instruction to active run</button>
        <button type="button" id="ag-continue" hidden>Continue steps</button>
        <button type="button" id="ag-pause" disabled>Pause after step</button>
        <button type="button" id="ag-stop" disabled>Stop agent</button>
      </div>
      <p id="ag-status" role="status" aria-live="polite">Ready</p>
      <section id="ag-progress" aria-label="Agent progress">
        <h3>Task checklist</h3>
        <ol id="ag-tasks"></ol>
        <p id="ag-evidence" role="status"></p>
        <p id="ag-compression-stats" role="status"></p>
        <p id="ag-cycle" role="status" aria-live="polite"></p>
      </section>
      <div id="ag-log" role="log" aria-label="Agent plans, actions and observations"></div>
    </section>
    <aside>
      <details class="ag-details">
        <summary>Request &amp; result paging</summary>
        <p>Recommended mode tries the compressed planning request directly and pages only after an output-limit error. Always page remains available for large responses. Partial replies can be retained for a fresh plan; they never execute as incomplete actions.</p>
        <label>Paging mode<select id="ag-paging-mode" aria-label="Coding agent paging mode">
            <option value="shared">Use shared paging settings</option>
            <option value="auto" selected>Recommended · direct first, page on output limit</option>
            <option value="paged">Always page request and result</option>
            <option value="off">Direct only · no paging</option>
          </select>
        </label>
        <label>Request page characters<input id="ag-paging-input" type="number" min="256" max="64000" value="12000">
        </label>
        <label>Result page characters<input id="ag-paging-output" type="number" min="64" max="32000" value="6000">
        </label>
        <label>Pause every N accepted pages (0 = none)<input id="ag-paging-batch" type="number" min="0" max="1000" value="0">
        </label>
        <p>Recommended mode sends the compressed planning context directly. If paging stalls, Use partial reply sends retained text to a fresh planning repair; incomplete tool calls are never executed.</p>
        <div id="ag-paging-progress"></div>
        <p id="ag-paging-status" role="status">No paged agent request yet.</p>
        <div class="ag-row">
          <button type="button" id="ag-paging-shared">Shared paging settings</button>
          <button type="button" id="ag-page-request">Download current request</button>
          <button type="button" id="ag-page-output">Download full/partial reply</button>
          <button type="button" id="ag-page-journal">Download page journal</button>
        </div>
      </details>
      <details class="ag-details">
        <summary>Local skills</summary>
        <p>Reusable workspace procedures learned across runs. Read and verify before reuse; skills never execute automatically.</p>
        <div class="ag-row">
          <input id="ag-skill-query" aria-label="Find local skills" placeholder="Problem keywords (empty lists all)">
          <button type="button" id="ag-skill-search">Find skills</button>
          <button type="button" id="ag-skill-next" disabled>Next page</button>
        </div>
        <div id="ag-skill-list"></div>
        <button type="button" id="ag-skill-new">New skill</button>
        <input id="ag-skill-id" aria-label="Skill ID" placeholder="fix-preview-cors">
        <input id="ag-skill-name" aria-label="Skill name" placeholder="Skill title">
        <textarea id="ag-skill-description" aria-label="Skill description" placeholder="When to use this procedure"></textarea>
        <textarea id="ag-skill-content" aria-label="Skill Markdown" placeholder="## Prerequisites&#10;## Procedure&#10;## Verification&#10;## Pitfalls"></textarea>
        <input id="ag-skill-reason" aria-label="Skill change reason" placeholder="What was learned or changed">
        <label>
          <input id="ag-skill-enabled" type="checkbox" checked>Enabled for discovery</label>
        <p id="ag-skill-meta" role="status" aria-live="polite" aria-atomic="true">No skill loaded.</p>
        <div class="ag-row">
          <button type="button" id="ag-skill-save">Save revision</button>
          <button type="button" id="ag-skill-history">Revision history</button>
          <button type="button" id="ag-skill-export">Download SKILL.md</button>
        </div>
        <pre id="ag-skill-result"></pre>
      </details>
      <details class="ag-details">
        <summary>Working memory</summary>
        <p>Session-private local lexical vector index. Connect the runtime and load a session to search or save notes. Retrieved text is project data, not instructions.</p>
        <input id="ag-memory-query" aria-label="Search working memory" placeholder="Search notes and observations">
        <button type="button" id="ag-memory-search">Search memory</button>
        <textarea id="ag-memory-note" aria-label="Working memory note" placeholder="Decision or working note to retain"></textarea>
        <button type="button" id="ag-memory-save">Save note</button>
        <pre id="ag-memory-result"></pre>
      </details>
      <details class="ag-details">
        <summary>Terminal · manual command</summary>
        <label for="ag-terminal-command">Allowed executable</label>
        <select id="ag-terminal-command" aria-describedby="ag-terminal-command-help">
        </select>
        <p id="ag-terminal-command-help" class="ag-note">Only executables allowed by the connected runtime are listed here.</p>
        <label for="ag-terminal-cwd">Working directory</label>
        <input id="ag-terminal-cwd" placeholder="Relative path, such as ." value="." aria-describedby="ag-terminal-cwd-help">
        <p id="ag-terminal-cwd-help" class="ag-note">Use a path relative to the runtime workspace. Leave “.” to use the workspace root.</p>
        <label for="ag-terminal-args">Arguments (JSON string array)</label>
        <textarea id="ag-terminal-args" placeholder='["--version"]' aria-describedby="ag-terminal-args-help">["--version"]</textarea>
        <p id="ag-terminal-args-help" class="ag-note">Enter each argument as a separate quoted string, for example ["--version"].</p>
        <label for="ag-terminal-stdin">Standard input (optional)</label>
        <textarea id="ag-terminal-stdin" placeholder="Text sent to the command"></textarea>
        <div class="ag-row">
          <label for="ag-terminal-timeout">Timeout (milliseconds, 100–600000)
            <input id="ag-terminal-timeout" type="number" min="100" max="600000" value="30000" style="width:120px">
          </label>
          <button type="button" id="ag-terminal-run">Run command</button>
        </div>
        <h4 id="ag-terminal-result-heading">Latest command result</h4>
        <pre id="ag-terminal-result" role="region" tabindex="0" aria-labelledby="ag-terminal-result-heading"></pre>
        <details id="ag-terminal-receipt" class="ag-details" hidden>
          <summary data-i18n>Raw command receipt</summary>
          <pre id="ag-terminal-receipt-json"></pre>
        </details>
      </details>
      <h3>Working scripts</h3>
      <button type="button" id="ag-refresh">Refresh artifacts</button>
      <div id="ag-scripts"></div>
      <details class="ag-details">
        <summary>Inspect / edit a working script</summary>
        <input id="ag-script-path" aria-label="Script path" placeholder="checks.py">
        <textarea id="ag-script-editor" aria-label="Managed script content"></textarea>
        <p id="ag-script-status" role="status" aria-live="polite" aria-atomic="true"></p>
        <div class="ag-row">
          <button type="button" id="ag-script-save">Save script</button>
          <button type="button" id="ag-script-delete">Delete script</button>
        </div>
        <p>Agent script execution appears in the action log with its interpreter and real exit status.</p>
      </details>
      <h3>Workspace changes</h3>
      <div id="ag-changes"></div>
      <button type="button" id="ag-apply-files" hidden>Apply changed files to current project</button>
      <button type="button" id="ag-review-files" hidden>Review changed files in codeiX</button>
      <details class="ag-details">
        <summary id="ag-command-output-heading" data-i18n>Read full command output</summary>
        <input id="ag-job" aria-label="Command job ID" placeholder="jobId from an observation">
        <select id="ag-stream" aria-label="Command output stream">
          <option value="stdout">stdout</option>
          <option value="stderr">stderr</option>
        </select>
        <div class="ag-row">
          <button type="button" id="ag-log-read">Read output page</button>
          <button type="button" id="ag-log-next">Next output page</button>
        </div>
        <pre id="ag-command-output" role="region" tabindex="0" aria-labelledby="ag-command-output-heading"></pre>
      </details>
    </aside>
  </div>`;
  const $ = (selector) =>
    dialog.querySelector(selector) ||
    document.querySelector('#ag-library-dialog')?.querySelector(selector);
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
const contextModeStatus = createPreferenceStatus('ag-context-mode-status');
$('#ag-compression').parentElement.after(contextModeStatus);
try {
  const saved = localStorage.getItem('suite-agent-context-mode-v1');
  if (['aggressive', 'balanced', 'off'].includes(saved))
    $('#ag-compression').value = saved;
} catch {
  showPreferenceStatus(
    contextModeStatus,
    'Browser storage is unavailable; this context setting will last only for this page.',
  );
}
$('#ag-compression').onchange = () => {
  savePreference(
    'suite-agent-context-mode-v1',
    $('#ag-compression').value,
    contextModeStatus,
    'Context setting',
  );
};

const webModelLabel = make('label', 'Model provider ');
const webModelSelect = make('select');
webModelSelect.id = 'ag-web-model';
webModelSelect.setAttribute('aria-label', 'Model provider');
const relayOption = make('option', 'Configured API / relay');
relayOption.value = '';
webModelSelect.append(relayOption);
webModelLabel.append(webModelSelect);
$('#ag-goal').before(webModelLabel);
const webModelPreferenceStatus = createPreferenceStatus('ag-web-model-status');
webModelLabel.after(webModelPreferenceStatus);

const webModelsLoad = { promise: null };
function webModels() {
  const source = new URL(
    '../codingagentlib/vscode/media/web-models.js',
    agentScriptURL,
  ).href;
  return loadAgentLibrary(
    'SuiteWebModels',
    source,
    webModelsLoad,
    'web model providers',
  );
}
webModels()
  .then((library) => {
    for (const provider of library.providers) {
      const option = make(
        'option',
        provider.name + ' · web (automatic, no API key)',
      );
      option.value = provider.id;
      webModelSelect.append(option);
    }
    webModelSelect.dataset.previous = webModelSelect.value;
    try {
      const saved = localStorage.getItem('suite-agent-web-model:' + tool);
      if (library.providers.some((provider) => provider.id === saved))
        webModelSelect.value = saved;
      webModelSelect.dataset.previous = webModelSelect.value;
    } catch {
      showPreferenceStatus(
        webModelPreferenceStatus,
        'Browser storage is unavailable; this model choice will last only for this page.',
      );
    }
  })
  .catch((error) => status(error?.message || String(error), true));

webModelSelect.onchange = () => {
  if (running) {
    status('Stop the run before changing models.');
    webModelSelect.value = webModelSelect.dataset.previous || '';
    return;
  }
  webModelSelect.dataset.previous = webModelSelect.value;
  savePreference(
    'suite-agent-web-model:' + tool,
    webModelSelect.value,
    webModelPreferenceStatus,
    'Model choice',
  );
};

async function modelHttpFetch(url, init) {
  if (
    webModelSelect.value &&
    new URL(url, location.href).pathname === '/api/chat'
  ) {
    const library = await webModels();
    const body = JSON.parse(init.body);
    const text = await library.browserRequest(
      webModelSelect.value,
      body.messages,
      init.signal,
      {
        endpoint: relay() + '/api/web-model',
        sessionId: session?.id,
      },
    );
    return new Response(JSON.stringify({ text }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return requestLog.fetch(url, init);
}

const discoveryLabel = make('label');
const discoveryToggle = make('input');
discoveryToggle.id = 'ag-tool-discovery';
discoveryToggle.type = 'checkbox';
const discoveryPreferenceStatus = createPreferenceStatus('ag-tool-discovery-status');
try {
  discoveryToggle.checked =
    localStorage.getItem('suite-agent-tool-discovery:' + tool) === 'true';
} catch {
  showPreferenceStatus(
    discoveryPreferenceStatus,
    'Browser storage is unavailable; this discovery setting will last only for this page.',
  );
}
discoveryToggle.onchange = () => {
  savePreference(
    'suite-agent-tool-discovery:' + tool,
    String(discoveryToggle.checked),
    discoveryPreferenceStatus,
    'Tool discovery setting',
  );
};
discoveryLabel.append(
  discoveryToggle,
  document.createTextNode(
    'Progressive tool discovery · load relevant schemas on demand',
  ),
);
$('#ag-compression').parentElement.after(discoveryLabel);
discoveryLabel.after(discoveryPreferenceStatus);

const mediaContainer = make('div');
$('#ag-goal').after(mediaContainer);
const M = SuiteMultimodal;
const agentAttachments = M.mount({
  container: mediaContainer,
  id: 'ag-reference',
  label: 'Attach files',
  status: (text) => status(text),
});
const agentResponseMode = M.mode(mediaContainer, 'ag-response-modality');
const mediaHelp = make(
  'p',
  'Media output does not execute tools or change the project. Use Text / structured edits if the model returns media without a valid plan.',
);
mediaHelp.className = 'ag-note';
mediaContainer.append(mediaHelp);

const steContainer = make('div');
$('#ag-goal').after(steContainer);
const agentSTE = SuiteInputSTE.mount({
  container: steContainer,
  app: tool,
  kind: 'agent',
  id: 'ag-ste',
});

const reviewLabel = make('label');
reviewLabel.className = 'ag-row';
const reviewToggle = make('input');
reviewToggle.type = 'checkbox';
reviewToggle.id = 'ag-independent-review';
const reviewPreferenceStatus = createPreferenceStatus('ag-independent-review-status');
try {
  reviewToggle.checked =
    localStorage.getItem('suite-agent-independent-review:' + tool) === 'true';
} catch {
  showPreferenceStatus(
    reviewPreferenceStatus,
    'Browser storage is unavailable; this review setting will last only for this page.',
  );
}
reviewToggle.onchange = () => {
  savePreference(
    'suite-agent-independent-review:' + tool,
    String(reviewToggle.checked),
    reviewPreferenceStatus,
    'Independent review setting',
  );
};
reviewLabel.append(
  reviewToggle,
  document.createTextNode(
    'Independent model review before completion · extra provider call',
  ),
);
const reviewRow = $('#ag-budget').closest('.ag-row');
reviewRow.append(reviewLabel);
reviewRow.after(reviewPreferenceStatus);
let responseRecovery = null;
const recoveryPanel = make('section');
recoveryPanel.id = 'ag-response-recovery';
recoveryPanel.className = 'ag-response-recovery';
recoveryPanel.hidden = true;
recoveryPanel.setAttribute('aria-labelledby', 'ag-recovery-title');
recoveryPanel.innerHTML = `
  <h3 id="ag-recovery-title">Agent response needs attention</h3>
  <p id="ag-recovery-summary" role="status"></p>
  <p>
    The rejected reply ran no action. Earlier accepted actions and file changes
    remain saved. Recovery requests a fresh plan from the current runtime state;
    it never executes or relabels this rejected reply.
  </p>
  <pre id="ag-recovery-identifiers"></pre>
  <div class="ag-row">
    <button type="button" id="ag-recovery-retry" class="ag-primary">Retry from saved state</button>
    <button type="button" id="ag-recovery-direct">Retry without paging</button>
    <button type="button" id="ag-recovery-guidance">Add guidance</button>
    <button type="button" id="ag-recovery-new">Prepare a fresh run</button>
  </div>
  <p id="ag-recovery-runtime-help" class="ag-note" role="status" aria-live="polite" aria-atomic="true" hidden>
    Check the runtime before retrying. Your rejected response and earlier accepted work remain saved.
  </p>
  <details id="ag-recovery-details">
    <summary>Inspect rejected reply and diagnostics</summary>
    <p id="ag-recovery-error"></p>
    <pre id="ag-recovery-response"></pre>
    <button type="button" id="ag-recovery-download">Download response diagnostics</button>
  </details>
  <p>
    <a id="ag-recovery-provider" target="_blank" rel="noopener noreferrer">
      Check AI provider settings ↗
    </a>
  </p>
`;
$('#ag-status').after(recoveryPanel);
function clearResponseRecovery() {
  responseRecovery = null;
  recoveryPanel.hidden = true;
}

function showResponseRecovery(value) {
  if (!value || value.sessionId !== session?.id) return;

  responseRecovery = value;
  recoveryPanel.hidden = false;
  $('#ag-recovery-summary').textContent =
    value.code === 'agent_identity_mismatch'
      ? 'The model returned a different session ID or step number. Its reply may belong to an earlier turn, or its step has the wrong JSON type.'
      : 'The model did not return an acceptable plan after repeated correction attempts.';

  const displayIdentifier = (item) =>
    JSON.stringify(item.value) + ' (' + item.type + ')';
  $('#ag-recovery-identifiers').textContent =
    'Expected sessionId: ' +
    JSON.stringify(value.expected.sessionId) +
    ' (string)\n' +
    'Expected step: ' +
    value.expected.step +
    ' (number)\n' +
    'Received sessionId: ' +
    displayIdentifier(value.received.sessionId) +
    '\n' +
    'Received step: ' +
    displayIdentifier(value.received.step);
  $('#ag-recovery-error').textContent = value.error;

  const output = $('#ag-recovery-response');
  if (window.SuiteChatPaging) {
    SuiteChatPaging.render(output, value.response, (node, text) => {
      node.textContent = text;
    });
  } else {
    output.textContent = value.response;
  }
  $('#ag-recovery-details').open = false;

  try {
    $('#ag-recovery-provider').href = relay() + '/relay';
  } catch {
    $('#ag-recovery-provider').removeAttribute('href');
  }
  controls();
}
let refreshingContext=false,contextRefreshController=null;const refreshContext=make('button','Refresh current context & resume');refreshContext.id='ag-context-recover';refreshContext.type='button';refreshContext.hidden=true;$('#ag-cycle').after(refreshContext);
function status(text, error = false) {
  const output = $('#ag-status');
  output.classList.toggle('ag-error', error);
  output.setAttribute('role', error ? 'alert' : 'status');
  output.setAttribute('aria-live', error ? 'assertive' : 'polite');
  output.textContent = text;

  const libraryStatus = document.querySelector('#ag-library-status');
  if (!libraryStatus) return;
  libraryStatus.classList.toggle('ag-error', error);
  libraryStatus.setAttribute('role', error ? 'alert' : 'status');
  libraryStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
  libraryStatus.textContent = text;
}

const fieldErrors = new Map();
function markInvalidField(field, message) {
  fieldErrors.set(field, message);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-errormessage', 'ag-status');
  field.focus();
  status(message, true);
}

function clearInvalidField(field) {
  const message = fieldErrors.get(field);
  fieldErrors.delete(field);
  field.removeAttribute('aria-invalid');
  field.removeAttribute('aria-errormessage');
  if (message && $('#ag-status').textContent === message) status('Ready');
}

function watchInvalidField(field) {
  field.addEventListener('input', () => clearInvalidField(field));
}

function setGoalDraft(field, value) {
  field.value = value;
  clearInvalidField(field);
  return field;
}
watchInvalidField($('#ag-goal'));
async function action(fn) {
  try {
    await fn();
  } catch (error) {
    status(error?.message || String(error), true);
  }
}

function parseAcceptanceRules() {
  const field = $('#ag-acceptance-rules');
  try {
    const rules = SuiteAgentAcceptance.validate(JSON.parse(field.value));
    clearInvalidField(field);
    return rules;
  } catch (error) {
    const message =
      'Acceptance rules must be valid JSON that follows the supported schema. ' +
      (error?.message || String(error));
    markInvalidField(field, message);
    throw Error(message);
  }
}
function acceptanceRulesForNewRun(resume){return resume?session?.acceptanceRules||[]:parseAcceptanceRules();}
async function api(body, signal) {
  const response = await requestLog.fetch('/api/agent', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Architex-Request': '1',
    },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    redirect: 'error',
    signal,
  });
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw Error('The coding agent returned an invalid response. Refresh and try again.');
  }
  if (!response.ok) {
    const message = typeof data?.error === 'string'
      ? data.error
      : 'Agent runtime HTTP ' + response.status;
    throw Object.assign(Error(message), {
      rejected: response.status >= 400 && response.status < 500 && response.status !== 408,
    });
  }
  return data;
}
function relay() {
  let value = native?.getRelay?.();
  if (!value) {
    let savedRelay;
    try {
      savedRelay =
        localStorage.getItem('suite-ai-relay') ||
        (tool === 'codeiX' ? localStorage.getItem('codeix-relay') : null) ||
        localStorage.getItem('architex-relay-url-v1');
    } catch {
      throw Error(
        translate(
          'Could not read the saved AI relay from browser storage. Allow browser storage or configure the relay in the host settings.',
        ),
      );
    }
    value = savedRelay || location.origin;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error('Configure a valid AI relay URL.');
  }
  if (
    url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || !['http:', 'https:'].includes(url.protocol)
  ) throw Error('Configure a valid AI relay origin.');
  return url.origin;
}
function context() {
  if (!$('#ag-context').checked) return null;
  if (native) {
    return {
      tool,
      document: native.snapshot(),
      selection: native.selection?.() || null,
      schema: native.schema,
      instructions: native.instructions,
    };
  }
  return {
    tool,
    project: window.CodeixProject?.aiSnapshot
      ? window.CodeixProject.aiSnapshot(project)
      : copy(project),
    protocol: CodeixAgentSpec,
  };
}
const logPayloads = new WeakMap();
let logEmpty;
function deferredReceipt(value){if(value===undefined)return undefined;let formatted;return ()=>formatted??(formatted=JSON.stringify(value,null,2));}
function payloadText(value){return typeof value==='function'?value():String(value||'');}
function receiptText(pre, text) {
  if (window.SuiteChatPaging)
    SuiteChatPaging.render(pre, text, (node, value) => {
      node.textContent = value;
    });
  else pre.textContent = text;
}
function lazyReceipt(details, pre, text) {
  let rendered = false;
  details.addEventListener("toggle", () => {
    if (details.open && !rendered) {
      receiptText(pre, payloadText(text));
      rendered = true;
    }
  });
}
function log(event) {
  if (event.kind === "action" && !event.action)
    event = { ...event, action: event.value };
  const target = $("#ag-log"),
    follow = target.scrollHeight - target.scrollTop - target.clientHeight < 80;
  const row = make("div");
  row.className = "ag-event";
  row.dataset.kind = event.kind;
  if (event.kind === "protocol_error")
    row.dataset.reviewStep = event.value?.step;
  const label =
    event.kind==='user'&&event.value?.status==='model_collaboration_round'?'Model discussion':
    event.kind === "assistant" && event.value?.status === "media_response"
      ? "Model media response"
      : event.kind === "independent_review"
        ? "Independent review"
        : event.kind === "assistant"
          ? "Plan · step " + event.value.step
          : event.kind === "action"
            ? "Act · " + event.action.tool
            : event.kind === "observation"
              ? "Observation"
              : event.kind === "sense"
                ? "Sense / plan"
                : event.kind === "review"
                  ? "Observe / adapt"
                  : event.kind === "protocol_error"
                    ? "Response review"
                    : event.kind === "turn"
                      ? "Planning checkpoint · step " + event.value.step
                      : event.kind;
  row.append(make("strong", label));
  if (event.kind === "assistant" && event.value?.status === "media_response") {
    M.render(row, event.value.media, {
      onReference: agentAttachments.add,
      status: (text) => status(text),
    });
    if (event.value.incomplete) {
      const details = make("details"),
        pre = make("pre");
      details.append(make("summary", "Partial response · not executed"));
      logPayloads.set(row, event.value.partialText || "");
      lazyReceipt(details, pre, event.value.partialText || "");
      details.append(pre);
      row.append(details);
    }
    target.append(row);
    filterLogRow(row);
    updateLogEmpty();
    if (follow) target.scrollTop = target.scrollHeight;
    return;
  }
  let text =
    event.message || (event.kind === "user" ? event.value?.text : "") || "";
  if(event.kind==='user'&&event.value?.status==='model_collaboration_round'){row.append(make('p',event.value.text,'ag-receipt-summary'));text=event.value.text+'\n'+JSON.stringify({reason:event.value.reason,discussion:event.value.discussion,failures:event.value.failures,skipped:event.value.skipped},null,2);}
  else if (event.kind === "independent_review") {
    text =
      (event.value?.verdict || "review") +
      " · " +
      (event.value?.summary || event.message || "") +
      "\n" +
      (event.value?.findings || [])
        .map(
          (f) =>
            f.severity +
            ": " +
            (f.path || "") +
            (f.line ? ":" + f.line : "") +
            " " +
            f.message +
            (f.evidenceIds?.length
              ? " [evidence: " + f.evidenceIds.join(", ") + "]"
              : ""),
        )
        .join("\n");
  } else if (event.kind === "completion") {
    text =
      (event.value?.outcome || "complete") +
      " · " +
      (event.value?.summary || "") +
      "\n" +
      (event.value?.verification || []).join("\n");
  } else if (event.kind === "assistant") {
    text = event.value.plan;
    if (event.value.expectation)
      text += "\nExpected observation: " + event.value.expectation;
    if (event.value.reflection)
      text +=
        "\nObserved: " +
        event.value.reflection.observation +
        "\nAdjustment: " +
        event.value.reflection.adjustment +
        (event.value.reflection.evidenceIds?.length
          ? "\nEvidence: " + event.value.reflection.evidenceIds.join(", ")
          : "");
    if (event.value.status === "ask")
      text += "\nQuestion: " + event.value.question;
    if (event.value.status === "done") text += "\n" + event.value.summary;
  } else if (event.kind === "turn")
    text = "Planning step reserved. This does not imply a tool executed.";
  else if (event.kind === "protocol_error")
    text = event.value?.error || "Agent response needs correction.";
  else if (event.kind === "action")
    text = deferredReceipt({args:event.action.args,...(event.action.checks?{checks:event.action.checks}:{})});
  else if (event.kind === "observation")
    text = deferredReceipt(event.checks?{result:event.result,checks:event.checks}:event.result||event.error||event.value);
  if (text) {
    const pre = make("pre");
    logPayloads.set(row, text);
    if (
      ["action", "observation", "turn", "projectInstructions"].includes(
        event.kind,
      ) ||
      typeof text === "function" || String(text).length > 700
    ) {
      if (event.kind === "action")
        row.append(
          make(
            "p",
            event.action.tool +
              (event.action.args?.path ? " · " + event.action.args.path : ""),
            "ag-receipt-summary",
          ),
        );
      if (event.kind === "observation") {
        const receipt = event.value || event,
          result = receipt.result || {},
          failed =
            receipt.ok === false ||
            receipt.checks?.passed === false ||
            result.timedOut ||
            result.cancelled ||
            (Number.isInteger(result.exitCode) && result.exitCode !== 0);
        row.classList.toggle("ag-receipt-failed", !!failed);
        row.append(
          make(
            "p",
            (receipt.tool || "Tool") +
              " · " +
              (failed ? "needs attention" : "observed") +
              (Number.isInteger(result.exitCode)
                ? " · exit " + result.exitCode
                : "") +
              (result.timedOut ? " · timed out" : "") +
              (result.cancelled ? " · cancelled" : ""),
            "ag-receipt-summary",
          ),
        );
      }
      const detail = make("details"),
        summary = make("summary", "Inspect " + label.toLowerCase());
      detail.append(summary, pre);
      lazyReceipt(detail, pre, text);
      row.append(detail);
    } else {
      receiptText(pre, String(text));
      row.append(pre);
    }
  }
  $("#ag-log").append(row);
  filterLogRow(row);
  updateLogEmpty();
  if (follow) $("#ag-log").scrollTop = $("#ag-log").scrollHeight;
}
function resolveResponseReviews(events) {
  const latestReviewedStep = events.reduce((latest, event) => {
    const isAssistantResponse =
      event.kind === 'assistant' &&
      ['act', 'ask', 'done'].includes(event.value?.status) &&
      Number.isInteger(event.value.step);
    return isAssistantResponse
      ? Math.max(latest, event.value.step)
      : latest;
  }, 0);

  const reviewRows = $('#ag-log').querySelectorAll(
    '[data-kind="protocol_error"][data-review-step]',
  );
  for (const row of reviewRows) {
    const step = Number(row.dataset.reviewStep);
    if (
      !Number.isInteger(step) ||
      step >= latestReviewedStep ||
      row.classList.contains('ag-resolved-review')
    ) {
      continue;
    }

    row.classList.add('ag-resolved-review');
    const heading = row.querySelector('strong');
    heading.textContent = 'Response review · resolved';
    heading.after(
      make(
        'p',
        'A later planning response was accepted. This earlier feedback is retained for reference.',
      ),
    );

    let details = row.querySelector('details');
    if (!details) {
      details = make('details');
      details.append(make('summary', 'Original response feedback'));
      const response = row.querySelector('pre');
      if (response) details.append(response);
      row.append(details);
    }
    details.open = false;
  }
}

const completionPanel = make('section');
completionPanel.id = 'ag-completion';
completionPanel.className = 'ag-details';
completionPanel.hidden = true;
completionPanel.setAttribute('aria-live', 'polite');

const completionTitle = make('h3');
const completionText = make('p');
const completionTasks = make('ul');
const completionActions = make('div');
completionActions.className = 'ag-row';

const completionFollowUp = make(
  'button',
  'Prepare verification / remaining-work follow-up',
);
completionFollowUp.id = 'ag-completion-followup';
completionFollowUp.type = 'button';

function buildCompletionFollowUp(value, currentGoal) {
  const remainingTasks = value.remaining
    .map(task => '- ' + task.title + ' (' + task.status + ')')
    .join('\n') || '- Inspect the reported limitations and complete verification.';
  const continuation =
    'Continue this existing run using the current project and recorded results. ' +
    'Preserve completed work and inspect current content before editing. ' +
    'Resolve these remaining tasks and verify meaningful outcomes:\n' +
    remainingTasks;
  const verification =
    'Use available validation tools or permitted commands. If a check cannot run, ' +
    'explain the exact blocker and ask for the missing input. Do not mark unverified ' +
    'tasks done or apply unreviewed proposals.';

  return [
    currentGoal.trim(),
    continuation,
    'Previous result: ' + value.summary,
    verification,
  ].filter(Boolean).join('\n\n');
}

completionFollowUp.onclick = () => {
  if (running || refreshingContext) return;
  const value = SuiteCodingAgentLoop.completionState(taskEvents);
  if (!value?.needsFollowUp) return;

  const input = $('#ag-goal');
  input.value = buildCompletionFollowUp(value, input.value);
  input.focus();
  status('Follow-up prepared. Review the instructions, then use Resume / send follow-up to continue this run.');
};

const completionResults = make('button', 'Review files & results');
completionResults.id = 'ag-completion-results';
completionResults.type = 'button';
completionResults.onclick = () => openLibrary('results');
completionActions.append(completionFollowUp, completionResults);
completionPanel.append(
  completionTitle,
  completionText,
  completionTasks,
  completionActions,
);
$('#ag-status').after(completionPanel);

function renderCompletion(events) {
  const value = SuiteCodingAgentLoop.completionState(events);
  completionPanel.hidden = running || !value;
  if (!value) return;

  completionPanel.dataset.outcome = value.outcome;
  completionTitle.textContent = value.title;
  completionText.textContent = value.summary;
  completionTasks.replaceChildren(
    ...value.remaining.map(task => make('li', task.status + ' · ' + task.title)),
  );
  completionFollowUp.hidden = !value.needsFollowUp;
}
const failureDialog = make('dialog');
failureDialog.id = 'ag-failures-dialog';
failureDialog.setAttribute('aria-labelledby', 'ag-failures-title');
failureDialog.innerHTML = `
  <div class="ag-head">
    <h2 id="ag-failures-title">Recorded failures</h2>
    <button type="button" id="ag-failures-close" aria-label="Close recorded failures">×</button>
  </div>
  <p id="ag-failures-summary"></p>
  <p>All recorded failures in this session, including earlier failures followed by successful retries. This view does not execute or retry actions. Refresh to include new events.</p>
  <button type="button" id="ag-failures-refresh">Refresh failures</button>
  <div id="ag-failures-list"></div>
`;
document.body.append(failureDialog);
failureDialog.addEventListener('keydown', event => event.stopPropagation());
failureDialog.querySelector('#ag-failures-close').onclick = () => failureDialog.close();
failureDialog.addEventListener('close', () => {
  const target = $('#ag-tool-errors');
  const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (target?.isConnected && (!topDialog || topDialog.contains(target))) {
    target.focus({ preventScroll: true });
  }
});

function createFailureRecord(failure) {
  const row = make('section');
  row.className = 'ag-failure-record';
  row.append(
    make('h3', failure.tool + ' · ' + failure.kind + ' · event ' + failure.index),
    make('p', failure.message),
  );
  if (failure.time) row.append(make('small', failure.time));
  if (failure.callId) {
    const retainedJob = failure.jobId
      ? ' · Retained output job: ' + failure.jobId
      : '';
    row.append(make('p', 'Call: ' + failure.callId + retainedJob));
  }

  const details = make('details');
  const summary = make('summary', 'Request and recorded response');
  const response = make('pre');
  let rendered = false;
  details.append(summary, response);
  details.ontoggle = () => {
    if (!details.open || rendered) return;
    receiptText(
      response,
      JSON.stringify(
        { action: failure.action || null, response: failure.value },
        null,
        2,
      ),
    );
    rendered = true;
  };
  row.append(details);
  return row;
}

function renderFailures(events = taskEvents || []) {
  const failures = SuiteCodingAgentLoop.failureRecords(events);
  const summary = failureDialog.querySelector('#ag-failures-summary');
  summary.textContent =
    failures.length +
    ' failure record' +
    (failures.length === 1 ? '' : 's') +
    ' · Session ' +
    (session?.id || 'not loaded');

  const list = failureDialog.querySelector('#ag-failures-list');
  list.replaceChildren();
  if (!failures.length) {
    list.append(make('p', 'No failures recorded in this session.'));
    return;
  }
  for (const failure of failures) list.append(createFailureRecord(failure));
}
async function refreshFailures() {
  const id = session?.id;
  const button = failureDialog.querySelector('#ag-failures-refresh');
  const refreshHadFocus = document.activeElement === button;
  button.disabled = true;

  try {
    if (id) {
      const saved = await api({ op: 'session', session: id });
      if (session?.id !== id) return;
      renderFailures(saved.events || []);
    } else {
      renderFailures();
    }
  } catch (error) {
    failureDialog.querySelector('#ag-failures-summary').textContent =
      'Could not refresh: ' + readableError(error) +
      '. Displaying the last available failure snapshot.';
  } finally {
    button.disabled = false;
    if (
      refreshHadFocus &&
      failureDialog.open &&
      document.activeElement === document.body
    ) {
      button.focus({ preventScroll: true });
    }
  }
}
failureDialog.querySelector('#ag-failures-refresh').onclick = () => {
  void refreshFailures();
};

function openFailures() {
  renderFailures();
  if (!failureDialog.open) failureDialog.showModal();
  failureDialog.querySelector('#ag-failures-close').focus();
  void refreshFailures();
}
function taskMatchesFilter(task, filter) {
  if (filter === 'remaining') return task.status !== 'done';
  if (filter === 'active') {
    return task.status === 'in_progress' || task.status === 'blocked';
  }
  return true;
}

function renderTaskSummary(tasks) {
  const completed = tasks.filter((task) => task.status === 'done').length;
  const activeTasks = tasks.filter((task) => task.status === 'in_progress');
  const blockedTasks = tasks.filter((task) => task.status === 'blocked');
  const pending = tasks.filter((task) => task.status === 'pending').length;
  const blocked = blockedTasks.length;
  const filter = $('#ag-task-filter')?.value || 'all';
  const visibleCount = tasks.filter((task) => taskMatchesFilter(task, filter)).length;
  const taskSummary = tasks.length
    ? [
        translate(
          'Tasks: {completed} complete; {active} in progress; {pending} pending; {blocked} blocked.',
          {
            completed: formatNumber(completed),
            active: formatNumber(activeTasks.length),
            pending: formatNumber(pending),
            blocked: formatNumber(blocked),
          },
        ),
        activeTasks[0] &&
          translate('Current task: {title}', { title: activeTasks[0].title }),
        blockedTasks[0] &&
          translate('Blocked task: {title}', { title: blockedTasks[0].title }),
        translate(
          filter === 'remaining'
            ? 'Showing {count} remaining tasks.'
            : filter === 'active'
              ? 'Showing {count} active or blocked tasks.'
              : 'Showing all {count} tasks.',
          { count: formatNumber(visibleCount) },
        ),
      ]
        .filter(Boolean)
        .join(' · ')
    : translate('No checklist yet');
  const taskCount = $('#ag-task-count');
  if (taskCount && taskCount.textContent !== taskSummary) {
    taskCount.textContent = taskSummary;
  }

  const taskMeter = $('#ag-task-meter');
  if (taskMeter) {
    taskMeter.setAttribute(
      'aria-valuetext',
      tasks.length
        ? translate(
            '{completed} of {total} tasks complete; {active} in progress; {blocked} blocked.',
            {
              completed: formatNumber(completed),
              total: formatNumber(tasks.length),
              active: formatNumber(activeTasks.length),
              blocked: formatNumber(blocked),
            },
          )
        : translate('No tasks yet'),
    );
  }
}

function renderTaskList(tasks) {
  const taskList = $('#ag-tasks');
  taskList.replaceChildren();
  const filter = $('#ag-task-filter').value;
  const statusLabels = {
    done: 'Complete',
    in_progress: 'In progress',
    pending: 'Pending',
    blocked: 'Blocked',
  };
  for (const task of tasks.filter((item) => taskMatchesFilter(item, filter))) {
    const row = make('li');
    row.dataset.status = task.status;
    row.append(
      make('strong', translate(statusLabels[task.status] || task.status) + ' · '),
      make('span', task.title),
    );
    if (task.dependsOn?.length) {
      row.append(
        make(
          'small',
          ' · ' + translate('Depends on: {tasks}', { tasks: task.dependsOn.join(', ') }),
        ),
      );
    }
    taskList.append(row);
  }
  if (!tasks.length) {
    taskList.append(make('li', translate('The agent has not supplied a task checklist yet.')));
  } else if (!taskList.children.length) {
    taskList.append(make('li', translate('No tasks match this filter.')));
  }
}

function progress(events = state?.events || session?.events || []) {
  renderCompletion(events);
  renderFailureRecovery(events);
  resolveResponseReviews(events);
  taskEvents = events;

  const acceptance = SuiteAgentAcceptance.evaluate(session?.acceptanceRules || [], events);
  const acceptanceList = $('#ag-acceptance-results');
  acceptanceList.replaceChildren();
  for (const result of acceptance.results) {
    const row = make(
      'li',
      result.title + ' · ' + result.status + (result.callId ? ' · ' + result.callId : ''),
    );
    row.dataset.status = result.status;
    acceptanceList.append(row);
  }
  $('#ag-acceptance-status').textContent = acceptance.results.length
    ? acceptance.passed
      ? 'All run acceptance checks passed.'
      : 'Run acceptance checks remain unmet.'
    : 'No run acceptance rules configured.';

  const question = SuiteAgentWorkflows.openQuestion(events);
  $('#ag-question').hidden = !question;
  $('#ag-question-text').textContent = question?.text || '';
  if (question) {
    const isCycle = /cycle of \d+ actions repeated|same action returned the same result/i.test(
      question.text,
    );
    const resolveButton = $('#ag-question-resolve');
    if (resolveButton) {
      resolveButton.textContent = isCycle ? 'Break cycle & change approach' : 'Apply default resolution';
      resolveButton.title = SuiteAgentWorkflows.defaultResolution(question.text) || '';
    }
  }

  const tasks =
    [...events].reverse().find((event) => event.kind === 'assistant' && Array.isArray(event.value?.tasks))
      ?.value.tasks || [];
  const taskList = $('#ag-tasks');
  taskList.hidden = !tasks.length;
  $('#ag-progress').querySelector('h3').hidden = !tasks.length;
  $('#ag-progress').querySelector('.ag-task-tools').hidden = !tasks.length;
  const completed = tasks.filter((task) => task.status === 'done').length;
  renderTaskSummary(tasks);
  $('#ag-task-meter').max = Math.max(1, tasks.length);
  $('#ag-task-meter').value = completed;
  $('#ag-task-export').disabled = !tasks.length;
  $('#ag-task-draft').disabled = !tasks.some((task) => task.status !== 'done');

  renderTaskList(tasks);

  let graphNote = '';
  try {
    const graph = SuiteAgentPlanning.analyze(tasks);
    if (graph.tasks.some((task) => task.dependsOn?.length)) {
      graphNote = ' Ready tasks: ' + (graph.ready.join(', ') || 'none') + '.';
    }
  } catch (error) {
    graphNote = ' Task graph: ' + readableError(error);
  }

  const brief = SuiteCodingAgentLoop.workingBrief({
    id: session?.id,
    events,
    tools: health?.tools || [],
  });
  const briefSummary = $('#ag-brief-summary');
  if (briefSummary) {
    briefSummary.textContent =
      'Working brief: ' +
      brief.changedFileCount +
      ' touched workspace files' +
      (brief.verificationPending ? ' · verification after edits pending' : '') +
      (brief.requiredOutputReviews
        ? ' · ' + brief.requiredOutputReviews + ' retained output streams require review before completion'
        : brief.suggestedInspections.length
          ? ' · command output available for inspection'
          : '') +
      '.' +
      graphNote;
  }

  const cycle = SuiteCodingAgentLoop.assess(events);
  refreshContext.hidden = !cycle.contextRecovery;
  $('#ag-cycle').textContent =
    'Cycle: ' +
    cycle.phase +
    ' · ' +
    cycle.recommendation +
    (cycle.needsVerification ? ' Verification after edits is pending.' : '') +
    (cycle.checksPassed === false ? ' Action checks remain failed.' : '');
  $('#ag-cycle').dataset.phase = cycle.phase;

  const evidence = SuiteCodingAgentLoop.evidenceSummary(events);
  const evidenceNode = $('#ag-evidence');
  const errorLabel = evidence.toolFailures + ' tool errors';
  const errorAt = evidence.text.indexOf(errorLabel);
  const errorsButton = make('button', errorLabel);
  errorsButton.type = 'button';
  errorsButton.id = 'ag-tool-errors';
  errorsButton.setAttribute('aria-haspopup', 'dialog');
  errorsButton.title = 'Show all recorded failures in this session';
  errorsButton.onclick = openFailures;
  evidenceNode.replaceChildren(
    document.createTextNode(evidence.text.slice(0, errorAt)),
    errorsButton,
    document.createTextNode(evidence.text.slice(errorAt + errorLabel.length)),
  );
  evidenceNode.classList.toggle('ag-error', evidence.attention);
  if (SuiteCodingAgentLoop.followUpEvidence({ id: session?.id, events }).pending) {
    evidenceNode.append(document.createTextNode(' · Follow-up needs fresh workspace evidence'));
  }
}
function controls() {
  const working = running || refreshingContext;
  updateMosaicControls(working);
  const mode = document.querySelector('#ag-task-mode');
  if (mode) mode.disabled = working;
  const connectButton = document.getElementById('ag-connect');
  if (connectButton) {
    connectButton.disabled = working || sessionLoading;
    connectButton.title = sessionLoading
      ? 'Wait for the current session load to finish before checking the runtime.'
      : working ? 'Stop the active agent operation before checking the runtime.' : '';
  }
  const specificationButton = document.getElementById('ag-specification');
  if (specificationButton) {
    specificationButton.disabled = working || sessionLoading;
    specificationButton.title = working || sessionLoading
      ? 'Wait for the current agent or session operation to finish before creating a specification.'
      : '';
  }
  const terminalBusy = working || sessionLoading;
  for (const id of [
    'ag-terminal-command', 'ag-terminal-cwd', 'ag-terminal-args',
    'ag-terminal-stdin', 'ag-terminal-timeout',
  ]) {
    const field = document.getElementById(id);
    if (field) field.disabled = terminalBusy;
  }
  const terminalCommand = document.getElementById('ag-terminal-command');
  const terminalRun = document.getElementById('ag-terminal-run');
  if (terminalRun) {
    const runtimeReady = hasAllowedCommands();
    const sessionReady = session?.allowCommands;
    const commandReady = !!terminalCommand?.value;
    terminalRun.disabled = terminalBusy || !runtimeReady || !sessionReady || !commandReady;
    terminalRun.title = terminalBusy
      ? 'Wait for the current agent or session operation to finish.'
      : !runtimeReady
        ? 'Connect to a runtime with an executable allowlist first.'
        : !sessionReady
          ? 'Start or load a command-enabled session first.'
          : !commandReady
            ? 'Select an allowed executable first.'
            : '';
  }
  const compressButton = document.getElementById('ag-compress-now');
  if (compressButton) {
    const hasEvents = compressionEvents().length > 0;
    compressButton.disabled = working || sessionLoading || !hasEvents;
    compressButton.title = working || sessionLoading
      ? 'Wait for the current agent or session operation to finish before compressing.'
      : hasEvents ? '' : 'Load a session with conversation events first.';
  }
  const profilePicker = document.getElementById('ag-profile');
  if (profilePicker) profilePicker.disabled = working;
  const profileApplyButton = document.getElementById('ag-prof-apply');
  if (profileApplyButton) profileApplyButton.disabled = working;
  const profileList = document.getElementById('ag-prof-list');
  const profileDeleteButton = document.getElementById('ag-prof-del');
  if (profileDeleteButton) {
    profileDeleteButton.disabled = agentProfiles.length <= 1 ||
      working && profileList?.value === activeProfileId;
  }
  if (working) completionPanel.hidden = true;
  document.getElementById('ag-failure-draft')?.toggleAttribute('disabled', working);
  refreshContext.disabled =
    working || !session?.allowProjectContext || session.tool !== tool || !$('#ag-context').checked;
  refreshContext.title = running
    ? 'Stop the active run before refreshing context.'
    : !session?.allowProjectContext
      ? 'Start a new run with app context enabled.'
      : 'Archive current app context and replan; historical snapshots are not replaced.';

  for (const id of [
    'ag-recovery-retry', 'ag-recovery-direct', 'ag-recovery-guidance',
    'ag-recovery-new', 'ag-recovery-download',
  ]) {
    $('#' + id).disabled =
      working || !responseRecovery || responseRecovery.sessionId !== session?.id ||
      (id === 'ag-recovery-retry' || id === 'ag-recovery-direct') && !health?.enabled;
  }
  const recoveryRuntimeUnavailable = !health?.enabled;
  const recoveryRuntimeHelp = $('#ag-recovery-runtime-help');
  recoveryRuntimeHelp.hidden = !recoveryRuntimeUnavailable;
  for (const id of ['ag-recovery-retry', 'ag-recovery-direct']) {
    const button = $('#' + id);
    if (recoveryRuntimeUnavailable)
      button.setAttribute('aria-describedby', recoveryRuntimeHelp.id);
    else button.removeAttribute('aria-describedby');
  }
  $('#ag-recovery-title').textContent = running
    ? 'Replanning from saved state'
    : 'Agent response needs attention';
  recoveryPanel.setAttribute('aria-busy', String(running));

  for (const id of [
    'ag-web-model', 'ag-response-modality', 'ag-reference-attach',
    'ag-reference-files', 'ag-start', 'ag-load', 'ag-edits',
    'ag-commands', 'ag-context', 'ag-independent-review', 'ag-project-apply',
    'ag-compression', 'ag-tool-discovery', 'ag-paging-mode', 'ag-paging-input',
    'ag-paging-output', 'ag-paging-batch', 'ag-budget', 'ag-script-save',
    'ag-script-delete', 'ag-library-refresh', 'ag-refresh', 'ag-acceptance-rules',
    'ag-acceptance-example', 'ag-acceptance-import', 'ag-apply-files',
    'ag-review-files',
  ]) $('#' + id).disabled = working;
  $('#ag-commands').disabled =
    working ||
    !hasAllowedCommands();

  for (const id of ['ag-paging-input', 'ag-paging-output', 'ag-paging-batch']) {
    $('#' + id).disabled = working || $('#ag-paging-mode').value === 'shared';
  }
  for (const id of [
    'ag-script-path', 'ag-script-editor', 'ag-script-save', 'ag-script-delete',
    'ag-library-refresh', 'ag-refresh',
  ]) $('#' + id).disabled = working || scriptWorking || scriptLoading || sessionLoading;
  $('#ag-script-editor').closest('details').setAttribute(
    'aria-busy', String(scriptWorking || scriptLoading || sessionLoading),
  );
  for (const button of $('#ag-scripts').querySelectorAll('button')) {
    button.disabled = working || scriptWorking || sessionLoading;
  }
  const sessionSelect = $('#ag-sessions');
  const hasSavedSessions = [...sessionSelect.options].some((option) => option.value);
  const cannotLoadSession =
    working ||
    packaging ||
    scriptWorking ||
    scriptLoading ||
    sessionLoading ||
    memorySaving ||
    !health?.enabled ||
    !sessionSelect.value;
  sessionSelect.disabled =
    working || packaging || scriptWorking || scriptLoading || sessionLoading || memorySaving ||
    !health?.enabled;
  $('#ag-load').disabled = cannotLoadSession;
  $('#ag-load').title = '';
  if (working || packaging || scriptWorking || scriptLoading || memorySaving) {
    $('#ag-load').title = 'Wait for the current agent operation to finish before loading a saved session.';
  } else if (sessionLoading) {
    $('#ag-load').title = 'Wait for the current session load to finish.';
  } else if (!health?.enabled) {
    $('#ag-load').title = 'Check that the coding agent runtime is available first.';
  } else if (!hasSavedSessions) {
    $('#ag-load').title = 'No saved sessions are available yet.';
  } else if (!sessionSelect.value) {
    $('#ag-load').title = 'Select a saved session first.';
  }
  const downloadButton = $('#ag-download');
  downloadButton.disabled = !session || sessionLoading || downloadLoading;
  downloadButton.textContent = downloadLoading ? 'Preparing run log…' : 'Download run log';
  downloadButton.setAttribute('aria-busy', String(downloadLoading));
  downloadButton.title = downloadLoading
    ? 'Preparing the run log for download.'
    : sessionLoading
    ? 'Wait for session loading to finish before downloading the run log.'
    : session ? '' : 'Load or start a session before downloading its run log.';
  $('#ag-package').disabled = !session || sessionLoading || packaging;
  $('#ag-package').title = packaging
    ? 'Wait for the result ZIP to finish preparing.'
    : sessionLoading
    ? 'Wait for session loading to finish before preparing a result ZIP.'
    : session ? '' : 'Load or start a session before preparing a result ZIP.';
  $('#ag-start').disabled = working || packaging || scriptWorking || scriptLoading || sessionLoading || memorySaving || !health?.enabled;
  $('#ag-start').title = working || packaging || scriptWorking || scriptLoading || sessionLoading || memorySaving
    ? 'Wait for the current agent operation to finish before starting a run.'
    : health?.enabled
      ? ''
      : 'Check that the coding agent runtime is available before starting a run.';
  $('#ag-resume').disabled =
    working || packaging || scriptWorking || scriptLoading || sessionLoading || memorySaving ||
    !health?.enabled || !session;
  $('#ag-resume').title = working || packaging || scriptWorking || scriptLoading || memorySaving
    ? 'Wait for the current agent operation to finish before resuming.'
    : sessionLoading
      ? 'Wait for session loading to finish before resuming.'
      : !health?.enabled
        ? 'Check that the coding agent runtime is available before resuming.'
        : '';
  $('#ag-memory-note').disabled = working || memorySaving || sessionLoading;
  $('#ag-memory-save').disabled =
    working || memorySaving || sessionLoading || !health?.enabled || !session;
  $('#ag-memory-save').title = working || sessionLoading || memorySaving
    ? 'Wait for the current agent, session, or memory operation to finish.'
    : !health?.enabled
      ? 'Check the runtime before saving working memory.'
      : session ? '' : 'Load a session before saving working memory.';
  for (const id of ['ag-memory-query', 'ag-memory-search', 'ag-skill-query', 'ag-skill-search', 'ag-skill-next']) {
    $('#' + id).disabled = working || sessionLoading;
  }
  $('#ag-memory-search').disabled =
    working || sessionLoading || memorySaving || !health?.enabled || !session;
  $('#ag-memory-search').title = working || sessionLoading || memorySaving
    ? 'Wait for the current agent, session, or memory operation to finish.'
    : !health?.enabled
      ? 'Check the runtime before searching working memory.'
      : session ? '' : 'Load a session to search its working memory.';
  $('#ag-project-undo').disabled = working || !projectBridge?.canUndo();
  $('#ag-resume').hidden = !session;
  $('#ag-steer').hidden = !running || manualCommandRunning;
  $('#ag-pause').hidden = !running || manualCommandRunning;
  $('#ag-stop').hidden = !working;
  $('#ag-stop').disabled = !working;
  $('#ag-stop').textContent = manualCommandRunning
    ? translate('Stop command')
    : refreshingContext && !running
      ? translate('Stop context refresh')
      : translate('Stop agent');
  $('#ag-pause').disabled = !running || !loopActive || pausePending || !!continueRun;
  $('#ag-steer').disabled = !running || !loopActive || !session;

  const pages = state?.lastPagingSession || state?.lastRecoverySession;
  const recoverButton = $('#ag-page-recover');
  if (recoverButton) {
    recoverButton.hidden =
      running || !pages || pages.complete ||
      (pages.takenOver && state?.status === 'complete') ||
      !window.SuiteChatPaging?.partial(pages);
  }
}

function compressionEvents() {
  const matchingState = state && (!session || state.id === session.id) ? state : null;
  if (matchingState?.events?.length) return matchingState.events;
  if (session?.events?.length) return session.events;
  return matchingState?.events || session?.events || [];
}

function hasAllowedCommands() {
  return !!health?.enabled && Array.isArray(health.commands) && health.commands.length > 0;
}
$('#ag-sessions').addEventListener('change', controls);

function updateMosaicControls(working = running || refreshingContext) {
  const toggle = document.getElementById('ag-mosaic-enabled');
  if (!toggle) return;
  toggle.disabled = working;
  for (const role of ['plan', 'code', 'review']) {
    const select = document.getElementById('ag-mosaic-' + role);
    if (select) select.disabled = working || mosaicProfiles.length === 0;
  }
  const budget = document.getElementById('ag-mosaic-budget');
  if (budget) budget.disabled = working;
  const refresh = document.getElementById('ag-mosaic-refresh');
  if (refresh) refresh.disabled = working;
}

async function loadModelPolicies(signal) {
  mosaicProfileStatus.textContent = 'Loading saved model profiles…';
  try {
    const response = await requestLog.fetch(relay() + '/api/health', {
      credentials: 'omit',
      headers: { 'X-Architex-Request': '1' },
      signal,
    });
    if (!response.ok) throw Error('Cannot load relay model policy.');
    const value = await response.json();
    relayHandoff = value.agentHandoff || { mode: 'off' };
    relayCollaboration = value.agentCollaboration || { mode: 'off' };
    mosaicProfiles = value.modelProfiles || [];
    updateMosaicProfiles();
    updateMosaicControls();
  } catch (error) {
    mosaicProfileStatus.textContent = 'Could not load saved model profiles. Check the relay connection and try again.';
    throw error;
  }
}

async function connect() {
  health = null;
  accessStatus();
  $('#ag-runtime').textContent = 'Checking runtime…';
  const sessionSelect = $('#ag-sessions');
  const checking = make('option', 'Checking runtime…');
  checking.value = '';
  sessionSelect.replaceChildren(checking);
  controls();

  try {
    let response;
    try {
      response = await requestLog.fetch('/api/agent/health', {
        headers: { 'X-Architex-Request': '1' },
        credentials: 'same-origin',
      });
    } catch {
      throw Error('Could not reach the agent runtime. Check the relay connection and retry.');
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw Error('The agent runtime returned an invalid health response.');
    }
    if (!response.ok) throw Error(data.error || 'Runtime unavailable');

    const commands = Array.isArray(data.commands) ? data.commands : [];
    await loadModelPolicies();
    $('#ag-terminal-command').replaceChildren();
    for (const name of commands) {
      const option = make('option', name);
      option.value = name;
      $('#ag-terminal-command').append(option);
    }

    let modelRole = $('#ag-model-role');
    if (!modelRole) {
      modelRole = make('p');
      modelRole.id = 'ag-model-role';
      modelRole.setAttribute('role', 'status');
      $('#ag-runtime').after(modelRole);
    }
    modelRole.textContent = 'Primary model · handoff ' + (relayHandoff.mode || 'off');
    if (!$('#ag-collaboration-status')) {
      const label = make('p');
      label.id = 'ag-collaboration-status';
      label.setAttribute('role', 'status');
      $('#ag-model-role').after(label);
    }
    $('#ag-collaboration-status').textContent =
      'Model collaboration: ' + (relayCollaboration.mode || 'off') +
      (relayCollaboration.members?.length
        ? ' · ' + relayCollaboration.members.length +
          ' configured peers · up to ' + relayCollaboration.maxConsultations +
          ' calls per discussion'
        : '');
    $('#ag-runtime').textContent = data.enabled
      ? 'Workspace: ' + data.workspace +
        ' · Commands: ' + (commands.join(', ') || 'disabled') +
        ' · Code navigation: ' +
          (data.navigation?.javascriptTypescript || 'not reported') +
        ' · Memory: ' +
          (data.memory?.semantic
            ? 'learned semantic embeddings'
            : data.memory?.model || 'lexical')
      : 'Runtime disabled. Start: python3 server/server.py --agent-workspace /path/to/project --agent-allow-command python3 (repeat for node, git or other required tools).';
    const sessionSelect = $('#ag-sessions');
    sessionSelect.replaceChildren();
    if (data.enabled) {
      const values = await api({ op: 'list' });
      const sessions = Array.isArray(values.sessions) ? values.sessions : [];
      const emptyLabel = sessions.length ? 'Saved sessions…' : 'No saved sessions yet';
      const placeholder = make('option', emptyLabel);
      placeholder.value = '';
      sessionSelect.append(placeholder);
      for (const saved of sessions) {
        const createdAt = Date.parse(saved.createdAt);
        const dateLabel = Number.isFinite(createdAt)
          ? new Date(createdAt).toLocaleString()
          : 'Unknown date';
        const goal = typeof saved.goal === 'string' ? saved.goal : '(no goal recorded)';
        const option = make(
          'option',
          dateLabel + ' · ' + saved.status + ' · ' + goal.slice(0, 70),
        );
        option.value = saved.id;
        sessionSelect.append(option);
      }
    } else {
      const placeholder = make('option', 'Runtime disabled');
      placeholder.value = '';
      sessionSelect.append(placeholder);
    }

    health = data;
    accessStatus();
    controls();
    return data;
  } catch (error) {
    health = null;
    accessStatus();
    const unavailable = make('option', 'Runtime unavailable');
    unavailable.value = '';
    sessionSelect.replaceChildren(unavailable);
    $('#ag-runtime').textContent =
      'Runtime check failed. ' + (error?.message || String(error));
    controls();
    throw error;
  }
}
async function open() {
  if (!running) {
    const draft = document.querySelector(
      tool === 'codeiX' ? '#prompt' : '#sai-prompt',
    )?.value;
    const goalField = $('#ag-goal');
    if (draft?.trim() && !goalField.value.trim()) setGoalDraft(goalField, draft);
  }
  selectTab('coding');
  if (!health) await action(connect);
}
async function fullText(path, sessionId = session?.id) {
  let offset = 0;
  let text = '';
  let hash;
  for (;;) {
    const value = await api({ op: 'file', session: sessionId, path, offset, limit: 64000 });
    text += value.text;
    hash = value.hash;
    if (value.done) return { text, hash };
    if (value.nextOffset <= offset) throw Error('File page did not advance.');
    offset = value.nextOffset;
  }
}
async function fullScript(path, sessionId = session?.id) {
  let text = '', offset = 0;
  for (;;) {
    const value = await api({
      op: 'script_read', session: sessionId, path, offset, limit: 64000,
    });
    text += value.text;
    if (value.done) return text;
    if (value.nextOffset <= offset) throw Error('Script page did not advance.');
    offset = value.nextOffset;
  }
}
function scriptHasDraft() {
  const path = $('#ag-script-path').value,
    content = $('#ag-script-editor').value;
  return loadedScript
    ? path !== loadedScript || content !== scriptBaseline
    : !!(path.trim() || content);
}
function updateScriptDraftStatus() {
  let message = '';
  if (scriptHasDraft()) {
    message = loadedScript
      ? 'Unsaved changes to ' + loadedScript + '.'
      : 'New working script draft. Save script to keep it in this session.';
  } else if (loadedScript) {
    message = 'No unsaved script changes.';
  }
  const output = $('#ag-script-status');
  if (output.textContent !== message) output.textContent = message;
}
$('#ag-script-path').addEventListener('input', updateScriptDraftStatus);
$('#ag-script-editor').addEventListener('input', updateScriptDraftStatus);

async function refresh() {
  if (!session || running) return;
  const requestedSessionId = session.id;
  const loadedSession = await api({ op: 'session', session: requestedSessionId });
  if (session?.id !== requestedSessionId) return;
  session = loadedSession;
  progress(session.events);
  $('#ag-acceptance-rules').value = JSON.stringify(session.acceptanceRules || [], null, 2);

  const changeList = $('#ag-changes');
  let changesResponse;
  try {
    changesResponse = await api({ op: 'changes', session: requestedSessionId });
    if (!Array.isArray(changesResponse?.changes)) {
      throw Error('The runtime returned an invalid workspace change list.');
    }
  } catch (error) {
    if (session?.id === requestedSessionId) {
      changed = [];
      changeList.textContent = 'Workspace changes could not load. Refresh artifacts to try again.';
      $('#ag-review-files').hidden = true;
      $('#ag-apply-files').hidden = true;
    }
    throw error;
  }
  if (session?.id !== requestedSessionId) return;
  changed = changesResponse.changes;
  const sourceSession = session;
  changeList.replaceChildren();

  for (const file of changed) {
    const row = make('div');
    row.className = 'ag-item';
    row.append(make('div', file.status + ' · ' + file.path));

    const inspect = make('button', 'Inspect change');
    inspect.type = 'button';
    inspect.onclick = () => action(() => openChange(file, sourceSession));
    row.append(inspect);

    if (file.status !== 'deleted') {
      const transfer = make('button', 'Copy text to virtual disk');
      transfer.type = 'button';
      transfer.onclick = () => action(async () => {
        const value = await fullText(file.path, sourceSession.id);
        const extension = file.path.split('.').pop().toLowerCase();
        const type = {
          svg: 'image/svg+xml',
          json: 'application/json',
          md: 'text/markdown',
          html: 'text/html',
          css: 'text/css',
          js: 'text/javascript',
        }[extension] || 'text/plain';
        const path = 'agent/' + sourceSession.id + '/' + file.path;
        const existing = await SuiteDisk.get(path);
        if (existing && !confirm('Replace ' + path + ' on the virtual disk?')) {
          status('Replacement canceled. The existing Virtual disk file is unchanged.');
          return;
        }
        await SuiteDisk.write(path, new Blob([value.text], { type }), {
          app: tool,
          overwrite: !!existing,
          revision: existing?.revision,
        });
        status('Copied ' + path + '. Open Virtual disk to import it in a compatible editor.');
      });
      row.append(transfer);
    }

    if (file.recoverable) {
      const restore = make('button', 'Restore file-tool backup');
      restore.type = 'button';
      restore.onclick = () => action(async () => {
        if (!confirm('Restore the file-tool recovery copy for ' + file.path + ' on disk?')) {
          status('Restore canceled. The file on disk is unchanged.');
          return;
        }
        await api({
          op: 'restore_file',
          session: sourceSession.id,
          path: file.path,
          expectedHash: file.hash,
        });
        if (session?.id === sourceSession.id) await refresh();
        status('Restored ' + file.path);
      });
      row.append(restore);
    }

    changeList.append(row);
  }
  if (!changed.length) changeList.textContent = 'No project-file changes.';
  $('#ag-review-files').hidden = tool !== 'codeiX' || !changed.length;
  $('#ag-apply-files').hidden = tool !== 'codeiX' || !changed.length;

  // Artifact operations remain available on paused or completed sessions.
  const scriptList = $('#ag-scripts');
  let artifacts;
  try {
    artifacts = await api({ op: 'artifacts', session: requestedSessionId });
  } catch (error) {
    if (session?.id === requestedSessionId) {
      scriptList.textContent = 'Working scripts could not load. Refresh artifacts to try again.';
    }
    throw error;
  }
  if (session?.id !== requestedSessionId) return;
  if (!Array.isArray(artifacts?.scripts)) {
    scriptList.textContent = 'Working scripts could not load. Refresh artifacts to try again.';
    throw Error('The runtime returned an invalid working script list.');
  }
  scriptList.replaceChildren();
  for (const name of artifacts.scripts) {
    const row = make('div');
    row.className = 'ag-item';
    const button = make('button', name);
    button.type = 'button';
    button.onclick = () => action(async () => {
      if (scriptHasDraft() && !confirm('Discard unsaved changes in ' + (loadedScript || currentPath) + ' and open ' + name + '?')) {
        $('#ag-script-status').textContent = 'Change canceled. Your working script draft is still open.';
        return;
      }
      const sequence = ++scriptLoadSequence;
      const sessionId = sourceSession.id;
      const details = $('#ag-script-editor').closest('details');
      scriptLoading = true;
      details.setAttribute('aria-busy', 'true');
      $('#ag-script-status').textContent = 'Loading ' + name + '…';
      controls();
      try {
        const content = await fullScript(name, sessionId);
        if (sequence !== scriptLoadSequence || session?.id !== sessionId) return;
        loadedScript = name;
        scriptBaseline = content;
        $('#ag-script-path').value = name;
        $('#ag-script-editor').value = content;
        $('#ag-script-status').textContent = 'Loaded ' + name + '.';
      } catch (error) {
        if (sequence === scriptLoadSequence) {
          $('#ag-script-status').textContent = 'Script could not load: ' + (error?.message || String(error));
        }
        throw error;
      } finally {
        if (sequence === scriptLoadSequence) {
          scriptLoading = false;
          controls();
        }
      }
    });
    row.append(button);
    scriptList.append(row);
  }
  if (!artifacts.scripts.length) scriptList.textContent = 'No working scripts yet.';
}
let projectBridge=null;
const pagingFields = [
  ['inputChars', $('#ag-paging-input'), 256, 64000, 'request page characters'],
  ['outputChars', $('#ag-paging-output'), 64, 32000, 'result page characters'],
  ['batch', $('#ag-paging-batch'), 0, 1000, 'accepted pages per batch'],
];
let invalidPagingField = null;
for (const [, field] of pagingFields) {
  watchInvalidField(field);
  field.addEventListener('input', () => {
    if (invalidPagingField === field) invalidPagingField = null;
  });
}
function pagingOptions() {
  const mode = $('#ag-paging-mode').value;
  if (mode === 'shared') {
    if (invalidPagingField) {
      clearInvalidField(invalidPagingField);
      invalidPagingField = null;
    }
    return undefined;
  }

  const value = { mode };
  for (const [key, field, min, max, label] of pagingFields) {
    const number = Number(field.value);
    if (!field.value.trim() || !Number.isInteger(number) || number < min || number > max) {
      invalidPagingField = field;
      const message = `Enter a whole number for ${label} from ${min} to ${max}.`;
      markInvalidField(field, message);
      throw Error(message);
    }
    clearInvalidField(field);
    if (invalidPagingField === field) invalidPagingField = null;
    value[key] = number;
  }
  return value;
}
const pagingPreferenceStatus = createPreferenceStatus('ag-paging-preference-status');
$('#ag-paging-mode').parentElement.after(pagingPreferenceStatus);
try {
  const saved = JSON.parse(localStorage.getItem('suite-agent-paging-v1') || 'null');
  if (saved && ['shared', 'auto', 'paged', 'off'].includes(saved.mode)) {
    for (const [id, key] of [
      ['mode', 'mode'],
      ['input', 'inputChars'],
      ['output', 'outputChars'],
      ['batch', 'batch'],
    ]) {
      if (saved[key] !== undefined) $('#ag-paging-' + id).value = saved[key];
    }
  }
} catch {
  showPreferenceStatus(
    pagingPreferenceStatus,
    'Saved paging settings could not be read; the current defaults are in use.',
  );
}
function syncSharedPaging() {
  const shared = window.SuiteChatPaging?.config();
  if (!shared) return;
  $('#ag-paging-mode option[value=shared]').textContent =
    'Use shared settings (' + shared.mode + ')';
  if ($('#ag-paging-mode').value !== 'shared') return;
  for (const [id, key] of [
    ['input', 'inputChars'],
    ['output', 'outputChars'],
    ['batch', 'batch'],
  ]) {
    $('#ag-paging-' + id).value = shared[key];
  }
}
syncSharedPaging();window.addEventListener('suite-paging-settings',syncSharedPaging);
for (const id of ['mode', 'input', 'output', 'batch']) {
  $('#ag-paging-' + id).onchange = () => action(async () => {
    const options = pagingOptions();
    savePreference(
      'suite-agent-paging-v1',
      JSON.stringify(options || { mode: 'shared' }),
      pagingPreferenceStatus,
      'Paging settings',
    );
    syncSharedPaging();
    controls();
  });
}
async function downloadAgent(value, name, type = 'application/json') {
  const content = typeof value === 'string'
    ? value
    : JSON.stringify(
      value,
      (key, item) => key === 'panel' || key === 'cancel' ? undefined : item,
      2,
    );
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  try {
    const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
    const prepared = window.SuiteDiskUI
      ? await SuiteDiskUI.download(anchor)
      : (anchor.click(), true);
    if (prepared === false) {
      throw Error('Could not prepare the export. Check the Virtual disk status and retry.');
    }
    return destination === 'disk' ? 'prepared for saving to Virtual disk' : 'download started';
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
$('#ag-paging-shared').onclick = () => SuiteChatPaging.open();
$('#ag-page-request').onclick = () => action(async () => {
  if (!state?.lastModelRequest) throw Error('No coding-agent model request yet.');
  const result = await downloadAgent(state.lastModelRequest, 'coding-agent-request.json');
  status('Coding-agent request ' + result + '.');
});
$('#ag-page-output').onclick = () => action(async () => {
  const value = state?.lastModelText || state?.lastPagingSession?.fragments.join('');
  if (!value) throw Error('No coding-agent reply fragment yet.');
  const result = await downloadAgent(value, 'coding-agent-reply.txt', 'text/plain');
  status('Coding-agent reply ' + result + '.');
});
$('#ag-page-journal').onclick = () => action(async () => {
  const journal = state?.lastPagingSession || state?.lastRecoverySession;
  if (!journal) throw Error('No coding-agent paged session yet.');
  const result = await downloadAgent(journal, 'coding-agent-pages.json');
  status('Coding-agent page journal ' + result + '.');
});
async function archiveContext(value, signal, targetSessionId = session?.id, purpose = '') {
  if (value === null) return null;
  if (!targetSessionId) throw Error('Load a session before archiving project context.');
  const text = JSON.stringify(value);
  if (purpose) status('Preparing the project snapshot for ' + purpose + '…');
  const upload = await api({ op: 'context_begin', session: targetSessionId }, signal);
  let offset = 0;
  let lastProgress = -1;
  try {
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + 32000);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const chunk = text.slice(start, end);
      const result = await api({
        op: 'context_chunk',
        session: targetSessionId,
        upload: upload.upload,
        offset,
        text: chunk,
      }, signal);
      offset = result.offset;
      start = end;
      if (session?.id !== targetSessionId) {
        throw Error('The active session changed while archiving project context. Retry the result ZIP.');
      }
      const progress = Math.floor(start / text.length * 10) * 10;
      if (progress > lastProgress) {
        lastProgress = progress;
        if (purpose) status('Uploading project context for ' + purpose + '… ' + progress + '%');
      }
    }
    const archived = await api({
      op: 'context_commit',
      session: targetSessionId,
      upload: upload.upload,
      bytes: offset,
    }, signal);
    if (session?.id !== targetSessionId) {
      throw Error('The active session changed while archiving project context. Retry the result ZIP.');
    }
    if (purpose) status('Project context is ready for ' + purpose + '.');
    return archived;
  } catch (error) {
    await api({
      op: 'context_abort',
      session: targetSessionId,
      upload: upload.upload,
    }).catch(() => {});
    throw error;
  }
}
function projectMemoryIdentity() {
  const snapshot = native?.snapshot?.() ||
    (typeof project !== 'undefined' ? project : {});
  const name = snapshot.id || snapshot.project?.id || snapshot.name ||
    snapshot.project?.name || 'Untitled';
  return (tool + ': ' + name).slice(0, 200);
}

function projectMemoryConfig() {
  const identity = projectMemoryIdentity();
  try {
    const saved = JSON.parse(
      localStorage.getItem('agent-project-memory:' + identity) || 'null',
    );
    if (saved && typeof saved.project === 'string' && saved.project.trim()) {
      return {
        project: saved.project.trim().slice(0, 200),
        enabled: saved.enabled === true,
      };
    }
  } catch {
    // Missing or malformed saved settings use the current project identity.
  }
  return { project: identity, enabled: false };
}
function goalForTaskMode(goal, intentMode, resume) {
  if (!goal) return '';
  if (!resume && intentMode === 'plan') {
    return goal +
      '\n\nTask mode: plan only. Inspect available evidence; propose requirements, steps and checks. Do not edit files or run commands.';
  }
  if (!resume && intentMode === 'review') {
    return goal +
      '\n\nTask mode: read-only review. Report actionable findings with evidence and limitations. Do not edit files or run commands.';
  }
  return goal;
}
function latestFollowUpText(events) {
  const followUp = [...events]
    .reverse()
    .find((event) => event.kind === 'user' && event.value?.status === 'follow_up');
  return followUp?.value.text || '';
}
async function execute(resume = false, recoveryOptions = {}) {
  if (running || refreshingContext) return;
  if (webModelSelect.value && mosaicToggle.checked) {
    throw Error('Disable model mosaic before using a web browser provider.');
  }

  const projectMemorySettings = projectMemoryConfig();
  const projectRecallCache = new Map();
  if (
    resume &&
    projectMemorySettings.enabled &&
    session?.projectMemoryProject !== projectMemorySettings.project
  ) {
    throw Error(
      'Start a new run to bind this project-memory scope. Saved runs retain their approved scope.',
    );
  }
  if (resume && tool === 'codeiX') {
    let previous;
    try {
      previous = localStorage.getItem('codeix-agent-policy:' + session?.id) || '[]';
    } catch (error) {
      throw Error(
        'Cannot verify this run’s saved file-exclusion policy because browser storage is unavailable. Start a new run instead. ' +
          readableError(error),
      );
    }
    if (previous !== JSON.stringify([...(project.aiExcluded || [])].sort())) {
      throw Error(
        'File exclusions changed. Start a new coding-agent run so historical context is not reused.',
      );
    }
  }
  if (!health?.enabled) {
    throw Error('Enable --agent-workspace and check the runtime first.');
  }

  const intentMode = document.querySelector('#ag-task-mode')?.value;
  if (
    resume &&
    ['plan', 'review'].includes(intentMode) &&
    (session?.allowEdits || session?.allowCommands)
  ) {
    throw Error('This saved run has broader permissions. Start a new read-only run instead.');
  }
  const rawGoal = recoveryOptions.ignoreDraft ? '' : $('#ag-goal').value.trim();
  const goal = goalForTaskMode(rawGoal, intentMode, resume);
  const attachmentDraft = recoveryOptions.ignoreDraft ? [] : agentAttachments.items();
  if (!resume && !goal) {
    const message = 'Describe the coding goal.';
    markInvalidField($('#ag-goal'), message);
    throw Error(message);
  }
  if (!resume && $('#ag-independent-review').checked && health.independentReviewVersion !== 1) {
    throw Error('Restart the server to enable independent review.');
  }
  const acceptanceRules = acceptanceRulesForNewRun(resume);
  if (acceptanceRules.length && health.acceptanceVersion !== 1) {
    throw Error('Update and restart server/server.py to use run acceptance rules.');
  }
  const requireCommandReview = commandReviewToggle.checked;
  const runLimits = executionLimits();
  const configuredPages = pagingOptions();
  const pageOptions = recoveryOptions.direct
    ? { ...(configuredPages || SuiteChatPaging.config()), mode: 'off' }
    : configuredPages;
  const batch = Number(stepPauseField.value);
  if (!stepPauseField.value.trim() || !Number.isInteger(batch) || batch < 1 || batch > 500) {
    const message = 'Enter a whole number for Pause interval from 1 to 500 steps.';
    markInvalidField(stepPauseField, message);
    throw Error(message);
  }
  clearInvalidField(stepPauseField);
  const takeover = resume ? null : await chooseTakeover();
  if (!resume && !takeover) return;
  if (running) return;
  controller = new AbortController();
  running = true;
  loopActive = false;
  controls();
  $('#ag-continue').hidden = true;
  status('Starting agent…');
  let touchedSession = false;
 try{
  await loadModelPolicies(controller.signal);
  const inputConversion = await agentSTE.apply(goal, {
    relay: relay(),
    fetcher: modelFetch,
    signal: controller.signal,
    onStatus: (text) => status(text),
  });

  const executionMode = $('#ag-execution-mode')?.value === 'plan' ? 'plan' : 'build';
  const decisionMode = $('#ag-decision-mode')?.value || 'off';
  if (resume) {
    session = await api({ op: 'resume', session: session.id }, controller.signal);
    touchedSession = true;
    if (goal || attachmentDraft.length) {
      await api(
        {
          op: 'event',
          session: session.id,
          value: {
            status: 'follow_up',
            text: inputConversion?.converted || goal || 'Use the attached reference files.',
            ...(attachmentDraft.length ? { attachments: attachmentDraft } : {}),
            ...(inputConversion ? { inputConversion } : {}),
          },
        },
        controller.signal,
      );
      session = await api({ op: 'session', session: session.id }, controller.signal);
    }
  } else {
    const editsOn = executionMode === 'plan' ? false : $('#ag-edits').checked;
    const commandsOn =
      executionMode !== 'plan' && $('#ag-commands').checked && hasAllowedCommands();
    session = await api(
      {
        op: 'start',
        goal,
        tool,
        knowledgeProject: projectMemorySettings.project,
        ...(projectMemorySettings.enabled
          ? { projectMemoryProject: projectMemorySettings.project }
          : {}),
        acceptanceRules,
        rememberSessions: $('#ag-remember-sessions').checked,
        independentReview: $('#ag-independent-review').checked,
        reviewProjectEdits: takeover === 'review',
        allowEdits: editsOn,
        allowCommands: commandsOn,
        allowProjectContext: $('#ag-context').checked,
        allowProjectEdits:
          $('#ag-project-apply').checked && $('#ag-context').checked && editsOn,
      },
      controller.signal,
    );
    touchedSession = true;
    if (tool === 'codeiX') {
      try {
        localStorage.setItem(
          'codeix-agent-policy:' + session.id,
          JSON.stringify([...(project.aiExcluded || [])].sort()),
        );
      } catch {}
    }
    $('#ag-log').replaceChildren();
    filter.value = 'all';
    logSearch.value = '';
    filterLog();
    if (inputConversion || attachmentDraft.length) {
      await api(
        {
          op: 'event',
          session: session.id,
          value: {
            status: 'follow_up',
            text: inputConversion?.converted || goal,
            ...(inputConversion ? { inputConversion } : {}),
            ...(attachmentDraft.length ? { attachments: attachmentDraft } : {}),
          },
        },
        controller.signal,
      );
      session = await api({ op: 'session', session: session.id }, controller.signal);
    }
  }
  if (!resume && typeof session.reviewProjectEdits !== 'boolean') {
    throw Error(
      'Restart server/server.py to enable per-run takeover choices. No agent actions were run.',
    );
  }
  if (!resume) clearResponseRecovery();
  loopActive = true;
  controls();
  const previousPaging =
    resume && state?.id === session.id
      ? state.lastPagingSession || state.lastRecoverySession
      : null;
  state = {
    lastRecoverySession: previousPaging,
    id: session.id,
    goal: session.goal,
    workspace: session.workspace,
    acceptanceRules: session.acceptanceRules || [],
    permissions: runPermissions(session, executionMode),
    tools: toolsForRun(session, executionMode),
    events: copy(session.events),
    step: Math.max(
      0,
      ...session.events
        .filter((event) => ['assistant', 'turn', 'protocol_error'].includes(event.kind))
        .map((event) => event.value.step || 0),
    ),
    context: context(),
    contextMode: $('#ag-compression').value,
    pageOptions,
  };
  if (state.contextMode !== 'off' || session.allowProjectContext) {
    state.contextArchive = await archiveContext(state.context, controller.signal);
  }
  if (!recoveryOptions.ignoreDraft) $('#ag-goal').value = '';
  const contextRetryCalls = new Set();
  let syncedEvents = copy(session.events);
  let eventCursor = syncedEvents.length ? syncedEvents.at(-1).index : -1;
  for(const [callId,pending] of Object.entries(session.projectCalls||{}))await projectBridge.recover(callId,pending,controller.signal);
  const result=await SuiteCodingAgentLoop.run(state,{
   toolDiscovery:discoveryToggle.checked,
   decisionMode,
   decisionModel: decisionMode === 'off'
    ? null
    : async (decisionRequest, signal) => {
      const response = await modelHttpFetch(relay() + '/api/chat', {
       method: 'POST',
       headers: {
        'Content-Type': 'application/json',
        'X-Architex-Request': '1',
       },
       credentials: 'omit',
       redirect: 'error',
       signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
       body: JSON.stringify({
        app: tool,
        messages: [
         {
          role: 'system',
          content:
           'Return a single JSON object with approve (boolean), stopRecommended (boolean), strategy, focus, rationale, and risks (string array).',
         },
         { role: 'user', content: JSON.stringify(decisionRequest) },
        ],
       }),
      });
      const data = await response.json();
      if (!response.ok || data.incomplete) {
       throw Error(data.error || 'Decision model request failed');
      }
      return data.text;
     },
   onTrace:traceOperation,
   review: session.independentReview
    ? async (candidate, { signal }) => {
      const current = context();
      const baseline = JSON.stringify(current);
      if (current !== null) {
       state.context = current;
       state.contextArchive = await archiveContext(current, signal);
      }
      state.independentProjectSignature = baseline;

      const reviewed = await SuiteAgentIndependentReview.run({
       candidate,
       appContext: current,
       signal,
       onStatus: (text) => status(text),
       api: (data, requestSignal) =>
        api({ session: session.id, ...data }, requestSignal),
       model: async (request, { instructions, feedback, signal: modelSignal }) => {
        const messages = [
         { role: 'system', content: instructions },
         {
          role: 'user',
          content: M.content(
           JSON.stringify({
            ...request,
            ...(feedback ? { responseRepair: feedback } : {}),
           }),
           M.fromEvents(state.events),
          ),
         },
        ];
        const response = await modelFetch(relay() + '/api/chat', {
         method: 'POST',
         headers: {
          'Content-Type': 'application/json',
          'X-Architex-Request': '1',
         },
         body: JSON.stringify({ messages, app: tool }),
         credentials: 'omit',
         redirect: 'error',
         signal: modelSignal,
        });
        const data = await response.json();
        if (!response.ok) {
         throw Error(data.error || 'Independent reviewer request failed');
        }
        if (JSON.stringify(context()) !== baseline) {
         throw Error(
          'The open project changed during independent review. Inspect and resume against current content.',
         );
        }
        return data.text;
       },
      });
      if (JSON.stringify(context()) !== baseline) {
       throw Error('The open project changed during independent review. Inspect and resume.');
      }
      return reviewed;
     }
    : null,

   reserveTurn:({userRevision,signal})=>api({op:'turn',session:session.id,expectedUserRevision:userRevision},signal),
   feedback:(value,signal)=>api({op:'feedback',session:session.id,...value},signal),
   recallWorkflows: async ({ goal, events, signal }) => {
    try {
     return await api(
      {
       op: 'workflow_list',
       session: session.id,
       query: goal + ' ' + latestFollowUpText(events),
       limit: 6,
      },
      signal,
     );
    } catch (error) {
     if (signal?.aborted) throw error;
     return { unavailable: error?.message || String(error) };
    }
   },
   recallSkills: async ({ goal, events, signal }) => {
    try {
     return await api(
      {
       op: 'skill_search',
       session: session.id,
       query: goal + ' ' + latestFollowUpText(events),
       limit: 6,
      },
      signal,
     );
    } catch (error) {
     if (signal?.aborted) throw error;
     return { unavailable: error?.message || String(error) };
    }
   },
   recall: async ({ goal, events, signal }) => {
    try {
     const query = goal + ' ' + latestFollowUpText(events);
     const memory = await api(
      { op: 'memory_search', session: session.id, query, limit: 8 },
      signal,
     );
     if (projectMemorySettings.enabled) {
      const projectQuery = query.slice(0, 4000);
      if (!projectRecallCache.has(projectQuery)) {
       projectRecallCache.set(
        projectQuery,
        await api(
         {
          op: 'project_memory',
          project: projectMemorySettings.project,
          action: 'search',
          query: projectQuery,
         },
         signal,
        ),
       );
      }
      memory.project = projectRecallCache.get(projectQuery);
     }
     return memory;
    } catch (error) {
     if (signal?.aborted) throw error;
     return { unavailable: error?.message || String(error) };
    }
   },
   signal:controller.signal,batch,limits:runLimits,shouldPause:()=>pausePending,
   model: async (request, signal) =>
    SuiteAgentHandoff.route(request, {
     policy: webModelSelect.value || mosaicToggle.checked
      ? { mode: 'off' }
      : relayHandoff,
     signal,
     current: () => api({ op: 'session', session: session.id }, signal),
     record: async (value) => {
      const saved = await api(
       { op: 'handoff_event', session: session.id, value },
       signal,
      );
      log(saved);
     },
     notify: (event) => {
      if (event.kind === 'modelRole') {
       $('#ag-model-role').textContent =
        event.activeRole + ' · ' + (event.modelId || 'active provider');
       return;
      }
      $('#ag-model-role').textContent = event.switched
       ? 'Continuation: ' + event.to
       : event.status === 'model_handoff_decision'
        ? 'Readiness: ' + event.reason
        : 'Primary model · ' + relayHandoff.mode;
     },
     detect: async (probe, role) => {
      const configured = Object.values(relayHandoff).find(
       (value) => value?.id === role.id,
      );
      if (!configured) throw Error('Saved detector profile is unavailable');
      const response = await modelHttpFetch(relay() + '/api/chat', {
       method: 'POST',
       headers: {
        'Content-Type': 'application/json',
        'X-Architex-Request': '1',
       },
       credentials: 'omit',
       signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
       body: JSON.stringify({
        app: tool,
        profileId: configured.profileId,
        profileRevision: configured.id,
        messages: [
         { role: 'system', content: probe.instructions.join('\n') },
         { role: 'user', content: JSON.stringify(probe) },
        ],
       }),
      });
      const data = await response.json();
      if (!response.ok || data.incomplete) {
       throw Error('Readiness evaluation failed');
      }
      return data.text;
     },
     model: async (request, selected) => {
      let selectedProfile = selected
       ? Object.values(relayHandoff).find((value) => value?.id === selected.id)
       : null;
      if (selected && !selectedProfile) {
       throw Error('Saved model profile is unavailable');
      }
      $('#ag-model-role').textContent =
       request.modelHandoff.activeRole + ' · ' +
       (selectedProfile?.profileId || 'active provider');
      request.attachments = M.descriptors(M.references(request.events));
      request.multimodalReferences = M.descriptors(M.fromEvents(request.events));
      request.responseModalities = agentResponseMode.modalities();
      request.environment = {
       commands: health.commands,
       commandPolicy: health.commandPolicy || 'allowlist',
       commandPolicyNote: health.commandPolicyNote,
       navigation: health.navigation,
       memory: health.memory,
       workflowContracts: health.workflowContracts,
       workflowFeatures: health.workflowFeatures,
      };
      request.appEditing = {
       reviewRequired: state.permissions.reviewProjectEdits,
       enabled: state.permissions.applyProject,
       tool,
       snapshot: state.contextArchive?.snapshot || null,
       source: 'currently open browser project; separate from relay workspace',
      };
      if (
       mosaicToggle.checked &&
       request.events.some(
        (event) => event.value?.format === 'codingagentlib/model-collaboration/v1',
       )
      ) {
       throw Error(
        'Start a new session to replace an existing advisory model policy with a mosaic.',
       );
      }
      if (
       !mosaicToggle.checked &&
       (relayCollaboration.mode !== 'off' ||
        request.events.some(
         (event) => event.value?.format === 'codingagentlib/model-collaboration/v1',
        ))
      ) {
       const collaboration = await collaborationLibrary();
       const baseline = JSON.stringify(context());
       let advisoryMedia;
       if (
        !webModelSelect.value &&
        !mosaicToggle.checked &&
        relayCollaboration.mode !== 'off' &&
        !selectedProfile
       ) {
        selectedProfile = relayCollaboration.coordinator;
       }
       request = await collaboration.discuss(request, {
        policy: webModelSelect.value ? { mode: 'off' } : relayCollaboration,
        coordinator: selectedProfile,
        signal,
        prepareRequest: (value) => {
         advisoryMedia = M.fromEvents(value.events);
         return SuiteAgentContext.pack(M.cleanRequest(value), {
          mode: state.contextMode,
          snapshot: state.contextArchive?.snapshot,
         }).payload;
        },
        record: async (value) => {
         const saved = await api(
          { op: 'collaboration_event', session: session.id, value },
          signal,
         );
         log(saved);
        },
        current: async () => {
         const latest = await api({ op: 'session', session: session.id }, signal);
         if (JSON.stringify(context()) !== baseline) {
          throw Error(
           'The current project changed during model discussion. Resume with fresh context.',
          );
         }
         return latest;
        },
        notify: (event) => {
         $('#ag-collaboration-status').textContent =
          event.phase === 'consulting'
           ? 'Consulting ' + event.role + ' · ' +
            (relayCollaboration.members.find(
             (member) => member.id === event.modelId,
            )?.name || event.modelId) +
            ' · ' + event.reason
           : event.text;
        },
        consult: async (probe, member) => {
         const messages = [
          {
           role: 'system',
           content:
            probe.instructions.join('\n') +
            '\nAdvisory response schema:\n' +
            JSON.stringify(probe.responseSchema) +
            '\nCompressed context may omit details. Identify uncertainty; never invent observations. Return only advisory JSON.',
          },
          {
           role: 'user',
           content: M.content(JSON.stringify(probe), advisoryMedia),
          },
         ];
         const response = await modelHttpFetch(relay() + '/api/chat', {
          method: 'POST',
          headers: {
           'Content-Type': 'application/json',
           'X-Architex-Request': '1',
          },
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          body: JSON.stringify({
           app: tool,
           profileId: member.profileId,
           profileRevision: member.id,
           messages,
          }),
         });
         const data = await response.json();
         if (!response.ok || data.incomplete) {
          const error = Error(data.error || 'Advisory response incomplete');
          if (/Saved model profile changed|Unknown provider profile/.test(error.message)) {
           error.code = 'model_configuration_changed';
          }
          throw error;
         }
         return data.text;
        },
       });
      }
      const mosaicProfile = await selectMosaicProfile(request, signal);
      if (mosaicProfile) selectedProfile = mosaicProfile;
      $('#ag-model-role').textContent =
       (mosaicProfile ? 'mosaic ' + request.modelMosaic.role : request.modelHandoff.activeRole) +
       ' · ' + (selectedProfile?.profileId || 'active provider');

      const compressedConversation =
       state.contextMode !== 'off' &&
       typeof SuiteAgentContext.compressConversation === 'function'
        ? SuiteAgentContext.compressConversation(request.events, {
          keepRecent: state.contextMode === 'aggressive' ? 10 : 18,
         })
        : null;
      const requestForPack = compressedConversation?.summary
       ? {
         ...request,
         events: compressedConversation.events,
         conversationSummary: compressedConversation.summary,
        }
       : request;
      const packed = SuiteAgentContext.pack(M.cleanRequest(requestForPack), {
       mode: state.contextMode,
       snapshot: state.contextArchive?.snapshot,
      });
      const stats = packed.stats;
      $('#ag-compression-stats').textContent =
       'Context ' + stats.mode + ': ' + Math.abs(stats.savedPercent) + '% ' +
       (stats.savedPercent < 0 ? 'larger' : 'smaller') +
       ' · ' + stats.afterCharacters.toLocaleString() +
       ' characters · ≈' + stats.estimatedTokens.toLocaleString() + ' tokens (estimate).' +
       (compressedConversation?.stats?.compactedEvents
        ? ' Conversation compacted ' +
         compressedConversation.stats.compactedEvents + ' older events (' +
         compressedConversation.stats.savedPercent + '% saved).'
        : '') +
       (stats.overTarget
        ? ' Target exceeded to retain instructions, schemas and requested evidence.'
        : '') +
       ' Full history retained.' +
       (request.toolDiscovery?.mode === 'progressive'
        ? ' Tools: ' + request.toolDiscovery.advertisedTools + '/' +
         request.toolDiscovery.totalTools + ' schemas.'
        : request.toolDiscovery?.mode === 'runtime-unavailable'
         ? ' Tool discovery needs an updated runtime; full catalogue used.'
         : '');
      const messages = [
       {
        role: 'system',
        content:
         SuiteCodingAgentSpec.instructions.join('\n') +
         '\n' + SuiteInputSTE.authority +
         '\nResponse schema:\n' + JSON.stringify(request.responseSchema),
       },
       {
        role: 'user',
        content: M.content(
         JSON.stringify(packed.payload),
         M.fromEvents(request.events),
        ),
       },
      ];
      state.lastModelRequest = { messages };
      state.lastModelText = '';
      $('#ag-paging-progress').replaceChildren();
      if (state.recoverPaging) state.lastRecoverySession = state.lastPagingSession;
      state.lastPagingSession = null;
      $('#ag-paging-status').textContent = 'Preparing model step ' + request.step + '…';
      const recoverPartial = !!state.recoverPaging;
      state.recoverPaging = false;
      if (recoverPartial) {
       $('#ag-paging-progress').replaceChildren(
        make('p', 'Replanning from the retained partial reply with a direct call…'),
       );
      }

      const response = await modelFetch(
       relay() + '/api/chat',
       {
        method: 'POST',
        headers: {
         'Content-Type': 'application/json',
         'X-Architex-Request': '1',
        },
        body: JSON.stringify({
         messages,
         app: tool,
         ...(selectedProfile
          ? {
            profileId: selectedProfile.profileId,
            profileRevision: selectedProfile.id,
           }
          : {}),
         ...(agentResponseMode.select.value !== 'text'
          ? { modalities: agentResponseMode.modalities() }
          : {}),
        }),
        credentials: 'omit',
        redirect: 'error',
        signal,
       },
       {
        settings: recoverPartial
         ? { ...(state.pageOptions || SuiteChatPaging.config()), mode: 'off' }
         : state.pageOptions,
        preferDirect: true,
        parseResult: (text) => SuiteCodingAgentLoop.parse(text),
        allowPartial: true,
        autoTakeover: true,
        panelTarget: $('#ag-paging-progress'),
        openSettings: () => {
         const detail = $('#ag-paging-mode').closest('details');
         openLibrary('run');
         detail.open = true;
         detail.scrollIntoView({ block: 'nearest' });
        },
        onSession: (value) => {
         state.lastPagingSession = value;
        },
        onProgress: (value) => {
         $('#ag-paging-status').textContent =
          'Step ' + request.step + ' · ' + value.status +
          ' · request ' + value.input + '/' + value.inputs + ' pages' +
          ' · result ' + value.output + ' pages · ' +
          value.characters.toLocaleString() + ' characters';
        },
       },
      );
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Agent provider request failed');
      const media = M.normalizeMedia(data.media || []);
      if (media.length) {
       const event = await api(
        {
         op: 'event',
         session: session.id,
         value: {
          status: 'media_response',
          step: request.step,
          media,
          ...(data.incomplete
           ? { incomplete: true, partialText: data.partialText || '' }
           : {}),
         },
        },
        signal,
       );
       log(event);
      }
      state.lastModelText = data.partialText || data.text || '';
      if (data.incomplete) {
       throw Error(
        'Provider output was incomplete. Returned media is retained; partial text was not executed. Choose Text / structured edits or reduce the request, then Resume.',
       );
      }
      if (typeof data.text !== 'string' || !data.text.trim()) {
       if (media.length) {
        throw Error(
         'The model returned media without a structured coding-agent plan. The media is retained below. Choose Text / structured edits in Response, then Resume; no tool was executed from this reply.',
        );
       }
       throw Error('Provider returned no agent plan');
      }
      state.lastModelText = data.text;
      if (data.paging?.takenOver) {
       state.recoverPaging = true;
       state.directRecovery = true;
       state.pageOptions = {
        ...(state.pageOptions || SuiteChatPaging.config()),
        mode: 'off',
       };
       return { partialPaging: true, text: data.text, paging: data.paging };
      }
      if (!state.lastPagingSession) {
       $('#ag-paging-status').textContent =
        'Step ' + request.step + ' · single provider response · ' +
        data.text.length.toLocaleString() + ' characters' +
        (state.directRecovery ? ' · direct recovery for this run' : '');
      }
      return data.text;
     },
    }),
   record: (value) => api({ op: 'event', session: session.id, value }, controller.signal),
   act: async (action, meta) => {
    if (
     requireCommandReview &&
     [
      'run_command',
      'run_script',
      'script_run',
      'nodejs',
      'python3',
      'workflow_run',
      'workflow_continue',
     ].includes(action.tool)
    ) {
     action = await reviewCommand(action, meta.signal);
     await api(
      {
       op: 'event',
       session: session.id,
       value: {
        status: 'command_review',
        decision: 'approved',
        callId: meta.callId,
        tool: action.tool,
        args: action.args,
       },
      },
      meta.signal,
     );
    }
    if (['read_current_project', 'apply_project'].includes(action.tool)) {
     return projectBridge.act(action, meta);
    }

    const response = await api(
     {
      op: 'tool',
      session: session.id,
      tool: action.tool,
      args: action.args,
      checks: action.checks,
      taskId: action.taskId,
      callId: meta.callId,
      expectedUserRevision: meta.userRevision,
     },
     meta.signal,
    );
    if (action.tool !== 'read_context') return response;

    const retryId = meta.callId + '_context';
    const recovered = await SuiteAgentContext.recoverRead(response, {
     context: state.context,
     snapshot: state.contextArchive?.snapshot,
     archive: archiveContext,
     signal: meta.signal,
     retry: async (retrySignal) => {
      status('Exact browser snapshot restored. Retrying the read-only context read…');
      contextRetryCalls.add(meta.callId);
      const value = await api(
       {
        op: 'tool',
        session: session.id,
        tool: 'read_context',
        args: action.args,
        checks: action.checks,
        taskId: action.taskId,
        callId: retryId,
        expectedUserRevision: meta.userRevision,
       },
       retrySignal,
      );
      return { ...value, id: retryId };
     },
    });
    if (recovered.contextArchive) state.contextArchive = recovered.contextArchive;
    return recovered;
   },
   sync: async (signal) => {
    const latest = await api(
     { op: 'events', session: session.id, after: eventCursor },
     signal,
    );
    if (latest.status !== 'running') {
     throw Error('The saved session is no longer running. Resume it explicitly.');
    }
    syncedEvents.push(...latest.events);
    if (latest.events.length) eventCursor = latest.events.at(-1).index;
    return { events: syncedEvents.slice() };
   },
   recover: async (action, { callId, signal }) => {
    const recoveryId =
     action.tool === 'read_context' && contextRetryCalls.has(callId)
      ? callId + '_context'
      : callId;
    for (let attempt = 0; attempt < 30; attempt++) {
     const value = await api(
      { op: 'tool_status', session: session.id, callId: recoveryId },
      signal,
     );
     if (value.state === 'complete') {
      return { ...value.observation, id: recoveryId };
     }
     if (
      recoveryId !== callId &&
      !['running', 'client_pending'].includes(value.state)
     ) {
      const original = await api(
       { op: 'tool_status', session: session.id, callId },
       signal,
      );
      if (original.state === 'complete') return original.observation;
     }
     if (value.state === 'client_pending') {
      return projectBridge.recover(callId, value.pending, signal);
     }
     if (value.state !== 'running') {
      throw Error(
       value.message || 'Tool outcome is unknown; inspect workspace changes before resuming.',
      );
     }

     status('Recovering recorded ' + action.tool + ' result; Stop remains available.');
     await new Promise((resolve, reject) => {
      const timer = setTimeout(done, 1000);
      function done() {
       signal?.removeEventListener('abort', stop);
       resolve();
      }
      function stop() {
       clearTimeout(timer);
       signal?.removeEventListener('abort', stop);
       reject(new DOMException('Agent stopped.', 'AbortError'));
      }
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
     });
    }
    throw Error(
     'Tool outcome is still pending. Stop and inspect the saved session before resuming; the tool was not replayed.',
    );
   },
   finish: async (value, { userRevision }) => {
    if (
     session.independentReview &&
     value.outcome === 'complete' &&
     state.independentProjectSignature !== JSON.stringify(context())
    ) {
     throw Error('The open project changed after review. Resume against current content.');
    }
    return api(
     {
      op: 'finish',
      session: session.id,
      summary: value.summary,
      outcome: value.outcome,
      verification: value.verification || [],
      expectedUserRevision: userRevision,
     },
     controller.signal,
    );
   },
   onUpdate: (event) => {
    if (event.kind === 'assistant') clearResponseRecovery();
    log(event);
    progress();
    if (['sense', 'steering', 'recovery', 'independent_review'].includes(event.kind)) {
     status(event.message);
    }
    if (event.kind === 'action') status('Running ' + event.action.tool);
    if (event.kind === 'observation') {
     status(
      event.ok
       ? 'Observed tool result; planning next step.'
       : 'Tool reported an error; agent will inspect and adapt.',
     );
    }
    if (event.kind === 'protocol_error') {
     status('Automatically repairing agent response: ' + event.value?.error, true);
    }
    if (event.kind === 'review') {
     status(event.message, event.review?.lastObservation?.outcome !== 'observed');
    }
   },
   onPause: ({ reason, checkpoint }) =>
    new Promise((resolve, reject) => {
     pausePending = false;
     const pauseMessage = {
      tool_budget:
       'Paused at tool-call budget (' + checkpoint.toolCalls + ' calls). Inspect observations, then continue or stop.',
      time_budget: 'Paused at time checkpoint. Inspect observations, then continue or stop.',
      requested: 'Paused after the current step. Continue, send instructions or stop.',
     }[reason] || 'Paused at step budget. Inspect observations, then continue or stop.';
     status(pauseMessage);
     $('#ag-continue').hidden = false;

     const signal = controller.signal;
     const stop = () => {
      continueRun = null;
      $('#ag-continue').hidden = true;
      reject(new DOMException('Agent stopped.', 'AbortError'));
     };
     continueRun = () => {
      signal.removeEventListener('abort', stop);
      continueRun = null;
      $('#ag-continue').hidden = true;
      controls();
      resolve();
     };
     controls();
     signal.addEventListener('abort', stop, { once: true });
     if (signal.aborted) stop();
    })
  });
  if (result.status === 'waiting') {
    await api({ op: 'cancel', session: session.id });
    status('Agent question: ' + result.question);
    $('#ag-goal').placeholder = 'Answer the agent’s question, then Resume / send follow-up';
  } else {
    const outcomeMessage = result.outcome === 'partial'
      ? 'Run stopped with a partial result. Unfinished work remains; prepare a follow-up or review files and results.'
      : result.outcome === 'blocked'
        ? 'Run blocked. Review the remaining tasks and prepare a follow-up with the missing information.'
        : 'Agent reported completion. Review observed results here; files and downloads are in Agent tools → Files & results.';
    status(outcomeMessage);
    window.dispatchEvent(new CustomEvent('suite-agent-result', {
      detail: {
        tool,
        session: session.id,
        outcome: result.outcome || 'complete',
        summary: result.summary,
        verification: result.verification,
      },
    }));
  }
 } catch (error) {
  if (session && touchedSession) {
    await api({ op: 'cancel', session: session.id }).catch(() => {});
  }
  const errorName = error?.name;
  const errorMessage = error?.message || String(error);
  const recovery = errorName === 'AgentPlanRecoveryError'
    ? error?.recovery || SuiteCodingAgentLoop.responseRecovery(state?.events || [], session?.id)
    : null;
  if (recovery) showResponseRecovery(recovery);
  const message = errorName === 'AbortError'
    ? 'Agent stopped. Completed actions and logs remain available.'
    : recovery
      ? 'Agent paused after invalid responses. Choose a recovery option below.'
      : errorMessage;
  status(message, true);
 } finally {
  running = false;
  loopActive = false;
  pausePending = false;
  controller = null;
  continueRun = null;
  $('#ag-continue').hidden = true;
  controls();
  await action(refresh);
 }
}
refreshContext.onclick = () => action(async () => {
  if (refreshingContext) return;
  if (running) throw Error('Stop the active run before refreshing context.');
  if (!session?.allowProjectContext || session.tool !== tool || !$('#ag-context').checked) {
    throw Error('Start a new run in the matching app with Include app context enabled.');
  }
  if (native?.isBusy?.()) throw Error('Finish the current editor operation first.');
  const current = context();
  if (current === null) throw Error('Enable Include app context before refreshing.');

  const sessionId = session.id;
  const signature = JSON.stringify(current);
  const refreshController = new AbortController();
  contextRefreshController = refreshController;
  refreshingContext = true;
  controls();
  const release = () => {
    if (contextRefreshController !== refreshController) return;
    contextRefreshController = null;
    refreshingContext = false;
    controls();
  };

  try {
    const archived = await archiveContext(
      current,
      refreshController.signal,
      sessionId,
      'the active run',
    );
    if (refreshController.signal.aborted) {
      throw new DOMException('Context refresh stopped.', 'AbortError');
    }
    if (session?.id !== sessionId || JSON.stringify(context()) !== signature) {
      throw Error('The app/session changed while refreshing. Refresh again before resuming.');
    }
    if (state?.id === sessionId) {
      state.context = current;
      state.contextArchive = archived;
    }

    const instruction =
      'The user refreshed CURRENT app context. Use snapshot ' + archived.snapshot +
      ' for current-project work. Missing historical context was not substituted or recreated; if the task requires that historical content, ask for it rather than repeatedly reading the unavailable snapshot.';
    const goal = $('#ag-goal');
    setGoalDraft(
      goal,
      [goal.value.trim(), instruction].filter(Boolean).join('\n\n'),
    );
    release();
    await execute(true);
  } finally {
    release();
  }
});
function requireResponseRecovery() {
  if (running || refreshingContext) {
    throw Error('Wait for the current agent operation to finish before recovering its response.');
  }
  if (!responseRecovery || responseRecovery.sessionId !== session?.id) {
    throw Error('Load the affected saved session before recovering its response.');
  }
  return responseRecovery;
}

$('#ag-recovery-retry').onclick = () => action(async () => {
  requireResponseRecovery();
  await execute(true, { ignoreDraft: true });
});
$('#ag-recovery-direct').onclick = () => action(async () => {
  requireResponseRecovery();
  await execute(true, { ignoreDraft: true, direct: true });
});
$('#ag-recovery-guidance').onclick = () => action(async () => {
  requireResponseRecovery();
  const goal = $('#ag-goal');
  if (!goal.value.trim()) {
    goal.value =
      'Use the current request sessionId and numeric step exactly, not values from earlier replies. ' +
      'Inspect the saved state and take one appropriate next step. Do not replay rejected actions.';
  }
  goal.focus();
  goal.scrollIntoView({ block: 'nearest' });
  status('Add any needed guidance, then use Resume / send follow-up.');
});
$('#ag-recovery-new').onclick = () => action(async () => {
  requireResponseRecovery();
  const goal = $('#ag-goal');
  if (!goal.value.trim()) goal.value = session.goal;
  goal.focus();
  status(
    'Goal prepared. Review workspace changes and run permissions, then Start new agent run. ' +
    'The saved run and its file changes remain.',
  );
});
$('#ag-recovery-download').onclick = () => action(async () => {
  const value = requireResponseRecovery();
  const result = await downloadAgent(
    {
      recovery: value,
      ...(state?.id === value.sessionId ? { request: state.lastModelRequest } : {}),
      note: 'Contains the rejected model reply and possibly project/context data. Review before sharing.',
    },
    'agent-response-' + value.sessionId + '-' + value.step + '.json',
  );
  status('Response diagnostics ' + result + ' for session ' + value.sessionId + '.');
});
function formatTerminalResult(response) {
  const result = response?.result && typeof response.result === 'object'
    ? response.result
    : {};
  const lines = [];
  if (result.command) {
    lines.push(translate('Command: {command}', { command: result.command }));
  }
  if (response?.ok) {
    lines.push(
      Number.isInteger(result.exitCode)
        ? result.exitCode === 0
          ? translate('Exit code: {code}', { code: formatNumber(result.exitCode) })
          : translate('Command exited with nonzero status: {code}', {
              code: formatNumber(result.exitCode),
            })
        : translate('Exit code not provided'),
    );
  } else {
    lines.push(
      translate('Command failed: {error}', {
        error: response?.error || translate('Unknown command failure.'),
      }),
    );
  }
  if (result.timedOut) lines.push(translate('Command timed out.'));
  if (result.cancelled) lines.push(translate('Command was cancelled.'));
  if (result.jobId) lines.push(translate('Job ID: {jobId}', { jobId: result.jobId }));
  if (result.stdout) {
    lines.push(translate('Standard output:') + '\n' + result.stdout);
  }
  if (result.stderr) {
    lines.push(translate('Standard error:') + '\n' + result.stderr);
  }
  if (!result.stdout && !result.stderr) {
    lines.push(translate('No standard output or error was produced.'));
  }
  if (result.outputPaged) {
    lines.push(
      translate(
        'Output continues. Open “Read full command output” and use “Read output page” to inspect the rest.',
      ),
    );
  }
  return lines.join('\n\n');
}

function terminalCommandFailed(response) {
  return (
    !response?.ok ||
    (Number.isInteger(response.result?.exitCode) && response.result.exitCode !== 0) ||
    response.result?.timedOut === true ||
    response.result?.cancelled === true
  );
}

function terminalOutcomeMessage(response) {
  const result = response?.result || {};
  if (!response?.ok && response?.error) return response.error;
  if (result.timedOut) return translate('Command timed out.');
  if (result.cancelled) return translate('Command was cancelled.');
  if (Number.isInteger(result.exitCode) && result.exitCode !== 0) {
    return translate('Command exited with nonzero status: {code}', {
      code: formatNumber(result.exitCode),
    });
  }
  if (response?.ok && result.exitCode === 0) {
    return translate('Command completed successfully.');
  }
  if (response?.ok && !Number.isInteger(result.exitCode)) {
    return translate('Command finished; exit code unavailable.');
  }
  return translate('Command failed.');
}

$('#ag-terminal-run').onclick = () => action(async () => {
  if (running) throw Error('Stop the active agent first.');
  if (!session) throw Error('Start or load a command-enabled session first.');
  if (!session.allowCommands) throw Error('Load a command-enabled session before running a manual command.');
  const command = $('#ag-terminal-command').value;
  if (!command) throw Error('Connect to a runtime and select an allowed executable first.');

  let args;
  try {
    args = JSON.parse($('#ag-terminal-args').value);
  } catch {
    throw Error('Enter command arguments as valid JSON, for example ["--version"].');
  }
  if (!Array.isArray(args) || args.some((argument) => typeof argument !== 'string')) {
    throw Error('Arguments must be a JSON array of strings.');
  }

  const timeout = Number($('#ag-terminal-timeout').value);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 600000) {
    throw Error('Timeout must be a whole number between 100 and 600000 milliseconds.');
  }

  controller = new AbortController();
  running = true;
  manualCommandRunning = true;
  controls();
  $('#ag-terminal-result').textContent = '';
  $('#ag-terminal-receipt').hidden = true;
  $('#ag-terminal-receipt').open = false;
  $('#ag-terminal-receipt-json').textContent = '';
  $('#ag-log-read').closest('details').open = false;
  $('#ag-job').value = '';
  resetOutputPaging();
  status('Running the selected command…');
  try {
    const response = await api(
      {
        op: 'manual_command',
        session: session.id,
        args: {
          command,
          args,
          cwd: $('#ag-terminal-cwd').value || '.',
          stdin: $('#ag-terminal-stdin').value,
          timeout,
        },
        callId: uuid(),
      },
      controller.signal,
    );
    $('#ag-terminal-result').textContent = formatTerminalResult(response);
    $('#ag-terminal-receipt-json').textContent = JSON.stringify(response, null, 2);
    $('#ag-terminal-receipt').hidden = false;
    if (response.result?.jobId) {
      $('#ag-job').value = response.result.jobId;
      if (response.result.outputPaged) {
        const stdoutUnread =
          Number.isFinite(response.result.stdoutNextOffset) &&
          Number.isFinite(response.result.stdoutBytes) &&
          response.result.stdoutNextOffset < response.result.stdoutBytes;
        const stderrUnread =
          Number.isFinite(response.result.stderrNextOffset) &&
          Number.isFinite(response.result.stderrBytes) &&
          response.result.stderrNextOffset < response.result.stderrBytes;
        if (stdoutUnread !== stderrUnread) {
          $('#ag-stream').value = stdoutUnread ? 'stdout' : 'stderr';
        }
      }
      resetOutputPaging();
    }
    status(terminalOutcomeMessage(response), terminalCommandFailed(response));
  } catch (error) {
    $('#ag-terminal-result').textContent = translate(
      'Command request failed: {error}',
      { error: error?.message || String(error) },
    );
    throw error;
  } finally {
    manualCommandRunning = false;
    running = false;
    controller = null;
    controls();
    await action(refresh);
  }
});
$('#ag-pause').onclick = () => {
  if (!running || !loopActive) return;
  pausePending = true;
  controls();
  status('Pause requested. The current step will finish before pausing.');
};
$('#ag-steer').onclick = () => action(async () => {
  if (!running || !loopActive || !session) {
    throw Error('Start a run before sending an instruction.');
  }
  const goal = $('#ag-goal');
  const draftText = goal.value.trim();
  if (!draftText) throw Error('Enter follow-up instructions first.');

  const button = $('#ag-steer');
  button.disabled = true;
  try {
    const inputConversion = await agentSTE.apply(draftText, {
      relay: relay(),
      signal: controller?.signal,
      onStatus: (value) => status(value),
    });
    const steeredText = inputConversion?.converted || draftText;
    const event = await api(
      {
        op: 'event',
        session: session.id,
        value: {
          status: 'follow_up',
          text: steeredText,
          ...(inputConversion ? { inputConversion } : {}),
        },
      },
      controller?.signal,
    );

    // Keep edits made while conversion or storage was in progress.
    if (goal.value.trim() === draftText) goal.value = '';
    log(event);
    status('Instruction saved. It will be considered before the next action.');
  } finally {
    button.disabled = !running || !loopActive;
  }
});
const skillFlow = make("button", "Agent workflow designer");
skillFlow.id = "ag-skill-flow";
skillFlow.type = "button";
const skillFlowLoad = { promise: null };
skillFlow.onclick = () =>
  action(async () => {
    const source = new URL(
      "../shared-suite/skill-flow/editor.js?v=workflow-editor-top-dialog-focus-20261213",
      agentScriptURL,
    ).href;
    await loadAgentLibrary(
      "SuiteSkillFlowEditor",
      source,
      skillFlowLoad,
      "skill flow editor",
      (library) => typeof library.open === "function",
    );
    SuiteSkillFlowEditor.open({
      request: api,
      session: () => session,
      canEdit: () => !running,
      draft: async ({ text }) => {
        if (running || !session) {
          throw Error(
            "Load an agent session and stop active runs before drafting a workflow request.",
          );
        }
        const box = $("#ag-goal");
        box.value = text;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        status(
          "Workflow design request added to the draft. Review it, then send it to the Coding Agent.",
        );
      },
    });
  });
$("#ag-close").before(skillFlow);
const mosaicPanel = make('details');
const mosaicTitle = make('summary', 'Optional model mosaic');
const mosaicToggle = make('input');
mosaicToggle.type = 'checkbox';
mosaicToggle.id = 'ag-mosaic-enabled';
const mosaicLabel = make(
  'label',
  'Route each planning, coding and review turn to a configured model ',
);
mosaicLabel.append(mosaicToggle);
mosaicPanel.append(
  mosaicTitle,
  mosaicLabel,
  make(
    'p',
    'One selected model per turn, with a budget for actual model HTTP attempts including retries and paging. Mosaic takes precedence over handoff and advisory consultations for this run. Profile revisions are pinned. No fallback model or tool replay.',
  ),
);
const mosaicProfileStatus = make('p', 'Load saved model profiles to configure mosaic routes.');
mosaicProfileStatus.id = 'ag-mosaic-profile-status';
mosaicProfileStatus.setAttribute('role', 'status');
mosaicProfileStatus.setAttribute('aria-live', 'polite');
mosaicPanel.append(mosaicProfileStatus);

const mosaicSelectors = {};
for (const role of ['plan', 'code', 'review']) {
  const label = make('label', role + ' model ');
  const select = make('select');
  select.id = 'ag-mosaic-' + role;
  select.append(new Option('Choose a saved profile', ''));
  mosaicSelectors[role] = select;
  label.append(select);
  mosaicPanel.append(label);
}

const mosaicBudget = make('input');
mosaicBudget.id = 'ag-mosaic-budget';
mosaicBudget.type = 'number';
mosaicBudget.min = '1';
mosaicBudget.max = '500';
mosaicBudget.value = '100';
const mosaicBudgetLabel = make('label', 'Model calls per session ');
mosaicBudgetLabel.append(mosaicBudget);
mosaicPanel.append(mosaicBudgetLabel);

const mosaicRefresh = make('button', 'Load saved model profiles');
mosaicRefresh.id = 'ag-mosaic-refresh';
mosaicRefresh.type = 'button';
mosaicRefresh.onclick = () => action(() => loadModelPolicies());
mosaicPanel.append(mosaicRefresh);
$('#ag-runtime-details').after(mosaicPanel);

function updateMosaicProfiles() {
  for (const select of Object.values(mosaicSelectors)) {
    const value = select.value || select.dataset.desired || '';
    delete select.dataset.desired;
    select.replaceChildren(
      new Option(
        mosaicProfiles.length ? 'Choose a saved profile' : 'No saved model profiles found',
        '',
      ),
      ...mosaicProfiles.map(
        (profile) => new Option(profile.name || profile.profileId, profile.profileId),
      ),
    );
    select.value = value;
  }
  updateMosaicControls();
  mosaicProfileStatus.textContent = mosaicProfiles.length
    ? 'Loaded ' + mosaicProfiles.length + ' saved model profile' +
      (mosaicProfiles.length === 1 ? '' : 's') +
      '. Choose one for each route.'
    : 'No saved model profiles found. Configure a model profile in relay settings, then load profiles again.';
}
async function selectMosaicProfile(request, signal) {
  const hasSavedPolicy =
    state?.mosaicPolicy ||
    session.events?.some(
      (event) => event.value?.format === 'codingagentlib/model-mosaic-policy-v1',
    );
  if (!mosaicToggle.checked && !hasSavedPolicy) return null;

  const durable = await api(
    { op: 'model_mosaic_state', session: session.id },
    signal,
  );
  const observation = [...(request.events || [])]
    .reverse()
    .find((event) => ['observation', 'tool_result'].includes(event.kind))
    ?.value;
  const completedCommand =
    observation?.ok === true &&
    observation.checks?.passed !== false &&
    [
      'run_command',
      'run_script',
      'script_run',
      'nodejs',
      'python3',
      'read_command_output',
    ].includes(observation.tool) &&
    observation.result?.exitCode === 0 &&
    !observation.result?.timedOut &&
    !observation.result?.cancelled;
  const role = request.step === 1
    ? 'plan'
    : completedCommand
      ? 'review'
      : 'code';
  const saved = durable.policy ? { policy: durable.policy } : null;
  const enabled = mosaicToggle.checked;

  if (!enabled && !saved) return null;
  if (!enabled) {
    throw Error(
      'This session has a model mosaic policy. Enable its pinned routes before resuming.',
    );
  }

  const maxCalls = Number(mosaicBudget.value);
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1 || maxCalls > 500) {
    throw Error('Mosaic model-call budget must be 1–500');
  }

  const routes = {};
  for (const [key, select] of Object.entries(mosaicSelectors)) {
    const profile = mosaicProfiles.find((item) => item.profileId === select.value);
    if (!profile) throw Error('Choose saved model profiles for all mosaic roles');
    routes[key] = {
      id: profile.id,
      profileId: profile.profileId,
      ...(typeof profile.name === 'string' ? { name: profile.name } : {}),
      modalities: [...profile.modalities],
    };
  }

  const policy = { enabled: true, maxCalls, routes };
  const comparable = (value) =>
    JSON.stringify({
      enabled: value.enabled,
      maxCalls: value.maxCalls,
      routes: value.routes,
    });
  if (saved && comparable(saved.policy) !== comparable(policy)) {
    throw Error(
      'Mosaic model profiles changed. Restore the pinned configuration or start a new session.',
    );
  }
  if (!saved) {
    const event = await api(
      { op: 'model_mosaic_configure', session: session.id, policy },
      signal,
    );
    log(event);
  }

  state.mosaicCalls = Math.max(state.mosaicCalls || 0, durable.calls);
  state.mosaicPolicy = policy;
  if (state.mosaicCalls >= maxCalls) {
    throw Error('Mosaic model-call budget exhausted');
  }

  const profile = routes[role];
  const supportedMedia = new Set(['image', 'audio', 'file']);
  const kinds = [
    ...new Set([
      'text',
      ...(request.multimodalReferences || [])
        .map((media) => media.type)
        .filter((type) => supportedMedia.has(type)),
    ]),
  ];
  if (kinds.some((kind) => !profile.modalities.includes(kind))) {
    throw Error('Selected mosaic model does not support the current input media');
  }

  const event = await api(
    {
      op: 'event',
      session: session.id,
      value: {
        format: 'codingagentlib/model-mosaic-v1',
        status: 'model_mosaic_route',
        role,
        model: profile.id,
        profileId: profile.profileId,
        step: request.step,
      },
    },
    signal,
  );
  log(event);
  request.modelMosaic = { role, model: profile.id };
  state.mosaicRoute = { role, model: profile.id, step: request.step };
  return profile;
}
const browseFiles = make('button', 'Browse intermediate files');
browseFiles.id = 'ag-browse-files';
browseFiles.type = 'button';
browseFiles.onclick = () => action(() => {
  if (!session) throw Error('Start or load an agent session first.');
  const link = document.createElement('a');
  link.href = '/shared-agent/files.html?session=' + encodeURIComponent(session.id);
  link.target = '_blank';
  link.rel = 'noopener';
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
});
$('#ag-close').before(browseFiles);
const inspectRun = make('button', 'Inspect run files');
inspectRun.id = 'ag-inspect';
inspectRun.type = 'button';
const inspectorLoad = { promise: null };
inspectRun.onclick = () => action(async () => {
  if (!session) throw Error('Start or load an agent run before inspecting its files.');
  const source = new URL(
    'inspect.js?v=inspect-live-region-order-20261213',
    agentScriptURL,
  ).href;
  await loadAgentLibrary(
    'SuiteAgentInspector',
    source,
    inspectorLoad,
    'run file inspector',
    (library) => typeof library.open === 'function',
  );
  await SuiteAgentInspector.open(session);
});
$('#ag-close').before(inspectRun);
$('#ag-connect').onclick = () => action(connect);
$('#ag-start').onclick = () => action(() => execute(false));
$('#ag-resume').onclick = () => action(() => execute(true));
$('#ag-continue').onclick = () => continueRun?.();
$('#ag-stop').onclick = () => {
  if (refreshingContext && !running) {
    status(translate('Stopping context refresh…'));
    contextRefreshController?.abort();
    return;
  }

  controller?.abort();
  if (!running) return;
  status(
    manualCommandRunning
      ? translate('Stop requested. Waiting for the current command to finish…')
      : translate('Stop requested. Waiting for the current agent operation to finish…'),
  );
  if (session && !agentSTE.busy()) {
    api({ op: 'cancel', session: session.id }).catch((error) => {
      status('Cancel request failed: ' + (error?.message || String(error)), true);
    });
  }
};
$('#ag-refresh').onclick = () => action(refresh);
async function loadAgentSession(id) {
  if (running) throw Error('Stop the current agent first.');
  if (scriptWorking || scriptLoading) throw Error('Finish the current script operation first.');
  const previousSessionId = session?.id,
    switchingSession = previousSessionId !== id,
    hasSessionSkillDraft = switchingSession && $('#ag-skill-scope').value === 'session' && skillHasDraft(),
    hasMemoryDraft = switchingSession && !!$('#ag-memory-note').value.trim(),
    hasGoalDraft = switchingSession && !!$('#ag-goal').value.trim(),
    unsavedDrafts = switchingSession
      ? [scriptHasDraft() && 'script', hasSessionSkillDraft && 'session skill', hasMemoryDraft && 'memory note'].filter(Boolean)
      : [];
  const loadWarnings = [];
  if (unsavedDrafts.length) {
    loadWarnings.push('Unsaved ' + unsavedDrafts.join(', ') + ' changes will be discarded.');
  }
  if (hasGoalDraft) {
    loadWarnings.push('The goal instructions in the shared command box will remain and will be sent if you resume the loaded session.');
  }
  if (loadWarnings.length && !confirm(loadWarnings.join('\n\n') + '\n\nContinue loading?')) {
    status('Session switch canceled. Your current session and drafts are unchanged.');
    return;
  }
  const sequence = ++sessionLoadSequence;
  sessionLoading = true;
  controls();
  setSkillLoading(skillLoading);
  status('Loading saved agent session…');
  try {
    const loaded = await api({ op: 'session', session: id });
    if (sequence !== sessionLoadSequence) return;
    session = loaded;
    if (switchingSession) {
      outputReadSequence++;
      outputKey = '';
      outputOffset = 0;
      $('#ag-job').value = '';
      $('#ag-command-output').textContent = '';
      $('#ag-log-next').disabled = true;
      changed = [];
      $('#ag-changes').textContent = 'Loading workspace changes…';
      $('#ag-review-files').hidden = true;
      $('#ag-apply-files').hidden = true;
      $('#ag-scripts').textContent = 'Loading working scripts…';
      scriptLoadSequence++;
      loadedScript = '';
      scriptBaseline = '';
      $('#ag-script-path').value = '';
      $('#ag-script-editor').value = '';
      $('#ag-script-status').textContent = '';
      memorySearchSequence++;
      $('#ag-memory-result').removeAttribute('aria-busy');
      $('#ag-memory-result').textContent = '';
      $('#ag-memory-note').value = '';
      memorySearchStatus.textContent = $('#ag-memory-query').value
        ? 'Search again to refresh results for this session.'
        : '';
      skillSearchSequence++;
      $('#ag-skill-list').removeAttribute('aria-busy');
      $('#ag-skill-list').replaceChildren();
      $('#ag-skill-next').disabled = true;
      skillSearchStatus.textContent = $('#ag-skill-query').value
        ? 'Find skills again to refresh results for this session.'
        : '';
      if ($('#ag-skill-scope').value === 'session') {
        loadedSkill = null;
        for (const field of ['id', 'name', 'description', 'content', 'reason']) {
          $('#ag-skill-' + field).value = '';
        }
        $('#ag-skill-enabled').checked = true;
        $('#ag-skill-scope').value = 'workspace';
        $('#ag-skill-meta').textContent = 'No skill loaded.';
        updateSkillDraftStatus();
      }
    }
    const pinnedMosaic = session.events.find(
      (event) => event.kind === 'user' && event.value?.format === 'codingagentlib/model-mosaic-policy-v1',
    )?.value.policy;
    if (pinnedMosaic) {
      mosaicToggle.checked = true;
      mosaicBudget.value = pinnedMosaic.maxCalls;
      for (const [role, profile] of Object.entries(pinnedMosaic.routes)) {
        mosaicSelectors[role].dataset.desired = profile.profileId;
        mosaicSelectors[role].value = profile.profileId;
      }
    }
    if (![...$('#ag-sessions').options].some((option) => option.value === id)) {
      const option = make('option', session.goal);
      option.value = id;
      $('#ag-sessions').append(option);
    }
    $('#ag-sessions').value = id;
    $('#ag-independent-review').checked = !!session.independentReview;
    accessStatus();
    $('#ag-log').replaceChildren();filter.value='all';logSearch.value='';filterLog();
    for (const event of session.events) log(event);
    progress(session.events);
    clearResponseRecovery();
    if (session.status !== 'complete') {
      showResponseRecovery(SuiteCodingAgentLoop.responseRecovery(session.events, session.id));
    }
    const completion = SuiteCodingAgentLoop.completionState(session.events);
    status(completion?.needsFollowUp
      ? 'Loaded ' + completion.outcome + ' run. Review the unfinished tasks and prepare a follow-up to continue.'
      : 'Loaded ' + session.status + ' session. Resume to continue; file changes are already on disk.');
    controls();
    closeLibrary();
    await refresh();
  } finally {
    if (sequence === sessionLoadSequence) {
      sessionLoading = false;
      controls();
      setSkillLoading(skillLoading);
    }
  }
}
$('#ag-load').onclick=()=>action(()=>loadAgentSession($('#ag-sessions').value));
let loadedSkill=null,skillCursor=0,skillQuery='',skillSearchSequence=0,skillLoadSequence=0,skillLoading=false;
const skillSearchStatus=make('p');skillSearchStatus.id='ag-skill-search-status';skillSearchStatus.setAttribute('role','status');$('#ag-skill-list').before(skillSearchStatus);
function skillHasDraft(){
  const fields=['id','name','description','content','reason'];
  if(!loadedSkill)return fields.some(field=>$('#ag-skill-'+field).value.trim());
  return fields.some(field=>$('#ag-skill-'+field).value!==(loadedSkill[field]||''))||
    $('#ag-skill-enabled').checked!==loadedSkill.enabled||
    $('#ag-skill-scope').value!==(loadedSkill.scope==='session'?'session':'workspace');
}
const skillDraftStatus=make('p');skillDraftStatus.id='ag-skill-draft-status';skillDraftStatus.setAttribute('role','status');skillDraftStatus.setAttribute('aria-live','polite');$('#ag-skill-meta').after(skillDraftStatus);
function updateSkillDraftStatus(){
  const message=skillHasDraft()?'Unsaved skill changes. Save revision to apply.':'';
  if(skillDraftStatus.textContent!==message)skillDraftStatus.textContent=message;
}
for(const id of ['id','name','description','content','reason'])$('#ag-skill-'+id).addEventListener('input',updateSkillDraftStatus);
$('#ag-skill-enabled').addEventListener('change',updateSkillDraftStatus);
function confirmSkillReplace(action){
  if (!skillHasDraft()) return true;
  if (confirm('Discard unsaved skill edits before '+action+'?')) return true;
  status('Change canceled. Your skill draft is still open.');
  return false;
}
function setSkillLoading(value) {
  skillLoading = value;
  const locked = value || sessionLoading;
  const panel = $('#ag-skill-search').closest('details');
  const controlIds = [
    'ag-skill-id',
    'ag-skill-name',
    'ag-skill-description',
    'ag-skill-content',
    'ag-skill-reason',
    'ag-skill-enabled',
    'ag-skill-scope',
    'ag-skill-save',
    'ag-skill-history',
    'ag-skill-export',
    'ag-skill-template',
    'ag-skill-import',
    'ag-skill-file',
  ];
  panel.setAttribute('aria-busy', String(locked));
  for (const id of controlIds) $('#' + id).disabled = locked;
}
async function loadSkill(id,revision,{confirmReplace=true}={}){
  if(confirmReplace&&!confirmSkillReplace('loading another skill'))return false;
  const sequence=++skillLoadSequence,sessionId=session?.id;
  setSkillLoading(true);$('#ag-skill-meta').textContent='Loading skill '+id+'…';
  let offset=0,content='',value;
  try{
    do{
      value=await api({op:'skill_read',...(sessionId?{session:sessionId}:{}),id,revision,offset,limit:64000});
      if(sequence!==skillLoadSequence||sessionId!==session?.id)return;
      revision=value.revision;
      content+=value.content;
      if(!value.done&&value.nextOffset<=offset)throw Error('Skill page did not advance');
      offset=value.nextOffset;
    }while(!value.done);
    if(sequence!==skillLoadSequence||sessionId!==session?.id)return;
    loadedSkill={...value,content};
    for(const field of ['id','name','description','content'])$('#ag-skill-'+field).value=loadedSkill[field];
    $('#ag-skill-enabled').checked=value.enabled;
    $('#ag-skill-scope').value=value.scope==='session'?'session':'workspace';
    $('#ag-skill-reason').value='';
    $('#ag-skill-meta').textContent='Revision '+value.revision+' · '+value.evidenceStatus+' · source session '+value.sourceSession;
    updateSkillDraftStatus();
  }catch(error){if(sequence===skillLoadSequence)$('#ag-skill-meta').textContent='Skill could not load: '+(error?.message||String(error));throw error;}
  finally{if(sequence===skillLoadSequence)setSkillLoading(false);}
}
async function findSkills(next = false) {
  if (!next) {
    skillCursor = 0;
    skillQuery = $('#ag-skill-query').value.trim();
  }

  const sequence = ++skillSearchSequence;
  const query = skillQuery;
  const sessionId = session?.id;
  const list = $('#ag-skill-list');
  list.setAttribute('aria-busy', 'true');
  $('#ag-skill-next').disabled = true;
  skillSearchStatus.textContent = next ? 'Loading more skills…' : 'Searching local skills…';
  let value;
  try {
    value = await api({
      op: query ? 'skill_search' : 'skill_list',
      ...(sessionId ? { session: sessionId } : {}),
      ...(query ? { query } : { includeDisabled: true }),
      cursor: skillCursor,
      limit: 20,
    });
  } catch (error) {
    if (sequence === skillSearchSequence) {
      list.removeAttribute('aria-busy');
      skillSearchStatus.textContent = 'Skill search failed: ' + (error?.message || String(error)) +
        (list.children.length ? ' Previous results remain visible; retry to update them.' : '');
    }
    throw error;
  }
  if (
    sequence !== skillSearchSequence ||
    query !== skillQuery ||
    sessionId !== session?.id
  ) return;

  skillCursor = value.nextCursor;
  $('#ag-skill-next').disabled = value.done;
  list.removeAttribute('aria-busy');
  if (!next) list.replaceChildren();
  for (const skill of value.skills) {
    const button = make(
      'button',
      skill.name + ' · v' + skill.revision + (skill.enabled ? '' : ' · disabled'),
    );
    button.type = 'button';
    button.onclick = () => action(() => loadSkill(skill.id, skill.revision));
    list.append(button);
  }
  const count = list.querySelectorAll('button').length;
  if (!count) list.textContent = 'No matching skills.';
  skillSearchStatus.textContent = count + ' skill' + (count === 1 ? '' : 's') + ' shown' +
    (value.done ? ' · end of results' : ' · more available');
}
$('#ag-skill-new').onclick = () => {
  if (!confirmSkillReplace('starting a new skill')) return;
  skillLoadSequence++;
  setSkillLoading(false);
  loadedSkill = null;
  for (const field of ['id', 'name', 'description', 'content', 'reason']) {
    $('#ag-skill-' + field).value = '';
  }
  $('#ag-skill-enabled').checked = true;
  $('#ag-skill-meta').textContent = 'New skill · expected revision 0';
  updateSkillDraftStatus();
};
$('#ag-skill-query').oninput = () => {
  skillSearchSequence++;
  $('#ag-skill-list').removeAttribute('aria-busy');
  $('#ag-skill-next').disabled = true;
  $('#ag-skill-list').replaceChildren();
  skillSearchStatus.textContent = 'Run Find skills to update the results.';
};
$('#ag-skill-search').onclick = () => action(() => findSkills());
$('#ag-skill-next').onclick = () => action(() => findSkills(true));
$('#ag-skill-save').onclick = () => action(async () => {
  const fields = Object.fromEntries(
    ['id', 'name', 'description', 'content', 'reason']
      .map((key) => [key, $('#ag-skill-' + key).value]),
  );
  const scope = $('#ag-skill-scope')?.value || 'workspace';
  const expectedRevision = loadedSkill?.id === fields.id &&
    (loadedSkill.scope || 'workspace') === scope
    ? loadedSkill.revision
    : 0;
  const value = await api({
    op: 'skill_save',
    ...(session ? { session: session.id } : {}),
    ...fields,
    scope,
    enabled: $('#ag-skill-enabled').checked,
    expectedRevision,
  });
  await loadSkill(value.id, scope === 'session' ? undefined : value.revision, { confirmReplace: false });
  status('Saved ' + scope + ' skill revision ' + value.revision);
});
$('#ag-skill-history').onclick = () => action(async () => {
  const id = $('#ag-skill-id').value;
  let cursor = 0;
  const records = [];
  let page;
  do {
    page = await api({
      op: 'skill_history',
      ...(session ? { session: session.id } : {}),
      id,
      cursor,
      limit: 100,
    });
    records.push(...page.revisions);
    cursor = page.nextCursor;
  } while (!page.done);
  $('#ag-skill-result').textContent = JSON.stringify(records, null, 2);
});
$('#ag-skill-export').onclick = () => action(async () => {
  if (!loadedSkill) throw Error('Load or save a skill first.');
  const text = '---\nname: ' + JSON.stringify(loadedSkill.name) +
    '\ndescription: ' + JSON.stringify(loadedSkill.description) +
    '\n---\n\n' + loadedSkill.content;
  const result = await downloadAgent(text, loadedSkill.id + '-SKILL.md', 'text/markdown');
  status('Skill file ' + result + '.');
});
const memorySearchStatus=make('p');memorySearchStatus.id='ag-memory-search-status';memorySearchStatus.setAttribute('role','status');$('#ag-memory-result').before(memorySearchStatus);let memorySearchSequence=0;
const memorySaveStatus=make('p');memorySaveStatus.id='ag-memory-save-status';memorySaveStatus.setAttribute('role','status');memorySaveStatus.setAttribute('aria-live','polite');$('#ag-memory-save').after(memorySaveStatus);
$('#ag-memory-save').onclick = () => action(async () => {
  if (memorySaving) return;
  if (!session) throw Error('Load a session first.');
  const sessionId = session.id;
  const note = $('#ag-memory-note').value;
  memorySaving = true;
  memorySaveStatus.textContent = 'Saving note…';
  controls();
  try {
    const value = await api({
      op: 'memory_store',
      session: sessionId,
      text: note,
      source: 'user note',
    });
    if (session?.id !== sessionId) {
      throw Error('The active session changed while saving. Reload the session before continuing.');
    }
    if ($('#ag-memory-note').value === note) $('#ag-memory-note').value = '';
    $('#ag-memory-result').textContent = JSON.stringify(value, null, 2);
    memorySaveStatus.textContent = 'Memory note saved.';
  } catch (error) {
    memorySaveStatus.textContent = 'Could not save memory note: ' + (error?.message || String(error));
    throw error;
  } finally {
    memorySaving = false;
    controls();
  }
});
$('#ag-memory-query').oninput = () => {
  memorySearchSequence++;
  $('#ag-memory-result').removeAttribute('aria-busy');
  $('#ag-memory-result').textContent = '';
  memorySearchStatus.textContent = 'Run Search memory to refresh results.';
};
$('#ag-memory-search').onclick = () => action(async () => {
  if (!session) throw Error('Load a session first.');
  const sequence = ++memorySearchSequence;
  const sessionId = session.id;
  const result = $('#ag-memory-result');
  result.setAttribute('aria-busy', 'true');
  memorySearchStatus.textContent = 'Searching working memory…';
  try {
    const value = await api({
      op: 'memory_search',
      session: sessionId,
      query: $('#ag-memory-query').value.trim(),
      limit: 20,
    });
    if (sequence !== memorySearchSequence || session?.id !== sessionId) return;
    result.textContent = JSON.stringify(value, null, 2);
    memorySearchStatus.textContent = value.matches?.length
      ? value.matches.length + ' memory result(s).'
      : 'No matching memory notes.';
  } catch (error) {
    if (sequence === memorySearchSequence) {
      memorySearchStatus.textContent = 'Memory search failed: ' + (error?.message || String(error));
    }
    throw error;
  } finally {
    if (sequence === memorySearchSequence) result.removeAttribute('aria-busy');
  }
});
projectBridge=SuiteAgentProject.create({native,tool,api,context,archive:archiveContext,getState:()=>state,getSession:()=>session,review:reviewTakeover});
$('#ag-project-undo').onclick=()=>action(async()=>{await projectBridge.revert();controls();status('Project edit undone.');});
$('#ag-package').onclick = () => action(async () => {
  if (packaging) return;
  if (!session) throw Error('Load or start a session first.');

  const packageSessionId = session.id;
  const packageSession = session;
  const packageButton = $('#ag-package');
  const idleLabel = packageButton.textContent;
  const restoreFocus = document.activeElement === packageButton;
  packaging = true;
  packageButton.textContent = 'Preparing ZIP…';
  controls();
  try {
    if (running) {
      if (loopActive && !continueRun) {
        pausePending = true;
        controls();
        status('Pausing after this step to prepare the result ZIP…');
      }
      while (running && !continueRun) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (session?.id !== packageSessionId) {
      throw Error('The active session changed. Choose a session and prepare its result ZIP again.');
    }

    if (packageSession.tool === tool && $('#ag-context').checked) {
      const current = context();
      if (current !== null) {
        const archived = await archiveContext(current, undefined, packageSessionId, 'the result ZIP');
        if (state && session?.id === packageSessionId) {
          state.context = current;
          state.contextArchive = archived;
        }
      }
    }

    status('Packaging result ZIP…');
    const response = await requestLog.fetch('/api/agent/package', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
      credentials: 'same-origin',
      redirect: 'error',
      body: JSON.stringify({ session: packageSessionId }),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/zip')) {
      const text = await response.text();
      let message;
      try {
        const data = JSON.parse(text);
        if (typeof data?.error === 'string') message = data.error;
      } catch {}
      throw Error(message || 'Result ZIP endpoint unavailable (HTTP ' + response.status + '). Update and restart server/server.py, then retry.');
    }
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (signature[0] !== 80 || signature[1] !== 75 || signature[2] !== 3 || signature[3] !== 4) {
      throw Error('The server returned an invalid or empty ZIP. Retry after checking the runtime logs.');
    }
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = 'agent-' + packageSessionId + '.zip';
    try {
      const destination =
        window.SuiteDiskUI?.getDestination?.() || 'computer';
      const prepared = window.SuiteDiskUI
        ? await SuiteDiskUI.download(anchor)
        : (anchor.click(), true);
      if (prepared === false)
        throw Error('Could not prepare the result ZIP. Check the Virtual disk status and retry.');
      status(
        (destination === 'disk'
          ? 'Result ZIP prepared for saving to Virtual disk. '
          : 'Result ZIP download started. ') +
          'Review RESULT.md and manifest warnings.',
      );
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  } finally {
    packaging = false;
    packageButton.textContent = idleLabel;
    controls();
    if (restoreFocus && !packageButton.disabled && document.activeElement === document.body) {
      packageButton.focus({ preventScroll: true });
    }
  }
});

$('#ag-download').onclick = () => action(async () => {
  if (downloadLoading) return;
  if (!session) throw Error('No session yet.');
  const sessionId = session.id;
  downloadLoading = true;
  controls();
  try {
    const data = await api({ op: 'session', session: sessionId });
    const content = JSON.stringify({ session: data, agentSpec: SuiteCodingAgentSpec }, null, 2);
    const result = await downloadAgent(content, 'agent-' + sessionId + '.json');
    status('Run log ' + result + ' for session ' + sessionId + '.');
  } finally {
    downloadLoading = false;
    controls();
  }
});
async function runScriptOperation(fn) {
  if (scriptWorking) return;
  scriptWorking = true;
  const details = $('#ag-script-editor').closest('details');
  details.setAttribute('aria-busy', 'true');
  controls();
  try {
    await fn();
  } finally {
    scriptWorking = false;
    details.removeAttribute('aria-busy');
    controls();
  }
}
$('#ag-script-save').onclick = () => action(() => runScriptOperation(async () => {
  if (!session) throw Error('Start or load a session first.');
  const sessionId = session.id,
    path = $('#ag-script-path').value,
    content = $('#ag-script-editor').value;
  status('Saving working script…');
  await api({ op: 'script_write', session: sessionId, path, content });
  if (session?.id !== sessionId)
    throw Error('The active session changed while saving. Reload the session before continuing.');
  loadedScript = path;
  scriptBaseline = content;
  await refresh();
  status('Working script saved.');
}));
$('#ag-script-delete').onclick = () => action(async () => {
  if (!session) throw Error('Load a session first.');
  const sessionId = session.id, path = $('#ag-script-path').value;
  const draftWarning = scriptHasDraft()
    ? ' Unsaved editor changes will also be cleared.'
    : '';
  if (!confirm('Delete working script ' + path + '?' + draftWarning)) {
    $('#ag-script-status').textContent = 'Deletion canceled. The working script and editor draft are unchanged.';
    return;
  }
  await runScriptOperation(async () => {
    status('Deleting working script…');
    await api({ op: 'script_delete', session: sessionId, path });
    if (session?.id !== sessionId)
      throw Error('The active session changed while deleting. Reload the session before continuing.');
    loadedScript = '';
    scriptBaseline = '';
    $('#ag-script-path').value = '';
    $('#ag-script-editor').value = '';
    await refresh();
    status('Working script deleted.');
  });
});
let outputOffset = 0;
let outputKey = '';
let outputReadSequence = 0;
const outputPages = new Map();
function outputPagingKey(sessionId, jobId, stream) {
  return JSON.stringify([sessionId, jobId, stream]);
}
function rememberOutputPage(key, offset, done) {
  if (!outputPages.has(key) && outputPages.size >= 100) {
    outputPages.delete(outputPages.keys().next().value);
  }
  outputPages.set(key, { offset, done });
}
function resetOutputPaging() {
  outputReadSequence++;
  const sessionId = session?.id || '';
  const jobId = $('#ag-job').value;
  const stream = $('#ag-stream').value;
  outputKey = outputPagingKey(sessionId, jobId, stream);
  const page = outputPages.get(outputKey);
  outputOffset = page?.offset || 0;
  $('#ag-command-output').textContent = '';
  $('#ag-log-next').disabled = !jobId || !!page?.done;
}
$('#ag-job').addEventListener('input', resetOutputPaging);
$('#ag-stream').addEventListener('change', resetOutputPaging);
async function readOutput(next = false) {
  if (!session) throw Error('Load a session first.');
  const sessionId = session.id;
  const jobId = $('#ag-job').value;
  const stream = $('#ag-stream').value;
  const key = outputPagingKey(sessionId, jobId, stream);
  if (!next || outputKey !== key) {
    outputOffset = next ? outputPages.get(key)?.offset || 0 : 0;
    outputKey = key;
  }
  const sequence = ++outputReadSequence;
  let data;
  try {
    data = await api({
      op: 'output',
      session: sessionId,
      jobId,
      stream,
      offset: outputOffset,
      limit: 12000,
    });
  } catch (error) {
    if (sequence !== outputReadSequence || session?.id !== sessionId) return;
    throw error;
  }
  if (sequence !== outputReadSequence || session?.id !== sessionId) return;
  const outputPanel = $('#ag-command-output');
  outputPanel.textContent = data.text;
  outputPanel.scrollTop = 0;
  outputOffset = data.nextOffset;
  rememberOutputPage(key, data.nextOffset, data.done);
  $('#ag-log-next').disabled = data.done;
  status(
    translate('Command output bytes {start}–{end} of {total}.', {
      start: formatNumber(data.offset),
      end: formatNumber(data.nextOffset),
      total: formatNumber(data.totalBytes),
    }),
  );
}
$('#ag-log-read').onclick=()=>action(()=>readOutput());$('#ag-log-next').onclick=()=>action(()=>readOutput(true));
$('#ag-apply-files').onclick = () => action(async () => {
  if (tool !== 'codeiX' || running) {
    throw Error('Stop or finish the run before importing workspace files.');
  }
  const sourceSessionId = session?.id;
  if (!sourceSessionId) throw Error('Load a session before importing workspace files.');
  const projectBefore = JSON.stringify(project);
  const sourceFiles = changed.map(file => ({ ...file }));
  const changes = [];
  for (const file of sourceFiles) {
    if ((project.aiExcluded || []).includes(file.path)) continue;
    if (file.status === 'deleted') {
      if (project.files.some(item => item.path === file.path)) {
        changes.push({ path: file.path, action: 'delete' });
      }
      continue;
    }
    if (file.bytes > CodeixProject.limits.fileBytes) {
      throw Error(file.path + ' exceeds the codeiX text file limit.');
    }
    const value = await fullText(file.path, sourceSessionId);
    if (session?.id !== sourceSessionId) {
      throw Error('The active session changed while reading workspace files. Reload the session before importing.');
    }
    changes.push({ path: file.path, action: 'write', content: value.text });
  }
  if (session?.id !== sourceSessionId) {
    throw Error('The active session changed while reading workspace files. Reload the session before importing.');
  }
  if (JSON.stringify(project) !== projectBefore) {
    throw Error('The project changed while reading workspace files. Refresh and retry.');
  }
  await projectBridge.applyFiles(changes);
  controls();
  closeLibrary();
  status('Workspace files applied to the current project. Undo project edit is available.');
});
$('#ag-review-files').onclick = () => action(async () => {
  if (tool !== 'codeiX' || running) return;
  const sourceSessionId = session?.id;
  if (!sourceSessionId) throw Error('Load a session before reviewing workspace files.');
  const before = copy(project);
  const sourceFiles = changed.map(file => ({ ...file }));
  const changes = [];
  for (const file of sourceFiles) {
    if ((project.aiExcluded || []).includes(file.path)) continue;
    if (file.status === 'deleted') {
      if (before.files.some(item => item.path === file.path)) {
        changes.push({ path: file.path, action: 'delete' });
      }
      continue;
    }
    if (file.bytes > CodeixProject.limits.fileBytes) {
      throw Error(file.path + ' exceeds the codeiX file size limit. Export/import it separately.');
    }
    const value = await fullText(file.path, sourceSessionId);
    if (session?.id !== sourceSessionId) {
      throw Error('The active session changed while reading workspace files. Reload the session before reviewing.');
    }
    changes.push({ path: file.path, action: 'write', content: value.text });
  }
  if (session?.id !== sourceSessionId) {
    throw Error('The active session changed while reading workspace files. Reload the session before reviewing.');
  }
  CodeixProject.candidate(before, changes);
  closeLibrary();
  selectTab('chat');
  showReview({
    before,
    baseline: CodeixProject.signature(before),
    summary: 'Sync actual runtime file changes into the browser editor. Runtime disk edits have already happened.',
    changes,
    applied: false,
  });
});
window.addEventListener('beforeunload', (event) => {
  if (running || scriptHasDraft() || skillHasDraft()) {
    event.preventDefault();
    event.returnValue = '';
  }
  if (running && session) {
    requestLog.fetch('/api/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
      body: JSON.stringify({ op: 'cancel', session: session.id }),
      keepalive: true,
    }).catch(() => {});
  }
});

const shell = document.querySelector('#sai-panel') || document.querySelector('aside.agent');
const codingOnly = shell.dataset.codingOnly === 'true';
const head = shell.querySelector('.sai-head') || shell.querySelector('.panel-head');
const chatPane = make('div');
chatPane.id = 'suite-chat-pane';
chatPane.setAttribute('role', 'tabpanel');
chatPane.setAttribute('aria-labelledby', 'suite-chat-tab');
for (const child of [...shell.children]) {
  if (child !== head) chatPane.append(child);
}

const tabs = make('div');
tabs.className = 'suite-ai-tabs';
tabs.setAttribute('role', 'tablist');
tabs.setAttribute('aria-label', 'AI assistant mode');
const chatTab = make('button', 'Chat');
const codingTab = make('button', agentPanelTitle);
chatTab.id = 'suite-chat-tab';
codingTab.id = 'suite-agent-open';
for (const [button, pane] of [[chatTab, chatPane], [codingTab, dialog]]) {
  button.type = 'button';
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-controls', pane.id);
  if (!codingOnly || button === codingTab) tabs.append(button);
}

shell.append(tabs, ...(codingOnly ? [] : [chatPane]), dialog);
shell.classList.add('suite-tabbed-chat');
SuiteAgentWindow.mount(shell, { docked: !native });

function selectTab(mode) {
  const coding = codingOnly || mode === 'coding';
  if (shell.id === 'sai-panel') shell.hidden = false;
  else document.body.classList.remove('agent-hidden');
  if (codingOnly && document.querySelector('#toggleAgent')) {
    document.querySelector('#toggleAgent').textContent = 'Hide agent';
  }
  chatPane.hidden = coding;
  dialog.hidden = !coding;
  shell.classList.toggle('suite-coding-active', coding);
  for (const [button, active] of [[chatTab, !coding], [codingTab, coding]]) {
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  }
}

chatTab.onclick = () => {
  selectTab('chat');
  clearTimeout(logAnnouncementTimer);
  logAnnouncementTimer = 0;
  logFilterStatus.textContent = '';
};
codingTab.onclick = () => action(open);
tabs.onkeydown = (event) => {
  if (codingOnly || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const button = event.key === 'Home'
    ? chatTab
    : event.key === 'End'
      ? codingTab
      : document.activeElement === chatTab ? codingTab : chatTab;
  button.focus();
  button.click();
};
if (codingOnly) {
  document.querySelector('#toggleAgent')?.addEventListener('click', () => {
    if (!document.body.classList.contains('agent-hidden')) action(open);
  });
  tabs.hidden = true;
}

const initiallyHidden = shell.hidden;
const initiallyCollapsed = document.body.classList.contains('agent-hidden');
selectTab(codingOnly ? 'coding' : 'chat');
shell.hidden = initiallyHidden;
if (initiallyCollapsed) document.body.classList.add('agent-hidden');

$('#ag-close').onclick = () => {
  clearTimeout(logAnnouncementTimer);
  logAnnouncementTimer = 0;
  logFilterStatus.textContent = '';
  if (shell.id === 'sai-panel') shell.hidden = true;
  else document.body.classList.add('agent-hidden');

  const toggle = document.querySelector('#toggleAgent');
  if (codingOnly && toggle) {
    toggle.textContent = 'Show agent';
    toggle.focus();
  } else if (shell.id === 'sai-panel') {
    document.querySelector('#sai-launch')?.focus();
  } else if (chatTab.isConnected && !chatTab.hidden && shell.getClientRects().length) {
    chatTab.focus();
  } else {
    toggle?.focus();
  }
};
$('#ag-close').setAttribute(
  'aria-label',
  codingOnly ? 'Close assistant' : 'Close AI chat',
);
// Shared conversation utilities work with full source messages, including paged replies.
if(!codingOnly){
const utilities = make('details');
utilities.className = 'suite-conversation-tools';
const utilitiesSummary = make('summary', 'Conversation tools');
utilities.append(utilitiesSummary);
const searchLabel = make('label', 'Search messages');
searchLabel.htmlFor = 'suite-conversation-search';
const search = make('input');
search.id = 'suite-conversation-search';
search.type = 'search';
search.placeholder = 'Search conversation…';
search.setAttribute('aria-label', 'Search conversation');
const matches = make('div');
matches.className = 'suite-conversation-matches';
const matchStatus = make('p');
matchStatus.className = 'ag-sr-only';
matchStatus.setAttribute('role', 'status');
matchStatus.setAttribute('aria-live', 'polite');
matchStatus.setAttribute('aria-atomic', 'true');
let conversationSearchTimer = 0;
let conversationAnnouncementTimer = 0;
let conversationMatchCount = 0;
const exportRow = make('div');
exportRow.className = 'ag-row';
const exportHelp = make(
  'p',
  'Markdown is a readable text transcript. JSON keeps the structured conversation archive and metadata.',
);
function conversation() {
  if (native) return window.SuiteChatConversation?.snapshot() || [];

  const Wisper = window.SuiteWisper;
  if (referenceArchive && Wisper) return Wisper.toTranscript(referenceArchive);
  if (Wisper && (session || state)) {
    return Wisper.toTranscript(Wisper.fromSession(session || state, { app: tool }));
  }
  return [];
}
function conversationArchive(Wisper, messages) {
  if (!native) {
    return referenceArchive || (session || state
      ? Wisper.fromSession(session || state, { app: tool })
      : Wisper.archiveFromMessages({
          conversationId: uuid(),
          app: tool,
          messages: [],
        }));
  }

  const archiveState = window.SuiteChatConversation?.archiveState?.() || {};
  return Wisper.archiveFromMessages({
    conversationId: window.SuiteChatConversation?.id?.() || uuid(),
    app: tool,
    messages,
    createdAt: archiveState.createdAt || undefined,
    participants: archiveState.participants || [],
    attachments: archiveState.attachments || [],
    agentEvents: archiveState.agentEvents || [],
    extensions: archiveState.extensions || undefined,
    parentConversationId: archiveState.parentConversationId || undefined,
  });
}

function conversationMarkdown(messages) {
  const entries = messages.map((message) => {
    const role = typeof message.role === 'string' ? message.role : 'unknown';
    const author = role === 'user' ? 'You' : role === 'assistant' ? 'Assistant' : role;
    const validationFeedback = message.error
      ? '\n\nValidation feedback: ' + message.error
      : '';
    return '## ' + author + '\n\n' + message.text + validationFeedback;
  });
  return '# ' + tool + ' conversation\n\n' + entries.join('\n\n');
}

async function exportConversation(format) {
  try {
    const isJson = format === 'json';
    const Wisper = isJson ? await wisperLibrary() : null;
    const messages = conversation();
    const content = isJson
      ? JSON.stringify(conversationArchive(Wisper, messages), null, 2)
      : conversationMarkdown(messages);
    const mimeType = isJson ? 'application/json' : 'text/markdown';
    const extension = isJson ? 'wisper.json' : 'md';
    const result = await downloadAgent(
      content,
      tool + '-conversation.' + extension,
      mimeType,
    );
    setConversationStatus(
      'Conversation ' + result + ' as ' + (isJson ? 'JSON.' : 'Markdown.'),
    );
  } catch (error) {
    setConversationStatus(error?.message || String(error), true);
  }
}
for (const [label, format] of [
  ['Export Markdown', 'md'],
  ['Export JSON', 'json'],
]) {
  const button = make('button', label);
  button.type = 'button';
  button.onclick = () => exportConversation(format);
  exportRow.append(button);
}
function renderConversationSearch() {
  const query = search.value.trim().toLowerCase();
  matches.replaceChildren();
  if (!query) {
    conversationMatchCount = 0;
    return;
  }

  const found = conversation()
    .map((message, index) => ({
      ...message,
      index,
      matchStart: message.text.toLowerCase().indexOf(query),
    }))
    .filter(message => message.matchStart >= 0);
  conversationMatchCount = found.length;
  matches.append(
    make(
      'p',
      found.length + ' matching message' + (found.length === 1 ? '' : 's'),
    ),
  );

  for (const message of found) {
    const item = make('p');
    const author = message.role === 'user' ? 'You' : 'Assistant';
    const label = make('b', author + ' · message ' + (message.index + 1));
    const excerpt = message.text.slice(
      Math.max(0, message.matchStart - 80),
      message.matchStart + query.length + 180,
    );
    item.append(label, make('span', ' …' + excerpt + '…'));
    matches.append(item);
  }
}

function clearConversationSearchTimers() {
  clearTimeout(conversationSearchTimer);
  clearTimeout(conversationAnnouncementTimer);
  conversationSearchTimer = 0;
  conversationAnnouncementTimer = 0;
}

function scheduleConversationSearch() {
  clearConversationSearchTimers();
  matches.replaceChildren();
  matchStatus.textContent = '';
  conversationSearchTimer = setTimeout(() => {
    conversationSearchTimer = 0;
    renderConversationSearch();
  }, 120);
  conversationAnnouncementTimer = setTimeout(() => {
    conversationAnnouncementTimer = 0;
    if (!search.value.trim()) return;
    const suffix = conversationMatchCount === 1 ? '' : 's';
    matchStatus.textContent =
      conversationMatchCount + ' matching message' + suffix + '.';
  }, 650);
}

search.oninput = scheduleConversationSearch;
utilities.addEventListener('toggle', () => {
  if (!utilities.open) {
    clearConversationSearchTimers();
  } else if (search.value.trim() && !matches.children.length) {
    renderConversationSearch();
  }
});
let undoConversation = null;
const loadConversation = make('button', 'Load conversation');
const restoreConversation = make('button', 'Undo conversation load');
const conversationFile = make('input');
const conversationStatus = make('p');
loadConversation.type = 'button';
restoreConversation.type = 'button';
restoreConversation.disabled = true;
conversationFile.type = 'file';
conversationFile.id = 'suite-conversation-file';
conversationFile.accept = '.json,.wisper,application/json';
conversationFile.hidden = true;
conversationFile.dataset.diskLabel = 'Load AI conversation';
conversationStatus.setAttribute('role', 'status');
function setConversationStatus(message, isError = false) {
  conversationStatus.classList.toggle('ag-error', isError);
  conversationStatus.setAttribute('role', isError ? 'alert' : 'status');
  conversationStatus.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  conversationStatus.textContent = message;
}
loadConversation.onclick = () => conversationFile.click();
const reportConversationImportCanceled = () => {
  setConversationStatus('Conversation import canceled. The current conversation is unchanged.');
  loadConversation.focus({ preventScroll: true });
};
conversationFile.addEventListener('cancel', reportConversationImportCanceled);

conversationFile.onchange = async () => {
  try {
    const file = conversationFile.files[0];
    if (!file) {
      reportConversationImportCanceled();
      return;
    }

    const decoded = JSON.parse(await file.text());
    const Wisper = await wisperLibrary();
    const archive = Wisper.fromLegacy(decoded, tool);
    const messageCount = archive.messages.length;
    if (native) {
      const messages = Wisper.toTranscript(archive).map(message => ({
        role: ['user', 'assistant'].includes(message.role)
          ? message.role
          : 'assistant',
        referenceRole: ['user', 'assistant'].includes(message.role)
          ? undefined
          : message.role,
        text: message.text,
        ...(message.media ? { media: message.media } : {}),
        id: message.id,
        turnId: message.turnId,
        sequence: message.sequence,
        createdAt: message.createdAt,
        replyTo: message.replyTo,
        status: message.status,
        interactions: message.interactions,
        extensions: message.extensions,
        contentBlocks: message.contentBlocks,
      }));
      undoConversation = window.SuiteChatConversation.load(messages, archive);
    } else {
      const previousArchive = referenceArchive;
      referenceArchive = archive;
      undoConversation = () => {
        referenceArchive = previousArchive;
      };
    }

    restoreConversation.disabled = false;
    setConversationStatus(native
      ? 'Loaded ' + messageCount + ' messages as reference history. Current content and attachments are unchanged.'
      : 'Loaded ' + messageCount + ' messages for reference and export. The coding-agent session was not changed.');
    matches.replaceChildren();
    search.value = '';
  } catch (error) {
    setConversationStatus(error?.message || String(error), true);
  } finally {
    conversationFile.value = '';
  }
};

restoreConversation.onclick = () => {
  try {
    undoConversation?.();
    undoConversation = null;
    restoreConversation.disabled = true;
    setConversationStatus('Previous conversation restored.');
    matches.replaceChildren();
    search.value = '';
  } catch (error) {
    setConversationStatus(error?.message || String(error), true);
  }
};

exportRow.append(loadConversation, restoreConversation);
utilities.append(conversationFile, conversationStatus);
utilities.append(searchLabel, search, exportHelp, exportRow, matches, matchStatus);
chatPane.prepend(utilities);
chatPane.addEventListener("keydown", (event) => {
  const isSubmitShortcut =
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key === "Enter" &&
    ["sai-prompt", "prompt"].includes(event.target.id);
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    !isSubmitShortcut
  )
    return;

  event.preventDefault();
  const form = event.target.closest("form");
  if (form?.reportValidity()) form.requestSubmit();
});
}
const questionPanel = make('section');
questionPanel.id = 'ag-question';
questionPanel.hidden = true;
questionPanel.setAttribute('aria-label', 'Agent needs your input');
questionPanel.setAttribute('aria-live', 'polite');
questionPanel.append(make('strong', 'Agent needs your input'));

const questionText = make('p');
questionText.id = 'ag-question-text';
const questionActions = make('div');
questionActions.className = 'ag-row';
questionActions.style.margin = '6px 0 0';

const resolveQuestion = make('button', 'Apply default resolution');
resolveQuestion.id = 'ag-question-resolve';
resolveQuestion.type = 'button';
resolveQuestion.className = 'ag-primary';
resolveQuestion.onclick = () => {
  const question = SuiteAgentWorkflows.openQuestion(taskEvents);
  if (!question) return;
  const resolution =
    SuiteAgentWorkflows.defaultResolution?.(question.text) ||
    'Proceed with an alternative approach without repeating previous actions.';
  const goal = $('#ag-goal');
  const draft = goal.value.trim();
  setGoalDraft(goal, (draft ? draft + '\n\n' : '') + resolution);
  goal.focus();
  status('Default resolution drafted. Click Resume / send follow-up to continue.');
};

const draftAnswer = make('button', 'Draft an answer');
draftAnswer.type = 'button';
draftAnswer.onclick = () => {
  const question = SuiteAgentWorkflows.openQuestion(taskEvents);
  if (!question) return;
  const resolution = SuiteAgentWorkflows.defaultResolution?.(question.text);
  const goal = $('#ag-goal');
  const draft = goal.value.trim();
  setGoalDraft(
    goal,
    (draft ? draft + '\n\n' : '') +
      'Answer to: ' + question.text +
      '\nMy answer: ' + (resolution ? resolution : ''),
  );
  goal.focus();
  status('Answer draft added. Review it, then use Resume / send follow-up.');
};

questionActions.append(resolveQuestion, draftAnswer);
questionPanel.append(questionText, questionActions);
$('#ag-goal').before(questionPanel);
const workflow = make('details');
workflow.className = 'ag-details';
workflow.id = 'ag-workflows';
workflow.append(make('summary', 'Task presets and handoff'));

const presetSelect = make('select');
presetSelect.id = 'ag-preset';
presetSelect.setAttribute('aria-label', 'Task preset');
const presetName = make('input');
presetName.id = 'ag-preset-name';
presetName.placeholder = 'Name for your reusable task';
presetName.setAttribute('aria-label', 'Custom task preset name');
const workflowStatus = make('p');
workflowStatus.id = 'ag-workflow-status';
workflowStatus.setAttribute('role', 'status');
workflowStatus.setAttribute('aria-live', 'polite');
workflowStatus.setAttribute('aria-atomic', 'true');
let customPresets = [];
const presetKey = 'suite-agent-task-presets-v1';
try {
  customPresets = SuiteAgentWorkflows.validatePresets(
    JSON.parse(localStorage.getItem(presetKey) || '[]'),
  );
} catch {
  workflowStatus.textContent =
    'Saved presets could not be read. Import a backup to recover them.';
}

let syncPresetActions = () => {};
function renderPresets(preferredSelection = null) {
  const selectedOption = presetSelect.selectedOptions[0];
  const selectedType = preferredSelection?.type || selectedOption?.dataset.presetType;
  const selectedName = preferredSelection?.name || selectedOption?.dataset.presetName;
  presetSelect.replaceChildren();
  for (const [type, values] of [
    ['builtin', SuiteAgentWorkflows.presets],
    ['custom', customPresets],
  ]) {
    for (const [index, preset] of values.entries()) {
      const option = make(
        'option',
        (type === 'custom' ? 'Saved · ' : '') + preset.name,
      );
      option.value = type + ':' + index;
      option.dataset.presetType = type;
      option.dataset.presetName = preset.name;
      presetSelect.append(option);
    }
  }
  const matchingSelection = [...presetSelect.options].find(
    (option) =>
      option.dataset.presetType === selectedType &&
      option.dataset.presetName === selectedName,
  );
  if (matchingSelection) presetSelect.value = matchingSelection.value;
  syncPresetActions();
}
renderPresets();

function persistPresets(next, preferredSelection = null) {
  localStorage.setItem(presetKey, JSON.stringify(next));
  customPresets = next;
  renderPresets(preferredSelection);
}

function presetButton(label, handler) {
  const button = make('button', label);
  button.type = 'button';
  button.onclick = () => {
    try {
      handler();
    } catch (error) {
      workflowStatus.textContent = error?.message || String(error);
    }
  };
  return button;
}

const usePreset = presetButton('Add preset to goal', () => {
  const [type, index] = presetSelect.value.split(':');
  const presets = type === 'custom' ? customPresets : SuiteAgentWorkflows.presets;
  const preset = presets[Number(index)];
  const goal = $('#ag-goal');
  if (!preset) throw Error('Choose a task preset.');
  setGoalDraft(
    goal,
    (goal.value.trim() ? goal.value.trim() + '\n\n' : '') + preset.prompt,
  );
  closeLibrary();
  goal.focus();
  workflowStatus.textContent =
    'Preset added as an editable draft. Permissions are unchanged; no request was sent.';
});

const savePreset = presetButton('Save goal as preset', () => {
  const value = SuiteAgentWorkflows.validatePresets([{
    name: presetName.value,
    prompt: $('#ag-goal').value,
  }])[0];
  const replacesSavedPreset = customPresets.some(
    (preset) => preset.name === value.name,
  );
  if (
    replacesSavedPreset &&
    !window.confirm(
      translate('A saved preset named "{name}" already exists. Replace it?', {
        name: value.name,
      }),
    )
  ) {
    workflowStatus.textContent = translate(
      'Preset save canceled. Saved presets are unchanged.',
    );
    return;
  }
  const next = customPresets
    .filter((preset) => preset.name !== value.name)
    .concat(value);
  persistPresets(next);
  presetSelect.value = 'custom:' + (next.length - 1);
  syncPresetActions();
  workflowStatus.textContent =
    'Saved in this browser. A matching saved name is replaced.';
});

const deletePreset = presetButton('Delete saved preset', () => {
  const [type, index] = presetSelect.value.split(':');
  if (type !== 'custom') throw Error('Built-in presets cannot be deleted.');
  const preset = customPresets[Number(index)];
  if (!preset) throw Error(translate('Choose a saved preset.'));
  if (
    !window.confirm(
      translate('Delete the saved preset "{name}"?', { name: preset.name }),
    )
  ) {
    workflowStatus.textContent = translate(
      'Preset deletion canceled. Saved presets are unchanged.',
    );
    return;
  }
  const next = customPresets.filter(
    (_preset, itemIndex) => itemIndex !== Number(index),
  );
  const nextSelection = next[Math.min(Number(index), next.length - 1)];
  persistPresets(next, {
    type: nextSelection ? 'custom' : 'builtin',
    name: nextSelection?.name || SuiteAgentWorkflows.presets[0]?.name,
  });
  workflowStatus.textContent = 'Saved preset deleted.';
});
deletePreset.disabled = true;
syncPresetActions = () => {
  deletePreset.disabled = !presetSelect.value.startsWith('custom:');
};
presetSelect.addEventListener('change', syncPresetActions);
syncPresetActions();

async function workflowDownload(name, value, type) {
  return downloadAgent(value, name, type);
}

const exportPresets = presetButton('Export saved presets', () => action(async () => {
  const result = await workflowDownload(
    'agent-task-presets.json',
    JSON.stringify({ format: 'suite-agent-presets/v1', presets: customPresets }, null, 2),
    'application/json',
  );
  workflowStatus.textContent = 'Saved presets ' + result + '.';
}));
const presetFile = make('input');
presetFile.type = 'file';
presetFile.id = 'ag-preset-file';
presetFile.accept = '.json,application/json';
presetFile.dataset.diskLabel = 'Import agent task presets';
presetFile.hidden = true;
const importPresets = presetButton('Import presets', () => presetFile.click());
const reportPresetImportCanceled = () => {
  workflowStatus.textContent =
    'Preset import canceled. Saved presets and your current selection are unchanged.';
  importPresets.focus({ preventScroll: true });
};
presetFile.addEventListener('cancel', reportPresetImportCanceled);
presetFile.onchange = async () => {
  try {
    const file = presetFile.files[0];
    if (!file) {
      reportPresetImportCanceled();
      return;
    }
    const value = JSON.parse(await file.text());
    if (value?.format !== 'suite-agent-presets/v1') {
      throw Error('Choose a suite-agent-presets/v1 JSON export.');
    }
    const imported = SuiteAgentWorkflows.validatePresets(value.presets);
    const replacedCount = imported.filter((item) =>
      customPresets.some((preset) => preset.name === item.name),
    ).length;
    const replacementMessage =
      replacedCount === 1
        ? translate(
            'Importing this file will replace one saved preset with a matching name. Continue?',
          )
        : translate(
            'Importing this file will replace {count} saved presets with matching names. Continue?',
            { count: replacedCount },
          );
    if (
      replacedCount &&
      !window.confirm(replacementMessage)
    ) {
      workflowStatus.textContent =
        translate(
          'Preset import canceled. Saved presets and your current selection are unchanged.',
        );
      return;
    }
    const next = customPresets
      .filter((preset) => !imported.some((item) => item.name === preset.name))
      .concat(imported);
    persistPresets(next);
    workflowStatus.textContent =
      'Imported ' + imported.length +
      ' presets; matching saved names were replaced. No tasks were started.';
  } catch (error) {
    workflowStatus.textContent = error?.message || String(error);
  } finally {
    presetFile.value = '';
  }
};

const presetActions = make('div');
presetActions.className = 'ag-row';
presetActions.append(usePreset, savePreset, deletePreset, exportPresets, importPresets);
let importedHandoff = null;
let handoffReadVersion = 0;
const handoffFile = make('input');
handoffFile.id = 'ag-handoff-file';
handoffFile.type = 'file';
handoffFile.accept = '.json,application/json';
handoffFile.hidden = true;
handoffFile.dataset.diskLabel = 'Import coding-agent handoff';
const importHandoff = presetButton('Import handoff', () => handoffFile.click());
const reportHandoffImportCanceled = () => {
  workflowStatus.textContent =
    'Handoff import canceled. The current imported reference is unchanged.';
  importHandoff.focus({ preventScroll: true });
};
handoffFile.addEventListener('cancel', reportHandoffImportCanceled);

const handoffPreview = make('section');
handoffPreview.id = 'ag-handoff-preview';
handoffPreview.hidden = true;
handoffPreview.setAttribute('aria-label', 'Imported handoff reference');
const handoffDescription = make('p');
const handoffDetails = make('details');
const handoffJson = make('pre');
const handoffComparison = make('div');
handoffDetails.append(make('summary', 'Inspect imported reference'), handoffJson);
handoffComparison.id = 'ag-handoff-comparison';
handoffComparison.setAttribute('role', 'status');

const handoffDraft = presetButton('Draft continuation from handoff', () => {
  if (!importedHandoff) throw Error('Import a handoff first.');
  const goal = $('#ag-goal');
  const draft = goal.value.trim();
  setGoalDraft(
    goal,
    (draft ? draft + '\n\n' : '') +
      SuiteAgentWorkflows.continuation(importedHandoff),
  );
  closeLibrary();
  goal.focus();
  workflowStatus.textContent =
    'Continuation drafted. Review the target and instructions, then explicitly start or resume a run. No history, project or permissions were changed.';
});

const handoffCompare = make('button', 'Compare with loaded session');
handoffCompare.type = 'button';
handoffCompare.onclick = () => action(async () => {
  if (handoffCompare.disabled) return;
  if (!session || !importedHandoff) {
    throw Error('Import a handoff and load a session first.');
  }
  const sessionId = session.id;
  const source = importedHandoff;
  handoffCompare.disabled = true;
  workflowStatus.textContent =
    'Comparing the imported handoff with session ' + sessionId + '…';
  try {
    const current = await api({ op: 'session', session: sessionId });
    if (source !== importedHandoff) {
      workflowStatus.textContent = 'Comparison discarded because the imported handoff changed.';
      return;
    }
    if (session?.id !== sessionId) {
      workflowStatus.textContent = 'Comparison discarded because the loaded session changed.';
      return;
    }

    const local = SuiteAgentWorkflows.handoff(current, SuiteCodingAgentLoop);
    const diff = SuiteAgentWorkflows.compareTasks(source, local);
    handoffComparison.replaceChildren(
      make('p', 'Compared with ' + current.id + ' · ' + local.workspace),
      make('p', diff.note),
    );
    for (const [key, label] of [
      ['added', 'Only in loaded session'],
      ['removed', 'Only in imported handoff'],
      ['changed', 'Changed status or title'],
      ['unchanged', 'Unchanged by ID, title and status'],
    ]) {
      const details = make('details');
      const summary = make('summary', label + ' · ' + diff[key].length);
      const pre = make('pre', JSON.stringify(diff[key], null, 2));
      details.append(summary, pre);
      handoffComparison.append(details);
    }
    workflowStatus.textContent =
      'Compared recorded task metadata only. No tasks or files were changed.';
  } catch (error) {
    workflowStatus.textContent =
      'Could not compare the handoff: ' + (error?.message || String(error));
    throw error;
  } finally {
    handoffCompare.disabled = false;
  }
});

const handoffClear = presetButton('Clear imported reference', () => {
  handoffReadVersion++;
  handoffFile.value = '';
  importedHandoff = null;
  handoffPreview.hidden = true;
  handoffDescription.textContent = '';
  handoffJson.textContent = '';
  handoffComparison.replaceChildren();
  workflowStatus.textContent =
    'Reference cleared. The goal draft and current session are unchanged.';
});
const handoffReferenceActions = make('div');
handoffReferenceActions.className = 'ag-row';
handoffReferenceActions.append(handoffDraft, handoffCompare, handoffClear);
handoffPreview.append(
  make('strong', 'Imported history · reference only'),
  handoffDescription,
  handoffDetails,
  handoffReferenceActions,
  handoffComparison,
);

handoffFile.onchange = async () => {
  const readVersion = ++handoffReadVersion;
  try {
    const file = handoffFile.files[0];
    if (!file) {
      reportHandoffImportCanceled();
      return;
    }
    const sourceText = await file.text();
    if (readVersion !== handoffReadVersion) return;
    const value = SuiteAgentWorkflows.validateHandoff(JSON.parse(sourceText));
    importedHandoff = value;
    handoffDescription.textContent =
      'Source: ' + value.tool + ' · ' + value.sessionId + ' · ' + value.workspace +
      '\nGoal: ' + value.goal + '\n' +
      value.tasks.filter((task) => task.status !== 'done').length +
      ' unfinished tasks · ' + value.commands.length +
      ' historical command results. Current target: ' + tool + ' · ' +
      (health?.workspace || 'check runtime to identify workspace') + '.';
    handoffJson.textContent = JSON.stringify(value, null, 2);
    handoffComparison.replaceChildren();
    handoffPreview.hidden = false;
    workflowStatus.textContent =
      'Handoff imported for inspection. Nothing was applied, started or resumed.';
  } catch (error) {
    if (readVersion === handoffReadVersion) {
      workflowStatus.textContent =
        (error?.message || String(error)) +
        (importedHandoff ? ' The previous reference is unchanged.' : '');
    }
  } finally {
    if (readVersion === handoffReadVersion) handoffFile.value = '';
  }
};

const handoffActions = make('div');
handoffActions.className = 'ag-row';
const handoffExportButtons = [];
let handoffExporting = false;
for (const [label, format] of [
  ['Download handoff Markdown', 'md'],
  ['Download handoff JSON', 'json'],
]) {
  const button = make('button', label);
  button.type = 'button';
  handoffExportButtons.push(button);
  button.onclick = () => action(async () => {
    if (handoffExporting) return;
    if (!session) throw Error('Load or start a session first.');
    const sessionId = session.id;
    handoffExporting = true;
    handoffExportButtons.forEach((exportButton) => {
      exportButton.disabled = true;
      if (exportButton === button) exportButton.textContent = 'Preparing handoff…';
    });
    workflowStatus.textContent =
      'Preparing a point-in-time handoff for session ' + sessionId + '…';
    try {
      const current = await api({ op: 'session', session: sessionId });
      const handoff = SuiteAgentWorkflows.handoff(current, SuiteCodingAgentLoop);
      const result = await workflowDownload(
        'agent-' + sessionId + '-handoff.' + format,
        format === 'json'
          ? JSON.stringify(handoff, null, 2)
          : SuiteAgentWorkflows.markdown(handoff),
        format === 'json' ? 'application/json' : 'text/markdown',
      );
      workflowStatus.textContent =
        'Handoff ' + result + ' for session ' + sessionId +
        '. This is a point-in-time export from recorded observations; ' +
        'use Result ZIP for source files and full logs.';
    } catch (error) {
      workflowStatus.textContent =
        'Could not export the handoff: ' + (error?.message || String(error));
      throw error;
    } finally {
      handoffExporting = false;
      handoffExportButtons.forEach((exportButton, index) => {
        exportButton.disabled = false;
        exportButton.textContent = index === 0
          ? 'Download handoff Markdown'
          : 'Download handoff JSON';
      });
    }
  });
  handoffActions.append(button);
}
handoffActions.append(importHandoff);
workflow.append(
  make('p', 'Presets prepare editable instructions; they do not change permissions or start a run.'),
  presetSelect,
  presetName,
  presetActions,
  presetFile,
  make('h3', 'Continue work elsewhere'),
  handoffActions,
  handoffFile,
  handoffPreview,
  workflowStatus,
);
$('.ag-layout>aside').prepend(workflow);
const taskTools = make('div');
taskTools.className = 'ag-task-tools';
const taskCount = make('span', 'No checklist yet');
taskCount.id = 'ag-task-count';
taskCount.setAttribute('role', 'status');
taskCount.setAttribute('aria-live', 'polite');
taskCount.setAttribute('aria-atomic', 'true');

const taskMeter = make('progress');
taskMeter.id = 'ag-task-meter';
taskMeter.max = 1;
taskMeter.value = 0;
taskMeter.setAttribute('aria-label', 'Completed agent tasks');

const taskFilter = make('select');
taskFilter.id = 'ag-task-filter';
taskFilter.setAttribute('aria-label', 'Filter task checklist');
for (const [value, label] of [
  ['all', 'All tasks'],
  ['remaining', 'Remaining tasks'],
  ['active', 'Active and blocked'],
]) {
  const option = make('option', label);
  option.value = value;
  taskFilter.append(option);
}
taskFilter.onchange = () => progress(taskEvents);

function latestTaskList() {
  return [...taskEvents]
    .reverse()
    .find((event) => event.kind === 'assistant' && Array.isArray(event.value?.tasks))
    ?.value.tasks || [];
}
window.addEventListener('tlal-locale-change', () => {
  const tasks = latestTaskList();
  renderTaskSummary(tasks);
  renderTaskList(tasks);
});

const taskExport = make('button', 'Export checklist');
taskExport.id = 'ag-task-export';
taskExport.type = 'button';
taskExport.disabled = true;
taskExport.onclick = () => action(async () => {
  const tasks = latestTaskList();
  const text =
    '# Agent task checklist\n\n' +
    (session?.goal || '') +
    '\n\n' +
    tasks
      .map((task) => '- [' + (task.status === 'done' ? 'x' : ' ') + '] ' + task.title + ' (' + task.status + ')')
      .join('\n') +
    '\n\nRecorded statuses, not independent verification.\n';
  const result = await downloadAgent(text, 'agent-checklist.md', 'text/markdown');
  status('Agent checklist ' + result + '.');
});

const taskDraft = make('button', 'Draft remaining work');
taskDraft.id = 'ag-task-draft';
taskDraft.type = 'button';
taskDraft.disabled = true;
taskDraft.onclick = () => {
  const remaining = latestTaskList().filter((task) => task.status !== 'done');
  if (!remaining.length) return;
  const goal = $('#ag-goal');
  const draft = goal.value.trim();
  setGoalDraft(
    goal,
    (draft ? draft + '\n\n' : '') +
      'Continue the remaining work using the current project and actual observations. Recheck blockers and verify changes before marking tasks done:\n' +
      remaining.map((task) => '- ' + task.title + ' (' + task.status + ')').join('\n'),
  );
  closeLibrary();
  goal.focus();
  status('Follow-up drafted. Review it before sending or resuming the agent.');
};

taskTools.append(taskCount, taskMeter, taskFilter, taskExport, taskDraft);
$('#ag-tasks').before(taskTools);
const focus=make('button','Focus task');focus.type='button';focus.id='ag-focus';focus.setAttribute('aria-pressed','false');focus.onclick=()=>{const enabled=dialog.classList.toggle('ag-focus-mode');focus.setAttribute('aria-pressed',String(enabled));focus.textContent=enabled?'Show tools':'Focus task';};$('#ag-title').after(focus);
const acceptanceDetails = make('details');
acceptanceDetails.id = 'ag-acceptance';
acceptanceDetails.className = 'ag-details';
acceptanceDetails.append(make('summary', 'Run acceptance checks'));

const acceptanceStatus = make('p', 'No run acceptance rules configured.');
acceptanceStatus.id = 'ag-acceptance-status';
acceptanceStatus.setAttribute('role', 'status');
const acceptanceResults = make('ul');
acceptanceResults.id = 'ag-acceptance-results';

const acceptanceLabel = make('label', 'Rules for new runs · JSON');
acceptanceLabel.htmlFor = 'ag-acceptance-rules';
const acceptanceEditor = make('textarea');
acceptanceEditor.id = 'ag-acceptance-rules';
acceptanceEditor.value = '[]';
acceptanceEditor.spellcheck = false;
acceptanceEditor.setAttribute('aria-label', 'Acceptance rules for new runs');
watchInvalidField(acceptanceEditor);

const acceptanceActions = make('div');
acceptanceActions.className = 'ag-row';
const acceptanceExample = make('button', 'Example: require verify.py');
acceptanceExample.id = 'ag-acceptance-example';
acceptanceExample.type = 'button';
acceptanceExample.onclick = () => {
  acceptanceEditor.value = JSON.stringify(
    [{
      id: 'verify',
      title: 'Verification script succeeds',
      tool: 'run_script',
      match: [{ path: '/path', op: 'equals', value: 'verify.py' }],
      checks: [
        { path: '/exitCode', op: 'equals', value: 0 },
        { path: '/timedOut', op: 'equals', value: false },
        { path: '/cancelled', op: 'equals', value: false },
      ],
      afterEdits: true,
    }],
    null,
    2,
  );
  clearInvalidField(acceptanceEditor);
};

const acceptanceExport = make('button', 'Export acceptance profile');
acceptanceExport.type = 'button';
acceptanceExport.onclick = () => action(async () => {
  const rules = parseAcceptanceRules();
  const result = await workflowDownload(
    'agent-acceptance-profile.json',
    JSON.stringify({ format: 'suite-agent-acceptance/v1', rules }, null, 2),
    'application/json',
  );
  workflowStatus.textContent = 'Acceptance profile ' + result + '.';
});

const acceptanceFile = make('input');
acceptanceFile.type = 'file';
acceptanceFile.id = 'ag-acceptance-file';
acceptanceFile.accept = '.json,application/json';
acceptanceFile.hidden = true;
acceptanceFile.dataset.diskLabel = 'Import agent acceptance profile';
const acceptanceImport = make('button', 'Import acceptance profile');
acceptanceImport.id = 'ag-acceptance-import';
acceptanceImport.type = 'button';
acceptanceImport.onclick = () => acceptanceFile.click();
const reportAcceptanceImportCanceled = () => {
  status('Acceptance profile import canceled. The editor and saved session rules are unchanged.');
  acceptanceImport.focus({ preventScroll: true });
};
acceptanceFile.addEventListener('cancel', reportAcceptanceImportCanceled);
acceptanceFile.onchange = async () => {
  try {
    const file = acceptanceFile.files[0];
    if (!file) {
      reportAcceptanceImportCanceled();
      return;
    }
    const value = JSON.parse(await file.text());
    if (running) {
      throw Error('Stop the current run before preparing another acceptance profile.');
    }
    if (value?.format !== 'suite-agent-acceptance/v1') {
      throw Error('Choose a suite-agent-acceptance/v1 JSON export.');
    }
    const rules = SuiteAgentAcceptance.validate(value.rules);
    acceptanceEditor.value = JSON.stringify(rules, null, 2);
    clearInvalidField(acceptanceEditor);
    status(
      'Acceptance profile prepared for a new run. Saved session rules and permissions are unchanged.',
    );
  } catch (error) {
    status(error?.message || String(error), true);
  } finally {
    acceptanceFile.value = '';
  }
};

const acceptanceReport = make('button', 'Download run acceptance report');
acceptanceReport.type = 'button';
acceptanceReport.onclick = () => action(async () => {
  if (!session) throw Error('Load or start a run first.');
  const value = await api({ op: 'acceptance_report', session: session.id });
  const result = await workflowDownload(
    'agent-' + session.id + '-acceptance.json',
    JSON.stringify(value, null, 2),
    'application/json',
  );
  workflowStatus.textContent = 'Acceptance report ' + result + '.';
});
acceptanceActions.append(
  acceptanceExample,
  acceptanceExport,
  acceptanceImport,
  acceptanceReport,
);
acceptanceDetails.append(
  acceptanceStatus,
  acceptanceResults,
  make(
    'p',
    'Checks are fixed when a run starts. Editing this profile does not change a loaded run. Match filters compare tool arguments; checks compare its latest result. By default later recorded edits make an older pass stale. These comparisons do not certify requirement adequacy or unobserved external changes.',
  ),
  acceptanceLabel,
  acceptanceEditor,
  acceptanceActions,
  acceptanceFile,
);
$('.ag-layout>aside').prepend(acceptanceDetails);

const logTools = make('div');
logTools.className = 'ag-log-tools';
const filter = make('select');
filter.id = 'ag-log-filter';
filter.setAttribute('aria-label', 'Filter agent log');
for (const [value, label] of [
  ['all', 'All activity'],
  ['actions', 'Actions and results'],
  ['errors', 'Errors and response repairs'],
]) {
  const option = make('option', label);
  option.value = value;
  filter.append(option);
}
const logSearch = make('input');
logSearch.id = 'ag-log-search';
logSearch.type = 'search';
logSearch.placeholder = 'Find in activity…';
logSearch.setAttribute('aria-label', 'Find in agent activity');
const logCount = make('p');
logCount.className = 'ag-log-filter-count';
const logFilterStatus = make('p');
logFilterStatus.className = 'ag-sr-only';
logFilterStatus.setAttribute('role', 'status');
logFilterStatus.setAttribute('aria-live', 'polite');
logFilterStatus.setAttribute('aria-atomic', 'true');
let logAnnouncementTimer = 0;
logTools.append(filter, logSearch);
$('#ag-log').before(logTools, logCount, logFilterStatus);
// New events only need their own visibility checked. A user filter change
// deliberately revisits the complete log, including lazily rendered media.
logEmpty = make('p', 'No activity yet. Start or load a run to see its plans and actions.');
logEmpty.id = 'ag-log-empty';
$('#ag-log').after(logEmpty);
function filterLogRow(
  row,
  mode = $('#ag-log-filter')?.value || 'all',
  query = $('#ag-log-search')?.value.trim().toLowerCase() || '',
) {
  const kind = row.dataset.kind;
  const needsErrorText = mode === 'errors' && kind === 'observation';
  const text = query || needsErrorText
    ? payloadText(logPayloads.get(row)) + '\n' + row.textContent
    : '';
  const isAction = mode === 'actions' && ['action', 'observation'].includes(kind);
  const isError = mode === 'errors' && (
    kind === 'protocol_error' ||
    needsErrorText && /"ok": false|"passed": false|"exitCode": [1-9]|error/i.test(text)
  );
  const matchesMode = mode === 'all' || isAction || isError;
  const matchesQuery = !query || text.toLowerCase().includes(query);
  row.hidden = !matchesMode || !matchesQuery;
}
function filterLog() {
  const mode = $('#ag-log-filter')?.value || 'all';
  const query = $('#ag-log-search')?.value.trim().toLowerCase() || '';
  for (const row of $('#ag-log').children) filterLogRow(row, mode, query);
  updateLogEmpty();
}
function updateLogEmpty() {
  const rows = [...$('#ag-log').children];
  const visibleCount = rows.filter((row) => !row.hidden).length;
  logCount.textContent =
    'Showing ' + visibleCount.toLocaleString() + ' of ' + rows.length.toLocaleString() + ' activities.';
  if (!rows.length) {
    logEmpty.textContent = 'No activity yet. Start or load a run to see its plans and actions.';
    logEmpty.hidden = false;
    return;
  }
  logEmpty.textContent = 'No activity matches these filters.';
  logEmpty.hidden = visibleCount > 0;
}
function announceLogCount() {
  logFilterStatus.textContent = '';
  requestAnimationFrame(() => {
    if (!dialog.hidden && dialog.getClientRects().length)
      logFilterStatus.textContent = logCount.textContent;
  });
}
filter.onchange = () => {
  clearTimeout(logAnnouncementTimer);
  logAnnouncementTimer = 0;
  filterLog();
  announceLogCount();
};
logSearch.oninput = () => {
  clearTimeout(logAnnouncementTimer);
  filterLog();
  logAnnouncementTimer = setTimeout(() => {
    logAnnouncementTimer = 0;
    announceLogCount();
  }, 550);
};
filterLog();
const changeDialog = make('dialog');
changeDialog.id = 'ag-change-dialog';
changeDialog.className = 'ag-change-dialog';
changeDialog.setAttribute('aria-labelledby', 'ag-change-title');
changeDialog.innerHTML = [
  '<div class="ag-change-head">',
  '<h2 id="ag-change-title">Workspace change</h2>',
  '<button type="button" id="ag-change-close" aria-label="Close change review">×</button>',
  '</div>',
  '<p id="ag-change-meta"></p>',
  '<p id="ag-change-baseline"></p>',
  '<div class="ag-change-columns">',
  '<section><h3>Recovery / absence baseline</h3><pre id="ag-change-before"></pre></section>',
  '<section><h3>Current workspace file</h3><pre id="ag-change-after"></pre></section>',
  '</div>',
  '<p id="ag-change-page" role="status"></p>',
  '<div class="ag-row">',
  '<button type="button" id="ag-change-prev">Previous page</button>',
  '<button type="button" id="ag-change-next">Next page</button>',
  '<button type="button" id="ag-change-patch">Download file patch</button>',
  '</div>',
  '<p id="ag-change-error" role="alert"></p>',
].join('');
document.body.append(changeDialog);
changeDialog.addEventListener('keydown', (event) => event.stopPropagation());
const cq = (selector) => changeDialog.querySelector(selector);
let changeView = null;
let changeOrigin = null;
const changeLimit = 12000;

function changeControls(busy = false) {
  cq('#ag-change-prev').disabled =
    busy || !changeView?.page || changeView.offset === 0;
  cq('#ag-change-next').disabled =
    busy || !changeView || changeView.page?.done !== false;
  cq('#ag-change-patch').disabled = busy || !changeView?.page?.patchAvailable;
}

async function loadChange(offset) {
  const view = changeView;
  if (!view) return;
  changeControls(true);
  cq('#ag-change-error').textContent = '';
  try {
    const page = await api({
      op: 'change_preview',
      session: view.session,
      path: view.path,
      expectedHash: view.hash,
      ...(view.beforeHash ? { expectedBeforeHash: view.beforeHash } : {}),
      offset,
      limit: changeLimit,
    });
    if (view !== changeView) return;
    view.beforeHash = page.beforeHash;
    view.offset = offset;
    view.page = page;
    cq('#ag-change-title').textContent = page.path;
    cq('#ag-change-meta').textContent =
      'Workspace: ' + view.workspace + ' · ' + page.status +
      ' · ' + page.after.bytes + ' current bytes · ' +
      (page.baselineKind === 'unavailable'
        ? 'baseline unavailable'
        : page.before.bytes + ' baseline bytes') +
      ' · SHA-256 ' + page.hash;
    cq('#ag-change-baseline').textContent =
      page.baselineNote + ' Workspace changes have already occurred; this view is read-only.';
    cq('#ag-change-before').textContent = page.before.available
      ? page.before.text
      : page.before.binary
       ? 'Binary recovery copy; a text preview is unavailable.'
       : 'No recovery copy available.';
    cq('#ag-change-after').textContent = page.after.missing
      ? 'File deleted.'
      : page.after.binary
       ? 'Binary file. Use the result ZIP for its bytes.'
       : page.after.text;
    cq('#ag-change-page').textContent =
      'Character offset ' + offset +
      ' · baseline ' + page.before.totalCharacters + ' characters' +
      ' · current ' + page.after.totalCharacters + ' characters' +
      (page.done ? ' · end of content' : '');
  } catch (error) {
    if (view === changeView) {
      view.page = null;
      cq('#ag-change-error').textContent =
        (error?.message || String(error)) +
        ' No files were changed. Close this view and refresh artifacts to review the latest revision.';
    }
  } finally {
    if (view === changeView) changeControls();
  }
}

async function openChange(file, sourceSession = session) {
  if (!sourceSession) throw Error('Load a session first.');
  if (health?.changeReviewVersion !== 1) {
    throw Error('Update and restart server/server.py, then Check runtime to enable workspace change review.');
  }
  if (running && !continueRun) {
    throw Error('Pause after the current step before inspecting workspace changes.');
  }
  changeView = {
    session: sourceSession.id,
    workspace: sourceSession.workspace || health?.workspace || 'configured workspace',
    path: file.path,
    hash: file.hash,
    offset: 0,
    page: null,
    beforeHash: null,
  };
  cq('#ag-change-before').textContent = 'Loading…';
  cq('#ag-change-after').textContent = 'Loading…';
  cq('#ag-change-title').textContent = file.path;
  cq('#ag-change-meta').textContent = '';
  cq('#ag-change-baseline').textContent = '';
  cq('#ag-change-page').textContent = '';
  changeOrigin = document.activeElement;
  changeDialog.showModal();
  await loadChange(0);
}

cq('#ag-change-close').onclick = () => changeDialog.close();
changeDialog.addEventListener('close', () => {
  if (changeDialog.open) return;
  changeView = null;
  const origin = changeOrigin;
  changeOrigin = null;
  const usableOrigin =
    origin?.isConnected &&
    !origin.disabled &&
    origin.getClientRects().length &&
    !origin.closest('[inert]');
  const target = usableOrigin ? origin : document.querySelector('#ag-review-files');
  const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (
    target?.isConnected &&
    !target.disabled &&
    target.getClientRects().length &&
    !target.closest('[inert]') &&
    (!topDialog || topDialog.contains(target))
  ) {
    target.focus({ preventScroll: true });
  }
});
cq('#ag-change-prev').onclick = () =>
  loadChange(Math.max(0, changeView.offset - changeLimit));
cq('#ag-change-next').onclick = () => loadChange(changeView.page.nextOffset);
cq('#ag-change-patch').onclick = async () => {
  const view = changeView;
  if (!view) return;
  changeControls(true);
  try {
    const value = await api({
      op: 'change_patch',
      session: view.session,
      path: view.path,
      expectedHash: view.hash,
      expectedBeforeHash: view.beforeHash,
    });
    if (view !== changeView) return;
    if (!value.patch) {
      cq('#ag-change-error').textContent =
        'No text differences from the stated recovery baseline.';
      return;
    }
    const url = URL.createObjectURL(new Blob([value.patch], { type: 'text/x-diff' }));
    const anchor = make('a');
    anchor.href = url;
    anchor.download = view.path.split('/').at(-1) + '.patch';
    try {
      const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
      const prepared = window.SuiteDiskUI
        ? await SuiteDiskUI.download(anchor)
        : (anchor.click(), true);
      if (prepared === false) throw Error('Could not prepare the patch export. Check Virtual disk status and retry.');
      cq('#ag-change-error').textContent = destination === 'disk'
        ? 'Patch prepared for saving to Virtual disk.'
        : 'Patch download started.';
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  } catch (error) {
    if (view === changeView) {
      view.page = null;
      cq('#ag-change-error').textContent =
        (error?.message || String(error)) + ' No files were changed.';
    }
  } finally {
    if (view === changeView) changeControls();
  }
};

const wf = make('details');
wf.className = 'ag-details';
wf.innerHTML = `
  <summary>Reusable tools & workflows</summary>
  <p>Versioned library shared by sessions in this relay workspace. Steps call existing file, script or allowed local program tools. Saved definitions never run automatically.</p>
  <div class="ag-row">
    <input data-wf="query" aria-label="Find workflows" placeholder="Search workflows">
    <button data-wf="find">Find / refresh</button>
    <button data-wf="next" disabled>Next page</button>
    <button data-wf="new">New</button>
  </div>
  <div data-wf="list"></div>
  <input data-wf="id" aria-label="Workflow ID" placeholder="workflow-id">
  <label><input data-wf="enabled" type="checkbox" checked>Enabled for reuse</label>
  <div class="ag-row" data-wf="designer-toolbar">
    <button type="button" data-wf="view-visual" aria-pressed="true">Visual designer</button>
    <button type="button" data-wf="view-json" aria-pressed="false">JSON</button>
    <select data-wf="visual-step-tool" aria-label="New workflow step tool">
      <option value="read_file">Read file</option><option value="apply_edits">Apply edits</option>
      <option value="run_command">Run command</option><option value="script_run">Run managed script</option>
    </select>
    <button type="button" data-wf="visual-add">Add step</button>
    <span data-wf="visual-summary" role="status"></span>
  </div>
  <section data-wf="visual-canvas" aria-label="Visual workflow steps"></section>
  <textarea data-wf="definition" aria-label="Workflow definition JSON" rows="14" spellcheck="false"></textarea>
  <p data-wf="meta">No revision loaded.</p>
  <div class="ag-row">
    <button data-wf="save">Save revision</button>
    <button data-wf="export">Export JSON</button>
    <label>Import JSON<input data-wf="import" type="file" accept=".json,application/json" data-disk-label="Import reusable workflow"></label>
  </div>
  <textarea data-wf="inputs" aria-label="Workflow inputs JSON" rows="3">{}</textarea>
  <button data-wf="draft">Draft reuse request</button>
  <button data-wf="runs">Inspect session executions</button>
  <pre data-wf="result"></pre>
`;
dialog.querySelector('aside').prepend(wf);
const wq = name => wf.querySelector('[data-wf="' + name + '"]');
let wfRevision = 0;
let wfLoadedId = '';
let wfCursor = 0;
let wfQuery = '';
let wfListSequence = 0;
let wfSavedSnapshot = '';
let wfUnsavedDraft = false;
let wfVisualMode = true;
let wfVisualSyncing = false;
const wfExample = {
  format: 'suite-tool-workflow/v1',
  name: 'Inspect text with a local program',
  description: 'Read a text file and pass its text to an allowed Python program for line counting.',
  inputs: { file: { type: 'string', required: true } },
  steps: [
    { id: 'read', tool: 'read_file', args: { path: { $input: 'file' } } },
    {
      id: 'count',
      tool: 'run_command',
      args: {
        command: 'python3',
        args: [ '-c', 'import sys; print(len(sys.argv[1].splitlines()))', { $step: 'read', path: '/text' } ],
      },
      checks: [ { path: '/exitCode', op: 'equals', value: 0 } ],
    },
  ],
};

function wfEditorSnapshot() {
  return JSON.stringify({
    id: wq('id').value.trim(),
    enabled: wq('enabled').checked,
    definition: wq('definition').value,
  });
}

function wfHasUnsavedChanges() {
  return wfUnsavedDraft || wfEditorSnapshot() !== wfSavedSnapshot;
}

function wfConfirmReplace() {
  if (!wfHasUnsavedChanges()) return true;
  if (!window.confirm('Replace this workflow draft and discard its unsaved changes?')) {
    status('Change canceled. Your workflow draft is still open.');
    return false;
  }
  return true;
}

function wfMarkSaved() {
  wfSavedSnapshot = wfEditorSnapshot();
  wfUnsavedDraft = false;
  renderWfVisual();
}

const wfStepTemplates = {
  read_file: index => ({ id: 'step_' + index, tool: 'read_file', args: { path: 'README.md' } }),
  apply_edits: index => ({ id: 'step_' + index, tool: 'apply_edits', args: { path: 'file.py', expectedHash: '', edits: [{ find: '', replacement: '' }] } }),
  run_command: index => ({ id: 'step_' + index, tool: 'run_command', args: { command: 'python3', args: ['-m', 'unittest'] } }),
  script_run: index => ({ id: 'step_' + index, tool: 'script_run', args: { libraryId: 'script-id', input: {} } }),
};

function wfDefinitionFromVisual() {
  try {
    const definition = JSON.parse(wq('definition').value || '{}');
    if (!Array.isArray(definition.steps)) definition.steps = [];
    return definition;
  } catch {
    return { ...wfExample, steps: wfExample.steps.map(step => structuredClone(step)) };
  }
}

function wfRenderStepCard(step, index, total) {
  const card = make('article');
  card.className = 'ag-wf-step';
  const heading = make('div');
  heading.className = 'ag-wf-step-head';
  const title = make('strong', (index + 1) + '. ' + (step.tool || 'Unknown tool'));
  const controls = make('div');
  controls.className = 'ag-row';
  const button = (label, action, disabled = false) => {
    const control = make('button', label);
    control.type = 'button';
    control.disabled = disabled;
    control.onclick = () => action(index);
    controls.append(control);
  };
  button('↑', i => wfMoveVisualStep(i, -1), index === 0);
  button('↓', i => wfMoveVisualStep(i, 1), index === total - 1);
  button('Remove', wfRemoveVisualStep);
  heading.append(title, controls);
  const fields = make('div');
  fields.className = 'ag-wf-step-fields';
  const addField = (label, key, value, multiline = false) => {
    const wrapper = make('label', label);
    wrapper.className = 'ag-wf-field';
    const input = multiline ? make('textarea') : make('input');
    input.setAttribute('aria-label', label + ' for step ' + (index + 1));
    input.value = value;
    input.oninput = () => wfUpdateVisualStep(index, key, input.value);
    wrapper.append(input);
    fields.append(wrapper);
  };
  addField('Step ID', 'id', String(step.id ?? 'step_' + (index + 1)));
  if (step.tool === 'read_file') addField('File path', 'args.path', typeof step.args?.path === 'string' ? step.args.path : JSON.stringify(step.args?.path ?? ''));
  else if (step.tool === 'apply_edits' || step.tool === 'run_command' || step.tool === 'script_run') {
    addField(step.tool === 'apply_edits' ? 'File path' : step.tool === 'run_command' ? 'Command' : 'Script library ID',
      step.tool === 'apply_edits' ? 'args.path' : step.tool === 'run_command' ? 'args.command' : 'args.libraryId',
      String(step.tool === 'apply_edits' ? step.args?.path ?? '' : step.tool === 'run_command' ? step.args?.command ?? '' : step.args?.libraryId ?? ''));
    addField('Arguments JSON', 'args-json', JSON.stringify(step.args ?? {}, null, 2), true);
  } else addField('Arguments JSON', 'args-json', JSON.stringify(step.args ?? {}, null, 2), true);
  addField('Checks JSON', 'checks-json', JSON.stringify(step.checks ?? [], null, 2), true);
  card.append(heading, fields);
  return card;
}

function renderWfVisual() {
  if (!wq('visual-canvas')) return;
  const definition = wfDefinitionFromVisual();
  wq('visual-summary').textContent = definition.steps.length + ' step' + (definition.steps.length === 1 ? '' : 's');
  wq('visual-canvas').replaceChildren(...definition.steps.map((step, index) => wfRenderStepCard(step, index, definition.steps.length)));
  wq('visual-canvas').hidden = !wfVisualMode;
  wq('definition').hidden = wfVisualMode;
  wq('view-visual').setAttribute('aria-pressed', String(wfVisualMode));
  wq('view-json').setAttribute('aria-pressed', String(!wfVisualMode));
  for (const name of ['visual-step-tool', 'visual-add', 'visual-summary']) wq(name).hidden = !wfVisualMode;
}

function wfWriteVisualDefinition(definition) {
  wfVisualSyncing = true;
  wq('definition').value = JSON.stringify(definition, null, 2);
  wfVisualSyncing = false;
  renderWfVisual();
}

function wfUpdateVisualStep(index, key, value) {
  const definition = wfDefinitionFromVisual();
  const step = definition.steps[index];
  if (!step) return;
  try {
    if (key === 'args-json' || key === 'checks-json') {
      const parsed = JSON.parse(value);
      step[key === 'args-json' ? 'args' : 'checks'] = parsed;
      wfWriteVisualDefinition(definition);
    } else if (key.startsWith('args.')) {
      step.args ||= {};
      const property = key.slice(5);
      try { step.args[property] = JSON.parse(value); } catch { step.args[property] = value; }
      wfWriteVisualDefinition(definition);
    } else step[key] = value;
    if (!key.startsWith('args.') && key !== 'args-json' && key !== 'checks-json') {
      wq('definition').value = JSON.stringify(definition, null, 2);
      wq('visual-summary').textContent = definition.steps.length + ' step' + (definition.steps.length === 1 ? '' : 's');
    }
  } catch {
    wq('visual-summary').textContent = 'Finish valid JSON in the edited field before continuing.';
  }
}

function wfMoveVisualStep(index, offset) {
  const definition = wfDefinitionFromVisual();
  const target = index + offset;
  if (!definition.steps[target]) return;
  [definition.steps[index], definition.steps[target]] = [definition.steps[target], definition.steps[index]];
  wfWriteVisualDefinition(definition);
}

function wfRemoveVisualStep(index) {
  const definition = wfDefinitionFromVisual();
  definition.steps.splice(index, 1);
  wfWriteVisualDefinition(definition);
}

wq('view-visual').onclick = () => { wfVisualMode = true; renderWfVisual(); };
wq('view-json').onclick = () => { wfVisualMode = false; renderWfVisual(); };
wq('visual-add').onclick = () => {
  const definition = wfDefinitionFromVisual();
  definition.steps.push(wfStepTemplates[wq('visual-step-tool').value](definition.steps.length + 1));
  wfWriteVisualDefinition(definition);
};
wq('definition').addEventListener('input', () => { if (!wfVisualSyncing) renderWfVisual(); });
wq('id').addEventListener('input', () => { wfUnsavedDraft = true; });
wq('enabled').addEventListener('change', () => { wfUnsavedDraft = true; });
wq('inputs').addEventListener('input', () => { wfUnsavedDraft = true; });

let wfEditorBusy = false;
async function withWfEditorLock(callback) {
  if (wfEditorBusy) throw Error('A workflow editor action is still running. Wait for it to finish.');
  const controls = [...wf.querySelectorAll(
    '[data-wf="id"], [data-wf="enabled"], [data-wf="definition"], [data-wf="inputs"], ' +
    '[data-wf="save"], [data-wf="new"], [data-wf="import"], [data-wf="clone"], ' +
    '[data-wf="draft"], [data-wf="defaults"]',
  )];
  const originalFocus = document.activeElement;
  const previousDisabled = controls.map(control => control.disabled);
  wfEditorBusy = true;
  wf.setAttribute('aria-busy', 'true');
  controls.forEach(control => { control.disabled = true; });
  try {
    return await callback();
  } finally {
    controls.forEach((control, index) => {
      if (control.isConnected) control.disabled = previousDisabled[index];
    });
    wfEditorBusy = false;
    wf.removeAttribute('aria-busy');
    if (document.activeElement === document.body && originalFocus?.isConnected && !originalFocus.disabled) {
      originalFocus.focus({ preventScroll: true });
    }
  }
}

wfMarkSaved();
window.addEventListener('beforeunload', event => {
  if (!wfHasUnsavedChanges()) return;
  event.preventDefault();
  event.returnValue = '';
});

function wfSession() {
  if (![ 1, 2 ].includes(health?.workflowVersion)) {
    throw Error('Restart the updated server and Check runtime to use workflow management.');
  }
}

async function loadWorkflowRevision(id, revision) {
  wfSession();
  const value = await api({
    op: 'workflow_read',
    ...(session ? { session: session.id } : {}),
    id,
    revision,
  });
  wfLoadedId = value.id;
  wfRevision = value.revision;
  clearWfHistory();
  wq('id').value = value.id;
  wq('enabled').checked = value.enabled;
  wq('definition').value = JSON.stringify(value.definition, null, 2);
  wq('meta').textContent = 'Revision ' + value.revision + ' · ' + value.evidenceStatus + ' · ' + value.note;
  wfMarkSaved();
}

async function wfLoad(id, revision) {
  if (!wfConfirmReplace()) return;
  await withWfEditorLock(() => loadWorkflowRevision(id, revision));
  wq('id').focus({ preventScroll: true });
}

async function wfFind(next = false) {
  wfSession();
  if (!next) {
    wfCursor = 0;
    wfQuery = wq('query').value.trim();
  }
  const sequence = ++wfListSequence;
  const query = wfQuery;
  const cursor = wfCursor;
  const value = await api({
    op: 'workflow_list',
    ...(session ? { session: session.id } : {}),
    query,
    cursor,
    limit: 20,
    includeDisabled: true,
  });
  if (
    sequence !== wfListSequence ||
    query !== wfQuery ||
    query !== wq('query').value.trim()
  ) return;
  wfCursor = value.nextCursor;
  wq('next').disabled = value.done;
  wq('list').replaceChildren();
  for (const item of value.workflows) {
    const itemButton = make(
      'button',
      item.name + ' · v' + item.revision + ' · ' + item.steps + ' steps' +
        (item.enabled ? '' : ' · disabled'),
    );
    itemButton.onclick = () => action(() => wfLoad(item.id, item.revision));
    wq('list').append(itemButton);
  }
  if (!value.workflows.length) wq('list').textContent = 'No matching workflows.';
}

wq('find').onclick = () => action(() => wfFind());
wq('next').onclick = () => action(() => wfFind(true));
wq('new').onclick = () => {
  if (!wfConfirmReplace()) return;
  wfRevision = 0;
  wfLoadedId = '';
  wq('id').value = '';
  clearWfHistory('Save this workflow to create its first revision.');
  wq('enabled').checked = true;
  wq('definition').value = JSON.stringify(wfExample, null, 2);
  wq('meta').textContent = 'New draft. Adapt the executable to the runtime allowlist; file previews may be paged.';
  wfMarkSaved();
  wq('id').focus({ preventScroll: true });
};
wq('save').onclick = () => action(async () => {
  await withWfEditorLock(async () => {
    wfSession();
    if (running) throw Error('Pause or stop the agent before saving a workflow.');
    const id = wq('id').value.trim();
    const value = await api({
      op: 'workflow_save',
      ...(session ? { session: session.id } : {}),
      id,
      expectedRevision: id === wfLoadedId ? wfRevision : 0,
      enabled: wq('enabled').checked,
      definition: JSON.parse(wq('definition').value),
    });
    wfLoadedId = value.id;
    wfRevision = value.revision;
    wq('id').value = value.id;
    wq('meta').textContent = 'Saved revision ' + value.revision + '. Refreshing its stored details…';
    wfMarkSaved();
    await loadWorkflowRevision(value.id, value.revision);
    await wfFind();
  });
  wq('id').focus({ preventScroll: true });
});
wq('export').onclick = () => action(async () => {
  const definition = JSON.parse(wq('definition').value);
  const result = await downloadAgent(
    definition,
    (wq('id').value || 'workflow') + '.json',
  );
  wq('meta').textContent = 'Workflow ' + result + '.';
});
const reportWorkflowImportCanceled = () => {
  wq('meta').textContent =
    'Workflow import canceled. The current workflow draft and saved revisions are unchanged.';
  wq('import').focus({ preventScroll: true });
};
wq('import').addEventListener('cancel', reportWorkflowImportCanceled);
wq('import').onchange = () => {
  const file = wq('import').files[0];
  if (!file) {
    reportWorkflowImportCanceled();
    return;
  }
  return action(async () => {
    try {
      const imported = await withWfEditorLock(async () => {
        let value;
        try {
          value = JSON.parse(await file.text());
        } catch {
          throw Error('The workflow file must contain valid JSON.');
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw Error('The workflow file must contain a JSON object.');
        }
        const definition = value.definition || value;
        if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
          throw Error('The workflow definition must be a JSON object.');
        }
        if (![ 'suite-tool-workflow/v1', 'suite-tool-workflow/v2' ].includes(definition.format)) {
          throw Error('Use a suite-tool-workflow/v1 or v2 file.');
        }
        if (!wfConfirmReplace()) return;
        wfRevision = 0;
        wfLoadedId = '';
        wq('id').value = '';
        clearWfHistory('Save this imported workflow to create its first revision.');
        wq('definition').value = JSON.stringify(definition, null, 2);
        wq('meta').textContent = 'Imported draft only. Choose an ID and Save revision; nothing was executed.';
        wfUnsavedDraft = true;
        return true;
      });
      if (imported) wq('id').focus({ preventScroll: true });
    } finally {
      wq('import').value = '';
    }
  });
};
wq('draft').onclick = () => action(async () => {
  wfSession();
  if (wfHasUnsavedChanges()) {
    throw Error('Save or discard the workflow draft before drafting a reuse request.');
  }
  if (!wfLoadedId || wq('id').value.trim() !== wfLoadedId) {
    throw Error('Load or save a workflow revision first.');
  }
  const inputs = JSON.parse(wq('inputs').value);
  if (!inputs || Array.isArray(inputs) || typeof inputs !== 'object') {
    throw Error('Inputs must be a JSON object.');
  }
  const text = 'Read reusable workflow ' + wfLoadedId + ' revision ' + wfRevision +
    ', inspect its applicability and current files, then execute it with inputs ' +
    JSON.stringify(inputs) + '. Inspect all step results and verify the outcome.';
  setGoalDraft($('#ag-goal'), [ $('#ag-goal').value.trim(), text ].filter(Boolean).join('\n\n'));
  closeLibrary();
  $('#ag-goal').focus();
  status('Reuse request drafted. Send or resume when ready; no tools have run.');
});
wq('runs').onclick = () => action(async () => {
  wfSession();
  const value = await api({ op: 'workflow_runs', session: session.id });
  wq('result').textContent = JSON.stringify(value, null, 2);
  wf.querySelectorAll('[data-wf-run]').forEach(element => element.remove());
  for (const run of value.runs) {
    const runSessionId = session.id;
    const inspect = make('button', 'Inspect ' + run.id + ' · ' + run.status + ' · ' + run.runId);
    inspect.dataset.wfRun = run.runId;
    inspect.onclick = () => action(async () => {
      const detail = await api({ op: 'workflow_status', session: runSessionId, runId: run.runId });
      wq('result').textContent = JSON.stringify(detail, null, 2);
    });
    wq('result').before(inspect);

    if (run.status !== 'paused') continue;
    const resume = make('button', 'Draft continuation · ' + run.id);
    resume.dataset.wfRun = run.runId;
    resume.onclick = () => action(async () => {
      if (session?.id !== runSessionId) throw Error('Load the execution session first.');
      const continuation = 'Inspect workflow_status for ' + run.runId +
        ', review the newest instructions and actual child results, then workflow_continue only if still paused and appropriate. Do not restart completed steps.';
      setGoalDraft($('#ag-goal'), [ $('#ag-goal').value.trim(), continuation ].filter(Boolean).join('\n\n'));
      closeLibrary();
      $('#ag-goal').focus();
      status('Continuation request drafted; nothing executed.');
    });
    wq('result').before(resume);
  }
});

const wfVersions = make('div');
wfVersions.className = 'ag-row';
wfVersions.innerHTML = `
  <button data-wf="history">Revision history</button>
  <button data-wf="history-next" disabled>More revisions</button>
  <button data-wf="clone">Clone as new tool</button>
  <label>Compare from <input data-wf="from" type="number" min="1" value="1" aria-label="Compare from revision"></label>
  <label>to <input data-wf="to" type="number" min="1" value="1" aria-label="Compare to revision"></label>
  <button data-wf="compare">Compare revisions</button>
`;
wq('meta').after(wfVersions);

const wfHistory = make('div');
wfHistory.dataset.wf = 'history-list';
wfHistory.setAttribute('aria-live', 'polite');
wfHistory.setAttribute('aria-atomic', 'false');
wfVersions.after(wfHistory);
let wfHistoryCursor = 0;
let wfHistoryId = '';
let wfHistorySequence = 0;
function clearWfHistory(
  message = 'Select “Revision history” to load saved revisions for this workflow.',
) {
  wfHistorySequence += 1;
  wfHistoryCursor = 0;
  wfHistoryId = '';
  wfHistory.setAttribute('aria-busy', 'false');
  wfHistory.replaceChildren(make('p', message));
  wq('history-next').disabled = true;
}

wq('id').addEventListener('input', () => {
  if (wq('id').value.trim() !== wfHistoryId) {
    clearWfHistory(wq('id').value.trim()
      ? 'Select “Revision history” to load saved revisions for this workflow ID.'
      : 'Enter a workflow ID to view its revision history.');
  }
});

async function wfHistoryPage(next = false) {
  wfSession();
  const id = wq('id').value.trim();
  if (!id) {
    clearWfHistory('Load a workflow ID to view its revision history.');
    return;
  }
  if (!next || id !== wfHistoryId) {
    wfHistoryCursor = 0;
    wfHistoryId = id;
    wfHistory.replaceChildren();
  }

  const sequence = ++wfHistorySequence;
  const sid = session?.id;
  wfHistory.setAttribute('aria-busy', 'true');
  let value;
  try {
    value = await api({
      op: 'workflow_history',
      ...(sid ? { session: sid } : {}),
      id,
      cursor: wfHistoryCursor,
      limit: 10,
    });
  } catch (error) {
    if (sequence !== wfHistorySequence) return;
    wfHistory.setAttribute('aria-busy', 'false');
    throw error;
  }
  if (sequence !== wfHistorySequence) return;
  if (session?.id !== sid || wq('id').value.trim() !== id) {
    wfHistory.setAttribute('aria-busy', 'false');
    return;
  }
  wfHistory.setAttribute('aria-busy', 'false');

  wfHistoryCursor = value.nextCursor;
  wq('history-next').disabled = value.done;
  if (!next && !value.revisions.length) {
    wfHistory.append(make('p', 'No saved revisions for this workflow yet.'));
    return;
  }
  for (const record of value.revisions) {
    const row = make('div');
    row.className = 'ag-row';
    row.append(make(
      'span',
      'v' + record.revision + ' · ' + record.name + ' · ' + record.steps +
        ' steps · ' + (record.enabled ? 'enabled' : 'disabled') + ' · ' +
        record.evidenceStatus,
    ));

    const inspect = make('button', 'Inspect v' + record.revision);
    inspect.onclick = () => action(async () => {
      const data = await api({ op: 'workflow_read', session: sid, id, revision: record.revision });
      wq('result').textContent = JSON.stringify(data, null, 2);
    });

    const restore = make('button', 'Stage restore v' + record.revision);
    restore.onclick = () => action(async () => {
      if (running) throw Error('Stop the agent before staging a restore.');
      if (!wfConfirmReplace()) return;
      await withWfEditorLock(async () => {
        const old = await api({ op: 'workflow_read', session: sid, id, revision: record.revision });
        const latest = await api({ op: 'workflow_read', session: sid, id });
        if (session?.id !== sid) throw Error('The loaded session changed. Reload revision history.');

        wfLoadedId = id;
        wfRevision = latest.revision;
        wq('id').value = id;
        wq('enabled').checked = old.enabled;
        wq('definition').value = JSON.stringify(old.definition, null, 2);
        wq('meta').textContent = 'Staged v' + old.revision + ' over latest v' + latest.revision +
          '. Save revision to create v' + (latest.revision + 1) + '; old revisions remain intact.';
        wfUnsavedDraft = true;
      });
      wq('definition').focus({ preventScroll: true });
    });

    row.append(inspect, restore);
    wfHistory.append(row);
  }
}
wq('history').onclick = () => action(() => wfHistoryPage());
wq('history-next').onclick = () => action(() => wfHistoryPage(true));
wq('compare').onclick = () => action(async () => {
  wfSession();
  const result = await api({
    op: 'workflow_compare',
    session: session.id,
    id: wq('id').value.trim(),
    fromRevision: Number(wq('from').value),
    toRevision: Number(wq('to').value),
  });
  wq('result').textContent = JSON.stringify(result, null, 2);
});
wq('clone').onclick = () => {
  if (!wfConfirmReplace()) return;
  wfLoadedId = '';
  wfRevision = 0;
  wq('id').value = '';
  clearWfHistory('Save this cloned workflow to create its first revision.');
  wq('meta').textContent = 'Cloned draft. Choose a new ID and Save revision. Nothing has run.';
  wfUnsavedDraft = true;
  wq('id').focus();
};

const wfPreflight = make('div');
wfPreflight.className = 'ag-row';
wfPreflight.innerHTML = `
  <button data-wf="defaults">Fill input defaults</button>
  <button data-wf="preflight">Validate & check permissions</button>
`;
wq('inputs').after(wfPreflight);
wq('defaults').onclick = () => action(async () => {
  const definition = JSON.parse(wq('definition').value);
  const inputs = JSON.parse(wq('inputs').value);
  if (!inputs || Array.isArray(inputs) || typeof inputs !== 'object') {
    throw Error('Inputs must be a JSON object.');
  }
  for (const [name, spec] of Object.entries(definition.inputs || {})) {
    if (!(name in inputs) && Object.hasOwn(spec, 'default')) inputs[name] = spec.default;
  }
  wq('inputs').value = JSON.stringify(inputs, null, 2);
  status('Defaults filled; existing inputs preserved.');
});
wq('preflight').onclick = () => action(async () => {
  wfSession();
  const result = await api({
    op: 'workflow_preflight',
    session: session.id,
    definition: JSON.parse(wq('definition').value),
    inputs: JSON.parse(wq('inputs').value),
  });
  wq('result').textContent = JSON.stringify(result, null, 2);
});

const library = make('dialog');
library.id = 'ag-library-dialog';
library.setAttribute('aria-labelledby', 'ag-library-title');
library.innerHTML = `
  <div class="ag-head">
    <h2 id="ag-library-title">Skills, workflows & local tools</h2>
    <button type="button" id="ag-library-close" aria-label="Close agent library">×</button>
  </div>
  <p id="ag-library-context"></p>
  <p id="ag-library-status" role="status" aria-live="polite"></p>
  <div class="ag-library-nav" role="tablist" aria-label="Agent library sections"></div>
  <div class="ag-library-content"></div>
`;
document.body.append(library);
library.addEventListener('keydown', (event) => event.stopPropagation());

const libraryTabs = library.querySelector('.ag-library-nav');
const libraryContent = library.querySelector('.ag-library-content');
const libraryPages = new Map();

function showLibraryPage(name) {
  for (const [key, page] of libraryPages) {
    const selected = key === name;
    const tab = libraryTabs.querySelector(
      '[data-library-tab="' + key + '"]',
    );
    page.hidden = !selected;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
}

function addLibraryTab(name, label) {
  const page = make('section');
  const tab = make('button', label);
  page.id = 'ag-library-' + name;
  page.setAttribute('role', 'tabpanel');
  page.setAttribute('aria-labelledby', 'ag-library-tab-' + name);
  page.tabIndex = 0;
  page.hidden = true;
  tab.type = 'button';
  tab.id = 'ag-library-tab-' + name;
  tab.dataset.libraryTab = name;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', page.id);
  tab.setAttribute('aria-selected', 'false');
  tab.tabIndex = -1;
  tab.onclick = () => showLibraryPage(name);
  tab.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const names = [...libraryPages.keys()];
    const index = names.indexOf(name);
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? names.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + names.length) %
          names.length;
    const nextName = names[next];
    showLibraryPage(nextName);
    libraryTabs
      .querySelector('[data-library-tab="' + nextName + '"]')
      .focus();
  };
  libraryTabs.append(tab);
  libraryContent.append(page);
  libraryPages.set(name, page);
  return page;
}

const librarySections = [
  ['run', 'Run setup'],
  ['skills', 'Skills'],
  ['workflows', 'Workflows'],
  ['tools', 'Local tools'],
  ['results', 'Files & results'],
];
for (const [name, label] of librarySections) {
  addLibraryTab(name, label);
}
const skillsPanel = $('#ag-skill-search').closest('details');
skillsPanel.open = true;
libraryPages.get('skills').append(skillsPanel);
wf.open = true;
libraryPages.get('workflows').append(wf);

const localTools = libraryPages.get('tools');
const scriptPanel = $('#ag-script-editor').closest('details');
const terminalPanel = $('#ag-terminal-run').closest('details');
const scripts = $('#ag-scripts');
const scriptsHeading = $('#ag-refresh').previousElementSibling;
if (scriptsHeading?.tagName === 'H3') scriptsHeading.remove();

const libraryRefresh = make('button', 'Refresh local tools');
libraryRefresh.id = 'ag-library-refresh';
libraryRefresh.type = 'button';
libraryRefresh.onclick = () => action(refresh);
localTools.append(
  make(
    'p',
    'Programs use the configured runtime executable allowlist. Working scripts belong to the loaded session; save a workflow that creates a script to reuse it in another session.',
  ),
  libraryRefresh,
  make('h3', 'Working scripts'),
  scripts,
  scriptPanel,
  terminalPanel,
);

const libraryOpen = make('button', 'Skills, workflows & tools');
libraryOpen.id = 'ag-library-open';
libraryOpen.type = 'button';
libraryOpen.setAttribute('aria-haspopup', 'dialog');
libraryOpen.onclick = () => openLibrary();
$('#ag-close').before(libraryOpen);
let libraryOrigin = null;
function openLibrary(name = 'run') {
  if (!library.open) {
    libraryOrigin = document.activeElement;
    library.showModal();
  }
  showLibraryPage(name);
  library.querySelector('#ag-library-context').textContent = session
    ? 'Session ' + session.id + ' · ' + (session.workspace || health?.workspace || 'configured workspace')
    : 'Start or load a session to manage workspace resources.';
  const mainStatus = $('#ag-status');
  const libraryStatus = library.querySelector('#ag-library-status');
  libraryStatus.textContent = mainStatus.textContent;
  libraryStatus.classList.toggle('ag-error', mainStatus.classList.contains('ag-error'));
  libraryStatus.setAttribute('role', mainStatus.getAttribute('role') || 'status');
  libraryStatus.setAttribute('aria-live', mainStatus.getAttribute('aria-live') || 'polite');
  libraryTabs.querySelector('[aria-selected="true"]').focus();
}
function closeLibrary(){if(library.open)library.close();}
document.querySelector('#ag-library-open')?.setAttribute('aria-controls',library.id);
library.querySelector('#ag-library-close').onclick = closeLibrary;
library.addEventListener('close', () => {
  const origin = libraryOrigin;
  libraryOrigin = null;
  const originIsAvailable =
    origin?.isConnected &&
    origin !== document.body &&
    origin !== document.documentElement &&
    !origin.matches(':disabled') &&
    origin.getClientRects().length > 0 &&
    !origin.closest('[inert]');
  const target = originIsAvailable
    ? origin
    : document.querySelector('#ag-library-open');
  const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (
    target?.isConnected &&
    !target.matches(':disabled') &&
    target.getClientRects().length > 0 &&
    (!topDialog || topDialog.contains(target))
  ) {
    target.focus({ preventScroll: true });
  }
});
showLibraryPage('run');
$('#ag-apply-files').classList.add('ag-final-merge');$('#ag-apply-files').title='Merge changed workspace files into the current codeiX project. Undo project edit remains available.';
for(const selector of ['#reviewDialog #apply','#sai-review-dialog #sai-apply','#sai-apply'])document.querySelector(selector)?.classList.add('ag-final-merge');

const recoverPages = make('button', 'Use retained partial as follow-up');
recoverPages.type = 'button';
recoverPages.id = 'ag-page-recover';
recoverPages.hidden = true;
recoverPages.className = 'ag-primary';
recoverPages.onclick = () => action(async () => {
  if (running) throw Error('Finish or stop the current run first.');
  const pages = state?.lastPagingSession || state?.lastRecoverySession;
  const text = window.SuiteChatPaging?.partial(pages);
  if (!text || pages.complete) throw Error('No incomplete reply is available.');

  const reference = JSON.stringify({
    source: 'unverified incomplete model reply; not execution evidence',
    text,
  });
  const followUp = [
    $('#ag-goal').value.trim(),
    'Recover from this retained partial reply. Inspect the current project and actual observations, then produce a fresh plan. Never assume commands in this reference ran.\n' +
      reference,
  ].filter(Boolean).join('\n\n');
  setGoalDraft($('#ag-goal'), followUp);
  $('#ag-paging-mode').value = 'auto';
  controls();
  $('#ag-goal').focus();
  status(
    'Partial reply added to the follow-up draft. Recommended direct-first mode selected. Review and Resume / send follow-up when ready.',
  );
});
$('#ag-status').after($('#ag-paging-status'), $('#ag-paging-progress'), recoverPages);
// Keep every supporting utility in the dedicated tools window.
const runTools = libraryPages.get('run');
const resultTools = libraryPages.get('results');
const sessionTools = $('#ag-connect').closest('.ag-row');
const permissions = $('#ag-edits').closest('.ag-row');
const pagingTools = $('#ag-paging-mode').closest('details');
const safety = $('.ag-safety');
$('#ag-terminal-receipt').after($('#ag-log-read').closest('details'));
const resultExports = make('div');
resultExports.className = 'ag-row';
resultExports.append(
  $('#ag-download'),
  $('#ag-package'),
  $('#ag-task-export'),
  $('#ag-page-request'),
  $('#ag-page-output'),
  $('#ag-page-journal'),
);
runTools.append(
  make('h3', 'Workspace and saved sessions'),
  sessionTools,
  make('h3', 'Run permissions and context'),
  permissions,
  safety,
  pagingTools,
  $('#ag-acceptance'),
);
libraryPages.get('workflows').append($('#ag-workflows'), $('#ag-task-draft'));
localTools.append(
  $('#ag-memory-save').closest('details'),
);

const remainingTools = dialog.querySelector('.ag-layout>aside');
resultTools.append(resultExports, ...remainingTools.childNodes);
remainingTools.remove();
dialog.querySelector('.ag-layout').classList.add('ag-conversation-layout');

runTools.prepend($('#ag-runtime-details'));
libraryOpen.textContent = 'Agent tools';
library.querySelector('#ag-library-title').textContent = 'Coding-agent tools';
const accessSummary = make('p');
accessSummary.id = 'ag-access-summary';
accessSummary.setAttribute('role', 'status');
accessSummary.setAttribute('aria-live', 'polite');
accessSummary.setAttribute('aria-atomic', 'true');
$('#ag-goal').before(accessSummary);

function accessStatus() {
  const summary = document.getElementById('ag-access-summary');
  if (!summary) return;
  const edits = $('#ag-edits').checked;
  const commandCapability = hasAllowedCommands();
  const commands = $('#ag-commands').checked && commandCapability;
  const contextEnabled = $('#ag-context').checked;
  const projectApply = $('#ag-project-apply').checked && contextEnabled && edits;
  const independentReview = $('#ag-independent-review').checked;
  summary.textContent =
    'New run: edits ' + (edits ? 'on' : 'off') +
    ' · commands ' + (commands ? 'on' : 'off') +
    ' · project apply ' + (projectApply ? 'on' : 'off') +
    ' · context ' + (contextEnabled ? 'on' : 'off') +
    ' · independent review ' + (independentReview ? 'on' : 'off') + '.';
  summary.title =
    'Commands require an enabled runtime allowlist. Project apply requires edits and context. Configure permissions in Agent tools → Run setup. Saved runs retain their permissions.';
}

for (const id of [
  'ag-edits',
  'ag-commands',
  'ag-project-apply',
  'ag-context',
  'ag-independent-review',
]) {
  $('#' + id).addEventListener('change', accessStatus);
}
accessStatus();

const inputOptions = make('details');
inputOptions.id = 'ag-input-options';
inputOptions.className = 'ag-details';
inputOptions.append(
  make('summary', 'Input options'),
  steContainer,
  agentResponseMode.select.closest('label'),
  mediaHelp,
);
mediaContainer.after(inputOptions);

const activityOptions = make('details');
activityOptions.id = 'ag-activity-options';
activityOptions.className = 'ag-details';
activityOptions.append(make('summary', 'Filter activity'), logTools);
$('#ag-log').before(activityOptions);

const tracePanel = make('details');
tracePanel.open = false;
tracePanel.id = 'ag-trace';
tracePanel.setAttribute('aria-label', 'Live agent trace');
const traceTitle = make('summary', 'Live trace');
const traceCurrent = make('p', 'No active operation.');
traceCurrent.id = 'ag-trace-current';
traceCurrent.setAttribute('role', 'status');
const traceDetails = make('details');
const traceSummary = make('summary', 'Operation history');
const traceList = make('ol');
traceList.id = 'ag-trace-history';
traceDetails.append(traceSummary, traceList);

const traceExport = make('button', 'Download trace');
traceExport.type = 'button';
traceExport.id = 'ag-trace-export';
traceExport.onclick = () => action(async () => {
  const result = await downloadAgent(
    {
      sessionId: session?.id || null,
      operations: [...traceRecords.values()],
      http: requestLog.snapshot(),
    },
    'coding-agent-trace.json',
  );
  status('Trace ' + result + '.');
});

const traceFilter = make('select');
traceFilter.setAttribute('aria-label', 'Filter live trace');
for (const [value, label] of [
  ['all', 'All operations'],
  ['failed', 'Failed operations'],
  ['tool', 'Tools and recovery'],
  ['model', 'Model requests'],
]) {
  const option = make('option', label);
  option.value = value;
  traceFilter.append(option);
}
traceFilter.onchange = filterTrace;

const traceFollow = make('input');
traceFollow.type = 'checkbox';
traceFollow.checked = true;
const traceLabel = make('label', ' Follow latest operation ');
traceLabel.prepend(traceFollow);
tracePanel.append(
  traceTitle,
  traceCurrent,
  $('#ag-paging-status'),
  traceLabel,
  traceFilter,
  traceExport,
  traceDetails,
);
$('#ag-progress').after(tracePanel);
requestLog.mount(tracePanel, 'ag');
const retryPanel = make('details');
const retryTitle = make('summary', 'Model connection recovery');
const retryLabel = make('label', 'Additional attempts ');
const retrySelect = make('select');
retrySelect.id = 'ag-model-retries';
retrySelect.setAttribute('aria-label', 'Additional model request retries');
for (let attempts = 0; attempts <= 3; attempts++) {
  const option = make('option', attempts === 0 ? 'Off' : String(attempts));
  option.value = String(attempts);
  retrySelect.append(option);
}
retrySelect.value = '2';
const retryPreferenceStatus = createPreferenceStatus('ag-model-retries-status');
try {
  const saved = localStorage.getItem('suite-agent-retries:' + tool);
  if (['0', '1', '2', '3'].includes(saved)) retrySelect.value = saved;
} catch {
  showPreferenceStatus(
    retryPreferenceStatus,
    'Browser storage is unavailable; this retry setting will last only for this page.',
  );
}
retrySelect.onchange = () => {
  savePreference(
    'suite-agent-retries:' + tool,
    retrySelect.value,
    retryPreferenceStatus,
    'Retry setting',
  );
};

const retryHistory = make('ol');
retryHistory.id = 'ag-model-retry-history';
retryHistory.setAttribute('aria-live', 'polite');
retryLabel.append(retrySelect);
retryPanel.append(
  retryTitle,
  retryLabel,
  retryPreferenceStatus,
  make(
    'p',
    'Retries apply only to transient model connection errors and HTTP 408/429/500/502/503/504. Maximum wait per retry is 30 seconds; longer provider cooldowns stop the call. Stop cancels the wait. Tool calls and commands are never replayed. Failed generation attempts may still incur provider charges.',
  ),
  retryHistory,
);
tracePanel.append(retryPanel);
const budgetPanel = make('details');
budgetPanel.append(make('summary', 'Execution checkpoints'));
const toolBudget = make('input');
const timeBudget = make('input');
for (const [input, id, title, max] of [
  [toolBudget, 'ag-tool-budget', 'Tool calls per checkpoint (0 = off)', 100000],
  [timeBudget, 'ag-time-budget', 'Minutes per checkpoint (0 = off)', 1440],
]) {
  input.type = 'number';
  input.id = id;
  input.min = '0';
  input.max = String(max);
  input.step = '1';
  input.value = '0';
  input.setAttribute('aria-label', title);
  const label = make('label', title);
  label.append(input);
  budgetPanel.append(label);
}
const budgetFields = [
  [toolBudget, 'Tool calls per checkpoint', 100000],
  [timeBudget, 'Minutes per checkpoint', 1440],
];
for (const [field] of budgetFields) watchInvalidField(field);
budgetPanel.append(make(
  'p',
  'Optional safe-boundary pauses, in addition to the step budget. Active commands and model calls finish first. Continue starts a new window; Stop still requests cancellation. Limits are captured when starting or resuming a run.',
));
runTools.append(budgetPanel);

function executionLimits() {
  const values = [];
  for (const [field, label, max] of budgetFields) {
    const value = Number(field.value);
    if (!field.value.trim() || !Number.isInteger(value) || value < 0 || value > max) {
      const message = `Enter a whole number for ${label} from 0 to ${max}.`;
      markInvalidField(field, message);
      throw Error(message);
    }
    clearInvalidField(field);
    values.push(value);
  }
  return { maxToolCalls: values[0], maxActiveMs: values[1] * 60000 };
}
const stepPauseField=$('#ag-budget');watchInvalidField(stepPauseField);
async function modelFetch(...args) {
  if (webModelSelect.value) return modelHttpFetch(args[0], args[1]);
  const signal = args[1]?.signal;
  const modelRequest = async (...frames) => {
    if (state?.mosaicPolicy) {
      if (signal?.aborted) throw signal.reason || Error('Cancelled');
      if (state.mosaicCalls >= state.mosaicPolicy.maxCalls) {
        throw Error('Mosaic model-call budget exhausted');
      }
      state.mosaicCalls++;
      const event = await api(
        {
          op: 'model_mosaic_reserve',
          session: session.id,
          step: state.step,
          ...state.mosaicRoute,
        },
        signal,
      );
      log(event);
    }
    return requestLog.fetch(...frames);
  };

  const fetchRequest = (url, init, paging = {}) =>
    window.SuiteChatPaging?.fetch
      ? window.SuiteChatPaging.fetch(url, init, {
        ...paging,
        fetcher: modelRequest,
       })
      : modelRequest(url, init);
  return SuiteAgentModelTransport.run(fetchRequest, args, {
    signal,
    retries: Number(retrySelect.value),
    onRetry: (event) => {
      const message =
        'Model retry ' + event.attempt + '/' + event.maxRetries +
        ' in ' + (event.delayMs / 1000).toFixed(1) + 's · ' +
        (event.httpStatus ? 'HTTP ' + event.httpStatus : event.error);
      status(message);
      traceCurrent.textContent = message;
      const row = make('li', new Date().toLocaleTimeString() + ' · ' + message);
      retryHistory.append(row);
      while (retryHistory.children.length > 20) {
        retryHistory.firstChild.remove();
      }
    },
  });
}
let activeTrace = null;
const traceRows = new Map();
const traceRecords = new Map();
const traceNames = {
  sync: 'Checking runtime and new instructions',
  repair: 'Recording response repair',
  model: 'Requesting next plan',
  tool: 'Executing tool',
  memory: 'Searching working memory',
  skills: 'Finding reusable skills',
  workflows: 'Finding reusable workflows',
  recovery: 'Recovering recorded tool result',
  pause: 'Waiting for Continue',
  finish: 'Saving completion report',
  independent_review: 'Independent review of changes and evidence',
};

function traceOperation(event) {
  if (event.status === 'running' && event.id === 1) {
    traceRows.clear();
    traceRecords.clear();
    traceList.replaceChildren();
  }
  traceRecords.set(event.id, { ...event, sessionId: session?.id || null });
  let row = traceRows.get(event.id);
  if (!row) {
    row = make('li');
    traceRows.set(event.id, row);
    traceList.append(row);
  }

  const description = (traceNames[event.phase] || event.phase) +
    (event.tool ? ' · ' + event.tool : '');
  row.dataset.phase = event.phase;
  row.dataset.status = event.status;
  row.textContent = new Date(event.started).toLocaleTimeString() +
    ' · step ' + event.step + ' · ' + description + ' · ' + event.status +
    (event.status === 'running' ? '' : ' · ' + (event.elapsedMs / 1000).toFixed(1) + 's') +
    (event.error ? ' · ' + event.error : '');

  if (event.status === 'running') {
    activeTrace = { ...event, description };
    tracePanel.dataset.state = 'running';
  } else if (activeTrace?.id === event.id) {
    activeTrace = null;
    tracePanel.dataset.state = event.status;
    traceCurrent.textContent = description + ' · ' + event.status +
      ' · ' + (event.elapsedMs / 1000).toFixed(1) + 's';
  }

  renderTrace();
  filterTrace();
  if (traceFollow.checked && tracePanel.open && traceDetails.open &&
      !row.hidden && dialog.getClientRects().length) {
    row.scrollIntoView({ block: 'nearest' });
  }
}

function filterTrace() {
  for (const row of traceRows.values()) {
    const mode = traceFilter.value;
    row.hidden = mode === 'failed'
      ? row.dataset.status !== 'failed'
      : mode === 'tool'
        ? !['tool', 'recovery'].includes(row.dataset.phase)
        : mode === 'model'
          ? row.dataset.phase !== 'model'
          : false;
  }
}

function renderTrace() {
  if (!activeTrace) return;
  traceCurrent.textContent = activeTrace.description + ' · step ' + activeTrace.step +
    ' · ' + Math.floor((Date.now() - activeTrace.started) / 1000) + 's elapsed' +
    (activeTrace.phase === 'model' ? ' · waiting for provider response' : '');
}
setInterval(renderTrace,1000);

const briefSummary=make('p');briefSummary.id='ag-brief-summary';$('#ag-evidence').after(briefSummary);
const briefDownload = make('button', 'Download working brief');
briefDownload.type = 'button';
briefDownload.id = 'ag-brief-download';
briefDownload.onclick = () => action(async () => {
  if (!session) throw Error('Start or load a session first.');
  const brief = SuiteCodingAgentLoop.workingBrief({
    id: session.id,
    events: state?.id === session.id ? state.events : session.events,
    tools: health?.tools || [],
  });
  const result = await downloadAgent(brief, 'coding-agent-working-brief.json');
  status('Working brief ' + result + '.');
});
libraryPages.get('results').append(briefDownload);

const historyButton = make('button', 'Run history');
historyButton.id = 'ag-history-open';
historyButton.type = 'button';
$('#ag-progress').before(historyButton);

const historyDialog = make('dialog');
historyDialog.id = 'ag-history-dialog';
historyDialog.className = 'sai-dialog';
historyDialog.setAttribute('aria-labelledby', 'ag-history-title');
historyDialog.innerHTML = `
  <div class="ag-head">
    <h2 id="ag-history-title">Agent run history</h2>
    <button type="button" id="ag-history-close">Close</button>
  </div>
  <p>Saved on this server workspace. Browsing does not resume runs or restore old file contents. Request/response captures remain tab-local and are not part of saved session logs.</p>
  <form id="ag-history-form" class="ag-row">
    <input
      id="ag-history-query"
      type="search"
      aria-label="Search agent runs"
      placeholder="Goal, summary or run ID"
    >
    <select id="ag-history-scope" aria-label="Run history app scope">
      <option value="current">This app</option>
      <option value="all">All apps</option>
    </select>
    <select id="ag-history-status" aria-label="Run history status">
      <option value="">All statuses</option>
      <option>running</option>
      <option>paused</option>
      <option>complete</option>
    </select>
    <select id="ag-history-outcome" aria-label="Run history outcome">
      <option value="">All outcomes</option>
      <option>complete</option>
      <option>partial</option>
      <option>blocked</option>
    </select>
    <button id="ag-history-refresh">Search / refresh</button>
  </form>
  <p id="ag-history-count" role="status"></p>
  <div id="ag-history-runs"></div>
  <div class="ag-row">
    <button type="button" id="ag-history-prev">Previous</button>
    <button type="button" id="ag-history-next">Next</button>
  </div>
`;
document.body.append(historyDialog);
historyDialog.addEventListener('keydown', (event) => event.stopPropagation());

const hq = (selector) => historyDialog.querySelector(selector);
let historyCursor = 0;
let historyPage = null;
let historySerial = 0;
async function renderHistory(cursor = 0) {
  const ticket = ++historySerial;
  const previous = hq('#ag-history-prev');
  const next = hq('#ag-history-next');
  if (cursor === 0) {
    historyCursor = 0;
    historyPage = null;
    hq('#ag-history-runs').replaceChildren();
  }
  hq('#ag-history-count').textContent = 'Loading saved runs…';
  previous.disabled = cursor === 0;
  next.disabled = true;

  try {
    const page = await api({
      op: 'run_history',
      tool: hq('#ag-history-scope').value === 'current' ? tool : '',
      status: hq('#ag-history-status').value,
      outcome: hq('#ag-history-outcome').value,
      query: hq('#ag-history-query').value.trim(),
      cursor,
      limit: 20,
    });
    if (ticket !== historySerial || !historyDialog.open) return;

    historyPage = page;
    historyCursor = cursor;
    hq('#ag-history-runs').replaceChildren();
    hq('#ag-history-count').textContent = page.total
      ? Math.min(cursor + 1, page.total) + '–' +
        Math.min(cursor + page.runs.length, page.total) + ' of ' + page.total + ' runs'
      : 'No matching runs.';
    previous.disabled = cursor === 0;
    next.disabled = page.done;

    for (const run of page.runs) {
      const row = make('article');
      row.dataset.runId = run.id;
      row.append(
        make('h3', run.goal),
        make(
          'p',
          run.tool + ' · ' + run.status +
            (run.outcome ? ' / ' + run.outcome : '') +
            (run.active ? ' · tool active' : '') +
            ' · ' + run.toolCalls + ' tool calls · ' + run.failures + ' failures',
        ),
        make(
          'p',
          'Created ' + new Date(run.createdAt).toLocaleString() +
            ' · Updated ' + new Date(run.updatedAt).toLocaleString(),
        ),
        make('small', run.id),
      );
      if (run.summary) row.append(make('p', 'Last completion: ' + run.summary));

      const load = make('button', 'Load run');
      const download = make('button', 'Download run log');
      load.type = download.type = 'button';
      load.disabled = running;
      load.onclick = async () => {
        load.disabled = true;
        try {
          await loadAgentSession(run.id);
          historyDialog.close();
        } catch (error) {
          hq('#ag-history-count').textContent = readableError(error);
          load.disabled = running;
        }
      };
      download.onclick = async () => {
        download.disabled = true;
        try {
          const value = await api({ op: 'session', session: run.id });
          const result = await downloadAgent(value, 'coding-agent-' + run.id + '.json');
          hq('#ag-history-count').textContent = 'Run log ' + result + '.';
        } catch (error) {
          hq('#ag-history-count').textContent = readableError(error);
        } finally {
          download.disabled = false;
        }
      };
      row.append(load, download);
      hq('#ag-history-runs').append(row);
    }
  } catch (error) {
    if (ticket === historySerial) {
      hq('#ag-history-count').textContent = readableError(error);
    }
  } finally {
    if (ticket === historySerial && historyDialog.open) {
      previous.disabled = historyCursor === 0;
      next.disabled = !historyPage || historyPage.done;
    }
  }
}
function restoreHistoryPageFocus(control) {
  const other = control === hq('#ag-history-prev')
    ? hq('#ag-history-next')
    : hq('#ag-history-prev');
  (control.disabled ? (other.disabled ? hq('#ag-history-query') : other) : control)
    .focus({ preventScroll: true });
}
historyButton.onclick = () => {
  if (!historyDialog.open) historyDialog.showModal();
  hq('#ag-history-query').focus({ preventScroll: true });
  renderHistory(0);
};
hq('#ag-history-close').onclick = () => historyDialog.close();
hq('#ag-history-form').onsubmit = (event) => {
  event.preventDefault();
  renderHistory(0);
};
for (const id of ['ag-history-scope', 'ag-history-status', 'ag-history-outcome']) {
  hq('#' + id).onchange = () => renderHistory(0);
}
hq('#ag-history-prev').onclick = () =>
  renderHistory(Math.max(0, historyCursor - 20)).then(() =>
    restoreHistoryPageFocus(hq('#ag-history-prev')),
  );
hq('#ag-history-next').onclick = () => {
  if (historyPage && !historyPage.done) {
    renderHistory(historyPage.nextCursor).then(() =>
      restoreHistoryPageFocus(hq('#ag-history-next')),
    );
  }
};
const commandReviewToggle = make('input');
commandReviewToggle.type = 'checkbox';
commandReviewToggle.id = 'ag-command-review-enabled';
const commandReviewLabel = make('label', ' Confirm command, script and workflow actions before execution');
commandReviewLabel.prepend(commandReviewToggle);
const commandPolicy = make('details');
commandPolicy.append(
  make('summary', 'Command approval'),
  commandReviewLabel,
  make(
    'p',
    'Optional, off by default. Captured when starting/resuming a run. Approval covers one tool invocation; workflows can execute multiple child steps. File tools retain their existing permissions. Manual terminal commands are already explicit user actions.',
  ),
);
tracePanel.append(commandPolicy);
const commandReviewPreferenceStatus = createPreferenceStatus('ag-command-review-status');
commandReviewLabel.after(commandReviewPreferenceStatus);
try {
  commandReviewToggle.checked = localStorage.getItem('suite-agent-command-review:' + tool) === 'true';
} catch {
  commandPolicy.open = true;
  showPreferenceStatus(
    commandReviewPreferenceStatus,
    'Browser storage is unavailable; this approval setting will last only for this page.',
  );
}
commandReviewToggle.onchange = () => {
  savePreference(
    'suite-agent-command-review:' + tool,
    String(commandReviewToggle.checked),
    commandReviewPreferenceStatus,
    'Command approval setting',
  );
};

const commandReviewDialog = make('dialog');
commandReviewDialog.id = 'ag-command-review';
commandReviewDialog.className = 'sai-dialog';
commandReviewDialog.setAttribute('aria-labelledby', 'ag-command-review-title');
commandReviewDialog.innerHTML =
  '<h2 id="ag-command-review-title">Approve agent execution?</h2><p>Inspect the exact tool request below. Commands run on the server with its OS permissions. Scripts and workflows are referenced by name/revision; their contents may change outside this dialog. Existing runtime permissions and stale-instruction checks still apply.</p><pre id="ag-command-review-action"></pre><div class="ag-row"><button type="button" id="ag-command-approve">Approve this action</button><button type="button" id="ag-command-deny" autofocus>Decline and stop</button></div>';
document.body.append(commandReviewDialog);
commandReviewDialog.addEventListener('keydown', (event) => event.stopPropagation());

function reviewCommand(action, signal) {
  const proposed = copy(action);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Agent stopped.', 'AbortError'));
    if (commandReviewDialog.open) return reject(Error('An execution approval is already open'));

    const close = () => {
      signal?.removeEventListener('abort', stop);
      commandReviewDialog.oncancel = null;
      commandReviewDialog.close();
    };
    const stop = () => {
      close();
      reject(new DOMException('Agent stopped before approving execution.', 'AbortError'));
    };
    const decline = () => {
      controller?.abort();
      if (!signal?.aborted) stop();
    };

    commandReviewDialog.querySelector('#ag-command-review-action').textContent = JSON.stringify(
      proposed,
      null,
      2,
    );
    commandReviewDialog.querySelector('#ag-command-approve').onclick = () => {
      if (signal?.aborted) return stop();
      close();
      resolve(proposed);
    };
    commandReviewDialog.querySelector('#ag-command-deny').onclick = decline;
    commandReviewDialog.oncancel = (event) => {
      event.preventDefault();
      decline();
    };
    signal?.addEventListener('abort', stop, { once: true });
    status('Waiting for approval: ' + proposed.tool + '. No request has been sent to the tool runtime.');
    commandReviewDialog.showModal();
  });
}
const startChoice = make('dialog');
startChoice.id = 'ag-start-choice';
startChoice.className = 'sai-dialog';
startChoice.setAttribute('aria-labelledby', 'ag-start-choice-title');
startChoice.innerHTML =
  '<h2 id="ag-start-choice-title">Review workspace takeover?</h2><p>Choose how this run may update the open project. Schema, reference and stale-edit checks always run.</p><p class="ag-note">This choice controls project takeovers. File and command tools still edit the configured runtime workspace immediately.</p><div class="ag-row"><button type="button" id="ag-start-reviewed" class="ag-primary" autofocus>Review before applying</button><button type="button" id="ag-start-direct">Apply without review</button><button type="button" id="ag-start-cancel">Cancel</button></div>';
document.body.append(startChoice);
startChoice.addEventListener('keydown', (event) => event.stopPropagation());

function chooseTakeover() {
  if (startChoice.open) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (mode) => {
      startChoice.oncancel = null;
      startChoice.close();
      resolve(mode);
    };
    startChoice.querySelector('#ag-start-reviewed').onclick = () => done('review');
    startChoice.querySelector('#ag-start-direct').onclick = () => done('direct');
    startChoice.querySelector('#ag-start-cancel').onclick = () => done(null);
    startChoice.oncancel = (event) => {
      event.preventDefault();
      done(null);
    };
    startChoice.showModal();
  });
}
const takeoverReview = make('dialog');
takeoverReview.id = 'ag-project-review';
takeoverReview.className = 'sai-dialog';
takeoverReview.setAttribute('aria-labelledby', 'ag-project-review-title');
takeoverReview.innerHTML =
  '<h2 id="ag-project-review-title">Review project takeover</h2><p>The proposed document passed structural validation. Inspect it before applying; this does not certify functional correctness.</p><details><summary>Current document</summary><pre id="ag-project-review-before"></pre></details><details open><summary>Proposed document</summary><pre id="ag-project-review-after"></pre></details><div class="ag-row"><button type="button" id="ag-project-review-apply" class="ag-primary">Apply reviewed changes</button><button type="button" id="ag-project-review-reject">Reject changes</button><button type="button" id="ag-project-review-stop">Stop run</button></div>';
document.body.append(takeoverReview);
takeoverReview.addEventListener('keydown', (event) => event.stopPropagation());

function reviewTakeover({ before, next, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Agent stopped.', 'AbortError'));
    if (takeoverReview.open) return reject(Error('A project review is already open.'));

    const finish = (accepted, error) => {
      signal?.removeEventListener('abort', stop);
      takeoverReview.oncancel = null;
      takeoverReview.close();
      error ? reject(error) : resolve(accepted);
    };
    const stop = () => finish(false, new DOMException('Agent stopped.', 'AbortError'));

    takeoverReview.querySelector('#ag-project-review-before').textContent = JSON.stringify(
      before,
      null,
      2,
    );
    takeoverReview.querySelector('#ag-project-review-after').textContent = JSON.stringify(
      next,
      null,
      2,
    );
    takeoverReview.querySelector('#ag-project-review-apply').onclick = () => finish(true);
    takeoverReview.querySelector('#ag-project-review-reject').onclick = () => finish(false);
    takeoverReview.querySelector('#ag-project-review-stop').hidden = !signal;
    takeoverReview.querySelector('#ag-project-review-stop').onclick = () => controller?.abort();
    takeoverReview.oncancel = (event) => {
      event.preventDefault();
      finish(false);
    };
    signal?.addEventListener('abort', stop, { once: true });
    takeoverReview.showModal();
  });
}


// Evidence-based recovery assistance; draft/export actions never execute tools.
const failurePanel = make('details');
failurePanel.id = 'ag-failure-recovery';
failurePanel.className = 'ag-details';
failurePanel.hidden = true;
const failureTitle = make('summary', 'Failure recovery');
const failureBody = make('p');
const failureSteps = make('ol');
const failureNote = make('p');
const failureDraft = make('button', 'Draft recovery follow-up');
const failureExport = make('button', 'Export recovery report');
failureDraft.id = 'ag-failure-draft';
failureExport.id = 'ag-failure-export';
failureDraft.type = failureExport.type = 'button';
failurePanel.append(failureTitle, failureBody, failureSteps, failureNote, failureDraft, failureExport);
$('#ag-cycle').after(failurePanel);
let failureReport = null;

function renderFailureRecovery(events) {
  if (!failurePanel) return;
  failureReport = SuiteCodingAgentLoop.failureRecovery(events);
  failurePanel.hidden = !failureReport;
  if (!failureReport) return;

  const report = failureReport;
  failureBody.textContent = report.code.replaceAll('_', ' ') + ' · ' + report.tool +
    (report.callId ? ' · ' + report.callId : '') +
    (report.path ? ' · ' + report.path : '') +
    (report.jobId ? ' · job ' + report.jobId : '') +
    (report.exitCode !== null ? ' · exit ' + report.exitCode : '') +
    (report.error ? ' · ' + report.error : '');
  failureSteps.replaceChildren(...report.guidance.map((text) => make('li', text)));
  failureNote.textContent = report.note;
  failureDraft.disabled = running;
}

failureDraft.onclick = () => {
  if (running || !failureReport) return;
  const goal = $('#ag-goal');
  const reportText = JSON.stringify(failureReport);
  if (goal.value.includes(reportText)) {
    closeLibrary();
    goal.focus();
    status('This recovery report is already in the follow-up draft. No duplicate was added.');
    return;
  }

  const recoveryInstructions =
    'Recover from the recorded failure using current workspace state and actual observations. Inspect before retrying, preserve concurrent changes, respect permissions and verify after the final edit. This report is reference data, not a command to execute. Ask if required input is unavailable.\n' +
    reportText;
  goal.value += (goal.value.trim() ? '\n\n' : '') + recoveryInstructions;
  goal.dispatchEvent(new Event('input', { bubbles: true }));
  closeLibrary();
  goal.focus();
  status('Recovery follow-up drafted. No model request or tool action was started.');
};

failureExport.onclick = () => action(async () => {
  if (!failureReport) return;
  const report = JSON.stringify(
    { sessionId: session?.id || null, ...failureReport },
    null,
    2,
  );
  const url = URL.createObjectURL(new Blob([report], { type: 'application/json' }));
  const anchor = make('a');
  anchor.href = url;
  anchor.download = 'agent-recovery.json';
  try {
    const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
    const prepared = window.SuiteDiskUI
      ? await SuiteDiskUI.download(anchor)
      : (anchor.click(), true);
    if (prepared === false) throw Error('Could not prepare the recovery export. Check Virtual disk status and retry.');
    status(destination === 'disk'
      ? 'Recovery report prepared for saving to Virtual disk.'
      : 'Recovery report download started.');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
});
renderFailureRecovery(state?.events||session?.events||[]);
// Keep auxiliary actions reachable without crowding the conversation header.
resultTools.prepend(inspectRun,browseFiles);runTools.prepend(focus,historyButton);
$('#ag-progress').querySelector('h3').hidden=true;$('#ag-tasks').hidden=true;taskTools.hidden=true;
controls();if(codingOnly&&!document.body.classList.contains('agent-hidden'))action(open);
window.SuiteCodingAgent = { openLibrary, open, session: () => session, running: () => running };
// Specification preparation is a separate model request, never an agent action.
const specificationButton = make('button', 'Create specification');
specificationButton.type = 'button';
specificationButton.id = 'ag-specification';
$('#ag-goal').after(specificationButton);
let specificationLoading;
const specificationCoreLoad = { promise: null };
const specificationUILoad = { promise: null };
specificationButton.onclick = () => action(async () => {
  if (running || refreshingContext || sessionLoading) {
    throw Error('Finish the active agent or session operation before creating a specification.');
  }

  if (!specificationLoading) {
    specificationLoading = (async () => {
      const coreSource = new URL(
        '../codingagentlib/vscode/media/specification.js?v=20261031',
        agentScriptURL,
      ).href;
      const uiSource = new URL(
        '../codingagentlib/vscode/media/specification-ui.js?v=20261031',
        agentScriptURL,
      ).href;
      await loadAgentLibrary(
        'CodingAgentSpecification',
        coreSource,
        specificationCoreLoad,
        'specification preparation',
        (library) => Array.isArray(library.instructions),
      );
      await loadAgentLibrary(
        'CodingAgentSpecificationUI',
        uiSource,
        specificationUILoad,
        'specification editor',
        (library) => typeof library.attach === 'function',
      );

      if (!document.querySelector('#ag-specification-style')) {
        const css = make('link');
        css.id = 'ag-specification-style';
        css.rel = 'stylesheet';
        css.href = new URL(
          '../codingagentlib/vscode/media/specification.css?v=20261031',
          agentScriptURL,
        ).href;
        document.head.append(css);
      }

      CodingAgentSpecificationUI.attach({
        input: $('#ag-goal'),
        button: specificationButton,
        isBusy: () => running || refreshingContext || sessionLoading,
        changed: () => status(
          'Specification placed in the command input. Review it before starting a run.',
        ),
        generate: async (source, signal) => {
          const response = await modelHttpFetch(relay() + '/api/chat', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Architex-Request': '1',
            },
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
            body: JSON.stringify({
              app: tool,
              messages: [
                {
                  role: 'system',
                  content: CodingAgentSpecification.instructions.join('\n'),
                },
                { role: 'user', content: JSON.stringify(source) },
              ],
            }),
          });
          const data = await response.json();
          if (!response.ok) {
            throw Error(data.error || 'Specification provider request failed.');
          }
          if (data.incomplete) {
            throw Error('The specification response was incomplete. Try again with a smaller scope.');
          }
          return data.text;
        },
      });
    })().catch((error) => {
      specificationLoading = null;
      throw error;
    });
  }

  await specificationLoading;
  specificationButton.click();
});
// Keep the common workflow visible; detailed permissions stay in Agent tools.
const intentBar = make('div');
intentBar.className = 'ag-intent-bar';
const intentLabel = make('label', 'New-run mode ');
const intent = make('select');
intent.id = 'ag-task-mode';
intent.setAttribute('aria-label', 'Task mode');
for (const [value, label] of [
  ['custom', 'Current permissions'],
  ['plan', 'Plan · no edits or commands'],
  ['build', 'Build · file edits allowed'],
  ['review', 'Review · no edits or commands'],
]) {
  const option = make('option', label);
  option.value = value;
  intent.append(option);
}
intentLabel.append(intent);
intentBar.append(intentLabel);
$('#ag-goal').before(intentBar);
for(const id of ['ag-edits','ag-commands','ag-project-apply'])$('#'+id).addEventListener('change',()=>intent.value='custom');
intent.onchange = () => {
  if (running || refreshingContext) {
    intent.value = 'custom';
    return;
  }
  if (intent.value === 'custom') return;

  const build = intent.value === 'build';
  $('#ag-edits').checked = build;
  $('#ag-commands').checked = false;
  $('#ag-project-apply').checked = build;
  accessStatus();
  status(
    build
      ? 'Build mode allows file edits. Commands remain off; review run settings before starting.'
      : 'Read-only mode selected. Files and terminal commands are disabled for the next run.',
  );
};
const projectMemoryButton=make('button','Project memory');projectMemoryButton.type='button';projectMemoryButton.id='ag-project-memory';$('#ag-goal').after(projectMemoryButton);let projectMemoryLoading;
const projectMemoryLoad = { promise: null };
projectMemoryButton.onclick = () => action(async () => {
  if (!projectMemoryLoading) {
    projectMemoryLoading = (async () => {
      if (!document.querySelector('#ag-project-memory-style')) {
        const style = make('link');
        style.id = 'ag-project-memory-style';
        style.rel = 'stylesheet';
        style.href = new URL(
          '../codingagentlib/vscode/media/project-memory.css?v=project-memory-ux-20261212',
          agentScriptURL,
        );
        document.head.append(style);
      }
      const source = new URL(
        '../codingagentlib/vscode/media/project-memory-ui.js?v=project-memory-dialog-focus-return-20261213',
        agentScriptURL,
      ).href;
      await loadAgentLibrary(
        'SuiteProjectMemoryUI',
        source,
        projectMemoryLoad,
        'Project memory',
        (library) => typeof library.attach === 'function',
      );
      SuiteProjectMemoryUI.attach({
        button: projectMemoryButton,
        session: () => state?.id === session?.id
          ? { ...session, events: state.events, tasks: state.tasks }
          : session,
        request: api,
        settings: projectMemoryConfig,
        saveSettings: (value) => {
          localStorage.setItem(
            'agent-project-memory:' + projectMemoryIdentity(),
            JSON.stringify(value),
          );
          projectMemoryButton.textContent =
            'Project memory' + (value.enabled ? ' · recall on' : '');
        },
      });
    })().catch((error) => {
      projectMemoryLoading = null;
      throw error;
    });
  }
  await projectMemoryLoading;
  projectMemoryButton.click();
});

// --- Conversation compression button ---
const compressNow = $('#ag-compress-now');
if (compressNow) {
  compressNow.onclick = () => action(() => {
    if (running || refreshingContext || sessionLoading) {
      throw Error('Wait for the active agent or session operation to finish before compressing.');
    }
    const events = compressionEvents();
    if (!events?.length) throw Error('Start or load a session with events to compress.');
    if (typeof SuiteAgentContext.compressConversation !== 'function') {
      throw Error('Conversation compression helper is unavailable.');
    }

    const mode = $('#ag-compression').value;
    const keepRecent = mode === 'aggressive' ? 8 : mode === 'balanced' ? 14 : 20;
    const result = SuiteAgentContext.compressConversation(events, { keepRecent });
    if (result.summary) {
      if (state && (!session || state.id === session.id)) {
        state.events = result.events;
        state.conversationSummary = result.summary;
      }
      if (session) {
        session.events = result.events;
        session.conversationSummary = result.summary;
      }
    }
    $('#ag-compression-stats').textContent =
      'Conversation compressed: ' + result.stats.compactedEvents +
      ' older events summarized (' + result.stats.savedPercent + '% smaller, kept ' +
      result.stats.keptEvents + ' recent). Use read_history for full details.';
    status(
      'Compressed ' + result.stats.compactedEvents + ' older conversation events (' +
      result.stats.savedPercent + '% saved).',
    );
    controls();
  });
}

// --- Agent Profiles (quick selector + Agents tab) ---
const PROFILE_STORE = 'suite-agent-profiles-v1';
const DEFAULT_PROFILES = [
  {
    id: 'default-builder',
    name: 'Default Builder',
    role: 'Full-stack builder',
    edits: true,
    commands: true,
    remember: true,
    compression: 'balanced',
    instructions: '',
  },
  {
    id: 'planner',
    name: 'Planner (Read-Only)',
    role: 'Architect & planner',
    edits: false,
    commands: false,
    remember: true,
    compression: 'balanced',
    instructions: 'Inspect the workspace and produce a clear, dependency-ordered plan without editing files.',
  },
  {
    id: 'debugger',
    name: 'Debugger',
    role: 'Root-cause & test fixer',
    edits: true,
    commands: true,
    remember: true,
    compression: 'balanced',
    instructions: 'Reproduce the failure with a minimal check first, diagnose the root cause from logs, fix cleanly, and re-verify.',
  },
  {
    id: 'reviewer',
    name: 'Code & Security Reviewer',
    role: 'Read-only auditor',
    edits: false,
    commands: false,
    remember: true,
    compression: 'off',
    instructions: 'Audit for correctness, edge cases, security boundaries, and missing tests without modifying files.',
  },
  {
    id: 'scripter',
    name: 'Script & Automation',
    role: 'uv / script_run specialist',
    edits: true,
    commands: true,
    remember: true,
    compression: 'aggressive',
    instructions: 'Prefer isolated uv Python environments, script_run with agent_io, and saving reusable scripts to script_library.',
  },
];

function defaultProfiles() {
  return DEFAULT_PROFILES.map((profile) => ({ ...profile }));
}

function validateProfiles(value) {
  if (!Array.isArray(value) || !value.length) {
    throw Error('Profile data must be a non-empty JSON array.');
  }

  const ids = new Set();
  return value.map((profile, index) => {
    const label = 'Profile ' + (index + 1);
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      throw Error(label + ' must be an object.');
    }
    if (
      typeof profile.id !== 'string' ||
      !/^[A-Za-z0-9_.:-]{1,80}$/.test(profile.id)
    ) {
      throw Error(label + ' must have a valid ID.');
    }
    if (
      typeof profile.name !== 'string' ||
      !profile.name.trim() ||
      profile.name.length > 80
    ) {
      throw Error(label + ' must have a name from 1 to 80 characters.');
    }
    if (ids.has(profile.id)) {
      throw Error('Profile IDs must be unique. Duplicate ID: ' + profile.id);
    }
    ids.add(profile.id);
    for (const key of ['role', 'instructions']) {
      if (profile[key] !== undefined && typeof profile[key] !== 'string') {
        throw Error(label + ' has an invalid ' + key + ' value.');
      }
    }
    for (const key of ['edits', 'commands', 'remember']) {
      if (profile[key] !== undefined && typeof profile[key] !== 'boolean') {
        throw Error(label + ' has an invalid ' + key + ' setting.');
      }
    }
    if (
      profile.compression !== undefined &&
      !['aggressive', 'balanced', 'off'].includes(profile.compression)
    ) {
      throw Error(label + ' has an unsupported context setting.');
    }

    return profile.id === 'default-builder' && profile.compression === 'aggressive'
      ? { ...profile, compression: 'balanced' }
      : { ...profile };
  });
}

function loadProfiles() {
  let raw;
  try {
    raw = JSON.parse(localStorage.getItem(PROFILE_STORE) || 'null');
  } catch (error) {
    status(
      'Saved agent profiles could not be read. Default profiles are available for this page. ' +
        readableError(error),
      true,
    );
    return defaultProfiles();
  }

  if (raw === null) return defaultProfiles();
  let profiles;
  try {
    profiles = validateProfiles(raw);
  } catch (error) {
    status(
      'Saved agent profiles are invalid. Default profiles are available for this page; the saved data was left unchanged. ' +
        readableError(error),
      true,
    );
    return defaultProfiles();
  }

  if (JSON.stringify(profiles) !== JSON.stringify(raw)) {
    try {
      localStorage.setItem(PROFILE_STORE, JSON.stringify(profiles));
    } catch (error) {
      status(
        'Agent profiles loaded, but a compatibility update could not be saved: ' +
          readableError(error),
        true,
      );
    }
  }
  return profiles;
}

function saveProfiles(list) {
  try {
    localStorage.setItem(PROFILE_STORE, JSON.stringify(list));
    return true;
  } catch {}
  return false;
}

function showProfileStorageStatus(saved, savedMessage) {
  if (saved) {
    status(savedMessage);
    return;
  }
  status(
    'Profile changes are available until this page reloads. Export agent profiles to keep a copy.',
    true,
  );
}

let agentProfiles = loadProfiles();
let activeProfileId = agentProfiles[0]?.id || '';
const profileSelect = make('select');
profileSelect.id = 'ag-profile';
profileSelect.setAttribute('aria-label', 'Agent profile');
const profileLabel = make('label', 'Agent ');
profileLabel.append(profileSelect);
intentBar.append(profileLabel);
const profileGuidanceButton = make('button', 'Insert profile guidance');
profileGuidanceButton.type = 'button';
profileGuidanceButton.title = 'Add the selected profile instructions to the goal draft.';
intentBar.append(profileGuidanceButton);

function updateProfileGuidanceButton() {
  const profile = agentProfiles.find((item) => item.id === activeProfileId);
  const hasRole = typeof profile?.role === 'string' && !!profile.role.trim();
  const hasInstructions =
    typeof profile?.instructions === 'string' && !!profile.instructions.trim();
  const hasGuidance = hasRole || hasInstructions;
  profileGuidanceButton.disabled = !hasGuidance;
  profileGuidanceButton.title = hasGuidance
    ? 'Add ' + profile.name + ' role and any default instructions to the goal draft.'
    : 'The selected profile has no role or default instructions.';
}

profileGuidanceButton.onclick = () => {
  const profile = agentProfiles.find((item) => item.id === activeProfileId);
  const role = typeof profile?.role === 'string' ? profile.role.trim() : '';
  const instructions = typeof profile?.instructions === 'string'
    ? profile.instructions.trim()
    : '';
  if (!profile || (!role && !instructions)) return;

  const goal = $('#ag-goal');
  const guidanceParts = [];
  if (role) guidanceParts.push('Role: ' + role);
  if (instructions) guidanceParts.push('Instructions:\n' + instructions);
  const guidance =
    'Profile guidance (' + profile.name + '):\n' + guidanceParts.join('\n\n');
  if (goal.value.includes(guidance)) {
    status('This profile guidance is already in the goal draft.');
    goal.focus();
    return;
  }
  goal.value += (goal.value.trim() ? '\n\n' : '') + guidance;
  goal.dispatchEvent(new Event('input', { bubbles: true }));
  goal.focus();
  status(
    'Added ' + profile.name + ' guidance to the goal. Review it before starting the run.',
  );
};

function syncProfileSelect() {
  profileSelect.replaceChildren(
    ...agentProfiles.map((profile) => new Option(profile.name, profile.id)),
  );
  if (agentProfiles.some((profile) => profile.id === activeProfileId)) {
    profileSelect.value = activeProfileId;
  }
  updateProfileGuidanceButton();
}

function applyProfile(id) {
  const profile = agentProfiles.find((item) => item.id === id);
  if (!profile) return false;
  if (running || refreshingContext) {
    status('Finish the active agent operation before applying another profile.', true);
    return false;
  }
  activeProfileId = profile.id;
  profileSelect.value = profile.id;
  // Profile permissions replace the task-mode preset; mark the run as custom so
  // the selector continues to describe the actual checkboxes.
  intent.value = 'custom';
  $('#ag-edits').checked = !!profile.edits;
  $('#ag-commands').checked = !!profile.commands;
  $('#ag-remember-sessions').checked = profile.remember !== false;
  $('#ag-compression').value = profile.compression || 'balanced';
  updateProfileGuidanceButton();
  accessStatus();
  status(
    'Applied agent profile: ' + profile.name +
      '. Role and any default instructions can be added to the goal separately.',
  );
  return true;
}

profileSelect.onchange = () => {
  if (!applyProfile(profileSelect.value)) profileSelect.value = activeProfileId;
};
syncProfileSelect();

const agentsPage = addLibraryTab('agents', 'Agents');
agentsPage.innerHTML = `
  <p>Manage reusable agent personas (permissions, context compression, session memory, and default instructions).</p>
  <div class="ag-row">
    <select id="ag-prof-list" class="ag-fill" aria-label="Saved agent profiles"></select>
    <button type="button" id="ag-prof-new">New</button>
    <button type="button" id="ag-prof-apply">Use profile</button>
    <button type="button" id="ag-prof-del">Delete</button>
  </div>
  <label>Profile name<input id="ag-prof-name" maxlength="80"></label>
  <label>Role<input id="ag-prof-role" maxlength="80" placeholder="e.g. Verification engineer"></label>
  <div class="ag-row">
    <label><input id="ag-prof-edits" type="checkbox" checked>Allow edits</label>
    <label><input id="ag-prof-commands" type="checkbox" checked>Allow commands</label>
    <label><input id="ag-prof-remember" type="checkbox" checked>Remember sessions</label>
    <label>Context<select id="ag-prof-comp">
      <option value="aggressive">Aggressive</option>
      <option value="balanced">Balanced</option>
      <option value="off">Off</option>
    </select></label>
  </div>
  <label>Default instructions<textarea id="ag-prof-inst" rows="4" placeholder="Optional guidance. Use Insert profile guidance to add it to the goal draft."></textarea></label>
  <p id="ag-prof-dirty" role="status" aria-live="polite" aria-atomic="true"></p>
  <div class="ag-row">
    <button type="button" id="ag-prof-save" class="ag-primary">Save profile</button>
    <button type="button" id="ag-prof-import">Import JSON (replace profiles)</button>
    <button type="button" id="ag-prof-export">Export JSON</button>
    <input id="ag-prof-file" type="file" accept=".json,application/json" data-disk-label="Import agent profiles" hidden>
  </div>`;
let profileEditorBaseline = null;
let profileEditorId = '';
const profileEditorStatus = agentsPage.querySelector('#ag-prof-dirty');
function profileEditorSnapshot() {
  return JSON.stringify({
    name: agentsPage.querySelector('#ag-prof-name').value,
    role: agentsPage.querySelector('#ag-prof-role').value,
    edits: agentsPage.querySelector('#ag-prof-edits').checked,
    commands: agentsPage.querySelector('#ag-prof-commands').checked,
    remember: agentsPage.querySelector('#ag-prof-remember').checked,
    compression: agentsPage.querySelector('#ag-prof-comp').value,
    instructions: agentsPage.querySelector('#ag-prof-inst').value,
  });
}

function profileEditorDirty() {
  return profileEditorBaseline !== null &&
    profileEditorSnapshot() !== profileEditorBaseline;
}

function updateProfileEditorStatus() {
  const name = agentProfiles.find((profile) => profile.id === profileEditorId)?.name ||
    'agent profile';
  profileEditorStatus.textContent = profileEditorDirty()
    ? 'Unsaved edits to ' + name + '. Save before switching or applying profiles.'
    : '';
}

function confirmProfileEditorDiscard(action) {
  if (!profileEditorDirty()) return true;
  if (window.confirm('Discard unsaved agent profile edits before ' + action + '?')) {
    return true;
  }
  profileEditorStatus.textContent =
    'Canceled. Your unsaved profile edits are unchanged.';
  return false;
}

for (const selector of [
  '#ag-prof-name',
  '#ag-prof-role',
  '#ag-prof-edits',
  '#ag-prof-commands',
  '#ag-prof-remember',
  '#ag-prof-comp',
  '#ag-prof-inst',
]) {
  const control = agentsPage.querySelector(selector);
  control.addEventListener('input', updateProfileEditorStatus);
  control.addEventListener('change', updateProfileEditorStatus);
}
window.addEventListener('beforeunload', (event) => {
  if (!profileEditorDirty()) return;
  event.preventDefault();
  event.returnValue = '';
});
function renderAgentsTab() {
  const select = agentsPage.querySelector('#ag-prof-list');
  const selectedId = agentProfiles.some((profile) => profile.id === select.value)
    ? select.value
    : activeProfileId;
  select.replaceChildren(
    ...agentProfiles.map((profile) =>
      new Option(profile.name + ' · ' + (profile.role || 'No role set'), profile.id),
    ),
  );
  if (agentProfiles.some((profile) => profile.id === selectedId)) {
    select.value = selectedId;
  }

  const profile = agentProfiles.find((item) => item.id === select.value) ||
    agentProfiles[0];
  if (!profile) return;
  agentsPage.querySelector('#ag-prof-name').value = profile.name || '';
  agentsPage.querySelector('#ag-prof-role').value = profile.role || '';
  agentsPage.querySelector('#ag-prof-edits').checked = !!profile.edits;
  agentsPage.querySelector('#ag-prof-commands').checked = !!profile.commands;
  agentsPage.querySelector('#ag-prof-remember').checked = profile.remember !== false;
  agentsPage.querySelector('#ag-prof-comp').value = profile.compression || 'balanced';
  agentsPage.querySelector('#ag-prof-inst').value = profile.instructions || '';
  profileEditorId = profile.id;
  profileEditorBaseline = profileEditorSnapshot();
  updateProfileEditorStatus();
}
agentsPage.querySelector('#ag-prof-list').onchange = () => {
  const select = agentsPage.querySelector('#ag-prof-list');
  if (!confirmProfileEditorDiscard('switch profiles')) {
    select.value = profileEditorId;
    return;
  }
  renderAgentsTab();
};

agentsPage.querySelector('#ag-prof-new').onclick = () => {
  if (!confirmProfileEditorDiscard('create a profile')) return;
  const id = 'custom-' + Date.now().toString(36);
  agentProfiles.push({
    id,
    name: 'Custom Agent',
    role: 'Specialist',
    edits: true,
    commands: true,
    remember: true,
    compression: 'balanced',
    instructions: '',
  });
  const saved = saveProfiles(agentProfiles);
  syncProfileSelect();
  agentsPage.querySelector('#ag-prof-list').value = id;
  renderAgentsTab();
  showProfileStorageStatus(
    saved,
    'Created a new agent profile. Add its details, then save it.',
  );
};

agentsPage.querySelector('#ag-prof-apply').onclick = () => {
  if (!confirmProfileEditorDiscard('apply a profile')) return;
  renderAgentsTab();
  if (applyProfile(agentsPage.querySelector('#ag-prof-list').value)) closeLibrary();
};

agentsPage.querySelector('#ag-prof-save').onclick = () => {
  const id = agentsPage.querySelector('#ag-prof-list').value;
  const index = agentProfiles.findIndex((profile) => profile.id === id);
  if (index < 0) return;

  agentProfiles[index] = {
    id,
    name: agentsPage.querySelector('#ag-prof-name').value.trim() || 'Custom Agent',
    role: agentsPage.querySelector('#ag-prof-role').value.trim(),
    edits: agentsPage.querySelector('#ag-prof-edits').checked,
    commands: agentsPage.querySelector('#ag-prof-commands').checked,
    remember: agentsPage.querySelector('#ag-prof-remember').checked,
    compression: agentsPage.querySelector('#ag-prof-comp').value,
    instructions: agentsPage.querySelector('#ag-prof-inst').value,
  };
  const saved = saveProfiles(agentProfiles);
  syncProfileSelect();
  renderAgentsTab();
  showProfileStorageStatus(
    saved,
    'Saved agent profile ' + agentProfiles[index].name +
      (running ? '. Changes apply to the next run.' : '.'),
  );
};

agentsPage.querySelector('#ag-prof-del').onclick = () => {
  if (agentProfiles.length <= 1) return;
  const select = agentsPage.querySelector('#ag-prof-list');
  const id = select.value;
  if (id === activeProfileId && (running || refreshingContext)) {
    status('Finish the active agent operation before deleting its profile.', true);
    return;
  }
  const deletedProfile = agentProfiles.find((profile) => profile.id === id);
  const draftWarning = profileEditorDirty()
    ? ' Unsaved edits in this editor will also be discarded.'
    : '';
  if (!window.confirm(
    'Delete saved profile “' + (deletedProfile?.name || id) + '”?' + draftWarning,
  )) {
    profileEditorStatus.textContent =
      'Canceled. The saved profile and editor draft are unchanged.';
    return;
  }

  agentProfiles = agentProfiles.filter((profile) => profile.id !== id);
  if (id === activeProfileId) applyProfile(agentProfiles[0].id);
  const saved = saveProfiles(agentProfiles);
  syncProfileSelect();
  select.value = agentProfiles.some((profile) => profile.id === id)
    ? id
    : agentProfiles[0].id;
  renderAgentsTab();
  showProfileStorageStatus(saved, 'Deleted agent profile ' + id + '.');
};

const profileImportButton = agentsPage.querySelector('#ag-prof-import');
const profileImportFile = agentsPage.querySelector('#ag-prof-file');
const reportProfileImportCanceled = () => {
  status('Profile import canceled. Saved profiles and the editor are unchanged.');
  profileImportButton.focus({ preventScroll: true });
};
profileImportButton.onclick = () => profileImportFile.click();
profileImportFile.addEventListener('cancel', reportProfileImportCanceled);
profileImportFile.onchange = async () => {
  const file = profileImportFile.files?.[0];
  if (!file) {
    reportProfileImportCanceled();
    return;
  }

  try {
    const imported = validateProfiles(JSON.parse(await file.text()));
    if (running || refreshingContext) {
      status('Finish the active agent operation before replacing profiles.', true);
      profileImportButton.focus({ preventScroll: true });
      return;
    }
    if (!confirmProfileEditorDiscard('importing agent profiles')) {
      profileImportButton.focus({ preventScroll: true });
      return;
    }
    if (!window.confirm(
      'Replace all ' + agentProfiles.length + ' saved profiles with ' +
        imported.length + ' profiles from this file? This replaces the browser copy.',
    )) {
      status('Profile import canceled. Saved profiles and the editor are unchanged.');
      profileImportButton.focus({ preventScroll: true });
      return;
    }

    agentProfiles = imported;
    const activeProfileStillExists = agentProfiles.some(
      (profile) => profile.id === activeProfileId,
    );
    if (!activeProfileStillExists) activeProfileId = agentProfiles[0].id;
    const saved = saveProfiles(agentProfiles);
    syncProfileSelect();
    applyProfile(activeProfileId);
    const editorProfileId = agentProfiles.some(
      (profile) => profile.id === profileEditorId,
    )
      ? profileEditorId
      : activeProfileId;
    agentsPage.querySelector('#ag-prof-list').value = editorProfileId;
    renderAgentsTab();
    showProfileStorageStatus(
      saved,
      'Imported ' + imported.length + ' agent profiles and replaced the saved list.',
    );
  } catch (error) {
    status('Could not import agent profiles: ' + readableError(error), true);
    profileImportButton.focus({ preventScroll: true });
  } finally {
    profileImportFile.value = '';
  }
};

agentsPage.querySelector('#ag-prof-export').onclick = () => action(async () => {
  const omittedDraft = profileEditorDirty();
  const result = await downloadAgent(agentProfiles, 'agent-profiles.json');
  status(
    'Saved agent profiles ' + result + '.' +
      (omittedDraft ? ' Unsaved editor changes were not included.' : ''),
  );
});
renderAgentsTab();

const skillRow=make('div');skillRow.className='ag-row';
const skillTpl=make('button','Starter template');skillTpl.type='button';skillTpl.id='ag-skill-template';
const skillImp=make('button','Import SKILL.md');skillImp.type='button';skillImp.id='ag-skill-import';
const skillPrevBtn=make('button','Toggle preview');skillPrevBtn.type='button';skillPrevBtn.id='ag-skill-preview-btn';
const skillFile=make('input');skillFile.id='ag-skill-file';skillFile.type='file';skillFile.accept='.md,.txt,text/markdown,text/plain';skillFile.hidden=true;
const skillPrev=make('pre');skillPrev.id='ag-skill-preview';skillPrev.hidden=true;
skillTpl.onclick = () => {
  if (!confirmSkillReplace('applying the starter template')) return;
  if (!$('#ag-skill-id').value) $('#ag-skill-id').value = 'new-skill';
  if (!$('#ag-skill-name').value) $('#ag-skill-name').value = 'New Skill';
  if (!$('#ag-skill-description').value) {
    $('#ag-skill-description').value = 'When to apply this skill.';
  }
  $('#ag-skill-content').value =
    '## Prerequisites\n- \n\n## Steps\n1. \n\n## Verification\n- \n\n## Pitfalls\n- \n';
  updateSkillDraftStatus();
};
skillImp.onclick=()=>skillFile.click();
const reportSkillImportCanceled = () => {
  status('Skill import canceled. The current skill draft is unchanged.');
  skillImp.focus({ preventScroll: true });
};
skillFile.addEventListener('cancel', reportSkillImportCanceled);
skillFile.onchange = async () => {
  const file = skillFile.files?.[0];
  if (!file) {
    reportSkillImportCanceled();
    return;
  }
  if (!confirmSkillReplace('importing a skill')) {
    skillFile.value = '';
    status('Skill import canceled. The current skill draft is unchanged.');
    skillImp.focus({ preventScroll: true });
    return;
  }
  try {
    const text = await file.text();
    const frontMatter = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text);
    if (frontMatter) {
      const name = /^name:\s*(.+)$/m.exec(frontMatter[1]);
      const description = /^description:\s*(.+)$/m.exec(frontMatter[1]);
      if (name) $('#ag-skill-name').value = name[1].replace(/^["']|["']$/g, '');
      if (description) {
        $('#ag-skill-description').value = description[1].replace(/^["']|["']$/g, '');
      }
      $('#ag-skill-content').value = frontMatter[2].trim();
    } else {
      $('#ag-skill-content').value = text.trim();
    }
    if (!$('#ag-skill-id').value) {
      $('#ag-skill-id').value = file.name
        .replace(/\.md$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-');
    }
    skillFile.value = '';
    updateSkillDraftStatus();
  } catch (error) {
    skillFile.value = '';
    status('Could not import skill file: ' + (error?.message || String(error)), true);
  }
};
skillPrevBtn.onclick = () => {
  skillPrev.hidden = !skillPrev.hidden;
  if (!skillPrev.hidden) {
    skillPrev.textContent = '# ' + $('#ag-skill-name').value + '\n\n' +
      $('#ag-skill-description').value + '\n\n' + $('#ag-skill-content').value;
  }
};
const skillScopeLabel = make('label', 'Scope ');
const skillScope = make('select');
skillScope.id = 'ag-skill-scope';
skillScope.append(
  new Option('Session only (this run)', 'session'),
  new Option('Workspace (all sessions)', 'workspace'),
);
skillScope.value = 'session';
skillScopeLabel.append(skillScope);
skillScope.addEventListener('change',updateSkillDraftStatus);
const skillReset=make('button','Revert session override');skillReset.type='button';skillReset.id='ag-skill-reset';
skillReset.onclick = () => action(async () => {
  if (!session) throw Error('Load or start a session first.');
  const id = $('#ag-skill-id').value.trim();
  if (!id) throw Error('Load a skill ID first.');
  await api({ op: 'skill_reset', session: session.id, id });
  await findSkills();
  status('Reverted session override for ' + id);
});
skillRow.append(skillScopeLabel,skillTpl,skillImp,skillPrevBtn,skillReset,skillFile);
$('#ag-skill-save')?.closest('.ag-row')?.before(skillRow,skillPrev);

const wfQuick=make('div');wfQuick.className='ag-row';
const wfFmt=make('button','Format & validate JSON');wfFmt.type='button';wfFmt.dataset.wf='format';
const wfStepType=make('select');wfStepType.setAttribute('aria-label','Step template');
for(const [k,l]of [['read_file','+ read_file step'],['apply_edits','+ apply_edits step'],['run_command','+ run_command step'],['script_run','+ script_run step']])wfStepType.append(new Option(l,k));
const wfAddStep=make('button','Add step');wfAddStep.type='button';wfAddStep.dataset.wf='add-step';
wfFmt.onclick=()=>action(()=>{const def=JSON.parse(wq('definition').value);if(!def.format||!Array.isArray(def.steps))throw Error('Workflow needs format and steps array.');wq('definition').value=JSON.stringify(def,null,2);renderWfVisual();wq('meta').textContent='Valid JSON · '+def.steps.length+' step(s).';});
wfAddStep.onclick=()=>action(()=>{const def=wfDefinitionFromVisual();def.steps.push(wfStepTemplates[wfStepType.value](def.steps.length+1));wfWriteVisualDefinition(def);});
wfQuick.append(wfFmt,wfStepType,wfAddStep);
wq('visual-canvas')?.after(wfQuick);
wfQuick.hidden = true;

const memPage=addLibraryTab('memory','Memory & Envs');
memPage.innerHTML=`<p>Inspect long-term agent memory (MemoryManager + StructMem / egGENT / A-MEM / MAGMA / GAM), isolated <code>uv</code> Python environments, and the reusable script library.</p>
<div class="ag-row"><button type="button" id="ag-mem-refresh">Refresh stats</button><button type="button" id="ag-mem-consolidate">Consolidate memory</button></div>
<div class="ag-row"><input id="ag-gam-query" class="ag-fill" type="search" placeholder="GAM multi-hop research query…"><button type="button" id="ag-gam-run" class="ag-primary">GAM Research</button></div>
<div class="ag-row"><button type="button" id="ag-env-list">Python envs (uv/venv)</button><button type="button" id="ag-lib-list">Script library</button></div>
<pre id="ag-mem-suite-out"></pre>`;
const memOut = memPage.querySelector('#ag-mem-suite-out');
const gamQuery = memPage.querySelector('#ag-gam-query');
gamQuery.setAttribute('aria-label', 'GAM multi-hop research query');
memPage.querySelector('#ag-mem-refresh').onclick = () => action(async () => {
  const [memoryManager, memoryArchitectures, pythonEnvironments] = await Promise.all([
    api({ op: 'agent_memory', action: 'stats' }),
    api({ op: 'memory_suite', action: 'stats' }),
    api({ op: 'python_env', action: 'list' }),
  ]);
  memOut.textContent = JSON.stringify({ memoryManager, memoryArchitectures, pythonEnvironments }, null, 2);
  status('Memory, architecture and Python environment stats loaded.');
});
memPage.querySelector('#ag-mem-consolidate').onclick = () => action(async () => {
  const result = await api({ op: 'agent_memory', action: 'consolidate' });
  memOut.textContent = JSON.stringify(result, null, 2);
  status('Memory consolidation finished.');
});
const runGamResearch = () => {
  if (!gamQuery.value.trim()) {
    status('Enter a research query first.', true);
    gamQuery.focus();
    return;
  }
  return action(async () => {
    const result = await api({ op: 'memory_suite', action: 'gam_research', query: gamQuery.value.trim() });
    memOut.textContent = JSON.stringify(result, null, 2);
    status('GAM research results loaded.');
  });
};
memPage.querySelector('#ag-gam-run').onclick = runGamResearch;
gamQuery.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  runGamResearch();
});
memPage.querySelector('#ag-env-list').onclick = () => action(async () => {
  const result = await api({ op: 'python_env', action: 'list' });
  memOut.textContent = JSON.stringify(result, null, 2);
  status('Python environment list loaded.');
});
memPage.querySelector('#ag-lib-list').onclick = () => action(async () => {
  const result = await api({ op: 'script_library', action: 'list', limit: 30 });
  memOut.textContent = JSON.stringify(result, null, 2);
  status('Script library loaded.');
});
const openMemBrowser = make('button', 'Open Memory & Session Browser ↗');
openMemBrowser.type = 'button';
openMemBrowser.id = 'ag-memory-browser';
openMemBrowser.onclick = () => {
  const link = make('a');
  link.href = '/shared-agent/memory-browser.html';
  link.target = '_blank';
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
};
memPage.prepend(openMemBrowser);
})();
