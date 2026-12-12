"""Private configuration for the separately hosted remote control service."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from urllib.parse import urlsplit


_IDENTIFIER = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$')
_IMAGE = re.compile(r'^(?:[^\s]+@sha256:[0-9a-f]{64}|sha256:[0-9a-f]{64})$')


@dataclass(frozen=True)
class Workspace:
    id: str
    name: str
    path: Path


@dataclass(frozen=True)
class RemoteConfig:
    data_dir: Path
    database: Path
    sandbox_image: str
    workspaces: dict[str, Workspace]
    origin: str
    bootstrap_token: str
    model_endpoint: str
    model_id: str
    model_api_key: str
    docker: str
    host: str = '127.0.0.1'
    port: int = 8091
    memory_mb: int = 2048
    cpus: float = 2.0
    pids_limit: int = 256
    max_workers: int = 2

    @classmethod
    def load(cls, path, *, environ=None, host=None, port=None):
        env = os.environ if environ is None else environ
        config_path = Path(path).expanduser().absolute()
        if any(part.is_symlink() for part in (config_path, *config_path.parents)):
            raise ValueError('Remote control config cannot be a symlink')
        try:
            source = json.loads(config_path.read_text(encoding='utf-8'))
        except (OSError, UnicodeError, json.JSONDecodeError) as error:
            raise ValueError('Remote control config is unavailable or invalid JSON') from error
        if not isinstance(source, dict):
            raise ValueError('Remote control config must be a JSON object')
        raw_data = source.get('dataDir')
        if not isinstance(raw_data, str) or not Path(raw_data).is_absolute():
            raise ValueError('Configure dataDir as an absolute private directory')
        if ',' in raw_data:
            raise ValueError('dataDir cannot contain commas because it is mounted into task containers')
        raw_data_path = Path(raw_data).expanduser()
        if any(part.is_symlink() for part in (raw_data_path, *raw_data_path.parents)):
            raise ValueError('Remote control data directory cannot use symlinks')
        data_dir = raw_data_path.resolve(strict=False)
        data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(data_dir, 0o700)
        raw_db = source.get('database', 'control.sqlite3')
        if not isinstance(raw_db, str) or not raw_db:
            raise ValueError('Configure a database filename')
        database = Path(raw_db).expanduser()
        if not database.is_absolute():
            database = data_dir / database
        if any(part.is_symlink() for part in (database, *database.parents)):
            raise ValueError('Database cannot use symlinks')
        database = database.resolve(strict=False)
        if ',' in str(database) or database == data_dir or not database.is_relative_to(data_dir):
            raise ValueError('Database must be inside the private data directory and cannot use symlinks')
        image = source.get('sandboxImage', '')
        if not isinstance(image, str) or not _IMAGE.fullmatch(image):
            raise ValueError('sandboxImage must be a locally available image ID or repository pinned by sha256 digest')
        origin = env.get('REMOTE_CONTROL_ORIGIN', source.get('origin', ''))
        parsed_origin = urlsplit(origin)
        if (parsed_origin.scheme != 'https' or not parsed_origin.hostname or parsed_origin.username or parsed_origin.password
                or parsed_origin.path not in ('', '/') or parsed_origin.query or parsed_origin.fragment):
            raise ValueError('Set REMOTE_CONTROL_ORIGIN to the exact HTTPS origin served by the trusted reverse proxy')
        origin_host = parsed_origin.hostname.lower()
        if ':' in origin_host:
            origin_host = '[' + origin_host + ']'
        origin_port = parsed_origin.port
        normalized_origin = 'https://' + origin_host + ((':' + str(origin_port)) if origin_port and origin_port != 443 else '')
        bootstrap = env.get('REMOTE_CONTROL_BOOTSTRAP_TOKEN', '')
        if len(bootstrap) < 32:
            raise ValueError('Set REMOTE_CONTROL_BOOTSTRAP_TOKEN to a random value of at least 32 characters')
        endpoint = env.get('REMOTE_CONTROL_MODEL_ENDPOINT', 'https://api.openai.com/v1/chat/completions')
        endpoint_parts = urlsplit(endpoint)
        local_http = endpoint_parts.scheme == 'http' and endpoint_parts.hostname in {'localhost', '127.0.0.1', '::1'}
        if (endpoint_parts.scheme != 'https' and not local_http) or not endpoint_parts.hostname or endpoint_parts.username or endpoint_parts.password or endpoint_parts.query or endpoint_parts.fragment:
            raise ValueError('Model endpoint must use HTTPS or loopback HTTP without embedded credentials')
        model_id = env.get('REMOTE_CONTROL_MODEL', '')
        if not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 160:
            raise ValueError('Set REMOTE_CONTROL_MODEL to the configured model ID')
        workspaces = {}
        raw_workspaces = source.get('workspaces')
        if not isinstance(raw_workspaces, list) or not raw_workspaces:
            raise ValueError('Register at least one workspace in the private config')
        for item in raw_workspaces:
            if not isinstance(item, dict):
                raise ValueError('Each workspace entry must be an object')
            identity, name, raw_path = item.get('id'), item.get('name'), item.get('path')
            if not isinstance(identity, str) or not _IDENTIFIER.fullmatch(identity) or identity in workspaces:
                raise ValueError('Workspace IDs must be unique and use letters, digits, dot, underscore or dash')
            if not isinstance(name, str) or not name.strip() or len(name) > 120:
                raise ValueError('Workspace name must contain 1 to 120 characters')
            if not isinstance(raw_path, str) or not Path(raw_path).is_absolute():
                raise ValueError('Workspace path must be an absolute local Git checkout')
            if ',' in raw_path:
                raise ValueError('Workspace paths cannot contain commas because they are mounted into task containers')
            root = Path(raw_path).expanduser().resolve(strict=True)
            if not root.is_dir() or any(parent.is_symlink() for parent in (Path(raw_path).expanduser().absolute(), *Path(raw_path).expanduser().absolute().parents)):
                raise ValueError('Workspace path must be a real directory without symlink components')
            if data_dir == root or data_dir.is_relative_to(root) or root.is_relative_to(data_dir):
                raise ValueError('Private control data and registered workspaces must not overlap')
            git = shutil.which('git')
            if not git:
                raise ValueError('Git is required on the control host')
            check = subprocess.run([git, '-C', str(root), 'rev-parse', '--show-toplevel'],
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=10,
                                   env={'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'GIT_CONFIG_NOSYSTEM': '1'})
            if check.returncode != 0 or Path(check.stdout.strip()).resolve() != root:
                raise ValueError('Workspace path must be the root of a Git checkout')
            workspaces[identity] = Workspace(identity, name.strip(), root)
        try:
            port_value = int(port if port is not None else env.get('REMOTE_CONTROL_PORT', '8091'))
        except (TypeError, ValueError) as error:
            raise ValueError('Remote control port must be an integer') from error
        if not 1024 <= port_value <= 65535:
            raise ValueError('Remote control port must be 1024..65535')
        try:
            max_workers = int(env.get('REMOTE_CONTROL_MAX_WORKERS', '2'))
        except (TypeError, ValueError) as error:
            raise ValueError('Remote control max workers must be an integer') from error
        if not 1 <= max_workers <= 8:
            raise ValueError('Remote control max workers must be 1..8')
        bind_host = host if host is not None else env.get('REMOTE_CONTROL_BIND', '127.0.0.1')
        if bind_host not in {'127.0.0.1', 'localhost'}:
            raise ValueError('Remote control binds only to loopback; expose it through a trusted HTTPS reverse proxy')
        return cls(data_dir, database, image, workspaces, normalized_origin, bootstrap,
                   endpoint, model_id, env.get('REMOTE_CONTROL_MODEL_API_KEY', ''),
                   env.get('REMOTE_CONTROL_DOCKER', 'docker'), bind_host, port_value,
                   max_workers=max_workers)

    def safe_workspace(self, workspace_id):
        workspace = self.workspaces.get(workspace_id)
        if workspace is None:
            raise ValueError('Choose a registered workspace')
        return workspace
