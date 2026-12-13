/* Portable review artifact. Source content is data, never markup or executable code. */
(function (root) {
  "use strict";
  const escape = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
    );
  function runtime() {
    "use strict";
    const data = JSON.parse(document.getElementById("review-data").textContent);
    const q = (id) => document.getElementById(id);
    const text = (value) =>
      typeof value === "object" && value !== null
        ? JSON.stringify(value)
        : String(value ?? "");
    const searchText = (value) =>
      String(value ?? "").normalize("NFKC").toLocaleLowerCase();
    let page = 0;
    let queryTimer = 0;
    let announcementTimer = 0;
    const size = 100;
    const items = data.items || [];
    const keys = [...new Set(items.flatMap((row) => Object.keys(row)))];

    function download(value, name) {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    q("json").onclick = () => download(data, "review-report.json");
    q("source").hidden = !data.source;
    q("source").onclick = () =>
      download(data.source, data.sourceFilename || "workspace.json");
    q("source").textContent = data.sourceLabel || "Extract workspace backup";
    q("print").onclick = () => window.print();

    for (const [label, value] of data.metrics || []) {
      const metric = document.createElement("p");
      metric.textContent = label + ": " + text(value);
      q("metrics").append(metric);
    }
    for (const note of data.notes || []) {
      const paragraph = document.createElement("p");
      paragraph.textContent = note;
      q("notes").append(paragraph);
    }

    function renderFindings() {
      const list = q("findings");
      list.replaceChildren();
      const severity = q("severity").value;
      for (const finding of data.findings || []) {
        if (severity && finding.severity !== severity) continue;
        const row = document.createElement("li");
        row.textContent =
          finding.severity.toUpperCase() +
          " · " +
          finding.code +
          " · " +
          (finding.path || "Document") +
          " · " +
          finding.message;
        list.append(row);
      }
      if (!list.children.length) {
        const empty = document.createElement("li");
        empty.textContent = "No findings for this filter. Checks are advisory.";
        list.append(empty);
      }
    }
    q("severity").onchange = renderFindings;
    renderFindings();
    const pluralizedCount = (count, noun) =>
      `${count} ${noun}${count === 1 ? "" : "s"}`;

    for (const key of keys) {
      const heading = document.createElement("th");
      heading.scope = "col";
      heading.textContent = key;
      q("head").append(heading);
    }

    function render(print = false) {
      clearTimeout(queryTimer);
      queryTimer = 0;
      q("body").setAttribute("aria-busy", "false");
      const query = searchText(q("query").value.trim());
      const rows = items.filter((row) =>
        searchText(Object.values(row).map(text).join(" ")).includes(query),
      );
      q("body").replaceChildren();
      const visibleRows = print ? rows : rows.slice(page, page + size);
      for (const row of visibleRows) {
        const tableRow = document.createElement("tr");
        for (const key of keys) {
          const cell = document.createElement("td");
          cell.textContent = text(row[key]);
          tableRow.append(cell);
        }
        q("body").append(tableRow);
      }

      const start = rows.length ? Math.min(page + 1, rows.length) : 0;
      const end = Math.min(page + size, rows.length);
      q("count").textContent = print
        ? pluralizedCount(rows.length, "matching item") +
          " of " + pluralizedCount(items.length, "item")
        : "Showing " + start + "–" + end + " of " +
          pluralizedCount(rows.length, "matching item") +
          " (" + pluralizedCount(items.length, "total item") + ")";
      q("prev").disabled = page === 0;
      q("next").disabled = page + size >= rows.length;
    }

    q("query").oninput = () => {
      page = 0;
      clearTimeout(queryTimer);
      clearTimeout(announcementTimer);
      q("body").setAttribute("aria-busy", "true");
      queryTimer = setTimeout(() => {
        queryTimer = 0;
        render();
      }, 120);
      announcementTimer = setTimeout(() => {
        announcementTimer = 0;
        const query = q("query").value.trim();
        q("count-status").textContent =
          `${query ? `Search for “${query}”: ` : "Inventory updated. "}` +
          q("count").textContent + ".";
      }, 550);
    };
    function handoffPageFocus(clicked, opposite) {
      if (!clicked.disabled) return;
      (opposite.disabled ? q("query") : opposite).focus({
        preventScroll: true,
      });
    }
    q("prev").onclick = () => {
      clearTimeout(announcementTimer);
      announcementTimer = 0;
      if (queryTimer) {
        clearTimeout(queryTimer);
        queryTimer = 0;
        render();
      }
      if (q("prev").disabled) {
        announceResults();
        handoffPageFocus(q("prev"), q("next"));
        return;
      }
      page = Math.max(0, page - size);
      render();
      announceResults();
      handoffPageFocus(q("prev"), q("next"));
    };
    q("next").onclick = () => {
      clearTimeout(announcementTimer);
      announcementTimer = 0;
      if (queryTimer) {
        clearTimeout(queryTimer);
        queryTimer = 0;
        render();
      }
      if (q("next").disabled) {
        announceResults();
        handoffPageFocus(q("next"), q("prev"));
        return;
      }
      page += size;
      render();
      announceResults();
      handoffPageFocus(q("next"), q("prev"));
    };
    function announceResults() {
      const query = q("query").value.trim();
      q("count-status").textContent =
        `${query ? `Search for “${query}”: ` : "Inventory updated. "}` +
        q("count").textContent + ".";
    }
    window.addEventListener("beforeprint", () => {
      clearTimeout(announcementTimer);
      announcementTimer = 0;
      render(true);
    });
    window.addEventListener("afterprint", () => render());
    render();
  }
  function html(data) {
    if (
      !data ||
      data.format !== "suite-offline-review/v1" ||
      !Array.isArray(data.items)
    ) {
      throw Error("Provide a review report with inventory items.");
    }
    const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (character) =>
      "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
    );
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-suite-offline-review'; style-src 'nonce-suite-offline-review'; connect-src 'none'; base-uri 'none'; form-action 'none'">
    <title>${escape(data.title)} · review</title>
    <style nonce="suite-offline-review">
      * { box-sizing: border-box; }
      body {
        overflow-wrap: anywhere;
        min-width: 0;
        max-width: 1400px;
        margin: 24px auto;
        padding: 20px;
        background: #fafafa;
        color: #343b43;
        font: 14px/1.6 system-ui, sans-serif;
      }
      h1 { color: #8b1e3f; }
      section {
        min-width: 0;
        max-width: 100%;
        margin: 18px 0;
        padding: 18px;
        border: 1px solid #d9dde1;
        border-radius: 10px;
        background: white;
      }
      button, input, select {
        max-width: 100%;
        margin: 4px;
        padding: 8px;
        border: 1px solid #d9dde1;
        border-radius: 6px;
        background: white;
        color: inherit;
        font: inherit;
      }
      .table { min-width: 0; max-width: 100%; overflow: auto; }
      table { width: 100%; border-collapse: collapse; }
      th, td {
        max-width: 500px;
        padding: 8px;
        border: 1px solid #d9dde1;
        text-align: left;
        vertical-align: top;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      th { background: #f5f6f7; }
      li { margin: 8px 0; }
      .note { color: #626a73; }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }
      #metrics { display: flex; flex-wrap: wrap; gap: 18px; }
      :focus-visible { outline: 2px solid #3f6f98; outline-offset: 2px; }
      @media print {
        .controls { display: none; }
        body { max-width: none; margin: 0; padding: 0; background: white; }
        section { padding: 0; border: 0; break-inside: auto; }
        .table { overflow: visible; }
        thead { display: table-header-group; }
        tr { break-inside: avoid; }
        td { max-width: none; font-size: 10px; }
        h1 { color: black; }
      }
    </style>
  </head>
  <body>
    <h1>${escape(data.title)}</h1>
    <p>${escape(data.tool)} · ${escape(data.createdAt)}</p>
    <p class="note">Offline structural review. Not a rendering-fidelity preview or certification of correctness. Document markup and code are displayed as text and are not executed.</p>
    <div class="controls">
      <button id="json">Download report JSON</button>
      <button id="source" hidden>Extract workspace backup</button>
      <button id="print">Print report</button>
    </div>
    <section>
      <h2>Summary</h2>
      <div id="metrics"></div>
      <div id="notes"></div>
    </section>
    <section>
      <h2>Preflight findings</h2>
      <select id="severity" class="controls" aria-label="Finding severity">
        <option value="">All findings</option>
        <option value="error">Errors</option>
        <option value="warning">Warnings</option>
        <option value="info">Information</option>
      </select>
      <ul id="findings"></ul>
    </section>
    <section>
      <h2>Content inventory</h2>
      <div class="controls">
        <input id="query" type="search" aria-label="Search report content" aria-describedby="count" placeholder="Search inventory">
        <button id="prev">Previous page</button>
        <button id="next">Next page</button>
      </div>
      <p id="count" aria-live="off"></p>
      <p id="count-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
      <div class="table">
        <table>
          <thead><tr id="head"></tr></thead>
          <tbody id="body"></tbody>
        </table>
      </div>
    </section>
    <script id="review-data" type="application/json" nonce="suite-offline-review">${json}</script>
    <script nonce="suite-offline-review">(${runtime.toString()})();</script>
  </body>
</html>`;
  }
  const api = { html };
  root.SuiteOfflineReview = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
