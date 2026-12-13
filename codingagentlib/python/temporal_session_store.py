"""Temporal Activity adapter for Python's portable async SessionStore contract."""
from __future__ import annotations

import inspect
import json

FORMAT = "codingagentlib/temporal-session-store-v1"
MAX_SNAPSHOT_BYTES = 1024 * 1024


def _encoded(value, label, maximum):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError(f"{label} must be finite JSON data.") from error
    if len(raw) > maximum:
        raise ValueError(f"{label} exceeds the Temporal store size limit.")
    return raw


def _identity(*values):
    if any(not isinstance(value, str) or not value for value in values):
        raise ValueError("Temporal session and lease identities must be nonempty strings.")


def _operation_id(kind, tenant, session_id, discriminator=""):
    value = json.dumps([FORMAT, kind, tenant, session_id, discriminator], ensure_ascii=True, separators=(",", ":"))
    if len(value.encode("utf-8")) > 2048:
        raise ValueError("Temporal session operation identity exceeds 2 KiB.")
    return value


def create_temporal_session_store(activities, *, max_snapshot_bytes=MAX_SNAPSHOT_BYTES):
    """Adapt proxied async Temporal Activities without importing Temporal.

    Activity callables receive one mapping. Implementations own durable storage,
    idempotency, timeout/retry policy, and cancellation behavior.
    """
    if not isinstance(activities, dict) or any(not callable(activities.get(name)) for name in ("acquire", "release", "load", "save")):
        raise ValueError("Temporal session store requires proxied acquire, release, load and save Activities.")
    if type(max_snapshot_bytes) is not int or not 1024 <= max_snapshot_bytes <= MAX_SNAPSHOT_BYTES:
        raise ValueError("Temporal max_snapshot_bytes must be from 1024 through 1048576.")

    async def invoke(name, request):
        result = activities[name](request)
        if inspect.isawaitable(result):
            result = await result
        return result

    class TemporalSessionStore:
        format = FORMAT

        async def acquire(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            result = await invoke("acquire", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("acquire", tenant, session_id, owner)})
            if type(result) is not bool:
                raise ValueError("Temporal acquire Activity must return a boolean.")
            return result

        async def release(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            await invoke("release", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("release", tenant, session_id, owner)})

        async def load(self, tenant, session_id):
            _identity(tenant, session_id)
            result = await invoke("load", {"tenant": tenant, "sessionId": session_id})
            if result is None:
                return None
            copied = json.loads(_encoded(result, "Temporal session snapshot", max_snapshot_bytes))
            if not isinstance(copied, dict):
                raise ValueError("Temporal session snapshot must be an object.")
            return copied

        async def save(self, tenant, session_id, snapshot, expected_revision):
            _identity(tenant, session_id)
            if type(expected_revision) is not int or not 0 <= expected_revision < 2**53 - 1:
                raise ValueError("Temporal expected revision is invalid.")
            copied = json.loads(_encoded(snapshot, "Temporal session snapshot", max_snapshot_bytes))
            if not isinstance(copied, dict):
                raise ValueError("Temporal session snapshot must be an object.")
            operation = _operation_id("save", tenant, session_id, str(expected_revision))
            revision = await invoke("save", {"tenant": tenant, "sessionId": session_id, "snapshot": copied, "expectedRevision": expected_revision, "operationId": operation})
            if type(revision) is not int or revision != expected_revision + 1:
                raise ValueError("Temporal save Activity must return the next session revision.")
            return revision

    return TemporalSessionStore()
