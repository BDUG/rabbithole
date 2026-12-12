"""Configure a relay provider and the active RabbitHole editor profile."""
import argparse
import getpass
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import relay_config
import configmanager as cm


def ask(label, default='', secret=False):
    while True:
        hint = ' [keep stored key]' if secret and default else (f' [{default}]' if default and not secret else '')
        value = (getpass.getpass if secret else input)(label + hint + ': ').strip()
        if value or default:
            return value or default
        if secret:
            return ''
        print('A value is required.')


def configure(args):
    store = relay_config.Store(args.config)
    print('Choose a model provider:')
    providers = list(relay_config.TEMPLATES)
    for number, provider in enumerate(providers, 1):
        print(f'  {number}. {relay_config.TEMPLATES[provider][0]} ({provider})')
    print('  LiteLLM also supports local/custom OpenAI-compatible endpoints.')
    while True:
        choice = ask('Provider', 'openai').lower()
        if choice.isdigit() and 1 <= int(choice) <= len(providers):
            choice = providers[int(choice)-1]
        if choice in providers:
            break
        print('Choose a listed provider name or number.')
    data = store.snapshot(secrets=True)
    profile = next((dict(p) for p in data['profiles'] if p['id'] == choice), relay_config.preset(choice))
    old_endpoint = profile['endpoint']
    profile['endpoint'] = ask('Provider endpoint (full chat URL)', old_endpoint)
    profile['model'] = ask('Model ID', profile['model'])
    # Never carry credentials silently to a different destination.
    stored_key = profile['apiKey'] if old_endpoint == profile['endpoint'] else ''
    while True:
        profile['apiKey'] = ask('API key' + (' (optional)' if choice == 'litellm' else ''), stored_key, secret=True)
        if profile['apiKey'] or choice == 'litellm':
            break
        print('This provider requires an API key.')
    while True:
        try:
            profile['maxTokens'] = int(ask('Maximum output tokens (1–32768)', str(profile['maxTokens'])))
            profile['temperature'] = float(ask('Temperature (0–2)', str(profile['temperature'])))
            candidate = dict(data, profiles=[p for p in data['profiles'] if p['id'] != choice]+[profile], activeProfileId=choice)
            candidate = relay_config.normalize(candidate)
            break
        except ValueError:
            print('Invalid provider parameters; check endpoint, token limit and temperature.')
            # Endpoint errors must be correctable as well as numeric errors.
            profile['endpoint'] = ask('Provider endpoint', profile['endpoint'])
            if profile['endpoint'] != old_endpoint:
                profile['apiKey'] = ask('API key for this endpoint', secret=True)
    origin = ask('Relay origin', 'http://127.0.0.1:8000').rstrip('/')
    parsed = urlsplit(origin)
    if parsed.scheme != 'http' or parsed.hostname not in {'127.0.0.1', 'localhost', '::1'} or parsed.path or parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise ValueError('Relay origin must be a loopback HTTP origin without a path')
    port = parsed.port or 80
    settings = {'transport': 'relay', 'endpoint': origin+'/api/chat', 'model': profile['model'],
                'webProvider': [],
                'purposeModels': {}, 'decisionModel': {}, 'reviewerModel': {}, 'judgeModel': {},
                'handoffMode': 'off', 'handoffContinuation': {}, 'handoffDetector': {}}
    # Check the installed bridge before changing relay files.
    if not args.no_vscode:
        cm.editor_exchange(args, args.vscode_user_dir, {'settings': {}}, action='configure')
    hosting_path = args.model_hosting_config or args.config.with_name('model-hosting.json')
    hosting = json.loads(hosting_path.read_text()) if hosting_path.exists() else None
    if hosting is not None and hosting.get('routes') is not None:
        print('Saved model routes override the active provider.')
        if ask('Clear input routes to use this provider? (yes/no)', 'yes').lower() != 'yes':
            raise ValueError('Cancelled; configuration unchanged')
        hosting['routes'] = None
    store.save(candidate, keep_keys=False)
    if hosting is not None:
        cm.private_write(hosting_path, json.dumps(hosting, indent=2).encode())
    print('Saved private relay provider configuration: '+str(args.config))
    if not args.no_vscode:
        cm.editor_exchange(args, args.vscode_user_dir, {'settings': settings}, action='configure')
        print('Configured RabbitHole in the selected VS Code profile.')
    print('Start/restart the relay to load these settings:')
    command = [sys.executable, str(ROOT/'server/server.py'), '--config', str(args.config),
               '--model-hosting-config', str(hosting_path), '--bind', parsed.hostname, '--port', str(port)]
    print(shlex.join(command))


def print_config(args):
    """Print saved files and editor settings without redacting credentials."""
    paths = {
        'providers': args.config,
        'modelHosting': args.model_hosting_config or args.config.with_name('model-hosting.json'),
        'serverSettings': args.config.with_name('server-settings.json'),
    }
    result = {'files': {name: {'path': str(path),
                             'config': json.loads(path.read_text()) if path.exists() else None}
                        for name, path in paths.items()}}
    if not args.no_vscode:
        exported = cm.editor_exchange(args, args.vscode_user_dir, action='export')
        result['vscode'] = {key: exported[key] for key in ('settings', 'folders', 'secrets') if key in exported}
    else:
        result['vscode'] = {'status': 'not requested (--no-vscode)'}
    print('Printing private configuration, including API keys, to stdout.', file=sys.stderr)
    print(json.dumps(result, indent=2))


def main():
    config_home = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home()/'.config')))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--print-config', action='store_true', help='Print current saved relay and VS Code config INCLUDING plaintext API keys; do not configure')
    parser.add_argument('--config', type=Path, default=config_home/'architex-relay/providers.json')
    parser.add_argument('--model-hosting-config', type=Path)
    parser.add_argument('--no-vscode', action='store_true', help='Configure relay files only')
    parser.add_argument('--code', default='code')
    parser.add_argument('--vscode-user-dir', type=Path, default=cm.editor_user(Path.home()))
    parser.add_argument('--vscode-profile')
    parser.add_argument('--bridge-timeout', type=float, default=120)
    args = parser.parse_args()
    try:
        if args.print_config:
            print_config(args)
        else:
            configure(args)
    except (ValueError, OSError, EOFError, KeyboardInterrupt, subprocess.SubprocessError):
        print('Configuration did not complete. Check inputs, private file access and the installed RabbitHole bridge. Relay files may already be saved if editor application failed.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
