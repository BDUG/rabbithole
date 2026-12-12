"""Private stdio bridge for the standalone native configuration wizard.

One JSON request on stdin, one JSON reply on stdout. Never pass keys in argv.
Existing relay storage and editor exchange remain the configuration owners.
"""
import argparse
import json
import os
from pathlib import Path
import shlex
import signal
import sys
import tempfile
import time
import urllib.error
import urllib.request
import subprocess
from urllib.parse import urlsplit

import configrabbithole as legacy
from server import relay_config
from server.relay import NoRedirect

STATE_DIR = Path(os.environ.get('XDG_STATE_HOME', str(Path.home()/'.local/state'))) / 'tlal-os/rabbithole-config'


def private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix='.service-', dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as out:
            json.dump(value, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_record(name):
    path = STATE_DIR/(name+'.json')
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return None


def _process_start_ticks(pid):
    try:
        fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')',1)[1].split()
        return fields[19]
    except (OSError, IndexError):
        return None


def owned_process(record):
    if not record or type(record.get('pid')) is not int or record['pid'] <= 1:
        return False
    try:
        os.kill(record['pid'], 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return False
    if os.name == 'nt':
        return record.get('owner') == 'rabbithole-config'
    if record.get('processStartTicks') and _process_start_ticks(record['pid']) != record['processStartTicks']:
        return False
    try:
        raw = Path(f"/proc/{record['pid']}/cmdline").read_bytes()
        args = [part.decode(errors='replace') for part in raw.split(b'\0') if part]
    except OSError:
        return False
    expected = record.get('command', [])
    if not args or not expected:
        return False
    executable = Path(args[0]).resolve() == Path(expected[0]).resolve()
    exact = executable and args[1:] == expected[1:]
    launcher = (record.get('kind') == 'local' and Path(args[0]).resolve() == Path(sys.executable).resolve()
                and len(args) > 1 and Path(args[1]).resolve() == Path(expected[1]).resolve())
    relay_child = (record.get('kind') == 'local' and executable and len(args) > 2
                   and args[1] == '-u' and args[2:4] == ['-m', 'server'])
    return exact or launcher or relay_child


def process_status(record):
    if not record or not owned_process(record):
        return 'stopped'
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(
                urllib.request.Request(record['healthUrl']), timeout=2) as response:
            value = json.loads(response.read(65537))
        if record['kind'] == 'relay':
            ready = value.get('chatRelay') is True
            return 'running' if ready else 'starting'
        if 'states' in value:
            item = next((entry for entry in value['states'] if entry.get('id') == record.get('modelId')), None)
            if item and item.get('status') == 'failed':
                return 'failed'
            return 'running' if item and item.get('status') == 'ready' else 'starting'
        return 'starting'
    except Exception:
        return 'starting'


def _health(url):
    with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(
            urllib.request.Request(url), timeout=2) as response:
        return json.loads(response.read(1048577))


def _group_alive(record):
    if not record:
        return False
    if os.name == 'nt':
        return owned_process(record)
    try:
        os.killpg(record.get('pgid', record['pid']), 0)
        return True
    except (ProcessLookupError, PermissionError):
        return False


def stop_owned(record):
    if not owned_process(record) and not (record.get('processGroupOnly') and _group_alive(record)):
        return 'stopped'
    pid = record['pid']
    try:
        if record.get('processGroupOnly') and os.name != 'nt':
            os.killpg(record.get('pgid', pid), signal.SIGTERM)
        elif os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], check=False,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        else:
            os.killpg(record.get('pgid', pid), signal.SIGTERM)
        deadline = time.monotonic()+10
        while time.monotonic() < deadline and _group_alive(record):
            time.sleep(.1)
        if _group_alive(record):
            if record.get('processGroupOnly') and os.name != 'nt':
                os.killpg(record.get('pgid', pid), signal.SIGKILL)
            elif os.name == 'nt':
                subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], check=False,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            else:
                os.killpg(record.get('pgid', pid), signal.SIGKILL)
    except ProcessLookupError:
        pass
    return 'stopped'


