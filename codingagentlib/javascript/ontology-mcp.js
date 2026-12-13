'use strict';

const readline = require('node:readline');

function serveStdio(service, { input = process.stdin, output = process.stdout } = {}) {
  if (!service || typeof service.callTool !== 'function' || typeof service.readResource !== 'function') throw Error('A valid ontology MCP service is required.');
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
  let protocolVersion = supportedVersions[0];
  const send = value => output.write(JSON.stringify(value) + '\n');
  rl.on('line', async line => {
    let request;
    try { request = JSON.parse(line); } catch { return; }
    if (!request || typeof request !== 'object' || typeof request.method !== 'string' || request.id === undefined) return;
    const respond = result => send({ jsonrpc: '2.0', id: request.id, result });
    const fail = error => send({ jsonrpc: '2.0', id: request.id, error: { code: -32602, message: String(error?.message || error) } });
    try {
      switch (request.method) {
        case 'initialize': {
          const requested = request.params?.protocolVersion;
          protocolVersion = supportedVersions.includes(requested) ? requested : supportedVersions[0];
          respond({ protocolVersion, capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } }, serverInfo: { name: service.name || 'agent-ontology', version: '1.0.0' } });
          break;
        }
        case 'ping': respond({}); break;
        case 'tools/list': respond({ tools: service.tools }); break;
        case 'resources/list': respond({ resources: service.resources }); break;
        case 'resources/read': {
          const contents = await service.readResource(request.params?.uri);
          respond({ contents: [{ uri: request.params.uri, mimeType: 'application/json', text: JSON.stringify(contents, null, 2) }] });
          break;
        }
        case 'tools/call': {
          let result;
          try { result = await service.callTool(request.params?.name, request.params?.arguments || {}); }
          catch (error) {
            respond({ content: [{ type: 'text', text: String(error?.message || error) }], isError: true });
            break;
          }
          const response = { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: false };
          if (protocolVersion === '2025-06-18' || protocolVersion === '2025-11-25') response.structuredContent = result;
          respond(response);
          break;
        }
        default: send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found.' } });
      }
    } catch (error) { fail(error); }
  });
  return new Promise(resolve => rl.on('close', resolve));
}

module.exports = { serveStdio };
