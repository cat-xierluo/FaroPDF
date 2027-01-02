#!/usr/bin/env python3
"""CI-only checks for the existing first-run OCR dependency/model inputs (ISS-UX-19)."""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

SCRIPT_DIR = Path(__file__).resolve().parent
RUST_SOURCE = SCRIPT_DIR.parents[1] / "src-tauri" / "src" / "ocr_setup.rs"
IMPORTS = {
    "rapidocr": ["rapidocr"],
    "onnxruntime": ["onnxruntime"],
    "pymupdf": ["pymupdf", "fitz"],
    "pillow": ["PIL"],
}


def read_packages(source: str) -> list[str]:
    """只接受实际 Rust 字符串数组的受支持语法；任何解析漂移都失败。"""
    arrays = re.findall(
        r"(?ms)^\s*const\s+PIP_PACKAGES\s*:\s*&\[\s*&str\s*\]\s*=\s*&\[(.*?)^\s*\];",
        source,
    )
    if len(arrays) != 1:
        raise ValueError("PIP_PACKAGES 数组必须唯一且使用受支持的普通字符串语法")
    # Rust 当前普通字符串字面量与 JSON 转义兼容；不 eval、不跳过未知 token。
    raw = re.sub(r",\s*$", "", arrays[0])
    try:
        entries = json.loads("[" + raw + "]")
    except json.JSONDecodeError as error:
        raise ValueError("PIP_PACKAGES 格式变化，请显式更新 CI 解析器") from error
    if not entries or any(not isinstance(entry, str) or not entry.strip() for entry in entries):
        raise ValueError("PIP_PACKAGES 必须为非空字符串列表")
    return entries


def active_pins(entries: list[str], environment: dict | None = None) -> dict[str, str]:
    # CI 使用同一 pip 自带的 PEP 508 解析器，不在 OCR 依赖中引入额外包。
    # pip 内部解析器移动/缺失必须红灯，不能改为猜测环境标记。
    from pip._vendor.packaging.requirements import Requirement
    from pip._vendor.packaging.utils import canonicalize_name

    pins = {}
    for text in entries:
        req = Requirement(text)
        specs = list(req.specifier)
        if req.url or req.extras or len(specs) != 1 or specs[0].operator != "==" or "*" in specs[0].version:
            raise ValueError("PIP_PACKAGES 必须均为带可选环境标记的精确版本")
        if req.marker is not None and not req.marker.evaluate(environment=environment):
            continue
        name = canonicalize_name(req.name)
        if name in pins:
            raise ValueError(f"环境标记重叠：{name}")
        pins[name] = specs[0].version
    if not set(IMPORTS) <= pins.keys():
        raise ValueError("环境标记未涵盖全部四项 OCR 直接依赖")
    return pins


def pip_command(target: Path, entries: list[str]) -> list[str]:
    # 参数仍来自实际 Rust 数组。CI 强制 wheel；运行时当前并未强制 wheel-only。
    return [
        sys.executable, "-I", "-m", "pip", "install",
        "--index-url", "https://pypi.org/simple", "--only-binary=:all:",
        "--target", str(target),
        "--no-warn-script-location", "--disable-pip-version-check",
        "--progress-bar", "off", "--no-cache-dir", "--no-input",
        *entries,
    ]


def pip_environment(parent: dict[str, str]) -> dict[str, str]:
    # 避免 runner 预装的私有镜像、额外索引、代理式 PIP 参数影响公共依赖验证。
    # 官方 pip 配置文档：PIP_CONFIG_FILE=os.devnull 禁用所有配置文件。
    env = {key: value for key, value in parent.items() if not key.upper().startswith("PIP_")}
    env["PIP_CONFIG_FILE"] = os.devnull
    return env


