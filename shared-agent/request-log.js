/* Opt-in browser-side agent transport diagnostics. No global fetch interception. */
(function (root) {
  "use strict";

  const sensitive =
    /^(authorization|proxy-authorization|cookie|set-cookie|x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password)$/i;

  function clean(value) {
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          sensitive.test(key) ? "[REDACTED]" : clean(item),
        ]),
      );
    }
    return value;
  }

  function payload(text) {
    try {
      return clean(JSON.parse(text));
    } catch {
      return text;
    }
  }

  class RequestLog {
    constructor({ app = "agent", session = () => null } = {}) {
      this.app = app;
      this.session = session;
      this.enabled = false;
      this.entries = [];
      this.generation = 0;
      this.sequence = 0;
      this.onChange = () => {};
    }

    clear() {
      this.generation++;
      this.entries = [];
      this.onChange();
    }

    snapshot() {
      return JSON.parse(
        JSON.stringify({
          format: "suite-agent-request-response-log/v1",
          app: this.app,
          exportedAt: new Date().toISOString(),
          scope:
            "Agent browser HTTP requests (including individual pages) and opt-in relay-provider exchanges. Credential headers are redacted; arbitrary network calls made by executed programs are not intercepted.",
          entries: this.entries,
        }),
      );
    }

    wrap(transport) {
      return async (url, options = {}, ...extra) => {
        if (!this.enabled) return transport(url, options, ...extra);

        const generation = this.generation;
        const start = Date.now();
        let endpoint;
        try {
          const parsed = new URL(
            String(url),
            root.location?.origin || "http://localhost",
          );
          endpoint = parsed.origin + parsed.pathname;
        } catch {
          endpoint = "unknown";
        }

        let sent = options;
        if (/\/api\/chat$/.test(endpoint) && typeof options.body === "string") {
          try {
            const value = JSON.parse(options.body);
            if (value && typeof value === "object" && !Array.isArray(value)) {
              sent = {
                ...options,
                body: JSON.stringify({ ...value, trace: true }),
              };
            }
          } catch {
            // Preserve a non-JSON request body as is.
          }
        }

        const entry = {
          layer: "browser-http",
          requestHeaders: clean(
            Object.fromEntries(new Headers(sent.headers || {}).entries()),
          ),
          id: ++this.sequence,
          sessionId: this.session(),
          startedAt: new Date(start).toISOString(),
          endpoint,
          method: options.method || "GET",
          request: typeof sent.body === "string" ? payload(sent.body) : null,
          status: "pending",
        };
        this.entries.push(entry);
        this.onChange();

        try {
          const response = await transport(url, sent, ...extra);
          entry.responseHeaders = clean(
            Object.fromEntries(response.headers.entries()),
          );
          entry.httpStatus = response.status;
          try {
            const type = response.headers.get("content-type") || "";
            entry.response =
              /application\/(zip|octet-stream)|^(image|audio|video)\//i.test(
                type,
              )
                ? { omitted: "Binary response body", contentType: type }
                : payload(await response.clone().text());
          } catch (error) {
            entry.captureError =
              error?.message ||
              (error == null
                ? "Response body could not be captured"
                : String(error));
          }
          entry.status = response.ok ? "complete" : "http-error";
          return response;
        } catch (error) {
          entry.status = error.name === "AbortError" ? "cancelled" : "error";
          entry.error = {
            name: error.name || "Error",
            message: error.message || String(error),
          };
          throw error;
        } finally {
          entry.elapsedMs = Date.now() - start;
          entry.finishedAt = new Date().toISOString();
          if (generation === this.generation) this.onChange();
        }
      };
    }

    fetch(...args) {
      return this.wrap(root.fetch.bind(root))(...args);
    }

    mount(parent, prefix = "agent") {
      const panel = document.createElement("details");
      panel.className = "ag-details";

      const summary = document.createElement("summary");
      summary.textContent = "Request / response log";

      const label = document.createElement("label");
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.id = prefix + "-request-log-enabled";
      label.append(
        toggle,
        document.createTextNode(" Record agent requests and responses (optional)"),
      );

      const note = document.createElement("p");
      note.textContent =
        "Off by default. Kept only in this tab until cleared or reloaded. Includes prompts, file contents and tool output; review before sharing. Authorization, cookie and common API-key/token headers are redacted. Turning off stops new captures; pending captures finish.";

      const count = document.createElement("p");
      count.setAttribute("role", "status");

      const download = document.createElement("button");
      download.type = "button";
      download.id = prefix + "-request-log-download";
      download.textContent = "Download request / response log";

      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "Filter HTTP exchanges…";
      search.setAttribute("aria-label", "Filter HTTP exchanges");

      const expanded = new Set();
      const exchanges = document.createElement("div");
      exchanges.id = prefix + "-http-exchanges";

      const updateCount = (matching = null) => {
        count.textContent =
          (this.enabled ? "Recording" : "Recording off") +
          " · " +
          this.entries.length +
          " exchanges · " +
          this.entries.filter((entry) => entry.status === "pending").length +
          " pending" +
          (matching === null
            ? ""
            : " · " + matching + " matching " + (matching === 1 ? "exchange" : "exchanges"));
      };

      const render = () => {
        const focusedEntry = document.activeElement
          ?.closest("details[data-entry-id]")
          ?.dataset.entryId;
        if (!this.entries.length) expanded.clear();
        exchanges.replaceChildren();
        const query = search.value.trim().toLowerCase();
        let shown = 0;

        for (const entry of this.entries) {
          if (query && !JSON.stringify(entry).toLowerCase().includes(query)) {
            continue;
          }
          shown++;

          const detail = document.createElement("details");
          detail.dataset.entryId = String(entry.id);
          const heading = document.createElement("summary");
          heading.textContent =
            "#" +
            entry.id +
            " " +
            entry.method +
            " " +
            entry.endpoint +
            " · " +
            (entry.httpStatus || entry.status) +
            (entry.elapsedMs != null ? " · " + entry.elapsedMs + " ms" : "");
          detail.append(heading);

          detail.ontoggle = () => {
            if (!detail.isConnected) return;
            if (detail.open) expanded.add(entry.id);
            else expanded.delete(entry.id);
            if (!detail.open || detail.children.length > 1) return;

            for (const [title, value] of [
              ["Request headers", entry.requestHeaders],
              ["Request payload", entry.request],
              ["Response headers", entry.responseHeaders],
              ["Response payload (including relay/provider trace)", entry.response],
              ["Transport error", entry.error],
            ]) {
              if (value === undefined) continue;
              const label = document.createElement("strong");
              const pre = document.createElement("pre");
              label.textContent = title;
              pre.textContent =
                typeof value === "string" ? value : JSON.stringify(value, null, 2);
              detail.append(label, pre);
            }
          };
          exchanges.append(detail);
          if (expanded.has(entry.id)) {
            detail.open = true;
            detail.ontoggle();
          }
        }

        updateCount(query ? shown : null);

        if (!shown) {
          const empty = document.createElement("p");
          empty.textContent = query
            ? "No HTTP exchanges match this filter."
            : "No HTTP exchanges captured yet.";
          exchanges.append(empty);
          if (query) {
            const clearFilter = document.createElement("button");
            clearFilter.type = "button";
            clearFilter.textContent = "Clear filter and show all exchanges";
            clearFilter.onclick = () => {
              search.value = "";
              render();
              search.focus();
            };
            exchanges.append(clearFilter);
          }
        }

        if (focusedEntry) {
          const restored = [...exchanges.querySelectorAll("details[data-entry-id]")]
            .find((detail) => detail.dataset.entryId === focusedEntry);
          const target = restored?.querySelector("summary");
          if (target) target.focus({ preventScroll: true });
          else search.focus();
        }
      };

      search.oninput = render;
      panel.addEventListener("toggle", () => {
        if (panel.open) render();
      });

      const clear = document.createElement("button");
      clear.type = "button";
      clear.id = prefix + "-request-log-clear";
      clear.textContent = "Clear log";

      toggle.onchange = () => {
        this.enabled = toggle.checked;
        this.onChange();
      };
      clear.onclick = () => {
        this.clear();
        search.focus();
      };
      download.onclick = () => {
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(this.snapshot(), null, 2)], {
            type: "application/json",
          }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = this.app + "-request-response-log.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      };

      this.onChange = () => {
        updateCount();
        download.disabled = !this.entries.length;
        clear.disabled = !this.entries.length;
        if (panel.open) render();
      };

      panel.append(summary, label, note, count, download, clear, search, exchanges);
      parent.append(panel);
      this.onChange();
      return panel;
    }
  }

  root.SuiteAgentRequestLog = RequestLog;
  if (typeof module === "object" && module.exports) {
    module.exports = { RequestLog, payload };
  }
})(typeof window === "undefined" ? globalThis : window);
