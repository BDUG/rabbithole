'use strict';
(() => {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const teamPlanSaveButton = $('save-team-plan');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const header = document.querySelector('header');
  if (header && typeof ResizeObserver === 'function') {
    const headerObserver = new ResizeObserver(() => document.documentElement.style.setProperty('--multiplexer-header-height', `${Math.ceil(header.getBoundingClientRect().height)}px`));
    headerObserver.observe(header);
  } else if (header) {
    document.documentElement.style.setProperty('--multiplexer-header-height', `${Math.ceil(header.getBoundingClientRect().height)}px`);
  }
  let fleetScrollSaveTimer = null;
  let fleetDeferredTimer = null;
  let kanbanResultAnnouncementTimer = null;
  let lastKanbanResultAnnouncement = '';
  let advancedTaskCreationPending = false;
  let pendingTaskAction = '';
  let pendingQueueAction = '';
  let pendingQueueStop = false;
  let pendingTaskControl = null;
  let pendingTaskRunId = '';
  let pendingTaskRecoveryId = '';
  let pendingTaskReviewAction = null;
  let pendingTaskQueueId = '';
  let pendingTaskMove = null;
  let pendingTaskDeleteId = '';
  let pendingTaskDeleteFocus = null;
  let pendingTaskDeleteRequestId = '';
  let pendingTaskDeleteRequestFocus = null;
  let pendingTaskTemplateDeleteId = '';
  let pendingTaskTemplateDeleteRequestId = '';
  let pendingTaskTemplateDeleteFocus = null;
  let pendingTeamPlanReplaceRequestId = '';
  let pendingTeamPlanReplaceDraft = null;
  let pendingTeamSpecificationRequestId = '';
  let pendingTeamSpecification = null;
  let pendingFleetViewDeleteRequestId = '';
  let pendingFleetViewDeleteName = '';
  let pendingFleetViewDeleteFocus = null;
  let pendingTaskWorktreeAction = null;
  let pendingTaskMessageAction = null;
  let pendingTaskComment = null;
  let pendingTaskActionId = '';
  let pendingTaskActionFocusId = '';
  let pendingTaskActionButtonNodes = null;
  let pendingTaskActionControlStates = null;
  const savedWebviewState = vscode.getState?.();
  let deferredAttention = Object.fromEntries(Object.entries(savedWebviewState?.deferredAttention || {}).filter(([key, until]) => typeof key === 'string' && key.length <= 2048 && Number.isFinite(until) && until > Date.now() && until <= Date.now() + 24 * 60 * 60 * 1000).slice(-500));
  let selectedPermissionScope = ['global', 'workspace', 'task', 'newTask'].includes(savedWebviewState?.permissionScope) ? savedWebviewState.permissionScope : 'global';
  let taskView = savedWebviewState && typeof savedWebviewState === 'object' && ['flow','queue'].includes(savedWebviewState.taskView) ? savedWebviewState.taskView : 'kanban';
  let kanbanFilter = savedWebviewState && typeof savedWebviewState.kanbanFilter === 'string' ? savedWebviewState.kanbanFilter : 'all';
  let kanbanPriorityFilter = savedWebviewState && typeof savedWebviewState.kanbanPriorityFilter === 'string' ? savedWebviewState.kanbanPriorityFilter : 'all';
  let kanbanDueFilter = savedWebviewState && typeof savedWebviewState.kanbanDueFilter === 'string' ? savedWebviewState.kanbanDueFilter : 'all';
  let kanbanLabelFilter = savedWebviewState && typeof savedWebviewState.kanbanLabelFilter === 'string' ? savedWebviewState.kanbanLabelFilter : '';
  let kanbanAgentFilter = savedWebviewState && typeof savedWebviewState.kanbanAgentFilter === 'string' && savedWebviewState.kanbanAgentFilter.length <= 180 ? savedWebviewState.kanbanAgentFilter : '';
  let kanbanRoleFilter = typeof savedWebviewState?.kanbanRoleFilter === 'string' && savedWebviewState.kanbanRoleFilter.length <= 180 ? savedWebviewState.kanbanRoleFilter : '';
  let kanbanGroupBy = savedWebviewState?.kanbanGroupBy === 'agent' ? 'agent' : 'status';
  let kanbanSearch = savedWebviewState && typeof savedWebviewState.kanbanSearch === 'string' ? savedWebviewState.kanbanSearch.slice(0, 160) : '';
  let kanbanWorkspaceRoot = typeof savedWebviewState?.kanbanWorkspaceRoot === 'string' ? savedWebviewState.kanbanWorkspaceRoot : '';
  let kanbanTaskOrderByWorkspace = savedWebviewState?.kanbanTaskOrderByWorkspace && typeof savedWebviewState.kanbanTaskOrderByWorkspace === 'object' && !Array.isArray(savedWebviewState.kanbanTaskOrderByWorkspace) ? Object.fromEntries(Object.entries(savedWebviewState.kanbanTaskOrderByWorkspace).slice(-20).map(([root, lanes]) => [root, Object.fromEntries(Object.entries(lanes || {}).slice(0, 20).map(([lane, ids]) => [lane, Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id.length <= 180).slice(0, 100) : []]))])) : {};
  const KANBAN_LANES = ['backlog', 'ready', 'in-progress', 'review', 'done', 'attention', 'lost'];
  const KANBAN_COLUMN_WIDTH_MIN = 190;
  const KANBAN_COLUMN_WIDTH_MAX = 800;
  const isKanbanLaneKey = (key) => KANBAN_LANES.includes(key) || /^agent:.{1,180}$/u.test(key);
  let kanbanColumnWidthsByWorkspace = savedWebviewState?.kanbanColumnWidthsByWorkspace && typeof savedWebviewState.kanbanColumnWidthsByWorkspace === 'object' && !Array.isArray(savedWebviewState.kanbanColumnWidthsByWorkspace)
    ? Object.fromEntries(Object.entries(savedWebviewState.kanbanColumnWidthsByWorkspace)
      .filter(([root, lanes]) => typeof root === 'string' && root.length <= 2048 && lanes && typeof lanes === 'object' && !Array.isArray(lanes))
      .slice(-20)
      .map(([root, lanes]) => [root, Object.fromEntries(Object.entries(lanes)
        .filter(([key, width]) => isKanbanLaneKey(key) && Number.isInteger(width) && width >= KANBAN_COLUMN_WIDTH_MIN && width <= KANBAN_COLUMN_WIDTH_MAX)
        .slice(0, 200))]))
    : {};
  let kanbanCollapsedTasks = new Set(Array.isArray(savedWebviewState?.kanbanCollapsedTasks) ? savedWebviewState.kanbanCollapsedTasks.filter((id) => typeof id === 'string' && id.length <= 180).slice(0, 100) : []);
  let kanbanCollapsedLanes = Array.isArray(savedWebviewState?.kanbanCollapsedLanes) ? [...new Set(savedWebviewState.kanbanCollapsedLanes.filter((key) => typeof key === 'string' && (KANBAN_LANES.includes(key) || /^agent:.{1,180}$/u.test(key))))].slice(0, 200) : [];
  let kanbanDetailStates = new Map(Object.entries(savedWebviewState?.kanbanDetailStates || {}).filter(([key, open]) => typeof key === 'string' && key.length <= 8192 && key.indexOf('\u0000') !== key.lastIndexOf('\u0000') && typeof open === 'boolean').slice(-1000));
  let draggingKanbanTaskId = '';
  let kanbanSavedViews = Array.isArray(savedWebviewState?.kanbanSavedViews) ? savedWebviewState.kanbanSavedViews.filter((view) => view && typeof view === 'object' && typeof view.name === 'string' && view.name.trim().length <= 40 && view.name.trim() && typeof view.search === 'string' && ['all', 'attention', 'active', 'review', 'ready', 'draft', 'queued', 'done'].includes(view.filter) && ['all', 'urgent', 'high', 'normal', 'low'].includes(view.priority) && (view.due === undefined || ['all', 'overdue', 'today', 'next7', 'none'].includes(view.due)) && typeof view.label === 'string' && (view.agent === undefined || (typeof view.agent === 'string' && view.agent.length <= 180)) && (view.role === undefined || (typeof view.role === 'string' && view.role.length <= 180)) && (view.groupBy === undefined || ['status', 'agent'].includes(view.groupBy))).slice(0, 12).map((view) => ({ name: view.name.trim(), search: view.search.slice(0, 160), filter: view.filter, priority: view.priority, due: view.due || 'all', label: view.label.slice(0, 32), agent: view.agent || '', role: view.role || '', groupBy: view.groupBy || 'status' })) : [];
  const FLEET_VIEW_FILTERS = ['all', 'attention', 'review', 'running', 'ready', 'draft', 'queued', 'overdue', 'dueSoon', 'deferred'];
  const FLEET_MORE_FILTERS = ['draft', 'queued', 'overdue', 'dueSoon', 'deferred'];
  let fleetSavedViews = Array.isArray(savedWebviewState?.fleetSavedViews) ? savedWebviewState.fleetSavedViews
    .filter((view) => view && typeof view === 'object' && typeof view.name === 'string' && view.name.trim().length <= 40
      && view.name.trim() && typeof view.search === 'string' && view.search.length <= 160
      && FLEET_VIEW_FILTERS.includes(view.filter) && (view.agent === undefined || (typeof view.agent === 'string' && view.agent.length <= 180))
      && (view.agentName === undefined || (typeof view.agentName === 'string' && view.agentName.length <= 120))
      && (view.workspace === undefined || (typeof view.workspace === 'string' && view.workspace.length <= 120)))
    .slice(0, 12).map((view) => ({ name: view.name.trim(), filter: view.filter, agent: view.agent || '', agentName: view.agentName || '', workspace: view.workspace || '', search: view.search })) : [];
  let kanbanActiveView = typeof savedWebviewState?.kanbanActiveView === 'string' ? savedWebviewState.kanbanActiveView : '';
  let agentRosterOpen = savedWebviewState?.agentRosterOpen === true;
  let agentRosterMode = savedWebviewState?.agentRosterMode === 'roles' ? 'roles' : 'owners';
  let agentRosterStateFiltersOpen = savedWebviewState?.agentRosterStateFiltersOpen && typeof savedWebviewState.agentRosterStateFiltersOpen === 'object'
    ? Object.fromEntries(Object.entries(savedWebviewState.agentRosterStateFiltersOpen).filter(([id, open]) => typeof id === 'string' && id.length > 0 && id.length <= 180 && open === true).slice(-100)) : {};
  const state = { tasks: [], fleet: [], fleetCoverageStale: false, agents: [], skills: [], providers: [], evaluations: { suites: [], runs: [] }, multiAgentRoles: [], toolChoices: [], taskTemplates: [], taskTemplateError: '', taskFollowups: {}, taskRecoveryLimit: 3, recoveringTaskIds: [], taskRecoveryProgress: {}, teamPlan: null, teamPlanId: '', teamPlanAgents: [], teamPlanBusy: false, teamPlanDraftDirty: false, followupIndex: -1, followupAccepted: false, followupPreview: false, followupOriginalGoal: '', selectedId: '', selectedTaskIds: [], taskFilesTaskId: '', taskFiles: [], taskFilesPage: 0, taskSearchResult: null, taskSearchPage: 0, queueActive: false, activeTaskId: '', activeTaskIds: [], launchingTaskId: '', fleetFilter: savedWebviewState && FLEET_VIEW_FILTERS.includes(savedWebviewState.fleetFilter) ? savedWebviewState.fleetFilter : 'attention', fleetMoreFiltersOpen: savedWebviewState?.fleetMoreFiltersOpen === true || FLEET_MORE_FILTERS.includes(savedWebviewState?.fleetFilter), fleetAgentFilter: typeof savedWebviewState?.fleetAgentFilter === 'string' ? savedWebviewState.fleetAgentFilter : '', fleetSearch: typeof savedWebviewState?.fleetSearch === 'string' ? savedWebviewState.fleetSearch.slice(0, 160) : '', fleetActiveView: typeof savedWebviewState?.fleetActiveView === 'string' ? savedWebviewState.fleetActiveView : '', fleetReturnTask: savedWebviewState?.fleetReturnTask && typeof savedWebviewState.fleetReturnTask.id === 'string' && typeof savedWebviewState.fleetReturnTask.workspaceRoot === 'string' ? savedWebviewState.fleetReturnTask : null, fleetScrollTop: Number.isFinite(savedWebviewState?.fleetScrollTop) ? Math.max(0, Math.min(1000000, savedWebviewState.fleetScrollTop)) : 0, graphZoom: 1, graphMultiSelectMode: false, graphConfigPendingId: '', graphConfigPendingFields: [], editorDraftDirty: false, editorDraftTaskId: '', graphConfigDraftDirty: false, graphConfigDraftIds: [] };
  const kanbanDetailKey = (taskId, className) => `${state.workspaceRoot || kanbanWorkspaceRoot || ''}\u0000${taskId}\u0000${className}`;
  if (!fleetSavedViews.some((view) => view.name === state.fleetActiveView)) state.fleetActiveView = '';
  const TASK_FILE_PAGE_SIZE = 100;
  kanbanFilter = ['all', 'attention', 'active', 'review', 'ready', 'draft', 'queued', 'done'].includes(kanbanFilter) ? kanbanFilter : 'all';
  kanbanPriorityFilter = ['all', 'urgent', 'high', 'normal', 'low'].includes(kanbanPriorityFilter) ? kanbanPriorityFilter : 'all';
  kanbanDueFilter = ['all', 'overdue', 'today', 'next7', 'none'].includes(kanbanDueFilter) ? kanbanDueFilter : 'all';
  $('toggle-fullscreen').onclick = () => { multiplexerFullscreen = !multiplexerFullscreen; $('toggle-fullscreen').textContent = multiplexerFullscreen ? 'Exit full screen' : 'Full screen'; post('toggleFullscreen', { enabled: multiplexerFullscreen }); };
  $('kanban-filter').value = kanbanFilter;
  $('kanban-priority-filter').value = kanbanPriorityFilter;
  $('kanban-due-filter').value = kanbanDueFilter;
  $('kanban-search').value = kanbanSearch;
  $('fleet-search').value = state.fleetSearch;
  const restoredKanbanView = kanbanSavedViews.find((view) => view.name === kanbanActiveView);
  if (restoredKanbanView) $('kanban-view-name').value = restoredKanbanView.name;
  else if (kanbanActiveView) kanbanActiveView = '';
  let graphConfigRequestCounter = 0;
  let multiplexerFullscreen = false;
  let activeMultiplexerTab = 'board';
  let evaluationUI = null;
  let pendingEditorDiscard = null;
  let acceptedEditTaskResponse = null;
  const requestEditorDiscard = (onConfirm, { clearGraph = false, focusTarget = document.activeElement } = {}) => {
    const hasEditorDraft = !!state.editorDraftDirty, hasGraphDraft = !!state.graphConfigDraftDirty;
    if (!hasEditorDraft && !(clearGraph && hasGraphDraft)) { onConfirm(); return true; }
    if (pendingEditorDiscard) return false;
    const requestId = `task-editor-discard-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    pendingEditorDiscard = { requestId, onConfirm, clearGraph, hasEditorDraft, focusTarget };
    post('confirmTaskEditorClose', { requestId, scope: editingGlobalTemplate ? 'template' : 'task', includeEditorDraft: hasEditorDraft, includeGraphDraft: clearGraph && hasGraphDraft });
    return false;
  };
  const post = (command, extra = {}) => {
    const discardsEditorDraft = ['openFleetTask', 'selectWorkspace', 'removeWorkspaceProject', 'switchTaskWorktree', 'editTask'].includes(command)
      || (['deleteTask', 'archiveTask'].includes(command) && extra.id === state.editorDraftTaskId);
    if ((state.editorDraftDirty || state.graphConfigDraftDirty) && discardsEditorDraft) { requestEditorDiscard(() => { clearEditorDraft(); clearGraphDraft(); vscode.postMessage({ command, ...extra }); }, { clearGraph: true }); return; }
    vscode.postMessage({ command, ...extra });
  };
  const requestTaskDelete = (task, focusSnapshot = null) => {
    if (pendingTaskDeleteId || !task) return false;
    requestEditorDiscard(() => {
      pendingTaskDeleteId = task.id; pendingTaskDeleteFocus = focusSnapshot;
      pendingTaskDeleteRequestFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      pendingTaskDeleteRequestId = `task-delete-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      for (const control of document.querySelectorAll('[data-task-delete], .task-queue-actions .danger')) {
        const matchesTask = control.dataset.taskId === task.id || control.closest?.('[data-task-id]')?.dataset.taskId === task.id;
        control.disabled = true;
        if (matchesTask) {
          control.textContent = 'Confirming…'; control.title = `Confirm deletion of ${task.title}.`;
          control.setAttribute('aria-label', `Confirming deletion of ${task.title}`); control.setAttribute('aria-description', control.title); control.setAttribute('aria-busy', 'true');
        } else {
          control.title = `Wait for deletion of ${task.title} to finish.`; control.setAttribute('aria-description', control.title);
        }
      }
      vscode.postMessage({ command: 'confirmDeleteTask', id: task.id, requestId: pendingTaskDeleteRequestId });
    }, { clearGraph: true });
    return true;
  };
  const approvalScopes = document.createElement('fieldset'); approvalScopes.className = 'auto-approve-scopes';
  approvalScopes.append(Object.assign(document.createElement('legend'), { textContent: 'Apply settings to' }));
  const permissionScopeInput = (id, value, label, title) => { const wrapper = document.createElement('label'); wrapper.className = 'check'; const input = document.createElement('input'); input.id = id; input.type = 'radio'; input.name = 'permission-scope'; input.value = value; input.title = title; input.setAttribute('aria-label', label); wrapper.append(input, document.createTextNode(label)); approvalScopes.append(wrapper); return input; };
  const permissionScopeGlobal = permissionScopeInput('permission-scope-global', 'global', 'Global', 'Set defaults used by all workspaces unless overridden.');
  const permissionScopeWorkspace = permissionScopeInput('permission-scope-workspace', 'workspace', 'Workspace', 'Set defaults for the current workspace; unset fields inherit global defaults.');
  const permissionScopeTask = permissionScopeInput('permission-scope-task', 'task', 'Selected task', 'Set permissions for the currently selected built-in task.');
  const permissionScopeNewTask = permissionScopeInput('permission-scope-new-task', 'newTask', 'New task', 'Set defaults copied into new task drafts; unset fields inherit workspace defaults.');
  const permissionResetButton = (id, label, title) => { const button = document.createElement('button'); button.id = id; button.type = 'button'; button.textContent = label; button.title = title; return button; };
  $('auto-approve-runs')?.replaceWith(approvalScopes);
  const newTaskDefaults = document.createElement('fieldset'); newTaskDefaults.className = 'new-task-permission-defaults';
  const permissionSettingsLegend = Object.assign(document.createElement('legend'), { textContent: 'New task permission defaults' });
  newTaskDefaults.append(permissionSettingsLegend);
  const newTaskDefaultInput = (id, label, title) => { const wrapper = document.createElement('label'); wrapper.className = 'check'; const input = document.createElement('input'); input.id = id; input.type = 'checkbox'; input.title = title; input.setAttribute('aria-label', label); wrapper.append(input, document.createTextNode(label)); newTaskDefaults.append(wrapper); return input; };
  const newTaskEditsDefault = newTaskDefaultInput('new-task-default-edits', 'Allow edits', 'Allow new tasks to edit workspace files by default.');
  const newTaskToolsDefault = newTaskDefaultInput('new-task-default-tools', 'Commands and tools', 'Allow new tasks to use commands and local tools by default.');
  const newTaskAgentsDefault = newTaskDefaultInput('new-task-default-agents', 'Spawn agents', 'Allow new tasks to spawn parallel agents using configured roles by default.');
  const newTaskAutoApproveDefault = newTaskDefaultInput('new-task-default-auto-approve', 'Auto-approve', 'Skip the Start run confirmation for new built-in tasks by default.');
  const newTaskEditsReset = permissionResetButton('permission-edits-inherit', 'Inherit', 'Remove this scope override and inherit from its parent.');
  const newTaskToolsReset = permissionResetButton('permission-tools-inherit', 'Inherit', 'Remove this scope override and inherit from its parent.');
  const newTaskAgentsReset = permissionResetButton('permission-agents-inherit', 'Inherit', 'Remove this scope override and inherit from its parent.');
  const newTaskAutoApproveReset = permissionResetButton('permission-auto-approve-inherit', 'Inherit', 'Remove this scope override and inherit from its parent.');
  newTaskEditsDefault.closest('label').after(newTaskEditsReset);
  newTaskToolsDefault.closest('label').after(newTaskToolsReset);
  newTaskAgentsDefault.closest('label').after(newTaskAgentsReset);
  newTaskAutoApproveDefault.closest('label').after(newTaskAutoApproveReset);
  const permissionSettingsDescription = Object.assign(document.createElement('small'), { className: 'permission-settings-description' });
  newTaskDefaults.append(permissionSettingsDescription);
  const headerDefaultsToggle = document.createElement('button'); headerDefaultsToggle.type = 'button'; headerDefaultsToggle.className = 'header-defaults-toggle'; headerDefaultsToggle.textContent = 'Permission settings'; headerDefaultsToggle.title = 'Show or hide permission scopes and settings.'; headerDefaultsToggle.setAttribute('aria-controls', 'auto-approve-scopes new-task-permission-defaults'); headerDefaultsToggle.setAttribute('aria-expanded', 'false'); headerDefaultsToggle.hidden = true;
  approvalScopes.classList.add('auto-approve-scopes'); approvalScopes.id = 'auto-approve-scopes'; newTaskDefaults.id = 'new-task-permission-defaults';
  approvalScopes.after(newTaskDefaults); newTaskDefaults.after(headerDefaultsToggle);
  const narrowHeaderDefaults = window.matchMedia('(max-width: 520px)');
  let headerDefaultsExpanded = false;
  function syncHeaderDefaults(view = activeMultiplexerTab, reset = false) {
    const compact = view === 'quick-task' || narrowHeaderDefaults.matches;
    if (compact) {
      if (reset) headerDefaultsExpanded = false;
      approvalScopes.hidden = newTaskDefaults.hidden = !headerDefaultsExpanded;
      headerDefaultsToggle.hidden = false;
      headerDefaultsToggle.textContent = headerDefaultsExpanded ? 'Hide permission settings' : 'Permission settings';
      headerDefaultsToggle.setAttribute('aria-expanded', String(headerDefaultsExpanded));
    } else {
      headerDefaultsExpanded = false;
      approvalScopes.hidden = newTaskDefaults.hidden = false;
      headerDefaultsToggle.hidden = true;
      headerDefaultsToggle.setAttribute('aria-expanded', 'false');
    }
  }
  headerDefaultsToggle.onclick = () => {
    headerDefaultsExpanded = approvalScopes.hidden || newTaskDefaults.hidden;
    syncHeaderDefaults(activeMultiplexerTab);
  };
  const onHeaderDefaultsViewportChange = () => syncHeaderDefaults(activeMultiplexerTab, true);
  if (typeof narrowHeaderDefaults.addEventListener === 'function') narrowHeaderDefaults.addEventListener('change', onHeaderDefaultsViewportChange);
  else narrowHeaderDefaults.addListener(onHeaderDefaultsViewportChange);
  syncHeaderDefaults();
  const tabBar = document.createElement('nav'); tabBar.className = 'multiplexer-tabs'; tabBar.setAttribute('role', 'tablist'); tabBar.setAttribute('aria-label', 'Agent Multiplexer views');
  const tabDefinitions = [
    { id: 'tab-board', label: 'Board', accessibleLabel: 'Project task board', panel: 'board' },
    { id: 'tab-fleet', label: 'Fleet', accessibleLabel: 'Cross-project task fleet', panel: 'fleet' },
    { id: 'tab-attention', label: 'Attention', accessibleLabel: 'Attention needed', panel: 'attention' },
    { id: 'tab-evals', label: 'Evals', accessibleLabel: 'Agent evaluation suites and run reports', panel: 'evals' },
    { id: 'tab-info', label: 'Info', accessibleLabel: 'Workspace overview', panel: 'info' },
    { id: 'workspace-projects', label: 'Projects', accessibleLabel: 'Workspace projects', panel: 'projects' },
    { id: 'global-task-config', label: 'Config', accessibleLabel: 'Global task configuration', panel: 'global-config' },
    { id: 'guided-setup', label: 'Quick task', accessibleLabel: 'Create a quick task', panel: 'quick-task' },
    { id: 'open-team-planner', label: 'Plan a team', accessibleLabel: 'Plan a multi-agent team', panel: 'team-planner' },
    { id: 'review-diffs', label: 'Review', accessibleLabel: 'Review task changes', panel: 'review' },
  ];
  const tabButtons = new Map();
  const mainPanel = document.querySelector('main');
  const taskConfigDialog = document.createElement('dialog'); taskConfigDialog.id = 'task-config-dialog'; taskConfigDialog.className = 'task-config-dialog';
  const taskDialogHeader = document.createElement('div'); taskDialogHeader.className = 'task-dialog-header';
  const taskDialogTitle = document.createElement('h2'); taskDialogTitle.id = 'task-config-title'; taskDialogTitle.textContent = 'Task configuration';
  taskConfigDialog.setAttribute('aria-labelledby', taskDialogTitle.id);
  const taskDialogStatus = document.createElement('p'); taskDialogStatus.id = 'task-dialog-status'; taskDialogStatus.className = 'task-dialog-status'; taskDialogStatus.setAttribute('role', 'status'); taskDialogStatus.setAttribute('aria-live', 'polite'); taskDialogStatus.hidden = true;
  const taskDialogDirty = document.createElement('span'); taskDialogDirty.className = 'task-dialog-dirty'; taskDialogDirty.textContent = 'Unsaved changes'; taskDialogDirty.setAttribute('role', 'status'); taskDialogDirty.setAttribute('aria-live', 'polite'); taskDialogDirty.hidden = true;
  const closeTaskDialog = document.createElement('button'); closeTaskDialog.type = 'button'; closeTaskDialog.textContent = 'Close'; closeTaskDialog.setAttribute('aria-label', 'Close task configuration');
  let taskDialogReturnFocus = null, taskDialogCloseRequestId = '';
  const requestCloseTaskDialog = () => {
    if (pendingTaskAction) { statusText(`Wait for ${taskActionPendingLabel(pendingTaskAction)} to finish before closing.`); return false; }
    if (taskDialogCloseRequestId) return false;
    if (state.editorDraftDirty) {
      taskDialogCloseRequestId = `task-editor-close-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      closeTaskDialog.disabled = true;
      post('confirmTaskEditorClose', { requestId: taskDialogCloseRequestId, scope: editingGlobalTemplate ? 'template' : 'task' });
      return false;
    }
    taskConfigDialog.close(); return true;
  };
  closeTaskDialog.onclick = requestCloseTaskDialog; taskDialogHeader.append(taskDialogTitle, taskDialogDirty, closeTaskDialog); taskConfigDialog.append(taskDialogHeader, taskDialogStatus);
  taskConfigDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    requestCloseTaskDialog();
  });
  const taskEditor = document.querySelector('.editor');
  $('editor-title')?.remove();
  taskEditor?.setAttribute('aria-label', 'Task settings');
  let editingGlobalTemplate = null;
  const templateEditBanner = document.createElement('section'); templateEditBanner.className = 'global-template-editor-banner'; templateEditBanner.hidden = true;
  templateEditBanner.append(Object.assign(document.createElement('h3'), { textContent: 'Edit global task template' }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Edit the same detailed task settings used for project tasks. Saving updates this reusable template only; it does not change existing tasks or start work.' }));
  const templateEditNameLabel = document.createElement('label'); templateEditNameLabel.textContent = 'Template name'; const templateEditName = document.createElement('input'); templateEditName.id = 'template-edit-name'; templateEditName.maxLength = 80; templateEditName.required = true; templateEditName.setAttribute('aria-describedby', 'template-edit-name-error'); const templateEditNameError = document.createElement('small'); templateEditNameError.id = 'template-edit-name-error'; templateEditNameError.className = 'template-field-error'; templateEditNameError.hidden = true; templateEditNameLabel.append(templateEditName, templateEditNameError); templateEditBanner.append(templateEditNameLabel);
  if (taskEditor) { taskEditor.insertBefore(templateEditBanner, taskEditor.firstChild); taskConfigDialog.append(taskEditor); } document.body.append(taskConfigDialog);
  taskConfigDialog.addEventListener('close', () => { if (editingGlobalTemplate) { clearEditorDraft(); editingGlobalTemplate = null; templateEditBanner.hidden = true; taskConfigDialog.removeAttribute('data-editing-template'); taskDialogTitle.textContent = 'Task configuration'; $('save-task').textContent = 'Save task'; statusText('Global template edits were not saved.'); return; } if (state.editorDraftDirty) statusText('Task edits are unsaved. Reopen this task configuration to save them; switching tasks will discard these edits.'); });
  taskConfigDialog.addEventListener('close', () => {
    const previous = taskDialogReturnFocus;
    taskDialogReturnFocus = null;
    requestAnimationFrame(() => {
      const card = [...document.querySelectorAll('.kanban-task,.task-card')].find((item) => item.dataset.taskId === state.selectedId);
      const fallback = card?.querySelector('.kanban-task-config,.task-title');
      const target = previous?.isConnected && !previous.matches(':disabled') && previous.getClientRects().length ? previous : fallback?.isConnected && !fallback.matches(':disabled') && fallback.getClientRects().length ? fallback : $('kanban-view-button');
      target?.focus({ preventScroll: true });
    });
  });
  const graphConfigDialog = $('graph-config-dialog');
  const graphConfigPanel = graphConfigDialog?.querySelector('.graph-config');
  const graphConfigHeader = graphConfigDialog?.querySelector('.graph-config-dialog-header');
  const graphConfigClose = $('close-graph-config');
  if (graphConfigDialog && graphConfigPanel && graphConfigHeader) {
    let graphConfigReturnFocus = null;
    const graphConfigDirty = document.createElement('span'); graphConfigDirty.className = 'task-dialog-dirty'; graphConfigDirty.textContent = 'Unapplied changes'; graphConfigDirty.setAttribute('role', 'status'); graphConfigDirty.setAttribute('aria-live', 'polite'); graphConfigDirty.hidden = true; graphConfigHeader.insertBefore(graphConfigDirty, graphConfigClose);
    document.body.append(graphConfigDialog);
    const requestCloseGraphConfig = () => {
      if (state.graphConfigPendingId) { statusText('Wait for the selected task settings to finish saving before closing.'); return false; }
      return requestEditorDiscard(() => graphConfigDialog.close(), { clearGraph: true });
    };
    graphConfigClose.onclick = requestCloseGraphConfig;
    graphConfigDialog.addEventListener('cancel', (event) => { event.preventDefault(); requestCloseGraphConfig(); });
    graphConfigDialog.addEventListener('click', (event) => { if (event.target === graphConfigDialog) requestCloseGraphConfig(); });
    graphConfigDialog.addEventListener('close', () => {
      const previous = graphConfigReturnFocus; graphConfigReturnFocus = null;
      requestAnimationFrame(() => {
        const opener = $('graph-config-open');
        const target = previous?.isConnected && !previous.matches(':disabled') && previous.getClientRects().length
          ? previous : opener?.isConnected && !opener.disabled && opener.getClientRects().length ? opener : $('task-graph');
        target?.focus({ preventScroll: true });
      });
    });
    const toolbar = document.querySelector('.graph-toolbar');
    if (toolbar) {
      const zoomLevel = document.createElement('span'); zoomLevel.id = 'graph-zoom-level'; zoomLevel.className = 'graph-zoom-level'; zoomLevel.setAttribute('role', 'status'); zoomLevel.setAttribute('aria-live', 'polite'); zoomLevel.setAttribute('aria-atomic', 'true');
      $('graph-zoom-in').after(zoomLevel);
      syncGraphZoomControls(false);
      const multiSelect = document.createElement('button'); multiSelect.type = 'button'; multiSelect.id = 'graph-multi-select';
      multiSelect.setAttribute('aria-pressed', String(!!state.graphMultiSelectMode));
      multiSelect.textContent = state.graphMultiSelectMode ? 'Done selecting' : 'Select multiple';
      multiSelect.title = 'Turn on selection mode, then activate task cards to add or remove them from the selection.';
      multiSelect.onclick = () => { state.graphMultiSelectMode = !state.graphMultiSelectMode; multiSelect.setAttribute('aria-pressed', String(state.graphMultiSelectMode)); multiSelect.textContent = state.graphMultiSelectMode ? 'Done selecting' : 'Select multiple'; multiSelect.title = state.graphMultiSelectMode ? 'Activate task cards to add or remove them from the selection. Finish selecting to edit or arrange tasks.' : 'Turn on selection mode, then activate task cards to add or remove them from the selection.'; };
      const openGraphConfig = document.createElement('button'); openGraphConfig.type = 'button'; openGraphConfig.id = 'graph-config-open'; openGraphConfig.textContent = 'Configure selected'; openGraphConfig.disabled = true;
      openGraphConfig.onclick = () => { if (!openGraphConfig.disabled && !graphConfigDialog.open) { graphConfigReturnFocus = openGraphConfig; graphConfigDialog.showModal(); $('graph-title').focus({ preventScroll: true }); } };
      toolbar.insertBefore(openGraphConfig, $('graph-queue-selected'));
      toolbar.insertBefore(multiSelect, openGraphConfig);
      const arrange = document.createElement('details'); arrange.id = 'graph-arrange'; arrange.className = 'graph-arrange';
      const arrangeSummary = document.createElement('summary'); arrangeSummary.textContent = 'Arrange';
      const arrangeActions = document.createElement('div'); arrangeActions.className = 'graph-arrange-actions';
      arrange.append(arrangeSummary, arrangeActions);
      for (const id of ['graph-align-left', 'graph-align-top', 'graph-distribute', 'graph-duplicate', 'graph-fanout']) arrangeActions.append($(id));
      toolbar.insertBefore(arrange, $('graph-auto-layout'));
      const graphHelpText = document.querySelector('.graph-help');
      if (graphHelpText) graphHelpText.textContent = 'Drag nodes to arrange them and the background to pan; Shift-drag to box-select. Select tasks with Select multiple, Shift-click, or Shift+Enter on a focused node, then drag selected nodes together. Connect an output to a prerequisite input by dragging or pressing Enter on each port; select an edge and press Delete to remove it. Select task nodes to apply settings in one validated save. Shared codeiX skills load automatically for built-in tasks.';
    }
  }
  const taskQueueView = document.createElement('section'); taskQueueView.id = 'task-queue-view'; taskQueueView.className = 'task-queue-view'; taskQueueView.hidden = true; taskQueueView.setAttribute('aria-label', 'All non-archived project tasks'); taskQueueView.tabIndex = 0; document.querySelector('.board').append(taskQueueView);
  function renderTaskQueue() {
    if (!taskQueueView) return;
    const scrollTop = taskQueueView.scrollTop;
    const focused = taskQueueView.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = focused?.closest?.('.task-queue-row');
    const focusSnapshot = focused ? { taskId: focusedRow?.dataset.taskId || '', index: focusedRow ? [...taskQueueView.querySelectorAll('.task-queue-row')].indexOf(focusedRow) : -1, isRow: focused === focusedRow, tagName: focused.tagName, className: focused.className || '', ariaLabel: focused.getAttribute('aria-label') || '', text: (focused.textContent || '').trim() } : null;
    const detailStates = new Map([...taskQueueView.querySelectorAll('.task-queue-row details')].map((details) => [`${details.closest('.task-queue-row')?.dataset.taskId || ''}\u0000${details.className}`, details.open]));
    taskQueueView.replaceChildren();
    const tasks = (state.tasks || []).filter((task) => !task.archived);
    const taskList = document.createElement('div'); taskList.className = 'task-queue-list'; taskList.setAttribute('role', 'list'); taskList.setAttribute('aria-label', 'Project tasks');
    if (tasks.length) {
      const help = document.createElement('p'); help.className = 'task-queue-help';
      help.textContent = `All non-archived tasks are listed here. Queue execution resolves prerequisites first, so the next task to run may differ from the row order. Adding a draft to the queue does not start it; use Queue all pending and run when ready. ${mixedQueueApprovalGuidance()}`;
      taskQueueView.append(help);
    }
    if (!tasks.length) {
      const empty = document.createElement('div'); empty.className = 'task-queue-empty';
      const message = document.createElement('p'); message.setAttribute('role', 'status');
      message.textContent = !state.hasWorkspace
        ? 'Add a project folder before creating tasks. Each project has its own local task board and history.'
        : state.tasks.some((task) => task.archived)
          ? 'All existing tasks are archived and hidden from this queue. Create a new task draft to begin.'
          : `No non-archived tasks on this board. Create a task draft to begin. Queue it and start the queue to run it. ${mixedQueueApprovalGuidance()}`;
      const create = document.createElement('button'); create.type = 'button'; create.className = 'primary'; create.textContent = state.hasWorkspace ? 'Create quick task' : 'Open project folders'; create.onclick = () => $('guided-setup').click();
      if (state.hasWorkspace) create.setAttribute('aria-label', 'Create a quick task from the empty task queue');
      empty.append(message, create); taskQueueView.append(empty);
    }
    for (const [index, task] of tasks.entries()) {
      const scheduledFor = task.status === 'scheduled' && Number.isFinite(task.scheduledAt)
        ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(task.scheduledAt)
        : '';
      const taskDetail = `${taskStatusLabel(task)}${scheduledFor ? ` · ${scheduledFor}` : ''} · ${taskAgentName(task)}`;
      const runBlockedReason = task.status === 'queued' ? taskRunBlockedReason(task) : '';
      const dueState = task.dueDate ? dueDateState(task.dueDate, task.status) : '';
      const dueLabel = task.dueDate ? taskDueDateLabel(task) : '';
      const row = document.createElement('article'); row.className = 'task-queue-row'; row.dataset.status = task.status; row.dataset.taskId = task.id; row.tabIndex = -1; row.setAttribute('role', 'listitem'); row.setAttribute('aria-label', `${task.title} · ${taskDetail}${dueLabel ? ` · ${dueLabel}` : ''}`);
      const number = document.createElement('span'); number.className = 'task-queue-number'; number.textContent = String(index + 1).padStart(2, '0');
      const content = document.createElement('div'); content.className = 'task-queue-content';
      const title = document.createElement('strong'); title.textContent = task.title;
      const detail = document.createElement('small'); detail.className = 'task-queue-detail';
      const status = document.createElement('span'); status.className = 'task-queue-status'; status.dataset.status = task.status; status.textContent = taskStatusLabel(task);
      detail.append(status);
      if (scheduledFor) detail.append(document.createTextNode(` · ${scheduledFor}`));
      detail.append(document.createTextNode(` · ${taskAgentName(task)}`));
      const goalText = task.goal || 'No task goal written yet.';
      const goal = document.createElement('p'); goal.textContent = goalText.length > 220 ? `${goalText.slice(0, 220).trimEnd()}…` : goalText;
      content.append(title, detail, goal);
      if (runBlockedReason) {
        const blocked = document.createElement('small'); blocked.className = 'task-queue-blocked'; blocked.id = `task-queue-blocked-${index}`; blocked.textContent = runBlockedReason;
        content.insertBefore(blocked, goal);
      }
      if (dueLabel) {
        const due = document.createElement('small'); due.className = 'task-queue-due'; due.dataset.state = dueState; due.textContent = dueLabel;
        content.insertBefore(due, goal);
      }
      if (goalText.length > 220) {
        const fullGoal = document.createElement('details'); fullGoal.className = 'task-queue-goal';
        const summary = document.createElement('summary'); summary.textContent = 'Show full outcome';
        const fullText = document.createElement('p'); fullText.textContent = goalText;
        const detailKey = `${task.id}\u0000${fullGoal.className}`;
        fullGoal.open = detailStates.has(detailKey) ? detailStates.get(detailKey) : false;
        fullGoal.append(summary, fullText); content.append(fullGoal);
      }
      const taskContext = task.status === 'paused' && task.pendingQuestion
        ? { label: 'Agent question', text: task.pendingQuestion, open: true }
        : task.status === 'review' && task.resultSummary
          ? { label: 'Review summary', text: task.resultSummary }
          : ['failed', 'cancelled', 'interrupted', 'paused'].includes(task.status) && task.lastMessage
            ? { label: 'Latest update', text: task.lastMessage }
            : null;
      if (taskContext) {
        const context = document.createElement('details'); context.className = 'task-queue-context';
        const summary = document.createElement('summary'); summary.textContent = taskContext.label;
        const text = document.createElement('p'); text.textContent = taskContext.text;
        const detailKey = `${task.id}\u0000${context.className}`;
        context.open = detailStates.has(detailKey) ? detailStates.get(detailKey) : !!taskContext.open;
        context.append(summary, text); content.append(context);
      }
      const actions = document.createElement('div'); actions.className = 'task-queue-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'task-icon-button'; edit.textContent = '✎'; edit.setAttribute('aria-label', `Edit ${task.title}`);
      edit.disabled = taskNavigationBusy(task); edit.title = edit.disabled ? activeWorkWaitLabel() : `Edit ${task.title}`; edit.setAttribute('aria-description', edit.title);
      edit.onclick = () => { if (taskNavigationBusy(task)) { statusText(activeWorkWaitLabel(), true); return; } post('editTask', { id: task.id }); }; actions.append(edit);
      const taskActionsBusy = taskControlsBusy();
      if (task.status === 'review') {
        const reviewActionDescription = (command, description) => pendingTaskReviewAction
          ? pendingTaskReviewAction.id === task.id && pendingTaskReviewAction.command === command
            ? 'This review action is in progress.'
            : 'Wait for the current review action to finish.'
          : taskActionsBusy ? activeWorkActionWaitLabel(description) : description;
        const requestChanges = task.executor === 'builtin' && task.sessionId
          ? button('Request changes', 'requestTaskChanges', task.id, taskActionsBusy)
          : null;
        if (requestChanges) {
          const description = `Enter review feedback; the saved session continues after that decision. ${taskQueueApprovalGuidance(task)}`;
          requestChanges.setAttribute('aria-label', `Request changes to ${task.title}`);
          requestChanges.title = reviewActionDescription('requestTaskChanges', description);
          requestChanges.setAttribute('aria-description', requestChanges.title);
          actions.append(requestChanges);
        }
        const approve = button('Approve result', 'approveTaskResult', task.id, taskActionsBusy);
        const description = resultApprovalDescription(task);
        approve.setAttribute('aria-label', `Approve result for ${task.title}`);
        approve.title = reviewActionDescription('approveTaskResult', description);
        approve.setAttribute('aria-description', approve.title);
        actions.append(approve);
      } else if (task.status === 'paused' && task.pendingQuestion && task.executor === 'builtin' && task.sessionId) {
        const answer = button('Answer', 'answerTask', task.id, taskActionsBusy);
        answer.setAttribute('aria-label', `Answer question for ${task.title}`);
        answer.title = taskActionsBusy ? activeWorkWaitLabel() : 'Answer the agent question. Continuing the task still follows the normal run-approval setting.';
        answer.setAttribute('aria-description', answer.title);
        actions.append(answer);
      } else if (['paused', 'failed', 'interrupted'].includes(task.status) && task.executor === 'builtin' && task.sessionId) {
        const resumeLabel = task.status === 'paused' ? 'Resume' : 'Resume saved session';
        const resume = taskRunButton(resumeLabel, task);
        resume.setAttribute('aria-label', `${resumeLabel} for ${task.title}`);
        actions.append(resume);
      } else if (['failed', 'interrupted', 'cancelled'].includes(task.status)) {
        const retry = button('Queue fresh retry', 'queueTask', task.id, taskActionsBusy);
        retry.setAttribute('aria-label', `Queue a fresh retry for ${task.title}`);
        if (retry.disabled && !retry.title) {
          retry.title = activeWorkWaitLabel(); retry.setAttribute('aria-description', retry.title);
        } else if (!retry.disabled) {
          retry.title = `Queue a fresh run after ${task.status === 'cancelled' ? 'reviewing the cancellation' : 'reviewing the task'}. It starts only when you run the queue. ${taskQueueApprovalGuidance(task)}`;
          retry.setAttribute('aria-description', retry.title);
        }
        actions.append(retry);
      } else if (task.status === 'draft') {
        const queue = button('Queue', 'queueTask', task.id, taskActionsBusy);
        queue.setAttribute('aria-label', `Queue ${task.title}`);
        if (queue.disabled && !queue.title) {
          queue.title = activeWorkWaitLabel(); queue.setAttribute('aria-description', queue.title);
        } else if (!queue.disabled) {
          queue.title = `Add this draft to the queue. It will not start until you run the queue. ${taskQueueApprovalGuidance(task)}`;
          queue.setAttribute('aria-description', queue.title);
        }
        actions.append(queue);
      } else if (task.status === 'queued') {
        const run = taskRunButton('Run', task);
        run.setAttribute('aria-label', `Run ${task.title}`);
        if (runBlockedReason) run.setAttribute('aria-describedby', `task-queue-blocked-${index}`);
        actions.append(run);
      } else if (task.status === 'scheduled') {
        const unschedule = button('Unschedule', 'unscheduleTask', task.id, taskActionsBusy);
        unschedule.setAttribute('aria-label', `Unschedule ${task.title}`);
        if (unschedule.disabled && !unschedule.title) {
          unschedule.title = activeWorkWaitLabel(); unschedule.setAttribute('aria-description', unschedule.title);
        } else if (!unschedule.disabled) {
          unschedule.title = `Return this task to the queue. It will not start until you run the queue. ${taskQueueApprovalGuidance(task)}`;
          unschedule.setAttribute('aria-description', unschedule.title);
        }
        actions.append(unschedule);
      }
      if (task.worktree?.status === 'ready') {
        const reviewDiff = button('Review diff', 'showTaskDiff', task.id, taskActionsBusy);
        reviewDiff.setAttribute('aria-label', `Review diff for ${task.title}`);
        reviewDiff.title = taskActionsBusy ? activeWorkWaitLabel() : 'Inspect the task changes before deciding whether to merge the branch.';
        reviewDiff.setAttribute('aria-description', reviewDiff.title);
        actions.append(reviewDiff);
        if (task.status === 'completed') {
          const pullRequest = task.worktree.pullRequest;
          if (pullRequest) actions.append(button(`${pullRequest.isDraft ? 'Open draft PR' : 'Open PR'} #${pullRequest.number}`, 'openFactoryPullRequest', task.id, taskActionsBusy));
          else {
            const attempt = task.attemptHistory?.find((item) => item.id === task.runAttemptId);
            const approved = task.reviewRequired && attempt?.reviewDecision === 'approved';
            const publish = button('Create draft PR', 'publishFactoryDraft', task.id, taskActionsBusy || !approved);
            publish.title = !approved ? 'Enable result review and approve this task before factory PR publication.' : 'Run repository policy checks, review the exact candidate diff, then explicitly confirm draft PR publication.';
            publish.setAttribute('aria-description', publish.title);
            actions.append(publish);
          }
          const merge = button('Merge branch', 'mergeWorktree', task.id, taskActionsBusy);
          const mergeDescription = 'Merge the completed task branch after the host confirms both workspaces are clean and the base branch has not changed.';
          merge.setAttribute('aria-label', `Merge branch for ${task.title}`);
          merge.title = pendingTaskWorktreeAction
            ? pendingTaskWorktreeAction.id === task.id && pendingTaskWorktreeAction.command === 'mergeWorktree'
              ? 'This merge is in progress.'
              : 'Wait for the current worktree operation to finish.'
            : taskActionsBusy ? activeWorkActionWaitLabel(mergeDescription) : mergeDescription;
          merge.setAttribute('aria-description', merge.title);
          actions.append(merge);
        }
      }
      if (task.worktree?.pullRequest && task.worktree.status !== 'ready') actions.append(button(`${task.worktree.pullRequest.isDraft ? 'Open draft PR' : 'Open PR'} #${task.worktree.pullRequest.number}`, 'openFactoryPullRequest', task.id, taskActionsBusy));
      const hasDependents = state.tasks.some((item) => item.dependsOn?.includes(task.id));
      const deletePending = !!pendingTaskDeleteId;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'task-icon-button danger'; remove.textContent = pendingTaskDeleteId === task.id ? '…' : '×'; remove.title = `Delete ${task.title}`; remove.setAttribute('aria-label', pendingTaskDeleteId === task.id ? `Deleting ${task.title}` : `Delete ${task.title}`); remove.disabled = deletePending || task.status === 'running' || taskActionsBusy || hasDependents;
      const deleteBlockedReason = pendingTaskDeleteId
        ? pendingTaskDeleteId === task.id ? 'Deleting this task from the board.' : 'Wait for the current task deletion to finish.'
        : task.status === 'running'
          ? 'A running task cannot be deleted. Stop it first.'
          : taskActionsBusy
            ? activeWorkWaitLabel()
            : hasDependents
              ? 'Remove this task as a prerequisite from dependent tasks before deleting it.'
              : '';
      if (deleteBlockedReason) { remove.title = deleteBlockedReason; remove.setAttribute('aria-description', deleteBlockedReason); }
      if (pendingTaskDeleteId === task.id) remove.setAttribute('aria-busy', 'true');
      remove.onclick = () => {
        if (pendingTaskDeleteId || remove.disabled) return;
        const row = remove.closest('.task-queue-row'); row?.focus({ preventScroll: true });
        requestTaskDelete(task, { taskId: task.id, isRow: true, restoreFocus: true, index: [...taskQueueView.querySelectorAll('.task-queue-row')].indexOf(row) });
      };
      actions.append(remove); row.append(number, content, actions); taskList.append(row);
    }
    if (tasks.length) taskQueueView.append(taskList);
    taskQueueView.scrollTop = scrollTop;
    if (!focusSnapshot) return;
    if (!focusSnapshot.taskId) {
      const control = [...taskQueueView.querySelectorAll('button,a,input,select,textarea,summary,[tabindex]')].find((item) => item.tagName === focusSnapshot.tagName && item.className === focusSnapshot.className && item.getAttribute('aria-label') === focusSnapshot.ariaLabel && (item.textContent || '').trim() === focusSnapshot.text);
      (control || taskQueueView).focus({ preventScroll: true }); return;
    }
    const row = [...taskQueueView.querySelectorAll('.task-queue-row')].find((item) => item.dataset.taskId === focusSnapshot.taskId);
    if (!row) {
      const rows = [...taskQueueView.querySelectorAll('.task-queue-row')];
      const nextRow = rows[Math.min(Math.max(0, focusSnapshot.index), rows.length - 1)];
      const emptyAction = taskQueueView.querySelector('.task-queue-empty button');
      const nextTarget = nextRow || emptyAction || taskQueueView;
      nextTarget.focus({ preventScroll: true });
      if (nextRow) statusText(`The focused task left the queue. Focus moved to ${nextRow.querySelector('.task-queue-content strong')?.textContent || 'the nearest remaining task'}.`);
      else if (emptyAction) statusText('The focused task left the queue. Focus moved to the create task action.');
      else statusText('The focused task left the queue. Focus returned to the task list.');
      return;
    }
    if (focusSnapshot.isRow) { row.focus({ preventScroll: true }); return; }
    const control = [...row.querySelectorAll('button,a,input,select,textarea,summary,[tabindex]')].find((item) => item.tagName === focusSnapshot.tagName && item.className === focusSnapshot.className && item.getAttribute('aria-label') === focusSnapshot.ariaLabel && (item.textContent || '').trim() === focusSnapshot.text);
    (control && !control.disabled ? control : row).focus({ preventScroll: true });
  }
  function showTaskConfiguration() { if (!taskConfigDialog.open) { const active = document.activeElement; taskDialogReturnFocus = active instanceof HTMLElement && active !== document.body && !taskConfigDialog.contains(active) && active.isConnected ? active : null; taskConfigDialog.showModal(); taskDialogStatus.textContent = $('status').textContent; taskDialogStatus.classList.toggle('error', $('status').classList.contains('error')); taskDialogStatus.hidden = !taskDialogStatus.textContent; $('title').focus({ preventScroll: true }); } }
  taskConfigDialog.addEventListener('cancel', (event) => { event.preventDefault(); requestCloseTaskDialog(); });
  taskConfigDialog.addEventListener('click', (event) => { if (event.target === taskConfigDialog) requestCloseTaskDialog(); });
  const kanbanToolbar = document.querySelector('.kanban-toolbar');
  if (kanbanToolbar) {
    const createActions = document.createElement('div'); createActions.className = 'kanban-create-actions'; createActions.setAttribute('role', 'group'); createActions.setAttribute('aria-label', 'Create a task');
    const createTask = document.createElement('button'); createTask.type = 'button'; createTask.id = 'open-task-config'; createTask.className = 'primary'; createTask.textContent = 'Create task'; createTask.title = 'Start with a short task draft. It will not be queued or run until you choose to do so.'; createTask.onclick = () => createQuickTask();
    const advancedTask = document.createElement('button'); advancedTask.type = 'button'; advancedTask.id = 'open-advanced-task-config'; advancedTask.setAttribute('aria-label', 'Advanced task setup'); advancedTask.title = 'Create a task draft in the full editor for model, tools, permissions, scheduling and execution settings. It will not start automatically.';
    const narrowCreateActions = window.matchMedia('(max-width: 230px)');
    const updateAdvancedTaskLabel = () => { advancedTask.textContent = narrowCreateActions.matches ? 'Advanced' : 'Advanced setup'; };
    updateAdvancedTaskLabel();
    if (typeof narrowCreateActions.addEventListener === 'function') narrowCreateActions.addEventListener('change', updateAdvancedTaskLabel);
    else narrowCreateActions.addListener(updateAdvancedTaskLabel);
    advancedTask.onclick = () => requestEditorDiscard(() => { clearGraphDraft(); advancedTaskCreationPending = true; advancedTask.disabled = true; statusText('Creating an advanced task draft…'); post('newTask'); }, { clearGraph: true });
    createActions.append(createTask, advancedTask); kanbanToolbar.prepend(createActions);
    const compactVisible = document.createElement('button'); compactVisible.type = 'button'; compactVisible.id = 'kanban-compact-visible';
    compactVisible.textContent = 'Compact visible cards'; compactVisible.title = 'Show only the title and short outcome for every task in the current Kanban view.';
    compactVisible.onclick = () => {
      const cards = [...document.querySelectorAll('#kanban-board .kanban-task')];
      const shouldCompact = !cards.every((card) => card.classList.contains('is-compact'));
      for (const card of cards) {
        if (shouldCompact) kanbanCollapsedTasks.add(card.dataset.taskId);
        else kanbanCollapsedTasks.delete(card.dataset.taskId);
      }
      saveKanbanView(); renderKanban(); $('kanban-compact-visible').focus({ preventScroll: true });
    };
    kanbanToolbar.append(compactVisible);
  }
  const infoPanel = document.createElement('section'); infoPanel.id = 'workspace-info-panel'; infoPanel.className = 'workspace-info tool-tab-panel'; infoPanel.hidden = true; infoPanel.setAttribute('role', 'tabpanel'); infoPanel.setAttribute('aria-labelledby', 'tab-info');
  infoPanel.append(Object.assign(document.createElement('h2'), { textContent: 'Workspace overview' }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Projects, task queues, prepared worktrees and their current status across open project folders.' }));
  const infoSummary = document.createElement('div'); infoSummary.id = 'workspace-info-summary'; infoSummary.className = 'workspace-info-summary'; infoPanel.append(infoSummary); mainPanel.append(infoPanel);
  const projectsPanel = document.createElement('section'); projectsPanel.id = 'workspace-projects-panel'; projectsPanel.className = 'workspace-projects tool-tab-panel'; projectsPanel.hidden = true; projectsPanel.setAttribute('role', 'tabpanel'); projectsPanel.setAttribute('aria-labelledby', 'workspace-projects');
  const projectsHeader = document.createElement('div'); projectsHeader.className = 'section-head'; const projectsHeading = document.createElement('div'); projectsHeading.append(Object.assign(document.createElement('h2'), { textContent: 'Projects in this workspace' }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Manage the project folders currently open in this VS Code workspace. Removing a folder only removes it from the workspace; files on disk are kept.' }));
  const addWorkspaceProject = document.createElement('button'); addWorkspaceProject.id = 'add-workspace-project'; addWorkspaceProject.type = 'button'; addWorkspaceProject.textContent = 'Add project folder'; projectsHeader.append(projectsHeading, addWorkspaceProject);
  const projectList = document.createElement('div'); projectList.id = 'workspace-project-list'; projectList.className = 'workspace-project-list'; projectsPanel.append(projectsHeader, projectList); mainPanel.append(projectsPanel);
  const globalConfigPanel = document.createElement('section'); globalConfigPanel.id = 'global-task-config-panel'; globalConfigPanel.className = 'global-task-config tool-tab-panel'; globalConfigPanel.hidden = true; globalConfigPanel.setAttribute('role', 'tabpanel'); globalConfigPanel.setAttribute('aria-labelledby', 'global-task-config');
  globalConfigPanel.append(Object.assign(document.createElement('h2'), { textContent: 'Config' }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Manage reusable task configurations and queue-wide concurrency settings. Templates are shared across workspaces; editing one never starts a task.' }));
  const globalTemplateLibrary = document.querySelector('.task-template-library');
  if (globalTemplateLibrary) {
    globalConfigPanel.append(globalTemplateLibrary);
    const actions = globalTemplateLibrary.querySelector('.actions');
    if (actions) { const edit = document.createElement('button'); edit.id = 'edit-task-template'; edit.type = 'button'; edit.textContent = 'Edit template details'; edit.disabled = true; actions.append(edit); }
  }
  const globalExecution = document.createElement('fieldset'); globalExecution.className = 'global-task-execution'; globalExecution.append(Object.assign(document.createElement('legend'), { textContent: 'Queue execution defaults' }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'New tasks inherit auto-approval unless their selected template or task configuration overrides it. Tool, browser and command approvals still apply.' }));
  const globalAutoApproveLabel = document.createElement('label'); globalAutoApproveLabel.className = 'check'; const globalAutoApprove = document.createElement('input'); globalAutoApprove.id = 'global-auto-approve'; globalAutoApprove.type = 'checkbox'; globalAutoApproveLabel.append(globalAutoApprove, document.createTextNode(' Auto-approve built-in task runs by default')); globalExecution.append(globalAutoApproveLabel); globalAutoApprove.onchange = () => post('setAutoApproveDefault', { enabled: globalAutoApprove.checked });
  for (const selector of ['.parallel-cli-toggle', '.parallel-cli-limit-label']) { const control = document.querySelector(selector); if (control) globalExecution.append(control); }
  globalConfigPanel.append(globalExecution); mainPanel.append(globalConfigPanel);
  const evaluationsPanel = document.createElement('section');
  evaluationUI = window.RabbitHoleEvaluations?.create({
    document, root: evaluationsPanel,
    post: (command, extra = {}) => post(command, { ...extra, workspaceIdentityKey: state.workspaceIdentityKey || '' }),
    openTask: (id) => {
      if (!state.tasks.some((task) => task.id === id)) return;
      state.selectedId = id;
      selectMultiplexerTab('board');
      render();
      const card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === id);
      card?.focus({ preventScroll: true });
    },
  }) || null;
  mainPanel.append(evaluationsPanel);
  const boardTab = document.createElement('button'); boardTab.id = 'tab-board'; boardTab.type = 'button'; boardTab.textContent = 'Board'; boardTab.title = 'Project task board'; boardTab.setAttribute('aria-label', 'Project task board'); boardTab.setAttribute('role', 'tab'); boardTab.setAttribute('aria-controls', 'quick-task-tab');
  tabBar.append(boardTab); tabButtons.set('board', boardTab);
  for (const definition of tabDefinitions.slice(1)) {
    const button = ['fleet', 'attention', 'evals', 'global-config', 'projects', 'info'].includes(definition.panel) ? document.createElement('button') : $(definition.id); button.id = definition.id; button.type = 'button'; button.textContent = definition.label; button.title = definition.accessibleLabel; button.setAttribute('aria-label', definition.accessibleLabel); button.classList.remove('primary'); button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', ['fleet', 'attention'].includes(definition.panel) ? 'fleet' : definition.panel === 'evals' ? evaluationsPanel.id : definition.panel === 'quick-task' ? 'setup-wizard' : definition.panel === 'team-planner' ? 'team-planner' : definition.panel === 'global-config' ? globalConfigPanel.id : definition.panel === 'projects' ? projectsPanel.id : definition.panel === 'info' ? infoPanel.id : 'diff-review'); button.onclick = () => selectMultiplexerTab(definition.panel);
    tabBar.append(button); tabButtons.set(definition.panel, button);
  }
  document.querySelector('header').after(tabBar);
  const tabScrollHint = document.createElement('div'); tabScrollHint.className = 'multiplexer-tabs-scroll-hint'; tabScrollHint.setAttribute('aria-hidden', 'true'); tabBar.after(tabScrollHint);
  const updateTabScrollHint = () => {
    const canScrollLeft = tabBar.scrollLeft > 1, canScrollRight = tabBar.scrollLeft + tabBar.clientWidth < tabBar.scrollWidth - 1;
    tabScrollHint.hidden = !canScrollLeft && !canScrollRight;
    tabScrollHint.textContent = canScrollLeft && canScrollRight ? 'More tabs on either side ↔' : canScrollRight ? 'More tabs →' : '← More tabs';
  };
  const keepSelectedTabVisible = () => {
    tabButtons.get(activeMultiplexerTab)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    updateTabScrollHint();
  };
  tabBar.addEventListener('scroll', updateTabScrollHint, { passive: true }); window.addEventListener('resize', keepSelectedTabVisible); requestAnimationFrame(keepSelectedTabVisible);
  let preserveTabFocusOnActivation = false;
  const tabPanelReturnFocus = new Map();
  document.addEventListener('focusin', (event) => {
    const panel = activeMultiplexerTab === 'team-planner' ? $('team-planner') : activeMultiplexerTab === 'quick-task' ? $('setup-wizard') : null;
    if (panel?.contains(event.target)) tabPanelReturnFocus.set(activeMultiplexerTab, event.target);
  });
  function selectMultiplexerTab(name, { focusContent = !preserveTabFocusOnActivation } = {}) {
    const active = tabButtons.get(name) ? name : 'board';
    if (active !== activeMultiplexerTab) syncHeaderDefaults(active, true);
    activeMultiplexerTab = active;
    for (const [panel, button] of tabButtons) { const selected = panel === active; button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1; }
    tabButtons.get(active)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
    const boardVisible = active === 'board';
    const fleetVisible = active === 'fleet' || active === 'attention';
    $('fleet').hidden = !fleetVisible; $('fleet').setAttribute('aria-labelledby', active === 'attention' ? 'tab-attention' : 'tab-fleet'); mainPanel.hidden = active === 'team-planner' || fleetVisible;
    $('quick-task-tab').hidden = false;
    document.querySelector('.board').hidden = !boardVisible;
    $('setup-wizard').hidden = active !== 'quick-task';
    $('team-planner').hidden = active !== 'team-planner';
    infoPanel.hidden = active !== 'info';
    $('diff-review').hidden = active !== 'review';
    globalConfigPanel.hidden = active !== 'global-config';
    projectsPanel.hidden = active !== 'projects';
    evaluationsPanel.hidden = active !== 'evals';
    mainPanel.dataset.activeTab = active;
    if (focusContent && ['team-planner', 'quick-task'].includes(active)) {
      const panel = active === 'team-planner' ? $('team-planner') : $('setup-wizard');
      const fallback = active === 'team-planner' ? $('team-goal') : $('quick-goal');
      const remembered = tabPanelReturnFocus.get(active);
      const target = remembered?.isConnected && !remembered.disabled && remembered.getClientRects().length ? remembered : fallback;
      if (panel.contains(target)) target.focus({ preventScroll: true });
    }
    if (focusContent && active === 'global-config') tabButtons.get('global-config').focus({ preventScroll: true });
    if (fleetVisible) renderFleet();
    if (active === 'evals') evaluationUI?.render(state);
  }
  boardTab.onclick = () => selectMultiplexerTab('board');
  tabBar.addEventListener('keydown', (event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const buttons = [...tabBar.querySelectorAll('[role="tab"]')]; const index = buttons.indexOf(document.activeElement); if (index < 0) return; const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length; const target = buttons[next]; target.focus(); preserveTabFocusOnActivation = true; try { target.click(); } finally { preserveTabFocusOnActivation = false; } });
  selectMultiplexerTab('board');
  const statusText = (text, error = false) => {
    $('status').textContent = text || ''; $('status').classList.toggle('error', error);
    taskDialogStatus.textContent = text || ''; taskDialogStatus.hidden = !text || !taskConfigDialog.open;
    taskDialogStatus.classList.toggle('error', error);
  };
  let lastRenderStatusText = '';
  const markTaskFieldInvalid = (field) => { field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-errormessage', taskConfigDialog.open ? taskDialogStatus.id : 'status'); };
  const focusTaskField = (field) => { field.focus({ preventScroll: true }); field.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' }); };
  const clearTaskFieldInvalid = (field) => {
    const hadError = field.hasAttribute('aria-errormessage');
    field.removeAttribute('aria-invalid'); field.removeAttribute('aria-errormessage');
    if (hadError && $('status')?.classList.contains('error')) statusText('');
  };
  const runShortcutModifier = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '') ? 'Meta' : 'Control';
  const runShortcutLabel = runShortcutModifier === 'Meta' ? '⌘+Enter' : 'Ctrl+Enter';
  $('run-task').setAttribute('aria-keyshortcuts', `${runShortcutModifier}+Enter`);
  $('run-task-shortcut').textContent = runShortcutLabel;
  $('run-task').title = `Run the selected task using its configured approval setting · ${runShortcutLabel}`;
  const resetFollowupPreviewForTask = (id) => { if (state.selectedId !== id) { state.followupIndex = -1; state.followupAccepted = false; state.followupPreview = false; state.followupOriginalGoal = ''; } };
  let autoApproveRunTouched = false;
  $('auto-approve-run').addEventListener('change', () => { autoApproveRunTouched = true; });
  const TASK_FORM_IDS = ['task-id','title','goal','priority','labels','due-date','dependencies','input-schema','output-schema','agent','provider','model','mode','executor','cli-mode','cli-executable','cli-args','setup-executable','setup-args','setup-timeout','teardown-executable','teardown-args','teardown-timeout','tool-restrict','tool-names','commands','edits','multi-agent','multi-agent-roles','resume-on-rate-limit','timeout','verification-commands','review-required','auto-approve-run','auto-restart-cli','schedule-at','template-edit-name'];
  const GRAPH_FORM_IDS = ['graph-title','graph-goal','graph-priority','graph-agent','graph-provider','graph-model','graph-mode','graph-edits','graph-commands','graph-review-required','graph-timeout','graph-verification','graph-input-schema','graph-output-schema','graph-skills','graph-tools-restricted','graph-tools'];
  const GRAPH_JSON_FIELDS = ['graph-verification', 'graph-input-schema', 'graph-output-schema'];
  for (const id of GRAPH_JSON_FIELDS) $(id).addEventListener('input', () => $(id).removeAttribute('aria-invalid'));
  $('graph-timeout').addEventListener('input', () => $('graph-timeout').removeAttribute('aria-invalid'));
  for (const id of ['task-template-name', 'template-edit-name']) $(id).addEventListener('input', () => $(id).removeAttribute('aria-invalid'));
  $('task-template-name').addEventListener('input', () => { const error = $('task-template-name-error'), previous = error.textContent; error.textContent = ''; error.hidden = true; if (previous && $('status').textContent === previous) statusText('Ready to save template.'); });
  templateEditName.addEventListener('input', () => { const previous = templateEditNameError.textContent; templateEditNameError.textContent = ''; templateEditNameError.hidden = true; if (previous && $('status').textContent === previous) statusText('Ready to save.'); });
  function captureControls(ids) {
    return Object.fromEntries(ids.map((id) => {
      const element = $(id);
      const value = element.multiple ? [...element.selectedOptions].map((item) => item.value)
        : element.type === 'checkbox' || element.type === 'radio' ? element.checked : element.value;
      return [id, { value, start: typeof element.selectionStart === 'number' ? element.selectionStart : null, end: typeof element.selectionEnd === 'number' ? element.selectionEnd : null }];
    }));
  }
  function restoreControls(snapshot) {
    for (const [id, saved] of Object.entries(snapshot || {})) {
      const element = $(id); if (!element) continue;
      if (element.multiple) { const selected = new Set(saved.value); for (const option of element.options) option.selected = selected.has(option.value); }
      else if (element.type === 'checkbox' || element.type === 'radio') element.checked = saved.value === true;
      else if (Array.from(element.options || []).some((option) => option.value === saved.value) || element.tagName !== 'SELECT') element.value = saved.value;
      if (saved.start !== null && saved.end !== null) { try { element.setSelectionRange(saved.start, saved.end); } catch {} }
    }
    renderTaskRoleChoices([...($('multi-agent-roles')?.selectedOptions || [])].map((item) => item.value));
  }
  function editorDraftTaskWasRemoved() { return !!state.editorDraftTaskId && !state.tasks.some((task) => task.id === state.editorDraftTaskId); }
  function markEditorDraftDirty() { state.editorDraftDirty = true; state.editorDraftTaskId = state.selectedId; taskDialogDirty.textContent = editorDraftTaskWasRemoved() ? 'Task removed · unsaved changes' : 'Unsaved changes'; taskDialogDirty.hidden = false; }
  function markGraphDraftDirty() { state.graphConfigDraftDirty = true; state.graphConfigDraftIds = [...(state.selectedTaskIds || [])]; const indicator = graphConfigDialog?.querySelector('.graph-config-dialog-header .task-dialog-dirty'); if (indicator) indicator.hidden = false; }
  function clearEditorDraft() { state.editorDraftDirty = false; state.editorDraftTaskId = ''; taskDialogDirty.textContent = 'Unsaved changes'; taskDialogDirty.hidden = true; }
  function clearGraphDraft() { state.graphConfigDraftDirty = false; state.graphConfigDraftIds = []; const indicator = graphConfigDialog?.querySelector('.graph-config-dialog-header .task-dialog-dirty'); if (indicator) indicator.hidden = true; }
  function hasUnappliedGraphChanges() {
    const snapshot=state.graphConfigSnapshot||{},sameList=(left,right)=>JSON.stringify([...(left||[])].sort())===JSON.stringify([...(right||[])].sort()),selected=id=>[...$(id).selectedOptions].map(item=>item.value);
    return $('graph-title').value!==snapshot.title||$('graph-goal').value!==snapshot.goal||$('graph-priority').value!==snapshot.priority||$('graph-agent').value!==snapshot.agentId||($('graph-provider').value||'default')!==snapshot.providerId||($('graph-model').value||'')!==snapshot.modelId||$('graph-mode').value!==snapshot.mode||$('graph-edits').checked!==snapshot.edits||$('graph-commands').checked!==snapshot.commands||$('graph-review-required').checked!==snapshot.reviewRequired||String($('graph-timeout').value||0)!==snapshot.maxRunSeconds||$('graph-verification').value!==snapshot.verificationCommands||$('graph-input-schema').value!==snapshot.inputSchema||$('graph-output-schema').value!==snapshot.outputSchema||!sameList(selected('graph-skills'),snapshot.skillNames)||$('graph-tools-restricted').checked!==snapshot.toolsRestricted||$('graph-tools-restricted').checked&&!sameList(selected('graph-tools'),snapshot.toolNames);
  }

  function option(select, value, label) { const item = document.createElement('option'); item.value = value; item.textContent = label; select.append(item); }
  function fillChoices({ preserveForm = false, preserveGraph = false } = {}) {
    const currentTask = state.tasks.find((task) => task.id === state.selectedId);
    const firstGraphTask = state.tasks.find((task) => task.id === state.selectedTaskIds?.[0]);
    const formAgent = preserveForm ? $('agent').value : currentTask?.agentId || '', formProvider = preserveForm ? $('provider').value : '', formModel = preserveForm ? $('model').value : '';
    const graphAgent = preserveGraph ? $('graph-agent').value : firstGraphTask?.agentId || '', graphProvider = preserveGraph ? $('graph-provider').value : '', graphModel = preserveGraph ? $('graph-model').value : '';
    const graphSkills = preserveGraph ? [...$('graph-skills').selectedOptions].map((item) => item.value) : [];
    const agent = $('agent'), provider = $('provider'); agent.replaceChildren(); provider.replaceChildren();
    option(agent, '', 'Workspace default');
    for (const item of state.agents) option(agent, item.id, item.name);
    const quickAgent = $('quick-agent'); quickAgent.replaceChildren(); option(quickAgent, '', 'Workspace default');
    for (const item of state.agents) option(quickAgent, item.id, item.name);
    for (const item of state.providers) option(provider, item.id, item.label);
    if (!provider.options.length) option(provider, 'default', 'Default provider');
    for (const id of ['graph-agent', 'graph-provider']) $(id).replaceChildren();
    option($('graph-agent'), '', 'Workspace default');
    for (const item of state.agents) option($('graph-agent'), item.id, item.name);
    for (const item of state.providers) option($('graph-provider'), item.id, item.label);
    $('graph-model').value = '';
    if (!$('graph-provider').options.length) option($('graph-provider'), 'default', 'Default provider');
    const ensureChoice = (select, value) => { if (value && !Array.from(select.options).some((item) => item.value === value)) option(select, value, select.id.endsWith('agent') ? `Unavailable · ${value}` : `Saved: ${value}`); if (value) select.value = value; };
    ensureChoice(agent, formAgent); ensureChoice(quickAgent, currentTask?.agentId || ''); ensureChoice($('graph-agent'), graphAgent);
    if (preserveForm) ensureChoice(provider, formProvider);
    $('model').value = formModel;
    if (preserveGraph) { ensureChoice($('graph-provider'), graphProvider); $('graph-model').value = graphModel; }
    const graphSkillSelect = $('graph-skills'); graphSkillSelect.replaceChildren();
    for (const item of state.skills) { const choice = document.createElement('option'); choice.value = item.name; choice.textContent = item.name; choice.selected = graphSkills.includes(item.name); graphSkillSelect.append(choice); }
    if (preserveGraph) for (const skill of graphSkills) if (!Array.from(graphSkillSelect.options).some((item) => item.value === skill)) { const choice = document.createElement('option'); choice.value = skill; choice.textContent = `Saved: ${skill}`; choice.selected = true; graphSkillSelect.append(choice); }
    const roleSelect = $('multi-agent-roles'), selectedRoles = preserveForm ? [...roleSelect.selectedOptions].map((item) => item.value) : currentTask?.multiAgentRoles || [];
    roleSelect.replaceChildren();
    const enabledRoles = (state.multiAgentRoles || []).filter((role) => role.enabled);
    if (!enabledRoles.length) option(roleSelect, '', 'Configure enabled roles in Multi-Agent settings');
    for (const role of state.multiAgentRoles || []) {
      const item = document.createElement('option'); item.value = role.id; item.textContent = `${role.title}${role.enabled ? '' : ' · disabled'}`; item.disabled = !role.enabled && !selectedRoles.includes(role.id); item.selected = selectedRoles.includes(role.id); roleSelect.append(item);
    }
    if (preserveForm) for (const role of selectedRoles) if (!Array.from(roleSelect.options).some((item) => item.value === role)) { const item = document.createElement('option'); item.value = role; item.textContent = `Saved: ${role}`; item.selected = true; roleSelect.append(item); }
    roleSelect.disabled = !enabledRoles.length;
    renderTaskRoleChoices(selectedRoles);
    updateAgentIdentity('agent', 'agent-identity');
    updateAgentIdentity('quick-agent', 'quick-agent-identity');
    updateAgentIdentity('graph-agent', 'graph-agent-identity');
  }
  function renderTaskRoleChoices(selectedRoles = []) {
    const host = $('multi-agent-role-options'), select = $('multi-agent-roles');
    if (!host || !select) return;
    const selected = new Set(selectedRoles);
    host.replaceChildren();
    const rolesById = new Map((state.multiAgentRoles || []).map((role) => [role.id, role]));
    const roles = [...select.options].filter((option) => option.value);
    if (!roles.length || (roles.length === 1 && !roles[0].value)) {
      const empty = document.createElement('small'); empty.className = 'role-checklist-empty';
      empty.textContent = 'No delegation roles are configured. Add roles in Multi-Agent settings first.'; host.append(empty); return;
    }
    for (const option of roles) {
      const role = rolesById.get(option.value), checkbox = document.createElement('input');
      checkbox.type = 'checkbox'; checkbox.checked = selected.has(option.value);
      checkbox.disabled = (!role?.enabled || !$('multi-agent')?.checked) && !checkbox.checked;
      checkbox.setAttribute('aria-label', `${option.textContent}${role?.enabled ? '' : ' unavailable or disabled'}`);
      const identity = document.createElement('span'); identity.className = 'role-checklist-identity';
      const name = document.createElement('strong'); name.textContent = role?.title || option.textContent.replace(/^Saved: /, 'Unavailable · '); identity.append(name);
      const description = document.createElement('small');
      description.textContent = role?.description || (role?.enabled ? 'Configured delegation role' : 'Unavailable or disabled · uncheck to remove it from this task');
      identity.append(description);
      const label = document.createElement('label'); label.className = 'role-checklist-item';
      label.classList.toggle('is-selected', checkbox.checked);
      label.append(checkbox, identity); host.append(label);
      checkbox.addEventListener('change', () => {
        label.classList.toggle('is-selected', checkbox.checked);
        option.selected = checkbox.checked;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
  }
  function updateAgentIdentity(selectId, hostId) {
    const host = $(hostId), select = $(selectId);
    if (!host || !select) return;
    host.replaceChildren();
    const selected = state.agents.find((item) => item.id === select.value);
    const unavailable = !!select.value && !selected;
    const name = selected?.name || (unavailable ? `Unavailable · ${select.value}` : 'Workspace default');
    const key = selected?.id || select.value || 'workspace-default';
    host.append(partyAvatar(name, key));
    const details = document.createElement('span'); details.className = 'assignment-identity-copy';
    const title = document.createElement('strong'); title.textContent = name;
    const description = document.createElement('small');
    description.textContent = unavailable ? 'This assignment is not in the current workspace catalog. Choose an available workspace agent or Workspace default.' : selected?.description || 'Uses the configured workspace Coding Agent profile.';
    details.append(title, description); host.append(details);
  }
  for (const [selectId, hostId] of [['agent', 'agent-identity'], ['quick-agent', 'quick-agent-identity'], ['graph-agent', 'graph-agent-identity']]) {
    $(selectId)?.addEventListener('change', () => updateAgentIdentity(selectId, hostId));
  }
  function fillTaskTemplates() {
    const quickSelect = $('quick-template'), quickPrevious = quickSelect.value;
    quickSelect.replaceChildren(new Option('Blank quick task', ''));
    for (const template of state.taskTemplates || []) quickSelect.append(new Option(`${template.name} · ${template.title}`, template.id));
    if ((state.taskTemplates || []).some((template) => template.id === quickPrevious)) quickSelect.value = quickPrevious;
    const templateCreateBlocked = !state.hasWorkspace ? 'Open a project workspace first.' : !state.taskTemplates?.length ? 'Save a reusable setup from Advanced settings first.' : !quickSelect.value ? 'Choose a saved setup first.' : state.queueActive ? 'Pause the task queue before creating another task.' : state.tasks.length >= 100 ? 'The task board has reached its 100 task limit. Archive or delete a task first.' : '';
    $('quick-template-use').disabled = !!templateCreateBlocked;
    $('quick-template-use').title = templateCreateBlocked || `Create an editable draft with ${quickSelect.selectedOptions[0]?.textContent || 'the selected setup'}.`;
    $('quick-template-hint').textContent = state.taskTemplates?.length ? templateCreateBlocked || 'Creates an editable draft with the saved setup.' : 'Save a reusable setup from Advanced settings to use it here.';
    const planSelect = $('team-plan-template'), planPrevious = planSelect?.value;
    if (planSelect) { planSelect.replaceChildren(new Option('No template defaults', '')); for (const template of state.taskTemplates || []) planSelect.append(new Option(`${template.name} · ${template.title}`, template.id)); if ((state.taskTemplates || []).some(template => template.id === planPrevious)) planSelect.value = planPrevious; }
    updateTeamPlanGlobalSummary();
    const select = $('task-template'), previous = select.value;
    select.replaceChildren(); option(select, '', 'Choose a saved template');
    for (const template of state.taskTemplates || []) option(select, template.id, `${template.name} · ${template.title}`);
    if ((state.taskTemplates || []).some(template => template.id === previous)) select.value = previous;
    $('task-template-status').textContent = state.taskTemplateError || (state.taskTemplates?.length
      ? `${state.taskTemplates.length} reusable global template${state.taskTemplates.length === 1 ? '' : 's'} · skill and tool names are checked against the selected workspace at run time.`
      : 'No templates saved yet. Save a built-in task configuration here to reuse it across workspaces.');
    $('task-template-status').classList.toggle('error', !!state.taskTemplateError);
    $('use-task-template').disabled = !state.hasWorkspace || !select.value || state.queueActive || state.tasks.length >= 100;
    $('delete-task-template').disabled = !select.value;
    $('edit-task-template').disabled = !state.hasWorkspace || !select.value || state.queueActive || !!state.activeTaskId;
    $('save-task-template').disabled = !state.hasWorkspace || state.queueActive || !!state.activeTaskId || !state.selectedId || $('executor').value === 'cli';
    const templateActionHelp = (id, disabledReason, available) => { const button = $(id); button.title = button.disabled ? disabledReason : available; button.setAttribute('aria-description', button.title); };
    templateActionHelp('use-task-template', !state.hasWorkspace ? 'Open a project workspace first.' : !state.taskTemplates?.length ? 'Save a reusable task configuration first.' : !select.value ? 'Choose a saved template first.' : state.queueActive ? 'Pause the task queue before creating a task from a template.' : state.tasks.length >= 100 ? 'The task board has reached its 100 task limit. Archive or delete a task first.' : '', 'Create an editable draft from the selected template.');
    templateActionHelp('delete-task-template', !select.value ? 'Choose a saved template to remove.' : '', 'Remove the selected reusable template. Existing tasks will not change.');
    templateActionHelp('edit-task-template', !state.hasWorkspace ? 'Open a project workspace first.' : !select.value ? 'Choose a saved template to edit.' : state.queueActive || state.activeTaskId ? 'Wait for active task work to finish before editing template details.' : '', 'Edit the selected template. Existing tasks will not change.');
    templateActionHelp('save-task-template', !state.hasWorkspace ? 'Open a project workspace first.' : state.queueActive || state.activeTaskId ? 'Wait for active task work to finish before saving a template.' : !state.selectedId ? 'Select or create a task configuration first.' : $('executor').value === 'cli' ? 'Only built-in task configurations can be saved as global templates.' : '', 'Save the current built-in task configuration as a reusable global template.');
  }
  function renderToolChoices(preserveSelections = false) {
    const current = state.tasks.find((task) => task.id === state.selectedId);
    const selected = (state.selectedTaskIds || []).map((id) => state.tasks.find((task) => task.id === id)).filter((task) => task && !task.archived);
    const toolSelect = $('tool-names'), graphTools = $('graph-tools');
    const formTools = preserveSelections ? [...toolSelect.selectedOptions].map((item) => item.value) : current?.toolNames || [];
    const sharedTools = preserveSelections ? [...graphTools.selectedOptions].map((item) => item.value) : selected[0]?.toolNames || [];
    for (const [select, selectedNames] of [[toolSelect, formTools], [graphTools, sharedTools]]) {
      select.replaceChildren();
      const available = new Set((state.toolChoices || []).map((tool) => tool.name));
      for (const tool of state.toolChoices || []) {
        const item = document.createElement('option'); item.value = tool.name; item.textContent = tool.name; item.title = tool.description || tool.name;
        item.selected = selectedNames.includes(tool.name); select.append(item);
      }
      for (const name of selectedNames) if (!available.has(name)) {
        const item = document.createElement('option'); item.value = name; item.textContent = `Saved: ${name} · refresh catalog`; item.title = 'This saved task tool is not in the current discovery result. Refresh the catalog before changing this selection.';
        item.selected = true; select.append(item);
      }
    }
    $('discover-task-tools').disabled = !state.hasWorkspace || state.queueActive;
    toolSelect.disabled = $('executor').value === 'cli' || !state.toolChoices.length;
    const canConfigureTools = selected.length > 0 && selected.every((task) => task.executor !== 'cli' && task.status !== 'running' && !task.archived) && !state.queueActive;
    $('graph-apply-tools').disabled = !canConfigureTools;
    $('graph-tools').disabled = !canConfigureTools || !$('graph-tools-restricted').checked;
    $('tool-discovery-status').textContent = state.toolChoices.length ? `${state.toolChoices.length} native and task-browser tools discovered. Browser actions require per-action review.` : 'Discover native and task-browser tools. This starts the local worker only; it sends no model request.';
  }
  function readScheduledAt() {
    const field = $('schedule-at'), scheduledAt = Date.parse(field.value), now = Date.now();
    if (!Number.isSafeInteger(scheduledAt) || scheduledAt < now + 60_000 || scheduledAt > now + 366 * 24 * 60 * 60 * 1000) {
      markTaskFieldInvalid(field); focusTaskField(field);
      throw Error('Choose a run time at least one minute from now and within one year.');
    }
    clearTaskFieldInvalid(field); return field.value;
  }
  function readForm({ requireGoal = false } = {}) {
    const id = $('task-id').value;
    const existingTask = state.tasks.find((task) => task.id === id);
    if (!id) throw Error('Create a task before saving.');
    for (const [fieldId, label, required] of [['title', 'Task title', true], ['goal', 'Task goal', requireGoal]]) {
      const field = $(fieldId);
      if (required && !field.value.trim()) { markTaskFieldInvalid(field); focusTaskField(field); throw Error(`${label} is required.`); }
      clearTaskFieldInvalid(field);
    }
    const labelField = $('labels'), labels = labelField.value.split(',').map((label) => label.trim()).filter(Boolean);
    const invalidLabel = labels.find((label) => new TextEncoder().encode(label).length > 32);
    if (labels.length > 8 || invalidLabel) {
      markTaskFieldInvalid(labelField); focusTaskField(labelField);
      throw Error(labels.length > 8 ? 'A task can have at most 8 labels.' : `Task labels must be 32 UTF-8 bytes or fewer; “${invalidLabel}” is too long.`);
    }
    clearTaskFieldInvalid(labelField);
    const autoApproveRun = $('executor').value === 'builtin'
      ? existingTask && existingTask.autoApproveRun == null && !autoApproveRunTouched ? null : $('auto-approve-run').checked
      : null;
    const readJson = (fieldId, label, fallback) => {
      const field = $(fieldId), raw = field.value.trim();
      if (!raw) { clearTaskFieldInvalid(field); return fallback; }
      try { const value = JSON.parse(raw); clearTaskFieldInvalid(field); return value; }
      catch (error) { markTaskFieldInvalid(field); for (let parent = field.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true; focusTaskField(field); throw Error(`${label} must contain valid JSON: ${error.message}`); }
    };
    const readInteger = (fieldId, label, min, max, fallback) => {
      const field = $(fieldId), raw = field.value.trim();
      if (!raw) { clearTaskFieldInvalid(field); return fallback; }
      const value = Number(raw);
      if (!Number.isInteger(value) || value < min || value > max) {
        markTaskFieldInvalid(field); for (let parent = field.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
        focusTaskField(field); throw Error(`${label} must be a whole number from ${min.toLocaleString()} to ${max.toLocaleString()}.`);
      }
      clearTaskFieldInvalid(field); return value;
    };
    return {
      id, title: $('title').value, goal: $('goal').value, agentId: $('agent').value, priority: $('priority').value,
      labels,
      dueDate: $('due-date').value,
      providerId: $('provider').value || 'default', modelId: $('model').value || '',
      executor: $('executor').value || 'builtin', mode: $('mode').value || 'build',
      cliMode: $('cli-mode').value || 'detached',
      toolNames: $('executor').value === 'cli' || !$('tool-restrict').checked ? null : [...$('tool-names').selectedOptions].map((item) => item.value),
      ...( $('executor').value === 'cli' ? { cli: { executable: $('cli-executable').value, args: readJson('cli-args', 'CLI arguments', []) } } : {}),
      skillNames: [...$('skills').querySelectorAll('input:checked')].map((input) => input.value),
      sharedSkillRefs: (() => { const task = editingGlobalTemplate || state.tasks.find((item) => item.id === id); return [...$('shared-skill-pins').querySelectorAll('input:checked')].map(input => task?.sharedSkillRefs?.[Number(input.value)]).filter(Boolean); })(),
      edits: $('edits').checked, commands: $('commands').checked, multiAgent: $('multi-agent').checked,
      multiAgentRoles: [...$('multi-agent-roles').selectedOptions].map((item) => item.value),
      resumeOnRateLimit: $('executor').value !== 'cli' && $('resume-on-rate-limit').checked,
      maxRunSeconds: readInteger('timeout', 'Run timeout', 0, 86400, 0),
      verificationCommands: readJson('verification-commands', 'Verification commands', []),
      reviewRequired: $('review-required').checked,
      autoApproveRun,
      autoRestartOnHostRestart: $('auto-restart-cli').checked,
      setup: $('setup-executable').value.trim() ? { executable: $('setup-executable').value, args: readJson('setup-args', 'Setup arguments', []), timeoutMs: readInteger('setup-timeout', 'Setup timeout', 1000, 600000, 120000) } : null,
      teardown: $('teardown-executable').value.trim() ? { executable: $('teardown-executable').value, args: readJson('teardown-args', 'Teardown arguments', []), timeoutMs: readInteger('teardown-timeout', 'Teardown timeout', 1000, 600000, 120000) } : null,
      dependsOn: [...$('dependencies').selectedOptions].map((item) => item.value),
      inputSchema: readJson('input-schema', 'Input schema', null),
      outputSchema: readJson('output-schema', 'Output schema', null),
    };
  }
  const taskWorktreeReceiptNotice = document.createElement('p');
  taskWorktreeReceiptNotice.id = 'task-worktree-receipt-notice';
  taskWorktreeReceiptNotice.className = 'hint task-worktree-receipt-notice';
  taskWorktreeReceiptNotice.setAttribute('role', 'status');
  taskWorktreeReceiptNotice.setAttribute('aria-live', 'polite');
  taskWorktreeReceiptNotice.hidden = true;
  const taskWorktreeConfig = $('task-worktree-config');
  taskWorktreeConfig?.insertBefore(taskWorktreeReceiptNotice, taskWorktreeConfig.querySelector('fieldset'));
  function formWorktreeConfig(prefix) {
    const executable = $(`${prefix}-executable`).value.trim();
    if (!executable) return { valid: true, config: null };
    try {
      const args = JSON.parse($(`${prefix}-args`).value || '[]');
      const rawTimeout = $(`${prefix}-timeout`).value.trim();
      const timeoutMs = rawTimeout ? Number(rawTimeout) : 120000;
      if (!Array.isArray(args) || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) return { valid: false, config: null };
      return { valid: true, config: { executable, args, timeoutMs } };
    } catch { return { valid: false, config: null }; }
  }
  function sameWorktreeConfig(left, right) {
    const saved = right ? { executable: String(right.executable || '').trim(), args: Array.isArray(right.args) ? right.args : [], timeoutMs: Number.isInteger(right.timeoutMs) ? right.timeoutMs : 120000 } : null;
    return left.valid && JSON.stringify(left.config) === JSON.stringify(saved);
  }
  function updateTaskWorktreeReceiptNotice() {
    if (!taskWorktreeReceiptNotice) return;
    const task = !editingGlobalTemplate ? state.tasks.find((item) => item.id === state.selectedId) : null;
    const notices = [];
    if (task) {
      const setupForm = formWorktreeConfig('setup');
      if (!sameWorktreeConfig(setupForm, task.setup)) {
        notices.push(!setupForm.valid ? 'Setup fields are incomplete or invalid; fix them before saving.'
          : !setupForm.config ? 'Saving will remove the setup requirement and its receipt.'
            : state.setupReceipts?.[task.id] ? 'Saving will clear the successful setup receipt. Run and review setup again before this task can run.'
              : 'This setup change needs a successful, reviewed setup run before the task can run.');
      }
      const teardownForm = formWorktreeConfig('teardown');
      if (!sameWorktreeConfig(teardownForm, task.teardown)) {
        notices.push(!teardownForm.valid ? 'Teardown fields are incomplete or invalid; fix them before saving.'
          : !teardownForm.config ? 'Saving will remove the teardown requirement.'
            : state.teardownReceipts?.[task.id] ? 'Saving will clear the successful teardown receipt. Run and review teardown again before closing or archiving this worktree.'
              : 'Run and review this teardown before closing or archiving the worktree.');
      }
    }
    const message = notices.join(' ');
    if (taskWorktreeReceiptNotice.textContent !== message) taskWorktreeReceiptNotice.textContent = message;
    taskWorktreeReceiptNotice.hidden = !message;
  }
  for (const id of ['setup-executable', 'setup-args', 'setup-timeout', 'teardown-executable', 'teardown-args', 'teardown-timeout']) $(id).addEventListener('input', updateTaskWorktreeReceiptNotice);
  const JSON_TASK_FIELDS = ['cli-args', 'verification-commands', 'setup-args', 'teardown-args', 'input-schema', 'output-schema'];
  for (const id of JSON_TASK_FIELDS) $(id).addEventListener('input', () => clearTaskFieldInvalid($(id)));
  const INTEGER_TASK_FIELDS = ['timeout', 'setup-timeout', 'teardown-timeout'];
  for (const id of INTEGER_TASK_FIELDS) $(id).addEventListener('input', () => clearTaskFieldInvalid($(id)));
  for (const id of ['title', 'goal']) $(id).addEventListener('input', () => clearTaskFieldInvalid($(id)));
  $('labels').addEventListener('input', () => clearTaskFieldInvalid($('labels')));
  $('schedule-at').addEventListener('input', () => clearTaskFieldInvalid($('schedule-at')));
  $('setup-executable').addEventListener('input', () => { if (!$('setup-executable').value.trim()) { clearTaskFieldInvalid($('setup-args')); clearTaskFieldInvalid($('setup-timeout')); } });
  $('teardown-executable').addEventListener('input', () => { if (!$('teardown-executable').value.trim()) { clearTaskFieldInvalid($('teardown-args')); clearTaskFieldInvalid($('teardown-timeout')); } });
  function setForm(task) {
    autoApproveRunTouched = false;
    const taskNote = $('quick-task-note');
    if (taskNote) taskNote.textContent = editingGlobalTemplate
      ? 'Template defaults are copied into newly created tasks. Saving changes this template only; existing tasks stay unchanged.'
      : task
        ? 'Edit this task’s settings. Save updates the task; Queue, Schedule and Run are separate actions.'
        : 'Create a task draft with an agent and outcome. Open Advanced settings only when you need to change model, tools, skills, permissions or execution details.';
    for (const id of [...JSON_TASK_FIELDS, ...INTEGER_TASK_FIELDS, 'title', 'goal', 'labels', 'schedule-at']) clearTaskFieldInvalid($(id));
    $('save-task').textContent = task ? 'Save task' : 'Save draft';
    $('task-id').value = task?.id || ''; $('title').value = task?.title || '';
    $('goal').value = task?.goal || ''; $('agent').value = task?.agentId || '';
    $('quick-title').value = task?.title || ''; $('quick-goal').value = task?.goal || ''; $('quick-agent').value = task?.agentId || '';
    updateAgentIdentity('agent', 'agent-identity'); updateAgentIdentity('quick-agent', 'quick-agent-identity');
    $('priority').value = task?.priority || 'normal';
    $('labels').value = (task?.labels || []).join(', ');
    $('due-date').value = task?.dueDate || '';
    for (const id of ['quick-title', 'quick-goal', 'quick-agent']) $(id).disabled = !!task && task.status === 'running';
    $('wizard-save').disabled = !!task && task.status === 'running';
    const trackerLink = task?.trackerLink;
    $('tracker-link-display').value = trackerLink ? `${trackerLink.provider} · ${trackerLink.remoteKey}` : 'Not linked';
    $('tracker-link-note').textContent = trackerLink
      ? `${trackerLink.remoteStatus ? `Source status: ${trackerLink.remoteStatus}. ` : ''}${trackerLink.url || 'Linked to the configured external tracker.'}`
      : state.trackerSource ? `New tasks can be published to ${state.trackerSource.label}. Credentials are requested only when you publish.` : 'Configure an external task source from More tools to publish this task.';
    $('sync-task-tracker').textContent = trackerLink ? 'Update remote issue' : 'Create in tracker';
    $('sync-task-tracker').disabled = !task || task.archived || task.status === 'running' || (!trackerLink && !state.trackerSource) || state.queueActive;
    $('input-schema').value = task?.inputSchema ? JSON.stringify(task.inputSchema, null, 2) : ''; $('output-schema').value = task?.outputSchema ? JSON.stringify(task.outputSchema, null, 2) : '';
    $('task-advanced-meta').open = !!(task?.inputSchema || task?.outputSchema || task?.trackerLink);
    $('task-skills-config').open = !!(task?.skillNames?.length || task?.sharedSkillRefs?.length);
    $('task-permissions-config').open = !!(task?.edits || task?.commands || task?.multiAgent || task?.multiAgentRoles?.length || task?.reviewRequired || task?.autoRestartOnHostRestart);
    $('input-schema').disabled = $('executor').value === 'cli'; $('output-schema').disabled = $('executor').value === 'cli';
    for (const option of $('dependencies').options) option.selected = (task?.dependsOn || []).includes(option.value);
    $('provider').value = task?.providerId || 'default'; $('model').value = task?.modelId || ''; $('mode').value = task?.mode || 'build'; $('edits').checked = task ? task.edits === true : state.newTaskDefaults?.edits === true;
    $('executor').value = task?.executor || 'builtin'; $('cli-mode').value = task?.cliMode || 'detached'; $('cli-executable').value = task?.cli?.executable || '';
    $('cli-args').value = JSON.stringify(task?.cli?.args || ['--prompt', '{{goal}}'], null, 2);
    $('setup-executable').value = task?.setup?.executable || '';
    $('setup-args').value = JSON.stringify(task?.setup?.args || [], null, 2);
    $('setup-timeout').value = String(task?.setup?.timeoutMs || 120000);
    $('teardown-executable').value = task?.teardown?.executable || '';
    $('teardown-args').value = JSON.stringify(task?.teardown?.args || [], null, 2);
    $('teardown-timeout').value = String(task?.teardown?.timeoutMs || 120000);
    $('task-worktree-config').open = !!(task?.setup || task?.teardown);
    $('tool-restrict').checked = Array.isArray(task?.toolNames);
    for (const option of $('tool-names').options) option.selected = (task?.toolNames || []).includes(option.value);
    $('cli-config-details').hidden = $('executor').value !== 'cli'; $('cli-config-details').open = $('executor').value === 'cli';
    $('commands').checked = task ? task.commands === true : state.newTaskDefaults?.commands === true; $('multi-agent').checked = task?.multiAgent === true; $('resume-on-rate-limit').checked = task?.resumeOnRateLimit !== false; $('resume-on-rate-limit').disabled = $('executor').value === 'cli'; syncModeControls();
    for (const option of $('multi-agent-roles').options) option.selected = (task?.multiAgentRoles || []).includes(option.value);
    $('multi-agent-roles').disabled = !state.multiAgentRoles?.some((role) => role.enabled);
    renderTaskRoleChoices(task?.multiAgentRoles || []);
    $('timeout').value = String(task?.maxRunSeconds || 0);
    $('verification-commands').value = task?.verificationCommands?.length ? JSON.stringify(task.verificationCommands, null, 2) : '';
    $('review-required').checked = task?.reviewRequired === true;
    $('auto-approve-run').checked = task ? (task.autoApproveRun ?? (editingGlobalTemplate ? state.autoApproveDefault : state.autoApproveRuns ?? state.autoApproveDefault ?? true)) : state.newTaskDefaults?.autoApproveRun === true;
    $('auto-restart-cli').checked = task?.autoRestartOnHostRestart === true;
    const minSchedule = Date.now() + 60_000;
    const maxSchedule = Date.now() + 366 * 24 * 60 * 60 * 1000;
    $('schedule-at').min = new Date(minSchedule - new Date(minSchedule).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    $('schedule-at').max = new Date(maxSchedule - new Date(maxSchedule).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    const scheduleDefault = task?.scheduledAt || Date.now() + 10 * 60_000;
    $('schedule-at').value = new Date(scheduleDefault - new Date(scheduleDefault).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    for (const input of $('skills').querySelectorAll('input')) input.checked = (task?.skillNames || []).includes(input.value);
    renderSharedSkillPins(task?.sharedSkillRefs || []);
    const taskBusy = taskWorkBusy() || (state.activeSetupTaskIds || []).length > 0 || !!pendingTaskAction;
    const setupUnprepared = !!task?.setup && !state.setupReceipts?.[task.id];
    const teardownComplete = !!task?.teardown && !!state.teardownReceipts?.[task.id];
    const queueBlockedByStatus = !!task && (task.status === 'running' || task.status === 'review' || task.status === 'interrupted' && task.executor === 'builtin' && !!task.sessionId || task.archived);
    const runBlockedByStatus = !!task && (task.status === 'running' || task.status === 'scheduled' || task.status === 'review' || task.status === 'interrupted' && !(task.executor === 'builtin' && task.sessionId) || task.archived);
    const scheduleBlockedByStatus = !!task && (task.status === 'running' || task.status === 'scheduled' || task.status === 'review' || task.archived);
    $('save-task').disabled = !state.hasWorkspace || taskBusy || !!task && task.status === 'running';
    $('queue-task').disabled = !task || !state.hasWorkspace || taskBusy || queueBlockedByStatus || setupUnprepared || teardownComplete;
    $('run-task').disabled = !task || !state.hasWorkspace || taskBusy || runBlockedByStatus || setupUnprepared || teardownComplete;
    $('schedule-task').disabled = !task || !state.hasWorkspace || taskBusy || scheduleBlockedByStatus || setupUnprepared || teardownComplete;
    const taskActionReason = (action) => {
      if (!state.hasWorkspace) return 'Open a workspace folder before changing or running tasks.';
      if (pendingTaskAction) return `Wait for ${taskActionPendingLabel(pendingTaskAction)} to finish.`;
      if (taskBusy) return activeWorkWaitLabel();
      if (!task) return 'Create a task draft before using this action.';
      if (setupUnprepared) return 'Run and confirm the configured worktree setup before queueing, scheduling or running this task.';
      if (teardownComplete) return 'Run worktree setup again before queueing, scheduling or running this task.';
      if (action === 'save' && task.status === 'running') return 'Wait for this task to finish before changing its configuration.';
      if (action === 'queue' && task.archived) return 'Archived tasks cannot be added to the queue.';
      if (action === 'queue' && task.status === 'running') return 'This task is already running.';
      if (action === 'queue' && task.status === 'review') return 'Approve or reject this task result before queueing it again.';
      if (action === 'queue' && task.status === 'interrupted' && task.executor === 'builtin' && task.sessionId) return 'Resume this saved session from the task card.';
      if (action === 'run' && task.archived) return 'Archived tasks cannot be run.';
      if (action === 'run' && task.status === 'running') return 'This task is already running.';
      if (action === 'run' && task.status === 'scheduled') return 'Unschedule this task before running it now.';
      if (action === 'run' && task.status === 'review') return 'Approve or reject this task result before running it again.';
      if (action === 'run' && task.status === 'interrupted' && !(task.executor === 'builtin' && task.sessionId)) return 'Review the interrupted task on its card before running it again.';
      if (action === 'schedule' && task.archived) return 'Archived tasks cannot be scheduled.';
      if (action === 'schedule' && task.status === 'running') return 'Wait for this task to finish before scheduling it.';
      if (action === 'schedule' && task.status === 'scheduled') return 'This task already has a schedule. Change its schedule from the task card.';
      if (action === 'schedule' && task.status === 'review') return 'Approve or reject this task result before scheduling it again.';
      return '';
    };
    const describeTaskAction = (id, action, available) => {
      const button = $(id), reason = button.disabled ? taskActionReason(action) : '';
      button.title = reason || available;
      button.setAttribute('aria-description', button.title);
    };
    describeTaskAction('save-task', 'save', 'Save the task configuration to the project board.');
    describeTaskAction('queue-task', 'queue', 'Save changes and add this task to the queue.');
    describeTaskAction('run-task', 'run', `Run this task using its configured approval setting · ${runShortcutLabel}`);
    describeTaskAction('schedule-task', 'schedule', 'Save changes and schedule this task for the selected time.');
    const setupActive = !!task && state.activeSetupTaskIds?.includes(task.id);
    for (const id of ['setup-executable', 'setup-args', 'setup-timeout']) $(id).disabled = setupActive;
    for (const id of ['teardown-executable', 'teardown-args', 'teardown-timeout']) $(id).disabled = setupActive;
    $('run-setup').disabled = !task?.setup || task?.worktree?.status !== 'ready' || setupActive || taskBusy;
    $('run-setup').title = !task?.setup ? 'Configure a setup command before running environment setup.' : task?.worktree?.status !== 'ready' ? 'Prepare a ready worktree before running environment setup.' : $('run-setup').disabled ? activeWorkWaitLabel() : 'Save and run the configured environment setup.';
    $('run-setup').setAttribute('aria-description', $('run-setup').title);
    const teardownActive = !!task && state.activeSetupOperations?.[task.id] === 'teardown';
    $('run-teardown').textContent = teardownActive ? 'Stop teardown' : 'Save and run teardown';
    $('run-teardown').disabled = !!pendingTaskAction || (teardownActive ? false : !task?.teardown || task?.worktree?.status !== 'ready' || setupActive || taskBusy);
    $('run-teardown').title = pendingTaskAction ? `Wait for ${taskActionPendingLabel(pendingTaskAction)} to finish.` : teardownActive ? 'Stop the active environment teardown.' : !task?.teardown ? 'Configure a teardown command before running environment teardown.' : task?.worktree?.status !== 'ready' ? 'Prepare a ready worktree before running environment teardown.' : $('run-teardown').disabled ? activeWorkWaitLabel() : 'Save and run the configured environment teardown.';
    $('run-teardown').setAttribute('aria-description', $('run-teardown').title);
    if (task?.teardown && state.teardownReceipts?.[task.id]) { $('run-task').disabled = true; $('queue-task').disabled = true; $('schedule-task').disabled = true; }
    updateTaskWorktreeReceiptNotice();
  }
  function beginTaskEditorAction(command) {
    if (pendingTaskAction) return false;
    pendingTaskAction = command;
    pendingTaskActionId = $('task-id')?.value || state.selectedId || '';
    const active = document.activeElement;
    pendingTaskActionFocusId = active?.id || '';
    pendingTaskActionButtonNodes = active?.tagName === 'BUTTON' ? [...active.childNodes] : null;
    if (active?.tagName === 'BUTTON') active.textContent = ({ updateTaskTemplate: 'Saving…', saveAndQueueTask: 'Adding to queue…', saveAndScheduleTask: 'Scheduling…', saveAndRunTask: 'Preparing…' })[command] || 'Saving…';
    lockTaskEditorControls();
    return true;
  }
  function lockTaskEditorControls() {
    closeTaskDialog.disabled = true;
    const controls = [...(taskEditor?.querySelectorAll('input, select, textarea, button') || []), ...($('save-task') ? [$('save-task')] : [])];
    pendingTaskActionControlStates = controls.map((control) => [control, control.disabled]);
    for (const control of controls) {
      control.disabled = true;
    }
  }
  function taskActionPendingLabel(command) {
    return ({ saveTask: 'the task save', updateTaskTemplate: 'the template save', saveAndQueueTask: 'adding this task to the queue', saveAndScheduleTask: 'scheduling this task', saveAndRunTask: 'preparing this task to run' })[command] || 'the task action';
  }
  function taskActionPendingStatus(command) {
    return ({ saveTask: 'Saving task to the project board…', updateTaskTemplate: 'Saving global task template…', saveAndQueueTask: 'Saving task and adding it to the queue…', saveAndScheduleTask: 'Saving task and schedule…', saveAndRunTask: 'Saving task and preparing the run…' })[command] || 'Saving task changes…';
  }
  function restoreTaskEditorControls() {
    for (const [control, wasDisabled] of pendingTaskActionControlStates || []) if (control.isConnected) control.disabled = wasDisabled;
    pendingTaskActionControlStates = null;
  }
  function finishTaskEditorAction(command, refresh = false) {
    if (pendingTaskAction !== command) return false;
    const editorDetails = refresh && taskConfigDialog.open
      ? [...taskConfigDialog.querySelectorAll('.editor details')].map((details) => [details, details.open])
      : [];
    const actionButton = $(pendingTaskActionFocusId);
    if (actionButton && pendingTaskActionButtonNodes) actionButton.replaceChildren(...pendingTaskActionButtonNodes);
    pendingTaskAction = '';
    pendingTaskActionId = '';
    pendingTaskActionButtonNodes = null;
    closeTaskDialog.disabled = false;
    restoreTaskEditorControls();
    if (refresh) render();
    for (const [details, wasOpen] of editorDetails) if (details.isConnected) details.open = wasOpen;
    if (document.activeElement === document.body && pendingTaskActionFocusId) {
      const target = $(pendingTaskActionFocusId);
      if (target && !target.disabled && target.getClientRects().length) target.focus({ preventScroll: true });
    }
    pendingTaskActionFocusId = '';
    return true;
  }
  function syncModeControls() {
    if ($('executor').value === 'cli') $('mode').value = 'build';
    $('mode').disabled = $('executor').value === 'cli'; $('input-schema').disabled = $('executor').value === 'cli'; $('output-schema').disabled = $('executor').value === 'cli'; $('tool-names').disabled = $('executor').value === 'cli' || !$('tool-restrict').checked || !state.toolChoices.length;
    $('auto-approve-run').disabled = $('executor').value === 'cli';
    $('auto-restart-cli').disabled = $('executor').value !== 'cli' || $('cli-mode').value !== 'detached';
    const readOnly = $('mode').value === 'plan';
    $('edits').disabled = readOnly; $('commands').disabled = readOnly;
    if (readOnly) { $('edits').checked = false; $('commands').checked = false; }
  }
  function renderSkills(selected = [], preserveCurrent = false) {
    if (preserveCurrent) selected = [...$('skills').querySelectorAll('input:checked')].map((input) => input.value);
    const host = $('skills'); host.replaceChildren();
    if (!state.skills.length) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'No workspace skills found. Add skills under .agents/skills or refresh this view.'; host.append(empty); return; }
    for (const skill of state.skills) {
      const label = document.createElement('label'); label.className = 'skill-choice';
      const input = document.createElement('input'); input.type = 'checkbox'; input.value = skill.name; input.checked = selected.includes(skill.name);
      const name = document.createElement('span'); name.textContent = skill.name;
      const desc = document.createElement('small'); desc.textContent = skill.description || 'Workspace skill guidance';
      label.append(input, name, desc); host.append(label);
    }
  }
  function renderSharedSkillPins(references = []) {
    const host = $('shared-skill-pins'); if (!host) return;
    host.replaceChildren();
    if (!references.length) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'No revision-pinned codeiX skills on this task.'; host.append(empty); return; }
    for (const [index, reference] of references.entries()) {
      const label = document.createElement('label'); label.className = 'skill-choice';
      const input = document.createElement('input'); input.type = 'checkbox'; input.value = String(index); input.checked = true;
      const name = document.createElement('span'); name.textContent = reference.name;
      const hash = document.createElement('small'); hash.textContent = `Pinned revision · ${reference.contentHash.slice(0, 12)}`;
      label.append(input, name, hash); host.append(label);
    }
  }
  let taskFilesReturnFocus = null;
  function button(label, command, id, disabled = false, payload = {}) {
    const item = document.createElement('button'); item.type = 'button'; item.textContent = label; item.disabled = disabled;
    if (command === 'approveTaskResult' || command === 'requestTaskChanges') { item.dataset.taskReviewAction = command; item.dataset.taskId = id; if (pendingTaskReviewAction) { item.disabled = true; if (pendingTaskReviewAction.id === id && pendingTaskReviewAction.command === command) { item.textContent = command === 'approveTaskResult' ? 'Approving…' : 'Requesting changes…'; item.title = 'This review action is in progress.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current review action to finish.'; item.setAttribute('aria-description', item.title); } } }
    if (command === 'runTask') { item.dataset.taskRun = 'true'; item.dataset.taskId = id; if (pendingTaskRunId) { item.disabled = true; if (pendingTaskRunId === id) { item.textContent = 'Preparing…'; item.title = 'This task is being prepared for launch.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current task launch to finish.'; item.setAttribute('aria-description', item.title); } } }
    if (command === 'autoResolveTask') {
      item.dataset.taskRecovery = 'true'; item.dataset.taskId = id;
      const progress = state.taskRecoveryProgress?.[id];
      if (progress) { item.disabled = true; item.textContent = `Resolving · ${progress.attempt}/${progress.limit}`; item.title = 'The Resolution Board agents are reporting before the task agent acts. Use Stop task to end recovery.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); }
      else if (pendingTaskRecoveryId) { item.disabled = true; if (pendingTaskRecoveryId === id) { item.textContent = 'Starting board…'; item.title = 'Waiting for Resolution Board approval.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current Resolution Board action to finish.'; item.setAttribute('aria-description', item.title); } }
    }
    if (command === 'queueTask') { item.dataset.taskQueue = 'true'; item.dataset.taskId = id; if (pendingTaskQueueId) { item.disabled = true; if (pendingTaskQueueId === id) { item.textContent = 'Queueing…'; item.title = 'This task is being added to the queue.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current task to be queued.'; item.setAttribute('aria-description', item.title); } } }
    if (command === 'deleteTask') { item.dataset.taskDelete = 'true'; item.dataset.taskId = id; if (pendingTaskDeleteId) { item.disabled = true; if (pendingTaskDeleteId === id) { item.textContent = pendingTaskDeleteRequestId ? 'Confirming…' : 'Deleting…'; item.title = pendingTaskDeleteRequestId ? 'Waiting for deletion confirmation.' : 'Deleting this task from the board.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current task deletion to finish.'; item.setAttribute('aria-description', item.title); } } }
    if (['mergeWorktree', 'closeWorktree', 'publishFactoryDraft'].includes(command)) { item.dataset.taskWorktreeAction = command; item.dataset.taskId = id; if (pendingTaskWorktreeAction) { item.disabled = true; if (pendingTaskWorktreeAction.id === id && pendingTaskWorktreeAction.command === command) { item.textContent = command === 'mergeWorktree' ? 'Merging…' : command === 'closeWorktree' ? 'Closing…' : 'Verifying and preparing…'; item.title = 'This task worktree operation is in progress.'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-description', item.title); } else { item.title = 'Wait for the current worktree operation to finish.'; item.setAttribute('aria-description', item.title); } } }
    if (command === 'pauseTask' || command === 'stopTask') { item.dataset.taskControl = command; item.dataset.taskId = id; const pending = pendingTaskControl?.id === id && pendingTaskControl.command === command; item.disabled = item.disabled || !!pendingTaskControl; if (pendingTaskControl) { item.title = `Wait for the current ${pendingTaskControl.command === 'pauseTask' ? 'pause' : 'stop'} request to finish.`; item.setAttribute('aria-description', item.title); } if (pending) { item.textContent = command === 'pauseTask' ? 'Pausing…' : 'Stopping…'; item.setAttribute('aria-busy', 'true'); } }
    if (item.disabled && taskWorkBusy() && !item.title) { item.title = activeWorkWaitLabel(); item.setAttribute('aria-description', item.title); }
    item.onclick = () => {
      if (command === 'approveTaskResult' || command === 'requestTaskChanges') { if (pendingTaskReviewAction) return; if (taskControlsBusy()) { statusText(activeWorkWaitLabel(), true); return; } pendingTaskReviewAction = { id, command }; item.disabled = true; item.textContent = command === 'approveTaskResult' ? 'Approving…' : 'Requesting changes…'; item.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-review-action]')) control.disabled = true; }
      if (command === 'runTask') { if (pendingTaskRunId) return; pendingTaskRunId = id; item.disabled = true; item.textContent = 'Preparing…'; item.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-run]')) control.disabled = true; }
      if (command === 'autoResolveTask') { if (pendingTaskRecoveryId || (state.recoveringTaskIds || []).length) return; pendingTaskRecoveryId = id; item.disabled = true; item.textContent = 'Starting board…'; item.setAttribute('aria-busy', 'true'); item.title = 'Waiting for Resolution Board approval.'; item.setAttribute('aria-description', item.title); for (const control of document.querySelectorAll('[data-task-recovery]')) control.disabled = true; statusText(`Confirm whether to let the Resolution Board run before up to ${payload.limit || state.taskRecoveryLimit || 3} task recovery attempts…`); }
      if (command === 'queueTask') { if (pendingTaskQueueId) return; pendingTaskQueueId = id; item.disabled = true; item.textContent = 'Queueing…'; item.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-queue]')) control.disabled = true; }
      if (['mergeWorktree', 'closeWorktree', 'publishFactoryDraft'].includes(command)) { if (pendingTaskWorktreeAction) return; pendingTaskWorktreeAction = { id, command, restoreFocus: document.activeElement === item }; item.disabled = true; item.textContent = command === 'mergeWorktree' ? 'Merging…' : command === 'closeWorktree' ? 'Closing…' : 'Verifying and preparing…'; item.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-worktree-action]')) control.disabled = true; }
      if (command === 'pauseTask' || command === 'stopTask') { if (pendingTaskControl) return; pendingTaskControl = { id, command }; item.disabled = true; item.textContent = command === 'pauseTask' ? 'Pausing…' : 'Stopping…'; item.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-control]')) control.disabled = true; }
      if (command === 'suggestTaskResolution') { item.dataset.idleAriaLabel = item.getAttribute('aria-label') || ''; item.dataset.idleAriaDescription = item.getAttribute('aria-description') || ''; item.disabled = true; item.textContent = 'Asking AI…'; item.setAttribute('aria-busy', 'true'); item.setAttribute('aria-label', `Asking the model for a resolution · ${state.tasks.find((task) => task.id === id)?.title || 'task'}`); item.setAttribute('aria-description', 'Drafting a recovery follow-up for review. The task resumes only after you accept it.'); statusText('Asking the configured model for a recovery suggestion…'); }
      if (command === 'listTaskFiles') taskFilesReturnFocus = item;
      post(command, { id, ...payload });
    }; return item;
  }
  function settleTaskControl(task) { if (pendingTaskControl && task?.id === pendingTaskControl.id && task.status !== 'running') { pendingTaskControl = null; return true; } return false; }
  function resetResolutionButtons() {
    for (const item of document.querySelectorAll('button')) {
      if (item.textContent !== 'Asking AI…') continue;
      item.textContent = 'Ask AI to suggest a resolution';
      if (item.dataset.idleAriaLabel) item.setAttribute('aria-label', item.dataset.idleAriaLabel); else item.removeAttribute('aria-label');
      if (item.dataset.idleAriaDescription) item.setAttribute('aria-description', item.dataset.idleAriaDescription); else item.removeAttribute('aria-description');
      delete item.dataset.idleAriaLabel; delete item.dataset.idleAriaDescription; item.removeAttribute('aria-busy');
      item.disabled = taskWorkBusy();
    }
  }
  function resultApprovalDescription(task) {
    const dependents = state.tasks.filter((item) => item.id !== task.id && (item.dependsOn || []).includes(task.id));
    return dependents.length
      ? `Approve this saved result. ${dependents.length} dependent task${dependents.length === 1 ? '' : 's'} will become eligible; none will start automatically.`
      : 'Approve this saved result. No dependent tasks are waiting, and no work will start automatically.';
  }
  function renderTasks({ renderGraph = true, updatedTaskIds = [] } = {}) {
    const host = $('tasks'), updatedIds = new Set(updatedTaskIds), incremental = !renderGraph && updatedIds.size > 0;
    host.tabIndex = 0;
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const focusedCard = focused?.closest?.('.task-card');
    const focusSnapshot = focused ? { taskId: focusedCard?.dataset.taskId || '', isCard: focused === focusedCard, tagName: focused.tagName, id: focused.id || '', className: typeof focused.className === 'string' ? focused.className : '', ariaLabel: focused.getAttribute('aria-label') || '', text: (focused.textContent || '').trim() } : null;
    const restoreTaskListFocus = () => {
      if (!focusSnapshot) return;
      if (!focusSnapshot.taskId) { host.focus({ preventScroll: true }); return; }
      const card = [...host.querySelectorAll('.task-card')].find((item) => item.dataset.taskId === focusSnapshot.taskId);
      if (!card) { host.focus({ preventScroll: true }); return; }
      if (focusSnapshot.isCard) { card.focus({ preventScroll: true }); return; }
      const control = [...card.querySelectorAll('button,a,input,select,textarea,summary,[tabindex]')].find((item) => item.tagName === focusSnapshot.tagName
        && (focusSnapshot.id ? item.id === focusSnapshot.id
          : focusSnapshot.ariaLabel ? item.getAttribute('aria-label') === focusSnapshot.ariaLabel
            : item.className === focusSnapshot.className && (item.textContent || '').trim() === focusSnapshot.text));
      (control && !control.disabled ? control : card).focus({ preventScroll: true });
    };
    if (!incremental) host.replaceChildren();
    const visible = state.tasks.filter((task) => !task.archived);
    if (renderGraph) renderTaskGraph(visible);
    if (!visible.length && taskView !== 'flow') { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'No tasks yet. Create a draft, configure its agent and permissions, then queue it for an explicit run.'; host.append(empty); }
    for (const task of visible) {
      if (incremental && !updatedIds.has(task.id)) continue;
      const card = document.createElement('article'); card.className = 'task-card'; card.tabIndex = -1; card.setAttribute('role', 'listitem'); card.setAttribute('aria-label', `${task.title} · ${taskStatusLabel(task)}`); card.dataset.taskId = task.id; card.dataset.status = task.status;
      const header = document.createElement('div'); header.className = 'task-header';
      const title = document.createElement('button'); title.type = 'button'; title.className = 'task-title'; title.textContent = task.title; title.setAttribute('aria-label', 'Edit ' + task.title); title.onclick = () => requestEditorDiscard(() => { resetFollowupPreviewForTask(task.id); state.selectedId = task.id; setForm(task); renderSkills(task.skillNames); fillTaskTemplates(); showTaskConfiguration(); });
      const badge = document.createElement('span'); badge.className = 'badge task-status-badge'; badge.dataset.status = task.status; badge.textContent = taskStatusLabel(task); const priority = document.createElement('span'); priority.className = 'priority-badge'; priority.dataset.priority = task.priority || 'normal'; priority.textContent = ({ urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' })[task.priority] || 'Normal'; header.append(title, badge, priority);
      const summary = document.createElement('p'); summary.className = 'task-goal'; summary.textContent = task.goal || 'Task goal not written yet.';
      if (task.status === 'review') {
        const review = document.createElement('details'); review.className = 'task-result-review';
        const reviewSummary = document.createElement('summary'); reviewSummary.textContent = 'Review result';
        const result = document.createElement('p'); result.textContent = task.resultSummary || 'The agent result is ready for human review.';
        review.append(reviewSummary, result); card.append(review);
      }
      const meta = document.createElement('p'); meta.className = 'task-meta';
      meta.textContent = [task.agentId || 'Workspace default', task.providerId || 'default', ...(task.modelId ? [task.modelId] : []), ((task.skillNames || []).length + (task.sharedSkillRefs || []).length) + ' skills', task.toolNames == null ? 'all native tools' : task.toolNames.length + ' native tools', task.sessionId ? 'session ' + task.sessionId.slice(0, 10) : 'no session'].join(' · ');
      if (task.usage?.calls) { const usage = document.createElement('p'); usage.className = 'task-meta task-usage'; const total = task.usage.fields?.totalTokens; const tokens = !total?.reports ? 'token usage unreported' : total.tokens === null ? 'token count unavailable' : total.tokens.toLocaleString() + ' tokens'; const elapsed = task.usage.elapsedMs === null ? 'time unavailable' : (task.usage.elapsedMs / 1000).toFixed(1) + ' s'; usage.textContent = `${task.usage.calls} model attempts · ${task.usage.failures} failed · ${task.usage.retries} retries · ${tokens} · ${elapsed}`; card.append(usage); }
      const actions = document.createElement('div'); actions.className = 'actions task-actions';
      actions.append(button('Edit', 'editTask', task.id, state.queueActive));
      if (task.sessionId) actions.append(button('Inspect session', 'inspectTask', task.id));
      if (task.executor === 'builtin' && task.sessionId && !task.archived && task.status !== 'running') { const pending = (state.taskFollowupPendingIds || []).includes(task.id); const suggest = button(pending ? 'Suggesting next steps…' : 'Suggest next steps', 'suggestTaskFollowups', task.id, state.queueActive || pending); suggest.title = pending ? 'A next-step request is already in progress.' : 'Use this task session and its repository facts to create editable follow-up prompt suggestions.'; suggest.onclick = () => requestEditorDiscard(() => { resetFollowupPreviewForTask(task.id); state.selectedId = task.id; setForm(task); renderSkills(task.skillNames); post('suggestTaskFollowups', { id: task.id }); }); actions.append(suggest); }
      if (!task.archived && task.executor === 'builtin' && task.sessionId && ['paused', 'failed', 'interrupted'].includes(task.status)) { const dialog = button('Resolution dialog', 'resolutionDialog', task.id, taskWorkBusy()); dialog.title = 'Discuss this task issue with its configured model. The conversation does not change the task until you explicitly resume it.'; dialog.setAttribute('aria-description', dialog.title); actions.append(dialog); }
      if (task.pendingQuestion && task.status === 'paused') { actions.append(button('Configure run', 'editTask', task.id, taskWorkBusy())); actions.append(button('Answer question', 'answerTask', task.id, taskWorkBusy())); }
      else if (task.status === 'paused') { actions.append(taskRunButton('Resume', task)); if (task.executor === 'builtin' && task.sessionId) { actions.append(button('Ask AI to suggest a resolution', 'suggestTaskResolution', task.id, taskWorkBusy())); actions.append(button('Mark done manually', 'completeTaskManually', task.id, taskWorkBusy())); } }
      else if (task.status === 'interrupted' && task.executor === 'builtin' && task.sessionId) { actions.append(taskRunButton('Resume saved session', task)); actions.append(button('Ask AI to suggest a resolution', 'suggestTaskResolution', task.id, taskWorkBusy())); actions.append(button('Mark done manually', 'completeTaskManually', task.id, taskWorkBusy())); }
      else if (['interrupted', 'cancelled'].includes(task.status)) actions.append(button('Queue fresh retry', 'queueTask', task.id, taskWorkBusy()));
      else if (task.status === 'failed' && task.executor === 'builtin' && task.sessionId) { actions.append(taskRunButton('Resume saved session', task)); actions.append(button('Ask AI to suggest a resolution', 'suggestTaskResolution', task.id, taskWorkBusy())); actions.append(button('Mark done manually', 'completeTaskManually', task.id, taskWorkBusy())); }
      else if (['queued', 'failed'].includes(task.status)) actions.append(taskRunButton(task.status === 'failed' ? 'Retry' : 'Run', task));
      if (task.status === 'review') {
        const reviewActionBusy = taskControlsBusy();
        if (task.executor === 'builtin' && task.sessionId) {
          const requestChanges = button('Request changes', 'requestTaskChanges', task.id, reviewActionBusy);
          const changesDescription = `Enter review feedback; the saved session resumes after that decision. ${taskQueueApprovalGuidance(task)}`;
          requestChanges.title = reviewActionBusy ? activeWorkActionWaitLabel(changesDescription) : changesDescription;
          requestChanges.setAttribute('aria-description', requestChanges.title);
          actions.append(requestChanges);
        }
        const approve = button('Approve result', 'approveTaskResult', task.id, reviewActionBusy);
        const approvalDescription = resultApprovalDescription(task);
        approve.title = reviewActionBusy ? activeWorkActionWaitLabel(approvalDescription) : approvalDescription;
        approve.setAttribute('aria-description', approve.title);
        actions.append(approve);
      }
      if (task.status === 'running') {
        if (task.runOwnerActorId === state.runOwnerId) {
          if (task.executor === 'builtin') actions.append(button('Pause task', 'pauseTask', task.id));
          actions.append(button('Stop task', 'stopTask', task.id));
        } else {
          const recover = button('Mark interrupted', 'recoverRemoteTask', task.id, state.queueActive || (state.activeTaskIds || []).length > 0);
          recover.title = 'Only use after confirming the other VS Code host session has stopped. This does not stop its process or undo its writes.';
          actions.append(recover);
        }
      }
      if (task.executor === 'cli') { const runtime = document.createElement('span'); runtime.className = 'badge'; runtime.textContent = task.cliMode === 'terminal' ? 'CLI · terminal' : 'CLI · detached'; actions.append(runtime); if (task.cliMode === 'terminal' && task.status === 'running' && task.runOwnerActorId === state.runOwnerId) actions.append(button('Show terminal', 'focusCliTask', task.id)); }
      if (!task.worktree) { actions.append(button('Browse files', 'listTaskFiles', task.id)); actions.append(button('Prepare from HEAD', 'prepareWorktree', task.id, state.queueActive, { source: 'head' })); actions.append(button('Fetch origin default', 'prepareWorktree', task.id, state.queueActive, { source: 'origin' })); actions.append(button('Fetch PR head', 'prepareWorktree', task.id, state.queueActive, { source: 'pull-request' })); }
      else if (task.worktree.status === 'ready') {
        actions.append(button('Inspect worktree', 'inspectWorktree', task.id));
        actions.append(button('Open worktree folder', 'revealTaskWorktree', task.id));
        const activeOperation = state.activeSetupOperations?.[task.id];
        if (task.setup) actions.append(button(activeOperation === 'setup' ? 'Stop setup' : 'Run setup', activeOperation === 'setup' ? 'stopWorktreeSetup' : 'runWorktreeSetup', task.id, state.queueActive || !!state.activeTaskId || state.activeSetupTaskIds?.some(id => id !== task.id)));
        if (task.teardown) actions.append(button(activeOperation === 'teardown' ? 'Stop teardown' : 'Run teardown', activeOperation === 'teardown' ? 'stopWorktreeTeardown' : 'runWorktreeTeardown', task.id, state.queueActive || !!state.activeTaskId || state.activeSetupTaskIds?.some(id => id !== task.id)));
        const composeState = state.composeServiceStates?.[task.id];
        if (composeState?.active) {
          const serviceStatus = document.createElement('span'); serviceStatus.className = 'badge'; serviceStatus.textContent = `Compose active · ${composeState.projectName}`; actions.append(serviceStatus);
          actions.append(button('Stop services', 'stopWorktreeCompose', task.id, state.queueActive || !!state.activeTaskId || state.activeSetupTaskIds?.length > 0));
        } else if (composeState?.needsInspection) {
          const serviceStatus = document.createElement('span'); serviceStatus.className = 'badge'; serviceStatus.textContent = 'Compose state needs inspection'; actions.append(serviceStatus);
        }
        actions.append(button('Browse files', 'listTaskFiles', task.id));
        actions.append(button('Show diff', 'showTaskDiff', task.id));
        if (task.status === 'completed') {
          const pullRequest = task.worktree.pullRequest;
          if (pullRequest) actions.append(button(`${pullRequest.isDraft ? 'Open draft PR' : 'Open PR'} #${pullRequest.number}`, 'openFactoryPullRequest', task.id, taskWorktreeActionBusy(task)));
          else {
            const attempt = task.attemptHistory?.find((item) => item.id === task.runAttemptId);
            const approved = task.reviewRequired && attempt?.reviewDecision === 'approved';
            actions.append(button('Create draft PR', 'publishFactoryDraft', task.id, taskWorktreeActionBusy(task) || !approved));
          }
        }
        actions.append(button('Merge branch', 'mergeWorktree', task.id, state.queueActive));
        actions.append(button('Close worktree', 'closeWorktree', task.id, state.queueActive));
        } else { if (task.worktree.status === 'closed') actions.append(button('Browse files', 'listTaskFiles', task.id)); actions.append(button('Worktree ' + task.worktree.status, 'inspectWorktree', task.id)); if (task.worktree.pullRequest) actions.append(button(`${task.worktree.pullRequest.isDraft ? 'Open draft PR' : 'Open PR'} #${task.worktree.pullRequest.number}`, 'openFactoryPullRequest', task.id, taskWorktreeActionBusy(task))); }

      if (task.status !== 'running') {
        const hasDependents = state.tasks.some((item) => item.dependsOn?.includes(task.id));
        const archive = button('Archive', 'archiveTask', task.id, state.queueActive || hasDependents);
        if (hasDependents) archive.title = 'Remove this task as a prerequisite from dependent tasks before archiving it.';
        actions.append(archive);
      }
      if (task.status !== 'running') { const remove = button('Delete', 'deleteTask', task.id, state.queueActive || state.tasks.some((item) => item.dependsOn?.includes(task.id))); remove.onclick = () => { if (!remove.disabled) requestTaskDelete(task); }; actions.append(remove); }
      card.append(header, summary, meta);
      for (const [index, prompt] of (state.taskFollowups?.[task.id] || []).entries()) { const suggestion = document.createElement('div'); suggestion.className = 'task-meta task-followup'; const text = document.createElement('span'); text.textContent = prompt; const draft = button('Create follow-up draft', 'createSuggestedTask', task.id, state.queueActive); draft.dataset.suggestionIndex = String(index); draft.title = `Create a draft attributed to ${taskAgentName(task)} and dependent on “${task.title}”. It will not run automatically.`; draft.setAttribute('aria-label', `Create follow-up draft from ${taskAgentName(task)} for ${task.title}`); draft.onclick = () => post('createSuggestedTask', { id: task.id, index }); suggestion.append(text, draft); card.append(suggestion); }
      if (task.pendingQuestion) { const question = document.createElement('p'); question.className = 'task-question'; question.textContent = 'Agent asks: ' + task.pendingQuestion; card.append(question); }
      if (task.dependsOn?.length) { const edges = document.createElement('p'); edges.className = 'task-meta task-edges'; edges.textContent = 'After: ' + task.dependsOn.map((id) => state.tasks.find((item) => item.id === id)?.title || id).join(' → '); card.append(edges); }
      if (task.worktree) { const baseNote = document.createElement('p'); baseNote.className = 'task-meta task-base-note'; const source = task.worktree.baseSource === 'pull-request' ? `origin PR #${task.worktree.pullRequestNumber}` : task.worktree.baseSource === 'origin' ? task.worktree.baseBranch || 'origin default' : task.worktree.baseBranch || 'HEAD'; baseNote.textContent = `Worktree starts at ${source} · ${task.worktree.baseCommit.slice(0, 12)}${task.worktree.baseChangesExcluded ? ' · uncommitted base changes were excluded' : ''}`; card.append(baseNote); }
      if (task.worktree) {
        const integration = document.createElement('p'); integration.className = 'task-meta task-integration-outcome';
        integration.dataset.status = task.worktree.status;
        const recordedAt = Number.isSafeInteger(task.worktree.mergedAt) ? task.worktree.mergedAt : Number.isSafeInteger(task.worktree.closedAt) ? task.worktree.closedAt : 0;
        const date = recordedAt ? ` · ${new Date(recordedAt).toLocaleString()}` : '';
        integration.textContent = task.worktree.pullRequest
          ? `Draft PR #${task.worktree.pullRequest.number} · ${task.worktree.pullRequest.headSha.slice(0, 12)}${task.worktree.pullRequest.isDraft ? ' · awaiting human review' : ' · no longer draft'}`
          : task.worktree.status === 'merged'
          ? `Integrated · merged${task.worktree.mergeCommit ? ` at ${task.worktree.mergeCommit.slice(0, 12)}` : ''}${date}`
          : task.worktree.status === 'closed'
            ? `Not integrated · worktree closed; branch ${task.worktree.branch} was kept${date}`
            : `Not integrated · worktree ${task.worktree.branch} is ready for review`;
        card.append(integration);
      }
      if (task.setup) {
        const receipt = task.worktree?.setupReceipt;
        const setup = document.createElement('p'); setup.className = 'task-meta';
        setup.textContent = state.activeSetupTaskIds?.includes(task.id) ? 'Environment setup is running…'
          : state.setupReceipts?.[task.id] ? `Environment setup completed for this configuration · ${receipt?.outputBytes || 0} output bytes${receipt?.outputTruncated ? ' · truncated' : ''}.`
            : state.teardownReceipts?.[task.id] ? 'Worktree teardown completed; run environment setup again before continuing this task.'
            : state.setupReceiptRefreshRequired?.[task.id] ? 'Environment setup contract changed; run the reviewed setup again before launch to register shared ports.'
            : receipt ? `Environment setup did not complete successfully · ${receipt.outputBytes} output bytes${receipt.outputTruncated ? ' · truncated' : ''}. Inspect partial worktree changes.`
              : 'Environment setup is required before this task can run.';
        card.append(setup);
        if (receipt?.outputTail) {
          const output = document.createElement('details'); output.className = 'task-setup-output';
          const summary = document.createElement('summary'); summary.textContent = `Setup output · redacted ${new TextEncoder().encode(receipt.outputTail).length} byte tail`;
          const text = document.createElement('pre'); text.textContent = receipt.outputTail;
          output.append(summary, text); card.append(output);
        }
      }
      if (task.teardown) {
        const receipt = task.worktree?.teardownReceipt;
        const teardown = document.createElement('p'); teardown.className = 'task-meta';
        teardown.textContent = state.teardownReceipts?.[task.id] ? `Worktree teardown completed for this configuration · ${receipt?.outputBytes || 0} output bytes${receipt?.outputTruncated ? ' · truncated' : ''}. Run setup again before the agent can continue.` : receipt ? `Worktree teardown did not complete successfully · ${receipt.outputBytes} output bytes${receipt.outputTruncated ? ' · truncated' : ''}. The worktree remains available for retry.` : 'Run teardown before closing, archiving, or deleting this ready worktree.';
        card.append(teardown);
      }
      if (task.dependsOn?.length) {
        const byId = new Map(state.tasks.map((item) => [item.id, item]));
        const prerequisites = task.dependsOn.map((id) => byId.get(id)).filter(Boolean);
        const unresolved = prerequisites.filter((item) => item.status !== 'completed');
        const blocked = unresolved.filter((item) => ['failed', 'cancelled', 'interrupted'].includes(item.status));
        const missingResults = prerequisites.filter((item) => item.status === 'completed' && !item.resultSummary && !item.resultData);
        const readiness = document.createElement('p'); readiness.className = 'task-dependency-status';
        const describePrerequisite = (item) => `${item.title} (${taskStatusLabel(item)})`;
        if (blocked.length) {
          readiness.dataset.state = 'blocked';
          readiness.textContent = 'Blocked by prerequisite: ' + blocked.map((item) => `${describePrerequisite(item)}${item.lastMessage ? ' · ' + item.lastMessage : ''}`).join('; ');
        } else if (unresolved.length) {
          readiness.dataset.state = 'waiting';
          readiness.textContent = 'Waiting for prerequisite: ' + unresolved.map(describePrerequisite).join('; ');
        } else if (missingResults.length) {
          readiness.dataset.state = 'ready';
          readiness.textContent = 'Prerequisites complete; no result summary from: ' + missingResults.map((item) => item.title).join(', ');
        } else {
          readiness.dataset.state = 'ready';
          readiness.textContent = 'Prerequisites complete · ' + prerequisites.length;
        }
        card.append(readiness);
      }
      if (task.lastMessage) { const detail = document.createElement('small'); detail.className = 'task-detail'; detail.textContent = task.lastMessage; card.append(detail); }
      if (task.executor === 'cli' && task.executorReceipt && typeof task.executorReceipt === 'object') {
        const receipt = task.executorReceipt;
        const executable = (String(receipt.executable || 'process').replace(/[\u0000-\u001f\u007f]/g, ' ').split(/[\\/]/).pop() || 'process').slice(0, 100);
        const exitCode = Number.isInteger(receipt.exitCode) ? String(receipt.exitCode) : 'unknown';
        const details = task.cliMode === 'terminal'
          ? ['interactive terminal output was not captured']
          : [`${Number.isSafeInteger(receipt.outputBytes) && receipt.outputBytes >= 0 ? receipt.outputBytes : 0} output bytes${receipt.outputTruncated ? ' · truncated' : ''}`];
        if (receipt.timedOut === true) details.push('timed out');
        if (receipt.cancelled === true) details.push('cancelled');
        const summary = document.createElement('p'); summary.className = 'task-execution-receipt';
        summary.textContent = `CLI ${executable} · exit ${exitCode} · ${details.join(' · ')}`;
        card.append(summary);
      }
      if (Array.isArray(task.attemptHistory) && task.attemptHistory.length) {
        const timeline = document.createElement('details'); timeline.className = 'task-attempt-timeline';
        const heading = document.createElement('summary'); heading.textContent = `Run history · ${task.attemptHistory.length} recent attempt${task.attemptHistory.length === 1 ? '' : 's'}`; timeline.append(heading);
        const list = document.createElement('ol');
        for (const attempt of [...task.attemptHistory].reverse()) {
          const item = document.createElement('li'); item.dataset.status = attempt.status;
          const attemptAgent = attempt.executor === 'cli' ? 'External CLI'
            : state.agents.find(agent => agent.id === attempt.agentId)?.name
              || (attempt.agentId ? `Unavailable · ${attempt.agentId}` : 'Workspace default');
          const party = document.createElement('div'); party.className = 'attempt-party';
          party.append(partyAvatar(attemptAgent, attempt.agentId || `${task.id}:workspace-default`, attempt.executor === 'cli' ? 'cli' : 'agent'));
          const partyName = document.createElement('strong'); partyName.textContent = attemptAgent; party.append(partyName); item.append(party);
          const title = document.createElement('strong');
          const started = Number.isSafeInteger(attempt.startedAt) ? new Date(attempt.startedAt).toLocaleString() : 'Start time unavailable';
          title.textContent = `${taskStatusLabel({ status: attempt.status })} · ${started}${attempt.id === task.runAttemptId ? ' · latest attempt' : ''}`; item.append(title);
          const context = document.createElement('small');
          const reviewLabel = attempt.reviewDecision ? ` · ${attempt.reviewDecision === 'approved' ? 'human approved' : 'changes requested'}${Number.isSafeInteger(attempt.reviewedAt) ? ` · ${new Date(attempt.reviewedAt).toLocaleString()}` : ''}` : '';
          const elapsed = Number.isSafeInteger(attempt.finishedAt) && attempt.finishedAt >= attempt.startedAt ? ` · ${((attempt.finishedAt - attempt.startedAt) / 1000).toFixed(1)} s` : '';
          context.textContent = `${attempt.executor === 'cli' ? 'External CLI' : 'Built-in agent'} · ${attempt.agentId || 'workspace default'} · ${attempt.providerId || 'default'}${attempt.modelId ? ` / ${attempt.modelId}` : ''}${attempt.exitCode !== undefined ? ` · exit ${attempt.exitCode === null ? 'unknown' : attempt.exitCode}` : ''}${elapsed}${reviewLabel}`; item.append(context);
          const attemptSessionId = attempt.sessionId || (attempt.id === task.runAttemptId ? task.sessionId : '');
          if (attemptSessionId) {
            const session = document.createElement('small'); session.textContent = `Session · ${attemptSessionId.slice(0, 12)}${attemptSessionId.length > 12 ? '…' : ''}`;
            session.title = `Saved session reference: ${attemptSessionId}`; item.append(session);
            const openSession = document.createElement('button'); openSession.type = 'button'; openSession.className = 'attempt-session-link';
            openSession.textContent = 'Open session'; openSession.setAttribute('aria-label', `Open saved session for attempt started ${started}`);
            openSession.onclick = () => post('inspectTaskAttempt', { id: task.id, attemptId: attempt.id }); item.append(openSession);
          }
          if (attempt.branch || attempt.baseCommit) { const branch = document.createElement('small'); branch.textContent = `Worktree ${attempt.branch || 'branch unavailable'} · base ${attempt.baseCommit || 'commit unavailable'}`; item.append(branch); }
          if (attempt.summary) { const summary = document.createElement('p'); summary.textContent = attempt.summary; item.append(summary); }
          if (task.verificationRunAttemptId === attempt.id && Array.isArray(task.verificationChecks) && task.verificationChecks.length) {
            const receipt = document.createElement('button'); receipt.type = 'button'; receipt.className = 'attempt-verification-link';
            const checkCount = `${task.verificationChecks.length} check${task.verificationChecks.length === 1 ? '' : 's'}`;
            receipt.textContent = `Open verification receipt · ${checkCount}`;
            receipt.setAttribute('aria-label', `Open verification receipt for attempt ${started}, ${checkCount}`);
            receipt.onclick = () => {
              const evidence = card.querySelector('[data-verification-attempt]');
              if (!evidence) return;
              evidence.open = true; evidence.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); evidence.querySelector('summary')?.focus();
            };
            item.append(receipt);
          }
          list.append(item);
        }
        timeline.append(list); card.append(timeline);
      }
      if (task.resultData) { const structured = document.createElement('pre'); structured.className = 'task-result-summary'; structured.textContent = 'Structured output · ' + JSON.stringify(task.resultData); card.append(structured); }
      if (task.resultSummary) { const result = document.createElement('p'); result.className = 'task-result-summary'; result.textContent = task.resultSummary; card.append(result); }
      if (Array.isArray(task.verificationChecks) && task.verificationChecks.length) {
        const checks = task.verificationChecks;
        const counts = checks.reduce((out, check) => { out[check.status] = (out[check.status] || 0) + 1; return out; }, {});
        const reportBelongsToCurrentAttempt = !!task.runAttemptId && task.verificationRunAttemptId === task.runAttemptId;
        const reportAttemptLabel = reportBelongsToCurrentAttempt ? 'Latest attempt report' : task.runAttemptId ? 'Older attempt report' : 'Saved report · attempt unknown';
        const evidence = document.createElement('details'); evidence.className = 'task-verification';
        evidence.dataset.verificationAttempt = task.verificationRunAttemptId || '';
        const summary = document.createElement('summary');
        const checkCount = (count) => `${count} check${count === 1 ? '' : 's'}`;
        summary.textContent = `${reportAttemptLabel} · ${checkCount(counts.passed || 0)} passed · ${checkCount(counts.failed || 0)} failed · ${checkCount(checks.length)} total`;
        evidence.append(summary);
        const note = document.createElement('small'); note.textContent = 'Reported check state; inspect its receipt and source freshness before treating it as current evidence.'; evidence.append(note);
        const list = document.createElement('ul');
        for (const check of checks) {
          const item = document.createElement('li');
          const title = document.createElement('strong'); title.textContent = `${check.name} · ${check.status}`; item.append(title);
          if (check.reason) { const reason = document.createElement('span'); reason.textContent = ` · ${check.reason}`; item.append(reason); }
          const meta = document.createElement('small');
          const captured = Number.isSafeInteger(check.capturedAt) ? new Date(check.capturedAt).toLocaleString() : 'capture time unavailable';
          meta.textContent = `${check.callId ? `Receipt ${check.callId} · ` : ''}${captured}`; item.append(meta);
          list.append(item);
        }
        evidence.append(list); card.append(evidence);
      }
      renderTaskOutput(card, task.id);
      for (const message of (task.messages || [])) {
        const inbox = document.createElement('section'); inbox.className = 'task-message';
        const parties = document.createElement('div'); parties.className = 'handoff-parties';
        const senderIsLocal = !!state.workspaceIdentityKey && message.senderWorkspaceKey === state.workspaceIdentityKey;
        const senderTask = senderIsLocal ? state.tasks.find((item) => item.id === message.senderTaskId) : null;
        const senderAgent = senderIsLocal ? (state.agents.find((agent) => agent.id === message.senderAgentId)?.name || messageSenderName(message, senderTask)) : messageSenderName(message, senderTask);
        parties.append(partyAvatar(senderAgent, senderTask ? taskAgentKey(senderTask) : message.senderAgentKey || message.senderAgentId || message.senderTaskId, message.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
        const senderProject = message.senderWorkspaceName && message.senderWorkspaceName !== state.workspace ? ` · ${message.senderWorkspaceName}` : '';
        const senderName = document.createElement('span'); senderName.className = 'handoff-party-name'; senderName.textContent = `${senderAgent} · ${message.senderTitle}${senderProject}`; parties.append(senderName);
        const route = document.createElement('span'); route.className = 'handoff-route'; route.textContent = message.kind === 'status_request' ? 'asked' : 'sent to'; parties.append(route);
        parties.append(partyAvatar(taskAgentName(task), taskAgentKey(task)));
        const recipientName = document.createElement('span'); recipientName.className = 'handoff-party-name'; recipientName.textContent = taskAgentName(task); parties.append(recipientName);
        const messageHead = document.createElement('strong'); messageHead.textContent = `${message.kind === 'status_request' ? 'Status request' : 'Handoff'} · ${message.status}`;
        const messageBody = document.createElement('p'); messageBody.textContent = message.text;
        inbox.append(parties, messageHead, messageBody);
        const messageActions = document.createElement('div'); messageActions.className = 'actions';
        if (message.status === 'pending') { messageActions.append(button('Accept for next run', 'acceptTaskMessage', task.id)); messageActions.lastChild.onclick = () => post('acceptTaskMessage', { id: task.id, messageId: message.id }); messageActions.append(button(message.kind === 'status_request' ? 'Accept and provide update' : 'Accept and run task', 'acceptAndRunTaskMessage', task.id)); messageActions.lastChild.onclick = () => post('acceptAndRunTaskMessage', { id: task.id, messageId: message.id }); messageActions.append(button('Dismiss', 'dismissTaskMessage', task.id)); messageActions.lastChild.onclick = () => post('dismissTaskMessage', { id: task.id, messageId: message.id }); }
        if (message.status === 'uncertain') { const note = document.createElement('small'); note.textContent = 'The prior host stopped during delivery; confirm before retrying.'; inbox.append(note); messageActions.append(button(message.kind === 'status_request' ? 'Retry request' : 'Retry handoff', 'retryTaskMessage', task.id)); messageActions.lastChild.onclick = () => post('retryTaskMessage', { id: task.id, messageId: message.id }); messageActions.append(button('Dismiss', 'dismissTaskMessage', task.id)); messageActions.lastChild.onclick = () => post('dismissTaskMessage', { id: task.id, messageId: message.id }); }
        if (messageActions.childElementCount) inbox.append(messageActions);
        card.append(inbox);
      }
      card.append(actions);
      for (const action of card.querySelectorAll('button')) if (!action.hasAttribute('aria-label')) action.setAttribute('aria-label', `${action.textContent.trim()} · ${task.title}`);
      if (incremental) {
        const previous = [...host.children].find((item) => item.dataset?.taskId === task.id);
        if (previous) previous.replaceWith(card); else host.append(card);
      } else host.append(card);
    }
    if (state.activeTaskIds?.length) {
      const current = state.tasks.find((task) => task.id === state.activeTaskId);
      const queuedRemaining = state.tasks.filter((task) => task.status === 'queued' && !task.archived).length;
      $('stop-queue').hidden = !state.queueActive; $('queue-all-pending').disabled = true; $('run-queue').disabled = true; $('run-queue').textContent = `${state.activeTaskIds.length} task${state.activeTaskIds.length === 1 ? '' : 's'} running`; $('pauseTask').hidden = true; $('stopTask').hidden = true;
      const activeSummary = `${state.activeTaskIds.length} task${state.activeTaskIds.length === 1 ? '' : 's'} running${current ? ` · Active: ${current.title}` : ''}${state.queueActive ? ` · Queue active${queuedRemaining ? ` · ${queuedRemaining} queued next` : ' · no queued tasks remain'}; ${mixedQueueApprovalGuidance()}` : ''}`;
      $('run-queue').title = activeSummary; $('run-queue').setAttribute('aria-label', activeSummary); $('queue-readiness').textContent = activeSummary;
    } else {
      const queued = visible.filter((task) => task.status === 'queued' && !task.archived);
      const schemaBlockedIds = new Set(state.queueInputSchemaBlockedIds || []);
      const hasReadyWorktree = (task) => !task.worktree || task.worktree.status === 'ready';
      const runnable = queued.filter((task) => task.dependsOn.every((id) => state.tasks.find((candidate) => candidate.id === id)?.status === 'completed') && !schemaBlockedIds.has(task.id) && hasReadyWorktree(task) && (!task.setup || state.setupReceipts?.[task.id]) && (!task.teardown || !state.teardownReceipts?.[task.id]) && (task.executor !== 'cli' || !!task.worktree));
      const dependencyWaits = { failed: 0, review: 0, answer: 0, other: 0 };
      const taskById = new Map(state.tasks.map((task) => [task.id, task]));
      for (const task of queued) {
        const unresolved = task.dependsOn.map((id) => taskById.get(id)).filter((candidate) => candidate?.status !== 'completed');
        if (unresolved.some((candidate) => ['failed', 'cancelled', 'interrupted'].includes(candidate?.status))) dependencyWaits.failed++;
        else if (unresolved.some((candidate) => candidate?.status === 'review')) dependencyWaits.review++;
        else if (unresolved.some((candidate) => candidate?.status === 'paused' && candidate.pendingQuestion)) dependencyWaits.answer++;
        else if (unresolved.length) dependencyWaits.other++;
      }
      const schemaBlocked = queued.filter((task) => schemaBlockedIds.has(task.id)).length;
      const setupBlocked = queued.filter((task) => task.setup && !state.setupReceipts?.[task.id]).length;
      const teardownBlocked = queued.filter((task) => task.teardown && state.teardownReceipts?.[task.id]).length;
      const worktreeBlocked = queued.filter((task) => !hasReadyWorktree(task) || task.executor === 'cli' && !task.worktree).length;
      const counts = [
        dependencyWaits.failed ? `${dependencyWaits.failed} blocked by failed prerequisites` : '',
        dependencyWaits.review ? `${dependencyWaits.review} waiting for prerequisite review` : '',
        dependencyWaits.answer ? `${dependencyWaits.answer} waiting for a prerequisite answer` : '',
        dependencyWaits.other ? `${dependencyWaits.other} waiting on other prerequisites` : '',
        schemaBlocked ? `${schemaBlocked} with prerequisite results that don't fit their inputs` : '',
        worktreeBlocked ? `${worktreeBlocked} needing worktree preparation` : '',
        setupBlocked ? `${setupBlocked} needing environment setup` : '',
        teardownBlocked ? `${teardownBlocked} needing setup after teardown` : '',
      ].filter(Boolean);
      const detail = state.queueActive
        ? queued.length
          ? `Queue active · ${queued.length} task${queued.length === 1 ? '' : 's'} remain queued${counts.length ? ` · ${counts.join(' · ')}` : ''} · ${mixedQueueApprovalGuidance()}`
          : `Queue active · no queued tasks remain; finishing queue updates. ${mixedQueueApprovalGuidance()}`
        : queued.length ? `${runnable.length} ready to start now${counts.length ? ` · ${counts.join(' · ')}` : ''} · ${mixedQueueApprovalGuidance()}` : 'No queued tasks';
      const pendingDrafts = visible.filter((task) => task.status === 'draft' && !task.archived).length;
      $('queue-all-pending').disabled = !state.hasWorkspace || state.queueActive || !!state.activeTaskId || !!state.launchingTaskId || !!state.workspaceSwitchBusy || (!pendingDrafts && !queued.length);
      $('queue-all-pending').title = !state.hasWorkspace ? 'Open a workspace folder before queueing tasks.' : taskWorkBusy() || !!state.workspaceSwitchBusy ? activeWorkWaitLabel() : !pendingDrafts && !queued.length ? 'No draft or queued tasks match the current board view.' : pendingDrafts ? `Queue all ${pendingDrafts} active draft${pendingDrafts === 1 ? '' : 's'} and run the queue. ${mixedQueueApprovalGuidance()}` : `Run the tasks already in the queue. ${mixedQueueApprovalGuidance()}`;
      $('queue-all-pending').setAttribute('aria-description', $('queue-all-pending').title);
      $('stop-queue').hidden = !state.queueActive; $('run-queue').disabled = state.queueActive || !queued.length; $('run-queue').textContent = state.queueActive ? 'Queue active' : queued.length ? `Run queue · ${queued.length}` : 'Run queued tasks'; $('run-queue').title = detail; $('run-queue').setAttribute('aria-label', state.queueActive ? detail : queued.length ? `Run queued tasks. ${detail}.` : 'Run queued tasks. No tasks are queued.'); $('pauseTask').hidden = true; $('stopTask').hidden = true;
      $('queue-readiness').textContent = detail;
    }
    const stopQueueButton = $('stop-queue'); if (pendingQueueStop) { stopQueueButton.disabled = true; stopQueueButton.textContent = 'Stopping…'; stopQueueButton.setAttribute('aria-busy', 'true'); stopQueueButton.title = 'Stopping active tasks and clearing the remaining queue.'; } else { stopQueueButton.disabled = !state.queueActive; stopQueueButton.textContent = 'Stop queue'; stopQueueButton.removeAttribute('aria-busy'); stopQueueButton.title = 'Stop active tasks and prevent remaining queued tasks from starting.'; }
    for (const id of ['queue-all-pending', 'run-queue']) { const button = $(id); if (!button) continue; if (pendingQueueAction) { button.disabled = true; button.setAttribute('aria-busy', 'true'); button.textContent = pendingQueueAction === 'queueAllPendingAndRun' ? 'Queueing and starting…' : 'Starting queue…'; } else button.removeAttribute('aria-busy'); }
    const parallel = $('parallel-cli'), queuedCli = visible.filter((task) => task.status === 'queued' && task.executor === 'cli').length;
    parallel.checked = state.parallelCli === true; parallel.disabled = state.queueActive || queuedCli < 2;
    parallel.title = state.queueActive ? 'Stop the active queue before changing CLI parallelism.' : queuedCli < 2 ? 'Queue at least two external CLI tasks to enable parallel CLI runs.' : 'Run external CLI tasks concurrently; each needs its own ready prepared worktree.';
    parallel.setAttribute('aria-description', parallel.title);
    const parallelBuiltin = $('parallel-builtin'), queuedBuiltin = visible.filter((task) => task.status === 'queued' && task.executor === 'builtin' && task.worktree?.status === 'ready').length;
    parallelBuiltin.checked = state.parallelBuiltin === true; parallelBuiltin.disabled = state.queueActive || queuedBuiltin < 2;
    parallelBuiltin.title = state.queueActive ? 'Stop the active queue before changing built-in parallelism.' : queuedBuiltin < 2 ? 'Queue at least two built-in tasks with ready worktrees to enable parallel built-in runs.' : 'Run built-in tasks concurrently; each needs its own ready prepared worktree.';
    parallelBuiltin.setAttribute('aria-description', parallelBuiltin.title);
    const parallelLimit = $('parallel-cli-limit');
    parallelLimit.value = String(state.parallelCliLimit || 8);
    parallelLimit.disabled = state.queueActive || !(parallel.checked || parallelBuiltin.checked);
    parallelLimit.title = state.queueActive ? 'Stop the active queue before changing the concurrency limit.' : !(parallel.checked || parallelBuiltin.checked) ? 'Enable parallel CLI or built-in runs before changing the concurrency limit.' : 'Maximum number of external CLI tasks that may run concurrently.';
    parallelLimit.setAttribute('aria-description', parallelLimit.title);
    renderKanban();
    restoreTaskListFocus();
  }
  function syncTaskView() {
    const showKanban = taskView === 'kanban';
    const showQueue = taskView === 'queue';
    const showFlowEmpty = taskView === 'flow' && !state.tasks.some((task) => !task.archived);
    const grouping = kanbanGroupBy === 'agent' ? 'agent' : 'status';
    document.querySelector('main').dataset.taskView = taskView;
    $('kanban-board').hidden = !showKanban;
    const keyboardHelp = document.querySelector('.kanban-keyboard-help');
    if (keyboardHelp) keyboardHelp.hidden = !showKanban;
    $('task-queue-view').hidden = !showQueue;
    document.querySelector('.kanban-toolbar').hidden = !showKanban;
    $('agent-roster').hidden = !showKanban;
    $('local-board-note').hidden = !showKanban;
    $('kanban-first-run').hidden = !showKanban || !state.tasks.some((task) => !task.archived) || state.tasks.some((task) => !task.archived && task.status !== 'draft');
    $('board-title').textContent = showKanban ? `Kanban · grouped by ${grouping}` : showQueue ? 'Task queue' : 'Task flow';
    $('kanban-board').setAttribute('aria-label', `Kanban task board grouped by ${grouping}`);
    $('kanban-board').setAttribute('aria-describedby', 'kanban-keyboard-help');
    $('local-board-note').textContent = grouping === 'agent'
      ? 'Local task Kanban · grouped by owner.'
      : 'Local task Kanban · grouped by lifecycle status.';
    $('flow-view').hidden = showKanban || showQueue;
    const taskListEmpty = $('tasks').querySelector('.empty');
    if (taskListEmpty) taskListEmpty.hidden = showFlowEmpty;
    const boardQueueActions = $('queue-all-pending')?.closest('.actions');
    if (boardQueueActions) boardQueueActions.hidden = showFlowEmpty;
    $('queue-readiness').hidden = showFlowEmpty;
    $('runtime-note').hidden = showFlowEmpty;
    $('queue-view-button').setAttribute('aria-pressed', String(showQueue));
    $('kanban-view-button').setAttribute('aria-pressed', String(showKanban));
    renderTaskQueue();
    $('flow-view-button').setAttribute('aria-pressed', String(taskView === 'flow'));
  }
  function saveTaskView() {
    const saved = vscode.getState?.();
    vscode.setState?.({ ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}), taskView });
  }
  function saveKanbanView() {
    const saved = vscode.getState?.();
    vscode.setState?.({ ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}), permissionScope: selectedPermissionScope, kanbanWorkspaceRoot: state.workspaceRoot || kanbanWorkspaceRoot, kanbanTaskOrderByWorkspace, kanbanColumnWidthsByWorkspace, kanbanFilter, kanbanPriorityFilter, kanbanDueFilter, kanbanLabelFilter, kanbanAgentFilter, kanbanRoleFilter, kanbanGroupBy, kanbanSearch, kanbanSavedViews, kanbanActiveView, kanbanCollapsedLanes, kanbanCollapsedTasks: [...kanbanCollapsedTasks].slice(0, 100), kanbanDetailStates: Object.fromEntries([...kanbanDetailStates].slice(-1000)), agentRosterOpen, agentRosterMode, agentRosterStateFiltersOpen, fleetSavedViews, fleetActiveView: state.fleetActiveView || '' });
  }
  function kanbanColumnWorkspaceRoot() { return state.workspaceRoot || kanbanWorkspaceRoot || ''; }
  function defaultKanbanColumnWidth() {
    const viewportWidth = window.innerWidth || 1024;
    const responsiveWidth = viewportWidth <= 520 ? viewportWidth - 56 : 230;
    return Math.max(KANBAN_COLUMN_WIDTH_MIN, Math.min(KANBAN_COLUMN_WIDTH_MAX, responsiveWidth));
  }
  function boundedKanbanColumnWidth(width) {
    return Math.max(KANBAN_COLUMN_WIDTH_MIN, Math.min(KANBAN_COLUMN_WIDTH_MAX, Math.round(width)));
  }
  function kanbanColumnWidth(laneKey) {
    const root = kanbanColumnWorkspaceRoot();
    return kanbanColumnWidthsByWorkspace[root]?.[laneKey] || defaultKanbanColumnWidth();
  }
  function rememberKanbanColumnWidth(laneKey, width) {
    const root = kanbanColumnWorkspaceRoot();
    if (!root || root.length > 2048 || !isKanbanLaneKey(laneKey)) return;
    if (!kanbanColumnWidthsByWorkspace[root]) kanbanColumnWidthsByWorkspace[root] = {};
    const widths = kanbanColumnWidthsByWorkspace[root];
    delete widths[laneKey]; widths[laneKey] = boundedKanbanColumnWidth(width);
    const laneKeys = Object.keys(widths);
    for (const oldLane of laneKeys.slice(0, Math.max(0, laneKeys.length - 200))) delete widths[oldLane];
    const roots = Object.keys(kanbanColumnWidthsByWorkspace);
    for (const oldRoot of roots.slice(0, Math.max(0, roots.length - 20))) delete kanbanColumnWidthsByWorkspace[oldRoot];
    delete kanbanColumnWidthsByWorkspace[root]; kanbanColumnWidthsByWorkspace[root] = widths;
  }
  function saveKanbanLaneOrder(column, laneKey) {
    const root = state.workspaceRoot || '';
    kanbanTaskOrderByWorkspace[root] ||= {};
    kanbanTaskOrderByWorkspace[root][laneKey] = [...column.querySelectorAll('.kanban-task')].map((item) => item.dataset.taskId);
    for (const oldRoot of Object.keys(kanbanTaskOrderByWorkspace).slice(0, Math.max(0, Object.keys(kanbanTaskOrderByWorkspace).length - 20))) delete kanbanTaskOrderByWorkspace[oldRoot];
    saveKanbanView();
  }
  function moveKanbanTaskWithinLane(taskId, column, lane, direction, focusCard = true) {
    const cards = [...column.querySelectorAll('.kanban-task')].filter((candidate) => candidate.getClientRects().length > 0);
    const index = cards.findIndex((candidate) => candidate.dataset.taskId === taskId), nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= cards.length) {
      statusText(direction > 0 ? `This task is already last in ${lane.title}.` : `This task is already first in ${lane.title}.`);
      return false;
    }
    const card = cards[index];
    if (direction > 0) column.insertBefore(card, cards[nextIndex].nextSibling);
    else column.insertBefore(card, cards[nextIndex]);
    saveKanbanLaneOrder(column, lane.key);
    renderKanban();
    const moved = document.querySelector(`.kanban-task[data-task-id="${CSS.escape(taskId)}"]`);
    if (focusCard) moved?.focus({ preventScroll: true });
    else {
      const controls = [...(moved?.querySelectorAll('.kanban-task-reorder-touch') || [])];
      (controls.find((control) => control.dataset.direction === String(direction) && !control.disabled)
        || controls.find((control) => !control.disabled) || moved)?.focus({ preventScroll: true });
    }
    statusText(`Moved “${card.querySelector('.kanban-task-head strong')?.textContent || 'Task'}” ${direction > 0 ? 'down' : 'up'} to position ${nextIndex + 1} of ${cards.length} in ${lane.title}.`);
    return true;
  }
  function clearKanbanNarrowing() {
    kanbanFilter = 'all'; $('kanban-filter').value = 'all';
    kanbanPriorityFilter = 'all'; $('kanban-priority-filter').value = 'all';
    kanbanDueFilter = 'all'; $('kanban-due-filter').value = 'all';
    kanbanLabelFilter = ''; $('kanban-label-filter').value = '';
    kanbanAgentFilter = ''; $('kanban-agent-filter').value = '';
    kanbanRoleFilter = '';
    kanbanSearch = ''; $('kanban-search').value = '';
    kanbanActiveView = '';
  }
  function showAgentTasks(agentId, filter = 'all') {
    clearKanbanNarrowing();
    kanbanAgentFilter = agentId;
    kanbanFilter = filter; $('kanban-filter').value = filter;
    saveKanbanView(); renderKanban();
    const chip = document.querySelector('.kanban-filter-chip');
    if (chip) chip.focus(); else $('kanban-filter')?.focus();
  }
  function focusTaskOnBoard(taskId, { openDetails = false } = {}) {
    requestAnimationFrame(() => {
      if (taskView === 'flow') {
        const group = state.graphNodes?.get(taskId)?.group;
        if (group) { group.scrollIntoView({ block: 'center', inline: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); group.focus({ preventScroll: true }); }
        return;
      }
      let card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
      let filtersCleared = false;
      if (!card) {
        clearKanbanNarrowing(); saveKanbanView(); renderKanban(); filtersCleared = true;
        card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
      }
      const column = card?.closest('.kanban-column');
      if (column?.classList.contains('is-collapsed')) {
        const laneKey = column.querySelector('.kanban-lane-toggle')?.dataset.laneKey;
        if (laneKey) kanbanCollapsedLanes = kanbanCollapsedLanes.filter((key) => key !== laneKey);
        saveKanbanView(); renderKanban();
        card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
      }
      if (card) {
        card.tabIndex = 0; card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); card.focus({ preventScroll: true });
        if (openDetails) {
          const details = card.querySelector('.kanban-task-details');
          if (details) {
            details.open = true; details.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
            details.querySelector('summary')?.focus({ preventScroll: true });
          }
        }
        if (filtersCleared) statusText('Kanban filters were cleared to show the task you opened.');
      }
    });
  }
  function focusCreatedTask(taskId) {
    if (taskView === 'flow') {
      let group = state.graphNodes?.get(taskId)?.group;
      if (group) { group.scrollIntoView({ block: 'center', inline: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); group.focus({ preventScroll: true }); return; }
      renderTaskGraph(state.tasks.filter((task) => !task.archived));
      group = state.graphNodes?.get(taskId)?.group;
      if (group) { group.scrollIntoView({ block: 'center', inline: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); group.focus({ preventScroll: true }); }
      return;
    }
    let card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
    if (!card || card.closest('.kanban-column')?.dataset.laneKey === 'lost') {
      clearKanbanNarrowing(); saveKanbanView(); renderKanban();
      card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
    }
    const column = card?.closest('.kanban-column');
    if (column?.classList.contains('is-collapsed')) {
      const laneKey = column.querySelector('.kanban-lane-toggle')?.dataset.laneKey;
      if (laneKey) kanbanCollapsedLanes = kanbanCollapsedLanes.filter((key) => key !== laneKey);
      saveKanbanView(); renderKanban();
      card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === taskId);
    }
    if (!card) { focusTaskOnBoard(taskId); return; }
    card.tabIndex = 0;
    card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
  }
  function saveFleetView() {
    const saved = vscode.getState?.();
    vscode.setState?.({ ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}), fleetFilter: state.fleetFilter, fleetMoreFiltersOpen: state.fleetMoreFiltersOpen, fleetAgentFilter: state.fleetAgentFilter, fleetSearch: state.fleetSearch, fleetSavedViews, fleetActiveView: state.fleetActiveView, fleetReturnTask: state.fleetReturnTask, fleetScrollTop: state.fleetScrollTop, deferredAttention });
  }
  function syncSavedKanbanViews() {
    const select = $('kanban-saved-view');
    const shortcuts = $('kanban-saved-view-shortcuts');
    const focusedViewName = shortcuts?.contains(document.activeElement) ? document.activeElement.dataset.savedViewName || '' : '';
    select.replaceChildren(new Option('Custom view', ''));
    shortcuts?.replaceChildren();
    if (shortcuts) shortcuts.hidden = !kanbanSavedViews.length;
    const tasks = state.tasks.filter((task) => !task.archived), taskById = new Map(state.tasks.map((task) => [task.id, task]));
    for (const view of kanbanSavedViews) {
      const count = tasks.filter((task) => matchesKanbanFilter(task, view.filter)
        && (view.priority === 'all' || (task.priority || 'normal') === view.priority)
        && matchesDueFilter(task, view.due || 'all')
        && (!view.label || (task.labels || []).some((label) => label.toLowerCase() === view.label.toLowerCase()))
        && (!view.agent || taskAgentKey(task) === view.agent)
        && (!view.role || taskDelegationRoles(task).some((role) => role.id === view.role))
        && (!view.search || kanbanSearchText(task, taskById).includes(normalizeSearchText(view.search)))).length;
      const taskCount = `${count} task${count === 1 ? '' : 's'}`;
      select.append(new Option(`${view.name} · ${taskCount}`, view.name));
      if (shortcuts) {
        const shortcut = document.createElement('button'); shortcut.type = 'button'; shortcut.className = 'kanban-saved-view-chip';
        shortcut.dataset.savedViewName = view.name; shortcut.textContent = `${view.name} · ${taskCount}`;
        shortcut.setAttribute('aria-label', `Show saved view “${view.name}” with ${taskCount}`);
        shortcut.title = `Show ${taskCount} in saved view “${view.name}”.`;
        shortcut.setAttribute('aria-pressed', String(kanbanActiveView === view.name));
        shortcut.onclick = () => { select.value = view.name; select.dispatchEvent(new Event('change')); };
        shortcuts.append(shortcut);
      }
    }
    select.value = kanbanSavedViews.some((view) => view.name === kanbanActiveView) ? kanbanActiveView : '';
    $('kanban-delete-view').disabled = !select.value;
    $('kanban-export-views').disabled = !kanbanSavedViews.length;
    updateSaveKanbanViewAction();
    if (focusedViewName) [...(shortcuts?.querySelectorAll('[data-saved-view-name]') || [])].find((item) => item.dataset.savedViewName === focusedViewName)?.focus();
  }
  function updateSaveKanbanViewAction() {
    const name = $('kanban-view-name')?.value.trim().toLowerCase() || '';
    const existing = name && kanbanSavedViews.some((view) => view.name.toLowerCase() === name);
    const limitReached = !existing && kanbanSavedViews.length >= 12;
    const save = $('kanban-save-view');
    if (!save) return;
    save.textContent = existing ? 'Update view' : 'Save view';
    save.disabled = !name || limitReached;
    save.title = !name ? 'Enter a name to save this view.' : limitReached ? 'You can save up to 12 views. Delete one before adding another.' : existing ? 'Replace this saved view with the current search, filters and grouping.' : 'Save the current search, filters and grouping as a named view.';
    save.setAttribute('aria-description', save.title);
  }
  function partyAvatar(name, key, kind = 'agent') {
    const label = String(name || (kind === 'human' ? 'You' : 'Agent')).trim() || 'Agent';
    const initials = label.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map(part => [...part][0]).join('').toUpperCase() || 'A';
    let hash = 0;
    for (const char of String(key || label)) hash = ((hash * 31) + char.codePointAt(0)) | 0;
    const avatar = document.createElement('span');
    avatar.className = `party-avatar party-avatar-${kind}`;
    avatar.dataset.partyKind = kind;
    avatar.dataset.tone = String(Math.abs(hash) % 6);
    avatar.textContent = kind === 'human' ? 'Y' : initials;
    avatar.title = `${label}${kind === 'human' ? ' · human reviewer' : kind === 'delegate' ? ' · delegated agent role' : ' · task agent'}`;
    avatar.setAttribute('role', 'img');
    avatar.setAttribute('aria-label', avatar.title);
    return avatar;
  }
  function relativeMessageTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    const seconds = (timestamp - Date.now()) / 1000;
    const units = [['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60]];
    const [unit, duration] = units.find(([, size]) => Math.abs(seconds) >= size) || ['minute', 60];
    return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / duration), unit);
  }
  function taskAgentName(task) {
    if (task.executor === 'cli') {
      const executable = task.cli?.executable;
      if (!executable) return 'External CLI';
      const basename = executable.split(/[\\/]/).pop() || 'External CLI';
      return `${basename} · CLI ${externalCliAgentKey(executable).slice(-6)}`;
    }
    return state.agents.find(agent => agent.id === task.agentId)?.name || (task.agentId ? `Unavailable · ${task.agentId}` : 'Workspace default');
  }
  function taskStatusLabel(task) {
    if (task.status === 'paused' && task.pendingQuestion) return 'Waiting on you';
    if (task.status === 'completed' && task.lastMessage?.startsWith('Marked completed manually by the user.')) return 'Marked done manually';
    return ({ draft: 'Draft', queued: 'Queued', scheduled: 'Scheduled', running: 'Running', paused: 'Paused', review: 'Ready for review', completed: 'Run complete', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' })[task.status] || task.status;
  }
  function kanbanLaneMoveAction(task, laneKey) {
    if (kanbanGroupBy !== 'status' || task.archived || taskControlsBusy() || pendingTaskMove || pendingTaskQueueId || pendingTaskReviewAction || pendingTaskControl) return null;
    if (laneKey === 'backlog' && ['queued', 'scheduled'].includes(task.status)) return { command: 'moveTaskStatus', status: 'draft' };
    if (laneKey === 'ready' && task.status === 'draft') return { command: 'queueTask' };
    if (laneKey === 'ready' && ['failed', 'cancelled', 'interrupted'].includes(task.status)
      && !(task.status === 'interrupted' && task.executor === 'builtin' && task.sessionId)) return { command: 'queueTask' };
    if (laneKey === 'done' && task.status === 'review') return { command: 'approveTaskResult' };
    if (laneKey === 'done' && ['paused', 'failed', 'interrupted'].includes(task.status)
      && task.executor === 'builtin' && task.sessionId) return { command: 'completeTaskManually' };
    if (laneKey === 'attention' && ['draft', 'queued', 'scheduled', 'paused', 'review', 'failed', 'interrupted'].includes(task.status)) {
      return { command: 'moveTaskStatus', status: 'cancelled' };
    }
    return null;
  }
  function requestKanbanStatusMove(task, status) {
    if (pendingTaskMove || taskControlsBusy() || pendingTaskQueueId || pendingTaskReviewAction || pendingTaskControl) {
      statusText(activeWorkWaitLabel(), true); return false;
    }
    pendingTaskMove = { id: task.id, status, restoreFocus: true };
    statusText(`Moving “${task.title}” to ${status === 'draft' ? 'Draft' : 'Cancelled'}…`);
    renderKanban();
    vscode.postMessage({ command: 'moveTaskStatus', id: task.id, status, expectedStatus: task.status, expectedUpdatedAt: task.updatedAt });
    return true;
  }
  function runKanbanLaneMove(task, laneKey) {
    const action = kanbanLaneMoveAction(task, laneKey);
    if (!action || taskWorkBusy() || state.workspaceSwitchBusy || state.teamPlanBusy || (state.activeSetupTaskIds || []).length || pendingTaskWorktreeAction) return false;
    if (action.command === 'moveTaskStatus') return requestKanbanStatusMove(task, action.status);
    const card = [...$('kanban-board').querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === task.id);
    const button = [...(card?.querySelectorAll('[data-task-command]') || [])].find((item) => item.dataset.taskCommand === action.command);
    if (button && !button.disabled) {
      if (action.command === 'completeTaskManually') {
        pendingTaskMove = { id: task.id, status: 'completed', restoreFocus: true };
        statusText(`Moving “${task.title}” to Completed…`);
        button.click(); renderKanban(); return true;
      }
      if (action.command === 'approveTaskResult') statusText(`Moving “${task.title}” to Completed…`);
      button.click(); return true;
    }
    if (action.command === 'queueTask' && !pendingTaskQueueId) {
      pendingTaskQueueId = task.id;
      statusText(`Adding “${task.title}” to the queue…`);
      renderKanban();
      vscode.postMessage({ command: 'queueTask', id: task.id });
      return true;
    }
    return false;
  }
  function taskQueueApprovalGuidance(task) {
    return task?.executor === 'cli'
      ? 'An external CLI launch always requires its own approval.'
      : 'This built-in task follows its configured run-approval setting.';
  }
  function mixedQueueApprovalGuidance() {
    return 'Built-in tasks follow configured auto-approval settings; external CLI queue runs require individual approval. Opted-in one-time recovery restarts follow their saved restart policy.';
  }
  function taskDelegationRoles(task) {
    if (!task?.multiAgent || task.executor === 'cli') return [];
    if (Array.isArray(task.delegatedRoles)) return task.delegatedRoles.map((role) => ({ id: role.id, name: role.title || role.id, available: role.enabled === true }));
    const roles = Array.isArray(state.multiAgentRoles) ? state.multiAgentRoles : [];
    const selected = Array.isArray(task.multiAgentRoles) && task.multiAgentRoles.length
      ? task.multiAgentRoles : roles.filter((role) => role.enabled).map((role) => role.id);
    return [...new Set(selected)].map((id) => {
      const role = roles.find((item) => item.id === id);
      return { id, name: role?.title || id, available: role?.enabled === true };
    });
  }
  function delegatedPartyStack(task) {
    const roles = taskDelegationRoles(task);
    if (!roles.length) return null;
    const parties = document.createElement('span'); parties.className = 'kanban-delegated-parties';
    parties.setAttribute('role', 'group');
    parties.setAttribute('aria-label', `Delegated roles: ${roles.map((role) => `${role.name}${role.available ? '' : ' unavailable'}`).join(', ')}`);
    for (const role of roles.slice(0, 4)) {
      const avatar = partyAvatar(role.name, `delegated-role:${role.id}`, 'delegate');
      avatar.setAttribute('aria-label', `${role.name}${role.available ? '' : ' · unavailable or disabled'} · delegated role`);
      avatar.dataset.available = String(role.available);
      parties.append(avatar);
    }
    if (roles.length > 4) {
      const more = document.createElement('small'); more.textContent = `+${roles.length - 4}`;
      more.setAttribute('aria-label', `${roles.length - 4} more delegated roles`); parties.append(more);
    }
    return parties;
  }
  function renderPlanRoleChoices(host, select, roles, selectedIds, enabled) {
    if (!host || !select) return;
    const selected = new Set(selectedIds);
    const active = host.contains(document.activeElement) && document.activeElement.matches('input[type="checkbox"]') ? document.activeElement : null;
    const previousInputs = [...host.querySelectorAll('input[type="checkbox"]')];
    const focusSnapshot = active ? { roleId: active.dataset.planRoleId || '', index: previousInputs.indexOf(active) } : null;
    const restoreRoleFocus = () => {
      if (!focusSnapshot) return;
      const inputs = [...host.querySelectorAll('input[type="checkbox"]')];
      const target = inputs.find((item) => item.dataset.planRoleId === focusSnapshot.roleId)
        || inputs[Math.min(Math.max(focusSnapshot.index, 0), inputs.length - 1)]
        || host.closest('.team-plan-delegation')?.querySelector('[data-plan-field="multiAgent"]');
      target?.focus({ preventScroll: true });
    };
    host.replaceChildren();
    if (!roles.length) {
      const empty = document.createElement('small'); empty.className = 'role-checklist-empty';
      empty.textContent = 'No delegation roles are configured. Add roles in Multi-Agent settings first.'; host.append(empty); restoreRoleFocus(); return;
    }
    for (const role of roles) {
      let option = [...select.options].find((item) => item.value === role.id);
      if (!option) { option = new Option(role.title || role.id, role.id); select.append(option); }
      option.selected = selected.has(role.id);
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = selected.has(role.id);
      checkbox.disabled = !enabled && !checkbox.checked;
      checkbox.dataset.planRoleId = role.id;
      checkbox.setAttribute('aria-label', `${role.title || role.id}${role.enabled ? '' : ' unavailable or disabled'}`);
      const identity = document.createElement('span'); identity.className = 'role-checklist-identity';
      const name = document.createElement('strong'); name.textContent = role.title || role.id; identity.append(name);
      const description = document.createElement('small');
      description.textContent = role.description || (role.enabled ? 'Configured delegation role' : 'Unavailable or disabled · uncheck to remove it from this plan'); identity.append(description);
      const label = document.createElement('label'); label.className = 'role-checklist-item';
      label.classList.toggle('is-selected', checkbox.checked); label.append(checkbox, identity); host.append(label);
      checkbox.addEventListener('change', () => {
        label.classList.toggle('is-selected', checkbox.checked); option.selected = checkbox.checked;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    restoreRoleFocus();
  }
  function externalCliAgentKey(executable) {
    let hash = 0xcbf29ce484222325n;
    for (const char of String(executable || 'default')) { hash ^= BigInt(char.codePointAt(0)); hash = BigInt.asUintN(64, hash * 0x100000001b3n); }
    return `external-cli:${hash.toString(16).padStart(16, '0')}`;
  }
  function displayAgentIdentity(name, identityKey) {
    const label = String(name || '').trim();
    if (!String(identityKey || '').startsWith('external-cli:')) return label || String(identityKey || 'Agent');
    const suffix = String(identityKey).slice(-6);
    const base = (label || 'External CLI').replace(/ · CLI [a-f0-9]{6}$/i, '');
    return `${base} · CLI ${suffix}`;
  }
  function messageSenderName(message, senderTask) {
    if (senderTask) return taskAgentName(senderTask);
    const configured = state.agents.find((agent) => agent.id === message.senderAgentId)?.name;
    const fallback = message.senderAgentId === 'workspace-default' ? 'Workspace default'
      : message.senderAgentId === 'external-cli' ? 'External CLI'
        : message.senderAgentId || message.senderTitle;
    return displayAgentIdentity(configured || message.senderAgentName || fallback, message.senderAgentKey || message.senderAgentId);
  }
  function taskAgentKey(task) { return task.executor === 'cli' ? externalCliAgentKey(task.cli?.executable) : task.agentId || 'workspace-default'; }
  function formatDueDate(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${value}T00:00:00`));
  }
  function localDateKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  function localDateKeyOffset(days) {
    const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function dueDateState(dueDate, status) {
    if (['completed', 'cancelled'].includes(status)) return 'terminal';
    return dueDate < localDateKey() ? 'overdue' : dueDate === localDateKey() ? 'today' : 'upcoming';
  }
  function taskDueDateLabel(task) {
    const date = formatDueDate(task.dueDate);
    if (['completed', 'cancelled'].includes(task.status)) return `Due date ${date}`;
    const state = dueDateState(task.dueDate, task.status);
    return `${state === 'overdue' ? 'Overdue' : state === 'today' ? 'Due today' : 'Due'}${state === 'today' ? '' : ` ${date}`}`;
  }
  function matchesDueFilter(task, filter) {
    if (filter === 'all') return true;
    if (filter === 'none') return !task.dueDate;
    if (['completed', 'cancelled'].includes(task.status) || !task.dueDate) return false;
    if (filter === 'overdue') return dueDateState(task.dueDate, task.status) === 'overdue';
    if (filter === 'today') return task.dueDate === localDateKey();
    return filter === 'next7' && task.dueDate >= localDateKey() && task.dueDate <= localDateKeyOffset(7);
  }
  function updateTeamPlanGlobalSummary() { const target = $('team-plan-global-summary'); if (!target) return; const template = (state.taskTemplates || []).find(item => item.id === $('team-plan-template')?.value); const nextPlan = template && $('team-plan-apply-template')?.checked ? `Next plan: every task will inherit “${template.name}” settings (agent, model, skills, tools, permissions and verification).` : 'Next plan: tasks will use workspace defaults.'; const currentPlan = state.teamPlan ? ` Current proposal: ${state.teamPlan.templateName ? `generated with “${state.teamPlan.templateName}”.` : 'generated with workspace defaults.'}` : ''; const parallel = [state.parallelBuiltin ? 'parallel built-in tasks on' : 'parallel built-in tasks off', state.parallelCli ? 'parallel CLI tasks on' : 'parallel CLI tasks off', `${state.parallelCliLimit || 2} CLI slots`].join(' · '); target.textContent = `${nextPlan}${currentPlan} Global queue execution: ${parallel}.`; const planSelect = $('team-plan-template'), templateLabel = planSelect?.closest('label'), templateText = [...(templateLabel?.childNodes || [])].find(node => node.nodeType === Node.TEXT_NODE); if (templateText) templateText.nodeValue = 'Template for next plan'; if (planSelect) planSelect.setAttribute('aria-label', 'Global task template for the next team plan'); const apply = $('team-plan-apply-template'), applyLabel = apply?.closest('label'), applyText = [...(applyLabel?.childNodes || [])].find(node => node.nodeType === Node.TEXT_NODE); if (applyText) applyText.nodeValue = ' Apply settings to every task in the next plan'; if (apply) apply.setAttribute('aria-label', 'Apply template settings to every task in the next team plan'); }
  function markTeamPlanDirty() { if (!state.teamPlan) return; if (!state.teamPlanDraftDirty) $('team-plan-status').textContent = 'This proposal has edits. Save to add these tasks as drafts, or create a new plan to replace this proposal.'; state.teamPlanDraftDirty = true; }
  function teamPlanTaskLabel(index) {
    const card = $('team-plan-preview').querySelectorAll('.team-plan-card')[index];
    const title = card?.querySelector('[data-plan-field="title"]')?.value.trim() || `Task ${index + 1}`;
    return `Task ${index + 1} · ${title}`;
  }
  function updateTeamPlanTaskTitle(card) {
    const cards = [...$('team-plan-preview').querySelectorAll('.team-plan-card')];
    const index = cards.indexOf(card);
    if (index < 0) return;
    const title = card.querySelector('[data-plan-field="title"]')?.value.trim() || `Task ${index + 1}`;
    const remove = card.querySelector('.team-plan-remove');
    if (remove) remove.setAttribute('aria-label', `Remove proposed task ${index + 1}: ${title}`);
    for (const dependent of cards) {
      for (const label of dependent.querySelectorAll('[data-plan-dependency]')) {
        if (Number(label.value) !== index) continue;
        const text = label.closest('label')?.querySelector('span');
        if (text) text.textContent = `Task ${index + 1} · ${title}`;
      }
      const dependencies = [...dependent.querySelectorAll('[data-plan-dependency]:checked')].map((input) => Number(input.value));
      const dependencySummary = dependent.querySelector('.team-plan-card-head > .hint');
      if (dependencySummary) dependencySummary.textContent = dependencies.length
        ? `Runs after ${dependencies.map((dependency) => `Task ${dependency + 1} · ${cards[dependency]?.querySelector('[data-plan-field="title"]')?.value.trim() || `Task ${dependency + 1}`}`).join(', ')}`
        : 'Can start independently';
    }
  }
  function updateTeamPlanControls() {
    $('create-team-plan').disabled = !state.hasWorkspace || state.teamPlanBusy || state.queueActive;
    $('create-team-plan').title = !state.hasWorkspace ? 'Open a workspace folder before planning a team.' : state.teamPlanBusy ? 'Wait for the current planning request to finish.' : state.queueActive ? 'Wait for the active task queue to finish before starting a new team plan.' : 'Generate an editable team task proposal; saving adds drafts and does not start agents.';
    $('create-team-plan').setAttribute('aria-description', $('create-team-plan').title);
    $('load-team-specification').disabled = state.teamPlanBusy || state.queueActive;
    $('load-team-specification').title = state.teamPlanBusy ? 'Wait for the current planning request to finish.' : state.queueActive ? 'Wait for the active task queue to finish before loading a new team plan.' : 'Load a project specification as context for the team plan.';
    $('load-team-specification').setAttribute('aria-description', $('load-team-specification').title);
    $('close-team-planner').disabled = state.teamPlanBusy;
    $('close-team-planner').setAttribute('aria-label', 'Close team planning and return to the Board');
    $('close-team-planner').title = state.teamPlanBusy ? 'Wait for the current planning request to finish before closing this panel. You can switch views from the tab bar.' : 'Close team planning and return to the Board.';
    $('close-team-planner').setAttribute('aria-description', $('close-team-planner').title);
    teamPlanSaveButton.hidden = !state.teamPlan;
    teamPlanSaveButton.disabled = !state.teamPlan || state.teamPlanBusy || state.queueActive || (state.activeTaskIds || []).length > 0;
    teamPlanSaveButton.title = state.teamPlanBusy ? 'Wait for the current planning request to finish before saving.' : state.queueActive ? 'Wait for the active task queue to finish before saving these drafts.' : (state.activeTaskIds || []).length > 0 ? 'Wait for active tasks to finish before saving these drafts.' : 'Save these proposed tasks as drafts; no agents will start.';
    teamPlanSaveButton.setAttribute('aria-description', teamPlanSaveButton.title);
  }
  function refreshTeamPlanAgentChoices() {
    if (!state.teamPlan) return;
    for (const card of $('team-plan-preview').querySelectorAll('.team-plan-card')) {
      const task = state.teamPlan.tasks.find((item) => String(item.sourceIndex) === card.dataset.sourceIndex);
      const select = card.querySelector('[data-plan-field="agentId"]');
      if (!task || !select) continue;
      const selectedId = select.value;
      const choices = new Map((state.teamPlanAgents || []).map((agent) => [agent.id, agent]));
      select.replaceChildren();
      const defaultOption = document.createElement('option'); defaultOption.value = ''; defaultOption.textContent = 'Workspace default'; select.append(defaultOption);
      for (const agent of choices.values()) {
        const option = document.createElement('option'); option.value = agent.id; option.textContent = agent.name || agent.id; select.append(option);
      }
      if (selectedId && !choices.has(selectedId)) {
        const unavailable = document.createElement('option'); unavailable.value = selectedId; unavailable.textContent = `Unavailable agent · ${selectedId}`; select.append(unavailable);
      }
      select.value = selectedId;
      task.agentId = selectedId;
      const choice = choices.get(selectedId);
      const displayName = choice?.name || (selectedId ? `Unavailable agent · ${selectedId}` : 'Workspace default');
      const identity = card.querySelector('.team-plan-agent-identity');
      if (identity) {
        identity.replaceChildren(partyAvatar(displayName, choice?.id || selectedId || 'workspace-default'));
        const name = document.createElement('strong'); name.textContent = displayName; identity.append(name);
      }
      const description = card.querySelector('.team-plan-agent-description');
      if (description) description.textContent = selectedId && !choice
        ? 'This assignment is not available in the current workspace catalog. Choose an available agent or explicitly select Workspace default.'
        : choice?.description || 'Uses the configured workspace Coding Agent profile.';
    }
    updateTeamPlanStages();
  }
  function refreshTeamPlanDelegationRoles() {
    if (!state.teamPlan) return;
    const enabledRoles = (state.multiAgentRoles || []).filter((role) => role.enabled);
    for (const card of $('team-plan-preview').querySelectorAll('.team-plan-card')) {
      const task = state.teamPlan.tasks.find((item) => String(item.sourceIndex) === card.dataset.sourceIndex);
      const toggle = card.querySelector('[data-plan-field="multiAgent"]');
      const select = card.querySelector('[data-plan-field="multiAgentRoles"]');
      const roleOptions = card.querySelector('.team-plan-role-options');
      if (!task || !toggle || !select || !roleOptions) continue;
      const selectedIds = new Set([...select.selectedOptions].map((option) => option.value));
      select.replaceChildren();
      const configuredRoles = state.multiAgentRoles || [];
      for (const role of enabledRoles) {
        const option = document.createElement('option'); option.value = role.id; option.textContent = role.title || role.id; option.selected = selectedIds.has(role.id); select.append(option);
      }
      const staleIds = [...selectedIds].filter((id) => !enabledRoles.some((role) => role.id === id));
      for (const id of staleIds) {
        const option = document.createElement('option'); option.value = id; option.textContent = `Unavailable · ${id}`; option.dataset.unavailable = 'true'; option.selected = true; select.append(option);
      }
      toggle.disabled = !enabledRoles.length && !staleIds.length;
      select.disabled = !toggle.checked;
      renderPlanRoleChoices(roleOptions, select, [...enabledRoles, ...staleIds.map((id) => ({ id, title: `Unavailable · ${id}`, enabled: false }))], selectedIds, toggle.checked);
      task.multiAgent = toggle.checked;
      task.multiAgentRoles = toggle.checked ? [...selectedIds] : [];
      const summary = card.querySelector('.team-plan-delegation > summary');
      if (summary) summary.textContent = `Multi-agent delegation · ${toggle.checked ? 'On' : 'Off'}`;
      const identity = card.querySelector('.team-plan-role-identity');
      if (identity) {
        identity.replaceChildren();
        if (toggle.checked) {
          const parties = delegatedPartyStack(task);
          if (parties) identity.append(parties);
          const explanation = document.createElement('small');
          explanation.textContent = staleIds.length ? `${staleIds.length} saved role${staleIds.length === 1 ? '' : 's'} unavailable · remove or replace before saving` : task.multiAgentRoles.length ? `${task.multiAgentRoles.length} selected role${task.multiAgentRoles.length === 1 ? '' : 's'}` : `${enabledRoles.length} enabled role${enabledRoles.length === 1 ? '' : 's'} will be used`;
          identity.append(explanation);
        } else {
          const explanation = document.createElement('small'); explanation.textContent = 'No delegated roles'; identity.append(explanation);
        }
      }
      const help = card.querySelector('.team-plan-delegation > .team-plan-role-help');
      if (help) help.textContent = staleIds.length
        ? 'Workspace role settings changed while this plan was open. Remove unavailable selections or choose currently enabled roles.'
        : enabledRoles.length ? `Check roles to include. Leaving all unchecked uses every enabled role. Delegation follows its task's configured run-approval setting; saving this plan creates drafts only.` : 'No enabled delegation roles are configured in this workspace.';
    }
    updateTeamPlanStages();
  }
  function updateTeamPlanStages() {
    if (!state.teamPlan) return;
    const stages = [];
    state.teamPlan.tasks.forEach((task, index) => { stages[index] = task.dependsOnIndexes.length ? 1 + Math.max(...task.dependsOnIndexes.map((dependency) => stages[dependency])) : 0; });
    const stageCount = stages.length ? Math.max(...stages) + 1 : 0;
    const readyTogether = stages.filter((stage) => stage === 0).length;
    const summary = $('team-plan-preview').querySelector('.team-plan-summary');
    const assignmentCounts = new Map();
    const delegationCounts = new Map();
    const planCards = [...$('team-plan-preview').querySelectorAll('.team-plan-card')];
    for (const card of planCards) {
      const agentId = card.querySelector('[data-plan-field="agentId"]')?.value || '';
      const ownerId = agentId || 'workspace-default';
      const agentName = agentId ? state.teamPlanAgents.find((agent) => agent.id === agentId)?.name || `Unavailable · ${agentId}` : 'Workspace default';
      const assignment = assignmentCounts.get(ownerId) || { id: ownerId, name: agentName, count: 0 };
      assignment.count++;
      assignmentCounts.set(ownerId, assignment);
      const delegationToggle = card.querySelector('[data-plan-field="multiAgent"]');
      if (delegationToggle?.checked) {
        const roleSelect = card.querySelector('[data-plan-field="multiAgentRoles"]');
        const selected = [...(roleSelect?.selectedOptions || [])].map((option) => option.value);
        const roleIds = selected.length ? selected : (state.multiAgentRoles || []).filter((role) => role.enabled).map((role) => role.id);
        for (const roleId of roleIds) {
          const role = (state.multiAgentRoles || []).find((item) => item.id === roleId && item.enabled);
          if (role) delegationCounts.set(roleId, (delegationCounts.get(roleId) || 0) + 1);
        }
      }
    }
    const reviewGates = planCards.filter((card) => card.querySelector('[data-plan-field="reviewRequired"]')?.checked).length;
    if (summary) summary.textContent = `${state.teamPlan.tasks.length} proposed drafts · ${readyTogether} independent · ${stageCount} dependency stage${stageCount === 1 ? '' : 's'} · ${state.teamPlan.model}`;
    const ownershipStrip = $('team-plan-preview').querySelector('.team-plan-ownership-summary');
    if (ownershipStrip) {
      ownershipStrip.replaceChildren();
      for (const { id, name, count } of assignmentCounts.values()) {
        const chip = document.createElement('span'); chip.className = 'team-plan-owner-chip'; chip.setAttribute('role', 'listitem');
        chip.append(partyAvatar(name, id));
        const label = document.createElement('span'); label.textContent = `${name} · ${count} task${count === 1 ? '' : 's'}`; chip.append(label);
        ownershipStrip.append(chip);
      }
      for (const [id, count] of delegationCounts) {
        const role = (state.multiAgentRoles || []).find((item) => item.id === id);
        const chip = document.createElement('span'); chip.className = 'team-plan-owner-chip team-plan-role-chip'; chip.setAttribute('role', 'listitem');
        chip.append(partyAvatar(role?.title || id, `delegated-role:${id}`, 'delegate'));
        const label = document.createElement('span'); label.textContent = `${role?.title || id} · ${count} configured task${count === 1 ? '' : 's'}`; chip.append(label);
        ownershipStrip.append(chip);
      }
      const gates = document.createElement('span'); gates.className = 'team-plan-owner-chip team-plan-gate-chip'; gates.setAttribute('role', 'listitem');
      gates.textContent = `${reviewGates} human review gate${reviewGates === 1 ? '' : 's'}`; ownershipStrip.append(gates);
    }
    const stageStrip = $('team-plan-preview').querySelector('.team-plan-stage-summary');
    if (stageStrip) {
      stageStrip.replaceChildren();
      for (let stage = 0; stage < stageCount; stage++) {
        const chip = document.createElement('span'); chip.className = 'team-plan-stage-chip'; chip.dataset.ready = String(stage === 0);
        const count = stages.filter((item) => item === stage).length;
        chip.textContent = stage === 0 ? `Stage ${stage + 1} · ${count} ready together` : `Stage ${stage + 1} · ${count} after prerequisites`;
        stageStrip.append(chip);
      }
    }
    $('team-plan-preview').querySelectorAll('.team-plan-card').forEach((card, index) => { card.dataset.stage = String(stages[index]); const badge = card.querySelector('.team-plan-card-head .badge'); if (badge) badge.textContent = `Task ${index + 1} · Stage ${stages[index] + 1}`; });
  }
  function captureTeamPlanEdits() {
    if (!state.teamPlan) return;
    for (const [index, card] of [...$('team-plan-preview').querySelectorAll('.team-plan-card')].entries()) {
      const sourceIndex = card.dataset.sourceIndex;
      const task = state.teamPlan.tasks.find((item, taskIndex) => String(item.sourceIndex ?? taskIndex) === sourceIndex) || state.teamPlan.tasks[index];
      if (!task) continue;
      task.title = card.querySelector('[data-plan-field="title"]')?.value || '';
      task.goal = card.querySelector('[data-plan-field="goal"]')?.value || '';
      task.agentId = card.querySelector('[data-plan-field="agentId"]')?.value || '';
      task.multiAgent = card.querySelector('[data-plan-field="multiAgent"]')?.checked === true;
      task.multiAgentRoles = task.multiAgent ? [...(card.querySelector('[data-plan-field="multiAgentRoles"]')?.selectedOptions || [])].map((option) => option.value) : [];
      task.reviewRequired = card.querySelector('[data-plan-field="reviewRequired"]')?.checked === true;
      task.dependsOnIndexes = [...card.querySelectorAll('[data-plan-dependency]')].filter((input) => input.checked).map((input) => Number(input.value));
    }
  }
  function renderTeamPlan() {
    const host = $('team-plan-preview');
    host.replaceChildren();
    if (!state.teamPlan) { updateTeamPlanControls(); return; }
    const heading = document.createElement('h3'); heading.textContent = state.teamPlan.title;
    const note = document.createElement('p'); note.className = 'hint team-plan-summary';
    if (state.teamPlan.audit) {
      const audit = document.createElement('details'); audit.className = 'team-plan-audit';
      const summary = document.createElement('summary'); summary.textContent = 'Planning completeness review'; audit.append(summary);
      const coverage = document.createElement('p'); coverage.className = 'hint'; coverage.textContent = state.teamPlan.audit.coverage || 'The final plan incorporates the completeness review.'; audit.append(coverage);
      for (const [label, key] of [['Gaps checked', 'gaps'], ['Risks checked', 'risks'], ['Questions to resolve', 'questionsForHuman'], ['Refinements', 'improvements']]) {
        const values = state.teamPlan.audit[key]; if (!Array.isArray(values) || !values.length) continue;
        const group = document.createElement('div'); group.className = 'team-plan-audit-group';
        const title = document.createElement('strong'); title.textContent = label; group.append(title);
        const list = document.createElement('ul'); for (const value of values) { const item = document.createElement('li'); item.textContent = String(value); list.append(item); } group.append(list); audit.append(group);
      }
      host.append(heading, audit);
    } else host.append(heading);
    const ownershipStrip = document.createElement('div'); ownershipStrip.className = 'team-plan-ownership-summary'; ownershipStrip.setAttribute('role', 'list'); ownershipStrip.setAttribute('aria-label', 'Agent assignments and human review gates');
    const stageStrip = document.createElement('div'); stageStrip.className = 'team-plan-stage-summary'; stageStrip.setAttribute('role', 'list'); stageStrip.setAttribute('aria-label', 'Dependency stages');
    const executionNote = document.createElement('p'); executionNote.className = 'hint team-plan-execution-note'; const defaults = state.teamPlan.defaults; executionNote.textContent = `Review each task rationale, instruction, assignment and prerequisite before saving. ${state.teamPlan.templateName ? `Global template “${state.teamPlan.templateName}” settings apply to all drafts.` : 'Workspace settings apply by default.'} Global queue: ${state.parallelBuiltin ? 'parallel built-in' : 'sequential built-in'}, ${state.parallelCli ? `parallel CLI (${state.parallelCliLimit || 2} slots)` : 'sequential CLI'}. Saving adds drafts only; actual runs still require task approval and ready worktrees.`;
    host.append(note, ownershipStrip, stageStrip, executionNote);
    if (state.teamPlan.templateName && state.teamPlan.defaults) { const details = document.createElement('details'); details.className = 'team-plan-inherited-settings'; const summary = document.createElement('summary'); summary.textContent = `Global defaults · ${state.teamPlan.templateName}`; details.append(summary); const settings = state.teamPlan.defaults; const list = document.createElement('ul'); const entries = [['Agent default', settings.agentId || 'Workspace default'], ['Priority', settings.priority], ['Provider and model', `${settings.providerId || 'default'}${settings.modelId ? ` · ${settings.modelId}` : ''}`], ['Mode', settings.mode], ['Workspace edits', settings.edits ? 'allowed' : 'off'], ['Approved commands', settings.commands ? 'allowed' : 'off'], ['Skills', [...(settings.skillNames || []), ...(settings.sharedSkillRefs || []).map(item => item.name)].join(', ') || 'none'], ['Native tools', settings.toolNames === null ? 'all host-available' : (settings.toolNames || []).join(', ') || 'none'], ['Verification checks', String((settings.verificationCommands || []).length)], ['Timeout', settings.maxRunSeconds ? `${settings.maxRunSeconds}s` : 'global default'], ['Rate-limit resume', settings.resumeOnRateLimit ? 'on' : 'off'], ['Human review gate', settings.reviewRequired ? 'on' : 'off']]; for (const [label, value] of entries) { const item = document.createElement('li'); item.textContent = `${label}: ${value}`; list.append(item); } details.append(list); host.append(details); }
    const names = new Map(state.teamPlanAgents.map(agent => [agent.id, agent.name]));
    state.teamPlan.tasks.forEach((task, index) => {
      const card = document.createElement('article'); card.className = 'team-plan-card'; card.dataset.stage = '0'; card.dataset.sourceIndex = String(task.sourceIndex ?? index);
      const top = document.createElement('div'); top.className = 'team-plan-card-head';
      const number = document.createElement('span'); number.className = 'badge'; number.textContent = `Task ${index + 1}`; top.append(number);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'team-plan-remove'; remove.textContent = 'Remove'; remove.setAttribute('aria-label', `Remove proposed task ${index + 1}: ${task.title}`); remove.disabled = state.teamPlan.tasks.length <= 2;
      remove.onclick = () => {
        if (state.teamPlan.tasks.length <= 2) return;
        markTeamPlanDirty();
        captureTeamPlanEdits();
        state.teamPlan.tasks = state.teamPlan.tasks.filter((_, taskIndex) => taskIndex !== index).map((item) => ({ ...item, dependsOnIndexes: item.dependsOnIndexes.filter((dependency) => dependency !== index).map((dependency) => dependency > index ? dependency - 1 : dependency) }));
        renderTeamPlan();
        const nextCard = $('team-plan-preview').querySelectorAll('.team-plan-card')[Math.min(index, state.teamPlan.tasks.length - 1)];
        (nextCard?.querySelector('.team-plan-remove:not(:disabled)') || nextCard?.querySelector('[data-plan-field="title"]') || teamPlanSaveButton)?.focus({ preventScroll: true });
      };
      top.append(remove);
      if (task.rationale) { const rationale = document.createElement('p'); rationale.className = 'team-plan-rationale'; rationale.textContent = task.rationale; rationale.setAttribute('aria-label', 'Why this task is separate'); card.append(rationale); }
      const dependencies = document.createElement('span'); dependencies.className = 'hint';
      dependencies.textContent = task.dependsOnIndexes.length ? `Runs after ${task.dependsOnIndexes.map(teamPlanTaskLabel).join(', ')}` : 'Can start independently';
      top.append(dependencies); card.append(top);
      const dependencyGroup = document.createElement('fieldset'); dependencyGroup.className = 'team-plan-dependencies';
      const dependencyLegend = document.createElement('legend'); dependencyLegend.textContent = 'Run after'; dependencyGroup.append(dependencyLegend);
      if (!index) { const none = document.createElement('small'); none.className = 'hint'; none.textContent = 'No earlier tasks to wait for.'; dependencyGroup.append(none); }
      for (let dependency = 0; dependency < index; dependency++) {
        const label = document.createElement('label'); label.className = 'team-plan-dependency-option';
        const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = String(dependency); checkbox.checked = task.dependsOnIndexes.includes(dependency); checkbox.dataset.planDependency = String(index);
        const text = document.createElement('span'); text.textContent = `Task ${dependency + 1} · ${state.teamPlan.tasks[dependency].title}`;
        checkbox.addEventListener('change', () => {
          state.teamPlan.tasks[index].dependsOnIndexes = [...dependencyGroup.querySelectorAll('input:checked')].map((item) => Number(item.value));
          dependencies.textContent = state.teamPlan.tasks[index].dependsOnIndexes.length ? `Runs after ${state.teamPlan.tasks[index].dependsOnIndexes.map(teamPlanTaskLabel).join(', ')}` : 'Can start independently';
          updateTeamPlanStages();
        });
        label.append(checkbox, text); dependencyGroup.append(label);
      }
      card.append(dependencyGroup);
      const titleLabel = document.createElement('label'); titleLabel.textContent = 'Task title';
      const title = document.createElement('input'); title.type = 'text'; title.maxLength = 120; title.value = task.title; title.dataset.planField = 'title'; title.dataset.index = String(index); titleLabel.append(title); card.append(titleLabel);
      const agentLabel = document.createElement('label'); agentLabel.textContent = 'Workspace agent';
      const agent = document.createElement('select'); agent.dataset.planField = 'agentId'; agent.dataset.index = String(index);
      const defaultOption = document.createElement('option'); defaultOption.value = ''; defaultOption.textContent = 'Workspace default'; agent.append(defaultOption);
      for (const choice of state.teamPlanAgents) { const option = document.createElement('option'); option.value = choice.id; option.textContent = choice.name; option.selected = choice.id === task.agentId; agent.append(option); }
      if (task.agentId && !names.has(task.agentId)) {
        const unavailable = document.createElement('option'); unavailable.value = task.agentId; unavailable.textContent = `Unavailable agent · ${task.agentId}`; unavailable.selected = true;
        agent.append(unavailable); agent.value = task.agentId;
      }
      const identity = document.createElement('span'); identity.className = 'team-plan-agent-identity';
      const description = document.createElement('small'); description.className = 'hint team-plan-agent-description'; description.setAttribute('aria-live', 'polite');
      const updateAgentIdentity = () => {
        const choice = state.teamPlanAgents.find((item) => item.id === agent.value);
        const unavailable = !!agent.value && !choice;
        const displayName = choice?.name || (unavailable ? `Unavailable agent · ${agent.value}` : 'Workspace default');
        identity.replaceChildren(partyAvatar(displayName, choice?.id || agent.value || 'workspace-default'));
        const name = document.createElement('strong'); name.textContent = displayName; identity.append(name);
        description.textContent = unavailable ? 'This assignment is not available in the current workspace catalog. Choose an available agent or explicitly select Workspace default.' : choice?.description || 'Uses the configured workspace Coding Agent profile.';
      };
      agent.addEventListener('change', updateAgentIdentity); updateAgentIdentity();
      agentLabel.append(agent, identity, description); card.append(agentLabel);
      const delegation = document.createElement('details'); delegation.className = 'team-plan-delegation';
      const delegationSummary = document.createElement('summary'); delegationSummary.textContent = `Multi-agent delegation · ${task.multiAgent ? 'On' : 'Off'}`;
      delegation.append(delegationSummary);
      const enabledRoles = (state.multiAgentRoles || []).filter((role) => role.enabled);
      const delegationToggleLabel = document.createElement('label'); delegationToggleLabel.className = 'check';
      const delegationToggle = document.createElement('input'); delegationToggle.type = 'checkbox'; delegationToggle.checked = task.multiAgent === true; delegationToggle.disabled = !enabledRoles.length; delegationToggle.dataset.planField = 'multiAgent'; delegationToggle.dataset.index = String(index);
      const delegationToggleText = document.createElement('span'); delegationToggleText.textContent = 'Use configured delegation roles';
      delegationToggleLabel.append(delegationToggle, delegationToggleText); delegation.append(delegationToggleLabel);
      const roleLabel = document.createElement('fieldset'); roleLabel.className = 'team-plan-role-fieldset';
      const roleLegend = document.createElement('legend'); roleLegend.textContent = 'Delegation roles'; roleLabel.append(roleLegend);
      const roleOptions = document.createElement('div'); roleOptions.className = 'role-checklist team-plan-role-options'; roleLabel.append(roleOptions);
      const roleSelect = document.createElement('select'); roleSelect.multiple = true; roleSelect.hidden = true; roleSelect.dataset.planField = 'multiAgentRoles'; roleSelect.dataset.index = String(index);
      const staleRoles = (task.multiAgentRoles || []).filter((id) => !enabledRoles.some((role) => role.id === id));
      for (const role of enabledRoles) { const option = new Option(role.title || role.id, role.id, false, (task.multiAgentRoles || []).includes(role.id)); roleSelect.append(option); }
      for (const id of staleRoles) { const option = new Option(`Unavailable · ${id}`, id, false, true); option.dataset.unavailable = 'true'; roleSelect.append(option); }
      roleLabel.append(roleSelect); delegation.append(roleLabel);
      const roleIdentity = document.createElement('span'); roleIdentity.className = 'team-plan-role-identity';
      delegation.append(roleIdentity);
      const roleHelp = document.createElement('small'); roleHelp.className = 'hint team-plan-role-help';
      roleHelp.textContent = enabledRoles.length ? `Check roles to include. Leaving all unchecked uses every enabled role. Delegation follows its task's configured run-approval setting; saving creates drafts only.` : 'No enabled delegation roles are configured in this workspace.';
      delegation.append(roleHelp);
      const updateDelegation = () => {
        task.multiAgent = delegationToggle.checked;
        task.multiAgentRoles = delegationToggle.checked ? [...roleSelect.selectedOptions].map((option) => option.value) : [];
        const currentlyEnabledRoles = (state.multiAgentRoles || []).filter((role) => role.enabled);
        roleSelect.disabled = !delegationToggle.checked || !currentlyEnabledRoles.length;
        delegationToggle.disabled = !currentlyEnabledRoles.length && !task.multiAgentRoles.length;
        delegationSummary.textContent = `Multi-agent delegation · ${delegationToggle.checked ? 'On' : 'Off'}`;
        roleIdentity.replaceChildren();
        if (delegationToggle.checked) {
          const parties = delegatedPartyStack(task);
          if (parties) roleIdentity.append(parties);
          const unavailableCount = task.multiAgentRoles.filter((id) => !currentlyEnabledRoles.some((role) => role.id === id)).length;
          const explanation = document.createElement('small'); explanation.textContent = unavailableCount ? `${unavailableCount} role${unavailableCount === 1 ? '' : 's'} unavailable · remove or replace` : task.multiAgentRoles.length ? `${task.multiAgentRoles.length} selected role${task.multiAgentRoles.length === 1 ? '' : 's'}` : `${currentlyEnabledRoles.length} enabled role${currentlyEnabledRoles.length === 1 ? '' : 's'} will be used`;
          roleIdentity.append(explanation);
        } else {
          const explanation = document.createElement('small'); explanation.textContent = 'No delegated roles'; roleIdentity.append(explanation);
        }
        const unavailableCount = task.multiAgentRoles.filter((id) => !(state.multiAgentRoles || []).some((role) => role.id === id && role.enabled)).length;
        roleHelp.textContent = unavailableCount ? 'Workspace role settings changed while this plan was open. Uncheck unavailable roles or choose currently enabled roles.'
          : currentlyEnabledRoles.length ? `Check roles to include. Leaving all unchecked uses every enabled role. Delegation follows its task's configured run-approval setting; saving creates drafts only.` : 'No enabled delegation roles are configured in this workspace.';
        const selectedRoleIds = [...roleSelect.selectedOptions].map((option) => option.value);
        renderPlanRoleChoices(roleOptions, roleSelect, [...currentlyEnabledRoles, ...selectedRoleIds.filter((id) => !currentlyEnabledRoles.some((role) => role.id === id)).map((id) => ({ id, title: `Unavailable · ${id}`, enabled: false }))], selectedRoleIds, delegationToggle.checked);
        updateTeamPlanStages();
      };
      delegationToggle.addEventListener('change', updateDelegation); roleSelect.addEventListener('change', updateDelegation);
      renderPlanRoleChoices(roleOptions, roleSelect, [...enabledRoles, ...staleRoles.map((id) => ({ id, title: `Unavailable · ${id}`, enabled: false }))], new Set(task.multiAgentRoles || []), delegationToggle.checked);
      updateDelegation();
      card.append(delegation);
      const reviewLabel = document.createElement('label'); reviewLabel.className = 'team-plan-review-label';
      const review = document.createElement('input'); review.type = 'checkbox'; review.checked = task.reviewRequired === true; review.dataset.planField = 'reviewRequired'; review.dataset.index = String(index);
      const reviewText = document.createElement('span'); reviewText.textContent = 'Require human review before dependents run';
      reviewLabel.append(review, reviewText); card.append(reviewLabel);
      const goalLabel = document.createElement('label'); goalLabel.textContent = 'Agent instructions';
      const goal = document.createElement('textarea'); goal.rows = 4; goal.maxLength = 2400; goal.value = task.goal; goal.dataset.planField = 'goal'; goal.dataset.index = String(index); goalLabel.append(goal); card.append(goalLabel);
      host.append(card);
    });
    const saveActions = document.createElement('div'); saveActions.className = 'actions team-plan-final-actions';
    saveActions.append(teamPlanSaveButton); host.append(saveActions);
    updateTeamPlanStages();
    updateTeamPlanControls();
  }
  function humanAttentionReasons(task) {
    const hasUncertainDelivery = Number(task.pendingUncertainHandoffs) > 0 || Number(task.pendingUncertainStatusRequests) > 0
      || (task.messages || []).some((message) => message.status === 'uncertain' && ['handoff', 'status_request'].includes(message.kind));
    const pendingHandoffCount = Array.isArray(task.messages)
      ? task.messages.filter((message) => message.kind !== 'status_request' && message.status === 'pending').length
      : Math.max(0, Number(task.pendingHandoffs || 0) - Number(task.pendingUncertainHandoffs || 0));
    const hasPendingHandoff = pendingHandoffCount > 0;
    const hasStatusRequest = (task.messages || []).some((message) => message.kind === 'status_request' && message.status === 'pending')
      || (!Array.isArray(task.messages) && Number(task.pendingStatusRequests) > Number(task.pendingUncertainStatusRequests || 0));
    const reasons = [];
    if (task.status === 'paused' && task.pendingQuestion) reasons.push('Answer agent question');
    if (task.resolutionBoard?.status === 'needs_input') reasons.push('Review Resolution Board input');
    if (hasUncertainDelivery) reasons.push('Confirm uncertain delivery');
    if (hasStatusRequest) reasons.push('Review status request');
    if (hasPendingHandoff) reasons.push(`Review handoff${pendingHandoffCount === 1 ? '' : 's'}`);
    if (task.status === 'review') reasons.push('Review result');
    if (task.status === 'failed') reasons.push('Inspect failed run');
    if (task.status === 'interrupted') reasons.push('Inspect interrupted run');
    if (task.status === 'cancelled') reasons.push('Review cancelled task');
    if (!['completed', 'cancelled'].includes(task.status) && task.dueDate && task.dueDate < localDateKey()) reasons.push('Overdue');
    return reasons;
  }
  function humanAttentionReason(task) { return humanAttentionReasons(task)[0] || ''; }
  function needsKanbanAttentionLane(task) {
    return humanAttentionReasons(task).some((reason) => !['Review result', 'Overdue'].includes(reason));
  }
  function activeWorkWaitLabel() {
    const recoveringId = (state.recoveringTaskIds || []).find((id) => !state.activeTaskIds?.includes(id) && state.activeTaskId !== id);
    if (recoveringId) {
      const task = state.tasks.find((item) => item.id === recoveringId);
      const progress = state.taskRecoveryProgress?.[recoveringId];
      return `Unavailable while agent recovery${progress?.attempt ? ` attempt ${progress.attempt} of ${progress.limit}` : ''}${task ? ` for “${task.title}”` : ''} is in progress.`;
    }
    const launchingTask = state.tasks.find((task) => task.id === state.launchingTaskId);
    if (launchingTask) return `Unavailable while “${launchingTask.title}” is being prepared for launch and approval.`;
    if (state.launchingTaskId) return 'Unavailable while a task is being prepared for launch and approval.';
    if (pendingTaskWorktreeAction) {
      const task = state.tasks.find((item) => item.id === pendingTaskWorktreeAction.id);
      const operation = pendingTaskWorktreeAction.command === 'mergeWorktree' ? 'branch merge' : pendingTaskWorktreeAction.command === 'publishFactoryDraft' ? 'factory verification and draft PR publication' : 'worktree close';
      return `Unavailable while the ${operation}${task ? ` for “${task.title}”` : ''} is in progress.`;
    }
    const setupIds = state.activeSetupTaskIds || [];
    if (setupIds.length) {
      const setupTasks = setupIds.map((id) => state.tasks.find((task) => task.id === id)?.title).filter(Boolean).slice(0, 2);
      return setupTasks.length ? `Unavailable while environment setup for ${setupTasks.map((title) => `“${title}”`).join(' and ')} is running.` : 'Unavailable while environment setup is running.';
    }
    if (state.teamPlanBusy) return 'Unavailable while the team plan is being prepared.';
    const activeIds = [...new Set([...(state.activeTaskIds || []), state.activeTaskId].filter(Boolean))];
    const titles = activeIds.map((id) => state.tasks.find((task) => task.id === id)?.title).filter(Boolean).slice(0, 2);
    if (titles.length) return `Unavailable while ${titles.join(' and ')} ${titles.length === 1 ? 'is' : 'are'} running.`;
    if (state.queueActive) return 'Unavailable while the task queue is active and waiting for run approval or the next available task.';
    if (state.workspaceSwitchBusy) return 'Unavailable while task, setup, planning or canvas-save work is in progress.';
    return 'Unavailable while task work is running.';
  }
  function activeWorkActionWaitLabel(action) {
    return `${activeWorkWaitLabel()} When available: ${action}`;
  }
  function taskWorkBusy() {
    return !!(state.queueActive || state.activeTaskId || state.launchingTaskId || (state.activeTaskIds || []).length || (state.recoveringTaskIds || []).length || (state.factoryPublishingTaskIds || []).length || pendingTaskRecoveryId || pendingTaskMove);
  }
  function taskControlsBusy() {
    return taskWorkBusy() || !!state.workspaceSwitchBusy || !!state.teamPlanBusy
      || (state.activeSetupTaskIds || []).length > 0 || !!pendingTaskWorktreeAction;
  }
  function restoreWorktreeActionFocus(id, command, shouldRestore) {
    if (!shouldRestore || !['kanban', 'queue'].includes(taskView) || document.activeElement !== document.body) return;
    const card = [...document.querySelectorAll(taskView === 'queue' ? '.task-queue-row' : '.kanban-task')].find((item) => item.dataset.taskId === id);
    const action = [...(card?.querySelectorAll('[data-task-worktree-action]') || [])].find((item) => item.dataset.taskWorktreeAction === command && !item.disabled && item.getClientRects().length);
    (action || card)?.focus({ preventScroll: true });
  }
  function restoreTaskDeleteFocus(snapshot, deleted) {
    if (!snapshot?.restoreFocus || document.activeElement !== document.body) return;
    if (snapshot.isRow) {
      const rows = [...taskQueueView.querySelectorAll('.task-queue-row')];
      const row = rows.find((item) => item.dataset.taskId === snapshot.taskId);
      const target = deleted ? rows[Math.min(snapshot.index, rows.length - 1)] : row || rows[Math.min(snapshot.index, rows.length - 1)] || taskQueueView.querySelector('.task-queue-empty button') || taskQueueView;
      target?.focus({ preventScroll: true }); return;
    }
    if (taskView !== 'kanban') return;
    const host = $('kanban-board');
    if (!deleted) {
      const card = [...host.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === snapshot.id);
      const remove = card?.querySelector('[data-task-delete]');
      (remove && !remove.disabled ? remove : card || host).focus({ preventScroll: true });
      return;
    }
    const lane = [...host.querySelectorAll('.kanban-column')].find((item) => item.dataset.laneKey === snapshot.laneKey);
    const cards = [...(lane?.querySelectorAll('.kanban-task') || [])];
    (cards[Math.min(snapshot.index, cards.length - 1)] || lane?.querySelector('.kanban-lane-toggle') || host).focus({ preventScroll: true });
  }
  function taskRunBlockedReason(task) {
    const byId = new Map((state.tasks || []).map((item) => [item.id, item]));
    for (const id of task.dependsOn || []) {
      const prerequisite = byId.get(id);
      if (!prerequisite) return 'Refresh the board: a prerequisite task is missing.';
      if (prerequisite.status !== 'completed') return `Waiting for “${prerequisite.title}” to complete; current state is ${taskStatusLabel(prerequisite)}.`;
    }
    if ((state.queueInputSchemaBlockedIds || []).includes(task.id)) return 'Completed prerequisite results do not match this task’s input schema. Review those results, then adjust this task’s schema or rerun a prerequisite with a matching output.';
    if (task.worktree && task.worktree.status !== 'ready') return `The worktree is ${task.worktree.status || 'not ready'}; prepare a ready worktree before starting this task.`;
    if (task.setup && !task.worktree) return 'Prepare a ready worktree before running environment setup for this task.';
    if (task.setup && !state.setupReceipts?.[task.id]) return state.activeSetupTaskIds?.includes(task.id)
      ? 'Environment setup is running; wait for its result before starting this task.'
      : 'Environment setup must complete before this task can start.';
    return '';
  }
  function taskRunBlockerLabel(task) {
    const reason = taskRunBlockedReason(task);
    if (!reason) return '';
    if (reason.includes('input schema')) return 'Input mismatch';
    if (reason.startsWith('The worktree') || reason.startsWith('Prepare a ready worktree')) return 'Worktree';
    if (reason.startsWith('Environment setup')) return 'Setup';
    return 'Prerequisite';
  }
  function taskRunLaunchDescription(task) {
    if (task.executor === 'cli' && !task.worktree) return `Starting first asks for approval to prepare a clean dedicated worktree. The CLI starts only if preparation succeeds. ${taskQueueApprovalGuidance(task)}`;
    if (task.executor === 'cli') return `Starting launches the configured external CLI in its prepared worktree. ${taskQueueApprovalGuidance(task)}`;
    if (task.status === 'failed' && !task.sessionId) return `Retrying starts a fresh Coding Agent session because the failed run did not save a session. ${taskQueueApprovalGuidance(task)}`;
    if (task.sessionId && ['paused', 'failed', 'interrupted'].includes(task.status)) return `Starting resumes the saved Coding Agent session. ${taskQueueApprovalGuidance(task)}`;
    return `Starting creates a new Coding Agent session. ${taskQueueApprovalGuidance(task)}`;
  }
  function taskRunButton(label, task) {
    const prerequisite = taskRunBlockedReason(task);
    const setupBusy = (state.activeSetupTaskIds || []).length > 0;
    const busy = taskWorkBusy() || !!state.workspaceSwitchBusy || !!state.teamPlanBusy || setupBusy;
    const explanation = prerequisite || (busy ? activeWorkWaitLabel() : taskRunLaunchDescription(task));
    const action = button(label, 'runTask', task.id, busy || !!prerequisite);
    action.title = explanation;
    action.setAttribute('aria-description', explanation);
    return action;
  }
  function taskNavigationBusy(taskOrWorkspaceRoot) {
    const workspaceRoot = typeof taskOrWorkspaceRoot === 'string' ? taskOrWorkspaceRoot : taskOrWorkspaceRoot?.workspaceRoot;
    return !!state.workspaceSwitchBusy && workspaceRoot !== state.workspaceRoot;
  }
  function taskWorktreeActionBusy(task) {
    return taskWorkBusy() || !!state.workspaceSwitchBusy || !!state.teamPlanBusy
      || (state.activeSetupTaskIds || []).length > 0 || !!pendingTaskWorktreeAction || (state.factoryPublishingTaskIds || []).length > 0
      || taskNavigationBusy(task);
  }
  function updateLaunchingTaskNotice() {
    const notice = $('launching-task-notice');
    if (!notice) return;
    const task = state.tasks.find((item) => item.id === state.launchingTaskId);
    notice.hidden = !state.launchingTaskId;
    notice.textContent = state.launchingTaskId
      ? `Preparing “${task?.title || 'task'}” for launch and approval. Other task actions are paused until this step finishes.`
      : '';
  }
  function needsHumanAttention(task) { return !!humanAttentionReason(task); }
  function fleetAttentionKey(task) { return JSON.stringify([task.workspaceRoot, task.id]); }
  function isFleetAttentionDeferred(task) { return Number(deferredAttention[fleetAttentionKey(task)]) > Date.now(); }
  function fleetNextAction(reason, task) {
    return ({
      'Answer agent question': 'Answer the question to continue the saved session.',
      'Confirm uncertain delivery': 'The agent may already have received this accepted message. Confirm to retry it on the next explicit run; that run still needs approval.',
      'Review handoff': 'Read the message, then accept it only when you want the recipient to run.',
      'Review status request': 'Review the request, accept it, then explicitly run the task to provide an update.',
      'Review result': 'Inspect the saved result, then approve it or request changes.',
      'Review cancelled task': `Review the saved task state, then queue a fresh retry if needed. Queueing does not start it. ${taskQueueApprovalGuidance(task)}`,
      Overdue: 'Update the due date or close the task when its work is complete.',
    })[reason] || (reason === 'Inspect failed run'
      ? task?.executor === 'builtin' && task.sessionId ? `Inspect the failure, then resume the saved session. ${taskQueueApprovalGuidance(task)}` : `Inspect the failure, then queue a fresh retry. ${taskQueueApprovalGuidance(task)}`
      : reason === 'Inspect interrupted run'
        ? task?.executor === 'builtin' && task.sessionId ? `Inspect the interruption, then resume the saved session. ${taskQueueApprovalGuidance(task)}` : `Inspect the interruption, then queue a fresh retry. ${taskQueueApprovalGuidance(task)}`
        : reason.startsWith('Review handoff') ? 'Read the message, then accept it only when you want the recipient to run.' : 'Open the task to inspect its current state.');
  }
  function fleetQueueWaitLabel() {
    if (!state.queueActive) return '';
    const activeIds = [...new Set([...(state.activeTaskIds || []), state.activeTaskId].filter(Boolean))];
    const active = activeIds.map((id) => state.fleet.find((task) => task.id === id && task.workspaceRoot === state.workspaceRoot)?.title).filter(Boolean).slice(0, 2);
    return active.length ? `Unavailable while ${active.join(' and ')} ${active.length === 1 ? 'is' : 'are'} running in the queue.` : 'Unavailable while the task queue is running.';
  }
  function fleetPrimaryAction(task) {
    const reason = humanAttentionReason(task);
    if (reason === 'Confirm uncertain delivery') return 'Review message';
    if (reason === 'Review status request') return 'Review request';
    if (reason.startsWith('Review handoff')) return 'Review handoff';
    return ({
      'Answer agent question': 'Answer question',
      'Review result': 'Review result',
      'Inspect failed run': 'Inspect failed run',
      'Inspect interrupted run': 'Inspect interrupted run',
      'Review cancelled task': 'Review cancelled task',
      Overdue: 'Review due date',
    })[reason] || 'Open task';
  }
  function fleetAgentKey(task) { return JSON.stringify([task.workspaceRoot, task.agentKey || (task.executor === 'cli' ? externalCliAgentKey(task.agentName) : task.agentId || 'workspace-default')]); }
  function compareFleetTasks(a, b) {
    const rank = (task) => {
      const reason = humanAttentionReason(task);
      if (reason === 'Answer agent question') return 0;
      if (Number(task.pendingUncertainHandoffs) + Number(task.pendingUncertainStatusRequests) > 0) return 1;
      if (Number(task.pendingStatusRequests) > 0) return 2;
      if (Number(task.pendingHandoffs) > 0) return 3;
      if (reason === 'Review result') return 4;
      if (reason === 'Inspect failed run') return 5;
      if (reason === 'Inspect interrupted run') return 6;
      if (reason === 'Review cancelled task') return 7;
      if (reason === 'Overdue') return 8;
      return 10 + ({ running: 0, queued: 1, scheduled: 2, draft: 3, paused: 4, completed: 5 }[task.status] ?? 6);
    };
    const urgency = (task) => ({ urgent: 0, high: 1, normal: 2, low: 3 }[task.priority] ?? 2);
    return rank(a) - rank(b) || urgency(a) - urgency(b)
      || (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31')
      || (b.updatedAt || 0) - (a.updatedAt || 0);
  }
  function matchesKanbanFilter(task, filter) {
    if (filter === 'attention') return needsHumanAttention(task);
    if (filter === 'active') return ['running', 'paused'].includes(task.status);
    if (filter === 'review') return task.status === 'review';
    if (filter === 'draft') return task.status === 'draft';
    if (filter === 'queued') return ['queued', 'scheduled'].includes(task.status);
    if (filter === 'ready') return ['draft', 'queued', 'scheduled'].includes(task.status);
    if (filter === 'done') return task.status === 'completed';
    return true;
  }
  function normalizeSearchText(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase();
  }
  function kanbanSearchText(task, taskById) {
    const sourceTask = task.createdByTaskId ? taskById.get(task.createdByTaskId) : null;
    const messageContext = (task.messages || []).flatMap((message) => [
      message.senderAgentName, message.senderAgentId, message.senderAgentKey, message.senderTaskId, message.senderTitle, message.senderWorkspaceName,
      message.kind, message.status, message.text,
    ]).concat((task.comments || []).flatMap((comment) => [comment.senderAgentName, comment.senderTitle, comment.text]));
    const delegationRoles = taskDelegationRoles(task).flatMap((role) => [role.name, role.id]);
    return normalizeSearchText([task.title, task.goal, task.lastMessage, task.status, task.priority, task.dueDate,
      taskAgentName(task), taskAgentKey(task), task.createdByAgentName, task.createdByAgentKey,
      task.worktree?.branch, task.worktree?.baseBranch, task.worktree?.mergeCommit,
      sourceTask?.title, sourceTask?.goal, sourceTask ? taskAgentName(sourceTask) : '',
      ...(task.labels || []), ...delegationRoles, ...messageContext].filter(Boolean).join(' '));
  }
  function renderAgentRoster(tasks, agentOptions) {
    const host = $('agent-roster-list');
    if (!host) return;
    const countNoun = (count, singular, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;
    const workload = $('agent-workload-summary');
    const focusedRosterKey = host.contains(document.activeElement) ? document.activeElement.dataset.rosterFocusKey || '' : '';
    const focusedWorkloadKey = workload?.contains(document.activeElement) ? document.activeElement.dataset.rosterWorkloadKey || '' : '';
    const setRosterFocusKey = (element, key) => { element.dataset.rosterFocusKey = key; return element; };
    if (workload) {
      const groups = [
        { label: 'Active', filter: 'active', count: tasks.filter((task) => ['running', 'paused'].includes(task.status)).length },
        { label: 'Needs you', filter: 'attention', count: tasks.filter((task) => needsHumanAttention(task)).length },
        { label: 'Review', filter: 'review', count: tasks.filter((task) => task.status === 'review').length },
        { label: 'Drafts', filter: 'draft', count: tasks.filter((task) => task.status === 'draft').length, kind: 'draft' },
        { label: 'Queued / scheduled', filter: 'queued', count: tasks.filter((task) => ['queued', 'scheduled'].includes(task.status)).length, kind: 'queued or scheduled' },
        { label: 'Completed', filter: 'done', count: tasks.filter((task) => task.status === 'completed').length },
      ];
      workload.replaceChildren();
      for (const group of groups) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'agent-workload-filter';
        button.dataset.rosterWorkloadKey = group.filter;
        button.textContent = `${group.label} · ${group.count}`;
        button.setAttribute('aria-label', `Show ${countNoun(group.count, 'task')} on the board matching ${group.label.toLowerCase()}`);
        button.title = `Clear other board filters and show ${countNoun(group.count, 'task')} matching ${group.label.toLowerCase()}.`;
        button.setAttribute('aria-description', button.title);
        button.setAttribute('aria-pressed', String(kanbanFilter === group.filter && !kanbanActiveView));
        button.disabled = group.count === 0;
        button.onclick = () => {
          clearKanbanNarrowing();
          kanbanFilter = group.filter; $('kanban-filter').value = group.filter; saveKanbanView(); renderKanban();
          document.querySelector('.kanban-filter-chip')?.focus();
          if (!document.querySelector('.kanban-filter-chip')) $('kanban-filter')?.focus();
        };
        workload.append(button);
      }
      if (focusedWorkloadKey) {
        const replacement = [...workload.querySelectorAll('[data-roster-workload-key]')].find((item) => item.dataset.rosterWorkloadKey === focusedWorkloadKey);
        if (replacement && !replacement.disabled) replacement.focus();
        else $('agent-roster-summary')?.focus();
      }
    }
    const sentByAgent = state.sentMessageHistoryByAgent || Object.create(null);
    const emptySentHistory = { pending: 0, uncertain: 0, accepted: 0, delivered: 0, dismissed: 0, recent: [] };
    const sentHistoryFor = (agentKey) => sentByAgent[JSON.stringify([state.workspaceIdentityKey || '', agentKey])] || emptySentHistory;
    host.replaceChildren();
    const roster = new Map([
      ['workspace-default', { id: 'workspace-default', name: 'Workspace default', type: 'Workspace default', description: 'Uses the configured workspace Coding Agent profile.' }],
      ...state.agents.map((agent) => [agent.id, { id: agent.id, name: agent.name, type: 'Built-in Coding Agent', description: agent.description || 'Configured workspace agent.' }]),
    ]);
    for (const task of tasks) {
      const id = taskAgentKey(task);
      if (roster.has(id)) continue;
      roster.set(id, task.executor === 'cli'
        ? { id, name: taskAgentName(task), type: 'External CLI', description: 'Configured executable; runs with its host permissions.' }
        : { id, name: taskAgentName(task), type: 'Unavailable identity', description: 'This saved owner is not in the current workspace agent catalog.' });
    }
    for (const history of Object.values(sentByAgent)) {
      if (history.workspaceKey !== state.workspaceIdentityKey) continue;
      const id = history.agentKey;
      if (typeof id !== 'string' || !id) continue;
      if (roster.has(id)) continue;
      if (id === 'human-reviewer') {
        roster.set(id, { id, name: 'You', type: 'Human reviewer', description: 'Human-authored handoffs and status requests in this workspace.' });
        continue;
      }
      const recordedName = displayAgentIdentity(history.recent[0]?.senderAgentName || id, id);
      roster.set(id, { id, name: recordedName, type: 'Historical sender', description: 'Recorded in this workspace message history; no current task assignment.' });
    }
    const entries = [...roster.values()].map((agent) => {
      const owned = tasks.filter((task) => taskAgentKey(task) === agent.id);
      const inboxMessages = owned.flatMap((task) => task.messages || []).filter((message) => ['pending', 'uncertain'].includes(message.status));
      return { ...agent, total: owned.length, ownedTasks: owned, running: owned.filter((task) => task.status === 'running').length,
        runningTasks: owned.filter((task) => task.status === 'running'),
        active: owned.filter((task) => ['running', 'paused'].includes(task.status)).length,
        drafts: owned.filter((task) => task.status === 'draft').length,
        queued: owned.filter((task) => ['queued', 'scheduled'].includes(task.status)).length,
        paused: owned.filter((task) => task.status === 'paused' && !task.pendingQuestion).length,
        pausedForHuman: owned.filter((task) => task.status === 'paused' && !!task.pendingQuestion).length,
        review: owned.filter((task) => task.status === 'review').length,
        attention: owned.filter((task) => ['failed', 'cancelled', 'interrupted'].includes(task.status) || needsHumanAttention(task)).length,
        inboxHandoffs: inboxMessages.filter((message) => message.kind !== 'status_request').length,
        inboxStatusRequests: inboxMessages.filter((message) => message.kind === 'status_request').length,
        sentMessageHistory: sentHistoryFor(agent.id),
        completed: owned.filter((task) => task.status === 'completed').length };
    }).sort((a, b) => b.attention - a.attention || b.running - a.running || b.total - a.total || a.name.localeCompare(b.name));
    const running = entries.reduce((sum, item) => sum + item.running, 0);
    const attention = entries.reduce((sum, item) => sum + item.attention, 0);
    const identityCount = `${entries.length} ${entries.length === 1 ? 'identity' : 'identities'}`;
    const runningTaskCount = `${running} task${running === 1 ? '' : 's'} running`;
    const attentionTaskCount = `${attention} task${attention === 1 ? '' : 's'} ${attention === 1 ? 'needs' : 'need'} you`;
    $('agent-roster-summary').textContent = `Team map · ${identityCount} · ${runningTaskCount} · ${attentionTaskCount}`;
    $('agent-roster-summary').title = 'Configured workspace agents and task owners. Running and attention totals count saved tasks, not active subagents or agent capacity.';
    const identityGroups = new Map();
    for (const agent of entries) {
      const card = document.createElement('article'); card.className = 'agent-roster-card';
      card.dataset.agentId = agent.id; card.tabIndex = -1;
      card.dataset.running = String(agent.runningTasks.length > 0);
      card.setAttribute('aria-label', `${agent.name}, ${agent.type}`);
      const sent = agent.sentMessageHistory;
      const stateLabels = [
        { count: agent.running, label: 'Running' }, { count: agent.pausedForHuman, label: 'Waiting for you' },
        { count: agent.attention, label: 'Needs attention' }, { count: agent.review, label: 'Ready for review' },
        { count: agent.queued, label: 'Queued' }, { count: agent.paused, label: 'Paused' },
        { count: agent.drafts, label: 'Drafts' }, { count: agent.completed, label: 'Completed' },
      ].filter((item) => item.count > 0).slice(0, 2);
      const sentTotal = sent.pending + sent.uncertain + sent.accepted + sent.delivered + sent.dismissed;
      const currentState = stateLabels.map((item) => `${item.label} · ${item.count}`).join(', ') || (sentTotal ? `No current tasks · ${countNoun(sentTotal, 'message')}` : 'No assigned tasks');
      const outgoingSummary = `${countNoun(sent.pending + sent.uncertain, 'message')} awaiting recipient action or confirmation, ${countNoun(sent.accepted, 'accepted message')}, ${countNoun(sent.delivered, 'delivered message')}, ${countNoun(sent.dismissed, 'dismissed message')}`;
      const runningCount = `${countNoun(agent.running, 'task')} running`;
      const queuedCount = `${countNoun(agent.queued, 'task')} queued or scheduled`;
      const pausedForHumanCount = `${countNoun(agent.pausedForHuman, 'task')} paused for a human`;
      const pausedCount = `${countNoun(agent.paused, 'other task')} paused`;
      const reviewCount = `${countNoun(agent.review, 'task')} ready for human review`;
      const attentionCount = `${countNoun(agent.attention, 'task')} ${agent.attention === 1 ? 'needs' : 'need'} attention`;
      const completedCount = countNoun(agent.completed, 'completed task');
      card.setAttribute('aria-description', `${countNoun(agent.total, 'saved task')}. Current task state: ${currentState}. ${runningCount}, ${queuedCount}, ${pausedForHumanCount}, ${pausedCount}, ${reviewCount}, ${attentionCount}, ${completedCount}; worktree integration is tracked separately. Inbox has ${countNoun(agent.inboxHandoffs, 'handoff')} and ${countNoun(agent.inboxStatusRequests, 'status request')}; outgoing messages: ${outgoingSummary}`);
      const avatar = partyAvatar(agent.name, agent.id);
      const identity = document.createElement('span'); identity.className = 'agent-roster-identity';
      const name = document.createElement('strong'); name.textContent = agent.name;
      const type = document.createElement('small'); type.className = 'agent-roster-type'; type.textContent = agent.type;
      const description = document.createElement('small'); description.textContent = agent.description;
      const stateLine = document.createElement('small'); stateLine.className = 'agent-roster-state'; stateLine.textContent = currentState;
      const primaryState = stateLabels[0]?.label;
      stateLine.dataset.state = primaryState === 'Running' ? 'running'
        : primaryState === 'Waiting for you' || primaryState === 'Needs attention' ? 'attention'
          : primaryState === 'Ready for review' ? 'review'
            : primaryState === 'Queued' ? 'queued' : primaryState === 'Complete' ? 'complete' : 'idle';
      identity.append(name, type, description, stateLine);
      if (agent.total && agentOptions.has(agent.id)) {
        const filter = document.createElement('button'); filter.type = 'button'; filter.className = 'agent-roster-filter';
        setRosterFocusKey(filter, `owner:${agent.id}:all`);
        filter.textContent = `Show ${agent.total} assigned task${agent.total === 1 ? '' : 's'}`;
        filter.setAttribute('aria-label', `Filter the task board to ${countNoun(agent.total, 'task')} assigned to ${agent.name}`);
        filter.title = 'Clears other board filters so all assigned tasks are shown.';
        filter.setAttribute('aria-description', filter.title);
        filter.onclick = () => showAgentTasks(agent.id);
        identity.append(filter);
      }
      const stateFilters = document.createElement('details'); stateFilters.className = 'agent-roster-state-filters';
      stateFilters.open = agentRosterStateFiltersOpen[agent.id] === true;
      stateFilters.addEventListener('toggle', () => {
        if (stateFilters.open) agentRosterStateFiltersOpen[agent.id] = true;
        else delete agentRosterStateFiltersOpen[agent.id];
        saveKanbanView();
      });
      const stateFilterSummary = setRosterFocusKey(document.createElement('summary'), `owner:${agent.id}:filters`); stateFilterSummary.textContent = 'Filter by task state';
      stateFilterSummary.title = 'Show only this owner’s tasks needing attention, ready for review, active, queued, draft, or completed.';
      stateFilters.append(stateFilterSummary);
      if (agent.attention && agentOptions.has(agent.id)) {
        const attentionFilter = document.createElement('button'); attentionFilter.type = 'button'; attentionFilter.className = 'agent-roster-filter';
        setRosterFocusKey(attentionFilter, `owner:${agent.id}:attention`);
        attentionFilter.textContent = `Show ${countNoun(agent.attention, 'task')} needing you`;
        attentionFilter.setAttribute('aria-label', `Show ${countNoun(agent.attention, 'task')} needing attention assigned to ${agent.name}`);
        attentionFilter.title = 'Clears other board filters and shows this agent’s tasks matching the Needs you attention filter.';
        attentionFilter.setAttribute('aria-description', attentionFilter.title);
        attentionFilter.onclick = () => showAgentTasks(agent.id, 'attention');
        stateFilters.append(attentionFilter);
      }
      if (agent.review && agentOptions.has(agent.id)) {
        const reviewFilter = document.createElement('button'); reviewFilter.type = 'button'; reviewFilter.className = 'agent-roster-filter';
        setRosterFocusKey(reviewFilter, `owner:${agent.id}:review`);
        reviewFilter.textContent = `Show ${agent.review} result${agent.review === 1 ? '' : 's'} to review`;
        reviewFilter.setAttribute('aria-label', `Show ${countNoun(agent.review, 'task')} ready for review assigned to ${agent.name}`);
        reviewFilter.title = 'Clears other board filters and shows this agent’s tasks waiting for human result review.';
        reviewFilter.setAttribute('aria-description', reviewFilter.title);
        reviewFilter.onclick = () => showAgentTasks(agent.id, 'review');
        stateFilters.append(reviewFilter);
      }
      if (agent.active && agentOptions.has(agent.id)) {
        const activeFilter = document.createElement('button'); activeFilter.type = 'button'; activeFilter.className = 'agent-roster-filter';
        setRosterFocusKey(activeFilter, `owner:${agent.id}:active`);
        activeFilter.textContent = `Show ${countNoun(agent.active, 'active task')}`;
        activeFilter.setAttribute('aria-label', `Show ${countNoun(agent.active, 'active task')} assigned to ${agent.name}`);
        activeFilter.title = 'Active includes running and paused tasks. Clears other board filters.';
        activeFilter.setAttribute('aria-description', activeFilter.title);
        activeFilter.onclick = () => showAgentTasks(agent.id, 'active');
        stateFilters.append(activeFilter);
      }
      if (agent.queued && agentOptions.has(agent.id)) {
        const queuedFilter = document.createElement('button'); queuedFilter.type = 'button'; queuedFilter.className = 'agent-roster-filter';
        setRosterFocusKey(queuedFilter, `owner:${agent.id}:queued`);
        queuedFilter.textContent = `Show ${countNoun(agent.queued, 'queued or scheduled task')}`;
        queuedFilter.setAttribute('aria-label', `Show ${countNoun(agent.queued, 'queued or scheduled task')} assigned to ${agent.name}`);
        queuedFilter.title = 'Queued includes tasks scheduled to run later. Clears other board filters.';
        queuedFilter.setAttribute('aria-description', queuedFilter.title);
        queuedFilter.onclick = () => showAgentTasks(agent.id, 'queued');
        stateFilters.append(queuedFilter);
      }
      if (agent.drafts && agentOptions.has(agent.id)) {
        const draftFilter = document.createElement('button'); draftFilter.type = 'button'; draftFilter.className = 'agent-roster-filter';
        setRosterFocusKey(draftFilter, `owner:${agent.id}:draft`);
        draftFilter.textContent = `Show ${agent.drafts} draft${agent.drafts === 1 ? '' : 's'}`;
        draftFilter.setAttribute('aria-label', `Show ${countNoun(agent.drafts, 'draft task')} assigned to ${agent.name}`);
        draftFilter.title = 'Clears other board filters and shows this owner’s unqueued drafts.';
        draftFilter.setAttribute('aria-description', draftFilter.title);
        draftFilter.onclick = () => showAgentTasks(agent.id, 'draft');
        stateFilters.append(draftFilter);
      }
      if (agent.completed && agentOptions.has(agent.id)) {
        const doneFilter = document.createElement('button'); doneFilter.type = 'button'; doneFilter.className = 'agent-roster-filter';
        setRosterFocusKey(doneFilter, `owner:${agent.id}:done`);
        doneFilter.textContent = `Show ${agent.completed} completed task${agent.completed === 1 ? '' : 's'}`;
        doneFilter.setAttribute('aria-label', `Show ${agent.completed} completed task${agent.completed === 1 ? '' : 's'} assigned to ${agent.name}`);
        doneFilter.title = 'Clears other board filters and shows this owner’s completed tasks. Agent-run completion and worktree integration are shown separately.';
        doneFilter.setAttribute('aria-description', doneFilter.title);
        doneFilter.onclick = () => showAgentTasks(agent.id, 'done');
        stateFilters.append(doneFilter);
      }
      if (stateFilters.childElementCount > 1) identity.append(stateFilters);
      if (agent.ownedTasks.length) {
        const currentWork = document.createElement('span'); currentWork.className = 'agent-roster-current-work';
        const currentWorkLabel = document.createElement('small'); currentWorkLabel.textContent = `Assigned tasks · showing ${Math.min(agent.ownedTasks.length, 4)} of ${agent.ownedTasks.length}`; currentWork.append(currentWorkLabel);
        const stateRank = { paused: 0, review: 1, failed: 2, interrupted: 2, cancelled: 2, running: 3, queued: 4, scheduled: 4, draft: 5, completed: 6 };
        const visibleTasks = [...agent.ownedTasks].sort((a, b) => {
          const aAttention = needsHumanAttention(a) ? 0 : 1, bAttention = needsHumanAttention(b) ? 0 : 1;
          return aAttention - bAttention || (stateRank[a.status] ?? 7) - (stateRank[b.status] ?? 7) || (b.updatedAt || 0) - (a.updatedAt || 0);
        }).slice(0, 4);
        for (const task of visibleTasks) {
          const openTask = setRosterFocusKey(document.createElement('button'), `owner:${agent.id}:task:${task.id}`); openTask.type = 'button'; openTask.className = 'agent-roster-task-link';
          const statusLabel = taskStatusLabel(task);
          openTask.textContent = `${statusLabel} · ${task.title}`; openTask.title = `Open ${statusLabel.toLowerCase()} task: ${task.title}`;
          openTask.setAttribute('aria-label', `Open ${statusLabel.toLowerCase()} task ${task.title} assigned to ${agent.name}`);
          openTask.onclick = () => requestEditorDiscard(() => {
            const current = state.tasks.find((item) => item.id === task.id) || task;
            clearEditorDraft(); clearGraphDraft(); resetFollowupPreviewForTask(task.id);
            state.selectedTaskIds = [task.id]; state.selectedId = task.id;
            setForm(current); renderSkills(current.skillNames); fillTaskTemplates();
            focusTaskOnBoard(task.id);
          }, { clearGraph: true });
          currentWork.append(openTask);
          if (task.status === 'paused' && task.pendingQuestion && task.executor === 'builtin' && task.sessionId) {
            const answer = button('Answer', 'answerTask', task.id, taskWorkBusy());
            answer.className = 'agent-roster-answer'; setRosterFocusKey(answer, `owner:${agent.id}:answer:${task.id}`);
            answer.title = taskWorkBusy() ? activeWorkActionWaitLabel(`Answering resumes the saved session. ${taskQueueApprovalGuidance(task)}`) : `Answer the pending question and resume this saved session. ${taskQueueApprovalGuidance(task)}`;
            answer.setAttribute('aria-label', `Answer ${agent.name}’s pending question on task ${task.title}`);
            answer.setAttribute('aria-description', answer.title);
            currentWork.append(answer);
          }
          if (task.status === 'review') {
            const result = document.createElement('small'); result.className = 'agent-roster-result-summary';
            result.textContent = task.resultSummary || 'Result is ready for your review.';
            currentWork.append(result);
            if (task.executor === 'builtin' && task.sessionId) {
              const requestChanges = button('Request changes', 'requestTaskChanges', task.id, taskControlsBusy());
              requestChanges.className = 'agent-roster-answer'; setRosterFocusKey(requestChanges, `owner:${agent.id}:request-changes:${task.id}`);
              const changesDescription = `Enter review feedback; the saved session resumes after that decision. ${taskQueueApprovalGuidance(task)}`;
              requestChanges.title = taskControlsBusy()
                ? activeWorkActionWaitLabel(changesDescription)
                : changesDescription;
              requestChanges.setAttribute('aria-label', `Request changes to ${agent.name}’s result for task ${task.title}`);
              requestChanges.setAttribute('aria-description', requestChanges.title);
              currentWork.append(requestChanges);
            }
            const approvalDisabled = taskControlsBusy();
            const approve = button('Approve result', 'approveTaskResult', task.id, approvalDisabled);
            approve.className = 'agent-roster-answer'; setRosterFocusKey(approve, `owner:${agent.id}:approve:${task.id}`);
            approve.title = approvalDisabled ? activeWorkActionWaitLabel(resultApprovalDescription(task)) : resultApprovalDescription(task);
            approve.setAttribute('aria-label', `Approve result for task ${task.title} assigned to ${agent.name}`);
            approve.setAttribute('aria-description', approve.title);
            currentWork.append(approve);
          }
        }
        if (agent.ownedTasks.length > visibleTasks.length) { const more = document.createElement('small'); more.textContent = countNoun(agent.ownedTasks.length - visibleTasks.length, 'more assigned task'); currentWork.append(more); }
        identity.append(currentWork);
      }
      const counts = document.createElement('span'); counts.className = 'agent-roster-counts';
      const work = document.createElement('small'); work.textContent = `${countNoun(agent.running, 'task')} running · ${countNoun(agent.queued, 'task')} ready · ${countNoun(agent.pausedForHuman, 'task')} waiting · ${countNoun(agent.review, 'task')} review · ${countNoun(agent.attention, 'task')} need${agent.attention === 1 ? 's' : ''} attention`;
      const collaboration = document.createElement('small'); collaboration.className = agent.inboxHandoffs || agent.inboxStatusRequests ? 'has-inbox' : '';
      collaboration.textContent = `${countNoun(agent.inboxHandoffs, 'inbox handoff')} · ${countNoun(agent.inboxStatusRequests, 'status request')} · sent: ${countNoun(sent.pending + sent.uncertain, 'message')} awaiting · ${countNoun(sent.accepted, 'accepted message')} · ${countNoun(sent.delivered, 'delivered message')} · ${countNoun(sent.dismissed, 'dismissed message')}`;
      const history = document.createElement('small'); history.textContent = `${countNoun(agent.paused, 'other task')} paused · ${countNoun(agent.completed, 'completed task')}`;
      const usageRows = agent.ownedTasks.filter((task) => task.usage && task.usage.calls > 0);
      if (usageRows.length) {
        const totalCalls = usageRows.reduce((sum, task) => sum + task.usage.calls, 0);
        const tokenRows = usageRows.map((task) => task.usage.fields?.totalTokens).filter((row) => row?.reports > 0);
        const tokenUnavailable = tokenRows.filter((row) => !Number.isSafeInteger(row.tokens)).length;
        const reportedTokens = tokenRows.reduce((sum, row) => Number.isSafeInteger(row.tokens) ? sum + row.tokens : sum, 0);
        const tokenSummary = tokenRows.length ? `${reportedTokens.toLocaleString()} reported tokens${tokenUnavailable ? ` · ${tokenUnavailable} totals unavailable` : ''}` : 'token totals unreported';
        const elapsedKnown = usageRows.every((task) => Number.isSafeInteger(task.usage.elapsedMs));
        const elapsedMs = usageRows.reduce((sum, task) => sum + (Number.isSafeInteger(task.usage.elapsedMs) ? task.usage.elapsedMs : 0), 0);
        const usage = document.createElement('small');
        usage.textContent = `Usage on ${usageRows.length}/${agent.ownedTasks.length} tasks · ${totalCalls} model calls · ${tokenSummary} · ${elapsedKnown ? `${(elapsedMs / 1000).toFixed(1)} s tracked` : 'some elapsed time unavailable'}`;
        usage.title = 'Aggregated provider-reported usage from saved tasks. Missing token or time reports are not estimated; this is not a cost or capacity measure.';
        counts.append(work, collaboration, history, usage);
      } else counts.append(work, collaboration, history);
      const outbox = document.createElement('span'); outbox.className = 'agent-roster-outbox';
      const outboxLabel = document.createElement('small'); outboxLabel.textContent = 'Recent sent messages'; outbox.append(outboxLabel);
      const messageStatus = { pending: 'Awaiting human decision', uncertain: 'Confirm delivery before retry', accepted: 'Accepted · waiting for run', delivered: 'Included in recipient run', dismissed: 'Dismissed by human' };
      if (sent.recent.length) for (const message of sent.recent) {
        const route = document.createElement('button'); route.type = 'button'; route.className = 'agent-roster-route';
        setRosterFocusKey(route, `owner:${agent.id}:route:${message.messageId || `${message.senderTaskId}:${message.createdAt}:${message.kind}`}`);
        route.disabled = taskNavigationBusy(message.recipientWorkspaceRoot);
        const destination = message.recipientWorkspace && message.recipientWorkspace !== state.workspace ? ` (${message.recipientWorkspace})` : '';
        const senderName = message.senderAgentName || 'Agent';
        const senderAvatar = partyAvatar(senderName, message.senderAgentKey || senderName, message.senderAgentKey === 'human-reviewer' ? 'human' : 'agent');
        const recipientName = message.recipientAgentName || 'Workspace default';
        const recipientAvatar = partyAvatar(recipientName, message.recipientAgentKey || recipientName);
        const routeText = document.createElement('span'); routeText.className = 'agent-roster-route-text';
        const relativeTime = relativeMessageTime(message.createdAt);
        const sentDate = Number.isFinite(message.createdAt) ? new Date(message.createdAt) : null;
        const fullTime = sentDate && !Number.isNaN(sentDate.valueOf()) ? sentDate.toLocaleString() : '';
        routeText.textContent = `${message.senderTitle} → ${message.recipientTitle}${destination} · ${messageStatus[message.status] || message.status}${relativeTime ? ` · ${relativeTime}` : ''}`;
        const preview = document.createElement('small'); preview.className = 'agent-roster-route-preview';
        preview.textContent = message.preview || (message.kind === 'status_request' ? 'Please provide a brief status update on your next run.' : 'No message preview available.');
        route.append(senderAvatar, recipientAvatar, routeText, preview);
        route.title = `${message.kind === 'status_request' ? 'Status request' : 'Handoff'} from ${senderName} to ${recipientName} · ${routeText.textContent}`;
        if (route.disabled) route.title = activeWorkWaitLabel();
        route.setAttribute('aria-label', `${message.kind === 'status_request' ? 'Status request' : 'Handoff'} from ${senderName}, task ${message.senderTitle}, to ${recipientName}, task ${message.recipientTitle}${destination}; ${messageStatus[message.status] || message.status}${relativeTime ? `, sent ${relativeTime}` : ''}${fullTime ? `, ${fullTime}` : ''}. Open recipient task.`);
        if (route.disabled) route.setAttribute('aria-description', activeWorkWaitLabel());
        route.onclick = () => {
          state.fleetReturnTask = { id: message.recipientTaskId, workspaceRoot: message.recipientWorkspaceRoot };
          saveFleetView(); $('fleet-return').hidden = false;
          post('openFleetTask', { ...state.fleetReturnTask, focusTaskCard: true });
        };
        outbox.append(route);
      } else {
        const none = document.createElement('small'); none.textContent = 'No outgoing messages in this workspace'; outbox.append(none);
      }
      counts.append(outbox);
      card.append(avatar, identity, counts);
      if (!identityGroups.has(agent.type)) identityGroups.set(agent.type, []);
      identityGroups.get(agent.type).push(card);
    }
    const groupLabels = new Map([
      ['Workspace default', 'Workspace default'], ['Built-in Coding Agent', 'Built-in agents'], ['Human reviewer', 'You'],
      ['External CLI', 'External CLI agents'], ['Unavailable identity', 'Unavailable saved identities'],
      ['Historical sender', 'Message history only'],
    ]);
    const ownersPane = document.createElement('div'); ownersPane.className = 'team-map-pane'; ownersPane.dataset.teamPane = 'owners';
    const rolesPane = document.createElement('div'); rolesPane.className = 'team-map-pane'; rolesPane.dataset.teamPane = 'roles';
    for (const [type, cards] of identityGroups) {
      const section = document.createElement('section'); section.className = 'agent-identity-group';
      const heading = document.createElement('h3'); heading.textContent = `${groupLabels.get(type) || type} · ${cards.length}`;
      section.setAttribute('aria-label', `${groupLabels.get(type) || type}, ${cards.length} identities`);
      section.append(heading);
      const list = document.createElement('div'); list.className = 'agent-identity-group-list'; list.setAttribute('role', 'list');
      for (const card of cards) { card.setAttribute('role', 'listitem'); list.append(card); }
      section.append(list); ownersPane.append(section);
    }
    const roles = Array.isArray(state.multiAgentRoles) ? state.multiAgentRoles : [];
    if (roles.length) {
      const section = document.createElement('section'); section.className = 'agent-role-roster';
      section.setAttribute('aria-label', 'Configured multi-agent delegation roles');
      const heading = document.createElement('h3'); heading.textContent = 'Delegation roles';
      const note = document.createElement('p'); note.className = 'hint'; note.textContent = 'Configured roles available to built-in multi-agent tasks. Task counts show saved configuration, not active subagents.';
      const list = document.createElement('div'); list.className = 'agent-role-roster-list'; list.setAttribute('role', 'list');
      for (const role of roles) {
        const roleTasks = tasks.filter((task) => task.multiAgent && task.executor !== 'cli'
          && (Array.isArray(task.multiAgentRoles) && task.multiAgentRoles.length
            ? task.multiAgentRoles.includes(role.id) : role.enabled));
        const uses = roleTasks.length;
        const roleWorkloadFilters = [
          ['Drafts', 'draft', roleTasks.filter((task) => task.status === 'draft').length],
          ['Queued', 'queued', roleTasks.filter((task) => ['queued', 'scheduled'].includes(task.status)).length],
          ['Active', 'active', roleTasks.filter((task) => ['running', 'paused'].includes(task.status)).length],
          ['Review', 'review', roleTasks.filter((task) => task.status === 'review').length],
          ['Needs you', 'attention', roleTasks.filter((task) => needsHumanAttention(task)).length],
          ['Completed', 'done', roleTasks.filter((task) => task.status === 'completed').length],
        ];
        const item = document.createElement('article'); item.className = 'agent-role-roster-item'; item.setAttribute('role', 'listitem');
        item.setAttribute('aria-disabled', String(!role.enabled));
        item.setAttribute('aria-label', `${role.title || role.id}, ${role.enabled ? 'enabled' : 'disabled'}, configured on ${uses} saved tasks`);
        item.append(partyAvatar(role.title || role.id, `delegated-role:${role.id}`, 'delegate'));
        const details = document.createElement('span'); details.className = 'agent-role-roster-details';
        const title = document.createElement('strong'); title.textContent = role.title || role.id;
        const stateLabel = document.createElement('small'); stateLabel.textContent = role.enabled ? 'Enabled delegation role' : 'Disabled · saved assignments need review';
        const count = document.createElement('small'); count.textContent = `Configured on ${uses} saved task${uses === 1 ? '' : 's'}`;
        details.append(title, stateLabel);
        if (role.description) {
          const description = document.createElement('small'); description.className = 'agent-role-roster-description';
          description.textContent = role.description; description.title = role.description;
          details.append(description);
        }
        details.append(count); item.append(details); list.append(item);
        const workload = document.createElement('span'); workload.className = 'agent-role-roster-workload';
        workload.setAttribute('role', 'group'); workload.setAttribute('aria-label', `Filter ${role.title || role.id} tasks by state`);
        for (const [label, filter, count] of roleWorkloadFilters) {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'agent-role-workload-filter';
          setRosterFocusKey(button, `role:${role.id}:${filter}`);
          button.textContent = `${label} · ${count}`;
          button.setAttribute('aria-label', `Show ${count} ${label.toLowerCase()} tasks configured for ${role.title || role.id}`);
          button.disabled = count === 0;
          button.onclick = () => {
            clearKanbanNarrowing(); kanbanFilter = filter; $('kanban-filter').value = filter;
            kanbanRoleFilter = role.id; saveKanbanView(); renderKanban();
            statusText(`Showing ${count} ${label.toLowerCase()} task${count === 1 ? '' : 's'} configured for ${role.title || role.id}.`);
            document.querySelector('.kanban-filter-chip[aria-label^="Clear Delegation role:"]')?.focus();
          };
          workload.append(button);
        }
        details.append(workload);
        if (uses) {
          const filter = document.createElement('button'); filter.type = 'button'; filter.className = 'agent-roster-filter';
          setRosterFocusKey(filter, `role:${role.id}:all`);
          filter.textContent = `Show ${uses} configured task${uses === 1 ? '' : 's'}`;
          filter.setAttribute('aria-label', `Filter the task board to ${uses} saved multi-agent tasks configured for ${role.title || role.id}`);
          filter.title = 'Clears other board filters so all tasks using this role are shown.';
          filter.setAttribute('aria-description', filter.title);
          filter.onclick = () => {
            clearKanbanNarrowing(); kanbanRoleFilter = role.id; saveKanbanView(); renderKanban();
            statusText(`Showing ${uses} saved task${uses === 1 ? '' : 's'} configured for ${role.title || role.id}.`);
            document.querySelector('.kanban-filter-chip[aria-label^="Clear Delegation role:"]')?.focus();
          };
          details.append(filter);
        }
      }
      section.append(heading, note, list); rolesPane.append(section);
    }
    if (!roles.length && agentRosterMode === 'roles') agentRosterMode = 'owners';
    const modeControls = $('agent-roster-modes');
    if (modeControls) {
      modeControls.hidden = roles.length === 0;
      for (const button of modeControls.querySelectorAll('[data-team-mode]')) {
        const selected = button.dataset.teamMode === agentRosterMode;
        button.setAttribute('aria-pressed', String(selected));
      }
    }
    ownersPane.hidden = agentRosterMode !== 'owners';
    rolesPane.hidden = agentRosterMode !== 'roles';
    host.append(ownersPane, rolesPane);
    if (focusedRosterKey) {
      const replacement = [...host.querySelectorAll('[data-roster-focus-key]')].find((element) => element.dataset.rosterFocusKey === focusedRosterKey);
      if (replacement && !replacement.disabled) replacement.focus();
      else {
        const owner = entries.find((agent) => focusedRosterKey.startsWith(`owner:${agent.id}:`));
        const card = owner ? [...host.querySelectorAll('.agent-roster-card')].find((element) => element.dataset.agentId === owner.id) : null;
        (card || $('agent-roster-summary'))?.focus();
      }
    }
  }
  const kanbanTopScroll = $('kanban-scroll-top');
  const kanbanTopSpacer = $('kanban-scroll-top-spacer');
  const kanbanBoard = $('kanban-board');
  if (kanbanTopScroll && kanbanBoard && !document.querySelector('.kanban-keyboard-help')) {
    const help = document.createElement('p');
    help.id = 'kanban-keyboard-help';
    help.className = 'kanban-keyboard-help';
    const intro = document.createElement('span'); intro.textContent = 'Keyboard: Tab through lane controls, resize dividers and the current task card’s actions; use arrow keys to move between cards'; help.append(intro);
    for (const [label, key] of [
      ['activate primary task action', 'Enter'],
      ['move within lane; at its edge, continue to nearest task in next populated lane', '↑ / ↓'],
      ['nearest task in next populated lane (card focus)', '← / →'],
      ['scroll lanes when board or scrollbar has focus', '← / →'],
      ['first / last lane when board or scrollbar has focus', 'Home / End'],
      ['resize the focused lane divider; hold Shift for larger steps', '← / →'],
    ]) {
      const item = document.createElement('span'); item.append(document.createTextNode(`${label} `));
      const shortcut = document.createElement('kbd'); shortcut.textContent = key; item.append(shortcut);
      help.append(item);
    }
    const reorder = document.createElement('span'); reorder.append(document.createTextNode('reorder while queue is idle '));
    const reorderKey = document.createElement('kbd'); reorderKey.textContent = 'Alt+Shift+↑ / ↓'; reorder.append(reorderKey);
    help.append(reorder);
    kanbanTopScroll.parentElement?.insertBefore(help, kanbanTopScroll);
  }
  let syncingKanbanScroll = false;
  function syncKanbanTopScroll() {
    if (!kanbanTopScroll || !kanbanTopSpacer || !kanbanBoard) return;
    kanbanTopSpacer.style.width = `${kanbanBoard.scrollWidth}px`;
    kanbanTopScroll.hidden = kanbanBoard.scrollWidth <= kanbanBoard.clientWidth + 1;
    if (kanbanTopScroll.scrollLeft !== kanbanBoard.scrollLeft) kanbanTopScroll.scrollLeft = kanbanBoard.scrollLeft;
  }
  kanbanTopScroll?.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');
  kanbanTopScroll?.setAttribute('aria-description', 'Swipe or scroll horizontally to move between lanes. On touch devices, the nearest lane is brought into view when scrolling settles. Keyboard users can use Left and Right Arrow, Home for the first lane and End for the last lane. The task board below stays synchronized.');
  kanbanTopScroll?.addEventListener('keydown', (event) => {
    const lane = kanbanBoard?.querySelector('.kanban-column');
    const step = Math.max(180, Math.round((lane?.getBoundingClientRect().width || 230) + 9));
    const behavior = reducedMotion?.matches ? 'auto' : 'smooth';
    if (event.key === 'ArrowRight') kanbanTopScroll.scrollBy({ left: step, behavior });
    else if (event.key === 'ArrowLeft') kanbanTopScroll.scrollBy({ left: -step, behavior });
    else if (event.key === 'Home') kanbanTopScroll.scrollTo({ left: 0, behavior });
    else if (event.key === 'End') kanbanTopScroll.scrollTo({ left: kanbanTopScroll.scrollWidth, behavior });
    else return;
    event.preventDefault();
  });
  kanbanTopScroll?.addEventListener('scroll', () => {
    if (syncingKanbanScroll) return;
    syncingKanbanScroll = true; kanbanBoard.scrollLeft = kanbanTopScroll.scrollLeft; syncingKanbanScroll = false;
  });
  kanbanTopScroll?.addEventListener('scrollend', () => {
    if (!matchMedia('(hover: none)').matches || !kanbanBoard) return;
    const boardRect = kanbanBoard.getBoundingClientRect();
    const boardStyle = getComputedStyle(kanbanBoard);
    const snapInset = Number.parseFloat(boardStyle.scrollPaddingLeft) || 0;
    const currentLeft = kanbanBoard.scrollLeft;
    const laneStarts = [...kanbanBoard.querySelectorAll('.kanban-column')].map((lane) => ({
      target: currentLeft + lane.getBoundingClientRect().left - boardRect.left - kanbanBoard.clientLeft - snapInset,
    }));
    const nearestLane = laneStarts.reduce((nearest, lane) => Math.abs(lane.target - currentLeft) < Math.abs(nearest.target - currentLeft) ? lane : nearest, laneStarts[0] || { target: currentLeft });
    if (Math.abs(nearestLane.target - currentLeft) < 2) return;
    kanbanBoard.scrollTo({ left: Math.max(0, Math.min(kanbanBoard.scrollWidth - kanbanBoard.clientWidth, nearestLane.target)), behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
  });
  kanbanBoard?.addEventListener('scroll', () => {
    if (syncingKanbanScroll) return;
    syncingKanbanScroll = true; syncKanbanTopScroll(); syncingKanbanScroll = false;
  });
  window.addEventListener('resize', syncKanbanTopScroll);
  function renderKanban() {
    const host = $('kanban-board');
    if (!host) return;
    const scrollSnapshot = { left: host.scrollLeft, top: host.scrollTop };
    for (const card of host.querySelectorAll('.kanban-task')) {
      const taskId = card.dataset.taskId;
      for (const details of card.querySelectorAll('details')) {
        const key = kanbanDetailKey(taskId, details.className);
        kanbanDetailStates.delete(key); kanbanDetailStates.set(key, details.open);
      }
      const goalToggle = card.querySelector('.kanban-goal-toggle');
      if (goalToggle) {
        const key = kanbanDetailKey(taskId, 'goal');
        kanbanDetailStates.delete(key); kanbanDetailStates.set(key, goalToggle.getAttribute('aria-expanded') === 'true');
      }
    }
    const activeTaskIds = new Set(state.tasks.filter((task) => !task.archived).map((task) => task.id));
    const workspacePrefix = `${state.workspaceRoot || kanbanWorkspaceRoot || ''}\u0000`;
    for (const key of kanbanDetailStates.keys()) {
      if (!key.startsWith(workspacePrefix)) continue;
      const taskId = key.slice(workspacePrefix.length).split('\u0000', 1)[0];
      if (!activeTaskIds.has(taskId)) kanbanDetailStates.delete(key);
    }
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const focusedCard = focused?.closest?.('.kanban-task');
    const focusSnapshot = focused ? {
      taskId: focusedCard?.dataset.taskId || '',
      isCard: focused === focusedCard,
      laneKey: focused.dataset.laneKey || focused.closest?.('.kanban-column')?.dataset.laneKey || '',
      laneTaskIndex: focusedCard ? [...(focusedCard.parentElement?.querySelectorAll('.kanban-task') || [])].indexOf(focusedCard) : -1,
      id: focused.id || '',
      tagName: focused.tagName,
      className: typeof focused.className === 'string' ? focused.className : '',
      ariaLabel: focused.getAttribute('aria-label') || '',
      text: (focused.textContent || '').trim(),
      isBoard: focused === host,
    } : null;
    const focusedFilterChip = document.activeElement?.closest?.('#kanban-active-filters > button');
    const filterChipFocusSnapshot = focusedFilterChip ? {
      key: focusedFilterChip.dataset.filterKey || '',
      index: [...(focusedFilterChip.parentElement?.querySelectorAll('button') || [])].indexOf(focusedFilterChip),
    } : null;
    const focusAndRevealKanbanTarget = (target) => {
      if (!target) return;
      target.focus({ preventScroll: true });
      const boardRect = host.getBoundingClientRect(), targetRect = target.getBoundingClientRect(), margin = 8;
      const delta = targetRect.left < boardRect.left + margin
        ? targetRect.left - boardRect.left - margin
        : targetRect.right > boardRect.right - margin ? targetRect.right - boardRect.right + margin : 0;
      if (delta) { host.scrollBy({ left: delta, behavior: 'auto' }); syncKanbanTopScroll(); }
    };
    const restoreBoardFocus = () => {
      if (!focusSnapshot) return;
      if (focusSnapshot.isBoard) {
        const emptyAction = host.querySelector('.kanban-empty-actions button');
        (emptyAction || host).focus({ preventScroll: true });
        return;
      }
      if (focusSnapshot.taskId) {
        const card = [...host.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === focusSnapshot.taskId);
        if (!card) {
          const formerLane = [...host.querySelectorAll('.kanban-column')].find((item) => item.dataset.laneKey === focusSnapshot.laneKey);
          const formerLaneCards = [...(formerLane?.querySelectorAll('.kanban-task') || [])].filter((item) => item.getClientRects().length > 0);
          const nearestSameLaneTask = formerLaneCards[Math.min(Math.max(0, focusSnapshot.laneTaskIndex), formerLaneCards.length - 1)];
          const formerLaneToggle = formerLane?.querySelector('.kanban-lane-toggle');
          const nextTarget = nearestSameLaneTask || formerLaneToggle
            || [...host.querySelectorAll('.kanban-task')].find((item) => item.getClientRects().length > 0 && item.closest('.kanban-column')?.dataset.laneKey !== 'lost')
            || (!resetBoardView.hidden ? resetBoardView : null) || host.querySelector('.kanban-empty-actions button') || host;
          focusAndRevealKanbanTarget(nextTarget);
          statusText(nextTarget.matches?.('.kanban-task') ? `The focused task left the board. Focus moved to ${nextTarget.querySelector('.kanban-task-head strong')?.textContent || 'the nearest task'} in ${nextTarget.closest('.kanban-column')?.querySelector('.kanban-column-title strong')?.textContent || 'the same lane'}.` : nextTarget === formerLaneToggle ? `The focused task left the board. Focus moved to the ${focusSnapshot.laneKey || 'same'} lane controls.` : nextTarget === resetBoardView ? 'The focused task left the current view. Focus moved to Clear search and filters.' : nextTarget.closest?.('.kanban-empty-actions') ? 'The focused task left the current view. Focus moved to the board’s empty-state action.' : 'The focused task left the current Kanban view. Focus returned to the board.'); return;
        }
        const lane = card.closest('.kanban-column');
        const laneToggle = lane?.querySelector('.kanban-lane-toggle');
        if (lane?.dataset.laneKey === 'lost' && !resetBoardView.hidden) { focusAndRevealKanbanTarget(resetBoardView); statusText('The focused task is outside the current view. Focus moved to Clear search and filters.'); return; }
        const cardVisible = card.getClientRects().length > 0;
        if (focusSnapshot.isCard) { focusAndRevealKanbanTarget(cardVisible ? card : laneToggle || host); return; }
        const candidates = [...card.querySelectorAll('button,a,input,select,textarea,[tabindex]')];
        const control = candidates.find((item) => item.tagName === focusSnapshot.tagName
          && (focusSnapshot.id && item.id === focusSnapshot.id
            || focusSnapshot.ariaLabel && item.getAttribute('aria-label') === focusSnapshot.ariaLabel
            || !focusSnapshot.id && !focusSnapshot.ariaLabel && item.className === focusSnapshot.className && (item.textContent || '').trim() === focusSnapshot.text));
        const usableControl = control && !control.disabled && control.getClientRects().length > 0 ? control : null;
        focusAndRevealKanbanTarget(usableControl || (cardVisible ? card : laneToggle) || host); return;
      }
      if (focusSnapshot.laneKey) {
        const laneControl = focusSnapshot.className === 'kanban-column-resizer' ? '.kanban-column-resizer' : '.kanban-lane-toggle';
        const control = [...host.querySelectorAll(laneControl)].find((item) => item.dataset.laneKey === focusSnapshot.laneKey && !item.hidden);
        const toggle = [...host.querySelectorAll('.kanban-lane-toggle')].find((item) => item.dataset.laneKey === focusSnapshot.laneKey);
        focusAndRevealKanbanTarget(control || toggle || host); return;
      }
      if (focusSnapshot.id) { const target = host.querySelector(`#${CSS.escape(focusSnapshot.id)}`); if (target) { focusAndRevealKanbanTarget(target); return; } }
      const target = [...host.querySelectorAll('button,a,[tabindex]')].find((item) => item.tagName === focusSnapshot.tagName
        && item.getAttribute('aria-label') === focusSnapshot.ariaLabel
        && item.className === focusSnapshot.className && (item.textContent || '').trim() === focusSnapshot.text);
      focusAndRevealKanbanTarget(target || host);
    };
    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', 'Local task Kanban board');
    host.tabIndex = 0;
    host.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');
    host.setAttribute('aria-description', 'When the board has focus, use Left and Right Arrow to scroll between lanes, Home for the first lane and End for the last lane. Tab moves through lane expand and collapse and resize controls, then the current task card and its controls. Focus a lane resize divider and use Left or Right Arrow to change its width; hold Shift for larger steps. Use Up and Down Arrow to move between tasks within a lane; at a lane edge they focus the nearest task in the next populated lane. Left and Right Arrow focus the nearest task in the next populated lane. Enter activates the task’s main action. Task controls keep their normal keyboard behavior.');
    if (host.dataset.keyboardNavigationReady !== 'true') {
      host.dataset.keyboardNavigationReady = 'true';
      host.addEventListener('keydown', (event) => {
        if (event.target !== host) return;
        const lane = host.querySelector('.kanban-column');
        const step = Math.max(180, Math.round((lane?.getBoundingClientRect().width || 230) + 9));
        if (event.key === 'ArrowRight') { host.scrollBy({ left: step, behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); event.preventDefault(); }
        else if (event.key === 'ArrowLeft') { host.scrollBy({ left: -step, behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); event.preventDefault(); }
        else if (event.key === 'Home') { host.scrollTo({ left: 0, behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); event.preventDefault(); }
        else if (event.key === 'End') { host.scrollTo({ left: host.scrollWidth, behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); event.preventDefault(); }
      });
    }
    host.replaceChildren();
    const statusLane = (key, title, statuses) => ({
      key, title, statuses,
      matches: (task) => statuses.includes(task.status) && !needsKanbanAttentionLane(task),
    });
    let lanes = [
      statusLane('backlog', 'Backlog', ['draft']),
      statusLane('ready', 'Ready', ['queued', 'scheduled']),
      statusLane('in-progress', 'In progress', ['running', 'paused']),
      statusLane('review', 'Review', ['review']),
      statusLane('done', 'Completed', ['completed']),
      { key: 'attention', title: 'Needs attention', matches: needsKanbanAttentionLane },
    ];
    const filter = $('kanban-filter')?.value || 'all';
    const query = normalizeSearchText($('kanban-search')?.value).trim();
    const allTasks = state.tasks.filter((task) => !task.archived);
    const quickTaskButton = $('open-task-config');
    if (quickTaskButton) quickTaskButton.hidden = allTasks.length === 0;
    $('kanban-first-run').hidden = taskView !== 'kanban' || !allTasks.length || allTasks.some((task) => task.status !== 'draft');
    const filterCounts = { all: allTasks.length, attention: 0, active: 0, review: 0, ready: 0, draft: 0, queued: 0, done: 0 };
    for (const task of allTasks) for (const key of Object.keys(filterCounts).slice(1)) if (matchesKanbanFilter(task, key)) filterCounts[key]++;
    const filterLabels = { all: 'All tasks', attention: 'Needs you', active: 'Running or paused', review: 'Ready to review', ready: 'To schedule or run', draft: 'Drafts', queued: 'Queued or scheduled', done: 'Completed' };
    for (const option of $('kanban-filter').options) {
      const count = filterCounts[option.value] ?? 0;
      option.textContent = `${filterLabels[option.value] || option.value} · ${count} task${count === 1 ? '' : 's'}`;
    }
    const filterDescriptions = {
      all: 'Every non-archived task.', attention: 'Tasks that need human attention.', active: 'Tasks currently running or paused, including tasks waiting for your answer.',
      review: 'Tasks waiting for result approval.', ready: `Draft tasks can be queued. Queued tasks can start when prerequisites and worktree/setup checks pass. Scheduled tasks are considered at their scheduled time and still need those checks. ${mixedQueueApprovalGuidance()}`,
      draft: 'Draft tasks that have not been queued.', queued: 'Queued and scheduled tasks.', done: 'Completed tasks. The card distinguishes agent-run completion from manual completion; check worktree integration separately.',
    };
    for (const option of $('kanban-filter').options) {
      const description = filterDescriptions[option.value];
      if (description) option.title = description;
    }
    $('kanban-filter').setAttribute('aria-description', `${filterDescriptions[filter] || filterDescriptions.all} Counts show all non-archived tasks and do not narrow with search or other filters.`);
    const labels = [...new Set(allTasks.flatMap((task) => task.labels || []))].sort((a, b) => a.localeCompare(b));
    const agentSelect = $('kanban-agent-filter');
    const agentOptions = new Map([['workspace-default', 'Workspace default'], ...state.agents.map((agent) => [agent.id, agent.name]), ...allTasks.map((task) => [taskAgentKey(task), taskAgentName(task)])]);
    const agentNameCounts = new Map();
    for (const name of agentOptions.values()) agentNameCounts.set(name, (agentNameCounts.get(name) || 0) + 1);
    for (const [id, name] of agentOptions) if (agentNameCounts.get(name) > 1) agentOptions.set(id, `${name} · ${id}`);
    const agentTaskCounts = new Map();
    for (const task of allTasks) agentTaskCounts.set(taskAgentKey(task), (agentTaskCounts.get(taskAgentKey(task)) || 0) + 1);
    renderAgentRoster(allTasks, agentOptions);
    if (kanbanGroupBy === 'agent') {
      const assignedAgents = new Set(allTasks.map(taskAgentKey));
      lanes = [...agentOptions].filter(([id]) => assignedAgents.has(id)).map(([id, title]) => ({ key: `agent:${id}`, title, matches: (task) => taskAgentKey(task) === id }));
    }
    lanes.push({ key: 'lost', title: 'Lost tasks', matches: (task) => !tasks.includes(task) || (kanbanGroupBy === 'status' && !['draft', 'queued', 'scheduled', 'running', 'paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)) });
    if (kanbanAgentFilter && !agentOptions.has(kanbanAgentFilter)) agentOptions.set(kanbanAgentFilter, `Unavailable · ${kanbanAgentFilter}`);
    const agentOptionsWithCounts = [...agentOptions].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => {
      const count = agentTaskCounts.get(id) || 0;
      const option = new Option(`${name} · ${count} task${count === 1 ? '' : 's'}`, id);
      option.title = `${count} non-archived task${count === 1 ? '' : 's'} assigned to ${name}. Counts include all statuses and do not narrow with search or other filters.`;
      return option;
    });
    agentSelect.replaceChildren(new Option(`Any agent · ${allTasks.length} task${allTasks.length === 1 ? '' : 's'}`, ''), ...agentOptionsWithCounts);
    agentSelect.setAttribute('aria-description', 'Counts show all non-archived tasks assigned to each agent, independent of status, search and other filters.');
    agentSelect.value = kanbanAgentFilter;
    $('kanban-priority-filter').value = kanbanPriorityFilter;
    $('kanban-due-filter').value = kanbanDueFilter;
    $('kanban-group-by').value = kanbanGroupBy;
    if (taskView === 'kanban') syncTaskView(); else renderTaskQueue();
    const labelSelect = $('kanban-label-filter');
    const matchingLabel = kanbanLabelFilter && labels.find((label) => label.toLowerCase() === kanbanLabelFilter.toLowerCase());
    if (kanbanLabelFilter && !matchingLabel) {
      labelSelect.replaceChildren(new Option('Any label', ''), new Option(`Unavailable · ${kanbanLabelFilter}`, kanbanLabelFilter));
    } else {
      if (matchingLabel) kanbanLabelFilter = matchingLabel;
      labelSelect.replaceChildren(new Option('Any label', ''), ...labels.map((label) => new Option(label, label)));
    }
    labelSelect.value = kanbanLabelFilter;
    syncSavedKanbanViews();
    const taskById = new Map(state.tasks.map((task) => [task.id, task]));
    const tasks = allTasks.filter((task) => matchesKanbanFilter(task, filter) && (kanbanPriorityFilter === 'all' || (task.priority || 'normal') === kanbanPriorityFilter) && matchesDueFilter(task, kanbanDueFilter) && (!kanbanLabelFilter || (task.labels || []).some((label) => label.toLowerCase() === kanbanLabelFilter.toLowerCase())) && (!kanbanAgentFilter || taskAgentKey(task) === kanbanAgentFilter) && (!kanbanRoleFilter || taskDelegationRoles(task).some((role) => role.id === kanbanRoleFilter)) && (!query || kanbanSearchText(task, taskById).includes(query)));
    const activeTaskCountText = `${allTasks.length} active task${allTasks.length === 1 ? '' : 's'} ${allTasks.length === 1 ? 'exists' : 'exist'}`;
    host.setAttribute('aria-description', tasks.length
      ? 'When the board has focus, use Left and Right Arrow to scroll between lanes, Home for the first lane and End for the last lane. Tab moves through lane expand and collapse and resize controls, then the current task card and its controls. Focus a lane resize divider and use Left or Right Arrow to change its width; hold Shift for larger steps. Use Up and Down Arrow to move between tasks within a lane; at a lane edge they focus the nearest task in the next populated lane. Left and Right Arrow focus the nearest task in the next populated lane. Enter activates the task’s main action. Task controls keep their normal keyboard behavior.'
      : allTasks.length
        ? `No tasks match ${kanbanActiveView ? `saved view “${kanbanActiveView}”` : 'the current search and filters'}. ${activeTaskCountText}; use ${$('kanban-reset').textContent} to restore them to the board.`
        : !state.hasWorkspace
          ? 'No project is open. Add a project folder to create and manage tasks.'
          : state.tasks.some((task) => task.archived)
            ? 'There are no active tasks. Existing tasks are archived and hidden from this board; create a new task draft to continue.'
            : 'There are no tasks on this project board. Create a quick task or plan a team to add editable drafts.');
    const keyboardHelp = document.querySelector('.kanban-keyboard-help');
    if (keyboardHelp) keyboardHelp.hidden = taskView !== 'kanban' || allTasks.length === 0;
    const lostTasks = allTasks.filter((task) => !tasks.includes(task) || (kanbanGroupBy === 'status' && !['draft', 'queued', 'scheduled', 'running', 'paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)));
    const resultCount = $('kanban-result-count');
    const activeFilterCount = [!!query, filter !== 'all', kanbanPriorityFilter !== 'all', kanbanDueFilter !== 'all', !!kanbanLabelFilter, !!kanbanAgentFilter, !!kanbanRoleFilter].filter(Boolean).length;
    const filtersActive = activeFilterCount > 0 || !!kanbanActiveView;
    const lostLane = lanes.find((lane) => lane.key === 'lost');
    const filterDescription = kanbanActiveView ? `saved view “${kanbanActiveView}”${activeFilterCount ? ' and active filters' : ''}` : 'active filters';
    const matchedTaskText = `${tasks.length} task${tasks.length === 1 ? '' : 's'} ${tasks.length === 1 ? 'matches' : 'match'} ${filterDescription}`;
    const toolbarTotalTaskText = `${allTasks.length} task${allTasks.length === 1 ? '' : 's'} total`;
    if (lostLane && filtersActive) lostLane.title = kanbanGroupBy === 'agent'
      ? 'Outside this view'
      : tasks.length ? 'Outside view / unknown status' : allTasks.length ? 'Outside this view' : 'Lost tasks';
    const lostTaskCount = `${lostTasks.length} task${lostTasks.length === 1 ? '' : 's'}`;
    const lostLaneName = lostLane?.title || 'Lost tasks';
    const lostLaneTaskText = `${lostTaskCount} in “${lostLaneName}”`;
    const outsideTaskText = `${lostTaskCount} outside this view`;
    const activeSummaryVisible = filtersActive || kanbanGroupBy === 'agent';
    const advancedSummary = document.querySelector('.kanban-advanced-filters > summary');
    const activeSavedView = kanbanSavedViews.find((view) => view.name === kanbanActiveView);
    if (advancedSummary) {
      const activeFiltersLabel = `${activeFilterCount} ${activeFilterCount === 1 ? 'filter' : 'filters'} active`;
      const activeLabel = activeSavedView ? `View: ${activeSavedView.name}` : kanbanGroupBy === 'agent' ? `Grouped by agent · ${activeFiltersLabel}` : activeFilterCount ? activeFiltersLabel : 'No advanced filters';
      advancedSummary.textContent = `More filters & views · ${activeLabel}`;
      advancedSummary.title = activeSavedView ? `Saved view “${activeSavedView.name}” is active. Open to change grouping, filters or views.` : 'Priority, due date, agent, label, grouping and saved-view controls.';
      advancedSummary.setAttribute('aria-label', `More filters and saved views. ${activeLabel}.`);
    }
    if (resultCount) {
      const filterCount = filtersActive;
      resultCount.setAttribute('aria-live', 'off');
      const groupingContext = kanbanGroupBy === 'agent' ? ' · grouped by agent' : '';
      const viewContext = kanbanActiveView ? ` · saved view “${kanbanActiveView}”` : '';
      const totalTaskText = `${allTasks.length} task${allTasks.length === 1 ? '' : 's'} total`;
      resultCount.textContent = filterCount
        ? !allTasks.length
          ? '0 tasks on this board'
          : tasks.length === 0
          ? `No tasks match · ${outsideTaskText} · ${allTasks.length} total`
          : `${matchedTaskText} · ${allTasks.length} total · ${lostLaneTaskText}`
        : `${allTasks.length} task${allTasks.length === 1 ? '' : 's'}${groupingContext}${viewContext}${lostTasks.length ? ` · ${lostTasks.length} task${lostTasks.length === 1 ? '' : 's'} in Lost tasks` : ''}`;
      resultCount.setAttribute('aria-label', filterCount
        ? !allTasks.length
          ? 'No tasks on this board.'
          : tasks.length === 0
          ? `No tasks match ${filterDescription}. ${outsideTaskText}, ${totalTaskText}.`
          : `${matchedTaskText}, ${lostLaneTaskText}, ${totalTaskText}`
        : `${allTasks.length} task${allTasks.length === 1 ? '' : 's'} on this board${kanbanGroupBy === 'agent' ? ', grouped by agent' : ''}${kanbanActiveView ? `, saved view ${kanbanActiveView}` : ''}${lostTasks.length ? `, ${lostTasks.length} task${lostTasks.length === 1 ? '' : 's'} in Lost tasks` : ''}`);
      let resultAnnouncement = $('kanban-result-announcement');
      if (!resultAnnouncement) {
        resultAnnouncement = document.createElement('span'); resultAnnouncement.id = 'kanban-result-announcement'; resultAnnouncement.className = 'sr-only';
        resultAnnouncement.setAttribute('aria-live', 'polite'); resultAnnouncement.setAttribute('aria-atomic', 'true');
        resultCount.after(resultAnnouncement);
      }
      const announcement = resultCount.getAttribute('aria-label') || resultCount.textContent;
      clearTimeout(kanbanResultAnnouncementTimer);
      if (announcement !== lastKanbanResultAnnouncement) {
        kanbanResultAnnouncementTimer = setTimeout(() => {
          if (announcement === lastKanbanResultAnnouncement) return;
          lastKanbanResultAnnouncement = announcement;
          resultAnnouncement.textContent = announcement;
        }, 400);
      }
    }
    let expandAllLanes = document.getElementById('kanban-expand-all-lanes');
    const visibleLaneKeys = lanes.map((lane) => lane.key);
    const anyVisibleLaneCollapsed = taskView === 'kanban' && tasks.length > 0 && visibleLaneKeys.some((key) => kanbanCollapsedLanes.includes(key));
    if (anyVisibleLaneCollapsed) {
      if (!expandAllLanes) {
        expandAllLanes = document.createElement('button'); expandAllLanes.id = 'kanban-expand-all-lanes'; expandAllLanes.type = 'button'; expandAllLanes.className = 'kanban-expand-all';
        expandAllLanes.textContent = 'Expand all lanes'; expandAllLanes.setAttribute('aria-label', 'Expand all Kanban lanes');
        expandAllLanes.setAttribute('aria-describedby', 'kanban-keyboard-help');
      }
      expandAllLanes.onclick = () => {
        kanbanCollapsedLanes = kanbanCollapsedLanes.filter((key) => !visibleLaneKeys.includes(key));
        saveKanbanView(); renderKanban();
        const firstLaneToggle = document.querySelector('#kanban-board .kanban-lane-toggle');
        (firstLaneToggle || $('kanban-board'))?.focus({ preventScroll: true });
        statusText(firstLaneToggle ? 'Expanded all visible lanes. Focus moved to the first lane.' : 'Expanded all visible lanes. Focus returned to the board.');
      };
      expandAllLanes.hidden = false;
      resultCount?.after(expandAllLanes);
    } else if (expandAllLanes) expandAllLanes.hidden = true;
    const toolbar = document.querySelector('.kanban-toolbar');
    let activeFilterSummary = document.getElementById('kanban-active-filters');
    if (!activeFilterSummary) {
      activeFilterSummary = document.createElement('div'); activeFilterSummary.id = 'kanban-active-filters';
      activeFilterSummary.className = 'kanban-active-filters'; activeFilterSummary.setAttribute('aria-label', 'Active filters');
      activeFilterSummary.setAttribute('role', 'group');
      toolbar?.append(activeFilterSummary);
    }
    activeFilterSummary.replaceChildren(); activeFilterSummary.hidden = !activeSummaryVisible;
    const activeFilters = [
      ...(query ? [{ key: 'search', label: `Search: ${$('kanban-search').value.trim()}`, clear: () => { $('kanban-search').value = ''; kanbanSearch = ''; } }] : []),
      ...(filter !== 'all' ? [{ key: 'status', label: filterLabels[filter] || filter, clear: () => { $('kanban-filter').value = 'all'; kanbanFilter = 'all'; } }] : []),
      ...(kanbanPriorityFilter !== 'all' ? [{ key: 'priority', label: `Priority: ${kanbanPriorityFilter}`, clear: () => { kanbanPriorityFilter = 'all'; } }] : []),
      ...(kanbanDueFilter !== 'all' ? [{ key: 'due', label: `Due: ${$('kanban-due-filter').selectedOptions[0]?.textContent || kanbanDueFilter}`, clear: () => { kanbanDueFilter = 'all'; } }] : []),
      ...(kanbanAgentFilter ? [{ key: 'agent', label: `Agent: ${agentOptions.get(kanbanAgentFilter) || kanbanAgentFilter}`, clear: () => { kanbanAgentFilter = ''; } }] : []),
      ...(kanbanRoleFilter ? [{ key: 'role', label: (() => { const role = (state.multiAgentRoles || []).find((item) => item.id === kanbanRoleFilter); const name = role?.title || kanbanRoleFilter; return `Delegation role: ${role?.enabled ? name : `${role ? 'Disabled' : 'Unavailable'} · ${name}`}`; })(), clear: () => { kanbanRoleFilter = ''; } }] : []),
      ...(kanbanLabelFilter ? [{ key: 'label', label: `Label: ${kanbanLabelFilter}`, clear: () => { kanbanLabelFilter = ''; } }] : []),
    ];
    for (const item of activeFilters) {
      const chipIndex = activeFilterSummary.querySelectorAll('button').length;
      const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'kanban-filter-chip';
      chip.dataset.filterKey = item.key;
      chip.textContent = `${item.label} ×`; chip.setAttribute('aria-label', `Clear ${item.label} filter`);
      chip.onclick = () => {
        item.clear(); kanbanActiveView = ''; saveKanbanView(); renderKanban();
        const remaining = [...document.querySelectorAll('#kanban-active-filters > button')];
        (remaining[Math.min(chipIndex, remaining.length - 1)] || $('kanban-search')).focus();
      };
      activeFilterSummary.append(chip);
    }
    if (activeSavedView) {
      const chipIndex = activeFilterSummary.querySelectorAll('button').length;
      const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'kanban-filter-chip';
      chip.dataset.filterKey = 'saved-view';
      chip.textContent = `View: ${activeSavedView.name} ×`;
      chip.setAttribute('aria-label', `Exit saved view ${activeSavedView.name}`);
      chip.onclick = () => {
        clearKanbanNarrowing(); kanbanGroupBy = 'status'; $('kanban-group-by').value = 'status'; saveKanbanView(); renderKanban();
        const remaining = [...document.querySelectorAll('#kanban-active-filters > button')];
        (remaining[Math.min(chipIndex, remaining.length - 1)] || $('kanban-search')).focus();
      };
      activeFilterSummary.append(chip);
    }
    if (kanbanGroupBy === 'agent') {
      const grouping = document.createElement('button'); grouping.type = 'button'; grouping.className = 'kanban-filter-chip';
      grouping.dataset.filterKey = 'grouping';
      grouping.textContent = 'Grouped by agent ×'; grouping.setAttribute('aria-label', 'Clear agent grouping and group by status');
      grouping.onclick = () => { kanbanGroupBy = 'status'; kanbanActiveView = ''; $('kanban-group-by').value = 'status'; saveKanbanView(); renderKanban(); $('kanban-group-by').focus(); };
      activeFilterSummary.append(grouping);
    }
    if (filterChipFocusSnapshot) {
      const chips = [...activeFilterSummary.querySelectorAll('button')];
      const target = chips.find((chip) => chip.dataset.filterKey === filterChipFocusSnapshot.key)
        || chips[Math.min(Math.max(0, filterChipFocusSnapshot.index), chips.length - 1)]
        || $('kanban-search');
      target?.focus({ preventScroll: true });
    }
    if (toolbar) {
      toolbar.dataset.filtered = String(filtersActive);
      toolbar.setAttribute('aria-label', filtersActive
        ? !allTasks.length
          ? kanbanActiveView ? `No tasks on the board; saved view “${kanbanActiveView}” is active` : 'No tasks on the board; filters are active'
          : tasks.length === 0
          ? `No tasks match ${filterDescription}; ${outsideTaskText}, ${toolbarTotalTaskText}`
          : `Task view active: ${matchedTaskText}, ${lostLaneTaskText}, ${toolbarTotalTaskText}`
        : kanbanGroupBy === 'agent' ? 'Tasks grouped by agent; no filters active'
          : kanbanActiveView ? `Saved view ${kanbanActiveView}; no filters active` : 'Find and filter tasks');
    }
    const resetBoardView = $('kanban-reset');
    resetBoardView.hidden = !filtersActive;
    resetBoardView.textContent = kanbanActiveView ? 'Reset saved view' : query ? 'Clear search and filters' : 'Clear filters';
    resetBoardView.title = kanbanActiveView
      ? 'Exit the saved view, clear its search and filters, and return to status grouping.'
      : query ? 'Clear the search text and all task filters.' : 'Clear all task filters and return to all tasks.';
    resetBoardView.setAttribute('aria-label', resetBoardView.textContent);
    if (!tasks.length && !allTasks.length) {
      const empty = document.createElement('section'); empty.className = 'kanban-board-empty'; empty.setAttribute('role', 'region');
      const title = document.createElement('strong'); title.id = 'kanban-board-empty-title'; title.setAttribute('role', 'heading'); title.setAttribute('aria-level', '2'); empty.setAttribute('aria-labelledby', title.id);
      const message = document.createElement('p'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
      const action = document.createElement('button'); action.type = 'button';
      const actions = document.createElement('div'); actions.className = 'kanban-empty-actions';
      if (!allTasks.length) {
        const hasArchivedTasks = state.tasks.some((task) => task.archived);
        title.textContent = !state.hasWorkspace ? 'Open a project folder to get started' : hasArchivedTasks ? 'No active tasks on this board' : 'Start with one clear task';
        message.textContent = !state.hasWorkspace
          ? 'Add a project folder before creating tasks. Its local board will hold task drafts, queue state and run history.'
          : hasArchivedTasks
            ? 'All existing tasks are archived, so they’re hidden from the board, queue, search and saved-view counts. Archiving keeps them out of active work; create a new task draft to continue.'
            : 'Describe an outcome and optionally assign an agent. Saving creates a draft. To run it, queue and start it or choose Run; confirmation follows the task’s approval setting.';
        action.textContent = state.hasWorkspace ? 'Create quick task' : 'Open project folders'; action.className = 'primary'; action.onclick = createQuickTask;
        if (state.hasWorkspace) action.setAttribute('aria-label', 'Create a quick task from the empty Kanban board');
        actions.append(action);
        if (state.hasWorkspace) {
          const teamAction = document.createElement('button'); teamAction.type = 'button'; teamAction.textContent = 'Plan a team'; teamAction.onclick = () => $('open-team-planner').click();
          actions.append(teamAction);
        }
      } else {
        title.textContent = activeSavedView ? `No tasks in “${activeSavedView.name}”` : 'No tasks match this view';
        message.textContent = activeSavedView
          ? `Saved view “${activeSavedView.name}” has no matching tasks. Reset the view to see every active task, or clear the search and filters.`
          : query ? `No task matches “${$('kanban-search').value.trim()}” and the current filters. Remove a filter chip above or clear the search and filters.` : 'No task matches the current filters. Remove a filter chip above or clear the search and filters.';
        const clearSearchOnly = !!query && !activeSavedView && allTasks.length > 0;
        action.textContent = clearSearchOnly ? 'Clear search' : activeSavedView ? 'Reset saved view' : resetBoardView.textContent;
        action.title = clearSearchOnly ? 'Remove the search text and keep the other filters.' : activeSavedView ? 'Exit the saved view and show all active tasks.' : resetBoardView.title;
        action.setAttribute('aria-label', clearSearchOnly ? 'Clear search and keep other filters' : action.textContent);
        action.onclick = () => {
          if (!clearSearchOnly) {
            resetBoardView.click();
            statusText(`Kanban view reset. ${allTasks.length} active task${allTasks.length === 1 ? '' : 's'} shown.`);
            return;
          }
          $('kanban-search').value = ''; kanbanSearch = ''; kanbanActiveView = ''; saveKanbanView(); renderKanban(); $('kanban-search').focus({ preventScroll: true });
          statusText('Search cleared. Other Kanban filters remain active.');
        };
        actions.append(action);
      }
      empty.append(title, message, actions); host.append(empty);
      host.scrollLeft = scrollSnapshot.left; host.scrollTop = scrollSnapshot.top;
      syncKanbanTopScroll(); restoreBoardFocus(); return;
    }
    for (const lane of lanes) {
      const column = document.createElement('section');
      const collapsed = kanbanCollapsedLanes.includes(lane.key);
      column.className = `kanban-column${collapsed ? ' is-collapsed' : ''}`;
      column.dataset.laneKey = lane.key;
      column.setAttribute('role', 'group');
      column.setAttribute('aria-label', `${lane.title} lane`);
      const laneGuidance = lane.key === 'lost'
        ? kanbanGroupBy === 'agent'
          ? filtersActive
            ? 'Tasks hidden by active filters or a saved view. Reset the view to return them to their assigned agent lanes.'
            : 'No tasks belong in this lane when the full agent view is shown.'
          : filtersActive
            ? 'Tasks outside the active filters or saved view, plus tasks with an unrecognized lifecycle state. Reset the view to reveal filtered tasks; unrecognized statuses remain in Lost tasks.'
            : 'Tasks with an unrecognized lifecycle state. Open a task to inspect its saved state; clearing filters does not change its status.'
        : kanbanGroupBy === 'agent'
          ? `Tasks assigned to ${lane.title}. Work still follows its saved lifecycle and run-approval requirements.`
          : ({
          backlog: 'Draft tasks that have not been queued.',
          ready: `Queued or scheduled tasks. Queue start and readiness checks still apply. ${mixedQueueApprovalGuidance()}`,
          'in-progress': 'Running tasks and paused sessions without an unanswered question or inbox decision. Those tasks appear in Needs attention and keep their lifecycle status on the card.',
          review: 'Agent runs have finished; tasks remain in Review until you approve the saved result. Approval marks a task completed and may unblock its dependent tasks.',
          done: 'Completed tasks, including tasks marked done manually. Check the worktree integration state separately.',
          attention: 'Tasks with an unanswered agent question, pending inbox decision, or failed, cancelled or interrupted work. Result approvals stay in Review, and overdue tasks stay in their lifecycle lane. Cards keep their lifecycle status and return to that lane when the attention reason is resolved.',
        })[lane.key] || 'Tasks grouped by saved task state.';
      column.setAttribute('aria-description', laneGuidance);
      column.title = laneGuidance;
      const heading = document.createElement('div'); heading.className = 'kanban-column-title';
      const title = document.createElement('strong'); title.textContent = lane.title;
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'kanban-lane-toggle'; toggle.textContent = collapsed ? '+' : '−';
      toggle.dataset.laneKey = lane.key;
      toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${lane.title} lane`);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-description', laneGuidance);
      toggle.title = `${collapsed ? 'Expand' : 'Collapse'} ${lane.title}`;
      toggle.onclick = () => {
        kanbanCollapsedLanes = collapsed ? kanbanCollapsedLanes.filter((key) => key !== lane.key) : [...kanbanCollapsedLanes, lane.key];
        saveKanbanView(); renderKanban();
        [...host.querySelectorAll('.kanban-lane-toggle')].find((item) => item.dataset.laneKey === lane.key)?.focus();
      };
      const count = document.createElement('span'); count.className = 'badge';
      const laneTasks = lane.key === 'lost' ? allTasks.filter(lane.matches) : tasks.filter((task) => lane.matches ? lane.matches(task) : lane.statuses.includes(task.status));
      const laneOrder = kanbanTaskOrderByWorkspace[state.workspaceRoot || '']?.[lane.key] || [];
      const orderRank = new Map(laneOrder.map((id, index) => [id, index]));
      const entries = laneTasks.sort((a, b) => (orderRank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (orderRank.get(b.id) ?? Number.MAX_SAFE_INTEGER) || ({ urgent: 0, high: 1, normal: 2, low: 3 }[a.priority] ?? 2) - ({ urgent: 0, high: 1, normal: 2, low: 3 }[b.priority] ?? 2) || (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') || b.updatedAt - a.updatedAt);
      const total = lane.key === 'lost' ? allTasks.filter(lane.matches).length : allTasks.filter((task) => lane.matches ? lane.matches(task) : lane.statuses.includes(task.status)).length;
      count.textContent = filtersActive ? `${entries.length}/${total}` : String(total);
      const countDescription = filtersActive ? `${entries.length} task${entries.length === 1 ? '' : 's'} shown of ${total} total` : `${total} task${total === 1 ? '' : 's'}`;
      toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${lane.title} lane · ${countDescription}`);
      toggle.title = `${collapsed ? 'Expand' : 'Collapse'} ${lane.title} · ${countDescription}`;
      count.setAttribute('aria-label', `${lane.title} lane: ${countDescription}${collapsed ? ', collapsed' : ''}`);
      count.title = `${countDescription} in ${lane.title}${collapsed ? ' · lane collapsed' : ''}`;
      heading.append(title);
      if (kanbanGroupBy === 'agent' && lane.key !== 'lost') {
        const laneTasks = allTasks.filter((task) => lane.matches(task));
        const runningCount = laneTasks.filter((task) => task.status === 'running').length;
        const queuedCount = laneTasks.filter((task) => task.status === 'queued').length;
        const scheduledCount = laneTasks.filter((task) => task.status === 'scheduled').length;
        const attentionCount = laneTasks.filter(needsHumanAttention).length;
        const workload = document.createElement('small'); workload.className = 'kanban-agent-workload';
        const attentionText = `${attentionCount} task${attentionCount === 1 ? '' : 's'} need${attentionCount === 1 ? 's' : ''} attention`;
        const attentionAccessible = `${attentionCount} task${attentionCount === 1 ? '' : 's'} need${attentionCount === 1 ? 's' : ''} attention`;
        workload.textContent = `All · ${runningCount} running · ${queuedCount} queued · ${scheduledCount} scheduled · ${attentionText}`;
        workload.title = `${runningCount} running task${runningCount === 1 ? '' : 's'}, ${queuedCount} queued task${queuedCount === 1 ? '' : 's'}, ${scheduledCount} scheduled task${scheduledCount === 1 ? '' : 's'}, ${attentionAccessible} overall.`;
        workload.setAttribute('aria-label', `Overall workload: ${runningCount} running task${runningCount === 1 ? '' : 's'}, ${queuedCount} queued task${queuedCount === 1 ? '' : 's'}, ${scheduledCount} scheduled task${scheduledCount === 1 ? '' : 's'}, ${attentionAccessible}`);
        heading.append(workload);
      }
      heading.append(toggle, count);
      const savedColumnWidth = kanbanColumnWidthsByWorkspace[kanbanColumnWorkspaceRoot()]?.[lane.key];
      if (!collapsed && savedColumnWidth) column.style.flexBasis = `${savedColumnWidth}px`;
      const resizer = document.createElement('div'); resizer.className = 'kanban-column-resizer'; resizer.dataset.laneKey = lane.key;
      resizer.hidden = collapsed;
      resizer.setAttribute('role', 'separator'); resizer.setAttribute('aria-orientation', 'vertical'); resizer.tabIndex = collapsed ? -1 : 0;
      resizer.setAttribute('aria-label', `Resize ${lane.title} lane`);
      resizer.setAttribute('aria-description', 'Drag the divider horizontally to resize. Use Left and Right Arrow keys, Shift for larger steps, Home for minimum width, End for maximum width, or double-click to restore the responsive default.');
      resizer.setAttribute('aria-valuemin', String(KANBAN_COLUMN_WIDTH_MIN)); resizer.setAttribute('aria-valuemax', String(KANBAN_COLUMN_WIDTH_MAX));
      resizer.setAttribute('aria-valuenow', String(savedColumnWidth || defaultKanbanColumnWidth()));
      resizer.setAttribute('aria-valuetext', `${savedColumnWidth || defaultKanbanColumnWidth()} pixels wide`);
      resizer.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End');
      resizer.title = 'Drag to resize. Use Left and Right Arrow keys; hold Shift for larger steps. Double-click to reset.';
      resizer.addEventListener('pointerdown', (event) => {
        if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return;
        event.preventDefault(); event.stopPropagation();
        resizer.focus({ preventScroll: true });
        const startingWidth = Math.round(column.getBoundingClientRect().width) || kanbanColumnWidth(lane.key);
        const startX = event.clientX;
        let currentWidth = startingWidth;
        let changed = false;
        let finished = false;
        host.classList.add('is-resizing-lane'); resizer.classList.add('is-resizing');
        try { resizer.setPointerCapture(event.pointerId); } catch {}
        const move = (moveEvent) => {
          if (moveEvent.pointerId !== event.pointerId) return;
          const nextWidth = boundedKanbanColumnWidth(startingWidth + moveEvent.clientX - startX);
          if (nextWidth === currentWidth) return;
          currentWidth = nextWidth; changed = true;
          rememberKanbanColumnWidth(lane.key, nextWidth);
          column.style.flexBasis = `${nextWidth}px`;
          resizer.setAttribute('aria-valuenow', String(nextWidth)); resizer.setAttribute('aria-valuetext', `${nextWidth} pixels wide`);
          syncKanbanTopScroll();
        };
        const finish = (finishEvent) => {
          if (finished || finishEvent.pointerId !== event.pointerId) return;
          finished = true;
          resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', finish);
          resizer.removeEventListener('pointercancel', finish); resizer.removeEventListener('lostpointercapture', finish);
          host.classList.remove('is-resizing-lane'); resizer.classList.remove('is-resizing');
          if (changed) saveKanbanView();
          syncKanbanTopScroll();
        };
        resizer.addEventListener('pointermove', move);
        resizer.addEventListener('pointerup', finish);
        resizer.addEventListener('pointercancel', finish);
        resizer.addEventListener('lostpointercapture', finish);
      });
      resizer.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const currentWidth = kanbanColumnWidth(lane.key);
        const step = event.shiftKey ? 48 : 16;
        let nextWidth;
        if (event.key === 'ArrowLeft') nextWidth = currentWidth - step;
        else if (event.key === 'ArrowRight') nextWidth = currentWidth + step;
        else if (event.key === 'Home') nextWidth = KANBAN_COLUMN_WIDTH_MIN;
        else if (event.key === 'End') nextWidth = KANBAN_COLUMN_WIDTH_MAX;
        else return;
        event.preventDefault(); event.stopPropagation();
        const boundedWidth = boundedKanbanColumnWidth(nextWidth);
        rememberKanbanColumnWidth(lane.key, boundedWidth);
        column.style.flexBasis = `${boundedWidth}px`;
        resizer.setAttribute('aria-valuenow', String(boundedWidth)); resizer.setAttribute('aria-valuetext', `${boundedWidth} pixels wide`);
        saveKanbanView(); syncKanbanTopScroll();
      });
      resizer.addEventListener('dblclick', (event) => {
        event.preventDefault(); event.stopPropagation();
        const root = kanbanColumnWorkspaceRoot();
        if (kanbanColumnWidthsByWorkspace[root]) delete kanbanColumnWidthsByWorkspace[root][lane.key];
        column.style.removeProperty('flex-basis');
        const width = defaultKanbanColumnWidth();
        resizer.setAttribute('aria-valuenow', String(width)); resizer.setAttribute('aria-valuetext', `${width} pixels wide`);
        saveKanbanView(); syncKanbanTopScroll();
      });
      column.append(heading, resizer);
      if (!entries.length) {
        const empty = document.createElement('p'); empty.className = 'kanban-empty';
        empty.textContent = lane.key === 'lost'
          ? kanbanGroupBy === 'agent'
            ? filtersActive ? 'No tasks are outside the current view.' : 'All tasks are shown in their assigned agent lanes.'
            : filtersActive ? 'No tasks are outside the current view or have an unrecognized status.' : 'Tasks with an unrecognized status will appear here.'
          : kanbanGroupBy === 'agent'
          ? filtersActive ? 'No tasks assigned to this agent match the current filters.' : 'No tasks assigned to this agent.'
          : ({
            backlog: filtersActive ? 'No drafts match the current filters.' : 'No drafts yet. Create a task to get started.',
            ready: filtersActive ? 'No queued or scheduled tasks match the current filters.' : 'Queued and scheduled tasks will appear here.',
            'in-progress': filtersActive ? 'No running or paused tasks match the current filters.' : 'Running and paused tasks will appear here.',
            review: filtersActive ? 'No tasks awaiting review match the current filters.' : 'Completed tasks awaiting your review will appear here.',
            done: filtersActive ? 'No completed tasks match the current filters.' : 'Completed tasks will appear here. Agent-run completion and worktree integration are shown separately.',
            attention: filtersActive ? 'No failed, cancelled or interrupted tasks match the current filters.' : 'Failed, cancelled and interrupted tasks will appear here.',
          })[lane.key] || 'No tasks in this lane.';
        column.append(empty);
        if (lane.key === 'backlog' && kanbanGroupBy !== 'agent' && !filtersActive && state.hasWorkspace) {
          const create = document.createElement('button'); create.type = 'button'; create.className = 'kanban-lane-create';
          create.textContent = 'Create task'; create.onclick = createQuickTask;
          column.append(create);
        }
      }
      for (const [taskIndex, task] of entries.entries()) {
        const card = document.createElement('article'); card.className = 'kanban-task'; card.dataset.taskId = task.id; card.dataset.status = task.status;
        const statusLabel = taskStatusLabel(task);
        const priorityLabel = ({ urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' })[task.priority] || 'Normal';
        const attentionReasons = humanAttentionReasons(task);
        const pendingMessages = (task.messages || []).filter((message) => ['pending', 'uncertain'].includes(message.status));
        const pendingHandoffs = pendingMessages.filter((message) => message.kind !== 'status_request');
        const pendingStatusRequests = pendingMessages.filter((message) => message.kind === 'status_request');
        const ownerNameLabel = agentOptions.get(taskAgentKey(task)) || taskAgentName(task);
        const delegatedRoles = taskDelegationRoles(task).map((role) => role.title || role.name).filter(Boolean);
        const verificationChecks = task.status === 'review' && Array.isArray(task.verificationChecks) ? task.verificationChecks : [];
        const passedVerificationChecks = verificationChecks.filter((check) => check.status === 'passed').length;
        const currentVerificationReport = !!task.runAttemptId && task.verificationRunAttemptId === task.runAttemptId;
        const verificationDescription = verificationChecks.length
          ? ` Verification: ${verificationChecks.length} check${verificationChecks.length === 1 ? '' : 's'}, ${passedVerificationChecks} passed, ${verificationChecks.length - passedVerificationChecks} not passing; ${currentVerificationReport ? 'latest attempt report' : 'older or unlinked report'}.`
          : '';
        const awaitingHumanReview = task.status === 'review';
        const hasUpcomingReviewGate = task.reviewRequired && !['completed', 'cancelled'].includes(task.status);
        const worktreeIntegrationLabel = task.worktree
          ? task.worktree.status === 'ready' ? `Worktree ${task.worktree.branch || '(branch unavailable)'} ready · not integrated`
            : task.worktree.status === 'merged' ? `Integrated · merged${task.worktree.mergeCommit ? ` · ${task.worktree.mergeCommit.slice(0, 8)}` : ''}`
              : `Not integrated · worktree closed, branch ${task.worktree.branch || '(unavailable)'} kept`
          : '';
        const inboxDescription = pendingMessages.length
          ? ` Inbox: ${pendingHandoffs.length} handoff${pendingHandoffs.length === 1 ? '' : 's'}, ${pendingStatusRequests.length} status request${pendingStatusRequests.length === 1 ? '' : 's'}.`
          : '';
        const reviewStateDescription = awaitingHumanReview ? '. Awaiting human review' : hasUpcomingReviewGate ? '. A human review gate applies before dependent tasks can run' : '';
        const taskStateDescription = `Task status: ${statusLabel}. Priority: ${priorityLabel}${task.dueDate ? `. ${taskDueDateLabel(task)}` : ''}. Assigned to ${ownerNameLabel}${delegatedRoles.length ? `; delegated roles: ${delegatedRoles.join(', ')}` : ''}${attentionReasons.length ? `. Needs attention: ${attentionReasons.join('; ')}` : ''}${reviewStateDescription}${verificationDescription}${worktreeIntegrationLabel ? `. ${worktreeIntegrationLabel}` : ''}${statusLabel === 'Marked done manually' ? '. The More details disclosure contains the completion note' : ''}.${inboxDescription}`;
        card.draggable = false;
        card.title = '';
        card.addEventListener('dragstart', (event) => {
          if (event.target !== name) { event.preventDefault(); return; }
          draggingKanbanTaskId = task.id;
          event.dataTransfer?.setData('text/plain', task.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          card.classList.add('is-dragging');
          statusText(`Dragging “${task.title}”. Drop in this lane to reorder, or in another status lane to change its state when that move is available.`);
        });
        card.tabIndex = host.querySelector('.kanban-task') ? -1 : 0;
        card.setAttribute('role', 'group');
        card.setAttribute('aria-labelledby', `kanban-task-title-${task.id}`);
        card.setAttribute('aria-keyshortcuts', `ArrowUp ArrowDown ArrowLeft ArrowRight Enter${state.queueActive ? '' : ' Alt+Shift+ArrowUp Alt+Shift+ArrowDown'}`);
        const kanbanMoveHelp = kanbanGroupBy === 'status' ? ' Status changes are available through task actions or by dragging to an eligible status lane.' : '';
        card.setAttribute('aria-description', `Visible task ${taskIndex + 1} of ${entries.length} in ${lane.title}. ${taskStateDescription} Press Enter to activate the task’s main action. Use Up and Down Arrow within this lane; at a lane edge they focus the nearest task in the next populated lane. Left and Right Arrow also focus the nearest task in the next populated lane.${state.queueActive ? ' Reordering is unavailable while the queue is active.' : ` Use Alt+Shift+Up or Down Arrow to reorder within this lane.${kanbanMoveHelp}`} When a card disclosure is open, press Escape from a button, link or summary inside it to close it and return focus to the card.`);
        card.addEventListener('focus', () => {
          for (const other of host.querySelectorAll('.kanban-task')) other.tabIndex = other === card ? 0 : -1;
        });
        card.addEventListener('keydown', (event) => {
          if (event.target !== card) {
            if (event.key === 'Escape' && event.target.closest('button,a,summary')) {
              const disclosure = event.target.closest('details');
              if (disclosure?.open) { disclosure.open = false; event.preventDefault(); card.focus(); }
            }
            return;
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            const primaryAction = card.querySelector('[data-kanban-primary-action]');
            if (primaryAction && !primaryAction.disabled) primaryAction.click();
            else statusText(primaryAction?.title || (taskNavigationBusy(task) ? activeWorkWaitLabel() : 'No task action is currently available.'), true);
          } else if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && !state.queueActive && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            moveKanbanTaskWithinLane(task.id, column, lane, event.key === 'ArrowDown' ? 1 : -1);
            event.preventDefault();
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const cards = [...column.querySelectorAll('.kanban-task')];
            const index = cards.indexOf(card), next = cards[index + (event.key === 'ArrowDown' ? 1 : -1)];
            if (next) { next.focus(); event.preventDefault(); }
            else {
              const columns = [...host.querySelectorAll('.kanban-column')];
              const direction = event.key === 'ArrowDown' ? 1 : -1;
              const origin = card.getBoundingClientRect().left + card.getBoundingClientRect().width / 2;
              let laneIndex = columns.indexOf(column) + direction, adjacent = null;
              while (laneIndex >= 0 && laneIndex < columns.length && !adjacent) {
                const candidates = [...columns[laneIndex].querySelectorAll('.kanban-task')].filter((candidate) => candidate.getClientRects().length > 0);
                adjacent = candidates.reduce((best, candidate) => {
                  const rect = candidate.getBoundingClientRect(), distance = Math.abs(rect.left + rect.width / 2 - origin);
                  return !best || distance < best.distance ? { card: candidate, distance } : best;
                }, null)?.card || null;
                laneIndex += direction;
              }
              if (adjacent) {
                const hostRect = host.getBoundingClientRect(), nextRect = adjacent.getBoundingClientRect(), margin = 6;
                const horizontalDelta = nextRect.left < hostRect.left + margin ? nextRect.left - hostRect.left - margin : nextRect.right > hostRect.right - margin ? nextRect.right - hostRect.right + margin : 0;
                if (horizontalDelta) { host.scrollBy({ left: horizontalDelta, behavior: 'auto' }); syncKanbanTopScroll(); }
                adjacent.focus({ preventScroll: true }); event.preventDefault();
              }
            }
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const columns = [...host.querySelectorAll('.kanban-column')];
            const direction = event.key === 'ArrowRight' ? 1 : -1;
            const origin = card.getBoundingClientRect().top + card.getBoundingClientRect().height / 2;
            let laneIndex = columns.indexOf(column) + direction, next = null;
            while (laneIndex >= 0 && laneIndex < columns.length && !next) {
              const cards = [...columns[laneIndex].querySelectorAll('.kanban-task')].filter((candidate) => candidate.getClientRects().length > 0);
              next = cards.reduce((best, candidate) => {
                const rect = candidate.getBoundingClientRect(), distance = Math.abs(rect.top + rect.height / 2 - origin);
                return !best || distance < best.distance ? { card: candidate, distance } : best;
              }, null)?.card || null;
              laneIndex += direction;
            }
            if (next) {
              const hostRect = host.getBoundingClientRect(), nextRect = next.getBoundingClientRect(), margin = 6;
              const horizontalDelta = nextRect.left < hostRect.left + margin ? nextRect.left - hostRect.left - margin : nextRect.right > hostRect.right - margin ? nextRect.right - hostRect.right + margin : 0;
              if (horizontalDelta) host.scrollBy({ left: horizontalDelta, behavior: 'auto' });
              next.focus({ preventScroll: true }); event.preventDefault();
            }
          }
        });
        const cardHead = document.createElement('div'); cardHead.className = 'kanban-task-head';
        const compact = kanbanCollapsedTasks.has(task.id); if (compact) card.classList.add('is-compact');
        const name = document.createElement('strong'); name.id = `kanban-task-title-${task.id}`; name.textContent = task.title;
        name.draggable = !state.queueActive && !pendingTaskMove;
        let titleWasDragged = false;
        name.title = state.queueActive ? 'Click to open task configuration.' : kanbanGroupBy === 'status'
          ? 'Click to open task configuration, drag within a lane to reorder, or drag to another status lane when the task can move there.'
          : 'Click to open task configuration, or drag the title to reorder within this agent lane.';
        name.addEventListener('dragstart', () => { titleWasDragged = true; });
        name.addEventListener('click', () => {
          if (titleWasDragged) { titleWasDragged = false; return; }
          card.focus({ preventScroll: true });
          if (taskNavigationBusy(task)) { statusText(activeWorkWaitLabel(), true); return; }
          post('editTask', { id: task.id });
        });
        name.addEventListener('dragend', () => {
          const currentStatus = $('status')?.textContent || '';
          if (currentStatus.startsWith(`Reordering “${task.title}”`) || currentStatus.startsWith(`Dragging “${task.title}”`) || currentStatus.startsWith('Drop in ')) statusText(`Moving “${task.title}” was cancelled; its state and position are unchanged.`);
          draggingKanbanTaskId = ''; card.classList.remove('is-dragging');
          for (const laneNode of host.querySelectorAll('.kanban-column')) { laneNode.classList.remove('is-drop-target'); laneNode.removeAttribute('data-drop-kind'); }
          setTimeout(() => { titleWasDragged = false; }, 0);
        });
        const status = document.createElement('span'); status.className = 'badge kanban-task-status'; status.dataset.status = task.status;
        status.textContent = statusLabel;
        status.title = task.status === 'completed'
          ? taskStatusLabel(task) === 'Marked done manually'
            ? task.worktree ? 'Marked done manually; open More details for the completion note and check the worktree integration state below.' : 'Marked done manually; open More details for the completion note.'
            : task.worktree ? 'Agent run completed; check the worktree integration state below.' : 'Agent run completed.'
          : task.status === 'paused' && task.pendingQuestion ? 'The agent is waiting for your answer.' : `Task state: ${taskStatusLabel(task)}`;
        const priority = document.createElement('span'); priority.className = 'priority-badge'; priority.dataset.priority = task.priority || 'normal'; priority.textContent = priorityLabel;
        const statePills = document.createElement('div'); statePills.className = 'kanban-card-pills'; statePills.append(status, priority);
        if (task.dueDate) {
          const due = document.createElement('span'); due.className = 'kanban-due-date';
          const dueLabel = formatDueDate(task.dueDate);
          const dueState = dueDateState(task.dueDate, task.status);
          due.dataset.state = dueState; due.textContent = taskDueDateLabel(task);
          due.title = `Task due date: ${dueLabel}`; due.setAttribute('aria-label', due.textContent);
          statePills.append(due);
        }
        if (task.worktree) {
          const integrationBadge = document.createElement('span'); integrationBadge.className = 'kanban-compact-integration';
          integrationBadge.dataset.status = task.worktree.status;
          integrationBadge.textContent = task.worktree.pullRequest ? `Draft PR #${task.worktree.pullRequest.number}` : task.worktree.status === 'ready' ? 'Not integrated'
            : task.worktree.status === 'merged' ? 'Integrated' : 'Branch kept';
          integrationBadge.title = worktreeIntegrationLabel;
          integrationBadge.setAttribute('aria-label', worktreeIntegrationLabel);
          statePills.append(integrationBadge);
        }
        const discussionCount = (task.comments || []).length;
        if (discussionCount) {
          const discussionBadge = document.createElement('button'); discussionBadge.type = 'button'; discussionBadge.className = 'kanban-discussion-badge';
          discussionBadge.textContent = `💬 ${discussionCount}`;
          discussionBadge.setAttribute('aria-label', `Open discussion with ${discussionCount} comment${discussionCount === 1 ? '' : 's'} for ${task.title}`);
          discussionBadge.title = `Open the task discussion · ${discussionCount} comment${discussionCount === 1 ? '' : 's'}`;
          discussionBadge.onclick = () => {
            discussion.open = true; discussion.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
            const input = discussion.querySelector('textarea');
            if (input?.disabled) statusText(discussionUnavailableReason || 'The comment box is unavailable.', true);
            else input?.focus({ preventScroll: true });
          };
          statePills.append(discussionBadge);
        }
        const prerequisiteTasks = (task.dependsOn || []).map((id) => state.tasks.find((candidate) => candidate.id === id)).filter(Boolean);
        const unresolvedPrerequisites = prerequisiteTasks.filter((prerequisite) => prerequisite.status !== 'completed');
        if (unresolvedPrerequisites.length) {
          const blockedPrerequisites = unresolvedPrerequisites.filter((prerequisite) => prerequisite.archived || ['failed', 'cancelled', 'interrupted'].includes(prerequisite.status));
          const dependency = document.createElement('button'); dependency.type = 'button'; dependency.className = 'kanban-dependency-badge';
          dependency.dataset.state = blockedPrerequisites.length ? 'blocked' : 'waiting';
          dependency.textContent = blockedPrerequisites.length
            ? `Blocked · ${blockedPrerequisites.length}${blockedPrerequisites.length < unresolvedPrerequisites.length ? ` of ${unresolvedPrerequisites.length}` : ''} prerequisite${blockedPrerequisites.length === 1 ? '' : 's'}`
            : `Waiting · ${unresolvedPrerequisites.length} prerequisite${unresolvedPrerequisites.length === 1 ? '' : 's'}`;
          const details = unresolvedPrerequisites.map((prerequisite) => {
            const stateLabel = taskStatusLabel(prerequisite);
            return `${prerequisite.title} (${prerequisite.archived ? `archived · ${stateLabel}` : stateLabel})`;
          });
          dependency.title = `${details.join('; ')} · Show prerequisite details`;
          dependency.setAttribute('aria-label', blockedPrerequisites.length
            ? `Blocked by ${blockedPrerequisites.length < unresolvedPrerequisites.length ? `${blockedPrerequisites.length} of ${unresolvedPrerequisites.length}` : unresolvedPrerequisites.length} unresolved prerequisite${unresolvedPrerequisites.length === 1 ? '' : 's'}: ${details.join('; ')}. Show prerequisite details.`
            : `Waiting on ${details.join('; ')}. Show prerequisite details.`);
          dependency.onclick = () => {
            if (kanbanCollapsedTasks.has(task.id)) { kanbanCollapsedTasks.delete(task.id); saveKanbanView(); renderKanban(); }
            const currentCard = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === task.id);
            const disclosure = currentCard?.querySelector('.kanban-task-details');
            if (!disclosure) { statusText('Prerequisite details are unavailable in this task card.', true); return; }
            disclosure.open = true;
            disclosure.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
            const needsRow = disclosure.querySelector('.kanban-task-relations[data-relation="needs"]');
            let prerequisiteLink = [...(needsRow?.querySelectorAll('button') || [])].find((item) => item.getClientRects().length > 0);
            if (!prerequisiteLink) {
              const additional = needsRow?.querySelector('details');
              if (additional) {
                additional.open = true;
                prerequisiteLink = [...additional.querySelectorAll('button')].find((item) => item.getClientRects().length > 0);
              }
            }
            if (prerequisiteLink) prerequisiteLink.focus({ preventScroll: true });
            else {
              disclosure.querySelector('summary')?.focus({ preventScroll: true });
              statusText(unresolvedPrerequisites.every((prerequisite) => prerequisite.archived)
                ? 'All unresolved prerequisites are archived and shown without open-task links.'
                : 'No open prerequisite link is shown here. Open task configuration to inspect the full dependency list.', true);
            }
          };
          statePills.append(dependency);
        }
        if (task.status === 'queued' && !unresolvedPrerequisites.length) {
          const blockedReason = taskRunBlockedReason(task);
          if (blockedReason) {
            const waiting = document.createElement('span'); waiting.className = 'kanban-queue-wait-badge';
            waiting.textContent = `Waiting · ${taskRunBlockerLabel(task)}`;
            waiting.title = blockedReason;
            waiting.setAttribute('aria-label', `Queue waiting: ${blockedReason}`);
            statePills.append(waiting);
          }
        }
        if (attentionReasons.length) {
          card.dataset.attention = 'true';
          const attention = document.createElement('span'); attention.className = 'kanban-attention-label';
          attention.textContent = `Needs you · ${attentionReasons[0]}${attentionReasons.length > 1 ? ` · +${attentionReasons.length - 1}` : ''}`;
          attention.title = `All attention reasons: ${attentionReasons.join('; ')}`;
          attention.setAttribute('aria-label', `Needs human attention: ${attentionReasons.join('; ')}`);
          card.append(attention);
          if (attentionReasons.length > 1) {
            const additional = document.createElement('small'); additional.className = 'kanban-attention-additional';
            additional.textContent = `Also needs attention: ${attentionReasons.slice(1).join(' · ')}`;
            card.append(additional);
          }
        }
        if (pendingHandoffs.length) { const handoffBadge = document.createElement('span'); handoffBadge.className = 'kanban-handoff-badge'; handoffBadge.textContent = `${pendingHandoffs.length} handoff${pendingHandoffs.length === 1 ? '' : 's'}`; statePills.append(handoffBadge); }
        if (pendingStatusRequests.length) { const statusBadge = document.createElement('span'); statusBadge.className = 'kanban-handoff-badge'; statusBadge.textContent = `${pendingStatusRequests.length} status request${pendingStatusRequests.length === 1 ? '' : 's'}`; statePills.append(statusBadge); }
        const cardControls = document.createElement('div'); cardControls.className = 'kanban-task-head-controls';
        if (entries.length > 1) {
          const reorderControls = document.createElement('span'); reorderControls.className = 'kanban-task-reorder-touch-group';
          for (const [direction, glyph, label] of [[-1, '↑', 'up'], [1, '↓', 'down']]) {
            const reorder = document.createElement('button'); reorder.type = 'button'; reorder.className = 'kanban-task-reorder-touch task-icon-button'; reorder.dataset.direction = String(direction); reorder.textContent = glyph;
            const boundary = direction < 0 ? taskIndex === 0 : taskIndex === entries.length - 1;
            const unavailable = state.queueActive ? 'Reordering is unavailable while the queue is active.' : boundary ? `This task is already ${direction < 0 ? 'first' : 'last'} in ${lane.title}.` : `Move ${task.title} ${label} in ${lane.title}.`;
            reorder.disabled = state.queueActive || boundary; reorder.title = unavailable; reorder.setAttribute('aria-description', unavailable); reorder.setAttribute('aria-label', `Move ${task.title} ${label} in ${lane.title}`);
            reorder.onclick = () => { if (!reorder.disabled) moveKanbanTaskWithinLane(task.id, column, lane, direction, false); };
            reorderControls.append(reorder);
          }
          cardControls.append(reorderControls);
        }
        const editConfig = document.createElement('button'); editConfig.type = 'button'; editConfig.className = 'kanban-task-config task-icon-button'; editConfig.textContent = 'Edit'; editConfig.title = taskNavigationBusy(task) ? activeWorkWaitLabel() : `Edit task configuration for ${task.title}`; editConfig.setAttribute('aria-label', `Edit task configuration for ${task.title}`); editConfig.setAttribute('aria-description', editConfig.title); editConfig.onclick = () => { if (taskNavigationBusy(task)) { statusText(activeWorkWaitLabel(), true); return; } post('editTask', { id: task.id }); };
        const hasDependents = state.tasks.some((item) => item.dependsOn?.includes(task.id));
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'kanban-task-delete task-icon-button danger'; remove.dataset.taskDelete = 'true'; remove.textContent = pendingTaskDeleteId === task.id ? 'Deleting…' : 'Delete';
        const deleteUnavailableReason = pendingTaskDeleteId
          ? pendingTaskDeleteId === task.id ? 'Deleting this task from the board.' : 'Wait for the current task deletion to finish.'
          : task.status === 'running' ? 'Stop the running task before deleting it.'
            : state.queueActive ? 'Wait for the active task queue to finish before deleting tasks.'
              : hasDependents ? 'Remove this task as a prerequisite from dependent tasks before deleting it.'
                : `Delete ${task.title}`;
        remove.title = deleteUnavailableReason; remove.setAttribute('aria-description', deleteUnavailableReason);
        remove.setAttribute('aria-label', pendingTaskDeleteId === task.id ? `Deleting ${task.title}` : `Delete ${task.title}`); remove.disabled = task.status === 'running' || state.queueActive || hasDependents || !!pendingTaskDeleteId; if (pendingTaskDeleteId === task.id) remove.setAttribute('aria-busy', 'true'); remove.onclick = () => { if (pendingTaskDeleteId || remove.disabled) return; const lane = remove.closest('.kanban-column'), card = remove.closest('.kanban-task'); requestTaskDelete(task, { id: task.id, restoreFocus: document.activeElement === remove, laneKey: lane?.dataset.laneKey || '', index: [...(lane?.querySelectorAll('.kanban-task') || [])].indexOf(card) }); };
        const compactToggle = document.createElement('button'); compactToggle.type = 'button'; compactToggle.className = 'kanban-task-compact-toggle';
        const compactGlyph = document.createElement('span'); compactGlyph.setAttribute('aria-hidden', 'true'); compactGlyph.textContent = compact ? '+' : '−';
        const compactLabel = document.createElement('span'); compactLabel.className = 'kanban-task-compact-label'; compactLabel.setAttribute('aria-hidden', 'true'); compactLabel.textContent = compact ? 'Show details' : 'Hide details';
        compactToggle.append(compactGlyph, compactLabel); compactToggle.setAttribute('aria-expanded', String(!compact)); compactToggle.setAttribute('aria-label', `${compact ? 'Show details for' : 'Hide details for'} task ${task.title}`); compactToggle.title = compact ? 'Show the full task details' : 'Keep the title and short outcome visible';
        compactToggle.onclick = () => {
          if (kanbanCollapsedTasks.has(task.id)) kanbanCollapsedTasks.delete(task.id); else kanbanCollapsedTasks.add(task.id);
          saveKanbanView(); renderKanban();
          document.querySelector(`.kanban-task[data-task-id="${CSS.escape(task.id)}"] .kanban-task-compact-toggle`)?.focus({ preventScroll: true });
        };
        if (task.status === 'failed') {
          const resumeSavedSession = task.executor === 'builtin' && !!task.sessionId;
          const recovery = taskRunButton(resumeSavedSession ? 'Resume' : 'Retry', task);
          recovery.classList.add('kanban-task-recovery-button', 'primary');
          recovery.dataset.kanbanPrimaryAction = 'true';
          recovery.setAttribute('aria-label', `${resumeSavedSession ? 'Resume the saved session for' : 'Retry the failed task'} ${task.title}`);
          cardControls.append(recovery);
        }
        cardControls.append(editConfig, remove, compactToggle); cardHead.append(name, statePills, cardControls); card.append(cardHead);
        const recoveryProgress = state.taskRecoveryProgress?.[task.id];
      if (['failed', 'paused', 'interrupted'].includes(task.status) || recoveryProgress || (task.executor === 'builtin' && task.resolutionBoard)) {
          const hasSavedBuiltinSession = task.executor === 'builtin' && !!task.sessionId;
        const stuckBuiltin = task.executor === 'builtin' && ['failed', 'paused', 'interrupted'].includes(task.status) && (task.status === 'failed' || hasSavedBuiltinSession);
          const isExternalCli = task.executor === 'cli';
          const recoverySummary = document.createElement('section'); recoverySummary.className = 'kanban-failure-summary';
        recoverySummary.setAttribute('aria-label', stuckBuiltin ? 'Resolution Board and task recovery' : 'Failed run and recovery');
          if (recoveryProgress) recoverySummary.setAttribute('aria-busy', 'true');
          const recoveryHeading = document.createElement('strong');
        const boardStatusLabel = { running: 'running', completed: 'completed', review: 'ready for review', needs_input: 'needs input', failed: 'unresolved', cancelled: 'stopped', blocked: 'blocked' };
        recoveryHeading.textContent = recoveryProgress ? `Resolution Board · attempt ${recoveryProgress.attempt} of ${recoveryProgress.limit}` : task.resolutionBoard ? `Resolution Board · ${boardStatusLabel[task.resolutionBoard.status] || task.resolutionBoard.status}` : hasSavedBuiltinSession ? `${task.status === 'failed' ? 'Run failed' : task.status === 'paused' ? 'Task paused' : 'Run interrupted'} · saved session available` : isExternalCli ? 'External CLI run failed' : 'Run failed before a session was saved';
        const recoveryMessage = document.createElement('p');
        const recoveryFallback = task.resolutionBoard?.summary || (task.status === 'paused' && task.pendingQuestion) || task.lastMessage || 'No failure message was recorded. Inspect the attempt details before retrying.';
        recoveryMessage.textContent = recoveryProgress
          ? task.status === 'running' ? 'Read-only board agents are diagnosing the previous failure before the task agent can act.' : task.lastMessage || 'Preparing the next recovery attempt.'
          : recoveryFallback;
          const recoveryGuidance = document.createElement('small');
          recoveryGuidance.textContent = recoveryProgress
          ? 'The task agent acts only after all assigned read-only reports succeed. Existing task approvals and permissions still apply. Use Stop to end recovery.'
            : hasSavedBuiltinSession
            ? 'Resume continues this session. Edit the task first if you need to change its instructions.'
            : isExternalCli
              ? 'Review the task settings and worktree, fix the reported issue, then retry to start a fresh CLI process.'
              : 'Check the task settings and workspace path below. If this is not the project folder, open the correct folder in VS Code, then retry.';
          recoverySummary.append(recoveryHeading, recoveryMessage, recoveryGuidance); card.append(recoverySummary);
        if (stuckBuiltin || task.resolutionBoard) {
          const board = task.resolutionBoard;
          const roleOrder = ['architect', 'tester', 'reviewer', 'implementer', 'optimizer'];
          const roleRank = new Map(roleOrder.map((id, index) => [id, index]));
          const configuredRoles = (state.multiAgentRoles || []).filter(role => role.enabled === true)
            .sort((a, b) => (roleRank.get(a.id) ?? 1000) - (roleRank.get(b.id) ?? 1000));
          const boardAgents = board?.agents || configuredRoles.slice(0, 4).map(role => ({ ...role, status: 'pending', summary: '' }));
          const boardPanel = document.createElement('section'); boardPanel.className = 'kanban-resolution-board'; boardPanel.setAttribute('aria-label', 'Resolution Board agents');
          const boardTitle = document.createElement('strong'); boardTitle.textContent = board ? 'Agent reports' : 'Assigned agents'; boardPanel.append(boardTitle);
          const boardList = document.createElement('ul'); boardList.className = 'kanban-resolution-agents';
          const statusNames = { pending: 'Waiting', running: 'Investigating', complete: 'Report ready', failed: 'Failed', paused: 'Paused', skipped: 'Skipped', cancelled: 'Stopped' };
          for (const agent of boardAgents) {
            const row = document.createElement('li'); row.className = 'kanban-resolution-agent'; row.dataset.status = agent.status;
            const heading = document.createElement('div'); heading.className = 'kanban-resolution-agent-heading';
            const name = document.createElement('strong'); name.textContent = agent.title || agent.id;
            const status = document.createElement('span'); status.textContent = statusNames[agent.status] || 'Waiting';
            heading.append(name, status); row.append(heading);
            if (agent.summary) { const summary = document.createElement('p'); summary.textContent = agent.summary; row.append(summary); }
            boardList.append(row);
          }
          if (!boardAgents.length) { const empty = document.createElement('li'); empty.textContent = 'Enable at least two multi-agent roles to use Auto resolve.'; boardList.append(empty); }
          boardPanel.append(boardList); recoverySummary.append(boardPanel);
        }
          if (!recoveryProgress && !hasSavedBuiltinSession && state.workspaceRoot) {
            const workspacePath = document.createElement('small'); workspacePath.className = 'kanban-failure-workspace';
            workspacePath.textContent = `Current workspace: ${state.workspaceRoot}`; recoverySummary.append(workspacePath);
          }
        if (!recoveryProgress && stuckBuiltin) {
            const retryLimit = Math.min(state.taskRecoveryLimit || 3, Math.max(0, (state.taskAttemptLimit || 20) - (task.attemptHistory || []).length));
            const blocker = taskRunBlockedReason(task);
          const enabledRoleCount = (state.multiAgentRoles || []).filter(role => role.enabled === true).length;
          const unavailable = blocker || (enabledRoleCount < 2 ? 'Enable at least two multi-agent roles before using Auto resolve.' : '') || (retryLimit < 1 ? `This task reached its ${state.taskAttemptLimit || 20}-attempt limit. Inspect the run history before starting a new task.` : '');
          const autoResolve = button(retryLimit ? 'Auto resolve' : 'Attempt limit reached', 'autoResolveTask', task.id, taskWorkBusy() || !!unavailable || taskNavigationBusy(task), { limit: retryLimit });
            autoResolve.classList.add('primary');
          autoResolve.setAttribute('aria-label', retryLimit ? `Auto resolve ${task.title} with the Resolution Board in up to ${retryLimit} attempts` : `Recovery attempt limit reached for ${task.title}`);
          autoResolve.title = unavailable || `Ask the Resolution Board for read-only reports, then let the task agent try up to ${retryLimit} corrections under the task’s existing permissions and approvals.`;
            autoResolve.setAttribute('aria-description', autoResolve.title);
            recoverySummary.append(autoResolve);
          } else if (recoveryProgress) {
            const stopRecovery = button('Stop recovery', 'stopTask', task.id, false);
            stopRecovery.classList.add('kanban-recovery-stop');
            stopRecovery.setAttribute('aria-label', `Stop Resolution Board recovery for ${task.title}`);
            stopRecovery.title = 'Stop the current task attempt and prevent additional recovery attempts.';
            stopRecovery.setAttribute('aria-description', stopRecovery.title);
            recoverySummary.append(stopRecovery);
          }
        }
        const compactText = document.createElement('p'); compactText.className = 'kanban-compact-text';
        const compactGoal = (task.goal || '').replace(/\s+/gu, ' ').trim() || 'No outcome provided';
        const compactGoalCharacters = [...compactGoal];
        compactText.textContent = `${compactGoalCharacters.slice(0, 96).join('')}${compactGoalCharacters.length > 96 ? '…' : ''}`;
        compactText.title = compactGoal;
        compactText.setAttribute('aria-label', compactGoal);
        const compactOwner = document.createElement('small'); compactOwner.className = 'kanban-compact-owner';
        const delegatedRolePreview = delegatedRoles.slice(0, 2).join(', ');
        compactOwner.textContent = `Assigned to ${ownerNameLabel}${delegatedRolePreview ? ` · Roles: ${delegatedRolePreview}${delegatedRoles.length > 2 ? ` +${delegatedRoles.length - 2} more` : ''}` : ''}`;
        compactOwner.title = `Assigned to ${ownerNameLabel}${delegatedRoles.length ? `. Delegated roles: ${delegatedRoles.join(', ')}.` : ''}`;
        const owner = document.createElement('div'); owner.className = 'kanban-task-owner';
        const ownerFilter = document.createElement('button'); ownerFilter.type = 'button'; ownerFilter.className = 'kanban-owner-filter';
        const ownerLabel = task.executor === 'cli' ? ownerNameLabel : task.agentId ? `Agent · ${ownerNameLabel}` : ownerNameLabel;
        ownerFilter.setAttribute('aria-label', `Show Kanban tasks for ${ownerLabel}`); ownerFilter.title = `Filter board by ${ownerNameLabel}`;
        ownerFilter.append(partyAvatar(taskAgentName(task), taskAgentKey(task)));
        const ownerName = document.createElement('span'); ownerName.textContent = ownerLabel; ownerFilter.append(ownerName);
        ownerFilter.onclick = () => {
          kanbanAgentFilter = taskAgentKey(task); kanbanActiveView = ''; saveKanbanView(); renderKanban();
          (document.querySelector('.kanban-filter-chip[aria-label^="Clear Agent:"]') || $('kanban-search'))?.focus({ preventScroll: true });
        };
        owner.append(ownerFilter);
        const delegatedParties = delegatedPartyStack(task);
        if (delegatedParties) owner.append(delegatedParties);
        if (awaitingHumanReview || hasUpcomingReviewGate) {
          owner.append(partyAvatar('You', 'human-reviewer', 'human'));
          const reviewer = document.createElement('span'); reviewer.className = 'kanban-reviewer-label';
          reviewer.textContent = awaitingHumanReview ? 'Human review' : 'Review gate';
          owner.append(reviewer);
        }
        owner.setAttribute('aria-label', `Task party: ${ownerLabel}${delegatedParties ? ', delegated agents' : ''}${awaitingHumanReview ? ', awaiting your review' : hasUpcomingReviewGate ? ', human review gate' : ''}`);
        card.append(owner, compactText, compactOwner);
        if (task.labels?.length) {
          const labels = document.createElement('div'); labels.className = 'kanban-labels';
          for (const value of task.labels) { const label = document.createElement('span'); label.className = 'kanban-label'; label.textContent = value; labels.append(label); }
          card.append(labels);
        }
        if (task.createdByTaskId || task.createdByAgentKey) {
          const proposer = state.tasks.find((item) => item.id === task.createdByTaskId);
          const proposerName = task.createdByAgentName || (proposer ? taskAgentName(proposer) : 'Agent');
          const proposerKey = task.createdByAgentKey || (proposer ? taskAgentKey(proposer) : task.createdByTaskId);
          const proposal = document.createElement('div'); proposal.className = 'kanban-task-proposal';
          proposal.append(partyAvatar(proposerName, proposerKey));
          const proposalText = document.createElement('small');
          const sourceTitle = proposer ? ` from “${proposer.title}”` : task.createdByTaskId ? ' from an earlier task' : '';
          proposalText.textContent = `Follow-up${sourceTitle} · suggested by ${proposerName}${task.status === 'draft' ? ' · review before queueing' : ''}`;
          proposal.append(proposalText); card.append(proposal);
        }
        const renderPendingMessage = (message) => {
          const senderIsLocal = !!state.workspaceIdentityKey && message.senderWorkspaceKey === state.workspaceIdentityKey;
          const senderTask = senderIsLocal ? state.tasks.find((item) => item.id === message.senderTaskId) : null;
          const senderName = senderIsLocal ? (state.agents.find((agent) => agent.id === message.senderAgentId)?.name || messageSenderName(message, senderTask)) : messageSenderName(message, senderTask);
          const handoff = document.createElement('div'); handoff.className = 'kanban-pending-handoff';
          const identity = document.createElement('div'); identity.className = 'kanban-handoff-identity';
          identity.append(partyAvatar(senderName, senderTask ? taskAgentKey(senderTask) : message.senderAgentKey || message.senderAgentId || message.senderTaskId, message.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
          const senderProject = message.senderWorkspaceName && message.senderWorkspaceName !== state.workspace ? ` · ${message.senderWorkspaceName}` : '';
          const attribution = document.createElement('span'); attribution.textContent = `${message.kind === 'status_request' ? 'Status request' : 'Handoff'} · ${senderName} · ${message.senderTitle}${senderProject}`; identity.append(attribution);
          const decision = document.createElement('small');
          decision.textContent = message.status === 'uncertain'
            ? 'Delivery is uncertain. Confirm before retrying; the recipient still needs a later explicit run approval.'
            : `Awaiting your decision. ${message.kind === 'status_request' ? 'Acceptance adds this request to a later run.' : 'Acceptance adds this handoff to a later run.'} It does not start the task.`;
          const excerpt = document.createElement('p'); excerpt.textContent = message.status === 'uncertain' ? `Delivery needs confirmation: ${message.text}` : message.text;
          handoff.dataset.messageId = message.id; handoff.tabIndex = -1; handoff.append(identity, decision, excerpt);
          const inboxActions = document.createElement('div'); inboxActions.className = 'kanban-card-actions kanban-inbox-actions';
          const addInboxAction = (label, command, title) => {
            const action = document.createElement('button'); action.type = 'button'; action.textContent = label;
            action.setAttribute('aria-label', `${label} · ${message.kind === 'status_request' ? 'status request' : 'handoff'} from ${senderName} for ${task.title}`);
            action.title = taskWorkBusy() ? activeWorkWaitLabel() : title;
            action.setAttribute('aria-description', action.title); action.disabled = taskWorkBusy();
            action.onclick = () => post(command, { id: task.id, messageId: message.id });
            inboxActions.append(action);
          };
          if (message.status === 'uncertain') addInboxAction(message.kind === 'status_request' ? 'Confirm request retry' : 'Confirm handoff retry', 'retryTaskMessage', 'The message may already have reached its recipient. Confirming retries it for a later explicit run; it does not start that run.');
          else addInboxAction('Accept for next run', 'acceptTaskMessage', `Accept this ${message.kind === 'status_request' ? 'status request' : 'handoff'} for a later explicit run. It does not start the task.`);
          addInboxAction('Dismiss', 'dismissTaskMessage', 'Dismiss this inbox message without changing task status.');
          handoff.append(inboxActions); return handoff;
        };
        if (pendingMessages.length) card.append(renderPendingMessage(pendingMessages[0]));
        if (pendingMessages.length > 1) {
          const moreInbox = document.createElement('details'); moreInbox.className = 'kanban-task-details kanban-more-inbox';
          const summary = document.createElement('summary'); summary.textContent = `More inbox messages · ${pendingMessages.length - 1}`;
          summary.setAttribute('aria-label', `Show ${pendingMessages.length - 1} more inbox message${pendingMessages.length === 2 ? '' : 's'} for ${task.title}`);
          moreInbox.append(summary, renderPendingMessage(pendingMessages[1]));
          if (pendingMessages.length > 2) { const omitted = document.createElement('small'); omitted.className = 'kanban-task-note'; omitted.textContent = `${pendingMessages.length - 2} additional message${pendingMessages.length === 3 ? '' : 's'} not shown. Open the task for the full inbox.`; moreInbox.append(omitted); }
          card.append(moreInbox);
        }
        const goal = document.createElement('p'); goal.className = 'kanban-task-goal'; goal.textContent = task.goal || 'No task goal written yet.'; goal.id = `kanban-goal-${task.id}`; card.append(goal);
        if ((task.goal || '').length > 220) {
          const goalExpanded = kanbanDetailStates.get(kanbanDetailKey(task.id, 'goal')) === true;
          if (goalExpanded) goal.classList.add('is-expanded');
          goal.classList.add('is-collapsible');
          const expandGoal = document.createElement('button'); expandGoal.type = 'button'; expandGoal.className = 'kanban-goal-toggle';
          expandGoal.textContent = goalExpanded ? 'Show less' : 'Show full outcome'; expandGoal.setAttribute('aria-expanded', String(goalExpanded)); expandGoal.setAttribute('aria-controls', goal.id);
          expandGoal.setAttribute('aria-label', `${goalExpanded ? 'Show less of the outcome for' : 'Show full outcome for'} ${task.title}`);
          expandGoal.onclick = () => {
            const expanded = goal.classList.toggle('is-expanded');
            expandGoal.textContent = expanded ? 'Show less' : 'Show full outcome';
            expandGoal.setAttribute('aria-label', `${expanded ? 'Show less of the outcome for' : 'Show full outcome for'} ${task.title}`);
            expandGoal.setAttribute('aria-expanded', String(expanded));
            const key = kanbanDetailKey(task.id, 'goal');
            kanbanDetailStates.delete(key); kanbanDetailStates.set(key, expanded);
            while (kanbanDetailStates.size > 1000) kanbanDetailStates.delete(kanbanDetailStates.keys().next().value);
            saveKanbanView();
          };
          card.append(expandGoal);
        }
        if (task.status === 'paused' && task.pendingQuestion) {
          const question = document.createElement('p'); question.className = 'kanban-task-note kanban-question';
          question.textContent = `Agent needs your answer: ${task.pendingQuestion}`; card.append(question);
        } else if (task.status === 'review') {
          const review = document.createElement('details'); review.className = 'kanban-result-review';
          const summary = document.createElement('summary'); summary.textContent = 'Review saved result'; summary.setAttribute('aria-label', `Show saved result for ${task.title}`); review.append(summary);
          const result = document.createElement('p'); result.className = 'kanban-task-note kanban-result-summary';
          result.textContent = task.resultSummary || 'No result summary was provided. Inspect the saved run and receipts before approving.';
          review.append(result); card.append(review);
        }
        const moreDetails = document.createElement('details'); moreDetails.className = 'kanban-task-details';
        const detailsSummary = document.createElement('summary'); detailsSummary.textContent = 'More details'; moreDetails.append(detailsSummary);
        if (task.status === 'review' && Array.isArray(task.verificationChecks) && task.verificationChecks.length) {
          const checks = verificationChecks;
          const passed = passedVerificationChecks;
          const checkCount = `${checks.length} check${checks.length === 1 ? '' : 's'}`;
          const nonPassing = ['failed', 'stale', 'missing', 'unavailable']
            .map((status) => ({ status, count: checks.filter((check) => check.status === status).length }))
            .filter((item) => item.count > 0);
          const currentReport = currentVerificationReport;
          const evidence = document.createElement('small'); evidence.className = 'kanban-task-note kanban-verification';
          const checkSummary = passed === checks.length ? `${checks.length === 1 ? '1 check' : `All ${checks.length} checks`} reported passed`
            : `${passed} of ${checkCount} reported passed · ${checks.length - passed} check${checks.length - passed === 1 ? '' : 's'} not passing${nonPassing.length ? ` (${nonPassing.map((item) => `${item.count} ${item.status} check${item.count === 1 ? '' : 's'}`).join(', ')})` : ''}`;
          evidence.textContent = `${currentReport ? 'Latest attempt' : 'Older or unlinked report'} · ${checkSummary}. Inspect receipts before approving.`;
          card.append(evidence);
        }
        const meta = document.createElement('small');
        const attempts = task.attemptHistory || [];
        const latestAttempt = attempts.at(-1);
        const latestAttemptStatusLabel = latestAttempt ? taskStatusLabel({ status: latestAttempt.status }) : '';
        meta.textContent = `${task.executor === 'cli' ? 'External CLI' : 'Built-in agent'}${attempts.length ? ` · ${attempts.length} attempt${attempts.length === 1 ? '' : 's'}${latestAttemptStatusLabel ? ` · latest ${latestAttemptStatusLabel}` : ''}` : ''}`;
        moreDetails.append(meta);
        if (latestAttempt?.summary) {
          const attemptSummary = document.createElement('small'); attemptSummary.className = 'kanban-task-note kanban-attempt-summary';
          attemptSummary.textContent = `Latest attempt (${latestAttemptStatusLabel || latestAttempt.status}): ${latestAttempt.summary}`;
          if (['failed', 'interrupted', 'cancelled'].includes(task.status) && latestAttempt.summary !== task.lastMessage) card.append(attemptSummary);
          else moreDetails.append(attemptSummary);
        }
        const manuallyCompleted = task.status === 'completed' && taskStatusLabel(task) === 'Marked done manually';
        if (manuallyCompleted) {
          const manualCompletion = document.createElement('small'); manualCompletion.className = 'kanban-task-note kanban-manual-completion';
          manualCompletion.textContent = task.resultSummary || 'No completion note was saved.'; moreDetails.append(manualCompletion);
        }
        const relatedBefore = (task.dependsOn || []).map((id) => state.tasks.find((item) => item.id === id)).filter(Boolean);
        const relatedAfter = allTasks.filter((item) => item.id !== task.id && (item.dependsOn || []).includes(task.id));
        const renderRelation = (label, related) => {
          if (!related.length) return;
          const row = document.createElement('div'); row.className = 'kanban-task-relations'; row.dataset.relation = label.toLowerCase();
          const relationKind = label === 'Needs' ? 'prerequisite' : 'dependent task';
          row.setAttribute('role', 'group');
          row.setAttribute('aria-label', label === 'Needs' ? `Prerequisites needed by ${task.title}` : `Tasks unlocked by ${task.title}`);
          const heading = document.createElement('span'); heading.textContent = label; row.append(heading);
          const appendRelationTask = (container, relatedTask) => {
            if (relatedTask.archived) {
              const unavailable = document.createElement('small'); unavailable.className = 'kanban-task-relation-unavailable';
              unavailable.textContent = `${relatedTask.title} · archived · ${taskStatusLabel(relatedTask)}`; unavailable.title = `Archived ${label.toLowerCase()} task · ${relatedTask.title} · ${taskStatusLabel(relatedTask)}`;
              container.append(unavailable); return;
            }
            const link = document.createElement('button'); link.type = 'button'; link.className = 'kanban-task-relation-link';
            const relatedTaskStatus = taskStatusLabel(relatedTask);
            link.textContent = relatedTask.title; link.title = `${relatedTask.title} · ${relatedTaskStatus}`;
            link.setAttribute('aria-label', label === 'Needs'
              ? `Open prerequisite task ${relatedTask.title} · ${relatedTaskStatus} · needed by ${task.title}`
              : `Open dependent task ${relatedTask.title} · ${relatedTaskStatus} · unlocked by ${task.title}`);
            link.onclick = () => { if (taskNavigationBusy(relatedTask)) { statusText(activeWorkWaitLabel(), true); return; } post('editTask', { id: relatedTask.id, focusTaskCard: true }); }; container.append(link);
          };
          for (const relatedTask of related.slice(0, 3)) appendRelationTask(row, relatedTask);
          if (related.length > 3) {
            const additional = document.createElement('details'); additional.className = 'kanban-task-relation-more';
            const additionalCount = related.length - 3;
            const summary = document.createElement('summary'); summary.textContent = `Show ${additionalCount} more ${relationKind}${additionalCount === 1 ? '' : 's'}`;
            summary.setAttribute('aria-label', `Show ${additionalCount} more ${relationKind}${additionalCount === 1 ? '' : 's'} for ${task.title}`);
            additional.append(summary);
            for (const relatedTask of related.slice(3)) appendRelationTask(additional, relatedTask);
            row.append(additional);
          }
          moreDetails.append(row);
        };
        renderRelation('Needs', relatedBefore); renderRelation('Unlocks', relatedAfter);
        const comments = task.comments || [];
        const discussionBusy = taskWorkBusy();
        const discussion = document.createElement('details'); discussion.className = 'kanban-task-discussion';
        const discussionSummary = document.createElement('summary'); discussionSummary.textContent = comments.length ? `Discussion · ${comments.length} comment${comments.length === 1 ? '' : 's'}` : 'Start a discussion';
        discussionSummary.setAttribute('aria-label', comments.length ? `Open discussion for ${task.title}, ${comments.length} comment${comments.length === 1 ? '' : 's'}` : `Start a discussion for ${task.title}`);
        discussion.append(discussionSummary);
        const renderCommentItem = (comment) => {
          const item = document.createElement('article'); item.className = 'kanban-comment';
          const head = document.createElement('div'); head.className = 'kanban-comment-author';
          const author = displayAgentIdentity(comment.senderAgentName || comment.senderTitle || 'Agent', comment.senderAgentKey || comment.senderAgentId || comment.senderTaskId);
          head.append(partyAvatar(author, comment.senderAgentKey || comment.senderAgentId || comment.senderTaskId, comment.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
          const name = document.createElement('strong'); name.textContent = author; head.append(name);
          if (Number.isSafeInteger(comment.createdAt)) { const time = document.createElement('small'); time.textContent = new Date(comment.createdAt).toLocaleString(); head.append(time); }
          const text = document.createElement('p'); text.textContent = comment.text; item.append(head, text);
          return item;
        };
        const olderComments = comments.slice(0, -5);
        if (olderComments.length) {
          const olderHistory = document.createElement('details'); olderHistory.className = 'kanban-older-comments';
          const olderSummary = document.createElement('summary'); olderSummary.textContent = `Show ${olderComments.length} older comment${olderComments.length === 1 ? '' : 's'}`;
          olderSummary.setAttribute('aria-label', `Show ${olderComments.length} earlier comment${olderComments.length === 1 ? '' : 's'} for ${task.title}`);
          olderHistory.append(olderSummary);
          for (const comment of olderComments) olderHistory.append(renderCommentItem(comment));
          discussion.append(olderHistory);
        }
        const commentList = document.createElement('div'); commentList.className = 'kanban-comment-list';
        for (const comment of comments.slice(-5)) commentList.append(renderCommentItem(comment));
        if (!comments.length) { const empty = document.createElement('small'); empty.className = 'kanban-task-note'; empty.textContent = 'No comments yet. Add a note for the team.'; commentList.append(empty); }
        discussion.append(commentList);
        if (discussionBusy) {
          const busyNote = document.createElement('small'); busyNote.className = 'kanban-task-note kanban-discussion-busy';
          busyNote.textContent = 'Comments are unavailable while task work is active.'; discussion.append(busyNote);
        }
        const composer = document.createElement('form'); composer.className = 'kanban-comment-composer'; composer.dataset.taskId = task.id;
        const discussionFull = comments.length >= (state.maxTaskComments || 20);
        const byteLimit = state.maxTaskCommentBytes || 2000;
        const commentSubmitModifier = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '') ? 'Meta' : 'Control';
        const commentSubmitHint = commentSubmitModifier === 'Meta' ? '⌘+Enter' : 'Ctrl+Enter';
        const commentPending = pendingTaskComment?.id === task.id;
        const commentBusy = !!pendingTaskComment;
        const discussionUnavailableReason = commentPending
          ? 'This task comment is being saved.'
          : discussionBusy
          ? 'Comments are unavailable while task work is active.'
          : discussionFull
            ? `This discussion reached its ${state.maxTaskComments || 20}-comment limit. Earlier comments are retained; none are automatically removed.`
            : commentBusy
              ? 'Another task comment is being saved. You can add this comment when it finishes.'
              : '';
        if (!comments.length && discussionUnavailableReason) {
          discussionSummary.textContent = 'Discussion · commenting unavailable';
          discussionSummary.setAttribute('aria-label', `Open discussion for ${task.title}. ${discussionUnavailableReason}`);
        }
        const input = document.createElement('textarea'); input.maxLength = 2000; input.rows = 2; input.value = commentPending ? pendingTaskComment.text : ''; input.placeholder = 'Add a comment for this task…'; input.setAttribute('aria-label', `Add a comment to ${task.title}`); input.disabled = discussionBusy || discussionFull || commentBusy;
        input.setAttribute('aria-keyshortcuts', `${commentSubmitModifier}+Enter`);
        input.title = `Press ${commentSubmitHint} to post. Enter inserts a new line.`;
        const counter = document.createElement('small'); counter.id = `kanban-comment-counter-${task.id}`; counter.className = 'kanban-comment-counter'; counter.setAttribute('aria-live', 'off');
        input.setAttribute('aria-describedby', counter.id);
        const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = commentPending ? 'Saving…' : discussionBusy ? 'Wait…' : discussionFull ? 'Limit reached' : commentBusy ? 'Wait…' : 'Post comment'; if (commentPending) submit.setAttribute('aria-busy', 'true');
        const updateCommentSize = () => {
          const bytes = new TextEncoder().encode(input.value.trim()).length;
          const tooLong = bytes > byteLimit;
          counter.textContent = `${bytes} / ${byteLimit} bytes · ${discussionUnavailableReason || `${commentSubmitHint} to post${tooLong ? ' · shorten this comment to post' : ''}`}`;
          counter.dataset.state = tooLong ? 'error' : 'normal';
          if (tooLong) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-description', `This comment is ${bytes - byteLimit} UTF-8 bytes over the ${byteLimit}-byte limit. Shorten it before posting.`); }
          else { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-description'); }
          submit.disabled = discussionBusy || discussionFull || commentBusy || tooLong || !input.value.trim();
        };
        updateCommentSize(); input.addEventListener('input', updateCommentSize);
        input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.isComposing) return;
          event.preventDefault(); event.stopPropagation();
          if (submit.disabled) { if (!discussionBusy && !discussionFull) statusText(`Shorten this comment to ${byteLimit} UTF-8 bytes or less before posting.`, true); return; }
          composer.requestSubmit();
        });
        if (discussionUnavailableReason) {
          input.title = submit.title = discussionUnavailableReason;
          input.setAttribute('aria-description', discussionUnavailableReason);
          submit.setAttribute('aria-description', discussionUnavailableReason);
        }
        if (discussionFull) { const limit = document.createElement('small'); limit.className = 'kanban-task-note'; limit.textContent = `This discussion reached its ${state.maxTaskComments || 20}-comment limit. Earlier comments are retained above; none are automatically removed.`; discussion.append(limit); }
        composer.append(input, counter, submit);
        composer.addEventListener('submit', (event) => {
          event.preventDefault(); event.stopPropagation();
          if (pendingTaskComment) return;
          if (!input.value.trim() || new TextEncoder().encode(input.value.trim()).length > byteLimit || submit.disabled) return;
          pendingTaskComment = { id: task.id, text: input.value };
          submit.disabled = true; submit.textContent = 'Saving…'; submit.setAttribute('aria-busy', 'true');
          input.disabled = true;
          const savingReason = 'This task comment is being saved.';
          const bytes = new TextEncoder().encode(input.value.trim()).length;
          counter.textContent = `${bytes} / ${byteLimit} bytes · ${savingReason}`;
          input.title = submit.title = savingReason;
          input.setAttribute('aria-description', savingReason);
          submit.setAttribute('aria-description', savingReason);
          post('postTaskComment', { id: task.id, text: input.value });
        });
        composer.addEventListener('click', (event) => event.stopPropagation());
        discussion.append(composer); card.append(discussion);
        const detailHints = [];
        if (relatedBefore.length) detailHints.push(`${relatedBefore.length} prerequisite${relatedBefore.length === 1 ? '' : 's'}`);
        if (relatedAfter.length) detailHints.push(`${relatedAfter.length} dependent${relatedAfter.length === 1 ? '' : 's'}`);
        if (attempts.length) detailHints.push(`${attempts.length} attempt${attempts.length === 1 ? '' : 's'}`);
        if (manuallyCompleted) detailHints.push('manual completion note');
        detailsSummary.textContent = detailHints.length ? `More details · ${detailHints.join(' · ')}` : 'More details';
        detailsSummary.setAttribute('aria-label', `Show more details for ${task.title}${detailHints.length ? `, including ${detailHints.join(', ')}` : ''}`);
        if (task.worktree) {
          const integration = document.createElement('small'); integration.className = 'kanban-task-note kanban-integration-label';
          integration.dataset.status = task.worktree.status;
          integration.textContent = worktreeIntegrationLabel;
          card.append(integration);
        }
        if (task.lastMessage && ['cancelled', 'interrupted', 'paused', 'review'].includes(task.status)) {
          const detail = document.createElement('small'); detail.className = 'kanban-task-note'; detail.textContent = task.lastMessage; card.append(detail);
        }
        card.append(moreDetails);
        const actions = document.createElement('div'); actions.className = 'kanban-card-actions';
        const isLostTask = lane.key === 'lost' && lostTasks.includes(task);
        const isOutsideCurrentFilters = isLostTask && !tasks.includes(task);
        const primaryAttentionReason = humanAttentionReason(task);
        const compactPrimaryCommand = isOutsideCurrentFilters || primaryAttentionReason ? '' : task.status === 'draft' ? 'queueTask'
          : task.status === 'queued' ? 'runTask'
            : task.status === 'scheduled' ? 'unscheduleTask'
            : task.status === 'paused' && task.pendingQuestion ? 'answerTask'
              : ['paused', 'failed', 'interrupted'].includes(task.status) && task.executor === 'builtin' && task.sessionId ? 'runTask'
                : ['failed', 'interrupted', 'cancelled'].includes(task.status) ? 'queueTask'
                  : task.status === 'review' ? 'approveTaskResult'
                    : task.status === 'completed' && task.worktree?.status === 'ready' ? 'mergeWorktree'
                      : task.status === 'running' && task.executor === 'builtin' && task.runOwnerActorId === state.runOwnerId ? 'pauseTask' : '';
        const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Open task';
        open.textContent = primaryAttentionReason ? fleetPrimaryAction(task) : task.status === 'review' ? 'Review result' : 'Open task';
        open.setAttribute('aria-label', `${open.textContent} for ${task.title}`);
        if (!isOutsideCurrentFilters && (primaryAttentionReason || !compactPrimaryCommand)) {
          open.dataset.compactPrimary = 'true';
          open.dataset.kanbanPrimaryAction = 'true';
        }
        const answerUnavailable = primaryAttentionReason === 'Answer agent question' && taskWorkBusy();
        open.disabled = taskNavigationBusy(task) || answerUnavailable;
        if (open.disabled) { open.title = activeWorkWaitLabel(); open.setAttribute('aria-description', open.title); }
        const primaryInboxMessage = primaryAttentionReason === 'Confirm uncertain delivery'
          ? pendingMessages.find((message) => message.status === 'uncertain')
          : primaryAttentionReason === 'Review status request'
            ? pendingMessages.find((message) => message.kind === 'status_request')
            : primaryAttentionReason.startsWith('Review handoff')
              ? pendingMessages.find((message) => message.kind !== 'status_request') : null;
        const inboxAttention = primaryAttentionReason === 'Confirm uncertain delivery'
          || primaryAttentionReason === 'Review status request'
          || primaryAttentionReason.startsWith('Review handoff');
        open.onclick = () => {
          if (inboxAttention && !primaryInboxMessage) {
            statusText('This task needs an inbox decision, but its message details are unavailable. Refresh to reload the task.', true); return;
          }
          if (primaryAttentionReason === 'Answer agent question') { post('answerTask', { id: task.id }); return; }
          if (['Inspect failed run', 'Inspect interrupted run', 'Review cancelled task'].includes(primaryAttentionReason)) {
            if (kanbanCollapsedTasks.has(task.id)) { kanbanCollapsedTasks.delete(task.id); saveKanbanView(); renderKanban(); }
            const currentCard = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === task.id);
            const details = currentCard?.querySelector('.kanban-task-details');
            if (details) {
              details.open = true; details.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
              details.querySelector('summary')?.focus({ preventScroll: true }); return;
            }
          }
          if (primaryAttentionReason === 'Overdue') { if (taskNavigationBusy(task)) { statusText(activeWorkWaitLabel(), true); return; } post('editTask', { id: task.id, focusDueDate: true }); return; }
          if (inboxAttention && kanbanCollapsedTasks.has(task.id)) { kanbanCollapsedTasks.delete(task.id); saveKanbanView(); renderKanban(); }
          if (primaryAttentionReason === 'Review result') {
            if (kanbanCollapsedTasks.has(task.id)) { kanbanCollapsedTasks.delete(task.id); saveKanbanView(); renderKanban(); }
            const currentCard = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === task.id);
            const review = currentCard?.querySelector('.kanban-result-review');
            if (review) {
              review.open = true; review.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
              review.querySelector('summary')?.focus({ preventScroll: true }); return;
            }
          }
          if (!primaryInboxMessage) { post('editTask', { id: task.id }); return; }
          if (kanbanCollapsedTasks.has(task.id)) { kanbanCollapsedTasks.delete(task.id); saveKanbanView(); renderKanban(); }
          const currentCard = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === task.id);
          const message = [...(currentCard?.querySelectorAll('.kanban-pending-handoff') || [])].find((item) => item.dataset.messageId === primaryInboxMessage.id);
          if (!message) { currentCard?.focus({ preventScroll: true }); return; }
          message.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
          const decision = [...message.querySelectorAll('.kanban-inbox-actions button')].find((item) => !item.disabled);
          (decision || message).focus({ preventScroll: true });
        };
        actions.append(open);
        if (isOutsideCurrentFilters) {
          const reactivate = document.createElement('button'); reactivate.type = 'button'; reactivate.className = 'primary'; reactivate.textContent = 'Show task';
          reactivate.dataset.compactPrimary = 'true';
          reactivate.dataset.kanbanPrimaryAction = 'true';
          reactivate.setAttribute('aria-label', `Show ${task.title} on the board`);
          const unknownStatus = kanbanGroupBy === 'status' && !['draft', 'queued', 'scheduled', 'running', 'paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted'].includes(task.status);
          reactivate.title = unknownStatus
            ? 'Reset the active filters or saved view to reveal this task. Its unrecognized saved status will keep it in Lost tasks.'
            : 'Reset the active filters or saved view to show this task in its normal lane. Its saved task status will not change.';
          reactivate.onclick = () => {
            clearKanbanNarrowing(); saveKanbanView(); renderKanban(); focusCreatedTask(task.id);
            statusText(unknownStatus
              ? `Kanban view reset. “${task.title}” remains in Lost tasks because its saved status “${taskStatusLabel(task)}” is unrecognized.`
              : `Kanban view reset. “${task.title}” is shown in its normal lane.`);
          };
          actions.append(reactivate);
        }
        if (task.worktree?.status === 'ready') {
          const reviewDiff = document.createElement('button'); reviewDiff.type = 'button'; reviewDiff.textContent = 'Review diff';
          reviewDiff.setAttribute('aria-label', `Review worktree diff for ${task.title}`);
          reviewDiff.title = 'Inspect the task changes before deciding whether to merge the branch.';
          reviewDiff.setAttribute('aria-description', reviewDiff.title);
          reviewDiff.disabled = taskWorktreeActionBusy(task);
          if (reviewDiff.disabled) { reviewDiff.title = activeWorkActionWaitLabel('Inspect the task changes before deciding whether to merge the branch.'); reviewDiff.setAttribute('aria-description', reviewDiff.title); }
          reviewDiff.onclick = () => {
            if (taskWorktreeActionBusy(task)) { statusText(activeWorkWaitLabel(), true); return; }
            post('showTaskDiff', { id: task.id });
          };
          actions.append(reviewDiff);
        }
        const addAction = (label, command, { disabled = taskWorkBusy(), title = '' } = {}) => {
          const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
          button.dataset.taskCommand = command;
          if (command === compactPrimaryCommand) {
            button.dataset.compactPrimary = 'true';
            button.dataset.kanbanPrimaryAction = 'true';
          }
          button.setAttribute('aria-label', `${label} · ${task.title}`); button.disabled = disabled;
          if (command === 'approveTaskResult' || command === 'requestTaskChanges') { button.dataset.taskReviewAction = command; button.dataset.taskId = task.id; if (taskControlsBusy()) { button.disabled = true; button.title = activeWorkActionWaitLabel(title || (command === 'approveTaskResult' ? 'Approve the saved result.' : 'Request changes to the saved result.')); button.setAttribute('aria-description', button.title); } if (pendingTaskReviewAction) { button.disabled = true; if (pendingTaskReviewAction.id === task.id && pendingTaskReviewAction.command === command) { button.textContent = command === 'approveTaskResult' ? 'Approving…' : 'Requesting changes…'; button.title = 'This review action is in progress.'; button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-description', button.title); } else { button.title = 'Wait for the current review action to finish.'; button.setAttribute('aria-description', button.title); } } }
          if (command === 'runTask') { button.dataset.taskRun = 'true'; button.dataset.taskId = task.id; if (pendingTaskRunId) { button.disabled = true; if (pendingTaskRunId === task.id) { button.textContent = 'Preparing…'; button.title = 'This task is being prepared for launch.'; button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-description', button.title); } else { button.title = 'Wait for the current task launch to finish.'; button.setAttribute('aria-description', button.title); } } }
          if (command === 'queueTask') { button.dataset.taskQueue = 'true'; button.dataset.taskId = task.id; if (pendingTaskQueueId) { button.disabled = true; if (pendingTaskQueueId === task.id) { button.textContent = 'Queueing…'; button.title = 'This task is being added to the queue.'; button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-description', button.title); } else { button.title = 'Wait for the current task to be queued.'; button.setAttribute('aria-description', button.title); } } }
          if (['mergeWorktree', 'closeWorktree', 'publishFactoryDraft'].includes(command)) { button.dataset.taskWorktreeAction = command; button.dataset.taskId = task.id; if (taskWorktreeActionBusy(task)) { button.disabled = true; button.title = activeWorkActionWaitLabel(title || 'Complete the worktree operation.'); button.setAttribute('aria-description', button.title); } if (pendingTaskWorktreeAction) { button.disabled = true; if (pendingTaskWorktreeAction.id === task.id && pendingTaskWorktreeAction.command === command) { button.textContent = command === 'mergeWorktree' ? 'Merging…' : command === 'closeWorktree' ? 'Closing…' : 'Verifying and preparing…'; button.title = 'This worktree operation is in progress.'; button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-description', button.title); } else { button.title = 'Wait for the current worktree operation to finish.'; button.setAttribute('aria-description', button.title); } } }
          if (command === 'pauseTask' || command === 'stopTask') { button.dataset.taskControl = command; button.dataset.taskId = task.id; const pending = pendingTaskControl?.id === task.id && pendingTaskControl.command === command; button.disabled = button.disabled || !!pendingTaskControl; if (pendingTaskControl) { button.title = `Wait for the current ${pendingTaskControl.command === 'pauseTask' ? 'pause' : 'stop'} request to finish.`; button.setAttribute('aria-description', button.title); } if (pending) { button.textContent = command === 'pauseTask' ? 'Pausing…' : 'Stopping…'; button.setAttribute('aria-busy', 'true'); } }
          if (button.disabled) {
            if (taskWorkBusy()) button.title = title ? activeWorkActionWaitLabel(title) : activeWorkWaitLabel();
            else if (!button.title) button.title = 'Another task action is already in progress.';
            button.setAttribute('aria-description', button.title);
          }
          else if (title) { button.title = title; button.setAttribute('aria-description', title); }
          button.onclick = () => {
            if (command === 'approveTaskResult' || command === 'requestTaskChanges') { if (pendingTaskReviewAction) return; if (taskControlsBusy()) { statusText(activeWorkWaitLabel(), true); return; } pendingTaskReviewAction = { id: task.id, command }; button.disabled = true; button.textContent = command === 'approveTaskResult' ? 'Approving…' : 'Requesting changes…'; button.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-review-action]')) control.disabled = true; }
            if (command === 'runTask') { if (pendingTaskRunId) return; pendingTaskRunId = task.id; button.disabled = true; button.textContent = 'Preparing…'; button.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-run]')) control.disabled = true; }
            if (command === 'queueTask') { if (pendingTaskQueueId) return; pendingTaskQueueId = task.id; button.disabled = true; button.textContent = 'Queueing…'; button.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-queue]')) control.disabled = true; statusText(`Adding “${task.title}” to the queue…`); }
          if (['mergeWorktree', 'closeWorktree', 'publishFactoryDraft'].includes(command)) { if (taskWorktreeActionBusy(task)) { statusText(activeWorkWaitLabel(), true); return; } pendingTaskWorktreeAction = { id: task.id, command, restoreFocus: document.activeElement === button }; button.disabled = true; button.textContent = command === 'mergeWorktree' ? 'Merging…' : command === 'closeWorktree' ? 'Closing…' : 'Verifying and preparing…'; button.setAttribute('aria-busy', 'true'); button.title = 'This worktree operation is in progress.'; button.setAttribute('aria-description', button.title); for (const control of document.querySelectorAll('[data-task-worktree-action]')) { control.disabled = true; if (control !== button) { control.title = `Wait for the current ${command === 'mergeWorktree' ? 'branch merge' : command === 'publishFactoryDraft' ? 'factory publication' : 'worktree close'} to finish.`; control.setAttribute('aria-description', control.title); } } }
            if (command === 'pauseTask' || command === 'stopTask') { if (pendingTaskControl) return; pendingTaskControl = { id: task.id, command }; button.disabled = true; button.textContent = command === 'pauseTask' ? 'Pausing…' : 'Stopping…'; button.setAttribute('aria-busy', 'true'); for (const control of document.querySelectorAll('[data-task-control]')) control.disabled = true; }
            if (command === 'suggestTaskResolution') {
              button.dataset.idleAriaLabel = button.getAttribute('aria-label') || '';
              button.dataset.idleAriaDescription = button.getAttribute('aria-description') || '';
              button.disabled = true; button.textContent = 'Asking AI…'; button.setAttribute('aria-busy', 'true');
              button.setAttribute('aria-label', `Asking the model for a resolution · ${task.title}`);
              button.setAttribute('aria-description', 'Drafting a recovery follow-up for review. The task resumes only after you accept it.');
              statusText(`Asking the configured model for a recovery suggestion for “${task.title}”…`);
            }
            post(command, { id: task.id, ...(command === 'completeTaskManually' && pendingTaskMove?.id === task.id ? { kanbanMove: true } : {}) });
          }; actions.append(button); return button;
        };
        const addStatusMove = (label, status, title) => {
          const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
          button.dataset.taskStatusMove = status;
          button.setAttribute('aria-label', `${label} · ${task.title}`);
          button.title = title; button.setAttribute('aria-description', title);
          button.disabled = taskControlsBusy() || !!pendingTaskQueueId || !!pendingTaskReviewAction || !!pendingTaskControl;
          if (pendingTaskMove) {
            if (pendingTaskMove.id === task.id && pendingTaskMove.status === status) {
              button.textContent = 'Moving…'; button.title = 'This task state move is in progress.';
              button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-description', button.title);
            } else {
              button.title = 'Wait for the current task state move to finish.';
              button.setAttribute('aria-description', button.title);
            }
          } else if (button.disabled) {
            button.title = activeWorkActionWaitLabel(title); button.setAttribute('aria-description', button.title);
          }
          button.onclick = () => requestKanbanStatusMove(task, status);
          actions.append(button);
        };
        if (kanbanGroupBy === 'status') {
          if (['queued', 'scheduled'].includes(task.status)) addStatusMove('Move to Backlog', 'draft', 'Move this task out of Ready and back to Draft. This does not start or stop an agent.');
          if (['draft', 'queued', 'scheduled', 'paused', 'review', 'failed', 'interrupted'].includes(task.status)) {
            addStatusMove('Cancel task', 'cancelled', 'Move this task to Cancelled. The task and its run history stay on the board.');
          }
        }
        if (['paused', 'failed', 'interrupted'].includes(task.status) && task.executor === 'builtin' && task.sessionId) {
          addAction('Resolution dialog', 'resolutionDialog', { title: 'Discuss the issue with this task’s configured model. No task action occurs until you explicitly resume it.' });
        }
        if (task.status === 'running' && task.executor === 'builtin' && task.runOwnerActorId === state.runOwnerId) {
          addAction('Pause task', 'pauseTask', { disabled: false, title: 'Finish the current agent action, then pause this task. Resume it later from the saved session.' });
        }
        const collaborate = document.createElement('details'); collaborate.className = 'kanban-card-collaborate';
        const collaborateSummary = document.createElement('summary'); collaborateSummary.textContent = 'Collaborate'; collaborateSummary.setAttribute('aria-label', `Show collaboration actions for ${task.title}`); collaborate.append(collaborateSummary);
        const collaborateActions = document.createElement('div'); collaborateActions.className = 'kanban-card-actions';
        const addComment = document.createElement('button'); addComment.type = 'button'; addComment.textContent = discussionUnavailableReason ? 'Open discussion' : 'Add comment';
        addComment.setAttribute('aria-label', discussionUnavailableReason ? `Open the discussion for ${task.title}` : `Add a discussion comment to ${task.title}`);
        addComment.title = discussionUnavailableReason || 'Open the shared task discussion and focus its comment box.';
        addComment.setAttribute('aria-description', addComment.title);
        addComment.onclick = () => {
          discussion.open = true;
          discussion.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
          const input = discussion.querySelector('textarea');
          if (input?.disabled) statusText(discussionUnavailableReason || 'The comment box is unavailable.', true);
          else input?.focus({ preventScroll: true });
        };
        collaborateActions.append(addComment);
        for (const [label, messageKind, title] of [
          ['Send handoff', 'handoff', 'Send a human-authored note to another eligible task. The recipient must accept it before a later explicit run.'],
          ['Request update', 'status_request', 'Ask another eligible task for a status update. The recipient must accept it before a later explicit run.'],
        ]) {
          const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
          button.dataset.taskMessageAction = messageKind; button.dataset.taskId = task.id;
          button.setAttribute('aria-label', `${label} from ${task.title}`); button.title = title; button.setAttribute('aria-description', title);
          button.disabled = taskWorkBusy() || !!pendingTaskMessageAction;
          if (pendingTaskMessageAction) {
            if (pendingTaskMessageAction.id === task.id && pendingTaskMessageAction.kind === messageKind) {
              button.textContent = messageKind === 'status_request' ? 'Preparing request…' : 'Preparing handoff…'; button.setAttribute('aria-busy', 'true');
            } else { button.title = 'Finish the current task message first.'; button.setAttribute('aria-description', button.title); }
          } else if (button.disabled) { button.title = activeWorkWaitLabel(); button.setAttribute('aria-description', button.title); }
          button.onclick = () => {
            if (pendingTaskMessageAction) return;
            pendingTaskMessageAction = { id: task.id, kind: messageKind };
            button.disabled = true; button.textContent = messageKind === 'status_request' ? 'Preparing request…' : 'Preparing handoff…'; button.setAttribute('aria-busy', 'true');
            for (const control of document.querySelectorAll('[data-task-message-action]')) control.disabled = true;
            post('sendHumanTaskMessage', { id: task.id, messageKind });
          }; collaborateActions.append(button);
        }
        collaborate.append(collaborateActions); actions.append(collaborate);
        if (task.status === 'completed' && task.worktree?.status === 'ready') {
          if (task.worktree.pullRequest) addAction(`${task.worktree.pullRequest.isDraft ? 'Open draft PR' : 'Open PR'} #${task.worktree.pullRequest.number}`, 'openFactoryPullRequest', { disabled: taskWorktreeActionBusy(task), title: 'Open the recorded GitHub pull request for human review.' });
          else {
            const attempt = task.attemptHistory?.find((item) => item.id === task.runAttemptId);
            if (task.reviewRequired && attempt?.reviewDecision === 'approved') addAction('Create draft PR', 'publishFactoryDraft', { disabled: taskWorktreeActionBusy(task), title: 'Run repository policy checks, review the exact candidate diff, then explicitly confirm draft PR publication.' });
          }
          addAction('Merge branch', 'mergeWorktree', { disabled: taskWorktreeActionBusy(task), title: 'Merge the completed task branch after the host confirms both workspaces are clean and the base branch has not changed.' });
        }
        if (task.status === 'draft') addAction('Queue', 'queueTask', { title: `Add to the queue. It starts only after you run the queue. ${taskQueueApprovalGuidance(task)}` });
        else if (task.status === 'queued') {
          const blockedReason = taskRunBlockedReason(task);
          const run = addAction('Run', 'runTask', {
            disabled: taskWorkBusy() || !!blockedReason,
            title: blockedReason || taskRunLaunchDescription(task),
          });
          if (blockedReason && !taskWorkBusy()) {
            run.title = blockedReason;
            run.setAttribute('aria-description', blockedReason);
          }
        }
        else if (task.status === 'scheduled') addAction('Unschedule', 'unscheduleTask', { title: `Return this task to the queue. It will not start until you run the queue. ${taskQueueApprovalGuidance(task)}` });
        else if (task.status === 'paused' && task.pendingQuestion) {
          if (primaryAttentionReason !== 'Answer agent question') addAction('Answer', 'answerTask', { title: `Answer the agent question and resume. ${taskQueueApprovalGuidance(task)}` });
        }
        else if (task.status === 'paused' && task.executor === 'builtin' && task.sessionId) { addAction('Resume', 'runTask', { title: `Continue the saved session. ${taskQueueApprovalGuidance(task)}` }); addAction('Ask AI to suggest a resolution', 'suggestTaskResolution', { title: `Draft a recovery follow-up for review; the task resumes only after you accept it. ${taskQueueApprovalGuidance(task)}` }); addAction('Mark done manually', 'completeTaskManually', { title: 'Enter a completion note and mark this task done. Dependent tasks may become eligible.' }); }
        else if (task.status === 'failed' && task.executor === 'builtin' && task.sessionId) { addAction('Ask AI to suggest a resolution', 'suggestTaskResolution', { title: `Draft a recovery follow-up for review; the task resumes only after you accept it. ${taskQueueApprovalGuidance(task)}` }); addAction('Mark done manually', 'completeTaskManually', { title: 'Enter a completion note and mark this task done. Dependent tasks may become eligible.' }); }
        else if (task.status === 'interrupted' && task.executor === 'builtin' && task.sessionId) { addAction('Resume', 'runTask', { title: `Resume the saved session. ${taskQueueApprovalGuidance(task)}` }); addAction('Ask AI to suggest a resolution', 'suggestTaskResolution', { title: `Draft a recovery follow-up for review; the task resumes only after you accept it. ${taskQueueApprovalGuidance(task)}` }); addAction('Mark done manually', 'completeTaskManually', { title: 'Enter a completion note and mark this task done. Dependent tasks may become eligible.' }); }
        else if (task.status === 'interrupted') addAction('Queue fresh retry', 'queueTask', { title: `Review the task and add a fresh run to the queue. It starts only when you run the queue. ${taskQueueApprovalGuidance(task)}` });
        else if (task.status === 'cancelled') addAction('Queue fresh retry', 'queueTask', { title: `Review the cancellation and add a fresh run to the queue. It starts only when you run the queue. ${taskQueueApprovalGuidance(task)}` });
        else if (task.status === 'review') {
          addAction('Approve result', 'approveTaskResult', { title: resultApprovalDescription(task) });
          if (task.executor === 'builtin' && task.sessionId) addAction('Request changes', 'requestTaskChanges', { title: `Enter review feedback and record a changes-requested decision. The saved session continues after that decision. ${taskQueueApprovalGuidance(task)}` });
        }
        for (const details of card.querySelectorAll('details')) {
          const key = kanbanDetailKey(task.id, details.className);
          if (kanbanDetailStates.has(key)) details.open = kanbanDetailStates.get(key);
          details.addEventListener('toggle', () => {
            kanbanDetailStates.delete(key); kanbanDetailStates.set(key, details.open);
            while (kanbanDetailStates.size > 1000) kanbanDetailStates.delete(kanbanDetailStates.keys().next().value);
            saveKanbanView();
          });
        }
        card.append(actions); column.append(card);
      }
      column.addEventListener('dragover', (event) => {
        const draggedId = draggingKanbanTaskId || event.dataTransfer?.getData('text/plain');
        const sourceCard = draggedId && host.querySelector(`.kanban-task[data-task-id="${CSS.escape(draggedId)}"]`);
        const source = sourceCard?.closest('.kanban-column');
        const task = draggedId && state.tasks.find((item) => item.id === draggedId);
        const stateMove = source && source !== column && task ? kanbanLaneMoveAction(task, lane.key) : null;
        const moveTargetStatus = stateMove ? stateMove.status || (lane.key === 'done' ? 'completed' : lane.key === 'ready' ? 'queued' : '') : '';
        const moveTargetLabel = moveTargetStatus === 'completed' ? 'Completed' : moveTargetStatus ? taskStatusLabel({ status: moveTargetStatus }) : lane.title;
        if (!draggedId || !source || state.queueActive || pendingTaskMove || (source !== column && !stateMove)) {
          column.classList.remove('is-drop-target'); column.removeAttribute('data-drop-kind'); return;
        }
        event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        if (!column.classList.contains('is-drop-target')) statusText(stateMove
          ? `Drop in ${lane.title} to move “${task.title}” to ${moveTargetLabel}.`
          : `Drop in ${lane.title} to reorder within this lane.`);
        column.classList.add('is-drop-target');
        if (stateMove) column.dataset.dropKind = 'state'; else column.removeAttribute('data-drop-kind');
      });
      column.addEventListener('dragleave', (event) => { if (!column.contains(event.relatedTarget)) { column.classList.remove('is-drop-target'); column.removeAttribute('data-drop-kind'); } });
      column.addEventListener('drop', (event) => {
        const draggedId = draggingKanbanTaskId || event.dataTransfer?.getData('text/plain');
        const sourceCard = draggedId && host.querySelector(`.kanban-task[data-task-id="${CSS.escape(draggedId)}"]`);
        const originalIndex = sourceCard ? [...sourceCard.parentElement.querySelectorAll('.kanban-task')].indexOf(sourceCard) : -1;
        const dragged = draggedId && [...column.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === draggedId);
        const source = sourceCard?.closest('.kanban-column');
        if (!draggedId || !source || state.queueActive || pendingTaskMove) return;
        if (source !== column) {
          const task = state.tasks.find((item) => item.id === draggedId);
          if (!task || !kanbanLaneMoveAction(task, lane.key)) return;
          event.preventDefault(); column.classList.remove('is-drop-target'); column.removeAttribute('data-drop-kind');
          if (!runKanbanLaneMove(task, lane.key)) statusText(`Could not move “${task.title}” to ${lane.title}. Use the task actions to review its available state changes.`, true);
          return;
        }
        if (!dragged) return;
        event.preventDefault(); column.classList.remove('is-drop-target'); column.removeAttribute('data-drop-kind');
        const target = event.target.closest?.('.kanban-task');
        if (target && target !== dragged) {
          const rect = target.getBoundingClientRect();
          if (event.clientY < rect.top + rect.height / 2) column.insertBefore(dragged, target);
          else column.insertBefore(dragged, target.nextSibling);
        } else column.append(dragged);
        const orderedCards = [...column.querySelectorAll('.kanban-task')];
        const movedIndex = orderedCards.indexOf(dragged);
        const movedTitle = dragged.querySelector('.kanban-task-head strong')?.textContent || 'Task';
        const movement = originalIndex >= 0 && movedIndex !== originalIndex ? (movedIndex > originalIndex ? 'down' : 'up') : '';
        saveKanbanLaneOrder(column, lane.key); renderKanban();
        document.querySelector(`.kanban-task[data-task-id="${CSS.escape(draggedId)}"]`)?.focus({ preventScroll: true });
        statusText(`Moved “${movedTitle}”${movement ? ` ${movement}` : ''} to position ${movedIndex + 1} of ${orderedCards.length} in ${lane.title}.`);
      });
      host.append(column);
    }
    host.scrollLeft = scrollSnapshot.left; host.scrollTop = scrollSnapshot.top;
    const compactVisible = $('kanban-compact-visible');
    if (compactVisible) {
      const visibleCards = [...host.querySelectorAll('.kanban-task')];
      const allCompact = visibleCards.length > 0 && visibleCards.every((card) => card.classList.contains('is-compact'));
      compactVisible.hidden = visibleCards.length === 0;
      compactVisible.disabled = visibleCards.length === 0;
      compactVisible.textContent = allCompact ? 'Expand visible cards' : 'Compact visible cards';
      compactVisible.title = allCompact ? 'Show the full details for tasks in the current Kanban view.' : 'Show only the title and short outcome for every task in the current Kanban view.';
      compactVisible.setAttribute('aria-label', compactVisible.textContent);
      const compactCount = visibleCards.filter((card) => card.classList.contains('is-compact')).length;
      compactVisible.setAttribute('aria-pressed', allCompact ? 'true' : compactCount ? 'mixed' : 'false');
      const expandedCount = visibleCards.length - compactCount;
      compactVisible.setAttribute('aria-description', allCompact
        ? `All ${visibleCards.length} visible task cards are compact. Activating expands all visible cards.`
        : `${compactCount} of ${visibleCards.length} visible task cards are compact; ${expandedCount} are expanded. Activating compacts all visible cards.`);
    }
    syncKanbanTopScroll();
    restoreBoardFocus();
  }
  function renderTaskGraph(tasks) {
    const host = $('task-graph');
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const focusedNode = focused?.closest?.('.task-node');
    const focusSnapshot = focused ? {
      taskId: focusedNode?.dataset.taskId || '',
      isNode: focused === focusedNode,
      className: focused.getAttribute?.('class') || '',
      tagName: focused.tagName,
      ariaLabel: focused.getAttribute?.('aria-label') || '',
      text: (focused.textContent || '').trim(),
    } : null;
    const restoreGraphFocus = (svg = null) => {
      if (!focusSnapshot) return;
      if (!tasks.length) { $('flow-view-button').focus({ preventScroll: true }); return; }
      if (focusSnapshot.taskId) {
        const node = [...(svg?.querySelectorAll('.task-node') || [])].find((item) => item.dataset.taskId === focusSnapshot.taskId);
        if (!node) { host.focus({ preventScroll: true }); return; }
        if (focusSnapshot.isNode) { node.focus({ preventScroll: true }); return; }
        const target = [...node.querySelectorAll('*')].find((item) => item.tagName === focusSnapshot.tagName
          && item.getAttribute('class') === focusSnapshot.className
          && (focusSnapshot.ariaLabel ? item.getAttribute('aria-label') === focusSnapshot.ariaLabel : (item.textContent || '').trim() === focusSnapshot.text));
        (target || node).focus({ preventScroll: true }); return;
      }
      if (focusSnapshot.ariaLabel) {
        const edge = [...(svg?.querySelectorAll('[role="button"]') || [])].find((item) => item.getAttribute('aria-label') === focusSnapshot.ariaLabel);
        if (edge) { edge.focus({ preventScroll: true }); return; }
      }
      host.focus({ preventScroll: true });
    };
    host.replaceChildren();
    state.graphResizeObserver?.disconnect(); state.graphResizeObserver = null;
    state.graphNodes = new Map();
    const toolbar = document.querySelector('.graph-toolbar');
    if (toolbar) toolbar.hidden = tasks.length === 0;
    const graphHelp = document.querySelector('.graph-help');
    if (graphHelp) graphHelp.hidden = tasks.length === 0;
    if (!tasks.length) {
      host.hidden = false; host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Task dependency flow');
      const empty = document.createElement('section'); empty.className = 'flow-empty-state'; empty.setAttribute('aria-labelledby', 'flow-empty-title');
      const title = document.createElement('h3'); title.id = 'flow-empty-title';
      const message = document.createElement('p'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
      if (!state.hasWorkspace) {
        title.textContent = 'Open a project folder to build a flow';
        message.textContent = 'Add a project folder before creating tasks and connecting their prerequisites.';
      } else if (state.tasks.some((task) => task.archived)) {
        title.textContent = 'No active tasks in this flow';
        message.textContent = 'All existing tasks are archived. Create a new draft to start a flow.';
      } else {
        title.textContent = 'Start with a task draft';
        message.textContent = 'Create task drafts, then connect prerequisites to show the order they can run.';
      }
      const create = document.createElement('button'); create.type = 'button'; create.className = 'primary'; create.textContent = state.hasWorkspace ? 'Create quick task' : 'Open project folders'; create.onclick = () => $('guided-setup').click();
      if (state.hasWorkspace) create.setAttribute('aria-label', 'Create a quick task from the empty dependency flow');
      empty.append(title, message, create); host.append(empty);
      state.graphPositions = {}; updateGraphControls(); restoreGraphFocus(); return;
    }
    host.hidden = false; host.tabIndex = 0;
    host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Task dependency flow');
    let connectingFrom = '', drag = null, dragFrame = 0, marquee = null, suppressClick = '';
    const byId = new Map(tasks.map((task) => [task.id, task])), layers = new Map(), positions = new Map();
    const layer = (task, seen = new Set()) => { if (layers.has(task.id)) return layers.get(task.id); if (seen.has(task.id)) return 0; seen.add(task.id); const value = task.dependsOn?.length ? 1 + Math.max(...task.dependsOn.map((id) => layer(byId.get(id) || { id, dependsOn: [] }, seen))) : 0; layers.set(task.id, value); return value; };
    tasks.forEach((task) => layer(task));
    const rows = [];
    for (const task of tasks) {
      const col = layers.get(task.id), row = rows[col] || 0; rows[col] = row + 1;
      const automatic = { x: 24 + col * 250, y: 24 + row * 104 };
      const point = task.position || automatic;
      positions.set(task.id, { x: point.x, y: point.y });
    }
    state.graphPositions = Object.fromEntries(positions);
    let width = Math.max(274, ...[...positions.values()].map((point) => point.x + 250));
    let height = Math.max(120, ...[...positions.values()].map((point) => point.y + 108));
    const svgNS = 'http://www.w3.org/2000/svg', zoom = state.graphZoom || 1;
    const svg = document.createElementNS(svgNS, 'svg');
    const sizeCanvas = () => { svg.setAttribute('viewBox', `0 0 ${width} ${height}`); svg.setAttribute('width', String(Math.round(width * zoom))); svg.setAttribute('height', String(Math.round(height * zoom))); };
    sizeCanvas(); svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', 'Task dependency flow editor');
    const connect = (sourceId, targetId) => {
      if (!sourceId || !targetId || sourceId === targetId) { statusText('Choose two different tasks for a dependency.', true); return; }
      const target = state.tasks.find((item) => item.id === targetId);
      if (!target || target.status === 'running' || state.queueActive) { statusText('Stop the queue before changing task dependencies.', true); return; }
      const dependencies = [...new Set([...(target.dependsOn || []), sourceId])];
      if (dependencies.length === (target.dependsOn || []).length) { statusText('That dependency already exists.'); return; }
      post('saveTask', { task: { id: targetId, dependsOn: dependencies } });
      statusText(`Added “${byId.get(sourceId)?.title || sourceId}” as a prerequisite for “${target.title}”.`);
    };
    const disconnect = (sourceId, targetId) => {
      const target = state.tasks.find((item) => item.id === targetId);
      if (!target || target.status === 'running' || state.queueActive) { statusText('Stop the queue before changing task dependencies.', true); return; }
      post('saveTask', { task: { id: targetId, dependsOn: (target.dependsOn || []).filter((id) => id !== sourceId) } });
      statusText(`Removed prerequisite “${byId.get(sourceId)?.title || sourceId}” from “${target.title}”.`);
    };
    const finishConnection = (targetId) => { if (!connectingFrom) return; connect(connectingFrom, targetId); connectingFrom = ''; };
    // Resolve a dragged connector during capture, before any nested port handler
    // can stop propagation or pointer capture changes the eventual target.
    svg.addEventListener('pointerup', (event) => {
      if (!connectingFrom) return;
      // Browsers can keep pointerup targeted at the output port after implicit
      // pointer capture, even when the pointer was released over another node.
      const input = event.target?.closest?.('.task-port-input')
        || document.elementFromPoint(event.clientX, event.clientY)?.closest?.('.task-port-input');
      const target = input?.closest?.('.task-node')?.dataset.taskId;
      if (target) finishConnection(target);
    }, true);
    const edges = [], edgesByTask = new Map(), nodeGroups = new Map();
    const addIncidentEdge = (id, edge) => { if (!edgesByTask.has(id)) edgesByTask.set(id, new Set()); edgesByTask.get(id).add(edge); };
    const syncEdges = (changedIds = null) => {
      const affectedEdges = changedIds ? new Set([...new Set(changedIds)].flatMap((id) => [...(edgesByTask.get(id) || [])])) : edges;
      for (const edge of affectedEdges) { const a = positions.get(edge.from), b = positions.get(edge.to); edge.path.setAttribute('d', `M ${a.x + 190} ${a.y + 32} C ${a.x + 225} ${a.y + 32}, ${b.x - 25} ${b.y + 32}, ${b.x} ${b.y + 32}`); }
    };
    const flushDragFrame = () => {
      dragFrame = 0; if (!drag) return;
      const points = drag.ids.map((id) => { const origin = drag.origins.get(id); return [id, { x: Math.max(0, Math.min(10000, origin.x + (drag.dx || 0))), y: Math.max(0, Math.min(10000, origin.y + (drag.dy || 0))) }]; });
      if (points.every(([id, point]) => point.x === positions.get(id).x && point.y === positions.get(id).y)) return;
      drag.moved = true;
      for (const [id, point] of points) { positions.set(id, point); nodeGroups.get(id)?.setAttribute('transform', `translate(${point.x},${point.y})`); width = Math.max(width, point.x + 250); height = Math.max(height, point.y + 108); }
      sizeCanvas(); syncEdges(points.map(([id]) => id));
    };
    for (const task of tasks) for (const id of task.dependsOn || []) {
      const from = byId.get(id), to = task; if (!from) continue;
      const path = document.createElementNS(svgNS, 'path'); path.setAttribute('class', 'task-edge'); path.setAttribute('marker-end', 'url(#task-arrow)'); path.setAttribute('tabindex', '0'); path.setAttribute('role', 'button'); path.setAttribute('aria-label', `Prerequisite ${from.title} to ${to.title}. Activate or press Delete to remove.`);
      path.onclick = (event) => { event.stopPropagation(); disconnect(from.id, to.id); };
      path.onpointerdown = (event) => event.stopPropagation();
      path.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ' || event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); disconnect(from.id, to.id); } };
      const edge = { from: from.id, to: to.id, path };
      edges.push(edge); addIncidentEdge(from.id, edge); addIncidentEdge(to.id, edge); svg.append(path);
    }
    const defs = document.createElementNS(svgNS, 'defs'), marker = document.createElementNS(svgNS, 'marker'), arrow = document.createElementNS(svgNS, 'path'); marker.id = 'task-arrow'; marker.setAttribute('markerWidth', '8'); marker.setAttribute('markerHeight', '8'); marker.setAttribute('refX', '7'); marker.setAttribute('refY', '4'); marker.setAttribute('orient', 'auto'); marker.setAttribute('markerUnits', 'strokeWidth'); arrow.setAttribute('d', 'M0,0 L8,4 L0,8 z'); arrow.setAttribute('class', 'task-arrow'); marker.append(arrow); defs.append(marker); svg.prepend(defs);
    for (const task of tasks) {
      const group = document.createElementNS(svgNS, 'g'); group.setAttribute('class', 'task-node'); group.dataset.taskId = task.id; group.dataset.status = task.status || 'draft';
      nodeGroups.set(task.id, group);
      const rect = document.createElementNS(svgNS, 'rect'); rect.setAttribute('width', '190'); rect.setAttribute('height', '96'); rect.setAttribute('rx', '8');
      const title = document.createElementNS(svgNS, 'text'); title.setAttribute('x', '12'); title.setAttribute('y', '25'); title.textContent = task.title.slice(0, 24);
      const meta = document.createElementNS(svgNS, 'text'); meta.setAttribute('x', '12'); meta.setAttribute('y', '46'); meta.textContent = `${taskStatusLabel(task)} · ${task.priority || 'normal'} priority · ${task.mode || 'build'} · ${task.agentId || task.providerId}${task.modelId ? ' · ' + task.modelId : ''}`;
      const providerId = task.providerId || 'default';
      const providerLabel = state.providers.find((provider) => provider.id === providerId)?.label || providerId;
      const config = document.createElementNS(svgNS, 'text'); config.setAttribute('x', '12'); config.setAttribute('y', '62'); config.setAttribute('class', 'task-node-config'); config.textContent = `${providerLabel} · ${(task.skillNames || []).length + (task.sharedSkillRefs || []).length} skills · ${task.toolNames == null ? 'all tools' : task.toolNames.length + ' tools'}`;
      const runtime = document.createElementNS(svgNS, 'text'); runtime.setAttribute('x', '12'); runtime.setAttribute('y', '80'); runtime.setAttribute('class', 'task-node-runtime');
      const permissions = [task.edits ? 'edits' : 'read-only', task.commands ? 'commands' : 'no commands'];
      const roleSummary = task.multiAgentRoles?.length ? ` · roles: ${task.multiAgentRoles.join(', ')}` : '';
      runtime.textContent = `${task.executor === 'cli' ? 'CLI' : 'Built-in'} · ${permissions.join(' · ')}${task.multiAgent ? ` · multi-agent${roleSummary}` : ''}${task.verificationCommands?.length ? ` · ${task.verificationCommands.length} checks` : ''}${task.reviewRequired ? ' · review gate' : ''}${task.autoRestartOnHostRestart ? ' · restart once after host stop' : ''}`;
      const details = document.createElementNS(svgNS, 'title');
      details.textContent = `${task.title}
${taskStatusLabel(task)} · ${task.mode || 'build'} · agent ${task.agentId || 'workspace default'}
Model ${providerLabel} (${providerId})${task.modelId ? ' · ' + task.modelId : ''} · workspace skills ${(task.skillNames || []).join(', ') || 'none'} · pinned codeiX skills ${(task.sharedSkillRefs || []).map(skill => skill.name).join(', ') || 'none'} · tools ${task.toolNames == null ? 'all host-available' : task.toolNames.join(', ') || 'none'}
${task.executor === 'cli' ? 'External CLI' : 'Built-in Coding Agent'} · ${permissions.join(' · ')}${task.multiAgent ? ` · multi-agent enabled${roleSummary}` : ''}${task.executor === 'builtin' ? ` · rate-limit resume ${task.resumeOnRateLimit === false ? 'off' : 'on'}` : ''}${task.verificationCommands?.length ? ` · ${task.verificationCommands.length} verification checks` : ''}${task.reviewRequired ? ' · human review required before dependents run' : ''}${task.autoRestartOnHostRestart ? ' · detached CLI may restart once after both old processes exit and its worktree is clean' : ''}`;
      group.setAttribute('aria-label', details.textContent.replace(/\n/g, '. ') + '. Activate to edit task.');
      const edit = document.createElementNS(svgNS, 'text'); edit.setAttribute('x', '178'); edit.setAttribute('y', '94'); edit.setAttribute('class', 'task-node-edit'); edit.setAttribute('role', 'button'); edit.setAttribute('tabindex', '0'); edit.setAttribute('text-anchor', 'end'); edit.textContent = 'Edit'; edit.setAttribute('aria-label', `Edit ${task.title}`);
      edit.onclick = (event) => { event.stopPropagation(); requestEditorDiscard(() => { const current = state.tasks.find((item) => item.id === task.id) || task; clearGraphDraft(); resetFollowupPreviewForTask(task.id); state.selectedTaskIds = [task.id]; state.selectedId = task.id; setForm(current); renderSkills(current.skillNames); showTaskConfiguration(); }, { clearGraph: true }); };
      edit.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); edit.onclick(event); } };
      group.append(details, rect, title, meta, config, runtime, edit);
      state.graphNodes.set(task.id, { group, title, meta, details, config, runtime });
      const input = document.createElementNS(svgNS, 'circle'); input.setAttribute('class', 'task-port task-port-input'); input.setAttribute('cx', '0'); input.setAttribute('cy', '32'); input.setAttribute('r', '7'); input.setAttribute('tabindex', '0'); input.setAttribute('role', 'button'); input.setAttribute('aria-label', `Prerequisite input for ${task.title}. Press Enter after selecting an output task.`); input.onpointerdown = (event) => event.stopPropagation(); input.onpointerup = (event) => { event.stopPropagation(); finishConnection(task.id); }; input.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); finishConnection(task.id); } };
      const mayConnect = () => { const current = state.tasks.find((item) => item.id === task.id); return !!current && current.status !== 'running' && !state.queueActive; };
      const output = document.createElementNS(svgNS, 'circle'); output.setAttribute('class', 'task-port task-port-output'); output.setAttribute('cx', '190'); output.setAttribute('cy', '32'); output.setAttribute('r', '7'); output.setAttribute('tabindex', '0'); output.setAttribute('role', 'button'); output.setAttribute('aria-label', `Dependency output for ${task.title}. Drag or press Enter, then choose a prerequisite input.`); output.onpointerdown = (event) => { event.stopPropagation(); if (!mayConnect()) return; connectingFrom = task.id; statusText(`Choose a prerequisite input for “${task.title}”.`); }; output.onpointerup = (event) => event.stopPropagation(); output.onkeydown = (event) => { if ((event.key === 'Enter' || event.key === ' ') && mayConnect()) { event.preventDefault(); connectingFrom = task.id; statusText(`Choose a prerequisite input for “${task.title}”.`); } };
      group.append(input, output); group.setAttribute('transform', `translate(${positions.get(task.id).x},${positions.get(task.id).y})`); group.setAttribute('tabindex', '0'); group.setAttribute('role', 'button'); group.setAttribute('aria-label', details.textContent.replace(/\n/g, '. ') + '. Drag to arrange, or activate to edit task.');
      if ((state.selectedTaskIds || []).includes(task.id)) group.classList.add('selected');
      group.onpointerdown = (event) => {
        if (event.target === input || event.target === output || event.button !== 0 || state.tasks.find((item) => item.id === task.id)?.status === 'running' || state.queueActive) return;
        event.preventDefault(); group.setPointerCapture?.(event.pointerId);
        const ids = (state.selectedTaskIds || []).includes(task.id) ? state.selectedTaskIds : [task.id];
        drag = { id: task.id, group, ids, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origins: new Map(ids.map((id) => [id, { ...positions.get(id) }])), moved: false };
      };
      group.onpointermove = (event) => {
        if (!drag || drag.id !== task.id || drag.pointerId !== event.pointerId) return;
        const box = svg.getBoundingClientRect(), scaleX = width / Math.max(1, box.width), scaleY = height / Math.max(1, box.height);
        drag.dx = Math.round((event.clientX - drag.startX) * scaleX); drag.dy = Math.round((event.clientY - drag.startY) * scaleY);
        if (!dragFrame) dragFrame = requestAnimationFrame(flushDragFrame);
      };
      group.onpointerup = (event) => {
        if (!drag || drag.id !== task.id || drag.pointerId !== event.pointerId) return;
        if (dragFrame) cancelAnimationFrame(dragFrame); flushDragFrame();
        const ended = drag; drag = null;
        if (ended.moved) { const updates = ended.ids.map((id) => { const position = positions.get(id); const item = byId.get(id); item.position = position; return { id, position }; }); suppressClick = task.id; post('saveTaskPositions', { positions: updates }); statusText(updates.length === 1 ? `Moved “${task.title}” on the flow canvas.` : `Moved ${updates.length} selected tasks.`); }
      };
      group.onpointercancel = (event) => { if (!drag || drag.id !== task.id || drag.pointerId !== event.pointerId) return; if (dragFrame) cancelAnimationFrame(dragFrame); dragFrame = 0; const changedIds = [...drag.origins.keys()]; for (const [id, point] of drag.origins) { positions.set(id, point); nodeGroups.get(id)?.setAttribute('transform', `translate(${point.x},${point.y})`); } drag = null; syncEdges(changedIds); };
      group.onclick = (event) => { if (event.target === input || event.target === output) return; if (suppressClick === task.id) { suppressClick = ''; return; } requestEditorDiscard(() => { if (state.graphMultiSelectMode || event.shiftKey || event.ctrlKey || event.metaKey) { clearGraphDraft(); const selected = new Set(state.selectedTaskIds || []); if (selected.has(task.id)) selected.delete(task.id); else selected.add(task.id); state.selectedTaskIds = [...selected]; renderTaskGraph(state.tasks.filter((item) => !item.archived)); updateGraphControls(); return; } const current = state.tasks.find((item) => item.id === task.id) || task; clearGraphDraft(); resetFollowupPreviewForTask(task.id); state.selectedTaskIds = [task.id]; state.selectedId = task.id; setForm(current); renderSkills(current.skillNames); showTaskConfiguration(); renderTaskGraph(state.tasks.filter((item) => !item.archived)); updateGraphControls(); }, { clearGraph: true }); };
      group.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); group.onclick(event); } };
      svg.append(group);
    }
    syncEdges();
    const canvasPoint = (event) => { const box = svg.getBoundingClientRect(); return { x: Math.max(0, Math.min(width, (event.clientX - box.left) * width / Math.max(1, box.width))), y: Math.max(0, Math.min(height, (event.clientY - box.top) * height / Math.max(1, box.height))) }; };
    svg.onpointerdown = (event) => {
      if (event.target !== svg || event.button !== 0) return;
      event.preventDefault(); svg.setPointerCapture?.(event.pointerId);
      let panOrigin = null;
      if (event.shiftKey) {
        const start = canvasPoint(event), rect = document.createElementNS(svgNS, 'rect');
        rect.setAttribute('class', 'graph-selection-marquee'); rect.setAttribute('x', String(start.x)); rect.setAttribute('y', String(start.y)); rect.setAttribute('width', '0'); rect.setAttribute('height', '0'); svg.append(rect);
        marquee = { pointerId: event.pointerId, start, rect, additive: event.ctrlKey || event.metaKey, original: new Set(state.selectedTaskIds || []) };
      } else {
        panOrigin = { x: event.clientX, y: event.clientY, left: host.scrollLeft, top: host.scrollTop };
      }
      svg.onpointermove = (next) => {
        if (next.pointerId !== event.pointerId) return;
        if (marquee?.pointerId === event.pointerId) { const point = canvasPoint(next), x = Math.min(point.x, marquee.start.x), y = Math.min(point.y, marquee.start.y); marquee.rect.setAttribute('x', String(x)); marquee.rect.setAttribute('y', String(y)); marquee.rect.setAttribute('width', String(Math.abs(point.x - marquee.start.x))); marquee.rect.setAttribute('height', String(Math.abs(point.y - marquee.start.y))); }
        else if (panOrigin) { host.scrollLeft = panOrigin.left - (next.clientX - panOrigin.x); host.scrollTop = panOrigin.top - (next.clientY - panOrigin.y); }
      };
      svg.onpointerup = (up) => {
        if (up.pointerId !== event.pointerId) return;
        if (marquee?.pointerId === event.pointerId) {
          const end = canvasPoint(up), box = { left: Math.min(end.x, marquee.start.x), top: Math.min(end.y, marquee.start.y), right: Math.max(end.x, marquee.start.x), bottom: Math.max(end.y, marquee.start.y) };
          const selected = marquee.additive ? new Set(marquee.original) : new Set();
          for (const task of tasks) { const point = positions.get(task.id); if (point.x <= box.right && point.x + 190 >= box.left && point.y <= box.bottom && point.y + 96 >= box.top) selected.add(task.id); }
          marquee.rect.remove(); marquee = null; state.selectedTaskIds = [...selected];
          svg.onpointermove = null; svg.onpointerup = null; svg.onpointercancel = null;
          renderTaskGraph(state.tasks.filter((task) => !task.archived)); updateGraphControls();
        } else { svg.onpointermove = null; svg.onpointerup = null; svg.onpointercancel = null; }
      };
      svg.onpointercancel = (cancel) => { if (cancel.pointerId !== event.pointerId) return; marquee?.rect.remove(); marquee = null; svg.onpointermove = null; svg.onpointerup = null; svg.onpointercancel = null; };
    };
    svg.classList.add('flow-canvas'); host.append(svg); updateGraphControls(); restoreGraphFocus(svg);
  }
  function updateTaskGraphProgress(task) {
    const node = state.graphNodes?.get(task.id);
    if (!node) return;
    node.meta.textContent = `${taskStatusLabel(task)} · ${task.mode || 'build'} · ${task.agentId || task.providerId || 'workspace default'}`;
    const permissions = [task.edits ? 'edits' : 'read-only', task.commands ? 'commands' : 'no commands'];
    const roleSummary = task.multiAgentRoles?.length ? ` · roles: ${task.multiAgentRoles.join(', ')}` : '';
    node.runtime.textContent = `${task.executor === 'cli' ? 'CLI' : 'Built-in'} · ${permissions.join(' · ')}${task.multiAgent ? ` · multi-agent${roleSummary}` : ''}${task.verificationCommands?.length ? ` · ${task.verificationCommands.length} checks` : ''}${task.reviewRequired ? ' · review gate' : ''}${task.autoRestartOnHostRestart ? ' · restart once after host stop' : ''}`;
    const providerId = task.providerId || 'default';
    const providerLabel = state.providers.find((provider) => provider.id === providerId)?.label || providerId;
    node.details.textContent = `${task.title}\n${taskStatusLabel(task)} · ${task.mode || 'build'} · agent ${task.agentId || 'workspace default'}\nModel ${providerLabel} (${providerId})${task.modelId ? ' · ' + task.modelId : ''} · workspace skills ${(task.skillNames || []).join(', ') || 'none'} · pinned codeiX skills ${(task.sharedSkillRefs || []).map(skill => skill.name).join(', ') || 'none'} · tools ${task.toolNames == null ? 'all host-available' : task.toolNames.join(', ') || 'none'}\n${task.executor === 'cli' ? 'External CLI' : 'Built-in Coding Agent'} · ${permissions.join(' · ')}${task.multiAgent ? ` · multi-agent enabled${roleSummary}` : ''}${task.executor === 'builtin' ? ` · rate-limit resume ${task.resumeOnRateLimit === false ? 'off' : 'on'}` : ''}${task.verificationCommands?.length ? ` · ${task.verificationCommands.length} verification checks` : ''}${task.reviewRequired ? ' · human review required before dependents run' : ''}${task.autoRestartOnHostRestart ? ' · detached CLI may restart once after both old processes exit and its worktree is clean' : ''}`;
    node.group.setAttribute('aria-label', node.details.textContent.replace(/\n/g, '. ') + '. Drag to arrange, or activate to edit task.');
    node.group.dataset.status = task.status;
  }
  function updateGraphControls() {
    const selected = (state.selectedTaskIds || []).map((id) => state.tasks.find((task) => task.id === id)).filter((task) => task && !task.archived);
    const count = selected.length;
    const busy = state.queueActive || !!(state.activeTaskIds?.length || state.activeTaskId) || !!state.graphConfigPendingId
      || !!state.workspaceSwitchBusy || !!state.teamPlanBusy || !!state.preparingFanout || !!state.activeSetupTaskIds?.length;
    const editableSelection = count > 0 && selected.every((task) => task.status !== 'running');
    const builtInOnly = editableSelection && selected.every((task) => task.executor !== 'cli');
    const first = selected[0];
    const restrictTools = $('graph-tools-restricted');
    const preserveDraft = state.graphConfigDraftDirty && JSON.stringify(state.graphConfigDraftIds) === JSON.stringify(state.selectedTaskIds || []);
    if (state.graphConfigDraftDirty && !preserveDraft) clearGraphDraft();
    if (!preserveDraft) for (const id of GRAPH_JSON_FIELDS) $(id).removeAttribute('aria-invalid');
    if (!preserveDraft) $('graph-timeout').removeAttribute('aria-invalid');
    if (!preserveDraft) $('graph-agent').value = first?.agentId || '';
    updateAgentIdentity('graph-agent', 'graph-agent-identity');
    if (!preserveDraft) {
    $('graph-provider').value = first?.providerId || 'default';
    $('graph-title').value = first?.title || '';
    $('graph-goal').value = first?.goal || '';
    $('graph-priority').value = first?.priority || 'normal';
    $('graph-mode').value = first?.mode || 'build';
    $('graph-edits').checked = first?.edits === true;
    $('graph-commands').checked = first?.commands === true;
    $('graph-review-required').checked = first?.reviewRequired === true;
    $('graph-timeout').value = String(first?.maxRunSeconds || 0);
    $('graph-verification').value = first?.verificationCommands?.length ? JSON.stringify(first.verificationCommands, null, 2) : '';
    $('graph-input-schema').value = first?.inputSchema ? JSON.stringify(first.inputSchema, null, 2) : '';
    $('graph-output-schema').value = first?.outputSchema ? JSON.stringify(first.outputSchema, null, 2) : '';
    if (!preserveDraft) $('graph-model').value = first?.modelId || '';
    for (const option of $('graph-skills').options) option.selected = (first?.skillNames || []).includes(option.value);
    restrictTools.checked = Array.isArray(first?.toolNames);
    for (const option of $('graph-tools').options) option.selected = (first?.toolNames || []).includes(option.value);
    }
    state.graphConfigSnapshot = {
      title: first?.title || '', goal: first?.goal || '', priority: first?.priority || 'normal', agentId: first?.agentId || '',
      providerId: first?.providerId || 'default', modelId: first?.modelId || '', mode: first?.mode || 'build',
      edits: first?.edits === true, commands: first?.commands === true, reviewRequired: first?.reviewRequired === true,
      maxRunSeconds: String(first?.maxRunSeconds || 0), verificationCommands: first?.verificationCommands?.length ? JSON.stringify(first.verificationCommands, null, 2) : '',
      inputSchema: first?.inputSchema ? JSON.stringify(first.inputSchema, null, 2) : '', outputSchema: first?.outputSchema ? JSON.stringify(first.outputSchema, null, 2) : '',
      skillNames: [...(first?.skillNames || [])], toolsRestricted: Array.isArray(first?.toolNames), toolNames: Array.isArray(first?.toolNames) ? [...first.toolNames] : [],
    };
    $('graph-apply-model').disabled = !editableSelection || busy;
    $('graph-apply-core').disabled = !editableSelection || busy;
    for (const id of ['graph-title', 'graph-goal', 'graph-priority', 'graph-agent', 'graph-provider', 'graph-model']) $(id).disabled = !editableSelection || busy;
    $('graph-apply-skills').disabled = !builtInOnly || busy;
    $('graph-apply-tools').disabled = !builtInOnly || busy;
    $('graph-tools').disabled = !builtInOnly || busy || !restrictTools.checked;
    $('graph-skills').disabled = !builtInOnly || busy;
    $('graph-verification').disabled = !builtInOnly || busy;
    $('graph-input-schema').disabled = !builtInOnly || busy;
    $('graph-output-schema').disabled = !builtInOnly || busy;
    $('graph-mode').disabled = !editableSelection || selected.some((task) => task.executor === 'cli') || busy;
    $('graph-edits').disabled = !editableSelection || $('graph-mode').value === 'plan' || busy;
    $('graph-commands').disabled = !editableSelection || $('graph-mode').value === 'plan' || busy;
    $('graph-review-required').disabled = !editableSelection || busy;
    $('graph-timeout').disabled = !editableSelection || busy;
    const selectionLabel = count ? `${count} selected task${count === 1 ? '' : 's'}` : 'selected tasks';
    $('graph-apply-model').textContent = `Apply agent and model to ${selectionLabel}`;
    $('graph-apply-core').textContent = `Apply configuration to ${selectionLabel}`;
    $('graph-apply-skills').textContent = `Apply skills to ${selectionLabel}`;
    $('graph-apply-tools').textContent = `Apply tool allowlist to ${selectionLabel}`;
    const label = $('graph-selection-count'); if (label) label.textContent = `${count} selected`;
    const openGraphConfig = $('graph-config-open'); if (openGraphConfig) { openGraphConfig.disabled = !editableSelection || busy; openGraphConfig.textContent = count ? `Configure ${count} selected` : 'Configure selected'; openGraphConfig.title = busy ? activeWorkWaitLabel() : editableSelection ? `Open task configuration for ${count} selected task${count === 1 ? '' : 's'}.` : 'Select one or more non-running tasks to configure.'; }
    const graphConfigTitle = $('graph-config-title'); if (graphConfigTitle) graphConfigTitle.textContent = count ? `Configure ${count} selected task${count === 1 ? '' : 's'}` : 'Configure selected tasks';
    const queueSelected = $('graph-queue-selected');
    if (queueSelected) {
      const draftsOnly = count > 0 && selected.every((task) => task.status === 'draft');
      queueSelected.disabled = busy || !draftsOnly;
      queueSelected.title = busy ? activeWorkWaitLabel()
        : draftsOnly ? `Add these ${count} drafts to the queue. No agent starts until you start the queue. ${mixedQueueApprovalGuidance()}`
          : count ? 'Bulk queueing accepts draft tasks only. Adjust the selection to continue.'
            : 'Select one or more draft tasks. Queueing starts no agent.';
      queueSelected.setAttribute('aria-label', draftsOnly ? `Queue ${count} selected draft${count === 1 ? '' : 's'}` : 'Queue selected drafts');
      queueSelected.setAttribute('aria-description', queueSelected.title);
    }
    for (const id of ['graph-align-left', 'graph-align-top', 'graph-distribute']) { const button = $(id); if (button) button.disabled = busy || count < (id === 'graph-distribute' ? 3 : 2); }
    const duplicate = $('graph-duplicate'); if (duplicate) duplicate.disabled = busy || !count;
    const fanout = $('graph-fanout'); const single = count === 1 ? selected[0] : null; if (fanout) fanout.disabled = busy || state.preparingFanout || !single || !['builtin', 'cli'].includes(single.executor) || single.executor === 'cli' && !single.cli || !single.goal?.trim() || single.status === 'running';
    const layout = $('graph-auto-layout'); if (layout) layout.disabled = busy || !state.tasks.some((task) => !task.archived);
  }
  function applyPositions(updates, label) {
    if (!updates.length) return;
    const active = new Map(state.tasks.map((task) => [task.id, task]));
    for (const update of updates) { const task = active.get(update.id); if (task) task.position = update.position; }
    post('saveTaskPositions', { positions: updates });
    renderTaskGraph(state.tasks.filter((task) => !task.archived)); statusText(label);
  }
  function alignSelected(axis) {
    const selected = state.tasks.filter((task) => (state.selectedTaskIds || []).includes(task.id) && !task.archived);
    if (selected.length < 2) return;
    const points = selected.map((task) => task.position || state.graphPositions?.[task.id] || { x: 24, y: 24 });
    const target = Math.min(...points.map((point) => point[axis]));
    const updates = selected.map((task, index) => ({ id: task.id, position: { ...points[index], [axis]: target } }));
    applyPositions(updates, axis === 'x' ? `Aligned ${selected.length} tasks to the left.` : `Aligned ${selected.length} tasks to the top.`);
  }
  function distributeSelected() {
    const selected = state.tasks.filter((task) => (state.selectedTaskIds || []).includes(task.id) && !task.archived).map((task) => ({ task, position: task.position || state.graphPositions?.[task.id] || { x: 24, y: 24 } })).sort((a, b) => a.position.x - b.position.x);
    if (selected.length < 3) return;
    const left = selected[0].position.x, right = selected.at(-1).position.x, step = (right - left) / (selected.length - 1);
    applyPositions(selected.map(({ task, position }, index) => ({ id: task.id, position: { ...position, x: Math.round(left + step * index) } })), `Distributed ${selected.length} tasks horizontally.`);
  }
  function autoLayout() {
    const tasks = state.tasks.filter((task) => !task.archived), byId = new Map(tasks.map((task) => [task.id, task])), layers = new Map(), rows = [];
    const layer = (task, seen = new Set()) => { if (layers.has(task.id)) return layers.get(task.id); if (seen.has(task.id)) return 0; seen.add(task.id); const value = task.dependsOn?.length ? 1 + Math.max(...task.dependsOn.map((id) => layer(byId.get(id) || { id, dependsOn: [] }, seen))) : 0; layers.set(task.id, value); return value; };
    for (const task of tasks) layer(task);
    const updates = tasks.map((task) => { const col = layers.get(task.id), row = rows[col] || 0; rows[col] = row + 1; return { id: task.id, position: { x: 24 + col * 250, y: 24 + row * 104 } }; });
    state.selectedTaskIds = [];
    applyPositions(updates, 'Restored automatic flow layout.');
  }
  function updateGraphZoom(delta) {
    state.graphZoom = Math.max(0.6, Math.min(1.8, Math.round(((state.graphZoom || 1) + delta) * 10) / 10));
    syncGraphZoomControls(true);
    renderTaskGraph(state.tasks.filter((task) => !task.archived));
  }
  function syncGraphZoomControls(announce = false) {
    const zoom = Math.round((state.graphZoom || 1) * 100), percent = `${zoom}%`;
    const level = $('graph-zoom-level'); if (level) { level.textContent = percent; level.setAttribute('aria-label', `Canvas zoom: ${zoom} percent`); level.setAttribute('aria-live', announce ? 'polite' : 'off'); }
    const out = $('graph-zoom-out'), inside = $('graph-zoom-in');
    if (out) { out.disabled = zoom <= 60; out.title = `Zoom out · current scale ${percent}`; out.setAttribute('aria-description', out.title); }
    if (inside) { inside.disabled = zoom >= 180; inside.title = `Zoom in · current scale ${percent}`; inside.setAttribute('aria-description', inside.title); }
  }
  function renderWorkspaceInfo() {
    const host = $('workspace-info-summary'); if (!host) return; host.replaceChildren();
    const projects = state.workspaces || [], tasks = state.fleet || [];
    if (!projects.length) { host.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No open projects.' })); return; }
    for (const project of projects) {
      const related = tasks.filter((task) => task.workspaceRoot === project.root);
      const card = document.createElement('article'); card.className = 'workspace-info-card';
      const title = document.createElement('h3'); title.textContent = project.name || project.root;
      const path = document.createElement('code'); path.textContent = project.root || '';
      const status = document.createElement('p'); status.className = 'hint';
      const counts = new Map(); for (const task of related) counts.set(task.status, (counts.get(task.status) || 0) + 1);
      status.textContent = `Tasks ${related.length} · ${[...counts].map(([key, count]) => `${key} ${count}`).join(' · ') || 'no tasks'}`;
      const queue = document.createElement('p'); queue.className = 'hint'; queue.textContent = `Queue: ${related.filter((task) => task.status === 'queued').length} queued · ${related.filter((task) => task.status === 'running').length} running · ${related.filter((task) => task.status === 'review').length} awaiting review`;
      const worktrees = related.filter((task) => task.worktreeIntegration);
      const tree = document.createElement('p'); tree.className = 'hint'; tree.textContent = `Worktrees: ${worktrees.length ? worktrees.map((task) => `${task.title} — ${task.worktreeIntegration.status}`).join(' · ') : 'none prepared'}`;
      const flow = document.createElement('p'); flow.className = 'hint workspace-queue-flow'; flow.textContent = 'Queue flow: Draft → Ready → Running → Review → Completed';
      card.append(title, path, status, queue, tree, flow); host.append(card);
    }
  }
  function renderWorkspaceProjects() {
    const projects = state.workspaces || []; projectList.replaceChildren(); addWorkspaceProject.disabled = !!state.workspaceSwitchBusy;
    if (!projects.length) { projectList.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No project folders are open. Add a folder to this workspace to create or manage its task board.' })); return; }
    projects.forEach((project, index) => {
      const card = document.createElement('article'); card.className = 'workspace-project-card';
      const heading = document.createElement('h3'); heading.textContent = `${index === 0 ? '<default> · ' : ''}${project.name || project.root}`;
      const location = document.createElement('code'); location.textContent = project.root || '';
      const actions = document.createElement('div'); actions.className = 'actions';
      const open = document.createElement('button'); open.type = 'button'; open.textContent = project.root === state.workspaceRoot ? 'Current project' : 'Open project'; open.disabled = !!state.workspaceSwitchBusy || project.root === state.workspaceRoot; open.onclick = () => post('selectWorkspace', { root: project.root });
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove from workspace'; remove.disabled = projects.length <= 1 || !!state.workspaceSwitchBusy; remove.title = projects.length <= 1 ? 'A workspace must keep one project folder open.' : 'Remove this folder from the VS Code workspace. Files on disk are not deleted.'; remove.onclick = () => post('removeWorkspaceProject', { root: project.root });
      actions.append(open, remove); card.append(heading, location, actions); projectList.append(card);
    });
  }
  const permissionControls = [
    { field: 'edits', input: newTaskEditsDefault, reset: newTaskEditsReset, label: 'Allow edits' },
    { field: 'commands', input: newTaskToolsDefault, reset: newTaskToolsReset, label: 'Commands and tools' },
    { field: 'multiAgent', input: newTaskAgentsDefault, reset: newTaskAgentsReset, label: 'Spawn agents' },
    { field: 'autoApproveRun', input: newTaskAutoApproveDefault, reset: newTaskAutoApproveReset, label: 'Auto-approve' },
  ];
  function renderPermissionSettings() {
    const global = state.globalPermissionDefaults || { edits: false, commands: false, autoApproveRun: state.autoApproveDefault !== false };
    const workspaceOverrides = state.workspacePermissionOverrides || {};
    const workspace = state.workspacePermissionDefaults || { ...global, autoApproveRun: state.autoApproveRuns ?? global.autoApproveRun };
    const newTaskOverrides = state.newTaskPermissionOverrides || {};
    const newTask = state.newTaskDefaults || workspace;
    const task = state.tasks.find(item => item.id === state.selectedId && !item.archived);
    if (!state.hasWorkspace && selectedPermissionScope !== 'global') {
      selectedPermissionScope = 'global';
      saveKanbanView();
    }
    const taskValues = {
      edits: task?.edits === true,
      commands: task ? task.commands === true && (!Array.isArray(task.toolNames) || task.toolNames.length > 0) : false,
      multiAgent: task?.multiAgent === true,
      autoApproveRun: task?.autoApproveRun ?? workspace.autoApproveRun ?? true,
    };
    const scope = selectedPermissionScope;
    const values = scope === 'global' ? global : scope === 'workspace' ? workspace : scope === 'task' ? taskValues : newTask;
    const overrides = scope === 'workspace' ? workspaceOverrides : scope === 'newTask' ? newTaskOverrides : {};
    const scopeAvailable = state.hasWorkspace && !taskWorkBusy() && !state.workspaceSwitchBusy;
    permissionScopeGlobal.checked = scope === 'global';
    permissionScopeWorkspace.checked = scope === 'workspace';
    permissionScopeTask.checked = scope === 'task';
    permissionScopeNewTask.checked = scope === 'newTask';
    permissionScopeWorkspace.disabled = !state.hasWorkspace || !!state.workspaceSwitchBusy;
    permissionScopeTask.disabled = !state.hasWorkspace || !task || task.executor !== 'builtin' || task.status === 'running' || taskWorkBusy() || !!state.workspaceSwitchBusy;
    permissionScopeNewTask.disabled = !state.hasWorkspace || !!state.workspaceSwitchBusy;
    permissionSettingsLegend.textContent = scope === 'global' ? 'Global defaults'
      : scope === 'workspace' ? `${state.workspace || 'Workspace'} overrides`
        : scope === 'task' ? task ? `Selected task · ${task.title}` : 'Selected task'
          : 'New task defaults';
    permissionSettingsDescription.textContent = scope === 'global'
      ? 'Defaults for all workspaces. Workspace settings can override them; new tasks copy their effective settings.'
      : scope === 'workspace'
        ? 'Overrides global defaults for this workspace. Unset values inherit from Global.'
        : scope === 'task'
          ? 'Applies directly to the selected built-in task. Auto-approve can inherit from the workspace.'
          : 'Copied into new task drafts. Unset values inherit from this workspace; templates can provide their own values.';
    permissionSettingsDescription.hidden = scope === 'task';
    for (const { field, input, reset, label } of permissionControls) {
      const inherited = scope === 'workspace' && !Object.hasOwn(workspaceOverrides, field)
        || scope === 'newTask' && !Object.hasOwn(newTaskOverrides, field)
        || scope === 'task' && field === 'autoApproveRun' && task?.autoApproveRun == null;
      const hasOverride = scope === 'workspace' && Object.hasOwn(workspaceOverrides, field)
        || scope === 'newTask' && Object.hasOwn(newTaskOverrides, field)
        || scope === 'task' && field === 'autoApproveRun' && !!task && task.autoApproveRun != null;
      input.checked = values?.[field] === true;
      input.indeterminate = inherited;
      input.disabled = scope === 'global' ? false : scope === 'task'
        ? !task || task.executor !== 'builtin' || task.status === 'running' || taskWorkBusy() || !!state.workspaceSwitchBusy || task.mode === 'plan' && field !== 'autoApproveRun'
        : !scopeAvailable;
      input.title = inherited
        ? `${label} inherits ${scope === 'workspace' ? 'the global' : scope === 'newTask' ? 'the workspace' : 'workspace'} setting (${input.checked ? 'on' : 'off'}). Toggle to set an override.`
        : `${label} is ${input.checked ? 'on' : 'off'} for ${scope === 'task' ? 'this task' : scope === 'newTask' ? 'new tasks' : scope}.`;
      input.setAttribute('aria-description', input.title);
      reset.hidden = !hasOverride;
      reset.disabled = !scopeAvailable || scope === 'task' && (!task || task.status === 'running' || taskWorkBusy());
      reset.title = scope === 'workspace' ? 'Remove this workspace override and inherit from Global.'
        : scope === 'newTask' ? 'Remove this new-task override and inherit from Workspace.'
          : 'Remove this task override and inherit from Workspace.';
    }
  }
  function render() {
    const activeEditorControl = taskConfigDialog.open && taskConfigDialog.contains?.(document.activeElement) ? document.activeElement : null;
    const editorFocusSnapshot = activeEditorControl ? {
      id: activeEditorControl.id || '',
      hostId: activeEditorControl.closest?.('#skills, #shared-skill-pins, #multi-agent-role-options')?.id || '',
      tagName: activeEditorControl.tagName,
      type: activeEditorControl.type || '',
      value: activeEditorControl.value || '',
      ariaLabel: activeEditorControl.getAttribute?.('aria-label') || '',
    } : null;
    updateLaunchingTaskNotice();
    const preserveForm = state.editorDraftDirty && state.editorDraftTaskId === state.selectedId;
    const preserveRemovedTaskDraft = preserveForm && !state.tasks.some((task) => task.id === state.editorDraftTaskId);
    if (state.editorDraftDirty && !preserveForm) clearEditorDraft();
    const preserveGraph = state.graphConfigDraftDirty && JSON.stringify(state.graphConfigDraftIds) === JSON.stringify(state.selectedTaskIds || []);
    if (state.graphConfigDraftDirty && !preserveGraph) clearGraphDraft();
    const formSnapshot = preserveForm ? captureControls(TASK_FORM_IDS) : null;
    const autoApproveRunTouchedSnapshot = preserveForm && autoApproveRunTouched;
    const skillSnapshot = preserveForm ? [...$('skills').querySelectorAll('input:checked')].map((input) => input.value) : null;
    const sharedSkillPinSnapshot = preserveForm ? [...$('shared-skill-pins').querySelectorAll('input:checked')].map((input) => input.value) : null;
    const dependencySnapshot = preserveForm ? [...$('dependencies').selectedOptions].map((item) => item.value) : null;
    const detailSnapshot = preserveForm ? [...taskConfigDialog.querySelectorAll('.editor details')].map((details) => details.open) : null;
    $('global-auto-approve').checked = state.autoApproveDefault !== false;
    $('workspace').textContent = (state.workspace ? 'Workspace · ' + state.workspace : 'Choose an open workspace folder to manage tasks.') + (state.agentProfile ? ' · Agent Profile: ' + state.agentProfile.name : ' · Agent Profile: none');
    $('tracker-source-status').textContent = state.trackerSource ? `External task source · ${state.trackerSource.label}${state.trackerSource.target ? ` · ${state.trackerSource.target}` : state.trackerSource.projectId ? ` · ${state.trackerSource.projectId}` : ''}` : 'No external task source configured.';
    $('sync-tracker-source').disabled = !state.hasWorkspace || !state.trackerSource || state.queueActive || state.workspaceSwitchBusy;
    const boardCreateTask = $('open-task-config'), advancedCreateTask = $('open-advanced-task-config');
    if (boardCreateTask) {
      boardCreateTask.textContent = state.hasWorkspace ? 'Create task' : 'Open project folders';
      boardCreateTask.setAttribute('aria-label', state.hasWorkspace ? 'Create a task' : 'Open project folders');
      boardCreateTask.title = state.hasWorkspace ? 'Start with a short task draft. It will not be queued or run until you choose to do so.' : 'Add a project folder before creating a task.';
      document.querySelector('.kanban-create-actions')?.setAttribute('aria-label', state.hasWorkspace ? 'Create a task' : 'Set up a project workspace');
    }
    if (advancedCreateTask) advancedCreateTask.hidden = !state.hasWorkspace;
    renderPermissionSettings();
    if (!quickTaskDraftDirty) {
      $('quick-edits').checked = state.newTaskDefaults?.edits === true;
      $('quick-local-tools').checked = state.newTaskDefaults?.commands === true;
      $('quick-auto-approve').checked = state.newTaskDefaults?.autoApproveRun === true;
    }
    renderWorkspaceProjects();renderWorkspaceInfo();
    $('runtime-note').textContent = state.hasWorkspace
      ? 'Built-in Coding Agent · scheduled runs follow the task approval flow. Worktrees support isolated task files. Opt-in parallel CLI batches run at most eight tasks in clean, distinct prepared worktrees; each external CLI launch requires approval and a worktree is not an OS sandbox.'
      : 'Open a workspace folder to create a task. This view never starts an agent by itself.';
    $('new-task').disabled = !state.hasWorkspace || state.tasks.length >= 100;
    const queueAllHeader = $('queue-all-pending-header');
    const pendingDraftCount = state.tasks.filter((task) => task.status === 'draft' && !task.archived).length;
    const queuedTaskCount = state.tasks.filter((task) => task.status === 'queued' && !task.archived).length;
    const queueBusy = taskWorkBusy() || !!state.workspaceSwitchBusy || !!state.queueActive || !!pendingQueueAction;
    queueAllHeader.disabled = !state.hasWorkspace || (!pendingDraftCount && !queuedTaskCount) || queueBusy;
    if (pendingQueueAction) queueAllHeader.setAttribute('aria-busy', 'true'); else queueAllHeader.removeAttribute('aria-busy');
    queueAllHeader.textContent = pendingQueueAction ? 'Queueing and starting…' : pendingDraftCount
      ? `Queue ${pendingDraftCount} draft${pendingDraftCount === 1 ? '' : 's'} · Run${queuedTaskCount ? ` + ${queuedTaskCount} queued` : ''}`
      : queuedTaskCount ? `Run queue · ${queuedTaskCount}` : 'Queue and run';
    queueAllHeader.title = !state.hasWorkspace ? 'Open a workspace folder before queueing tasks.'
     : queueBusy ? activeWorkWaitLabel()
     : !pendingDraftCount && !queuedTaskCount ? 'Create a task draft or queue a task before running the queue.'
     : pendingDraftCount
      ? `Queue all ${pendingDraftCount} active draft${pendingDraftCount === 1 ? '' : 's'}${queuedTaskCount ? ` with ${queuedTaskCount} already queued` : ''}, then run the queue. ${mixedQueueApprovalGuidance()}`
      : queuedTaskCount ? `Run ${queuedTaskCount} already queued task${queuedTaskCount === 1 ? '' : 's'}. ${mixedQueueApprovalGuidance()}`
        : 'No active drafts or queued tasks are waiting.';
    queueAllHeader.setAttribute('aria-description', queueAllHeader.title);
    const firstRunQueue = $('kanban-first-run-queue');
    if (firstRunQueue) {
      firstRunQueue.disabled = queueAllHeader.disabled;
      firstRunQueue.textContent = pendingQueueAction ? 'Queueing and starting…' : pendingDraftCount
        ? `Queue ${pendingDraftCount} project draft${pendingDraftCount === 1 ? '' : 's'} and run…`
        : queuedTaskCount ? `Run project queue · ${queuedTaskCount}` : 'Queue all and run…';
      firstRunQueue.title = queueAllHeader.title;
      firstRunQueue.removeAttribute('aria-description');
      const firstRunQueueHelp = $('kanban-first-run-queue-help');
      if (firstRunQueueHelp) firstRunQueueHelp.textContent = queueAllHeader.disabled ? queueAllHeader.title : pendingDraftCount
        ? `Queues all ${pendingDraftCount} active project draft${pendingDraftCount === 1 ? '' : 's'}, including drafts hidden by board filters${queuedTaskCount ? `, and starts the queue with ${queuedTaskCount} already queued task${queuedTaskCount === 1 ? '' : 's'}` : ''}. Tasks with unmet prerequisites or incomplete worktree/setup checks wait until ready. ${mixedQueueApprovalGuidance()}`
        : queuedTaskCount ? `Starts the project queue with ${queuedTaskCount} queued task${queuedTaskCount === 1 ? '' : 's'}. Tasks with unmet prerequisites or incomplete worktree/setup checks wait until ready. ${mixedQueueApprovalGuidance()}`
          : mixedQueueApprovalGuidance();
      if (pendingQueueAction) firstRunQueue.setAttribute('aria-busy', 'true'); else firstRunQueue.removeAttribute('aria-busy');
    }
    const removeAllTasks = $('remove-all-tasks');
    if (removeAllTasks) removeAllTasks.disabled = !state.hasWorkspace || !state.tasks.length || taskWorkBusy() || !!state.workspaceSwitchBusy;
    const resetWorkspace = $('reset-workspace');
    if (resetWorkspace) resetWorkspace.disabled = !state.hasWorkspace || taskWorkBusy() || !!state.workspaceSwitchBusy;
    fillChoices({ preserveForm, preserveGraph });
    const current = state.tasks.find((task) => task.id === state.selectedId);
    const selected = (state.selectedTaskIds || []).map((id) => state.tasks.find((task) => task.id === id)).filter((task) => task && !task.archived);
    renderSkills(current?.skillNames || [], preserveForm);
    const deps = $('dependencies'); deps.replaceChildren(); for (const item of state.tasks) if (item.id !== current?.id && !item.archived) { const opt = document.createElement('option'); opt.value = item.id; opt.textContent = `${item.title} · ${taskStatusLabel(item)}`; opt.selected = dependencySnapshot?.includes(item.id) || (!preserveForm && (current?.dependsOn || []).includes(item.id)); deps.append(opt); }
    renderToolChoices(preserveForm || preserveGraph);
    setForm(current);
    if (preserveForm) {
      restoreControls(formSnapshot);
      autoApproveRunTouched = autoApproveRunTouchedSnapshot;
      for (const input of $('skills').querySelectorAll('input')) input.checked = skillSnapshot.includes(input.value);
      for (const input of $('shared-skill-pins').querySelectorAll('input')) input.checked = sharedSkillPinSnapshot.includes(input.value);
      [...taskConfigDialog.querySelectorAll('.editor details')].forEach((details, index) => { if (detailSnapshot[index] !== undefined) details.open = detailSnapshot[index]; });
    }
    if (preserveRemovedTaskDraft) {
      $('save-task').textContent = 'Task removed'; $('save-task').disabled = true;
      $('save-task').title = 'This task was removed from the board. Copy any values you need before closing this editor.';
      $('save-task').setAttribute('aria-description', $('save-task').title);
    } else { $('save-task').removeAttribute('title'); $('save-task').removeAttribute('aria-description'); }
    updateTaskWorktreeReceiptNotice();
    if (pendingTaskAction) lockTaskEditorControls();
    updateAgentIdentity('agent', 'agent-identity');
    updateAgentIdentity('quick-agent', 'quick-agent-identity');
    updateAgentIdentity('graph-agent', 'graph-agent-identity');
    fillTaskTemplates();
    renderTasks();
    syncTaskView();
    renderFleet();
    updateTeamPlanControls();
    syncDiffSelectionControls();
    let renderStatusText = 'Changes save locally to VS Code workspace state.', renderStatusError = false;
    if (state.loadError) { renderStatusText = state.loadError; renderStatusError = true; }
    else if (!state.hasWorkspace) renderStatusText = 'No workspace is open.';
    else if (pendingTaskAction) renderStatusText = taskActionPendingStatus(pendingTaskAction);
    else if (state.queueActive) {
      const limit = state.parallelCliLimit || 8;
      const modes = [state.parallelCli && `CLI batches up to ${limit}`, state.parallelBuiltin && `built-in batches up to ${limit}`].filter(Boolean);
      renderStatusText = modes.length ? `Queue active · parallel ${modes.join(' · ')} · ${mixedQueueApprovalGuidance()} Task-card actions return when the queue stops.` : `Queue active · tasks are running sequentially. ${mixedQueueApprovalGuidance()} Task-card actions return when the queue stops.`;
    } else if ((state.activeTaskIds || []).length) {
      const count = state.activeTaskIds.length;
      renderStatusText = `${count} task${count === 1 ? '' : 's'} running · task-card actions return when active work finishes.`;
    }
    const renderStatusIsAuthoritative = renderStatusError || !state.hasWorkspace || !!state.loadError || !!pendingTaskAction || !!state.queueActive || !!(state.activeTaskIds || []).length;
    if (renderStatusIsAuthoritative || !$('status').textContent || $('status').textContent === lastRenderStatusText) {
      statusText(renderStatusText, renderStatusError);
      lastRenderStatusText = renderStatusText;
    }
    if (editorFocusSnapshot && document.activeElement === document.body) {
      let target = editorFocusSnapshot.id ? $(editorFocusSnapshot.id) : null;
      if (!target && editorFocusSnapshot.hostId) {
        const host = $(editorFocusSnapshot.hostId);
        const candidates = [...(host?.querySelectorAll?.('input,button,select,textarea') || [])].filter((item) => item.tagName === editorFocusSnapshot.tagName);
        target = candidates.find((item) => editorFocusSnapshot.ariaLabel && item.getAttribute('aria-label') === editorFocusSnapshot.ariaLabel)
          || candidates.find((item) => item.type === editorFocusSnapshot.type && String(item.value || '') === editorFocusSnapshot.value);
      }
      if (target && !target.disabled && target.getClientRects().length) target.focus({ preventScroll: true });
    }
  }
  document.addEventListener('input', (event) => {
    if ($('setup-wizard').contains(event.target)) quickTaskDraftDirty = true;
    if (TASK_FORM_IDS.includes(event.target?.id) || event.target?.closest?.('#skills, #multi-agent-role-options')) markEditorDraftDirty();
    if (GRAPH_FORM_IDS.includes(event.target?.id)) markGraphDraftDirty();
  });
  document.addEventListener('change', (event) => {
    if ($('setup-wizard').contains(event.target)) quickTaskDraftDirty = true;
    if (TASK_FORM_IDS.includes(event.target?.id) || event.target?.closest?.('#skills, #multi-agent-role-options')) markEditorDraftDirty();
    if (GRAPH_FORM_IDS.includes(event.target?.id)) markGraphDraftDirty();
  });
  function applySelectedConfiguration(patch) {
    const ids = [...new Set(state.selectedTaskIds || [])];
    if (!ids.length) { statusText('Select a task on the graph first.', true); return; }
    const requestId = `graph-config-${++graphConfigRequestCounter}`;
    state.graphConfigPendingId = requestId;
    state.graphConfigPendingFields = Object.keys(patch);
    updateGraphControls();
    post('applyTaskConfiguration', { ids, patch, requestId });
    statusText(`Applying configuration to ${ids.length} tasks…`);
  }
  function applyGraphCoreConfiguration() {
    const snapshot = state.graphConfigSnapshot || {}, patch = {};
    const compare = (id, key, read = (element) => element.value) => { const value = read($(id)); if (value !== snapshot[key]) return value; };
    for (const [id, key] of [['graph-title', 'title'], ['graph-goal', 'goal'], ['graph-priority', 'priority'], ['graph-agent', 'agentId'], ['graph-provider', 'providerId'], ['graph-model', 'modelId'], ['graph-mode', 'mode']]) {
      const value = compare(id, key, (element) => key === 'providerId' ? element.value || 'default' : element.value);
      if (value !== undefined && ((key !== 'title' && key !== 'goal') || value.trim())) patch[key] = value;
    }
    for (const [id, key] of [['graph-edits', 'edits'], ['graph-commands', 'commands'], ['graph-review-required', 'reviewRequired']]) {
      const value = compare(id, key, (element) => element.checked); if (value !== undefined) patch[key] = value;
    }
    const timeoutValue = compare('graph-timeout', 'maxRunSeconds');
    if (timeoutValue !== undefined) {
      const timeout = Number(timeoutValue || 0);
      if (!Number.isInteger(timeout) || timeout < 0 || timeout > 86400) { $('graph-timeout').setAttribute('aria-invalid', 'true'); $('graph-timeout').focus({ preventScroll: true }); throw Error('Run timeout must be a whole number from 0 to 86400 seconds.'); }
      $('graph-timeout').removeAttribute('aria-invalid');
      patch.maxRunSeconds = timeout;
    }
    for (const [id, key, label, emptyValue] of [['graph-verification', 'verificationCommands', 'Verification commands', []], ['graph-input-schema', 'inputSchema', 'Input schema', null], ['graph-output-schema', 'outputSchema', 'Output schema', null]]) {
      const value = compare(id, key, (element) => element.value);
      if (value !== undefined) {
        const field = $(id), raw = value.trim();
        if (!raw) { field.removeAttribute('aria-invalid'); patch[key] = emptyValue; }
        else try { patch[key] = JSON.parse(raw); field.removeAttribute('aria-invalid'); }
        catch (error) { field.setAttribute('aria-invalid', 'true'); for (let parent = field.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true; field.focus({ preventScroll: true }); throw Error(`${label} must contain valid JSON: ${error.message}`); }
      }
    }
    if (patch.mode === 'plan') { patch.edits = false; patch.commands = false; }
    if (!Object.keys(patch).length) throw Error('Change a field before applying task configuration.');
    applySelectedConfiguration(patch);
  }
  function fleetTaskSearchText(task) {
    const messages = [...(task.pendingHandoffDetails || []), ...(task.pendingStatusRequestDetails || []), ...(task.recentMessageHistory || []), ...(task.recentComments || [])]
      .flatMap((message) => [message.senderTitle, message.senderAgentName, message.senderWorkspaceName, message.text]);
    const roles = (task.delegatedRoles || []).flatMap((role) => [role.id, role.title]);
    const integration = task.worktreeIntegration || {};
    return normalizeSearchText([task.title, task.goal, task.workspace, task.agentName, task.agentId, task.executor, task.status, task.priority,
      task.dueDate, task.trackerLink?.provider, task.trackerLink?.remoteKey, task.trackerLink?.remoteStatus, task.lastMessage, task.pendingQuestion, ...humanAttentionReasons(task), ...(task.labels || []), ...roles,
      integration.status, integration.mergeCommit, ...messages].filter((value) => typeof value === 'string')
      .join(' '));
  }
  function updateFleetSaveAction() {
    const name = $('fleet-view-name')?.value.trim().toLowerCase() || '';
    const exists = name && fleetSavedViews.some((view) => view.name.toLowerCase() === name);
    const limitReached = !exists && fleetSavedViews.length >= 12;
    const button = $('fleet-save-view');
    if (!button) return;
    button.textContent = exists ? 'Update view' : 'Save view';
    button.disabled = !name || limitReached;
    button.title = !name ? 'Enter a name to save this Fleet view.' : limitReached ? 'You can save up to 12 Fleet views. Delete one before adding another.' : exists ? 'Update this saved view with the current Fleet filter, agent and search.' : 'Save the current Fleet filter, agent and search as a named view.';
    button.setAttribute('aria-description', button.title);
  }
  function syncSavedFleetViews(groups) {
    const select = $('fleet-saved-view'), shortcuts = $('fleet-saved-view-shortcuts');
    const focusedName = shortcuts?.contains(document.activeElement) ? document.activeElement.dataset.fleetViewName || '' : '';
    select.replaceChildren(new Option(fleetSavedViews.length ? 'Choose a saved view…' : 'No saved views yet', ''));
    shortcuts.replaceChildren();
    shortcuts.hidden = !fleetSavedViews.length;
    $('fleet-view-count').textContent = `${fleetSavedViews.length}/12 saved`;
    for (const view of fleetSavedViews) {
      const query = normalizeSearchText(view.search.trim());
      const count = (groups[view.filter] || groups.all)
        .filter((task) => !view.agent || fleetAgentKey(task) === view.agent)
        .filter((task) => !query || fleetTaskSearchText(task).includes(query)).length;
      select.append(new Option(`${view.name} · ${count}`, view.name));
      const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'fleet-view-chip';
      chip.dataset.fleetViewName = view.name; chip.textContent = `${view.name} · ${count}`;
      chip.title = `Show ${count} tasks in saved Fleet view “${view.name}”.`;
      chip.setAttribute('aria-pressed', String(state.fleetActiveView === view.name));
      chip.onclick = () => applyFleetView(view.name);
      shortcuts.append(chip);
    }
    select.value = fleetSavedViews.some((view) => view.name === state.fleetActiveView) ? state.fleetActiveView : '';
    $('fleet-delete-view').disabled = !select.value;
    $('fleet-export-views').disabled = !fleetSavedViews.length;
    updateFleetSaveAction();
    if (focusedName) [...shortcuts.querySelectorAll('[data-fleet-view-name]')].find((item) => item.dataset.fleetViewName === focusedName)?.focus();
  }
  function applyFleetView(name) {
    const view = fleetSavedViews.find((item) => item.name === name);
    if (!view) return;
    state.fleetFilter = view.filter; state.fleetAgentFilter = view.agent; state.fleetSearch = view.search;
    if (FLEET_MORE_FILTERS.includes(view.filter)) state.fleetMoreFiltersOpen = true;
    state.fleetActiveView = view.name; state.fleetScrollTop = 0;
    $('fleet-search').value = view.search; $('fleet-view-name').value = view.name;
    saveFleetView(); renderFleet();
  }
  function renderFleet() {
    const attentionTab = activeMultiplexerTab === 'attention';
    const entries = Array.isArray(state.fleet) ? [...state.fleet].sort(compareFleetTasks) : [];
    $('fleet-title').textContent = attentionTab ? 'Attention' : 'Fleet · all open projects';
    $('fleet-context').textContent = attentionTab
      ? 'Every task across all open project boards that needs your answer, review, decision, or other action. Deferred tasks stay listed here.'
      : 'Cross-project view of task activity. Use the filters to find work across the open projects.';
    $('fleet-filters').hidden = attentionTab;
    $('fleet-view-tools').hidden = attentionTab;
    $('fleet-saved-view-shortcuts').hidden = attentionTab;
    const now = Date.now();
    const freshDeferred = Object.fromEntries(Object.entries(deferredAttention).filter(([, until]) => Number(until) > now));
    if (Object.keys(freshDeferred).length !== Object.keys(deferredAttention).length) { deferredAttention = freshDeferred; saveFleetView(); }
    if (fleetDeferredTimer) clearTimeout(fleetDeferredTimer);
    const nextDeferredExpiry = Math.min(...Object.values(deferredAttention).map(Number));
    if (Number.isFinite(nextDeferredExpiry)) fleetDeferredTimer = setTimeout(() => { fleetDeferredTimer = null; renderFleet(); }, Math.max(1, nextDeferredExpiry - now));
    const agentSelect = $('fleet-agent-filter');
    const agentChoices = new Map();
    for (const task of entries) {
      const key = fleetAgentKey(task);
      if (!agentChoices.has(key)) agentChoices.set(key, { name: task.agentName || (task.executor === 'cli' ? 'External CLI' : task.agentId || 'Workspace default'), workspace: task.workspace, tasks: [] });
      agentChoices.get(key).tasks.push(task);
    }
    const options = [...agentChoices].sort((a, b) => a[1].workspace.localeCompare(b[1].workspace) || a[1].name.localeCompare(b[1].name)).map(([key, item]) => {
      const running = item.tasks.filter((task) => task.status === 'running').length;
      const attention = item.tasks.filter((task) => needsHumanAttention(task) && !isFleetAttentionDeferred(task)).length;
      return new Option(`${item.name} · ${item.workspace} — ${item.tasks.length} shown, ${running} running, ${attention} need you`, key);
    });
    agentSelect.replaceChildren(new Option('All agents', ''), ...options);
    $('fleet-return').hidden = !state.fleetReturnTask;
    if (state.fleetAgentFilter && !agentChoices.has(state.fleetAgentFilter)) { state.fleetAgentFilter = ''; state.fleetActiveView = ''; }
    agentSelect.value = state.fleetAgentFilter;
    const groups = {
      all: entries,
      attention: entries.filter((task) => needsHumanAttention(task) && !isFleetAttentionDeferred(task)),
      deferred: entries.filter((task) => needsHumanAttention(task) && isFleetAttentionDeferred(task)),
      review: entries.filter((item) => item.status === 'review'),
      running: entries.filter((item) => item.status === 'running'),
      ready: entries.filter((item) => ['draft', 'queued', 'scheduled'].includes(item.status)),
      draft: entries.filter((item) => item.status === 'draft'),
      queued: entries.filter((item) => ['queued', 'scheduled'].includes(item.status)),
      overdue: entries.filter((item) => !['completed', 'cancelled'].includes(item.status) && !!item.dueDate && item.dueDate < localDateKey()),
      dueSoon: entries.filter((item) => !['completed', 'cancelled'].includes(item.status) && !!item.dueDate && item.dueDate >= localDateKey() && item.dueDate <= localDateKeyOffset(7)),
    };
    syncSavedFleetViews(groups);
    const moreFilters = $('fleet-more-filters');
    const activeMoreFilter = FLEET_MORE_FILTERS.includes(state.fleetFilter) ? state.fleetFilter : '';
    const filterNames = { draft: 'Drafts', queued: 'Queued', overdue: 'Overdue', dueSoon: 'Due soon', deferred: 'Deferred' };
    moreFilters.open = state.fleetMoreFiltersOpen;
    const moreSummary = moreFilters.querySelector('summary');
    moreSummary.textContent = activeMoreFilter ? `More filters · ${filterNames[activeMoreFilter]} · ${groups[activeMoreFilter]?.length || 0}` : 'More filters';
    moreSummary.title = activeMoreFilter ? `${filterNames[activeMoreFilter]} filter is active. Open to switch filters.` : 'Draft, queue, due-date and deferred-work filters.';
    moreSummary.setAttribute('aria-label', moreSummary.title);
    document.querySelectorAll('[data-fleet-filter]').forEach((button) => {
      const key = button.dataset.fleetFilter;
      const label = { all: 'All', attention: 'Needs you', review: 'Review', running: 'Running', ready: 'Ready', ...filterNames }[key];
      button.textContent = `${label} · ${groups[key]?.length || 0}`;
      button.title = 'Count in the current Fleet result before search and agent filters.';
      button.setAttribute('aria-description', button.title);
      button.setAttribute('aria-pressed', String(state.fleetFilter === key));
    });
    const host = $('fleet-tasks'); host.replaceChildren();
    const searchQuery = attentionTab ? '' : normalizeSearchText(state.fleetSearch.trim());
    $('fleet-clear-filters').hidden = attentionTab || !(state.fleetSearch || state.fleetAgentFilter || state.fleetFilter !== 'all');
    const baseTasks = attentionTab ? entries.filter(needsHumanAttention) : (groups[state.fleetFilter] || groups.all);
    const filtered = baseTasks
      .filter((task) => attentionTab || !state.fleetAgentFilter || fleetAgentKey(task) === state.fleetAgentFilter)
      .filter((task) => !searchQuery || fleetTaskSearchText(task).includes(searchQuery));
    const visibleCount = filtered.length;
    const projectCount = new Set(entries.map((item) => item.workspaceRoot)).size;
    const currentFilterTasks = groups[state.fleetFilter] || groups.all;
    const activeFilterName = { all: 'All', attention: 'Needs you', review: 'Review', running: 'Running', ready: 'Ready', draft: 'Drafts', queued: 'Queued', overdue: 'Overdue', dueSoon: 'Due soon', deferred: 'Deferred' }[state.fleetFilter] || 'All';
    const narrowing = !attentionTab && (state.fleetSearch.trim() || state.fleetAgentFilter);
    $('fleet-summary').textContent = attentionTab
      ? `${filtered.length} tasks need your input${state.fleetUnavailable?.length ? ` · ${state.fleetUnavailable.length} project boards could not be read` : ''}.`
      : `${narrowing ? `${visibleCount} of ${currentFilterTasks.length} ${activeFilterName.toLocaleLowerCase()} tasks shown` : `${currentFilterTasks.length} ${activeFilterName.toLocaleLowerCase()} tasks shown`} · ${entries.length} tasks across ${projectCount} open projects · ${entries.filter(needsHumanAttention).length} need action · ${groups.review.length} ready for review · ${groups.running.length} running · ${groups.deferred.length} deferred for later${state.fleetOmitted ? ` · ${state.fleetOmitted} non-attention tasks omitted by the 500-task Fleet limit` : ''}${state.fleetWorkspacesOmitted ? ` · ${state.fleetWorkspacesOmitted} projects beyond the 50-project scan limit` : ''}${state.fleetUnavailable?.length ? ` · ${state.fleetUnavailable.length} project boards could not be read` : ''}${state.fleetCoverageStale ? ' · scan counts may be stale after live updates; refresh to recalculate' : ''}.`;
    const scopeDetails = $('fleet-scope-details'), scopeList = $('fleet-scope-list');
    if (scopeDetails && scopeList) {
      const scopeItems = [];
      if (state.fleetOmitted) scopeItems.push(`All tasks needing attention are included. Fleet omits ${state.fleetOmitted} lower-ranked, non-attention task${state.fleetOmitted === 1 ? '' : 's'} to keep the overview bounded.`);
      if (state.fleetCoverageStale) scopeItems.push('Live task updates have arrived since the last full Fleet scan. Omitted-task and project counts may be stale; refresh Fleet to recalculate its coverage.');
      const omittedWorkspaces = (state.workspaces || []).slice(50);
      if (state.fleetWorkspacesOmitted) scopeItems.push(`Only the first 50 open project boards are scanned. Beyond the limit: ${omittedWorkspaces.slice(0, 10).map((item) => item.name || item.root?.split(/[\\/]/).filter(Boolean).at(-1) || 'Unnamed project').join(', ') || 'project names unavailable'}${omittedWorkspaces.length > 10 ? `, and ${omittedWorkspaces.length - 10} more` : ''}.`);
      if (state.fleetUnavailable?.length) scopeItems.push(`These project boards could not be read: ${state.fleetUnavailable.slice(0, 10).join(', ')}${state.fleetUnavailable.length > 10 ? `, and ${state.fleetUnavailable.length - 10} more` : ''}. Refresh after checking their access and saved board files.`);
      scopeDetails.hidden = !scopeItems.length; scopeList.replaceChildren(...scopeItems.map((text) => { const item = document.createElement('li'); item.textContent = text; return item; }));
    }
    if (!filtered.length) {
      const empty = document.createElement('p'); empty.className = 'empty';
      const returnCard = state.fleetReturnTask && entries.find((task) => task.id === state.fleetReturnTask.id && task.workspaceRoot === state.fleetReturnTask.workspaceRoot);
      const coverageIncomplete = !!(state.fleetCoverageStale || state.fleetOmitted || state.fleetWorkspacesOmitted || state.fleetUnavailable?.length);
      if (attentionTab) { empty.textContent = state.fleetUnavailable?.length ? 'No attention items are loaded yet. Some project boards could not be read; check the board status below.' : coverageIncomplete ? 'No attention items are visible in the current Fleet results. Scan coverage may be incomplete; check “Why is some work missing?” or refresh.' : 'You’re all caught up. No task needs your input.'; empty.setAttribute('role', 'status'); host.append(empty); if (returnCard) renderFleetReturnCard(returnCard, host); return; }
      const filterActivity = { attention: 'need your attention', review: 'are ready for review', running: 'are running', ready: 'are ready to run', draft: 'are drafts', queued: 'are queued or scheduled', overdue: 'are overdue', dueSoon: 'are due soon', deferred: 'are deferred for later' }[state.fleetFilter];
      const filterEmpty = { attention: 'You’re all caught up.', review: 'No tasks are waiting for review.', running: 'No tasks are running.', ready: 'No tasks are ready to run.', draft: 'No task drafts are saved.', queued: 'No tasks are queued or scheduled.', overdue: 'No tasks are overdue.', dueSoon: 'No tasks are due in the next 7 days.', deferred: 'No tasks are deferred right now.' }[state.fleetFilter];
      if (searchQuery) empty.textContent = `No task in the current Fleet result matches “${state.fleetSearch.trim()}”. Clear the search or use Clear Fleet filters.${coverageIncomplete ? ' Some tasks or project boards may be outside the current result; see “Why is some work missing?” for details.' : ''}`;
      else if (entries.length && filterActivity && !state.fleetAgentFilter && !groups[state.fleetFilter].length) empty.textContent = filterEmpty;
      else if (entries.length && filterActivity && state.fleetAgentFilter && groups[state.fleetFilter].length) empty.textContent = `No tasks for this agent ${filterActivity}. Clear the agent filter or choose All.`;
      else empty.textContent = entries.length ? 'No tasks match this Fleet filter. Clear the agent filter or choose All to see every open task.' : state.fleetUnavailable?.length ? 'No task boards could be read yet. Refresh after checking the unavailable project boards.' : 'No tasks are saved in the open projects yet. Open a project and use Quick task or Plan a team to create draft work.';
      if (coverageIncomplete && !searchQuery) empty.textContent += ' Scan coverage may be incomplete; see “Why is some work missing?” or refresh Fleet.';
      if (returnCard) empty.textContent += ' The opened task is pinned below so you can return to it.';
      empty.setAttribute('role', 'status');
      host.append(empty);
      if (returnCard) renderFleetReturnCard(returnCard, host);
      if (state.fleetFilter === 'attention' && !state.fleetAgentFilter && !searchQuery && entries.length) {
        const allTasks = document.createElement('button'); allTasks.type = 'button'; allTasks.className = 'fleet-show-all';
        allTasks.textContent = `Show all ${entries.length} tasks`;
        allTasks.setAttribute('aria-label', `Show all ${entries.length} tasks across open projects`);
        allTasks.onclick = () => {
          state.fleetFilter = 'all'; state.fleetAgentFilter = ''; state.fleetSearch = ''; state.fleetActiveView = ''; state.fleetScrollTop = 0;
          $('fleet-search').value = ''; $('fleet-agent-filter').value = '';
          saveFleetView(); renderFleet(); document.querySelector('[data-fleet-filter="all"]')?.focus();
        };
        host.append(allTasks);
      }
      return;
    }
    const visibleTasks = filtered;
    const returnTarget = state.fleetReturnTask && entries.find((task) => task.id === state.fleetReturnTask.id && task.workspaceRoot === state.fleetReturnTask.workspaceRoot);
    const returnMatches = returnTarget && filtered.includes(returnTarget);
    const returnWithinCap = returnMatches && (attentionTab || filtered.indexOf(returnTarget) < 100);
    const displayedTasks = attentionTab ? visibleTasks : visibleTasks.slice(0, 100);
    for (const task of displayedTasks) renderFleetTaskCard(task, host, task === returnTarget);
    if (returnTarget && !returnWithinCap) renderFleetReturnCard(returnTarget, host);
    if (!attentionTab && filtered.length > 100) { const note = document.createElement('p'); note.className = 'hint'; note.textContent = `Showing 100 of ${filtered.length} matching tasks${returnTarget && !returnWithinCap ? ' · plus the opened task for navigation' : ''}.`; host.append(note); }
    host.scrollTop = state.fleetScrollTop;
  }
  function renderFleetReturnCard(task, host) {
    const note = document.createElement('p'); note.className = 'fleet-return-note'; note.textContent = 'Opened from Fleet · pinned for return; this navigation card may sit outside the current results.'; host.append(note);
    renderFleetTaskCard(task, host, true);
  }
  function renderFleetTaskCard(task, host, isReturnTarget = false) {
      const card = document.createElement('article'); card.className = 'fleet-card'; card.setAttribute('role', 'listitem');
      card.dataset.status = task.status;
      card.dataset.fleetTaskId = task.id;
      card.dataset.workspaceRoot = task.workspaceRoot;
      card.tabIndex = -1;
      const returnTarget = isReturnTarget || state.fleetReturnTask?.id === task.id && state.fleetReturnTask?.workspaceRoot === task.workspaceRoot;
      if (returnTarget) card.classList.add('fleet-return-target');
      card.setAttribute('aria-label', `${task.title} · ${taskStatusLabel(task)}${returnTarget ? ' · opened from Fleet return target' : ''}`);
      card.dataset.attention = String(needsHumanAttention(task));
      const info = document.createElement('div'); info.className = 'fleet-info';
      const title = document.createElement('strong'); title.textContent = task.title;
      const priority = document.createElement('span'); priority.className = 'priority-badge'; priority.dataset.priority = task.priority || 'normal'; priority.textContent = ({ urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' })[task.priority] || 'Normal';
      title.append(document.createTextNode(' '), priority);
      if (returnTarget) { const badge = document.createElement('span'); badge.className = 'fleet-return-badge'; badge.textContent = 'Opened from Fleet'; title.append(document.createTextNode(' '), badge); }
      info.append(title);
      const attentionReason = humanAttentionReason(task);
      if (attentionReason) {
        const reason = document.createElement('span'); reason.className = 'fleet-attention-label'; reason.textContent = attentionReason; info.append(reason);
        const next = document.createElement('small'); next.className = 'fleet-next-action'; next.textContent = 'Next: ' + fleetNextAction(attentionReason, task); info.append(next);
        const additionalReasons = humanAttentionReasons(task).slice(1);
        if (additionalReasons.length) {
          const additional = document.createElement('small'); additional.className = 'fleet-additional-attention';
          additional.textContent = `Also needs attention: ${additionalReasons.join(' · ')}`; info.append(additional);
        }
        if (isFleetAttentionDeferred(task)) { const deferred = document.createElement('small'); deferred.className = 'fleet-deferred-label'; deferred.textContent = `Deferred until ${new Date(Number(deferredAttention[fleetAttentionKey(task)])).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; info.append(deferred); }
      }
      if (task.pendingStatusRequests > 0) { const requests = document.createElement('span'); requests.className = 'kanban-handoff-badge'; requests.textContent = `${task.pendingStatusRequests} status request${task.pendingStatusRequests === 1 ? '' : 's'}`; title.append(document.createTextNode(' '), requests); }
      if (task.pendingHandoffs > 0) { const handoffs = document.createElement('span'); handoffs.className = 'kanban-handoff-badge'; handoffs.textContent = `${task.pendingHandoffs} handoff${task.pendingHandoffs === 1 ? '' : 's'}`; title.append(document.createTextNode(' '), handoffs); }
      const identity = document.createElement('div'); identity.className = 'fleet-identity';
      const agentName = taskAgentName(task);
      identity.append(partyAvatar(agentName, taskAgentKey(task)));
      const ownerName = document.createElement('small'); ownerName.textContent = agentName; identity.append(ownerName);
      const delegatedParties = delegatedPartyStack(task);
      if (delegatedParties) identity.append(delegatedParties);
      const meta = document.createElement('small'); meta.textContent = `${task.workspace} · ${taskStatusLabel(task)}${task.hasSession ? ' · saved session' : ''}`;
      info.append(identity, meta);
      if (task.worktreeIntegration) {
        const integration = document.createElement('small'); integration.className = 'fleet-integration';
        const worktree = task.worktreeIntegration;
        integration.dataset.status = worktree.status;
        integration.textContent = worktree.status === 'merged'
          ? `Worktree merged${worktree.mergeCommit ? ` · ${worktree.mergeCommit.slice(0, 8)}` : ' · commit unavailable'}`
          : worktree.status === 'closed' ? 'Not integrated · worktree closed, branch kept' : 'Not integrated · worktree ready';
        info.append(integration);
      }
      if (task.createdByTaskId || task.createdByAgentKey) { const proposal = document.createElement('small'); proposal.className = 'fleet-proposal-attribution'; proposal.textContent = `Follow-up suggested by ${task.createdByAgentName || 'Agent'}${task.status === 'draft' ? ' · review before queueing' : ''}`; info.append(proposal); }
      if (task.dueDate) { const due = document.createElement('small'); due.className = 'fleet-due'; const dueState = dueDateState(task.dueDate, task.status); due.dataset.state = dueState; due.textContent = taskDueDateLabel(task); info.append(due); }
      if (task.usage) {
        const usage = document.createElement('small'); usage.className = 'fleet-usage';
        const reported = task.usage.tokenReports > 0 && Number.isSafeInteger(task.usage.tokens) ? `${task.usage.tokens.toLocaleString()} reported tokens` : 'token usage unreported';
        const elapsed = Number.isFinite(task.usage.elapsedMs) ? `${(task.usage.elapsedMs / 1000).toFixed(1)} s` : 'time unavailable';
        usage.textContent = `${task.usage.calls} model calls · ${reported} · ${elapsed}`;
        info.append(usage);
      }
      if (task.lastMessage) { const note = document.createElement('small'); note.className = 'fleet-note'; note.textContent = task.lastMessage; info.append(note); }
      if (task.pendingQuestion) { const question = document.createElement('p'); question.className = 'task-question'; question.textContent = 'Agent asks: ' + task.pendingQuestion; info.append(question); }
      const inboxItems = [
        ...(task.pendingStatusRequestDetails || []).map((item) => ({ ...item, kind: 'status_request' })),
        ...(task.pendingHandoffDetails || []).map((item) => ({ ...item, kind: 'handoff' })),
      ].sort((a, b) => {
        const rank = (item) => item.status === 'uncertain' ? (item.kind === 'handoff' ? 0 : 1) : (item.kind === 'status_request' ? 2 : 3);
        return rank(a) - rank(b);
      });
      const renderFleetInboxItem = (request, target) => {
        const inbox = document.createElement('section'); inbox.className = 'fleet-inbox-message';
        const from = document.createElement('div'); from.className = 'fleet-inbox-from';
        const senderName = displayAgentIdentity(request.senderAgentName || request.senderTitle || 'Agent task', request.senderAgentKey || request.senderAgentId);
        from.append(partyAvatar(senderName, request.senderAgentKey || request.senderAgentId || senderName, request.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
        const senderTaskTitle = request.senderTitle ? ` · ${request.senderTitle}` : '';
        const senderProject = request.senderWorkspaceName && request.senderWorkspaceName !== task.workspace ? ` · ${request.senderWorkspaceName}` : '';
        const attribution = document.createElement('strong'); attribution.textContent = `${request.kind === 'status_request' ? 'Status request' : 'Handoff'} · ${senderName}${senderTaskTitle}${senderProject}${request.status === 'uncertain' ? ' · delivery uncertain' : ''}`; from.append(attribution);
        const messageText = document.createElement('p'); messageText.textContent = request.text; inbox.append(from, messageText);
        if (request.status === 'uncertain') { const uncertainty = document.createElement('small'); uncertainty.className = 'fleet-note'; uncertainty.textContent = 'The prior host stopped while delivering this accepted message. The agent may already have received it. Confirm to include it again on the next explicit run; that run still needs approval.'; inbox.append(uncertainty); }
        const inboxActions = document.createElement('div'); inboxActions.className = 'actions';
        const accept = document.createElement('button'); accept.type = 'button'; accept.textContent = request.status === 'uncertain' ? 'Confirm retry for next run' : 'Accept for next run';
        const recipientCanRun = ['queued', 'paused', 'failed', 'interrupted'].includes(task.status);
        accept.disabled = taskWorkBusy() || !recipientCanRun;
        accept.setAttribute('aria-label', `${request.status === 'uncertain' ? 'Confirm retry of' : 'Accept'} ${request.kind === 'status_request' ? 'status request' : 'handoff'} for ${task.title} for its next explicit run`);
        if (taskWorkBusy()) accept.title = activeWorkWaitLabel(); else if (!recipientCanRun) accept.title = `The task is ${taskStatusLabel(task)}; inbox messages can be accepted only for queued, paused, failed, or interrupted tasks.`;
        if (accept.title) accept.setAttribute('aria-description', accept.title);
        const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = 'Dismiss'; dismiss.disabled = taskWorkBusy();
        dismiss.setAttribute('aria-label', `Dismiss ${request.kind === 'status_request' ? 'status request' : 'handoff'} for ${task.title}`);
        if (taskWorkBusy()) { dismiss.title = activeWorkWaitLabel(); dismiss.setAttribute('aria-description', dismiss.title); }
        const submitInboxDecision = (decision) => {
          const feedback = $('fleet-action-status');
          feedback.dataset.state = 'pending';
          feedback.textContent = decision === 'accepted' && request.status === 'uncertain' ? 'Waiting for retry confirmation…' : 'Saving inbox decision…';
          inboxActions.querySelectorAll('button').forEach((button) => { button.disabled = true; });
          post('updateFleetInboxMessage', { id: task.id, messageId: request.id, workspaceRoot: task.workspaceRoot, status: decision });
        };
        dismiss.onclick = () => submitInboxDecision('dismissed');
        accept.onclick = () => submitInboxDecision('accepted');
        inboxActions.append(accept, dismiss); inbox.append(inboxActions); target.append(inbox);
      };
      if (inboxItems.length) renderFleetInboxItem(inboxItems[0], info);
      if (inboxItems.length > 1) {
        const moreInbox = document.createElement('details'); moreInbox.className = 'fleet-more-inbox';
        const summary = document.createElement('summary'); summary.textContent = `More messages · ${inboxItems.length - 1}`; moreInbox.append(summary);
        for (const request of inboxItems.slice(1)) renderFleetInboxItem(request, moreInbox);
        info.append(moreInbox);
      }
      const omittedStatusRequests = Math.max(0, task.pendingStatusRequests - (task.pendingStatusRequestDetails || []).length);
      const omittedHandoffs = Math.max(0, task.pendingHandoffs - (task.pendingHandoffDetails || []).length);
      if (omittedStatusRequests || omittedHandoffs) { const omitted = document.createElement('small'); omitted.className = 'fleet-note'; omitted.textContent = `${omittedStatusRequests + omittedHandoffs} additional inbox message${omittedStatusRequests + omittedHandoffs === 1 ? '' : 's'} not shown in Fleet; open the task for the full inbox.`; info.append(omitted); }
      const recentMessages = task.recentMessageHistory || [];
      if (recentMessages.length) {
        const history = document.createElement('details'); history.className = 'fleet-more-inbox';
        const totalMessages = Number.isSafeInteger(task.messageHistoryTotal) ? task.messageHistoryTotal : recentMessages.length;
        const summary = document.createElement('summary'); summary.textContent = `Recent message history · ${recentMessages.length} of ${totalMessages}`; history.append(summary);
        for (const message of recentMessages) {
          const item = document.createElement('section'); item.className = 'fleet-inbox-message';
          const head = document.createElement('div'); head.className = 'fleet-inbox-from';
          const name = displayAgentIdentity(message.senderAgentName || message.senderTitle || 'Agent task', message.senderAgentKey || message.senderAgentId);
          head.append(partyAvatar(name, message.senderAgentKey || name, message.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
          const label = document.createElement('strong');
          const status = ({ pending: 'Awaiting your decision', accepted: 'Accepted for next run', delivered: 'Delivered', dismissed: 'Dismissed', uncertain: 'Delivery uncertain' })[message.status] || message.status;
          const senderProject = message.senderWorkspaceName && message.senderWorkspaceName !== task.workspace ? ` · ${message.senderWorkspaceName}` : '';
          const messageKind = message.kind === 'comment' ? 'Comment' : message.kind === 'status_request' ? 'Status request' : 'Handoff';
          label.textContent = `${messageKind} · ${status} · ${name} · ${message.senderTitle || 'Agent task'}${senderProject}`; head.append(label);
          const body = document.createElement('p'); body.textContent = message.text || '';
          item.append(head, body); history.append(item);
        }
        const omitted = Number.isSafeInteger(task.messageHistoryOmitted) ? task.messageHistoryOmitted : Math.max(0, totalMessages - recentMessages.length);
        if (omitted) { const note = document.createElement('small'); note.className = 'fleet-note'; note.textContent = `${omitted} older message${omitted === 1 ? '' : 's'} omitted here; open the task to inspect its complete inbox.`; history.append(note); }
        info.append(history);
      }
      const recentComments = task.recentComments || [];
      if (recentComments.length) {
        const discussion = document.createElement('details'); discussion.className = 'fleet-more-inbox';
        const total = Number.isSafeInteger(task.commentHistoryTotal) ? task.commentHistoryTotal : recentComments.length;
        const summary = document.createElement('summary'); summary.textContent = `Discussion · ${recentComments.length} of ${total} comments`; discussion.append(summary);
        for (const comment of recentComments) {
          const item = document.createElement('section'); item.className = 'fleet-inbox-message';
          const head = document.createElement('div'); head.className = 'fleet-inbox-from';
          const name = displayAgentIdentity(comment.senderAgentName || comment.senderTitle || 'Agent task', comment.senderAgentKey || comment.senderAgentId);
          head.append(partyAvatar(name, comment.senderAgentKey || name, comment.senderAgentId === 'human-reviewer' ? 'human' : 'agent'));
          const label = document.createElement('strong');
          label.textContent = `Comment · ${name} · ${comment.senderTitle || 'Agent task'}`; head.append(label);
          const body = document.createElement('p'); body.textContent = comment.text || ''; item.append(head, body); discussion.append(item);
        }
        if (task.commentHistoryOmitted) { const omitted = document.createElement('small'); omitted.className = 'fleet-note'; omitted.textContent = `${task.commentHistoryOmitted} earlier comments are not shown here.`; discussion.append(omitted); }
        info.append(discussion);
      }
      const openDiscussion = document.createElement('button'); openDiscussion.type = 'button'; openDiscussion.className = 'fleet-discussion-action';
      openDiscussion.textContent = recentComments.length ? 'Open discussion' : 'Start discussion';
      openDiscussion.setAttribute('aria-label', `${openDiscussion.textContent} for ${task.title} in ${task.workspace}`);
      openDiscussion.disabled = taskNavigationBusy(task);
      if (openDiscussion.disabled) { openDiscussion.title = activeWorkWaitLabel(); openDiscussion.setAttribute('aria-description', openDiscussion.title); }
      openDiscussion.onclick = () => {
        state.fleetReturnTask = { id: task.id, workspaceRoot: task.workspaceRoot };
        saveFleetView(); $('fleet-return').hidden = false;
        post('openFleetTask', { ...state.fleetReturnTask, focusDiscussion: true });
      };
      const open = document.createElement('button'); open.type = 'button';
      open.textContent = fleetPrimaryAction(task);
      const opensQuestionAnswer = task.status === 'paused' && !!task.pendingQuestion;
      open.setAttribute('aria-label', `${open.textContent} for ${task.title} in ${task.workspace}`); open.disabled = taskNavigationBusy(task) || (opensQuestionAnswer && taskWorkBusy()); if (open.disabled) { open.title = activeWorkWaitLabel(); open.setAttribute('aria-description', open.title); }
      open.onclick = () => {
        state.fleetReturnTask = { id: task.id, workspaceRoot: task.workspaceRoot };
        saveFleetView(); $('fleet-return').hidden = false;
        if (task.status === 'paused' && task.pendingQuestion) { post('answerFleetTask', { id: task.id, workspaceRoot: task.workspaceRoot }); return; }
        const focusTaskCard = ['Inspect failed run', 'Inspect interrupted run', 'Review cancelled task'].includes(attentionReason);
        const focusInboxCard = ['Confirm uncertain delivery', 'Review status request'].includes(attentionReason) || attentionReason.startsWith('Review handoff');
        post('openFleetTask', {
          ...state.fleetReturnTask,
          focusTaskCard: focusTaskCard || focusInboxCard,
          focusTaskDetails: focusTaskCard,
          focusDueDate: attentionReason === 'Overdue',
          focusReviewResult: attentionReason === 'Review result',
        });
      };
      card.append(info);
      const cardActions = document.createElement('div'); cardActions.className = 'actions'; cardActions.append(open, openDiscussion);
      if (task.status === 'running' && task.executor === 'builtin' && task.runOwnerActorId === state.runOwnerId) {
        const pause = document.createElement('button'); pause.type = 'button'; pause.textContent = 'Pause task';
        pause.setAttribute('aria-label', `Pause task · ${task.title}`);
        pause.title = 'Finish the current agent action, then pause this task. Resume it later from the saved session.';
        pause.onclick = () => post('pauseTask', { id: task.id });
        cardActions.append(pause);
      }
      if (attentionReason) {
        const defer = document.createElement('button'); defer.type = 'button'; defer.className = 'fleet-defer-action';
        defer.textContent = isFleetAttentionDeferred(task) ? 'Restore to Needs you' : 'Defer for 1 hour';
        defer.setAttribute('aria-label', `${isFleetAttentionDeferred(task) ? 'Restore' : 'Defer'} ${task.title} ${isFleetAttentionDeferred(task) ? 'to' : 'from'} the Needs you inbox`);
        defer.onclick = () => {
          const key = fleetAttentionKey(task);
          if (isFleetAttentionDeferred(task)) delete deferredAttention[key];
          else deferredAttention = Object.fromEntries(Object.entries({ ...deferredAttention, [key]: Date.now() + 60 * 60 * 1000 }).slice(-500));
          saveFleetView(); renderFleet();
        };
        cardActions.append(defer);
      }
      card.append(cardActions);
      if (state.queueActive) { const waiting = document.createElement('small'); waiting.className = 'fleet-queue-wait'; waiting.textContent = fleetQueueWaitLabel(); card.append(waiting); } host.append(card);
  }
  $('fleet-tasks').addEventListener('scroll', () => {
    state.fleetScrollTop = Math.max(0, Math.min(1000000, $('fleet-tasks').scrollTop || 0));
    if (fleetScrollSaveTimer) clearTimeout(fleetScrollSaveTimer);
    fleetScrollSaveTimer = setTimeout(() => { fleetScrollSaveTimer = null; saveFleetView(); }, 120);
  }, { passive: true });
  function renderDiffReview(entries) {
    const host = $('diff-files'); host.replaceChildren(); $('diff-review').hidden = false;
    diffReviewPending = false;
    let count = 0;
    for (const entry of entries || []) for (const file of entry.files || []) for (const hunk of file.hunks || []) {
      count++;
      const card = document.createElement('article'); card.className = 'diff-hunk';
      const label = document.createElement('label'); label.className = 'diff-hunk-select';
      const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.hunkId = hunk.id;
      const title = document.createElement('span'); title.textContent = `${entry.taskTitle} · ${file.path} · ${hunk.header}`;
      label.append(input, title); card.append(label);
      const pre = document.createElement('pre'); pre.textContent = hunk.lines.join('\n'); card.append(pre); host.append(card);
    }
    $('diff-review-status').textContent = count
      ? `${count} change${count === 1 ? '' : 's'} ready to review. Select the changes you want to apply.`
      : 'No task worktree changes are ready to review.';
    syncDiffSelectionControls();
  }
  function syncDiffSelectionControls() {
    const hunks = [...$('diff-files').querySelectorAll('input[type=checkbox]')];
    const selected = hunks.filter((input) => input.checked).length;
    const workActive = !!(state.queueActive || state.activeTaskId || state.launchingTaskId);
    $('select-all-hunks').disabled = !hunks.length || selected === hunks.length;
    $('clear-hunks').disabled = selected === 0;
    $('adopt-hunks').disabled = selected === 0 || workActive;
    const reason = workActive ? 'Wait for task runs and the queue to stop before applying changes.' : selected ? 'Apply the selected task changes to the base workspace.' : 'Select at least one change to apply.';
    $('adopt-hunks').title = reason;
    $('adopt-hunks').setAttribute('aria-description', reason);
  }
  let diffReviewPending = false;
  let taskFileSearchRequestId = '';
  function taskFilePager(id, host, count, page, onPage) {
    let nav = $(id);
    if (!nav) { nav = document.createElement('nav'); nav.id = id; nav.className = 'task-file-pagination'; nav.setAttribute('aria-label', id.includes('search') ? 'Task search result pages' : 'Task file pages'); host.after(nav); }
    nav.replaceChildren();
    const pages = Math.ceil(count / TASK_FILE_PAGE_SIZE);
    nav.hidden = pages <= 1;
    if (pages <= 1) return;
    const make = (label, disabled, nextPage) => {
      const control = document.createElement('button'); control.type = 'button'; control.textContent = label; control.disabled = disabled;
      control.onclick = () => onPage(nextPage); return control;
    };
    const label = document.createElement('span'); label.textContent = `Page ${page + 1} of ${pages} · ${count} items`; label.setAttribute('aria-live', 'polite');
    nav.append(make('Previous', page <= 0, page - 1), label, make('Next', page >= pages - 1, page + 1));
  }
  function renderTaskFileListPage() {
    const host = $('task-file-list'), files = state.taskFiles || [];
    const pages = Math.max(1, Math.ceil(files.length / TASK_FILE_PAGE_SIZE)); state.taskFilesPage = Math.max(0, Math.min(state.taskFilesPage, pages - 1));
    const page = state.taskFilesPage, start = page * TASK_FILE_PAGE_SIZE; host.replaceChildren();
    for (const file of files.slice(start, start + TASK_FILE_PAGE_SIZE)) {
      const row = document.createElement('div'); row.className = 'task-file-row'; row.setAttribute('role', 'listitem');
      const open = document.createElement('button'); open.type = 'button'; open.textContent = file.path; open.title = 'Open read-only task file in VS Code'; open.onclick = () => post('openTaskFile', { id: state.taskFilesTaskId, path: file.path });
      const size = document.createElement('small'); size.textContent = Number(file.size || 0).toLocaleString() + ' bytes'; row.append(open, size); host.append(row);
    }
    if (!files.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'No tracked or non-ignored regular files were found in this task file scope.'; host.append(empty); }
    if (state.taskFilesTruncated) { const note = document.createElement('p'); note.className = 'hint'; note.textContent = 'File listing is truncated by the task file or scan limit.'; host.append(note); }
    taskFilePager('task-file-list-pagination', host, files.length, page, next => { state.taskFilesPage = next; renderTaskFileListPage(); });
  }
  function renderTaskFiles(data) {
    state.taskFilesTaskId = String(data.id || ''); state.taskFiles = Array.isArray(data.files) ? data.files : []; state.taskFilesPage = 0; state.taskFilesTruncated = data.truncated === true;
    taskFileSearchRequestId = '';
    const scope = data.scope === 'workspace' ? 'workspace' : 'prepared worktree'; $('task-files-title').textContent = 'Task files · ' + String(data.title || data.id || 'task') + ' · ' + scope; $('task-files').hidden = false;
    state.taskSearchResult = null; state.taskSearchPage = 0;
    $('task-file-search-results').replaceChildren(); $('task-file-search-status').textContent = ''; $('task-file-search-query').value = '';
    const searchPager = $('task-file-search-pagination'); if (searchPager) { searchPager.replaceChildren(); searchPager.hidden = true; }
    renderTaskFileListPage();
    if (taskFilesReturnFocus && document.activeElement === taskFilesReturnFocus) $('task-file-search-query').focus({ preventScroll: true });
  }
  function renderTaskSearchPage() {
    const data = state.taskSearchResult, host = $('task-file-search-results');
    if (!data || String(data.id || '') !== state.taskFilesTaskId) return;
    const matches = Array.isArray(data.matches) ? data.matches : [], pages = Math.max(1, Math.ceil(matches.length / TASK_FILE_PAGE_SIZE));
    state.taskSearchPage = Math.max(0, Math.min(state.taskSearchPage, pages - 1));
    const page = state.taskSearchPage, start = page * TASK_FILE_PAGE_SIZE; host.replaceChildren();
    const parts = [`${matches.length} matches`, `${Number(data.filesScanned || 0)} files scanned`, `${Number(data.bytesScanned || 0).toLocaleString()} bytes read`];
    if (Number(data.skippedFiles || 0)) parts.push(`${Number(data.skippedFiles)} files skipped`);
    if (pages > 1) parts.push(`page ${page + 1} of ${pages}`);
    const status = parts.join(' · ');
    $('task-file-search-status').textContent = status + (data.resultLimitReached ? ' · showing the first 1,000 matches; narrow the query to find more' : data.truncated ? ' · results may be incomplete because of scan limits or skipped files' : '');
    for (const match of matches.slice(start, start + TASK_FILE_PAGE_SIZE)) {
      const row = document.createElement('div'); row.className = 'task-file-row'; row.setAttribute('role', 'listitem');
      const open = document.createElement('button'); open.type = 'button'; open.textContent = `${match.path}:${match.line}`; open.title = 'Open task file in VS Code'; open.onclick = () => post('openTaskFile', { id: data.id, path: match.path });
      const snippet = document.createElement('code'); snippet.textContent = match.snippet; row.append(open, snippet); host.append(row);
    }
    if (!matches.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'No literal text matches were found in the scanned files.'; host.append(empty); }
    taskFilePager('task-file-search-pagination', host, matches.length, page, next => { state.taskSearchPage = next; renderTaskSearchPage(); });
  }
  function renderTaskSearchResults(data) {
    if (String(data.id || '') !== state.taskFilesTaskId || !taskFileSearchRequestId || data.requestId !== taskFileSearchRequestId) return;
    taskFileSearchRequestId = '';
    state.taskSearchResult = data; state.taskSearchPage = 0; renderTaskSearchPage();
  }
  const outputBuffers = new Map(), outputPanelOpen = new Map(), pendingOutputIds = new Set();
  let outputFrame = 0;
  function boundedOutputTail(value, limit) {
    const text = String(value); let start = Math.max(0, text.length - limit);
    if (start > 0 && /[\uD800-\uDBFF]/.test(text[start - 1]) && /[\uDC00-\uDFFF]/.test(text[start])) start++;
    return text.slice(start);
  }
  function renderTaskOutput(card, taskId, openOnCreate = false) {
    let text = outputBuffers.get(taskId);
    if (!text) {
      text = state.tasks.find((task) => task.id === taskId)?.outputTail || '';
      if (text) outputBuffers.set(taskId, text);
    }
    if (!text) return null;
    let panel = card.querySelector('.task-live-output');
    if (!panel) {
      panel = document.createElement('details'); panel.className = 'task-live-output'; panel.dataset.taskOutput = taskId;
      const summary = document.createElement('summary'); summary.textContent = 'Recent CLI output · saved with task';
      const pre = document.createElement('pre'); pre.className = 'task-live-output-text';
      panel.append(summary, pre);
      panel.open = outputPanelOpen.has(taskId) ? outputPanelOpen.get(taskId) : openOnCreate;
      summary.addEventListener('click', () => setTimeout(() => outputPanelOpen.set(taskId, panel.open), 0));
      card.append(panel);
    }
    const summary = panel.querySelector('summary'), pre = panel.querySelector('pre');
    summary.textContent = `Recent CLI output · ${text.length.toLocaleString()} character tail · saved with task`;
    pre.textContent = text;
    return { panel, pre };
  }
  function flushTaskOutput() {
    outputFrame = 0;
    let updated = '';
    for (const taskId of pendingOutputIds) {
      const card = [...$('tasks').querySelectorAll('.task-card')].find((item) => item.dataset.taskId === taskId);
      if (!card) continue;
      const existingOutput = card.querySelector('.task-live-output');
      const existingPre = existingOutput?.querySelector('pre');
      const wasFollowingOutput = !existingPre || existingPre.scrollHeight - existingPre.scrollTop - existingPre.clientHeight < 32;
      const output = renderTaskOutput(card, taskId, true);
      if (output?.panel && !outputPanelOpen.has(taskId)) output.panel.open = true;
      if (output?.panel.open && wasFollowingOutput) output.pre.scrollTop = output.pre.scrollHeight;
      updated = taskId;
    }
    pendingOutputIds.clear();
    const tail = outputBuffers.get(updated);
    if (updated && tail) statusText(`[${updated}] CLI output received · ${tail.length.toLocaleString()} character tail`);
  }
  function scheduleTaskOutput(taskId) {
    pendingOutputIds.add(taskId);
    if (!outputFrame) outputFrame = requestAnimationFrame(flushTaskOutput);
  }
  let quickTitleManuallyEdited = false;
  let quickTaskReturnFocus = null, quickTaskReturnTab = 'board', quickTaskDraftDirty = false;
  let quickTaskDiscardRequestId = '';
  const settleQuickTaskDiscard = (confirmed) => {
    quickTaskDiscardRequestId = '';
    if (!confirmed) { $('wizard-close').disabled = false; $('wizard-save').disabled = false; return; }
    quickTaskDraftDirty = false;
    beginNewQuickTask();
  };
  const rememberQuickTaskReturn = () => {
    quickTaskReturnTab = activeMultiplexerTab === 'quick-task' ? 'board' : activeMultiplexerTab;
    const activeElement = document.activeElement;
    quickTaskReturnFocus = activeElement && activeElement !== document.body && activeElement !== tabButtons.get('quick-task')
      ? activeElement : tabButtons.get(quickTaskReturnTab) || $('guided-setup');
  };
  const showQuickTask = () => {
    $('setup-wizard').hidden = false;
    selectMultiplexerTab('quick-task', { focusContent: false });
    $('setup-wizard').scrollIntoView({ block: 'start', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
    $('quick-goal').focus({ preventScroll: true });
  };
  function showQuickFieldError(field, message) { const error = $(`${field.id}-error`); field.setAttribute('aria-invalid', 'true'); if (error) { field.setAttribute('aria-errormessage', error.id); error.textContent = message; error.hidden = false; } statusText(message, true); field.focus({ preventScroll: true }); }
  function clearQuickFieldError(field) { const error = $(`${field.id}-error`); if (!field.hasAttribute('aria-invalid') && (!error || error.hidden)) return; const previous = error?.textContent || ''; field.removeAttribute('aria-invalid'); field.removeAttribute('aria-errormessage'); if (error) { error.textContent = ''; error.hidden = true; } if (previous && $('status').textContent === previous) statusText('Ready to save.'); }
  function updateQuickTitleSuggestionControl() {
    const button = $('quick-title-suggest');
    button.disabled = !$('quick-goal').value.trim();
    button.title = button.disabled ? 'Describe the outcome before suggesting a task title.' : 'Replace the task title with a suggestion from the current outcome.';
  }
  function suggestQuickTaskTitle() {
    if (!quickTitleManuallyEdited) {
      const goal = $('quick-goal').value.trim().replace(/\s+/gu, ' ');
      let title = goal.split(/(?<=[.!?])\s+/u, 1)[0] || '';
      if (title.length > 72) title = `${title.slice(0, 69).replace(/\s+\S*$/u, '')}…`;
      $('quick-title').value = title;
      if (title) clearQuickFieldError($('quick-title'));
    }
    updateQuickTitleSuggestionControl();
  }
  const beginNewQuickTask = (discardConfirmed = false) => {
    if ((state.editorDraftDirty || state.graphConfigDraftDirty) && !discardConfirmed) return requestEditorDiscard(() => beginNewQuickTask(true), { clearGraph: true });
    if (!state.hasWorkspace) {
      selectMultiplexerTab('projects');
      statusText('Add a project folder before creating a task.');
      addWorkspaceProject.focus({ preventScroll: true });
      return false;
    }
    if (state.tasks.length >= 100) { statusText('The task board is full. Archive or delete a task before creating another.', true); return false; }
    rememberQuickTaskReturn();
    clearEditorDraft(); clearGraphDraft(); state.quickCreateBusy = false;
    quickTaskDraftDirty = false;
    quickTitleManuallyEdited = false;
    $('quick-title').value = ''; $('quick-goal').value = ''; $('quick-agent').value = ''; $('quick-template').value = ''; for (const id of ['quick-title', 'quick-goal']) clearQuickFieldError($(id)); updateQuickTitleSuggestionControl();
    $('quick-edits').checked = state.newTaskDefaults?.edits === true; $('quick-local-tools').checked = state.newTaskDefaults?.commands === true; $('quick-auto-approve').checked = state.newTaskDefaults?.autoApproveRun === true;
    updateAgentIdentity('quick-agent', 'quick-agent-identity');
    $('task-id').value = '';
    for (const id of ['quick-title', 'quick-goal', 'quick-agent']) $(id).disabled = false;
    $('wizard-close').disabled = false; $('wizard-save').disabled = false; $('wizard-save').textContent = 'Save task draft';
    showQuickTask();
    if (taskConfigDialog.open) {
      // The quick-task form is a separate flow. Close the old task editor so its
      // stale fields cannot be saved after beginNewQuickTask clears task-id.
      taskDialogReturnFocus = $('quick-goal');
      taskConfigDialog.close();
    }
    return true;
  };
  const createQuickTask = () => {
    if (!$('setup-wizard').hidden) {
      if (quickTaskDraftDirty) {
        if (quickTaskDiscardRequestId) return false;
        quickTaskDiscardRequestId = `quick-task-discard-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        $('wizard-close').disabled = true; $('wizard-save').disabled = true;
        post('confirmDiscardQuickTask', { requestId: quickTaskDiscardRequestId });
        return false;
      }
      $('setup-wizard').scrollIntoView({ block: 'start', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); $('quick-goal').focus({ preventScroll: true }); return true;
    }
    if (quickTaskDraftDirty) { rememberQuickTaskReturn(); showQuickTask(); return true; }
    return beginNewQuickTask();
  };
  const openQuickTaskTab = () => {
    if (!$('setup-wizard').hidden) { createQuickTask(); return; }
    if (quickTaskDraftDirty) { rememberQuickTaskReturn(); showQuickTask(); }
    else createQuickTask();
    if (preserveTabFocusOnActivation && activeMultiplexerTab === 'quick-task') tabButtons.get('quick-task')?.focus({ preventScroll: true });
  };
  $('guided-setup').onclick = openQuickTaskTab;
  $('open-team-planner').onclick = () => { selectMultiplexerTab('team-planner'); $('team-planner').scrollIntoView({ block: 'start', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); };
  $('open-factory-workflow').onclick = () => { const button = $('open-factory-workflow'); if (button.disabled) return; button.disabled = true; button.textContent = 'Opening factory…'; statusText('Choose planning, draft import, or a run-level factory stage…'); post('openFactoryWorkflow'); };
  $('kanban-first-run-quick')?.addEventListener('click', () => $('guided-setup').click());
  $('kanban-first-run-team')?.addEventListener('click', () => $('open-team-planner').click());
  $('kanban-first-run-queue')?.addEventListener('click', () => $('queue-all-pending-header').click());
  $('close-team-planner').onclick = () => { if (state.teamPlanBusy) return; selectMultiplexerTab('board'); tabButtons.get('board')?.focus({ preventScroll: true }); };
  $('team-plan-template').onchange = updateTeamPlanGlobalSummary; $('team-plan-apply-template').onchange = updateTeamPlanGlobalSummary;
  $('load-team-specification').onclick = () => {
    $('load-team-specification').disabled = true;
    $('load-team-specification').textContent = 'Opening file picker…';
    $('team-plan-status').textContent = 'Choose a Markdown or text specification file…';
    post('loadTeamSpecification');
  };
  const startTeamPlan = (goal, taskTemplateId) => {
    state.teamPlan = null; state.teamPlanId = ''; state.teamPlanBusy = true; $('team-plan-preview').replaceChildren();
    state.teamPlanDraftDirty = false; $('team-plan-model').textContent = ''; $('team-plan-status').textContent = 'Drafting a task plan with the configured Planning model…'; $('team-plan-status').tabIndex = -1; $('team-plan-status').focus({ preventScroll: true }); updateTeamPlanControls(); updateTeamPlanGlobalSummary();
    post('createTeamPlan', { goal, taskTemplateId });
  };
  $('create-team-plan').onclick = () => {
    const goal = $('team-goal').value.trim();
    if (!goal) { $('team-plan-status').textContent = 'Describe the outcome before drafting a plan.'; $('team-goal').focus(); return; }
    const taskTemplateId = $('team-plan-apply-template').checked ? $('team-plan-template').value : '';
    if (state.teamPlan) {
      if (pendingTeamPlanReplaceRequestId) return;
      pendingTeamPlanReplaceDraft = { goal, taskTemplateId };
      pendingTeamPlanReplaceRequestId = `team-plan-replace-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      $('create-team-plan').disabled = true; $('create-team-plan').textContent = 'Confirming…';
      $('create-team-plan').setAttribute('aria-busy', 'true');
      $('team-plan-status').textContent = 'Waiting for confirmation to replace the current proposal…';
      vscode.postMessage({ command: 'confirmReplaceTeamPlan', requestId: pendingTeamPlanReplaceRequestId }); return;
    }
    startTeamPlan(goal, taskTemplateId);
  };
  teamPlanSaveButton.onclick = () => {
    if (!state.teamPlan || !state.teamPlanId) return;
    const cards = [...$('team-plan-preview').querySelectorAll('.team-plan-card')];
    const tasks = cards.map(card => ({
      sourceIndex: Number(card.dataset.sourceIndex),
      title: card.querySelector('[data-plan-field="title"]')?.value || '',
      goal: card.querySelector('[data-plan-field="goal"]')?.value || '',
      agentId: card.querySelector('[data-plan-field="agentId"]')?.value || '',
      multiAgent: card.querySelector('[data-plan-field="multiAgent"]')?.checked === true,
      multiAgentRoles: card.querySelector('[data-plan-field="multiAgent"]')?.checked === true ? [...(card.querySelector('[data-plan-field="multiAgentRoles"]')?.selectedOptions || [])].map((option) => option.value) : [],
      reviewRequired: card.querySelector('[data-plan-field="reviewRequired"]')?.checked === true,
      dependsOnIndexes: [...card.querySelectorAll('[data-plan-dependency]')].filter((input) => input.checked).map((input) => Number(input.value)),
    }));
    for (let index = 0; index < tasks.length; index++) {
      const card = cards[index], task = tasks[index];
      const title = card.querySelector('[data-plan-field="title"]'), goal = card.querySelector('[data-plan-field="goal"]');
      const owner = card.querySelector('[data-plan-field="agentId"]');
      const selectedRole = task.multiAgentRoles.find((roleId) => !(state.multiAgentRoles || []).some((role) => role.id === roleId && role.enabled));
      const invalid = !task.title.trim() ? [title, `Task ${index + 1} needs a title.`]
        : task.title.trim().length > 120 ? [title, `Task ${index + 1} title must be 120 characters or fewer.`]
          : !task.goal.trim() ? [goal, `Task ${index + 1} needs agent instructions.`]
            : task.goal.trim().length > 2400 ? [goal, `Task ${index + 1} instructions must be 2,400 characters or fewer.`]
                  : task.agentId && !state.teamPlanAgents.some((agent) => agent.id === task.agentId) ? [owner, `Task ${index + 1} has an unavailable owner. Choose an available agent or explicitly select Workspace default.`]
                    : task.multiAgentRoles.length > 16 ? [card.querySelector('.team-plan-role-options input') || card.querySelector('[data-plan-field="multiAgentRoles"]'), `Task ${index + 1} can use at most 16 delegation roles.`]
                      : selectedRole ? [card.querySelector('.team-plan-role-options input:checked') || card.querySelector('[data-plan-field="multiAgentRoles"]'), `Task ${index + 1} selected delegation role “${selectedRole}” is no longer enabled. Uncheck it or choose an enabled role.`] : null;
      if (invalid) { const [field, message] = invalid; field?.setAttribute('aria-invalid', 'true'); $('team-plan-status').textContent = message; field?.focus(); return; }
    }
    $('team-plan-status').textContent = `Adding ${tasks.length} tasks as drafts… No agent will start.`;
    post('saveTeamPlan', { planId: state.teamPlanId, tasks });
  };
  $('team-plan-preview').addEventListener('input', (event) => {
    if (event.target.matches('[data-plan-field]')) { event.target.removeAttribute('aria-invalid'); markTeamPlanDirty(); if (event.target.matches('[data-plan-field="title"]')) updateTeamPlanTaskTitle(event.target.closest('.team-plan-card')); }
  });
  $('team-plan-preview').addEventListener('change', (event) => {
    if (event.target.matches('[data-plan-field], [data-plan-dependency]')) markTeamPlanDirty();
    if (event.target.matches('[data-plan-field="agentId"], [data-plan-field="reviewRequired"]')) updateTeamPlanStages();
  });
  $('quick-title').addEventListener('input', () => { quickTitleManuallyEdited = true; clearQuickFieldError($('quick-title')); });
  $('quick-goal').addEventListener('input', () => { clearQuickFieldError($('quick-goal')); suggestQuickTaskTitle(); });
  $('quick-title-suggest').onclick = () => { quickTitleManuallyEdited = false; suggestQuickTaskTitle(); $('quick-title').removeAttribute('aria-invalid'); $('quick-title').focus({ preventScroll: true }); statusText('Task title suggested from the current outcome. Edit it if needed.'); };
  const closeQuickTask = () => {
    if (state.quickCreateBusy) return;
    $('setup-wizard').hidden = true;
    const returnTab = tabButtons.has(quickTaskReturnTab) ? quickTaskReturnTab : 'board';
    selectMultiplexerTab(returnTab, { focusContent: false });
    const target = quickTaskReturnFocus?.isConnected && !quickTaskReturnFocus.disabled && quickTaskReturnFocus.getClientRects().length ? quickTaskReturnFocus : tabButtons.get(returnTab);
    quickTaskReturnFocus = null; quickTaskReturnTab = 'board'; target?.focus();
  };
  $('wizard-close').onclick = () => {
    if (state.quickCreateBusy || quickTaskDiscardRequestId) return;
    closeQuickTask();
  };
  $('wizard-configure-provider').onclick = () => post('configureProvider');
  $('quick-template-use').onclick = () => { const id = $('quick-template').value; if (!id) return; $('quick-template-use').disabled = true; statusText('Creating an editable task draft from the saved setup…'); post('createTaskFromTemplate', { id }); };
  $('wizard-save').onclick = () => {
    const title = $('quick-title').value.trim(), goal = $('quick-goal').value.trim();
    if (!goal) { showQuickFieldError($('quick-goal'), 'Describe the outcome before saving.'); return; }
    if (!title) { showQuickFieldError($('quick-title'), 'Add a task title before saving.'); return; }
    state.quickCreateBusy = true; $('wizard-save').disabled = true; $('wizard-save').textContent = 'Saving…'; $('wizard-close').disabled = true;
    post('createQuickTask', { title, goal, agentId: $('quick-agent').value, edits: $('quick-edits').checked, allowLocalTools: $('quick-local-tools').checked, autoApproveRun: $('quick-auto-approve').checked });
    statusText('Saving task draft…');
  };
  $('kanban-view-button').setAttribute('aria-controls', 'kanban-board');
  $('flow-view-button').setAttribute('aria-controls', 'flow-view');
  $('queue-view-button').setAttribute('aria-controls', 'task-queue-view');
  $('kanban-view-button').onclick = () => { taskView = 'kanban'; syncTaskView(); saveTaskView(); };
  $('flow-view-button').onclick = () => { taskView = 'flow'; syncTaskView(); saveTaskView(); };
  $('queue-view-button').onclick = () => { taskView = 'queue'; syncTaskView(); saveTaskView(); };
  const sessionHeading = document.createElement('p'); sessionHeading.id = 'active-session-heading'; sessionHeading.className = 'active-session-heading'; document.querySelector('header>div')?.append(sessionHeading);
  $('new-session').onclick = () => post('newSession');
  $('manage-sessions').onclick = () => post('manageSessions');
  $('configure-tracker-source').onclick = () => post('configureTrackerSource');
  $('sync-tracker-source').onclick = () => post('syncTrackerSource');
  $('sync-task-tracker').onclick = () => {
    if (state.editorDraftDirty) { statusText('Save or discard the task edits before publishing them.', true); return; }
    const task = state.tasks.find(item => item.id === state.selectedId);
    if (!task || !task.id || $('sync-task-tracker').disabled) return;
    post('syncTaskWithTracker', { id: task.id });
  };
  $('agent-roster').open = agentRosterOpen;
  $('agent-roster').addEventListener('toggle', () => {
    agentRosterOpen = $('agent-roster').open;
    saveKanbanView();
  });
  $('agent-roster-modes')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-team-mode]');
    if (!button || !['owners', 'roles'].includes(button.dataset.teamMode)) return;
    agentRosterMode = button.dataset.teamMode;
    saveKanbanView(); renderKanban();
    $('agent-roster-modes').querySelector(`[data-team-mode="${agentRosterMode}"]`)?.focus();
  });
  $('kanban-search').title = 'Search non-archived tasks, agents and message history · keyboard shortcut /';
  $('kanban-search').setAttribute('aria-keyshortcuts', '/');
  $('kanban-search').setAttribute('aria-description', 'Searches non-archived tasks only. Matches task title and instructions, assigned agents and delegated roles, follow-up source, labels, worktree branch and base, and collaboration message participants, task IDs and text.');
  const searchCaption = document.createElement('span'); searchCaption.className = 'kanban-search-caption'; searchCaption.append(document.createTextNode('Search tasks, agents & roles '));
  const searchShortcut = document.createElement('kbd'); searchShortcut.className = 'keyboard-hint'; searchShortcut.textContent = '/'; searchShortcut.setAttribute('aria-hidden', 'true');
  searchCaption.append(searchShortcut); $('kanban-search').parentElement.replaceChild(searchCaption, $('kanban-search').parentElement.firstChild);
  $('new-task').title = 'Create a task draft · keyboard shortcut N';
  const taskShortcut = document.createElement('kbd'); taskShortcut.className = 'keyboard-hint'; taskShortcut.textContent = 'N';
  taskShortcut.setAttribute('aria-hidden', 'true');
  $('new-task').append(document.createTextNode(' '), taskShortcut);
  $('switch-task-worktree').title = 'Switch between open projects and prepared task worktrees · Ctrl+Tab';
  $('switch-task-worktree').setAttribute('aria-description', $('switch-task-worktree').title);
  $('kanban-search').addEventListener('input', () => { kanbanSearch = $('kanban-search').value.slice(0, 160); kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-search').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('kanban-search').value) {
      $('kanban-search').value = ''; kanbanSearch = ''; kanbanActiveView = ''; saveKanbanView(); renderKanban();
      event.preventDefault();
    }
  });
  $('kanban-filter').addEventListener('change', () => { kanbanFilter = $('kanban-filter').value; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-priority-filter').addEventListener('change', () => { kanbanPriorityFilter = $('kanban-priority-filter').value; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-due-filter').addEventListener('change', () => { kanbanDueFilter = $('kanban-due-filter').value; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-label-filter').addEventListener('change', () => { kanbanLabelFilter = $('kanban-label-filter').value; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-agent-filter').addEventListener('change', () => { kanbanAgentFilter = $('kanban-agent-filter').value; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-group-by').addEventListener('change', () => { kanbanGroupBy = $('kanban-group-by').value === 'agent' ? 'agent' : 'status'; kanbanActiveView = ''; saveKanbanView(); renderKanban(); });
  $('kanban-saved-view').addEventListener('change', () => {
    const view = kanbanSavedViews.find((item) => item.name === $('kanban-saved-view').value);
    if (!view) { kanbanActiveView = ''; saveKanbanView(); renderKanban(); return; }
    kanbanActiveView = view.name; kanbanSearch = view.search; kanbanFilter = view.filter; kanbanPriorityFilter = view.priority; kanbanDueFilter = view.due || 'all'; kanbanLabelFilter = view.label; kanbanAgentFilter = view.agent || ''; kanbanRoleFilter = view.role || ''; kanbanGroupBy = view.groupBy || 'status';
    $('kanban-search').value = kanbanSearch; $('kanban-filter').value = kanbanFilter; $('kanban-priority-filter').value = kanbanPriorityFilter; $('kanban-due-filter').value = kanbanDueFilter; $('kanban-group-by').value = kanbanGroupBy; $('kanban-view-name').value = view.name;
    saveKanbanView(); renderKanban();
  });
  $('kanban-view-name').addEventListener('input', updateSaveKanbanViewAction);
  $('kanban-view-name').setAttribute('aria-required', 'true');
  $('kanban-view-name').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if ($('kanban-save-view').disabled) {
      if (!$('kanban-view-name').value.trim()) statusText('Enter a name for this saved view.', true);
      return;
    }
    $('kanban-save-view').click();
  });
  $('kanban-save-view').addEventListener('click', () => {
    const name = $('kanban-view-name').value.trim();
    if (!name) { statusText('Enter a name for this saved view.', true); $('kanban-view-name').focus(); return; }
    const view = { name, search: $('kanban-search').value.slice(0, 160), filter: $('kanban-filter').value, priority: $('kanban-priority-filter').value, due: $('kanban-due-filter').value, label: kanbanLabelFilter, agent: kanbanAgentFilter, role: kanbanRoleFilter, groupBy: kanbanGroupBy };
    const index = kanbanSavedViews.findIndex((item) => item.name.toLowerCase() === name.toLowerCase());
    if (index < 0 && kanbanSavedViews.length >= 12) { statusText('You can save up to 12 Kanban views. Delete one before adding another.', true); return; }
    if (index < 0) kanbanSavedViews.push(view); else kanbanSavedViews[index] = view;
    kanbanActiveView = name; saveKanbanView(); syncSavedKanbanViews(); renderKanban(); statusText(`${index < 0 ? 'Saved' : 'Updated'} Kanban view “${name}”.`);
  });
  $('kanban-delete-view').addEventListener('click', () => {
    const name = $('kanban-saved-view').value;
    if (!name) return;
    kanbanSavedViews = kanbanSavedViews.filter((view) => view.name !== name);
    if ($('kanban-view-name').value.trim().toLowerCase() === name.toLowerCase()) $('kanban-view-name').value = '';
    kanbanActiveView = ''; saveKanbanView(); syncSavedKanbanViews(); renderKanban(); $('kanban-saved-view').focus(); statusText(`Deleted Kanban view “${name}”.`);
  });
  $('kanban-export-views').addEventListener('click', () => post('exportKanbanViews', { views: kanbanSavedViews }));
  $('kanban-import-views').addEventListener('click', () => post('importKanbanViews'));
  $('kanban-reset').addEventListener('click', () => {
    const resetSavedView = !!kanbanActiveView;
    kanbanSearch = ''; kanbanFilter = 'all'; kanbanPriorityFilter = 'all'; kanbanDueFilter = 'all'; kanbanLabelFilter = ''; kanbanRoleFilter = ''; kanbanActiveView = '';
    $('kanban-search').value = ''; $('kanban-filter').value = 'all'; $('kanban-priority-filter').value = 'all'; $('kanban-due-filter').value = 'all'; $('kanban-label-filter').value = ''; kanbanAgentFilter = ''; $('kanban-agent-filter').value = '';
    if (resetSavedView) { kanbanGroupBy = 'status'; $('kanban-group-by').value = 'status'; }
    saveKanbanView(); renderKanban(); $('kanban-search').focus();
    const activeCount = state.tasks.filter((task) => !task.archived).length;
    statusText(`${resetSavedView ? 'Saved view reset' : 'Kanban filters cleared'}. ${activeCount} active task${activeCount === 1 ? '' : 's'} shown.`);
  });
  $('new-task').onclick = createQuickTask;
  $('delegate-task').onclick = () => post('delegateToAgent');
  $('executor').onchange = () => { $('cli-config-details').hidden = $('executor').value !== 'cli'; $('cli-config-details').open = $('executor').value === 'cli'; $('resume-on-rate-limit').disabled = $('executor').value === 'cli'; if ($('executor').value !== 'cli') clearTaskFieldInvalid($('cli-args')); syncModeControls(); };
  $('cli-mode').onchange = () => { if ($('cli-mode').value !== 'detached') $('auto-restart-cli').checked = false; syncModeControls(); };
  $('mode').onchange = syncModeControls;
  $('tool-restrict').onchange = syncModeControls;
  $('refresh').onclick = () => {
    const button = $('refresh');
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Refreshing…';
    statusText('Refreshing Fleet and workspace resources…');
    post('refresh');
  };
  for (const input of [permissionScopeGlobal, permissionScopeWorkspace, permissionScopeTask, permissionScopeNewTask]) {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      selectedPermissionScope = input.value;
      saveKanbanView();
      renderPermissionSettings();
    });
  }
  for (const { field, input, reset } of permissionControls) {
    input.addEventListener('change', () => {
      const message = { scope: selectedPermissionScope, field, enabled: input.checked };
      if (selectedPermissionScope === 'task') {
        const task = state.tasks.find(item => item.id === state.selectedId && !item.archived);
        if (!task || task.executor !== 'builtin') return;
        message.id = task.id;
      }
      post('setPermissionSetting', message);
    });
    reset.onclick = () => {
      const message = { scope: selectedPermissionScope, field, enabled: null };
      if (selectedPermissionScope === 'task') {
        const task = state.tasks.find(item => item.id === state.selectedId && !item.archived);
        if (!task || task.executor !== 'builtin') return;
        message.id = task.id;
      }
      post('setPermissionSetting', message);
    };
  }
  $('global-auto-approve').onchange = () => post('setPermissionSetting', { scope: 'global', field: 'autoApproveRun', enabled: $('global-auto-approve').checked });
  $('switch-task-worktree').onclick = () => post('switchTaskWorktree');
  document.addEventListener('keydown', (event) => {
    const worktreeShortcut = event.key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing;
    if (event.isComposing || (!worktreeShortcut && (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey))) return;
    const target = event.target;
    const isEditing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (event.key === 'Escape' && !$('setup-wizard').hidden && !state.quickCreateBusy) {
      $('wizard-close').click(); event.preventDefault(); return;
    }
    if (!$('setup-wizard').hidden || document.querySelector('dialog[open]')) return;
    if (isEditing) return;
    if (worktreeShortcut) { event.preventDefault(); post('switchTaskWorktree'); return; }
    if (event.key === '/' && taskView === 'kanban' && !$('kanban-board').hidden) {
      $('kanban-search').focus(); event.preventDefault(); return;
    }
    if (event.key.toLowerCase() === 'f' && !$('fleet').hidden) {
      $('fleet-search').focus(); event.preventDefault(); return;
    }
    if (event.key.toLowerCase() === 'n' && $('setup-wizard').hidden) {
      createQuickTask(); event.preventDefault(); return;
    }
  });
  $('fleet-filters').onclick = (event) => {
    const button = event.target.closest('[data-fleet-filter]'); if (!button) return;
    state.fleetFilter = button.dataset.fleetFilter;
    if (FLEET_MORE_FILTERS.includes(state.fleetFilter)) state.fleetMoreFiltersOpen = true;
    state.fleetActiveView = ''; state.fleetScrollTop = 0; saveFleetView(); renderFleet();
  };
  $('fleet-more-filters').addEventListener('toggle', () => {
    state.fleetMoreFiltersOpen = $('fleet-more-filters').open;
    saveFleetView();
  });
  $('fleet-clear-filters').onclick = () => {
    state.fleetFilter = 'all'; state.fleetAgentFilter = ''; state.fleetSearch = ''; state.fleetActiveView = ''; state.fleetScrollTop = 0;
    $('fleet-search').value = ''; saveFleetView(); renderFleet(); $('fleet-action-status').textContent = 'Fleet filters cleared.';
  };
  $('fleet-agent-filter').onchange = () => { state.fleetAgentFilter = $('fleet-agent-filter').value; state.fleetActiveView = ''; state.fleetScrollTop = 0; saveFleetView(); renderFleet(); };
  $('fleet-search').addEventListener('input', () => { state.fleetSearch = $('fleet-search').value.slice(0, 160); state.fleetActiveView = ''; state.fleetScrollTop = 0; saveFleetView(); renderFleet(); });
  $('fleet-search').title = 'Search Fleet tasks across open projects · keyboard shortcut F';
  $('fleet-search').setAttribute('aria-description', 'Press F outside a text field to focus Fleet search. Escape clears the query.');
  $('fleet-search').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('fleet-search').value) {
      event.preventDefault(); $('fleet-search').value = ''; state.fleetSearch = ''; state.fleetActiveView = ''; state.fleetScrollTop = 0;
      saveFleetView(); renderFleet();
    }
  });
  $('fleet-view-name').addEventListener('input', updateFleetSaveAction);
  $('fleet-view-name').setAttribute('aria-required', 'true');
  $('fleet-view-name').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if ($('fleet-save-view').disabled) {
      if (!$('fleet-view-name').value.trim()) $('fleet-action-status').textContent = 'Enter a name for this Fleet view.';
      return;
    }
    $('fleet-save-view').click();
  });
  $('fleet-saved-view').onchange = () => {
    if ($('fleet-saved-view').value) applyFleetView($('fleet-saved-view').value);
    else { state.fleetActiveView = ''; saveFleetView(); renderFleet(); }
  };
  $('fleet-save-view').onclick = () => {
    const name = $('fleet-view-name').value.trim();
    if (!name) { $('fleet-action-status').textContent = 'Enter a name for this Fleet view.'; $('fleet-view-name').focus(); return; }
    if (name.length > 40) { $('fleet-action-status').textContent = 'Fleet view names can be up to 40 characters.'; $('fleet-view-name').focus(); return; }
    const existing = fleetSavedViews.findIndex((view) => view.name.toLowerCase() === name.toLowerCase());
    if (existing < 0 && fleetSavedViews.length >= 12) { $('fleet-action-status').textContent = 'This webview already has 12 saved Fleet views. Delete one before saving another.'; return; }
    const assignedTask = state.fleetAgentFilter ? state.fleet.find((task) => fleetAgentKey(task) === state.fleetAgentFilter) : null;
    const view = { name, filter: state.fleetFilter, agent: state.fleetAgentFilter,
      agentName: assignedTask?.agentName || '', workspace: assignedTask?.workspace || '', search: state.fleetSearch.slice(0, 160) };
    if (existing >= 0) fleetSavedViews[existing] = view; else fleetSavedViews.push(view);
    state.fleetActiveView = name; $('fleet-action-status').textContent = `Saved Fleet view “${name}”.`;
    saveFleetView(); renderFleet();
  };
  $('fleet-delete-view').onclick = () => {
    const name = $('fleet-saved-view').value;
    const control = $('fleet-delete-view');
    if (!name || pendingFleetViewDeleteRequestId) return;
    pendingFleetViewDeleteName = name; pendingFleetViewDeleteFocus = document.activeElement instanceof HTMLElement ? document.activeElement : control;
    pendingFleetViewDeleteRequestId = `fleet-view-delete-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    control.disabled = true; control.textContent = 'Confirming…'; control.setAttribute('aria-busy', 'true'); control.setAttribute('aria-label', `Confirming deletion of Fleet view ${name}`);
    control.title = `Waiting for confirmation to delete saved Fleet view “${name}”.`; control.setAttribute('aria-description', control.title);
    vscode.postMessage({ command: 'confirmDeleteFleetView', name, requestId: pendingFleetViewDeleteRequestId });
  };
  $('fleet-import-views').onclick = () => post('importFleetViews');
  $('fleet-export-views').onclick = () => {
    try {
      const views = fleetSavedViews.map((view) => {
        if (!view.agent) return { name: view.name, filter: view.filter, search: view.search, agent: null };
        const current = state.fleet.find((task) => fleetAgentKey(task) === view.agent);
        const name = view.agentName || current?.agentName || '';
        const workspace = view.workspace || current?.workspace || '';
        if (!name || !workspace) throw Error(`Fleet view “${view.name}” refers to an agent that is no longer available. Open its project and update the view before exporting.`);
        return { name: view.name, filter: view.filter, search: view.search, agent: { name, workspace } };
      });
      post('exportFleetViews', { views });
    } catch (error) { $('fleet-action-status').textContent = error.message; }
  };
  $('fleet-return').textContent = 'Return to Fleet task';
  $('fleet-return').title = 'Return to and focus the task you opened from Fleet.';
  function clearFleetReturnTarget() {
    state.fleetReturnTask = null;
    saveFleetView();
    $('fleet-return').hidden = true;
    $('fleet-action-status').textContent = 'Cleared the Fleet return target. Your filters and search are unchanged.';
    renderFleet();
  }
  $('fleet-return').onclick = () => {
    const target = state.fleetReturnTask; if (!target) return;
    if (!state.fleet.some((task) => task.id === target.id && task.workspaceRoot === target.workspaceRoot)) {
      const incompleteScan = !!(state.fleetCoverageStale || state.fleetOmitted || state.fleetWorkspacesOmitted || state.fleetUnavailable?.length);
      $('fleet-return').textContent = 'Clear return target';
      $('fleet-return').title = incompleteScan
        ? 'Dismiss the saved return target. The current Fleet scan may not include every project or task.'
        : 'Dismiss the saved return target, which is not present in the current Fleet results.';
      $('fleet-return').onclick = clearFleetReturnTarget;
      $('fleet-action-status').textContent = incompleteScan
        ? 'The return target is not in the loaded Fleet results; some projects or tasks may be omitted. Check “Why is some work missing?” or clear the target.'
        : 'The return target is not in the current Fleet results. Refresh to check again or clear the target.';
      return;
    }
    $('fleet').scrollIntoView({ block: 'start', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
    requestAnimationFrame(() => {
      renderFleet();
      const card = [...$('fleet-tasks').querySelectorAll('[data-fleet-task-id]')].find((item) => item.dataset.fleetTaskId === target.id && item.dataset.workspaceRoot === target.workspaceRoot);
      if (card) { card.focus({ preventScroll: true }); card.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' }); $('fleet-action-status').textContent = 'Returned to the task opened from Fleet; your filters and search are unchanged.'; }
      else {
        const incompleteScan = !!(state.fleetCoverageStale || state.fleetOmitted || state.fleetWorkspacesOmitted || state.fleetUnavailable?.length);
        $('fleet-return').textContent = 'Clear return target';
        $('fleet-return').title = incompleteScan
          ? 'Dismiss the saved return target. The current Fleet scan may not include every project or task.'
          : 'Dismiss the saved return target, which is not present in the current Fleet results.';
        $('fleet-return').onclick = clearFleetReturnTarget;
        $('fleet-action-status').textContent = incompleteScan
          ? 'The return target is not in the loaded Fleet results; some projects or tasks may be omitted. Check “Why is some work missing?” or clear the target.'
          : 'The return target is not in the current Fleet results. Refresh to check again or clear the target.';
      }
    });
  };
  $('review-diffs').onclick = () => { if (diffReviewPending) return; diffReviewPending = true; selectMultiplexerTab('review'); $('diff-files').replaceChildren(); $('diff-review-status').textContent = 'Checking task worktree changes…'; syncDiffSelectionControls(); post('reviewTaskDiffs'); };
  $('close-task-files').onclick = () => { taskFileSearchRequestId = ''; state.taskFilesTaskId = ''; state.taskFiles = []; state.taskFilesPage = 0; state.taskSearchResult = null; state.taskSearchPage = 0; $('task-files').hidden = true; $('task-file-list').replaceChildren(); $('task-file-search-results').replaceChildren(); $('task-file-search-status').textContent = ''; $('task-file-search-query').value = ''; for (const id of ['task-file-list-pagination', 'task-file-search-pagination']) { const nav = $(id); if (nav) { nav.replaceChildren(); nav.hidden = true; } } const target = taskFilesReturnFocus?.isConnected && !taskFilesReturnFocus.disabled && taskFilesReturnFocus.getClientRects().length ? taskFilesReturnFocus : tabButtons.get(activeMultiplexerTab) || tabButtons.get('board'); taskFilesReturnFocus = null; target?.focus({ preventScroll: true }); };
  $('search-task-files').onclick = () => { const query = $('task-file-search-query').value; if (!query.trim() || !state.taskFilesTaskId) { $('task-file-search-status').textContent = 'Enter text and open a task file browser first.'; return; } taskFileSearchRequestId = `task-file-search-${Date.now()}-${Math.random().toString(36).slice(2)}`; state.taskSearchResult = null; state.taskSearchPage = 0; $('task-file-search-results').replaceChildren(); taskFilePager('task-file-search-pagination', $('task-file-search-results'), 0, 0, () => {}); $('task-file-search-status').textContent = 'Searching bounded task files…'; post('searchTaskFiles', { id: state.taskFilesTaskId, query, requestId: taskFileSearchRequestId }); };
  $('task-file-search-query').addEventListener('input', () => {
    if (!taskFileSearchRequestId && !state.taskSearchResult) return;
    taskFileSearchRequestId = ''; state.taskSearchResult = null; state.taskSearchPage = 0;
    $('task-file-search-results').replaceChildren(); taskFilePager('task-file-search-pagination', $('task-file-search-results'), 0, 0, () => {});
    $('task-file-search-status').textContent = 'Search text changed. Search again to update the results.';
  });
  $('task-file-search-query').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); $('search-task-files').click(); return; }
    if (event.key !== 'Escape' || (!$('task-file-search-query').value && !taskFileSearchRequestId && !state.taskSearchResult)) return;
    event.preventDefault(); $('task-file-search-query').value = ''; taskFileSearchRequestId = ''; state.taskSearchResult = null; state.taskSearchPage = 0;
    $('task-file-search-results').replaceChildren(); taskFilePager('task-file-search-pagination', $('task-file-search-results'), 0, 0, () => {});
    $('task-file-search-status').textContent = 'Search cleared. Enter text and search again to see task file matches.';
  });
  $('close-diff-review').onclick = () => { $('diff-files').replaceChildren(); selectMultiplexerTab('board'); tabButtons.get('board')?.focus({ preventScroll: true }); };
  const setDiffHunkSelection = (selected) => {
    $('diff-files').querySelectorAll('input[type=checkbox]').forEach((input) => { input.checked = selected; });
    syncDiffSelectionControls();
  };
  $('select-all-hunks').onclick = () => setDiffHunkSelection(true);
  $('clear-hunks').onclick = () => setDiffHunkSelection(false);
  $('adopt-hunks').onclick = () => { const selection = [...$('diff-files').querySelectorAll('input[type=checkbox]:checked')].map((input) => input.dataset.hunkId); if (selection.length) post('adoptDiffHunks', { selection }); };
  $('diff-files').addEventListener('change', (event) => { if (event.target.matches('input[type=checkbox]')) syncDiffSelectionControls(); });
  $('import-flow').onclick = () => post('importFlowBoard');
  $('migrate-relay-profiles').onclick = () => post('migrateRelayProfiles');
  $('export-flow').onclick = () => post('exportFlowBoard');
  $('remove-all-tasks').onclick = () => {
    const tasks = state.tasks || [];
    if (!tasks.length || $('remove-all-tasks').disabled) return;
    post('removeAllTasks', { expectedTaskIds: state.tasks.map((task) => task.id) });
  };
  $('reset-workspace').onclick = () => {
    if (!state.hasWorkspace || taskWorkBusy() || state.workspaceSwitchBusy) return;
    const tasks = state.tasks || [];
    post('resetWorkspace', { expectedTaskIds: tasks.map((task) => task.id) });
  };
  addWorkspaceProject.onclick = () => post('addWorkspaceProject');
  $('discover-task-tools').onclick = () => { $('tool-discovery-status').textContent = 'Inspecting the local native tool catalog…'; post('discoverTools'); };
  $('graph-zoom-in').onclick = () => updateGraphZoom(0.2);
  $('graph-zoom-out').onclick = () => updateGraphZoom(-0.2);
  $('graph-fit').onclick = () => { state.graphZoom = 1; syncGraphZoomControls(true); $('task-graph').scrollTo?.({ left: 0, top: 0 }); renderTaskGraph(state.tasks.filter((task) => !task.archived)); };
  $('graph-align-left').onclick = () => alignSelected('x');
  $('graph-align-top').onclick = () => alignSelected('y');
  $('graph-distribute').onclick = distributeSelected;
  $('graph-duplicate').onclick = () => { if (state.selectedTaskIds?.length) post('duplicateTasks', { ids: state.selectedTaskIds }); };
  $('graph-queue-selected').onclick = () => { if (!$('graph-queue-selected').disabled) post('queueSelectedTasks', { ids: [...state.selectedTaskIds] }); };
  $('graph-fanout').onclick = () => { const id = state.selectedTaskIds?.length === 1 ? state.selectedTaskIds[0] : ''; if (id) post('fanOutTask', { id }); };
  $('graph-auto-layout').onclick = autoLayout;
  $('graph-apply-core').onclick = () => { try { applyGraphCoreConfiguration(); } catch (error) { statusText(error.message || 'Invalid configuration JSON.', true); } };
  $('graph-mode').onchange = () => { const readOnly = $('graph-mode').value === 'plan'; $('graph-edits').disabled = readOnly; $('graph-commands').disabled = readOnly; if (readOnly) { $('graph-edits').checked = false; $('graph-commands').checked = false; } };
  $('graph-provider').onchange = () => { $('graph-model').value = ''; markGraphDraftDirty(); };
  $('provider').onchange = () => { $('model').value = ''; markEditorDraftDirty(); };
  $('multi-agent').addEventListener('change', () => renderTaskRoleChoices([...$('multi-agent-roles').selectedOptions].map((item) => item.value)));
  $('graph-apply-model').onclick = () => applySelectedConfiguration({ agentId: $('graph-agent').value, providerId: $('graph-provider').value || 'default', modelId: $('graph-model').value || '' });
  $('graph-apply-skills').onclick = () => applySelectedConfiguration({ skillNames: [...$('graph-skills').selectedOptions].map((item) => item.value) });
  $('graph-tools-restricted').onchange = () => {
    const selected = (state.selectedTaskIds || []).map((id) => state.tasks.find((task) => task.id === id)).filter((task) => task && !task.archived);
    const canConfigureTools = selected.length > 0 && selected.every((task) => task.executor !== 'cli' && task.status !== 'running') && !state.queueActive;
    $('graph-tools').disabled = !canConfigureTools || !$('graph-tools-restricted').checked;
    $('graph-apply-tools').disabled = !canConfigureTools;
  };
  $('graph-apply-tools').onclick = () => applySelectedConfiguration({ toolNames: $('graph-tools-restricted').checked ? [...$('graph-tools').selectedOptions].map((item) => item.value) : null });
  $('goal').addEventListener('input', () => { if (state.followupPreview) { state.followupPreview = false; state.followupAccepted = true; } });
  $('goal').addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'z' && !event.shiftKey && state.followupPreview) {
      event.preventDefault(); $('goal').value = state.followupOriginalGoal; markEditorDraftDirty(); state.followupOriginalGoal = ''; state.followupIndex = -1; state.followupPreview = false; state.followupAccepted = false; statusText('Suggested prompt preview undone.'); return;
    }
    const suggestions = state.taskFollowups?.[state.selectedId] || [];
    const selectedTask = state.tasks.find((task) => task.id === state.selectedId);
    const goalText = $('goal').value.trim();
    const canCycle = !goalText || state.followupPreview || goalText === String(selectedTask?.goal || '').trim();
    if (!suggestions.length || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Tab' && canCycle) {
      event.preventDefault(); if (!state.followupPreview) state.followupOriginalGoal = $('goal').value; state.followupIndex = (state.followupIndex + 1) % suggestions.length;
      $('goal').value = suggestions[state.followupIndex]; markEditorDraftDirty(); state.followupPreview = true; state.followupAccepted = false;
      $('goal').setSelectionRange(0, $('goal').value.length); statusText(`Next step ${state.followupIndex + 1} of ${suggestions.length} · Tab cycles, Enter accepts, Enter again creates a dependent draft.`); return;
    }
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey && state.followupPreview) {
      event.preventDefault(); state.followupPreview = false; state.followupAccepted = true;
      $('goal').setSelectionRange($('goal').value.length, $('goal').value.length); statusText('Prompt accepted for editing. Press Enter again to create a dependent draft, or keep editing.'); return;
    }
    if (event.key === 'Enter' && !event.shiftKey && state.followupAccepted) {
      event.preventDefault(); post('createSuggestedTask', { id: state.selectedId, index: state.followupIndex, goal: $('goal').value });
      state.followupPreview = false; state.followupAccepted = false; return;
    }
  });
  $('save-task').onclick = () => {
    const command = editingGlobalTemplate ? 'updateTaskTemplate' : 'saveTask';
    if (pendingTaskAction) return;
    let actionStarted = false;
    try {
      const task = readForm();
      if (editingGlobalTemplate) {
        const field = $('template-edit-name'), name = field.value.trim();
        if (!name) { const message = 'Enter a template name first.'; field.setAttribute('aria-invalid', 'true'); templateEditNameError.textContent = message; templateEditNameError.hidden = false; field.focus({ preventScroll: true }); throw Error(message); }
        field.removeAttribute('aria-invalid');
        if (!beginTaskEditorAction(command)) return;
        actionStarted = true; post(command, { id: editingGlobalTemplate.id, task, name }); statusText('Saving global task template…'); return;
      }
      if (!beginTaskEditorAction(command)) return;
      actionStarted = true; post(command, { task }); statusText('Saving task to the project board…');
    } catch (error) { if (actionStarted) finishTaskEditorAction(command, true); statusText(error.message, true); }
  };
  $('task-template').onchange = fillTaskTemplates;
  $('use-task-template').onclick = () => { if ($('task-template').value) post('createTaskFromTemplate', { id: $('task-template').value }); };
  const openTemplateEditor = (template) => {
    editingGlobalTemplate = structuredClone(template);
    clearEditorDraft(); clearGraphDraft(); state.selectedId = ''; state.selectedTaskIds = [];
    setForm({ ...template, id: `mux_template_edit_${template.id}`, status: 'draft' }); renderSkills(template.skillNames || []);
    $('template-edit-name').value = template.name; $('template-edit-name').removeAttribute('aria-invalid'); templateEditNameError.textContent = ''; templateEditNameError.hidden = true; templateEditBanner.hidden = false; taskConfigDialog.dataset.editingTemplate = 'true'; taskDialogTitle.textContent = 'Edit global task template'; $('save-task').textContent = 'Save template';
    showTaskConfiguration(); $('template-edit-name').focus({ preventScroll: true });
  };
  $('edit-task-template').onclick = () => {
    const template = state.taskTemplates.find(item => item.id === $('task-template').value);
    if (!template) return;
    if (state.editorDraftDirty || state.graphConfigDraftDirty) { requestEditorDiscard(() => openTemplateEditor(template), { clearGraph: true }); return; }
    openTemplateEditor(template);
  };
  $('save-task-template').onclick = () => { try { const task = readForm(), field = $('task-template-name'), name = field.value.trim(); if (!name) { const message = 'Enter a template name first.', error = $('task-template-name-error'); field.setAttribute('aria-invalid', 'true'); error.textContent = message; error.hidden = false; field.focus({ preventScroll: true }); throw Error(message); } field.removeAttribute('aria-invalid'); $('task-template-name-error').textContent = ''; $('task-template-name-error').hidden = true; if ($('executor').value === 'cli') throw Error('Only built-in task configurations can be saved as global templates.'); post('saveTaskTemplate', { task, name }); } catch (error) { statusText(error.message, true); } };
  $('delete-task-template').onclick = () => {
    const id = $('task-template').value, template = state.taskTemplates.find(item => item.id === id), control = $('delete-task-template');
    if (!template || pendingTaskTemplateDeleteId) return;
    pendingTaskTemplateDeleteId = id; pendingTaskTemplateDeleteFocus = document.activeElement instanceof HTMLElement ? document.activeElement : control;
    pendingTaskTemplateDeleteRequestId = `template-delete-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    control.disabled = true; control.textContent = 'Confirming…'; control.setAttribute('aria-busy', 'true'); control.setAttribute('aria-label', `Confirming removal of ${template.name}`);
    control.title = `Waiting for confirmation to remove ${template.name}. Existing tasks will not change.`; control.setAttribute('aria-description', control.title);
    vscode.postMessage({ command: 'confirmDeleteTaskTemplate', id, requestId: pendingTaskTemplateDeleteRequestId });
  };
  $('queue-task').onclick = () => {
    if (pendingTaskAction) return;
    let actionStarted = false;
    try { const task = readForm({ requireGoal: true }); if (!beginTaskEditorAction('saveAndQueueTask')) return; actionStarted = true; post('saveAndQueueTask', { task }); statusText('Saving task and adding it to the queue…'); }
    catch (error) { if (actionStarted) finishTaskEditorAction('saveAndQueueTask', true); statusText(error.message, true); }
  };
  $('schedule-task').onclick = () => {
    if (pendingTaskAction) return;
    let actionStarted = false;
    try { const task = readForm({ requireGoal: true }); const scheduledAt = readScheduledAt(); if (!beginTaskEditorAction('saveAndScheduleTask')) return; actionStarted = true; post('saveAndScheduleTask', { task, scheduledAt }); statusText('Saving task and schedule…'); }
    catch (error) { if (actionStarted) finishTaskEditorAction('saveAndScheduleTask', true); statusText(error.message, true); }
  };
  $('run-task').onclick = () => {
    if (pendingTaskAction) return;
    let actionStarted = false;
    try { const task = readForm({ requireGoal: true }); if (!beginTaskEditorAction('saveAndRunTask')) return; actionStarted = true; post('saveAndRunTask', { task }); statusText('Saving task and preparing the run…'); }
    catch (error) { if (actionStarted) finishTaskEditorAction('saveAndRunTask', true); statusText(error.message, true); }
  };
  $('run-setup').onclick = () => { try { post('runWorktreeSetup', { id: $('task-id').value, task: readForm() }); } catch (error) { statusText(error.message, true); } };
  $('run-teardown').onclick = () => { const id = $('task-id').value; if (state.activeSetupOperations?.[id] === 'teardown') { post('stopWorktreeTeardown', { id }); return; } try { post('runWorktreeTeardown', { id, task: readForm() }); } catch (error) { statusText(error.message, true); } };
  const saveGlobalQueueConfiguration = () => post('saveQueueConfiguration', { configuration: { parallelCli: $('parallel-cli').checked, parallelBuiltin: $('parallel-builtin').checked, parallelCliLimit: Number($('parallel-cli-limit').value) } });
  $('parallel-cli').onchange = () => { state.parallelCli = $('parallel-cli').checked; $('parallel-cli-limit').disabled = state.queueActive || !(state.parallelCli || $('parallel-builtin').checked); saveGlobalQueueConfiguration(); };
  $('parallel-builtin').onchange = () => { state.parallelBuiltin = $('parallel-builtin').checked; $('parallel-cli-limit').disabled = state.queueActive || !(state.parallelCli || state.parallelBuiltin); saveGlobalQueueConfiguration(); };
  $('parallel-cli-limit').onchange = () => { state.parallelCliLimit = Number($('parallel-cli-limit').value); saveGlobalQueueConfiguration(); };
  const beginQueueAction = (command) => { if (pendingQueueAction) return; pendingQueueAction = command; const label = command === 'queueAllPendingAndRun' ? 'Queueing and starting…' : 'Starting queue…'; for (const id of ['queue-all-pending', 'queue-all-pending-header', 'kanban-first-run-queue', 'run-queue']) { const button = $(id); if (button) { button.disabled = true; button.textContent = label; button.setAttribute('aria-busy', 'true'); } } post(command, { parallelCli: $('parallel-cli').checked, parallelBuiltin: $('parallel-builtin').checked, parallelCliLimit: Number($('parallel-cli-limit').value) }); };
  $('queue-all-pending').onclick = () => beginQueueAction('queueAllPendingAndRun');
  $('queue-all-pending-header').onclick = () => beginQueueAction('queueAllPendingAndRun');
  $('run-queue').onclick = () => beginQueueAction('runQueue');
  $('stop-queue').onclick = () => { if (pendingQueueStop) return; pendingQueueStop = true; const button = $('stop-queue'); button.disabled = true; button.textContent = 'Stopping…'; button.setAttribute('aria-busy', 'true'); button.title = 'Stopping active tasks and clearing the remaining queue.'; post('stopQueue'); };
  $('pauseTask').onclick = () => post('pauseTask', { id: state.activeTaskId });
  $('stopTask').onclick = () => post('stopTask');
  function applyTeamSpecification(data) {
    const loadedText = String(data.text || '');
    $('team-goal').value = loadedText;
    $('team-plan-status').textContent = `Loaded “${String(data.fileName || 'specification').slice(0, 120)}”. Review or edit it, then start three-round planning.`;
    $('team-goal').focus({ preventScroll: true });
  }
  window.addEventListener('message', ({ data }) => {
    if (!data || typeof data !== 'object') return;
    evaluationUI?.handleMessage(data);
    if (data.kind === 'fleetViewDeleteConfirmation' && pendingFleetViewDeleteRequestId === data.requestId) {
      const name = pendingFleetViewDeleteName, focus = pendingFleetViewDeleteFocus;
      pendingFleetViewDeleteRequestId = ''; pendingFleetViewDeleteName = ''; pendingFleetViewDeleteFocus = null;
      const control = $('fleet-delete-view'); control.textContent = 'Delete view'; control.removeAttribute('aria-busy'); control.removeAttribute('aria-label'); control.removeAttribute('aria-description'); control.removeAttribute('title');
      if (data.confirmed === true && fleetSavedViews.some((view) => view.name === name)) {
        fleetSavedViews = fleetSavedViews.filter((view) => view.name !== name);
        if (state.fleetActiveView === name) state.fleetActiveView = '';
        $('fleet-view-name').value = ''; $('fleet-action-status').textContent = `Deleted Fleet view “${name}”.`;
        saveFleetView(); renderFleet(); $('fleet-saved-view').focus({ preventScroll: true });
      } else {
        renderFleet(); if (focus?.isConnected) focus.focus({ preventScroll: true }); else $('fleet-saved-view').focus({ preventScroll: true });
        $('fleet-action-status').textContent = `Fleet view “${name}” was kept.`;
      }
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmDeleteFleetView' && pendingFleetViewDeleteRequestId === data.requestId) {
      const focus = pendingFleetViewDeleteFocus, name = pendingFleetViewDeleteName;
      pendingFleetViewDeleteRequestId = ''; pendingFleetViewDeleteName = ''; pendingFleetViewDeleteFocus = null;
      const control = $('fleet-delete-view'); control.textContent = 'Delete view'; control.removeAttribute('aria-busy'); control.removeAttribute('aria-label'); control.removeAttribute('aria-description'); control.removeAttribute('title');
      renderFleet(); if (focus?.isConnected) focus.focus({ preventScroll: true }); else $('fleet-saved-view').focus({ preventScroll: true });
      $('fleet-action-status').textContent = data.text || `Could not confirm deletion. Fleet view “${name}” was kept.`; return;
    }
    if (data.kind === 'teamPlanReplaceConfirmation' && pendingTeamPlanReplaceRequestId === data.requestId) {
      const draft = pendingTeamPlanReplaceDraft; pendingTeamPlanReplaceRequestId = ''; pendingTeamPlanReplaceDraft = null;
      $('create-team-plan').textContent = 'Start three-round planning'; $('create-team-plan').removeAttribute('aria-busy'); updateTeamPlanControls();
      if (data.confirmed === true && draft && state.teamPlan) startTeamPlan(draft.goal, draft.taskTemplateId);
      else { $('team-plan-status').textContent = 'Current proposal and its edits were kept.'; $('create-team-plan').focus({ preventScroll: true }); }
      return;
    }
    if (data.kind === 'teamSpecificationOverwriteConfirmation' && pendingTeamSpecificationRequestId === data.requestId) {
      const pending = pendingTeamSpecification; pendingTeamSpecificationRequestId = ''; pendingTeamSpecification = null;
      $('load-team-specification').textContent = 'From Spec Driven Specification'; $('load-team-specification').removeAttribute('aria-busy'); updateTeamPlanControls();
      if (data.confirmed === true && pending && $('team-goal').value === pending.originalGoal) applyTeamSpecification(pending.data);
      else { $('team-plan-status').textContent = 'Specification was not applied. Your current outcome text was kept.'; $('team-goal').focus({ preventScroll: true }); }
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmReplaceTeamGoal' && pendingTeamSpecificationRequestId === data.requestId) {
      pendingTeamSpecificationRequestId = ''; pendingTeamSpecification = null;
      $('load-team-specification').textContent = 'From Spec Driven Specification'; $('load-team-specification').removeAttribute('aria-busy'); updateTeamPlanControls();
      $('team-plan-status').textContent = data.text || 'Could not confirm replacing the outcome. Your current text was kept.';
      $('team-goal').focus({ preventScroll: true }); return;
    }
    if (data.kind === 'error' && data.command === 'confirmReplaceTeamPlan' && pendingTeamPlanReplaceRequestId === data.requestId) {
      pendingTeamPlanReplaceRequestId = ''; pendingTeamPlanReplaceDraft = null;
      $('create-team-plan').textContent = 'Start three-round planning'; $('create-team-plan').removeAttribute('aria-busy'); updateTeamPlanControls();
      $('team-plan-status').textContent = data.text || 'Could not confirm replacing the current proposal. Its edits were kept.';
      $('create-team-plan').focus({ preventScroll: true }); return;
    }
    if (data.kind === 'taskTemplateDeleteConfirmation' && pendingTaskTemplateDeleteRequestId === data.requestId) {
      pendingTaskTemplateDeleteRequestId = '';
      const control = $('delete-task-template');
      if (data.confirmed === true && pendingTaskTemplateDeleteId === data.id) {
        control.textContent = 'Removing…'; control.setAttribute('aria-label', 'Removing template'); control.title = 'Removing the global template. Existing tasks are unchanged.'; control.setAttribute('aria-description', control.title);
        post('deleteTaskTemplate', { id: data.id });
      } else {
        const focus = pendingTaskTemplateDeleteFocus; pendingTaskTemplateDeleteId = ''; pendingTaskTemplateDeleteFocus = null;
        control.textContent = 'Remove template'; control.removeAttribute('aria-busy'); control.removeAttribute('aria-label'); fillTaskTemplates();
        if (focus?.isConnected) focus.focus({ preventScroll: true }); else control.focus({ preventScroll: true });
        statusText('Template removal canceled. Existing tasks are unchanged.');
      }
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmDeleteTaskTemplate' && pendingTaskTemplateDeleteRequestId === data.requestId) {
      const focus = pendingTaskTemplateDeleteFocus; pendingTaskTemplateDeleteRequestId = ''; pendingTaskTemplateDeleteId = ''; pendingTaskTemplateDeleteFocus = null;
      const control = $('delete-task-template'); control.textContent = 'Remove template'; control.removeAttribute('aria-busy'); control.removeAttribute('aria-label'); fillTaskTemplates();
      if (focus?.isConnected) focus.focus({ preventScroll: true }); else control.focus({ preventScroll: true });
      statusText(data.text || 'Could not confirm template removal. The template is still available.', true); return;
    }
    if (data.kind === 'error' && data.command === 'deleteTaskTemplate' && pendingTaskTemplateDeleteId) {
      const focus = pendingTaskTemplateDeleteFocus; pendingTaskTemplateDeleteId = ''; pendingTaskTemplateDeleteFocus = null;
      const control = $('delete-task-template'); control.textContent = 'Remove template'; control.removeAttribute('aria-busy'); control.removeAttribute('aria-label'); fillTaskTemplates();
      if (focus?.isConnected) focus.focus({ preventScroll: true }); else control.focus({ preventScroll: true });
      statusText(data.text || 'Could not remove the template. It is still available.', true); return;
    }
    if (data.kind === 'taskDeleteConfirmation' && pendingTaskDeleteRequestId === data.requestId) {
      const id = pendingTaskDeleteId; pendingTaskDeleteRequestId = '';
      if (data.confirmed === true && id) {
        pendingTaskDeleteRequestFocus = null;
        for (const control of document.querySelectorAll('[data-task-delete], .task-queue-actions .danger')) if (control.dataset.taskId === id || control.closest?.('[data-task-id]')?.dataset.taskId === id) { const title = state.tasks.find((task) => task.id === id)?.title || 'task'; control.textContent = 'Deleting…'; control.title = `Deleting ${title} from the board.`; control.setAttribute('aria-label', `Deleting ${title}`); control.setAttribute('aria-description', control.title); }
        statusText('Deleting task from the board…'); post('deleteTask', { id });
      } else {
        const snapshot = pendingTaskDeleteFocus, requestFocus = pendingTaskDeleteRequestFocus;
        pendingTaskDeleteId = ''; pendingTaskDeleteFocus = null; pendingTaskDeleteRequestFocus = null;
        if (taskView === 'queue') renderTaskQueue(); else renderKanban();
        if (requestFocus?.isConnected) requestFocus.focus({ preventScroll: true }); else restoreTaskDeleteFocus(snapshot, false);
        statusText('Task deletion canceled.');
      }
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmDeleteTask' && pendingTaskDeleteRequestId === data.requestId) {
      const snapshot = pendingTaskDeleteFocus, requestFocus = pendingTaskDeleteRequestFocus;
      pendingTaskDeleteRequestId = ''; pendingTaskDeleteId = ''; pendingTaskDeleteFocus = null; pendingTaskDeleteRequestFocus = null;
      if (taskView === 'queue') renderTaskQueue(); else renderKanban();
      if (requestFocus?.isConnected) requestFocus.focus({ preventScroll: true }); else restoreTaskDeleteFocus(snapshot, false);
      statusText(data.text || 'Could not confirm task deletion. The task remains on the board.', true); return;
    }
    if (data.kind === 'taskEditorCloseConfirmed' && pendingEditorDiscard?.requestId === data.requestId) {
      const request = pendingEditorDiscard; pendingEditorDiscard = null;
      if (data.confirmed === true) {
        if (request.hasEditorDraft && pendingTaskAction) { statusText('Task settings are still saving. Your edits were kept in the editor.'); request.focusTarget?.focus?.(); return; }
        if (request.hasEditorDraft) clearEditorDraft();
        if (request.clearGraph) clearGraphDraft();
        request.onConfirm();
      } else {
        statusText(request.hasEditorDraft ? editingGlobalTemplate ? 'Template edits were kept open.' : 'Task edits were kept open. Save them or continue editing.' : 'Bulk configuration edits were kept.');
        request.focusTarget?.focus?.();
      }
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmTaskEditorClose' && pendingEditorDiscard?.requestId === data.requestId) {
      const request = pendingEditorDiscard; pendingEditorDiscard = null;
      statusText(data.text || 'Discard confirmation was unavailable. Your edits are still open.', true);
      request.focusTarget?.focus?.(); return;
    }
    if (data.kind === 'taskEditorCloseConfirmed' && data.requestId === taskDialogCloseRequestId) {
      taskDialogCloseRequestId = ''; closeTaskDialog.disabled = false;
      if (data.confirmed === true && !pendingTaskAction) { clearEditorDraft(); taskConfigDialog.close(); }
      else statusText(data.confirmed === true ? 'Task settings are still saving. The editor remains open.' : editingGlobalTemplate ? 'Template edits were kept open.' : 'Task edits were kept open. Save them or continue editing.');
      return;
    }
    if (data.kind === 'error' && data.command === 'confirmTaskEditorClose' && data.requestId === taskDialogCloseRequestId) {
      taskDialogCloseRequestId = ''; closeTaskDialog.disabled = false;
      statusText(data.text || 'Close confirmation was unavailable. Your edits are still open.', true); return;
    }
    if (data.kind === 'quickTaskDiscardConfirmed' && data.requestId === quickTaskDiscardRequestId) { settleQuickTaskDiscard(data.confirmed === true); return; }
    if (data.kind === 'error' && data.command === 'confirmDiscardQuickTask' && data.requestId === quickTaskDiscardRequestId) {
      quickTaskDiscardRequestId = ''; $('wizard-close').disabled = false; $('wizard-save').disabled = false;
      statusText(data.text || 'Discard confirmation was unavailable. Your quick-task draft is still open.', true); return;
    }
    if (data.kind === 'error' && pendingTaskAction && data.command === pendingTaskAction) finishTaskEditorAction(pendingTaskAction, true);
    if (data.kind === 'fleetInboxResult') {
      renderFleet();
      const feedback = $('fleet-action-status');
      feedback.dataset.state = data.outcome === 'saved' ? 'success' : 'cancelled';
      const subject = data.messageKind === 'status_request' ? 'Status request' : 'Handoff';
      feedback.textContent = data.outcome === 'cancelled'
        ? data.wasUncertain ? 'No change made; delivery remains uncertain.' : 'No inbox changes made.'
        : data.status === 'dismissed' ? `${subject} dismissed in ${data.workspace}. The task was not started.`
            : data.wasUncertain ? `Retry confirmed for the next explicit run in ${data.workspace}. The task was not started; run it explicitly when ready.`
            : `${subject} accepted for the next explicit run in ${data.workspace}. The task was not started.`;
      const card = [...$('fleet-tasks').querySelectorAll('[data-fleet-task-id]')].find((item) => item.dataset.fleetTaskId === data.id && item.dataset.workspaceRoot === data.workspaceRoot);
      if (card) card.focus();
      else { feedback.tabIndex = -1; feedback.focus(); }
      return;
    }
    if (data.kind === 'kanbanViewsImported' && Array.isArray(data.views)) {
      const merged = [...kanbanSavedViews];
      for (const view of data.views) {
        const index = merged.findIndex((item) => item.name.toLowerCase() === view.name.toLowerCase());
        if (index < 0) merged.push(view); else merged[index] = view;
      }
      if (merged.length > 12) { statusText('Import would exceed the 12 saved view limit. Delete a view and try again.', true); return; }
      kanbanSavedViews = merged; kanbanActiveView = ''; saveKanbanView(); renderKanban();
      statusText(`Imported ${data.views.length} Kanban view${data.views.length === 1 ? '' : 's'}; matching names were updated.`); return;
    }
    if (data.kind === 'fleetViewsImported' && Array.isArray(data.views)) {
      let updated = 0, unmatched = 0, overLimit = 0;
      for (const portable of data.views) {
        let agent = '';
        if (portable.agent) {
          const matches = new Set(state.fleet.filter((task) => task.agentName === portable.agent.name && task.workspace === portable.agent.workspace).map(fleetAgentKey));
          if (matches.size !== 1) { unmatched++; continue; }
          agent = [...matches][0];
        }
        const view = { name: portable.name, filter: portable.filter, search: portable.search, agent,
          agentName: portable.agent?.name || '', workspace: portable.agent?.workspace || '' };
        const index = fleetSavedViews.findIndex((item) => item.name.toLowerCase() === view.name.toLowerCase());
        if (index >= 0) fleetSavedViews[index] = view;
        else if (fleetSavedViews.length < 12) fleetSavedViews.push(view);
        else { overLimit++; continue; }
        updated++;
      }
      state.fleetActiveView = ''; saveFleetView(); renderFleet();
      $('fleet-action-status').textContent = `Imported ${updated} Fleet view${updated === 1 ? '' : 's'}${unmatched ? `; ${unmatched} agent-scoped view${unmatched === 1 ? ' was' : 's were'} skipped because the agent could not be matched by name and project` : ''}${overLimit ? `; ${overLimit} view${overLimit === 1 ? ' was' : 's were'} skipped because the 12-view limit was reached` : ''}.`;
      return;
    }
    if (data.kind === 'sessionMetadata') { sessionHeading.replaceChildren(); if (data.name) { const name = document.createElement('strong'); name.textContent = data.name; sessionHeading.append(name); } if (data.description) { const description = document.createElement('span'); description.textContent = data.description; sessionHeading.append(description); } return; }
    if (data.kind === 'fullscreenChanged') { multiplexerFullscreen = data.enabled === true; $('toggle-fullscreen').textContent = multiplexerFullscreen ? 'Exit full screen' : 'Full screen'; return; }
    if (data.kind === 'globalTaskTemplateSaved') { if (editingGlobalTemplate?.id === data.id) { clearEditorDraft(); editingGlobalTemplate = null; templateEditBanner.hidden = true; taskConfigDialog.removeAttribute('data-editing-template'); taskDialogTitle.textContent = 'Task configuration'; $('save-task').textContent = 'Save task'; taskConfigDialog.close(); } finishTaskEditorAction('updateTaskTemplate', true); statusText(`Saved global task template “${data.name}”. Existing tasks were not changed.`); return; }
    if (data.kind === 'resetWorkspace') {
      const root = data.workspaceRoot || state.workspaceRoot || '';
      delete kanbanTaskOrderByWorkspace[root];
      kanbanWorkspaceRoot = root;
      kanbanFilter = 'all'; kanbanPriorityFilter = 'all'; kanbanDueFilter = 'all'; kanbanLabelFilter = ''; kanbanAgentFilter = ''; kanbanRoleFilter = ''; kanbanGroupBy = 'status'; kanbanSearch = '';
      kanbanCollapsedLanes = []; kanbanCollapsedTasks.clear(); kanbanSavedViews = []; kanbanActiveView = '';
      taskView = 'kanban'; state.fleetActiveView = ''; fleetSavedViews = []; outputBuffers.clear(); outputPanelOpen.clear(); pendingOutputIds.clear();
      clearKanbanNarrowing(); saveTaskView(); saveKanbanView(); return;
    }
    if (data.kind === 'multiplexerState') {
      const deletedTemplateId = pendingTaskTemplateDeleteId && Array.isArray(data.taskTemplates) && !data.taskTemplates.some((template) => template.id === pendingTaskTemplateDeleteId) ? pendingTaskTemplateDeleteId : '';
      const queuedTask = pendingTaskQueueId && data.tasks?.find((task) => task.id === pendingTaskQueueId && task.status === 'queued');
      const deletedTask = pendingTaskDeleteId && Array.isArray(data.tasks) && !data.tasks.some((task) => task.id === pendingTaskDeleteId)
        ? state.tasks.find((task) => task.id === pendingTaskDeleteId)
        : null;
      const approvedReviewTask = pendingTaskReviewAction?.command === 'approveTaskResult'
        ? data.tasks?.find((task) => task.id === pendingTaskReviewAction.id && task.status === 'completed' && state.tasks.some((previous) => previous.id === task.id && previous.status === 'review'))
        : null;
      if (pendingQueueAction && (data.queueActive || data.activeTaskId || data.launchingTaskId || data.activeTaskIds?.length)) pendingQueueAction = '';
      if (pendingQueueStop && data.queueActive === false) pendingQueueStop = false;
      if (pendingTaskRunId && (data.launchingTaskId === pendingTaskRunId || data.activeTaskId === pendingTaskRunId || data.tasks?.some((task) => task.id === pendingTaskRunId && task.status === 'running'))) pendingTaskRunId = '';
      if (pendingTaskQueueId && data.tasks?.some((task) => task.id === pendingTaskQueueId && !['draft', 'failed', 'interrupted'].includes(task.status))) pendingTaskQueueId = '';
      if (pendingTaskReviewAction && (data.launchingTaskId === pendingTaskReviewAction.id || data.activeTaskId === pendingTaskReviewAction.id || data.tasks?.some((task) => task.id === pendingTaskReviewAction.id && (task.status !== 'review' || task.archived)))) pendingTaskReviewAction = null;
      if (pendingTaskControl && data.tasks?.some((task) => task.id === pendingTaskControl.id && task.status !== 'running')) pendingTaskControl = null;
      if (pendingTaskRecoveryId && (data.recoveringTaskIds || []).includes(pendingTaskRecoveryId)) pendingTaskRecoveryId = '';
      if (pendingTaskDeleteId && Array.isArray(data.tasks) && !data.tasks.some((task) => task.id === pendingTaskDeleteId)) pendingTaskDeleteId = '';
      const previousWorkspaceRoot = state.workspaceRoot;
      Object.assign(state, data); state.tasks = Array.isArray(data.tasks) ? data.tasks : []; state.fleetCoverageStale = false;
      state.evaluations = data.evaluations && typeof data.evaluations === 'object' ? data.evaluations : { suites: [], runs: [] };
      if (typeof data.workspaceRoot === 'string' && data.workspaceRoot !== kanbanWorkspaceRoot) {
        clearKanbanNarrowing();
        kanbanWorkspaceRoot = data.workspaceRoot;
        saveKanbanView();
      }
      state.multiAgentRoles = Array.isArray(data.multiAgentRoles) ? data.multiAgentRoles : [];
      state.taskTemplates = Array.isArray(data.taskTemplates) ? data.taskTemplates : []; state.taskTemplateError = typeof data.taskTemplateError === 'string' ? data.taskTemplateError : '';
      if (deletedTemplateId) { pendingTaskTemplateDeleteId = ''; pendingTaskTemplateDeleteFocus = null; }
      if (previousWorkspaceRoot && state.workspaceRoot && previousWorkspaceRoot !== state.workspaceRoot) { clearEditorDraft(); clearGraphDraft(); outputBuffers.clear(); outputPanelOpen.clear(); pendingOutputIds.clear(); state.taskFollowups = {}; state.teamPlan = null; state.teamPlanId = ''; state.teamPlanAgents = []; state.teamPlanDraftDirty = false; $('team-plan-preview').replaceChildren(); $('team-plan-model').textContent = ''; $('team-plan-status').textContent = ''; state.followupIndex = -1; state.followupAccepted = false; state.followupPreview = false; state.followupOriginalGoal = ''; }
      for (const task of state.tasks) if (task.outputTail) outputBuffers.set(task.id, boundedOutputTail(task.outputTail, 12000));
      const taskIds = new Set(state.tasks.map((task) => task.id));
      for (const id of outputBuffers.keys()) if (!taskIds.has(id)) { outputBuffers.delete(id); outputPanelOpen.delete(id); pendingOutputIds.delete(id); }
      state.selectedTaskIds = (state.selectedTaskIds || []).filter((id) => state.tasks.some((task) => task.id === id && !task.archived));
      const preserveRemovedTaskDraft = state.editorDraftDirty && state.editorDraftTaskId && !state.tasks.some((task) => task.id === state.editorDraftTaskId);
      if (preserveRemovedTaskDraft) state.selectedId = state.editorDraftTaskId;
      else if (!state.selectedId || !state.tasks.some((task) => task.id === state.selectedId)) state.selectedId = state.tasks[0]?.id || '';
      if (state.editorDraftDirty) taskDialogDirty.textContent = preserveRemovedTaskDraft ? 'Task removed · unsaved changes' : 'Unsaved changes';
      refreshTeamPlanAgentChoices();
      refreshTeamPlanDelegationRoles();
      render();
      evaluationUI?.render(state);
      if (deletedTemplateId) $('task-template')?.focus({ preventScroll: true });
      if (pendingTaskDeleteFocus && !taskIds.has(pendingTaskDeleteFocus.id)) {
        const focusSnapshot = pendingTaskDeleteFocus; pendingTaskDeleteFocus = null;
        restoreTaskDeleteFocus(focusSnapshot, true);
      }
      if (preserveRemovedTaskDraft) statusText('The task you were editing was removed from the board. Its unsaved form is preserved, but Save cannot update a removed task.', true);
      else if (deletedTask) statusText(`Deleted “${deletedTask.title}” from the task board.`);
      else if (queuedTask) statusText(`Added “${queuedTask.title}” to the queue. It will start only when you run the queue. ${taskQueueApprovalGuidance(queuedTask)}`);
      else if (approvedReviewTask) statusText(`Approved the saved result for “${approvedReviewTask.title}”.`);
      return;
    }
    if (data.kind === 'taskCommentPosted' && typeof data.id === 'string') {
      if (pendingTaskComment?.id === data.id) pendingTaskComment = null;
      renderKanban();
      const card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === data.id);
      const discussion = card?.querySelector('.kanban-task-discussion');
      if (discussion) {
        discussion.open = true;
        discussion.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
        const composer = discussion.querySelector('textarea');
        if (composer && !composer.disabled) {
          composer.value = '';
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          composer.placeholder = 'Comment saved · add another note…';
          composer.focus({ preventScroll: true });
        }
      }
      const taskTitle = state.tasks.find((task) => task.id === data.id)?.title || 'Task';
      statusText(`Comment saved to “${taskTitle}”.`);
      return;
    }
    if (data.kind === 'teamPlanPending') { state.teamPlanBusy = true; $('team-plan-status').textContent = 'Preparing the three-round planning wizard…'; updateTeamPlanControls(); return; }
    if (data.kind === 'teamSpecificationLoaded') {
      $('load-team-specification').textContent = 'From Spec Driven Specification'; updateTeamPlanControls();
      const loadedText = String(data.text || ''), goal = $('team-goal');
      if (goal.value.trim() && goal.value !== loadedText) {
        pendingTeamSpecification = { data, originalGoal: goal.value };
        pendingTeamSpecificationRequestId = `team-goal-replace-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        $('load-team-specification').disabled = true; $('load-team-specification').textContent = 'Confirming…'; $('load-team-specification').setAttribute('aria-busy', 'true');
        vscode.postMessage({ command: 'confirmReplaceTeamGoal', requestId: pendingTeamSpecificationRequestId }); return;
      }
      applyTeamSpecification(data); return;
    }
    if (data.kind === 'teamSpecificationCancelled') {
      $('load-team-specification').textContent = 'From Spec Driven Specification'; updateTeamPlanControls();
      $('team-plan-status').textContent = 'Specification loading cancelled.'; return;
    }
    if (data.kind === 'teamPlanRound') { $('team-plan-status').textContent = String(data.text || `Planning round ${data.round || ''} of ${data.total || 3}…`); return; }
    if (data.kind === 'teamPlanReady') {
      state.teamPlan = { title: String(data.title || 'Team plan'), tasks: Array.isArray(data.tasks) ? data.tasks.map((task, index) => ({ ...task, sourceIndex: index })) : [], audit: data.audit && typeof data.audit === 'object' ? data.audit : null, model: String(data.model || 'Planning model'), defaults: data.defaults && typeof data.defaults === 'object' ? data.defaults : null, templateName: String(data.templateName || '') };
      state.teamPlanId = String(data.planId || ''); state.teamPlanAgents = Array.isArray(data.agents) ? data.agents : []; state.teamPlanBusy = false; state.teamPlanDraftDirty = false;
      $('team-plan-model').textContent = `Planning model · ${state.teamPlan.model}`;
      $('team-plan-status').textContent = 'Three planning rounds are complete. Review the completeness notes, task instructions, assignments and prerequisites, then add the plan as drafts.';
      renderTeamPlan(); updateTeamPlanGlobalSummary(); return;
    }
    if (data.kind === 'teamPlanSaved') {
      state.teamPlan = null; state.teamPlanId = ''; state.teamPlanAgents = []; state.teamPlanDraftDirty = false; $('team-plan-preview').replaceChildren(); $('team-plan-model').textContent = ''; updateTeamPlanGlobalSummary();
      $('team-plan-status').textContent = `${data.count} draft tasks added. Review the dependency graph, prepare isolated worktrees as needed, then queue them when ready.`;
      updateTeamPlanControls(); statusText(`Added ${data.count} team-plan drafts. No agent was started.`); return;
    }
    if (data.kind === 'toolChoices') { state.toolChoices = Array.isArray(data.tools) ? data.tools : []; renderToolChoices(true); return; }
    if (data.kind === 'taskConfigurationSettled' && data.requestId === state.graphConfigPendingId) { const count=state.graphConfigDraftIds.length||state.selectedTaskIds.length, fields=state.graphConfigPendingFields||[];state.graphConfigPendingId='';state.graphConfigPendingFields=[];updateGraphControls();const snapshot=state.graphConfigSnapshot||{};const controls={title:'graph-title',goal:'graph-goal',priority:'graph-priority',agentId:'graph-agent',providerId:'graph-provider',modelId:'graph-model',mode:'graph-mode',edits:'graph-edits',commands:'graph-commands',reviewRequired:'graph-review-required',maxRunSeconds:'graph-timeout',verificationCommands:'graph-verification',inputSchema:'graph-input-schema',outputSchema:'graph-output-schema'};for(const field of fields){if(field==='skillNames'){for(const option of $('graph-skills').options)option.selected=(snapshot.skillNames||[]).includes(option.value);}else if(field==='toolNames'){$('graph-tools-restricted').checked=!!snapshot.toolsRestricted;for(const option of $('graph-tools').options)option.selected=(snapshot.toolNames||[]).includes(option.value);}else if(controls[field]){const control=$(controls[field]);if(control.type==='checkbox')control.checked=!!snapshot[field];else control.value=snapshot[field]??'';}}updateGraphControls();if(hasUnappliedGraphChanges()){markGraphDraftDirty();statusText(`Applied selected fields to ${count} tasks. Other edits remain unapplied.`);}else{clearGraphDraft();statusText(`Configuration applied to ${count} selected task${count===1?'':'s'}.`);}return; }
    if (data.kind === 'taskFollowups' && typeof data.id === 'string') { state.taskFollowups[data.id] = Array.isArray(data.suggestions) ? data.suggestions.slice(0, 3) : []; state.taskFollowupPendingIds = data.pending ? [...new Set([...(state.taskFollowupPendingIds || []), data.id])] : (state.taskFollowupPendingIds || []).filter(id => id !== data.id); state.followupIndex = -1; state.followupAccepted = false; state.followupPreview = false; state.followupOriginalGoal = ''; renderTasks({ renderGraph: false, updatedTaskIds: [data.id] }); statusText(data.pending ? 'Suggesting next steps from the saved task session…' : data.error ? `Next-step request failed: ${data.error}. Retry when ready.` : state.taskFollowups[data.id].length ? 'Next steps ready · focus the task prompt and press Tab to preview.' : 'No useful next step was suggested for this task.'); return; }
    if (data.kind === 'launchingTask') {
      if (data.id && data.id === pendingTaskRunId) pendingTaskRunId = '';
      if (data.id && data.id === pendingTaskReviewAction?.id) pendingTaskReviewAction = null;
      if (data.id && pendingTaskAction === 'saveAndRunTask') { const actionButton = $(pendingTaskActionFocusId); if (actionButton && pendingTaskActionButtonNodes) actionButton.replaceChildren(...pendingTaskActionButtonNodes); pendingTaskAction = ''; pendingTaskActionId = ''; pendingTaskActionFocusId = ''; pendingTaskActionButtonNodes = null; closeTaskDialog.disabled = false; restoreTaskEditorControls(); }
      state.launchingTaskId = typeof data.id === 'string' ? data.id : '';
      updateLaunchingTaskNotice();
      render();
      return;
    }
    if (data.kind === 'state') { state.running = !!data.running; state.preparing = !!data.preparing; state.pauseRequested = !!data.pauseRequested; renderTasks(); return; }
    if (data.kind === 'editTask' && data.task) {
      if ((state.editorDraftDirty || state.graphConfigDraftDirty) && acceptedEditTaskResponse !== data) {
        requestEditorDiscard(() => { acceptedEditTaskResponse = data; window.dispatchEvent(new MessageEvent('message', { data })); }, { clearGraph: true }); return;
      }
      if (acceptedEditTaskResponse === data) acceptedEditTaskResponse = null;
      const advancedTaskCreated = advancedTaskCreationPending;
      if (advancedTaskCreationPending) {
        advancedTaskCreationPending = false;
        $('open-advanced-task-config')?.removeAttribute('disabled');
        if (!state.tasks.some((task) => task.id === data.task.id)) state.tasks = [data.task, ...state.tasks];
      }
      $('setup-wizard').hidden = true; quickTaskReturnFocus = null; clearEditorDraft(); clearGraphDraft(); resetFollowupPreviewForTask(data.task.id);
      const needsBoardNavigation = data.focusTaskCard || data.focusDiscussion || data.focusDueDate || data.focusReviewResult;
      if (needsBoardNavigation && activeMultiplexerTab !== 'board') selectMultiplexerTab('board');
      const needsKanbanCard = data.focusTaskCard || data.focusDiscussion || data.focusReviewResult;
      if (needsKanbanCard && taskView !== 'kanban') { taskView = 'kanban'; saveTaskView(); }
      state.selectedId = data.task.id; render(); setForm(data.task); if (!data.focusDiscussion && !data.focusReviewResult && !data.focusTaskCard) showTaskConfiguration();
      if (data.focusTaskCard) focusTaskOnBoard(data.task.id, { openDetails: data.focusTaskDetails });
      if (advancedTaskCreated) statusText('Task draft created in Advanced setup. Save your changes when ready; it has not been queued or started.');
      if (data.focusDiscussion) {
        let card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === data.task.id);
        let filtersCleared = false;
        if (!card) {
          clearKanbanNarrowing(); saveKanbanView(); renderKanban(); filtersCleared = true;
          card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === data.task.id);
        }
        const target = data.focusDiscussion ? card?.querySelector('.kanban-task-discussion') : card?.querySelector('.kanban-result-review');
        if (target) {
          target.open = true; target.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
          const focusTarget = data.focusDiscussion ? target.querySelector('textarea') : target.querySelector('summary');
          focusTarget?.focus({ preventScroll: true });
          if (filtersCleared) statusText('Kanban filters were cleared to show the task you opened from Fleet.');
        } else {
          $('title').focus();
          statusText(data.focusDiscussion ? 'Task opened, but its discussion is unavailable in the current board.' : 'Task opened, but its result review is unavailable in the current board.', true);
        }
      } else if (data.focusReviewResult) {
        const cardSelector = taskView === 'kanban' ? '.kanban-task' : '.task-card';
        const reviewSelector = taskView === 'kanban' ? '.kanban-result-review' : '.task-result-review';
        let card = [...document.querySelectorAll(cardSelector)].find((item) => item.dataset.taskId === data.task.id);
        let filtersCleared = false;
        if (!card && taskView === 'kanban') {
          clearKanbanNarrowing(); saveKanbanView(); renderKanban(); filtersCleared = true;
          card = [...document.querySelectorAll(cardSelector)].find((item) => item.dataset.taskId === data.task.id);
        }
        const review = card?.querySelector(reviewSelector);
        if (review) {
          review.open = true; review.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
          review.querySelector('summary')?.focus({ preventScroll: true });
          if (filtersCleared) statusText('Kanban filters were cleared to show the task you opened from Fleet.');
        } else {
          $('title').focus();
          statusText('Task opened, but its result review is unavailable in the current view.', true);
        }
      } else if (data.focusDueDate) $('due-date').focus();
      else $('title').focus();
      return;
    }
    if (data.kind === 'taskSaved') {
      const matchesPendingEditorAction = ['saveTask', 'saveAndQueueTask', 'saveAndScheduleTask'].includes(pendingTaskAction) && pendingTaskActionId === data.id;
      if (matchesPendingEditorAction) { if (state.selectedId === data.id) clearEditorDraft(); finishTaskEditorAction(pendingTaskAction, true); }
      statusText(data.action === 'queued' ? 'Task changes saved and added to the queue.' : data.action === 'scheduled' ? 'Task changes saved and scheduled.' : 'Task changes saved to the project board.'); return;
    }
    if (data.kind === 'quickTaskSaved') { state.quickCreateBusy = false; $('wizard-close').disabled = false; $('wizard-save').disabled = false; state.selectedId = data.id; selectMultiplexerTab('board'); $('setup-wizard').hidden = true; quickTaskReturnFocus = null; quickTaskReturnTab = 'board'; quickTaskDraftDirty = false; const task = state.tasks.find(item => item.id === data.id); if (task) { render(); setForm(task); } focusCreatedTask(data.id); statusText(`“${data.title}” saved as a draft. It has not been queued or started.`); return; }
    if (data.kind === 'selectTasks' && Array.isArray(data.ids)) { const selectTasks = () => { clearGraphDraft(); state.selectedTaskIds = data.ids.filter((id) => typeof id === 'string'); const id = state.selectedTaskIds[0] || ''; resetFollowupPreviewForTask(id); state.selectedId = id; render(); const task = state.tasks.find((item) => item.id === state.selectedId); if (task) setForm(task); }; if (state.editorDraftDirty || state.graphConfigDraftDirty) requestEditorDiscard(selectTasks, { clearGraph: true }); else selectTasks(); return; }
    if (data.kind === 'diffReview') { renderDiffReview(data.entries); return; }
    if (data.kind === 'taskFiles') { renderTaskFiles(data); return; }
    if (data.kind === 'taskSearchResults') { renderTaskSearchResults(data); return; }
    if (data.kind === 'taskProgress' && data.task) { if (data.task.id === pendingTaskRunId && data.task.status === 'running') pendingTaskRunId = ''; if (data.task.id === pendingTaskQueueId && !['draft', 'failed', 'interrupted'].includes(data.task.status)) pendingTaskQueueId = ''; const reviewAction = pendingTaskReviewAction?.id === data.task.id ? pendingTaskReviewAction : null; const previousTask = state.tasks.find((task) => task.id === data.task.id); if (reviewAction && (data.task.status !== 'review' || data.task.archived)) pendingTaskReviewAction = null; const settledControl = settleTaskControl(data.task); const i = state.tasks.findIndex((task) => task.id === data.task.id); if (i >= 0) state.tasks[i] = data.task; if (i >= 0 && !data.task.archived) renderTasks({ renderGraph: false, updatedTaskIds: [data.task.id, ...state.tasks.filter((task) => !task.archived && task.dependsOn?.includes(data.task.id)).map((task) => task.id)] }); else if (settledControl || !data.task.archived) renderTasks(); evaluationUI?.render(state); if (reviewAction?.command === 'approveTaskResult' && previousTask?.status === 'review' && data.task.status === 'completed') statusText(`Approved the saved result for “${data.task.title}”.`); updateTaskGraphProgress(data.task); return; }
    if (data.kind === 'fleetProgress' && data.item) {
      state.fleetCoverageStale = true;
      const i = state.fleet.findIndex((item) => item.id === data.item.id && item.workspaceRoot === data.item.workspaceRoot);
      if (i >= 0) state.fleet[i] = { ...state.fleet[i], ...data.item }; else state.fleet.push(data.item);
      state.fleet.sort(compareFleetTasks);
      const returnTarget = state.fleetReturnTask && state.fleet.find((item) => item.id === state.fleetReturnTask.id && item.workspaceRoot === state.fleetReturnTask.workspaceRoot);
      if (state.fleet.length > 500) {
        const attention = state.fleet.filter(needsHumanAttention);
        const ordinary = state.fleet.filter((item) => !needsHumanAttention(item));
        const limit = Math.max(0, 500 - attention.length);
        state.fleet = [...attention, ...ordinary.slice(0, limit)];
        if (returnTarget && !state.fleet.some((item) => item.id === returnTarget.id && item.workspaceRoot === returnTarget.workspaceRoot)) state.fleet.push(returnTarget);
      }
      renderFleet(); return;
    }
    if (data.kind === 'agentEvent') { statusText((data.event?.kind || 'Agent') + (data.event?.text ? ' · ' + data.event.text : '')); return; }
    if (data.kind === 'cliOutput') {
      const text = boundedOutputTail(data.event?.text || '', 16000);
      const buffer = typeof data.outputTail === 'string' ? boundedOutputTail(data.outputTail, 12000) : boundedOutputTail((outputBuffers.get(data.id) || '') + text, 12000);
      outputBuffers.set(data.id, buffer);
      const task = state.tasks.find((item) => item.id === data.id); if (task) task.outputTail = buffer;
      scheduleTaskOutput(data.id);
      return;
    }
    if (data.kind === 'resolutionBoardProgress' && data.resolutionBoard) {
      const task = state.tasks.find(item => item.id === data.id);
      if (task) task.resolutionBoard = data.resolutionBoard;
      renderKanban(); return;
    }
    if (data.kind === 'taskResolutionSuggestionSettled') { resetResolutionButtons(); return; }
    if (data.kind === 'taskRecoverySettled') {
      if (pendingTaskRecoveryId === data.id) pendingTaskRecoveryId = '';
      const task = state.tasks.find(item => item.id === data.id);
      if (task && data.resolutionBoard) task.resolutionBoard = data.resolutionBoard;
      render(); statusText(data.text || 'Resolution Board finished.', data.status === 'failed'); return;
    }
    if (data.kind === 'taskStatusMoveSettled' && pendingTaskMove?.id === data.id) {
      const pending = pendingTaskMove; pendingTaskMove = null; renderTasks();
      const card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === data.id);
      if (pending.restoreFocus && card) card.focus({ preventScroll: true });
      statusText(data.cancelled
        ? `Move cancelled. “${data.title || 'Task'}” remains ${data.status}.`
        : `Moved “${data.title || 'Task'}” from ${data.fromStatus || 'its previous state'} to ${data.status}.`);
      return;
    }
    if (data.kind === 'taskQueueActionSettled' && pendingTaskQueueId === data.id && data.command === 'queueTask') { pendingTaskQueueId = ''; renderTasks(); return; }
    if (data.kind === 'taskWorktreeActionSettled' && pendingTaskWorktreeAction?.id === data.id && pendingTaskWorktreeAction.command === data.command) {
      const { restoreFocus } = pendingTaskWorktreeAction; pendingTaskWorktreeAction = null; renderTasks();
      restoreWorktreeActionFocus(data.id, data.command, restoreFocus);
      return;
    }
    if (data.kind === 'taskMessageActionSettled' && pendingTaskMessageAction?.id === data.id && pendingTaskMessageAction.kind === data.messageKind) { pendingTaskMessageAction = null; renderTasks(); return; }
    if (data.kind === 'error' && pendingTaskDeleteId && data.command === 'deleteTask') {
      const focusSnapshot = pendingTaskDeleteFocus; pendingTaskDeleteFocus = null; pendingTaskDeleteId = '';
      if (taskView === 'queue') renderTaskQueue(); else renderKanban();
      restoreTaskDeleteFocus(focusSnapshot, false);
    }
    if (data.kind === 'error' && pendingTaskWorktreeAction && data.command === pendingTaskWorktreeAction.command) {
      const action = pendingTaskWorktreeAction; pendingTaskWorktreeAction = null; renderTasks();
      restoreWorktreeActionFocus(action.id, action.command, action.restoreFocus);
    }
    if (data.kind === 'taskReviewActionSettled' && pendingTaskReviewAction?.id === data.id && pendingTaskReviewAction.command === data.command) { pendingTaskReviewAction = null; renderTasks(); return; }
    if (data.kind === 'error' && pendingTaskMove && ['moveTaskStatus', 'completeTaskManually'].includes(data.command)) { pendingTaskMove = null; renderTasks(); }
    if (data.kind === 'error' && pendingTaskQueueId && data.command === 'queueTask') { pendingTaskQueueId = ''; renderTasks(); }
    if (data.kind === 'error' && data.command === 'autoResolveTask' && pendingTaskRecoveryId) { pendingTaskRecoveryId = ''; renderKanban(); }
    if (data.kind === 'error' && pendingTaskWorktreeAction && data.command === pendingTaskWorktreeAction.command) { pendingTaskWorktreeAction = null; renderTasks(); }
    if (data.kind === 'error' && pendingTaskMessageAction && data.command === 'sendHumanTaskMessage') { pendingTaskMessageAction = null; renderTasks(); }
    if (data.kind === 'error' && pendingTaskReviewAction && data.command === pendingTaskReviewAction.command) { pendingTaskReviewAction = null; renderTasks(); }
    if (data.kind === 'error' && pendingTaskRunId && data.command === 'runTask') { pendingTaskRunId = ''; renderTasks(); }
    if (data.kind === 'error' && pendingTaskControl && data.command === pendingTaskControl.command) { pendingTaskControl = null; renderTasks(); }
    if (data.kind === 'error' && pendingQueueStop && data.command === 'stopQueue') { pendingQueueStop = false; render(); }
    if (data.kind === 'error' && pendingQueueAction && ['queueAllPendingAndRun', 'runQueue'].includes(data.command)) { pendingQueueAction = ''; render(); }
    if (data.kind === 'error' && data.command === 'searchTaskFiles' && data.requestId === taskFileSearchRequestId) { taskFileSearchRequestId = ''; $('task-file-search-status').textContent = `${data.text || 'Task file search failed.'} Search again to retry.`; }
    if (data.kind === 'error') { if (data.command === 'reviewTaskDiffs') { diffReviewPending = false; $('diff-review-status').textContent = data.text || 'Could not load task changes. Try again.'; } if (data.command === 'newTask') { advancedTaskCreationPending = false; $('open-advanced-task-config')?.removeAttribute('disabled'); } if (data.command === 'suggestTaskResolution') resetResolutionButtons(); if (data.command === 'loadTeamSpecification') { $('load-team-specification').textContent = 'From Spec Driven Specification'; updateTeamPlanControls(); $('team-plan-status').textContent = data.text || 'Could not load the specification file.'; } if (data.command === 'updateFleetInboxMessage') { renderFleet(); const feedback = $('fleet-action-status'); feedback.dataset.state = 'error'; feedback.textContent = `Inbox decision failed: ${data.text || 'Refresh Fleet and try again.'}`; feedback.tabIndex = -1; feedback.focus(); } if (data.command === 'postTaskComment' && pendingTaskComment) { const draft = pendingTaskComment; pendingTaskComment = null; renderKanban(); const card = [...document.querySelectorAll('.kanban-task')].find((item) => item.dataset.taskId === draft.id); const discussion = card?.querySelector('.kanban-task-discussion'); const input = discussion?.querySelector('textarea'); if (discussion) discussion.open = true; if (input) { input.value = draft.text; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); } } if (data.command === 'createTaskFromTemplate') { $('quick-template-use').disabled = false; } if (data.command === 'createQuickTask') { state.quickCreateBusy = false; $('wizard-save').disabled = false; $('wizard-save').textContent = 'Save task draft'; $('wizard-close').disabled = false; $('quick-goal').focus(); } if (['createTeamPlan', 'saveTeamPlan'].includes(data.command) || state.teamPlanBusy) { state.teamPlanBusy = false; $('team-plan-status').textContent = data.text || 'The team plan could not be completed.'; updateTeamPlanControls(); } if (data.requestId === state.graphConfigPendingId) { state.graphConfigPendingId = ''; state.graphConfigPendingFields = []; if (!state.graphConfigDraftDirty) markGraphDraftDirty(); updateGraphControls(); } statusText(data.text || 'Multiplexer operation failed.', true); return; }
    if (data.kind === 'factoryWorkflowSettled') { const button = $('open-factory-workflow'); button.disabled = false; button.textContent = 'Spec-to-PR factory'; return; }
    if (data.kind === 'status') statusText(data.text || '');
    if (data.kind === 'refreshProgress') {
      const button = $('refresh');
      button.disabled = data.active === true;
      button.textContent = data.active === true ? 'Refreshing…' : 'Refresh';
      if (data.text) statusText(data.text, data.error === true);
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.isComposing || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'enter' || $('run-task').disabled) return;
    const target = event.target;
    const isEditing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const inTaskEditor = taskConfigDialog.open && taskConfigDialog.dataset.editingTemplate !== 'true' && target instanceof Node && taskConfigDialog.contains(target);
    if (isEditing && !inTaskEditor) return;
    event.preventDefault(); $('run-task').click();
  });
  post('ready');
})();
