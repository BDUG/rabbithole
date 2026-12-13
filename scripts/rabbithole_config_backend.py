"""Private stdio bridge for the standalone native configuration wizard.

One JSON request on stdin, one JSON reply on stdout. Never pass keys in argv.
Existing relay storage and editor exchange remain the configuration owners.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import re
import shlex
import signal
import shutil
import secrets
import sys
import tempfile
import time
import urllib.error
import urllib.request
import subprocess
from urllib.parse import urlsplit
import base64

import configrabbithole as legacy
from server import relay_config
from server.relay import NoRedirect

STATE_DIR = Path(os.environ.get('XDG_STATE_HOME', str(Path.home()/'.local/state'))) / 'tlal-os/rabbithole-config'
CONFIG_DIR = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home()/'.config'))) / 'tlal-os/surrealdb'
PROFILE_DIR = legacy.ROOT / 'profiles'
PROFILE_FORMAT = 'rabbithole-runtime-profile/v1'
PROFILE_ID = re.compile(r'^[a-z0-9][a-z0-9-]{0,62}$')
AGENT_CONFIGURATION_PROFILE_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$')
PROFILE_NAME = re.compile(r'^[A-Za-z][A-Za-z0-9_]{0,62}$')
PROFILE_PROGRAMS = {'vscode'}
PROFILE_SERVICES = {'relay', 'local', 'surrealdb'}
RESOURCE_PROFILE_FORMAT = 'rabbithole-resource-profile/v1'
AGENT_CONFIGURATION_PROFILE_FORMAT = 'rabbithole-agent-profile/v1'
RECIPE_FORMAT = 'rabbithole-profile-recipe/v1'
RECIPE_MCP_SERVERS = {'suite-code-hosting', 'suite-task-trackers'}
RECIPE_MCP_BUILD_MANIFESTS = {
    'suite-code-hosting': 'mcp-server/code-hosting/Cargo.toml',
    'suite-task-trackers': 'mcp-server/tracker/Cargo.toml',
}
SURREAL_IMAGE = 'surrealdb/surrealdb:v4.1.0'
SURREAL_ENDPOINT = 'http://127.0.0.1:8001'
SURREAL_NAMESPACE = 'main'
SURREAL_DATABASE = 'main'
SURREAL_CONTAINER = 'tlal-rabbithole-surrealdb'
SURREAL_SCHEMA = legacy.ROOT / 'profiles/surrealdb/schema.surql'


def private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.parent.is_symlink() or not path.parent.is_dir():
        raise ValueError('Private service data must be stored in a regular directory.')
    if os.name != 'nt':
        path.parent.chmod(0o700)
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


def _check_profile_file(path, max_size):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f'Cannot load profile {path.name}: it must be a regular file.')
    try:
        size = path.stat().st_size
    except OSError as error:
        raise ValueError(f'Cannot inspect profile {path.name}: {error}') from None
    if size > max_size:
        raise ValueError(f'Cannot load profile {path.name}: it exceeds the {max_size}-byte size limit.')


def load_runtime_profiles():
    profiles = []
    seen = set()
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    if PROFILE_DIR.is_symlink() or not PROFILE_DIR.is_dir():
        raise ValueError('Runtime profiles must be stored in a regular profiles directory at the repository root.')
    for path in sorted(PROFILE_DIR.glob('*.json')):
        _check_profile_file(path, 256 * 1024)
        try:
            profile = validate_runtime_profile(json.loads(path.read_text(encoding='utf-8')))
            if profile['id'] != path.stem or profile['id'] in seen:
                raise ValueError('Runtime profile IDs must be unique and match their file names.')
            seen.add(profile['id'])
            profiles.append(profile)
        except (OSError, UnicodeError, TypeError, ValueError) as error:
            raise ValueError(f'Cannot load runtime profile {path.name}: {error}') from None
    return profiles


def validate_runtime_profile(value):
    if not isinstance(value, dict) or set(value) != {'format', 'id', 'name', 'description', 'programs', 'services'}:
        raise ValueError('Runtime profile has an unsupported shape.')
    if (value.get('format') != PROFILE_FORMAT or not isinstance(value.get('id'), str)
            or not PROFILE_ID.fullmatch(value['id']) or not isinstance(value.get('name'), str)
            or not value['name'].strip() or len(value['name']) > 100
            or not isinstance(value.get('description'), str) or len(value['description']) > 500):
        raise ValueError('Runtime profile identity or text is invalid.')
    for field, allowed in (('programs', PROFILE_PROGRAMS), ('services', PROFILE_SERVICES)):
        entries = value.get(field)
        if not isinstance(entries, list) or len(entries) > len(allowed) or any(
                not isinstance(item, str) or item not in allowed for item in entries) or len(set(entries)) != len(entries):
            raise ValueError(f'Runtime profile {field} must select known, unique IDs.')
    if 'local' in value['services'] and 'relay' in value['services']:
        raise ValueError('A runtime profile cannot start Local Inference and a separate relay on the same port.')
    return value


def save_runtime_profile(value):
    profile = validate_runtime_profile(value)
    ensure_profile_root()
    destination = PROFILE_DIR/(profile['id']+'.json')
    if destination.is_symlink():
        raise ValueError('A runtime profile destination cannot be a symbolic link.')
    fd, temporary_name = tempfile.mkstemp(prefix='.'+profile['id']+'.', suffix='.tmp', dir=PROFILE_DIR)
    temporary = Path(temporary_name)
    try:
        if os.name != 'nt':
            os.fchmod(fd, 0o644)
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(profile, out, indent=2)
            out.write('\n')
            out.flush()
            os.fsync(out.fileno())
        if destination.is_symlink():
            raise ValueError('A runtime profile destination cannot be a symbolic link.')
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return profile


def delete_runtime_profile(profile_id):
    if not isinstance(profile_id, str) or not PROFILE_ID.fullmatch(profile_id):
        raise ValueError('Runtime profile ID is invalid.')
    path = PROFILE_DIR/(profile_id+'.json')
    if PROFILE_DIR.is_symlink() or not PROFILE_DIR.is_dir():
        raise ValueError('Runtime profiles must be stored in a regular profiles directory at the repository root.')
    if any(recipe['profiles']['runtime'] == profile_id for recipe in _read_profile_directory('recipes', validate_recipe)):
        raise ValueError('Delete or update recipes that reference this runtime profile first.')
    if path.is_symlink():
        raise ValueError('A runtime profile cannot be deleted through a symbolic link.')
    if not path.is_file():
        raise ValueError('The selected runtime profile no longer exists as a regular file. Refresh the profile list and try again.')
    path.unlink()


def ensure_profile_root():
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    if PROFILE_DIR.is_symlink() or not PROFILE_DIR.is_dir():
        raise ValueError('Profiles must be stored in a regular repository-root profiles directory.')


def _read_profile_directory(name, validate):
    ensure_profile_root()
    directory = PROFILE_DIR/name
    directory.mkdir(parents=True, exist_ok=True)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError(f'{name} must be a regular directory under profiles/.')
    values = []
    seen_ids = {}
    for path in sorted(directory.glob('*.json')):
        _check_profile_file(path, 12 * 1024 * 1024)
        try:
            value = validate(json.loads(path.read_text(encoding='utf-8')))
            if value['id'] != path.stem and path.stem not in {value['id']+'.resource-profile', value['id']+'.agent-profile', value['id']+'.recipe'}:
                raise ValueError('Profile IDs must match their file names.')
            folded_id = value['id'].casefold()
            if folded_id in seen_ids:
                raise ValueError(
                    f'{name} contains duplicate profile IDs ignoring letter case: '
                    f'{seen_ids[folded_id]} and {value["id"]}.'
                )
            seen_ids[folded_id] = value['id']
            values.append(value)
        except (OSError, UnicodeError, TypeError, ValueError) as error:
            raise ValueError(f'Cannot load profile {path.name}: {error}') from None
    return values


def _profile_file_path(directory, profile_id, suffix):
    current_path = directory/(profile_id+suffix)
    legacy_path = directory/(profile_id+'.json')
    if current_path.exists() or current_path.is_symlink():
        return current_path
    if legacy_path.exists() or legacy_path.is_symlink():
        return legacy_path
    return current_path


def validate_resource_profile(value):
    if (
            not isinstance(value, dict)
            or set(value) != {'format', 'id', 'name', 'skills', 'agents', 'workflows'}
            or value.get('format') != RESOURCE_PROFILE_FORMAT):
        raise ValueError('Resource profile has an unsupported shape.')
    if (
            not isinstance(value.get('id'), str)
            or not PROFILE_ID.fullmatch(value['id'])
            or not isinstance(value.get('name'), str)
            or not value['name'].strip()
            or len(value['name']) > 120):
        raise ValueError('Resource profile name is invalid.')
    for kind, limit in (('skills', 50), ('agents', 30), ('workflows', 50)):
        items = value.get(kind)
        if not isinstance(items, list) or len(items) > limit:
            raise ValueError(f'Resource profile {kind} exceeds its supported size.')
        seen = set()
        for item in items:
            if not isinstance(item, dict) or set(item) != {'id', 'description', 'content'}:
                raise ValueError('Resource profile entry has an unsupported shape.')
            ident, description, content = item['id'], item['description'], item['content']
            if (
                    not isinstance(ident, str)
                    or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,99}', ident)
                    or ident.lower() in seen):
                raise ValueError('Resource profile contains an invalid or duplicate ID.')
            seen.add(ident.lower())
            if (
                    not isinstance(description, str)
                    or len(description) > 1000
                    or not isinstance(content, str)
                    or not content.strip()
                    or len(content.encode('utf-8')) > 64*1024):
                raise ValueError('Resource profile entry content is invalid or too large.')
    return value


def validate_agent_configuration_profile(value):
    if not isinstance(value, dict) or value.get('format') != AGENT_CONFIGURATION_PROFILE_FORMAT:
        raise ValueError('Agent Configuration profile format is invalid.')
    if (
            not isinstance(value.get('id'), str)
            or not AGENT_CONFIGURATION_PROFILE_ID.fullmatch(value['id'])
            or not isinstance(value.get('name'), str)
            or not value['name'].strip()
            or len(value['name']) > 120):
        raise ValueError('Agent Configuration profile identity is invalid.')
    resources = value.get('resources', {})
    if not isinstance(resources, dict) or set(resources)-{'skills', 'workflows', 'agents', 'tools'}:
        raise ValueError('Agent Configuration profile resource references are invalid.')
    for kind, limit in (('skills', 8), ('workflows', 8), ('agents', 4), ('tools', 20)):
        entries = resources.get(kind, [])
        if (
                not isinstance(entries, list)
                or len(entries) > limit
                or any(not isinstance(item, str) or not item.strip() or len(item) > 200 for item in entries)
                or len({item.lower() for item in entries}) != len(entries)):
            raise ValueError(f'Agent Configuration profile {kind} must contain at most {limit} IDs.')
    defaults = value.get('runDefaults', {})
    if (
            not isinstance(defaults, dict)
            or set(defaults)-{'allowEdits', 'allowCommands'}
            or any(not isinstance(item, bool) for item in defaults.values())):
        raise ValueError('Agent Configuration profile run defaults are invalid.')
    storage = value.get('worktreeManagement', {})
    if (
            not isinstance(storage, dict)
            or set(storage)-{'backend'}
            or storage.get('backend', 'inherit') not in {'inherit', 'local', 'database'}):
        raise ValueError('Agent Configuration profile worktree storage is invalid.')
    if len(json.dumps(value, ensure_ascii=False).encode('utf-8')) > 256*1024:
        raise ValueError('Agent Configuration profile exceeds 256 KiB.')
    return value


def validate_recipe(value):
    required = {'format', 'id', 'name', 'description', 'profiles'}
    allowed = required | {'mcpServers'}
    if (
            not isinstance(value, dict)
            or not required <= set(value)
            or set(value) - allowed
            or value.get('format') != RECIPE_FORMAT):
        raise ValueError('Recipe has an unsupported shape.')
    if (
            not isinstance(value.get('id'), str)
            or not PROFILE_ID.fullmatch(value['id'])
            or not isinstance(value.get('name'), str)
            or not value['name'].strip()
            or len(value['name']) > 120
            or not isinstance(value.get('description'), str)):
        raise ValueError('Recipe identity or text is invalid.')
    profiles = value.get('profiles')
    if not isinstance(profiles, dict) or set(profiles) != {'resource', 'workflow', 'agentConfiguration', 'runtime'}:
        raise ValueError('Recipe must reference one resource, workflow, Agent Configuration and runtime profile ID.')
    if (
            not isinstance(profiles['resource'], str)
            or not PROFILE_ID.fullmatch(profiles['resource'])
            or not isinstance(profiles['agentConfiguration'], str)
            or not AGENT_CONFIGURATION_PROFILE_ID.fullmatch(profiles['agentConfiguration'])
            or not isinstance(profiles['runtime'], str)
            or not PROFILE_ID.fullmatch(profiles['runtime'])
            or not isinstance(profiles['workflow'], str)
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,99}', profiles['workflow'])):
        raise ValueError('Recipe must reference one resource, workflow, Agent Configuration and runtime profile ID.')
    mcp_servers = value.get('mcpServers', [])
    if (
            not isinstance(mcp_servers, list)
            or len(mcp_servers) > len(RECIPE_MCP_SERVERS)
            or any(not isinstance(item, str) or item not in RECIPE_MCP_SERVERS for item in mcp_servers)
            or len(set(mcp_servers)) != len(mcp_servers)):
        raise ValueError('Recipe MCP servers must be unique host-defined server IDs.')
    return value


def load_profile_library():
    resources = _read_profile_directory('resources', validate_resource_profile)
    agents = _read_profile_directory('agent-configurations', validate_agent_configuration_profile)
    recipes = _read_profile_directory('recipes', validate_recipe)
    runtimes = load_runtime_profiles()
    resource_ids = {item.get('id', '') for item in resources}
    agent_ids = {item['id'] for item in agents}
    runtime_ids = {item['id'] for item in runtimes}
    for item in recipes:
        refs = item['profiles']
        resource = next((profile for profile in resources if profile['id'] == refs['resource']), None)
        workflow_ids = {workflow['id'] for workflow in resource['workflows']} if resource else set()
        if refs['resource'] not in resource_ids or refs['workflow'] not in workflow_ids or refs['agentConfiguration'] not in agent_ids or refs['runtime'] not in runtime_ids:
            raise ValueError(f"Recipe {item['id']} refers to a missing profile.")
    return {'resourceProfiles': resources, 'agentConfigurationProfiles': agents, 'systemProfiles': runtimes, 'recipes': recipes}


def save_managed_profile(kind, value):
    validator, directory = {'resource': (validate_resource_profile, 'resources'), 'agentConfiguration': (validate_agent_configuration_profile, 'agent-configurations')}[kind]
    profile = validator(value)
    ident = profile.get('id')
    id_pattern = PROFILE_ID if kind == 'resource' else AGENT_CONFIGURATION_PROFILE_ID
    if not isinstance(ident, str) or not id_pattern.fullmatch(ident):
        raise ValueError('Profile ID is invalid.')
    if kind == 'resource':
        workflow_ids = {workflow['id'] for workflow in profile['workflows']}
        for recipe in _read_profile_directory('recipes', validate_recipe):
            refs = recipe['profiles']
            if refs['resource'] == ident and refs['workflow'] not in workflow_ids:
                raise ValueError(f"Update or delete recipe {recipe['id']} before removing its selected workflow.")
    ensure_profile_root()
    folder = PROFILE_DIR/directory
    folder.mkdir(parents=True, exist_ok=True)
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError('Profile destination must be a regular directory.')
    suffix = '.resource-profile.json' if kind == 'resource' else '.agent-profile.json'
    destination = _profile_file_path(folder, ident, suffix)
    if destination.is_symlink():
        raise ValueError('A profile destination cannot be a symbolic link.')
    for existing in _read_profile_directory(directory, validator):
        if existing['id'].casefold() == ident.casefold() and existing['id'] != ident:
            raise ValueError(
                f'Profile ID {ident} differs only by letter case from existing ID {existing["id"]}.'
            )
    fd, temporary_name = tempfile.mkstemp(prefix='.'+ident+'.', suffix='.tmp', dir=folder)
    try:
        if os.name != 'nt':
            os.fchmod(fd, 0o644)
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(profile, out, ensure_ascii=False, indent=2)
            out.write('\n')
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary_name, destination)
    finally:
        Path(temporary_name).unlink(missing_ok=True)
    return profile


def save_recipe(value):
    recipe = validate_recipe(value)
    # Check every referenced ID against the validated library before saving.
    library = load_profile_library()
    refs = recipe['profiles']
    resource = next((item for item in library['resourceProfiles'] if item['id'] == refs['resource']), None)
    workflow_ids = {workflow['id'] for workflow in resource['workflows']} if resource else set()
    if resource is None or refs['workflow'] not in workflow_ids or refs['agentConfiguration'] not in {item['id'] for item in library['agentConfigurationProfiles']} or refs['runtime'] not in {item['id'] for item in library['systemProfiles']}:
        raise ValueError('Recipe references a missing profile.')
    for existing in library['recipes']:
        if existing['id'].casefold() == recipe['id'].casefold() and existing['id'] != recipe['id']:
            raise ValueError(
                f"Recipe ID {recipe['id']} differs only by letter case from existing ID {existing['id']}."
            )
    ensure_profile_root()
    folder = PROFILE_DIR/'recipes'
    folder.mkdir(parents=True, exist_ok=True)
    destination = _profile_file_path(folder, recipe['id'], '.recipe.json')
    if folder.is_symlink() or destination.is_symlink():
        raise ValueError('Recipe destination cannot be a symbolic link.')
    fd, temporary_name = tempfile.mkstemp(prefix='.'+recipe['id']+'.', suffix='.tmp', dir=folder)
    try:
        if os.name != 'nt': os.fchmod(fd, 0o644)
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(recipe, out, ensure_ascii=False, indent=2); out.write('\n'); out.flush(); os.fsync(out.fileno())
        os.replace(temporary_name, destination)
    finally:
        Path(temporary_name).unlink(missing_ok=True)
    return recipe


def load_surreal_credentials():
    path = CONFIG_DIR/'root.json'
    CONFIG_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    if CONFIG_DIR.is_symlink() or not CONFIG_DIR.is_dir():
        raise ValueError('SurrealDB credentials must be stored in a regular configuration directory.')
    if os.name != 'nt':
        CONFIG_DIR.chmod(0o700)
    if path.is_symlink():
        raise ValueError('SurrealDB credentials cannot be loaded from a symbolic link.')
    if path.is_file():
        if os.name != 'nt':
            path.chmod(0o600)
        try:
            value = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, UnicodeError, json.JSONDecodeError):
            raise ValueError('SurrealDB administrator credentials are unreadable.') from None
        if (not isinstance(value, dict) or value.get('username') != 'root'
                or not isinstance(value.get('password'), str) or len(value['password']) < 32):
            raise ValueError('SurrealDB administrator credentials have an invalid shape.')
        return value
    value = {'username': 'root', 'password': secrets.token_urlsafe(48)}
    private_json(path, value)
    return value


def docker_command():
    executable = shutil.which('docker')
    if not executable:
        raise ValueError('SurrealDB profile requires Docker. Install Docker and select its local default context.')
    if os.environ.get('DOCKER_HOST', '').startswith(('tcp://', 'http://', 'https://', 'ssh://')):
        raise ValueError('The SurrealDB profile starts a local loopback service and does not use a remote Docker host.')
    context = subprocess.run([executable, 'context', 'show'], capture_output=True, text=True, timeout=10, check=False)
    if context.returncode or context.stdout.strip() != 'default':
        raise ValueError('The SurrealDB profile requires Docker context "default" so its loopback endpoint and local volume stay on this machine.')
    return executable


def _docker_inspect(container_id):
    executable = shutil.which('docker')
    if not executable or not isinstance(container_id, str) or not re.fullmatch(r'[a-f0-9]{12,64}', container_id):
        return None
    result = subprocess.run([executable, 'inspect', '--format', '{{json .}}', container_id],
                            capture_output=True, text=True, timeout=10, check=False)
    if result.returncode:
        return None
    try:
        return json.loads(result.stdout)
    except (ValueError, TypeError):
        return None


def owned_surreal_container(record):
    if (not record or record.get('owner') != 'rabbithole-config'
            or record.get('kind') != 'surrealdb' or record.get('image') != SURREAL_IMAGE):
        return None
    info = _docker_inspect(record.get('containerId'))
    if not info or info.get('Id') != record.get('containerId'):
        return None
    config = info.get('Config') or {}
    labels = config.get('Labels') or {}
    if (labels.get('com.tlal.owner') != 'rabbithole-config'
            or labels.get('com.tlal.service') != 'surrealdb'
            or config.get('Image') != SURREAL_IMAGE):
        return None
    return info


def surreal_http(endpoint, path, *, username=None, password=None, body=None, timeout=5):
    headers = {'Accept': 'application/json'}
    raw = None
    if body is not None:
        raw = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if username is not None:
        credentials = base64.b64encode(f'{username}:{password}'.encode()).decode()
        headers['Authorization'] = 'Basic '+credentials
    request = urllib.request.Request(endpoint.rstrip('/')+path, data=raw, headers=headers,
                                     method='POST' if raw is not None else 'GET')
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(request, timeout=timeout) as response:
            data = response.read(2_000_001)
    except urllib.error.HTTPError as error:
        error.close()
        raise ValueError(f'SurrealDB returned HTTP {error.code}; inspect the service status and credentials.') from None
    except (urllib.error.URLError, TimeoutError):
        raise ValueError('Cannot reach local SurrealDB on 127.0.0.1:8001.') from None
    if len(data) > 2_000_000:
        raise ValueError('SurrealDB response exceeded the configuration bridge limit.')
    if not data:
        return None
    try:
        return json.loads(data)
    except (ValueError, UnicodeError):
        raise ValueError('SurrealDB returned an unreadable response.') from None


def surreal_sql(endpoint, namespace, database, query, *, username=None, password=None, token=None):
    headers = {'Accept': 'application/json', 'Content-Type': 'application/surrealql',
               'Surreal-NS': namespace, 'Surreal-DB': database}
    if token:
        headers['Authorization'] = 'Bearer '+token
    elif username is not None:
        credentials = base64.b64encode(f'{username}:{password}'.encode()).decode()
        headers['Authorization'] = 'Basic '+credentials
    request = urllib.request.Request(endpoint.rstrip('/')+'/sql', data=query.encode(), headers=headers, method='POST')
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(request, timeout=15) as response:
            data = response.read(2_000_001)
    except urllib.error.HTTPError as error:
        error.close()
        raise ValueError(f'SurrealDB schema/query request returned HTTP {error.code}.') from None
    except (urllib.error.URLError, TimeoutError):
        raise ValueError('Cannot reach SurrealDB on 127.0.0.1:8001.') from None
    if len(data) > 2_000_000:
        raise ValueError('SurrealDB response exceeded the configuration bridge limit.')
    try:
        response = json.loads(data)
    except (ValueError, UnicodeError):
        raise ValueError('SurrealDB returned an unreadable query response.') from None
    if not isinstance(response, list) or any(item.get('status') == 'ERR' for item in response if isinstance(item, dict)):
        raise ValueError('SurrealDB rejected the schema/query request; check the selected namespace, database and user permissions.')
    return response


def load_surreal_schema():
    schema_directory = PROFILE_DIR/'surrealdb'
    if (PROFILE_DIR.is_symlink() or schema_directory.is_symlink() or not schema_directory.is_dir()
            or SURREAL_SCHEMA.is_symlink() or not SURREAL_SCHEMA.is_file()
            or SURREAL_SCHEMA.stat().st_size > 256 * 1024):
        raise ValueError('SurrealDB schema must be a regular checked-in file under profiles/surrealdb/ no larger than 256 KiB.')
    try:
        return SURREAL_SCHEMA.read_text(encoding='utf-8')
    except (OSError, UnicodeError):
        raise ValueError('SurrealDB schema file is unreadable.') from None


def start_surrealdb(request):
    executable = docker_command()
    credentials = load_surreal_credentials()
    state_path = STATE_DIR/'surrealdb.json'
    previous = read_record('surrealdb')
    if previous and process_status(previous) != 'stopped':
        raise ValueError('SurrealDB is already running.')
    args = [executable, 'run', '--detach', '--rm', '--name', SURREAL_CONTAINER,
            '--label', 'com.tlal.owner=rabbithole-config', '--label', 'com.tlal.service=surrealdb',
            '--publish', '127.0.0.1:8001:8000', '--volume', 'tlal-rabbithole-surrealdb:/var/lib/surrealdb',
            '--env', 'SURREAL_USER', '--env', 'SURREAL_PASS', '--env', 'SURREAL_NAMESPACE', '--env', 'SURREAL_DATABASE',
            SURREAL_IMAGE, 'start', '--bind', '0.0.0.0:8000',
            'surrealkv:/var/lib/surrealdb/rabbithole.db']
    environment = {**os.environ, 'SURREAL_USER': credentials['username'], 'SURREAL_PASS': credentials['password'],
                   'SURREAL_NAMESPACE': SURREAL_NAMESPACE, 'SURREAL_DATABASE': SURREAL_DATABASE}
    result = subprocess.run(args, cwd=legacy.ROOT, env=environment, capture_output=True, text=True,
                            timeout=120, check=False)
    if result.returncode:
        message = result.stderr.strip().splitlines()[-1] if result.stderr.strip() else 'Docker could not start SurrealDB.'
        if 'port is already allocated' in message.lower() or 'address already in use' in message.lower():
            raise ValueError('Port 8001 is already occupied. SurrealDB did not adopt or stop the existing listener.')
        raise ValueError('Docker could not start SurrealDB. Check Docker access, image availability and its volume status.')
    container_id = result.stdout.strip()
    if not re.fullmatch(r'[a-f0-9]{12,64}', container_id):
        raise ValueError('Docker returned an invalid SurrealDB container identity.')
    record = {'owner': 'rabbithole-config', 'kind': 'surrealdb', 'containerId': container_id,
              'endpoint': SURREAL_ENDPOINT, 'image': SURREAL_IMAGE, 'started': time.time(),
              'profileId': request.get('profileId')}
    private_json(state_path, record)
    deadline = time.monotonic()+90
    while time.monotonic() < deadline:
        info = owned_surreal_container(record)
        if not info or (info.get('State') or {}).get('Status') not in {'running', 'restarting'}:
            state_path.unlink(missing_ok=True)
            raise ValueError('SurrealDB container exited during startup. Docker may have removed it; check Docker daemon, image and volume diagnostics.')
        try:
            surreal_http(SURREAL_ENDPOINT, '/health', timeout=2)
            schema = load_surreal_schema()
            surreal_sql(SURREAL_ENDPOINT, SURREAL_NAMESPACE, SURREAL_DATABASE, schema,
                        username=credentials['username'], password=credentials['password'])
            return {'status': 'running', 'service': 'surrealdb', 'kind': 'surrealdb',
                    'message': 'Authenticated SurrealDB is running; the shared workspace schema was deployed.'}
        except ValueError:
            time.sleep(.5)
    stop_owned(record)
    state_path.unlink(missing_ok=True)
    raise ValueError('SurrealDB did not become ready with the workspace schema before the startup deadline.')


def provision_surreal_user(request):
    username = request.get('username')
    password = request.get('password')
    if not isinstance(username, str) or not PROFILE_NAME.fullmatch(username) or username.lower() == 'root':
        raise ValueError('Choose a non-root SurrealDB user name starting with a letter and using only letters, digits or underscore.')
    if not isinstance(password, str) or len(password) < 16 or len(password) > 256:
        raise ValueError('Enter a SurrealDB user password with 16–256 characters.')
    record = read_record('surrealdb')
    if process_status(record) != 'running':
        raise ValueError('Start the SurrealDB service before creating a user token.')
    credentials = load_surreal_credentials()
    query = f'DEFINE USER IF NOT EXISTS {username} ON DATABASE PASSWORD {json.dumps(password)} ROLES EDITOR DURATION FOR TOKEN 30d;'
    surreal_sql(SURREAL_ENDPOINT, SURREAL_NAMESPACE, SURREAL_DATABASE, query,
                username=credentials['username'], password=credentials['password'])
    try:
        result = surreal_http(SURREAL_ENDPOINT, '/signin', body={
            'NS': SURREAL_NAMESPACE, 'DB': SURREAL_DATABASE, 'user': username, 'pass': password,
        }, timeout=10)
    except ValueError as error:
        if 'HTTP 401' in str(error):
            raise ValueError('That database username already has a different password. Use its current password or choose a new username.') from None
        raise
    token = result.get('token') if isinstance(result, dict) else None
    if not isinstance(token, str) or not token:
        raise ValueError('SurrealDB created the user but did not return a session token.')
    return {'apiToken': token, 'message': 'A user-scoped SurrealDB token valid for 30 days was created. Copy it into that user’s VS Code SecretStorage.'}


def read_record(name):
    if STATE_DIR.is_symlink():
        raise ValueError('Private service state directory cannot be a symbolic link.')
    path = STATE_DIR/(name+'.json')
    try:
        if path.is_symlink():
            raise ValueError('Private service state cannot be a symbolic link.')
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
    if record and record.get('kind') == 'surrealdb':
        return owned_surreal_container(record) is not None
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
    if record and record.get('kind') == 'surrealdb':
        info = owned_surreal_container(record)
        if not info or (info.get('State') or {}).get('Status') not in {'running', 'restarting'}:
            return 'stopped'
        try:
            surreal_http(record.get('endpoint', SURREAL_ENDPOINT), '/health', timeout=2)
            return 'running'
        except ValueError:
            return 'starting'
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
    if record and record.get('kind') == 'surrealdb':
        executable = docker_command()
        info = _docker_inspect(record.get('containerId'))
        if not info:
            return 'stopped'
        if owned_surreal_container(record) is None:
            raise ValueError('The recorded SurrealDB container identity does not match the owned service; it was retained.')
        result = subprocess.run([executable, 'stop', record['containerId']], capture_output=True,
                                text=True, timeout=30, check=False)
        if result.returncode and owned_process(record):
            raise ValueError('Docker could not stop the verified SurrealDB container; inspect Docker status.')
        return 'stopped'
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
    if kind == 'surrealdb':
        return start_surrealdb(request)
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
              'modelId':'local-lfm3-17b' if kind == 'local' else None, 'started':time.time(),
              'profileId':request.get('profileId')}
    record['processStartTicks'] = _process_start_ticks(process.pid)
    private_json(path, record)
    if process.poll() is not None:
        path.unlink(missing_ok=True)
        raise ValueError(f'{kind.title()} exited during startup; inspect {log}')
    return {'status':'starting', 'pid':process.pid, 'message':f'{kind.title()} started as an independent process. Status is checked in this tab.'}


def managed_service(action, kind, request, config, hosting):
    if kind not in {'relay', 'local', 'surrealdb'}:
        raise ValueError('Choose relay, local inference or SurrealDB.')
    path = STATE_DIR/(kind+'.json')
    record = read_record(kind)
    if action == 'start':
        response = start_service(kind, request, config, hosting)
        response['kind'] = kind
        response['service'] = kind
        return response
    if action == 'status':
        status = process_status(record)
        if kind == 'surrealdb':
            return {'status': status, 'kind': kind, 'service': kind,
                    'pid': None}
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


def start_runtime_program(program_id, request):
    if program_id != 'vscode':
        raise ValueError('Runtime profile selected an unsupported program.')
    configured = request.get('code') or 'code'
    executable = shutil.which(configured)
    if not executable and Path(configured).is_file() and os.access(configured, os.X_OK):
        executable = str(Path(configured).resolve())
    if not executable:
        raise ValueError('VS Code could not be found. Set its executable in Save & editor before starting this profile.')
    workspace = str(Path(request.get('workspace') or legacy.ROOT).expanduser().resolve())
    subprocess.Popen([executable, workspace], cwd=legacy.ROOT, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     start_new_session=os.name != 'nt',
                     creationflags=getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) if os.name == 'nt' else 0)
    return 'vscode'


def start_runtime_profile(profile_id, request, config, hosting):
    if not isinstance(profile_id, str) or not PROFILE_ID.fullmatch(profile_id):
        raise ValueError('Runtime profile ID is invalid.')
    profile = next((item for item in load_runtime_profiles() if item['id'] == profile_id), None)
    if not profile:
        raise ValueError('The selected runtime profile is missing. Reload profiles before starting it.')
    new_services, messages, failures, services_ready = [], [], [], []
    services_to_start = []
    for service in profile['services']:
        current = read_record(service)
        current_status = process_status(current) if current else 'stopped'
        if current and current_status != 'stopped':
            messages.append(f'{service} was already running and remains under its existing owner.')
            if current_status == 'running':
                services_ready.append(service)
        else:
            services_to_start.append(service)
    if services_to_start:
        with ThreadPoolExecutor(max_workers=len(services_to_start)) as pool:
            futures = {}
            for service in services_to_start:
                scoped_request = {**request, 'profileId': profile_id}
                futures[pool.submit(managed_service, 'start', service, scoped_request, config, hosting)] = service
            for future in as_completed(futures):
                service = futures[future]
                try:
                    result = future.result()
                    new_services.append(service)
                    messages.append(result.get('message', f'{service} started.'))
                    if result.get('status') == 'running':
                        services_ready.append(service)
                except Exception as error:
                    failures.append(f'{service}: {error}')
    if failures:
        for service in reversed(new_services):
            try:
                managed_service('stop', service, request, config, hosting)
            except Exception:
                pass
        raise ValueError('Runtime profile startup failed. Newly started services were asked to stop. ' + '; '.join(failures))
    started_programs = []
    try:
        for program_id in profile['programs']:
            started_programs.append(start_runtime_program(program_id, request))
    except Exception as error:
        raise ValueError(f"Services for '{profile['name']}' started, but its program did not: {error}") from None
    messages.extend(f'Program {program_id} opened.' for program_id in started_programs)
    if not messages:
        messages.append('The selected profile has no programs or services to start.')
    return {'profileId': profile_id, 'message': '\n'.join(messages),
            'servicesRequested': list(profile['services']), 'servicesStarted': new_services,
            'servicesReady': services_ready, 'programsStarted': started_programs}


def stop_runtime_profile(profile_id, config, hosting):
    if not isinstance(profile_id, str) or not PROFILE_ID.fullmatch(profile_id):
        raise ValueError('Runtime profile ID is invalid.')
    stopped = []
    retained = []
    for service in sorted(PROFILE_SERVICES):
        record = read_record(service)
        if not record or record.get('profileId') != profile_id:
            continue
        managed_service('stop', service, {'profileId': profile_id}, config, hosting)
        stopped.append(service)
    detail = ('Stopped: '+', '.join(stopped)+'.') if stopped else 'No services owned by this profile were running.'
    return {'profileId': profile_id, 'message': detail, 'servicesStopped': stopped}


def archive_operation(request):
    action = request.get('archiveAction')
    archive = Path(request.get('archivePath') or '').expanduser().absolute()
    if archive.suffix.lower() not in {'.zip', '.rho', '.age'}:
        raise ValueError('Choose an archive ending in .zip, .rho, or .age')
    command = [sys.executable, str(legacy.ROOT/'scripts/configmanager.py'), action, str(archive),
               '--root', str(Path(request.get('workspace') or legacy.ROOT).expanduser().absolute())]
    if action == 'collect':
        recipient = str(request.get('ageRecipient') or '').strip()
        if recipient:
            command += ['--age-recipient', recipient]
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
    elif action in {'restore', 'inspect'}:
        identity = str(request.get('ageIdentity') or '').strip()
        if identity:
            command += ['--age-identity', identity]
    if action == 'restore':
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
    elif action not in {'inspect', 'collect'}:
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
    if action == 'profiles-list':
        return load_profile_library()
    if action == 'profile-save':
        profile = save_runtime_profile(request.get('systemProfile'))
        return {'systemProfile': profile, 'systemProfiles': load_runtime_profiles(), 'message': 'Runtime profile saved under the repository root profiles/ folder.'}
    if action == 'profile-delete':
        delete_runtime_profile(request.get('profileId'))
        return {'systemProfiles': load_runtime_profiles(), 'message': 'Runtime profile removed.'}
    if action == 'managed-profile-save':
        kind = request.get('profileKind')
        profile = save_managed_profile(kind, request.get('profileDocument'))
        return {'profile': profile, **load_profile_library(), 'message': 'Profile saved under profiles/.'}
    if action == 'managed-profile-delete':
        kind, profile_id = request.get('profileKind'), request.get('profileId')
        directory, suffix = {'resource': ('resources', '.resource-profile.json'), 'agentConfiguration': ('agent-configurations', '.agent-profile.json')}[kind]
        id_pattern = PROFILE_ID if kind == 'resource' else AGENT_CONFIGURATION_PROFILE_ID
        if not isinstance(profile_id, str) or not id_pattern.fullmatch(profile_id):
            raise ValueError('Profile ID is invalid.')
        field = 'resource' if kind == 'resource' else 'agentConfiguration'
        if any(recipe['profiles'][field] == profile_id for recipe in _read_profile_directory('recipes', validate_recipe)):
            raise ValueError('Delete or update recipes that reference this profile first.')
        ensure_profile_root()
        folder = PROFILE_DIR/directory
        folder.mkdir(parents=True, exist_ok=True)
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError('Profiles must be stored in a regular directory under profiles/.')
        path = _profile_file_path(folder, profile_id, suffix)
        if path.is_symlink():
            raise ValueError('A profile cannot be deleted through a symbolic link.')
        if not path.is_file():
            raise ValueError('The selected profile no longer exists as a regular file. Refresh the profile list and try again.')
        path.unlink()
        return {**load_profile_library(), 'message': 'Profile removed.'}
    if action == 'recipe-save':
        recipe = save_recipe(request.get('recipeDocument'))
        return {'recipe': recipe, **load_profile_library(), 'message': 'Recipe saved under profiles/recipes/.'}
    if action == 'recipe-mcp-start':
        recipe_id = request.get('profileId')
        if not isinstance(recipe_id, str) or not PROFILE_ID.fullmatch(recipe_id):
            raise ValueError('Recipe ID is invalid.')
        recipe = next((item for item in load_profile_library()['recipes'] if item['id'] == recipe_id), None)
        if not recipe:
            raise ValueError('The selected recipe no longer exists. Refresh the profile library and try again.')
        server_ids = recipe.get('mcpServers', [])
        if not server_ids:
            return {'message': 'This recipe does not select MCP servers.'}
        args = argparse.Namespace(code=request.get('code') or 'code', vscode_profile=request.get('editorProfile') or None,
                                  bridge_timeout=120)
        user_dir = Path(request['editorUser']).expanduser() if request.get('editorUser') else legacy.cm.editor_user(Path.home())
        result = legacy.cm.editor_exchange(args, user_dir, {
            'serverIds': server_ids,
            'projectRoot': str(legacy.ROOT),
        }, action='mcp-start')
        if not isinstance(result, dict):
            raise ValueError('The VS Code MCP bridge returned an invalid response.')
        if result.get('status') == 'cancelled':
            return {'message': 'Starting recipe MCP servers was cancelled.'}
        if result.get('status') == 'build-required':
            missing = result.get('missing', [])
            if not isinstance(missing, list) or not missing or any(not isinstance(item, dict) or item.get('id') not in server_ids for item in missing):
                raise ValueError('The VS Code MCP bridge returned an invalid build requirement.')
            commands = '\n'.join('cargo build --release --locked --manifest-path '+RECIPE_MCP_BUILD_MANIFESTS[item['id']] for item in missing)
            raise ValueError('Build the selected first-party MCP server before starting it:\n'+commands)
        if result.get('status') != 'ready' or not isinstance(result.get('servers'), list):
            raise ValueError('The selected recipe MCP servers could not be connected. Check VS Code Output → RabbitHole.')
        names = [item.get('name') for item in result['servers'] if isinstance(item, dict) and item.get('id') in server_ids and isinstance(item.get('name'), str)]
        if len(names) != len(server_ids):
            raise ValueError('The VS Code MCP bridge returned an incomplete server list.')
        return {'message': 'Connected and discovered tools for: '+', '.join(names)+'. Stdio server processes are launched by the extension for discovery and tool calls.'}
    if action == 'recipe-delete':
        recipe_id = request.get('profileId')
        if not isinstance(recipe_id, str) or not PROFILE_ID.fullmatch(recipe_id):
            raise ValueError('Recipe ID is invalid.')
        ensure_profile_root()
        folder = PROFILE_DIR/'recipes'
        folder.mkdir(parents=True, exist_ok=True)
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError('Recipes must be stored in a regular directory under profiles/.')
        path = _profile_file_path(folder, recipe_id, '.recipe.json')
        if path.is_symlink():
            raise ValueError('Recipe cannot be deleted through a symbolic link.')
        if not path.is_file():
            raise ValueError('The selected recipe no longer exists as a regular file. Refresh the recipe list and try again.')
        path.unlink()
        return {**load_profile_library(), 'message': 'Recipe removed.'}
    if action == 'profile-start':
        return start_runtime_profile(request.get('profileId'), request, config, hosting)
    if action == 'profile-stop':
        return stop_runtime_profile(request.get('profileId'), config, hosting)
    if action == 'surrealdb-provision-user':
        return provision_surreal_user(request)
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
                    systemProfiles=load_runtime_profiles(), message=message)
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
