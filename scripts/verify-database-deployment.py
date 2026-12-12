"""Disposable TLS/ASGI deployment smoke test; deterministic test identities only.

Requires installed uvicorn and openssl. Does not qualify an external OAuth server.
"""
import http.client
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def main():
    with tempfile.TemporaryDirectory(prefix='suitedb-tls-') as directory:
        temporary = Path(directory)
        cert, key = temporary/'cert.pem', temporary/'key.pem'
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                        '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
                        '-keyout', str(key), '-out', str(cert)], check=True, capture_output=True)
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
        resource = f'https://127.0.0.1:{port}'
        # Disposable RFC 7662 fixture: real verified TLS and client authentication.
        (temporary/'deployment_app.py').write_text('''
import base64,json,os,ssl,time
from urllib.parse import parse_qs
from codingagentlib.python.database import Database
from codingagentlib.python.database_asgi import DatabaseASGI
from codingagentlib.python.database_oauth import IntrospectionVerifier
resource = os.environ['TEST_RESOURCE']
verifier = IntrospectionVerifier(endpoint=resource+'/introspect', issuer=resource,
    client_id='database', client_secret='test-secret',
    ssl_context=ssl.create_default_context(cafile=os.environ['TEST_CA']),
    scope_grants={'read': {'read':['test']}, 'write': {'write':['test']}})
database_app = DatabaseASGI(Database(os.environ['TEST_DATABASE']), resource=resource,
    authorization_servers=[resource], verify_token=verifier)
async def app(scope, receive, send):
    if scope['type'] == 'http' and scope['path'] == '/leak':
        return await DatabaseASGI.respond(send,200,{'active':True,'iss':resource,'aud':resource,'sub':'redirected','exp':time.time()+60,'scope':'write'})
    if scope['type'] != 'http' or scope['path'] != '/introspect':
        return await database_app(scope,receive,send)
    headers = dict(scope['headers'])
    expected = b'Basic '+base64.b64encode(b'database:test-secret')
    if scope['method'] != 'POST' or headers.get(b'authorization') != expected:
        return await DatabaseASGI.respond(send,401,{'error':'client authentication required'})
    raw=b''
    while True:
        event=await receive();raw+=event.get('body',b'')
        if not event.get('more_body'):break
    token=parse_qs(raw.decode()).get('token',[''])[0]
    if token=='redirect':
        return await DatabaseASGI.respond(send,302,{},[(b'location',(resource+'/leak').encode())])
    if token not in ['test-writer','test-reader','wrong-audience','expired','wrong-issuer','revoked']:
        return await DatabaseASGI.respond(send,200,{'active':False})
    claims={'active':token!='revoked','iss':resource,'aud':resource,'sub':'test-user',
            'exp':time.time()+60,'scope':'write' if token=='test-writer' else 'read'}
    if token=='wrong-audience':claims['aud']='https://unrelated.example'
    if token=='wrong-issuer':claims['iss']='https://unrelated.example'
    if token=='expired':claims['exp']=time.time()-1
    await DatabaseASGI.respond(send,200,claims)
''')
        independent = '--oauthlib' in sys.argv
        if independent:
            (temporary/'deployment_app.py').write_text('''
import os
from scripts.database_oauthlib_peer import create_app
app=create_app(os.environ['TEST_DATABASE'],os.environ['TEST_RESOURCE'],os.environ['TEST_CA'])
''')
        host_config = temporary/'host.json'
        host_config.write_text(json.dumps({'database':str(temporary/'data.sqlite'), 'resource':resource,
            'issuer':resource, 'introspectionEndpoint':resource+'/introspect', 'clientId':'database',
            'caFile':str(cert), 'scopeGrants':{'read':{'read':['test']},'write':{'write':['test']}}}))
        environment = {**os.environ, 'PYTHONPATH': str(ROOT), 'TEST_DATABASE': str(temporary/'data.sqlite'), 'TEST_RESOURCE': resource, 'TEST_CA': str(cert),
                       'SUITEDB_CONFIG':str(host_config), 'SUITEDB_INTROSPECTION_SECRET':'test-secret'}
        with (temporary/'server.log').open('w+') as logs:
            server = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'deployment_app:app', '--app-dir', str(temporary),
                                       '--fd', str(listener.fileno()), '--ssl-certfile', str(cert), '--ssl-keyfile', str(key),
                                       '--no-proxy-headers', '--no-access-log'], env=environment, pass_fds=(listener.fileno(),), stdout=logs, stderr=logs)
            listener.close()
            context = ssl.create_default_context(cafile=str(cert))
            issued = {}
            def request(command=None, token='', path='/api/database', method='POST'):
                connection = http.client.HTTPSConnection('127.0.0.1', port, context=context, timeout=2)
                try:
                    connection.request(method, path, json.dumps(command), {'Content-Type': 'application/json', 'Authorization': 'Bearer '+issued.get(token, token)})
                    response = connection.getresponse()
                    return response.status, json.loads(response.read())
                finally:
                    connection.close()
            try:
                deadline = time.monotonic()+15
                while True:
                    try:
                        probe = request(path='/.well-known/oauth-protected-resource', method='GET') if independent else request({'op': 'health'}, 'test-reader')
                        if probe[0] == 200:
                            break
                    except (OSError, http.client.HTTPException):
                        pass
                    if server.poll() is not None or time.monotonic() >= deadline:
                        logs.seek(0)
                        raise RuntimeError('ASGI startup failed: '+logs.read())
                    time.sleep(.05)
                def oauth(path, values):
                    import base64
                    from urllib.parse import urlencode
                    connection=http.client.HTTPSConnection('127.0.0.1',port,context=context,timeout=3)
                    try:
                        connection.request('POST',path,urlencode(values),{'Content-Type':'application/x-www-form-urlencoded',
                            'Authorization':'Basic '+base64.b64encode(b'database:test-secret').decode()})
                        response=connection.getresponse();data=response.read()
                        assert response.status==200,(response.status,data)
                        return json.loads(data) if data else {}
                    finally:
                        connection.close()
                if independent:
                    for label, scope in [('test-reader','read'),('test-writer','write')]:
                        issued[label]=oauth('/token',{'grant_type':'client_credentials','scope':scope})['access_token']
                for invalid in ('', 'wrong-audience', 'expired', 'wrong-issuer', 'revoked', 'redirect'):
                    assert request({'op': 'health'}, invalid)[0] == 401
                assert request(path='/.well-known/oauth-protected-resource', method='GET')[1]['resource'] == resource
                for identity, vector in [('a', [1, 0]), ('b', [0, 1])]:
                    assert request({'op': 'put', 'namespace': 'test', 'id': identity, 'vector': vector}, 'test-writer')[0] == 200
                assert request({'op': 'link', 'namespace': 'test', 'source': 'a', 'target': 'b', 'label': 'uses'}, 'test-writer')[0] == 200
                assert request({'op': 'search', 'namespace': 'test', 'vector': [1, 0]}, 'test-reader')[1]['matches'][0]['id'] == 'a'
                assert request({'op': 'traverse', 'namespace': 'test', 'id': 'a'}, 'test-reader')[1]['ids'] == ['a', 'b']
                assert request({'op':'edges','namespace':'test','source':'a'},'test-reader')[1]['edges'][0]['label']=='uses'
                assert request({'op': 'delete', 'namespace': 'test', 'id': 'a'}, 'test-reader')[0] == 403
                edge={'namespace':'test','source':'a','target':'b','label':'uses','op':'unlink'}
                assert request(edge,'test-reader')[0]==403
                assert request(edge,'test-writer')[1]['unlinked'] is True
                assert request({'op':'edges','namespace':'test'},'test-reader')[1]['edges']==[]
                assert request({'op': 'get', 'namespace': 'other', 'id': 'a'}, 'test-writer')[0] == 403
                if independent:
                    oauth('/revoke',{'token':issued['test-reader'],'token_type_hint':'access_token'})
                    assert request({'op':'health'},'test-reader')[0]==401
                    import oauthlib
                    print(json.dumps({'passed':True,'implementation':'OAuthLib','version':oauthlib.__version__,
                        'checks':['client-credentials-grant','TLS-introspection','scope-grants','configured-host-factory','database-vector-graph',
                                  'read-only-denial','namespace-denial','edge-query','edge-removal','token-revocation'],
                        'scope':'Independent OAuthLib protocol engine with test validator hooks over real TLS; not a public identity-provider deployment'}))
                    return
                import asyncio
                from codingagentlib.python.database_oauth import IntrospectionVerifier
                options = dict(endpoint=resource+'/introspect', issuer=resource, client_id='database', client_secret='wrong-secret', scope_grants={})
                assert asyncio.run(IntrospectionVerifier(**options, ssl_context=context)('test-reader', resource)) is None
                options['client_secret']='test-secret'
                assert asyncio.run(IntrospectionVerifier(**options)('test-reader', resource)) is None
                print(json.dumps({'passed': True, 'checks': ['verified-TLS', 'ASGI-server', 'authentication', 'resource-discovery', 'vector-search', 'graph-traversal', 'read-only-denial', 'namespace-denial', 'edge-query', 'edge-removal', 'TLS-introspection', 'client-authentication', 'audience-denial', 'issuer-denial', 'expiry-denial', 'revocation-denial', 'redirect-denial', 'invalid-client-denial', 'untrusted-certificate-denial'], 'scope': 'Local TLS ASGI host and RFC 7662 fixture; not external identity-provider qualification'}))
            finally:
                server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()


if __name__ == '__main__':
    main()
