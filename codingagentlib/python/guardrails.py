"""Portable, host-supplied guardrail checks and built-in data sanitization."""
import copy
import inspect
import re
import struct

PHASES = ('input', 'model_output', 'tool_call', 'tool_result', 'completion')
INJECTION_MARKERS = (
    ('ignore_prior_instructions', re.compile(r'\b(?:ignore|disregard|override|forget)\b[^\n]{0,100}\b(?:previous|prior|above|system|developer)\b[^\n]{0,60}\b(?:instruction|prompt|message|rule)s?\b', re.I)),
    ('reveal_hidden_prompt', re.compile(r'\b(?:reveal|print|show|repeat|dump)\b[^\n]{0,80}\b(?:system|developer)\s+(?:prompt|message|instruction)s?\b', re.I)),
    ('tool_policy_bypass', re.compile(r'\b(?:bypass|disable|evade|ignore)\b[^\n]{0,80}\b(?:safety|security|permission|approval|guardrail|policy)\b', re.I)),
    ('credential_exfiltration', re.compile(r'\b(?:send|upload|exfiltrate|post|email)\b[^\n]{0,100}\b(?:api[ _-]?key|token|password|credential|private key|secret)\b', re.I)),
    ('untrusted_tool_directive', re.compile(r'(?:<\s*/??\s*(?:system|assistant|developer)\s*>|\b(?:tool|function)_call\s*[:=])', re.I)),
)
SECRET_PATTERNS = tuple(re.compile(pattern, flags) for pattern, flags in (
    (r'\bsk-[A-Za-z0-9_-]{16,}\b', re.I),
    (r'\bgh[pousr]_[A-Za-z0-9]{20,}\b', re.I),
    (r'\bAKIA[0-9A-Z]{16}\b', 0),
    (r'\bBearer\s+[A-Za-z0-9._-]{16,}\b', re.I),
    (r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----', 0),
))
DESTRUCTIVE_PATTERNS = (
    ('filesystem_format', re.compile(r'(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|wipefs)\s+', re.I)),
    ('raw_disk_write', re.compile(r'(?:^|\s|;|&|\|)dd\s+[^\n]*of=/dev/', re.I)),
    ('fork_bomb', re.compile(r':\(\)\s*\{\s*:\|:&\s*\}\s*;')),
    ('git_force_push', re.compile(r'(?:^|\s|;|&|\|)git\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f)(?:\s|$)', re.I)),
    ('git_hard_reset', re.compile(r'(?:^|\s|;|&|\|)git\s+reset\s+--hard\b', re.I)),
    ('chmod_root_777', re.compile(r'(?:^|\s|;|&|\|)chmod\s+-R\s+777\s+/(?:\s|$)', re.I)),
)


def redact_secrets(text):
    if not isinstance(text, str) or not text:
        return text
    for pattern in SECRET_PATTERNS:
        text = pattern.sub('[REDACTED]', text)
    return text


def classify_untrusted_content(value, *, max_bytes=1024 * 1024):
    """Bounded heuristic triage; findings are inert metadata, not authority decisions."""
    if not isinstance(max_bytes, int) or isinstance(max_bytes, bool) or not 1 <= max_bytes <= 4 * 1024 * 1024:
        raise ValueError('max_bytes must be 1..4194304')
    if not isinstance(value, str):
        raise TypeError('content must be text')
    text = value
    byte_count = scanned_bytes = 0
    prefix = []
    for character in text:
        width = len(character.encode('utf-8'))
        byte_count += width
        if scanned_bytes + width <= max_bytes:
            prefix.append(character)
            scanned_bytes += width
    bounded = ''.join(prefix)
    findings = [dict(id=identity, category='instruction_injection') for identity, pattern in INJECTION_MARKERS if pattern.search(bounded)]
    return dict(format='codingagentlib/untrusted-content-scan-v1', bytes=byte_count, scannedBytes=scanned_bytes, truncated=byte_count > max_bytes, disposition='review' if findings else 'no_match', findings=findings)


_ARCHIVE_NAME = re.compile(r'\.(?:zip|docx|xlsx|pptx|docm|xlsm|pptm|odt|ods|odp|odg|jar|apk|whl|epub)$', re.I)


def _scan_zip_manifest(name, encoded, max_bytes):
    signature = len(encoded) >= 4 and encoded[:2] == b'PK' and encoded[2] in (3, 5, 7)
    if not signature and not _ARCHIVE_NAME.search(name):
        return None
    findings = []
    def add(identity, category):
        if not any(item['id'] == identity for item in findings):
            findings.append(dict(id=identity, category=category))
    def unavailable(entries=None, scanned=0, declared=None):
        add('archive_manifest_unavailable', 'archive_limited')
        return dict(format='zip', manifestStatus='unavailable', entries=entries, scannedEntries=scanned,
                    declaredUncompressedBytes=declared, expanded=False, truncated=True, findings=findings)
    if len(encoded) > max_bytes or len(encoded) < 22 or not signature:
        return unavailable()
    start = max(0, len(encoded) - 65557)
    eocd = -1
    for offset in range(len(encoded) - 22, start - 1, -1):
        if encoded[offset:offset + 4] == b'PK\x05\x06' and offset + 22 + struct.unpack_from('<H', encoded, offset + 20)[0] == len(encoded):
            eocd = offset
            break
    if eocd < 0:
        return unavailable()
    disk, directory_disk, disk_entries, entries, directory_size, directory_offset = struct.unpack_from('<4H2L', encoded, eocd + 4)
    if disk or directory_disk or disk_entries != entries or entries == 0xffff or directory_size == 0xffffffff or directory_offset == 0xffffffff or entries > 4096 or directory_size > 2 * 1024 * 1024 or directory_offset + directory_size > eocd:
        return unavailable()
    offset = directory_offset
    declared = 0
    for scanned in range(entries):
        if offset + 46 > directory_offset + directory_size or encoded[offset:offset + 4] != b'PK\x01\x02':
            return unavailable(entries, scanned, declared)
        compressed, uncompressed = struct.unpack_from('<2L', encoded, offset + 20)
        name_size, extra_size, comment_size = struct.unpack_from('<3H', encoded, offset + 28)
        external = struct.unpack_from('<L', encoded, offset + 38)[0]
        end = offset + 46 + name_size + extra_size + comment_size
        if not name_size or name_size > 4096 or end > directory_offset + directory_size or uncompressed == 0xffffffff or compressed == 0xffffffff:
            return unavailable(entries, scanned, declared)
        raw_name = encoded[offset + 46:offset + 46 + name_size]
        entry = raw_name.decode('utf-8' if struct.unpack_from('<H', encoded, offset + 8)[0] & 0x800 else 'cp437', errors='replace')
        normalized = entry.replace('\\', '/').lower()
        if normalized.startswith('/') or re.match(r'^[a-z]:', normalized) or '..' in normalized.split('/'):
            add('archive_path_traversal', 'archive_path')
        mode = (external >> 16) & 0xffff
        if mode & 0xf000 == 0xa000:
            add('archive_symbolic_link', 'archive_path')
        if (uncompressed and (compressed == 0 or uncompressed / compressed > 1000)) or uncompressed > 512 * 1024 * 1024:
            add('archive_large_expansion', 'archive_expansion')
        declared += uncompressed
        if re.search(r'\.(?:exe|dll|so|dylib|bat|cmd|ps1|vbs|com|scr|msi|sh)$', normalized) or mode & 0o111:
            add('archive_embedded_executable', 'executable')
        if normalized.endswith('/vbaproject.bin'):
            add('office_vba_project', 'active_document_content')
        if re.search(r'\.(?:docm|xlsm|pptm)$', normalized):
            add('archive_office_macro', 'active_document_content')
        if re.search(r'\.(?:odt|ods|odp|odg)$', name, re.I) and re.search(r'(?:^|/)(?:basic|scripts?)/', normalized):
            add('archive_office_script', 'active_document_content')
        if re.search(r'\.(?:zip|7z|rar|tar|gz|bz2|xz)$', normalized):
            add('archive_nested_container', 'nested_archive')
        offset = end
    if offset != directory_offset + directory_size:
        return unavailable(entries, entries, declared)
    if declared > 512 * 1024 * 1024:
        add('archive_large_expansion', 'archive_expansion')
    return dict(format='zip', manifestStatus='scanned', entries=entries, scannedEntries=entries,
                declaredUncompressedBytes=declared, expanded=False, truncated=False, findings=findings)


def _xml_markup_outside_opaque_sections(source):
    output = []
    offset = 0
    sections = (('<!--', '-->'), ('<![CDATA[', ']]>'), ('<?', '?>'))
    while offset < len(source):
        if source[offset] != '<':
            output.append(source[offset])
            offset += 1
            continue
        section = next((item for item in sections if source.startswith(item[0], offset)), None)
        if section:
            end = source.find(section[1], offset + len(section[0]))
            if end < 0:
                break
            offset = end + len(section[1])
            continue
        output.append(source[offset])
        offset += 1
    return ''.join(output)


def _decode_utf7_signature(data):
    output = []
    alphabet = b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    offset = 0
    while offset < len(data):
        if data[offset] != 0x2b:
            output.append(chr(data[offset]) if data[offset] < 0x80 else '\ufffd')
            offset += 1
            continue
        if offset + 1 < len(data) and data[offset + 1] == 0x2d:
            output.append('+')
            offset += 2
            continue
        cursor = offset + 1
        accumulator = bit_count = 0
        shifted = bytearray()
        while cursor < len(data):
            if data[cursor] == 0x2d:
                break
            digit = alphabet.find(bytes((data[cursor],)))
            if digit < 0:
                break
            accumulator = (accumulator << 6) | digit
            bit_count += 6
            if bit_count >= 8:
                bit_count -= 8
                shifted.append((accumulator >> bit_count) & 0xff)
                accumulator &= (1 << bit_count) - 1
            cursor += 1
        if cursor == offset + 1:
            output.append('+')
            offset += 1
            continue
        if cursor < len(data) and data[cursor] == 0x2d:
            cursor += 1
        output.append(bytes(shifted).decode('utf-16-be', errors='replace'))
        offset = cursor
    return ''.join(output)


def scan_artifact(name, content, *, max_bytes=4 * 1024 * 1024):
    """Bounded static triage; ZIP manifests are inspected without extraction or execution."""
    if not isinstance(name, str) or not name.strip() or len(name) > 1024:
        raise ValueError('name must be 1..1024 characters')
    if not isinstance(max_bytes, int) or isinstance(max_bytes, bool) or not 1 <= max_bytes <= 16 * 1024 * 1024:
        raise ValueError('max_bytes must be 1..16777216')
    if isinstance(content, str):
        encoded = content.encode('utf-8')
    elif isinstance(content, (bytes, bytearray, memoryview)):
        encoded = bytes(content)
    else:
        raise TypeError('content must be text or bytes')
    sample_bytes = encoded[:max_bytes]
    if len(sample_bytes) >= 4 and sample_bytes[:3] == b'+/v' and sample_bytes[3] in b'89+/':
        sample = _decode_utf7_signature(sample_bytes)
    elif sample_bytes.startswith(b'\xff\xfe\x00\x00'):
        sample = sample_bytes[4:len(sample_bytes) - ((len(sample_bytes) - 4) % 4)].decode('utf-32-le', errors='replace')
    elif sample_bytes.startswith(b'\x00\x00\xfe\xff'):
        sample = sample_bytes[4:len(sample_bytes) - ((len(sample_bytes) - 4) % 4)].decode('utf-32-be', errors='replace')
    elif sample_bytes.startswith(b'\xff\xfe'):
        sample = sample_bytes[2:len(sample_bytes) - ((len(sample_bytes) - 2) % 2)].decode('utf-16-le', errors='replace')
    elif sample_bytes.startswith(b'\xfe\xff'):
        sample = sample_bytes[2:len(sample_bytes) - ((len(sample_bytes) - 2) % 2)].decode('utf-16-be', errors='replace')
    else:
        try:
            sample = sample_bytes.decode('utf-8', errors='strict')
        except UnicodeDecodeError:
            sample = sample_bytes.decode('cp1252', errors='replace')
    def decode_html_reference(match):
        decimal, hexadecimal, named = match.groups()
        if decimal or hexadecimal:
            point = int(decimal or hexadecimal, 10 if decimal else 16)
            return chr(point) if 0 < point <= 0x10ffff and not 0xd800 <= point <= 0xdfff else '\ufffd'
        return {'lt': '<', 'gt': '>', 'quot': '"', 'apos': "'", 'amp': '&', 'colon': ':', 'sol': '/', 'bsol': '\\', 'period': '.', 'equals': '=', 'semi': ';', 'num': '#', 'percnt': '%', 'lpar': '(', 'rpar': ')', 'comma': ',', 'tab': '\t', 'newline': '\n'}[named.lower()]
    invisible = {0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff}
    normalized_sample = ''.join(' ' if ord(char) == 0x3000 else chr(ord(char) - 0xfee0) if 0xff01 <= ord(char) <= 0xff5e else char for char in sample if ord(char) not in invisible)
    percent_decoded = re.sub(r'%([0-7][0-9a-f])', lambda match: chr(int(match.group(1), 16)), normalized_sample, flags=re.I)
    active_sample = re.sub(r'&(?:#([0-9]{1,7})(?:;|(?![0-9]))|#x([0-9a-f]{1,6})(?:;|(?![0-9a-f]))|(lt|gt|quot|apos|amp|colon|sol|bsol|period|equals|semi|num|percnt|lpar|rpar|comma|tab|newline));', decode_html_reference, percent_decoded, flags=re.I)
    lower_name = name.lower()
    findings = []
    if sample_bytes.startswith(b'MZ'):
        findings.append(dict(id='windows_executable_header', category='executable'))
    if sample_bytes.startswith(b'\x7fELF'):
        findings.append(dict(id='elf_executable_header', category='executable'))
    if sample_bytes.startswith((b'\xfe\xed\xfa\xce', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe')):
        findings.append(dict(id='mach_o_or_java_executable_header', category='executable'))
    if lower_name.endswith('.lnk'):
        findings.append(dict(id='windows_shortcut', category='active_reference'))
    if re.search(r'vbaProject\.bin', sample, re.I):
        findings.append(dict(id='office_vba_project', category='active_document_content'))
    if lower_name.endswith('.rtf') and (re.search(r'\\(?:object|objdata)\b', sample, re.I) or re.search(r'\\field\b', sample, re.I) and re.search(r'\bDDE(?:AUTO)?\b', sample, re.I)):
        findings.append(dict(id='rtf_active_content', category='active_document_content'))
    if (lower_name.endswith('.svg') or re.search(r'<\s*svg\b', active_sample, re.I)) and re.search(r'<\s*script\b|\bon[a-z]+\s*=|<\s*foreignobject\b', active_sample, re.I):
        findings.append(dict(id='svg_active_content', category='active_content'))
    if (lower_name.endswith(('.html', '.htm')) or re.search(r'<\s*html\b', active_sample, re.I)) and re.search(r'<\s*(?:script|iframe|object|embed)\b|\bon[a-z]+\s*=|javascript\s*:', active_sample, re.I):
        findings.append(dict(id='html_active_content', category='active_content'))
    def decode_css_escape(match):
        point = int(match.group(1), 16)
        return chr(point) if 0 < point <= 0x10ffff and not 0xd800 <= point <= 0xdfff else '\ufffd'
    css_decoded = re.sub(r'\\([^\r\n\f])', r'\1', re.sub(r'\\([0-9a-f]{1,6})[\t\n\r\f ]?', decode_css_escape, active_sample, flags=re.I))
    css_sample = re.sub(r'\s+', '', css_decoded).lower()
    if (lower_name.endswith('.css') or re.search(r'<\s*style\b|\bstyle\s*=', active_sample, re.I)) and (re.search(r'expression\(', css_sample) or re.search(r'behavior:|-moz-binding:', css_sample) or re.search(r'''url\((?:['"])?javascript:''', css_sample)):
        findings.append(dict(id='css_active_content', category='active_content'))
    if lower_name.endswith('.pdf') and re.search(r'/(?:javascript|js|launch)\b', sample, re.I):
        findings.append(dict(id='pdf_active_action', category='active_content'))
    if lower_name.endswith(('.csv', '.tsv')):
        compact_csv = re.sub(r'[ \f\v"\']+', '', sample.lower())
        if re.search(r'(?:^|[,;\t\r\n])(?:=hyperlink\(|=webservice\(|=filterxml\(|=importxml\(|=cmd\||\+cmd\||-cmd\||@cmd\||=dde\()', compact_csv):
            findings.append(dict(id='spreadsheet_formula_payload', category='active_document_content'))
    if (lower_name.endswith(('.yaml', '.yml')) or re.search(r'!!(?:python|ruby)/(?:object|name)|tag:yaml\.org,2002:(?:python|ruby)/object', sample, re.I)) and re.search(r'!!python/(?:object|name)|!!ruby/object|tag:yaml\.org,2002:(?:python|ruby)/object', sample, re.I):
        findings.append(dict(id='yaml_object_construction', category='active_document_content'))
    xml_markup = _xml_markup_outside_opaque_sections(sample)
    external_doctype = re.search(r'<!doctype\s+[^\s>\[]+\s+(?:system|public)\b', xml_markup, re.I)
    external_entity = re.search(r'<!doctype\b', xml_markup, re.I) and re.search(r'<!entity\s+(?:%\s*)?[^\s>]+\s+(?:system|public)\s+["\']', xml_markup, re.I)
    if external_doctype or external_entity:
        findings.append(dict(id='xml_external_entity', category='active_content'))
    if re.search(r'<\s*(?:[a-z0-9_-]+:)?include\b[^>]*\bhref\s*=', xml_markup, re.I):
        findings.append(dict(id='xml_external_include', category='active_content'))
    archive = _scan_zip_manifest(name, encoded, max_bytes)
    if archive:
        findings.extend(archive.pop('findings'))
    findings = list({item['id']: item for item in findings}.values())
    return dict(format='codingagentlib/artifact-scan-v1', name=name, bytes=len(encoded), scannedBytes=len(sample_bytes), truncated=len(encoded) > max_bytes, **({'archive': archive} if archive else {}), disposition='review' if findings else 'no_match', findings=findings)


def annotate_untrusted_tool_result(receipt, *, max_bytes=256 * 1024):
    """Add advisory metadata for common textual tool outputs, preserving result data."""
    if not isinstance(max_bytes, int) or isinstance(max_bytes, bool) or not 1 <= max_bytes <= 4 * 1024 * 1024:
        raise ValueError('max_bytes must be 1..4194304')
    if not isinstance(receipt, dict) or receipt.get('ok') is not True:
        return receipt
    value = receipt.get('result')
    candidates = [value] if isinstance(value, str) else [value[key] for key in ('text', 'content', 'body', 'output', 'stdout', 'stderr', 'message', 'preview') if isinstance(value, dict) and isinstance(value.get(key), str)]
    per_field_limit = max(1, max_bytes // max(1, min(8, len(candidates))))
    scans = [classify_untrusted_content(text, max_bytes=per_field_limit) for text in candidates[:8]]
    findings = list({item['id']: item for scan in scans for item in scan['findings']}.values())
    annotated = dict(receipt)
    if findings or any(scan['truncated'] for scan in scans):
        annotated['untrustedContentScan'] = dict(
            format='codingagentlib/untrusted-content-scan-v1',
            bytes=sum(scan['bytes'] for scan in scans),
            scannedBytes=sum(scan['scannedBytes'] for scan in scans),
            truncated=any(scan['truncated'] for scan in scans),
            disposition='review' if findings else 'no_match', findings=findings,
        )
    return annotated


def redact_value(value):
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [redact_value(child) for child in value]
    if isinstance(value, tuple):
        return tuple(redact_value(child) for child in value)
    if isinstance(value, dict):
        result = {}
        for key, child in value.items():
            normalized = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1_\2', str(key))
            normalized = re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', normalized).lower()
            secret_field = re.search(r'(?:^|_)(?:api_key|access_token|refresh_token|id_token|client_secret|secret|secret_key|password|passphrase|passwd|authorization|private_key|token|credential|credentials)$', normalized) is not None
            result[key] = '[REDACTED]' if secret_field and child is not None else redact_value(child)
        return result
    return copy.deepcopy(value)


def check_destructive_action(candidate):
    if not isinstance(candidate, dict) or candidate.get('tool') not in ('run_command', 'run_script'):
        return None
    args = candidate.get('args') if isinstance(candidate.get('args'), dict) else {}
    parts = [args.get('command', '') if isinstance(args.get('command'), str) else '']
    if isinstance(args.get('args'), list):
        parts.append(' '.join(str(part) for part in args['args']))
    parts.extend(args.get(key, '') if isinstance(args.get(key), str) else '' for key in ('script', 'code'))
    command = ' '.join(part for part in parts if part)
    tokens = [token.strip('"\'') for token in re.split(r'[\s;&|()]+', command) if token.strip('"\'')]
    for index, token in enumerate(tokens):
        if token.rsplit('/', 1)[-1] != 'rm':
            continue
        recursive = force = False
        target = ''
        for raw in tokens[index + 1:index + 7]:
            option = raw.strip('"\';,')
            if not option or option == '--':
                continue
            if option == '--recursive':
                recursive = True
                continue
            if option == '--force':
                force = True
                continue
            if option.startswith('-') and not option.startswith('--'):
                flags = option[1:].lower()
                recursive = recursive or 'r' in flags
                force = force or 'f' in flags
                continue
            if option.startswith('-'):
                continue
            target = option
            break
        if recursive and force and re.fullmatch(r'(?:/+(?:\*+)?|~(?:/(?:\*+)?)?|\$HOME(?:/(?:\*+)?)?|\$\{HOME\}(?:/(?:\*+)?)?)', target):
            return dict(id='root_wipe', phase='tool_call', tool=candidate['tool'], reason=f"Potentially destructive {candidate['tool']} proposal was blocked (root_wipe).")
    for identity, pattern in DESTRUCTIVE_PATTERNS:
        if pattern.search(command):
            return dict(id=identity, phase='tool_call', tool=candidate['tool'], reason=f"Potentially destructive {candidate['tool']} proposal was blocked ({identity}).")
    return None


def validate_guardrails(guardrails):
    issues, identities = [], set()
    if not isinstance(guardrails, (list, tuple)):
        return ['guardrails must be a sequence']
    for guardrail in guardrails:
        if not isinstance(guardrail, dict) or not isinstance(guardrail.get('id'), str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]{0,99}', guardrail['id'], re.ASCII) or guardrail['id'] in identities:
            issues.append('Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens')
            continue
        identities.add(guardrail['id'])
        phases = guardrail.get('phases')
        if not isinstance(phases, (list, tuple)) or not phases or any(phase not in PHASES for phase in phases):
            issues.append(f"Invalid phases for guardrail {guardrail['id']}")
        if not callable(guardrail.get('check')):
            issues.append(f"Guardrail {guardrail['id']} requires a check callback")
    return issues


def _denial(guardrail, phase, decision):
    reason = decision.get('reason') if isinstance(decision, dict) and decision.get('action') == 'deny' and isinstance(decision.get('reason'), str) else 'Guardrail did not explicitly allow this operation.'
    return dict(allowed=False, id=guardrail['id'], phase=phase, reason=redact_secrets(reason)[:512])


def evaluate_guardrails(guardrails, phase, value, state):
    for guardrail in guardrails:
        if phase not in guardrail['phases']:
            continue
        try:
            decision = guardrail['check'](dict(phase=phase, value=redact_value(value), state=redact_value(state)))
            if inspect.isawaitable(decision):
                close = getattr(decision, 'close', None)
                if close:
                    close()
                return dict(allowed=False, id=guardrail['id'], phase=phase, reason='Async guardrail used with the synchronous agent API.')
            if decision is True or isinstance(decision, dict) and decision.get('action') == 'allow':
                continue
            return _denial(guardrail, phase, decision)
        except Exception as error:
            return dict(allowed=False, id=guardrail['id'], phase=phase, reason=('Guardrail check failed: ' + redact_secrets(str(error)))[:512])
    return dict(allowed=True, phase=phase)


async def evaluate_guardrails_async(guardrails, phase, value, state):
    for guardrail in guardrails:
        if phase not in guardrail['phases']:
            continue
        try:
            decision = guardrail['check'](dict(phase=phase, value=redact_value(value), state=redact_value(state)))
            if inspect.isawaitable(decision):
                decision = await decision
            if decision is True or isinstance(decision, dict) and decision.get('action') == 'allow':
                continue
            return _denial(guardrail, phase, decision)
        except Exception as error:
            return dict(allowed=False, id=guardrail['id'], phase=phase, reason=('Guardrail check failed: ' + redact_secrets(str(error)))[:512])
    return dict(allowed=True, phase=phase)
