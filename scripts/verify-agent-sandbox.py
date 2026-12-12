#!/usr/bin/env python3
"""Explicit opt-in checks against an already-installed, approved pinned image.

Image must provide python3; no images are pulled or built.
"""
import argparse
import json
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from codingagentlib.python.docker_sandbox import DockerSandbox, build_docker_args


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image',required=True)
    args=parser.parse_args()
    results=[]
    with tempfile.TemporaryDirectory(prefix='agent-sandbox-') as directory:
        sandbox=DockerSandbox(directory,default_image=args.image,require_digest=True,output_limit=4096)
        probe="""
import json,os
assert os.getuid()!=0
assert os.listdir('/sys/class/net')==['lo']
status=open('/proc/self/status').read()
assert 'NoNewPrivs:\\t1' in status
assert int(next(x.split(':')[1] for x in status.splitlines() if x.startswith('CapEff:')).strip(),16)==0
try:
    open('/workspace/denied.txt','w').write('denied')
except OSError:
    pass
else:
    raise AssertionError('Workspace must be read-only')
try:
    open('/etc/denied.txt','w').write('denied')
except OSError:
    pass
else:
    raise AssertionError('Root filesystem must be read-only')
assert int(open('/sys/fs/cgroup/memory.max').read())<=536870912
assert int(open('/sys/fs/cgroup/pids.max').read())<=128
print(json.dumps({'nonRoot':True,'network':'none','readOnlyWorkspace':True,'readOnlyRoot':True,'capabilitiesDropped':True,'resourceLimits':True}))
"""
        result=sandbox.run_task(['-c',probe],read_only=True)
        assert result['ok'],result
        results.append({'case':'isolation','passed':True,'receipt':result})
        result=sandbox.run_task(['-c',"import sys;sys.stdout.write('x'*1000000)"],read_only=True)
        assert result['outputLimited'] and not result['ok'],result
        results.append({'case':'output-limit','passed':True,'containerName':result['containerName']})
        timeout=sandbox.run_task(['-c','import time;time.sleep(30)'],read_only=True,timeout=1)
        assert timeout['timedOut'] and not timeout['ok'],timeout
        results.append({'case':'timeout','passed':True,'containerName':timeout['containerName']})
        cancel=threading.Event();timer=threading.Timer(1,cancel.set);timer.start()
        try:cancelled=sandbox.run_task(['-c','import time;time.sleep(30)'],read_only=True,cancel_event=cancel)
        finally:timer.cancel()
        assert cancelled['cancelled'] and not cancelled['ok'],cancelled
        results.append({'case':'cancellation','passed':True,'containerName':cancelled['containerName']})
        for name in [result['containerName'],timeout['containerName'],cancelled['containerName'],results[0]['receipt']['containerName']]:
            checked=subprocess.run(['docker','inspect',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
            assert checked.returncode!=0,'Container remains after cleanup: '+name
        results.append({'case':'cleanup','passed':True})
        # Simulate the relay and its Docker client being killed after task start.
        name='suite-orphan-'+uuid.uuid4().hex[:16]
        argv=build_docker_args(directory,['-c',"import time;print('watchdog-started',flush=True);time.sleep(120)"],image=args.image,entrypoint='python3',watchdog_seconds=4)
        argv[2:2]=['--name',name]
        client=subprocess.Popen(argv,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            assert client.stdout.readline().strip()=='watchdog-started','watchdog task did not start'
            client.kill();client.wait(timeout=3)
            deadline=time.monotonic()+9
            while time.monotonic()<deadline:
                checked=subprocess.run(['docker','inspect',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
                if checked.returncode:break
                time.sleep(.2)
            else:raise AssertionError('Orphaned task container survived its in-container deadline')
            results.append({'case':'host-client-crash','passed':True,'watchdogSeconds':4})
        finally:
            if client.poll() is None:client.kill();client.wait(timeout=3)
            client.stdout.close();client.stderr.close()
            subprocess.run(['docker','rm','--force',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5,check=False)
    print(json.dumps({'image':args.image,'cases':results,'limitations':['One local Linux image/daemon; host power loss, other platforms and full release qualification remain separate.']}))


if __name__=='__main__':main()
