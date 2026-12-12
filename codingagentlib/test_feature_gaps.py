"""Execution-boundary regressions for the coding-agent feature assessment."""
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from codingagentlib import Runtime
from codingagentlib.python.config_toml import review_tool_call
from codingagentlib.python.docker_sandbox import DockerSandbox, _run_bounded
from codingagentlib.python.runtime_tools import tool_definition
from codingagentlib.rpc import MCPService


class FeatureGapTests(unittest.TestCase):
    def test_tool_review_fail_closed_and_cannot_mutate_args(self):
        config = {'tools':{'write_file':{'approval_reviewer':'review'}}}
        for raw in ({}, {'approved':'true'}, None, 'yes', 1):
            self.assertFalse(review_tool_call(config,'write_file',{}, {'review':lambda _,raw=raw:raw})['approved'])
        def failing(_):raise RuntimeError('credential secret')
        result = review_tool_call(config,'write_file',{}, {'review':failing})
        self.assertFalse(result['approved'])
        self.assertNotIn('credential',str(result))
        args = {'path':'safe'}
        def mutate(request):request['args']['path']='unsafe';return True
        self.assertTrue(review_tool_call(config,'write_file',args,{'review':mutate})['approved'])
        self.assertEqual(args['path'],'safe')

    def test_runtime_tool_review_blocks_actual_write_and_never_grants_edits(self):
        with tempfile.TemporaryDirectory() as root:
            config = {'tools':{'write_file':{'approval_reviewer':'review'}}}
            decision = [False]
            runtime = Runtime(root,tool_approval_config=config,tool_reviewers={'review':lambda _:decision[0]},remember_sessions=False)
            self.addCleanup(runtime.close)
            session=runtime.sessions[runtime.start({'goal':'Review edits','allowEdits':True})['id']]
            args={'path':'result.txt','content':'safe','expectedHash':'missing'}
            with self.assertRaises(PermissionError):runtime.execute(session,'write_file',args)
            self.assertFalse((Path(root)/'result.txt').exists())
            decision[0]=True
            denied=runtime.sessions[runtime.start({'goal':'Read only','allowEdits':False})['id']]
            with self.assertRaises(PermissionError):runtime.execute(denied,'write_file',args)
            runtime.execute(session,'write_file',args)
            self.assertEqual((Path(root)/'result.txt').read_text(),'safe')
            self.assertTrue(any(e['kind']=='tool_approval' for e in session['events']))

    def test_sandbox_runtime_and_host_image_network_policy(self):
        with tempfile.TemporaryDirectory() as root:
            calls=[]
            sandbox= DockerSandbox(root,runner=lambda argv,**kw:calls.append(argv) or {'exitCode':0,'stdout':'ok'})
            runtime=Runtime(root,docker_sandbox=sandbox,remember_sessions=False)
            self.addCleanup(runtime.close)
            session=runtime.sessions[runtime.start({'goal':'Sandbox','allowCommands':True})['id']]
            with self.assertRaises(PermissionError):runtime.execute(session,'docker_run_task',{'command':'echo ok'})
            result=runtime.execute(session,'docker_run_task',{'command':'echo ok','readOnly':True})
            self.assertTrue(result['ok'])
            self.assertEqual(len(calls),1)
            self.assertTrue(any(x.startswith('--user=') and x!='--user=0:0' for x in calls[0]))
            for kwargs in ({'allow_network':True},{'image':'unapproved:latest'}):
                with self.assertRaises(PermissionError):sandbox.run_task('echo',**kwargs)
            spec=next(t for t in runtime.health()['tools'] if t['name']=='docker_run_task')
            self.assertEqual(tool_definition(spec)['permission'],'commands')

    def test_bounded_process_output_timeout_and_cancellation(self):
        result=_run_bounded([sys.executable,'-c',"import sys;sys.stdout.write('x'*1000000)"],timeout=5,output_limit=4096)
        self.assertFalse(result['ok']);self.assertTrue(result['outputLimited'])
        self.assertLessEqual(len(result['stdout'].encode())+len(result['stderr'].encode()),4096)
        result=_run_bounded([sys.executable,'-c','import time;time.sleep(30)'],timeout=0.1,output_limit=4096)
        self.assertTrue(result['timedOut'])
        cancel=threading.Event();timer=threading.Timer(0.1,cancel.set);timer.start()
        try:result=_run_bounded([sys.executable,'-c','import time;time.sleep(30)'],timeout=5,output_limit=4096,cancel_event=cancel)
        finally:timer.cancel()
        self.assertTrue(result['cancelled'])

    def test_container_cleanup_after_output_limit(self):
        with tempfile.TemporaryDirectory() as root, patch('shutil.which',return_value='/docker'), patch('codingagentlib.python.docker_sandbox._run_bounded',return_value={'ok':False,'outputLimited':True}), patch('codingagentlib.python.docker_sandbox.subprocess.run') as cleanup:
            result=DockerSandbox(root).run_task('echo ok')
            self.assertTrue(result['outputLimited'])
            args=cleanup.call_args.args[0]
            self.assertEqual(args[:3],['docker','rm','--force'])
            self.assertTrue(args[3].startswith('suite-agent-'))

    def test_watchdog_wraps_task_with_a_bounded_in_container_deadline(self):
        with tempfile.TemporaryDirectory() as root:
            calls=[]
            sandbox=DockerSandbox(root,runner=lambda argv,**kw:calls.append((argv,kw)) or {'exitCode':0,'stdout':'ok'})
            result=sandbox.run_task(['-c','print(1)'],entrypoint='python3',watchdog_seconds=12)
            argv,options=calls[0]
            self.assertTrue(result['ok'])
            self.assertEqual(options['timeout'],60)
            self.assertEqual(argv[argv.index('--entrypoint')+1],'python3')
            self.assertTrue(any('deadline=time.monotonic()+limit' in arg for arg in argv))
            self.assertEqual(argv[-4:],['12','python3','-c','print(1)'])
            with self.assertRaises(ValueError):
                sandbox.run_task(['-c','print(1)'],watchdog_seconds=12)
            unsupported=DockerSandbox(root,runner=lambda *_a,**_kw:{'exitCode':127,'stdout':'','stderr':'python3 missing'})
            self.assertFalse(unsupported.watchdog_available())

    def test_mcp_retains_native_tool_parameters(self):
        with tempfile.TemporaryDirectory() as root:
            runtime=Runtime(root,remember_sessions=False);self.addCleanup(runtime.close)
            mcp=MCPService(runtime);mcp.request('initialize',{})
            tools={t['name']:t for t in mcp.request('tools/list',{})['tools']}
            props=tools['database_write']['inputSchema']['properties']
            self.assertEqual(props['vector']['type'],'array')
            self.assertEqual(props['expectedRevision']['type'],'integer')

    def test_react_decision_gate_never_skips_repeated_veto(self):
        from codingagentlib import ReactAgent
        for verdict in ({'approve':False},{'approve':'true'},{}):
            with tempfile.TemporaryDirectory() as root, ReactAgent(root,decision_model=lambda _:verdict,decision_mode='gate',remember_sessions=False) as agent:
                def model(request):
                    return {'sessionId':request['sessionId'],'step':request['step'],'status':'act','plan':'Propose edit',
                            'action':{'tool':'write_file','args':{'path':'denied.txt','content':'unsafe','expectedHash':'missing'}}}
                result=agent.run('Do not bypass a decision gate',model,allow_edits=True)
                self.assertEqual(result['reason'],'decision_gate_rejected')
                self.assertFalse((Path(root)/'denied.txt').exists())

    def test_policy_parser_preserves_hashes_and_rejects_malformed_fallback(self):
        from codingagentlib.python.config_toml import load_config_toml
        with patch('codingagentlib.python.config_toml.tomllib',None):
            config=load_config_toml('[tools.write_file]\napproval_reviewer = "security#lead" # comment\n')
            self.assertEqual(config['tools']['write_file']['approval_reviewer'],'security#lead')
            for text in ('[tools.write_file] broken','[tools.write_file]\napproval_reviewer =', '[__proto__]\napproved = true', 'value = 1\nvalue = 2'):
                with self.assertRaises(ValueError):load_config_toml(text)

    def test_judge_cache_binds_full_evidence_followups_and_summary(self):
        from codingagentlib.python.result_judge import evaluate_result
        import copy
        cache,calls={},[]
        def judge(request):
            calls.append(request)
            return {'verdict':'pass','criteria':[{'name':'evidence','passed':True}]}
        request={'goal':'x'*2500+'goal','events':[{'kind':'observation','value':{'id':'same','ok':True,'result':{'text':'old'}}}]}
        candidate={'status':'done','summary':'s'*1500+'first'}
        first=evaluate_result(judge,request,candidate,cache=cache)
        first['criteria'][0]['passed']=False
        cached=evaluate_result(judge,request,candidate,cache=cache)
        self.assertTrue(cached['cached']);self.assertTrue(cached['criteria'][0]['passed'])
        candidate['summary']='s'*1500+'changed'
        self.assertFalse(evaluate_result(judge,request,candidate,cache=cache)['cached'])
        request['events'][0]['value']['result']['text']='new evidence'
        self.assertFalse(evaluate_result(judge,request,candidate,cache=cache)['cached'])
        self.assertIn('new evidence',calls[-1]['recentObservations'][0]['resultPreview'])
        request['events'].append({'kind':'user','value':{'status':'follow_up','text':'New acceptance condition'}})
        self.assertFalse(evaluate_result(judge,request,candidate,cache=cache)['cached'])
        self.assertEqual(calls[-1]['userInstructions'],['New acceptance condition'])
        self.assertEqual(calls[-1]['goal'],request['goal'])

    def test_judge_malformed_defaults_fail_closed_and_explicit_fallback_is_redacted(self):
        from codingagentlib.python.result_judge import evaluate_result,normalize_judgment
        for value in ({},{'verdict':'pass','criteria':[{'name':'checks','passed':'false'}]}, {'verdict':'pass','issues':[{'severity':'unexpected','message':'bad'}]}):
            with self.assertRaises(ValueError):normalize_judgment(value)
        self.assertEqual(normalize_judgment({'verdict':'pass','criteria':[{'name':'checks','passed':False}]})['verdict'],'revise')
        with self.assertRaises(ValueError):evaluate_result(lambda _: {},{}, {'status':'done'})
        def unavailable(_):raise RuntimeError('private-provider-credential')
        fallback=evaluate_result(unavailable,{}, {'status':'done'},on_error='allow')
        self.assertEqual(fallback['source'],'fallback_on_error')
        self.assertNotIn('private-provider-credential',str(fallback))

    def test_each_batched_action_is_gated_after_fresh_observations(self):
        from codingagentlib import ReactAgent
        checked=[]
        def decision(request):
            candidate=request.get('candidate')
            if candidate is None:return {'approve':True}
            action=candidate.get('action') or {}
            checked.append(action.get('tool'))
            return {'approve':action.get('tool')!='write_file'}
        def model(request):
            if any(e.get('kind')=='observation' for e in request['events']):
                return {'sessionId':request['sessionId'],'step':request['step'],'status':'done','plan':'Report denied write','action':None,'outcome':'partial','summary':'Write was not approved'}
            return {'sessionId':request['sessionId'],'step':request['step'],'status':'act','plan':'Inspect then propose edit','actions':[
                {'tool':'list_files','args':{}},
                {'tool':'write_file','args':{'path':'denied.txt','content':'unsafe','expectedHash':'missing'}}]}
        with tempfile.TemporaryDirectory() as root,ReactAgent(root,decision_model=decision,decision_mode='gate',remember_sessions=False) as agent:
            result=agent.run('Gate every batched action',model,allow_edits=True)
            self.assertEqual(result['outcome'],'partial')
            self.assertFalse((Path(root)/'denied.txt').exists())
            self.assertEqual(checked[:2],['list_files','write_file'])
