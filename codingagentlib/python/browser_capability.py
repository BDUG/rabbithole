"""Portable browser callback boundary; session, UI, navigation and I/O stay host-owned."""
from __future__ import annotations

import inspect
import json
import re
from urllib.parse import urlsplit

FORMAT = "codingagentlib/browser-capability-v1"
MAX_SNAPSHOT_BYTES = 128 * 1024
MAX_ACTION_BYTES = 16 * 1024
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_ACTIONS = {"snapshot": {"type"}, "navigate": {"type", "url"}, "click": {"type", "selector"}, "type": {"type", "selector", "text"}, "press": {"type", "selector", "key"}, "screenshot": {"type"}, "back": {"type"}, "forward": {"type"}}
_KEYS = {"Enter", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Backspace"}


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _action(value):
    if not isinstance(value, dict) or not isinstance(value.get("type"), str) or value["type"] not in _ACTIONS or set(value) - _ACTIONS[value["type"]]:
        raise ValueError("Unsupported or malformed browser action.")
    action = dict(value)
    if action["type"] == "navigate":
        url = action.get("url")
        if not isinstance(url, str) or len(url) > 4096:
            raise ValueError("Browser URL must be text no longer than 4096 characters.")
        try: parsed = urlsplit(url)
        except ValueError as exc: raise ValueError("Browser URL is invalid.") from exc
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("Browser navigation requires an HTTP(S) URL without embedded credentials.")
    for key in ("selector", "text", "key"):
        if key in action and (not isinstance(action[key], str) or not action[key].strip() or len(action[key].encode("utf-8")) > (8000 if key == "text" else 2000)):
            raise ValueError("Browser " + key + " is empty or exceeds its size limit.")
    if action["type"] == "press" and action.get("key") not in _KEYS:
        raise ValueError("Browser key is not in the supported set.")
    if len(_encoded(action)) > MAX_ACTION_BYTES:
        raise ValueError("Browser action exceeds 16 KiB.")
    return action


async def _call(callback, request, cancel):
    if cancel is not None and cancel.is_set(): raise RuntimeError("Browser operation cancelled.")
    result = callback(request, cancel)
    if inspect.isawaitable(result): result = await result
    if cancel is not None and cancel.is_set(): raise RuntimeError("Browser operation cancelled.")
    return result


def _bounded(value, label):
    if not isinstance(value, dict) or len(_encoded(value)) > MAX_SNAPSHOT_BYTES:
        raise ValueError("Browser host returned an invalid or oversized " + label + ".")
    return json.loads(_encoded(value))


class BrowserCapability:
    def __init__(self, session_id, inspect_snapshot, approve, execute, on_event=None):
        if not isinstance(session_id, str) or not _ID.fullmatch(session_id) or not all(callable(fn) for fn in (inspect_snapshot, approve, execute)) or on_event is not None and not callable(on_event):
            raise ValueError("Browser capability requires a session ID and host inspect, approval and execution callbacks.")
        self.session_id, self._inspect, self._approve, self._execute = session_id, inspect_snapshot, approve, execute
        self._on_event = on_event or (lambda event: None)

    async def inspect(self, *, cancel=None):
        approved = await _call(self._approve, {"format": FORMAT, "sessionId": self.session_id, "action": {"type": "snapshot"}}, cancel)
        if approved is not True:
            self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_denied", "actionType": "snapshot"})
            return {"format": FORMAT, "sessionId": self.session_id, "status": "denied", "untrusted": True}
        try:
            value = _bounded(await _call(self._inspect, {"sessionId": self.session_id}, cancel), "snapshot")
        except Exception:
            self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_uncertain", "actionType": "snapshot"})
            raise
        self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_completed", "actionType": "snapshot"})
        if cancel is not None and cancel.is_set(): raise RuntimeError("Browser operation cancelled.")
        return {"format": FORMAT, "sessionId": self.session_id, "status": "completed", "untrusted": True, "snapshot": value}

    async def perform(self, action, *, cancel=None):
        action = _action(action)
        approved = await _call(self._approve, {"format": FORMAT, "sessionId": self.session_id, "action": action}, cancel)
        if approved is not True:
            self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_denied", "actionType": action["type"]})
            return {"format": FORMAT, "sessionId": self.session_id, "status": "denied", "actionType": action["type"]}
        try:
            value = _bounded(await _call(self._execute, {"format": FORMAT, "sessionId": self.session_id, "action": action}, cancel), "observation")
        except Exception:
            self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_uncertain", "actionType": action["type"]})
            raise
        self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": "action_completed", "actionType": action["type"]})
        if cancel is not None and cancel.is_set(): raise RuntimeError("Browser operation cancelled.")
        return {"format": FORMAT, "sessionId": self.session_id, "status": "completed", "actionType": action["type"], "untrusted": True, "observation": value}
