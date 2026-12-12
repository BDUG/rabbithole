'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),Routes=require('../src/model-routes.cjs');

test('provider choices expose default, OpenAI-compatible, relay and all web providers',()=>{
 const choices=Routes.choices({transport:'relay',model:'local-model'});
 assert.equal(choices[0].id,'default');assert.equal(choices[0].label,'Default · Relay');assert.deepEqual(choices[0].models,[]);
 assert.ok(choices.some(item=>item.id==='openai'));
 assert.ok(choices.some(item=>item.id==='relay'));
 assert.ok(choices.some(item=>item.id==='web:chatgpt'));
 assert.equal(choices.filter(item=>item.id.startsWith('web:')).length,10);
});

test('explicit routes resolve without changing the configured default',()=>{
 const base={transport:'relay',endpoint:'http://127.0.0.1:9123/api/chat',model:'local-model'};
 assert.equal(Routes.resolve('default',base),null);
 assert.deepEqual(Routes.resolve('openai',base),{transport:'openai',endpoint:Routes.DEFAULT_OPENAI_ENDPOINT,model:'gpt-4.1'});
 assert.deepEqual(Routes.resolve('relay',base),{transport:'relay',endpoint:base.endpoint,model:''});
 assert.deepEqual(Routes.resolve('web:gemini',base),{transport:'web',endpoint:'https://gemini.google.com',model:'gemini',inputModalities:['text'],webProviderId:'gemini'});
 assert.throws(()=>Routes.resolve('web:unknown',base),/provider/i);
});

test('relay profile route resolves to explicit relay profile metadata',()=>{
 assert.deepEqual(Routes.resolve('relay-profile:team-planner',{relayEndpoint:'http://127.0.0.1:8000/api/chat'}),{transport:'relay',endpoint:'http://127.0.0.1:8000/api/chat',model:'',profileId:'team-planner'});
});
