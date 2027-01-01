"""Model registry for the first-run download: fixed RapidOCR Chinese+English mobile models."""

from __future__ import annotations

import hashlib
from pathlib import Path

MODEL_BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx"
MODELS = [
    {
        "id": "det",
        "name": "文字检测模型",
        "file": "PP-OCRv6_det_small.onnx",
        "url": f"{MODEL_BASE}/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
        "sha256": "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
        "bytes": 9929594,
    },
    {
        "id": "rec",
        "name": "文字识别模型（中英文）",
        "file": "PP-OCRv6_rec_small.onnx",
        "url": f"{MODEL_BASE}/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
        "sha256": "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
        "bytes": 21234383,
    },
    {
        "id": "cls",
        "name": "方向分类模型",
        "file": "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "url": f"{MODEL_BASE}/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "sha256": "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
        "bytes": 585532,
    },
]


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def model_status(model_dir: str | None) -> list[dict]:
    """Report presence and integrity of every model file without loading them."""
    result = []
    for model in MODELS:
        path = Path(model_dir) / model["file"] if model_dir else None
        ok = False
        size = None
        if path and path.is_file():
            size = path.stat().st_size
            ok = size == model["bytes"] and sha256_of(path) == model["sha256"]
        result.append({**model, "path": str(path) if path else None, "present": bool(path and path.is_file()), "ok": ok, "size": size})
    return result


def environment_status(model_dir: str | None) -> dict:
    from . import rapid

    missing = rapid.missing_dependencies()
    models = model_status(model_dir)
    return {
        "depsOk": not missing,
        "missingDependencies": missing,
        "engine": rapid.RAPID_FLAVOR if rapid.try_import_rapidocr() else None,
        "models": models,
        "modelsOk": all(model["ok"] for model in models),
        "ready": not missing and all(model["ok"] for model in models),
    }
