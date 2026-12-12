'use strict';

const PAGE_LIMIT = 100;
const MAX_PAGE_LIMIT = 200;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const GATEWAY_OPERATIONS = Object.freeze({
  list: '/records/list',
  upsert: '/records/upsert',
  delete: '/records/delete',
});

function safeId(value) {
  const id = String(value ?? '').trim();
  if (!id || id.length > 512 || /[\0\r\n]/.test(id)) throw Error('Provider record ID is empty or invalid.');
  return id;
}

function normalizedRecord(id, value = {}, metadata = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const properties = source.properties && typeof source.properties === 'object' ? source.properties : source;
  const details = source.metadata && typeof source.metadata === 'object' && !Array.isArray(source.metadata) ? source.metadata : metadata;
  return {
    id: safeId(id),
    title: String(properties.title || details.title || ''),
    text: String(properties.text || properties.content || properties.document || properties.chunk || ''),
    source: String(properties.source || properties.url || details.source || details.url || ''),
    metadata: details,
  };
}

function safeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value);
  if (entries.length > 64) throw Error('RAG record metadata is limited to 64 fields.');
  const metadata = Object.create(null);
  for (const [rawName, item] of entries) {
    const name = String(rawName).trim();
    if (!name || name.length > 100 || /[\0\r\n]/.test(name)) throw Error('RAG record metadata contains an invalid field name.');
    if (typeof item === 'string') {
      if (item.length > 20000 || /\0/.test(item)) throw Error('RAG record metadata text values are limited to 20,000 characters.');
      metadata[name] = item;
    } else if (typeof item === 'number' && Number.isFinite(item) || typeof item === 'boolean') metadata[name] = item;
  }
  if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 65536) throw Error('RAG record metadata is limited to 64 KiB.');
  return metadata;
}

function baseUrl(profile) {
  const url = new URL(profile.contentEndpoint || profile.endpoint);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '');
  if (profile.contentMode !== 'gateway') {
    const collection = encodeURIComponent(profile.collection);
    const suffixes = [];
    if (profile.provider === 'qdrant') suffixes.push(`/collections/${collection}/points/query`);
    if (profile.provider === 'pinecone') suffixes.push('/query');
    if (profile.provider === 'weaviate') suffixes.push('/v1/graphql', '/v1');
    if (profile.provider === 'chroma') suffixes.push('/api/v1');
    if (profile.provider === 'milvus') suffixes.push('/v2/vectordb/entities/search', '/v1/vectordb/entities/search');
    if (['elasticsearch', 'opensearch'].includes(profile.provider)) suffixes.push(`/${collection}/_search`, '/_search');
    for (const suffix of suffixes) if (url.pathname.endsWith(suffix)) { url.pathname = url.pathname.slice(0, -suffix.length); break; }
  }
  return url.toString().replace(/\/$/, '');
}

function append(base, pathname, query = {}) {
  const url = new URL(base.replace(/\/$/, '') + '/' + pathname.replace(/^\//, ''));
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return url.href;
}

function numericCursor(cursor) {
  if (!cursor) return 0;
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('The provider pagination cursor is invalid. Refresh the record list.');
  return offset;
}

function authHeaders(profile, apiKey, json = true) {
  const headers = json ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' };
  if (!apiKey) return headers;
  if (profile.contentMode === 'gateway') { headers.authorization = 'Bearer ' + apiKey; return headers; }
  switch (profile.provider) {
    case 'qdrant': headers['api-key'] = apiKey; break;
    case 'pinecone': headers['Api-Key'] = apiKey; headers['X-Pinecone-Api-Version'] = '2025-04'; break;
    case 'elasticsearch': headers.authorization = 'ApiKey ' + apiKey; break;
    case 'lancedb': headers['x-api-key'] = apiKey; break;
    default: headers.authorization = 'Bearer ' + apiKey;
  }
  return headers;
}

async function requestJson(profile, apiKey, url, method = 'GET', body, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('RAG content request timed out.')), 30000);
  try {
    const response = await fetch(url, {
      method,
      headers: authHeaders(profile, apiKey),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
      redirect: 'error',
    });
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_RESPONSE_BYTES) throw Error('The provider response exceeded the 4 MiB page limit. Reduce the page size and refresh.');
    let text = '';
    if (response.body) {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          throw Error('The provider response exceeded the 4 MiB page limit. Reduce the page size and refresh.');
        }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    }
    if (response.status === 404 && options.allowNotFound) {
      await response.body?.cancel().catch(() => {});
      return { notFound: true };
    }
    if (!response.ok) throw Error('The ' + profile.provider + ' API returned HTTP ' + response.status + '. Check the endpoint, credentials, collection schema and provider permissions.');
    if (!text.trim()) return {};
    try { return JSON.parse(text); } catch { throw Error('The ' + profile.provider + ' API returned an invalid JSON response.'); }
  } catch (error) {
    if (controller.signal.aborted) throw Error('The ' + profile.provider + ' content request timed out.');
    if (error?.name === 'TypeError') throw Error('Could not reach the ' + profile.provider + ' content API. Check the endpoint and network connection.');
    throw error;
  } finally { clearTimeout(timer); }
}

