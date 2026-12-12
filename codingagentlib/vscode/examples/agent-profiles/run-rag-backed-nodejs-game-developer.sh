#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
exec "$script_dir/run-profile-example.sh" rag-backed-nodejs-game-developer.agent-profile.json node,npm "$@"
