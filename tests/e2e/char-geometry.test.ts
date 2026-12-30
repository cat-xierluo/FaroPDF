/**
 * ISS-RDR-02 characterization probe — 2026-08-29 production 阻断级失败 #2。
 *
 * 失败现象（production preview / dist 构建 / 1280x820 视口）：
 *   - 打开 reference.pdf（默认 100% continuous），点顺时针 90°
 *   - 第 1 页 canvas / page-container 的 getBoundingClientRect().left ≈ -300
 *   - 内容水平向左溢出 .reader__viewport 容器（视口右半侧是空白）
 *
 * 根因假设（待 fix worker 验证）：ReaderCanvas.tsx 第 591 行把 `<section>`
 * 设为 `transform: rotate(${rotation}deg); transformOrigin: "center center"`
 * —— CSS transform 旋转不影响布局盒（layout box 仍按 pageWidth/pageHeight
 * 计入 flow），但视觉上元素绕中心旋转 90° → 旋转后的视觉框左侧越出其布局盒，
 * 越界量约等于 (pageHeight - pageWidth) / 2 ≈ -300 / +300。修复 ISS-RDR-02
 * 需要把容器尺寸同步换成 effectivePageWidth/effectivePageHeight，或在外层
 * 加 measured swap container。
 *
 * 本探针目标：先在连续模式打开 reference.pdf，点工具栏顺时针旋转，然后
 * 断言第一页 page-container 的 bbox.left ≥ 0
 * （当前 production bbox.left ≈ -300，故失败）。修复后应自动转绿。
 */
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
let previewPort = 0;
let previewUrl = "";

let previewProc: ChildProcess | null = null;
let browser: Browser | null = null;

async function isPreviewUp(): Promise<boolean> {
  try {
    const res = await fetch(previewUrl, { signal: AbortSignal.timeout(1500) });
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
  throw new Error(`vite preview 未在 ${timeoutMs}ms 内就绪：${previewUrl}`);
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
        rejectPort(new Error("无法分配 char-geometry 预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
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
    ["preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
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
  await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
  await delay(1500);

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
  return { browser: b, context, page };
}

beforeAll(async () => {
  await buildIfNeeded();
  previewPort = await reserveFreePort();
  previewUrl = `http://127.0.0.1:${previewPort}/`;
  previewProc = spawnPreview();
  await waitForPreview();
  browser = await chromium.launch();
}, 180_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

const RUN_CHAR_PROBES = process.env.FAROPDF_CHAR_PROBES === "1";

// PM 收口整合:characterization 探针默认 skip,保持默认测试链全绿;
// 修复验收时用 FAROPDF_CHAR_PROBES=1 启用,对应卡修复后应转绿。
describe.skipIf(!RUN_CHAR_PROBES)("characterization: known failure ISS-RDR-02 — 顺时针旋转 90° 后第一页 canvas 越出容器", () => {
  test("rotate clockwise 90° 后，第一页 page-container bbox.left 应 ≥ 0（当前 ≈ -300）", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const { browser: b, context, page } = await openLoadedPage();
    try {
      // 1. 点唯一工具栏中的顺时针旋转。
      await page.getByRole("button", { name: "顺时针旋转" }).click();
      // 等 react state 传播 + 重排。
      await delay(600);

      // 2. 取第一页 page-container 的 bbox（<section data-rotation> 的子 div）。
      const firstPageRect = await page.evaluate(() => {
        const section = document.querySelector<HTMLElement>(
          ".reader__viewport > section[data-rotation]",
        );
        if (!section) return null;
        const rect = section.getBoundingClientRect();
        const viewportRect = document
          .querySelector(".reader__viewport")
          ?.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          viewportLeft: viewportRect ? Math.round(viewportRect.left) : null,
          viewportRight: viewportRect ? Math.round(viewportRect.right) : null,
          rotation: section.getAttribute("data-rotation"),
        };
      });

      expect(
        firstPageRect,
        "未找到 .reader__viewport > section[data-rotation]，选择器需重检",
      ).not.toBeNull();
      expect(firstPageRect?.rotation, "rotate 未生效").toBe("90");

      // 修复后：旋转后的视觉框左侧应 ≥ 视口左侧（不允许负值越界）。
      // 当前 production：firstPageRect.left ≈ -300（典型值）。
      const left = firstPageRect?.left ?? Number.NEGATIVE_INFINITY;
      expect(
        left >= 0,
        `旋转 90° 后第一页 bbox.left 应 ≥ 0；实际 left=${left} ` +
          `right=${firstPageRect?.right} width=${firstPageRect?.width} height=${firstPageRect?.height} ` +
          `viewportLeft=${firstPageRect?.viewportLeft} viewportRight=${firstPageRect?.viewportRight}`,
      ).toBe(true);
    } finally {
      await context.close();
      await b.close();
    }
  }, 60_000);
});
