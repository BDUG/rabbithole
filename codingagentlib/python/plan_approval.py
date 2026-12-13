"""Portable plan review binding. Host callbacks own reviewer identity and persistence."""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone

FORMAT = "codingagentlib/plan-approval/v1"


def digest_plan(plan) -> str:
    def check(value):
        if isinstance(value, float) or isinstance(value, int) and not isinstance(value, bool) and abs(value) > 9007199254740991:
            raise ValueError("Plan must use cross-language safe integer numbers.")
        if value is None or isinstance(value, (str, bool)):
            return
        if isinstance(value, int) and not isinstance(value, bool):
            return
        if isinstance(value, list):
            for item in value:
                check(item)
            return
        if isinstance(value, dict):
            if not all(isinstance(key, str) for key in value):
                raise ValueError("Plan object keys must be strings.")
            for item in value.values():
                check(item)
            return
        raise ValueError("Plan must contain JSON values only.")
    check(plan)
    try:
        encoded = json.dumps(plan, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError("Plan must contain JSON values only.") from error
    return hashlib.sha256(encoded).hexdigest()


def _permissions(value):
    if not isinstance(value, dict) or type(value.get("edits")) is not bool or type(value.get("commands")) is not bool:
        raise ValueError("Plan approval requires explicit edit and command permission bounds.")
    return {"edits": value["edits"], "commands": value["commands"]}


def create_plan_approval(session_id, plan, permission_ceiling, *, approval_id=None, created_at=None):
    if not isinstance(session_id, str) or not session_id or len(session_id) > 160:
        raise ValueError("Invalid plan approval session ID.")
    approval_id = approval_id or str(uuid.uuid4())
    created_at = created_at or datetime.now(timezone.utc).isoformat()
    if not isinstance(approval_id, str) or not approval_id or len(approval_id) > 160 or not isinstance(created_at, str) or len(created_at) > 40:
        raise ValueError("Invalid plan approval identity or timestamp.")
    return {"format": FORMAT, "approvalId": approval_id, "sessionId": session_id,
            "planDigest": digest_plan(plan), "permissionCeiling": _permissions(permission_ceiling),
            "status": "pending", "createdAt": created_at}


def decide_plan_approval(record, *, decision, current_plan, reviewer, decided_at=None):
    if not isinstance(record, dict) or record.get("format") != FORMAT or record.get("status") != "pending":
        raise ValueError("Plan approval is missing or already decided.")
    if decision not in {"approved", "rejected"} or not isinstance(reviewer, str) or not reviewer.strip() or len(reviewer) > 160 or decided_at is not None and (not isinstance(decided_at, str) or len(decided_at) > 40):
        raise ValueError("Plan decision requires an explicit reviewer.")
    updated = {**record, "decidedAt": decided_at or datetime.now(timezone.utc).isoformat(), "reviewer": reviewer.strip()}
    if digest_plan(current_plan) != record.get("planDigest"):
        return {**updated, "status": "stale", "note": "The reviewed plan changed; create a new approval before Build."}
    return {**updated, "status": decision, "note": "Plan approval does not grant or widen workspace permissions."}


def assert_plan_runnable(record, *, session_id, current_plan, requested_permissions):
    if not isinstance(record, dict) or record.get("format") != FORMAT or record.get("status") != "approved":
        raise ValueError("An approved plan is required before Build.")
    if record.get("sessionId") != session_id or digest_plan(current_plan) != record.get("planDigest"):
        raise ValueError("The plan approval is stale or belongs to another session.")
    requested, ceiling = _permissions(requested_permissions), _permissions(record.get("permissionCeiling"))
    if any(requested[key] and not ceiling[key] for key in requested):
        raise ValueError("Plan approval cannot grant permissions beyond the host-approved ceiling.")
    return {"format": FORMAT, "approvalId": record["approvalId"], "sessionId": session_id,
            "planDigest": record["planDigest"], "permissions": requested,
            "note": "Permission checks remain enforced by the host for every operation."}
