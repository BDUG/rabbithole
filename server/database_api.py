"""Same-origin SuiteDB HTTP boundary, shared by all suite applications."""
import json
import ipaddress
import socket
import threading
import sqlite3
from codingagentlib.python.database import DatabaseConflict


SLOTS = threading.BoundedSemaphore(8)


def handle(handler):
    if not SLOTS.acquire(blocking=False):
        handler.send_json(503, {'error': 'Database request capacity reached'})
        return
    try:
        return _handle(handler)
    finally:
        SLOTS.release()


def _handle(handler):
    if not ipaddress.ip_address(handler.client_address[0]).is_loopback or not handler.local_admin() or handler.headers.get('X-Architex-Request') != '1':
        handler.send_json(403, {'error': 'Use the same localhost suite origin'})
        return
    database = getattr(handler.server, 'database', None)
    if database is None:
        handler.send_json(503, {'error': 'SuiteDB is unavailable'})
        return
    try:
        if handler.headers.get_content_type() != 'application/json':
            raise ValueError('Use application/json')
        if handler.headers.get('Transfer-Encoding'):
            raise ValueError('Transfer encoding is unsupported')
        size = int(handler.headers.get('Content-Length', '0'))
        if not 0 < size <= 1048576:
            raise ValueError('Request must be 1..1048576 bytes')
        handler.connection.settimeout(10)
        payload = handler.rfile.read(size)
        if len(payload) != size:
            raise ValueError('Incomplete request body')
        data = json.loads(payload)
        if handler.path == '/api/database/mcp':
            from codingagentlib.python.database_mcp import DatabaseMCP
            accept = handler.headers.get('Accept', '')
            if not all(kind in accept for kind in ('application/json', 'text/event-stream')):
                raise ValueError('MCP requires JSON and event-stream Accept types')
            status, result = DatabaseMCP(database).frame(data, handler.headers)
            handler.send_json(status, result)
        else:
            handler.send_json(200, database.dispatch(data))
    except (socket.timeout, TimeoutError):
        handler.send_json(408, {'error': 'Database request body timed out'})
    except DatabaseConflict:
        handler.send_json(409, {'error': 'Document revision conflict'})
    except (ValueError, TypeError, UnicodeError, OverflowError, RecursionError) as error:
        handler.send_json(400, {'error': str(error)[:256]})
    except sqlite3.OperationalError:
        handler.send_json(503, {'error': 'Database temporarily unavailable'})
    except (sqlite3.DatabaseError, OSError):
        handler.send_json(500, {'error': 'Database storage failure'})
