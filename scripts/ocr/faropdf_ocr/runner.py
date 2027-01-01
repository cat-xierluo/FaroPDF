"""FaroPDF OCR runner: ``check`` reports readiness, ``run`` writes a dual-layer PDF.

The host embeds this package, stages it next to the output and prints one JSON line::

    FAROPDF_OCR_REPORT {"status": "ok"|"unavailable"|"invalid"|"failed", ...}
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
    return {"ok": 0, "unavailable": 3, "invalid": 2, "failed": 4}[report["status"]]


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


def models() -> int:
    """Print the model registry so the host never duplicates names, URLs, sizes or digests."""
    from . import models as registry

    print("FAROPDF_OCR_MODELS " + json.dumps(registry.MODELS, ensure_ascii=False), flush=True)
    return 0


def check(model_dir: str | None, report_path: str) -> int:
    from . import models

    return emit({"status": "ok", "environment": models.environment_status(model_dir)}, report_path)


def run(args) -> int:
    report: dict = {"status": "failed", "engine": None, "pages": [], "deskew": None, "elapsedMs": 0}
    started = time.monotonic()
    try:
        from ._pymupdf import fitz
        import numpy as np
        from . import models, rapid
        from .deskew import deskew_pdf_content_streams
        from .textlayer import insert_text_blocks, page_has_text_layer
    except ImportError as error:
        return emit({**report, "status": "unavailable", "missing": [str(error)]}, args.report)

    environment = models.environment_status(args.model_dir)
    if not environment["ready"]:
        return emit({**report, "status": "unavailable", "missing": environment["missingDependencies"], "models": environment["models"]}, args.report)
    report["engine"] = f"rapidocr:{rapid.RAPID_FLAVOR}"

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

        engine = rapid.build_engine(args.model_dir)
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
                rows = rapid.parse_result(raw)
                accepted = [row for row in rows if float(row[1]) >= args.min_score]
                inserted = insert_text_blocks(
                    page, font, accepted,
                    scale_x=page.rect.width / float(pixmap.width),
                    scale_y=page.rect.height / float(pixmap.height),
                    min_score=args.min_score, page_rotation=int(page.rotation) if page.rotation else 0,
                ) if accepted else 0
                report["pages"].append({"page": page_number, "blocks": inserted, "chars": sum(len(str(row[0])) for row in accepted), "skipped": None})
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
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
        return emit(report, args.report)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="faropdf-ocr", description="FaroPDF 内置 OCR 运行器")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("models", help="输出模型清单 JSON")
    check_parser = sub.add_parser("check", help="报告依赖与模型就绪状态")
    check_parser.add_argument("--model-dir", default="")
    check_parser.add_argument("--report", default="")
    run_parser = sub.add_parser("run", help="识别并写出双层 PDF")
    run_parser.add_argument("--input", required=True)
    run_parser.add_argument("--output", required=True)
    run_parser.add_argument("--model-dir", default="")
    run_parser.add_argument("--pages", default="", help="1-based pages, e.g. 1,3-5; empty means all")
    run_parser.add_argument("--dpi", type=int, default=300)
    run_parser.add_argument("--min-score", type=float, default=0.5)
    run_parser.add_argument("--no-deskew", action="store_true")
    run_parser.add_argument("--redo", action="store_true", help="Re-recognise pages that already have a text layer")
    run_parser.add_argument("--report", default="")
    args = parser.parse_args(argv)
    if args.command == "models":
        return models()
    if args.command == "check":
        return check(args.model_dir or None, args.report)
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
