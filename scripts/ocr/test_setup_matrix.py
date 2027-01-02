"""ISS-UX-19：只用合成目录/环境验证 CI 合同，不安装包或下载模型。"""
import copy
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pip._vendor.packaging.markers import default_environment

from check_setup_matrix import (
    IMPORTS, RUST_SOURCE, active_pins, assert_runner, pip_command, pip_environment,
    probe_target, read_packages, verify_model_registry,
)
from faropdf_ocr import models


def marker_environment(system, arch, version):
    env = default_environment()
    env.update({
        "sys_platform": system,
        "platform_machine": arch,
        "platform_system": "Windows" if system == "win32" else "Darwin",
        "os_name": "nt" if system == "win32" else "posix",
        "python_version": version,
        "python_full_version": version + ".0",
    })
    return env


class SourceContract(unittest.TestCase):
    def setUp(self):
        self.source = RUST_SOURCE.read_text(encoding="utf-8")
        self.entries = read_packages(self.source)

    def test_every_matrix_cell_resolves_four_distinct_direct_pins(self):
        environments = [
            ("win32", "AMD64"),
            ("darwin", "x86_64"),
            ("darwin", "arm64"),
        ]
        cells = {}
        for system, arch in environments:
            for version in ("3.9", "3.10", "3.11", "3.14"):
                with self.subTest(system=system, arch=arch, version=version):
                    active = active_pins(self.entries, marker_environment(system, arch, version))
                    self.assertTrue(set(IMPORTS) <= active.keys())
                    cells[system, arch, version] = active
        # 验证环境标记的分档关系（不复写任何真实依赖版本常量）。
        win = lambda v: cells["win32", "AMD64", v]
        intel = lambda v: cells["darwin", "x86_64", v]
        arm = lambda v: cells["darwin", "arm64", v]
        self.assertEqual(len({win("3.9")["onnxruntime"], win("3.10")["onnxruntime"], win("3.11")["onnxruntime"]}), 3)
        self.assertEqual(intel("3.11")["onnxruntime"], win("3.10")["onnxruntime"])
        self.assertEqual(intel("3.14")["onnxruntime"], intel("3.11")["onnxruntime"])
        self.assertEqual(arm("3.14")["onnxruntime"], win("3.11")["onnxruntime"])

    def test_source_version_change_flows_to_pip_and_expected_version(self):
        # 只改变传入的合成源码字符串，不修改真实 Rust 文件。
        original = r'(?m)^(\s*"rapidocr==)[0-9.]+(",)$'
        replacement = "rapidocr==999.123.456"
        changed, count = re.subn(original, r'\g<1>999.123.456\g<2>', self.source)
        self.assertEqual(count, 1)
        parsed = read_packages(changed)
        self.assertIn(replacement, parsed)
        expected = active_pins(parsed, marker_environment("darwin", "arm64", "3.14"))
        self.assertEqual(expected["rapidocr"], "999.123.456")
        cmd = pip_command(Path("synthetic-target"), parsed)
        self.assertEqual(cmd[-len(parsed):], parsed)
        self.assertIn("--only-binary=:all:", cmd)
        self.assertIn("--target", cmd)
        self.assertNotIn("--upgrade", cmd)
        self.assertNotIn("--no-deps", cmd)

    def test_source_parse_drift_duplicate_and_marker_gap_are_errors(self):
        for bad in (
            self.source.replace("const PIP_PACKAGES:", "const OTHER:"),
            self.source + "\n" + self.source,
            self.source.replace('    "rapidocr==', '    concat!("rapidocr==', 1),
        ):
            with self.subTest(kind=len(bad)), self.assertRaises(ValueError):
                read_packages(bad)
        env = marker_environment("darwin", "arm64", "3.14")
        with self.assertRaises(ValueError):
            active_pins(self.entries + [next(x for x in self.entries if x.startswith("rapidocr=="))], env)
        with self.assertRaises(ValueError):
            active_pins([x for x in self.entries if not x.startswith("rapidocr==")], env)
        with self.assertRaises(ValueError):
            active_pins(self.entries + ["synthetic-package>=1"], env)

    def test_pip_environment_does_not_inherit_indexes_or_configs(self):
        env = pip_environment({"PIP_INDEX_URL": "synthetic", "pip_extra_index_url": "synthetic",
                               "PIP_CONFIG_FILE": "synthetic", "PATH": "unchanged"})
        self.assertEqual(env, {"PATH": "unchanged", "PIP_CONFIG_FILE": os.devnull})


class TargetContract(unittest.TestCase):
    def fake_install(self, target: Path, pins: dict):
        for name, version in pins.items():
            info = target / f"{name}-{version}.dist-info"
            info.mkdir()
            (info / "METADATA").write_text(f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n", encoding="utf-8")
            for module in IMPORTS.get(name, []):
                pkg = target / module
                pkg.mkdir()
                (pkg / "__init__.py").write_text("# synthetic import fixture\n", encoding="utf-8")

    def test_import_and_version_origin_uses_only_fresh_target(self):
        pins = {name: "999.0" for name in IMPORTS}
        pins["synthetic-extra"] = "1.0"
        with tempfile.TemporaryDirectory(prefix="faro-matrix-test-") as tmp:
            target = Path(tmp)
            self.fake_install(target, pins)
            probe_target(target, pins)
            with self.assertRaises(subprocess.CalledProcessError):
                probe_target(target, {**pins, "rapidocr": "998.0"})
            (target / "PIL" / "__init__.py").unlink()
            # Remove namespace directory so a missing real import cannot be
            # supplied by a runner-installed Pillow or inherited PYTHONPATH.
            (target / "PIL").rmdir()
            with self.assertRaises(subprocess.CalledProcessError):
                probe_target(target, pins)

    def test_runner_does_not_accept_wrong_minor_or_architecture(self):
        with patch.object(sys, "platform", "darwin"), patch.object(sys, "version_info", type("Version", (), {"major": 3, "minor": 11})()), patch("platform.machine", return_value="arm64"):
            assert_runner("3.11", "darwin", "arm64")
            for wrong in [("3.10", "darwin", "arm64"), ("3.11", "darwin", "x64"), ("3.11", "win32", "arm64")]:
                with self.assertRaises(RuntimeError):
                    assert_runner(*wrong)


class ModelContract(unittest.TestCase):
    def test_actual_official_registry_shape_and_reject_unverified_sources(self):
        verify_model_registry(models.MODELS)
        for key, value in [("url", "https://example.invalid/model"),
                           ("url", "https://www.modelscope.cn@elsewhere.invalid/models/RapidAI/RapidOCR/resolve/x"),
                           ("sha256", "unknown"), ("bytes", 0), ("file", "../synthetic")]:
            with self.subTest(key=key, value=value):
                data = copy.deepcopy(models.MODELS)
                data[0][key] = value
                with self.assertRaises(ValueError):
                    verify_model_registry(data)
        with self.assertRaises(ValueError):
            verify_model_registry([])
        data = copy.deepcopy(models.MODELS)
        data[1]["file"] = data[0]["file"]
        with self.assertRaises(ValueError):
            verify_model_registry(data)


if __name__ == "__main__":
    unittest.main()
