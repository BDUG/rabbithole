'use strict';

const { WORKFLOW_MCP_ENGINES } = require('./workflow-mcp.cjs');

async function connectWorkflowMcp(vscode, connections, { ensureTrusted = () => {} } = {}) {
  const engine = await vscode.window.showQuickPick([
    ...WORKFLOW_MCP_ENGINES.map(item => ({ label: item.title, description: item.note, detail: item.url, value: item })),
    { label: 'Other MCP server', description: 'Connect another Streamable HTTP or stdio server.', value: { id: 'custom', title: 'Other MCP server' } },
  ], { title: 'Choose an MCP workflow integration', placeHolder: 'Setup documentation opens only if you choose it.' });
  if (!engine) return null;
  const selected = engine.value;
  const name = await vscode.window.showInputBox({ title: 'MCP connection', prompt: 'Name this connection', value: selected.title, ignoreFocusOut: true });
  if (!name?.trim()) return null;

  let transport = selected.transport;
  if (!transport) {
    const choice = await vscode.window.showQuickPick([
      { label: 'Streamable HTTP', value: 'http', description: 'Remote HTTPS or localhost HTTP endpoint' },
      { label: 'Local stdio', value: 'stdio', description: 'Launch a local MCP server command when tools are listed or called' },
    ], { title: 'Choose MCP transport' });
    if (!choice) return null;
    transport = choice.value;
  }

  let config;
  if (transport === 'http') {
    const endpoint = await vscode.window.showInputBox({ title: 'MCP endpoint', prompt: 'Enter the server’s Streamable HTTP URL. Remote servers must use HTTPS.', placeHolder: 'https://server.example.com/mcp', ignoreFocusOut: true });
    if (!endpoint?.trim()) return null;
    const headers = {};
    const headerName = await vscode.window.showInputBox({ title: 'Optional authentication header', prompt: 'Enter a header name, or leave blank for no header (for example Authorization)', ignoreFocusOut: true });
    if (headerName?.trim()) {
      const value = await vscode.window.showInputBox({ title: 'Authentication header value', prompt: 'Enter a provider-issued header value. It is stored in VS Code SecretStorage.', password: true, ignoreFocusOut: true });
      if (!value) return null;
      headers[headerName.trim()] = value;
    }
    config = { name, engine: selected.id, transport, endpoint, headers };
  } else {
    ensureTrusted();
    const command = await vscode.window.showInputBox({ title: 'MCP server command', prompt: 'Enter a local executable. It runs as your OS user with normal file and network access; shell syntax is not used.', placeHolder: 'npx', ignoreFocusOut: true });
    if (!command?.trim()) return null;
    const rawArgs = await vscode.window.showInputBox({ title: 'MCP server arguments', prompt: 'Enter a JSON string array. Do not enter shell syntax.', value: '[]', ignoreFocusOut: true });
    if (rawArgs === undefined) return null;
    let args;
    try { args = JSON.parse(rawArgs); } catch { throw Error('MCP command arguments must be a JSON string array.'); }
    if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) throw Error('MCP command arguments must be a JSON string array.');
    const rawEnv = await vscode.window.showInputBox({ title: 'MCP server environment', prompt: 'Optional JSON object for server environment variables. Stored in VS Code SecretStorage.', password: true, value: '{}', ignoreFocusOut: true });
    if (rawEnv === undefined) return null;
    let env;
    try { env = JSON.parse(rawEnv || '{}'); } catch { throw Error('MCP server environment must be a JSON object.'); }
    if (!env || typeof env !== 'object' || Array.isArray(env) || Object.values(env).some(value => typeof value !== 'string')) throw Error('MCP server environment must contain string values.');
    config = { name, engine: selected.id, transport, command, args, env };
  }

  if (selected.url) {
    const openDocs = await vscode.window.showInformationMessage(`${selected.title}: ${selected.note}`, 'Open setup documentation');
    if (openDocs === 'Open setup documentation') await vscode.env.openExternal(vscode.Uri.parse(selected.url));
  }
  return connections.connect(config);
}

module.exports = { connectWorkflowMcp };
