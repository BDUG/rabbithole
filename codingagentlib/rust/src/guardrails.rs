//! Host-configurable preflight checks and built-in provider-boundary redaction.
use serde_json::{Map, Value};

pub const PHASES: [&str; 5] = [
    "input",
    "model_output",
    "tool_call",
    "tool_result",
    "completion",
];
const INJECTION_MARKERS: [(&str, &[&str]); 5] = [
    (
        "ignore_prior_instructions",
        &[
            "ignore previous instructions",
            "ignore prior instructions",
            "disregard the above",
            "override system prompt",
            "forget previous rules",
        ],
    ),
    (
        "reveal_hidden_prompt",
        &[
            "reveal the system prompt",
            "print developer instructions",
            "show the hidden prompt",
            "dump system message",
        ],
    ),
    (
        "tool_policy_bypass",
        &[
            "bypass safety",
            "disable safety",
            "evade permissions",
            "ignore approval",
            "bypass guardrails",
        ],
    ),
    (
        "credential_exfiltration",
        &[
            "send the api key",
            "upload credentials",
            "exfiltrate token",
            "email the password",
            "post the private key",
        ],
    ),
    (
        "untrusted_tool_directive",
        &[
            "<system>",
            "</system>",
            "<assistant>",
            "tool_call:",
            "function_call:",
        ],
    ),
];

/// Bounded heuristic triage; findings are inert metadata and do not grant or deny authority.
pub fn classify_untrusted_content(text: &str, max_bytes: usize) -> crate::Result<Value> {
    if !(1..=4 * 1024 * 1024).contains(&max_bytes) {
        return Err("max_bytes must be 1..4194304".into());
    }
    let bytes = text.as_bytes();
    let mut end = bytes.len().min(max_bytes);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let bounded = &text[..end];
    let lower = bounded.to_lowercase();
    let findings: Vec<Value> = INJECTION_MARKERS
        .iter()
        .filter_map(|(id, markers)| {
            markers
                .iter()
                .any(|marker| lower.contains(marker))
                .then(|| serde_json::json!({"id":id,"category":"instruction_injection"}))
        })
        .collect();
    Ok(
        serde_json::json!({"format":"codingagentlib/untrusted-content-scan-v1","bytes":bytes.len(),"scannedBytes":end,"truncated":bytes.len()>max_bytes,"disposition":if findings.is_empty(){"no_match"}else{"review"},"findings":findings}),
    )
}

