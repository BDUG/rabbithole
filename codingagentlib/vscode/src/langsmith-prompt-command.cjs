'use strict';

const PROMPT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION = /^(?:latest|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;

async function resolveLangSmithPrompt(vscode) {
  let apiKey = process.env.LANGSMITH_API_KEY;
  if (!apiKey) {
    apiKey = await vscode.window.showInputBox({title:'LangSmith credentials',prompt:'Enter a LangSmith API key. It is used for this request only and is not saved.',password:true,ignoreFocusOut:true,validateInput:value=>value.trim()?undefined:'Enter a LangSmith API key.'});
    if (apiKey === undefined) return;
  }
  const promptId = await vscode.window.showInputBox({title:'Resolve LangSmith Prompt',prompt:'Prompt owner/name.',ignoreFocusOut:true,validateInput:value=>PROMPT_ID.test(value)?undefined:'Enter owner/name using letters, numbers, dot, underscore or dash.'});
  if (promptId === undefined) return;
  const version = await vscode.window.showInputBox({title:'Resolve LangSmith Prompt',prompt:'Commit hash or tag. Leave blank to resolve latest to its current commit.',ignoreFocusOut:true,validateInput:value=>!value||VERSION.test(value)?undefined:'Enter a valid commit or tag, or leave blank.'});
  if (version === undefined) return;
  const rawVariables = await vscode.window.showInputBox({title:'LangSmith Prompt Variables',prompt:'JSON object of string, number or boolean values.',value:'{}',ignoreFocusOut:true,validateInput:value=>Buffer.byteLength(value,'utf8')<=16*1024?undefined:'Variables are limited to 16 KiB.'});
  if (rawVariables === undefined) return;
  let variables;
  try { variables=JSON.parse(rawVariables); } catch { throw Error('Prompt variables must be valid JSON.'); }
  if (!variables || typeof variables!=='object' || Array.isArray(variables)) throw Error('Prompt variables must be a JSON object.');
  const {createLangSmithManagedPromptAdapter}=require('./managed-prompts-langsmith.cjs');
  const {resolveManagedPrompt}=require('./managed-prompts.cjs');
  const adapter=createLangSmithManagedPromptAdapter({apiKey,baseUrl:process.env.LANGSMITH_ENDPOINT||'https://api.smith.langchain.com'});
  const abort=new AbortController();let resolved;
  await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Resolving LangSmith prompt',cancellable:true},async(_progress,token)=>{
    const cancellation=token.onCancellationRequested(()=>abort.abort());
    try { resolved=await resolveManagedPrompt(adapter,{providerId:'langsmith',promptId,...(version?{version}:{}),variables},{signal:abort.signal}); }
    finally { cancellation.dispose(); }
  });
  if (!resolved) return;
  const document=await vscode.workspace.openTextDocument({language:'plaintext',content:`LangSmith prompt: ${resolved.promptId}\nVersion: ${resolved.version}\nReview this text before using it as model instructions. Resolution does not activate or save it.\n\n${resolved.text}`});
  await vscode.window.showTextDocument(document,{preview:true});
}

module.exports={resolveLangSmithPrompt};
