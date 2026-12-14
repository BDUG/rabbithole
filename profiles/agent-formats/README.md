# Agent profile exchange examples

These are starter manifests for exchanging RabbitHole agent profiles. They are
intentionally data-only: importing them does not install code, activate MCP
connections, execute skills, or grant run permissions. The VS Code Agent Profile
editor can import each format and export a profile with selected sections.

The upstream formats do not share a profile schema. RabbitHole keeps its full
profile in the format's supported metadata annotation or in a `profile.json`
sidecar inside archive formats. The sidecar preserves RabbitHole-only fields
such as ontology and task storage. Standard fields are also populated for other
runtimes. For external packages without the RabbitHole extension, import maps
identity and description/instructions and initializes unsupported sections to
their safe defaults.

Examples below are representative payloads. Archive entries are listed beside
the corresponding manifest. Exported YAML documents use JSON-compatible YAML.

## AGF (`.agf.yaml`)

See [default.agf.yaml](default.agf.yaml). AGF's runtime-neutral fields carry
agent identity, interface and instructions. RabbitHole profile data is retained
in the `metadata.annotations` entry.

## APS (`.aps.tar.gz`)

The [default APS archive](default.aps.tar.gz) contains
`standard-local/aps/agent.yaml` and `standard-local/profile.json`. See
[aps-agent.yaml](aps-agent.yaml) and [default-profile.json](default-profile.json).
The profile sidecar preserves the harness sections that APS v0.1 does not
standardize.

## agentpk (`.agent`)

The [default agentpk archive](default.agent) contains `manifest.yaml`,
`profile.json`, and `checksums.sha256`. See
[agentpk-manifest.yaml](agentpk-manifest.yaml) and [default-profile.json](default-profile.json).

## OAF (`.zip`)

The [default OAF archive](default-oaf.zip) contains `AGENTS.md`, `PACKAGE.yaml`,
and `profile.json`. OAF skills and
MCP configuration directories are emitted only when actual portable skill or
server content is available; profile resource IDs alone do not contain those
resources or their connection configuration.

## AFPS (`.afps` ZIP)

The [default AFPS archive](default.afps) contains `manifest.json`, `prompt.md`,
and `profile.json`. The AFPS
manifest describes an `agent` package; RabbitHole-specific profile fields stay
in the sidecar.

## Partial transfer

Export prompts for a subset of profile sections. Import prompts for sections
to merge into the current profile; unselected sections remain unchanged.
Portable-format fields that cannot represent a selected RabbitHole section are
preserved in the RabbitHole extension data, rather than silently translated
into permissions or executable resources.
