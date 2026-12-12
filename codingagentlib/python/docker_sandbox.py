"""Docker sandboxing and isolated task execution tool for CodingAgent."""
from __future__ import annotations

import re
import os
import signal
import threading
import uuid
import shutil
import subprocess
import time
from pathlib import Path

_IMAGE_RE = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,199}$')
_WATCHDOG_PROGRAM = r'''import os,signal,subprocess,sys,time
limit=float(sys.argv[1]); command=sys.argv[2:]
if not command: raise SystemExit("watchdog command is empty")
child=subprocess.Popen(command,start_new_session=True)
def forward(sig, _frame):
    try: os.killpg(child.pid,sig)
    except ProcessLookupError: pass
signal.signal(signal.SIGTERM,forward)
signal.signal(signal.SIGINT,forward)
deadline=time.monotonic()+limit
while True:
    remaining=deadline-time.monotonic()
    if remaining<=0:
        try: os.killpg(child.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        child.wait()
        raise SystemExit(124)
    try: raise SystemExit(child.wait(timeout=min(0.25,remaining)))
    except subprocess.TimeoutExpired: pass
'''


def validate_image(image: str) -> str:
    if not isinstance(image, str) or not _IMAGE_RE.match(image.strip()):
        raise ValueError('Invalid Docker image reference')
    return image.strip()


