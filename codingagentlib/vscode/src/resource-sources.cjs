'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const https = require('node:https');
const net = require('node:net');

const SOURCE_CATEGORIES = Object.freeze(['skills', 'agents', 'workflows', 'mcp']);
const MAX_SOURCES = 150;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_GITHUB_TREE_BYTES = 8 * 1024 * 1024;
const MAX_CANDIDATE_BYTES = 64 * 1024;
const MAX_CANDIDATES = 250;
const SOURCE_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

const DEFAULT_SOURCES = Object.freeze([
  ['skill-superpowers', 'Superpowers', 'skills', 'https://github.com/obra/superpowers'],
  ['skill-mattpocock', 'Skills for Real Engineers', 'skills', 'https://github.com/mattpocock/skills'],
  ['skill-everything-claude-code', 'Everything Claude Code', 'skills', 'https://github.com/affaan-m/everything-claude-code'],
  ['skill-anthropic-official', 'Anthropic Official Skills', 'skills', 'https://github.com/anthropics/skills'],
  ['skill-addyosmani', 'Addy Osmani Agent Skills', 'skills', 'https://github.com/addyosmani/agent-skills'],
  ['skill-linkly-best', 'LinklyAI Best Skills', 'skills', 'https://github.com/LinklyAI/best-skills'],
  ['skill-gstack', 'gstack', 'skills', 'https://github.com/garrytan/gstack'],
  ['skill-taste-skill', 'Taste Skill', 'skills', 'https://github.com/Leonxlnx/taste-skill'],
  ['skill-composio-awesome', 'Awesome Claude Skills', 'skills', 'https://github.com/ComposioHQ/awesome-claude-skills'],
  ['skill-awesome-llm', 'Awesome LLM Skills', 'skills', 'https://github.com/Prat011/awesome-llm-skills'],
  ['skill-awesome-claude-code', 'Awesome Claude Code', 'skills', 'https://github.com/hesreallyhim/awesome-claude-code'],
  ['skill-marketingskills', 'Marketing Skills', 'skills', 'https://github.com/coreyhaines31/marketingskills'],
  ['skill-scientific-agent-skills', 'Scientific Agent Skills', 'skills', 'https://github.com/K-Dense-AI/scientific-agent-skills'],
  ['skill-last30days', 'Last30Days Skill', 'skills', 'https://github.com/mvanhorn/last30days-skill'],
  ['skill-diagram-design', 'Diagram Design', 'skills', 'https://github.com/cathrynlavery/diagram-design'],
  ['skill-archify', 'Archify', 'skills', 'https://github.com/tt-a1i/archify'],
  ['skill-hyperframes', 'Hyperframes', 'skills', 'https://github.com/heygen-com/hyperframes'],
  ['skill-humanizer', 'Humanizer', 'skills', 'https://github.com/blader/humanizer'],
  ['skill-emil-kowalski', 'Emil Kowalski Skills', 'skills', 'https://github.com/emilkowalski/skills'],
  ['skill-ponytail', 'Ponytail', 'skills', 'https://github.com/DietrichGebert/ponytail'],
  ['agent-prompts-chat', 'prompts.chat', 'agents', 'https://github.com/f/prompts.chat'],
  ['agent-system-prompts-models', 'System Prompts and Models of AI Tools', 'agents', 'https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools'],
  ['agent-awesome-system-prompts', 'Awesome AI System Prompts', 'agents', 'https://github.com/dontriskit/awesome-ai-system-prompts'],
  ['agent-fabric-patterns', 'Fabric Patterns', 'agents', 'https://github.com/danielmiessler/fabric'],
  ['agent-system-prompts-leaks', 'System Prompts Leaks', 'agents', 'https://github.com/asgeirtj/system_prompts_leaks'],
  ['agent-claude-code-prompts', 'Claude Code System Prompts', 'agents', 'https://github.com/Piebald-AI/claude-code-system-prompts'],
  ['agent-big-prompt-library', 'The Big Prompt Library', 'agents', 'https://github.com/0xeb/TheBigPromptLibrary'],
  ['agent-prompt-engineering-guide', 'Prompt Engineering Guide', 'agents', 'https://github.com/dair-ai/Prompt-Engineering-Guide'],
  ['agent-anthropic-prompt-tutorial', 'Anthropic Prompt Engineering Tutorial', 'agents', 'https://github.com/anthropics/prompt-eng-interactive-tutorial'],
  ['agent-anthropic-courses', 'Anthropic Courses', 'agents', 'https://github.com/anthropics/courses'],
  ['agent-langgpt', 'LangGPT', 'agents', 'https://github.com/langgptai/LangGPT'],
  ['agent-awesome-claude-prompts', 'Awesome Claude Prompts', 'agents', 'https://github.com/langgptai/awesome-claude-prompts'],
  ['agent-awesome-prompts', 'Awesome Prompts', 'agents', 'https://github.com/ai-boost/awesome-prompts'],
  ['agent-dev-chatgpt-prompts', 'Dev ChatGPT Prompts', 'agents', 'https://github.com/PickleBoxer/dev-chatgpt-prompts'],
  ['agent-prompt-optimizer', 'Prompt Optimizer', 'agents', 'https://github.com/linshenkx/prompt-optimizer'],
  ['agent-lynxprompt', 'LynxPrompt', 'agents', 'https://github.com/GeiserX/LynxPrompt'],
  ['agent-awesome-cursorrules', 'Awesome CursorRules', 'agents', 'https://github.com/PatrickJS/awesome-cursorrules'],
  ['agent-dspy', 'DSPy', 'agents', 'https://github.com/stanfordnlp/dspy'],
  ['agent-promptsource', 'PromptSource', 'agents', 'https://github.com/bigscience-workshop/promptsource'],
  ['agent-awesome-prompt-engineering', 'Awesome Prompt Engineering', 'agents', 'https://github.com/promptslab/Awesome-Prompt-Engineering'],
  ['workflow-llamaindex', 'LlamaIndex Workflows', 'workflows', 'https://github.com/run-llama/llama-agents'],
  ['workflow-n8n', 'n8n', 'workflows', 'https://github.com/n8n-io/n8n'],
  ['workflow-dify', 'Dify', 'workflows', 'https://github.com/langgenius/dify'],
  ['workflow-langflow', 'Langflow', 'workflows', 'https://github.com/langflow-ai/langflow'],
  ['workflow-flowise', 'Flowise', 'workflows', 'https://github.com/FlowiseAI/Flowise'],
  ['workflow-temporal', 'Temporal', 'workflows', 'https://github.com/temporalio/temporal'],
  ['workflow-activepieces', 'Activepieces', 'workflows', 'https://github.com/activepieces/activepieces'],
  ['workflow-windmill', 'Windmill', 'workflows', 'https://github.com/windmill-labs/windmill'],
  ['mcp-official-registry', 'Official MCP Registry', 'mcp', 'https://registry.modelcontextprotocol.io/v0.1/servers'],
  ['mcp-protocol', 'Model Context Protocol', 'mcp', 'https://modelcontextprotocol.io/'],
  ['mcp-official-servers', 'Official MCP Servers Repository', 'mcp', 'https://github.com/modelcontextprotocol/servers'],
  ['mcp-langfuse', 'Langfuse MCP server', 'mcp', 'https://langfuse.com/docs/api-and-data-platform/features/mcp-server'],
].map(([id, title, category, url]) => Object.freeze({ id, title, category, url, isDefault: true })));

function safeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 2048) throw Error('Resource source URLs must contain 1–2048 characters.');
  let url;
  try { url = new URL(raw); }
  catch { throw Error('Enter a complete HTTPS URL.'); }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || !hostname || url.username || url.password || (url.port && url.port !== '443')) {
    throw Error('Resource sources must use public HTTPS URLs without credentials or custom ports.');
  }
  if ([...url.searchParams.keys()].some(key => /token|secret|password|credential|api[-_]?key|access[-_]?key|signature|^key$|^sig$|^auth$|^bearer$/i.test(key))) {
    throw Error('Do not put credentials in source URLs. Use a public source URL instead.');
  }
  if (net.isIP(hostname) || !hostname.includes('.') || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw Error('Resource sources must use a public DNS hostname.');
  }
  url.hash = '';
  return url;
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const bytes = address.split('.').map(Number);
    const [a, b, c] = bytes;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:') || normalized.startsWith('2001:0:') || normalized.startsWith('2001:db8:') || normalized.startsWith('2002:')) return false;
    const first = Number.parseInt(normalized.split(':')[0] || '0', 16);
    return first >= 0x2000 && first <= 0x3fff;
  }
  return false;
}

async function publicAddresses(hostname) {
  let addresses;
  let timer;
  try {
    addresses = await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Error('Source hostname lookup timed out.')), 4000); }),
    ]);
  } catch (error) {
    if (error?.message === 'Source hostname lookup timed out.') throw error;
    throw Error('Could not resolve the public source hostname.');
  } finally { clearTimeout(timer); }
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw Error('The source hostname resolves to a private or reserved network address.');
  }
  return addresses;
}

