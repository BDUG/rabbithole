/* Flattened previews from official native exports/current raster canvases. */
(function (root) {
  "use strict";

  const maxDimension = 1600;

  function raster(canvas, scope) {
    const width = canvas.width;
    const height = canvas.height;
    if (!width || !height) throw Error("No rendered preview is available.");

    const scale = Math.min(1, maxDimension / width, maxDimension / height);
    const output = document.createElement("canvas");
    output.width = Math.max(1, Math.round(width * scale));
    output.height = Math.max(1, Math.round(height * scale));

    const context = output.getContext("2d");
    if (!context) throw Error("Image preview is unavailable in this browser.");
    context.drawImage(canvas, 0, 0, output.width, output.height);

    return {
      format: "suite-raster-preview/v1",
      mime: "image/png",
      src: output.toDataURL("image/png"),
      width: output.width,
      height: output.height,
      originalWidth: width,
      originalHeight: height,
      scope,
    };
  }

  function sanitizeSvg(source) {
    let normalizedStyles = 0;
    const doc = new DOMParser().parseFromString(source, "image/svg+xml");
    if (doc.querySelector("parsererror")) throw Error("SVG preview is invalid.");

    for (const node of [...doc.querySelectorAll("*")]) {
      if (["script", "foreignObject", "style"].includes(node.localName)) {
        if (node.localName === "style") normalizedStyles++;
        node.remove();
        continue;
      }

      for (const attribute of [...node.attributes]) {
        if (attribute.name === "style") {
          normalizedStyles++;
          node.removeAttribute("style");
          continue;
        }
        if (/^on/i.test(attribute.name)) node.removeAttribute(attribute.name);

        if (
          ["href", "xlink:href", "src"].includes(attribute.name) &&
          attribute.value &&
          !attribute.value.startsWith("#") &&
          !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(attribute.value)
        ) {
          throw Error("Visual preview omitted because it contains an external or unsupported resource.");
        }

        for (const match of attribute.value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
          if (!match[2].startsWith("#")) {
            throw Error("External SVG resources cannot be captured.");
          }
        }
      }
    }

    return { doc, normalizedStyles };
  }

  function svgDimensions(svg) {
    const viewBox = (svg.getAttribute("viewBox") || "")
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const width = viewBox.length === 4 && viewBox[2] > 0
      ? viewBox[2]
      : parseFloat(svg.getAttribute("width")) || 800;
    const height = viewBox.length === 4 && viewBox[3] > 0
      ? viewBox[3]
      : parseFloat(svg.getAttribute("height")) || 600;
    return { width, height };
  }

  function decodeSvg(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const timer = setTimeout(() => {
        image.src = "";
        reject(Error("Visual preview decode timed out."));
      }, 15000);

      image.onload = () => {
        clearTimeout(timer);
        resolve(image);
      };
      image.onerror = () => {
        clearTimeout(timer);
        reject(Error("Visual preview could not be decoded."));
      };
      image.src = url;
    });
  }

  async function svgRaster(source, scope) {
    const { doc, normalizedStyles } = sanitizeSvg(source);
    const svg = doc.documentElement;
    const { width, height } = svgDimensions(svg);
    const scale = Math.min(1, maxDimension / width, maxDimension / height);
    svg.setAttribute("width", Math.max(1, Math.round(width * scale)));
    svg.setAttribute("height", Math.max(1, Math.round(height * scale)));

    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(svg)], {
        type: "image/svg+xml",
      }),
    );
    try {
      const image = await decodeSvg(url);
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw Error("Image preview is unavailable in this browser.");
      context.drawImage(image, 0, 0);

      const previewScope = normalizedStyles
        ? scope + "; embedded CSS omitted for safe preview"
        : scope;
      return {
        ...raster(canvas, previewScope),
        originalWidth: width,
        originalHeight: height,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function capture(tool, doc) {
    if (tool === "formiX" && root.FormixRender) {
      const formula = doc.formulas.find((item) => item.id === doc.activeId);
      if (formula) {
        const svg = await root.FormixRender.svg(formula, doc.settings);
        return svgRaster(new XMLSerializer().serializeToString(svg), "Selected formula, flattened");
      }
    }
    if (tool === "photiX") {
      return raster(document.querySelector("#image"), "Edited image, flattened");
    }
    if (tool === "vidiX") {
      return raster(document.querySelector("#canvas"), "Current video preview frame only, without audio");
    }
    if (tool === "graphiX") return svgRaster(doc.svg, "SVG artwork, flattened");
    if (tool === "sketchiX" && root.SketchixIO) {
      const svg = await root.SketchixIO.exportFile("svg", doc);
      return svgRaster(svg, "Diagram, flattened");
    }
    if (tool === "mindiX" && root.Mindix && root.SketchixIO) {
      const diagram = root.Mindix.diagram(doc, "all", null, "svg");
      const svg = await root.SketchixIO.exportFile("svg", diagram);
      return svgRaster(svg, "Complete mind map, flattened");
    }
    if (tool === "designiX" && root.DesignixRender) {
      return svgRaster(root.DesignixRender.svg(doc, 0), "First design page, flattened");
    }
    if (tool === "colabriX" && root.ColabrixRender) {
      return svgRaster(root.ColabrixRender.svg(doc), "Board content, flattened");
    }
    if (tool === "cncfiX" && root.CncfixRender) {
      return svgRaster(root.CncfixRender.renderSvg(doc), "CNCF landscape diagram, flattened");
    }
    return null;
  }

  root.SuiteContentHubVisual = { capture };
})(window);
