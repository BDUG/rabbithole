#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)

if [[ -z ${OPENAI_API_KEY:-} ]]; then
  if [[ ! -r /dev/tty ]]; then
    printf 'Set OPENAI_API_KEY or run this example from an interactive terminal to enter it.\n' >&2
    exit 69
  fi
  printf 'OpenAI embedding API key: ' >&2
  if ! IFS= read -r -s api_key < /dev/tty; then
    printf '\nCould not read the API key from the terminal.\n' >&2
    exit 69
  fi
  printf '\n' >&2
  if [[ -z $api_key ]]; then
    printf 'An OpenAI embedding API key is required.\n' >&2
    exit 64
  fi
  export OPENAI_API_KEY="$api_key"
  unset api_key
fi

exec node "$script_dir/run-rag-target.cjs" "$@"