function gatewayBody(profile, records, extra = {}) {
  return { provider: profile.provider, collection: profile.collection, namespace: profile.namespace, ...extra, ...(records ? { records } : {}) };
}

async function gateway(profile, apiKey, operation, body) {
  const suffix = GATEWAY_OPERATIONS[operation];
  const result = await requestJson(profile, apiKey, append(baseUrl(profile), suffix), 'POST', body);
  if (operation === 'list') {
    const records = Array.isArray(result.records) ? result.records.map(item => normalizedRecord(item.id, item)) : [];
    return { records, nextCursor: result.nextCursor || result.next_cursor || '' };
  }
  return result;
}

async function listQdrant(profile, key, cursor, limit) {
  const data = await requestJson(profile, key, append(baseUrl(profile), `collections/${encodeURIComponent(profile.collection)}/points/scroll`), 'POST', {
    limit, with_payload: true, with_vector: false, ...(cursor ? { offset: cursor } : {}),
  });
  const result = data.result || {};
  return { records: (result.points || []).map(point => normalizedRecord(point.id, { ...point.payload, metadata: point.payload })), nextCursor: result.next_page_offset ?? '' };
}

async function listPinecone(profile, key, cursor, limit) {
  const query = { limit: Math.min(limit, 100), ...(profile.namespace ? { namespace: profile.namespace } : {}), ...(cursor ? { paginationToken: cursor } : {}) };
  const data = await requestJson(profile, key, append(baseUrl(profile), 'vectors/list', query));
  const ids = (data.vectors || []).map(item => item.id).filter(Boolean);
  if (!ids.length) return { records: [], nextCursor: data.pagination?.next || data.paginationToken || '' };
  const fetched = await requestJson(profile, key, append(baseUrl(profile), 'vectors/fetch'), 'POST', { ids, ...(profile.namespace ? { namespace: profile.namespace } : {}) });
  const records = Object.entries(fetched.vectors || {}).map(([id, value]) => normalizedRecord(id, { ...value.metadata, metadata: value.metadata }));
  return { records, nextCursor: data.pagination?.next || data.paginationToken || '' };
}

function weaviateClass(profile) {
  const value = String(profile.collection || '');
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(value)) throw Error('Weaviate collection names must start with a letter and contain only letters, numbers or underscores.');
  return value;
}

async function listWeaviate(profile, key, cursor, limit) {
  const className = weaviateClass(profile);
  const offset = numericCursor(cursor);
  const data = await requestJson(profile, key, append(baseUrl(profile), 'v1/objects', { class: className, limit, offset, ...(profile.namespace ? { tenant: profile.namespace } : {}) }));
  const objects = data.objects || [];
  return {
    records: objects.map(item => {
      const properties = item.properties || {};
      return normalizedRecord(item.id, properties, Object.fromEntries(Object.entries(properties).filter(([name]) => name.startsWith('meta_')).map(([name, value]) => [name.slice(5), value])));
    }),
    nextCursor: objects.length >= limit ? String(offset + objects.length) : '',
  };
}

async function listChroma(profile, key, cursor, limit) {
  const data = await requestJson(profile, key, append(baseUrl(profile), `api/v1/collections/${encodeURIComponent(profile.collection)}/get`), 'POST', {
    limit, offset: numericCursor(cursor), include: ['documents', 'metadatas'],
  });
  const ids = data.ids || [];
  const documents = data.documents || [];
  const metadata = data.metadatas || [];
  return {
    records: ids.map((id, index) => normalizedRecord(id, { text: documents[index] || '', ...(metadata[index] || {}) }, metadata[index] || {})),
    nextCursor: ids.length >= limit ? String(numericCursor(cursor) + ids.length) : '',
  };
}

async function listMilvus(profile, key, cursor, limit) {
  const data = await requestJson(profile, key, append(baseUrl(profile), 'v2/vectordb/entities/query'), 'POST', {
    collectionName: profile.collection, filter: '', limit, outputFields: ['*'], offset: numericCursor(cursor),
    ...(profile.namespace ? { partitionNames: [profile.namespace] } : {}),
  });
  const items = data.data || [];
  return { records: items.map(item => normalizedRecord(item.id, item)), nextCursor: items.length >= limit ? String(numericCursor(cursor) + items.length) : '' };
}

