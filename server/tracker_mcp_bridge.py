"""Same-origin task tracker HTTP adapter for the Rust tracker MCP server."""
import ipaddress
import json
import os
import pathlib
import subprocess


ROOT = pathlib.Path(__file__).resolve().parent.parent


def _server_command():
    executable = 'tracker-mcp-server.exe' if os.name == 'nt' else 'tracker-mcp-server'
    targets = [ROOT / 'mcp-server' / 'target' / mode / executable for mode in ('release', 'debug')]
    for candidate in targets:
        if candidate.is_file():
            return [str(candidate)]
    return None


def _call_tool(action, arguments):
    command = _server_command()
    if not command:
        raise RuntimeError('Rust tracker MCP is not built. Run cargo build --release --locked --manifest-path mcp-server/tracker/Cargo.toml from the repository root.')
    tool = {'list': 'tracker_list_issues', 'update': 'tracker_update_issue'}.get(action, 'tracker_create_issue')
    frames = [
        {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
            'protocolVersion': '2025-11-25', 'capabilities': {},
            'clientInfo': {'name': 'suite-task-tracker-bridge', 'version': '1.0.0'},
        }},
        {'jsonrpc': '2.0', 'method': 'notifications/initialized', 'params': {}},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': tool, 'arguments': arguments}},
    ]
    payload = ''.join(json.dumps(frame, separators=(',', ':')) + '\n' for frame in frames)
    try:
        completed = subprocess.run(
            command, input=payload, text=True, capture_output=True,
            timeout=60, cwd=ROOT, check=False,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError('Tracker MCP timed out. A write may have reached the service; inspect the destination before retrying.') from None
    except OSError:
        raise RuntimeError('Could not start the Rust tracker MCP server.') from None
    if completed.returncode != 0:
        raise RuntimeError('Rust tracker MCP stopped unexpectedly. Inspect the destination before retrying a write.')
    replies = []
    for line in completed.stdout.splitlines():
        try:
            frame = json.loads(line)
        except (ValueError, TypeError):
            continue
        if frame.get('id') == 2:
            replies.append(frame)
    if not replies:
        raise RuntimeError('Rust tracker MCP did not return the tool result. Inspect the destination before retrying a write.')
    reply = replies[-1]
    if 'error' in reply:
        raise RuntimeError('Rust tracker MCP could not process the request.')
    result = reply.get('result')
    if not isinstance(result, dict):
        raise RuntimeError('Rust tracker MCP returned an invalid result.')
    if result.get('isError'):
        content = result.get('content') or []
        message = content[0].get('text', '') if content and isinstance(content[0], dict) else ''
        raise ValueError(message[:300] or 'Tracker request failed.')
    structured = result.get('structuredContent')
    if isinstance(structured, dict):
        return structured
    content = result.get('content') or []
    if content and isinstance(content[0], dict):
        try:
            parsed = json.loads(content[0].get('text', ''))
            if isinstance(parsed, dict):
                return parsed
        except (ValueError, TypeError):
            pass
    raise RuntimeError('Rust tracker MCP returned an invalid result.')


def handle(handler):
    try:
        peer = ipaddress.ip_address(handler.client_address[0])
        mapped = getattr(peer, 'ipv4_mapped', None)
        peer_is_loopback = peer.is_loopback or (mapped is not None and mapped.is_loopback)
    except ValueError:
        peer_is_loopback = False
    if not peer_is_loopback or not handler.local_admin() or handler.headers.get('X-Architex-Request') != '1':
        handler.send_json(403, {'error': 'Tracker integration requires the same localhost suite origin.'})
        return
    if handler.headers.get_content_type() != 'application/json':
        handler.send_json(415, {'error': 'Use application/json.'})
        return
    try:
        size = int(handler.headers.get('Content-Length', '0'))
        if not 0 < size <= 20000:
            raise ValueError('Tracker request must be between 1 byte and 20 KB.')
        data = json.loads(handler.rfile.read(size))
        if not isinstance(data, dict):
            raise ValueError('Invalid tracker request.')
        action = data.get('action', 'create')
        if action not in {'create', 'send', 'update', 'list'}:
            raise ValueError('Choose create, update, or list.')
        arguments = {key: value for key, value in data.items() if key != 'action'}
        result = _call_tool('list' if action == 'list' else 'update' if action == 'update' else 'create', arguments)
        handler.send_json(200, result)
    except (ValueError, TypeError, KeyError, UnicodeError, json.JSONDecodeError) as error:
        handler.send_json(400, {'error': str(error)[:300]})
    except RuntimeError as error:
        handler.send_json(503, {'error': str(error)[:300]})

