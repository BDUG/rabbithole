//! Trusted host tool callbacks with bounded definitions and JSON receipts.
use crate::{contracts, core::CoreTool, CancelHandle, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

pub const FORMAT: &str = "codingagentlib/host-tool-adapter-v1";
pub const MAX_TOOLS: usize = 16;
pub const MAX_ARGUMENT_BYTES: usize = 64 * 1024;
pub const MAX_RESULT_BYTES: usize = 64 * 1024;

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
}

type Executor = Box<dyn FnMut(&str, Value, Value, &CancelHandle) -> Result<Value> + Send>;
type Disposer = Box<dyn FnMut(&str) -> Result<()> + Send>;

/// A host-authored callback registry. Callback code is never serialized.
pub struct HostToolAdapter {
    id: String,
    definitions: Vec<Value>,
    by_name: BTreeMap<String, Value>,
    execute: Executor,
    dispose: Option<Disposer>,
    closed: bool,
}

impl HostToolAdapter {
    pub fn new<F>(id: impl Into<String>, definitions: Vec<Value>, execute: F) -> Result<Self>
    where
        F: FnMut(&str, Value, Value, &CancelHandle) -> Result<Value> + Send + 'static,
    {
        Self::new_with_disposer(id, definitions, execute, None::<fn(&str) -> Result<()>>)
    }

    pub fn new_with_disposer<F, D>(
        id: impl Into<String>,
        definitions: Vec<Value>,
        execute: F,
        dispose: Option<D>,
    ) -> Result<Self>
    where
        F: FnMut(&str, Value, Value, &CancelHandle) -> Result<Value> + Send + 'static,
        D: FnMut(&str) -> Result<()> + Send + 'static,
    {
        let id = id.into();
        if !valid_id(&id) || definitions.is_empty() || definitions.len() > MAX_TOOLS {
            return Err(
                "Host tool adapter requires a short lowercase ID and 1..16 definitions".into(),
            );
        }
        let prefix = format!("adapter_{id}_");
        let mut by_name = BTreeMap::new();
        for definition in &definitions {
            contracts::validate(&contracts::schema("ToolDefinition")?, definition)?;
            contracts::check_schema(&definition["parameters"])?;
            if definition["parameters"]["type"] != "object" {
                return Err("Host tool parameters must use an object schema".into());
            }
            let name = definition["name"]
                .as_str()
                .ok_or("Host tool name is missing")?;
            if !name.starts_with(&prefix)
                || name.len() > 100
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                || by_name
                    .insert(name.to_owned(), definition.clone())
                    .is_some()
            {
                return Err(
                    "Host tool names must be unique and start with the adapter namespace".into(),
                );
            }
        }
        if serde_json::to_vec(&definitions)?.len() > MAX_RESULT_BYTES {
            return Err("Host tool definitions exceed 64 KiB".into());
        }
        Ok(Self {
            id,
            definitions,
            by_name,
            execute: Box::new(execute),
            dispose: dispose.map(|callback| Box::new(callback) as Disposer),
            closed: false,
        })
    }

    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn format(&self) -> &'static str {
        FORMAT
    }
    pub fn definitions(&self) -> &[Value] {
        &self.definitions
    }

    /// Dispose the host adapter once. Dropping the adapter also invokes cleanup;
    /// explicit close is available when the host needs to observe cleanup errors.
    pub fn close(&mut self) -> Result<()> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        if let Some(dispose) = self.dispose.as_mut() {
            dispose(&self.id)?;
        }
        Ok(())
    }

    /// Convert this adapter to generic CoreAgent callbacks. Register each
    /// returned tool with optimistic revision checks before running the agent.
    pub fn into_core_tools(self) -> Vec<CoreTool> {
        let definitions = self.definitions.clone();
        let adapter = Arc::new(Mutex::new(self));
        definitions
            .into_iter()
            .map(|definition| {
                let tool_name = definition["name"].as_str().unwrap_or_default().to_owned();
                let shared = Arc::clone(&adapter);
                CoreTool::new(definition, move |args, context, cancel| {
                    let permissions = &context["permissions"];
                    shared
                        .lock()
                        .map_err(|_| "Host tool adapter callback lock poisoned")?
                        .execute(
                            &tool_name,
                            args,
                            context.clone(),
                            permissions["allowEdits"] == true,
                            permissions["allowCommands"] == true,
                            cancel,
                        )
                })
            })
            .collect()
    }

    pub fn execute(
        &mut self,
        name: &str,
        args: &Value,
        context: Value,
        allow_edits: bool,
        allow_commands: bool,
        cancel: &CancelHandle,
    ) -> Result<Value> {
        if self.closed {
            return Err("Host tool adapter is closed".into());
        }
        if cancel.is_cancelled() {
            return Err("Host tool call cancelled".into());
        }
        let definition = self
            .by_name
            .get(name)
            .ok_or("Host tool is not registered by this adapter")?;
        if !args.is_object() {
            return Err("Host tool arguments must be an object".into());
        }
        if serde_json::to_vec(args)?.len() > MAX_ARGUMENT_BYTES {
            return Err("Host tool arguments exceed 64 KiB".into());
        }
        contracts::validate(&definition["parameters"], args)?;
        match definition["permission"].as_str().unwrap_or_default() {
            "read" => {}
            "edits" if allow_edits => {}
            "commands" if allow_commands => {}
            "edits" | "commands" => {
                return Err("Host tool permission is not enabled for this session".into())
            }
            _ => return Err("Invalid host tool permission".into()),
        }
        let mut host_context = context;
        let object = host_context
            .as_object_mut()
            .ok_or("Host tool context must be an object")?;
        object.insert("adapterId".into(), json!(self.id));
        object.insert(
            "permissions".into(),
            json!({"allowEdits": allow_edits, "allowCommands": allow_commands}),
        );
        let result = (self.execute)(name, args.clone(), host_context, cancel)?;
        let bytes = serde_json::to_vec(&result)?;
        if bytes.len() > MAX_RESULT_BYTES {
            return Err("Host tool result exceeds 64 KiB".into());
        }
        if cancel.is_cancelled() {
            return Err("Host tool call cancelled".into());
        }
        Ok(serde_json::from_slice(&bytes)?)
    }
}

impl Drop for HostToolAdapter {
    fn drop(&mut self) {
        if !self.closed {
            self.closed = true;
            if let Some(dispose) = self.dispose.as_mut() {
                let _ = dispose(&self.id);
            }
        }
    }
}
