"""Private, versioned configuration ZIPs. Standard library; never evaluates data."""
from __future__ import annotations
import argparse
import base64
import errno
from contextlib import closing
import hashlib
import fnmatch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shlex
import shutil
import sqlite3
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlencode, urlsplit
import webbrowser
import zipfile

ROOT = Path(__file__).resolve().parents[1]
INVENTORY = Path(__file__).with_name('configmanager-inventory.json')
LIMIT = 512 * 1024 * 1024
FORMAT = 'tlal-configuration/v1'
NAME = re.compile(r'[A-Za-z0-9_.-]+\Z')


def private_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def document(path):
    if path.stat().st_size > LIMIT:
        raise ValueError('Configuration exceeds size limit')
    return json.loads(path.read_bytes())


def editor_user(home):
    if sys.platform == 'darwin':
        return home/'Library/Application Support/Code/User'
    if os.name == 'nt':
        return Path(os.environ.get('APPDATA', str(home/'AppData/Roaming')))/'Code/User'
    return Path(os.environ.get('XDG_CONFIG_HOME', str(home/'.config')))/'Code/User'


def discover(args, inventory):
    home = args.home.expanduser().absolute()
    own_home = home == Path.home()
    config = Path(os.environ.get('XDG_CONFIG_HOME', str(home/'.config')) if own_home else home/'.config').absolute()
    data = Path(os.environ.get('LOCALAPPDATA' if os.name == 'nt' else 'XDG_DATA_HOME', str(home/'.local/share')) if own_home else home/'.local/share').absolute()
    desktop = args.desktop_dir or (home/'Library/Application Support/com.bdug.tlalos' if sys.platform == 'darwin' else data/'com.bdug.tlalos')
    scopes = {'repo': args.root.expanduser().absolute(), 'user-config': config, 'desktop': Path(desktop).expanduser().absolute(),
              'editor-user': (args.vscode_user_dir or (editor_user(home) if own_home else config/'Code/User')).absolute()}
    scopes['user-local'] = data
    cache = Path(os.environ.get('XDG_CACHE_HOME', str(home/'.cache')) if own_home else home/'.cache')
    scopes['huggingface'] = (args.hf_home or Path(os.environ.get('HF_HOME', str(cache/'huggingface')) if own_home else cache/'huggingface')).expanduser().absolute()
    found = {}
    approved = []
    for value in args.include:
        _, separator, raw = value.partition('=')
        if separator:
            selected = Path(raw).expanduser().resolve()
            approved.append((selected, selected.is_dir()))
    def add(scope, path):
        base = scopes[scope]
        relative = path.relative_to(base)
        source = path
        if any(p.is_symlink() for p in [path, base, *relative_parents(base, relative)]):
            source = path.resolve(strict=True)
            if not any(source == selected or directory and source.is_relative_to(selected) for selected, directory in approved):
                raise ValueError('Configuration symlink requires an explicit resolved --include mapping')
        if not path.exists():
            return
        if source.is_file():
            for suffix in ('-wal', '-shm', '-journal'):
                if path.name.endswith(suffix):
                    primary = Path(str(path)[:-len(suffix)])
                    if primary.is_file():
                        with primary.open('rb') as source:
                            if source.read(16) == b'SQLite format 3\x00':
                                return  # The backup API already incorporates committed WAL.
            found[(scope, relative.as_posix())] = source
    def patterns(scope, values):
        for pattern in values:
            for path in sorted(scopes[scope].glob(pattern)):
                add(scope, path)
    patterns('repo', inventory['workspacePatterns'])
    for index, workspace in enumerate(args.workspace):
        scope = 'workspace-'+str(index)
        scopes[scope] = workspace.expanduser().absolute()
        patterns(scope, inventory['workspacePatterns'])
    patterns('user-config', inventory['configPatterns'])
    patterns('user-local', inventory['localDataPatterns'])
    patterns('desktop', inventory['desktopPatterns'])
    patterns('editor-user', inventory['editorPatterns'])
    patterns('huggingface', inventory['huggingfacePatterns'])
    # Explicit server flags override defaults. Follow only known inert JSON fields.
    provider = (args.config or config/'architex-relay/providers.json').expanduser().absolute()
    settings = (args.server_config or provider.with_name('server-settings.json')).expanduser().absolute()
    bindings = {'providers': provider, 'search': args.search_config or config/'reportix/search.json',
                'server-settings': settings, 'model-hosting': args.model_hosting_config or provider.with_name('model-hosting.json')}
    if settings.is_file():
        saved = document(settings)
        if not isinstance(saved, dict):
            raise ValueError('Invalid server settings')
        for field in inventory['serverFileFields']:
            if isinstance(saved.get(field), str) and saved[field]:
                bindings['server-'+field] = Path(saved[field]).expanduser().absolute()
        if not args.config and saved.get('config'):
            provider = Path(saved['config']).expanduser().absolute()
            bindings['providers'] = provider
            bindings['model-hosting'] = args.model_hosting_config or provider.with_name('model-hosting.json')
        for field in inventory['serverDirectoryFields']:
            if isinstance(saved.get(field), str) and saved[field]:
                scope = 'server-'+field
                scopes[scope] = Path(saved[field]).expanduser().absolute()
                patterns(scope, inventory['stateLibraries'])
    bindings['images'] = provider.with_name(provider.stem+'.images.json')
    bindings['local-inference-launcher'] = provider.with_name('localrelayinference.json')
    if os.environ.get('SUITEDB_CONFIG'):
        bindings['suitedb-host'] = Path(os.environ['SUITEDB_CONFIG']).expanduser().absolute()
        if bindings['suitedb-host'].is_file():
            shared = document(bindings['suitedb-host'])
            if isinstance(shared, dict) and shared.get('caFile'):
                bindings['suitedb-ca'] = Path(shared['caFile']).expanduser().absolute()
    if own_home and os.environ.get('HF_TOKEN_PATH'):
        bindings['hf-token'] = Path(os.environ['HF_TOKEN_PATH']).expanduser().absolute()
        bindings['hf-stored-tokens'] = bindings['hf-token'].with_name('stored_tokens')
    if args.skills_db:
        bindings['shared-skills'] = args.skills_db.absolute()
    else:
        bindings['shared-skills'] = provider.parent/'skills/catalog.sqlite3'
    bindings = {name: path.expanduser().absolute() for name, path in bindings.items()}
    args._file_destinations = {'file-'+key: path.name for key, path in bindings.items()}
    for key, path in bindings.items():
        scope = 'file-'+key
        scopes[scope] = path.parent.absolute()
        add(scope, path.absolute())
    # Discover user libraries beside custom provider roots, not session/build data.
    scopes['provider-state'] = provider.parent/'agent-state'
    for library in inventory['stateLibraries']:
        patterns('provider-state', ['*/'+library])
    for value in args.include:
        key, separator, raw = value.partition('=')
        if not separator or not NAME.fullmatch(key):
            raise ValueError('Use --include NAME=/absolute/file-or-directory')
        scope, path = 'extra-'+key, Path(raw).expanduser().absolute()
        scopes[scope] = path if path.is_dir() else path.parent
        if path.is_dir():
            patterns(scope, ['**/*'])
        else:
            add(scope, path)
    # Avoid duplicate physical files captured through default and explicit scopes.
    unique, paths = {}, set()
    for key, path in found.items():
        if path not in paths:
            unique[key] = path
            paths.add(path)
    return scopes, unique


