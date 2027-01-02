use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    env,
    fs,
    net::IpAddr,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;
use lopdf::Document;

mod ocr_credentials;
mod ocr_dispatch;
mod native_menu;
mod ocr_process;
#[cfg(test)]
mod ocr_probe;
mod ocr_queue;
mod ocr_runtime;
mod ocr_setup;
mod ocr_text_extract;
mod review_copy;
mod scan_preprocess;
mod update_fallback;
mod util;
mod error;

use ocr_credentials::{read_keychain_secret, resolve_credential_reference, CredentialResolution};
use ocr_dispatch::{dispatch_ocr_staged, OcrDispatchBackend, OcrDispatchError, OcrDispatchRequest};
use ocr_runtime::resolve_runtime;
use ocr_setup::{ocr_setup_cancel, ocr_setup_import_models, ocr_setup_poll, ocr_setup_start, ocr_setup_status, OcrSetupState};
#[cfg(test)]
use ocr_dispatch::dispatch_ocr;
use ocr_queue::{
    current_iso_timestamp, empty_path_summary, redact_path, OcrJobQueue, OcrJobQueueState,
    OcrStoredJob, OcrStoredProgress, OcrStoredQualityCheck, OcrStoredQualitySummary,
};
use error::{AppError, ErrCode};
use ocr_text_extract::{extract_pdf_text, file_size_or_zero, summarize_extracted_pages};
use scan_preprocess::{
    run_scan_preprocess_job, redact_path as scan_preprocess_redact_path, ScanPreprocessJobQueue,
    ScanPreprocessJobQueueState, ScanPreprocessRunRequest, ScanPreprocessStoredJob,
    ScanPreprocessStoredOptions, ScanPreprocessStoredProgress, ScanPreprocessStoredSummary,
};

const SETTINGS_FILE_NAME: &str = "settings.json";
const OCR_JOB_QUEUE_FILE: &str = "ocr-jobs.json";
const SCAN_PREPROCESS_QUEUE_FILE: &str = "scan-preprocess-jobs.json";

#[derive(Clone, Serialize)]
struct NativeMenuCommandPayload<'a> {
    id: &'a str,
}

/// ISS-QA-01：系统 Finder 拖入 PDF 时，Rust 监听 `WindowEvent::DragDrop` 过滤首个 `.pdf`
/// 后 emit 到前端的 payload。前端 `App.tsx` 顶层 `listen("faropdf://file-drop")` 消费。
#[derive(Clone, Serialize)]
struct FileDropPayload {
    paths: Vec<String>,
}

#[derive(Debug)]
struct NativePdfFileResponse {
    bytes: Vec<u8>,
    name: String,
    path: String,
    read_elapsed: Option<std::time::Duration>,
}

// Same compact JSON body as Tauri 2.11.2's blanket Serialize -> IpcResponse.
// Measure the actual string returned to IPC once, not a second serialization.
impl tauri::ipc::IpcResponse for NativePdfFileResponse {
    fn body(self) -> tauri::Result<tauri::ipc::InvokeResponseBody> {
        #[derive(Serialize)]
        struct Payload<'a> {
            bytes: &'a [u8],
            name: &'a str,
            path: &'a str,
        }
        let started = self.read_elapsed.map(|_| Instant::now());
        let json = serde_json::to_string(&Payload {
            bytes: &self.bytes,
            name: &self.name,
            path: &self.path,
        })?;
        if let (Some(read_elapsed), Some(started)) = (self.read_elapsed, started) {
            // Only an explicit diagnostic session enables this. No names, paths,
            // bytes, request identity or document contents reach stderr.
            eprintln!(
                r#"[FaroPDF] reader-open-perf-rust {{"readMs":{:.3},"serializeMs":{:.3},"sourceBytes":{},"ipcJsonBytes":{}}}"#,
                read_elapsed.as_secs_f64() * 1000.0,
                started.elapsed().as_secs_f64() * 1000.0,
                self.bytes.len(),
                json.len(),
            );
        }
        Ok(json.into())
    }
}

/// Create an independent FaroPDF window with its own tabs and reading state.
/// Shared preferences are re-read live; the main window's appearance is reused.
fn create_faropdf_window(app_handle: AppHandle) -> tauri::Result<String> {
    static NEXT_WINDOW: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let sequence = NEXT_WINDOW.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = format!("faropdf-window-{millis}-{sequence}");

    let builder = WebviewWindowBuilder::new(&app_handle, &label, WebviewUrl::default())
        .title("FaroPDF")
        .inner_size(1280.0, 820.0)
        .min_inner_size(960.0, 640.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 18.0));
    builder.build()?;
    Ok(label)
}

/// Menu commands belong to the window in front; fall back to main for global shortcuts.
fn focused_window(app_handle: &AppHandle) -> Option<WebviewWindow> {
    app_handle
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| app_handle.get_webview_window("main"))
        .or_else(|| app_handle.webview_windows().into_values().next())
}

#[tauri::command]
fn store_ocr_provider_key(provider_id: String, secret: String) -> Result<String, String> {
    ocr_credentials::store_provider_credential(&provider_id, &secret)
}

#[tauri::command]
fn read_app_settings(app_handle: AppHandle) -> Result<Option<Value>, String> {
    let settings_path = settings_file_path(&app_handle)?;
    if !settings_path.exists() {
        return Ok(None);
    }

    let contents =
        fs::read_to_string(&settings_path).map_err(|_| "无法读取应用设置文件。".to_string())?;
    let settings = serde_json::from_str::<Value>(&contents)
        .map_err(|_| "应用设置文件格式无效。".to_string())?;

    Ok(Some(sanitize_settings_value(settings)))
}

#[tauri::command]
fn read_pdf_file_from_path(path: String) -> Result<NativePdfFileResponse, AppError> {
    let trimmed_path = path.trim();
    if trimmed_path.is_empty() {
        return Err(AppError::new(ErrCode::InvalidInput, "未选择 PDF 文件。"));
    }

    let input_path = PathBuf::from(trimmed_path);
    let is_pdf = input_path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err(AppError::new(ErrCode::InvalidInput, "请选择 PDF 文件。"));
    }

    // ISS-NEW-M M5：用 From<io::Error> 自动把 io::ErrorKind 映射到 ErrCode
    //（NotFound→FileNotFound，PermissionDenied→PermissionDenied，其他→IoError），
    // 替换原来 map_err(|_| ...) 把所有 IO 错误混为「无法读取」的混淆。
    // 路径脱敏进 context，不泄露完整路径给前端。
    let read_started = (env::var_os("FAROPDF_OPEN_PERF").as_deref() == Some(std::ffi::OsStr::new("1"))).then(Instant::now);
    let bytes = fs::read(&input_path).map_err(|e| {
        AppError::from(e).with_context("path", redact_path_for_error(&input_path))
    })?;
    let read_elapsed = read_started.map(|started| started.elapsed());
    let name = input_path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("document.pdf")
        .to_string();
    let resolved_path = input_path
        .canonicalize()
        .unwrap_or(input_path)
        .to_string_lossy()
        .to_string();

    Ok(NativePdfFileResponse {
        bytes,
        name,
        path: resolved_path,
        read_elapsed,
    })
}

#[tauri::command]
fn write_app_settings(app_handle: AppHandle, webview: WebviewWindow, settings: Value) -> Result<Value, String> {
    // Validate before persisting; an invalid custom mirror must not silently become the official source.
    ocr_setup::checked_model_download_prefix(settings.get("ocrModelDownloadPrefix"))?;
    let sanitized_settings = sanitize_settings_value(settings);
    let settings_path = settings_file_path(&app_handle)?;
    let settings_dir = settings_path
        .parent()
        .ok_or_else(|| "无法定位应用设置目录。".to_string())?;

    fs::create_dir_all(settings_dir).map_err(|_| "无法创建应用设置目录。".to_string())?;
    let contents = serde_json::to_string_pretty(&sanitized_settings)
        .map_err(|_| "无法序列化应用设置。".to_string())?;
    fs::write(&settings_path, contents).map_err(|_| "无法写入应用设置文件。".to_string())?;

    // Other windows keep their own tabs and drafts but share preferences and recent files.
    let writer = webview.label().to_string();
    let _ = app_handle.emit_filter("faropdf://settings-changed", (), |target| match target {
        tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::Window { label } => label != &writer,
        _ => false,
    });

    Ok(sanitized_settings)
}

#[tauri::command]
fn start_scan_preprocess_job(
    request: ScanPreprocessCommandRequest,
    state: State<'_, ScanPreprocessJobQueueState>,
) -> Result<ScanPreprocessCommandJob, String> {
    validate_scan_preprocess_request(&request)?;

    let input_path = PathBuf::from(request.input_path.trim());
    let output_path = resolve_scan_preprocess_output_path(
        input_path,
        request
            .output_path
            .as_ref()
            .map(|path| PathBuf::from(path.trim())),
    )?;
    let output_path_string = output_path.to_string_lossy().to_string();
    let now = current_iso_timestamp();
    let job_id = format!("scan-preprocess-{now}");

    let stored_options = stored_options_from_command(&request.options);
    let stored = ScanPreprocessStoredJob {
        id: job_id.clone(),
        input_path: request.input_path.trim().to_string(),
        input_path_summary: scan_preprocess_redact_path(&request.input_path),
        output_path: output_path_string.clone(),
        output_path_summary: scan_preprocess_redact_path(&output_path_string),
        page_range: request.page_range.clone(),
        options: stored_options,
        status: "running".to_string(),
        progress: ScanPreprocessStoredProgress {
            stage: "validating".to_string(),
            completed_pages: 0,
            total_pages: 0,
            message: Some("正在准备扫描预处理任务…".to_string()),
        },
        summary: None,
        error_message: None,
        created_at: now.clone(),
        updated_at: now.clone(),
        started_at: Some(now.clone()),
        completed_at: None,
    };
    state
        .inner()
        .0
        .lock()
        .expect("scan preprocess job queue mutex poisoned")
        .upsert(stored.clone())
        .map_err(|error| format!("无法持久化扫描预处理任务：{error}"))?;

    let queue_state = state.inner().clone();
    let run_request = ScanPreprocessRunRequest {
        job_id: job_id.clone(),
        input_path: stored.input_path.clone(),
        output_path: stored.output_path.clone(),
        page_range: stored.page_range.clone(),
        options: stored.options.clone(),
    };
    tauri::async_runtime::spawn(async move {
        let queue = queue_state.0.clone();
        if let Err(error) = run_scan_preprocess_job(queue, run_request) {
            // runner 自身已经把 status=failed 持久化；此处仅记录日志。
            eprintln!("[scan-preprocess] job {job_id} failed: {error}");
        }
    });

    Ok(scan_stored_to_command_job(&stored))
}

#[tauri::command]
fn list_scan_preprocess_jobs(
    state: State<'_, ScanPreprocessJobQueueState>,
) -> Result<Vec<ScanPreprocessCommandJob>, String> {
    let jobs = state
        .inner()
        .0
        .lock()
        .expect("scan preprocess job queue mutex poisoned")
        .list();
    Ok(jobs
        .into_iter()
        .map(|stored| scan_stored_to_command_job(&stored))
        .collect())
}

#[tauri::command]
fn poll_scan_preprocess_job(
    job_id: String,
    state: State<'_, ScanPreprocessJobQueueState>,
) -> Result<Option<ScanPreprocessCommandJob>, String> {
    let job = state
        .inner()
        .0
        .lock()
        .expect("scan preprocess job queue mutex poisoned")
        .get(&job_id);
    Ok(job.map(|stored| scan_stored_to_command_job(&stored)))
}

#[tauri::command]
fn cancel_scan_preprocess_job(
    job_id: String,
    state: State<'_, ScanPreprocessJobQueueState>,
) -> Result<Option<ScanPreprocessCommandJob>, String> {
    let cancelled = state
        .inner()
        .0
        .lock()
        .expect("scan preprocess job queue mutex poisoned")
        .cancel(&job_id)
        .map_err(|error| format!("无法取消扫描预处理任务：{error}"))?;
    Ok(cancelled.map(|stored| scan_stored_to_command_job(&stored)))
}

fn scan_stored_to_command_job(stored: &ScanPreprocessStoredJob) -> ScanPreprocessCommandJob {
    ScanPreprocessCommandJob {
        id: stored.id.clone(),
        input_path: stored.input_path.clone(),
        output_path: stored.output_path.clone(),
        page_range: stored.page_range.clone(),
        status: stored.status.clone(),
        options: command_options_from_stored(&stored.options),
        progress: ScanPreprocessCommandProgress {
            stage: stored.progress.stage.clone(),
            completed_pages: stored.progress.completed_pages,
            total_pages: stored.progress.total_pages,
            message: stored.progress.message.clone(),
        },
        summary: stored
            .summary
            .clone()
            .map(stored_summary_to_command_summary)
            .unwrap_or_else(default_command_summary),
        error_message: stored.error_message.clone(),
        created_at: stored.created_at.clone(),
        updated_at: stored.updated_at.clone(),
        started_at: stored.started_at.clone(),
        completed_at: stored.completed_at.clone(),
    }
}

fn stored_options_from_command(options: &ScanPreprocessCommandOptions) -> ScanPreprocessStoredOptions {
    ScanPreprocessStoredOptions {
        enhance_scans: options.enhance_scans,
        detect_orientation: options.detect_orientation,
        deskew: options.deskew,
        split_pages: options.split_pages,
        crop_pages: options.crop_pages,
        trim_blank_edges: options.trim_blank_edges,
        output_mode: options.output_mode.clone(),
        dpi: options.dpi as u32,
        jpeg_quality: options.jpeg_quality as u32,
        skew_threshold_degrees: options.skew_threshold_degrees,
        rotation_confidence: options.rotation_confidence,
        max_deskew_degrees: options.max_deskew_degrees,
        blank_edge_margin_px: options.blank_edge_margin_px as u32,
        blank_edge_threshold: options.blank_edge_threshold as u32,
        parallel_jobs: options.parallel_jobs as u32,
        chunk_pages: options.chunk_pages as u32,
        preserve_original_page_size: options.preserve_original_page_size,
    }
}

