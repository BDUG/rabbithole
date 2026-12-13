//! Prefect task adapter for Rust's portable async `SessionStore` contract.
//!
//! The SDK does not depend on Prefect. Flow hosts pass task callables and own
//! durable storage, task retries, cancellation, and idempotency.
use crate::{async_session_store::{AsyncSessionStore, SessionStoreFuture}, Result};
use serde_json::{json, Value};
use std::{future::Future, pin::Pin};

pub const FORMAT: &str = "codingagentlib/prefect-session-store-v1";
pub const MAX_SNAPSHOT_BYTES: usize = 1024 * 1024;

type TaskFuture = Pin<Box<dyn Future<Output = Result<Value>> + Send + 'static>>;
type Task = Box<dyn FnMut(Value) -> TaskFuture + Send + 'static>;

/// Host-owned Prefect tasks used by [`PrefectSessionStore`].
pub struct PrefectTasks {
    acquire: Task,
    release: Task,
    load: Task,
    save: Task,
}

impl PrefectTasks {
    pub fn new<A, AF, R, RF, L, LF, S, SF>(
        mut acquire: A, mut release: R, mut load: L, mut save: S,
    ) -> Self
    where
        A: FnMut(Value) -> AF + Send + 'static,
        AF: Future<Output = Result<Value>> + Send + 'static,
        R: FnMut(Value) -> RF + Send + 'static,
        RF: Future<Output = Result<Value>> + Send + 'static,
        L: FnMut(Value) -> LF + Send + 'static,
        LF: Future<Output = Result<Value>> + Send + 'static,
        S: FnMut(Value) -> SF + Send + 'static,
        SF: Future<Output = Result<Value>> + Send + 'static,
    {
        Self {
            acquire: Box::new(move |request| Box::pin(acquire(request))),
            release: Box::new(move |request| Box::pin(release(request))),
            load: Box::new(move |request| Box::pin(load(request))),
            save: Box::new(move |request| Box::pin(save(request))),
        }
    }
}

/// Async session persistence backed by host-owned Prefect tasks.
pub struct PrefectSessionStore {
    tasks: PrefectTasks,
    max_snapshot_bytes: usize,
}

impl PrefectSessionStore {
    pub fn new(tasks: PrefectTasks) -> Self {
        Self { tasks, max_snapshot_bytes: MAX_SNAPSHOT_BYTES }
    }

    pub fn with_max_snapshot_bytes(mut self, bytes: usize) -> Result<Self> {
        if !(1024..=MAX_SNAPSHOT_BYTES).contains(&bytes) {
            return Err("Prefect max snapshot bytes must be from 1024 through 1048576.".into());
        }
        self.max_snapshot_bytes = bytes;
        Ok(self)
    }
}

fn validate_identity(values: &[&str]) -> Result<()> {
    if values.iter().any(|value| value.is_empty()) {
        return Err("Prefect session and lease identities must be nonempty strings.".into());
    }
    Ok(())
}

fn operation_id(kind: &str, tenant: &str, session_id: &str, discriminator: &str) -> Result<String> {
    let value = serde_json::to_string(&json!([FORMAT, kind, tenant, session_id, discriminator]))?;
    if value.len() > 2048 { return Err("Prefect session operation identity exceeds 2 KiB.".into()); }
    Ok(value)
}

fn bounded_snapshot(value: &Value, max_bytes: usize) -> Result<Value> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() > max_bytes { return Err("Prefect session snapshot exceeds the configured size limit.".into()); }
    let copied: Value = serde_json::from_slice(&bytes)?;
    if !copied.is_object() { return Err("Prefect session snapshot must be an object.".into()); }
    Ok(copied)
}

impl AsyncSessionStore for PrefectSessionStore {
    fn acquire<'a>(&'a mut self, tenant: &'a str, id: &'a str, owner: &'a str) -> SessionStoreFuture<'a, bool> {
        Box::pin(async move {
            validate_identity(&[tenant, id, owner])?;
            let request = json!({"tenant":tenant,"sessionId":id,"owner":owner,"operationId":operation_id("acquire",tenant,id,owner)?});
            (self.tasks.acquire)(request).await?.as_bool().ok_or_else(|| "Prefect acquire task must return a boolean.".into())
        })
    }

    fn release<'a>(&'a mut self, tenant: &'a str, id: &'a str, owner: &'a str) -> SessionStoreFuture<'a, ()> {
        Box::pin(async move {
            validate_identity(&[tenant, id, owner])?;
            let request = json!({"tenant":tenant,"sessionId":id,"owner":owner,"operationId":operation_id("release",tenant,id,owner)?});
            (self.tasks.release)(request).await?;
            Ok(())
        })
    }

    fn load<'a>(&'a mut self, tenant: &'a str, id: &'a str) -> SessionStoreFuture<'a, Option<Value>> {
        Box::pin(async move {
            validate_identity(&[tenant, id])?;
            let result = (self.tasks.load)(json!({"tenant":tenant,"sessionId":id})).await?;
            if result.is_null() { return Ok(None); }
            Ok(Some(bounded_snapshot(&result, self.max_snapshot_bytes)?))
        })
    }

    fn save<'a>(&'a mut self, tenant: &'a str, id: &'a str, snapshot: &'a Value, expected_revision: u64) -> SessionStoreFuture<'a, u64> {
        Box::pin(async move {
            validate_identity(&[tenant, id])?;
            if expected_revision >= 9_007_199_254_740_991 { return Err("Prefect expected revision is invalid.".into()); }
            let snapshot = bounded_snapshot(snapshot, self.max_snapshot_bytes)?;
            let request = json!({"tenant":tenant,"sessionId":id,"snapshot":snapshot,"expectedRevision":expected_revision,"operationId":operation_id("save",tenant,id,&expected_revision.to_string())?});
            let revision = (self.tasks.save)(request).await?.as_u64().ok_or("Prefect save task must return the next session revision.")?;
            if revision != expected_revision + 1 { return Err("Prefect save task must return the next session revision.".into()); }
            Ok(revision)
        })
    }
}