def relative_parents(base, relative):
    return [base.joinpath(*relative.parts[:n]) for n in range(1, len(relative.parts))]


def file_bytes(path):
    if path.stat().st_size > LIMIT:
        raise ValueError('Configuration exceeds size limit')
    with path.open('rb') as source:
        sqlite_header = source.read(16) == b'SQLite format 3\x00'
    if sqlite_header:
        with tempfile.TemporaryDirectory(prefix='configmanager-sqlite-') as directory:
            copy = Path(directory)/'snapshot.sqlite'
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=10)) as source, closing(sqlite3.connect(copy)) as target:
                source.backup(target)
                if target.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('Configuration database failed integrity check')
            return copy.read_bytes()
    return path.read_bytes()


def secret_names(user):
    """Discover only this extension's key names, never encrypted values."""
    path = user/'globalStorage/state.vscdb'
    if not path.is_file():
        return []
    names = []
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)) as db:
        for (key,) in db.execute("SELECT key FROM ItemTable WHERE key LIKE 'secret://%'"):
            try:
                identity = json.loads(key[len('secret://'):])
                if identity.get('extensionId', '').lower() == 'bdug.rabbithole':
                    names.append(identity['key'])
            except (ValueError, KeyError, TypeError):
                continue
    return names


def editor_exchange(args, user, payload=None, *, action=None):
    executable = shutil.which(args.code)
    if not executable:
        raise ValueError('VS Code CLI unavailable; specify --code or omit --vscode explicitly')
    with tempfile.TemporaryDirectory(prefix='tlal-configmanager-') as directory:
        root, token = Path(directory).resolve(), secrets.token_urlsafe(32)
        request = {'version': 1, 'token': token, 'action': action or ('import' if payload is not None else 'export')}
        if request['action'] == 'export':
            request['secretKeys'] = secret_names(user)
        if payload is not None:
            request['payload'] = payload
        private_write(root/'request.json', json.dumps(request).encode())
        uri = 'vscode://bdug.rabbithole/configmanager?'+urlencode({'request': str(root/'request.json'), 'token': token})
        command = [executable]
        if args.vscode_profile:
            command += ['--profile', args.vscode_profile]
        command += ['--user-data-dir', str(user.parent), '--open-url', uri]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        deadline = time.monotonic()+args.bridge_timeout
        while time.monotonic() < deadline:
            if (root/'response.json').exists():
                response = document(root/'response.json')
                if response.get('token') != token or not response.get('ok'):
                    raise ValueError('Editor configuration bridge failed; inspect the editor')
                return response.get('payload')
            time.sleep(.1)
        raise ValueError('Editor bridge timed out; install the current RabbitHole extension')


