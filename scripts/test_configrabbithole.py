"""Disposable configuration tests; no live credentials or editor required."""
import argparse
import json
import io
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import configrabbithole as tool


class ConfigurationTest(unittest.TestCase):
    def test_provider_and_editor_bridge(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            args = argparse.Namespace(config=root/'providers.json', model_hosting_config=None,
                                      no_vscode=False, vscode_user_dir=root/'User')
            (root/'model-hosting.json').write_text(json.dumps({'models': [], 'routes': {'default': {'kind': 'local', 'id': 'old'}}}))
            answers = iter(['gemini', '', 'fixture-model', '', '', '', 'yes'])
            with patch('builtins.input', side_effect=lambda _: next(answers)), patch.object(tool.getpass, 'getpass', return_value='fixture-key'), patch.object(tool.cm, 'editor_exchange', return_value={}) as bridge:
                tool.configure(args)
            data = json.loads(args.config.read_text())
            self.assertEqual(data['activeProfileId'], 'gemini')
            self.assertEqual({profile['id'] for profile in data['profiles']}, set(tool.relay_config.TEMPLATES))
            self.assertEqual(next(p for p in data['profiles'] if p['id'] == 'gemini')['apiKey'], 'fixture-key')
            self.assertEqual(args.config.stat().st_mode & 0o777, 0o600)
            self.assertIsNone(json.loads((root/'model-hosting.json').read_text())['routes'])
            self.assertEqual(bridge.call_args.args[2]['settings']['transport'], 'relay')

    def test_failed_bridge_does_not_save(self):
        with tempfile.TemporaryDirectory() as folder:
            args = argparse.Namespace(config=Path(folder)/'providers.json', model_hosting_config=None,
                                      no_vscode=False, vscode_user_dir=Path(folder)/'User')
            with patch('builtins.input', return_value=''), patch.object(tool.getpass, 'getpass', return_value='fixture-key'), patch.object(tool.cm, 'editor_exchange', side_effect=ValueError('unavailable')):
                with self.assertRaises(ValueError):
                    tool.configure(args)
            self.assertFalse(args.config.exists())

    def test_print_config_includes_keys_without_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root/'providers.json'
            content = json.dumps({'profiles': [{'apiKey': 'fixture-relay-key'}]})
            path.write_text(content)
            args = argparse.Namespace(config=path, model_hosting_config=None,
                                      no_vscode=False, vscode_user_dir=root/'User')
            output = io.StringIO()
            exported = {'settings': {'apiKey': {'globalValue': 'fixture-setting-key'}},
                        'folders': [], 'secrets': {'providerKey:https://example.test': 'fixture-editor-key'}}
            with redirect_stdout(output), redirect_stderr(io.StringIO()), patch.object(tool.cm, 'editor_exchange', return_value=exported) as bridge:
                tool.print_config(args)
            result = json.loads(output.getvalue())
            self.assertEqual(result['files']['providers']['config']['profiles'][0]['apiKey'], 'fixture-relay-key')
            self.assertEqual(result['vscode'], exported)
            self.assertIsNone(result['files']['modelHosting']['config'])
            self.assertEqual(path.read_text(), content)
            bridge.assert_called_once_with(args, args.vscode_user_dir, action='export')

    def test_print_relay_only_does_not_open_editor_or_create_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            args = argparse.Namespace(config=root/'missing.json', model_hosting_config=root/'custom.json', no_vscode=True)
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()), patch.object(tool.cm, 'editor_exchange') as bridge:
                tool.print_config(args)
            bridge.assert_not_called()
            self.assertEqual(list(root.iterdir()), [])