async function listElastic(profile, key, cursor, limit) {
  const offset = numericCursor(cursor);
  if (offset > 10000) throw Error('Elasticsearch/OpenSearch deep paging is capped at 10,000 records. Use a narrower collection or the provider search interface.');
  const data = await requestJson(profile, key, append(baseUrl(profile), `${encodeURIComponent(profile.collection)}/_search`), 'POST', {
    size: limit, from: offset, sort: ['_doc'], query: { match_all: {} },
  });
  const hits = data.hits?.hits || [];
  return { records: hits.map(hit => normalizedRecord(hit._id, hit._source, Object.fromEntries(Object.entries(hit._source || {}).filter(([name]) => !['id', 'title', 'text', 'content', 'source', 'embedding'].includes(name))))), nextCursor: hits.length >= limit ? String(offset + hits.length) : '' };
}

async function listRecords(profile, apiKey, options = {}) {
  const limit = Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.round(Number(options.limit) || PAGE_LIMIT)));
  const cursor = options.cursor || '';
  if (typeof cursor !== 'string' || cursor.length > 2000 || /[\0\r\n]/.test(cursor)) throw Error('The provider pagination cursor is invalid. Refresh the record list.');
  if (profile.contentMode === 'gateway') return gateway(profile, apiKey, 'list', gatewayBody(profile, null, { limit, cursor }));
  switch (profile.provider) {
    case 'qdrant': return listQdrant(profile, apiKey, cursor, limit);
    case 'pinecone': return listPinecone(profile, apiKey, cursor, limit);
    case 'weaviate': return listWeaviate(profile, apiKey, cursor, limit);
    case 'chroma': return listChroma(profile, apiKey, cursor, limit);
    case 'milvus': return listMilvus(profile, apiKey, cursor, limit);
    case 'elasticsearch':
    case 'opensearch': return listElastic(profile, apiKey, cursor, limit);
    default: throw Error('Select the HTTP gateway adapter for this RAG system.');
  }
}

async function upsertRecords(profile, apiKey, records) {
  if (!Array.isArray(records) || !records.length || records.length > 100) throw Error('Upsert between 1 and 100 RAG records per provider request.');
  const normalized = records.map(item => ({
    id: safeId(item.id), title: String(item.title || '').trim().slice(0, 200), text: String(item.text || ''),
    source: String(item.source || '').slice(0, 2000), metadata: safeMetadata(item.metadata),
    ...(Array.isArray(item.vector) ? { vector: item.vector } : {}),
  }));
  if (normalized.some(item => !item.title || !item.text.trim() || item.text.length > 200000 || /\0/.test(item.text))) throw Error('RAG records need a title and plain text under 200,000 characters.');
  if (normalized.some(item => item.vector && (!item.vector.length || item.vector.length > 65536 || item.vector.some(value => !Number.isFinite(value))))) throw Error('RAG vectors must be nonempty finite numeric arrays of at most 65,536 values.');
  if (profile.contentMode === 'gateway') return gateway(profile, apiKey, 'upsert', gatewayBody(profile, normalized));
  const root = baseUrl(profile);
  switch (profile.provider) {
    case 'qdrant':
      if (normalized.some(item => !item.vector)) throw Error('Qdrant writes need vectors. Configure an embedding endpoint and model first.');
      return requestJson(profile, apiKey, append(root, `collections/${encodeURIComponent(profile.collection)}/points?wait=true`), 'PUT', {
        points: normalized.map(item => ({ id: item.id, vector: item.vector, payload: { ...item.metadata, title: item.title, text: item.text, content: item.text, source: item.source } })),
      });
    case 'pinecone':
      if (normalized.some(item => !item.vector)) throw Error('Pinecone writes need vectors. Configure an embedding endpoint and model first.');
      return requestJson(profile, apiKey, append(root, 'vectors/upsert'), 'POST', {
        vectors: normalized.map(item => ({ id: item.id, values: item.vector, metadata: { ...item.metadata, title: item.title, text: item.text, content: item.text, source: item.source } })),
        ...(profile.namespace ? { namespace: profile.namespace } : {}),
      });
    case 'weaviate': {
      const className = weaviateClass(profile);
      for (const item of normalized) {
        const properties = { title: item.title, text: item.text, content: item.text, source: item.source, url: item.source };
        for (const [name, value] of Object.entries(item.metadata)) if (['string', 'number', 'boolean'].includes(typeof value)) properties['meta_' + name.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 100)] = value;
        const query = profile.namespace ? { tenant: profile.namespace } : {};
        const objectUrl = append(root, `v1/objects/${encodeURIComponent(className)}/${encodeURIComponent(item.id)}`, query);
        const exists = await requestJson(profile, apiKey, objectUrl, 'HEAD', undefined, { allowNotFound: true });
        if (exists.notFound) {
          await requestJson(profile, apiKey, append(root, 'v1/objects'), 'POST', {
            class: className, id: item.id, properties, ...(item.vector ? { vector: item.vector } : {}), ...(profile.namespace ? { tenant: profile.namespace } : {}),
          });
        } else {
          await requestJson(profile, apiKey, objectUrl, 'PATCH', { properties, ...(item.vector ? { vector: item.vector } : {}) });
        }
      }
      return { count: normalized.length };
    }
    case 'chroma':
      if (normalized.some(item => !item.vector)) throw Error('Chroma writes need vectors. Configure an embedding endpoint and model first.');
      return requestJson(profile, apiKey, append(root, `api/v1/collections/${encodeURIComponent(profile.collection)}/upsert`), 'POST', {
        ids: normalized.map(item => item.id), embeddings: normalized.map(item => item.vector), documents: normalized.map(item => item.text),
        metadatas: normalized.map(item => ({ title: item.title, source: item.source, ...Object.fromEntries(Object.entries(item.metadata).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))) })),
      });
    case 'milvus':
      if (normalized.some(item => !item.vector)) throw Error('Milvus writes need vectors. Configure an embedding endpoint and model first.');
      if (normalized.some(item => !/^\d+$/.test(item.id) || !Number.isSafeInteger(Number(item.id)))) throw Error('Milvus content IDs must be safe integer primary keys.');
      return requestJson(profile, apiKey, append(root, 'v2/vectordb/entities/upsert'), 'POST', {
        collectionName: profile.collection, ...(profile.namespace ? { partitionName: profile.namespace } : {}),
        data: normalized.map(item => ({ id: Number(item.id), vector: item.vector, title: item.title, text: item.text, content: item.text, source: item.source, metadata: item.metadata })),
      });
    case 'elasticsearch':
    case 'opensearch':
      for (const item of normalized) await requestJson(profile, apiKey, append(root, `${encodeURIComponent(profile.collection)}/_update/${encodeURIComponent(item.id)}`), 'POST', {
        doc: { ...item.metadata, id: item.id, title: item.title, text: item.text, content: item.text, source: item.source, ...(item.vector ? { embedding: item.vector } : {}) },
        doc_as_upsert: true,
      });
      return { count: normalized.length };
    default: throw Error('Select the HTTP gateway adapter for this RAG system.');
  }
}