def service_command(kind, request, config, hosting):
    context = int(request.get('contextTokens', 256))
    output = int(request.get('inferenceOutputTokens', min(64, context-1)))
    if (not 1 <= int(request.get('threads', 4)) <= 128 or not 2 <= context <= 262144
            or not 1 <= output < context or not 5 <= int(request.get('requestTimeout',120)) <= 1800
            or not 1 <= int(request.get('startupTimeout',1800)) <= 1800
            or not 0 <= int(request.get('modelPort',0)) <= 65535):
        raise ValueError('Invalid Local Inference context, output token, CPU thread, or timeout setting')
    python = sys.executable
    relay = origin(request.get('origin', 'http://127.0.0.1:8000'))
    address = urlsplit(relay)
    if kind == 'relay':
        return [python, '-u', '-m', 'server', '--bind', address.hostname,
                '--port', str(address.port or 80), '--config', str(config),
                '--model-hosting-config', str(hosting),
                '--search-config', str(request.get('searchConfig') or config.with_name('search.json')),
                '--server-config', str(request.get('serverConfig') or config.with_name('server-settings.json')),
                '--skills-offline']
    if kind == 'local':
        from scripts import localrelayinference as launcher
        cache = Path(os.environ.get('XDG_CACHE_HOME', str(Path.home()/'.cache')))
        return [python, str(launcher.__file__), '--backup', 'no', '--no-vscode',
                '--port', str(address.port or 8000), '--model-port', str(request.get('modelPort', 0)),
                '--context-tokens', str(request.get('contextTokens', 256)),
                '--max-tokens', str(request.get('inferenceOutputTokens', min(64, int(request.get('contextTokens',256))-1))),
                '--threads', str(request.get('threads', 4)),
                '--request-timeout', str(request.get('requestTimeout', 120)),
                '--startup-timeout', str(request.get('startupTimeout', 1800)),
                '--config', str(config),
                '--search-config', str(request.get('searchConfig') or config.with_name('search.json')),
                '--server-config', str(request.get('serverConfig') or config.with_name('server-settings.json')),
                '--model-hosting-config', str(hosting),
                '--lighter-cache', str(request.get('lighterCache') or cache/'tlal-os/lighter'),
                '--workspace', str(request.get('workspace') or legacy.ROOT),
                '--detach-services', '--report', str(STATE_DIR/'local-inference-report.json')]
    raise ValueError('Unknown managed service')


def start_service(kind, request, config, hosting):
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = STATE_DIR/(kind+'.json')
    prior = read_record(kind)
    if prior and process_status(prior) != 'stopped':
        raise ValueError(f'{kind.title()} is already {process_status(prior)}')
    command = service_command(kind, request, config, hosting)
    log = STATE_DIR/(kind+'.log')
    fd = os.open(log, os.O_CREAT|os.O_APPEND|os.O_WRONLY, 0o600)
    try:
        process = subprocess.Popen(command, cwd=legacy.ROOT, stdin=subprocess.DEVNULL,
                                   stdout=fd, stderr=subprocess.STDOUT,
                                   start_new_session=os.name != 'nt',
                                   creationflags=getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) if os.name == 'nt' else 0)
    finally:
        os.close(fd)
    record = {'owner':'rabbithole-config', 'kind':kind, 'phase':'preparing' if kind == 'local' else 'running', 'pid':process.pid,
              'pgid':process.pid if os.name != 'nt' else None, 'command':command,
              'processGroupOnly':True,
              'healthUrl':request.get('origin','http://127.0.0.1:8000').rstrip('/')+('/api/model-hosting' if kind == 'local' else '/api/health'),
              'modelId':'local-lfm3-17b' if kind == 'local' else None, 'started':time.time()}
    record['processStartTicks'] = _process_start_ticks(process.pid)
    private_json(path, record)
    if process.poll() is not None:
        path.unlink(missing_ok=True)
        raise ValueError(f'{kind.title()} exited during startup; inspect {log}')
    return {'status':'starting', 'pid':process.pid, 'message':f'{kind.title()} started as an independent process. Status is checked in this tab.'}


