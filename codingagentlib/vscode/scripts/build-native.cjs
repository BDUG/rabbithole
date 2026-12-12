const {spawnSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),manifest=path.join(root,'../rust/Cargo.toml');
const result=spawnSync(process.env.CARGO||'cargo',['build','--locked','--release','--features','tui','--target-dir',path.join(root,'../rust/target'),'--manifest-path',manifest,'--bin','codingagent-worker','--bin','rabbithole-tui'],{stdio:'inherit'});
if(result.error)throw result.error;if(result.status)process.exit(result.status);
const suffix=process.platform==='win32'?'.exe':'';
const binDir=path.join(root,'bin');fs.mkdirSync(binDir,{recursive:true});
const stageDir=fs.mkdtempSync(path.join(binDir,'.native-build-'));
try{
  for(const name of ['codingagent-worker','rabbithole-tui']){
    const staged=path.join(stageDir,name+suffix),source=path.join(root,'../rust/target/release',name+suffix);
    fs.copyFileSync(source,staged);fs.chmodSync(staged,0o755);
  }
  for(const name of ['codingagent-worker','rabbithole-tui'])fs.renameSync(path.join(stageDir,name+suffix),path.join(binDir,name+suffix));
}finally{fs.rmSync(stageDir,{recursive:true,force:true});}
fs.writeFileSync(path.join(root,'bin/platform.json'),JSON.stringify({platform:process.platform,arch:process.arch},null,2)+'\n');
console.log('Bundled native worker and Ratatui CLI for '+process.platform+'-'+process.arch);
require('./build-host-helpers.cjs').build();
