#!/usr/bin/env python3
"""Run the separate, self-hosted remote Coding Agent control service."""
from __future__ import annotations

import argparse
import fcntl
import os
import signal
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server.remote_control.config import RemoteConfig
from server.remote_control.http import RemoteControlServer
from server.remote_control.runner import DockerTaskRunner
from server.remote_control.store import RemoteTaskStore


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, help='Private remote-control JSON config')
    parser.add_argument('--check-config', action='store_true', help='Validate configuration, provider route and rootless Docker image, then exit')
    parser.add_argument('--revoke-sessions', action='store_true', help='Revoke every paired browser session and exit')
    args = parser.parse_args(argv)
    lock_fd = None
    runner = None
    server = None
    serving = None
    serving_started = False
    try:
        config = RemoteConfig.load(args.config)
        store = RemoteTaskStore(config.database, config.bootstrap_token)
        if args.revoke_sessions:
            store.revoke_all_sessions()
            print('All paired remote-control sessions were revoked.')
            return 0
        lock_path = config.data_dir / '.service.lock'
        lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError('Another remote control service is using this data directory') from error
        runner = DockerTaskRunner(config, store)
        runner.preflight()
        if args.check_config:
            print('Remote control configuration is valid.')
            print('Workspaces: ' + ', '.join(sorted(config.workspaces)))
            print('Worker pool: %d container(s).' % config.max_workers)
            print('Sandbox image is available and the Docker daemon is rootless.')
            return 0
        runner.reconcile_containers()
        interrupted = store.reconcile_after_restart()
        runs_dir = config.data_dir / 'runs'
        if runs_dir.is_dir() and not runs_dir.is_symlink():
            for path in runs_dir.iterdir():
                if path.name.startswith('.clone-') and path.is_dir() and not path.is_symlink():
                    import shutil
                    shutil.rmtree(path, ignore_errors=True)
                elif path.name.endswith('-run.json') and path.is_file() and not path.is_symlink():
                    try: path.unlink()
                    except OSError: pass
        server = RemoteControlServer((config.host, config.port), config, store, runner)
        runner.start()
        serving = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.5},
                                   name='remote-control-http', daemon=True)
        serving.start()
        serving_started = True
        stop = threading.Event()
        def request_stop(*_):
            stop.set()
        signal.signal(signal.SIGINT, request_stop)
        signal.signal(signal.SIGTERM, request_stop)
        print('Remote Agent Control listening on %s:%d with %d worker(s) (%d interrupted task(s) require inspection).' %
              (config.host, config.port, config.max_workers, interrupted), flush=True)
        stop.wait()
        return 0
    except (ValueError, OSError, RuntimeError) as error:
        print('Remote control service could not start: %s' % str(error)[:500], file=sys.stderr)
        return 2
    finally:
        try:
            if server is not None and serving_started:
                server.shutdown()
        finally:
            try:
                if runner is not None:
                    runner.close()
            finally:
                try:
                    if server is not None:
                        server.server_close()
                finally:
                    try:
                        if serving_started and serving is not None:
                            serving.join(timeout=3)
                    finally:
                        if lock_fd is not None:
                            os.close(lock_fd)


if __name__ == '__main__':
    raise SystemExit(main())
