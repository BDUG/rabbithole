'use strict';

function forkSession(session,{id,snapshot,createdAt=new Date().toISOString()}={}){
 if(!session||session.format!=='codingagentlib-rust/session-v1'||!Array.isArray(session.events)||typeof session.goal!=='string')throw Error('Select a valid saved session to branch');
 if(session.status==='running')throw Error('Pause the session before creating a branch');
 if(typeof session.id!=='string'||!/^[a-f0-9]{32}$/i.test(session.id))throw Error('The saved session has an invalid ID');
 if(typeof id!=='string'||!/^[a-f0-9]{32}$/i.test(id)||id===session.id)throw Error('The branch needs a new valid session ID');
 if(!snapshot||typeof snapshot.id!=='string'||snapshot.sessionId!==id||!Array.isArray(snapshot.files))throw Error('Create a workspace snapshot for the new branch first');
 const manifest={};
 for(const file of snapshot.files){
  if(typeof file?.path!=='string'||typeof file.sha256!=='string'||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('The branch workspace snapshot is invalid');
  manifest[file.path]=file.sha256;
 }
 const copy=JSON.parse(JSON.stringify(session));
 return {
  ...copy,
  id,
  status:'paused',
  pending:null,
  events:copy.events.map((event,index)=>({...event,index})),
  manifest,
  workspaceSnapshotId:snapshot.id,
  branchOf:{sessionId:session.id,goal:session.goal.slice(0,120),sourceStatus:session.status,createdAt},
 };
}

module.exports={forkSession};
