"""SuiteDB: transactional local document, exact-vector and property-graph store."""
from __future__ import annotations

import json
import heapq
import math
import os
import sqlite3
from contextlib import closing
from pathlib import Path


class DatabaseConflict(ValueError):
    """A compare-and-swap revision did not match."""


def _name(value):
    if not isinstance(value, str) or not 0 < len(value) <= 256 or '\x00' in value:
        raise ValueError('Expected a nonempty name of at most 256 characters')
    return value


def _integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'Expected integer between {low} and {high}')
    return value


def _vector(value):
    if not isinstance(value, list) or not 1 <= len(value) <= 4096:
        raise ValueError('Vector requires 1..4096 finite numbers')
    if any(type(x) not in (int, float) or not math.isfinite(x) for x in value):
        raise ValueError('Vector requires finite numbers')
    norm = math.hypot(*value)
    if not math.isfinite(norm) or norm == 0:
        raise ValueError('Vector norm must be finite and nonzero')
    return [x / norm for x in value]


class Database:
    """One connection per transaction; safe to share across host threads.

    Exact search is intentionally capped at 10000 documents per namespace.
    Use backup() rather than copying a live SQLite file.
    """

    def __init__(self, path):
        candidate = Path(path).expanduser().absolute()
        if candidate.is_symlink():
            raise ValueError('Database path cannot be a symbolic link')
        self.path = candidate.resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            os.close(fd)
        with closing(self._connect()) as db:
            # Serialize schema validation before changing journal mode. A
            # concurrent constructor must not inspect another constructor's
            # partially initialized schema, and invalid existing files must
            # remain untouched.
            with db:
                db.execute('BEGIN IMMEDIATE')
                self._validate_schema(db, allow_empty=True)
            db.execute('PRAGMA journal_mode=WAL')
            # Initialization is atomic. Concurrent starters serialize before
            # creating tables; an interrupted initialization leaves an empty file.
            with db:
                db.execute('BEGIN IMMEDIATE')
                self._validate_schema(db, allow_empty=True)
                schema = '''
                CREATE TABLE IF NOT EXISTS namespaces (
                    name TEXT PRIMARY KEY, dimensions INTEGER);
                CREATE TABLE IF NOT EXISTS documents (
                    namespace TEXT NOT NULL REFERENCES namespaces(name),
                    id TEXT NOT NULL, properties TEXT NOT NULL, vector TEXT,
                    revision INTEGER NOT NULL, PRIMARY KEY(namespace,id));
                CREATE TABLE IF NOT EXISTS revisions (
                    namespace TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
                    PRIMARY KEY(namespace,id));
                INSERT OR IGNORE INTO revisions SELECT namespace,id,revision FROM documents;
                CREATE TABLE IF NOT EXISTS edges (
                    namespace TEXT NOT NULL, source TEXT NOT NULL,
                    target TEXT NOT NULL, label TEXT NOT NULL, properties TEXT NOT NULL,
                    PRIMARY KEY(namespace,source,target,label),
                    FOREIGN KEY(namespace,source) REFERENCES documents(namespace,id) ON DELETE CASCADE,
                    FOREIGN KEY(namespace,target) REFERENCES documents(namespace,id) ON DELETE CASCADE);
                CREATE INDEX IF NOT EXISTS edge_target ON edges(namespace,target);
                PRAGMA user_version=1;
                '''
                for statement in schema.split(';'):
                    if statement.strip():
                        db.execute(statement)

    @staticmethod
    def _validate_schema(db, *, allow_empty=False):
        """Reject unrelated/incomplete SQLite files without schema mutation."""
        version = db.execute('PRAGMA user_version').fetchone()[0]
        objects = list(db.execute("SELECT type,name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'"))
        if allow_empty and version == 0 and not objects:
            return
        if version != 1:
            raise ValueError('Expected an initialized SuiteDB schema')
        # name, declared type, NOT NULL, primary-key ordinal. Table names below
        # are literals; no request data participates in these PRAGMA statements.
        expected = {
            'namespaces': [('name', 'TEXT', 0, 1), ('dimensions', 'INTEGER', 0, 0)],
            'documents': [('namespace', 'TEXT', 1, 1), ('id', 'TEXT', 1, 2),
                          ('properties', 'TEXT', 1, 0), ('vector', 'TEXT', 0, 0), ('revision', 'INTEGER', 1, 0)],
            'revisions': [('namespace', 'TEXT', 1, 1), ('id', 'TEXT', 1, 2), ('revision', 'INTEGER', 1, 0)],
            'edges': [('namespace', 'TEXT', 1, 1), ('source', 'TEXT', 1, 2),
                      ('target', 'TEXT', 1, 3), ('label', 'TEXT', 1, 4), ('properties', 'TEXT', 1, 0)],
        }
        tables = {row[1] for row in objects if row[0] == 'table'}
        if tables != set(expected) or any(row[0] in {'view', 'trigger'} for row in objects):
            raise ValueError('Incompatible SuiteDB schema')
        for table, columns in expected.items():
            actual = [(row['name'], row['type'].upper(), row['notnull'], row['pk'])
                      for row in db.execute('PRAGMA table_info('+table+')')]
            if actual != columns:
                raise ValueError('Incompatible SuiteDB table structure')
        def foreign_keys(table):
            groups = {}
            for row in db.execute('PRAGMA foreign_key_list('+table+')'):
                groups.setdefault(row['id'], []).append((row['seq'], row['table'], row['from'],
                                                        row['to'], row['on_update'], row['on_delete']))
            return {tuple(sorted(group)) for group in groups.values()}
        if (foreign_keys('namespaces') or foreign_keys('revisions') or
            foreign_keys('documents') != {((0, 'namespaces', 'namespace', 'name', 'NO ACTION', 'NO ACTION'),)} or
            foreign_keys('edges') != {
                ((0, 'documents', 'namespace', 'namespace', 'NO ACTION', 'CASCADE'),
                 (1, 'documents', 'source', 'id', 'NO ACTION', 'CASCADE')),
                ((0, 'documents', 'namespace', 'namespace', 'NO ACTION', 'CASCADE'),
                 (1, 'documents', 'target', 'id', 'NO ACTION', 'CASCADE'))}):
            raise ValueError('Incompatible SuiteDB foreign keys')

    def _connect(self):
        # Creation is explicit in __init__. A removed/mistyped store must never
        # silently turn into a new empty file during an operator or data call.
        db = sqlite3.connect(self.path.as_uri()+'?mode=rw', uri=True, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA synchronous=FULL')
        return db

    @classmethod
    def open_existing(cls, path):
        """Open an operator source without initialization or schema migration."""
        candidate = Path(path).expanduser().absolute()
        if candidate.is_symlink() or not candidate.is_file():
            raise ValueError('Database must be an existing regular file')
        store = cls.__new__(cls)
        store.path = candidate.resolve()
        with closing(store._connect()) as db:
            store._validate_schema(db)
        return store

    def backup(self, destination):
        target = Path(destination).resolve()
        if target == self.path or target.exists():
            raise ValueError('Backup requires a new destination')
        fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        with closing(self._connect()) as source, closing(sqlite3.connect(target)) as output:
            source.backup(output)
            if output.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise RuntimeError('Backup integrity check failed')

    def check(self):
        """Check physical and referential integrity without exposing stored data."""
        with closing(self._connect()) as db, db:
            db.execute('BEGIN')
            integrity = [row[0] for row in db.execute('PRAGMA integrity_check')]
            foreign_keys = list(db.execute('PRAGMA foreign_key_check'))
            if integrity != ['ok'] or foreign_keys:
                raise RuntimeError('SuiteDB integrity check failed')
            return {'ok': True, 'schemaVersion': db.execute('PRAGMA user_version').fetchone()[0],
                    'documents': db.execute('SELECT count(*) FROM documents').fetchone()[0],
                    'edges': db.execute('SELECT count(*) FROM edges').fetchone()[0]}

    def dispatch(self, command):
        if not isinstance(command, dict):
            raise ValueError('Expected command object')
        with closing(self._connect()) as db, db:
            # Serialize writes before reading revisions, avoiding lost updates.
            db.execute('BEGIN IMMEDIATE' if command.get('op') in {'put', 'delete', 'link', 'unlink', 'batch'} else 'BEGIN')
            if command.get('op') == 'batch':
                items = command.get('commands')
                if not isinstance(items, list) or not 1 <= len(items) <= 100:
                    raise ValueError('Batch requires 1..100 commands')
                if any(not isinstance(x, dict) or x.get('op') not in {'put', 'delete', 'link', 'unlink'} for x in items):
                    raise ValueError('Batch accepts only put, delete, link and unlink')
                return {'results': [self._dispatch(db, x) for x in items]}
            return self._dispatch(db, command)

    @staticmethod
    def _document(row):
        return {'id': row['id'], 'properties': json.loads(row['properties']),
                'vector': json.loads(row['vector']) if row['vector'] else None,
                'revision': row['revision']}

    def _dispatch(self, db, c):
        op = c.get('op')
        if op == 'health':
            return {'service': 'SuiteDB', 'version': 1, 'search': 'exact-cosine'}
        ns = _name(c.get('namespace'))
        if op in {'link', 'unlink'} and 'expectedRevision' in c:
            raise ValueError('Edge operations do not support document expectedRevision')
        if op in {'put', 'get', 'delete'}:
            identity = _name(c.get('id'))
            row = db.execute('SELECT * FROM documents WHERE namespace=? AND id=?', (ns, identity)).fetchone()
            revision = row['revision'] if row else 0
            if op != 'get' and 'expectedRevision' in c:
                expected = _integer(c['expectedRevision'], 0, 2**63-2)
                if expected != revision:
                    raise DatabaseConflict('Document revision conflict')
            if op == 'get':
                return {'document': self._document(row) if row else None}
            if op == 'delete':
                db.execute('DELETE FROM documents WHERE namespace=? AND id=?', (ns, identity))
                return {'deleted': bool(row)}
            properties = c.get('properties', {})
            if not isinstance(properties, dict):
                raise ValueError('Properties must be a JSON object')
            encoded = json.dumps(properties, allow_nan=False)
            if len(encoded.encode()) > 262144:
                raise ValueError('Properties exceed 256 KiB')
            vector = _vector(c['vector']) if c.get('vector') is not None else None
            db.execute('INSERT OR IGNORE INTO namespaces(name) VALUES (?)', (ns,))
            if vector is not None:
                dimensions = db.execute('SELECT dimensions FROM namespaces WHERE name=?', (ns,)).fetchone()[0]
                if dimensions is not None and dimensions != len(vector):
                    raise ValueError('Vector dimension mismatch')
                db.execute('UPDATE namespaces SET dimensions=? WHERE name=?', (len(vector), ns))
            if row is None and db.execute('SELECT count(*) FROM documents WHERE namespace=?', (ns,)).fetchone()[0] >= 10000:
                raise ValueError('Namespace document capacity reached')
            previous = db.execute('SELECT revision FROM revisions WHERE namespace=? AND id=?', (ns, identity)).fetchone()
            next_revision = (previous[0] if previous else 0) + 1
            db.execute('INSERT INTO revisions VALUES (?,?,?) ON CONFLICT(namespace,id) DO UPDATE SET revision=excluded.revision', (ns, identity, next_revision))
            db.execute('INSERT INTO documents VALUES (?,?,?,?,?) ON CONFLICT(namespace,id) DO UPDATE SET properties=excluded.properties, vector=excluded.vector, revision=excluded.revision',
                       (ns, identity, encoded, json.dumps(vector) if vector else None, next_revision))
            return {'id': identity, 'revision': next_revision}
        if op == 'search':
            vector = _vector(c.get('vector'))
            limit = _integer(c.get('limit', 10), 1, 100)
            dimensions = db.execute('SELECT dimensions FROM namespaces WHERE name=?', (ns,)).fetchone()
            if dimensions and dimensions[0] is not None and dimensions[0] != len(vector):
                raise ValueError('Vector dimension mismatch')
            def scores():
                for row in db.execute('SELECT id,vector FROM documents WHERE namespace=? AND vector IS NOT NULL', (ns,)):
                    stored = json.loads(row['vector'])
                    yield (-sum(a*b for a,b in zip(vector, stored)), row['id'])
            # Retain only the best IDs, then load their properties. Large payloads
            # in unrelated documents must not multiply search working memory.
            hits = []
            for negative_score, identity in heapq.nsmallest(limit, scores()):
                row = db.execute('SELECT * FROM documents WHERE namespace=? AND id=?', (ns, identity)).fetchone()
                hits.append({**self._document(row), 'score': -negative_score})
            return {'matches': hits}
        if op == 'edges':
            limit = _integer(c.get('limit', 100), 1, 1000)
            clauses, arguments = ['namespace=?'], [ns]
            for field in ('source', 'target', 'label'):
                if field in c:
                    clauses.append(field+'=?')
                    arguments.append(_name(c[field]))
            if 'after' in c:
                cursor = c['after']
                if not isinstance(cursor, list) or len(cursor) != 3:
                    raise ValueError('Edge cursor requires source, target and label')
                arguments.extend(_name(part) for part in cursor)
                clauses.append('(source,target,label)>(?,?,?)')
            rows = db.execute('SELECT source,target,label,properties FROM edges WHERE '+
                              ' AND '.join(clauses)+' ORDER BY source,target,label LIMIT ?',
                              [*arguments, limit+1]).fetchall()
            edges = [{**dict(row), 'properties': json.loads(row['properties'])} for row in rows[:limit]]
            cursor = [edges[-1][field] for field in ('source', 'target', 'label')] if len(rows) > limit else None
            return {'edges': edges, 'nextCursor': cursor}
        if op == 'unlink':
            source, target, label = (_name(c.get(k)) for k in ('source', 'target', 'label'))
            result = db.execute('DELETE FROM edges WHERE namespace=? AND source=? AND target=? AND label=?',
                                (ns, source, target, label))
            return {'unlinked': result.rowcount > 0}
        if op == 'link':
            source, target, label = (_name(c.get(k)) for k in ('source', 'target', 'label'))
            properties = c.get('properties', {})
            if not isinstance(properties, dict):
                raise ValueError('Edge properties must be an object')
            encoded = json.dumps(properties, allow_nan=False)
            if len(encoded.encode()) > 16384:
                raise ValueError('Edge properties exceed 16 KiB')
            existing = db.execute('SELECT 1 FROM edges WHERE namespace=? AND source=? AND target=? AND label=?',
                                  (ns, source, target, label)).fetchone()
            if not existing and db.execute('SELECT count(*) FROM edges WHERE namespace=?', (ns,)).fetchone()[0] >= 50000:
                raise ValueError('Namespace edge capacity reached')
            try:
                db.execute('INSERT INTO edges VALUES (?,?,?,?,?) ON CONFLICT(namespace,source,target,label) DO UPDATE SET properties=excluded.properties',
                           (ns, source, target, label, encoded))
            except sqlite3.IntegrityError as error:
                raise ValueError('Both edge endpoints must exist in the namespace') from error
            return {'linked': True}
        if op == 'traverse':
            seed = _name(c.get('id'))
            depth = _integer(c.get('depth', 1), 0, 8)
            limit = _integer(c.get('limit', 100), 1, 1000)
            label = _name(c['label']) if 'label' in c else None
            if not db.execute('SELECT 1 FROM documents WHERE namespace=? AND id=?', (ns, seed)).fetchone():
                return {'ids': [], 'truncated': False}
            seen, frontier = {seed}, [seed]
            for _ in range(depth):
                following = []
                for source in frontier:
                    sql = 'SELECT target FROM edges WHERE namespace=? AND source=?'
                    args = [ns, source]
                    if label is not None:
                        sql += ' AND label=?'
                        args.append(label)
                    for row in db.execute(sql + ' ORDER BY target', args):
                        target = row[0]
                        if target not in seen:
                            if len(seen) >= limit:
                                return {'ids': sorted(seen), 'truncated': True}
                            seen.add(target)
                            following.append(target)
                frontier = following
                if not frontier:
                    break
            return {'ids': sorted(seen), 'truncated': False}
        raise ValueError('Unknown database operation')


class DatabaseClient:
    """Injected transport client; use Database for direct local storage."""

    def __init__(self, namespace, transport):
        self.namespace = _name(namespace)
        self.transport = transport

    def command(self, op, **arguments):
        return self.transport({**arguments, 'op': op, 'namespace': self.namespace})


def main():
    """Private operator entry point; never exposed as a model tool."""
    import argparse
    parser = argparse.ArgumentParser(description='SuiteDB integrity checks and consistent backups')
    parser.add_argument('--database', required=True)
    sub = parser.add_subparsers(dest='operation', required=True)
    sub.add_parser('check')
    backup = sub.add_parser('backup')
    backup.add_argument('destination')
    args = parser.parse_args()
    # A mistyped operator path must not silently create an empty database.
    if not Path(args.database).is_file():
        parser.error('Database must be an existing file')
    try:
        store = Database.open_existing(args.database)
        if args.operation == 'backup':
            store.backup(args.destination)
        print(json.dumps(store.check()))
    except (ValueError, RuntimeError, OSError, sqlite3.Error) as error:
        parser.exit(1, f'SuiteDB operation failed: {error}\n')


if __name__ == '__main__':
    main()
