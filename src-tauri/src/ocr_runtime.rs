//! Locates a Python interpreter for the built-in OCR runtime and materialises the embedded
//! package next to the managed model directory. Nothing is imported from external skills:
//! `scripts/ocr/faropdf_ocr` is compiled into the binary.

use std::{
    path::{Path, PathBuf},
    process::Command,
};

use serde::Serialize;
use tauri::Manager;

/// Embedded OCR runtime package (one entry per file under scripts/ocr/faropdf_ocr).
const RUNTIME_FILES: &[(&str, &str)] = &[
    ("__init__.py", include_str!("../../scripts/ocr/faropdf_ocr/__init__.py")),
    ("__main__.py", include_str!("../../scripts/ocr/faropdf_ocr/__main__.py")),
    ("_pymupdf.py", include_str!("../../scripts/ocr/faropdf_ocr/_pymupdf.py")),
    ("deskew.py", include_str!("../../scripts/ocr/faropdf_ocr/deskew.py")),
    ("models.py", include_str!("../../scripts/ocr/faropdf_ocr/models.py")),
    ("rapid.py", include_str!("../../scripts/ocr/faropdf_ocr/rapid.py")),
    ("runner.py", include_str!("../../scripts/ocr/faropdf_ocr/runner.py")),
    ("skew.py", include_str!("../../scripts/ocr/faropdf_ocr/skew.py")),
    ("textlayer.py", include_str!("../../scripts/ocr/faropdf_ocr/textlayer.py")),
];