PROBE = r"""
import importlib
import importlib.metadata
import json
from pathlib import Path
import re
import sys

target = Path(sys.argv[1]).resolve()
pins = json.loads(sys.argv[2])
imports = json.loads(sys.argv[3])
sys.path.insert(0, str(target))
normalize = lambda value: re.sub(r"[-_.]+", "-", value).lower()
found = {}
for dist in importlib.metadata.distributions(path=[str(target)]):
    name = normalize(dist.metadata["Name"])
    if name in pins:
        if name in found:
            raise RuntimeError(f"目标中存在重复发行包：{name}")
        found[name] = dist
for name, version in sorted(pins.items()):
    dist = found.get(name)
    if dist is None or dist.version != version or Path(dist.locate_file("")).resolve() != target:
        raise RuntimeError(f"目标发行包缺失、版本或位置不符：{name}（期望 {version}）")
    for module_name in imports.get(name, []):
        module = importlib.import_module(module_name)
        origin = getattr(module, "__file__", None)
        if not origin or target not in Path(origin).resolve().parents:
            raise RuntimeError(f"模块未从临时安装目录导入：{module_name}")
    print(f"[ocr-matrix] verified {name}=={version}")
"""


def probe_target(target: Path, pins: dict[str, str]) -> None:
    # -I -S 排除当前目录、继承 PYTHONPATH 和解释器全局 site-packages；
    # 唯一新增的第三方导入路径是此次全新的 --target。
    subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-c", PROBE, str(target),
         json.dumps(pins), json.dumps(IMPORTS)],
        check=True,
    )


def assert_runner(python_version: str, system: str, architecture: str) -> None:
    actual_python = f"{sys.version_info.major}.{sys.version_info.minor}"
    machine = platform.machine().lower()
    machines = {"x64": {"amd64", "x86_64"}, "arm64": {"arm64", "aarch64"}}
    if actual_python != python_version or sys.platform != system or machine not in machines[architecture]:
        raise RuntimeError(
            f"矩阵实际解释器/架构不符：期望 {python_version}/{system}/{architecture}，"
            f"实际 {actual_python}/{sys.platform}/{machine}"
        )
    print(f"[ocr-matrix] runner {sys.version.split()[0]} / {sys.platform} / {machine}", flush=True)


def verify_model_registry(registry: list[dict]) -> None:
    # 只从当前内置官方 RapidAI 模型清单取 URL、字节数、SHA；不要复制哈希。
    if len(registry) != 3 or {model.get("id") for model in registry} != {"det", "rec", "cls"}:
        raise ValueError("内置模型清单须含唯一检测、方向及识别三项")
    files = set()
    for model in registry:
        file = model.get("file")
        size = model.get("bytes")
        digest = model.get("sha256")
        url = urlsplit(model.get("url", ""))
        if (
            not isinstance(file, str) or not file or file in {".", ".."} or "/" in file or "\\" in file
            or ":" in file or file in files
            or type(size) is not int or size <= 0
            or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
            or url.scheme != "https" or url.netloc != "www.modelscope.cn"
            or not url.path.startswith("/models/RapidAI/RapidOCR/resolve/")
            or url.query or url.fragment
        ):
            raise ValueError("内置模型清单不是约定官方源或缺少有效校验")
        files.add(file)


def verify_dependencies(target: Path) -> None:
    entries = read_packages(RUST_SOURCE.read_text(encoding="utf-8"))
    pins = active_pins(entries)
    print("[ocr-matrix] active direct pins:", json.dumps(pins, sort_keys=True), flush=True)
    subprocess.run(pip_command(target, entries), env=pip_environment(dict(os.environ)), check=True)
    probe_target(target, pins)


def verify_models(target: Path) -> None:
    sys.path.insert(0, str(SCRIPT_DIR))
    from faropdf_ocr import models

    verify_model_registry(models.MODELS)
    subprocess.run([sys.executable, "-I", "-B", str(SCRIPT_DIR / "fetch_models.py"), str(target)], check=True)
    status = models.model_status(str(target))
    if len(status) != 3 or not all(item["ok"] for item in status):
        raise RuntimeError("模型下载后的独立大小与 SHA-256 核验失败")
    print("[ocr-matrix] three official model files verified", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("deps", "models"))
    parser.add_argument("--python-version", required=True, choices=("3.9", "3.10", "3.11", "3.14"))
    parser.add_argument("--system", required=True, choices=("win32", "darwin"))
    parser.add_argument("--architecture", required=True, choices=("x64", "arm64"))
    args = parser.parse_args()
    assert_runner(args.python_version, args.system, args.architecture)
    with tempfile.TemporaryDirectory(prefix=f"faropdf-ocr-{args.phase}-", dir=os.environ.get("RUNNER_TEMP")) as tmp:
        if args.phase == "deps":
            verify_dependencies(Path(tmp))
        else:
            verify_models(Path(tmp))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
