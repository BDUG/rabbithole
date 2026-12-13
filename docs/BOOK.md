# TLAL OS Documentation Book

This book is the entry point for the repository's guides. Read it in order for a
guided overview, or use the chapter links to go straight to a task. Focused guides
remain the maintained source for detailed procedures and examples.

The repository [README](../README.md) introduces the project and quick start.
Formal contracts and acceptance criteria live in [specs](../specs/README.md);
the [historical verification ledger](../specs/APPS-STATUS-REPORT.md) records
past verification evidence.
SDK API contracts and integration selection live in the
[Coding Agent SDK README](../codingagentlib/README.md#howto-choose-an-integration).

## Reading paths

- **New to TLAL OS:** read [Part I](#part-i-understand-the-platform), then the
  [RabbitHole quick start](VSCODEGETSTARTED.md).
- **Building or packaging:** read [Part II](#part-ii-build-and-integrate), then
  the guide for the host you are targeting.
- **Embedding the Coding Agent:** read [Part III](#part-iii-coding-agent-and-sdk),
  then choose an integration in the SDK README.
- **Operating local services:** read [Part IV](#part-iv-operations-and-maintenance)
  and follow the relevant setup guide.

## Contents

<a id="part-i-understand-the-platform"></a>

### Part I — Understand the platform

1. [Project overview and quick start](../README.md)
2. [Coding-agent tools and browser integration](TOOLS.md)
3. [Logical architecture](ARCHITECTURE.md)
4. [Project, task, attempt and worktree model](ENTITY-MODEL.md)
5. [Visual language and shared UI conventions](TLAL-OS-STYLE-GUIDE.md)
6. [Shared theme implementation](UI-STYLE.md)

<a id="part-ii-build-and-integrate"></a>

### Part II — Build and integrate

7. [Build and package TLAL OS components](BUILDING.md)
8. [Choose an SDK integration](../codingagentlib/README.md#howto-choose-an-integration)
9. [Coding Agent features and integration examples](../codingagentlib/FEATURES.md)
10. [SuiteDB protocols and operations](../codingagentlib/DATABASE.md)
11. [RabbitHole for VS Code: first run](VSCODEGETSTARTED.md)
12. [RabbitHole extension reference](../codingagentlib/vscode/README.md)
13. [Local server and relay operations](../server/README.md)
14. [Shared browser modules](../shared-suite/README.md)

<a id="part-iii-coding-agent-and-sdk"></a>

### Part III — Coding Agent and SDK

15. [Coding-agent capabilities and boundaries](CODING-AGENT-CAPABILITIES.md)
16. [How the ReAct loop works](REACT.md)
17. [Coding Agent request, action, and observation chapters](coding-agent-book/README.md)
18. [SDK architecture and deeper examples](coding-agent-book/HANDBOOK.md)
19. [Worked SVG-editing example](coding-agent-book/SVG-EDITING.md)
20. [Coding-agent protocol](../codingagentlib/SUITEAGENT.md)
21. [Browser coding-agent UI and techniques](../shared-agent/README.md)
22. [Extension Pack for durable governed jobs](../codingagentlib/extension_pack/README.md)
23. [Shared skills catalog](SHARED-SKILLS.md)

<a id="part-iv-operations-and-maintenance"></a>

### Part IV — Operations and maintenance

24. [Graphical RabbitHole configuration](CONFIGRABBITHOLE.md)
25. [Local relay and LFM3 inference](LOCALRELAYINFERENCE.md)
26. [Configuration backup and restore](CONFIGMANAGER.md)
27. [Google account sign-in](GOOGLE-SIGN-IN.md)
28. [Agent Multiplexer concepts](MULTIPLEXER.md)

## Chapter guide

| If you need to… | Read |
| --- | --- |
| Understand the project and its components | [Repository README](../README.md), [logical architecture](ARCHITECTURE.md), and [tools overview](TOOLS.md) |
| Understand project, task, session, and worktree relationships | [Logical entity model](ENTITY-MODEL.md) and [Multiplexer guide](MULTIPLEXER.md) |
| Apply the shared interface style | [Style guide](TLAL-OS-STYLE-GUIDE.md) and [shared UI reference](UI-STYLE.md) |
| Package TLAL OS components | [Build guide](BUILDING.md), the target's [SDK](../codingagentlib/README.md) or [VS Code](../codingagentlib/vscode/README.md) instructions |
| Pick a browser, Node, Python, Rust, worker, or editor integration | [SDK HOWTO](../codingagentlib/README.md#howto-choose-an-integration) |
| Understand an agent turn and its tool receipts | [ReAct walkthrough](REACT.md) and the [coding-agent chapters](coding-agent-book/README.md) |
| Import or export chat and SDK conversation archives | [Wisper contract](../specs/WISPER-SPEC.md), [JSON Schema](../codingagentlib/wisper.schema.json), and [SDK archive API](../codingagentlib/SDK.md#wisper-conversation-archives) |
| Configure RabbitHole and select a model | [Quick start](VSCODEGETSTARTED.md), [graphical configuration](CONFIGRABBITHOLE.md), or [local relay guide](LOCALRELAYINFERENCE.md) |
| Back up local configuration | [Configuration manager](CONFIGMANAGER.md) |
| Review behavior requirements or verification claims | [Specifications](../specs/README.md) and the [historical verification ledger](../specs/APPS-STATUS-REPORT.md) |

## Documentation boundaries

This book routes readers to focused chapters and implementation-owned references.
Use the SDK README and linked API references for public interfaces; use
specifications for normative behavior; use the status report for commands and
results that have actually been observed. Product plans describe intended work
and do not replace either source.
