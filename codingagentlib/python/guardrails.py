"""Portable, host-supplied guardrail checks and built-in data sanitization."""
import copy
import inspect
import re

PHASES = ('input', 'model_output', 'tool_call', 'tool_result', 'completion')
SECRET_PATTERNS = tuple(re.compile(pattern, flags) for pattern, flags in (
    (r'\bsk-[A-Za-z0-9_-]{16,}\b', re.I),
    (r'\bgh[pousr]_[A-Za-z0-9]{20,}\b', re.I),
    (r'\bAKIA[0-9A-Z]{16}\b', 0),
    (r'\bBearer\s+[A-Za-z0-9._-]{16,}\b', re.I),
    (r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----', 0),
))
DESTRUCTIVE_PATTERNS = (
    ('filesystem_format', re.compile(r'(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|wipefs)\s+', re.I)),
    ('raw_disk_write', re.compile(r'(?:^|\s|;|&|\|)dd\s+[^\n]*of=/dev/', re.I)),
    ('fork_bomb', re.compile(r':\(\)\s*\{\s*:\|:&\s*\}\s*;')),
    ('git_force_push', re.compile(r'(?:^|\s|;|&|\|)git\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f)(?:\s|$)', re.I)),
    ('git_hard_reset', re.compile(r'(?:^|\s|;|&|\|)git\s+reset\s+--hard\b', re.I)),
    ('chmod_root_777', re.compile(r'(?:^|\s|;|&|\|)chmod\s+-R\s+777\s+/(?:\s|$)', re.I)),
)


def redact_secrets(text):
    if not isinstance(text, str) or not text:
        return text
    for pattern in SECRET_PATTERNS:
        text = pattern.sub('[REDACTED]', text)
    return text


def redact_value(value):
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [redact_value(child) for child in value]
    if isinstance(value, tuple):
        return tuple(redact_value(child) for child in value)
    if isinstance(value, dict):
        result = {}
        for key, child in value.items():
            normalized = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1_\2', str(key))
            normalized = re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', normalized).lower()
            secret_field = re.search(r'(?:^|_)(?:api_key|access_token|refresh_token|id_token|client_secret|secret|secret_key|password|passphrase|passwd|authorization|private_key|token|credential|credentials)$', normalized) is not None
            result[key] = '[REDACTED]' if secret_field and child is not None else redact_value(child)
        return result
    return copy.deepcopy(value)


def check_destructive_action(candidate):
    if not isinstance(candidate, dict) or candidate.get('tool') not in ('run_command', 'run_script'):
        return None
    args = candidate.get('args') if isinstance(candidate.get('args'), dict) else {}
    parts = [args.get('command', '') if isinstance(args.get('command'), str) else '']
    if isinstance(args.get('args'), list):
        parts.append(' '.join(str(part) for part in args['args']))
    parts.extend(args.get(key, '') if isinstance(args.get(key), str) else '' for key in ('script', 'code'))
    command = ' '.join(part for part in parts if part)
    tokens = [token.strip('"\'') for token in re.split(r'[\s;&|()]+', command) if token.strip('"\'')]
    for index, token in enumerate(tokens):
        if token.rsplit('/', 1)[-1] != 'rm':
            continue
        recursive = force = False
        target = ''
        for raw in tokens[index + 1:index + 7]:
            option = raw.strip('"\';,')
            if not option or option == '--':
                continue
            if option == '--recursive':
                recursive = True
                continue
            if option == '--force':
                force = True
                continue
            if option.startswith('-') and not option.startswith('--'):
                flags = option[1:].lower()
                recursive = recursive or 'r' in flags
                force = force or 'f' in flags
                continue
            if option.startswith('-'):
                continue
            target = option
            break
        if recursive and force and re.fullmatch(r'(?:/+(?:\*+)?|~(?:/(?:\*+)?)?|\$HOME(?:/(?:\*+)?)?|\$\{HOME\}(?:/(?:\*+)?)?)', target):
            return dict(id='root_wipe', phase='tool_call', tool=candidate['tool'], reason=f"Potentially destructive {candidate['tool']} proposal was blocked (root_wipe).")
    for identity, pattern in DESTRUCTIVE_PATTERNS:
        if pattern.search(command):
            return dict(id=identity, phase='tool_call', tool=candidate['tool'], reason=f"Potentially destructive {candidate['tool']} proposal was blocked ({identity}).")
    return None


def validate_guardrails(guardrails):
    issues, identities = [], set()
    if not isinstance(guardrails, (list, tuple)):
        return ['guardrails must be a sequence']
    for guardrail in guardrails:
        if not isinstance(guardrail, dict) or not isinstance(guardrail.get('id'), str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]{0,99}', guardrail['id'], re.ASCII) or guardrail['id'] in identities:
            issues.append('Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens')
            continue
        identities.add(guardrail['id'])
        phases = guardrail.get('phases')
        if not isinstance(phases, (list, tuple)) or not phases or any(phase not in PHASES for phase in phases):
            issues.append(f"Invalid phases for guardrail {guardrail['id']}")
        if not callable(guardrail.get('check')):
            issues.append(f"Guardrail {guardrail['id']} requires a check callback")
    return issues


def _denial(guardrail, phase, decision):
    reason = decision.get('reason') if isinstance(decision, dict) and decision.get('action') == 'deny' and isinstance(decision.get('reason'), str) else 'Guardrail did not explicitly allow this operation.'
    return dict(allowed=False, id=guardrail['id'], phase=phase, reason=redact_secrets(reason)[:512])


def evaluate_guardrails(guardrails, phase, value, state):
    for guardrail in guardrails:
        if phase not in guardrail['phases']:
            continue
        try:
            decision = guardrail['check'](dict(phase=phase, value=redact_value(value), state=redact_value(state)))
            if inspect.isawaitable(decision):
                close = getattr(decision, 'close', None)
                if close:
                    close()
                return dict(allowed=False, id=guardrail['id'], phase=phase, reason='Async guardrail used with the synchronous agent API.')
            if decision is True or isinstance(decision, dict) and decision.get('action') == 'allow':
                continue
            return _denial(guardrail, phase, decision)
        except Exception as error:
            return dict(allowed=False, id=guardrail['id'], phase=phase, reason=('Guardrail check failed: ' + redact_secrets(str(error)))[:512])
    return dict(allowed=True, phase=phase)


async def evaluate_guardrails_async(guardrails, phase, value, state):
    for guardrail in guardrails:
        if phase not in guardrail['phases']:
            continue
        try:
            decision = guardrail['check'](dict(phase=phase, value=redact_value(value), state=redact_value(state)))
            if inspect.isawaitable(decision):
                decision = await decision
            if decision is True or isinstance(decision, dict) and decision.get('action') == 'allow':
                continue
            return _denial(guardrail, phase, decision)
        except Exception as error:
            return dict(allowed=False, id=guardrail['id'], phase=phase, reason=('Guardrail check failed: ' + redact_secrets(str(error)))[:512])
    return dict(allowed=True, phase=phase)
