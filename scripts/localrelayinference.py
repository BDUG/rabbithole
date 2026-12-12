"""Interactive local relay/LFM3 launcher. No imported configuration is executed."""
from __future__ import annotations
import argparse
import copy
import json
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import configmanager as cm
from server.model_hosting import model_entry

LIGHTER_REVISION = '713be12816b52ee65d399148151d6a7d8ede8d94'
MODEL_REVISION = '1da06bec6a819da10b54c67e5c90972b46d81871'
MODEL_REPOSITORY = 'LiquidAI/LFM3-1.7B'
MODEL_CONTEXT_TOKENS = 262144
# Conservative CPU starting point; the model maximum is a capacity, not a latency target.
DEFAULT_CONTEXT_TOKENS = 256
DEFAULT_OUTPUT_TOKENS = 64
DEFAULT_INPUT_TOKENS = DEFAULT_CONTEXT_TOKENS - DEFAULT_OUTPUT_TOKENS
DEFAULT_REQUEST_TIMEOUT = 120
DEFAULT_THREADS = 4


def backup_name(value):
    value = value.strip()
    if not value or value in {'.','..'} or any(c in value for c in '/\\\0') or any(ord(c)<32 for c in value):
        raise ValueError('Use a nonempty backup filename, without directory components')
    return value if value.lower().endswith('.zip') else value+'.zip'


def choose_backup(args):
    choice = args.backup
    if choice == 'ask':
        print('Back up configuration and API keys via configmanager.sh? [y/N] ', end='', flush=True)
        answer = sys.stdin.readline().strip().lower()
        if answer not in {'','n','no','y','yes'}:
            raise ValueError('Answer yes or no; no configuration was changed')
        choice = 'yes' if answer in {'y','yes'} else 'no'
    if choice == 'no':
        return None
    name = args.backup_name
    if name is None:
        print('Backup name (filename; .zip is added if omitted): ', end='', flush=True)
        name = sys.stdin.readline()
    return args.backup_dir/backup_name(name)


def bounded_prompt(label, default, minimum, maximum):
    if not sys.stdin.isatty():
        return default
    while True:
        print(f'{label} [{default}] ({minimum}..{maximum}): ', end='', flush=True)
        answer = sys.stdin.readline().strip()
        if not answer:
            return default
        try:
            value = int(answer)
            if minimum <= value <= maximum:
                return value
        except ValueError:
            pass
        print(f'Enter an integer from {minimum} to {maximum}.', flush=True)


def choose_context(args):
    output = args.max_tokens
    threads = getattr(args, 'threads', DEFAULT_THREADS)
    if output is not None and not 1 <= output <= 4096:
        raise ValueError('Output tokens must be in 1..4096')
    if threads is not None and not 1 <= threads <= 128:
        raise ValueError('Threads must be in 1..128')
    suggested_output = DEFAULT_OUTPUT_TOKENS if output is None else output
    suggested_context = max(DEFAULT_CONTEXT_TOKENS, suggested_output + DEFAULT_INPUT_TOKENS)
    print(f'Pinned LFM3 maximum context: {MODEL_CONTEXT_TOKENS:,} tokens (input + output).', flush=True)
    print(f'CPU suggestion: {suggested_context:,} total tokens, {suggested_output:,} output; '
          f'{DEFAULT_THREADS if threads is None else threads} threads; '
          f'{getattr(args, "request_timeout", DEFAULT_REQUEST_TIMEOUT)}s request timeout.', flush=True)
    print('Target: roughly 1–2 minutes for small requests, not a latency guarantee. '
          'For a smaller ~1-minute budget, try --context-tokens 128 --max-tokens 32.', flush=True)
    print('Large editor/tool prompts may not fit; increase context and allow more time. '
          'Oversized input is rejected, not silently truncated.', flush=True)
    total = args.context_tokens
    if args.max_input_tokens is not None:
        if total is not None or not 1 <= args.max_input_tokens < MODEL_CONTEXT_TOKENS:
            raise ValueError('Invalid bounded input/context token parameter')
        maximum_output = min(4096, MODEL_CONTEXT_TOKENS - args.max_input_tokens)
    else:
        minimum_total = 2 if output is None else output + 1
        if total is None:
            total = bounded_prompt('Total context tokens including output', suggested_context,
                                   minimum_total, MODEL_CONTEXT_TOKENS)
        if not minimum_total <= total <= MODEL_CONTEXT_TOKENS:
            raise ValueError('Invalid bounded token parameter: context must include output and fit the model maximum')
        maximum_output = min(4096, total - 1)
    if output is None:
        output = bounded_prompt('Output tokens', min(DEFAULT_OUTPUT_TOKENS, maximum_output), 1, maximum_output)
    if not 1 <= output <= maximum_output:
        raise ValueError('Output tokens must leave at least one input token within the model context')
    args.max_tokens = output
    args.threads = bounded_prompt('CPU threads', DEFAULT_THREADS, 1, 128) if threads is None else threads
    if args.max_input_tokens is None:
        args.max_input_tokens = total - output
    args.context_tokens = args.max_input_tokens + output
    print(f'Maximum input with selected output: {MODEL_CONTEXT_TOKENS - output:,} tokens.', flush=True)
    print(f'Using context: {args.context_tokens:,} tokens = {args.max_input_tokens:,} input + {output:,} output; '
          f'{args.threads} CPU threads.', flush=True)


