"""Portable host-owned workspace backend lifecycle contract."""
from __future__ import annotations

import asyncio
import inspect
import re
from typing import Any, Callable

FORMAT = 'codingagentlib/workspace-backend-v1'
MAX_BYTES = 256 * 1024
MAX_OUTPUT = 64 * 1024
_CANCEL_GRACE_SECONDS = 5
_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$')


def _bytes(value: str) -> int:
    return len(value.encode('utf-8'))


def normalize_request(value: Any) -> dict[str, Any]:
    allowed = {'requestId', 'argv', 'cwd', 'stdin', 'env', 'timeoutMs', 'maxOutputBytes'}
    if not isinstance(value, dict) or set(value) - allowed or not _ID.fullmatch(value.get('requestId', '')):
        raise ValueError('Malformed workspace command request or request ID.')
    argv = value.get('argv')
    if not isinstance(argv, list) or not 1 <= len(argv) <= 128 or any(not isinstance(x, str) or not x or '\0' in x or _bytes(x) > 8192 for x in argv):
        raise ValueError('Workspace command requires 1–128 bounded argument strings.')
    cwd = value.get('cwd', '.')
    if not isinstance(cwd, str) or not cwd or _bytes(cwd) > 4096 or cwd.startswith('/') or cwd.startswith('\\') or re.match(r'^[A-Za-z]:', cwd) or '..' in re.split(r'[\\/]', cwd):
        raise ValueError('Workspace cwd must be a non-traversing relative path.')
    stdin = value.get('stdin', '')
    env = value.get('env', {})
    if not isinstance(stdin, str) or _bytes(stdin) > MAX_BYTES or not isinstance(env, dict) or len(env) > 64:
        raise ValueError('Workspace stdin or environment exceeds its bounds.')
    for key, val in env.items():
        if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}', key) or not isinstance(val, str) or '\0' in val or _bytes(val) > 8192:
            raise ValueError('Workspace environment entry is invalid.')
    timeout, output = value.get('timeoutMs', 60000), value.get('maxOutputBytes', MAX_OUTPUT)
    if not isinstance(timeout, int) or isinstance(timeout, bool) or not 1 <= timeout <= 3_600_000 or not isinstance(output, int) or isinstance(output, bool) or not 1 <= output <= MAX_OUTPUT:
        raise ValueError('Workspace command limits are outside supported bounds.')
    return {'requestId': value['requestId'], 'argv': list(argv), 'cwd': cwd, 'stdin': stdin, 'env': dict(env), 'timeoutMs': timeout, 'maxOutputBytes': output}


def validate_receipt(value: Any, request: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) - {'requestId', 'exitCode', 'stdout', 'stderr', 'durationMs', 'status'}:
        raise ValueError('Workspace backend returned a malformed command receipt.')
    code = value.get('exitCode')
    status = value.get('status')
    stdout, stderr, duration = value.get('stdout', ''), value.get('stderr', ''), value.get('durationMs')
    if value.get('requestId') != request['requestId'] or status not in {'completed', 'cancelled', 'timed_out'} or not isinstance(code, int) or isinstance(code, bool) or not -1 <= code <= 255:
        raise ValueError('Workspace backend receipt identity or status is invalid.')
    if not isinstance(stdout, str) or not isinstance(stderr, str) or _bytes(stdout) + _bytes(stderr) > request['maxOutputBytes'] or not isinstance(duration, (int, float)) or isinstance(duration, bool) or not 0 <= duration <= 3_600_000:
        raise ValueError('Workspace backend receipt exceeds its limits.')
    return {'format': FORMAT, 'requestId': request['requestId'], 'status': status, 'exitCode': code, 'stdout': stdout, 'stderr': stderr, 'durationMs': duration}


async def _call(callback: Callable, request: dict, **kwargs):
    result = callback(request, **kwargs)
    return await result if inspect.isawaitable(result) else result


