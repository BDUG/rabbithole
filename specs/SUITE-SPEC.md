# TLAL OS Suite Specification

## 1. Scope & Architecture
- **20 local-first single-page apps at the root of [BDUG/jitapps](https://github.com/BDUG/jitapps)** sharing `shared-suite/` (workspace, virtual disk, Content Hub, templates, project ZIP, search/replace, quality baselines, TLAL OS theme), `shared-ai/` (provider chat, paging, multimodal, prompt library), and `shared-agent/` (coding agent UI, loop, review, inspection) from this repository's `rabbithole/` submodule. Integrated CI checks the Jitapps repository out under `webapps/` for the existing suite harness.
- **Local Python Relay (`server/server.py`)**: Serves all static apps, AI provider relay (`/api/chat`, `/relay`), research crawler (`/api/research`), shared skill catalog (`/api/skills`), agentic resource catalog (`/api/agentic-resources`), project storage (`/api/projects`), and the Coding Agent runtime (`/api/agent`).

## 2. Invariants & Security Requirements
- **Origin & Header Hardening**: `server/server.py` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()` on every response.
- **No Unsolicited Execution**: Imported documents, templates, skills, workflows, and SVGs are treated as untrusted data. No `<script>`, `foreignObject`, or remote resource execution occurs on import/render.
- **Agentic Resource Indexing**: The default provider list is the human-maintained Markdown file `server/agentic_resource_sources.md`. Online refresh indexes matching `SKILL.md` documents from skill sources and matching persona/workflow references from their source categories. Framework and reference categories are metadata-only. Retrieved resources never enable themselves, alter agent permissions, or execute workflow definitions.
- **Native Review & Recovery**: AI proposals and workspace edits pass through native validation (`SuiteAgentAdapter.validate`), revision checks, and undo/recovery backups.
- **App Registration Parity**: Every registered app in `shared-suite/apps.js` must have:
  - [`<app>/index.html` in BDUG/jitapps](https://github.com/BDUG/jitapps) with `lang="en"`, TLAL OS theme, and valid script/asset references to this repository's `rabbithole/` submodule
  - `assets/icons/<app>.svg`
  - 3 native starter prompts in `shared-ai/prompt-library-core.js` and recipes in `shared-suite/workspace-recipes.js`
  - Entries in `server/skill_catalog.py` and `desktop-tauri/scripts/prepare.py`
  - At least one deterministic unit test registered in `scripts/verify-suite.cjs`

## 3. Acceptance Gate
- `node scripts/verify-suite.cjs` passes with 0 failures.
- `python3 -m unittest server.skill_catalog_test desktop-tauri/scripts/test_prepare.py` passes with 0 failures.

## 4. Inventory and capability access across all apps

- All 20 document editors expose Workspace → Tool actions with native validation,
  reviewed application/recovery and portable inventories. Missing script wiring
  must not leave registered editing capabilities inaccessible.
- Inventory browsing supports literal per-field contains/equality/empty filters,
  finite numeric lower/upper bounds, and stable ascending/descending field sorting.
  Mixed/missing values and invalid numeric input are handled explicitly. Filtering,
  sorting and pagination never modify the native document.
- Filtered exports include every matching record, not only the current page.
  Existing selected-item identity, stale-snapshot checks, AI exclusions and CSV
  formula protection remain in force. Clearing a view resets its filters/sorting.
- shelliX uses its separate workspace and exposes a read-only command receipt
  inventory with equivalent filters/sorting and JSON/CSV export. Audit events and
  executable history are never rewritten or run by inventory operations.
- Acceptance: deterministic query tests cover numeric bounds, mixed values,
  literal untrusted text, stable identity and pagination; browser checks visit all
  20 apps, exercise native capability access and filter/export behavior, and assert
  no document/audit mutation or unsolicited model/command execution.

## 5. Browser readiness evidence

`node scripts/verify-app-readiness.cjs --report /tmp/app-readiness.json` runs
selected inventory, native validation/application, recovery and format workflows
against a disposable relay configuration and workspace. Playwright must be
available; `CHROMIUM_PATH` selects an installed Chromium-compatible executable.
The report preserves each workflow's actual output. This qualification is separate
from the unit gate and does not imply every feature/format or live AI integration
has been verified.

## 6. Localization

- The launcher and all 20 registered apps expose one shared language selector and persist the choice for the same browser origin.
- Supported interface locales include English (`en`), Simplified Chinese (`zh-CN`), Hindi (`hi`), Spanish (`es`), Standard Arabic (`ar`), French (`fr`), Bengali (`bn`), Brazilian Portuguese (`pt-BR`), Indonesian (`id`), and Russian (`ru`). The first nine are the 2026 Ethnologue top nine by total speakers, counting native and second-language speakers; Russian remains available as an additional locale. Arabic uses formal written Arabic, and the ranking treats languages individually rather than grouping macrolanguages.
- `shared-suite/localization.js` provides `window.TLALI18N.t(source, fallback)`, `setLocale(code)`, `formatNumber`, `formatDate`, and a `tlal-locale-change` event. Unknown phrases retain their source copy; product data, user documents, code, and canvas content are not translated automatically.
- Locale choice is stored as `tlal-locale`; an unsupported or absent saved choice falls back to the browser's supported language, then English. Arabic sets document direction to RTL while code, URLs, and editable content retain LTR handling where appropriate.
- New shared UI should use `TLALI18N.t` for generated strings or mark translatable elements with the localization hooks. Translation coverage is explicit and must not be described as complete while visible app-specific source strings remain in English.

## SuiteDB shared storage

[DATABASE-SPEC.md](DATABASE-SPEC.md) defines the durable document/vector/property-graph
service, namespace/revision invariants, HTTP and MCP transports, per-language
clients and permission-checked coding tools. Existing app formats and memory
stores remain distinct; integration evidence is recorded in the status report.

## Default agentic resource catalog

`POST /api/agentic-resources` exposes source listing, document search/read,
bounded context retrieval, status, and explicit refresh for persona and workflow
resources. It uses same-origin loopback administration checks and stores its
private index alongside the shared skill database. The Markdown source list is
the default provider catalog; imports are untrusted text and remain inert.

Operations are `status`, `list`/`sources`, `search`, `read`, `context`, and
`refresh`. Source metadata includes stable IDs, rank, category, provider name,
description and URL. Search/read results include source provenance and a content
hash for revision-aware paging. Context retrieval is capped by document count and
UTF-8 byte budget and returns an explicit untrusted-reference notice. Automatic
fetching is limited to public GitHub repository archives over HTTPS; archives,
selected files, document count and indexed bytes are bounded. Skills enter the
existing `/api/skills` index, while only persona/workflow categories enter this
endpoint's document index. Framework and reference categories are source-list
metadata only. Refresh must never execute workflow definitions, provider code,
scripts, or imported instructions.
