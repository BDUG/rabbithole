"""PromptLayer prompt-template adapter over a bounded host HTTP transport."""
from __future__ import annotations

import asyncio
import inspect
import json
import math
import re
from urllib.parse import quote, urlsplit, urlunsplit

MAX_RESPONSE_BYTES = 1024 * 1024
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_VERSION = re.compile(r"^[1-9][0-9]{0,8}$")
_VARIABLE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


def create_promptlayer_managed_prompt_adapter(*, api_key, transport, base_url="https://api.promptlayer.com", provider="openai", timeout_ms=10000):
    """Create an async prompt resolver. The transport must enforce timeout, size and redirect controls."""
    parts = urlsplit(base_url) if isinstance(base_url, str) else None
    if not parts or parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError("PromptLayer base_url must be an HTTPS origin without credentials or a path.")
    origin = urlunsplit(("https", parts.netloc, "", "", ""))
    if not isinstance(api_key, str) or not api_key.strip() or len(api_key) > 8192 or "\r" in api_key or "\n" in api_key:
        raise ValueError("PromptLayer api_key is required.")
    if provider not in {"openai", "anthropic"} or not callable(transport):
        raise ValueError("PromptLayer provider and host HTTP transport are required.")
    if type(timeout_ms) is not int or not 100 <= timeout_ms <= 60000:
        raise ValueError("PromptLayer timeout_ms must be between 100 and 60000.")

    async def resolve(request, cancel=None):
        if not isinstance(request, dict) or request.get("providerId") != "promptlayer" or not isinstance(request.get("promptId"), str) or not _ID.fullmatch(request["promptId"]):
            raise ValueError('PromptLayer adapter requires providerId "promptlayer" and a valid prompt identifier.')
        variables = request.get("variables", {})
        if not isinstance(variables, dict) or len(variables) > 64 or any(not isinstance(k, str) or not _VARIABLE.fullmatch(k) or not isinstance(v, (str, int, float, bool)) or isinstance(v, float) and not math.isfinite(v) for k, v in variables.items()):
            raise ValueError("PromptLayer variables must be bounded primitive values.")
        inputs = {k: str(v).lower() if isinstance(v, bool) else str(v) for k, v in variables.items()}
        if len(json.dumps(inputs, ensure_ascii=False).encode()) > 16 * 1024:
            raise ValueError("PromptLayer variables exceed 16 KiB.")
        body = {"provider": provider, "input_variables": inputs}
        version = request.get("version")
        if version is not None:
            if not isinstance(version, str) or not _VERSION.fullmatch(version):
                raise ValueError("PromptLayer versions must be positive numeric version strings.")
            body["version"] = int(version)
        if cancel is not None and cancel.is_set():
            raise RuntimeError("PromptLayer prompt resolution cancelled.")
        response = {"method": "POST", "url": origin + "/prompt-templates/" + quote(request["promptId"], safe=""), "headers": {"x-api-key": api_key, "content-type": "application/json", "accept": "application/json"}, "body": json.dumps(body, ensure_ascii=False, separators=(",", ":")), "timeoutMs": timeout_ms, "maxResponseBytes": MAX_RESPONSE_BYTES, "redirect": "error"}
        result = await transport(response, cancel) if inspect.iscoroutinefunction(transport) else await asyncio.to_thread(transport, response, cancel)
        if inspect.isawaitable(result):
            result = await result
        if cancel is not None and cancel.is_set():
            raise RuntimeError("PromptLayer prompt resolution cancelled.")
        if not isinstance(result, dict) or result.get("status") != 200 or result.get("redirected") is True:
            raise ValueError("PromptLayer prompt request failed or was redirected.")
        raw = result.get("body")
        if isinstance(raw, bytes):
            if len(raw) > MAX_RESPONSE_BYTES:
                raise ValueError("PromptLayer response exceeds 1 MiB.")
            raw = raw.decode("utf-8", errors="strict")
        if not isinstance(raw, str) or len(raw.encode("utf-8")) > MAX_RESPONSE_BYTES:
            raise ValueError("PromptLayer response is invalid or exceeds 1 MiB.")
        try:
            payload = json.loads(raw)
        except (json.JSONDecodeError, UnicodeError) as error:
            raise ValueError("PromptLayer returned invalid JSON.") from error
        prompt_id = request["promptId"]
        actual_version = payload.get("version") if isinstance(payload, dict) else None
        numeric_id = bool(re.fullmatch(r"[1-9][0-9]{0,8}", prompt_id))
        identity = payload.get("id") == int(prompt_id) if numeric_id else payload.get("prompt_name") == prompt_id
        if not identity or type(actual_version) is not int or actual_version < 1 or not isinstance(payload.get("llm_kwargs"), dict):
            raise ValueError("PromptLayer returned a prompt with an invalid identity or version.")
        actual_version = str(actual_version)
        if version is not None and version != actual_version:
            raise ValueError("PromptLayer returned a different requested prompt version.")
        kwargs = payload["llm_kwargs"]
        if isinstance(kwargs.get("prompt"), str):
            text = kwargs["prompt"]
        else:
            messages = kwargs.get("messages")
            if not isinstance(messages, list) or not 1 <= len(messages) <= 256:
                raise ValueError("PromptLayer returned an unsupported prompt shape.")
            normalized = [{"role": "system", "content": kwargs["system"]}] if isinstance(kwargs.get("system"), str) else []
            for item in messages:
                if not isinstance(item, dict) or item.get("role") not in {"system", "developer", "user", "assistant"} or not isinstance(item.get("content"), str):
                    raise ValueError("PromptLayer chat prompts must contain text messages with supported roles.")
                normalized.append({"role": item["role"], "content": item["content"]})
            text = json.dumps(normalized, ensure_ascii=False, separators=(",", ":"))
        if len(text.encode("utf-8")) > 256 * 1024:
            raise ValueError("PromptLayer resolved prompt exceeds 256 KiB.")
        return {"providerId": "promptlayer", "promptId": prompt_id, "version": actual_version, "text": text}
    return resolve
