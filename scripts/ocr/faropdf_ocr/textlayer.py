"""Transparent text-layer layout for OCR results.

Derived from the author's MIT-licensed PDF preprocessing code (see scripts/ocr/LICENSE-MIT.txt).
Every recognised line is laid out inside its own detection box so selections stay aligned with
the scan; paragraphs are not merged.
"""

from __future__ import annotations

import math
import re

_CJK_SPACE_RE = re.compile(
    r"(?<=[㐀-䶿一-鿿豈-﫿　-〿＀-￯])"
    r"\s+"
    r"(?=[㐀-䶿一-鿿豈-﫿　-〿＀-￯])"
)
_CJK_BEFORE_PUNC_SPACE_RE = re.compile(r"\s+([，。！？；：、）》】」』）])")
_CJK_AFTER_OPEN_PUNC_SPACE_RE = re.compile(r"([（《【「『])\s+")

_MIN_LAYER_FONT_SIZE = 0.5
_MIN_SINGLE_LINE_HORIZONTAL_SCALE = 0.5
_MAX_SINGLE_LINE_HORIZONTAL_SCALE = 2.0


class TextLayerIntegrityError(RuntimeError):
    """A text block cannot be laid out completely inside its detection box."""


def normalize_cjk_spacing(text: str) -> str:
    """Remove spaces wrongly inserted between CJK characters; keep Latin word spaces."""
    if not text:
        return text
    text = _CJK_SPACE_RE.sub("", text)
    text = _CJK_BEFORE_PUNC_SPACE_RE.sub(r"\1", text)
    text = _CJK_AFTER_OPEN_PUNC_SPACE_RE.sub(r"\1", text)
    text = re.sub(r"\s{2,}", " ", text)
    return text.strip()


def page_has_text_layer(page, min_chars: int) -> bool:
    """True when a page already carries at least ``min_chars`` extractable characters."""
    try:
        text = page.get_text("text") or ""
    except Exception:
        return False
    return len(text.strip()) >= max(0, int(min_chars))


def _font_vertical_metrics(font) -> tuple[float, float, float]:
    """Return ascender, descender and the real line height as font-size ratios."""
    ascender = float(getattr(font, "ascender", 1.0) or 1.0)
    descender = float(getattr(font, "descender", -0.25) or -0.25)
    metric_height = ascender - descender
    if not math.isfinite(metric_height) or metric_height <= 0:
        ascender, descender, metric_height = 1.0, -0.25, 1.25
    return ascender, descender, metric_height


def _split_text_to_lines(font, text: str, fontsize: float, max_width: float) -> list[str]:
    """Greedy per-character wrapping; no character is ever dropped (CJK or Latin)."""
    if max_width <= 0 or fontsize <= 0:
        return [text]
    lines: list[str] = []
    current = ""
    current_width = 0.0
    for char in text:
        char_width = font.text_length(char, fontsize=fontsize)
        if current and current_width + char_width > max_width + 0.5:
            lines.append(current)
            current = char
            current_width = char_width
        else:
            current += char
            current_width += char_width
    if current:
        lines.append(current)
    return lines


def calculate_font_size(font, text: str, width: float, height: float) -> float:
    """Largest font size that fits the whole text inside the box; 0 when impossible."""
    if not text or width <= 0 or height <= 0:
        return 0.0
    _, _, metric_height = _font_vertical_metrics(font)
    max_size = height / metric_height
    if max_size < _MIN_LAYER_FONT_SIZE:
        return 0.0

    def fits(size: float) -> bool:
        lines = _split_text_to_lines(font, text, size, width)
        if not lines or "".join(lines) != text:
            return False
        if any(font.text_length(line, fontsize=size) > width + 0.25 for line in lines):
            return False
        return len(lines) * metric_height * size <= height + 0.25

    if not fits(_MIN_LAYER_FONT_SIZE):
        return 0.0
    low, high = _MIN_LAYER_FONT_SIZE, max_size
    best = low
    for _ in range(28):
        mid = (low + high) / 2.0
        if fits(mid):
            best = mid
            low = mid
        else:
            high = mid
    return best


