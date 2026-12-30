/**
 * FaroPDF → pdf-processor RapidOCR 桥接的真实集成测试（ISS-UX-06）。
 *
 * 实际执行 `scripts/ocr/faropdf_pdf_processor_bridge.py`，复用本机 pdf-processor 技能的
 * 内容流纠偏与 RapidOCR 文字层写入，对扫描 fixture 的指定页生成双层 PDF，再用
 * `pdftotext` 抽取验证。原件保持不变，报告文件可解析。
 *
 * 跳过条件：本机没有 pdf-processor 技能目录、可用的 Python（pymupdf + rapidocr）或
 * pdftotext 时跳过并打印原因（CI 不预装这些工具）。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const PROJECT_ROOT = process.cwd();
const BRIDGE = resolve(PROJECT_ROOT, "scripts/ocr/faropdf_pdf_processor_bridge.py");
const FIXTURE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/ocr/scan-only-sample.pdf");
const PYTHON_CANDIDATES = [process.env.FAROPDF_OCR_PYTHON, "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].filter(Boolean) as string[];

function run(command: string, args: string[]) {
  return spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
}

function hasTool(command: string) {
  // poppler's pdftotext exits 1 for `--version` but 0 for `-v`.
  return spawnSync(command, ["-v"], { encoding: "utf8" }).status === 0;
}

function findInterpreter(): string | null {
  for (const python of PYTHON_CANDIDATES) {
    if (existsSync(python) && spawnSync(python, ["-c", "import fitz, numpy, rapidocr"], { encoding: "utf8" }).status === 0) return python;
  }
  return null;
}

const scriptsDir = process.env.FAROPDF_PDF_PROCESSOR_DIR ?? join(homedir(), ".codex/skills/pdf-processor/scripts");
const python = findInterpreter();
const available = existsSync(scriptsDir + "/pdf_ocr_rapid_local.py") && existsSync(scriptsDir + "/pdf-ocr.py") && Boolean(python) && hasTool("pdftotext");
const reason = !existsSync(scriptsDir + "/pdf_ocr_rapid_local.py") ? "pdf-processor 技能不可用" : !python ? "没有安装 pymupdf + rapidocr 的 Python" : !hasTool("pdftotext") ? "pdftotext 不可用" : "";

describe.skipIf(!available)("pdf-processor RapidOCR 桥接（真实本机引擎）", () => {
  let workDir: string;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "faropdf-rapid-ocr-"));
    if (!available) console.warn(`[skip] ${reason}`);
  });
  afterAll(async () => { await rm(workDir, { recursive: true, force: true }); });

  test("指定页识别出可检索文字层，报告可解析，原件不变", async () => {
    const input = join(workDir, "scan.pdf");
    const output = join(workDir, "scan-ocr.pdf");
    const report = join(workDir, "report.json");
    await copyFile(FIXTURE_PDF, input);
    const original = await readFile(input);
    const result = run(python!, [BRIDGE, "--input", input, "--output", output, "--scripts-dir", scriptsDir, "--pages", "2", "--report", report]);
    expect(result.status, result.stderr).toBe(0);
    const summary = JSON.parse(await readFile(report, "utf8"));
    expect(summary.status).toBe("ok");
    expect(summary.pages).toEqual([expect.objectContaining({ page: 2, skipped: null })]);
    expect(summary.pages[0].chars).toBeGreaterThan(10);
    expect(summary.deskew).toEqual(expect.objectContaining({ total_pages: 2 }));
    const text = run("pdftotext", ["-f", "2", "-l", "2", output, "-"]).stdout;
    expect(text).toContain("line");
    expect(await readFile(input)).toEqual(original);
    const firstPageOnly = run("pdftotext", ["-f", "1", "-l", "1", output, "-"]).stdout.trim();
    expect(firstPageOnly).toBe("");
  }, 180_000);

  test("页码超出范围时拒绝并不产生输出", async () => {
    const input = join(workDir, "scan.pdf");
    const output = join(workDir, "invalid.pdf");
    const report = join(workDir, "invalid-report.json");
    const result = run(python!, [BRIDGE, "--input", input, "--output", output, "--scripts-dir", scriptsDir, "--pages", "9", "--report", report]);
    expect(result.status).toBe(2);
    expect(JSON.parse(await readFile(report, "utf8")).status).toBe("invalid");
    expect(existsSync(output)).toBe(false);
  });
});
