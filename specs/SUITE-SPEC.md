# Browser Modules and Local Services Specification

## 1. Scope and architecture

This specification covers the reusable browser modules and local services in
this repository:

- `shared-suite/` provides browser workspace, storage, import/export and review
  components for clients that choose to use them.
- `shared-ai/` provides browser chat, request, paging and multimodal helpers.
- `shared-agent/` provides browser coding-agent UI and project-bridge helpers.
- `server/server.py` provides a local provider relay and optional APIs for
  agent execution, research, resources, project storage, SuiteDB and integrations.

These modules are optional building blocks. A browser client owns its documents,
schemas and user interface. The server and Coding Agent SDKs can be used without
the browser modules. The RabbitHole VS Code extension and CLI bundle a native
worker and do not require the Python server.

## 2. Invariants and security requirements

- **Local origin and headers:** `server/server.py` applies
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`,
  `Referrer-Policy: same-origin` and a restrictive `Permissions-Policy`.
- **No unsolicited execution:** Imported documents, templates, skills,
  workflows and SVGs remain untrusted data. Import and rendering must not run
  scripts, `foreignObject` or remote resources.
- **Resource indexing is inert:** Retrieved skills, personas and workflow
  definitions do not activate themselves, change permissions or execute.
- **Native review and recovery:** Browser-client proposals must pass the
  client's native validation and revision checks. Applying edits must preserve
  the client's review and recovery behavior.
- **Applied document notification:** After native review successfully restores
  a document, `SuiteWorkspace` dispatches `suite-document-applied` on `document`
  with `{ app, source, paths }`. `app` identifies the active workspace;
  `source` is an optional caller-supplied token from
  `review(document, label, source)`; `paths` contains only the changed field
  paths. The event carries no document values. Listeners should refresh matching
  views and preserve their own pending drafts when another source applied changes.
- **Host-owned permissions:** Browser modules and model callbacks do not grant
  filesystem, process, network or MCP access. The host selects tools and
  enforces the applicable permission and approval policy.
- **Storage boundaries:** Browser-local storage, server-side data and
  RabbitHole's optional shared session database remain separate stores with
  distinct lifecycle and configuration.

## 3. Acceptance gate

- `node scripts/verify-suite.cjs` passes with 0 failures.
- The Python SDK and server unit gates listed in
  [repository instructions](../AGENTS.md) pass.

## 4. Localization

- `shared-suite/localization.js` provides `window.TLALI18N.t(source, fallback)`,
  `setLocale(code)`, `formatNumber`, `formatDate` and a
  `tlal-locale-change` event. `shared-suite/ui.js` loads it for suite app pages
  and desktop navigation and adds the language selector; standalone browser
  clients can continue to opt in directly.
- Locale choice is stored as `tlal-locale`; an unsupported or absent saved
  choice falls back to the browser's supported language, then English. Arabic
  sets document direction to RTL while code, URLs and editable content retain
  LTR handling where appropriate.
- New shared UI should use `TLALI18N.t` for generated strings or mark
  translatable elements with the localization hooks. Product data, user
  documents, code and canvas content are not translated automatically.

## 5. SuiteDB shared storage

[DATABASE-SPEC.md](DATABASE-SPEC.md) defines the durable document, vector and
property-graph service, namespace/revision invariants, HTTP and MCP transports,
per-language clients and permission-checked coding tools. Existing document
formats and memory stores remain distinct. Integration evidence is recorded in
the verification history.

## 6. Default agentic resource catalog

`POST /api/agentic-resources` exposes source listing, document search/read,
bounded context retrieval, status and explicit refresh for persona and workflow
resources. It uses same-origin loopback administration checks and stores its
private index alongside the shared skill database. Imports are untrusted text
and remain inert.

Operations are `status`, `list`/`sources`, `search`, `read`, `context` and
`refresh`. Source metadata includes stable IDs, rank, category, provider name,
description and URL. Search/read results include source provenance and a
content hash for revision-aware paging. Context retrieval is capped by document
count and UTF-8 byte budget and returns an explicit untrusted-reference notice.
Automatic fetching is limited to public GitHub repository archives over HTTPS;
archives, selected files, document count and indexed bytes are bounded. Skills
enter the existing `/api/skills` index, while only persona/workflow categories
enter this endpoint's document index. Framework and reference categories are
source-list metadata only. Refresh must never execute workflow definitions,
provider code, scripts or imported instructions.

## 7. Client agent workflow designer

The Coding Agent Client's Graphical Skill Flow view also authors portable
`rabbithole-agent-workflow/v1` definitions with Agent, pinned Skill, native Tool
and MCP server/tool steps. This design format is separate from the sequential
`suite-tool-workflow/v1` and `/v2` runner contract: designing, editing, saving,
importing and exporting agent compositions never execute steps. A user may ask
the Coding Agent to refine the diagram by placing a prompt in the unsent chat
composer; the user reviews and sends it. MCP references identify a configured
server and tool but contain no connection endpoint, headers or credentials.
Export to `rabbithole-resource-profile/v1` keeps the definition inert and makes
its workflow ID selectable by Configurator recipes. Agent and Skill references
still require their own destination resources. VS Code's Workflow Designer can
open the portable format and save its graph through the existing native workflow
library. Import never starts MCP servers or applies workflow permissions.