async function fetchText(value, { maxBytes = MAX_SOURCE_BYTES, accept = 'text/html, text/markdown, text/plain, application/json, application/vnd.github+json;q=0.9, */*;q=0.1', redirects = 3 } = {}) {
  const url = safeUrl(value);
  const addresses = await publicAddresses(url.hostname);
  return new Promise((resolve, reject) => {
    let deadline;
    const request = https.request({
      protocol: 'https:', hostname: url.hostname, port: 443,
      path: url.pathname + url.search, method: 'GET', agent: false,
      servername: url.hostname,
      headers: { Accept: accept, 'User-Agent': 'RabbitHole-Agent-Resource-Discovery/1.0' },
      lookup(_hostname, options, callback) {
        if (options?.all === true) {
          callback(null, addresses.map(item => ({ address: item.address, family: item.family })));
          return;
        }
        const address = addresses.find(item => !options?.family || item.family === options.family) || addresses[0];
        callback(null, address.address, address.family);
      },
    }, response => {
      response.once('end', () => clearTimeout(deadline));
      response.once('error', () => clearTimeout(deadline));
      if (response.statusCode >= 300 && response.statusCode < 400) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects <= 0) {
          reject(Error('The source redirected too many times. Add its final HTTPS URL instead.'));
          return;
        }
        let next;
        try { next = safeUrl(new URL(location, url).href); }
        catch (error) { reject(error); return; }
        resolve(fetchText(next.href, { maxBytes, accept, redirects: redirects - 1 }));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(Error(`Source returned HTTP ${response.statusCode || 'error'}.`));
        return;
      }
      const length = Number(response.headers['content-length'] || 0);
      if (length > maxBytes) {
        response.destroy();
        reject(Error(`Source exceeds the ${Math.floor(maxBytes / 1024)} KiB download limit.`));
        return;
      }
      const chunks = [];
      let total = 0;
      response.on('data', chunk => {
        total += chunk.length;
        if (total > maxBytes) {
          response.destroy(Error(`Source exceeds the ${Math.floor(maxBytes / 1024)} KiB download limit.`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        if (buffer.includes(0)) return reject(Error('The source is not a text document.'));
        resolve({ text: buffer.toString('utf8'), contentType: String(response.headers['content-type'] || ''), url: url.href });
      });
    });
    deadline = setTimeout(() => request.destroy(Error('Source request timed out after 12 seconds.')), 12000);
    request.setTimeout(12000, () => request.destroy(Error('Source request timed out after 12 seconds.')));
    request.on('error', error => { clearTimeout(deadline); reject(error); });
    request.end();
  });
}

function normalizeSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Resource source is invalid.');
  const id = String(raw.id || '');
  if (!SOURCE_ID.test(id)) throw Error('Resource source ID is invalid.');
  if (!SOURCE_CATEGORIES.includes(raw.category)) throw Error('Choose skills, agents, workflows or MCP as the source category.');
  const title = String(raw.title || '').trim();
  if (!title || title.length > 120) throw Error('Resource source names must contain 1–120 characters.');
  return { id, title, category: raw.category, url: safeUrl(raw.url).href, isDefault: raw.isDefault === true };
}