def browser_exchange(args, origin, payload=None):
    url = urlsplit(origin)
    if url.scheme != 'http' or url.hostname not in {'localhost', '127.0.0.1', '::1'} or url.path not in {'', '/'} or url.username or url.password or url.query or url.fragment:
        raise ValueError('Browser origin must be an exact loopback HTTP suite origin')
    host = '['+url.hostname+']' if ':' in url.hostname else url.hostname
    origin = 'http://'+host+(':'+str(url.port) if url.port not in (None, 80) else '')
    token, result, completed = secrets.token_urlsafe(32), {}, threading.Event()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *values):
            pass
        def respond(self, status, value):
            raw = json.dumps(value).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.end_headers()
            self.wfile.write(raw)
        def do_OPTIONS(self):
            self.respond(200 if self.headers.get('Origin') == origin else 403, {})
        def permitted(self):
            return self.path == '/exchange' and self.headers.get('Origin') == origin and self.headers.get('Authorization') == 'Bearer '+token
        def do_GET(self):
            self.respond(200, {'action': 'import' if payload is not None else 'export', 'payload': payload}) if self.permitted() else self.respond(403, {})
        def do_POST(self):
            if not self.permitted():
                self.respond(403, {})
                return
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= LIMIT:
                    raise ValueError()
                self.connection.settimeout(30)
                value = json.loads(self.rfile.read(size))
                if not isinstance(value, dict) or type(value.get('ok')) is not bool:
                    raise ValueError()
                result.update(value)
                self.respond(200, {'ok': True})
                completed.set()
            except (ValueError, OSError):
                self.respond(400, {'error': 'Browser storage exchange failed'})
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    callback = f'http://127.0.0.1:{server.server_port}/exchange'
    # A new query forces a fresh page load when collect and restore reuse a tab;
    # changing only the fragment would not execute the helper script again.
    page = origin+'/shared-suite/configmanager.html?exchange='+secrets.token_hex(8)+'#'+urlencode({'callback': callback, 'token': token})
    static_server = static_thread = None
    class Helper(BaseHTTPRequestHandler):
        def log_message(self, *values):
            pass
        def do_GET(self):
            name = urlsplit(self.path).path
            if name not in {'/shared-suite/configmanager.html', '/shared-suite/configmanager.js'}:
                self.send_error(404)
                return
            raw = (ROOT/name.lstrip('/')).read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript' if name.endswith('.js') else 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(raw)
    try:
        # A stopped relay/Tauri must stay stopped while its SQLite libraries are
        # restored. Serve only the trusted exchange assets on that same origin
        # when its port is free; browser storage remains bound to the same origin.
        server_class = ThreadingHTTPServer
        if url.hostname == '::1':
            class IPv6Server(ThreadingHTTPServer):
                address_family = socket.AF_INET6
            server_class = IPv6Server
        try:
            static_server = server_class((url.hostname, url.port or 80), Helper)
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                raise ValueError('Cannot serve the browser helper on the requested loopback port') from None
        if static_server:
            static_thread = threading.Thread(target=static_server.serve_forever, daemon=True)
            static_thread.start()
        if args.no_open:
            print('Open in the browser profile to back up/restore: '+page, flush=True)
        else:
            webbrowser.open(page)
            print('Waiting for browser configuration exchange at '+origin, flush=True)
        if not completed.wait(args.bridge_timeout):
            raise ValueError('Browser bridge timed out; open the helper in the intended browser profile')
        if result.get('ok') is not True:
            raise ValueError('Browser storage exchange failed; inspect the helper page')
        return result.get('payload')
    finally:
        if static_server:
            static_server.shutdown()
            static_server.server_close()
            static_thread.join()
        server.shutdown()
        server.server_close()
        thread.join()