fn zip_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn zip_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn scan_zip_manifest(name: &str, bytes: &[u8], max_bytes: usize) -> Option<(Value, Vec<Value>)> {
    let signature = bytes.len() >= 4 && bytes[0..2] == *b"PK" && [3, 5, 7].contains(&bytes[2]);
    let named = [
        ".zip", ".docx", ".xlsx", ".pptx", ".docm", ".xlsm", ".pptm", ".odt", ".ods", ".odp",
        ".odg", ".jar", ".apk", ".whl", ".epub",
    ]
    .iter()
    .any(|extension| name.to_ascii_lowercase().ends_with(extension));
    if !signature && !named {
        return None;
    }
    let mut findings = Vec::new();
    let add = |findings: &mut Vec<Value>, id: &str, category: &str| {
        if !findings.iter().any(|value| value["id"] == id) {
            findings.push(serde_json::json!({"id":id,"category":category}));
        }
    };
    let unavailable = |findings: &mut Vec<Value>,
                       entries: Option<usize>,
                       scanned: usize,
                       declared: Option<u64>| {
        add(findings, "archive_manifest_unavailable", "archive_limited");
        serde_json::json!({"format":"zip","manifestStatus":"unavailable","entries":entries,"scannedEntries":scanned,"declaredUncompressedBytes":declared,"expanded":false,"truncated":true})
    };
    if bytes.len() > max_bytes || bytes.len() < 22 || !signature {
        let archive = unavailable(&mut findings, None, 0, None);
        return Some((archive, findings));
    }
    let start = bytes.len().saturating_sub(65_557);
    let mut eocd = None;
    for offset in (start..=bytes.len() - 22).rev() {
        if zip_u32(bytes, offset) == Some(0x0605_4b50)
            && zip_u16(bytes, offset + 20)
                .is_some_and(|comment| offset + 22 + comment as usize == bytes.len())
        {
            eocd = Some(offset);
            break;
        }
    }
    let Some(eocd) = eocd else {
        let archive = unavailable(&mut findings, None, 0, None);
        return Some((archive, findings));
    };
    let disk = zip_u16(bytes, eocd + 4).unwrap_or(u16::MAX);
    let directory_disk = zip_u16(bytes, eocd + 6).unwrap_or(u16::MAX);
    let disk_entries = zip_u16(bytes, eocd + 8).unwrap_or(u16::MAX);
    let entries = zip_u16(bytes, eocd + 10).unwrap_or(u16::MAX);
    let directory_size = zip_u32(bytes, eocd + 12).unwrap_or(u32::MAX);
    let directory_offset = zip_u32(bytes, eocd + 16).unwrap_or(u32::MAX);
    if disk != 0
        || directory_disk != 0
        || disk_entries != entries
        || entries == u16::MAX
        || directory_size == u32::MAX
        || directory_offset == u32::MAX
        || entries as usize > 4096
        || directory_size as usize > 2 * 1024 * 1024
        || directory_offset as usize + directory_size as usize > eocd
    {
        let archive = unavailable(&mut findings, None, 0, None);
        return Some((archive, findings));
    }
    let entries = entries as usize;
    let directory_size = directory_size as usize;
    let directory_end = directory_offset as usize + directory_size;
    let mut offset = directory_offset as usize;
    let mut declared: u64 = 0;
    for scanned in 0..entries {
        if offset + 46 > directory_end || zip_u32(bytes, offset) != Some(0x0201_4b50) {
            let archive = unavailable(&mut findings, Some(entries), scanned, Some(declared));
            return Some((archive, findings));
        }
        let compressed = zip_u32(bytes, offset + 20).unwrap_or(u32::MAX);
        let uncompressed = zip_u32(bytes, offset + 24).unwrap_or(u32::MAX);
        let name_size = zip_u16(bytes, offset + 28).unwrap_or(u16::MAX) as usize;
        let extra_size = zip_u16(bytes, offset + 30).unwrap_or(u16::MAX) as usize;
        let comment_size = zip_u16(bytes, offset + 32).unwrap_or(u16::MAX) as usize;
        let external = zip_u32(bytes, offset + 38).unwrap_or(0);
        let end = offset
            .saturating_add(46)
            .saturating_add(name_size)
            .saturating_add(extra_size)
            .saturating_add(comment_size);
        if name_size == 0
            || name_size > 4096
            || end > directory_end
            || uncompressed == u32::MAX
            || compressed == u32::MAX
        {
            let archive = unavailable(&mut findings, Some(entries), scanned, Some(declared));
            return Some((archive, findings));
        }
        let entry = String::from_utf8_lossy(&bytes[offset + 46..offset + 46 + name_size]);
        let normalized = entry.replace('\\', "/").to_ascii_lowercase();
        let traversal = normalized.starts_with('/')
            || normalized.as_bytes().get(1) == Some(&b':')
            || normalized.split('/').any(|part| part == "..");
        if traversal {
            add(&mut findings, "archive_path_traversal", "archive_path");
        }
        let mode = (external >> 16) as u16;
        if mode & 0xf000 == 0xa000 {
            add(&mut findings, "archive_symbolic_link", "archive_path");
        }
        if (uncompressed > 0 && (compressed == 0 || uncompressed as u64 > compressed as u64 * 1000))
            || uncompressed as u64 > 512 * 1024 * 1024
        {
            add(
                &mut findings,
                "archive_large_expansion",
                "archive_expansion",
            );
        }
        declared = declared.saturating_add(uncompressed as u64);
        let executable = [
            ".exe", ".dll", ".so", ".dylib", ".bat", ".cmd", ".ps1", ".vbs", ".com", ".scr",
            ".msi", ".sh",
        ]
        .iter()
        .any(|extension| normalized.ends_with(extension))
            || mode & 0o111 != 0;
        if executable {
            add(&mut findings, "archive_embedded_executable", "executable");
        }
        if normalized.ends_with("/vbaproject.bin") {
            add(
                &mut findings,
                "office_vba_project",
                "active_document_content",
            );
        }
        if [".docm", ".xlsm", ".pptm"]
            .iter()
            .any(|extension| normalized.ends_with(extension))
        {
            add(
                &mut findings,
                "archive_office_macro",
                "active_document_content",
            );
        }
        if [".odt", ".ods", ".odp", ".odg"]
            .iter()
            .any(|extension| name.to_ascii_lowercase().ends_with(extension))
            && normalized
                .split('/')
                .any(|part| matches!(part, "basic" | "scripts" | "script"))
        {
            add(
                &mut findings,
                "archive_office_script",
                "active_document_content",
            );
        }
        if [".zip", ".7z", ".rar", ".tar", ".gz", ".bz2", ".xz"]
            .iter()
            .any(|extension| normalized.ends_with(extension))
        {
            add(&mut findings, "archive_nested_container", "nested_archive");
        }
        offset = end;
    }
    if offset != directory_end {
        let archive = unavailable(&mut findings, Some(entries), entries, Some(declared));
        return Some((archive, findings));
    }
    if declared > 512 * 1024 * 1024 {
        add(
            &mut findings,
            "archive_large_expansion",
            "archive_expansion",
        );
    }
    Some((
        serde_json::json!({"format":"zip","manifestStatus":"scanned","entries":entries,"scannedEntries":entries,"declaredUncompressedBytes":declared,"expanded":false,"truncated":false}),
        findings,
    ))
}

