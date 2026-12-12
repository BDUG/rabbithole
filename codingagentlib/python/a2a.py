"""A2A (Agent2Agent) protocol server, client, AgentCard, and nested ReAct delegation tool."""
from __future__ import annotations

import json
from copy import deepcopy
import threading
import time
import urllib.request
import uuid
from urllib.parse import urlsplit

TERMINAL_TASK_STATES = frozenset({'completed', 'failed', 'rejected', 'canceled'})


def agent_card(*, name='CodingAgent', description='TLAL OS ReAct Coding Agent', url='http://127.0.0.1:8000/api/a2a', version='1.0.0', skills=(), streaming=False):
    """Build an A2A AgentCard suitable for /.well-known/agent.json."""
    return {
        'name': name,
        'description': description,
        'url': url,
        'version': version,
        'protocolVersion': '0.3.0',
        'capabilities': {
            'streaming': bool(streaming),
            'pushNotifications': False,
            'stateTransitionHistory': True,
        },
        'defaultInputModes': ['text/plain', 'application/json'],
        'defaultOutputModes': ['text/plain', 'application/json'],
        'skills': [
            {
                'id': s.get('id', f'skill_{idx + 1}'),
                'name': s.get('name', 'Skill'),
                'description': s.get('description', ''),
                'tags': list(s.get('tags') or ()),
            }
            for idx, s in enumerate(skills or ({'id': 'coding-react', 'name': 'ReAct Coding', 'description': 'Plan, inspect, edit, and verify workspace tasks', 'tags': ['coding', 'react']},))
        ],
    }


def agent_card_v1(*, name='CodingAgent', description='TLAL OS ReAct Coding Agent', url='http://127.0.0.1:8000/api/a2a/v1', version='1.0.0', skills=()):
    """Build an A2A 1.0 AgentCard with versioned supported interfaces."""
    legacy = agent_card(name=name, description=description, url=url, version=version, skills=skills, streaming=False)
    return {
        'name': legacy['name'],
        'description': legacy['description'],
        'supportedInterfaces': [{'url': url, 'protocolBinding': 'JSONRPC', 'protocolVersion': '1.0'}],
        'version': legacy['version'],
        'capabilities': {
            'streaming': False,
            'pushNotifications': False,
        },
        'defaultInputModes': legacy['defaultInputModes'],
        'defaultOutputModes': legacy['defaultOutputModes'],
        'skills': legacy['skills'],
    }


_A2A_V1_STATES = {
    'submitted': 'TASK_STATE_SUBMITTED',
    'working': 'TASK_STATE_WORKING',
    'completed': 'TASK_STATE_COMPLETED',
    'failed': 'TASK_STATE_FAILED',
    'canceled': 'TASK_STATE_CANCELED',
    'input-required': 'TASK_STATE_INPUT_REQUIRED',
    'rejected': 'TASK_STATE_REJECTED',
    'auth-required': 'TASK_STATE_AUTH_REQUIRED',
}


def _v1_message_to_legacy(message):
    if not isinstance(message, dict):
        raise ValueError('Invalid A2A message')
    role = {'ROLE_USER': 'user', 'ROLE_AGENT': 'agent', 'ROLE_UNSPECIFIED': 'user'}.get(message.get('role'), message.get('role'))
    parts = []
    for part in message.get('parts') or ():
        if not isinstance(part, dict):
            continue
        if isinstance(part.get('text'), str):
            parts.append({'kind': 'text', 'text': part['text']})
        elif isinstance(part.get('data'), dict):
            parts.append({'kind': 'data', 'data': part['data']})
        elif isinstance(part.get('url'), str):
            parts.append({'kind': 'file', 'file': {'fileWithUri': part['url'], 'mimeType': part.get('mediaType', '')}})
        elif isinstance(part.get('raw'), str):
            parts.append({'kind': 'file', 'file': {'fileWithBytes': part['raw'], 'mimeType': part.get('mediaType', '')}})
    result = {'role': role, 'messageId': message.get('messageId') or uuid.uuid4().hex, 'parts': parts}
    for key in ('contextId', 'taskId', 'metadata', 'extensions', 'referenceTaskIds'):
        if key in message:
            result[key] = message[key]
    return result


