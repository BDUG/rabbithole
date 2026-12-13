'use strict';

const PROMPT_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const VERSION=/^[1-9][0-9]{0,8}$/;

async function resolvePromptLayerPrompt(vscode) {
  let apiKey=process.env.PROMPTLAYER_API_KEY;
  if(!apiKey){apiKey=await vscode.window.showInputBox({title:'PromptLayer credentials',prompt:'Enter a PromptLayer workspace API key. It is used for this request only and is not saved.',password:true,ignoreFocusOut:true,validateInput:value=>value.trim()?undefined:'Enter a PromptLayer API key.'});if(apiKey===undefined)return;}
  const promptId=await vscode.window.showInputBox({title:'Resolve PromptLayer Prompt',prompt:'Prompt name or numeric template ID.',ignoreFocusOut:true,validateInput:value=>PROMPT_ID.test(value)?undefined:'Enter a prompt name or numeric ID using letters, numbers, dot, underscore, colon or dash.'});
  if(promptId===undefined)return;
  const version=await vscode.window.showInputBox({title:'Resolve PromptLayer Prompt',prompt:'Optional positive numeric prompt version. Leave blank for the current version.',ignoreFocusOut:true,validateInput:value=>!value||VERSION.test(value)?undefined:'Enter a positive numeric version or leave blank.'});
  if(version===undefined)return;
  const rawVariables=await vscode.window.showInputBox({title:'PromptLayer Prompt Variables',prompt:'JSON object of string, number or boolean values.',value:'{}',ignoreFocusOut:true,validateInput:value=>Buffer.byteLength(value,'utf8')<=16*1024?undefined:'Variables are limited to 16 KiB.'});
  if(rawVariables===undefined)return;
  let variables;try{variables=JSON.parse(rawVariables);}catch{throw Error('Prompt variables must be valid JSON.');}
  if(!variables||typeof variables!=='object'||Array.isArray(variables))throw Error('Prompt variables must be a JSON object.');
  const {createPromptLayerManagedPromptAdapter}=require('./managed-prompts-promptlayer.cjs');
  const {resolveManagedPrompt}=require('./managed-prompts.cjs');
  const adapter=createPromptLayerManagedPromptAdapter({apiKey,baseUrl:process.env.PROMPTLAYER_API_BASE_URL||'https://api.promptlayer.com',provider:process.env.PROMPTLAYER_PROVIDER||'openai'});
  const abort=new AbortController();let resolved;
  await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Resolving PromptLayer prompt',cancellable:true},async(_progress,token)=>{
    const cancellation=token.onCancellationRequested(()=>abort.abort());
    try{resolved=await resolveManagedPrompt(adapter,{providerId:'promptlayer',promptId,...(version?{version}:{}),variables},{signal:abort.signal});}
    finally{cancellation.dispose();}
  });
  if(!resolved)return;
  const document=await vscode.workspace.openTextDocument({language:'plaintext',content:`PromptLayer prompt: ${resolved.promptId}\nVersion: ${resolved.version}\nReview this text before using it as model instructions. Resolution does not activate or save it.\n\n${resolved.text}`});
  await vscode.window.showTextDocument(document,{preview:true});
}

module.exports={resolvePromptLayerPrompt};
