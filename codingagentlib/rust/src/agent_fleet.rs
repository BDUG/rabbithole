//! Bounded callback fleets and portable metadata-only Agent Trails.
//! Docker and workspace process access remain host adapters.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const FLEET_FORMAT: &str = "codingagentlib/agent-fleet-v1";
pub const TRAIL_FORMAT: &str = "codingagentlib/agent-trail-v1";
pub const RESULT_FORMAT: &str = "codingagentlib/agent-fleet-result-v1";
pub const DEFINITION_FORMAT: &str = "codingagentlib/agent-fleet-definition-v1";
const MAX_SAFE: u64 = 9_007_199_254_740_991;

fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 120
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(c))
}
fn valid_host_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(c))
}
fn valid_type(kind: &str) -> bool {
    let b = kind.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(c))
}
fn portable(value: &Value, depth: usize) -> bool {
    if depth > 12 {
        return false;
    }
    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => true,
        Value::Number(n) => n
            .as_i64()
            .map(|x| x.unsigned_abs() <= MAX_SAFE)
            .or_else(|| n.as_u64().map(|x| x <= MAX_SAFE))
            .unwrap_or(false),
        Value::Array(a) => a.len() <= 1024 && a.iter().all(|v| portable(v, depth + 1)),
        Value::Object(m) => {
            m.len() <= 1024
                && m.iter().all(|(k, v)| {
                    !k.is_empty()
                        && k.len() <= 128
                        && k.bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                        && portable(v, depth + 1)
                })
        }
    }
}
fn hash_value(value: &Value) -> Result<String, String> {
    if !portable(value, 0) {
        return Err("Agent Trail data is not portable bounded JSON".into());
    }
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > 65536 {
        return Err("Agent Trail events are limited to 64 KiB".into());
    }
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
pub fn normalize_fleet_definition(document: &Value) -> Result<Value, String> {
    let id = document["id"]
        .as_str()
        .filter(|id| valid_host_id(id))
        .ok_or("Fleet definition requires a valid id")?;
    if document["format"] != DEFINITION_FORMAT {
        return Err("Unsupported fleet definition format".into());
    }
    let name = document["name"]
        .as_str()
        .filter(|name| !name.trim().is_empty() && name.len() <= 120)
        .ok_or("Fleet definition requires a bounded name")?;
    let raw_pods = document["pods"]
        .as_array()
        .filter(|pods| !pods.is_empty() && pods.len() <= 8)
        .ok_or("Portable host fleet definitions require 1..8 pods")?;
    let mut pod_ids = HashSet::new();
    let mut agent_ids = HashSet::new();
    let mut pods = Vec::new();
    for pod in raw_pods {
        let pod_id = pod["id"]
            .as_str()
            .filter(|id| valid_host_id(id))
            .ok_or("Fleet pod requires a valid id")?;
        if !pod_ids.insert(pod_id) {
            return Err("Fleet pod ids must be unique".into());
        }
        let title = pod["title"].as_str().unwrap_or(pod_id);
        if title.len() > 80 || pod.get("enabled").is_some_and(|v| !v.is_boolean()) {
            return Err("Fleet pod metadata is invalid".into());
        }
        let raw_agents = pod["agents"]
            .as_array()
            .filter(|agents| !agents.is_empty() && agents.len() <= 16)
            .ok_or("Each fleet pod requires 1..16 agents")?;
        let mut agents = Vec::new();
        for agent in raw_agents {
            let agent_id = agent["id"]
                .as_str()
                .filter(|id| valid_host_id(id))
                .ok_or("Fleet agent requires a valid id")?;
            if !agent_ids.insert(agent_id) {
                return Err("Fleet agent ids must be globally unique".into());
            }
            let title = agent["title"].as_str().unwrap_or(agent_id);
            let model = agent["model"].as_str().unwrap_or("");
            let instructions = agent["instructions"].as_str().unwrap_or("");
            if title.len() > 80 || model.len() > 120 || instructions.len() > 1000 {
                return Err("Fleet agent text metadata exceeds limits".into());
            }
            for key in ["enabled", "allowEdits", "allowCommands"] {
                if agent.get(key).is_some_and(|v| !v.is_boolean()) {
                    return Err("Fleet agent policy value must be boolean".into());
                }
            }
            agents.push(json!({"id":agent_id,"title":title,"enabled":agent["enabled"] != false,"model":model,"instructions":instructions,"allowEdits":agent["allowEdits"] == true,"allowCommands":agent["allowCommands"] == true}));
        }
        pods.push(
            json!({"id":pod_id,"title":title,"enabled":pod["enabled"] != false,"agents":agents}),
        );
    }
    if agent_ids.len() > 16 {
        return Err("Portable host fleet definitions support at most 16 total agents".into());
    }
    let limit = |key: &str, max: u64, default: u64| -> Result<u64, String> {
        let n = document
            .get(key)
            .map(|v| {
                v.as_u64()
                    .ok_or_else(|| format!("{key} must be a positive integer"))
            })
            .transpose()?
            .unwrap_or(default);
        if n == 0 || n > max {
            return Err(format!("{key} must be 1..{max}"));
        }
        Ok(n)
    };
    let description = document["description"].as_str().unwrap_or("");
    if description.len() > 1000 {
        return Err("Fleet description exceeds its limit".into());
    }
    let mut normalized = json!({"format":DEFINITION_FORMAT,"id":id,"name":name.trim(),"maxConcurrency":limit("maxConcurrency",8,3)?,"maxModelCalls":limit("maxModelCalls",10000,500)?,"maxChildSteps":limit("maxChildSteps",1000,60)?,"pods":pods});
    if !description.trim().is_empty() {
        normalized["description"] = json!(description.trim());
    }
    Ok(normalized)
}
fn timestamp() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let days = millis.div_euclid(86_400_000);
    let day_ms = millis.rem_euclid(86_400_000);
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 }.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += if month <= 2 { 1 } else { 0 };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year,
        month,
        day,
        day_ms / 3_600_000,
        (day_ms / 60_000) % 60,
        (day_ms / 1000) % 60,
        day_ms % 1000
    )
}