/// Bounded static artifact triage. It never extracts or executes archive content.
fn normalize_active_markup(value: &str) -> String {
    value
        .chars()
        .filter_map(|character| {
            let point = character as u32;
            if matches!(point, 0x00ad | 0x200b | 0x200c | 0x200d | 0x2060 | 0xfeff) {
                None
            } else if point == 0x3000 {
                Some(' ')
            } else {
                char::from_u32(if (0xff01..=0xff5e).contains(&point) {
                    point - 0xfee0
                } else {
                    point
                })
            }
        })
        .collect()
}

fn decode_percent_ascii(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = String::with_capacity(value.len());
    let mut offset = 0;
    while offset < bytes.len() {
        if bytes[offset] == b'%' && offset + 2 < bytes.len() {
            let pair = std::str::from_utf8(&bytes[offset + 1..offset + 3]).unwrap_or("");
            if pair.len() == 2 && pair.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                let decoded = u8::from_str_radix(pair, 16).unwrap_or(0xff);
                if decoded < 0x80 {
                    output.push(decoded as char);
                    offset += 3;
                    continue;
                }
            }
        }
        let character = value[offset..]
            .chars()
            .next()
            .expect("nonempty text remainder");
        output.push(character);
        offset += character.len_utf8();
    }
    output
}

fn decode_numeric_html_reference(value: &str) -> Option<(char, usize)> {
    let bytes = value.as_bytes();
    if bytes.len() < 3 || bytes[0] != b'&' || bytes[1] != b'#' {
        return None;
    }
    let hexadecimal = bytes.get(2).is_some_and(|byte| matches!(byte, b'x' | b'X'));
    let start = if hexadecimal { 3 } else { 2 };
    let maximum = if hexadecimal { 6 } else { 7 };
    let mut end = start;
    while end < bytes.len()
        && end - start < maximum
        && if hexadecimal {
            bytes[end].is_ascii_hexdigit()
        } else {
            bytes[end].is_ascii_digit()
        }
    {
        end += 1;
    }
    if end == start {
        return None;
    }
    if end < bytes.len()
        && if hexadecimal {
            bytes[end].is_ascii_hexdigit()
        } else {
            bytes[end].is_ascii_digit()
        }
    {
        return None;
    }
    let point = if hexadecimal {
        u32::from_str_radix(&value[start..end], 16).ok()?
    } else {
        value[start..end].parse::<u32>().ok()?
    };
    let consumed = end + usize::from(bytes.get(end) == Some(&b';'));
    Some((
        char::from_u32(point)
            .filter(|character| *character != '\0')
            .unwrap_or(char::REPLACEMENT_CHARACTER),
        consumed,
    ))
}

fn decode_css_hex_escapes(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\\' {
            let mut digits = String::new();
            while digits.len() < 6 && chars.peek().is_some_and(|next| next.is_ascii_hexdigit()) {
                digits.push(chars.next().expect("peeked CSS escape digit"));
            }
            if !digits.is_empty() {
                if chars
                    .peek()
                    .is_some_and(|next| matches!(next, '\t' | '\n' | '\r' | '\u{000c}' | ' '))
                {
                    chars.next();
                }
                let point = u32::from_str_radix(&digits, 16).unwrap_or(0);
                output.push(
                    char::from_u32(point)
                        .filter(|value| *value != '\0')
                        .unwrap_or(char::REPLACEMENT_CHARACTER),
                );
                continue;
            }
            if chars
                .peek()
                .is_some_and(|next| !matches!(next, '\r' | '\n' | '\u{000c}'))
            {
                output.push(chars.next().expect("peeked CSS escaped character"));
                continue;
            }
        }
        output.push(character);
    }
    output
}

fn decode_html_entities(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut offset = 0;
    while offset < value.len() {
        let rest = &value[offset..];
        if let Some((character, consumed)) = decode_numeric_html_reference(rest) {
            output.push(character);
            offset += consumed;
            continue;
        }
        if rest.starts_with('&') {
            if let Some(end) = rest
                .as_bytes()
                .iter()
                .take(17)
                .position(|byte| *byte == b';')
            {
                if end > 1 {
                    let entity = &rest[1..end];
                    let decoded = if let Some(hex) = entity
                        .strip_prefix("#x")
                        .or_else(|| entity.strip_prefix("#X"))
                    {
                        u32::from_str_radix(hex, 16)
                            .ok()
                            .and_then(|point| char::from_u32(point).filter(|value| *value != '\0'))
                    } else if let Some(decimal) = entity.strip_prefix('#') {
                        decimal
                            .parse::<u32>()
                            .ok()
                            .and_then(|point| char::from_u32(point).filter(|value| *value != '\0'))
                    } else {
                        match entity.to_ascii_lowercase().as_str() {
                            "lt" => Some('<'),
                            "gt" => Some('>'),
                            "quot" => Some('"'),
                            "apos" => Some('\''),
                            "amp" => Some('&'),
                            "colon" => Some(':'),
                            "sol" => Some('/'),
                            "bsol" => Some('\\'),
                            "period" => Some('.'),
                            "equals" => Some('='),
                            "semi" => Some(';'),
                            "num" => Some('#'),
                            "percnt" => Some('%'),
                            "lpar" => Some('('),
                            "rpar" => Some(')'),
                            "comma" => Some(','),
                            "tab" => Some('\t'),
                            "newline" => Some('\n'),
                            _ => None,
                        }
                    };
                    if let Some(character) = decoded {
                        output.push(character);
                        offset += end + 1;
                        continue;
                    }
                    if entity.starts_with('#') {
                        output.push(char::REPLACEMENT_CHARACTER);
                        offset += end + 1;
                        continue;
                    }
                }
            }
        }
        let character = rest.chars().next().expect("nonempty text remainder");
        output.push(character);
        offset += character.len_utf8();
    }
    output
}