fn command_options_from_stored(options: &ScanPreprocessStoredOptions) -> ScanPreprocessCommandOptions {
    ScanPreprocessCommandOptions {
        enhance_scans: options.enhance_scans,
        detect_orientation: options.detect_orientation,
        deskew: options.deskew,
        split_pages: options.split_pages,
        crop_pages: options.crop_pages,
        trim_blank_edges: options.trim_blank_edges,
        output_mode: options.output_mode.clone(),
        dpi: options.dpi.min(u16::MAX as u32) as u16,
        jpeg_quality: options.jpeg_quality.min(u8::MAX as u32) as u8,
        skew_threshold_degrees: options.skew_threshold_degrees,
        rotation_confidence: options.rotation_confidence,
        max_deskew_degrees: options.max_deskew_degrees,
        blank_edge_margin_px: options.blank_edge_margin_px.min(u16::MAX as u32) as u16,
        blank_edge_threshold: options.blank_edge_threshold.min(u8::MAX as u32) as u8,
        parallel_jobs: options.parallel_jobs.min(u8::MAX as u32) as u8,
        chunk_pages: options.chunk_pages.min(u16::MAX as u32) as u16,
        preserve_original_page_size: options.preserve_original_page_size,
    }
}

fn stored_summary_to_command_summary(summary: ScanPreprocessStoredSummary) -> ScanPreprocessCommandSummary {
    ScanPreprocessCommandSummary {
        total_pages: summary.total_pages,
        processed_pages: summary.processed_pages,
        rotated_pages: summary.rotated_pages,
        deskewed_pages: summary.deskewed_pages,
        split_pages: summary.split_pages,
        cropped_pages: summary.cropped_pages,
        blank_edges_cleared_pages: summary.blank_edges_cleared_pages,
        elapsed_ms: summary.elapsed_ms,
        output_path: summary.output_path,
        preprocess_only: summary.preprocess_only,
    }
}

fn default_command_summary() -> ScanPreprocessCommandSummary {
    ScanPreprocessCommandSummary {
        total_pages: 0,
        processed_pages: 0,
        rotated_pages: 0,
        deskewed_pages: 0,
        split_pages: 0,
        cropped_pages: 0,
        blank_edges_cleared_pages: 0,
        elapsed_ms: 0,
        output_path: String::new(),
        preprocess_only: true,
    }
}

#[tauri::command]
fn start_ocr_job(
    app_handle: AppHandle,
    request: OcrCommandRequest,
    state: State<'_, OcrJobQueueState>,
) -> Result<OcrCommandJob, String> {
    validate_ocr_request(&request)?;

    let backend = OcrDispatchBackend::from_str(&request.provider.provider_type)
        .ok_or_else(|| "OCR Provider 类型无效。".to_string())?;

    let input_path = PathBuf::from(request.input_path.trim());
    let output_path = resolve_ocr_output_path(
        input_path.clone(),
        request
            .output_path
            .as_ref()
            .map(|path| PathBuf::from(path.trim())),
    )?;
    let output_path_string = output_path.to_string_lossy().to_string();
    let quality_check = request
        .quality_check
        .clone()
        .unwrap_or_else(default_ocr_quality_check);
    let now = current_iso_timestamp();
    let id = format!("ocr-{now}");

    let api_key = if matches!(backend, OcrDispatchBackend::PaddleOcr | OcrDispatchBackend::MinerU) {
        match resolve_credential_reference(
            request.provider.api_key_ref.as_deref().unwrap_or(""),
        ) {
            CredentialResolution::Resolved => {
                resolve_api_key_for_dispatch(request.provider.api_key_ref.as_deref())?
            }
            CredentialResolution::MissingEnvVar(slot) => {
                return Err(format!(
                    "{} 凭证不可用：环境变量 {slot} 未设置。",
                    ocr_provider_display_name(&request.provider)
                ));
            }
            CredentialResolution::MissingKeychainEntry { provider_id, key_name } => {
                return Err(format!(
                    "{} 凭证不可用：OS Keychain 中未找到 keychain:{provider_id}:{key_name} 对应的条目。",
                    ocr_provider_display_name(&request.provider)
                ));
            }
            CredentialResolution::UnsupportedScheme(scheme) => {
                return Err(format!(
                    "{} 凭证不可用：{scheme} 暂未集成，请改用 env:&lt;NAME&gt;。",
                    ocr_provider_display_name(&request.provider)
                ));
            }
            CredentialResolution::NotResolvable(_) => {
                return Err(format!(
                    "{} 凭证不可用：apiKeyRef 不是可解析的引用。",
                    ocr_provider_display_name(&request.provider)
                ));
            }
        }
    } else {
        None
    };

    let stored = OcrStoredJob {
        id: id.clone(),
        input_path: request.input_path.clone(),
        input_path_summary: redact_path(&request.input_path),
        output_path: output_path_string.clone(),
        output_path_summary: redact_path(&output_path_string),
        page_range: request.page_range.clone(),
        backend: backend.as_str().to_string(),
        provider_id: request.provider.id.clone(),
        status: "running".to_string(),
        output_strategy: request.output_strategy.clone(),
        progress: OcrStoredProgress {
            stage: "dispatching-provider".to_string(),
            completed_pages: 0,
            total_pages: 0,
            message: Some(format!(
                "{} 正在准备派发到 {}。",
                ocr_provider_display_name(&request.provider),
                backend_label(backend)
            )),
        },
        quality_check: OcrStoredQualityCheck {
            enabled: quality_check.enabled,
            sample_pages: quality_check.sample_pages.clone(),
            keywords: quality_check.keywords.clone(),
        },
        quality: None,
        error_message: None,
        created_at: now.clone(),
        updated_at: now.clone(),
        started_at: Some(now.clone()),
        completed_at: None,
    };
    let queue_state = state.inner().clone();
    state
        .inner()
        .0
        .lock()
        .expect("ocr job queue mutex poisoned")
        .upsert(stored.clone())?;

    let dispatch_request = OcrDispatchRequest {
        backend,
        input_path: request.input_path.clone(),
        output_path: output_path_string.clone(),
        page_range: request.page_range.clone(),
        endpoint: request.provider.endpoint.clone(),
        api_key,
        runtime: resolve_runtime(&app_handle).ok(),
    };

    let queue = queue_state;
    let job_id = id.clone();
    let provider_label = ocr_provider_display_name(&request.provider);
    let quality_check_for_task = stored.quality_check.clone();
    tauri::async_runtime::spawn(async move {
        run_ocr_job(queue, job_id, dispatch_request, quality_check_for_task, provider_label).await;
    });

    Ok(stored_to_command_job(&stored, &request))
}

#[tauri::command]
fn list_ocr_jobs(state: State<'_, OcrJobQueueState>) -> Result<Vec<OcrCommandJob>, String> {
    let jobs = state
        .inner()
        .0
        .lock()
        .expect("ocr job queue mutex poisoned")
        .list();
    Ok(jobs
        .into_iter()
        .map(|job| stored_to_command_job(&job, &OcrCommandRequest::from_stored(&job)))
        .collect())
}

#[tauri::command]
fn poll_ocr_job(
    job_id: String,
    state: State<'_, OcrJobQueueState>,
) -> Result<Option<OcrCommandJob>, String> {
    let job = state
        .inner()
        .0
        .lock()
        .expect("ocr job queue mutex poisoned")
        .get(&job_id);
    Ok(job.map(|stored| {
        let request = OcrCommandRequest::from_stored(&stored);
        stored_to_command_job(&stored, &request)
    }))
}

#[tauri::command]
fn cancel_ocr_job(
    job_id: String,
    state: State<'_, OcrJobQueueState>,
) -> Result<Option<OcrCommandJob>, String> {
    let cancelled = state
        .inner()
        .0
        .lock()
        .expect("ocr job queue mutex poisoned")
        .cancel(&job_id)?;
    Ok(cancelled.map(|stored| {
        let request = OcrCommandRequest::from_stored(&stored);
        stored_to_command_job(&stored, &request)
    }))
}

#[tauri::command]
fn extract_ocr_text(pdf_path: String) -> Result<OcrTextExtractionResponse, String> {
    let path = PathBuf::from(pdf_path.trim());
    let pages = extract_pdf_text(&path).map_err(|error| error.short_message())?;
    let summary = summarize_extracted_pages(&pages);
    Ok(OcrTextExtractionResponse {
        pages: pages
            .into_iter()
            .map(|page| OcrTextExtractionPage {
                page_index: page.page_index,
                text: page.text,
            })
            .collect(),
        total_pages: summary.total_pages,
        searchable_pages: summary.searchable_pages,
    })
}

/// ISS-071 阶段 3：把密码相关 Tauri command 改返回 `Result<_, AppError>` 替代 `Result<_, String>`，
/// 让前端按 `code` 触发 i18n / UI 分支（DEC-105 m4 + DEC-138）。
///
/// ISS-064 阶段 2：升级 lopdf 到 0.41 后，调用 `Document::encrypt(&EncryptionState)`
/// 真实加密（V4 128-bit AES）。输出 `<stem>-secured.pdf` 新副本，不静默覆盖。
#[tauri::command]
fn set_pdfpassword(request: serde_json::Value) -> Result<serde_json::Value, AppError> {
    use lopdf::{EncryptionState, EncryptionVersion, Object, Permissions};

    let input_path = request
        .get("input_path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let user_pwd = request
        .get("user_password")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let owner_pwd = request
        .get("owner_password")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let raw_source_path = PathBuf::from(input_path.trim());
    if owner_pwd.is_empty() {
        return Err(AppError::new(
            ErrCode::InvalidInput,
            "请提供拥有者密码。",
        ));
    }
    if !raw_source_path.exists() {
        let path_label = redact_path_for_error(&raw_source_path);
        return Err(AppError::new(
            ErrCode::FileNotFound,
            format!("文件不存在: {path_label}"),
        )
        .with_context("path", path_label));
    }
    let source_path = raw_source_path
        .canonicalize()
        .unwrap_or_else(|_| raw_source_path.clone());
    let mut doc = Document::load(&source_path).map_err(|e| {
        eprintln!("set_pdfpassword load error: {e}");
        let path_label = redact_path_for_error(&source_path);
        AppError::new(ErrCode::PdfParseError, format!("解析 PDF 失败：{path_label}"))
            .with_context("path", path_label)
    })?;
    if doc.is_encrypted() {
        return Err(AppError::new(
            ErrCode::InvalidInput,
            "PDF 已经设置过密码，请先用「移除密码」解密后再设置新密码。",
        ));
    }
    // lopdf 0.41 加密算法要求 trailer 有 /ID 数组（PDF 1.7 spec §14.4）。某些工具导出的 PDF
    // 可能缺失。补一个随机 16 字节 ID（首次保存 PDF 时的标准做法）。
    if doc.trailer.get(b"ID").is_err() {
        let id_bytes: [u8; 16] = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| {
                let nanos = d.as_nanos();
                let mut buf = [0u8; 16];
                for i in 0..16 {
                    buf[i] = ((nanos >> (i * 8)) as u8).wrapping_add(i as u8);
                }
                buf
            })
            .unwrap_or([0u8; 16]);
        let id_hex = format!(
            "<{}>",
            id_bytes
                .iter()
                .map(|b| format!("{:02x}", b))
                .collect::<String>()
        );
        doc.trailer.set(
            "ID",
            vec![
                Object::string_literal(id_hex.clone()),
                Object::string_literal(id_hex),
            ],
        );
    }
    // 权限：可打印 + 可复制 + 可注释 + 可填写表单 + 可组装（保留 Acrobat 通用权限组合）。
    let permissions = Permissions::PRINTABLE
        | Permissions::COPYABLE
        | Permissions::ANNOTABLE
        | Permissions::FILLABLE
        | Permissions::ASSEMBLABLE;
    // lopdf 0.41 V4 需要显式指定 crypt_filter（AES-128）+ stream/string filter name。
    let crypt_filter: std::sync::Arc<dyn lopdf::encryption::crypt_filters::CryptFilter> =
        std::sync::Arc::new(lopdf::encryption::crypt_filters::Aes128CryptFilter);
    let version = EncryptionVersion::V4 {
        document: &doc,
        encrypt_metadata: true,
        crypt_filters: std::collections::BTreeMap::from([(b"StdCF".to_vec(), crypt_filter)]),
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &owner_pwd,
        user_password: &user_pwd,
        permissions,
    };
    let state = EncryptionState::try_from(version).map_err(|e| {
        eprintln!("set_pdfpassword encryption state error: {e}");
        AppError::new(
            ErrCode::EncryptionError,
            "构造加密参数失败。",
        )
    })?;
    doc.encrypt(&state).map_err(|e| {
        eprintln!("set_pdfpassword encrypt error: {e}");
        AppError::new(
            ErrCode::EncryptionError,
            format!("PDF 加密失败：{e}"),
        )
    })?;
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let parent = source_path.parent().unwrap_or(Path::new("."));
    let output_path = parent.join(format!("{stem}-secured.pdf"));
    if output_path.exists() {
        let path_label = redact_path_for_error(&output_path);
        return Err(AppError::new(
            ErrCode::IoError,
            format!("输出副本 {path_label} 已存在，请先删除或重命名后重试。"),
        )
        .with_context("path", path_label));
    }
    doc.save(&output_path).map_err(|e| {
        eprintln!("set_pdfpassword save error: {e}");
        let path_label = redact_path_for_error(&output_path);
        AppError::new(ErrCode::IoError, format!("保存副本失败：{path_label}"))
            .with_context("path", path_label)
    })?;
    Ok(serde_json::json!({
        "path": output_path.to_string_lossy(),
        "size_bytes": std::fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0),
    }))
}