#[derive(Clone)]
pub struct AgentTrail {
    id: String,
    events: Arc<Mutex<Vec<Value>>>,
}
impl AgentTrail {
    pub fn new(id: impl Into<String>) -> Result<Self, String> {
        let id = id.into();
        if !valid_id(&id) {
            return Err("Invalid trail id".into());
        }
        Ok(Self {
            id,
            events: Arc::new(Mutex::new(Vec::new())),
        })
    }
    pub fn append(&self, kind: &str, data: Value) -> Result<Value, String> {
        if !valid_type(kind) || !data.is_object() || !portable(&data, 0) {
            return Err("Invalid trail event".into());
        }
        let mut events = self.events.lock().map_err(|_| "Trail lock poisoned")?;
        let prior = events
            .last()
            .and_then(|e| e["hash"].as_str())
            .unwrap_or("0000000000000000000000000000000000000000000000000000000000000000")
            .to_string();
        let mut event = json!({"sequence":events.len(),"timestamp":timestamp(),"type":kind,"data":data,"previousHash":prior});
        let hash = hash_value(&event)?;
        event["hash"] = json!(hash);
        events.push(event.clone());
        Ok(event)
    }
    pub fn snapshot(&self) -> Result<Value, String> {
        let events = self.events.lock().map_err(|_| "Trail lock poisoned")?;
        Ok(json!({"format":TRAIL_FORMAT,"id":self.id,"events":events.clone()}))
    }
}
pub fn verify_agent_trail(doc: &Value) -> bool {
    if doc["format"] != TRAIL_FORMAT || !doc["id"].as_str().is_some_and(valid_id) {
        return false;
    }
    let Some(events) = doc["events"].as_array() else {
        return false;
    };
    if events.len() > 100_000 {
        return false;
    }
    let mut previous = "0".repeat(64);
    for (i, event) in events.iter().enumerate() {
        if event["sequence"].as_u64() != Some(i as u64)
            || event["previousHash"] != previous
            || !event["timestamp"].is_string()
            || !event["type"].as_str().is_some_and(valid_type)
        {
            return false;
        }
        let Some(map) = event.as_object() else {
            return false;
        };
        let mut body = map.clone();
        body.remove("hash");
        match hash_value(&Value::Object(body)) {
            Ok(hash) if event["hash"] == hash => previous = hash,
            _ => return false,
        }
    }
    true
}

