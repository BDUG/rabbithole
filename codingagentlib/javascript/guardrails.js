'use strict';

const PHASES = Object.freeze(['input', 'model_output', 'tool_call', 'tool_result', 'completion']);
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];
const DESTRUCTIVE_PATTERNS = [
  { id: 'filesystem_format', regex: /(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|wipefs)\s+/i },
  { id: 'raw_disk_write', regex: /(?:^|\s|;|&|\|)dd\s+[^\n]*of=\/dev\//i },
  { id: 'fork_bomb', regex: /:\(\)\s*\{\s*:\|:&\s*\}\s*;/ },
  { id: 'git_force_push', regex: /(?:^|\s|;|&|\|)git\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f)(?:\s|$)/i },
  { id: 'git_hard_reset', regex: /(?:^|\s|;|&|\|)git\s+reset\s+--hard\b/i },
  { id: 'chmod_root_777', regex: /(?:^|\s|;|&|\|)chmod\s+-R\s+777\s+\/(?:\s|$)/i },
];

function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text;
  let result = text;
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, '[REDACTED]');
  return result;
}

function redactValue(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = String(key).replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const secretField = /(?:^|_)(?:api_key|access_token|refresh_token|id_token|client_secret|secret|secret_key|password|passphrase|passwd|authorization|private_key|token|credential|credentials)$/.test(normalizedKey);
    result[key] = secretField && child != null ? '[REDACTED]' : redactValue(child);
  }
  return result;
}

function checkDestructiveAction(candidate) {
  if (!candidate || typeof candidate !== 'object' || !['run_command', 'run_script'].includes(candidate.tool)) return null;
  const args = candidate.args && typeof candidate.args === 'object' ? candidate.args : {};
  const command = [
    typeof args.command === 'string' ? args.command : '',
    Array.isArray(args.args) ? args.args.map(String).join(' ') : '',
    typeof args.script === 'string' ? args.script : '',
    typeof args.code === 'string' ? args.code : '',
  ].filter(Boolean).join(' ');
  const tokens = command.split(/[\s;&|()]+/).map(token => token.replace(/^['"]+|['"]+$/g, '')).filter(Boolean);
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].replace(/^.*\//, '') !== 'rm') continue;
    let recursive = false, force = false, target = '';
    for (const raw of tokens.slice(index + 1, index + 7)) {
      const option = raw.replace(/^['"]+|['";,]+$/g, '');
      if (!option || option === '--') continue;
      if (option === '--recursive') { recursive = true; continue; }
      if (option === '--force') { force = true; continue; }
      if (/^-[^-]/.test(option)) { const flags = option.slice(1).toLowerCase(); recursive ||= flags.includes('r'); force ||= flags.includes('f'); continue; }
      if (option.startsWith('-')) continue;
      target = option;
      break;
    }
    if (recursive && force && /^(?:\/+(?:\*+)?|~(?:\/(?:\*+)?)?|\$HOME(?:\/(?:\*+)?)?|\$\{HOME\}(?:\/(?:\*+)?)?)$/.test(target)) {
      return { id: 'root_wipe', phase: 'tool_call', tool: candidate.tool, reason: `Potentially destructive ${candidate.tool} proposal was blocked (root_wipe).` };
    }
  }
  for (const rule of DESTRUCTIVE_PATTERNS) {
    if (rule.regex.test(command)) return { id: rule.id, phase: 'tool_call', tool: candidate.tool, reason: `Potentially destructive ${candidate.tool} proposal was blocked (${rule.id}).` };
  }
  return null;
}

function validateGuardrails(guardrails) {
  const issues = [];
  if (!Array.isArray(guardrails)) return ['guardrails must be an array'];
  const ids = new Set();
  for (const guardrail of guardrails) {
    if (!guardrail || typeof guardrail !== 'object' || !/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(guardrail.id || '') || ids.has(guardrail.id)) {
      issues.push('Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens');
      continue;
    }
    ids.add(guardrail.id);
    if (!Array.isArray(guardrail.phases) || !guardrail.phases.length || guardrail.phases.some(phase => !PHASES.includes(phase))) issues.push(`Invalid phases for guardrail ${guardrail.id}`);
    if (typeof guardrail.check !== 'function') issues.push(`Guardrail ${guardrail.id} requires a check callback`);
  }
  return issues;
}

async function evaluateGuardrails(guardrails, phase, value, state) {
  for (const guardrail of guardrails || []) {
    if (!guardrail.phases.includes(phase)) continue;
    let decision;
    try {
      decision = await guardrail.check({ phase, value: redactValue(value), state: redactValue(state) });
    } catch (error) {
      return { allowed: false, id: guardrail.id, phase, reason: `Guardrail check failed: ${redactSecrets(String(error?.message || error)).slice(0, 512)}` };
    }
    if (decision === true || decision?.action === 'allow') continue;
    const reason = decision?.action === 'deny' && typeof decision.reason === 'string' ? decision.reason : 'Guardrail did not explicitly allow this operation.';
    return { allowed: false, id: guardrail.id, phase, reason: redactSecrets(reason).slice(0, 512) };
  }
  return { allowed: true, phase };
}

module.exports = { PHASES, redactSecrets, redactValue, checkDestructiveAction, validateGuardrails, evaluateGuardrails };