def _legacy_part_to_v1(part):
    if not isinstance(part, dict):
        return None
    kind = part.get('kind', part.get('type', 'text'))
    if kind == 'text' and isinstance(part.get('text'), str):
        return {'text': part['text'], 'mediaType': 'text/plain'}
    if kind == 'data' and isinstance(part.get('data'), dict):
        return {'data': part['data'], 'mediaType': 'application/json'}
    file_value = part.get('file') if isinstance(part.get('file'), dict) else {}
    if isinstance(file_value.get('fileWithUri'), str):
        return {'url': file_value['fileWithUri'], 'mediaType': file_value.get('mimeType', 'application/octet-stream')}
    if isinstance(file_value.get('fileWithBytes'), str):
        return {'raw': file_value['fileWithBytes'], 'mediaType': file_value.get('mimeType', 'application/octet-stream')}
    return None


def _legacy_message_to_v1(message):
    if not isinstance(message, dict):
        return None
    role = {'user': 'ROLE_USER', 'agent': 'ROLE_AGENT'}.get(message.get('role'), 'ROLE_UNSPECIFIED')
    result = {
        'messageId': message.get('messageId') or uuid.uuid4().hex,
        'role': role,
        'parts': [value for part in (message.get('parts') or ()) if (value := _legacy_part_to_v1(part)) is not None],
    }
    for key in ('contextId', 'taskId', 'metadata', 'extensions', 'referenceTaskIds'):
        if key in message:
            result[key] = message[key]
    return result


def _legacy_task_to_v1(task):
    result = {key: value for key, value in task.items() if key not in ('sessionId', 'kind', 'status', 'history', 'artifacts')}
    result['contextId'] = task.get('contextId') or task.get('sessionId') or ''
    old_status = task.get('status') if isinstance(task.get('status'), dict) else {}
    state = old_status.get('state', 'submitted')
    result['status'] = {
        'state': _A2A_V1_STATES.get(state, 'TASK_STATE_UNSPECIFIED'),
        **({'timestamp': old_status['timestamp']} if old_status.get('timestamp') else {}),
        **({'message': _legacy_message_to_v1(old_status['message'])} if isinstance(old_status.get('message'), dict) else {}),
    }
    result['history'] = [value for item in (task.get('history') or ()) if (value := _legacy_message_to_v1(item)) is not None]
    result['artifacts'] = []
    for artifact in task.get('artifacts') or ():
        if not isinstance(artifact, dict):
            continue
        entry = {key: value for key, value in artifact.items() if key not in ('parts', 'artifactId')}
        entry['artifactId'] = artifact.get('artifactId') or uuid.uuid4().hex
        entry['parts'] = [value for part in (artifact.get('parts') or ()) if (value := _legacy_part_to_v1(part)) is not None]
        result['artifacts'].append(entry)
    return result


def _extract_text(message):
    if isinstance(message, str):
        return message
    parts = (message or {}).get('parts') or ()
    texts = [p.get('text', '') for p in parts if isinstance(p, dict) and p.get('kind', p.get('type', 'text')) == 'text' and isinstance(p.get('text', ''), str)]
    return '\n'.join(t for t in texts if t).strip()


