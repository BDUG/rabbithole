'use strict';

const FORMAT = 'rabbithole-resource-profile/v1';
const Ontology = require('../../javascript/ontology.js');
const MAX_BYTES = 12 * 1024 * 1024;
const LIMITS = Object.freeze({ skills: 50, agents: 30, workflows: 50 });

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== FORMAT) {
    throw Error('Unsupported resource profile format.');
  }
  const allowedFields = ['format', 'id', 'name', 'skills', 'agents', 'workflows', 'ontology'];
  if (Object.keys(value).some(key => !allowedFields.includes(key))) {
    throw Error('Resource profile contains unsupported fields.');
  }
  if (value.name !== undefined && value.name !== null && typeof value.name !== 'string') {
    throw Error('Resource profile name must be text.');
  }
  if (typeof value.id !== 'string') throw Error('Resource profile ID is invalid.');

  const name = (value.name || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'Resource profile';
  const result = {
    format: FORMAT,
    id: value.id.trim(),
    name,
    skills: [],
    agents: [],
    workflows: [],
    ...(value.ontology === undefined ? {} : { ontology: Ontology.normalize(value.ontology) }),
  };
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(result.id)) {
    throw Error('Resource profile ID is invalid.');
  }
  for (const [kind, limit] of Object.entries(LIMITS)) {
    const items = value[kind];
    if (!Array.isArray(items)) throw Error('Resource profile ' + kind + ' list must be an array.');
    if (items.length > limit) throw Error('Resource profile ' + kind + ' list exceeds its supported size of ' + limit + '.');
    const seen = new Set();
    result[kind] = items.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw Error('Resource profile entry is invalid.');
      }
      if (Object.keys(item).some(key => !['id', 'description', 'content'].includes(key))) {
        throw Error('Resource profile entry contains unsupported fields.');
      }
      const id = item.id;
      const description = item.description === undefined ? '' : item.description;
      const content = item.content;
      if (typeof id !== 'string' || typeof description !== 'string' || typeof content !== 'string') {
        throw Error('Resource profile entry fields must be text.');
      }
      if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(id) || seen.has(id.toLowerCase())) {
        throw Error('Resource profile contains an invalid or duplicate ID.');
      }
      if (description.length > 1000 || !content.trim() || Buffer.byteLength(content, 'utf8') > 64 * 1024) {
        throw Error('Resource profile entry content is invalid or too large.');
      }
      seen.add(id.toLowerCase());
      return { id, description, content };
    });
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_BYTES) {
    throw Error('Resource profile exceeds its 12 MiB size limit.');
  }
  return result;
}

function create(name, catalog, id = 'agent-resources') {
  return normalize({
    format: FORMAT,
    id,
    name,
    skills: (catalog.skills || []).filter(item => item.source === 'global').map(item => ({ id: item.id, description: item.description, content: item.content })),
    agents: (catalog.agents || []).filter(item => item.source === 'global').map(item => ({ id: item.id, description: item.description, content: item.content })),
    workflows: (catalog.workflows || []).filter(item => item.source === 'global').map(item => ({ id: item.id, description: item.description, content: item.content })),
    ontology: catalog.ontology || { format: Ontology.FORMAT, version: 1, terms: [] },
  });
}

module.exports = { FORMAT, MAX_BYTES, normalize, create };
