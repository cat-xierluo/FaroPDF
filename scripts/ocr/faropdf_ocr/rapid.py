"""RapidOCR engine construction and result normalisation.

Derived from the author's MIT-licensed PDF preprocessing code (see scripts/ocr/LICENSE-MIT.txt).
"""

from __future__ import annotations

import collections
import collections.abc

import numpy as np

RapidOCR = None
RAPID_FLAVOR: str | None = None
_RAPID_IMPORT_TRIED = False
_COLLECTIONS_ABC_ALIASES = {
    "Hashable": collections.abc.Hashable,
    "Mapping": collections.abc.Mapping,
    "MutableMapping": collections.abc.MutableMapping,
    "Sequence": collections.abc.Sequence,
    "Iterable": collections.abc.Iterable,
    "Callable": collections.abc.Callable,
}


def try_import_rapidocr() -> bool:
    """Import the unified ``rapidocr`` package, falling back to the classic ``rapidocr_onnxruntime``."""
    global RapidOCR, RAPID_FLAVOR, _RAPID_IMPORT_TRIED
    if _RAPID_IMPORT_TRIED:
        return RapidOCR is not None
    _RAPID_IMPORT_TRIED = True
    for alias_name, alias_value in _COLLECTIONS_ABC_ALIASES.items():
        if not hasattr(collections, alias_name):
            setattr(collections, alias_name, alias_value)
    try:
        from rapidocr import RapidOCR as _RapidOCR  # type: ignore

        RapidOCR = _RapidOCR
        RAPID_FLAVOR = "rapidocr"
        return True
    except Exception:
        pass
    try:
        from rapidocr_onnxruntime import RapidOCR as _RapidOCR  # type: ignore

        RapidOCR = _RapidOCR
        RAPID_FLAVOR = "rapidocr_onnxruntime"
        return True
    except Exception:
        return False


def missing_dependencies() -> list[str]:
    missing = []
    try:
        from ._pymupdf import fitz  # noqa: F401
        import cv2  # noqa: F401
    except Exception:
        missing.append("pymupdf/opencv")
    try:
        import onnxruntime  # noqa: F401
    except Exception:
        missing.append("onnxruntime")
    if not try_import_rapidocr():
        missing.append("rapidocr")
    return missing


def available() -> bool:
    return not missing_dependencies()


def _poly_to_points(poly) -> list[list[float]]:
    try:
        array = np.asarray(poly, dtype=float).reshape(-1, 2)
    except Exception:
        return []
    if len(array) < 4:
        return []
    return [[float(x), float(y)] for x, y in array[:4]]


def _rows_from_attrs(obj) -> list[tuple[str, float, list[list[float]]]] | None:
    boxes = getattr(obj, "boxes", None)
    texts = getattr(obj, "txts", None)
    if texts is None:
        texts = getattr(obj, "texts", None)
    if boxes is None or texts is None:
        return None
    scores = getattr(obj, "scores", None)
    try:
        count = len(texts)
    except TypeError:
        return None
    if count == 0 or len(boxes) < count:
        return None
    rows: list[tuple[str, float, list[list[float]]]] = []
    for index in range(count):
        text = str(texts[index]).strip()
        if not text:
            continue
        score = 1.0
        if scores is not None and index < len(scores):
            try:
                score = float(scores[index])
            except (TypeError, ValueError):
                score = 1.0
        poly = _poly_to_points(boxes[index])
        if len(poly) == 4:
            rows.append((text, score, poly))
    return rows


def parse_result(result) -> list[tuple[str, float, list[list[float]]]]:
    """Normalise every RapidOCR result shape to ``[(text, score, box4), ...]``."""
    if result is None:
        return []
    if isinstance(result, tuple):
        return parse_result(result[0] if result else None)
    rows = _rows_from_attrs(result)
    if rows is not None:
        return rows
    if isinstance(result, dict):
        for key in ("res", "data", "result"):
            nested = result.get(key)
            if nested is not None and nested is not result:
                parsed = parse_result(nested)
                if parsed:
                    return parsed
        return _rows_from_attrs(result) or []
    if not isinstance(result, list) or not result:
        return []
    rows = []
    for block in result:
        if not isinstance(block, (list, tuple)) or len(block) < 2:
            continue
        poly_raw, rec = block[0], block[1]
        if isinstance(rec, (list, tuple)) and len(rec) >= 2:
            text, score = str(rec[0]).strip(), _as_score(rec[1])
        elif len(block) >= 3 and isinstance(block[2], (int, float, str)):
            text, score = str(rec).strip(), _as_score(block[2])
        else:
            continue
        if not text:
            continue
        poly = _poly_to_points(poly_raw)
        if len(poly) == 4:
            rows.append((text, score, poly))
    return rows


def _as_score(value) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 1.0


def build_engine(model_dir: str | None = None):
    """Build the engine; when ``model_dir`` is given the three ONNX files are loaded from there."""
    if not try_import_rapidocr():
        raise RuntimeError("RapidOCR 未安装")
    if RAPID_FLAVOR == "rapidocr" and model_dir:
        # Global.model_root_dir makes every component look up its ONNX file by name inside our
        # managed directory, so no first-run download is triggered inside the package directory.
        return RapidOCR(params={"Global.model_root_dir": str(model_dir)})
    return RapidOCR()