def editor_settings(origin, timeout):
    return {'transport':'relay','endpoint':origin+'/api/chat','model':'server-routing',
            'webProvider':[],'inputModalities':['text'],
            'requestTimeoutSeconds':timeout,'purposeModels':{},'decisionModel':{},'reviewerModel':{},
            'judgeModel':{},'handoffMode':'off','handoffContinuation':{},'handoffDetector':{}}


def adapt_catalog(snapshot, entry):
    data = {'format':'suite-model-hosting','version':1,'models':copy.deepcopy(snapshot['models']),
            'routes':copy.deepcopy(snapshot['routes'])}
    data['models'] = [model for model in data['models'] if model['id'] != entry['id']]+[entry]
    target = {'kind':'local','id':entry['id']}
    data['routes']['default'] = target
    data['routes'].setdefault('inputs', {})['text'] = target
    return data


def lighter_binary(args, log):
    explicit = args.lighter_executable or os.environ.get('LIGHTER_EXECUTABLE') or shutil.which('lighter-serve')
    if explicit:
        path = Path(explicit).expanduser().resolve()
        if not path.is_file() or not os.access(path, os.X_OK):
            raise ValueError('Supply an executable --lighter-executable built with LFM3 support')
        return path
    source = args.lighter_cache/LIGHTER_REVISION
    binary = source/'target/release/lighter-serve'
    if binary.is_file():
        return binary
    if not shutil.which('git') or not shutil.which('cargo'):
        raise ValueError('Install git/Rust cargo, or supply --lighter-executable')
    source.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    print('Building pinned Lighter CPU host; build output: '+str(log), flush=True)
    with log.open('ab') as output:
        if not source.exists():
            subprocess.run(['git','clone','--no-checkout','https://github.com/BDUG/Lighter.git',str(source)],check=True,stdout=output,stderr=output)
        subprocess.run(['git','-C',str(source),'checkout','--detach',LIGHTER_REVISION],check=True,stdout=output,stderr=output)
        actual = subprocess.check_output(['git','-C',str(source),'rev-parse','HEAD'],text=True).strip()
        if actual != LIGHTER_REVISION:
            raise ValueError('Lighter cache revision does not match the pinned source')
        subprocess.run(['cargo','build','--locked','--release','--no-default-features','--features','server','--bin','lighter-serve'],cwd=source,check=True,stdout=output,stderr=output)
    return binary


