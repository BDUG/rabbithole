# Build and package TLAL OS components

Run the root scripts from any working directory. They use the repository beside
the scripts, stop on the first failing command and never publish packages.
Browser client code can be served directly; these commands package the VS Code
extension and SDK distributions.

```sh
./build.sh vscode --install-deps    # Native coding-agent VS Code extension
./build.sh sdks --install-deps      # Python, JavaScript and Rust packages
./build.sh all --install-deps       # VS Code extension and SDK packages, sequentially
./build.sh all --dry-run            # Show exact commands without changing files
```

On Windows use PowerShell with the same arguments:

```powershell
.\build.ps1 vscode --install-deps
.\build.ps1 sdks --install-deps
```

Or call `python build.py TARGET` directly on any platform (`python3` where
appropriate). Targets are `vscode`, `python`, `javascript`, `rust`, `sdks` and
`all`. With dependencies already installed, omit `--install-deps`. The switch
runs `npm ci --ignore-scripts` and installs the pinned Playwright Chromium
browser for VS Code, and installs Python packaging tools for the Python SDK.
The shell and PowerShell wrappers create and reuse a repository `.venv` only
when Python package build tools are needed. Set `PYTHON` to use a specific
interpreter instead. npm's explicit build and packaging lifecycle hooks still
run. SDK packages use their existing manifests; no version numbers are changed.

## Prerequisites

- **All targets:** Python 3.10+ for the orchestrator. The shell/PowerShell
  wrappers respect `PYTHON`.
- **VS Code:** Node.js 22+, npm, Rust stable/Cargo. With `--install-deps`, the
  script installs the pinned Playwright Chromium browser, builds the native
  worker, runs extension tests, then packages a VSIX using the local VSCE.
  Supported script host combinations: Linux/macOS/Windows on x64/arm64.
  Run it on the machine/architecture that will host the extension.
- **Python SDK:** `python -m pip install 'build>=1,<2'`. Builds a wheel and source
  distribution using the package's isolated setuptools build backend.
- **JavaScript SDK:** npm; `npm pack` creates the local installable tarball.
- **Rust SDK:** Rust stable/Cargo; `cargo package --locked --allow-dirty` creates
  and verifies the crate, including local working-tree changes, without publishing
  it. Review those changes before distributing the resulting package.

`--install-deps` requires network access. It installs project managed Python
and npm packages, while OS libraries, Node.js, Rust/Cargo and Python itself
must be installed for the host OS using its supported installer. Cargo may
fetch locked dependencies; Python isolated builds may fetch their build
backend. `CARGO` can select a custom Cargo binary; normal Cargo/npm cache and
registry environment variables are inherited.

## Artifacts

| Target | Output |
| --- | --- |
| `vscode` | `dist/vscode/codingagentlib-OS-ARCH-VERSION.vsix` |
| `python` | `dist/python/` — `.whl` and `.tar.gz` |
| `javascript` | `dist/javascript/` — npm `.tgz` |
| `rust` | `dist/rust/package/` — verified `.crate` and extracted verification sources |

Build the extension on its destination OS/architecture. Signing,
marketplace publishing and installation are separate steps. Build outputs are
ignored by Git and existing output folders are retained between runs.

For development use the underlying package commands in the
[VS Code](../codingagentlib/vscode/README.md) and
[SDK](../codingagentlib/README.md) guides. The root scripts wrap extension and
SDK packaging; they do not publish packages or deploy browser clients to a
hosting service.

Validate the orchestrator with `python -m unittest discover -s scripts -p 'test_build.py'`.
