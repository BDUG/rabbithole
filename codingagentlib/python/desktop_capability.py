"""Portable desktop screenshot/input callbacks; screen state and approvals stay host-owned."""
from __future__ import annotations

import base64
import binascii
import inspect
import json
import re

FORMAT = "codingagentlib/desktop-capability-v1"
MAX_ACTION_BYTES = 16 * 1024
MAX_OBSERVATION_BYTES = 128 * 1024
MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_MODIFIERS = {"CTRL", "ALT", "SHIFT", "META"}
_KEYS = {"ENTER", "TAB", "ESC", "SPACE", "BACKSPACE", "DELETE", "HOME", "END", "PAGEUP", "PAGEDOWN", "ARROWUP", "ARROWDOWN", "ARROWLEFT", "ARROWRIGHT"}
_FIELDS = {
    "click": {"type", "screenId", "screenRevision", "x", "y", "button"},
    "type": {"type", "screenId", "screenRevision", "text"},
    "press": {"type", "screenId", "screenRevision", "key"},
    "scroll": {"type", "screenId", "screenRevision", "x", "y", "deltaX", "deltaY"},
}


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _valid_key(value):
    if not isinstance(value, str) or len(value) > 32:
        return False
    tokens = value.upper().split("+")
    if len(tokens) > 4 or len(set(tokens)) != len(tokens):
        return False
    for index, token in enumerate(tokens):
        if token in _MODIFIERS:
            if index == len(tokens) - 1:
                return False
        elif token not in _KEYS and not re.fullmatch(r"[A-Z0-9]|F(?:[1-9]|1[0-2])", token):
            return False
    return True


def normalize_action(value):
    if not isinstance(value, dict) or not isinstance(value.get("type"), str) or value["type"] not in _FIELDS or set(value) - _FIELDS[value["type"]]:
        raise ValueError("Unsupported or malformed desktop action.")
    action = dict(value)
    if not isinstance(action.get("screenId"), str) or not _ID.fullmatch(action["screenId"]) or not isinstance(action.get("screenRevision"), str) or not action["screenRevision"] or len(action["screenRevision"]) > 120 or any(ord(char) < 32 for char in action["screenRevision"]):
        raise ValueError("Desktop actions require a current screen ID and revision.")
    if action["type"] == "click":
        if type(action.get("x")) is not int or not 0 <= action["x"] <= 8191 or type(action.get("y")) is not int or not 0 <= action["y"] <= 8191:
            raise ValueError("Desktop coordinates must be integers from 0 to 8191.")
        if "button" in action and (not isinstance(action["button"], str) or action["button"] not in {"left", "middle", "right"}):
            raise ValueError("Desktop click button is unsupported.")
    elif action["type"] == "type":
        if not isinstance(action.get("text"), str) or not action["text"] or len(action["text"].encode("utf-8")) > 8000:
            raise ValueError("Desktop text must contain 1..8000 UTF-8 bytes.")
    elif action["type"] == "press":
        if not _valid_key(action.get("key")):
            raise ValueError("Desktop key is unsupported.")
    elif type(action.get("x")) is not int or not 0 <= action["x"] <= 8191 or type(action.get("y")) is not int or not 0 <= action["y"] <= 8191 or type(action.get("deltaX")) is not int or type(action.get("deltaY")) is not int or any(abs(action[key]) > 10000 for key in ("deltaX", "deltaY")) or action["deltaX"] == action["deltaY"] == 0:
        raise ValueError("Desktop scroll coordinates or deltas are invalid.")
    if len(_encoded(action)) > MAX_ACTION_BYTES:
        raise ValueError("Desktop action exceeds 16 KiB.")
    return action


