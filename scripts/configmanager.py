"""Private, versioned configuration ZIPs. Standard library; never evaluates data."""
from __future__ import annotations
import argparse
import base64
import csv
import errno
from contextlib import closing, contextmanager
import hashlib
import fnmatch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import secrets
import shlex
import shutil
import sqlite3
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlencode, urlsplit, urlunsplit, unquote, quote
import webbrowser
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
INVENTORY = Path(__file__).with_name('configmanager-inventory.json')
LIMIT = 512 * 1024 * 1024
MAX_MEMBERS = 20000
MAX_MANIFEST_BYTES = 16 * 1024 * 1024
MAX_ZIP_DIRECTORY_BYTES = 32 * 1024 * 1024
MAX_ARCHIVE_BYTES = LIMIT + 64 * 1024 * 1024
AGE_OVERHEAD_BYTES = 1024 * 1024
FORMAT = 'tlal-configuration/v1'
NAME = re.compile(r'[A-Za-z0-9_.-]+\Z')
EXTENSION_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z')
WINDOWS_USER_SID = None


def secure_windows_path(path, *, directory=False):
    """Restrict a ConfigManager-owned file/directory to its user and SYSTEM."""
    if os.name != 'nt':
        return
    sid = windows_user_sid()
    target = os.fspath(path)
    if not directory:
        try:
            set_windows_private_file_acl(target, sid)
        except Exception as error:
            raise ValueError('Could not secure Windows private configuration ACL') from error
        return
    icacls = shutil.which('icacls')
    if not icacls:
        raise ValueError('Windows ACL tools are unavailable; private configuration cannot be secured')
    permissions = '(OI)(CI)F'
    try:
        # Manager-owned state may include journals created by older releases.
        # Reset and protect its subtree before granting access.
        subprocess.run([icacls, target, '/reset', '/T', '/C'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        subprocess.run([icacls, target, '/inheritance:r', '/T', '/C'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        subprocess.run([icacls, target, '/grant:r', f'*{sid}:{permissions}',
                        f'*S-1-5-18:{permissions}', '/T', '/C'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError('Could not secure Windows private configuration ACL') from error


def windows_user_sid():
    global WINDOWS_USER_SID
    if WINDOWS_USER_SID is None:
        whoami = shutil.which('whoami')
        if not whoami:
            raise ValueError('Windows ACL tools are unavailable; private configuration cannot be secured')
        try:
            result = subprocess.run([whoami, '/user', '/fo', 'csv', '/nh'], check=True,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
            rows = csv.reader(result.stdout.decode(errors='replace').splitlines())
            sid = next((row[1] for row in rows if len(row) >= 2 and
                        re.fullmatch(r'S-1-(?:[0-9]+-)*[0-9]+', row[1])), None)
        except (OSError, StopIteration, subprocess.SubprocessError, UnicodeError, csv.Error) as error:
            raise ValueError('Could not identify the Windows account for private ACLs') from error
        if not sid:
            raise ValueError('Could not identify the Windows account for private ACLs')
        WINDOWS_USER_SID = sid
    return WINDOWS_USER_SID


def set_windows_private_file_acl(path, sid):
    """Apply a protected DACL in-process instead of spawning icacls per file."""
    import ctypes
    advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)
    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    descriptor, acl = ctypes.c_void_p(), ctypes.c_void_p()
    present, defaulted = ctypes.c_int(), ctypes.c_int()
    convert = advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW
    convert.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32,
                        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint32)]
    convert.restype = ctypes.c_int
    if not convert(f'D:P(A;;FA;;;{sid})(A;;FA;;;SY)', 1, ctypes.byref(descriptor), None):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        get_dacl = advapi32.GetSecurityDescriptorDacl
        get_dacl.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int),
                             ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_int)]
        get_dacl.restype = ctypes.c_int
        if not get_dacl(descriptor, ctypes.byref(present), ctypes.byref(acl), ctypes.byref(defaulted)) or not present.value or not acl.value:
            raise RuntimeError('Private ACL descriptor has no DACL')
        apply_acl = advapi32.SetNamedSecurityInfoW
        apply_acl.argtypes = [ctypes.c_wchar_p, ctypes.c_int, ctypes.c_uint32,
                              ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        apply_acl.restype = ctypes.c_uint32
        result = apply_acl(path, 1, 0x00000004 | 0x80000000,
                           None, None, acl, None)
        if result:
            raise OSError(result, 'SetNamedSecurityInfoW failed')
    finally:
        kernel32.LocalFree.argtypes = [ctypes.c_void_p]
        kernel32.LocalFree.restype = ctypes.c_void_p
        kernel32.LocalFree(descriptor)


def private_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            secure_windows_path(temporary)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        if not callable(getattr(os, 'fchmod', None)):
            os.chmod(temporary, 0o600)
        os.replace(temporary, path)
        fsync_directory(path.parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def private_copy(source, path, limit=LIMIT):
    """Atomically copy a file with bounded memory and private temp permissions."""
    path = Path(path)
    if type(limit) is not int or limit < 0 or limit > LIMIT:
        raise ValueError('Invalid restore copy size limit')
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            secure_windows_path(temporary)
            source_fd = os.open(source, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
                                | getattr(os, 'O_NONBLOCK', 0))
            if not stat.S_ISREG(os.fstat(source_fd).st_mode):
                os.close(source_fd)
                raise ValueError('Restore journal source must be a regular file')
            with os.fdopen(source_fd, 'rb') as input_file:
                copied = 0
                while True:
                    chunk = input_file.read(1024 * 1024)
                    if not chunk:
                        break
                    copied += len(chunk)
                    if copied > limit:
                        raise ValueError('Restore copy exceeds size limit')
                    output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        fsync_directory(path.parent)
        return copied
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def file_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def ensure_private_directory(path):
    path = Path(path)
    if any(item.is_symlink() for item in [path, *path.parents]):
        raise ValueError('Restore transaction path contains a symbolic link')
    missing = []
    parent = path
    while not parent.exists() and parent != parent.parent:
        missing.append(parent)
        parent = parent.parent
    if parent.is_symlink() or not parent.is_dir():
        raise ValueError('Restore transaction parent must be a regular directory')
    for directory in reversed(missing):
        directory.mkdir(mode=0o700)
        fsync_directory(directory.parent)
    if os.name != 'nt':
        path.chmod(0o700)
    if path.is_symlink() or not path.is_dir():
        raise ValueError('Restore transaction directory must be a regular private directory')
    secure_windows_path(path, directory=True)
    return path


@contextmanager
def exclusive_restore_lock(path):
    path = Path(path)
    ensure_private_directory(path.parent)
    if path.is_symlink():
        raise ValueError('Restore lock must not be a symbolic link')
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('Restore lock must be a regular file')
        if hasattr(os, 'fchmod'):
            os.fchmod(fd, 0o600)
        else:
            os.chmod(path, 0o600)
        if os.name == 'nt':
            import msvcrt
            if os.fstat(fd).st_size == 0:
                os.write(fd, b'\0')
            while True:
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
                    break
                except OSError as error:
                    if error.errno not in {errno.EACCES, errno.EDEADLK}:
                        raise
                    time.sleep(0.1)
            try:
                yield
            finally:
                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def reject_pending_restore_transactions(root):
    root = Path(root)
    if any(item.is_symlink() for item in [root, *root.parents]):
        raise ValueError('Restore transaction path contains a symbolic link')
    if not root.exists():
        return
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Restore transaction directory is not a regular directory')
    if os.name != 'nt' and stat.S_IMODE(root.stat().st_mode) & 0o077:
        raise ValueError('Restore transaction directory permissions are too broad')
    if any(root.iterdir()):
        raise ValueError('Pending restore recovery exists; run restore without --dry-run first')


def fsync_directory(path):
    if os.name == 'nt':
        return
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def fsync_file(path):
    """Flush file data and metadata after permission changes or replacements."""
    with open_regular_read(path) as source:
        os.fsync(source.fileno())


def uses_windows_no_replace_rename():
    """Windows rename is atomic on-volume and refuses to replace a target."""
    return os.name == 'nt'


def publish_new_file(temporary, target):
    """Atomically publish a complete file without replacing an existing target."""
    if uses_windows_no_replace_rename():
        os.rename(temporary, target)
    else:
        # POSIX rename replaces an existing path, so use a same-directory hard
        # link for atomic no-replace publication on supported filesystems.
        os.link(temporary, target)


def set_file_mode_durable(path, mode):
    Path(path).chmod(mode)
    fsync_file(path)


def unlink_durable(path):
    """Make a deletion durable before its recovery journal can be removed."""
    path = Path(path)
    try:
        path.unlink()
    except FileNotFoundError:
        return
    fsync_directory(path.parent)


def stage_restore_transaction(root, writes, previous):
    root = ensure_private_directory(root)
    transaction = Path(tempfile.mkdtemp(prefix='restore-', dir=root))
    try:
        secure_windows_path(transaction, directory=True)
        records = []
        backup_total = 0
        for index, path in enumerate(writes):
            old_mode = previous[path]
            record = {'path': str(path), 'existed': old_mode is not None,
                      'mode': old_mode if old_mode is not None else 0o600,
                      'backup': None}
            if old_mode is not None:
                name = f'backup-{index}.bin'
                source_stat = path.lstat()
                if not stat.S_ISREG(source_stat.st_mode):
                    raise ValueError('Existing destination must be a regular file')
                if source_stat.st_size > LIMIT-backup_total:
                    raise ValueError('Existing destination exceeds restore backup size limit')
                copied = private_copy(path, transaction/name, LIMIT-backup_total)
                backup_total += copied
                record['backup'] = name
                record['sha256'] = file_sha256(transaction/name)
            records.append(record)
        private_write(transaction/'transaction.json', json.dumps({'format': 'tlal-configmanager-restore/v1', 'files': records}).encode())
        fsync_directory(transaction)
        fsync_directory(root)
        return transaction
    except BaseException:
        shutil.rmtree(transaction, ignore_errors=True)
        raise


def recover_restore_transactions(root, allowed_scopes):
    root = Path(root)
    if any(path.is_symlink() for path in [root, *root.parents]):
        raise ValueError('Restore transaction path contains a symbolic link')
    if not root.exists():
        return
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Restore transaction directory is not a regular directory')
    if os.name != 'nt' and stat.S_IMODE(root.stat().st_mode) & 0o077:
        raise ValueError('Restore transaction directory permissions are too broad')
    allowed = [Path(base).absolute() for base in allowed_scopes]
    for transaction in sorted(root.iterdir()):
        if transaction.is_symlink() or not transaction.is_dir():
            raise ValueError('Unexpected entry in restore transaction directory')
        committed = transaction/'committed'
        if committed.is_symlink():
            raise ValueError('Invalid restore transaction commit marker')
        if committed.exists():
            if not committed.is_file():
                raise ValueError('Invalid restore transaction commit marker')
            cleanup_committed_transaction(transaction, root)
            continue
        journal = transaction/'transaction.json'
        if journal.is_symlink():
            raise ValueError('Invalid interrupted restore journal')
        if not journal.exists():
            # A crash while staging happened before the durable journal, hence
            # no destination could have been changed by this transaction.
            shutil.rmtree(transaction)
            fsync_directory(root)
            continue
        document_value = document(journal)
        records = document_value.get('files') if isinstance(document_value, dict) else None
        if not isinstance(document_value, dict) or document_value.get('format') != 'tlal-configmanager-restore/v1' or not isinstance(records, list) or len(records) > 20000:
            raise ValueError('Invalid interrupted restore journal')
        seen = set()
        destinations = []
        for index, record in enumerate(records):
            if (not isinstance(record, dict) or not isinstance(record.get('path'), str)
                    or not Path(record['path']).is_absolute() or type(record.get('existed')) is not bool
                    or type(record.get('mode')) is not int or not 0 <= record['mode'] <= 0o777):
                raise ValueError('Invalid interrupted restore entry')
            destination = Path(record['path'])
            if os.path.normpath(str(destination)) != str(destination) or destination in seen:
                raise ValueError('Invalid interrupted restore destination')
            seen.add(destination)
            if not any(destination.is_relative_to(base) for base in allowed):
                raise ValueError('Interrupted restore needs the original destination mappings')
            if any(parent.is_symlink() for parent in [destination, *destination.parents]):
                raise ValueError('Interrupted restore destination contains a symbolic link')
            backup = record.get('backup')
            if record['existed']:
                expected = f'backup-{index}.bin'
                source = transaction/expected
                if backup != expected or source.is_symlink() or not source.is_file() or source.stat().st_size > LIMIT:
                    raise ValueError('Interrupted restore backup is missing or unsafe')
                if 'sha256' in record:
                    digest = hashlib.sha256()
                    with source.open('rb') as saved:
                        for chunk in iter(lambda: saved.read(1024 * 1024), b''):
                            digest.update(chunk)
                    if not isinstance(record['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', record['sha256']) or digest.hexdigest() != record['sha256']:
                        raise ValueError('Interrupted restore backup failed its integrity check')
            elif backup is not None:
                raise ValueError('Invalid interrupted restore backup reference')
            destinations.append((destination, record, transaction/backup if backup else None))
        failures = False
        for destination, record, backup in reversed(destinations):
            try:
                if record['existed']:
                    private_copy(backup, destination)
                    set_file_mode_durable(destination, record['mode'])
                else:
                    unlink_durable(destination)
            except Exception:
                failures = True
        if failures:
            raise ValueError('Interrupted restore rollback was incomplete; transaction journal retained')
        shutil.rmtree(transaction)
        fsync_directory(root)


def commit_restore_transaction(transaction):
    private_write(Path(transaction)/'committed', b'committed\n')
    fsync_directory(transaction)


def cleanup_committed_transaction(transaction, root):
    """Keep the commit marker until every rollback input has been removed."""
    transaction, root = Path(transaction), Path(root)
    marker = transaction/'committed'
    for entry in transaction.iterdir():
        if entry == marker:
            continue
        if entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry)
        else:
            entry.unlink()
    marker.unlink()
    fsync_directory(transaction)
    transaction.rmdir()
    fsync_directory(root)


def write_archive_atomic(target, manifest, payloads):
    """Publish a complete private ZIP without exposing a partial destination."""
    manifest_raw = json.dumps(manifest, indent=2).encode()
    if len(payloads) + 1 > MAX_MEMBERS:
        raise ValueError('Archive exceeds member count limit')
    if len(manifest_raw) > MAX_MANIFEST_BYTES:
        raise ValueError('Archive manifest exceeds size limit')
    if len(manifest_raw) + sum(len(value) for value in payloads.values()) > LIMIT:
        raise ValueError('Archive exceeds total size limit')
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-archive-', dir=target.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            secure_windows_path(temporary)
            with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
                archive.writestr('manifest.json', manifest_raw)
                for key, value in payloads.items():
                    archive.writestr(key, value)
            output.flush()
            if os.fstat(output.fileno()).st_size > MAX_ARCHIVE_BYTES:
                raise ValueError('Archive exceeds compressed size limit')
            os.fsync(output.fileno())
        with open_regular_read(temporary) as verification:
            preflight_zip(verification)
        publish_new_file(temporary, target)
        fsync_directory(target.parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_inventory_atomic(path, data):
    """Replace the maintained source inventory atomically without changing its mode."""
    path = Path(path)
    try:
        existing = path.lstat()
    except FileNotFoundError:
        mode = 0o644
    else:
        if not stat.S_ISREG(existing.st_mode):
            raise ValueError('Configuration inventory must be a regular file')
        mode = stat.S_IMODE(existing.st_mode) & 0o777
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-inventory-', dir=path.parent)
    try:
        if hasattr(os, 'fchmod'):
            os.fchmod(fd, mode)
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        fsync_directory(path.parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def age_executable():
    executable = shutil.which('age')
    if not executable:
        raise ValueError('age CLI unavailable; install age to use encrypted archives')
    return executable


def validate_age_recipient(recipient):
    recipients = [recipient] if isinstance(recipient, str) else recipient
    if (not isinstance(recipients, list) or not recipients or any(
            not isinstance(value, str) or not value.strip() or len(value) > 4096
            or any(ord(char) < 32 for char in value) for value in recipients)):
        raise ValueError('Provide one or more valid age recipients')
    return recipients


def kill_subprocess(process):
    """Stop a child after overflow/timeout, tolerating a concurrent exit."""
    try:
        process.kill()
    except OSError:
        pass


def encrypt_archive_atomic(source, target, recipient):
    recipients = validate_age_recipient(recipient)
    source_size = Path(source).stat().st_size
    if source_size > MAX_ARCHIVE_BYTES:
        raise ValueError('Archive exceeds compressed size limit')
    executable = age_executable()
    fd, temporary = tempfile.mkstemp(prefix='.configmanager-encrypted-', dir=target.parent)
    output_limit = source_size + AGE_OVERHEAD_BYTES
    try:
        with source.open('rb') as input_file, os.fdopen(fd, 'wb') as output_file:
            secure_windows_path(temporary)
            command = [executable, '--encrypt']
            for value in recipients:
                command += ['--recipient', value]
            try:
                process = subprocess.Popen(command, stdin=input_file, stdout=subprocess.PIPE,
                                           stderr=subprocess.DEVNULL)
            except OSError as error:
                raise ValueError('age encryption could not start; check the age installation') from error
            overflow = threading.Event()
            failures = []
            def copy_bounded_output():
                total = 0
                try:
                    while True:
                        chunk = process.stdout.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > output_limit:
                            overflow.set()
                            kill_subprocess(process)
                            break
                        output_file.write(chunk)
                except BaseException as error:
                    failures.append(error)
                    kill_subprocess(process)
            reader = threading.Thread(target=copy_bounded_output, name='configmanager-age-encrypt-output', daemon=True)
            reader.start()
            try:
                returncode = process.wait(timeout=3600)
            except subprocess.TimeoutExpired as error:
                kill_subprocess(process)
                process.wait()
                reader.join()
                raise ValueError('age encryption timed out') from error
            finally:
                if process.poll() is None:
                    kill_subprocess(process)
                    process.wait()
                reader.join()
                if process.stdout:
                    process.stdout.close()
            if overflow.is_set():
                raise ValueError('Encrypted archive exceeds size limit')
            if failures:
                raise ValueError('age encryption output could not be written') from failures[0]
            if returncode:
                raise ValueError('age encryption failed; check the recipient and age installation')
            output_file.flush()
            os.fsync(output_file.fileno())
        encrypted_size = os.stat(temporary).st_size
        if encrypted_size <= 0:
            raise ValueError('age produced an empty encrypted archive')
        if encrypted_size > output_limit:
            raise ValueError('Encrypted archive exceeds size limit')
        publish_new_file(temporary, target)
        fsync_directory(target.parent)
    except subprocess.SubprocessError as error:
        raise ValueError('age encryption failed; check the recipient and age installation') from error
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def decrypt_archive_to(path, identity, destination, output_limit=MAX_ARCHIVE_BYTES):
    if identity is None:
        raise ValueError('Encrypted archive requires --age-identity')
    path, identity, destination = Path(path).absolute(), Path(identity).absolute(), Path(destination)
    if path.stat().st_size > MAX_ARCHIVE_BYTES + AGE_OVERHEAD_BYTES:
        raise ValueError('Encrypted archive exceeds size limit')
    if type(output_limit) is not int or output_limit < 1 or output_limit > MAX_ARCHIVE_BYTES:
        raise ValueError('Invalid decrypted archive size limit')
    executable = age_executable()
    fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    overflow = threading.Event()
    failures = []
    with os.fdopen(fd, 'wb') as output_file:
        try:
            secure_windows_path(destination)
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
        try:
            process = subprocess.Popen([executable, '--decrypt', '--identity', str(identity), str(path)],
                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as error:
            destination.unlink(missing_ok=True)
            raise ValueError('age decryption could not start; check the age installation') from error
        def copy_bounded_output():
            total = 0
            try:
                while True:
                    chunk = process.stdout.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > output_limit:
                        overflow.set()
                        kill_subprocess(process)
                        break
                    output_file.write(chunk)
            except BaseException as error:
                failures.append(error)
                kill_subprocess(process)
        reader = threading.Thread(target=copy_bounded_output, name='configmanager-age-output', daemon=True)
        reader.start()
        try:
            returncode = process.wait(timeout=3600)
        except subprocess.TimeoutExpired as error:
            kill_subprocess(process)
            process.wait()
            reader.join()
            destination.unlink(missing_ok=True)
            raise ValueError('age decryption timed out') from error
        finally:
            if process.poll() is None:
                kill_subprocess(process)
                process.wait()
            reader.join()
            if process.stdout:
                process.stdout.close()
        if overflow.is_set():
            destination.unlink(missing_ok=True)
            raise ValueError('Decrypted archive exceeds size limit')
        if failures:
            destination.unlink(missing_ok=True)
            raise ValueError('age decryption output could not be written') from failures[0]
        if returncode:
            destination.unlink(missing_ok=True)
            raise ValueError('age decryption failed; check the identity and archive')
        output_file.flush()
        os.fsync(output_file.fileno())


def document(path, max_bytes=LIMIT):
    return json.loads(bounded_read(path, max_bytes))


def editor_user(home):
    if sys.platform == 'darwin':
        return home/'Library/Application Support/Code/User'
    if os.name == 'nt':
        return Path(os.environ.get('APPDATA', str(home/'AppData/Roaming')))/'Code/User'
    return Path(os.environ.get('XDG_CONFIG_HOME', str(home/'.config')))/'Code/User'


def editor_extension_recommendations(path):
    """Keep only extension IDs/versions; installed files remain local to the host."""
    path = Path(path)
    if not path.is_file():
        return None
    try:
        source = document(path, 16 * 1024 * 1024)
    except (ValueError, OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(source, list):
        return None
    extensions = {}
    for item in source:
        identifier = item.get('identifier') if isinstance(item, dict) else None
        extension_id = identifier.get('id') if isinstance(identifier, dict) else None
        version = item.get('version') if isinstance(item, dict) else None
        if (isinstance(extension_id, str) and EXTENSION_ID.fullmatch(extension_id)
                and isinstance(version, str) and len(version) <= 128):
            extensions[(extension_id.lower(), version)] = {'id': extension_id, 'version': version}
    return {'extensions': [extensions[key] for key in sorted(extensions)]}


def parse_extension_recommendations(raw):
    value = json.loads(raw)
    if not isinstance(value, dict) or set(value) != {'extensions'} or not isinstance(value['extensions'], list) or len(value['extensions']) > MAX_MEMBERS:
        raise ValueError('Invalid editor extension recommendations')
    seen = set()
    for extension in value['extensions']:
        if (not isinstance(extension, dict) or set(extension) != {'id', 'version'}
                or not isinstance(extension['id'], str) or not EXTENSION_ID.fullmatch(extension['id'])
                or not isinstance(extension['version'], str) or len(extension['version']) > 128):
            raise ValueError('Invalid editor extension recommendation')
        identity = (extension['id'].lower(), extension['version'])
        if identity in seen:
            raise ValueError('Duplicate editor extension recommendation')
        seen.add(identity)
    return value['extensions']


def editor_profile_metadata(path):
    """Project VS Code's profile registry without machine/session state."""
    path = Path(path)
    if not path.is_file():
        return None
    try:
        source = document(path, 16 * 1024 * 1024)
    except (ValueError, OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(source, dict):
        return None
    profiles = source.get('userDataProfiles', [])
    associations = source.get('profileAssociations', {})
    if not isinstance(profiles, list) or not isinstance(associations, dict):
        return None
    clean_profiles = []
    valid_ids = set()
    for profile in profiles:
        if not isinstance(profile, dict) or not isinstance(profile.get('name'), str):
            continue
        location = profile.get('location')
        if isinstance(location, dict):
            location = location.get('path') or location.get('fsPath') or location.get('external')
        if not isinstance(location, str):
            continue
        profile_id = profile_location_id(location)
        if not profile_id or profile_id in {'.', '..'} or not NAME.fullmatch(profile_id):
            continue
        valid_ids.add(profile_id)
        item = {'id': profile_id, 'name': profile['name'][:256]}
        if isinstance(profile.get('icon'), str):
            item['icon'] = profile['icon'][:256]
        flags = profile.get('useDefaultFlags')
        if isinstance(flags, dict) and all(isinstance(k, str) and type(v) is bool for k, v in flags.items()):
            item['useDefaultFlags'] = flags
        clean_profiles.append(item)
    clean_associations = {}
    for workspace, profile_id in associations.items():
        if isinstance(workspace, str) and workspace.startswith('file:') and isinstance(profile_id, str) and profile_id in valid_ids:
            clean_associations[workspace] = profile_id
    return {'profiles': clean_profiles, 'workspaces': clean_associations}


def resolve_config_source(path, base, approved):
    path = Path(path)
    relative = path.relative_to(base)
    if any(item.is_symlink() for item in [path, base, *relative_parents(base, relative)]):
        source = path.resolve(strict=True)
        if not any(source == selected or directory and source.is_relative_to(selected)
                   for selected, directory in approved):
            raise ValueError('Configuration symlink requires an explicit resolved --include mapping')
        return source
    return path


def profile_location_id(location):
    if isinstance(location, dict):
        location = location.get('path') or location.get('fsPath') or location.get('external')
    if not isinstance(location, str):
        return ''
    parsed = urlsplit(location)
    path = unquote(parsed.path if parsed.scheme else location)
    if parsed.scheme == 'file' and re.match(r'^/[A-Za-z]:/', path):
        return PureWindowsPath(path[1:]).name
    if not parsed.scheme and re.match(r'^[A-Za-z]:[\\/]', path):
        return PureWindowsPath(path).name
    return Path(path.rstrip('/\\')).name


def workspace_uri_source_path(uri):
    parsed = urlsplit(uri)
    path = unquote(parsed.path)
    if parsed.netloc:
        return PureWindowsPath('\\\\'+parsed.netloc+'\\'+path.lstrip('/').replace('/', '\\'))
    if re.match(r'^/[A-Za-z]:/', path):
        return PureWindowsPath(path[1:])
    return Path(path)


def rebase_profile_metadata(raw, manifest, scopes):
    """Merge portable profile records into live storage.json, retaining local state."""
    archived = json.loads(raw)
    if not isinstance(archived, dict) or not isinstance(archived.get('profiles'), list) or not isinstance(archived.get('workspaces'), dict):
        raise ValueError('Invalid archived editor profile metadata')
    destination = scopes['editor-user']/'globalStorage/storage.json'
    live = {}
    if destination.is_file():
        try:
            parsed = document(destination, 16 * 1024 * 1024)
            if isinstance(parsed, dict):
                live = parsed
        except (ValueError, OSError, UnicodeError, json.JSONDecodeError):
            raise ValueError('Existing editor storage metadata is invalid')
    stored = live.get('userDataProfiles', [])
    if not isinstance(stored, list):
        stored = []
    by_id = {}
    for item in archived['profiles']:
        if (not isinstance(item, dict) or not isinstance(item.get('id'), str)
                or not NAME.fullmatch(item['id']) or not isinstance(item.get('name'), str)
                or not item['name'] or len(item['name']) > 256
                or (item.get('icon') is not None and (not isinstance(item['icon'], str) or len(item['icon']) > 256))
                or (item.get('useDefaultFlags') is not None
                    and (not isinstance(item['useDefaultFlags'], dict)
                         or any(not isinstance(key, str) or type(value) is not bool
                                for key, value in item['useDefaultFlags'].items())))):
            raise ValueError('Invalid archived editor profile')
        profile_id = item['id']
        if profile_id in by_id:
            raise ValueError('Duplicate archived editor profile ID')
        by_id[profile_id] = {key: value for key, value in item.items() if key in {'name', 'icon', 'useDefaultFlags'}}
        by_id[profile_id]['location'] = {'$mid': 1, 'scheme': 'file',
                                         'path': str(destination.parent.parent/'profiles'/profile_id)}
    existing_ids = set(by_id)
    merged = []
    for item in stored:
        if isinstance(item, dict):
            current_id = profile_location_id(item.get('location'))
            if current_id in existing_ids:
                merged.append(by_id[current_id])
                existing_ids.discard(current_id)
                continue
            merged.append(item)
    merged.extend(by_id[profile_id] for profile_id in sorted(existing_ids))
    live['userDataProfiles'] = merged
    associations = live.get('profileAssociations', {})
    if not isinstance(associations, dict):
        associations = {}
    source_scopes = manifest.get('scopes', {})
    for uri, profile_id in archived['workspaces'].items():
        if (not isinstance(uri, str) or not isinstance(profile_id, str)
                or profile_id not in by_id):
            raise ValueError('Invalid archived editor workspace association')
        source_path = workspace_uri_source_path(uri)
        mapped = None
        matches = []
        for name, old_root in source_scopes.items():
            if name not in scopes or not (name == 'repo' or name.startswith('workspace-')):
                continue
            old_path = (PureWindowsPath(old_root) if isinstance(source_path, PureWindowsPath)
                        and re.match(r'^[A-Za-z]:[\\/]', old_root) else Path(old_root))
            try:
                relative = source_path.relative_to(old_path)
            except ValueError:
                continue
            matches.append((len(str(old_path)), name, relative))
        if matches:
            _, name, relative = max(matches)
            mapped = scopes[name]/relative.as_posix()
        if mapped is not None:
            key = urlunsplit(('file', '', quote(str(mapped), safe='/:'), '', ''))
            associations[key] = profile_id
    live['profileAssociations'] = associations
    return destination, (json.dumps(live, ensure_ascii=False, indent=2)+'\n').encode()


def discover(args, inventory):
    home = args.home.expanduser().absolute()
    own_home = home == Path.home()
    config = Path(os.environ.get('XDG_CONFIG_HOME', str(home/'.config')) if own_home else home/'.config').absolute()
    data = Path(os.environ.get('LOCALAPPDATA' if os.name == 'nt' else 'XDG_DATA_HOME', str(home/'.local/share')) if own_home else home/'.local/share').absolute()
    desktop = args.desktop_dir or (home/'Library/Application Support/com.bdug.tlalos' if sys.platform == 'darwin' else data/'com.bdug.tlalos')
    scopes = {'repo': args.root.expanduser().absolute(), 'user-config': config, 'desktop': Path(desktop).expanduser().absolute(),
              'editor-user': (args.vscode_user_dir or (editor_user(home) if own_home else config/'Code/User')).absolute(),
              'editor-extensions': (getattr(args, 'vscode_extensions_dir', None)
                                    or home/Path(inventory['editorExtensionsManifest']).parent).expanduser().absolute()}
    scopes['user-local'] = data
    cache = Path(os.environ.get('XDG_CACHE_HOME', str(home/'.cache')) if own_home else home/'.cache')
    scopes['huggingface'] = (args.hf_home or Path(os.environ.get('HF_HOME', str(cache/'huggingface')) if own_home else cache/'huggingface')).expanduser().absolute()
    found = {}
    approved = []
    for value in args.include:
        _, separator, raw = value.partition('=')
        if separator:
            selected = Path(raw).expanduser().resolve()
            approved.append((selected, selected.is_dir()))
    def add(scope, path):
        base = scopes[scope]
        relative = path.relative_to(base)
        source = resolve_config_source(path, base, approved)
        if not path.exists():
            return
        if source.is_file():
            for suffix in ('-wal', '-shm', '-journal'):
                if path.name.endswith(suffix):
                    primary = Path(str(path)[:-len(suffix)])
                    if primary.is_file():
                        with primary.open('rb') as source:
                            if source.read(16) == b'SQLite format 3\x00':
                                return  # The backup API already incorporates committed WAL.
            found[(scope, relative.as_posix())] = source
    def patterns(scope, values):
        for pattern in values:
            for path in sorted(scopes[scope].glob(pattern)):
                add(scope, path)
    patterns('repo', inventory['workspacePatterns'])
    for index, workspace in enumerate(args.workspace):
        scope = 'workspace-'+str(index)
        scopes[scope] = workspace.expanduser().absolute()
        patterns(scope, inventory['workspacePatterns'])
    patterns('user-config', inventory['configPatterns'])
    patterns('user-local', inventory['localDataPatterns'])
    patterns('desktop', inventory['desktopPatterns'])
    patterns('editor-user', inventory['editorPatterns'])
    patterns('huggingface', inventory['huggingfacePatterns'])
    # Explicit server flags override defaults. Follow only known inert JSON fields.
    provider = (args.config or config/'architex-relay/providers.json').expanduser().absolute()
    settings = (args.server_config or provider.with_name('server-settings.json')).expanduser().absolute()
    bindings = {'providers': provider, 'search': args.search_config or config/'reportix/search.json',
                'server-settings': settings, 'model-hosting': args.model_hosting_config or provider.with_name('model-hosting.json')}
    if settings.is_file():
        saved = document(settings)
        if not isinstance(saved, dict):
            raise ValueError('Invalid server settings')
        for field in inventory['serverFileFields']:
            if isinstance(saved.get(field), str) and saved[field]:
                bindings['server-'+field] = Path(saved[field]).expanduser().absolute()
        if not args.config and saved.get('config'):
            provider = Path(saved['config']).expanduser().absolute()
            bindings['providers'] = provider
            bindings['model-hosting'] = args.model_hosting_config or provider.with_name('model-hosting.json')
        for field in inventory['serverDirectoryFields']:
            if isinstance(saved.get(field), str) and saved[field]:
                scope = 'server-'+field
                scopes[scope] = Path(saved[field]).expanduser().absolute()
                patterns(scope, inventory['stateLibraries'])
    bindings['images'] = provider.with_name(provider.stem+'.images.json')
    bindings['local-inference-launcher'] = provider.with_name('localrelayinference.json')
    if os.environ.get('SUITEDB_CONFIG'):
        bindings['suitedb-host'] = Path(os.environ['SUITEDB_CONFIG']).expanduser().absolute()
        if bindings['suitedb-host'].is_file():
            shared = document(bindings['suitedb-host'])
            if isinstance(shared, dict) and shared.get('caFile'):
                bindings['suitedb-ca'] = Path(shared['caFile']).expanduser().absolute()
    if own_home and os.environ.get('HF_TOKEN_PATH'):
        bindings['hf-token'] = Path(os.environ['HF_TOKEN_PATH']).expanduser().absolute()
        bindings['hf-stored-tokens'] = bindings['hf-token'].with_name('stored_tokens')
    if args.skills_db:
        bindings['shared-skills'] = args.skills_db.absolute()
    else:
        bindings['shared-skills'] = provider.parent/'skills/catalog.sqlite3'
    bindings = {name: path.expanduser().absolute() for name, path in bindings.items()}
    args._file_destinations = {'file-'+key: path.name for key, path in bindings.items()}
    for key, path in bindings.items():
        scope = 'file-'+key
        scopes[scope] = path.parent.absolute()
        add(scope, path.absolute())
    # Discover user libraries beside custom provider roots, not session/build data.
    scopes['provider-state'] = provider.parent/'agent-state'
    for library in inventory['stateLibraries']:
        patterns('provider-state', ['*/'+library])
    for value in args.include:
        key, separator, raw = value.partition('=')
        if not separator or not NAME.fullmatch(key):
            raise ValueError('Use --include NAME=/absolute/file-or-directory')
        scope, path = 'extra-'+key, Path(raw).expanduser().absolute()
        scopes[scope] = path if path.is_dir() else path.parent
        if path.is_dir():
            patterns(scope, ['**/*'])
        else:
            add(scope, path)
    # Avoid duplicate physical files captured through default and explicit scopes.
    unique, paths = {}, set()
    for key, path in found.items():
        if path not in paths:
            unique[key] = path
            paths.add(path)
    return scopes, unique


def relative_parents(base, relative):
    return [base.joinpath(*relative.parts[:n]) for n in range(1, len(relative.parts))]


def file_bytes(path, limit=LIMIT):
    path = Path(path)
    if type(limit) is not int or limit < 1 or limit > LIMIT:
        raise ValueError('Invalid configuration file size limit')
    with open_regular_read(path) as source:
        if os.fstat(source.fileno()).st_size > limit:
            raise ValueError('Configuration exceeds size limit')
        sqlite_header = source.read(16) == b'SQLite format 3\x00'
    if sqlite_header:
        with tempfile.TemporaryDirectory(prefix='configmanager-sqlite-') as directory:
            secure_windows_path(directory, directory=True)
            copy = Path(directory)/'snapshot.sqlite'
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=10)) as source, closing(sqlite3.connect(copy)) as target:
                source.backup(target)
                if target.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('Configuration database failed integrity check')
            return bounded_read(copy, limit)
    return bounded_read(path, limit)


def bounded_read(path, limit=LIMIT):
    path = Path(path)
    if type(limit) is not int or limit < 1 or limit > LIMIT:
        raise ValueError('Invalid configuration file size limit')
    with open_regular_read(path) as source:
        if os.fstat(source.fileno()).st_size > limit:
            raise ValueError('Configuration exceeds size limit')
        raw = source.read(limit+1)
    if len(raw) > limit:
        raise ValueError('Configuration exceeds size limit')
    return raw


def open_regular_read(path):
    """Open a regular file without following a swapped symlink or blocking on a FIFO."""
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    try:
        fd = os.open(path, flags)
    except OSError as error:
        if error.errno in {errno.ELOOP, errno.ENXIO}:
            raise ValueError('Configuration source must be a regular file') from error
        raise
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError('Configuration source must be a regular file')
    return os.fdopen(fd, 'rb')


def secret_names(user):
    """Discover only this extension's key names, never encrypted values."""
    path = user/'globalStorage/state.vscdb'
    if not path.is_file():
        return []
    names = []
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)) as db:
        for (key,) in db.execute("SELECT key FROM ItemTable WHERE key LIKE 'secret://%'"):
            try:
                identity = json.loads(key[len('secret://'):])
                if identity.get('extensionId', '').lower() == 'bdug.rabbithole':
                    names.append(identity['key'])
            except (ValueError, KeyError, TypeError):
                continue
    return names


def editor_exchange(args, user, payload=None, *, action=None, max_bytes=LIMIT):
    if type(max_bytes) is not int or not 1 <= max_bytes <= LIMIT:
        raise ValueError('Invalid editor exchange size limit')
    executable = shutil.which(args.code)
    if not executable:
        raise ValueError('VS Code CLI unavailable; specify --code or omit --vscode explicitly')
    with tempfile.TemporaryDirectory(prefix='tlal-configmanager-') as directory:
        secure_windows_path(directory, directory=True)
        root, token = Path(directory).resolve(), secrets.token_urlsafe(32)
        request = {'version': 1, 'token': token, 'action': action or ('import' if payload is not None else 'export')}
        if request['action'] == 'export':
            request['secretKeys'] = secret_names(user)
        if payload is not None:
            request['payload'] = payload
        private_write(root/'request.json', json.dumps(request).encode())
        uri = 'vscode://bdug.rabbithole/configmanager?'+urlencode({'request': str(root/'request.json'), 'token': token})
        command = [executable]
        if args.vscode_profile:
            command += ['--profile', args.vscode_profile]
        command += ['--user-data-dir', str(user.parent), '--open-url', uri]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        deadline = time.monotonic()+args.bridge_timeout
        while time.monotonic() < deadline:
            if (root/'response.json').exists():
                response = document(root/'response.json', max_bytes)
                if response.get('token') != token or not response.get('ok'):
                    raise ValueError('Editor configuration bridge failed; inspect the editor')
                return response.get('payload')
            time.sleep(.1)
        raise ValueError('Editor bridge timed out; install the current RabbitHole extension')


def browser_exchange(args, origin, payload=None, *, return_before=False, max_bytes=LIMIT):
    if type(max_bytes) is not int or not 1 <= max_bytes <= LIMIT:
        raise ValueError('Invalid browser exchange size limit')
    url = urlsplit(origin)
    if url.scheme != 'http' or url.hostname not in {'localhost', '127.0.0.1', '::1'} or url.path not in {'', '/'} or url.username or url.password or url.query or url.fragment:
        raise ValueError('Browser origin must be an exact loopback HTTP suite origin')
    host = '['+url.hostname+']' if ':' in url.hostname else url.hostname
    origin = 'http://'+host+(':'+str(url.port) if url.port not in (None, 80) else '')
    token, result, completed = secrets.token_urlsafe(32), {}, threading.Event()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *values):
            pass
        def respond(self, status, value):
            raw = json.dumps(value).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.end_headers()
            self.wfile.write(raw)
        def do_OPTIONS(self):
            self.respond(200 if self.headers.get('Origin') == origin else 403, {})
        def permitted(self):
            return self.path == '/exchange' and self.headers.get('Origin') == origin and self.headers.get('Authorization') == 'Bearer '+token
        def do_GET(self):
            action = 'replace' if payload is not None and return_before else 'import' if payload is not None else 'export'
            self.respond(200, {'action': action, 'payload': payload}) if self.permitted() else self.respond(403, {})
        def do_POST(self):
            if not self.permitted():
                self.respond(403, {})
                return
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= max_bytes:
                    raise ValueError()
                self.connection.settimeout(30)
                value = json.loads(self.rfile.read(size))
                if not isinstance(value, dict) or type(value.get('ok')) is not bool:
                    raise ValueError()
                result.update(value)
                self.respond(200, {'ok': True})
                completed.set()
            except (ValueError, OSError):
                self.respond(400, {'error': 'Browser storage exchange failed'})
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    callback = f'http://127.0.0.1:{server.server_port}/exchange'
    # A new query forces a fresh page load when collect and restore reuse a tab;
    # changing only the fragment would not execute the helper script again.
    page = origin+'/shared-suite/configmanager.html?exchange='+secrets.token_hex(8)+'#'+urlencode({'callback': callback, 'token': token})
    static_server = static_thread = None
    class Helper(BaseHTTPRequestHandler):
        def log_message(self, *values):
            pass
        def do_GET(self):
            name = urlsplit(self.path).path
            if name not in {'/shared-suite/configmanager.html', '/shared-suite/configmanager.js'}:
                self.send_error(404)
                return
            raw = (ROOT/name.lstrip('/')).read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript' if name.endswith('.js') else 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(raw)
    try:
        # A stopped relay/Tauri must stay stopped while its SQLite libraries are
        # restored. Serve only the trusted exchange assets on that same origin
        # when its port is free; browser storage remains bound to the same origin.
        server_class = ThreadingHTTPServer
        if url.hostname == '::1':
            class IPv6Server(ThreadingHTTPServer):
                address_family = socket.AF_INET6
            server_class = IPv6Server
        try:
            static_server = server_class((url.hostname, url.port or 80), Helper)
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                raise ValueError('Cannot serve the browser helper on the requested loopback port') from None
        if static_server:
            static_thread = threading.Thread(target=static_server.serve_forever, daemon=True)
            static_thread.start()
        if args.no_open:
            print('Open in the browser profile to back up/restore: '+page, flush=True)
        else:
            webbrowser.open(page)
            print('Waiting for browser configuration exchange at '+origin, flush=True)
        if not completed.wait(args.bridge_timeout):
            raise ValueError('Browser bridge timed out; open the helper in the intended browser profile')
        if result.get('ok') is not True:
            raise ValueError('Browser storage exchange failed; inspect the helper page')
        return result.get('payload')
    finally:
        if static_server:
            static_server.shutdown()
            static_server.server_close()
            static_thread.join()
        server.shutdown()
        server.server_close()
        thread.join()


def collect(args, inventory):
    target = args.archive.absolute()
    if target.resolve().is_relative_to(ROOT.resolve()) or target.resolve().is_relative_to(args.root.resolve()):
        raise ValueError('Store secret archives outside the served repository/workspace')
    if args.age_identity:
        raise ValueError('--age-identity is only valid when inspecting or restoring an archive')
    if args.age_recipient and target.suffix.lower() != '.age':
        raise ValueError('Encrypted archive output must end in .age')
    if not args.age_recipient and target.suffix.lower() == '.age':
        raise ValueError('Use --age-recipient to create an encrypted .age archive')
    if target.exists():
        raise ValueError('Archive destination already exists')
    if args.age_recipient:
        validate_age_recipient(args.age_recipient)
        age_executable()
    scopes, files = discover(args, inventory)
    approved_sources = []
    for value in args.include:
        _, separator, raw = value.partition('=')
        if separator:
            selected = Path(raw).expanduser().resolve()
            approved_sources.append((selected, selected.is_dir()))
    payloads = {}
    total = 0
    for (scope, relative), path in files.items():
        if path.stat().st_size > LIMIT-total:
            raise ValueError('Archive exceeds total size limit')
        raw = file_bytes(path, LIMIT-total)
        total += len(raw)
        if total > LIMIT:
            raise ValueError('Archive exceeds total size limit')
        payloads['files/'+scope+'/'+relative] = raw
    profile_meta_path = scopes['editor-user']/'globalStorage/storage.json'
    profile_meta_path = resolve_config_source(profile_meta_path, scopes['editor-user'], approved_sources)
    profile_meta = editor_profile_metadata(profile_meta_path)
    if profile_meta is not None:
        raw = json.dumps(profile_meta, ensure_ascii=False).encode()
        payloads['editor-profiles.json'] = raw
        total += len(raw)
        if total > LIMIT:
            raise ValueError('Archive exceeds total size limit')
    extension_manifest = scopes['editor-extensions']/'extensions.json'
    extension_manifest = resolve_config_source(extension_manifest, scopes['editor-extensions'], approved_sources)
    extension_recommendations = editor_extension_recommendations(extension_manifest)
    if extension_recommendations is not None:
        raw = json.dumps(extension_recommendations, ensure_ascii=False).encode()
        payloads['editor-extension-recommendations.json'] = raw
        total += len(raw)
        if total > LIMIT:
            raise ValueError('Archive exceeds total size limit')
    names = set(inventory['environmentNames']) | set(args.env)
    if any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name) for name in names):
        raise ValueError('Invalid environment variable name')
    environment = {}
    previous_env = scopes['user-config']/'tlal-os/restored-environment.env'
    if previous_env.is_file():
        # Retain credentials from an earlier restore even if this shell has not
        # sourced them. Parse assignments as quoted data; never run the file.
        for assignment in shlex.split(previous_env.read_text(), comments=True, posix=True):
            key, separator, value = assignment.partition('=')
            if not separator or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key):
                raise ValueError('Restored environment file must contain plain quoted assignments')
            environment[key] = value
    environment.update({key: os.environ[key] for key in sorted(names) if key in os.environ})
    raw = json.dumps(environment).encode()
    if len(raw) > LIMIT-total:
        raise ValueError('Archive exceeds total size limit')
    payloads['environment.json'] = raw
    total += len(raw)
    if args.vscode:
        if total >= LIMIT:
            raise ValueError('Archive exceeds total size limit')
        raw = json.dumps(editor_exchange(args, scopes['editor-user'], max_bytes=LIMIT-total)).encode()
        if len(raw) > LIMIT-total:
            raise ValueError('Archive exceeds total size limit')
        payloads['editor.json'] = raw
        total += len(raw)
    browsers = {}
    for index, origin in enumerate(args.browser_origin):
        if total >= LIMIT:
            raise ValueError('Archive exceeds total size limit')
        key = 'browser/'+str(index)+'.json'
        browsers[key] = origin.rstrip('/')
        raw = json.dumps(browser_exchange(args, origin, max_bytes=LIMIT-total)).encode()
        if len(raw) > LIMIT-total:
            raise ValueError('Archive exceeds total size limit')
        payloads[key] = raw
        total += len(raw)
    manifest = {'format': FORMAT, 'scopes': {name: str(path) for name, path in scopes.items()},
                'files': [{'member': key, 'size': len(value), 'sha256': hashlib.sha256(value).hexdigest(),
                           'ownerExecutable': key.startswith('files/') and bool(files[(key.split('/')[1], '/'.join(key.split('/')[2:]))].stat().st_mode & 0o100)} for key, value in payloads.items()],
                'coverage': {'filesystemFiles': len(files), 'environmentVariables': len(environment),
                             'editorProfileMetadata': 'editor-profiles.json' in payloads,
                             'editorExtensionRecommendations': len(extension_recommendations['extensions']) if extension_recommendations is not None else 0,
                             'editorSecretStorage': args.vscode, 'browserOrigins': browsers,
                             'note': 'Unrequested browser origins/editor SecretStorage are not captured; projects, caches and unrelated applications are excluded.'}}
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if args.age_recipient:
        with tempfile.TemporaryDirectory(prefix='configmanager-plaintext-') as directory:
            secure_windows_path(directory, directory=True)
            plaintext = Path(directory)/'configuration.zip'
            write_archive_atomic(plaintext, manifest, payloads)
            encrypt_archive_atomic(plaintext, target, args.age_recipient)
    else:
        write_archive_atomic(target, manifest, payloads)
    print(json.dumps({'archive': str(target), 'coverage': manifest['coverage'], 'containsSecrets': True, 'encrypted': bool(args.age_recipient)}))


