"""Isolated configuration/key roundtrips; never reads the real user's settings."""
import argparse
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import zipfile
from scripts import configmanager as cm


class ConfigManagerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.home, self.root = self.base/'home', self.base/'repo'
        self.home.mkdir(); self.root.mkdir()
        self.archive = self.base/'private.config.zip'
        self.env = {'PATH': os.environ['PATH'], 'HOME': str(self.home),
                    'OPENAI_API_KEY': "test-key-$(`touch DO_NOT_RUN`)'\nnext", 'HF_TOKEN': 'test-hf-key'}
        self.env.update({'AWS_ACCESS_KEY_ID': 'fixture-aws-access',
                         'AWS_SECRET_ACCESS_KEY': 'fixture-aws-secret',
                         'AWS_SESSION_TOKEN': 'fixture-aws-session',
                         'XDG_CONFIG_HOME': str(self.home/'.config'),
                         'XDG_DATA_HOME': str(self.home/'.local/share')})
        if os.name == 'nt':
            for key in ('SystemRoot','WINDIR','HOMEDRIVE','HOMEPATH','TEMP','TMP'):
                if os.environ.get(key): self.env[key] = os.environ[key]
            self.env.update({'USERPROFILE':str(self.home),'APPDATA':str(self.home/'AppData/Roaming'),
                             'LOCALAPPDATA':str(self.home/'AppData/Local'),'TEMP':str(self.base),'TMP':str(self.base)})
        self.env['RABBITHOLE_SHARED_STORAGE'] = str(self.home/'.config/rabbithole-cli/shared')
        self.env['RABBITHOLE_SHARED_API_KEY'] = 'fixture-shared-secret'
    def editor_dir(self, home):
        return Path(home)/'AppData/Roaming/Code/User' if os.name == 'nt' else Path(home)/'.config/Code/User'
    def local_data_dir(self, home):
        return Path(home)/'AppData/Local' if os.name == 'nt' else Path(home)/'.local/share'
    def run_cli(self, *args, home=None, root=None, ok=True):
        selected_home = Path(home or self.home)
        environment = dict(self.env)
        if os.name == 'nt':
            environment.update({'HOME':str(selected_home),'USERPROFILE':str(selected_home),
                                'APPDATA':str(selected_home/'AppData/Roaming'),
                                'LOCALAPPDATA':str(selected_home/'AppData/Local'),
                                'XDG_CONFIG_HOME':str(selected_home/'.config'),
                                'XDG_DATA_HOME':str(selected_home/'.local/share')})
        command = ([sys.executable, str(cm.ROOT/'scripts/configmanager.py')] if os.name == 'nt'
                   else [str(cm.ROOT/'configmanager.sh')])
        result = subprocess.run([*command, *map(str,args), '--root',str(root or self.root), '--home',str(selected_home)],
                                env=environment, text=True, capture_output=True)
        if ok:self.assertEqual(result.returncode,0,result.stderr)
        else:self.assertNotEqual(result.returncode,0)
        self.assertNotIn(self.env['HF_TOKEN'],result.stdout+result.stderr)
        return result
    def assert_posix_mode(self, path, expected):
        # Windows exposes only its read-only attribute through these POSIX bits;
        # production permission isolation depends on the selected directory ACL.
        if os.name != 'nt':
            self.assertEqual(Path(path).stat().st_mode & 0o777, expected)
    def seed(self):
        paths = {self.root/'.env': b'CUSTOM_API_KEY=fixture-credential\n',
                 self.root/'config.toml': b'[sandbox]\nmode="docker"\n',
                 self.root/'.agents/agents/reviewer.md': b'local user rules',
                 self.root/'.codex/skills/my-skill/SKILL.md': b'user skill',
                 self.home/'.config/architex-relay/providers.json': b'{"apiKey":"test-provider-secret"}',
                 self.home/'.config/architex-relay/providers.images.json': b'{"apiKey":"test-image-secret"}',
                 self.home/'.config/architex-relay/model-hosting.json': b'{"routes":{"default":"local"}}',
                 self.home/'.config/architex-relay/localrelayinference.json': b'{"format":"tlal-local-relay-inference/v1"}',
                 self.home/'.config/reportix/search.json': b'{"apiKey":"test-search-secret"}',
                 self.editor_dir(self.home)/'settings.json': b'{"codingagent.temperature":0.1}',
                 self.local_data_dir(self.home)/'com.bdug.tlalos/config/providers.json': b'{"apiKey":"test-desktop-secret"}'}
        for path, value in paths.items():path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(value)
        return paths
    def test_interrupted_restore_journal_recovers_files_and_modes(self):
        scope = self.base/'journal-scope'; scope.mkdir()
        existing, created = scope/'existing.json', scope/'created.json'
        existing.write_bytes(b'old'); existing.chmod(0o640)
        writes = {existing: b'new', created: b'new'}
        previous = {existing: 0o640, created: None}
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, writes, previous)
        existing.write_bytes(b'new'); created.write_bytes(b'new')
        cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(existing.read_bytes(), b'old')
        self.assert_posix_mode(existing, 0o640)
        self.assertFalse(created.exists())
        self.assertFalse(transaction.exists())

    def test_restore_journal_caps_aggregate_destination_backup_size(self):
        scope = self.base/'aggregate-backup-scope'; scope.mkdir()
        first, second = scope/'first.json', scope/'second.json'
        first.write_bytes(b'a'*40); second.write_bytes(b'b'*40)
        root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        with patch.object(cm, 'LIMIT', 64):
            with self.assertRaisesRegex(ValueError, 'backup size limit'):
                cm.stage_restore_transaction(root, {first: b'new', second: b'new'},
                                            {first: 0o600, second: 0o600})
        self.assertEqual(list(root.iterdir()), [])
        self.assertEqual(first.read_bytes(), b'a'*40)
        self.assertEqual(second.read_bytes(), b'b'*40)

    @unittest.skipIf(os.name == 'nt', 'POSIX flock thread behavior is not used on Windows')
    def test_restore_lock_serializes_concurrent_transactions(self):
        lock = self.home/'.config/tlal-os/configmanager/restore.lock'
        first_entered, release_first, second_entered = threading.Event(), threading.Event(), threading.Event()
        def hold_first():
            with cm.exclusive_restore_lock(lock):
                first_entered.set()
                release_first.wait(5)
        def acquire_second():
            with cm.exclusive_restore_lock(lock):
                second_entered.set()
        first = threading.Thread(target=hold_first)
        second = threading.Thread(target=acquire_second)
        first.start(); self.assertTrue(first_entered.wait(2))
        second.start()
        self.assertFalse(second_entered.wait(0.1))
        release_first.set()
        self.assertTrue(second_entered.wait(2))
        first.join(2); second.join(2)
        self.assertFalse(first.is_alive()); self.assertFalse(second.is_alive())

    @unittest.skipUnless(os.name == 'nt', 'requires the Windows msvcrt byte-range lock')
    def test_windows_restore_lock_serializes_processes(self):
        lock=self.home/'.config/tlal-os/configmanager/restore.lock'
        first_entered=self.base/'first-lock-entered'
        release_first=self.base/'release-first-lock'
        second_ready=self.base/'second-lock-ready'
        second_entered=self.base/'second-lock-entered'
        prefix=(f"import sys,time\nsys.path.insert(0,{str(cm.ROOT/'scripts')!r})\n"
                "from pathlib import Path\nfrom configmanager import exclusive_restore_lock\n")
        first_script=(prefix+f"with exclusive_restore_lock({str(lock)!r}):\n"
                      f" Path({str(first_entered)!r}).write_text('ready')\n"
                      f" while not Path({str(release_first)!r}).exists(): time.sleep(.01)\n")
        second_script=(prefix+f"Path({str(second_ready)!r}).write_text('ready')\n"
                       f"with exclusive_restore_lock({str(lock)!r}):\n"
                       f" Path({str(second_entered)!r}).write_text('ready')\n")
        child_env={key:os.environ[key] for key in ('PATH','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE')
                   if os.environ.get(key)}
        processes=[]
        def wait_for(path, process):
            deadline=time.monotonic()+10
            while time.monotonic()<deadline:
                if path.exists(): return
                if process.poll() is not None:
                    self.fail(f'Lock child exited early: {process.stderr.read().decode(errors="replace")}')
                time.sleep(.01)
            self.fail(f'Lock child did not create {path.name}')
        try:
            first=subprocess.Popen([sys.executable,'-c',first_script],env=child_env,stderr=subprocess.PIPE)
            processes.append(first)
            wait_for(first_entered,first)
            second=subprocess.Popen([sys.executable,'-c',second_script],env=child_env,stderr=subprocess.PIPE)
            processes.append(second)
            wait_for(second_ready,second)
            deadline=time.monotonic()+.25
            while time.monotonic()<deadline and not second_entered.exists(): time.sleep(.01)
            self.assertFalse(second_entered.exists(),'second restore entered while first still held the lock')
            release_first.write_text('release')
            self.assertEqual(first.wait(timeout=10),0,first.stderr.read().decode(errors='replace'))
            self.assertEqual(second.wait(timeout=10),0,second.stderr.read().decode(errors='replace'))
            self.assertTrue(second_entered.exists())
        finally:
            release_first.write_text('release')
            for process in processes:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)

    def test_restore_dry_run_does_not_recover_or_mutate_a_pending_journal(self):
        self.seed(); self.run_cli('collect', self.archive)
        destination = self.root/'.env'; destination.write_bytes(b'original before interrupted restore')
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'archive value'}, {destination: 0o600})
        destination.write_bytes(b'partially restored')
        result = self.run_cli('restore', self.archive, '--dry-run', ok=False)
        self.assertIn('Pending restore recovery', result.stderr)
        self.assertEqual(destination.read_bytes(), b'partially restored')
        self.assertTrue(transaction.exists())

    def test_committed_restore_journal_preserves_new_files(self):
        scope = self.base/'committed-scope'; scope.mkdir()
        destination = scope/'value.json'
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: None})
        destination.write_bytes(b'new')
        cm.commit_restore_transaction(transaction)
        cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(destination.read_bytes(), b'new')
        self.assertFalse(transaction.exists())

    def test_committed_journal_cleanup_keeps_marker_until_rollback_data_is_gone(self):
        scope = self.base/'cleanup-scope'; scope.mkdir()
        destination = scope/'value.json'; destination.write_bytes(b'old')
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: 0o600})
        destination.write_bytes(b'new')
        cm.commit_restore_transaction(transaction)
        original_unlink = Path.unlink
        def fail_journal_unlink(path, *args, **kwargs):
            if path == transaction/'transaction.json':
                raise PermissionError('injected cleanup failure')
            return original_unlink(path, *args, **kwargs)
        with patch.object(Path, 'unlink', fail_journal_unlink):
            with self.assertRaises(PermissionError):
                cm.cleanup_committed_transaction(transaction, transaction_root)
        self.assertTrue((transaction/'committed').exists())
        cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(destination.read_bytes(), b'new')
        self.assertFalse(transaction.exists())

    @unittest.skipIf(os.name == 'nt', 'dangling symlink setup requires Windows developer mode')
    def test_dangling_commit_marker_is_not_treated_as_uncommitted(self):
        scope = self.base/'dangling-commit-scope'; scope.mkdir()
        destination = scope/'value.json'
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: None})
        destination.write_bytes(b'new')
        (transaction/'committed').symlink_to(transaction/'missing-marker')
        with self.assertRaisesRegex(ValueError, 'commit marker'):
            cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(destination.read_bytes(), b'new')
        self.assertTrue(transaction.exists())

    def test_interrupted_restore_requires_original_destination_mapping(self):
        scope = self.base/'mapped-scope'; scope.mkdir()
        destination = scope/'value.json'
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: None})
        destination.write_bytes(b'new')
        with self.assertRaisesRegex(ValueError, 'original destination mappings'):
            cm.recover_restore_transactions(transaction_root, [self.home])
        self.assertTrue(transaction.exists())
        self.assertEqual(destination.read_bytes(), b'new')

    def test_interrupted_restore_rejects_journal_path_outside_scope(self):
        scope = self.base/'safe-scope'; scope.mkdir()
        outside = self.base/'outside.json'; outside.write_bytes(b'untouched')
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {scope/'placeholder': b'new'}, {scope/'placeholder': None})
        journal = json.loads((transaction/'transaction.json').read_text())
        journal['files'][0]['path'] = str(outside)
        (transaction/'transaction.json').write_text(json.dumps(journal))
        with self.assertRaisesRegex(ValueError, 'original destination mappings'):
            cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(outside.read_bytes(), b'untouched')

    def test_interrupted_restore_rejects_corrupt_backup_before_mutation(self):
        scope = self.base/'integrity-scope'; scope.mkdir()
        destination = scope/'value.json'; destination.write_bytes(b'old')
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: 0o600})
        destination.write_bytes(b'new')
        (transaction/'backup-0.bin').write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'integrity check'):
            cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(destination.read_bytes(), b'new')
        self.assertTrue(transaction.exists())

    def test_interrupted_restore_continues_after_one_backup_failure(self):
        scope = self.base/'partial-recovery-scope'; scope.mkdir()
        first, second = scope/'first.json', scope/'second.json'
        first.write_bytes(b'old-first'); second.write_bytes(b'old-second')
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        transaction = cm.stage_restore_transaction(transaction_root,
            {first: b'new-first', second: b'new-second'}, {first: 0o600, second: 0o600})
        first.write_bytes(b'new-first'); second.write_bytes(b'new-second')
        original_copy = cm.private_copy
        def fail_second_backup(source, destination):
            if Path(source).name == 'backup-1.bin':
                raise ValueError('injected backup validation failure')
            return original_copy(source, destination)
        with patch.object(cm, 'private_copy', side_effect=fail_second_backup):
            with self.assertRaisesRegex(ValueError, 'rollback was incomplete'):
                cm.recover_restore_transactions(transaction_root, [scope])
        self.assertEqual(first.read_bytes(), b'old-first')
        self.assertEqual(second.read_bytes(), b'new-second')
        self.assertTrue(transaction.exists())

    @unittest.skipUnless(hasattr(os, 'mkfifo'), 'FIFO creation is unavailable')
    def test_restore_refuses_non_regular_destination_without_blocking(self):
        scope = self.base/'special-file-scope'; scope.mkdir()
        destination = scope/'named-pipe'; os.mkfifo(destination)
        transaction_root = self.home/'.config/tlal-os/configmanager/restore-transactions'
        with self.assertRaisesRegex(ValueError, 'regular file'):
            cm.stage_restore_transaction(transaction_root, {destination: b'new'}, {destination: 0o600})
        self.assertEqual(list(transaction_root.iterdir()), [])
    def test_relocated_files_keys_environment_and_conflicts(self):
        originals=self.seed()
        collected_output=self.run_cli('collect',self.archive)
        for name in ('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'):
            self.assertNotIn(self.env[name], collected_output.stdout+collected_output.stderr)
        self.assert_posix_mode(self.archive, 0o600)
        _, collected = cm.read_archive(self.archive)
        environment = json.loads(collected['environment.json'])
        for name in ('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'):
            self.assertEqual(environment[name], self.env[name])
        for name in ('XDG_CONFIG_HOME', 'XDG_DATA_HOME'):
            self.assertEqual(environment[name], self.env[name])
        info=json.loads(self.run_cli('inspect',self.archive).stdout)
        self.assertFalse(info['coverage']['editorSecretStorage'])
        self.assertEqual(info['coverage']['browserOrigins'],{})
        self.assertTrue(info['scopes'])
        self.assertTrue(all(path == '[redacted]' for path in info['scopes'].values()))
        home,root=self.base/'other-home',self.base/'other-repo';home.mkdir();root.mkdir()
        self.run_cli('restore',self.archive,'--dry-run',home=home,root=root)
        self.assertFalse((root/'.env').exists())
        self.run_cli('restore',self.archive,'--overwrite',home=home,root=root)
        for path,value in originals.items():
            target=(root/path.relative_to(self.root)) if path.is_relative_to(self.root) else (home/path.relative_to(self.home))
            self.assertEqual(target.read_bytes(),value)
            self.assert_posix_mode(target, 0o600)
        restored=home/'.config/tlal-os/restored-environment.env'
        if shutil.which('sh'):
            result=subprocess.run(['sh','-c','. "$1"; printf "%s" "$OPENAI_API_KEY"','sh',str(restored)],cwd=self.base,env={'PATH':os.environ['PATH']},capture_output=True,text=True,check=True)
            self.assertEqual(result.stdout,self.env['OPENAI_API_KEY'])
        self.assertFalse((self.base/'DO_NOT_RUN').exists())
        self.run_cli('restore',self.archive,home=home,root=root,ok=False)
        self.run_cli('restore',self.archive,'--overwrite',home=home,root=root)

    def test_custom_xdg_roots_are_collected_and_require_explicit_restore_maps(self):
        config=self.home/'private-config';data=self.home/'private-data'
        self.env.update({'XDG_CONFIG_HOME':str(config),'XDG_DATA_HOME':str(data)})
        provider=config/'architex-relay/providers.json';provider.parent.mkdir(parents=True)
        provider.write_text('{"apiKey":"fixture-xdg-provider"}')
        shared=data/'RabbitHole/shared/config.json';shared.parent.mkdir(parents=True)
        shared.write_text('{"storage":"fixture-xdg-data"}')
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        environment=json.loads(payloads['environment.json'])
        self.assertEqual(environment['XDG_CONFIG_HOME'],str(config))
        self.assertEqual(environment['XDG_DATA_HOME'],str(data))
        self.assertEqual(payloads['files/user-config/architex-relay/providers.json'],provider.read_bytes())
        self.assertEqual(payloads['files/user-local/RabbitHole/shared/config.json'],shared.read_bytes())

        home=self.base/'xdg-restore-home';home.mkdir()
        target_config=home/'config';target_data=home/'data'
        self.run_cli('restore',self.archive,'--map','user-config='+str(target_config),
                     '--map','user-local='+str(target_data),home=home,root=self.base/'repo')
        self.assertEqual((target_config/'architex-relay/providers.json').read_bytes(),provider.read_bytes())
        self.assertEqual((target_data/'RabbitHole/shared/config.json').read_bytes(),shared.read_bytes())

    def test_named_editor_profile_configuration_roundtrips(self):
        editor_user=self.editor_dir(self.home)
        profile=editor_user/'profiles/team-editor'
        files={profile/'tasks.json':b'{"version":"2.0.0","tasks":[]}',
               profile/'mcp.json':b'{"servers":{}}',
               profile/'extensions.json':b'[{"identifier":{"id":"example.extension"}}]',
               profile/'settings.json':b'{"editor.wordWrap":"on"}',
               profile/'keybindings.json':b'[{"key":"ctrl+alt+j","command":"editor.action.commentLine"}]',
               profile/'prompts/review.prompt.md':b'Review this change carefully.\n',
               profile/'chatLanguageModels.json':b'[]',
               profile/'snippets/javascript.json':b'{"console log":{"prefix":"clg","body":"console.log($1)"}}'}
        for path,raw in files.items():
            path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(raw)
        profile_store=editor_user/'globalStorage/storage.json'
        profile_store.parent.mkdir(parents=True,exist_ok=True)
        profile_store.write_text(json.dumps({'telemetry.machineId':'fixture-machine-secret',
             'userDataProfiles':[{'name':'Team','location':profile.as_uri(),'icon':'briefcase'}],
             'profileAssociations':{self.root.as_uri():'team-editor'},
             'backupWorkspaces':['private-recent-workspace']}))
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        for path in files:
            self.assertIn('files/editor-user/'+path.relative_to(editor_user).as_posix(),payloads)
        portable=json.loads(payloads['editor-profiles.json'])
        self.assertNotIn('fixture-machine-secret',payloads['editor-profiles.json'].decode())
        self.assertNotIn('backupWorkspaces',payloads['editor-profiles.json'].decode())
        home,root=self.base/'profile-home',self.base/'profile-repo';home.mkdir();root.mkdir()
        target_store=self.editor_dir(home)/'globalStorage/storage.json'
        target_store.parent.mkdir(parents=True)
        target_store.write_text(json.dumps({'telemetry.machineId':'target-machine','untouched':'keep',
             'userDataProfiles':[{'name':'Old Team','location':(home/'old-user/profiles/team-editor').as_uri()},
                                 {'name':'Local','location':(home/'old-user/profiles/local').as_uri()}]}))
        self.run_cli('restore',self.archive,'--overwrite',home=home,root=root)
        for path,raw in files.items():
            restored=self.editor_dir(home)/path.relative_to(editor_user)
            self.assertEqual(restored.read_bytes(),raw)
        restored_store=json.loads(target_store.read_text())
        restored_profiles={cm.profile_location_id(item['location']):item
                           for item in restored_store['userDataProfiles']}
        self.assertEqual(len(restored_profiles),2)
        restored_profile=restored_profiles['team-editor']
        self.assertEqual(restored_profile['name'],'Team')
        self.assertEqual(restored_profile['location']['path'],str(self.editor_dir(home)/'profiles/team-editor'))
        self.assertEqual(restored_store['profileAssociations'][root.as_uri()],'team-editor')
        self.assertEqual(restored_store['telemetry.machineId'],'target-machine')
        self.assertEqual(restored_store['untouched'],'keep')
        self.assertEqual(restored_profiles['local']['name'],'Local')

    def test_default_profile_extension_recommendations_are_portable_not_installed(self):
        source_dir=self.home/'.vscode/extensions';source_dir.mkdir(parents=True)
        private_location=str(source_dir/'publisher.extension-1.2.3')
        manifest=source_dir/'extensions.json'
        manifest.write_text(json.dumps([
            {'identifier':{'id':'Publisher.Extension'},'version':'1.2.3','location':private_location,
             'relativeLocation':'publisher.extension-1.2.3','metadata':{'installedTimestamp':123}},
            {'identifier':{'id':'invalid id'},'version':'0.0.1','location':'private'},
        ]))
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        recommendations=json.loads(payloads['editor-extension-recommendations.json'])
        self.assertEqual(recommendations,{'extensions':[{'id':'Publisher.Extension','version':'1.2.3'}]})
        self.assertNotIn(private_location,payloads['editor-extension-recommendations.json'].decode())
        inspected=json.loads(self.run_cli('inspect',self.archive).stdout)
        self.assertEqual(inspected['editorExtensions'],recommendations['extensions'])
        target_home=self.base/'extension-target-home';target_home.mkdir()
        result=self.run_cli('restore',self.archive,home=target_home,root=self.base/'extension-target-root')
        restored=json.loads(result.stdout)
        self.assertEqual(restored['editorExtensions'],recommendations['extensions'])
        self.assertFalse((target_home/'.vscode/extensions/extensions.json').exists())

    def test_extension_recommendation_payload_rejects_malformed_or_duplicate_entries(self):
        invalid=[{'extensions':[{'id':'../command','version':'1.0'}]},
                 {'extensions':[{'id':'example.extension','version':'1.0','path':'/private'}]},
                 {'extensions':[{'id':'Example.Extension','version':'1.0'},
                                {'id':'example.extension','version':'1.0'}]}]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError):
                cm.parse_extension_recommendations(json.dumps(value).encode())

    def test_nonstandard_vscode_extensions_directory_can_be_selected(self):
        extension_dir=self.base/'custom-code-extensions';extension_dir.mkdir()
        (extension_dir/'extensions.json').write_text(json.dumps([
            {'identifier':{'id':'example.custom'},'version':'4.5.6'}]))
        self.run_cli('collect',self.archive,'--vscode-extensions-dir',str(extension_dir))
        _,payloads=cm.read_archive(self.archive)
        self.assertEqual(json.loads(payloads['editor-extension-recommendations.json']),
                         {'extensions':[{'id':'example.custom','version':'4.5.6'}]})

    @unittest.skipIf(os.name=='nt','symlink creation may require Windows developer mode')
    def test_projected_editor_metadata_rejects_unapproved_symlinks(self):
        extension_dir=self.home/'.vscode/extensions';extension_dir.mkdir(parents=True)
        outside=self.base/'outside-extensions.json'
        outside.write_text(json.dumps([{'identifier':{'id':'example.extension'},'version':'1.0'}]))
        (extension_dir/'extensions.json').symlink_to(outside)
        self.run_cli('collect',self.archive,ok=False)
        self.assertFalse(self.archive.exists())

    def test_windows_profile_workspace_association_rebases_to_local_scope(self):
        target_root=self.base/'windows-profile-target';target_root.mkdir()
        target_user=target_root/'User'
        destination,raw=cm.rebase_profile_metadata(
            json.dumps({'profiles':[{'id':'work','name':'Work'}],
                        'workspaces':{'file:///C:/Users/alice/project':'work'}}).encode(),
            {'scopes':{'repo':r'C:\\Users\\alice\\project'}},
            {'repo':target_root/'repo','editor-user':target_user})
        self.assertEqual(destination,target_user/'globalStorage/storage.json')
        metadata=json.loads(raw)
        self.assertEqual(metadata['profileAssociations'][(target_root/'repo').as_uri()],'work')
        self.assertEqual(metadata['userDataProfiles'][0]['location']['path'],
                         str(target_user/'profiles/work'))

    def test_profile_metadata_rejects_duplicate_ids_and_dangling_associations(self):
        manifest={'scopes':{'repo':str(self.root)}}
        scopes={'repo':self.root,'editor-user':self.base/'User'}
        duplicate={'profiles':[{'id':'one','name':'One'},{'id':'one','name':'Again'}],
                   'workspaces':{}}
        dangling={'profiles':[{'id':'one','name':'One'}],
                  'workspaces':{self.root.as_uri():'missing'}}
        for value in (duplicate,dangling):
            with self.subTest(value=value), self.assertRaises(ValueError):
                cm.rebase_profile_metadata(json.dumps(value).encode(),manifest,scopes)

    def test_code_profile_can_be_archived_as_explicit_inert_file(self):
        marker=self.base/'profile-import-ran'
        exported=self.base/'team.code-profile'
        raw=json.dumps({'name':'Team','settings':json.dumps({'review.command':f'touch {marker}'}),
                        'extensions':json.dumps(['example.extension'])}).encode()
        exported.write_bytes(raw)
        self.run_cli('collect',self.archive,'--include','vscode-profile='+str(exported))
        _,payloads=cm.read_archive(self.archive)
        member='files/extra-vscode-profile/team.code-profile'
        self.assertEqual(payloads[member],raw)
        target=self.base/'profile-import';target.mkdir()
        self.run_cli('restore',self.archive,'--map','extra-vscode-profile='+str(target),
                     home=self.base/'profile-home',root=self.base/'profile-root')
        self.assertEqual((target/'team.code-profile').read_bytes(),raw)
        self.assertFalse(marker.exists())

    def test_repository_profile_families_roundtrip_as_inert_data(self):
        marker=self.base/'profile-command-ran'
        files={
            self.root/'profiles/runtime.json':json.dumps({'id':'runtime','command':f'touch {marker}'}).encode(),
            self.root/'profiles/resources/team.resource-profile.json':b'{"id":"resource"}',
            self.root/'profiles/agent-configurations/reviewer.agent-profile.json':b'{"id":"agent-configuration"}',
            self.root/'profiles/recipes/review.recipe.json':b'{"id":"recipe"}',
            self.root/'profiles/database/schema.surql':b'DEFINE TABLE profile_test SCHEMALESS;\n',
        }
        for path,raw in files.items():
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(raw)
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        for path,raw in files.items():
            key='files/repo/'+path.relative_to(self.root).as_posix()
            self.assertEqual(payloads[key],raw)
        restored_root=self.base/'restored-profile-repo'
        restored_root.mkdir()
        self.run_cli('restore',self.archive,'--dry-run',root=restored_root)
        self.run_cli('restore',self.archive,root=restored_root)
        for path,raw in files.items():
            restored=restored_root/path.relative_to(self.root)
            self.assertEqual(restored.read_bytes(),raw)
        self.assertFalse(marker.exists())

    def test_remote_control_service_environment_and_private_config_are_backed_up(self):
        remote_values = {
            'REMOTE_CONTROL_ORIGIN': 'https://agents.example.invalid',
            'REMOTE_CONTROL_BOOTSTRAP_TOKEN': 'fixture-bootstrap-secret',
            'REMOTE_CONTROL_MODEL_ENDPOINT': 'https://models.example.invalid/v1/chat/completions',
            'REMOTE_CONTROL_MODEL': 'fixture-model',
            'REMOTE_CONTROL_MODEL_API_KEY': 'fixture-provider-secret',
            'REMOTE_CONTROL_DOCKER': '/usr/bin/docker',
            'REMOTE_CONTROL_BIND': '127.0.0.1',
            'REMOTE_CONTROL_PORT': '8091',
            'REMOTE_CONTROL_MAX_WORKERS': '2',
            'DOCKER_HOST': 'unix:///run/user/1000/docker.sock',
        }
        self.env.update(remote_values)
        env_file = self.home/'.config/tlal-remote-control.env'
        env_file.parent.mkdir(parents=True, exist_ok=True)
        env_file.write_text("REMOTE_CONTROL_BOOTSTRAP_TOKEN='fixture-bootstrap-secret'\n")
        private_config = self.base/'remote-control.json'
        private_config.write_text(json.dumps({
            'dataDir': str(self.base/'remote-data'),
            'sandboxImage': 'registry.invalid/agent@sha256:'+'a'*64,
            'workspaces': [{'id': 'demo', 'name': 'Demo', 'path': str(self.root)}],
        }))

        result = self.run_cli('collect', self.archive, '--include', 'remote-control='+str(private_config))
        _, payloads = cm.read_archive(self.archive)
        environment = json.loads(payloads['environment.json'])
        for name, value in remote_values.items():
            self.assertEqual(environment[name], value)
        self.assertEqual(payloads['files/user-config/tlal-remote-control.env'], env_file.read_bytes())
        self.assertEqual(payloads['files/extra-remote-control/remote-control.json'], private_config.read_bytes())
        self.assertNotIn(remote_values['REMOTE_CONTROL_BOOTSTRAP_TOKEN'], result.stdout+result.stderr)
        self.assertNotIn(remote_values['REMOTE_CONTROL_MODEL_API_KEY'], result.stdout+result.stderr)
    def test_headless_mcp_connections_and_private_credentials_roundtrip(self):
        root=self.home/'.config/rabbithole/mcp'
        connection=root/'connections.json'
        secret=root/'secrets/12345678-1234-1234-1234-123456789abc.json'
        connection.parent.mkdir(parents=True)
        secret.parent.mkdir()
        connection.write_text(json.dumps([{'id':'12345678-1234-1234-1234-123456789abc','name':'Local test','transport':'stdio','enabled':True}]))
        secret.write_text(json.dumps({'transport':'stdio','command':'node','args':[],'env':{'MCP_ACCESS_TOKEN':'fixture-secret'}}))

        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        connection_member='files/user-config/rabbithole/mcp/connections.json'
        secret_member='files/user-config/rabbithole/mcp/secrets/12345678-1234-1234-1234-123456789abc.json'
        self.assertIn(connection_member,payloads)
        self.assertIn(secret_member,payloads)
        self.assertIn(b'fixture-secret',payloads[secret_member])

        home,root2=self.base/'mcp-home',self.base/'mcp-repo';home.mkdir();root2.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root2)
        restored_connection=home/'.config/rabbithole/mcp/connections.json'
        restored_secret=home/'.config/rabbithole/mcp/secrets/12345678-1234-1234-1234-123456789abc.json'
        self.assertEqual(restored_connection.read_bytes(),connection.read_bytes())
        self.assertEqual(restored_secret.read_bytes(),secret.read_bytes())
        self.assert_posix_mode(restored_connection, 0o600)
        self.assert_posix_mode(restored_secret, 0o600)
    def test_headless_rag_cli_settings_profiles_and_credentials_roundtrip(self):
        root=self.home/'.config/rabbithole/rag'
        settings=root/'settings.json'
        global_state=root/'global-state.json'
        workspace_state=root/'workspaces'/('a'*64+'.json')
        secret=root/'secrets'/('b'*64+'.json')
        settings.parent.mkdir(parents=True)
        workspace_state.parent.mkdir(parents=True)
        secret.parent.mkdir(parents=True)
        settings.write_text(json.dumps({'codingagent.researchEnabled':True}))
        global_state.write_text(json.dumps({'activeProvider':'local-test'}))
        workspace_state.write_text(json.dumps({'providerProfiles':{'local-test':{'collection':'workspace'}}}))
        secret.write_text('fixture-rag-credential')

        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        members=[
            'files/user-config/rabbithole/rag/settings.json',
            'files/user-config/rabbithole/rag/global-state.json',
            'files/user-config/rabbithole/rag/workspaces/'+('a'*64)+'.json',
            'files/user-config/rabbithole/rag/secrets/'+('b'*64)+'.json',
        ]
        for member in members:self.assertIn(member,payloads)
        self.assertEqual(payloads[members[-1]],b'fixture-rag-credential')

        home,root2=self.base/'rag-home',self.base/'rag-repo';home.mkdir();root2.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root2)
        restored=[home/'.config/rabbithole/rag/settings.json',home/'.config/rabbithole/rag/global-state.json',
                  home/'.config/rabbithole/rag/workspaces'/('a'*64+'.json'),home/'.config/rabbithole/rag/secrets'/('b'*64+'.json')]
        self.assertEqual([path.read_bytes() for path in restored],[payloads[member] for member in members])
        for path in restored: self.assert_posix_mode(path, 0o600)
    def test_headless_shared_cli_config_and_sync_state_roundtrip(self):
        root=self.home/'.config/rabbithole-cli/shared'
        config=root/'config.json'
        state=root/'state'/(64*'a'+'.json')
        lock=root/'state'/(64*'a'+'.json.lock')
        config.parent.mkdir(parents=True)
        state.parent.mkdir(parents=True)
        config.write_text(json.dumps({'provider':'local-test','endpoint':'https://example.invalid','collection':'workspace-files','tenantId':'tenant','workspaceId':'project','apiKeyEnv':'RABBITHOLE_SHARED_API_KEY'}))
        state.write_text(json.dumps({'workspace-file-map':{'README.md':{'revision':'b'*24,'contentHash':'c'*64,'deleted':False,'mode':420}}}))
        lock.write_text('transient lock')

        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        config_member='files/user-config/rabbithole-cli/shared/config.json'
        state_member='files/user-config/rabbithole-cli/shared/state/'+64*'a'+'.json'
        environment=json.loads(payloads['environment.json'])
        self.assertIn(config_member,payloads)
        self.assertIn(state_member,payloads)
        self.assertEqual(environment['RABBITHOLE_SHARED_STORAGE'],self.env['RABBITHOLE_SHARED_STORAGE'])
        self.assertEqual(environment['RABBITHOLE_SHARED_API_KEY'],self.env['RABBITHOLE_SHARED_API_KEY'])
        self.assertNotIn('files/user-config/rabbithole-cli/shared/state/'+64*'a'+'.json.lock',payloads)

        home,root2=self.base/'shared-home',self.base/'shared-repo';home.mkdir();root2.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root2)
        restored_config=home/'.config/rabbithole-cli/shared/config.json'
        restored_state=home/'.config/rabbithole-cli/shared/state'/(64*'a'+'.json')
        self.assertEqual(restored_config.read_bytes(),config.read_bytes())
        self.assertEqual(restored_state.read_bytes(),state.read_bytes())
        self.assert_posix_mode(restored_config, 0o600)
        self.assert_posix_mode(restored_state, 0o600)
    def test_windows_shared_cli_local_appdata_storage_roundtrip(self):
        root=self.local_data_dir(self.home)/'RabbitHole/shared'
        config=root/'config.json'
        state=root/'state'/(64*'d'+'.json')
        config.parent.mkdir(parents=True)
        state.parent.mkdir(parents=True)
        config.write_text(json.dumps({'provider':'local-test','endpoint':'https://example.invalid','collection':'workspace-files','tenantId':'tenant','workspaceId':'project','apiKeyEnv':'RABBITHOLE_SHARED_API_KEY'}))
        state.write_text(json.dumps({'workspace-file-map':{'README.md':{'revision':'e'*24,'contentHash':'f'*64,'deleted':False,'mode':420}}}))
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        config_member='files/user-local/RabbitHole/shared/config.json'
        state_member='files/user-local/RabbitHole/shared/state/'+64*'d'+'.json'
        self.assertIn(config_member,payloads)
        self.assertIn(state_member,payloads)
        home,repo=self.base/'windows-shared-home',self.base/'windows-shared-repo';home.mkdir();repo.mkdir()
        self.run_cli('restore',self.archive,home=home,root=repo)
        self.assertEqual((self.local_data_dir(home)/'RabbitHole/shared/config.json').read_bytes(),config.read_bytes())
        self.assertEqual((self.local_data_dir(home)/'RabbitHole/shared/state'/(64*'d'+'.json')).read_bytes(),state.read_bytes())

    def test_windows_discovery_uses_roaming_and_local_appdata_roots(self):
        roaming=self.home/'AppData/Roaming'
        local=self.home/'AppData/Local'
        config=self.home/'Config'
        environment={'USERPROFILE':str(self.home),'APPDATA':str(roaming),
                     'LOCALAPPDATA':str(local),'XDG_CONFIG_HOME':str(config)}
        args=argparse.Namespace(home=self.home,root=self.root,workspace=[],include=[],
            config=None,search_config=None,server_config=None,model_hosting_config=None,
            desktop_dir=None,vscode_user_dir=None,vscode_extensions_dir=None,skills_db=None,hf_home=None)
        inventory=cm.document(cm.INVENTORY)
        posix_path=type(self.home)
        with patch.object(cm,'Path',posix_path), patch.object(posix_path,'home',return_value=self.home), \
             patch.object(cm.os,'name','nt'), \
             patch.dict(cm.os.environ,environment,clear=True):
            scopes,_=cm.discover(args,inventory)
        self.assertEqual(scopes['user-config'],config)
        self.assertEqual(scopes['user-local'],local)
        self.assertEqual(scopes['editor-user'],roaming/'Code/User')
        self.assertEqual(scopes['editor-extensions'],self.home/'.vscode/extensions')
        self.assertEqual(scopes['desktop'],local/'com.bdug.tlalos')
        custom_extensions=self.home/'Custom VS Code/extensions'
        args.vscode_extensions_dir=custom_extensions
        with patch.object(cm,'Path',posix_path), patch.object(posix_path,'home',return_value=self.home), \
             patch.object(cm.os,'name','nt'), patch.dict(cm.os.environ,environment,clear=True):
            custom_scopes,_=cm.discover(args,inventory)
        self.assertEqual(custom_scopes['editor-extensions'],custom_extensions)

    def test_rabbithole_cli_multiplexer_board_roundtrip(self):
        board=self.root/'.codingagentlib/multiplexer/board-v1.json'
        board.parent.mkdir(parents=True)
        board.write_text(json.dumps([{'id':'task-1','title':'Local task','goal':'Keep this project task'}]))
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        member='files/repo/.codingagentlib/multiplexer/board-v1.json'
        self.assertIn(member,payloads)
        self.assertEqual(json.loads(payloads[member])[0]['title'],'Local task')

        home,root2=self.base/'board-home',self.base/'board-repo';home.mkdir();root2.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root2)
        restored=root2/'.codingagentlib/multiplexer/board-v1.json'
        self.assertEqual(json.loads(restored.read_text())[0]['goal'],'Keep this project task')
        self.assert_posix_mode(restored, 0o600)
    def test_sqlite_committed_wal_snapshot(self):
        path=self.root/'.suite-agent/skills.sqlite3';path.parent.mkdir()
        with closing(sqlite3.connect(path)) as db:
            db.execute('PRAGMA journal_mode=WAL');db.execute('CREATE TABLE settings (key TEXT,value TEXT)')
            db.execute('INSERT INTO settings VALUES (?,?)',('apiKey','test-sqlite-secret'));db.commit()
            self.assertTrue(Path(str(path)+'-wal').exists())
            self.run_cli('collect',self.archive)
        home,root=self.base/'h2',self.base/'r2';home.mkdir();root.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root)
        with closing(sqlite3.connect(root/'.suite-agent/skills.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT value FROM settings').fetchone()[0],'test-sqlite-secret')

    def test_sqlite_wal_snapshot_obeys_archive_file_size_limit(self):
        path=self.base/'wal-size-limit.sqlite'
        with closing(sqlite3.connect(path)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('CREATE TABLE payload(value BLOB)')
            db.execute('INSERT INTO payload VALUES (?)',(b'x'*65536,))
            db.commit()
            self.assertLess(path.stat().st_size,16384)
            with patch.object(cm,'LIMIT',16384):
                with self.assertRaisesRegex(ValueError,'size limit'):
                    cm.file_bytes(path)

    def test_collection_applies_remaining_budget_before_reading_next_file(self):
        first=self.base/'first.json';second=self.base/'second.json'
        first.write_bytes(b'a'*40);second.write_bytes(b'b'*30)
        scopes={'repo':self.root,'user-config':self.home/'.config','editor-user':self.editor_dir(self.home)}
        files={('repo','first.json'):first,('repo','second.json'):second}
        args=argparse.Namespace(archive=self.base/'bounded.zip',root=self.root,age_identity=None,age_recipient=None,
            home=self.home,workspace=[],include=[],env=[],vscode=False,browser_origin=[])
        inventory=cm.document(cm.INVENTORY)
        with patch.object(cm,'LIMIT',64), patch.object(cm,'discover',return_value=(scopes,files)), \
             patch.object(cm,'file_bytes',side_effect=[b'a'*40]) as read_file, \
             patch.object(cm.os,'environ',{}), patch.object(cm,'write_archive_atomic') as publish:
            with self.assertRaisesRegex(ValueError,'total size limit'):
                cm.collect(args,inventory)
        self.assertEqual(read_file.call_count,1)
        self.assertEqual(read_file.call_args.args[1],64)
        publish.assert_not_called()
    def test_unloaded_restored_environment_credentials_survive_next_backup(self):
        path=self.home/'.config/tlal-os/restored-environment.env';path.parent.mkdir(parents=True)
        path.write_text("# Restored data, not executable discovery\nCUSTOM_PREVIOUS_KEY='test-retained-key'\n")
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        self.assertEqual(json.loads(payloads['environment.json'])['CUSTOM_PREVIOUS_KEY'],'test-retained-key')
    def test_huggingface_saved_credentials_without_model_weights(self):
        cache=self.home/'.cache/huggingface';cache.mkdir(parents=True)
        (cache/'token').write_text('test-hub-login-token');(cache/'stored_tokens').write_text('[user]\ntoken=test-hub-key\n')
        (cache/'hub').mkdir();(cache/'hub/model.safetensors').write_bytes(b'not-configuration')
        self.run_cli('collect',self.archive)
        _,payloads=cm.read_archive(self.archive)
        self.assertEqual(payloads['files/huggingface/token'],b'test-hub-login-token')
        self.assertFalse(any('safetensors' in key for key in payloads))
    def test_custom_server_paths_and_libraries(self):
        config=self.base/'custom/personal.json';config.parent.mkdir();config.write_text('{"apiKey":"test-custom"}')
        settings=self.home/'.config/architex-relay/server-settings.json';settings.parent.mkdir(parents=True)
        settings.write_text(json.dumps({'config':str(config)}))
        (config.parent/'personal.images.json').write_text('{"apiKey":"test-custom-image"}')
        self.run_cli('collect',self.archive)
        manifest,payloads=cm.read_archive(self.archive)
        self.assertIn(b'{"apiKey":"test-custom"}',payloads.values())
        self.assertIn(b'{"apiKey":"test-custom-image"}',payloads.values())
    def test_symlink_and_served_output_refusal(self):
        outside=self.base/'outside';outside.write_text('private')
        link=self.root/'.env'
        try:
            link.symlink_to(outside)
        except OSError:
            if os.name != 'nt': raise
        else:
            self.run_cli('collect',self.archive,ok=False)
            self.run_cli('collect',self.archive,'--include','approved='+str(outside))
            _,payloads=cm.read_archive(self.archive)
            self.assertEqual(payloads['files/repo/.env'],b'private')
            link.unlink()
        self.run_cli('collect',self.root/'exposed.zip',ok=False)
        self.assertFalse((self.root/'exposed.zip').exists())
    def test_relative_custom_provider_path_includes_state_libraries(self):
        config=self.base/'relative/providers.json';config.parent.mkdir();config.write_text('{"apiKey":"test-relative"}')
        library=config.parent/'agent-state/workspace/skills.sqlite3';library.parent.mkdir(parents=True)
        with closing(sqlite3.connect(library)) as db:
            db.execute('CREATE TABLE preferences(value TEXT)');db.commit()
        self.run_cli('collect',self.archive,'--config',os.path.relpath(config,Path.cwd()))
        _,payloads=cm.read_archive(self.archive)
        self.assertIn('files/provider-state/workspace/skills.sqlite3',payloads)
    def test_tampered_and_traversal_archives_never_write(self):
        self.seed();self.run_cli('collect',self.archive)
        for bad in ['files/repo/../../escaped', '/absolute', 'files\\repo\\bad']:
            target=self.base/'bad.zip'
            with zipfile.ZipFile(target,'w') as archive:
                archive.writestr(bad,'secret')
                archive.writestr('manifest.json','{}')
            self.run_cli('restore',target,'--overwrite',ok=False)
        manifest,payloads=cm.read_archive(self.archive)
        with zipfile.ZipFile(self.base/'bad.zip','w') as archive:
            archive.writestr('manifest.json',json.dumps(manifest))
            for key,value in payloads.items():archive.writestr(key,b'corrupted' if key.endswith('/.env') else value)
        self.run_cli('restore',self.base/'bad.zip','--overwrite',ok=False)
        self.assertEqual((self.root/'.env').read_bytes(),b'CUSTOM_API_KEY=fixture-credential\n')
    def test_archive_manifest_shapes_fail_as_safe_errors(self):
        for entries in ([None], [{'member': 'environment.json', 'size': True, 'sha256': '0' * 64}]):
            target=self.base/'malformed-manifest.zip'
            manifest={'format':cm.FORMAT,'files':entries,'coverage':{'browserOrigins':{}}}
            with zipfile.ZipFile(target,'w') as archive:
                archive.writestr('manifest.json',json.dumps(manifest))
                archive.writestr('environment.json','{}')
            with self.assertRaisesRegex(ValueError,'Invalid archive manifest entry'):
                cm.read_archive(target)

    def test_archive_without_manifest_has_controlled_validation_error(self):
        target = self.base/'missing-manifest.zip'
        with zipfile.ZipFile(target, 'w') as archive:
            archive.writestr('environment.json', '{}')
        with self.assertRaisesRegex(ValueError, 'missing its manifest'):
            cm.read_archive(target)

    def test_zip_preflight_rejects_large_metadata_before_zipfile_parsing(self):
        import struct
        for index,(members,directory_size) in enumerate([(20001,0),(1,cm.MAX_ZIP_DIRECTORY_BYTES+1)]):
            target=self.base/f'central-directory-bomb-{index}.zip'
            target.write_bytes(struct.pack('<4s4H2LH',bytes([0x50,0x4b,5,6]),0,0,members,members,directory_size,0,0))
            with patch.object(cm.zipfile,'ZipFile',side_effect=AssertionError('zipfile parsed before preflight')):
                with self.assertRaisesRegex(ValueError,'member count|central directory'):
                    cm.read_archive(target)
        central_header=struct.pack('<4s6H3L5H2L',bytes([0x50,0x4b,1,2]),20,20,0,0,0,0,0,0,0,0,0,0,0,0,0,0)
        central=central_header*(cm.MAX_MEMBERS+1)
        eocd=struct.pack('<4s4H2LH',bytes([0x50,0x4b,5,6]),0,0,1,1,len(central),0,0)
        mismatch=self.base/'central-directory-count-mismatch.zip'
        mismatch.write_bytes(central+eocd)
        with patch.object(cm.zipfile,'ZipFile',side_effect=AssertionError('zipfile parsed before preflight')):
            with self.assertRaisesRegex(ValueError,'member count limit'):
                cm.read_archive(mismatch)
        oversized=self.base/'compressed-size-limit.zip'
        with oversized.open('wb') as output:
            output.truncate(cm.MAX_ARCHIVE_BYTES+1)
        with patch.object(cm.zipfile,'ZipFile',side_effect=AssertionError('zipfile parsed before preflight')):
            with self.assertRaisesRegex(ValueError,'compressed size limit'):
                cm.read_archive(oversized)

    def test_archive_writer_enforces_member_and_compressed_size_limits(self):
        target=self.base/'writer-size-limit.zip'
        with patch.object(cm,'MAX_MEMBERS',2):
            with self.assertRaisesRegex(ValueError,'member count limit'):
                cm.write_archive_atomic(target,{'format':cm.FORMAT},{'environment.json':b'{}','files/a':b'x'})
        self.assertFalse(target.exists())
        with patch.object(cm,'MAX_ARCHIVE_BYTES',16):
            with self.assertRaisesRegex(ValueError,'compressed size limit'):
                cm.write_archive_atomic(target,{'format':cm.FORMAT},{'environment.json':b'{}'})
        self.assertFalse(target.exists())
        with patch.object(cm,'MAX_ZIP_DIRECTORY_BYTES',1):
            with self.assertRaisesRegex(ValueError,'central directory exceeds size limit'):
                cm.write_archive_atomic(target,{'format':cm.FORMAT},{'environment.json':b'{}'})
        self.assertFalse(target.exists())
        self.assertEqual(list(self.base.glob('.configmanager-archive-*')),[])

    def test_archive_manifest_has_a_separate_bounded_size(self):
        target=self.base/'large-manifest.zip'
        with zipfile.ZipFile(target,'w') as archive:
            archive.writestr('manifest.json',json.dumps({'format':cm.FORMAT,'padding':'x'*4096}))
            archive.writestr('environment.json','{}')
        with patch.object(cm,'MAX_MANIFEST_BYTES',128):
            with self.assertRaisesRegex(ValueError,'manifest exceeds size limit'):
                cm.read_archive(target)

    def test_archive_rejects_malformed_scope_metadata(self):
        target=self.base/'malformed-scopes.zip'
        with zipfile.ZipFile(target,'w') as archive:
            archive.writestr('manifest.json',json.dumps({'format':cm.FORMAT,'scopes':['/private/home'],
                                                          'files':[{'member':'environment.json','size':2,
                                                                    'sha256':hashlib.sha256(b'{}').hexdigest()}],
                                                          'coverage':{'browserOrigins':{}}}))
            archive.writestr('environment.json','{}')
        with self.assertRaisesRegex(ValueError,'Invalid archive scopes'):
            cm.read_archive(target)
    def test_archive_publish_is_private_atomic_and_never_overwrites(self):
        target=self.base/'published.zip'
        with patch.object(zipfile.ZipFile,'writestr',side_effect=OSError('injected writer failure')):
            with self.assertRaises(OSError):cm.write_archive_atomic(target,{'format':cm.FORMAT},{})
        self.assertFalse(target.exists())
        self.assertEqual(list(self.base.glob('.configmanager-archive-*')),[])
        cm.write_archive_atomic(target,{'format':cm.FORMAT},{})
        self.assert_posix_mode(target, 0o600)
        before=target.read_bytes()
        with self.assertRaises(FileExistsError):cm.write_archive_atomic(target,{'format':'other'},{})
        self.assertEqual(target.read_bytes(),before)

    def test_archive_publish_uses_no_replace_rename_on_windows(self):
        target=self.base/'windows-published.zip'
        native_rename=os.rename
        def windows_no_replace(source,destination):
            if os.path.exists(destination):
                raise FileExistsError(destination)
            native_rename(source,destination)
        with patch.object(cm.os,'name','nt'), patch.object(cm,'secure_windows_path'), \
             patch.object(cm.os,'rename',side_effect=windows_no_replace) as rename:
            cm.write_archive_atomic(target,{'format':cm.FORMAT},{'environment.json':b'{}'})
            self.assertEqual(rename.call_count,1)
            before=target.read_bytes()
            with self.assertRaises(FileExistsError):
                cm.write_archive_atomic(target,{'format':'other'},{})
            self.assertEqual(rename.call_count,2)
        self.assertEqual(target.read_bytes(),before)
        self.assertEqual(list(self.base.glob('.configmanager-archive-*')),[])

    def test_age_archive_publish_uses_no_replace_rename_on_windows(self):
        source=self.base/'age-source.zip';source.write_bytes(b'zip fixture')
        target=self.base/'windows-encrypted.age'
        native_rename=os.rename
        def windows_no_replace(source,destination):
            if os.path.exists(destination):
                raise FileExistsError(destination)
            native_rename(source,destination)
        class FakeProcess:
            def __init__(self): self.stdout=io.BytesIO(b'encrypted fixture')
            def wait(self,timeout=None): return 0
            def poll(self): return 0
        with patch.object(cm,'age_executable',return_value='age'), \
             patch.object(cm.subprocess,'Popen',side_effect=lambda *args,**kwargs:FakeProcess()), \
             patch.object(cm,'uses_windows_no_replace_rename',return_value=True), \
             patch.object(cm.os,'rename',side_effect=windows_no_replace) as rename:
            cm.encrypt_archive_atomic(source,target,'age1fixture')
            self.assertEqual(rename.call_count,1)
            before=target.read_bytes()
            with self.assertRaises(FileExistsError):
                cm.encrypt_archive_atomic(source,target,'age1fixture')
            self.assertEqual(rename.call_count,2)
        self.assertEqual(target.read_bytes(),before)
        self.assertEqual(list(self.base.glob('.configmanager-encrypted-*')),[])

    @unittest.skipUnless(hasattr(os, 'mkfifo'), 'FIFO creation is unavailable')
    def test_bounded_read_refuses_fifo_without_blocking(self):
        fifo = self.base/'configuration-fifo'
        os.mkfifo(fifo)
        with self.assertRaisesRegex(ValueError, 'regular file'):
            cm.bounded_read(fifo)

    @unittest.skipIf(os.name == 'nt', 'symlink setup requires Windows developer mode')
    def test_bounded_read_refuses_symlink(self):
        target = self.base/'configuration-target'
        target.write_bytes(b'private')
        link = self.base/'configuration-link'
        link.symlink_to(target)
        with self.assertRaisesRegex(ValueError, 'regular file'):
            cm.bounded_read(link)

    def test_archive_writer_counts_manifest_toward_uncompressed_limit(self):
        target=self.base/'over-limit.zip'
        with patch.object(cm,'LIMIT',128):
            with self.assertRaisesRegex(ValueError,'total size limit'):
                cm.write_archive_atomic(target,{'format':cm.FORMAT},{'environment.json':b'x'*120})
        self.assertFalse(target.exists())
        self.assertEqual(list(self.base.glob('.configmanager-archive-*')),[])
    @unittest.skipIf(os.name == 'nt', 'fixture uses a POSIX executable script; native age roundtrip is tested separately')
    def test_age_encrypted_archive_roundtrips_through_private_temp_files(self):
        import hashlib
        age=self.base/'age';age.write_text(
            '#!/usr/bin/env python3\nimport pathlib,sys\na=sys.argv[1:]\n'
            'if "--encrypt" in a:\n '
            'sys.exit(3) if a.count("--recipient") != 2 else sys.stdout.buffer.write(b"TEST-AGE\\0"+sys.stdin.buffer.read())\n'
            'else:\n d=pathlib.Path(a[-1]).read_bytes()\n '
            'sys.exit(2) if not d.startswith(b"TEST-AGE\\0") else sys.stdout.buffer.write(d[9:])\n')
        age.chmod(0o700)
        identity=self.base/'identity.txt';identity.write_text('fixture identity')
        plaintext=self.base/'input.zip';target=self.base/'backup.age'
        payloads={'environment.json':b'{}'}
        manifest={'format':cm.FORMAT,'files':[{'member':'environment.json','size':2,'sha256':hashlib.sha256(b'{}').hexdigest()}],
                  'coverage':{'browserOrigins':{}}}
        cm.write_archive_atomic(plaintext,manifest,payloads)
        with patch.object(cm.shutil,'which',return_value=str(age)):
            cm.encrypt_archive_atomic(plaintext,target,['age1fixture','age1team'])
            inspected,restored=cm.read_archive(target,identity)
        self.assertEqual(inspected['format'],cm.FORMAT)
        self.assertEqual(restored['environment.json'],b'{}')
        self.assert_posix_mode(target, 0o600)
        with self.assertRaisesRegex(ValueError,'requires --age-identity'):
            cm.read_archive(target)

    @unittest.skipIf(os.name == 'nt', 'fixture uses a POSIX executable script')
    def test_age_encryption_refuses_output_larger_than_decryption_limit(self):
        age=self.base/'age-oversized-output'
        age.write_text('#!/usr/bin/env python3\nimport sys\nwhile True:\n sys.stdout.buffer.write(b"x"*65536);sys.stdout.buffer.flush()\n')
        age.chmod(0o700)
        source=self.base/'source.zip';source.write_bytes(b'zip')
        target=self.base/'too-large.age'
        with patch.object(cm.shutil,'which',return_value=str(age)), patch.object(cm,'AGE_OVERHEAD_BYTES',64):
            with self.assertRaisesRegex(ValueError,'Encrypted archive exceeds size limit'):
                cm.encrypt_archive_atomic(source,target,'age1fixture')
        self.assertFalse(target.exists())
        self.assertEqual(list(self.base.glob('.configmanager-encrypted-*')),[])

    def test_subprocess_cleanup_tolerates_process_exit_races(self):
        class ExitedProcess:
            def kill(self):raise ProcessLookupError('already exited')
        class UnavailableProcess:
            def kill(self):raise PermissionError('process handle already closed')
        cm.kill_subprocess(ExitedProcess())
        cm.kill_subprocess(UnavailableProcess())

    @unittest.skipIf(os.name == 'nt', 'fixture uses a POSIX executable script')
    def test_age_decryption_stops_at_live_output_limit(self):
        age=self.base/'age-overflow';age.write_text('#!/usr/bin/env python3\nimport sys\nsys.stdout.buffer.write(b"x"*4096)\n')
        age.chmod(0o700)
        encrypted=self.base/'oversized.age';encrypted.write_bytes(b'ciphertext')
        destination=self.base/'decrypted.zip'
        with patch.object(cm.shutil,'which',return_value=str(age)):
            with self.assertRaisesRegex(ValueError,'exceeds size limit'):
                cm.decrypt_archive_to(encrypted,self.base/'identity',destination,output_limit=64)
        self.assertFalse(destination.exists())

    @unittest.skipIf(os.name == 'nt', 'fixture uses a POSIX executable script')
    def test_age_decryption_resolves_dash_prefixed_paths_before_cli(self):
        age=self.base/'age-path-check'
        age.write_text('#!/usr/bin/env python3\nimport sys\na=sys.argv[1:]\n'
                       'sys.exit(9) if a[-1].startswith("-") or a[a.index("--identity")+1].startswith("-") else None\n'
                       'sys.stdout.buffer.write(b"ZIP")\n')
        age.chmod(0o700)
        encrypted=self.base/'-archive.age';encrypted.write_bytes(b'ciphertext')
        identity=self.base/'-identity';identity.write_text('fixture identity')
        destination=self.base/'decrypted.zip'
        previous_cwd=os.getcwd();os.chdir(self.base)
        try:
            with patch.object(cm.shutil,'which',return_value=str(age)):
                cm.decrypt_archive_to(Path('-archive.age'),Path('-identity'),Path('decrypted.zip'))
        finally:
            os.chdir(previous_cwd)
        self.assertEqual(destination.read_bytes(),b'ZIP')

    def test_age_decryption_removes_output_when_process_cannot_start(self):
        encrypted=self.base/'encrypted.age';encrypted.write_bytes(b'ciphertext')
        destination=self.base/'partial.zip'
        with patch.object(cm.shutil,'which',return_value='/missing/age'), \
             patch.object(cm.subprocess,'Popen',side_effect=FileNotFoundError('missing age')):
            with self.assertRaisesRegex(ValueError,'could not start'):
                cm.decrypt_archive_to(encrypted,self.base/'identity',destination)
        self.assertFalse(destination.exists())

    @unittest.skipUnless(cm.shutil.which('age') and cm.shutil.which('age-keygen'), 'age CLI is not installed')
    def test_real_age_archive_roundtrip_when_cli_is_available(self):
        import hashlib
        identity=self.base/'real-age-identity.txt'
        second_identity=self.base/'real-age-second-identity.txt'
        subprocess.run([cm.shutil.which('age-keygen'),'-o',str(identity)],check=True,capture_output=True)
        subprocess.run([cm.shutil.which('age-keygen'),'-o',str(second_identity)],check=True,capture_output=True)
        recipient=subprocess.run([cm.shutil.which('age-keygen'),'-y',str(identity)],check=True,capture_output=True,text=True).stdout.strip()
        second_recipient=subprocess.run([cm.shutil.which('age-keygen'),'-y',str(second_identity)],check=True,capture_output=True,text=True).stdout.strip()
        plaintext=self.base/'real-age-input.zip';target=self.base/'real-age-backup.age'
        raw=b'{}';manifest={'format':cm.FORMAT,'files':[{'member':'environment.json','size':2,'sha256':hashlib.sha256(raw).hexdigest()}],
                             'coverage':{'browserOrigins':{}}}
        cm.write_archive_atomic(plaintext,manifest,{'environment.json':raw})
        cm.encrypt_archive_atomic(plaintext,target,[recipient,second_recipient])
        for key in (identity,second_identity):
            _,payloads=cm.read_archive(target,key)
            self.assertEqual(payloads['environment.json'],raw)
    def test_restore_environment_symlink_refused(self):
        if os.name == 'nt':
            self.skipTest('symlink creation may require Windows developer mode')
        self.run_cli('collect',self.archive)
        outside=self.base/'outside';outside.write_text('original')
        destination=self.home/'.config/tlal-os';destination.mkdir(parents=True)
        (destination/'restored-environment.env').symlink_to(outside)
        self.run_cli('restore',self.archive,'--overwrite',ok=False)
        self.assertEqual(outside.read_text(),'original')

    def test_restore_rejects_parent_child_destinations_before_mutation(self):
        scope=self.base/'overlap-scope';scope.mkdir()
        root=self.home/'.config/tlal-os/configmanager/restore-transactions'
        values={'files/extra-fixture/tree':b'parent file',
                'files/extra-fixture/tree/child.json':b'child file'}
        payloads={'environment.json':b'{}',**values}
        entries=[{'member':key,'size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()}
                 for key,raw in values.items()]
        manifest={'files':entries,'coverage':{'browserOrigins':{}}}
        args=argparse.Namespace(_file_destinations={},vscode=False,browser_origin=[],
                                dry_run=False,overwrite=True)
        with self.assertRaisesRegex(ValueError,'Overlapping restore destinations'):
            cm.restore_loaded(args,{},manifest,payloads,
                              {'extra-fixture':scope,'user-config':self.home/'.config'},
                              {'extra-fixture'},root)
        self.assertFalse((scope/'tree').exists())
        self.assertFalse((self.home/'.config/tlal-os/restored-environment.env').exists())
    def test_manifest_cannot_restore_arbitrary_repository_code(self):
        self.run_cli('collect',self.archive)
        manifest,payloads=cm.read_archive(self.archive)
        import hashlib
        raw=b'untrusted code';key='files/repo/server/server.py'
        manifest['files'].append({'member':key,'size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
        payloads[key]=raw
        bad=self.base/'bad.zip'
        with zipfile.ZipFile(bad,'w') as archive:
            archive.writestr('manifest.json',json.dumps(manifest))
            for key,raw in payloads.items():archive.writestr(key,raw)
        self.run_cli('restore',bad,'--overwrite',ok=False)
        self.assertFalse((self.root/'server/server.py').exists())
    def test_source_digests_ignore_generated_rust_snapshots(self):
        package=self.root/'codingagentlib/vscode/package.json';package.parent.mkdir(parents=True);package.write_text('{}')
        wrapper=self.root/'configmanager.sh';wrapper.write_text('#!/bin/sh\nexec python3 scripts/configmanager.py "$@"\n')
        native=self.root/'rabbithole-config.sh';native.write_text('#!/bin/sh\nexport RABBITHOLE_CONFIG_ROOT="${RABBITHOLE_CONFIG_ROOT:-$root}"\n')
        active=self.root/'webapps/automatextiX/owner.js';active.parent.mkdir(parents=True);active.write_text('localStorage.setItem("flow", "{}");\n')
        session=self.root/'shared-suite/temporary-draft.js';session.parent.mkdir(parents=True);session.write_text("sessionStorage.setItem('draft', value);\n")
        snapshot=self.root/'.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js';snapshot.parent.mkdir(parents=True);snapshot.write_text('localStorage.setItem("flow", "snapshot");\n')
        fixture=self.root/'codingagentlib/vscode/test/conflict-browser.cjs';fixture.parent.mkdir(parents=True);fixture.write_text('process.env.CHROMIUM_PATH;\n')
        files=['codingagentlib/vscode/package.json','configmanager.sh','rabbithole-config.sh','webapps/automatextiX/owner.js','shared-suite/temporary-draft.js','.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js','codingagentlib/vscode/test/conflict-browser.cjs']
        with patch.object(cm,'ROOT',self.root), patch.object(cm.subprocess,'check_output',return_value=('\0'.join(files)+'\0').encode()):
            digests=cm.source_digests()
        self.assertIn('configmanager.sh',digests)
        self.assertIn('rabbithole-config.sh',digests)
        self.assertIn('webapps/automatextiX/owner.js',digests)
        self.assertIn('shared-suite/temporary-draft.js',digests)
        self.assertNotIn('.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js',digests)
        self.assertNotIn('codingagentlib/vscode/test/conflict-browser.cjs',digests)

    def test_inventory_gate_rejects_unreviewed_source(self):
        import io
        from contextlib import redirect_stderr
        inventory=cm.document(cm.INVENTORY)
        with patch.object(cm,'source_digests',return_value={**inventory['sourceDigests'],'new-config-owner.py':'changed'}), patch.object(sys,'argv',['configmanager.py','check-inventory']), redirect_stderr(io.StringIO()) as error:
            self.assertEqual(cm.main(),1)
            self.assertIn('new-config-owner.py',error.getvalue())

    def test_inventory_refresh_publication_is_atomic_and_preserves_mode(self):
        path=self.base/'configmanager-inventory.json';path.write_bytes(b'old inventory');path.chmod(0o640)
        with patch.object(cm.os,'replace',side_effect=OSError('injected replace failure')):
            with self.assertRaisesRegex(OSError,'injected replace failure'):
                cm.write_inventory_atomic(path,b'new inventory')
        self.assertEqual(path.read_bytes(),b'old inventory')
        self.assert_posix_mode(path, 0o640)
        self.assertEqual(list(self.base.glob('.configmanager-inventory-*')),[])
        cm.write_inventory_atomic(path,b'new inventory')
        self.assertEqual(path.read_bytes(),b'new inventory')
        self.assert_posix_mode(path, 0o640)

    def test_private_write_uses_private_chmod_fallback_without_fchmod(self):
        path=self.base/'private-fallback.json'
        with patch.object(cm.os,'fchmod',None,create=True):
            cm.private_write(path,b'private fixture')
        self.assertEqual(path.read_bytes(),b'private fixture')
        self.assert_posix_mode(path, 0o600)

    def test_windows_private_acl_grants_only_current_user_and_system(self):
        whoami='C:/Windows/System32/whoami.exe';icacls='C:/Windows/System32/icacls.exe'
        output=subprocess.CompletedProcess([whoami],0,b'"USER","S-1-5-21-1-2-3-1000"\r\n')
        success=subprocess.CompletedProcess([icacls],0,b'')
        with patch.object(cm.os,'name','nt'), patch.object(cm,'WINDOWS_USER_SID',None), \
             patch.object(cm.shutil,'which',side_effect=lambda name: {'whoami':whoami,'icacls':icacls}.get(name)), \
             patch.object(cm.subprocess,'run',side_effect=[output,success,success,success]) as run:
            cm.secure_windows_path(r'C:\Users\fixture\private',directory=True)
        calls=[call.args[0] for call in run.call_args_list]
        self.assertEqual(calls[0],[whoami,'/user','/fo','csv','/nh'])
        self.assertEqual(calls[1],[icacls,r'C:\Users\fixture\private','/reset','/T','/C'])
        self.assertEqual(calls[2],[icacls,r'C:\Users\fixture\private','/inheritance:r','/T','/C'])
        self.assertEqual(calls[3],[icacls,r'C:\Users\fixture\private','/grant:r',
                                   '*S-1-5-21-1-2-3-1000:(OI)(CI)F','*S-1-5-18:(OI)(CI)F','/T','/C'])

    def test_windows_private_acl_fails_closed_when_system_tool_fails(self):
        with patch.object(cm.os,'name','nt'), patch.object(cm,'WINDOWS_USER_SID','S-1-5-21-1-2-3-1000'), \
             patch.object(cm.shutil,'which',return_value='C:/Windows/System32/icacls.exe'), \
             patch.object(cm.subprocess,'run',side_effect=subprocess.CalledProcessError(1,'icacls')):
            with self.assertRaisesRegex(ValueError,'Could not secure Windows private configuration ACL'):
                cm.secure_windows_path(r'C:\Users\fixture\private',directory=True)

    def test_windows_private_file_acl_uses_native_named_security_api(self):
        sid='S-1-5-21-1-2-3-1000'
        with patch.object(cm.os,'name','nt'), patch.object(cm,'WINDOWS_USER_SID',sid), \
             patch.object(cm,'set_windows_private_file_acl') as apply_acl:
            cm.secure_windows_path(r'C:\Users\fixture\secret.tmp')
        apply_acl.assert_called_once_with(r'C:\Users\fixture\secret.tmp',sid)

    def test_windows_private_file_acl_ctypes_adapter_builds_restricted_dacl(self):
        import ctypes
        sid='S-1-5-21-1-2-3-1000'
        descriptor=ctypes.c_void_p(0x1234)
        dacl=ctypes.c_void_p(0x5678)
        def set_pointer(pointer,ctype,value):
            ctypes.cast(pointer,ctypes.POINTER(ctype))[0]=value
        def convert(sddl,revision,out_descriptor,_length):
            self.assertEqual(sddl,f'D:P(A;;FA;;;{sid})(A;;FA;;;SY)')
            self.assertEqual(revision,1)
            set_pointer(out_descriptor,ctypes.c_void_p,descriptor)
            return 1
        def get_dacl(_descriptor,present,out_dacl,defaulted):
            set_pointer(present,ctypes.c_int,1)
            set_pointer(out_dacl,ctypes.c_void_p,dacl)
            set_pointer(defaulted,ctypes.c_int,0)
            return 1
        advapi=type('Advapi',(),{})()
        advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW=Mock(side_effect=convert)
        advapi.GetSecurityDescriptorDacl=Mock(side_effect=get_dacl)
        advapi.SetNamedSecurityInfoW=Mock(return_value=0)
        kernel=type('Kernel',(),{})()
        kernel.LocalFree=Mock(return_value=None)
        with patch.object(ctypes,'WinDLL',side_effect=lambda name,**_kwargs:
                          {'advapi32':advapi,'kernel32':kernel}[name],create=True):
            cm.set_windows_private_file_acl(r'C:\Users\fixture\secret.tmp',sid)
        call=advapi.SetNamedSecurityInfoW.call_args.args
        self.assertEqual(call[:3],(r'C:\Users\fixture\secret.tmp',1,0x00000004|0x80000000))
        self.assertIsNone(call[3]);self.assertIsNone(call[4])
        self.assertEqual(call[5].value,dacl.value);self.assertIsNone(call[6])
        self.assertEqual(kernel.LocalFree.call_count,1)
        self.assertEqual(kernel.LocalFree.call_args.args[0].value,descriptor.value)

    def test_windows_private_file_acl_binding_errors_fail_closed(self):
        import ctypes
        with patch.object(cm.os,'name','nt'), patch.object(cm,'WINDOWS_USER_SID','S-1-5-21-1-2-3-1000'), \
             patch.object(cm,'set_windows_private_file_acl',side_effect=ctypes.ArgumentError('invalid binding')):
            with self.assertRaisesRegex(ValueError,'Could not secure Windows private configuration ACL'):
                cm.secure_windows_path(r'C:\Users\fixture\secret.tmp')

    @unittest.skipUnless(os.name == 'nt', 'requires native Windows DACL APIs and icacls')
    def test_windows_private_file_and_directory_dacls_are_restricted(self):
        import ctypes
        def sddl(path):
            advapi=ctypes.WinDLL('advapi32',use_last_error=True)
            kernel32=ctypes.WinDLL('kernel32',use_last_error=True)
            descriptor, rendered=ctypes.c_void_p(),ctypes.c_wchar_p()
            get=advapi.GetNamedSecurityInfoW
            get.argtypes=[ctypes.c_wchar_p,ctypes.c_int,ctypes.c_uint32,ctypes.c_void_p,
                          ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.POINTER(ctypes.c_void_p)]
            get.restype=ctypes.c_uint32
            convert=advapi.ConvertSecurityDescriptorToStringSecurityDescriptorW
            convert.argtypes=[ctypes.c_void_p,ctypes.c_uint32,ctypes.c_uint32,
                              ctypes.POINTER(ctypes.c_wchar_p),ctypes.POINTER(ctypes.c_uint32)]
            convert.restype=ctypes.c_int
            free=kernel32.LocalFree
            free.argtypes=[ctypes.c_void_p]
            free.restype=ctypes.c_void_p
            try:
                result=get(str(path),1,0x00000004,None,None,None,None,ctypes.byref(descriptor))
                if result: raise OSError(result,'GetNamedSecurityInfoW failed')
                length=ctypes.c_uint32()
                if not convert(descriptor,1,0x00000004,ctypes.byref(rendered),ctypes.byref(length)):
                    raise ctypes.WinError(ctypes.get_last_error())
                return rendered.value
            finally:
                if rendered: free(ctypes.cast(rendered,ctypes.c_void_p))
                if descriptor: free(descriptor)
        sid=cm.windows_user_sid()
        private_file=self.base/'private-acl-file';private_file.write_bytes(b'fixture')
        cm.secure_windows_path(private_file)
        private_dir=self.base/'private-acl-dir';private_dir.mkdir()
        nested_file=private_dir/'nested-secret.bin';nested_file.write_bytes(b'nested fixture')
        nested_dir=private_dir/'nested';nested_dir.mkdir()
        (nested_dir/'journal.bin').write_bytes(b'journal fixture')
        cm.secure_windows_path(private_dir,directory=True)
        for path in (private_file,private_dir,nested_file,nested_dir,nested_dir/'journal.bin'):
            descriptor=sddl(path)
            self.assertTrue(descriptor.startswith('D:P'),descriptor)
            aces=cm.re.findall(r'\(A;([^;]*);([^;]*);;;([^)]+)\)',descriptor)
            self.assertEqual(len(aces),2,descriptor)
            self.assertEqual({ace[2] for ace in aces},{sid,'SY'},descriptor)
            self.assertEqual({ace[1] for ace in aces},{'FA'},descriptor)

    def test_durable_restore_metadata_flushes_modes_and_deletions(self):
        path=self.base/'durable-restore.json';path.write_bytes(b'fixture')
        with patch.object(cm.os,'fsync',wraps=cm.os.fsync) as flush:
            cm.set_file_mode_durable(path,0o640)
        self.assert_posix_mode(path, 0o640)
        flush.assert_called_once()
        with patch.object(cm,'fsync_directory',wraps=cm.fsync_directory) as flush_parent:
            cm.unlink_durable(path)
        self.assertFalse(path.exists())
        flush_parent.assert_called_once_with(path.parent)

    def test_desktop_storage_skips_sqlite_sidecars_and_keeps_executable_rules(self):
        path=self.local_data_dir(self.home)/'com.bdug.tlalos/storage/test.localstorage';path.parent.mkdir(parents=True)
        script=self.root/'.agents/skills/test/run.sh';script.parent.mkdir(parents=True);script.write_text('#!/bin/sh\n');script.chmod(0o700)
        with closing(sqlite3.connect(path)) as db:
            db.execute('PRAGMA journal_mode=WAL');db.execute('CREATE TABLE preferences(value TEXT)');db.execute("INSERT INTO preferences VALUES ('test-key')");db.commit()
            self.run_cli('collect',self.archive)
        manifest,payloads=cm.read_archive(self.archive)
        self.assertFalse(any(key.endswith(('-wal','-shm')) for key in payloads))
        home,root=self.base/'h3',self.base/'r3';home.mkdir();root.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root)
        self.assert_posix_mode((root/'.agents/skills/test/run.sh'), 0o700)
    def test_exception_rollback_preserves_previous_bytes_and_modes(self):
        self.seed();self.run_cli('collect',self.archive)
        (self.root/'.env').write_text('new-value');(self.root/'.env').chmod(0o640)
        parser_args=argparse.Namespace(action='restore',archive=self.archive,home=self.home,root=self.root,workspace=[],include=[],map=[],env=[],
            config=None,search_config=None,server_config=None,model_hosting_config=None,desktop_dir=None,vscode_user_dir=None,skills_db=None,hf_home=None,vscode=False,
            browser_origin=[],overwrite=True,dry_run=False,age_identity=None)
        original=cm.private_write;count=0
        def fail_once(path,raw):
            nonlocal count
            count+=1
            if count==3:raise OSError('injected failure')
            return original(path,raw)
        with patch.object(cm,'private_write',side_effect=fail_once):
            with self.assertRaises(OSError):cm.restore(parser_args,cm.document(cm.INVENTORY))
        self.assertEqual((self.root/'.env').read_text(),'new-value')
        self.assert_posix_mode((self.root/'.env'), 0o640)

    def test_chmod_failure_after_replace_rolls_back_destination(self):
        self.seed();self.run_cli('collect',self.archive)
        target=self.root/'.env';target.write_text('pre-restore');target.chmod(0o640)
        args=argparse.Namespace(action='restore',archive=self.archive,home=self.home,root=self.root,workspace=[],include=[],map=[],env=[],
            config=None,search_config=None,server_config=None,model_hosting_config=None,desktop_dir=None,vscode_user_dir=None,skills_db=None,hf_home=None,vscode=False,
            browser_origin=[],overwrite=True,dry_run=False,age_identity=None)
        original=Path.chmod;failed=False
        def fail_once(path,mode,*positional,**keywords):
            nonlocal failed
            if path==target and not failed:
                failed=True
                raise OSError('injected chmod failure')
            return original(path,mode,*positional,**keywords)
        with patch.object(Path,'chmod',fail_once):
            with self.assertRaises(OSError):cm.restore(args,cm.document(cm.INVENTORY))
        self.assertTrue(failed)
        self.assertEqual(target.read_text(),'pre-restore')
        self.assert_posix_mode(target, 0o640)

    def test_multi_origin_bridge_failure_rolls_back_prior_origin_and_files(self):
        import hashlib
        self.seed();self.run_cli('collect',self.archive)
        manifest,payloads=cm.read_archive(self.archive)
        editor_raw=json.dumps({'state':'new-editor'}).encode();payloads['editor.json']=editor_raw
        manifest['files'].append({'member':'editor.json','size':len(editor_raw),'sha256':hashlib.sha256(editor_raw).hexdigest()})
        manifest['coverage']['editorSecretStorage']=True
        for index in range(2):
            key=f'browser/{index}.json';raw=json.dumps({'state':f'new-{index}'}).encode();payloads[key]=raw
            manifest['files'].append({'member':key,'size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
        origins=['http://127.0.0.1:8000','http://127.0.0.1:8001']
        manifest['coverage']['browserOrigins']={f'browser/{i}.json':origin for i,origin in enumerate(origins)}
        with zipfile.ZipFile(self.archive,'w',zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json',json.dumps(manifest))
            for key,raw in payloads.items():archive.writestr(key,raw)
        target=self.root/'.env';target.write_text('pre-restore');target.chmod(0o640)
        args=argparse.Namespace(action='restore',archive=self.archive,home=self.home,root=self.root,workspace=[],include=[],map=[],env=[],
            config=None,search_config=None,server_config=None,model_hosting_config=None,desktop_dir=None,vscode_user_dir=None,skills_db=None,hf_home=None,vscode=True,
            browser_origin=origins,overwrite=True,dry_run=False,age_identity=None)
        states={origin:{'state':f'old-{i}'} for i,origin in enumerate(origins)}
        editor_state={'state':'old-editor'}
        def exchange(_args,origin,payload=None,*,return_before=False):
            if payload is None:return states[origin].copy()
            if origin==origins[1]:raise ValueError('injected later-origin failure')
            before=states[origin].copy()
            states[origin]=payload
            return before if return_before else {'ok':True}
        def editor_exchange_mock(_args,_user,payload=None,*,action=None):
            nonlocal editor_state
            if action=='export':return editor_state.copy()
            editor_state=payload
            return {'ok':True}
        with patch.object(cm,'browser_exchange',side_effect=exchange), patch.object(cm,'editor_exchange',side_effect=editor_exchange_mock):
            with self.assertRaisesRegex(ValueError,'injected later-origin failure'):
                cm.restore(args,cm.document(cm.INVENTORY))
        self.assertEqual(states[origins[0]],{'state':'old-0'})
        self.assertEqual(editor_state,{'state':'old-editor'})
        self.assertEqual(target.read_text(),'pre-restore')
        self.assert_posix_mode(target, 0o640)


if __name__=='__main__':unittest.main()
