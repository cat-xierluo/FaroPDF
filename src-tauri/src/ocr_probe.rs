//! ISS-UX-28 stage-one local-only connection probe source and isolated tests.
//! NOT registered with Tauri or invoked by settings yet. No OCR readiness claim.
//! Existing upload consent/dispatch remain unchanged until the separate verified
//! end-to-end local transport and endpoint-bound consent work is complete.

use std::{
    io::{self, Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};

const PROBE_LIMIT: Duration = Duration::from_secs(3);
const MAX_STATUS_LINE: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeStatus {
    /// A 2xx HEAD response, only transport-level evidence, not OCR/auth readiness.
    Reachable,
    /// HEAD path or method was not confirmed (including redirects and 401/403/405).
    WrongPath,
    Timeout,
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeReport {
    pub status: ProbeStatus,
    pub http_status: Option<u16>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeError {
    InvalidLocalEndpoint,
    UnsupportedProvider,
    Io,
}

#[derive(Debug, PartialEq, Eq)]
struct LocalTarget {
    socket: SocketAddr,
    authority: String,
    path: String,
}

// Match providerSecurity.ts exactly. Don't resolve names, normalize ambiguous IPv4,
// accept userinfo/query/fragment/encoded paths, or probe caller-defined destinations.
fn parse_local_target(provider: &str, endpoint: &str) -> Result<LocalTarget, ProbeError> {
    let route = match provider {
        "paddleocr" => "/ocr/pdf",
        "mineru" => "/mineru/ocr",
        _ => return Err(ProbeError::UnsupportedProvider),
    };
    if endpoint.len() > 512 || endpoint != endpoint.trim() {
        return Err(ProbeError::InvalidLocalEndpoint);
    }
    let (ip, host, rest) = if let Some(rest) = endpoint.strip_prefix("http://127.0.0.1:") {
        (IpAddr::V4(Ipv4Addr::LOCALHOST), "127.0.0.1", rest)
    } else if let Some(rest) = endpoint.strip_prefix("http://[::1]:") {
        (IpAddr::V6(Ipv6Addr::LOCALHOST), "[::1]", rest)
    } else {
        return Err(ProbeError::InvalidLocalEndpoint);
    };
    let (port, raw_path) = rest.split_once('/').unwrap_or((rest, ""));
    if port.is_empty() || port.len() > 5 || port.starts_with('0') || !port.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ProbeError::InvalidLocalEndpoint);
    }
    let port: u16 = port.parse().map_err(|_| ProbeError::InvalidLocalEndpoint)?;
    let path = raw_path.strip_suffix('/').unwrap_or(raw_path);
    // A double slash (including a bare //) is not a canonical simple path.
    if (raw_path == "/") || (!path.is_empty() && !path.split('/').all(|segment| {
        !segment.is_empty() && segment != "." && segment != ".." && segment.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-')
        })
    })) {
        return Err(ProbeError::InvalidLocalEndpoint);
    }
    Ok(LocalTarget {
        socket: SocketAddr::new(ip, port),
        authority: format!("{host}:{port}"),
        path: if path.is_empty() { route.to_string() } else { format!("/{path}{route}") },
    })
}

/// The future explicit command may call this only for a separately validated, saved
/// local configuration. One HEAD request, no body/credential/file, no DNS, proxy,
/// subprocess, redirects or follow-up requests. No cloud probing in this stage.
pub fn probe_local_provider(provider: &str, endpoint: &str) -> Result<ProbeReport, ProbeError> {
    probe_with_limit(provider, endpoint, PROBE_LIMIT)
}

fn probe_with_limit(provider: &str, endpoint: &str, limit: Duration) -> Result<ProbeReport, ProbeError> {
    let target = parse_local_target(provider, endpoint)?;
    let start = Instant::now();
    let deadline = start + limit;
    let result = run_probe(&target, deadline);
    let (status, http_status) = classify_result(result)?;
    Ok(ProbeReport { status, http_status, elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX) })
}

