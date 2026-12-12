/* Read-only parser for Sphinx-Needs RST source. Never executes directives. */
(function (root) {
  "use strict";
  const indent = (line) => (line.match(/^ */) || [""])[0].length;

  function parseFile(file) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string")
      throw Error("Provide an RST file path and text content.");
    const lines = file.content.replace(/\r\n/g, "\n").split("\n");
    const records = [];
    const includes = [];
    let skipUntil = -1;

    for (let i = 0; i < lines.length; i++) {
      if (i < skipUntil) continue;
      if (lines[i].trim().endsWith("::") && !/^\s*\.\./.test(lines[i])) {
        let next = i + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next < lines.length && indent(lines[next]) > indent(lines[i])) {
          let end = next + 1;
          while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > indent(lines[i]))) end++;
          skipUntil = end;
        }
        continue;
      }
      const directive = lines[i].match(/^( *)\.\. ([\w-]+)::\s*(.*)$/);
      if (!directive) continue;
      const depth = directive[1].length;
      const type = directive[2];
      let end = i + 1;
      while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > depth)) end++;
      if (["include", "literalinclude"].includes(type)) includes.push(directive[3].trim());
      if (["code-block", "code", "sourcecode", "parsed-literal", "literalinclude", "raw"].includes(type)) {
        skipUntil = end;
        continue;
      }
      const options = {};
      let body = i + 1;
      let optionStarted = false;
      while (body < end) {
        const line = lines[body];
        if (!line.trim()) {
          if (optionStarted) { body++; break; }
          body++;
          continue;
        }
        const option = line.match(/^\s+:([\w-]+):\s*(.*)$/);
        if (!option) break;
        optionStarted = true;
        options[option[1]] = option[2];
        body++;
        while (body < end && lines[body].trim() && indent(lines[body]) > indent(line) && !/^\s+:[\w-]+:/.test(lines[body]))
          options[option[1]] += " " + lines[body++].trim();
      }
      if (!options.id) {
        if (["req", "spec", "impl", "test", "need"].includes(type))
          throw Error(file.path + ":" + (i + 1) + ": needs require an explicit :id: for cross-file references");
        continue;
      }
      records.push({ needId: options.id, title: directive[3] || options.id, type, options, path: file.path, start: i, directive: i, end, body, depth, content: "" });
    }

    for (const record of records) {
      record.parent = records.filter((candidate) => candidate.directive < record.directive && candidate.end > record.directive && candidate.depth < record.depth).sort((a, b) => b.depth - a.depth)[0]?.needId || null;
      const nested = records.filter((candidate) => candidate.directive > record.directive && candidate.end <= record.end);
      const content = [];
      for (let i = record.body; i < record.end; i++) {
        if (nested.some((candidate) => i >= candidate.start && i < candidate.end)) continue;
        content.push(lines[i].slice(Math.min(lines[i].length, record.depth + 3)));
      }
      record.content = content.join("\n").trimEnd();
    }
    return { file, lines, records, includes };
  }

  const api = { parseFile };
  root.SphinxRST = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
