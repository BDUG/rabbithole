#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
Usage: run-profile-example.sh PROFILE_FILE DEFAULT_COMMANDS [--workspace DIR] [GOAL...]

Run a portable Agent Profile in a fresh temporary workspace below the current
directory. Pass --workspace DIR to use an existing workspace instead. Set
RABBITHOLE_EXAMPLE_ALLOWED_COMMANDS to seed the comma-separated executable
allowlist shown by the interactive prompt. If GOAL is omitted, the launcher
asks for it.
EOF
}

if (( $# < 2 )); then
  usage
  exit 64
fi

profile_file=$1
default_commands=$2
shift 2
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_root=$(cd -- "$script_dir/../../../../" && pwd -P)
profile_path=$script_dir/$profile_file
cli_path=$repo_root/codingagentlib/vscode/src/cli.cjs

if [[ ! -f $profile_path ]]; then
  printf 'Profile file does not exist: %s\n' "$profile_path" >&2
  exit 66
fi
if [[ ! -f $cli_path ]]; then
  printf 'RabbitHole CLI entry point does not exist: %s\n' "$cli_path" >&2
  exit 66
fi
if ! command -v node >/dev/null 2>&1; then
  printf 'Node.js is required to run the RabbitHole CLI.\n' >&2
  exit 69
fi

if [[ ! -r /dev/tty ]]; then
  printf 'Run this profile launcher from an interactive terminal to provide missing values and review its command and edit settings.\n' >&2
  exit 69
fi

read_tty() {
  printf '%s' "$1" >&2
  if ! IFS= read -r response < /dev/tty; then
    printf '\nCould not read the profile settings from the terminal.\n' >&2
    exit 69
  fi
}

if [[ ${1:-} == --workspace ]]; then
  shift
  if (( $# > 0 )); then
    workspace_arg=$1
    shift
  else
    read_tty 'Workspace path (leave blank for a temporary workspace): '
    workspace_arg=$response
  fi
  while [[ -n $workspace_arg && ! -d $workspace_arg ]]; do
    printf 'Workspace directory does not exist: %s\n' "$workspace_arg" >&2
    read_tty 'Enter an existing workspace path, or leave blank for a temporary workspace: '
    workspace_arg=$response
  done
  if [[ -n $workspace_arg ]]; then
    workspace_path=$(cd -- "$workspace_arg" && pwd -P)
  fi
elif (( $# >= 2 )) && [[ -d $1 ]]; then
  # Preserve the older positional WORKSPACE GOAL form.
  workspace_path=$(cd -- "$1" && pwd -P)
  shift
fi

goal=$*
while [[ -z $goal ]]; do
  read_tty 'Goal for this profile run: '
  goal=$response
  if [[ -z $goal ]]; then
    printf 'A goal is required.\n' >&2
  fi
done

if [[ -z ${workspace_path:-} ]]; then
  workspace_path=$(mktemp -d "$PWD/rabbithole-profile-example.XXXXXX")
  printf 'Created temporary example workspace: %s\n' "$workspace_path" >&2
fi

prompt_yes_no() {
  local prompt=$1 default=$2 answer suffix
  if [[ $default == true ]]; then suffix='[Y/n]'; else suffix='[y/N]'; fi
  while true; do
    read_tty "$prompt $suffix "
    answer=$response
    answer=${answer#"${answer%%[![:space:]]*}"}
    answer=${answer%"${answer##*[![:space:]]}"}
    case $answer in
      '' ) [[ $default == true ]] && return 0 || return 1 ;;
      y|Y|yes|YES|Yes ) return 0 ;;
      n|N|no|NO|No ) return 1 ;;
      * ) printf 'Please answer yes or no.\n' >&2 ;;
    esac
  done
}

profile_defaults=$(node -e 'const fs=require("node:fs"); const p=JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const d=p.runDefaults || {}; process.stdout.write([d.allowEdits === true, d.allowCommands === true].join("\t"));' "$profile_path")
IFS=$'\t' read -r profile_edit_default profile_commands_default <<< "$profile_defaults"

command_csv=${RABBITHOLE_EXAMPLE_ALLOWED_COMMANDS:-$default_commands}
trimmed_csv=${command_csv#"${command_csv%%[![:space:]]*}"}
trimmed_csv=${trimmed_csv%"${trimmed_csv##*[![:space:]]}"}
if [[ $trimmed_csv == none || $trimmed_csv == NONE || $trimmed_csv == None ]]; then
  command_csv=''
  allow_commands=false
else
  command_csv=$trimmed_csv
  allow_commands=$profile_commands_default
fi
if [[ $allow_commands == true ]]; then
  printf 'Default command permission: enabled; executable allowlist: %s\n' "${command_csv:-none}" >&2
else
  printf 'Default command permission: disabled; executable allowlist: %s\n' "${command_csv:-none}" >&2
fi
if ! prompt_yes_no 'Use these default command settings?' true; then
  read_tty 'Enter comma-separated executable names, or "none" to disable commands: '
  command_csv=$response
  trimmed_csv=${command_csv#"${command_csv%%[![:space:]]*}"}
  trimmed_csv=${trimmed_csv%"${trimmed_csv##*[![:space:]]}"}
  case $trimmed_csv in
    none|NONE|None ) command_csv=''; allow_commands=false ;;
    '' ) printf 'Enter at least one executable name or "none".\n' >&2; exit 64 ;;
    * ) command_csv=$trimmed_csv; allow_commands=true ;;
  esac
fi

if [[ $profile_edit_default == true ]]; then
  printf 'Default edit allowance: enabled\n' >&2
else
  printf 'Default edit allowance: disabled\n' >&2
fi
if prompt_yes_no 'Allow the agent to edit files?' "$profile_edit_default"; then
  allow_edits=true
else
  allow_edits=false
fi

command_args=()
if [[ $allow_commands == true ]]; then
  if [[ $command_csv == ,* || $command_csv == *, || $command_csv == *,,* ]]; then
    printf 'The executable allowlist must not contain empty entries.\n' >&2
    exit 64
  fi
  IFS=, read -r -a allowed_commands <<< "$command_csv"
  for executable in "${allowed_commands[@]}"; do
    executable=${executable#"${executable%%[![:space:]]*}"}
    executable=${executable%"${executable##*[![:space:]]}"}
    if [[ ! $executable =~ [^[:space:]] ]]; then
      printf 'The executable allowlist must not contain empty entries.\n' >&2
      exit 64
    fi
    command_args+=(--allow-command "$executable")
  done
  if (( ${#command_args[@]} == 0 )); then
    printf 'Command permission requires at least one executable name.\n' >&2
    exit 64
  fi
else
  command_csv=''
fi

profile_temp_dir=$(mktemp -d)
trap 'rm -rf -- "$profile_temp_dir"' EXIT
effective_profile_path=$profile_temp_dir/profile.json
node - "$profile_path" "$effective_profile_path" "$allow_edits" "$allow_commands" <<'NODE'
const fs = require('node:fs');
const [source, destination, allowEdits, allowCommands] = process.argv.slice(2);
const profile = JSON.parse(fs.readFileSync(source, 'utf8'));
profile.runDefaults = { ...(profile.runDefaults || {}), allowEdits: allowEdits === 'true', allowCommands: allowCommands === 'true' };
fs.writeFileSync(destination, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
NODE

if node "$cli_path" --workspace "$workspace_path" "${command_args[@]}" \
  run --mode build --profile "$effective_profile_path" --goal "$goal"; then
  run_status=0
else
  run_status=$?
fi
rm -rf -- "$profile_temp_dir"
trap - EXIT
exit "$run_status"