fn classify_result(result: io::Result<u16>) -> Result<(ProbeStatus, Option<u16>), ProbeError> {
    Ok(match result {
        Ok(code) => (if (200..300).contains(&code) { ProbeStatus::Reachable } else { ProbeStatus::WrongPath }, Some(code)),
        Err(error) if matches!(error.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => (ProbeStatus::Timeout, None),
        Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => (ProbeStatus::Refused, None),
        Err(error) if error.kind() == io::ErrorKind::InvalidData || error.kind() == io::ErrorKind::UnexpectedEof => (ProbeStatus::WrongPath, None),
        Err(_) => return Err(ProbeError::Io),
    })
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let duration = deadline.saturating_duration_since(Instant::now());
    if duration.is_zero() { Err(io::ErrorKind::TimedOut.into()) } else { Ok(duration) }
}

fn run_probe(target: &LocalTarget, deadline: Instant) -> io::Result<u16> {
    let mut stream = TcpStream::connect_timeout(&target.socket, remaining(deadline)?)?;
    let request = format!("HEAD {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", target.path, target.authority);
    let mut pending = request.as_bytes();
    while !pending.is_empty() {
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        let written = stream.write(pending)?;
        if written == 0 { return Err(io::ErrorKind::WriteZero.into()); }
        pending = &pending[written..];
    }
    // Only bounded HTTP status-line bytes are interpreted. Never read/process a body,
    // Location header or any subsequent request. No server content returned to UI.
    let mut line = Vec::new();
    let mut buffer = [0_u8; 128];
    loop {
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let count = stream.read(&mut buffer)?;
        if count == 0 { return Err(io::ErrorKind::UnexpectedEof.into()); }
        for byte in &buffer[..count] {
            line.push(*byte);
            if line.len() > MAX_STATUS_LINE { return Err(io::ErrorKind::InvalidData.into()); }
            if *byte == b'\n' {
                return parse_http_status(&line);
            }
        }
    }
}

fn parse_http_status(line: &[u8]) -> io::Result<u16> {
    if !line.ends_with(b"\r\n") || !line.is_ascii() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let line = std::str::from_utf8(line).map_err(|_| io::ErrorKind::InvalidData)?;
    let mut fields = line.trim_end_matches("\r\n").splitn(3, ' ');
    if !matches!(fields.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let code = fields.next().filter(|value| value.len() == 3 && value.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|value| value.parse::<u16>().ok()).filter(|code| (100..=599).contains(code))
        .ok_or(io::ErrorKind::InvalidData)?;
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};

    #[test]
    fn literal_and_path_only() {
        let target = parse_local_target("paddleocr", "http://127.0.0.1:8080/api/").unwrap();
        assert_eq!(target.socket.ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert_eq!(target.path, "/api/ocr/pdf");
        let target = parse_local_target("mineru", "http://[::1]:8888/").unwrap();
        assert_eq!(target.socket.ip(), IpAddr::V6(Ipv6Addr::LOCALHOST));
        assert_eq!(target.path, "/mineru/ocr");
        for endpoint in ["http://localhost:8080", "https://127.0.0.1:8080", "http://127.0.0.1", "http://127.0.0.1:0",
            "http://127.0.0.1:08080", "http://127.0.0.1:65536", "http://127.0.0.1:8080//", "http://127.0.0.1:8080/api/..",
            "http://127.0.0.1:8080/api?x=1", "http://127.0.0.1:8080/api#x", "http://127.0.0.1:8080/%61", " http://127.0.0.1:8080"] {
            assert_eq!(parse_local_target("paddleocr", endpoint), Err(ProbeError::InvalidLocalEndpoint));
        }
        assert_eq!(parse_local_target("rapidocr", "http://127.0.0.1:8080"), Err(ProbeError::UnsupportedProvider));
    }

    fn owned_fixture(response: &'static [u8]) -> (String, thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let task = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut request = Vec::new();
            let mut byte = [0_u8];
            while !request.ends_with(b"\r\n\r\n") && request.len() < 1024 {
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            stream.write_all(response).unwrap();
            request
        });
        (endpoint, task)
    }

    #[test]
    fn explicit_head_no_payload_or_credentials() {
        let (endpoint, task) = owned_fixture(b"HTTP/1.1 204 No Content\r\n\r\n");
        let report = probe_local_provider("paddleocr", &endpoint).unwrap();
        assert_eq!(report.status, ProbeStatus::Reachable);
        assert_eq!(report.http_status, Some(204));
        let request = task.join().unwrap();
        assert_eq!(request.as_slice(), format!("HEAD /ocr/pdf HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", endpoint.trim_start_matches("http://")).as_bytes());
    }

    #[test]
    fn method_unsupported_and_redirect_are_not_ready() {
        for (response, code) in [(b"HTTP/1.1 405 Method Not Allowed\r\n\r\n".as_slice(), 405),
            (b"HTTP/1.1 404 Not Found\r\n\r\n".as_slice(), 404),
            (b"HTTP/1.1 302 Found\r\nLocation: /another\r\n\r\n".as_slice(), 302)] {
            let (endpoint, task) = owned_fixture(response);
            let report = probe_local_provider("mineru", &endpoint).unwrap();
            assert_eq!(report.status, ProbeStatus::WrongPath);
            assert_eq!(report.http_status, Some(code));
            assert!(task.join().unwrap().starts_with(b"HEAD /mineru/ocr HTTP/1.1\r\n"));
        }
    }

    #[test]
    fn timeout_when_owned_fixture_does_not_respond() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let task = thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            thread::sleep(Duration::from_millis(250));
        });
        let report = probe_with_limit("mineru", &endpoint, Duration::from_millis(50)).unwrap();
        assert_eq!(report.status, ProbeStatus::Timeout);
        task.join().unwrap();
    }

    #[test]
    fn refused_status_from_synthetic_io_error_only() {
        // Never connect to a released port: another process could have claimed it.
        assert_eq!(classify_result(Err(io::ErrorKind::ConnectionRefused.into())), Ok((ProbeStatus::Refused, None)));
    }
}
