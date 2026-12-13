"""Portable one-shot session wakeup contract; timer ownership stays with the host."""
from __future__ import annotations

import inspect
import json
import re
import time

MAX_DELAY_MS = 366 * 24 * 60 * 60 * 1000
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")


class SessionWakeups:
    def __init__(self, session_id, schedule, claim, cancel):
        if not isinstance(session_id, str) or not _ID.fullmatch(session_id) or not all(callable(fn) for fn in (schedule, claim, cancel)):
            raise ValueError("Session wakeups require a session ID and host callbacks.")
        self.session_id, self._schedule, self._claim, self._cancel = session_id, schedule, claim, cancel

    async def _call(self, callback, request, cancel):
        if cancel is not None and cancel.is_set(): raise RuntimeError("Session wakeup operation cancelled.")
        result = callback({"sessionId": self.session_id, **request}, cancel)
        if inspect.isawaitable(result): result = await result
        if cancel is not None and cancel.is_set(): raise RuntimeError("Session wakeup operation cancelled.")
        if not isinstance(result, dict) or result.get("sessionId") != self.session_id or result.get("wakeupId") != request["wakeupId"]:
            raise ValueError("Host returned a wakeup for a different session or ID.")
        return json.loads(json.dumps(result))

    async def schedule_wakeup(self, wakeup_id, at, reason, *, idempotency_key, cancel=None):
        delay = at - int(time.time() * 1000) if isinstance(at, int) and not isinstance(at, bool) else -1
        if not isinstance(wakeup_id, str) or not _ID.fullmatch(wakeup_id) or not isinstance(idempotency_key, str) or not _ID.fullmatch(idempotency_key) or delay < 1000 or delay > MAX_DELAY_MS or not isinstance(reason, str) or not reason.strip() or len(reason.encode("utf-8")) > 500:
            raise ValueError("Invalid one-shot session wakeup.")
        result = await self._call(self._schedule, {"wakeupId": wakeup_id, "at": at, "reason": reason, "idempotencyKey": idempotency_key}, cancel)
        if result.get("at") != at or result.get("status") not in {"scheduled", "already_scheduled", "rejected"}: raise ValueError("Host returned an invalid wakeup receipt.")
        return result

    async def claim_wakeup(self, wakeup_id, *, cancel=None):
        if not isinstance(wakeup_id, str) or not _ID.fullmatch(wakeup_id): raise ValueError("Invalid session wakeup ID.")
        result = await self._call(self._claim, {"wakeupId": wakeup_id}, cancel)
        if result.get("status") not in {"due", "already_claimed", "not_due", "cancelled", "uncertain"}: raise ValueError("Host returned an invalid wakeup claim.")
        return result

    async def cancel_wakeup(self, wakeup_id, *, cancel=None):
        if not isinstance(wakeup_id, str) or not _ID.fullmatch(wakeup_id): raise ValueError("Invalid session wakeup ID.")
        result = await self._call(self._cancel, {"wakeupId": wakeup_id}, cancel)
        if result.get("status") not in {"cancelled", "already_cancelled", "already_claimed", "not_found", "uncertain"}: raise ValueError("Host returned an invalid wakeup cancellation.")
        return result
