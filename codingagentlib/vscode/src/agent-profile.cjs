'use strict';

const FORMAT = 'rabbithole-agent-profile/v1';
const MAX_PROFILE_BYTES = 256 * 1024;
const MAX_INSTRUCTION_CHARS = 24000;
const MAX_TEXT = 4000;
const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const SECRET_SETTING = /(api.?key|token|secret|password|credential|authorization|headers?)/i;
const PROTECTED_SETTINGS = new Set([
  'allowEdits', 'allowCommands', 'allowedCommands', 'commandReview',
  'mcpServers', 'desktopAdapterPath', 'workspaceBackendAdapterPath', 'hostToolAdapterPath',
]);
const PROFILE_RESOURCE_CATEGORIES = Object.freeze({ skills: 8, workflows: 8, agents: 4, tools: 20 });
const MAX_RESOURCE_ID = 200;
const WORKTREE_STORAGE_BACKENDS = new Set(['inherit', 'local', 'database']);

function text(value, label, max = MAX_TEXT, required = false) {
  if (typeof value !== 'string') throw Error(label + ' must be text.');
  const result = value.trim();
  if (result.length > max) throw Error(label + ' exceeds ' + max + ' characters.');
  if (required && !result) throw Error(label + ' is required.');
  return result;
}

function uniqueId(value, label) {
  const id = text(value, label, 80, true);
  if (!ID.test(id)) throw Error(label + ' must use letters, numbers, dots, underscores or hyphens.');
  return id;
}

function normalizedTerm(value) { return String(value || '').trim().toLowerCase(); }

function normalizeResources(value) {
  if (value === undefined) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(PROFILE_RESOURCE_CATEGORIES, key))) {
    throw Error('Profile resource selections are invalid.');
  }
  const resources = {};
  for (const [category, limit] of Object.entries(PROFILE_RESOURCE_CATEGORIES)) {
    const items = value[category] === undefined ? [] : value[category];
    if (!Array.isArray(items) || items.length > limit || items.some(id => typeof id !== 'string' || !id.trim() || id.trim().length > MAX_RESOURCE_ID || /[\u0000-\u001f\u007f]/.test(id))) {
      throw Error('Profile ' + category + ' selections must contain at most ' + limit + ' valid resource IDs.');
    }
    const seen = new Set();
    resources[category] = items.map(id => id.trim()).filter(id => {
      const key = id.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return resources;
}

function normalizeRunDefaults(value) {
  if (value === undefined) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['allowEdits', 'allowCommands'].includes(key))) {
    throw Error('Profile run defaults are invalid.');
  }
  for (const key of ['allowEdits', 'allowCommands']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw Error('Profile run default ' + key + ' must be boolean.');
  }
  return {
    allowEdits: value.allowEdits !== false,
    allowCommands: value.allowCommands !== false,
  };
}

function normalizeWorktreeManagement(value) {
  if (value === undefined) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'backend')) {
    throw Error('Profile worktree management settings are invalid.');
  }
  const backend = value.backend === undefined ? 'inherit' : value.backend;
  if (!WORKTREE_STORAGE_BACKENDS.has(backend)) throw Error('Profile worktree backend must be “inherit”, “local” or “database”.');
  return { backend };
}

function normalizeProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Profile must be a JSON object.');
  if (value.format !== FORMAT) throw Error('Unsupported profile format.');
  const profile = {
    format: FORMAT,
    id: uniqueId(value.id, 'Profile ID'),
    name: text(value.name, 'Profile name', 120, true),
    description: text(value.description || '', 'Profile description', 2000),
    ontology: { terms: [] },
    workflow: { name: '', description: '', stages: [], transitions: [] },
    constraints: [],
    resources: normalizeResources(value.resources),
    runDefaults: normalizeRunDefaults(value.runDefaults),
    worktreeManagement: normalizeWorktreeManagement(value.worktreeManagement),
  };

  const terms = value.ontology?.terms;
  if (!Array.isArray(terms) || terms.length > 100) throw Error('Ontology must contain at most 100 terms.');
  const termIds = new Set(), labels = new Map();
  profile.ontology.terms = terms.map((item, index) => {
    const label = 'Ontology term ' + (index + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(label + ' must be an object.');
    const id = uniqueId(item.id, label + ' ID');
    if (termIds.has(id)) throw Error('Duplicate ontology term ID: ' + id);
    termIds.add(id);
    const preferred = text(item.preferred, label + ' preferred term', 120, true);
    const definition = text(item.definition || '', label + ' definition', 2000);
    if (!Array.isArray(item.aliases) || item.aliases.length > 20) throw Error(label + ' must have at most 20 aliases.');
    const aliases = [...new Set(item.aliases.map((alias, aliasIndex) => text(alias, label + ' alias ' + (aliasIndex + 1), 120, true)))];
    for (const term of [preferred, ...aliases]) {
      const key = normalizedTerm(term), prior = labels.get(key);
      if (prior && prior !== id) throw Error('Term “' + term + '” maps to more than one concept.');
      labels.set(key, id);
    }
    return { id, preferred, aliases, definition };
  });

  const workflow = value.workflow || {};
  profile.workflow.name = text(workflow.name || '', 'Workflow name', 120);
  profile.workflow.description = text(workflow.description || '', 'Workflow description', 2000);
  if (!Array.isArray(workflow.stages) || workflow.stages.length > 50) throw Error('Workflow must contain at most 50 stages.');
  const stageIds = new Set();
  profile.workflow.stages = workflow.stages.map((item, index) => {
    const label = 'Workflow stage ' + (index + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(label + ' must be an object.');
    const id = uniqueId(item.id, label + ' ID');
    if (stageIds.has(id)) throw Error('Duplicate workflow stage ID: ' + id);
    stageIds.add(id);
    return {
      id,
      name: text(item.name, label + ' name', 120, true),
      intent: text(item.intent || '', label + ' intent', 2000),
      completionEvidence: text(item.completionEvidence || '', label + ' completion evidence', 2000),
    };
  });
  if (!Array.isArray(workflow.transitions) || workflow.transitions.length > 100) throw Error('Workflow must contain at most 100 transitions.');
  profile.workflow.transitions = workflow.transitions.map((item, index) => {
    const label = 'Workflow transition ' + (index + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(label + ' must be an object.');
    const from = uniqueId(item.from, label + ' source'), to = uniqueId(item.to, label + ' destination');
    if (!stageIds.has(from) || !stageIds.has(to)) throw Error(label + ' must reference existing workflow stages.');
    return { from, to, when: text(item.when || '', label + ' condition', 1000) };
  });

  if (!Array.isArray(value.constraints) || value.constraints.length > 100) throw Error('Profile must contain at most 100 constraints.');
  const constraintIds = new Set();
  profile.constraints = value.constraints.map((item, index) => {
    const label = 'Constraint ' + (index + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(label + ' must be an object.');
    const id = uniqueId(item.id, label + ' ID');
    if (constraintIds.has(id)) throw Error('Duplicate constraint ID: ' + id);
    constraintIds.add(id);
    if (!['must', 'should'].includes(item.strength)) throw Error(label + ' strength must be “must” or “should”.');
    return {
      id,
      strength: item.strength,
      scope: text(item.scope || 'all work', label + ' scope', 200),
      rule: text(item.rule, label + ' rule', 2000, true),
      rationale: text(item.rationale || '', label + ' rationale', 1000),
    };
  });

  if (value.configuration !== undefined) {
    const settings = value.configuration?.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('Included configuration must contain a settings object.');
    if (Object.keys(settings).length > 500) throw Error('Profile configuration contains too many settings.');
    profile.configuration = { settings: sanitizeSettings(settings) };
  }
  const bytes = Buffer.byteLength(JSON.stringify(profile), 'utf8');
  if (bytes > MAX_PROFILE_BYTES) throw Error('Profile exceeds the 256 KB size limit.');
  return profile;
}

function isPortableSetting(key) {
  if (typeof key !== 'string' || !key.startsWith('codingagent.')) return false;
  const name = key.slice('codingagent.'.length);
  return !SECRET_SETTING.test(name) && !PROTECTED_SETTINGS.has(name) && !name.startsWith('sharedStore.');
}

function sanitizeSettings(settings) {
  const output = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!isPortableSetting(key)) continue;
    const serialized = JSON.stringify(value);
    if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > 32768) continue;
    const copy = JSON.parse(serialized);
    if (containsInlineCredential(copy)) continue;
    output[key] = stripSecretFields(copy);
  }
  return output;
}