def request(origin, path='/api/model-hosting', data=None, timeout=30):
    headers = {'Content-Type':'application/json', 'X-Architex-Request' if path=='/api/chat' else 'X-Architex-Admin':'1'}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(origin+path, data=None if data is None else json.dumps(data).encode(), headers=headers)
    try:
        with opener.open(req, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        error.close()
        raise ValueError('Local relay request failed: HTTP '+str(error.code)) from None


def start_relay(args, binary, log):
    command = [sys.executable,'-u','-m','server','--bind','127.0.0.1','--port',str(args.port),
               '--config',str(args.config),'--search-config',str(args.search_config),
               '--server-config',str(args.server_config),'--model-hosting-config',str(args.model_hosting_config),
               '--lighter-executable',str(binary),'--model-hosting-ready-timeout',str(args.startup_timeout),
               '--agent-workspace',str(args.workspace),'--workflow-cwd',str(args.workspace)]
    if not args.online_skills:
        command.append('--skills-offline')
    environment = dict(os.environ, RAYON_NUM_THREADS=str(args.threads))
    output = log.open('ab')
    process = subprocess.Popen(command,cwd=ROOT,env=environment,stdin=subprocess.DEVNULL,
                               start_new_session=os.name != 'nt' and not getattr(args, 'detach_services', False),
                               stdout=subprocess.PIPE,stderr=output,text=True)
    output.close()
    lines = queue.Queue(maxsize=64)
    def read():
        for line in process.stdout:
            if line.startswith(('[inference ', '[model ')):
                print(line, end='', flush=True)
            try:lines.put_nowait(line)
            except queue.Full:pass
    threading.Thread(target=read,daemon=True).start()
    deadline = time.monotonic()+30
    try:
        while time.monotonic()<deadline:
            if process.poll() is not None:
                raise ValueError('Owned relay exited during startup; inspect the private log')
            try:
                line = lines.get(timeout=.2)
            except queue.Empty:
                continue
            match = re.search(r'listening on 127\.0\.0\.1:(\d+)',line)
            if match:
                return process,'http://127.0.0.1:'+match[1],command
        raise ValueError('Owned relay startup timed out')
    except BaseException:
        stop_relay(process)
        raise


def stop_relay(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill();process.wait()
    if process and process.stdout:
        process.stdout.close()


def run(args):
    if args.once and not args.no_vscode:
        raise ValueError('--once stops the relay; use --no-vscode for this check, or omit --once to keep RabbitHole connected')
    if args.port:
        with socket.socket() as probe:
            try:probe.bind(('127.0.0.1',args.port))
            except OSError:raise ValueError('Relay port is occupied; stop its owner or choose --port') from None
    if not args.no_vscode and not shutil.which(args.code):
        raise ValueError('VS Code CLI unavailable; supply --code or explicitly use --no-vscode')
    archive = choose_backup(args)
    choose_context(args)
    if archive:
        command = [str(ROOT/'configmanager.sh'),'collect',str(archive),'--root',str(args.workspace),'--config',str(args.config),
                   '--search-config',str(args.search_config),'--server-config',str(args.server_config),
                   '--model-hosting-config',str(args.model_hosting_config),'--workspace',str(args.workspace),
                   '--vscode-user-dir',str(args.vscode_user_dir),'--code',args.code]
        if args.vscode_profile:command += ['--vscode-profile',args.vscode_profile]
        if not args.no_vscode:command.append('--vscode')
        if not args.backup_no_browser:
            for origin in args.backup_browser_origin or ['http://127.0.0.1:'+str(args.port or 8000)]:
                command += ['--browser-origin',origin]
        print('Creating requested private configuration archive: '+str(archive),flush=True)
        subprocess.run(command,cwd=ROOT,check=True)
    # Prove that the installed editor bridge is available without exporting keys.
    if not args.no_vscode:
        cm.editor_exchange(args,args.vscode_user_dir,{'settings':{}},action='configure')
    args.report.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    log = args.report.with_suffix('.log')
    fd=os.open(log,os.O_WRONLY|os.O_CREAT|os.O_APPEND,0o600);os.close(fd)
    binary = lighter_binary(args,log)
    relay = None
    try:
        relay,origin,command = start_relay(args,binary,log)
        snapshot = request(origin)
        entry = model_entry({'id':'local-lfm3-17b','name':'Local LiquidAI LFM3 1.7B',
            'repository':MODEL_REPOSITORY,'revision':MODEL_REVISION,'inputModalities':['text'],'chatTemplate':'lfm3',
            'maxInputTokens':args.max_input_tokens,'maxTokens':args.max_tokens,
            'requestTimeoutSeconds':args.request_timeout,'port':args.model_port})
        catalog = adapt_catalog(snapshot,entry)
        staged = copy.deepcopy(catalog)
        staged['routes'] = copy.deepcopy(snapshot['routes'])
        # Keep working routes until the new model has actually loaded.
        snapshot = request(origin,data={'action':'save','config':staged})
        print('Preparing LFM3: downloading missing Hugging Face files (cached files are reused), then loading model weights…', flush=True)
        request(origin,data={'action':'start','id':entry['id']})
        deadline,progress = time.monotonic()+args.startup_timeout,0
        while time.monotonic()<deadline:
            if relay.poll() is not None:raise ValueError('Owned relay stopped before LFM3 readiness')
            snapshot = request(origin)
            state = next(state for state in snapshot['states'] if state['id']==entry['id'])
            if state['status']=='ready':
                print('LFM3 download/cache preparation and model loading complete; model ready.', flush=True)
                break
            if state['status']=='failed':raise ValueError('LFM3 startup failed; inspect Model Hosting logs or the private launch log')
            if time.monotonic()>progress:
                print('Waiting for pinned LFM3 weights/load… '+origin,flush=True);progress=time.monotonic()+15
            time.sleep(.25)
        else:raise ValueError('LFM3 readiness deadline exceeded')
        snapshot = request(origin,data={'action':'save','config':catalog})
        print('Checking actual local inference before configuring RabbitHole…',flush=True)
        try:
            inference = request(origin,'/api/chat',{'messages':[{'role':'user','content':args.test_prompt or 'Reply with OK.'}]},
                timeout=args.request_timeout+5)
            if not isinstance(inference,dict) or not isinstance(inference.get('text'),str) or not inference['text'].strip():
                raise ValueError('Local inference returned no text')
        except (ValueError,OSError):
            request(origin,data={'action':'save','config':staged})
            raise ValueError('Local chat preflight failed; RabbitHole settings were not changed. Inspect '+str(log)) from None
        settings = editor_settings(origin,args.request_timeout)
        applied = None
        if not args.no_vscode:
            applied = cm.editor_exchange(args,args.vscode_user_dir,{'settings':settings},action='configure')
            if applied['settings'] != settings:raise ValueError('VS Code effective settings did not match the local relay')
        report = {'format':'tlal-local-relay-inference/v1','relay':{'origin':origin,'pid':relay.pid,'command':command},
                  'model':entry,'routes':snapshot['routes'],
                  'vscode':{'configured':not args.no_vscode,'adapted':settings,'effective':applied},
                  'launcher':{key:str(value) if isinstance(value,Path) else value for key,value in vars(args).items()},
                  'backupArchive':str(archive) if archive else None,'lighterExecutable':str(binary)}
        report['inference'] = inference
        cm.private_write(args.report,json.dumps(report,indent=2).encode())
        print('Local LFM3 is ready. Relay: '+origin+' · Model Hosting: '+origin+'/relay',flush=True)
        print('Adapted configuration report: '+str(args.report),flush=True)
        if args.once:return report
        if getattr(args, 'detach_services', False):
            print('Local inference is ready and remains running independently of this launcher.', flush=True)
            return report
        print('Keep this terminal open. Ctrl-C stops the owned relay and LFM3.',flush=True)
        while relay.poll() is None:time.sleep(.5)
        raise ValueError('Owned relay exited; inspect the private launch log')
    finally:
        stop_relay(relay)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    home=Path.home();config=Path(os.environ.get('XDG_CONFIG_HOME',str(home/'.config')))
    state=Path(os.environ.get('XDG_STATE_HOME',str(home/'.local/state')))
    cache=Path(os.environ.get('XDG_CACHE_HOME',str(home/'.cache')))
    parser.add_argument('--backup',choices=['ask','yes','no'],default='ask',help='Ask before changes (default), or explicitly choose yes/no')
    parser.add_argument('--backup-name',help='ZIP filename; otherwise asked after a yes answer')
    parser.add_argument('--backup-dir',type=Path,default=state/'tlal-os/config-backups')
    parser.add_argument('--backup-no-browser',action='store_true',help='Explicitly omit browser origin data from the optional backup')
    parser.add_argument('--backup-browser-origin',action='append',default=[],help='Repeat for each origin/profile to back up')
    parser.add_argument('--lighter-executable',type=Path,help='Trusted existing LFM3-capable lighter-serve; otherwise use PATH or build pinned source')
    parser.add_argument('--lighter-cache',type=Path,default=cache/'tlal-os/lighter')
    parser.add_argument('--port',type=int,default=8000,help='Loopback relay port; 0 selects an ephemeral port')
    parser.add_argument('--model-port',type=int,default=0,help='Loopback Lighter port; 0 selects an available port')
    context = parser.add_mutually_exclusive_group()
    context.add_argument('--context-tokens',type=int,help='Total input + output context; CPU default 256 total input + output tokens; ask in an interactive terminal (maximum 262144)')
    context.add_argument('--max-input-tokens',type=int,help='Input-only limit; skips the context prompt. Default: suggested context minus --max-tokens')
    parser.add_argument('--max-tokens',type=int,help='Maximum output tokens; ask interactively, otherwise default 64')
    parser.add_argument('--request-timeout',type=int,default=DEFAULT_REQUEST_TIMEOUT,help='Inference/editor timeout in seconds (default 120; 5..1800); timeout is not successful completion')
    parser.add_argument('--startup-timeout',type=int,default=1800,help='Download/load readiness deadline (1..1800 seconds)')
    parser.add_argument('--threads',type=int,help='CPU threads (1..128); ask interactively, otherwise default 4')
    parser.add_argument('--config',type=Path,default=config/'architex-relay/providers.json')
    parser.add_argument('--search-config',type=Path,default=config/'reportix/search.json')
    parser.add_argument('--server-config',type=Path)
    parser.add_argument('--model-hosting-config',type=Path)
    parser.add_argument('--workspace',type=Path,default=Path.cwd())
    parser.add_argument('--report',type=Path)
    parser.add_argument('--code',default='code')
    parser.add_argument('--vscode-user-dir',type=Path,default=cm.editor_user(home))
    parser.add_argument('--vscode-profile')
    parser.add_argument('--bridge-timeout',type=int,default=120)
    parser.add_argument('--no-vscode',action='store_true',help='Explicit headless mode; skip editor adaptation')
    parser.add_argument('--online-skills',action='store_true',help='Enable the normal remote skill index refresh (otherwise offline)')
    parser.add_argument('--test-prompt',help='Optional actual inference request after readiness')
    parser.add_argument('--once',action='store_true',help='Verify/configure then stop owned services, for reproducible checks')
    parser.add_argument('--detach-services',action='store_true',help='Leave the owned relay and local inference running after successful readiness')
    args=parser.parse_args()
    def interrupted(*_):raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM,interrupted)
    args.config=args.config.expanduser().absolute()
    args.server_config=args.server_config or args.config.with_name('server-settings.json')
    args.model_hosting_config=args.model_hosting_config or args.config.with_name('model-hosting.json')
    args.report=args.report or args.config.with_name('localrelayinference.json')
    for key,value in vars(args).items():
        if isinstance(value,Path):setattr(args,key,value.expanduser().absolute())
    try:
        if not 0<=args.port<=65535 or not 0<=args.model_port<=65535 or not (args.threads is None or 1<=args.threads<=128) or not 5<=args.request_timeout<=1800 or not 1<=args.startup_timeout<=1800 or not (args.max_input_tokens is None or 1<=args.max_input_tokens and args.max_input_tokens+(args.max_tokens or 1)<=MODEL_CONTEXT_TOKENS) or not (args.context_tokens is None or (args.max_tokens or 1)<args.context_tokens<=MODEL_CONTEXT_TOKENS) or not (args.max_tokens is None or 1<=args.max_tokens<=4096):
            raise ValueError('Invalid bounded port, thread, token or timeout parameter')
        if not args.workspace.is_dir():raise ValueError('Workspace must exist')
        run(args)
    except KeyboardInterrupt:
        print('Stopped owned local relay and inference.',flush=True)
    except (ValueError,OSError,subprocess.SubprocessError) as error:
        print('Local inference startup failed: '+(str(error) if isinstance(error,ValueError) else type(error).__name__),file=sys.stderr)
        return 1
    return 0


if __name__=='__main__':sys.exit(main())