#[derive(Clone)]
pub struct FleetAgent {
    pub id: String,
    pub run: Arc<dyn Fn(&AgentContext) -> Result<Value, String> + Send + Sync>,
}
#[derive(Clone)]
pub struct FleetPod {
    pub id: String,
    pub agents: Vec<FleetAgent>,
}
#[derive(Clone)]
pub struct AgentContext {
    pub fleet_id: String,
    pub pod_id: String,
    pub agent_id: String,
    pub trail: AgentTrail,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
}
impl AgentContext {
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(std::sync::atomic::Ordering::SeqCst)
    }
    pub fn cancel_fleet(&self) {
        self.cancelled
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }
}
pub struct Fleet {
    pub id: String,
    pub pods: Vec<FleetPod>,
    pub max_concurrency: usize,
}
pub type AgentHandler = Arc<dyn Fn(&AgentContext) -> Result<Value, String> + Send + Sync>;
pub fn fleet_from_definition(
    document: &Value,
    handlers: &HashMap<String, AgentHandler>,
) -> Result<Fleet, String> {
    let manifest = normalize_fleet_definition(document)?;
    let mut pods = Vec::new();
    for pod in manifest["pods"].as_array().unwrap() {
        if pod["enabled"] == false {
            continue;
        }
        let mut agents = Vec::new();
        for agent in pod["agents"].as_array().unwrap() {
            if agent["enabled"] == false {
                continue;
            }
            let id = agent["id"].as_str().unwrap().to_string();
            let run = handlers
                .get(&id)
                .ok_or_else(|| format!("No host callback registered for fleet agent {id}"))?
                .clone();
            agents.push(FleetAgent { id, run });
        }
        if !agents.is_empty() {
            pods.push(FleetPod {
                id: pod["id"].as_str().unwrap().to_string(),
                agents,
            });
        }
    }
    if pods.is_empty() {
        return Err("Fleet definition has no enabled agents".into());
    }
    Ok(Fleet {
        id: manifest["id"].as_str().unwrap().into(),
        pods,
        max_concurrency: manifest["maxConcurrency"].as_u64().unwrap() as usize,
    })
}

pub struct DockerCommandOptions {
    pub workspace: PathBuf,
    pub image: String,
    pub command: String,
    pub args: Vec<String>,
    pub timeout_ms: u64,
    pub max_output_bytes: usize,
    pub network: String,
    pub cancelled: Option<Arc<std::sync::atomic::AtomicBool>>,
}
#[derive(Debug)]
pub struct DockerCommandResult {
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
}

fn drain_bounded<R: Read>(mut reader: R, output: Arc<Mutex<Vec<u8>>>, limit: usize) {
    let mut buffer = [0u8; 65536];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => {
                if let Ok(mut output) = output.lock() {
                    output.extend_from_slice(&buffer[..count]);
                    if output.len() > limit {
                        let trim = output.len() - limit;
                        output.drain(..trim);
                    }
                } else {
                    break;
                }
            }
        }
    }
}

fn cleanup_docker_container(name: &str) {
    for args in [
        vec!["stop", "--time", "2", name],
        vec!["rm", "--force", name],
    ] {
        let Ok(mut cleanup) = Command::new("docker")
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            continue;
        };
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            match cleanup.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
                Ok(None) => {
                    let _ = cleanup.kill();
                    let _ = cleanup.wait();
                    break;
                }
            }
        }
    }
}

