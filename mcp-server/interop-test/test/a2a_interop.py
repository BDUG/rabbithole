"""Independent A2A SDK peers against the production Python server and client."""
import asyncio
import hashlib
from importlib.metadata import version
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[3]
SDK_PATH = os.environ.get('A2A_SDK_PATH')
if SDK_PATH:
    sys.path.insert(0, SDK_PATH)
sys.path.insert(0, str(ROOT))

import httpx
from a2a.client import ClientConfig
from a2a.compat.v0_3.jsonrpc_transport import CompatJsonRpcTransport
from a2a.compat.v0_3.types import AgentCard as AgentCard03
from a2a.server.agent_execution import AgentExecutor
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.routes.jsonrpc_routes import create_jsonrpc_routes
from a2a.server.tasks import InMemoryTaskStore
from a2a.types import AgentCard, AgentCapabilities, AgentSkill, AgentInterface, Message, Part, Role, SendMessageRequest, GetTaskRequest, CancelTaskRequest
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
import uvicorn

from codingagentlib.python.a2a import A2AClient


class Echo(AgentExecutor):
    async def execute(self, context, event_queue):
        await event_queue.enqueue_event(Message(
            message_id=uuid.uuid4().hex,
            context_id=context.context_id,
            role=Role.ROLE_AGENT,
            parts=[Part(text='official peer: ' + context.get_user_input())]
        ))

    async def cancel(self, context, event_queue):
        return None


