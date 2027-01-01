#!/usr/bin/env python3
"""Download the built-in OCR model registry into a target directory with SHA-256 verification.

Usage: python3 scripts/ocr/fetch_models.py <target-dir>

Reuses ``faropdf_ocr.models`` as the single source of truth for file names, URLs, sizes and
digests, so CI and local setup never duplicate the registry. Resumes ``.part`` files and
fails closed on size or digest mismatch. Requires ``curl`` on PATH.
"""
from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from faropdf_ocr import models  # noqa: E402


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(model: dict, target: Path) -> None:
    final = target / model["file"]
    if final.is_file() and final.stat().st_size == model["bytes"] and sha256_of(final) == model["sha256"]:
        print(f"[fetch_models] {model['file']} already verified")
        return
    part = target / f"{model['file']}.part"
    print(f"[fetch_models] downloading {model['file']} ({model['bytes']} bytes)")
    subprocess.run(
        ["curl", "--location", "--fail", "--silent", "--show-error", "--continue-at", "-",
         "--output", str(part), model["url"]],
        check=True,
    )
    actual_size = part.stat().st_size
    if actual_size != model["bytes"]:
        part.unlink(missing_ok=True)
        raise SystemExit(f"[fetch_models] size mismatch for {model['file']}: {actual_size} != {model['bytes']}")
    actual_sha = sha256_of(part)
    if actual_sha != model["sha256"]:
        part.unlink(missing_ok=True)
        raise SystemExit(f"[fetch_models] sha256 mismatch for {model['file']}: {actual_sha}")
    part.replace(final)
    print(f"[fetch_models] verified {model['file']}")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    target = Path(sys.argv[1])
    target.mkdir(parents=True, exist_ok=True)
    for model in models.MODELS:
        fetch(model, target)
    print(f"[fetch_models] {len(models.MODELS)} models ready in {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
