'use strict';

const StructuredOutput = require('./structured-output.cjs');

const MAX_MODEL_CALLS = 20;
const TOOL_DEFINITIONS = [{
  name: 'generate_structured_output',
  description: 'Ask a bounded, tool-free nested model call for JSON matching a supplied schema. The result is untrusted data and does not execute or grant permissions.',
  parameters: { type: 'object', required: ['prompt', 'schema'], properties: {
    prompt: { type: 'string', minLength: 1, maxLength: 64_000 },
    schema: { type: 'object' },
    context: {},
    maxAttempts: { type: 'integer', minimum: 1, maximum: 3 },
  }, additionalProperties: false },
}];
const TOOL_NAMES = TOOL_DEFINITIONS.map(tool => tool.name);

class StructuredOutputHost {
  constructor({ model, notify = () => {}, maxModelCalls = MAX_MODEL_CALLS } = {}) {
    if (typeof model !== 'function' || !Number.isSafeInteger(maxModelCalls) || maxModelCalls < 1 || maxModelCalls > MAX_MODEL_CALLS) throw Error('Structured output host requires a model and a 1..20 nested call limit.');
    this.model = model;
    this.notify = notify;
    this.maxModelCalls = maxModelCalls;
    this.modelCalls = 0;
  }

  async execute(name, args, { mode = 'build', signal } = {}) {
    if (!TOOL_NAMES.includes(name)) throw Error('Unknown structured output operation.');
    const result = await StructuredOutput.generateStructuredOutput({
      prompt: args.prompt,
      schema: args.schema,
      context: args.context ?? null,
      maxAttempts: args.maxAttempts ?? 2,
      maxOutputBytes: 64_000,
      signal,
      model: async (request, options) => {
        if (this.modelCalls >= this.maxModelCalls) throw Error('Structured output nested model-call budget is exhausted.');
        this.modelCalls++;
        return this.model({ ...request, executionMode: { mode }, permissions: { allowEdits: false, allowCommands: false }, events: [], tools: [] }, options.signal);
      },
    });
    this.notify({ kind: 'status', text: `Structured output ${result.status} after ${result.attempts} attempt(s).` });
    return result;
  }
}

module.exports = { StructuredOutputHost, TOOL_DEFINITIONS, TOOL_NAMES, MAX_MODEL_CALLS };
