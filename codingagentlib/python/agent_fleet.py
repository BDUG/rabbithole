"""Bounded SDK agent fleets, portable hash-chained trails and Docker command isolation."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import signal as signal_module
import subprocess
import threading
import time
import uuid
from typing import Any, Callable, Mapping

FLEET_FORMAT = 'codingagentlib/agent-fleet-v1'
TRAIL_FORMAT = 'codingagentlib/agent-trail-v1'
RESULT_FORMAT = 'codingagentlib/agent-fleet-result-v1'
DEFINITION_FORMAT = 'codingagentlib/agent-fleet-definition-v1'
_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$')
_HOST_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
_TYPE = re.compile(r'^[a-z][a-z0-9._-]{0,63}$')
_KEY = re.compile(r'^[A-Za-z0-9._-]{1,128}$')
_MAX_SAFE_INTEGER = 9007199254740991


def _portable(value: Any, depth: int = 0, seen: set[int] | None = None) -> None:
    if depth > 12:
        raise ValueError('Agent Trail data exceeds the nesting limit.')
    if value is None or isinstance(value, bool):
        return
    if isinstance(value, str):
        if len(value) > 65536 or any(0xD800 <= ord(char) <= 0xDFFF for char in value):
            raise ValueError('Agent Trail strings must be bounded valid Unicode.')
        return
    if isinstance(value, int):
        if abs(value) > _MAX_SAFE_INTEGER:
            raise ValueError('Agent Trail integers must be JavaScript-safe integers.')
        return
    if isinstance(value, float):
        raise ValueError('Agent Trail numbers must be safe integers for cross-SDK verification.')
    if seen is None:
        seen = set()
    if isinstance(value, list):
        if id(value) in seen or len(value) > 1024:
            raise ValueError('Agent Trail arrays must be acyclic and contain at most 1024 items.')
        seen.add(id(value))
        for item in value:
            _portable(item, depth + 1, seen)
        seen.remove(id(value))
        return
    if isinstance(value, dict):
        if id(value) in seen or len(value) > 1024 or any(not isinstance(key, str) or not _KEY.fullmatch(key) for key in value):
            raise ValueError('Agent Trail object keys must be bounded ASCII identifiers and data must be acyclic.')
        seen.add(id(value))
        for item in value.values():
            _portable(item, depth + 1, seen)
        seen.remove(id(value))
        return
    raise ValueError('Agent Trail data must contain only JSON values.')


def _canonical(value: Any) -> bytes:
    _portable(value)
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _hash(value: Any) -> str:
    encoded = _canonical(value)
    if len(encoded) > 65536:
        raise ValueError('Agent Trail events are limited to 64 KiB.')
    return hashlib.sha256(encoded).hexdigest()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


class AgentTrail:
    """Append-only, verifiable metadata trail; storage and access control are host-owned."""

    def __init__(self, trail_id: str | None = None, clock: Callable[[], str] | None = None):
        self.id = trail_id or ('trail-' + os.urandom(16).hex())
        if not isinstance(self.id, str) or not _ID.fullmatch(self.id):
            raise ValueError('Invalid trail id.')
        self._clock = clock or _now
        self._events: list[dict[str, Any]] = []
        self._lock = threading.Lock()

    def append(self, event_type: str, data: Mapping[str, Any] | None = None) -> dict[str, Any]:
        if not isinstance(event_type, str) or not _TYPE.fullmatch(event_type) or not isinstance(data or {}, Mapping):
            raise ValueError('Invalid trail event.')
        payload = dict(data or {})
        _portable(payload)
        with self._lock:
            previous = self._events[-1]['hash'] if self._events else '0' * 64
            event = {'sequence': len(self._events), 'timestamp': self._clock(), 'type': event_type,
                     'data': payload, 'previousHash': previous}
            event['hash'] = _hash(event)
            self._events.append(event)
            return json.loads(json.dumps(event, ensure_ascii=False))

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {'format': TRAIL_FORMAT, 'id': self.id,
                    'events': json.loads(json.dumps(self._events, ensure_ascii=False))}

    def query(self, *, event_type: str | None = None, after: int = -1, limit: int = 100) -> list[dict[str, Any]]:
        if not isinstance(after, int) or after < -1 or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError('Invalid trail query bounds.')
        with self._lock:
            events = [event for event in self._events if event['sequence'] > after and (event_type is None or event['type'] == event_type)]
            return json.loads(json.dumps(events[:limit], ensure_ascii=False))


def verify_agent_trail(document: Any) -> bool:
    if not isinstance(document, dict) or document.get('format') != TRAIL_FORMAT or not isinstance(document.get('id'), str) or not _ID.fullmatch(document['id']):
        return False
    events = document.get('events')
    if not isinstance(events, list) or len(events) > 100000:
        return False
    previous = '0' * 64
    try:
        for sequence, event in enumerate(events):
            if not isinstance(event, dict) or event.get('sequence') != sequence or event.get('previousHash') != previous or not isinstance(event.get('timestamp'), str) or not isinstance(event.get('type'), str):
                return False
            body = {key: value for key, value in event.items() if key != 'hash'}
            if _hash(body) != event.get('hash'):
                return False
            previous = event['hash']
    except (TypeError, ValueError, UnicodeError):
        return False
    return True


def normalize_fleet(definition: Mapping[str, Any]) -> dict[str, Any]:
    if not isinstance(definition, Mapping) or not isinstance(definition.get('id'), str) or not _ID.fullmatch(definition['id']):
        raise ValueError('Fleet requires a valid id.')
    raw_pods = definition.get('pods')
    if not isinstance(raw_pods, list) or not 1 <= len(raw_pods) <= 32:
        raise ValueError('Fleet requires 1..32 pods.')
    pod_ids: set[str] = set()
    pods = []
    for pod in raw_pods:
        if not isinstance(pod, Mapping) or not isinstance(pod.get('id'), str) or not _ID.fullmatch(pod['id']) or pod['id'] in pod_ids:
            raise ValueError('Each pod needs a unique valid id.')
        pod_ids.add(pod['id'])
        agents = pod.get('agents')
        if not isinstance(agents, list) or not 1 <= len(agents) <= 16:
            raise ValueError('Each pod needs 1..16 agents.')
        agent_ids: set[str] = set()
        normalized_agents = []
        for agent in agents:
            if not isinstance(agent, Mapping) or not isinstance(agent.get('id'), str) or not _ID.fullmatch(agent['id']) or agent['id'] in agent_ids or not callable(agent.get('run')):
                raise ValueError('Each agent needs a unique id and run callback.')
            agent_ids.add(agent['id'])
            normalized_agents.append({'id': agent['id'], 'run': agent['run']})
        pods.append({'id': pod['id'], 'agents': normalized_agents})
    max_concurrency = definition.get('maxConcurrency', 4)
    if not isinstance(max_concurrency, int) or isinstance(max_concurrency, bool) or not 1 <= max_concurrency <= 32:
        raise ValueError('maxConcurrency must be 1..32.')
    return {'id': definition['id'], 'pods': pods, 'maxConcurrency': max_concurrency}


def normalize_fleet_definition(document: Mapping[str, Any]) -> dict[str, Any]:
    if not isinstance(document, Mapping) or document.get('format') != DEFINITION_FORMAT or not isinstance(document.get('id'), str) or not _HOST_ID.fullmatch(document['id']):
        raise ValueError('Fleet definition requires its format and a valid id.')
    name = document.get('name')
    if not isinstance(name, str) or not name.strip() or len(name.encode('utf-8')) > 120:
        raise ValueError('Fleet definition requires a name of at most 120 UTF-8 bytes.')
    raw_pods = document.get('pods')
    if not isinstance(raw_pods, list) or not 1 <= len(raw_pods) <= 8:
        raise ValueError('Portable host fleet definitions require 1..8 pods.')
    pod_ids: set[str] = set()
    agent_ids: set[str] = set()
    pods = []
    for pod in raw_pods:
        if not isinstance(pod, Mapping) or not isinstance(pod.get('id'), str) or not _HOST_ID.fullmatch(pod['id']) or pod['id'] in pod_ids:
            raise ValueError('Each fleet pod needs a unique valid id.')
        pod_ids.add(pod['id'])
        agents = pod.get('agents')
        if not isinstance(agents, list) or not 1 <= len(agents) <= 16:
            raise ValueError('Each fleet pod needs 1..16 agents.')
        normalized_agents = []
        for agent in agents:
            if not isinstance(agent, Mapping) or not isinstance(agent.get('id'), str) or not _HOST_ID.fullmatch(agent['id']) or agent['id'] in agent_ids:
                raise ValueError('Fleet agent ids must be valid and unique across pods.')
            agent_ids.add(agent['id'])
            title = agent.get('title', agent['id'])
            model = agent.get('model', '')
            instructions = agent.get('instructions', '')
            if not isinstance(title, str) or len(title.encode('utf-8')) > 80 or not isinstance(model, str) or len(model.encode('utf-8')) > 120 or not isinstance(instructions, str) or len(instructions.encode('utf-8')) > 1000:
                raise ValueError(f'Fleet agent {agent["id"]} has invalid text metadata.')
            for key in ('enabled', 'allowEdits', 'allowCommands'):
                if key in agent and not isinstance(agent[key], bool):
                    raise ValueError(f'Fleet agent {agent["id"]} has an invalid {key} value.')
            normalized_agents.append({'id': agent['id'], 'title': title.strip(), 'enabled': agent.get('enabled') is not False,
                                      'model': model.strip(), 'instructions': instructions.strip(),
                                      'allowEdits': agent.get('allowEdits') is True, 'allowCommands': agent.get('allowCommands') is True})
        title = pod.get('title', pod['id'])
        if not isinstance(title, str) or len(title.encode('utf-8')) > 80 or 'enabled' in pod and not isinstance(pod['enabled'], bool):
            raise ValueError(f'Fleet pod {pod["id"]} has invalid metadata.')
        pods.append({'id': pod['id'], 'title': title.strip(), 'enabled': pod.get('enabled') is not False, 'agents': normalized_agents})
    if len(agent_ids) > 16:
        raise ValueError('Portable host fleet definitions support at most 16 total agents.')
    limits = {}
    for field, maximum, default in (('maxConcurrency', 8, 3), ('maxModelCalls', 10000, 500), ('maxChildSteps', 1000, 60)):
        value = document.get(field, default)
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= maximum:
            raise ValueError(f'{field} must be 1..{maximum}.')
        limits[field] = value
    description = document.get('description', '')
    if not isinstance(description, str) or len(description.encode('utf-8')) > 1000:
        raise ValueError('Fleet description must be at most 1000 characters.')
    return {'format': DEFINITION_FORMAT, 'id': document['id'], 'name': name.strip(),
            **({'description': description.strip()} if description.strip() else {}), **limits, 'pods': pods}


def instantiate_fleet(document: Mapping[str, Any], handlers: Mapping[str, Callable[..., Any]]) -> dict[str, Any]:
    manifest = normalize_fleet_definition(document)
    pods = []
    for pod in manifest['pods']:
        if not pod['enabled']:
            continue
        agents = []
        for agent in pod['agents']:
            if not agent['enabled']:
                continue
            callback = handlers.get(agent['id'])
            if not callable(callback):
                raise ValueError(f'No host callback is registered for fleet agent {agent["id"]}.')
            agents.append({'id': agent['id'], 'run': callback})
        if agents:
            pods.append({'id': pod['id'], 'agents': agents})
    if not pods:
        raise ValueError('Fleet definition has no enabled agents.')
    return {'id': manifest['id'], 'maxConcurrency': manifest['maxConcurrency'], 'pods': pods}


def run_fleet(definition: Mapping[str, Any], *, cancel_event: threading.Event | None = None,
              trail: AgentTrail | None = None) -> dict[str, Any]:
    fleet = normalize_fleet(definition)
    trail = trail or AgentTrail()
    cancellation = cancel_event or threading.Event()
    queue = [(pod['id'], agent) for pod in fleet['pods'] for agent in pod['agents']]
    results: list[dict[str, Any] | None] = [None] * len(queue)
    trail.append('fleet.started', {'fleetId': fleet['id'], 'pods': len(fleet['pods']), 'agents': len(queue)})

    def execute(index: int, pod_id: str, agent: Mapping[str, Any]) -> tuple[int, dict[str, Any]]:
        if cancellation.is_set():
            return index, {'podId': pod_id, 'agentId': agent['id'], 'status': 'cancelled'}
        trail.append('agent.started', {'podId': pod_id, 'agentId': agent['id']})
        try:
            value = agent['run']({'cancelEvent': cancellation, 'fleetId': fleet['id'], 'podId': pod_id,
                                  'agentId': agent['id'], 'trail': trail})
            trail.append('agent.completed', {'podId': pod_id, 'agentId': agent['id']})
            return index, {'podId': pod_id, 'agentId': agent['id'], 'status': 'completed', 'value': value}
        except Exception as error:
            message = str(error)[:1000]
            trail.append('agent.failed', {'podId': pod_id, 'agentId': agent['id'], 'error': message})
            return index, {'podId': pod_id, 'agentId': agent['id'], 'status': 'failed', 'error': message}

    with ThreadPoolExecutor(max_workers=min(fleet['maxConcurrency'], len(queue))) as pool:
        futures = [pool.submit(execute, index, pod_id, agent) for index, (pod_id, agent) in enumerate(queue)]
        for future in as_completed(futures):
            index, result = future.result()
            results[index] = result
    completed = [result for result in results if result is not None]
    status = 'failed' if any(result['status'] == 'failed' for result in completed) else 'cancelled' if any(result['status'] == 'cancelled' for result in completed) else 'completed'
    trail.append('fleet.finished', {'fleetId': fleet['id'], 'status': status})
    return {'format': RESULT_FORMAT, 'fleetId': fleet['id'], 'status': status,
            'results': completed, 'trail': trail.snapshot()}


def docker_command(*, workspace: str | os.PathLike[str], image: str, command: str, args: list[str] | None = None,
                   timeout_ms: int = 120000, max_output_bytes: int = 1024 * 1024,
                   network: str = 'none', cancel_event: threading.Event | None = None) -> dict[str, Any]:
    root = Path(workspace)
    if not root.is_absolute():
        raise ValueError('Docker isolation requires an absolute workspace path.')
    if not isinstance(image, str) or image.startswith('-') or len(image) > 512 or not re.search(r'@sha256:[a-f0-9]{64}$', image):
        raise ValueError('Docker isolation requires a digest-pinned image.')
    if not isinstance(command, str) or not command or command.startswith('-') or len(command) > 4096 or '\0' in command:
        raise ValueError('Invalid container command.')
    args = [] if args is None else args
    if not isinstance(args, list) or len(args) > 128 or any(not isinstance(arg, str) or len(arg) > 4096 or '\0' in arg for arg in args):
        raise ValueError('Invalid container arguments.')
    if network != 'none':
        raise ValueError('Isolationist agents require Docker network=none.')
    if not isinstance(timeout_ms, int) or not 1000 <= timeout_ms <= 3600000 or not isinstance(max_output_bytes, int) or not 1024 <= max_output_bytes <= 16 * 1024 * 1024:
        raise ValueError('Docker resource limits are outside supported bounds.')
    root = root.resolve(strict=True)
    if ',' in str(root):
        raise ValueError('Docker isolation does not support workspace paths containing commas.')
    if not root.is_dir():
        raise ValueError('Docker workspace must be a directory.')
    uid = os.getuid() if hasattr(os, 'getuid') else 1000
    gid = os.getgid() if hasattr(os, 'getgid') else 1000
    if uid == 0:
        raise ValueError('Docker isolation refuses to run as the host root user.')
    container_name = 'rabbithole-agent-' + uuid.uuid4().hex
    docker_args = ['run', '--rm', '--name', container_name, '--pull=never', '--init', '--stop-timeout=2', '--network=none', '--read-only',
                   '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', '--cap-drop=ALL', '--security-opt=no-new-privileges',
                   '--pids-limit=256', '--memory=2g', '--cpus=2', '--user', f'{uid}:{gid}', '--mount',
                   f'type=bind,source={root},target=/workspace', '-w', '/workspace', image, command, *args]
    if cancel_event and cancel_event.is_set():
        raise InterruptedError('Docker command was cancelled before launch.')
    proc = subprocess.Popen(['docker', *docker_args], cwd=str(root), stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False)
    outputs = {'stdout': bytearray(), 'stderr': bytearray()}

    def drain(name: str, stream: Any) -> None:
        while chunk := stream.read(65536):
            output = outputs[name]
            output.extend(chunk)
            if len(output) > max_output_bytes:
                del output[:-max_output_bytes]

    readers = [threading.Thread(target=drain, args=('stdout', proc.stdout), daemon=True),
               threading.Thread(target=drain, args=('stderr', proc.stderr), daemon=True)]
    for reader in readers:
        reader.start()
    deadline = time.monotonic() + timeout_ms / 1000
    timed_out = cancelled = False
    try:
        while proc.poll() is None:
            if cancel_event and cancel_event.is_set():
                cancelled = True
                break
            if time.monotonic() >= deadline:
                timed_out = True
                break
            time.sleep(0.05)
        if timed_out or cancelled:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        code = proc.wait()
    except BaseException:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        raise
    finally:
        for reader in readers:
            reader.join(timeout=3)
        proc.stdout.close()
        proc.stderr.close()
        for action in (['stop', '--time', '2', container_name], ['rm', '--force', container_name]):
            try:
                subprocess.run(['docker', *action], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=5, check=False)
            except (OSError, subprocess.TimeoutExpired):
                pass
    signal_name = signal_module.Signals(-code).name if code < 0 else None
    return {'code': code if code >= 0 else None, 'signal': signal_name,
            'stdout': bytes(outputs['stdout']).decode('utf-8', errors='replace'),
            'stderr': bytes(outputs['stderr']).decode('utf-8', errors='replace'),
            'timedOut': timed_out, 'cancelled': cancelled}


__all__ = ['FLEET_FORMAT', 'TRAIL_FORMAT', 'RESULT_FORMAT', 'DEFINITION_FORMAT', 'AgentTrail', 'normalize_fleet',
           'normalize_fleet_definition', 'instantiate_fleet', 'run_fleet', 'verify_agent_trail', 'docker_command']
