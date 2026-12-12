"""Bounded MCP Streamable HTTP sessions; authentication stays in the relay."""
import json
import math
import queue
import secrets
import threading
import time

from codingagentlib.rpc import MCPService


def accepts_media_type(header, media_type):
    """Return whether an explicit Accept media range allows a type with q > 0."""
    if not isinstance(header, str):
        return False
    target = media_type.strip().lower()
    for item in header.split(','):
        parts = item.split(';')
        if parts[0].strip().lower() != target:
            continue
        quality = 1.0
        for parameter in parts[1:]:
            name, separator, value = parameter.partition('=')
            if name.strip().lower() != 'q':
                continue
            if not separator:
                quality = 0
                break
            try:
                quality = float(value.strip())
            except ValueError:
                quality = 0
            if not math.isfinite(quality) or not 0 <= quality <= 1:
                quality = 0
            break
        if quality > 0:
            return True
    return False


class Sessions:
    def __init__(self, runtime, *, maximum=64, ttl=600):
        self.runtime, self.maximum, self.ttl = runtime, maximum, ttl
        self.sessions = {}
        self.lock = threading.RLock()

    def handle(self, data, identity=None, protocol_version=None, *, on_notification=None):
        with self.lock:
            now = time.monotonic()
            for key, value in list(self.sessions.items()):
                if now - value['used'] > self.ttl:
                    self.close(key)
            if data.get('method') == 'initialize':
                if identity or data.get('id') is None:
                    return 400, self.error(data, 'Initialize a new MCP session without a session header'), None
                if len(self.sessions) >= self.maximum:
                    return 503, self.error(data, 'MCP session capacity reached'), None
                service = MCPService(self.runtime)
                result = service.frame(data)
                if 'error' in result:
                    self.runtime.dispatch({'op': 'cancel', 'session': service.session})
                    return 400, result, None
                identity = secrets.token_hex(24)
                self.sessions[identity] = {'service': service, 'used': now, 'messages': queue.Queue(maxsize=256), 'closed': threading.Event()}
                return 200, result, identity
            entry = self.sessions.get(identity)
            if entry is None:
                return (404 if identity else 400), self.error(data, 'Initialize MCP and send its Mcp-Session-Id header'), None
            protocol_error = self.protocol_error(identity, protocol_version)
            if protocol_error:
                return 400, self.error(data, protocol_error), None
            entry['used'] = now
            service = entry['service']
        result = service.frame(data, emit_notification=on_notification)
        return (202 if result is None else 200), result, identity

    def protocol_error(self, identity, protocol_version):
        with self.lock:
            entry = self.sessions.get(identity)
            if entry is None:
                return None
            expected = entry['service'].protocol_version
        if protocol_version is None:
            if expected in ('2025-06-18', '2025-11-25'):
                return 'Include the negotiated MCP-Protocol-Version header'
            return None
        if protocol_version != expected:
            return 'MCP-Protocol-Version must match the negotiated session version'
        return None

    @staticmethod
    def error(data, message):
        return {'jsonrpc': '2.0', 'id': data.get('id'), 'error': {'code': -32000, 'message': message}}

    def publish(self, identity, message):
        """Queue one JSON-RPC notification for a session's optional GET stream."""
        if (not isinstance(message, dict) or message.get('jsonrpc') != '2.0'
                or not isinstance(message.get('method'), str) or not message['method'].startswith('notifications/')
                or 'id' in message or 'params' in message and not isinstance(message['params'], dict)):
            raise ValueError('Provide a server-initiated MCP notification')
        encoded = json.dumps(message, ensure_ascii=False, allow_nan=False).encode('utf-8')
        if len(encoded) > 1024 * 1024:
            raise ValueError('MCP notification exceeds 1 MB')
        with self.lock:
            entry = self.sessions.get(identity)
            if entry is None or entry['closed'].is_set():
                return False
            messages = entry['messages']
        try:
            messages.put_nowait(json.loads(encoded.decode('utf-8')))
            return True
        except queue.Full:
            return False

    def stream(self, identity, protocol_version):
        with self.lock:
            entry = self.sessions.get(identity)
            if entry is None:return 404, None
            if self.protocol_error(identity, protocol_version):return 400, None
            return 200, (entry['messages'], entry['closed'])

    def close(self, identity):
        with self.lock:
            entry = self.sessions.pop(identity, None)
            if entry:
                entry['closed'].set()
                try:entry['messages'].put_nowait(None)
                except queue.Full:pass
                entry['service'].cancel_active()
        if entry:
            self.runtime.dispatch({'op': 'cancel', 'session': entry['service'].session})
        return entry is not None


