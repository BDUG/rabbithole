"""Deterministic tests for the self-hosted remote task control plane."""
from __future__ import annotations

import io
import http.client
import fcntl
import hashlib
import os
from pathlib import Path
import subprocess
import sqlite3
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock
import json
import socket
from contextlib import closing

from server.remote_control.broker import ModelBroker
from server.remote_control.config import RemoteConfig
from server.remote_control import diff_worker
from server.remote_control.http import RemoteControlServer
from server.remote_control.runner import DockerTaskRunner
from server.remote_control.store import Conflict, RemoteTaskStore
from server.remote_control.workspace import prepare_task_workspace
from server import remote_control_server as remote_control_entrypoint


BOOTSTRAP = 'remote-control-test-bootstrap-token-48-characters'
class FakeClock:
    def __init__(self):
        self.value = 1_800_000_000.0

    def __call__(self):
        return self.value


def payload(**updates):
    value = {
        'workspaceId': 'demo', 'title': 'Task title', 'goal': 'Inspect the sample project',
        'allowEdits': False, 'allowCommands': False, 'maxSteps': 12, 'timeoutSeconds': 600,
    }
    value.update(updates)
    return value


class RemoteTaskStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.clock = FakeClock()
        self.store = RemoteTaskStore(Path(self.temp.name) / 'control.sqlite3', BOOTSTRAP, clock=self.clock)
        self.session_token, _ = self.store.pair(BOOTSTRAP)
        self.session = self.store.session(self.session_token)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, key='create-0001', **updates):
        result, replay = self.store.create_task(self.session['hash'], key, payload(**updates))
        self.assertFalse(replay)
        return result['taskId']

    def test_pairing_expiry_and_revocation(self):
        self.assertIsNotNone(self.store.session(self.session_token))
        self.clock.value += self.store.SESSION_TTL_SECONDS + 1
        self.assertIsNone(self.store.session(self.session_token))
        next_token, _ = self.store.pair(BOOTSTRAP)
        self.assertIsNotNone(self.store.session(next_token))
        self.store.revoke_session(next_token)
        self.assertIsNone(self.store.session(next_token))

    def test_v1_database_migrates_run_generation_without_losing_tasks(self):
        task_id = self.create('create-migrate-01')
        db = sqlite3.connect(self.store.path)
        try:
            db.execute('DROP TABLE steerings')
            db.execute('ALTER TABLE tasks DROP COLUMN run_generation')
            db.execute('PRAGMA user_version=1')
            db.commit()
        finally:
            db.close()
        migrated = RemoteTaskStore(self.store.path, BOOTSTRAP, clock=self.clock)
        self.assertEqual(migrated.get_task(task_id)['status'], 'draft')
        db = sqlite3.connect(self.store.path)
        try:
            columns = {row[1] for row in db.execute('PRAGMA table_info(tasks)')}
            version = db.execute('PRAGMA user_version').fetchone()[0]
        finally:
            db.close()
        self.assertIn('run_generation', columns)
        self.assertEqual(version, 2)

    def test_idempotency_replays_identical_task_and_rejects_key_reuse(self):
        first, replay = self.store.create_task(self.session['hash'], 'create-0002', payload())
        self.assertFalse(replay)
        same, replay = self.store.create_task(self.session['hash'], 'create-0002', payload())
        self.assertTrue(replay)
        self.assertEqual(first, same)
        with self.assertRaises(Conflict):
            self.store.create_task(self.session['hash'], 'create-0002', payload(title='Different'))

    def test_answer_does_not_resume_and_resume_requires_a_fresh_approval(self):
        task_id = self.create()
        self.store.start_task(self.session['hash'], 'start-0001', task_id)
        claimed = self.store.claim_next()
        self.assertEqual(claimed['status'], 'preparing')
        self.assertIsNone(claimed['answer'])
        self.store.set_worker_state(task_id, 'running')
        self.store.set_worker_state(task_id, 'waiting', question='Which module?')
        answer, _ = self.store.answer_task(self.session['hash'], 'answer-0001', task_id, 'Use module A')
        self.assertEqual(answer['status'], 'ready')
        self.assertIsNone(self.store.claim_next())
        self.store.start_task(self.session['hash'], 'start-0002', task_id)
        resumed = self.store.claim_next()
        self.assertEqual(resumed['answer'], 'Use module A')
        self.assertEqual(resumed['status'], 'preparing')

    def test_running_task_accepts_idempotent_steering_without_changing_run_state(self):
        task_id = self.create('create-steer-01')
        self.store.start_task(self.session['hash'], 'start-steer-01', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        self.clock.value += 1
        result, replay = self.store.steer_task(self.session['hash'], 'steer-key-0001', task_id,
                                              'Focus on the failing API test.')
        self.assertFalse(replay)
        self.assertEqual(result['status'], 'running')
        self.assertEqual(self.store.get_task(task_id)['status'], 'running')
        self.assertEqual(self.store.task_steerings(task_id), ['Focus on the failing API test.'])
        same, replay = self.store.steer_task(self.session['hash'], 'steer-key-0001', task_id,
                                            'Focus on the failing API test.')
        self.assertTrue(replay)
        self.assertEqual(same, result)
        self.assertEqual(len([event for event in self.store.events(task_id) if event['kind'] == 'steering_queued']), 1)

    def test_steering_is_bounded_and_scoped_to_the_current_run(self):
        task_id = self.create('create-steer-02')
        self.store.start_task(self.session['hash'], 'start-steer-02', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        for index in range(8):
            self.store.steer_task(self.session['hash'], 'steer-limit-%04d' % index, task_id,
                                  'Direction %d' % index)
        with self.assertRaises(Conflict):
            self.store.steer_task(self.session['hash'], 'steer-limit-0008', task_id, 'One more')
        self.assertEqual(len(self.store.task_steerings(task_id)), 8)
        self.store.set_worker_state(task_id, 'waiting', question='Continue?')
        self.assertEqual(self.store.task_steerings(task_id), [])
        self.store.answer_task(self.session['hash'], 'answer-steer-01', task_id, 'Continue')
        self.store.start_task(self.session['hash'], 'start-steer-03', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        self.assertEqual(self.store.task_steerings(task_id), [])

    def test_review_is_bound_to_a_sha256_diff_hash(self):
        task_id = self.create()
        self.store.start_task(self.session['hash'], 'start-0003', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        self.store.set_worker_state(task_id, 'review', summary='Complete')
        with self.assertRaises(ValueError):
            self.store.review_task(self.session['hash'], 'review-0001', task_id, 'accepted', expected_diff_hash='stale')
        digest = 'b' * 64
        result, replay = self.store.review_task(self.session['hash'], 'review-0002', task_id,
                                                'accepted', expected_diff_hash=digest)
        self.assertFalse(replay)
        self.assertEqual(result['status'], 'accepted')
        self.assertEqual(self.store.get_task(task_id)['reviewedDiffHash'], digest)

    def test_restart_marks_queued_and_running_work_interrupted_without_replay(self):
        queued = self.create('create-0003', title='Queued')
        running = self.create('create-0004', title='Running')
        self.store.start_task(self.session['hash'], 'start-0004', queued)
        self.store.claim_next()
        self.store.set_worker_state(queued, 'running')
        self.store.start_task(self.session['hash'], 'start-0005', running)
        self.assertEqual(self.store.reconcile_after_restart(), 2)
        self.assertEqual(self.store.get_task(queued)['status'], 'interrupted')
        self.assertEqual(self.store.get_task(running)['status'], 'interrupted')
        self.assertIsNone(self.store.claim_next())

    def test_event_cursor_is_monotonic_and_bounded(self):
        task_id = self.create('create-0005')
        self.store.append_event(task_id, 'progress', {'phase': 'working'})
        first = self.store.events(task_id, after=0, limit=1)
        second = self.store.events(task_id, after=first[-1]['sequence'])
        self.assertEqual(len(first), 1)
        self.assertEqual(len(second), 1)
        with self.assertRaises(ValueError):
            self.store.events(task_id, after=-1)


class DiffWorkerTests(unittest.TestCase):
    def test_bounded_diff_includes_tracked_new_and_symlink_files_without_external_diff(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            def git(*args):
                return subprocess.run(['git', '-C', str(root), *args], check=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()
            git('init', '-q')
            git('config', 'user.email', 'remote-test@example.invalid')
            git('config', 'user.name', 'Remote Test')
            (root / 'tracked.txt').write_text('before\n', encoding='utf-8')
            git('add', 'tracked.txt')
            git('commit', '-qm', 'base')
            base = git('rev-parse', 'HEAD')
            (root / 'tracked.txt').write_text('after\n', encoding='utf-8')
            (root / 'new file.txt').write_text('new content\n', encoding='utf-8')
            os.symlink('tracked.txt', root / 'new-link')
            marker = root / 'external-diff-ran'
            git('config', 'diff.external', '/bin/sh -c "touch external-diff-ran"')
            original_root = diff_worker.ROOT
            diff_worker.ROOT = root
            try:
                result = diff_worker.render(base)
            finally:
                diff_worker.ROOT = original_root
            self.assertTrue(result['ok'])
            self.assertIn('before', result['patch'])
            self.assertIn('after', result['patch'])
            self.assertIn('new content', result['patch'])
            self.assertIn(r'new\040file.txt', result['files'])
            self.assertIn('new-link', result['files'])
            self.assertFalse(marker.exists())
            self.assertLessEqual(len(result['patch'].encode('utf-8')), diff_worker.MAX_BYTES)

    def test_untracked_file_over_limit_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            subprocess.run(['git', '-C', str(root), 'init', '-q'], check=True)
            subprocess.run(['git', '-C', str(root), 'config', 'user.email', 'remote-test@example.invalid'], check=True)
            subprocess.run(['git', '-C', str(root), 'config', 'user.name', 'Remote Test'], check=True)
            (root / 'base.txt').write_text('base\n', encoding='utf-8')
            subprocess.run(['git', '-C', str(root), 'add', 'base.txt'], check=True)
            subprocess.run(['git', '-C', str(root), 'commit', '-qm', 'base'], check=True)
            base = subprocess.run(['git', '-C', str(root), 'rev-parse', 'HEAD'], check=True,
                                  stdout=subprocess.PIPE, text=True).stdout.strip()
            (root / 'large.bin').write_bytes(b'x' * (diff_worker.MAX_BYTES + 1))
            original_root = diff_worker.ROOT
            diff_worker.ROOT = root
            try:
                with self.assertRaisesRegex(ValueError, '1 MiB'):
                    diff_worker.render(base)
            finally:
                diff_worker.ROOT = original_root


class RemoteConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.workspace = self.root / 'workspace'
        self.workspace.mkdir()
        subprocess.run(['git', '-C', str(self.workspace), 'init', '-q'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'config', 'user.email', 'remote-test@example.invalid'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'config', 'user.name', 'Remote Test'], check=True)
        (self.workspace / 'README.md').write_text('registered source\n', encoding='utf-8')
        subprocess.run(['git', '-C', str(self.workspace), 'add', 'README.md'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'commit', '-qm', 'base'], check=True)
        self.config_path = self.root / 'remote.json'
        self.data_dir = self.root / 'private-data'
        self.source = {
            'dataDir': str(self.data_dir),
            'sandboxImage': 'registry.invalid/agent@sha256:' + 'd' * 64,
            'workspaces': [{'id': 'demo', 'name': 'Demo', 'path': str(self.workspace)}],
        }
        self.env = {
            'REMOTE_CONTROL_ORIGIN': 'https://remote.test:443/',
            'REMOTE_CONTROL_BOOTSTRAP_TOKEN': BOOTSTRAP,
            'REMOTE_CONTROL_MODEL': 'configured-model',
            'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
        }

    def tearDown(self):
        self.temp.cleanup()

    def write_config(self, source=None):
        self.config_path.write_text(json.dumps(source or self.source), encoding='utf-8')
        return self.config_path

    def test_valid_config_normalizes_origin_and_limits_workspace_access(self):
        config = RemoteConfig.load(self.write_config(), environ=self.env)
        self.assertEqual(config.origin, 'https://remote.test')
        self.assertEqual(config.host, '127.0.0.1')
        self.assertEqual(config.max_workers, 2)
        self.assertEqual(config.safe_workspace('demo').path, self.workspace)
        with self.assertRaisesRegex(ValueError, 'registered workspace'):
            config.safe_workspace(str(self.workspace))

    def test_config_rejects_non_https_origin_public_bind_and_data_workspace_overlap(self):
        with self.assertRaisesRegex(ValueError, 'HTTPS origin'):
            RemoteConfig.load(self.write_config(), environ={**self.env, 'REMOTE_CONTROL_ORIGIN': 'http://remote.test'})
        with self.assertRaisesRegex(ValueError, 'binds only to loopback'):
            RemoteConfig.load(self.write_config(), environ={**self.env, 'REMOTE_CONTROL_BIND': '0.0.0.0'})
        with self.assertRaisesRegex(ValueError, 'max workers must be 1..8'):
            RemoteConfig.load(self.write_config(), environ={**self.env, 'REMOTE_CONTROL_MAX_WORKERS': '9'})
        overlapping = {**self.source, 'dataDir': str(self.workspace / '.remote-data')}
        with self.assertRaisesRegex(ValueError, 'must not overlap'):
            RemoteConfig.load(self.write_config(overlapping), environ=self.env)


class TaskWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.workspace = self.root / 'workspace'
        self.workspace.mkdir()
        subprocess.run(['git', '-C', str(self.workspace), 'init', '-q'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'config', 'user.email', 'workspace-test@example.invalid'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'config', 'user.name', 'Workspace Test'], check=True)
        (self.workspace / 'README.md').write_text('clean\n', encoding='utf-8')
        subprocess.run(['git', '-C', str(self.workspace), 'add', 'README.md'], check=True)
        subprocess.run(['git', '-C', str(self.workspace), 'commit', '-qm', 'base'], check=True)
        self.data_dir = self.root / 'private-data'
        self.data_dir.mkdir(mode=0o700)
        registered = SimpleNamespace(path=self.workspace)
        self.config = SimpleNamespace(
            data_dir=self.data_dir,
            safe_workspace=lambda workspace_id: registered if workspace_id == 'demo' else None,
        )
        self.task = {'id': 'a' * 32, 'workspace_id': 'demo'}

    def tearDown(self):
        self.temp.cleanup()

    def test_partial_workspace_setup_removes_published_clone(self):
        runs = self.data_dir / 'runs'
        task_root = runs / self.task['id']
        state_root = runs / (self.task['id'] + '-state')
        original_replace = os.replace

        def fail_state_publish(source, destination):
            if Path(destination) == state_root:
                raise OSError('simulated storage failure')
            return original_replace(source, destination)

        with mock.patch('server.remote_control.workspace.os.replace', side_effect=fail_state_publish):
            with self.assertRaisesRegex(OSError, 'simulated storage failure'):
                prepare_task_workspace(self.config, self.task)

        self.assertFalse(task_root.exists(), 'a failed setup must not strand a task clone')
        self.assertFalse(state_root.exists())
        self.assertEqual(list(runs.iterdir()), [], 'temporary clone staging must be cleaned')


class ModelBrokerTests(unittest.TestCase):
    def test_broker_enforces_per_task_model_call_budget(self):
        with tempfile.TemporaryDirectory() as temporary:
            socket_path = Path(temporary) / 'model.sock'
            seen = []
            broker = ModelBroker(socket_path, lambda request: seen.append(request) or {'ok': 'fixture'},
                                 max_calls=1, steering_provider=lambda: ['Focus on API tests.'])

            def call():
                client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                try:
                    client.settimeout(3)
                    client.connect(str(socket_path))
                    client.sendall(b'{"protocol":"tlal-model-broker/1","request":{"prompt":"fixture"}}\n')
                    stream = client.makefile('rb')
                    return json.loads(stream.readline())
                finally:
                    client.close()

            try:
                first = call()
                second = call()
            finally:
                broker.close()
            self.assertEqual(first, {'ok': True, 'response': {'ok': 'fixture'}})
            self.assertFalse(second['ok'])
            self.assertIn('budget is exhausted', second['error'])
            self.assertEqual(len(seen), 1)
            self.assertEqual(seen[0]['humanSteering'], ['Focus on API tests.'])


class RemoteRunnerPoolTests(unittest.TestCase):
    def test_docker_cli_is_pinned_to_a_local_socket_and_gets_no_provider_secrets(self):
        with mock.patch.dict(os.environ, {
            'DOCKER_HOST': 'tcp://docker.example.test:2376',
            'REMOTE_CONTROL_MODEL_API_KEY': 'provider-secret-fixture',
            'REMOTE_CONTROL_BOOTSTRAP_TOKEN': 'bootstrap-secret-fixture',
        }, clear=False):
            with self.assertRaisesRegex(ValueError, 'local Unix socket'):
                DockerTaskRunner._docker_environment()
        with mock.patch.dict(os.environ, {
            'DOCKER_HOST': 'unix:///run/user/1001/docker.sock',
            'REMOTE_CONTROL_MODEL_API_KEY': 'provider-secret-fixture',
            'REMOTE_CONTROL_BOOTSTRAP_TOKEN': 'bootstrap-secret-fixture',
            'DOCKER_CONTEXT': 'untrusted-context',
        }, clear=False):
            environment = DockerTaskRunner._docker_environment()
        self.assertEqual(environment['DOCKER_HOST'], 'unix:///run/user/1001/docker.sock')
        self.assertNotIn('REMOTE_CONTROL_MODEL_API_KEY', environment)
        self.assertNotIn('REMOTE_CONTROL_BOOTSTRAP_TOKEN', environment)
        self.assertNotIn('DOCKER_CONTEXT', environment)

    def test_pool_runs_multiple_approved_tasks_concurrently_with_a_hard_limit(self):
        with tempfile.TemporaryDirectory() as temporary:
            store = RemoteTaskStore(Path(temporary) / 'control.sqlite3', BOOTSTRAP)
            token, _ = store.pair(BOOTSTRAP)
            session = store.session(token)
            task_ids = []
            for index in range(3):
                result, _ = store.create_task(session['hash'], 'pool-create-%d' % index,
                                              payload(title='Task %d' % index))
                task_id = result['taskId']
                task_ids.append(task_id)
                store.start_task(session['hash'], 'pool-start-%d' % index, task_id)
            config = SimpleNamespace(data_dir=Path(temporary), docker='/bin/true', max_workers=2,
                                     model_endpoint='', model_id='', model_api_key='')
            runner = DockerTaskRunner(config, store, docker='/bin/true', model=lambda request: request,
                                      poll_interval=0.01)
            lock = threading.Lock()
            active = 0
            peak = 0
            both_workers_active = threading.Event()

            def execute(task):
                nonlocal active, peak
                with lock:
                    active += 1
                    peak = max(peak, active)
                    if active == 2:
                        both_workers_active.set()
                time.sleep(0.1)
                store.set_worker_state(task['id'], 'failed', error='fixture complete')
                with lock:
                    active -= 1

            runner._execute = execute
            runner.start()
            try:
                self.assertTrue(both_workers_active.wait(3), 'two worker slots should run at once')
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    if all(store.get_task(task_id)['status'] == 'failed' for task_id in task_ids):
                        break
                    time.sleep(0.02)
                self.assertEqual([store.get_task(task_id)['status'] for task_id in task_ids], ['failed'] * 3)
                self.assertEqual(peak, 2)
            finally:
                runner.close()


class DockerRunnerCommandTests(unittest.TestCase):
    def test_worker_launch_uses_isolation_flags_and_never_passes_provider_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            workspace = root / 'workspace'
            workspace.mkdir()
            subprocess.run(['git', '-C', str(workspace), 'init', '-q'], check=True)
            subprocess.run(['git', '-C', str(workspace), 'config', 'user.email', 'remote-test@example.invalid'], check=True)
            subprocess.run(['git', '-C', str(workspace), 'config', 'user.name', 'Remote Test'], check=True)
            (workspace / 'README.md').write_text('clean\n', encoding='utf-8')
            subprocess.run(['git', '-C', str(workspace), 'add', 'README.md'], check=True)
            subprocess.run(['git', '-C', str(workspace), 'commit', '-qm', 'base'], check=True)
            data_dir = root / 'private-data'
            config_path = root / 'remote.json'
            config_path.write_text(json.dumps({
                'dataDir': str(data_dir),
                'sandboxImage': 'registry.invalid/agent@sha256:' + 'e' * 64,
                'workspaces': [{'id': 'demo', 'name': 'Demo', 'path': str(workspace)}],
            }), encoding='utf-8')
            environment = {
                'REMOTE_CONTROL_ORIGIN': 'https://remote.test',
                'REMOTE_CONTROL_BOOTSTRAP_TOKEN': BOOTSTRAP,
                'REMOTE_CONTROL_MODEL': 'configured-model',
                'REMOTE_CONTROL_MODEL_API_KEY': 'provider-secret-fixture',
                'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
            }
            config = RemoteConfig.load(config_path, environ=environment)
            store = RemoteTaskStore(config.database, BOOTSTRAP)
            token, _ = store.pair(BOOTSTRAP)
            session = store.session(token)
            created, _ = store.create_task(session['hash'], 'docker-create-0001', payload())
            task_id = created['taskId']
            store.start_task(session['hash'], 'docker-start-0001', task_id)
            task = store.claim_next()
            task_root, state_root, base_commit = prepare_task_workspace(config, task)
            store.set_worker_state(task_id, 'running', base_commit=base_commit,
                                   workdir=str(task_root), state_dir=str(state_root))
            task.update(base_commit=base_commit, workdir=str(task_root), state_dir=str(state_root))
            runner = DockerTaskRunner(config, store, docker='/bin/true', model=lambda request: request)
            launch = {}

            class FinishedProcess:
                def __init__(self):
                    self.stdout = io.StringIO(
                        '{"type":"started","sessionId":"fixture-session"}\n'
                        '{"type":"settled","result":{"status":"complete","sessionId":"fixture-session","summary":"Done"}}\n'
                    )
                    self.stderr = io.StringIO('')

                def poll(self):
                    return 0

                def wait(self, timeout=None):
                    return 0

                def kill(self):
                    return None

            def fake_popen(argv, **kwargs):
                launch['argv'] = argv
                launch['env'] = kwargs['env']
                return FinishedProcess()

            runner._docker = lambda *_args, **_kwargs: subprocess.CompletedProcess([], 0, '', '')
            with mock.patch('server.remote_control.runner.subprocess.Popen', side_effect=fake_popen):
                runner._execute(task)
            argv = launch['argv']
            for flag in ('--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
                         '--security-opt=no-new-privileges', '--memory=2048m', '--cpus=2.0'):
                self.assertIn(flag, argv)
            self.assertIn(config.sandbox_image, argv)
            self.assertIn('--env', argv)
            self.assertNotIn('REMOTE_CONTROL_MODEL_API_KEY', argv)
            self.assertNotIn('REMOTE_CONTROL_MODEL_API_KEY', launch['env'])
            self.assertNotIn('provider-secret-fixture', repr(argv))
            self.assertEqual(store.get_task(task_id)['status'], 'review')


class DockerDiffRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.data_dir = self.root / 'private-data'
        runs = self.data_dir / 'runs'
        self.task_id = 'b' * 32
        self.task_root = runs / self.task_id
        (self.task_root / '.git').mkdir(parents=True)
        self.task = {
            'id': self.task_id, 'status': 'review', 'workdir': str(self.task_root),
            'base_commit': 'c' * 40, 'reviewed_diff_hash': None,
        }
        self.config = SimpleNamespace(
            data_dir=self.data_dir,
            sandbox_image='registry.invalid/agent@sha256:' + 'd' * 64,
        )
        self.runner = DockerTaskRunner(self.config,
                                       SimpleNamespace(internal_task=lambda task_id: self.task),
                                       docker='/bin/true', model=lambda request: request)
        self.docker_calls = []

        def fake_docker(args, **kwargs):
            self.docker_calls.append((args, kwargs))
            return subprocess.CompletedProcess(args, 0, '', '')

        self.runner._docker = fake_docker
        self.real_popen = subprocess.Popen
        self.worker_process = None
        self.launch_argv = None

    def tearDown(self):
        self.temp.cleanup()

    def run_worker_output(self, program):
        def fake_popen(argv, **kwargs):
            self.launch_argv = argv
            self.worker_process = self.real_popen([os.sys.executable, '-c', program], **kwargs)
            return self.worker_process

        with mock.patch('server.remote_control.runner.subprocess.Popen', side_effect=fake_popen):
            return self.runner.diff(self.task_id)

    def test_sandboxed_diff_returns_hash_and_removes_container(self):
        patch = 'diff --git a/README.md b/README.md\n+reviewed change\n'
        frame = json.dumps({'ok': True, 'patch': patch, 'files': ['README.md']})
        result = self.run_worker_output('import sys; sys.stdout.write(%r)' % frame)

        self.assertEqual(result['diffHash'], hashlib.sha256(patch.encode('utf-8')).hexdigest())
        self.assertEqual(result['patch'], patch)
        self.assertEqual(result['files'], ['README.md'])
        self.assertIn('--network=none', self.launch_argv)
        self.assertIn('--read-only', self.launch_argv)
        self.assertEqual(self.docker_calls[-1][0][:2], ['rm', '-f'])

    def test_oversized_worker_response_is_killed_and_container_removed(self):
        program = "import sys, time; sys.stdout.write('x' * (3 * 1024 * 1024)); sys.stdout.flush(); time.sleep(20)"

        with self.assertRaisesRegex(ValueError, 'exceeded the review limit'):
            self.run_worker_output(program)

        self.assertIsNotNone(self.worker_process.returncode, 'worker process must be reaped after an oversized response')
        self.assertEqual(self.docker_calls[-1][0][:2], ['rm', '-f'])


class FakeRunner:
    def __init__(self):
        self.woken = 0
        self.stopped = []

    def wake(self):
        self.woken += 1

    def request_stop(self, task_id):
        self.stopped.append(task_id)

    def diff(self, _task_id):
        return {'diffHash': 'c' * 64, 'patch': '', 'files': [], 'fileCount': 0, 'truncated': False}


class RemoteControlHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = RemoteTaskStore(Path(self.temp.name) / 'control.sqlite3', BOOTSTRAP)
        self.runner = FakeRunner()
        workspace = SimpleNamespace(id='demo', name='Demo project')
        config = SimpleNamespace(origin='https://remote.test', workspaces={'demo': workspace}, safe_workspace=lambda key: workspace if key == 'demo' else None)
        self.server = RemoteControlServer(('127.0.0.1', 0), config, self.store, self.runner)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        self.cookie = ''

    def tearDown(self):
        self.connection.close()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temp.cleanup()

    def request(self, method, path, *, body=None, headers=None):
        request_headers = dict(headers or {})
        if body is not None:
            import json
            body = json.dumps(body)
            request_headers.setdefault('Content-Type', 'application/json')
        if self.cookie:
            request_headers.setdefault('Cookie', self.cookie)
        self.connection.request(method, path, body=body, headers=request_headers)
        response = self.connection.getresponse()
        raw = response.read()
        return response.status, dict(response.getheaders()), raw

    def test_origin_pairing_cookie_and_authenticated_task_creation(self):
        status, _, _ = self.request('POST', '/api/session/pair', body={'token': BOOTSTRAP},
                                    headers={'Origin': 'https://attacker.test'})
        self.assertEqual(status, 403)
        status, headers, raw = self.request('POST', '/api/session/pair', body={'token': BOOTSTRAP},
                                            headers={'Origin': 'https://remote.test'})
        self.assertEqual(status, 200)
        self.cookie = headers['Set-Cookie'].split(';', 1)[0]
        self.assertIn('Secure', headers['Set-Cookie'])
        self.assertIn('HttpOnly', headers['Set-Cookie'])
        self.assertIn('SameSite=Strict', headers['Set-Cookie'])
        self.assertIn(b'authenticated', raw)
        status, _, raw = self.request('POST', '/api/tasks', body=payload(), headers={
            'Origin': 'https://remote.test', 'Idempotency-Key': 'http-create-0001',
        })
        self.assertEqual(status, 201)
        self.assertIn(b'"status":"draft"', raw)
        self.assertEqual(self.runner.woken, 0)
        status, _, raw = self.request('GET', '/api/workspaces')
        self.assertEqual(status, 200)
        self.assertIn(b'Demo project', raw)

    def test_mutations_require_origin_and_session(self):
        status, _, _ = self.request('POST', '/api/tasks', body=payload(), headers={
            'Origin': 'https://remote.test', 'Idempotency-Key': 'http-create-0002',
        })
        self.assertEqual(status, 401)
        status, _, raw = self.request('GET', '/healthz')
        self.assertEqual(status, 200)
        self.assertIn(b'remote-agent-control/v1', raw)

    def test_cross_site_fetch_metadata_rejects_mutation_even_with_matching_origin(self):
        token, _ = self.store.pair(BOOTSTRAP)
        self.cookie = '__Host-remote_session=' + token
        status, _, raw = self.request('POST', '/api/tasks', body=payload(), headers={
            'Origin': 'https://remote.test',
            'Sec-Fetch-Site': 'cross-site',
            'Idempotency-Key': 'http-create-cross-site',
        })
        self.assertEqual(status, 403)
        self.assertIn(b'same-origin', raw)
        self.assertEqual(self.store.list_tasks(), [])

    def test_logout_revokes_the_session_and_clears_the_cookie(self):
        token, _ = self.store.pair(BOOTSTRAP)
        self.cookie = '__Host-remote_session=' + token
        status, headers, raw = self.request('POST', '/api/session/logout', body={}, headers={
            'Origin': 'https://remote.test',
        })
        self.assertEqual(status, 200)
        self.assertIn('Max-Age=0', headers['Set-Cookie'])
        self.assertIn(b'"authenticated":false', raw)
        status, _, raw = self.request('GET', '/api/session')
        self.assertEqual(status, 401)
        self.assertIn(b'"authenticated":false', raw)
        status, _, _ = self.request('POST', '/api/tasks', body=payload(), headers={
            'Origin': 'https://remote.test', 'Idempotency-Key': 'http-create-after-logout',
        })
        self.assertEqual(status, 401)
        self.assertEqual(self.store.list_tasks(), [])

    def test_pairing_rate_limit_and_mutation_body_limit(self):
        attempts = []
        for _ in range(11):
            status, _, _ = self.request('POST', '/api/session/pair', body={'token': 'invalid'}, headers={
                'Origin': 'https://remote.test',
            })
            attempts.append(status)
        self.assertEqual(attempts, [401] * 10 + [429])
        with closing(sqlite3.connect(self.store.path)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0], 0)

        token, _ = self.store.pair(BOOTSTRAP)
        self.cookie = '__Host-remote_session=' + token
        status, _, _ = self.request('POST', '/api/tasks', body=payload(), headers={
            'Origin': 'https://remote.test',
        })
        self.assertEqual(status, 400, 'task creation requires an idempotency key')
        status, _, _ = self.request('POST', '/api/tasks', body={'goal': 'x' * (25 * 1024)}, headers={
            'Origin': 'https://remote.test', 'Idempotency-Key': 'http-create-oversize',
        })
        self.assertEqual(status, 400, 'oversized task bodies must be rejected before task validation')
        self.assertEqual(self.store.list_tasks(), [])

    def test_running_task_steering_endpoint_does_not_change_task_status(self):
        token, _ = self.store.pair(BOOTSTRAP)
        session = self.store.session(token)
        task_result, _ = self.store.create_task(session['hash'], 'http-steer-create-01', payload())
        task_id = task_result['taskId']
        self.store.start_task(session['hash'], 'http-steer-start-01', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        self.cookie = '__Host-remote_session=' + token
        status, _, raw = self.request('POST', '/api/tasks/' + task_id + '/steer',
                                      body={'message': 'Inspect the failing test first.'}, headers={
                                          'Origin': 'https://remote.test',
                                          'Idempotency-Key': 'http-steer-key-01',
                                      })
        self.assertEqual(status, 202)
        self.assertIn(b'"status":"running"', raw)
        self.assertEqual(self.store.get_task(task_id)['status'], 'running')
        self.assertEqual(self.store.task_steerings(task_id), ['Inspect the failing test first.'])

    def test_authenticated_reads_bound_event_cursor_and_apply_security_headers(self):
        token, _ = self.store.pair(BOOTSTRAP)
        session = self.store.session(token)
        task_result, _ = self.store.create_task(session['hash'], 'http-read-create-01', payload())
        task_id = task_result['taskId']
        self.store.append_event(task_id, 'progress', {'phase': 'working'})
        self.cookie = '__Host-remote_session=' + token

        status, headers, raw = self.request('GET', '/api/tasks/' + task_id + '/events?after=0')
        self.assertEqual(status, 200)
        self.assertIn(b'"kind":"progress"', raw)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        status, _, _ = self.request('GET', '/api/tasks/' + task_id)
        self.assertEqual(status, 200)
        status, _, raw = self.request('GET', '/api/tasks/' + task_id + '/events?after=invalid')
        self.assertEqual(status, 400)
        status, headers, _ = self.request('GET', '/')
        self.assertEqual(status, 200)
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(headers['X-Frame-Options'], 'DENY')
        self.assertIn("default-src 'self'", headers['Content-Security-Policy'])

    def test_review_endpoint_rejects_stale_diff_before_recording_decision(self):
        token, _ = self.store.pair(BOOTSTRAP)
        session = self.store.session(token)
        task_result, _ = self.store.create_task(session['hash'], 'http-review-create-01', payload())
        task_id = task_result['taskId']
        self.store.start_task(session['hash'], 'http-review-start-01', task_id)
        self.store.claim_next()
        self.store.set_worker_state(task_id, 'running')
        self.store.set_worker_state(task_id, 'review', summary='Ready for review')
        self.cookie = '__Host-remote_session=' + token
        headers = {'Origin': 'https://remote.test', 'Idempotency-Key': 'http-review-decision-01'}

        status, _, raw = self.request('POST', '/api/tasks/' + task_id + '/review',
                                      body={'decision': 'accepted', 'diffHash': 'b' * 64}, headers=headers)
        self.assertEqual(status, 409)
        self.assertIn(b'diff changed', raw)
        self.assertEqual(self.store.get_task(task_id)['status'], 'review')
        self.assertIsNone(self.store.get_task(task_id)['reviewedDiffHash'])

        status, _, raw = self.request('POST', '/api/tasks/' + task_id + '/review',
                                      body={'decision': 'accepted', 'diffHash': 'c' * 64}, headers=headers)
        self.assertEqual(status, 202)
        self.assertIn(b'"status":"accepted"', raw)
        self.assertEqual(self.store.get_task(task_id)['reviewedDiffHash'], 'c' * 64)


class RemoteControlEntrypointTests(unittest.TestCase):
    def test_startup_failure_closes_runner_and_releases_the_service_lock(self):
        with tempfile.TemporaryDirectory() as temporary:
            data_dir = Path(temporary)
            config = SimpleNamespace(
                data_dir=data_dir,
                database=data_dir / 'control.sqlite3',
                bootstrap_token=BOOTSTRAP,
                max_workers=1,
            )
            runner = mock.Mock()
            runner.reconcile_containers.side_effect = RuntimeError('fixture reconciliation failure')
            stderr = io.StringIO()
            with mock.patch.object(remote_control_entrypoint.RemoteConfig, 'load', return_value=config), \
                    mock.patch.object(remote_control_entrypoint, 'RemoteTaskStore'), \
                    mock.patch.object(remote_control_entrypoint, 'DockerTaskRunner', return_value=runner), \
                    mock.patch.object(remote_control_entrypoint.sys, 'stderr', stderr):
                status = remote_control_entrypoint.main(['--config', str(data_dir / 'remote.json')])

            self.assertEqual(status, 2)
            self.assertIn('fixture reconciliation failure', stderr.getvalue())
            runner.close.assert_called_once_with()
            lock_fd = os.open(data_dir / '.service.lock', os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(lock_fd)


if __name__ == '__main__':
    unittest.main()
