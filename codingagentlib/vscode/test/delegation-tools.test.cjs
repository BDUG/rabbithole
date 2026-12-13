'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const MultiAgentConfig=require('../src/multi-agent-config.cjs');
const Delegation=require('../src/controller-delegation.cjs');

test('single-agent delegation is available by default with no role setup',()=>{
 const defaults=MultiAgentConfig.normalizeConfig({roles:[]});
 assert.ok(Delegation.tools(defaults,0,false).some(tool=>tool.name==='spawn_agent'));
});

test('Consortia Mode exposes its required role-group tool instead of single-agent delegation',()=>{
 const tools=Delegation.tools(MultiAgentConfig.normalizeConfig({enabled:true}),0,false,[],true);
 assert.ok(!tools.some(tool=>tool.name==='spawn_agent'));
 assert.ok(tools.some(tool=>tool.name==='spawn_agents'));
});

test('delegation is not exposed to nested group children or beyond the depth limit',()=>{
 const config=MultiAgentConfig.normalizeConfig();
 assert.ok(!Delegation.tools(config,0,true).some(tool=>tool.name==='spawn_agent'));
 assert.ok(!Delegation.tools(config,2,false).some(tool=>tool.name==='spawn_agent'));
});
