'use strict';
const {normalizeConfig}=require('./multi-agent-config.cjs');

class GroupBudgetError extends Error {
 constructor(reason){super(reason);this.code=reason;}
}
class RunResources {
 constructor({maxConcurrency=3,maxModelCalls=500,maxChildSteps=60}={}){
  for(const [name,value,maximum] of [['maxConcurrency',maxConcurrency,8],['maxModelCalls',maxModelCalls,10000],['maxChildSteps',maxChildSteps,1000]]){
   if(!Number.isInteger(value)||value<1||value>maximum)throw Error('Invalid '+name);
  }
  this.maxConcurrency=maxConcurrency;this.maxModelCalls=maxModelCalls;this.maxChildSteps=maxChildSteps;
  this.modelCalls=0;this.childSteps=0;this.active=0;this.peak=0;
 }
 takeModel(){if(this.modelCalls>=this.maxModelCalls)throw new GroupBudgetError('group_model_budget');this.modelCalls++;}
 takeStep(){if(this.childSteps>=this.maxChildSteps)throw new GroupBudgetError('group_step_budget');this.childSteps++;}
 snapshot(){return {modelCallUnit:'Controller callback starts; provider retry/handoff internals have their own bounded policy and attempt reports',modelCalls:this.modelCalls,maxModelCalls:this.maxModelCalls,childSteps:this.childSteps,maxChildSteps:this.maxChildSteps,active:this.active,peak:this.peak,maxConcurrency:this.maxConcurrency};}
}
function aborted(signal){if(signal?.aborted)throw Object.assign(Error('Delegation cancelled'),{name:'AbortError'});}
async function invoke(callback,request,signal,resources){
 aborted(signal);resources.takeModel();
 let listener;
 const interruption=new Promise((_,reject)=>{listener=()=>reject(Object.assign(Error('Delegation cancelled'),{name:'AbortError'}));signal?.addEventListener('abort',listener,{once:true});});
 try{return await Promise.race([Promise.resolve().then(()=>{aborted(signal);return callback(request,signal);}),interruption]);}
 finally{signal?.removeEventListener('abort',listener);}
}
function tasksFor(raw,config){
 const cfg=normalizeConfig(config);
 if(!cfg.enabled)throw Error('Group mode was not enabled for this run');
 if(!Array.isArray(raw)||raw.length<1||raw.length>16)throw Error('Provide 1..16 group tasks');
 const roles=new Map(cfg.roles.filter(role=>role.enabled).map(role=>[role.id,role]));const ids=new Set();
 const tasks=raw.map((task,index)=>{
  if(!task||typeof task!=='object'||Array.isArray(task))throw Error('Task must be an object');
  if(Object.keys(task).some(k=>!['id','podId','role','goal','allowEdits','allowCommands','maxSteps','dependsOn'].includes(k)))throw Error('Unknown group task field');
  const role=roles.get(task.role);if(!role)throw Error('Select an enabled host role');
  const podId=task.podId??role.podId;
  if(!cfg.pods.some(pod=>pod.id===podId&&pod.enabled)||role.podId!==podId)throw Error('Select a pod enabled for the assigned role');
  const id=task.id??'task_'+(index+1);
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id)||ids.has(id))throw Error('Group task IDs must be unique');ids.add(id);
  if(typeof task.goal!=='string'||!task.goal.trim()||task.goal.length>20000)throw Error('Task requires a bounded nonempty goal');
  if(['allowEdits','allowCommands'].some(k=>task[k]!==undefined&&typeof task[k]!=='boolean'))throw Error('Task permissions must be boolean');
  const maxSteps=task.maxSteps??8;if(!Number.isInteger(maxSteps)||maxSteps<1||maxSteps>15)throw Error('Task maxSteps must be 1..15');
  const dependsOn=task.dependsOn??[];
  if(!Array.isArray(dependsOn)||dependsOn.some(id=>typeof id!=='string')||new Set(dependsOn).size!==dependsOn.length)throw Error('Invalid group dependencies');
  return {id,podId,role,goal:task.goal.trim(),maxSteps,allowEdits:task.allowEdits===true,allowCommands:task.allowCommands===true,dependsOn};
 });
 const byId=new Map(tasks.map(task=>[task.id,task]));const visited=new Set(),visiting=new Set();
 function visit(task){if(visiting.has(task.id))throw Error('Group dependencies contain a cycle');if(visited.has(task.id))return;visiting.add(task.id);
  for(const dependency of task.dependsOn){const parent=byId.get(dependency);if(!parent)throw Error('Unknown group dependency');visit(parent);}visiting.delete(task.id);visited.add(task.id);}
 tasks.forEach(visit);return tasks;
}
async function runGroup(tasks,{resources,signal,paused=()=>false,run,notify=()=>{}}){
 const results=new Map();const waiting=new Map(tasks.map(task=>[task.id,task]));const running=new Map();
 const safeNotify=event=>{try{notify(event);}catch{ /* UI observers cannot replay a task. */ }};
 function launch(task){
  waiting.delete(task.id);resources.active++;resources.peak=Math.max(resources.peak,resources.active);
  safeNotify({kind:'groupTask',id:task.id,podId:task.podId,role:task.role.id,status:'running',resources:resources.snapshot()});
  const promise=Promise.resolve().then(()=>{aborted(signal);if(paused())return {status:'paused',reason:'parent_pause'};return run(task,task.dependsOn.map(id=>results.get(id)));})
   .then(result=>({id:task.id,podId:task.podId,role:task.role.id,...result}),error=>({id:task.id,podId:task.podId,role:task.role.id,status:signal?.aborted?'cancelled':'failed',error:String(error?.message||error).slice(0,1000)}))
   .then(result=>{results.set(task.id,result);safeNotify({kind:'groupTask',...result,resources:resources.snapshot()});})
   .finally(()=>{resources.active--;running.delete(task.id);});
  running.set(task.id,promise);
 }
 while(waiting.size||running.size){
  for(const task of [...waiting.values()]){
   if(signal?.aborted||paused()){waiting.delete(task.id);results.set(task.id,{id:task.id,podId:task.podId,role:task.role.id,status:signal?.aborted?'cancelled':'paused',reason:'parent_stopped'});continue;}
   const dependencies=task.dependsOn.map(id=>results.get(id));
   if(dependencies.some(result=>result&&result.status!=='complete')){waiting.delete(task.id);results.set(task.id,{id:task.id,podId:task.podId,role:task.role.id,status:'skipped',reason:'dependency_incomplete'});continue;}
   if(dependencies.every(Boolean)&&resources.active<resources.maxConcurrency)launch(task);
  }
  if(running.size)await Promise.race(running.values());
  else if(waiting.size)throw Error('No ready group task');
 }
 return {format:'codingagentlib/agent-group-v1',results:tasks.map(task=>results.get(task.id)),resources:resources.snapshot(),allSucceeded:[...results.values()].every(result=>result.status==='complete')};
}
module.exports={RunResources,GroupBudgetError,invoke,tasksFor,runGroup};