def build_docker_args(
    workspace: str | Path,
    command: list[str] | tuple[str, ...],
    *,
    image: str = 'python:3.12-slim',
    read_only: bool = False,
    allow_network: bool = False,
    memory: str = '512m',
    cpus: str = '1.0',
    pids_limit: int = 128,
    workdir: str = '/workspace',
    entrypoint: str | None = None,
    session_data: str | Path | None = None,
    watchdog_seconds: int | None = None,
    env: dict[str, str] | None = None,
) -> list[str]:
    if not isinstance(command, (list, tuple)) or any(not isinstance(c, str) or not c for c in command):
        raise ValueError('command must be a list of strings')
    if watchdog_seconds is not None and (type(watchdog_seconds) is not int or not 1<=watchdog_seconds<=660):raise ValueError('watchdog_seconds must be 1..660')
    if entrypoint is not None and (not isinstance(entrypoint,str) or not (re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}',entrypoint) or (entrypoint.startswith(('/workspace/','/agent-data/')) and '..' not in Path(entrypoint).parts))):
        raise ValueError('entrypoint must be a bare executable name or a path inside a mounted task directory')
    if not command and entrypoint is None:raise ValueError('command must be non-empty without an entrypoint')
    if watchdog_seconds is not None:
        if entrypoint is None:raise ValueError('A watchdog requires an explicit task entrypoint')
        command=['-c',_WATCHDOG_PROGRAM,str(watchdog_seconds),entrypoint,*command]
        entrypoint='python3'
    if type(read_only) is not bool or type(allow_network) is not bool:raise ValueError('Sandbox policy flags must be boolean')
    if not isinstance(memory,str) or not re.fullmatch(r'[1-9][0-9]*[kKmMgG]?',memory):raise ValueError('Invalid memory limit')
    if not isinstance(cpus,str) or not re.fullmatch(r'(?:[1-9][0-9]*(?:\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)',cpus):raise ValueError('Invalid CPU limit')
    if type(pids_limit) is not int or not 1<=pids_limit<=4096:raise ValueError('Invalid process limit')
    if not isinstance(workdir,str) or (workdir!='/workspace' and not workdir.startswith('/workspace/')) or any(part in {'.','..'} for part in workdir.split('/')):raise ValueError('Sandbox workdir must stay inside /workspace')
    img = validate_image(image)
    ws = str(Path(workspace).resolve())
    session_source=None
    if session_data is not None:
        session=Path(session_data)
        if session.is_symlink() or not session.is_dir():raise ValueError('Session data mount must be an existing, nonsymlink directory')
        session_source=str(session.resolve())
        if ',' in session_source:raise ValueError('Session data mount path cannot contain commas')
    mount_mode = 'ro' if read_only else 'rw'
    argv = [
        'docker', 'run', '--rm', '--pull=never', '-i', '--read-only',
        '--user='+str(os.getuid() if hasattr(os,'getuid') and os.getuid()!=0 else 65534)+':'+str(os.getgid() if hasattr(os,'getgid') and os.getgid()!=0 else 65534),
        '--tmpfs=/tmp:rw,nosuid,nodev,size=64m',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        f'--memory={memory}',
        f'--cpus={cpus}',
        f'--pids-limit={int(pids_limit)}',
        f'--network={"bridge" if allow_network else "none"}',
        '-v', f'{ws}:{workdir}:{mount_mode}',
        '-w', workdir,
    ]
    if session_source:argv.extend(['--mount',f'type=bind,source={session_source},target=/agent-data'])
    if env:
        for k, v in sorted(env.items()):
            if re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', str(k)):
                argv.extend(['-e', f'{k}={v}'])
    if entrypoint is not None:argv.extend(['--entrypoint',entrypoint])
    argv.append(img)
    argv.extend(command)
    return argv


class DockerSandbox:
    """Executes bounded tasks inside an isolated Docker container."""

    def __init__(self, workspace, *, default_image='python:3.12-slim', runner=None, allowed_images=None, allow_network=False, require_digest=False, output_limit=1048576):
        self.workspace = Path(workspace).resolve()
        self.default_image = validate_image(default_image)
        if type(allow_network) is not bool or type(require_digest) is not bool:raise ValueError('Host sandbox policies must be boolean')
        if type(output_limit) is not int or not 1024<=output_limit<=8388608:raise ValueError('Output limit must be 1024..8388608 bytes')
        self.allowed_images = frozenset(validate_image(x) for x in (allowed_images if allowed_images is not None else [self.default_image]))
        self.allow_network = allow_network
        self.require_digest = require_digest
        self.output_limit = output_limit
        self._runner = runner

    def available(self) -> bool:
        return self._runner is not None or shutil.which('docker') is not None

    def image_available(self, image: str | None = None) -> bool:
        selected = validate_image(image or self.default_image)
        if selected not in self.allowed_images or (self.require_digest and not re.search(r'@sha256:[0-9a-f]{64}$', selected)):
            return False
        if self._runner is not None:return True
        if not shutil.which('docker'):return False
        try:
            result=subprocess.run(['docker','image','inspect','--format={{.Id}}',selected],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10,check=False)
            return result.returncode==0
        except (OSError,subprocess.TimeoutExpired):return False

    def watchdog_available(self) -> bool:
        """Verify the pinned image can run the in-container orphan deadline."""
        try:
            result=self.run_task(['-c',"print('suite-watchdog-ready')"],entrypoint='python3',
                                 watchdog_seconds=5,read_only=True,timeout=10)
            return result.get('ok') is True and result.get('stdout','').strip()=='suite-watchdog-ready'
        except (OSError,ValueError,PermissionError,subprocess.SubprocessError):
            return False

    def run_task(
        self,
        command,
        *,
        image: str | None = None,
        read_only: bool = False,
        allow_network: bool = False,
        memory: str = '512m',
        cpus: str = '1.0',
        pids_limit: int = 128,
        timeout: int = 60,
        timeout_ms: int | None = None,
        cwd: str | Path | None = None,
        entrypoint: str | None = None,
        session_data: str | Path | None = None,
        watchdog_seconds: int | None = None,
        stdin: str = '',
        env: dict[str, str] | None = None,
        cancel_event=None,
    ) -> dict:
        if cancel_event is not None and cancel_event.is_set():return {'ok':False,'exitCode':None,'cancelled':True}
        selected_image = validate_image(image or self.default_image)
        if selected_image not in self.allowed_images:raise PermissionError('Image is not approved by the host')
        if self.require_digest and not re.search(r'@sha256:[0-9a-f]{64}$',selected_image):raise PermissionError('Host requires a digest-pinned image')
        if type(allow_network) is not bool or (allow_network and not self.allow_network):raise PermissionError('Network access is not approved by the host')
        if type(timeout) is not int or not 1 <= timeout <= 600:
            raise ValueError('timeout must be 1–600 seconds')
        if timeout_ms is not None and (type(timeout_ms) is not int or not 100 <= timeout_ms <= 600000):raise ValueError('timeout_ms must be 100..600000')
        if not isinstance(stdin,str) or len(stdin.encode('utf-8'))>64000:raise ValueError('stdin must be text no larger than 64 KB')
        effective_timeout=timeout_ms/1000 if timeout_ms is not None else timeout
        if isinstance(command, str):
            cmd_list = ['sh', '-lc', command]
        else:
            cmd_list = list(command or ())
        selected_cwd = self.workspace if cwd is None else Path(cwd)
        if not selected_cwd.is_absolute():selected_cwd=self.workspace/selected_cwd
        selected_cwd=selected_cwd.resolve()
        if not selected_cwd.is_relative_to(self.workspace) or not selected_cwd.is_dir():raise ValueError('Sandbox cwd must be an existing workspace directory')
        workdir='/workspace' if selected_cwd==self.workspace else '/workspace/'+selected_cwd.relative_to(self.workspace).as_posix()
        argv = build_docker_args(
            self.workspace,
            cmd_list,
            image=image or self.default_image,
            read_only=read_only,
            allow_network=allow_network,
            memory=memory,
            cpus=cpus,
            pids_limit=pids_limit,
            workdir=workdir,
            entrypoint=entrypoint,
            session_data=session_data,
            watchdog_seconds=watchdog_seconds,
            env=env,
        )
        started = time.monotonic()
        if self._runner is not None:
            runner_options={'timeout':effective_timeout}
            if stdin:runner_options['stdin']=stdin
            res = self._runner(argv, **runner_options)
            stdout=str(res.get('stdout',''));stderr=str(res.get('stderr',''))
            return {
                'ok': res.get('exitCode', 1) == 0,
                'exitCode': res.get('exitCode', 1),
                'stdout': stdout[:32000],
                'stderr': stderr[:16000],
                'outputLimited':bool(res.get('outputLimited')) or len(stdout)>32000 or len(stderr)>16000,
                'durationMs': round((time.monotonic() - started) * 1000, 2),
                'image': image or self.default_image,
                'network': 'bridge' if allow_network else 'none',
                'readOnly': bool(read_only),
                'argv': argv,
            }
        if not shutil.which('docker'):
            raise FileNotFoundError('docker executable not found on PATH')
        name = 'suite-agent-'+uuid.uuid4().hex
        argv[2:2] = ['--name', name]
        try:
            result = _run_bounded(argv, timeout=effective_timeout, output_limit=self.output_limit, stdin=stdin, cancel_event=cancel_event)
            result['outputLimited']=result['outputLimited'] or len(result['stdout'])>32000 or len(result['stderr'])>16000
            return {**result, 'durationMs': round((time.monotonic()-started)*1000, 2),
                    'containerName': name, 'image': selected_image, 'network': 'bridge' if allow_network else 'none', 'readOnly': read_only}
        finally:
            # Killing the Docker client alone does not stop its daemon-owned task.
            try:
                subprocess.run(['docker','rm','--force',name], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=10, check=False)
            except (OSError, subprocess.TimeoutExpired):
                pass


def _run_bounded(argv, *, timeout, output_limit, stdin='', cancel_event=None):
    """Drain both pipes concurrently while retaining at most output_limit bytes."""
    process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               start_new_session=os.name=='posix')
    buffers = {'stdout': bytearray(), 'stderr': bytearray()}
    lock, exceeded = threading.Lock(), threading.Event()
    count = 0
    def read(name, stream):
        nonlocal count
        try:
            while True:
                chunk = stream.read(4096)
                if not chunk:break
                with lock:
                    remaining = max(0, output_limit-count)
                    buffers[name].extend(chunk[:remaining])
                    count += min(len(chunk),remaining)
                    if len(chunk)>remaining:exceeded.set()
        finally:
            stream.close()
    readers = [threading.Thread(target=read,args=(name,getattr(process,name)),daemon=True) for name in buffers]
    for reader in readers:reader.start()
    def feed():
        try:process.stdin.write(stdin.encode('utf-8'));process.stdin.flush()
        except (BrokenPipeError,OSError):pass
        finally:
            try:process.stdin.close()
            except OSError:pass
    writer=threading.Thread(target=feed,daemon=True);writer.start()
    deadline = time.monotonic()+timeout
    timed_out = False
    cancelled = False
    try:
        while process.poll() is None:
            if exceeded.is_set() or time.monotonic()>=deadline or (cancel_event is not None and cancel_event.is_set()):
                cancelled = cancel_event is not None and cancel_event.is_set()
                timed_out = not exceeded.is_set() and not cancelled
                break
            try:process.wait(timeout=min(0.05,max(0.001,deadline-time.monotonic())))
            except subprocess.TimeoutExpired:pass
    finally:
        if process.poll() is None:
            if os.name=='posix':
                try:os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            else:process.kill()
        process.wait()
        writer.join(timeout=2)
        for reader in readers:reader.join(timeout=2)
    limited = exceeded.is_set()
    return {'ok':process.returncode==0 and not timed_out and not limited and not cancelled,
            'exitCode':process.returncode,'timedOut':timed_out,'outputLimited':limited,'cancelled':cancelled,
            'stdout':buffers['stdout'].decode('utf-8','replace')[:32000],
            'stderr':buffers['stderr'].decode('utf-8','replace')[:16000]}


