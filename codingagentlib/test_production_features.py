import json
import tempfile
import threading
import unittest
from pathlib import Path

from codingagentlib import (
    DockerSandbox,
    ReactAgent,
    build_docker_args,
    docker_sandbox_tool,
)
from codingagentlib.python.codeact import GrpcCodeModeTransport
from codingagentlib.python.config_toml import get_tool_approval_reviewer, load_config_toml, review_tool_call
from codingagentlib.python.mcp_transports import LazyStdioMCPTransport
from codingagentlib.python.providers import bedrock_model


class ProductionFeaturesTests(unittest.TestCase):
    def test_docker_sandbox_args_and_tool(self):
        with tempfile.TemporaryDirectory() as ws:
            argv = build_docker_args(ws, ['pytest', '-q'], read_only=True, allow_network=False)
            self.assertIn('--network=none', argv)
            self.assertIn('--read-only', argv)
            self.assertIn('--cap-drop=ALL', argv)

            seen = []

            def fake_runner(cmd, timeout=60):
                seen.append((cmd, timeout))
                return {'exitCode': 0, 'stdout': 'all passed', 'stderr': ''}

            tool = docker_sandbox_tool(ws, runner=fake_runner)
            self.assertEqual(tool['definition']['name'], 'docker_run_task')
            res = tool['execute']({'command': 'echo ok', 'readOnly': True, 'timeout': 15})
            self.assertTrue(res['ok'])
            self.assertEqual(res['stdout'], 'all passed')
            self.assertEqual(seen[0][1], 15)

    def test_lazy_stdio_mcp_starts_on_first_call(self):
        starts = []

        class FakeClient:
            def __init__(self, cmd, args, **_kw):
                starts.append((cmd, args))

            def request(self, method, params=None):
                if method == 'tools/list':
                    return {'tools': [{'name': 'live_tool'}]}
                return {'content': [{'type': 'text', 'text': f'{method}:{params["name"]}'}]}

            def close(self):
                pass

        mcp = LazyStdioMCPTransport(
            'npx',
            ['-y', 'server'],
            cached_tools=[{'name': 'cached_tool'}],
            factory=FakeClient,
        )
        self.assertFalse(mcp.started)
        self.assertEqual(mcp.list_tools(), [{'name': 'cached_tool'}])
        self.assertFalse(mcp.started)
        out = mcp.call_tool('cached_tool', {'x': 1})
        self.assertTrue(mcp.started)
        self.assertEqual(out['content'][0]['text'], 'tools/call:cached_tool')
        mcp.close()

    def test_config_toml_per_tool_approval_reviewer(self):
        cfg = load_config_toml('[tools.run_command]\napproval_reviewer = "security-lead"\n')
        self.assertEqual(get_tool_approval_reviewer(cfg, 'run_command'), 'security-lead')
        self.assertIsNone(get_tool_approval_reviewer(cfg, 'read_file'))
        denied = review_tool_call(cfg, 'run_command', {'command': 'ls'})
        self.assertFalse(denied['approved'])
        approved = review_tool_call(
            cfg,
            'run_command',
            {'command': 'ls'},
            reviewers={'security-lead': lambda req: {'approved': True}},
        )
        self.assertTrue(approved['approved'])

    def test_bedrock_runtime_provider(self):
        captured = {}

        def fake_request(url, body, headers):
            captured['url'] = url
            captured['body'] = body
            return {'output': {'message': {'content': [{'text': '{"status":"done"}'}]}}}

        model = bedrock_model(region='us-west-2', model_id='anthropic.claude-3-7-sonnet', request=fake_request)
        out = model({'sessionId': 's1', 'step': 1})
        self.assertEqual(out, '{"status":"done"}')
        self.assertIn('bedrock-runtime.us-west-2.amazonaws.com', captured['url'])

    def test_code_mode_grpc_transport(self):
        test_case = self

        class FakeChannel:
            def unary_unary(self, method, request_serializer=None, response_deserializer=None):
                def call(req):
                    raw = request_serializer(req)
                    test_case.assertIn(b'print(1)', raw)
                    return response_deserializer(json.dumps({'ok': True, 'stdout': '1\n'}).encode('utf-8'))
                return call

            def close(self):
                pass

        with GrpcCodeModeTransport('127.0.0.1:50051', channel=FakeChannel()) as client:
            res = client.execute('print(1)', session_id='s1', cwd='/tmp')
            self.assertTrue(res['ok'])
            self.assertEqual(res['stdout'], '1\n')

    def test_manifest_hash_cache_and_queued_child_replies(self):
        with tempfile.TemporaryDirectory() as ws:
            (Path(ws) / 'a.txt').write_text('hello', encoding='utf-8')
            cancel = threading.Event()
            with ReactAgent(ws) as agent:
                m1 = agent.runtime.manifest()
                m2 = agent.runtime.manifest()
                self.assertEqual(m1, m2)

                def model(req):
                    if 'Child task' in req.get('goal', ''):
                        cancel.set()
                        return {'sessionId': req['sessionId'], 'step': req['step'], 'status': 'done', 'plan': 'Done', 'action': None, 'outcome': 'complete', 'summary': 'Child reply'}
                    if req.get('queuedChildReplies'):
                        child_res = req['queuedChildReplies'][0]['result']
                        child_summary = child_res.get('summary') or (child_res.get('result') or {}).get('summary') or child_res.get('reason') or 'Child reply'
                        return {'sessionId': req['sessionId'], 'step': req['step'], 'status': 'done', 'plan': 'Use queued reply', 'action': None, 'outcome': 'complete', 'summary': child_summary}
                    return {'sessionId': req['sessionId'], 'step': req['step'], 'status': 'act', 'plan': 'Spawn', 'action': {'tool': 'spawn_agent', 'args': {'goal': 'Child task', 'role': 'tester'}}}

                paused = agent.run('Parent task', model, cancel_event=cancel)
                self.assertEqual(paused['status'], 'paused')
                cancel.clear()
                resumed = agent.resume(paused['sessionId'], model)
                self.assertEqual(resumed['status'], 'complete')
                self.assertEqual(resumed['summary'], 'cancelled')


if __name__ == '__main__':
    unittest.main()
