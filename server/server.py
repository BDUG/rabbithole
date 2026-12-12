#!/usr/bin/env python3
"""Serve every desktop tool, AI provider relay, and reportiX web research."""
import argparse
import zipfile
import xml.etree.ElementTree as ET
import json
import os
import re
import signal
import sqlite3
import shutil
import sys
import threading
import urllib.parse
from pathlib import Path
from http.server import ThreadingHTTPServer
MCP_HTTP_LOCK = threading.RLock()
A2A_SERVER_LOCK = threading.RLock()


def _get_or_create_a2a_server(server, attribute, factory):
    """Publish one shared in-process A2A task store under concurrent first requests."""
    with A2A_SERVER_LOCK:
        instance = getattr(server, attribute, None)
        if instance is None:
            instance = factory()
            setattr(server, attribute, instance)
        return instance


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from server import relay, crawler, google_search, workflow_commands, agent_runtime, skill_catalog, skill_api, agentic_resource_catalog, image_provider, server_settings, wormhole_share
from server.relay import validate_origin
from server import projects, agent_state, presentation_render

SLOTS=threading.BoundedSemaphore(3)
class Handler(relay.Handler):
    def end_headers(self):
        if self.path.startswith(('/api/database','/api/model-hosting','/api/trackers','/api/agentic-resources')):
            self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('Referrer-Policy', 'same-origin')
        self.send_header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
        super().end_headers()
    def send_head(self):
        settings=getattr(self.server,'settings',None)
        if settings and (Path(self.translate_path(self.path)).resolve()==settings.path or Path(self.translate_path(self.path)).name.startswith('.server-settings-')):
            self.send_error(404);return None
        target=Path(self.translate_path(self.path)).resolve()
        hosting=getattr(self.server,'model_hosting',None)
        if hosting and (target == hosting.path or target.name.startswith('.model-hosting-')):
            self.send_error(404);return None
        storage=getattr(self.server,'projects',None)
        if storage and target.is_relative_to(storage.root):
            self.send_error(404);return None
        sharing=getattr(self.server,'wormhole_share',None)
        if sharing and target.is_relative_to(sharing.directory):
            self.send_error(404);return None
        if target.name=='google-device.json' or target.name.startswith('.google-device-'):
            self.send_error(404);return None
        if Path(self.translate_path(self.path)).resolve()==image_provider.config_path(self.server).resolve():
            self.send_error(404);return None

        if any(p in {'.suite-agent','.suite-skills','.codingagentlib-rust','.suite-wormhole'} for p in Path(self.translate_path(self.path)).parts):
            self.send_error(404);return None
        database=getattr(self.server,'database',None)
        if database and (str(target) in {str(database.path)+suffix for suffix in ('','-wal','-shm','-journal')} or (database.path.parent != ROOT and target.is_relative_to(database.path.parent))):
            self.send_error(404);return None
        catalog=getattr(self.server,'skill_catalog',None)
        if catalog and str(Path(self.translate_path(self.path)).resolve()) in {str(catalog.path.resolve())+suffix for suffix in ('','-wal','-shm','-journal')}:
            self.send_error(404);return None
        runtime=getattr(self.server,'agent_runtime',None)
        library=getattr(runtime,'tool_library',None)
        if library and str(target) in {str(library.path.resolve())+suffix for suffix in ('','-wal','-shm','-journal')}:
            self.send_error(404);return None
        if runtime and runtime.state and Path(self.translate_path(self.path)).resolve().is_relative_to(runtime.state.resolve()):
            self.send_error(404);return None
        if hasattr(self.server,'search_store') and Path(self.translate_path(self.path)).resolve()==self.server.search_store.path.resolve():
            self.send_error(404);return None
        return super().send_head()
    def do_DELETE(self):
        if self.path!='/api/mcp':self.send_error(404);return
        if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'MCP requires its same localhost origin'});return
        from server import mcp_http
        sessions=getattr(self.server,'mcp_sessions',None)
        identity=self.headers.get('Mcp-Session-Id')
        version_error=sessions.protocol_error(identity,self.headers.get('MCP-Protocol-Version')) if sessions and identity else None
        if version_error:mcp_http.send(self,400,{'error':version_error});return
        removed=sessions.close(identity) if sessions else False
        mcp_http.send(self,200 if removed else 404,{})

    def redirect_legacy_webapp(self):
        parsed=urllib.parse.urlsplit(self.path)
        decoded_path=urllib.parse.unquote(parsed.path)
        segments=[segment for segment in decoded_path.split('/') if segment]
        if not segments:return False
        static_root=Path(getattr(self.server,'static_root',ROOT))
        legacy=segments[0]=='webapps'
        app_index=1 if legacy else 0
        if len(segments)<=app_index:return False
        app=segments[app_index]
        if not app.endswith('iX'):return False
        direct=(static_root/app/'index.html').is_file()
        nested=(static_root/'webapps'/app/'index.html').is_file()
        if legacy and direct and not nested:
            suffix='/'.join(segments[app_index:])
            location='/'+suffix
        elif not legacy and nested and not direct:
            location='/webapps'+parsed.path
            if decoded_path=='/'+app and not parsed.path.endswith('/'):location+='/'
        else:return False
        if parsed.query:location+='?'+parsed.query
        self.send_response(308)
        self.send_header('Location',location)
        self.send_header('Content-Length','0')
        self.end_headers()
        return True

    def do_HEAD(self):
        if self.redirect_legacy_webapp():return
        return super().do_HEAD()

    def do_GET(self):
        if self.redirect_legacy_webapp():return
        if self.path=='/api/model-hosting':
            from server.model_hosting_api import handle
            handle(self);return
        if self.path=='/api/database/mcp':
            self.send_response(405);self.send_header('Allow','POST');self.end_headers();return
        if self.path=='/api/mcp':
            from server import mcp_http
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'MCP requires its same localhost origin'});return
            if not mcp_http.accepts_media_type(self.headers.get('Accept',''),'text/event-stream'):
                mcp_http.send(self,406,{'error':'Include text/event-stream in Accept'});return
            sessions=getattr(self.server,'mcp_sessions',None)
            mcp_http.stream(self,sessions,self.headers.get('Mcp-Session-Id'),self.headers.get('MCP-Protocol-Version'))
            return
        if self.path=='/api/agent/health':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Agent runtime requires its same localhost origin'});return
            self.send_json(200,self.server.agent_runtime.health());return
        if self.path=='/api/workflow/health':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Use the local suite origin'});return
            runner=getattr(self.server,'workflow_commands',None)
            self.send_json(200,{'commandsEnabled':bool(runner and runner.allowed),'commands':sorted(runner.allowed) if runner else [],'sandboxEnabled':bool(runner and runner.sandbox),'sandboxImage':runner.sandbox.default_image if runner and runner.sandbox else None});return
        if self.path=='/api/research/settings':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Use the local reportiX search settings UI'});return
            try:self.send_json(200,self.server.search_store.snapshot())
            except (ValueError,OSError):self.send_json(500,{'error':'Google search configuration is unavailable'})
            return
        if self.path=='/api/research/health':self.send_json(200,{'service':'reportix','protocolVersion':1});return
        if self.path in {'/.well-known/agent.json','/.well-known/agent-card.json'}:
            from codingagentlib.python.a2a import agent_card, agent_card_v1
            host=self.headers.get('Host','127.0.0.1:8000')
            if self.path=='/.well-known/agent-card.json':
                self.send_json(200,agent_card_v1(url=f'http://{host}/api/a2a/v1'))
            else:self.send_json(200,agent_card(url=f'http://{host}/api/a2a'))
            return
        if self.path.startswith('/api/agent/otel'):
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Agent telemetry requires its same localhost origin'});return
            from codingagentlib.python.otel_genai import GenAITracer, ReactOtelObserver
            qs=urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            sid=(qs.get('session') or [''])[0]
            tracer=GenAITracer()
            if sid:
                obs=ReactOtelObserver(tracer)
                s=self.server.agent_runtime.get(sid)
                obs.on_event({'kind':'start','sessionId':sid})
                for ev in s.get('events') or ():
                    obs.on_event(ev)
                obs.on_event({'kind':'done','sessionId':sid})
            self.send_json(200,tracer.export_otlp_json());return
        return super().do_GET()
    def do_POST(self):
        settings = getattr(self.server, 'settings', None)
        if self.path == '/api/admin/server-settings':
            if not self.local_admin() or self.headers.get('X-Architex-Admin') != '1':
                self.send_json(403, {'error':'Server settings require their same localhost origin'});return
            try:
                if self.headers.get_content_type() != 'application/json': raise ValueError('Use application/json')
                size = int(self.headers.get('Content-Length','0'))
                if not 0 < size <= 64000: raise ValueError('Invalid settings request size')
                self.send_json(200, settings.dispatch(json.loads(self.rfile.read(size))))
            except (ValueError, TypeError, UnicodeError) as error: self.send_json(400, {'error':str(error)})
            except OSError: self.send_json(500, {'error':'Cannot save server settings. Check private file access.'})
            return
        tracked = settings and (self.path.startswith('/api/agent') or self.path.startswith('/api/workflow'))
        if tracked:
            with settings.lock: settings.active_requests += 1
        try: return self._do_POST()
        finally:
            if tracked:
                with settings.lock: settings.active_requests -= 1

    def _do_POST(self):
        if self.path=='/api/trackers':
            from server.tracker_mcp_bridge import handle
            handle(self);return
        if self.path=='/api/web-model':
            from server.web_models import handle
            handle(self);return
        if self.path=='/api/model-hosting':
            from server.model_hosting_api import handle
            handle(self);return
        if self.path in {'/api/database','/api/database/mcp'}:
            from server.database_api import handle
            handle(self);return
        if self.path=='/api/presentix/render':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Use the local suite origin to render a presentation'});return
            try:
                size=int(self.headers.get('Content-Length','0'))
                if size<=0:raise ValueError('Choose a nonempty PPTX presentation')
                if self.headers.get_content_type()!='application/vnd.openxmlformats-officedocument.presentationml.presentation':raise ValueError('Upload a PPTX presentation')
                self.send_json(200,presentation_render.render(self.rfile.read(size)))
            except (ValueError,TypeError,KeyError,zipfile.BadZipFile,ET.ParseError) as error:self.send_json(400,{'error':str(error)})
            except OSError:self.send_json(503,{'error':'Presentation renderer is unavailable. Check LibreOffice and server permissions.'})
            return
        if self.path=='/api/projects':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Use the project manager on the same local suite origin'});return
            if self.headers.get_content_type()!='application/json':self.send_json(415,{'error':'Use application/json'});return
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=80*1024*1024:raise ValueError('Project request exceeds 80 MiB')
                self.send_json(200,self.server.projects.dispatch(json.loads(self.rfile.read(size))))
            except projects.Conflict as error:self.send_json(409,{'error':str(error)})
            except PermissionError as error:self.send_json(403,{'error':str(error)})
            except (ValueError,KeyError,TypeError,UnicodeError,RecursionError) as error:self.send_json(400,{'error':str(error)})
            except OSError as error:self.send_json(503,{'error':'Project storage unavailable: '+str(error)[:200]})
            return
        if self.path=='/api/wormhole':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'File sharing requires its same localhost origin'});return
            if self.headers.get_content_type()!='application/json':self.send_json(415,{'error':'Use application/json'});return
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=12*1024*1024:raise ValueError('Sharing request exceeds 12 MiB')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError('Use a JSON object')
                result=self.server.wormhole_share.dispatch(data)
                self.send_json(200,result)
            except (ValueError,KeyError,TypeError,UnicodeError,RecursionError) as error:self.send_json(400,{'error':str(error)})
            except (OSError,sqlite3.Error) as error:self.send_json(503,{'error':'Local sharing storage or worker is unavailable: '+str(error)[:200]})
            return
        if self.path in {'/api/images','/api/admin/images'}:
            admin=self.path=='/api/admin/images'
            host=self.headers.get('Host','');origin=self.headers.get('Origin')
            if admin:
                allowed=self.local_admin() and self.headers.get('X-Architex-Admin')=='1'
            else:
                allowed=urllib.parse.urlsplit('http://'+host).hostname in {'localhost','127.0.0.1','::1'} and self.headers.get('X-Architex-Request')=='1' and (not origin or origin=='http://'+host or self.cors_origin()) and (self.headers.get('Sec-Fetch-Site')!='cross-site' or self.cors_origin())
            if not allowed:self.send_json(403,{'error':'Use the local relay or its configured allowed origin'});return
            try:
                if self.headers.get_content_type()!='application/json':raise ValueError('Use application/json')
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=(100000 if admin else 40000000):raise ValueError('Image request is too large')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError('Expected image request object')
                result=(image_provider.load(self.server) if data.get('action')=='read' else image_provider.save(self.server,data)) if admin else image_provider.render(self.server,data)
                self.send_json(200,result)
            except (ValueError,UnicodeError) as e:self.send_json(400 if admin else 502,{'error':str(e)})
            except OSError:self.send_json(500,{'error':'Image settings could not be read or saved'})
            return

        if self.path=='/api/agentic-resources':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Agentic resource sources require their same localhost origin'});return
            try:
                if self.headers.get_content_type()!='application/json':raise ValueError('Use application/json')
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=64000:raise ValueError('Agentic resource request exceeds 64 KB')
                data=json.loads(self.rfile.read(size))
                self.send_json(200,agentic_resource_catalog.dispatch(data,self.server.agentic_resource_catalog))
            except (ValueError,TypeError,KeyError,UnicodeError,RecursionError) as error:self.send_json(400,{'error':str(error)})
            except sqlite3.Error:self.send_json(503,{'error':'Agentic resource index is temporarily unavailable'})
            except OSError:self.send_json(500,{'error':'Agentic resource source list could not be read'})
            return

        if self.path=='/api/skills':
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Use the skills manager on this server origin'});return
            try:
                if self.headers.get_content_type()!='application/json':raise ValueError('Use application/json')
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=1000000:raise ValueError('Skill request exceeds 1 MB')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError('Expected a JSON object')
                self.send_json(200,skill_api.dispatch(self.server.skill_catalog,data))
            except (ValueError,KeyError,TypeError,UnicodeError,RecursionError) as error:self.send_json(400,{'error':str(error)})
            except OSError as error:self.send_json(502,{'error':'Skill source or storage unavailable: '+str(error)[:300]})
            return
        if self.path in {'/api/agent','/api/agent/package','/api/agent/stream','/api/a2a','/api/a2a/v1','/api/mcp'}:
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Agent tools require their same localhost origin'});return
            if self.headers.get_content_type()!='application/json':self.send_json(415,{'error':'Use application/json'});return
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=8000000:raise ValueError('Agent action request exceeds 8 MB')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError('Expected a JSON object')
                if self.path=='/api/agent/package':
                    runtime=self.server.agent_runtime;package=runtime.package(runtime.get(data.get('session')))
                    with package.open('rb') as archive:
                        self.send_response(200);self.send_header('Content-Type','application/zip');self.send_header('Content-Length',str(os.fstat(archive.fileno()).st_size));self.send_header('Content-Disposition','attachment; filename="agent-result.zip"');self.send_header('Cache-Control','no-store');self.end_headers();shutil.copyfileobj(archive,self.wfile)
                elif self.path=='/api/agent/stream':
                    from codingagentlib.python.streaming import SSEStreamBridge
                    fmt=data.get('format','ag-ui')
                    sid=data.get('session')
                    bridge=SSEStreamBridge(fmt=fmt,run_id=str(sid or 'run-1'),thread_id=str(sid or 'thread-1'))
                    bridge.emit({'kind':'start','sessionId':sid})
                    if sid:
                        s=self.server.agent_runtime.get(sid)
                        for ev in s.get('events') or ():
                            bridge.emit(ev)
                    bridge.emit({'kind':'done','sessionId':sid,'summary':'Stream complete'})
                    body=''.join(bridge.frames).encode('utf-8')
                    self.send_response(200);self.send_header('Content-Type','text/event-stream; charset=utf-8');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
                elif self.path=='/api/a2a':
                    from codingagentlib.python.a2a import A2AServer, agent_card
                    host=self.headers.get('Host','127.0.0.1:8000')
                    srv=_get_or_create_a2a_server(
                        self.server,
                        'a2a_server',
                        lambda: A2AServer(card=agent_card(url=f'http://{host}/api/a2a'),handler=lambda goal,params:{'status':'complete','summary':goal,'workspace':str(self.server.agent_runtime.root)}),
                    )
                    self.send_json(200,srv.handle(data))
                elif self.path=='/api/a2a/v1':
                    from codingagentlib.python.a2a import A2AServer, agent_card_v1
                    host=self.headers.get('Host','127.0.0.1:8000')
                    srv=_get_or_create_a2a_server(
                        self.server,
                        'a2a_v1_server',
                        lambda: A2AServer(card=agent_card_v1(url=f'http://{host}/api/a2a/v1'),handler=lambda goal,params:{'status':'complete','summary':goal,'workspace':str(self.server.agent_runtime.root)}),
                    )
                    requested_version=self.headers.get('A2A-Version','')
                    if requested_version!='1.0':
                        self.send_json(400,{'type':'https://a2a-protocol.org/errors/version-not-supported','title':'Protocol Version Not Supported','status':400,'detail':f'The requested A2A protocol version {requested_version or "(missing)"} is not supported on this endpoint','supportedVersions':['1.0']})
                        return
                    self.send_json(200,srv.handle_v1(data))
                elif self.path=='/api/mcp':
                    from server import mcp_http
                    with MCP_HTTP_LOCK:
                        sessions=getattr(self.server,'mcp_sessions',None)
                        if sessions is None:
                            sessions=mcp_http.Sessions(self.server.agent_runtime)
                            self.server.mcp_sessions=sessions
                    mcp_http.handle_post(self,sessions,data,self.headers.get('Mcp-Session-Id'),self.headers.get('MCP-Protocol-Version'),self.headers.get('Accept',''))
                else:self.send_json(200,self.server.agent_runtime.dispatch(data))
            except PermissionError as error:self.send_json(403,{'error':str(error)})
            except (ValueError,KeyError,TypeError,UnicodeError,RecursionError) as error:self.send_json(400,{'error':str(error)})
            except (BrokenPipeError,ConnectionResetError):pass
            except OSError:self.send_json(500,{'error':'Agent filesystem/process operation failed. Check workspace permissions.'})
            return
        if self.path in {'/api/workflow/command','/api/workflow/cancel'}:
            if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Command calls require the local suite origin'});return
            if self.headers.get_content_type()!='application/json':self.send_json(415,{'error':'Use application/json'});return
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=300000:raise ValueError('Command request exceeds 300 KB')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError('Expected a JSON object')
                runner=self.server.workflow_commands
                result=runner.cancel(data.get('id')) if self.path.endswith('/cancel') else runner.run(data)
                self.send_json(200,result)
            except PermissionError as e:self.send_json(403,{'error':str(e)})
            except (ValueError,UnicodeDecodeError) as e:self.send_json(400,{'error':str(e)})
            except (BrokenPipeError,ConnectionResetError):pass
            except OSError:self.send_json(500,{'error':'Could not launch the configured executable. Check server permissions and working directory.'})
            return
        if self.path not in {'/api/research','/api/research/settings'}:return super().do_POST()
        if not self.local_admin() or self.headers.get('X-Architex-Request')!='1':self.send_json(403,{'error':'Run reportiX on the same local origin as its crawling server'});return
        if self.headers.get_content_type()!='application/json':self.send_json(415,{'error':'Use application/json'});return
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=64000:raise ValueError('Research request exceeds 64 KB')
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError('Expected a JSON object')
        except (ValueError,UnicodeDecodeError) as e:self.send_json(400,{'error':str(e)});return
        if self.path=='/api/research/settings':
            try:self.send_json(200,self.server.search_store.save(data))
            except (ValueError,OSError):self.send_json(400,{'error':'Could not save Google settings. Check field values and configuration file permissions.'})
            return
        if not SLOTS.acquire(blocking=False):self.send_json(429,{'error':'Crawler busy. Try again after another research run finishes.'});return
        try:
            try:
                provider=data.get('searchProvider','bing')
                discover=(lambda query:google_search.search(query,self.server.search_store.effective())) if provider=='google' else crawler.search
                self.send_json(200,crawler.research(data,searcher=discover))
            except ValueError as e:self.send_json(400,{'error':str(e)})
            except (BrokenPipeError,ConnectionResetError):pass
            except Exception:self.send_json(502,{'error':'Research failed. Check source availability and server network access.'})
        finally:SLOTS.release()

