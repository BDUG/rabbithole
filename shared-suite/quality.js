/* Advisory read-only checks. No code execution, network access or document edits. */
(function (root) {
  "use strict";

  const list = (value) => (Array.isArray(value) ? value : []);
  const blank = (value) => !String(value ?? "").trim();

  function report(tool, document, { structuralError = null } = {}) {
    const findings = [];
    const add = (severity, code, path, message) =>
      findings.push({ severity, code, path, message });

    if (structuralError)
      add("error", "native-validation", "", String(structuralError));

    if (!structuralError) {
      if (blank(document.name || document.project?.name || document.metamodel?.name))
        add("info", "document-name", "name", "Consider a descriptive document name.");

      const artwork = (items, path, width, height) =>
        list(items).forEach((element, index) => {
          const itemPath = `${path}.${index}`;
          if (element.hidden)
            add(
              "info",
              "hidden-object",
              itemPath,
              "Hidden object: verify whether it belongs in the export.",
            );
          if (element.type === "text" && blank(element.text))
            add("warning", "empty-text", itemPath, "Text object has no content.");

          const itemWidth = element.width ?? element.w;
          const itemHeight = element.height ?? element.h;
          if (
            [element.x, element.y, itemWidth, itemHeight, width, height].every(
              Number.isFinite,
            ) &&
            (element.x + itemWidth <= 0 ||
              element.y + itemHeight <= 0 ||
              element.x >= width ||
              element.y >= height)
          )
            add(
              "warning",
              "off-canvas",
              itemPath,
              "Object lies entirely outside the unrotated canvas bounds; rotation is not evaluated.",
            );
        });

      const markup = (source, isSvg = false) => {
        if (!root.DOMParser) {
          add(
            "info",
            "markup-not-inspected",
            "",
            "Markup checks require a browser DOM parser.",
          );
          return;
        }

        const parsed = new root.DOMParser().parseFromString(
          source || "",
          isSvg ? "image/svg+xml" : "text/html",
        );
        if (parsed.querySelector("parsererror")) {
          add("error", "invalid-markup", "", "Markup could not be parsed.");
          return;
        }

        if (isSvg) {
          if (
            !parsed.querySelector("title") &&
            !parsed.documentElement.getAttribute("aria-label")
          )
            add(
              "warning",
              "artwork-description",
              "svg",
              "Add an accessible artwork title or label.",
            );
          return;
        }

        [...parsed.querySelectorAll("img")].forEach((image, index) => {
          if (!image.hasAttribute("alt"))
            add(
              "warning",
              "image-alt",
              `html.img.${index}`,
              "Image lacks an alt attribute; use empty alt for decorative images.",
            );
        });
        [...parsed.querySelectorAll('a[href^="#"]')].forEach((anchor, index) => {
          const id = anchor.getAttribute("href").slice(1);
          if (id && !parsed.getElementById(id))
            add(
              "warning",
              "missing-anchor",
              `html.a.${index}`,
              `Internal link target is missing: ${id}`,
            );
        });
      };

      if (tool === "mergiX") {
        list(document.results).forEach((result, index) => {
          if (!result.resolved)
            add(
              "warning",
              "unresolved-merge",
              `results.${index}`,
              `${result.path}: merge is unresolved.`,
            );
          else if (!result.accepted)
            add(
              "warning",
              "unreviewed-merge",
              `results.${index}`,
              `${result.path}: review the merge result before exporting.`,
            );
        });
        add(
          "info",
          "merge-reference-only",
          "",
          "Exact diffs and AI analysis do not certify semantics or tests. Review selected output files and explicit deletions.",
        );
      } else if (tool === "graphiX") {
        markup(document.svg, true);
      } else if (tool === "textiX") {
        markup(document.html);
      } else if (tool === "sheetiX") {
        list(document.sheets).forEach((sheet, sheetIndex) => {
          Object.entries(sheet.cells || {}).forEach(([cell, value]) => {
            if (
              /^=/.test(value.value || "") &&
              /#(?:REF!|DIV\/0!|VALUE!|NAME\?|N\/A)/.test(value.value)
            )
              add(
                "warning",
                "formula-error-token",
                `sheets.${sheetIndex}.cells.${cell}`,
                "Formula contains an error token; inspect it in the spreadsheet.",
              );
          });
        });
        add(
          "info",
          "formulas-not-evaluated",
          "sheets",
          "Use spreadsheet calculation to verify formula results.",
        );
      } else if (tool === "codeiX") {
        list(document.files).forEach((file, index) => {
          if (blank(file.content))
            add("info", "empty-file", `files.${index}`, `File is empty: ${file.path}`);
          if (/\b(TODO|FIXME)\b/.test(file.content || ""))
            add(
              "info",
              "unfinished-marker",
              `files.${index}`,
              `File contains TODO/FIXME markers: ${file.path}`,
            );
        });
      } else if (tool === "automatextiX") {
        if (list(document.nodes).length > 1)
          list(document.nodes).forEach((node, index) => {
            if (
              !list(document.edges).some(
                (edge) => edge.source === node.id || edge.target === node.id,
              )
            )
              add(
                "warning",
                "isolated-step",
                `nodes.${index}`,
                "Workflow step has no incoming or outgoing edge.",
              );
          });
        add(
          "info",
          "workflow-not-executed",
          "nodes",
          "Check credentials, inputs and side effects before explicitly running this workflow.",
        );
      } else if (tool === "reportiX") {
        if (document.report && !list(document.selectedIds).length)
          add(
            "warning",
            "report-no-selected-sources",
            "selectedIds",
            "The report has no currently selected research sources.",
          );
        add(
          "info",
          "evidence-review",
          "report",
          "Review factual claims and source citations; preflight does not verify factual accuracy.",
        );
      } else if (tool === "presentiX") {
        list(document.slides).forEach((slide, index) => {
          if (!list(slide.elements).length)
            add("warning", "empty-slide", `slides.${index}`, "Slide contains no objects.");
          if (blank(slide.notes))
            add(
              "info",
              "speaker-notes",
              `slides.${index}.notes`,
              "Slide has no speaker notes.",
            );
          artwork(slide.elements, `slides.${index}.elements`, document.width, document.height);
        });
      } else if (tool === "sketchiX") {
        if (list(document.nodes).length > 1)
          list(document.nodes).forEach((node, index) => {
            if (
              !list(document.edges).some(
                (edge) => edge.source === node.id || edge.target === node.id,
              )
            )
              add(
                "info",
                "isolated-node",
                `nodes.${index}`,
                "Node has no connections; confirm this is intentional.",
              );
          });
      } else if (tool.startsWith("sketchiX ")) {
        artwork(document.elements, "elements", document.width, document.height);
      } else if (tool === "mindiX") {
        list(document.nodes).forEach((node, index) => {
          if (blank(node.text))
            add("warning", "empty-topic", `nodes.${index}`, "Topic has no visible text.");
        });
      } else if (tool === "projectiX") {
        list(document.tasks).forEach((task, index) => {
          if (!task.summary && blank(task.resource))
            add(
              "info",
              "unassigned-task",
              `tasks.${index}`,
              "Leaf task has no assigned resource.",
            );
        });
      } else if (tool === "vidiX") {
        const project = document.project || {};
        if (project.duration * project.fps > 300)
          add(
            "warning",
            "gif-frame-budget",
            "project",
            "The GIF frame count exceeds the documented 300-frame export budget.",
          );
        list(project.clips).forEach((clip, index) => {
          if (
            clip.assetId &&
            !list(document.assets).some((asset) => asset.id === clip.assetId)
          )
            add(
              "error",
              "missing-media",
              `project.clips.${index}`,
              "Referenced media asset is unavailable.",
            );
        });
        add(
          "info",
          "video-audio",
          "project",
          "Current video export is silent; verify target format and browser codec support.",
        );
      } else if (tool === "photiX") {
        list(document.operations).forEach((operation, index) => {
          if (operation.type === "text" && blank(operation.text))
            add(
              "warning",
              "empty-caption",
              `operations.${index}`,
              "Text operation has no caption.",
            );
        });
      } else if (tool === "designiX") {
        list(document.pages).forEach((page, index) => {
          if (!list(page.elements).length)
            add(
              "warning",
              "empty-design-page",
              `pages.${index}`,
              "Design page is empty.",
            );
          artwork(page.elements, `pages.${index}.elements`, document.width, document.height);
        });
      } else if (tool === "colabriX") {
        list(document.comments).forEach((comment, index) => {
          if (!comment.resolved)
            add(
              "info",
              "unresolved-comment",
              `comments.${index}`,
              "Board comment is unresolved.",
            );
        });
      }
    }

    const counts = Object.fromEntries(
      ["error", "warning", "info"].map((severity) => [
        severity,
        findings.filter((finding) => finding.severity === severity).length,
      ]),
    );
    return {
      format: "suite-quality-report/v1",
      tool,
      createdAt: new Date().toISOString(),
      counts,
      findings,
      limitations:
        "Advisory static checks, not semantic correctness, accessibility certification, format fidelity or execution testing.",
    };
  }

  const api = { report };
  root.SuiteQuality = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
