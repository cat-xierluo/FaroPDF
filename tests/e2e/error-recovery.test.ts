/**
 * CORE-01 弹药卡：错误恢复验收 e2e（production preview + Chromium）。
 *
 * 三类错误 fixture（tests/fixtures/error-pdfs/build-error-fixtures.mjs 运行时
 * 生成到 os.tmpdir，不入仓）：
 *   1. encrypted-user-password.pdf —— 加密 PDF：断言现有实现的**真实合同**——
 *      打开进入密码提示态（reader-error-screen + 密码输入），错密码 → 提示
 *      「密码错误，请重新输入。」可重试，对密码 → 正常打开。取消只关闭待解锁
 *      的标签，有其它文档时恢复邻近标签，否则回到欢迎页。
 *   2. truncated.pdf —— 合法 PDF 前半字节：corrupt 错误屏
 *      「PDF 解析失败，文件可能已损坏或不是有效 PDF。」（friendlyMessageForCode
 *      的 PdfParseError 固定文案）+ 错误屏「重新选择文件」入口可用；
 *   3. fake.pdf / empty.pdf —— 伪 PDF / 空文件：报错且不崩溃。
 *
 * 取消或错误后重新打开正常 fixture
 * reference.pdf 成功且无状态残留（复用 open-pipeline 验收 1 的入口 C 模式）。
 *
 * 端口：4200-4205（避开 4173-4177 / 4182-4187 / 4188-4193 / 4194-4199）。
 */
import { closeStatusPage, expandStatusPage } from "./statusPage";
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";
import { buildErrorFixtures, FIXTURE_PASSWORD } from "../fixtures/error-pdfs/build-error-fixtures.mjs";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");

/** 与 src/shared/errorMessages.ts / i18n dictionaries.ts 的现有合同一致。 */
const MSG_PDF_PARSE_ERROR = "PDF 解析失败，文件可能已损坏或不是有效 PDF。";
const MSG_PASSWORD_NEEDED = "请输入密码以打开此 PDF。";
const MSG_PASSWORD_INCORRECT = "密码错误，请重新输入。";

/** 错误 fixture 集合（beforeAll 生成）。 */
let FIXTURES: {
  encryptedPdf: string;
  truncatedPdf: string;
  fakePdf: string;
  emptyPdf: string;
};

let previewProc: ChildProcess | null = null;
let browser: Browser | null = null;
let previewUrl = "";

async function isPreviewUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function buildIfNeeded(): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    if (existsSync(DIST_DIR)) {
      resolveBuild();
      return;
    }
    const build = spawn(VITE_BIN, ["build", "--config", "config/vite.config.ts"], {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "inherit", "inherit"],
    });
    build.on("exit", (code) => {
      if (code === 0) resolveBuild();
      else rejectBuild(new Error(`vite build 退出码 ${code}`));
    });
    build.on("error", rejectBuild);
  });
}

function reserveFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        rejectPort(new Error("无法分配 error-recovery 预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
}

async function startPreview(): Promise<void> {
  const port = await reserveFreePort();
  previewUrl = `http://127.0.0.1:${port}/`;
  previewProc = spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: PROJECT_ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  for (let i = 0; i < 40; i += 1) {
    if (await isPreviewUp(previewUrl)) return;
    await delay(250);
  }
  throw new Error(`vite preview 未在临时端口 ${port} 就绪`);
}

/** 轮询状态栏直到匹配（默认 20s）。 */
async function waitForStatus(page: Page, expectStatus: RegExp, timeoutMs = 20_000): Promise<string> {
  let statusText = "";
  for (let i = 0; i < timeoutMs / 250; i += 1) {
    statusText = (await page.getByTestId("status-bar").innerText().catch(() => "")).trim();
    if (expectStatus.test(statusText)) return statusText;
    await delay(250);
  }
  // 失败诊断：当前停在哪个屏（loading / 错误文案 / Welcome）。
  const errorMessage = (await page.getByTestId("reader-error-message").innerText().catch(() => "")).trim();
  const screens = {
    loading: await page.getByTestId("reader-loading-screen").count(),
    error: await page.getByTestId("reader-error-screen").count(),
    welcome: await page.getByTestId("welcome-dropzone").count(),
    errorMessage,
  };
  throw new Error(
    `状态栏未在 ${timeoutMs}ms 内匹配 ${expectStatus}；实际为 ${JSON.stringify(statusText)}；屏幕=${JSON.stringify(screens)}`,
  );
}

/** 轮询直到 testid 元素数量等于 expected（默认 10s）。 */
async function waitForCount(page: Page, testId: string, expected: number, timeoutMs = 10_000): Promise<void> {
  for (let i = 0; i < timeoutMs / 200; i += 1) {
    if ((await page.getByTestId(testId).count()) === expected) return;
    await delay(200);
  }
  const actual = await page.getByTestId(testId).count();
  throw new Error(`[data-testid=${testId}] 数量未达到 ${expected}；实际 ${actual}`);
}

/** 轮询直到 testid 元素文本包含 fragment（默认 10s）。 */
async function waitForTextIncludes(page: Page, testId: string, fragment: string, timeoutMs = 10_000): Promise<void> {
  let actual = "";
  for (let i = 0; i < timeoutMs / 200; i += 1) {
    actual = (await page.getByTestId(testId).first().innerText().catch(() => "")).trim();
    if (actual.includes(fragment)) return;
    await delay(200);
  }
  throw new Error(`[data-testid=${testId}] 文本未包含 ${JSON.stringify(fragment)}；实际 ${JSON.stringify(actual)}`);
}

async function newPage(): Promise<Page> {
  if (!browser) throw new Error("browser 未就绪");
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
  await delay(1000);
  return page;
}

beforeAll(async () => {
  // 错误 fixture 运行时生成（os.tmpdir，不入仓；pdf-lib + 既有加密产物复制）。
  const tmpDir = await mkdtemp(resolve(tmpdir(), "faropdf-error-ammo-"));
  FIXTURES = await buildErrorFixtures(tmpDir);

  await buildIfNeeded();
  await startPreview();
  browser = await chromium.launch();
}, 240_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

describe("CORE-01 错误恢复验收（production）", () => {
  test("加密 PDF：密码提示 → 错密码可重试 → 对密码正常打开", async () => {
    const page = await newPage();
    try {
      await page.getByTestId("welcome-file-input").setInputFiles(FIXTURES.encryptedPdf);

      // 进入密码提示态：错误屏容器 + 密码输入 + 提交/取消（ReaderErrorScreen 密码分支）
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      await waitForCount(page, "reader-error-password-input", 1);
      await waitForCount(page, "reader-error-password-submit", 1);
      await waitForCount(page, "reader-error-password-cancel", 1);
      await waitForTextIncludes(page, "reader-error-message", MSG_PASSWORD_NEEDED);
      // 未输入密码时提交按钮禁用
      expect(await page.getByTestId("reader-error-password-submit").isDisabled()).toBe(true);

      // 错密码：回到提示态，文案切「密码错误」
      await page.getByTestId("reader-error-password-input").fill("definitely-wrong-password");
      await page.getByTestId("reader-error-password-submit").click();
      await waitForTextIncludes(page, "reader-error-message", MSG_PASSWORD_INCORRECT, 20_000);
      await waitForCount(page, "reader-error-password-input", 1);

      // 对密码：正常打开（ready），无错误残留
      await page.getByTestId("reader-error-password-input").fill(FIXTURE_PASSWORD);
      await page.getByTestId("reader-error-password-submit").click();
      await waitForStatus(page, /页码：\s*1\s*\/\s*\d+/, 45_000);
      await waitForTextIncludes(page, "status-bar-file", "encrypted-user-password.pdf");
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);

      // 关闭回 Welcome（无错误/加载残留）
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1, 10_000);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 180_000);

  test("取消密码仅关闭待解锁标签，单份回欢迎，多份恢复原文档", async () => {
    const page = await newPage();
    try {
      await page.getByTestId("welcome-file-input").setInputFiles(FIXTURES.encryptedPdf);
      await waitForCount(page, "reader-error-password-input", 1, 20_000);

      await page.getByTestId("reader-error-password-cancel").click();
      await waitForCount(page, "welcome-dropzone", 1);
      await waitForCount(page, "reader-error-password-input", 0);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByRole("tab").count()).toBe(0);

      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/, 45_000);
      await expandStatusPage(page);
      await page.getByRole("button", { name: "下一页", exact: true }).click();
      await closeStatusPage(page);
      await waitForStatus(page, /页码：\s*2\s*\/\s*5/);
      await page.locator('input[aria-label="选择本地 PDF 文件"]').setInputFiles(FIXTURES.encryptedPdf);
      await waitForCount(page, "reader-error-password-input", 1, 20_000);
      expect(await page.getByRole("tab").count()).toBe(2);
      await page.getByTestId("reader-error-password-cancel").click();
      await waitForStatus(page, /页码：\s*2\s*\/\s*5/);
      expect(await page.getByRole("tab").count()).toBe(1);
      expect(await page.getByTestId("reader-error-password-input").count()).toBe(0);
      await waitForTextIncludes(page, "status-bar-file", "reference.pdf");
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);
      expect(await page.getByTestId("status-bar-file").count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 180_000);

  test("截断损坏 PDF：corrupt 错误屏 + 重新打开入口可用 → reference.pdf 无残留", async () => {
    const page = await newPage();
    try {
      await page.getByTestId("welcome-file-input").setInputFiles(FIXTURES.truncatedPdf);
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      // 现有合同：InvalidPDFException → PdfParseError → 固定中文文案
      await waitForTextIncludes(page, "reader-error-message", MSG_PDF_PARSE_ERROR);
      await waitForTextIncludes(page, "status-bar-file", "truncated.pdf");
      // 密码分支不出现（非加密失败）
      expect(await page.getByTestId("reader-error-password-input").count()).toBe(0);

      // 错误屏「重新选择文件」入口可用：打开正常 fixture 成功且无残留
      await page.getByTestId("reader-error-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/, 45_000);
      await waitForTextIncludes(page, "status-bar-file", "reference.pdf");
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);
      expect(await page.getByTestId("status-bar-file").count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 180_000);

  test("伪 PDF / 空文件：报错不崩溃，错误屏可恢复到 reference.pdf", async () => {
    const page = await newPage();
    try {
      // 伪 PDF（.pdf 扩展名 + 纯文本内容）
      await page.getByTestId("welcome-file-input").setInputFiles(FIXTURES.fakePdf);
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      await waitForTextIncludes(page, "reader-error-message", MSG_PDF_PARSE_ERROR);
      expect(await page.getByTestId("reader-error-password-input").count()).toBe(0);

      // 从错误屏恢复：正常文档打开成功（应用未崩溃、链路仍可用）
      await page.getByTestId("reader-error-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/, 45_000);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);

      // 空文件（0 字节）：同类错误屏，应用不崩溃
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.getByTestId("welcome-file-input").setInputFiles(FIXTURES.emptyPdf);
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      await waitForTextIncludes(page, "reader-error-message", MSG_PDF_PARSE_ERROR);

      // 再次可恢复
      await page.getByTestId("reader-error-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/, 45_000);
      await waitForTextIncludes(page, "status-bar-file", "reference.pdf");
      expect(await page.getByTestId("status-bar-file").count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 180_000);
});
