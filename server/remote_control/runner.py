"""Bounded one-host queue supervisor for isolated Docker task workers."""
from __future__ import annotations

import json
import hashlib
import os
from pathlib import Path
import queue
import re
import shutil
import selectors
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from codingagentlib.python.guardrails import redact_secrets

from .broker import ModelBroker, provider_model
from .workspace import prepare_task_workspace


_TASK_ID = re.compile(r'^[a-f0-9]{32}$')
_MAX_WORKER_LINE = 64 * 1024
_ROOT = Path(__file__).resolve().parents[2]


class DockerTaskRunner:
    def __init__(self, config, store, *, docker=None, model=None, poll_interval=0.25):
        self.config = config
        self.store = store
        self.docker = docker or shutil.which(config.docker)
        if not self.docker:
            raise ValueError('Docker is required for the remote task runner')
        self.docker_env = self._docker_environment()
        self.model = model or provider_model(config.model_endpoint, config.model_id, config.model_api_key)
        self.poll_interval = poll_interval
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._threads = []
        self._active_lock = threading.RLock()
        self._active_tasks = set()
        self._active_processes = {}
        self._diff_lock = threading.Lock()
        self.instance_id = hashlib.sha256(str(config.data_dir).encode('utf-8')).hexdigest()[:20]

    @staticmethod
    def _docker_environment():
        host = os.environ.get('DOCKER_HOST')
        if not host:
            uid = os.geteuid() if hasattr(os, 'geteuid') else None
            if uid is None:
                raise ValueError('Rootless Docker must use a local Unix socket')
            host = 'unix:///run/user/%d/docker.sock' % uid
        if (not host.startswith('unix:///') or host.startswith('unix:////')
                or any(char in host for char in ('\x00', '\r', '\n', '?', '#'))):
            raise ValueError('Docker must use a local Unix socket; remote Docker contexts are not supported')
        socket_path = host[len('unix://'):]
        if not Path(socket_path).is_absolute():
            raise ValueError('Docker Unix socket path must be absolute')
        return {
            'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
            'HOME': os.environ.get('HOME', '/nonexistent'),
            'DOCKER_HOST': host,
        }

    def preflight(self):
        if os.name != 'posix' or not sys.platform.startswith('linux'):
            raise ValueError('The initial remote Docker runner requires a Linux host')
        if hasattr(os, 'geteuid') and os.geteuid() == 0:
            raise ValueError('Run the remote control service as a dedicated unprivileged user')
        version = subprocess.run([self.docker, 'version', '--format', '{{.Server.Version}}'],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=15,
                                 env=self.docker_env)
        if version.returncode != 0 or not version.stdout.strip():
            raise ValueError('Docker Engine is unavailable to the remote control service user')
        security = subprocess.run([self.docker, 'info', '--format', '{{json .SecurityOptions}}'],
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=15,
                                  env=self.docker_env)
        if security.returncode != 0 or 'rootless' not in security.stdout.lower():
            raise ValueError('Configure rootless Docker for the remote task runner')
        image = subprocess.run([self.docker, 'image', 'inspect', '--format', '{{.Id}}', self.config.sandbox_image],
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=20,
                               env=self.docker_env)
        if image.returncode != 0 or not image.stdout.strip().startswith('sha256:'):
            raise ValueError('Preload the configured digest-pinned sandbox image; remote control never pulls images')

    def reconcile_containers(self):
        self._stop_stale_containers()

    def _docker(self, args, *, timeout=20, check=False):
        return subprocess.run([self.docker, *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True, timeout=timeout, check=check, env=self.docker_env)

    def _stop_stale_containers(self):
        listed = self._docker(['ps', '-aq', '--filter', 'label=tlal.remote-control=' + self.instance_id], timeout=20)
        if listed.returncode != 0:
            raise ValueError('Could not inspect prior remote task containers')
        names = [item for item in listed.stdout.splitlines() if re.fullmatch(r'[a-f0-9]{64}', item.strip())]
        if names:
            self._docker(['rm', '-f', *names], timeout=30)

    def start(self):
        if any(thread.is_alive() for thread in self._threads):
            return
        self._threads = [
            threading.Thread(target=self._serve, name='remote-task-supervisor-%d' % (index + 1), daemon=True)
            for index in range(self.config.max_workers)
        ]
        for thread in self._threads:
            thread.start()

    def wake(self):
        self._wake.set()

    def request_stop(self, task_id):
        with self._active_lock:
            if task_id not in self._active_tasks:
                self.wake()
                return
        try:
            self._docker(['stop', '--time', '10', 'tlal-task-' + task_id], timeout=15)
        except (OSError, subprocess.SubprocessError):
            pass
        self.wake()

    def close(self):
        self._stop.set()
        self._wake.set()
        with self._active_lock:
            task_ids = list(self._active_tasks)
            processes = list(self._active_processes.values())
        if task_ids:
            try:
                names = ['tlal-task-' + task_id for task_id in task_ids]
                self._docker(['stop', '--time', '5', *names], timeout=15)
            except (OSError, subprocess.SubprocessError):
                pass
        deadline = time.monotonic() + 15
        for process in processes:
            if process.poll() is None:
                try:
                    process.wait(timeout=max(0.1, deadline - time.monotonic()))
                except subprocess.TimeoutExpired:
                    process.kill()
                    try:
                        process.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        pass
        for thread in self._threads:
            try:
                thread.join(timeout=max(0, deadline - time.monotonic()))
            except RuntimeError:
                pass

    def diff(self, task_id):
        if not self._diff_lock.acquire(blocking=False):
            raise PermissionError('Another task diff is being prepared; retry shortly')
        try:
            return self._diff(task_id)
        finally:
            self._diff_lock.release()

    def _diff(self, task_id):
        if not _TASK_ID.fullmatch(task_id):
            raise ValueError('Invalid task ID')
        task = self.store.internal_task(task_id)
        if task['status'] not in {'review', 'accepted', 'changes_requested', 'rejected', 'failed', 'interrupted', 'cancelled'}:
            raise PermissionError('Diff is available after the worker stops')
        if not task.get('workdir') or not task.get('base_commit'):
            raise ValueError('Task workspace is unavailable')
        expected = self.config.data_dir / 'runs' / task_id
        if Path(task['workdir']).absolute() != expected or expected.is_symlink():
            raise ValueError('Task workspace does not match its saved identity')
        if expected.resolve(strict=True) != expected or not (expected / '.git').is_dir():
            raise ValueError('Task Git clone is unavailable')
        diff_worker = Path(__file__).resolve().with_name('diff_worker.py')
        container_name = 'tlal-diff-' + task_id + '-' + uuid.uuid4().hex[:8]
        argv = [
            self.docker, 'run', '--rm', '--pull=never', '--name', container_name,
            '--label', 'tlal.remote-control=' + self.instance_id,
            '--network=none', '--read-only', '--user', '0:0', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=256m', '--cpus=1',
            '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m',
            '--mount', 'type=bind,src=%s,dst=/workspace,readonly' % expected,
            '--mount', 'type=bind,src=%s,dst=/opt/diff-worker.py,readonly' % diff_worker,
            '--workdir', '/workspace', '--env', 'PYTHONDONTWRITEBYTECODE=1',
            self.config.sandbox_image, 'python3', '/opt/diff-worker.py', task['base_commit'],
        ]
        process = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=self.docker_env)
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)
        chunks = []
        size = 0
        eof = False
        deadline = time.monotonic() + 35
        try:
            while time.monotonic() < deadline and not (eof and process.poll() is not None):
                ready = selector.select(min(0.25, max(0.01, deadline - time.monotonic())))
                for key, _ in ready:
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj); eof = True
                        continue
                    size += len(chunk)
                    if size > 2 * 1024 * 1024:
                        raise ValueError('Diff worker response exceeded the review limit')
                    chunks.append(chunk)
            if not (eof and process.poll() is not None):
                raise ValueError('Diff review exceeded its time limit')
            return_code = process.wait(timeout=2)
            output = b''.join(chunks)
            if return_code != 0:
                raise ValueError('Could not inspect task changes inside the review sandbox')
            frame = json.loads(output.decode('utf-8'))
            if not isinstance(frame, dict) or frame.get('ok') is not True:
                message = frame.get('error', 'Could not inspect task changes') if isinstance(frame, dict) else 'Invalid diff worker response'
                raise ValueError(str(message)[:300])
            original = frame.get('patch')
            if not isinstance(original, str) or len(original.encode('utf-8')) > 1024 * 1024:
                raise ValueError('Diff exceeds the 1 MiB review limit')
            patch = redact_secrets(original)
            digest = hashlib.sha256(original.encode('utf-8')).hexdigest()
            if task.get('reviewed_diff_hash') and task['status'] in {'accepted', 'rejected'} and task['reviewed_diff_hash'] != digest:
                raise ValueError('Task files changed after the recorded review; inspect the current workspace')
            files = frame.get('files')
            if not isinstance(files, list) or len(files) > 500 or any(not isinstance(path, str) or len(path) > 1024 for path in files):
                raise ValueError('Diff worker returned invalid file paths')
            safe_files = [redact_secrets(path)[:1024] for path in files]
            return {'diffHash': digest, 'patch': patch, 'files': safe_files, 'fileCount': len(files),
                    'truncated': False, 'redacted': patch != original or safe_files != files}
        except (json.JSONDecodeError, UnicodeError) as error:
            raise ValueError('Diff worker returned invalid data') from error
        finally:
            selector.close()
            if process.poll() is None:
                process.kill()
                try: process.wait(timeout=3)
                except subprocess.TimeoutExpired: pass
            if process.stdout:
                process.stdout.close()
            try:
                self._docker(['rm', '-f', container_name], timeout=10)
            except (OSError, subprocess.SubprocessError):
                pass

    def _serve(self):
        while not self._stop.is_set():
            try:
                task = self.store.claim_next()
            except Exception:
                task = None
            if task:
                self._execute(task)
                continue
            self._wake.wait(self.poll_interval)
            self._wake.clear()

    def _execute(self, task):
        task_id = task['id']
        if not _TASK_ID.fullmatch(task_id):
            return
        with self._active_lock:
            self._active_tasks.add(task_id)
        process = None
        broker = None
        broker_dir = None
        config_path = None
        try:
            task_root, state_root, base_commit = prepare_task_workspace(self.config, task)
            current = self.store.internal_task(task_id)
            if current['status'] == 'stopping' or self._stop.is_set():
                target = 'cancelled' if current['status'] == 'stopping' else 'interrupted'
                self.store.set_worker_state(task_id, target, base_commit=base_commit,
                                            workdir=str(task_root), state_dir=str(state_root),
                                            error='The service stopped during task preparation; inspect before retrying.' if target == 'interrupted' else None)
                return
            if task.get('workdir') and task.get('base_commit') != base_commit:
                raise ValueError('Task base commit changed unexpectedly')
            if not self.store.set_worker_state(task_id, 'running', base_commit=base_commit,
                                               workdir=str(task_root), state_dir=str(state_root)):
                latest = self.store.internal_task(task_id)
                if latest['status'] == 'stopping':
                    self.store.set_worker_state(task_id, 'cancelled', base_commit=base_commit,
                                                workdir=str(task_root), state_dir=str(state_root))
                return

            broker_dir = Path(tempfile.mkdtemp(prefix='tlalrc-', dir='/tmp'))
            os.chmod(broker_dir, 0o700)
            socket_path = broker_dir / 'model.sock'
            calls = min(1000, task['max_steps'] * 2)
            broker = ModelBroker(socket_path, self.model, max_calls=calls,
                                 steering_provider=lambda: self.store.task_steerings(task_id))
            config_path = self.config.data_dir / 'runs' / (task_id + '-run.json')
            run_payload = {
                'taskId': task_id, 'goal': task['goal'], 'answer': task.get('answer') or '',
                'sessionId': task.get('session_id') or '', 'allowEdits': bool(task['allow_edits']),
                'allowCommands': bool(task['allow_commands']), 'maxSteps': task['max_steps'],
                'timeoutSeconds': task['timeout_seconds'],
            }
            self._write_private_json(config_path, run_payload)
            worker = Path(__file__).resolve().with_name('worker.py')
            sdk = _ROOT / 'codingagentlib'
            argv = [
                self.docker, 'run', '--rm', '--pull=never', '--name', 'tlal-task-' + task_id,
                '--label', 'tlal.remote-control=' + self.instance_id, '--label', 'tlal.remote-task=' + task_id,
                '--network=none', '--read-only', '--user', '0:0',
                '--cap-drop=ALL', '--security-opt=no-new-privileges',
                '--pids-limit=%d' % self.config.pids_limit,
                '--memory=%dm' % self.config.memory_mb, '--cpus=%s' % self.config.cpus,
                '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=128m',
                '--mount', 'type=bind,src=%s,dst=/workspace' % task_root,
                '--mount', 'type=bind,src=%s,dst=/state' % state_root,
                '--mount', 'type=bind,src=%s,dst=/opt/codingagentlib,readonly' % sdk,
                '--mount', 'type=bind,src=%s,dst=/opt/remote-worker.py,readonly' % worker,
                '--mount', 'type=bind,src=%s,dst=/run/task.json,readonly' % config_path,
                '--mount', 'type=bind,src=%s,dst=/run/model.sock' % socket_path,
                '--workdir', '/workspace', '--env', 'PYTHONPATH=/opt/codingagentlib',
                '--env', 'PYTHONDONTWRITEBYTECODE=1', '--env', 'TASK_CONFIG=/run/task.json',
                '--env', 'REMOTE_MODEL_SOCKET=/run/model.sock', self.config.sandbox_image,
                'python3', '/opt/remote-worker.py',
            ]
            process = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        text=True, encoding='utf-8', errors='replace', bufsize=1,
                                        env=self.docker_env)
            with self._active_lock:
                self._active_processes[task_id] = process
            lines = queue.Queue(maxsize=256)
            reader_done = threading.Event()
            stderr_tail = []
            reader = threading.Thread(target=self._read_stdout, args=(process.stdout, lines, reader_done), daemon=True)
            stderr_reader = threading.Thread(target=self._read_stderr, args=(process.stderr, stderr_tail), daemon=True)
            reader.start(); stderr_reader.start()
            deadline = time.monotonic() + task['timeout_seconds']
            settled = None
            worker_error = ''
            timed_out = False
            stop_sent = False
            output_invalid = False
            while True:
                current = self.store.internal_task(task_id)
                if current['status'] == 'stopping' and not stop_sent:
                    self._docker(['stop', '--time', '10', 'tlal-task-' + task_id], timeout=15)
                    stop_sent = True
                if self._stop.is_set() and not stop_sent:
                    self._docker(['stop', '--time', '5', 'tlal-task-' + task_id], timeout=10)
                    stop_sent = True
                if time.monotonic() >= deadline and process.poll() is None and not timed_out:
                    timed_out = True
                    self._docker(['stop', '--time', '5', 'tlal-task-' + task_id], timeout=10)
                    stop_sent = True
                try:
                    message = lines.get(timeout=0.2)
                except queue.Empty:
                    message = None
                if message is not None:
                    if message is False:
                        output_invalid = True
                    else:
                        settled, worker_error = self._handle_worker_message(task_id, message, settled, worker_error)
                if process.poll() is not None and reader_done.is_set() and lines.empty():
                    break
                if self._stop.is_set() and process.poll() is None:
                    try: process.wait(timeout=12)
                    except subprocess.TimeoutExpired: process.kill()
            reader.join(timeout=2); stderr_reader.join(timeout=2)
            return_code = process.wait(timeout=5)
            current = self.store.internal_task(task_id)
            if current['status'] == 'stopping':
                self.store.set_worker_state(task_id, 'cancelled')
            elif self._stop.is_set() or timed_out:
                self.store.set_worker_state(task_id, 'interrupted', error='The run stopped at its configured time or service boundary; inspect before retrying.')
            elif output_invalid:
                self.store.set_worker_state(task_id, 'failed', error='The worker returned malformed or oversized progress data.')
            elif settled and settled.get('status') == 'waiting':
                self.store.set_worker_state(task_id, 'waiting', session_id=settled.get('sessionId'),
                                            question=settled.get('question') or 'The agent is waiting for your input.')
            elif settled and settled.get('status') == 'complete':
                self.store.set_worker_state(task_id, 'review', session_id=settled.get('sessionId'),
                                            outcome=settled.get('outcome') or 'complete', summary=settled.get('summary') or 'The agent completed the run.')
            elif settled and settled.get('status') == 'paused':
                self.store.set_worker_state(task_id, 'interrupted', session_id=settled.get('sessionId'),
                                            error='The agent paused: ' + (settled.get('reason') or 'inspect the saved session before retrying.')[:300])
            elif worker_error:
                self.store.set_worker_state(task_id, 'failed', session_id=(settled or {}).get('sessionId'),
                                            error=worker_error[:500])
            elif return_code != 0:
                self.store.set_worker_state(task_id, 'failed', error='The task container exited without a completed worker result.')
            else:
                self.store.set_worker_state(task_id, 'failed', error='The worker exited without a task result.')
        except Exception as error:
            safe_error = redact_secrets(str(error))[:500] or 'Task runner failed.'
            try:
                current = self.store.internal_task(task_id)
                target = 'cancelled' if current['status'] == 'stopping' else 'failed'
                self.store.set_worker_state(task_id, target, error=safe_error)
            except Exception:
                pass
        finally:
            if process and process.poll() is None:
                try:
                    self._docker(['stop', '--time', '5', 'tlal-task-' + task_id], timeout=10)
                    process.wait(timeout=8)
                except Exception:
                    process.kill()
                    try: process.wait(timeout=2)
                    except subprocess.TimeoutExpired: pass
            if broker:
                broker.close()
            if broker_dir:
                shutil.rmtree(broker_dir, ignore_errors=True)
            if config_path:
                try: config_path.unlink()
                except FileNotFoundError: pass
            with self._active_lock:
                self._active_tasks.discard(task_id)
                self._active_processes.pop(task_id, None)

    @staticmethod
    def _write_private_json(path, payload):
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if path.is_symlink() or path.exists() and not path.is_file():
            raise ValueError('Task run configuration path is unsafe')
        fd, temp_name = tempfile.mkstemp(prefix='.task-', suffix='.tmp', dir=path.parent)
        temp = Path(temp_name)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                json.dump(payload, stream, ensure_ascii=False)
                stream.flush(); os.fsync(stream.fileno())
            os.replace(temp, path)
        finally:
            try: temp.unlink()
            except FileNotFoundError: pass

    @staticmethod
    def _read_stdout(stream, output, done):
        try:
            while True:
                line = stream.readline(_MAX_WORKER_LINE + 1)
                if not line:
                    break
                if len(line) > _MAX_WORKER_LINE or not line.endswith('\n'):
                    # Drain the oversized frame without retaining it.
                    while line and not line.endswith('\n'):
                        line = stream.readline(_MAX_WORKER_LINE + 1)
                    output.put(False)
                    continue
                try:
                    message = json.loads(line)
                    if not isinstance(message, dict) or not isinstance(message.get('type'), str):
                        raise ValueError('invalid worker frame')
                    output.put(message, timeout=1)
                except (ValueError, json.JSONDecodeError, queue.Full):
                    output.put(False)
        except (OSError, UnicodeError, queue.Full):
            try: output.put_nowait(False)
            except queue.Full: pass
        finally:
            done.set()

    @staticmethod
    def _read_stderr(stream, tail):
        try:
            while True:
                chunk = stream.read(4096)
                if not chunk:
                    break
                tail.append(chunk)
                if len(tail) > 16:
                    del tail[:-16]
        except OSError:
            pass

    def _handle_worker_message(self, task_id, message, settled, worker_error):
        kind = message.get('type')
        if kind == 'started':
            sid = message.get('sessionId')
            if isinstance(sid, str): self.store.set_session_id(task_id, sid)
        elif kind == 'progress':
            event = message.get('event')
            if isinstance(event, dict):
                payload = {'phase': str(event.get('kind', 'progress'))[:40]}
                for key in ('sessionId', 'step', 'reason', 'mode'):
                    value = event.get(key)
                    if isinstance(value, (str, int)) and not isinstance(value, bool):
                        payload[key] = redact_secrets(str(value))[:160] if isinstance(value, str) else value
                try: self.store.append_event(task_id, 'agent_progress', payload)
                except (KeyError, ValueError): pass
        elif kind == 'settled':
            result = message.get('result')
            if isinstance(result, dict):
                settled = {key: result.get(key) for key in ('status', 'sessionId', 'outcome', 'summary', 'question', 'reason')}
                for key in ('summary', 'question', 'reason'):
                    if isinstance(settled.get(key), str): settled[key] = redact_secrets(settled[key])[:8000]
                if isinstance(settled.get('sessionId'), str): self.store.set_session_id(task_id, settled['sessionId'])
        elif kind == 'failed':
            worker_error = redact_secrets(str(message.get('error', 'Task worker failed.')))[:500]
        else:
            worker_error = 'The worker returned an unsupported protocol message.'
        return settled, worker_error

