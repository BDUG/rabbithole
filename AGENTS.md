# TLAL OS · Repository Agent Instructions

This file gives coding agents repository-specific guidance for making consistent, safe changes. It is not read by the apps and is not required for them to run.

This repository contains the TLAL OS coding-agent platform: the RabbitHole VS Code extension and CLI, the Python/JavaScript/TypeScript/Rust SDKs (`codingagentlib/`), reusable browser UI modules (`shared-suite/`, `shared-ai/`, `shared-agent/`), the local Python server (`server/`), and MCP servers (`mcp-server/`).

## Spec-Driven Development
- Read [specs/README.md](specs/README.md) and the relevant spec (`specs/SUITE-SPEC.md`, `specs/CODING-AGENT-SPEC.md`) before making architectural changes.
- Update [specs/APPS-STATUS-REPORT.md](specs/APPS-STATUS-REPORT.md) with only directly observed test counts and command outputs.

## SDK Documentation and Integration Guidance
- For `codingagentlib/` changes or SDK integration questions, read [codingagentlib/README.md#howto](codingagentlib/README.md#howto) first to select the browser, Node, Python, Rust, worker or editor integration. Consult only the linked detailed references relevant to the task.
- Keep the HOWTO integration cases, dependency requirements, examples and complete source-file index current when adding, removing or renaming SDK files or changing public APIs, protocols, exports or runtime requirements. Update the related README, SDK/integration reference and book examples when their described behavior changes.
- Preserve the distinction between standalone browser scripts, CommonJS/bundled modules and host-only filesystem/process code. Do not imply that all languages expose the same optional features or that a model callback grants filesystem access.
- Use the repository [SDK integration documentation skill](.agents/skills/sdk-integration-docs/SKILL.md) for this work. Agent profiles in [.agents/agents/](.agents/agents/) include documentation responsibilities; they are guidance for the host, not automatic delegation or permission grants.

## Multi-Agent Flow Creation
- When creating or changing a reusable multi-agent flow, follow [multi-agent-flow-creation](.agents/skills/multi-agent-flow-creation/SKILL.md) and use the [Flow Architect](.agents/agents/flow-architect.md) profile.
- Before calling a flow ready for reuse, apply [multi-agent-flow-review](.agents/skills/multi-agent-flow-review/SKILL.md) with the [Flow Auditor](.agents/agents/flow-auditor.md) profile against its actual artifacts and callbacks.
- These project profiles and skills guide the host; they do not launch agents, browse the web, grant tools, or authorize merging. Keep research, writing, verification, and approval responsibilities explicit in every flow.

## Configuration archive maintenance
- When adding, removing or changing settings, API keys, environment variables,
  persistence paths or configuration schemas, use
  [configmanager-maintenance](.agents/skills/configmanager-maintenance/SKILL.md).
- Keep `configmanager.sh`, its inventory and browser/editor bridges aligned with
  the actual configuration owners. Run `node scripts/verify-configmanager.cjs`;
  review changed persistence sources before refreshing the inventory baseline.

## Verification Gates
- **Suite JS unit gate**: `node scripts/verify-suite.cjs`
- **Python SDK & server**: `python3 -m unittest codingagentlib.test_core codingagentlib.test_profile_storage codingagentlib.test_sdk_packages codingagentlib.test_beyond_react codingagentlib.test_react codingagentlib.test_react_protocols codingagentlib.test_memory_architectures codingagentlib.test_memory_manager codingagentlib.test_pyenv_harness codingagentlib.test_providers codingagentlib.test_extension_pack codingagentlib.test_agent_fleet server.agent_skills_test server.skill_catalog_test server.remote_control_test server.mcp_http_test`
- **Rust SDK**: `cargo test --locked --no-default-features --manifest-path codingagentlib/rust/Cargo.toml --test core --test beyond_react --test profile_storage`; `cargo test --locked --manifest-path codingagentlib/rust/Cargo.toml --test agent_fleet`

## Safety & Code Conventions
- Never execute untrusted imported documents, SVGs, skills, or workflows.
- Keep `shared-suite/`, `shared-ai/`, and `shared-agent/` changes compatible with their documented browser integration contracts.
- Prefer small, single-purpose modules and preserve existing comments/docstrings.
