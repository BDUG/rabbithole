"""Provider-neutral managed-prompt resolver boundary; adapters own network/auth."""
from __future__ import annotations

import inspect
import json
import math
import re

FORMAT = "codingagentlib/managed-prompt-v1"
MAX_TEXT_BYTES = 256 * 1024
MAX_VARIABLE_BYTES = 16 * 1024
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_VARIABLE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


def _reference(value):
    provider = value.get("providerId") if isinstance(value, dict) else None
    prompt = value.get("promptId") if isinstance(value, dict) else None
    valid_prompt = isinstance(prompt, str) and (_ID.fullmatch(prompt) if provider != "langsmith" else re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}", prompt))
    if not isinstance(value, dict) or not isinstance(provider, str) or not _ID.fullmatch(provider) or not valid_prompt:
        raise ValueError("Managed prompt reference requires providerId and promptId.")
    version = value.get("version")
    if version is not None and (not isinstance(version, str) or not version or len(version) > 120):
        raise ValueError("Managed prompt version must be a non-empty string up to 120 characters.")
    variables = value.get("variables", {})
    if not isinstance(variables, dict) or len(variables) > 64:
        raise ValueError("Managed prompt variables must be an object with at most 64 entries.")
    for key, item in variables.items():
        if not isinstance(key, str) or not _VARIABLE.fullmatch(key) or not isinstance(item, (str, int, float, bool)) or isinstance(item, float) and not math.isfinite(item):
            raise ValueError("Managed prompt variable names or values are invalid.")
    encoded = json.dumps(variables, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    if len(encoded) > MAX_VARIABLE_BYTES:
        raise ValueError("Managed prompt variables exceed 16 KiB.")
    return {"format": FORMAT, "providerId": value["providerId"], "promptId": value["promptId"], **({"version": version} if version else {}), "variables": json.loads(encoded)}


async def resolve_managed_prompt(adapter, request, *, cancel=None):
    if not callable(adapter):
        raise ValueError("A host managed-prompt adapter callback is required.")
    ref = _reference(request)
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Managed prompt resolution cancelled.")
    result = adapter(ref, cancel)
    if inspect.isawaitable(result):
        result = await result
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Managed prompt resolution cancelled.")
    if not isinstance(result, dict) or result.get("providerId") != ref["providerId"] or result.get("promptId") != ref["promptId"] or not isinstance(result.get("version"), str) or not result["version"] or len(result["version"]) > 120 or not isinstance(result.get("text"), str) or len(result["text"].encode("utf-8")) > MAX_TEXT_BYTES:
        raise ValueError("Managed-prompt adapter returned an invalid or oversized result.")
    if "version" in ref and result["version"] != ref["version"]:
        raise ValueError("Managed-prompt adapter returned a different requested version.")
    return {"format": FORMAT, "providerId": ref["providerId"], "promptId": ref["promptId"], "version": result["version"], "text": result["text"], "variablesApplied": sorted(ref["variables"])}
