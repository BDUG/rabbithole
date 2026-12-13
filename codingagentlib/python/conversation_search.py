"""Bounded BM25 search over session events and Wisper conversation archives."""
import math
import re

from .guardrails import redact_secrets, redact_value

_TOKEN = re.compile(r"[\w]+", re.UNICODE)


def _tokens(value):
    return _TOKEN.findall(str(value or '').lower())


def _flatten(value, output):
    if isinstance(value, str):
        output.append(value)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _flatten(item, output)
    elif isinstance(value, dict):
        for key, item in value.items():
            output.append(str(key))
            _flatten(item, output)


def _rows(source):
    if isinstance(source, list):
        return [('event', index, event) for index, event in enumerate(source)]
    if not isinstance(source, dict):
        raise ValueError('Conversation source must be an event array, session snapshot or Wisper archive')
    rows = []
    for field, kind in (('events', 'event'), ('agentEvents', 'agentEvent'), ('messages', 'message')):
        values = source.get(field)
        if isinstance(values, list):
            rows.extend((kind, index, event) for index, event in enumerate(values))
    return rows


def _preview(text, query_terms, maximum=240):
    clean = re.sub(r'\s+', ' ', redact_secrets(text)).strip()
    if len(clean) <= maximum:
        return clean
    lower = clean.lower()
    positions = [position for term in query_terms if (position := lower.find(term)) >= 0]
    found = min(positions, default=0)
    start = max(0, min(found - maximum // 3, len(clean) - maximum))
    return ('…' if start else '') + clean[start:start + maximum] + ('…' if start + maximum < len(clean) else '')


def search_conversation(source, query, *, limit=10, k1=1.2, b=0.75):
    """Search full event/message text and return ranked, redacted source references."""
    if not isinstance(query, str) or not query.strip() or len(query) > 4000:
        raise ValueError('Conversation search query must contain 1..4000 characters')
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError('Conversation search limit must be 1..100')
    if not isinstance(k1, (int, float)) or not math.isfinite(k1) or not 0 < k1 <= 3 or not isinstance(b, (int, float)) or not math.isfinite(b) or not 0 <= b <= 1:
        raise ValueError('Invalid BM25 parameters')
    query_terms = _tokens(query)
    if not query_terms:
        return []
    documents = []
    for source_kind, index, event in _rows(source):
        if not isinstance(event, dict):
            continue
        kind = event.get('kind') or event.get('type') or source_kind
        payload = redact_value(event.get('value', event.get('payload', event)))
        strings = [str(kind)]
        _flatten(payload, strings)
        if source_kind == 'message':
            _flatten(redact_value(event.get('content')), strings)
            _flatten(event.get('role'), strings)
        text = ' '.join(strings)
        terms = _tokens(text)
        if not terms:
            continue
        frequencies = {}
        for term in terms:
            frequencies[term] = frequencies.get(term, 0) + 1
        documents.append(dict(source=source_kind, index=index, event=event, kind=kind, text=text,
                              terms=terms, frequencies=frequencies))
    if not documents:
        return []
    average_length = sum(len(doc['terms']) for doc in documents) / len(documents)
    document_frequency = {}
    for doc in documents:
        for term in set(doc['terms']):
            document_frequency[term] = document_frequency.get(term, 0) + 1
    results = []
    for doc in documents:
        score = 0.0
        for term in query_terms:
            frequency = doc['frequencies'].get(term, 0)
            if not frequency:
                continue
            df = document_frequency[term]
            inverse_frequency = math.log(1 + (len(documents) - df + 0.5) / (df + 0.5))
            score += inverse_frequency * frequency * (k1 + 1) / (frequency + k1 * (1 - b + b * len(doc['terms']) / average_length))
        if score <= 0:
            continue
        event = doc['event']
        value = event.get('value') if isinstance(event.get('value'), dict) else {}
        payload = event.get('payload') if isinstance(event.get('payload'), dict) else {}
        results.append(dict(source=doc['source'], index=doc['index'],
                            id=event.get('id') or value.get('callId') or payload.get('callId'),
                            kind=doc['kind'], score=score, preview=_preview(doc['text'], query_terms)))
    results.sort(key=lambda result: (-result['score'], result['index'], result['source']))
    return results[:limit]
