#!/usr/bin/env python3
"""Build the native VSIX or coding-agent SDK packages."""
import argparse
import json
import os
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
TARGETS = ("vscode", "python", "javascript", "rust")


def extension_target():
    systems = {"Linux": "linux", "Darwin": "darwin", "Windows": "win32"}
    machines = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}
    system, machine = platform.system(), platform.machine().lower()
    if system not in systems or machine not in machines:
        raise ValueError(f"Unsupported native VSIX host: {system}/{machine}")
    return f"{systems[system]}-{machines[machine]}"


def plan(target, install=False):
    """Return ordered (working directory, argv) steps and artifact locations."""
    python = sys.executable
    cargo = os.environ.get("CARGO", "cargo")
    folder = ROOT / "codingagentlib"
    steps = []
    if target == "vscode":
        folder /= "vscode"
        host = extension_target()
        version = json.loads((folder / "package.json").read_text(encoding="utf-8"))["version"]
        output = ROOT / "dist/vscode" / f"codingagentlib-{host}-{version}.vsix"
        if install:
            steps += [(folder, ["npm", "ci", "--ignore-scripts"]),
                      (folder, ["npm", "exec", "--no", "--", "playwright", "install", "chromium"])]
        # Build only once; VSCE's prepublish hook checks the resulting native worker.
        steps += [(folder, ["npm", "run", "verify"]),
                  (folder, ["npm", "exec", "--no", "--", "vsce", "package", "--target", host, "--out", str(output)])]
    elif target == "python":
        output = ROOT / "dist/python"
        if install:
            steps += [(ROOT, [python, "-m", "pip", "install", "build>=1,<2"])]
        # Do not run from ROOT (build.py) or codingagentlib (setuptools build/):
        # either would shadow the installed PyPA build module on sys.path[0].
        steps += [(output, [python, "-m", "build", "--outdir", str(output), str(folder)])]
    elif target == "javascript":
        output = ROOT / "dist/javascript"
        steps += [(folder / "javascript", ["npm", "pack", "--pack-destination", str(output)])]
    else:
        output = ROOT / "dist/rust/package"
        steps += [(ROOT, [cargo, "package", "--locked", "--allow-dirty", "--manifest-path", str(folder / "rust/Cargo.toml"),
                          "--target-dir", str(ROOT / "dist/rust")])]
    return steps, output


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, epilog="Builds for the current OS/architecture; nothing is published. See docs/BUILDING.md.")
    parser.add_argument("target", choices=(*TARGETS, "sdks", "all"))
    parser.add_argument("--install-deps", action="store_true", help="Install locked npm dependencies and Python packaging tools with the current Python")
    parser.add_argument("--dry-run", action="store_true", help="Print commands and outputs without writing files or running tools")
    args = parser.parse_args(argv)
    targets = TARGETS if args.target == "all" else TARGETS[1:] if args.target == "sdks" else (args.target,)
    try:
        plans = [(target, *plan(target, args.install_deps)) for target in targets]
        if not args.dry_run:
            # Catch missing executables before any build/install step changes files.
            commands = {command[0] for _, steps, _ in plans for _, command in steps}
            if "vscode" in targets:
                commands.add(os.environ.get("CARGO", "cargo"))
            missing = sorted(command for command in commands if not shutil.which(command))
            if missing:
                raise ValueError("Missing executable(s): " + ", ".join(missing) + ". See docs/BUILDING.md for prerequisites.")
        for target, steps, output in plans:
            print(f"\n=== {target} ===", flush=True)
            if not args.dry_run:
                (output.parent if target == "vscode" else output).mkdir(parents=True, exist_ok=True)
            if target == "python" and not args.dry_run:
                temporary_base = os.environ.get("RABBITHOLE_BUILD_TMPDIR")
                if temporary_base is None and os.name != "nt":
                    temporary_base = "/var/tmp"
                if temporary_base:
                    Path(temporary_base).mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(prefix="rabbithole-python-build-", dir=temporary_base) as temporary:
                    env = {**os.environ, "TMPDIR": temporary, "TMP": temporary, "TEMP": temporary}
                    for cwd, command in steps:
                        print(f"[{cwd.relative_to(ROOT) or '.'}] {shlex.join(command)}", flush=True)
                        subprocess.run([shutil.which(command[0]) or command[0], *command[1:]], cwd=cwd, check=True, env=env)
            else:
                for cwd, command in steps:
                    print(f"[{cwd.relative_to(ROOT) or '.'}] {shlex.join(command)}", flush=True)
                    if not args.dry_run:
                        subprocess.run([shutil.which(command[0]) or command[0], *command[1:]], cwd=cwd, check=True)
            print(f"{'Planned output' if args.dry_run else 'Build output'}: {output}", flush=True)
        return 0
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print(f"Build failed: {error}", file=sys.stderr)
        return error.returncode if isinstance(error, subprocess.CalledProcessError) and error.returncode > 0 else 1
    except KeyboardInterrupt:
        print("Build interrupted.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
