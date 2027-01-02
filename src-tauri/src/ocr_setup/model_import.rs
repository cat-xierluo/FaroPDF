//! Offline transfer of the three explicitly selected, manifest-verified models.
use std::{collections::HashSet, fs, io::{Read, Write}, path::{Path, PathBuf}};
use sha2::{Digest, Sha256};

const FILES: [&str; 3] = [
    "PP-OCRv6_det_small.onnx",
    "PP-OCRv6_rec_small.onnx",
    "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
];

pub(super) fn is_allowed_model_name(file: &str) -> bool { FILES.contains(&file) }

fn absent(path: &Path) -> Result<(), String> {
    match path.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err("目标模型已存在；为避免覆盖，请选择空的模型目录。".into()),
        Err(_) => Err("无法检查目标模型目录。".into()),
    }
}

pub(super) fn import_models(selected: &[PathBuf], registry: &[serde_json::Value], target: &Path) -> Result<(), String> {
    if selected.len() != FILES.len() || registry.len() != FILES.len() {
        return Err("请选择清单中的全部三份 ONNX 模型。".into());
    }
    let mut names = HashSet::new();
    let mut plan = Vec::new();
    for path in selected {
        let file = path.file_name().and_then(|name| name.to_str()).filter(|name| is_allowed_model_name(name))
            .ok_or("所选文件不是清单中的 ONNX 模型。")?;
        if !names.insert(file) { return Err("模型文件名重复。".into()); }
        let mut matches = registry.iter().filter(|model| model["file"].as_str() == Some(file));
        let model = matches.next().ok_or("模型清单缺少所选文件。")?;
        if matches.next().is_some() { return Err("模型清单包含重复文件。".into()); }
        let size = model["bytes"].as_u64().filter(|size| *size > 0).ok_or("模型清单缺少文件大小。")?;
        let hash = model["sha256"].as_str().filter(|hash| hash.len() == 64 && hash.bytes().all(|value| value.is_ascii_hexdigit()))
            .ok_or("模型清单缺少校验值。")?;
        absent(&target.join(file))?;
        let metadata = fs::metadata(path).map_err(|_| "无法读取所选模型。")?;
        if !metadata.is_file() || metadata.len() != size { return Err(format!("{file} 文件大小不符。")); }
        plan.push((path, file, size, hash));
    }

    // Stage on the destination filesystem; never move/delete the selected originals.
    let parent = target.parent().filter(|path| !path.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let stage_parent = if target.is_dir() { target } else {
        parent.ancestors().find(|path| path.is_dir()).unwrap_or(Path::new("."))
    };
    let staging = tempfile::tempdir_in(stage_parent).map_err(|_| "无法创建模型暂存目录。")?;
    let mut staged = Vec::new();
    for (path, file, size, hash) in plan {
        let input = fs::File::open(path).map_err(|_| "无法打开所选模型。")?;
        if !input.metadata().map(|meta| meta.is_file() && meta.len() == size).unwrap_or(false) {
            return Err(format!("{file} 文件大小不符。"));
        }
        let mut input = input.take(size.saturating_add(1));
        let mut output = tempfile::NamedTempFile::new_in(staging.path()).map_err(|_| "无法创建暂存模型。")?;
        let mut digest = Sha256::new();
        let mut count = 0u64;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let n = input.read(&mut buffer).map_err(|_| "无法读取所选模型。")?;
            if n == 0 { break; }
            count += n as u64;
            if count > size { return Err(format!("{file} 文件大小不符。")); }
            digest.update(&buffer[..n]);
            output.write_all(&buffer[..n]).map_err(|_| "无法暂存模型。")?;
        }
        if count != size { return Err(format!("{file} 文件大小不符。")); }
        if format!("{:x}", digest.finalize()) != hash.to_ascii_lowercase() { return Err(format!("{file} SHA-256 校验失败。")); }
        output.as_file().sync_all().map_err(|_| "无法同步暂存模型。")?;
        staged.push((file, output));
    }

    // Complete validation precedes any installed file. Each publication is atomic and
    // no-clobber; ordinary partial failures roll back only files published by this batch.
    for (file, _) in &staged { absent(&target.join(file))?; }
    fs::create_dir_all(target).map_err(|_| "无法创建模型目录。")?;
    publish_staged(staged, target)
}

