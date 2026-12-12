//! SuiteDB JSON transport client. The host owns HTTP, authorization and policy.
use serde_json::{json, Value};

pub struct DatabaseClient<T> {
    namespace: String,
    transport: T,
}

impl<T> DatabaseClient<T>
where
    T: FnMut(Value) -> Result<Value, String>,
{
    pub fn new(namespace: &str, transport: T) -> Result<Self, String> {
        if namespace.is_empty() || namespace.chars().count() > 256 || namespace.contains('\0') {
            return Err("Explicit namespace required".into());
        }
        Ok(Self {
            namespace: namespace.into(),
            transport,
        })
    }

    pub fn command(&mut self, op: &str, args: Value) -> Result<Value, String> {
        let mut command = args
            .as_object()
            .cloned()
            .ok_or("Expected argument object")?;
        command.insert("op".into(), json!(op));
        command.insert("namespace".into(), json!(self.namespace));
        (self.transport)(Value::Object(command))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn namespace_cannot_be_overridden() {
        let mut client = DatabaseClient::new("project", Ok).unwrap();
        let value = client
            .command("get", json!({"namespace":"other", "id":"a"}))
            .unwrap();
        assert_eq!(value["namespace"], "project");
        assert_eq!(value["op"], "get");
    }

    #[test]
    fn oversized_http_response_is_rejected_before_json_parsing() {
        use std::io::{BufRead, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            let mut input = std::io::BufReader::new(connection.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                input.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.strip_prefix("Content-Length: ") {
                    length = value.trim().parse::<usize>().unwrap();
                }
            }
            input.read_exact(&mut vec![0; length]).unwrap();
            connection
                .write_all(b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n")
                .unwrap();
            let chunk = vec![b'x'; 65536];
            for _ in 0..1025 {
                if connection.write_all(&chunk).is_err() {
                    break;
                }
            }
        });
        let error = local_http(&address, json!({"op":"health"})).unwrap_err();
        assert!(error.contains("exceeds 64 MiB"), "{error}");
        server.join().unwrap();
    }
}

/// Explicit local HTTP/1.1 transport. Only literal loopback socket addresses are
/// accepted; remote TLS/proxy transports should be injected by the host instead.
pub fn local_http(address: &str, command: Value) -> Result<Value, String> {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let socket: SocketAddr = address
        .parse()
        .map_err(|_| "Use a literal loopback IP:port")?;
    if !socket.ip().is_loopback() {
        return Err("SuiteDB requires a loopback address".into());
    }
    let body = serde_json::to_vec(&command).map_err(|e| e.to_string())?;
    if body.len() > 1048576 {
        return Err("Database request exceeds 1 MiB".into());
    }
    let mut stream =
        TcpStream::connect_timeout(&socket, Duration::from_secs(5)).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(15)))
        .map_err(|e| e.to_string())?;
    let head = format!("POST /api/database HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nX-Architex-Request: 1\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
    stream
        .write_all(head.as_bytes())
        .and_then(|_| stream.write_all(&body))
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    // A valid 100-hit search can include 256 KiB properties and 4096 vector
    // components per document. Its JSON exceeds 32 MiB; retain a bounded cap
    // large enough for the documented maximum result, including HTTP headers.
    const MAX_RESPONSE: u64 = 64 * 1024 * 1024;
    stream
        .take(MAX_RESPONSE + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_RESPONSE {
        return Err("Database response exceeds 64 MiB".into());
    }
    let boundary = bytes
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| {
            format!(
                "Invalid HTTP response ({} bytes; prefix {:?})",
                bytes.len(),
                String::from_utf8_lossy(&bytes[..bytes.len().min(160)])
            )
        })?;
    let header = std::str::from_utf8(&bytes[..boundary]).map_err(|_| "Invalid HTTP headers")?;
    let status = header
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .ok_or("Missing HTTP status")?;
    let value: Value = serde_json::from_slice(&bytes[boundary + 4..]).map_err(|e| e.to_string())?;
    if status != "200" {
        return Err(format!("SuiteDB HTTP {status}: {}", value["error"]));
    }
    Ok(value)
}
