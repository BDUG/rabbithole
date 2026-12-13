'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const Evaluations = require('./multiplexer-evaluations.cjs');
const SharedCli = require('./cli-shared.cjs');

async function loadStore(workspace, values = {}) {
  const storageRoot = path.resolve(values.sharedStorage || process.env.RABBITHOLE_SHARED_STORAGE || SharedCli.defaultStorageRoot());
  const configPath = path.join(storageRoot, 'config.json');
  let stat;
  try { stat = await fs.lstat(configPath); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (values.sharedStorage || process.env.RABBITHOLE_SHARED_STORAGE) throw Error('Shared Evals storage was requested, but no shared database config exists at ' + configPath + '.');
    return { ...(await Evaluations.readLocal(workspace)), mode: 'local' };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 256 * 1024) throw Error('Shared database configuration must be a regular file no larger than 256 KiB.');
  const connection = await SharedCli.loadConfiguration(storageRoot);
  const loaded = await Evaluations.readRemote(connection.store);
  return { ...loaded, mode: 'shared', connection, actorId: 'cli-evals-' + crypto.createHash('sha256').update(workspace + '\0' + connection.config.tenantId).digest('hex').slice(0, 32) };
}

async function persist(workspace, values, before, store) {
  if (before.mode === 'shared') {
    return Evaluations.writeRemote(before.connection.store, { store, expectedRevision: before.revision, actorId: before.actorId });
  }
  return Evaluations.writeLocal(workspace, store, before.revision);
}

function render(result, values, output = null) {
  if (values.jsonl) process.stdout.write(JSON.stringify({ type: 'result', result }) + '\n');
  else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return output || result;
}

async function run(args, { workspace, values = {}, confirm = async () => false, readJson, writeNewFile, reconciliationNote = '' } = {}) {
  const [action, idOrFile] = args;
  if (values.scope || values.expectedRevision || values.input) throw Error('multiplexer evals accepts no scope, expected-revision or input option.');
  if (action !== 'export' && values.output) throw Error('--output is available only with multiplexer evals export.');
  if (!['list', 'show', 'import', 'export', 'delete', 'report'].includes(action)) throw Error('Use multiplexer evals list|show SUITE_ID|import FILE|export SUITE_ID --output FILE|delete SUITE_ID|report RUN_ID. These commands do not execute evaluations.');
  const before = await loadStore(workspace, values);
  if (action === 'list' && args.length === 1) {
    return render({ format: before.store.format, storage: before.mode, revision: before.revision, suites: before.store.suites.map(suite => ({ id: suite.id, name: suite.name, description: suite.description, cases: suite.cases.length, agentId: suite.agentId, providerId: suite.providerId, modelId: suite.modelId })), runs: before.store.runs.map(run => ({ id: run.id, suiteId: run.suiteId, suiteName: run.suiteName, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, sourceCommit: run.sourceCommit, cases: run.cases.length })) }, values);
  }
  if (action === 'show' && args.length === 2) {
    const suite = before.store.suites.find(item => item.id === idOrFile);
    if (!suite) throw Error('Evaluation suite was not found: ' + idOrFile);
    return render({ storage: before.mode, revision: before.revision, suite }, values);
  }
  if (action === 'export' && args.length === 2) {
    if (!values.output || typeof writeNewFile !== 'function') throw Error('multiplexer evals export ID requires --output FILE.');
    const suite = before.store.suites.find(item => item.id === idOrFile);
    if (!suite) throw Error('Evaluation suite was not found: ' + idOrFile);
    const destination = await writeNewFile(path.resolve(values.output), JSON.stringify(Evaluations.exportSuite(suite), null, 2) + '\n');
    return render({ exported: true, suiteId: suite.id, path: destination, storage: before.mode }, values);
  }
  if (action === 'import' && args.length === 2) {
    if (typeof readJson !== 'function') throw Error('Evaluation suite import requires the CLI JSON reader.');
    const sourcePath = path.resolve(workspace, idOrFile);
    const raw = await readJson(sourcePath, Evaluations.MAX_STORE_BYTES, 'Evaluation suite');
    const redacted = JSON.parse(require('./agent-library.cjs').redactSecrets(JSON.stringify(raw)));
    const suite = Evaluations.normalizeSuiteExport(redacted, { assignIds: true });
    const detail = JSON.stringify({ storage: before.mode, name: suite.name, cases: suite.cases.length, agentId: suite.agentId, providerId: suite.providerId, modelId: suite.modelId, taskExecution: 'none; import stores an inert suite definition' }, null, 2);
    if (!await confirm({ title: 'Import RabbitHole evaluation suite', detail, prompt: 'Import this suite definition?' })) throw Error('Evaluation suite import was not approved.');
    const current = await loadStore(workspace, values);
    if (current.revision !== before.revision || current.mode !== before.mode) throw Error('Evaluation storage changed while import approval was open. Reload suites and retry.');
    const saved = await persist(workspace, values, current, Evaluations.replaceSuite(current.store, suite));
    return render({ imported: true, suiteId: suite.id, name: suite.name, cases: suite.cases.length, storage: before.mode, revision: saved.revision }, values);
  }
  if (action === 'delete' && args.length === 2) {
    const suite = before.store.suites.find(item => item.id === idOrFile);
    if (!suite) throw Error('Evaluation suite was not found: ' + idOrFile);
    if (!await confirm({ title: 'Delete RabbitHole evaluation suite', detail: JSON.stringify({ storage: before.mode, id: suite.id, name: suite.name, runsAndTasksRetained: true }, null, 2), prompt: 'Delete this suite definition?' })) throw Error('Evaluation suite deletion was not approved.');
    const current = await loadStore(workspace, values);
    if (current.revision !== before.revision || current.mode !== before.mode) throw Error('Evaluation storage changed while deletion approval was open. Reload suites and retry.');
    const saved = await persist(workspace, values, current, Evaluations.removeSuite(current.store, suite.id));
    return render({ deleted: true, suiteId: suite.id, runsAndTasksRetained: true, storage: before.mode, revision: saved.revision }, values);
  }
  if (action === 'report' && args.length === 2) {
    const run = before.store.runs.find(item => item.id === idOrFile);
    if (!run) throw Error('Evaluation run was not found: ' + idOrFile);
    const counts = Object.fromEntries(['pending', 'passed', 'failed', 'incomplete', 'missing', 'running'].map(status => [status, run.cases.filter(item => item.result?.status === status).length]));
    const usage = Object.fromEntries(['calls', 'elapsedMs', 'totalTokens'].map(field => {
      let total = 0;
      for (const item of run.cases) {
        const value = item.result?.usage?.[field];
        if (!Number.isSafeInteger(value) || value < 0 || total > Number.MAX_SAFE_INTEGER - value) return [field, null];
        total += value;
      }
      return [field, total];
    }));
    return render({ storage: before.mode, revision: before.revision, ...(reconciliationNote ? { reconciliationNote } : {}), report: { ...run, counts, usage, total: run.cases.length, completionPercent: run.cases.length ? Math.round((counts.passed + counts.failed) / run.cases.length * 100) : 0 } }, values);
  }
  throw Error('Use multiplexer evals list|show SUITE_ID|import FILE|export SUITE_ID --output FILE|delete SUITE_ID|report RUN_ID. These commands manage and inspect suites; they do not execute evaluations.');
}

module.exports = { run, loadStore, persist };