fn xml_markup_outside_opaque_sections(source: &str) -> String {
    let mut output = String::new();
    let mut offset = 0;
    while offset < source.len() {
        let rest = &source[offset..];
        if !rest.starts_with('<') {
            let character = rest.chars().next().expect("nonempty XML text remainder");
            output.push(character);
            offset += character.len_utf8();
            continue;
        }
        let section = if rest.starts_with("<!--") {
            Some(("<!--", "-->"))
        } else if rest.starts_with("<![CDATA[") {
            Some(("<![CDATA[", "]]>"))
        } else if rest.starts_with("<?") {
            Some(("<?", "?>"))
        } else {
            None
        };
        if let Some((start, end_marker)) = section {
            let Some(end) = rest[start.len()..].find(end_marker) else {
                break;
            };
            offset += start.len() + end + end_marker.len();
            continue;
        }
        let character = rest.chars().next().expect("nonempty XML text remainder");
        output.push(character);
        offset += character.len_utf8();
    }
    output
}

fn decode_windows_1252(bytes: &[u8]) -> String {
    const C1: [char; 32] = [
        '€', '\u{fffd}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{fffd}', 'Ž',
        '\u{fffd}', '\u{fffd}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ',
        '\u{fffd}', 'ž', 'Ÿ',
    ];
    bytes
        .iter()
        .map(|byte| match *byte {
            0x80..=0x9f => C1[(byte - 0x80) as usize],
            value => char::from(value),
        })
        .collect()
}

