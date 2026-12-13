/* Portable typed edit sets and spreadsheet parsing; no document execution. */
(function (root) {
  'use strict';

  function parse(text, separator = ',') {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    let closed = false;
    text = text.replace(/^\uFEFF/, '');

    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (quoted) {
        if (character === '"') {
          if (text[index + 1] === '"') {
            cell += '"';
            index++;
          } else {
            quoted = false;
            closed = true;
          }
        } else {
          cell += character;
        }
        continue;
      }

      if (character === '"') {
        if (cell || closed) throw Error('Unexpected quote in spreadsheet data.');
        quoted = true;
      } else if (character === separator) {
        row.push(cell);
        cell = '';
        closed = false;
      } else if (character === '\n' || character === '\r') {
        if (character === '\r' && text[index + 1] === '\n') index++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
        closed = false;
      } else {
        if (closed) throw Error('Unexpected text after a quoted cell.');
        cell += character;
      }
    }

    if (quoted) throw Error('Unclosed quoted spreadsheet cell.');
    if (cell || row.length || closed) {
      row.push(cell);
      rows.push(row);
    }
    return rows;
  }

  function encode(rows) {
    return rows
      .map((row) => row.map((value) => '"' + String(value).replace(/"/g, '""') + '"').join(','))
      .join('\r\n');
  }

  async function digest(doc) {
    if (!root.crypto?.subtle) {
      throw Error('Edit-set transfer needs HTTPS or localhost for revision verification.');
    }
    const bytes = new TextEncoder().encode(JSON.stringify(doc));
    const hash = new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
    return [...hash].map((value) => value.toString(16).padStart(2, '0')).join('');
  }

  async function pack(tool, doc, edits) {
    return {
      format: 'suite-field-edits-v2',
      tool,
      baseline: await digest(doc),
      edits,
    };
  }

  async function check(data, tool, doc) {
    if (!data || typeof data !== 'object' || data.format !== 'suite-field-edits-v2' || data.tool !== tool) {
      throw Error('Use a version 2 edit set exported by this tool. Re-export older edit sets.');
    }
    if (data.baseline !== await digest(doc)) {
      throw Error('This edit set belongs to a different document revision. Refresh and export a new edit set.');
    }
    if (!Array.isArray(data.edits)) throw Error('Missing edits array.');
    return data.edits;
  }

  function csv(data) {
    const header = ['format', 'tool', 'baseline', 'path', 'type', 'valueJSON'];
    const edits = data.edits.map((edit) => [
      data.format,
      data.tool,
      data.baseline,
      JSON.stringify(edit.path),
      typeof edit.value,
      JSON.stringify(edit.value),
    ]);
    return encode([header, ...edits]);
  }

  function fromCSV(text) {
    const rows = parse(text);
    const header = rows.shift();
    const expectedHeader = ['format', 'tool', 'baseline', 'path', 'type', 'valueJSON'];
    if (JSON.stringify(header) !== JSON.stringify(expectedHeader)) {
      throw Error('Use an exported edit-set CSV with its header unchanged.');
    }
    if (!rows.length) throw Error('No edit rows.');

    const [format, tool, baseline] = rows[0];
    const edits = rows.map((row, index) => {
      const record = index + 2;
      if (row.length !== 6) throw Error('CSV record ' + record + ' must contain six columns.');
      if (row[0] !== format || row[1] !== tool || row[2] !== baseline) {
        throw Error('CSV record ' + record + ' has inconsistent edit-set metadata.');
      }
      let path;
      try {
        path = JSON.parse(row[3]);
      } catch {
        throw Error('CSV record ' + record + ' has an invalid JSON field path.');
      }
      let value;
      try {
        value = JSON.parse(row[5]);
      } catch {
        throw Error('CSV record ' + record + ' has an invalid JSON value.');
      }
      if (!Array.isArray(path) || typeof value !== row[4]) {
        throw Error('CSV record ' + record + ' has an invalid field path or value type.');
      }
      return { path, value };
    });
    return { format, tool, baseline, edits };
  }

  function convert(row, text) {
    if (row.type === 'string') return text;
    if (!text.trim() || !Number.isFinite(Number(text))) {
      throw Error('Enter a finite number for ' + row.path.join('.'));
    }
    return Number(text);
  }

  function batch(rows, operation, value, find = '') {
    return rows.map((row) => {
      let result;
      if (operation === 'set') {
        result = convert(row, value);
      } else if (operation === 'scale') {
        if (row.type !== 'number') throw Error('Scale requires numeric fields only.');
        result = row.value * Number(value);
        if (!value.trim() || !Number.isFinite(Number(value)) || !Number.isFinite(result)) {
          throw Error('Enter a finite multiplier.');
        }
      } else {
        if (row.type !== 'string') throw Error('Text operations require text fields only.');
        if (operation === 'prefix') result = value + row.value;
        else if (operation === 'suffix') result = row.value + value;
        else if (operation === 'replace') {
          if (!find) throw Error('Enter text to find.');
          result = row.value.split(find).join(value);
        } else {
          throw Error('Unknown batch operation.');
        }
      }
      return { path: row.path, value: result };
    });
  }

  function schema(data) {
    const editSchemas = data.edits.map((edit) => ({
      type: 'object',
      additionalProperties: false,
      required: ['path', 'value'],
      properties: {
        path: { const: edit.path },
        value: { type: typeof edit.value },
      },
    }));
    return {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: data.tool + ' revision-specific bulk edits',
      description:
        'Preserve format, tool, baseline and paths. Edit values only. Import rejects stale revisions, duplicate paths and protected fields; native review validates domain constraints.',
      type: 'object',
      additionalProperties: false,
      required: ['format', 'tool', 'baseline', 'edits'],
      properties: {
        format: { const: data.format },
        tool: { const: data.tool },
        baseline: { const: data.baseline },
        edits: {
          type: 'array',
          items: editSchemas.length ? { oneOf: editSchemas } : false,
        },
      },
    };
  }

  const api = { parse, encode, digest, pack, check, csv, fromCSV, convert, batch, schema };
  root.SuiteBulkTransfer = api;
  if (typeof module === 'object') module.exports = api;
})(globalThis);
