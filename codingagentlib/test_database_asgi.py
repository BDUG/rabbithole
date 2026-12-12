"""Authenticated ASGI boundary: principal isolation, atomic preflight and limits."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from codingagentlib.python.database import Database
from codingagentlib.python.database_asgi import DatabaseASGI, DatabasePrincipal
from codingagentlib.python.database_mcp import VERSION, PREFIX


class ASGITests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Database(Path(self.temp.name) / 'store.sqlite')
        async def verify(token, resource):
            self.assertEqual(resource, 'https://db.example')
            if token == 'writer':
                return DatabasePrincipal('alice', frozenset({'a'}), frozenset({'a'}))
            if token == 'reader':
                return DatabasePrincipal('bob', frozenset({'a'}))
            if token == 'broken':
                raise RuntimeError('private verifier error')
        self.app = DatabaseASGI(self.db, resource='https://db.example', authorization_servers=['https://auth.example'], verify_token=verify)

    async def request(self, command=None, token='writer', path='/api/database', method='POST', headers=(), scheme='https'):
        body = json.dumps(command).encode()
        scope = {'type': 'http', 'scheme': scheme, 'method': method, 'path': path, 'headers': [
            (b'host', b'db.example'), (b'content-type', b'application/json'),
            (b'authorization', ('Bearer '+token).encode()), *headers]}
        sent = []
        async def receive():
            return {'type': 'http.request', 'body': body}
        async def send(event):
            sent.append(event)
        await self.app(scope, receive, send)
        return sent[0]['status'], json.loads(sent[1]['body']), dict(sent[0]['headers'])

    async def test_authentication_metadata_and_transport(self):
        for token in ('', 'wrong', 'broken'):
            status, body, headers = await self.request({'op': 'health'}, token)
            self.assertEqual(status, 401)
            self.assertIn(b'resource_metadata', headers[b'www-authenticate'])
            self.assertNotIn('private', str(body))
        self.assertEqual((await self.request({'op': 'health'}, scheme='http'))[0], 400)
        self.assertEqual((await self.request({}, headers=[(b'origin', b'https://evil.example')]))[0], 403)
        self.assertEqual((await self.request({}, headers=[(b'authorization', b'Bearer writer')]))[0], 400)
        status, body, _ = await self.request(path='/.well-known/oauth-protected-resource', method='GET', token='')
        self.assertEqual(status, 200)
        self.assertEqual(body['resource'], 'https://db.example')
        self.assertEqual((await self.request(path='/store.sqlite', method='GET'))[0], 404)

    async def test_namespace_read_write_and_atomic_batch(self):
        put = {'op': 'put', 'namespace': 'a', 'id': 'one', 'vector': [1, 0], 'expectedRevision': 0}
        self.assertEqual((await self.request(put))[0], 200)
        self.assertEqual((await self.request(put))[0], 409)
        self.assertEqual((await self.request(put, 'reader'))[0], 403)
        self.assertEqual((await self.request({'op': 'search', 'namespace': 'a', 'vector': [1, 0]}, 'reader'))[0], 200)
        self.assertEqual((await self.request({**put, 'id': 'two'}))[0], 200)
        edge = {'namespace': 'a', 'source': 'one', 'target': 'two', 'label': 'uses'}
        self.assertEqual((await self.request({**edge, 'op': 'link', 'properties': {'weight': 2}}))[0], 200)
        status, result, _ = await self.request({'op': 'edges', 'namespace': 'a'}, 'reader')
        self.assertEqual(status, 200)
        self.assertEqual(result['edges'][0]['properties'], {'weight': 2})
        self.assertEqual((await self.request({**edge, 'op': 'unlink'}, 'reader'))[0], 403)
        self.assertEqual((await self.request({**edge, 'op': 'unlink'}))[0], 200)
        self.assertEqual((await self.request({'op': 'get', 'namespace': 'ab', 'id': 'one'}))[0], 403)
        self.assertEqual((await self.request({'op': 'batch', 'commands': [
            {**put, 'id': 'three'}, {**put, 'namespace': 'other'}]}))[0], 403)
        self.assertIsNone(self.db.dispatch({'op': 'get', 'namespace': 'a', 'id': 'three'})['document'])

    async def test_mcp_retains_namespace_authorization(self):
        meta = {PREFIX+'protocolVersion': VERSION, PREFIX+'clientCapabilities': {}}
        frame = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {
            '_meta': meta, 'name': 'database_query', 'arguments': {'op': 'get', 'namespace': 'other', 'id': 'a'}}}
        headers = [(b'mcp-protocol-version', VERSION.encode()), (b'mcp-method', b'tools/call'),
                   (b'mcp-name', b'database_query'), (b'accept', b'application/json, text/event-stream')]
        status, body, _ = await self.request(frame, path='/api/database/mcp', headers=headers)
        self.assertEqual(status, 200)
        self.assertTrue(body['result']['isError'])
        self.assertNotIn('structuredContent', body['result'])

    async def test_limits_timeout_and_invalid_input(self):
        self.assertEqual((await self.request({}, headers=[(b'content-length', b'1048577')]))[0], 400)
        self.assertEqual((await self.request({}, headers=[(b'content-length', b'1')]))[0], 400)
        self.app.active = self.app.max_requests
        self.assertEqual((await self.request({'op': 'health'}))[0], 503)
        self.app.active = 0
        self.app.body_timeout = .01
        scope = {'type': 'http', 'scheme': 'https', 'method': 'POST', 'path': '/api/database',
                 'headers': [(b'host', b'db.example'), (b'authorization', b'Bearer writer'), (b'content-type', b'application/json')]}
        sent = []
        async def receive():
            await asyncio.sleep(1)
        async def send(event):
            sent.append(event)
        await self.app(scope, receive, send)
        self.assertEqual(sent[0]['status'], 408)
        self.assertEqual(self.app.active, 0)

    async def test_cancel_retains_capacity_until_transaction_finishes(self):
        import threading
        started, release = threading.Event(), threading.Event()
        dispatch = self.db.dispatch
        def blocked(command):
            started.set()
            release.wait(5)
            return dispatch(command)
        self.db.dispatch = blocked
        task = asyncio.create_task(self.request({'op': 'put', 'namespace': 'a', 'id': 'cancelled'}))
        try:
            self.assertTrue(await asyncio.to_thread(started.wait, 2))
            task.cancel()
            await asyncio.sleep(.02)
            self.assertEqual(self.app.active, 1)
            self.assertFalse(task.done())
        finally:
            release.set()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.app.active, 0)
        self.assertIsNotNone(dispatch({'op': 'get', 'namespace': 'a', 'id': 'cancelled'})['document'])


if __name__ == '__main__':
    unittest.main()
