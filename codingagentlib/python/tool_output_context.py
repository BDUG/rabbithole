"""Bound large successful tool results in model-facing event views."""
import copy
import hashlib
import json
from .guardrails import redact_value


def project_tool_output_events(events, *, max_bytes=8192, spill=None):
    if not isinstance(events, (list, tuple)) or type(max_bytes) is not int or not 64 <= max_bytes <= 1_000_000 or (spill is not None and not callable(spill)):
        raise ValueError('Invalid tool-output context options')
    projected = []
    for event in events:
        item = copy.deepcopy(event)
        value = item.get('value') if isinstance(item, dict) else None
        if item.get('kind') != 'tool_result' or not isinstance(value, dict) or value.get('ok') is not True or value.get('tool') == 'read_tool_output' or 'result' not in value:
            projected.append(item)
            continue
        safe_result = redact_value(value['result'])
        encoded = json.dumps(safe_result, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
        if len(encoded) <= max_bytes:
            projected.append(item)
            continue
        digest = hashlib.sha256(encoded).hexdigest()
        reference = spill(encoded, {'sessionId': item.get('sessionId'), 'callId': value.get('callId'), 'tool': value.get('tool'), 'bytes': len(encoded), 'sha256': digest}) if spill else None
        if reference is not None and not isinstance(reference, dict):
            raise ValueError('Tool-output spill callback must return an object reference or None')
        value['result'] = {
            'format': 'codingagentlib/tool-output-ref/v1',
            'preview': encoded[:max_bytes].decode('utf-8', errors='ignore'),
            'bytes': len(encoded),
            'sha256': digest,
            'truncated': True,
            **({'reference': redact_value(copy.deepcopy(reference))} if reference is not None else {}),
        }
        projected.append(item)
    return projected


def page_tool_output(result, *, call_id, tool, offset=0, limit=1500):
    """Return a redacted JSON page of a retained tool result."""
    if not isinstance(call_id, str) or not 1 <= len(call_id) <= 200 or not isinstance(tool, str) or not 1 <= len(tool) <= 100:
        raise ValueError('Invalid tool-output page identity')
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 2000:
        raise ValueError('Invalid tool-output page bounds')
    content = json.dumps(redact_value(result), ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
    chars = list(content)
    if offset > len(chars):
        raise ValueError('Tool output offset exceeds the available result')
    end = min(offset + limit, len(chars))
    return {'format': 'codingagentlib/tool-output-page/v1', 'callId': call_id, 'tool': tool,
        'content': ''.join(chars[offset:end]), 'offset': offset, 'nextOffset': end,
        'totalCharacters': len(chars), 'sha256': hashlib.sha256(content.encode('utf-8')).hexdigest(),
        'done': end == len(chars)}
