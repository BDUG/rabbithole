"""Restate durable-step adapter for Python's portable async SessionStore API.

Restate remains a host dependency. The host passes a Context/ObjectContext-like
object and its own persistence callbacks; this module imports no Restate SDK.
"""
from __future__ import annotations

import inspect
import itertools
import json

FORMAT = "codingagentlib/restate-session-store-v1"
MAX_SNAPSHOT_BYTES = 1024 * 1024


def _encoded(value, label, maximum):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError(f"{label} must be finite JSON data.") from error
    if len(raw) > maximum:
        raise ValueError(f"{label} exceeds the Restate store size limit.")
    return raw


def _identity(*values):
    if any(not isinstance(value, str) or not value for value in values):
        raise ValueError("Restate session and lease identities must be nonempty strings.")


def _operation_id(kind, tenant, session_id, discriminator=""):
    value = json.dumps([FORMAT, kind, tenant, session_id, discriminator], ensure_ascii=True, separators=(",", ":"))
    if len(value.encode("utf-8")) > 2048:
        raise ValueError("Restate session operation identity exceeds 2 KiB.")
    return value


def create_restate_session_store(context, callbacks, *, max_snapshot_bytes=MAX_SNAPSHOT_BYTES, step_prefix="codingagent.session-store"):
    """Adapt a Restate context's named ``run_typed`` steps to async storage.

    Each callback receives one mapping and runs inside a journaled Restate
    step. Callbacks own persistence, revision checks, and idempotency for
    uncertain external commits. Supply deterministic CoreAgent clocks and IDs,
    and route model/tool side effects through Restate durable steps as well.
    """
    if context is None or not callable(getattr(context, "run_typed", None)):
        raise ValueError("Restate session store requires a Context with run_typed.")
    names = ("acquire", "release", "load", "save")
    if not isinstance(callbacks, dict) or any(not callable(callbacks.get(name)) for name in names):
        raise ValueError("Restate session store requires host callbacks for acquire, release, load and save.")
    if type(max_snapshot_bytes) is not int or not 1024 <= max_snapshot_bytes <= MAX_SNAPSHOT_BYTES:
        raise ValueError("Restate max_snapshot_bytes must be from 1024 through 1048576.")
    if not isinstance(step_prefix, str) or not step_prefix or len(step_prefix) > 80 or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for char in step_prefix):
        raise ValueError("Restate step_prefix must be 1..80 safe ASCII characters.")

    sequence = itertools.count()

    async def invoke(kind, request):
        step_name = f"{step_prefix}.{next(sequence):08d}.{kind}"
        result = context.run_typed(step_name, callbacks[kind], request=request)
        if inspect.isawaitable(result):
            result = await result
        return result

    class RestateSessionStore:
        format = FORMAT

        async def acquire(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            result = await invoke("acquire", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("acquire", tenant, session_id, owner)})
            if type(result) is not bool:
                raise ValueError("Restate acquire step must return a boolean.")
            return result

        async def release(self, tenant, session_id, owner):
            _identity(tenant, session_id, owner)
            await invoke("release", {"tenant": tenant, "sessionId": session_id, "owner": owner, "operationId": _operation_id("release", tenant, session_id, owner)})

        async def load(self, tenant, session_id):
            _identity(tenant, session_id)
            result = await invoke("load", {"tenant": tenant, "sessionId": session_id})
            if result is None:
                return None
            copied = json.loads(_encoded(result, "Restate session snapshot", max_snapshot_bytes))
            if not isinstance(copied, dict):
                raise ValueError("Restate session snapshot must be an object.")
            return copied

        async def save(self, tenant, session_id, snapshot, expected_revision):
            _identity(tenant, session_id)
            if type(expected_revision) is not int or not 0 <= expected_revision < 2**53 - 1:
                raise ValueError("Restate expected revision is invalid.")
            copied = json.loads(_encoded(snapshot, "Restate session snapshot", max_snapshot_bytes))
            operation = _operation_id("save", tenant, session_id, str(expected_revision))
            revision = await invoke("save", {"tenant": tenant, "sessionId": session_id, "snapshot": copied, "expectedRevision": expected_revision, "operationId": operation})
            if type(revision) is not int or revision != expected_revision + 1:
                raise ValueError("Restate save step must return the next session revision.")
            return revision

    return RestateSessionStore()
