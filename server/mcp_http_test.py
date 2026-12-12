"""HTTP MCP reconnects must not share JSON-RPC identities or permissions."""
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from codingagentlib import Runtime
from server import mcp_http
from server.mcp_http import Sessions


class StreamWriter:
    def __init__(self):
        self.data = bytearray()
        self.changed = threading.Event()
        self.lock = threading.Lock()

    def write(self, value):
        with self.lock:
            self.data.extend(value)
        self.changed.set()

    def flush(self):
        self.changed.set()

    def snapshot(self):
        with self.lock:
            return bytes(self.data)


class StreamHandler:
    def __init__(self):
        self.headers = {}
        self.wfile = StreamWriter()
        self.started = threading.Event()
        self.status = None

    def send_response(self, status):
        self.status = status

    def send_header(self, name, value):
        self.headers[name] = value

    def end_headers(self):
        self.started.set()


class MCPHTTPSessionsTests(unittest.TestCase):
    def test_accept_media_type_requires_explicit_positive_quality(self):
        accepts = mcp_http.accepts_media_type
        self.assertTrue(accepts('application/json, text/event-stream', 'application/json'))
        self.assertTrue(accepts('application/json, Text/Event-Stream; charset=utf-8', 'text/event-stream'))
        self.assertFalse(accepts('*/*', 'application/json'))
        self.assertFalse(accepts('text/event-stream, application/json;q=0', 'application/json'))
        self.assertFalse(accepts('text/event-stream;q=0, application/json', 'text/event-stream'))
        self.assertFalse(accepts('', 'application/json'))

    def test_identity_reuse_is_scoped_and_missing_sessions_fail_closed(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime, maximum=2)
        initialize = {'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2099-01-01'}}
        first = sessions.handle(initialize)
        second = sessions.handle(initialize)
        self.assertEqual(first[0], 200)
        self.assertEqual(second[0], 200)
        self.assertNotEqual(first[2], second[2])
        self.assertEqual(first[1]['result']['protocolVersion'], '2025-11-25')
        request = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}
        self.assertEqual(sessions.handle(request, first[2])[0], 400, '2025-11-25 requires its protocol header')
        self.assertIn('result', sessions.handle(request, first[2], '2025-11-25')[1])
        self.assertIn('result', sessions.handle(request, second[2], '2025-11-25')[1])
        self.assertEqual(sessions.handle(request)[0], 400)
        self.assertEqual(sessions.handle(request, 'unknown')[0], 404)
        self.assertEqual(sessions.handle(initialize)[0], 503)
        self.assertTrue(sessions.close(first[2]))
        self.assertEqual(sessions.handle(request, first[2])[0], 404)
        self.assertEqual(sessions.handle(initialize)[0], 200)

    def test_cancel_notification_interrupts_only_active_tool_and_session_recovers(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        path = Path(temporary.name, 'hello.txt')
        path.write_text('ready', encoding='utf-8')
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime)
        initialize = {'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25'}}
        status, _, identity = sessions.handle(initialize)
        self.assertEqual(status, 200)
        started = threading.Event()
        cancelled = threading.Event()
        release = threading.Event()
        calls = 0
        original_dispatch = runtime.dispatch

        def controlled_dispatch(data):
            nonlocal calls
            if data.get('op') == 'cancel':
                result = original_dispatch(data)
                cancelled.set()
                release.set()
                return result
            if data.get('op') == 'tool' and data.get('tool') == 'read_file':
                calls += 1
                if calls == 1:
                    started.set()
                    if not release.wait(5):
                        raise TimeoutError('test did not release the active call')
                    return {'ok': False, 'error': 'cancelled'}
            return original_dispatch(data)

        runtime.dispatch = controlled_dispatch
        call = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'read_file', 'arguments': {'path': 'hello.txt'}}}
        notification = {'jsonrpc': '2.0', 'method': 'notifications/cancelled', 'params': {'requestId': 1, 'reason': 'test cancellation'}}
        outcome = {}
        worker = threading.Thread(target=lambda: outcome.setdefault('call', sessions.handle(call, identity, '2025-11-25')))
        cancel_done = threading.Event()
        cancel_worker = threading.Thread(target=lambda: (outcome.setdefault('cancel', sessions.handle(notification, identity, '2025-11-25')), cancel_done.set()))
        worker.start()
        try:
            self.assertTrue(started.wait(2), 'tool call should start')
            cancel_worker.start()
            self.assertTrue(cancel_done.wait(2), 'cancellation notification must not wait for the active tool')
            worker.join(2)
            self.assertFalse(worker.is_alive(), 'cancelled tool call should stop')
            self.assertTrue(cancelled.is_set())
            self.assertEqual(outcome['cancel'], (202, None, identity))
            self.assertEqual(outcome['call'], (202, None, identity), 'cancelled requests must not return a JSON-RPC response')
            recovered = sessions.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'read_file', 'arguments': {'path': 'hello.txt'}}}, identity, '2025-11-25')
            self.assertEqual(recovered[0], 200)
            self.assertFalse(recovered[1]['result']['isError'])
        finally:
            release.set()
            worker.join(2)
            if cancel_worker.ident is not None:
                cancel_worker.join(2)

    def test_get_stream_delivers_server_notification_and_closes_with_session(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime)
        initialize = {'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25'}}
        _, _, identity = sessions.handle(initialize)
        handler = StreamHandler()
        stream = threading.Thread(target=mcp_http.stream, args=(handler, sessions, identity, '2025-11-25'), kwargs={'heartbeat_seconds': 0.02})
        stream.start()
        try:
            self.assertTrue(handler.started.wait(2))
            self.assertEqual(handler.status, 200)
            self.assertEqual(handler.headers['Content-Type'], 'text/event-stream; charset=utf-8')
            self.assertEqual(handler.headers['Cache-Control'], 'no-store')
            self.assertEqual(handler.headers['X-Accel-Buffering'], 'no')
            notification = {'jsonrpc': '2.0', 'method': 'notifications/tools/list_changed'}
            self.assertTrue(sessions.publish(identity, notification))
            deadline = time.monotonic() + 2
            while b'data: ' not in handler.wfile.snapshot() and time.monotonic() < deadline:
                handler.wfile.changed.wait(0.05)
                handler.wfile.changed.clear()
            self.assertIn(b'data: ' + json.dumps(notification).encode() + b'\n\n', handler.wfile.snapshot())
        finally:
            sessions.close(identity)
            stream.join(2)
        self.assertFalse(stream.is_alive(), 'closing the session should end the GET stream')

    def test_get_stream_requires_a_live_session_and_matching_protocol_version(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime)
        _, _, identity = sessions.handle({'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25'}})
        mismatch = StreamHandler()
        mcp_http.stream(mismatch, sessions, identity, '2025-03-26')
        self.assertEqual(mismatch.status, 400)
        missing_version = StreamHandler()
        mcp_http.stream(missing_version, sessions, identity, None)
        self.assertEqual(missing_version.status, 400)
        missing = StreamHandler()
        mcp_http.stream(missing, sessions, 'missing', '2025-11-25')
        self.assertEqual(missing.status, 404)

    def test_progress_token_streams_correlated_tool_progress_before_response(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime)
        _, _, identity = sessions.handle({'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25'}})
        handler = StreamHandler()
        request = {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'project_graph', 'arguments': {'action': 'stats'}, '_meta': {'progressToken': 'progress-1'}},
        }
        mcp_http.handle_post(handler, sessions, request, identity, '2025-11-25', 'application/json, text/event-stream')
        self.assertEqual(handler.status, 200)
        self.assertEqual(handler.headers['Content-Type'], 'text/event-stream; charset=utf-8')
        self.assertEqual(handler.headers['Mcp-Session-Id'], identity)
        messages = [
            json.loads(line[len(b'data: '):])
            for line in handler.wfile.snapshot().splitlines()
            if line.startswith(b'data: ')
        ]
        progress = [message for message in messages if message.get('method') == 'notifications/progress']
        self.assertEqual([message['params']['progress'] for message in progress], [0, 1])
        self.assertTrue(all(message['params']['progressToken'] == 'progress-1' for message in progress))
        self.assertEqual(messages[-1]['id'], 1)
        self.assertIn('result', messages[-1])

    def test_older_negotiated_protocol_allows_omitted_protocol_header(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        runtime = Runtime(temporary.name)
        self.addCleanup(runtime.close)
        sessions = Sessions(runtime)
        _, _, identity = sessions.handle({'jsonrpc': '2.0', 'id': 0, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26'}})
        result = sessions.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, identity)
        self.assertEqual(result[0], 200)
        self.assertIn('result', result[1])
