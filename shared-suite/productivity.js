/* Reviewed document-native productivity operations. */
(function (root) {
  'use strict';

  const uid = (prefix) =>
    prefix + '-' + (root.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const op = (id, title, description, transform, input) => ({
    id,
    title,
    description,
    transform,
    input,
  });
  const input = (label, value) => ({ label, value, type: 'text' });
  const num = (value, min, max) => {
    const number = Number(value);
    if (!String(value).trim() || !Number.isFinite(number) || number < min || number > max)
      throw Error('Enter a number from ' + min + ' to ' + max + '.');
    return number;
  };

  function actions(tool) {
    const available = [];
    if (tool === 'codeiX')
      available.push(
        op(
          'instance-defaults',
          'Fill missing instance parameters',
          'Copy direct component parameter defaults into instances, preserving every existing instance value and port.',
          (d) => {
            const types = new Map(
              d.metamodel.components.map((component) => [component.id, component]),
            );
            for (const instance of d.instanceModel.instances) {
              const component = types.get(instance.componentId);
              if (!component) throw Error('Resolve missing component types first.');
              instance.parameters = { ...component.parameters, ...instance.parameters };
            }
            return d;
          },
        ),
      );

    if (tool === 'graphiX')
      available.push(
        op(
          'replace-swatch',
          'Replace an artwork color',
          'Replace an exact hex fill, stroke or gradient-stop color. IDs, references, geometry and unrelated colors remain intact.',
          (d, value) => {
            const colors = value.trim().split(/\s*(?:->|→|,)\s*/);
            if (colors.length !== 2 || colors.some((color) => !/^#[\da-f]{6}$/i.test(color)))
              throw Error('Enter #oldhex -> #newhex.');
            const doc = new DOMParser().parseFromString(d.svg, 'image/svg+xml');
            if (doc.querySelector('parsererror')) throw Error('Invalid SVG.');
            for (const node of doc.querySelectorAll('*')) {
              for (const name of ['fill', 'stroke', 'stop-color']) {
                if (node.getAttribute(name)?.toLowerCase() === colors[0].toLowerCase())
                  node.setAttribute(name, colors[1]);
              }
            }
            d.svg = new XMLSerializer().serializeToString(doc);
            return d;
          },
          input('Old → new color', '#8b6ab7 -> #287c8e'),
        ),
      );

    if (tool === 'textiX')
      available.push(
        op(
          'link-references',
          'Build a document link reference list',
          'Create/update a unique list of external HTTP(S) links with their existing labels. Existing text, IDs and links remain unchanged.',
          (d) => {
            const doc = new DOMParser().parseFromString(d.html, 'text/html');
            const old = doc.getElementById('suite-link-references');
            if (
              old &&
              (old.localName !== 'div' ||
                old.firstElementChild?.textContent !== 'Link references' ||
                old.children[1]?.localName !== 'ol')
            )
              throw Error(
                'The reference-list ID is already used by other content. Rename that ID first.',
              );
            old?.remove();

            const references = new Map();
            for (const link of doc.querySelectorAll('a[href]')) {
              const url = link.getAttribute('href');
              if (!/^https?:\/\//i.test(url)) continue;
              if (!references.has(url))
                references.set(url, link.textContent.trim() || url);
            }
            if (!references.size) return d;

            const section = doc.createElement('div');
            section.id = 'suite-link-references';
            const title = doc.createElement('h2');
            title.textContent = 'Link references';
            section.append(title);
            const list = doc.createElement('ol');
            for (const [url, label] of references) {
              const item = doc.createElement('li');
              const link = doc.createElement('a');
              link.setAttribute('href', url);
              link.textContent = label + ' — ' + url;
              item.append(link);
              list.append(item);
            }
            section.append(list);
            doc.body.append(section);
            d.html = doc.body.innerHTML;
            return d;
          },
        ),
      );

    if (tool === 'sheetiX')
      available.push(
        op(
          'fill-column',
          'Fill a column with relative formulas',
          'Copy the first cell of a same-column range downward, including styles and relative/absolute references. Existing destination cells are replaced.',
          (d, value) => {
            const match = /^(.+)!([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(value.trim());
            if (!match || match[2].toUpperCase() !== match[4].toUpperCase())
              throw Error('Use Sheet1!A1:A10.');
            const sheet = d.sheets.find((item) => item.name === match[1]);
            if (!sheet) throw Error('Choose an existing sheet name.');
            const column =
              [...match[2].toUpperCase()].reduce(
                (total, character) => total * 26 + character.charCodeAt(0) - 64,
                0,
              ) - 1;
            const start = Number(match[3]) - 1;
            const end = Number(match[5]) - 1;
            if (end <= start) throw Error('The destination must be below the source.');
            const filled = root.SheetixFill.fill(
              sheet,
              { r: start, c: column, endR: end, endC: column },
              'down',
            );
            Object.assign(sheet, filled);
            return d;
          },
          input('Sheet and fill range', 'Sheet1!A1:A10'),
        ),
      );
    if (tool === 'codeiX')
      available.push(
        op(
          'task-index',
          'Create a source TODO index',
          'Create PROJECT-TASKS.md with TODO/FIXME locations and literal source lines. Source files remain unchanged.',
          (d) => {
            const path = 'PROJECT-TASKS.md';
            const entries = [];
            const literal = (value) => {
              const longestFence = Math.max(
                0,
                ...[...value.matchAll(/`+/g)].map((match) => match[0].length),
              );
              const fence = '`'.repeat(longestFence + 1);
              return fence + ' ' + value + ' ' + fence;
            };
            for (const file of d.files) {
              if (file.path === path) continue;
              file.content.split('\n').forEach((line, index) => {
                if (/\b(?:TODO|FIXME)\b/.test(line))
                  entries.push(
                    '- [ ] ' +
                      literal(file.path + ':' + (index + 1) + ' — ' + line.trim()),
                  );
              });
            }
            const content =
              '# Source tasks\n\n' +
              (entries.join('\n') || 'No TODO or FIXME markers found.') +
              '\n';
            const existing = d.files.find((file) => file.path === path);
            if (existing) existing.content = content;
            else d.files.push({ path, content });
            return d;
          },
        ),
      );

    if (tool === 'codeiX')
      available.push(
        op(
          'initialize-bindings',
          'Initialize missing form state',
          'Create missing state keys bound to form controls. Existing state and workflows remain intact; checkbox values start false and other controls start empty.',
          (d) => {
            if (!d.designer) throw Error('Create a no-code project first.');
            const state = d.designer.state;
            for (const node of d.designer.nodes) {
              if (
                node.bind &&
                ['input', 'textarea', 'checkbox', 'select'].includes(node.type) &&
                !Object.hasOwn(state, node.bind)
              ) {
                Object.defineProperty(state, node.bind, {
                  value: node.type === 'checkbox' ? false : '',
                  enumerable: true,
                  writable: true,
                  configurable: true,
                });
              }
            }
            return d;
          },
        ),
      );

    if (tool === 'automatextiX')
      available.push(
        op(
          'web-pacing',
          'Add pauses after web steps',
          'Insert a delay after each HTTP/web output before its current successors. Existing data mappings are preserved; nothing executes. Already paced outputs are skipped.',
          (d, value) => {
            const ms = num(value, 0, 30000);
            const webNodes = [...d.nodes].filter((node) =>
              ['http', 'web'].includes(node.type),
            );
            for (const node of webNodes) {
              const edges = d.edges.filter(
                (edge) =>
                  edge.source === node.id &&
                  edge.port === 'out' &&
                  d.nodes.find((target) => target.id === edge.target)?.type !== 'delay',
              );
              if (!edges.length) continue;
              const delay = {
                id: uid('pace'),
                name: 'Pace ' + node.name,
                type: 'delay',
                x: node.x + 280,
                y: node.y,
                config: { ms },
              };
              d.nodes.push(delay);
              for (const edge of edges) edge.source = delay.id;
              d.edges.push({
                id: uid('edge'),
                source: node.id,
                port: 'out',
                target: delay.id,
              });
            }
            return d;
          },
          input('Delay in milliseconds', '500'),
        ),
      );

    if (tool === 'reportiX')
      available.push(
        op(
          'unique-citations',
          'Deduplicate citation lists',
          'Remove repeated source IDs within each report claim, table row or chart point. Evidence, wording and citation order remain intact.',
          (d) => {
            function walk(value) {
              if (!value || typeof value !== 'object') return;
              for (const [key, child] of Object.entries(value)) {
                if (key === 'sourceIds' && Array.isArray(child))
                  value[key] = [...new Set(child)];
                else if (child && typeof child === 'object') walk(child);
              }
            }
            walk(d.report);
            return d;
          },
        ),
      );
    if (tool === 'presentiX')
      available.push(
        op(
          'fit-slide-content',
          'Fit objects within slide margins',
          'Scale each slide composition uniformly to fit inside your margin. Preserve object relationships and image proportions. Rotated objects require manual adjustment first.',
          (d, value) => {
            const margin = num(value, 0, Math.min(d.width, d.height) / 3);
            for (const slide of d.slides) {
              if (!slide.elements.length) continue;
              if (slide.elements.some((element) => element.rotation % 360))
                throw Error('Reset rotated objects before fitting the composition.');

              const x = Math.min(...slide.elements.map((element) => element.x));
              const y = Math.min(...slide.elements.map((element) => element.y));
              const width =
                Math.max(...slide.elements.map((element) => element.x + element.w)) - x;
              const height =
                Math.max(...slide.elements.map((element) => element.y + element.h)) - y;
              const scale = Math.min(
                1,
                (d.width - margin * 2) / width,
                (d.height - margin * 2) / height,
              );
              const dx = (d.width - width * scale) / 2;
              const dy = (d.height - height * scale) / 2;
              for (const element of slide.elements) {
                if (element.type === 'text' && element.fontSize * scale < 6)
                  throw Error('Fitting would make text smaller than 6 pixels.');
                element.x = dx + (element.x - x) * scale;
                element.y = dy + (element.y - y) * scale;
                element.w *= scale;
                element.h *= scale;
                if (element.type === 'text') element.fontSize *= scale;
              }
            }
            return d;
          },
          input('Slide margin in pixels', '24'),
        ),
      );

    if (tool === 'sketchiX')
      available.push(
        op(
          'vertical-spacing',
          'Space diagram nodes vertically',
          'Order nodes by current Y and place them with a consistent non-overlapping vertical gap. Preserve X positions, sizes, IDs and endpoints; attached routes recalculate.',
          (d, value) => {
            const gap = num(value, 0, 500);
            const nodes = [...d.nodes].sort((a, b) => a.y - b.y);
            let y = nodes[0]?.y || 0;
            for (const node of nodes) {
              node.y = y;
              y += node.h + gap;
            }
            for (const edge of d.edges)
              if (edge.source && edge.target) edge.points = [];
            return d;
          },
          input('Vertical gap', '40'),
        ),
      );

    if (tool.startsWith('sketchiX '))
      available.push(
        op(
          'mirror-artwork',
          'Mirror artwork horizontally',
          'Reflect every control point about the artboard center. Stroke/fill and object IDs remain intact; text anchors move but glyphs are not reversed.',
          (d) => {
            for (const element of d.elements)
              for (const point of element.points) point.x = d.width - point.x;
            return d;
          },
        ),
      );

    if (tool === 'mindiX')
      available.push(
        op(
          'inherit-owners',
          'Inherit missing topic owners',
          'Fill unassigned descendant owners from the nearest named ancestor. Existing owners, task dates and hierarchy stay unchanged.',
          (d) => {
            const byId = new Map(d.nodes.map((node) => [node.id, node]));
            for (const node of d.nodes) {
              if (node.owner.trim()) continue;
              let parent = byId.get(node.parent);
              const seen = new Set([node.id]);
              while (parent && !parent.owner.trim()) {
                if (seen.has(parent.id))
                  throw Error('Fix the topic hierarchy cycle first.');
                seen.add(parent.id);
                parent = byId.get(parent.parent);
              }
              if (parent) node.owner = parent.owner;
            }
            return d;
          },
        ),
      );
    if (tool === 'projectiX')
      available.push(
        op(
          'finish-milestone',
          'Add a project finish milestone',
          'Create a zero-day milestone linked to every terminal leaf task. Existing schedules and constraints remain unchanged; summary phases are excluded.',
          (d, value) => {
            if (d.tasks.some((task) => task.id === 'suite-finish-milestone'))
              throw Error('The generated finish milestone already exists.');
            const leaves = d.tasks.filter(
              (task) =>
                !task.summary && !d.tasks.some((child) => child.parent === task.id),
            );
            const terminal = leaves.filter(
              (task) =>
                !d.tasks.some((candidate) =>
                  candidate.predecessors.some((predecessor) => predecessor.id === task.id),
                ),
            );
            if (!terminal.length)
              throw Error('Add at least one schedulable terminal leaf task first.');
            d.tasks.push({
              id: 'suite-finish-milestone',
              parent: null,
              name: value.trim() || 'Project complete',
              duration: 0,
              progress: 0,
              resource: '',
              notes: 'Finish milestone generated from terminal leaf tasks.',
              earliest: '',
              summary: false,
              predecessors: terminal.map((task) => ({
                id: task.id,
                type: 'FS',
                lag: 0,
              })),
            });
            return d;
          },
          input('Milestone name', 'Project complete'),
        ),
      );

    if (tool === 'vidiX')
      available.push(
        op(
          'composition-size',
          'Resize the video composition',
          'Fit the complete composition into a new canvas with centered letterboxing. Preserve relative geometry, timing, assets and drawings. Unlock layers before resizing.',
          (d, value) => {
            const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(value.trim());
            if (!match) throw Error('Use width x height.');
            const width = num(match[1], 160, 1920);
            const height = num(match[2], 90, 1920);
            const project = d.project;
            if (project.clips.some((clip) => clip.locked))
              throw Error('Unlock layers before resizing the composition.');

            const scale = Math.min(width / project.width, height / project.height);
            const dx = (width - project.width * scale) / 2;
            const dy = (height - project.height * scale) / 2;
            for (const clip of project.clips) {
              if (clip.type === 'text' && clip.fontSize * scale < 8)
                throw Error('Resizing would make text smaller than 8 pixels.');
              clip.x = clip.x * scale + dx;
              clip.toX = clip.toX * scale + dx;
              clip.y = clip.y * scale + dy;
              clip.toY = clip.toY * scale + dy;
              clip.w *= scale;
              clip.h *= scale;
              if (clip.type === 'text') clip.fontSize *= scale;
            }
            project.width = width;
            project.height = height;
            return d;
          },
          input('Canvas size', '1080x1920'),
        ),
      );
    return available;
  }

  const api = { actions };
  root.SuiteProductivity = api;
  if (typeof module === 'object') module.exports = api;
  if (root.SuiteCapabilities) {
    const oldActions = root.SuiteCapabilities.actions;
    const oldApply = root.SuiteCapabilities.apply;
    root.SuiteCapabilities.actions = (tool) => oldActions(tool).concat(actions(tool));
    root.SuiteCapabilities.apply = (tool, id, doc, value) => {
      const operation = actions(tool).find((candidate) => candidate.id === id);
      return operation
        ? operation.transform(copy(doc), value ?? operation.input?.value ?? '')
        : oldApply(tool, id, doc, value);
    };
  }
})(globalThis);