def read_archive(path, age_identity=None):
    path = Path(path)
    if path.suffix.lower() == '.age':
        with tempfile.TemporaryDirectory(prefix='configmanager-decrypted-') as directory:
            secure_windows_path(directory, directory=True)
            plaintext = Path(directory)/'configuration.zip'
            decrypt_archive_to(path, age_identity, plaintext)
            return _read_zip_archive(plaintext)
    if age_identity is not None:
        raise ValueError('--age-identity can only be used with an encrypted .age archive')
    return _read_zip_archive(path)


def preflight_zip(source):
    """Bound the central directory and member count before zipfile parses it."""
    size = os.fstat(source.fileno()).st_size
    if size > MAX_ARCHIVE_BYTES:
        raise ValueError('Archive exceeds compressed size limit')
    tail_size = min(size, 65557)  # EOCD is 22 bytes plus a 65,535-byte comment.
    source.seek(size-tail_size)
    tail = source.read(tail_size)
    signature = b'PK\x05\x06'
    position = tail.rfind(signature)
    end = None
    while position >= 0:
        if position + 22 <= len(tail):
            values = struct.unpack_from('<4s4H2LH', tail, position)
            comment_length = values[-1]
            if position + 22 + comment_length == len(tail):
                end = (position, values)
                break
        position = tail.rfind(signature, 0, position)
    if end is None:
        raise ValueError('Invalid or unsupported configuration archive')
    position, values = end
    _, disk_number, directory_disk, disk_members, member_count, directory_size, directory_offset, _ = values
    absolute_end = size-tail_size+position
    if (disk_number or directory_disk or disk_members != member_count
            or member_count == 0xffff or directory_size == 0xffffffff
            or directory_offset == 0xffffffff):
        raise ValueError('Multi-disk and ZIP64 archives are unsupported')
    if member_count > MAX_MEMBERS:
        raise ValueError('Archive exceeds member count limit')
    if directory_size > MAX_ZIP_DIRECTORY_BYTES:
        raise ValueError('Archive central directory exceeds size limit')
    if directory_size > absolute_end or directory_offset > absolute_end-directory_size:
        raise ValueError('Invalid configuration archive directory bounds')
    if absolute_end >= 20:
        source.seek(absolute_end-20)
        has_zip64_locator = (source.read(4) == b'PK\x06\x07'
                             and directory_offset + directory_size <= absolute_end-20)
    else:
        has_zip64_locator = False
    if has_zip64_locator:
        raise ValueError('ZIP64 archives are unsupported')
    directory_start = absolute_end-directory_size
    source.seek(directory_start)
    directory_end = absolute_end
    actual_members = 0
    header_format = '<4s6H3L5H2L'
    header_size = struct.calcsize(header_format)
    while source.tell() < directory_end:
        header = source.read(header_size)
        if len(header) != header_size:
            raise ValueError('Invalid configuration archive directory')
        fields = struct.unpack(header_format, header)
        if fields[0] != b'PK\x01\x02':
            raise ValueError('Invalid configuration archive directory')
        if fields[8] == 0xffffffff or fields[9] == 0xffffffff or fields[16] == 0xffffffff:
            raise ValueError('ZIP64 archives are unsupported')
        name_size, extra_size, comment_size = fields[10:13]
        trailing_size = name_size+extra_size+comment_size
        if trailing_size > directory_end-source.tell():
            raise ValueError('Invalid configuration archive directory bounds')
        source.seek(trailing_size, os.SEEK_CUR)
        actual_members += 1
        if actual_members > MAX_MEMBERS:
            raise ValueError('Archive exceeds member count limit')
    if source.tell() != directory_end or actual_members != member_count:
        raise ValueError('Configuration archive member count is inconsistent')
    source.seek(0)


