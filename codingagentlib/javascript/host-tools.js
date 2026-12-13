'use strict';

const contracts = require('./contracts.js');

const FORMAT = 'codingagentlib/host-tool-adapter-v1';
const ID = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_TOOLS = 16;
const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 64 * 1024;
const byteLength = value => new TextEncoder().encode(value).length;
const clone = value => JSON.parse(JSON.stringify(value));
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};

function createHostToolAdapter({ id, tools, execute, dispose = async () => {} } = {}) {
  if (typeof id !== 'string' || !ID.test(id) || !Array.isArray(tools) || tools.length < 1 || tools.length > MAX_TOOLS || typeof execute !== 'function') {
    throw Error('Host tool adapter requires a short lowercase ID, 1..16 definitions, and an execute callback.');
  }
  if (typeof dispose !== 'function') throw Error('Host tool adapter dispose must be a function.');
  const prefix = 'adapter_' + id + '_';
  const names = new Set();
  const definitions = tools.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Host tool definition ' + index + ' must be an object.');
    const definition = clone(value);
    contracts.contract('ToolDefinition', definition);
    contracts.checkSchema(definition.parameters);
    if (definition.parameters.type !== 'object') throw Error('Host tool parameters must use an object schema.');
    if (!definition.name.startsWith(prefix) || definition.name.length > 100
        || !/^[A-Za-z0-9_.-]+$/.test(definition.name) || names.has(definition.name)) {
      throw Error('Host tool names must be unique and start with ' + prefix + '.');
    }
    if (!['read', 'edits', 'commands'].includes(definition.permission)) throw Error('Host tool ' + definition.name + ' requires read, edits, or commands permission.');
    names.add(definition.name);
    return freeze(definition);
  });
  if (byteLength(JSON.stringify(definitions)) > 64 * 1024) throw Error('Host tool definitions exceed 64 KiB.');
  const byName = new Map(definitions.map(definition => [definition.name, definition]));
  let closed = false;
  let disposePromise = null;
  const adapter = {
    format: FORMAT,
    id,
    definitions: Object.freeze(definitions),
    async execute(name, args, context = {}) {
      if (closed) throw Error('Host tool adapter is closed.');
      if (!context || typeof context !== 'object' || Array.isArray(context)) throw Error('Host tool execution context must be an object.');
      const definition = byName.get(name);
      if (!definition) throw Error('Host tool is not registered by this adapter.');
      const boundedArgs = clone(args);
      if (!boundedArgs || typeof boundedArgs !== 'object' || Array.isArray(boundedArgs)) throw Error('Host tool arguments must be an object.');
      if (byteLength(JSON.stringify(boundedArgs)) > MAX_ARGUMENT_BYTES) throw Error('Host tool arguments exceed 64 KiB.');
      contracts.validate(definition.parameters, boundedArgs);
      if (context.signal?.aborted) throw context.signal.reason || Error('Host tool call cancelled.');
      if (definition.permission === 'edits' && context.permissions?.allowEdits !== true
        || definition.permission === 'commands' && context.permissions?.allowCommands !== true) {
        throw Error('Host tool permission is not enabled for this session.');
      }
      const result = await execute(name, boundedArgs, { ...context, adapterId: id });
      if (result === undefined) throw Error('Host tool callback returned no result.');
      let serialized;
      try { serialized = JSON.stringify(result); } catch { throw Error('Host tool result must be JSON data.'); }
      if (serialized === undefined || byteLength(serialized) > MAX_RESULT_BYTES) throw Error('Host tool result exceeds 64 KiB or is not JSON data.');
      return JSON.parse(serialized);
    },
    coreTools() {
      return definitions.map(definition => ({
        ...clone(definition),
        execute: (args, coreContext = {}) => adapter.execute(definition.name, args, {
          ...coreContext,
          adapterId: id,
          permissions: coreContext.permissions || {},
          signal: coreContext.signal,
        }),
      }));
    },
    close() {
      if (!disposePromise) {
        closed = true;
        disposePromise = Promise.resolve().then(() => dispose({ adapterId: id }));
      }
      return disposePromise;
    },
  };
  return Object.freeze(adapter);
}

module.exports = { FORMAT, MAX_TOOLS, MAX_ARGUMENT_BYTES, MAX_RESULT_BYTES, createHostToolAdapter };
