/* Origin-local project app packages. Standard SuiteApps are immutable and never stored here. */
(function (root) {
  "use strict";

  const copy = (value) => JSON.parse(JSON.stringify(value));
  const key = "suite-project-apps-v1";
  const nameOrder = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  const validId = (id) =>
    typeof id === "string" && /^custom-[a-f0-9-]{36}$/.test(id);
  let opening;

  function db() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open(key, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("apps", { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
          opening = null;
          reject(request.error);
        };
      });
    }
    return opening;
  }

  function validate(record) {
    if (
      !record ||
      !validId(record.id) ||
      record.source !== "codeiX" ||
      typeof record.name !== "string" ||
      !record.name.trim() ||
      Array.from(record.name).length > 150 ||
      typeof record.description !== "string" ||
      Array.from(record.description).length > 3000 ||
      typeof record.entry !== "string" ||
      typeof record.html !== "string" ||
      record.html.length > 4000000 ||
      !record.project ||
      JSON.stringify(record.project).length > 4000000 ||
      typeof record.network !== "boolean"
    ) {
      throw Error("Invalid installed project app.");
    }
    if (
      typeof record.logo !== "string" ||
      record.logo.length > 1500000 ||
      (record.logo &&
        !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(record.logo))
    ) {
      throw Error("Use an embedded raster logo.");
    }

    return {
      id: record.id,
      source: record.source,
      name: record.name.trim(),
      description: record.description,
      entry: record.entry,
      html: record.html,
      project: copy(record.project),
      logo: record.logo,
      network: record.network,
    };
  }

  async function list() {
    const database = await db();
    return new Promise((resolve, reject) => {
      const request = database.transaction("apps").objectStore("apps").getAll();
      request.onsuccess = () =>
        resolve(
          request.result.sort((left, right) =>
            nameOrder.compare(String(left.name ?? ""), String(right.name ?? "")),
          ),
        );
      request.onerror = () => reject(request.error);
    });
  }

  async function get(id) {
    if (!validId(id)) throw Error("Standard apps cannot be changed or removed.");
    return (await list()).find((record) => record.id === id) || null;
  }

  function notify() {
    root.dispatchEvent(new Event("suite-project-apps-change"));
    try {
      const channel = new BroadcastChannel(key);
      channel.postMessage("changed");
      channel.close();
    } catch {}
  }

  async function mutate(id, revision, record) {
    if (!validId(id)) throw Error("Standard apps cannot be changed or removed.");
    const database = await db();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction("apps", "readwrite");
      const store = transaction.objectStore("apps");
      const request = store.get(id);
      let failure;
      let result;

      request.onsuccess = () => {
        try {
          const previous = request.result;
          if ((previous?.revision || 0) !== revision) {
            throw Error("This app changed in another window. Reopen its settings.");
          }

          if (!record) {
            if (!previous) throw Error("App no longer exists.");
            store.delete(id);
          } else {
            result = {
              ...validate(record),
              revision: revision + 1,
              updated: Date.now(),
            };
            store.put(result);
          }
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        notify();
        resolve(result);
      };
      transaction.onabort = () => {
        reject(failure || transaction.error || Error("App storage failed."));
      };
      transaction.onerror = () => {};
    });
  }

  function escape(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
  }

  function policy(network = false) {
    return `default-src 'none'; script-src 'unsafe-inline'${network ? " https:" : ""}; style-src 'unsafe-inline'${network ? " https:" : ""}; img-src data: blob:${network ? " https:" : ""}; font-src data:${network ? " https:" : ""}; connect-src ${network ? "https:" : "'none'"}; media-src data: blob:${network ? " https:" : ""}; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'`;
  }

  function documentHTML(html, network = false) {
    const document = new DOMParser().parseFromString(html, "text/html");
    document
      .querySelectorAll('base,meta[http-equiv="Content-Security-Policy" i]')
      .forEach((node) => node.remove());

    return (
      '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
      escape(policy(network)) +
      '"><meta name="referrer" content="no-referrer">' +
      document.documentElement.outerHTML
    );
  }

  function build(source, project, entry) {
    if (source !== "codeiX") throw Error("Unsupported project type.");

    const normalized = root.CodeixProject.validate(project);
    const files = new Map(normalized.files.map((file) => [file.path, file.content]));
    if (!/\.html?$/i.test(entry) || !files.has(entry)) {
      throw Error("Choose an existing HTML entry file.");
    }

    const document = new DOMParser().parseFromString(files.get(entry), "text/html");
    const base = new URL(entry, "https://project.invalid/");

    function local(path, from = base) {
      const url = new URL(path, from);
      if (url.origin !== base.origin) {
        throw Error("Bundle external scripts/styles into this project before adding it.");
      }
      const name = decodeURIComponent(url.pathname.slice(1));
      if (!files.has(name)) throw Error("Missing local asset: " + name);
      return files.get(name);
    }

    function svgData(text) {
      const bytes = new TextEncoder().encode(text);
      const binary = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
      return "data:image/svg+xml;base64," + binary;
    }

    function asset(path, from = base) {
      if (/^(?:data:|https?:|#)/i.test(path)) return path;
      const url = new URL(path, from);
      if (!/\.svg$/i.test(url.pathname)) {
        throw Error("Embed binary images as data URLs, or use local SVG assets.");
      }
      return svgData(local(path, from));
    }

    function cssAssets(text, from = base) {
      return text.replace(
        /url\(\s*(['"]?)([^)'\"]+)\1\s*\)/gi,
        (match, quote, path) => 'url("' + asset(path.trim(), from) + '")',
      );
    }

    for (const image of document.querySelectorAll("img[src],input[type=image][src]")) {
      image.setAttribute("src", asset(image.getAttribute("src")));
    }
    if (document.querySelector("[srcset]")) {
      throw Error("Bundle responsive srcset images as embedded assets before installing.");
    }

    for (const style of document.querySelectorAll("style")) {
      style.textContent = cssAssets(style.textContent);
    }
    for (const node of document.querySelectorAll("[style]")) {
      node.setAttribute("style", cssAssets(node.getAttribute("style")));
    }

    if (document.querySelector('script[type="module"]')) {
      throw Error("Bundle module-based projects into static HTML and classic JavaScript before adding them.");
    }
    for (const script of document.querySelectorAll("script[src]")) {
      const text = local(script.getAttribute("src"));
      script.removeAttribute("src");
      script.removeAttribute("integrity");
      script.removeAttribute("defer");
      script.removeAttribute("async");
      script.textContent = text.replace(/<\/script/gi, "<\\/script");
    }

    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      const path = link.getAttribute("href");
      const stylesheet = cssAssets(local(path), new URL(path, base));
      if (/@import\b/i.test(stylesheet)) {
        throw Error("Bundle CSS @import dependencies before adding the app.");
      }
      const style = document.createElement("style");
      style.textContent = stylesheet.replace(/<\/style/gi, "<\\/style");
      link.replaceWith(style);
    }

    return "<!doctype html>" + document.documentElement.outerHTML;
  }

  try {
    const channel = new BroadcastChannel(key);
    channel.onmessage = () => {
      root.dispatchEvent(new Event("suite-project-apps-change"));
    };
  } catch {}

  root.SuiteInstalledApps = {
    list,
    get,
    validate,
    save: (record, revision = 0) => mutate(record.id, revision, record),
    remove: (id, revision) => mutate(id, revision, null),
    build,
    documentHTML,
    escape,
  };
})(window);