class A2AServer:
    """In-process A2A JSON-RPC server for v0.3 and synchronous v1.0 task methods."""

    def __init__(self, *, card=None, handler=None):
        self.card = card or agent_card()
        self.handler = handler
        self.tasks = {}
        self._tasks_lock = threading.RLock()
        self._task_state_locks = {}
        self._task_execution_locks = {}

    def _task_entry(self, task_id):
        if not isinstance(task_id, str) or not task_id:
            return None, None, None
        with self._tasks_lock:
            task = self.tasks.get(task_id)
            if task is None:
                return None, None, None
            state_lock = self._task_state_locks.setdefault(task_id, threading.RLock())
            execution_lock = self._task_execution_locks.setdefault(task_id, threading.Lock())
            return task, state_lock, execution_lock

    def _get_or_create_task(self, task_id, session_id, user_message):
        with self._tasks_lock:
            task = self.tasks.get(task_id)
            is_new = task is None
            if is_new:
                task = self._make_task(task_id, session_id, user_message)
                self.tasks[task_id] = task
            state_lock = self._task_state_locks.setdefault(task_id, threading.RLock())
            execution_lock = self._task_execution_locks.setdefault(task_id, threading.Lock())
            return task, state_lock, execution_lock, is_new

    def _make_task(self, task_id, session_id, user_message):
        now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        return {
            'id': task_id,
            'sessionId': session_id,
            'contextId': session_id,
            'kind': 'task',
            'status': {'state': 'submitted', 'timestamp': now},
            'history': [user_message],
            'artifacts': [],
        }

    def _run_task(self, task, goal, params, state_lock):
        with state_lock:
            if task['status']['state'] == 'canceled':
                return deepcopy(task)
            task['status'] = {'state': 'working', 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
        if not self.handler:
            with state_lock:
                if task['status']['state'] != 'canceled':
                    task['status'] = {'state': 'failed', 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'message': {'role': 'agent', 'kind': 'message', 'messageId': uuid.uuid4().hex, 'parts': [{'kind': 'text', 'text': 'No A2A task handler configured'}]}}
                return deepcopy(task)
        try:
            res = self.handler(goal, params)
            status = (res or {}).get('status', 'complete')
            state = 'input-required' if status in ('ask', 'waiting', 'paused') else ('completed' if status in ('complete', 'done') else 'failed')
            summary = (res or {}).get('summary') or (res or {}).get('question') or json.dumps(res)
            agent_msg = {'role': 'agent', 'kind': 'message', 'messageId': uuid.uuid4().hex, 'parts': [{'kind': 'text', 'text': str(summary)}]}
            with state_lock:
                if task['status']['state'] == 'canceled':
                    return deepcopy(task)
                task['history'].append(agent_msg)
                task['artifacts'].append({
                    'artifactId': f'art-{uuid.uuid4().hex[:8]}',
                    'name': 'react-result',
                    'parts': [
                        {'kind': 'text', 'text': str(summary)},
                        {'kind': 'data', 'data': res if isinstance(res, dict) else {'result': res}},
                    ],
                })
                task['status'] = {'state': state, 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'message': agent_msg}
        except Exception as exc:
            err_msg = {'role': 'agent', 'kind': 'message', 'messageId': uuid.uuid4().hex, 'parts': [{'kind': 'text', 'text': str(exc)}]}
            with state_lock:
                if task['status']['state'] == 'canceled':
                    return deepcopy(task)
                task['history'].append(err_msg)
                task['status'] = {'state': 'failed', 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'message': err_msg}
        with state_lock:
            return deepcopy(task)

    def handle(self, frame):
        if not isinstance(frame, dict) or frame.get('jsonrpc') != '2.0' or not isinstance(frame.get('method'), str):
            return {'jsonrpc': '2.0', 'id': (frame or {}).get('id') if isinstance(frame, dict) else None, 'error': {'code': -32600, 'message': 'Invalid A2A JSON-RPC request'}}
        req_id = frame.get('id')
        method = frame['method']
        params = frame.get('params') or {}
        if not isinstance(params, dict):
            return {'jsonrpc':'2.0','id':req_id,'error':{'code':-32602,'message':'A2A params must be an object'}}
        params = dict(params)

        if method in ('tasks/send', 'message/send'):
            msg = params.get('message') or {'role': 'user', 'parts': [{'kind': 'text', 'text': str(params.get('goal', ''))}]}
            if isinstance(msg, str): msg = {'role':'user','parts':[{'kind':'text','text':msg}]}
            if not isinstance(msg, dict): return {'jsonrpc':'2.0','id':req_id,'error':{'code':-32602,'message':'Invalid A2A message'}}
            msg = {**msg, 'kind':'message', 'messageId':msg.get('messageId') or uuid.uuid4().hex}
            goal = _extract_text(msg)
            if not goal:
                return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32602, 'message': 'A2A message text is required'}}
            task_id = params.get('id')
            if task_id is None:
                task_id = msg.get('taskId')
            if task_id is not None and (not isinstance(task_id, str) or not task_id):
                return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32602, 'message': 'A2A task IDs must be non-empty strings'}}
            task_id = task_id or f'task-{uuid.uuid4().hex[:12]}'
            existing_task, existing_state_lock, _ = self._task_entry(task_id)
            if existing_task is None:
                session_id = params.get('sessionId') or msg.get('contextId') or f'ctx-{uuid.uuid4().hex[:8]}'
                msg = {**msg, 'contextId': session_id}
            else:
                with existing_state_lock:
                    task_context_id = existing_task.get('contextId') or existing_task.get('sessionId')
                supplied_context_id = msg.get('contextId') if 'contextId' in msg else params.get('sessionId')
                if 'contextId' in msg and msg.get('contextId') != task_context_id:
                    return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32602, 'message': 'A2A contextId does not match the referenced task'}}
                if params.get('sessionId') is not None and params.get('sessionId') != task_context_id:
                    return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32602, 'message': 'A2A contextId does not match the referenced task'}}
                msg = {**msg, 'contextId': task_context_id}
                session_id = task_context_id or supplied_context_id
            params['message'] = msg
            task, state_lock, execution_lock, is_new = self._get_or_create_task(task_id, session_id, msg)
            with execution_lock:
                if not is_new:
                    with state_lock:
                        if task['status']['state'] in TERMINAL_TASK_STATES:
                            return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32004, 'message': 'Task is already terminal and cannot be continued'}}
                        task['history'].append(msg)
                result = self._run_task(task, goal, params, state_lock)
            return {'jsonrpc': '2.0', 'id': req_id, 'result': result}

        if method == 'tasks/get':
            task, state_lock, _ = self._task_entry(params.get('id'))
            if not task:
                return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32001, 'message': 'Task not found'}}
            with state_lock:
                return {'jsonrpc': '2.0', 'id': req_id, 'result': deepcopy(task)}

        if method == 'tasks/cancel':
            task, state_lock, _ = self._task_entry(params.get('id'))
            if not task:
                return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32001, 'message': 'Task not found'}}
            with state_lock:
                if task['status']['state'] in ('completed','failed','rejected','canceled'):
                    return {'jsonrpc':'2.0','id':req_id,'error':{'code':-32002,'message':'Task is already terminal and cannot be canceled'}}
                task['status'] = {'state': 'canceled', 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
                return {'jsonrpc': '2.0', 'id': req_id, 'result': deepcopy(task)}

        if method == 'agent/authenticatedExtendedCard':
            return {'jsonrpc': '2.0', 'id': req_id, 'result': deepcopy(self.card)}

        return {'jsonrpc': '2.0', 'id': req_id, 'error': {'code': -32601, 'message': f'Unsupported A2A method: {method}'}}

    def handle_v1(self, frame):
        """Handle the non-streaming A2A 1.0 JSON-RPC task methods."""
        if not isinstance(frame, dict) or frame.get('jsonrpc') != '2.0' or not isinstance(frame.get('method'), str):
            return {'jsonrpc': '2.0', 'id': frame.get('id') if isinstance(frame, dict) else None, 'error': {'code': -32600, 'message': 'Invalid A2A JSON-RPC request'}}
        method = frame['method']
        params = frame.get('params') or {}
        if not isinstance(params, dict):
            return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32602, 'message': 'A2A params must be an object'}}
        if method == 'SendStreamingMessage' or method == 'SubscribeToTask':
            return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32004, 'message': 'A2A streaming is not supported'}}
        legacy_method = {'SendMessage': 'message/send', 'GetTask': 'tasks/get', 'CancelTask': 'tasks/cancel', 'GetExtendedAgentCard': 'agent/authenticatedExtendedCard'}.get(method)
        if legacy_method is None:
            return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32601, 'message': f'Unsupported A2A method: {method}'}}
        legacy_params = dict(params)
        if method == 'SendMessage':
            try:
                legacy_params['message'] = _v1_message_to_legacy(params.get('message'))
            except ValueError as error:
                return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32602, 'message': str(error)}}
            message = legacy_params['message']
            if 'taskId' in message:
                task_id = message.get('taskId')
                task, task_lock, _ = self._task_entry(task_id)
                if task is None:
                    return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32001, 'message': 'Task not found'}}
                with task_lock:
                    task_context_id = task.get('contextId') or task.get('sessionId')
                if 'contextId' in message and message.get('contextId') != task_context_id:
                    return {'jsonrpc': '2.0', 'id': frame.get('id'), 'error': {'code': -32602, 'message': 'A2A contextId does not match the referenced task'}}
                message['contextId'] = task_context_id
        legacy = self.handle({'jsonrpc': '2.0', 'id': frame.get('id'), 'method': legacy_method, 'params': legacy_params})
        if 'error' in legacy:
            return legacy
        result = legacy.get('result')
        if method == 'GetExtendedAgentCard':
            card = self.card
            if card.get('supportedInterfaces'):
                result = card
            else:
                result = agent_card_v1(name=card.get('name', 'CodingAgent'), description=card.get('description', ''), url=card.get('url', 'http://127.0.0.1:8000/api/a2a/v1'), version=card.get('version', '1.0.0'), skills=card.get('skills') or ())
        elif isinstance(result, dict) and 'status' in result:
            result = _legacy_task_to_v1(result)
            if method == 'SendMessage':
                result = {'task': result}
        return {'jsonrpc': '2.0', 'id': frame.get('id'), 'result': result}