def managed_service(action, kind, request, config, hosting):
    if kind not in {'relay', 'local'}:
        raise ValueError('Choose relay or local service')
    path = STATE_DIR/(kind+'.json')
    record = read_record(kind)
    if action == 'start':
        response = start_service(kind, request, config, hosting)
        response['kind'] = kind
        response['service'] = kind
        return response
    if action == 'status':
        status = process_status(record)
        if kind == 'relay' and status == 'starting' and record and owned_process(record):
            try:
                if _health(record['healthUrl']).get('chatRelay') is True:
                    status = 'running'
            except Exception:
                pass
        if kind == 'local' and status != 'stopped':
            try:
                state = _health(record['healthUrl'])
                model_state = next((item for item in state.get('states',[]) if item.get('id') == record.get('modelId')), None)
                if model_state and model_state.get('status') == 'failed': status = 'failed'
                elif model_state and model_state.get('status') == 'ready': status = 'running'
                else:
                    status = 'starting'
            except Exception:
                pass
        return {'status':status, 'kind':kind, 'service':kind, 'pid':record.get('pid') if status != 'stopped' else None,
                'log':str(STATE_DIR/(kind+'.log'))}
    if action == 'stop':
        status = stop_owned(record)
        if status == 'stopped':
            path.unlink(missing_ok=True)
        return {'status':status, 'kind':kind, 'service':kind, 'message':f'{kind.title()} stopped.'}
    raise ValueError('Unknown service action')


def archive_operation(request):
    action = request.get('archiveAction')
    archive = Path(request.get('archivePath') or '').expanduser().absolute()
    if archive.suffix.lower() not in {'.zip', '.rho'}:
        raise ValueError('Choose an archive ending in .zip or .rho')
    command = [sys.executable, str(legacy.ROOT/'scripts/configmanager.py'), action, str(archive),
               '--root', str(Path(request.get('workspace') or legacy.ROOT).expanduser().absolute())]
    if action == 'collect':
        browser_origins = request.get('browserOrigins', [])
        if browser_origins and not request.get('browserOpen'):
            raise ValueError('Select the browser helper option before including browser storage.')
        if not browser_origins:
            command.append('--no-open')
        if request.get('includeEditor'):
            command += ['--vscode', '--code', request.get('code') or 'code']
            if request.get('editorProfile'):
                command += ['--vscode-profile', request['editorProfile']]
            if request.get('editorUser'):
                command += ['--vscode-user-dir', request['editorUser']]
        for origin_value in browser_origins:
            command += ['--browser-origin', origin_value]
    elif action == 'restore':
        if request.get('dryRun'):
            command.append('--dry-run')
        else:
            if not request.get('confirmOverwrite'):
                raise ValueError('Confirm replacement of existing configuration before restoring.')
            command.append('--overwrite')
        if request.get('includeEditor'):
            command += ['--vscode', '--code', request.get('code') or 'code']
            if request.get('editorProfile'):
                command += ['--vscode-profile', request['editorProfile']]
            if request.get('editorUser'):
                command += ['--vscode-user-dir', request['editorUser']]
        browser_origins = request.get('browserOrigins', [])
        if browser_origins and not request.get('browserOpen'):
            raise ValueError('Select the browser helper option before restoring browser storage.')
        for origin_value in browser_origins:
            command += ['--browser-origin', origin_value]
    elif action != 'inspect':
        raise ValueError('Choose backup, restore, or inspect')
    result = subprocess.run(command, cwd=legacy.ROOT, capture_output=True, text=True,
                            timeout=3600, check=False)
    output = result.stdout.strip()
    error = result.stderr.strip()
    if result.returncode:
        message = error or output or 'Configuration archive operation failed.'
        if len(message) > 3000:
            message = message[-3000:]
        raise ValueError(message)
    return {'archiveAction': action, 'archivePath': str(archive),
            'dryRun': action == 'restore' and bool(request.get('dryRun')), 'output': output,
            'message': output or 'Configuration archive operation completed.'}


def paths(request):
    home = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home()/'.config')))
    config = Path(request.get('config') or home/'architex-relay/providers.json').expanduser()
    hosting = Path(request.get('hosting') or config.with_name('model-hosting.json')).expanduser()
    if config.resolve() == hosting.resolve():
        raise ValueError("Provider and model-hosting files must be different")
    return config, hosting


