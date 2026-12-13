//! Optional private directory-backed generic SDK session storage.
use crate::{core::SessionStore, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

static TEMP_ID: AtomicU64 = AtomicU64::new(0);
const MAX_SHARED_REVISION: u64 = 9_007_199_254_740_991;

/// A durable local `SessionStore` with owner-only files, cross-process leases,
/// revision checks, and atomic replacement. Stale leases are never stolen.
pub struct DirectorySessionStore {
    root: PathBuf,
    owners: Mutex<BTreeMap<(String, String), String>>,
}

impl DirectorySessionStore {
    pub fn new(root: impl Into<PathBuf>) -> Result<Self> {
        Ok(Self {
            root: root.into(),
            owners: Mutex::new(BTreeMap::new()),
        })
    }

    fn key(tenant: &str, id: &str) -> String {
        let mut digest = Sha256::new();
        digest.update((tenant.len() as u64).to_be_bytes());
        digest.update(tenant.as_bytes());
        digest.update((id.len() as u64).to_be_bytes());
        digest.update(id.as_bytes());
        digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn legacy_node_key(tenant: &str, id: &str) -> String {
        let encoded = serde_json::to_vec(&[tenant, id]).expect("string tuple always serializes");
        Sha256::digest(encoded)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn directory(&self) -> Result<()> {
        let existed = fs::symlink_metadata(&self.root).is_ok();
        #[cfg(unix)]
        if !existed {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true).mode(0o700).create(&self.root)?;
        }
        #[cfg(not(unix))]
        if !existed {
            fs::create_dir_all(&self.root)?;
        }
        let metadata = fs::symlink_metadata(&self.root)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("Session root must be a real private directory.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if existed && metadata.permissions().mode() & 0o077 != 0 {
                return Err("Session directory must have mode 0700.".into());
            }
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err("Session directory must have mode 0700.".into());
            }
        }
        Ok(())
    }

    fn file(&self, key: &str, suffix: &str) -> PathBuf {
        self.root.join(format!("{key}{suffix}"))
    }

    fn check_private_file(path: &Path) -> Result<()> {
        let metadata = fs::symlink_metadata(path)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err("Session file must be a regular, non-symlink file.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err("Session file must have mode 0600.".into());
            }
        }
        Ok(())
    }

    fn write_private_new(path: &Path, contents: &[u8]) -> Result<File> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(path)?;
        if let Err(error) = file.write_all(contents).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(error.into());
        }
        Ok(file)
    }
}

impl SessionStore for DirectorySessionStore {
    fn acquire(&self, tenant: &str, id: &str, owner: &str) -> Result<bool> {
        self.directory()?;
        let key = Self::key(tenant, id);
        let legacy = Self::legacy_node_key(tenant, id);
        if legacy != key {
            let legacy_lock = self.file(&legacy, ".lock");
            match fs::symlink_metadata(&legacy_lock) {
                Ok(_) => {
                    Self::check_private_file(&legacy_lock)?;
                    return Ok(false);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        let lock_path = self.file(&key, ".lock");
        match Self::write_private_new(&lock_path, owner.as_bytes()) {
            Ok(_) => {
                self.owners
                    .lock()
                    .map_err(|_| "Session owner lock poisoned")?
                    .insert((tenant.into(), id.into()), owner.into());
                Ok(true)
            }
            Err(error)
                if error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::AlreadyExists) =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    fn release(&self, tenant: &str, id: &str, owner: &str) -> Result<()> {
        let identity = (tenant.to_owned(), id.to_owned());
        let mut owners = self
            .owners
            .lock()
            .map_err(|_| "Session owner lock poisoned")?;
        if owners.get(&identity).map(String::as_str) != Some(owner) {
            return Ok(());
        }
        let lock_path = self.file(&Self::key(tenant, id), ".lock");
        Self::check_private_file(&lock_path)?;
        let mut stored = String::new();
        File::open(&lock_path)?.read_to_string(&mut stored)?;
        if stored != owner {
            return Err("Session lease owner changed.".into());
        }
        fs::remove_file(lock_path)?;
        owners.remove(&identity);
        Ok(())
    }

    fn load(&self, tenant: &str, id: &str) -> Result<Option<Value>> {
        self.directory()?;
        let canonical = Self::key(tenant, id);
        let legacy = Self::legacy_node_key(tenant, id);
        let mut keys = vec![canonical.as_str()];
        if legacy != canonical {
            keys.push(legacy.as_str());
        }
        for key in keys {
            let path = self.file(key, ".json");
            let mut file = match File::open(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            Self::check_private_file(&path)?;
            let metadata = file.metadata()?;
            if metadata.len() > 16 * 1024 * 1024 {
                return Err("Session snapshot exceeds the 16 MiB storage limit.".into());
            }
            let mut bytes = Vec::with_capacity(metadata.len() as usize);
            file.read_to_end(&mut bytes)?;
            return Ok(Some(serde_json::from_slice(&bytes)?));
        }
        Ok(None)
    }

    fn save(&self, tenant: &str, id: &str, state: &Value, revision: u64) -> Result<u64> {
        let identity = (tenant.to_owned(), id.to_owned());
        let owner = self
            .owners
            .lock()
            .map_err(|_| "Session owner lock poisoned")?
            .get(&identity)
            .cloned()
            .ok_or("Save requires a session lease")?;
        let lock_path = self.file(&Self::key(tenant, id), ".lock");
        Self::check_private_file(&lock_path)?;
        let mut persisted_owner = String::new();
        File::open(&lock_path)?.read_to_string(&mut persisted_owner)?;
        if persisted_owner != owner {
            return Err("Session lease owner changed.".into());
        }
        let previous = self.load(tenant, id)?;
        if previous
            .as_ref()
            .and_then(|value| value["revision"].as_u64())
            .unwrap_or(0)
            != revision
        {
            return Err("Session revision conflict.".into());
        }
        if revision >= MAX_SHARED_REVISION {
            return Err("Session revision exceeds the shared directory-store limit.".into());
        }
        let next = revision
            .checked_add(1)
            .ok_or("Session revision overflow.")?;
        let mut snapshot = state.clone();
        snapshot["revision"] = next.into();
        let contents = serde_json::to_vec(&snapshot)?;
        if contents.len() > 16 * 1024 * 1024 {
            return Err("Session snapshot exceeds the 16 MiB storage limit.".into());
        }
        let key = Self::key(tenant, id);
        let target = self.file(&key, ".json");
        let temporary = self.file(
            &key,
            &format!(
                ".{}.{}.tmp",
                std::process::id(),
                TEMP_ID.fetch_add(1, Ordering::Relaxed)
            ),
        );
        let file = Self::write_private_new(&temporary, &contents)?;
        drop(file);
        if let Err(error) = fs::rename(&temporary, &target) {
            let _ = fs::remove_file(&temporary);
            return Err(error.into());
        }
        #[cfg(unix)]
        File::open(&self.root)?.sync_all()?;
        Ok(next)
    }
}
