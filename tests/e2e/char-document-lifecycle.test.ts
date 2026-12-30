/**
 * ISS-RDR-04 characterization probe — 2026-08-29 production 阻断级失败 #3。
 *
 * 失败现象（production preview / dist 构建 / 1280x820 视口）：
 *   1. Welcome 屏通过欢迎屏的 file input 打开 reference.pdf（5 页）→ tab 显示
 *      "reference.pdf"，画布正常
 *   2. 之后通过顶部（Toolbar 隐藏）file input 选 reference-form.pdf（1 页）
 *   3. 内容已切换：画布、pageCount、文字层、footer 全部反映 reference-form
 *   4. 但顶 tab 行 TitlebarTabs 仍显示 "reference.pdf" — tab 标题没有随内容
 *      切换而更新
 *
 * 根因（ISS-RDR-04 已确认）：App 只有一个 useReaderController，但 UI/TabStore
 * 声称多文档；activateTab 只切 store 不切 reader；浏览器 File 空 path 判重。
 *
 * 【ISS-RDR-04 修复后的探针适配】假多 Tab 行（TitlebarTabs）已从第一版 UI 隐藏
 * （DEC-203 单文档第一阶段），原断言 B 的 Tab 元素不再存在。按「文档身份单一
 * 真值」原则，断言 B 适配到等价可见 surface：L2 单文档标题条的文件名
 * （[data-testid="status-bar-file"]，ReadingShell 渲染 reader.state.document.name）。
 * 断言 A（状态栏 pageCount）不变。
 *
 * 注：Reference 与 form 复用既有 fixtures：
 *   - tests/fixtures/expert/reference.pdf
 *   - tests/fixtures/forms/reference-form.pdf（既已存在，verify-prod-render.mjs
 *     用到，不在本任务 allowed files / fixtures 修改权限内）。
 */
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const FORM_PDF = resolve(PROJECT_ROOT, "tests/fixtures/forms/reference-form.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
// 单独端口：4175，避开 char-reading/char-geometry 的 4173/4174。
const PREVIEW_PORT = 4175;
const PREVIEW_URL = `http://localhost:${PREVIEW_PORT}/`;

let previewProc: ChildProcess | null = null;
let browser: Browser | null = null;

async function isPreviewUp(): Promise<boolean> {
  try {
    const res = await fetch(PREVIEW_URL, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForPreview(timeoutMs = 60_000): Promise<void> {
  for (let i = 0; i < timeoutMs / 500; i += 1) {
    if (await isPreviewUp()) return;
    await delay(500);
  }
  throw new Error(`vite preview 未在 ${timeoutMs}ms 内就绪：${PREVIEW_URL}`);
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

function spawnPreview(): ChildProcess {
  return spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--port", String(PREVIEW_PORT), "--strictPort"],
    {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "ignore", "inherit"],
      detached: true,
    },
  );
}

async function openLoadedPage(): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  const b = await chromium.launch();
  const context = await b.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
  await delay(1500);

  // Welcome 屏先开 reference.pdf。
  const welcomeInput = page.getByTestId("welcome-file-input");
  await welcomeInput.setInputFiles(REFERENCE_PDF);

  for (let i = 0; i < 40; i += 1) {
    const ready = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll("canvas"));
      return canvases.length > 0 && canvases.every((c) => c.width > 0 && c.height > 0);
    });
    if (ready) break;
    await delay(300);
  }
  return { browser: b, context, page };
}

beforeAll(async () => {
  await buildIfNeeded();
  previewProc = spawnPreview();
  await waitForPreview();
  browser = await chromium.launch();
}, 180_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

const RUN_CHAR_PROBES = process.env.FAROPDF_CHAR_PROBES === "1";

// PM 收口整合:characterization 探针默认 skip,保持默认测试链全绿;
// 修复验收时用 FAROPDF_CHAR_PROBES=1 启用,对应卡修复后应转绿。
// ISS-RDR-04 交付时断言 B 已适配到单文档标题条 surface（见文件头注释）。
describe.skipIf(!RUN_CHAR_PROBES)("characterization: ISS-RDR-04 — 打开第二份 PDF 后文档身份正确切换（单文档标题条 surface）", () => {
  test("顶部 file input 喂入 reference-form.pdf 后，状态栏 pageCount 应为 1（内容已切换）", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const { browser: b, context, page } = await openLoadedPage();
    try {
      // 顶部（Toolbar）隐藏 file input：用 aria-label 选中。
      const topInput = page.locator(
        'input[type="file"][aria-label="选择本地 PDF 文件"]',
      );
      await topInput.setInputFiles(FORM_PDF);

      // 等内容切换稳定：reference-form 只有 1 页，
      // 状态栏 pageCount 应为 1。如果内容没切换，状态栏会保持 "5"。
      let statusText = "";
      for (let i = 0; i < 30; i += 1) {
        statusText = (await page.getByTestId("status-bar").innerText()).trim();
        if (/1\s*\/\s*1/.test(statusText)) break;
        await delay(300);
      }
      expect(
        /页码：\s*1\s*\/\s*1/.test(statusText),
        `顶部 file input 加载 reference-form.pdf 后，期望状态栏 pageNumber=1/1；` +
          `实际 status-bar 全文为 ${JSON.stringify(statusText)}`,
      ).toBe(true);
    } finally {
      await context.close();
      await b.close();
    }
  }, 60_000);

  test("顶部 file input 喂入 reference-form.pdf 后，单文档标题条文件名应等于 'reference-form.pdf'（原 active tab title 断言的等价 surface）", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const { browser: b, context, page } = await openLoadedPage();
    try {
      // 切到 form.pdf。
      const topInput = page.locator(
        'input[type="file"][aria-label="选择本地 PDF 文件"]',
      );
      await topInput.setInputFiles(FORM_PDF);
      await page.getByTestId("status-bar").filter({ hasText: /页码：\s*1\s*\/\s*1/ }).waitFor();
      await page.locator('.pdf-page[data-page-number="1"] canvas').waitFor();
      expect(await page.locator(".pdf-page[data-page-number]").count()).toBe(1);

      // ISS-RDR-04 适配：假 Tab 行已隐藏，文档身份的可见真值是 L2 单文档
      // 标题条文件名（document.name）。红灯时（旧 production）tab title 停留在
      // "reference.pdf"；修复后该 surface 必须反映当前文档 "reference-form.pdf"。
      const documentTitle = (
        await page.getByTestId("status-bar-file").innerText()
      ).trim();

      expect(
        documentTitle,
        `单文档标题条文件名应为 'reference-form.pdf'；实际为 ${JSON.stringify(documentTitle)}`,
      ).toBe("reference-form.pdf");
    } finally {
      await context.close();
      await b.close();
    }
  }, 60_000);
});
