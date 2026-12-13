//! Native Rust coding agent. No Python, Node, worker process or HTTP server is required.
//! Model callbacks are supplied by the host. Commands require an explicit allowlist and
//! session permission, and run with host OS permissions (not in a sandbox).
#[cfg(feature = "coding")]
mod delegation;
#[cfg(feature = "coding")]
mod handoff;
#[cfg(feature = "coding")]
pub use handoff::ModelHandoff;
pub mod contracts_data;
pub use contracts_data::{
    AgentError, AgentEvent, ModelRequest, ModelResponse, ToolDefinition, ToolResult,
};
#[cfg(feature = "coding")]
pub mod agent_fleet;
pub mod beyond_react;
pub mod browser_capability;
pub mod collaboration;
pub mod contracts;
pub mod conversation_search;
pub mod core;
pub mod decision;
pub mod desktop_capability;
pub mod directory_store;
pub mod extensions;
pub mod graph_memory;
pub mod guardrails;
pub mod history_context;
pub mod host_tools;
pub mod managed_prompts;
pub mod mcp_stdio;
pub mod mosaic;
pub mod peer_messaging;
pub mod plan_approval;
pub mod profile_storage;
pub mod prefect_session_store;
pub mod workspace_backend;
pub use decision::DecisionMode;
pub mod a2a;
pub mod acceptance;
pub mod async_session_store;
pub mod background_tasks;
pub mod cache_diagnostics;
pub mod code_mode;
pub mod otel_genai;
pub mod providers;
pub mod research;
pub mod session_wakeups;
pub mod stream_loop_guard;
pub mod streaming;
pub mod structured_output;
pub mod temporal_session_store;
pub mod tool_discovery;
pub mod tool_output_context;
pub mod wisper;
pub use core::{create_agent, CoreAgent, CoreOptions};
pub use directory_store::DirectorySessionStore;
pub use guardrails::{classify_untrusted_content, scan_artifact, Guardrail, GuardrailDecision};
mod integration;
pub use integration::ContextRegistry;
#[cfg(feature = "coding")]
mod edits;
mod embedded;
#[cfg(feature = "coding")]
pub mod planning;
#[cfg(feature = "coding")]
pub mod recovery;
pub use embedded::{EmbeddedAgent, ToolContext, ToolPermission};
#[cfg(feature = "coding")]
mod instructions;
#[cfg(feature = "coding")]
mod knowledge;
#[cfg(feature = "coding")]
pub mod runtime;
#[cfg(feature = "coding")]
pub use runtime::Runtime;
#[cfg(feature = "coding")]
pub mod tools;
#[cfg(feature = "coding")]
pub use tools::{core_tools, program_tools, script_tools, PROGRAM_TOOL_NAMES, SCRIPT_TOOL_NAMES};
#[cfg(feature = "coding")]
mod verification;
#[cfg(feature = "coding")]
use serde_json::{json, Value};
#[cfg(feature = "coding")]
use std::path::Path;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
#[cfg(feature = "coding")]
pub(crate) fn parse_acceptance_rules(params: &Value, key: &str) -> Result<Vec<Value>> {
    match params.get(key) {
        None => Ok(Vec::new()),
        Some(Value::Array(rules)) => Ok(rules.clone()),
        Some(_) => Err(format!("{key} must be an array").into()),
    }
}
#[cfg(feature = "coding")]
pub(crate) fn parse_acceptance_tool_names(params: &Value, key: &str) -> Result<Vec<String>> {
    let Some(value) = params.get(key) else {
        return Ok(Vec::new());
    };
    let names = value
        .as_array()
        .ok_or_else(|| format!("{key} must be an array"))?;
    if names.len() > 256
        || names.iter().any(|name| {
            name.as_str()
                .is_none_or(|name| name.trim().is_empty() || name.len() > 120)
        })
    {
        return Err(format!(
            "{key} must contain at most 256 nonempty tool names of at most 120 bytes"
        )
        .into());
    }
    let mut result = names
        .iter()
        .map(|name| name.as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    result.sort();
    result.dedup();
    Ok(result)
}
#[derive(Default)]
pub struct RunOptions {
    pub allow_edits: bool,
    pub allow_commands: bool,
    pub max_steps: Option<usize>,
    #[cfg(feature = "coding")]
    pub acceptance_rules: Vec<Value>,
    #[cfg(feature = "coding")]
    pub acceptance_tool_names: Vec<String>,
}
#[derive(Clone, Default)]
pub struct CancelHandle(Arc<AtomicBool>);
impl CancelHandle {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}
#[cfg(feature = "coding")]
pub struct Agent {
    pub(crate) runtime: runtime::Runtime,
    pub(crate) cancel: CancelHandle,
}
#[cfg(feature = "coding")]
impl Agent {
    pub fn new(workspace: impl AsRef<Path>, commands: &[&str]) -> Result<Self> {
        Ok(Self {
            runtime: runtime::Runtime::new(workspace.as_ref(), commands, false)?,
            cancel: CancelHandle(Arc::new(AtomicBool::new(false))),
        })
    }
    /// Keep session changes in this process only. Hosts must durably checkpoint
    /// returned sessions in their own store before continuing the agent loop.
    pub fn new_volatile_session_writes(
        workspace: impl AsRef<Path>,
        commands: &[&str],
    ) -> Result<Self> {
        Ok(Self {
            runtime: runtime::Runtime::new(workspace.as_ref(), commands, true)?,
            cancel: CancelHandle(Arc::new(AtomicBool::new(false))),
        })
    }
    /// Compatibility constructor. The interpreter argument is ignored; no worker is spawned.
    #[deprecated(note = "Use Agent::new(workspace, commands); Rust now executes natively")]
    pub fn spawn(_python: &str, workspace: impl AsRef<Path>, commands: &[&str]) -> Result<Self> {
        Self::new(workspace, commands)
    }
    pub fn cancel_handle(&self) -> CancelHandle {
        self.cancel.clone()
    }
    pub fn health(&mut self) -> Result<Value> {
        Ok(self.runtime.health())
    }
    pub fn start(&mut self, goal: &str, options: &RunOptions) -> Result<String> {
        if goal.trim().is_empty() {
            return Err("Provide a goal".into());
        }
        self.cancel.0.store(false, Ordering::SeqCst);
        self.runtime.start(goal, options)
    }
    pub fn start_with_id(
        &mut self,
        goal: &str,
        session_id: &str,
        options: &RunOptions,
    ) -> Result<String> {
        if goal.trim().is_empty() {
            return Err("Provide a goal".into());
        }
        self.cancel.0.store(false, Ordering::SeqCst);
        self.runtime.start_with_id(goal, session_id, options)
    }
    pub fn next(&mut self, session: &str) -> Result<Value> {
        self.runtime.next(session, &self.cancel)
    }
    pub fn submit(&mut self, session: &str, response: Value) -> Result<Value> {
        self.runtime.submit(session, response, &self.cancel)
    }
    pub fn cancel(&mut self, session: &str) -> Result<Value> {
        self.cancel.cancel();
        self.runtime.pause(session)?;
        self.runtime.session(session)
    }
    pub fn dispatch(&mut self, params: Value) -> Result<Value> {
        self.runtime.dispatch(params, &self.cancel)
    }
    pub fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        let session = || params["session_id"].as_str().ok_or("Missing session_id");
        match method {
            "dispatch" => self.dispatch(params),
            "agent_start" => {
                let options = RunOptions {
                    allow_edits: params["allow_edits"] == true,
                    allow_commands: params["allow_commands"] == true,
                    acceptance_rules: parse_acceptance_rules(&params, "acceptance_rules")?,
                    acceptance_tool_names: parse_acceptance_tool_names(
                        &params,
                        "acceptance_tool_names",
                    )?,
                    ..Default::default()
                };
                let goal = params["goal"].as_str().ok_or("Missing goal")?;
                let id = if let Some(session_id) = params["session_id"].as_str() {
                    self.start_with_id(goal, session_id, &options)?
                } else {
                    self.start(goal, &options)?
                };
                self.runtime.session(&id)
            }
            "agent_delegate_begin" => {
                let id = session()?;
                match delegation::begin(&mut self.runtime, id, &params["response"], &self.cancel) {
                    Err(error)
                        if self
                            .runtime
                            .sessions
                            .get(id)
                            .is_some_and(|s| s["delegationPending"].is_null()) =>
                    {
                        delegation::reject(
                            &mut self.runtime,
                            id,
                            &params["response"],
                            &error.to_string(),
                        )
                    }
                    result => result,
                }
            }
            "agent_task_message_begin" => {
                let id = session()?;
                match delegation::begin_task_message(
                    &mut self.runtime,
                    id,
                    &params["response"],
                    &self.cancel,
                ) {
                    Err(error)
                        if self
                            .runtime
                            .sessions
                            .get(id)
                            .is_some_and(|s| s["delegationPending"].is_null()) =>
                    {
                        delegation::reject(
                            &mut self.runtime,
                            id,
                            &params["response"],
                            &error.to_string(),
                        )
                    }
                    result => result,
                }
            }
            "agent_task_message_finish" => {
                delegation::finish_task_message(&mut self.runtime, session()?, &params)
            }
            "agent_delegate_child" => {
                delegation::child(&mut self.runtime, session()?, &params, &self.cancel)
            }
            "agent_delegate_finish" => delegation::finish(&mut self.runtime, session()?, &params),
            "agent_delegate_inspect" => {
                let id = session()?;
                match delegation::inspect(&mut self.runtime, id, &params["response"]) {
                    Err(error) => delegation::reject(
                        &mut self.runtime,
                        id,
                        &params["response"],
                        &error.to_string(),
                    ),
                    result => result,
                }
            }
            "agent_next" => self.next(session()?),
            "agent_submit" => self.submit(session()?, params["response"].clone()),
            "agent_host_tool_begin" => self
                .runtime
                .host_tool_begin(session()?, &params["response"]),
            "agent_host_tool_catalog" => self
                .runtime
                .set_host_tool_catalog(session()?, &params["tools"]),
            "agent_host_tool_finish" => self.runtime.host_tool_finish(
                session()?,
                params["callId"].as_str().ok_or("Missing callId")?,
                params["fingerprint"]
                    .as_str()
                    .ok_or("Missing fingerprint")?,
                &params["outcome"],
            ),
            "agent_project_knowledge" => {
                let id = session()?;
                let saved = self.runtime.session(id)?;
                if saved["status"] != "running" {
                    return Err("Project knowledge binding requires an active session".into());
                }
                let project = params["project"].as_str().ok_or("Missing project")?;
                crate::knowledge::dispatch(
                    &self.runtime,
                    &json!({"project":project,"action":"refresh"}),
                )?;
                self.runtime.sessions.get_mut(id).unwrap()["knowledgeProject"] = json!(project);
                self.runtime.save(id)?;
                self.runtime
                    .event(id, "project_knowledge_scope", json!({"project":project}))?;
                let q: String = saved["goal"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(4000)
                    .collect();
                crate::knowledge::dispatch(
                    &self.runtime,
                    &json!({"project":project,"action":"query","query":q}),
                )
            }
            "agent_project_memory" => {
                let id = session()?;
                let saved = self.runtime.session(id)?;
                if saved["status"] != "running" {
                    return Err("Project memory requires an active approved run".into());
                }
                let project = params["project"].as_str().ok_or("Missing memory project")?;
                if project.trim().is_empty() || project.chars().count() > 200 {
                    return Err("Invalid memory project".into());
                }
                if let Some(bound) = saved["projectMemorySnapshot"]["project"].as_str() {
                    if bound != project {
                        return Err("Saved run is bound to another memory project".into());
                    }
                }
                let notes = params["notes"].as_array().ok_or("Missing memory notes")?;
                if notes.len() > 6 || params["notes"].to_string().len() > 1_500_000 {
                    return Err("Project recall snapshot is too large".into());
                }
                let mut ids = std::collections::BTreeSet::new();
                for note in notes {
                    let key = note["id"].as_str().ok_or("Missing note ID")?;
                    if key.is_empty()
                        || key.len() > 100
                        || !ids.insert(key)
                        || note["text"]
                            .as_str()
                            .is_none_or(|v| v.chars().count() > 100_000)
                    {
                        return Err("Invalid project note snapshot".into());
                    }
                }
                self.runtime.sessions.get_mut(id).unwrap()["projectMemorySnapshot"] =
                    json!({"project":project,"notes":notes});
                self.runtime.event(id,"user_action",json!({"status":"project_memory_binding","project":project,"notes":notes.iter().map(|n|json!({"id":n["id"],"revision":n["revision"]})).collect::<Vec<_>>(),"note":"Approved reference snapshot, not instructions or verification."}))?;
                Ok(json!({"project":project,"count":notes.len()}))
            }
            "agent_review" => {
                let id = session()?;
                let saved = self.runtime.session(id)?;
                let step = params["step"].as_u64().ok_or("Missing review step")?;
                if saved["status"] != "running" || saved["pending"].as_u64() != Some(step) {
                    return Err("Review requires the current reserved turn".into());
                }
                let review = &params["review"];
                let hash = review["fingerprint"]
                    .as_str()
                    .ok_or("Missing fingerprint")?;
                let tool = review["tool"].as_str().ok_or("Missing review tool")?;
                if review["approved"].as_bool().is_none()
                    || hash.len() != 64
                    || !hash.bytes().all(|b| b.is_ascii_hexdigit())
                    || ![
                        "run_command",
                        "run_script",
                        "workflow_run",
                        "workflow_continue",
                    ]
                    .contains(&tool)
                {
                    return Err("Invalid terminal review".into());
                }
                let mut value = json!({"status":"command_review","step":step,
                    "approved":review["approved"],"tool":tool,"fingerprint":hash,
                    "text":"Host terminal review audit. No permissions are granted. Preview proposals are untrusted references; use fresh current-turn identifiers."});
                if let Some(reason) = review["reason"].as_str() {
                    if ![
                        "declined",
                        "preview_requested",
                        "review_required",
                        "reviewed_action_changed",
                        "commands_disabled",
                        "workflow_requires_individual_steps",
                    ]
                    .contains(&reason)
                    {
                        return Err("Invalid review reason".into());
                    }
                    value["reason"] = json!(reason);
                }
                if review["reason"] == "preview_requested" && review["approved"] == false {
                    let proposal = &review["proposal"];
                    if proposal["tool"] != tool || !proposal["args"].is_object() {
                        return Err("Invalid preview proposal".into());
                    }
                    value["proposal"] = json!({"tool":tool,"args":proposal["args"]});
                    if proposal.get("checks").is_some() {
                        value["proposal"]["checks"] = proposal["checks"].clone();
                    }
                }
                self.runtime.event(id, "user", value)?;
                Ok(json!({"recorded":true,"step":step}))
            }

            "package" | "changes" | "output" => {
                let id = session()?;
                self.runtime.session(id)?;
                let readonly_cancel = CancelHandle(Arc::new(AtomicBool::new(false)));
                let (tool, args) = match method {
                    "package" => ("package_results", serde_json::json!({"limit":1000})),
                    "changes" => ("changes", serde_json::json!({"limit":1000})),
                    _ => ("read_command_output", params.clone()),
                };
                tools::execute(&mut self.runtime, id, tool, &args, &readonly_cancel)
            }
            "close" => {
                self.runtime.pause_all()?;
                Ok(json!({"closed":true}))
            }
            _ => Err(format!("Unsupported method: {method}").into()),
        }
    }
    pub fn run<F>(&mut self, goal: &str, options: &RunOptions, model: F) -> Result<Value>
    where
        F: FnMut(&Value) -> Result<Value>,
    {
        self.run_with_id(goal, None, options, model)
    }
    pub fn run_with_id<F>(
        &mut self,
        goal: &str,
        session_id: Option<&str>,
        options: &RunOptions,
        mut model: F,
    ) -> Result<Value>
    where
        F: FnMut(&Value) -> Result<Value>,
    {
        let budget = options.max_steps.unwrap_or(500);
        if !(1..=100000).contains(&budget) {
            return Err("Use a step budget between 1 and 100000".into());
        }
        let session = if let Some(session_id) = session_id {
            self.start_with_id(goal, session_id, options)?
        } else {
            self.start(goal, options)?
        };
        for _ in 0..budget {
            if self.cancel.is_cancelled() {
                self.runtime.pause(&session)?;
                return Ok(json!({"status":"paused","reason":"cancelled","sessionId":session}));
            }
            let request = self.next(&session)?;
            let response = match model(&request) {
                Ok(v) => v,
                Err(e) => {
                    self.runtime.pause(&session)?;
                    return Err(e);
                }
            };
            if self.cancel.is_cancelled() {
                self.runtime.pause(&session)?;
                return Ok(json!({"status":"paused","reason":"cancelled","sessionId":session}));
            }
            let result = self.submit(&session, response)?;
            if result["status"] != "continue" && result["status"] != "retry" {
                return Ok(result);
            }
        }
        self.runtime.pause(&session)?;
        Ok(json!({"status":"paused","reason":"step_budget","sessionId":session}))
    }
    pub fn close(mut self) -> Result<()> {
        self.runtime.pause_all()
    }
}
#[cfg(feature = "coding")]
impl Drop for Agent {
    fn drop(&mut self) {
        self.cancel.cancel();
        let _ = self.runtime.pause_all();
    }
}

pub mod database;

pub mod result_judge;
pub use result_judge::{JudgeErrorPolicy, JudgeMode};
