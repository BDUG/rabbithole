/* Origin-local storage bridge for the explicitly launched configmanager.sh. */
(function(root){'use strict';
 async function pack(v,seen=new Set()){
  if(v===undefined)return ['undefined'];
  if(typeof v==='bigint')return ['bigint',String(v)];
  if(typeof v==='number'&&(!Number.isFinite(v)||Object.is(v,-0)))return ['number',Object.is(v,-0)?'-0':String(v)];
  if(v===null||typeof v!=='object')return ['scalar',v];
  if(seen.has(v))throw Error('Cyclic storage values are unsupported');
  seen.add(v);try{
   if(v instanceof File)return ['file',v.name,v.type,v.lastModified,await pack(await v.arrayBuffer(),seen)];
   if(v instanceof Blob)return ['blob',v.type,await pack(await v.arrayBuffer(),seen)];
   if(v instanceof ArrayBuffer)return ['buffer',Array.from(new Uint8Array(v))];
   if(ArrayBuffer.isView(v))return ['view',v.constructor.name,await pack(v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength),seen)];
   if(v instanceof Date)return ['date',v.toISOString()];
   if(v instanceof RegExp)return ['regexp',v.source,v.flags];
   if(v instanceof Map)return ['map',await Promise.all([...v].map(async([k,val])=>[await pack(k,new Set(seen)),await pack(val,new Set(seen))]))];
   if(v instanceof Set)return ['set',await Promise.all([...v].map(val=>pack(val,new Set(seen))))];
   if(Array.isArray(v))return ['array',await Promise.all(v.map(val=>pack(val,new Set(seen))))];
   if(!Array.isArray(v)&&![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw Error('Unsupported browser storage type');
   return ['object',await Promise.all(Object.keys(v).map(async key=>[key,await pack(v[key],new Set(seen))]))];
  }finally{seen.delete(v);}
 }
 function unpack(v){
  if(!Array.isArray(v))throw Error('Invalid typed storage value');
  switch(v[0]){
   case 'undefined':return undefined;case 'scalar':return v[1];case 'bigint':return BigInt(v[1]);
   case 'date':return new Date(v[1]);case 'buffer':return new Uint8Array(v[1]).buffer;
   case 'number':return v[1]==='-0'?-0:Number(v[1]);case 'regexp':return new RegExp(v[1],v[2]);
   case 'blob':return new Blob([unpack(v[2])],{type:v[1]});
   case 'file':return new File([unpack(v[4])],v[1],{type:v[2],lastModified:v[3]});
   case 'view':{const names={Uint8Array,Uint8ClampedArray,Uint16Array,Uint32Array,Int8Array,Int16Array,Int32Array,Float32Array,Float64Array,DataView,BigInt64Array,BigUint64Array};if(!Object.hasOwn(names,v[1]))throw Error('Unknown storage type');return new names[v[1]](unpack(v[2]));}
   case 'map':return new Map(v[1].map(([k,val])=>[unpack(k),unpack(val)]));
   case 'set':return new Set(v[1].map(unpack));case 'array':return v[1].map(unpack);
   case 'object':return Object.fromEntries(v[1].map(([key,val])=>[key,unpack(val)]));
   default:throw Error('Unknown storage encoding');
  }
 }
 const open=(name,version,upgrade)=>new Promise((resolve,reject)=>{let canceled=false;const r=indexedDB.open(name,version);r.onsuccess=()=>{if(canceled)r.result.close();else resolve(r.result);};r.onerror=()=>reject(r.error);r.onblocked=()=>{canceled=true;const error=Error('Close other app tabs before restoring database schema');error.blocked=true;reject(error);};r.onupgradeneeded=()=>{if(canceled){r.transaction.abort();return;}try{upgrade?.(r.result);}catch(error){r.transaction.abort();reject(error);}};});
 const done=tx=>new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Storage transaction aborted'));});
 async function capture(){
  if(!indexedDB.databases)throw Error('Browser cannot enumerate IndexedDB; use a current browser');
  const databases=[];
  for(const info of await indexedDB.databases()){
   if(typeof info.name!=='string')continue;
   const db=await open(info.name,info.version);try{
    const stores=[];
    for(const name of db.objectStoreNames){
     const tx=db.transaction(name,'readonly'),store=tx.objectStore(name),records=[],finished=done(tx);
     const schema={name,keyPath:store.keyPath,autoIncrement:store.autoIncrement,indexes:[...store.indexNames].map(name=>{const i=store.index(name);return {name,keyPath:i.keyPath,unique:i.unique,multiEntry:i.multiEntry};})};
     await new Promise((resolve,reject)=>{const r=store.openCursor();r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c)return resolve();records.push([c.key,c.value]);c.continue();};});
     await finished;stores.push({...schema,records:await Promise.all(records.map(async([key,value])=>[await pack(key),await pack(value)]))});
    }
    databases.push({name:db.name,version:db.version,stores});
   }finally{db.close();}
  }
  return {format:'tlal-browser-settings/v1',localStorage:Object.fromEntries(Object.keys(localStorage).map(key=>[key,localStorage.getItem(key)])),databases};
 }
 function validate(payload){
  if(payload?.format!=='tlal-browser-settings/v1'||!payload.localStorage||!Array.isArray(payload.databases)||Object.values(payload.localStorage).some(v=>typeof v!=='string'))throw Error('Invalid browser configuration');
  const names=new Set();
  for(const db of payload.databases){if(typeof db.name!=='string'||names.has(db.name)||!Number.isSafeInteger(db.version)||db.version<1||!Array.isArray(db.stores))throw Error('Invalid database');names.add(db.name);const stores=new Set();for(const store of db.stores){if(typeof store.name!=='string'||stores.has(store.name)||!Array.isArray(store.indexes)||!Array.isArray(store.records))throw Error('Invalid store');stores.add(store.name);const keyPath=value=>value===null||typeof value==='string'||Array.isArray(value)&&value.length>0&&value.every(part=>typeof part==='string');if(!keyPath(store.keyPath)||typeof store.autoIncrement!=='boolean'||store.autoIncrement&&Array.isArray(store.keyPath))throw Error('Invalid store key path');const indexes=new Set();for(const index of store.indexes){if(typeof index.name!=='string'||indexes.has(index.name)||index.keyPath===null||!keyPath(index.keyPath)||typeof index.unique!=='boolean'||typeof index.multiEntry!=='boolean'||index.multiEntry&&Array.isArray(index.keyPath))throw Error('Invalid index');indexes.add(index.name);}for(const record of store.records){if(!Array.isArray(record)||record.length!==2)throw Error('Invalid record');const key=unpack(record[0]);indexedDB.cmp(key,key);unpack(record[1]);}}}
 }
 async function apply(payload,onDatabaseApplied,replaceMissing=true,clearMissingNames=new Set()){
  validate(payload);
  const archivedDatabases=new Set(payload.databases.map(item=>item.name));
  for(const item of payload.databases){
   const existing=(await indexedDB.databases()).find(db=>db.name===item.name);
   const create=db=>{for(const name of [...db.objectStoreNames])db.deleteObjectStore(name);for(const store of item.stores){const created=db.createObjectStore(store.name,{keyPath:store.keyPath,autoIncrement:store.autoIncrement});for(const i of store.indexes)created.createIndex(i.name,i.keyPath,{unique:i.unique,multiEntry:i.multiEntry});}};
   let db;try{db=await open(item.name,existing?.version||item.version,existing?undefined:create);}catch(error){if(error.blocked)error.databaseName=item.name;throw error;}
   const signature=stores=>JSON.stringify(stores.map(s=>({name:s.name,keyPath:s.keyPath,autoIncrement:s.autoIncrement,indexes:s.indexes})).sort((a,b)=>a.name.localeCompare(b.name)));
   const current=[];for(const name of db.objectStoreNames){const store=db.transaction(name).objectStore(name);current.push({name,keyPath:store.keyPath,autoIncrement:store.autoIncrement,indexes:[...store.indexNames].map(name=>{const i=store.index(name);return {name,keyPath:i.keyPath,unique:i.unique,multiEntry:i.multiEntry};})});}
   if(signature(current)!==signature(item.stores)||db.version<item.version){const version=Math.max(db.version+1,item.version);db.close();db=await open(item.name,version,create);}
   // Opening may have completed a schema upgrade/create before record writes
   // begin. Record the database now so a later transaction failure can restore
   // its prior schema and contents. A blocked upgrade above leaves it untouched.
   onDatabaseApplied?.(item.name);
   // Clear/repopulate in one transaction. Never queue deleteDatabase: a blocked
   // deletion cannot be canceled and could erase data after a reported failure.
   try{if(item.stores.length){const tx=db.transaction(item.stores.map(s=>s.name),'readwrite'),finished=done(tx);try{for(const spec of item.stores){const store=tx.objectStore(spec.name);store.clear();for(const [key,value] of spec.records){if(spec.keyPath===null)store.put(unpack(value),unpack(key));else store.put(unpack(value));}}}catch(error){tx.abort();await finished.catch(()=>{});throw error;}await finished;}}finally{db.close();}
  }
  // Keep database objects that are absent from the archive, but clear their
  // records so restored state matches the captured origin without issuing an
  // un-cancelable deleteDatabase request that could finish after an error.
  if(!indexedDB.databases)throw Error('Browser cannot enumerate IndexedDB; use a current browser');
  for(const info of await indexedDB.databases()){
   if(typeof info.name!=='string'||archivedDatabases.has(info.name)
      ||(!replaceMissing&&!clearMissingNames.has(info.name)))continue;
   const db=await open(info.name,info.version);
   try{
    const names=[...db.objectStoreNames];
    if(names.length){
     onDatabaseApplied?.(db.name);
     const tx=db.transaction(names,'readwrite'),finished=done(tx);
     for(const name of names)tx.objectStore(name).clear();
     await finished;
    }
   }finally{db.close();}
  }
  // The archive is a snapshot of this origin, so keys absent from it are stale.
  localStorage.clear();
  for(const [key,value] of Object.entries(payload.localStorage))localStorage.setItem(key,value);
 }
 async function restore(payload){validate(payload);const before=await capture(),changed=new Set();try{await apply(payload,name=>changed.add(name));return before;}catch(error){const rollback=error.blocked?{...before,databases:before.databases.filter(item=>changed.has(item.name))}:before;try{await apply(rollback,name=>changed.add(name),false,changed);}catch{}throw error;}}
 root.SuiteConfigManager={capture,restore,pack,unpack};
 async function exchange() {
  const params = new URLSearchParams(location.hash.slice(1));
  const callback = params.get('callback');
  const token = params.get('token');
  if (!callback) {
   const status = document.getElementById('status');
   status.dataset.state = 'error';
   status.textContent =
    'No configuration exchange was requested. Open this page from configmanager.sh; no browser data has been changed.';
   return;
  }

  history.replaceState(null, '', location.pathname);
  const url = new URL(callback);
  if (
   url.protocol !== 'http:' ||
   url.hostname !== '127.0.0.1' ||
   url.pathname !== '/exchange' ||
   url.username ||
   url.password ||
   url.search ||
   url.hash ||
   !token ||
   token.length < 32
  ) {
   throw Error('Invalid local manager capability');
  }

  const headers = {
   Authorization: 'Bearer ' + token,
   'Content-Type': 'application/json',
  };
  const options = { headers, credentials: 'omit', redirect: 'error' };
  let rollback;
  try {
   let response;
   try {
    response = await fetch(callback, options);
   } catch {
    throw Error(
     'Could not reach the local configuration bridge. Keep configmanager.sh running and allow this browser to access the local network.',
    );
   }
   if (!response.ok)
    throw Error('Local manager rejected this browser origin');

   const request = await response.json();
   let payload;
   if (request.action === 'export') {
    payload = await capture();
   } else if (request.action === 'import') {
    rollback = await restore(request.payload);
   } else if (request.action === 'replace') {
    rollback = await restore(request.payload);
    payload = rollback;
   } else {
    throw Error('Unknown configuration operation');
   }

   let saved;
   try {
    saved = await fetch(callback, {
     ...options,
     method: 'POST',
     body: JSON.stringify({ ok: true, payload }),
    });
   } catch {
    throw Error('Could not confirm the browser configuration exchange.');
   }
   if (!saved.ok)
    throw Error('Local manager did not accept the exchange');

   const status = document.getElementById('status');
   status.dataset.state = 'success';
   status.textContent =
    request.action === 'export'
     ? 'Browser configuration collected. You can close this tab.'
     : 'Browser configuration restored. Reload the app tabs.';
  } catch (error) {
   let failure = error;
   if (rollback) {
    // The CLI marks this origin changed only after its acknowledgement arrives.
    // Roll back here when a failed acknowledgement means the CLI cannot do it.
    try {
     await restore(rollback);
    } catch (rollbackError) {
     failure = Error(
      (error?.message || String(error)) +
       ' The browser rollback also failed: ' +
       (rollbackError?.message || String(rollbackError)),
     );
    }
   }
   await fetch(callback, {
    ...options,
    method: 'POST',
    body: JSON.stringify({ ok: false }),
   }).catch(() => {});
   throw failure;
  }
 }
 exchange().catch((error) => {
  const message = error?.message || String(error);
  const status = document.getElementById('status');
  status.dataset.state = 'error';
  status.textContent =
   'Configuration exchange failed: ' +
   message +
   '. Close other app tabs for restore, inspect the CLI result and retry.';
 });
})(window);