def collect(args, inventory):
    scopes, files = discover(args, inventory)
    payloads = {}
    total = 0
    for (scope, relative), path in files.items():
        if path.stat().st_size > LIMIT-total:
            raise ValueError('Archive exceeds total size limit')
        raw = file_bytes(path)
        total += len(raw)
        if total > LIMIT:
            raise ValueError('Archive exceeds total size limit')
        payloads['files/'+scope+'/'+relative] = raw
    names = set(inventory['environmentNames']) | set(args.env)
    if any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name) for name in names):
        raise ValueError('Invalid environment variable name')
    environment = {}
    previous_env = scopes['user-config']/'tlal-os/restored-environment.env'
    if previous_env.is_file():
        # Retain credentials from an earlier restore even if this shell has not
        # sourced them. Parse assignments as quoted data; never run the file.
        for assignment in shlex.split(previous_env.read_text(), comments=True, posix=True):
            key, separator, value = assignment.partition('=')
            if not separator or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key):
                raise ValueError('Restored environment file must contain plain quoted assignments')
            environment[key] = value
    environment.update({key: os.environ[key] for key in sorted(names) if key in os.environ})
    payloads['environment.json'] = json.dumps(environment).encode()
    if args.vscode:
        payloads['editor.json'] = json.dumps(editor_exchange(args, scopes['editor-user'])).encode()
    browsers = {}
    for index, origin in enumerate(args.browser_origin):
        key = 'browser/'+str(index)+'.json'
        browsers[key] = origin.rstrip('/')
        payloads[key] = json.dumps(browser_exchange(args, origin)).encode()
    if sum(map(len, payloads.values())) > LIMIT:
        raise ValueError('Archive exceeds total size limit')
    manifest = {'format': FORMAT, 'scopes': {name: str(path) for name, path in scopes.items()},
                'files': [{'member': key, 'size': len(value), 'sha256': hashlib.sha256(value).hexdigest(),
                           'ownerExecutable': key.startswith('files/') and bool(files[(key.split('/')[1], '/'.join(key.split('/')[2:]))].stat().st_mode & 0o100)} for key, value in payloads.items()],
                'coverage': {'filesystemFiles': len(files), 'environmentVariables': len(environment),
                             'editorSecretStorage': args.vscode, 'browserOrigins': browsers,
                             'note': 'Unrequested browser origins/editor SecretStorage are not captured; projects, caches and unrelated applications are excluded.'}}
    target = args.archive.absolute()
    if target.resolve().is_relative_to(ROOT.resolve()) or target.resolve().is_relative_to(args.root.resolve()):
        raise ValueError('Store secret archives outside the served repository/workspace')
    if target.exists():
        raise ValueError('Archive destination already exists')
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as output, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json', json.dumps(manifest, indent=2))
            for key, value in payloads.items():
                archive.writestr(key, value)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    print(json.dumps({'archive': str(target), 'coverage': manifest['coverage'], 'containsSecrets': True, 'encrypted': False}))


