"""Optional, explicitly started Lighter processes and persistent model routes."""
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from collections import deque

from server import model_routing, relay_config


class HostingUnavailable(RuntimeError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'Expected integer {low}..{high}')
    return value


def model_entry(raw):
    allowed = {'id', 'name', 'repository', 'revision', 'inputModalities', 'chatTemplate',
               'maxInputTokens', 'maxTokens', 'port', 'requestTimeoutSeconds'}
    if not isinstance(raw, dict) or set(raw)-allowed:
        raise ValueError('Invalid hosted model fields')
    identity, repository = raw.get('id'), raw.get('repository')
    if not isinstance(identity, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}', identity):
        raise ValueError('Invalid hosted model ID')
    if not isinstance(repository, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*', repository):
        raise ValueError('Choose a Hugging Face owner/model repository')
    revision = raw.get('revision')
    if not isinstance(revision, str) or not re.fullmatch(r'[a-fA-F0-9]{40}', revision):
        raise ValueError('Pin the model to a Hugging Face commit SHA')
    name = raw.get('name', identity)
    if not isinstance(name, str) or not 1 <= len(name) <= 200:
        raise ValueError('Invalid model name')
    modalities = raw.get('inputModalities', ['text'])
    # Current lighter-serve accepts text messages. Do not advertise a native
    # image/audio backend simply because a repository name contains VL/Omni.
    if modalities != ['text']:
        raise ValueError('This Lighter host currently supports text input only')
    template = raw.get('chatTemplate', 'chatml')
    if template not in {'chatml', 'llama3', 'lfm3'}:
        raise ValueError('Choose a supported explicit chat template')
    return dict(id=identity, name=name, repository=repository, revision=revision.lower(),
        inputModalities=['text'], chatTemplate=template,
        maxInputTokens=_integer(raw.get('maxInputTokens', 1024), 1, 262144),
        maxTokens=_integer(raw.get('maxTokens', 128), 1, 4096), port=_integer(raw.get('port', 0), 0, 65535),
        requestTimeoutSeconds=_integer(raw.get('requestTimeoutSeconds', 300), 1, 1800))


class Hosting:
    def __init__(self, path, providers, *, executable=None, ready_timeout=300, max_active=1):
        self.path, self.providers = Path(path).expanduser().resolve(), providers
        if executable and not Path(executable).expanduser().is_absolute():
            raise ValueError('Configure an absolute trusted Lighter executable path')
        self.executable = str(Path(executable).expanduser().resolve()) if executable else None
        self.ready_timeout = _integer(ready_timeout, 1, 1800)
        self.max_active = _integer(max_active, 1, 4)
        self.lock, self.processes, self.closed = threading.RLock(), {}, False
        self.data = {'format': 'suite-model-hosting', 'version': 1, 'models': [], 'routes': None}
        if self.path.exists():
            if self.path.stat().st_size > 1048576:
                raise ValueError('Model hosting configuration exceeds 1 MiB')
            self.data = self._normalize(json.loads(self.path.read_text()))

    def _profiles(self):
        return self.providers.snapshot()['profiles']

    def _normalize(self, data):
        if not isinstance(data, dict) or set(data)-{'format', 'version', 'models', 'routes'} or data.get('format') != 'suite-model-hosting' or data.get('version') != 1:
            raise ValueError('Expected suite-model-hosting configuration version 1')
        models = data.get('models', [])
        if not isinstance(models, list) or len(models) > 30:
            raise ValueError('Configure at most 30 local models')
        models = [model_entry(entry) for entry in models]
        routes = model_routing.normalize_routes(data.get('routes'), self._profiles(), models,
                                                legacy_default=self.providers.active()['id'])
        return {'format': 'suite-model-hosting', 'version': 1, 'models': models, 'routes': routes}

    def has_routes(self):
        with self.lock:
            return self.data["routes"] is not None

    def snapshot(self):
        with self.lock:
            result = copy.deepcopy(self.data)
            try:
                result['routes'] = model_routing.normalize_routes(result['routes'], self._profiles(), result['models'],
                                                                  legacy_default=self.providers.active()['id'])
                result['routingError'] = None
            except ValueError as error:
                result['routingError'] = str(error)
            states = []
            for identity, record in self.processes.items():
                process = record['process']
                status = record['status']
                if process.poll() is not None and status in {'starting', 'ready'}:
                    status = 'failed'
                states.append({'id': identity, 'status': status, 'pid': process.pid,
                    'exitCode': process.poll(), 'error': record.get('error'), 'logs': list(record['logs'])})
            return {**result, 'enabled': self.executable is not None, 'states': states,
                    'inputTypes': list(model_routing.INPUT_TYPES), 'remoteProfiles': self._profiles()}

    def save(self, data):
        normalized = self._normalize(data)
        with self.lock:
            if self.closed:
                raise HostingUnavailable('Model hosting is shutting down')
            if normalized['models'] != self.data['models'] and any(r['process'].poll() is None for r in self.processes.values()):
                raise ValueError('Stop hosted models before changing the catalogue')
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            fd, temporary = tempfile.mkstemp(dir=self.path.parent, prefix='.model-hosting-')
            try:
                with os.fdopen(fd, 'w') as output:
                    json.dump(normalized, output, indent=2)
                    output.flush()
                    os.fsync(output.fileno())
                os.chmod(temporary, 0o600)
                os.replace(temporary, self.path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            self.data = normalized
        return self.snapshot()

    def inspect(self, repository):
        if not isinstance(repository,str) or len(repository)>200 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*',repository):
            raise ValueError('Choose a Hugging Face owner/model repository')
        opener=urllib.request.build_opener(_NoRedirect())
        headers={'Accept':'application/json'}
        if os.environ.get('HF_TOKEN'):
            headers['Authorization']='Bearer '+os.environ['HF_TOKEN']
        def fetch(url,limit):
            request=urllib.request.Request(url,headers=headers)
            try:
                with opener.open(request,timeout=8) as response:
                    raw=response.read(limit+1)
                if len(raw)>limit:raise ValueError('Model metadata exceeds its size limit')
                result=json.loads(raw)
                if not isinstance(result,dict):raise ValueError('Invalid model metadata')
                return result
            except OSError:
                raise ValueError('Cannot inspect Hugging Face metadata; check repository access and network') from None
        metadata=fetch('https://huggingface.co/api/models/'+repository,1048576)
        revision=metadata.get('sha')
        if not isinstance(revision,str) or not re.fullmatch('[a-fA-F0-9]{40}',revision):
            raise ValueError('Hugging Face did not return a pinned model revision')
        config=fetch(f'https://huggingface.co/{repository}/raw/{revision}/config.json',65536)
        architecture=config.get('model_type')
        if architecture not in {'llama','mistral','qwen2','qwen3','clm','contrastive_lm','lfm3'}:
            raise ValueError('This catalogue currently admits native text decoder models only')
        model=model_entry({'id':'hf-'+hashlib.sha256(repository.encode()).hexdigest()[:16],
            'name':repository,'repository':repository,'revision':revision,
            'chatTemplate':'lfm3' if architecture=='lfm3' else 'llama3' if architecture=='llama' else 'chatml'})
        return {'model':model,'architecture':architecture,'requiresLfm3Extension':architecture=='lfm3',
                'note':'Metadata inspected only; no weights downloaded and no process started'}

    def start(self, identity):
        with self.lock:
            if self.closed or not self.executable:
                raise HostingUnavailable('Local hosting is disabled; configure the trusted Lighter executable on the server')
            model = next((m for m in self.data['models'] if m['id'] == identity), None)
            if model is None:
                raise ValueError('Unknown local model')
            previous = self.processes.get(identity)
            if previous and previous['process'].poll() is None:
                return self.snapshot()
            if sum(r['process'].poll() is None for r in self.processes.values()) >= self.max_active:
                raise HostingUnavailable('Stop another hosted model before starting this one')
            with socket.socket() as probe:
                probe.bind(('127.0.0.1', model['port']))
                port = probe.getsockname()[1]
            token, served = secrets.token_urlsafe(32), identity+'-'+secrets.token_hex(8)
            args = [self.executable, '--model', model['repository'], '--revision', model['revision'],
                '--served-model-name', served, '--bind', f'127.0.0.1:{port}', '--chat-template', model['chatTemplate'],
                '--max-input-tokens', str(model['maxInputTokens']), '--max-tokens', str(model['maxTokens']),
                '--request-timeout-seconds', str(model['requestTimeoutSeconds']),
                '--max-batch-size', '1', '--max-pending-requests', '4']
            names = {'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'TMPDIR', 'TEMP', 'XDG_CACHE_HOME',
                     'HF_HOME', 'HF_HUB_CACHE', 'HUGGINGFACE_HUB_CACHE', 'HF_TOKEN', 'LD_LIBRARY_PATH', 'RAYON_NUM_THREADS'}
            environment = {key: value for key, value in os.environ.items() if key in names}
            environment['LIGHTER_API_KEY'] = token
            process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       env=environment, cwd=self.path.parent, start_new_session=os.name != 'nt')
            record = dict(process=process, status='starting', logs=deque(maxlen=100), token=token,
                          model=copy.deepcopy(model), served=served, port=port, error=None, manualStop=False)
            self.processes[identity] = record
            threading.Thread(target=self._logs, args=(record,), daemon=True).start()
            threading.Thread(target=self._ready, args=(identity, record), daemon=True).start()
        return self.snapshot()

    def _logs(self, record):
        with record['process'].stdout as output:
            while True:
                data = output.readline(8193)
                if not data:
                    break
                if len(data) > 8192:
                    while data and not data.endswith(b'\n'):
                        data = output.readline(8193)
                    with self.lock:
                        record['logs'].append('[oversized log line omitted]')
                    continue
                text = data.decode('utf8', 'replace').replace(record['token'], '[redacted]')
                hf_token = os.environ.get('HF_TOKEN')
                if hf_token:
                    text = text.replace(hf_token, '[redacted]')
                with self.lock:
                    clean = ''.join(c for c in text.rstrip()[:500] if c.isprintable())
                    record['logs'].append(text.rstrip()[:500])
                    if record['status'] == 'starting':
                        print('[model startup] '+clean, flush=True)

    def _ready(self, identity, record):
        deadline = time.monotonic()+self.ready_timeout
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
        while time.monotonic() < deadline:
            with self.lock:
                if record['status'] != 'starting':
                    return
            if record['process'].poll() is not None:
                with self.lock:
                    record.update(status='failed', error='Lighter exited before readiness; inspect bounded logs')
                return
            try:
                request = urllib.request.Request(f"http://127.0.0.1:{record['port']}/health",
                                                 headers={'Authorization': 'Bearer '+record['token']})
                with opener.open(request, timeout=1) as response:
                    raw = response.read(4097)
                    if len(raw)>4096:raise ValueError('Oversized readiness response')
                    value = json.loads(raw)
                    if not isinstance(value,dict):raise ValueError('Invalid readiness response')
                if value.get('status') == 'ok' and value.get('model') == record['served']:
                    with self.lock:
                        if record['status'] == 'starting' and record['process'].poll() is None:
                            record['status'] = 'ready'
                    return
            except (OSError, ValueError, TypeError):
                pass
            time.sleep(.1)
        self.stop(identity, expected=record)
        with self.lock:
            if not record['manualStop']:
                record.update(status='failed', error='Lighter readiness deadline exceeded')

    def stop(self, identity, *, expected=None):
        with self.lock:
            record = self.processes.get(identity)
            if record is None or expected is not None and record is not expected:
                return self.snapshot()
            if expected is None:
                record['manualStop'] = True
            record['status'] = 'stopping'
        process = record['process']
        if process.poll() is None:
            if os.name == 'nt':
                process.terminate()
            else:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                if os.name == 'nt':
                    process.kill()
                else:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                process.wait(timeout=5)
        with self.lock:
            record['status'] = 'stopped'
        return self.snapshot()

    def select_profile(self, messages, *, force_local=False):
        with self.lock, self.providers.lock:
            if force_local:
                required = model_routing.required_inputs(messages)
                routes = model_routing.normalize_routes(self.data['routes'], self._profiles(), self.data['models'],
                                                        legacy_default=self.providers.active()['id'])
                selection = routes['inputs'].get('text') or routes['default']
                local_id = selection['id'] if selection['kind'] == 'local' else None
                model = next((entry for entry in self.data['models'] if entry['id'] == local_id), None)
                if model is None and self.data['models']:
                    model = self.data['models'][0]
                if model is None:
                    raise HostingUnavailable('Add a Lighter model in the Local profile settings first.')
                if not required <= set(model['inputModalities']):
                    raise HostingUnavailable('The selected Lighter model supports text input only.')
                chosen = {'kind':'local','id':model['id'],'model':model}
            else:
                chosen = model_routing.select(messages, self.data['routes'], self._profiles(), self.data['models'],
                                               legacy_default=self.providers.active()['id'])
            if chosen['kind'] == 'remote':
                if not chosen['model'].get('enabled', True):
                    raise HostingUnavailable('Selected provider is disabled; reactivate it in relay settings or choose another route.')
                return self.providers.active(chosen['id'])
            record = self.processes.get(chosen['id'])
            if not record or record['status'] != 'ready' or record['process'].poll() is not None:
                raise HostingUnavailable('Selected local model is not ready; start it in the Local provider settings.')
            profile = relay_config.preset('litellm')
            profile.update(id='local:'+chosen['id'], name=chosen['model']['name'],
                endpoint=f"http://127.0.0.1:{record['port']}/v1/chat/completions", model=record['served'],
                apiKey=record['token'], maxTokens=record['model']['maxTokens'], temperature=0,
                inputModalities=chosen['model']['inputModalities'], _localHosting=True)
            return profile

    def close(self):
        with self.lock:
            self.closed = True
            identities = list(self.processes)
        for identity in identities:
            self.stop(identity)
