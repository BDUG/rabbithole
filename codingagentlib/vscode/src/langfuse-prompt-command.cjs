'use strict';

const PROMPT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const VERSION = /^[1-9][0-9]{0,8}$/;

async function resolveLangfusePrompt(vscode) {
  let secretKey = process.env.LANGFUSE_SECRET_KEY;
  if (!secretKey) {
    secretKey = await vscode.window.showInputBox({
      title: 'Langfuse credentials',
      prompt: 'Enter the project secret key. It is used for this request only and is not saved.',
      password: true,
      ignoreFocusOut: true,
      validateInput: value => value.trim() ? undefined : 'Enter a Langfuse secret key.'
    });
    if (secretKey === undefined) return;
  }
  let projectId = process.env.LANGFUSE_PROJECT_ID;
  if (!projectId) {
    projectId = await vscode.window.showInputBox({
      title: 'Langfuse project',
      prompt: 'Enter the project ID. It is used for this request only and is not saved.',
      ignoreFocusOut: true,
      validateInput: value => PROMPT_ID.test(value) ? undefined : 'Enter a valid Langfuse project ID.'
    });
    if (projectId === undefined) return;
  }
  const promptId = await vscode.window.showInputBox({
    title: 'Resolve Langfuse Prompt',
    prompt: 'Prompt name in the configured Langfuse project.',
    ignoreFocusOut: true,
    validateInput: value => PROMPT_ID.test(value) ? undefined : 'Enter a valid prompt name.'
  });
  if (promptId === undefined) return;
  const version = await vscode.window.showInputBox({
    title: 'Resolve Langfuse Prompt',
    prompt: 'Optional positive numeric version. Leave blank to use the production label.',
    ignoreFocusOut: true,
    validateInput: value => !value || VERSION.test(value) ? undefined : 'Enter a positive numeric version or leave blank.'
  });
  if (version === undefined) return;
  const rawVariables = await vscode.window.showInputBox({
    title: 'Langfuse Prompt Variables',
    prompt: 'JSON object of string, number or boolean values. Use {} when none are needed.',
    value: '{}',
    ignoreFocusOut: true,
    validateInput: value => Buffer.byteLength(value, 'utf8') <= 16 * 1024 ? undefined : 'Variables are limited to 16 KiB.'
  });
  if (rawVariables === undefined) return;
  let variables;
  try { variables = JSON.parse(rawVariables); }
  catch { throw Error('Prompt variables must be valid JSON.'); }
  if (!variables || typeof variables !== 'object' || Array.isArray(variables)) throw Error('Prompt variables must be a JSON object.');

  const { createLangfuseManagedPromptAdapter } = require('./managed-prompts-langfuse.cjs');
  const { resolveManagedPrompt } = require('./managed-prompts.cjs');
  const adapter = createLangfuseManagedPromptAdapter({
    baseUrl: process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com', secretKey, projectId
  });
  const abort = new AbortController();
  let resolved;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Resolving Langfuse prompt', cancellable: true }, async (_progress, token) => {
    const cancellation = token.onCancellationRequested(() => abort.abort());
    try {
      resolved = await resolveManagedPrompt(adapter, {
        providerId: 'langfuse', promptId, ...(version ? { version } : {}), variables
      }, { signal: abort.signal });
    } finally { cancellation.dispose(); }
  });
  if (!resolved) return;
  const document = await vscode.workspace.openTextDocument({
    language: 'plaintext',
    content: `Langfuse prompt: ${resolved.promptId}\nVersion: ${resolved.version}\nReview this text before using it as model instructions. Resolution does not activate or save it.\n\n${resolved.text}`
  });
  await vscode.window.showTextDocument(document, { preview: true });
}

module.exports = { resolveLangfusePrompt };