def read_archive(path):
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
        if len(infos) > 20000 or len({info.filename for info in infos}) != len(infos) or sum(info.file_size for info in infos) > LIMIT:
            raise ValueError('Duplicate entries or archive size limit exceeded')
        for info in infos:
            name = PurePosixPath(info.filename)
            if name.is_absolute() or '..' in name.parts or any(':' in part for part in name.parts) or name.as_posix() != info.filename or '\\' in info.filename or info.is_dir() or stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError('Unsafe archive member')
        manifest = json.loads(archive.read('manifest.json'))
        if not isinstance(manifest, dict) or manifest.get('format') != FORMAT or not isinstance(manifest.get('files'), list):
            raise ValueError('Unsupported configuration archive')
        entries = manifest['files']
        if len({e['member'] for e in entries}) != len(entries) or {e['member'] for e in entries} | {'manifest.json'} != {i.filename for i in infos}:
            raise ValueError('Archive manifest mismatch')
        payloads = {}
        for entry in entries:
            raw = archive.read(entry['member'])
            if len(raw) != entry['size'] or hashlib.sha256(raw).hexdigest() != entry['sha256']:
                raise ValueError('Configuration integrity mismatch')
            payloads[entry['member']] = raw
        coverage = manifest.get('coverage', {})
        if not isinstance(coverage, dict):
            raise ValueError('Invalid archive coverage')
        browsers = coverage.get('browserOrigins', {})
        if not isinstance(browsers, dict) or any(not re.fullmatch(r'browser/[0-9]+\.json', key) or key not in payloads for key in browsers):
            raise ValueError('Invalid browser coverage')
        if 'environment.json' not in payloads or any(not (key.startswith('files/') or key in {'environment.json','editor.json'} or key in browsers) for key in payloads):
            raise ValueError('Unknown archive payload')
        return manifest, payloads


