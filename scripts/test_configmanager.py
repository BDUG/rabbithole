"""Isolated configuration/key roundtrips; never reads the real user's settings."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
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
        self.env['RABBITHOLE_SHARED_STORAGE'] = str(self.home/'.config/rabbithole-cli/shared')
        self.env['RABBITHOLE_SHARED_API_KEY'] = 'fixture-shared-secret'
    def run_cli(self, *args, home=None, root=None, ok=True):
        result = subprocess.run([str(cm.ROOT/'configmanager.sh'), *map(str,args), '--root',str(root or self.root), '--home',str(home or self.home)],
                                env=self.env, text=True, capture_output=True)
        if ok:self.assertEqual(result.returncode,0,result.stderr)
        else:self.assertNotEqual(result.returncode,0)
        self.assertNotIn(self.env['HF_TOKEN'],result.stdout+result.stderr)
        return result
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
                 self.home/'.config/Code/User/settings.json': b'{"codingagent.temperature":0.1}',
                 self.home/'.local/share/com.bdug.tlalos/config/providers.json': b'{"apiKey":"test-desktop-secret"}'}
        for path, value in paths.items():path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(value)
        return paths
    def test_relocated_files_keys_environment_and_conflicts(self):
        originals=self.seed()
        self.run_cli('collect',self.archive)
        self.assertEqual(self.archive.stat().st_mode&0o777,0o600)
        info=json.loads(self.run_cli('inspect',self.archive).stdout)
        self.assertFalse(info['coverage']['editorSecretStorage'])
        self.assertEqual(info['coverage']['browserOrigins'],{})
        home,root=self.base/'other-home',self.base/'other-repo';home.mkdir();root.mkdir()
        self.run_cli('restore',self.archive,'--dry-run',home=home,root=root)
        self.assertFalse((root/'.env').exists())
        self.run_cli('restore',self.archive,home=home,root=root)
        for path,value in originals.items():
            target=(root/path.relative_to(self.root)) if path.is_relative_to(self.root) else (home/path.relative_to(self.home))
            self.assertEqual(target.read_bytes(),value)
            self.assertEqual(target.stat().st_mode&0o777,0o600)
        restored=home/'.config/tlal-os/restored-environment.env'
        result=subprocess.run(['sh','-c','. "$1"; printf "%s" "$OPENAI_API_KEY"','sh',str(restored)],cwd=self.base,env={'PATH':os.environ['PATH']},capture_output=True,text=True,check=True)
        self.assertEqual(result.stdout,self.env['OPENAI_API_KEY'])
        self.assertFalse((self.base/'DO_NOT_RUN').exists())
        self.run_cli('restore',self.archive,home=home,root=root,ok=False)
        self.run_cli('restore',self.archive,'--overwrite',home=home,root=root)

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
        self.assertEqual(restored_connection.stat().st_mode&0o777,0o600)
        self.assertEqual(restored_secret.stat().st_mode&0o777,0o600)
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
        self.assertTrue(all(path.stat().st_mode&0o777==0o600 for path in restored))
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
        self.assertEqual(restored_config.stat().st_mode&0o777,0o600)
        self.assertEqual(restored_state.stat().st_mode&0o777,0o600)
    def test_windows_shared_cli_local_appdata_storage_roundtrip(self):
        root=self.home/'.local/share/RabbitHole/shared'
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
        self.assertEqual((home/'.local/share/RabbitHole/shared/config.json').read_bytes(),config.read_bytes())
        self.assertEqual((home/'.local/share/RabbitHole/shared/state'/(64*'d'+'.json')).read_bytes(),state.read_bytes())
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
        self.assertEqual(restored.stat().st_mode&0o777,0o600)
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
        (self.root/'.env').symlink_to(outside)
        self.run_cli('collect',self.archive,ok=False)
        self.run_cli('collect',self.archive,'--include','approved='+str(outside))
        _,payloads=cm.read_archive(self.archive)
        self.assertEqual(payloads['files/repo/.env'],b'private')
        (self.root/'.env').unlink()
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
    def test_restore_environment_symlink_refused(self):
        self.run_cli('collect',self.archive)
        outside=self.base/'outside';outside.write_text('original')
        destination=self.home/'.config/tlal-os';destination.mkdir(parents=True)
        (destination/'restored-environment.env').symlink_to(outside)
        self.run_cli('restore',self.archive,'--overwrite',ok=False)
        self.assertEqual(outside.read_text(),'original')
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
        active=self.root/'webapps/automatextiX/owner.js';active.parent.mkdir(parents=True);active.write_text('localStorage.setItem("flow", "{}");\n')
        snapshot=self.root/'.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js';snapshot.parent.mkdir(parents=True);snapshot.write_text('localStorage.setItem("flow", "snapshot");\n')
        fixture=self.root/'codingagentlib/vscode/test/conflict-browser.cjs';fixture.parent.mkdir(parents=True);fixture.write_text('process.env.CHROMIUM_PATH;\n')
        files=['codingagentlib/vscode/package.json','webapps/automatextiX/owner.js','.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js','codingagentlib/vscode/test/conflict-browser.cjs']
        with patch.object(cm,'ROOT',self.root), patch.object(cm.subprocess,'check_output',return_value=('\0'.join(files)+'\0').encode()):
            digests=cm.source_digests()
        self.assertIn('webapps/automatextiX/owner.js',digests)
        self.assertNotIn('.codingagentlib-rust/snapshots/job/files/webapps/automatextiX/owner.js',digests)
        self.assertNotIn('codingagentlib/vscode/test/conflict-browser.cjs',digests)

    def test_inventory_gate_rejects_unreviewed_source(self):
        import io
        from contextlib import redirect_stderr
        inventory=cm.document(cm.INVENTORY)
        with patch.object(cm,'source_digests',return_value={**inventory['sourceDigests'],'new-config-owner.py':'changed'}), patch.object(sys,'argv',['configmanager.py','check-inventory']), redirect_stderr(io.StringIO()) as error:
            self.assertEqual(cm.main(),1)
            self.assertIn('new-config-owner.py',error.getvalue())
    def test_desktop_storage_skips_sqlite_sidecars_and_keeps_executable_rules(self):
        path=self.home/'.local/share/com.bdug.tlalos/storage/test.localstorage';path.parent.mkdir(parents=True)
        script=self.root/'.agents/skills/test/run.sh';script.parent.mkdir(parents=True);script.write_text('#!/bin/sh\n');script.chmod(0o700)
        with closing(sqlite3.connect(path)) as db:
            db.execute('PRAGMA journal_mode=WAL');db.execute('CREATE TABLE preferences(value TEXT)');db.execute("INSERT INTO preferences VALUES ('test-key')");db.commit()
            self.run_cli('collect',self.archive)
        manifest,payloads=cm.read_archive(self.archive)
        self.assertFalse(any(key.endswith(('-wal','-shm')) for key in payloads))
        home,root=self.base/'h3',self.base/'r3';home.mkdir();root.mkdir()
        self.run_cli('restore',self.archive,home=home,root=root)
        self.assertEqual((root/'.agents/skills/test/run.sh').stat().st_mode&0o777,0o700)
    def test_exception_rollback_preserves_previous_bytes_and_modes(self):
        self.seed();self.run_cli('collect',self.archive)
        (self.root/'.env').write_text('new-value');(self.root/'.env').chmod(0o640)
        parser_args=argparse.Namespace(action='restore',archive=self.archive,home=self.home,root=self.root,workspace=[],include=[],map=[],env=[],
            config=None,search_config=None,server_config=None,model_hosting_config=None,desktop_dir=None,vscode_user_dir=None,skills_db=None,hf_home=None,vscode=False,
            browser_origin=[],overwrite=True,dry_run=False)
        original=cm.private_write;count=0
        def fail_once(path,raw):
            nonlocal count
            count+=1
            if count==3:raise OSError('injected failure')
            return original(path,raw)
        with patch.object(cm,'private_write',side_effect=fail_once):
            with self.assertRaises(OSError):cm.restore(parser_args,cm.document(cm.INVENTORY))
        self.assertEqual((self.root/'.env').read_text(),'new-value')
        self.assertEqual((self.root/'.env').stat().st_mode&0o777,0o640)


if __name__=='__main__':unittest.main()
