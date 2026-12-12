'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Knowledge = require('../src/cli-knowledge.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-knowledge-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('knowledge queries pass bounded filters to the native worker without requesting mutation approval', async t => {
  const root = await workspace(t);
  const calls = [];
  const result = await Knowledge.run(['query'], {
    workspace: root,
    values: { query: 'database', direction: 'out', hops: '2', limit: '5', fallback: 'empty' },
    worker: { dispatch: async request => { calls.push(request); return { matches: [] }; } },
  });
  assert.deepEqual(result, { matches: [] });
  assert.deepEqual(calls, [{
    op: 'project_knowledge', action: 'query', project: path.basename(root),
    query: 'database', fallback: 'empty', direction: 'out', hops: 2, limit: 5,
  }]);
  await assert.rejects(Knowledge.run(['query'], {
    workspace: root, values: { hops: '5' }, worker: { dispatch: async () => ({}) },
  }), /integer from 0 to 4/);
});

test('knowledge query accepts structured input but rejects JSON scalars', async t => {
  const root = await workspace(t);
  const calls = [];
  const options = { query: 'database', nodeIds: ['n1'], relations: ['contains'], direction: 'in', hops: 3, limit: 8 };
  await Knowledge.run(['query'], {
    workspace: root, values: { input: path.join(root, 'query.json') },
    readJson: async () => options,
    worker: { dispatch: async request => { calls.push(request); return {}; } },
  });
  assert.deepEqual(calls, [{ op: 'project_knowledge', action: 'query', project: path.basename(root), ...options }]);
  await assert.rejects(Knowledge.run(['query'], {
    workspace: root, values: { input: path.join(root, 'scalar.json') },
    readJson: async () => null,
    worker: { dispatch: async () => { throw Error('scalar query input reached the worker'); } },
  }), /must be a JSON object/);
});

test('knowledge refresh requires approval and returns a compact native summary', async t => {
  const root = await workspace(t);
  const calls = [];
  const worker = { dispatch: async request => {
    calls.push(request);
    return request.action === 'export'
      ? { project: 'demo', revision: 'r1', nodes: [], edges: [] }
      : { project: 'demo', revision: 'r2', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ id: 'ab' }], complete: false, warnings: ['bounded scan'] };
  } };
  let prompt;
  await assert.rejects(Knowledge.run(['refresh'], {
    workspace: root, values: { project: 'demo' }, worker,
    confirm: async value => { prompt = value; return false; },
  }), /not approved/);
  assert.equal(calls.length, 1, 'a declined refresh never reaches the native mutation');
  assert.match(prompt.detail, /derivedGraphWrite/);

  const result = await Knowledge.run(['refresh'], {
    workspace: root, values: { project: 'demo' }, worker,
    confirm: async () => true,
  });
  assert.deepEqual(result, { project: 'demo', revision: 'r2', nodes: 2, edges: 1, complete: false, warnings: ['bounded scan'] });
  assert.equal(calls[1].action, 'export');
  assert.equal(calls[2].action, 'refresh');
});

test('knowledge edits require the current exported revision and explicit approval', async t => {
  const root = await workspace(t);
  const calls = [];
  const worker = { dispatch: async request => {
    calls.push(request);
    if (request.action === 'export') return { project: 'demo', revision: 'current', nodes: [], edges: [] };
    return { ...request, revision: 'next' };
  } };
  let confirmations = 0;
  await assert.rejects(Knowledge.run(['annotate'], {
    workspace: root, values: { project: 'demo', nodeId: 'n1', text: 'reviewed', expectedRevision: 'stale' }, worker,
    confirm: async () => { confirmations++; return true; },
  }), /changed/);
  assert.equal(confirmations, 0);
  assert.equal(calls.length, 1);

  await assert.rejects(Knowledge.run(['annotate'], {
    workspace: root, values: { project: 'demo', nodeId: 'n1', text: 'reviewed', expectedRevision: 'current' }, worker,
    confirm: async () => false,
  }), /not approved/);
  assert.equal(calls.length, 2, 'a declined annotation never reaches the mutation');

  const result = await Knowledge.run(['annotate'], {
    workspace: root, values: { project: 'demo', nodeId: 'n1', text: 'reviewed', expectedRevision: 'current' }, worker,
    confirm: async proposal => proposal.detail.includes('"nodeId": "n1"'),
  });
  assert.equal(result.action, 'annotate');
  assert.equal(result.expectedRevision, 'current');
  assert.equal(calls.at(-1).text, 'reviewed');
});

test('knowledge export creates a private file and refuses to overwrite an existing one', async t => {
  const root = await workspace(t);
  const output = path.join(root, 'knowledge.json');
  const graph = { project: 'demo', revision: 'r1', nodes: [{ id: 'n1' }], edges: [] };
  const options = { workspace: root, worker: { dispatch: async () => graph }, output };
  const result = await Knowledge.run(['export'], options);
  assert.equal(result.path, output);
  assert.deepEqual(JSON.parse(await fs.readFile(output, 'utf8')), graph);
  if (process.platform !== 'win32') assert.equal((await fs.stat(output)).mode & 0o777, 0o600);
  await assert.rejects(Knowledge.run(['export'], options), { code: 'EEXIST' });
});
