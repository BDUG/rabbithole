import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from .python.core import create_agent
from .python.sqlite_store import SQLiteSessionStore
from .python.coding import Runtime as CodingRuntime
from codingagentlib import agent_card_v1

ROOT=Path(__file__).parent


class PackageTests(unittest.TestCase):
    def test_root_exports_a2a_v1_agent_card(self):
        card = agent_card_v1(name='TestA2A')
        self.assertEqual(card['name'], 'TestA2A')
        self.assertEqual(card['supportedInterfaces'][0]['protocolVersion'], '1.0')

    def test_coding_adapter_locks_workspace_until_close(self):
        with tempfile.TemporaryDirectory() as temporary:
            first=CodingRuntime(temporary)
            try:
                with self.assertRaises(OSError):
                    CodingRuntime(temporary)
            finally:
                first.close()
            with CodingRuntime(temporary) as restored:
                self.assertTrue(restored.health()['enabled'])

    def test_generated_contracts_are_current(self):
        subprocess.run([sys.executable,str(ROOT/'scripts/generate_contracts.py'),'--check'],check=True)

    def test_optional_packages_work_without_coding_runtime(self):
        with tempfile.TemporaryDirectory() as temporary:
            destination=Path(temporary)
            subprocess.run([sys.executable,str(ROOT/'scripts/package_sdk.py'),'--out',temporary],check=True)
            environment={**os.environ,'PYTHONPATH':os.pathsep.join(str(destination/name) for name in ('codingagentcore','codingagentextensions','codingagentprotocols','codingagentstore','codingagentproviders','codingagentmemory','codingagenttools'))}
            code="""
import sys
from codingagentcore import create_agent, MemorySessionStore, AGENT_PROFILE_FORMAT, profile_worktree_backend, select_profile_session_store, WISPER_FORMAT, validate_wisper_conversation, export_wisper_session, search_conversation, search_tools, StreamLoopGuard
import codingagentcore
import json, pathlib
assert AGENT_PROFILE_FORMAT == 'rabbithole-agent-profile/v1'
profile = {'format': AGENT_PROFILE_FORMAT, 'worktreeManagement': {'backend': 'local'}}
assert profile_worktree_backend(profile) == 'local'
assert select_profile_session_store(profile, stores={'local': MemorySessionStore()})[0] == 'local'
assert WISPER_FORMAT == 'wisper-conversation/v1'
document = json.loads(pathlib.Path(codingagentcore.__file__).with_name('wisper.schema.json').read_text())
assert document['properties']['format']['const'] == WISPER_FORMAT
archive = export_wisper_session({'id':'session','goal':'Inspect','events':[]})
assert validate_wisper_conversation(archive)['messages'][0]['content'][0]['text'] == 'Inspect'
assert search_conversation({'events':[{'kind':'tool_result','value':{'result':'rare otter finding'}}]},'otter')[0]['kind'] == 'tool_result'
assert search_tools([{'name':'read_file','description':'Read workspace files'}],{'query':'workspace files'})['format']=='codingagentlib/tool-discovery-v1'
guard=StreamLoopGuard();guard.push('we must inspect files we must inspect files we must inspect files');assert guard.finish()['format']=='codingagentlib/stream-loop-guard/v1'
from codingagentextensions import delegation_tool, ShellMCP, RPCTransport, HttpMCPTransport, create_model_mosaic
from codingagentprotocols import A2AServer, A2AClient, agent_card, agent_card_v1, SSEStreamBridge, GenAITracer
from codingagentstore import SQLiteSessionStore
from codingagentproviders import openai_model, tool_schemas
from codingagentmemory import ProjectKnowledge, Memory, query_graph
from codingagenttools import ToolLibrary
assert agent_card(name='Isolated')['name']=='Isolated'
assert agent_card_v1(name='Isolated')['supportedInterfaces'][0]['protocolVersion']=='1.0'
assert len(GenAITracer().export_otlp_json()['resourceSpans'])==1
selected = MemorySessionStore()
a=create_agent(model=lambda r:dict(sessionId=r['sessionId'],step=r['step'],status='done',plan='Complete',action=None,summary='Isolated package'), profile=profile, session_stores={'local': selected})
result = a.run('No workspace required')
assert result['status']=='complete'
assert selected.load('default', result['sessionId']) is not None
assert 'codingagentlib' not in sys.modules
"""
            subprocess.run([sys.executable,'-S','-c',code],cwd=temporary,env=environment,check=True)
            javascript="""
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');const core=require('./agent-core'),w=core.wisper;
assert.equal(core.profileWorktreeBackend({format:'rabbithole-agent-profile/v1',worktreeManagement:{backend:'database'}}),'database');
assert.ok(fs.existsSync('agent-core/profile-storage.js'));
assert.ok(fs.readFileSync('agent-core/index.d.ts','utf8').includes("export * from './profile-storage'"));
assert.equal(w.format,'wisper-conversation/v1');assert.equal(JSON.parse(fs.readFileSync('agent-core/wisper.schema.json','utf8')).properties.format.const,w.format);assert.equal(w.validate(w.fromSession({id:'session',goal:'Inspect',events:[]})).messages[0].content[0].text,'Inspect');
assert.ok(core.conversationSearch.searchConversation([{kind:'tool_result',value:{result:'rare otter finding'}}],'otter')[0].score>0);
assert.ok(fs.existsSync('agent-core/conversation-search.d.ts'));assert.ok(fs.readFileSync('agent-core/index.d.ts','utf8').includes("export * as conversationSearch from './conversation-search'"));
fs.mkdirSync('node_modules/@tlal',{recursive:true});for(const name of ['agent-core','agent-extensions','agent-memory','agent-protocols'])fs.symlinkSync(path.resolve(name),'node_modules/@tlal/'+name,'dir');
const {createModelMosaic,toolDiscovery}=require('@tlal/agent-extensions'),{ProjectGraphMemory}=require('@tlal/agent-memory'),{a2a,streaming,otelGenai}=require('@tlal/agent-protocols');
assert.equal(toolDiscovery.search([{name:'read_file',description:'Read workspace files'}],{query:'workspace files'}).format,'codingagentlib/tool-discovery-v1');
assert.ok(fs.existsSync('agent-extensions/tool-discovery.d.ts'));assert.ok(fs.readFileSync('agent-extensions/index.d.ts','utf8').includes("export * as toolDiscovery from './tool-discovery'"));
const {streamLoopGuard}=require('./agent-core');const streamGuard=new streamLoopGuard.StreamLoopGuard();streamGuard.push('we must inspect files we must inspect files we must inspect files');assert.equal(streamGuard.finish().format,'codingagentlib/stream-loop-guard/v1');assert.ok(fs.existsSync('agent-core/stream-loop-guard.d.ts'));
assert.equal(a2a.agentCard({name:'Isolated'}).name,'Isolated');
assert.equal(new streaming.SSEStreamBridge().fmt,'ag-ui');
assert.equal(new otelGenai.GenAITracer().exportOtlpJson().resourceSpans.length,1);
assert.equal(typeof require('./agent-ui-bindings').Controller,'function');
assert.equal(typeof require('./agent-ui-bindings').Worker,'function');
(async()=>{const profile={format:'rabbithole-agent-profile/v1',worktreeManagement:{backend:'local'}},selected=new core.MemorySessionStore();const agent=core.createAgent({model:r=>({sessionId:r.sessionId,step:r.step,status:'done',plan:'Complete',action:null,summary:'Isolated package'}),profile,sessionStores:{local:selected}});const result=await agent.run('No workspace');assert.equal(result.status,'complete');assert.ok(await selected.load('default',result.sessionId));})().catch(e=>{console.error(e);process.exitCode=1;});
(async()=>{const memory=new ProjectGraphMemory();const graph=await memory.refresh('isolated',[{path:'needs.rst',content:'.. req:: Source\\n   :id: REQ_ONE\\n'}]);assert.ok(graph.nodes.some(n=>n.properties.needId==='REQ_ONE'));const model=createModelMosaic({models:{fixed:()=>({})},routes:{default:'fixed'}});assert.equal(model.inspect().calls,0);})().catch(e=>{console.error(e);process.exitCode=1;});
"""
            subprocess.run(['node','-e',javascript],cwd=temporary,check=True)
            # npm tarballs are built locally, without contacting a registry.
            packed=subprocess.run(['npm','pack','--ignore-scripts','--json','--cache',str(destination/'npm-cache')],cwd=destination/'agent-core',stdout=subprocess.PIPE,text=True,check=True)
            files={item['path'] for item in json.loads(packed.stdout)[0]['files']}
            self.assertTrue({'profile-storage.js','profile-storage.d.ts','index.d.ts'} <= files)

    def test_sqlite_store_durable_resume_isolation_and_leases(self):
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'sessions.sqlite3'
            first,second=SQLiteSessionStore(path),SQLiteSessionStore(path)
            self.addCleanup(first.close)
            self.addCleanup(second.close)
            self.assertTrue(first.acquire('tenant','id','owner'))
            self.assertFalse(second.acquire('tenant','id','other'))
            first.save('tenant','id',dict(private=True),0)
            self.assertIsNone(second.load('foreign','id'))
            with self.assertRaisesRegex(ValueError,'revision'):
                first.save('tenant','id',{},0)
            second.release('tenant','id','other')
            self.assertFalse(second.acquire('tenant','id','other'))
            first.release('tenant','id','owner')
            agent=create_agent(model=lambda r:dict(sessionId=r['sessionId'],step=r['step'],status='ask',plan='Ask',action=None,question='Continue?'),session_store=first)
            result=agent.run('Persist')
            resumed=create_agent(model=lambda r:dict(sessionId=r['sessionId'],step=r['step'],status='done',plan='Complete',action=None,summary='Resumed'),session_store=second)
            self.assertEqual(resumed.resume(result['sessionId'])['status'],'complete')
