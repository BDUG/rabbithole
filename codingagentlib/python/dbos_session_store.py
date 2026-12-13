"""DBOS durable-step adapter for Python's portable async SessionStore contract.

DBOS remains an optional host dependency; this module accepts its runtime
object and imports no DBOS package.
"""
from __future__ import annotations

import inspect
import itertools
import json

FORMAT = "codingagentlib/dbos-session-store-v1"
MAX_SNAPSHOT_BYTES = 1024 * 1024


def _encoded(value, label, maximum):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError(f"{label} must be finite JSON data.") from error
    if len(raw) > maximum:
        raise ValueError(f"{label} exceeds the DBOS store size limit.")
    return raw


def _identity(*values):
    if any(not isinstance(value, str) or not value for value in values):
        raise ValueError("DBOS session and lease identities must be nonempty strings.")


def _operation_id(kind, tenant, session_id, discriminator=""):
    value = json.dumps([FORMAT, kind, tenant, session_id, discriminator], ensure_ascii=True, separators=(",", ":"))
    if len(value.encode("utf-8")) > 2048:
        raise ValueError("DBOS session operation identity exceeds 2 KiB.")
    return value


def create_dbos_session_store(dbos, callbacks, *, max_snapshot_bytes=MAX_SNAPSHOT_BYTES, step_prefix="codingagent.session-store"):
    """Adapt DBOS ``run_step`` calls to the generic async session-store API.

    Callbacks receive one mapping and must be synchronous DBOS step bodies.
    They own durable storage and must deduplicate repeated operation IDs after
    an uncertain result. DBOS remains host-installed and host-configured.
    """
    if dbos is None or not callable(getattr(dbos, "run_step", None)):
        raise ValueError("DBOS session store requires DBOS.run_step.")
    names = ("acquire", "release", "load", "save")
    if not isinstance(callbacks, dict) or any(not callable(callbacks.get(name)) for name in names):
        raise ValueError("DBOS session store requires host callbacks for acquire, release, load and save.")
    if any(inspect.iscoroutinefunction(callbacks[name]) for name in names):
        raise ValueError("DBOS session callbacks must be synchronous step bodies.")
    if type(max_snapshot_bytes) is not int or not 1024 <= max_snapshot_bytes <= MAX_SNAPSHOT_BYTES:
        raise ValueError("DBOS max_snapshot_bytes must be from 1024 through 1048576.")
    if not isinstance(step_prefix, str) or not step_prefix or len(step_prefix) > 80 or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for char in step_prefix):
        raise ValueError("DBOS step_prefix must be 1..80 safe ASCII characters.")

    sequence = itertools.count()

    def invoke(kind, request):
        step_name = f"{step_prefix}.{next(sequence):08d}.{kind}"
        result = dbos.run_step({"name": step_name}, callbacks[kind], request)
        if inspect.isawaitable(result):
            close = getattr(result, "close", None)
            if callable(close):
                close()
            raise ValueError("DBOS run_step and session callbacks must return synchronously.")
        return result

    class DBOSSessionStore:
        format = FORMAT

        async def acquire(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            result = invoke("acquire", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("acquire", tenant, session_id, owner)})
            if type(result) is not bool:
                raise ValueError("DBOS acquire step must return a boolean.")
            return result

        async def release(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            invoke("release", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("release", tenant, session_id, owner)})

        async def load(self, tenant, session_id):
            _identity(tenant, session_id)
            result = invoke("load", {"tenant": tenant, "sessionId": session_id})
            if result is None:
                return None
            copied = json.loads(_encoded(result, "DBOS session snapshot", max_snapshot_bytes))
            if not isinstance(copied, dict):
                raise ValueError("DBOS session snapshot must be an object.")
            return copied

        async def save(self, tenant, session_id, snapshot, expected_revision):
            _identity(tenant, session_id)
            if type(expected_revision) is not int or not 0 <= expected_revision < 2**53 - 1:
                raise ValueError("DBOS expected revision is invalid.")
            copied = json.loads(_encoded(snapshot, "DBOS session snapshot", max_snapshot_bytes))
            operation = _operation_id("save", tenant, session_id, str(expected_revision))
            revision = invoke("save", {"tenant": tenant, "sessionId": session_id, "snapshot": copied, "expectedRevision": expected_revision, "operationId": operation})
            if type(revision) is not int or revision != expected_revision + 1:
                raise ValueError("DBOS save step must return the next session revision.")
            return revision

    return DBOSSessionStore()
