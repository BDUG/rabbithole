#!/usr/bin/env bash
# Explicit local LFM3 launch; configuration archives are never executed.
set -euo pipefail
launcher_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec "${PYTHON:-python3}" "$launcher_dir/scripts/localrelayinference.py" "$@"
