'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RagIntegrations, PROFILE_TOOL_NAMES, PROFILE_TOOL_SCHEMA, credentialKey } = require('../src/rag-integrations.cjs');

function fixture() {
  const saved = new Map();
  const profiles = {
    handbook: {
      id: 'handbook', name: 'Engineering handbook', provider: 'qdrant', endpoint: 'https://rag.example', collection: 'handbook', namespace: 'engineering',
      searchMode: 'dense', topK: 7, minScore: 0.25, embeddingEndpoint: 'https://embed.example/v1', embeddingModel: 'embed-small',
    },
    incidents: {
      id: 'incidents', name: 'Incident archive', provider: 'qdrant', endpoint: 'https://incidents.example', collection: 'incidents', namespace: 'ops',
      searchMode: 'hybrid', topK: 4, minScore: 0,
    },
  };
  const values = { 'research.rag.provider': 'qdrant', 'research.rag.endpoint': '', 'research.rag.timeoutMs': 5000, 'research.rag.allowLocalhost': true };
  const context = {
    globalState: { get: (_key, fallback) => profiles || fallback },
    secrets: { get: async key => saved.get(key) || '' },
  };
  const vscode = { workspace: { getConfiguration: () => ({ get: (key, fallback) => values[key] ?? fallback }) } };
  saved.set(credentialKey('qdrant', profiles.handbook.endpoint, 'handbook'), 'retrieval-secret');
  saved.set(credentialKey('embedding:qdrant', profiles.handbook.embeddingEndpoint, 'handbook'), 'embedding-secret');
  const integrations = new RagIntegrations({ context, vscode, view: null, setApiKey: async () => {}, advisor: null });
  return { integrations, saved };
}

test('configured RAG profile tools expose one connection-specific read-only tool per saved connection', async () => {
  const { integrations } = fixture();
  assert.deepEqual([...PROFILE_TOOL_NAMES].sort(), [
    'rag_search_chroma', 'rag_search_elasticsearch', 'rag_search_faiss', 'rag_search_lancedb', 'rag_search_milvus',
    'rag_search_opensearch', 'rag_search_pgvector', 'rag_search_pinecone', 'rag_search_qdrant', 'rag_search_weaviate',
  ]);
  const catalog = await integrations.getAgentToolCatalog();
  assert.deepEqual(catalog.map(tool => tool.name), ['rag_search_qdrant__handbook', 'rag_search_qdrant__incidents']);
  assert.equal(catalog[0].title, 'Qdrant · Engineering handbook');
  assert.equal(catalog[0].source, 'rag-integration');
  assert.equal(JSON.stringify(catalog).includes('secret'), false);
  assert.deepEqual(catalog[0].parameters, PROFILE_TOOL_SCHEMA);
  assert.equal(catalog[0].parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(catalog[0].parameters.properties).sort(), ['filter', 'max_chars', 'query', 'target_stack']);
  assert.equal(await integrations.hasAgentTool('rag_search_qdrant__handbook'), true);
  assert.equal(await integrations.hasAgentTool('rag_search_qdrant__incidents'), true);
  assert.equal(await integrations.hasAgentTool('rag_search_custom'), false);
});

test('RAG retrieval credentials enter only the private run configuration', async () => {
  const { integrations } = fixture();
  const profiles = await integrations.getAgentResearchProfiles();
  assert.equal(profiles.rag_search_qdrant__handbook.endpoint, 'https://rag.example');
  assert.equal(profiles.rag_search_qdrant__handbook.collection, 'handbook');
  assert.equal(profiles.rag_search_qdrant__handbook.namespace, 'engineering');
  assert.equal(profiles.rag_search_qdrant__handbook.apiKey, 'retrieval-secret');
  assert.equal(profiles.rag_search_qdrant__handbook.embeddingApiKey, 'embedding-secret');
  assert.equal(profiles.rag_search_qdrant__incidents.endpoint, 'https://incidents.example');
  assert.equal(JSON.stringify(await integrations.getAgentToolCatalog()).includes('retrieval-secret'), false);
});
