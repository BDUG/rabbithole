/* Read-only, tool-specific document measurements. No provider calls or execution. */
(function () {
  "use strict";

  const words = (text) =>
    String(text || "")
      .trim()
      .split(/\s+/u)
      .filter(Boolean).length;
  const lines = (text) => String(text || "").split("\n").length;

  function inspect(tool, doc) {
    const metrics = [];
    const notes = [];

    if (tool === "mergiX") {
      metrics.push(
        ["Left files", doc.sides.left.length],
        ["Right files", doc.sides.right.length],
        ["Base files", doc.sides.base.length],
        ["Stored results", doc.results.length],
        [
          "Results needing review",
          doc.results.filter((result) => !result.resolved || !result.accepted).length,
        ],
      );
      notes.push(
        "Inputs are immutable snapshots. Byte equality, line merge results and AI analyses do not establish semantic correctness; review before exporting.",
      );
    } else if (tool === "graphiX") {
      const svg = new DOMParser().parseFromString(doc.svg, "image/svg+xml");
      metrics.push(
        ["Vector elements", svg.querySelectorAll("*").length],
        ["Groups", svg.querySelectorAll("g").length],
        ["Paths", svg.querySelectorAll("path").length],
        ["Text objects", svg.querySelectorAll("text").length],
        ["Reusable references", svg.querySelectorAll("use").length],
      );
    } else if (tool === "textiX") {
      const html = new DOMParser().parseFromString(doc.html, "text/html");
      const text = html.body.textContent;
      const wordCount = words(text);
      metrics.push(
        ["Words", wordCount],
        ["Headings", html.querySelectorAll("h1,h2,h3,h4,h5,h6").length],
        ["Tables", html.querySelectorAll("table").length],
        ["Images", html.querySelectorAll("img").length],
        ["Links", html.querySelectorAll("a").length],
        ["Reading minutes", Math.max(1, Math.ceil(wordCount / 220))],
      );
      notes.push(
        "Word/Markdown interchange can change layout and styles; keep an HTML or workspace backup for editing.",
      );
    } else if (tool === "sheetiX") {
      const cells = doc.sheets.flatMap((sheet) => Object.values(sheet.cells));
      metrics.push(
        ["Sheets", doc.sheets.length],
        ["Stored cells", cells.length],
        ["Formulas", cells.filter((cell) => cell.value.startsWith("=")).length],
        [
          "Styled cells",
          cells.filter((cell) => cell.style && Object.keys(cell.style).length).length,
        ],
      );
      notes.push(
        "Formula counts use raw values. This report does not calculate results; use the spreadsheet for formula evaluation.",
      );
    } else if (tool === "codeiX") {
      metrics.push(
        ["Project files", doc.files.length],
        ["Source lines", doc.files.reduce((total, file) => total + lines(file.content), 0)],
        [
          "TODO / FIXME markers",
          doc.files.reduce(
            (total, file) =>
              total + (file.content.match(/\b(?:TODO|FIXME)\b/g) || []).length,
            0,
          ),
        ],
        [
          "Text bytes",
          doc.files.reduce(
            (total, file) =>
              total + new TextEncoder().encode(file.content).length,
            0,
          ),
        ],
      );
      notes.push(
        "Recovery restores disconnect the linked OS workspace, as native project import does. Reconnect deliberately before writing files back. No code is run by inspection.",
      );
    } else if (tool === "automatextiX") {
      metrics.push(
        ["Steps", doc.nodes.length],
        ["Edges", doc.edges.length],
        ["AI steps", doc.nodes.filter((node) => node.type === "ai").length],
        [
          "Web steps",
          doc.nodes.filter((node) => ["web", "http"].includes(node.type)).length,
        ],
        ["Command steps", doc.nodes.filter((node) => node.type === "command").length],
      );
      notes.push(
        "Inspection, replacement and restoration do not execute this workflow or its external calls.",
      );
    } else if (tool === "reportiX") {
      metrics.push(
        ["Collected sources", doc.library.length],
        ["Selected sources", doc.selectedIds.length],
        ["Report evidence sources", doc.reportSources.length],
        ["Has report", doc.report ? "Yes" : "No"],
        ["Research question words", words(doc.query)],
      );
      notes.push(
        "The complete research library is preserved in recovery points. Bulk text replacement excludes collected evidence and source metadata. Validate factual statements against the supplied evidence.",
      );
    } else if (tool === "presentiX") {
      const elements = doc.slides.flatMap((slide) => slide.elements);
      metrics.push(
        ["Slides", doc.slides.length],
        ["Objects", elements.length],
        ["Image objects", elements.filter((element) => element.type === "image").length],
        ["Slides with notes", doc.slides.filter((slide) => slide.notes.trim()).length],
        [
          "Text words",
          words(
            elements
              .filter((element) => element.type === "text")
              .map((element) => element.text)
              .join(" "),
          ),
        ],
      );
    } else if (tool === "sketchiX") {
      metrics.push(
        ["Diagram nodes", doc.nodes.length],
        ["Connections", doc.edges.length],
        ["UML objects", doc.nodes.filter((node) => node.shape.startsWith("uml")).length],
        ["Image nodes", doc.nodes.filter((node) => node.shape === "image").length],
      );
    } else if (tool.startsWith("sketchiX ")) {
      const objects = doc.objects || doc.elements || [];
      metrics.push(
        ["Artwork objects", objects.length],
        ["Canvas width", doc.width],
        ["Canvas height", doc.height],
      );
      notes.push(
        "Use the artwork editor to inspect control points, stroke properties and shape-library compatibility.",
      );
    } else if (tool === "mindiX") {
      metrics.push(
        ["Topics", doc.nodes.length],
        [
          "Top-level branches",
          doc.nodes.filter(
            (node) => doc.nodes.find((parent) => parent.id === node.parent)?.parent === null,
          ).length,
        ],
        ["Relationships", doc.relationships.length],
        ["Image topics", doc.nodes.filter((node) => node.image).length],
        ["Assigned topics", doc.nodes.filter((node) => node.owner).length],
        ["Dated topics", doc.nodes.filter((node) => node.dueDate).length],
      );
    } else if (tool === "projectiX") {
      const plan = Projectix.schedule(doc);
      const rows = [...plan.rows.values()];
      metrics.push(
        ["Tasks", doc.tasks.length],
        ["Milestones", doc.tasks.filter((task) => !task.summary && task.duration === 0).length],
        [
          "Dependencies",
          doc.tasks.reduce((total, task) => total + task.predecessors.length, 0),
        ],
        ["Critical leaf tasks", rows.filter((row) => !row.summary && row.critical).length],
        ["Calculated finish", plan.finishDate],
      );
      notes.push(
        "The scheduler uses working days and its configured calendar assumptions; it does not verify resource availability or perform resource leveling.",
      );
    } else if (tool === "vidiX") {
      const project = doc.project;
      const frames = Math.ceil(project.duration * project.fps);
      metrics.push(
        ["Layers", project.clips.length],
        ["Media assets", doc.assets.length],
        ["Duration (seconds)", project.duration],
        ["Frames / second", project.fps],
        ["GIF output frames", frames],
        ["Resolution", project.width + " × " + project.height],
      );
      if (frames > 300)
        notes.push("GIF export exceeds 300 frames. Reduce duration or frame rate before exporting.");
      notes.push(
        "Video export is silent. SVG export uses posters for video/GIF sources. MP4 recording depends on browser codec support.",
      );
    }

    return { tool, generatedAt: new Date().toISOString(), metrics, notes };
  }

  window.SuiteWorkspaceInsights = { inspect };
})();
