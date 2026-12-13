"""Private directory session storage shared with the JavaScript and Rust SDKs."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import secrets
import stat
import threading

MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024
MAX_SHARED_REVISION = 9_007_199_254_740_991


def _key(tenant: str, identity: str) -> str:
    if not isinstance(tenant, str) or not isinstance(identity, str):
        raise ValueError('Session tenant and ID must be strings.')
    digest = hashlib.sha256()
    for value in (tenant, identity):
        encoded = value.encode('utf-8')
        digest.update(len(encoded).to_bytes(8, 'big'))
        digest.update(encoded)
    return digest.hexdigest()


def _legacy_node_key(tenant: str, identity: str) -> str:
    encoded = json.dumps([tenant, identity], ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


class DirectorySessionStore:
    """Filesystem-backed SessionStore interoperable with JavaScript and Rust.

    All runtimes must use the same private directory. Leases are create-only and
    stale owners are never recovered automatically.
    """

    def __init__(self, root):
        self.root = Path(root).absolute()
        self.owners = {}
        self.lock = threading.RLock()

    def _directory(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        metadata = self.root.lstat()
        if not stat.S_ISDIR(metadata.st_mode) or stat.S_ISLNK(metadata.st_mode):
            raise PermissionError('Session root must be a real private directory.')
        if os.name != 'nt' and metadata.st_mode & 0o077:
            raise PermissionError('Session directory must have mode 0700.')

    def _path(self, key, suffix):
        return self.root / (key + suffix)

    @staticmethod
    def _private_file(file):
        metadata = file.lstat()
        if not stat.S_ISREG(metadata.st_mode) or stat.S_ISLNK(metadata.st_mode):
            raise PermissionError('Session file must be a regular, non-symlink file.')
        if os.name != 'nt' and metadata.st_mode & 0o077:
            raise PermissionError('Session file must have mode 0600.')
        return metadata

    def _read_owner(self, key):
        file = self._path(key, '.lock')
        self._private_file(file)
        return file.read_text(encoding='utf-8')

    def acquire(self, tenant, identity, owner):
        with self.lock:
            self._directory()
            key = _key(tenant, identity)
            legacy = _legacy_node_key(tenant, identity)
            if legacy != key:
                try:
                    self._private_file(self._path(legacy, '.lock'))
                    return False
                except FileNotFoundError:
                    pass
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
            owner_bytes = owner.encode('utf-8')
            try:
                descriptor = os.open(self._path(key, '.lock'), flags, 0o600)
            except FileExistsError:
                return False
            try:
                with os.fdopen(descriptor, 'wb', closefd=False) as stream:
                    stream.write(owner_bytes)
                    stream.flush()
                    os.fsync(stream.fileno())
            except BaseException:
                try:
                    os.unlink(self._path(key, '.lock'))
                except FileNotFoundError:
                    pass
                raise
            finally:
                os.close(descriptor)
            self.owners[(tenant, identity)] = owner
            return True

    def release(self, tenant, identity, owner):
        with self.lock:
            if self.owners.get((tenant, identity)) != owner:
                return
            key = _key(tenant, identity)
            if self._read_owner(key) != owner:
                raise RuntimeError('Session lease owner changed.')
            os.unlink(self._path(key, '.lock'))
            del self.owners[(tenant, identity)]

    def load(self, tenant, identity):
        with self.lock:
            self._directory()
            keys = dict.fromkeys((_key(tenant, identity), _legacy_node_key(tenant, identity)))
            for key in keys:
                file = self._path(key, '.json')
                try:
                    metadata = self._private_file(file)
                except FileNotFoundError:
                    continue
                if metadata.st_size > MAX_SNAPSHOT_BYTES:
                    raise ValueError('Session snapshot exceeds the 16 MiB storage limit.')
                return json.loads(file.read_text(encoding='utf-8'))
            return None

    def save(self, tenant, identity, state, revision):
        with self.lock:
            key = _key(tenant, identity)
            owner = self.owners.get((tenant, identity))
            if not owner or self._read_owner(key) != owner:
                raise ValueError('Save requires the current session lease.')
            previous = self.load(tenant, identity)
            if (previous.get('revision', 0) if isinstance(previous, dict) else 0) != revision:
                raise ValueError('Session revision conflict.')
            if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0 or revision >= MAX_SHARED_REVISION:
                raise ValueError('Invalid session revision.')
            snapshot = dict(state)
            snapshot['revision'] = revision + 1
            contents = json.dumps(snapshot, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf-8')
            if len(contents) > MAX_SNAPSHOT_BYTES:
                raise ValueError('Session snapshot exceeds the 16 MiB storage limit.')
            target = self._path(key, '.json')
            temporary = self._path(key, '.' + secrets.token_hex(16) + '.tmp')
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
            descriptor = os.open(temporary, flags, 0o600)
            try:
                with os.fdopen(descriptor, 'wb', closefd=False) as stream:
                    stream.write(contents)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, target)
                if os.name != 'nt':
                    directory_fd = os.open(self.root, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
                    try:
                        os.fsync(directory_fd)
                    finally:
                        os.close(directory_fd)
            except BaseException:
                try:
                    os.unlink(temporary)
                except FileNotFoundError:
                    pass
                raise
            finally:
                os.close(descriptor)
            return revision + 1
