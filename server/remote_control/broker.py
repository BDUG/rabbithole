"""Per-run Unix-socket model broker; provider credentials remain host-side."""
from __future__ import annotations

import json
import os
from pathlib import Path
import socketserver
import threading
import urllib.error
import urllib.request

from codingagentlib.python.guardrails import redact_secrets, redact_value
from codingagentlib.python.providers import openai_model


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        return None


def provider_model(endpoint, model_id, api_key):
    opener = urllib.request.build_opener(_NoRedirect)

    def request(url, body, headers):
        encoded = json.dumps(body, ensure_ascii=False).encode('utf-8')
        req = urllib.request.Request(url, data=encoded, headers=headers, method='POST')
        try:
            with opener.open(req, timeout=120) as response:
                raw = response.read(8 * 1024 * 1024 + 1)
                if len(raw) > 8 * 1024 * 1024:
                    raise ValueError('Provider response exceeded 8 MiB')
                return json.loads(raw.decode('utf-8'))
        except urllib.error.HTTPError as error:
            # Do not include provider response bodies; they can contain credentials.
            raise RuntimeError('Model provider returned HTTP %d' % error.code) from None

    return openai_model(endpoint=endpoint, model_id=model_id, api_key=api_key, request=request)


class _ThreadingUnixServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 16
    max_clients = 4

    def __init__(self, *args, **kwargs):
        self._client_slots = threading.BoundedSemaphore(self.max_clients)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._client_slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._client_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._client_slots.release()


class ModelBroker:
    """One socket and bounded call budget shared only with one task container."""

    MAX_REQUEST_BYTES = 2 * 1024 * 1024

    def __init__(self, path, model, *, max_calls, steering_provider=None):
        if type(max_calls) is not int or not 1 <= max_calls <= 1000:
            raise ValueError('Model call budget must be 1..1000')
        if steering_provider is not None and not callable(steering_provider):
            raise ValueError('Steering provider must be callable')
        self.path = Path(path)
        self.model = model
        self.steering_provider = steering_provider
        self.max_calls = max_calls
        self.calls = 0
        self.lock = threading.Lock()
        broker = self

        class Handler(socketserver.StreamRequestHandler):
            timeout = 130

            def handle(self):
                line = self.rfile.readline(broker.MAX_REQUEST_BYTES + 1)
                if not line or len(line) > broker.MAX_REQUEST_BYTES or not line.endswith(b'\n'):
                    self._reply({'ok': False, 'error': 'Invalid or oversized broker request'})
                    return
                try:
                    frame = json.loads(line.decode('utf-8'))
                    if not isinstance(frame, dict) or frame.get('protocol') != 'tlal-model-broker/1' or not isinstance(frame.get('request'), dict):
                        raise ValueError('Invalid broker protocol frame')
                    with broker.lock:
                        if broker.calls >= broker.max_calls:
                            raise PermissionError('Task model-call budget is exhausted')
                        broker.calls += 1
                    request = redact_value(frame['request'])
                    request.pop('humanSteering', None)
                    if broker.steering_provider:
                        steering = broker.steering_provider()
                        if (not isinstance(steering, list) or len(steering) > 8
                                or any(not isinstance(item, str) or len(item) > 4000 for item in steering)):
                            raise ValueError('Task steering messages are invalid')
                        if steering:
                            request['humanSteering'] = steering
                    response = broker.model(request)
                    encoded = json.dumps({'ok': True, 'response': response}, ensure_ascii=False).encode('utf-8')
                    if len(encoded) > broker.MAX_REQUEST_BYTES * 2:
                        raise ValueError('Model response exceeded the task broker limit')
                    self.wfile.write(encoded + b'\n')
                    self.wfile.flush()
                except Exception as error:
                    self._reply({'ok': False, 'error': redact_secrets(str(error))[:500] or 'Model request failed'})

            def _reply(self, value):
                try:
                    self.wfile.write(json.dumps(value, ensure_ascii=False).encode('utf-8') + b'\n')
                    self.wfile.flush()
                except OSError:
                    pass

        self.server = _ThreadingUnixServer(str(self.path), Handler)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            self.server.server_close()
            raise
        self.thread = threading.Thread(target=self.server.serve_forever, name='remote-model-broker', daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass

