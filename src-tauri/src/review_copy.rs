//! 输出目标只来自原生保存面板。前端仅传建议文件名和成品，不能指定写入路径。
use std::{io::Write, path::Path};

use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

const WRITE_FAILED: &str = "无法写入副本，请检查磁盘空间和文件夹权限。";
const EXISTS: &str = "文件已存在。为保留原件，请使用新的文件名。";
const INVALID: &str = "无法保存，请检查文件名和输出格式。";

fn suggestion(header: &str, bytes: &[u8]) -> Result<(String, &'static str), &'static str> {
    let name = url::form_urlencoded::parse(header.as_bytes())
        .find(|(k, _)| k == "name")
        .map(|(_, v)| v.into_owned())
        .ok_or(INVALID)?;
    if name.is_empty()
        || name.starts_with('.')
        || name.len() > 250
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || bytes.is_empty()
    {
        return Err(INVALID);
    }
    if name.ends_with(".pdf") && bytes.starts_with(b"%PDF-") {
        Ok((name, "pdf"))
    } else if name.ends_with(".md") && std::str::from_utf8(bytes).is_ok() && !bytes.contains(&0) {
        Ok((name, "md"))
    } else if name.ends_with(".png") && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok((name, "png"))
    } else if name.ends_with(".jpg")
        && bytes.starts_with(b"\xff\xd8\xff")
        && bytes.ends_with(b"\xff\xd9")
    {
        Ok((name, "jpg"))
    } else {
        Err(INVALID)
    }
}

fn write_new_copy(path: &Path, extension: &str, bytes: &[u8]) -> Result<(), &'static str> {
    let mut destination = path.to_owned();
    match destination.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if !ext.eq_ignore_ascii_case(extension) => return Err(INVALID),
        Some(_) => {}
        None => {
            destination.set_extension(extension);
        }
    }
    let parent = destination.parent().ok_or(INVALID)?;
    // 同目录暂存。最终提交也拒绝已存在的文件（含符号链接和并发创建）。
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
    file.write_all(bytes).map_err(|_| WRITE_FAILED)?;
    file.as_file().sync_all().map_err(|_| WRITE_FAILED)?;
    file.persist_noclobber(&destination).map_err(|failure| {
        if failure.error.kind() == std::io::ErrorKind::AlreadyExists {
            EXISTS
        } else {
            WRITE_FAILED
        }
    })?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn save_review_copy(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<bool, &'static str> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(INVALID);
    };
    let header = request
        .headers()
        .get("x-faro-output")
        .and_then(|value| value.to_str().ok())
        .ok_or(INVALID)?;
    let (name, extension) = suggestion(header, bytes)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let choice = app
            .dialog()
            .file()
            .set_title("另存新文件")
            .set_file_name(name)
            .add_filter(
                match extension {
                    "pdf" => "PDF",
                    "png" => "PNG",
                    "jpg" => "JPEG",
                    _ => "Markdown",
                },
                &[extension],
            )
            .blocking_save_file();
        let Some(choice) = choice else {
            return Ok(false);
        };
        let path = choice.into_path().map_err(|_| INVALID)?;
        write_new_copy(&path, extension, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|_| WRITE_FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_suggestions_and_matching_formats() {
        assert_eq!(
            suggestion("name=%E9%A1%B5+1.pdf", b"%PDF-1.7"),
            Ok(("页 1.pdf".into(), "pdf"))
        );
        assert!(suggestion("name=..%2Fdoc.pdf", b"%PDF-1.7").is_err());
        assert!(suggestion("name=%5Cdoc.pdf", b"%PDF-1.7").is_err());
        assert!(suggestion("name=doc.pdf", b"not-pdf").is_err());
        assert!(suggestion("name=doc.md", b"\x00").is_err());
        assert!(suggestion("name=doc.exe", b"%PDF-1.7").is_err());
        assert!(suggestion("name=doc.md", "汇总".as_bytes()).is_ok());
        assert_eq!(
            suggestion("name=page.png", b"\x89PNG\r\n\x1a\nmore"),
            Ok(("page.png".into(), "png"))
        );
        assert_eq!(
            suggestion("name=page.jpg", b"\xff\xd8\xffmore\xff\xd9"),
            Ok(("page.jpg".into(), "jpg"))
        );
        assert!(suggestion("name=page.pdf", b"\x89PNG\r\n\x1a\n").is_err());
        assert!(suggestion("name=page.jpg", b"%PDF-1.7").is_err());
    }

    #[test]
    fn no_clobber_or_partial_files() {
        let dir = tempfile::tempdir().unwrap();
        let without_ext = dir.path().join("副本");
        let file = without_ext.with_extension("pdf");
        let pdf = include_bytes!("../../tests/fixtures/expert/reference.pdf");
        write_new_copy(&without_ext, "pdf", pdf).unwrap();
        assert_eq!(write_new_copy(&file, "pdf", b"changed"), Err(EXISTS));
        assert_eq!(std::fs::read(&file).unwrap(), pdf);
        assert_eq!(lopdf::Document::load(&file).unwrap().get_pages().len(), 5);
        assert_eq!(write_new_copy(&file, "md", b"test"), Err(INVALID));
        assert_eq!(
            write_new_copy(&dir.path().join("missing/review.pdf"), "pdf", pdf),
            Err(WRITE_FAILED)
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symbolic_links_even_if_target_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("source.pdf");
        let link = dir.path().join("alias.pdf");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(write_new_copy(&link, "pdf", b"%PDF-1.7"), Err(EXISTS));
        assert!(!target.exists());
    }
}
