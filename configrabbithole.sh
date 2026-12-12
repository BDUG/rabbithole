#!/usr/bin/env bash
# Compatibility entry point: native GUI by default, terminal mode on request.
set -euo pipefail
script_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" == "--cli" ]]; then
  shift
  exec "${PYTHON:-python3}" "$script_dir/scripts/configrabbithole.py" "$@"
fi
# Preserve existing scripted options, including explicit private-config printing.
if (( $# )); then
  exec "${PYTHON:-python3}" "$script_dir/scripts/configrabbithole.py" "$@"
fi
exec "$script_dir/rabbithole-config.sh"