function normalizeSources(raw) {
  const input = raw === undefined ? DEFAULT_SOURCES : raw;
  if (!Array.isArray(input) || input.length > MAX_SOURCES) throw Error(`The resource source list must contain at most ${MAX_SOURCES} entries.`);
  const seenIds = new Set();
  const seenUrls = new Set();
  return input.map(value => {
    const source = normalizeSource(value);
    const key = source.id.toLowerCase();
    const urlKey = `${source.category}:${source.url.toLowerCase()}`;
    if (seenIds.has(key) || seenUrls.has(urlKey)) throw Error('Resource sources cannot repeat an ID or category URL.');
    seenIds.add(key);
    seenUrls.add(urlKey);
    return source;
  });
}

function addSource(sources, raw) {
  const current = normalizeSources(sources);
  const category = String(raw?.category || '');
  const url = safeUrl(raw?.url).href;
  if (!SOURCE_CATEGORIES.includes(category)) throw Error('Choose a supported resource category.');
  if (category !== 'mcp' && !isResourceFileSource(url, category)) {
    throw Error('Skills, agents and workflows must come from a GitHub repository or a direct matching resource file, not a website page.');
  }
  const title = String(raw?.title || new URL(url).hostname).trim().slice(0, 120);
  const id = 'custom-' + crypto.createHash('sha256').update(`${category}\0${url}`).digest('hex').slice(0, 16);
  const next = normalizeSources([...current, { id, title, category, url, isDefault: false }]);
  return next;
}

function restoreDefaults(sources) {
  const current = normalizeSources(sources);
  const byId = new Map(current.filter(source => !source.isDefault).map(source => [source.id.toLowerCase(), source]));
  for (const source of DEFAULT_SOURCES) byId.set(source.id.toLowerCase(), source);
  return normalizeSources([...byId.values()]);
}

