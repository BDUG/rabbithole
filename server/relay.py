#!/usr/bin/env python3
"""Static TLAL suite server and same-origin, non-persistent AI request relay."""
from __future__ import annotations
import argparse
import ipaddress
import socket
import threading
import time
import uuid
import http.client
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import re
from server import http_trace
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ssl
import os
import sys
sys.dont_write_bytecode = True
from . import relay_config
from .model_hosting import HostingUnavailable
import urllib.error
import urllib.parse
import urllib.request

MAX_REQUEST = 2 * 1024 * 1024
ALLOWED_HEADERS = {'content-type', 'authorization', 'x-goog-api-key', 'x-title'}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def validate_request(data):
    if not isinstance(data, dict) or set(data) not in ({'url', 'headers', 'body'},{'url','headers','body','payload'}):
        raise ValueError('Expected a chat request with url, headers and body')
    if not isinstance(data['url'], str) or len(data['url']) > 2000:
        raise ValueError('Invalid provider URL')
    if any(c.isspace() or ord(c)<32 or ord(c)==127 for c in data['url']):
        raise ValueError('Provider URL must not contain spaces or control characters')
    url = urllib.parse.urlsplit(data['url'])
    hostname = url.hostname or ''
    try:
        loopback = hostname == 'localhost' or ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        loopback = hostname == 'localhost'
    if url.scheme != 'https' and not (url.scheme == 'http' and loopback):
        raise ValueError('Provider URLs must use HTTPS, or loopback HTTP')
    if not hostname or url.username or url.password or url.fragment:
        raise ValueError('Provider URL must not contain credentials or fragments')
    if not (url.path.endswith('/chat/completions') or url.path.endswith(':generateContent') or url.path.endswith('/text/chat') or url.path.endswith('/converse')):
        raise ValueError('Use a complete chat/completions, generateContent, text/chat or Bedrock Converse endpoint')
    if not isinstance(data['headers'], dict) or not isinstance(data['body'], dict):
        raise ValueError('Invalid provider headers or chat body')
    headers = {}
    for key, value in data['headers'].items():
        # Protocol headers keep their fixed allowlist; configured extra headers
        # are accepted only as strict tokens outside the reserved set.
        permitted = isinstance(key, str) and (key.lower() in ALLOWED_HEADERS or (
            relay_config.HEADER_NAME.match(key) and key.lower() not in relay_config.FORBIDDEN_HEADERS))
        if not permitted or not isinstance(value, str) or len(value) > 10000 or '\r' in value or '\n' in value:
            raise ValueError('Unsupported provider header')
        headers[key] = value
    if not any(key.lower() == 'content-type' and value == 'application/json' for key, value in headers.items()):
        raise ValueError('Chat requests require application/json')
    body = data['body']
    if not any(isinstance(body.get(field), (list, str)) for field in ('messages', 'contents', 'text')):
        raise ValueError('Chat request has no conversation')
    payload=data.get('payload')
    if payload is not None and not isinstance(payload,bytes): raise ValueError('Invalid provider request payload')
    return data['url'], headers, payload if payload is not None else json.dumps(body).encode('utf-8')

def validate_origin(value):
    url = urllib.parse.urlsplit(value)
    if url.scheme not in {'http', 'https'} or not url.hostname or url.username or url.password or url.path not in {'', '/'} or url.query or url.fragment:
        raise ValueError('Use an exact http(s) origin without a path, credentials or wildcards')
    if '*' in value:
        raise ValueError('Wildcard origins are not allowed')
    return f'{url.scheme}://{url.netloc}'

