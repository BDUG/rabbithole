'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const IGNORED=new Set(['.git','.codingagentlib-rust','.suite-agent','.suite-wormhole','node_modules','target','dist','build','.venv','venv','__pycache__']);
const MAX_FILE_BYTES=10_000_000;

function snapshotsRoot(workspaceRoot){return path.join(workspaceRoot,'.codingagentlib-rust','snapshots');}

function safeId(id){
 if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{4,80}$/.test(id))throw Error('Invalid snapshot ID');
 return id;
}

function safeRelative(root,rel){
 if(typeof rel!=='string'||!rel||rel.includes('\0')||rel.includes('\\')||path.isAbsolute(rel))throw Error('Invalid snapshot file path');
 const parts=rel.split('/');
 if(parts.some(p=>!p||p==='.'||p==='..'||IGNORED.has(p)))throw Error('Invalid snapshot file path');
 const target=path.resolve(root,rel),check=path.relative(root,target);
 if(!check||check.startsWith('..')||path.isAbsolute(check))throw Error('Snapshot path escapes workspace');
 return target;
}

async function assertRegularPath(root,rel){
 const target=safeRelative(root,rel),parts=rel.split('/');let current=root;
 for(let i=0;i<parts.length;i++){
  current=path.join(current,parts[i]);let stat;
  try{stat=await fs.lstat(current);}catch(error){if(error.code==='ENOENT')return target;throw error;}
  if(stat.isSymbolicLink()||(i<parts.length-1?!stat.isDirectory():!stat.isFile()))throw Error('Snapshot path crosses a symlink or non-regular file: '+rel);
 }
 return target;
}

async function ensureDirectoryPath(root,parts){
 let current=root;
 for(const part of parts){
  current=path.join(current,part);
  try{
   const stat=await fs.lstat(current);
   if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Snapshot storage path crosses a symlink or non-directory.');
  }catch(error){
   if(error.code!=='ENOENT')throw error;
   await fs.mkdir(current,{mode:0o700});
   await fs.chmod(current,0o700);
  }
 }
 return current;
}

async function assertDirectoryPath(root,parts){
 let current=root;
 for(const part of parts){
  current=path.join(current,part);
  const stat=await fs.lstat(current);
  if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Snapshot storage path crosses a symlink or non-directory.');
 }
 return current;
}

async function collectFiles(root,dir=root,prefix='',out=[]){
 const entries=await fs.readdir(dir,{withFileTypes:true});
 entries.sort((a,b)=>a.name.localeCompare(b.name));
 for(const entry of entries){
  if(entry.isSymbolicLink()||IGNORED.has(entry.name))continue;
  const rel=prefix?prefix+'/'+entry.name:entry.name,full=path.join(dir,entry.name);
  if(entry.isDirectory()){await collectFiles(root,full,rel,out);continue;}
  if(!entry.isFile())continue;
  const stat=await fs.stat(full);
  if(stat.size>MAX_FILE_BYTES)continue;
  out.push(rel);
 }
 return out;
}

async function createSnapshot(workspaceRoot,{label='Snapshot',sessionId=''}={}){
 const id=Date.now().toString(36)+'-'+crypto.randomBytes(4).toString('hex');
 const dir=path.join(snapshotsRoot(workspaceRoot),id),filesDir=path.join(dir,'files');
 await ensureDirectoryPath(workspaceRoot,['.codingagentlib-rust','snapshots',id,'files']);
 const rels=await collectFiles(workspaceRoot),files=[];
 for(const rel of rels){
  const src=path.join(workspaceRoot,rel),bytes=await fs.readFile(src);
  const stat=await fs.stat(src);
  const sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  const dest=path.join(filesDir,rel);
  const relParent=path.relative(filesDir,path.dirname(dest));
  if(relParent)await ensureDirectoryPath(filesDir,relParent.split(path.sep));
  await fs.writeFile(dest,bytes,{mode:0o600});await fs.chmod(dest,0o600);
  files.push({path:rel,sha256,size:bytes.length,mode:stat.mode&0o777});
 }
 const manifest={id,label:String(label||'Snapshot').slice(0,120),sessionId:String(sessionId||''),createdAt:new Date().toISOString(),fileCount:files.length,files};
 await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2),{encoding:'utf8',mode:0o600});
 await fs.chmod(path.join(dir,'manifest.json'),0o600);
 return manifest;
}

