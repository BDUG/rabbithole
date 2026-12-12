"""HTTP boundaries and bridge cancellation without contacting live providers."""
import http.client
import json
import threading
import unittest
import uuid
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from server.server import Handler
from server.web_models import Bridge


class FakeBridge:
    def __init__(self):
        self.calls = []

    def complete(self, request):
        self.calls.append(request)
        return 'automatic reply'

    def cancel(self, request_id):
        self.calls.append({'cancel': request_id})


class WebModelsTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.web_models = FakeBridge()
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = 'http://127.0.0.1:' + str(self.server.server_port)
        self.request_id = str(uuid.uuid4())
        self.request = {'op': 'complete', 'id': self.request_id, 'provider': 'gemini', 'sessionId': 'chat-a', 'messages': [{'role': 'user', 'content': 'hello'}]}

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def post(self, data, **headers):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port)
        connection.request('POST', '/api/web-model', json.dumps(data), {'Content-Type': 'application/json', 'X-Architex-Request': '1', 'Origin': self.origin, **headers})
        response = connection.getresponse()
        value = response.status, json.loads(response.read())
        connection.close()
        return value

    def test_complete_and_cancel(self):
        self.assertEqual(self.post(self.request), (200, {'text': 'automatic reply'}))
        call = self.server.web_models.calls[0]
        self.assertEqual(call['sessionId'], 'chat-a')
        self.assertEqual(call['timeoutMs'], 180000)
        self.assertEqual(self.post({'op': 'cancel', 'id': self.request_id}), (200, {'cancelled': True}))
        self.assertEqual(self.server.web_models.calls[-1], {'cancel': self.request_id})

    def test_cross_origin_and_missing_header_never_launch(self):
        for headers in ({'Origin': 'https://evil.example'}, {'X-Architex-Request': ''}, {'Sec-Fetch-Site': 'cross-site'}):
            self.assertEqual(self.post(self.request, **headers)[0], 403)
        self.assertEqual(self.server.web_models.calls, [])

    def test_invalid_requests_never_launch(self):
        for change in ({'provider': 'https://evil.example'}, {'sessionId': ''}, {'sessionId': ' '}, {'messages': []}, {'messages': [{'role': 'unknown', 'content': 'test'}]}, {'id': 'invalid'}, {'url': 'https://evil.example'}):
            self.assertEqual(self.post({**self.request, **change})[0], 400)
        self.assertEqual(self.server.web_models.calls, [])

    def test_cancel_before_complete_prevents_launch(self):
        bridge = Bridge()
        bridge.cancel(self.request_id)
        with patch.object(bridge, '_start') as start:
            with self.assertRaisesRegex(RuntimeError, 'cancelled'):
                bridge.complete({'id': self.request_id})
            start.assert_not_called()
        bridge.close()

    def test_closed_bridge_never_launches(self):
        bridge = Bridge()
        bridge.close()
        with self.assertRaisesRegex(RuntimeError, 'closed'):
            bridge.complete({'id': self.request_id})


if __name__ == '__main__':
    unittest.main()