#[tauri::command]
fn remove_pdfpassword(request: serde_json::Value) -> Result<serde_json::Value, AppError> {
    let input_path = request
        .get("input_path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let user_pwd = request
        .get("user_password")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let raw_source_path = PathBuf::from(input_path.trim());
    // 顺序：先校验用户输入（密码非空）→ 再校验文件存在 → 最后才 load PDF。
    // 这样空密码 / 不存在文件能给清晰的细分错误，不被 FileNotFound 抢先返回。
    if user_pwd.is_empty() {
        return Err(AppError::new(
            ErrCode::InvalidInput,
            "请提供用户密码。",
        ));
    }
    if !raw_source_path.exists() {
        // 不回显完整路径（DEC-102 P0-1）：仅给 basename + 提示。
        let path_label = redact_path_for_error(&raw_source_path);
        return Err(AppError::new(ErrCode::FileNotFound, format!("文件不存在: {path_label}"))
            .with_context("path", path_label));
    }
    // canonicalize 防 path traversal（DEC-102 P0-3）。如果 canonicalize 失败（例如
    // symlink loop、权限不足），按原 trimmed 路径继续，但仍走 basename 脱敏。
    let source_path = raw_source_path
        .canonicalize()
        .unwrap_or_else(|_| raw_source_path.clone());
    // lopdf 错误不直接 format 进 Err（DEC-102 P0-2）：只 eprintln 内部细节，
    // 用户看到的错误是固定文案 + 脱敏路径 basename。
    let mut doc = Document::load(&source_path).map_err(|e| {
        eprintln!("remove_pdfpassword load error: {e}");
        let path_label = redact_path_for_error(&source_path);
        AppError::new(ErrCode::PdfParseError, format!("解析 PDF 失败：{path_label}"))
            .with_context("path", path_label)
    })?;
    if !doc.is_encrypted() {
        return Err(AppError::new(
            ErrCode::InvalidInput,
            "PDF 没有设置密码，无需移除。",
        ));
    }
    doc.decrypt(&user_pwd).map_err(|e| {
        eprintln!("remove_pdfpassword decrypt error: {e}");
        // 密码错误不区分具体 lopdf 失败原因（避免反向诱导用户试密码字典）。
        AppError::new(ErrCode::DecryptionError, "密码错误或解密失败。")
    })?;
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let parent = source_path.parent().unwrap_or(Path::new("."));
    let output_path = parent.join(format!("{stem}-unsecured.pdf"));
    // 不静默覆盖已有副本（DEC-102 P0-3）：若存在则报错，用户先手动处理。
    if output_path.exists() {
        let path_label = redact_path_for_error(&output_path);
        return Err(AppError::new(
            ErrCode::IoError,
            format!("输出副本 {path_label} 已存在，请先删除或重命名后重试。"),
        )
        .with_context("path", path_label));
    }
    doc.save(&output_path).map_err(|e| {
        eprintln!("remove_pdfpassword save error: {e}");
        let path_label = redact_path_for_error(&output_path);
        AppError::new(ErrCode::IoError, format!("保存副本失败：{path_label}"))
            .with_context("path", path_label)
    })?;
    Ok(serde_json::json!({
        "path": output_path.to_string_lossy(),
        "size_bytes": std::fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0),
    }))
}

/// 把绝对路径脱敏为「[path:<basename>]」形式，避免 IPC 错误回显时把完整目录暴露给前端。
/// DEC-102 P0-1：与 ocr_queue::redact_path 行为对齐（保留 basename 用于用户辨识）。
fn redact_path_for_error(path: &Path) -> String {
    let basename = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("[unknown]");
    format!("[path:{basename}]")
}

/// ISS-072 阶段 2：用 lopdf 直接编辑 InfoDict 的 Producer 字段，绕过 pdf-lib
/// `save()` 的 force override（DEC-109 / DEC-136）。
///
/// 律师场景：用户整理客户文件时希望 Producer 显示为 "FaroPDF"，而非
/// `pdf-lib (https://github.com/Hopding/pdf-lib)`（暴露底层实现）。
///
/// 流程：
///   1) 加载源 PDF（canonicalize 防 path traversal）
///   2) 读取 trailer 的 Info 引用（若无则创建）
///   3) 设置 Info.Producer = producer 字符串
///   4) 同步更新 Info.ModDate（D:YYYYMMDDHHmmSSOHH'mm'）
///   5) 保存为 `<stem>-metadata.pdf` 副本（不静默覆盖）
#[tauri::command]
fn set_pdf_producer(request: serde_json::Value) -> Result<serde_json::Value, String> {
    use lopdf::Object;
    let input_path = request
        .get("input_path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let producer = request
        .get("producer")
        .and_then(|v| v.as_str())
        .unwrap_or("FaroPDF")
        .to_string();
    if producer.trim().is_empty() {
        return Err("Producer 不能为空。".to_string());
    }
    let raw_source_path = PathBuf::from(input_path.trim());
    if !raw_source_path.exists() {
        return Err(format!(
            "文件不存在: {}",
            redact_path_for_error(&raw_source_path)
        ));
    }
    let source_path = raw_source_path
        .canonicalize()
        .unwrap_or_else(|_| raw_source_path.clone());
    let mut doc = Document::load(&source_path).map_err(|e| {
        eprintln!("set_pdf_producer load error: {e}");
        format!("解析 PDF 失败：{}", redact_path_for_error(&source_path))
    })?;
    // trailer.Info 是 PDFRef；若无 Info dict 则创建空 dict 并挂回 trailer。
    let info_ref = match doc.trailer.get(b"Info") {
        Ok(Object::Reference(r)) => *r,
        Ok(_) => {
            return Err("Info 字段非引用类型，无法安全修改。".to_string());
        }
        Err(_) => {
            let new_info = lopdf::Dictionary::new();
            let r = doc.add_object(new_info);
            doc.trailer.set("Info", Object::Reference(r));
            r
        }
    };
    if let Some(info_dict) = doc.objects.get_mut(&info_ref) {
        if let Object::Dictionary(dict) = info_dict {
            // 只改 Producer 字段；ModDate 由前端 pdf-lib writePdfMetadata 已设
            // （DEC-109 properties.ts 阶段 1 流程），lopdf 二次处理不重复设置避免时区格式分歧。
            dict.set("Producer", Object::string_literal(producer.clone()));
        } else {
            return Err("Info 对象非字典类型。".to_string());
        }
    } else {
        return Err("无法定位 Info 字典。".to_string());
    }
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let parent = source_path.parent().unwrap_or(Path::new("."));
    let output_path = parent.join(format!("{stem}-metadata.pdf"));
    if output_path.exists() {
        return Err(format!(
            "输出副本 {} 已存在，请先删除或重命名后重试。",
            redact_path_for_error(&output_path)
        ));
    }
    doc.save(&output_path).map_err(|e| {
        eprintln!("set_pdf_producer save error: {e}");
        format!("保存副本失败：{}", redact_path_for_error(&output_path))
    })?;
    Ok(serde_json::json!({
        "path": output_path.to_string_lossy(),
        "producer": producer,
        "size_bytes": std::fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0),
    }))
}



#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let ocr_queue = OcrJobQueue::new(ocr_job_queue_path(&app.handle())?);
            app.manage(OcrJobQueueState(std::sync::Arc::new(Mutex::new(ocr_queue))));
            let scan_queue = ScanPreprocessJobQueue::new(scan_preprocess_job_queue_path(&app.handle())?);
            app.manage(ScanPreprocessJobQueueState(std::sync::Arc::new(Mutex::new(
                scan_queue,
            ))));
            app.manage(std::sync::Arc::new(OcrSetupState::default()));
            app.manage(native_menu::NativeMenuState::default());

            // ISS-032 / ISS-039: macOS 菜单栏中文化，并把深层命令桥接到前端 command model。
            // ISS-RDR-04（DEC-203 单文档第一阶段）：「新建窗口」菜单项不再注册——
            // 多窗口/detach 入口从第一版隐藏（create_faropdf_window command 保留冻结，
            // 供 ISS-DOC-02 重新评估）。
            // CORE-01 冻结边界（2026-08-30，引用 DEC-203 第一版范围）：原生菜单整域隐藏冻结 surface——
            // 整体移除「批注」「扫描」「编辑 PDF」「工具」4 个 submenu，及「文件」菜单的「另存为…」
            // （ISS-OUT-01 冻结导出链）。仅隐藏入口：前端 command model、后端 command 定义与能力全部
            // 保留；ISS-DOC-02 / OUT-01 恢复时按 git 历史（本注释所在 commit 的父提交）把对应
            // SubmenuBuilder 块与 event handler arm 原样加回即可。
            let new_window = MenuItem::with_id(app, "file-new-window", "新建窗口", true, Some("CmdOrCtrl+N"))?;
            // ISS-UX-12：前往菜单项随文档与历史状态启用/禁用；句柄交给 NativeMenuState，
            // 前端通过 set_native_menu_availability 同步，不在每次状态变化时重建菜单。
            let dynamic_menu_labels = ["首页", "末页", "最近 1", "最近 2", "最近 3", "最近 4", "最近 5"];
            let mut dynamic_menu_items = Vec::with_capacity(native_menu::DYNAMIC_NATIVE_MENU_IDS.len());
            for (id, label) in native_menu::DYNAMIC_NATIVE_MENU_IDS.iter().zip(dynamic_menu_labels) {
                let item = MenuItem::with_id(app, *id, label, false, None::<&str>)?;
                app.state::<native_menu::NativeMenuState>().insert(id, item.clone());
                dynamic_menu_items.push(item);
            }
            let menu = MenuBuilder::new(app)
                .item(&SubmenuBuilder::new(app, "文件")
                    .item(&new_window)
                    .text("file-new-workspace", "新建空白工作区")
                    .text("file-open", "打开…")
                    .separator()
                    // CORE-01 冻结边界：原此处注册「另存为…」（file-save-as，ISS-OUT-01 冻结导出链），
                    // 入口隐藏、export 能力保留，恢复时见上方冻结边界说明。
                    // ISS-UX-12：设置唯一入口归属顶栏齿轮。
                    .text("close-window", "关闭窗口")
                    .build()?)
                .item(&SubmenuBuilder::new(app, "编辑")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?)
                // CORE-01 冻结边界：原「批注」「扫描」「编辑 PDF」3 个 submenu 在此整域隐藏
                // （annotation-* / ocr-* / pdf-* 全部 command id，见上方冻结边界说明）。
                // ISS-NEW-D 阶段 1（2026-06-22）：macOS 前往菜单（首页 / 末页 / 历史 submenu）；常用翻页及返回归属顶栏。
                .item(&SubmenuBuilder::new(app, "前往")
                    .item(&dynamic_menu_items[0])
                    .item(&dynamic_menu_items[1])
                    .separator()
                    .item(&SubmenuBuilder::new(app, "浏览历史")
                        .item(&dynamic_menu_items[2])
                        .item(&dynamic_menu_items[3])
                        .item(&dynamic_menu_items[4])
                        .item(&dynamic_menu_items[5])
                        .item(&dynamic_menu_items[6])
                        .build()?)
                    .build()?)
                .item(&SubmenuBuilder::new(app, "视图")
                    // 阅读布局和缩放在顶栏，视图菜单仅保留系统全屏。
                    .text("view-fullscreen", "全屏")
                    .build()?)
                // CORE-01 冻结边界：原「工具」submenu 在此整域隐藏（export-* / annotations-flatten /
                // forms-flatten 全部 command id，见上方冻结边界说明）。
                .item(&SubmenuBuilder::new(app, "窗口")
                    .minimize()
                    .separator()
                    // 主窗口仍可通过文件菜单关闭，⌘W 由前台文档会话处理。
                    .build()?)
                .item(&SubmenuBuilder::new(app, "帮助")
                    .text("help-about", "关于 FaroPDF")
                    .build()?)
                .build()?;
            app.set_menu(menu)?;
            app.on_menu_event(|app_handle, event| {
                let command_id = event.id().0.as_str();
                match command_id {
                    "file-new-window" => {
                        if let Err(error) = create_faropdf_window(app_handle.clone()) {
                            eprintln!("无法创建新窗口：{error}");
                        }
                    }
                    "close-window" => {
                        if let Some(window) = focused_window(app_handle) {
                            let _ = window.close();
                        }
                    }
                    "view-fullscreen" => {
                        if let Some(window) = focused_window(app_handle) {
                            if let Ok(is_fullscreen) = window.is_fullscreen() {
                                let _ = window.set_fullscreen(!is_fullscreen);
                            }
                        }
                    }
                    "file-new-workspace"
                    | "file-open"
                    // CORE-01 冻结边界：原 annotation-* / ocr-* / pdf-* arm 在此隐藏（菜单项已移除）。
                    | "go-first-page"
                    | "go-last-page"
                    | "go-history-1"
                    | "go-history-2"
                    | "go-history-3"
                    | "go-history-4"
                    | "go-history-5"
                    // CORE-01 冻结边界：原 export-* / annotations-flatten / forms-flatten arm 在此隐藏。
                    | "help-about" => {
                        if let Some(window) = focused_window(app_handle) {
                            let _ = window.emit_to(window.label(), "faropdf://command", NativeMenuCommandPayload {
                                id: command_id,
                            });
                        }
                    }
                    _ => {}
                }
            });

            Ok(())
        })
        // ISS-QA-01：系统 Finder 拖入 PDF 打开。
        // Tauri v2 webview 中系统文件拖拽不进入 HTML5 `dataTransfer.files`，必须由 Rust 监听
        // `WindowEvent::DragDrop`，按原顺序发送全部 PDF 路径
        // 给前端。前端 `App.tsx` 顶层 listen 后走「路径 → read_pdf_file_from_path → openNativeFile」。
        // 仅处理 `Drop`；`Enter`/`Over`/`Leave` 忽略。emit_to 限定到接收拖拽的窗口（多窗口不串扰）。
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(drag_event) = event {
                if let tauri::DragDropEvent::Drop { paths, .. } = drag_event {
                    let paths: Vec<String> = paths
                        .iter()
                        .filter(|p| {
                            p.extension()
                                .and_then(|ext| ext.to_str())
                                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
                        })
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect();
                    if !paths.is_empty() {
                        let payload = FileDropPayload { paths };
                        let _ = window.emit_to(
                            tauri::EventTarget::labeled(window.label().to_string()),
                            "faropdf://file-drop",
                            payload,
                        );
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_native_menu_availability,
            ocr_setup_status,
            ocr_setup_import_models,
            ocr_setup_start,
            ocr_setup_poll,
            ocr_setup_cancel,
            store_ocr_provider_key,
            read_app_settings,
            write_app_settings,
            read_pdf_file_from_path,
            review_copy::save_review_copy,
            start_scan_preprocess_job,
            list_scan_preprocess_jobs,
            poll_scan_preprocess_job,
            cancel_scan_preprocess_job,
            start_ocr_job,
            list_ocr_jobs,
            poll_ocr_job,
            cancel_ocr_job,
            extract_ocr_text,
            set_pdfpassword,
            remove_pdfpassword,
            set_pdf_producer
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn ocr_job_queue_path(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let mut app_config_dir = app_handle
        .path()
        .app_config_dir()
        .map_err(|_| "无法定位应用设置目录。".to_string())?;
    app_config_dir.push(OCR_JOB_QUEUE_FILE);
    Ok(app_config_dir)
}

fn scan_preprocess_job_queue_path(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let mut app_config_dir = app_handle
        .path()
        .app_config_dir()
        .map_err(|_| "无法定位应用设置目录。".to_string())?;
    app_config_dir.push(SCAN_PREPROCESS_QUEUE_FILE);
    Ok(app_config_dir)
}

fn settings_file_path(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let mut app_config_dir = app_handle
        .path()
        .app_config_dir()
        .map_err(|_| "无法定位应用设置目录。".to_string())?;
    app_config_dir.push(SETTINGS_FILE_NAME);
    Ok(app_config_dir)
}

fn sanitize_settings_value(value: Value) -> Value {
    match value {
        Value::Array(items) => {
            Value::Array(items.into_iter().map(sanitize_settings_value).collect())
        }
        Value::Object(map) => Value::Object(sanitize_settings_object(map)),
        other => other,
    }
}

fn sanitize_settings_object(map: Map<String, Value>) -> Map<String, Value> {
    map.into_iter()
        .map(|(key, value)| {
            let sanitized_value = if key == "apiKeyRef" {
                sanitize_api_key_ref_value(value)
            } else if key == "ocrModelDownloadPrefix" && ocr_setup::checked_model_download_prefix(Some(&value)).is_err() {
                // Corrupt/malformed legacy preferences remain blocked without exposing embedded credentials.
                Value::String("[invalid]".to_string())
            } else if is_sensitive_key(&key) {
                Value::String("[redacted]".to_string())
            } else {
                sanitize_settings_value(value)
            };
            (key, sanitized_value)
        })
        .collect()
}

fn sanitize_api_key_ref_value(value: Value) -> Value {
    match value {
        Value::String(secret) => Value::String(sanitize_api_key_ref(&secret)),
        other => sanitize_settings_value(other),
    }
}

fn sanitize_api_key_ref(api_key_ref: &str) -> String {
    let trimmed = api_key_ref.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    if is_credential_reference(trimmed) || is_masked_secret(trimmed) {
        return trimmed.to_string();
    }

    mask_secret(trimmed)
}

fn mask_secret(secret: &str) -> String {
    let chars = secret.chars().collect::<Vec<_>>();
    if chars.len() <= 4 {
        return "***".to_string();
    }

    let prefix = chars.iter().take(4).collect::<String>();
    let suffix = chars
        .iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    format!("{prefix}...{suffix}")
}

fn is_credential_reference(value: &str) -> bool {
    const PREFIXES: [&str; 5] = [
        "keychain:",
        "env:",
        "credential:",
        "credential-ref:",
        "api-key-ref:",
    ];

    let Some(prefix) = PREFIXES.iter().find(|prefix| value.starts_with(**prefix)) else {
        return false;
    };
    let rest = &value[prefix.len()..];
    !rest.is_empty()
        && rest.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '/' | '-')
        })
}

