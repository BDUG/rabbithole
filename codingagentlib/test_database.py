"""Durability, isolation and transactional graph/vector invariants."""
import concurrent.futures
import tempfile
import unittest
from pathlib import Path
from codingagentlib.python.database import Database, DatabaseConflict


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'data.sqlite'
        self.db = Database(self.path)

    def call(self, op, **kw):
        return self.db.dispatch(dict(op=op, namespace='test', **kw))

    def test_durability_backup_and_isolation(self):
        self.call('put', id='a', vector=[1, 0], properties={'text': 'hello'})
        self.assertEqual(Database(self.path).dispatch({'op': 'get', 'namespace': 'test', 'id': 'a'})['document']['revision'], 1)
        self.assertIsNone(self.db.dispatch({'op': 'get', 'namespace': 'other', 'id': 'a'})['document'])
        backup = Path(self.temp.name) / 'backup.sqlite'
        self.db.backup(backup)
        self.assertEqual(Database(backup).dispatch({'op': 'search', 'namespace': 'test', 'vector': [1, 0]})['matches'][0]['id'], 'a')

    def test_vectors(self):
        self.call('put', id='a', vector=[1, 0])
        self.call('put', id='b', vector=[0, 1])
        self.assertEqual(self.call('search', vector=[2, 0])['matches'][0]['id'], 'a')
        for vector in ([0, 0], [float('nan')], [True], [], [1, 2, 3]):
            with self.assertRaises(ValueError):
                self.call('put', id='bad', vector=vector)
        self.assertIsNone(self.call('get', id='bad')['document'])

    def test_operator_check_and_backup(self):
        import json
        import subprocess
        import sys
        self.call('put', id='a', vector=[1, 0])
        self.call('put', id='b', vector=[0, 1])
        self.call('link', source='a', target='b', label='uses')
        command = [sys.executable, '-m', 'codingagentlib.python.database', '--database', str(self.path)]
        check = subprocess.run(command + ['check'], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(check.stdout), {'ok': True, 'schemaVersion': 1, 'documents': 2, 'edges': 1})
        destination = Path(self.temp.name) / 'operator-backup.sqlite'
        subprocess.run(command + ['backup', str(destination)], capture_output=True, check=True)
        restored = Database(destination)
        self.assertEqual(restored.dispatch({'op': 'traverse', 'namespace': 'test', 'id': 'a'})['ids'], ['a', 'b'])
        self.assertEqual(restored.dispatch({'op': 'search', 'namespace': 'test', 'vector': [1, 0]})['matches'][0]['id'], 'a')
        self.assertNotEqual(subprocess.run(command + ['backup', str(destination)], capture_output=True).returncode, 0)
        missing = Path(self.temp.name) / 'missing.sqlite'
        self.assertNotEqual(subprocess.run([*command[:-1], str(missing), 'check'], capture_output=True).returncode, 0)
        self.assertFalse(missing.exists())

    def test_edge_capacity_still_allows_updates(self):
        from contextlib import closing
        self.call('put', id='a')
        with closing(self.db._connect()) as connection, connection:
            connection.executemany('INSERT INTO edges VALUES (?,?,?,?,?)',
                                   (('test', 'a', 'a', str(i), '{}') for i in range(50000)))
        self.call('link', source='a', target='a', label='0', properties={'updated': True})
        with self.assertRaisesRegex(ValueError, 'capacity'):
            self.call('link', source='a', target='a', label='new')

    def test_operator_never_initializes_unrelated_or_removed_store(self):
        import sqlite3
        from contextlib import closing
        unrelated = Path(self.temp.name) / 'unrelated.sqlite'
        with closing(sqlite3.connect(unrelated)) as connection:
            connection.execute('CREATE TABLE unrelated (value TEXT)')
        with self.assertRaisesRegex(ValueError, 'initialized'):
            Database.open_existing(unrelated)
        with closing(sqlite3.connect(unrelated)) as connection:
            tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            self.assertEqual(tables, ['unrelated'])
        self.path.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            self.call('health')
        self.assertFalse(self.path.exists())

    def test_atomic_rollback(self):
        with self.assertRaises(ValueError):
            self.db.dispatch({'op': 'batch', 'commands': [
                {'op': 'put', 'namespace': 'test', 'id': 'a'},
                {'op': 'link', 'namespace': 'test', 'source': 'a', 'target': 'missing', 'label': 'uses'}]})
        self.assertIsNone(self.call('get', id='a')['document'])

    def test_startup_rejects_unrelated_or_incomplete_schema_without_mutation(self):
        import sqlite3
        from contextlib import closing
        for version in (0, 1, 2):
            unrelated = Path(self.temp.name) / ('unrelated-'+str(version)+'.sqlite')
            with closing(sqlite3.connect(unrelated)) as connection:
                connection.execute('CREATE TABLE unrelated (value TEXT)')
                connection.execute('PRAGMA user_version='+str(version))
                connection.commit()
            before = unrelated.read_bytes()
            for opener in (Database, Database.open_existing):
                with self.assertRaises(ValueError):
                    opener(unrelated)
                self.assertEqual(unrelated.read_bytes(), before)
                self.assertFalse(Path(str(unrelated)+'-wal').exists())
        # The correct version and table names alone do not establish a store.
        with closing(self.db._connect()) as connection:
            connection.execute('DROP TABLE edges')
            connection.execute('CREATE TABLE edges (namespace TEXT, source TEXT, target TEXT, label TEXT, properties TEXT)')
        for opener in (Database, Database.open_existing):
            with self.assertRaisesRegex(ValueError, 'structure'):
                opener(self.path)

    def test_schema_requires_cascading_foreign_keys_and_reopens_valid_store(self):
        from contextlib import closing
        self.call('put', id='a', vector=[1, 0])
        self.call('put', id='b')
        self.call('link', source='a', target='b', label='uses')
        self.assertTrue(Database.open_existing(self.path).check()['ok'])
        self.assertEqual(Database(self.path).dispatch({'op': 'get', 'namespace': 'test', 'id': 'a'})['document']['revision'], 1)
        with closing(self.db._connect()) as connection:
            connection.execute('DROP TABLE edges')
            connection.execute('''CREATE TABLE edges (
                namespace TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
                label TEXT NOT NULL, properties TEXT NOT NULL,
                PRIMARY KEY(namespace,source,target,label))''')
        for opener in (Database, Database.open_existing):
            with self.assertRaisesRegex(ValueError, 'foreign keys'):
                opener(self.path)

    def test_concurrent_initialization_preserves_schema_and_data(self):
        path = Path(self.temp.name) / 'concurrent.sqlite'
        def initialize(index):
            return Database(path).dispatch({'op': 'put', 'namespace': 'shared', 'id': str(index)})
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            self.assertEqual(len(list(pool.map(initialize, range(8)))), 8)
        self.assertEqual(Database.open_existing(path).check()['documents'], 8)

    def test_failed_initialization_rolls_back_schema(self):
        import sqlite3
        from contextlib import closing
        class InterruptedDatabase(Database):
            def _connect(self):
                connection = super()._connect()
                connection.set_authorizer(lambda action, name, *args:
                    sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_CREATE_INDEX and name == 'edge_target'
                    else sqlite3.SQLITE_OK)
                return connection
        path = Path(self.temp.name) / 'interrupted.sqlite'
        with self.assertRaises(sqlite3.DatabaseError):
            InterruptedDatabase(path)
        with closing(sqlite3.connect(path)) as connection:
            self.assertEqual(connection.execute('PRAGMA user_version').fetchone()[0], 0)
            self.assertEqual(connection.execute('SELECT name FROM sqlite_master').fetchall(), [])
        self.assertTrue(Database(path).check()['ok'])

    def test_revision_race(self):
        self.call('put', id='a')
        def update(_):
            try:
                self.call('put', id='a', expectedRevision=1)
                return True
            except DatabaseConflict:
                return False
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            self.assertEqual(sum(pool.map(update, range(8))), 1)

    def test_graph_cycle_update_cascade(self):
        for identity in ('a', 'b', 'c'):
            self.call('put', id=identity)
        for source, target in [('a', 'b'), ('b', 'c'), ('c', 'a')]:
            self.call('link', source=source, target=target, label='uses')
        self.call('put', id='a', properties={'updated': True})
        self.assertEqual(self.call('traverse', id='a', depth=8)['ids'], ['a', 'b', 'c'])
        self.assertTrue(self.call('traverse', id='a', depth=8, limit=2)['truncated'])
        self.call('delete', id='b', expectedRevision=1)
        self.assertEqual(self.call('traverse', id='a', depth=8)['ids'], ['a'])
        with self.assertRaises(ValueError):
            self.call('link', source='a', target='b', label='uses')

    def test_relationship_properties_cursor_and_individual_removal(self):
        for identity in ('a', 'b', 'c'):
            self.call('put', id=identity)
        for target, label in [('b', 'first'), ('b', 'second'), ('c', 'first')]:
            self.call('link', source='a', target=target, label=label, properties={'weight': 2})
        found, cursor = [], None
        while True:
            page = self.call('edges', source='a', limit=1, **({'after': cursor} if cursor else {}))
            found.extend(page['edges'])
            cursor = page['nextCursor']
            if cursor is None:
                break
        self.assertEqual([(e['target'], e['label']) for e in found], [('b', 'first'), ('b', 'second'), ('c', 'first')])
        self.assertTrue(all(e['properties'] == {'weight': 2} for e in found))
        for operation in ('link', 'unlink'):
            with self.assertRaisesRegex(ValueError, 'expectedRevision'):
                self.call(operation, source='a', target='b', label='first', expectedRevision=1)
        self.assertEqual(len(self.call('edges', target='b', label='second')['edges']), 1)
        self.assertEqual(self.db.dispatch({'op': 'edges', 'namespace': 'other'})['edges'], [])
        self.assertTrue(self.call('unlink', source='a', target='b', label='first')['unlinked'])
        self.assertFalse(self.call('unlink', source='a', target='b', label='first')['unlinked'])
        self.assertIsNotNone(self.call('get', id='b')['document'])
        self.assertEqual(len(self.call('edges', source='a')['edges']), 2)
        with self.assertRaises(ValueError):
            self.db.dispatch({'op': 'batch', 'commands': [
                {'op': 'unlink', 'namespace': 'test', 'source': 'a', 'target': 'b', 'label': 'second'},
                {'op': 'link', 'namespace': 'test', 'source': 'a', 'target': 'missing', 'label': 'bad'}]})
        self.assertEqual(len(self.call('edges', target='b')['edges']), 1)
        for arguments in ({'after': []}, {'after': ['a', 'b', None]}, {'limit': 0}):
            with self.assertRaises(ValueError):
                self.call('edges', **arguments)

    def test_deleted_recreated_revision_rejects_stale_update(self):
        first = self.call('put', id='a')['revision']
        self.call('delete', id='a', expectedRevision=first)
        second = self.call('put', id='a', expectedRevision=0)['revision']
        self.assertGreater(second, first)
        with self.assertRaises(DatabaseConflict):
            self.call('put', id='a', expectedRevision=first)

    def test_mcp_stateless_metadata_and_read_only_tools(self):
        from codingagentlib.python.database_mcp import DatabaseMCP, VERSION, PREFIX
        service = DatabaseMCP(self.db)
        def frame(method, **params):
            return {'jsonrpc':'2.0','id':1,'method':method,'params':{
                '_meta':{PREFIX+'protocolVersion':VERSION,PREFIX+'clientCapabilities':{}}, **params}}
        status, value = service.frame(frame('server/discover'))
        self.assertEqual(status, 200)
        self.assertEqual(value['result']['supportedVersions'], [VERSION])
        self.assertEqual(value['result']['resultType'], 'complete')
        listing = service.frame(frame('tools/list'))[1]['result']
        self.assertEqual([t['name'] for t in listing['tools']], ['database_query'])
        self.assertEqual(service.frame(frame('tools/call',name='database_write',arguments={'op':'put','namespace':'test','id':'a'}))[0], 400)
        self.call('put', id='a', vector=[1,0])
        result = service.frame(frame('tools/call',name='database_query',arguments={'op':'search','namespace':'test','vector':[1,0]}))[1]['result']
        self.assertFalse(result['isError'])

        self.assertEqual(result['structuredContent']['matches'][0]['id'], 'a')
        self.assertEqual(service.frame(frame('initialize'))[0], 404)
        bad = frame('tools/list');bad['params']['_meta'][PREFIX+'protocolVersion']='2099'
        self.assertEqual(service.frame(bad)[1]['error']['code'], -32022)
        writable = DatabaseMCP(self.db,allow_writes=True)
        result = writable.frame(frame('tools/call',name='database_write',arguments={'op':'put','namespace':'test','id':'b'}))[1]['result']
        self.assertFalse(result['isError'])

    def test_stdio_notifications_emit_nothing_and_never_dispatch(self):
        import json
        import subprocess
        import sys
        from codingagentlib.python.database_mcp import VERSION, PREFIX
        meta = {PREFIX+'protocolVersion': VERSION, PREFIX+'clientCapabilities': {}}
        notification = {'jsonrpc': '2.0', 'method': 'tools/call', 'params': {'_meta': meta,
            'name': 'database_write', 'arguments': {'op': 'put', 'namespace': 'test', 'id': 'unrequested'}}}
        discover = {'jsonrpc': '2.0', 'id': 7, 'method': 'server/discover', 'params': {'_meta': meta}}
        output = subprocess.run([sys.executable, '-m', 'codingagentlib.python.database_mcp',
            '--database', str(self.path), '--allow-writes'], input=json.dumps(notification)+'\n'+json.dumps(discover)+'\n',
            text=True, capture_output=True, check=True)
        lines = output.stdout.splitlines()
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])['id'], 7)
        self.assertIsNone(self.call('get', id='unrequested')['document'])

    def test_committed_wal_survives_process_exit(self):
        import subprocess
        import sys
        code = """
import os, sys
from codingagentlib.python.database import Database
store = Database(sys.argv[1])
connection = store._connect()
store.dispatch({'op':'put','namespace':'test','id':'crash','vector':[1,0]})
os._exit(0)
"""
        subprocess.run([sys.executable, '-c', code, str(self.path)], check=True, timeout=10)
        self.assertEqual(self.call('get', id='crash')['document']['id'], 'crash')

    def test_graph_backup_restore_and_private_permissions(self):
        import os
        for identity in ('a', 'b'):
            self.call('put', id=identity, vector=[1,0])
        self.call('link', source='a', target='b', label='uses')
        target = Path(self.temp.name) / 'restored.sqlite'
        self.db.backup(target)
        restored = Database(target)
        self.assertEqual(restored.dispatch({'op':'traverse','namespace':'test','id':'a'})['ids'], ['a','b'])
        if os.name == 'posix':
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

    def test_mcp_stdio_entrypoint(self):
        import json
        import subprocess
        import sys
        from codingagentlib.python.database_mcp import VERSION, PREFIX
        frame = {'jsonrpc':'2.0','id':'stdio','method':'server/discover','params':{'_meta':{
            PREFIX+'protocolVersion':VERSION,PREFIX+'clientCapabilities':{}}}}
        result = subprocess.run([sys.executable,'-m','codingagentlib.python.database_mcp','--database',str(self.path)],
                                input=json.dumps(frame)+'\n',text=True,capture_output=True,check=True,timeout=10)
        response = json.loads(result.stdout)
        self.assertEqual(response['id'],'stdio')
        self.assertEqual(response['result']['supportedVersions'],[VERSION])
