"""Portable background-task contract; scheduling and authorization stay host-owned."""
from __future__ import annotations

import inspect
import json
import re

STATES = {"pending", "running", "succeeded", "failed", "cancelled", "uncertain"}
MAX_OUTPUT_BYTES = 65536
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")


class BackgroundTasks:
    def __init__(self, session_id, start, inspect_task, cancel):
        if not isinstance(session_id, str) or not _ID.fullmatch(session_id) or not all(callable(fn) for fn in (start, inspect_task, cancel)):
            raise ValueError("Background tasks require a session ID and host callbacks.")
        self.session_id, self._start, self._inspect, self._cancel = session_id, start, inspect_task, cancel

    async def _call(self, callback, request, cancel):
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Background task operation cancelled.")
        result = callback({"sessionId": self.session_id, **request}, cancel)
        if inspect.isawaitable(result):
            result = await result
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Background task operation cancelled.")
        return result

    def _job(self, value, job_id):
        if not isinstance(value, dict) or value.get("sessionId") != self.session_id or value.get("jobId") != job_id or value.get("status") not in STATES:
            raise ValueError("Host returned an invalid background job.")
        if "output" in value and (not isinstance(value["output"], str) or len(value["output"].encode("utf-8")) > MAX_OUTPUT_BYTES):
            raise ValueError("Background job output exceeds the bounded result size.")
        if "error" in value and (not isinstance(value["error"], str) or len(value["error"].encode("utf-8")) > 2000):
            raise ValueError("Background job error exceeds the bounded result size.")
        return json.loads(json.dumps(value))

    async def start_task(self, tool, args=None, *, idempotency_key, cancel=None):
        args = {} if args is None else args
        if not isinstance(tool, str) or not _ID.fullmatch(tool) or not isinstance(args, dict) or len(json.dumps(args, ensure_ascii=False).encode("utf-8")) > 16384 or not isinstance(idempotency_key, str) or not _ID.fullmatch(idempotency_key):
            raise ValueError("Invalid background task request.")
        value = await self._call(self._start, {"tool": tool, "args": args, "idempotencyKey": idempotency_key}, cancel)
        if not isinstance(value, dict) or not isinstance(value.get("jobId"), str) or not _ID.fullmatch(value["jobId"]):
            raise ValueError("Host returned an invalid background job ID.")
        return self._job(value, value["jobId"])

    async def inspect_task(self, job_id, *, cancel=None):
        if not isinstance(job_id, str) or not _ID.fullmatch(job_id): raise ValueError("Invalid background job ID.")
        return self._job(await self._call(self._inspect, {"jobId": job_id}, cancel), job_id)

    async def cancel_task(self, job_id, *, cancel=None):
        if not isinstance(job_id, str) or not _ID.fullmatch(job_id): raise ValueError("Invalid background job ID.")
        return self._job(await self._call(self._cancel, {"jobId": job_id}, cancel), job_id)