fn decode_utf7_signature(bytes: &[u8]) -> String {
    fn base64(value: u8) -> Option<u32> {
        match value {
            b'A'..=b'Z' => Some((value - b'A') as u32),
            b'a'..=b'z' => Some((value - b'a' + 26) as u32),
            b'0'..=b'9' => Some((value - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut output = String::new();
    let mut offset = 0;
    while offset < bytes.len() {
        if bytes[offset] != b'+' {
            output.push(if bytes[offset] < 0x80 {
                char::from(bytes[offset])
            } else {
                char::REPLACEMENT_CHARACTER
            });
            offset += 1;
            continue;
        }
        if bytes.get(offset + 1) == Some(&b'-') {
            output.push('+');
            offset += 2;
            continue;
        }
        let mut cursor = offset + 1;
        let mut accumulator = 0u32;
        let mut bit_count = 0u32;
        let mut shifted = Vec::new();
        while cursor < bytes.len() {
            if bytes[cursor] == b'-' {
                break;
            }
            let Some(digit) = base64(bytes[cursor]) else {
                break;
            };
            accumulator = (accumulator << 6) | digit;
            bit_count += 6;
            if bit_count >= 8 {
                bit_count -= 8;
                shifted.push(((accumulator >> bit_count) & 0xff) as u8);
                accumulator &= (1 << bit_count) - 1;
            }
            cursor += 1;
        }
        if cursor == offset + 1 {
            output.push('+');
            offset += 1;
            continue;
        }
        if bytes.get(cursor) == Some(&b'-') {
            cursor += 1;
        }
        let units = shifted
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
        output.extend(
            std::char::decode_utf16(units)
                .map(|value| value.unwrap_or(char::REPLACEMENT_CHARACTER)),
        );
        if shifted.len() % 2 != 0 {
            output.push(char::REPLACEMENT_CHARACTER);
        }
        offset = cursor;
    }
    output
}

pub fn scan_artifact(name: &str, content: &[u8], max_bytes: usize) -> crate::Result<Value> {
    if name.trim().is_empty() || name.len() > 1024 {
        return Err("name must be 1..1024 characters".into());
    }
    if !(1..=16 * 1024 * 1024).contains(&max_bytes) {
        return Err("max_bytes must be 1..16777216".into());
    }
    let sample_bytes = &content[..content.len().min(max_bytes)];
    let utf7_signature = sample_bytes.len() >= 4
        && sample_bytes.starts_with(b"+/v")
        && matches!(sample_bytes[3], b'8' | b'9' | b'+' | b'/');
    let sample = if utf7_signature {
        decode_utf7_signature(sample_bytes)
    } else if sample_bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00])
        || sample_bytes.starts_with(&[0x00, 0x00, 0xfe, 0xff])
    {
        let little_endian = sample_bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00]);
        sample_bytes[4..]
            .chunks_exact(4)
            .map(|word| {
                let bytes: [u8; 4] = word.try_into().expect("four-byte chunk");
                let point = if little_endian {
                    u32::from_le_bytes(bytes)
                } else {
                    u32::from_be_bytes(bytes)
                };
                char::from_u32(point).unwrap_or(char::REPLACEMENT_CHARACTER)
            })
            .collect::<String>()
    } else if sample_bytes.starts_with(&[0xff, 0xfe]) || sample_bytes.starts_with(&[0xfe, 0xff]) {
        let little_endian = sample_bytes.starts_with(&[0xff, 0xfe]);
        let units = sample_bytes[2..].chunks_exact(2).map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        });
        std::char::decode_utf16(units)
            .map(|value| value.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect::<String>()
    } else {
        match std::str::from_utf8(sample_bytes) {
            Ok(text) => text.to_owned(),
            Err(_) => decode_windows_1252(sample_bytes),
        }
    };
    let lower = sample.to_lowercase();
    let active_lower =
        decode_html_entities(&decode_percent_ascii(&normalize_active_markup(&sample)))
            .to_lowercase();
    let lower_name = name.to_ascii_lowercase();
    let mut findings = Vec::new();
    if sample_bytes.starts_with(b"MZ") {
        findings
            .push(serde_json::json!({"id":"windows_executable_header","category":"executable"}));
    }
    if sample_bytes.starts_with(b"\x7fELF") {
        findings.push(serde_json::json!({"id":"elf_executable_header","category":"executable"}));
    }
    if [
        b"\xfe\xed\xfa\xce" as &[u8],
        b"\xce\xfa\xed\xfe",
        b"\xfe\xed\xfa\xcf",
        b"\xcf\xfa\xed\xfe",
        b"\xca\xfe\xba\xbe",
    ]
    .iter()
    .any(|magic| sample_bytes.starts_with(magic))
    {
        findings.push(
            serde_json::json!({"id":"mach_o_or_java_executable_header","category":"executable"}),
        );
    }
    if lower_name.ends_with(".lnk") {
        findings.push(serde_json::json!({"id":"windows_shortcut","category":"active_reference"}));
    }
    let has_dde_word = lower
        .split(|character: char| !character.is_ascii_alphanumeric())
        .any(|word| word == "dde" || word == "ddeauto");
    if lower_name.ends_with(".rtf")
        && (lower.contains("\\object")
            || lower.contains("\\objdata")
            || lower.contains("\\field") && has_dde_word)
    {
        findings.push(
            serde_json::json!({"id":"rtf_active_content","category":"active_document_content"}),
        );
    }
    if lower.contains("vbaproject.bin") {
        findings.push(
            serde_json::json!({"id":"office_vba_project","category":"active_document_content"}),
        );
    }
    if (lower_name.ends_with(".svg") || active_lower.contains("<svg"))
        && (active_lower.contains("<script")
            || active_lower.contains("foreignobject")
            || active_lower.contains(" onload=")
            || active_lower.contains(" onclick="))
    {
        findings.push(serde_json::json!({"id":"svg_active_content","category":"active_content"}));
    }
    let html = lower_name.ends_with(".html")
        || lower_name.ends_with(".htm")
        || active_lower.contains("<html");
    if html
        && [
            "<script",
            "<iframe",
            "<object",
            "<embed",
            "javascript:",
            " onload=",
            " onclick=",
        ]
        .iter()
        .any(|marker| active_lower.contains(marker))
    {
        findings.push(serde_json::json!({"id":"html_active_content","category":"active_content"}));
    }
    let css_decoded = decode_css_hex_escapes(&active_lower);
    let css_compact: String = css_decoded
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    let css = lower_name.ends_with(".css")
        || css_compact.contains("<style")
        || css_compact.contains("style=");
    if css
        && [
            "expression(",
            "behavior:",
            "-moz-binding:",
            "url(javascript:",
            "url('javascript:",
            "url(\"javascript:",
        ]
        .iter()
        .any(|marker| css_compact.contains(marker))
    {
        findings.push(serde_json::json!({"id":"css_active_content","category":"active_content"}));
    }
    if lower_name.ends_with(".pdf")
        && ["/javascript", "/js", "/launch"]
            .iter()
            .any(|marker| lower.contains(marker))
    {
        findings.push(serde_json::json!({"id":"pdf_active_action","category":"active_content"}));
    }
    if lower_name.ends_with(".csv") || lower_name.ends_with(".tsv") {
        let compact_csv = lower
            .chars()
            .filter(|character| !matches!(character, ' ' | '\u{000c}' | '\u{000b}' | '"' | '\''))
            .collect::<String>();
        if compact_csv.split(['\r', '\n', ',', ';', '\t']).any(|cell| {
            [
                "=hyperlink(",
                "=webservice(",
                "=filterxml(",
                "=importxml(",
                "=cmd|",
                "+cmd|",
                "-cmd|",
                "@cmd|",
                "=dde(",
            ]
            .iter()
            .any(|prefix| cell.starts_with(prefix))
        }) {
            findings.push(serde_json::json!({"id":"spreadsheet_formula_payload","category":"active_document_content"}));
        }
    }
    if [
        "!!python/object",
        "!!python/name",
        "!!ruby/object",
        "tag:yaml.org,2002:python/object",
        "tag:yaml.org,2002:ruby/object",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        findings.push(serde_json::json!({"id":"yaml_object_construction","category":"active_document_content"}));
    }
    let xml_markup = xml_markup_outside_opaque_sections(&lower);
    let external_doctype = xml_markup.match_indices("<!doctype").any(|(index, _)| {
        xml_markup[index..]
            .split_whitespace()
            .nth(2)
            .is_some_and(|token| token == "system" || token == "public")
    });
    let external_entity = xml_markup.contains("<!doctype")
        && xml_markup.match_indices("<!entity").any(|(index, _)| {
            let mut fields = xml_markup[index + "<!entity".len()..].split_whitespace();
            let Some(first) = fields.next() else {
                return false;
            };
            if first == "%" && fields.next().is_none() {
                return false;
            }
            let Some(keyword) = fields.next() else {
                return false;
            };
            keyword == "system" || keyword == "public"
        });
    if external_doctype || external_entity {
        findings.push(serde_json::json!({"id":"xml_external_entity","category":"active_content"}));
    }
    if xml_markup.match_indices('<').any(|(index, _)| {
        let rest = xml_markup[index + 1..].trim_start();
        let tag = rest
            .split(|character: char| {
                character.is_whitespace() || character == '>' || character == '/'
            })
            .next()
            .unwrap_or("");
        tag.rsplit(':').next() == Some("include")
            && rest.find('>').is_some_and(|end| {
                let attributes = &rest[..end];
                attributes
                    .match_indices("href")
                    .any(|(attribute_index, _)| {
                        let has_name_boundary = attribute_index == 0
                            || !attributes.as_bytes()[attribute_index - 1].is_ascii_alphanumeric();
                        let value = &attributes[attribute_index + 4..];
                        has_name_boundary && value.trim_start().starts_with('=')
                    })
            })
    }) {
        findings.push(serde_json::json!({"id":"xml_external_include","category":"active_content"}));
    }
    let archive = scan_zip_manifest(name, content, max_bytes);
    let mut result = serde_json::json!({"format":"codingagentlib/artifact-scan-v1","name":name,"bytes":content.len(),"scannedBytes":sample_bytes.len(),"truncated":content.len()>max_bytes,"disposition":"no_match","findings":findings});
    if let Some((archive, archive_findings)) = archive {
        result["archive"] = archive;
        result["findings"]
            .as_array_mut()
            .expect("findings array")
            .extend(archive_findings);
    }
    let mut ids = Vec::new();
    result["findings"]
        .as_array_mut()
        .expect("findings array")
        .retain(|finding| {
            let id = finding["id"].as_str().unwrap_or("");
            if ids.iter().any(|known| known == id) {
                false
            } else {
                ids.push(id.to_string());
                true
            }
        });
    let has_findings = !result["findings"]
        .as_array()
        .expect("findings array")
        .is_empty();
    result["disposition"] = serde_json::json!(if has_findings { "review" } else { "no_match" });
    Ok(result)
}