def origin(value):
    parsed = urlsplit(value)
    if (parsed.scheme != 'http' or parsed.hostname not in {'localhost', '127.0.0.1', '::1'}
            or parsed.path or parsed.query or parsed.fragment or parsed.username or parsed.password):
        raise ValueError('Use a loopback HTTP origin without a path')
    _ = parsed.port
    return value


def candidate(request):
    config, _ = paths(request)
    data = relay_config.Store(config).snapshot(secrets=True)
    previous_profiles = data['profiles']
    raw_profiles = request.get('profiles')
    if not isinstance(raw_profiles, list):
        selected = dict(request['profile'])
        raw_profiles = [profile for profile in previous_profiles if profile['id'] != selected.get('id')]
        raw_profiles.append(selected)
    if not raw_profiles or len(raw_profiles) > 30:
        raise ValueError('Configure between 1 and 30 provider profiles')
    selected_id = request.get('profile', {}).get('id')
    profiles = []
    for raw in raw_profiles:
        profile = dict(raw)
        profile.pop('hasKey', None)
        previous = next((p for p in previous_profiles if p['id'] == profile['id']), None)
        if profile['id'] == selected_id and request.get('keepKey'):
            if not previous or any(previous[k] != profile[k] for k in ('endpoint', 'provider', 'protocol')):
                raise ValueError('Enter a new key after changing the destination')
            profile['apiKey'] = previous['apiKey']
        elif 'apiKey' not in profile and previous:
            # Untouched profiles keep their secret without returning it to the UI.
            profile['apiKey'] = previous['apiKey']
        if profile['id'] == selected_id and not profile.get('apiKey') and profile['provider'] != 'litellm':
            raise ValueError(f"An API key is required for provider profile '{profile.get('name', profile['id'])}'")
        profiles.append(profile)
    ids = {profile['id'] for profile in profiles}
    if selected_id not in ids:
        raise ValueError('Select an active provider profile before saving')
    data['profiles'] = profiles
    data['activeProfileId'] = selected_id
    normalized = relay_config.normalize(data, previous={'profiles': previous_profiles})
    return normalized, next(p for p in normalized['profiles'] if p['id'] == selected_id)


def exchange(url, body, headers, service='provider'):
    # Redirects must never forward provider credentials to another destination.
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as response:
            return json.loads(response.read(2_000_001))
    except (json.JSONDecodeError, UnicodeDecodeError):
        if service == 'relay':
            raise ValueError('Relay returned an unreadable response instead of JSON. Check its API endpoint and Relay process logs.') from None
        raise ValueError('Provider returned an unreadable response instead of JSON. Check the endpoint URL and protocol.') from None
    except urllib.error.HTTPError as error:
        error.close()
        if service == 'relay':
            raise ValueError(f'Relay returned HTTP {error.code}. Check the relay API and use Relay process controls to inspect its status and logs.') from None
        advice = {
            401: 'Check the API key and account access.',
            403: 'Check account permissions, key restrictions and provider access.',
            404: 'Check the full endpoint URL, protocol and model ID.',
            429: 'Check rate limits, quota and billing for this provider.',
        }.get(error.code, 'Check the endpoint, protocol and provider service status.')
        if error.code >= 500:
            advice = 'The provider service reported an error; check its status and try again later.'
        raise ValueError(f'Provider returned HTTP {error.code}. {advice}') from None
    except (urllib.error.URLError, TimeoutError):
        if service == 'relay':
            raise ValueError('Cannot reach the relay. Start it in Relay process controls and verify the relay origin.') from None
        raise ValueError('Connection test failed: unreachable endpoint, TLS error or timeout.') from None


