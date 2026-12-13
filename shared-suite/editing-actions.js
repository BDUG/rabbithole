/* Additional native document operations. Never executes document code. */
(function (root) {
  'use strict';

  const op = (id, title, description, transform, input) => ({
    id,
    title,
    description,
    transform,
    input,
  });
  const field = (label, value, type = 'text') => ({ label, value, type });

  function number(value, min, max) {
    const parsed = Number(value);
    if (
      !String(value).trim() ||
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max
    ) {
      throw Error('Enter a number between ' + min + ' and ' + max + '.');
    }
    return parsed;
  }
  function layoutWorkflow(document) {
    const byId = new Map(document.nodes.map(node => [node.id, node]));
    const degree = new Map(document.nodes.map(node => [node.id, 0]));
    const levels = new Map(document.nodes.map(node => [node.id, 0]));
    const outgoing = new Map(document.nodes.map(node => [node.id, []]));

    for (const edge of document.edges) {
      if (!byId.has(edge.source) || !byId.has(edge.target)) {
        throw Error('Fix dangling workflow connections first.');
      }
      outgoing.get(edge.source).push(edge.target);
      degree.set(edge.target, degree.get(edge.target) + 1);
    }

    const queue = document.nodes
      .filter(node => degree.get(node.id) === 0)
      .map(node => node.id);
    let visited = 0;

    for (let index = 0; index < queue.length; index++) {
      const source = queue[index];
      visited++;
      for (const target of outgoing.get(source)) {
        levels.set(
          target,
          Math.max(levels.get(target), levels.get(source) + 1),
        );
        degree.set(target, degree.get(target) - 1);
        if (degree.get(target) === 0) queue.push(target);
      }
    }

    if (visited !== document.nodes.length) {
      throw Error(
        'Workflow contains a cycle; automatic layout requires an acyclic graph.',
      );
    }

    const rowsByLevel = new Map();
    for (const node of document.nodes) {
      const level = levels.get(node.id);
      const row = rowsByLevel.get(level) || 0;
      node.x = 80 + level * 320;
      node.y = 80 + row * 180;
      rowsByLevel.set(level, row + 1);
    }
    return document;
  }
  function extras(tool) {
    const available = [];

    if (tool === 'codeiX') {
      available.push(op(
        'dependency-labels',
        'Describe unlabeled dependencies',
        'Fill empty dependency labels with the existing source and target component names. Ports and dependency direction remain unchanged.',
        document => {
          const names = new Map(
            document.metamodel.components.map(component => [
              component.id,
              component.name,
            ]),
          );
          document.metamodel.dependencies.forEach(edge => {
            if (!edge.label?.trim()) {
              edge.label =
                (names.get(edge.source) || edge.source) +
                ' → ' +
                (names.get(edge.target) || edge.target);
            }
          });
          return document;
        },
      ));
    }

    if (tool === 'graphiX') {
      available.push(op(
        'responsive-svg',
        'Make SVG responsive',
        'Preserve the viewBox, or derive it from numeric pixel dimensions. Use a fluid width while keeping the original aspect ratio.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.svg,
            'image/svg+xml',
          );
          const svg = parsed.documentElement;
          if (parsed.querySelector('parsererror')) throw Error('Invalid SVG.');

          if (!svg.hasAttribute('viewBox')) {
            const dimension = attribute => {
              const value = svg.getAttribute(attribute) || '';
              if (
                !/^\s*\d+(?:\.\d+)?(?:px)?\s*$/.test(value) ||
                parseFloat(value) <= 0
              ) {
                throw Error('Set a viewBox or positive pixel dimensions first.');
              }
              return parseFloat(value);
            };
            svg.setAttribute(
              'viewBox',
              '0 0 ' + dimension('width') + ' ' + dimension('height'),
            );
          }

          svg.setAttribute('width', '100%');
          svg.removeAttribute('height');
          svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
          document.svg = new XMLSerializer().serializeToString(svg);
          return document;
        },
      ));
    }

    if (tool === 'textiX') {
      available.push(op(
        'heading-outline',
        'Repair skipped heading levels',
        'Reduce downward heading jumps to one level, starting at H1. Text, attributes and inline formatting remain intact.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.html,
            'text/html',
          );
          let previous = 0;
          for (const heading of parsed.querySelectorAll(
            'h1,h2,h3,h4,h5,h6',
          )) {
            const level = Math.min(Number(heading.tagName[1]), previous + 1);
            previous = level;
            if (heading.tagName.toLowerCase() !== 'h' + level) {
              const replacement = parsed.createElement('h' + level);
              for (const attribute of heading.attributes) {
                replacement.setAttribute(attribute.name, attribute.value);
              }
              replacement.append(...heading.childNodes);
              heading.replaceWith(replacement);
            }
          }
          document.html = parsed.body.innerHTML;
          return document;
        },
      ));
    }

    if (tool === 'sheetiX') {
      available.push(op(
        'numeric-format',
        'Format numeric literals',
        'Apply integer or decimal formats only to plain numeric literals. Skip formulas, leading-zero identifiers and cells with an explicit format.',
        document => {
          for (const sheet of document.sheets) {
            for (const cell of Object.values(sheet.cells)) {
              if (
                !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell.value) ||
                (cell.style?.numberFormat &&
                  cell.style.numberFormat !== 'general') ||
                !Number.isFinite(Number(cell.value))
              ) {
                continue;
              }
              cell.style = {
                ...cell.style,
                numberFormat: cell.value.includes('.') ? 'decimal' : 'integer',
              };
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'editorconfig',
        'Add portable editor settings',
        'Add .editorconfig with UTF-8, LF and two-space indentation. Refuse to replace existing project settings.',
        document => {
          if (document.files.some(file => file.path === '.editorconfig')) {
            throw Error(
              '.editorconfig already exists; edit it in the source editor.',
            );
          }
          document.files.push({
            path: '.editorconfig',
            content:
              'root = true\n\n[*]\ncharset = utf-8\nend_of_line = lf\nindent_style = space\nindent_size = 2\ninsert_final_newline = true\n\n[*.md]\ntrim_trailing_whitespace = false\n',
          });
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'control-labels',
        'Label unnamed form controls',
        'Fill only empty input, textarea, checkbox and select labels from their binding or component ID. State, events and existing labels remain intact.',
        document => {
          if (!document.designer) {
            throw Error('Create a no-code project first.');
          }
          for (const node of document.designer.nodes) {
            if (
              ['input', 'textarea', 'checkbox', 'select'].includes(node.type) &&
              !node.text.trim()
            ) {
              node.text = (node.bind || node.id)
                .replace(/[-_]+/g, ' ')
                .replace(/([a-z])([A-Z])/g, '$1 $2');
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'automatextiX') {
      available.push(op(
        'dependency-layout',
        'Arrange workflow by dependencies',
        'Place acyclic workflow steps in left-to-right dependency columns. Cyclic workflows are rejected without changing their layout. No steps are executed.',
        layoutWorkflow,
      ));
    }

    if (tool === 'reportiX') {
      available.push(op(
        'cited-sources',
        'Select sources cited by the report',
        'Select collected sources referenced through sourceIds in the existing report. Preserve all evidence and report content; fail if there are no matching citations.',
        document => {
          const ids = new Set();
          function walk(value) {
            if (!value || typeof value !== 'object') return;
            for (const [key, child] of Object.entries(value)) {
              if (key === 'sourceIds' && Array.isArray(child)) {
                child.forEach(id => ids.add(id));
              } else if (child && typeof child === 'object') {
                walk(child);
              }
            }
          }
          walk(document.report);
          const selected = document.library
            .filter(source => ids.has(source.id))
            .map(source => source.id);
          if (!selected.length) {
            throw Error(
              'The report has no citations matching collected sources.',
            );
          }
          document.selectedIds = selected;
          return document;
        },
      ));
    }

    if (tool === 'presentiX') {
      available.push(op(
        'text-scale',
        'Scale presentation typography',
        'Multiply every text object’s font size, preserving object geometry, notes and non-text objects. Values outside 8–180 pixels are rejected.',
        (document, value) => {
          const scale = number(value, 0.5, 2);
          for (const slide of document.slides) {
            for (const element of slide.elements) {
              if (element.type !== 'text') continue;
              const size = Math.round(element.fontSize * scale);
              if (size < 8 || size > 180) {
                throw Error(
                  'Resulting text sizes must stay within 8–180 pixels.',
                );
              }
              element.fontSize = size;
            }
          }
          return document;
        },
        field('Font scale', '1.1', 'number'),
      ));
    }

    if (tool === 'sketchiX') {
      available.push(op(
        'snap-grid',
        'Snap nodes to a grid',
        'Round node positions to the selected grid spacing. Reset attached routes for recalculation; preserve node sizes and free-floating edges.',
        (document, value) => {
          const grid = number(value, 1, 100);
          for (const node of document.nodes) {
            node.x = Math.round(node.x / grid) * grid;
            node.y = Math.round(node.y / grid) * grid;
          }
          for (const edge of document.edges) {
            if (edge.source && edge.target) edge.points = [];
          }
          return document;
        },
        field('Grid pixels', '20', 'number'),
      ));
    }

    if (tool.startsWith('sketchiX ')) {
      available.push(op(
        'artwork-opacity',
        'Set artwork opacity',
        'Apply the selected opacity to every artwork element without changing stroke, fill or geometry.',
        (document, value) => {
          const opacity = number(value, 0, 1);
          document.elements.forEach(element => {
            element.opacity = opacity;
          });
          return document;
        },
        field('Opacity', '1', 'number'),
      ));
    }

    if (tool === 'mindiX') {
      available.push(op(
        'sort-branches',
        'Sort sibling topics alphabetically',
        'Sort the document order of siblings by topic text. Preserve parent links, manual positions, images and connection styles.',
        document => {
          const original = document.nodes.slice();
          const groups = new Map();
          for (const node of original) {
            const key = node.parent || '';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(node);
          }
          for (const group of groups.values()) {
            group.sort((a, b) =>
              a.text.localeCompare(b.text, undefined, {
                numeric: true,
                sensitivity: 'base',
              }),
            );
          }
          const offsets = new Map();
          document.nodes = original.map(node => {
            const key = node.parent || '';
            const index = offsets.get(key) || 0;
            offsets.set(key, index + 1);
            return groups.get(key)[index];
          });
          return document;
        },
      ));
    }

    if (tool === 'projectiX') {
      available.push(op(
        'duration-scale',
        'Scale task estimates',
        'Multiply non-summary task durations and round to whole days. Preserve zero-day milestones, progress, resources and dependency constraints.',
        (document, value) => {
          const scale = number(value, 0.1, 10);
          for (const task of document.tasks) {
            if (
              !task.summary &&
              !document.tasks.some(child => child.parent === task.id) &&
              task.duration > 0
            ) {
              const duration = Math.max(
                1,
                Math.round(task.duration * scale),
              );
              if (duration > 1000) {
                throw Error('A scaled task exceeds 1,000 days.');
              }
              task.duration = duration;
            }
          }
          return document;
        },
        field('Duration multiplier', '1.25', 'number'),
      ));
    }

    if (tool === 'vidiX') {
      available.push(op(
        'sequence-clips',
        'Sequence layers without overlap',
        'Place layers back-to-back in their current start-time order and extend the project duration when needed. Refuse locked layers or a sequence exceeding 120 seconds. Sources, trim, frames and motion remain intact.',
        document => {
          if (document.project.clips.some(clip => clip.locked)) {
            throw Error('Unlock all layers before sequencing.');
          }
          const clips = document.project.clips
            .slice()
            .sort((a, b) => a.start - b.start);
          let time = 0;
          for (const clip of clips) {
            clip.start = Math.round(time * 1000000) / 1000000;
            time += clip.duration;
          }
          if (time > 120) throw Error('The sequence exceeds 120 seconds.');
          document.project.duration = Math.max(document.project.duration, time);
          return document;
        },
      ));
    }

    return available;
  }
  function extensions(tool) {
    const available = [];

    if (tool === 'codeiX') {
      available.push(op(
        'port-descriptions',
        'Describe unnamed port documentation',
        'Fill empty metamodel port descriptions using their name and direction; preserve policy and connectivity.',
        document => {
          for (const component of document.metamodel.components) {
            for (const port of component.ports || []) {
              if (!port.description?.trim()) {
                const direction =
                  port.direction === 'in'
                    ? 'Input'
                    : port.direction === 'out'
                      ? 'Output'
                      : 'Port';
                port.description = direction + ' data point: ' + port.name;
              }
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'graphiX') {
      available.push(op(
        'round-strokes',
        'Use rounded artwork strokes',
        'Set round caps and joins on stroked vector shapes without changing paths or text.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.svg,
            'image/svg+xml',
          );
          if (parsed.querySelector('parsererror')) throw Error('Invalid SVG.');
          for (const shape of parsed.querySelectorAll(
            'path,line,polyline,polygon,rect,circle,ellipse',
          )) {
            shape.setAttribute('stroke-linecap', 'round');
            shape.setAttribute('stroke-linejoin', 'round');
          }
          document.svg = new XMLSerializer().serializeToString(
            parsed.documentElement,
          );
          return document;
        },
      ));
    }

    if (tool === 'textiX') {
      available.push(op(
        'print-headings',
        'Keep headings with following text',
        'Apply print pagination hints to headings without changing their text or hierarchy.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.html,
            'text/html',
          );
          for (const heading of parsed.querySelectorAll(
            'h1,h2,h3,h4,h5,h6',
          )) {
            heading.style.breakAfter = 'avoid';
            heading.style.pageBreakAfter = 'avoid';
          }
          document.html = parsed.body.innerHTML;
          return document;
        },
      ));
    }

    if (tool === 'sheetiX') {
      available.push(op(
        'align-literals',
        'Align numeric and text literals',
        'Right-align plain numbers and left-align text, skipping formulas and existing alignment.',
        document => {
          for (const sheet of document.sheets) {
            for (const cell of Object.values(sheet.cells)) {
              if (
                cell.value &&
                !cell.value.startsWith('=') &&
                !cell.style?.align
              ) {
                cell.style = {
                  ...cell.style,
                  align: /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell.value)
                    ? 'right'
                    : 'left',
                };
              }
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'normalize-eol',
        'Normalize CRLF line endings',
        'Convert Windows line endings to LF while preserving lone carriage returns and all other source text.',
        document => {
          for (const file of document.files) {
            file.content = file.content.replace(/\r\n/g, '\n');
          }
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'button-spacing',
        'Space visual button labels',
        'Expand underscores and camel-case words in button captions; preserve bindings, events and logic.',
        document => {
          if (!document.designer) {
            throw Error('Create a no-code project first.');
          }
          for (const node of document.designer.nodes) {
            if (
              node.type === 'button' &&
              node.text &&
              !node.text.includes('{{')
            ) {
              node.text = node.text
                .replace(/_/g, ' ')
                .replace(/([a-z])([A-Z])/g, '$1 $2');
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'automatextiX') {
      available.push(op(
        'name-steps',
        'Name unnamed workflow steps',
        'Fill empty step names from their type and sequence. IDs, arguments and connections remain intact; nothing executes.',
        document => {
          document.nodes.forEach((node, index) => {
            if (!node.name?.trim()) node.name = node.type + ' ' + (index + 1);
          });
          return document;
        },
      ));
    }

    if (tool === 'reportiX') {
      available.push(op(
        'select-cited-urls',
        'Select sources with web URLs',
        'Select collected sources with valid HTTP(S) URLs, keeping the complete library and existing citations.',
        document => {
          document.selectedIds = document.library
            .filter(source => {
              try {
                return ['https:', 'http:'].includes(
                  new URL(source.url).protocol,
                );
              } catch {
                return false;
              }
            })
            .map(source => source.id);
          if (!document.selectedIds.length) {
            throw Error('No collected sources have valid HTTP(S) URLs.');
          }
          return document;
        },
      ));
    }

    if (tool === 'presentiX') {
      available.push(op(
        'title-style',
        'Emphasize slide titles',
        'Bold the first text object matching each slide title. Other objects, notes and geometry stay intact.',
        document => {
          for (const slide of document.slides) {
            const title = slide.elements.find(
              element =>
                element.type === 'text' &&
                element.text.trim() === slide.title.trim(),
            );
            if (title) title.bold = true;
          }
          return document;
        },
      ));
    }

    if (tool === 'sketchiX') {
      available.push(op(
        'diagram-font',
        'Set diagram label size',
        'Apply one font size to diagram nodes while preserving shapes, connections and layout.',
        (document, value) => {
          const size = number(value, 8, 96);
          document.nodes.forEach(node => {
            node.fontSize = size;
          });
          return document;
        },
        field('Label font size', '16', 'number'),
      ));
    }

    if (tool.startsWith('sketchiX ')) {
      available.push(op(
        'text-color',
        'Set artwork text color',
        'Apply a text color to text elements; preserve shape strokes and geometry.',
        (document, value) => {
          if (!/^#[\da-f]{6}$/i.test(value)) {
            throw Error('Use a six-digit hex color.');
          }
          document.elements
            .filter(element => element.type === 'text')
            .forEach(element => {
              element.color = value;
            });
          return document;
        },
        field('Text color', '#393144', 'color'),
      ));
    }

    if (tool === 'mindiX') {
      available.push(op(
        'expand-topics',
        'Expand every topic',
        'Reveal collapsed topic branches without changing their hierarchy, positions or images.',
        document => {
          document.nodes.forEach(node => {
            node.collapsed = false;
          });
          return document;
        },
      ));
    }

    if (tool === 'projectiX') {
      available.push(op(
        'trim-resources',
        'Normalize resource spacing',
        'Trim outer whitespace on resource assignments; preserve names, estimates and progress.',
        document => {
          document.tasks.forEach(task => {
            if (typeof task.resource === 'string') {
              task.resource = task.resource.trim();
            }
          });
          return document;
        },
      ));
    }

    if (tool === 'vidiX') {
      available.push(op(
        'close-timeline',
        'Fit duration to layer endings',
        'Trim empty trailing timeline time to the latest layer ending, with a one-second minimum. Locked layers, sources and frame content are preserved.',
        document => {
          const end = Math.max(
            1,
            ...document.project.clips.map(clip => clip.start + clip.duration),
          );
          if (!Number.isFinite(end) || end > 120) {
            throw Error('Layer endings must be within 120 seconds.');
          }
          document.project.duration = end;
          return document;
        },
      ));
    }

    return available;
  }
  function refinements(tool) {
    const available = [];
    const hex = value => {
      if (!/^#[0-9a-f]{6}$/i.test(value)) {
        throw Error('Use a six-digit hex color.');
      }
      return value;
    };
    const id = () =>
      'native-' +
      (root.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));

    if (tool === 'codeiX') {
      available.push(op(
        'component-color',
        'Set component theme color',
        'Apply a chosen color to metamodel components while preserving categories, ports, instances and relationships.',
        (document, value) => {
          const color = hex(value);
          document.metamodel.components.forEach(component => {
            component.color = color;
          });
          return document;
        },
        field('Component color', '#3f6f98', 'color'),
      ));
    }

    if (tool === 'graphiX') {
      available.push(op(
        'scale-proof-strokes',
        'Keep stroke widths when scaled',
        'Set non-scaling vector strokes on geometric objects. IDs, paths, transforms and text remain intact.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.svg,
            'image/svg+xml',
          );
          if (parsed.querySelector('parsererror')) throw Error('Invalid SVG.');
          for (const shape of parsed.querySelectorAll(
            'path,rect,circle,ellipse,line,polygon,polyline',
          )) {
            shape.setAttribute('vector-effect', 'non-scaling-stroke');
          }
          document.svg = new XMLSerializer().serializeToString(
            parsed.documentElement,
          );
          return document;
        },
      ));
    }

    if (tool === 'textiX') {
      available.push(op(
        'table-header-scope',
        'Add column scope to table headers',
        'Add column scope to first-row header cells without an existing scope. Preserve cell content, spans and explicit row-header scope.',
        document => {
          const parsed = new DOMParser().parseFromString(
            document.html,
            'text/html',
          );
          for (const table of parsed.querySelectorAll('table')) {
            const firstRowCells = [...(table.rows[0]?.cells || [])];
            for (const cell of firstRowCells) {
              if (cell.localName === 'th' && !cell.hasAttribute('scope')) {
                cell.setAttribute('scope', 'col');
              }
            }
          }
          document.html = parsed.body.innerHTML;
          return document;
        },
      ));
    }

    if (tool === 'sheetiX') {
      available.push(op(
        'compact-empty-cells',
        'Compact empty cell records',
        'Remove only empty, unformatted cell records. Keep formulas, values and explicitly formatted empty cells.',
        document => {
          for (const sheet of document.sheets) {
            for (const [key, cell] of Object.entries(sheet.cells)) {
              if (
                cell.value === '' &&
                !Object.keys(cell.style || {}).length
              ) {
                delete sheet.cells[key];
              }
            }
          }
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'gitattributes',
        'Add portable Git attributes',
        'Add text line-ending normalization settings without replacing an existing .gitattributes file. No Git command is run.',
        document => {
          if (document.files.some(file => file.path === '.gitattributes')) {
            throw Error('.gitattributes already exists; edit it explicitly.');
          }
          document.files.push({
            path: '.gitattributes',
            content:
              '* text=auto\n*.sh text eol=lf\n*.js text eol=lf\n*.py text eol=lf\n*.rs text eol=lf\n',
          });
          return document;
        },
      ));
    }

    if (tool === 'codeiX') {
      available.push(op(
        'screen-headings',
        'Add missing visual screen headings',
        'Add an editable heading to screens without one, using the screen name. Preserve state, bindings and interaction logic.',
        document => {
          if (!document.designer) {
            throw Error('Create a no-code project first.');
          }
          const headings = document.designer.screens
            .filter(screen =>
              !document.designer.nodes.some(
                node =>
                  node.screen === screen.id && node.type === 'heading',
              ),
            )
            .map(screen => ({
              id: id(),
              type: 'heading',
              screen: screen.id,
              parent: '',
              text: screen.name,
              style: {},
            }));
          document.designer.nodes.unshift(...headings);
          return document;
        },
      ));
    }

    if (tool === 'automatextiX') {
      available.push(op(
        'workflow-grid',
        'Snap workflow positions to grid',
        'Align step coordinates to a chosen grid without executing steps or changing edges/configuration.',
        (document, value) => {
          const grid = number(value, 1, 100);
          for (const node of document.nodes) {
            node.x = Math.round(node.x / grid) * grid;
            node.y = Math.round(node.y / grid) * grid;
          }
          return document;
        },
        field('Workflow grid pixels', '20', 'number'),
      ));
    }

    if (tool === 'reportiX') {
      available.push(op(
        'source-index-brief',
        'Append collected source index to brief',
        'Append actual collected source IDs, titles and URLs for research planning. Existing evidence and report text stay intact.',
        document => {
          if (!document.library.length) throw Error('Collect sources first.');
          const index =
            'Collected source index:\n' +
            document.library
              .map(
                source =>
                  '- ' +
                  source.id +
                  ' · ' +
                  (source.title || 'Untitled source') +
                  ' · ' +
                  (source.url || 'No URL'),
              )
              .join('\n');
          if (!document.brief.includes(index)) {
            const next =
              document.brief + (document.brief.trim() ? '\n\n' : '') + index;
            if (next.length > 3000) {
              throw Error(
                'The source index exceeds the research brief limit; export inventory instead.',
              );
            }
            document.brief = next;
          }
          return document;
        },
      ));
    }

    if (tool === 'presentiX') {
      available.push(op(
        'deck-background',
        'Set presentation background',
        'Set every slide background without changing elements, animation, notes or source images.',
        (document, value) => {
          const color = hex(value);
          document.slides.forEach(slide => {
            slide.background = color;
          });
          return document;
        },
        field('Slide background', '#fafafa', 'color'),
      ));
    }

    if (tool === 'sketchiX') {
      available.push(op(
        'connection-weight',
        'Set diagram connection weight',
        'Set all connection widths, preserving endpoints, GSN/SysML semantics, labels and routing.',
        (document, value) => {
          const width = number(value, 1, 20);
          document.edges.forEach(edge => {
            edge.width = width;
          });
          return document;
        },
        field('Connection width', '3', 'number'),
      ));
    }

    if (tool.startsWith('sketchiX ')) {
      available.push(op(
        'control-point-grid',
        'Snap artwork control points',
        'Round editable control points to a grid. Preserve element IDs, text, fill and stroke.',
        (document, value) => {
          const grid = number(value, 1, 100);
          for (const element of document.elements) {
            for (const point of element.points) {
              point.x = Math.round(point.x / grid) * grid;
              point.y = Math.round(point.y / grid) * grid;
            }
          }
          return document;
        },
        field('Control point grid', '10', 'number'),
      ));
    }

    if (tool === 'mindiX') {
      available.push(op(
        'assign-topic-owner',
        'Assign unowned topics',
        'Fill empty owner fields on non-root topics. Keep existing assignments, hierarchy and relationships.',
        (document, value) => {
          if (!value.trim() || value.trim().length > 150) {
            throw Error('Enter an owner up to 150 characters.');
          }
          document.nodes
            .filter(node => node.parent && !node.owner.trim())
            .forEach(node => {
              node.owner = value.trim();
            });
          return document;
        },
        field('Topic owner', 'Team'),
      ));
    }

    if (tool === 'projectiX') {
      available.push(op(
        'project-phase',
        'Group root tasks in a phase',
        'Create a summary phase around root tasks. Preserve existing IDs, dependencies, estimates and nested hierarchy.',
        (document, value) => {
          const name = value.trim();
          if (!name || name.length > 150) {
            throw Error('Enter a phase name up to 150 characters.');
          }
          const roots = document.tasks.filter(task => task.parent === null);
          if (!roots.length) throw Error('Add tasks first.');
          if (
            roots.length === 1 &&
            roots[0].summary &&
            roots[0].name === name
          ) {
            return document;
          }
          const phase = {
            id: id(),
            parent: null,
            name,
            duration: 0,
            progress: 0,
            resource: '',
            notes: '',
            earliest: '',
            summary: true,
            predecessors: [],
          };
          roots.forEach(task => {
            task.parent = phase.id;
          });
          document.tasks.unshift(phase);
          return document;
        },
        field('Phase name', 'Project phase'),
      ));
    }

    if (tool === 'vidiX') {
      available.push(op(
        'left-align-layers',
        'Left-align unlocked layers',
        'Move unlocked layers to x=0 while preserving horizontal travel distance, timing, frames and sources.',
        document => {
          document.project.clips
            .filter(clip => !clip.locked)
            .forEach(clip => {
              const delta = clip.toX - clip.x;
              clip.x = 0;
              clip.toX = delta;
            });
          return document;
        },
      ));
    }

    if (tool === 'photiX') {
      available.push(op(
        'soften-photo-edits',
        'Soften image adjustment strengths',
        'Blend existing tonal, blur and pixel effects toward neutral or minimum strength. Preserve source pixels, regions, edit order, text and fills.',
        (document, value) => {
          const factor = number(value, 0, 1);
          for (const operation of document.operations) {
            if (
              ['brightness', 'contrast', 'saturation'].includes(operation.type)
            ) {
              operation.value = 100 + (operation.value - 100) * factor;
            } else if (
              ['grayscale', 'invert', 'blur'].includes(operation.type)
            ) {
              operation.value *= factor;
            } else if (operation.type === 'pixelate') {
              operation.value = 2 + (operation.value - 2) * factor;
            }
          }
          return document;
        },
        field('Adjustment strength multiplier', '0.5', 'number'),
      ));
    }

    if (tool === 'designiX') {
      available.push(op(
        'text-line-height',
        'Set text line spacing',
        'Set line height on unlocked text layers across pages. Preserve fonts, geometry, assets and locked objects.',
        (document, value) => {
          const lineHeight = number(value, 0.5, 4);
          for (const page of document.pages) {
            for (const element of page.elements) {
              if (element.type === 'text' && !element.locked) {
                element.lineHeight = lineHeight;
              }
            }
          }
          return document;
        },
        field('Text line height', '1.4', 'number'),
      ));
    }

    if (tool === 'colabriX') {
      available.push(op(
        'board-snap-grid',
        'Snap free board items to grid',
        'Align unlocked, ungrouped, unframed items to a grid. Frames, grouped items, comments and connectors stay intact.',
        (document, value) => {
          const grid = number(value, 1, 100);
          for (const item of document.items) {
            if (
              !item.locked &&
              !item.groupId &&
              !item.frameId &&
              item.type !== 'frame'
            ) {
              item.x = Math.round(item.x / grid) * grid;
              item.y = Math.round(item.y / grid) * grid;
            }
          }
          return document;
        },
        field('Board grid pixels', '20', 'number'),
      ));
    }

    return available;
  }
const originalExtras = extras;
extras = tool =>
  originalExtras(tool).concat(extensions(tool), refinements(tool));

const api = { extras };
if (typeof module === 'object') module.exports = api;
root.SuiteEditingActions = api;

if (root.SuiteCapabilities) {
  const originalActions = root.SuiteCapabilities.actions;
  root.SuiteCapabilities.actions = tool =>
    originalActions(tool).concat(extras(tool));

  const originalApply = root.SuiteCapabilities.apply;
  root.SuiteCapabilities.apply = (tool, id, document, value) => {
    const action = extras(tool).find(item => item.id === id);
    return action
      ? action.transform(
          JSON.parse(JSON.stringify(document)),
          value ?? action.input?.value ?? '',
        )
      : originalApply(tool, id, document, value);
  };
}
})(globalThis);