def restore(args, inventory):
    manifest, payloads = read_archive(args.archive)
    scopes, _ = discover(args, inventory)
    explicit_scopes = set()
    for value in args.map:
        key, separator, raw = value.partition('=')
        if not separator or not NAME.fullmatch(key):
            raise ValueError('Use --map SCOPE=/target-directory')
        scopes[key] = Path(raw).expanduser().absolute()
        explicit_scopes.add(key)
    writes, modes = {}, {}
    entries = {entry['member']: entry for entry in manifest['files']}
    for key, raw in payloads.items():
        if not key.startswith('files/'):
            continue
        parts = PurePosixPath(key).parts
        if len(parts) < 3 or parts[1] not in scopes:
            raise ValueError('Missing destination scope; supply --map '+(parts[1] if len(parts)>1 else '?')+'=/directory')
        base, relative = scopes[parts[1]], Path(*parts[2:])
        scope, name = parts[1], relative.as_posix()
        patterns = (inventory['workspacePatterns'] if scope == 'repo' or scope.startswith('workspace-') else
                    inventory['configPatterns'] if scope == 'user-config' else
                    inventory['localDataPatterns'] if scope == 'user-local' else
                    inventory['desktopPatterns'] if scope == 'desktop' else
                    inventory['editorPatterns'] if scope == 'editor-user' else
                    inventory['huggingfacePatterns'] if scope == 'huggingface' else
                    ['*/'+value for value in inventory['stateLibraries']] if scope == 'provider-state' else
                    inventory['stateLibraries'] if scope.startswith('server-') else [])
        if scope not in explicit_scopes and not scope.startswith('extra-'):
            if scope in args._file_destinations:
                permitted = name == args._file_destinations[scope]
            else:
                permitted = any((fnmatch.fnmatchcase(name, pattern) or fnmatch.fnmatchcase(name, pattern.replace('**/',''))) for pattern in patterns)
            if not permitted:
                raise ValueError('Archive member is outside the maintained configuration inventory')
        destination = base/relative
        if not destination.resolve().is_relative_to(base.resolve()):
            raise ValueError('Restore destination escapes its scope')
        if any(p.is_symlink() for p in [base, *relative_parents(base, relative), destination]):
            raise ValueError('Restore destination contains a symlink')
        if destination in writes:
            raise ValueError('Overlapping restore destinations')
        if destination.is_dir() or any(Path(str(destination)+suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
            raise ValueError('Stop hosts/editors and checkpoint configuration databases before restoring')
        writes[destination] = raw
        modes[destination] = 0o700 if entries[key].get('ownerExecutable') is True else 0o600
    environment = json.loads(payloads['environment.json'])
    if not isinstance(environment, dict) or any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key) or not isinstance(value, str) or '\0' in value for key, value in environment.items()):
        raise ValueError('Invalid archived environment')
    env_path = scopes['user-config']/'tlal-os/restored-environment.env'
    writes[env_path] = ('# Explicitly source this private file to activate restored variables.\n'+''.join(key+'='+shlex.quote(value)+'\n' for key, value in sorted(environment.items()))).encode()
    for path in writes:
        if any(parent.is_symlink() for parent in [path, *path.parents]):
            raise ValueError('Restore destination contains a symlink')
    if any(path.exists() for path in writes) and not args.overwrite and not args.dry_run:
        raise ValueError('Existing configuration would be replaced; review with inspect then use --overwrite')
    browsers = manifest['coverage']['browserOrigins']
    if args.dry_run:
        print(json.dumps({'files': len(writes), 'editor': 'editor.json' in payloads, 'browserOrigins': list(browsers.values()), 'dryRun': True}))
        return
    if 'editor.json' in payloads and not args.vscode:
        raise ValueError('Archive has editor SecretStorage; use --vscode to restore it')
    if browsers and len(args.browser_origin) != len(browsers):
        raise ValueError('Supply one --browser-origin per archived origin (in archive order)')
    # Validate all bytes/destinations first; retain originals for exception rollback.
    previous = {path: (path.read_bytes(), stat.S_IMODE(path.stat().st_mode)) if path.exists() else None for path in writes}
    changed = []
    try:
        for path, raw in writes.items():
            private_write(path, raw)
            path.chmod(modes.get(path, 0o600))
            changed.append(path)
        if 'editor.json' in payloads:
            editor_exchange(args, scopes['editor-user'], json.loads(payloads['editor.json']))
        for key, origin in zip(browsers, args.browser_origin):
            browser_exchange(args, origin, json.loads(payloads[key]))
    except BaseException:
        for path in reversed(changed):
            if previous[path] is None:
                path.unlink(missing_ok=True)
            else:
                private_write(path, previous[path][0])
                path.chmod(previous[path][1])
        raise
    print(json.dumps({'restoredFiles': len(writes), 'environmentFile': str(env_path), 'editor': args.vscode, 'browserOrigins': len(browsers)}))


