# Portable project archive

The shared project archive packages one browser client's native document as
JSON inside a ZIP. The host supplies the exact client identity and document;
the shared layer does not define or normalize document schemas.

## Package contract

```text
manifest.json
workspace.json
README.md          # optional
```

`manifest.json` identifies the archive format and version, the client identity,
the document filename, and a CRC32 checksum of the exact UTF-8 bytes in
`workspace.json`. The workspace envelope contains the same identity, a creation
timestamp and the complete native document. Imports require the identity to
match the receiving client.

`SuiteProjectZip.pack(Zip, tool, document, onProgress?)` returns the archive as
a `Uint8Array`. The optional progress callback receives JSZip generation
metadata, including `percent`, so hosts can report compression progress without
changing the archive format.

The checksum detects accidental corruption. It does not establish authorship
or integrity against deliberate modification. Native client validation remains
authoritative after the checksum is verified.

## Safety and storage boundaries

The importer accepts only the expected two or three archive members, validates
the ZIP structure and checksum, and reads members as data. It does not extract
files to the operating system or execute archive content. Hosts must apply
their own document-schema and resource limits; the shared size cap has
client-specific configuration.

The archive contains the native document only. Browser preferences, server
configuration, credentials, chat history and unrelated virtual-disk files stay
in their own stores unless a host explicitly includes data inside its document.
External paths and URLs remain references; export does not fetch them.

## Verification

```sh
node shared-suite/project-zip-test.cjs
BASE_URL=http://127.0.0.1:8000 node shared-suite/project-zip-browser-test.cjs
BASE_URL=http://127.0.0.1:8000 node shared-suite/project-zip-guards-browser-test.cjs
```

These checks use controlled documents to exercise round trips, identity checks,
corrupt and malformed archives, path validation, review-before-apply and stale
state guards. Live model calls are not part of this archive flow.