class Auth(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if request.headers.get('Authorization') != 'Bearer qualification-only':
            return JSONResponse({'error': 'Unauthorized'}, status_code=403)
        return await call_next(request)


def source_report_files():
    names = [
        'codingagentlib/javascript/a2a.js',
        'codingagentlib/python/a2a.py',
        'server/relay.py',
        'server/server.py',
        'mcp-server/interop-test/test/a2a_interop.py',
        'mcp-server/interop-test/test/requirements.txt'
    ]
    hasher = hashlib.sha256()
    for name in names:
        hasher.update(name.encode())
        hasher.update(b'\0')
        hasher.update((ROOT / name).read_bytes())
        hasher.update(b'\0')
    return names, hasher.hexdigest()


async def official_server_peer(results):
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    sock.listen(20)
    port = sock.getsockname()[1]
    card = AgentCard(
        name='Independent SDK peer',
        description='A2A interoperability fixture',
        version='1.0.0',
        supported_interfaces=[AgentInterface(url=f'http://127.0.0.1:{port}/rpc', protocol_binding='JSONRPC', protocol_version='1.0')],
        default_input_modes=['text/plain'],
        default_output_modes=['text/plain'],
        capabilities=AgentCapabilities(streaming=True),
        skills=[AgentSkill(id='echo', name='Echo', description='Echo qualification text', tags=['qualification'])]
    )
    handler = DefaultRequestHandler(Echo(), InMemoryTaskStore(), card)
    app = Starlette(routes=create_jsonrpc_routes(handler, '/rpc', enable_v0_3_compat=True))
    app.add_middleware(Auth)
    server = uvicorn.Server(uvicorn.Config(app, log_level='error', lifespan='off'))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        deadline = asyncio.get_running_loop().time() + 10
        while not server.started and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(.02)
        assert server.started, 'official A2A server did not start'
        url = f'http://127.0.0.1:{port}/rpc'
        client = A2AClient(url, headers={'Authorization': 'Bearer qualification-only'})
        reply = await asyncio.to_thread(client.send_task, 'reverse Python message')
        assert reply['parts'][0]['text'] == 'official peer: reverse Python message'
        results.append({
            'direction': 'repository Python client -> official SDK server',
            'transport': 'HTTP JSON-RPC A2A v0.3 compatibility',
            'status': 'passed',
            'coverage': ['Bearer auth', 'send task', 'typed task response']
        })

        program = "const {A2AClient}=require('./codingagentlib/javascript/a2a.js');new A2AClient({endpoint:process.argv[1],headers:{Authorization:'Bearer qualification-only'}}).sendTask('reverse JavaScript message').then(r=>{require('node:assert/strict').equal(r.parts[0].text,'official peer: reverse JavaScript message');console.log('PASS JS reverse A2A');}).catch(e=>{console.error(e);process.exitCode=1});"
        node = await asyncio.create_subprocess_exec(
            'node', '-e', program, url, cwd=ROOT,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        output, error = await asyncio.wait_for(node.communicate(), timeout=20)
        assert node.returncode == 0, error.decode(errors='replace')
        assert b'PASS JS reverse A2A' in output
        async with httpx.AsyncClient() as unauthorized:
            denied = await unauthorized.post(url, json={'jsonrpc': '2.0', 'id': 1, 'method': 'message/send'})
            assert denied.status_code == 403
        results.append({
            'direction': 'repository JavaScript client -> official SDK server',
            'transport': 'HTTP JSON-RPC A2A v0.3 compatibility',
            'status': 'passed',
            'coverage': ['Bearer auth', 'send task', 'unauthorized rejection']
        })
    finally:
        server.should_exit = True
        await task


async def production_server_peer(results):
    with tempfile.TemporaryDirectory(prefix='a2a-interop-') as temporary:
        folder = Path(temporary)
        child = subprocess.Popen(
            [sys.executable, '-u', 'server/server.py', '--port', '0', '--skills-offline',
             '--config', str(folder / 'providers.json'), '--search-config', str(folder / 'search.json'),
             '--agent-workspace', str(folder), '--agent-state-dir', str(folder / 'state')],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True
        )
        try:
            line = await asyncio.wait_for(asyncio.to_thread(child.stdout.readline), timeout=20)
            assert 'listening on ' in line, f'local server failed to announce its address: {line!r}'
            base = 'http://' + line.split('listening on ', 1)[1].strip()
            async with httpx.AsyncClient(headers={'X-Architex-Request': '1', 'Origin': base}, timeout=10) as http:
                card_response = await http.get(base + '/.well-known/agent.json')
                assert card_response.status_code == 200
                card = AgentCard03.model_validate(card_response.json())
                assert card.protocol_version == '0.3.0' and not card.capabilities.streaming

                transport = CompatJsonRpcTransport(http, None, base + '/api/a2a', is_shared_httpx=True)
                response = await transport.send_message(SendMessageRequest(message=Message(
                    message_id=uuid.uuid4().hex,
                    role=Role.ROLE_USER,
                    parts=[Part(text='independent SDK message')]
                )))
                assert response.task.id and response.task.context_id
                retrieved = await transport.get_task(GetTaskRequest(id=response.task.id))
                assert retrieved.id == response.task.id
                try:
                    await transport.cancel_task(CancelTaskRequest(id=response.task.id))
                except Exception:
                    pass
                else:
                    raise AssertionError('Completed task cancellation was accepted')

                invalid = await http.post(base + '/api/a2a', json={
                    'jsonrpc': '2.0', 'id': 7, 'method': 'message/send', 'params': []
                })
                assert invalid.json()['error']['code'] == -32602
                results.append({
                    'direction': 'official SDK client -> production Python server',
                    'transport': 'HTTP JSON-RPC A2A v0.3',
                    'status': 'passed',
                    'coverage': ['typed Agent Card', 'send/get task', 'terminal cancellation rejection', 'malformed params']
                })
        finally:
            child.terminate()
            try:
                await asyncio.wait_for(asyncio.to_thread(child.wait, 5), timeout=7)
            except asyncio.TimeoutError:
                child.kill()
                await asyncio.to_thread(child.wait)


async def main():
    results = []
    error = None
    try:
        await production_server_peer(results)
        await official_server_peer(results)
    except Exception as caught:
        error = caught
        results.append({'status': 'failed', 'error': f'{type(caught).__name__}: {caught}'})

    names, source_hash = source_report_files()
    report = {
        'schemaVersion': 1,
        'generatedAt': __import__('datetime').datetime.now(__import__('datetime').timezone.utc).isoformat(),
        'source': {
            'gitCommit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
            'scope': names,
            'fileCount': len(names),
            'sha256': source_hash
        },
        'environment': {
            'python': sys.version.split()[0],
            'client': 'a2a-sdk',
            'clientVersion': version('a2a-sdk'),
            'httpxVersion': version('httpx'),
            'uvicornVersion': version('uvicorn')
        },
        'protocol': 'A2A v0.3',
        'transport': 'HTTP JSON-RPC',
        'checks': results,
        'summary': {
            'total': len(results),
            'passed': sum(item.get('status') == 'passed' for item in results),
            'failed': sum(item.get('status') == 'failed' for item in results)
        },
        'limitations': ['Does not qualify A2A v1.0, streaming or push notifications, cross-platform hosting or remote CI.']
    }
    report_path = os.environ.get('A2A_INTEROP_REPORT') or (sys.argv[1] if len(sys.argv) > 1 else None)
    if report_path:
        destination = Path(report_path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report))
    if error:
        raise error


if __name__ == '__main__':
    asyncio.run(main())
