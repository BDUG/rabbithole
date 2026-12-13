import unittest
import json
import os
from pathlib import Path
import tempfile

from codingagentlib import AgentTrail, docker_command, instantiate_fleet, normalize_fleet_definition, run_fleet, verify_agent_trail


class AgentFleetTests(unittest.TestCase):
    def setUp(self):
        self.definition = {
            'format': 'codingagentlib/agent-fleet-definition-v1',
            'id': 'release-review',
            'name': 'Release Review',
            'pods': [{'id': 'review', 'agents': [
                {'id': 'security', 'title': 'Security'},
                {'id': 'builder', 'enabled': False},
            ]}],
        }

    def test_definition_validation_and_callback_binding(self):
        normalized = normalize_fleet_definition(self.definition)
        fleet = instantiate_fleet(normalized, {'security': lambda context: context['agentId']})
        result = run_fleet(fleet)
        self.assertEqual(result['status'], 'completed')
        self.assertEqual(result['results'][0]['value'], 'security')
        self.assertTrue(verify_agent_trail(result['trail']))
        with self.assertRaisesRegex(ValueError, 'No host callback'):
            instantiate_fleet(normalized, {})

    def test_trail_tampering_is_detected(self):
        trail = AgentTrail('python-trail')
        trail.append('agent.started', {'agentId': 'one'})
        document = trail.snapshot()
        self.assertTrue(verify_agent_trail(document))
        document['events'][0]['data']['agentId'] = 'two'
        self.assertFalse(verify_agent_trail(document))

    def test_definition_limits_are_enforced(self):
        with self.assertRaisesRegex(ValueError, '1..8 pods'):
            normalize_fleet_definition({**self.definition, 'pods': [
                {'id': f'pod-{index}', 'agents': [{'id': f'agent-{index}'}]} for index in range(9)
            ]})

    def test_javascript_portable_trail_fixture_verifies_in_python(self):
        fixtures = Path(__file__).parent / 'testdata'
        for name in ('agent-trail-v1.json', 'agent-trail-session-export-v1.json'):
            with self.subTest(fixture=name):
                document = json.loads((fixtures / name).read_text(encoding='utf-8'))
                self.assertTrue(verify_agent_trail(document))

    def test_docker_adapter_rejects_floating_images_and_network_access(self):
        with self.assertRaisesRegex(ValueError, 'digest-pinned'):
            docker_command(workspace=Path.cwd(), image='agent:latest', command='/agent')
        with self.assertRaisesRegex(ValueError, 'network=none'):
            docker_command(workspace=Path.cwd(), image='agent@sha256:' + 'a' * 64, command='/agent', network='bridge')

    @unittest.skipIf(os.name == 'nt', 'Uses a POSIX fake Docker executable.')
    def test_docker_adapter_bounds_output_and_removes_timed_out_container(self):
        with tempfile.TemporaryDirectory(prefix='rabbithole-fake-docker-') as temporary:
            root = Path(temporary)
            executable = root / 'docker'
            log = root / 'docker.log'
            executable.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"\nif [ "$1" = run ]; then i=0; while [ "$i" -lt 6000 ]; do printf x; i=$((i+1)); done; exec sleep 10; fi\n', encoding='utf-8')
            executable.chmod(0o700)
            old_path, old_log = os.environ.get('PATH'), os.environ.get('FAKE_DOCKER_LOG')
            os.environ['PATH'] = str(root) + os.pathsep + (old_path or '')
            os.environ['FAKE_DOCKER_LOG'] = str(log)
            try:
                result = docker_command(workspace=Path.cwd(), image='agent@sha256:' + 'a' * 64,
                                         command='/agent', timeout_ms=1000, max_output_bytes=1024)
                self.assertTrue(result['timedOut'])
                self.assertLessEqual(len(result['stdout'].encode()), 1024)
                calls = log.read_text(encoding='utf-8')
                import re
                name = re.search(r'--name (rabbithole-agent-[a-f0-9]+)', calls).group(1)
                self.assertIn(f'stop --time 2 {name}', calls)
                self.assertIn(f'rm --force {name}', calls)
            finally:
                if old_path is None:
                    os.environ.pop('PATH', None)
                else:
                    os.environ['PATH'] = old_path
                if old_log is None:
                    os.environ.pop('FAKE_DOCKER_LOG', None)
                else:
                    os.environ['FAKE_DOCKER_LOG'] = old_log


if __name__ == '__main__':
    unittest.main()
