"""RFC 7662 HTTPS introspection adapter for the SuiteDB ASGI host.

No token caching: revocation is checked on each request. Namespace grants come
only from host-configured scope mappings, never token-supplied namespace claims.
"""
import base64
import json
import math
import ssl
import time
from urllib.parse import quote_plus, urlencode, urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .database_asgi import DatabasePrincipal


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _https(value):
    url = urlsplit(value)
    if url.scheme != 'https' or not url.netloc or url.username or url.password or url.query or url.fragment:
        raise ValueError('Use a configured HTTPS URL without credentials, query or fragment')
    return value


def _timestamp(value):
    return type(value) in (int, float) and math.isfinite(value)


def _claims(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate introspection claim')
        result[key] = value
    return result


class IntrospectionVerifier:
    """Client-secret Basic introspection; scope_grants maps scopes to read/write sets.

    The issuer must return active, iss, aud, sub and exp, plus optional nbf and
    space-delimited scope. Missing/ambiguous claims deny access. Never pass an
    unrelated upstream access token as the introspection client credential.
    """
    def __init__(self, *, endpoint, issuer, client_id, client_secret, scope_grants,
                 timeout=3, ssl_context=None, clock=time.time):
        self.endpoint, self.issuer = _https(endpoint), _https(issuer)
        if not isinstance(client_id, str) or not client_id or not isinstance(client_secret, str) or not client_secret:
            raise ValueError('Introspection client credentials required')
        if not 0 < timeout <= 5:
            raise ValueError('Introspection timeout must be 0..5 seconds')
        context = ssl_context or ssl.create_default_context()
        if context.verify_mode != ssl.CERT_REQUIRED or not context.check_hostname:
            raise ValueError('Verified TLS and hostname checking required')
        self.opener = build_opener(ProxyHandler({}), HTTPSHandler(context=context), _NoRedirect())
        credentials = quote_plus(client_id, safe='')+':'+quote_plus(client_secret, safe='')
        self.authorization = 'Basic '+base64.b64encode(credentials.encode()).decode()
        self.timeout, self.clock = timeout, clock
        self.grants = {}
        for scope, grants in scope_grants.items():
            if not isinstance(scope, str) or not scope or any(c.isspace() for c in scope):
                raise ValueError('Scope names must be nonempty single words')
            if not isinstance(grants, dict) or set(grants) - {'read', 'write'}:
                raise ValueError('Scope grants require read/write namespace lists')
            normalized = {}
            for kind in ('read', 'write'):
                names = grants.get(kind, ())
                if not isinstance(names, (list, tuple, set, frozenset)) or any(not isinstance(n, str) or not n or len(n) > 256 or '\0' in n for n in names):
                    raise ValueError('Scope grants require exact namespace names')
                normalized[kind] = frozenset(names)
            self.grants[scope] = normalized

    async def __call__(self, token, resource):
        # ASGI awaits cancellation-safe execution so outstanding network work is
        # included in its admission accounting, just like a database transaction.
        from .database_asgi import DatabaseASGI
        try:
            return await DatabaseASGI.execute(self.verify, token, resource)
        except (OSError, ValueError, TypeError, OverflowError, RecursionError):
            return None

    def verify(self, token, resource):
        _https(resource)
        if not isinstance(token, str) or not 0 < len(token) <= 16384 or any(c.isspace() for c in token):
            return None
        request = Request(self.endpoint, data=urlencode({'token': token, 'token_type_hint': 'access_token'}).encode(),
                          headers={'Authorization': self.authorization, 'Content-Type': 'application/x-www-form-urlencoded',
                                   'Accept': 'application/json'}, method='POST')
        with self.opener.open(request, timeout=self.timeout) as response:
            if response.status != 200 or response.headers.get_content_type() != 'application/json':
                return None
            raw = response.read(65537)
            if len(raw) > 65536:
                return None
            claims = json.loads(raw, object_pairs_hook=_claims)
        return self.principal(claims, resource)

    def principal(self, claims, resource):
        if not isinstance(claims, dict) or claims.get('active') is not True or claims.get('iss') != self.issuer:
            return None
        subject, audience, expiration = claims.get('sub'), claims.get('aud'), claims.get('exp')
        if not isinstance(subject, str) or not 0 < len(subject) <= 1024:
            return None
        if isinstance(audience, str):
            audience = [audience]
        if not isinstance(audience, list) or any(not isinstance(a, str) for a in audience) or resource not in audience:
            return None
        now = self.clock()
        if not _timestamp(expiration) or expiration <= now:
            return None
        if 'nbf' in claims and (not _timestamp(claims['nbf']) or claims['nbf'] > now):
            return None
        scope = claims.get('scope', '')
        if not isinstance(scope, str) or len(scope) > 16384:
            return None
        read, write = set(), set()
        for name in scope.split():
            grant = self.grants.get(name)
            if grant:
                read.update(grant['read'])
                write.update(grant['write'])
        return DatabasePrincipal(subject, frozenset(read), frozenset(write))