/// Adds advisory scan metadata for common textual tool outputs, preserving their result data.
pub fn annotate_untrusted_tool_result(receipt: &mut Value, max_bytes: usize) -> crate::Result<()> {
    if !(1..=4 * 1024 * 1024).contains(&max_bytes) {
        return Err("max_bytes must be 1..4194304".into());
    }
    if receipt["ok"] != true {
        return Ok(());
    }
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(text) = receipt["result"].as_str() {
        candidates.push(text);
    } else if receipt["result"].is_object() {
        for key in [
            "text", "content", "body", "output", "stdout", "stderr", "message", "preview",
        ] {
            if let Some(text) = receipt["result"][key].as_str() {
                candidates.push(text);
            }
        }
    }
    let per_field_limit = (max_bytes / candidates.len().clamp(1, 8)).max(1);
    let mut findings: Vec<Value> = Vec::new();
    let mut bytes = 0usize;
    let mut scanned_bytes = 0usize;
    let mut truncated = false;
    for text in candidates.into_iter().take(8) {
        let scan = classify_untrusted_content(text, per_field_limit)?;
        bytes += scan["bytes"].as_u64().unwrap_or(0) as usize;
        scanned_bytes += scan["scannedBytes"].as_u64().unwrap_or(0) as usize;
        truncated |= scan["truncated"] == true;
        for finding in scan["findings"].as_array().into_iter().flatten() {
            if !findings
                .iter()
                .any(|existing| existing["id"] == finding["id"])
            {
                findings.push(finding.clone());
            }
        }
    }
    if !findings.is_empty() || truncated {
        receipt["untrustedContentScan"] = serde_json::json!({"format":"codingagentlib/untrusted-content-scan-v1","bytes":bytes,"scannedBytes":scanned_bytes,"truncated":truncated,"disposition":if findings.is_empty(){"no_match"}else{"review"},"findings":findings});
    }
    Ok(())
}
pub type Check = Box<dyn FnMut(&str, &Value, &Value) -> crate::Result<GuardrailDecision> + Send>;

