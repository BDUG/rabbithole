# TLAL OS Documentation Book

This book is the entry point for the repository's guides. Read it in order for a
guided overview, or use the chapter links to go straight to a task. Focused guides
remain the maintained source for detailed procedures and examples.

The repository [README](../README.md) introduces the project and quick start.
Formal contracts and acceptance criteria live in [specs](../specs/README.md);
the [status report](../specs/APPS-STATUS-REPORT.md) records verification evidence.
SDK API contracts and integration selection live in the
[Coding Agent SDK README](../codingagentlib/README.md#howto-choose-an-integration).

## Reading paths

- **New to TLAL OS:** read [Part I](#part-i-understand-the-suite), then the
  [RabbitHole quick start](VSCODEGETSTARTED.md).
- **Building or packaging:** read [Part II](#part-ii-build-and-integrate), then
  the guide for the host you are targeting.
- **Embedding the Coding Agent:** read [Part III](#part-iii-coding-agent-and-sdk),
  then choose an integration in the SDK README.
- **Operating local services:** read [Part IV](#part-iv-operations-and-maintenance)
  and follow the relevant setup guide.

## Contents

<a id="part-i-understand-the-suite"></a>

### Part I — Understand the suite

1. [Project overview and quick start](../README.md)
2. [Suite, coding-agent tools, and app formats](TOOLS.md)
3. [Twenty-app requirements map](../codingagentlib/apps.md)
4. [Visual language and shared UI conventions](TLAL-OS-STYLE-GUIDE.md)
5. [Shared theme implementation and screenshots](UI-STYLE.md)

<a id="part-ii-build-and-integrate"></a>

### Part II — Build and integrate

6. [Build packaged apps and SDKs](BUILDING.md)
7. [Choose an SDK integration](../codingagentlib/README.md#howto-choose-an-integration)
8. [Coding Agent features and integration examples](../codingagentlib/FEATURES.md)
9. [SuiteDB protocols and operations](../codingagentlib/DATABASE.md)
10. [RabbitHole for VS Code: first run](VSCODEGETSTARTED.md)
11. [RabbitHole extension reference](../codingagentlib/vscode/README.md)
12. [Tauri desktop shell](../desktop-tauri/README.md)
13. [Local server and relay operations](../server/README.md)
14. [Shared browser app shell](../shared-suite/README.md)

<a id="part-iii-coding-agent-and-sdk"></a>

### Part III — Coding Agent and SDK

15. [Coding-agent capabilities and boundaries](CODING-AGENT-CAPABILITIES.md)
16. [How the ReAct loop works](REACT.md)
17. [Coding Agent request, action, and observation chapters](coding-agent-book/README.md)
18. [SDK architecture and deeper examples](coding-agent-book/HANDBOOK.md)
19. [Worked SVG-editing example](coding-agent-book/SVG-EDITING.md)
20. [Suite coding-agent protocol](../codingagentlib/SUITEAGENT.md)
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
29. [Button verification reference](BUTTON-VERIFICATION.md)
30. [Product quality roadmap](PRODUCT-ROADMAP.md)

## Chapter guide

| If you need to… | Read |
| --- | --- |
| Understand the project and its apps | [Repository README](../README.md), [tools overview](TOOLS.md), and [app map](../codingagentlib/apps.md) |
| Match a UI to the suite style | [Style guide](TLAL-OS-STYLE-GUIDE.md) and [shared UI reference](UI-STYLE.md) |
| Package the suite, SDK, extension, or desktop shell | [Build guide](BUILDING.md) and the target's [SDK](../codingagentlib/README.md), [VS Code](../codingagentlib/vscode/README.md), or [Tauri](../desktop-tauri/README.md) instructions |
| Pick a browser, Node, Python, Rust, worker, or editor integration | [SDK HOWTO](../codingagentlib/README.md#howto-choose-an-integration) |
| Understand an agent turn and its tool receipts | [ReAct walkthrough](REACT.md) and the [coding-agent chapters](coding-agent-book/README.md) |
| Import or export suite chat and SDK conversation archives | [Wisper contract](../specs/WISPER-SPEC.md), [JSON Schema](../codingagentlib/wisper.schema.json), and [SDK archive API](../codingagentlib/SDK.md#wisper-conversation-archives) |
| Configure RabbitHole and select a model | [Quick start](VSCODEGETSTARTED.md), [graphical configuration](CONFIGRABBITHOLE.md), or [local relay guide](LOCALRELAYINFERENCE.md) |
| Back up suite and editor configuration | [Configuration manager](CONFIGMANAGER.md) |
| Review behavior requirements or verification claims | [Specifications](../specs/README.md) and [observed status](../specs/APPS-STATUS-REPORT.md) |

## Documentation boundaries

This book routes readers to focused chapters and implementation-owned references.
Use the SDK README and linked API references for public interfaces; use
specifications for normative behavior; use the status report for commands and
results that have actually been observed. Product plans describe intended work
and do not replace either source.
