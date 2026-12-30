#!/usr/bin/env python3
"""FaroPDF bridge to the pdf-processor skill.

Runs local RapidOCR dual-layer OCR on an optional page subset, reusing the
skill's content-stream deskew and text-layer writer. The host stages the output
and validates it; this script only writes the path it is given.

stdout ends with one line ``FAROPDF_OCR_REPORT {json}``.
Exit codes: 0 success, 2 invalid input, 3 engine unavailable, 4 processing failure.
``--report PATH`` receives the same JSON even when the process is killed after writing it.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

REPORT_PREFIX = "FAROPDF_OCR_REPORT"


def emit(report: dict, report_path: str = "") -> int:
    payload = json.dumps(report, ensure_ascii=False)
    if report_path:
        Path(report_path).write_text(payload, encoding="utf-8")
    print(REPORT_PREFIX + " " + payload, flush=True)
    return {"ok": 0, "unavailable": 3, "failed": 4}[report["status"]] if report["status"] != "invalid" else 2


def parse_pages(spec: str | None, total: int) -> set[int]:
    if not spec or not spec.strip():
        return set(range(1, total + 1))
    pages: set[int] = set()
    for segment in spec.split(","):
        segment = segment.strip()
        if not segment:
            continue
        if "-" in segment:
            start_text, end_text = segment.split("-", 1)
            start, end = int(start_text), int(end_text)
        else:
            start = end = int(segment)
        if start < 1 or end < start or end > total:
            raise ValueError(f"页码范围 {segment} 超出文档页数 {total}")
        pages.update(range(start, end + 1))
    return pages


def main() -> int:
    parser = argparse.ArgumentParser(description="FaroPDF → pdf-processor RapidOCR bridge")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--scripts-dir", required=True, help="pdf-processor/scripts directory")
    parser.add_argument("--pages", default="", help="1-based pages, e.g. 1,3-5; empty means all")
    parser.add_argument("--dpi", type=int, default=300)
    parser.add_argument("--min-score", type=float, default=0.5)
    parser.add_argument("--no-deskew", action="store_true")
    parser.add_argument("--redo", action="store_true", help="Re-recognise pages that already have a text layer")
    parser.add_argument("--report", default="", help="Also write the JSON report to this path")
    args = parser.parse_args()

    report: dict = {"status": "failed", "engine": None, "pages": [], "deskew": None, "elapsedMs": 0}
    if args.report:
        Path(args.report).write_text(json.dumps(report), encoding="utf-8")
    started = time.monotonic()
    sys.path.insert(0, args.scripts_dir)
    try:
        import fitz  # PyMuPDF
        import numpy as np
    except ImportError as error:
        return emit({**report, "status": "unavailable", "missing": [str(error)]}, args.report)
    try:
        from pdf_ocr_layered import _insert_text_blocks, page_has_text_layer
        import pdf_ocr_rapid_local
        from pdf_ocr_rapid_local import (
            build_rapid_engine,
            get_rapid_missing_dependencies,
            is_rapidocr_available,
            parse_rapidocr_result,
        )
        from pdf_stream_deskew import deskew_pdf_content_streams
    except ImportError as error:
        return emit({**report, "status": "unavailable", "missing": [f"pdf-processor: {error}"]}, args.report)

    if not is_rapidocr_available():
        return emit({**report, "status": "unavailable", "missing": get_rapid_missing_dependencies()}, args.report)
    report["engine"] = f"rapidocr:{pdf_ocr_rapid_local.RAPID_FLAVOR}"

    work_dir = Path(tempfile.mkdtemp(prefix="faropdf-ocr-"))
    try:
        with fitz.open(args.input) as probe:
            total_pages = len(probe)
        pages = parse_pages(args.pages, total_pages)
        work_path = Path(args.input)
        if not args.no_deskew:
            deskewed = work_dir / "deskewed.pdf"
            report["deskew"] = deskew_pdf_content_streams(
                args.input, deskewed, skip_pages=set(range(1, total_pages + 1)) - pages, quiet=True,
            )
            work_path = deskewed

        engine = build_rapid_engine()
        font = fitz.Font("cjk")
        document = fitz.open(work_path)
        try:
            for page_number in sorted(pages):
                page = document[page_number - 1]
                if not args.redo and page_has_text_layer(page, 1):
                    report["pages"].append({"page": page_number, "skipped": "existing-text"})
                    continue
                pixmap = page.get_pixmap(dpi=args.dpi, alpha=False)
                pixels = np.frombuffer(pixmap.samples, dtype=np.uint8).reshape(pixmap.height, pixmap.width, pixmap.n)
                if pixmap.n == 4:
                    pixels = pixels[:, :, :3]
                pixels = pixels[:, :, ::-1]  # RapidOCR expects BGR
                try:
                    raw = engine(pixels)
                except TypeError:
                    raw = engine(pixels.tobytes())
                rows = parse_rapidocr_result(raw)
                accepted = [row for row in rows if float(row[1]) >= args.min_score]
                inserted = _insert_text_blocks(
                    page, font, accepted,
                    scale_x=page.rect.width / float(pixmap.width),
                    scale_y=page.rect.height / float(pixmap.height),
                    min_score=args.min_score, cjk_normalize=True,
                    page_rotation=int(page.rotation) if page.rotation else 0,
                    source_name="RapidOCR", pno=page_number, total_pages=total_pages, quiet=True,
                ) if accepted else 0
                report["pages"].append({
                    "page": page_number, "blocks": inserted,
                    "chars": sum(len(str(row[0])) for row in accepted), "skipped": None,
                })
            try:
                document.subset_fonts()
            except Exception:
                pass
            document.save(args.output, garbage=3, deflate=True)
        finally:
            document.close()
        report["status"] = "ok"
        report["elapsedMs"] = int((time.monotonic() - started) * 1000)
        return emit(report, args.report)
    except ValueError as error:
        report["status"] = "invalid"
        report["error"] = str(error)
        return emit(report, args.report)
    except Exception as error:  # surfaced to the host, never a partial success
        report["error"] = f"{type(error).__name__}: {error}"
        return emit(report, args.report)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
