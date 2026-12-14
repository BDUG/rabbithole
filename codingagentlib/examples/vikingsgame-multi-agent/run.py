"""Deterministic host stub for the Vikingsgame multi-agent flow example."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
EXAMPLES_DIR = Path(__file__).resolve().parents[1]
if str(EXAMPLES_DIR) not in sys.path:
    sys.path.insert(0, str(EXAMPLES_DIR))

from codingagentlib import MultiAgentOrchestrator
from flow_support import bind_role, role_instructions


def response(request, *, summary, status="done", action=None, plan="Review supplied evidence"):
    return {
        "sessionId": request["sessionId"], "step": request["step"],
        "status": status, "plan": plan, "action": action,
        "outcome": "complete" if status == "done" else None,
        "summary": summary,
    }


def build_role_prompts(evidence):
    """Return host-ready role instructions; provider calls remain host-owned."""
    context = json.dumps(evidence, ensure_ascii=False)
    return {
        "researcher": role_instructions("agents/researcher.md", ["skills/deep-internet-research/SKILL.md"], task="Research rules and current stack claims", evidence=context),
        "spec_analyst": role_instructions("agents/spec-analyst.md", ["skills/game-spec-triage/SKILL.md"], task="Select one engine vertical slice", evidence=context),
        "searcher": role_instructions("agents/workspace-analyst.md", ["skills/project-discovery/SKILL.md"], task="Find relevant source and tests for the accepted slice", evidence=context),
        "coder": role_instructions("agents/implementer.md", ["skills/isolated-game-implementation/SKILL.md"], task="Implement only the accepted slice", evidence=context),
        "tester": role_instructions("agents/tester.md", ["skills/game-verification/SKILL.md"], task="Verify the candidate diff", evidence=context),
        "reviewer": role_instructions("agents/reviewer.md", ["skills/game-verification/SKILL.md"], task="Review candidate and receipts", evidence=context),
        "flow_author": role_instructions("agents/flow-author.md", ["skills/multi-agent-flow-authoring/SKILL.md"], task="Extend this flow for a future project", evidence=context),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, help="Existing Vikingsgame project directory")
    args = parser.parse_args()
    workspace = Path(args.workspace).resolve()
    research_file = Path(__file__).with_name("research_sources.json")
    research = json.loads(research_file.read_text(encoding="utf-8"))
    print("Research ledger:", json.dumps(research, ensure_ascii=False))
    print("Connect host-approved research and role-specific model callbacks to use these instructions.")
    # These are inert prompt assets. This offline sample does not invoke models.
    prompts = build_role_prompts(research)
    print("Prepared role prompts:", ", ".join(prompts))
    offline_searcher = bind_role(lambda req: response(req, summary="Deterministic stub: no files were searched."), prompts["searcher"])
    offline_coder = bind_role(lambda req: response(req, summary="Stub only; implementation requires a configured coder."), prompts["coder"])
    offline_tester = bind_role(lambda req: response(req, summary="Stub only; no tests were run."), prompts["tester"])

    def offline_reviewer(info):
        info["roleInstructions"] = prompts["reviewer"]
        return {"approved": False, "summary": "Stub run is not evidence-backed; block merge."}

    orchestrator = MultiAgentOrchestrator(workspace)
    result = orchestrator.run(
        "Inspect the project structure for a Vikingsgame engine slice; do not edit.",
        searcher=offline_searcher,
        coder=offline_coder,
        tester=offline_tester,
        reviewer=offline_reviewer,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
