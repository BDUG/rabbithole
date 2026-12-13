/* Whole virtual-disk backups and conventional ZIP imports; no OS extraction. */
(function (root) {
  "use strict";
  const errorMessage = error => error?.message || String(error);
  const MAX = 200 * 1024 * 1024,
    FILE = 50 * 1024 * 1024,
    COUNT = 10000,
    META = ".tlal-virtual-disk.json",
    format = "tlal-virtual-disk",
    table = Array.from({ length: 256 }, (_, value) => {
      for (let bit = 0; bit < 8; bit++)
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      return value >>> 0;
    });

  function path(value, max = 512) {
    if (
      typeof value !== "string" ||
      !value ||
      value.length > max ||
      value !== value.trim() ||
      /[\\\x00-\x1f\x7f]/.test(value) ||
      value
        .split("/")
        .some((part) => !part || part === "." || part === ".." || part.length > 150)
    )
      throw Error("ZIP contains an unsafe or unsupported path.");
    return value;
  }

  function load(bytes) {
    const raw = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
    if (raw.length > MAX) throw Error("Disk ZIP exceeds 200 MiB.");

    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let end = -1;
    for (let index = raw.length - 22; index >= Math.max(0, raw.length - 65557); index--) {
      if (
        view.getUint32(index, true) === 0x06054b50 &&
        index + 22 + view.getUint16(index + 20, true) === raw.length
      ) {
        end = index;
        break;
      }
    }
    if (end < 0) throw Error("Choose a valid disk ZIP.");

    const count = view.getUint16(end + 10, true);
    if (
      count > COUNT + 2 ||
      view.getUint16(end + 4, true) ||
      view.getUint16(end + 6, true) ||
      view.getUint16(end + 8, true) !== count ||
      view.getUint32(end + 16, true) + view.getUint32(end + 12, true) > end
    )
      throw Error(
        "ZIP has too many members or uses an unsupported multi-volume/ZIP64 format.",
      );

    let offset = view.getUint32(end + 16, true);
    const names = new Set();
    for (let index = 0; index < count; index++) {
      if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50)
        throw Error("Invalid ZIP directory.");

      const length = view.getUint16(offset + 28, true),
        extra = view.getUint16(offset + 30, true),
        comment = view.getUint16(offset + 32, true),
        next = offset + 46 + length + extra + comment;
      if (next > end) throw Error("Invalid ZIP member metadata.");

      let name;
      try {
        name = new TextDecoder("utf-8", { fatal: true }).decode(
          raw.subarray(offset + 46, offset + 46 + length),
        );
      } catch {
        throw Error("ZIP paths must use UTF-8 encoding.");
      }
      const clean = name.replace(/\/$/, "");
      path(clean, 518);
      if (names.has(clean)) throw Error("Duplicate ZIP paths are unsupported.");
      names.add(clean);
      offset = next;
    }
    return { raw, count };
  }

  function read(entry, limit, budget) {
    return new Promise((resolve, reject) => {
      if (
        !entry ||
        entry.dir ||
        entry._data.uncompressedSize > limit ||
        entry._data.uncompressedSize + budget.used > MAX
      ) {
        reject(Error("Expanded ZIP exceeds its file or total size limit."));
        return;
      }

      let total = 0,
        crc = 0xffffffff,
        done = false;
      const chunks = [],
        stream = entry.internalStream("uint8array"),
        fail = (error) => {
          if (done) return;
          done = true;
          stream.pause();
          reject(error);
        };

      stream
        .on("data", (chunk) => {
          if (done) return;
          total += chunk.length;
          budget.used += chunk.length;
          if (total > limit || budget.used > MAX) {
            fail(Error("Expanded ZIP exceeds its file or total size limit."));
            return;
          }
          for (const byte of chunk) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
          chunks.push(chunk);
        })
        .on("error", fail)
        .on("end", () => {
          if (done) return;
          if (((crc ^ 0xffffffff) >>> 0) !== (entry._data.crc32 >>> 0)) {
            fail(Error("ZIP member checksum failed."));
            return;
          }

          done = true;
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
          }
          resolve(bytes);
        });
      stream.resume();
    });
  }

  function entriesCheck(entries) {
    if (!Array.isArray(entries) || entries.length > COUNT)
      throw Error("Disk ZIP supports at most 10,000 entries.");
    const ids = new Set();
    for (const entry of entries) {
      path(entry.path);
      if (ids.has(entry.path) || !["file", "folder"].includes(entry.kind))
        throw Error("Duplicate file/folder path in ZIP.");
      ids.add(entry.path);
      if (
        !Number.isFinite(entry.modified) ||
        entry.modified < 0 ||
        entry.modified > 8640000000000000
      )
        throw Error("Invalid archive timestamp.");
      if (
        entry.kind === "file" &&
        (typeof entry.type !== "string" ||
          entry.type.length > 200 ||
          typeof entry.app !== "string" ||
          entry.app.length > 200)
      )
        throw Error("Invalid archive file metadata.");
    }
    return entries;
  }
  async function pack(Zip, entries) {
    const checked = entriesCheck(entries),
      zip = new Zip(),
      metadata = [];
    let size = 0;
    zip.folder("files");
    for (const entry of checked) {
      if (entry.kind === "folder") {
        zip.folder("files/" + entry.path);
      } else {
        if (!(entry.blob instanceof Blob) || entry.blob.size > FILE)
          throw Error("A disk file exceeds 50 MiB.");
        size += entry.blob.size;
        if (size > MAX)
          throw Error("Disk data exceeds 200 MiB. Export smaller selections instead.");
        zip.file("files/" + entry.path, await entry.blob.arrayBuffer(), {
          date: new Date(
            Math.min(4354819199000, Math.max(315532800000, entry.modified)),
          ),
        });
      }
      metadata.push({
        path: entry.path,
        kind: entry.kind,
        modified: entry.modified,
        ...(entry.kind === "file"
          ? { type: entry.type, app: entry.app }
          : {}),
      });
    }

    const metadataBytes = new TextEncoder().encode(
      JSON.stringify({ format, version: 1, entries: metadata }),
    );
    if (metadataBytes.length > 8 * 1024 * 1024 || size + metadataBytes.length > MAX)
      throw Error("Disk backup metadata or expanded data exceeds its size limit.");
    zip.file(META, metadataBytes);
    if (Object.keys(zip.files).length > COUNT + 2)
      throw Error("Disk backup contains too many implicit folders.");

    const bytes = await zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
    if (bytes.length > MAX) throw Error("Disk ZIP exceeds 200 MiB.");
    return bytes;
  }

  function mime(name) {
    const ext = name.split(".").pop().toLowerCase();
    return (
      {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        svg: "image/svg+xml",
        mp4: "video/mp4",
        webm: "video/webm",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        txt: "text/plain",
        md: "text/markdown",
        rst: "text/plain",
        html: "text/html",
        css: "text/css",
        js: "text/javascript",
        json: "application/json",
        yaml: "application/yaml",
        yml: "application/yaml",
        xml: "application/xml",
        drawio: "application/xml",
        zip: "application/zip",
        pdf: "application/pdf",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }[ext] || "application/octet-stream"
    );
  }

  async function unpack(Zip, data) {
    if ((data.size ?? data.byteLength ?? data.length) > MAX)
      throw Error("Disk ZIP exceeds 200 MiB.");
    if (data.arrayBuffer) data = await data.arrayBuffer();
    const { raw, count } = load(data);
    let zip;
    try {
      zip = await Zip.loadAsync(raw);
    } catch {
      throw Error("Choose a valid, unencrypted disk ZIP.");
    }

    const members = Object.values(zip.files);
    if (members.length !== count)
      throw Error("Duplicate or normalized ZIP members are not supported.");
    for (const entry of members) {
      if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name)
        throw Error("ZIP path traversal is not allowed.");
      path(entry.dir ? entry.name.replace(/\/$/, "") : entry.name, 518);
    }

    const budget = { used: 0 };
    let entries;
    if (zip.file(META)) {
      let manifest;
      try {
        manifest = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await read(zip.file(META), 8 * 1024 * 1024, budget),
          ),
        );
      } catch (error) {
        throw Error("Invalid disk backup metadata: " + errorMessage(error));
      }
      if (manifest.format !== format || manifest.version !== 1)
        throw Error("Unsupported disk backup format.");

      entries = entriesCheck(manifest.entries);
      const expected = new Set([META, "files/"]);
      for (const entry of entries) {
        expected.add("files/" + entry.path + (entry.kind === "folder" ? "/" : ""));
        const parts = entry.path.split("/");
        parts.pop();
        let parent = "files";
        for (const part of parts) {
          parent += "/" + part;
          expected.add(parent + "/");
        }
      }
      if (members.some((entry) => !expected.has(entry.name)))
        throw Error("Backup contains members missing from its metadata.");
      for (const entry of entries) {
        const member =
          zip.files[
            "files/" + entry.path + (entry.kind === "folder" ? "/" : "")
          ];
        if (!member || member.dir !== (entry.kind === "folder"))
          throw Error("Backup is missing " + entry.path);
      }
    } else {
      entries = entriesCheck(
        members.map((entry) => ({
          path: entry.dir ? entry.name.replace(/\/$/, "") : entry.name,
          kind: entry.dir ? "folder" : "file",
          modified: entry.date?.getTime() || Date.now(),
          ...(entry.dir ? {} : { type: mime(entry.name), app: "" }),
        })),
      );
    }

    const result = [];
    for (const entry of entries) {
      if (entry.kind === "folder") {
        result.push({
          path: entry.path,
          kind: "folder",
          modified: entry.modified,
        });
      } else {
        const member = zip.file((zip.file(META) ? "files/" : "") + entry.path),
          bytes = await read(member, FILE, budget);
        result.push({ ...entry, blob: new Blob([bytes], { type: entry.type }) });
      }
    }
    return result;
  }

  root.SuiteDiskZip = { pack, unpack, MAX };
  if (typeof module === "object") module.exports = root.SuiteDiskZip;
})(globalThis);