def _read_zip_archive(path):
    try:
        with open_regular_read(path) as source:
            preflight_zip(source)
            source.seek(0)
            with zipfile.ZipFile(source) as archive:
                return _read_zip_contents(archive)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, zlib.error, struct.error) as error:
        raise ValueError('Invalid or unsupported configuration archive') from error


def _read_zip_contents(archive):
    infos = archive.infolist()
    names = [info.filename for info in infos]
    if len(infos) > MAX_MEMBERS or len(set(names)) != len(infos) or sum(info.file_size for info in infos) > LIMIT:
        raise ValueError('Duplicate entries or archive size limit exceeded')
    for info in infos:
        name = PurePosixPath(info.filename)
        if (name.is_absolute() or '..' in name.parts or any(':' in part for part in name.parts)
                or name.as_posix() != info.filename or '\\' in info.filename or info.is_dir()
                or stat.S_ISLNK(info.external_attr >> 16)):
            raise ValueError('Unsafe archive member')
        if info.flag_bits & 0x1 or info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}:
            raise ValueError('Encrypted or unsupported archive member')
    if 'manifest.json' not in names:
        raise ValueError('Configuration archive is missing its manifest')
    if archive.getinfo('manifest.json').file_size > MAX_MANIFEST_BYTES:
        raise ValueError('Archive manifest exceeds size limit')
    manifest = json.loads(archive.read('manifest.json'))
    if not isinstance(manifest, dict) or manifest.get('format') != FORMAT or not isinstance(manifest.get('files'), list):
        raise ValueError('Unsupported configuration archive')
    scopes = manifest.get('scopes', {})
    if not isinstance(scopes, dict) or any(not isinstance(name, str) or not NAME.fullmatch(name)
                                           or not isinstance(path, str) for name, path in scopes.items()):
        raise ValueError('Invalid archive scopes')
    entries = manifest['files']
    if any(not isinstance(entry, dict) or not isinstance(entry.get('member'), str)
           or type(entry.get('size')) is not int or entry['size'] < 0
           or not isinstance(entry.get('sha256'), str)
           or not re.fullmatch(r'[a-f0-9]{64}', entry['sha256']) for entry in entries):
        raise ValueError('Invalid archive manifest entry')
    members = [entry['member'] for entry in entries]
    if len(set(members)) != len(entries) or set(members) | {'manifest.json'} != set(names):
        raise ValueError('Archive manifest mismatch')
    payloads = {}
    for entry in entries:
        raw = archive.read(entry['member'])
        if len(raw) != entry['size'] or hashlib.sha256(raw).hexdigest() != entry['sha256']:
            raise ValueError('Configuration integrity mismatch')
        payloads[entry['member']] = raw
    coverage = manifest.get('coverage', {})
    if not isinstance(coverage, dict):
        raise ValueError('Invalid archive coverage')
    browsers = coverage.get('browserOrigins', {})
    if not isinstance(browsers, dict) or any(not isinstance(key, str) or not re.fullmatch(r'browser/[0-9]+\.json', key) or key not in payloads for key in browsers):
        raise ValueError('Invalid browser coverage')
    if 'environment.json' not in payloads or any(not (key.startswith('files/') or key in {'environment.json','editor.json','editor-profiles.json','editor-extension-recommendations.json'} or key in browsers) for key in payloads):
        raise ValueError('Unknown archive payload')
    if 'editor-extension-recommendations.json' in payloads:
        parse_extension_recommendations(payloads['editor-extension-recommendations.json'])
    return manifest, payloads


