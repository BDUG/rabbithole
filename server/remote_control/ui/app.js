(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { authenticated: false, tasks: [], workspaces: [], selectedId: '', task: null, filter: 'all', events: [], eventCursor: 0, diff: null, poll: 0, loading: false };
  let toastTimer = 0;

  function node(tag, className = '', value = '') {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (value !== undefined && value !== null) item.textContent = String(value);
    return item;
  }
  function idempotencyKey() {
    return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
  async function api(path, options = {}) {
    const headers = { Accept: 'application/json', ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(options.mutate ? { 'Idempotency-Key': idempotencyKey() } : {}) };
    const response = await fetch(path, { method: options.method || 'GET', headers, credentials: 'same-origin', cache: 'no-store', body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    let data = {};
    try { data = await response.json(); } catch { throw new Error('Remote control returned an invalid response.'); }
    if (!response.ok) {
      if (response.status === 401 && !path.includes('/session/pair')) showLogin();
      throw new Error(data.error || `Request failed (${response.status}).`);
    }
    setConnection(true);
    return data;
  }
  function setConnection(online) {
    const status = $('connection');
    status.textContent = online ? 'Connected' : 'Offline';
    status.classList.toggle('online', online);
    status.classList.toggle('offline', !online);
  }
  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
  }
  function showLogin(message = '') {
    state.authenticated = false;
    clearInterval(state.poll);
    $('login-view').classList.remove('hidden');
    $('app-view').classList.add('hidden');
    $('logout').classList.add('hidden');
    $('login-error').textContent = message;
    setConnection(false);
    $('pair-token').focus();
  }
  function showApp() {
    state.authenticated = true;
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    $('logout').classList.remove('hidden');
  }
  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(Number(value) * 1000);
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
  }
  function statusLabel(status) {
    return ({ draft: 'Draft', queued: 'Queued', preparing: 'Preparing', running: 'Running', stopping: 'Stopping', waiting: 'Needs your answer', ready: 'Ready to resume', review: 'Review diff', accepted: 'Accepted', changes_requested: 'Changes requested', rejected: 'Rejected', failed: 'Failed', interrupted: 'Interrupted', cancelled: 'Cancelled' })[status] || status;
  }
  function needsAttention(task) { return ['waiting', 'review', 'failed', 'interrupted', 'changes_requested'].includes(task.status); }
  function pill(status) {
    const item = node('span', `status-pill ${status}`);
    item.textContent = statusLabel(status);
    return item;
  }
  function renderTasks() {
    const list = $('task-list');
    list.replaceChildren();
    let tasks = state.tasks;
    if (state.filter === 'attention') tasks = tasks.filter(needsAttention);
    $('task-count').textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
    $('empty-tasks').classList.toggle('hidden', tasks.length > 0);
    for (const task of tasks) {
      const card = node('button', `task-card${task.id === state.selectedId ? ' selected' : ''}`);
      card.type = 'button';
      card.setAttribute('aria-current', task.id === state.selectedId ? 'true' : 'false');
      const top = node('span', 'task-card-top');
      top.append(node('span', 'task-card-title', task.title));
      const badge = pill(task.status);
      if (needsAttention(task)) badge.classList.add('needs-you');
      top.append(badge);
      card.append(top, node('span', 'task-card-meta', `${task.workspaceId} · Updated ${formatTime(task.updatedAt)}`));
      card.addEventListener('click', () => void selectTask(task.id));
      list.append(card);
    }
  }
  async function loadTasks() {
    const response = await api('/api/tasks');
    state.tasks = Array.isArray(response.tasks) ? response.tasks : [];
    renderTasks();
  }
  async function loadWorkspaces() {
    const response = await api('/api/workspaces');
    state.workspaces = Array.isArray(response.workspaces) ? response.workspaces : [];
    const select = $('workspace');
    select.replaceChildren();
    for (const workspace of state.workspaces) {
      const option = node('option', '', workspace.name);
      option.value = workspace.id;
      select.append(option);
    }
  }
  async function loadTask() {
    if (!state.selectedId) return;
    const response = await api(`/api/tasks/${encodeURIComponent(state.selectedId)}`);
    state.task = response.task;
    renderDetail();
  }
  async function loadEvents(catchUp = false) {
    if (!state.selectedId) return;
    const collected = [];
    let cursor = catchUp ? 0 : state.eventCursor;
    let pages = 0;
    do {
      const response = await api(`/api/tasks/${encodeURIComponent(state.selectedId)}/events?after=${cursor}`);
      const events = Array.isArray(response.events) ? response.events : [];
      collected.push(...events);
      if (events.length) cursor = events[events.length - 1].sequence;
      pages += 1;
      if (!catchUp || events.length < 200 || pages >= 10) break;
    } while (true);
    if (catchUp) state.events = collected;
    else if (collected.length) state.events.push(...collected);
    state.events = state.events.slice(-80);
    state.eventCursor = Math.max(state.eventCursor, cursor);
    renderActivity();
  }
  async function selectTask(taskId) {
    state.selectedId = taskId;
    state.task = null;
    state.events = [];
    state.eventCursor = 0;
    state.diff = null;
    renderTasks();
    try {
      await Promise.all([loadTask(), loadEvents(true)]);
    } catch (error) { showToast(error.message); }
  }
  function section(title, content) {
    const box = node('section', 'detail-section');
    box.append(node('h3', '', title));
    if (content) box.append(content);
    return box;
  }
  function button(label, className, callback) {
    const item = node('button', className, label);
    item.type = 'button';
    item.addEventListener('click', callback);
    return item;
  }
  function renderDetail() {
    const panel = $('detail-panel');
    if (!state.task) return;
    const task = state.task;
    panel.replaceChildren();
    const detail = node('div', 'task-detail');
    const header = node('header', 'detail-header');
    const heading = node('div');
    heading.append(node('p', 'eyebrow', `${task.workspaceId} · ${task.id.slice(0, 8)}`), node('h2', '', task.title));
    const meta = node('div', 'detail-meta');
    meta.append(pill(task.status), node('span', '', `Created ${formatTime(task.createdAt)}`));
    if (task.runApprovedAt) meta.append(node('span', '', `Run approved ${formatTime(task.runApprovedAt)}`));
    heading.append(meta);
    header.append(heading);
    const actions = node('div', 'detail-actions');
    if (['draft', 'ready', 'failed', 'interrupted'].includes(task.status)) {
      actions.append(button(task.status === 'draft' ? 'Approve run' : 'Approve resume', 'primary', () => void startTask(task)));
    }
    if (['queued', 'preparing', 'running', 'stopping', 'waiting', 'ready'].includes(task.status)) {
      actions.append(button('Stop task', 'danger', () => void stopTask(task)));
    }
    if (['review', 'accepted', 'changes_requested', 'rejected', 'failed', 'interrupted', 'cancelled'].includes(task.status)) {
      actions.append(button(state.diff ? 'Refresh diff' : 'Load diff', 'secondary', () => void loadDiff()));
    }
    header.append(actions);
    detail.append(header);

    const goal = node('p', 'task-goal', task.goal);
    const permissions = node('div', 'permission-chips');
    permissions.append(node('span', 'permission-chip', task.allowEdits ? 'Edits enabled' : 'Edits disabled'));
    permissions.append(node('span', 'permission-chip', task.allowCommands ? 'Commands enabled' : 'Commands disabled'));
    permissions.append(node('span', 'permission-chip', `${task.maxSteps} steps · ${Math.round(task.timeoutSeconds / 60)} min limit`));
    const goalSection = section('Task and permissions', goal);
    goalSection.append(permissions);
    detail.append(goalSection);

    if (task.summary) {
      const report = node('p', 'review-summary', task.summary);
      const summarySection = section('Agent report · unverified', report);
      if (task.outcome) summarySection.append(node('p', 'small-note', `Reported outcome: ${task.outcome}`));
      detail.append(summarySection);
    }
    if (task.error) {
      const box = node('div', 'attention-box');
      box.append(node('h3', '', statusLabel(task.status)), node('p', '', task.error));
      detail.append(box);
    }
    if (task.status === 'waiting' || task.status === 'changes_requested') {
      const box = node('div', 'attention-box');
      box.append(node('h3', '', task.status === 'waiting' ? 'The agent needs your input' : 'The reviewer requested changes'));
      box.append(node('p', '', task.question || task.reviewNote || 'Add follow-up instructions to continue.'));
      const form = node('form', 'answer-form');
      const textarea = node('textarea');
      textarea.maxLength = 8000;
      textarea.required = true;
      textarea.placeholder = 'Write a reply or steering instruction…';
      textarea.setAttribute('aria-label', 'Reply to the agent');
      const submit = node('button', 'primary', 'Send answer');
      submit.type = 'submit';
      form.append(textarea, submit);
      form.addEventListener('submit', event => { event.preventDefault(); void answerTask(task, textarea.value); });
      box.append(form);
      detail.append(box);
    }
    if (task.status === 'running') {
      const box = node('div', 'attention-box');
      box.append(node('h3', '', 'Steer the active run'));
      box.append(node('p', '', 'Your note is added to the next model step. It does not stop or restart the task.'));
      const form = node('form', 'answer-form');
      const textarea = node('textarea');
      textarea.maxLength = 4000;
      textarea.required = true;
      textarea.placeholder = 'Add a clarification or change of direction…';
      textarea.setAttribute('aria-label', 'Steer the active run');
      const submit = node('button', 'primary', 'Send steering');
      submit.type = 'submit';
      form.append(textarea, submit);
      form.addEventListener('submit', event => { event.preventDefault(); void steerTask(task, textarea.value); });
      box.append(form);
      detail.append(box);
    }
    if (task.status === 'ready') {
      const info = node('div', 'integration-note', 'Your answer is saved. Review the current permissions, then approve a separate resume action.');
      detail.append(info);
    }
    if (task.status === 'review') detail.append(renderReview(task));
    if (['accepted', 'changes_requested', 'rejected'].includes(task.status)) {
      const notice = task.status === 'accepted'
        ? 'Diff accepted. This records your review only; it does not merge or publish the branch.'
        : task.status === 'changes_requested' ? 'Changes were requested. Add steering instructions, then approve a separate resume.' : 'The result was rejected. The branch remains available for inspection.';
      detail.append(node('div', 'integration-note', notice));
    }
    if (state.diff) detail.append(renderDiff(task));
    const activity = section('Activity', node('ul', 'activity-list'));
    activity.id = 'activity-section';
    detail.append(activity);
    panel.append(detail);
    renderActivity();
  }
  function renderReview(task) {
    const box = node('section', 'detail-section');
    box.append(node('h3', '', 'Review required'));
    box.append(node('p', 'muted', 'Inspect the exact diff below. Accepting records a review decision; Git merge or publication stays separate.'));
    if (!state.diff) box.append(button('Load task diff', 'secondary', () => void loadDiff()));
    return box;
  }
  function renderDiff(task) {
    const box = node('section', 'detail-section');
    const toolbar = node('div', 'diff-toolbar');
    const title = node('div');
    title.append(node('h3', '', `Task diff · ${state.diff.fileCount} ${state.diff.fileCount === 1 ? 'file' : 'files'}`));
    title.append(node('p', 'small-note', `Review hash ${state.diff.diffHash.slice(0, 16)}${state.diff.redacted ? ' · known secret patterns redacted' : ''}`));
    toolbar.append(title);
    box.append(toolbar);
    const patch = node('pre', 'diff-block', state.diff.patch || 'No file changes were found.');
    patch.setAttribute('aria-label', 'Task diff');
    box.append(patch);
    if (task.status === 'review') {
      const review = node('form', 'review-actions');
      const note = node('textarea');
      note.maxLength = 4000;
      note.placeholder = 'Optional review note; required when requesting changes…';
      note.setAttribute('aria-label', 'Review note');
      const row = node('div', 'button-row');
      const accept = node('button', 'primary', 'Accept diff'); accept.type = 'button';
      const changes = node('button', 'secondary', 'Request changes'); changes.type = 'button';
      const reject = node('button', 'danger', 'Reject'); reject.type = 'button';
      accept.addEventListener('click', () => void reviewTask(task, 'accepted', note.value));
      changes.addEventListener('click', () => void reviewTask(task, 'changes_requested', note.value));
      reject.addEventListener('click', () => void reviewTask(task, 'rejected', note.value));
      row.append(accept, changes, reject);
      review.append(note, row);
      box.append(review);
    }
    return box;
  }
  function renderActivity() {
    const list = $('activity-section')?.querySelector('.activity-list');
    if (!list) return;
    list.replaceChildren();
    if (!state.events.length) {
      list.append(node('li', 'activity-item', 'No activity recorded yet.'));
      return;
    }
    for (const event of [...state.events].reverse()) {
      const item = node('li', 'activity-item');
      item.append(node('time', '', formatTime(event.createdAt)));
      const copy = node('span');
      const title = ({ task_created: 'Draft saved', run_approved: 'Run explicitly approved', worker_preparing: 'Preparing task sandbox', run_started: 'Agent started', worker_session_started: 'Session created', agent_question: 'Agent is waiting for input', follow_up_received: 'Answer saved · resume still requires approval', steering_queued: 'Human steering queued for the next model step', stop_requested: 'Stop requested', run_cancelled: 'Run stopped', run_interrupted: 'Run interrupted · inspect before retrying', run_failed: 'Run failed', agent_completed: 'Agent run ended · review required', diff_reviewed: 'Diff review recorded', agent_progress: `Agent progress · ${event.payload?.phase || 'working'}` })[event.kind] || event.kind.replaceAll('_', ' ');
      copy.append(node('strong', '', title));
      if (event.payload?.question) copy.append(node('p', 'small-note', event.payload.question));
      if (event.payload?.message) copy.append(node('p', 'small-note', event.payload.message));
      if (event.payload?.summary) copy.append(node('p', 'small-note', event.payload.summary));
      if (event.payload?.error) copy.append(node('p', 'small-note', event.payload.error));
      item.append(copy);
      list.append(item);
    }
  }
  async function createTask(event) {
    event.preventDefault();
    $('task-error').textContent = '';
    const payload = {
      workspaceId: $('workspace').value,
      title: $('title').value.trim(),
      goal: $('goal').value.trim(),
      allowEdits: $('allow-edits').checked,
      allowCommands: $('allow-commands').checked,
      maxSteps: Number($('max-steps').value),
      timeoutSeconds: Number($('timeout').value),
    };
    try {
      const result = await api('/api/tasks', { method: 'POST', body: payload, mutate: true });
      $('task-dialog').close();
      $('task-form').reset();
      await loadTasks();
      await selectTask(result.taskId);
      showToast('Draft saved. No task has started.');
    } catch (error) { $('task-error').textContent = error.message; }
  }
  async function startTask(task) {
    const permissions = `${task.allowEdits ? 'workspace edits allowed' : 'edits disabled'}; ${task.allowCommands ? 'commands allowed in the isolated container' : 'commands disabled'}`;
    const verb = task.status === 'draft' ? 'Start' : 'Resume';
    if (!window.confirm(`${verb} “${task.title}” in ${task.workspaceId}?\n\nPermissions: ${permissions}.\nBudget: ${task.maxSteps} steps, ${task.timeoutSeconds} seconds.\n\nThis starts work on the remote server.`)) return;
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/start`, { method: 'POST', body: {}, mutate: true });
      await refreshSelected();
      showToast('Run approved. The remote worker is preparing the task sandbox.');
    } catch (error) { showToast(error.message); }
  }
  async function answerTask(task, answer) {
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/answer`, { method: 'POST', body: { answer }, mutate: true });
      await refreshSelected();
      showToast('Answer saved. The task is ready; approve resume to continue.');
    } catch (error) { showToast(error.message); }
  }
  async function steerTask(task, message) {
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/steer`, { method: 'POST', body: { message }, mutate: true });
      await refreshSelected();
      showToast('Steering queued for the next model step. The run is still active.');
    } catch (error) { showToast(error.message); }
  }
  async function stopTask(task) {
    if (!window.confirm(`Stop “${task.title}”? The saved workspace remains available for inspection.`)) return;
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/stop`, { method: 'POST', body: {}, mutate: true });
      await refreshSelected();
      showToast('Stop requested.');
    } catch (error) { showToast(error.message); }
  }
  async function reviewTask(task, decision, note) {
    if (!state.diff) return;
    const labels = { accepted: 'Accept', changes_requested: 'Request changes', rejected: 'Reject' };
    if (decision === 'changes_requested' && !note.trim()) { showToast('Add a short note describing the requested changes.'); return; }
    if (!window.confirm(`${labels[decision]} the current diff for “${task.title}”? This does not merge or publish it.`)) return;
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/review`, { method: 'POST', body: { decision, note, diffHash: state.diff.diffHash }, mutate: true });
      state.diff = null;
      await refreshSelected();
      showToast('Review decision recorded.');
    } catch (error) { showToast(error.message); }
  }
  async function loadDiff() {
    try {
      const response = await api(`/api/tasks/${encodeURIComponent(state.selectedId)}/diff`);
      state.diff = response;
      renderDetail();
    } catch (error) { showToast(error.message); }
  }
  async function refreshSelected() {
    await loadTasks();
    if (state.selectedId) {
      await Promise.all([loadTask(), loadEvents(false)]);
      if (state.task?.status === 'review' && !state.diff) {
        try { const response = await api(`/api/tasks/${encodeURIComponent(state.selectedId)}/diff`); state.diff = response; renderDetail(); } catch { /* the task may have changed state between polls */ }
      }
    }
  }
  async function pairDevice(event) {
    event.preventDefault();
    $('login-error').textContent = '';
    const input = $('pair-token');
    const token = input.value;
    input.value = '';
    try {
      await api('/api/session/pair', { method: 'POST', body: { token } });
      await startApp();
    } catch (error) { $('login-error').textContent = error.message; input.focus(); }
  }
  async function logout() {
    try { await api('/api/session/logout', { method: 'POST', body: {} }); } catch { /* local view is cleared even if the session expired */ }
    state.selectedId = ''; state.task = null; state.diff = null;
    showLogin('');
  }
  async function startApp() {
    showApp();
    await Promise.all([loadWorkspaces(), loadTasks()]);
    if (state.tasks.length) await selectTask(state.selectedId && state.tasks.some(task => task.id === state.selectedId) ? state.selectedId : state.tasks[0].id);
    else $('detail-panel').replaceChildren(node('div', 'welcome panel', 'Create a task draft to get started.'));
    clearInterval(state.poll);
    state.poll = setInterval(async () => {
      if (!state.authenticated || document.hidden || state.loading) return;
      state.loading = true;
      try { await refreshSelected(); }
      catch { setConnection(false); }
      finally { state.loading = false; }
    }, 5000);
  }
  async function bootstrap() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    $('pair-form').addEventListener('submit', pairDevice);
    $('task-form').addEventListener('submit', createTask);
    $('new-task').addEventListener('click', () => { $('task-error').textContent = ''; $('task-dialog').showModal(); });
    $('close-dialog').addEventListener('click', () => $('task-dialog').close());
    $('cancel-task').addEventListener('click', () => $('task-dialog').close());
    $('logout').addEventListener('click', logout);
    document.querySelectorAll('.filter').forEach(item => item.addEventListener('click', () => {
      state.filter = item.dataset.filter;
      document.querySelectorAll('.filter').forEach(filter => filter.classList.toggle('active', filter === item));
      renderTasks();
    }));
    try {
      const session = await api('/api/session');
      if (session.authenticated) await startApp();
      else showLogin();
    } catch { showLogin('Remote control is unavailable. Check your connection and try again.'); }
  }
  void bootstrap();
})();
