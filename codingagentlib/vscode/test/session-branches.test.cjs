'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {forkSession}=require('../src/session-branches.cjs');

test('session branches keep an independent paused transcript and bind their workspace snapshot',()=>{
 const session={format:'codingagentlib-rust/session-v1',id:'a'.repeat(32),goal:'Implement a feature',status:'complete',step:2,pending:null,allowEdits:true,allowCommands:false,events:[{index:0,kind:'user',value:{text:'Implement'}},{index:1,kind:'assistant',value:{status:'done'}}],receipts:{old_call:{state:'complete'}},manifest:{'before.txt':'b'.repeat(64)}};
 const snapshot={id:'m1234567-abcd1234',sessionId:'c'.repeat(32),files:[{path:'src/app.js',sha256:'d'.repeat(64)}]};
 const branch=forkSession(session,{id:snapshot.sessionId,snapshot,createdAt:'2026-12-10T12:00:00.000Z'});
 assert.equal(branch.id,snapshot.sessionId);
 assert.equal(branch.status,'paused');
 assert.equal(branch.pending,null);
 assert.equal(branch.goal,session.goal);
 assert.equal(branch.step,session.step);
 assert.deepEqual(branch.events,session.events);
 assert.deepEqual(branch.receipts,session.receipts);
 assert.deepEqual(branch.manifest,{'src/app.js':'d'.repeat(64)});
 assert.deepEqual(branch.branchOf,{sessionId:session.id,goal:session.goal,sourceStatus:'complete',createdAt:'2026-12-10T12:00:00.000Z'});
 assert.equal(branch.workspaceSnapshotId,snapshot.id);
 assert.equal(session.status,'complete');
 assert.deepEqual(session.manifest,{'before.txt':'b'.repeat(64)});
});

test('running and malformed sessions cannot be branched',()=>{
 const base={format:'codingagentlib-rust/session-v1',id:'a'.repeat(32),goal:'Inspect',status:'paused',events:[]};
 const options={id:'b'.repeat(32),snapshot:{id:'m1234567-abcd1234',sessionId:'b'.repeat(32),files:[]}};
 assert.throws(()=>forkSession({...base,status:'running'},options),/Pause the session/);
 assert.throws(()=>forkSession({...base,format:'other'},options),/valid saved session/);
 assert.throws(()=>forkSession(base,{...options,id:'a'.repeat(32)}),/new valid session ID/);
});