fn publish_staged(staged: Vec<(&str, tempfile::NamedTempFile)>, target: &Path) -> Result<(), String> {
    let mut published = Vec::new();
    for (file, output) in staged {
        let destination = target.join(file);
        if output.persist_noclobber(&destination).is_err() {
            let mut rollback_ok = true;
            for path in published {
                if fs::remove_file(path).is_err() { rollback_ok = false; }
            }
            return Err(if rollback_ok { "无法提交全部模型，已撤回本次导入。".into() } else { "无法提交全部模型且清理未完成，请检查模型目录。".into() });
        }
        published.push(destination);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture(root: &Path) -> (Vec<PathBuf>, Vec<serde_json::Value>) {
        let dir = root.join("selected");
        fs::create_dir(&dir).unwrap();
        let mut paths = Vec::new();
        let mut manifest = Vec::new();
        for (i, file) in FILES.iter().enumerate() {
            let data = vec![i as u8 + 1; 12];
            let path = dir.join(file);
            fs::write(&path, &data).unwrap();
            paths.push(path);
            manifest.push(json!({"file":file,"bytes":data.len(),"sha256":format!("{:x}",Sha256::digest(&data))}));
        }
        (paths,manifest)
    }
    #[test]
    fn full_set_only_and_originals_preserved() {
        let root=tempfile::tempdir().unwrap(); let (paths,manifest)=fixture(root.path()); let target=root.path().join("models");
        import_models(&paths,&manifest,&target).unwrap();
        for path in &paths { assert_eq!(fs::read(path).unwrap(),fs::read(target.join(path.file_name().unwrap())).unwrap()); }
        assert!(import_models(&paths,&manifest,&target).is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(),3);
    }
    #[test]
    fn invalid_set_leaves_existing_target_untouched() {
        let root=tempfile::tempdir().unwrap(); let (paths,manifest)=fixture(root.path()); let target=root.path().join("models");
        fs::create_dir(&target).unwrap(); fs::write(target.join("note"),b"preserve").unwrap();
        assert!(import_models(&paths[..2],&manifest,&target).is_err());
        let mut duplicate=paths.clone(); duplicate[2]=paths[0].clone(); assert!(import_models(&duplicate,&manifest,&target).is_err());
        let mut invalid_name=paths.clone(); invalid_name[2]=root.path().join("unlisted.onnx"); assert!(import_models(&invalid_name,&manifest,&target).is_err());
        fs::write(&paths[2],b"small").unwrap(); assert!(import_models(&paths,&manifest,&target).unwrap_err().contains("大小"));
        fs::write(&paths[2],vec![8;12]).unwrap(); assert!(import_models(&paths,&manifest,&target).unwrap_err().contains("SHA-256"));
        assert_eq!(fs::read_dir(&target).unwrap().count(),1); assert_eq!(fs::read(target.join("note")).unwrap(),b"preserve");
    }
    #[test]
    fn publication_failure_rolls_back_only_this_batch() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("models");
        fs::create_dir(&target).unwrap();
        fs::write(target.join(FILES[1]), b"existing").unwrap();
        let mut first = tempfile::NamedTempFile::new_in(root.path()).unwrap();
        first.write_all(b"batch").unwrap();
        let mut second = tempfile::NamedTempFile::new_in(root.path()).unwrap();
        second.write_all(b"batch").unwrap();
        assert!(publish_staged(vec![(FILES[0], first), (FILES[1], second)], &target).is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(), 1);
        assert_eq!(fs::read(target.join(FILES[1])).unwrap(), b"existing");
    }

    #[test]
    fn existing_one_target_preserved_and_no_other_publication() {
        let root=tempfile::tempdir().unwrap(); let (paths,manifest)=fixture(root.path()); let target=root.path().join("models");
        fs::create_dir(&target).unwrap(); fs::write(target.join(FILES[2]),b"existing").unwrap();
        assert!(import_models(&paths,&manifest,&target).is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(),1); assert_eq!(fs::read(target.join(FILES[2])).unwrap(),b"existing");
    }
}
