"""Same-localhost adapter to the fixed Node web-provider browser bridge."""
import json
import ipaddress
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROVIDERS = {'chatgpt', 'gemini', 'claude', 'copilot', 'grok', 'meta', 'mistral', 'deepseek', 'kimi', 'qwen'}


class Bridge:
    def __init__(self):
        self.lock = threading.RLock()
        self.process = None
        self.pending = {}
        self.closed = False
        self.cancelled = {}

    def _start(self):
        if self.closed:
            raise RuntimeError('Web browser bridge is closed')
        if self.process and self.process.poll() is None:
            return
        node = shutil.which('node')
        if not node:
            raise RuntimeError('Web providers require Node.js on the suite server host')
        self.process = subprocess.Popen(
            [node, str(ROOT / 'codingagentlib/vscode/src/web-browser-bridge.cjs')],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, encoding='utf-8', bufsize=1)
        threading.Thread(target=self._read, args=(self.process,), daemon=True).start()

    def _read(self, process):
        try:
            for line in process.stdout:
                try:
                    result = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(result, dict):
                    continue
                with self.lock:
                    entry = self.pending.get(result.get('id'))
                    if entry and entry['process'] is process:
                        entry['result'] = result
                        entry['event'].set()
        finally:
            with self.lock:
                for entry in self.pending.values():
                    if entry['process'] is process and not entry['event'].is_set():
                        entry['result'] = {'error': 'Web browser bridge stopped. Install Playwright in codingagentlib/vscode and check the server graphical desktop.'}
                        entry['event'].set()

    def _write(self, value):
        try:
            self.process.stdin.write(json.dumps(value) + '\n')
            self.process.stdin.flush()
        except (BrokenPipeError, OSError) as error:
            raise RuntimeError('Web browser bridge is unavailable; the request was not retried') from error

    def complete(self, request):
        with self.lock:
            if self.cancelled.pop(request['id'], 0) > time.monotonic():
                raise RuntimeError('Web model request cancelled')
            self._start()
            if request['id'] in self.pending:
                raise ValueError('Duplicate web request ID')
            entry = {'event': threading.Event(), 'process': self.process}
            self.pending[request['id']] = entry
            try:
                self._write({'op': 'complete', **request})
            except Exception:
                self.pending.pop(request['id'], None)
                raise
        try:
            if not entry['event'].wait(request['timeoutMs'] / 1000 + 10):
                self.cancel(request['id'])
                raise RuntimeError('Web provider timed out; the request was not retried')
            result = entry['result']
            if result.get('error'):
                raise RuntimeError(result['error'])
            return result['text']
        finally:
            with self.lock:
                self.pending.pop(request['id'], None)

    def cancel(self, request_id):
        with self.lock:
            self.cancelled = {key: deadline for key, deadline in self.cancelled.items() if deadline > time.monotonic()}
            if len(self.cancelled) >= 1000:
                self.cancelled.pop(next(iter(self.cancelled)))
            self.cancelled[request_id] = time.monotonic() + 200
            if request_id in self.pending and self.process and self.process.poll() is None:
                self._write({'op': 'cancel', 'id': request_id})

    def close(self):
        with self.lock:
            self.closed = True
            process = self.process
        if process and process.poll() is None:
            process.stdin.close()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def handle(handler):
    if not ipaddress.ip_address(handler.client_address[0]).is_loopback or not handler.local_admin() or handler.headers.get('X-Architex-Request') != '1':
        handler.send_json(403, {'error': 'Web providers require the same localhost suite origin'})
        return
    try:
        if handler.headers.get_content_type() != 'application/json':
            raise ValueError('Use application/json')
        size = int(handler.headers.get('Content-Length', '0'))
        if not 0 < size <= 2 * 1024 * 1024:
            raise ValueError('Invalid web provider request size')
        data = json.loads(handler.rfile.read(size))
        if not isinstance(data, dict) or data.get('op') not in {'complete', 'cancel'}:
            raise ValueError('Invalid web provider operation')
        request_id = str(uuid.UUID(data.get('id', '')))
        if data['op'] == 'cancel':
            if set(data) != {'op', 'id'}:
                raise ValueError('Invalid cancellation')
            handler.server.web_models.cancel(request_id)
            handler.send_json(200, {'cancelled': True})
            return
        if set(data) != {'op', 'id', 'provider', 'sessionId', 'messages'}:
            raise ValueError('Invalid web provider request fields')
        if data['provider'] not in PROVIDERS:
            raise ValueError('Unknown web model provider')
        if not isinstance(data['sessionId'], str) or not 0 < len(data['sessionId'].strip()) <= 200:
            raise ValueError('A chat session ID is required')
        messages = data['messages']
        if not isinstance(messages, list) or not messages or len(messages) > 1000:
            raise ValueError('Invalid web provider conversation')
        for message in messages:
            if not isinstance(message, dict) or message.get('role') not in {'system', 'user', 'assistant', 'tool'} or 'content' not in message:
                raise ValueError('Invalid web provider message')
        text = handler.server.web_models.complete({'id': request_id, 'provider': data['provider'], 'sessionId': data['sessionId'], 'messages': messages, 'timeoutMs': 180000})
        handler.send_json(200, {'text': text})
    except (ValueError, TypeError, AttributeError):
        handler.send_json(400, {'error': 'Invalid web provider request'})
    except (RuntimeError, OSError) as error:
        handler.send_json(502, {'error': str(error)})
