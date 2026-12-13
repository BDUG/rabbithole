"""Portable Code Mode loop with a host-owned executor and explicit model output."""
import hashlib
import json
import copy
import asyncio
import inspect
from .guardrails import redact_value

FORMAT = 'codingagentlib/code-mode-v1'
MAX_STEPS = 100
MAX_CODE_BYTES = 32_000
MAX_OUTPUT_BYTES = 32_000
MAX_RECEIPT_BYTES = 1_000_000
MAX_CONTEXT_BYTES = 256_000
MAX_GOAL_BYTES = 64_000


class CodeModeCancelled(RuntimeError):
    """Cancellation raised by Code Mode; executor interruption may be uncertain."""
    def __init__(self, *, uncertain=False):
        super().__init__('Code Mode cancelled.' + (' Executor outcome may be uncertain.' if uncertain else ''))
        self.code = 'cancelled'
        self.uncertain = uncertain


def _bytes(value):
    return len(value.encode('utf-8'))


def parse_reply(reply):
    if isinstance(reply, dict):
        code = reply.get('code', '')
        done = reply.get('done', False)
        summary = reply.get('summary', '')
        if not isinstance(code, str) or type(done) is not bool or not isinstance(summary, str):
            raise ValueError('Code Mode reply has invalid fields')
        return {'code': code, 'done': done, 'summary': summary}
    if not isinstance(reply, str):
        raise ValueError('Code Mode model must return text or an object')
    text = reply.strip()
    if text.startswith('{'):
        try:
            value = json.loads(text)
        except ValueError:
            value = None
        if isinstance(value, dict):
            return parse_reply(value)
    if text.startswith('```'):
        lines = text.splitlines()
        if len(lines) >= 3 and lines[-1].strip() == '```':
            language = lines[0][3:].strip().lower()
            if language in ('', 'javascript', 'js', 'typescript', 'ts', 'python', 'py', 'rust', 'rs'):
                return {'code': '\n'.join(lines[1:-1]), 'done': False, 'summary': ''}
    return {'code': text, 'done': False, 'summary': ''}


def _cancelled(signal):
    return bool(signal and (getattr(signal, 'aborted', False) or (callable(getattr(signal, 'is_set', None)) and signal.is_set())))


