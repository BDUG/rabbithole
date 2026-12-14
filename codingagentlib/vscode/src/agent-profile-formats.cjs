'use strict';

const zlib = require('node:zlib');

// Profile interchange mappings. Archive encoding/decoding is kept in the VS Code
// host; this module handles the format-specific document transforms.
const SECTIONS = Object.freeze(['identity', 'ontology', 'workflow', 'constraints', 'resources', 'runDefaults', 'worktreeManagement', 'configuration']);
const clone = value => JSON.parse(JSON.stringify(value));

function instructions(profile) {
  const lines = [profile.description];
  if (profile.workflow?.description) lines.push(profile.workflow.description);
  for (const stage of profile.workflow?.stages || []) lines.push(`${stage.name}: ${stage.intent}${stage.completionEvidence ? ` (evidence: ${stage.completionEvidence})` : ''}`);
  for (const item of profile.constraints || []) lines.push(`${item.strength}: ${item.rule}`);
  return lines.filter(Boolean).join('\n\n');
}

function agf(profile) {
  return {
    schema_version: '1.0.0',
    metadata: { id: profile.id, name: profile.name, version: '1.0.0', description: profile.description, annotations: { 'rabbithole.profile.json': JSON.stringify(profile) } },
    interface: { input: 'string', output: 'string' },
    execution_policy: { id: 'agf.react', config: { instructions: instructions(profile), ...(profile.configuration?.settings ? { 'x-rabbithole-settings': clone(profile.configuration.settings) } : {}) } },
    constraints: (profile.constraints || []).map(x => ({ id: x.id, strength: x.strength, scope: x.scope, rule: x.rule, rationale: x.rationale })),
  };
}

function aps(profile) {
  return {
    id: `rabbithole.${profile.id}`, version: '1.0.0', name: profile.name,
    description: instructions(profile) || profile.description || profile.name,
    runtime: 'rabbithole-profile', entrypoint: 'profile.json',
    inputs: [], outputs: [],
  };
}

function oaf(profile) {
  const extension = { format: 'rabbithole-agent-profile/v1', profile: clone(profile) };
  const body = [
    '---', `name: ${JSON.stringify(profile.name)}`, `description: ${JSON.stringify(profile.description || '')}`,
    'metadata:', `  id: ${JSON.stringify(profile.id)}`, '  format: "rabbithole-agent-profile/v1"',
    '---', '', instructions(profile) || `# ${profile.name}`, '', '<!-- rabbithole-profile-json', JSON.stringify(extension), 'rabbithole-profile-json -->', '',
  ].join('\n');
  return { 'AGENTS.md': body, 'PACKAGE.yaml': 'format: "oaf-package"\nformatVersion: "1.0.0"\nversion: "1.0.0"\ncontents:\n  mode: "bundled"\n' };
}

function agentpk(profile) {
  return {
    name: profile.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase(), version: '1.0.0',
    description: instructions(profile) || profile.description || profile.name,
    runtime: 'rabbithole-profile', entrypoint: 'profile.json',
  };
}

function afps(profile) {
  return {
    schema_version: '0.3', name: `@rabbithole/${profile.id}`, version: '1.0.0', type: 'agent',
    description: profile.description || profile.name, dependencies: { skills: [], integrations: [], mcp_servers: [] },
    'x-rabbithole-profile': clone(profile),
  };
}

function parseYaml(source) {
  const lines = String(source).replace(/^\uFEFF/, '').split(/\r?\n/).map((text, index) => ({ text, index })).filter(x => x.text.trim() && !/^\s*#/.test(x.text));
  const scalar = raw => {
    const s = raw.trim(); if (!s) return '';
    if (s === 'null' || s === '~') return null; if (s === 'true') return true; if (s === 'false') return false;
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) return Number(s);
    if ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'")) return s[0] === '"' ? JSON.parse(s) : s.slice(1, -1).replace(/''/g, "'");
    if (s.startsWith('[') || s.startsWith('{')) { try { return JSON.parse(s.replace(/,\s*([\]}])/g, '$1')); } catch {} }
    return s.replace(/\s+#.*$/, '');
  };
  function parseBlock(start, indent) {
    const isArray = lines[start]?.text.startsWith(' '.repeat(indent) + '- '); const out = isArray ? [] : {};
    let i = start;
    while (i < lines.length) {
      const line = lines[i].text, n = line.match(/^ */)[0].length;
      if (n < indent) break; if (n > indent) throw Error(`Invalid YAML indentation at line ${lines[i].index + 1}.`);
      const content = line.slice(indent);
      if (isArray) {
        if (!content.startsWith('-')) break;
        const rest = content.slice(1).trim();
        if (!rest) { if (lines[i + 1] && lines[i + 1].text.match(/^ */)[0].length > indent) { const child = parseBlock(i + 1, lines[i + 1].text.match(/^ */)[0].length); out.push(child.value); i = child.next; } else { out.push(null); i++; } continue; }
        const colon = rest.indexOf(':');
        if (colon > 0) {
          const obj = {}, key = rest.slice(0, colon).trim(), val = rest.slice(colon + 1).trim();
          if (val === '|' || val === '>') { let j=i+1, parts=[]; while(j<lines.length&&lines[j].text.match(/^ */)[0].length>indent+2)parts.push(lines[j++].text.slice(indent+4)); obj[key]=parts.join(val==='>'?' ':'\n'); i=j; }
          else if (val) { obj[key]=scalar(val); i++; }
          else if(lines[i+1]&&lines[i+1].text.match(/^ */)[0].length>indent+2){const child=parseBlock(i+1,lines[i+1].text.match(/^ */)[0].length);obj[key]=child.value;i=child.next;} else {obj[key]=null;i++;}
          if(lines[i]&&lines[i].text.match(/^ */)[0].length===indent+2&&!lines[i].text.slice(indent+2).startsWith('-')){const tail=parseBlock(i,indent+2);Object.assign(obj,tail.value);i=tail.next;} out.push(obj); continue;
        }
        out.push(scalar(rest)); i++; continue;
      }
      const colon = content.indexOf(':'); if (colon < 1) throw Error(`Invalid YAML mapping at line ${lines[i].index + 1}.`);
      const key = scalar(content.slice(0, colon)), rest = content.slice(colon + 1).trim();
      if (rest === '|' || rest === '>') { const folded=rest==='>'; let j=i+1,parts=[];while(j<lines.length&&lines[j].text.match(/^ */)[0].length>indent)parts.push(lines[j++].text.slice(indent+2));out[key]=parts.join(folded?' ':'\n');i=j; }
      else if(rest){out[key]=scalar(rest);i++;}
      else if(lines[i+1]&&lines[i+1].text.match(/^ */)[0].length>indent){const child=parseBlock(i+1,lines[i+1].text.match(/^ */)[0].length);out[key]=child.value;i=child.next;}else{out[key]=null;i++;}
    }
    return { value: out, next: i };
  }
  if (!lines.length) return {};
  return parseBlock(0, lines[0].text.match(/^ */)[0].length).value;
}

