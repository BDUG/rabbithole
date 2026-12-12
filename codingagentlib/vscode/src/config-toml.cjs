'use strict';
const fs = require('node:fs');

// Supported policy-config subset: dotted tables, bare/simple quoted keys,
// strings, JSON scalar values/arrays. Unsupported syntax fails closed.
function uncomment(line) {
  let quote=null, escaped=false;
  for(let i=0;i<line.length;i++){
    const char=line[i];
    if(escaped)escaped=false;
    else if(quote==='"'&&char==='\\')escaped=true;
    else if(quote){if(char===quote)quote=null;}
    else if(char==='"'||char==="'")quote=char;
    else if(char==='#')return line.slice(0,i).trim();
  }
  if(quote)throw Error('Multiline/unterminated TOML strings are unsupported');
  return line.trim();
}
function value(text){
  if(/^'[^']*'$/.test(text))return text.slice(1,-1);
  let parsed;
  try{parsed=JSON.parse(text);}catch{throw Error('Unsupported TOML value');}
  if(parsed===null||typeof parsed==='object'&&!Array.isArray(parsed))throw Error('Unsupported TOML value');
  return parsed;
}
function key(text){
  const parsed=/^["']/.test(text.trim())?value(text.trim()):text.trim();
  if(typeof parsed!=='string'||!/^[A-Za-z0-9_-]+$/.test(parsed)||['__proto__','prototype','constructor'].includes(parsed))throw Error('Unsupported TOML key');
  return parsed;
}
function parseToml(text) {
  text=String(text||'');
  if(Buffer.byteLength(text)>65536)throw Error('Configuration exceeds 64 KiB');
  const root={}, sections=new Set();let current=root;
  for(const rawLine of text.split(/\r?\n/)){
    const line=uncomment(rawLine);if(!line)continue;
    const section=/^\[([^\]]+)\]$/.exec(line);
    if(section){
      const parts=section[1].split('.').map(key), identity=JSON.stringify(parts);
      if(sections.has(identity))throw Error('Duplicate TOML table');sections.add(identity);
      current=root;
      for(const part of parts){
        if(Object.hasOwn(current,part)&&(!current[part]||typeof current[part]!=='object'||Array.isArray(current[part])))throw Error('Conflicting TOML table');
        if(!Object.hasOwn(current,part))current[part]={};current=current[part];
      }
    }else{
      const equals=line.indexOf('=');if(equals<=0)throw Error('Invalid/unsupported TOML line');
      const name=key(line.slice(0,equals));
      if(Object.hasOwn(current,name))throw Error('Duplicate TOML key');
      current[name]=value(line.slice(equals+1).trim());
    }
  }
  return root;
}
function loadConfigToml(filePath) {
  if(!fs.existsSync(filePath))return {};
  if(fs.statSync(filePath).size>65536)throw Error('Configuration exceeds 64 KiB');
  return parseToml(fs.readFileSync(filePath,'utf8'));
}
function getToolApprovalReviewer(config,toolName){
  const tools=config?.tools;
  if(tools===undefined)return null;
  if(!tools||typeof tools!=='object'||Array.isArray(tools))throw Error('Approval tools must be an object');
  const entry=tools[toolName];if(entry===undefined)return null;
  if(!entry||typeof entry!=='object'||Array.isArray(entry))throw Error('Tool approval entry must be an object');
  if(!Object.hasOwn(entry,'approval_reviewer'))return null;
  const reviewer=entry.approval_reviewer;
  if(typeof reviewer!=='string'||!reviewer.trim())throw Error('approval_reviewer must be a nonempty reviewer ID');
  return reviewer.trim();
}
module.exports={parseToml,loadConfigToml,getToolApprovalReviewer};
