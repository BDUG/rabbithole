import unittest
from server import http_trace
class TraceTests(unittest.TestCase):
    def test_payloads_and_credentials(self):
        value=http_trace.trace('https://user:password@example.com/chat?api-version=2026&key=secret',{'Authorization':'Bearer secret','X-goog-api-key':'secret','Content-Type':'application/json'},b'{"messages":[{"content":"hello"}],"apiKey":"secret"}')
        http_trace.response(value,429,{'Set-Cookie':'secret','Retry-After':'3'},b'{"error":"quota","access_token":"secret"}')
        self.assertNotIn('secret',str(value));self.assertNotIn('user:password',str(value));self.assertIn('api-version=2026',value['request']['url'])
        self.assertEqual(value['request']['body']['messages'][0]['content'],'hello');self.assertEqual(value['response']['status'],429);self.assertEqual(value['response']['headers']['Retry-After'],'3')
    def test_invalid_response_retained(self):
        self.assertEqual(http_trace.body(b'not json'),'not json')
    def test_configured_gateway_credentials_are_redacted_by_any_name(self):
        # Extra provider headers are operator-chosen, so redaction cannot rely
        # on a fixed list of names. A leak here would publish a live token.
        headers={'CF-Access-Client-Id':'client.access','CF-Access-Client-Secret':'gateway-secret',
                 'X-Vault-Token':'vault-secret','Ocp-Apim-Subscription-Key':'azure-secret',
                 'User-Agent':'TLAL-OS-relay/1.0','Content-Type':'application/json'}
        value=http_trace.trace('https://gateway.example/v1/chat/completions',headers,b'{"model":"m"}')
        self.assertNotIn('secret',str(value))
        for name in ['CF-Access-Client-Id','CF-Access-Client-Secret','X-Vault-Token','Ocp-Apim-Subscription-Key']:
            self.assertEqual(value['request']['headers'][name],'[REDACTED]',name)
        # A configured User-Agent is a diagnostic, not a credential.
        self.assertEqual(value['request']['headers']['User-Agent'],'TLAL-OS-relay/1.0')
    def test_accounting_and_rate_limit_fields_stay_readable(self):
        # Matching credential words as whole segments keeps a trace useful:
        # "token" must not swallow max_tokens or X-RateLimit-Remaining-Tokens.
        value=http_trace.trace('https://api.openai.com/v1/chat/completions',{'Content-Type':'application/json'},
                               b'{"model":"m","max_tokens":4096,"max_completion_tokens":16}')
        http_trace.response(value,429,{'X-RateLimit-Remaining-Tokens':'12','Retry-After':'3','X-Request-Id':'req-1'},
                            b'{"usage":{"prompt_tokens":11,"completion_tokens":2,"total_tokens":13}}')
        self.assertEqual(value['request']['body']['max_tokens'],4096)
        self.assertEqual(value['request']['body']['max_completion_tokens'],16)
        self.assertEqual(value['response']['headers']['X-RateLimit-Remaining-Tokens'],'12')
        self.assertEqual(value['response']['headers']['X-Request-Id'],'req-1')
        self.assertEqual(value['response']['body']['usage']['total_tokens'],13)
