"""Create and reopen clean, task-specific Git clones."""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def _git_env():
    return {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
        'HOME': os.environ.get('HOME', '/nonexistent'),
        'GIT_CONFIG_NOSYSTEM': '1',
        'GIT_CONFIG_GLOBAL': os.devnull,
        'GIT_TERMINAL_PROMPT': '0',
        'GIT_LFS_SKIP_SMUDGE': '1',
        'GIT_OPTIONAL_LOCKS': '0',
    }


def _git(args, *, timeout=30, limit=2 * 1024 * 1024):
    command = [shutil.which('git') or 'git', '-c', 'core.hooksPath=/dev/null',
               '-c', 'core.fsmonitor=false', *args]
    process = subprocess.Popen(command, env=_git_env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill(); process.communicate()
        raise ValueError('Git task workspace operation timed out') from None
    if len(out) > limit:
        raise ValueError('Git task workspace response exceeded its limit')
    return process.returncode, out


def _assert_clean_source(path):
    code, stdout = _git(['-C', str(path), 'status', '--porcelain', '--untracked-files=all'], limit=128 * 1024)
    if code or stdout.strip():
        raise ValueError('Registered workspace must have a clean Git checkout before a task starts')
    code, stdout = _git(['-C', str(path), 'rev-parse', '--verify', 'HEAD'], limit=256)
    if code:
        raise ValueError('Registered workspace has no current Git commit')
    commit = stdout.decode('ascii', errors='strict').strip()
    if len(commit) not in (40, 64) or any(char not in '0123456789abcdef' for char in commit):
        raise ValueError('Registered workspace returned an invalid Git commit')
    return commit


def prepare_task_workspace(config, task):
    """Create or reopen the task's private clone and its independent session state."""
    workspace = config.safe_workspace(task['workspace_id'])
    runs = config.data_dir / 'runs'
    if runs.is_symlink():
        raise ValueError('Remote task run directory cannot be a symlink')
    runs.mkdir(mode=0o700, exist_ok=True)
    if runs.resolve() != config.data_dir.resolve() / 'runs':
        raise ValueError('Remote task run directory is outside private storage')
    task_root = runs / task['id']
    state_root = runs / (task['id'] + '-state')
    if not task['id'].isalnum() or len(task['id']) != 32:
        raise ValueError('Invalid internal task identity')

    if task.get('workdir'):
        if Path(task['workdir']).absolute() != task_root or Path(task.get('state_dir') or '').absolute() != state_root:
            raise ValueError('Saved task directories do not match their task identity')
        if task_root.is_symlink() or state_root.is_symlink() or not task_root.is_dir() or not state_root.is_dir():
            raise ValueError('Saved task workspace or session state is unavailable')
        if (task_root / '.git').is_symlink() or not (task_root / '.git').is_dir():
            raise ValueError('Saved task Git clone is unavailable')
        return task_root, state_root, task['base_commit']

    if task_root.exists() or task_root.is_symlink() or state_root.exists() or state_root.is_symlink():
        raise ValueError('An unregistered task directory already exists; inspect it before proceeding')
    base_commit = _assert_clean_source(workspace.path)
    staging_parent = Path(tempfile.mkdtemp(prefix='.clone-', dir=runs))
    staging = staging_parent / 'workspace'
    state_staging = staging_parent / 'state'
    try:
        code, _ = _git(['clone', '--no-hardlinks', '--no-checkout', '--no-tags', str(workspace.path), str(staging)], timeout=180)
        if code:
            raise ValueError('Could not clone the registered Git workspace')
        code, _ = _git(['-C', str(staging), 'checkout', '--force', '-B', 'task/' + task['id'], base_commit], timeout=120)
        if code:
            raise ValueError('Could not prepare the task branch')
        _git(['-C', str(staging), 'remote', 'remove', 'origin'])
        _git(['-C', str(staging), 'config', 'core.hooksPath', '/dev/null'])
        os.chmod(staging, 0o700)
        state_staging.mkdir(mode=0o700)
        os.replace(staging, task_root)
        try:
            os.replace(state_staging, state_root)
        except BaseException:
            # Publishing the clone before its session state must not leave a
            # half-initialized task that cannot be safely resumed or retried.
            if not task_root.is_symlink():
                shutil.rmtree(task_root)
            raise
        return task_root, state_root, base_commit
    finally:
        shutil.rmtree(staging_parent, ignore_errors=True)
