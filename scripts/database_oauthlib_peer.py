"""Test-only independent OAuthLib issuer for the SuiteDB TLS qualification script.

Not a deployment identity service. OAuthLib implements grant, introspection and
revocation protocol handling; this fixture supplies in-memory persistence/hooks.
"""
import base64
import hmac
import time
from types import SimpleNamespace

from oauthlib.oauth2 import RequestValidator, Server

from codingagentlib.python.database_asgi import DatabaseASGI
from codingagentlib.python.database_host import create_app as create_database_host


class Validator(RequestValidator):
    def __init__(self, resource):
        self.resource, self.tokens = resource, {}

    def client_authentication_required(self, request, *args, **kwargs):
        return True

    def authenticate_client(self, request, *args, **kwargs):
        expected = 'Basic '+base64.b64encode(b'database:test-secret').decode()
        if not hmac.compare_digest(request.headers.get('Authorization', ''), expected):
            return False
        request.client = SimpleNamespace(client_id='database')
        return True

    def validate_grant_type(self, client_id, grant_type, client, request, *args, **kwargs):
        return grant_type == 'client_credentials'

    def validate_scopes(self, client_id, scopes, client, request, *args, **kwargs):
        return set(scopes) <= {'read', 'write'}

    def get_default_scopes(self, client_id, request, *args, **kwargs):
        return ['read']

    def save_bearer_token(self, token, request, *args, **kwargs):
        self.tokens[token['access_token']] = {'iss': self.resource, 'aud': self.resource,
            'sub': request.client.client_id, 'exp': time.time()+token['expires_in'], 'scope': token['scope']}

    def introspect_token(self, token, token_type_hint, request, *args, **kwargs):
        claims = self.tokens.get(token)
        return dict(claims) if claims and claims['exp'] > time.time() else None

    def revoke_token(self, token, token_type_hint, request, *args, **kwargs):
        self.tokens.pop(token, None)


def create_app(database, resource, ca):
    issuer = Server(Validator(resource), token_expires_in=60)
    database_app = create_database_host()

    async def app(scope, receive, send):
        if scope['type'] != 'http' or scope['path'] not in {'/token', '/introspect', '/revoke'}:
            return await database_app(scope, receive, send)
        body = bytearray()
        while True:
            event = await receive()
            body.extend(event.get('body', b''))
            if len(body) > 32768:
                return await DatabaseASGI.respond(send, 400, {'error': 'Request too large'})
            if not event.get('more_body'):
                break
        headers = {key.decode().title(): value.decode() for key, value in scope['headers']}
        method = {'/token': issuer.create_token_response, '/introspect': issuer.create_introspect_response,
                  '/revoke': issuer.create_revocation_response}[scope['path']]
        response_headers, content, status = method(resource+scope['path'], http_method=scope['method'],
                                                    body=body.decode(), headers=headers)
        raw = content.encode()
        await send({'type': 'http.response.start', 'status': status, 'headers': [
            *((key.lower().encode(), value.encode()) for key, value in response_headers.items()),
            (b'content-length', str(len(raw)).encode())]})
        await send({'type': 'http.response.body', 'body': raw})
    return app