def restore(args, inventory):
    manifest, payloads = read_archive(args.archive, args.age_identity)
    scopes, _ = discover(args, inventory)
    explicit_scopes = set()
    for value in args.map:
        key, separator, raw = value.partition('=')
        if not separator or not NAME.fullmatch(key):
            raise ValueError('Use --map SCOPE=/target-directory')
        scopes[key] = Path(raw).expanduser().absolute()
        explicit_scopes.add(key)
    transaction_root = scopes['user-config']/'tlal-os/configmanager/restore-transactions'
    with exclusive_restore_lock(transaction_root.parent/'restore.lock'):
        if args.dry_run:
            reject_pending_restore_transactions(transaction_root)
        else:
            recover_restore_transactions(transaction_root, scopes.values())
        restore_loaded(args, inventory, manifest, payloads, scopes, explicit_scopes, transaction_root)


def restore_loaded(args, inventory, manifest, payloads, scopes, explicit_scopes, transaction_root):
    writes, modes = {}, {}
    entries = {entry['member']: entry for entry in manifest['files']}
    for key, raw in payloads.items():
        if not key.startswith('files/'):
            continue
        parts = PurePosixPath(key).parts
        if len(parts) < 3 or parts[1] not in scopes:
            raise ValueError('Missing destination scope; supply --map '+(parts[1] if len(parts)>1 else '?')+'=/directory')
        base, relative = scopes[parts[1]], Path(*parts[2:])
        scope, name = parts[1], relative.as_posix()
        patterns = (inventory['workspacePatterns'] if scope == 'repo' or scope.startswith('workspace-') else
                    inventory['configPatterns'] if scope == 'user-config' else
                    inventory['localDataPatterns'] if scope == 'user-local' else
                    inventory['desktopPatterns'] if scope == 'desktop' else
                    inventory['editorPatterns'] if scope == 'editor-user' else
                    inventory['huggingfacePatterns'] if scope == 'huggingface' else
                    ['*/'+value for value in inventory['stateLibraries']] if scope == 'provider-state' else
                    inventory['stateLibraries'] if scope.startswith('server-') else [])
        if scope not in explicit_scopes and not scope.startswith('extra-'):
            if scope in args._file_destinations:
                permitted = name == args._file_destinations[scope]
            else:
                permitted = any((fnmatch.fnmatchcase(name, pattern) or fnmatch.fnmatchcase(name, pattern.replace('**/',''))) for pattern in patterns)
            if not permitted:
                raise ValueError('Archive member is outside the maintained configuration inventory')
        destination = base/relative
        if not destination.resolve().is_relative_to(base.resolve()):
            raise ValueError('Restore destination escapes its scope')
        if any(p.is_symlink() for p in [base, *relative_parents(base, relative), destination]):
            raise ValueError('Restore destination contains a symlink')
        if destination in writes:
            raise ValueError('Overlapping restore destinations')
        if destination.is_dir() or any(Path(str(destination)+suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
            raise ValueError('Stop hosts/editors and checkpoint configuration databases before restoring')
        writes[destination] = raw
        modes[destination] = 0o700 if entries[key].get('ownerExecutable') is True else 0o600
    environment = json.loads(payloads['environment.json'])
    if not isinstance(environment, dict) or any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key) or not isinstance(value, str) or '\0' in value for key, value in environment.items()):
        raise ValueError('Invalid archived environment')
    env_path = scopes['user-config']/'tlal-os/restored-environment.env'
    writes[env_path] = ('# Explicitly source this private file to activate restored variables.\n'+''.join(key+'='+shlex.quote(value)+'\n' for key, value in sorted(environment.items()))).encode()
    if 'editor-profiles.json' in payloads:
        path, raw = rebase_profile_metadata(payloads['editor-profiles.json'], manifest, scopes)
        writes[path] = raw
    for path in writes:
        if any(parent.is_symlink() for parent in [path, *path.parents]):
            raise ValueError('Restore destination contains a symlink')
    for path in writes:
        if any(parent in writes for parent in path.parents):
            raise ValueError('Overlapping restore destinations')
    if any(path.exists() for path in writes) and not args.overwrite and not args.dry_run:
        raise ValueError('Existing configuration would be replaced; review with inspect then use --overwrite')
    browsers = manifest['coverage']['browserOrigins']
    extension_recommendations = parse_extension_recommendations(payloads['editor-extension-recommendations.json']) if 'editor-extension-recommendations.json' in payloads else []
    if args.dry_run:
        print(json.dumps({'files': len(writes), 'editor': 'editor.json' in payloads,
                          'editorProfiles': 'editor-profiles.json' in payloads,
                          'editorExtensions': extension_recommendations,
                          'browserOrigins': list(browsers.values()), 'dryRun': True}))
        return
    if 'editor.json' in payloads and not args.vscode:
        raise ValueError('Archive has editor SecretStorage; use --vscode to restore it')
    if browsers and len(args.browser_origin) != len(browsers):
        raise ValueError('Supply one --browser-origin per archived origin (in archive order)')
    # Capture live bridge state before touching files so failures in a later
    # origin can roll back earlier successful bridge imports as well.
    editor_before = editor_exchange(args, scopes['editor-user'], action='export') if 'editor.json' in payloads else None
    browser_before = {}
    bridge_snapshot_size = len(json.dumps(editor_before).encode()) if editor_before is not None else 0
    if bridge_snapshot_size > LIMIT:
        raise ValueError('Live bridge rollback snapshot exceeds size limit')
    # Validate all bytes/destinations first; retain originals for exception rollback.
    previous = {}
    for path in writes:
        try:
            existing = path.lstat()
        except FileNotFoundError:
            previous[path] = None
            continue
        if not stat.S_ISREG(existing.st_mode):
            raise ValueError('Existing restore destination must be a regular file')
        previous[path] = stat.S_IMODE(existing.st_mode)
    transaction = stage_restore_transaction(transaction_root, writes, previous)
    backup_by_path = {path: transaction/f'backup-{index}.bin'
                      for index, path in enumerate(writes) if previous[path] is not None}
    changed = []
    bridges_changed = []
    filesystem_rollback_failed = False
    try:
        for path, raw in writes.items():
            # Include the destination before chmod: if chmod fails after the
            # atomic replace, this file still needs to be restored.
            changed.append(path)
            private_write(path, raw)
            set_file_mode_durable(path, modes.get(path, 0o600))
        if 'editor.json' in payloads:
            editor_exchange(args, scopes['editor-user'], json.loads(payloads['editor.json']))
            bridges_changed.append(('editor', None, None))
        for key, origin in zip(browsers, args.browser_origin):
            browser_before[key] = browser_exchange(args, origin, json.loads(payloads[key]), return_before=True)
            bridges_changed.append(('browser', key, origin))
            bridge_snapshot_size += len(json.dumps(browser_before[key]).encode())
            if bridge_snapshot_size > LIMIT:
                raise ValueError('Live bridge rollback snapshot exceeds size limit')
    except BaseException as original_error:
        rollback_failed = False
        for kind, key, origin in reversed(bridges_changed):
            try:
                if kind == 'editor':
                    editor_exchange(args, scopes['editor-user'], editor_before)
                else:
                    browser_exchange(args, origin, browser_before[key])
            except Exception:
                rollback_failed = True
        for path in reversed(changed):
            try:
                if previous[path] is None:
                    unlink_durable(path)
                else:
                    private_copy(backup_by_path[path], path)
                    set_file_mode_durable(path, previous[path])
            except Exception:
                rollback_failed = True
                filesystem_rollback_failed = True
        if not filesystem_rollback_failed:
            shutil.rmtree(transaction, ignore_errors=True)
            fsync_directory(transaction_root)
        if rollback_failed:
            raise ValueError('Restore failed and rollback was incomplete') from original_error
        raise
    commit_restore_transaction(transaction)
    try:
        cleanup_committed_transaction(transaction, transaction_root)
    except OSError:
        # The durable marker makes a later cleanup retry safe. Do not report a
        # committed restore as failed merely because its journal could not be
        # removed immediately.
        pass
    print(json.dumps({'restoredFiles': len(writes), 'environmentFile': str(env_path),
                      'editor': args.vscode, 'editorProfiles': 'editor-profiles.json' in payloads,
                      'editorExtensions': extension_recommendations,
                      'browserOrigins': len(browsers)}))