class A2AClient:
    """A2A JSON-RPC client; protocol_version selects v0.3 (default) or v1.0."""

    def __init__(self, endpoint, *, request=None, headers=None, protocol_version='0.3'):
        url = urlsplit(endpoint)
        local = url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1', '::1')
        if (url.scheme != 'https' and not local) or not url.hostname:
            raise ValueError('Invalid A2A endpoint')
        self.endpoint = endpoint
        self.headers = dict(headers or {})
        if protocol_version not in ('0.3', '0.3.0', '1.0'):
            raise ValueError('A2A protocol version must be 0.3 or 1.0')
        self.protocol_version = '1.0' if protocol_version == '1.0' else '0.3'
        self._request = request or self._default_request
        self._next_id = 0

    def _default_request(self, url, body, headers):
        req = urllib.request.Request(url, data=json.dumps(body).encode('utf-8'), headers=headers, method='POST')
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode('utf-8'))

    def call(self, method, params):
        self._next_id += 1
        actual_method = method
        actual_params = dict(params or {})
        if self.protocol_version == '1.0':
            actual_method = {'tasks/send': 'SendMessage', 'message/send': 'SendMessage', 'tasks/get': 'GetTask', 'tasks/cancel': 'CancelTask'}.get(method, method)
            if actual_method == 'SendMessage' and isinstance(actual_params.get('message'), dict):
                actual_params['message'] = _legacy_message_to_v1(actual_params['message'])
        frame = {'jsonrpc': '2.0', 'id': self._next_id, 'method': actual_method, 'params': actual_params}
        version = '1.0' if self.protocol_version == '1.0' else '0.3'
        reply = self._request(self.endpoint, frame, {'Content-Type': 'application/json', **self.headers, 'A2A-Version': version})
        if 'error' in reply:
            raise RuntimeError(f"A2A error {reply['error'].get('code')}: {reply['error'].get('message')}")
        result = reply.get('result')
        if self.protocol_version == '1.0' and actual_method == 'SendMessage' and isinstance(result, dict):
            return result.get('task') or result.get('message')
        return result

    def send_task(self, goal, *, task_id=None, session_id=None, metadata=None):
        params = {'message': {'role': 'user', 'kind':'message', 'messageId':uuid.uuid4().hex, 'parts': [{'kind': 'text', 'text': goal}]}}
        if task_id:
            params['message']['taskId'] = task_id
        if session_id:
            params['message']['contextId'] = session_id
        if metadata:
            params['metadata'] = metadata
        return self.call('message/send', params)

    def get_task(self, task_id):
        return self.call('tasks/get', {'id': task_id})

    def cancel_task(self, task_id):
        return self.call('tasks/cancel', {'id': task_id})


def a2a_delegation_tool(*, name='delegate_a2a', client, max_depth=2, description='Delegate a subtask to a nested A2A agent running its own ReAct loop.'):
    """Create a read-scoped Agent tool that delegates subtasks over A2A."""
    if type(max_depth) is not int or not 1 <= max_depth <= 8:
        raise ValueError('Delegation depth must be 1..8')

    def execute(args, parent):
        depth = parent.get('delegationDepth', 0) + 1
        if depth > max_depth:
            raise ValueError('A2A delegation depth exhausted')
        task = client.send_task(
            args['goal'],
            session_id=parent.get('sessionId'),
            metadata={'delegationDepth': depth, 'parentCallId': parent.get('callId')},
        )
        return {
            'format': 'a2a/task-v1',
            'taskId': task.get('id'),
            'state': (task.get('status') or {}).get('state'),
            'artifacts': task.get('artifacts', []),
            'status': task.get('status'),
        }

    return {
        'name': name,
        'version': 1,
        'description': description,
        'permission': 'read',
        'parameters': {
            'type': 'object',
            'required': ['goal'],
            'properties': {'goal': {'type': 'string', 'minLength': 1}},
            'additionalProperties': False,
        },
        'execute': execute,
    }
