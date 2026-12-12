"""Container entry point for one durable remote Coding Agent task."""
from __future__ import annotations

import json
import os
from pathlib import Path
import signal
import socket
import sys
import threading

from codingagentlib.python.guardrails import redact_secrets
from codingagentlib.python.react import ReactAgent


def emit(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n')
    sys.stdout.flush()


def broker_model(request):
    payload = json.dumps({'protocol': 'tlal-model-broker/1', 'request': request}, ensure_ascii=False).encode('utf-8')
    if len(payload) > 2 * 1024 * 1024:
        raise ValueError('Model request exceeded the task broker limit')
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.settimeout(180)
    try:
        client.connect(os.environ['REMOTE_MODEL_SOCKET'])
        client.sendall(payload + b'\n')
        stream = client.makefile('rb')
        line = stream.readline(4 * 1024 * 1024 + 1)
        if not line or len(line) > 4 * 1024 * 1024 or not line.endswith(b'\n'):
            raise RuntimeError('Model broker returned an invalid response')
        frame = json.loads(line.decode('utf-8'))
        if not isinstance(frame, dict) or frame.get('ok') is not True:
            raise RuntimeError(str(frame.get('error', 'Model broker request failed'))[:500] if isinstance(frame, dict) else 'Model broker request failed')
        return frame.get('response')
    finally:
        client.close()


def safe_event(event):
    result = {'kind': str(event.get('kind', 'progress'))[:40]}
    for key in ('sessionId', 'step', 'reason', 'mode'):
        value = event.get(key)
        if isinstance(value, (str, int)) and not isinstance(value, bool):
            result[key] = redact_secrets(str(value))[:160] if isinstance(value, str) else value
    return result


def main():
    config_path = Path(os.environ.get('TASK_CONFIG', '/run/task.json'))
    config = json.loads(config_path.read_text(encoding='utf-8'))
    if not isinstance(config, dict):
        raise ValueError('Task run configuration must be an object')
    workspace = '/workspace'
    state_dir = '/state'
    goal = config.get('goal', '')
    answer = config.get('answer', '')
    session_id = config.get('sessionId') or None
    allow_edits = config.get('allowEdits') is True
    allow_commands = config.get('allowCommands') is True
    max_steps = config.get('maxSteps', 120)
    timeout_seconds = config.get('timeoutSeconds', 3600)
    if type(max_steps) is not int or type(timeout_seconds) is not int:
        raise ValueError('Task budget fields must be integers')
    if not goal.strip() or max_steps < 1 or timeout_seconds < 60:
        raise ValueError('Task run configuration is invalid')
    cancel = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: cancel.set())
    signal.signal(signal.SIGINT, lambda *_: cancel.set())

    def on_event(event):
        emit({'type': 'progress', 'event': safe_event(event)})

    command_allowlist = ('python3', 'python', 'node', 'npm', 'git', 'sh', 'bash', 'make', 'cmake', 'cargo', 'rustc')
    with ReactAgent(workspace, command_allowlist, exclusive_workspace=True, state_dir=state_dir,
                    remember_sessions=True, max_actions_per_turn=4) as agent:
        if session_id is None:
            started = agent.agent.start(goal, allow_edits=allow_edits, allow_commands=allow_commands,
                                        remember_sessions=True)
            session_id = started['id']
        emit({'type': 'started', 'sessionId': session_id})
        result = agent.run(answer.strip() or goal, broker_model, session_id=session_id,
                           allow_edits=allow_edits, allow_commands=allow_commands,
                           max_steps=max_steps, max_model_calls=min(1000, max_steps * 2),
                           max_elapsed_ms=timeout_seconds * 1000, cancel_event=cancel, on_event=on_event)
    summary = redact_secrets(str(result.get('summary', ''))).strip()[:8000]
    question = redact_secrets(str(result.get('question', ''))).strip()[:4000]
    emit({'type': 'settled', 'result': {
        'status': result.get('status'), 'sessionId': result.get('sessionId') or session_id,
        'outcome': result.get('outcome'), 'summary': summary,
        'question': question, 'reason': redact_secrets(str(result.get('reason', '')))[:500],
    }})


if __name__ == '__main__':
    try:
        main()
    except BaseException as error:
        emit({'type': 'failed', 'error': redact_secrets(str(error))[:500] or 'Task worker failed'})
        raise

