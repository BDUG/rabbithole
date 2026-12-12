"""High-level ReAct (Reason + Act + Observe + Reflect) coding-agent driver.

Builds on :class:`codingagentlib.python.agent.Agent` and the guarded workspace
runtime while adding:

- Context compaction for long runs (keeps recent events verbatim, summarizes
  older events with ``read_history`` recovery pointers).
- Deterministic ``workingBrief`` and ``decisionGuidance`` ledgers derived from
  actual observations.
- Automatic long-term memory recall + scratchpad injection (via
  ``MemoryManager``) and automatic episode/lesson capture on completion.
- Optional multi-action turn batching (``actions: [...]``): consecutive
  actions are executed one by one through the normal audited ``Agent`` turn
  cycle, stopping immediately on failure or revision conflict.
- Action-cycle / stall detection and structured repair hints on invalid model
  replies or rejected completions.
- Wall-clock, model-call and tool-call budgets plus cancellation and rich
  lifecycle callbacks.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import time

from .agent import Agent
from .decision_model import consult_decision_model, resolve_mode
from .result_judge import evaluate_result, resolve_judge_mode

EDIT_TOOLS = {'write_file', 'replace_text', 'apply_edits', 'apply_patch', 'delete_file', 'write_script', 'delete_script', 'restore_file'}
COMMAND_TOOLS = {'run_command', 'run_script', 'script_run'}


def _canonical(value):
    if isinstance(value, list):
        return [_canonical(v) for v in value]
    if isinstance(value, dict):
        return {k: _canonical(value[k]) for k in sorted(value)}
    return value


def _signature(action):
    return json.dumps(_canonical({'tool': action.get('tool'), 'args': action.get('args', {})}), sort_keys=True, separators=(',', ':'))


def _failed(obs):
    res = obs.get('result') or {}
    return (obs.get('ok') is False
            or (obs.get('checks') or {}).get('passed') is False
            or bool(res.get('timedOut'))
            or bool(res.get('cancelled'))
            or (isinstance(res.get('exitCode'), int) and res['exitCode'] != 0))


_VOLATILE_RESULT_FIELDS = {'jobId', 'finishedAt', 'durationMs', 'stdoutNextOffset', 'stderrNextOffset'}
_PERMISSION_ERROR = re.compile(r'permission|not allowed|not permitted|allowlist|disabled|denied|approval', re.I)


def _observation_fingerprint(value):
    raw_result = value.get('result')
    result = ({key: item for key, item in raw_result.items() if key not in _VOLATILE_RESULT_FIELDS}
              if isinstance(raw_result, dict) else raw_result)
    stable = {
        'ok': value.get('ok'),
        'error': value.get('error'),
        'code': value.get('code'),
        'checks': value.get('checks'),
        'result': result,
    }
    encoded = json.dumps(_canonical(stable), ensure_ascii=False, sort_keys=True, separators=(',', ':'), default=str)
    return hashlib.sha256(encoded.encode('utf-8')).hexdigest()


def _action_failure_budget(events, action, *, limit=3):
    """Count unresolved failures for the exact tool/arguments since the last success."""
    signature = _signature(action)
    boundary = 0
    for index in range(len(events) - 1, -1, -1):
        event = events[index]
        if event.get('kind') == 'user' and (event.get('value') or {}).get('status') == 'follow_up':
            boundary = index + 1
            break
    actions = {}
    failures = 0
    permission_denied = False
    for event in events[boundary:]:
        value = event.get('value') or {}
        if event.get('kind') == 'user_action' and value.get('operation') in {'script_write', 'script_delete', 'restore_file'}:
            failures = 0
            continue
        if event.get('kind') == 'action' and value.get('id'):
            actions[value['id']] = value
        elif event.get('kind') == 'observation' and not value.get('parentCallId'):
            if value.get('ok') is True and value.get('tool') in EDIT_TOOLS:
                failures = 0
            previous = actions.get(value.get('id'))
            if not previous or _signature(previous) != signature:
                continue
            if _failed(value):
                failures += 1
                message = str(value.get('error') or value.get('code') or '')
                permission_denied = permission_denied or bool(_PERMISSION_ERROR.search(message))
            else:
                failures = 0
                permission_denied = False
    return {'failures': failures, 'limit': limit, 'permissionDenied': permission_denied,
            'blocked': permission_denied or failures >= limit}


def _working_brief(events):
    actions, files, commands, recent_actions = {}, {}, [], []
    last_edit, latest_instruction = -1, None
    latest_observation, task_progress, latest_reflection = None, None, None
    for index, event in enumerate(events):
        val = event.get('value') or {}
        kind = event.get('kind')
        if kind == 'user' and val.get('status') == 'follow_up':
            latest_instruction = {'eventIndex': event.get('index', index), 'text': str(val.get('text', ''))[:500]}
        elif kind == 'assistant':
            if isinstance(val.get('tasks'), list):
                declared = [task for task in val['tasks'] if isinstance(task, dict) and isinstance(task.get('id'), str) and isinstance(task.get('status'), str)]
                task_progress = {
                    'items': [{'id': task['id'][:80], 'title': str(task.get('title', ''))[:200], 'status': task['status'][:24]} for task in declared[:30]],
                    'remaining': sum(task['status'] != 'done' for task in declared),
                    'note': 'Model-reported task state; not verification evidence.',
                }
            reflection = val.get('reflection')
            if isinstance(reflection, dict):
                latest_reflection = {
                    key: str(reflection[key])[:500]
                    for key in ('observation', 'adjustment') if isinstance(reflection.get(key), str)
                }
                if isinstance(reflection.get('evidenceIds'), list):
                    latest_reflection['evidenceIds'] = [item for item in reflection['evidenceIds'] if isinstance(item, str)][:8]
        elif kind == 'action' and val.get('id'):
            actions[val['id']] = val
        elif kind == 'observation' and not val.get('parentCallId'):
            tool = val.get('tool')
            args = (actions.get(val.get('id')) or {}).get('args') or {}
            result = val.get('result') or {}
            latest_observation = {
                'callId': val.get('id'), 'tool': tool, 'ok': val.get('ok') is True,
                'code': val.get('code'),
                'exitCode': result.get('exitCode'), 'timedOut': bool(result.get('timedOut')),
                'cancelled': bool(result.get('cancelled')),
                'checksPassed': (val.get('checks') or {}).get('passed'),
                'jobId': result.get('jobId'),
            }
            recent_actions.append({
                'callId': val.get('id'), 'tool': tool,
                'ok': val.get('ok') is True, 'failed': _failed(val),
                'exitCode': result.get('exitCode'), 'jobId': result.get('jobId'),
            })
            if val.get('ok') and tool in EDIT_TOOLS:
                last_edit = index
                path = args.get('path') or (val.get('result') or {}).get('path')
                if path:
                    files[path] = {'path': path, 'tool': tool, 'callId': val.get('id')}
            if tool in COMMAND_TOOLS:
                res = val.get('result') or {}
                passed = val.get('ok') is True and (val.get('checks') or {}).get('passed') is not False and res.get('exitCode') == 0 and not res.get('timedOut') and not res.get('cancelled')
                commands.append({'callId': val.get('id'), 'tool': tool, 'jobId': res.get('jobId'), 'exitCode': res.get('exitCode'), 'passed': passed, 'index': index})
    latest = commands[-1] if commands else None
    return {
        'changedFiles': list(files.values())[-20:],
        'changedFileCount': len(files),
        'latestInstruction': latest_instruction,
        'latestObservation': latest_observation,
        'recentActions': recent_actions[-8:],
        'taskProgress': task_progress,
        'latestPublicReflection': latest_reflection,
        'latestCommand': ({k: v for k, v in latest.items() if k != 'index'} | {'afterLatestEdit': latest['index'] > last_edit}) if latest else None,
        'verificationPending': last_edit >= 0 and (latest is None or not latest['passed'] or latest['index'] < last_edit),
    }


def _detect_loop(events, *, window=24):
    start = 0
    for idx in range(len(events) - 1, -1, -1):
        ev = events[idx]
        if ev.get('kind') == 'user' and (ev.get('value') or {}).get('status') == 'follow_up':
            start = idx + 1
            break
    actions, tail_obs = {}, []
    for event in events[start:]:
        val = event.get('value') or {}
        if val.get('parentCallId'):
            continue
        if event.get('kind') == 'action' and val.get('id'):
            actions[val['id']] = val
        elif event.get('kind') == 'observation' and val.get('id') in actions:
            tail_obs.append((actions[val['id']], val))
            if len(tail_obs) > window:
                tail_obs.pop(0)
    history = []
    for action, val in tail_obs:
        history.append((_signature(action), _observation_fingerprint(val)))
    for period in range(1, 5):
        if len(history) >= period * 3:
            tail = history[-period * 3:]
            if all(tail[i] == tail[i % period] for i in range(len(tail))):
                return {'detected': True, 'period': period, 'repetitions': 3,
                        'note': 'The last %d action(s) repeated 3 times with the same result. Change approach, inspect outputs, or ask/finish partial.' % period}
    return None


def _compact_events(events, *, max_events=36, keep_recent=16, max_chars=60000):
    if len(events) <= max_events and len(json.dumps(events, ensure_ascii=False)) <= max_chars:
        return events, None
    cutoff = max(0, len(events) - keep_recent)
    older, recent = events[:cutoff], events[cutoff:]
    actions = {}
    summary_lines = []
    for ev in older:
        kind = ev.get('kind')
        val = ev.get('value') or {}
        if kind == 'action' and val.get('id'):
            actions[val['id']] = val
        elif kind == 'observation' and not val.get('parentCallId'):
            tool = val.get('tool')
            args = (actions.get(val.get('id')) or {}).get('args') or {}
            target = args.get('path') or args.get('command') or args.get('id') or args.get('query') or ''
            res = val.get('result') or {}
            status = 'ok' if not _failed(val) else ('err:' + str(val.get('error') or res.get('exitCode') or 'failed')[:80])
            summary_lines.append(f"#{ev.get('index')} {tool}({str(target)[:60]}) -> {status}")
        elif kind == 'user' and isinstance(val, dict) and val.get('status') == 'follow_up':
            summary_lines.append(f"#{ev.get('index')} FOLLOW_UP: {str(val.get('text', ''))[:160]}")
        elif kind == 'assistant' and val.get('status') in ('ask', 'done'):
            summary_lines.append(f"#{ev.get('index')} {val.get('status')}: {str(val.get('question') or val.get('summary') or '')[:120]}")
    ledger = {
        'compactedEvents': len(older),
        'keptRecentEvents': len(recent),
        'timeline': summary_lines[-40:],
        'note': 'Older events were compacted. Use read_history(index=...) to inspect any full historical event.',
    }
    return recent, ledger


def _decision_guidance(brief, events, loop_info):
    last_obs = next((e.get('value') for e in reversed(events) if e.get('kind') == 'observation' and not (e.get('value') or {}).get('parentCallId')), None)
    if loop_info:
        return {'phase': 'adapt', 'reason': loop_info['note']}
    if last_obs and _failed(last_obs):
        failure_text = str(last_obs.get('error') or last_obs.get('code') or '')
        if _PERMISSION_ERROR.search(failure_text):
            return {'phase': 'adapt', 'reason': 'The latest action was denied. Do not retry it unchanged; choose a permitted alternative or ask for the restriction to be resolved.'}
        result = last_obs.get('result') or {}
        if result.get('jobId') and (result.get('outputPaged') or result.get('outputLimited')):
            return {'phase': 'inspect_output', 'reason': 'The failed command output is incomplete. Read the retained stdout/stderr pages for this job before choosing a repair or retry.'}
        return {'phase': 'adapt', 'reason': 'The latest %s action failed. Diagnose the recorded observation or read retained logs before retrying.' % (last_obs.get('tool') or 'tool')}
    if brief.get('verificationPending'):
        return {'phase': 'verify', 'reason': 'Edits were made after the last passing command. Run verification (run_command, run_script, or script_run) before completing.'}
    if not last_obs:
        return {'phase': 'sense', 'reason': 'Inspect workspace files, project knowledge, or recalled memory before editing.'}
    return {'phase': 'plan', 'reason': 'Proceed with the next step toward the goal, or conclude with status="done" once verified.'}


def _parse_response(raw):
    if isinstance(raw, dict):
        return copy.deepcopy(raw)
    if not isinstance(raw, str):
        raise ValueError('Model must return a dict or JSON string')
    text = raw.strip()
    if text.startswith('```'):
        lines = text.splitlines()
        if lines and lines[0].startswith('```'):
            lines = lines[1:]
        if lines and lines[-1].strip() == '```':
            lines = lines[:-1]
        text = '\n'.join(lines).strip()
    try:
        value = json.loads(text)
    except ValueError:
        start = text.find('{')
        if start < 0:
            raise ValueError('Expected a JSON object in model response') from None
        decoder = json.JSONDecoder()
        value, _ = decoder.raw_decode(text, start)
    if not isinstance(value, dict):
        raise ValueError('Model response must be a JSON object')
    return value


class ReactAgent:
    """Powerful ReAct loop over :class:`Agent` / :class:`Runtime`."""

    def __init__(
        self,
        workspace,
        commands=(),
        *,
        agent=None,
        exclusive_workspace=False,
        max_context_events=36,
        keep_recent_events=16,
        max_context_chars=60000,
        max_actions_per_turn=6,
        decision_model=None,
        decision_mode='auto',
        result_judge=None,
        judge_mode='auto',
        max_judge_retries=2,
        judge_on_error='fail',
        judge_precheck=True,
        _subagent_depth=0,
        **runtime_options,
    ):
        if type(max_judge_retries) is not int or not 0<=max_judge_retries<=100:
            raise ValueError('max_judge_retries must be 0..100')
        if judge_on_error not in ('allow','fail'):raise ValueError('judge_on_error must be allow or fail')
        if type(judge_precheck) is not bool:raise ValueError('judge_precheck must be boolean')
        if agent is not None:
            self.agent = agent
            self._owns_agent = False
        else:
            if exclusive_workspace:
                from .coding import Agent as CodingAgent
                self.agent = CodingAgent(workspace, commands, **runtime_options)
            else:
                self.agent = Agent(workspace, commands, **runtime_options)
            self._owns_agent = True
        self.runtime = self.agent.runtime
        self.max_context_events = max_context_events
        self.keep_recent_events = keep_recent_events
        self.max_context_chars = max_context_chars
        self.max_actions_per_turn = max_actions_per_turn
        self.decision_model = decision_model
        self.decision_mode = resolve_mode(decision_model, decision_mode)
        self.result_judge = result_judge
        self.judge_mode = resolve_judge_mode(result_judge, judge_mode)
        self.max_judge_retries = max_judge_retries
        self.judge_on_error = judge_on_error
        self.judge_precheck = judge_precheck
        self._subagent_depth = _subagent_depth

    def close(self):
        if self._owns_agent:
            self.agent.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def _emit(self, on_event, kind, **payload):
        if on_event:
            on_event({'kind': kind, **payload})

    def _emit_protocol(self, observer, stream_sink, kind, **payload):
        ev = {'kind': kind, **payload}
        if observer is not None:
            observer.on_event(ev)
        if stream_sink is not None:
            stream_sink(ev)

    def _build_request(self, raw_request, *, repair_hint=None):
        req = copy.deepcopy(raw_request)
        events = req.get('events') or []
        brief = _working_brief(events)
        loop_info = _detect_loop(events)
        recent, compacted = _compact_events(
            events,
            max_events=self.max_context_events,
            keep_recent=self.keep_recent_events,
            max_chars=self.max_context_chars,
        )
        req['events'] = recent
        if compacted is not None:
            req['compactedHistory'] = compacted
        req['workingBrief'] = brief
        req['decisionGuidance'] = _decision_guidance(brief, events, loop_info)
        if loop_info is not None:
            req['loopWarning'] = loop_info
        if repair_hint is not None:
            req['repairHint'] = repair_hint
        if self._subagent_depth < 2 and isinstance(req.get('tools'), list):
            req['tools'].append({
                'name': 'spawn_agent',
                'description': 'Spawn a bounded child coding agent on the workspace for an isolated subtask. Inherits/caps parent permissions.',
                'arguments': {
                    'goal': 'clear subtask goal',
                    'role': 'optional sub-agent role (e.g. architect, implementer, tester, reviewer, optimizer)',
                    'allowEdits': 'optional boolean (capped by parent)',
                    'allowCommands': 'optional boolean (capped by parent)',
                    'maxSteps': 'optional integer 1..15, default 8',
                },
            })
        return req

    def run(
        self,
        goal,
        model,
        *,
        session_id=None,
        answer='',
        allow_edits=False,
        allow_commands=False,
        acceptance_rules=None,
        project=None,
        remember_sessions=None,
        decision_model=None,
        decision_mode=None,
        result_judge=None,
        judge_mode=None,
        max_judge_retries=None,
        judge_on_error=None,
        judge_precheck=None,
        max_steps=100,
        max_model_calls=100,
        max_elapsed_ms=600000,
        cancel_event=None,
        on_event=None,
        otel_tracer=None,
        stream_sink=None,
    ):
        if type(max_steps) is not int or not 1 <= max_steps <= 100000:
            raise ValueError('max_steps must be 1–100000')
        if type(max_model_calls) is not int or not 1 <= max_model_calls <= 100000:
            raise ValueError('max_model_calls must be 1–100000')
        active_decision_model = decision_model if decision_model is not None else self.decision_model
        active_decision_mode = resolve_mode(active_decision_model, decision_mode if decision_mode is not None else (self.decision_mode if decision_model is None else 'auto'))
        active_judge = result_judge if result_judge is not None else self.result_judge
        active_judge_mode = resolve_judge_mode(active_judge, judge_mode if judge_mode is not None else (self.judge_mode if result_judge is None else 'auto'))
        active_judge_retries = self.max_judge_retries if max_judge_retries is None else max_judge_retries
        active_judge_on_error = self.judge_on_error if judge_on_error is None else judge_on_error
        active_judge_precheck = self.judge_precheck if judge_precheck is None else judge_precheck
        if type(active_judge_retries) is not int or not 0<=active_judge_retries<=100:
            raise ValueError('max_judge_retries must be 0..100')
        if active_judge_on_error not in ('allow','fail'):raise ValueError('judge_on_error must be allow or fail')
        if type(active_judge_precheck) is not bool:raise ValueError('judge_precheck must be boolean')
        if session_id is None:
            session = self.agent.start(
                goal,
                allow_edits=allow_edits,
                allow_commands=allow_commands,
                acceptance_rules=acceptance_rules,
                project=project,
                remember_sessions=remember_sessions,
            )
            session_id = session['id']
        else:
            session = self.agent.dispatch({'op': 'resume', 'session': session_id})
            # Restore saved sandbox permissions and workspace root automatically on resume
            if session.get('workspaceRoot') and hasattr(self.runtime, 'root'):
                session.setdefault('resumedWorkspaceRoot', str(self.runtime.root))
            if answer:
                self.agent.dispatch({'op': 'event', 'session': session_id, 'value': {'status': 'follow_up', 'text': answer}})
            elif goal and goal != session.get('goal'):
                self.agent.dispatch({'op': 'event', 'session': session_id, 'value': {'status': 'follow_up', 'text': goal}})
        # Preserve workspaceRoot and queued child replies across turns/interruptions
        sess_obj = self.runtime.get(session_id)
        if not sess_obj.get('workspaceRoot'):
            sess_obj['workspaceRoot'] = str(self.runtime.root)
            self.runtime.persist(sess_obj)
        self.agent.invalid[session_id] = 0
        otel_observer = None
        if otel_tracer is not None:
            from .otel_genai import ReactOtelObserver
            otel_observer = ReactOtelObserver(otel_tracer)
        sink_fn = stream_sink.emit if hasattr(stream_sink, 'emit') else stream_sink
        self._emit_protocol(otel_observer, sink_fn, 'start', sessionId=session_id, goal=goal)

        started = time.monotonic()
        model_calls = 0
        steps_taken = 0
        repair_hint = None
        gate_rejections = 0
        judge_rejections = 0
        judge_cache = {}
        last_judgment = None

        def pause_for_repeated_action(action, step):
            if not isinstance(action, dict):
                return None
            budget = _action_failure_budget(self.runtime.get(session_id).get('events', []), action)
            if not budget['blocked']:
                return None
            if budget['permissionDenied']:
                question = ('This exact action was denied by the current permission or allowlist policy. '
                            'It was not retried. Resolve the restriction or choose a permitted alternative.')
                reason = 'permission_denied'
            else:
                question = ('This exact action failed three times without a successful retry. Inspect the recorded '
                            'failures and choose a different approach, correct the environment, or provide follow-up instructions.')
                reason = 'repeated_action_failure'
            result = self.agent.submit(session_id, {
                'sessionId': session_id,
                'step': step,
                'status': 'ask',
                'plan': 'Paused an unchanged action after repeated failures.',
                'action': None,
                'question': question,
            })
            self._emit(on_event, 'recovery', sessionId=session_id, step=step, reason=reason, budget=budget)
            self._emit(on_event, 'observe', sessionId=session_id, step=step, result=result)
            return {**result, 'reason': reason, 'modelCalls': model_calls, 'steps': steps_taken}

        while steps_taken < max_steps and model_calls < max_model_calls:
            if cancel_event and cancel_event.is_set():
                self.runtime.cancel(self.runtime.get(session_id))
                return {'status': 'paused', 'reason': 'cancelled', 'sessionId': session_id, 'modelCalls': model_calls, 'steps': steps_taken}
            if max_elapsed_ms and (time.monotonic() - started) * 1000 >= max_elapsed_ms:
                self.runtime.cancel(self.runtime.get(session_id))
                return {'status': 'paused', 'reason': 'elapsed_budget', 'sessionId': session_id, 'modelCalls': model_calls, 'steps': steps_taken}

            raw_request = self.agent.next(session_id)
            request = self._build_request(raw_request, repair_hint=repair_hint)
            queued_replies = sess_obj.pop('queuedChildReplies', None)
            if queued_replies:
                request['queuedChildReplies'] = queued_replies
                self.runtime.persist(sess_obj)
            if last_judgment is not None:
                request['resultJudgment'] = last_judgment
            repair_hint = None
            if active_decision_mode in ('assist', 'gate'):
                decision = consult_decision_model(active_decision_model, request)
                request['decision'] = decision
                self._emit(on_event, 'decision', sessionId=session_id, step=request['step'], mode=active_decision_mode, decision=decision)
            self._emit(on_event, 'sense', sessionId=session_id, step=request['step'], guidance=request['decisionGuidance'])
            self._emit_protocol(otel_observer, sink_fn, 'step_start', sessionId=session_id, step=request['step'])

            model_calls += 1
            try:
                raw_reply = model(request)
            except BaseException:
                self.runtime.cancel(self.runtime.get(session_id))
                raise

            if cancel_event and cancel_event.is_set():
                self.runtime.cancel(self.runtime.get(session_id))
                return {'status': 'paused', 'reason': 'cancelled', 'sessionId': session_id, 'modelCalls': model_calls, 'steps': steps_taken}

            try:
                parsed = _parse_response(raw_reply)
            except ValueError as error:
                result = self.agent.submit(session_id, raw_reply if isinstance(raw_reply, str) else json.dumps(raw_reply))
                self._emit(on_event, 'repair', sessionId=session_id, step=request['step'], error=str(error), result=result)
                if result['status'] != 'retry':
                    return {**result, 'modelCalls': model_calls, 'steps': steps_taken}
                repair_hint = {'step': request['step'], 'error': str(error), 'note': 'Return a single valid JSON ModelResponse matching responseSchema.'}
                continue

            if active_decision_mode == 'gate' and parsed.get('status') in ('act', 'done'):
                gate_candidate = copy.deepcopy(parsed)
                if isinstance(gate_candidate.get('actions'),list) and gate_candidate['actions']:
                    gate_candidate['action']=gate_candidate.pop('actions')[0]
                gate = consult_decision_model(active_decision_model, request, candidate=gate_candidate)
                self._emit(on_event, 'decision_gate', sessionId=session_id, step=request['step'], decision=gate)
                if not gate['approve'] or gate['stopRecommended']:
                    gate_rejections += 1
                    if gate_rejections > 2:
                        self.runtime.cancel(self.runtime.get(session_id))
                        return {'status':'paused','reason':'decision_gate_rejected','sessionId':session_id,'modelCalls':model_calls,'steps':steps_taken}
                    self.agent.submit(session_id, json.dumps({'sessionId': session_id, 'step': request['step'], 'status': 'invalid_gate'}))
                    repair_hint = {'step': request['step'], 'source': 'decision_model', 'rationale': gate['rationale'] or 'Decision model rejected proposed action/completion.', 'strategy': gate['strategy']}
                    continue
            gate_rejections = 0

            # Support optional multi-action batching: `actions: [...]`
            proposed_batch = parsed.get('actions')
            first_action = proposed_batch[0] if parsed.get('status') == 'act' and isinstance(proposed_batch, list) and proposed_batch else parsed.get('action')
            repeated = pause_for_repeated_action(first_action, request['step']) if parsed.get('status') == 'act' else None
            if repeated is not None:
                return repeated
            batch = parsed.pop('actions', None)
            if parsed.get('status') == 'act' and isinstance(batch, list) and batch:
                if len(batch) > self.max_actions_per_turn:
                    batch = batch[:self.max_actions_per_turn]
                first = {**parsed, 'action': batch[0]}
                result = self.agent.submit(session_id, first)
                steps_taken += 1
                self._emit(on_event, 'observe', sessionId=session_id, step=request['step'], result=result)
                if result['status'] == 'retry':
                    repair_hint = {'step': request['step'], 'error': result.get('error', 'Invalid action')}
                    continue
                if result['status'] != 'continue':
                    return {**result, 'modelCalls': model_calls, 'steps': steps_taken}
                if _failed(result.get('observation') or {}):
                    # Stop batch immediately on failure so the model can observe and adapt.
                    continue
                for extra_action in batch[1:]:
                    if steps_taken >= max_steps or (cancel_event and cancel_event.is_set()):
                        break
                    next_turn = self.agent.next(session_id)
                    repeated = pause_for_repeated_action(extra_action, next_turn['step'])
                    if repeated is not None:
                        return repeated
                    step_payload = {
                        'sessionId': session_id,
                        'step': next_turn['step'],
                        'status': 'act',
                        'plan': parsed.get('plan', 'Continue batched step'),
                        'action': extra_action,
                    }
                    if active_decision_mode=='gate':
                        gate_request=self._build_request(next_turn)
                        extra_gate=consult_decision_model(active_decision_model,gate_request,candidate=step_payload)
                        self._emit(on_event,'decision_gate',sessionId=session_id,step=next_turn['step'],decision=extra_gate)
                        if not extra_gate['approve'] or extra_gate['stopRecommended']:
                            gate_rejections+=1
                            repair_hint={'step':next_turn['step'],'source':'decision_model','rationale':extra_gate['rationale'] or 'Batched action rejected','strategy':extra_gate['strategy']}
                            if gate_rejections>2:
                                self.runtime.cancel(self.runtime.get(session_id))
                                return {'status':'paused','reason':'decision_gate_rejected','sessionId':session_id,'modelCalls':model_calls,'steps':steps_taken}
                            self.agent.submit(session_id,{'sessionId':session_id,'step':next_turn['step'],'status':'invalid_gate'})
                            break
                        if cancel_event and cancel_event.is_set():break
                        gate_rejections=0
                    result = self.agent.submit(session_id, step_payload)
                    steps_taken += 1
                    self._emit(on_event, 'observe', sessionId=session_id, step=next_turn['step'], result=result)
                    if result['status'] != 'continue' or _failed(result.get('observation') or {}):
                        break
                continue

            # Handle model-callable sub-agent spawning (`spawn_agent`)
            if parsed.get('status') == 'act' and isinstance(parsed.get('action'), dict) and parsed['action'].get('tool') == 'spawn_agent':
                turn_info = self.agent.pending.pop(session_id, None)
                act_args = parsed['action'].get('args') if isinstance(parsed['action'].get('args'), dict) else {}
                sub_goal = str(act_args.get('goal') or '').strip()
                parent_s = self.runtime.get(session_id)
                call_id = f"{session_id}_{request['step']}"
                self.agent.dispatch({'op': 'event', 'session': session_id, 'value': {k: v for k, v in parsed.items() if k in {'sessionId', 'step', 'status', 'plan', 'action', 'tasks'}}})
                if self._subagent_depth >= 2 or not sub_goal:
                    obs = {'id': call_id, 'tool': 'spawn_agent', 'ok': False, 'error': 'Provide a nonempty goal (max subagent depth 2)'}
                else:
                    sub_role = str(act_args.get('role') or '').strip()
                    effective_goal = f"[Role: {sub_role}] {sub_goal}" if sub_role else sub_goal
                    sub_edits = bool(act_args.get('allowEdits', False)) and bool(parent_s.get('allowEdits'))
                    sub_cmds = bool(act_args.get('allowCommands', False)) and bool(parent_s.get('allowCommands'))
                    sub_steps = act_args.get('maxSteps', 8)
                    sub_steps = max(1, min(15, sub_steps if isinstance(sub_steps, int) else 8))
                    cmds = tuple(sorted(set(self.runtime.allowed) - {'*'}))
                    with ReactAgent(self.runtime.root, commands=cmds, remember_sessions=False, _subagent_depth=self._subagent_depth + 1) as child:
                        sub_res = child.run(effective_goal, model, allow_edits=sub_edits, allow_commands=sub_cmds, max_steps=sub_steps, cancel_event=cancel_event)
                    obs = {'id': call_id, 'tool': 'spawn_agent', 'ok': sub_res.get('status') == 'complete', 'result': sub_res}
                    if cancel_event and cancel_event.is_set():
                        parent_s.setdefault('queuedChildReplies', []).append({'callId': call_id, 'goal': sub_goal, 'result': sub_res})
                        self.runtime.persist(parent_s)
                self.runtime.event(parent_s, 'observation', obs)
                steps_taken += 1
                self._emit(on_event, 'observe', sessionId=session_id, step=request['step'], result={'status': 'continue', 'sessionId': session_id, 'observation': obs})
                continue

            # Result Judging Agent checkpoint before finalizing `done`
            if active_judge_mode != 'off' and parsed.get('status') == 'done' and (active_judge_mode == 'strict' or parsed.get('outcome', 'complete') == 'complete'):
                self._emit(on_event, 'judge_start', sessionId=session_id, step=request['step'], candidate={'outcome': parsed.get('outcome', 'complete'), 'summary': parsed.get('summary', '')})
                judgment = evaluate_result(
                    active_judge,
                    request,
                    parsed,
                    cache=judge_cache,
                    precheck=active_judge_precheck,
                    on_error=active_judge_on_error,
                )
                last_judgment = judgment
                self._emit(on_event, 'judge_result', sessionId=session_id, step=request['step'], judgment=judgment)
                if judgment['verdict'] != 'pass':
                    judge_rejections += 1
                    if judge_rejections > active_judge_retries:
                        self.runtime.cancel(self.runtime.get(session_id))
                        return {
                            'status': 'paused',
                            'reason': 'judge_rejected',
                            'sessionId': session_id,
                            'judgment': judgment,
                            'modelCalls': model_calls,
                            'steps': steps_taken,
                        }
                    self.agent.submit(session_id, json.dumps({'sessionId': session_id, 'step': request['step'], 'status': 'invalid_judge'}))
                    self.agent.invalid[session_id] = 0
                    repair_hint = {
                        'step': request['step'],
                        'source': 'result_judge',
                        'verdict': judgment['verdict'],
                        'score': judgment['score'],
                        'summary': judgment['summary'],
                        'issues': judgment['issues'],
                        'repairInstructions': judgment['repairInstructions'] or judgment['summary'],
                    }
                    continue

            # Standard single-action / ask / done turn
            self._emit_protocol(otel_observer, sink_fn, 'thought', sessionId=session_id, step=request['step'], value={'plan': parsed.get('plan', ''), 'stopReason': parsed.get('stopReason'), 'usage': parsed.get('usage')})
            if parsed.get('status') == 'act' and isinstance(parsed.get('action'), dict):
                self._emit_protocol(otel_observer, sink_fn, 'action', sessionId=session_id, step=request['step'], value={'id': f"step-{request['step']}", **parsed['action']})
            result = self.agent.submit(session_id, parsed)
            steps_taken += 1
            if result.get('observation') is not None:
                obs = result['observation']
                self._emit_protocol(otel_observer, sink_fn, 'observation', sessionId=session_id, step=request['step'], value={'id': obs.get('id') or f"step-{request['step']}", **obs})
            self._emit_protocol(otel_observer, sink_fn, 'step_end', sessionId=session_id, step=request['step'])
            self._emit(on_event, 'observe', sessionId=session_id, step=request['step'], result=result)
            if result['status'] == 'retry':
                repair_hint = {'step': request['step'], 'error': result.get('error') or result.get('reason', 'Rejected turn')}
                continue
            if result['status'] != 'continue':
                self._emit_protocol(otel_observer, sink_fn, 'done', sessionId=session_id, step=request['step'], value=result)
                out = {**result, 'modelCalls': model_calls, 'steps': steps_taken}
                if last_judgment is not None:
                    out['judgment'] = last_judgment
                return out
            if active_judge_mode == 'strict' and _failed(result.get('observation') or {}):
                step_judgment = evaluate_result(
                    active_judge,
                    request,
                    {'status': 'act', 'action': parsed.get('action'), 'observation': result.get('observation')},
                    cache=judge_cache,
                    precheck=False,
                    on_error=active_judge_on_error,
                )
                last_judgment = step_judgment
                self._emit(on_event, 'judge_result', sessionId=session_id, step=request['step'], judgment=step_judgment)
                if step_judgment['verdict'] != 'pass':
                    repair_hint = {
                        'step': request['step'],
                        'source': 'result_judge',
                        'verdict': step_judgment['verdict'],
                        'summary': step_judgment['summary'],
                        'repairInstructions': step_judgment['repairInstructions'],
                    }

        self.runtime.cancel(self.runtime.get(session_id))
        reason = 'step_budget' if steps_taken >= max_steps else 'model_budget'
        return {'status': 'paused', 'reason': reason, 'sessionId': session_id, 'modelCalls': model_calls, 'steps': steps_taken}

    def resume(self, session_id, model, *, answer='', **kwargs):
        return self.run('', model, session_id=session_id, answer=answer, **kwargs)
