'use strict';
// Keep configuration coverage in the normal repository verification gate.
const {spawnSync}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const testModules=['scripts.test_configmanager','scripts.test_configrabbithole','scripts.test_rabbithole_config_backend'];
// The local inference launcher fixture executes a POSIX fake model binary.
if(process.platform!=='win32')testModules.splice(1,0,'scripts.test_localrelayinference');
const python=process.env.PYTHON||(process.platform==='win32'?'python':'python3');
for(const args of [['scripts/configmanager.py','check-inventory'],['-m','unittest',...testModules]]){
 const result=spawnSync(python,args,{cwd:root,stdio:'inherit',env:{...process.env,PYTHONPATH:[path.join(root,'scripts'),process.env.PYTHONPATH].filter(Boolean).join(path.delimiter)}});
 if(result.error)throw result.error;
 if(result.status!==0)process.exit(result.status||1);
}