def handle(request):
    action = request['action']
    if action == 'archive':
        return archive_operation(request)
    config, hosting = paths(request)
    if action in {'start','stop','status'}:
        kind = request.get('service')
        return {'service':kind, **managed_service(action, kind, request, config, hosting)}
    if action == 'load':
        config_existed = config.exists()
        data = relay_config.Store(config).snapshot(secrets=True)
        route_data = json.loads(hosting.read_text()) if hosting.exists() else {}
        if not isinstance(route_data, dict):
            raise ValueError('Model-hosting configuration must be a JSON object')
        profiles = []
        for item in data['profiles']:
            p = dict(item)
            p['hasKey'] = bool(p.pop('apiKey', ''))
            profiles.append(p)
        message = ('Loaded saved provider profiles. Changes remain in memory until Save.' if config_existed else
                   'No provider file exists yet. Loaded built-in provider presets; nothing was written. Add or edit a profile, then Save.')
        return dict(config=str(config), hosting=str(hosting), profiles=profiles,
                    active=data['activeProfileId'], routesConfigured=route_data.get('routes') is not None,
                    message=message)
    relay = origin(request.get('origin', 'http://127.0.0.1:8000'))
    if action == 'test-relay':
        result = exchange(relay+'/api/chat', {'messages': [{'role': 'user', 'content': 'Reply with OK.'}], 'app': 'rabbithole-config'},
                          {'Content-Type': 'application/json', 'X-Architex-Request': '1'}, service='relay')
        if not isinstance(result, dict) or not result.get('text'):
            raise ValueError('Relay responded without a text result. Check its loaded provider configuration and Relay process logs.')
        return {'message': 'Running relay inference passed. This tests its loaded configuration; restart after saving changes.'}
    data, profile = candidate(request)
    if action == 'validate':
        return {'message': 'Configuration is valid. No files changed.'}
    if action == 'test-provider':
        built = relay_config.build(profile, [{'role': 'user', 'content': 'Reply with OK.'}])
        result = exchange(built['url'], built['body'], built['headers'])
        if not relay_config.response_text(profile, result):
            raise ValueError('Provider returned no text response')
        return {'message': f"Provider inference passed for {profile['name']} ({profile['provider']} · {profile['model']}). No files changed.",
                'testedProfile': profile['id'], 'testedModel': profile['model']}
    if action == 'save':
        saved_hosting = json.loads(hosting.read_text()) if hosting.exists() else None
        if saved_hosting and saved_hosting.get('routes') is not None:
            if not request.get('clearRoutes'):
                raise ValueError('Saved model routes override this provider. Select Clear input routes to continue.')
            saved_hosting['routes'] = None
        relay_config.Store(config).save(data, keep_keys=False)
        if saved_hosting is not None and request.get('clearRoutes'):
            legacy.cm.private_write(hosting, json.dumps(saved_hosting, indent=2).encode())
        parsed = urlsplit(relay)
        command = shlex.join([sys.executable, str(legacy.ROOT/'server/server.py'), '--config', str(config),
                              '--model-hosting-config', str(hosting), '--bind', parsed.hostname, '--port', str(parsed.port or 80)])
        return {'configurationSaved': True,
                'routesConfigured': bool(saved_hosting and saved_hosting.get('routes') is not None),
                'message': 'Saved private relay configuration. Start/restart the relay:\n'+command}
    if action == 'apply-editor':
        args = argparse.Namespace(code=request.get('code') or 'code', vscode_profile=request.get('editorProfile') or None,
                                  bridge_timeout=120)
        user_dir = Path(request['editorUser']).expanduser() if request.get('editorUser') else legacy.cm.editor_user(Path.home())
        settings = dict(transport='relay', endpoint=relay+'/api/chat', model=profile['model'], webProvider=[],
                        purposeModels={}, decisionModel={}, reviewerModel={}, judgeModel={},
                        handoffMode='off', handoffContinuation={}, handoffDetector={})
        legacy.cm.editor_exchange(args, user_dir, {'settings': settings}, action='configure')
        return {'message': 'Applied and verified RabbitHole settings through the editor bridge.'}
    raise ValueError('Unknown configuration action')


def main():
    request = {}
    try:
        request = json.load(sys.stdin)
        result = handle(request)
        print(json.dumps({'ok': True, **result, 'action': request['action']}))
    except Exception as error:
        # Only controlled messages may leave the bridge; upstream bodies can contain secrets.
        message = str(error) if type(error) is ValueError else 'Operation failed. Check file permissions, JSON configuration and editor availability.'
        action = request.get('action') if isinstance(request, dict) else None
        print(json.dumps({'ok': False, 'message': message, 'action': action}))


if __name__ == '__main__':
    main()
