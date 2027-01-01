/**
 * FaroPDF 内置 OCR 运行时的真实集成测试（ISS-UX-15/16）。
 *
 * 实际执行 `python -m faropdf_ocr`（scripts/ocr/faropdf_ocr），复用仓库内置的内容流纠偏与
 * RapidOCR 文字层排版，对扫描 fixture 的指定页生成双层 PDF，再用 `pdftotext` 抽取验证。
 * 模型目录优先取 `FAROPDF_OCR_MODEL_DIR`，否则使用本机 rapidocr 包自带的模型目录；
 * 原件保持不变，缺模型时退出码 3 且不产生输出（宿主据此引导首次下载）。
 *
 * 跳过条件：本机没有可用的 Python 运行时（rapidocr + onnxruntime + pymupdf）、模型或 pdftotext。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const PROJECT_ROOT = process.cwd();
const PACKAGE_PARENT = resolve(PROJECT_ROOT, "scripts/ocr");
const FIXTURE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/ocr/scan-only-sample.pdf");
const PYTHON_CANDIDATES = [process.env.FAROPDF_OCR_PYTHON, "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].filter(Boolean) as string[];

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(command, args, { cwd: PACKAGE_PARENT, encoding: "utf8", timeout: 180_000, env });
}

function hasTool(command: string) {
  return spawnSync(command, ["-v"], { encoding: "utf8" }).status === 0;
}

function findRuntime(): { python: string; modelDir: string } | null {
  for (const python of PYTHON_CANDIDATES) {
    if (!existsSync(python)) continue;
    if (spawnSync(python, ["-c", "import rapidocr, onnxruntime, fitz, cv2, numpy"], { encoding: "utf8" }).status !== 0) continue;
    const modelDir = process.env.FAROPDF_OCR_MODEL_DIR
      ?? spawnSync(python, ["-c", "import os, rapidocr; print(os.path.join(os.path.dirname(rapidocr.__file__), 'models'))"], { encoding: "utf8" }).stdout.trim();
    if (modelDir && existsSync(join(modelDir, "PP-OCRv6_det_small.onnx"))) return { python, modelDir };
  }
  return null;
}

const runtime = findRuntime();
const available = Boolean(runtime) && hasTool("pdftotext");
const reason = !runtime ? "没有安装 rapidocr + onnxruntime + pymupdf 的 Python 运行时或模型" : !hasTool("pdftotext") ? "pdftotext 不可用" : "";

describe.skipIf(!available)("内置 OCR 运行时（真实 RapidOCR 引擎）", () => {
  let workDir: string;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "faropdf-builtin-ocr-"));
    if (!available) console.warn(`[skip] ${reason}`);
  });
  afterAll(async () => { await rm(workDir, { recursive: true, force: true }); });

  test("指定页识别出可检索文字层，报告可解析，原件不变", async () => {
    const input = join(workDir, "scan.pdf");
    const output = join(workDir, "scan-ocr.pdf");
    const report = join(workDir, "report.json");
    await copyFile(FIXTURE_PDF, input);
    const original = await readFile(input);
    const result = run(runtime!.python, ["-m", "faropdf_ocr", "run", "--input", input, "--output", output, "--model-dir", runtime!.modelDir, "--pages", "2", "--report", report]);
    expect(result.status, result.stderr).toBe(0);
    const summary = JSON.parse(await readFile(report, "utf8"));
    expect(summary.status).toBe("ok");
    expect(summary.engine).toMatch(/^rapidocr:/);
    expect(summary.pages).toEqual([expect.objectContaining({ page: 2, skipped: null })]);
    expect(summary.pages[0].chars).toBeGreaterThan(10);
    expect(summary.deskew).toEqual(expect.objectContaining({ total_pages: 2 }));
    const text = run("pdftotext", ["-f", "2", "-l", "2", output, "-"]).stdout;
    expect(text).toContain("line");
    expect(await readFile(input)).toEqual(original);
    expect(run("pdftotext", ["-f", "1", "-l", "1", output, "-"]).stdout.trim()).toBe("");
  }, 180_000);

  test("缺模型时拒绝运行且不下载、不产生输出", async () => {
    const input = join(workDir, "scan.pdf");
    const output = join(workDir, "missing.pdf");
    const report = join(workDir, "missing-report.json");
    const result = run(runtime!.python, ["-m", "faropdf_ocr", "run", "--input", input, "--output", output, "--model-dir", join(workDir, "no-models"), "--report", report]);
    expect(result.status).toBe(3);
    const summary = JSON.parse(await readFile(report, "utf8"));
    expect(summary.status).toBe("unavailable");
    expect(summary.models.every((model: { ok: boolean }) => !model.ok)).toBe(true);
    expect(existsSync(output)).toBe(false);
  });

  test("页码超出范围时拒绝并不产生输出", async () => {
    const input = join(workDir, "scan.pdf");
    const output = join(workDir, "invalid.pdf");
    const report = join(workDir, "invalid-report.json");
    const result = run(runtime!.python, ["-m", "faropdf_ocr", "run", "--input", input, "--output", output, "--model-dir", runtime!.modelDir, "--pages", "9", "--report", report]);
    expect(result.status).toBe(2);
    expect(JSON.parse(await readFile(report, "utf8")).status).toBe("invalid");
    expect(existsSync(output)).toBe(false);
  });

  test("环境检查报告依赖、模型完整性与就绪状态", () => {
    const report = join(workDir, "check.json");
    const result = run(runtime!.python, ["-m", "faropdf_ocr", "check", "--model-dir", runtime!.modelDir, "--report", report]);
    expect(result.status, result.stderr).toBe(0);
    const summary = JSON.parse(readFileSync(report, "utf8"));
    expect(summary.environment).toMatchObject({ depsOk: true, modelsOk: true, ready: true });
    expect(summary.environment.models).toHaveLength(3);
  });
});
