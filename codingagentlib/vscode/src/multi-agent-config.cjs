'use strict';

const DEFAULT_ROLES = [
  {
    id: 'architect',
    title: 'Architect & Planner',
    enabled: true,
    model: '',
    instructions: 'Decompose the task into clear subtasks, map file/module boundaries, and define interfaces before edits.',
  },
  {
    id: 'implementer',
    title: 'Implementer',
    enabled: true,
    model: '',
    instructions: 'Implement the core code changes cleanly, reusing existing helpers and preserving invariants.',
  },
  {
    id: 'tester',
    title: 'Test & Verification Engineer',
    enabled: true,
    model: '',
    instructions: 'Write and execute targeted unit/integration tests and verify all modified paths.',
  },
  {
    id: 'reviewer',
    title: 'Security & Quality Reviewer',
    enabled: true,
    model: '',
    instructions: 'Audit changes for correctness bugs, edge cases, security/path safety, and code quality.',
  },
  {
    id: 'optimizer',
    title: 'Performance Specialist',
    enabled: true,
    model: '',
    instructions: 'Identify hot-path allocations, redundant I/O, or O(N^2) scans and optimize without breaking behavior.',
  },
  {
    id: 'judge',
    title: 'Result Judging Agent',
    enabled: false,
    model: '',
    instructions: 'Evaluate final evidence against the user goal and acceptance criteria before completion.',
  },
];

function defaultConfig() {
  return {
    enabled: false,
    pods: [{ id: 'default', title: 'Default pod', enabled: true }],
    maxConcurrency: 3,
    maxModelCalls: 500,
    maxChildSteps: 60,
    roles: DEFAULT_ROLES.map((r) => ({ ...r, podId: 'default', allowEdits:['implementer','tester','optimizer'].includes(r.id),allowCommands:['implementer','tester','optimizer'].includes(r.id) })),
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return defaultConfig();
  const rawPods = Array.isArray(raw.pods) ? raw.pods.slice(0, 8) : [];
  const pods = rawPods.length ? rawPods.map((pod, index) => ({
    id: String(pod?.id || `pod_${index + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64),
    title: String(pod?.title || pod?.id || `Pod ${index + 1}`).trim().slice(0, 80),
    enabled: pod?.enabled !== false,
  })) : [{ id: 'default', title: 'Default pod', enabled: true }];
  const podIds = new Set();
  for (const pod of pods) { if (!pod.id || podIds.has(pod.id)) throw Error('Pod IDs must be nonempty and unique'); podIds.add(pod.id); }
  const roles = Array.isArray(raw.roles)
    ? raw.roles.slice(0, 16).map((r, idx) => ({
        id: String(r?.id || `role_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0,64),
        podId: String(r?.podId || pods[0].id),
        title: String(r?.title || r?.id || `Role ${idx + 1}`).trim().slice(0, 80),
        enabled: r?.enabled !== false,
        model: String(r?.model || '').trim().slice(0, 120),
        instructions: String(r?.instructions || '').trim().slice(0, 1000),
        allowEdits: r?.allowEdits === true || (r?.allowEdits === undefined && ['implementer','tester','optimizer'].includes(r?.id)),
        allowCommands: r?.allowCommands === true || (r?.allowCommands === undefined && ['implementer','tester','optimizer'].includes(r?.id)),
      }))
    : defaultConfig().roles.map(role => ({ ...role, podId: pods[0].id }));
  const maxConcurrency = Number.isInteger(raw.maxConcurrency)
    ? Math.max(1, Math.min(8, raw.maxConcurrency))
    : 3;
  const ids=new Set();for(const role of roles){if(!role.id||ids.has(role.id))throw Error('Role IDs must be nonempty and unique');ids.add(role.id);}
  for (const role of roles) if (!podIds.has(role.podId)) throw Error(`Role ${role.id} refers to an unknown pod`);
  return {
    maxModelCalls:Number.isInteger(raw.maxModelCalls)?Math.max(1,Math.min(10000,raw.maxModelCalls)):500,
    maxChildSteps:Number.isInteger(raw.maxChildSteps)?Math.max(1,Math.min(1000,raw.maxChildSteps)):60,
    enabled: Boolean(raw.enabled),
    maxConcurrency,
    pods,
    roles,
  };
}

function buildMultiAgentInstructions(config, { consortiaMode = false } = {}) {
  const cfg = normalizeConfig(config);
  const active = activeRoles(cfg);
  if (!active.length) return '';
  const lines = consortiaMode
    ? [
        `Consortia Mode active (effective maxConcurrency=1; configured ceiling=${cfg.maxConcurrency}):`,
        'Use spawn_agents with tasks [{id,role,goal,dependsOn?,allowEdits?,allowCommands?,maxSteps?}] for at least two distinct enabled roles. Child agents run one at a time in the shared workspace. Use dependencies when one task needs another task result:',
      ]
    : [
        `Multi-Agent Group Mode active (maxConcurrency=${cfg.maxConcurrency}):`,
        'Use spawn_agents with tasks [{id,role,goal,dependsOn?,allowEdits?,allowCommands?,maxSteps?}] for concurrent subtasks. The host enforces this limit and the configured role/model/permission ceilings. Use dependencies when one task needs another task result:',
      ];
  for (const r of active) {
    lines.push(`- [${r.id}] ${r.title} (pod: ${r.podId}): ${r.instructions}${r.model ? ` (host-routed model: ${r.model})` : ''}`);
  }
  lines.push('Synthesize sub-agent outputs, resolve conflicts, and verify the integrated result.');
  return lines.join('\n');
}

function activeRoles(config) {
  const cfg = normalizeConfig(config);
  const enabledPods = new Set(cfg.pods.filter(pod => pod.enabled).map(pod => pod.id));
  return cfg.roles.filter(role => role.enabled && enabledPods.has(role.podId));
}

module.exports = {
  DEFAULT_ROLES,
  defaultConfig,
  normalizeConfig,
  buildMultiAgentInstructions,
  activeRoles,
};
