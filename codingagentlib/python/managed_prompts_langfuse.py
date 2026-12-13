"""Langfuse prompt API adapter using a host supplied bounded HTTP transport."""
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
_ROLES = {"system", "developer", "user", "assistant"}


def _origin(base_url):
    if not isinstance(base_url, str):
        raise ValueError("Langfuse base_url must be a URL string.")
    parts = urlsplit(base_url)
    local_http = parts.scheme == "http" and parts.hostname in {"localhost", "127.0.0.1", "::1"}
    if (parts.scheme != "https" and not local_http) or not parts.hostname or parts.username or parts.password or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError("Langfuse base_url must be an HTTPS origin (HTTP is allowed only for localhost).")
    return urlunsplit((parts.scheme, parts.netloc, "", "", ""))


def _render_prompt(value, variables):
    used = set()

    def render(text):
        def substitute(match):
            name = match.group(1)
            if name not in variables:
                raise ValueError("Langfuse prompt requires missing variable: " + name)
            used.add(name)
            return str(variables[name])
        return re.sub(r"{{\s*([A-Za-z_][A-Za-z0-9_]*)\s*}}", substitute, text)

    if isinstance(value, str):
        return render(value)
    if not isinstance(value, list) or len(value) > 256:
        raise ValueError("Langfuse prompt has an unsupported content shape.")
    messages = []
    for message in value:
        if not isinstance(message, dict) or message.get("role") not in _ROLES or not isinstance(message.get("content"), str):
            raise ValueError("Langfuse chat prompts must contain at most 256 role/content text messages.")
        messages.append({"role": message["role"], "content": render(message["content"])})
    return json.dumps(messages, ensure_ascii=False, separators=(",", ":"))


def create_langfuse_managed_prompt_adapter(*, secret_key, project_id, transport, base_url="https://cloud.langfuse.com", timeout_ms=10000):
    """Return an async resolver callback; ``transport`` owns HTTP and must reject redirects.

    The callback receives a request containing an HTTPS URL, bearer authorization,
    a 1 MiB response cap, timeout, and ``redirect='error'``. It must return
    ``{"status": 200, "body": <JSON text>}``; credentials are never persisted.
    """
    origin = _origin(base_url)
    if not isinstance(secret_key, str) or not secret_key.strip() or len(secret_key) > 8192 or "\r" in secret_key or "\n" in secret_key:
        raise ValueError("Langfuse secret_key is required.")
    if not isinstance(project_id, str) or not _ID.fullmatch(project_id):
        raise ValueError("Langfuse project_id is required.")
    if not callable(transport):
        raise ValueError("A host Langfuse HTTP transport callback is required.")
    if type(timeout_ms) is not int or not 100 <= timeout_ms <= 60000:
        raise ValueError("Langfuse timeout_ms must be between 100 and 60000.")

    async def resolve(request, cancel=None):
        if request.get("providerId") != "langfuse" or not isinstance(request.get("promptId"), str) or not _ID.fullmatch(request["promptId"]):
            raise ValueError('Langfuse adapter requires providerId "langfuse" and a valid prompt name.')
        variables = request.get("variables", {})
        if not isinstance(variables, dict) or len(variables) > 64 or any(not isinstance(key, str) or not _VARIABLE.fullmatch(key) or not isinstance(value, (str, int, float, bool)) or isinstance(value, float) and not math.isfinite(value) for key, value in variables.items()):
            raise ValueError("Langfuse prompt variables are invalid.")
        encoded_variables = json.dumps(variables, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        if len(encoded_variables) > 16 * 1024:
            raise ValueError("Langfuse prompt variables exceed 16 KiB.")
        version = request.get("version")
        if version is not None and (not isinstance(version, str) or not _VERSION.fullmatch(version)):
            raise ValueError("Langfuse prompt versions must be positive numeric version strings.")
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Langfuse prompt resolution cancelled.")
        query = "version=" + version if version else "label=production"
        url = origin + "/api/public/v2/prompts/" + quote(request["promptId"], safe="") + "?" + query
        http_request = {
            "method": "GET", "url": url,
            "headers": {"authorization": "Bearer " + secret_key, "langfuse-project-id": project_id, "accept": "application/json"},
            "timeoutMs": timeout_ms, "maxResponseBytes": MAX_RESPONSE_BYTES, "redirect": "error",
        }
        if inspect.iscoroutinefunction(transport):
            response = await transport(http_request, cancel)
        else:
            response = await asyncio.to_thread(transport, http_request, cancel)
        if inspect.isawaitable(response):
            response = await response
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Langfuse prompt resolution cancelled.")
        if not isinstance(response, dict) or response.get("status") != 200 or response.get("redirected") is True:
            raise ValueError("Langfuse prompt request failed or was redirected.")
        body = response.get("body")
        if isinstance(body, bytes):
            if len(body) > MAX_RESPONSE_BYTES:
                raise ValueError("Langfuse prompt response exceeds 1 MiB.")
            body = body.decode("utf-8", errors="strict")
        if not isinstance(body, str) or len(body.encode("utf-8")) > MAX_RESPONSE_BYTES:
            raise ValueError("Langfuse prompt response is invalid or exceeds 1 MiB.")
        try:
            payload = json.loads(body)
        except (json.JSONDecodeError, UnicodeError) as error:
            raise ValueError("Langfuse returned an invalid prompt response.") from error
        result_version = payload.get("version") if isinstance(payload, dict) else None
        if isinstance(result_version, int) and not isinstance(result_version, bool):
            result_version = str(result_version)
        if (not isinstance(payload, dict) or payload.get("name") != request["promptId"]
                or not isinstance(result_version, str) or not _VERSION.fullmatch(result_version)
                or payload.get("type") not in {"text", "chat"}):
            raise ValueError("Langfuse returned a prompt with an invalid identity or content type.")
        if version is not None and result_version != version:
            raise ValueError("Langfuse returned a different requested prompt version.")
        return {"providerId": "langfuse", "promptId": request["promptId"], "version": result_version, "text": _render_prompt(payload.get("prompt"), variables)}

    return resolve