def docker_sandbox_tool(workspace, *, default_image='python:3.12-slim', runner=None):
    """Return a Portable SDK v1 tool definition + handler for ``docker_run_task``."""
    sandbox = DockerSandbox(workspace, default_image=default_image, runner=runner)
    definition = {
        'name': 'docker_run_task',
        'version': 1,
        'description': 'Execute a bounded task inside an isolated Docker sandbox container.',
        'permission': 'commands',
        'parameters': {
            'type': 'object',
            'required': ['command'],
            'properties': {
                'command': {'type': 'string', 'description': 'Command string or shell task to run inside the container.'},
                'image': {'type': 'string', 'description': 'Docker image (default python:3.12-slim).'},
                'cwd': {'type': 'string', 'description': 'Existing directory inside the mounted workspace.'},
                'stdin': {'type': 'string', 'description': 'Optional standard input, limited to 64 KB.'},
                'readOnly': {'type': 'boolean', 'description': 'Mount workspace read-only (default false).'},
                'allowNetwork': {'type': 'boolean', 'description': 'Allow container network access (default false).'},
                'timeout': {'type': 'integer', 'description': 'Timeout in seconds (1-600, default 60).'},
            },
        },
    }

    def execute(args):
        return sandbox.run_task(
            args['command'],
            image=args.get('image'),
            cwd=args.get('cwd'),
            stdin=args.get('stdin',''),
            read_only=args.get('readOnly', False),
            allow_network=args.get('allowNetwork', False),
            timeout=args.get('timeout', 60),
        )

    return {'definition': definition, 'execute': execute, 'sandbox': sandbox}
