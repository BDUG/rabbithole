/* Tool-specific, non-executing productivity transformations and portable inventories. */
(function (root) {
  "use strict";

  const copy = (value) => JSON.parse(JSON.stringify(value));
  const uid = (prefix) =>
    prefix + '-' + (root.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
  const action = (id, title, description, transform, input) => ({
    id,
    title,
    description,
    transform,
    input,
  });
  const field = (label, value, type = 'text') => ({ label, value, type });

  function xml(doc) {
    const parsed = new DOMParser().parseFromString(doc.svg, 'image/svg+xml');
    if (parsed.querySelector('parsererror')) throw Error('Invalid SVG');
    return parsed;
  }
  function inventory(tool, d) {
    if (tool === 'mergiX') {
      const paths = [
        ...new Set(
          ['left', 'right', 'base'].flatMap((side) =>
            d.sides[side].map((file) => file.path),
          ),
        ),
      ];
      return paths.map((path) => {
        const result = d.results.find((item) => item.path === path);
        return {
          kind: 'comparison-file',
          path,
          left: d.sides.left.some((file) => file.path === path),
          right: d.sides.right.some((file) => file.path === path),
          base: d.sides.base.some((file) => file.path === path),
          result: result?.kind || 'automatic candidate',
          resolved: result?.resolved ?? '',
          accepted: result?.accepted ?? '',
          origin: result?.origin || '',
        };
      });
    }

    if (tool === 'photiX')
      return [
        {
          kind: 'image',
          name: d.name,
          width: d.width,
          height: d.height,
          operations: d.operations.length,
        },
        ...d.operations.map((operation, index) => ({
          kind: 'image-edit',
          index: index + 1,
          type: operation.type,
          region: JSON.stringify(operation.region),
          value: operation.value,
          text: operation.text || '',
        })),
      ];

    if (tool === 'designiX')
      return [
        {
          kind: 'design',
          name: d.name,
          width: d.width,
          height: d.height,
          pages: d.pages.length,
          assets: d.assets.length,
        },
        ...d.pages.flatMap((page, pageIndex) => [
          {
            kind: 'page',
            number: pageIndex + 1,
            name: page.name,
            objects: page.elements.length,
          },
          ...page.elements.map((element) => ({
            kind: 'design-object',
            page: pageIndex + 1,
            id: element.id,
            type: element.type,
            name: element.name,
            text: element.text || '',
            x: element.x,
            y: element.y,
            width: element.width,
            height: element.height,
            hidden: element.hidden,
            locked: element.locked,
          })),
        ]),
      ];

    if (tool === 'colabriX')
      return [
        {
          kind: 'board',
          name: d.name,
          items: d.items.length,
          connections: d.connections.length,
          unresolvedComments: d.comments.filter((comment) => !comment.resolved).length,
        },
        ...d.items.map((item) => ({
          kind: 'board-item',
          id: item.id,
          type: item.type,
          name: item.name,
          text: item.text,
          x: item.x,
          y: item.y,
          frame: item.frameId || '',
        })),
        ...d.connections.map((connection) => ({
          kind: 'connection',
          id: connection.id,
          source: connection.source,
          target: connection.target,
          label: connection.label,
        })),
        ...d.comments.map((comment) => ({
          kind: 'comment',
          id: comment.id,
          item: comment.itemId,
          author: comment.author,
          text: comment.text,
          resolved: comment.resolved,
        })),
      ];

    if (tool === 'graphiX')
      return [...xml(d).querySelectorAll('rect,circle,ellipse,path,line,polygon,polyline,text,g,use')]
        .map((node, index) => ({
            index: index + 1,
            type: node.localName,
            id: node.id,
            label: node.getAttribute('aria-label') || '',
            text: node.localName === 'text' ? node.textContent : '',
            fill: node.getAttribute('fill') || '',
            stroke: node.getAttribute('stroke') || '',
        }));

    if (tool === 'textiX') {
      const doc = new DOMParser().parseFromString(d.html, 'text/html');
      return [...doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,table,img,a')]
        .map((node, index) => ({
            index: index + 1,
            type: node.localName,
            text: node.localName === 'img' ? node.alt : node.textContent,
            reference: node.getAttribute('href') || node.id || '',
            rows: node.localName === 'table' ? node.rows.length : '',
        }));
    }

    if (tool === 'sheetiX')
      return d.sheets.flatMap((sheet) =>
        Object.entries(sheet.cells).map(([cell, value]) => ({
          sheet: sheet.name,
          address: cell,
          value: value.value,
          formula: value.value.startsWith('='),
          format: value.style?.numberFormat || 'general',
        })),
      );

    if (tool === 'codeiX')
      return d.files.map((file) => ({
        path: file.path,
        bytes: new TextEncoder().encode(file.content).length,
        lines: file.content.split('\n').length,
        todos: (file.content.match(/\b(?:TODO|FIXME)\b/g) || []).length,
        aiContextIncluded: !(d.aiExcluded || []).includes(file.path),
      }));

    if (tool === 'automatextiX')
      return d.nodes.map((node) => ({
        id: node.id,
        name: node.name,
        type: node.type,
        incoming: d.edges.filter((edge) => edge.target === node.id).length,
        outgoing: d.edges.filter((edge) => edge.source === node.id).length,
        resultField: node.config.resultKey || '',
        filePath: node.config.path || '',
      }));

    if (tool === 'reportiX') {
      const count = {};
      function walk(value) {
        if (!value || typeof value !== 'object') return;
        for (const [key, child] of Object.entries(value)) {
          if (key === 'sourceIds' && Array.isArray(child))
            child.forEach((id) => (count[id] = (count[id] || 0) + 1));
          else if (typeof child === 'object') walk(child);
        }
      }
      walk(d.report);
      return d.library.map((source) => ({
        id: source.id,
        title: source.title || '',
        url: source.url || '',
        selected: d.selectedIds.includes(source.id),
        citationUses: count[source.id] || 0,
      }));
    }

    if (tool === 'presentiX')
      return d.slides.flatMap((slide, slideIndex) => [
        {
          kind: 'slide',
          number: slideIndex + 1,
          id: slide.id,
          title: slide.title,
          objects: slide.elements.length,
          images: slide.elements.filter((element) => element.type === 'image').length,
          notes: slide.notes,
        },
        ...slide.elements.map((element) => ({
          kind: 'slide-object',
          slide: slideIndex + 1,
          id: element.id,
          type: element.type,
          text: element.text || '',
          x: element.x,
          y: element.y,
          width: element.w,
          height: element.h,
        })),
      ]);

    if (tool === 'sketchiX')
      return [
        ...d.nodes.map((node) => ({
          kind: 'node',
          id: node.id,
          label: node.label,
          shape: node.shape,
          x: node.x,
          y: node.y,
        })),
        ...d.edges.map((edge) => ({
          kind: 'connection',
          id: edge.id,
          label: edge.label,
          source: edge.source,
          target: edge.target,
          routing: edge.routing,
        })),
      ];

    if (tool.startsWith('sketchiX '))
      return d.elements.map((element) => ({
        id: element.id,
        type: element.type,
        text: element.text || '',
        stroke: element.stroke,
        strokeWidth: element.width,
        points: element.points?.length || 0,
      }));

    if (tool === 'mindiX')
      return d.nodes.map((node) => ({
        id: node.id,
        parent: node.parent || '',
        topic: node.text,
        owner: node.owner,
        priority: node.priority,
        progress: node.progress,
        due: node.dueDate,
        notes: node.notes,
      }));

    if (tool === 'projectiX')
      return d.tasks.map((task) => ({
        id: task.id,
        parent: task.parent || '',
        name: task.name,
        duration: task.duration,
        progress: task.progress,
        resource: task.resource,
        summary: task.summary,
        predecessors: task.predecessors
          .map((predecessor) =>
            predecessor.id + ':' + predecessor.type + ':' + predecessor.lag,
          )
          .join('; '),
      }));

    if (tool === 'muxiX')
      return (d.tasks || []).map((task) => ({
        id: task.id,
        status: task.status,
        agent: task.agent,
        mode: task.mode,
        provider: task.provider,
        model: task.model || '',
        goal: task.goal,
        skills: (task.skills || []).join('; '),
        tools: (task.tools || []).join('; '),
        edits: !!task.edits,
        commands: !!task.commands,
        timeoutSeconds: task.timeoutSeconds || 0,
      }));

    if (tool === 'vidiX')
      return d.project.clips.map((clip) => ({
        id: clip.id,
        label: clip.label,
        type: clip.type,
        start: clip.start,
        end: clip.start + clip.duration,
        source: clip.assetId,
        trim: clip.trim,
        speed: clip.speed,
        drawings: clip.frames.length,
        hidden: clip.hidden,
        locked: clip.locked,
      }));

    if (tool === 'markiX') {
      if (!root.Markix?.parse)
        throw Error('Load the markiX parser to inspect markup.');
      let line = 1;
      return root.Markix.parse(d.source || '', d.syntax || 'markdown').flatMap(
        (block) => {
          const at = line;
          line += (block.raw.match(/\n/g) || []).length;
          return block.type === 'heading'
            ? [{ line: at, level: block.level, heading: block.text, syntax: d.syntax || 'markdown' }]
            : [];
        },
      );
    }

    if (tool === 'formiX')
      return (d.formulas || []).map((formula, index) => ({
        index: index + 1,
        id: formula.id,
        title: formula.title || '',
        latex: formula.latex || '',
        hasNotes: Boolean((formula.notes || '').trim()),
      }));

    if (tool === 'cncfiX')
      return (d.items || []).map((item) => ({
        id: item.id,
        name: item.name,
        category: item.categoryId || '',
        subcategory: item.subcategoryId || '',
        maturity: item.maturity || '',
        oss: Boolean(item.oss),
      }));

    if (tool === 'shelliX' && Array.isArray(d.events)) {
      const receipts = new Map(
        d.events
          .filter((event) => event.kind === 'observation' && event.value?.id)
          .map((event) => [event.value.id, event.value]),
      );
      return d.events
        .filter(
          (event) =>
            event.kind === 'action' &&
            ['run_command', 'run_script'].includes(event.value?.tool),
        )
        .map((event, index) => {
          const call = event.value;
          const args = call.args || {};
          const receipt = receipts.get(call.id);
          const result = receipt?.result || {};
          const failed =
            receipt &&
            (receipt.ok === false ||
              receipt.checks?.passed === false ||
              result.timedOut ||
              result.cancelled ||
              (typeof result.exitCode === 'number' && result.exitCode !== 0));
          return {
            index: index + 1,
            callId: call.id,
            tool: call.tool,
            command: args.command || args.path || '',
            args: JSON.stringify(args.args || []),
            cwd: args.cwd || '.',
            status: !receipt
              ? 'unknown'
              : failed
                ? 'failed'
                : result.exitCode === 0
                  ? 'passed'
                  : 'observed',
            exitCode: result.exitCode ?? null,
            timedOut: result.timedOut === true,
            cancelled: result.cancelled === true,
          };
        });
    }

    if (tool === 'shelliX')
      return (d.history || d.commands || []).map((command, index) => ({
        index: index + 1,
        command:
          typeof command === 'string'
            ? command
            : command.command || command.cmd || '',
        status: command.status || '',
        exitCode: command.exitCode ?? '',
      }));

    return [];
  }
function actions(tool) {
  if (tool === 'graphiX')
    return [
      action(
        'description',
        'Add accessible artwork description',
        'Set SVG title and description without changing geometry or references.',
        (d, value) => {
          const doc = xml(d);
          const svg = doc.documentElement;
          for (const [tag, text] of [['title', d.name], ['desc', value]]) {
            let node = [...svg.children].find((child) => child.localName === tag);
            if (!node) {
              node = doc.createElementNS(svg.namespaceURI, tag);
              svg.prepend(node);
            }
            node.textContent = text;
          }
          svg.setAttribute('aria-label', d.name);
          d.svg = new XMLSerializer().serializeToString(svg);
          return d;
        },
        field('Artwork description', 'Describe the purpose of this artwork.'),
      ),
      action(
        'group',
        'Group top-level artwork',
        'Wrap visible root objects in one editable group; definitions and object IDs remain intact.',
        (d) => {
          const doc = xml(d);
          const svg = doc.documentElement;
          const children = [...svg.children].filter(
            (node) => !['defs', 'title', 'desc', 'metadata'].includes(node.localName),
          );
          if (children.length < 2)
            throw Error('At least two top-level objects are needed.');
          const group = doc.createElementNS(svg.namespaceURI, 'g');
          group.setAttribute('aria-label', 'Artwork');
          children.at(-1).after(group);
          children.forEach((node) => group.append(node));
          d.svg = new XMLSerializer().serializeToString(svg);
          return d;
        },
      ),
    ];

  if (tool === 'textiX')
    return [
      action(
        'contents',
        'Build a linked table of contents',
        'Create/update a contents section from headings; existing heading IDs and document content are preserved.',
        (d) => {
          const doc = new DOMParser().parseFromString(d.html, 'text/html');
          doc.getElementById('suite-contents')?.remove();
          const headings = [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6')];
          if (!headings.length) throw Error('Add headings before creating contents.');

          const contents = doc.createElement('div');
          contents.id = 'suite-contents';
          const label = doc.createElement('p');
          const bold = doc.createElement('strong');
          bold.textContent = 'Contents';
          label.append(bold);
          contents.append(label);

          const list = doc.createElement('ol');
          headings.forEach((heading, index) => {
            if (!heading.id) {
              let id = 'section-' + (index + 1);
              while (doc.getElementById(id)) id += '-heading';
              heading.id = id;
            }
            const item = doc.createElement('li');
            const link = doc.createElement('a');
            link.href = '#' + heading.id;
            link.textContent = heading.textContent;
            item.append(link);
            list.append(item);
          });
          contents.append(list);
          doc.body.prepend(contents);
          d.html = doc.body.innerHTML;
          return d;
        },
      ),
      action(
        'headers',
        'Use semantic table headers',
        'Convert the first row of each table to header cells, preserving cell contents and spans.',
        (d) => {
          const doc = new DOMParser().parseFromString(d.html, 'text/html');
          for (const table of doc.querySelectorAll('table')) {
            for (const cell of [...(table.rows[0]?.cells || [])]) {
              if (cell.localName !== 'td') continue;
              const header = doc.createElement('th');
              for (const attribute of cell.attributes)
                header.setAttribute(attribute.name, attribute.value);
              header.append(...cell.childNodes);
              cell.replaceWith(header);
            }
          }
          d.html = doc.body.innerHTML;
          return d;
        },
      ),
    ];

  if (tool === 'sheetiX')
    return [
      action(
        'headers',
        'Format header rows',
        'Style existing row-one cells across sheets without changing values or formulas.',
        (d, color) => {
          if (!/^#[\da-f]{6}$/i.test(color)) throw Error('Use a hex color.');
          d.sheets.forEach((sheet) =>
            Object.entries(sheet.cells).forEach(([address, cell]) => {
              if (/^[A-Z]+1$/.test(address))
                cell.style = {
                  ...cell.style,
                  bold: true,
                  background: color,
                  textColor: '#ffffff',
                };
            }),
          );
          return d;
        },
        field('Header background', '#8463b5', 'color'),
      ),
      action(
        'trim',
        'Trim text cell padding',
        'Remove outer whitespace from literal cells; formulas, styles and internal spaces remain unchanged.',
        (d) => {
          d.sheets.forEach((sheet) =>
            Object.values(sheet.cells).forEach((cell) => {
              if (!cell.value.startsWith('=')) cell.value = cell.value.trim();
            }),
          );
          return d;
        },
      ),
    ];
  if (tool === 'codeiX')
    return [
      action(
        'newlines',
        'Ensure final newlines',
        'Add a final newline to nonempty text files without modifying other bytes.',
        (d) => {
          d.files.forEach((file) => {
            if (file.content && !file.content.endsWith('\n')) file.content += '\n';
          });
          return d;
        },
      ),
      action(
        'manifest',
        'Create project file manifest',
        'Create/update PROJECT-FILES.md with file paths, byte counts and line counts.',
        (d) => {
          const path = 'PROJECT-FILES.md';
          const rows = inventory(tool, d).filter((file) => file.path !== path);
          const content = '# Project files\n\n' + markdown(rows) + '\n';
          const file = d.files.find((entry) => entry.path === path);
          if (file) file.content = content;
          else d.files.push({ path, content });
          return d;
        },
      ),
    ];

  if (tool === 'automatextiX')
    return [
      action(
        'logs',
        'Add terminal audit logs',
        'Attach a log step to every unconnected output port, including condition branches. Nothing is executed.',
        (d) => {
          const leaves = d.nodes.flatMap((node) =>
            (node.type === 'condition' ? ['true', 'false'] : ['out'])
              .filter(
                (port) =>
                  !d.edges.some(
                    (edge) => edge.source === node.id && edge.port === port,
                  ) && node.type !== 'log',
              )
              .map((port) => ({ node, port })),
          );
          leaves.forEach(({ node, port }, index) => {
            const id = uid('audit');
            d.nodes.push({
              id,
              type: 'log',
              name: 'Audit ' + node.name + ' ' + port,
              x: node.x + 280,
              y: node.y + index * 80,
              config: { message: 'Completed ' + node.name + ' / ' + port + ': {{ item }}' },
            });
            d.edges.push({ id: uid('edge'), source: node.id, port, target: id });
          });
          return d;
        },
      ),
      action(
        'safe-writes',
        'Turn off file overwrites',
        'Set every virtual-disk write step to overwrite=false; data mappings and revisions remain unchanged.',
        (d) => {
          d.nodes
            .filter((node) => node.type === 'writeFile')
            .forEach((node) => {
              node.config.overwrite = false;
            });
          return d;
        },
      ),
    ];

  if (tool === 'reportiX')
    return [
      action(
        'select-sources',
        'Select all collected evidence',
        'Select the current source library for subsequent research/chat; existing report evidence is preserved.',
        (d) => {
          d.selectedIds = d.library.map((source) => source.id);
          return d;
        },
      ),
      action(
        'urls',
        'Normalize research URL inputs',
        'Deduplicate HTTP(S) URL lines and remove fragments without editing collected evidence.',
        (d) => {
          const urls = d.urls
            .split(/\s+/)
            .filter(Boolean)
            .map((value) => {
              const url = new URL(value);
              if (!['http:', 'https:'].includes(url.protocol))
                throw Error('Use HTTP(S) research URLs.');
              url.hash = '';
              return url.href;
            });
          d.urls = [...new Set(urls)].join('\n');
          return d;
        },
      ),
    ];
  if (tool === 'presentiX')
    return [
      action(
        'numbers',
        'Add slide numbers',
        'Add/update one editable footer number per slide without changing other objects.',
        (d) => {
          d.slides.forEach((slide, index) => {
            const suffix =
              slide.id.length > 100
                ? slide.id.slice(0, 100) +
                  '-' +
                  [...slide.id]
                    .reduce(
                      (hash, character) =>
                        (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0,
                      0,
                    )
                    .toString(36)
                : slide.id;
            const id = 'suite-slide-number-' + suffix;
            const element = {
              id,
              type: 'text',
              x: d.width - 100,
              y: d.height - 35,
              w: 70,
              h: 22,
              text: String(index + 1) + ' / ' + d.slides.length,
              fontSize: 14,
              color: '#766383',
              fill: 'none',
              align: 'right',
            };
            const existing = slide.elements.find((item) => item.id === id);
            if (existing) Object.assign(existing, element);
            else slide.elements.push(element);
          });
          return d;
        },
      ),
      action(
        'notes',
        'Create missing speaker-note outlines',
        'Fill only empty notes with the existing slide title and text; no new factual claims are introduced.',
        (d) => {
          d.slides.forEach((slide) => {
            if (!slide.notes.trim())
              slide.notes = [
                slide.title,
                ...slide.elements
                  .filter((element) => element.type === 'text')
                  .map((element) => element.text),
              ]
                .filter(Boolean)
                .join('\n\n');
          });
          return d;
        },
      ),
    ];

  if (tool === 'sketchiX')
    return [
      action(
        'routes',
        'Reset connected edge routing',
        'Use automatic orthogonal routing for attached connections; free-floating edge geometry remains unchanged.',
        (d) => {
          d.edges.filter((edge) => edge.source && edge.target).forEach((edge) => {
            edge.routing = 'orthogonal';
            edge.points = [];
          });
          return d;
        },
      ),
      action(
        'labels',
        'Number unnamed nodes',
        'Give only blank labels a readable sequence; node IDs, geometry and connections stay intact.',
        (d, input) => {
          d.nodes.forEach((node, index) => {
            if (!node.label.trim()) node.label = (input.trim() || 'Step') + ' ' + (index + 1);
          });
          return d;
        },
        field('Label prefix', 'Step'),
      ),
    ];

  if (tool.startsWith('sketchiX '))
    return [
      action(
        'stroke',
        'Set consistent stroke widths',
        'Update stroke width for non-text artwork while preserving geometry and fill.',
        (d, input) => {
          const width = Number(input);
          if (!Number.isFinite(width) || width < 0.5 || width > 50)
            throw Error('Use 0.5–50 for stroke width.');
          d.elements
            .filter((element) => element.type !== 'text')
            .forEach((element) => {
              element.width = width;
            });
          return d;
        },
        field('Stroke width', '3', 'number'),
      ),
    ];

  if (tool === 'mindiX')
    return [
      action(
        'colors',
        'Apply branch color families',
        'Descendants inherit their first-level branch color. Topic IDs, images and relationship styles remain unchanged.',
        (d) => {
          const byId = new Map(d.nodes.map((node) => [node.id, node]));
          d.nodes.forEach((node) => {
            let parent = node;
            while (parent.parent && byId.get(parent.parent)?.parent)
              parent = byId.get(parent.parent);
            if (parent.parent) node.color = parent.color;
          });
          return d;
        },
      ),
      action(
        'collapse',
        'Collapse completed branches',
        'Collapse topics with 100% progress and children, keeping their contents available to expand.',
        (d) => {
          d.nodes
            .filter(
              (node) =>
                node.progress === 100 && d.nodes.some((child) => child.parent === node.id),
            )
            .forEach((node) => {
              node.collapsed = true;
            });
          return d;
        },
      ),
    ];
  if (tool === 'projectiX')
    return [
      action(
        'rollup',
        'Roll up phase progress',
        'Calculate summary progress from descendant leaf durations; zero-day milestones have weight one.',
        (d) => {
          function leaves(id) {
            return d.tasks
              .filter((task) => task.parent === id)
              .flatMap((task) =>
                d.tasks.some((child) => child.parent === task.id)
                  ? leaves(task.id)
                  : task.summary
                    ? []
                    : [task],
              );
          }
          d.tasks
            .filter((task) => d.tasks.some((child) => child.parent === task.id))
            .forEach((task) => {
              const descendants = leaves(task.id);
              const weight = descendants.reduce(
                (total, leaf) => total + Math.max(1, leaf.duration),
                0,
              );
              if (!weight) return;
              task.progress = Math.round(
                descendants.reduce(
                  (total, leaf) =>
                    total + leaf.progress * Math.max(1, leaf.duration),
                  0,
                ) / weight,
              );
            });
          return d;
        },
      ),
      action(
        'resource',
        'Assign unallocated leaf tasks',
        'Fill only empty resource fields; existing assignments and summary phases stay unchanged.',
        (d, value) => {
          if (!value.trim()) throw Error('Enter a resource or team.');
          d.tasks
            .filter(
              (task) =>
                !task.summary &&
                !d.tasks.some((child) => child.parent === task.id) &&
                !task.resource.trim(),
            )
            .forEach((task) => {
              task.resource = value.trim();
            });
          return d;
        },
        field('Resource / team', 'Unassigned team'),
      ),
      action(
        'normalize-durations',
        'Repair negative leaf task durations',
        'Set negative-duration leaf tasks to 1 day. Zero-day milestones and dependencies stay unchanged.',
        (d) => {
          d.tasks
            .filter(
              (task) =>
                !task.summary &&
                !d.tasks.some((child) => child.parent === task.id) &&
                task.duration < 0,
            )
            .forEach((task) => {
              task.duration = 1;
            });
          return d;
        },
      ),
    ];
  if (tool === 'muxiX')
    return [
      action(
        'disable-commands',
        'Disable command access on every task',
        'Clear command permission flags across the task board; this edits definitions only and does not run or cancel agents.',
        (d) => {
          (d.tasks || []).forEach((task) => {
            task.commands = false;
          });
          return d;
        },
      ),
      action(
        'queue-drafts',
        'Queue draft task definitions',
        'Mark draft tasks as queued for a separately connected runtime. This does not launch or execute tasks.',
        (d) => {
          (d.tasks || []).forEach((task) => {
            if (task.status === 'draft') task.status = 'queued';
          });
          return d;
        },
      ),
    ];
  if (tool === 'vidiX')
    return [
      action(
        'fade',
        'Apply consistent clip fades',
        'Set a symmetric fade on unlocked layers, replacing their opacity envelopes. Timing, sources and vector drawings stay intact.',
        (d, input) => {
          const value = Number(input);
          if (!Number.isFinite(value) || value < 0 || value > 10)
            throw Error('Use 0–10 seconds.');
          d.project.clips.filter((clip) => !clip.locked).forEach((clip) => {
            clip.fade = Math.min(value, clip.duration / 2);
            clip.opacityKeys = [];
          });
          return d;
        },
        field('Fade seconds', '0.3', 'number'),
      ),
      action(
        'still',
        'Stop layer movement',
        'Match unlocked layers’ end positions to their start positions; preserve fades and source motion.',
        (d) => {
          d.project.clips.filter((clip) => !clip.locked).forEach((clip) => {
            clip.toX = clip.x;
            clip.toY = clip.y;
          });
          return d;
        },
      ),
    ];

  if (tool === 'markiX')
    return [
      action(
        'trim-trailing',
        'Trim prose whitespace',
        'Trim trailing prose padding while preserving Markdown hard breaks, code, unsupported source blocks and line endings.',
        (d) => {
          if (!root.Markix?.parse)
            throw Error('Load the markiX parser to edit markup.');
          d.source = root.Markix.parse(d.source || '', d.syntax || 'markdown')
            .map((block) => {
              if (['code', 'raw'].includes(block.type)) return block.raw;
              return block.raw
                .split('\n')
                .map((line) => {
                  const hasCarriageReturn = line.endsWith('\r');
                  const text = hasCarriageReturn ? line.slice(0, -1) : line;
                  const preserveHardBreak =
                    (d.syntax || 'markdown') === 'markdown' && / {2,}$/.test(text);
                  const trimmed = preserveHardBreak ? text : text.replace(/[ \t]+$/, '');
                  return trimmed + (hasCarriageReturn ? '\r' : '');
                })
                .join('\n');
            })
            .join('');
          return d;
        },
      ),
      action(
        'ensure-newline',
        'Ensure final newline',
        'Add a trailing newline when the document is nonempty.',
        (d) => {
          if (d.source && !d.source.endsWith('\n')) d.source += '\n';
          return d;
        },
      ),
    ];

  if (tool === 'formiX')
    return [
      action(
        'fill-titles',
        'Fill untitled formula labels',
        'Assign readable Formula N titles only where title is blank.',
        (d) => {
          (d.formulas || []).forEach((formula, index) => {
            if (!String(formula.title || '').trim())
              formula.title = 'Formula ' + (index + 1);
          });
          return d;
        },
      ),
      action(
        'trim-latex',
        'Trim outer LaTeX whitespace',
        'Trim leading and trailing whitespace on formula expressions without altering symbols.',
        (d) => {
          (d.formulas || []).forEach((formula) => {
            if (typeof formula.latex === 'string') formula.latex = formula.latex.trim();
          });
          return d;
        },
      ),
    ];

  if (tool === 'cncfiX')
    return [
      action(
        'sort-items',
        'Sort items within each category',
        'Order names naturally within their existing category/subcategory slots. Preserve item IDs, category ordering, classifications and links.',
        (d) => {
          const groups = new Map();
          const key = (item) =>
            JSON.stringify([item.categoryId, item.subcategoryId || '']);
          for (const item of d.items) {
            const groupKey = key(item);
            if (!groups.has(groupKey)) groups.set(groupKey, []);
            groups.get(groupKey).push(item);
          }
          for (const items of groups.values())
            items.sort((a, b) =>
              a.name.localeCompare(b.name, undefined, {
                numeric: true,
                sensitivity: 'base',
              }),
            );

          const offsets = new Map();
          d.items = d.items.map((item) => {
            const groupKey = key(item);
            const index = offsets.get(groupKey) || 0;
            offsets.set(groupKey, index + 1);
            return groups.get(groupKey)[index];
          });
          return d;
        },
      ),
      action(
        'normalize-maturity',
        'Fill missing maturity levels',
        'Set blank item maturity levels to sandbox while preserving existing classifications.',
        (d, input) => {
          const level = String(input || 'sandbox').trim() || 'sandbox';
          (d.items || []).forEach((item) => {
            if (!String(item.maturity || '').trim()) item.maturity = level;
          });
          return d;
        },
        field('Default maturity', 'sandbox'),
      ),
      action(
        'mark-oss',
        'Mark items open source',
        'Ensure oss boolean is explicitly set on all landscape items.',
        (d) => {
          (d.items || []).forEach((item) => {
            if (typeof item.oss !== 'boolean') item.oss = true;
          });
          return d;
        },
      ),
    ];
  if (tool === 'mergiX')
    return [
      action(
        'mark-resolved',
        'Mark accepted hunks resolved',
        'Ensure every accepted comparison result is marked resolved=true.',
        (d) => {
          (d.results || []).forEach((result) => {
            if (result.accepted) result.resolved = true;
          });
          return d;
        },
      ),
      action(
        'accept-clean',
        'Accept clean resolved entries',
        'Mark non-conflict resolved comparison results as accepted.',
        (d) => {
          (d.results || []).forEach((result) => {
            if (result.resolved && result.kind !== 'conflict') result.accepted = true;
          });
          return d;
        },
      ),
    ];

  if (tool === 'photiX')
    return [
      action(
        'normalize-ops',
        'Fill missing operation labels',
        'Ensure each image operation has a readable label.',
        (d) => {
          (d.operations || []).forEach((operation, index) => {
            if (!operation.label)
              operation.label = (operation.type || 'edit') + ' #' + (index + 1);
          });
          return d;
        },
      ),
      action(
        'enable-visible',
        'Ensure operation enabled flags',
        'Set explicit enabled=true on operations missing an enabled flag.',
        (d) => {
          (d.operations || []).forEach((operation) => {
            if (typeof operation.enabled !== 'boolean') operation.enabled = true;
          });
          return d;
        },
      ),
    ];

  if (tool === 'colabriX')
    return [
      action(
        'resolve-empty',
        'Resolve empty comments',
        'Mark blank whiteboard comments as resolved without deleting history.',
        (d) => {
          (d.comments || []).forEach((comment) => {
            if (!String(comment.text || '').trim()) comment.resolved = true;
          });
          return d;
        },
      ),
      action(
        'snap-items',
        'Align board items to 20px grid',
        'Snap unlocked board item coordinates to a 20px grid without changing text or connections.',
        (d) => {
          (d.items || [])
            .filter(
              (item) =>
                !item.locked && typeof item.x === 'number' && typeof item.y === 'number',
            )
            .forEach((item) => {
              item.x = Math.round(item.x / 20) * 20;
              item.y = Math.round(item.y / 20) * 20;
            });
          return d;
        },
      ),
    ];

  if (tool === 'designiX')
    return [
      action(
        'name-pages',
        'Number unnamed pages',
        'Fill blank page names with Page N while preserving all layers.',
        (d) => {
          (d.pages || []).forEach((page, index) => {
            if (!String(page.name || '').trim()) page.name = 'Page ' + (index + 1);
          });
          return d;
        },
      ),
      action(
        'name-elements',
        'Name unnamed design elements',
        'Fill blank element names from their type while preserving geometry and styles.',
        (d) => {
          (d.pages || []).forEach((page) =>
            (page.elements || []).forEach((element, index) => {
              if (!String(element.name || '').trim())
                element.name = (element.type || 'object') + ' ' + (index + 1);
            }),
          );
          return d;
        },
      ),
    ];

  if (tool === 'shelliX')
    return [
      action(
        'dedupe-history',
        'Deduplicate consecutive commands',
        'Remove consecutive duplicate shell command entries while preserving order.',
        (d) => {
          const list = d.history || d.commands;
          if (Array.isArray(list)) {
            const output = [];
            for (const item of list) {
              const command =
                typeof item === 'string' ? item : item.command || item.cmd || '';
              const previous = output.at(-1);
              const previousCommand = output.length
                ? typeof previous === 'string'
                  ? previous
                  : previous.command || previous.cmd || ''
                : null;
              if (command !== previousCommand) output.push(item);
            }
            if (d.history) d.history = output;
            else d.commands = output;
          }
          return d;
        },
      ),
      action(
        'strip-empty',
        'Remove blank command entries',
        'Drop empty or whitespace-only entries from shell command history.',
        (d) => {
          const clean = (items) =>
            items.filter((item) => {
              const command =
                typeof item === 'string' ? item : item.command || item.cmd || '';
              return String(command).trim().length > 0;
            });
          if (Array.isArray(d.history)) d.history = clean(d.history);
          if (Array.isArray(d.commands)) d.commands = clean(d.commands);
          return d;
        },
      ),
    ];

  return [];
}
function markdown(rows) {
  if (!rows.length) return 'No items.';
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\|/g, '\\|')
      .replace(/\r?\n/g, '<br>');
  return (
    '| ' + keys.join(' | ') + ' |\n' +
    '| ' + keys.map(() => '---').join(' | ') + ' |\n' +
    rows
      .map((row) => '| ' + keys.map((key) => cell(row[key])).join(' | ') + ' |')
      .join('\n')
  );
}

function csv(rows) {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value) => {
    let text = String(value ?? '');
    if (/^(?:\s*[=+@-]|[\t\r])/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return [keys, ...rows.map((row) => keys.map((key) => row[key]))]
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
}

function workbook(rows, tool) {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (!keys.length) keys.push('Item');
  if (keys.length > 52 || rows.length > 3980)
    throw Error('This inventory exceeds sheetiX workbook dimensions. Export JSON or CSV instead.');

  const column = (index) => {
    let name = '';
    do {
      name = String.fromCharCode(65 + (index % 26)) + name;
      index = Math.floor(index / 26) - 1;
    } while (index >= 0);
    return name;
  };
  const sheets = [];

  for (let start = 0; start < Math.max(1, rows.length); start += 199) {
    const part = rows.slice(start, start + 199);
    const cells = {};
    keys.forEach((key, index) => {
      const safeKey = /^(?:\s*[=+@-]|[\t\r])/.test(key) ? "'" + key : key;
      cells[column(index) + '1'] = {
        value: safeKey,
        style: {
          bold: true,
          background: '#8463b5',
          textColor: '#ffffff',
        },
      };
    });
    part.forEach((row, rowIndex) =>
      keys.forEach((key, columnIndex) => {
        const value = row[key];
        const text = String(value ?? '');
        if (text.length > 32000)
          throw Error('A cell exceeds sheetiX limits. Export JSON or CSV instead.');
        const safe =
          typeof value === 'string' && /^(?:\s*[=+@-]|[\t\r])/.test(text)
            ? "'" + text
            : text;
        if (safe.length > 32000)
          throw Error('A protected cell exceeds sheetiX limits. Export JSON or CSV instead.');
        cells[column(columnIndex) + (rowIndex + 2)] = { value: safe };
      }),
    );
    const number = sheets.length + 1;
    sheets.push({
      id: 'inventory-' + number,
      name: 'Inventory ' + number,
      rows: Math.max(1, part.length + 1),
      cols: keys.length,
      cells,
    });
  }
  return { name: tool + ' inventory', sheets };
}
  const api = {
    actions,
    inventory,
    markdown,
    csv,
    workbook,
    apply(tool, id, document, value) {
      const operation = actions(tool).find((candidate) => candidate.id === id);
      if (!operation) throw Error('Unknown tool action.');
      return operation.transform(
        copy(document),
        value ?? operation.input?.value ?? '',
      );
    },
  };
  root.SuiteCapabilities = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