def send(handler, status, value, identity=None):
    body = b'' if value is None else json.dumps(value, ensure_ascii=False).encode('utf-8')
    handler.send_response(status)
    handler.send_header('Content-Type', 'application/json')
    handler.send_header('Content-Length', str(len(body)))
    handler.send_header('Cache-Control', 'no-store')
    if identity:
        handler.send_header('Mcp-Session-Id', identity)
    if status == 405:
        handler.send_header('Allow', 'GET, POST, DELETE')
    handler.end_headers()
    handler.wfile.write(body)


def handle_post(handler, sessions, data, identity=None, protocol_version=None, accept=''):
    if not accepts_media_type(accept, 'application/json') or not accepts_media_type(accept, 'text/event-stream'):
        send(handler, 406, {'error': 'Include application/json and text/event-stream in Accept'})
        return
    params = data.get('params') if isinstance(data, dict) else None
    metadata = params.get('_meta') if isinstance(params, dict) else None
    has_progress_token = isinstance(metadata, dict) and metadata.get('progressToken') is not None
    progress_request = (
        accepts_media_type(accept, 'text/event-stream')
        and isinstance(data, dict)
        and data.get('method') == 'tools/call'
        and data.get('id') is not None
        and has_progress_token
        and sessions is not None
        and identity is not None
        and sessions.stream(identity, protocol_version)[0] == 200
    )
    if not progress_request:
        status, result, response_identity = sessions.handle(data, identity, protocol_version)
        send(handler, status, result, response_identity)
        return

    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.send_header('X-Accel-Buffering', 'no')
    handler.send_header('Mcp-Session-Id', identity)
    handler.end_headers()
    disconnected = False

    def emit(message):
        nonlocal disconnected
        if disconnected:
            return
        frame = b'data: ' + json.dumps(message, ensure_ascii=False, allow_nan=False).encode('utf-8') + b'\n\n'
        try:
            handler.wfile.write(frame)
            handler.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            disconnected = True

    try:
        handler.wfile.write(b': connected\n\n')
        handler.wfile.flush()
    except (BrokenPipeError, ConnectionResetError, OSError):
        disconnected = True
    _, result, _ = sessions.handle(data, identity, protocol_version, on_notification=emit)
    if result is not None:
        emit(result)


def stream(handler, sessions, identity, protocol_version=None, *, heartbeat_seconds=15):
    status, channel = sessions.stream(identity, protocol_version) if sessions and identity else (400, None)
    if channel is None:
        send(handler, status, {'error': 'Initialize MCP and send its Mcp-Session-Id and MCP-Protocol-Version headers'})
        return
    messages, closed = channel
    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.send_header('X-Accel-Buffering', 'no')
    handler.send_header('Mcp-Session-Id', identity)
    handler.end_headers()
    try:
        handler.wfile.write(b': connected\n\n')
        handler.wfile.flush()
        while not closed.is_set():
            try:
                message = messages.get(timeout=heartbeat_seconds)
            except queue.Empty:
                handler.wfile.write(b': keep-alive\n\n')
                handler.wfile.flush()
                continue
            if message is None:
                break
            body = json.dumps(message, ensure_ascii=False, allow_nan=False).encode('utf-8')
            handler.wfile.write(b'data: ' + body + b'\n\n')
            handler.wfile.flush()
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass
