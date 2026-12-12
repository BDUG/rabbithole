"""Prompt/lifecycle/configuration checks; synthetic host unless explicitly noted."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from scripts import localrelayinference as launch
from server.model_hosting_test import FAKE


CHAT_FAKE = FAKE.replace(' def do_GET(self):', """ def do_POST(self):
  self.rfile.read(int(self.headers.get('Content-Length',0)))
  data=json.dumps({'choices':[{'message':{'content':'OK'}}]}).encode()
  self.send_response(200);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
 def do_GET(self):""")


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup)
        self.root=Path(self.temporary.name);self.home=self.root/'home';self.home.mkdir()
        self.workspace=self.root/'workspace';self.workspace.mkdir()
        self.fake=self.root/'fake-lighter';self.fake.write_text(CHAT_FAKE);self.fake.chmod(0o700)
        self.environment={'HOME':str(self.home),'PATH':os.environ['PATH'],'OPENAI_API_KEY':'test-preserved-key'}
        self.report=self.root/'launch.json'
    def invoke(self,*extra,input='n\n',ok=True,interactive=False):
        command = [str(launch.ROOT/'localrelayinference.sh')]
        if interactive:
            command = [sys.executable, '-c', 'from scripts import localrelayinference as launch; launch.sys.stdin.isatty=lambda:True; raise SystemExit(launch.main())']
        result=subprocess.run([*command,'--lighter-executable',str(self.fake),'--no-vscode','--backup-no-browser',
            '--workspace',str(self.workspace),'--port','0','--report',str(self.report),'--once',*map(str,extra)],
            input=input,env=self.environment,text=True,capture_output=True,timeout=45)
        if ok:self.assertEqual(result.returncode,0,result.stderr)
        else:self.assertNotEqual(result.returncode,0)
        self.assertNotIn('test-preserved-key',result.stdout+result.stderr)
        return result
    def test_interactive_total_output_threads_reach_owned_host(self):
        self.fake.write_text(CHAT_FAKE.replace("print('test bearer '", "print('cpu threads '+os.environ['RAYON_NUM_THREADS'],flush=True)\nprint('test bearer '"))
        result = self.invoke(input='n\n128\n32\n2\n', interactive=True)
        report = json.loads(self.report.read_text())
        self.assertEqual(report['model']['maxInputTokens'], 96)
        self.assertEqual(report['model']['maxTokens'], 32)
        self.assertEqual(report['launcher']['context_tokens'], 128)
        self.assertEqual(report['launcher']['threads'], 2)
        self.assertIn('[model startup] cpu threads 2', result.stdout)

    def test_output_and_threads_reprompt_with_context_bounds(self):
        from argparse import Namespace
        args = Namespace(context_tokens=32, max_input_tokens=None, max_tokens=None, threads=None)
        stream = io.StringIO('32\n0\ntext\n16\n0\n129\n2\n')
        with patch.object(stream, 'isatty', return_value=True), patch('sys.stdin', stream), redirect_stdout(io.StringIO()) as output:
            launch.choose_context(args)
        self.assertEqual((args.context_tokens, args.max_tokens, args.max_input_tokens, args.threads), (32, 16, 16, 2))
        self.assertEqual(output.getvalue().count('Enter an integer'), 5)
        self.assertNotIn('Total context tokens including output [', output.getvalue())

    def test_explicit_values_skip_prompts_and_eof_keeps_defaults(self):
        from argparse import Namespace
        for explicit in (False, True):
            args = Namespace(context_tokens=256 if explicit else None, max_input_tokens=None,
                             max_tokens=64 if explicit else None, threads=4 if explicit else None)
            stream = io.StringIO('')
            with patch.object(stream, 'isatty', return_value=True), patch('sys.stdin', stream), redirect_stdout(io.StringIO()) as output:
                launch.choose_context(args)
            self.assertEqual((args.context_tokens, args.max_tokens, args.threads), (256, 64, 4))
            self.assertEqual('Output tokens [' in output.getvalue(), not explicit)
            self.assertEqual('CPU threads [' in output.getvalue(), not explicit)

    def test_context_total_roundtrips_to_host_and_report(self):
        result = self.invoke('--context-tokens', '8192', '--max-tokens', '256')
        report = json.loads(self.report.read_text())
        self.assertEqual(report['model']['maxInputTokens'], 7936)
        self.assertEqual(report['launcher']['context_tokens'], 8192)
        self.assertIn('262,144 tokens (input + output)', result.stdout)
        self.assertIn('downloading missing Hugging Face files', result.stdout)
        self.assertIn('model loading complete', result.stdout)
        self.assertIn('[model startup] test bearer [redacted]', result.stdout)
        self.invoke('--context-tokens', '262145', ok=False)
        self.invoke('--context-tokens', '256', '--max-tokens', '256', ok=False)

    def test_interactive_context_reprompts_and_reserves_output(self):
        from argparse import Namespace
        args = Namespace(context_tokens=None, max_input_tokens=None, max_tokens=512)
        stream = io.StringIO('invalid\n262145\n512\n32768\n')
        with patch.object(stream, 'isatty', return_value=True), patch('sys.stdin', stream), redirect_stdout(io.StringIO()) as output:
            launch.choose_context(args)
        self.assertEqual(args.max_input_tokens, 32256)
        self.assertEqual(args.context_tokens, 32768)
        self.assertEqual(output.getvalue().count('Enter an integer'), 3)

    def test_context_enter_and_eof_keep_cpu_suggestion(self):
        from argparse import Namespace
        for answer in ('\n', ''):
            args = Namespace(context_tokens=None, max_input_tokens=None, max_tokens=64)
            stream = io.StringIO(answer)
            with patch.object(stream, 'isatty', return_value=True), patch('sys.stdin', stream), redirect_stdout(io.StringIO()):
                launch.choose_context(args)
            self.assertEqual(args.context_tokens, 256)

    def test_model_context_reserves_output_tokens(self):
        self.invoke('--max-tokens','32')
        self.assertEqual(json.loads(self.report.read_text())['model']['maxInputTokens'],256-32)
        self.invoke('--context-tokens', '262144', '--max-tokens', '32')
        self.assertEqual(json.loads(self.report.read_text())['model']['maxInputTokens'],262144-32)
        failed=self.invoke('--max-input-tokens','262144',ok=False)
        self.assertIn('Invalid bounded',failed.stderr)

    def test_http_error_body_is_closed_before_converting_to_cli_error(self):
        response_body = io.BytesIO(b'{"error":"fixture"}')
        error = launch.urllib.error.HTTPError(
            'http://127.0.0.1/api/model-hosting', 401, 'Unauthorized', {}, response_body)
        opener = Mock()
        opener.open.side_effect = error
        with patch.object(launch.urllib.request, 'build_opener', return_value=opener):
            with self.assertRaisesRegex(ValueError, 'HTTP 401'):
                launch.request('http://127.0.0.1')
        self.assertTrue(response_body.closed)
    def test_interactive_no_starts_and_reaps_owned_services(self):
        output=self.invoke()
        self.assertIn('Back up configuration',output.stdout)
        self.assertIn('CPU suggestion: 256 total tokens, 64 output; 4 threads; 120s request timeout.',output.stdout)
        self.assertIn('not a latency guarantee',output.stdout)
        self.assertIn('received request POST /api/chat',output.stdout)
        self.assertIn('running; waiting for provider',output.stdout)
        self.assertIn('completed HTTP 200',output.stdout)
        report=json.loads(self.report.read_text())
        self.assertIsNone(report['backupArchive'])
        self.assertEqual(report['routes']['default'],{'kind':'local','id':'local-lfm3-17b'})
        self.assertEqual(report['model']['requestTimeoutSeconds'],120)
        self.assertEqual(report['model']['maxInputTokens'],192)
        self.assertEqual(report['model']['maxTokens'],64)
        self.assertEqual(report['launcher']['context_tokens'],256)
        self.assertFalse(report['vscode']['configured'])
        with self.assertRaises(ProcessLookupError):os.kill(report['relay']['pid'],0)
        with socket.socket() as connection:self.assertNotEqual(connection.connect_ex(('127.0.0.1',int(report['relay']['origin'].rsplit(':',1)[1]))),0)
    def test_interactive_yes_uses_named_configmanager_archive_before_changes(self):
        config=self.home/'.config/architex-relay/model-hosting.json';config.parent.mkdir(parents=True)
        old={'format':'suite-model-hosting','version':1,'models':[],'routes':None};config.write_text(json.dumps(old))
        output=self.invoke(input='yes\nBefore local setup\n')
        self.assertIn('Backup name',output.stdout)
        report=json.loads(self.report.read_text());archive=Path(report['backupArchive'])
        self.assertEqual(archive.name,'Before local setup.zip')
        from scripts.configmanager import read_archive
        _,payloads=read_archive(archive)
        self.assertIn(json.dumps(old).encode(),payloads.values())
        self.assertNotEqual(json.loads(config.read_text())['routes'],None)
    def test_requested_backup_failure_prevents_configuration_changes(self):
        self.invoke(input='yes\n../../unsafe\n',ok=False)
        self.assertFalse(self.report.exists())
        self.assertFalse((self.home/'.config/architex-relay/model-hosting.json').exists())
    def test_occupied_port_never_attaches_or_modifies_settings(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));listener.listen()
            self.invoke('--port',listener.getsockname()[1],ok=False)
        self.assertFalse(self.report.exists())
    def test_failed_model_load_keeps_previous_routes(self):
        self.fake.write_text(FAKE.replace("if a.model.endswith('/crash'):", "if True:"))
        self.invoke('--backup','no',ok=False)
        config=json.loads((self.home/'.config/architex-relay/model-hosting.json').read_text())
        self.assertEqual(config['routes']['default'],{'kind':'remote','id':'edenai'})
        self.assertEqual(config['routes']['inputs'],{})
        self.assertFalse(self.report.exists())
    def test_health_without_chat_restores_routes(self):
        self.fake.write_text(FAKE)
        result=self.invoke('--backup','no',ok=False)
        self.assertIn('Local chat preflight failed',result.stderr)
        self.assertIn('failed HTTP 502 code=provider_http_error',result.stdout)
        config=json.loads((self.home/'.config/architex-relay/model-hosting.json').read_text())
        self.assertEqual(config['routes']['default'],{'kind':'remote','id':'edenai'})
        self.assertFalse(self.report.exists())

    def test_once_cannot_configure_a_stopped_editor_endpoint(self):
        from argparse import Namespace
        with self.assertRaisesRegex(ValueError,'--once stops the relay'):
            launch.run(Namespace(once=True,no_vscode=False))

    def test_route_merge_and_all_editor_model_overrides(self):
        old={'models':[{'id':'old'}],'routes':{'default':{'kind':'remote','id':'remote'},'inputs':{'image':{'kind':'remote','id':'vision'}}}}
        updated=launch.adapt_catalog(old,{'id':'new'})
        self.assertEqual(updated['routes']['inputs']['image'],old['routes']['inputs']['image'])
        self.assertEqual(old['models'],[{'id':'old'}])
        settings=launch.editor_settings('http://127.0.0.1:8765',1800)
        self.assertEqual(settings['transport'],'relay');self.assertEqual(settings['endpoint'],'http://127.0.0.1:8765/api/chat')
        self.assertEqual(settings['purposeModels'],{});self.assertEqual(settings['handoffMode'],'off')
        self.assertNotIn('apiKey',settings);self.assertNotIn('allowEdits',settings)
        self.assertNotIn('modelRoutingRevision',settings)
    def test_backup_filename_is_literal_and_eof_is_no(self):
        self.assertEqual(launch.backup_name('local $(echo nope)'), 'local $(echo nope).zip')
        for value in ('','..','a/b','a\\b'):
            with self.assertRaises(ValueError):launch.backup_name(value)
        from argparse import Namespace
        with patch('sys.stdin',io.StringIO('')),redirect_stdout(io.StringIO()):
            self.assertIsNone(launch.choose_backup(Namespace(backup='ask',backup_name=None,backup_dir=self.root)))


if __name__=='__main__':unittest.main()
