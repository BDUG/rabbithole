"""Owned subprocess lifecycle, persistence and route policy; no model inference."""
import json
import os
from pathlib import Path
import tempfile
import time
import unittest

from server import relay_config
from server.model_hosting import Hosting, HostingUnavailable, model_entry

FAKE = r'''#!/usr/bin/env python3
import argparse,json,os,time,sys
from http.server import BaseHTTPRequestHandler,HTTPServer
p=argparse.ArgumentParser();p.add_argument('--model');p.add_argument('--bind');p.add_argument('--served-model-name');a,_=p.parse_known_args()
print('test bearer '+os.environ['LIGHTER_API_KEY'],flush=True)
print('z'*9000+os.environ['LIGHTER_API_KEY'],flush=True)
if a.model.endswith('/crash'):sys.exit(2)
if a.model.endswith('/hang'):time.sleep(60);sys.exit()
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  if self.headers.get('Authorization')!='Bearer '+os.environ['LIGHTER_API_KEY']:
   self.send_response(401);self.end_headers();return
  data=json.dumps({'status':'ok','model':a.served_model_name}).encode()
  self.send_response(200);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
 def log_message(self,*args):pass
host,port=a.bind.split(':');HTTPServer((host,int(port)),Handler).serve_forever()
'''


class HostingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.binary = self.root/'fake-lighter'
        self.binary.write_text(FAKE)
        self.binary.chmod(0o700)
        self.providers = relay_config.Store(self.root/'providers.json')
        profile = relay_config.preset('litellm')
        profile.update(id='remote', name='Remote', apiKey='private-provider-key')
        self.providers.save({'format':'architex-relay-providers','version':1,'activeProfileId':'remote','profiles':[profile]})

    def host(self, enabled=True, **options):
        host = Hosting(self.root/'hosting.json', self.providers, executable=self.binary if enabled else None, **options)
        self.addCleanup(host.close)
        return host

    def config(self, repository='org/ready'):
        return {'format':'suite-model-hosting','version':1,'models':[
            {'id':'cpu','repository':repository,'revision':'a'*40}],
            'routes':{'default':{'kind':'local','id':'cpu'},'inputs':{}}}

    def wait(self, host, status):
        deadline = time.monotonic()+5
        while time.monotonic() < deadline:
            state = host.snapshot()['states'][0]
            if state['status'] == status:
                return state
            time.sleep(.02)
        self.fail(str(host.snapshot()['states']))

    def test_large_model_context_limits_roundtrip(self):
        config=self.config()
        config['models'][0]['maxInputTokens']=262144-512
        host=self.host()
        host.save(config)
        self.assertEqual(host.snapshot()['models'][0]['maxInputTokens'],261632)
        with self.assertRaises(ValueError):
            model_entry({**config['models'][0],'maxInputTokens':262145})

    def test_disabled_remote_default_and_no_execution_on_save(self):
        host = self.host(False)
        self.assertEqual(host.select_profile([{'role':'user','content':'hello'}])['id'],'remote')
        host.save(self.config())
        self.assertEqual(host.processes,{})
        with self.assertRaises(HostingUnavailable):
            host.start('cpu')
        self.assertEqual(Hosting(self.root/'hosting.json',self.providers).data['models'][0]['revision'],'a'*40)
        if os.name != 'nt':
            self.assertEqual((self.root/'hosting.json').stat().st_mode & 0o777,0o600)

    def test_remote_provider_can_be_deactivated_and_reactivated(self):
        backup=relay_config.preset('openai');backup.update(id='backup',name='Backup',apiKey='backup-key')
        saved=self.providers.snapshot(True)
        saved['profiles'].append(backup)
        self.providers.save(saved)
        host=self.host(False)
        host.save({'format':'suite-model-hosting','version':1,'models':[],
                   'routes':{'default':{'kind':'remote','id':'remote'},'inputs':{}}})
        saved=self.providers.snapshot(True)
        saved['activeProfileId']='backup'
        saved['profiles'][0]['enabled']=False
        self.providers.save(saved)
        self.assertNotIn('remote', [p['profileId'] for p in self.providers.model_profiles()])
        with self.assertRaisesRegex(ValueError,'profile is disabled'):
            self.providers.active('remote')
        self.assertEqual(host.snapshot()['routes']['default']['id'],'remote')
        with self.assertRaisesRegex(ValueError,'provider is disabled'):
            host.select_profile([{'role':'user','content':'hello'}])
        saved=self.providers.snapshot(True);saved['profiles'][0]['enabled']=True
        self.providers.save(saved)
        self.assertEqual(host.select_profile([{'role':'user','content':'hello'}])['id'],'remote')

    @unittest.skipIf(os.name == 'nt', 'POSIX executable fixture')
    def test_ready_stop_restart_redaction_and_actual_profile(self):
        host = self.host()
        host.save(self.config())
        host.start('cpu')
        state = self.wait(host,'ready')
        command = host.processes['cpu']['process'].args
        self.assertEqual(command[command.index('--request-timeout-seconds')+1],'300')
        profile = host.select_profile([{'role':'user','content':'hello'}])
        self.assertTrue(profile['endpoint'].startswith('http://127.0.0.1:'))
        self.assertEqual(profile['temperature'],0)
        time.sleep(.03)
        snapshot = json.dumps(host.snapshot())
        self.assertNotIn(profile['apiKey'],snapshot)
        self.assertNotIn('private-provider-key',snapshot)
        self.assertIn('[redacted]',snapshot)
        self.assertIn('oversized log line omitted',snapshot)
        self.assertEqual(host.start('cpu')['states'][0]['pid'],state['pid'])
        with self.assertRaises(ValueError):
            host.save(self.config('org/changed'))
        host.stop('cpu')
        self.assertIsNotNone(host.processes['cpu']['process'].poll())
        with self.assertRaises(HostingUnavailable):
            host.select_profile([{'role':'user','content':'hello'}])
        host.start('cpu')
        self.wait(host,'ready')
        self.assertNotEqual(host.select_profile([{'role':'user','content':'hello'}])['model'],profile['model'])

    @unittest.skipIf(os.name == 'nt', 'POSIX executable fixture')
    def test_crash_and_readiness_deadline_cleanup(self):
        host = self.host(ready_timeout=1)
        host.save(self.config('org/crash'));host.start('cpu')
        self.wait(host,'failed')
        host.save(self.config('org/hang'));host.start('cpu')
        state = self.wait(host,'failed')
        self.assertIn('deadline',state['error'])
        self.assertIsNotNone(host.processes['cpu']['process'].poll())

    def test_inspection_pins_metadata_without_saving_or_launching(self):
        import io
        from unittest.mock import patch
        host=self.host()
        with patch('server.model_hosting.urllib.request.build_opener') as factory:
            factory.return_value.open.side_effect=[io.BytesIO(json.dumps({'sha':'b'*40}).encode()),
                                                  io.BytesIO(json.dumps({'model_type':'lfm3'}).encode())]
            result=host.inspect('LiquidAI/LFM3-1.7B')
        self.assertEqual(result['model']['revision'],'b'*40)
        self.assertTrue(result['requiresLfm3Extension'])
        self.assertFalse(host.path.exists())
        self.assertFalse(host.processes)
        with self.assertRaises(ValueError):host.inspect('https://unapproved.example/model')

    def test_invalid_config_does_not_persist_or_execute(self):
        host = self.host()
        for mutation in ({'revision':'main'},{'repository':'https://untrusted.example/model'},
                         {'inputModalities':['text','image']},{'port':-1},{'command':'sh -c unsafe'},
                         {'requestTimeoutSeconds':0},{'requestTimeoutSeconds':1801}):
            config = self.config();config['models'][0].update(mutation)
            with self.assertRaises(ValueError):
                host.save(config)
        self.assertFalse(host.path.exists())
        self.assertFalse(host.processes)


if __name__ == '__main__':
    unittest.main()
