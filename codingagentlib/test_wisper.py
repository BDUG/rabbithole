import json
import pathlib
import unittest

from codingagentlib.python import wisper

FIXTURES = pathlib.Path(__file__).parent / 'fixtures'


def fixture(name):
    return json.loads((FIXTURES / name).read_text())


class WisperTests(unittest.TestCase):
    def test_validate_and_project_portable_archive(self):
        document = fixture('wisper-conversation-v1.json')
        self.assertIs(wisper.validate(document), document)
        transcript = wisper.to_transcript(document)
        self.assertEqual(transcript[1]['text'], 'I found one unclear sentence.')
        self.assertEqual(transcript[1]['media'][0]['name'], 'review.png')
        self.assertEqual(transcript[1]['media'][0]['id'], 'image-1')
        self.assertEqual(len(transcript[1]['interactions']), 2)
        round_trip = wisper.archive_from_messages(
            conversation_id=document['conversationId'], app=document['app'], messages=transcript,
            created_at=document['createdAt'], exported_at=document['exportedAt'],
            parent_conversation_id=document['parentConversationId'], participants=document['participants'],
            attachments=document['attachments'], agent_events=document['agentEvents'], extensions=document['extensions'],
        )
        self.assertEqual(round_trip, document)

    def test_legacy_migration_drops_provider_context_and_retains_visible_data(self):
        migrated = wisper.from_legacy(fixture('suite-conversation-v1.json'), 'textiX')
        self.assertEqual(migrated['format'], wisper.FORMAT)
        self.assertEqual(migrated['messages'][0]['id'], 'legacy-message-1')
        self.assertEqual(migrated['messages'][0]['content'][0]['text'], 'Earlier design goal')
        self.assertNotIn('PRIVATE provider request', json.dumps(migrated))
        self.assertEqual(migrated['interactions'][-1]['data']['status'], 'pending')
        with self.assertRaisesRegex(ValueError, 'for markiX'):
            wisper.from_legacy(fixture('suite-conversation-v1.json'), 'markiX')

    def test_invalid_links_sequences_and_remote_urls_are_rejected(self):
        document = fixture('wisper-conversation-v1.json')
        with self.assertRaisesRegex(ValueError, 'out-of-order'):
            wisper.validate({**document, 'messages': list(reversed(document['messages']))})
        with self.assertRaisesRegex(ValueError, 'timestamp'):
            wisper.validate({**document, 'createdAt': '2026-02-29T03:04:05Z'})
        broken_padding = {**document, 'attachments': [{**document['attachments'][0], 'dataUrl': 'data:image/png;base64,AB=='}]}
        with self.assertRaisesRegex(ValueError, 'padding'):
            wisper.validate(broken_padding)
        broken = {**document, 'attachments': [{**document['attachments'][0], 'dataUrl': None, 'url': 'http://example.test/a.png'}]}
        with self.assertRaisesRegex(ValueError, 'HTTPS'):
            wisper.validate(broken)
        with self.assertRaisesRegex(ValueError, 'interaction'):
            wisper.validate({**document, 'interactions': [{'id': 'x', 'messageId': 'missing', 'type': 'comment', 'data': {}}]})

    def test_session_projection_preserves_legacy_event_payloads(self):
        archive = wisper.from_session({'id': 'session-1', 'tool': 'codeiX', 'goal': 'Inspect safely', 'events': [
            {'index': 0, 'time': '2026-01-02T03:04:05Z', 'kind': 'tool_call', 'value': {'step': 1, 'callId': 'call-1', 'tool': 'lookup', 'args': {'id': 'x'}}},
            {'index': 1, 'kind': 'tool_result', 'value': {'step': 1, 'callId': 'call-1', 'ok': True}},
        ]})
        self.assertEqual(archive['messages'][0]['content'][0]['text'], 'Inspect safely')
        self.assertEqual(archive['agentEvents'][0]['type'], 'agent.tool_call')
        self.assertEqual(archive['agentEvents'][0]['payload']['legacyValue']['callId'], 'call-1')
        self.assertEqual(archive['agentEvents'][0]['occurredAt'], '2026-01-02T03:04:05Z')
        self.assertEqual(archive['agentEvents'][1]['payload']['legacyValue']['callId'], 'call-1')


if __name__ == '__main__':
    unittest.main()
