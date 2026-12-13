//! Async session persistence contract for async agent runtimes and workflows.
//!
//! The synchronous [`crate::core::SessionStore`] remains available to existing
//! callers. This contract makes every persistence boundary awaitable so a
//! workflow host can issue durable Activities without blocking its executor.
use crate::{core::MemorySessionStore, core::SessionStore, Result};
use serde_json::Value;
use std::{future::Future, pin::Pin};

pub type SessionStoreFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T>> + Send + 'a>>;

/// Sequential, revision-checked async persistence for agent session snapshots.
///
/// Methods borrow the store mutably so implementations can hold a workflow
/// context whose command ordering is controlled by the async agent runtime.
/// Implementations must make `save` compare `expected_revision` atomically and
/// should make side-effecting retries idempotent.
pub trait AsyncSessionStore: Send {
    fn acquire<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, bool>;

    fn release<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, ()>;

    fn load<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
    ) -> SessionStoreFuture<'a, Option<Value>>;

    fn save<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        snapshot: &'a Value,
        expected_revision: u64,
    ) -> SessionStoreFuture<'a, u64>;
}

/// Async-compatible in-memory store for embedding and local orchestration.
/// This implementation is volatile and does not provide crash recovery.
#[derive(Default)]
pub struct MemoryAsyncSessionStore {
    inner: MemorySessionStore,
}

impl AsyncSessionStore for MemoryAsyncSessionStore {
    fn acquire<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, bool> {
        Box::pin(async move { self.inner.acquire(tenant, id, owner) })
    }

    fn release<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        owner: &'a str,
    ) -> SessionStoreFuture<'a, ()> {
        Box::pin(async move { self.inner.release(tenant, id, owner) })
    }

    fn load<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
    ) -> SessionStoreFuture<'a, Option<Value>> {
        Box::pin(async move { self.inner.load(tenant, id) })
    }

    fn save<'a>(
        &'a mut self,
        tenant: &'a str,
        id: &'a str,
        snapshot: &'a Value,
        expected_revision: u64,
    ) -> SessionStoreFuture<'a, u64> {
        Box::pin(async move { self.inner.save(tenant, id, snapshot, expected_revision) })
    }
}
