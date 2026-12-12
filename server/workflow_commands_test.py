import json
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from server.workflow_commands import Commands

class CommandTests(unittest.TestCase):
    def request(self,args,**extra):
        return dict(id=str(uuid.uuid4()),command=sys.executable,args=args,stdin='',timeout=2000,**extra)
    def test_default_denial_and_validation(self):
        with self.assertRaises(PermissionError):Commands().run({})
        runner=Commands([sys.executable])
        with self.assertRaises(PermissionError):runner.run({**self.request([]),'command':'unknown'})
        with self.assertRaises(ValueError):runner.run({**self.request([]),'args':['bad\0value']})
    def test_arguments_stdin_cwd_and_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            runner=Commands([sys.executable],directory)
            value='literal; $(not-a-shell)'
            result=runner.run({**self.request(['-c','import json,sys,os; print(json.dumps([sys.argv[1],sys.stdin.read(),os.getcwd()]))',value]),'stdin':'input data'})
            self.assertEqual(result['exitCode'],0)
            self.assertEqual(json.loads(result['stdout']),[value,'input data',directory])
            result=runner.run(self.request(['-c','import sys; print("bad",file=sys.stderr);sys.exit(7)']))
            self.assertEqual(result['exitCode'],7);self.assertIn('bad',result['stderr'])
    def test_sandbox_dispatch_preserves_host_allowlist_stdin_and_receipt(self):
        class Sandbox:
            def __init__(self):self.call=None
            def run_task(self,args,**kwargs):
                self.call=(args,kwargs)
                return {'stdout':'sandbox output','stderr':'','exitCode':0,'cancelled':False,'timedOut':False,'outputLimited':True,'image':'pinned@sha256:'+('a'*64)}
        with tempfile.TemporaryDirectory() as directory:
            sandbox=Sandbox();runner=Commands([sys.executable],directory,sandbox=sandbox)
            request={**self.request(['-c','pass']),'sandbox':True,'stdin':'payload'}
            result=runner.run(request)
            args,options=sandbox.call
            self.assertEqual(args,['-c','pass'])
            self.assertEqual(options['entrypoint'],Path(sys.executable).name)
            self.assertEqual(options['stdin'],'payload')
            self.assertEqual(options['timeout_ms'],2000)
            self.assertEqual(options['watchdog_seconds'],12)
            self.assertTrue(result['truncated'])
            self.assertEqual(result['execution'],'docker')
            self.assertTrue(result['image'].endswith('a'*64))
            with self.assertRaises(PermissionError):Commands([sys.executable],directory).run(request)
    def test_timeout_output_limit_and_cancel(self):
        runner=Commands([sys.executable])
        result=runner.run({**self.request(['-c','import time;time.sleep(10)']),'timeout':100})
        self.assertTrue(result['timedOut'])
        result=runner.run(self.request(['-c','print("x"*1000000)']))
        self.assertTrue(result['truncated']);self.assertLessEqual(len(result['stdout'].encode()),64000)
        request=self.request(['-c','import time;time.sleep(10)'])
        timer=threading.Timer(.1,lambda:runner.cancel(request['id']));timer.start()
        result=runner.run(request);timer.join();self.assertTrue(result['cancelled'])
        request=self.request(['-c','print("must not run")']);runner.cancel(request['id'])
        self.assertTrue(runner.run(request)['cancelled'])
        with self.assertRaises(ValueError):runner.run(request)

if __name__=='__main__':unittest.main()
