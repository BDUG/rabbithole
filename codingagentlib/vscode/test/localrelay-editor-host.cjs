'use strict';
// Real launcher + pinned model + isolated VS Code, with genuine renderer screenshots.
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os'),{spawn,spawnSync}=require('node:child_process'),vscode=require('vscode');
exports.run=async()=>{
 const extension=vscode.extensions.getExtension('bdug.rabbithole');assert.ok(extension);await extension.activate();
 const root=path.resolve(__dirname,'../../..'),temporary=await fs.mkdtemp(path.join(os.tmpdir(),'localrelay-editor-'));
 let child,browser;
 try{
  const home=path.join(temporary,'home');await fs.mkdir(home);
  const settings=vscode.workspace.getConfiguration('codingagent');
  await settings.update('transport','openai',vscode.ConfigurationTarget.Global);
  await settings.update('endpoint','https://previous-provider.example/v1/chat/completions',vscode.ConfigurationTarget.Global);
  await settings.update('purposeModels',{planning:{endpoint:'https://old-planner.example/v1/chat/completions',model:'old-model'}},vscode.ConfigurationTarget.Global);
  const beforePermissions={edits:settings.get('allowEdits'),commands:settings.get('allowCommands')};
  const modelCache=path.join(home,'.cache/huggingface');await fs.mkdir(modelCache,{recursive:true});await fs.symlink(path.join(process.env.LOCALRELAY_TEST_HF_HOME||path.join(os.homedir(),'.cache/huggingface'),'hub'),path.join(modelCache,'hub'),'dir');
  const reportFile=path.join(home,'.config/architex-relay/localrelayinference.json');
  const executable=path.resolve(vscode.env.appRoot,'../../bin/code');
  const environment={PATH:process.env.PATH,HOME:home,DISPLAY:process.env.DISPLAY,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS,HF_HOME:modelCache,
    OPENAI_API_KEY:'test-original-provider-key'};
  child=spawn(path.join(root,'localrelayinference.sh'),['--lighter-executable',process.env.LOCALRELAY_TEST_LIGHTER,
    '--workspace',process.env.CODINGAGENT_HOST_TEST_ROOT,'--vscode-user-dir',path.join(process.env.CODINGAGENT_HOST_TEST_PROFILE,'User'),
    '--code',executable,'--backup-no-browser','--backup-dir',path.join(temporary,'backups'),
    '--port','0','--max-input-tokens','128','--max-tokens','32','--test-prompt','What is two plus two? Answer briefly.'],
    {cwd:root,env:environment,stdio:['pipe','pipe','pipe']});
  let output='',errors='';child.stdout.on('data',c=>{output+=c;process.stdout.write(c);});child.stderr.on('data',c=>errors+=c);child.stdin.end('yes\nbefore-local-inference\n');
  const deadline=Date.now()+150000;while(!output.includes('Local LFM3 is ready.')){if(child.exitCode!==null)throw Error('Launcher exited: '+errors);if(Date.now()>deadline)throw Error('Launcher readiness timed out: '+errors);await new Promise(resolve=>setTimeout(resolve,100));}
  const report=JSON.parse(await fs.readFile(reportFile,'utf8'));assert.ok(report.inference.text.includes('4'));assert.equal(path.basename(report.backupArchive),'before-local-inference.zip');
  assert.ok(output.includes('Backup name'));assert.ok(!output.includes('test-original-provider-key'));
  const check=spawnSync('python3',['-c',"import sys,json;from scripts.configmanager import read_archive;m,p=read_archive(sys.argv[1]);d=json.loads(p['editor.json']);assert d['settings']['transport']['globalValue']=='openai';assert d['settings']['purposeModels']['globalValue']['planning']['model']=='old-model';assert json.loads(p['environment.json'])['OPENAI_API_KEY']=='test-original-provider-key';print('Backup precedes adaptation')",report.backupArchive],{cwd:root,encoding:'utf8'});
  assert.equal(check.status,0,check.stderr);
  const applied=vscode.workspace.getConfiguration('codingagent');for(const [key,value] of Object.entries(report.vscode.adapted))assert.deepEqual(applied.get(key),value,key);
  assert.deepEqual({edits:applied.get('allowEdits'),commands:applied.get('allowCommands')},beforePermissions);
  const assets=process.env.LOCALRELAY_SCREENSHOT_DIR;
  if(assets){
   await fs.mkdir(assets,{recursive:true});
   const {chromium}=require(process.env.LOCALRELAY_PLAYWRIGHT_MODULE||'playwright-core');browser=await chromium.connectOverCDP('http://127.0.0.1:'+process.env.CODINGAGENT_HOST_TEST_DEBUG_PORT);
   const page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith('vscode-file://'));assert.ok(page,'VS Code renderer unavailable');
   await page.setViewportSize({width:1600,height:1200});
   for(const [key,value] of [['workbench.colorTheme','Default Dark Modern'],['editor.fontSize',15],['editor.minimap.enabled',false],['editor.wordWrap','off'],['editor.scrollBeyondLastLine',true]])await vscode.workspace.getConfiguration().update(key,value,vscode.ConfigurationTarget.Global);
   await vscode.commands.executeCommand('workbench.action.closePanel');await vscode.commands.executeCommand('notifications.clearAll').catch(()=>{});
   await vscode.commands.executeCommand('workbench.action.closeSidebar').catch(()=>{});
   const shots=[];
   async function photograph(filename,prefix){
    const document=await vscode.workspace.openTextDocument(filename),editor=await vscode.window.showTextDocument(document,{preview:false});
    const covered=new Set();let sequence=0;
    for(let start=0;start<document.lineCount;){
     editor.revealRange(new vscode.Range(start,0,start,0),vscode.TextEditorRevealType.AtTop);await new Promise(resolve=>setTimeout(resolve,300));
     const ranges=editor.visibleRanges;assert.ok(ranges.length);const first=ranges[0].start.line,last=Math.min(document.lineCount-1,ranges.at(-1).end.line);
     if(last<start)throw Error('Renderer did not reveal configuration range');
     for(let line=first;line<=last;line++)covered.add(line);
     const image=prefix+'-'+String(++sequence).padStart(2,'0')+'.png';await page.screenshot({path:path.join(assets,image)});
     shots.push({image,file:path.basename(filename),firstLine:first+1,lastLine:last+1});start=last+1;
    }
    assert.equal(covered.size,document.lineCount,'Every configuration line must be photographed');
   }
   await photograph(path.join(process.env.CODINGAGENT_HOST_TEST_PROFILE,'User/settings.json'),'adapted-settings');
   const launchDocument=path.join(temporary,'relay-and-model-configuration.json');
   await fs.writeFile(launchDocument,JSON.stringify({relay:report.relay,model:report.model,routes:report.routes,
    lighterExecutable:report.lighterExecutable,backupArchive:report.backupArchive,launcher:report.launcher},null,2)+'\n');
   await photograph(launchDocument,'relay-and-model');
   const allDocument=path.join(temporary,'all-effective-rabbithole-parameters.json');
   await fs.writeFile(allDocument,JSON.stringify(Object.fromEntries(Object.entries(report.vscode.effective.allSettings).map(([key,value])=>['codingagent.'+key,value])),null,2)+'\n');
   await photograph(allDocument,'all-editor-parameters');
   await fs.writeFile(path.join(assets,'evidence.json'),JSON.stringify({vscode:vscode.version,model:report.model,origin:report.relay.origin,
    settings:report.vscode.adapted,allEditorParameters:Object.keys(report.vscode.effective.allSettings),launcherParameters:Object.keys(report.launcher),
    shots,answer:report.inference.text,scope:'Actual VS Code renderer, disposable profile, actual native pinned LFM3 inference; no live credentials'},null,2)+'\n');
   await browser.close();browser=null;
  }
  const pid=report.relay.pid;child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));child=null;
  assert.throws(()=>process.kill(pid,0));
  await fs.writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify({passed:true,vscode:vscode.version,
   checks:['interactive-backup-choice','named-ZIP-before-changes','actual-LFM3-relay-inference','effective-editor-settings','permissions-preserved','owned-shutdown',...(assets?['actual-renderer-screenshots-all-lines']:[])],answer:report.inference.text}));
 }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}await browser?.close();await fs.rm(temporary,{recursive:true,force:true});}
};