fn is_masked_secret(value: &str) -> bool {
    value.contains("...") || value.chars().all(|character| character == '*')
}

fn is_sensitive_key(key: &str) -> bool {
    let normalized = key.to_ascii_lowercase().replace(['_', '-'], "");
    matches!(
        normalized.as_str(),
        "apikey" | "secret" | "token" | "password" | "accesskey" | "secretkey"
    )
}

async fn run_ocr_job(
    queue: OcrJobQueueState,
    job_id: String,
    dispatch_request: OcrDispatchRequest,
    quality_check: OcrStoredQualityCheck,
    provider_label: String,
) {
    let started_at_ms = current_unix_millis();
    let running_queue = queue.clone();
    let running_id = job_id.clone();
    let dispatch_result = tauri::async_runtime::spawn_blocking(move || {
        dispatch_ocr_staged(&dispatch_request, &|| {
            running_queue.0.lock().ok()
                .and_then(|guard| guard.get(&running_id))
                .is_none_or(|job| job.status != "running")
        })
    })
    .await;

    let mut guard = queue.0.lock().expect("ocr job queue mutex poisoned");
    let _ = &mut guard;
    let Some(mut job) = guard.get(&job_id) else {
        return;
    };
    // Cancellation and publication share the same queue lock: whichever
    // obtains it first decides the terminal state. A cancelled job never
    // publishes its staged file or gets overwritten by a late completion.
    if job.status != "running" {
        return;
    }
    let dispatch_result = dispatch_result.map(|result| result.and_then(|staged| staged.publish()));

    match dispatch_result {
        Ok(Ok(result)) => {
            job.status = "completed".to_string();
            job.progress.stage = "completed".to_string();
            job.progress.message = Some(format!(
                "{} 完成双层 PDF 生成，输出大小 {} 字节。",
                provider_label, result.output_size_bytes
            ));
            job.progress.completed_pages = result.total_pages;
            let now = current_iso_timestamp();
            job.updated_at = now.clone();
            job.completed_at = Some(now);
            job.error_message = None;

            if quality_check.enabled {
                let output_size = file_size_or_zero(Path::new(&job.output_path));
                let input_size = file_size_or_zero(Path::new(&job.input_path));
                let elapsed_ms = current_unix_millis().saturating_sub(started_at_ms);
                match extract_pdf_text(Path::new(&job.output_path)) {
                    Ok(pages) => {
                        let summary = summarize_extracted_pages(&pages);
                        let keywords = quality_check.keywords.clone();
                        let matched = compute_matched_keywords(&pages, &keywords);
                        let ratio = if input_size > 0 {
                            Some(output_size as f64 / input_size as f64)
                        } else {
                            None
                        };
                        job.quality = Some(OcrStoredQualitySummary {
                            searched_keywords: keywords,
                            matched_keywords: matched,
                            text_pages: summary.searchable_pages,
                            empty_text_pages: summary.total_pages.saturating_sub(summary.searchable_pages),
                            file_size_ratio: ratio,
                            elapsed_ms: Some(elapsed_ms),
                        });
                        job.progress.message = Some(format!(
                            "{} 完成 OCR 质量抽查：可检索页 {} / {}。",
                            provider_label, summary.searchable_pages, summary.total_pages
                        ));
                    }
                    Err(error) => {
                        job.progress.message = Some(format!(
                            "{} OCR 完成，但质量抽查不可用：{}",
                            provider_label,
                            error.short_message()
                        ));
                    }
                }
            }

            let _ = guard.upsert(job.clone());
        }
        Ok(Err(error)) => {
            job.status = "failed".to_string();
            job.progress.stage = "failed".to_string();
            job.error_message = Some(sanitize_dispatch_error(&error));
            job.progress.message = Some(sanitize_dispatch_error(&error));
            let now = current_iso_timestamp();
            job.updated_at = now.clone();
            if job.completed_at.is_none() {
                job.completed_at = Some(now);
            }
            let _ = guard.upsert(job.clone());
        }
        Err(join_error) => {
            job.status = "failed".to_string();
            job.progress.stage = "failed".to_string();
            job.error_message = Some(format!("OCR 任务派发失败：{join_error}"));
            job.progress.message = Some(format!("OCR 任务派发失败：{join_error}"));
            let now = current_iso_timestamp();
            job.updated_at = now.clone();
            if job.completed_at.is_none() {
                job.completed_at = Some(now);
            }
            let _ = guard.upsert(job.clone());
        }
    }
}

fn compute_matched_keywords(pages: &[ocr_text_extract::OcrExtractedPage], keywords: &[String]) -> Vec<String> {
    let full_text = pages
        .iter()
        .map(|page| page.text.clone())
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase();
    keywords
        .iter()
        .filter(|keyword| full_text.contains(&keyword.to_lowercase()))
        .cloned()
        .collect()
}

fn sanitize_dispatch_error(error: &OcrDispatchError) -> String {
    let message = error.short_message();
    redact_path_in_message(&message)
}

fn redact_path_in_message(message: &str) -> String {
    message
        .replace(
            &request_target_redaction(),
            "[path]",
        )
}

fn request_target_redaction() -> String {
    // 占位：实际不依赖调用方路径，但保留 hook 给后续接入更精确的脱敏。
    String::new()
}

/// 前端在文档打开/关闭或浏览历史变化时同步原生菜单的可用状态。
#[tauri::command]
fn set_native_menu_availability(
    state: tauri::State<'_, native_menu::NativeMenuState>,
    has_document: bool,
    history_depth: usize,
) -> Result<(), String> {
    native_menu::apply_native_menu_availability(&state, has_document, history_depth);
    Ok(())
}

fn backend_label(backend: OcrDispatchBackend) -> &'static str {
    match backend {
        OcrDispatchBackend::RapidOcr => "RapidOCR（本机）",
        OcrDispatchBackend::PaddleOcr => "PaddleOCR API",
        OcrDispatchBackend::MinerU => "MinerU API",
    }
}

fn resolve_api_key_for_dispatch(api_key_ref: Option<&str>) -> Result<Option<String>, String> {
    let Some(reference) = api_key_ref else {
        return Ok(None);
    };
    let trimmed = reference.trim();
    if let Some(rest) = trimmed.strip_prefix("env:") {
        match env::var(rest) {
            Ok(value) if !value.trim().is_empty() => return Ok(Some(value)),
            _ => {
                return Err(format!(
                    "环境变量 {rest} 未设置或为空，请配置 apiKeyRef 后重试。"
                ));
            }
        }
    }
    if let Some(rest) = trimmed.strip_prefix("keychain:") {
        let parts: Vec<&str> = rest.splitn(2, ':').collect();
        if parts.len() == 2 {
            return read_keychain_secret(parts[0], parts[1]).map(Some);
        }
    }
    Err("当前仅支持 env:&lt;NAME&gt; 和 keychain:&lt;providerId&gt;:&lt;keyName&gt; 形式的 API Key 引用。".to_string())
}

