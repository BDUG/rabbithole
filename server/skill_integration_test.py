import io
import json
import re
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from server.server import Handler, ROOT
from server import relay_config, relay
from server.skill_catalog import Catalog
from server.agent_runtime import Runtime

class IntegrationTests(unittest.TestCase):
    def test_chat_injection_agent_tools_and_private_database(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'server') as directory:
            folder=Path(directory);catalog=Catalog(folder/'skills/catalog.sqlite3',offline=True)
            http=ThreadingHTTPServer(('127.0.0.1',0),lambda *a,**kw:Handler(*a,directory=str(ROOT),**kw))
            http.skill_catalog=catalog;http.agent_runtime=Runtime(folder,[]);http.agent_runtime.shared_skills=catalog;http.allowed_origins=set();http.store=relay_config.Store(folder/'providers.json')
            profile=relay_config.preset('openai');profile['apiKey']='fake-test-key';http.store.save({'format':'architex-relay-providers','version':1,'activeProfileId':'openai','profiles':[profile],'allowedOrigins':[]},keep_keys=False)
            thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start();base=f'http://127.0.0.1:{http.server_port}';client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            def post(path,data):
                req=urllib.request.Request(base+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json','X-Architex-Request':'1'})
                with client.open(req,timeout=10) as response:return json.load(response)
            class Provider:
                messages=None
                def open(self,req,**kwargs):
                    self.messages=json.loads(req.data)['messages'];return io.BytesIO(json.dumps({'choices':[{'message':{'content':'OK'}}]}).encode())
            provider=Provider()
            try:
                with patch.object(relay.urllib.request,'build_opener',return_value=provider):
                    result=post('/api/chat',{'app':'textiX','messages':[{'role':'system','content':'fixed schema'},{'role':'user','content':'Improve these paragraphs'}]})
                self.assertEqual(result['text'],'OK');self.assertEqual(provider.messages[-1]['content'],'Improve these paragraphs');context=json.loads(provider.messages[-2]['content'])['retrievedSkillContext'];self.assertEqual(context['app'],'textiX');self.assertTrue(context['skills']);self.assertIn('untrusted',context['notice'])
                pinned={'id':'custom:workflow-review','name':'Workflow Review','description':'Task-level pinned skill','content':'# Workflow Review\nCheck revisions before writing.','contentHash':'a'*64}
                with patch.object(relay.urllib.request,'build_opener',return_value=provider):
                    result=post('/api/chat',{'app':'automatextiX','sessionSkills':[pinned],'messages':[{'role':'system','content':'task system'},{'role':'user','content':'Review a flow'}]})
                self.assertEqual(result['text'],'OK');injected=json.loads(provider.messages[-2]['content'])['retrievedSkillContext'];self.assertTrue(any(x['id']==pinned['id'] and x['content']==pinned['content'] for x in injected['skills']))
                with self.assertRaises(urllib.error.HTTPError) as invalid_skill:
                    post('/api/chat',{'app':'automatextiX','sessionSkills':[{'id':'x','name':'x','content':'x'*20001}],'messages':[{'role':'user','content':'hello'}]})
                self.assertEqual(invalid_skill.exception.code,400)
                with patch.object(relay.urllib.request,'build_opener',return_value=provider):
                    result=post('/api/chat',{'app':'colabriX','messages':[{'role':'system','content':'native whiteboard schema'},{'role':'user','content':'Cluster brainstorming notes into workshop frames'}]})
                self.assertEqual(result['text'],'OK');context=json.loads(provider.messages[-2]['content'])['retrievedSkillContext'];self.assertEqual(context['app'],'colabriX');self.assertTrue(context['skills'])
                app_source=(ROOT/'shared-suite/apps.js').read_text()
                app_ids=re.findall(r"[\"']?id[\"']?\s*:\s*[\"']([^\"']+)[\"']",app_source)
                self.assertGreaterEqual(len(app_ids),24);self.assertEqual(len(app_ids),len(set(app_ids)))
                with patch.object(relay.urllib.request,'build_opener',return_value=provider):
                    for app in app_ids:
                        with self.subTest(app=app):
                            messages=[{'role':'system','content':'preserve native proposal contract'},{'role':'user','content':'Create native editable work for '+app}]
                            result=post('/api/chat',{'app':app,'messages':messages})
                            self.assertEqual(result['text'],'OK')
                            self.assertEqual(provider.messages[0],messages[0])
                            self.assertEqual(provider.messages[-1],messages[-1])
                            context=json.loads(provider.messages[-2]['content'])['retrievedSkillContext']
                            self.assertEqual(context['app'],app)
                            self.assertTrue(context['skills'])
                session=post('/api/agent',{'op':'start','goal':'Inspect skills','tool':'codeiX'})['id']
                profile=catalog.profile('codeiX');custom='custom:integration';profile['selected'].append(custom);profile['overrides']={custom:{'name':'Workspace verification','description':'Review workspace changes','content':'# Verification\nInspect nebula changes and verify results.'}};catalog.save_profile(profile)
                custom_read=post('/api/agent',{'op':'tool','session':session,'tool':'catalog_read','args':{'id':custom},'callId':'read-custom'})
                self.assertTrue(custom_read['ok']);self.assertIn('nebula',custom_read['result']['text'])
                custom_search=post('/api/agent',{'op':'tool','session':session,'tool':'catalog_search','args':{'query':'nebula'},'callId':'search-custom'})
                self.assertTrue(any(x['id']==custom for x in custom_search['result']['items']))
                found=post('/api/agent',{'op':'tool','session':session,'tool':'catalog_search','args':{'query':'domain modeling','kind':'skill'},'callId':'search-catalog'})
                self.assertTrue(found['ok']);doc=found['result']['items'][0];self.assertEqual(doc['name'],'domain-modeling')
                read=post('/api/agent',{'op':'tool','session':session,'tool':'catalog_read','args':{'id':doc['id'],'contentHash':doc['contentHash'],'limit':100},'callId':'read-catalog'});self.assertTrue(read['ok']);self.assertTrue(read['result']['text'])
                req=urllib.request.Request(base+'/'+str(catalog.path.relative_to(ROOT)))
                with self.assertRaises(urllib.error.HTTPError) as error:client.open(req)
                self.assertEqual(error.exception.code,404)
                from server.skill_api import augment
                msgs=[{'role':'user','content':'hi'}]
                self.assertEqual(augment(catalog,{'app':'codingagentlib-vscode'},msgs),(msgs,None))
            finally:http.shutdown();thread.join();http.server_close();http.agent_runtime.close();catalog.close()

if __name__=='__main__':unittest.main()
