'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const Ontology = require('../../javascript/ontology.js');
const { serveStdio } = require('../../javascript/ontology-mcp.js');
const SDK = require('../../javascript/index.js');
const ResourceProfile = require('../src/resource-profile.cjs');
const { GlobalResourceLibrary } = require('../src/global-resource-library.cjs');
const CliResources = require('../src/cli-resources.cjs');

const sample = () => ({ format: Ontology.FORMAT, version: 1, terms: [
  { id: 'operations', preferred: 'Operations', aliases: ['Ops'], definition: 'Service operations.' },
  { id: 'incident', preferred: 'Incident', aliases: ['outage'], definition: 'Unexpected service disruption.', parentId: 'operations' },
] });

test('agent ontology validates stable term mappings and rejects ambiguous or cyclic concepts', () => {
  assert.equal(SDK.ontology.FORMAT, Ontology.FORMAT, 'the public JavaScript SDK exports the ontology module');
  assert.equal(typeof SDK.ontologyMcp.serveStdio, 'function', 'the public SDK exports the MCP stdio host adapter');
  const ontology = Ontology.normalize(sample());
  assert.equal(Ontology.lookup(ontology, 'OUTAGE').id, 'incident');
  assert.deepEqual(Ontology.mapTerm(ontology, 'outage'), {
    conceptId: 'incident', preferred: 'Incident', matched: 'outage', definition: 'Unexpected service disruption.',
  });
  assert.equal(Ontology.mapTerm(ontology, 'missing'), null);
  assert.throws(() => Ontology.normalize({ ...sample(), terms: [
    { id: 'one', preferred: 'same', aliases: [] }, { id: 'two', preferred: 'Other', aliases: ['SAME'] },
  ] }), /more than one concept/);
  assert.throws(() => Ontology.normalize({ ...sample(), terms: [
    { id: 'one', preferred: 'One', aliases: [], parentId: 'two' }, { id: 'two', preferred: 'Two', aliases: [], parentId: 'one' },
  ] }), /acyclic/);
  assert.throws(() => Ontology.normalize({ ...sample(), terms: [{ id: 'one', preferred: 'One', aliases: [], secret: 'ignored data' }] }), /unsupported field/);
  assert.throws(() => Ontology.normalize({ ...sample(), unexpected: true }), /unsupported field/);
  assert.throws(() => Ontology.normalize({ ...sample(), terms: [{ id: 'one', preferred: 'One', aliases: false }] }), /aliases must be an array/);
  assert.throws(() => Ontology.mapTerm(ontology, 7), /query must be text/);
});

test('resource profiles and global library retain and migrate ontology data', async () => {
  const profile = ResourceProfile.create('Agent Resources', { ontology: sample(), skills: [], agents: [], workflows: [] });
  assert.deepEqual(ResourceProfile.normalize(profile).ontology, Ontology.normalize(sample()));
  assert.equal(Object.hasOwn(ResourceProfile.normalize({
    format: ResourceProfile.FORMAT, id: 'old', name: 'Old', skills: [], agents: [], workflows: [],
  }), 'ontology'), false, 'older resource profiles keep their prior import behavior');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-ontology-library-'));
  try {
    const library = new GlobalResourceLibrary(root);
    const stored = await library.setOntology(sample());
    assert.deepEqual(stored, Ontology.normalize(sample()));
    assert.deepEqual((await library.read()).ontology, stored);
    const legacy = { format: 'rabbithole-global-resources', version: 5, skills: [], agents: [], workflows: [], sources: [], disabledResources: {}, disabledTools: [] };
    await fs.writeFile(library.filePath, JSON.stringify(legacy));
    const migrated = await library.read();
    assert.equal(migrated.version, 6);
    assert.deepEqual(migrated.ontology.terms, []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('resource CLI maps terms and the MCP stdio service exposes tool and resource operations', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-ontology-cli-workspace-'));
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-ontology-cli-storage-'));
  const library = new GlobalResourceLibrary(storage);
  try {
    await library.setOntology(sample());
    const mapped = await CliResources.run({ group: 'resources', args: ['ontology', 'outage'], workspace, values: { globalStorage: storage } });
    assert.equal(mapped.conceptId, 'incident');
    assert.equal(CliResources.isMutation('resources', ['ontology-save']), true);
    const ontologyPath = path.join(workspace, 'ontology.json');
    await fs.writeFile(ontologyPath, JSON.stringify({ ...sample(), terms: [sample().terms[0]] }));
    const saved = await CliResources.run({ group: 'resources', args: ['ontology-save', ontologyPath], workspace, values: { globalStorage: storage } });
    assert.equal(saved.ontology.terms.length, 1, 'ontology-save validates and persists the supplied term set');
    await library.setOntology(sample());

    const input = new PassThrough();
    const output = new PassThrough();
    let outputBuffer = '';
    const lines = [];
    const waiters = [];
    output.on('data', chunk => {
      outputBuffer += chunk.toString();
      let end;
      while ((end = outputBuffer.indexOf('\n')) >= 0) {
        const line = outputBuffer.slice(0, end);
        outputBuffer = outputBuffer.slice(end + 1);
        if (line) {
          const waiter = waiters.shift();
          if (waiter) waiter(line); else lines.push(line);
        }
      }
    });
    const service = Ontology.mcpService(async () => (await library.read()).ontology);
    const server = serveStdio(service, { input, output });
    const request = (id, method, params = {}) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for MCP ' + method)), 5000);
      const accept = line => { clearTimeout(timer); try { resolve(JSON.parse(line)); } catch (error) { reject(error); } };
      const queued = lines.shift();
      if (queued) accept(queued); else waiters.push(accept);
      input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    try {
      const initialized = await request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0' } });
      assert.equal(initialized.result.protocolVersion, '2025-11-25');
      const listed = await request(2, 'tools/list');
      assert.deepEqual(listed.result.tools.map(tool => tool.name), ['agent_ontology']);
      const resources = await request(3, 'resources/list');
      assert.equal(resources.result.resources[0].uri, 'rabbithole://agent-resources/ontology');
      const mappedTool = await request(4, 'tools/call', { name: 'agent_ontology', arguments: { query: 'outage' } });
      assert.equal(mappedTool.result.structuredContent.conceptId, 'incident');
      const graph = await request(5, 'resources/read', { uri: 'rabbithole://agent-resources/ontology' });
      assert.equal(JSON.parse(graph.result.contents[0].text).terms.length, 2);
    } finally {
      input.end();
      await server;
    }
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(storage, { recursive: true, force: true });
  }
});
