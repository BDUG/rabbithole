"""Real HTTP boundary and MCP/runtime permission integration for SuiteDB."""
import http.client
import json
import tempfile
import threading
import unittest
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from codingagentlib import Database, Runtime
from codingagentlib.rpc import MCPService
from server.server import Handler


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(self.root)))
        self.server.store = SimpleNamespace(path=self.root/'relay.json')
        self.server.database = Database(self.root / 'database' / 'data.sqlite3')
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, command, headers=None, path='/api/database', method='POST'):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        self.addCleanup(conn.close)
        conn.request(method, path, json.dumps(command), headers or {'Content-Type':'application/json','X-Architex-Request':'1'})
        response = conn.getresponse()
        return response.status, response.read()

    def test_roundtrip_conflict_and_body_validation(self):
        put = {'op':'put','namespace':'app','id':'a','expectedRevision':0,'vector':[1,0]}
        self.assertEqual(self.request(put)[0], 200)
        self.assertEqual(self.request(put)[0], 409)
        status, body = self.request({'op':'search','namespace':'app','vector':[1,0]})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)['matches'][0]['id'], 'a')
        self.assertEqual(self.request([])[0], 400)
        self.assertEqual(self.request(put, {'Content-Type':'text/plain','X-Architex-Request':'1'})[0], 400)

    def test_origin_header_and_private_files(self):
        self.assertEqual(self.request({'op':'health'}, {'Content-Type':'application/json'})[0], 403)
        self.assertEqual(self.request({'op':'health'}, {'Content-Type':'application/json','X-Architex-Request':'1','Origin':'https://evil.example'})[0], 403)
        for suffix in ('','-wal','-shm'):
            self.assertEqual(self.request({}, path='/database/data.sqlite3'+suffix, method='GET')[0], 404)


    def test_modern_mcp_headers_version_and_query(self):
        from codingagentlib.python.database_mcp import VERSION, PREFIX
        frame = {'jsonrpc':'2.0','id':1,'method':'server/discover','params':{'_meta':{
            PREFIX+'protocolVersion':VERSION,PREFIX+'clientCapabilities':{}}}}
        headers = {'Content-Type':'application/json','X-Architex-Request':'1',
                   'Accept':'application/json, text/event-stream',
                   'MCP-Protocol-Version':VERSION,'Mcp-Method':'server/discover'}
        status, body = self.request(frame,headers,path='/api/database/mcp')
        self.assertEqual(status,200)
        self.assertEqual(json.loads(body)['result']['supportedVersions'],[VERSION])
        bad = {**headers,'Mcp-Method':'tools/call'}
        status, body = self.request(frame,bad,path='/api/database/mcp')
        self.assertEqual(status,400)
        self.assertEqual(json.loads(body)['error']['code'],-32020)
        self.assertEqual(self.request({},path='/api/database/mcp',method='GET')[0],405)


class RuntimeTests(unittest.TestCase):
    def test_tools_discovery_and_permission_boundary(self):
        with tempfile.TemporaryDirectory() as root:
            runtime = Runtime(root, remember_sessions=False)
            self.addCleanup(runtime.close)
            service = MCPService(runtime)
            service.request('initialize', {})
            definitions = {t['name']:t for t in runtime.health()['tools']}
            from codingagentlib.python.runtime_tools import tool_definition
            self.assertEqual(tool_definition(definitions['database_query'])['parameters']['properties']['vector']['type'],'array')
            self.assertEqual(tool_definition(definitions['database_write'])['permission'],'edits')
            self.assertIn('edges',tool_definition(definitions['database_query'])['parameters']['properties']['op']['enum'])
            self.assertEqual(tool_definition(definitions['database_query'])['parameters']['properties']['after']['minItems'],3)
            names = {t['name'] for t in service.request('tools/list', {})['tools']}
            self.assertTrue({'database_query','database_write'} <= names)
            read_only = runtime.sessions[service.session]
            with self.assertRaises(PermissionError):
                runtime.execute(read_only, 'database_write', {'op':'put','id':'a'})
            writable = runtime.start({'goal':'Store records','allowEdits':True})
            session = runtime.sessions[writable['id']]
            runtime.execute(session, 'database_write', {'op':'put','id':'a','vector':[1,0],'expectedRevision':0})
            self.assertEqual(runtime.execute(read_only, 'database_query', {'op':'search','vector':[1,0]})['matches'][0]['id'], 'a')
            runtime.execute(session, 'database_write', {'op':'put','id':'b'})
            runtime.execute(session, 'database_write', {'op':'link','source':'a','target':'b','label':'uses','properties':{'weight':7}})
            self.assertEqual(runtime.execute(read_only, 'database_query', {'op':'edges','source':'a'})['edges'][0]['properties']['weight'],7)
            with self.assertRaises(PermissionError):
                runtime.execute(read_only, 'database_write', {'op':'unlink','source':'a','target':'b','label':'uses'})
            self.assertTrue(runtime.execute(session, 'database_write', {'op':'unlink','source':'a','target':'b','label':'uses'})['unlinked'])
            self.assertEqual(runtime.execute(read_only, 'database_query', {'op':'edges'})['edges'],[])
            with self.assertRaises(ValueError):
                runtime.execute(read_only, 'database_query', {'op':'delete','id':'a'})