function select(profile, selected) {
  const keep = new Set(Array.isArray(selected) ? selected : SECTIONS);
  const output = { format: profile.format, id: profile.id, name: profile.name, description: profile.description };
  for (const section of SECTIONS) {
    if (section === 'identity' || !keep.has(section)) continue;
    const key = section === 'configuration' ? 'configuration' : section;
    if (profile[key] !== undefined) output[key] = clone(profile[key]);
  }
  // A selected export has explicit presence metadata so import can distinguish
  // an intentionally empty section from one omitted by the exporter.
  output['x-rabbithole-sections'] = SECTIONS.filter(x => x === 'identity' || keep.has(x));
  return output;
}

function restore(candidate) {
  if (candidate?.['x-rabbithole-profile']?.format === 'rabbithole-agent-profile/v1') return clone(candidate['x-rabbithole-profile']);
  const annotation = candidate?.metadata?.annotations?.['rabbithole.profile.json'];
  if (typeof annotation === 'string') { try { const parsed = JSON.parse(annotation); if (parsed?.format === 'rabbithole-agent-profile/v1') return parsed; } catch {} }
  if (candidate?.profile?.format === 'rabbithole-agent-profile/v1') return clone(candidate.profile);
  return null;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) { c ^= byte; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const locals = [], central = []; let offset = 0;
  for (const [name, raw] of Object.entries(files)) {
    const n = Buffer.from(name), data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw), crc = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26); locals.push(local, n, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42); central.push(c, n); offset += local.length + n.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}
function unzip(buffer) {
  let eocd = -1; for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Error('Invalid ZIP archive.');
  const count = buffer.readUInt16LE(eocd + 10); let at = buffer.readUInt32LE(eocd + 16), total = 0; const files = {};
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw Error('Invalid ZIP directory.');
    const method = buffer.readUInt16LE(at + 10), expectedCrc = buffer.readUInt32LE(at + 16), compressed = buffer.readUInt32LE(at + 20), uncompressed = buffer.readUInt32LE(at + 24), nameLen = buffer.readUInt16LE(at + 28), extraLen = buffer.readUInt16LE(at + 30), commentLen = buffer.readUInt16LE(at + 32), localAt = buffer.readUInt32LE(at + 42), name = buffer.toString('utf8', at + 46, at + 46 + nameLen);
    if (name.startsWith('/') || name.split('/').includes('..')) throw Error('Archive contains an unsafe path.');
    total += uncompressed; if (total > 4 * 1024 * 1024) throw Error('Expanded agent package exceeds 4 MB.');
    const localName = buffer.readUInt16LE(localAt + 26), localExtra = buffer.readUInt16LE(localAt + 28), dataAt = localAt + 30 + localName + localExtra, bytes = buffer.subarray(dataAt, dataAt + compressed);
    if (method !== 0 && method !== 8) throw Error('Unsupported ZIP compression method.');
    files[name] = method === 8 ? zlib.inflateRawSync(bytes, { maxOutputLength: 4 * 1024 * 1024 }) : Buffer.from(bytes);
    if (files[name].length !== uncompressed || crc32(files[name]) !== expectedCrc) throw Error(`ZIP integrity check failed for ${name}.`);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
function tar(files) {
  const blocks = [];
  for (const [name, raw] of Object.entries(files)) {
    const n = Buffer.from(name), data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw), h = Buffer.alloc(512);
    h.write(n.toString('utf8').slice(0, 100), 0); h.write('0000600\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.fill(32, 148, 156); h[156] = 48; h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148); blocks.push(h, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
function untarGzip(input) {
  const data = zlib.gunzipSync(input, { maxOutputLength: 4 * 1024 * 1024 }), files = {};
  for (let at = 0; at + 512 <= data.length;) {
    const h = data.subarray(at, at + 512); if (h.every(x => x === 0)) break;
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/, ''), size = parseInt(h.toString('ascii', 124, 136).replace(/\0.*$/, '').trim() || '0', 8);
    if (!name || name.startsWith('/') || name.split('/').includes('..')) throw Error('Archive contains an unsafe path.');
    files[name] = Buffer.from(data.subarray(at + 512, at + 512 + size)); at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

module.exports = { SECTIONS, select, restore, agf, aps, oaf, agentpk, afps, zip, unzip, tar, untarGzip, parseYaml };
