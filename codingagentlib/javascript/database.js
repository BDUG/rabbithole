/* SuiteDB client: browser script or CommonJS; host supplies network authorization. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.SuiteDatabase=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  class DatabaseClient {
    constructor({namespace,transport,endpoint='/api/database',fetch:fetcher=globalThis.fetch}={}){
      if(typeof namespace!=='string'||!namespace||namespace.length>256||namespace.includes('\0'))throw new TypeError('Explicit namespace required');
      this.namespace=namespace;
      this.transport=transport|| (async command=>{
        const response=await fetcher(endpoint,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Architex-Request':'1'},body:JSON.stringify(command)});
        const result=await response.json();
        if(!response.ok){const error=new Error(result.error||'Database request failed');error.status=response.status;throw error;}
        return result;
      });
    }
    command(op,args={}){
      if(!args||typeof args!=='object'||Array.isArray(args))throw new TypeError('Expected argument object');
      return this.transport({...args,op,namespace:this.namespace});
    }
    get(id){return this.command('get',{id});}
    put(id,properties={},options={}){return this.command('put',{...options,id,properties});}
    delete(id,expectedRevision){return this.command('delete',{id,...(expectedRevision===undefined?{}:{expectedRevision})});}
    search(vector,limit=10){return this.command('search',{vector,limit});}
    link(source,target,label,properties={}){return this.command('link',{source,target,label,properties});}
    edges(options={}){return this.command('edges',options);}
    unlink(source,target,label){return this.command('unlink',{source,target,label});}
    traverse(id,options={}){return this.command('traverse',{...options,id});}
  }
  return {DatabaseClient};
});
