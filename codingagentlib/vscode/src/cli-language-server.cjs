'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn} = require('node:child_process');

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_RESULT_BYTES = 256 * 1024;
const ALLOWED_METHODS = new Set([
  'textDocument/documentSymbol', 'textDocument/definition',
  'textDocument/typeDefinition', 'textDocument/implementation',
  'textDocument/references', 'textDocument/hover', 'workspace/symbol',
]);
const LANGUAGE_IDS = new Map(Object.entries({'.c':'c','.cc':'cpp','.cpp':'cpp','.cs':'csharp','.css':'css','.go':'go','.h':'c','.hpp':'cpp','.html':'html','.java':'java','.js':'javascript','.jsx':'javascriptreact','.md':'markdown','.mjs':'javascript','.py':'python','.rs':'rust','.sh':'shellscript','.ts':'typescript','.tsx':'typescriptreact','.vue':'vue','.json':'json','.yaml':'yaml','.yml':'yaml'}));

function safeWorkspaceFile(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) throw Error('--path must be a workspace-relative file path.');
  const resolved = path.resolve(root, relative);
  const rel = path.relative(root, resolved);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('--path must name a file inside the workspace.');
  return resolved;
}

async function loadArguments(file) {
  if (!file) return [];
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 16 * 1024) throw Error('--server-args-file must be a JSON array file up to 16 KiB.');
  const values = JSON.parse(await fs.readFile(file, 'utf8'));
  if (!Array.isArray(values) || values.length > 32 || values.some(value => typeof value !== 'string' || value.length > 1000 || /[\0\r\n]/.test(value))) throw Error('Language server arguments must be at most 32 bounded strings.');
  return values;
}