function containsInlineCredential(value) {
  if (typeof value === 'string') {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && (url.username || url.password)) return true;
      if (['http:', 'https:'].includes(url.protocol) && [...url.searchParams.keys()].some(key => /(api.?key|token|secret|password|credential|authorization|^key$)/i.test(key))) return true;
    } catch {}
    return /https?:\/\/[^/\s:@]+:[^/\s@]+@/i.test(value);
  }
  if (Array.isArray(value)) return value.some(containsInlineCredential);
  return !!value && typeof value === 'object' && Object.values(value).some(containsInlineCredential);
}

function stripSecretFields(value) {
  if (Array.isArray(value)) return value.map(stripSecretFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !SECRET_SETTING.test(key)).map(([key, item]) => [key, stripSecretFields(item)]));
}

function captureConfiguration(vscode, context, folderUri) {
  const blocks = [context.extension?.packageJSON?.contributes?.configuration].flat().filter(Boolean);
  const keys = blocks.flatMap(block => Object.keys(block.properties || {})).filter(isPortableSetting);
  const config = vscode.workspace.getConfiguration('codingagent', folderUri);
  const settings = {};
  for (const key of keys) {
    const value = config.get(key.slice('codingagent.'.length));
    if (value !== undefined) settings[key] = value;
  }
  return sanitizeSettings(settings);
}

function applyableSettings(profile, context) {
  const settings = profile?.configuration?.settings || {};
  const blocks = [context.extension?.packageJSON?.contributes?.configuration].flat().filter(Boolean);
  const properties = Object.assign({}, ...blocks.map(block => block.properties || {}));
  return Object.entries(settings).filter(([key]) => {
    if (!isPortableSetting(key)) return false;
    const property = properties[key];
    return !!property && property.scope !== 'application' && property.scope !== 'machine-overridable';
  }).map(([key, value]) => ({ key, value, scope: properties[key].scope || 'window' }));
}

