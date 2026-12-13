/* Native project portability. ZIP members are read as data and never extracted. */
(function (root) {
  "use strict";
  const errorMessage = error => error?.message || String(error);

  const MAX = 50 * 1024 * 1024,
    FORMAT = "tlal-project-zip",
    allowed = new Set(["manifest.json", "workspace.json", "README.md"]),
    table = Array.from({ length: 256 }, (_, value) => {
      for (let bit = 0; bit < 8; bit++)
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      return value >>> 0;
    });

  function crc32(bytes, start = 0xffffffff) {
    let crc = start;
    for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    return crc >>> 0;
  }

  const unbounded = (tool) => tool === "textiX" || tool === "presentiX";
  const checksum = (bytes) =>
    ((crc32(bytes) ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");

  // Optional onProgress receives JSZip generation metadata, including percent.
  async function pack(Zip, tool, document, onProgress) {
    if (
      typeof tool !== "string" ||
      !tool ||
      !document ||
      typeof document !== "object" ||
      Array.isArray(document)
    )
      throw Error("Wait for a complete native project before exporting.");

    const envelope = {
        format: "agentic-suite-workspace",
        version: 1,
        tool,
        createdAt: new Date().toISOString(),
        document,
      },
      bytes = new TextEncoder().encode(JSON.stringify(envelope, null, 2));
    if (!unbounded(tool) && bytes.length > MAX)
      throw Error("Project exceeds the 50 MiB expanded project limit.");

    const zip = new Zip();
    zip.file("workspace.json", bytes);
    zip.file(
      "manifest.json",
      JSON.stringify(
        {
          format: FORMAT,
          version: 1,
          tool,
          document: "workspace.json",
          workspaceCRC32: checksum(bytes),
        },
        null,
        2,
      ),
    );
    zip.file(
      "README.md",
      `# ${tool} project

Open this archive with Project ZIP → Import project ZIP in the same editor. Review before applying; a recovery point is saved first.

workspace.json is the complete native document, including embedded assets. Provider configuration, chat history, virtual-disk files and server workspace files are not included unless already part of the native document. External references remain references. Never execute archive contents.

CRC32 detects accidental corruption, not authenticity. If editing workspace.json outside the app, update manifest.json workspaceCRC32 using its UTF-8 bytes.
`,
    );

    const archive = await zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    }, typeof onProgress === "function" ? onProgress : undefined);
    if (!unbounded(tool) && archive.length > MAX)
      throw Error("Compressed project ZIP exceeds 50 MiB.");
    return archive;
  }

  function read(entry, limit) {
    return new Promise((resolve, reject) => {
      if (
        !entry ||
        entry.dir ||
        (Number.isFinite(limit) && entry._data?.uncompressedSize > limit)
      ) {
        reject(Error("Invalid or oversized project ZIP member."));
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
          if (total > limit) {
            fail(Error("Expanded project ZIP exceeds its size limit."));
            return;
          }
          crc = crc32(chunk, crc);
          chunks.push(chunk);
        })
        .on("error", fail)
        .on("end", () => {
          if (done) return;
          if (((crc ^ 0xffffffff) >>> 0) !== (entry._data.crc32 >>> 0)) {
            fail(Error("Project ZIP member checksum failed."));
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

  async function unpack(Zip, data, tool) {
    if (!unbounded(tool)) {
      const size = data.size ?? data.byteLength ?? data.length;
      if (!Number.isFinite(size) || size > MAX)
        throw Error("Project ZIP must be no larger than 50 MiB.");
    }
    if (data.arrayBuffer) data = await data.arrayBuffer();

    const raw = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let footer = -1;
    for (let index = raw.length - 22; index >= Math.max(0, raw.length - 65557); index--) {
      if (
        view.getUint32(index, true) === 0x06054b50 &&
        index + 22 + view.getUint16(index + 20, true) === raw.length
      ) {
        footer = index;
        break;
      }
    }
    if (footer < 0) throw Error("Choose a valid project ZIP archive.");

    const count = view.getUint16(footer + 10, true);
    if (
      count < 2 ||
      count > 3 ||
      view.getUint16(footer + 4, true) !== 0 ||
      view.getUint16(footer + 6, true) !== 0 ||
      view.getUint16(footer + 8, true) !== count ||
      view.getUint32(footer + 16, true) + view.getUint32(footer + 12, true) > footer
    )
      throw Error("Project ZIP must contain two or three members on one disk.");

    let zip;
    try {
      zip = await Zip.loadAsync(raw);
    } catch {
      throw Error("Choose a valid project ZIP archive.");
    }

    const entries = Object.values(zip.files);
    if (
      entries.length < 2 ||
      entries.length > 3 ||
      entries.some(
        (entry) =>
          entry.dir ||
          !allowed.has(entry.name) ||
          (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name),
      )
    )
      throw Error(
        "Project ZIP must contain only manifest.json, workspace.json and optional README.md.",
      );

    const decoder = new TextDecoder("utf-8", { fatal: true });
    let manifest;
    try {
      manifest = JSON.parse(
        decoder.decode(
          await read(zip.file("manifest.json"), unbounded(tool) ? Infinity : 65536),
        ),
      );
    } catch (error) {
      throw Error("Invalid project manifest: " + errorMessage(error));
    }
    if (
      manifest.format !== FORMAT ||
      manifest.version !== 1 ||
      manifest.tool !== tool ||
      manifest.document !== "workspace.json" ||
      !/^[a-f0-9]{8}$/.test(manifest.workspaceCRC32 || "")
    )
      throw Error("Import a version 1 project ZIP for " + tool + ".");

    const bytes = await read(
      zip.file("workspace.json"),
      unbounded(tool) ? Infinity : MAX,
    );
    if (checksum(bytes) !== manifest.workspaceCRC32)
      throw Error("Project document checksum does not match its manifest.");

    let envelope;
    try {
      envelope = JSON.parse(decoder.decode(bytes));
    } catch {
      throw Error("Project document is not valid UTF-8 JSON.");
    }
    if (
      envelope.format !== "agentic-suite-workspace" ||
      envelope.version !== 1 ||
      envelope.tool !== tool ||
      !envelope.document ||
      typeof envelope.document !== "object" ||
      Array.isArray(envelope.document)
    )
      throw Error("Project workspace does not match this editor.");
    return envelope.document;
  }

  root.SuiteProjectZip = { pack, unpack, MAX, unbounded };
  if (typeof module === "object") module.exports = root.SuiteProjectZip;
})(globalThis);
