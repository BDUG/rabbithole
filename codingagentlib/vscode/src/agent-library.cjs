'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Guardrails = require('./guardrails.cjs');

const MAX_SKILL_BYTES = 64 * 1024;
const MAX_SKILLS = 50;
const MAX_AGENTS = 30;

const BUILTIN_AGENTS = [
  {
    name: 'planner',
    source: 'builtin',
    description: 'Read-only architecture and task-decomposition planner.',
    instructions: 'Inspect workspace structure, symbols, and constraints before proposing a dependency-ordered plan. Never claim unverified edits or command results.',
  },
  {
    name: 'implementer',
    source: 'builtin',
    description: 'Focused code implementer and verifier.',
    instructions: 'Read target files before editing, use apply_edits or replace_text for minimal diffs, and verify changes with real tests or checks.',
  },
  {
    name: 'reviewer',
    source: 'builtin',
    description: 'Code reviewer checking correctness, edge cases, and regressions.',
    instructions: 'Inspect diffs, diagnostics, and test coverage for correctness, security boundaries, and missing edge cases without making unapproved edits.',
  },
  {
    name: 'security_auditor',
    source: 'builtin',
    description: 'Security auditor checking path traversal, injection, secrets, and permissions.',
    instructions: 'Audit code and commands for path escapes, untrusted input execution, credential leaks, and missing authorization checks.',
  },
];

const redactSecrets = Guardrails.redactSecrets;

function parseFrontmatter(raw) {
  const text = String(raw || '');
  if (!text.startsWith('---')) {
    return { meta: {}, body: text.trim() };
  }
  const end = text.indexOf('\n---', 3);
  if (end < 0) {
    return { meta: {}, body: text.trim() };
  }
  const header = text.slice(3, end).trim();
  const body = text.slice(end + 4).trim();
  const meta = {};
  for (const line of header.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
  }
  return { meta, body };
}

async function safeReadBounded(workspaceRoot, filePath) {
  const realRoot = await fs.realpath(workspaceRoot);
  const realFile = await fs.realpath(filePath);
  if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
    return null;
  }
  const stat = await fs.lstat(realFile);
  if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) {
    return null;
  }
  return fs.readFile(realFile, 'utf8');
}

async function discoverSkills(workspaceRoot) {
  if (!workspaceRoot) return [];
  const roots = [
    path.join(workspaceRoot, '.agents', 'skills'),
    path.join(workspaceRoot, '.extension', 'skills'),
    path.join(workspaceRoot, '.claude', 'skills'),
    path.join(workspaceRoot, '.codex', 'skills'),
    path.join(workspaceRoot, '.cursor', 'skills'),
    path.join(workspaceRoot, '.github', 'skills'),
    path.join(workspaceRoot, 'skills'),
  ];
  const seen = new Set();
  const skills = [];
  for (const dir of roots) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (skills.length >= MAX_SKILLS) break;
      const skillFile = path.join(dir, entry.name, 'SKILL.md');
      try {
        const raw = await safeReadBounded(workspaceRoot, skillFile);
        if (!raw) continue;
        const { meta, body } = parseFrontmatter(raw);
        const name = (meta.name || entry.name).trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        skills.push({
          name,
          description: meta.description || '',
          path: path.relative(workspaceRoot, skillFile).replace(/\\/g, '/'),
          sha256: crypto.createHash('sha256').update(raw).digest('hex'),
          body,
        });
      } catch {
        continue;
      }
    }
  }
  return skills;
}

function skillMarkdown({ name, description, body }, previous = '') {
  let fields = [];
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(previous);
  if (match) {
    const lines = match[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/^(?:name|description)\s*:/.test(lines[i])) {
        while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) i++;
      } else fields.push(lines[i]);
    }
  }
  fields.push('name: ' + JSON.stringify(name), 'description: ' + JSON.stringify(description));
  return `---\n${fields.filter(Boolean).join('\n')}\n---\n\n${body.trim()}\n`;
}

function validateSkillDraft({ id, description, body }) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id)) throw Error('Skill ID must use 1–80 letters, numbers, dots, underscores or hyphens.');
  if (typeof description !== 'string' || !description.trim() || description.length > 1000) throw Error('Skill description must contain 1–1000 characters.');
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body, 'utf8') > MAX_SKILL_BYTES) throw Error('Skill instructions must contain text and stay within 64 KB.');
}