async function cloneSnapshot(workspaceRoot,id,{label='Snapshot',sessionId=''}={}){
 const {payloads}=await readSnapshot(workspaceRoot,id);
 const clonedId=Date.now().toString(36)+'-'+crypto.randomBytes(4).toString('hex');
 const dir=path.join(snapshotsRoot(workspaceRoot),clonedId),filesDir=path.join(dir,'files'),files=[];
 await ensureDirectoryPath(workspaceRoot,['.codingagentlib-rust','snapshots',clonedId,'files']);
 for(const item of payloads){
  const dest=path.join(filesDir,item.path),parent=path.relative(filesDir,path.dirname(dest));
  if(parent)await ensureDirectoryPath(filesDir,parent.split(path.sep));
  await fs.writeFile(dest,item.bytes,{mode:item.mode});await fs.chmod(dest,item.mode);
  files.push({path:item.path,sha256:item.sha256,size:item.bytes.length,mode:item.mode});
 }
 const manifest={id:clonedId,label:String(label||'Snapshot').slice(0,120),sessionId:String(sessionId||''),createdAt:new Date().toISOString(),fileCount:files.length,files};
 const manifestFile=path.join(dir,'manifest.json');
 await fs.writeFile(manifestFile,JSON.stringify(manifest,null,2),{encoding:'utf8',mode:0o600});await fs.chmod(manifestFile,0o600);
 return manifest;
}

async function listSnapshots(workspaceRoot){
 const root=snapshotsRoot(workspaceRoot);
 let entries;
 try{entries=await fs.readdir(root,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
 const items=[];
 for(const entry of entries){
  if(!entry.isDirectory()||entry.isSymbolicLink())continue;
  try{
   const raw=await fs.readFile(path.join(root,entry.name,'manifest.json'),'utf8');
   const m=JSON.parse(raw);
   if(m&&typeof m.id==='string'&&Array.isArray(m.files))items.push({id:m.id,label:m.label||'Snapshot',sessionId:m.sessionId||'',createdAt:m.createdAt||'',fileCount:m.files.length});
  }catch{}
 }
 items.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
 return items;
}

async function readSnapshot(workspaceRoot,id){
 const validId=safeId(id),dir=path.join(snapshotsRoot(workspaceRoot),validId),filesDir=path.join(dir,'files');
 await assertDirectoryPath(workspaceRoot,['.codingagentlib-rust','snapshots',validId,'files']);
 const manifestFile=path.join(dir,'manifest.json'),manifestStat=await fs.lstat(manifestFile);
 if(!manifestStat.isFile()||manifestStat.isSymbolicLink()||manifestStat.size>16*1024*1024)throw Error('Snapshot manifest must be a bounded regular file');
 const manifest=JSON.parse(await fs.readFile(manifestFile,'utf8'));
 if(!Array.isArray(manifest?.files))throw Error('Corrupt snapshot manifest');
 const expected=new Set(),payloads=[];let totalBytes=0;
 for(const f of manifest.files){
  safeRelative(workspaceRoot,f.path);if(expected.has(f.path))throw Error('Duplicate path in snapshot manifest');expected.add(f.path);
  if(!Number.isSafeInteger(f.size)||f.size<0||f.size>MAX_FILE_BYTES||!Number.isInteger(f.mode??0o600)||(f.mode??0o600)<0||(f.mode??0o600)>0o777||!/^[a-f0-9]{64}$/.test(f.sha256||''))throw Error('Invalid snapshot file metadata for '+f.path);
  const src=await assertRegularPath(filesDir,f.path);
  const bytes=await fs.readFile(src);
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==f.sha256)throw Error('Snapshot integrity check failed for '+f.path);
  if(bytes.length!==f.size)throw Error('Snapshot length check failed for '+f.path);
  totalBytes+=bytes.length;payloads.push({path:f.path,bytes,mode:f.mode??0o600,sha256:f.sha256});
 }
 return {manifest,payloads,paths:expected,totalBytes};
}

async function restoreSnapshot(workspaceRoot,id){
 const {manifest,payloads,paths:expected}=await readSnapshot(workspaceRoot,id);
 const current=await collectFiles(workspaceRoot);
 for(const rel of current){
  if(!expected.has(rel))await fs.rm(await assertRegularPath(workspaceRoot,rel),{force:true});
 }
 for(const {path:rel,bytes,mode}of payloads){
  const dest=await assertRegularPath(workspaceRoot,rel);
  await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
  await fs.writeFile(dest,bytes,{mode});await fs.chmod(dest,mode);
 }
 return manifest;
}

async function deleteSnapshot(workspaceRoot,id){
 const validId=safeId(id);
 await assertDirectoryPath(workspaceRoot,['.codingagentlib-rust','snapshots']);
 const target=path.join(snapshotsRoot(workspaceRoot),validId);
 try{const stat=await fs.lstat(target);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Snapshot target must be a regular directory.');}
 catch(error){if(error.code!=='ENOENT')throw error;}
 await fs.rm(target,{recursive:true,force:true});
}

module.exports={createSnapshot,cloneSnapshot,listSnapshots,listWorkspaceFiles:root=>collectFiles(root),readSnapshot,restoreSnapshot,deleteSnapshot,assertRegularPath};