async def _cancel_bounded(callback, request, *, handle):
    task = asyncio.create_task(_call(callback, request, handle=handle))
    done, _ = await asyncio.wait({task}, timeout=_CANCEL_GRACE_SECONDS)
    if task in done:
        try:
            task.result()
        except Exception:
            pass
        return
    task.cancel()
    task.add_done_callback(lambda completed: completed.exception() if not completed.cancelled() else None)


class WorkspaceBackend:
    """Wrap host callbacks; this class does not create sandboxes or grant access."""
    def __init__(self, backend_id: str, prepare: Callable, execute: Callable, cancel: Callable, dispose: Callable, on_event: Callable | None = None):
        if not isinstance(backend_id, str) or not _ID.fullmatch(backend_id) or any(not callable(x) for x in (prepare, execute, cancel, dispose)) or on_event is not None and not callable(on_event):
            raise ValueError('Workspace backend requires a valid ID and lifecycle callbacks.')
        self.backend_id, self._prepare, self._execute, self._cancel, self._dispose = backend_id, prepare, execute, cancel, dispose
        self._event = on_event or (lambda _event: None)
        self._state, self._handle = 'new', None

    async def prepare(self, workspace_id: str, revision: str | None = None):
        if self._state != 'new' or not isinstance(workspace_id, str) or not workspace_id or '\0' in workspace_id or _bytes(workspace_id) > 120 or revision is not None and (not isinstance(revision, str) or '\0' in revision or _bytes(revision) > 256):
            raise ValueError('Workspace backend requires a bounded workspace ID and optional bounded revision, and can only be prepared once.')
        self._state = 'preparing'
        try:
            self._handle = await _call(self._prepare, {'format': FORMAT, 'backendId': self.backend_id, 'workspaceId': workspace_id, 'revision': revision})
            if self._handle is None:
                raise ValueError('Workspace backend returned no handle.')
            self._state = 'ready'
            await _call(self._event, {'format': FORMAT, 'backendId': self.backend_id, 'kind': 'prepared'})
            return {'format': FORMAT, 'backendId': self.backend_id, 'status': 'ready'}
        except Exception:
            self._state = 'failed'
            raise

    async def run(self, raw_request: dict, *, signal: asyncio.Event | None = None):
        if self._state != 'ready':
            raise ValueError('Workspace backend is not ready.')
        request = normalize_request(raw_request)
        if signal and signal.is_set():
            raise asyncio.CancelledError()
        execution = asyncio.create_task(_call(self._execute, {'format': FORMAT, 'backendId': self.backend_id, 'request': request}, handle=self._handle, signal=signal))
        reason = None
        try:
            if signal is None:
                done, _ = await asyncio.wait({execution}, timeout=request['timeoutMs'] / 1000)
            else:
                stopped = asyncio.create_task(signal.wait())
                done, _ = await asyncio.wait({execution, stopped}, timeout=request['timeoutMs'] / 1000, return_when=asyncio.FIRST_COMPLETED)
                if stopped in done and signal.is_set() and execution not in done:
                    reason = 'cancelled'
                stopped.cancel()
                stopped.add_done_callback(lambda completed: completed.exception() if not completed.cancelled() else None)
            if execution in done:
                return validate_receipt(execution.result(), request)
            if reason is None:
                reason = 'timeout'
        except asyncio.CancelledError:
            reason = 'cancelled'
        if not execution.done():
            execution.cancel()
            execution.add_done_callback(lambda completed: completed.exception() if not completed.cancelled() else None)
        await _cancel_bounded(self._cancel, {'format': FORMAT, 'backendId': self.backend_id, 'requestId': request['requestId'], 'reason': reason}, handle=self._handle)
        return {'format': FORMAT, 'requestId': request['requestId'], 'status': 'timed_out' if reason == 'timeout' else 'cancelled', 'exitCode': -1, 'stdout': '', 'stderr': '', 'durationMs': request['timeoutMs'] if reason == 'timeout' else 0}

    async def dispose(self):
        if self._state == 'disposed':
            return
        prior, self._state = self._state, 'disposed'
        if self._handle is not None:
            await _call(self._dispose, {'format': FORMAT, 'backendId': self.backend_id, 'priorState': prior}, handle=self._handle)
            self._handle = None
