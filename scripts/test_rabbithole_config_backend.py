"""Standalone wizard tests with disposable files and local HTTP fixtures."""
import json
import io
from pathlib import Path
import tempfile
import os
import sys
import time
import urllib.request
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch, Mock
import rabbithole_config_backend as tool


class WizardTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config = Path(self.temp.name)/'providers.json'
        self.profile = tool.relay_config.preset('litellm')
        self.request = dict(config=str(self.config), profile=self.profile,
                            origin='http://127.0.0.1:8000', keepKey=False)

    def call(self, action, **values):
        return tool.handle(dict(self.request, action=action, **values))

    def test_recipe_mcp_ids_are_restricted_to_host_defined_servers(self):
        value = {'format':tool.RECIPE_FORMAT,'id':'recipe-test','name':'Recipe','description':'',
                 'profiles':{'resource':'resource-test','workflow':'workflow-test',
                             'agentConfiguration':'agent-test','runtime':'runtime-test'},
                 'mcpServers':['suite-code-hosting','suite-task-trackers']}
        self.assertEqual(tool.validate_recipe(value)['mcpServers'],value['mcpServers'])
        for invalid in (['arbitrary-command'],['suite-code-hosting','suite-code-hosting'],['suite-task-trackers','custom']):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError,'host-defined'):
                tool.validate_recipe({**value,'mcpServers':invalid})

    def test_recipe_mcp_start_routes_allowlisted_ids_through_editor_bridge(self):
        recipe = {'id':'recipe-test','mcpServers':['suite-code-hosting'],
                  'profiles':{'resource':'resource-test','workflow':'workflow-test',
                              'agentConfiguration':'agent-test','runtime':'runtime-test'}}
        directory = Path(self.temp.name)
        with patch.object(tool,'load_profile_library',return_value={'recipes':[recipe]}), \
             patch.object(tool.legacy.cm,'editor_exchange',return_value={'status':'ready','servers':[{'id':'suite-code-hosting','name':'Code Hosting'}]}) as exchange:
            result = self.call('recipe-mcp-start',profileId='recipe-test',editorUser=str(directory/'User'),editorProfile='Work',code='code-fixture')
        self.assertIn('Code Hosting',result['message'])
        args,user,payload=exchange.call_args.args
        self.assertEqual(args.code,'code-fixture');self.assertEqual(args.vscode_profile,'Work')
        self.assertEqual(user,directory/'User')
        self.assertEqual(payload['serverIds'],['suite-code-hosting'])
        self.assertEqual(payload['projectRoot'],str(tool.legacy.ROOT))
        self.assertEqual(exchange.call_args.kwargs['action'],'mcp-start')

    def test_recipe_mcp_build_guidance_uses_fixed_server_manifests(self):
        recipe={'id':'recipe-test','mcpServers':['suite-task-trackers'],
                'profiles':{'resource':'resource-test','workflow':'workflow-test',
                            'agentConfiguration':'agent-test','runtime':'runtime-test'}}
        with patch.object(tool,'load_profile_library',return_value={'recipes':[recipe]}), \
             patch.object(tool.legacy.cm,'editor_exchange',return_value={'status':'build-required','missing':[{'id':'suite-task-trackers','manifest':'../../arbitrary/Cargo.toml'}]}):
            with self.assertRaisesRegex(ValueError,r'--manifest-path mcp-server/tracker/Cargo.toml'):
                self.call('recipe-mcp-start',profileId='recipe-test',editorUser=str(Path(self.temp.name)/'User'))

    def test_archive_rho_inspect_uses_existing_configmanager(self):
        archive = Path(self.temp.name)/'backup.rho'
        archive.write_bytes(b'fixture')
        completed = Mock(returncode=0, stdout='{"format":1}', stderr='')
        with patch.object(tool.subprocess, 'run', return_value=completed) as run:
            result = self.call('archive', archiveAction='inspect', archivePath=str(archive), workspace=self.temp.name)
        self.assertEqual(result['output'], '{"format":1}')
        command = run.call_args.args[0]
        self.assertIn(str(archive), command)
        self.assertEqual(command[1], str(tool.legacy.ROOT/'scripts/configmanager.py'))

    def test_archive_backup_and_restore_require_safe_choices(self):
        archive = Path(self.temp.name)/'backup.zip'
        with self.assertRaisesRegex(ValueError, 'browser helper'):
            self.call('archive', archiveAction='collect', archivePath=str(archive), workspace=self.temp.name,
                      browserOrigins=['http://localhost:8000'])
        with self.assertRaisesRegex(ValueError, 'Confirm replacement'):
            self.call('archive', archiveAction='restore', archivePath=str(archive), workspace=self.temp.name)
        with patch.object(tool.subprocess, 'run', return_value=Mock(returncode=0, stdout='dry run', stderr='')) as run:
            self.call('archive', archiveAction='restore', archivePath=str(archive), workspace=self.temp.name, dryRun=True)
        self.assertIn('--dry-run', run.call_args.args[0])
        self.assertNotIn('--overwrite', run.call_args.args[0])
        with patch.object(tool.subprocess, 'run', return_value=Mock(returncode=0, stdout='restored', stderr='')) as run:
            self.call('archive', archiveAction='restore', archivePath=str(archive), workspace=self.temp.name,
                      confirmOverwrite=True)
        self.assertIn('--overwrite', run.call_args.args[0])

    def test_archive_rejects_non_archive_suffix(self):
        with self.assertRaisesRegex(ValueError, r'\.zip, \.rho, or \.age'):
            self.call('archive', archiveAction='inspect', archivePath=str(Path(self.temp.name)/'backup.tar'))

    def test_archive_age_recipient_and_identity_are_forwarded_without_key_material(self):
        archive=Path(self.temp.name)/'backup.age'
        completed=Mock(returncode=0,stdout='{"encrypted":true}',stderr='')
        with patch.object(tool.subprocess,'run',return_value=completed) as run:
            self.call('archive',archiveAction='collect',archivePath=str(archive),workspace=self.temp.name,
                      ageRecipient='age1public-recipient')
        command=run.call_args.args[0]
        self.assertIn('--age-recipient',command)
        self.assertIn('age1public-recipient',command)
        identity=Path(self.temp.name)/'private-identity.txt'
        with patch.object(tool.subprocess,'run',return_value=completed) as run:
            self.call('archive',archiveAction='inspect',archivePath=str(archive),workspace=self.temp.name,
                      ageIdentity=str(identity))
        command=run.call_args.args[0]
        self.assertIn('--age-identity',command)
        self.assertIn(str(identity),command)

    def test_managed_status_and_stop_refuse_unowned_pid(self):
        with patch.object(tool, 'STATE_DIR', Path(self.temp.name)/'state'):
            tool.STATE_DIR.mkdir()
            record = {'owner':'rabbithole-config','kind':'relay','pid':99999999,
                      'command':['/missing/program'],'pgid':99999999,'healthUrl':'http://127.0.0.1:1/api/health'}
            tool.private_json(tool.STATE_DIR/'relay.json', record)
            self.assertEqual(self.call('status',service='relay')['status'],'stopped')
            self.assertEqual(self.call('stop',service='relay')['status'],'stopped')
            self.assertFalse((tool.STATE_DIR/'relay.json').exists())

    def test_relay_lifecycle_independent_process(self):
        with patch.object(tool, 'STATE_DIR', Path(self.temp.name)/'state'):
            # A tiny independent health responder verifies the GUI launcher can
            # own, health-check, and terminate a process without VS Code.
            script = Path(self.temp.name)/'fake_relay.py'
            script.write_text('''from http.server import BaseHTTPRequestHandler,HTTPServer
class H(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200); self.end_headers(); self.wfile.write(b'{"chatRelay":true}')
 def log_message(self,*args): pass
HTTPServer(('127.0.0.1',18883),H).serve_forever()
''')
            # Exercise owned process state helpers directly: start_service command
            # execution is isolated behind a patched builder.
            with patch.object(tool, 'service_command', return_value=[sys.executable, str(script), '18883']), \
                 patch.object(tool.subprocess, 'Popen') as popen:
                mock_process = Mock(pid=12345)
                mock_process.poll.return_value = None
                popen.return_value = mock_process
                request = dict(self.request, origin='http://127.0.0.1:18883')
                response = tool.managed_service('start','relay',request,self.config,self.config.with_name('model-hosting.json'))
                self.assertEqual(response['status'],'starting')
                self.assertEqual(self.config.parent.joinpath('.none').exists(),False)
                record = tool.read_record('relay')
                self.assertEqual(record['pid'],12345)
                with patch.object(tool,'owned_process',return_value=True), patch.object(tool,'_health',return_value={'chatRelay':True}):
                    self.assertEqual(tool.managed_service('status','relay',request,self.config,self.config.with_name('model-hosting.json'))['status'],'running')
                with patch.object(tool,'owned_process',return_value=True), \
                     patch.object(tool,'_group_alive',side_effect=[True,False,False]), \
                     patch.object(tool.os,'killpg',create=True) as killpg, \
                     patch.object(tool.subprocess,'run') as run:
                    stopped = tool.managed_service('stop','relay',request,self.config,self.config.with_name('model-hosting.json'))
                self.assertEqual(stopped['status'],'stopped')
                if os.name == 'nt':
                    run.assert_called_once()
                    self.assertIn('taskkill',run.call_args.args[0][0].lower())
                else:
                    killpg.assert_called_once()
                    with patch.object(tool.os,'name','nt'), \
                         patch.object(tool,'owned_process',return_value=True), \
                         patch.object(tool,'_group_alive',side_effect=[True,False,False]), \
                         patch.object(tool.subprocess,'run') as windows_run:
                        self.assertEqual(tool.stop_owned(record),'stopped')
                    windows_run.assert_called_once()
                    self.assertIn('taskkill',windows_run.call_args.args[0][0].lower())
                deadline=time.time()+2
                popen.assert_called_once()

    def test_local_inference_launcher_options_are_gui_ready(self):
        cfg, hosting = tool.paths(self.request)
        argv = tool.service_command('local', dict(self.request, contextTokens=512, inferenceOutputTokens=96, threads=6), cfg, hosting)
        self.assertIn('--detach-services', argv)
        self.assertEqual(argv[argv.index('--context-tokens')+1], '512')
        self.assertEqual(argv[argv.index('--max-tokens')+1], '96')
        self.assertEqual(argv[argv.index('--threads')+1], '6')
        self.assertEqual(argv.count('--report'), 1)

    def test_load_redacts_keys_and_does_not_create_files(self):
        initial = self.call('load')
        self.assertFalse(self.config.exists())
        self.assertEqual({profile['id'] for profile in initial['profiles']}, set(tool.relay_config.TEMPLATES))
        self.assertIn('built-in provider presets', initial['message'])
        self.assertIn('nothing was written', initial['message'])
        self.profile['apiKey'] = 'fixture-secret'
        self.call('save')
        loaded = self.call('load')
        self.assertNotIn('fixture-secret', json.dumps(loaded))
        self.assertTrue(next(p for p in loaded['profiles'] if p['id']=='litellm')['hasKey'])

    def test_save_preserves_profiles_and_private_mode(self):
        saved = self.call('save')
        self.assertTrue(saved['configurationSaved'])
        data = json.loads(self.config.read_text())
        self.assertEqual({profile['id'] for profile in data['profiles']}, set(tool.relay_config.TEMPLATES))
        self.assertEqual(data['activeProfileId'], 'litellm')
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertIn('--config', self.call('save')['message'])

    def test_profile_list_save_adds_profiles_and_keeps_untouched_keys(self):
        self.profile['apiKey'] = 'local-key'
        self.call('save')
        saved = json.loads(self.config.read_text())
        saved['profiles'][0]['apiKey'] = 'existing-secret'
        tool.relay_config.Store(self.config).save(saved, keep_keys=False)
        loaded = self.call('load')
        profiles = loaded['profiles']
        new = dict(tool.relay_config.preset('openai'), id='openai-2', name='OpenAI 2', apiKey='new-secret')
        profiles.append(new)
        result = self.call('save', profile=new, profiles=profiles)
        self.assertTrue(result['configurationSaved'])
        data = json.loads(self.config.read_text())
        self.assertEqual({profile['id'] for profile in data['profiles']}, set(tool.relay_config.TEMPLATES) | {'openai-2'})
        self.assertEqual(data['activeProfileId'], 'openai-2')
        self.assertEqual(next(p for p in data['profiles'] if p['id'] == 'openai-2')['apiKey'], 'new-secret')
        self.assertEqual(next(p for p in data['profiles'] if p['id'] == 'openai')['apiKey'], 'existing-secret')

    def test_profile_list_save_removes_profiles_and_allows_incomplete_alternates(self):
        self.call('save')
        loaded = self.call('load')
        profiles = [p for p in loaded['profiles'] if p['id'] != 'openai']
        active = next(p for p in profiles if p['id'] == 'litellm')
        result = self.call('save', profile=active, profiles=profiles)
        self.assertTrue(result['configurationSaved'])
        data = json.loads(self.config.read_text())
        self.assertEqual({profile['id'] for profile in data['profiles']}, set(tool.relay_config.TEMPLATES) - {'openai'})
        self.assertNotIn('openai', [p['id'] for p in data['profiles']])
        self.assertEqual(data['activeProfileId'], 'litellm')

    def test_stdio_reply_includes_action_for_ui_result_tracking(self):
        output = io.StringIO()
        request = dict(self.request, action='load')
        with patch.object(tool.sys, 'stdin', io.StringIO(json.dumps(request))), \
             patch.object(tool.sys, 'stdout', output):
            tool.main()
        result = json.loads(output.getvalue())
        self.assertTrue(result['ok'])
        self.assertEqual(result['action'], 'load')

    def test_routes_require_explicit_clear(self):
        hosting = self.config.with_name('model-hosting.json')
        hosting.write_text(json.dumps({'models': [{'id':'kept'}], 'routes': {'default':'old'}}))
        self.assertTrue(self.call('load')['routesConfigured'])
        with self.assertRaisesRegex(ValueError, 'routes override'):
            self.call('save')
        self.assertFalse(self.config.exists())
        saved = self.call('save', clearRoutes=True)
        self.assertFalse(saved['routesConfigured'])
        self.assertFalse(self.call('load')['routesConfigured'])
        self.assertEqual(json.loads(hosting.read_text()), {'models':[{'id':'kept'}], 'routes':None})

    def test_keep_key_only_same_destination(self):
        self.profile['apiKey']='fixture-key'
        self.call('save')
        self.profile['apiKey']=''
        self.call('validate', keepKey=True)
        self.profile['endpoint']='http://localhost:1234/v1/chat/completions'
        with self.assertRaisesRegex(ValueError, 'new key'):
            self.call('save', keepKey=True)
        self.assertIn('fixture-key', self.config.read_text())

    def test_distinct_configuration_files(self):
        with self.assertRaisesRegex(ValueError, "must be different"):
            self.call("save", hosting=str(self.config))
        self.assertFalse(self.config.exists())

    def test_origin_validation_before_write(self):
        for url in ['https://example.com', 'http://localhost/path', 'http://localhost:99999', 'http://user@localhost']:
            with self.assertRaises(ValueError):
                self.call('save', origin=url)
        self.assertFalse(self.config.exists())

    def test_editor_independent_and_explicit_application(self):
        with patch.object(tool.legacy.cm, 'editor_exchange', return_value={}) as bridge:
            self.call('save')
            bridge.assert_not_called()
            self.call('apply-editor', code='fixture-code', editorProfile='Test')
            self.assertEqual(bridge.call_args.args[2]['settings']['endpoint'],'http://127.0.0.1:8000/api/chat')
            self.assertEqual(bridge.call_args.args[0].vscode_profile,'Test')

    def fixture(self, mode='success'):
        received=[]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_POST(self):
                received.append((self.path,dict(self.headers),json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
                if mode=='redirect':
                    self.send_response(307)
                    self.send_header('Location','http://127.0.0.1:1/do-not-forward')
                    self.end_headers()
                    return
                status = {'success':200,'malformed':200,'unauthorized':401,'not_found':404,'rate_limited':429}.get(mode,500)
                self.send_response(status)
                self.end_headers()
                if mode=='malformed':
                    self.wfile.write(b'<html>not a relay response</html>')
                    return
                result = {'text':'OK'} if self.path=='/api/chat' else {'choices':[{'message':{'content':'OK'}}]}
                self.wfile.write(json.dumps(result if mode=='success' else {'error':'fixture-secret'}).encode())
        server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}', received

    def test_independent_service_command_settings(self):
        cfg, hosting = tool.paths(self.request)
        relay = tool.service_command('relay', self.request, cfg, hosting)
        self.assertIn('--config', relay)
        self.assertIn(str(cfg), relay)
        local = tool.service_command('local', self.request, cfg, hosting)
        self.assertIn('--detach-services', local)
        self.assertIn('--threads', local)
        self.assertEqual(local[local.index('--threads')+1], '4')
        self.assertEqual(local[local.index('--context-tokens')+1], '256')

    def test_managed_status_stop_are_owner_scoped(self):
        with patch.object(tool, 'STATE_DIR', Path(self.temp.name)/'state'):
            state = tool.STATE_DIR
            state.mkdir()
            record = {'owner':'rabbithole-config','kind':'relay','pid':123456789,
                      'command':['/missing/command'],'pgid':123456789,'healthUrl':'http://127.0.0.1:1/api/health'}
            tool.private_json(state/'relay.json',record)
            status = self.call('status',service='relay')
            self.assertEqual(status['status'],'stopped')
            self.assertEqual(self.call('stop',service='relay')['status'],'stopped')
            self.assertFalse((state/'relay.json').exists())

    def test_provider_and_editor_shaped_relay_inference_without_save(self):
        url,received=self.fixture()
        self.profile['endpoint']=url+'/v1/chat/completions'
        self.profile['apiKey']='fixture-secret'
        result=self.call('test-provider')
        self.assertIn('passed',result['message'])
        self.assertIn(self.profile['model'],result['message'])
        self.assertEqual(result['testedProfile'],self.profile['id'])
        self.assertEqual(result['testedModel'],self.profile['model'])
        self.assertEqual(received[0][1]['Authorization'],'Bearer fixture-secret')
        self.assertIn('passed',self.call('test-relay', origin=url)['message'])
        self.assertEqual(received[1][0],'/api/chat')
        self.assertEqual(received[1][1]['X-Architex-Request'],'1')
        self.assertEqual(received[1][2]['messages'][0]['role'],'user')
        self.assertNotIn('apiKey',json.dumps(received[1][2]))
        self.assertFalse(self.config.exists())

    def test_relay_failures_give_relay_specific_recovery_steps(self):
        url, _ = self.fixture('unauthorized')
        with self.assertRaisesRegex(ValueError, 'Relay returned HTTP 401.*Relay process controls') as caught:
            self.call('test-relay', origin=url)
        self.assertNotIn('fixture-secret', str(caught.exception))
        with patch.object(tool.urllib.request, 'build_opener', side_effect=tool.urllib.error.URLError('offline')):
            with self.assertRaisesRegex(ValueError, 'Cannot reach the relay.*Start it in Relay process controls'):
                self.call('test-relay')

    def test_relay_malformed_json_has_actionable_safe_error(self):
        url, _ = self.fixture('malformed')
        with self.assertRaisesRegex(ValueError, 'unreadable response.*Relay process logs') as caught:
            self.call('test-relay', origin=url)
        self.assertNotIn('not a relay response', str(caught.exception))

    def test_upstream_errors_never_echo_body(self):
        url,_=self.fixture('unauthorized')
        self.profile['endpoint']=url+'/v1/chat/completions'
        with self.assertRaisesRegex(ValueError,'HTTP 401') as caught:
            self.call('test-provider')
        self.assertNotIn('fixture-secret',str(caught.exception))

    def test_provider_http_failures_have_status_specific_guidance(self):
        for mode, advice in [('unauthorized', 'API key'), ('not_found', 'endpoint URL'), ('rate_limited', 'quota')]:
            url, _ = self.fixture(mode)
            self.profile['endpoint'] = url+'/v1/chat/completions'
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, advice) as caught:
                self.call('test-provider')
            self.assertNotIn('fixture-secret', str(caught.exception))

    def test_http_error_bodies_are_closed_for_provider_and_relay_failures(self):
        for service in ('provider', 'relay'):
            with self.subTest(service=service):
                response_body = io.BytesIO(b'{"error":"fixture"}')
                error = tool.urllib.error.HTTPError(
                    'http://127.0.0.1/test', 401, 'Unauthorized', {}, response_body)
                opener = Mock()
                opener.open.side_effect = error
                with patch.object(tool.urllib.request, 'build_opener', return_value=opener):
                    with self.assertRaises(ValueError):
                        tool.exchange('http://127.0.0.1/test', {}, {}, service=service)
                self.assertTrue(response_body.closed)

    def test_redirect_is_rejected(self):
        url,received=self.fixture('redirect')
        self.profile['endpoint']=url+'/v1/chat/completions'
        with self.assertRaisesRegex(ValueError,'HTTP 307'):
            self.call('test-provider')
        self.assertEqual(len(received),1)


class RecipeWorkflowTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'profiles'
        self.root.mkdir()
        self.patch_profile_dir = patch.object(tool, 'PROFILE_DIR', self.root)
        self.patch_profile_dir.start()
        self.addCleanup(self.patch_profile_dir.stop)
        for directory in ('resources', 'agent-configurations', 'recipes'):
            (self.root / directory).mkdir()
        self.resource = {
            'format': tool.RESOURCE_PROFILE_FORMAT, 'id': 'example', 'name': 'Example',
            'skills': [], 'agents': [], 'workflows': [
                {'id': 'feature.v1', 'description': 'Feature delivery', 'content': '{"steps":[]}'}
            ],
        }
        self.agent = {
            'format': tool.AGENT_CONFIGURATION_PROFILE_FORMAT, 'id': 'agent', 'name': 'Agent',
            'resources': {'skills': [], 'workflows': [], 'agents': [], 'tools': []},
            'runDefaults': {}, 'worktreeManagement': {'backend': 'inherit'},
        }
        self.runtime = {
            'format': tool.PROFILE_FORMAT, 'id': 'runtime', 'name': 'Runtime', 'description': '',
            'programs': [], 'services': [],
        }
        self.write(self.root / 'resources' / 'example.resource-profile.json', self.resource)
        self.write(self.root / 'agent-configurations' / 'agent.agent-profile.json', self.agent)
        self.write(self.root / 'runtime.json', self.runtime)

    @staticmethod
    def write(path, value):
        path.write_text(json.dumps(value), encoding='utf-8')

    def recipe(self, workflow='feature.v1'):
        return {
            'format': tool.RECIPE_FORMAT, 'id': 'recipe', 'name': 'Recipe', 'description': '',
            'profiles': {
                'resource': 'example', 'workflow': workflow,
                'agentConfiguration': 'agent', 'runtime': 'runtime',
            },
        }

    def test_recipe_resolves_workflow_inside_selected_resource(self):
        saved = tool.save_recipe(self.recipe())
        self.assertEqual(saved['profiles']['workflow'], 'feature.v1')
        listed = tool.load_profile_library()
        self.assertEqual(listed['recipes'][0]['profiles']['workflow'], 'feature.v1')

    def test_recipe_rejects_workflow_missing_from_selected_resource(self):
        with self.assertRaisesRegex(ValueError, 'missing profile'):
            tool.save_recipe(self.recipe('other-workflow'))

    def test_recipe_requires_explicit_workflow_reference(self):
        recipe = self.recipe()
        del recipe['profiles']['workflow']
        with self.assertRaisesRegex(ValueError, 'resource, workflow'):
            tool.validate_recipe(recipe)

    def test_resource_update_cannot_remove_workflow_selected_by_recipe(self):
        tool.save_recipe(self.recipe())
        updated = dict(self.resource, workflows=[])
        with self.assertRaisesRegex(ValueError, 'before removing its selected workflow'):
            tool.save_managed_profile('resource', updated)
