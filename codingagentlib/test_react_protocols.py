import json
import threading
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from codingagentlib import (
    ACPServer,
    A2AClient,
    A2AServer,
    GenAITracer,
    HttpMCPTransport,
    HybridPlanReflexionAgent,
    ReactAgent,
    SSEStreamBridge,
    TraceContext,
    a2a_delegation_tool,
    agent_card,
    ag_ui_events,
    create_agent,
)
from codingagentlib.python.providers import (
    anthropic_tool_model,
    gemini_tool_model,
    openai_tool_model,
    tool_schemas,
    tool_use_to_react_model,
)
from codingagentlib.rpc import MCPService
from server.server import _get_or_create_a2a_server


class ReactProtocolsTests(unittest.TestCase):
    def test_provider_tool_use_apis_and_json_schema(self):
        tools = [{'name': 'read_file', 'description': 'Read a file', 'parameters': {'type': 'object', 'required': ['path'], 'properties': {'path': {'type': 'string'}}}}]
        self.assertEqual(tool_schemas(tools, provider='openai')[0]['type'], 'function')
        self.assertIn('input_schema', tool_schemas(tools, provider='anthropic')[0])
        self.assertIn('functionDeclarations', tool_schemas(tools, provider='gemini')[0])

        oa = openai_tool_model(
            endpoint='https://api.openai.com/v1/chat/completions',
            model_id='gpt-5',
            tools=tools,
            request=lambda url, body, headers: {
                'choices': [{'finish_reason': 'tool_calls', 'message': {'reasoning_content': 'Inspect file first', 'tool_calls': [{'id': 'call_1', 'function': {'name': 'read_file', 'arguments': '{"path":"a.txt"}'}}]}}],
                'usage': {'prompt_tokens': 10, 'completion_tokens': 5},
            },
        )
        turn_oa = oa([{'role': 'user', 'content': 'hi'}])
        self.assertEqual(turn_oa['stop_reason'], 'tool_use')
        self.assertEqual(turn_oa['reasoning'], 'Inspect file first')
        self.assertEqual(turn_oa['tool_calls'][0]['arguments'], {'path': 'a.txt'})
        self.assertEqual(turn_oa['usage'], {'input_tokens': 10, 'output_tokens': 5})

        ant = anthropic_tool_model(
            model_id='claude-sonnet',
            tools=tools,
            request=lambda url, body, headers: {
                'stop_reason': 'tool_use',
                'content': [
                    {'type': 'thinking', 'thinking': 'Need to read a.txt'},
                    {'type': 'tool_use', 'id': 'toolu_1', 'name': 'read_file', 'input': {'path': 'a.txt'}},
                ],
                'usage': {'input_tokens': 12, 'output_tokens': 7},
            },
        )
        turn_ant = ant([{'role': 'user', 'content': 'hi'}])
        self.assertEqual(turn_ant['stop_reason'], 'tool_use')
        self.assertEqual(turn_ant['reasoning'], 'Need to read a.txt')
        self.assertEqual(turn_ant['tool_calls'][0]['name'], 'read_file')

        gem = gemini_tool_model(
            model_id='gemini-2.5-pro',
            tools=tools,
            request=lambda url, body, headers: {
                'candidates': [{'finishReason': 'STOP', 'content': {'parts': [{'thought': True, 'text': 'Checking file'}, {'functionCall': {'name': 'read_file', 'args': {'path': 'a.txt'}}}]}}],
                'usageMetadata': {'promptTokenCount': 9, 'candidatesTokenCount': 4},
            },
        )
        turn_gem = gem([{'role': 'user', 'parts': [{'text': 'hi'}]}])
        self.assertEqual(turn_gem['stop_reason'], 'tool_use')
        self.assertEqual(turn_gem['reasoning'], 'Checking file')
        self.assertEqual(turn_gem['tool_calls'][0]['arguments'], {'path': 'a.txt'})

    def test_http_mcp_transport_with_mcp_service(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'hello.txt').write_text('world', encoding='utf-8')
            from codingagentlib import Runtime
            rt = Runtime(tmp)
            svc = MCPService(rt)

            def mock_http(url, frame, headers):
                return svc.frame(frame)

            transport = HttpMCPTransport('http://127.0.0.1:8000/api/mcp', request=mock_http)
            tools_res = transport.request('tools/list')
            self.assertTrue(any(t['name'] == 'read_file' for t in tools_res['tools']))
            call_res = transport.request('tools/call', {'name': 'read_file', 'arguments': {'path': 'hello.txt'}})
            self.assertFalse(call_res['isError'])
            rt.close()

    def test_a2a_nested_react_delegation(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'note.txt').write_text('subagent ok', encoding='utf-8')

            def run_subagent(goal, params):
                with ReactAgent(tmp) as sub:
                    calls = {'n': 0}

                    def sub_model(req):
                        calls['n'] += 1
                        if calls['n'] == 1:
                            return json.dumps({'sessionId': req['sessionId'], 'step': req['step'], 'status': 'act', 'plan': 'Read note', 'action': {'tool': 'read_file', 'args': {'path': 'note.txt'}}})
                        return json.dumps({'sessionId': req['sessionId'], 'step': req['step'], 'status': 'done', 'plan': 'Done', 'action': None, 'summary': 'Read note.txt successfully', 'outcome': 'complete'})

                    return sub.run(goal, sub_model)

            card = agent_card(name='HelperAgent', url='http://127.0.0.1:8000/api/a2a')
            srv = A2AServer(card=card, handler=run_subagent)
            client = A2AClient('http://127.0.0.1:8000/api/a2a', request=lambda url, body, headers: srv.handle(body))
            tool = a2a_delegation_tool(client=client)

            parent = create_agent(
                model=lambda req: (
                    {'sessionId': req['sessionId'], 'step': req['step'], 'status': 'done', 'plan': 'Finish', 'action': None, 'summary': 'Delegated ok'}
                    if any(e.get('kind') == 'tool_result' for e in req['events'])
                    else {'sessionId': req['sessionId'], 'step': req['step'], 'status': 'act', 'plan': 'Delegate over A2A', 'action': {'tool': 'delegate_a2a', 'args': {'goal': 'Check note.txt'}}}
                ),
                tools=[tool],
            )
            res = parent.run('Delegate check')
            self.assertEqual(res['status'], 'complete')
            self.assertEqual(len(srv.tasks), 1)
            fetched = client.get_task(next(iter(srv.tasks)))
            self.assertEqual(fetched['status']['state'], 'completed')
            self.assertTrue(len(fetched['artifacts']) >= 1)

            with self.assertRaisesRegex(ValueError, 'protocol version'):
                A2AClient('http://127.0.0.1:8000/api/a2a', protocol_version='0.5')

    def test_a2a_v1_server_assigns_task_ids_and_validates_references(self):
        handled = []

        def handler(goal, params):
            handled.append((goal, params['message'].get('contextId')))
            return {'status': 'ask' if len(handled) == 1 else 'complete', 'summary': goal}

        srv = A2AServer(handler=handler)
        v1_headers = []
        v1_frames = []
        v1_client = A2AClient(
            'http://127.0.0.1:8000/api/a2a/v1',
            protocol_version='1.0',
            request=lambda url, body, headers: (v1_headers.append(headers), v1_frames.append(body), srv.handle_v1(body))[2],
        )
        first_task = v1_client.send_task('Need input', session_id='v1-context')
        self.assertEqual(first_task['status']['state'], 'TASK_STATE_INPUT_REQUIRED')
        self.assertEqual(first_task['contextId'], 'v1-context')
        self.assertTrue(first_task['id'])
        self.assertNotIn('taskId', v1_frames[0]['params']['message'], 'the server assigns new v1 task IDs')
        self.assertIn('A2A-Version', v1_headers[0])
        self.assertEqual(v1_headers[0]['A2A-Version'], '1.0')

        continued_task = v1_client.send_task('Continue', task_id=first_task['id'], session_id='v1-context')
        self.assertEqual(continued_task['id'], first_task['id'])
        self.assertEqual(continued_task['contextId'], 'v1-context')
        self.assertEqual(continued_task['status']['state'], 'TASK_STATE_COMPLETED')
        self.assertEqual(v1_frames[1]['params']['message']['taskId'], first_task['id'])
        self.assertEqual(handled, [('Need input', 'v1-context'), ('Continue', 'v1-context')])
        self.assertEqual(v1_client.get_task(first_task['id'])['id'], first_task['id'])
        with self.assertRaisesRegex(RuntimeError, 'terminal'):
            v1_client.cancel_task(first_task['id'])

        original_history = list(srv.tasks[first_task['id']]['history'])
        unknown_task = srv.handle_v1({
            'jsonrpc': '2.0', 'id': 5, 'method': 'SendMessage',
            'params': {'message': {'messageId': 'unknown-task-reference', 'role': 'ROLE_USER', 'parts': [{'text': 'continue'}], 'taskId': 'missing-task'}},
        })
        self.assertEqual(unknown_task['error']['code'], -32001)
        for req_id, context_id in ((6, 'wrong-context'), (7, '')):
            with self.subTest(context_id=context_id):
                mismatched_context = srv.handle_v1({
                    'jsonrpc': '2.0', 'id': req_id, 'method': 'SendMessage',
                    'params': {'message': {'messageId': f'mismatched-context-{req_id}', 'role': 'ROLE_USER', 'contextId': context_id, 'parts': [{'text': 'continue'}], 'taskId': first_task['id']}},
                })
                self.assertEqual(mismatched_context['error']['code'], -32602)
        self.assertEqual(srv.tasks[first_task['id']]['history'], original_history)
        self.assertEqual(len(srv.tasks), 1)

    def test_a2a_v1_lists_tasks_with_filters_and_bounded_pages(self):
        srv = A2AServer(handler=lambda goal, _params: {'status': 'complete', 'summary': goal})
        client = A2AClient(
            'http://127.0.0.1:8000/api/a2a/v1',
            protocol_version='1.0',
            request=lambda _url, body, _headers: srv.handle_v1(body),
        )
        first = client.send_task('First', session_id='context-a')
        second = client.send_task('Second', session_id='context-a')
        client.send_task('Other context', session_id='context-b')
        srv.tasks[first['id']]['status']['timestamp'] = '2025-01-01T00:00:00Z'
        srv.tasks[second['id']]['status']['timestamp'] = '2025-01-02T00:00:00Z'

        newer = client.list_tasks(context_id='context-a', status='TASK_STATE_COMPLETED', page_size=10,
                                  status_timestamp_after='2025-01-01T12:00:00Z')
        self.assertEqual([task['id'] for task in newer['tasks']], [second['id']])
        page1 = client.list_tasks(context_id='context-a', status='TASK_STATE_COMPLETED', page_size=1)
        self.assertEqual(page1['totalSize'], 2)
        self.assertEqual(page1['pageSize'], 1)
        self.assertEqual([task['id'] for task in page1['tasks']], [second['id']])
        self.assertNotIn('artifacts', page1['tasks'][0])
        self.assertTrue(page1['nextPageToken'])

        page2 = client.list_tasks(context_id='context-a', status='TASK_STATE_COMPLETED', page_size=1,
                                  page_token=page1['nextPageToken'], history_length=0,
                                  include_artifacts=True)
        self.assertEqual([task['id'] for task in page2['tasks']], [first['id']])
        self.assertNotIn('history', page2['tasks'][0])
        self.assertIn('artifacts', page2['tasks'][0])
        self.assertEqual(page2['nextPageToken'], '')
        self.assertEqual(page2['tasks'][0]['status']['state'], 'TASK_STATE_COMPLETED')

        with self.assertRaisesRegex(ValueError, 'protocol version 1.0'):
            A2AClient('http://127.0.0.1:8000/api/a2a', protocol_version='0.3').list_tasks()
        invalid = srv.handle_v1({'jsonrpc': '2.0', 'id': 8, 'method': 'ListTasks', 'params': {'pageSize': 101}})
        self.assertEqual(invalid['error']['code'], -32602)

    def test_a2a_server_initialization_is_singleton_under_concurrent_first_requests(self):
        owner = SimpleNamespace()
        first_factory_entered = threading.Event()
        second_factory_entered = threading.Event()
        release_factory = threading.Event()
        factory_calls = []
        results = []
        errors = []

        def factory():
            factory_calls.append(object())
            if len(factory_calls) == 1:
                first_factory_entered.set()
                if not release_factory.wait(timeout=2):
                    raise TimeoutError('test did not release first A2A server factory')
            else:
                second_factory_entered.set()
            return object()

        def resolve_server():
            try:
                results.append(_get_or_create_a2a_server(owner, 'a2a_server', factory))
            except BaseException as error:
                errors.append(error)

        first = threading.Thread(target=resolve_server)
        second = threading.Thread(target=resolve_server)
        first.start()
        self.assertTrue(first_factory_entered.wait(timeout=1))
        second.start()
        try:
            self.assertFalse(second_factory_entered.wait(timeout=0.1))
        finally:
            release_factory.set()
        first.join(timeout=2)
        second.join(timeout=2)

        self.assertFalse(first.is_alive())
        self.assertFalse(second.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(len(factory_calls), 1)
        self.assertEqual(len(results), 2)
        self.assertIs(results[0], results[1])
        self.assertIs(owner.a2a_server, results[0])

    def test_a2a_same_task_continuations_run_serially_and_return_snapshots(self):
        first_started = threading.Event()
        second_started = threading.Event()
        release_first = threading.Event()
        active_lock = threading.Lock()
        active = 0
        max_active = 0

        def handler(goal, params):
            nonlocal active, max_active
            with active_lock:
                active += 1
                max_active = max(max_active, active)
            try:
                if goal == 'first':
                    first_started.set()
                    if not release_first.wait(timeout=2):
                        raise TimeoutError('test did not release first A2A continuation')
                    return {'status': 'ask', 'summary': 'waiting for continuation'}
                second_started.set()
                return {'status': 'complete', 'summary': 'continued'}
            finally:
                with active_lock:
                    active -= 1

        srv = A2AServer(handler=handler)
        replies = []
        errors = []

        def send(goal, request_id):
            try:
                replies.append(srv.handle({
                    'jsonrpc': '2.0', 'id': request_id, 'method': 'message/send',
                    'params': {'message': {
                        'role': 'user', 'taskId': 'shared-task', 'contextId': 'shared-context',
                        'parts': [{'kind': 'text', 'text': goal}],
                    }},
                }))
            except BaseException as error:
                errors.append(error)

        first = threading.Thread(target=send, args=('first', 1))
        second = threading.Thread(target=send, args=('resume', 2))
        first.start()
        self.assertTrue(first_started.wait(timeout=1))
        second.start()
        try:
            self.assertFalse(second_started.wait(timeout=0.1))
        finally:
            release_first.set()
        first.join(timeout=2)
        second.join(timeout=2)

        self.assertFalse(first.is_alive())
        self.assertFalse(second.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(max_active, 1)
        self.assertEqual(len(replies), 2)
        states_by_request = {reply['id']: reply['result']['status']['state'] for reply in replies}
        self.assertEqual(states_by_request, {1: 'input-required', 2: 'completed'})
        task = srv.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tasks/get', 'params': {'id': 'shared-task'}})['result']
        user_messages = [message['parts'][0]['text'] for message in task['history'] if message['role'] == 'user']
        self.assertEqual(user_messages, ['first', 'resume'])
        task['status']['state'] = 'TASK_STATE_FAILED'
        self.assertEqual(srv.handle({'jsonrpc': '2.0', 'id': 4, 'method': 'tasks/get', 'params': {'id': 'shared-task'}})['result']['status']['state'], 'completed')

    def test_a2a_cancel_during_handler_is_preserved(self):
        handler_started = threading.Event()
        release_handler = threading.Event()
        srv = A2AServer(handler=lambda goal, params: (
            handler_started.set(),
            release_handler.wait(timeout=2),
            {'status': 'complete', 'summary': 'handler finished'},
        )[-1])
        replies = []
        sender = threading.Thread(target=lambda: replies.append(srv.handle({
            'jsonrpc': '2.0', 'id': 1, 'method': 'message/send',
            'params': {'message': {
                'role': 'user', 'taskId': 'cancel-task', 'contextId': 'cancel-context',
                'parts': [{'kind': 'text', 'text': 'cancel me'}],
            }},
        })))
        sender.start()
        self.assertTrue(handler_started.wait(timeout=1))
        canceled = srv.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tasks/cancel', 'params': {'id': 'cancel-task'}})
        self.assertEqual(canceled['result']['status']['state'], 'canceled')
        release_handler.set()
        sender.join(timeout=2)

        self.assertFalse(sender.is_alive())
        self.assertEqual(replies[0]['result']['status']['state'], 'canceled')
        self.assertEqual(srv.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tasks/get', 'params': {'id': 'cancel-task'}})['result']['status']['state'], 'canceled')

    def test_a2a_terminal_tasks_reject_continuations_without_mutating_history(self):
        for handler_status, expected_state in (('complete', 'completed'), ('failed', 'failed')):
            with self.subTest(handler_status=handler_status):
                srv = A2AServer(handler=lambda goal, params: {'status': handler_status, 'summary': 'terminal result'})
                initial = srv.handle({
                    'jsonrpc': '2.0', 'id': 1, 'method': 'message/send',
                    'params': {'message': {
                        'role': 'user', 'taskId': 'terminal-task', 'contextId': 'terminal-context',
                        'parts': [{'kind': 'text', 'text': 'finish this task'}],
                    }},
                })
                self.assertEqual(initial['result']['status']['state'], expected_state)
                before = srv.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tasks/get', 'params': {'id': 'terminal-task'}})['result']

                continuation = srv.handle({
                    'jsonrpc': '2.0', 'id': 3, 'method': 'message/send',
                    'params': {'message': {
                        'role': 'user', 'taskId': 'terminal-task', 'contextId': 'terminal-context',
                        'parts': [{'kind': 'text', 'text': 'try to continue'}],
                    }},
                })

                self.assertEqual(continuation['error']['code'], -32004)
                after = srv.handle({'jsonrpc': '2.0', 'id': 4, 'method': 'tasks/get', 'params': {'id': 'terminal-task'}})['result']
                self.assertEqual(after, before)

    def test_a2a_v03_continuations_validate_and_infer_task_context(self):
        contexts = []

        def handler(goal, params):
            contexts.append(params['message'].get('contextId'))
            return {'status': 'ask' if len(contexts) == 1 else 'complete', 'summary': goal}

        srv = A2AServer(handler=handler)
        initial = srv.handle({
            'jsonrpc': '2.0', 'id': 1, 'method': 'message/send',
            'params': {'message': {
                'role': 'user', 'taskId': 'context-task', 'contextId': 'context-expected',
                'parts': [{'kind': 'text', 'text': 'ask for input'}],
            }},
        })
        self.assertEqual(initial['result']['contextId'], 'context-expected')
        original_history = list(srv.tasks['context-task']['history'])

        for request_id, context_id in ((2, 'wrong-context'), (3, '')):
            with self.subTest(context_id=context_id):
                rejected = srv.handle({
                    'jsonrpc': '2.0', 'id': request_id, 'method': 'message/send',
                    'params': {'message': {
                        'role': 'user', 'taskId': 'context-task', 'contextId': context_id,
                        'parts': [{'kind': 'text', 'text': 'invalid continuation'}],
                    }},
                })
                self.assertEqual(rejected['error']['code'], -32602)
                self.assertEqual(srv.tasks['context-task']['history'], original_history)

        continued = srv.handle({
            'jsonrpc': '2.0', 'id': 4, 'method': 'message/send',
            'params': {'message': {
                'role': 'user', 'taskId': 'context-task',
                'parts': [{'kind': 'text', 'text': 'continue without context'}],
            }},
        })
        self.assertEqual(continued['result']['contextId'], 'context-expected')
        self.assertEqual(contexts, ['context-expected', 'context-expected'])

    def test_a2a_different_tasks_can_run_concurrently(self):
        both_handlers_started = threading.Barrier(2)
        srv = A2AServer(handler=lambda goal, params: (
            both_handlers_started.wait(timeout=2),
            {'status': 'complete', 'summary': goal},
        )[-1])
        replies = []
        errors = []

        def send(task_id):
            try:
                replies.append(srv.handle({
                    'jsonrpc': '2.0', 'id': task_id, 'method': 'message/send',
                    'params': {'message': {
                        'role': 'user', 'taskId': task_id, 'contextId': f'context-{task_id}',
                        'parts': [{'kind': 'text', 'text': task_id}],
                    }},
                }))
            except BaseException as error:
                errors.append(error)

        workers = [threading.Thread(target=send, args=(task_id,)) for task_id in ('task-a', 'task-b')]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(timeout=3)

        self.assertTrue(all(not worker.is_alive() for worker in workers))
        self.assertEqual(errors, [])
        self.assertEqual(len(replies), 2)
        self.assertTrue(all(reply['result']['status']['state'] == 'completed' for reply in replies))

    def test_acp_agui_sse_and_otel_genai_with_react_agent(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'app.py').write_text('x = 1\n', encoding='utf-8')
            tracer = GenAITracer(trace_context=TraceContext.parse('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'))
            bridge = SSEStreamBridge(fmt='ag-ui', run_id='run-42', thread_id='thread-42')

            step_counter = {'n': 0}

            def fake_openai(url, body, headers):
                step_counter['n'] += 1
                if step_counter['n'] == 1:
                    return {
                        'choices': [{'finish_reason': 'tool_calls', 'message': {'reasoning_content': 'Read app.py', 'tool_calls': [{'id': 'c1', 'function': {'name': 'read_file', 'arguments': '{"path":"app.py"}'}}]}}],
                        'usage': {'prompt_tokens': 20, 'completion_tokens': 8},
                    }
                return {
                    'choices': [{'finish_reason': 'stop', 'message': {'content': 'Verified app.py'}}],
                    'usage': {'prompt_tokens': 25, 'completion_tokens': 6},
                }

            oa_tool = openai_tool_model(endpoint='https://api.openai.com/v1/chat/completions', model_id='gpt-5', request=fake_openai)
            react_model = tool_use_to_react_model(oa_tool)

            with ReactAgent(tmp) as agent:
                result = agent.run('Inspect app.py', react_model, otel_tracer=tracer, stream_sink=bridge)

            self.assertEqual(result['status'], 'complete')
            sse_text = ''.join(bridge.frames)
            self.assertIn('event: RUN_STARTED', sse_text)
            self.assertIn('event: TOOL_CALL_START', sse_text)
            self.assertIn('event: TOOL_CALL_RESULT', sse_text)
            self.assertIn('event: RUN_FINISHED', sse_text)

            otlp = tracer.export_otlp_json()
            spans = otlp['resourceSpans'][0]['scopeSpans'][0]['spans']
            names = [s['name'] for s in spans]
            self.assertTrue(any(n.startswith('invoke_agent') for n in names))
            self.assertTrue(any(n.startswith('chat') for n in names))
            self.assertTrue(any(n.startswith('execute_tool') for n in names))

            # ACP (Zed) lifecycle check
            acp = ACPServer(prompt_handler=lambda sid, text, srv: (
                srv.emit_update(sid, {'sessionUpdate': 'agent_thought_chunk', 'content': {'type': 'text', 'text': 'Thinking...'}}),
                srv.request_permission(sid, tool_call_id='tc-1', title='Edit app.py'),
                {'stopReason': 'end_turn'},
            )[-1])
            init_res = acp.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': 1}})
            self.assertEqual(init_res['result']['protocolVersion'], 1)
            sid = acp.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'session/new', 'params': {'cwd': tmp}})['result']['sessionId']
            prompt_res = acp.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'session/prompt', 'params': {'sessionId': sid, 'prompt': [{'type': 'text', 'text': 'Fix app.py'}]}})
            self.assertEqual(prompt_res['result']['stopReason'], 'end_turn')
            self.assertEqual(acp.notifications[0]['method'], 'session/update')
            self.assertEqual(acp.notifications[1]['method'], 'session/request_permission')

    def test_hybrid_plan_execute_reflexion_react(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'real.txt').write_text('hello hybrid', encoding='utf-8')
            tracer = GenAITracer()
            bridge = SSEStreamBridge(fmt='ag-ui', run_id='hybrid-1', thread_id='t-1')

            def planner(goal):
                return [
                    {'id': 't1', 'title': 'Inspect file', 'goal': 'Read real.txt'},
                    {'id': 't2', 'title': 'Summarize', 'goal': 'Summarize findings', 'dependsOn': ['t1']},
                ]

            def executor(req):
                task_id = req['hybridContext']['taskId']
                sid, step = req['sessionId'], req['step']
                if task_id == 't1':
                    if step == 1:
                        return json.dumps({'sessionId': sid, 'step': step, 'status': 'act', 'plan': 'Try missing.txt', 'action': {'tool': 'read_file', 'args': {'path': 'missing.txt'}}})
                    if req.get('reflexionRequired'):
                        return json.dumps({
                            'sessionId': sid,
                            'step': step,
                            'status': 'act',
                            'plan': 'Retry with real.txt',
                            'reflection': {
                                'observation': 'missing.txt does not exist',
                                'adjustment': 'Read real.txt instead',
                                'evidenceIds': [req['reflexionRequired']['failedCallId']],
                            },
                            'action': {'tool': 'read_file', 'args': {'path': 'real.txt'}},
                        })
                    return json.dumps({'sessionId': sid, 'step': step, 'status': 'done', 'plan': 'Done t1', 'action': None, 'summary': 'Read real.txt', 'outcome': 'complete'})
                if task_id == 't2':
                    return json.dumps({'sessionId': sid, 'step': step, 'status': 'done', 'plan': 'Done t2', 'action': None, 'summary': 'Summarized', 'outcome': 'complete'})
                return json.dumps({'sessionId': sid, 'step': step, 'status': 'done', 'plan': 'Done t3', 'action': None, 'summary': 'Replanned ok', 'outcome': 'complete'})

            hybrid = HybridPlanReflexionAgent(tmp)
            res = hybrid.run('Hybrid goal', planner=planner, executor=executor, otel_tracer=tracer, stream_sink=bridge)
            self.assertEqual(res['status'], 'complete')
            self.assertEqual([t['taskId'] for t in res['tasks']], ['t1', 't2'])
            self.assertEqual(len(res['reflections']), 1)
            self.assertEqual(res['reflections'][0]['adjustment'], 'Read real.txt instead')
            self.assertTrue(len(tracer.spans) >= 3)
            self.assertTrue(any('TOOL_CALL_RESULT' in f for f in bridge.frames))

    def test_hybrid_adaptive_replanner(self):
        with tempfile.TemporaryDirectory() as tmp:
            def planner(goal):
                return [{'id': 't1', 'title': 'Failing step', 'goal': 'Try missing'}, {'id': 't2', 'title': 'Followup', 'dependsOn': ['t1']}]

            def executor(req):
                tid = req['hybridContext']['taskId']
                sid, step = req['sessionId'], req['step']
                if tid == 't1':
                    return json.dumps({'sessionId': sid, 'step': step, 'status': 'done', 'plan': 'Blocked', 'action': None, 'summary': 'Blocked on t1', 'outcome': 'blocked'})
                return json.dumps({'sessionId': sid, 'step': step, 'status': 'done', 'plan': 'Recovered', 'action': None, 'summary': 'Recovered via replan', 'outcome': 'complete'})

            def replanner(ctx):
                return {
                    'reflection': {'observation': 't1 blocked', 'adjustment': 'Switch to fallback task t_alt'},
                    'tasks': [{'id': 't_alt', 'title': 'Fallback task', 'goal': 'Run fallback'}],
                }

            res = HybridPlanReflexionAgent(tmp).run('Goal', planner=planner, executor=executor, replanner=replanner)
            self.assertEqual(res['status'], 'complete')
            self.assertEqual(res['replans'], 1)
            self.assertEqual([t['taskId'] for t in res['tasks']], ['t_alt'])
            self.assertTrue(any(r.get('replan') for r in res['reflections']))

    def test_server_protocol_endpoints_http(self):
        from concurrent.futures import ThreadPoolExecutor
        from functools import partial
        from http.server import ThreadingHTTPServer
        import threading
        import urllib.error
        import urllib.request
        from codingagentlib import Runtime
        from server.server import Handler

        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'sample.txt').write_text('server ok', encoding='utf-8')
            rt = Runtime(tmp)
            sid = rt.dispatch({'op': 'start', 'goal': 'Test stream and otel'})['id']
            rt.dispatch({'op': 'tool', 'session': sid, 'tool': 'read_file', 'args': {'path': 'sample.txt'}, 'callId': 'c1'})

            handler = partial(Handler, directory=tmp)
            httpd = ThreadingHTTPServer(('127.0.0.1', 0), handler)
            httpd.agent_runtime = rt
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            try:
                base = f'http://127.0.0.1:{port}'
                with urllib.request.urlopen(f'{base}/.well-known/agent.json', timeout=5) as resp:
                    card = json.loads(resp.read().decode('utf-8'))
                    self.assertIn('skills', card)

                mcp_identity = None
                def post_json(path, body):
                    nonlocal mcp_identity
                    headers = {'Content-Type': 'application/json', 'X-Architex-Request': '1'}
                    if path == '/api/mcp':
                        headers['Accept'] = 'application/json, text/event-stream'
                        if mcp_identity:
                            headers['Mcp-Session-Id'] = mcp_identity
                    req = urllib.request.Request(
                        base + path,
                        data=json.dumps(body).encode('utf-8'),
                        headers=headers,
                        method='POST',
                    )
                    with urllib.request.urlopen(req, timeout=5) as resp:
                        if path == '/api/mcp': mcp_identity = resp.headers.get('Mcp-Session-Id', mcp_identity)
                        return resp.headers.get('Content-Type', ''), resp.read().decode('utf-8')

                def get_status(headers):
                    req = urllib.request.Request(base + '/api/mcp', headers=headers, method='GET')
                    try:
                        with urllib.request.urlopen(req, timeout=5) as resp:
                            resp.read()
                            return resp.status
                    except urllib.error.HTTPError as error:
                        try:
                            error.read()
                            return error.code
                        finally:
                            error.close()

                self.assertEqual(get_status({'Accept': 'text/event-stream'}), 403)
                self.assertEqual(get_status({'Accept': 'text/event-stream', 'X-Architex-Request': '1', 'Origin': 'http://attacker.invalid'}), 403)
                self.assertEqual(get_status({'X-Architex-Request': '1'}), 406)

                first_a2a_requests = threading.Barrier(3)

                def send_a2a(index):
                    first_a2a_requests.wait(timeout=2)
                    _, raw = post_json('/api/a2a', {
                        'jsonrpc': '2.0', 'id': index + 1, 'method': 'tasks/send',
                        'params': {'message': {'role': 'user', 'parts': [{'kind': 'text', 'text': f'hello a2a {index}'}]}},
                    })
                    return json.loads(raw)

                with ThreadPoolExecutor(max_workers=2) as pool:
                    requests = [pool.submit(send_a2a, index) for index in range(2)]
                    first_a2a_requests.wait(timeout=2)
                    a2a_replies = [request.result(timeout=5) for request in requests]
                for reply in a2a_replies:
                    self.assertEqual(reply['result']['status']['state'], 'completed')
                    _, task_raw = post_json('/api/a2a', {
                        'jsonrpc': '2.0', 'id': 10, 'method': 'tasks/get',
                        'params': {'id': reply['result']['id']},
                    })
                    self.assertEqual(json.loads(task_raw)['result']['id'], reply['result']['id'])

                post_json('/api/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26'}})
                _, mcp_raw = post_json('/api/mcp', {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list', 'params': {}})
                self.assertTrue(any(tl['name'] == 'read_file' for tl in json.loads(mcp_raw)['result']['tools']))

                stream_req = urllib.request.Request(
                    base + '/api/mcp',
                    headers={'Accept': 'application/json, text/event-stream', 'X-Architex-Request': '1',
                             'Mcp-Session-Id': mcp_identity, 'MCP-Protocol-Version': '2025-03-26'},
                    method='GET',
                )
                with urllib.request.urlopen(stream_req, timeout=5) as event_stream:
                    self.assertIn('text/event-stream', event_stream.headers.get('Content-Type', ''))
                    self.assertEqual(event_stream.readline(), b': connected\n')
                    self.assertEqual(event_stream.readline(), b'\n')
                    notification = {'jsonrpc': '2.0', 'method': 'notifications/tools/list_changed'}
                    self.assertTrue(httpd.mcp_sessions.publish(mcp_identity, notification))
                    self.assertEqual(event_stream.readline(), b'data: ' + json.dumps(notification).encode() + b'\n')
                    self.assertEqual(event_stream.readline(), b'\n')
                    delete_req = urllib.request.Request(base + '/api/mcp', headers={'X-Architex-Request': '1', 'Mcp-Session-Id': mcp_identity}, method='DELETE')
                    with urllib.request.urlopen(delete_req, timeout=5) as deleted:
                        self.assertEqual(deleted.status, 200)

                ctype, sse_raw = post_json('/api/agent/stream', {'session': sid, 'format': 'ag-ui'})
                self.assertIn('text/event-stream', ctype)
                self.assertIn('event: RUN_STARTED', sse_raw)
                self.assertIn('event: RUN_FINISHED', sse_raw)

                otel_req = urllib.request.Request(f'{base}/api/agent/otel?session={sid}', headers={'X-Architex-Request': '1'})
                with urllib.request.urlopen(otel_req, timeout=5) as resp:
                    otlp = json.loads(resp.read().decode('utf-8'))
                    self.assertTrue(len(otlp['resourceSpans'][0]['scopeSpans'][0]['spans']) >= 1)
            finally:
                httpd.shutdown()
                httpd.server_close()
                rt.close()


if __name__ == '__main__':
    unittest.main()
