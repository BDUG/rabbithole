"""Actual-input routing, independent overrides and default fallback."""
import unittest
from server.model_routing import normalize_routes, select


class RoutingTests(unittest.TestCase):
    def setUp(self):
        self.remote = [{'id': 'cloud', 'inputModalities': ['text', 'image', 'audio', 'video', 'file']},
                       {'id': 'vision', 'inputModalities': ['text', 'image']}]
        self.local = [{'id': 'cpu', 'inputModalities': ['text']}]
        self.routes = {'default': {'kind': 'remote', 'id': 'cloud'},
                       'inputs': {'text': {'kind': 'local', 'id': 'cpu'}, 'image': {'kind': 'remote', 'id': 'vision'}}}

    def choose(self, content, routes=None):
        return select([{'role': 'user', 'content': content}], routes or self.routes, self.remote, self.local)

    def test_default_and_independent_overrides(self):
        self.assertEqual(self.choose('hello')['id'], 'cpu')
        self.assertEqual(self.choose([{'type': 'text', 'text': 'describe'}, {'type': 'image_url'}])['id'], 'vision')
        for part in ('input_audio', 'video_url', 'file'):
            self.assertEqual(self.choose([{'type': part}])['id'], 'cloud')
        self.assertEqual(self.choose('hello', {'default': {'kind': 'remote', 'id': 'cloud'}})['id'], 'cloud')
        routes = normalize_routes(None, self.remote, self.local, legacy_default='cloud')
        self.assertEqual(routes['default']['id'], 'cloud')

    def test_local_default_and_unset_override(self):
        routes = {'default': {'kind': 'local', 'id': 'cpu'}, 'inputs': {'text': None}}
        self.assertEqual(self.choose('hello', routes)['kind'], 'local')
        with self.assertRaisesRegex(ValueError, 'does not support'):
            self.choose([{'type': 'image_url'}], routes)

    def test_saved_local_endpoint_supports_independent_media_overrides(self):
        self.remote.append({'id': 'local-media', 'endpoint': 'http://127.0.0.1:9000/v1/chat/completions',
                            'inputModalities': ['text', 'image', 'audio', 'video', 'file']})
        for kind, part in [('image', 'image_url'), ('audio', 'input_audio'),
                           ('video', 'video_url'), ('file', 'file')]:
            routes = {'default': {'kind': 'local', 'id': 'cpu'},
                      'inputs': {kind: {'kind': 'remote', 'id': 'local-media'}}}
            result = self.choose([{'type': 'text', 'text': 'inspect'}, {'type': part}], routes)
            self.assertEqual(result['id'], 'local-media')
            self.assertEqual(result['model']['endpoint'], 'http://127.0.0.1:9000/v1/chat/completions')
            self.assertEqual(self.choose('plain text', routes)['id'], 'cpu')

    def test_conflicts_and_capability_fail_closed(self):
        routes = {'default': {'kind': 'remote', 'id': 'cloud'}, 'inputs': {
            'image': {'kind': 'remote', 'id': 'vision'}, 'audio': {'kind': 'remote', 'id': 'cloud'}}}
        with self.assertRaisesRegex(ValueError, 'conflicting'):
            self.choose([{'type': 'image_url'}, {'type': 'input_audio'}], routes)
        with self.assertRaisesRegex(ValueError, 'does not support'):
            self.choose([{'type': 'image_url'}, {'type': 'input_audio'}])
        bad = {'default': {'kind': 'remote', 'id': 'cloud'}, 'inputs': {'image': {'kind': 'local', 'id': 'cpu'}}}
        with self.assertRaisesRegex(ValueError, 'does not support image'):
            normalize_routes(bad, self.remote, self.local)

    def test_invalid_routes_and_no_mutation(self):
        for value in ({}, {'default': {'kind': 'local', 'id': 'missing'}},
                      {'default': {'kind': 'remote', 'id': 'cloud'}, 'inputs': {'unknown': None}},
                      {'default': {'kind': 'remote', 'id': 'cloud', 'endpoint': 'https://unapproved.example'}}):
            with self.assertRaises(ValueError):
                normalize_routes(value, self.remote, self.local)
        result = self.choose('hello')
        result['model']['inputModalities'].append('image')
        self.assertEqual(self.local[0]['inputModalities'], ['text'])
        with self.assertRaises(ValueError):
            self.choose([{'type': 'unknown'}])


if __name__ == '__main__':
    unittest.main()
