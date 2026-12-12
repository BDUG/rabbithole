'use strict';
// Keep configuration coverage in the normal repository verification gate.
const {spawnSync}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
for(const args of [['scripts/configmanager.py','check-inventory'],['-m','unittest','scripts.test_configmanager','scripts.test_localrelayinference','scripts.test_configrabbithole','scripts.test_rabbithole_config_backend']]){
 const result=spawnSync(process.env.PYTHON||'python3',args,{cwd:root,stdio:'inherit',env:{...process.env,PYTHONPATH:[path.join(root,'scripts'),process.env.PYTHONPATH].filter(Boolean).join(path.delimiter)}});
 if(result.error)throw result.error;
 if(result.status!==0)process.exit(result.status||1);
}
