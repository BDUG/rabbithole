#!/usr/bin/env python3
"""Opt-in real LFM3 inference through a disposable suite server (downloads weights).

Requires an explicit trusted Lighter executable built with the native LFM3 host.
No synthetic model response is used; no model code from the Hub is executed.
"""
import argparse
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
REVISION = '1da06bec6a819da10b54c67e5c90972b46d81871'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lighter-executable', required=True, type=Path)
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    binary = args.lighter_executable.expanduser().resolve()
    if not binary.is_file() or not os.access(binary, os.X_OK):
        parser.error('Supply an existing executable Lighter LFM3 host')
    with tempfile.TemporaryDirectory(prefix='suite-lfm3-') as directory:
        root = Path(directory)
        command = [sys.executable, '-u', '-m', 'server', '--bind', '127.0.0.1', '--port', '0',
                   '--config', str(root/'providers.json'), '--server-config', str(root/'server.json'),
                   '--search-config', str(root/'search.json'), '--skills-db', str(root/'skills.sqlite'),
                   '--projects-root', str(root/'projects'), '--disable-agent', '--skills-offline',
                   '--lighter-executable', str(binary)]
        # Bound reference CPU parallelism; no provider keys enter test payloads.
        environment = dict(os.environ)
        environment.setdefault('RAYON_NUM_THREADS', '4')
        with (root/'server.log').open('w+') as logs:
            process = subprocess.Popen(command, cwd=ROOT, env=environment,
                                       stdout=subprocess.PIPE, stderr=logs, text=True)
            try:
                lines = queue.Queue()
                def read_output():
                    for line in process.stdout:
                        lines.put(line)
                reader = threading.Thread(target=read_output, daemon=True)
                reader.start()
                deadline = time.monotonic()+30
                base = None
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        raise RuntimeError('Disposable suite exited before readiness')
                    try:
                        line = lines.get(timeout=1)
                    except queue.Empty:
                        continue
                    match = re.search(r'listening on 127\.0\.0\.1:(\d+)', line)
                    if match:
                        base = 'http://127.0.0.1:'+match[1]
                        break
                if not base:
                    raise RuntimeError('Disposable suite startup timed out')
                def request(path='/api/model-hosting', data=None):
                    headers = {'Content-Type': 'application/json',
                               'X-Architex-Request' if path == '/api/chat' else 'X-Architex-Admin': '1'}
                    req = urllib.request.Request(base+path, headers=headers,
                        data=None if data is None else json.dumps(data).encode())
                    try:
                        with urllib.request.urlopen(req, timeout=310) as response:
                            return response.status, json.load(response)
                    except urllib.error.HTTPError as error:
                        try:
                            return error.code, json.load(error)
                        finally:
                            error.close()
                config = {'format': 'suite-model-hosting', 'version': 1, 'models': [{
                    'id': 'lfm3', 'repository': 'LiquidAI/LFM3-1.7B', 'revision': REVISION,
                    'chatTemplate': 'lfm3', 'maxInputTokens': 128, 'maxTokens': 32}],
                    'routes': {'default': {'kind': 'local', 'id': 'lfm3'}, 'inputs': {}}}
                status, saved = request(data={'action': 'save', 'config': config})
                assert status == 200, saved
                assert request('/api/health')[1]['inputModelRouting'] is True
                chat = {'messages': [{'role': 'user', 'content': [
                    {'type': 'text', 'text': 'What is two plus two? Answer briefly.'}]}]}
                assert request('/api/chat', chat)[0] == 503, 'Save implicitly started inference'
                assert request(data={'action': 'start', 'id': 'lfm3'})[0] == 202
                deadline = time.monotonic()+305
                while time.monotonic() < deadline:
                    status, snapshot = request()
                    assert status == 200, snapshot
                    state = snapshot['states'][0]
                    if state['status'] == 'ready':
                        break
                    if state['status'] == 'failed':
                        raise RuntimeError('Native LFM3 load failed: '+str(state))
                    time.sleep(1)
                else:
                    raise RuntimeError('Native LFM3 readiness timed out')
                started = time.monotonic()
                status, answer = request('/api/chat', chat)
                seconds = round(time.monotonic()-started, 3)
                assert status == 200 and re.search(r'\b4\b', answer.get('text', '')), answer
                assert request(data={'action': 'stop', 'id': 'lfm3'})[0] == 200
                assert request('/api/chat', chat)[0] == 503
                report = {'passed': True, 'repository': 'LiquidAI/LFM3-1.7B', 'revision': REVISION,
                          'lighterExecutable': str(binary), 'inferenceSeconds': seconds, 'answer': answer,
                          'checks': ['protected-management-HTTP', 'route-health-diagnostic', 'save-does-not-start', 'explicit-native-start',
                                     'local-default-fallback', 'text-part-adapter', 'actual-native-inference',
                                     'current-route-selection', 'explicit-stop', 'stopped-model-denial']}
                if args.report:
                    args.report.write_text(json.dumps(report, indent=2)+'\n')
                print(json.dumps(report))
            finally:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                process.stdout.close()


if __name__ == '__main__':
    main()