def _layout_text_into_bbox(page, font, text: str, x0: float, y1: float, width: float, height: float,
                           fontsize: float, *, fontname: str = "cjk", page_rotation: int = 0,
                           apply_derotation: bool = False) -> int:
    """Write ``text`` as invisible lines inside the box; returns the number of lines written."""
    from ._pymupdf import fitz

    if not text or fontsize <= 0 or width <= 0 or height <= 0:
        raise TextLayerIntegrityError("空文字或无效文字框")
    ascender, _, metric_height = _font_vertical_metrics(font)
    line_height = fontsize * metric_height
    lines = _split_text_to_lines(font, text, fontsize, width)
    if not lines or "".join(lines) != text:
        raise TextLayerIntegrityError("换行后文字不完整")
    if any(font.text_length(line, fontsize=fontsize) > width + 0.25 for line in lines):
        raise TextLayerIntegrityError("文字行超出坐标框宽度")
    if len(lines) * line_height > height + 0.25:
        raise TextLayerIntegrityError("文字行超出坐标框高度")

    first_baseline = (y1 - height) + ascender * fontsize
    single_line_scale = 1.0
    if len(lines) == 1 and not apply_derotation and page_rotation == 0:
        natural_width = font.text_length(lines[0], fontsize=fontsize)
        if natural_width > 0:
            candidate = width / natural_width
            if math.isfinite(candidate) and _MIN_SINGLE_LINE_HORIZONTAL_SCALE <= candidate <= _MAX_SINGLE_LINE_HORIZONTAL_SCALE:
                single_line_scale = candidate

    written = 0
    for index, line in enumerate(lines):
        baseline_y = first_baseline + index * line_height
        point = fitz.Point(x0, baseline_y)
        if apply_derotation:
            point = point * page.derotation_matrix
        morph = (point, fitz.Matrix(single_line_scale, 1.0)) if single_line_scale != 1.0 else None
        page.insert_text(point, line, fontsize=fontsize, fontname=fontname, rotate=page_rotation,
                         morph=morph, stroke_opacity=0, fill_opacity=0, render_mode=3)
        written += 1
    if written != len(lines):
        raise TextLayerIntegrityError("文字写入行数不完整")
    return written


def insert_text_blocks(page, font, rows: list[tuple[str, float, list[list[float]]]], *, scale_x: float,
                       scale_y: float, min_score: float, cjk_normalize: bool = True, page_rotation: int = 0) -> int:
    """Insert every accepted ``(text, score, box)`` row; all boxes are validated before the first write."""
    page_inserted = 0
    plans: list[tuple[str, float, float, float, float, float]] = []
    apply_derotation = bool(page_rotation)
    for row_index, (text, score, poly) in enumerate(rows, start=1):
        if score < min_score:
            continue
        content = text.strip()
        if not content:
            continue
        if cjk_normalize:
            content = normalize_cjk_spacing(content)
        content = re.sub(r"[\r\n]+", " ", content).strip()
        if not content:
            continue
        try:
            xs = [float(point[0]) * scale_x for point in poly]
            ys = [float(point[1]) * scale_y for point in poly]
        except Exception as exc:
            raise TextLayerIntegrityError(f"第 {row_index} 个文字块坐标无效") from exc
        if len(xs) < 4 or not all(math.isfinite(value) for value in [*xs, *ys]):
            raise TextLayerIntegrityError(f"第 {row_index} 个文字块坐标不完整")
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        width, height = x1 - x0, y1 - y0
        if width <= 0 or height <= 0:
            raise TextLayerIntegrityError(f"第 {row_index} 个文字块边界无效")
        fontsize = calculate_font_size(font, content, width, height)
        if fontsize <= 0:
            raise TextLayerIntegrityError(f"第 {row_index} 个文字块无法完整放入坐标框")
        plans.append((content, x0, y1, width, height, fontsize))

    if not plans:
        return 0
    page.insert_font(fontname="cjk", fontbuffer=font.buffer)
    for content, x0, y1, width, height, fontsize in plans:
        page_inserted += _layout_text_into_bbox(page, font, content, x0, y1, width, height, fontsize,
                                                fontname="cjk", page_rotation=page_rotation,
                                                apply_derotation=apply_derotation)
    return page_inserted
