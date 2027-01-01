//! OCR provider dispatch — runs the built-in RapidOCR runtime or shells out
//! to `curl` for cloud providers. The dispatch layer keeps process lifecycle
//! and progress reporting in one place so the queue state machine can stay
//! focused on persistence.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU32, Ordering},
};

use crate::ocr_process::{configure_cancellable_command, ensure_not_cancelled, wait_cancellable_child};

use crate::ocr_runtime::{python_path_env, OcrRuntimePaths};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OcrDispatchBackend {
    /// Built-in RapidOCR runtime (local, offline after the first-run module setup).
    RapidOcr,
    PaddleOcr,
    MinerU,
}

impl OcrDispatchBackend {
    /// Legacy queued jobs recorded `local-ocrmypdf` / `legal-skills`; both now mean the built-in runtime.
    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "rapidocr" | "local-ocrmypdf" | "legal-skills" => Some(Self::RapidOcr),
            "paddleocr" => Some(Self::PaddleOcr),
            "mineru" => Some(Self::MinerU),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::RapidOcr => "rapidocr",
            Self::PaddleOcr => "paddleocr",
            Self::MinerU => "mineru",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OcrDispatchRequest {
    pub backend: OcrDispatchBackend,
    pub input_path: String,
    pub output_path: String,
    pub page_range: Option<String>,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub runtime: Option<OcrRuntimePaths>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OcrDispatchError {
    /// 调用方已取消，子进程与临时结果停止收口。
    Cancelled,
    /// 必需的工具不可用；UI 需要引导用户安装。
    ToolMissing { tool: String, install_hint: String },
    /// 启动子进程失败。
    SpawnFailed { command: String, message: String },
    /// 等待子进程退出失败。
    WaitFailed { message: String },
    /// 子进程以非零状态退出；message 来自 stderr，已脱敏。
    ProcessFailed { exit_code: Option<i32>, message: String },
    /// HTTP 请求失败（云端 provider）。
    NetworkFailed { endpoint: String, message: String },
    /// 凭证缺失或解析失败。
    CredentialMissing(String),
    /// 响应中无法解析双层 PDF 字节。
    ResponseDecodeFailed(String),
}

impl OcrDispatchError {
    pub fn short_message(&self) -> String {
        match self {
            Self::Cancelled => "OCR 任务已取消。".to_string(),
            Self::ToolMissing { tool, install_hint } => {
                format!("未检测到 {tool}，请{install_hint}。")
            }
            Self::SpawnFailed { command, message } => {
                format!("启动 {command} 失败：{message}")
            }
            Self::WaitFailed { message } => format!("等待 OCR 子进程失败：{message}"),
            Self::ProcessFailed { message, .. } => format!("OCR 进程失败：{message}"),
            Self::NetworkFailed { endpoint, message } => {
                format!("OCR 网络请求失败（{endpoint}）：{message}")
            }
            Self::CredentialMissing(reason) => {
                format!("OCR 凭证不可用：{reason}")
            }
            Self::ResponseDecodeFailed(message) => {
                format!("OCR 响应解析失败：{message}")
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OcrDispatchResult {
    pub total_pages: u32,
    pub output_size_bytes: u64,
}

/// Validated result which is not yet visible at the destination. The queue
/// owner publishes it only while the task is still running.
pub(crate) struct OcrStagedResult {
    temporary: tempfile::TempPath,
    destination: PathBuf,
    result: OcrDispatchResult,
}

impl OcrStagedResult {
    pub(crate) fn publish(self) -> Result<OcrDispatchResult, OcrDispatchError> {
        self.temporary.persist_noclobber(&self.destination)
            .map_err(|_| output_failed("无法保存新 OCR 文件；请确认输出路径未被占用。"))?;
        Ok(self.result)
    }
}

#[cfg(test)]
pub fn dispatch_ocr(request: &OcrDispatchRequest) -> Result<OcrDispatchResult, OcrDispatchError> {
    dispatch_ocr_staged(request, &|| false)?.publish()
}

/// Run and validate OCR while polling the caller cancellation state. A returned
/// stage is not published until the caller has atomically decided the job was
/// not cancelled.
pub(crate) fn dispatch_ocr_staged(
    request: &OcrDispatchRequest,
    cancelled: &dyn Fn() -> bool,
) -> Result<OcrStagedResult, OcrDispatchError> {
    ensure_not_cancelled(cancelled)?;
    let destination = Path::new(&request.output_path);
    // 新输出策略：不能覆盖已存在的文件，包含指向原件的符号链接或硬链接。
    // 预检先失败，发布阶段再次以 no-clobber 保护并发写入。
    ensure_new_output(destination)?;
    let parent = destination.parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    // 与目标位于同一文件系统；TempPath drop 清理普通错误退出留下的临时产物。
    // 关闭初始文件句柄，外部 OCR 工具可在 Windows 上正常写入。
    let staged = tempfile::Builder::new()
        .prefix(".faropdf-ocr-")
        .suffix(".pdf")
        .tempfile_in(parent)
        .map_err(|_| output_failed("无法创建临时 OCR 输出。"))?
        .into_temp_path();
    let mut staged_request = request.clone();
    staged_request.output_path = staged.to_string_lossy().into_owned();
    match request.backend {
        OcrDispatchBackend::RapidOcr => {
            let runtime = request.runtime.clone().ok_or_else(|| OcrDispatchError::ToolMissing {
                tool: "RapidOCR 识别模块".to_string(),
                install_hint: "在扫描与 OCR 面板完成首次模块下载".to_string(),
            })?;
            dispatch_rapid(&staged_request, &runtime, cancelled)?;
        }
        OcrDispatchBackend::PaddleOcr | OcrDispatchBackend::MinerU => {
            dispatch_cloud(&staged_request, cancelled)?;
        }
    }

    ensure_not_cancelled(cancelled)?;

    // HTTP 200/进程退出 0 并不等于生成有效 PDF；JSON 错误页、空文件或损坏的
    // 文档不得公开为新 PDF，也不能让任务队列误报完成。
    let document = lopdf::Document::load(&staged)
        .map_err(|_| OcrDispatchError::ResponseDecodeFailed("OCR 未生成可解析的 PDF。".into()))?;
    let total_pages = document.get_pages().len() as u32;
    if total_pages == 0 {
        return Err(OcrDispatchError::ResponseDecodeFailed("OCR 输出 PDF 无页面。".into()));
    }
    let output_size_bytes = fs::metadata(&staged)
        .map_err(|_| output_failed("无法读取临时 OCR 输出。"))?.len();
    ensure_not_cancelled(cancelled)?;
    Ok(OcrStagedResult {
        temporary: staged,
        destination: destination.to_path_buf(),
        result: OcrDispatchResult { total_pages, output_size_bytes },
    })
}

/// Last 600 characters of a tool's diagnostics, without logging full paths or secrets.
fn stderr_tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes).trim().to_string();
    let length = text.chars().count();
    if length > 600 { text.chars().skip(length - 600).collect() } else { text }
}

fn output_failed(message: &str) -> OcrDispatchError {
    OcrDispatchError::ResponseDecodeFailed(message.to_string())
}

fn ensure_new_output(destination: &Path) -> Result<(), OcrDispatchError> {
    match fs::symlink_metadata(destination) {
        Ok(_) => Err(output_failed("输出 PDF 已存在，请选择新的输出路径。")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(output_failed("无法检查 OCR 输出路径。")),
    }
}

/// Built-in RapidOCR runtime: `python -m faropdf_ocr run` with the embedded package on PYTHONPATH.
fn dispatch_rapid(
    request: &OcrDispatchRequest,
    runtime: &OcrRuntimePaths,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), OcrDispatchError> {
    // Keep the JSON report out of the user's output directory and remove it
    // automatically on every return path, including success and cancellation.
    let report_dir = tempfile::Builder::new()
        .prefix("faropdf-ocr-report-")
        .tempdir()
        .map_err(|_| output_failed("无法创建 OCR 报告临时目录。"))?;
    let report_path = report_dir.path().join("report.json");
    let mut command = build_rapid_command(runtime, request, Path::new(&request.output_path), &report_path);
    configure_cancellable_command(&mut command);
    ensure_not_cancelled(cancelled)?;
    let output = match command.spawn() {
        Ok(child) => wait_cancellable_child(child, cancelled)?,
        Err(error) => return Err(OcrDispatchError::SpawnFailed {
            command: runtime.python.to_string_lossy().into_owned(),
            message: error.to_string(),
        }),
    };
    if output.status.success() {
        return Ok(());
    }
    let report = std::fs::read_to_string(&report_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    let error_text = report
        .as_ref()
        .and_then(|value| value.get("error"))
        .and_then(|value| value.as_str())
        .map(|text| text.to_string())
        .unwrap_or_else(|| stderr_tail(&output.stderr));
    match output.status.code() {
        Some(3) => Err(OcrDispatchError::ToolMissing {
            tool: "RapidOCR 识别模块".to_string(),
            install_hint: "在扫描与 OCR 面板完成首次模块下载".to_string(),
        }),
        Some(2) => Err(OcrDispatchError::ProcessFailed { exit_code: Some(2), message: if error_text.is_empty() { "页码范围无效。".into() } else { error_text } }),
        _ => Err(OcrDispatchError::ProcessFailed {
            exit_code: output.status.code(),
            message: if error_text.is_empty() { "识别模块未能完成识别。".into() } else { error_text },
        }),
    }
}

fn build_rapid_command(
    runtime: &OcrRuntimePaths,
    request: &OcrDispatchRequest,
    output: &Path,
    report: &Path,
) -> Command {
    let mut command = Command::new(&runtime.python);
    command
        .args(["-m", crate::ocr_runtime::RUNTIME_PACKAGE_DIR, "run"])
        .arg("--input").arg(&request.input_path)
        .arg("--output").arg(output)
        .arg("--model-dir").arg(&runtime.model_dir)
        .arg("--report").arg(report)
        .current_dir(&runtime.package_parent)
        .env("PYTHONPATH", python_path_env(&runtime.site_dir));
    if let Some(range) = request.page_range.as_deref().map(str::trim).filter(|range| !range.is_empty()) {
        command.arg("--pages").arg(range);
    }
    command
}

/// Escape a value for a double-quoted curl config (`-K`) string.
fn curl_config_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Escape a value inside the quoted parts of a curl `-F` form specification,
/// so `;`, `"` or `\\` in a file path cannot be parsed as form parameters
/// (for example a path containing `;type=text/html`).
fn curl_form_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Build the cloud OCR curl invocation. The Authorization header and the
/// multipart file field travel in a config document fed via stdin (`-K -`),
/// never in argv, so the API key is not visible in the process list and a
/// crafted input path cannot inject extra form parameters.
fn build_cloud_command(
    request: &OcrDispatchRequest,
    url: &str,
    api_key: &str,
) -> Result<(Command, String), OcrDispatchError> {
    if api_key.contains(['\r', '\n']) {
        return Err(OcrDispatchError::CredentialMissing(
            "API 凭证包含非法换行字符。".to_string(),
        ));
    }
    let file_name = Path::new(&request.input_path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "document.pdf".to_string())
        .replace(['\r', '\n'], "_");
    let form = format!(
        "file=@\"{}\";filename=\"{}\"",
        curl_form_escape(&request.input_path),
        curl_form_escape(&file_name)
    );
    let config = format!(
        "header = \"Authorization: Bearer {}\"\nform = \"{}\"\n",
        curl_config_escape(api_key),
        curl_config_escape(&form)
    );
    let mut command = Command::new("curl");
    command
        .arg("--silent")
        .arg("--show-error")
        .arg("--fail-with-body")
        .arg("--max-time")
        .arg("600")
        .arg("-X")
        .arg("POST")
        .arg("-K")
        .arg("-")
        .arg(url)
        .arg("-o")
        .arg(&request.output_path);
    Ok((command, config))
}

fn dispatch_cloud(request: &OcrDispatchRequest, cancelled: &dyn Fn() -> bool) -> Result<(), OcrDispatchError> {
    let endpoint = request
        .endpoint
        .as_ref()
        .ok_or_else(|| OcrDispatchError::CredentialMissing("缺少 endpoint。".to_string()))?;
    let api_key = request
        .api_key
        .as_ref()
        .ok_or_else(|| OcrDispatchError::CredentialMissing("缺少 API 凭证。".to_string()))?;
    if api_key.trim().is_empty() {
        return Err(OcrDispatchError::CredentialMissing(
            "API 凭证为空字符串。".to_string(),
        ));
    }

    let url = build_endpoint_url(endpoint, request.backend.as_str())?;
    let (mut command, curl_config) = build_cloud_command(request, &url, api_key)?;
    configure_cancellable_command(&mut command);
    // configure_cancellable_command 把 stdin 设为 null；云端请求改走管道，
    // 把含凭证的 curl 配置经 stdin 传入，凭证不进进程参数（同机进程列表不可见）。
    command.stdin(std::process::Stdio::piped());
    ensure_not_cancelled(cancelled)?;

    let spawn_result = command.spawn().and_then(|mut child| {
        // 配置只有两行，远小于管道缓冲，写入不会阻塞等待 curl 读取。
        match child.stdin.take() {
            Some(mut stdin) => stdin.write_all(curl_config.as_bytes()).map(|_| child),
            None => Ok(child),
        }
    });
    let output = match spawn_result {
        Ok(child) => wait_cancellable_child(child, cancelled)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(OcrDispatchError::ToolMissing {
                tool: "curl".to_string(),
                install_hint: "安装 curl 后重试".to_string(),
            });
        }
        Err(error) => {
            return Err(OcrDispatchError::NetworkFailed {
                endpoint: url,
                message: error.to_string(),
            });
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(OcrDispatchError::ProcessFailed {
            exit_code: output.status.code(),
            message: if stderr.is_empty() {
                "未知错误。".to_string()
            } else {
                stderr
            },
        });
    }

    Ok(())
}

// Stage in a private sibling directory, then publish with a no-replace hard link.
/// Shared with scan preprocessing so a cleaned PDF never replaces an existing file.
pub(crate) struct StagedOutput { dir: PathBuf, pub(crate) file: PathBuf }

impl StagedOutput {
    pub(crate) fn new(output: &Path) -> Result<Self, OcrDispatchError> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let parent = output.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        for _ in 0..100 {
            let name = format!(".faropdf-ocr-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
            let dir = parent.join(name);
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&dir) {
                Ok(()) => return Ok(Self { file: dir.join("output.pdf"), dir }),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return Err(OcrDispatchError::ProcessFailed { exit_code: None, message: "无法创建 OCR 临时目录。".into() }),
            }
        }
        Err(OcrDispatchError::ProcessFailed { exit_code: None, message: "无法创建 OCR 临时目录。".into() })
    }

    pub(crate) fn publish(&self, output: &Path) -> Result<(), OcrDispatchError> {
        std::fs::hard_link(&self.file, output).map_err(|_| OcrDispatchError::ProcessFailed {
            exit_code: None, message: "无法安全保存：输出文件已存在或目标位置不支持安全另存。".into(),
        })
    }
}

impl Drop for StagedOutput {
    fn drop(&mut self) {
        // Private 0700 directory owned by this job; also removes bridge/report helpers.
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn build_endpoint_url(endpoint: &str, backend: &str) -> Result<String, OcrDispatchError> {
    let trimmed = endpoint.trim_end_matches('/');
    let path = match backend {
        "paddleocr" => "/ocr/pdf",
        "mineru" => "/mineru/ocr",
        _ => "/ocr/pdf",
    };
    Ok(format!("{trimmed}{path}"))
}

/// 历史测试计数器；真实取消由 ocr_process 进程句柄与任务队列负责。
#[derive(Debug, Default)]
#[allow(dead_code)]
pub struct OcrRunningProcesses {
    counter: AtomicU32,
}

#[allow(dead_code)]
impl OcrRunningProcesses {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn allocate(&self) -> u32 {
        self.counter.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn running(&self) -> u32 {
        self.counter.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 使用真实 curl 和本机 HTTP fixture；绝不调用真实 OCR provider 或上传用户文档。
    fn cloud_fixture(status: &str, body: &[u8]) -> (String, std::thread::JoinHandle<()>, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::time::Duration;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let body = body.to_vec();
        let status = status.to_string();
        let (capture_tx, capture_rx) = std::sync::mpsc::channel::<String>();
        let thread = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(connection) => break connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(std::time::Instant::now() < deadline, "curl never reached test server");
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("test listener failed: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            let header_end = loop {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "incomplete HTTP request");
                request.extend_from_slice(&chunk[..count]);
                if let Some(index) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&request[..header_end]).to_ascii_lowercase();
            assert!(headers.starts_with("post /ocr/pdf "));
            let content_length = headers.lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .unwrap().trim().parse::<usize>().unwrap();
            if headers.contains("expect: 100-continue") {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").unwrap();
            }
            while request.len() < header_end + content_length {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "incomplete HTTP request body");
                request.extend_from_slice(&chunk[..count]);
            }
            let _ = capture_tx.send(String::from_utf8_lossy(&request).into_owned());
            write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            stream.write_all(&body).unwrap();
        });
        (endpoint, thread, capture_rx)
    }

    fn cloud_request(input: &Path, output: &Path, endpoint: String) -> OcrDispatchRequest {
        OcrDispatchRequest {
            backend: OcrDispatchBackend::PaddleOcr,
            input_path: input.to_string_lossy().to_string(),
            output_path: output.to_string_lossy().to_string(),
            page_range: None,
            endpoint: Some(endpoint),
            api_key: Some("mock-value".into()),
            runtime: None,
        }
    }

    const SAMPLE_PDF: &[u8] = include_bytes!("../../tests/fixtures/expert/reference.pdf");

    #[test]
    fn cloud_success_publishes_real_pdf_and_page_count() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        let (endpoint, server, _capture) = cloud_fixture("200 OK", SAMPLE_PDF);
        let result = dispatch_ocr(&cloud_request(&input, &output, endpoint)).unwrap();
        server.join().unwrap();
        assert_eq!(fs::read(output).unwrap(), SAMPLE_PDF);
        assert_eq!(fs::read(input).unwrap(), SAMPLE_PDF);
        assert_eq!(result.total_pages, 5);
        assert_eq!(result.output_size_bytes, SAMPLE_PDF.len() as u64);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn cloud_error_or_invalid_response_never_leaves_output() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        for (status, body) in [("200 OK", b"{\"error\":true}".as_slice()), ("500 Error", b"error".as_slice()), ("200 OK", b"".as_slice())] {
            let (endpoint, server, _capture) = cloud_fixture(status, body);
            let result = dispatch_ocr(&cloud_request(&input, &output, endpoint));
            server.join().unwrap();
            assert!(result.is_err());
            assert!(!output.exists());
            assert_eq!(fs::read(&input).unwrap(), SAMPLE_PDF);
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn refuses_existing_output_and_aliases_without_dispatching() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        fs::write(&output, b"existing").unwrap();
        let endpoint = "http://127.0.0.1:1".to_string();
        assert!(dispatch_ocr(&cloud_request(&input, &output, endpoint.clone())).is_err());
        assert_eq!(fs::read(&output).unwrap(), b"existing");
        let alias = dir.path().join("source-alias.pdf");
        fs::hard_link(&input, &alias).unwrap();
        assert!(dispatch_ocr(&cloud_request(&input, &alias, endpoint.clone())).is_err());
        #[cfg(unix)]
        {
            let link = dir.path().join("source-link.pdf");
            std::os::unix::fs::symlink(&input, &link).unwrap();
            assert!(dispatch_ocr(&cloud_request(&input, &link, endpoint)).is_err());
        }
        assert_eq!(fs::read(&input).unwrap(), SAMPLE_PDF);
    }

    #[test]
    fn rapid_command_uses_embedded_runtime_models_and_never_credentials() {
        use super::{build_rapid_command, OcrDispatchBackend, OcrDispatchRequest};
        use crate::ocr_runtime::OcrRuntimePaths;
        let runtime = OcrRuntimePaths {
            python: PathBuf::from("/opt/python3"),
            model_dir: PathBuf::from("/data/ocr/models"),
            package_parent: PathBuf::from("/data/ocr/package"),
            site_dir: PathBuf::from("/data/ocr/python"),
        };
        let request = OcrDispatchRequest {
            backend: OcrDispatchBackend::RapidOcr,
            input_path: "/tmp/in.pdf".into(),
            output_path: "/tmp/staged/out.pdf".into(),
            page_range: Some("1,3-5".into()),
            endpoint: Some("https://ocr.example.test".into()),
            api_key: Some("secret-token".into()),
            runtime: Some(runtime.clone()),
        };
        let command = build_rapid_command(&runtime, &request, Path::new("/tmp/staged/out.pdf"), Path::new("/tmp/staged/report.json"));
        let args: Vec<String> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(
            args,
            vec![
                "-m", "faropdf_ocr", "run", "--input", "/tmp/in.pdf", "--output", "/tmp/staged/out.pdf",
                "--model-dir", "/data/ocr/models", "--report", "/tmp/staged/report.json", "--pages", "1,3-5",
            ]
        );
        assert!(!args.iter().any(|arg| arg.contains("secret-token")));
        let envs: Vec<(String, String)> = command.get_envs().map(|(key, value)| (key.to_string_lossy().into_owned(), value.map(|value| value.to_string_lossy().into_owned()).unwrap_or_default())).collect();
        assert!(envs.iter().any(|(key, value)| key == "PYTHONPATH" && value.starts_with("/data/ocr/python")));
        assert_eq!(command.get_current_dir(), Some(Path::new("/data/ocr/package")));
    }

    #[test]
    fn cloud_command_keeps_api_key_and_form_out_of_argv() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("a;type=text/html.pdf");
        let output = dir.path().join("result.pdf");
        let mut request = cloud_request(&input, &output, "https://ocr.example.test".into());
        request.api_key = Some("sec\"ret\\key".into());
        let (command, config) = build_cloud_command(&request, "https://ocr.example.test/ocr/pdf", request.api_key.as_deref().unwrap()).unwrap();
        let args: Vec<String> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert!(!args.iter().any(|arg| arg.contains("sec")), "argv 不得含 API key: {args:?}");
        assert!(!args.iter().any(|arg| arg.contains("Authorization")), "argv 不得含 Authorization 头: {args:?}");
        assert!(!args.iter().any(|arg| arg.contains("file=@")), "argv 不得含表单文件字段: {args:?}");
        assert!(args.windows(2).any(|pair| pair == ["-K", "-"]), "应以 -K - 读 stdin 配置: {args:?}");
        // 配置内 key 与路径均经转义，;type= 只能是路径的一部分
        assert!(config.contains("Authorization: Bearer sec\\\"ret\\\\key"), "config key 转义异常: {config}");
        assert!(config.contains("a;type=text/html.pdf"), "config 应含完整输入路径: {config}");
        // 换行 key 拒绝，防止 header 注入
        assert!(build_cloud_command(&request, "https://ocr.example.test/ocr/pdf", "bad\nkey").is_err());
    }

    #[test]
    fn cloud_upload_with_semicolon_path_does_not_inject_form_parameters() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("a;type=text");
        fs::create_dir_all(&nested).unwrap();
        let input = nested.join("html.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        let (endpoint, server, capture) = cloud_fixture("200 OK", SAMPLE_PDF);
        let mut request = cloud_request(&input, &output, endpoint);
        request.api_key = Some("sec\"ret\\key".into());
        let result = dispatch_ocr(&request).unwrap();
        server.join().unwrap();
        assert_eq!(result.total_pages, 5);
        let captured = capture.recv().unwrap();
        let lower = captured.to_ascii_lowercase();
        assert!(lower.contains("authorization: bearer sec\"ret\\key"), "服务端应收到完整 key: {captured}");
        assert!(captured.contains("filename=\"html.pdf\""), "文件名应为 basename: {captured}");
        assert!(!lower.contains("content-type: text/html"), ";type= 不得注入为表单参数: {captured}");
        assert!(lower.contains("content-type: application/pdf"), "应按 .pdf 推断类型: {captured}");
    }

    #[test]
    fn legacy_backend_strings_map_to_the_built_in_runtime() {
        assert_eq!(OcrDispatchBackend::from_str("local-ocrmypdf"), Some(OcrDispatchBackend::RapidOcr));
        assert_eq!(OcrDispatchBackend::from_str("legal-skills"), Some(OcrDispatchBackend::RapidOcr));
        assert_eq!(OcrDispatchBackend::RapidOcr.as_str(), "rapidocr");
        assert_eq!(OcrDispatchBackend::from_str("ocrmypdf"), None);
    }

    #[test]
    fn staged_output_never_replaces_existing_file_or_alias() {
        use super::StagedOutput;
        use std::fs;
        let dir = std::env::temp_dir().join(format!("faropdf-ocr-publish-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let original = dir.join("original.pdf");
        let alias = dir.join("alias.pdf");
        fs::write(&original, b"original").unwrap();
        fs::hard_link(&original, &alias).unwrap();
        let staged = StagedOutput::new(&alias).unwrap();
        fs::write(&staged.file, b"result").unwrap();
        assert!(staged.publish(&alias).is_err());
        assert_eq!(fs::read(&original).unwrap(), b"original");
        let output = dir.join("new.pdf");
        staged.publish(&output).unwrap();
        assert_eq!(fs::read(&output).unwrap(), b"result");
        drop(staged);
        fs::remove_file(output).unwrap();
        fs::remove_file(alias).unwrap();
        fs::remove_file(original).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn audit_cancel_before_dispatch_does_not_create_output() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        let request = cloud_request(&input, &output, "http://127.0.0.1:1".into());
        assert!(matches!(dispatch_ocr_staged(&request, &|| true), Err(OcrDispatchError::Cancelled)));
        assert!(!output.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn parses_known_backend_strings() {
        assert_eq!(
            OcrDispatchBackend::from_str("rapidocr"),
            Some(OcrDispatchBackend::RapidOcr)
        );
        assert_eq!(
            OcrDispatchBackend::from_str("paddleocr"),
            Some(OcrDispatchBackend::PaddleOcr)
        );
        assert_eq!(OcrDispatchBackend::from_str("unknown"), None);
    }

    #[test]
    fn builds_endpoint_with_provider_path() {
        let url = build_endpoint_url("https://ocr.example.test/v1/", "paddleocr").unwrap();
        assert_eq!(url, "https://ocr.example.test/v1/ocr/pdf");
    }

    #[test]
    fn counter_allocates_unique_ids() {
        let counter = OcrRunningProcesses::new();
        let a = counter.allocate();
        let b = counter.allocate();
        assert_ne!(a, b);
        assert_eq!(counter.running(), 2);
    }
    // ISS-NEW-M M5：OcrDispatchError 各失败/取消变体的 short_message 文案覆盖。
    // 纯构造 + 字符串断言，不依赖真实工具，CI 无工具环境稳定通过。
    #[test]
    fn short_message_for_tool_missing_includes_tool_and_hint() {
        let err = OcrDispatchError::ToolMissing {
            tool: "RapidOCR 识别模块".to_string(),
            install_hint: "在 OCR 面板完成首次下载".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("RapidOCR 识别模块"), "应包含工具名: {msg}");
        assert!(msg.contains("在 OCR 面板完成首次下载"), "应包含安装提示: {msg}");
        assert!(msg.starts_with("未检测到 RapidOCR 识别模块"), "开头应为检测提示: {msg}");
    }

    #[test]
    fn short_message_for_spawn_failed_includes_command_and_message() {
        let err = OcrDispatchError::SpawnFailed {
            command: "python".to_string(),
            message: "Permission denied".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("python"), "应包含命令名: {msg}");
        assert!(msg.contains("Permission denied"), "应包含底层 message: {msg}");
        assert!(msg.starts_with("启动 python 失败"), "开头应为启动失败提示: {msg}");
    }

    #[test]
    fn short_message_for_wait_failed_includes_message() {
        let err = OcrDispatchError::WaitFailed {
            message: "子进程意外退出".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("等待 OCR 子进程失败"), "应包含等待失败提示: {msg}");
        assert!(msg.contains("子进程意外退出"), "应包含 message: {msg}");
    }

    #[test]
    fn short_message_for_process_failed_ignores_exit_code_uses_message() {
        let err = OcrDispatchError::ProcessFailed {
            exit_code: Some(2),
            message: "tesseract 失败".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("OCR 进程失败"), "应包含进程失败提示: {msg}");
        assert!(msg.contains("tesseract 失败"), "应包含 message: {msg}");
        // exit_code 不进入 short_message（已脱敏，避免泄露内部细节）
        assert!(!msg.contains("2"), "exit_code 不应进入文案: {msg}");
    }

    #[test]
    fn short_message_for_network_failed_includes_endpoint_and_message() {
        let err = OcrDispatchError::NetworkFailed {
            endpoint: "https://ocr.example.test/ocr/pdf".to_string(),
            message: "连接超时".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("ocr.example.test"), "应包含 endpoint: {msg}");
        assert!(msg.contains("连接超时"), "应包含 message: {msg}");
        assert!(msg.contains("OCR 网络请求失败"), "应包含网络失败提示: {msg}");
    }

    #[test]
    fn short_message_for_credential_missing_includes_reason() {
        let err = OcrDispatchError::CredentialMissing("缺少 endpoint 配置".to_string());
        let msg = err.short_message();
        assert!(msg.contains("OCR 凭证不可用"), "应包含凭证不可用提示: {msg}");
        assert!(msg.contains("缺少 endpoint 配置"), "应包含 reason: {msg}");
    }

    #[test]
    fn short_message_for_response_decode_failed_includes_message() {
        let err = OcrDispatchError::ResponseDecodeFailed("云端未生成有效 PDF".to_string());
        let msg = err.short_message();
        assert!(msg.contains("OCR 响应解析失败"), "应包含响应解析失败提示: {msg}");
        assert!(msg.contains("云端未生成有效 PDF"), "应包含 message: {msg}");
    }

    #[test]
    fn short_message_is_distinct_across_all_variants() {
        // 8 个变体的 short_message 应各不相同，防止文案回归到同一兜底
        let messages = vec![
            OcrDispatchError::Cancelled.short_message(),
            OcrDispatchError::ToolMissing { tool: "t".into(), install_hint: "h".into() }.short_message(),
            OcrDispatchError::SpawnFailed { command: "c".into(), message: "m".into() }.short_message(),
            OcrDispatchError::WaitFailed { message: "m".into() }.short_message(),
            OcrDispatchError::ProcessFailed { exit_code: None, message: "m".into() }.short_message(),
            OcrDispatchError::NetworkFailed { endpoint: "e".into(), message: "m".into() }.short_message(),
            OcrDispatchError::CredentialMissing("r".into()).short_message(),
            OcrDispatchError::ResponseDecodeFailed("m".into()).short_message(),
        ];
        let unique: std::collections::BTreeSet<&str> = messages.iter().map(|s| s.as_str()).collect();
        assert_eq!(unique.len(), 8, "8 个变体文案应各不相同，实际不同数: {}", unique.len());
    }

}
