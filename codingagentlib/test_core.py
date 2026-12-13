import asyncio
import copy
import json
from pathlib import Path
import threading
import unittest
from .python.core import create_agent, MemorySessionStore, replay
from .python.extensions import mcp_tools, expose_mcp, delegation_tool
from .python.conversation_search import search_conversation
from .python.stream_loop_guard import StreamLoopGuard


def response(r, status='done', **extra):
    return {**dict(sessionId=r['sessionId'],step=r['step'],plan='Inspect evidence',status=status,action=None,summary='Observed'),**extra}


def fill(value, request):
    if value == '$session':
        return request['sessionId']
    if value == '$step':
        return request['step']
    if isinstance(value, list):
        return [fill(v,request) for v in value]
    if isinstance(value, dict):
        return {k:fill(v,request) for k,v in value.items()}
    return value


class CoreTests(unittest.TestCase):
    def test_stream_loop_guard_shared_contract_and_sync_async_gating(self):
        fixture=json.loads((Path(__file__).parent/'conformance/stream-loop-guard-v1.json').read_text())
        for case in fixture['cases']:
            guard=StreamLoopGuard();finding=None
            for chunk in case['chunks']:
                finding=guard.push(chunk) or finding
                if finding:break
            finding=finding or guard.finish()
            self.assertEqual(finding['format'] if finding else None,fixture['format'] if case['expected'] else None,case['name'])
            if case['expected']:
                for key,value in case['expected'].items():self.assertEqual(finding[key],value,case['name'])
        calls=[];closed=[]
        tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda args,context:calls.append(args) or args)
        repeated='we must inspect files we must inspect files we must inspect files'
        def model(request):
            def stream():
                try:
                    payload=json.dumps(response(request,'act',action=dict(tool='echo',args={}),summary=repeated))
                    yield payload[:40];yield payload[40:]
                finally:closed.append('sync')
            return stream()
        sync=create_agent(model=model,tools=[tool]);self.assertEqual(sync.run('Reject repeated streamed output')['status'],'waiting')
        self.assertEqual(calls,[]);self.assertEqual(len(closed),3);stream_error=next(event for event in sync.snapshot()['events'] if event['kind']=='error' and event['value']['error']['code']=='stream_loop_detected');self.assertEqual(stream_error['value']['error']['details']['finding']['format'],fixture['format'])
        async def async_model(request):
            async def stream():
                try:
                    payload=json.dumps(response(request,'act',action=dict(tool='echo',args={}),summary=repeated))
                    yield payload[:40];yield payload[40:]
                finally:closed.append('async')
            return stream()
        async_agent=create_agent(model=async_model,tools=[tool]);self.assertEqual(asyncio.run(async_agent.async_run('Reject repeated async streamed output'))['status'],'waiting')
        self.assertEqual(calls,[]);self.assertEqual(closed.count('async'),3);async_error=next(event for event in async_agent.snapshot()['events'] if event['kind']=='error' and event['value']['error']['code']=='stream_loop_detected');self.assertEqual(async_error['value']['error']['details']['finding']['format'],fixture['format'])

    def test_shared_bm25_conversation_search(self):
        fixture=json.loads((Path(__file__).parent/'conformance/conversation-search-v1.json').read_text())
        for case in fixture['cases']:
            with self.subTest(query=case['query']):
                hits=search_conversation(fixture['source'],case['query'])
                hit=next(item for item in hits if item['source']==case['source'] and item['index']==case['index'])
                self.assertEqual(hit['kind'],case['kind'])
                self.assertGreater(hit['score'],0)
                if case.get('redactSecret'):
                    self.assertNotIn('ghp_abcdefghijklmnopqrstuvwxyz123456',hit['preview'])
                    self.assertIn('[REDACTED]',hit['preview'])
        with self.assertRaises(ValueError):
            search_conversation(fixture['source'],'   ')
        with self.assertRaises(ValueError):
            search_conversation(fixture['source'],'search',limit=101)

    def test_observer_failure_is_not_repaired_as_a_model_response(self):
        calls=[]
        def observer(event):
            if event['kind']=='model_response':
                raise ValueError('Observer failed')
        agent=create_agent(model=lambda r:calls.append(r['step']) or response(r),on_event=observer)
        with self.assertRaisesRegex(ValueError,'Observer failed'):
            agent.run('Pause on host error')
        self.assertEqual(calls,[1])
        self.assertEqual(agent.snapshot()['status'],'paused')

    def test_embedded_migration_preserves_context(self):
        from .python.embedded import EmbeddedAgent
        from .python.adapters import from_embedded
        def execute(args,ctx):
            self.assertEqual(ctx['context'],dict(project='host'))
            return dict(read=True)
        embedded=EmbeddedAgent(context=dict(project='host')).add_tool('legacy',execute)
        model=lambda r:response(r) if any(e['kind']=='tool_result' for e in r['events']) else response(r,'act',action=dict(tool='legacy',args={}))
        self.assertEqual(from_embedded(embedded,model=model).run('Migrate host tools')['status'],'complete')
        restricted=from_embedded(embedded,model=model,policy=dict(authorize=lambda action,state:False))
        restricted.run('Preserve extra host policy')
        self.assertFalse(next(e['value']['ok'] for e in restricted.snapshot()['events'] if e['kind']=='tool_result'))

    def test_shared_conformance(self):
        for case in json.loads((Path(__file__).parent/'conformance/core-v1.json').read_text())['cases']:
            with self.subTest(case=case['name']):
                calls, replies, stop = [], iter(case['responses']), threading.Event()
                def model(r):
                    if case.get('cancel'):
                        stop.set()
                    return fill(next(replies),r)
                tool = dict(name='echo',description='Echo',permission=case.get('permission','read'),parameters=case.get('parameters',dict(type='object')),execute=lambda args,ctx:calls.append(args) or args)
                agent = create_agent(model=model,tools=[tool],policy=dict(complete=lambda r,s:not case.get('denyComplete')),budgets=case.get('budgets'))
                result = agent.run('Conformance',cancel_event=stop)
                if case.get('resume'):
                    result = agent.resume(result['sessionId'],answer='Continue')
                self.assertEqual(result['status'],case['expected']['status'])
                self.assertEqual(len(calls),case['expected']['calls'])
                if 'reason' in case['expected']:
                    self.assertEqual(result['reason'],case['expected']['reason'])

    def test_shared_tool_budget_conformance(self):
        fixture=json.loads((Path(__file__).parent/'conformance/tool-budgets-v1.json').read_text())
        for case in fixture['cases']:
            with self.subTest(case=case['name']):
                calls=[]
                def make_tool(name):
                    def execute(args,context):
                        calls.append(context['callId'])
                        if case.get('failFirstExecution') and len(calls)==1:
                            raise RuntimeError('Planned first-call failure')
                        return args
                    return dict(name=name,description='Recorded test tool',permission='read',parameters=dict(type='object'),execute=execute)
                actions=iter(case['actions'])
                def model(request):
                    action=next(actions)
                    if action.get('status')=='done':
                        return response(request)
                    if action.get('status')=='ask':
                        return response(request,'ask',question='Continue?')
                    return response(request,'act',action={key:value for key,value in action.items() if key not in ('status',)})
                agent=create_agent(model=model,tools=[make_tool(name) for name in case['tools']],tool_budgets=case['toolBudgets'])
                result=agent.run('Exercise portable tool budgets')
                if case.get('resumeAfter'):
                    self.assertEqual(result['status'],case['expected']['initialStatus'])
                    result=agent.resume(result['sessionId'],answer='Continue')
                self.assertEqual(result['status'],case['expected']['status'])
                snapshot=agent.snapshot()
                events=snapshot['events']
                started=[event['value']['callId'] for event in events if event['kind']=='tool_started']
                self.assertEqual(started,case['expected']['executed'])
                self.assertEqual(calls,case['expected']['executed'])
                results={event['value']['callId']:event['value'] for event in events if event['kind']=='tool_result'}
                refusals=[value for value in results.values() if value.get('error',{}).get('code')=='tool_budget_refused']
                self.assertEqual(len(refusals),len(case['expected']['refusals']))
                for expected in case['expected']['refusals']:
                    receipt=results[expected['callId']]
                    self.assertFalse(receipt['ok'])
                    details=receipt['error']['details']
                    for key in ('reason','used','limit'):
                        if key in expected:
                            self.assertEqual(details[key],expected[key])
                for expected in case['expected'].get('toolResults',[]):
                    receipt=results[expected['callId']]
                    self.assertEqual(receipt['ok'],expected['ok'])
                    if 'errorCode' in expected:
                        self.assertEqual(receipt['error']['code'],expected['errorCode'])

        for case in fixture['invalid']:
            with self.subTest(invalid=case['name']):
                model_calls=[]
                tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda args,context:args)
                agent=create_agent(model=lambda request:model_calls.append(request) or response(request),tools=[tool],tool_budgets=case['toolBudgets'])
                self.assertFalse(agent.preflight()['ok'])
                with self.assertRaises(ValueError):
                    agent.run('Reject invalid tool budget')
                self.assertEqual(model_calls,[])

    def test_async_tool_budget_conformance_and_lease_cleanup(self):
        fixture=json.loads((Path(__file__).parent/'conformance/tool-budgets-v1.json').read_text())
        for case in fixture['cases']:
            if case.get('resumeAfter'):
                continue
            with self.subTest(case=case['name']):
                calls=[]
                def make_tool(name):
                    async def execute(args,context):
                        calls.append(context['callId'])
                        await asyncio.sleep(0)
                        if case.get('failFirstExecution') and len(calls)==1:
                            raise RuntimeError('Planned first-call failure')
                        return args
                    return dict(name=name,description='Recorded async test tool',permission='read',parameters=dict(type='object'),execute=execute)
                actions=iter(case['actions'])
                async def model(request):
                    await asyncio.sleep(0)
                    action=next(actions)
                    return response(request) if action.get('status')=='done' else response(request,'act',action={key:value for key,value in action.items() if key not in ('status',)})
                store=MemorySessionStore()
                agent=create_agent(model=model,tools=[make_tool(name) for name in case['tools']],tool_budgets=case['toolBudgets'],session_store=store)
                result=asyncio.run(agent.async_run('Exercise async portable tool budgets'))
                self.assertEqual(result['status'],case['expected']['status'])
                events=agent.snapshot()['events']
                started=[event['value']['callId'] for event in events if event['kind']=='tool_started']
                self.assertEqual(started,case['expected']['executed'])
                self.assertEqual(calls,case['expected']['executed'])
                results={event['value']['callId']:event['value'] for event in events if event['kind']=='tool_result'}
                refusals=[value for value in results.values() if value.get('error',{}).get('code')=='tool_budget_refused']
                self.assertEqual(len(refusals),len(case['expected']['refusals']))
                for expected in case['expected']['refusals']:
                    receipt=results[expected['callId']]
                    self.assertFalse(receipt['ok'])
                    details=receipt['error']['details']
                    for key in ('reason','used','limit'):
                        if key in expected:
                            self.assertEqual(details[key],expected[key])
                for expected in case['expected'].get('toolResults',[]):
                    receipt=results[expected['callId']]
                    self.assertEqual(receipt['ok'],expected['ok'])
                    if 'errorCode' in expected:
                        self.assertEqual(receipt['error']['code'],expected['errorCode'])
                self.assertEqual(store.leases,{},'async runs must release the same store lease they acquired')

    def test_shared_loop_detection_conformance(self):
        fixture=json.loads((Path(__file__).parent/'conformance/loop-detection-v1.json').read_text())
        for case in fixture['cases']:
            with self.subTest(case=case['name']):
                calls=[]
                tools=[dict(name=name,description='Recorded loop test tool',permission='read',parameters=dict(type='object'),execute=lambda args,context:calls.append(context['callId']) or args) for name in case['tools']]
                actions=iter(case['actions'])
                requests=[]
                def model(request):
                    requests.append(request)
                    action=next(actions)
                    return response(request) if action.get('status')=='done' else response(request,'act',action={key:value for key,value in action.items() if key not in ('status',)})
                agent=create_agent(model=model,tools=tools,loop_detection=case['loopDetection'])
                result=agent.run('Exercise portable loop detection')
                self.assertEqual(result['status'],case['expected']['status'])
                if 'reason' in case['expected']:
                    self.assertEqual(result['reason'],case['expected']['reason'])
                self.assertEqual(len(requests),case['expected']['modelRequests'])
                self.assertEqual(calls,case['expected']['executed'])
                loop_events=[event['value'] for event in agent.snapshot()['events'] if event['kind']=='loop_detected']
                expected_loop=case['expected'].get('loopEvent') or case['expected']
                if 'pattern' in expected_loop:
                    self.assertEqual(len(loop_events),1)
                    for key in ('pattern','tools','count','window'):
                        if key in expected_loop:
                            self.assertEqual(loop_events[0][key],expected_loop[key])
                else:
                    self.assertEqual(loop_events,[])
                if case['expected'].get('loopInstruction'):
                    self.assertTrue(any('Change your approach' in instruction for instruction in requests[-1]['instructions']))

        for case in fixture['invalid']:
            with self.subTest(invalid=case['name']):
                model_calls=[]
                tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda args,context:args)
                agent=create_agent(model=lambda request:model_calls.append(request) or response(request),tools=[tool],loop_detection=case['loopDetection'])
                self.assertFalse(agent.preflight()['ok'])
                with self.assertRaises(ValueError):
                    agent.run('Reject invalid loop detection')
                self.assertEqual(model_calls,[])

    def test_async_loop_detection_emits_nudge_instruction_and_releases_lease(self):
        fixture=json.loads((Path(__file__).parent/'conformance/loop-detection-v1.json').read_text())
        case=next(item for item in fixture['cases'] if item['expected'].get('loopInstruction'))
        calls=[]
        async def execute(args,context):
            calls.append(context['callId'])
            await asyncio.sleep(0)
            return args
        actions=iter(case['actions'])
        requests=[]
        async def model(request):
            requests.append(request)
            await asyncio.sleep(0)
            action=next(actions)
            return response(request) if action.get('status')=='done' else response(request,'act',action={key:value for key,value in action.items() if key not in ('status',)})
        store=MemorySessionStore()
        agent=create_agent(model=model,tools=[dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=execute)],loop_detection=case['loopDetection'],session_store=store)
        result=asyncio.run(agent.async_run('Exercise async loop detection'))
        self.assertEqual(result['status'],case['expected']['status'])
        self.assertEqual(calls,case['expected']['executed'])
        loop_events=[event['value'] for event in agent.snapshot()['events'] if event['kind']=='loop_detected']
        self.assertEqual(len(loop_events),1)
        self.assertEqual(loop_events[0]['pattern'],case['expected']['loopEvent']['pattern'])
        self.assertTrue(any('Change your approach' in instruction for instruction in requests[-1]['instructions']))
        self.assertEqual(store.leases,{})

    def test_shared_guardrail_conformance(self):
        fixture=json.loads((Path(__file__).parent/'conformance/guardrails-v1.json').read_text())
        for case in fixture['cases']:
            with self.subTest(case=case['name']):
                probe='sk-'+'S'*24
                actions=iter(case['actions'])
                requests=[]
                calls=[]
                observations=[]
                def model(request):
                    requests.append(request)
                    action=next(actions)
                    return response(request) if action.get('status')=='done' else response(request,'act',action={key:value for key,value in action.items() if key!='status'})
                def make_guardrail(spec):
                    def check(context):
                        observations.append(copy.deepcopy(context))
                        if spec['behavior']=='throw':
                            raise RuntimeError('Guardrail rejected '+probe)
                        if spec['behavior']=='deny':
                            return dict(action='deny',reason=spec['reason'])
                        return True
                    return dict(id=spec['id'],phases=spec['phases'],check=check)
                def make_tool(name):
                    def execute(args,context):
                        calls.append(context['callId'])
                        if case.get('secretResult'):
                            return dict(apiKey=probe,nested=dict(accessToken=probe),marker='GUARDRAIL_RESULT_SENTINEL')
                        return args
                    return dict(name=name,description='Recorded guardrail test tool',permission='read',parameters=dict(type='object'),execute=execute)
                guards=[make_guardrail(spec) for spec in case['guardrails']]
                tools=[make_tool(name) for name in case['tools']]
                policy=dict(authorize=lambda action,state:False) if case.get('hostPolicy')=='deny_authorize' else None
                agent=create_agent(model=model,tools=tools,guardrails=guards,policy=policy)
                goal='Inspect credentials '+probe if case.get('secretGoal') else 'Exercise portable guardrails'
                result=agent.run(goal)
                expected=case['expected']
                events=agent.snapshot()['events']
                self.assertEqual(result['status'],expected['status'],case['name'])
                if 'reason' in expected:
                    self.assertEqual(result['reason'],expected['reason'],case['name'])
                self.assertEqual(len(requests),expected['modelRequests'],case['name'])
                self.assertEqual(calls,expected['executed'],case['name'])
                denials=[event['value'] for event in events if event['kind']=='guardrail_denied']
                self.assertEqual([finding['phase'] for finding in denials],expected['denialPhases'],case['name'])
                receipts={event['value']['callId']:event['value'] for event in events if event['kind']=='tool_result'}
                for receipt in expected.get('receipts',[]):
                    self.assertEqual(receipts[receipt['callId']]['error']['code'],receipt['errorCode'],case['name'])
                if expected.get('redactedDiagnostic'):
                    self.assertNotIn(probe,json.dumps(denials),case['name'])
                    self.assertIn('[REDACTED]',denials[0]['reason'],case['name'])
                if expected.get('inputRedacted'):
                    input_observation=next(item for item in observations if item['phase']=='input')
                    self.assertNotIn(probe,json.dumps(input_observation),case['name'])
                    self.assertIn('[REDACTED]',input_observation['value']['text'],case['name'])
                    self.assertNotIn(probe,json.dumps(requests),case['name'])
                if expected.get('callbackValueRedacted'):
                    result_observation=next(item for item in observations if item['phase']=='tool_result')
                    self.assertEqual(result_observation['value']['result']['apiKey'],'[REDACTED]',case['name'])
                    self.assertEqual(result_observation['value']['result']['nested']['accessToken'],'[REDACTED]',case['name'])
                    self.assertNotIn(probe,json.dumps(requests),case['name'])
                    self.assertNotIn('GUARDRAIL_RESULT_SENTINEL',json.dumps(requests),case['name'])

        for case in fixture['destructiveActions']:
            with self.subTest(destructive=case['name']):
                requests=[]
                calls=[]
                actions=iter([dict(callId='command-check',tool=case['tool'],args=case['args']),dict(status='done')])
                def model(request):
                    requests.append(request)
                    action=next(actions)
                    return response(request) if action.get('status')=='done' else response(request,'act',action={key:value for key,value in action.items() if key!='status'})
                tool=dict(name=case['tool'],description='Recorded command tool',permission='commands',parameters=dict(type='object'),execute=lambda args,context:calls.append(context['callId']) or args)
                agent=create_agent(model=model,tools=[tool])
                result=agent.run('Exercise destructive-action boundary',allow_commands=True)
                events=agent.snapshot()['events']
                denied=[event['value'] for event in events if event['kind']=='guardrail_denied']
                self.assertEqual(bool(denied),case['blocked'],case['name'])
                self.assertEqual(bool(calls),not case['blocked'],case['name'])
                if case['blocked']:
                    self.assertEqual(denied[0]['id'],case['rule'],case['name'])
                    receipt=next(event['value'] for event in events if event['kind']=='tool_result')
                    self.assertEqual(receipt['error']['code'],'guardrail_denied',case['name'])
                self.assertEqual(result['status'],'complete',case['name'])

        for case in fixture['invalid']:
            with self.subTest(invalid=case['name']):
                model_calls=[]
                guards=[dict(id=spec['id'],phases=spec['phases'],check=lambda context:True) for spec in case['guardrails']]
                tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda args,context:args)
                agent=create_agent(model=lambda request:model_calls.append(request) or response(request),tools=[tool],guardrails=guards)
                self.assertFalse(agent.preflight()['ok'])
                with self.assertRaises(ValueError):
                    agent.run('Reject invalid guardrails')
                self.assertEqual(model_calls,[])

    def test_streaming_replay_and_uncertain_restore(self):
        calls=[]
        tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda a,c:calls.append(a) or a)
        def model(r):
            return response(r) if any(e['kind']=='tool_result' for e in r['events']) else response(r,'act',action=dict(tool='echo',args={}))
        store=MemorySessionStore()
        agent=create_agent(model=model,tools=[tool],session_store=store)
        agent.run('Record')
        self.assertEqual(replay(agent.snapshot())['result']['status'],'complete')
        self.assertEqual(len(calls),1)
        def partial(r):
            yield json.dumps(response(r,'act',action=dict(tool='echo',args={})))
            yield 'trailing'
        self.assertEqual(create_agent(model=partial,tools=[tool]).run('No partial dispatch')['status'],'waiting')
        self.assertEqual(len(calls),1)
        def observer(event):
            if event['kind']=='tool_started':
                raise RuntimeError('Observer unavailable')
        interrupted=create_agent(model=model,tools=[tool],session_store=store,on_event=observer)
        with self.assertRaisesRegex(RuntimeError,'Observer'):
            interrupted.run('Uncertain')
        saved=interrupted.snapshot()
        restored=create_agent(model=model,tools=[tool],session_store=store)
        self.assertEqual(restored.resume(saved['id'])['reason'],'uncertain_tool_call')
        self.assertEqual(len(calls),1)
        restored.resolve_pending(saved['id'],dict(callId=saved['pending']['callId'],tool='echo',ok=False,error=dict(code='not_executed',message='Host confirmed no dispatch',retryable=False)))
        self.assertEqual(restored.resume(saved['id'])['status'],'complete')

    def test_store_leases_privacy_and_schema_preflight(self):
        store=MemorySessionStore()
        self.assertTrue(store.acquire('tenant','id','owner'))
        self.assertFalse(store.acquire('tenant','id','other'))
        store.release('tenant','id','other')
        self.assertFalse(store.acquire('tenant','id','other'))
        store.release('tenant','id','owner')
        self.assertTrue(store.acquire('tenant','id','other'))
        self.assertIsNone(store.load('foreign','id'))
        bad=dict(name='bad',description='',permission='read',parameters=dict(type='object',patternProperties={}),execute=lambda a,c:a)
        agent=create_agent(model=lambda r:response(r),tools=[bad])
        self.assertFalse(agent.preflight()['ok'])
        with self.assertRaisesRegex(ValueError,'Unsupported'):
            agent.run('Invalid schema')

    def test_mcp_and_delegation(self):
        calls=[]
        tool=dict(name='echo',description='Echo',permission='read',parameters=dict(type='object'),execute=lambda a,c:calls.append(a) or a)
        serve=expose_mcp(tools=[tool],authorize=lambda n,a,c:True)
        class Transport:
            def request(self,method,params):
                return serve(method,params)
        tools=mcp_tools(transport=Transport(),trust=lambda *args:True)
        model=lambda r:response(r) if any(e['kind']=='tool_result' for e in r['events']) else response(r,'act',action=dict(tool='echo',args={}))
        agent=create_agent(model=model,tools=tools)
        agent.run('Denied MCP')
        self.assertEqual(calls,[])
        agent.run('Allowed MCP',allow_commands=True)
        self.assertEqual(len(calls),1)
        child=delegation_tool(model=lambda r:response(r),tools=[tool])
        result=child['execute'](dict(goal='Scoped child'),dict(sessionId='parent',callId='parent_call'))
        self.assertEqual(result['result']['status'],'complete')
        with self.assertRaisesRegex(ValueError,'read-only'):
            delegation_tool(model=model,tools=[{**tool,'permission':'commands'}])