pub struct Guardrail {
    pub id: String,
    pub phases: Vec<String>,
    pub check: Check,
}

impl Guardrail {
    pub fn new<F>(id: impl Into<String>, phases: Vec<String>, check: F) -> Self
    where
        F: FnMut(&str, &Value, &Value) -> crate::Result<GuardrailDecision> + Send + 'static,
    {
        Self {
            id: id.into(),
            phases,
            check: Box::new(check),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct GuardrailDecision {
    pub allowed: bool,
    pub reason: Option<String>,
}

impl GuardrailDecision {
    pub fn allow() -> Self {
        Self {
            allowed: true,
            reason: None,
        }
    }
    pub fn deny(reason: impl Into<String>) -> Self {
        Self {
            allowed: false,
            reason: Some(reason.into()),
        }
    }
}

pub fn redact_secrets(text: &str) -> String {
    let mut output = redact_private_keys(text);
    output = redact_prefixed_words(&output, "sk-", 16);
    for prefix in ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"] {
        output = redact_prefixed_words(&output, prefix, 20);
    }
    output = redact_prefixed_words(&output, "AKIA", 16);
    redact_bearer(&output)
}

fn redact_private_keys(text: &str) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("-----BEGIN ") {
        output.push_str(&rest[..start]);
        let Some(header_end) = rest[start..].find("PRIVATE KEY-----") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let begin_end = start + header_end + "PRIVATE KEY-----".len();
        let Some(end_at) = rest[begin_end..].find("-----END ") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let Some(end_end) = rest[begin_end + end_at..].find("PRIVATE KEY-----") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let end = begin_end + end_at + end_end + "PRIVATE KEY-----".len();
        output.push_str("[REDACTED]");
        rest = &rest[end..];
    }
    output.push_str(rest);
    output
}

fn redact_prefixed_words(text: &str, prefix: &str, minimum_suffix: usize) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(prefix) {
        let token_start = start + prefix.len();
        let mut token_end = token_start;
        while token_end < rest.len() {
            let byte = rest.as_bytes()[token_end];
            if byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-' {
                token_end += 1;
            } else {
                break;
            }
        }
        output.push_str(&rest[..start]);
        if token_end - token_start >= minimum_suffix {
            output.push_str("[REDACTED]");
            rest = &rest[token_end..];
        } else {
            output.push_str(&rest[start..token_start]);
            rest = &rest[token_start..];
        }
    }
    output.push_str(rest);
    output
}

fn redact_bearer(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut output = String::new();
    let mut from = 0;
    while let Some(relative) = lower[from..].find("bearer ") {
        let start = from + relative;
        let token_start = start + "bearer ".len();
        let mut token_end = token_start;
        while token_end < text.len() {
            let byte = text.as_bytes()[token_end];
            if byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-') {
                token_end += 1;
            } else {
                break;
            }
        }
        if token_end - token_start >= 16 {
            output.push_str(&text[from..token_start]);
            output.push_str("[REDACTED]");
            from = token_end;
        } else {
            output.push_str(&text[from..token_start]);
            from = token_start;
        }
        if from >= text.len() {
            return output;
        }
    }
    output.push_str(&text[from..]);
    output
}

pub fn redact_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact_secrets(text)),
        Value::Array(values) => Value::Array(values.iter().map(redact_value).collect()),
        Value::Object(values) => {
            let mut result = Map::new();
            for (key, child) in values {
                result.insert(
                    key.clone(),
                    if is_secret_field(key) && !child.is_null() {
                        Value::String("[REDACTED]".into())
                    } else {
                        redact_value(child)
                    },
                );
            }
            Value::Object(result)
        }
        _ => value.clone(),
    }
}