function rpc(child, signal) {
  let buffer = Buffer.alloc(0), nextId = 0, closed = false;
  const pending = new Map();
  const failAll = error => { if (closed) return; closed = true; for (const item of pending.values()) item.reject(error); pending.clear(); };
  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > MAX_MESSAGE_BYTES + 4096) return failAll(Error('Language server response exceeded 1 MiB.'));
    while (true) {
      const end = buffer.indexOf('\r\n\r\n'); if (end < 0) break;
      const headers = buffer.subarray(0, end).toString('ascii');
      const match = /(?:^|\r\n)Content-Length:\s*(\d+)(?:\r\n|$)/i.exec(headers);
      if (!match) return failAll(Error('Language server sent an invalid JSON-RPC frame.'));
      const length = Number(match[1]);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_MESSAGE_BYTES) return failAll(Error('Language server frame exceeds 1 MiB.'));
      if (buffer.length < end + 4 + length) break;
      let message;
      try { message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString('utf8')); }
      catch { return failAll(Error('Language server sent invalid JSON.')); }
      buffer = buffer.subarray(end + 4 + length);
      if (message && (Number.isInteger(message.id) || typeof message.id === 'string') && pending.has(message.id)) {
        const request = pending.get(message.id); pending.delete(message.id);
        message.error ? request.reject(Error(message.error.message || 'Language server request failed.')) : request.resolve(message.result ?? null);
      } else if (message && (Number.isInteger(message.id) || typeof message.id === 'string') && typeof message.method === 'string') {
        const unsupported = ['workspace/applyEdit', 'window/showDocument'];
        const result = message.method === 'workspace/configuration' ? (Array.isArray(message.params?.items) ? message.params.items.map(() => null) : [])
          : message.method === 'workspace/workspaceFolders' ? []
            : message.method === 'client/registerCapability' || message.method === 'client/unregisterCapability' || message.method === 'window/workDoneProgress/create' ? null
              : unsupported.includes(message.method) ? {applied:false, failureReason:'Headless CLI does not apply workspace edits or open documents.'}
                : null;
        const response = Buffer.from(JSON.stringify({jsonrpc:'2.0',id:message.id,result}), 'utf8');
        child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${response.length}\r\n\r\n`), response]));
      }
    }
  });
  child.once('error', error => failAll(error));
  child.once('exit', code => failAll(Error(`Language server exited before replying (code ${code ?? 'unknown'}).`)));
  signal?.addEventListener('abort', () => failAll(signal.reason || Error('Language server request cancelled.')), {once:true});
  const send = message => {
    if (closed) throw Error('Language server is no longer available.');
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    if (body.length > MAX_MESSAGE_BYTES) throw Error('Language server request exceeds 1 MiB.');
    child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  };
  return {
    notify(method, params) { send({jsonrpc:'2.0', method, params}); },
    request(method, params, timeoutMs) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(Error('Language server request timed out.')); }, timeoutMs);
        pending.set(id, {resolve:value=>{clearTimeout(timer);resolve(value);}, reject:error=>{clearTimeout(timer);reject(error);}});
        try { send({jsonrpc:'2.0', id, method, params}); } catch (error) { clearTimeout(timer);pending.delete(id);reject(error); }
      });
    },
    failAll,
  };
}

async function queryLanguageServer({workspace, positional, values, confirm, stdout, stderr, signal}) {
  if (positional.length !== 1) throw Error('Use language-server SERVER_COMMAND --path FILE --method METHOD.');
  const command = positional[0];
  if (!values.allowCommand?.some(item => item === command)) throw Error('The language server executable must exactly match a supplied --allow-command value.');
  if (typeof values.languageServerMethod !== 'string' || !ALLOWED_METHODS.has(values.languageServerMethod)) throw Error('--method must be one of textDocument/documentSymbol, textDocument/definition, textDocument/typeDefinition, textDocument/implementation, textDocument/references, textDocument/hover or workspace/symbol.');
  const method = values.languageServerMethod;
  const file = method === 'workspace/symbol' ? null : safeWorkspaceFile(workspace, values.path);
  let document = null, uri = null;
  if (file) {
    const realRoot = await fs.realpath(workspace), realFile = await fs.realpath(file);
    const rel = path.relative(realRoot, realFile);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('--path resolves outside the workspace.');
    const stat = await fs.stat(realFile);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw Error('Language server input must be a regular file no larger than 1 MiB.');
    document = await fs.readFile(realFile, 'utf8'); uri = pathToFileURL(realFile).href;
  }
  const args = await loadArguments(values.serverArgsFile);
  const positionRequired = ['textDocument/definition', 'textDocument/typeDefinition', 'textDocument/implementation', 'textDocument/references', 'textDocument/hover'].includes(method);
  const line = Number(values.line), column = Number(values.column);
  if (positionRequired && (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1)) throw Error(`${method} requires positive --line and --column values.`);
  const timeoutMs = values.languageServerTimeout === undefined ? 15000 : Number(values.languageServerTimeout);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw Error('--timeout must be between 100 and 60000 milliseconds.');
  const description = require('./agent-library.cjs').redactSecrets(JSON.stringify({command, args, workspace, file, method, line:positionRequired?line:undefined, column:positionRequired?column:undefined}));
  stderr.write('Starting a workspace language server with this command and request:\n' + description + '\n');
  if (!await confirm('Run this explicitly allowlisted language server?')) throw Error('Language server request was not approved.');
  const child = spawn(command, args, {cwd:workspace, stdio:['pipe','pipe','pipe'], windowsHide:true});
  const client = rpc(child, signal);
  const childExited = new Promise(resolve => child.once('exit', resolve));
  let stderrBytes = 0; const serverStderr = [];
  child.stderr.on('data', chunk => { if (stderrBytes < 8192) { const take=chunk.subarray(0,8192-stderrBytes); serverStderr.push(take); stderrBytes+=take.length; } });
  const request = file && {textDocument:{uri}};
  const position = positionRequired && {line:line-1,character:column-1};
  let result, initialized;
  try {
    const rootUri = pathToFileURL(workspace + path.sep).href;
    initialized = await client.request('initialize', {processId:process.pid,rootUri,rootPath:workspace,workspaceFolders:[{uri:rootUri,name:path.basename(workspace)}],capabilities:{textDocument:{documentSymbol:{hierarchicalDocumentSymbolSupport:true},definition:{},typeDefinition:{},implementation:{},references:{},hover:{contentFormat:['plaintext','markdown']}},workspace:{symbol:{}}}}, timeoutMs);
    client.notify('initialized', {});
    if (file) client.notify('textDocument/didOpen', {textDocument:{uri,languageId:LANGUAGE_IDS.get(path.extname(file).toLowerCase()) || 'plaintext',version:1,text:document}});
    const params = method === 'workspace/symbol'
      ? {query:typeof values.query === 'string' ? values.query.slice(0,1000) : ''}
      : method === 'textDocument/documentSymbol' ? request
        : method === 'textDocument/references' ? {...request,position,context:{includeDeclaration:true}}
          : {...request,position};
    result = await client.request(method, params, timeoutMs);
    await client.request('shutdown', null, Math.min(timeoutMs, 3000)).catch(()=>null);
    client.notify('exit', null);
    child.stdin.end();
    await Promise.race([childExited, new Promise(resolve => setTimeout(resolve, 500))]);
  } finally {
    client.failAll(Error('Language server request finished.'));
    if (child.exitCode === null && !child.killed) child.kill();
    if (serverStderr.length) stderr.write(require('./agent-library.cjs').redactSecrets(Buffer.concat(serverStderr).toString('utf8')));
  }
  const encoded = JSON.stringify({capabilities:initialized?.capabilities || {}, method, result});
  if (Buffer.byteLength(encoded, 'utf8') > MAX_RESULT_BYTES) throw Error('Language server result exceeds 256 KiB. Refine the query or use a server-side filter.');
  stdout.write(encoded + '\n');
  return 0;
}

module.exports = {ALLOWED_METHODS, MAX_FILE_BYTES, queryLanguageServer};