function htmlText(value) {
  return String(value || '')
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, number) => String.fromCodePoint(Math.min(0x10ffff, Number(number))))
    .replace(/[\t\r ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function decodeSegment(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function githubLocation(url) {
  const parsed = safeUrl(url);
  if (parsed.hostname !== 'github.com') return null;
  const parts = parsed.pathname.split('/').filter(Boolean).map(decodeSegment);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  if (parts[2] === 'blob' && parts.length >= 5) return { owner, repo, ref: parts[3], filePath: parts.slice(4).join('/'), direct: true };
  if (parts[2] === 'tree' && parts.length >= 4) return { owner, repo, ref: parts[3], prefix: parts.slice(4).join('/') };
  return { owner, repo };
}

function githubRawUrl(location, ref, filePath) {
  const refPath = String(ref || '').split('/').map(encodeURIComponent).join('/');
  const file = String(filePath || '').split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${encodeURIComponent(location.owner)}/${encodeURIComponent(location.repo)}/${refPath}/${file}`;
}

function candidateId(url) { return crypto.createHash('sha256').update(url).digest('hex').slice(0, 20); }

function matchesPath(category, filePath, repoName = '') {
  const normalizedPath = String(filePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase().replace(/_/g, '-');
  const path = normalizedPath;
  const parts = path.split('/').filter(Boolean);
  const file = parts.at(-1) || '';
  const stem = file.replace(/\.[^.]*$/, '');
  const parents = new Set(parts.slice(0, -1));
  if (category === 'skills') return /(^|\/)skill\.md$/.test(path);
  if (category === 'agents') {
    if (!/\.(md|mdx|txt)$/.test(file)) return false;
    if (/^readme\.(md|mdx|txt)$/.test(file)) return false;
    const concepts = ['agent', 'agents', 'persona', 'personas', 'subagent', 'subagents', 'pattern', 'patterns', 'prompt', 'prompts', 'role', 'roles', 'system-prompts'];
    return concepts.some(concept => parents.has(concept)) || ['persona', 'prompt', 'agent-role', 'system-prompt'].some(term => stem.includes(term));
  }
  if (category === 'workflows') {
    if (!/\.(md|mdx|txt|json|yaml|yml)$/.test(file)) return false;
    if (/^readme\.(md|mdx|txt)$/.test(file)) return false;
    if (parents.has('.github') && parents.has('workflows')) return false;
    const concepts = ['flow', 'flows', 'workflow', 'workflows', 'template', 'templates'];
    return concepts.some(concept => parents.has(concept)) || ['workflow', 'flow-template'].some(term => stem.includes(term));
  }
  if (category === 'mcp') {
    if (/(^|\/)(server|mcp)\.(json|ya?ml)$/.test(path)) return true;
    if (!/readme\.md$/.test(path)) return false;
    return /(^|\/)(servers?|mcp|src)\//.test(path) || /modelcontextprotocol.*servers/.test(repoName.toLowerCase());
  }
  return false;
}

function isResourceFileSource(value, category) {
  const url = safeUrl(value);
  const github = githubLocation(url.href);
  if (github && !github.direct) return true;
  if (github?.direct) return matchesPath(category, github.filePath);
  if (url.hostname === 'raw.githubusercontent.com') return matchesPath(category, url.pathname);
  return matchesPath(category, url.pathname);
}

function anchorCandidates(html, source) {
  const candidates = [];
  const anchor = /<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match;
  while ((match = anchor.exec(html)) && candidates.length < MAX_CANDIDATES) {
    const href = match[3].replace(/&amp;/gi, '&').trim();
    const label = htmlText(match[5]).slice(0, 180);
    let url;
    try { url = safeUrl(new URL(href, source.url).href).href; } catch { continue; }
    let path;
    try { path = new URL(url).pathname.toLowerCase(); } catch { continue; }
    const hints = `${label} ${href} ${path}`.toLowerCase();
    let relevant = false;
    if (source.category === 'skills') relevant = /skill|\.md(?:$|[?#])/.test(hints);
    else if (source.category === 'agents') relevant = /agent|persona|\.md(?:$|[?#])/.test(hints);
    else if (source.category === 'workflows') relevant = /workflow|flow|\.json(?:$|[?#])/.test(hints);
    else relevant = /mcp|server/.test(hints);
    if (!relevant) continue;
    candidates.push({ id: candidateId(url), title: label || decodeSegment(path.split('/').pop() || url), description: '', category: source.category, url, sourceId: source.id });
  }
  return candidates;
}

async function discoverGitHub(source, location) {
  if (location.direct) {
    if (!matchesPath(source.category, location.filePath)) return [];
    const url = githubRawUrl(location, location.ref, location.filePath);
    return [{ id: candidateId(url), title: location.filePath, description: '', category: source.category, url, sourceId: source.id }];
  }
  const repoResponse = await fetchText(`https://api.github.com/repos/${encodeURIComponent(location.owner)}/${encodeURIComponent(location.repo)}`, { maxBytes: 512 * 1024, accept: 'application/vnd.github+json' });
  let repo;
  try { repo = JSON.parse(repoResponse.text); } catch { throw Error('GitHub returned an invalid repository response.'); }
  const ref = location.ref || repo.default_branch;
  if (!ref || typeof ref !== 'string') throw Error('GitHub did not report a default branch for this repository.');
  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(location.owner)}/${encodeURIComponent(location.repo)}/git/trees/${ref.split('/').map(encodeURIComponent).join('/')}?recursive=1`;
  const treeResponse = await fetchText(treeUrl, { maxBytes: MAX_GITHUB_TREE_BYTES, accept: 'application/vnd.github+json' });
  let tree;
  try { tree = JSON.parse(treeResponse.text); } catch { throw Error('GitHub returned an invalid repository tree.'); }
  if (tree.truncated === true) throw Error('GitHub truncated this repository tree. Add a narrower folder URL and try again.');
  const prefix = String(location.prefix || '').replace(/^\/+|\/+$/g, '');
  const files = Array.isArray(tree.tree) ? tree.tree : [];
  const found = files.filter(entry => entry?.type === 'blob' && typeof entry.path === 'string' && (!prefix || entry.path.startsWith(prefix + '/')) && matchesPath(source.category, entry.path, `${location.owner}/${location.repo}`));
  return found.slice(0, MAX_CANDIDATES).map(entry => {
    const url = githubRawUrl(location, ref, entry.path);
    return { id: candidateId(url), title: entry.path, description: '', category: source.category, url, sourceId: source.id };
  });
}

function officialRegistryLocation(url) {
  const parsed = safeUrl(url);
  return parsed.hostname === 'registry.modelcontextprotocol.io' && parsed.pathname.replace(/\/$/, '') === '/v0.1/servers'
    ? parsed
    : null;
}

function registryStatus(meta) {
  const official = meta?.['io.modelcontextprotocol.registry/official'];
  return typeof official?.status === 'string' ? official.status : '';
}

function registryText(value, maxLength = 1000) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function registryCandidate(source, record) {
  const server = record?.server;
  if (!server || typeof server !== 'object' || Array.isArray(server)) return null;
  const name = registryText(server.name, 300);
  const version = registryText(server.version, 100);
  if (!name || !version) return null;
  const status = registryStatus(record._meta);
  if (status !== 'active') return null;

  const links = [server.repository?.url, server.websiteUrl, server.website_url]
    .filter(value => typeof value === 'string');
  let url = '';
  for (const link of links) {
    try { url = safeUrl(link).href; break; } catch { /* Ignore non-public or malformed registry links. */ }
  }
  if (!url) {
    const detailUrl = new URL(source.url);
    detailUrl.pathname = `${detailUrl.pathname.replace(/\/$/, '')}/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`;
    url = detailUrl.href;
  }

  const details = {
    name,
    ...(registryText(server.title, 300) ? { title: registryText(server.title, 300) } : {}),
    version,
    ...(registryText(server.description, 2000) ? { description: registryText(server.description, 2000) } : {}),
    ...(registryText(server.websiteUrl || server.website_url, 2048) ? { websiteUrl: registryText(server.websiteUrl || server.website_url, 2048) } : {}),
    ...(server.repository && typeof server.repository === 'object' ? { repository: server.repository } : {}),
    ...(Array.isArray(server.packages) ? { packages: server.packages.slice(0, 8) } : {}),
    ...(Array.isArray(server.remotes) ? { remotes: server.remotes.slice(0, 8) } : {}),
    status,
  };
  let registryMetadata = JSON.stringify(details, null, 2);
  if (Buffer.byteLength(registryMetadata, 'utf8') > 12 * 1024) {
    registryMetadata = `${registryMetadata.slice(0, 12 * 1024)}\n… metadata truncated for display`;
  }
  return {
    id: candidateId(`${name}@${version}`),
    title: registryText(server.title, 300) || name,
    name,
    version,
    status,
    description: registryText(server.description, 2000),
    category: 'mcp',
    url,
    sourceId: source.id,
    registryMetadata,
  };
}

async function discoverMcpRegistry(source, url, options = {}) {
  const search = String(options.search || '').trim();
  if (search && [...search].length < 3) throw Error('MCP Registry search needs at least 3 characters, or leave it empty to browse.');
  const cursor = String(options.cursor || '');
  if (cursor.length > 2048) throw Error('MCP Registry pagination cursor is too long.');
  const requestUrl = new URL(url.href);
  requestUrl.searchParams.set('version', 'latest');
  requestUrl.searchParams.set('limit', '25');
  if (search) requestUrl.searchParams.set('search', search);
  else requestUrl.searchParams.delete('search');
  if (cursor) requestUrl.searchParams.set('cursor', cursor);
  else requestUrl.searchParams.delete('cursor');

  const response = await fetchText(requestUrl.href, { maxBytes: MAX_SOURCE_BYTES, accept: 'application/json' });
  let payload;
  try { payload = JSON.parse(response.text); }
  catch { throw Error('The MCP Registry returned invalid JSON.'); }
  if (!Array.isArray(payload?.servers)) throw Error('The MCP Registry response did not contain a server list.');
  const candidates = payload.servers.slice(0, 100).map(record => registryCandidate(source, record)).filter(Boolean);
  const nextCursor = typeof payload.metadata?.nextCursor === 'string' && payload.metadata.nextCursor.length <= 2048
    ? payload.metadata.nextCursor
    : '';
  return { sourceId: source.id, category: 'mcp', candidates, search, nextCursor };
}

async function discoverSource(raw, options = {}) {
  const source = normalizeSource(raw);
  const registry = officialRegistryLocation(source.url);
  if (source.category === 'mcp' && registry) return discoverMcpRegistry(source, registry, options);
  const github = githubLocation(source.url);
  if (github) return { sourceId: source.id, category: source.category, candidates: await discoverGitHub(source, github) };
  if (source.category !== 'mcp') {
    if (!isResourceFileSource(source.url, source.category)) {
      throw Error('This URL is a website page. Use a GitHub repository or a direct matching skill, agent or workflow file.');
    }
    return { sourceId: source.id, category: source.category, candidates: [{
      id: candidateId(source.url), title: decodeSegment(new URL(source.url).pathname.split('/').pop() || source.title),
      description: '', category: source.category, url: source.url, sourceId: source.id,
    }] };
  }
  const page = await fetchText(source.url, { maxBytes: MAX_SOURCE_BYTES });
  const isHtml = /text\/html/i.test(page.contentType) || /<html\b|<a\b/i.test(page.text.slice(0, 5000));
  const isDirectFile = /\.(md|markdown|json|txt)$/i.test(new URL(source.url).pathname);
  let candidates = isHtml ? anchorCandidates(page.text, source) : [];
  if (!candidates.length && (isDirectFile || !isHtml)) {
    candidates = [{ id: candidateId(page.url), title: decodeSegment(new URL(page.url).pathname.split('/').pop() || source.title), description: '', category: source.category, url: page.url, sourceId: source.id }];
  }
  if (!candidates.length) {
    candidates = [{ id: candidateId(page.url), title: source.title, description: 'Source page preview', category: source.category, url: page.url, sourceId: source.id, previewOnly: true }];
  }
  return { sourceId: source.id, category: source.category, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

async function fetchCandidate(rawUrl, category) {
  if (!SOURCE_CATEGORIES.includes(category)) throw Error('Choose a supported resource category.');
  const github = githubLocation(rawUrl);
  if (category !== 'mcp' && !isResourceFileSource(rawUrl, category)) {
    throw Error('Only matching skill, agent or workflow files can be fetched as resources.');
  }
  const fetchUrl = github?.direct ? githubRawUrl(github, github.ref, github.filePath) : safeUrl(rawUrl).href;
  const result = await fetchText(fetchUrl, { maxBytes: MAX_SOURCE_BYTES });
  const isHtml = /text\/html/i.test(result.contentType) || /<html\b/i.test(result.text.slice(0, 1000));
  if (category !== 'mcp' && isHtml) throw Error('The selected source returned a web page. Choose a direct resource file instead.');
  let content = isHtml ? htmlText(result.text) : result.text.trim();
  const originalBytes = Buffer.byteLength(content, 'utf8');
  const truncated = originalBytes > MAX_CANDIDATE_BYTES;
  if (truncated) {
    content = Buffer.from(content, 'utf8').subarray(0, MAX_CANDIDATE_BYTES).toString('utf8').replace(/\uFFFD$/, '');
    const lastBreak = Math.max(content.lastIndexOf('\n'), content.lastIndexOf(' '));
    if (lastBreak > MAX_CANDIDATE_BYTES * 0.8) content = content.slice(0, lastBreak);
    content = content.trimEnd();
  }
  if (!content) throw Error('The source did not contain readable text.');
  return {
    category,
    url: result.url,
    title: decodeSegment(new URL(result.url).pathname.split('/').pop() || result.url),
    content,
    truncated,
    ...(truncated ? { originalBytes } : {}),
    contentType: result.contentType,
  };
}

async function assertPublicUrl(value) {
  const url = safeUrl(value);
  await publicAddresses(url.hostname);
  return url;
}

function cleanResourceId(value) {
  const cleaned = String(value || '').normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 100);
  return cleaned || 'imported-resource';
}

function parseFrontmatter(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return { body: content, fields: {} };
  const fields = {};
  let current = '';
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^(name|description)\s*:\s*(.*)$/.exec(line);
    if (pair) {
      current = pair[1];
      let value = pair[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      fields[current] = value;
    } else if (current === 'description' && /^\s+/.test(line)) fields.description = `${fields.description || ''} ${line.trim()}`.trim();
  }
  return { body: content.slice(match[0].length).trim(), fields };
}

function prepareResourceDraft(fetched) {
  const category = fetched?.category;
  if (!['skills', 'agents', 'workflows'].includes(category)) throw Error('Only skills, agents and supported workflows can be imported.');
  let content = String(fetched.content || '').trim();
  if (!content || Buffer.byteLength(content, 'utf8') > MAX_CANDIDATE_BYTES) throw Error('Fetched content must contain text and stay within 64 KiB.');
  const sourceName = String(fetched.title || new URL(fetched.url).pathname.split('/').pop() || 'imported-resource').replace(/\.(md|markdown|json|txt)$/i, '');
  if (category === 'workflows') {
    let workflow;
    try { workflow = JSON.parse(content); } catch { throw Error('This source is not a JSON workflow. RabbitHole workflows need a nodes or steps array.'); }
    const kinds = new Set(['agent', 'skill', 'tool', 'reviewer']);
    const rows = Array.isArray(workflow?.nodes) ? workflow.nodes : Array.isArray(workflow?.steps) ? workflow.steps : null;
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || !rows) throw Error('This JSON is not a RabbitHole workflow. Import it in the source engine or connect that engine through MCP.');
    if (workflow.format !== undefined && workflow.format !== 'suite-tool-workflow/v2') throw Error('This workflow uses another engine format. Connect its MCP server and build an equivalent RabbitHole workflow in the native designer.');
    if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || !kinds.has(row.kind) || !String(row.ref || row.tool || '').trim() || row.args !== undefined && (!row.args || typeof row.args !== 'object' || Array.isArray(row.args)) || row.dependsOn !== undefined && (!Array.isArray(row.dependsOn) || row.dependsOn.some(id => typeof id !== 'string')))) throw Error('This workflow is not in RabbitHole’s native node/step format. Connect its engine through MCP and build an equivalent native workflow instead.');
    const id = cleanResourceId(workflow.id || workflow.name || sourceName);
    const description = String(workflow.description || '').slice(0, 1000);
    const steps = rows.map((row, index) => {
      const ref = String(row.ref || row.tool).trim(), kind = row.kind;
      return {
        id: String(row.id || `step-${index + 1}`), kind,
        tool: kind === 'tool' ? ref : kind === 'reviewer' ? 'summarize_research' : kind,
        ref, label: String(row.label || ref), args: row.args || {},
        dependsOn: row.dependsOn || [],
        ...(row.onFailure && row.onFailure !== 'stop' ? { onFailure: row.onFailure } : {}),
        ...(Number.isInteger(row.timeoutMs) && row.timeoutMs > 0 ? { timeoutMs: row.timeoutMs } : {}),
        ...(typeof row.condition === 'string' && row.condition.trim() ? { condition: row.condition.trim() } : {}),
      };
    });
    const nativeWorkflow = { format: 'suite-tool-workflow/v2', id, name: String(workflow.name || id), description, inputs: workflow.inputs && typeof workflow.inputs === 'object' && !Array.isArray(workflow.inputs) ? workflow.inputs : {}, steps };
    return { category, id, description, content: JSON.stringify(nativeWorkflow, null, 2), sourceUrl: fetched.url, truncated: fetched.truncated === true };
  }
  const { body, fields } = parseFrontmatter(content);
  content = body || content;
  const firstDescription = content.split(/\r?\n/).map(line => line.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
  const description = String(fields.description || firstDescription || (category === 'skills' ? 'Imported skill instructions' : 'Imported agent persona')).slice(0, 1000);
  const id = cleanResourceId(fields.name || sourceName);
  return { category, id, description, content, sourceUrl: fetched.url, truncated: fetched.truncated === true };
}

module.exports = {
  SOURCE_CATEGORIES, MAX_SOURCES, MAX_CANDIDATE_BYTES, DEFAULT_SOURCES,
  safeUrl, assertPublicUrl, normalizeSource, normalizeSources, addSource, restoreDefaults,
  discoverSource, fetchCandidate, prepareResourceDraft,
};
