'use strict';

const path = require('node:path');

const MUTATIONS = new Set(['refresh', 'annotate', 'forget', 'relate', 'import', 'import_ontology']);

function summary(value) {
  return {
    project: value.project,
    revision: value.revision,
    nodes: Array.isArray(value.nodes) ? value.nodes.length : undefined,
    edges: Array.isArray(value.edges) ? value.edges.length : undefined,
    complete: value.complete,
    warnings: value.warnings,
  };
}

async function run(args, { workspace, values = {}, worker, confirm = async () => false, readJson, output = null } = {}) {
  const [action = 'stats'] = args;
  if (!['query', 'refresh', 'export', 'ontology', 'stats', 'history', 'annotate', 'forget', 'relate', 'import', 'import-ontology'].includes(action)) {
    throw Error('Use knowledge query|refresh|export|ontology|stats|history|annotate|forget|relate|import|import-ontology.');
  }
  if (!worker) throw Error('Project knowledge requires the native worker.');
  const root = await fsRealpath(workspace);
  const project = String(values.project || path.basename(root)).trim();
  if (!project || project.length > 200) throw Error('--project must contain 1–200 characters.');
  if ((action === 'import' || action === 'import-ontology') && !values.input) throw Error('This knowledge action requires --input JSON_FILE.');
  const isImport = action === 'import' || action === 'import-ontology';
  const payload = isImport ? await readJson(values.input, 8_000_000, 'Project knowledge input') : null;
  const queryInput = action === 'query' && values.input ? await readJson(values.input, 64 * 1024, 'Project knowledge query') : null;
  if (action === 'query' && values.input && (!queryInput || typeof queryInput !== 'object' || Array.isArray(queryInput))) throw Error('Project knowledge query input must be a JSON object.');
  const operation = action === 'import-ontology' ? 'import_ontology' : action;
  const current = MUTATIONS.has(operation)
    ? await worker.dispatch({ op: 'project_knowledge', action: 'export', project })
    : null;
  if (['annotate', 'forget', 'relate', 'import', 'import_ontology'].includes(operation)) {
    if (!values.expectedRevision) throw Error('Pass --expected-revision from knowledge export before changing project knowledge.');
    if (values.expectedRevision !== current.revision) throw Error('Project knowledge changed. Export it again and retry with its current --expected-revision.');
  }
  const input = payload || {};
  const request = {
    ...(queryInput || {}),
    op: 'project_knowledge', action: operation, project,
    ...(values.query ? { query: values.query } : {}),
    ...(values.fallback ? { fallback: values.fallback } : {}),
    ...(values.direction ? { direction: values.direction } : {}),
    ...(values.hops ? { hops: Number(values.hops) } : {}),
    ...(values.limit ? { limit: Number(values.limit) } : {}),
    ...(values.nodeId ? { nodeId: values.nodeId } : {}),
    ...(values.target ? { target: values.target } : {}),
    ...(values.relation ? { relation: values.relation } : {}),
    ...(values.text !== undefined ? { text: values.text } : {}),
    ...(values.expectedRevision ? { expectedRevision: values.expectedRevision } : {}),
    ...(payload ? { payload: input } : {}),
  };
  if (operation === 'query' && request.fallback && !['inventory', 'empty'].includes(request.fallback)) throw Error('--fallback must be inventory or empty.');
  if (operation === 'query' && request.direction && !['both', 'in', 'out'].includes(request.direction)) throw Error('--direction must be both, in or out.');
  if (operation === 'query' && values.hops) request.hops = integer(values.hops, '--hops', 0, 4);
  if (operation === 'query' && values.limit) request.limit = integer(values.limit, '--limit', 1, 50);
  if (operation === 'annotate' && typeof request.text !== 'string') throw Error('knowledge annotate requires --text TEXT.');
  if (['annotate', 'forget', 'relate'].includes(operation) && !request.nodeId) throw Error('This knowledge action requires --node-id ID.');
  if (operation === 'relate' && (!request.target || !request.relation)) throw Error('knowledge relate requires --target ID and --relation NAME.');
  if (operation === 'import_ontology' && (!payload || !Array.isArray(payload.classes) || !Array.isArray(payload.relations))) throw Error('Ontology input must contain classes and relations arrays.');
  if (operation === 'import' && !payload) throw Error('knowledge import requires --input GRAPH.json.');
  if (MUTATIONS.has(operation)) {
    const detail = {
      workspace: root, project, operation,
      currentRevision: current?.revision || null,
      ...(operation === 'refresh' ? { scanLimit: 512, derivedGraphWrite: 'workspace native state' } : {}),
      ...(payload ? { inputBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8') } : {}),
      ...(operation === 'annotate' ? { nodeId: request.nodeId, textCharacters: request.text.length } : {}),
      ...(operation === 'relate' ? { source: request.nodeId, relation: request.relation, target: request.target } : {}),
    };
    if (!await confirm({ title: 'RabbitHole project knowledge ' + operation, detail: JSON.stringify(detail, null, 2), prompt: 'Apply this local project knowledge operation?' })) throw Error('Project knowledge change was not approved.');
  }
  const result = await worker.dispatch(request);
  if (operation === 'refresh') return summary(result);
  if (operation === 'export' && output) {
    return { path: await writeNew(output, JSON.stringify(result, null, 2) + '\n'), project, revision: result.revision, nodes: result.nodes.length, edges: result.edges.length };
  }
  return result;
}

async function fsRealpath(value) { return require('node:fs/promises').realpath(value); }
async function writeNew(target, content) {
  const absolute = path.resolve(target);
  await require('node:fs/promises').writeFile(absolute, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return absolute;
}
function integer(value, label, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw Error(label + ' must be an integer from ' + min + ' to ' + max + '.');
  return number;
}

module.exports = { run };
