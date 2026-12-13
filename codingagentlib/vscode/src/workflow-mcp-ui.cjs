'use strict';

const { WORKFLOW_MCP_ENGINES, validateHttpEndpoint } = require('./workflow-mcp.cjs');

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
    const safeEndpoint = validateHttpEndpoint(endpoint.trim());
    const authChoice = await vscode.window.showQuickPick([
      { label: 'No authentication', value: 'none', description: 'For public or localhost servers' },
      { label: 'Provider-issued header', value: 'header', description: 'Store a fixed API key or token in VS Code SecretStorage' },
      { label: 'VS Code sign-in provider', value: 'vscode', description: 'Use a VS Code authentication provider and its refresh lifecycle' },
    ], { title: 'Authenticate MCP connection' });
    if (!authChoice) return null;
    const headers = {};
    let auth;
    if (authChoice.value === 'header') {
      const headerName = await vscode.window.showInputBox({ title: 'Authentication header name', prompt: 'For example Authorization or X-API-Key. The name and value are stored in VS Code SecretStorage.', value: 'Authorization', ignoreFocusOut: true });
      if (!headerName?.trim()) return null;
      const value = await vscode.window.showInputBox({ title: 'Authentication header value', prompt: 'Enter a provider-issued value. It is stored in VS Code SecretStorage.', password: true, ignoreFocusOut: true });
      if (!value) return null;
      headers[headerName.trim()] = value;
    } else if (authChoice.value === 'vscode') {
      const providerId = await vscode.window.showInputBox({ title: 'VS Code authentication provider', prompt: 'Enter the provider ID registered by a VS Code authentication extension.', placeHolder: 'github', ignoreFocusOut: true, validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value) ? undefined : 'Enter a valid authentication provider ID.' });
      if (!providerId) return null;
      const rawScopes = await vscode.window.showInputBox({ title: 'OAuth scopes', prompt: 'Enter a JSON array of provider-defined scopes. Request only the permissions this MCP server needs.', value: '[]', ignoreFocusOut: true });
      if (rawScopes === undefined) return null;
      if (rawScopes.length > 8192) throw Error('OAuth scope input exceeds 8 KiB.');
      let scopes;
      try { scopes = JSON.parse(rawScopes); } catch { throw Error('OAuth scopes must be a JSON string array.'); }
      if (!Array.isArray(scopes) || scopes.some(scope => typeof scope !== 'string')) throw Error('OAuth scopes must be a JSON string array.');
      auth = { providerId: providerId.trim(), scopes };
      const consent = await vscode.window.showWarningMessage('Sign in to connect this MCP server?', { modal: true, detail: `Server: ${safeEndpoint}\nVS Code authentication provider: ${auth.providerId}\nRequested scopes: ${JSON.stringify(auth.scopes)}\n\nThe server will receive the resulting bearer access token. VS Code retains and refreshes the authentication session; RabbitHole stores only the provider ID and scopes.` }, 'Continue to sign in');
      if (consent !== 'Continue to sign in') return null;
      await connections.authorize(auth);
    }
    config = { name, engine: selected.id, transport, endpoint: safeEndpoint, headers, ...(auth ? { auth } : {}) };
  } else {
    ensureTrusted();
    const command = await vscode.window.showInputBox({ title: 'MCP server command', prompt: 'Enter a local executable. It runs as your OS user with normal file and network access; shell syntax is not used.', value: selected.command || '', placeHolder: 'npx', ignoreFocusOut: true });
    if (!command?.trim()) return null;
    const rawArgs = await vscode.window.showInputBox({ title: 'MCP server arguments', prompt: 'Enter a JSON string array. Do not enter shell syntax.', value: JSON.stringify(selected.args || []), ignoreFocusOut: true });
    if (rawArgs === undefined) return null;
    let args;
    try { args = JSON.parse(rawArgs); } catch { throw Error('MCP command arguments must be a JSON string array.'); }
    if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) throw Error('MCP command arguments must be a JSON string array.');
    const env = {};
    for (const key of selected.requiredEnv || []) {
      const value = await vscode.window.showInputBox({ title: 'MCP server environment', prompt: `Enter ${key}. It is stored in VS Code SecretStorage.`, password: true, ignoreFocusOut: true });
      if (!value) return null;
      env[key] = value;
    }
    const rawEnv = await vscode.window.showInputBox({ title: 'Additional MCP server environment', prompt: 'Optional JSON object for additional server environment variables. Stored in VS Code SecretStorage.', password: true, value: '{}', ignoreFocusOut: true });
    if (rawEnv === undefined) return null;
    let additionalEnv;
    try { additionalEnv = JSON.parse(rawEnv || '{}'); } catch { throw Error('MCP server environment must be a JSON object.'); }
    if (!additionalEnv || typeof additionalEnv !== 'object' || Array.isArray(additionalEnv) || Object.values(additionalEnv).some(value => typeof value !== 'string')) throw Error('MCP server environment must contain string values.');
    if ((selected.requiredEnv || []).some(key => Object.hasOwn(additionalEnv, key))) throw Error('Enter each required preset environment value only in its secure input field.');
    Object.assign(env, additionalEnv);
    config = { name, engine: selected.id, transport, command, args, env };
  }

  if (selected.url) {
    const openDocs = await vscode.window.showInformationMessage(`${selected.title}: ${selected.note}`, 'Open setup documentation');
    if (openDocs === 'Open setup documentation') await vscode.env.openExternal(vscode.Uri.parse(selected.url));
  }
  return connections.connect(config);
}

module.exports = { connectWorkflowMcp };
