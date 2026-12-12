"""Headless coding-agent runtime. No UI, web-server or provider dependencies."""
from .python.agent_runtime import Runtime, TOOLS
from .python.agent import Agent
from .python.react import ReactAgent
from .python.agent_pyenv import PythonEnvironments
from .python.agent_harness import ScriptLibrary
from .python.agent_memory_manager import MemoryManager
from .python.agent_memory_architectures import UnifiedMemorySuite, StructMemStore, EggentEpisodicGraph, AMemNetwork, MagmaMultiGraph, GamMemoryEngine
from .python.decision_model import build_decision_request, consult_decision_model, normalize_decision
from .python.result_judge import (
    build_judge_request,
    deterministic_precheck,
    evaluate_result,
    normalize_judgment,
    resolve_judge_mode,
)
from .python.docker_sandbox import DockerSandbox, build_docker_args, docker_sandbox_tool
from .python.internet_research import (
    DEFAULT_RESEARCH_CONFIG,
    RAG_PROVIDERS,
    RAG_SEARCH_MODES,
    ResearchError,
    normalize_research_config,
    rag_search,
    redact_research_config,
    run_research,
    summarize_research,
)
from .python.tree_search import TreeSearchAgent
from .python.codeact import CodeActAgent, CodeActREPL
from .python.pipelines import AgentlessPipeline
from .python.state_machine import StateGraph, END, PlannerExecutorAgent
from .python.hybrid_agent import HybridPlanReflexionAgent
from .python.multi_agent import MultiAgentOrchestrator, ReflexionLoop
from .python.project_knowledge import ProjectKnowledge
from .python.tool_library import ToolLibrary
from .python.mosaic import create_model_mosaic
from .python.graph_query import query_graph
from .python.mcp_transports import ShellMCP, RPCTransport, HttpMCPTransport
from .python.a2a import A2AServer, A2AClient, agent_card, agent_card_v1, a2a_delegation_tool
from .python.streaming import ACPServer, SSEStreamBridge, ag_ui_events, format_sse
from .python.otel_genai import GenAITracer, ReactOtelObserver, TraceContext
from .python.embedded import EmbeddedAgent
from .python.integration import ContextRegistry
from .python.handoff import ModelHandoff
from .python.contracts_data import ModelRequest, ModelResponse, ToolDefinition, ToolResult, AgentEvent, AgentError
from .python.adapters import from_embedded
from .python.runtime_tools import runtime_tools, script_tools, program_tools, script_library_tools
from .python.core import create_agent, CoreAgent, MemorySessionStore, capabilities, replay
from .python.profile_storage import FORMAT as AGENT_PROFILE_FORMAT, profile_worktree_backend, select_profile_session_store
from .python.guardrails import PHASES as GUARDRAIL_PHASES, redact_secrets, redact_value, check_destructive_action
from .python.wisper import FORMAT as WISPER_FORMAT, FORMAT_V2 as WISPER_FORMAT_V2, validate as validate_wisper_conversation, from_legacy as import_wisper_conversation, from_session as export_wisper_session, branch_archive as branch_wisper_conversation
__version__ = '0.1.0'
__all__ = ['Database','DatabaseClient','DatabaseConflict','create_model_mosaic','query_graph','ProjectKnowledge','ToolLibrary','PythonEnvironments','ScriptLibrary','MemoryManager','UnifiedMemorySuite','StructMemStore','EggentEpisodicGraph','AMemNetwork','MagmaMultiGraph','GamMemoryEngine','ReactAgent','TreeSearchAgent','CodeActAgent','CodeActREPL','AgentlessPipeline','StateGraph','END','PlannerExecutorAgent','HybridPlanReflexionAgent','MultiAgentOrchestrator','ReflexionLoop','build_decision_request','consult_decision_model','normalize_decision','build_judge_request','deterministic_precheck','evaluate_result','normalize_judgment','resolve_judge_mode','DockerSandbox','build_docker_args','docker_sandbox_tool','ResearchError','run_research','summarize_research','rag_search','RAG_PROVIDERS','RAG_SEARCH_MODES','DEFAULT_RESEARCH_CONFIG','normalize_research_config','redact_research_config','ShellMCP','RPCTransport','HttpMCPTransport','A2AServer','A2AClient','agent_card','agent_card_v1','a2a_delegation_tool','ACPServer','SSEStreamBridge','ag_ui_events','format_sse','GenAITracer','ReactOtelObserver','TraceContext','ModelRequest', 'ModelResponse', 'ToolDefinition', 'ToolResult', 'AgentEvent', 'AgentError', 'from_embedded', 'runtime_tools', 'script_tools', 'program_tools', 'script_library_tools', 'create_agent', 'CoreAgent', 'MemorySessionStore', 'capabilities', 'replay', 'Runtime', 'TOOLS', 'Agent', 'EmbeddedAgent', 'ContextRegistry', 'ModelHandoff']

from .python.database import Database, DatabaseClient, DatabaseConflict

from .python.config_toml import load_config_toml, get_tool_approval_reviewer, review_tool_call
__all__ += ['load_config_toml','get_tool_approval_reviewer','review_tool_call']
__all__ += ['AGENT_PROFILE_FORMAT','profile_worktree_backend','select_profile_session_store']
__all__ += ['WISPER_FORMAT','WISPER_FORMAT_V2','validate_wisper_conversation','import_wisper_conversation','export_wisper_session','branch_wisper_conversation']
__all__ += ['GUARDRAIL_PHASES','redact_secrets','redact_value','check_destructive_action']
