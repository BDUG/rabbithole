# Local relay and LFM3 launcher

`localrelayinference.sh` starts an owned loopback relay and pinned Hugging Face
LFM3 through Lighter, adapts relay routing and RabbitHole settings, and keeps both
services running until stopped. It offers a configuration backup first. A yes
answer prompts for a filename; the archive is created through `configmanager.sh`
before settings change. No/EOF skips optional backup; failed requested backup
aborts configuration changes. Explicit noninteractive options remain available.

## Invariants and acceptance

- Default Lighter source/model revisions are immutable. Existing trusted binaries
  may be supplied; otherwise build the pinned official source in a private cache.
- Bind only to loopback. Do not attach to/kill an unrelated process occupying a
  port. Shutdown and failed startup reap owned relay/model processes.
- Preserve provider keys and unrelated catalogue entries. Adapt Default and text
  routes to LFM3; retain non-text overrides and enforce text-only LFM3 capability.
- Adapt the editor through its private configuration bridge, covering effective
  scope overrides. Remove model-purpose/handoff endpoint overrides that would
  bypass the selected local relay; preserve credentials and tool permissions.
- Configure explicit context/output bounds, inference and readiness timeouts;
  persist a credential-free launch report for inspection and subsequent backups.
- Test prompts/filenames, backup-before-mutation/failure, route/settings changes,
  subprocess cleanup, a real pinned-model relay request and actual editor settings.
- `docs/LOCALRELAYINFERENCE.md` documents every launcher and adapted editor parameter,
  with actual VS Code screenshots and captions identifying the tested setup.
  Screenshots use disposable profiles and fixture settings, never live API keys.
- Maintain configuration inventory, SDK documentation and observed status evidence.

The launcher verifies a real `/api/chat` response before adapting RabbitHole.
A failed chat preflight restores previous routes and leaves editor settings untouched.
`--once` requires `--no-vscode`: it stops the service, so its endpoint cannot
be saved as a running editor service. Keep the normal launcher terminal open.

- Offer a conservative CPU latency preset (256 total tokens, 64 output, 192 input,
  4 threads, 120-second inference timeout) in the startup prompt, separately from
  the pinned model maximum of 262144 input-plus-output tokens. Enter/EOF and
  noninteractive startup use the suggested preset; explicit limits override it.
- Display selected total/input/output limits, thread count and inference timeout.
  Describe one-to-two-minute latency as a tuning target, never a guarantee.
- Smaller input limits reject oversized requests; do not silently truncate editor
  instructions/tools/history. Document that full RabbitHole envelopes may need a
  larger context and a longer latency budget.
- Base the preset on observed local pinned-backend timings and identify benchmark
  workload, machine and contention limits in the status report. A short startup
  probe does not establish full-context latency or editor-turn success.

Interactive startup asks for total context, output tokens and CPU threads, in that
order. Explicit CLI values skip their individual prompts; `--max-input-tokens`
continues to skip total-context selection. Enter/EOF retains bounded defaults.
Noninteractive runs never add these prompts. Output must leave at least one input
token within total context/model capacity, and threads must be in 1..128. Invalid
interactive values are retried before configuration mutation. Chosen output/input
limits and thread count must reach the model catalogue, launch report and child
`RAYON_NUM_THREADS` environment respectively.
