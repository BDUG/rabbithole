#!/usr/bin/env bash
# Standalone native configuration wizard, independent of VS Code.
set -euo pipefail
root="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" == "--help" ]]; then
  echo 'Usage: rabbithole-config.sh'
  echo 'Opens the standalone graphical wizard. Select files and editor options in the window.'
  echo 'Requires Cargo/Rust, Python 3.10+ and an X11/Wayland graphical session.'
  echo 'Terminal compatibility: configrabbithole.sh --cli [options]'
  exit 0
fi
if (( $# )); then
  echo 'Select configuration options in the graphical window; use --help for details.' >&2
  exit 2
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo 'RabbitHole Configuration requires Cargo (the Rust build tool). Install Rust/Cargo, then run this command again.' >&2
  exit 127
fi
python_bin="${PYTHON:-python3}"
if ! command -v "$python_bin" >/dev/null 2>&1; then
  printf 'RabbitHole Configuration requires Python 3.10+; executable not found: %s\n' "$python_bin" >&2
  exit 127
fi
if ! "$python_bin" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
  printf 'RabbitHole Configuration requires Python 3.10+: %s is too old or could not start.\n' "$python_bin" >&2
  exit 2
fi
if [[ -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ]]; then
  echo 'No graphical session was detected. Run this wizard from an X11 or Wayland desktop, or use configrabbithole.sh --cli.' >&2
  exit 2
fi
export RABBITHOLE_CONFIG_ROOT="$root"
if cargo run --locked --quiet --manifest-path "$root/tools/rabbithole-config/Cargo.toml" -- "$@"; then
  exit 0
else
  result=$?
  echo 'RabbitHole Configuration could not build or open its window. Review the Cargo output above; check the Rust toolchain and graphical-session libraries.' >&2
  exit "$result"
fi