class Handler(SimpleHTTPRequestHandler):
    def inference_log(self, status):
        elapsed = time.monotonic() - self.inference_started
        print(f"[inference {self.inference_id}] {status} elapsed={elapsed:.1f}s", flush=True)

    def cors_origin(self):
        origin = self.headers.get('Origin')
        return origin if origin and origin in (getattr(self.server, 'allowed_origins', set()) | set(self.server.store.snapshot().get('allowedOrigins',[]) if hasattr(self.server,'store') else [])) else None

    def do_OPTIONS(self):
        origin = self.cors_origin()
        requested = {h.strip().lower() for h in self.headers.get('Access-Control-Request-Headers', '').split(',') if h.strip()}
        method = self.headers.get('Access-Control-Request-Method')
        if not origin or self.path not in {'/api/chat', '/api/images', '/api/health'} or method not in ({'POST'} if self.path in {'/api/chat','/api/images'} else {'GET'}) or not requested.issubset({'content-type', 'x-architex-request'}):
            self.send_json(403, {'error': 'Origin, route, method or headers not allowed for CORS'})
            return
        self.send_response(204)
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Architex-Request')
        self.send_header('Access-Control-Max-Age', '600')
        if self.headers.get('Access-Control-Request-Private-Network') == 'true':
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        if self.path.startswith('/api/'):
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Vary', 'Origin')
            if self.path in {'/api/chat','/api/images','/api/health'} and self.cors_origin():
                self.send_header('Access-Control-Allow-Origin', self.cors_origin())
        super().end_headers()

    def send_json(self, status, body):
        if getattr(self, 'inference_id', None):
            detail = body.get('code', 'request_error') if isinstance(body, dict) else 'request_error'
            self.inference_log('completed HTTP 200' if status == 200 else f'failed HTTP {status} code={detail}')
            self.inference_id = None
        if isinstance(body,dict) and getattr(self,'provider_trace',None) is not None and self.path=='/api/chat':
            body={**body,'httpTrace':self.provider_trace}
        payload = json.dumps(body).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def handle_one_request(self):
        # A browser may cancel a request while an upstream model is still
        # responding. Treat disconnects while writing the HTTP response as a
        # normal closed connection instead of letting socketserver print a
        # traceback for the expected BrokenPipeError/ConnectionResetError.
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def local_admin(self):
        host=self.headers.get('Host','')
        return urllib.parse.urlsplit('http://'+host).hostname in {'localhost','127.0.0.1','::1'} and self.headers.get('Origin','http://'+host)=='http://'+host and self.headers.get('Sec-Fetch-Site')!='cross-site'

    def send_head(self):
        # A custom --config file must never be exposed by the static file server.
        if hasattr(self.server,'store') and Path(self.translate_path(self.path)).resolve()==self.server.store.path.resolve():
            self.send_error(404)
            return None
        return super().send_head()

    def do_GET(self):
        if self.path == '/api/health':
            profile = self.server.store.active() if hasattr(self.server, 'store') else {}
            self.send_json(200, {'service':'tlal-relay','chatRelay':True,'protocolVersion':2,'multimodalVersion':1,'agentHandoff':self.server.store.handoff() if hasattr(self.server,'store') else {},'modelProfiles':self.server.store.model_profiles() if hasattr(self.server,'store') else [],'activeProfileId':self.server.store.active().get('id') if hasattr(self.server,'store') else None,'agentCollaboration':self.server.store.collaboration() if hasattr(self.server,'store') else {'mode':'off'},'providerDiagnosticsVersion':1,'inputModelRouting':bool(getattr(self.server,'model_hosting',None) and self.server.model_hosting.has_routes()),'providerConfigured':bool(profile.get('apiKey')) or profile.get('provider')=='litellm'})
        elif self.path.startswith('/api/admin/'):
            if not self.local_admin() or self.headers.get('X-Architex-Admin')!='1':
                self.send_json(403,{'error':'Provider administration is available only from the relay UI on its own local origin'})
                return
            if self.path in {'/api/admin/config','/api/admin/export'}:
                self.send_json(200,self.server.store.snapshot())
            else: self.send_json(404,{'error':'Unknown administration route'})
        elif self.path.startswith('/api/'):
            self.send_json(404, {'error':'Unknown API route'})
        elif self.path in {'/relay','/relay/'}:
            self.path='/server/ui/relay.html'
            super().do_GET()
        else: super().do_GET()

    def do_POST(self):
        self.provider_trace=None
        self.inference_id=None
        history_token_stats=None
        admin=self.path.startswith('/api/admin/')
        if self.path not in {'/api/chat','/api/admin/config','/api/admin/import','/api/admin/export','/api/admin/test'}:
            self.send_json(404, {'error':'Unknown API route'})
            return
        if admin:
            if not self.local_admin() or self.headers.get('X-Architex-Admin')!='1':
                self.send_json(403,{'error':'Use the relay settings UI on its own local origin'})
                return
        else:
            host=self.headers.get('Host','')
            origin=self.headers.get('Origin')
            local=urllib.parse.urlsplit('http://'+host).hostname in {'localhost','127.0.0.1','::1'}
            if not local or self.headers.get('X-Architex-Request')!='1' or (origin and origin!='http://'+host and not self.cors_origin()) or (self.headers.get('Sec-Fetch-Site')=='cross-site' and not self.cors_origin()):
                self.send_json(403,{'error':'Use the local relay or configure its exact allowed app origin in relay settings'})
                return
        if self.headers.get_content_type()!='application/json':
            self.send_json(415,{'error':'Use application/json'})
            return
        try:
            size=int(self.headers.get('Content-Length','0'))
            if size<=0 or (admin and size>MAX_REQUEST): raise ValueError('Invalid request size')
            data=json.loads(self.rfile.read(size))
            if not admin:
                self.inference_id = uuid.uuid4().hex[:8]
                self.inference_started = time.monotonic()
                count = len(data.get('messages', [])) if isinstance(data, dict) and isinstance(data.get('messages'), list) else 0
                self.inference_log(f'received request POST /api/chat bytes={size} messages={count}')
            if admin and self.path in {'/api/admin/config','/api/admin/import'}:
                if not isinstance(data,dict): raise ValueError('Invalid configuration')
                data['allowedOrigins']=[validate_origin(o) for o in data.get('allowedOrigins',[])]
                self.server.store.save(data,keep_keys=self.path!='/api/admin/import')
                self.send_json(200,self.server.store.snapshot())
                return
            if admin and self.path=='/api/admin/export':
                self.send_json(200,self.server.store.snapshot(secrets=data.get('includeKeys') is True))
                return
            if admin:
                profile=self.server.store.active()
                messages=[{'role':'user','content':'Reply with OK.'}]
            else:
                # routingRevision is ignored for compatibility with installed
                # extension builds; current routes are always read per request.
                if not isinstance(data,dict) or not {'messages'}<=set(data) or set(data)-{'messages','app','modalities','trace','profileId','profileRevision','routingRevision','sessionSkills','historyTokenBudget'}: raise ValueError('Send messages and an optional app ID; provider configuration belongs to the relay')
                if 'trace' in data and not isinstance(data['trace'],bool):raise ValueError('trace must be boolean')
                if 'historyTokenBudget' in data and (type(data['historyTokenBudget']) is not int or not 256<=data['historyTokenBudget']<=16384):raise ValueError('Wisper history token budget must be between 256 and 16384')
                if 'profileId' in data and (not isinstance(data['profileId'],str) or not data['profileId']):raise ValueError('Invalid provider profile ID')
                if 'sessionSkills' in data:
                    skills=data['sessionSkills']
                    if not isinstance(skills,list) or len(skills)>20:raise ValueError('Send at most 20 session skills')
                    total=0
                    for skill in skills:
                        if not isinstance(skill,dict) or set(skill)-{'id','name','description','content','contentHash','enabled'}:raise ValueError('Invalid session skill')
                        if not isinstance(skill.get('id'),str) or not skill['id'] or len(skill['id'])>120 or not isinstance(skill.get('name'),str) or not skill['name'].strip() or len(skill['name'])>200 or not isinstance(skill.get('content'),str) or not skill['content'].strip() or len(skill['content'])>20000:raise ValueError('Invalid session skill fields')
                        if 'description' in skill and (not isinstance(skill['description'],str) or len(skill['description'])>500):raise ValueError('Invalid session skill description')
                        if 'contentHash' in skill and (not isinstance(skill['contentHash'],str) or re.fullmatch(r'[a-f0-9]{64}',skill['contentHash']) is None):raise ValueError('Invalid session skill revision')
                        if 'enabled' in skill and not isinstance(skill['enabled'],bool):raise ValueError('Invalid session skill state')
                        total+=len(skill['content'].encode('utf-8'))
                    if len({skill['id'] for skill in skills})!=len(skills):raise ValueError('Session skill IDs must be unique')
                    if total>512000:raise ValueError('Session skill context exceeds 512 KB')
                hosting=getattr(self.server,'model_hosting',None)
                requested_profile=self.server.store.active(data.get('profileId'))
                local_profile=bool(requested_profile and requested_profile.get('provider')=='local')
                if local_profile:
                    if not hosting or not hosting.has_routes():raise HostingUnavailable('Configure a default Lighter model in the Local profile settings first.')
                    if 'profileRevision' in data and data['profileRevision']!=relay_config.profile_identity(requested_profile):raise ValueError('Saved model profile changed. Reload policy or start a new session.')
                    profile=hosting.select_profile(data['messages'],force_local=True)
                elif hosting and hosting.has_routes() and 'profileId' not in data:
                    profile=hosting.select_profile(data['messages'])
                else:
                    profile=requested_profile or self.server.store.active()
                if 'profileRevision' in data and not local_profile and data['profileRevision']!=relay_config.profile_identity(profile):raise ValueError('Saved model profile changed. Reload policy or start a new session.')
                messages=data['messages']
                if 'historyTokenBudget' in data:
                    from server.wisper_context import project_messages
                    messages,history_token_stats=project_messages(messages,data['historyTokenBudget'])
                if hasattr(self.server,'skill_catalog'):
                    from server.skill_api import augment
                    messages,_=augment(self.server.skill_catalog,data,messages)
            built=relay_config.build(profile,messages,None if admin else data.get('modalities'))
            url,headers,body=validate_request(built)
            request_payload=built.get('payload') or body
        except HostingUnavailable as error:
            self.send_json(503,{'error':str(error),'code':'local_model_unavailable'})
            return
        except (ValueError,TypeError,UnicodeDecodeError,KeyError,OSError) as error:
            self.send_json(400,{'error':str(error) if isinstance(error,ValueError) else 'Invalid relay request or configuration storage unavailable'})
            return
        self.provider_trace=http_trace.trace(url,headers,body) if not admin and data.get('trace') is True else None
        stopped = threading.Event()
        if self.inference_id:
            self.inference_log('running; waiting for provider')
            def progress():
                while not stopped.wait(15):
                    if self.inference_id:
                        self.inference_log('running; waiting for provider')
            threading.Thread(target=progress, daemon=True).start()
        try:
            opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))
            req = urllib.request.Request(url, data=request_payload, headers=headers, method='POST')
            with opener.open(req, timeout=None) as response:
                payload = response.read()
                if self.provider_trace is not None:http_trace.response(self.provider_trace,response.status,response.headers,payload)
            parsed = json.loads(payload)
            if not isinstance(parsed, dict):
                raise ValueError('Provider response is not an object')
            result=relay_config.response_content(profile,parsed)
            if history_token_stats is not None:result['wisperHistory']=history_token_stats
            self.send_json(200,result)
        except urllib.error.HTTPError as error:
            if self.provider_trace is not None:
                try:http_trace.response(self.provider_trace,error.code,error.headers,error.read())
                except OSError:self.provider_trace['error']={'message':'Provider error body unavailable'}
            hints = {
                400: 'Check the model, protocol, token limit, context size and supported input/output modalities in relay settings.',
                401: 'Check the API key in relay provider settings.',
                403: 'Check provider access, account permissions and the relay server network policy.',
                404: 'Check the complete endpoint URL and model name in relay settings.',
                408: 'Provider timed out. Try a smaller request or retry later.',
                429: 'Provider rate limit or quota exceeded. Check billing or retry later.',
            }
            failure = {'error': f'Provider request failed (HTTP {error.code}). '+hints.get(error.code, 'Check provider availability and relay settings.'), 'code':'provider_http_error', 'providerStatus':error.code}
            retry_after = error.headers.get('Retry-After') if error.headers else None
            if retry_after:
                retry_after = retry_after.strip()
                try:
                    if retry_after.isdigit() and len(retry_after) <= 9:
                        seconds = int(retry_after)
                    else:
                        reset = parsedate_to_datetime(retry_after)
                        if reset.tzinfo is None: reset = reset.replace(tzinfo=timezone.utc)
                        seconds = max(0, int((reset - datetime.now(timezone.utc)).total_seconds() + 0.999))
                    if seconds <= 366 * 24 * 60 * 60: failure['retryAfter'] = str(seconds)
                except (TypeError, ValueError, OverflowError):
                    pass
            self.send_json(502, failure)
        except relay_config.ProviderResponseError as error:
            self.send_json(502, {'error':str(error), 'code':error.code})
        except (json.JSONDecodeError, UnicodeDecodeError):
            self.send_json(502, {'error':'Provider returned invalid JSON. Check that the relay endpoint is a non-streaming chat API, not a website or login page.', 'code':'provider_invalid_json'})
        except (BrokenPipeError, ConnectionResetError):
            # The client went away while send_json was writing the response.
            # Do not try to send a second response through the closed socket.
            pass
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as error:
            if self.provider_trace is not None:self.provider_trace.update(error={'type':type(error).__name__,'message':'Provider transport failed'},elapsedMs=round((__import__('time').time()-self.provider_trace['startedAt'])*1000))
            reason = error.reason if isinstance(error, urllib.error.URLError) else error
            if isinstance(reason, ssl.SSLError):
                code, message = 'provider_tls_error', 'TLS verification failed between the relay and provider. Install the required trusted CA certificates on the relay server; keep certificate verification enabled.'
            elif isinstance(reason, (TimeoutError, socket.timeout)):
                code, message = 'provider_timeout', 'Provider request timed out. Try a smaller app or request, or retry when the provider is available.'
            elif isinstance(reason, socket.gaierror):
                code, message = 'provider_dns_error', 'Relay could not resolve the provider hostname. Check the endpoint hostname, server DNS and outbound network policy.'
            elif isinstance(reason, ConnectionRefusedError):
                code, message = 'provider_connection_refused', 'Provider connection was refused. Check that the configured provider or local gateway is running and reachable from the relay server.'
            elif 'Tunnel connection failed: 403' in str(reason):
                code, message = 'provider_proxy_denied', 'The relay network proxy denied access to the provider. Allow the provider hostname in the relay server outbound network policy.'
            else:
                code, message = 'provider_connection_error', 'Relay could not complete the provider connection. Check the endpoint, proxy, outbound network policy and provider availability.'
            self.send_json(502, {'error':message, 'code':code})
        except (ValueError, IndexError, KeyError, TypeError, AttributeError):
            self.send_json(502, {'error':'Provider returned an unexpected response shape. Check the endpoint and protocol in relay settings.', 'code':'provider_response_invalid'})
        finally:
            stopped.set()

