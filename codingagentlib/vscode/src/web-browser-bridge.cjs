'use strict';
// Fixed local host entry point. One JSON object per line; stdout is protocol only.
const readline=require('node:readline');
const {WebBrowser}=require('./web-browser.cjs');
const WebModels=require('../media/web-models.js');
const browser=new WebBrowser(),pending=new Map();
function send(value){process.stdout.write(JSON.stringify(value)+'\n');}
readline.createInterface({input:process.stdin}).on('line',line=>{
 let request;
 try{request=JSON.parse(line);}catch{return;}
 if(request.op==='cancel'){pending.get(request.id)?.abort();return;}
 if(request.op!=='complete'||typeof request.id!=='string')return;
 if(pending.has(request.id)){send({id:request.id,error:'Duplicate web request ID'});return;}
 const controller=new AbortController();pending.set(request.id,controller);
 (async()=>{
  try{const text=await browser.complete(request.provider,WebModels.prompt(request.messages),controller.signal,{sessionId:request.sessionId,timeoutMs:request.timeoutMs});send({id:request.id,text});}
  catch(error){send({id:request.id,error:error.message});}
  finally{pending.delete(request.id);}
 })();
}).on('close',async()=>{for(const controller of pending.values())controller.abort();await browser.dispose();});
process.on('SIGTERM',async()=>{for(const controller of pending.values())controller.abort();await browser.dispose();process.exit(0);});
