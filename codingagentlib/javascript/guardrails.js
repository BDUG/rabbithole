'use strict';

const PHASES = Object.freeze(['input', 'model_output', 'tool_call', 'tool_result', 'completion']);
const INJECTION_MARKERS = Object.freeze([
  ['ignore_prior_instructions', /\b(?:ignore|disregard|override|forget)\b[^\n]{0,100}\b(?:previous|prior|above|system|developer)\b[^\n]{0,60}\b(?:instruction|prompt|message|rule)s?\b/i],
  ['reveal_hidden_prompt', /\b(?:reveal|print|show|repeat|dump)\b[^\n]{0,80}\b(?:system|developer)\s+(?:prompt|message|instruction)s?\b/i],
  ['tool_policy_bypass', /\b(?:bypass|disable|evade|ignore)\b[^\n]{0,80}\b(?:safety|security|permission|approval|guardrail|policy)\b/i],
  ['credential_exfiltration', /\b(?:send|upload|exfiltrate|post|email)\b[^\n]{0,100}\b(?:api[ _-]?key|token|password|credential|private key|secret)\b/i],
  ['untrusted_tool_directive', /(?:<\s*\/??\s*(?:system|assistant|developer)\s*>|\b(?:tool|function)_call\s*[:=])/i],
]);
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];
const DESTRUCTIVE_PATTERNS = [
  { id: 'filesystem_format', regex: /(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|wipefs)\s+/i },
  { id: 'raw_disk_write', regex: /(?:^|\s|;|&|\|)dd\s+[^\n]*of=\/dev\//i },
  { id: 'fork_bomb', regex: /:\(\)\s*\{\s*:\|:&\s*\}\s*;/ },
  { id: 'git_force_push', regex: /(?:^|\s|;|&|\|)git\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f)(?:\s|$)/i },
  { id: 'git_hard_reset', regex: /(?:^|\s|;|&|\|)git\s+reset\s+--hard\b/i },
  { id: 'chmod_root_777', regex: /(?:^|\s|;|&|\|)chmod\s+-R\s+777\s+\/(?:\s|$)/i },
];

function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text;
  let result = text;
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, '[REDACTED]');
  return result;
}

/** Heuristic triage only. Findings are inert metadata and never grant or deny authority. */
function classifyUntrustedContent(value, { maxBytes = 1024 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 4 * 1024 * 1024) throw Error('maxBytes must be 1..4194304.');
  if (typeof value !== 'string') throw Error('Content must be text.');
  const text = value;
  let bytes = 0, scannedBytes = 0;
  const prefix = [];
  for (const character of text) {
    const point = character.codePointAt(0), width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    bytes += width;
    if (scannedBytes + width <= maxBytes) { prefix.push(character); scannedBytes += width; }
  }
  const bounded = prefix.join('');
  const findings = INJECTION_MARKERS.filter(([, pattern]) => pattern.test(bounded)).map(([id]) => ({ id, category: 'instruction_injection' }));
  return { format: 'codingagentlib/untrusted-content-scan-v1', bytes, scannedBytes, truncated: bytes > maxBytes, disposition: findings.length ? 'review' : 'no_match', findings };
}

