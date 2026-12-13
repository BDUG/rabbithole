'use strict';

const MAX_RESULT_BYTES = 16_000;
const MAX_RESULTS = 20;
const shared = require('../../javascript/tool-discovery.js');
const definition = Object.freeze({
  name: 'discover_host_tools',
  description: 'Inspect the currently connected host tool catalog by purpose group, focused query, or exact names. Returns bounded definitions only; it does not enable or execute tools.',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      listGroups: { type: 'boolean' },
      group: { type: 'string', maxLength: 40 },
      query: { type: 'string', maxLength: 4000 },
      names: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 120 } },
      offset: { type: 'integer', minimum: 0, maximum: 1000000 },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    },
  },
});

const note = 'Descriptions only. Discovery does not grant permissions or execute tools. Definitions must remain present in the current turn catalog and pass normal host authorization before execution.';
const byteLength = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

function search(definitions, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Tool discovery arguments must be an object.');
  const catalog = (Array.isArray(definitions) ? definitions : []).filter(item => item && typeof item.name === 'string' && item.name !== definition.name);
  const result = shared.search(catalog, args);
  const output = { ...result, catalogSize: catalog.length, note };
  if (byteLength(output) <= MAX_RESULT_BYTES) return output;

  if (output.stage === 'groups') {
    const groups = [...output.groups];
    while (groups.length && byteLength({ ...output, groups, truncated: true, omitted: output.groups.length - groups.length }) > MAX_RESULT_BYTES) groups.pop();
    return { ...output, groups, truncated: groups.length < output.groups.length, omitted: output.groups.length - groups.length };
  }

  const tools = [...(output.tools || [])];
  while (tools.length && byteLength({ ...output, tools, truncated: true, omitted: (output.tools || []).length - tools.length }) > MAX_RESULT_BYTES) tools.pop();
  const omitted = (output.tools || []).length - tools.length;
  return { ...output, tools, truncated: omitted > 0, omitted };
}

module.exports = { MAX_RESULTS, MAX_RESULT_BYTES, definition, search };
