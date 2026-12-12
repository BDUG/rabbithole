"""config.toml loader for per-tool approval reviewers, MCP servers, and sandbox settings."""
from __future__ import annotations

from pathlib import Path
import re

try:
    import tomllib  # Python 3.11+
except ImportError:  # pragma: no cover
    tomllib = None


def _uncomment(line):
    quote, escaped = None, False
    for index, char in enumerate(line):
        if escaped:
            escaped = False
        elif quote == '"' and char == '\\':
            escaped = True
        elif quote:
            if char == quote:quote = None
        elif char in ('"', "'"):
            quote = char
        elif char == '#':
            return line[:index].strip()
    if quote:raise ValueError('Multiline/unterminated TOML strings are unsupported')
    return line.strip()


def _value(text):
    import json
    if text.startswith("'") and text.endswith("'") and "'" not in text[1:-1]:return text[1:-1]
    try:
        value = json.loads(text)
    except (ValueError, TypeError) as error:
        raise ValueError('Unsupported TOML value; use Python 3.11+ for full TOML') from error
    if value is None or isinstance(value,dict):raise ValueError('Unsupported TOML value')
    return value


def _key(text):
    key = text.strip()
    if key.startswith(('"',"'")):key = _value(key)
    if not isinstance(key,str) or not re.fullmatch(r'[A-Za-z0-9_-]+',key) or key in {'__proto__','prototype','constructor'}:
        raise ValueError('Unsupported TOML key')
    return key


def _parse_minimal_toml(text: str) -> dict:
    # A deliberately bounded subset, never a permissive approximation of TOML.
    root, current, sections = {}, None, set()
    current = root
    for raw_line in text.splitlines():
        line = _uncomment(raw_line)
        if not line:continue
        section = re.fullmatch(r'\[([^\]]+)\]',line)
        if section:
            parts = tuple(_key(part) for part in section[1].split('.'))
            if parts in sections:raise ValueError('Duplicate TOML table')
            sections.add(parts)
            current = root
            for part in parts:
                if part in current and not isinstance(current[part],dict):raise ValueError('Conflicting TOML table')
                current = current.setdefault(part,{})
        elif '=' in line:
            name, value = line.split('=',1)
            name = _key(name)
            if name in current:raise ValueError('Duplicate TOML key')
            current[name] = _value(value.strip())
        else:
            raise ValueError('Invalid/unsupported TOML line')
    return root


def load_config_toml(path_or_text) -> dict:
    if isinstance(path_or_text, Path):
        if path_or_text.stat().st_size>65536:raise ValueError('Configuration exceeds 64 KiB')
        text = path_or_text.read_text(encoding='utf-8')
    elif isinstance(path_or_text, str) and '\n' not in path_or_text and '=' not in path_or_text and len(path_or_text)<256 and Path(path_or_text).is_file():
        return load_config_toml(Path(path_or_text))
    else:
        text = str(path_or_text or '')
    if len(text.encode('utf-8'))>65536:raise ValueError('Configuration exceeds 64 KiB')
    if tomllib is not None:
        return tomllib.loads(text)
    return _parse_minimal_toml(text)


def get_tool_approval_reviewer(config: dict, tool_name: str) -> str | None:
    if not isinstance(config, dict):
        raise ValueError('Approval configuration must be an object')
    tools = config.get('tools', {})
    if not isinstance(tools, dict):
        raise ValueError('Approval tools must be an object')
    entry = tools.get(tool_name, {})
    if not isinstance(entry, dict):
        raise ValueError('Tool approval entry must be an object')
    if 'approval_reviewer' not in entry:
        return None
    reviewer = entry['approval_reviewer']
    if not isinstance(reviewer, str) or not reviewer.strip():
        raise ValueError('approval_reviewer must be a nonempty reviewer ID')
    return reviewer.strip()


def review_tool_call(config: dict, tool_name: str, args: dict, reviewers: dict | None = None) -> dict:
    import copy
    reviewer_id = get_tool_approval_reviewer(config, tool_name)
    if not reviewer_id:
        return {'approved': True, 'reviewer': None}
    callback = (reviewers or {}).get(reviewer_id)
    if not callable(callback):
        return {'approved': False, 'reviewer': reviewer_id, 'reason': 'Configured tool reviewer is unavailable'}
    try:
        result = callback({'tool': tool_name, 'args': copy.deepcopy(args), 'reviewer': reviewer_id})
    except Exception:
        return {'approved': False, 'reviewer': reviewer_id, 'reason': 'Configured tool reviewer failed'}
    import inspect
    if inspect.iscoroutine(result):
        result.close()
        return {'approved':False,'reviewer':reviewer_id,'reason':'Runtime tool reviewers must be synchronous'}
    approved = result is True or (isinstance(result, dict) and result.get('approved') is True)
    reason = result.get('reason') if isinstance(result, dict) else None
    return {'approved': approved, 'reviewer': reviewer_id,
            'reason': reason[:512] if isinstance(reason, str) else ('Explicit approval received' if approved else 'Explicit approval required')}
