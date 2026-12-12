"""Local administrative boundary for model selection and explicit lifecycle."""
import ipaddress
import json
import socket

from server.model_hosting import HostingUnavailable


def handle(handler):
    if not ipaddress.ip_address(handler.client_address[0]).is_loopback or not handler.local_admin() or handler.headers.get('X-Architex-Admin') != '1':
        handler.send_json(403, {'error': 'Model hosting requires its same localhost admin origin'})
        return
    hosting = getattr(handler.server, 'model_hosting', None)
    if hosting is None:
        handler.send_json(503, {'error': 'Model hosting management is unavailable'})
        return
    try:
        if handler.command == 'GET':
            handler.send_json(200, hosting.snapshot())
            return
        if handler.headers.get_content_type() != 'application/json' or handler.headers.get('Transfer-Encoding'):
            raise ValueError('Use an ordinary application/json request')
        size = int(handler.headers.get('Content-Length', '0'))
        if not 0 < size <= 1048576:
            raise ValueError('Management body must be 1..1048576 bytes')
        handler.connection.settimeout(10)
        raw = handler.rfile.read(size)
        if len(raw) != size:
            raise ValueError('Incomplete management body')
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError('Expected management action object')
        action = data.get('action')
        if action == 'save' and set(data) == {'action', 'config'}:
            result = hosting.save(data['config'])
        elif action == 'inspect' and set(data) == {'action', 'repository'}:
            result = hosting.inspect(data['repository'])
        elif action in {'start', 'stop'} and set(data) == {'action', 'id'} and isinstance(data['id'], str):
            result = hosting.start(data['id']) if action == 'start' else hosting.stop(data['id'])
        else:
            raise ValueError('Choose inspect, save, start or stop with exact action fields')
        handler.send_json(202 if action == 'start' else 200, result)
    except HostingUnavailable as error:
        handler.send_json(503, {'error': str(error)})
    except (socket.timeout, TimeoutError):
        handler.send_json(408, {'error': 'Model hosting management request timed out'})
    except (ValueError, TypeError, UnicodeError, OverflowError, RecursionError) as error:
        handler.send_json(400, {'error': str(error)[:300]})
    except OSError:
        handler.send_json(503, {'error': 'Cannot access model hosting storage or launch the configured Lighter executable'})
