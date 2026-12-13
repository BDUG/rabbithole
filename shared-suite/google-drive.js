/* Google Drive v3 transport. Tokens stay in memory in the browser UI. */
(function (root) {
  "use strict";

  const FOLDER = "application/vnd.google-apps.folder",
    NATIVE = "application/vnd.google-apps.",
    API = "https://www.googleapis.com/drive/v3/",
    UPLOAD = "https://www.googleapis.com/upload/drive/v3/",
    SCOPES = {
      files: "https://www.googleapis.com/auth/drive.file",
      all: "https://www.googleapis.com/auth/drive",
    },
    formats = {
      document: [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".docx",
      ],
      spreadsheet: [
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xlsx",
      ],
      presentation: [
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".pptx",
      ],
      drawing: ["image/svg+xml", ".svg"],
    };

  function id(value) {
    if (typeof value !== "string" || !value || !/^[\w-]+$/.test(value))
      throw Error("Invalid Google Drive file ID.");
    return value;
  }

  function parseReference(value) {
    if (typeof value !== "string")
      throw Error("Enter a Google Drive file/folder link or ID.");
    const raw = value.trim();
    if (/^[\w-]+$/.test(raw)) return id(raw);

    let url;
    try {
      url = new URL(raw);
    } catch {
      throw Error("Enter a Google Drive file/folder link or ID.");
    }
    if (
      url.protocol !== "https:" ||
      !["drive.google.com", "docs.google.com"].includes(url.hostname) ||
      url.username ||
      url.password
    )
      throw Error("Use an HTTPS Google Drive or Google Docs link.");

    const match = url.pathname.match(/\/(?:d|folders)\/([^/]+)/);
    let candidate = url.searchParams.get("id") || (match ? match[1] : "");
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      throw Error("Invalid Google Drive link.");
    }
    return id(candidate);
  }

  function filename(name) {
    return String(name || "file").replace(/[\x00-\x1f/\\]/g, "_");
  }

  function conversion(file) {
    if (!file.mimeType?.startsWith(NATIVE)) return null;
    const format = formats[file.mimeType.slice(NATIVE.length)];
    if (!format)
      throw Error(
        "This Google Workspace file cannot be imported. Export it to a supported format first.",
      );
    const safeName = filename(file.name);
    return {
      type: format[0],
      name: safeName.toLowerCase().endsWith(format[1])
        ? safeName
        : safeName + format[1],
    };
  }

  class Client {
    constructor({ fetch: request = root.fetch.bind(root), getToken, invalidate = () => {} }) {
      this.fetch = request;
      this.getToken = getToken;
      this.invalidate = invalidate;
    }

    async request(url, options = {}) {
      const token = this.getToken();
      if (!token) throw Error("Connect Google Drive first.");

      let response;
      try {
        response = await this.fetch(url, {
          ...options,
          headers: {
            ...options.headers,
            Authorization: "Bearer " + token,
          },
        });
      } catch (error) {
        if (error.name === "AbortError") throw error;
        throw Error(
          "Google Drive could not be reached. Check your connection and browser network policy.",
        );
      }

      if (!response.ok) {
        if (response.status === 401) {
          this.invalidate();
          throw Error("Google Drive sign-in expired. Connect again.");
        }
        let message = "";
        try {
          message = (await response.json()).error?.message || "";
        } catch {}
        const error = Error(
          "Google Drive " +
            response.status +
            (message ? ": " + message.slice(0, 500) : ": request failed."),
        );
        error.status = response.status;
        error.revisionConflict =
          [400, 409, 412].includes(response.status) &&
          /revision|writeControl|precondition/i.test(message);
        throw error;
      }
      return response;
    }

    async parseJSON(response) {
      try {
        return await response.json();
      } catch (error) {
        if (error.name === "AbortError") throw error;
        throw Error("Google Drive returned an invalid response. Refresh and try again.");
      }
    }

    async readDocument(documentId, signal) {
      const response = await this.request(
          "https://docs.googleapis.com/v1/documents/" + id(documentId),
          { signal },
        ),
        value = await this.parseJSON(response);
      if (!value.revisionId || !Array.isArray(value.body?.content))
        throw Error("Google document has no editable body or revision.");

      let text = "",
        endIndex = 1;
      for (const block of value.body.content) {
        if (block.sectionBreak) continue;
        if (!block.paragraph)
          throw Error("Use a colabriX JSON document, without tables or embedded objects.");
        for (const part of block.paragraph.elements || []) {
          if (!part.textRun) throw Error("Use a plain-text colabriX JSON document.");
          text += part.textRun.content || "";
        }
        endIndex = Math.max(endIndex, block.endIndex || 1);
      }
      return {
        id: value.documentId,
        revisionId: value.revisionId,
        text: text.trim(),
        endIndex,
      };
    }

    async createDocument(title, signal) {
      return this.parseJSON(
        await this.request("https://docs.googleapis.com/v1/documents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: String(title).slice(0, 150) }),
          signal,
        }),
      );
    }

    async writeDocument(documentId, text, current, signal) {
      if (typeof text !== "string" || text.length > 900000)
        throw Error("Shared document exceeds the colabriX size limit.");
      if (!current?.revisionId || !Number.isInteger(current.endIndex) || current.endIndex < 2)
        throw Error("Read the current Google document revision before writing.");

      const requests = [];
      if (current.endIndex > 2)
        requests.push({
          deleteContentRange: {
            range: { startIndex: 1, endIndex: current.endIndex - 1 },
          },
        });
      requests.push({ insertText: { location: { index: 1 }, text } });
      return this.parseJSON(
        await this.request(
          "https://docs.googleapis.com/v1/documents/" +
            id(documentId) +
            ":batchUpdate",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requests,
              writeControl: { requiredRevisionId: current.revisionId },
            }),
            signal,
          },
        ),
      );
    }

    async list(parent = "root", pageToken = "", signal) {
      id(parent);
      const query = new URLSearchParams({
        q: "'" + parent + "' in parents and trashed = false",
        fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,version)",
        pageSize: "100",
        orderBy: "folder,name",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) query.set("pageToken", pageToken);
      return this.parseJSON(await this.request(API + "files?" + query, { signal }));
    }

    async metadata(fileId, signal) {
      const response = await this.request(
        API +
          "files/" +
          id(fileId) +
          "?fields=id,name,mimeType,version,size,modifiedTime&supportsAllDrives=true",
        { signal },
      );
      return { ...(await this.parseJSON(response)), etag: response.headers.get("ETag") };
    }

    async download(file, signal) {
      id(file.id);
      if (file.mimeType === FOLDER)
        throw Error("Open the folder or use a folder importer.");
      const format = conversion(file),
        url =
          API +
          "files/" +
          file.id +
          (format
            ? "/export?" + new URLSearchParams({ mimeType: format.type })
            : "?alt=media&supportsAllDrives=true"),
        blob = await (await this.request(url, { signal })).blob();
      return {
        blob,
        name: format?.name || filename(file.name),
        type: format?.type || file.mimeType || blob.type,
      };
    }

    async save({ name, blob, parent = "root", replace = null, nativeType = null, signal }) {
      if (!(blob instanceof Blob) || !String(name).trim())
        throw Error("Choose an export file and name.");
      id(parent);

      const source = Object.values(formats).find(
        (format) =>
          String(name).toLowerCase().endsWith(format[1]) || blob.type === format[0],
      );
      if (
        nativeType &&
        (!['document', 'spreadsheet', 'presentation'].includes(nativeType) ||
          !source ||
          source !== formats[nativeType])
      )
        throw Error("Native Google conversion requires the matching DOCX, XLSX or PPTX file.");
      if (replace?.mimeType?.startsWith(NATIVE) && replace.mimeType !== NATIVE + nativeType)
        throw Error("Select the matching native Google format before replacing this file.");
      if (nativeType && replace && replace.mimeType !== NATIVE + nativeType)
        throw Error("Replace a matching Google Workspace file, or create a new file.");

      let current;
      if (replace) {
        current = await this.metadata(replace.id, signal);
        if (String(current.version) !== String(replace.version))
          throw Error("The selected Drive file changed. Refresh and select it again.");
      }
      if (nativeType && replace && !current.etag)
        throw Error("Google did not provide a conditional update token. Save as a new file instead.");

      const metadata = {
          name: nativeType ? name.replace(/\.(docx|xlsx|pptx)$/i, "") : name,
          ...(nativeType ? { mimeType: NATIVE + nativeType } : {}),
          ...(!replace ? { parents: [parent] } : {}),
        },
        boundary = "suite_" + root.crypto.randomUUID().replaceAll("-", ""),
        body = new Blob(
          [
            "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n",
            JSON.stringify(metadata),
            "\r\n--" +
              boundary +
              "\r\nContent-Type: " +
              (nativeType
                ? formats[nativeType][0]
                : blob.type || "application/octet-stream") +
              "\r\n\r\n",
            blob,
            "\r\n--" + boundary + "--\r\n",
          ],
        ),
        headers = { "Content-Type": "multipart/related; boundary=" + boundary };
      if (current?.etag) headers["If-Match"] = current.etag;
      return this.parseJSON(
        await this.request(
          UPLOAD +
            "files" +
            (replace ? "/" + id(replace.id) : "") +
            "?uploadType=multipart&fields=id,name,mimeType,version&supportsAllDrives=true",
          {
            method: replace ? "PATCH" : "POST",
            headers,
            body,
            signal,
          },
        ),
      );
    }

    async mkdir(name, parent = "root", signal) {
      if (!String(name).trim()) throw Error("Enter a folder name.");
      return this.parseJSON(
        await this.request(
          API + "files?fields=id,name,mimeType&supportsAllDrives=true",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, mimeType: FOLDER, parents: [id(parent)] }),
            signal,
          },
        ),
      );
    }

    async tree(parent, prefix, signal, visited = new Set()) {
      id(parent);
      if (
        typeof prefix !== "string" ||
        prefix.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))
      )
        throw Error("Unsafe folder path. Rename the folder first.");
      if (visited.has(parent)) throw Error("A folder cycle was found.");
      visited.add(parent);

      const entries = [],
        paths = new Set();
      let cursor = "";
      do {
        const page = await this.list(parent, cursor, signal);
        for (const item of page.files || []) {
          const name = filename(item.name);
          if (!name || [".", ".."].includes(name) || paths.has(name))
            throw Error(
              "Duplicate or unsafe names in this Drive folder. Rename the conflicting files first.",
            );
          paths.add(name);
          const path = prefix + "/" + name;
          if (item.mimeType === FOLDER) {
            entries.push(...(await this.tree(item.id, path, signal, visited)));
          } else {
            const file = await this.download(item, signal);
            entries.push({ ...file, relativePath: prefix + "/" + file.name });
          }
        }
        cursor = page.nextPageToken || "";
      } while (cursor);

      visited.delete(parent);
      const seen = new Set();
      for (const entry of entries) {
        if (seen.has(entry.relativePath))
          throw Error("Converted Drive file names conflict. Rename them before importing.");
        seen.add(entry.relativePath);
      }
      return entries;
    }
  }

  const exported = { Client, formats, FOLDER, SCOPES, parseReference, conversion, filename };
  root.SuiteGoogleDrive = exported;
  if (typeof module === "object") module.exports = exported;
})(typeof window === "object" ? window : globalThis);
