"""Durable single-account task, event, pairing and review records."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
import uuid
from contextlib import closing

from codingagentlib.python.guardrails import redact_secrets


class Conflict(ValueError):
    """The requested transition is stale or already decided."""


class RemoteTaskStore:
    SESSION_TTL_SECONDS = 12 * 60 * 60
    IDEMPOTENCY_TTL_SECONDS = 30 * 24 * 60 * 60
    _ACTIVE = {'queued', 'preparing', 'running', 'stopping'}

    def __init__(self, path, bootstrap_token, *, clock=time.time):
        if not isinstance(bootstrap_token, str) or len(bootstrap_token) < 32:
            raise ValueError('Remote control bootstrap token must contain at least 32 characters')
        self.path = Path(path).expanduser().absolute()
        if any(part.is_symlink() for part in (self.path, *self.path.parents)):
            raise ValueError('Remote control database path cannot use symlinks')
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.path.parent, 0o700)
        self.bootstrap_hash = self._hash(bootstrap_token)
        self.clock = clock
        self.lock = threading.RLock()
        self._initialize()

    @staticmethod
    def _hash(value):
        return hashlib.sha256(value.encode('utf-8')).hexdigest()

    def _connect(self):
        connection = sqlite3.connect(self.path, timeout=20, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys=ON')
        connection.execute('PRAGMA busy_timeout=20000')
        return connection

    def _initialize(self):
        with self.lock, closing(self._connect()) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript('''
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    created_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    revoked_at REAL
                );
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    goal TEXT NOT NULL,
                    allow_edits INTEGER NOT NULL,
                    allow_commands INTEGER NOT NULL,
                    max_steps INTEGER NOT NULL,
                    timeout_seconds INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    session_id TEXT,
                    base_commit TEXT,
                    workdir TEXT,
                    state_dir TEXT,
                    answer TEXT,
                    result_summary TEXT,
                    outcome TEXT,
                    question TEXT,
                    error TEXT,
                    run_approved_at REAL,
                    run_approved_by TEXT,
                    run_generation INTEGER NOT NULL DEFAULT 0,
                    review_decision TEXT,
                    review_note TEXT,
                    reviewed_diff_hash TEXT
                );
                CREATE TABLE IF NOT EXISTS events (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                    created_at REAL NOT NULL,
                    kind TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS events_task_sequence ON events(task_id, sequence);
                CREATE TABLE IF NOT EXISTS steerings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                    run_generation INTEGER NOT NULL,
                    created_at REAL NOT NULL,
                    message TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS steerings_task_generation ON steerings(task_id, run_generation, id);
                CREATE TABLE IF NOT EXISTS idempotency (
                    session_hash TEXT NOT NULL,
                    operation TEXT NOT NULL,
                    request_key TEXT NOT NULL,
                    payload_hash TEXT NOT NULL,
                    response TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY(session_hash, operation, request_key)
                );
                PRAGMA user_version=2;
            ''')
            columns = {row['name'] for row in db.execute('PRAGMA table_info(tasks)')}
            if 'run_generation' not in columns:
                db.execute('ALTER TABLE tasks ADD COLUMN run_generation INTEGER NOT NULL DEFAULT 0')
        try:
            os.chmod(self.path, 0o600)
        except FileNotFoundError:
            pass

    def pair(self, token):
        if not isinstance(token, str) or not secrets.compare_digest(self._hash(token), self.bootstrap_hash):
            raise PermissionError('Pairing token is invalid')
        raw = secrets.token_urlsafe(32)
        now = self.clock()
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('INSERT INTO sessions(token_hash,created_at,expires_at) VALUES(?,?,?)',
                       (self._hash(raw), now, now + self.SESSION_TTL_SECONDS))
            db.execute('DELETE FROM sessions WHERE expires_at<=? OR revoked_at IS NOT NULL', (now,))
            db.commit()
        return raw, now + self.SESSION_TTL_SECONDS

    def session(self, raw):
        if not isinstance(raw, str) or len(raw) < 32:
            return None
        now = self.clock()
        with self.lock, closing(self._connect()) as db:
            row = db.execute('SELECT token_hash,expires_at FROM sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?',
                              (self._hash(raw), now)).fetchone()
        return dict(hash=row['token_hash'], expiresAt=row['expires_at']) if row else None

    def revoke_session(self, raw):
        if not isinstance(raw, str):
            return
        with self.lock, closing(self._connect()) as db:
            db.execute('UPDATE sessions SET revoked_at=? WHERE token_hash=?', (self.clock(), self._hash(raw)))

    def revoke_all_sessions(self):
        with self.lock, closing(self._connect()) as db:
            db.execute('UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL', (self.clock(),))

    @staticmethod
    def _payload_hash(payload):
        encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
        return hashlib.sha256(encoded.encode('utf-8')).hexdigest()

    @staticmethod
    def _validate_idempotency_key(key):
        if not isinstance(key, str) or not 8 <= len(key) <= 128 or any(ord(char) < 33 or ord(char) > 126 for char in key):
            raise ValueError('Provide an Idempotency-Key containing 8 to 128 printable characters')
        return key

    def _idempotent(self, db, session_hash, operation, key, payload, action):
        key = self._validate_idempotency_key(key)
        digest = self._payload_hash(payload)
        prior = db.execute('SELECT payload_hash,response FROM idempotency WHERE session_hash=? AND operation=? AND request_key=?',
                           (session_hash, operation, key)).fetchone()
        if prior:
            if not secrets.compare_digest(prior['payload_hash'], digest):
                raise Conflict('This Idempotency-Key was already used with a different request')
            return json.loads(prior['response']), True
        result = action()
        db.execute('INSERT INTO idempotency(session_hash,operation,request_key,payload_hash,response,created_at) VALUES(?,?,?,?,?,?)',
                   (session_hash, operation, key, digest, json.dumps(result, ensure_ascii=False), self.clock()))
        db.execute('DELETE FROM idempotency WHERE created_at<?', (self.clock() - self.IDEMPOTENCY_TTL_SECONDS,))
        return result, False

    def _event(self, db, task_id, kind, payload):
        cursor = db.execute('INSERT INTO events(task_id,created_at,kind,payload) VALUES(?,?,?,?)',
                            (task_id, self.clock(), kind, json.dumps(payload, ensure_ascii=False, separators=(',', ':'))))
        return cursor.lastrowid

    @staticmethod
    def public_task(row):
        return {
            'id': row['id'], 'workspaceId': row['workspace_id'], 'title': row['title'],
            'goal': row['goal'], 'allowEdits': bool(row['allow_edits']),
            'allowCommands': bool(row['allow_commands']), 'maxSteps': row['max_steps'],
            'timeoutSeconds': row['timeout_seconds'], 'status': row['status'],
            'createdAt': row['created_at'], 'updatedAt': row['updated_at'],
            'sessionId': row['session_id'], 'baseCommit': row['base_commit'],
            'summary': row['result_summary'], 'outcome': row['outcome'],
            'question': row['question'], 'error': row['error'],
            'runApprovedAt': row['run_approved_at'],
            'reviewDecision': row['review_decision'], 'reviewNote': row['review_note'],
            'reviewedDiffHash': row['reviewed_diff_hash'],
        }

    def _get_task_row(self, db, task_id):
        row = db.execute('SELECT * FROM tasks WHERE id=?', (task_id,)).fetchone()
        if not row:
            raise KeyError('Task not found')
        return row

    def create_task(self, session_hash, idempotency_key, payload):
        now = self.clock()
        task_id = uuid.uuid4().hex
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            def create():
                db.execute('''INSERT INTO tasks(id,workspace_id,title,goal,allow_edits,allow_commands,max_steps,timeout_seconds,status,created_at,updated_at)
                              VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
                           (task_id, payload['workspaceId'], payload['title'], payload['goal'],
                            int(payload['allowEdits']), int(payload['allowCommands']), payload['maxSteps'],
                            payload['timeoutSeconds'], 'draft', now, now))
                self._event(db, task_id, 'task_created', {
                    'workspaceId': payload['workspaceId'], 'title': payload['title'],
                    'allowEdits': payload['allowEdits'], 'allowCommands': payload['allowCommands'],
                })
                return {'taskId': task_id, 'status': 'draft'}
            result, replay = self._idempotent(db, session_hash, 'task:create', idempotency_key, payload, create)
            db.commit()
        return result, replay

    def list_tasks(self, *, limit=100):
        with self.lock, closing(self._connect()) as db:
            rows = db.execute('SELECT * FROM tasks ORDER BY updated_at DESC,id LIMIT ?', (limit,)).fetchall()
        return [self.public_task(row) for row in rows]

    def get_task(self, task_id):
        with self.lock, closing(self._connect()) as db:
            return self.public_task(self._get_task_row(db, task_id))

    def internal_task(self, task_id):
        with self.lock, closing(self._connect()) as db:
            return dict(self._get_task_row(db, task_id))

    def events(self, task_id, after=0, limit=200):
        if type(after) is not int or after < 0 or type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError('Invalid event cursor or limit')
        with self.lock, closing(self._connect()) as db:
            self._get_task_row(db, task_id)
            rows = db.execute('SELECT sequence,created_at,kind,payload FROM events WHERE task_id=? AND sequence>? ORDER BY sequence LIMIT ?',
                              (task_id, after, limit)).fetchall()
        return [{'sequence': row['sequence'], 'createdAt': row['created_at'], 'kind': row['kind'], 'payload': json.loads(row['payload'])} for row in rows]

    def append_event(self, task_id, kind, payload):
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            self._get_task_row(db, task_id)
            sequence = self._event(db, task_id, kind, payload)
            db.execute('UPDATE tasks SET updated_at=? WHERE id=?', (self.clock(), task_id))
            db.commit()
        return sequence

    def set_session_id(self, task_id, session_id):
        if not isinstance(session_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,120}', session_id):
            raise ValueError('Worker returned an invalid session ID')
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            row = self._get_task_row(db, task_id)
            if row['status'] not in {'preparing', 'running'}:
                db.rollback()
                return False
            db.execute('UPDATE tasks SET session_id=?,updated_at=? WHERE id=?', (session_id, self.clock(), task_id))
            self._event(db, task_id, 'worker_session_started', {'sessionId': session_id})
            db.commit()
        return True

    def _mutate(self, session_hash, idempotency_key, operation, task_id, payload, allowed, event_kind, event_payload, updates):
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            def action():
                row = self._get_task_row(db, task_id)
                if row['status'] not in allowed:
                    raise Conflict('Task is %s and does not allow this action' % row['status'])
                values = dict(updates(row))
                values['updated_at'] = self.clock()
                columns = ','.join('%s=?' % key for key in values)
                db.execute('UPDATE tasks SET %s WHERE id=?' % columns, (*values.values(), task_id))
                sequence = self._event(db, task_id, event_kind, event_payload(row) if callable(event_payload) else event_payload)
                return {'taskId': task_id, 'status': values.get('status', row['status']), 'eventSequence': sequence}
            result, replay = self._idempotent(db, session_hash, operation, idempotency_key, payload, action)
            db.commit()
        return result, replay

    def start_task(self, session_hash, idempotency_key, task_id):
        payload = {'taskId': task_id, 'action': 'start'}
        return self._mutate(session_hash, idempotency_key, 'task:%s:start' % task_id, task_id, payload,
                            {'draft', 'ready', 'failed', 'interrupted'}, 'run_approved',
                            lambda row: {'actor': 'human', 'fromStatus': row['status'], 'allowEdits': bool(row['allow_edits']), 'allowCommands': bool(row['allow_commands'])},
                            lambda row: {'status': 'queued', 'run_approved_at': self.clock(), 'run_approved_by': session_hash,
                                         'run_generation': row['run_generation'] + 1,
                                         'error': None, 'review_decision': None, 'review_note': None, 'reviewed_diff_hash': None})

    def answer_task(self, session_hash, idempotency_key, task_id, answer):
        if not isinstance(answer, str) or not answer.strip() or len(answer) > 8000:
            raise ValueError('Answer must contain 1 to 8,000 characters')
        payload = {'taskId': task_id, 'answer': answer}
        return self._mutate(session_hash, idempotency_key, 'task:%s:answer' % task_id, task_id, payload,
                            {'waiting', 'changes_requested'}, 'follow_up_received',
                            {'characters': len(answer)},
                            lambda row: {'status': 'ready', 'answer': answer.strip(), 'question': None, 'review_note': None, 'error': None})

    def steer_task(self, session_hash, idempotency_key, task_id, message):
        if not isinstance(message, str) or not message.strip() or len(message) > 4000:
            raise ValueError('Steering message must contain 1 to 4,000 characters')
        message = redact_secrets(message.strip())
        payload = {'taskId': task_id, 'message': message}
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            def queue_steering():
                row = self._get_task_row(db, task_id)
                if row['status'] != 'running':
                    raise Conflict('Task is %s; steering is available only while it is running' % row['status'])
                count = db.execute('SELECT COUNT(*) FROM steerings WHERE task_id=? AND run_generation=?',
                                   (task_id, row['run_generation'])).fetchone()[0]
                if count >= 8:
                    raise Conflict('This run already has eight steering messages; stop or wait for the next run')
                cursor = db.execute('INSERT INTO steerings(task_id,run_generation,created_at,message) VALUES(?,?,?,?)',
                                    (task_id, row['run_generation'], self.clock(), message))
                sequence = self._event(db, task_id, 'steering_queued', {'actor': 'human', 'message': message})
                db.execute('UPDATE tasks SET updated_at=? WHERE id=?', (self.clock(), task_id))
                return {'taskId': task_id, 'status': row['status'], 'steeringId': cursor.lastrowid,
                        'eventSequence': sequence}
            result, replay = self._idempotent(db, session_hash, 'task:%s:steer' % task_id,
                                              idempotency_key, payload, queue_steering)
            db.commit()
        return result, replay

    def task_steerings(self, task_id):
        with self.lock, closing(self._connect()) as db:
            row = self._get_task_row(db, task_id)
            if row['status'] != 'running':
                return []
            rows = db.execute('SELECT message FROM steerings WHERE task_id=? AND run_generation=? ORDER BY id LIMIT 8',
                              (task_id, row['run_generation'])).fetchall()
        return [row['message'] for row in rows]

    def stop_task(self, session_hash, idempotency_key, task_id):
        payload = {'taskId': task_id, 'action': 'stop'}
        return self._mutate(session_hash, idempotency_key, 'task:%s:stop' % task_id, task_id, payload,
                            {'queued', 'preparing', 'running', 'waiting', 'ready'}, 'stop_requested',
                            lambda row: {'fromStatus': row['status']},
                            lambda row: {'status': 'cancelled' if row['status'] in {'queued', 'waiting', 'ready'} else 'stopping'})

    def review_task(self, session_hash, idempotency_key, task_id, decision, note='', expected_diff_hash=''):
        if decision not in {'accepted', 'changes_requested', 'rejected'}:
            raise ValueError('Review decision must be accepted, changes_requested or rejected')
        if not isinstance(note, str) or len(note) > 4000:
            raise ValueError('Review note must be at most 4,000 characters')
        if decision == 'changes_requested' and not note.strip():
            raise ValueError('Add a short note describing the requested changes')
        if not isinstance(expected_diff_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_diff_hash):
            raise ValueError('Review must name the current diff hash')
        note = redact_secrets(note.strip())
        payload = {'taskId': task_id, 'decision': decision, 'note': note, 'diffHash': expected_diff_hash, 'actor': 'human'}
        return self._mutate(session_hash, idempotency_key, 'task:%s:review' % task_id, task_id, payload,
                            {'review'}, 'diff_reviewed', payload,
                            lambda row: {'status': decision, 'review_decision': decision, 'review_note': note,
                                         'reviewed_diff_hash': expected_diff_hash})

    def claim_next(self):
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("SELECT id FROM tasks WHERE status='queued' ORDER BY created_at,id LIMIT 1").fetchone()
            if not row:
                db.commit()
                return None
            task_id = row['id']
            task = dict(self._get_task_row(db, task_id))
            db.execute("UPDATE tasks SET status='preparing',answer=NULL,updated_at=? WHERE id=? AND status='queued'", (self.clock(), task_id))
            self._event(db, task_id, 'worker_preparing', {})
            task['status'] = 'preparing'
            task['updated_at'] = self.clock()
            db.commit()
            return task

    def set_worker_state(self, task_id, status, *, session_id=None, base_commit=None, workdir=None, state_dir=None,
                         outcome=None, summary=None, question=None, error=None):
        allowed = {
            'running': {'preparing', 'running'}, 'waiting': {'preparing', 'running'},
            'review': {'preparing', 'running'}, 'failed': {'preparing', 'running'},
            'interrupted': {'preparing', 'running', 'stopping'}, 'cancelled': {'stopping', 'preparing', 'running'},
        }
        if status not in allowed:
            raise ValueError('Invalid worker task state')
        now = self.clock()
        values = {'status': status, 'updated_at': now}
        for key, value in (('session_id', session_id), ('base_commit', base_commit), ('workdir', workdir),
                           ('state_dir', state_dir), ('outcome', outcome), ('result_summary', summary),
                           ('question', question), ('error', error)):
            if value is not None:
                values[key] = value
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            row = self._get_task_row(db, task_id)
            if row['status'] not in allowed[status]:
                db.rollback()
                return False
            columns = ','.join('%s=?' % key for key in values)
            db.execute('UPDATE tasks SET %s WHERE id=?' % columns, (*values.values(), task_id))
            kind = {'running': 'run_started', 'waiting': 'agent_question', 'review': 'agent_completed',
                    'failed': 'run_failed', 'interrupted': 'run_interrupted', 'cancelled': 'run_cancelled'}[status]
            payload = {}
            if session_id: payload['sessionId'] = session_id
            if outcome: payload['outcome'] = outcome
            if summary: payload['summary'] = summary[:1200]
            if question: payload['question'] = question[:1200]
            if error: payload['error'] = error[:500]
            self._event(db, task_id, kind, payload)
            db.commit()
        return True

    def reconcile_after_restart(self):
        """Fail closed after a service restart; active work is never replayed."""
        now = self.clock()
        with self.lock, closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            rows = db.execute("SELECT id,status FROM tasks WHERE status IN ('queued','preparing','running','stopping')").fetchall()
            for row in rows:
                db.execute("UPDATE tasks SET status='interrupted',updated_at=?,error=? WHERE id=?",
                           (now, 'The remote control service restarted; inspect the saved task before explicitly retrying.', row['id']))
                self._event(db, row['id'], 'run_interrupted', {'previousStatus': row['status'], 'automaticReplay': False})
            db.commit()
        return len(rows)

    def workspace_paths(self):
        with self.lock, closing(self._connect()) as db:
            rows = db.execute('SELECT DISTINCT workspace_id FROM tasks').fetchall()
        return [row['workspace_id'] for row in rows]

