"""Expose a configured A2A peer as one MCP stdio tool for external harnesses."""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request

from .python.a2a import A2AClient

MAX_FRAME = 1_048_576


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _request_without_redirects(url, body, headers):
    request = urllib.request.Request(url, data=json.dumps(body).encode('utf-8'), headers=headers, method='POST')
    opener = urllib.request.build_opener(_NoRedirect())
    with opener.open(request, timeout=30) as response:
        return json.loads(response.read().decode('utf-8'))


class A2AMCPService:
    def __init__(self, client):
        self.client = client
        self.initialized = False

    def request(self, method, params):
        if method == 'initialize':
            proposed = params.get('protocolVersion', '2025-03-26')
            if proposed not in ('2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'):
                proposed = '2025-11-25'
            self.initialized = True
            return {
                'protocolVersion': proposed,
                'capabilities': {'tools': {'listChanged': False}},
                'serverInfo': {'name': 'codingagentlib-a2a-bridge', 'version': '1.0.0'},
                'instructions': 'Use a2a_task only for work the user has asked you to delegate. Sending a task contacts the configured remote agent; get, cancel, and list inspect its task state.',
            }
        if method == 'notifications/initialized':
            return None
        if not self.initialized:
            raise ValueError('Initialize this MCP session before requesting tools')
        if method == 'ping':
            return {}
        if method == 'tools/list':
            return {'tools': [{
                'name': 'a2a_task',
                'description': 'Send a task to the configured A2A agent or inspect its tasks.',
                'inputSchema': {
                    'type': 'object',
                    'properties': {
                        'action': {'type': 'string', 'enum': ['send', 'get', 'cancel', 'list']},
                        'goal': {'type': 'string', 'minLength': 1, 'maxLength': 100000},
                        'taskId': {'type': 'string', 'minLength': 1, 'maxLength': 200},
                        'contextId': {'type': 'string', 'minLength': 1, 'maxLength': 200},
                        'pageSize': {'type': 'integer', 'minimum': 1, 'maximum': 100},
                        'pageToken': {'type': 'string', 'maxLength': 2000},
                        'status': {'type': 'string', 'maxLength': 40},
                    },
                    'required': ['action'],
                    'additionalProperties': False,
                },
            }]}
        if method != 'tools/call':
            raise LookupError('Unknown JSON-RPC method')
        if params.get('name') != 'a2a_task':
            raise LookupError('Unknown MCP tool')
        args = params.get('arguments', {})
        if not isinstance(args, dict):
            raise ValueError('Tool arguments must be an object')
        allowed = {'action', 'goal', 'taskId', 'contextId', 'pageSize', 'pageToken', 'status'}
        if set(args) - allowed:
            raise ValueError('Unknown a2a_task argument')
        action = args.get('action')
        if action == 'send':
            goal = args.get('goal')
            if not isinstance(goal, str) or not goal.strip() or len(goal) > 100000:
                raise ValueError('send requires a non-empty goal up to 100,000 characters')
            task = self.client.send_task(goal, task_id=args.get('taskId'), session_id=args.get('contextId'))
            return self._tool_result(task)
        if action in ('get', 'cancel'):
            task_id = args.get('taskId')
            if not isinstance(task_id, str) or not task_id or len(task_id) > 200:
                raise ValueError(f'{action} requires taskId')
            result = self.client.get_task(task_id) if action == 'get' else self.client.cancel_task(task_id)
            return self._tool_result(result)
        if action == 'list':
            if self.client.protocol_version != '1.0':
                raise ValueError('list requires A2A protocol version 1.0')
            result = self.client.list_tasks(
                context_id=args.get('contextId'), status=args.get('status'),
                page_size=args.get('pageSize', 50), page_token=args.get('pageToken'),
            )
            return self._tool_result(result)
        raise ValueError('action must be send, get, cancel, or list')

    @staticmethod
    def _tool_result(value):
        encoded = json.dumps(value, ensure_ascii=False)
        return {'content': [{'type': 'text', 'text': encoded}], 'structuredContent': {'result': value}, 'isError': False}

    def frame(self, frame):
        identity = frame.get('id') if isinstance(frame, dict) else None
        if not isinstance(frame, dict) or frame.get('jsonrpc') != '2.0' or not isinstance(frame.get('method'), str):
            return {'jsonrpc': '2.0', 'id': identity, 'error': {'code': -32600, 'message': 'Invalid JSON-RPC request'}}
        if identity is not None and type(identity) not in (str, int):
            return {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'Invalid JSON-RPC id'}}
        method = frame['method']
        if method.startswith('notifications/'):
            return None
        if identity is None:
            return {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'Requests require an id'}}
        params = frame.get('params', {})
        if not isinstance(params, dict):
            return {'jsonrpc': '2.0', 'id': identity, 'error': {'code': -32602, 'message': 'params must be an object'}}
        try:
            result = self.request(method, params)
            return None if identity is None else {'jsonrpc': '2.0', 'id': identity, 'result': result}
        except LookupError as error:
            return {'jsonrpc': '2.0', 'id': identity, 'error': {'code': -32601, 'message': str(error)}}
        except (ValueError, TypeError) as error:
            return {'jsonrpc': '2.0', 'id': identity, 'error': {'code': -32602, 'message': str(error)}}
        except Exception as error:
            # Do not expose request headers or transport internals to the caller.
            if method == 'tools/call':
                return {'jsonrpc': '2.0', 'id': identity, 'result': {
                    'content': [{'type': 'text', 'text': 'A2A request failed; check endpoint connectivity and credentials.'}],
                    'isError': True,
                }}
            return {'jsonrpc': '2.0', 'id': identity, 'error': {'code': -32603, 'message': 'A2A bridge request failed'}}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--endpoint', default=os.environ.get('TLAL_A2A_ENDPOINT'), help='A2A JSON-RPC URL')
    parser.add_argument('--protocol-version', choices=('0.3', '1.0'), default=os.environ.get('TLAL_A2A_VERSION', '1.0'))
    args = parser.parse_args(argv)
    if not args.endpoint:
        parser.error('set --endpoint or TLAL_A2A_ENDPOINT')
    token = os.environ.get('TLAL_A2A_TOKEN')
    headers = {'Authorization': f'Bearer {token}'} if token else {}
    client = A2AClient(args.endpoint, protocol_version=args.protocol_version, headers=headers, request=_request_without_redirects)
    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    service = A2AMCPService(client)
    while True:
        line = sys.stdin.readline(MAX_FRAME + 1)
        if not line:
            break
        if len(line.encode('utf-8')) > MAX_FRAME:
            print(json.dumps({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'RPC frame exceeds 1 MiB'}}), flush=True)
            break
        try:
            frame = json.loads(line)
            response = service.frame(frame)
        except (json.JSONDecodeError, UnicodeError):
            response = {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Invalid JSON'}}
        if response is not None:
            print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