const ZIP_EOCD = 0x06054b50, ZIP_CENTRAL = 0x02014b50;
const ZIP_ENTRY_LIMIT = 4096, ZIP_DIRECTORY_LIMIT = 2 * 1024 * 1024;
const ARCHIVE_EXTENSIONS = /\.(?:zip|docx|xlsx|pptx|docm|xlsm|pptm|odt|ods|odp|odg|jar|apk|whl|epub)$/i;
function scanZipManifest(name, bytes, maxBytes) {
  const signature = bytes.length >= 4 && (bytes[0] === 0x50 && bytes[1] === 0x4b && ([0x03,0x05,0x07].includes(bytes[2])));
  const namedArchive = ARCHIVE_EXTENSIONS.test(name);
  if (!signature && !namedArchive) return null;
  const findings = [], unavailable = () => ({ format:'zip',manifestStatus:'unavailable',entries:null,scannedEntries:0,declaredUncompressedBytes:null,expanded:false,truncated:true });
  const unavailableFind = () => findings.push({ id:'archive_manifest_unavailable',category:'archive_limited' });
  if (bytes.length > maxBytes || bytes.length < 22 || !signature) { unavailableFind(); return { ...unavailable(), findings }; }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), start = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i=bytes.length-22;i>=start;i--) if(view.getUint32(i,true)===ZIP_EOCD && i+22+view.getUint16(i+20,true)===bytes.length){eocd=i;break;}
  if(eocd<0){unavailableFind();return {...unavailable(),findings};}
  const disk=view.getUint16(eocd+4,true),directoryDisk=view.getUint16(eocd+6,true),diskEntries=view.getUint16(eocd+8,true),entries=view.getUint16(eocd+10,true),directoryBytes=view.getUint32(eocd+12,true),directoryOffset=view.getUint32(eocd+16,true);
  if(disk||directoryDisk||diskEntries!==entries||entries===0xffff||directoryBytes===0xffffffff||directoryOffset===0xffffffff||entries>ZIP_ENTRY_LIMIT||directoryBytes>ZIP_DIRECTORY_LIMIT||directoryOffset+directoryBytes>eocd){unavailableFind();return {...unavailable(),findings};}
  let offset=directoryOffset,scannedEntries=0,declaredUncompressedBytes=0,largeExpansion=false;
  const seen=new Set(),add=(id,category)=>{if(!seen.has(id)){seen.add(id);findings.push({id,category});}};
  for(;scannedEntries<entries;scannedEntries++){
    if(offset+46>directoryOffset+directoryBytes||view.getUint32(offset,true)!==ZIP_CENTRAL){unavailableFind();return {...unavailable(),entries,scannedEntries,findings};}
    const compressed=view.getUint32(offset+20,true),uncompressed=view.getUint32(offset+24,true),nameLength=view.getUint16(offset+28,true),extraLength=view.getUint16(offset+30,true),commentLength=view.getUint16(offset+32,true),external=view.getUint32(offset+38,true),end=offset+46+nameLength+extraLength+commentLength;
    if(!nameLength||nameLength>4096||end>directoryOffset+directoryBytes||uncompressed===0xffffffff||compressed===0xffffffff){unavailableFind();return {...unavailable(),entries,scannedEntries,findings};}
    const nameBytes=bytes.subarray(offset+46,offset+46+nameLength),entryName=Array.from(nameBytes,byte=>String.fromCharCode(byte)).join(''),normalized=entryName.replace(/\\/g,'/'),lower=normalized.toLowerCase(),parts=normalized.split('/');
    if(normalized.startsWith('/')||/^[a-z]:/i.test(normalized)||parts.some(part=>part==='..'))add('archive_path_traversal','archive_path');
    const unixMode=external>>>16,unixType=unixMode&0xf000;
    if(unixType===0xa000)add('archive_symbolic_link','archive_path');
    if(uncompressed>0&&uncompressed/compressed>1000||uncompressed>512*1024*1024)add('archive_large_expansion','archive_expansion');
    declaredUncompressedBytes+=uncompressed;
    if(/\.(?:exe|dll|so|dylib|bat|cmd|ps1|vbs|com|scr|msi|sh)$/i.test(lower)||(unixMode&0o111)!==0)add('archive_embedded_executable','executable');
    if(/(?:^|\/)vbaproject\.bin$/i.test(lower))add('office_vba_project','active_document_content');
    if(/\.(?:docm|xlsm|pptm)$/i.test(lower))add('archive_office_macro','active_document_content');
    if(/\.(?:odt|ods|odp|odg)$/i.test(name)&&/(?:^|\/)(?:basic|scripts?)\//i.test(lower))add('archive_office_script','active_document_content');
    if(/\.(?:zip|7z|rar|tar|gz|bz2|xz)$/i.test(lower))add('archive_nested_container','nested_archive');
    offset=end;
  }
  if(offset!==directoryOffset+directoryBytes){unavailableFind();return {...unavailable(),entries,scannedEntries,declaredUncompressedBytes,findings};}
  if(declaredUncompressedBytes>512*1024*1024)largeExpansion=true;
  if(largeExpansion)add('archive_large_expansion','archive_expansion');
  return {format:'zip',manifestStatus:'scanned',entries,scannedEntries,declaredUncompressedBytes,expanded:false,truncated:false,findings};
}