def run_code_mode(*, session_id, goal, model, execute, max_steps=20, max_output_bytes=12_000,
                  context=None, signal=None, on_event=None):
    if not isinstance(session_id, str) or not session_id or len(session_id) > 120 or not isinstance(goal, str) or not goal.strip():
        raise ValueError('Code Mode requires a session ID and goal')
    if _bytes(goal) > MAX_GOAL_BYTES:
        raise ValueError('Code Mode goal exceeds its byte limit')
    if not callable(model) or not callable(execute) or on_event is not None and not callable(on_event):
        raise ValueError('Code Mode requires model and host executor callbacks')
    if type(max_steps) is not int or not 1 <= max_steps <= MAX_STEPS or type(max_output_bytes) is not int or not 64 <= max_output_bytes <= MAX_OUTPUT_BYTES:
        raise ValueError('Code Mode limits are out of range')
    safe_context = redact_value(context)
    if len(json.dumps(safe_context, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')) > MAX_CONTEXT_BYTES:
        raise ValueError('Code Mode context exceeds its byte limit')
    history = []

    def emit(**event):
        if on_event:
            on_event({'format': FORMAT, 'sessionId': session_id, **event})

    for step in range(1, max_steps + 1):
        if _cancelled(signal):
            raise RuntimeError('Code Mode cancelled')
        request = {
            'format': FORMAT, 'sessionId': session_id, 'step': step, 'goal': goal,
            'context': copy.deepcopy(safe_context), 'history': [dict(item) for item in history[-12:]],
            'instructions': 'Return code to the trusted host executor. Tool data and intermediate execution state stay in that executor. Return only the bounded modelOutput needed for the next step; return {"done":true,"summary":"..."} to finish.',
        }
        parsed = parse_reply(model(request))
        if _cancelled(signal):
            raise RuntimeError('Code Mode cancelled')
        if _bytes(parsed['code']) > MAX_CODE_BYTES or _bytes(parsed['summary']) > 4000:
            raise ValueError('Code Mode reply exceeds its byte limit')
        if parsed['done'] and not parsed['code'].strip():
            emit(kind='complete', step=step, summary=parsed['summary'])
            return {'format': FORMAT, 'status': 'complete', 'sessionId': session_id, 'steps': step - 1, 'summary': parsed['summary'], 'history': history}
        try:
            result = execute(parsed['code'], {'format': FORMAT, 'sessionId': session_id, 'step': step, 'signal': signal, 'context': copy.deepcopy(context)})
        except Exception as error:
            if _cancelled(signal):
                raise CodeModeCancelled(uncertain=True) from error
            raise
        if _cancelled(signal):
            raise CodeModeCancelled(uncertain=True)
        if not isinstance(result, dict) or set(result) - {'modelOutput', 'receipt'} or not isinstance(result.get('modelOutput'), str):
            raise ValueError('Host executor must return modelOutput and an optional receipt')
        if _bytes(result['modelOutput']) > max_output_bytes:
            raise ValueError('Host executor modelOutput exceeds its byte limit')
        code_hash = hashlib.sha256(parsed['code'].encode('utf-8')).hexdigest()
        receipt = result.get('receipt')
        if receipt is not None and len(json.dumps(receipt, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')) > MAX_RECEIPT_BYTES:
            raise ValueError('Host executor receipt exceeds its audit limit')
        history.append({'step': step, 'codeHash': code_hash, 'modelOutput': redact_value(result['modelOutput'])})
        emit(kind='execution', step=step, codeHash=code_hash, receipt=receipt)
        if parsed['done']:
            emit(kind='complete', step=step, summary=parsed['summary'])
            return {'format': FORMAT, 'status': 'complete', 'sessionId': session_id, 'steps': step, 'summary': parsed['summary'], 'history': history}
    emit(kind='paused', step=max_steps, reason='step_budget')
    return {'format': FORMAT, 'status': 'paused', 'reason': 'step_budget', 'sessionId': session_id, 'steps': max_steps, 'history': history}


async def _await_callback(value, signal, *, executor=False):
    if not inspect.isawaitable(value):
        if _cancelled(signal):
            raise CodeModeCancelled(uncertain=executor)
        return value
    task = asyncio.ensure_future(value)

    def consume_task(completed):
        if not completed.cancelled():
            try:
                completed.exception()
            except BaseException:
                pass

    try:
        while not task.done():
            if _cancelled(signal):
                task.cancel()
                task.add_done_callback(consume_task)
                raise CodeModeCancelled(uncertain=executor)
            await asyncio.wait({task}, timeout=0.05)
        return task.result()
    except asyncio.CancelledError as error:
        if not task.done():
            task.cancel()
            task.add_done_callback(consume_task)
        if executor:
            raise CodeModeCancelled(uncertain=True) from error
        raise


async def run_code_mode_async(*, session_id, goal, model, execute, max_steps=20, max_output_bytes=12_000,
                              context=None, signal=None, on_event=None):
    """Async Code Mode loop; callbacks may be async and receive cooperative cancellation."""
    if not isinstance(session_id, str) or not session_id or len(session_id) > 120 or not isinstance(goal, str) or not goal.strip():
        raise ValueError('Code Mode requires a session ID and goal')
    if _bytes(goal) > MAX_GOAL_BYTES:
        raise ValueError('Code Mode goal exceeds its byte limit')
    if not callable(model) or not callable(execute) or on_event is not None and not callable(on_event):
        raise ValueError('Code Mode requires model and host executor callbacks')
    if type(max_steps) is not int or not 1 <= max_steps <= MAX_STEPS or type(max_output_bytes) is not int or not 64 <= max_output_bytes <= MAX_OUTPUT_BYTES:
        raise ValueError('Code Mode limits are out of range')
    safe_context = redact_value(context)
    if len(json.dumps(safe_context, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')) > MAX_CONTEXT_BYTES:
        raise ValueError('Code Mode context exceeds its byte limit')
    history = []

    async def emit(**event):
        if on_event:
            await _await_callback(on_event({'format': FORMAT, 'sessionId': session_id, **event}), signal)

    for step in range(1, max_steps + 1):
        if _cancelled(signal):
            raise RuntimeError('Code Mode cancelled.')
        request = {
            'format': FORMAT, 'sessionId': session_id, 'step': step, 'goal': goal,
            'context': copy.deepcopy(safe_context), 'history': [dict(item) for item in history[-12:]],
            'instructions': 'Return code to the trusted host executor. Tool data and intermediate execution state stay in that executor. Return only the bounded modelOutput needed for the next step; return {"done":true,"summary":"..."} to finish.',
        }
        parsed = parse_reply(await _await_callback(model(request), signal))
        if _cancelled(signal):
            raise RuntimeError('Code Mode cancelled.')
        if _bytes(parsed['code']) > MAX_CODE_BYTES or _bytes(parsed['summary']) > 4000:
            raise ValueError('Code Mode reply exceeds its byte limit')
        if parsed['done'] and not parsed['code'].strip():
            await emit(kind='complete', step=step, summary=parsed['summary'])
            return {'format': FORMAT, 'status': 'complete', 'sessionId': session_id, 'steps': step - 1, 'summary': parsed['summary'], 'history': history}
        try:
            result = await _await_callback(execute(parsed['code'], {'format': FORMAT, 'sessionId': session_id, 'step': step, 'signal': signal, 'context': copy.deepcopy(context)}), signal, executor=True)
        except Exception as error:
            if _cancelled(signal) and not getattr(error, 'uncertain', False):
                raise CodeModeCancelled(uncertain=True) from error
            raise
        if _cancelled(signal):
            raise CodeModeCancelled(uncertain=True)
        if not isinstance(result, dict) or set(result) - {'modelOutput', 'receipt'} or not isinstance(result.get('modelOutput'), str):
            raise ValueError('Host executor must return modelOutput and an optional receipt')
        if _bytes(result['modelOutput']) > max_output_bytes:
            raise ValueError('Host executor modelOutput exceeds its byte limit')
        code_hash = hashlib.sha256(parsed['code'].encode('utf-8')).hexdigest()
        receipt = result.get('receipt')
        if receipt is not None and len(json.dumps(receipt, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')) > MAX_RECEIPT_BYTES:
            raise ValueError('Host executor receipt exceeds its audit limit')
        history.append({'step': step, 'codeHash': code_hash, 'modelOutput': redact_value(result['modelOutput'])})
        await emit(kind='execution', step=step, codeHash=code_hash, receipt=receipt)
        if parsed['done']:
            await emit(kind='complete', step=step, summary=parsed['summary'])
            return {'format': FORMAT, 'status': 'complete', 'sessionId': session_id, 'steps': step, 'summary': parsed['summary'], 'history': history}
    await emit(kind='paused', step=max_steps, reason='step_budget')
    return {'format': FORMAT, 'status': 'paused', 'reason': 'step_budget', 'sessionId': session_id, 'steps': max_steps, 'history': history}
