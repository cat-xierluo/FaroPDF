/**
 * ISS-RDR-01 characterization probe — 2026-08-29 production 阻断级失败 #1。
 *
 * 失败现象（production preview / dist 构建 / 1280x820 视口）：
 *   1. 默认 100% continuous 模式初始只挂载 1-3 页（renderRange 初始 = pages 1-3）
 *   2. 用户滚到底 4 次，状态栏「页码：1 / 5」+ Reader footer「当前渲染 1-3 / 5」
 *      都不更新，第 4/5 页始终不可达
 *
 * 根因假设（待 fix worker 验证）：currentPage 永远卡在 1 → renderRange 用
 * currentPage 算 overscan → 只 render 1-3 → 后两页从未进 viewport → IO 永远不
 * 触发 → currentPage 不更新（鸡生蛋）。
 *
 * 本探针目标（红灯基线）：用 Playwright + dist preview 模拟「连续滚到底 4 次」，
 * 然后断言
 *   A. 状态栏 pageNumber 文案 ≥ 4（当前 = "页码：1 / 5"，期望 "页码：4-5 / 5"）
 *   B. 直接核对末页 canvas 的非白像素和位置
 *
 * 失败 = 当前 production 状态被固定下来。修复 ISS-RDR-01 后本探针应自动转绿。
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
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
const PREVIEW_PORT = 4173;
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
  const child = spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--port", String(PREVIEW_PORT), "--strictPort"],
    {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "ignore", "inherit"],
      detached: true,
    },
  );
  return child;
}

async function openLoadedPage(): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  const b = await chromium.launch();
  const context = await b.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
  await delay(1500);

  // 把 reference.pdf 喂到 Welcome 屏的 file input。
  const input = page.getByTestId("welcome-file-input");
  await input.setInputFiles(REFERENCE_PDF);

  // 等首屏至少 1 个 canvas 完成首帧。
  for (let i = 0; i < 40; i += 1) {
    const ready = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll("canvas"));
      return canvases.length > 0 && canvases.every((c) => c.width > 0 && c.height > 0);
    });
    if (ready) break;
    await delay(300);
  }
  await delay(500); // 让 renderRange footer 也落定
  return { browser: b, context, page };
}

async function scrollToBottomRepeatedly(page: Page, times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await page.evaluate(() => {
      // 真实滚动容器是 <main class="reader">(ReaderCanvas scrollerRef);
      // .reader__viewport 是内容包装不滚动(原选择器探针期即错,见 ISS-ANN-01 卡同类记录)。
      const viewport =
        document.querySelector<HTMLElement>(".reader") ??
        document.querySelector<HTMLElement>(".reader__viewport") ??
        document.scrollingElement;
      if (viewport) viewport.scrollTo({ top: viewport.scrollHeight, behavior: "instant" as ScrollBehavior });
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" as ScrollBehavior });
    });
    await delay(500);
  }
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
describe.skipIf(!RUN_CHAR_PROBES)("characterization: known failure ISS-RDR-01 — continuous mode 滚到底页码/renderRange 不更新", () => {
  test("连续模式滚到底 4 次后，状态栏 pageNumber 应显示 ≥ 4（当前固定为 1）", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const { browser: b, context, page } = await openLoadedPage();
    try {
      await scrollToBottomRepeatedly(page, 4);
      await delay(800);

      // 当前 production：reader__status-bar 始终显示 "页码：1 / 5"
      const statusText = (await page.getByTestId("status-bar").innerText()).trim();
      // 修复后状态栏应包含 "页码：4 / 5" 或 "页码：5 / 5"。
      const advanceReached = /页码：\s*[4-5]\s*\/\s*5/.test(statusText);
      expect(
        advanceReached,
        `期望状态栏 pageNumber ≥ 4；实际 status-bar 全文为 ${JSON.stringify(statusText)}`,
      ).toBe(true);
    } finally {
      await context.close();
      await b.close();
    }
  }, 60_000);

  test("连续模式滚到底 4 次后，真实第 5 页出现在视口中，不存在额外调试页", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const { browser: b, context, page } = await openLoadedPage();
    try {
      await scrollToBottomRepeatedly(page, 4);
      await delay(800);

      await page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('.pdf-page[data-page-number="5"] canvas');
        const reader = document.querySelector(".reader");
        if (!canvas || !reader || canvas.width < 150) return false;
        const r = canvas.getBoundingClientRect();
        const viewport = reader.getBoundingClientRect();
        if (r.top >= viewport.bottom || r.bottom <= viewport.top) return false;
        const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
        let ink = 0;
        for (let i = 0; i < data.length && ink < 10; i += 16) {
          if (data[i + 3] > 200 && data[i] < 200) ink++;
        }
        return ink >= 10;
      });
      expect(await page.locator(".pdf-page:not([data-page-number])").count()).toBe(0);
    } finally {
      await context.close();
      await b.close();
    }
  }, 60_000);
});
