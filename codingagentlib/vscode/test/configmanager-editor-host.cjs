'use strict';
// Actual isolated editor SecretStorage + configmanager.sh ZIP roundtrip.
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os'),{spawn}=require('node:child_process'),vscode=require('vscode');
exports.run=async()=>{
 const extension=vscode.extensions.getExtension('bdug.rabbithole');assert.ok(extension);
 const Config=require(path.join(extension.extensionPath,'src/configmanager.cjs'));let context;
 const original=Config.register;Config.register=function(v,c,options){context=c;return original(v,c,options);};
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'configmanager-editor-'));
 try{
  await extension.activate();assert.ok(context);
  const key='providerKey:https://configmanager.test',orphan='providerKey:https://old-configmanager.test';
  await context.secrets.store(key,'test-editor-key');await context.secrets.store(orphan,'test-orphan-key');
  await context.workspaceState.update('configmanager-fixture',{mode:'plan'});
  const settings=vscode.workspace.getConfiguration('codingagent');
  await settings.update('endpoint','https://configmanager.test/v1/chat/completions',vscode.ConfigurationTarget.Global);
  await settings.update('maxSteps',12,vscode.ConfigurationTarget.Global);
  const home=path.join(temporary,'home');await fs.mkdir(home);
  const root=path.resolve(__dirname,'../../..'),archive=path.join(temporary,'settings.config.zip');
  async function cli(action){
   const environment={PATH:process.env.PATH,HOME:home,DISPLAY:process.env.DISPLAY,
    XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS};
   const executable=path.resolve(vscode.env.appRoot,'../../bin/code');
   const child=spawn(path.join(root,'configmanager.sh'),[action,archive,'--root',process.env.CODINGAGENT_HOST_TEST_ROOT,'--home',home,
    '--vscode','--vscode-user-dir',path.join(process.env.CODINGAGENT_HOST_TEST_PROFILE,'User'),'--code',executable,
    '--bridge-timeout','40',...(action==='restore'?['--overwrite']:[])],{cwd:root,env:environment,stdio:['ignore','pipe','pipe']});
   let output='',error='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>error+=c);
   const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
   assert.equal(status,0,error);assert.ok(!output.includes('test-editor-key'));return output;
  }
  await cli('collect');
  await context.secrets.store(key,'changed');await context.secrets.delete(orphan);
  await context.workspaceState.update('configmanager-fixture',{mode:'changed'});
  await settings.update('maxSteps',75,vscode.ConfigurationTarget.Global);
  await cli('restore');
  assert.equal(await context.secrets.get(key),'test-editor-key');assert.equal(await context.secrets.get(orphan),'test-orphan-key');
  assert.equal(vscode.workspace.getConfiguration('codingagent').get('maxSteps'),12);
  assert.deepEqual(context.workspaceState.get('configmanager-fixture'),{mode:'plan'});
  await fs.writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify({passed:true,vscode:vscode.version,
   checks:['actual-URI-bridge','shell-ZIP-roundtrip','SecretStorage-portability','orphan-key-discovery','global-settings','workspace-memento','no-key-logs'],scope:'Disposable editor profile and fixture keys only'}));
 }finally{Config.register=original;await fs.rm(temporary,{recursive:true,force:true});}
};