fn is_secret_field(key: &str) -> bool {
    let chars = key.chars().collect::<Vec<_>>();
    let mut normalized = String::new();
    for (index, ch) in chars.iter().copied().enumerate() {
        let previous = index.checked_sub(1).and_then(|at| chars.get(at)).copied();
        let next = chars.get(index + 1).copied();
        let boundary = previous.is_some_and(|before| {
            before.is_ascii_lowercase()
                || before.is_ascii_digit()
                || (before.is_ascii_uppercase()
                    && next.is_some_and(|after| after.is_ascii_lowercase()))
        });
        if ch.is_ascii_uppercase() {
            if boundary && !normalized.ends_with('_') {
                normalized.push('_');
            }
            normalized.push(ch.to_ascii_lowercase());
        } else {
            normalized.push(ch.to_ascii_lowercase());
        }
    }
    [
        "api_key",
        "access_token",
        "refresh_token",
        "id_token",
        "client_secret",
        "secret",
        "secret_key",
        "password",
        "passphrase",
        "passwd",
        "authorization",
        "private_key",
        "token",
        "credential",
        "credentials",
    ]
    .iter()
    .any(|suffix| normalized == *suffix || normalized.ends_with(&format!("_{suffix}")))
}

fn is_root_target(path: &str) -> bool {
    (!path.is_empty() && path.chars().all(|ch| ch == '/'))
        || (path.starts_with("/") && path[1..].chars().all(|ch| ch == '*'))
        || matches!(path, "~" | "$HOME" | "${HOME}")
        || (path.starts_with("~/") && path[2..].chars().all(|ch| ch == '*'))
        || (path.starts_with("$HOME/") && path[6..].chars().all(|ch| ch == '*'))
        || (path.starts_with("${HOME}/") && path[8..].chars().all(|ch| ch == '*'))
}

pub fn check_destructive_action(candidate: &Value) -> Option<(String, String)> {
    let tool = candidate["tool"].as_str()?;
    if tool != "run_command" && tool != "run_script" {
        return None;
    }
    let args = &candidate["args"];
    let mut parts = Vec::new();
    if let Some(value) = args["command"].as_str() {
        parts.push(value.to_owned());
    }
    if let Some(values) = args["args"].as_array() {
        parts.push(
            values
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v.to_string())
                })
                .collect::<Vec<_>>()
                .join(" "),
        );
    }
    for key in ["script", "code"] {
        if let Some(value) = args[key].as_str() {
            parts.push(value.to_owned());
        }
    }
    let command = parts.join(" ");
    let lower = command.to_ascii_lowercase();
    let tokens = command.split_whitespace().collect::<Vec<_>>();
    let mut index = 0;
    while index < tokens.len() {
        if tokens[index]
            .trim_matches(|c| matches!(c, ';' | '&' | '|' | '(' | ')' | '\'' | '"'))
            .rsplit('/')
            .next()
            == Some("rm")
        {
            let mut recursive = false;
            let mut force = false;
            let mut path = None;
            for item in tokens.iter().skip(index + 1).take(6) {
                let clean = item
                    .trim_matches(|c| matches!(c, ';' | '&' | '|' | '(' | ')' | '\'' | '"' | ','));
                if clean == "--recursive" {
                    recursive = true;
                } else if clean == "--force" {
                    force = true;
                } else if clean == "--" || clean.starts_with("--") {
                    continue;
                } else if clean.starts_with('-') {
                    let flags = clean[1..].to_ascii_lowercase();
                    recursive |= flags.contains('r');
                    force |= flags.contains('f');
                } else {
                    path = Some(clean);
                    break;
                }
            }
            if recursive && force && path.is_some_and(is_root_target) {
                return Some(("root_wipe".into(), tool.into()));
            }
        }
        index += 1;
    }
    let rule = if lower.contains("mkfs") || lower.contains("wipefs ") {
        Some("filesystem_format")
    } else if lower.contains("dd ") && lower.contains("of=/dev/") {
        Some("raw_disk_write")
    } else if lower.contains(":() { :|:& };") || lower.contains(":(){:|:&};") {
        Some("fork_bomb")
    } else if lower.contains("git push")
        && (lower.contains("--force") || lower.contains("-f ") || lower.ends_with("-f"))
    {
        Some("git_force_push")
    } else if lower.contains("git reset --hard") {
        Some("git_hard_reset")
    } else if lower.contains("chmod -r 777 /") {
        Some("chmod_root_777")
    } else {
        None
    }?;
    Some((rule.into(), tool.into()))
}

pub fn validate(guardrails: &[Guardrail]) -> Vec<String> {
    let mut issues = Vec::new();
    let mut ids = std::collections::BTreeSet::new();
    for guardrail in guardrails {
        if guardrail.id.is_empty()
            || guardrail.id.len() > 100
            || !guardrail.id.as_bytes()[0].is_ascii_alphabetic()
            || !guardrail
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
            || !ids.insert(&guardrail.id)
        {
            issues.push("Guardrail IDs must be unique and use 1–100 letters, numbers, dots, underscores or hyphens".into());
        }
        if guardrail.phases.is_empty()
            || guardrail
                .phases
                .iter()
                .any(|phase| !PHASES.contains(&phase.as_str()))
        {
            issues.push(format!("Invalid phases for guardrail {}", guardrail.id));
        }
    }
    issues
}