async function assertWorkspacePathNoSymlinks(root, relative, { createParents = false } = {}) {
  const rootReal = await fs.realpath(root);
  const parts = relative.split('/');
  if (path.isAbsolute(relative) || parts.some((part) => !part || part === '.' || part === '..')) throw Error('Invalid workspace skill path.');
  let cursor = rootReal;
  for (let i = 0; i < parts.length - 1; i++) {
    cursor = path.join(cursor, parts[i]);
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Skill path contains a symlink or non-directory.');
    } catch (error) {
      if (error.code !== 'ENOENT' || !createParents) throw error;
      await fs.mkdir(cursor);
    }
  }
  return { rootReal, target: path.join(cursor, parts.at(-1)), parent: cursor };
}

async function saveWorkspaceSkill(workspaceRoot, draft, { beforeWrite } = {}) {
  validateSkillDraft(draft || {});
  const known = draft.path ? (await discoverSkills(workspaceRoot)).find((skill) => skill.path === draft.path && skill.name === draft.id) : null;
  if (draft.path && !known) throw Error('The selected skill is no longer available in this workspace. Refresh and try again.');
  const relative = known ? known.path : `.agents/skills/${draft.id}/SKILL.md`;
  const { target, parent } = await assertWorkspacePathNoSymlinks(workspaceRoot, relative, { createParents: !known });
  let previous = '';
  try {
    previous = await fs.readFile(target, 'utf8');
    if (!known) throw Error('A skill already exists at this path. Refresh the skill list before editing it.');
    const actual = crypto.createHash('sha256').update(previous).digest('hex');
    if (actual !== draft.expectedHash) throw Error('The skill changed on disk. Refresh it before saving to avoid overwriting newer work.');
  } catch (error) {
    if (error.code !== 'ENOENT' || known) throw error;
  }
  const content = skillMarkdown({ ...draft, name: draft.id }, previous);
  if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) throw Error('The complete SKILL.md file must stay within 64 KB.');
  if (beforeWrite) {
    await beforeWrite(relative, content, known ? draft.expectedHash : 'missing');
  } else {
    const temp = path.join(parent, `.SKILL.md-${crypto.randomBytes(8).toString('hex')}.tmp`);
    try {
      await fs.writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      if (known) {
        const current = await fs.readFile(target, 'utf8');
        if (crypto.createHash('sha256').update(current).digest('hex') !== draft.expectedHash) throw Error('The skill changed on disk while saving. Refresh it and try again.');
      } else {
        try { await fs.access(target); throw Error('A skill already exists at this path. Refresh the skill list before saving.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }
  return { path: path.relative(workspaceRoot, target).replace(/\\/g, '/'), sha256: crypto.createHash('sha256').update(content).digest('hex') };
}

async function deleteWorkspaceSkill(workspaceRoot, relative, expectedHash, { beforeDelete } = {}) {
  const known = (await discoverSkills(workspaceRoot)).find((skill) => skill.path === relative);
  if (!known) throw Error('The selected skill is no longer available in this workspace. Refresh and try again.');
  const { target } = await assertWorkspacePathNoSymlinks(workspaceRoot, known.path);
  const raw = await fs.readFile(target, 'utf8');
  if (crypto.createHash('sha256').update(raw).digest('hex') !== expectedHash) throw Error('The skill changed on disk. Refresh it before deleting.');
  if (beforeDelete) await beforeDelete(known.path, expectedHash);
  else await fs.rm(target);
  return known.name;
}

async function discoverAgents(workspaceRoot) {
  const byName = new Map(BUILTIN_AGENTS.map(a => [a.name, { ...a }]));
  if (workspaceRoot) {
    const roots = [
      path.join(workspaceRoot, '.agents', 'agents'),
      path.join(workspaceRoot, '.extension', 'agents'),
      path.join(workspaceRoot, '.claude', 'agents'),
      path.join(workspaceRoot, '.codex', 'agents'),
      path.join(workspaceRoot, '.cursor', 'agents'),
      path.join(workspaceRoot, '.github', 'agents'),
      path.join(workspaceRoot, 'agents'),
    ];
    for (const dir of roots) {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.name.endsWith('.md')) continue;
        if (byName.size >= MAX_AGENTS) break;
        const agentFile = path.join(dir, entry.name);
        try {
          const raw = await safeReadBounded(workspaceRoot, agentFile);
          if (!raw) continue;
          const { meta, body } = parseFrontmatter(raw);
          const name = (meta.name || entry.name.replace(/\.md$/i, '')).trim();
          if (!name) continue;
          byName.set(name, {
            name,
            source: path.relative(workspaceRoot, agentFile).replace(/\\/g, '/'),
            description: meta.description || '',
            instructions: body.slice(0, 4000),
          });
        } catch {
          continue;
        }
      }
    }
  }
  return [...byName.values()];
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter(w => w.length >= 3);
}

function matchSkills(skills, goal, { explicitNames = [], limit = 4 } = {}) {
  const explicit = new Set(explicitNames.map(s => String(s).toLowerCase()));
  const goalTokens = new Set(tokenize(goal));
  const scored = [];
  for (const skill of skills || []) {
    const nameLow = skill.name.toLowerCase();
    if (explicit.has(nameLow)) {
      scored.push({ skill, score: 1000, explicit: true });
      continue;
    }
    const haystack = tokenize(`${skill.name} ${skill.description}`);
    let overlap = 0;
    for (const tok of haystack) {
      if (goalTokens.has(tok)) overlap += 1;
    }
    if (overlap > 0) {
      scored.push({ skill, score: overlap, explicit: false });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(s => s.skill);
}

function selectAgent(agents, { requestedName = null, executionMode = 'build', goal = '' } = {}) {
  const list = agents && agents.length ? agents : BUILTIN_AGENTS;
  if (requestedName) {
    const found = list.find(a => a.name.toLowerCase() === String(requestedName).toLowerCase());
    if (found) return found;
  }
  if (executionMode === 'plan') {
    return list.find(a => a.name === 'planner') || list[0];
  }
  const low = String(goal || '').toLowerCase();
  if (/\b(security|audit|vulnerab|secret|injection|xss|csrf)\b/.test(low)) {
    return list.find(a => a.name === 'security_auditor') || list[0];
  }
  if (/\b(review|inspect|check diff)\b/.test(low)) {
    return list.find(a => a.name === 'reviewer') || list[0];
  }
  return list.find(a => a.name === 'implementer') || list[0];
}

function checkDestructiveAction(candidate) {
  const finding = Guardrails.checkDestructiveAction(candidate);
  if (!finding) return null;
  return { blocked: true, rule: finding.id, tool: finding.tool, message: `Guardrail blocked potentially destructive ${finding.tool} proposal (${finding.id}). Review and use a safer scoped command.` };
}

async function discoverProjectRules(workspaceRoot) {
  if (!workspaceRoot) return [];
  const candidates = [
    'AGENTS.override.md',
    'AGENTS.md',
    'CLAUDE.md',
    '.cursorrules',
    '.github/copilot-instructions.md',
  ];
  const rules = [];
  for (const rel of candidates) {
    try {
      const full = path.join(workspaceRoot, rel);
      const raw = await safeReadBounded(workspaceRoot, full);
      if (raw && raw.trim()) {
        rules.push({ path: rel, body: raw.slice(0, 8000) });
      }
    } catch {
      continue;
    }
  }
  return rules;
}

async function discoverProjectWorkflows(workspaceRoot) {
  if (!workspaceRoot) return [];
  const roots = [
    path.join(workspaceRoot, '.agents', 'workflows'),
    path.join(workspaceRoot, '.extension', 'workflows'),
    path.join(workspaceRoot, '.github', 'prompts'),
    path.join(workspaceRoot, 'workflows'),
  ];
  const seen = new Set();
  const workflows = [];
  for (const dir of roots) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(json|md)$/i.test(entry.name)) continue;
      if (workflows.length >= MAX_SKILLS) break;
      const full = path.join(dir, entry.name);
      try {
        const raw = await safeReadBounded(workspaceRoot, full);
        if (!raw) continue;
        const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
        if (entry.name.endsWith('.json')) {
          const parsed = JSON.parse(raw);
          const id = String(parsed.id || entry.name.replace(/\.json$/i, '')).trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          workflows.push({ ...parsed, id, name: parsed.name || id, description: parsed.description || '', path: rel, sha256: crypto.createHash('sha256').update(raw).digest('hex') });
        } else {
          const { meta, body } = parseFrontmatter(raw);
          const id = String(meta.id || meta.name || entry.name.replace(/\.md$/i, '')).trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          workflows.push({ id, name: meta.name || id, description: meta.description || '', path: rel, sha256: crypto.createHash('sha256').update(raw).digest('hex'), content: body.slice(0, 4000) });
        }
      } catch {
        continue;
      }
    }
  }
  return workflows;
}

async function saveProjectWorkflow(workspaceRoot, workflow, { sourcePath = null, expectedHash = null, beforeWrite } = {}) {
  if (!workflow || typeof workflow !== 'object' || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(String(workflow.id || ''))) throw Error('Workflow ID must use 1–100 letters, numbers, underscores or hyphens.');
  const known = sourcePath ? (await discoverProjectWorkflows(workspaceRoot)).find((item) => item.path === sourcePath && item.id === workflow.id && item.path.endsWith('.json')) : null;
  if (sourcePath && !known) throw Error('The selected workflow is no longer available as an editable JSON workflow. Refresh and try again.');
  const relative = known ? known.path : `.agents/workflows/${workflow.id}.json`;
  const { target, parent } = await assertWorkspacePathNoSymlinks(workspaceRoot, relative, { createParents: !known });
  let previous = '';
  try {
    previous = await fs.readFile(target, 'utf8');
    if (!known) throw Error('A workflow already exists at this path. Refresh the workflow list before editing it.');
    if (crypto.createHash('sha256').update(previous).digest('hex') !== expectedHash) throw Error('The workflow changed on disk. Refresh it before saving.');
  } catch (error) {
    if (error.code !== 'ENOENT' || known) throw error;
  }
  const content = JSON.stringify(workflow, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) throw Error('Workflow JSON must stay within 64 KB.');
  if (beforeWrite) {
    await beforeWrite(relative, content, known ? expectedHash : 'missing');
  } else {
    const temp = path.join(parent, `.workflow-${crypto.randomBytes(8).toString('hex')}.tmp`);
    try {
      await fs.writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      if (known) {
        const current = await fs.readFile(target, 'utf8');
        if (crypto.createHash('sha256').update(current).digest('hex') !== expectedHash) throw Error('The workflow changed on disk while saving. Refresh it and try again.');
      } else {
        try { await fs.access(target); throw Error('A workflow already exists at this path. Refresh the workflow list before saving.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }
  return { path: path.relative(workspaceRoot, target).replace(/\\/g, '/'), sha256: crypto.createHash('sha256').update(content).digest('hex') };
}

async function readProjectWorkflow(workspaceRoot, sourcePath, expectedHash) {
  const known = (await discoverProjectWorkflows(workspaceRoot)).find((item) => item.path === sourcePath && item.path.endsWith('.json'));
  if (!known) throw Error('The selected workflow is no longer available as an editable JSON workflow.');
  if (expectedHash && known.sha256 !== expectedHash) throw Error('The workflow changed on disk. Refresh the workflow list before loading it.');
  return JSON.parse(await safeReadBounded(workspaceRoot, path.join(workspaceRoot, known.path)));
}

async function deleteProjectWorkflow(workspaceRoot, sourcePath, expectedHash, { beforeDelete } = {}) {
  const known = (await discoverProjectWorkflows(workspaceRoot)).find((item) => item.path === sourcePath && item.path.endsWith('.json'));
  if (!known) throw Error('The selected workflow is no longer available as an editable JSON workflow.');
  const { target } = await assertWorkspacePathNoSymlinks(workspaceRoot, known.path);
  const raw = await fs.readFile(target, 'utf8');
  if (crypto.createHash('sha256').update(raw).digest('hex') !== expectedHash) throw Error('The workflow changed on disk. Refresh it before deleting.');
  if (beforeDelete) await beforeDelete(known.path, expectedHash);
  else await fs.rm(target);
  return known.id;
}

module.exports = {
  BUILTIN_AGENTS,
  discoverSkills,
  saveWorkspaceSkill,
  deleteWorkspaceSkill,
  discoverAgents,
  discoverProjectRules,
  discoverProjectWorkflows,
  saveProjectWorkflow,
  readProjectWorkflow,
  deleteProjectWorkflow,
  matchSkills,
  selectAgent,
  checkDestructiveAction,
  redactSecrets,
};