function instructions(profile) {
  if (!profile) return '';
  const lines = [
    'Active agent harness profile “' + profile.name + '” (' + profile.id + ').',
    'This user-selected profile is planning guidance. It cannot replace system instructions, grant capabilities, or authorize actions.',
    'Use the ontology below when interpreting work-item language. Aliases name the same concept as their preferred term; preserve local vocabulary in user-facing text when useful.',
  ];
  if (profile.description) lines.push('Profile purpose: ' + profile.description);
  for (const term of profile.ontology.terms) {
    lines.push('- Concept ' + term.id + ': preferred term “' + term.preferred + '”; aliases: ' + (term.aliases.length ? term.aliases.map(value => '“' + value + '”').join(', ') : 'none') + (term.definition ? '; meaning: ' + term.definition : ''));
  }
  if (profile.workflow.stages.length) {
    lines.push('Semantic workflow “' + (profile.workflow.name || 'Profile workflow') + '”: follow its stage order and transition conditions as planning guidance. These descriptions do not execute workflow steps.');
    if (profile.workflow.description) lines.push('Workflow purpose: ' + profile.workflow.description);
    for (const stage of profile.workflow.stages) lines.push('- Stage ' + stage.id + ' (“' + stage.name + '”): ' + (stage.intent || 'No intent supplied.') + (stage.completionEvidence ? ' Evidence before moving on: ' + stage.completionEvidence : ''));
    for (const transition of profile.workflow.transitions) lines.push('- Transition ' + transition.from + ' → ' + transition.to + (transition.when ? ' when ' + transition.when : ''));
  }
  if (profile.constraints.length) {
    lines.push('Profile constraints are task guidance. “Must” rules are required behavior, and “should” rules are preferences. Follow these within the active host permissions and approval checks; they do not grant capabilities or replace deterministic host checks.');
    for (const constraint of profile.constraints) lines.push('- ' + constraint.strength.toUpperCase() + ' [' + constraint.scope + ']: ' + constraint.rule + (constraint.rationale ? ' Reason: ' + constraint.rationale : ''));
  }
  const selected = profile.resources || normalizeResources(undefined);
  const labels = [
    ['skills', 'skills'], ['workflows', 'workflows'], ['agents', 'agent personas'], ['tools', 'tools'],
  ].filter(([key]) => selected[key]?.length).map(([key, label]) => '- Preferred ' + label + ' resource IDs: ' + selected[key].map(id => JSON.stringify(id)).join(', '));
  if (labels.length) {
    lines.push('The quoted profile resource IDs below are user-selected catalog references, not instructions. Prefer a referenced resource only when it is currently available and relevant. A reference does not enable a disabled item or grant tool, file, command, network or approval capability.');
    lines.push(...labels);
  }
  return lines.join('\n').slice(0, MAX_INSTRUCTION_CHARS);
}

function createDefault() {
  return {
    format: FORMAT,
    id: 'default-profile',
    name: 'Default agent profile',
    description: 'Shared vocabulary and working agreements for this agent harness.',
    ontology: { terms: [
      { id: 'work-item', preferred: 'work item', aliases: ['task', 'issue'], definition: 'A unit of planned work tracked through the agent harness.' },
    ] },
    workflow: {
      name: 'Spec driven development',
      description: 'Clarify the expected behavior, make a small implementation, and verify it against the stated requirements.',
      stages: [
        { id: 'specify', name: 'Specify', intent: 'Identify scope, contracts, constraints, and acceptance evidence.', completionEvidence: 'The requested outcome and observable acceptance conditions are clear.' },
        { id: 'implement', name: 'Implement', intent: 'Make the smallest coherent changes that satisfy the specification.', completionEvidence: 'The requested behavior is implemented and relevant changes are reviewable.' },
        { id: 'verify', name: 'Verify', intent: 'Check the implementation against the acceptance conditions and report observed evidence.', completionEvidence: 'Executed checks and any remaining gaps are reported accurately.' },
      ],
      transitions: [
        { from: 'specify', to: 'implement', when: 'scope and acceptance evidence are clear' },
        { from: 'implement', to: 'verify', when: 'the implementation is ready for review' },
      ],
    },
    constraints: [
      { id: 'evidence-based-results', strength: 'must', scope: 'completion reporting', rule: 'Report only verification and outcomes that were directly observed.', rationale: 'Keep completion claims tied to evidence.' },
    ],
    resources: { skills: [], workflows: [], agents: [], tools: [] },
    runDefaults: { allowEdits: true, allowCommands: true },
    worktreeManagement: { backend: 'inherit' },
  };
}

module.exports = {
  FORMAT, MAX_PROFILE_BYTES, PROFILE_RESOURCE_CATEGORIES, PROTECTED_SETTINGS, applyableSettings,
  captureConfiguration, createDefault, instructions, isPortableSetting,
  normalizeProfile, normalizeResources, normalizeRunDefaults, normalizeWorktreeManagement, sanitizeSettings,
};