async function deleteRecords(profile, apiKey, ids) {
  const values = [...new Set((Array.isArray(ids) ? ids : [ids]).map(safeId))];
  if (!values.length || values.length > 100) throw Error('Delete between 1 and 100 RAG records per provider request.');
  if (profile.contentMode === 'gateway') return gateway(profile, apiKey, 'delete', gatewayBody(profile, null, { ids: values }));
  const root = baseUrl(profile);
  switch (profile.provider) {
    case 'qdrant': return requestJson(profile, apiKey, append(root, `collections/${encodeURIComponent(profile.collection)}/points/delete?wait=true`), 'POST', { points: values });
    case 'pinecone': return requestJson(profile, apiKey, append(root, 'vectors/delete'), 'POST', { ids: values, ...(profile.namespace ? { namespace: profile.namespace } : {}) });
    case 'weaviate': {
      const className = weaviateClass(profile);
      for (const id of values) await requestJson(profile, apiKey, append(root, `v1/objects/${encodeURIComponent(className)}/${encodeURIComponent(id)}`, profile.namespace ? { tenant: profile.namespace } : {}), 'DELETE');
      return { count: values.length };
    }
    case 'chroma': return requestJson(profile, apiKey, append(root, `api/v1/collections/${encodeURIComponent(profile.collection)}/delete`), 'POST', { ids: values });
    case 'milvus':
      if (values.some(id => !/^\d+$/.test(id))) throw Error('Milvus delete by ID requires numeric primary keys in the selected collection.');
      return requestJson(profile, apiKey, append(root, 'v2/vectordb/entities/delete'), 'POST', {
        collectionName: profile.collection, filter: `id in [${values.join(',')}]`, ...(profile.namespace ? { partitionName: profile.namespace } : {}),
      });
    case 'elasticsearch':
    case 'opensearch':
      for (const id of values) await requestJson(profile, apiKey, append(root, `${encodeURIComponent(profile.collection)}/_doc/${encodeURIComponent(id)}`), 'DELETE');
      return { count: values.length };
    default: throw Error('Select the HTTP gateway adapter for this RAG system.');
  }
}

module.exports = { PAGE_LIMIT, MAX_PAGE_LIMIT, listRecords, upsertRecords, deleteRecords, normalizedRecord, safeId };
