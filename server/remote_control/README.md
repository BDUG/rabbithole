# Remote Agent Control

This separate, self-hosted service keeps remote Coding Agent tasks running when
the browser and laptop disconnect. Its PWA exposes task status, active-run
steering, human follow-up, stop, and diff review. It does not expose the suite's loopback-only `/api/agent`
route, synchronize the VS Code board or a browser task board, merge/push a task branch, or
provide multi-user roles.

## Runtime requirements

- Linux host running the service as a dedicated, unprivileged user.
- Rootless Docker Engine available to that user.
- A local sandbox image referenced by an immutable `sha256` digest. The image
  must include Python 3, Git, and the build tools the registered projects need.
  The service never pulls images.
- A trusted HTTPS reverse proxy reachable only through the intended private or
  authenticated network. The service binds to `127.0.0.1` by default and
  enforces the exact public HTTPS origin.
- A private data directory outside all registered Git workspaces.
- A configured OpenAI-compatible provider endpoint/model and, when required,
  API key in the service environment.

Each task is cloned from a clean, administrator-registered local checkout. The
service removes the clone's origin remote and runs the Coding Agent loop inside
a task-specific container with no network, a read-only container root, no
capabilities, resource limits, and only the task workspace, session state, SDK
source, bounded run configuration, and model-broker socket mounted. The provider
API key stays in the host process. The model broker accepts requests only through
the task's Unix socket and enforces a model-call budget. Rootless Docker is a
required part of this containment boundary; Docker-group access on a shared
rootful daemon is not an equivalent setup.

## Configure

Create a private config file outside the repository. Workspace paths must be
absolute Git checkout roots, with no pending tracked or untracked changes. The
data directory and Git workspaces cannot overlap.

```json
{
  "dataDir": "/var/lib/tlal-remote-control",
  "database": "control.sqlite3",
  "sandboxImage": "registry.example/agent-runner@sha256:REPLACE_WITH_64_HEX_DIGEST",
  "workspaces": [
    { "id": "service", "name": "Service repository", "path": "/srv/git/service" }
  ]
}
```

Set the file to mode `0600`. The bootstrap token must be a random value of at
least 32 characters. It is not written to the database or UI files.

```sh
export REMOTE_CONTROL_ORIGIN=https://agents.example.com
export REMOTE_CONTROL_BOOTSTRAP_TOKEN='replace-with-a-random-48-byte-token'
export REMOTE_CONTROL_MODEL_ENDPOINT=https://api.openai.com/v1/chat/completions
export REMOTE_CONTROL_MODEL='your-configured-model-id'
export REMOTE_CONTROL_MODEL_API_KEY='provider-api-key'
export REMOTE_CONTROL_MAX_WORKERS=2
python3 server/remote_control_server.py --config /etc/tlal-remote-control.json --check-config
python3 server/remote_control_server.py --config /etc/tlal-remote-control.json
```

The provider endpoint, model, key, and bootstrap token come from the host
environment. Never put them in the JSON file, task request, reverse-proxy
configuration, app storage, or sandbox image. Use `--revoke-sessions` to sign
out every paired browser. Rotating the bootstrap token requires restarting the
service with the new value. The reverse proxy must terminate TLS, forward only
to the loopback service, and avoid request/body/access logging for this control
origin; the application itself intentionally does not write access logs.

For the systemd user unit, put the same values in
`~/.config/tlal-remote-control.env` as one `NAME=value` assignment per line
(without the shell `export` keyword), then set the file to mode `0600`.

ConfigManager includes the named `REMOTE_CONTROL_*` and `DOCKER_HOST`
environment values, plus `~/.config/tlal-remote-control.env`. The private JSON
config may be stored elsewhere; include that file explicitly in a backup:

```sh
python3 scripts/configmanager.py collect /var/backups/tlal-remote-control.zip \
  --include remote-control=/etc/tlal-remote-control.json
```

The archive is a plain ZIP and contains the selected credentials. Keep it private
and map the external config file to its intended destination when restoring.

The supervisor runs two containers concurrently by default. Set
`REMOTE_CONTROL_MAX_WORKERS` to an integer from 1 to 8 to match the host's
available memory and CPU; each active task is separately limited to 2 GiB and
2 CPUs by default. Queue entries beyond the active worker limit remain queued.

For an unattended rootless-Docker host, the example
[systemd user unit](remote-agent-control.service) restarts the controller after
failure and keeps it alive after logout when user lingering is enabled. Copy it
to `~/.config/systemd/user/remote-agent-control.service`, update the repository
path and config locations, create the environment file with mode `0600`, then
run `systemctl --user daemon-reload` and
`systemctl --user enable --now remote-agent-control.service`. Enable lingering
for the service account with `sudo loginctl enable-linger <account>`. The
service and rootless Docker daemon must run as the same unprivileged user; the
unit points Docker at that user's default socket. `PrivateTmp=false` lets the
rootless daemon mount the per-run model-broker socket created under `/tmp`.

Build the task image from the supplied [Dockerfile](Dockerfile), passing a
trusted base image pinned by digest. Install project-specific toolchains and
dependency caches into that image when a repository needs them: task containers
have no network, and runtime image pulls or package installs are not allowed.

## PWA workflow

Open the configured HTTPS origin on desktop or mobile, pair with the bootstrap
token, then create a task draft. Saving a draft does not start work. The PWA
shows the repository, edit/command permissions, step budget and time limit before
explicitly approving a run. While running, send steering text for the next model
step (up to eight notes of 4,000 characters each); it will not interrupt a tool
already executing or restart a stopped task.
A question answer is saved without resuming; choose **Approve resume** to start a
new container using the persisted session. After a run, review the bounded,
secret-redacted diff and record **Accept**,
**Request changes**, or **Reject**. Review is bound to the displayed diff hash.
Accepting is not a Git merge or publication action.

The PWA session cookie is Secure, HttpOnly, SameSite=Strict and expires after 12
hours. API data is never cached by the service worker. Polling updates run while
the PWA is open; closing the page does not stop the server worker. Browser push
notifications, board synchronization, managed VM backends, merge/publish, and
high availability are not implemented yet.

## Current qualification boundary

The API and queue are single-account and single-node. A service restart stops and
removes task containers, marks active or queued work interrupted, and requires
inspection before retry. The registered source checkout must be clean when a
new task starts. Task clones and session snapshots persist in the private data
directory. The sandbox image is host-selected and digest-pinned; image contents,
installed toolchains, reverse-proxy policy, provider availability, and rootless
Docker isolation require deployment-specific verification. A unit-test runner
stub does not prove OS isolation or overnight reliability.

## Local checks

Run the service and browser-interface fixtures from the repository root:

```sh
python3 -W error::ResourceWarning -m unittest server.remote_control_test
node server/remote_control_browser_test.cjs # requires Playwright and Chromium
```

The Python suite exercises storage, configuration guards, task transitions,
HTTP origin/session behavior, bounded diff generation, and the model-call
budget. The Chromium check exercises the production PWA at a 390-pixel mobile
viewport against a mocked API; it does not qualify a deployed phone, HTTPS
proxy, Docker isolation, or overnight reliability.
