"""Same-origin HTTPS browser API for remote task control."""
from __future__ import annotations

from http.cookies import SimpleCookie
import json
from pathlib import Path
import re
import threading
import time
from urllib.parse import parse_qs, unquote, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .store import Conflict


_TASK_ID = re.compile(r'^[a-f0-9]{32}$')
_STATIC = {
    '/': ('index.html', 'text/html; charset=utf-8'),
    '/index.html': ('index.html', 'text/html; charset=utf-8'),
    '/app.js': ('app.js', 'text/javascript; charset=utf-8'),
    '/app.css': ('app.css', 'text/css; charset=utf-8'),
    '/manifest.json': ('manifest.json', 'application/manifest+json'),
    '/sw.js': ('sw.js', 'text/javascript; charset=utf-8'),
    '/icon.svg': ('icon.svg', 'image/svg+xml'),
}
_ASSETS = Path(__file__).with_name('ui')
_COOKIE = '__Host-remote_session'


class RemoteControlServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, config, store, runner):
        self.config = config
        self.store = store
        self.runner = runner
        self.pair_lock = threading.RLock()
        self.pair_attempts = {}
        super().__init__(address, RemoteControlHandler)


class RemoteControlHandler(BaseHTTPRequestHandler):
    server: RemoteControlServer

    def log_message(self, _format, *args):
        # Prompts, pairing codes, IDs, queries and task output never reach access logs.
        return

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        super().end_headers()

    def _send_json(self, status, value, *, headers=()):
        raw = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        for key, val in headers:
            self.send_header(key, val)
        self.end_headers()
        self.wfile.write(raw)

    def _error(self, status, message):
        self._send_json(status, {'error': message})

    def _json_body(self, limit=32 * 1024):
        if self.headers.get('Transfer-Encoding'):
            raise ValueError('Chunked request bodies are not accepted')
        if self.headers.get_content_type() != 'application/json':
            raise ValueError('Use application/json')
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError as error:
            raise ValueError('Invalid request body size') from error
        if not 0 < size <= limit:
            raise ValueError('Request body exceeds its size limit')
        raw = self.rfile.read(size)
        if len(raw) != size:
            raise ValueError('Request body was incomplete')
        try:
            value = json.loads(raw.decode('utf-8'))
        except (UnicodeError, json.JSONDecodeError, RecursionError) as error:
            raise ValueError('Request body must be valid JSON') from error
        if not isinstance(value, dict):
            raise ValueError('Request body must be a JSON object')
        return value

    def _origin_ok(self):
        if self.headers.get('Origin') != self.server.config.origin:
            return False
        return self.headers.get('Sec-Fetch-Site', 'same-origin').lower() not in {'cross-site', 'none'}

    def _cookie(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get('Cookie', ''))
        except Exception:
            return ''
        morsel = cookie.get(_COOKIE)
        return morsel.value if morsel else ''

    def _session(self):
        return self.server.store.session(self._cookie())

    def _require_session(self):
        session = self._session()
        if not session:
            self._error(401, 'Pair this device to continue.')
            return None
        return session

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == '/healthz':
            self._send_json(200, {'service': 'remote-agent-control', 'protocol': 'remote-agent-control/v1'})
            return
        if parsed.path in _STATIC:
            filename, content_type = _STATIC[parsed.path]
            try:
                raw = (_ASSETS / filename).read_bytes()
            except OSError:
                self._error(503, 'Remote control UI is unavailable.')
                return
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            if parsed.path == '/sw.js':
                self.send_header('Service-Worker-Allowed', '/')
            self.end_headers(); self.wfile.write(raw)
            return
        if parsed.path == '/api/session':
            session = self._session()
            self._send_json(200 if session else 401,
                            {'authenticated': bool(session), 'expiresAt': session['expiresAt'] if session else None})
            return
        if not parsed.path.startswith('/api/'):
            self._error(404, 'Not found.')
            return
        if not self._require_session():
            return
        try:
            if parsed.path == '/api/workspaces':
                result = [{'id': item.id, 'name': item.name} for item in self.server.config.workspaces.values()]
                self._send_json(200, {'workspaces': result})
                return
            if parsed.path == '/api/tasks':
                result = self.server.store.list_tasks()
                self._send_json(200, {'tasks': result})
                return
            match = re.fullmatch(r'/api/tasks/([^/]+)(?:/(events|diff))?', parsed.path)
            if not match:
                self._error(404, 'Not found.')
                return
            task_id = unquote(match.group(1))
            if not _TASK_ID.fullmatch(task_id):
                self._error(404, 'Task not found.')
                return
            action = match.group(2)
            if action == 'events':
                query = parse_qs(parsed.query, keep_blank_values=False)
                after = int((query.get('after') or ['0'])[0])
                events = self.server.store.events(task_id, after=after)
                self._send_json(200, {'events': events, 'next': events[-1]['sequence'] if events else after})
                return
            if action == 'diff':
                self._send_json(200, self.server.runner.diff(task_id))
                return
            self._send_json(200, {'task': self.server.store.get_task(task_id)})
        except KeyError:
            self._error(404, 'Task not found.')
        except PermissionError as error:
            self._error(409, str(error))
        except (ValueError, TypeError) as error:
            self._error(400, str(error))
        except OSError:
            self._error(503, 'Remote task storage is unavailable.')

    def do_POST(self):
        if not self._origin_ok():
            self.close_connection = True
            self._error(403, 'Use the configured same-origin HTTPS control page.')
            return
        parsed = urlsplit(self.path)
        try:
            if parsed.path == '/api/session/pair':
                if not self._allow_pair_attempt():
                    self._error(429, 'Too many pairing attempts. Wait a minute and try again.')
                    return
                body = self._json_body(4096)
                if set(body) != {'token'}:
                    raise ValueError('Provide only the pairing token')
                raw, expires = self.server.store.pair(body['token'])
                max_age = max(1, int(expires - time.time()))
                cookie = '%s=%s; Path=/; Max-Age=%d; Secure; HttpOnly; SameSite=Strict' % (_COOKIE, raw, max_age)
                self._send_json(200, {'authenticated': True, 'expiresAt': expires}, headers=(('Set-Cookie', cookie),))
                return
            if parsed.path == '/api/session/logout':
                body = self._json_body(1024)
                if body:
                    raise ValueError('Logout does not accept additional fields')
                raw = self._cookie()
                self.server.store.revoke_session(raw)
                cookie = '%s=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict' % _COOKIE
                self._send_json(200, {'authenticated': False}, headers=(('Set-Cookie', cookie),))
                return
            session = self._require_session()
            if not session:
                return
            if not parsed.path.startswith('/api/'):
                self._error(404, 'Not found.')
                return
            if parsed.path == '/api/tasks':
                body = self._json_body(24 * 1024)
                task = self._validate_task(body)
                result, replay = self.server.store.create_task(session['hash'], self._idempotency_key(), task)
                self._send_json(200 if replay else 201, result)
                return
            match = re.fullmatch(r'/api/tasks/([^/]+)/(start|answer|steer|stop|review)', parsed.path)
            if not match:
                self._error(404, 'Not found.')
                return
            task_id, action = unquote(match.group(1)), match.group(2)
            if not _TASK_ID.fullmatch(task_id):
                self._error(404, 'Task not found.')
                return
            body = self._json_body(12 * 1024)
            key = self._idempotency_key()
            if action == 'start':
                if body:
                    raise ValueError('Start does not accept additional fields')
                result, replay = self.server.store.start_task(session['hash'], key, task_id)
                if not replay: self.server.runner.wake()
            elif action == 'answer':
                if set(body) != {'answer'}:
                    raise ValueError('Provide only an answer')
                result, replay = self.server.store.answer_task(session['hash'], key, task_id, body['answer'])
            elif action == 'steer':
                if set(body) != {'message'}:
                    raise ValueError('Provide only a steering message')
                result, replay = self.server.store.steer_task(session['hash'], key, task_id, body['message'])
            elif action == 'stop':
                if body:
                    raise ValueError('Stop does not accept additional fields')
                result, replay = self.server.store.stop_task(session['hash'], key, task_id)
                if result.get('status') == 'stopping': self.server.runner.request_stop(task_id)
                else: self.server.runner.wake()
            else:
                if set(body) - {'decision', 'note', 'diffHash'} or not {'decision', 'diffHash'} <= set(body):
                    raise ValueError('Provide decision, diffHash, and an optional note')
                current = self.server.runner.diff(task_id)
                if current['diffHash'] != body['diffHash']:
                    raise Conflict('Task diff changed. Refresh it before reviewing.')
                result, replay = self.server.store.review_task(session['hash'], key, task_id,
                                                               body['decision'], body.get('note', ''), body['diffHash'])
            self._send_json(200 if replay else 202, result)
        except Conflict as error:
            self._error(409, str(error))
        except PermissionError as error:
            self._error(401, str(error))
        except KeyError:
            self._error(404, 'Task not found.')
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            self._error(400, str(error))
        except OSError:
            self._error(503, 'Remote task storage is unavailable.')

    def _allow_pair_attempt(self):
        now = time.time()
        peer = self.client_address[0] if self.client_address else 'unknown'
        with self.server.pair_lock:
            start, count = self.server.pair_attempts.get(peer, (now, 0))
            if now - start >= 60:
                start, count = now, 0
            count += 1
            self.server.pair_attempts[peer] = (start, count)
            if len(self.server.pair_attempts) > 1024:
                self.server.pair_attempts = {key: value for key, value in self.server.pair_attempts.items() if now - value[0] < 60}
            return count <= 10

    def _idempotency_key(self):
        return self.headers.get('Idempotency-Key', '')

    def _validate_task(self, body):
        allowed = {'workspaceId', 'title', 'goal', 'allowEdits', 'allowCommands', 'maxSteps', 'timeoutSeconds'}
        if set(body) - allowed or not {'workspaceId', 'title', 'goal'} <= set(body):
            raise ValueError('Task fields must be workspaceId, title, goal, permissions, maxSteps, and timeoutSeconds')
        workspace_id = body['workspaceId']
        self.server.config.safe_workspace(workspace_id)
        title, goal = body['title'], body['goal']
        if not isinstance(title, str) or not title.strip() or len(title.strip()) > 160:
            raise ValueError('Task title must contain 1 to 160 characters')
        if not isinstance(goal, str) or not goal.strip() or len(goal.strip()) > 12000:
            raise ValueError('Task goal must contain 1 to 12,000 characters')
        allow_edits = body.get('allowEdits', False)
        allow_commands = body.get('allowCommands', False)
        if type(allow_edits) is not bool or type(allow_commands) is not bool:
            raise ValueError('Task permissions must be booleans')
        max_steps = body.get('maxSteps', 120)
        timeout = body.get('timeoutSeconds', 3600)
        if type(max_steps) is not int or not 1 <= max_steps <= 500:
            raise ValueError('maxSteps must be 1..500')
        if type(timeout) is not int or not 60 <= timeout <= 86400:
            raise ValueError('timeoutSeconds must be 60..86400')
        return {'workspaceId': workspace_id, 'title': title.strip(), 'goal': goal.strip(),
                'allowEdits': allow_edits, 'allowCommands': allow_commands,
                'maxSteps': max_steps, 'timeoutSeconds': timeout}

