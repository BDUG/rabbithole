"""Trusted host tool callbacks with bounded definitions and JSON receipts."""
from __future__ import annotations

import inspect
import json
import re

from .contracts import check_schema, contract, validate

FORMAT = 'codingagentlib/host-tool-adapter-v1'
MAX_TOOLS = 16
MAX_ARGUMENT_BYTES = 64 * 1024
MAX_RESULT_BYTES = 64 * 1024
_ID = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')


def _json_bytes(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf-8')


class HostToolAdapter:
    def __init__(self, adapter_id, definitions, execute, dispose=None):
        if not isinstance(adapter_id, str) or not _ID.fullmatch(adapter_id):
            raise ValueError('Host tool adapter ID must be short lowercase text.')
        if not isinstance(definitions, (list, tuple)) or not 1 <= len(definitions) <= MAX_TOOLS or not callable(execute):
            raise ValueError('Host tool adapter requires 1..16 definitions and an execute callback.')
        prefix, names, normalized = 'adapter_' + adapter_id + '_', set(), []
        for index, value in enumerate(definitions):
            if not isinstance(value, dict):
                raise ValueError(f'Host tool definition {index} must be an object.')
            definition = json.loads(_json_bytes(value))
            contract('ToolDefinition', definition)
            check_schema(definition['parameters'])
            if definition['parameters'].get('type') != 'object':
                raise ValueError('Host tool parameters must use an object schema.')
            name = definition['name']
            if not name.startswith(prefix) or len(name) > 100 or not re.fullmatch(r'[A-Za-z0-9_.-]+', name) or name in names:
                raise ValueError('Host tool names must be unique and start with ' + prefix)
            names.add(name)
            normalized.append(definition)
        if len(_json_bytes(normalized)) > 64 * 1024:
            raise ValueError('Host tool definitions exceed 64 KiB.')
        self.id = adapter_id
        self.format = FORMAT
        self._definitions = tuple(normalized)
        self._by_name = {item['name']: item for item in normalized}
        self._execute = execute
        if dispose is not None and not callable(dispose):
            raise ValueError('Host tool adapter dispose must be callable.')
        self._dispose = dispose
        self._closed = False

    @property
    def definitions(self):
        return json.loads(_json_bytes(self._definitions))

    async def execute(self, name, args, *, cancel=None, allow_edits=False, allow_commands=False, context=None):
        if self._closed:
            raise RuntimeError('Host tool adapter is closed.')
        if context is not None and not isinstance(context, dict):
            raise ValueError('Host tool execution context must be an object.')
        definition = self._by_name.get(name)
        if definition is None:
            raise ValueError('Host tool is not registered by this adapter.')
        if cancel is not None and cancel.is_set():
            raise RuntimeError('Host tool call cancelled.')
        bounded_args = json.loads(_json_bytes(args))
        if not isinstance(bounded_args, dict):
            raise ValueError('Host tool arguments must be an object.')
        if len(_json_bytes(bounded_args)) > MAX_ARGUMENT_BYTES:
            raise ValueError('Host tool arguments exceed 64 KiB.')
        validate(definition['parameters'], bounded_args)
        permission = definition['permission']
        if permission == 'edits' and allow_edits is not True or permission == 'commands' and allow_commands is not True:
            raise PermissionError('Host tool permission is not enabled for this session.')
        result = self._execute(name, bounded_args, {**(context or {}), 'cancel': cancel,
            'permissions': {'allowEdits': allow_edits is True, 'allowCommands': allow_commands is True}})
        if inspect.isawaitable(result):
            result = await result
        if result is None:
            raise ValueError('Host tool callback returned no result.')
        encoded = _json_bytes(result)
        if len(encoded) > MAX_RESULT_BYTES:
            raise ValueError('Host tool result exceeds 64 KiB.')
        if cancel is not None and cancel.is_set():
            raise RuntimeError('Host tool call cancelled.')
        return json.loads(encoded)

    async def close(self):
        """Close the adapter once and await its optional host cleanup callback."""
        if self._closed:
            return
        self._closed = True
        if self._dispose is not None:
            result = self._dispose({'adapterId': self.id})
            if inspect.isawaitable(result):
                await result

    def async_core_tools(self):
        """Return callbacks for ``CoreAgent.register_tool`` and ``await async_run``."""
        result = []
        for definition in self.definitions:
            name = definition['name']

            async def invoke(args, core_context, tool_name=name):
                permissions = core_context.get('permissions') or {}
                context = {key: value for key, value in core_context.items() if key != 'cancel_event'}
                return await self.execute(
                    tool_name, args,
                    cancel=core_context.get('cancel_event'),
                    allow_edits=permissions.get('allowEdits') is True,
                    allow_commands=permissions.get('allowCommands') is True,
                    context=context,
                )

            result.append({**definition, 'execute': invoke})
        return result


def create_host_tool_adapter(adapter_id, tools, execute, dispose=None):
    """Create a host-authored adapter; callbacks execute with host privileges."""
    return HostToolAdapter(adapter_id, tools, execute, dispose)