def source_digests():
    pattern = re.compile(r'localStorage|indexedDB\.open|context\.(?:secrets|globalState|workspaceState)|getConfiguration\(|os\.environ|os\.getenv|process\.env|env::var|app_local_data_dir|add_argument\(|self\.state/|config_path\(|write_text\(|write_bytes\(|writeFile|sqlite3\.connect|fs::write|json\.dump|Path\.home')
    files = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=ROOT).decode().split('\0')
    result = {}
    result['codingagentlib/vscode/package.json'] = hashlib.sha256((ROOT/'codingagentlib/vscode/package.json').read_bytes()).hexdigest()
    for name in sorted(set(files)):
        path = ROOT/name
        if not name or path.suffix not in {'.js', '.cjs', '.py', '.rs', '.html'} or any(part in {'node_modules', 'examples', 'test', 'tests', 'qualification', 'assets', 'skill_sources', 'snapshots', '.codingagentlib-rust'} for part in path.relative_to(ROOT).parts) or re.search(r'test|fixture', path.name) or name.startswith(('scripts/verify-', 'scripts/test_', 'scripts/generate_', 'scripts/benchmark-')) or not path.is_file():
            continue
        lines = [line.strip() for line in path.read_text(errors='replace').splitlines() if pattern.search(line)]
        if lines:
            result[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['collect', 'backup', 'restore', 'inspect', 'list', 'check-inventory', 'refresh-inventory'])
    parser.add_argument('archive', nargs='?', type=Path)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--home', type=Path, default=Path.home())
    parser.add_argument('--workspace', type=Path, action='append', default=[])
    for flag in ('config', 'search-config', 'server-config', 'model-hosting-config', 'desktop-dir', 'vscode-user-dir', 'skills-db', 'hf-home'):
        parser.add_argument('--'+flag, type=Path)
    for flag in ('include', 'map', 'env', 'browser-origin'):
        parser.add_argument('--'+flag, action='append', default=[])
    parser.add_argument('--vscode', action='store_true', help='Exchange settings/state/API keys with the running RabbitHole extension')
    parser.add_argument('--code', default='code')
    parser.add_argument('--vscode-profile')
    parser.add_argument('--bridge-timeout', type=int, default=120)
    parser.add_argument('--no-open', action='store_true', help='Print browser helper URL instead of opening it')
    parser.add_argument('--overwrite', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    inventory = document(INVENTORY)
    try:
        if args.action in {'check-inventory', 'refresh-inventory'}:
            actual = source_digests()
            if args.action == 'refresh-inventory':
                inventory['sourceDigests'] = actual
                INVENTORY.write_text(json.dumps(inventory, indent=2)+'\n')
            elif inventory['sourceDigests'] != actual:
                changed = sorted(name for name in set(actual) | set(inventory['sourceDigests']) if actual.get(name) != inventory['sourceDigests'].get(name))
                raise ValueError('Review configmanager inventory/bridges for: '+', '.join(changed))
            print('Configuration inventory checked: '+str(len(actual))+' sources')
        elif args.action == 'list':
            scopes, files = discover(args, inventory)
            print(json.dumps({'scopes': {name: str(path) for name, path in scopes.items()}, 'files': [scope+'/'+relative for scope, relative in files]}, indent=2))
        else:
            if args.archive is None:
                parser.error('Archive ZIP path required')
            if args.action in {'collect', 'backup'}:
                collect(args, inventory)
            elif args.action == 'inspect':
                manifest, _ = read_archive(args.archive)
                print(json.dumps({'format': manifest['format'], 'coverage': manifest['coverage'], 'scopes': manifest['scopes'], 'members': [entry['member'] for entry in manifest['files']]}, indent=2))
            else:
                restore(args, inventory)
    except (ValueError, OSError, sqlite3.Error, zipfile.BadZipFile, KeyError, TypeError, subprocess.SubprocessError) as error:
        # Never echo untrusted values/exception details containing credentials.
        print('Configuration operation failed: '+(str(error) if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