fn stored_to_command_job(stored: &OcrStoredJob, request: &OcrCommandRequest) -> OcrCommandJob {
    OcrCommandJob {
        id: stored.id.clone(),
        input_path: stored.input_path.clone(),
        output_path: stored.output_path.clone(),
        page_range: stored.page_range.clone(),
        backend: stored.backend.clone(),
        provider_id: stored.provider_id.clone(),
        status: stored.status.clone(),
        output_strategy: stored.output_strategy.clone(),
        progress: OcrCommandProgress {
            stage: stored.progress.stage.clone(),
            completed_pages: stored.progress.completed_pages,
            total_pages: stored.progress.total_pages,
            message: stored.progress.message.clone(),
        },
        quality_check: OcrCommandQualityCheckRequest {
            enabled: stored.quality_check.enabled,
            sample_pages: stored.quality_check.sample_pages.clone(),
            keywords: stored.quality_check.keywords.clone(),
        },
        quality: stored.quality.clone(),
        error_message: stored.error_message.clone(),
        created_at: stored.created_at.clone(),
        updated_at: stored.updated_at.clone(),
        started_at: stored.started_at.clone(),
        completed_at: stored.completed_at.clone(),
        input_path_summary: stored.input_path_summary.clone(),
        output_path_summary: stored.output_path_summary.clone(),
        network_consent_granted: request.network_consent_granted,
        privacy_audit_redacted: request
            .privacy_audit_record
            .as_ref()
            .map(|record| record.consent_status.clone()),
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanPreprocessCommandRequest {
    input_path: String,
    output_path: Option<String>,
    page_range: Option<String>,
    options: ScanPreprocessCommandOptions,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanPreprocessCommandOptions {
    enhance_scans: bool,
    detect_orientation: bool,
    deskew: bool,
    split_pages: bool,
    crop_pages: bool,
    trim_blank_edges: bool,
    output_mode: String,
    dpi: u16,
    jpeg_quality: u8,
    skew_threshold_degrees: f32,
    rotation_confidence: f32,
    max_deskew_degrees: f32,
    blank_edge_margin_px: u16,
    blank_edge_threshold: u8,
    parallel_jobs: u8,
    chunk_pages: u16,
    preserve_original_page_size: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanPreprocessCommandJob {
    id: String,
    input_path: String,
    output_path: String,
    page_range: Option<String>,
    status: String,
    options: ScanPreprocessCommandOptions,
    progress: ScanPreprocessCommandProgress,
    summary: ScanPreprocessCommandSummary,
    error_message: Option<String>,
    created_at: String,
    updated_at: String,
    started_at: Option<String>,
    completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanPreprocessCommandProgress {
    stage: String,
    completed_pages: u32,
    total_pages: u32,
    message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanPreprocessCommandSummary {
    total_pages: u32,
    processed_pages: u32,
    rotated_pages: u32,
    deskewed_pages: u32,
    split_pages: u32,
    cropped_pages: u32,
    blank_edges_cleared_pages: u32,
    elapsed_ms: u64,
    output_path: String,
    preprocess_only: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandRequest {
    input_path: String,
    output_path: Option<String>,
    page_range: Option<String>,
    #[serde(default)]
    language: Option<String>,
    provider: OcrCommandProvider,
    output_strategy: String,
    network_consent_granted: bool,
    privacy_audit_record: Option<OcrCommandPrivacyAuditRecord>,
    quality_check: Option<OcrCommandQualityCheckRequest>,
}

impl OcrCommandRequest {
    fn from_stored(stored: &OcrStoredJob) -> Self {
        Self {
            input_path: stored.input_path.clone(),
            output_path: Some(stored.output_path.clone()),
            page_range: stored.page_range.clone(),
            language: None,
            provider: OcrCommandProvider {
                id: stored.provider_id.clone(),
                provider_type: stored.backend.clone(),
                display_name: None,
                endpoint: None,
                api_key_ref: None,
                enabled: true,
                requires_network_consent: matches!(
                    stored.backend.as_str(),
                    "paddleocr" | "mineru"
                ),
            },
            output_strategy: stored.output_strategy.clone(),
            network_consent_granted: stored.privacy_audit_redacted_is_granted(),
            privacy_audit_record: None,
            quality_check: Some(OcrCommandQualityCheckRequest {
                enabled: stored.quality_check.enabled,
                sample_pages: stored.quality_check.sample_pages.clone(),
                keywords: stored.quality_check.keywords.clone(),
            }),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandProvider {
    id: String,
    #[serde(rename = "type")]
    provider_type: String,
    display_name: Option<String>,
    endpoint: Option<String>,
    api_key_ref: Option<String>,
    enabled: bool,
    requires_network_consent: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandQualityCheckRequest {
    enabled: bool,
    sample_pages: Vec<u32>,
    keywords: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandPrivacyAuditRecord {
    provider_id: String,
    backend: String,
    output_strategy: String,
    is_network_required: bool,
    consent_status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandJob {
    id: String,
    input_path: String,
    output_path: String,
    page_range: Option<String>,
    backend: String,
    provider_id: String,
    status: String,
    output_strategy: String,
    progress: OcrCommandProgress,
    quality_check: OcrCommandQualityCheckRequest,
    quality: Option<OcrStoredQualitySummary>,
    error_message: Option<String>,
    created_at: String,
    updated_at: String,
    started_at: Option<String>,
    completed_at: Option<String>,
    #[serde(default)]
    input_path_summary: ocr_queue::RedactedPathSummary,
    #[serde(default)]
    output_path_summary: ocr_queue::RedactedPathSummary,
    network_consent_granted: bool,
    privacy_audit_redacted: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrCommandProgress {
    stage: String,
    completed_pages: u32,
    total_pages: u32,
    message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrTextExtractionPage {
    page_index: u32,
    text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrTextExtractionResponse {
    pages: Vec<OcrTextExtractionPage>,
    total_pages: u32,
    searchable_pages: u32,
}

impl OcrStoredJob {
    fn privacy_audit_redacted_is_granted(&self) -> bool {
        matches!(self.status.as_str(), "running" | "completed")
    }
}

fn validate_scan_preprocess_request(request: &ScanPreprocessCommandRequest) -> Result<(), String> {
    let input_path = request.input_path.trim();
    if input_path.is_empty() {
        return Err("输入 PDF 路径不能为空。".to_string());
    }
    if !is_pdf_path(Path::new(input_path)) {
        return Err("输入文件必须是 PDF。".to_string());
    }

    if let Some(page_range) = request.page_range.as_ref() {
        if !is_valid_page_range(page_range) {
            return Err("页码范围必须使用正整数或正整数区间，例如 1,3-5。".to_string());
        }
    }

    let options = &request.options;
    if options.output_mode != "preprocess-only" {
        return Err("扫描预处理第一版只支持 preprocess-only 输出。".to_string());
    }
    if !has_enabled_scan_operation(options) {
        return Err("至少需要启用一个扫描预处理动作。".to_string());
    }
    if options.dpi < 72 || options.dpi > 600 {
        return Err("DPI 必须在 72 到 600 之间。".to_string());
    }
    if options.jpeg_quality == 0 || options.jpeg_quality > 100 {
        return Err("JPEG 质量必须在 1 到 100 之间。".to_string());
    }
    if !(0.0..=1.0).contains(&options.rotation_confidence) {
        return Err("旋转置信度必须在 0 到 1 之间。".to_string());
    }
    if options.skew_threshold_degrees < 0.1 || options.skew_threshold_degrees > 5.0 {
        return Err("倾斜阈值必须在 0.1 到 5 度之间。".to_string());
    }
    if options.max_deskew_degrees < 0.3 || options.max_deskew_degrees > 15.0 {
        return Err("最大微倾斜角必须在 0.3 到 15 度之间。".to_string());
    }
    if options.parallel_jobs > 64 {
        return Err("并行处理数必须为 0 到 64；0 表示自动。".to_string());
    }
    if options.chunk_pages > 500 {
        return Err("分块页数必须为 0 到 500；0 表示不分块。".to_string());
    }
    if options.blank_edge_margin_px > 200 {
        return Err("清边保留边距必须在 0 到 200 像素之间。".to_string());
    }
    if options.blank_edge_threshold == 0 {
        return Err("空白边阈值必须在 1 到 255 之间。".to_string());
    }

    Ok(())
}

fn validate_ocr_request(request: &OcrCommandRequest) -> Result<(), String> {
    let input_path = request.input_path.trim();
    if input_path.is_empty() {
        return Err("输入 PDF 路径不能为空。".to_string());
    }
    if !is_pdf_path(Path::new(input_path)) {
        return Err("输入文件必须是 PDF。".to_string());
    }

    if request.provider.id.trim().is_empty() {
        return Err("OCR Provider 不能为空。".to_string());
    }
    if !is_supported_ocr_provider(&request.provider.provider_type) {
        return Err("OCR Provider 类型无效。".to_string());
    }
    if !request.provider.enabled {
        return Err(format!(
            "{} 未启用。",
            ocr_provider_display_name(&request.provider)
        ));
    }

    if request.output_strategy != "new-layered-pdf" {
        return Err("OCR bridge 第一版只支持 new-layered-pdf 输出策略。".to_string());
    }

    if let Some(page_range) = request.page_range.as_ref() {
        if !is_valid_page_range(page_range) {
            return Err("页码范围必须使用正整数或正整数区间，例如 1,3-5。".to_string());
        }
    }

    if is_cloud_ocr_provider(&request.provider) {
        if !request.network_consent_granted || !has_current_ocr_privacy_audit(request) {
            return Err("联网 OCR 需要本次隐私确认。".to_string());
        }
        if request
            .provider
            .api_key_ref
            .as_ref()
            .map(|value| value.trim().is_empty())
            .unwrap_or(true)
        {
            return Err(format!(
                "{} 需要配置 apiKeyRef。",
                ocr_provider_display_name(&request.provider)
            ));
        }
        if request
            .provider
            .api_key_ref
            .as_ref()
            .map(|value| !is_safe_api_key_ref(value))
            .unwrap_or(false)
        {
            return Err(format!(
                "{} 的 apiKeyRef 必须使用凭证引用或脱敏占位。",
                ocr_provider_display_name(&request.provider)
            ));
        }
        if !is_allowed_ocr_endpoint(request.provider.endpoint.as_deref()) {
            return Err(format!(
                "{} 需要配置 HTTPS endpoint，本机调试可使用 localhost HTTP。",
                ocr_provider_display_name(&request.provider)
            ));
        }
    }

    // 云端实现发送完整文件；若只选择一些页面，绝不能把全卷作为代替。
    if matches!(request.provider.provider_type.as_str(), "paddleocr" | "mineru")
        && request.page_range.is_some()
    {
        return Err("当前联网 OCR 不能保证仅上传指定页，请先导出所选页为新 PDF。".to_string());
    }

    let input_path = PathBuf::from(input_path);
    let output_path = request
        .output_path
        .as_ref()
        .map(|path| PathBuf::from(path.trim()));
    resolve_ocr_output_path(input_path, output_path)?;

    if let Some(quality_check) = request.quality_check.as_ref() {
        if quality_check.sample_pages.iter().any(|page| *page == 0) {
            return Err("OCR 质量抽查页码必须是正整数。".to_string());
        }
    }

    Ok(())
}

fn has_current_ocr_privacy_audit(request: &OcrCommandRequest) -> bool {
    let Some(audit) = request.privacy_audit_record.as_ref() else {
        return false;
    };

    audit.consent_status == "granted"
        && audit.is_network_required
        && audit.provider_id == request.provider.id
        && audit.backend == request.provider.provider_type
        && audit.output_strategy == request.output_strategy
}

fn resolve_scan_preprocess_output_path(
    input_path: PathBuf,
    output_path: Option<PathBuf>,
) -> Result<PathBuf, String> {
    if !is_pdf_path(&input_path) {
        return Err("输入文件必须是 PDF。".to_string());
    }

    let resolved_output =
        output_path.unwrap_or_else(|| suggest_scan_preprocess_output_path(&input_path));
    if !is_pdf_path(&resolved_output) {
        return Err("输出文件必须是 PDF。".to_string());
    }
    if paths_are_same(&input_path, &resolved_output) {
        return Err("输出 PDF 必须是不同于原始 PDF 的新文件。".to_string());
    }

    Ok(resolved_output)
}

fn resolve_ocr_output_path(
    input_path: PathBuf,
    output_path: Option<PathBuf>,
) -> Result<PathBuf, String> {
    if !is_pdf_path(&input_path) {
        return Err("输入文件必须是 PDF。".to_string());
    }

    let resolved_output = output_path.unwrap_or_else(|| suggest_ocr_output_path(&input_path));
    if !is_pdf_path(&resolved_output) {
        return Err("输出文件必须是 PDF。".to_string());
    }
    if paths_are_same(&input_path, &resolved_output) {
        return Err("输出 PDF 必须是不同于原始 PDF 的新文件。".to_string());
    }

    Ok(resolved_output)
}

fn suggest_scan_preprocess_output_path(input_path: &Path) -> PathBuf {
    let stem = input_path
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("document");
    let output_name = format!("{stem}-preprocessed.pdf");

    input_path
        .parent()
        .map(|parent| parent.join(&output_name))
        .unwrap_or_else(|| PathBuf::from(output_name))
}

fn suggest_ocr_output_path(input_path: &Path) -> PathBuf {
    let stem = input_path
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("document");
    let output_name = format!("{stem}-ocr.pdf");

    input_path
        .parent()
        .map(|parent| parent.join(&output_name))
        .unwrap_or_else(|| PathBuf::from(output_name))
}

fn is_pdf_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

fn paths_are_same(left: &Path, right: &Path) -> bool {
    normalize_path_for_compare(left) == normalize_path_for_compare(right)
}

fn normalize_path_for_compare(path: &Path) -> String {
    let normalized_separators = path.to_string_lossy().trim().replace('\\', "/");
    let (drive_prefix, path_body) = normalized_separators
        .as_bytes()
        .get(1)
        .filter(|byte| **byte == b':')
        .map(|_| (&normalized_separators[..2], &normalized_separators[2..]))
        .unwrap_or(("", normalized_separators.as_str()));
    let is_absolute = path_body.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();

    for part in path_body.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }

        if part == ".." {
            if parts.last().is_some_and(|last_part| *last_part != "..") {
                parts.pop();
            } else if !is_absolute {
                parts.push(part);
            }
            continue;
        }

        parts.push(part);
    }

    let absolute_separator = if is_absolute { "/" } else { "" };
    format!(
        "{}{}{}",
        drive_prefix.to_ascii_lowercase(),
        absolute_separator,
        parts.join("/")
    )
    .trim_end_matches('/')
    .to_ascii_lowercase()
}

fn has_enabled_scan_operation(options: &ScanPreprocessCommandOptions) -> bool {
    options.enhance_scans
        || options.detect_orientation
        || options.deskew
        || options.split_pages
        || options.crop_pages
        || options.trim_blank_edges
}

fn is_supported_ocr_provider(provider_type: &str) -> bool {
    matches!(
        provider_type,
        "rapidocr" | "paddleocr" | "mineru"
    )
}

fn is_cloud_ocr_provider(provider: &OcrCommandProvider) -> bool {
    matches!(provider.provider_type.as_str(), "paddleocr" | "mineru")
        || provider.requires_network_consent
}

fn ocr_provider_display_name(provider: &OcrCommandProvider) -> String {
    provider
        .display_name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or(provider.id.as_str())
        .to_string()
}

fn is_allowed_ocr_endpoint(endpoint: Option<&str>) -> bool {
    let Some(endpoint) = endpoint.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };

    let Ok(parsed) = Url::parse(endpoint) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };

    parsed.scheme() == "https" || (parsed.scheme() == "http" && is_loopback_host(host))
}

fn is_safe_api_key_ref(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.is_empty() || is_credential_reference(trimmed) || is_masked_secret(trimmed)
}

fn is_loopback_host(host: &str) -> bool {
    let normalized = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if normalized == "localhost" {
        return true;
    }

    normalized
        .parse::<IpAddr>()
        .map(|address| address.is_loopback())
        .unwrap_or(false)
}

fn default_ocr_quality_check() -> OcrCommandQualityCheckRequest {
    OcrCommandQualityCheckRequest {
        enabled: false,
        sample_pages: Vec::new(),
        keywords: Vec::new(),
    }
}

fn is_valid_page_range(raw: &str) -> bool {
    let parts = raw
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();

    if parts.is_empty() {
        return false;
    }

    parts.into_iter().all(|part| {
        let range = part.split('-').collect::<Vec<_>>();
        if range.is_empty() || range.len() > 2 {
            return false;
        }

        let Ok(start) = range[0].parse::<u32>() else {
            return false;
        };
        let end = if range.len() == 2 {
            let Ok(end) = range[1].parse::<u32>() else {
                return false;
            };
            end
        } else {
            start
        };

        start > 0 && end >= start
    })
}

fn current_timestamp_string() -> String {
    current_unix_millis().to_string()
}

fn current_unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[allow(dead_code)]
fn empty_redacted_path_summary() -> ocr_queue::RedactedPathSummary {
    empty_path_summary()
}

#[cfg(test)]
mod ocr_bridge_tests {
    use super::*;
    use std::path::PathBuf;

    fn local_provider() -> OcrCommandProvider {
        OcrCommandProvider {
            id: "rapidocr".to_string(),
            provider_type: "rapidocr".to_string(),
            display_name: Some("RapidOCR（本机）".to_string()),
            endpoint: None,
            api_key_ref: None,
            enabled: true,
            requires_network_consent: false,
        }
    }

    fn paddle_provider() -> OcrCommandProvider {
        OcrCommandProvider {
            id: "paddleocr".to_string(),
            provider_type: "paddleocr".to_string(),
            display_name: Some("PaddleOCR".to_string()),
            endpoint: Some("https://ocr.example.test/paddle".to_string()),
            api_key_ref: Some("env:OCR_PADDLE_TOKEN".to_string()),
            enabled: true,
            requires_network_consent: true,
        }
    }

    fn mineru_provider() -> OcrCommandProvider {
        OcrCommandProvider {
            id: "mineru".to_string(),
            provider_type: "mineru".to_string(),
            display_name: Some("MinerU".to_string()),
            endpoint: Some("https://ocr.example.test/mineru".to_string()),
            api_key_ref: Some("env:OCR_MINERU_TOKEN".to_string()),
            enabled: true,
            requires_network_consent: true,
        }
    }

    fn default_ocr_request() -> OcrCommandRequest {
        OcrCommandRequest {
            input_path: "/tmp/faropdf-fixtures/source.pdf".to_string(),
            output_path: None,
            page_range: Some("1,3-5".to_string()),
            language: None,
            provider: local_provider(),
            output_strategy: "new-layered-pdf".to_string(),
            network_consent_granted: false,
            privacy_audit_record: None,
            quality_check: Some(OcrCommandQualityCheckRequest {
                enabled: true,
                sample_pages: vec![1, 3],
                keywords: vec!["合同".to_string()],
            }),
        }
    }

    #[test]
    fn ocr_command_language_is_optional_and_legacy_values_are_tolerated() {
        let request = default_ocr_request();
        let mut json = serde_json::to_value(&request).unwrap();
        json.as_object_mut().unwrap().remove("language");
        let legacy: OcrCommandRequest = serde_json::from_value(json).unwrap();
        assert!(legacy.language.is_none());
        assert!(validate_ocr_request(&legacy).is_ok());
        // The built-in engine picks its own model; a stored legacy value never reaches a CLI.
        let mut english = legacy.clone();
        english.language = Some("eng".to_string());
        assert!(validate_ocr_request(&english).is_ok());
    }

    fn granted_ocr_privacy_audit(provider_id: &str, backend: &str) -> OcrCommandPrivacyAuditRecord {
        OcrCommandPrivacyAuditRecord {
            provider_id: provider_id.to_string(),
            backend: backend.to_string(),
            output_strategy: "new-layered-pdf".to_string(),
            is_network_required: true,
            consent_status: "granted".to_string(),
        }
    }

    #[test]
    fn resolves_default_ocr_output_path_without_overwriting_input_pdf() {
        let output =
            resolve_ocr_output_path(PathBuf::from("/tmp/faropdf-fixtures/source.pdf"), None)
                .expect("output path");

        assert_eq!(
            output,
            PathBuf::from("/tmp/faropdf-fixtures/source-ocr.pdf")
        );
    }

    #[test]
    fn rejects_same_ocr_output_path_without_leaking_the_full_path() {
        let error = resolve_ocr_output_path(
            PathBuf::from("/tmp/faropdf-fixtures/./source.pdf"),
            Some(PathBuf::from("/tmp/faropdf-fixtures/nested/../source.pdf")),
        )
        .expect_err("same output path should fail");

        assert!(error.contains("输出 PDF 必须是不同于原始 PDF 的新文件。"));
        assert!(!error.contains("/tmp/faropdf-fixtures/source.pdf"));
    }

    #[test]
    fn audit_cloud_ocr_rejects_partial_page_upload_before_dispatch() {
        let error_message = "当前联网 OCR 不能保证仅上传指定页，请先导出所选页为新 PDF。";
        for provider in [paddle_provider(), mineru_provider()] {
            let mut request = default_ocr_request();
            request.privacy_audit_record = Some(granted_ocr_privacy_audit(&provider.id, &provider.provider_type));
            request.provider = provider;
            request.network_consent_granted = true;
            assert_eq!(validate_ocr_request(&request).expect_err("partial cloud request must fail closed"), error_message);
            request.page_range = None;
            validate_ocr_request(&request).expect("whole-document cloud request with consent is still allowed");
        }
        validate_ocr_request(&default_ocr_request()).expect("local OCR retains page selection");
    }

    #[test]
    fn rejects_cloud_ocr_without_consent_or_api_key_ref() {
        let mut missing_consent = default_ocr_request();
        missing_consent.provider = paddle_provider();
        missing_consent.network_consent_granted = false;

        let consent_error =
            validate_ocr_request(&missing_consent).expect_err("cloud OCR needs consent");
        assert_eq!(consent_error, "联网 OCR 需要本次隐私确认。");

        let mut missing_key = missing_consent;
        missing_key.network_consent_granted = true;
        missing_key.privacy_audit_record = Some(granted_ocr_privacy_audit("paddleocr", "paddleocr"));
        missing_key.provider.api_key_ref = Some(String::new());

        let key_error = validate_ocr_request(&missing_key).expect_err("cloud OCR needs key ref");
        assert_eq!(key_error, "PaddleOCR 需要配置 apiKeyRef。");
    }

    #[test]
    fn rejects_cloud_ocr_with_legacy_consent_flag_but_no_privacy_audit() {
        let mut request = default_ocr_request();
        request.provider = paddle_provider();
        request.network_consent_granted = true;

        let error = validate_ocr_request(&request).expect_err("cloud OCR needs current audit");

        assert_eq!(error, "联网 OCR 需要本次隐私确认。");
    }

    #[test]
    fn rejects_raw_cloud_api_key_refs() {
        let mut request = default_ocr_request();
        request.provider = paddle_provider();
        request.network_consent_granted = true;
        request.privacy_audit_record = Some(granted_ocr_privacy_audit("paddleocr", "paddleocr"));
        request.provider.api_key_ref = Some("paddle-secret-123456".to_string());

        let error = validate_ocr_request(&request).expect_err("raw key should fail");

        assert_eq!(error, "PaddleOCR 的 apiKeyRef 必须使用凭证引用或脱敏占位。");
    }

    #[test]
    fn rejects_remote_http_ocr_endpoints_but_allows_loopback_http() {
        let mut request = default_ocr_request();
        request.provider = paddle_provider();
        request.network_consent_granted = true;
        request.privacy_audit_record = Some(granted_ocr_privacy_audit("paddleocr", "paddleocr"));
        request.provider.endpoint = Some("http://ocr.example.test/paddle".to_string());

        let error = validate_ocr_request(&request).expect_err("remote http should fail");

        assert_eq!(
            error,
            "PaddleOCR 需要配置 HTTPS endpoint，本机调试可使用 localhost HTTP。"
        );

        request.provider.endpoint = Some("http://127.0.0.1:8080/paddle".to_string());
        request.page_range = None;

        validate_ocr_request(&request).expect("loopback http is allowed for debug");
    }

    #[test]
    fn rejects_mineru_spoofed_127_http_endpoint() {
        let mut request = default_ocr_request();
        request.provider = mineru_provider();
        request.network_consent_granted = true;
        request.privacy_audit_record = Some(granted_ocr_privacy_audit("mineru", "mineru"));
        request.provider.endpoint = Some("http://127.evil.example/mineru".to_string());

        let error =
            validate_ocr_request(&request).expect_err("spoofed 127 hostname should fail");

        assert_eq!(
            error,
            "MinerU 需要配置 HTTPS endpoint，本机调试可使用 localhost HTTP。"
        );
    }

    #[test]
    fn rejects_invalid_ocr_quality_sample_pages() {
        let mut request = default_ocr_request();
        request.quality_check = Some(OcrCommandQualityCheckRequest {
            enabled: true,
            sample_pages: vec![0, 2],
            keywords: Vec::new(),
        });

        let error = validate_ocr_request(&request).expect_err("zero sample page should fail");

        assert_eq!(error, "OCR 质量抽查页码必须是正整数。");
    }

    #[test]
    fn rejects_invalid_ocr_page_range() {
        let mut request = default_ocr_request();
        request.page_range = Some("5-2".to_string());

        let error = validate_ocr_request(&request).expect_err("invalid page range should fail");

        assert_eq!(error, "页码范围必须使用正整数或正整数区间，例如 1,3-5。");
    }

    #[test]
    fn redact_path_summary_keeps_fingerprint_but_hides_value() {
        let summary = redact_path("/tmp/secret.pdf");
        assert_eq!(summary.kind, "local-pdf");
        assert_eq!(summary.redacted, "[path].pdf");
        assert!(!summary.fingerprint.is_empty());
    }

    #[test]
    fn stored_to_command_job_preserves_status_and_progress() {
        let stored = OcrStoredJob {
            id: "ocr-1".to_string(),
            input_path: "/tmp/source.pdf".to_string(),
            input_path_summary: redact_path("/tmp/source.pdf"),
            output_path: "/tmp/source-ocr.pdf".to_string(),
            output_path_summary: redact_path("/tmp/source-ocr.pdf"),
            page_range: None,
            backend: "rapidocr".to_string(),
            provider_id: "rapidocr".to_string(),
            status: "running".to_string(),
            output_strategy: "new-layered-pdf".to_string(),
            progress: OcrStoredProgress {
                stage: "running-provider".to_string(),
                completed_pages: 0,
                total_pages: 0,
                message: Some("执行中".to_string()),
            },
            quality_check: OcrStoredQualityCheck {
                enabled: false,
                sample_pages: Vec::new(),
                keywords: Vec::new(),
            },
            quality: None,
            error_message: None,
            created_at: "1000".to_string(),
            updated_at: "1000".to_string(),
            started_at: Some("1000".to_string()),
            completed_at: None,
        };
        let request = default_ocr_request();
        let job = stored_to_command_job(&stored, &request);
        assert_eq!(job.id, "ocr-1");
        assert_eq!(job.status, "running");
        assert_eq!(job.progress.stage, "running-provider");
        assert_eq!(job.started_at, Some("1000".to_string()));
        assert!(job.completed_at.is_none());
    }
}

#[cfg(test)]
mod set_pdf_producer_tests {
    use super::*;
    use lopdf::Document as LopdfDocument;
    use std::path::PathBuf;

    fn temp_pdf_with_producer(producer: Option<&str>) -> PathBuf {
        temp_pdf_with_producer_labeled(producer, "test")
    }

    fn temp_pdf_with_producer_labeled(producer: Option<&str>, label: &str) -> PathBuf {
        use lopdf::{dictionary, Object};
        let mut path = std::env::temp_dir();
        path.push(format!(
            "faropdf-producer-{label}-{}.pdf",
            ocr_queue::current_iso_timestamp()
        ));
        let mut doc = LopdfDocument::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![Object::Reference(page_id)],
            "Count" => 1,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        if let Some(p) = producer {
            let info_id = doc.add_object(dictionary! {
                "Producer" => Object::string_literal(p),
            });
            doc.trailer.set("Info", info_id);
        }
        doc.compress();
        // 强制用经典 CrossReferenceTable（lopdf 0.33 默认 CrossReferenceStream 在 save→load 往返时
        // 触发 "Invalid cross-reference table"；table 格式往返兼容）
        doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
        doc.save(&path).unwrap();
        path
    }

    fn read_producer(path: &Path) -> Option<String> {
        let doc = LopdfDocument::load(path).unwrap();
        let info_ref = doc.trailer.get(b"Info").ok()?;
        if let lopdf::Object::Reference(r) = info_ref {
            let info_obj = doc.objects.get(r)?;
            if let lopdf::Object::Dictionary(dict) = info_obj {
                if let Ok(producer_obj) = dict.get(b"Producer") {
                    if let lopdf::Object::String(bytes, _) = producer_obj {
                        return Some(String::from_utf8_lossy(bytes).to_string());
                    }
                }
            }
        }
        None
    }

    #[test]
    fn set_pdf_producer_overwrites_existing() {
        let src = temp_pdf_with_producer_labeled(Some("original-producer"), "overwrite");
        let request = serde_json::json!({
            "input_path": src.to_string_lossy(),
            "producer": "FaroPDF",
        });
        let result = set_pdf_producer(request).unwrap();
        let out_path = result.get("path").unwrap().as_str().unwrap();
        let producer = read_producer(std::path::Path::new(out_path));
        assert_eq!(producer.as_deref(), Some("FaroPDF"));
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(out_path);
    }

    #[test]
    fn set_pdf_producer_creates_info_if_missing() {
        let src = temp_pdf_with_producer_labeled(None, "missing");
        let request = serde_json::json!({
            "input_path": src.to_string_lossy(),
            "producer": "FaroPDF",
        });
        let result = set_pdf_producer(request).unwrap();
        let out_path = result.get("path").unwrap().as_str().unwrap();
        let producer = read_producer(std::path::Path::new(out_path));
        assert_eq!(producer.as_deref(), Some("FaroPDF"));
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(out_path);
    }

    #[test]
    fn set_pdf_producer_rejects_empty() {
        let src = temp_pdf_with_producer(Some("x"));
        let request = serde_json::json!({
            "input_path": src.to_string_lossy(),
            "producer": "   ",
        });
        let result = set_pdf_producer(request);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Producer 不能为空"));
        let _ = std::fs::remove_file(&src);
    }

    #[test]
    fn set_pdf_producer_rejects_missing_file() {
        let request = serde_json::json!({
            "input_path": "/nonexistent/path/file.pdf",
            "producer": "FaroPDF",
        });
        let result = set_pdf_producer(request);
        assert!(result.is_err());
    }

    #[test]
    fn set_pdf_producer_default_faropdf() {
        let src = temp_pdf_with_producer_labeled(Some("old"), "default");
        let request = serde_json::json!({
            "input_path": src.to_string_lossy(),
        });
        let result = set_pdf_producer(request).unwrap();
        let out_path = result.get("path").unwrap().as_str().unwrap();
        let producer = read_producer(std::path::Path::new(out_path));
        assert_eq!(producer.as_deref(), Some("FaroPDF"));
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(out_path);
    }
}


#[cfg(test)]
mod scan_preprocess_tests {
    use super::*;
    use crate::scan_preprocess::{
        RedactedPathSummary, ScanPreprocessStoredJob, ScanPreprocessStoredProgress,
        ScanPreprocessStoredSummary, stored_options_default,
    };
    use std::path::PathBuf;

    fn default_scan_options() -> ScanPreprocessCommandOptions {
        ScanPreprocessCommandOptions {
            enhance_scans: true,
            detect_orientation: true,
            deskew: true,
            split_pages: false,
            crop_pages: false,
            trim_blank_edges: false,
            output_mode: "preprocess-only".to_string(),
            dpi: 300,
            jpeg_quality: 90,
            skew_threshold_degrees: 0.3,
            rotation_confidence: 0.5,
            max_deskew_degrees: 5.0,
            blank_edge_margin_px: 10,
            blank_edge_threshold: 254,
            parallel_jobs: 1,
            chunk_pages: 0,
            preserve_original_page_size: true,
        }
    }

    #[test]
    fn resolves_default_output_path_without_overwriting_input_pdf() {
        let output = resolve_scan_preprocess_output_path(
            PathBuf::from("/tmp/faropdf-fixtures/source.pdf"),
            None,
        )
        .expect("output path");

        assert_eq!(
            output,
            PathBuf::from("/tmp/faropdf-fixtures/source-preprocessed.pdf")
        );
    }

    #[test]
    fn rejects_same_output_path_without_leaking_the_full_path() {
        let error = resolve_scan_preprocess_output_path(
            PathBuf::from("/tmp/faropdf-fixtures/./source.pdf"),
            Some(PathBuf::from("/tmp/faropdf-fixtures/nested/../source.pdf")),
        )
        .expect_err("same output path should fail");

        assert!(error.contains("输出 PDF 必须是不同于原始 PDF 的新文件。"));
        assert!(!error.contains("/tmp/faropdf-fixtures/source.pdf"));
    }

    #[test]
    fn rejects_invalid_blank_edge_threshold() {
        let mut request = ScanPreprocessCommandRequest {
            input_path: "/tmp/faropdf-fixtures/source.pdf".to_string(),
            output_path: None,
            page_range: None,
            options: default_scan_options(),
        };
        request.options.blank_edge_threshold = 0;

        let error = validate_scan_preprocess_request(&request)
            .expect_err("zero blank edge threshold should fail");

        assert_eq!(error, "空白边阈值必须在 1 到 255 之间。");
    }

    #[test]
    fn scan_stored_to_command_job_converts_real_processed_state() {
        let stored = ScanPreprocessStoredJob {
            id: "scan-1".to_string(),
            input_path: "/tmp/source.pdf".to_string(),
            input_path_summary: RedactedPathSummary {
                kind: "local-pdf".to_string(),
                fingerprint: "deadbeef".to_string(),
                redacted: "[path].pdf".to_string(),
            },
            output_path: "/tmp/source-preprocessed.pdf".to_string(),
            output_path_summary: RedactedPathSummary {
                kind: "local-pdf".to_string(),
                fingerprint: "cafef00d".to_string(),
                redacted: "[path].pdf".to_string(),
            },
            page_range: Some("1,3-5".to_string()),
            options: stored_options_default(),
            status: "completed".to_string(),
            progress: ScanPreprocessStoredProgress {
                stage: "completed".to_string(),
                completed_pages: 2,
                total_pages: 2,
                message: Some("处理完成".to_string()),
            },
            summary: Some(ScanPreprocessStoredSummary {
                total_pages: 2,
                processed_pages: 2,
                rotated_pages: 0,
                deskewed_pages: 0,
                split_pages: 0,
                cropped_pages: 1,
                blank_edges_cleared_pages: 1,
                elapsed_ms: 1234,
                output_path: "/tmp/source-preprocessed.pdf".to_string(),
                preprocess_only: true,
            }),
            error_message: None,
            created_at: "1000".to_string(),
            updated_at: "1234".to_string(),
            started_at: Some("1001".to_string()),
            completed_at: Some("1234".to_string()),
        };

        let command_job = scan_stored_to_command_job(&stored);
        assert_eq!(command_job.id, "scan-1");
        assert_eq!(command_job.status, "completed");
        assert_eq!(command_job.progress.completed_pages, 2);
        assert_eq!(command_job.progress.total_pages, 2);
        assert_eq!(command_job.summary.blank_edges_cleared_pages, 1);
        assert_eq!(command_job.started_at, Some("1001".to_string()));
        assert_eq!(command_job.completed_at, Some("1234".to_string()));
    }
}

#[cfg(test)]
mod ocr_e2e_tests {
    //! ISS-007 端到端联调（DEC-044）— Rust 侧集成测试。
    //!
    //! 把 `OcrJobQueue`（持久化）+ `dispatch_ocr`（真实子进程）+ `extract_pdf_text`（pdftotext）
    //! 串成一条真实链路，覆盖：
    //!   - 用 lopdf 生成 1 页 A4 fixture（无文字层，模拟扫描件）
    //!   - 调用 `dispatch_ocr` + `OcrDispatchBackend::RapidOcr` 真实跑内置识别运行时
    //!   - `OcrJobQueue.upsert` 持久化 running / reload 状态
    //!   - `extract_pdf_text` 抽取文字层并按页索引返回
    //!   - `summarize_extracted_pages` 生成 searchable_pages 摘要
    //!
    //! 跳过条件：本机缺可用的 Python 运行时、模型目录（`FAROPDF_OCR_MODEL_DIR`）或 `pdftotext` 时整体跳过。
    use super::*;
    use lopdf::dictionary;
    use lopdf::{Document as LopdfDocument, Object};
    use std::env;
    use std::path::PathBuf;
    use std::process::Command;

    fn tools_available() -> bool {
        let runtime_ok = test_runtime().is_some();
        let pdftotext_ok = Command::new("pdftotext")
            .arg("-v")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !runtime_ok || !pdftotext_ok {
            eprintln!("[ocr_e2e_tests] skipping: runtime_ok={runtime_ok} pdftotext_ok={pdftotext_ok}");
        }
        runtime_ok && pdftotext_ok
    }

    /// Real interpreter + embedded package + models from `FAROPDF_OCR_MODEL_DIR`; None when unavailable.
    fn test_runtime() -> Option<ocr_runtime::OcrRuntimePaths> {
        let model_dir = PathBuf::from(env::var("FAROPDF_OCR_MODEL_DIR").ok()?);
        let python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())?;
        let root = temp_dir("runtime");
        std::fs::create_dir_all(&root).ok()?;
        let package_parent = ocr_runtime::materialise_package(&root).ok()?;
        let ready = Command::new(&python)
            .args(["-m", ocr_runtime::RUNTIME_PACKAGE_DIR, "check", "--model-dir", &model_dir.to_string_lossy(), "--report", &root.join("check.json").to_string_lossy()])
            .current_dir(&package_parent)
            .env("PYTHONPATH", ocr_runtime::python_path_env(&root.join("python")))
            .status()
            .ok()?
            .success();
        if !ready {
            return None;
        }
        Some(ocr_runtime::OcrRuntimePaths { python, model_dir, package_parent, site_dir: root.join("python") })
    }

    fn temp_dir(label: &str) -> PathBuf {
        let mut path = env::temp_dir();
        let unique = format!(
            "faropdf-ocr-e2e-{label}-{}",
            ocr_queue::current_iso_timestamp()
        );
        path.push(unique);
        path
    }

    /// 复用前端 vitest 同一份 fixture（`tests/fixtures/ocr/generate-scan-fixture.mjs`
    /// 产物），保证 Rust 与前端 e2e 用完全相同的扫描件基准。
    /// 该 fixture 由 Node + pdf-lib 生成，包含预渲染 PNG，无 PDF 文字层。
    /// 路径解析以 src-tauri/Cargo.toml 为基准，回溯到项目根。
    fn resolve_javascript_fixture() -> Option<PathBuf> {
        // `cargo test` 的工作目录是 `src-tauri/`（即 Cargo.toml 所在目录），
        // 所以回溯两级到项目根。`cargo test --manifest-path ...` 也保持同样
        // 语义。
        let mut project_root = env::current_dir().ok()?;
        if project_root.ends_with("src-tauri") {
            project_root.pop();
        }
        let candidate = project_root.join("tests/fixtures/ocr/scan-only-sample.pdf");
        if candidate.exists() {
            Some(candidate)
        } else {
            None
        }
    }

    fn unique_job_id() -> String {
        format!("ocr-e2e-{}", ocr_queue::current_iso_timestamp())
    }

    fn running_stored_job(id: &str, input_path: &str, output_path: &str) -> OcrStoredJob {
        OcrStoredJob {
            id: id.to_string(),
            input_path: input_path.to_string(),
            input_path_summary: redact_path(input_path),
            output_path: output_path.to_string(),
            output_path_summary: redact_path(output_path),
            page_range: None,
            backend: "rapidocr".to_string(),
            provider_id: "rapidocr".to_string(),
            status: "running".to_string(),
            output_strategy: "new-layered-pdf".to_string(),
            progress: OcrStoredProgress {
                stage: "running-provider".to_string(),
                completed_pages: 0,
                total_pages: 0,
                message: Some("running".to_string()),
            },
            quality_check: OcrStoredQualityCheck {
                enabled: true,
                sample_pages: vec![1],
                keywords: vec!["OCR".to_string()],
            },
            quality: None,
            error_message: None,
            created_at: ocr_queue::current_iso_timestamp(),
            updated_at: ocr_queue::current_iso_timestamp(),
            started_at: Some(ocr_queue::current_iso_timestamp()),
            completed_at: None,
        }
    }

    #[test]
    fn audit_cancel_inflight_cloud_ocr_stops_before_response_and_never_publishes() {
        use std::{io::{Read, Write}, net::TcpListener, sync::mpsc, time::{Duration, Instant}};
        const PDF: &[u8] = include_bytes!("../../tests/fixtures/expert/reference.pdf");
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("source.pdf");
        let output = dir.path().join("result.pdf");
        std::fs::write(&input, PDF).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (ready_tx, ready_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(connection) => break connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(Instant::now() < deadline, "curl failed to reach local mock");
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("mock accept failed: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut bytes = Vec::new();
            let mut chunk = [0; 4096];
            let header_end = loop {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(index) = bytes.windows(4).position(|slice| slice == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&bytes[..header_end]).to_ascii_lowercase();
            let content_length = headers.lines().find_map(|line| line.strip_prefix("content-length:"))
                .unwrap().trim().parse::<usize>().unwrap();
            if headers.contains("expect: 100-continue") {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").unwrap();
            }
            while bytes.len() < header_end + content_length {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
            }
            ready_tx.send(()).unwrap();
            let _ = release_rx.recv_timeout(Duration::from_secs(5));
            // Cancellation should close/kill the local client long before this response.
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", PDF.len());
            let _ = stream.write_all(PDF);
        });
        let job_id = "audit-cancel-cloud".to_string();
        let mut stored = running_stored_job(&job_id, input.to_str().unwrap(), output.to_str().unwrap());
        stored.backend = "paddleocr".into();
        stored.provider_id = "paddleocr".into();
        stored.quality_check.enabled = false;
        let quality = stored.quality_check.clone();
        let queue = OcrJobQueueState(std::sync::Arc::new(Mutex::new(OcrJobQueue::new(dir.path().join("queue.json")))));
        queue.0.lock().unwrap().upsert(stored).unwrap();
        let dispatch = OcrDispatchRequest {
            backend: OcrDispatchBackend::PaddleOcr,
            input_path: input.to_string_lossy().into_owned(),
            output_path: output.to_string_lossy().into_owned(),
            page_range: None,
            endpoint: Some(endpoint),
            api_key: Some("mock-value".into()),
            runtime: None,
        };
        let running_queue = queue.clone();
        let running_id = job_id.clone();
        let (done_tx, done_rx) = mpsc::channel();
        let runner = std::thread::spawn(move || {
            tauri::async_runtime::block_on(run_ocr_job(running_queue, running_id, dispatch, quality, "Mock OCR".into()));
            let _ = done_tx.send(());
        });

        ready_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let cancelled = queue.0.lock().unwrap().cancel(&job_id).unwrap().unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert!(cancelled.progress.message.as_deref().unwrap().contains("远端处理状态未知"));
        let stopped_before_response = done_rx.recv_timeout(Duration::from_secs(2)).is_ok();
        let _ = release_tx.send(());
        runner.join().unwrap();
        server.join().unwrap();
        let final_job = queue.0.lock().unwrap().get(&job_id).unwrap();
        assert!(stopped_before_response, "cancelled OCR must not wait for network response");
        assert_eq!(final_job.status, "cancelled");
        assert!(!output.exists(), "cancelled OCR must not publish a result");
        assert_eq!(std::fs::read(&input).unwrap(), PDF);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn full_ocr_pipeline_runs_builtin_rapidocr_then_extracts_text_via_pdftotext() {
        if !tools_available() {
            return;
        }
        let Some(fixture_source) = resolve_javascript_fixture() else {
            eprintln!(
                "[ocr_e2e_tests] skipping: tests/fixtures/ocr/scan-only-sample.pdf 不存在；先跑 `node tests/fixtures/ocr/generate-scan-fixture.mjs`"
            );
            return;
        };

        let dir = temp_dir("pipeline");
        std::fs::create_dir_all(&dir).expect("mkdir temp");
        // 把前端 fixture 复制到 temp 目录，避免修改源文件
        let input = dir.join("scan-only.pdf");
        let output = dir.join("scan-only-ocr.pdf");
        let queue_path = dir.join("ocr-jobs.json");
        std::fs::copy(&fixture_source, &input).expect("copy fixture");

        // 1) dispatch_ocr 真实跑内置 RapidOCR 运行时
        let dispatch_request = OcrDispatchRequest {
            backend: OcrDispatchBackend::RapidOcr,
            input_path: input.to_string_lossy().to_string(),
            output_path: output.to_string_lossy().to_string(),
            page_range: None,
            endpoint: None,
            api_key: None,
            runtime: test_runtime(),
        };
        let result = dispatch_ocr(&dispatch_request).expect("dispatch_ocr should succeed");
        assert!(output.exists(), "OCR output should exist");
        assert!(
            result.output_size_bytes > 0,
            "output size must be > 0 (got {})",
            result.output_size_bytes
        );

        // 2) extract_pdf_text 抽文字层
        let pages = extract_pdf_text(&output).expect("pdftotext should succeed");
        assert_eq!(pages.len(), 2, "2 page fixture should yield 2 extracted pages");
        let summary = summarize_extracted_pages(&pages);
        assert_eq!(summary.total_pages, 2);
        // fixture 含预渲染文字，OCR 后 2 页都应该有文字
        assert_eq!(summary.searchable_pages, 2);
        assert!(pages.iter().all(|page| page.text.contains("OCR")));

        // 3) OcrJobQueue 持久化：upsert + reload 验证完整字段
        let queue = OcrJobQueue::new(queue_path.clone());
        let job_id = unique_job_id();
        let mut stored = running_stored_job(
            &job_id,
            &input.to_string_lossy(),
            &output.to_string_lossy(),
        );
        // OCR 实际已完成，先把状态写为 completed，避开 reconcile 把它改成 cancelled
        stored.status = "completed".to_string();
        stored.progress.stage = "completed".to_string();
        stored.progress.completed_pages = 2;
        stored.progress.total_pages = 2;
        stored.progress.message = Some("OCR 完成".to_string());
        stored.completed_at = Some(ocr_queue::current_iso_timestamp());
        queue.upsert(stored.clone()).expect("upsert completed");
        let restored = OcrJobQueue::new(queue_path);
        let loaded = restored.get(&job_id).expect("job should reload");
        assert_eq!(loaded.status, "completed");
        assert_eq!(loaded.backend, "rapidocr");
        assert_eq!(loaded.input_path_summary.kind, "local-pdf");
        assert!(!loaded.input_path_summary.fingerprint.is_empty());
        assert_eq!(loaded.progress.completed_pages, 2);
        assert_eq!(loaded.progress.total_pages, 2);
    }
}

#[cfg(test)]
mod password_command_error_tests {
    //! ISS-071 阶段 3：set/remove password 改返 `Result<_, AppError>` 后，
    //! 校验错误结构包含 `code` 字段，前端 `normalizeError` 能正确分类。
    use super::*;

    #[test]
    fn set_pdfpassword_empty_owner_password_invalid_input() {
        let result = set_pdfpassword(serde_json::json!({
            "input_path": "/tmp/whatever.pdf",
            "user_password": "x",
            "owner_password": "",
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::InvalidInput);
        assert!(err.message.contains("拥有者密码"));
    }

    #[test]
    fn set_pdfpassword_real_encryption_writes_secured_pdf() {
        // ISS-064 阶段 2：构造未加密 PDF → set 密码 → 验证输出 is_encrypted=true
        // → decrypt 验证 user_password 正确。
        use lopdf::{dictionary, Object};
        let mut path = std::env::temp_dir();
        path.push(format!("faropdf-set-pwd-{}.pdf", ocr_queue::current_iso_timestamp()));
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![Object::Reference(page_id)],
            "Count" => 1,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        // 补 /ID（lopdf 默认不写，encrypt 算法要求存在）
        doc.trailer.set("ID", vec![Object::string_literal("<01234567890abcdef>".to_string()), Object::string_literal("<01234567890abcdef>".to_string())]);
        doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
        doc.save(&path).expect("save source should succeed");

        let result = set_pdfpassword(serde_json::json!({
            "input_path": path.to_string_lossy(),
            "user_password": "user-secret",
            "owner_password": "owner-secret",
        }));
        let out_path = match &result {
            Ok(v) => v.get("path").unwrap().as_str().unwrap().to_string(),
            Err(e) => panic!("set_pdfpassword 失败: {:?}", e),
        };
        let _ = std::fs::remove_file(&path);

        // 验证输出文件已加密
        let out_doc = Document::load(&out_path).expect("load output should succeed");
        assert!(out_doc.is_encrypted(), "output 应该是已加密 PDF");

        // 验证 user_password 可以解密
        let mut decrypted = out_doc.clone();
        assert!(
            decrypted.decrypt("user-secret").is_ok(),
            "user_password 应该能解密"
        );
        let _ = std::fs::remove_file(&out_path);
    }

    #[test]
    fn remove_pdfpassword_file_not_found_app_error() {
        let result = remove_pdfpassword(serde_json::json!({
            "input_path": "/nonexistent/path/file.pdf",
            "user_password": "anything",
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::FileNotFound);
        assert!(err.message.contains("文件不存在"));
        // basename 脱敏（DEC-102 P0-1）：context.path 形如 [path:file.pdf]
        let path = err.context.get("path").expect("context.path 必填");
        assert!(path.starts_with("[path:"));
        assert!(!path.contains("/nonexistent"));
    }

    #[test]
    fn remove_pdfpassword_empty_password_invalid_input() {
        let result = remove_pdfpassword(serde_json::json!({
            "input_path": "/tmp/whatever.pdf",
            "user_password": "",
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::InvalidInput);
        assert!(err.message.contains("用户密码"));
    }

    #[test]
    fn remove_pdfpassword_empty_input_path_file_not_found() {
        // input_path 为空 → 路径不存在 → FileNotFound（"文件不存在: [path:unknown]"）
        let result = remove_pdfpassword(serde_json::json!({
            "input_path": "",
            "user_password": "x",
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::FileNotFound);
    }

    #[test]
    fn remove_pdfpassword_wrong_password_decryption_error() {
        // ISS-064 阶段 2：lopdf 0.41 + Aes128CryptFilter 真实加密可用，构造加密 PDF → 错误密码 → DecryptionError。
        use lopdf::{dictionary, Object};
        let mut path = std::env::temp_dir();
        path.push(format!("faropdf-rm-pwd-{}.pdf", ocr_queue::current_iso_timestamp()));
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![Object::Reference(page_id)],
            "Count" => 1,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        // 补 /ID
        doc.trailer.set("ID", vec![Object::string_literal("<01234567890abcdef>".to_string()), Object::string_literal("<01234567890abcdef>".to_string())]);
        // 用 lopdf 0.41 真实加密
        let crypt_filter: std::sync::Arc<dyn lopdf::encryption::crypt_filters::CryptFilter> =
            std::sync::Arc::new(lopdf::encryption::crypt_filters::Aes128CryptFilter);
        let version = lopdf::EncryptionVersion::V4 {
            document: &doc,
            encrypt_metadata: true,
            crypt_filters: std::collections::BTreeMap::from([(b"StdCF".to_vec(), crypt_filter)]),
            stream_filter: b"StdCF".to_vec(),
            string_filter: b"StdCF".to_vec(),
            owner_password: "correct-owner",
            user_password: "correct-user",
            permissions: lopdf::Permissions::all(),
        };
        let state = lopdf::EncryptionState::try_from(version).unwrap();
        doc.encrypt(&state).expect("encrypt should succeed");
        doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
        doc.save(&path).expect("save should succeed");

        let result = remove_pdfpassword(serde_json::json!({
            "input_path": path.to_string_lossy(),
            "user_password": "wrong-pwd",
        }));
        let _ = std::fs::remove_file(&path);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::DecryptionError);
        assert!(err.message.contains("密码错误"));
    }

    #[test]
    fn remove_pdfpassword_not_encrypted_invalid_input() {
        // 构造未加密 PDF → "PDF 没有设置密码，无需移除。"
        use lopdf::{dictionary, Object};
        let mut path = std::env::temp_dir();
        path.push(format!("faropdf-rm-pwd-ne-{}.pdf", ocr_queue::current_iso_timestamp()));
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![Object::Reference(page_id)],
            "Count" => 1,
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), Object::Integer(595), Object::Integer(842)],
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
        doc.save(&path).expect("save should succeed");

        let result = remove_pdfpassword(serde_json::json!({
            "input_path": path.to_string_lossy(),
            "user_password": "anything",
        }));
        let _ = std::fs::remove_file(&path);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::InvalidInput);
        assert!(err.message.contains("没有设置密码"));
    }
}

#[cfg(test)]
mod read_pdf_file_command_tests {
    //! ISS-NEW-M M5：read_pdf_file_from_path 迁移到 `Result<_, AppError>` 后，
    //! 校验 io::ErrorKind → ErrCode 映射（NotFound/PermissionDenied/其他）与脱敏 context。
    //! PermissionDenied 的纯文件系统单测在跨平台 CI 上 flaky（chmod 行为差异），
    //! 其映射正确性由 error.rs 的 from_io_error_maps_kind 保证，这里聚焦 command 层。
    use super::*;

    #[test]
    fn diagnostic_response_keeps_exact_previous_json_body() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        #[derive(Serialize)]
        struct Previous {
            bytes: Vec<u8>,
            name: String,
            path: String,
        }
        let before = Previous {
            bytes: vec![0, 9, 10, 99, 100, 255],
            name: "合成\"样本.pdf".into(),
            path: "/synthetic/合成\"样本.pdf".into(),
        };
        let expected = serde_json::to_string(&before).unwrap();
        let response = NativePdfFileResponse {
            bytes: before.bytes,
            name: before.name,
            path: before.path,
            read_elapsed: None,
        };
        match response.body().unwrap() {
            InvokeResponseBody::Json(actual) => assert_eq!(actual, expected),
            InvokeResponseBody::Raw(_) => panic!("must retain JSON IPC"),
        }
    }

    #[test]
    fn empty_path_returns_invalid_input() {
        let result = read_pdf_file_from_path("   ".to_string());
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::InvalidInput);
        assert!(err.message.contains("未选择"));
    }

    #[test]
    fn non_pdf_extension_returns_invalid_input() {
        let result = read_pdf_file_from_path("/tmp/notes.txt".to_string());
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::InvalidInput);
        assert!(err.message.contains("PDF"));
    }

    #[test]
    fn missing_pdf_returns_file_not_found_with_redacted_path() {
        let result = read_pdf_file_from_path("/tmp/faropdf-does-not-exist-2026.pdf".to_string());
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert_eq!(err.code, ErrCode::FileNotFound);
        // 脱敏 context：path 应是 [path:<basename>] 形态，不含完整路径
        let path_ctx = err.context.get("path").expect("context.path 必填");
        assert!(path_ctx.starts_with("[path:"), "path 应脱敏: {path_ctx}");
        assert!(
            !path_ctx.contains("/tmp/faropdf-does-not-exist-2026"),
            "不应泄露完整路径: {path_ctx}"
        );
    }

    #[test]
    fn readable_temp_pdf_returns_bytes() {
        use std::io::Write;
        // 用 std::env::temp_dir 手动管理临时文件，避免引入 tempfile 依赖。
        let unique = format!(
            "faropdf-test-{}-{}.pdf",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let pdf_path = std::env::temp_dir().join(&unique);
        {
            let mut f = std::fs::File::create(&pdf_path).expect("create temp pdf");
            f.write_all(b"%PDF-1.4\n%eof\n").expect("write");
            f.flush().expect("flush");
        }

        let result = read_pdf_file_from_path(pdf_path.to_string_lossy().to_string());
        // 清理临时文件（无论测试成败）
        let _ = std::fs::remove_file(&pdf_path);

        assert!(result.is_ok(), "应成功读取: {:?}", result.err());
        let resp = result.unwrap();
        assert!(!resp.bytes.is_empty());
        assert!(resp.name.ends_with(".pdf"));
    }
}
