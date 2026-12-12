#!/usr/bin/env python3
"""Verify a digest-pinned Docker task stops after its relay client is killed."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def container_for_workspace(workspace: Path) -> str | None:
    result = subprocess.run(
        ["docker", "ps", "-aq", "--filter", "name=suite-agent-"],
        check=True, capture_output=True, text=True, timeout=5,
    )
    for container_id in result.stdout.splitlines():
        try:
            inspected = subprocess.run(
                ["docker", "inspect", "--format", "{{json .Mounts}}", container_id],
                check=True, capture_output=True, text=True, timeout=5,
            )
        except subprocess.CalledProcessError:
            # A different suite-agent container may exit between `ps` and
            # `inspect`; it cannot be the still-running task we are tracking.
            continue
        mounts = json.loads(inspected.stdout)
        if any(Path(mount["Source"]).resolve() == workspace and mount["Destination"] == "/workspace"
               for mount in mounts):
            name = subprocess.run(
                ["docker", "inspect", "--format", "{{.Name}}", container_id],
                check=True, capture_output=True, text=True, timeout=5,
            ).stdout.strip().lstrip("/")
            return name
    return None


def run_child(image: str, workspace: Path) -> int:
    from codingagentlib.python.docker_sandbox import DockerSandbox

    sandbox = DockerSandbox(workspace, default_image=image, allowed_images=[image],
                            allow_network=False, require_digest=True)
    result = sandbox.run_task(
        ["-c", "from pathlib import Path; import time; Path('watchdog-started.txt').write_text('started'); time.sleep(120)"],
        entrypoint="python3", watchdog_seconds=8, timeout=35,
    )
    print(json.dumps(result))
    return 0 if result.get("timedOut") or result.get("exitCode") == 124 else 1


def verify(image: str) -> None:
    from codingagentlib.python.docker_sandbox import DockerSandbox, validate_image

    image = validate_image(image)
    if "@sha256:" not in image:
        raise ValueError("Pass an image pinned by @sha256:<64 hex digits>.")
    with tempfile.TemporaryDirectory(prefix="suite-docker-watchdog-") as temporary:
        workspace = Path(temporary).resolve()
        sandbox = DockerSandbox(workspace, default_image=image, allowed_images=[image],
                                allow_network=False, require_digest=True)
        if not sandbox.image_available():
            raise RuntimeError("The digest-pinned image is not available locally; image pulls are disabled.")
        if not sandbox.watchdog_available():
            raise RuntimeError("The image cannot run the required Python watchdog.")
        marker = workspace / "watchdog-started.txt"
        child = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--child", "--image", image,
             "--workspace", str(workspace)],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        name = None
        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline and child.poll() is None:
                if marker.is_file():
                    name = container_for_workspace(workspace)
                    if name:
                        break
                time.sleep(0.1)
            if not name:
                raise RuntimeError("The sandboxed task did not start in its container.")

            # Kill only the relay-side client process. The Docker daemon owns the
            # task, so the in-container deadline must stop it independently.
            child.kill()
            child.wait(timeout=5)
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline and container_for_workspace(workspace):
                time.sleep(0.25)
            if container_for_workspace(workspace):
                raise RuntimeError("The task container remained after its watchdog deadline.")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)
            leftover = container_for_workspace(workspace)
            if leftover:
                subprocess.run(["docker", "rm", "--force", leftover],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=10, check=False)
    print("PASS: killed the relay-side Docker client; the in-container watchdog stopped the task and Docker removed its container.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True, help="locally available SHA-256-pinned image")
    parser.add_argument("--workspace", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        if args.child:
            if not args.workspace:
                parser.error("--child requires --workspace")
            return run_child(args.image, args.workspace.resolve())
        verify(args.image)
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