/// Launch one executable in a digest-pinned, offline, resource-bounded Docker container.
/// Only the selected workspace is mounted; it remains writable from inside the container.
pub fn docker_command(options: DockerCommandOptions) -> Result<DockerCommandResult, String> {
    let DockerCommandOptions {
        workspace,
        image,
        command,
        args,
        timeout_ms,
        max_output_bytes,
        network,
        cancelled,
    } = options;
    if !workspace.is_absolute() {
        return Err("Docker isolation requires an absolute workspace path".into());
    }
    let digest = image.rsplit_once("@sha256:").map(|(_, digest)| digest);
    if image.is_empty()
        || image.starts_with('-')
        || image.len() > 512
        || !digest.is_some_and(|d| {
            d.len() == 64
                && d.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
    {
        return Err("Docker isolation requires a digest-pinned image".into());
    }
    if command.is_empty()
        || command.starts_with('-')
        || command.len() > 4096
        || command.contains('\0')
        || args.len() > 128
        || args
            .iter()
            .any(|arg| arg.len() > 4096 || arg.contains('\0'))
    {
        return Err("Invalid container command or arguments".into());
    }
    if network != "none" {
        return Err("Isolationist agents require Docker network=none".into());
    }
    if !(1000..=3_600_000).contains(&timeout_ms)
        || !(1024..=16 * 1024 * 1024).contains(&max_output_bytes)
    {
        return Err("Docker resource limits are outside supported bounds".into());
    }
    if cancelled
        .as_ref()
        .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::SeqCst))
    {
        return Err("Docker command was cancelled before launch".into());
    }
    let root = workspace
        .canonicalize()
        .map_err(|e| format!("Docker workspace: {e}"))?;
    if !root.is_dir() {
        return Err("Docker workspace must be a directory".into());
    }
    let source = root
        .to_str()
        .ok_or("Docker workspace path must be valid UTF-8")?;
    if source.contains(',') {
        return Err("Docker isolation does not support workspace paths containing commas".into());
    }
    #[cfg(unix)]
    let (uid, gid) = unsafe {
        if libc::geteuid() == 0 {
            return Err("Docker isolation refuses to run as the host root user".into());
        }
        (libc::getuid(), libc::getgid())
    };
    #[cfg(not(unix))]
    let (uid, gid) = (1000u32, 1000u32);
    static NEXT_CONTAINER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let container_name = format!(
        "rabbithole-agent-{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NEXT_CONTAINER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let docker_args = vec![
        "run".to_string(),
        "--rm".into(),
        "--name".into(),
        container_name.clone(),
        "--pull=never".into(),
        "--init".into(),
        "--stop-timeout=2".into(),
        "--network=none".into(),
        "--read-only".into(),
        "--tmpfs".into(),
        "/tmp:rw,noexec,nosuid,size=64m".into(),
        "--cap-drop=ALL".into(),
        "--security-opt=no-new-privileges".into(),
        "--pids-limit=256".into(),
        "--memory=2g".into(),
        "--cpus=2".into(),
        "--user".into(),
        format!("{uid}:{gid}"),
        "--mount".into(),
        format!("type=bind,source={source},target=/workspace"),
        "-w".into(),
        "/workspace".into(),
        image,
        command,
    ]
    .into_iter()
    .chain(args)
    .collect::<Vec<_>>();
    let mut child = Command::new("docker")
        .args(docker_args)
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start Docker: {e}"))?;
    let child_stdout = child
        .stdout
        .take()
        .ok_or("Docker stdout pipe was unavailable")?;
    let child_stderr = child
        .stderr
        .take()
        .ok_or("Docker stderr pipe was unavailable")?;
    let stdout = Arc::new(Mutex::new(Vec::new()));
    let stderr = Arc::new(Mutex::new(Vec::new()));
    let out_reader = thread::spawn({
        let target = stdout.clone();
        let limit = max_output_bytes;
        move || drain_bounded(child_stdout, target, limit)
    });
    let err_reader = thread::spawn({
        let target = stderr.clone();
        let limit = max_output_bytes;
        move || drain_bounded(child_stderr, target, limit)
    });
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let mut was_cancelled = false;
    let mut status = None;
    loop {
        if let Some(done) = child
            .try_wait()
            .map_err(|e| format!("Could not inspect Docker process: {e}"))?
        {
            status = Some(done);
            break;
        }
        if cancelled
            .as_ref()
            .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::SeqCst))
        {
            was_cancelled = true;
            break;
        }
        if Instant::now() >= deadline {
            timed_out = true;
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    if timed_out || was_cancelled {
        #[cfg(unix)]
        unsafe {
            libc::kill(child.id() as i32, libc::SIGTERM);
        }
        #[cfg(not(unix))]
        {
            let _ = child.kill();
        }
        let grace = Instant::now() + Duration::from_secs(3);
        while Instant::now() < grace {
            if let Some(done) = child
                .try_wait()
                .map_err(|e| format!("Could not stop Docker process: {e}"))?
            {
                status = Some(done);
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        if status.is_none() {
            let _ = child.kill();
        }
    }
    let status = match status {
        Some(done) => done,
        None => child
            .wait()
            .map_err(|e| format!("Could not wait for Docker process: {e}"))?,
    };
    let _ = out_reader.join();
    let _ = err_reader.join();
    cleanup_docker_container(&container_name);
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        status.signal()
    };
    #[cfg(not(unix))]
    let signal = None;
    let bytes = |value: Arc<Mutex<Vec<u8>>>| {
        value
            .lock()
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default()
    };
    Ok(DockerCommandResult {
        code: status.code(),
        signal,
        stdout: bytes(stdout),
        stderr: bytes(stderr),
        timed_out,
        cancelled: was_cancelled,
    })
}
pub fn run_fleet(fleet: Fleet, trail: AgentTrail) -> Result<Value, String> {
    run_fleet_with_cancel(
        fleet,
        trail,
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
    )
}
pub fn run_fleet_with_cancel(
    fleet: Fleet,
    trail: AgentTrail,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
) -> Result<Value, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    if !valid_id(&fleet.id)
        || fleet.pods.is_empty()
        || fleet.pods.len() > 32
        || !(1..=32).contains(&fleet.max_concurrency)
    {
        return Err("Invalid fleet bounds".into());
    }
    let mut pod_ids = std::collections::HashSet::new();
    let mut queue = Vec::new();
    for pod in &fleet.pods {
        if !valid_id(&pod.id)
            || !pod_ids.insert(pod.id.clone())
            || pod.agents.is_empty()
            || pod.agents.len() > 16
        {
            return Err("Invalid pod bounds or id".into());
        }
        let mut ids = std::collections::HashSet::new();
        for agent in &pod.agents {
            if !valid_id(&agent.id) || !ids.insert(agent.id.clone()) {
                return Err("Invalid agent id".into());
            }
            queue.push((pod.id.clone(), agent.clone()));
        }
    }
    trail.append(
        "fleet.started",
        json!({"fleetId":fleet.id,"pods":fleet.pods.len(),"agents":queue.len()}),
    )?;
    let queue = Arc::new(queue);
    let cursor = Arc::new(AtomicUsize::new(0));
    let results = Arc::new(Mutex::new(vec![Value::Null; queue.len()]));
    thread::scope(|scope| {
        for _ in 0..fleet.max_concurrency.min(queue.len()) {
            let (q, c, r, cancel, trail, fleet_id) = (
                queue.clone(),
                cursor.clone(),
                results.clone(),
                cancelled.clone(),
                trail.clone(),
                fleet.id.clone(),
            );
            scope.spawn(move || loop {
                let i = c.fetch_add(1, Ordering::SeqCst); if i >= q.len() { break; }
                let (pod_id, agent) = &q[i];
                let outcome = if cancel.load(Ordering::SeqCst) { json!({"podId":pod_id,"agentId":agent.id,"status":"cancelled"}) } else {
                    let _ = trail.append("agent.started", json!({"podId":pod_id,"agentId":agent.id}));
                    let ctx = AgentContext { fleet_id: fleet_id.clone(), pod_id: pod_id.clone(), agent_id: agent.id.clone(), trail: trail.clone(), cancelled: cancel.clone() };
                    match (agent.run)(&ctx) {
                        Ok(value) => { let _ = trail.append("agent.completed", json!({"podId":pod_id,"agentId":agent.id})); json!({"podId":pod_id,"agentId":agent.id,"status":"completed","value":value}) }
                        Err(error) => { let message = error.chars().take(1000).collect::<String>(); let _ = trail.append("agent.failed", json!({"podId":pod_id,"agentId":agent.id,"error":message})); json!({"podId":pod_id,"agentId":agent.id,"status":"failed","error":message}) }
                    }
                };
                r.lock().unwrap()[i] = outcome;
            });
        }
    });
    let results = results
        .lock()
        .map_err(|_| "Fleet results lock poisoned")?
        .clone();
    let status = if results.iter().any(|r| r["status"] == "failed") {
        "failed"
    } else if results.iter().any(|r| r["status"] == "cancelled") {
        "cancelled"
    } else {
        "completed"
    };
    trail.append(
        "fleet.finished",
        json!({"fleetId":fleet.id,"status":status}),
    )?;
    Ok(
        json!({"format":RESULT_FORMAT,"fleetId":fleet.id,"status":status,"results":results,"trail":trail.snapshot()?}),
    )
}
