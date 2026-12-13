(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  function errorMessage(error) {
    if (typeof error?.message === 'string' && error.message.trim()) return error.message;
    if (typeof error === 'string' && error.trim()) return error;
    return 'The request could not be completed.';
  }
  let actionConfirmResolve = null;
  let actionConfirmOrigin = null;
  let actionConfirmFallback = null;
  function settleActionConfirmation(accepted) {
    if (!actionConfirmResolve) return;
    const resolve = actionConfirmResolve;
    actionConfirmResolve = null;
    const origin = actionConfirmOrigin;
    actionConfirmOrigin = null;
    const fallback = actionConfirmFallback;
    actionConfirmFallback = null;
    const dialog = $('action-confirm');
    if (dialog.open) dialog.close();
    const canRestoreFocus = target =>
      target?.isConnected &&
      target.getClientRects().length &&
      (target.tabIndex >= 0 || target.hasAttribute('tabindex')) &&
      !target.matches(':disabled') &&
      !target.closest('[inert]');
    const target = canRestoreFocus(origin)
      ? origin
      : canRestoreFocus(fallback)
        ? fallback
        : canRestoreFocus($('new-task'))
          ? $('new-task')
          : null;
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (target && (!topDialog || topDialog.contains(target)))
      target.focus({ preventScroll: true });
    resolve(accepted);
  }
  function confirmAction(message, {
    title = 'Confirm action',
    acceptLabel = 'Continue',
    danger = false,
    fallback = null,
  } = {}) {
    const dialog = $('action-confirm');
    if (dialog.open) return Promise.resolve(false);
    $('action-confirm-title').textContent = title;
    $('action-confirm-message').textContent = message;
    const accept = $('action-confirm-accept');
    accept.textContent = acceptLabel;
    accept.classList.toggle('danger', danger);
    actionConfirmOrigin = document.activeElement;
    actionConfirmFallback = fallback;
    return new Promise(resolve => {
      actionConfirmResolve = resolve;
      dialog.showModal();
      $('action-confirm-cancel').focus({ preventScroll: true });
    });
  }
  function characterCount(value) {
    let count = 0;
    for (const character of value) count++;
    return count;
  }
  function setInvalid(control, invalid) {
    if (invalid) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  }
  let textareaErrorSequence = 0;
  const textareaErrors = new WeakMap();
  function reportTextareaError(textarea, message, rule) {
    let error = textareaErrors.get(textarea);
    if (!error) {
      const count = textarea.nextElementSibling;
      const output = node('p', 'error', '');
      output.id = `textarea-error-${++textareaErrorSequence}`;
      output.setAttribute('role', 'alert');
      if (count?.classList.contains('field-count')) count.after(output);
      else textarea.after(output);
      error = { output };
      textareaErrors.set(textarea, error);
      textarea.addEventListener('input', () => {
        const current = textareaErrors.get(textarea);
        if (!current) return;
        const value = textarea.value.trim();
        const resolved = current.rule === 'required'
          ? Boolean(value)
          : characterCount(textarea.value) <= current.limit;
        if (!resolved) return;
        current.output.textContent = '';
        textarea.removeAttribute('aria-invalid');
        textarea.removeAttribute('aria-errormessage');
        current.output.remove();
        textareaErrors.delete(textarea);
      });
    }
    error.rule = rule === 'required' ? 'required' : 'limit';
    error.limit = typeof rule === 'number' ? rule : null;
    error.output.textContent = message;
    textarea.setAttribute('aria-invalid', 'true');
    textarea.setAttribute('aria-errormessage', error.output.id);
    textarea.focus();
  }
  let taskFieldError = null;
  let taskFieldErrorRule = null;
  let taskFieldErrorMessage = '';
  function reportTaskFieldError(field, message, rule) {
    taskFieldError = field;
    taskFieldErrorRule = rule;
    taskFieldErrorMessage = message;
    $('task-error').textContent = message;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', 'task-error');
    field.focus();
  }
  let characterCounterSequence = 0;
  function addCharacterCounter(textarea, limit) {
    const output = node(
      'p',
      'small-note field-count',
      `0 / ${limit.toLocaleString()} characters`,
    );
    output.id = `character-count-${++characterCounterSequence}`;
    textarea.setAttribute('aria-describedby', output.id);
    textarea.after(output);
    const update = () => {
      const count = characterCount(textarea.value);
      const overLimit = count > limit;
      output.textContent = `${count.toLocaleString()} / ${limit.toLocaleString()} characters`
        + (overLimit ? ' · over limit' : '');
      output.classList.toggle('over-limit', overLimit);
      const error = textareaErrors.get(textarea);
      setInvalid(textarea, overLimit || Boolean(error));
      if (overLimit) textarea.setAttribute('aria-errormessage', output.id);
      else if (error) textarea.setAttribute('aria-errormessage', error.output.id);
      else textarea.removeAttribute('aria-errormessage');
    };
    textarea.addEventListener('input', update);
    update();
  }
  function updateTaskFieldCounts() {
    const titleCount = characterCount($('title').value.trim());
    const goalCount = characterCount($('goal').value.trim());
    const titleTooLong = titleCount > 160;
    const goalTooLong = goalCount > 12000;
    const titleOutput = $('title-count');
    const goalOutput = $('goal-count');
    titleOutput.textContent = `${titleCount.toLocaleString()} / 160 characters${titleTooLong ? ' · over limit' : ''}`;
    goalOutput.textContent = `${goalCount.toLocaleString()} / 12,000 characters${goalTooLong ? ' · over limit' : ''}`;
    titleOutput.classList.toggle('over-limit', titleTooLong);
    goalOutput.classList.toggle('over-limit', goalTooLong);
    setInvalid($('title'), titleTooLong || taskFieldError === $('title'));
    setInvalid($('goal'), goalTooLong || taskFieldError === $('goal'));
    if (titleTooLong) $('title').setAttribute('aria-errormessage', 'title-count');
    else if (taskFieldError === $('title')) $('title').setAttribute('aria-errormessage', 'task-error');
    else $('title').removeAttribute('aria-errormessage');
    if (goalTooLong) $('goal').setAttribute('aria-errormessage', 'goal-count');
    else if (taskFieldError === $('goal')) $('goal').setAttribute('aria-errormessage', 'task-error');
    else $('goal').removeAttribute('aria-errormessage');
    const fieldErrors = [
      titleTooLong
        ? 'Task titles can contain at most 160 characters.'
        : taskFieldError === $('title') ? taskFieldErrorMessage : '',
      goalTooLong
        ? 'Task instructions can contain at most 12,000 characters.'
        : taskFieldError === $('goal') ? taskFieldErrorMessage : '',
    ].filter(Boolean).join(' ');
    if ($('task-error').textContent !== fieldErrors)
      $('task-error').textContent = fieldErrors;
  }
  function clearTaskFieldErrors() {
    $('task-error').textContent = '';
    taskFieldError = null;
    taskFieldErrorRule = null;
    taskFieldErrorMessage = '';
    for (const field of [$('title'), $('goal')]) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
    }
  }
  function clearTaskRecoveryNotice() {
    $('task-recovery').textContent = '';
    $('task-recovery').hidden = true;
  }
  function resetTaskDraftForm() {
    $('task-form').reset();
    clearTaskFieldErrors();
    clearTaskRecoveryNotice();
    updateTaskFieldCounts();
  }
  const state = {
    authenticated: false,
    tasks: [],
    workspaces: [],
    selectedId: '',
    task: null,
    taskError: '',
    taskLoading: false,
    filter: 'all',
    events: [],
    eventCursor: 0,
    eventsError: '',
    eventsLoading: false,
    diff: null,
    diffLoading: false,
    diffError: '',
    poll: 0,
    loading: false,
    pairing: false,
    creatingTask: false,
    pendingTaskDraft: null,
    pendingMessageDrafts: new Map(),
    messageDrafts: new Map(),
  };
  let toastTimer = 0;
  let taskListSequence = 0;
  let taskListRefreshFailed = false;
  let taskListHasLoaded = false;
  let taskLoadSequence = 0;
  let taskSelectionSequence = 0;
  let eventLoadSequence = 0;
  let diffLoadSequence = 0;
  let lastRefreshError = '';
  const pendingTaskActions = new Set();
  window.addEventListener('beforeunload', event => {
    const hasPendingDraft = Boolean(
      state.pendingTaskDraft ||
      state.pendingMessageDrafts.size > 0 ||
      (state.authenticated && (hasTaskDraftChanges() || hasTaskMessageDrafts())),
    );
    if (!hasPendingDraft) return;
    event.preventDefault();
    event.returnValue = '';
  });

  function node(tag, className = '', value = '') {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (value !== undefined && value !== null) item.textContent = String(value);
    return item;
  }
  function idempotencyKey() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
  async function api(path, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.mutate ? { 'Idempotency-Key': idempotencyKey() } : {}),
    };
    let response;
    try {
      response = await fetch(path, {
        method: options.method || 'GET',
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      setConnection(false);
      throw new Error('Remote control could not be reached. Check your connection and try again.');
    }
    setConnection(true);
    let data = {};
    try {
      data = await response.json();
    } catch {
      throw new Error(`Remote control returned an invalid response (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      if (response.status === 401 && !path.includes('/session/pair')) {
        showLogin('Your session is no longer valid. Pair this device again.', {
          preserveTaskDraft: !path.includes('/session/logout'),
        });
      }
      const message = typeof data?.error === 'string'
        ? data.error
        : `Request failed (${response.status}).`;
      throw new Error(message);
    }
    return data;
  }
  function setConnection(online) {
    const status = $('connection');
    const label = online ? 'Connected' : 'Offline';
    if (status.textContent === label && status.classList.contains('online') === online) return;
    status.textContent = label;
    status.classList.toggle('online', online);
    status.classList.toggle('offline', !online);
  }
  function clearAuthenticatedView() {
    taskListSequence += 1;
    taskListRefreshFailed = false;
    taskListHasLoaded = false;
    taskLoadSequence += 1;
    taskSelectionSequence += 1;
    eventLoadSequence += 1;
    diffLoadSequence += 1;
    state.tasks = [];
    state.workspaces = [];
    state.selectedId = '';
    state.task = null;
    state.taskError = '';
    state.taskLoading = false;
    state.filter = 'all';
    state.events = [];
    state.eventCursor = 0;
    state.eventsError = '';
    state.eventsLoading = false;
    state.diff = null;
    state.diffLoading = false;
    state.diffError = '';
    state.loading = false;
    state.creatingTask = false;
    state.messageDrafts.clear();

    $('task-list').replaceChildren();
    $('task-list').setAttribute('aria-busy', 'false');
    $('task-count').textContent = '';
    $('task-list-announcement').textContent = '';
    $('task-filter-note').replaceChildren();
    $('task-filter-note').hidden = true;
    $('empty-tasks').textContent = 'No tasks yet. Create a draft to get started.';
    $('empty-tasks').classList.remove('hidden');
    $('detail-panel').replaceChildren();
    $('detail-panel').dataset.taskId = '';
    resetTaskDraftForm();
    $('workspace').replaceChildren(node('option', '', 'Pair device to load workspaces'));
    $('workspace').disabled = true;
    $('workspace-help').textContent = '';
    $('workspace-retry').hidden = true;
    $('workspace-retry').disabled = false;
    $('save-task').disabled = true;
    const taskDialog = $('task-dialog');
    if (taskDialog.open) taskDialog.close();
    document.querySelectorAll('.filter').forEach(filter => {
      const selected = filter.id === 'filter-all';
      filter.classList.toggle('active', selected);
      filter.setAttribute('aria-pressed', String(selected));
    });
  }
  function showToast(message) {
    if (!state.authenticated) return;
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('visible');
      toast.textContent = '';
      toastTimer = 0;
    }, 3200);
  }
  function showLogin(message = '', { preserveTaskDraft = false } = {}) {
    if (preserveTaskDraft) {
      if (hasTaskDraftChanges()) state.pendingTaskDraft = captureTaskDraft();
      const taskId = $('detail-panel').dataset.taskId;
      if (taskId) {
        for (const input of $('detail-panel').querySelectorAll('textarea[aria-label]'))
          saveTaskMessageDraft(taskId, input.getAttribute('aria-label'), input.value);
      }
      state.pendingMessageDrafts = new Map(
        [...state.messageDrafts].map(([taskId, drafts]) => [taskId, new Map(drafts)]),
      );
    } else {
      state.pendingTaskDraft = null;
      state.pendingMessageDrafts.clear();
    }
    state.authenticated = false;
    clearInterval(state.poll);
    state.poll = 0;
    clearAuthenticatedView();
    clearTimeout(toastTimer);
    toastTimer = 0;
    $('toast').textContent = '';
    $('toast').classList.remove('visible');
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
  const timeFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(Number(value) * 1000);
    if (!Number.isFinite(date.getTime())) return '—';
    return timeFormatter.format(date);
  }
  function statusLabel(status) {
    const labels = {
      draft: 'Draft',
      queued: 'Queued',
      preparing: 'Preparing',
      running: 'Running',
      stopping: 'Stopping',
      waiting: 'Needs your answer',
      ready: 'Ready to resume',
      review: 'Review diff',
      accepted: 'Accepted',
      changes_requested: 'Changes requested',
      rejected: 'Rejected',
      failed: 'Failed',
      interrupted: 'Interrupted',
      cancelled: 'Cancelled',
    };
    return labels[status] || String(status || 'Unknown').replaceAll('_', ' ');
  }
  const activityTitles = {
    task_created: 'Draft saved',
    run_approved: 'Run explicitly approved',
    worker_preparing: 'Preparing task sandbox',
    run_started: 'Agent started',
    worker_session_started: 'Session created',
    agent_question: 'Agent is waiting for input',
    follow_up_received: 'Answer saved · resume still requires approval',
    steering_queued: 'Human steering queued for the next model step',
    stop_requested: 'Stop requested',
    run_cancelled: 'Run stopped',
    run_interrupted: 'Run interrupted · inspect before retrying',
    run_failed: 'Run failed',
    agent_completed: 'Agent run ended · review required',
    diff_reviewed: 'Diff review recorded',
  };
  function activityTitle(event) {
    const kind = typeof event?.kind === 'string' ? event.kind : 'unknown_activity';
    if (kind === 'agent_progress') {
      return `Agent progress · ${event.payload?.phase || 'working'}`;
    }
    return activityTitles[kind] || kind.replaceAll('_', ' ');
  }
  function needsAttention(task) {
    return [
      'draft',
      'waiting',
      'ready',
      'review',
      'failed',
      'interrupted',
      'changes_requested',
    ].includes(task.status);
  }
  function pill(status) {
    const item = node('span', `status-pill ${status}`);
    item.textContent = statusLabel(status);
    return item;
  }
  function workspaceLabel(workspaceId) {
    return state.workspaces.find(workspace => workspace.id === workspaceId)?.name
      || workspaceId
      || 'Unknown workspace';
  }
  function renderTasks() {
    const list = $('task-list');
    const sidebar = list.closest('.sidebar');
    const sidebarScrollTop = sidebar?.scrollTop ?? 0;
    const focusedTaskId = list.contains(document.activeElement) ? document.activeElement.dataset.taskId : '';
    list.replaceChildren();
    let tasks = state.tasks;
    if (state.filter === 'attention') tasks = tasks.filter(needsAttention);
    const attentionCount = state.tasks.filter(needsAttention).length;
    const countText = state.filter === 'attention'
      ? `${tasks.length} of ${state.tasks.length} tasks need your attention`
      : `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}${attentionCount
        ? ` · ${attentionCount} ${attentionCount === 1 ? 'task needs' : 'tasks need'} attention`
        : ''}`;
    if ($('task-count').textContent !== countText) $('task-count').textContent = countText;
    const selectedTask = state.tasks.find(task => task.id === state.selectedId);
    const filterNote = $('task-filter-note');
    const showFilterNote = Boolean(selectedTask && !tasks.includes(selectedTask));
    filterNote.hidden = !showFilterNote;
    if (showFilterNote && !filterNote.hasChildNodes()) {
      filterNote.append(document.createTextNode('The open task is hidden by this filter. '));
      filterNote.append(button('Show all tasks', 'quiet', () => {
        const showAll = $('filter-all');
        showAll.click();
        showAll.focus();
      }));
    }
    if (state.filter === 'attention' && state.tasks.length && !tasks.length) {
      $('empty-tasks').textContent = 'No tasks need your attention right now.';
    } else {
      $('empty-tasks').textContent = 'No tasks yet. Create a draft to get started.';
    }
    $('empty-tasks').classList.toggle('hidden', tasks.length > 0);
    let activeCard = null;
    for (const task of tasks) {
      const card = node('button', `task-card${task.id === state.selectedId ? ' selected' : ''}`);
      card.type = 'button';
      card.dataset.taskId = task.id;
      card.tabIndex = -1;
      card.setAttribute('aria-current', task.id === state.selectedId ? 'true' : 'false');
      const top = node('span', 'task-card-top');
      top.append(node('span', 'task-card-title', task.title));
      const badge = pill(task.status);
      if (needsAttention(task)) badge.classList.add('needs-you');
      top.append(badge);
      card.append(top, node('span', 'task-card-meta', `${workspaceLabel(task.workspaceId)} · Updated ${formatTime(task.updatedAt)}`));
      card.addEventListener('click', () => void selectTask(task.id));
      list.append(card);
      if (task.id === focusedTaskId) activeCard = card;
    }
    activeCard ||= [...list.querySelectorAll('.task-card')]
      .find(card => card.dataset.taskId === state.selectedId)
      || list.querySelector('.task-card');
    if (activeCard) activeCard.tabIndex = 0;
    if (sidebar) sidebar.scrollTop = sidebarScrollTop;
    if (focusedTaskId) {
      const focusedCard = [...list.querySelectorAll('.task-card')]
        .find(card => card.dataset.taskId === focusedTaskId);
      (focusedCard || document.querySelector('.filter.active'))?.focus();
    }
  }
  $('task-list').addEventListener('keydown', event => {
    const cards = [...$('task-list').querySelectorAll('.task-card')];
    const currentIndex = cards.indexOf(document.activeElement);
    if (currentIndex < 0 || !cards.length) return;
    let nextCard = null;
    if (event.key === 'Home') nextCard = cards[0];
    else if (event.key === 'End') nextCard = cards[cards.length - 1];
    else {
      const direction = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      }[event.key];
      if (!direction) return;
      const currentRect = cards[currentIndex].getBoundingClientRect();
      const currentX = currentRect.left + currentRect.width / 2;
      const currentY = currentRect.top + currentRect.height / 2;
      const [vertical, horizontal] = direction;
      const candidates = cards.flatMap((card, index) => {
        if (index === currentIndex) return [];
        const rect = card.getBoundingClientRect();
        const dx = rect.left + rect.width / 2 - currentX;
        const dy = rect.top + rect.height / 2 - currentY;
        const primary = vertical ? dy * vertical : dx * horizontal;
        if (primary <= 0) return [];
        const perpendicular = vertical ? Math.abs(dx) : Math.abs(dy);
        return [{ card, score: primary + perpendicular * 2 }];
      });
      nextCard = candidates.sort((a, b) => a.score - b.score)[0]?.card || null;
    }
    if (!nextCard || nextCard === cards[currentIndex]) return;
    event.preventDefault();
    cards[currentIndex].tabIndex = -1;
    nextCard.tabIndex = 0;
    nextCard.focus();
  });
  async function loadTasks({ announceChanges = false } = {}) {
    const request = ++taskListSequence;
    const initialLoad = !taskListHasLoaded;
    $('task-list').setAttribute('aria-busy', 'true');
    try {
      const response = await api('/api/tasks');
      if (request !== taskListSequence) return;
      const tasks = Array.isArray(response.tasks) ? response.tasks : [];
      const previousTasks = state.tasks;
      const unchanged = state.tasks.length === tasks.length && state.tasks.every((task, index) => {
        const next = tasks[index];
        return task.id === next.id &&
          task.title === next.title &&
          task.workspaceId === next.workspaceId &&
          task.status === next.status &&
          task.updatedAt === next.updatedAt;
      });
      state.tasks = tasks;
      if (announceChanges && taskListHasLoaded) {
        const previousById = new Map(previousTasks.map((task) => [task.id, task]));
        const nextIds = new Set(tasks.map((task) => task.id));
        const changes = [];
        for (const task of tasks) {
          const previous = previousById.get(task.id);
          if (!previous) changes.push(`“${task.title}” was added with status ${statusLabel(task.status)}.`);
          else if (task.id !== state.selectedId && previous.status !== task.status) {
            changes.push(`“${task.title}” is now ${statusLabel(task.status)}.`);
          }
        }
        for (const task of previousTasks) {
          if (task.id !== state.selectedId && !nextIds.has(task.id)) {
            changes.push(`“${task.title}” is no longer available.`);
          }
        }
        const remaining = changes.length - 3;
        const announcement = changes.length > 3
          ? `${changes.slice(0, 3).join(' ')} ${remaining} more task ${remaining === 1 ? 'update' : 'updates'}.`
          : changes.join(' ');
        $('task-list-announcement').textContent = announcement;
      }
      taskListHasLoaded = true;
      const needsRender = !unchanged || taskListRefreshFailed || initialLoad;
      taskListRefreshFailed = false;
      if (needsRender) {
        renderTasks();
      }
    } catch (error) {
      if (request === taskListSequence) {
        taskListRefreshFailed = true;
        $('task-count').textContent = state.tasks.length
          ? 'Could not refresh tasks. Showing the last loaded list.'
          : 'Task list unavailable.';
        if (!state.tasks.length) {
          $('empty-tasks').textContent = state.poll
            ? 'Could not refresh tasks. The app will try again automatically.'
            : 'Could not load tasks. Use Retry loading in the task panel to try again.';
          $('empty-tasks').classList.remove('hidden');
        }
        throw error;
      }
    } finally {
      if (request === taskListSequence) $('task-list').setAttribute('aria-busy', 'false');
    }
  }
  function showNoWorkspaces(message = 'No workspaces are available for remote tasks. Configure an allowed workspace on the server, then check again.') {
    const help = $('workspace-help');
    help.textContent = message;
    $('workspace').disabled = true;
    $('workspace-retry').hidden = false;
    $('workspace-retry').disabled = false;
    $('workspace-retry').textContent = 'Check again';
    $('save-task').disabled = true;
    if ($('task-dialog').open) $('workspace-retry').focus({ preventScroll: true });
  }
  async function loadWorkspaces() {
    const select = $('workspace');
    const help = $('workspace-help');
    const retry = $('workspace-retry');
    const save = $('save-task');
    select.disabled = true;
    select.replaceChildren(node('option', '', 'Checking available workspaces…'));
    help.textContent = 'Checking available workspaces…';
    retry.hidden = true;
    save.disabled = true;

    let response;
    try {
      response = await api('/api/workspaces');
    } catch (error) {
      state.workspaces = [];
      if (state.authenticated) {
        showNoWorkspaces(`Could not check available workspaces. ${errorMessage(error)}`);
      }
      throw error;
    }
    state.workspaces = Array.isArray(response.workspaces) ? response.workspaces : [];
    select.replaceChildren();
    const restoreWorkspaceFocus =
      help.contains(document.activeElement) || retry.contains(document.activeElement);
    if (!state.workspaces.length) {
      const option = node('option', '', 'No workspaces available');
      option.value = '';
      option.disabled = true;
      option.selected = true;
      select.append(option);
      showNoWorkspaces();
      return;
    }
    help.textContent = '';
    retry.hidden = true;
    save.disabled = false;
    select.disabled = false;
    for (const workspace of state.workspaces) {
      const option = node('option', '', workspace.name);
      option.value = workspace.id;
      select.append(option);
    }
    renderTasks();
    if (restoreWorkspaceFocus && $('task-dialog').open) {
      select.focus({ preventScroll: true });
    }
  }
  async function loadTask() {
    if (!state.selectedId) return;
    const taskId = state.selectedId;
    const request = ++taskLoadSequence;
    const retryHadFocus = $('detail-panel').contains(document.activeElement) &&
      document.activeElement.dataset.focusKey === 'task-refresh';
    const showLoading = Boolean(state.task && state.taskError);
    let shouldRender = showLoading;
    if (showLoading) {
      state.taskLoading = true;
      renderDetail();
    }
    try {
      const response = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
      if (state.selectedId !== taskId || request !== taskLoadSequence) return;
      const unchanged = state.task && JSON.stringify(state.task) === JSON.stringify(response.task);
      state.task = response.task;
      state.taskError = '';
      if (!unchanged) shouldRender = true;
    } catch (error) {
      if (state.selectedId === taskId && request === taskLoadSequence) {
        state.taskError = errorMessage(error);
        shouldRender = true;
      }
      throw error;
    } finally {
      if (state.selectedId === taskId && request === taskLoadSequence) {
        state.taskLoading = false;
        if (shouldRender) renderDetail();
        if (retryHadFocus) {
          const target = state.taskError
            ? $('detail-panel').querySelector('[data-focus-key="task-refresh"]')
            : $('detail-panel').querySelector('h2');
          target?.focus({ preventScroll: true });
        }
      }
    }
  }
  async function loadEvents(catchUp = false) {
    if (!state.selectedId || state.eventsLoading) return;
    const taskId = state.selectedId;
    const request = ++eventLoadSequence;
    const retryHadFocus = $('activity-section')?.contains(document.activeElement) &&
      document.activeElement.dataset.focusKey === 'activity-retry';
    const collected = [];
    let cursor = catchUp ? 0 : state.eventCursor;
    let pages = 0;
    state.eventsLoading = true;
    state.eventsError = '';
    renderActivity();
    if (retryHadFocus)
      $('activity-section')?.querySelector('.activity-item[role="status"]')?.focus({ preventScroll: true });
    try {
      do {
        const response = await api(`/api/tasks/${encodeURIComponent(taskId)}/events?after=${cursor}`);
        const events = Array.isArray(response.events) ? response.events : [];
        collected.push(...events);
        if (events.length) cursor = events[events.length - 1].sequence;
        pages += 1;
        if (!catchUp || events.length < 200 || pages >= 10) break;
      } while (true);
    } catch (error) {
      if (state.selectedId === taskId && request === eventLoadSequence)
        state.eventsError = errorMessage(error);
      throw error;
    } finally {
      if (state.selectedId === taskId && request === eventLoadSequence) {
        state.eventsLoading = false;
        renderActivity();
        if (retryHadFocus && state.eventsError)
          $('activity-section')?.querySelector('[data-focus-key="activity-retry"]')?.focus({ preventScroll: true });
      }
    }
    if (state.selectedId !== taskId || request !== eventLoadSequence) return;
    state.eventsError = '';
    if (collected.length) {
      const bySequence = new Map(state.events.map(event => [event.sequence, event]));
      for (const event of collected) bySequence.set(event.sequence, event);
      state.events = [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
    }
    state.events = state.events.slice(-80);
    state.eventCursor = Math.max(state.eventCursor, cursor);
    renderActivity();
    if (retryHadFocus)
      $('activity-section')?.querySelector('h3')?.focus({ preventScroll: true });
  }
  async function selectTask(taskId) {
    const selection = ++taskSelectionSequence;
    const detailHadFocus = $('detail-panel').contains(document.activeElement);
    eventLoadSequence += 1;
    state.selectedId = taskId;
    state.task = null;
    state.taskError = '';
    state.taskLoading = false;
    state.events = [];
    state.eventCursor = 0;
    state.eventsError = '';
    state.eventsLoading = false;
    state.diff = null;
    state.diffLoading = false;
    state.diffError = '';
    renderTasks();
    const loading = node('p', 'muted', 'Loading task details…');
    loading.setAttribute('role', 'status');
    $('detail-panel').replaceChildren(loading);
    const task = state.tasks.find(item => item.id === taskId);
    const [taskResult, eventResult] = await Promise.allSettled([loadTask(), loadEvents(true)]);
    if (state.selectedId !== taskId || selection !== taskSelectionSequence) return;
    if (taskResult.status === 'rejected') {
      const error = node('div', 'attention-box');
      error.setAttribute('role', 'alert');
      error.append(node('p', '', `Could not load task details. ${errorMessage(taskResult.reason)}`));
      const retry = button('Retry', 'primary compact', () => void selectTask(taskId));
      error.append(retry);
      $('detail-panel').replaceChildren(error);
      if (detailHadFocus) retry.focus({ preventScroll: true });
      showToast('Task details could not be loaded.');
    } else if (eventResult.status === 'rejected') {
      const opened = task ? `Opened ${task.title}. Status: ${statusLabel(state.task?.status || task.status)}. ` : 'Task details loaded. ';
      showToast(`${opened}Activity could not be refreshed: ${errorMessage(eventResult.reason)}`);
    } else if (task) {
      showToast(`Opened ${task.title}. Status: ${statusLabel(state.task?.status || task.status)}.`);
    }
    if (detailHadFocus && taskResult.status === 'fulfilled')
      $('detail-panel').querySelector('h2')?.focus({ preventScroll: true });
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
  async function withTaskAction(taskId, action, control) {
    if (pendingTaskActions.has(taskId)) {
      throw new Error('Another action is still running for this task. Please wait.');
    }
    pendingTaskActions.add(taskId);
    const originalLabel = control?.textContent;
    const focusKey = control?.dataset.focusKey || '';
    const panel = $('detail-panel');
    const activeElement = panel.contains(document.activeElement) ? document.activeElement : null;
    const focusedLabel = activeElement?.getAttribute('aria-label') || '';
    const restoreFocus = control === activeElement;
    if (control) {
      control.disabled = true;
      control.textContent = 'Working…';
      control.setAttribute('aria-busy', 'true');
    }

    try {
      return await action();
    } finally {
      pendingTaskActions.delete(taskId);
      if (control?.isConnected) {
        control.disabled = false;
        control.textContent = originalLabel;
        control.removeAttribute('aria-busy');
      }

      if ((restoreFocus || focusedLabel) && document.activeElement === document.body) {
        const labeledControl = focusedLabel
          ? [...panel.querySelectorAll('[aria-label]')].find(
              (element) => element.getAttribute('aria-label') === focusedLabel,
            )
          : null;
        const keyedControl = focusKey
          ? [...panel.querySelectorAll('button')].find(
              (button) => button.dataset.focusKey === focusKey,
            )
          : null;
        const actionControl = restoreFocus && (control?.isConnected ? control : keyedControl);
        const restoredTarget =
          (labeledControl && !labeledControl.disabled ? labeledControl : actionControl);
        const target = restoredTarget ||
          panel.querySelector('.detail-actions button') ||
          panel.querySelector('button');
        if (target?.isConnected && !target.disabled && target.getClientRects().length) {
          if (target === restoredTarget) target.focus({ preventScroll: true });
          else target.focus();
        }
      }
    }
  }
  async function refreshAfterTaskAction(successMessage) {
    try {
      await refreshSelected();
    } catch (error) {
      showToast(`Action submitted, but the task view could not refresh: ${errorMessage(error)}`);
      return;
    }
    showToast(successMessage);
  }
  function clearSubmittedMessage(taskId, label, submittedText) {
    const savedDrafts = state.messageDrafts.get(taskId);
    if (savedDrafts?.get(label) === submittedText) {
      savedDrafts.delete(label);
      if (!savedDrafts.size) state.messageDrafts.delete(taskId);
    }
    if (state.selectedId !== taskId) return;
    const input = [...$('detail-panel').querySelectorAll('textarea[aria-label]')]
      .find(item => item.getAttribute('aria-label') === label);
    if (input?.value === submittedText) input.value = '';
  }
  function renderDetail() {
    const panel = $('detail-panel');
    if (!state.task) return;
    const previousTaskId = panel.dataset.taskId;
    if (previousTaskId) {
      for (const input of panel.querySelectorAll('textarea[aria-label]'))
        saveTaskMessageDraft(previousTaskId, input.getAttribute('aria-label'), input.value);
    }
    const task = state.task;
    const drafts = new Map(state.messageDrafts.get(task.id) || []);
    const focusedLabel = panel.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : '';
    const focusedRange = focusedLabel && document.activeElement.matches('textarea[aria-label]')
      ? {
        start: document.activeElement.selectionStart,
        end: document.activeElement.selectionEnd,
        direction: document.activeElement.selectionDirection,
      }
      : null;
    const activeButton =
      panel.contains(document.activeElement) &&
      document.activeElement.tagName === 'BUTTON'
      ? document.activeElement.textContent.trim()
      : '';
    const focusedButtonKey =
      panel.contains(document.activeElement) &&
      document.activeElement.tagName === 'BUTTON'
      ? document.activeElement.dataset.focusKey || ''
      : '';
    panel.dataset.taskId = task.id;
    panel.replaceChildren();
    const detail = node('div', 'task-detail');
    const header = node('header', 'detail-header');
    const heading = node('div');
    const taskTitle = node('h2', '', task.title);
    taskTitle.tabIndex = -1;
    heading.append(node('p', 'eyebrow', `${workspaceLabel(task.workspaceId)} · ${task.id.slice(0, 8)}`), taskTitle);
    const meta = node('div', 'detail-meta');
    meta.append(pill(task.status), node('span', '', `Created ${formatTime(task.createdAt)}`));
    if (task.runApprovedAt) meta.append(node('span', '', `Run approved ${formatTime(task.runApprovedAt)}`));
    heading.append(meta);
    header.append(heading);
    const actions = node('div', 'detail-actions');
    if (['draft', 'ready', 'failed', 'interrupted'].includes(task.status)) {
      const runButton = button(task.status === 'draft' ? 'Approve run' : 'Approve resume', 'primary', event => void startTask(task, event.currentTarget));
      runButton.dataset.focusKey = 'task-run';
      actions.append(runButton);
    }
    if (['queued', 'preparing', 'running', 'stopping', 'waiting', 'ready'].includes(task.status)) {
      const stopButton = button('Stop task', 'danger', event => void stopTask(task, event.currentTarget));
      stopButton.dataset.focusKey = 'task-stop';
      actions.append(stopButton);
    }
    if (['accepted', 'changes_requested', 'rejected', 'failed', 'interrupted', 'cancelled'].includes(task.status)) {
      const diffButton = button(
        state.diffLoading ? 'Loading diff…' : state.diffError ? 'Retry diff' : state.diff ? 'Refresh diff' : 'Load diff',
        'secondary',
        () => void loadDiff(),
      );
      diffButton.dataset.focusKey = 'task-diff';
      diffButton.disabled = state.diffLoading;
      if (state.diffLoading) diffButton.setAttribute('aria-busy', 'true');
      actions.append(diffButton);
    }
    header.append(actions);
    detail.append(header);
    if (state.taskError) {
      const error = node('div', 'attention-box task-refresh-error');
      const message = node('p', '', `Could not refresh task details. Showing the last loaded version. ${state.taskError} Task actions are paused until the details refresh.`);
      message.setAttribute('role', 'alert');
      message.setAttribute('aria-live', 'assertive');
      message.setAttribute('aria-atomic', 'true');
      error.append(message);
      const retry = button(state.taskLoading ? 'Retrying…' : 'Retry task details', 'quiet', () => {
        void loadTask().catch(() => {});
      });
      retry.dataset.focusKey = 'task-refresh';
      retry.disabled = state.taskLoading;
      if (state.taskLoading) retry.setAttribute('aria-busy', 'true');
      error.append(retry);
      detail.append(error);
    }
    const dormantDrafts = [...drafts.keys()].filter(label =>
      !(['waiting', 'changes_requested'].includes(task.status) && label === 'Reply to the agent') &&
      !(task.status === 'running' && label === 'Steer the active run'),
    );
    if (dormantDrafts.length) {
      const notice = node(
        'p',
        'integration-note',
        'An unsent message draft is being kept in this tab. It will reappear if this task can accept it again; signing out or closing this tab discards it.',
      );
      notice.setAttribute('role', 'status');
      detail.append(notice);
    }
    if (state.diffError && !state.diff && task.status !== 'review') {
      const error = node('p', 'attention-box diff-load-error', `Could not load the task diff. ${state.diffError}`);
      error.setAttribute('role', 'alert');
      detail.append(error);
    }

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
      form.noValidate = true;
      const textarea = node('textarea');
      textarea.required = true;
      textarea.placeholder = 'Write a reply or steering instruction…';
      textarea.setAttribute('aria-label', 'Reply to the agent');
      trackTaskMessageDraft(textarea, task.id, 'Reply to the agent');
      addCharacterCounter(textarea, 8000);
      const submit = node('button', 'primary', 'Send answer');
      submit.type = 'submit';
      submit.dataset.focusKey = 'task-answer';
      form.append(textarea, submit);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void answerTask(task, textarea.value, event.submitter || submit);
      });
      box.append(form);
      detail.append(box);
    }
    if (task.status === 'running') {
      const box = node('div', 'attention-box');
      box.append(node('h3', '', 'Steer the active run'));
      box.append(node('p', '', 'Your note is added to the next model step. It does not stop or restart the task.'));
      const form = node('form', 'answer-form');
      form.noValidate = true;
      const textarea = node('textarea');
      textarea.required = true;
      textarea.placeholder = 'Add a clarification or change of direction…';
      textarea.setAttribute('aria-label', 'Steer the active run');
      trackTaskMessageDraft(textarea, task.id, 'Steer the active run');
      addCharacterCounter(textarea, 4000);
      const submit = node('button', 'primary', 'Send steering');
      submit.type = 'submit';
      submit.dataset.focusKey = 'task-steer';
      form.append(textarea, submit);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void steerTask(task, textarea.value, event.submitter || submit);
      });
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
    activity.querySelector('h3').tabIndex = -1;
    detail.append(activity);
    if (state.taskError) {
      for (const control of detail.querySelectorAll(
        '.detail-actions button:not([data-focus-key="task-diff"]), form button, form input, form select, form textarea',
      )) control.disabled = true;
    }
    panel.append(detail);
    for (const input of panel.querySelectorAll('textarea[aria-label]')) {
      const label = input.getAttribute('aria-label');
      if (drafts.has(label)) {
        input.value = drafts.get(label);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (label && label === focusedLabel) {
        input.focus();
        if (focusedRange) input.setSelectionRange(focusedRange.start, focusedRange.end, focusedRange.direction);
      }
    }
    if (state.taskError && focusedLabel) {
      const previousField = [...panel.querySelectorAll('textarea[aria-label]')]
        .find((input) => input.getAttribute('aria-label') === focusedLabel);
      if (previousField?.disabled)
        panel.querySelector('[data-focus-key="task-refresh"]')?.focus();
    }
    if (focusedButtonKey || activeButton) {
      const focusedButton = [...panel.querySelectorAll('button')]
        .find((button) =>
          focusedButtonKey
            ? button.dataset.focusKey === focusedButtonKey
            : button.textContent.trim() === activeButton,
        );
      if (focusedButton && !focusedButton.disabled) focusedButton.focus();
      else if (state.taskError)
        panel.querySelector('[data-focus-key="task-refresh"]')?.focus();
      else if (focusedButtonKey === 'task-refresh') taskTitle.focus();
    }
    renderActivity();
  }
  function renderReview(task) {
    const box = node('section', 'detail-section');
    box.append(node('h3', '', 'Review required'));
    box.append(node('p', 'muted', 'Inspect the exact diff below. Accepting records a review decision; Git merge or publication stays separate.'));
    if (!state.diff) {
      if (state.diffLoading) {
        const loading = node('p', 'small-note', 'Loading task diff…');
        loading.setAttribute('role', 'status');
        box.append(loading);
      }
      if (state.diffError) {
        const error = node('p', 'attention-box diff-load-error', `Could not load the task diff. ${state.diffError}`);
        error.setAttribute('role', 'alert');
        box.append(error);
      }
      const loadButton = button(
        state.diffLoading ? 'Loading diff…' : state.diffError ? 'Retry loading diff' : 'Load task diff',
        'secondary',
        () => void loadDiff(),
      );
      loadButton.dataset.focusKey = 'task-diff';
      loadButton.disabled = state.diffLoading;
      if (state.diffLoading) loadButton.setAttribute('aria-busy', 'true');
      box.append(loadButton);
    }
    return box;
  }
  function renderDiff(task) {
    const box = node('section', 'detail-section');
    const toolbar = node('div', 'diff-toolbar');
    const title = node('div');
    title.append(node('h3', '', `Task diff · ${state.diff.fileCount} ${state.diff.fileCount === 1 ? 'file' : 'files'}`));
    title.append(node('p', 'small-note', `Review hash ${state.diff.diffHash.slice(0, 16)}${state.diff.redacted ? ' · known secret patterns redacted' : ''}`));
    toolbar.append(title);
    if (task.status === 'review') {
      const refreshDiff = button(
        state.diffLoading ? 'Refreshing…' : state.diffError ? 'Retry refresh' : 'Refresh diff',
        'secondary',
        () => void loadDiff(),
      );
      refreshDiff.dataset.focusKey = 'task-diff';
      refreshDiff.disabled = state.diffLoading;
      if (state.diffLoading) refreshDiff.setAttribute('aria-busy', 'true');
      toolbar.append(refreshDiff);
    }
    box.append(toolbar);
    if (state.diffError) {
      const error = node('p', 'attention-box diff-load-error', `Could not refresh the diff. Showing the last loaded version. ${state.diffError}`);
      error.setAttribute('role', 'alert');
      box.append(error);
    }
    if (state.diffLoading) {
      const loading = node('p', 'small-note', 'Refreshing task diff…');
      loading.setAttribute('role', 'status');
      box.append(loading);
    }
    const patch = node('pre', 'diff-block', state.diff.patch || 'No file changes were found.');
    patch.setAttribute('aria-label', 'Task diff');
    box.append(patch);
    if (task.status === 'review') {
      const review = node('form', 'review-actions');
      const note = node('textarea');
      note.placeholder = 'Optional review note; required when requesting changes…';
      note.setAttribute('aria-label', 'Review note');
      addCharacterCounter(note, 4000);
      const row = node('div', 'button-row');
      const accept = node('button', 'primary', 'Accept diff'); accept.type = 'button';
      const changes = node('button', 'secondary', 'Request changes'); changes.type = 'button';
      const reject = node('button', 'danger', 'Reject'); reject.type = 'button';
      for (const decision of [accept, changes, reject]) decision.disabled = state.diffLoading;
      accept.addEventListener('click', event => void reviewTask(task, 'accepted', note.value, event.currentTarget));
      changes.addEventListener('click', event => void reviewTask(task, 'changes_requested', note.value, event.currentTarget));
      reject.addEventListener('click', event => void reviewTask(task, 'rejected', note.value, event.currentTarget));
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
    if (state.eventsError) {
      const error = node(
        'li',
        'activity-item activity-error',
        '',
      );
      const message = node(
        'span',
        '',
        state.events.length
          ? `Could not refresh activity. Showing previously loaded events. ${state.eventsError}`
          : `Could not load activity. ${state.eventsError}`,
      );
      message.setAttribute('role', 'status');
      message.setAttribute('aria-live', 'polite');
      message.setAttribute('aria-atomic', 'true');
      error.append(message);
      const retry = button(state.eventsLoading ? 'Retrying…' : 'Retry', 'quiet', () => {
        void loadEvents(false).catch(() => {});
      });
      retry.dataset.focusKey = 'activity-retry';
      retry.disabled = state.eventsLoading;
      if (state.eventsLoading) retry.setAttribute('aria-busy', 'true');
      error.append(retry);
      list.append(error);
    }
    if (state.eventsLoading) {
      const loading = node('li', 'activity-item', state.events.length ? 'Refreshing activity…' : 'Loading activity…');
      loading.setAttribute('role', 'status');
      loading.tabIndex = -1;
      list.append(loading);
    }
    if (!state.events.length) {
      if (!state.eventsError && !state.eventsLoading)
        list.append(node('li', 'activity-item', 'No activity recorded yet.'));
      return;
    }
    for (const event of [...state.events].reverse()) {
      const item = node('li', 'activity-item');
      const occurredAt = new Date(Number(event.createdAt) * 1000);
      const time = node('time', '', formatTime(event.createdAt));
      if (Number.isFinite(occurredAt.getTime()))
        time.dateTime = occurredAt.toISOString();
      item.append(time);
      const copy = node('span');
      copy.append(node('strong', '', activityTitle(event)));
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
    if (state.creatingTask) return;
    if (!state.workspaces.length) {
      $('workspace-help').textContent = 'A server workspace must be configured before you can save a draft.';
      const retry = $('workspace-retry');
      (retry.hidden || retry.disabled ? $('workspace-help') : retry).focus();
      return;
    }
    const title = $('title').value.trim(), goal = $('goal').value.trim();
    clearTaskFieldErrors();
    if (!title) {
      reportTaskFieldError($('title'), 'Enter a task title.', 'required');
      return;
    }
    if (!goal) {
      reportTaskFieldError(
        $('goal'),
        'Describe the task before saving the draft.',
        'required',
      );
      return;
    }
    if (characterCount(title) > 160) {
      reportTaskFieldError(
        $('title'),
        'Task titles can contain at most 160 characters.',
        160,
      );
      return;
    }
    if (characterCount(goal) > 12000) {
      reportTaskFieldError(
        $('goal'),
        'Task instructions can contain at most 12,000 characters.',
        12000,
      );
      return;
    }
    state.creatingTask = true;
    const form = $('task-form');
    const submit = form.querySelector('[type="submit"]');
    const activeBeforeSave = document.activeElement;
    const controls = [...form.querySelectorAll('button, input, select, textarea')]
      .map(control => [control, control.disabled]);
    form.setAttribute('aria-busy', 'true');
    for (const [control] of controls) control.disabled = true;
    submit.textContent = 'Saving draft…';
    const payload = {
      workspaceId: $('workspace').value,
      title,
      goal,
      allowEdits: $('allow-edits').checked,
      allowCommands: $('allow-commands').checked,
      maxSteps: Number($('max-steps').value),
      timeoutSeconds: Number($('timeout').value),
    };
    let result;
    let saveError = '';
    try {
      result = await api('/api/tasks', { method: 'POST', body: payload, mutate: true });
    } catch (error) { saveError = errorMessage(error); }
    finally {
      state.creatingTask = false;
      submit.textContent = 'Save draft';
      form.removeAttribute('aria-busy');
      for (const [control, wasDisabled] of controls) {
        if (control.isConnected) control.disabled = wasDisabled;
      }
    }
    if (saveError) {
      $('task-error').textContent = saveError;
      if (form.getClientRects().length) {
        const target = activeBeforeSave?.isConnected && !activeBeforeSave.disabled
          ? activeBeforeSave
          : submit;
        if (target.getClientRects().length) target.focus({ preventScroll: true });
      }
      return;
    }
    $('task-dialog').close();
    resetTaskDraftForm();
    try {
      await loadTasks();
      await selectTask(result.taskId);
      $('detail-panel').querySelector('h2')?.focus();
      showToast('Draft saved. No task has started.');
    } catch (error) {
      showToast(`Draft saved, but the task list could not refresh: ${errorMessage(error)}`);
    }
  }
  async function startTask(task, control) {
    const permissions = [
      task.allowEdits ? 'workspace edits allowed' : 'edits disabled',
      task.allowCommands
        ? 'commands allowed in the isolated container'
        : 'commands disabled',
    ].join('; ');
    const verb = task.status === 'draft' ? 'Start' : 'Resume';
    const confirmation =
      `${verb} “${task.title}” in ${workspaceLabel(task.workspaceId)}?\n\n` +
      `Permissions: ${permissions}.\n` +
      `Budget: ${task.maxSteps} steps, ${task.timeoutSeconds} seconds.\n\n` +
      'This starts work on the remote server.';
    if (!await confirmAction(confirmation, {
      title: `${verb} remote task`,
      acceptLabel: verb,
      fallback: control,
    })) return;
    try {
      await withTaskAction(task.id, async () => {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/start`, {
          method: 'POST',
          body: {},
          mutate: true,
        });
        await refreshAfterTaskAction('Run approved. The remote worker is preparing the task sandbox.');
      }, control);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }
  async function answerTask(task, answer, control) {
    const textarea = control?.form?.querySelector('textarea');
    if (!answer.trim()) {
      reportTextareaError(textarea, 'Write a reply before sending it.', 'required');
      return;
    }
    if (characterCount(answer) > 8000) {
      reportTextareaError(textarea, 'Replies can contain at most 8,000 characters. Shorten the reply before sending.', 8000);
      return;
    }
    try {
      await withTaskAction(task.id, async () => {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/answer`, {
          method: 'POST',
          body: { answer },
          mutate: true,
        });
        clearSubmittedMessage(task.id, 'Reply to the agent', answer);
        await refreshAfterTaskAction('Answer saved. The task is ready; approve resume to continue.');
      }, control);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }
  async function steerTask(task, message, control) {
    const textarea = control?.form?.querySelector('textarea');
    if (!message.trim()) {
      reportTextareaError(textarea, 'Write a steering message before sending it.', 'required');
      return;
    }
    if (characterCount(message) > 4000) {
      reportTextareaError(textarea, 'Steering messages can contain at most 4,000 characters. Shorten the message before sending.', 4000);
      return;
    }
    try {
      await withTaskAction(task.id, async () => {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/steer`, {
          method: 'POST',
          body: { message },
          mutate: true,
        });
        clearSubmittedMessage(task.id, 'Steer the active run', message);
        await refreshAfterTaskAction('Steering queued for the next model step. The run is still active.');
      }, control);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }
  async function stopTask(task, control) {
    if (!await confirmAction(
      `Stop “${task.title}”? The saved workspace remains available for inspection.`,
      { title: 'Stop remote task', acceptLabel: 'Stop task', danger: true, fallback: control },
    )) return;
    try {
      await withTaskAction(task.id, async () => {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/stop`, {
          method: 'POST',
          body: {},
          mutate: true,
        });
        await refreshAfterTaskAction('Stop requested.');
      }, control);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }
  async function reviewTask(task, decision, note, control) {
    if (!state.diff) return;
    const diffHash = state.diff.diffHash;
    const labels = {
      accepted: 'Accept',
      changes_requested: 'Request changes',
      rejected: 'Reject',
    };
    const noteField = control?.form?.querySelector('textarea[aria-label="Review note"]');
    if (characterCount(note) > 4000) {
      reportTextareaError(noteField, 'Review notes can contain at most 4,000 characters. Shorten the note before saving.', 4000);
      return;
    }
    if (decision === 'changes_requested' && !note.trim()) {
      reportTextareaError(noteField, 'Add a short note describing the requested changes.', 'required');
      return;
    }
    if (!await confirmAction(
      `${labels[decision]} the current diff for “${task.title}”? This does not merge or publish it.`,
      { title: 'Confirm diff review', acceptLabel: labels[decision], fallback: control },
    )) return;
    try {
      await withTaskAction(task.id, async () => {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/review`, {
          method: 'POST',
          body: { decision, note, diffHash },
          mutate: true,
        });
        if (state.selectedId === task.id) state.diff = null;
        state.diffError = '';
        await refreshAfterTaskAction('Review decision recorded.');
      }, control);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }
  async function loadDiff() {
    const taskId = state.selectedId;
    if (!taskId || state.diffLoading) return;
    const request = ++diffLoadSequence;
    const selection = taskSelectionSequence;
    state.diffLoading = true;
    state.diffError = '';
    renderDetail();
    try {
      const response = await api(`/api/tasks/${encodeURIComponent(taskId)}/diff`);
      if (state.selectedId !== taskId || selection !== taskSelectionSequence || request !== diffLoadSequence) return;
      state.diff = response;
    } catch (error) {
      if (state.selectedId !== taskId || selection !== taskSelectionSequence || request !== diffLoadSequence) return;
      state.diffError = errorMessage(error);
    } finally {
      if (request === diffLoadSequence) {
        state.diffLoading = false;
        if (state.selectedId === taskId && selection === taskSelectionSequence) renderDetail();
      }
    }
  }
  async function refreshSelected({ announceStatus = false } = {}) {
    const taskId = state.selectedId;
    const previousStatus = state.task?.status;
    const detailHadFocus = $('detail-panel').contains(document.activeElement);
    let taskListAvailable = true;
    try {
      await loadTasks({ announceChanges: announceStatus });
    } catch (error) {
      if (!taskId) throw error;
      taskListAvailable = false;
      // Keep refreshing the selected task and activity even if the fleet list is unavailable.
    }
    if (state.selectedId !== taskId) return;
    if (taskListAvailable && taskId && !state.tasks.some(task => task.id === taskId)) {
      const replacement = state.filter === 'attention'
        ? state.tasks.find(needsAttention)
        : state.tasks[0];
      if (replacement) {
        await selectTask(replacement.id);
        if (detailHadFocus) {
          const card = [...$('task-list').querySelectorAll('.task-card')]
            .find(item => item.dataset.taskId === replacement.id);
          card?.focus();
        }
        if (!detailHadFocus)
          showToast(`The selected task was removed. Opened ${replacement.title}.`);
      } else {
        eventLoadSequence += 1;
        state.selectedId = '';
        state.task = null;
        state.taskError = '';
        state.taskLoading = false;
        state.events = [];
        state.eventCursor = 0;
        state.eventsError = '';
        state.eventsLoading = false;
        state.diff = null;
        renderTasks();
        const message = state.tasks.length
          ? node('p', 'muted', 'The selected task is no longer available. Change the task filter or choose another task.')
          : showEmptyTaskWelcome('The selected task is no longer available.');
        if (state.tasks.length) {
          message.tabIndex = -1;
          message.setAttribute('role', 'status');
          $('detail-panel').replaceChildren(message);
        }
        if (detailHadFocus) message.focus();
        else showToast('The selected task is no longer available.');
      }
      return;
    }
    if (taskId) {
      await Promise.all([loadTask(), loadEvents(false)]);
      if (state.selectedId !== taskId) return;
      if (announceStatus && previousStatus && state.task?.status !== previousStatus) {
        showToast(`Task status changed: ${statusLabel(state.task.status)}.`);
      }
      if (state.task?.status === 'review' && !state.diff && !state.diffLoading && !state.diffError) {
        await loadDiff();
      }
    }
  }
  async function pairDevice(event) {
    event.preventDefault();
    if (state.pairing) return;
    $('login-error').textContent = '';
    const input = $('pair-token');
    const submit = $('pair-form').querySelector('[type="submit"]');
    const token = input.value;
    state.pairing = true;
    input.disabled = true;
    submit.disabled = true;
    submit.textContent = 'Pairing…';
    let failure = null;
    try {
      await api('/api/session/pair', { method: 'POST', body: { token } });
      input.value = '';
      await startApp();
      if (state.poll) focusTaskOverview();
    } catch (error) {
      failure = error;
      $('login-error').textContent = errorMessage(error);
    } finally {
      state.pairing = false;
      input.disabled = false;
      submit.disabled = false;
      submit.textContent = 'Pair device';
    }
    if (failure) input.focus();
  }
  async function logout() {
    if (state.creatingTask) {
      showToast('Wait for the task draft to finish saving before signing out.');
      return;
    }
    const hasDraft = hasTaskDraftChanges() || hasTaskMessageDrafts();
    if (hasDraft && !await confirmAction(
      'Sign out and discard unsaved task or message drafts kept in this tab?',
      { title: 'Discard unsaved drafts', acceptLabel: 'Sign out', danger: true, fallback: $('logout') },
    )) return;
    if (hasDraft) {
      resetTaskDraftForm();
    }
    try { await api('/api/session/logout', { method: 'POST', body: {} }); } catch { /* local view is cleared even if the session expired */ }
    state.selectedId = ''; state.task = null; state.diff = null;
    showLogin('');
  }
  function focusTaskOverview() {
    const taskCards = [...$('task-list').querySelectorAll('.task-card')];
    const target = state.tasks.length
      ? taskCards.find((card) => card.dataset.taskId === state.selectedId) ||
        taskCards[0] ||
        $('filter-all')
      : $('new-task');
    target?.focus();
  }
  function hasTaskDraftChanges() {
    return Boolean(
      $('title').value !== '' ||
      $('goal').value !== '' ||
      $('allow-edits').checked ||
      $('allow-commands').checked ||
      $('max-steps').value !== $('max-steps').defaultValue ||
      $('timeout').value !== $('timeout').defaultValue ||
      $('workspace').selectedIndex > 0,
    );
  }
  function hasTaskMessageDrafts() {
    return state.messageDrafts.size > 0 ||
      [...$('detail-panel').querySelectorAll('textarea[aria-label]')]
        .some(input => input.value.length > 0);
  }
  function saveTaskMessageDraft(taskId, label, value) {
    const drafts = state.messageDrafts.get(taskId) || new Map();
    if (value.length) drafts.set(label, value);
    else drafts.delete(label);
    if (drafts.size) state.messageDrafts.set(taskId, drafts);
    else state.messageDrafts.delete(taskId);
  }
  function trackTaskMessageDraft(textarea, taskId, label) {
    textarea.addEventListener('input', () =>
      saveTaskMessageDraft(taskId, label, textarea.value),
    );
  }
  function captureTaskDraft() {
    return {
      workspaceId: $('workspace').value,
      title: $('title').value,
      goal: $('goal').value,
      allowEdits: $('allow-edits').checked,
      allowCommands: $('allow-commands').checked,
      maxSteps: $('max-steps').value,
      timeout: $('timeout').value,
    };
  }
  function restorePendingTaskDraft() {
    const draft = state.pendingTaskDraft;
    if (!draft) return;
    state.pendingTaskDraft = null;

    const workspaceAvailable = state.workspaces.some(workspace => workspace.id === draft.workspaceId);
    $('workspace').value = workspaceAvailable
      ? draft.workspaceId
      : state.workspaces[0]?.id || '';
    $('title').value = draft.title;
    $('goal').value = draft.goal;
    $('allow-edits').checked = draft.allowEdits;
    $('allow-commands').checked = draft.allowCommands;
    $('max-steps').value = draft.maxSteps;
    $('timeout').value = draft.timeout;
    updateTaskFieldCounts();

    if (!workspaceAvailable && state.workspaces.length) {
      $('workspace-help').textContent = 'The previous workspace is unavailable. Choose a workspace before saving this restored draft.';
    }
    $('task-dialog').showModal();
    const focusTarget = $('workspace').disabled ? $('workspace-retry') : $('title');
    focusTarget.focus({ preventScroll: true });
    $('task-recovery').textContent = 'Your unsaved task draft was restored. Review it before saving.';
    $('task-recovery').hidden = false;
  }
  async function closeTaskDialog() {
    if (state.creatingTask) return;
    const hasDraft = hasTaskDraftChanges();
    if (hasDraft && !await confirmAction(
      'Discard this unsaved task draft?',
      { title: 'Discard unsaved task draft', acceptLabel: 'Discard draft', danger: true, fallback: $('close-dialog') },
    )) return;
    if (hasDraft) {
      resetTaskDraftForm();
    }
    $('task-dialog').close();
  }
  function showStartupError(error) {
    const panel = node('div', 'welcome panel');
    panel.append(node('p', 'eyebrow', 'Could not load the task view'));
    panel.append(node('h2', '', 'Your device is still paired.'));
    const message = node('p', '', errorMessage(error));
    message.setAttribute('role', 'alert');
    panel.append(message);
    const retry = button('Retry loading', 'primary', async event => {
      const retryControl = event.currentTarget;
      retryControl.disabled = true;
      retryControl.textContent = 'Retrying…';
      await startApp();
      if (state.poll) focusTaskOverview();
    });
    panel.append(retry);
    $('detail-panel').replaceChildren(panel);
    retry.focus();
  }
  function showEmptyTaskWelcome(statusMessage = '') {
    const panel = node('div', 'welcome panel');
    panel.append(node('p', 'eyebrow', 'Always-on task queue'));
    panel.append(node('h2', '', 'Start with a task draft.'));
    panel.append(node('p', '', 'Describe the work and choose the permissions. Saving creates a draft; work only starts after you approve the run.'));
    let status = null;
    if (statusMessage) {
      status = node('p', 'muted', statusMessage);
      status.tabIndex = -1;
      status.setAttribute('role', 'status');
      panel.append(status);
    }
    panel.append(button('Create your first task', 'primary', () => $('new-task').click()));
    $('detail-panel').replaceChildren(panel);
    return status || panel;
  }
  async function startApp() {
    showApp();
    clearInterval(state.poll);
    state.poll = 0;
    $('task-count').textContent = 'Loading tasks…';
    $('empty-tasks').textContent = 'Loading tasks…';
    $('empty-tasks').classList.remove('hidden');
    $('task-list').setAttribute('aria-busy', 'true');
    try {
      await Promise.all([loadWorkspaces(), loadTasks()]);
    } catch (error) {
      if (!state.authenticated) return;
      showStartupError(error);
      return;
    } finally {
      $('task-list').setAttribute('aria-busy', 'false');
    }
    if (!state.authenticated) return;
    if (state.pendingMessageDrafts.size) {
      state.messageDrafts = new Map(
        [...state.pendingMessageDrafts].map(([taskId, drafts]) => [taskId, new Map(drafts)]),
      );
      state.pendingMessageDrafts.clear();
    }
    if (state.tasks.length) await selectTask(state.selectedId && state.tasks.some(task => task.id === state.selectedId) ? state.selectedId : state.tasks[0].id);
    else showEmptyTaskWelcome();
    if (!state.authenticated) return;
    restorePendingTaskDraft();
    state.poll = setInterval(async () => {
      if (!state.authenticated || document.hidden || state.loading) return;
      state.loading = true;
      try {
        await refreshSelected({ announceStatus: true });
        lastRefreshError = '';
      } catch (error) {
        const message = errorMessage(error);
        if (message !== lastRefreshError) showToast(`Task refresh failed: ${message}`);
        lastRefreshError = message;
      }
      finally { state.loading = false; }
    }, 5000);
  }
  async function bootstrap() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    $('action-confirm-cancel').addEventListener('click', () => settleActionConfirmation(false));
    $('action-confirm-accept').addEventListener('click', () => settleActionConfirmation(true));
    $('action-confirm').addEventListener('close', () => {
      if (actionConfirmResolve) settleActionConfirmation(false);
    });
    $('pair-form').addEventListener('submit', pairDevice);
    $('task-form').addEventListener('submit', createTask);
    updateTaskFieldCounts();
    for (const id of ['title', 'goal']) {
      $(id).addEventListener('input', (event) => {
        updateTaskFieldCounts();
        if (taskFieldError === event.currentTarget) {
          const field = event.currentTarget;
          const resolved = taskFieldErrorRule === 'required'
            ? Boolean(field.value.trim())
            : characterCount(field.value.trim()) <= taskFieldErrorRule;
          if (resolved) {
            $('task-error').textContent = '';
            taskFieldError = null;
            taskFieldErrorRule = null;
            taskFieldErrorMessage = '';
            updateTaskFieldCounts();
          }
        }
      });
    }
    $('task-dialog').addEventListener('cancel', event => {
      if (state.creatingTask) {
        event.preventDefault();
        return;
      }
      if (hasTaskDraftChanges()) {
        event.preventDefault();
        closeTaskDialog();
      }
    });
    $('workspace-retry').addEventListener('click', async event => {
      const retry = event.currentTarget;
      const restoreFocus = document.activeElement === retry;
      retry.disabled = true;
      retry.textContent = 'Checking…';
      $('workspace-help').textContent = 'Checking available workspaces…';
      try {
        await loadWorkspaces();
        if (
          restoreFocus &&
          state.workspaces.length &&
          $('task-dialog').open
        ) {
          $('workspace').focus({ preventScroll: true });
        }
      } catch (error) {
        showNoWorkspaces(`Could not check available workspaces. ${errorMessage(error)}`);
      }
    });
    $('new-task').addEventListener('click', () => {
      clearTaskFieldErrors();
      clearTaskRecoveryNotice();
      updateTaskFieldCounts();
      $('task-dialog').showModal();
      const workspace = $('workspace');
      const initialFocus = workspace.disabled
        ? (!$('workspace-retry').hidden ? $('workspace-retry') : $('title'))
        : workspace;
      initialFocus.focus({ preventScroll: true });
    });
    $('close-dialog').addEventListener('click', closeTaskDialog);
    $('cancel-task').addEventListener('click', closeTaskDialog);
    $('logout').addEventListener('click', logout);
    document.querySelectorAll('.filter').forEach(item => item.addEventListener('click', () => {
      state.filter = item.dataset.filter;
      document.querySelectorAll('.filter').forEach(filter => {
        const selected = filter === item;
        filter.classList.toggle('active', selected);
        filter.setAttribute('aria-pressed', String(selected));
      });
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
