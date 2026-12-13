//! Temporal Activity adapter for Rust's portable async `SessionStore` contract.
//!
//! The SDK does not depend on a Temporal client. Workflow hosts pass Activities
//! created by their workflow SDK and own the durable storage implementation,
//! retry policy, timeouts, and cancellation behavior.
use crate::{
    async_session_store::{AsyncSessionStore, SessionStoreFuture},
    Result,
};
use serde_json::{json, Value};
use std::{future::Future, pin::Pin};

pub const FORMAT: &str = "codingagentlib/temporal-session-store-v1";
pub const MAX_SNAPSHOT_BYTES: usize = 1024 * 1024;

type ActivityFuture = Pin<Box<dyn Future<Output = Result<Value>> + Send + 'static>>;
type Activity = Box<dyn FnMut(Value) -> ActivityFuture + Send + 'static>;

/// Host-proxied Temporal Activities used by [`TemporalSessionStore`].
pub struct TemporalActivities {
    acquire: Activity,
    release: Activity,
    load: Activity,
    save: Activity,
}

impl TemporalActivities {
    pub fn new<A, AF, R, RF, L, LF, S, SF>(
        mut acquire: A,
        mut release: R,
        mut load: L,
        mut save: S,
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

/// Async session persistence backed by host-owned Temporal Activities.
pub struct TemporalSessionStore {
    activities: TemporalActivities,
    max_snapshot_bytes: usize,
}

impl TemporalSessionStore {
    pub fn new(activities: TemporalActivities) -> Self {
        Self {
            activities,
            max_snapshot_bytes: MAX_SNAPSHOT_BYTES,
        }
    }

    pub fn with_max_snapshot_bytes(mut self, bytes: usize) -> Result<Self> {
        if !(1024..=MAX_SNAPSHOT_BYTES).contains(&bytes) {
            return Err("Temporal max snapshot bytes must be from 1024 through 1048576.".into());
        }
        self.max_snapshot_bytes = bytes;
        Ok(self)
    }
}

fn validate_identity(values: &[&str]) -> Result<()> {
    if values.iter().any(|value| value.is_empty()) {
        return Err("Temporal session and lease identities must be nonempty strings.".into());
    }
    Ok(())
}

fn operation_id(kind: &str, tenant: &str, session_id: &str, discriminator: &str) -> Result<String> {
    let value = serde_json::to_string(&json!([FORMAT, kind, tenant, session_id, discriminator]))?;
    if value.len() > 2048 {
        return Err("Temporal session operation identity exceeds 2 KiB.".into());
    }
    Ok(value)
}

fn bounded_snapshot(value: &Value, max_bytes: usize) -> Result<Value> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() > max_bytes {
        return Err("Temporal session snapshot exceeds the configured size limit.".into());
    }
    let copied: Value = serde_json::from_slice(&bytes)?;
    if !copied.is_object() {
        return Err("Temporal session snapshot must be an object.".into());
    }
    Ok(copied)
}

impl AsyncSessionStore for TemporalSessionStore {
    fn acquire<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, bool> {
        Box::pin(async move {
            validate_identity(&[tenant, id, owner])?;
            let request = json!({"tenant":tenant,"sessionId":id,"owner":owner,"operationId":operation_id("acquire",tenant,id,owner)?});
            let result = (self.activities.acquire)(request).await?;
            result
                .as_bool()
                .ok_or_else(|| "Temporal acquire Activity must return a boolean.".into())
        })
    }

    fn release<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, ()> {
        Box::pin(async move {
            validate_identity(&[tenant, id, owner])?;
            let request = json!({"tenant":tenant,"sessionId":id,"owner":owner,"operationId":operation_id("release",tenant,id,owner)?});
            (self.activities.release)(request).await?;
            Ok(())
        })
    }

    fn load<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
    ) -> SessionStoreFuture<'a, Option<Value>> {
        Box::pin(async move {
            validate_identity(&[tenant, id])?;
            let result = (self.activities.load)(json!({"tenant":tenant,"sessionId":id})).await?;
            if result.is_null() {
                return Ok(None);
            }
            Ok(Some(bounded_snapshot(&result, self.max_snapshot_bytes)?))
        })
    }

    fn save<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        snapshot: &'a Value,
        expected_revision: u64,
    ) -> SessionStoreFuture<'a, u64> {
        Box::pin(async move {
            validate_identity(&[tenant, id])?;
            if expected_revision >= 9_007_199_254_740_991 {
                return Err("Temporal expected revision is invalid.".into());
            }
            let snapshot = bounded_snapshot(snapshot, self.max_snapshot_bytes)?;
            let revision = (self.activities.save)(json!({"tenant":tenant,"sessionId":id,"snapshot":snapshot,"expectedRevision":expected_revision,"operationId":operation_id("save",tenant,id,&expected_revision.to_string())?})).await?;
            let revision = revision
                .as_u64()
                .ok_or("Temporal save Activity must return the next session revision.")?;
            if revision != expected_revision + 1 {
                return Err("Temporal save Activity must return the next session revision.".into());
            }
            Ok(revision)
        })
    }
}
