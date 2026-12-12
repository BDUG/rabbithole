import io
import json
import unittest
from unittest.mock import patch

from server import tracker_mcp_bridge


class Headers(dict):
    def get_content_type(self):
        return self.get('Content-Type', '')


class Handler:
    def __init__(self, body=b'{}', *, peer='127.0.0.1', headers=None, admin=True):
        self.client_address = (peer, 12345)
        self.headers = Headers({
            'Content-Length': str(len(body)),
            'Content-Type': 'application/json',
            'X-Architex-Request': '1',
            **(headers or {}),
        })
        self.rfile = io.BytesIO(body)
        self.admin = admin
        self.replies = []

    def local_admin(self):
        return self.admin

    def send_json(self, status, value):
        self.replies.append((status, value))


class TrackerBridgeTests(unittest.TestCase):
    def request(self, data, **kwargs):
        return Handler(json.dumps(data).encode(), **kwargs)

    def test_requires_loopback_local_admin_and_suite_request_header(self):
        cases = [
            (self.request({'action': 'list'}, peer='192.0.2.10'), 403),
            (self.request({'action': 'list'}, admin=False), 403),
            (self.request({'action': 'list'}, headers={'X-Architex-Request': '0'}), 403),
        ]
        with patch.object(tracker_mcp_bridge, '_call_tool') as call:
            for handler, status in cases:
                tracker_mcp_bridge.handle(handler)
                self.assertEqual(handler.replies[0][0], status)
            call.assert_not_called()

    def test_list_action_calls_rust_tracker_tool_and_returns_structured_data(self):
        handler = self.request({'action': 'list', 'provider': 'linear', 'target': 'team', 'token': 'one-use'})
        with patch.object(tracker_mcp_bridge, '_call_tool', return_value={'issues': []}) as call:
            tracker_mcp_bridge.handle(handler)
        call.assert_called_once_with('list', {'provider': 'linear', 'target': 'team', 'token': 'one-use'})
        self.assertEqual(handler.replies, [(200, {'issues': []})])

    def test_write_actions_are_forwarded_once_without_retry(self):
        handler = self.request({'action': 'send', 'provider': 'linear', 'token': 'one-use', 'issue': {'summary': 'Title'}})
        with patch.object(tracker_mcp_bridge, '_call_tool', side_effect=ValueError('uncertain write')) as call:
            tracker_mcp_bridge.handle(handler)
        call.assert_called_once_with('create', {'provider': 'linear', 'token': 'one-use', 'issue': {'summary': 'Title'}})
        self.assertEqual(handler.replies[0][0], 400)
        self.assertNotIn('one-use', json.dumps(handler.replies))

    def test_rejects_bad_content_type_size_and_action_before_starting_mcp(self):
        invalid_json = Handler(b'{', headers={'Content-Type': 'text/plain'})
        oversized = Handler(b' ' * 20001)
        unsupported = self.request({'action': 'watch'})
        with patch.object(tracker_mcp_bridge, '_call_tool') as call:
            for handler in (invalid_json, oversized, unsupported):
                tracker_mcp_bridge.handle(handler)
                self.assertEqual(handler.replies[0][0], 415 if handler is invalid_json else 400)
            call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
