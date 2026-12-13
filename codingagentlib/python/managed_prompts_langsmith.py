"""LangSmith prompt commit adapter; manifests are inspected, never deserialized."""
from __future__ import annotations

import asyncio
import inspect
import json
import math
import re
from urllib.parse import quote, urlsplit, urlunsplit

MAX_RESPONSE_BYTES = 1024 * 1024
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
_VERSION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_VARIABLE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_ROLES = {
    "SystemMessagePromptTemplate": "system",
    "HumanMessagePromptTemplate": "user",
    "AIMessagePromptTemplate": "assistant",
}


def _origin(base_url):
    if not isinstance(base_url, str):
        raise ValueError("LangSmith base_url must be a URL string.")
    parts = urlsplit(base_url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError("LangSmith base_url must be an HTTPS origin without credentials or a path.")
    return urlunsplit(("https", parts.netloc, "", "", ""))


def _render_template(kwargs, variables):
    if not isinstance(kwargs, dict) or not isinstance(kwargs.get("template"), str):
        raise ValueError("LangSmith prompt has an invalid template.")
    declared = kwargs.get("input_variables", [])
    if not isinstance(declared, list) or len(declared) > 64 or any(not isinstance(key, str) or not _VARIABLE.fullmatch(key) or key not in variables for key in declared):
        raise ValueError("LangSmith prompt has missing or invalid declared input variables.")
    template = kwargs["template"]
    template_format = kwargs.get("template_format", "f-string")
    if template_format == "mustache":
        pattern = re.compile(r"{{\s*([A-Za-z_][A-Za-z0-9_]*)\s*}}")
    elif template_format == "f-string":
        pattern = re.compile(r"(?<!\{)\{([A-Za-z_][A-Za-z0-9_]*)\}(?!\})")
    else:
        raise ValueError("LangSmith prompt uses an unsupported template format.")

    def replace(match):
        key = match.group(1)
        if key not in variables:
            raise ValueError("LangSmith prompt requires missing variable: " + key)
        return str(variables[key])

    return pattern.sub(replace, template)


def _constructor(value, expected=None):
    if not isinstance(value, dict) or value.get("type") != "constructor" or not isinstance(value.get("id"), list) or not value["id"] or not isinstance(value.get("kwargs"), dict):
        raise ValueError("LangSmith prompt manifest has an unsupported structure.")
    kind = value["id"][-1]
    if not isinstance(kind, str) or expected is not None and kind != expected:
        raise ValueError("LangSmith prompt manifest has an unsupported constructor.")
    return kind, value["kwargs"]


def _extract_prompt(manifest, variables):
    kind, kwargs = _constructor(manifest)
    if kind == "RunnableSequence":
        return _extract_prompt(kwargs.get("first"), variables)
    if kind == "PromptTemplate":
        return _render_template(kwargs, variables)
    if kind != "ChatPromptTemplate":
        raise ValueError("LangSmith prompt manifest is not a supported text or chat template.")
    messages = kwargs.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 256:
        raise ValueError("LangSmith chat prompt must contain 1..256 messages.")
    normalized = []
    for item in messages:
        message_kind, message_kwargs = _constructor(item)
        if message_kind == "ChatMessagePromptTemplate":
            role = message_kwargs.get("role")
        else:
            role = _ROLES.get(message_kind)
        if role not in {"system", "developer", "user", "assistant"}:
            raise ValueError("LangSmith chat prompt contains an unsupported role.")
        content = message_kwargs.get("prompt")
        if isinstance(content, str):
            rendered = content
        else:
            content_kind, content_kwargs = _constructor(content, "PromptTemplate")
            rendered = _render_template(content_kwargs, variables)
        normalized.append({"role": role, "content": rendered})
    return json.dumps(normalized, ensure_ascii=False, separators=(",", ":"))


def create_langsmith_managed_prompt_adapter(*, api_key, transport, base_url="https://api.smith.langchain.com", timeout_ms=10000):
    """Return an async resolver callback using a host supplied bounded HTTP transport.

    ``transport`` receives a request with ``x-api-key``, timeout, a 1 MiB
    response cap, and ``redirect='error'``. It must enforce those controls and
    return ``{"status": 200, "body": <JSON text>}``.
    """
    origin = _origin(base_url)
    if not isinstance(api_key, str) or not api_key.strip() or len(api_key) > 8192 or "\r" in api_key or "\n" in api_key:
        raise ValueError("LangSmith api_key is required.")
    if not callable(transport):
        raise ValueError("A host LangSmith HTTP transport callback is required.")
    if type(timeout_ms) is not int or not 100 <= timeout_ms <= 60000:
        raise ValueError("LangSmith timeout_ms must be between 100 and 60000.")

    async def request(url, cancel):
        if cancel is not None and cancel.is_set():
            raise RuntimeError("LangSmith prompt resolution cancelled.")
        value = {"method": "GET", "url": url, "headers": {"x-api-key": api_key, "accept": "application/json"}, "timeoutMs": timeout_ms, "maxResponseBytes": MAX_RESPONSE_BYTES, "redirect": "error"}
        if inspect.iscoroutinefunction(transport):
            response = await transport(value, cancel)
        else:
            response = await asyncio.to_thread(transport, value, cancel)
        if inspect.isawaitable(response):
            response = await response
        if cancel is not None and cancel.is_set():
            raise RuntimeError("LangSmith prompt resolution cancelled.")
        if not isinstance(response, dict) or response.get("status") != 200 or response.get("redirected") is True:
            raise ValueError("LangSmith prompt request failed or was redirected.")
        body = response.get("body")
        if isinstance(body, bytes):
            if len(body) > MAX_RESPONSE_BYTES:
                raise ValueError("LangSmith response exceeds 1 MiB.")
            body = body.decode("utf-8", errors="strict")
        if not isinstance(body, str) or len(body.encode("utf-8")) > MAX_RESPONSE_BYTES:
            raise ValueError("LangSmith response is invalid or exceeds 1 MiB.")
        try:
            return json.loads(body)
        except (json.JSONDecodeError, UnicodeError) as error:
            raise ValueError("LangSmith returned invalid JSON.") from error

    async def resolve(request_value, cancel=None):
        if not isinstance(request_value, dict) or request_value.get("providerId") != "langsmith":
            raise ValueError('LangSmith adapter requires providerId "langsmith".')
        prompt_id = request_value.get("promptId")
        parts = prompt_id.split("/") if isinstance(prompt_id, str) else []
        if len(parts) != 2 or any(not _NAME.fullmatch(part) for part in parts):
            raise ValueError("LangSmith promptId must be owner/name using safe identifier characters.")
        version = request_value.get("version", "latest")
        if not isinstance(version, str) or not _VERSION.fullmatch(version):
            raise ValueError("LangSmith version must be latest, a commit hash, or a tag.")
        variables = request_value.get("variables", {})
        if not isinstance(variables, dict) or len(variables) > 64 or any(not isinstance(key, str) or not _VARIABLE.fullmatch(key) or not isinstance(item, (str, int, float, bool)) or isinstance(item, float) and not math.isfinite(item) for key, item in variables.items()):
            raise ValueError("LangSmith variables must be bounded primitive values.")
        if len(json.dumps(variables, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")) > 16 * 1024:
            raise ValueError("LangSmith variables exceed 16 KiB.")
        owner, name = parts
        if version == "latest":
            listing = await request(origin + "/commits/" + quote(owner, safe="") + "/" + quote(name, safe="") + "/?limit=1&offset=0", cancel)
            commits = listing.get("commits") if isinstance(listing, dict) else None
            version = commits[0].get("commit_hash") if isinstance(commits, list) and commits and isinstance(commits[0], dict) else None
            if not isinstance(version, str) or not _VERSION.fullmatch(version) or version == "latest":
                raise ValueError("LangSmith returned no usable prompt commit.")
        payload = await request(origin + "/commits/" + quote(owner, safe="") + "/" + quote(name, safe="") + "/" + quote(version, safe=""), cancel)
        if not isinstance(payload, dict) or payload.get("owner", owner) != owner or payload.get("repo", name) != name or payload.get("commit_hash") != version or not isinstance(payload.get("manifest"), dict):
            raise ValueError("LangSmith returned a prompt with a different identity or invalid manifest.")
        text = _extract_prompt(payload["manifest"], variables)
        if len(text.encode("utf-8")) > 256 * 1024:
            raise ValueError("LangSmith rendered prompt exceeds 256 KiB.")
        return {"providerId": "langsmith", "promptId": prompt_id, "version": version, "text": text}

    return resolve