def source_digests():
    pattern = re.compile(r'localStorage|sessionStorage|indexedDB\.open|context\.(?:secrets|globalState|workspaceState)|getConfiguration\(|os\.environ|os\.getenv|process\.env|env::var|app_local_data_dir|add_argument\(|self\.state/|config_path\(|write_text\(|write_bytes\(|writeFile|sqlite3\.connect|fs::write|json\.dump|Path\.home|\bexport\s+[A-Z_][A-Z0-9_]*|\$\{[A-Z_][A-Z0-9_]*(?::-[^}]*)?\}')
    files = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=ROOT).decode().split('\0')
    result = {}
    for name in ('codingagentlib/vscode/package.json', 'configmanager.sh'):
        result[name] = hashlib.sha256((ROOT/name).read_bytes()).hexdigest()
    for name in sorted(set(files)):
        path = ROOT/name
        if not name or path.suffix not in {'.js', '.cjs', '.py', '.rs', '.html', '.sh'} or any(part in {'node_modules', 'examples', 'test', 'tests', 'qualification', 'assets', 'skill_sources', 'snapshots', '.codingagentlib-rust'} for part in path.relative_to(ROOT).parts) or re.search(r'test|fixture', path.name) or name.startswith(('scripts/verify-', 'scripts/test_', 'scripts/generate_', 'scripts/benchmark-')) or not path.is_file():
            continue
        lines = [line.strip() for line in path.read_text(errors='replace').splitlines() if pattern.search(line)]
        if lines:
            result[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['collect', 'backup', 'restore', 'inspect', 'list', 'check-inventory', 'refresh-inventory'])
    parser.add_argument('archive', nargs='?', type=Path)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--home', type=Path, default=Path.home())
    parser.add_argument('--workspace', type=Path, action='append', default=[])
    for flag in ('config', 'search-config', 'server-config', 'model-hosting-config', 'desktop-dir', 'vscode-user-dir', 'vscode-extensions-dir', 'skills-db', 'hf-home'):
        parser.add_argument('--'+flag, type=Path)
    for flag in ('include', 'map', 'env', 'browser-origin'):
        parser.add_argument('--'+flag, action='append', default=[])
    parser.add_argument('--vscode', action='store_true', help='Exchange settings/state/API keys with the running RabbitHole extension')
    parser.add_argument('--code', default='code')
    parser.add_argument('--vscode-profile')
    parser.add_argument('--bridge-timeout', type=int, default=120)
    parser.add_argument('--no-open', action='store_true', help='Print browser helper URL instead of opening it')
    parser.add_argument('--overwrite', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--age-recipient', action='append', help='Encrypt a new .age archive to this public age recipient (repeat for multiple recipients)')
    parser.add_argument('--age-identity', type=Path, help='Private age identity used to inspect or restore a .age archive')
    args = parser.parse_args()
    if args.age_recipient and args.action not in {'collect', 'backup'}:
        parser.error('--age-recipient is only valid when collecting a new archive')
    if args.age_identity and args.action in {'collect', 'backup'}:
        parser.error('--age-identity is only valid when inspecting or restoring an archive')
    inventory = document(INVENTORY)
    try:
        if args.action in {'check-inventory', 'refresh-inventory'}:
            actual = source_digests()
            if args.action == 'refresh-inventory':
                inventory['sourceDigests'] = actual
                write_inventory_atomic(INVENTORY, (json.dumps(inventory, indent=2)+'\n').encode())
            elif inventory['sourceDigests'] != actual:
                changed = sorted(name for name in set(actual) | set(inventory['sourceDigests']) if actual.get(name) != inventory['sourceDigests'].get(name))
                raise ValueError('Review configmanager inventory/bridges for: '+', '.join(changed))
            print('Configuration inventory checked: '+str(len(actual))+' sources')
        elif args.action == 'list':
            scopes, files = discover(args, inventory)
            print(json.dumps({'scopes': {name: str(path) for name, path in scopes.items()}, 'files': [scope+'/'+relative for scope, relative in files]}, indent=2))
        else:
            if args.archive is None:
                parser.error('Archive ZIP path required')
            if args.action in {'collect', 'backup'}:
                collect(args, inventory)
            elif args.action == 'inspect':
                manifest, payloads = read_archive(args.archive, args.age_identity)
                recommendations = (parse_extension_recommendations(payloads['editor-extension-recommendations.json'])
                                   if 'editor-extension-recommendations.json' in payloads else [])
                print(json.dumps({'format': manifest['format'], 'coverage': manifest['coverage'],
                                  'editorExtensions': recommendations,
                                  'scopes': {name: '[redacted]' for name in manifest.get('scopes', {})},
                                  'members': [entry['member'] for entry in manifest['files']]}, indent=2))
            else:
                restore(args, inventory)
    except (ValueError, OSError, sqlite3.Error, zipfile.BadZipFile, KeyError, TypeError, subprocess.SubprocessError) as error:
        # Never echo untrusted values/exception details containing credentials.
        print('Configuration operation failed: '+(str(error) if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
