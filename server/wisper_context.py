"""Bound the shared chat's prior conversation using a local token estimate."""
from __future__ import annotations

from functools import lru_cache

ENCODING = 'cl100k_base'
DEFAULT_HISTORY_TOKEN_BUDGET = 4096
MIN_HISTORY_TOKEN_BUDGET = 256
MAX_HISTORY_TOKEN_BUDGET = 16384
_SUMMARY_PREFIX = 'Earlier conversation excerpts (partial, oldest-to-newest):'


@lru_cache(maxsize=1)
def _encoding():
    try:
        import tiktoken
        return tiktoken.get_encoding(ENCODING)
    except Exception:
        # tiktoken is optional. Its encoding data may also be unavailable offline.
        return None


def _text_content(message):
    content = message.get('content')
    if not isinstance(content, str):
        return None
    return content


def _message_tokens(message, encoding):
    content = _text_content(message)
    if content is None:
        return None
    role = message.get('role') if isinstance(message.get('role'), str) else ''
    # Four tokens cover the role and approximate per-message framing. Providers
    # use different wire formats, so this is a bounded estimate, not billing.
    return len(encoding.encode_ordinary(role + '\n' + content)) + 4


def _truncate_text(text, token_budget, encoding):
    marker = '\n[message clipped]'
    if token_budget <= 0:
        return ''
    if len(encoding.encode_ordinary(text)) <= token_budget:
        return text
    marker_tokens = len(encoding.encode_ordinary(marker))
    if marker_tokens >= token_budget:
        return ''
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        candidate = text[:middle] + marker
        if len(encoding.encode_ordinary(candidate)) <= token_budget:
            low = middle
        else:
            high = middle - 1
    return text[:low] + marker if low else ''


def project_messages(messages, token_budget=DEFAULT_HISTORY_TOKEN_BUDGET):
    """Keep the system/current messages whole and cap only prior text history.

    The browser already bounds Wisper history by characters. This relay pass
    uses cl100k_base when installed to enforce a more consistent history budget.
    Unsupported or unavailable tokenization leaves messages untouched.
    """
    if type(token_budget) is not int or not MIN_HISTORY_TOKEN_BUDGET <= token_budget <= MAX_HISTORY_TOKEN_BUDGET:
        raise ValueError('Wisper history token budget must be between 256 and 16384')
    if not isinstance(messages, list) or len(messages) < 2 or any(not isinstance(item, dict) for item in messages):
        return messages, {'counter': 'unavailable', 'historyTokens': None, 'historyBudget': token_budget, 'removedMessages': 0}

    history = messages[1:-1]
    if not history:
        return messages, {'counter': 'none', 'historyTokens': 0, 'historyBudget': token_budget, 'removedMessages': 0, 'clippedMessages': 0}
    encoding = _encoding()
    if encoding is None:
        return messages, {'counter': 'character-fallback', 'encoding': ENCODING, 'historyTokens': None, 'historyBudget': token_budget, 'removedMessages': 0}
    costs = [_message_tokens(item, encoding) for item in history]
    if any(cost is None for cost in costs):
        return messages, {'counter': 'unsupported-content', 'encoding': ENCODING, 'historyTokens': None, 'historyBudget': token_budget, 'removedMessages': 0}
    before = sum(costs)
    if before <= token_budget:
        return messages, {'counter': ENCODING, 'historyTokens': before, 'originalHistoryTokens': before, 'historyBudget': token_budget, 'removedMessages': 0, 'clippedMessages': 0}

    kept = []
    remaining = token_budget
    clipped_messages = 0
    start = 0
    if history:
        first_text = history[0]['content']
        is_summary = first_text.startswith(_SUMMARY_PREFIX)
        if is_summary or history[0].get('role') == 'user':
            role = history[0].get('role') if isinstance(history[0].get('role'), str) else ''
            framing = len(encoding.encode_ordinary(role + '\n')) + 4
            prefix_limit = token_budget if len(history) == 1 else min(1024 if is_summary else 512, token_budget // 4)
            prefix_budget = max(1, prefix_limit - framing)
            clipped = _truncate_text(first_text, prefix_budget, encoding)
            prefix = {**history[0], 'content': clipped}
            prefix_cost = _message_tokens(prefix, encoding) if clipped else 0
            if prefix_cost and prefix_cost <= remaining:
                kept.append(prefix)
                remaining -= prefix_cost
                clipped_messages += int(clipped != first_text)
            start = 1

    retained_recent = []
    for message in reversed(history[start:]):
        cost = _message_tokens(message, encoding)
        if cost <= remaining:
            retained_recent.append(message)
            remaining -= cost
            continue
        if not retained_recent and remaining > 8:
            role = message.get('role') if isinstance(message.get('role'), str) else ''
            content_budget = remaining - len(encoding.encode_ordinary(role + '\n')) - 4
            clipped = _truncate_text(message['content'], content_budget, encoding)
            if clipped:
                retained_recent.append({**message, 'content': clipped})
                clipped_messages += int(clipped != message['content'])
        break

    kept.extend(reversed(retained_recent))
    projected = [*messages[:1], *kept, *messages[-1:]]
    after = sum(_message_tokens(item, encoding) or 0 for item in kept)
    return projected, {
        'counter': ENCODING,
        'historyTokens': after,
        'historyBudget': token_budget,
        'originalHistoryTokens': before,
        'removedMessages': len(history) - len(kept),
        'clippedMessages': clipped_messages,
    }