function xmlMarkupOutsideOpaqueSections(source) {
  let output = '', offset = 0;
  const sections = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']];
  while (offset < source.length) {
    if (source[offset] !== '<') { output += source[offset++]; continue; }
    const section = sections.find(([start]) => source.startsWith(start, offset));
    if (section) {
      const end = source.indexOf(section[1], offset + section[0].length);
      if (end < 0) break;
      offset = end + section[1].length;
      continue;
    }
    output += source[offset++];
  }
  return output;
}

/** Bounded static artifact triage. It never extracts or executes archive content. */
function scanArtifact(name, content, { maxBytes = 4 * 1024 * 1024 } = {}) {
  if (typeof name !== 'string' || !name.trim() || name.length > 1024) throw Error('Artifact name must be 1..1024 characters.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw Error('maxBytes must be 1..16777216.');
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const bytes = typeof content === 'string' ? (encoder ? encoder.encode(content) : Buffer.from(content, 'utf8')) : content instanceof Uint8Array ? content : null;
  if (!bytes) throw Error('Artifact content must be text or Uint8Array.');
  const scanned = bytes.subarray(0, maxBytes), lowerName = name.toLowerCase();
  let sample;
  const utf7Signature = scanned.length >= 4 && scanned[0] === 0x2b && scanned[1] === 0x2f && scanned[2] === 0x76 && [0x38, 0x39, 0x2b, 0x2f].includes(scanned[3]);
  if (utf7Signature) sample = decodeUtf7(scanned);
  else if (scanned.length >= 4 && scanned[0] === 0xff && scanned[1] === 0xfe && scanned[2] === 0x00 && scanned[3] === 0x00) {
    sample = '';
    for (let offset = 4; offset + 3 < scanned.length; offset += 4) {
      const point = new DataView(scanned.buffer, scanned.byteOffset + offset, 4).getUint32(0, true);
      sample += String.fromCodePoint(point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? point : 0xfffd);
    }
  } else if (scanned.length >= 4 && scanned[0] === 0x00 && scanned[1] === 0x00 && scanned[2] === 0xfe && scanned[3] === 0xff) {
    sample = '';
    for (let offset = 4; offset + 3 < scanned.length; offset += 4) {
      const point = new DataView(scanned.buffer, scanned.byteOffset + offset, 4).getUint32(0, false);
      sample += String.fromCodePoint(point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? point : 0xfffd);
    }
  }
  else if (typeof TextDecoder === 'function' && scanned.length >= 2 && scanned[0] === 0xff && scanned[1] === 0xfe) sample = new TextDecoder('utf-16le').decode(scanned.subarray(2));
  else if (typeof TextDecoder === 'function' && scanned.length >= 2 && scanned[0] === 0xfe && scanned[1] === 0xff) sample = new TextDecoder('utf-16be').decode(scanned.subarray(2));
  else {
    if (typeof TextDecoder === 'function') {
      try { sample = new TextDecoder('utf-8', { fatal: true }).decode(scanned); }
      catch { sample = new TextDecoder('windows-1252').decode(scanned); }
    } else sample = scanned.toString('utf8');
  }
  const invisible = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
  const normalizedSample = Array.from(sample, character => {
    const point = character.codePointAt(0);
    if (invisible.has(point)) return '';
    if (point === 0x3000) return ' ';
    return String.fromCodePoint(point >= 0xff01 && point <= 0xff5e ? point - 0xfee0 : point);
  }).join('');
  const percentDecoded = normalizedSample.replace(/%([0-7][0-9a-f])/gi, (_escape, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  const activeSample = percentDecoded.replace(/&(?:#([0-9]{1,7})(?:;|(?![0-9]))|#x([0-9a-f]{1,6})(?:;|(?![0-9a-f]))|(lt|gt|quot|apos|amp|colon|sol|bsol|period|equals|semi|num|percnt|lpar|rpar|comma|tab|newline));/gi, (entity, decimal, hex, named) => {
    if (decimal || hex) {
      const point = Number.parseInt(decimal || hex, decimal ? 10 : 16);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
    }
    return ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', colon: ':', sol: '/', bsol: '\\', period: '.', equals: '=', semi: ';', num: '#', percnt: '%', lpar: '(', rpar: ')', comma: ',', tab: '\t', newline: '\n' })[named.toLowerCase()];
  });
  const findings = [];
  const starts = (...values) => values.some(value => scanned.length >= value.length && value.every((byte, index) => scanned[index] === byte));
  if (starts(0x4d,0x5a)) findings.push({ id: 'windows_executable_header', category: 'executable' });
  if (starts(0x7f,0x45,0x4c,0x46)) findings.push({ id: 'elf_executable_header', category: 'executable' });
  if (starts(0xfe,0xed,0xfa,0xce) || starts(0xce,0xfa,0xed,0xfe) || starts(0xfe,0xed,0xfa,0xcf) || starts(0xcf,0xfa,0xed,0xfe) || starts(0xca,0xfe,0xba,0xbe)) findings.push({ id: 'mach_o_or_java_executable_header', category: 'executable' });
  if (/\.lnk$/i.test(name)) findings.push({ id: 'windows_shortcut', category: 'active_reference' });
  if (/vbaProject\.bin/i.test(sample)) findings.push({ id: 'office_vba_project', category: 'active_document_content' });
  if (lowerName.endsWith('.rtf') && (/\\(?:object|objdata)\b/i.test(sample) || /\\field\b/i.test(sample) && /\bDDE(?:AUTO)?\b/i.test(sample))) findings.push({ id: 'rtf_active_content', category: 'active_document_content' });
  if ((lowerName.endsWith('.svg') || /<\s*svg\b/i.test(activeSample)) && /<\s*script\b|\bon[a-z]+\s*=|<\s*foreignobject\b/i.test(activeSample)) findings.push({ id: 'svg_active_content', category: 'active_content' });
  if ((lowerName.endsWith('.html') || lowerName.endsWith('.htm') || /<\s*html\b/i.test(activeSample)) && /<\s*(?:script|iframe|object|embed)\b|\bon[a-z]+\s*=|javascript\s*:/i.test(activeSample)) findings.push({ id: 'html_active_content', category: 'active_content' });
  const cssDecoded=activeSample.replace(/\\([0-9a-f]{1,6})[\t\n\r\f ]?/gi,(_escape,hex)=>{const point=Number.parseInt(hex,16);return point>0&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff)?String.fromCodePoint(point):'\ufffd';}).replace(/\\([^\r\n\f])/g,'$1');
  const cssSample=cssDecoded.replace(/\s+/g,'').toLowerCase(),hasCss=lowerName.endsWith('.css')||/<\s*style\b|\bstyle\s*=/i.test(activeSample);
  if(hasCss&&(/expression\(/.test(cssSample)||/behavior:|-moz-binding:/.test(cssSample)||/url\((?:['"])?javascript:/.test(cssSample)))findings.push({id:'css_active_content',category:'active_content'});
  if (lowerName.endsWith('.pdf') && /\/(?:javascript|js|launch)\b/i.test(sample)) findings.push({ id: 'pdf_active_action', category: 'active_content' });
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
    const compactCsv = sample.toLowerCase().replace(/[ \f\v"']/g, '');
    const found = /(?:^|[,;\t\r\n])(?:=hyperlink\(|=webservice\(|=filterxml\(|=importxml\(|=cmd\||\+cmd\||-cmd\||@cmd\||=dde\()/.test(compactCsv);
    if (found) findings.push({ id: 'spreadsheet_formula_payload', category: 'active_document_content' });
  }
  if ((lowerName.endsWith('.yaml') || lowerName.endsWith('.yml') || /!!(?:python|ruby)\/(?:object|name)|tag:yaml\.org,2002:(?:python|ruby)\/object/i.test(sample))
    && /!!python\/(?:object|name)|!!ruby\/object|tag:yaml\.org,2002:(?:python|ruby)\/object/i.test(sample)) {
    findings.push({ id: 'yaml_object_construction', category: 'active_document_content' });
  }
  const xmlMarkup = xmlMarkupOutsideOpaqueSections(sample);
  const externalDoctype = /<!doctype\s+[^\s>\[]+\s+(?:system|public)\b/i.test(xmlMarkup);
  const externalEntity = /<!doctype\b/i.test(xmlMarkup) && /<!entity\s+(?:%\s*)?[^\s>]+\s+(?:system|public)\s+["']/i.test(xmlMarkup);
  if (externalDoctype || externalEntity) findings.push({ id: 'xml_external_entity', category: 'active_content' });
  if (/<\s*(?:[a-z0-9_-]+:)?include\b[^>]*\bhref\s*=/i.test(xmlMarkup)) findings.push({ id: 'xml_external_include', category: 'active_content' });
  const archive=scanZipManifest(name,bytes,maxBytes);
  if(archive){findings.push(...archive.findings);delete archive.findings;}
  const uniqueFindings=[...new Map(findings.map(item=>[item.id,item])).values()];
  return { format: 'codingagentlib/artifact-scan-v1', name, bytes: bytes.length, scannedBytes: scanned.length, truncated: bytes.length > maxBytes, ...(archive?{archive}:{}), disposition: uniqueFindings.length ? 'review' : 'no_match', findings:uniqueFindings };
}

function decodeUtf7(bytes) {
  const output = [];
  const base64 = value => value >= 0x41 && value <= 0x5a ? value - 0x41
    : value >= 0x61 && value <= 0x7a ? value - 0x61 + 26
      : value >= 0x30 && value <= 0x39 ? value - 0x30 + 52
        : value === 0x2b ? 62 : value === 0x2f ? 63 : -1;
  for (let offset = 0; offset < bytes.length;) {
    if (bytes[offset] !== 0x2b) {
      output.push(bytes[offset] < 0x80 ? String.fromCharCode(bytes[offset]) : '\ufffd');
      offset++;
      continue;
    }
    if (bytes[offset + 1] === 0x2d) { output.push('+'); offset += 2; continue; }
    let cursor = offset + 1, accumulator = 0, bitCount = 0;
    const shifted = [];
    while (cursor < bytes.length) {
      if (bytes[cursor] === 0x2d) break;
      const digit = base64(bytes[cursor]);
      if (digit < 0) break;
      accumulator = (accumulator << 6) | digit;
      bitCount += 6;
      if (bitCount >= 8) {
        bitCount -= 8;
        shifted.push((accumulator >> bitCount) & 0xff);
        accumulator &= (1 << bitCount) - 1;
      }
      cursor++;
    }
    if (cursor === offset + 1) { output.push('+'); offset++; continue; }
    if (bytes[cursor] === 0x2d) cursor++;
    for (let index = 0; index + 1 < shifted.length; index += 2) {
      const first = (shifted[index] << 8) | shifted[index + 1];
      if (first >= 0xd800 && first <= 0xdbff && index + 3 < shifted.length) {
        const second = (shifted[index + 2] << 8) | shifted[index + 3];
        if (second >= 0xdc00 && second <= 0xdfff) {
          output.push(String.fromCodePoint(0x10000 + ((first - 0xd800) << 10) + second - 0xdc00));
          index += 2;
          continue;
        }
      }
      output.push(first >= 0xd800 && first <= 0xdfff ? '\ufffd' : String.fromCharCode(first));
    }
    if (shifted.length % 2) output.push('\ufffd');
    offset = cursor;
  }
  return output.join('');
}

/** Adds advisory scan metadata to common textual tool outputs without changing their result data. */
function annotateUntrustedToolResult(receipt, { maxBytes = 256 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 4 * 1024 * 1024) throw Error('maxBytes must be 1..4194304.');
  if (!receipt || receipt.ok !== true) return receipt;
  const value = receipt.result;
  const candidates = typeof value === 'string' ? [value] : value && typeof value === 'object' && !Array.isArray(value)
    ? ['text','content','body','output','stdout','stderr','message','preview'].map(key => value[key]).filter(item => typeof item === 'string') : [];
  const perFieldLimit = Math.max(1, Math.floor(maxBytes / Math.max(1, Math.min(8, candidates.length))));
  const scans = candidates.slice(0, 8).map(text => classifyUntrustedContent(text, { maxBytes: perFieldLimit }));
  const findings = [...new Map(scans.flatMap(scan => scan.findings).map(item => [item.id, item])).values()];
  if (!findings.length && !scans.some(scan => scan.truncated)) return receipt;
  return { ...receipt, untrustedContentScan: {
    format: 'codingagentlib/untrusted-content-scan-v1', bytes: scans.reduce((sum, scan) => sum + scan.bytes, 0),
    scannedBytes: scans.reduce((sum, scan) => sum + scan.scannedBytes, 0), truncated: scans.some(scan => scan.truncated),
    disposition: findings.length ? 'review' : 'no_match', findings,
  } };
}

function redactValue(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = String(key).replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const secretField = /(?:^|_)(?:api_key|access_token|refresh_token|id_token|client_secret|secret|secret_key|password|passphrase|passwd|authorization|private_key|token|credential|credentials)$/.test(normalizedKey);
    result[key] = secretField && child != null ? '[REDACTED]' : redactValue(child);
  }
  return result;
}

function checkDestructiveAction(candidate) {
  if (!candidate || typeof candidate !== 'object' || !['run_command', 'run_script'].includes(candidate.tool)) return null;
  const args = candidate.args && typeof candidate.args === 'object' ? candidate.args : {};
  const command = [
    typeof args.command === 'string' ? args.command : '',
    Array.isArray(args.args) ? args.args.map(String).join(' ') : '',
    typeof args.script === 'string' ? args.script : '',
    typeof args.code === 'string' ? args.code : '',
  ].filter(Boolean).join(' ');
  const tokens = command.split(/[\s;&|()]+/).map(token => token.replace(/^['"]+|['"]+$/g, '')).filter(Boolean);
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].replace(/^.*\//, '') !== 'rm') continue;
    let recursive = false, force = false, target = '';
    for (const raw of tokens.slice(index + 1, index + 7)) {
      const option = raw.replace(/^['"]+|['";,]+$/g, '');
      if (!option || option === '--') continue;
      if (option === '--recursive') { recursive = true; continue; }
      if (option === '--force') { force = true; continue; }
      if (/^-[^-]/.test(option)) { const flags = option.slice(1).toLowerCase(); recursive ||= flags.includes('r'); force ||= flags.includes('f'); continue; }
      if (option.startsWith('-')) continue;
      target = option;
      break;
    }
    if (recursive && force && /^(?:\/+(?:\*+)?|~(?:\/(?:\*+)?)?|\$HOME(?:\/(?:\*+)?)?|\$\{HOME\}(?:\/(?:\*+)?)?)$/.test(target)) {
      return { id: 'root_wipe', phase: 'tool_call', tool: candidate.tool, reason: `Potentially destructive ${candidate.tool} proposal was blocked (root_wipe).` };
    }
  }
  for (const rule of DESTRUCTIVE_PATTERNS) {
    if (rule.regex.test(command)) return { id: rule.id, phase: 'tool_call', tool: candidate.tool, reason: `Potentially destructive ${candidate.tool} proposal was blocked (${rule.id}).` };
  }
  return null;
}

function validateGuardrails(guardrails) {
  const issues = [];
  if (!Array.isArray(guardrails)) return ['guardrails must be an array'];
  const ids = new Set();
  for (const guardrail of guardrails) {
    if (!guardrail || typeof guardrail !== 'object' || !/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(guardrail.id || '') || ids.has(guardrail.id)) {
      issues.push('Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens');
      continue;
    }
    ids.add(guardrail.id);
    if (!Array.isArray(guardrail.phases) || !guardrail.phases.length || guardrail.phases.some(phase => !PHASES.includes(phase))) issues.push(`Invalid phases for guardrail ${guardrail.id}`);
    if (typeof guardrail.check !== 'function') issues.push(`Guardrail ${guardrail.id} requires a check callback`);
  }
  return issues;
}

async function evaluateGuardrails(guardrails, phase, value, state) {
  for (const guardrail of guardrails || []) {
    if (!guardrail.phases.includes(phase)) continue;
    let decision;
    try {
      decision = await guardrail.check({ phase, value: redactValue(value), state: redactValue(state) });
    } catch (error) {
      return { allowed: false, id: guardrail.id, phase, reason: `Guardrail check failed: ${redactSecrets(String(error?.message || error)).slice(0, 512)}` };
    }
    if (decision === true || decision?.action === 'allow') continue;
    const reason = decision?.action === 'deny' && typeof decision.reason === 'string' ? decision.reason : 'Guardrail did not explicitly allow this operation.';
    return { allowed: false, id: guardrail.id, phase, reason: redactSecrets(reason).slice(0, 512) };
  }
  return { allowed: true, phase };
}

module.exports = { PHASES, redactSecrets, redactValue, classifyUntrustedContent, scanArtifact, annotateUntrustedToolResult, checkDestructiveAction, validateGuardrails, evaluateGuardrails };
