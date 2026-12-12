"""Shared inert persona/skill prompt helpers for multi-agent examples."""
from __future__ import annotations

import copy
from pathlib import Path

EXAMPLES_ROOT = Path(__file__).resolve().parent


def load_asset(relative_path: str) -> str:
    """Load a checked-in agent or skill as inert UTF-8 prompt text."""
    path = (EXAMPLES_ROOT / relative_path).resolve()
    if EXAMPLES_ROOT not in path.parents or not path.is_file():
        raise ValueError(f"Invalid flow asset: {relative_path}")
    return path.read_text(encoding="utf-8")


def role_instructions(agent_file: str, skill_files=(), *, task: str, evidence: str = "") -> str:
    """Compose a role profile and selected skills without executing either."""
    sections = [load_asset(agent_file)]
    sections.extend(load_asset(name) for name in skill_files)
    sections.append("## Assigned task\n" + task)
    if evidence:
        sections.append("## Evidence/context\n" + evidence)
    return "\n\n".join(sections)


def bind_role(model, instructions: str):
    """Wrap an SDK model callback with role guidance in its instructions field."""
    if not callable(model):
        raise TypeError("model must be callable")

    def role_model(request):
        enriched = copy.deepcopy(request)
        base = str(enriched.get("instructions") or "")
        enriched["instructions"] = instructions + ("\n\n" + base if base else "")
        return model(enriched)

    return role_model
