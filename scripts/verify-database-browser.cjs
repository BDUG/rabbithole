'use strict';
// Real browser/service roundtrip for every app in the live registry.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {spawn}=require('node:child_process');
const {chromium}=(()=>{try{return require('playwright');}catch{return require('playwright-core');}})();
const root=path.resolve(__dirname,'..');
(async()=>{
  const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'suitedb-browser-'));
  let browser,server;
  const results=[];
  try{
    const args=['-u','-m','server','--bind','127.0.0.1','--port','0','--config',path.join(temporary,'relay.json'),
      '--server-config',path.join(temporary,'server.json'),'--search-config',path.join(temporary,'search.json'),
      '--skills-db',path.join(temporary,'skills.sqlite3'),'--projects-root',path.join(temporary,'projects'),'--disable-agent','--skills-offline'];
    server=spawn(process.env.PYTHON||'python3',args,{cwd:root,stdio:['ignore','pipe','pipe']});
    let logs='';server.stderr.on('data',chunk=>logs+=chunk);
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Suite startup timed out: '+logs)),15000);
      server.stdout.on('data',chunk=>{logs+=chunk;const match=logs.match(/listening on 127\.0\.0\.1:(\d+)/);if(match){clearTimeout(timer);resolve(Number(match[1]));}});
      server.once('error',reject);server.once('exit',code=>reject(Error('Suite exited '+code+': '+logs)));
    });
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
    const registry={window:{}};vm.runInNewContext(await fs.readFile(path.join(root,'shared-suite/apps.js'),'utf8'),registry);
    for(const app of registry.window.SuiteApps){
      const page=await browser.newPage();
      try{
        await page.goto('http://127.0.0.1:'+port+'/'+app.id+'/',{waitUntil:'domcontentloaded'});
        await page.waitForFunction(()=>typeof window.SuiteDatabase?.DatabaseClient==='function');
        await page.evaluate(async id=>{
          const db=new SuiteDatabase.DatabaseClient({namespace:'browser:'+id});
          await db.put('a',{text:'browser vector'},{vector:[1,0],expectedRevision:0});
          await db.put('b',{text:'browser graph'},{vector:[0,1],expectedRevision:0});
          await db.link('a','b','uses',{weight:2});
          if((await db.edges({source:'a'})).edges[0].properties.weight!==2)throw Error('Edge properties missing');
          if((await db.search([1,0])).matches[0].id!=='a')throw Error('Vector rank mismatch');
          if(JSON.stringify((await db.traverse('a')).ids)!=='["a","b"]')throw Error('Graph traversal mismatch');
          let conflict=false;
          try{await db.put('a',{}, {expectedRevision:0});}catch(error){conflict=error.status===409;}
          if(!conflict)throw Error('Missing revision conflict');
          if(!(await db.unlink('a','b','uses')).unlinked)throw Error('Relationship removal failed');
          if((await db.edges({source:'a'})).edges.length)throw Error('Removed edge still present');
        },app.id);
        results.push({app:app.id,passed:true});
      }catch(error){results.push({app:app.id,passed:false,error:error.message});}
      finally{await page.close();}
    }
    const report={apps:results.length,failed:results.filter(x=>!x.passed).length,results,
      scope:'Actual app entry client loading and HTTP vector/graph/revision operations; no full app rendering or native-document fidelity claim'};
    const index=process.argv.indexOf('--report');
    if(index>=0)await fs.writeFile(process.argv[index+1],JSON.stringify(report,null,2));
    console.log(JSON.stringify(report));
    if(report.failed)process.exitCode=1;
  }finally{
    await browser?.close();
    if(server){server.kill('SIGTERM');await new Promise(resolve=>{if(server.exitCode!==null)resolve();else server.once('exit',resolve);});}
    await fs.rm(temporary,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
