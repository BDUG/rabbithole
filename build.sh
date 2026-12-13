#!/bin/sh
# Build the VS Code extension or SDK packages from any current directory.
# PYTHON selects the build interpreter.
set -eu
BUILD_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUILD_PYTHON=${PYTHON:-}
BUILD_TARGET=
INSTALL_DEPS=false
DRY_RUN=false
for argument in "$@"; do
  case "$argument" in
    --install-deps) INSTALL_DEPS=true ;;
    --dry-run) DRY_RUN=true ;;
    vscode|python|javascript|rust|sdks|all) BUILD_TARGET=$argument ;;
  esac
done

NEEDS_PYTHON_DEPS=false
case "$BUILD_TARGET" in
  python|sdks|all) NEEDS_PYTHON_DEPS=true ;;
esac

if [ -z "$BUILD_PYTHON" ]; then
  if [ -x "$BUILD_ROOT/.venv/bin/python" ]; then
    BUILD_PYTHON="$BUILD_ROOT/.venv/bin/python"
  elif [ "$INSTALL_DEPS" = true ] && [ "$NEEDS_PYTHON_DEPS" = true ] && [ "$DRY_RUN" = false ]; then
    # Keep Python SDK build tools out of externally managed system installations.
    python3 -m venv "$BUILD_ROOT/.venv"
    BUILD_PYTHON="$BUILD_ROOT/.venv/bin/python"
  else
    BUILD_PYTHON=python3
  fi
fi

export PYTHON="$BUILD_PYTHON"
exec "$BUILD_PYTHON" "$BUILD_ROOT/build.py" "$@"
