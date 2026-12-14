# Isolated Docker agent default

This directory provides a starter image for the VS Code **Run Isolated Docker
Agent** command and the CLI `isolated-agent` command. It includes Git, Node.js,
npm and Python for common repository tasks. Add project-specific tools in a
reviewed derived image, then publish/build it and use its immutable
`IMAGE@sha256:DIGEST` reference.

Build locally with a trusted base pinned to its digest:

```sh
docker build \
  --build-arg BASE_IMAGE='debian:bookworm-slim@sha256:<verified-base-digest>' \
  -t rabbithole-agent:local .
```

Resolve the resulting image ID/digest using your container registry workflow
before running it. RabbitHole does not pull images for isolated runs.

Example command configuration for the VS Code prompt or CLI:

```json
{
  "image": "registry.example/rabbithole-agent@sha256:<verified-image-digest>",
  "command": "/bin/sh",
  "args": ["-lc", "node --version && python3 --version"]
}
```

For real agent execution, configure the image's own agent executable and
arguments. The workspace is mounted at `/workspace`; Docker networking is
disabled, the container root is read-only, `/tmp` is bounded, capabilities are
dropped, execution is non-root, and CPU, memory, process, time and output limits
are enforced. The workspace mount remains writable, so the agent can change or
delete workspace files. The extension requires the machine setting
`codingagent.allowDockerAgent` and a separate confirmation for each launch.
This launcher passes no host credentials or Docker socket into the container.
