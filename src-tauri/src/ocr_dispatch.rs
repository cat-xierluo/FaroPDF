//! OCR provider dispatch — spawns the local `ocrmypdf` subprocess or
//! shells out to `curl` for cloud providers. The dispatch layer keeps
//! process lifecycle and progress reporting in one place so the queue
//! state machine can stay focused on persistence.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU32, Ordering},
};

use crate::ocr_process::{configure_cancellable_command, ensure_not_cancelled, wait_cancellable_child};

/// Embedded bridge that reuses the pdf-processor skill modules for RapidOCR.
const PDF_PROCESSOR_BRIDGE: &str = include_str!("../../scripts/ocr/faropdf_pdf_processor_bridge.py");

/// Where the host found the pdf-processor skill and a Python that can run it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfProcessorPaths {
    pub python: PathBuf,
    pub scripts_dir: PathBuf,
    /// The interpreter imports `rapidocr`; otherwise only the API backends are usable.
    pub rapid_ocr: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OcrDispatchBackend {
    LocalOcrMyPdf,
    LegalSkills,
    PaddleOcr,
    MinerU,
}

impl OcrDispatchBackend {
    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "local-ocrmypdf" => Some(Self::LocalOcrMyPdf),
            "legal-skills" => Some(Self::LegalSkills),
            "paddleocr" => Some(Self::PaddleOcr),
            "mineru" => Some(Self::MinerU),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::LocalOcrMyPdf => "local-ocrmypdf",
            Self::LegalSkills => "legal-skills",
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
    pub language: Option<String>,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub pdf_processor: Option<PdfProcessorPaths>,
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
        OcrDispatchBackend::LocalOcrMyPdf => {
            dispatch_local(&staged_request, cancelled)?;
        }
        OcrDispatchBackend::LegalSkills => {
            // Same policy as pdf-processor `auto`: RapidOCR first, ocrmypdf when unavailable.
            let paths = request.pdf_processor.clone().filter(|paths| paths.rapid_ocr);
            match paths {
                Some(paths) => match dispatch_pdf_processor_rapid(&staged_request, &paths, cancelled) {
                    Err(OcrDispatchError::ToolMissing { .. }) => {
                        eprintln!("RapidOCR 不可用，回退本地 ocrmypdf。");
                        dispatch_local(&staged_request, cancelled)?
                    }
                    other => other?,
                },
                None => dispatch_local(&staged_request, cancelled)?,
            }
        }
        OcrDispatchBackend::PaddleOcr | OcrDispatchBackend::MinerU => {
            match request.pdf_processor.clone() {
                Some(paths) => dispatch_pdf_processor_api(&staged_request, &paths, cancelled)?,
                None => dispatch_cloud(&staged_request, cancelled)?,
            }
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

fn dispatch_local(request: &OcrDispatchRequest, cancelled: &dyn Fn() -> bool) -> Result<(), OcrDispatchError> {
    let language = ocr_language_argument(request.language.as_deref())
        .ok_or_else(|| OcrDispatchError::ProcessFailed { exit_code: None, message: "OCR 识别语言不受支持。".into() })?;
    let tool = "ocrmypdf";
    let mut command = build_local_command(request, language, Path::new(&request.output_path));

    configure_cancellable_command(&mut command);
    ensure_not_cancelled(cancelled)?;

    let output = match command.spawn() {
        Ok(child) => wait_cancellable_child(child, cancelled)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(OcrDispatchError::ToolMissing {
                tool: tool.to_string(),
                install_hint: "通过 brew install ocrmypdf 或 pip install ocrmypdf 安装".to_string(),
            });
        }
        Err(error) => {
            return Err(OcrDispatchError::SpawnFailed {
                command: tool.to_string(),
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
    let mut command = Command::new("curl");
    command.arg("--silent")
        .arg("--show-error")
        .arg("--fail-with-body")
        .arg("--max-time")
        .arg("600")
        .arg("-X")
        .arg("POST")
        .arg("-H")
        .arg(format!("Authorization: Bearer {api_key}"))
        .arg("-F")
        .arg(format!("file=@{}", &request.input_path))
        .arg(&url)
        .arg("-o")
        .arg(&request.output_path);
    configure_cancellable_command(&mut command);
    ensure_not_cancelled(cancelled)?;

    let output = match command.spawn() {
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

fn build_local_command(request: &OcrDispatchRequest, language: &'static str, output: &Path) -> Command {
    let mut command = Command::new("ocrmypdf");
    command.arg("-l").arg(language).arg("--skip-text").arg("--output-type").arg("pdf")
        .arg(&request.input_path).arg(output);
    if let Some(page_range) = request.page_range.as_ref() {
        let trimmed = page_range.trim();
        if !trimmed.is_empty() { command.arg("--pages").arg(trimmed); }
    }
    command
}

/// Exact whitelist: no user-controlled value is ever forwarded as a CLI argument.
pub(crate) fn ocr_language_argument(language: Option<&str>) -> Option<&'static str> {
    match language {
        None | Some("chi_sim+eng") => Some("chi_sim+eng"),
        Some("chi_sim") => Some("chi_sim"),
        Some("chi_tra+eng") => Some("chi_tra+eng"),
        Some("eng") => Some("eng"),
        _ => None,
    }
}

/// Stage in a private sibling directory, then publish with a no-replace hard link.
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

/// RapidOCR through the pdf-processor bridge; the report file survives process exit.
fn dispatch_pdf_processor_rapid(
    request: &OcrDispatchRequest,
    paths: &PdfProcessorPaths,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), OcrDispatchError> {
    let staged = Path::new(&request.output_path);
    let work_dir = StagedOutput::new(staged)?;
    let bridge = work_dir.dir.join("faropdf_pdf_processor_bridge.py");
    let report_path = work_dir.dir.join("report.json");
    std::fs::write(&bridge, PDF_PROCESSOR_BRIDGE)
        .map_err(|_| output_failed("无法写入 OCR 桥接脚本。"))?;
    let mut command = build_pdf_processor_rapid_command(
        &paths.python, &paths.scripts_dir, &bridge, &report_path, request, staged,
    );
    configure_cancellable_command(&mut command);
    ensure_not_cancelled(cancelled)?;
    let output = match command.spawn() {
        Ok(child) => wait_cancellable_child(child, cancelled)?,
        Err(error) => return Err(OcrDispatchError::SpawnFailed {
            command: paths.python.to_string_lossy().into_owned(),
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
            tool: "RapidOCR（PDF Processor）".to_string(),
            install_hint: "安装 rapidocr：pip install rapidocr，并确认 OCR 设置中的 PDF Processor 目录".to_string(),
        }),
        Some(2) => Err(OcrDispatchError::ProcessFailed { exit_code: Some(2), message: if error_text.is_empty() { "页码范围无效。".into() } else { error_text } }),
        _ => Err(OcrDispatchError::ProcessFailed {
            exit_code: output.status.code(),
            message: if error_text.is_empty() { "PDF Processor 未能完成识别。".into() } else { error_text },
        }),
    }
}

fn build_pdf_processor_rapid_command(
    python: &Path,
    scripts_dir: &Path,
    bridge: &Path,
    report: &Path,
    request: &OcrDispatchRequest,
    output: &Path,
) -> Command {
    let mut command = Command::new(python);
    command.arg(bridge)
        .arg("--input").arg(&request.input_path)
        .arg("--output").arg(output)
        .arg("--scripts-dir").arg(scripts_dir)
        .arg("--report").arg(report);
    if let Some(range) = request.page_range.as_deref().map(str::trim).filter(|range| !range.is_empty()) {
        command.arg("--pages").arg(range);
    }
    command
}

/// PaddleOCR / MinerU through the skill's real API clients; credentials travel by env only.
fn dispatch_pdf_processor_api(
    request: &OcrDispatchRequest,
    paths: &PdfProcessorPaths,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), OcrDispatchError> {
    let endpoint = request.endpoint.as_deref().filter(|value| !value.trim().is_empty())
        .ok_or_else(|| OcrDispatchError::CredentialMissing("缺少 endpoint。".to_string()))?;
    let api_key = request.api_key.as_deref().filter(|value| !value.trim().is_empty())
        .ok_or_else(|| OcrDispatchError::CredentialMissing("缺少 API 凭证。".to_string()))?;
    let mut command = build_pdf_processor_api_command(
        &paths.python, &paths.scripts_dir, request, Path::new(&request.output_path),
    );
    match request.backend {
        OcrDispatchBackend::PaddleOcr => {
            command.env("PADDLE_OCR_API_ENDPOINT", endpoint).env("PADDLE_OCR_API_KEY", api_key);
        }
        OcrDispatchBackend::MinerU => {
            command.env("MINERU_API_BASE", endpoint).env("MINERU_API_TOKEN", api_key);
        }
        _ => {}
    }
    configure_cancellable_command(&mut command);
    ensure_not_cancelled(cancelled)?;
    let output = match command.spawn() {
        Ok(child) => wait_cancellable_child(child, cancelled)?,
        Err(error) => return Err(OcrDispatchError::SpawnFailed {
            command: paths.python.to_string_lossy().into_owned(),
            message: error.to_string(),
        }),
    };
    if output.status.success() {
        return Ok(());
    }
    let stderr = stderr_tail(&output.stderr);
    Err(OcrDispatchError::ProcessFailed {
        exit_code: output.status.code(),
        message: if stderr.is_empty() { "云端 OCR 服务未返回可用结果。".into() } else { stderr },
    })
}

fn build_pdf_processor_api_command(
    python: &Path,
    scripts_dir: &Path,
    request: &OcrDispatchRequest,
    output: &Path,
) -> Command {
    let backend = match request.backend {
        OcrDispatchBackend::MinerU => "mineru_api",
        _ => "paddle_api",
    };
    let mut command = Command::new(python);
    command.arg(scripts_dir.join("pdf-ocr.py"))
        .arg("--input").arg(&request.input_path)
        .arg("--output").arg(output)
        .arg("--backend").arg(backend)
        .arg("--no-env-file")
        .arg("--quality-min-searchable-ratio").arg("0")
        .arg("--quiet");
    command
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
    fn cloud_fixture(status: &str, body: &[u8]) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::time::Duration;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let body = body.to_vec();
        let status = status.to_string();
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
            write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            stream.write_all(&body).unwrap();
        });
        (endpoint, thread)
    }

    fn cloud_request(input: &Path, output: &Path, endpoint: String) -> OcrDispatchRequest {
        OcrDispatchRequest {
            backend: OcrDispatchBackend::PaddleOcr,
            input_path: input.to_string_lossy().to_string(),
            output_path: output.to_string_lossy().to_string(),
            page_range: None,
            language: None,
            endpoint: Some(endpoint),
            api_key: Some("mock-value".into()),
            pdf_processor: None,
        }
    }

    const SAMPLE_PDF: &[u8] = include_bytes!("../../tests/fixtures/expert/reference.pdf");

    #[test]
    fn cloud_success_publishes_real_pdf_and_page_count() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        fs::write(&input, SAMPLE_PDF).unwrap();
        let (endpoint, server) = cloud_fixture("200 OK", SAMPLE_PDF);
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
            let (endpoint, server) = cloud_fixture(status, body);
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
    fn pdf_processor_commands_pass_paths_pages_and_credentials_safely() {
        use super::{build_pdf_processor_api_command, build_pdf_processor_rapid_command, PdfProcessorPaths};
        let paths = PdfProcessorPaths { python: PathBuf::from("/opt/python3"), scripts_dir: PathBuf::from("/skills/pdf-processor/scripts"), rapid_ocr: true };
        let mut request = OcrDispatchRequest { backend: OcrDispatchBackend::PaddleOcr, input_path: "/tmp/in.pdf".into(), output_path: "/tmp/staged/out.pdf".into(), page_range: Some("1,3-5".into()), language: None, endpoint: Some("https://ocr.example.test".into()), api_key: Some("secret-token".into()), pdf_processor: Some(paths.clone()) };
        let rapid = build_pdf_processor_rapid_command(&paths.python, &paths.scripts_dir, Path::new("/tmp/staged/bridge.py"), Path::new("/tmp/staged/report.json"), &request, Path::new("/tmp/staged/out.pdf"));
        let rapid_args: Vec<String> = rapid.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(rapid_args, vec!["/tmp/staged/bridge.py", "--input", "/tmp/in.pdf", "--output", "/tmp/staged/out.pdf", "--scripts-dir", "/skills/pdf-processor/scripts", "--report", "/tmp/staged/report.json", "--pages", "1,3-5"]);
        assert!(rapid.get_envs().next().is_none(), "local bridge never receives credentials");

        request.page_range = None;
        let paddle = build_pdf_processor_api_command(&paths.python, &paths.scripts_dir, &request, Path::new("/tmp/staged/out.pdf"));
        let paddle_args: Vec<String> = paddle.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(paddle_args, vec!["/skills/pdf-processor/scripts/pdf-ocr.py", "--input", "/tmp/in.pdf", "--output", "/tmp/staged/out.pdf", "--backend", "paddle_api", "--no-env-file", "--quality-min-searchable-ratio", "0", "--quiet"]);
        assert!(!paddle_args.iter().any(|arg| arg.contains("secret-token")));

        request.backend = OcrDispatchBackend::MinerU;
        let mineru = build_pdf_processor_api_command(&paths.python, &paths.scripts_dir, &request, Path::new("/tmp/staged/out.pdf"));
        assert!(mineru.get_args().any(|arg| arg == "mineru_api"));
    }

    #[test]
    fn language_whitelist_preserves_default_and_rejects_cli_injection() {
        use super::ocr_language_argument;
        assert_eq!(ocr_language_argument(None), Some("chi_sim+eng"));
        for language in ["chi_sim+eng", "chi_sim", "chi_tra+eng", "eng"] {
            assert_eq!(ocr_language_argument(Some(language)), Some(language));
        }
        for language in ["", "eng --force-ocr", "--output-type", "eng+chi_sim"] {
            assert_eq!(ocr_language_argument(Some(language)), None);
        }
    }

    #[test]
    fn selected_language_is_passed_as_one_ocrmypdf_argument() {
        use super::{build_local_command, ocr_language_argument, OcrDispatchBackend, OcrDispatchRequest};
        let request = OcrDispatchRequest { backend: OcrDispatchBackend::LocalOcrMyPdf, input_path: "/tmp/input.pdf".into(), output_path: "/tmp/output.pdf".into(), page_range: None, language: Some("eng".into()), endpoint: None, api_key: None, pdf_processor: None };
        let command = build_local_command(&request, ocr_language_argument(request.language.as_deref()).unwrap(), std::path::Path::new("/tmp/staged.pdf"));
        let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(&args[..2], &["-l", "eng"]);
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
            OcrDispatchBackend::from_str("local-ocrmypdf"),
            Some(OcrDispatchBackend::LocalOcrMyPdf)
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
    // 纯构造 + 字符串断言，不依赖 ocrmypdf/curl 等真实工具，CI 无工具环境稳定通过。
    #[test]
    fn short_message_for_tool_missing_includes_tool_and_hint() {
        let err = OcrDispatchError::ToolMissing {
            tool: "ocrmypdf".to_string(),
            install_hint: "通过 brew 安装".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("ocrmypdf"), "应包含工具名: {msg}");
        assert!(msg.contains("通过 brew 安装"), "应包含安装提示: {msg}");
        assert!(msg.starts_with("未检测到 ocrmypdf"), "开头应为检测提示: {msg}");
    }

    #[test]
    fn short_message_for_spawn_failed_includes_command_and_message() {
        let err = OcrDispatchError::SpawnFailed {
            command: "ocrmypdf".to_string(),
            message: "Permission denied".to_string(),
        };
        let msg = err.short_message();
        assert!(msg.contains("ocrmypdf"), "应包含命令名: {msg}");
        assert!(msg.contains("Permission denied"), "应包含底层 message: {msg}");
        assert!(msg.starts_with("启动 ocrmypdf 失败"), "开头应为启动失败提示: {msg}");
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
