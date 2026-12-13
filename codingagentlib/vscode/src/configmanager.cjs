'use strict';
// Portable settings/SecretStorage exchange; never executes imported configuration.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const FORMAT='tlal-rabbithole-settings/v1',LIMIT=64*1024*1024;
const validKey=key=>typeof key==='string'&&(key.startsWith('providerKey:')&&key.length<4096||key==='telegram:botToken'||key==='sharedStore:apiKey'||/^sharedStore:credential:[a-f0-9]{64}$/.test(key)||/^ragIntegration:credential:[a-f0-9]{64}$/.test(key)||/^rabbithole\.mcp\.[a-f0-9-]{36}$/.test(key));
function settingKeys(context){const manifest=context.extension?.packageJSON||require('../package.json');const blocks=[manifest.contributes.configuration].flat();return blocks.flatMap(block=>Object.keys(block.properties||{})).filter(key=>key.startsWith('codingagent.')).map(key=>key.slice('codingagent.'.length));}
function visit(value,origins){if(typeof value==='string'){try{const u=new URL(value);if(['https:','http:'].includes(u.protocol))origins.add('providerKey:'+u.origin);}catch{}}else if(Array.isArray(value))value.forEach(v=>visit(v,origins));else if(value&&typeof value==='object')Object.values(value).forEach(v=>visit(v,origins));}
async function capture(vscode,context,extra=[],hooks={}){
 const settings={},config=vscode.workspace.getConfiguration('codingagent');
 for(const key of settingKeys(context)){const v=config.inspect(key);settings[key]={};for(const scope of ['globalValue','workspaceValue','workspaceFolderValue'])if(v&&v[scope]!==undefined)settings[key][scope]=v[scope];}
 const folders=(vscode.workspace.workspaceFolders||[]).map(folder=>{const scoped=vscode.workspace.getConfiguration('codingagent',folder.uri),settings={};for(const key of settingKeys(context)){const value=scoped.inspect(key)?.workspaceFolderValue;if(value!==undefined)settings[key]=value;}return {name:folder.name,path:folder.uri?.fsPath,settings};});
 const origins=new Set([...extra,...(context.globalState.get('configmanager-secret-keys',[])||[])]);visit(settings,origins);visit(folders,origins);for(const key of settingKeys(context))visit(config.get?.(key),origins);
 if(context.secrets.keys)for(const key of await context.secrets.keys())origins.add(key);
 const secrets={};for(const key of origins){if(!validKey(key))continue;const value=await context.secrets.get(key);if(value!==undefined)secrets[key]=value;}
 const memento=state=>Object.fromEntries((state?.keys?.()||[]).filter(key=>!['telegram:pairCode','telegram:updateOffset'].includes(key)).map(key=>[key,state.get(key)]));
 const payload={format:FORMAT,settings,folders,secrets,globalState:memento(context.globalState),workspaceState:memento(context.workspaceState)};
 if(typeof hooks.captureExtensionData==='function')payload.extensionData=await hooks.captureExtensionData();
 return payload;
}
function validate(payload,context,hooks={}){
 if(payload?.format!==FORMAT||!payload.settings||!payload.secrets||!payload.globalState||!payload.workspaceState)throw Error('Invalid RabbitHole configuration');
 const allowed=new Set(settingKeys(context));
 for(const [key,scopes] of Object.entries(payload.settings)){if(!allowed.has(key)||!scopes||Object.keys(scopes).some(scope=>!['globalValue','workspaceValue','workspaceFolderValue'].includes(scope)))throw Error('Unknown RabbitHole setting');}
 if(Object.entries(payload.secrets).some(([key,value])=>!validKey(key)||typeof value!=='string'))throw Error('Invalid credential entry');
 if(payload.folders!==undefined&&(!Array.isArray(payload.folders)||payload.folders.some(folder=>!folder.settings||Object.keys(folder.settings).some(key=>!allowed.has(key)))))throw Error('Invalid folder settings');
 if(Object.hasOwn(payload,'extensionData')){
  if(typeof hooks.validateExtensionData!=='function'||typeof hooks.applyExtensionData!=='function')throw Error('This archive contains unsupported extension data');
  hooks.validateExtensionData(payload.extensionData);
 }
}
async function apply(vscode,context,payload,hooks={}){
 validate(payload,context,hooks);const settings=vscode.workspace.getConfiguration('codingagent');
 for(const [key,scopes] of Object.entries(payload.settings))for(const [scope,target] of [['globalValue',vscode.ConfigurationTarget.Global],['workspaceValue',vscode.ConfigurationTarget.Workspace],['workspaceFolderValue',vscode.ConfigurationTarget.WorkspaceFolder]]){
  if(scope!=='globalValue'&&!vscode.workspace.workspaceFolders?.length){if(Object.hasOwn(scopes,scope))throw Error('Open the destination workspace before restoring workspace configuration');continue;}
  const current=scope==='workspaceFolderValue'?vscode.workspace.getConfiguration('codingagent',vscode.workspace.workspaceFolders[0].uri):settings;
  if(!Object.hasOwn(scopes,scope)&&current.inspect(key)?.[scope]===undefined)continue;
  await current.update(key,scopes[scope],target);
 }
 for(const [key,value] of Object.entries(payload.secrets))await context.secrets.store(key,value);
 for(const [key,value] of Object.entries(payload.globalState))await context.globalState.update(key,value);
 for(const [key,value] of Object.entries(payload.workspaceState))await context.workspaceState.update(key,value);
 for(const [index,folder] of (payload.folders||[]).entries()){
  const current=(vscode.workspace.workspaceFolders||[]).find(f=>f.name===folder.name)||vscode.workspace.workspaceFolders?.[index];
  if(!current){if(Object.keys(folder.settings).length)throw Error('Open the destination folders before restoring their settings');continue;}
  const scoped=vscode.workspace.getConfiguration('codingagent',current.uri);
  for(const key of settingKeys(context))if(Object.hasOwn(folder.settings,key)||scoped.inspect(key)?.workspaceFolderValue!==undefined)await scoped.update(key,folder.settings[key],vscode.ConfigurationTarget.WorkspaceFolder);
 }
 await context.globalState.update('configmanager-secret-keys',Object.keys(payload.secrets));
 if(Object.hasOwn(payload,'extensionData'))await hooks.applyExtensionData(payload.extensionData);
}
async function restore(vscode,context,payload,hooks={}){
 validate(payload,context,hooks);
 if(!vscode.workspace.workspaceFolders?.length&&Object.values(payload.settings).some(s=>Object.hasOwn(s,'workspaceValue')||Object.hasOwn(s,'workspaceFolderValue')))throw Error('Open the destination workspace before restoring workspace settings');
 if((payload.folders||[]).some((folder,index)=>Object.keys(folder.settings).length&&!vscode.workspace.workspaceFolders?.[index]))throw Error('Open destination folders before restoring folder settings');
 const before=await capture(vscode,context,Object.keys(payload.secrets),hooks);
 try{await apply(vscode,context,payload,hooks);}catch(error){try{await apply(vscode,context,before,hooks);for(const key of Object.keys(payload.secrets))if(!Object.hasOwn(before.secrets,key))await context.secrets.delete(key);for(const kind of ['globalState','workspaceState'])for(const key of Object.keys(payload[kind]))if(!Object.hasOwn(before[kind],key))await context[kind].update(key,undefined);}catch{}throw error;}
}
async function writePrivate(filename,value){const fd=await fs.open(filename,'wx',0o600);try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}}
function publicValue(value,key=''){
 if(typeof value==='string'){
  if(/api.?key|password|secret|credential|access.?token|^token$/i.test(key))return value?'<redacted>':'';
  try{const url=new URL(value);if(['http:','https:'].includes(url.protocol)&&(url.username||url.password||url.search)){url.username='';url.password='';url.search='';return url.toString()+' [credentials/query omitted]';}}catch{}
  return value;
 }
 if(Array.isArray(value))return value.map(v=>publicValue(v,key));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,publicValue(v,k)]));
 return value;
}
async function configure(vscode,context,values){
 const allowed=new Set(settingKeys(context));if(!values||typeof values!=='object'||Array.isArray(values)||Object.keys(values).some(k=>!allowed.has(k)))throw Error('Unknown RabbitHole setting');
 const before=[],settings=vscode.workspace.getConfiguration('codingagent');
 try{
  for(const [key,value] of Object.entries(values)){
   const inspected=settings.inspect(key);before.push([settings,key,inspected?.globalValue,vscode.ConfigurationTarget.Global]);await settings.update(key,value,vscode.ConfigurationTarget.Global);
   if(inspected?.workspaceValue!==undefined){before.push([settings,key,inspected.workspaceValue,vscode.ConfigurationTarget.Workspace]);await settings.update(key,value,vscode.ConfigurationTarget.Workspace);}
   for(const folder of vscode.workspace.workspaceFolders||[]){const scoped=vscode.workspace.getConfiguration('codingagent',folder.uri),current=scoped.inspect(key)?.workspaceFolderValue;if(current!==undefined){before.push([scoped,key,current,vscode.ConfigurationTarget.WorkspaceFolder]);await scoped.update(key,value,vscode.ConfigurationTarget.WorkspaceFolder);}}
  }
  const effective=vscode.workspace.getConfiguration('codingagent');for(const [key,value] of Object.entries(values))if(JSON.stringify(effective.get(key))!==JSON.stringify(value))throw Error('An effective setting did not match the requested value');
  return {settings:Object.fromEntries(Object.keys(values).map(key=>[key,publicValue(effective.get(key),key)])),allSettings:Object.fromEntries(settingKeys(context).map(key=>[key,publicValue(effective.get(key),key)]))};
 }catch(error){for(const [configuration,key,value,target] of before.reverse())await configuration.update(key,value,target).catch(()=>{});throw error;}
}
async function handleUri(vscode,context,uri,canApply,hooks={}){
 if(uri.path!=='/configmanager')return;
 const params=new URLSearchParams(uri.query),filename=params.get('request'),token=params.get('token');
 if(!filename||!token||token.length<32)return;
 const directory=path.dirname(filename);let trusted=false;
 try{
  const dir=await fs.lstat(directory),file=await fs.lstat(filename);
  if(!path.isAbsolute(filename)||path.basename(filename)!=='request.json'||!path.basename(directory).startsWith('tlal-configmanager-')||dir.isSymbolicLink()||file.isSymbolicLink()||!dir.isDirectory()||!file.isFile()||file.size>LIMIT||directory!==await fs.realpath(directory))return;
  if(process.platform!=='win32'&&(dir.uid!==process.getuid()||file.uid!==process.getuid()||(dir.mode&0o077)||(file.mode&0o077)))return;
  const request=JSON.parse(await fs.readFile(filename,'utf8'));
  if(request.version!==1||request.token!==token||!['export','import','configure','mcp-start'].includes(request.action))return;
  trusted=true;if(!canApply())throw Error('Stop the active agent before configuration exchange');
  let payload;if(request.action==='export')payload=await capture(vscode,context,request.secretKeys||[],hooks);else if(request.action==='configure')payload=await configure(vscode,context,request.payload.settings);else if(request.action==='mcp-start'){if(typeof hooks.startMcpServers!=='function')throw Error('Recipe MCP startup is unavailable');payload=await hooks.startMcpServers(request.payload);}else await restore(vscode,context,request.payload,hooks);
  await writePrivate(path.join(directory,'response.json'),{ok:true,token,payload});
 }catch{if(trusted)await writePrivate(path.join(directory,'response.json'),{ok:false,token}).catch(()=>{});}
}
function register(vscode,context,{canApply=()=>true,captureExtensionData,validateExtensionData,applyExtensionData,startMcpServers}={}){
 const hooks={captureExtensionData,validateExtensionData,applyExtensionData,startMcpServers};
 if(vscode.window.registerUriHandler)context.subscriptions.push(vscode.window.registerUriHandler({handleUri:uri=>handleUri(vscode,context,uri,canApply,hooks)}));
 // Register every newly saved origin, including keys no longer referenced by settings.
 if(context.secrets.onDidChange)context.subscriptions.push(context.secrets.onDidChange(async event=>{
  if(!validKey(event.key))return;const keys=new Set(context.globalState.get('configmanager-secret-keys',[]));keys.add(event.key);await context.globalState.update('configmanager-secret-keys',[...keys]);
 }));
}
module.exports={capture,restore,configure,publicValue,validate,handleUri,register,FORMAT};
