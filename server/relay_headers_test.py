"""Configured extra provider headers must reach the gateway without leaking."""
import json
import pathlib
import tempfile
import unittest
import sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from server import relay, relay_config

GATEWAY = {'CF-Access-Client-Id': 'client.access', 'CF-Access-Client-Secret': 'gateway-secret-value'}


def document(profile, active=None):
    return dict(format='architex-relay-providers', version=1, profiles=[profile],
                activeProfileId=active or profile['id'], allowedOrigins=[])


class CustomHeaderValidation(unittest.TestCase):
    def test_accepts_gateway_tokens(self):
        self.assertEqual(relay_config.custom_headers(GATEWAY), GATEWAY)
        self.assertEqual(relay_config.custom_headers({}), {})

    def test_rejects_reserved_and_malformed_headers(self):
        cases = [
            {'Content-Type': 'text/plain'},          # relay owns body framing
            {'Host': 'evil.example'},                # routing
            {'Content-Length': '0'},                 # request smuggling
            {'Connection': 'close'},                 # hop-by-hop
            {'Transfer-Encoding': 'chunked'},
            {'Cookie': 'session=1'},
            {'Proxy-Authorization': 'Basic x'},
            {'X Bad Name': 'v'},                     # space is not a token char
            {'X-Bad:Name': 'v'},
            {'': 'v'},
            {'X-Multi': 'line1\r\nInjected: 1'},     # header injection
            {'X-Null': 'a\0b'},
            {'X-Len': 'v' * 10001},
            {'X-Type': 1},
            {'X-None': None},
        ]
        for case in cases:
            with self.subTest(case=list(case)[0]):
                with self.assertRaises(ValueError):
                    relay_config.custom_headers(case)
        with self.assertRaises(ValueError):
            relay_config.custom_headers({'X-H%d' % n: 'v' for n in range(relay_config.MAX_HEADERS + 1)})
        with self.assertRaises(ValueError):
            relay_config.custom_headers([('X-H', 'v')])
        with self.assertRaises(ValueError):
            relay_config.custom_headers({'X-Dup': 'a', 'x-dup': 'b'})

    def test_profiles_default_to_no_extra_headers(self):
        self.assertEqual(relay_config.preset('openai')['headers'], {})


class ConfiguredHeaderLifecycle(unittest.TestCase):
    def test_build_sends_headers_and_cannot_rewrite_body_framing(self):
        profile = relay_config.preset('openai')
        profile.update(apiKey='provider-key', headers={**GATEWAY, 'Authorization': 'Bearer gateway-override'})
        built = relay_config.build(profile, [{'role': 'user', 'content': 'hi'}])
        self.assertEqual(built['headers']['CF-Access-Client-Id'], 'client.access')
        self.assertEqual(built['headers']['CF-Access-Client-Secret'], 'gateway-secret-value')
        # Applied last, so a gateway may override the protocol credential.
        self.assertEqual(built['headers']['Authorization'], 'Bearer gateway-override')
        self.assertEqual(built['headers']['Content-Type'], 'application/json')

    def test_build_keeps_protocol_authorization_when_not_overridden(self):
        profile = relay_config.preset('openai')
        profile.update(apiKey='provider-key', headers=GATEWAY)
        built = relay_config.build(profile, [{'role': 'user', 'content': 'hi'}])
        self.assertEqual(built['headers']['Authorization'], 'Bearer provider-key')

    def test_user_agent_is_configurable_for_bot_protected_gateways(self):
        # A default Python-urllib agent is rejected by some gateway rules even
        # with a valid service token, so the agent must be overridable.
        profile = relay_config.preset('openai')
        profile.update(apiKey='provider-key', headers={**GATEWAY, 'User-Agent': 'TLAL-OS-relay/1.0'})
        built = relay_config.build(profile, [{'role': 'user', 'content': 'hi'}])
        self.assertEqual(built['headers']['User-Agent'], 'TLAL-OS-relay/1.0')
        self.assertEqual(relay.validate_request(built)[1]['User-Agent'], 'TLAL-OS-relay/1.0')

    def test_gemini_protocol_also_receives_configured_headers(self):
        profile = relay_config.preset('gemini')
        profile.update(apiKey='goog-key', headers=GATEWAY)
        built = relay_config.build(profile, [{'role': 'user', 'content': 'hi'}])
        self.assertEqual(built['headers']['x-goog-api-key'], 'goog-key')
        self.assertEqual(built['headers']['CF-Access-Client-Id'], 'client.access')

    def test_relay_forwards_configured_headers_and_still_blocks_reserved(self):
        profile = relay_config.preset('openai')
        profile.update(apiKey='provider-key', headers=GATEWAY)
        validated = relay.validate_request(relay_config.build(profile, [{'role': 'user', 'content': 'hi'}]))
        self.assertEqual(validated[1]['CF-Access-Client-Secret'], 'gateway-secret-value')
        for reserved in ({'Host': 'evil.example'}, {'Content-Length': '0'}, {'X Bad': 'v'}):
            with self.subTest(reserved=list(reserved)[0]):
                with self.assertRaises(ValueError):
                    relay.validate_request({'url': 'https://api.openai.com/v1/chat/completions',
                                            'headers': {'Content-Type': 'application/json', **reserved},
                                            'body': {'model': 'm'}})

    def test_store_round_trip_retains_and_redacts_headers(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'providers.json'
            store = relay_config.Store(path)
            profile = relay_config.preset('openai')
            profile.update(apiKey='provider-key', headers=GATEWAY)
            store.save(document(profile))

            # A redacted snapshot names the headers without exposing values.
            public = store.snapshot()
            self.assertNotIn('headers', public['profiles'][0])
            self.assertEqual(public['profiles'][0]['headerNames'],
                             ['CF-Access-Client-Id', 'CF-Access-Client-Secret'])
            self.assertNotIn('gateway-secret-value', json.dumps(public))
            self.assertEqual(store.snapshot(secrets=True)['profiles'][0]['headers'], GATEWAY)

            # Saving that redacted snapshot back must not silently drop them.
            store.save(document({k: v for k, v in store.snapshot()['profiles'][0].items()
                                 if k not in {'hasApiKey', 'headerNames'}}))
            self.assertEqual(store.active()['headers'], GATEWAY)

            # A changed destination drops retained credentials instead.
            moved = {k: v for k, v in store.snapshot()['profiles'][0].items()
                     if k not in {'hasApiKey', 'headerNames'}}
            moved['endpoint'] = 'https://other.example/v1/chat/completions'
            store.save(document(moved))
            self.assertEqual(store.active()['headers'], {})

    def test_stored_configuration_without_headers_still_loads(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'providers.json'
            legacy = relay_config.preset('openai')
            legacy.pop('headers')
            path.write_text(json.dumps(document(legacy)))
            self.assertEqual(relay_config.Store(path).active()['headers'], {})

    def test_save_rejects_invalid_configured_headers(self):
        with tempfile.TemporaryDirectory() as directory:
            store = relay_config.Store(pathlib.Path(directory) / 'providers.json')
            profile = relay_config.preset('openai')
            profile.update(apiKey='provider-key', headers={'Host': 'evil.example'})
            with self.assertRaises(ValueError):
                store.save(document(profile))


if __name__ == '__main__':
    unittest.main()