def main(default_port=8000, shutdown_event=None):
    parser = argparse.ArgumentParser(description=__doc__)
    config_home = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home()/'.config')))
    parser.add_argument('--skills-db', help='Shared skill vector database path (default: private skills directory beside provider config)')
    parser.add_argument('--skills-offline', action='store_true', help='Use bundled/cached skill index without remote refresh')
    parser.add_argument('--port', type=int, default=default_port)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--static-root', default=os.environ.get('RABBITHOLE_STATIC_ROOT'), help='Directory containing the launcher and app folders (default: this repository)')
    parser.add_argument('--lighter-executable', help='Trusted absolute lighter-serve executable; local model launch is disabled when omitted')
    parser.add_argument('--model-hosting-ready-timeout', type=int, default=300, help='Owned Lighter readiness deadline in seconds (1..1800)')
    parser.add_argument('--model-hosting-config', help='Private local-model catalogue and input-route configuration file')
    parser.add_argument('--config', default=str(config_home/'architex-relay/providers.json'), help='Private AI provider configuration file')
    parser.add_argument('--search-config', default=str(config_home/'reportix/search.json'), help='Private Google search configuration file')
    parser.add_argument('--allow-origin', action='append', default=[], help='Exact trusted app origin permitted to use the AI relay; repeat as needed')
    parser.add_argument('--allow-workflow-command', action='append', default=[], metavar='EXECUTABLE', help='Allow this executable for local workflow command steps; repeat to allow more (disabled by default)')
    parser.add_argument('--workflow-cwd', default=str(ROOT), help='Working directory for allowed workflow commands')
    parser.add_argument('--projects-root',default=None,help='Persistent project storage root (default: projects beside provider config)')
    parser.add_argument('--agent-state-dir',default=None,help='Persistent agent state directory (default: private per-workspace directory beside provider config)')
    parser.add_argument('--agent-tool-library',default=None,help='Optional shared private Python recipe SQLite library')
    parser.add_argument('--agent-workspace', default=str(ROOT), help='Coding-agent workspace directory (default: suite repository)')
    parser.add_argument('--disable-agent', action='store_true', help='Disable the coding-agent runtime')
    parser.add_argument('--agent-no-commands', action='store_true', help='Disable coding-agent command execution')
    parser.add_argument('--agent-allow-command', action='append', nargs='?', const='*', default=None, metavar='EXECUTABLE', help='Without EXECUTABLE allow all commands; with EXECUTABLE replace defaults with an allowlist; repeat for interpreters/build/test tools. Commands use relay OS permissions, not a sandbox.')
    parser.add_argument('--agent-docker-image','--workflow-docker-image',dest='agent_docker_image',help='Explicitly enable sandbox task tools with this locally available digest-pinned image; network is disabled and the configured workspace is mounted')
    parser.add_argument('--agent-command-isolation',choices=('host','docker'),default='host',help='Run one-shot Agent command tools with relay host permissions (default) or in the pinned Docker image; Docker mode requires --agent-docker-image and disables interactive processes and host Python environments')
    parser.add_argument('--agent-navigation-dir', default=os.environ.get('SUITE_AGENT_NAVIGATION_DIR'), help='Trusted code-navigation service directory with its installed TypeScript dependency')
    parser.add_argument('--agent-embedding-dir', default=os.environ.get('SUITE_AGENT_EMBEDDING_DIR'), help='Prepared local MiniLM ONNX model directory; enables learned session memory embeddings (optional dependencies required)')
    parser.add_argument('--server-config', help='Private persistent server settings JSON (default: server-settings.json beside provider configuration)')
    preliminary = parser.parse_args()
    settings_path = preliminary.server_config or str(Path(preliminary.config).expanduser().parent/'server-settings.json')
    try:
        saved = server_settings.read(settings_path)
        # Explicit flags replace saved values, including repeatable allowlists.
        explicit = {action.dest for action in parser._actions if any(token.split('=')[0] in action.option_strings for token in sys.argv[1:])}
        parser.set_defaults(**{key:value for key,value in saved.items() if key not in explicit})
        args = parser.parse_args()
        server_settings.normalize({key:getattr(args,key) for key in server_settings.FIELDS})
    except (ValueError, OSError) as error:
        parser.error(str(error))
    try:
        origins = {validate_origin(value) for value in args.allow_origin}
    except ValueError as error:
        parser.error(str(error))
    static_root=Path(args.static_root).expanduser().resolve() if args.static_root else ROOT
    server = ThreadingHTTPServer((args.bind, args.port), lambda *a, **kw: Handler(*a, directory=str(static_root), **kw))
    server.static_root=static_root
    from server.web_models import Bridge
    server.web_models = Bridge()
    try:
        workflow_sandbox=None
        server.workflow_commands = workflow_commands.Commands(args.allow_workflow_command,args.workflow_cwd,sandbox=workflow_sandbox)
        agent_commands = args.agent_allow_command if args.agent_allow_command is not None else ([sys.executable] if not getattr(sys,'frozen',False) else [name for name in ('python3','python') if shutil.which(name)]) + [name for name in ('node','npm','git','sh') if shutil.which(name)]
        docker_sandbox=None
        if args.agent_docker_image:
            if args.disable_agent: parser.error('--agent-docker-image cannot be used with --disable-agent')
            from codingagentlib.python.docker_sandbox import DockerSandbox, validate_image
            image=validate_image(args.agent_docker_image)
            if not re.search(r'@sha256:[0-9a-f]{64}$',image): parser.error('--agent-docker-image must use a sha256 digest')
            docker_sandbox=DockerSandbox(args.agent_workspace,default_image=image,allowed_images=[image],allow_network=False,require_digest=True)
            if not docker_sandbox.image_available(): parser.error('--agent-docker-image requires Docker and the digest-pinned image to be available locally; image pulls are disabled')
            if not docker_sandbox.watchdog_available():parser.error('--agent-docker-image must provide python3 for bounded orphan cleanup')
            workflow_sandbox=DockerSandbox(args.workflow_cwd,default_image=image,allowed_images=[image],allow_network=False,require_digest=True)
            server.workflow_commands=workflow_commands.Commands(args.allow_workflow_command,args.workflow_cwd,sandbox=workflow_sandbox)
        if args.agent_command_isolation=='docker' and docker_sandbox is None:parser.error('--agent-command-isolation docker requires --agent-docker-image')
        server.agent_runtime = agent_runtime.Runtime(None if args.disable_agent else args.agent_workspace, [] if args.disable_agent or args.agent_no_commands else agent_commands, tool_library=args.agent_tool_library,embedding_dir=args.agent_embedding_dir,navigation_dir=args.agent_navigation_dir or str(Path(__file__).with_name('code-navigation')),state_dir=None if args.disable_agent else agent_state.location(args.agent_workspace,args.config,args.agent_state_dir),docker_sandbox=docker_sandbox,docker_sandbox_authorized=docker_sandbox is not None,command_isolation=args.agent_command_isolation)
    except ValueError as error:
        parser.error(str(error))
    from codingagentlib.python.database import Database
    server.database = Database(Path(args.config).expanduser().parent/'database/suite.sqlite3')
    server.agent_runtime.database = server.database
    server.agent_runtime.private_paths.update({Path(str(server.database.path)+suffix) for suffix in ('','-wal','-shm','-journal')})
    server.projects = projects.Projects(args.projects_root or Path(args.config).expanduser().parent/'projects')
    server.agent_runtime.private_paths.add(server.projects.root)
    server.wormhole_share = wormhole_share.Sharing(Path(args.config).expanduser().parent/'.suite-wormhole')
    server.skill_catalog = skill_catalog.Catalog(args.skills_db or str(Path(args.config).parent/'skills/catalog.sqlite3'),offline=args.skills_offline or os.environ.get('SUITE_SKILLS_OFFLINE')=='1')
    server.agent_runtime.shared_skills = server.skill_catalog
    server.agentic_resource_catalog = agentic_resource_catalog.Catalog(server.skill_catalog.path,offline=server.skill_catalog.offline)
    server.skill_catalog.start()
    server.agentic_resource_catalog.start()
    server.allowed_origins = origins
    server.store = relay.relay_config.Store(args.config)
    from server.model_hosting import Hosting
    server.model_hosting = Hosting(args.model_hosting_config or Path(args.config).expanduser().parent/'model-hosting.json',server.store,executable=args.lighter_executable,ready_timeout=args.model_hosting_ready_timeout)
    server.agent_runtime.private_paths.add(server.model_hosting.path)
    server.search_store = google_search.Store(args.search_config)
    server.agent_runtime.private_paths.update({server.store.path.resolve(),server.search_store.path.resolve(),server.skill_catalog.path.resolve(),image_provider.config_path(server).resolve()})
    default_commands = ([sys.executable] if not getattr(sys,'frozen',False) else [name for name in ('python3','python') if shutil.which(name)]) + [name for name in ('node','npm','git','sh') if shutil.which(name)]
    server.settings = server_settings.Settings(server,settings_path,args,default_commands)
    server.agent_runtime.private_paths.add(server.settings.path)
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM,lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    if shutdown_event is not None:
        def stop_when_requested():
            shutdown_event.wait()
            server.shutdown()
        threading.Thread(target=stop_when_requested,daemon=True).start()
    print(f'Desktop suite, AI relay and web research listening on {args.bind}:{server.server_port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.web_models.close()
        server.model_hosting.close()
        server.wormhole_share.close()
        server.skill_catalog.close()
        server.agentic_resource_catalog.close()
        server.agent_runtime.close()
        server.server_close()

if __name__ == '__main__':
    main()
