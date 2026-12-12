"""Authenticated SuiteDB ASGI boundary for deployment behind a TLS ingress.

The host supplies an async OAuth token verifier; this module never decodes an
unverified JWT or trusts identity headers. Run with a production ASGI server.
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
from dataclasses import dataclass
from urllib.parse import urlsplit

from .database import DatabaseConflict
from .database_mcp import DatabaseMCP


@dataclass(frozen=True)
class DatabasePrincipal:
    """Validated identity. Namespace grants are exact names, never prefixes."""
    subject: str
    read: frozenset[str]
    write: frozenset[str] = frozenset()


class AccessDenied(ValueError):
    pass


class ScopedDatabase:
    def __init__(self, database, principal):
        self.database, self.principal = database, principal

    def authorize(self, command):
        if not isinstance(command, dict):
            raise ValueError('Expected command object')
        op = command.get('op')
        if op == 'health':
            return
        if op == 'batch':
            items = command.get('commands')
            if not isinstance(items, list) or not 1 <= len(items) <= 100:
                raise ValueError('Batch requires 1..100 commands')
            for item in items:
                if not isinstance(item, dict) or item.get('op') not in {'put', 'delete', 'link', 'unlink'}:
                    raise ValueError('Batch accepts only writes')
                self.authorize(item)
            return
        if op not in {'put', 'get', 'delete', 'search', 'link', 'unlink', 'traverse', 'edges'}:
            raise ValueError('Unknown database operation')
        grants = self.principal.write if op in {'put', 'delete', 'link', 'unlink'} else self.principal.read | self.principal.write
        namespace = command.get('namespace')
        if not isinstance(namespace, str) or namespace not in grants:
            raise AccessDenied('Namespace permission denied')

    def dispatch(self, command):
        # Preflight the whole batch before starting any database operation.
        self.authorize(command)
        return self.database.dispatch(command)


class DatabaseASGI:
    """verify_token(token, resource) -> DatabasePrincipal or None, asynchronously.

    Verification must check signature/introspection, issuer, audience, expiry and
    revocation according to the deployment's authorization server. Exceptions fail
    closed. Configure proxy-header trust at the ASGI server, never on public input.
    """
    def __init__(self, database, *, resource, authorization_servers, verify_token,
                 max_requests=8, body_timeout=10):
        parsed = urlsplit(resource)
        if parsed.scheme != 'https' or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError('Resource must be a public HTTPS URL')
        if not authorization_servers or any(urlsplit(x).scheme != 'https' for x in authorization_servers):
            raise ValueError('HTTPS authorization servers required')
        if not callable(verify_token) or not 1 <= max_requests <= 128 or not 0 < body_timeout <= 60:
            raise ValueError('Verifier and bounded request limits required')
        self.database, self.resource, self.verify_token = database, resource.rstrip('/'), verify_token
        self.authority = parsed.netloc.lower()
        self.authorization_servers = list(authorization_servers)
        self.max_requests, self.active, self.body_timeout = max_requests, 0, body_timeout

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'lifespan':
            while True:
                event = await receive()
                await send({'type': event['type'] + '.complete'})
                if event['type'] == 'lifespan.shutdown':
                    return
        if scope['type'] != 'http':
            return
        headers = {}
        for key, value in scope.get('headers', []):
            name = key.decode('latin1').lower()
            if name in headers:
                await self.respond(send, 400, {'error': 'Duplicate request header'})
                return
            headers[name] = value.decode('latin1')
        if scope.get('scheme') != 'https' or headers.get('host', '').lower() != self.authority:
            await self.respond(send, 400, {'error': 'Use the configured HTTPS resource'})
            return
        # Browsers must use their own origin. No CORS or forwarded identity trust.
        origin = headers.get('origin')
        if origin and origin != 'https://' + self.authority:
            await self.respond(send, 403, {'error': 'Origin denied'})
            return
        path = scope.get('path', '')
        if scope['method'] == 'GET' and path == '/.well-known/oauth-protected-resource':
            await self.respond(send, 200, {'resource': self.resource, 'authorization_servers': self.authorization_servers,
                                         'bearer_methods_supported': ['header']})
            return
        if path not in {'/api/database', '/api/database/mcp'}:
            await self.respond(send, 404, {'error': 'Not found'})
            return
        if scope['method'] != 'POST':
            await self.respond(send, 405, {'error': 'Use POST'}, [(b'allow', b'POST')])
            return
        if self.active >= self.max_requests:
            await self.respond(send, 503, {'error': 'Request capacity reached'}, [(b'retry-after', b'1')])
            return
        self.active += 1
        try:
            authorization = headers.get('authorization', '')
            token = authorization[7:] if authorization.lower().startswith('bearer ') else ''
            principal = None
            if token and len(token) <= 16384 and not any(c.isspace() for c in token):
                try:
                    principal = await asyncio.wait_for(self.verify_token(token, self.resource), self.body_timeout)
                except Exception:
                    pass
            if not isinstance(principal, DatabasePrincipal) or not principal.subject:
                metadata = 'https://' + self.authority + '/.well-known/oauth-protected-resource'
                await self.respond(send, 401, {'error': 'Authentication required'},
                                   [(b'www-authenticate', ('Bearer resource_metadata="'+metadata+'"').encode())])
                return
            if headers.get('content-type', '').split(';')[0].strip().lower() != 'application/json':
                raise ValueError('Use application/json')
            if 'content-length' in headers and not 0 < int(headers['content-length']) <= 1048576:
                raise ValueError('Request exceeds body limit')
            async def body():
                data = bytearray()
                while True:
                    event = await receive()
                    if event['type'] == 'http.disconnect':
                        raise ValueError('Request disconnected')
                    if event['type'] != 'http.request':
                        raise ValueError('Unexpected request event')
                    data.extend(event.get('body', b''))
                    if len(data) > 1048576:
                        raise ValueError('Request exceeds body limit')
                    if not event.get('more_body'):
                        break
                if 'content-length' in headers and len(data) != int(headers['content-length']):
                    raise ValueError('Content length mismatch')
                return json.loads(data)
            command = await asyncio.wait_for(body(), self.body_timeout)
            scoped = ScopedDatabase(self.database, principal)
            if path.endswith('/mcp'):
                if not all(kind in headers.get('accept', '') for kind in ('application/json', 'text/event-stream')):
                    raise ValueError('MCP requires JSON and event-stream Accept types')
                # MCP is read-only; namespace authorization also runs inside tools/call.
                status, result = await self.execute(DatabaseMCP(scoped).frame, command, _Headers(headers))
            else:
                result = await self.execute(scoped.dispatch, command)
                status = 200
            await self.respond(send, status, result)
        except AccessDenied:
            await self.respond(send, 403, {'error': 'Namespace permission denied'})
        except DatabaseConflict:
            await self.respond(send, 409, {'error': 'Document revision conflict'})
        except (ValueError, TypeError, OverflowError, RecursionError):
            await self.respond(send, 400, {'error': 'Invalid database request'})
        except asyncio.TimeoutError:
            await self.respond(send, 408, {'error': 'Request timed out'})
        except sqlite3.OperationalError:
            await self.respond(send, 503, {'error': 'Storage temporarily unavailable'})
        except (sqlite3.DatabaseError, OSError):
            await self.respond(send, 500, {'error': 'Storage failure'})
        finally:
            self.active -= 1

    @staticmethod
    async def execute(function, *args):
        # Cancellation cannot stop an already-running SQLite transaction. Retain
        # its capacity slot until the outcome is known; never replay the write.
        task = asyncio.create_task(asyncio.to_thread(function, *args))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            if task.done() and not task.cancelled():
                task.exception()
            raise

    @staticmethod
    async def respond(send, status, result, extra=()):
        data = json.dumps(result, allow_nan=False).encode()
        await send({'type': 'http.response.start', 'status': status, 'headers': [
            (b'content-type', b'application/json'), (b'content-length', str(len(data)).encode()),
            (b'cache-control', b'no-store'), (b'x-content-type-options', b'nosniff'), *extra]})
        await send({'type': 'http.response.body', 'body': data})


class _Headers:
    def __init__(self, headers):
        self.headers = headers

    def get(self, key, default=None):
        return self.headers.get(key.lower(), default)
