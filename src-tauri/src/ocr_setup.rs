//! First-run OCR module setup: installs the Python dependencies into a managed directory and
//! downloads the three ONNX models with resumable progress, SHA-256 verification and cancel.

use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::ocr_runtime::{environment_status, materialise_package, ocr_paths, python_candidates, python_path_env, RUNTIME_PACKAGE_DIR};

// Direct dependencies are pinned to exact versions so a first-run install is
// reproducible and a compromised or breaking upstream release cannot flow in
// silently; `--upgrade` is deliberately not passed. rapidocr is pinned to the
// release whose model registry (file names, sizes, SHA-256) is embedded in
// `faropdf_ocr.models`. The other pins are the newest releases inside the
// previously declared ranges for each supported Python tier (onnxruntime
// 1.32 needs Python >= 3.11 and has no Intel-macOS wheel, so Python 3.10 and
// Intel Macs stay on the last compatible 1.23.2). Transitive dependencies of
// rapidocr (opencv, numpy, ...) are still resolved by pip: `--require-hashes`
// would need a per-platform hash lock for the whole tree, which is not yet in
// place, so hash verification remains NOT_VERIFIED / future work.
const PIP_PACKAGES: &[&str] = &[
    "rapidocr==3.9.2",
    "onnxruntime==1.32.0; python_version >= \"3.11\" and (sys_platform != \"darwin\" or platform_machine != \"x86_64\")",
    "onnxruntime==1.23.2; python_version == \"3.10\" or (python_version >= \"3.11\" and sys_platform == \"darwin\" and platform_machine == \"x86_64\")",
    "onnxruntime==1.19.2; python_version < \"3.10\"",
    "pymupdf==1.28.2; python_version >= \"3.10\"",
    "pymupdf==1.25.5; python_version < \"3.10\"",
    "pillow==13.0.0; python_version >= \"3.11\"",
    "pillow==12.3.0; python_version == \"3.10\"",
    "pillow==11.3.0; python_version < \"3.10\"",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SetupItem {
    pub id: String,
    pub label: String,
    pub status: String,
    pub received: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SetupSnapshot {
    pub status: String,
    pub stage: String,
    pub title: String,
    pub detail: String,
    pub received: u64,
    pub total: u64,
    pub items: Vec<SetupItem>,
    pub error: Option<String>,
    /// Ready environment captured by the host when the setup finishes, so the panel
    /// unlocks without a second IPC that could race the setup thread's final check.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub environment: Option<crate::ocr_runtime::OcrEnvironment>,
}

impl SetupSnapshot {
    fn idle() -> Self {
        Self { status: "idle".into(), stage: String::new(), title: String::new(), detail: String::new(), received: 0, total: 0, items: Vec::new(), error: None, environment: None }
    }
}

pub struct OcrSetupState {
    snapshot: Mutex<SetupSnapshot>,
    cancel: AtomicBool,
    running: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl Default for OcrSetupState {
    fn default() -> Self {
        Self { snapshot: Mutex::new(SetupSnapshot::idle()), cancel: AtomicBool::new(false), running: AtomicBool::new(false), child: Mutex::new(None) }
    }
}

impl OcrSetupState {
    pub fn snapshot(&self) -> SetupSnapshot {
        self.snapshot.lock().map(|guard| guard.clone()).unwrap_or_else(|_| SetupSnapshot::idle())
    }

    fn update(&self, edit: impl FnOnce(&mut SetupSnapshot)) {
        if let Ok(mut guard) = self.snapshot.lock() {
            edit(&mut guard);
        }
    }

    fn set_item(&self, id: &str, edit: impl FnOnce(&mut SetupItem)) {
        self.update(|snapshot| {
            if let Some(item) = snapshot.items.iter_mut().find(|item| item.id == id) {
                edit(item);
            }
            snapshot.received = snapshot.items.iter().map(|item| item.received).sum();
        });
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn stop_child(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn sha256_of(path: &Path) -> Result<String, String> {
    // Stream in chunks: a malformed registry entry must not be able to make
    // verification load an arbitrarily large file into memory.
    let mut file = std::fs::File::open(path).map_err(|_| "无法读取下载的模型文件。".to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| "无法读取下载的模型文件。".to_string())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// A registry `file` entry must be a plain file name. Anything containing a
/// path separator, a parent reference or a drive/absolute prefix is rejected
/// so a malformed registry cannot write outside the model directory. The
/// model directory itself may be reached through a symlink; only the entry
/// name is constrained.
fn model_file_name(file: &str) -> Result<&str, String> {
    let path = Path::new(file);
    let is_plain = !file.is_empty()
        && !file.contains(['/', '\\'])
        && path.file_name().map(|name| name == file).unwrap_or(false)
        && path.components().count() == 1;
    if is_plain {
        Ok(file)
    } else {
        Err("模型清单包含非法文件名，已停止下载。".to_string())
    }
}

/// Bounded model download: a generous overall timeout and a size cap derived
/// from the registry byte count (plus slack), so a hung or endless response
/// cannot fill the disk while waiting for the user to cancel.
fn model_download_command(part_path: &Path, url: &str, total: u64) -> Command {
    let max_filesize = total.saturating_add(1024 * 1024).to_string();
    let mut command = Command::new("curl");
    command.args([
        "--location",
        "--fail",
        "--silent",
        "--show-error",
        "--max-time",
        "1800",
        "--max-filesize",
        &max_filesize,
        "--continue-at",
        "-",
        "--output",
        &part_path.to_string_lossy(),
        url,
    ]);
    command
}

fn model_registry(python: &Path, package_parent: &Path, site_dir: &Path) -> Result<Vec<serde_json::Value>, String> {
    let output = Command::new(python)
        .args(["-m", RUNTIME_PACKAGE_DIR, "models"])
        .current_dir(package_parent)
        .env("PYTHONPATH", python_path_env(site_dir))
        .stderr(Stdio::null())
        .output()
        .map_err(|error| format!("无法读取模型清单：{error}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().find(|line| line.starts_with("FAROPDF_OCR_MODELS ")).ok_or_else(|| "模型清单为空。".to_string())?;
    serde_json::from_str::<Vec<serde_json::Value>>(line.trim_start_matches("FAROPDF_OCR_MODELS ")).map_err(|error| format!("模型清单无效：{error}"))
}

fn string_field(value: &serde_json::Value, key: &str) -> String {
    value.get(key).and_then(|value| value.as_str()).unwrap_or_default().to_string()
}

fn run_pip(state: &Arc<OcrSetupState>, python: &Path, site_dir: &Path) -> Result<(), String> {
    state.update(|snapshot| {
        snapshot.stage = "deps".into();
        snapshot.title = "安装识别运行库".into();
        snapshot.detail = "正在准备 pip".into();
    });
    let mut command = Command::new(python);
    command
        .args(["-m", "pip", "install", "--target", &site_dir.to_string_lossy(), "--no-warn-script-location", "--disable-pip-version-check", "--progress-bar", "off"])
        .args(PIP_PACKAGES)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let child = command.spawn().map_err(|error| format!("无法启动 pip：{error}"))?;
    {
        let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
        *guard = Some(child);
    }
    let stdout = {
        let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
        guard.as_mut().and_then(|child| child.stdout.take())
    };
    let stderr = {
        let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
        guard.as_mut().and_then(|child| child.stderr.take())
    };
    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let reader = |stream: Option<Box<dyn std::io::Read + Send>>, sink: Arc<Mutex<Vec<String>>>| {
        if let Some(stream) = stream {
            std::thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    if let Ok(mut sink) = sink.lock() {
                        sink.push(line);
                        if sink.len() > 400 {
                            sink.remove(0);
                        }
                    }
                }
            });
        }
    };
    reader(stdout.map(|stream| Box::new(stream) as Box<dyn std::io::Read + Send>), lines.clone());
    reader(stderr.map(|stream| Box::new(stream) as Box<dyn std::io::Read + Send>), lines.clone());
    let started = std::time::Instant::now();
    let mut cursor = 0usize;
    let status = loop {
        if state.cancelled() {
            state.stop_child();
            return Err("cancelled".into());
        }
        {
            let queue = lines.lock().map_err(|_| "任务状态不可用")?;
            while cursor < queue.len() {
                let line = queue[cursor].clone();
                cursor += 1;
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let summary = if let Some(rest) = trimmed.strip_prefix("Downloading ") {
                    format!("下载 {rest}")
                } else if let Some(rest) = trimmed.strip_prefix("Collecting ") {
                    format!("解析 {rest}")
                } else if trimmed.starts_with("Installing collected packages") {
                    "写入运行库".to_string()
                } else if trimmed.starts_with("Successfully installed") {
                    "运行库安装完成".to_string()
                } else {
                    continue;
                };
                let elapsed = started.elapsed().as_secs();
                state.update(|snapshot| snapshot.detail = format!("{summary} · {elapsed}s"));
            }
        }
        {
            let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
            match guard.as_mut().map(|child| child.try_wait()) {
                Some(Ok(Some(status))) => break status,
                Some(Ok(None)) => {}
                Some(Err(error)) => return Err(format!("pip 异常退出：{error}")),
                None => return Err("pip 进程不存在".into()),
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    };
    if !status.success() {
        let tail = lines.lock().map(|queue| queue.iter().rev().take(6).cloned().collect::<Vec<_>>().join(" | ")).unwrap_or_default();
        return Err(format!("pip 安装失败（{}）：{}", status.code().unwrap_or(-1), tail));
    }
    Ok(())
}

fn download_model(state: &Arc<OcrSetupState>, model: &serde_json::Value, model_dir: &Path) -> Result<(), String> {
    let id = string_field(model, "id");
    let file = string_field(model, "file");
    let url = string_field(model, "url");
    let expected_sha = string_field(model, "sha256");
    let total = model.get("bytes").and_then(|value| value.as_u64()).unwrap_or(0);
    let file = model_file_name(&file)?.to_string();
    if total == 0 || expected_sha.is_empty() {
        return Err("模型清单缺少大小或校验值，已停止下载。".to_string());
    }
    let final_path = model_dir.join(&file);
    let part_path = model_dir.join(format!("{file}.part"));
    if final_path.is_file() && sha256_of(&final_path).ok().as_deref() == Some(expected_sha.as_str()) {
        state.set_item(&id, |item| {
            item.status = "done".into();
            item.received = total;
        });
        return Ok(());
    }
    let _ = std::fs::remove_file(&final_path);
    state.set_item(&id, |item| {
        item.status = "running".into();
        item.received = part_path.metadata().map(|meta| meta.len()).unwrap_or(0);
    });
    // A partial file larger than the registry size can never verify; drop it
    // instead of resuming into the size cap forever.
    if part_path.metadata().map(|meta| meta.len()).unwrap_or(0) > total {
        let _ = std::fs::remove_file(&part_path);
    }
    let mut command = model_download_command(&part_path, &url, total);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("无法启动下载：{error}"))?;
    let stderr = child.stderr.take().map(BufReader::new);
    {
        let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
        *guard = Some(child);
    }
    let error_tail = Arc::new(Mutex::new(String::new()));
    if let Some(stream) = stderr {
        let sink = error_tail.clone();
        std::thread::spawn(move || {
            let mut text = String::new();
            for byte in stream.bytes() {
                if let Ok(byte) = byte {
                    text.push(byte as char);
                    if text.len() > 2000 {
                        text.drain(..1000);
                    }
                }
            }
            if let Ok(mut sink) = sink.lock() {
                *sink = text;
            }
        });
    }
    let status = loop {
        if state.cancelled() {
            state.stop_child();
            return Err("cancelled".into());
        }
        state.set_item(&id, |item| item.received = part_path.metadata().map(|meta| meta.len()).unwrap_or(0).min(total.max(1)));
        {
            let mut guard = state.child.lock().map_err(|_| "任务状态不可用")?;
            match guard.as_mut().map(|child| child.try_wait()) {
                Some(Ok(Some(status))) => break status,
                Some(Ok(None)) => {}
                Some(Err(error)) => return Err(format!("下载进程异常：{error}")),
                None => return Err("下载进程不存在".into()),
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    if state.cancelled() {
        return Err("cancelled".into());
    }
    if !status.success() {
        let tail: String = match error_tail.lock() {
            Ok(text) => {
                let trimmed = text.trim();
                let length = trimmed.chars().count();
                if length > 300 { trimmed.chars().skip(length - 300).collect() } else { trimmed.to_string() }
            }
            Err(_) => String::new(),
        };
        return Err(format!("下载失败（HTTP/网络）：{tail}"));
    }
    let actual_sha = sha256_of(&part_path)?;
    if actual_sha != expected_sha {
        let _ = std::fs::remove_file(&part_path);
        return Err("模型文件校验失败，已删除，请重试。".into());
    }
    std::fs::rename(&part_path, &final_path).map_err(|error| format!("无法保存模型文件：{error}"))?;
    state.set_item(&id, |item| {
        item.status = "done".into();
        item.received = total;
        item.total = total;
    });
    Ok(())
}

#[tauri::command]
pub fn ocr_setup_status(app_handle: tauri::AppHandle) -> serde_json::Value {
    serde_json::to_value(environment_status(&app_handle)).unwrap_or_else(|_| serde_json::json!({"ready": false}))
}

#[tauri::command]
pub fn ocr_setup_poll(state: tauri::State<'_, Arc<OcrSetupState>>) -> SetupSnapshot {
    state.snapshot()
}

#[tauri::command]
pub fn ocr_setup_cancel(state: tauri::State<'_, Arc<OcrSetupState>>) -> SetupSnapshot {
    state.cancel.store(true, Ordering::SeqCst);
    state.stop_child();
    state.snapshot()
}

#[tauri::command]
pub fn ocr_setup_start(app_handle: tauri::AppHandle, state: tauri::State<'_, Arc<OcrSetupState>>) -> Result<SetupSnapshot, String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Ok(state.snapshot());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let paths = ocr_paths(&app_handle)?;
    std::fs::create_dir_all(&paths.model_dir).map_err(|_| "无法创建模型目录。".to_string())?;
    std::fs::create_dir_all(&paths.site_dir).map_err(|_| "无法创建运行库目录。".to_string())?;
    let package_parent = materialise_package(&paths.runtime_root)?;
    let (python, _) = python_candidates(&app_handle).into_iter().next().ok_or_else(|| "未找到 Python 3 解释器，请在 OCR 设置中指定解释器路径。".to_string())?;
    let environment = environment_status(&app_handle);
    let registry = model_registry(&python, &package_parent, &paths.site_dir)?;
    let mut items = Vec::new();
    items.push(SetupItem { id: "deps".into(), label: "Python 运行库（rapidocr、onnxruntime、pymupdf）".into(), status: if environment.deps_ok { "done".into() } else { "pending".into() }, received: 0, total: 0, error: None });
    for model in &registry {
        let status = model.get("ok").and_then(|value| value.as_bool()).unwrap_or(false);
        items.push(SetupItem {
            id: string_field(model, "id"),
            label: string_field(model, "name"),
            status: if status { "done".into() } else { "pending".into() },
            received: if status { model.get("bytes").and_then(|value| value.as_u64()).unwrap_or(0) } else { 0 },
            total: model.get("bytes").and_then(|value| value.as_u64()).unwrap_or(0),
            error: None,
        });
    }
    state.update(|snapshot| {
        *snapshot = SetupSnapshot { status: "running".into(), stage: "prepare".into(), title: "准备识别模块".into(), detail: "检查环境".into(), received: 0, total: 0, items: items.clone(), error: None, environment: None };
    });
    let initial = state.snapshot();
    let state = state.inner().clone();
    let handle = app_handle.clone();
    std::thread::spawn(move || {
        let outcome = run_setup(&state, &handle, &python, &paths.site_dir, &paths.model_dir, &registry, environment.deps_ok);
        state.running.store(false, Ordering::SeqCst);
        let cancelled = state.cancelled();
        state.update(|snapshot| {
            snapshot.status = match (&outcome, cancelled) {
                (Ok(_), _) => "done".into(),
                (Err(_), true) => "cancelled".into(),
                (Err(_), false) => "failed".into(),
            };
            if let Err(error) = &outcome {
                if !cancelled {
                    snapshot.error = Some(error.clone());
                    snapshot.detail = error.clone();
                }
            } else {
                snapshot.stage = "done".into();
                snapshot.title = "识别模块就绪".into();
                snapshot.detail = "可以开始识别".into();
                snapshot.environment = outcome.ok();
            }
        });
        if let Ok(mut guard) = state.child.lock() {
            *guard = None;
        }
    });
    Ok(initial)
}

fn run_setup(state: &Arc<OcrSetupState>, app_handle: &tauri::AppHandle, python: &Path, site_dir: &Path, model_dir: &Path, registry: &[serde_json::Value], deps_ok: bool) -> Result<crate::ocr_runtime::OcrEnvironment, String> {
    if !deps_ok {
        state.set_item("deps", |item| item.status = "running".into());
        run_pip(state, python, site_dir).inspect_err(|error| {
            state.set_item("deps", |item| {
                item.status = if error == "cancelled" { "pending".into() } else { "failed".into() };
                item.error = Some(error.clone());
            })
        })?;
        state.set_item("deps", |item| item.status = "done".into());
    }
    state.update(|snapshot| {
        snapshot.stage = "models".into();
        snapshot.title = "下载识别模型".into();
    });
    for model in registry {
        if state.cancelled() {
            return Err("cancelled".into());
        }
        state.update(|snapshot| snapshot.detail = format!("正在下载 {}", string_field(model, "name")));
        download_model(state, model, model_dir).inspect_err(|error| {
            state.set_item(&string_field(model, "id"), |item| {
                item.status = if error == "cancelled" { "pending".into() } else { "failed".into() };
                item.error = Some(error.clone());
            })
        })?;
    }
    let environment = environment_status(app_handle);
    if !environment.ready {
        let missing = environment.missing_dependencies.join("、");
        return Err(format!("模块安装完成但环境检查未通过：{}", if missing.is_empty() { "模型校验失败".into() } else { missing }));
    }
    Ok(environment)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready_environment() -> crate::ocr_runtime::OcrEnvironment {
        crate::ocr_runtime::OcrEnvironment {
            python: Some("/opt/python3".into()),
            python_source: "test".into(),
            model_dir: "/data/ocr/models".into(),
            pip_available: true,
            deps_ok: true,
            missing_dependencies: Vec::new(),
            models: Vec::new(),
            models_ok: true,
            ready: true,
        }
    }

    #[test]
    fn done_snapshot_carries_environment_and_idle_omits_it() {
        // The panel adopts the host-captured environment from a terminal snapshot so it
        // never needs a second status IPC that could race the setup thread's final check.
        let mut done = SetupSnapshot::idle();
        done.status = "done".into();
        done.environment = Some(ready_environment());
        let json = serde_json::to_value(&done).unwrap();
        assert_eq!(json["status"], "done");
        assert_eq!(json["environment"]["ready"], true);
        assert_eq!(json["environment"]["model_dir"], "/data/ocr/models");

        let idle = serde_json::to_value(SetupSnapshot::idle()).unwrap();
        assert!(idle.get("environment").is_none(), "idle snapshot must omit environment");
    }
}

#[cfg(test)]
mod supply_chain_tests {
    use super::*;

    #[test]
    fn pip_packages_are_exactly_pinned() {
        for package in PIP_PACKAGES {
            let requirement = package.split(';').next().unwrap().trim();
            assert!(requirement.contains("=="), "直接依赖必须精确锁定: {package}");
            assert!(!requirement.contains(">=") && !requirement.contains('<'), "不得保留范围版本: {package}");
        }
        assert!(PIP_PACKAGES.iter().any(|package| package.starts_with("rapidocr==3.9.2")));
        assert!(PIP_PACKAGES.iter().any(|package| package.starts_with("onnxruntime==1.32.0")));
        assert!(PIP_PACKAGES.iter().any(|package| package.starts_with("pymupdf==1.28.2")));
        assert!(PIP_PACKAGES.iter().any(|package| package.starts_with("pillow==13.0.0")));
    }

    #[test]
    fn model_file_name_accepts_only_plain_names() {
        assert_eq!(model_file_name("PP-OCRv6_det_small.onnx").unwrap(), "PP-OCRv6_det_small.onnx");
        for bad in ["", "../evil.onnx", "sub/model.onnx", "/abs/model.onnx", "..", ".", "a\\b.onnx"] {
            assert!(model_file_name(bad).is_err(), "应拒绝: {bad:?}");
        }
    }

    #[test]
    fn sha256_streams_and_matches_known_digest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.onnx");
        // Larger than the 64 KiB read buffer so multiple chunks are hashed.
        let bytes = vec![0x5au8; 200_000];
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(sha256_of(&path).unwrap(), format!("{:x}", Sha256::digest(&bytes)));
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(
            sha256_of(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn model_download_is_bounded_by_registry_size() {
        let command = model_download_command(Path::new("/tmp/model.onnx.part"), "https://example.test/model.onnx", 20_000_000);
        let args: Vec<String> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert!(args.windows(2).any(|pair| pair == ["--max-time", "1800"]), "{args:?}");
        assert!(args.windows(2).any(|pair| pair == ["--max-filesize", "21048576"]), "{args:?}");
        assert!(args.windows(2).any(|pair| pair == ["--continue-at", "-"]), "断点续传保留: {args:?}");
    }
}
