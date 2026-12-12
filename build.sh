#!/bin/sh
# Works from any current directory. PYTHON selects the build interpreter.
set -eu
BUILD_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUILD_PYTHON=${PYTHON:-}
INSTALL_DEPS=false
DRY_RUN=false
for argument in "$@"; do
  case "$argument" in
    --install-deps) INSTALL_DEPS=true ;;
    --dry-run) DRY_RUN=true ;;
  esac
done

if [ -z "$BUILD_PYTHON" ]; then
  if [ -x "$BUILD_ROOT/.venv/bin/python" ]; then
    BUILD_PYTHON="$BUILD_ROOT/.venv/bin/python"
  elif [ "$INSTALL_DEPS" = true ] && [ "$DRY_RUN" = false ]; then
    # Keep build tools out of externally managed system Python installations.
    python3 -m venv "$BUILD_ROOT/.venv"
    BUILD_PYTHON="$BUILD_ROOT/.venv/bin/python"
  else
    BUILD_PYTHON=python3
  fi
fi

export PYTHON="$BUILD_PYTHON"
exec "$BUILD_PYTHON" "$BUILD_ROOT/build.py" "$@"
