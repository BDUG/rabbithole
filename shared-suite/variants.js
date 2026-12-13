/* Native editable variants; IDs and internal references are remapped on copy. */
(function (root) {
  'use strict';

  const copy = v => JSON.parse(JSON.stringify(v));
  const id = () =>
    'copy-' +
    (root.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
  const op = (id, title, description, transform, input) => ({
    id,
    title,
    description,
    transform,
    input,
  });
  const field = (label, value) => ({
    label,
    value,
    type: 'text',
  });
  function remapDOM(container) {
    const ids = new Map();
    for (const node of container.querySelectorAll('[id]')) {
      if (ids.has(node.id)) {
        throw Error('Resolve duplicate source IDs before copying.');
      }
      ids.set(node.id, id());
    }
    for (const node of container.querySelectorAll('*')) {
      for (const attr of [...node.attributes]) {
        let value = attr.value;
        if (attr.name === 'id') {
          value = ids.get(value);
        } else if (
          ['href', 'xlink:href'].includes(attr.name) &&
          value.startsWith('#') &&
          ids.has(value.slice(1))
        ) {
          value = '#' + ids.get(value.slice(1));
        } else {
          value = value.replace(
            /url\(\s*#([\w:.-]+)\s*\)/g,
            (all, key) =>
              ids.has(key) ? 'url(#' + ids.get(key) + ')' : all,
          );
        }
        if (value !== attr.value) {
          node.setAttribute(attr.name, value);
        }
      }
    }
    return container;
  }
  function subset(list, rootId, parent = 'parent') {
    const selected = new Set([rootId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of list) {
        if (selected.has(item[parent]) && !selected.has(item.id)) {
          selected.add(item.id);
          changed = true;
        }
      }
    }
    return selected;
  }
  function actions(tool) {
    const available = [];
    if (tool === 'graphiX') {
      available.push(
        op(
          "copy-artboard",
          "Create a side-by-side artwork variant",
          "Copy the artwork to the right and expand the SVG viewBox. Remap copied IDs, " +
          "gradient/mask references and internal links; preserve original objects.",
          d => {
            const doc = new DOMParser().parseFromString(d.svg, 'image/svg+xml'),
              svg = doc.documentElement;
            if (doc.querySelector('parsererror')) throw Error('Invalid SVG.');
            const vb = (
              svg.getAttribute('viewBox') ||
              '0 0 ' +
                parseFloat(svg.getAttribute('width')) +
                ' ' +
                parseFloat(svg.getAttribute('height'))
            )
              .split(/[ ,]+/)
              .map(Number);
            if (
              vb.length !== 4 ||
              vb.some(n => !Number.isFinite(n)) ||
              vb[2] <= 0 ||
              vb[3] <= 0 ||
              vb[2] * 2 + 40 > 20000
            ) {
              throw Error('Choose a valid artboard under 9,980 pixels wide.');
            }
            const original = doc.createElementNS(svg.namespaceURI, 'g');
            for (const child of [...svg.children]) if (!['title', 'desc', 'metadata'].includes(child.localName)) original.append(child);
            const defs = doc.createElementNS(svg.namespaceURI, 'defs'),
              clip = doc.createElementNS(svg.namespaceURI, 'clipPath'),
              rect = doc.createElementNS(svg.namespaceURI, 'rect'),
              clipId = id();
            clip.id = clipId;
            for (const [name, value] of [['x', vb[0]], ['y', vb[1]], ['width', vb[2]], ['height', vb[3]]]) rect.setAttribute(name, value);
            rect.setAttribute('fill', '#ffffff');
            rect.setAttribute('stroke', 'none');
            clip.append(rect);
            defs.append(clip);
            original.setAttribute('clip-path', 'url(#' + clipId + ')');
            original.setAttribute('aria-label', 'Original artwork');
            svg.append(defs, original);
            const group = original.cloneNode(true);
            remapDOM(group);
            group.setAttribute('transform', 'translate(' + (vb[2] + 40) + ' 0)');
            group.setAttribute('aria-label', 'Artwork copy');
            svg.append(group);
            svg.setAttribute('viewBox', [vb[0], vb[1], vb[2] * 2 + 40, vb[3]].join(' '));
            if (svg.getAttribute('width') !== '100%') svg.setAttribute('width', vb[2] * 2 + 40);
            d.svg = new XMLSerializer().serializeToString(svg);
            return d;
          },
        ),
      );
    }
    if (tool === 'textiX') {
      available.push(
        op(
          "copy-section",
          "Duplicate a document section",
          "Copy the first heading section, or the exact heading text you enter, through " +
          "the next peer/ancestor heading. Copy IDs and internal anchors get new IDs.",
          (d, v) => {
            const doc = new DOMParser().parseFromString(d.html, 'text/html'),
              headings = [...doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6')],
              heading = v.trim() ? headings.find(h => h.textContent.trim() === v.trim()) : headings[0];
            if (!heading) throw Error('Choose an existing heading.');
            if (heading.parentElement !== doc.body) throw Error('Choose a top-level heading section.');
            const level = Number(heading.tagName[1]),
              group = doc.createElement('div');
            let node = heading;
            while (node) {
              if (node !== heading && node.nodeType === 1 && /^H[1-6]$/.test(node.nodeName) && Number(node.nodeName[1]) <= level) break;
              group.append(node.cloneNode(true));
              node = node.nextSibling;
            }
            remapDOM(group);
            while (group.firstChild) doc.body.append(group.firstChild);
            d.html = doc.body.innerHTML;
            return d;
          },
          field('Heading text (empty uses the first)', ''),
        ),
      );
    }
    if (tool === 'sheetiX') {
      available.push(
        op(
          "transpose-range",
          "Transpose a spreadsheet range",
          "Copy a rectangle transposed at its top-left cell. Relative formula references " +
          "shift with each copied cell; styles and absolute anchors survive. Destination " +
          "cells are replaced.",
          (d, v) => {
            const m = /^(.+)!([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(v.trim());
            if (!m) throw Error('Use Sheet1!A1:C3.');
            const s = d.sheets.find(s => s.name === m[1]),
              col = t => [...t.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
            if (!s) throw Error('Choose an existing sheet.');
            Object.assign(s, root.SheetixFill.transpose(s, {
              r: Number(m[3]) - 1,
              c: col(m[2]),
              endR: Number(m[5]) - 1,
              endC: col(m[4])
            }));
            return d;
          },
          field('Sheet and range', 'Sheet1!A1:C3'),
        ),
      );
    }
    if (tool === 'codeiX') {
      available.push(
        op(
          "copy-project-tree",
          "Copy project files into a variant folder",
          "Copy the current text-file tree under a new relative folder. Preserve source " +
          "text and relative structure; absolute paths/imports are not rewritten.",
          (d, v) => {
            const folder = v.trim();
            if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(folder)) {
              throw Error('Use a relative folder made of letters, numbers, underscores or hyphens.');
            }
            const prefix = folder + '/';
            if (
              d.files.some(
                f =>
                  f.path.startsWith(prefix) ||
                  f.path === folder ||
                  folder.startsWith(f.path + '/'),
              )
            ) {
              throw Error('Choose an unused variant folder.');
            }
            d.files.push(...d.files.map(f => ({
              ...f,
              path: prefix + f.path
            })));
            return d;
          },
          field('Variant folder', 'variant'),
        ),
      );
    }
    if (tool === 'codeiX') {
      available.push(
        op(
          "copy-instances",
          "Duplicate component instances and their connections",
          "Copy all component instances with new IDs and duplicate only connections " +
          "whose endpoints are both copied. Existing instances and relationships remain " +
          "intact.",
          d => {
            const model = d.instanceModel;
            if (!model || !Array.isArray(model.instances)) throw Error('Create a component instance model first.');
            const originals = model.instances,
              ids = new Map(originals.map(instance => [instance.id, id()])),
              copies = originals.map(instance => ({
                ...copy(instance),
                id: ids.get(instance.id),
                name: instance.name ? instance.name + ' copy' : instance.name
              }));
            model.instances.push(...copies);
            if (!Array.isArray(model.connections)) model.connections = [];
            const connections = model.connections.filter(edge => ids.has(edge.source?.instanceId) && ids.has(edge.target?.instanceId)).map(edge => ({
              ...copy(edge),
              id: id(),
              source: {
                ...copy(edge.source),
                instanceId: ids.get(edge.source.instanceId)
              },
              target: {
                ...copy(edge.target),
                instanceId: ids.get(edge.target.instanceId)
              }
            }));
            model.connections.push(...connections);
            return d;
          },
        ),
      );
    }
    if (tool === 'codeiX') {
      available.push(
        op(
          "copy-screen",
          "Duplicate a visual screen and its local flows",
          "Copy a screen, its controls and flows triggered by those controls with new " +
          "IDs. Remap copied parent, trigger and screen-step references; shared " +
          "application state is unchanged.",
          (d, v) => {
            const designer = d.designer;
            if (!designer || !Array.isArray(designer.screens) || !designer.screens.length) throw Error('Create a visual screen first.');
            const source = designer.screens.find(screen => screen.id === v.trim()) || designer.screens[0],
              screen = {
                ...copy(source),
                id: id(),
                name: (source.name || 'Screen') + ' copy'
              },
              nodes = Array.isArray(designer.nodes) ? designer.nodes : [],
              localNodes = nodes.filter(node => node.screen === source.id),
              nodeIds = new Map(localNodes.map(node => [node.id, id()])),
              copies = localNodes.map(node => ({
                ...copy(node),
                id: nodeIds.get(node.id),
                screen: screen.id,
                parent: nodeIds.get(node.parent) || node.parent || ''
              }));
            designer.screens.push(screen);
            nodes.push(...copies);
            designer.nodes = nodes;
            const flows = Array.isArray(designer.flows) ? designer.flows : [],
              localFlows = flows.filter(flow => nodeIds.has(flow.trigger?.nodeId)).map(flow => ({
                ...copy(flow),
                id: id(),
                name: (flow.name || 'Flow') + ' copy',
                trigger: flow.trigger ? {
                  ...copy(flow.trigger),
                  nodeId: nodeIds.get(flow.trigger.nodeId) || flow.trigger.nodeId
                } : flow.trigger,
                steps: (flow.steps || []).map(step => ({
                  ...copy(step),
                  id: id(),
                  nodeId: nodeIds.get(step.nodeId) || step.nodeId,
                  value: step.type === 'screen' && step.value === source.id ? screen.id : step.value,
                  screenId: step.screenId === source.id ? screen.id : step.screenId
                }))
              }));
            flows.push(...localFlows);
            designer.flows = flows;
            return d;
          },
          field('Screen ID (empty copies the first)', ''),
        ),
      );
    }
    if (tool === 'automatextiX') {
      available.push(
        op(
          "copy-workflow-branch",
          "Copy workflow steps as an inactive branch",
          "Copy all non-trigger nodes and their internal edges below the original graph. " +
          "Do not copy manual-trigger connections; connect the new branch explicitly " +
          "before running it.",
          d => {
            const nodes = d.nodes.filter(n => n.type !== 'trigger'),
              ids = new Map(nodes.map(n => [n.id, id()])),
              offset = d.nodes.length ? Math.max(...d.nodes.map(n => n.y)) - Math.min(...d.nodes.map(n => n.y)) + 220 : 220;
            d.nodes.push(...nodes.map(n => ({
              ...copy(n),
              id: ids.get(n.id),
              name: n.name + ' copy',
              y: n.y + offset
            })));
            d.edges.push(...d.edges.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({
              ...e,
              id: id(),
              source: ids.get(e.source),
              target: ids.get(e.target)
            })));
            return d;
          },
        ),
      );
    }
    if (tool === 'reportiX') {
      available.push(
        op(
          "follow-up-brief",
          "Build a follow-up research checklist",
          "Append/update a checklist using the current query, selected source titles and " +
          "existing report limitations. Preserve collected evidence; no new research or " +
          "claims are generated.",
          d => {
            const marker = '\n\n--- Follow-up research checklist ---\n',
              base = d.brief.split(marker)[0],
              selected = d.library.filter(s => d.selectedIds.includes(s.id)),
              lines = [
                'Review question: ' + (d.query || '(set a question)'),
                ...selected.map(
                  s => '[ ] Reassess ' + s.id + ': ' + (s.title || s.url),
                ),
                ...(d.report?.limitations || []).map(
                  s => '[ ] Address reported limitation: ' + s,
                ),
              ];
            if (!selected.length) lines.push('[ ] Collect and select evidence sources.');
            const brief = base + marker + lines.join('\n');
            if (brief.length > 3000) throw Error('The follow-up brief exceeds 3,000 characters. Shorten the brief or selection first.');
            d.brief = brief;
            return d;
          },
        ),
      );
    }
    if (tool === 'presentiX') {
      available.push(
        op(
          "copy-slide",
          "Duplicate an editable slide",
          "Copy the slide number you enter, with new slide/object IDs and preserved " +
          "notes, images and typography.",
          (d, v) => {
            const index = Number(v) - 1;
            if (!Number.isInteger(index) || index < 0 || index >= d.slides.length) throw Error('Choose an existing slide number.');
            const s = copy(d.slides[index]);
            s.id = id();
            s.title += ' copy';
            s.elements = s.elements.map(e => ({
              ...e,
              id: id()
            }));
            d.slides.splice(index + 1, 0, s);
            return d;
          },
          field('Slide number', '1'),
        ),
      );
    }
    if (tool === 'sketchiX') {
      available.push(
        op(
          "copy-diagram",
          "Duplicate diagram objects and connections",
          "Copy nodes and edges with an offset and new IDs. Copied connectors attach to " +
          "copied nodes; free-floating connection points also move.",
          d => {
            const ids = new Map(d.nodes.map(n => [n.id, id()]));
            d.nodes.push(...d.nodes.map(n => ({
              ...copy(n),
              id: ids.get(n.id),
              x: n.x + 60,
              y: n.y + 60
            })));
            d.edges.push(...d.edges.map(e => ({
              ...copy(e),
              id: id(),
              source: ids.get(e.source) || null,
              target: ids.get(e.target) || null,
              points: e.points.map(p => ({
                x: p.x + 60,
                y: p.y + 60
              }))
            })));
            return d;
          },
        ),
      );
    }
    if (tool.startsWith('sketchiX ')) {
      available.push(
        op(
          "copy-artwork",
          "Duplicate editable artwork",
          "Copy every artwork element with new IDs and a 20-pixel offset. Preserve all " +
          "control points, styles, text and curve types.",
          d => {
            d.elements.push(...d.elements.map(e => ({
              ...copy(e),
              id: id(),
              points: e.points.map(p => ({
                x: p.x + 20,
                y: p.y + 20
              }))
            })));
            return d;
          },
        ),
      );
    }
    if (tool === 'mindiX') {
      available.push(
        op(
          "copy-topic-branch",
          "Duplicate a mind-map branch",
          "Copy a branch and its descendants with new IDs. Copy internal relationships; " +
          "external cross-links remain on the original. Recalculate the map layout.",
          (d, v) => {
            const rootTopic = d.nodes.find(n => n.parent === null),
              branch = v.trim() ? d.nodes.find(n => n.id === v.trim()) : d.nodes.find(n => n.parent === rootTopic.id);
            if (!branch || branch.parent === null) throw Error('Choose a non-root topic ID.');
            const selected = subset(d.nodes, branch.id),
              nodes = d.nodes.filter(n => selected.has(n.id)),
              ids = new Map(nodes.map(n => [n.id, id()]));
            d.nodes.push(...nodes.map(n => ({
              ...copy(n),
              id: ids.get(n.id),
              parent: ids.get(n.parent) || n.parent,
              text: n.id === branch.id ? n.text + ' copy' : n.text
            })));
            d.relationships.push(...d.relationships.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({
              ...copy(e),
              id: id(),
              source: ids.get(e.source),
              target: ids.get(e.target)
            })));
            return root.Mindix.layout(d);
          },
          field('Topic ID (empty uses first branch)', ''),
        ),
      );
    }
    if (tool === 'projectiX') {
      available.push(
        op(
          "copy-project-phase",
          "Duplicate a project phase or task",
          "Copy a phase/task subtree with new IDs. Internal dependencies target copied " +
          "tasks; outside predecessor constraints remain linked to the existing project.",
          (d, v) => {
            const branch = v.trim() ? d.tasks.find(t => t.id === v.trim()) : d.tasks.find(t => t.summary) || d.tasks[0];
            if (!branch) throw Error('Choose an existing task/phase ID.');
            const selected = subset(d.tasks, branch.id),
              nodes = d.tasks.filter(n => selected.has(n.id)),
              ids = new Map(nodes.map(n => [n.id, id()]));
            d.tasks.push(...nodes.map(n => ({
              ...copy(n),
              id: ids.get(n.id),
              parent: ids.get(n.parent) || n.parent,
              name: n.id === branch.id ? n.name + ' copy' : n.name,
              predecessors: n.predecessors.map(p => ({
                ...p,
                id: ids.get(p.id) || p.id
              }))
            })));
            return d;
          },
          field('Task/phase ID (empty uses first phase)', ''),
        ),
      );
    }
    if (tool === 'vidiX') {
      available.push(
        op(
          "repeat-sequence",
          "Repeat the video sequence",
          "Repeat the entire timeline while reusing imported media. Preserve clip-local " +
          "drawings, trim, speed, envelopes and layer order. Native duration/layer " +
          "limits still apply.",
          (d, v) => {
            const count = Number(v);
            if (!Number.isInteger(count) || count < 2 || count > 10) throw Error('Use 2–10 total repetitions.');
            const p = d.project,
              duration = p.duration,
              clips = copy(p.clips);
            if (duration * count > 120) throw Error('The repeated sequence exceeds 120 seconds.');
            for (let i = 1; i < count; i++) p.clips.push(...clips.map(c => ({
              ...copy(c),
              id: id(),
              start: c.start + i * duration
            })));
            p.duration *= count;
            return d;
          },
          field('Total repetitions', '2'),
        ),
      );
    }
    return available;
  }
  const api = {
    actions,
    subset,
    remapDOM
  };
  root.SuiteVariants = api;
  if (typeof module === 'object') module.exports = api;
  if (root.SuiteCapabilities) {
    const before = root.SuiteCapabilities.actions,
      apply = root.SuiteCapabilities.apply;
    root.SuiteCapabilities.actions = tool => before(tool).concat(actions(tool));
    root.SuiteCapabilities.apply = (tool, key, doc, value) => {
      const action = actions(tool).find(a => a.id === key);
      return action
        ? action.transform(copy(doc), value ?? action.input?.value ?? '')
        : apply(tool, key, doc, value);
    };
  }
})(globalThis);
