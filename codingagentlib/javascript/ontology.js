'use strict';

const FORMAT = 'codingagentlib/agent-ontology-v1';
const MAX_TERMS = 500;
const cleanText = (value, label, max) => {
  if (typeof value !== 'string' || value.length > max) throw Error(label + ' must be a string of at most ' + max + ' characters.');
  return value.trim();
};

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== FORMAT || value.version !== 1 || !Array.isArray(value.terms) || value.terms.length > MAX_TERMS) throw Error('Unsupported or invalid agent ontology.');
  if (Object.keys(value).some(key => !['format', 'version', 'terms'].includes(key))) throw Error('Agent ontology contains an unsupported field.');
  const ids = new Set(), labels = new Map();
  const terms = value.terms.map((term, index) => {
    if (!term || typeof term !== 'object' || Array.isArray(term)) throw Error('Ontology term ' + index + ' is invalid.');
    if (Object.keys(term).some(key => !['id', 'preferred', 'aliases', 'definition', 'parentId'].includes(key))) throw Error('Ontology term ' + index + ' contains an unsupported field.');
    const id = cleanText(term.id, 'Ontology term ID', 100);
    const preferred = cleanText(term.preferred, 'Ontology preferred term', 160);
    const definition = cleanText(term.definition === undefined ? '' : term.definition, 'Ontology definition', 2000);
    if (!/^[a-z0-9][a-z0-9._:-]{0,99}$/i.test(id) || !preferred || ids.has(id.toLowerCase())) throw Error('Ontology contains an invalid or duplicate concept ID.');
    const aliasInput = term.aliases === undefined ? [] : term.aliases;
    if (!Array.isArray(aliasInput) || aliasInput.length > 30) throw Error('Ontology aliases must be an array of at most 30 terms.');
    const aliases = [];
    const seenAliases = new Set();
    for (const rawAlias of aliasInput) {
      const alias = cleanText(rawAlias, 'Ontology alias', 160);
      const key = alias.toLocaleLowerCase();
      if (alias && !seenAliases.has(key)) aliases.push(alias);
      if (alias) seenAliases.add(key);
    }
    for (const label of [preferred, ...aliases]) {
      const key = label.toLocaleLowerCase();
      if (labels.has(key) && labels.get(key) !== id.toLowerCase()) throw Error('Ontology term "' + label + '" maps to more than one concept.');
      labels.set(key, id.toLowerCase());
    }
    ids.add(id.toLowerCase());
    const parentId = term.parentId === undefined || term.parentId === null || term.parentId === '' ? '' : cleanText(term.parentId, 'Ontology parent ID', 100);
    return { id, preferred, aliases, definition, ...(parentId ? { parentId } : {}) };
  });
  const byId = new Map(terms.map(term => [term.id.toLowerCase(), term]));
  for (const term of terms) if (term.parentId && (!byId.has(term.parentId.toLowerCase()) || term.parentId.toLowerCase() === term.id.toLowerCase())) throw Error('Ontology term ' + term.id + ' has an invalid parent concept.');
  for (const term of terms) {
    const visited = new Set([term.id.toLowerCase()]);
    let parent = term.parentId && byId.get(term.parentId.toLowerCase());
    while (parent) {
      if (visited.has(parent.id.toLowerCase())) throw Error('Ontology parent relationships must be acyclic.');
      visited.add(parent.id.toLowerCase());
      parent = parent.parentId && byId.get(parent.parentId.toLowerCase());
    }
  }
  return { format: FORMAT, version: 1, terms };
}

function lookup(ontology, query) {
  const schema = normalize(ontology);
  if (query === undefined || query === null || query === '') return null;
  if (typeof query !== 'string') throw Error('Ontology lookup query must be text.');
  const key = query.trim().toLocaleLowerCase();
  if (!key) return null;
  return schema.terms.find(term => term.id.toLocaleLowerCase() === key || term.preferred.toLocaleLowerCase() === key || term.aliases.some(alias => alias.toLocaleLowerCase() === key)) || null;
}

function mapTerm(ontology, query) {
  const term = lookup(ontology, query);
  return term ? { conceptId: term.id, preferred: term.preferred, matched: query, definition: term.definition } : null;
}

function mcpService(getOntology) {
  return {
    name: 'agent-ontology',
    tools: [
      { name: 'agent_ontology', description: 'Read or search the active agent resource ontology and term mappings.', inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional concept ID, preferred term, or alias.' } } } },
    ],
    resources: [{ uri: 'rabbithole://agent-resources/ontology', name: 'Agent resource ontology', mimeType: 'application/json' }],
    async callTool(name, args = {}) {
      if (name !== 'agent_ontology') throw Error('Unknown agent ontology tool.');
      const ontology = normalize(await getOntology());
      if (args.query === undefined) return ontology;
      return mapTerm(ontology, args.query);
    },
    async readResource(uri) {
      if (uri !== 'rabbithole://agent-resources/ontology') throw Error('Unknown agent ontology resource.');
      return normalize(await getOntology());
    },
  };
}

module.exports = { FORMAT, MAX_TERMS, normalize, lookup, mapTerm, mcpService };