pub const RUNTIME_PACKAGE_DIR: &str = "faropdf_ocr";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OcrRuntimePaths {
    pub python: PathBuf,
    /// Directory holding the three ONNX models (`PP-OCRv6_det_small.onnx`, …).
    pub model_dir: PathBuf,
    /// Directory the embedded package was materialised into; its parent goes on PYTHONPATH.
    pub package_parent: PathBuf,
    /// `pip --target` directory for the runtime's Python dependencies, first on PYTHONPATH.
    pub site_dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OcrEnvironment {
    pub python: Option<String>,
    pub python_source: String,
    pub model_dir: String,
    pub pip_available: bool,
    pub deps_ok: bool,
    pub missing_dependencies: Vec<String>,
    pub models: Vec<serde_json::Value>,
    pub models_ok: bool,
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_download_prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_download_error: Option<String>,
}

pub struct OcrPaths {
    pub runtime_root: PathBuf,
    pub site_dir: PathBuf,
    pub model_dir: PathBuf,
}

pub fn ocr_paths(app_handle: &tauri::AppHandle) -> Result<OcrPaths, String> {
    let data = app_handle.path().app_data_dir().map_err(|_| "无法定位应用数据目录。".to_string())?;
    let runtime_root = data.join("ocr");
    let model_dir = match read_model_dir_override(app_handle) {
        Some(dir) if !dir.trim().is_empty() => PathBuf::from(dir.trim()),
        _ => runtime_root.join("models"),
    };
    Ok(OcrPaths { site_dir: runtime_root.join("python"), runtime_root, model_dir })
}

fn read_model_dir_override(app_handle: &tauri::AppHandle) -> Option<String> {
    let settings = crate::read_app_settings(app_handle.clone()).ok().flatten()?;
    settings.get("ocrModelDir").and_then(|value| value.as_str()).map(str::to_string)
}

fn read_python_override(app_handle: &tauri::AppHandle) -> Option<PathBuf> {
    let settings = crate::read_app_settings(app_handle.clone()).ok().flatten()?;
    settings
        .get("ocrPythonPath")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Candidate interpreters in priority order: the user's override, Homebrew, /usr/local, PATH, system.
pub fn python_candidates(app_handle: &tauri::AppHandle) -> Vec<(PathBuf, String)> {
    let mut candidates: Vec<(PathBuf, String)> = Vec::new();
    if let Some(path) = read_python_override(app_handle) {
        candidates.push((path, "设置".to_string()));
    }
    for (path, source) in [
        ("/opt/homebrew/bin/python3", "Homebrew"),
        ("/usr/local/bin/python3", "/usr/local"),
        ("/usr/bin/python3", "系统"),
    ] {
        let path = PathBuf::from(path);
        if !candidates.iter().any(|(existing, _)| existing == &path) {
            candidates.push((path, source.to_string()));
        }
    }
    if let Some(path) = std::env::var_os("PATH").and_then(|path| find_python_on_path(&path)) {
        if !candidates.iter().any(|(existing, _)| existing == &path) {
            candidates.push((path, "PATH".to_string()));
        }
    }
    candidates.into_iter().filter(|(path, _)| path.is_file()).collect()
}

fn find_python_on_path(path: &std::ffi::OsStr) -> Option<PathBuf> {
    std::env::split_paths(path).map(|directory| directory.join("python3")).find(|candidate| candidate.is_file())
}

/// Materialise the embedded package into `<runtime_root>/package/faropdf_ocr` when any file differs.
pub fn materialise_package(runtime_root: &Path) -> Result<PathBuf, String> {
    let parent = runtime_root.join("package");
    let dir = parent.join(RUNTIME_PACKAGE_DIR);
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建 OCR 运行时目录。".to_string())?;
    for (name, contents) in RUNTIME_FILES {
        let target = dir.join(name);
        if std::fs::read_to_string(&target).ok().as_deref() != Some(*contents) {
            std::fs::write(&target, contents).map_err(|_| "无法写入 OCR 运行时模块。".to_string())?;
        }
    }
    Ok(parent)
}

/// Build the PYTHONPATH prefix: managed `pip --target` directory first, then any inherited value.
pub fn python_path_env(site_dir: &Path) -> std::ffi::OsString {
    let mut parts = vec![site_dir.to_path_buf()];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        parts.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(parts).unwrap_or_default()
}

/// Run `python -m faropdf_ocr check` and parse its JSON report.
pub fn environment_status(app_handle: &tauri::AppHandle) -> OcrEnvironment {
    let paths = match ocr_paths(app_handle) {
        Ok(paths) => paths,
        Err(_) => return unavailable_environment("无法定位应用数据目录"),
    };
    let package_parent = match materialise_package(&paths.runtime_root) {
        Ok(parent) => parent,
        Err(error) => return unavailable_environment(&error),
    };
    let candidates = python_candidates(app_handle);
    let (python, python_source) = match candidates.first() {
        Some((path, source)) => (path.clone(), source.clone()),
        None => return unavailable_environment("未找到 Python 3 解释器"),
    };
    let report_dir = match tempfile::Builder::new()
        .prefix("faropdf-ocr-check-")
        .tempdir()
    {
        Ok(dir) => dir,
        Err(_) => return unavailable_environment("无法创建 OCR 检查临时目录"),
    };
    let report_path = report_dir.path().join("report.json");
    let pip_available = Command::new(&python)
        .args(["-m", "pip", "--version"])
        .env("PYTHONPATH", python_path_env(&paths.site_dir))
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    let status = Command::new(&python)
        .args(["-m", RUNTIME_PACKAGE_DIR, "check", "--model-dir", &paths.model_dir.to_string_lossy(), "--report", &report_path.to_string_lossy()])
        .current_dir(&package_parent)
        .env("PYTHONPATH", python_path_env(&paths.site_dir))
        .output();
    let report = match status {
        Ok(output) if output.status.success() => std::fs::read_to_string(&report_path)
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok()),
        _ => None,
    };
    let environment = report.as_ref().and_then(|value| value.get("environment")).cloned().unwrap_or_else(|| serde_json::json!({
        "depsOk": false, "missingDependencies": ["python-runtime"], "models": [], "modelsOk": false, "ready": false
    }));
    let missing = environment["missingDependencies"].as_array().map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let models = environment["models"].as_array().cloned().unwrap_or_default();
    let models_ok = environment["modelsOk"].as_bool().unwrap_or(false);
    let deps_ok = environment["depsOk"].as_bool().unwrap_or(false);
    OcrEnvironment {
        python: Some(python.to_string_lossy().into_owned()),
        python_source,
        model_dir: paths.model_dir.to_string_lossy().into_owned(),
        pip_available,
        deps_ok,
        missing_dependencies: missing,
        models,
        models_ok,
        ready: deps_ok && models_ok,
        model_download_prefix: None,
        model_download_error: None,
    }
}

fn unavailable_environment(reason: &str) -> OcrEnvironment {
    OcrEnvironment {
        python: None,
        python_source: String::new(),
        model_dir: String::new(),
        pip_available: false,
        deps_ok: false,
        missing_dependencies: vec![reason.to_string()],
        models: Vec::new(),
        models_ok: false,
        ready: false,
        model_download_prefix: None,
        model_download_error: None,
    }
}

/// Resolve the runtime for dispatch. Fails when no interpreter exists at all.
pub fn resolve_runtime(app_handle: &tauri::AppHandle) -> Result<OcrRuntimePaths, String> {
    let paths = ocr_paths(app_handle)?;
    let package_parent = materialise_package(&paths.runtime_root)?;
    let (python, _) = python_candidates(app_handle).into_iter().next().ok_or_else(|| "未找到 Python 3 解释器。".to_string())?;
    Ok(OcrRuntimePaths { python, model_dir: paths.model_dir, package_parent, site_dir: paths.site_dir })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_package_is_complete_and_materialises() {
        let dir = tempfile::tempdir().unwrap();
        let parent = materialise_package(dir.path()).unwrap();
        let package = parent.join(RUNTIME_PACKAGE_DIR);
        for (name, _) in RUNTIME_FILES {
            assert!(package.join(name).is_file(), "{name}");
        }
        assert!(RUNTIME_FILES.iter().any(|(name, _)| *name == "runner.py"));
        // Second call with identical content is a no-op and still succeeds.
        assert_eq!(materialise_package(dir.path()).unwrap(), parent);
    }

    #[test]
    fn python_path_puts_managed_site_dir_first() {
        let site = Path::new("/tmp/faropdf-site");
        let joined = python_path_env(site).to_string_lossy().into_owned();
        assert!(joined.starts_with("/tmp/faropdf-site"));
    }
}
