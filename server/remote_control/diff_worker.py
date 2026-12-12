"""Bounded task diff renderer; runs only inside a no-network review container."""
from __future__ import annotations

import difflib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys


ROOT = Path('/workspace')
MAX_BYTES = 1024 * 1024
MAX_FILES = 500
SHA = re.compile(r'^[0-9a-f]{40}(?:[0-9a-f]{24})?$')
ENV = {
    'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
    'HOME': '/tmp',
    'GIT_CONFIG_NOSYSTEM': '1',
    'GIT_CONFIG_GLOBAL': os.devnull,
    'GIT_TERMINAL_PROMPT': '0',
    'GIT_OPTIONAL_LOCKS': '0',
}


def git(args, *, limit=MAX_BYTES, timeout=30):
    command = ['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--no-pager', *args]
    process = subprocess.Popen(command, cwd=ROOT, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill(); process.communicate()
        raise ValueError('Diff generation timed out') from None
    if process.returncode or len(output) > limit:
        raise ValueError('Could not inspect task changes')
    return output


def path_text(value):
    return value.encode('unicode_escape', errors='backslashreplace').decode('ascii').replace(' ', '\\040')


def safe_untracked(raw):
    try:
        value = os.fsdecode(raw)
    except UnicodeError:
        return None
    pure = PurePosixPath(value.replace('\\', '/'))
    if pure.is_absolute() or '..' in pure.parts or not pure.parts or pure.parts[0] == '.git':
        return None
    candidate = ROOT
    for part in pure.parts[:-1]:
        candidate = candidate / part
        if candidate.is_symlink() or not candidate.is_dir():
            return None
    candidate = candidate / pure.parts[-1]
    try:
        mode = candidate.lstat().st_mode
    except OSError:
        return None
    if not (stat.S_ISREG(mode) or stat.S_ISLNK(mode)):
        return None
    return value, candidate, mode


def read_regular(path, max_bytes):
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(path, flags)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > max_bytes:
            raise ValueError('A new task file exceeds the 1 MiB diff limit')
        chunks = []
        size = 0
        while True:
            chunk = os.read(fd, min(65536, max_bytes - size + 1))
            if not chunk:
                break
            chunks.append(chunk); size += len(chunk)
            if size > max_bytes:
                raise ValueError('A new task file exceeds the 1 MiB diff limit')
        return b''.join(chunks)
    finally:
        os.close(fd)


def untracked_patch(paths, remaining):
    chunks = []
    used = 0
    shown = []
    for raw in paths:
        item = safe_untracked(raw)
        if not item:
            continue
        value, path, mode = item
        header = path_text(value)
        shown.append(header)
        if stat.S_ISLNK(mode):
            target = os.readlink(path)
            target = target.encode('unicode_escape', errors='backslashreplace').decode('ascii')
            chunk = 'diff --git a/%s b/%s\nnew file mode 120000\n@@ symlink target @@\n+%s\n' % (header, header, target)
        else:
            content = read_regular(path, remaining - used)
            used += len(content)
            if b'\0' in content:
                chunk = 'diff --git a/%s b/%s\nnew file mode 100644\nBinary file added\n' % (header, header)
            else:
                text = content.decode('utf-8', errors='replace')
                lines = text.splitlines(keepends=True)
                if lines and not lines[-1].endswith(('\n', '\r')):
                    lines[-1] += '\n'
                chunk = 'diff --git a/%s b/%s\nnew file mode 100644\n' % (header, header)
                chunk += ''.join(difflib.unified_diff([], lines, fromfile='/dev/null', tofile='b/' + header, lineterm='\n'))
        chunks.append(chunk)
        if sum(len(item.encode('utf-8')) for item in chunks) > remaining:
            raise ValueError('Diff exceeds the 1 MiB review limit')
    return ''.join(chunks), shown


def render(base_commit):
    if not isinstance(base_commit, str) or not SHA.fullmatch(base_commit):
        raise ValueError('Invalid task base commit')
    tracked = git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', base_commit, '--'])
    tracked_names = git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', base_commit, '--'], limit=512 * 1024)
    untracked_names = git(['ls-files', '--others', '--exclude-standard', '-z'], limit=512 * 1024)
    paths = {path_text(os.fsdecode(value)) for value in (tracked_names + b'\0' + untracked_names).split(b'\0') if value}
    if len(paths) > MAX_FILES:
        raise ValueError('Task changed more than 500 files')
    extra, extra_paths = untracked_patch([value for value in untracked_names.split(b'\0') if value], MAX_BYTES - len(tracked))
    raw = tracked.decode('utf-8', errors='replace') + extra
    if len(raw.encode('utf-8')) > MAX_BYTES:
        raise ValueError('Diff exceeds the 1 MiB review limit')
    return {'ok': True, 'patch': raw, 'files': sorted(paths), 'fileCount': len(paths), 'truncated': False}


def main():
    try:
        if len(sys.argv) != 2:
            raise ValueError('Invalid diff request')
        result = render(sys.argv[1])
    except Exception as error:
        result = {'ok': False, 'error': str(error)[:300] or 'Diff generation failed'}
    sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(',', ':')) + '\n')
    sys.stdout.flush()


if __name__ == '__main__':
    main()
