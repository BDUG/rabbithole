/* Graphical agent flows are portable inert definitions; only legacy tool flows are executable. */
(function (root) {
  'use strict';

  const copy = value => JSON.parse(JSON.stringify(value));
  const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
  const RESOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  const MCP_REF = /^([A-Za-z0-9][A-Za-z0-9_-]{0,79})\/([A-Za-z0-9][A-Za-z0-9._/-]{0,119})$/;
  const tools = ['list_files', 'read_file', 'search', 'write_file', 'replace_text', 'apply_edits', 'delete_file', 'restore_file', 'list_scripts', 'write_script', 'read_script', 'delete_script', 'run_command', 'run_script', 'read_command_output', 'changes'];
  const Checks = root.SuiteAgentChecks || (typeof require === 'function' ? require('../../codingagentlib/javascript/checks.js') : null);
  const validId = value => typeof value === 'string' && ID.test(value);
  function inputMatches(type, value) {
    if (type === 'array') return Array.isArray(value);
    if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
    return typeof value === type;
  }
  function containsCredentialField(value) {
    if (Array.isArray(value)) return value.some(containsCredentialField);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, item]) =>
      /(?:api[_-]?key|password|secret|authorization|cookie|token|credential|private[_-]?key)/i.test(key) ||
      containsCredentialField(item),
    );
  }
  function assertCredentialFree(value) {
    if (containsCredentialField(value)) {
      throw Error('Remove credential-like fields before sharing this workflow.');
    }
    return value;
  }

  function references(value, inputs, visit = null) {
    if (Array.isArray(value)) {
      value.forEach(item => references(item, inputs, visit));
      return;
    }
    if (!value || typeof value !== 'object') return;

    if ('$step' in value) {
      const hasUnexpectedKey = Object.keys(value).some(key => !['$step', 'path'].includes(key));
      const invalidPath = value.path !== undefined &&
        (typeof value.path !== 'string' || value.path && !value.path.startsWith('/'));
      if (hasUnexpectedKey || !validId(value.$step) || invalidPath) {
        throw Error('Invalid step reference');
      }
      Checks.validate([{ path: value.path || '', op: 'exists', value: true }]);
      visit?.(value.$step);
      return;
    }

    if ('$input' in value) {
      if (Object.keys(value).length !== 1 || !validId(value.$input) ||
          inputs && !Object.hasOwn(inputs, value.$input)) {
        throw Error('Referenced workflow input is missing');
      }
      return;
    }

    Object.values(value).forEach(item => references(item, inputs, visit));
  }

  function validateInputs(inputs) {
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
      throw Error('Flow inputs must be an object');
    }
    for (const [id, input] of Object.entries(inputs)) {
      const validType = input && ['string', 'number', 'boolean', 'object', 'array'].includes(input.type);
      const validRequired = input?.required === undefined || typeof input.required === 'boolean';
      if (!validId(id) || !validType || !validRequired) {
        throw Error('Use named, typed workflow inputs');
      }
      if (Object.hasOwn(input, 'default') && !inputMatches(input.type, input.default)) {
        throw Error('Input default does not match its type');
      }
    }
  }

  function validate(raw) {
    if (!Checks || !Checks.jsonValue(raw)) {
      throw Error('Skill flows require finite JSON data');
    }
    const supportedFormat =
      raw?.format === 'codingagentlib/skill-flow-v1' && raw.version === 1 ||
      raw?.format === 'codingagentlib/skill-flow-v2' && raw.version === 2;
    const validMetadata = typeof raw?.name === 'string' && raw.name.trim() && raw.name.length <= 200 &&
      typeof raw.description === 'string' && raw.description.length <= 2000;
    const validGraph = Array.isArray(raw?.nodes) && raw.nodes.length > 0 && raw.nodes.length <= 64 &&
      Array.isArray(raw.edges) && raw.edges.length <= 256;
    if (!supportedFormat || !validMetadata || !validGraph || JSON.stringify(raw).length > 500000) {
      throw Error('Use a named skill flow with 1–64 nodes and at most 256 links');
    }
    const value = copy(raw), ids = new Set();
    for (const node of value.nodes) {
      const validPosition = node?.position && Number.isFinite(node.position.x) &&
        Number.isFinite(node.position.y) && Math.abs(node.position.x) <= 20000 &&
        Math.abs(node.position.y) <= 20000;
      const validLabel = typeof node?.label === 'string' && node.label.trim() && node.label.length <= 200;
      if (!node || !validId(node.id) || ids.has(node.id) ||
          !['agent', 'skill', 'tool', 'mcp'].includes(node.kind) || !validLabel || !validPosition) {
        throw Error('Invalid/duplicate flow node');
      }
      ids.add(node.id);
      if (node.kind === 'tool') {
        const validArguments = node.args && typeof node.args === 'object' && !Array.isArray(node.args);
        const validChecks = node.checks === undefined || Array.isArray(node.checks);
        if (!tools.includes(node.tool) || !validArguments || !validChecks) {
          throw Error('Choose a supported tool and JSON argument object');
        }
        references(node.args, value.inputs);
        Checks.validate(node.checks);
        references(node.checks || [], value.inputs);
      } else if (node.kind === 'skill') {
        const validScope = node.scope === undefined || ['step', 'downstream'].includes(node.scope);
        if (!RESOURCE_ID.test(node.skillId || '') || !Number.isSafeInteger(node.revision) ||
            node.revision < 1 || !validScope) {
          throw Error('Skill nodes need a local skill ID and pinned positive revision');
        }
      } else if (node.kind === 'agent') {
        const validArguments = node.args && typeof node.args === 'object' && !Array.isArray(node.args);
        if (!RESOURCE_ID.test(node.agentId || '') || !validArguments) {
          throw Error('Agent nodes need an agent ID and JSON arguments');
        }
        references(node.args, value.inputs);
      } else {
        const validToolName = typeof node.toolName === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(node.toolName);
        const validArguments = node.args && typeof node.args === 'object' && !Array.isArray(node.args);
        if (!validId(node.serverId) || !validToolName || !validArguments) {
          throw Error('MCP nodes need a server ID, tool name and JSON arguments');
        }
      }
    }
    const pairs = new Set();
    for (const edge of value.edges) {
      if (!edge || !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target ||
          pairs.has(edge.source + '>' + edge.target)) {
        throw Error('Invalid or duplicate flow link');
      }
      pairs.add(edge.source + '>' + edge.target);
    }
    validateInputs(value.inputs);
    if (value.version === 1 && value.nodes.some(node => node.kind === 'skill' && node.scope === 'step')) {
      throw Error('Step-scoped skills require skill-flow-v2');
    }
    order(value);
    return value;
  }

  function connections(value) {
    const result = value.edges.map(copy);
    const availableSteps = new Set(
      value.nodes.filter(node => node.kind !== 'skill').map(node => node.id),
    );
    const connectionKeys = new Set(
      result.map(edge => edge.source + '>' + edge.target),
    );
    for (const node of value.nodes) {
      if (node.kind === 'skill') continue;
      const inputs = node.kind === 'tool' ? [node.args, node.checks || []] : [node.args];
      for (const item of inputs) {
        references(item, value.inputs, id => {
          if (!availableSteps.has(id)) throw Error('Referenced workflow step is missing');
          const key = id + '>' + node.id;
          if (connectionKeys.has(key)) return;
          result.push({ source: id, target: node.id });
          connectionKeys.add(key);
        });
      }
    }
    return result;
  }

  function order(value) {
    const incoming = new Map(value.nodes.map(node => [node.id, 0]));
    const outgoing = new Map(value.nodes.map(node => [node.id, []]));
    for (const edge of connections(value)) {
      incoming.set(edge.target, incoming.get(edge.target) + 1);
      outgoing.get(edge.source).push(edge.target);
    }
    const queue = value.nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
    const result = [];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor];
      result.push(id);
      for (const target of outgoing.get(id)) {
        incoming.set(target, incoming.get(target) - 1);
        if (incoming.get(target) === 0) queue.push(target);
      }
    }
    if (result.length !== value.nodes.length) {
      throw Error('Flow contains a dependency cycle');
    }
    return result;
  }

  function validateWorkflow(value) {
    const supportedFormat = value &&
      ['suite-tool-workflow/v1', 'suite-tool-workflow/v2'].includes(value.format);
    if (!supportedFormat || !Checks || !Checks.jsonValue(value)) {
      throw Error('Choose a finite versioned tool workflow');
    }
    if (['name', 'description'].some(key =>
      typeof value[key] !== 'string' || !value[key].trim())) {
      throw Error('Workflow needs a name and description');
    }
    const inputs = value.inputs === undefined ? {} : value.inputs;
    validateInputs(inputs);
    if (!Array.isArray(value.steps) || !value.steps.length) {
      throw Error('Workflow needs tool steps');
    }
    const seen = new Set();
    for (const step of value.steps) {
      const validArguments = step?.args && typeof step.args === 'object' && !Array.isArray(step.args);
      if (!step || !validId(step.id) || seen.has(step.id) ||
          !tools.includes(step.tool) || !validArguments) {
        throw Error('Invalid workflow step');
      }
      const pins = step.skills === undefined ? [] : step.skills;
      const supportsPins = value.format === 'suite-tool-workflow/v2';
      if (!Array.isArray(pins) || pins.length > 32 || pins.length && !supportsPins) {
        throw Error('Pinned skills require workflow v2, with at most 32 pins per step');
      }
      const pinned = new Set();
      for (const pin of pins) {
        if (!pin || !validId(pin.id) || pinned.has(pin.id) ||
            !Number.isSafeInteger(pin.revision) || pin.revision < 1) {
          throw Error('Invalid/duplicate pinned skill');
        }
        pinned.add(pin.id);
      }
      const visit = id => {
        if (!seen.has(id)) throw Error('Step references must identify an earlier step');
      };
      references(step.args, inputs, visit);
      Checks.validate(step.checks === null ? undefined : step.checks);
      references(step.checks || [], inputs, visit);
      seen.add(step.id);
    }
    return copy(value);
  }

  function validateAgentWorkflow(value) {
    const validMetadata = value && value.format === 'rabbithole-agent-workflow/v1' && Checks &&
      Checks.jsonValue(value) && RESOURCE_ID.test(value.id || '') &&
      typeof value.name === 'string' && value.name.trim() &&
      typeof value.description === 'string' && Array.isArray(value.steps) &&
      value.steps.length > 0 && value.steps.length <= 64;
    if (!validMetadata) {
      throw Error('Choose a named RabbitHole agent workflow with 1–64 steps');
    }
    validateInputs(value.inputs || {});
    const ids = new Set();
    for (const step of value.steps) {
      const validArguments = step?.args && typeof step.args === 'object' && !Array.isArray(step.args);
      const validDependencies = Array.isArray(step?.dependsOn) && step.dependsOn.every(validId);
      if (!step || !validId(step.id) || ids.has(step.id) ||
          !['agent', 'skill', 'tool', 'mcp'].includes(step.kind) ||
          typeof step.ref !== 'string' || !step.ref.trim() ||
          !validArguments || !validDependencies) {
        throw Error('Invalid RabbitHole agent workflow step');
      }
      if ((step.kind === 'agent' || step.kind === 'skill') && !RESOURCE_ID.test(step.ref)) {
        throw Error('Agent and skill steps require a resource ID');
      }
      if (step.kind === 'tool' && !tools.includes(step.ref)) {
        throw Error('Choose a supported native tool');
      }
      if (step.kind === 'mcp' && !MCP_REF.test(step.ref)) {
        throw Error('MCP step refs must use server-id/tool-name');
      }
      ids.add(step.id);
    }
    const seen = new Set();
    for (const step of value.steps) {
      const hasInvalidDependency = step.dependsOn.some(id =>
        !ids.has(id) || id === step.id || !seen.has(id));
      if (hasInvalidDependency) {
        throw Error('Workflow steps must be ordered after their dependencies');
      }
      references(step.args, value.inputs || {}, id => {
        if (!seen.has(id) || !step.dependsOn.includes(id)) {
          throw Error('Step references need an earlier dependency');
        }
      });
      seen.add(step.id);
    }
    return copy(value);
  }

  function workflow(raw) {
    const flow = validate(raw);
    const ids = order(flow);
    const byId = new Map(flow.nodes.map(node => [node.id, node]));
    const edges = connections(flow);
    const incomingEdges = new Map(flow.nodes.map(node => [node.id, []]));
    for (const edge of edges) incomingEdges.get(edge.target).push(edge);

    if (flow.nodes.some(node => node.kind === 'agent' || node.kind === 'mcp')) {
      const steps = ids.map(id => {
        const node = byId.get(id);
        const ref = node.kind === 'skill'
          ? node.skillId
          : node.kind === 'agent'
            ? node.agentId
            : node.kind === 'tool'
              ? node.tool
              : node.serverId + '/' + node.toolName;
        const args = node.kind === 'skill'
          ? { revision: node.revision, scope: node.scope || 'downstream' }
          : node.args || {};
        return {
          id: node.id,
          kind: node.kind,
          ref,
          args,
          dependsOn: incomingEdges.get(id).map(edge => edge.source),
        };
      });
      const generatedId = flow.name.toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
      const workflowId = flow.id || generatedId || 'agent-workflow';
      return validateAgentWorkflow({
        format: 'rabbithole-agent-workflow/v1',
        id: workflowId,
        name: flow.name,
        description: flow.description,
        inputs: flow.inputs,
        steps,
      });
    }

    const steps = [];
    const skills = new Map();
    for (const id of ids) {
      const node = byId.get(id);
      const prerequisites = new Map();
      for (const edge of incomingEdges.get(id)) {
        for (const pin of skills.get(edge.source) || []) {
          const sourceNode = byId.get(edge.source);
          if (sourceNode.kind === 'tool' && pin.scope === 'step') continue;
          const existing = prerequisites.get(pin.id);
          if (existing && existing.revision !== pin.revision) {
            throw Error('Conflicting pinned skill revisions');
          }
          prerequisites.set(pin.id, {
            ...pin,
            scope: existing?.scope === 'downstream' ? 'downstream' : pin.scope,
          });
        }
      }

      if (node.kind === 'skill') {
        const old = prerequisites.get(node.skillId);
        if (old && old.revision !== node.revision) {
          throw Error('Conflicting pinned skill revisions');
        }
        prerequisites.set(node.skillId, {
          id: node.skillId,
          revision: node.revision,
          scope: old?.scope === 'downstream' ? 'downstream' : node.scope || 'downstream',
        });
      } else {
        const step = {
          id: node.id,
          tool: node.tool,
          args: node.args,
          checks: node.checks || [],
        };
        if (prerequisites.size) {
          step.skills = [...prerequisites.values()].map(({ id: skillId, revision }) => ({
            id: skillId,
            revision,
          }));
        }
        steps.push(step);
      }
      skills.set(id, [...prerequisites.values()]);
    }
    if (!steps.length) {
      throw Error('Add at least one tool step before exporting a runnable tool workflow');
    }
    return validateWorkflow({
      format: steps.some(step => step.skills?.length)
        ? 'suite-tool-workflow/v2'
        : 'suite-tool-workflow/v1',
      name: flow.name,
      description: flow.description.trim() ? flow.description : 'Reviewed graphical skill flow',
      inputs: flow.inputs,
      steps,
    });
  }

  function fromWorkflow(value) {
    if (value?.format === 'rabbithole-agent-workflow/v1') {
      validateAgentWorkflow(value);
      const nodes = [];
      const edges = [];
      value.steps.forEach((step, index) => {
        const common = {
          id: step.id,
          label: step.label || step.ref,
          position: {
            x: 60 + (index % 3) * 270,
            y: 70 + Math.floor(index / 3) * 150,
          },
        };
        if (step.kind === 'skill') {
          nodes.push({
            ...common,
            kind: 'skill',
            skillId: step.ref,
            revision: step.args.revision || 1,
            scope: step.args.scope || 'downstream',
          });
        } else if (step.kind === 'agent') {
          nodes.push({ ...common, kind: 'agent', agentId: step.ref, args: step.args });
        } else if (step.kind === 'mcp') {
          const [, serverId, toolName] = step.ref.match(MCP_REF);
          nodes.push({ ...common, kind: 'mcp', serverId, toolName, args: step.args });
        } else {
          nodes.push({ ...common, kind: 'tool', tool: step.ref, args: step.args, checks: [] });
        }
        for (const dependency of step.dependsOn) edges.push({ source: dependency, target: step.id });
      });
      const hasStepScopedSkill = value.steps.some(
        step => step.kind === 'skill' && step.args.scope === 'step',
      );
      return validate({
        format: hasStepScopedSkill ? 'codingagentlib/skill-flow-v2' : 'codingagentlib/skill-flow-v1',
        version: hasStepScopedSkill ? 2 : 1,
        id: value.id,
        name: value.name,
        description: value.description,
        inputs: value.inputs || {},
        nodes,
        edges,
      });
    }

    value = validateWorkflow(value);
    const nodes = [];
    const edges = [];
    const occupied = new Set(value.steps.map(step => step.id));
    let previous = null;
    value.steps.forEach((step, index) => {
      for (const [pinIndex, pin] of (step.skills || []).entries()) {
        let id = 'skill_' + index + '_' + pinIndex;
        while (occupied.has(id)) id += 'x';
        occupied.add(id);
        nodes.push({
          id,
          kind: 'skill',
          label: pin.id,
          skillId: pin.id,
          revision: pin.revision,
          scope: 'step',
          position: { x: 30 + pinIndex * 250, y: index * 170 },
        });
        edges.push({ source: id, target: step.id });
      }
      nodes.push({
        id: step.id,
        kind: 'tool',
        label: step.tool,
        tool: step.tool,
        args: step.args,
        checks: step.checks || [],
        position: { x: 320, y: index * 170 },
      });
      if (previous) edges.push({ source: previous, target: step.id });
      previous = step.id;
    });
    const hasSkills = nodes.some(node => node.kind === 'skill');
    return validate({
      format: hasSkills ? 'codingagentlib/skill-flow-v2' : 'codingagentlib/skill-flow-v1',
      version: hasSkills ? 2 : 1,
      name: value.name,
      description: value.description,
      inputs: value.inputs || {},
      nodes,
      edges,
    });
  }

  function resourceProfile(flow, rawId) {
    const definition = workflow(flow);
    const idSource = rawId || flow.id || flow.name;
    const id = idSource.toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63) || 'agent-workflow';
    const content = JSON.stringify({ ...definition, id });
    if (new TextEncoder().encode(content).byteLength > 64 * 1024) {
      throw Error('Workflow is too large for a Configurator resource profile (64 KiB maximum).');
    }
    assertCredentialFree(definition);
    return {
      format: 'rabbithole-resource-profile/v1',
      id: 'client-' + id.slice(0, 55),
      name: flow.name + ' resources',
      skills: [],
      agents: [],
      workflows: [{ id, description: flow.description, content }],
    };
  }

  function demo() {
    return validate({
      format: 'codingagentlib/skill-flow-v1',
      version: 1,
      id: 'inspect-verify',
      name: 'Inspect and verify',
      description: 'Read source, then inspect workspace changes. No steps run while designing.',
      inputs: {},
      nodes: [
        {
          id: 'read',
          kind: 'tool',
          label: 'Read source',
          tool: 'read_file',
          args: { path: 'README.md' },
          position: { x: 60, y: 80 },
        },
        {
          id: 'inspect',
          kind: 'tool',
          label: 'Inspect changes',
          tool: 'changes',
          args: {},
          position: { x: 400, y: 220 },
        },
      ],
      edges: [{ source: 'read', target: 'inspect' }],
    });
  }

  const api = {
    validate,
    validateWorkflow,
    validateAgentWorkflow,
    workflow,
    fromWorkflow,
    resourceProfile,
    assertCredentialFree,
    order,
    connections,
    demo,
    tools,
    copy,
  };
  root.SkillFlowModel = api;
  if (typeof module === 'object') module.exports = api;
})(typeof window === 'object' ? window : globalThis);
