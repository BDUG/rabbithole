"""Strict introspection claims and TLS policy; network drill is separate."""
import copy
import ssl
import unittest
from codingagentlib.python.database_oauth import IntrospectionVerifier


class OAuthTests(unittest.TestCase):
    def verifier(self, **options):
        return IntrospectionVerifier(endpoint='https://identity.example/introspect', issuer='https://identity.example',
                                     client_id='database', client_secret='test-secret', scope_grants={
                                         'read': {'read': ['a']}, 'write': {'write': ['a']}}, clock=lambda: 100, **options)

    def test_claim_checks_and_exact_scope_mapping(self):
        verifier = self.verifier()
        valid = {'active': True, 'iss': 'https://identity.example', 'aud': 'https://db.example',
                 'sub': 'alice', 'exp': 200, 'scope': 'read write unknown'}
        principal = verifier.principal(valid, 'https://db.example')
        self.assertEqual(principal.read, frozenset({'a'}))
        self.assertEqual(principal.write, frozenset({'a'}))
        for field, value in [('active', 1), ('active', False), ('iss', 'https://attacker.example'),
                             ('aud', 'https://other.example'), ('aud', {}), ('sub', ''), ('exp', 100),
                             ('exp', True), ('exp', float('inf')), ('nbf', 101), ('scope', [])]:
            invalid = {**valid, field: value}
            self.assertIsNone(verifier.principal(invalid, 'https://db.example'), (field, value))
        for field in ('active', 'iss', 'aud', 'sub', 'exp'):
            invalid = copy.copy(valid)
            del invalid[field]
            self.assertIsNone(verifier.principal(invalid, 'https://db.example'))
        principal = verifier.principal({**valid, 'scope': 'unknown', 'namespaces': ['secret']}, 'https://db.example')
        self.assertFalse(principal.read | principal.write)

    def test_verified_tls_and_scope_configuration_required(self):
        with self.assertRaises(ValueError):
            self.verifier(ssl_context=ssl._create_unverified_context())
        with self.assertRaises(ValueError):
            self.verifier(timeout=60)

    def test_configured_factory_fails_before_initializing_storage(self):
        import json
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from codingagentlib.python.database_host import create_app
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path, store = root/'host.json', root/'private'/'store.sqlite'
            config = {'database': str(store), 'resource': 'https://db.example',
                      'issuer': 'https://identity.example', 'introspectionEndpoint': 'https://identity.example/introspect',
                      'clientId': 'database', 'scopeGrants': {'read': {'read': ['a']}}}
            path.write_text(json.dumps(config))
            with patch.dict('os.environ', {'SUITEDB_CONFIG': str(path), 'SUITEDB_INTROSPECTION_SECRET': ''}):
                with self.assertRaises(ValueError):
                    create_app()
                self.assertFalse(store.exists())
            with patch.dict('os.environ', {'SUITEDB_CONFIG': str(path), 'SUITEDB_INTROSPECTION_SECRET': 'test-secret'}):
                path.write_text(json.dumps({**config, 'resource': 'http://db.example'}))
                with self.assertRaises(ValueError):
                    create_app()
                self.assertFalse(store.exists())
                path.write_text(json.dumps(config))
                app = create_app()
                self.assertEqual(app.database.check()['documents'], 0)


if __name__ == '__main__':
    unittest.main()
