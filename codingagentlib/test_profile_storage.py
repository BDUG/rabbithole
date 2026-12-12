"""Cross-language Agent Profile session-store selection contract tests."""

import json
from pathlib import Path
import unittest

from codingagentlib import AGENT_PROFILE_FORMAT, profile_worktree_backend, select_profile_session_store
from .python.core import create_agent


FIXTURE = Path(__file__).parent / 'fixtures' / 'profile-storage-cases.json'


class RecordingStore:
    def __init__(self):
        self.sessions = {}
        self.saves = 0

    def acquire(self, tenant, identity, owner):
        return True

    def release(self, tenant, identity, owner):
        return None

    def load(self, tenant, identity):
        return self.sessions.get((tenant, identity))

    def save(self, tenant, identity, state, revision):
        self.saves += 1
        self.sessions[(tenant, identity)] = {**state, 'revision': revision + 1}
        return revision + 1


class ProfileStorageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = json.loads(FIXTURE.read_text(encoding='utf-8'))

    def test_backend_validation_matches_shared_contract_fixture(self):
        self.assertEqual(AGENT_PROFILE_FORMAT, self.cases['format'])
        for item in self.cases['validCases']:
            profile = item['profile'] if item['profilePresent'] else None
            with self.subTest(case=item['name']):
                self.assertEqual(profile_worktree_backend(profile), item['backend'])
        for item in self.cases['invalidCases']:
            with self.subTest(case=item['name']):
                with self.assertRaises(ValueError):
                    profile_worktree_backend(item['profile'])

    def test_selection_preserves_inheritance_and_validates_host_adapters(self):
        inherited, local = RecordingStore(), RecordingStore()
        backend, store = select_profile_session_store(None, inherited_store=inherited)
        self.assertEqual(backend, 'inherit')
        self.assertIs(store, inherited)
        profile = next(item['profile'] for item in self.cases['validCases'] if item['backend'] == 'local')
        backend, store = select_profile_session_store(profile, stores={'local': local}, inherited_store=inherited)
        self.assertEqual(backend, 'local')
        self.assertIs(store, local)
        with self.assertRaisesRegex(ValueError, 'no configured database session store'):
            select_profile_session_store(next(item['profile'] for item in self.cases['validCases'] if item['backend'] == 'database'))
        with self.assertRaisesRegex(ValueError, 'no configured local session store'):
            select_profile_session_store(profile, stores={'local': object()})

    def test_generic_python_core_uses_the_profile_selected_store(self):
        inherited, local = RecordingStore(), RecordingStore()
        profile = next(item['profile'] for item in self.cases['validCases'] if item['backend'] == 'local')
        agent = create_agent(
            model=lambda request: {
                'sessionId': request['sessionId'], 'step': request['step'], 'status': 'done',
                'plan': 'Finish', 'action': None, 'summary': 'Stored',
            },
            session_store=inherited,
            session_stores={'local': local},
            profile=profile,
        )

        self.assertEqual(agent.run('Use the selected session store')['status'], 'complete')
        self.assertGreater(local.saves, 0)
        self.assertEqual(inherited.saves, 0)