def _screenshot(value):
    if not isinstance(value, dict) or not isinstance(value.get("screenId"), str) or not _ID.fullmatch(value["screenId"]) or not isinstance(value.get("revision"), str) or not value["revision"] or len(value["revision"]) > 120 or any(ord(char) < 32 for char in value["revision"]) or type(value.get("width")) is not int or not 1 <= value["width"] <= 8192 or type(value.get("height")) is not int or not 1 <= value["height"] <= 8192 or not isinstance(value.get("mimeType"), str) or value["mimeType"] not in {"image/png", "image/jpeg", "image/webp"} or not isinstance(value.get("dataBase64"), str) or "description" in value and (not isinstance(value["description"], str) or len(value["description"].encode("utf-8")) > 8000):
        raise ValueError("Desktop host returned invalid screenshot metadata.")
    data = value["dataBase64"]
    if not data or len(data) > ((MAX_SCREENSHOT_BYTES + 2) // 3) * 4 or len(data) % 4:
        raise ValueError("Desktop screenshot data is invalid or exceeds 2 MiB.")
    try:
        decoded = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("Desktop screenshot data is invalid or exceeds 2 MiB.") from error
    if not decoded or len(decoded) > MAX_SCREENSHOT_BYTES:
        raise ValueError("Desktop screenshot data is invalid or exceeds 2 MiB.")
    return json.loads(_encoded(value))


def _observation(value):
    if not isinstance(value, dict) or len(_encoded(value)) > MAX_OBSERVATION_BYTES:
        raise ValueError("Desktop host returned an invalid or oversized observation.")
    return json.loads(_encoded(value))


async def _call(callback, request, cancel):
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Desktop operation cancelled.")
    result = callback(request, cancel)
    if inspect.isawaitable(result):
        result = await result
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Desktop operation cancelled.")
    return result


class DesktopCapability:
    def __init__(self, session_id, capture, approve, execute, on_event=None):
        if not isinstance(session_id, str) or not _ID.fullmatch(session_id) or not all(callable(fn) for fn in (capture, approve, execute)) or on_event is not None and not callable(on_event):
            raise ValueError("Desktop capability requires a session ID and host capture, approval and execution callbacks.")
        self.session_id, self._capture, self._approve, self._execute = session_id, capture, approve, execute
        self._on_event = on_event or (lambda event: None)
        self._current_screen = None

    async def _audit(self, kind, action_type):
        result = self._on_event({"format": FORMAT, "sessionId": self.session_id, "kind": kind, "actionType": action_type})
        if inspect.isawaitable(result):
            await result

    async def capture_screen(self, *, cancel=None):
        self._current_screen = None
        approved = await _call(self._approve, {"format": FORMAT, "sessionId": self.session_id, "action": {"type": "screenshot"}}, cancel)
        if approved is not True:
            await self._audit("action_denied", "screenshot")
            return {"format": FORMAT, "sessionId": self.session_id, "status": "denied", "untrusted": True}
        try:
            value = _screenshot(await _call(self._capture, {"format": FORMAT, "sessionId": self.session_id}, cancel))
        except Exception:
            await self._audit("action_uncertain", "screenshot")
            raise
        await self._audit("action_completed", "screenshot")
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Desktop operation cancelled.")
        self._current_screen = (value["screenId"], value["revision"])
        return {"format": FORMAT, "sessionId": self.session_id, "status": "completed", "untrusted": True, "screenshot": value}

    async def perform(self, action, *, cancel=None):
        action = normalize_action(action)
        if self._current_screen != (action["screenId"], action["screenRevision"]):
            raise ValueError("Desktop action does not match the most recently approved screen capture.")
        approved = await _call(self._approve, {"format": FORMAT, "sessionId": self.session_id, "action": action}, cancel)
        if self._current_screen != (action["screenId"], action["screenRevision"]):
            raise ValueError("Desktop action does not match the most recently approved screen capture.")
        if approved is not True:
            await self._audit("action_denied", action["type"])
            return {"format": FORMAT, "sessionId": self.session_id, "status": "denied", "actionType": action["type"]}
        self._current_screen = None
        try:
            value = _observation(await _call(self._execute, {"format": FORMAT, "sessionId": self.session_id, "action": action}, cancel))
        except Exception:
            await self._audit("action_uncertain", action["type"])
            raise
        await self._audit("action_completed", action["type"])
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Desktop operation cancelled.")
        return {"format": FORMAT, "sessionId": self.session_id, "status": "completed", "actionType": action["type"], "untrusted": True, "observation": value}
