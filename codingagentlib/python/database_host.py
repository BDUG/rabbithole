"""Configured SuiteDB ASGI factory; no listener or service starts on import.

Run with a production ASGI server using --factory and an explicit SUITEDB_CONFIG.
"""
import json
import os
from pathlib import Path
import ssl

from .database import Database
from .database_asgi import DatabaseASGI
from .database_oauth import IntrospectionVerifier


def create_app():
    config_path = os.environ.get('SUITEDB_CONFIG')
    if not config_path:
        raise ValueError('Set SUITEDB_CONFIG to an explicit host configuration file')
    path = Path(config_path)
    if path.is_symlink() or not path.is_file():
        raise ValueError('Host configuration must be a regular file')
    with path.open('rb') as source:
        raw = source.read(65537)
    if len(raw) > 65536:
        raise ValueError('Host configuration exceeds 64 KiB')
    config = json.loads(raw)
    required = {'database', 'resource', 'issuer', 'introspectionEndpoint', 'clientId', 'scopeGrants'}
    optional = {'caFile', 'maxRequests', 'bodyTimeout'}
    if not isinstance(config, dict) or not required <= config.keys() or config.keys() - required - optional:
        raise ValueError('Invalid SuiteDB host configuration fields')
    if not isinstance(config['database'], str) or not Path(config['database']).is_absolute():
        raise ValueError('Database requires an absolute private filesystem path')
    if not isinstance(config['scopeGrants'], dict):
        raise ValueError('Configure explicit scope grants')
    context = ssl.create_default_context(cafile=config.get('caFile'))
    verifier = IntrospectionVerifier(endpoint=config['introspectionEndpoint'], issuer=config['issuer'],
        client_id=config['clientId'], client_secret=os.environ.get('SUITEDB_INTROSPECTION_SECRET', ''),
        scope_grants=config['scopeGrants'], ssl_context=context)
    # Validate service/auth configuration before creating or initializing storage.
    app = DatabaseASGI(None, resource=config['resource'], authorization_servers=[config['issuer']],
        verify_token=verifier, max_requests=config.get('maxRequests', 8), body_timeout=config.get('bodyTimeout', 10))
    app.database = Database(config['database'])
    return app
