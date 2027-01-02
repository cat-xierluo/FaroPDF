/**
 * ISS-RDR-02 验收 spec — 统一逐页几何 / 混合页面尺寸 / 旋转渲染管线。
 *
 * fixture：tests/fixtures/rdr/mixed-sizes.pdf（6 页 A4P/A4L/Letter/A3P/A4L/A4P，
 * 与 scripts/verify-fixture-matrix.mjs 的 SPEC 表一致）。全部断言跑在
 * production preview（dist）+ chromium 真实布局上：
 *
 * 1. 混合尺寸逐页：每页 .page-container bbox 与 canvas CSS bbox 宽高误差 ≤2px，
 *    且等于该页真实 rotated viewport × renderZoom（不再「首页复制全卷」）；
 * 2. 0/90/180/270 四档：页面完全落在 reader 可滚动区域内（scrollIntoView 后
 *    bbox 全可见、无负向横移），Retina DPR=2 backing store 正确；
 * 3. 旋转后文字拖选与搜索矩形覆盖正确文字；四档往返（累计 360°）不累积误差；
 * 4. 连续 / 单页 / 双页 / fit-width 都用真实逐页比例。
 */
import { closeStatusPage, expandStatusPage, readStatusPage, waitStatusPage } from "./statusPage";
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { PDFDocument } from "pdf-lib";
import { createMixedChineseSample } from "./readingSample";
import { registerPreviewCleanup } from "./previewCleanup";

const PROJECT_ROOT = process.cwd();
const MIXED_PDF = resolve(PROJECT_ROOT, "tests/fixtures/rdr/mixed-sizes.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
let previewPort = 0;
let previewUrl = "";

/** 与 scripts/verify-fixture-matrix.mjs 的 mixed-sizes SPEC 一致（pt，默认 viewport 域） */
const MIXED_SPEC: ReadonlyArray<{ width: number; height: number }> = [
  { width: 595.28, height: 841.89 }, // 1 A4 portrait
  { width: 841.89, height: 595.28 }, // 2 A4 landscape
  { width: 612, height: 792 }, // 3 Letter portrait
  { width: 841.89, height: 1190.55 }, // 4 A3 portrait
  { width: 841.89, height: 595.28 }, // 5 A4 landscape
  { width: 595.28, height: 841.89 }, // 6 A4 portrait
];
const PAGE_COUNT = MIXED_SPEC.length;
/** 100% UI 缩放与 PDF.js render scale 一一对应。 */
const RENDER_ZOOM = 1;
const TOLERANCE_PX = 2;

type Rotation = 0 | 90 | 180 | 270;

function expectedCssSize(pageNumber: number, rotation: Rotation) {
  const spec = MIXED_SPEC[pageNumber - 1];
  const sideways = rotation === 90 || rotation === 270;
  const widthPt = sideways ? spec.height : spec.width;
  const heightPt = sideways ? spec.width : spec.height;
  return { width: Math.round(widthPt * RENDER_ZOOM), height: Math.round(heightPt * RENDER_ZOOM) };
}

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
        rejectPort(new Error("无法分配 mixed-geometry 预览端口"));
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

async function openMixedDoc(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
  await delay(1200);
  await page.getByTestId("welcome-file-input").setInputFiles(MIXED_PDF);
  // 等状态栏出现「1 / 6」
  for (let i = 0; i < 40; i += 1) {
    const text = await page.evaluate(() => document.querySelector('[data-testid="status-bar"]')?.textContent ?? "");
    if (/1\s*\/\s*6/.test(text)) break;
    await delay(300);
  }
  // 混合页几何矩阵明确使用 PDF.js 1 倍，首屏适配另测。
  await page.getByRole("combobox", { name: "缩放预设" }).selectOption("1");
  await page.waitForFunction(() => document.querySelector(".zoom-control")?.textContent === "100%");
  // 等 viewport registry 就位：第 2 页（A4 landscape）容器变为宽 > 高
  // （registry 补全前所有页沿用首页 A4 portrait 兜底——这是降级路径，不是验收态）
  for (let i = 0; i < 40; i += 1) {
    const landscape = await page.evaluate(() => {
      const el = document.querySelector('.pdf-page[data-page-number="2"] .page-container');
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > rect.height;
    });
    if (landscape) break;
    await delay(300);
  }
  return page;
}

interface PageMeasurement {
  pageNumber: number;
  rotation: string | null;
  container: { width: number; height: number; left: number; top: number };
  canvas: { width: number; height: number } | null;
  backing: { width: number; height: number } | null;
  canvasStyleWidth: string | null;
  dpr: number;
}

async function measureMountedPages(page: Page): Promise<PageMeasurement[]> {
  return page.evaluate(() => {
    const dpr = window.devicePixelRatio || 1;
    const round = (value: number) => Math.round(value * 100) / 100;
    return Array.from(document.querySelectorAll<HTMLElement>(".reader__viewport section.pdf-page[data-page-number]"))
      .map((section) => {
        const container = section.querySelector<HTMLElement>(".page-container");
        const canvas = section.querySelector<HTMLCanvasElement>("canvas");
        if (!container) return null;
        const containerRect = container.getBoundingClientRect();
        const canvasRect = canvas?.getBoundingClientRect();
        return {
          pageNumber: Number(section.dataset.pageNumber),
          rotation: section.getAttribute("data-rotation"),
          container: {
            width: round(containerRect.width),
            height: round(containerRect.height),
            left: round(containerRect.left),
            top: round(containerRect.top),
          },
          canvas: canvasRect
            ? { width: round(canvasRect.width), height: round(canvasRect.height) }
            : null,
          backing: canvas ? { width: canvas.width, height: canvas.height } : null,
          canvasStyleWidth: canvas?.style.width || null,
          dpr,
        };
      })
      .filter((entry): entry is PageMeasurement => entry !== null)
      .sort((a, b) => a.pageNumber - b.pageNumber);
  });
}

/** 等 canvas 实际渲染完成：服务层渲染会写 canvas.style.width（JSX 占位不写）。
 *  DPR=1 时 JSX 属性与渲染结果数值几乎相同，只有 style.width 能区分两者。 */
async function waitCanvasPainted(page: Page, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const painted = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>(".reader__viewport canvas"));
      return canvases.length > 0 && canvases.every((canvas) => canvas.style.width !== "");
    });
    if (painted) return;
    await delay(250);
  }
}

/** 挂载全卷：Home 覆盖 1-3 窗口，End 覆盖 4-6 窗口，合并测量 */
async function measureAllPages(page: Page): Promise<PageMeasurement[]> {
  const results = new Map<number, PageMeasurement>();
  for (const key of ["Home", "End"] as const) {
    await page.keyboard.press(key);
    await delay(300);
    await waitCanvasPainted(page);
    for (const measurement of await measureMountedPages(page)) {
      results.set(measurement.pageNumber, measurement);
    }
  }
  return Array.from(results.values()).sort((a, b) => a.pageNumber - b.pageNumber);
}

async function openViewSettings(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: "视图模式" }).waitFor({ state: "visible" });
}

async function rotateClockwise(page: Page, times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await page.getByRole("button", { name: "顺时针旋转" }).click();
    await delay(600);
  }
}

function assertPerPageSize(measurements: PageMeasurement[], rotation: Rotation, dpr: number) {
  expect(measurements).toHaveLength(PAGE_COUNT);
  for (const measurement of measurements) {
    const expected = expectedCssSize(measurement.pageNumber, rotation);
    expect(measurement.rotation, `第 ${measurement.pageNumber} 页 data-rotation`).toBe(String(rotation));
    // ① 容器 = 该页真实 rotated viewport × renderZoom（≤2px）
    expect(
      Math.abs(measurement.container.width - expected.width),
      `第 ${measurement.pageNumber} 页容器宽 @${rotation}°`,
    ).toBeLessThanOrEqual(TOLERANCE_PX);
    expect(
      Math.abs(measurement.container.height - expected.height),
      `第 ${measurement.pageNumber} 页容器高 @${rotation}°`,
    ).toBeLessThanOrEqual(TOLERANCE_PX);
    // ② canvas CSS bbox 与容器 bbox 宽高误差 ≤2px
    expect(measurement.canvas, `第 ${measurement.pageNumber} 页 canvas @${rotation}°`).not.toBeNull();
    expect(Math.abs((measurement.canvas?.width ?? 0) - measurement.container.width)).toBeLessThanOrEqual(TOLERANCE_PX);
    expect(Math.abs((measurement.canvas?.height ?? 0) - measurement.container.height)).toBeLessThanOrEqual(TOLERANCE_PX);
    // ③ backing store = CSS × DPR（Retina DPR=2 断言同一公式）
    expect(Math.abs((measurement.backing?.width ?? 0) - measurement.container.width * dpr)).toBeLessThanOrEqual(
      TOLERANCE_PX,
    );
    expect(Math.abs((measurement.backing?.height ?? 0) - measurement.container.height * dpr)).toBeLessThanOrEqual(
      TOLERANCE_PX,
    );
  }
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

describe("ISS-RDR-02 mixed-geometry（production preview + chromium）", () => {

  test("ISS-UX-25 fresh fit-width opens at the top of page one, not a provisional zoom anchor", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
    try {
      const page = await context.newPage();
      await page.route("**/*", route => route.request().url().startsWith(previewUrl) ? route.continue() : route.abort());
      await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await page.getByTestId("welcome-file-input").setInputFiles({
        name: "fresh-fit-width.pdf", mimeType: "application/pdf", buffer: await createMixedChineseSample(),
      });
      const span = page.locator('.pdf-page[data-page-number="1"] .pdf-text-layer:not([data-layout-pending]) span')
        .filter({ hasText: "全文检索目录" }).first();
      await span.waitFor();
      await page.waitForFunction(() => {
        const view = document.querySelector(".reader__viewport");
        const paper = view?.querySelector('.pdf-page[data-page-number="1"] .page-container')?.getBoundingClientRect();
        const reader = document.querySelector(".reader");
        return view?.getAttribute("data-zoom-mode") === "fit-width" && view.getAttribute("data-view-mode") === "continuous" &&
          paper && reader && paper.height > reader.clientHeight && paper.width > 1000;
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      });
      // This is a fresh open: deliberately no scrollIntoView, wheel or navigation.
      const geometry = await span.evaluate(el => {
        const reader = el.closest(".reader")!;
        const text = el.getBoundingClientRect(), viewport = reader.getBoundingClientRect();
        return { top: reader.scrollTop, textTop: text.top, textBottom: text.bottom,
          viewTop: viewport.top, viewBottom: viewport.bottom };
      });
      expect(await readStatusPage(page)).toBe("1");
      expect(geometry.top, "fresh open scrollTop before user navigation").toBeLessThanOrEqual(2);
      expect(geometry.textTop).toBeGreaterThanOrEqual(geometry.viewTop);
      expect(geometry.textBottom).toBeLessThanOrEqual(geometry.viewBottom);
    } finally { await context.close(); }
  }, 90_000);

  test("ISS-UX-25 A4 portrait default remains readable and pointer down does not move the text layer", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await context.newPage();
      await page.route("**/*", route => route.request().url().startsWith(previewUrl) ? route.continue() : route.abort());
      await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await page.getByTestId("welcome-file-input").setInputFiles(resolve(PROJECT_ROOT, "tests/fixtures/rdr/text-then-scan.pdf"));
      const view = page.locator(".reader__viewport");
      const span = view.locator('.pdf-page[data-page-number="1"] .pdf-text-layer span').filter({ hasText: /\S/ }).first();
      await span.waitFor({ state: "visible" });
      await span.scrollIntoViewIfNeeded();
      const target = await span.boundingBox();
      expect(target).not.toBeNull();
      await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2);
      const before = await span.boundingBox();
      expect(before).not.toBeNull();
      expect(before!.height, "readable A4 text-layer span in CSS pixels").toBeGreaterThanOrEqual(14);
      expect(await view.getAttribute("data-view-mode")).toBe("continuous");
      expect(await view.getAttribute("data-zoom-mode")).toBe("fit-width");
      await page.mouse.down();
      try {
        // Observe real committed layout ticks after pointer down (no mocked geometry).
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const after = await span.boundingBox();
        expect(after).not.toBeNull();
        for (const k of ["x", "y", "width", "height"] as const) {
          expect(Math.abs(after![k] - before![k]), `pointer-down span ${k} displacement`).toBeLessThanOrEqual(2);
        }
      } finally { await page.mouse.up(); }
    } finally { await context.close(); }
  }, 90_000);

  test("ISS-UX-25 default fit-width stays continuous, single wheel turns pages, and zoom never hijacks layout", async () => {
    const context = await browser!.newContext({ viewport: { width: 960, height: 720 } });
    try {
      const pdf = await PDFDocument.create();
      for (const [index, size] of [[595, 842], [842, 595], [612, 792]].entries()) {
        pdf.addPage(size as [number, number]).drawText(`SYNTHETIC PAGE ${index + 1}`, { x: 35, y: 60 });
      }
      const buffer = Buffer.from(await pdf.save());
      const page = await context.newPage();
      await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await page.getByTestId("welcome-file-input").setInputFiles({ name: "zoom-modes-fixture.pdf", mimeType: "application/pdf", buffer });
      const view = page.locator(".reader__viewport");
      const mode = page.getByRole("combobox", { name: "视图模式" });
      const preset = page.getByRole("combobox", { name: "缩放预设" });
      const waitLayout = (layout: string, zoomMode: string) => page.waitForFunction(({ layout, zoomMode }) => {
        const viewport = document.querySelector(".reader__viewport");
        return viewport?.getAttribute("data-view-mode") === layout && viewport?.getAttribute("data-zoom-mode") === zoomMode;
      }, { layout, zoomMode });
      const waitPage = (n: number) => waitStatusPage(page, n);
      await waitLayout("continuous", "fit-width");
      await waitPage(1);
      // Fresh fit-width preserves actual portrait height and landscape ratio,
      // filling the available width rather than compressing all pages vertically.
      await page.waitForFunction(() => {
        const scroller = document.querySelector(".reader");
        const pages = [...document.querySelectorAll(".reader__viewport .pdf-page .page-container")];
        const second = pages[1]?.getBoundingClientRect();
        return scroller && pages.length >= 3 && second && second.width > second.height &&
          pages.every(paper => paper.getBoundingClientRect().width <= scroller.clientWidth + 2) &&
          pages[0].getBoundingClientRect().height > scroller.clientHeight && scroller.scrollHeight > scroller.clientHeight;
      });
      const rect = await page.locator(".reader").boundingBox();
      expect(rect).not.toBeNull();
      await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
      // Use the actual wheel pipeline and observe page-centre transitions.
      for (const n of [2, 3]) {
        const target = await view.locator(`.pdf-page[data-page-number="${n}"] .page-container`).boundingBox();
        expect(target).not.toBeNull();
        await page.mouse.wheel(0, Math.ceil(target!.y + target!.height / 2 - rect!.y - rect!.height / 2));
        await waitPage(n);
      }
      // Keep the fit-page preset and real single-page edge wheel regression.
      await preset.selectOption("fit-page");
      await waitLayout("continuous", "fit-page");
      await waitPage(3);
      await mode.selectOption("single");
      await waitLayout("single", "fit-page");
      await waitPage(3);
      expect(await view.locator(".pdf-page").count()).toBe(1);
      await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
      await page.mouse.wheel(0, -200);
      await waitPage(2);
      expect(await view.locator(".pdf-page").count()).toBe(1);
      // Zoom-mode × layout matrix through real controls, not reducer calls.
      for (const layout of ["continuous", "single", "double"]) {
        await mode.selectOption(layout);
        for (const [selection, zoomMode] of [["fit-width", "fit-width"], ["fit-page", "fit-page"], ["1", "custom"]]) {
          await preset.selectOption(selection);
          await waitLayout(layout, zoomMode);
          expect(await mode.inputValue()).toBe(layout);
        }
      }
      await mode.selectOption("continuous");
      await preset.selectOption("fit-page");
      await waitLayout("continuous", "fit-page");
      await waitPage(2);
      await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
      await page.mouse.wheel(0, 520);
      await waitPage(3);
      expect(await readStatusPage(page)).toBe("3");

      // A historic fit-width session saved the layout alias and last manual
      // numeric zoom, not a measured viewport scale. Restore the same file
      // through the real persisted-session entry and compare paper geometry.
      await preset.selectOption("fit-width");
      await waitLayout("continuous", "fit-width");
      await waitPage(3);
      const thirdPaper = page.locator('.pdf-page[data-page-number="3"] .page-container');
      await thirdPaper.waitFor();
      const before = await thirdPaper.boundingBox();
      expect(before).not.toBeNull();
      await page.close();
      const migrated = await context.newPage();
      await migrated.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await migrated.evaluate(() => {
        const sessions = Object.keys(localStorage).filter(key => key.startsWith("faropdf:reader-session:"));
        if (sessions.length !== 1) throw new Error("expected one synthetic reader session");
        const prior = JSON.parse(localStorage.getItem(sessions[0])!);
        if (prior.currentPage !== 3 || prior.zoomMode !== "fit-width") throw new Error("synthetic session was not persisted");
        prior.viewMode = "fit-width";
        delete prior.zoomMode;
        localStorage.setItem(sessions[0], JSON.stringify(prior));
      });
      await migrated.getByTestId("welcome-file-input").setInputFiles({ name: "zoom-modes-fixture.pdf", mimeType: "application/pdf", buffer });
      await migrated.waitForFunction(({ width, height }) => {
        const viewport = document.querySelector(".reader__viewport");
        const third = document.querySelector('.pdf-page[data-page-number="3"] .page-container')?.getBoundingClientRect();
        return viewport?.getAttribute("data-view-mode") === "continuous" &&
          viewport.getAttribute("data-zoom-mode") === "fit-width" &&
          /^页码：3\s*\/\s*\d+$/.test(document.querySelector('[data-testid="status-page-control"] button[aria-expanded]')?.textContent ?? "") &&
          third && Math.abs(third.width - width) <= 2 && Math.abs(third.height - height) <= 2;
      }, { width: before!.width, height: before!.height });
      const saved = await migrated.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith("faropdf:reader-session:"))!;
        return JSON.parse(localStorage.getItem(key)!);
      });
      expect(saved).toMatchObject({ currentPage: 3, viewMode: "continuous", zoomMode: "fit-width" });
    } finally {
      await context.close();
    }
  }, 90_000);

  test("ISS-UX-25 two mixed pages scroll from page one to page two and resume without arrows", async () => {
    const context = await browser!.newContext({ viewport: { width: 960, height: 720 } });
    try {
      const pdf = await PDFDocument.create();
      pdf.addPage([595, 842]).drawText("SYNTHETIC SHORT PORTRAIT", { x: 35, y: 60 });
      pdf.addPage([842, 595]).drawText("SYNTHETIC SHORT LANDSCAPE", { x: 35, y: 60 });
      const file = { name: "two-page-zoom-fixture.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) };
      const open = async (page: Page) => {
        await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await page.getByTestId("welcome-file-input").setInputFiles(file);
        await page.waitForFunction(() => {
          const view = document.querySelector(".reader__viewport");
          const scroller = document.querySelector(".reader");
          const first = view?.querySelector('.pdf-page[data-page-number="1"] .page-container')?.getBoundingClientRect();
          const second = view?.querySelector('.pdf-page[data-page-number="2"] .page-container')?.getBoundingClientRect();
          return view?.getAttribute("data-view-mode") === "continuous" &&
            view.getAttribute("data-zoom-mode") === "fit-width" && scroller &&
            first && first.height > first.width && second && second.width > second.height &&
            first.width <= scroller.clientWidth + 2 && second.width <= scroller.clientWidth + 2 &&
            first.height > scroller.clientHeight && scroller.scrollHeight > scroller.clientHeight;
        });
      };
      const waitPage = (page: Page, n: number) => waitStatusPage(page, n, 2);
      const page = await context.newPage();
      await open(page);
      await waitPage(page, 1);
      const firstField = await expandStatusPage(page);
      expect(await firstField.inputValue()).toBe("1");
      expect(await firstField.getAttribute("max")).toBe("2");
      expect(await page.getByRole("button", { name: "上一页", exact: true }).isDisabled()).toBe(true);
      expect(await page.getByRole("button", { name: "下一页", exact: true }).isEnabled()).toBe(true);
      await closeStatusPage(page);
      const rectangle = await page.locator(".reader").boundingBox();
      expect(rectangle).not.toBeNull();
      await page.mouse.move(rectangle!.x + rectangle!.width / 2, rectangle!.y + rectangle!.height / 2);
      const second = await page.locator('.pdf-page[data-page-number="2"] .page-container').boundingBox();
      expect(second).not.toBeNull();
      await page.mouse.wheel(0, Math.ceil(second!.y + second!.height / 2 - rectangle!.y - rectangle!.height / 2));
      await waitPage(page, 2);
      const lastField = await expandStatusPage(page);
      expect(await lastField.inputValue()).toBe("2");
      expect(await lastField.getAttribute("max")).toBe("2");
      expect(await page.getByRole("button", { name: "下一页", exact: true }).isDisabled()).toBe(true);
      await closeStatusPage(page);

      // Persist actual scroll position, not a page number injected by the fixture.
      // Read back the existing browser session only after its debounce completes.
      await delay(250);
      const position = await page.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith("faropdf:reader-session:"));
        if (!key) throw new Error("short synthetic document has no saved position");
        const saved = JSON.parse(localStorage.getItem(key)!);
        if (saved.currentPage !== 2 || saved.viewMode !== "continuous" || saved.zoomMode !== "fit-width" ||
            !saved.point || typeof saved.point.x !== "number" || typeof saved.point.y !== "number") {
          throw new Error("short synthetic document's current position was not saved");
        }
        return saved.point as { x: number; y: number };
      });
      await page.close();
      const resumed = await context.newPage();
      await open(resumed);
      await waitPage(resumed, 2);
      await resumed.waitForFunction(point => {
        const area = document.querySelector<HTMLElement>(".reader");
        const paper = area?.querySelector('.pdf-page[data-page-number="2"]')?.getBoundingClientRect();
        if (!area || !paper) return false;
        const view = area.getBoundingClientRect();
        // Same viewport/geometry, so the saved reading point resolves to the
        // same centre of the visible paper; allow only CSS pixel rounding.
        return Math.abs(paper.left + point.x * paper.width - view.left - area.clientWidth / 2) <= 2 &&
          Math.abs(paper.top + point.y * paper.height - view.top - area.clientHeight / 2) <= 2;
      }, position);
      await resumed.getByRole("combobox", { name: "视图模式" }).selectOption("single");
      await resumed.waitForFunction(() => {
        const view = document.querySelector(".reader__viewport");
        return view?.getAttribute("data-view-mode") === "single" && view.getAttribute("data-zoom-mode") === "fit-width" &&
          view.querySelectorAll(".pdf-page").length === 1 && !!view.querySelector('.pdf-page[data-page-number="2"]');
      });
      await waitPage(resumed, 2);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("ISS-UX-25 one page has no phantom second page under fresh fit-width defaults", async () => {
    const context = await browser!.newContext({ viewport: { width: 960, height: 720 } });
    try {
      const pdf = await PDFDocument.create();
      pdf.addPage([595, 842]).drawText("SYNTHETIC ONE PAGE", { x: 35, y: 60 });
      const page = await context.newPage();
      const file = { name: "one-page-zoom-fixture.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) };
      await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await page.getByTestId("welcome-file-input").setInputFiles(file);
      const assertOnePage = async () => {
        await waitStatusPage(page, 1, 1);
        await page.waitForFunction(() => {
          const view = document.querySelector(".reader__viewport");
          const paper = view?.querySelector('.pdf-page[data-page-number="1"] .page-container')?.getBoundingClientRect();
          const scroller = document.querySelector(".reader");
          return view?.getAttribute("data-view-mode") === "continuous" &&
            view.getAttribute("data-zoom-mode") === "fit-width" &&
            view.querySelectorAll(".pdf-page").length === 1 && paper && scroller && paper.height > scroller.clientHeight && paper.width <= scroller.clientWidth + 2 &&
            !view.querySelector('.pdf-page[data-page-number="2"]');
        });
        const field = await expandStatusPage(page);
        expect(await field.inputValue()).toBe("1");
        expect(await field.getAttribute("max")).toBe("1");
        expect(await page.getByRole("button", { name: "上一页", exact: true }).isDisabled()).toBe(true);
        expect(await page.getByRole("button", { name: "下一页", exact: true }).isDisabled()).toBe(true);
        await closeStatusPage(page);
      };
      await assertOnePage();
      const rectangle = await page.locator(".reader").boundingBox();
      expect(rectangle).not.toBeNull();
      await page.mouse.move(rectangle!.x + rectangle!.width / 2, rectangle!.y + rectangle!.height / 2);
      const initialTop = await page.locator(".reader").evaluate(node => node.scrollTop);
      await page.mouse.wheel(0, 520);
      await page.waitForFunction(top => (document.querySelector(".reader")?.scrollTop ?? 0) > top + 1, initialTop);
      await assertOnePage();
      const lowerTop = await page.locator(".reader").evaluate(node => node.scrollTop);
      // 页码检查真实点击了底部状态栏；再次滚动前回到阅读区。
      await page.mouse.move(rectangle!.x + rectangle!.width / 2, rectangle!.y + rectangle!.height / 2);
      await page.mouse.wheel(0, -520);
      await page.waitForFunction(top => (document.querySelector(".reader")?.scrollTop ?? 0) < top - 1, lowerTop);
      await assertOnePage();
    } finally {
      await context.close();
    }
  }, 90_000);

  test("适宽随双栏变化，工具栏和快捷键统一缩放，原生保留前往命令", async () => {
    const context = await browser!.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 2 });
    try {
      // 只模拟 Tauri 的事件传输，命令解析、阅读控制器和 PDF.js 均走生产入口。
      await context.addInitScript(() => {
        const handlers = new Map<number, (event: { payload: { id: string } }) => void>();
        let menu: number | undefined;
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback(handler: (event: { payload: { id: string } }) => void) {
              const id = handlers.size + 1;
              handlers.set(id, handler);
              return id;
            },
            async invoke(cmd: string, args: { event: string; handler: number }) {
              if (cmd === "plugin:event|listen") {
                if (args.event === "faropdf://command") menu = args.handler;
                return args.handler;
              }
              if (cmd === "read_app_settings" || cmd === "write_app_settings") return null;
              throw new Error(`未预期的 IPC ${cmd}`);
            },
          },
        });
        window.addEventListener("fixture-menu", (event) => {
          const handler = menu && handlers.get(menu);
          if (!handler) throw new Error("未订阅原生菜单命令");
          handler({ payload: { id: (event as CustomEvent<string>).detail } });
        });
      });
      const page = await openMixedDoc(context);
      const command = (id: string) => page.evaluate((detail) =>
        window.dispatchEvent(new CustomEvent("fixture-menu", { detail })), id);
      const mode = page.getByRole("combobox", { name: "视图模式" });
      const preset = page.getByRole("combobox", { name: "缩放预设" });
      const expectZoom = async (zoomMode: string, scale: number) => {
        await page.waitForFunction(({ zoomMode, scale, width }) => {
          const label = Math.round(scale * 100) + "%";
          const paper = document.querySelector('.pdf-page[data-page-number="1"] .page-container');
          const canvas = paper?.querySelector("canvas");
          return document.querySelector(".reader__viewport")?.getAttribute("data-view-mode") === "continuous" &&
            document.querySelector(".reader__viewport")?.getAttribute("data-zoom-mode") === zoomMode &&
            document.querySelector(".zoom-control")?.textContent === label &&
            document.querySelector('[data-testid="status-bar"]')?.textContent?.includes(label) &&
            paper && Math.abs(paper.getBoundingClientRect().width - width * scale) < 1 &&
            canvas && Math.abs(canvas.width / devicePixelRatio - width * scale) < 1 && !!canvas.style.width;
        }, { zoomMode, scale, width: MIXED_SPEC[0].width });
      };
      await mode.selectOption("continuous");
      await preset.selectOption("fit-width");
      // 最宽页是横向 A4。两侧各 28px 内边距，适宽再留 16px。
      const widest = Math.max(...MIXED_SPEC.map(({ width }) => width));
      const fit = (960 - 176 - 216 - 56 - 16) / widest;
      await expectZoom("fit-width", (960 - 56 - 16) / widest);
      await page.getByRole("button", { name: "综合侧栏" }).click();
      await page.getByTestId("toolbar-search-input").focus();
      expect((await page.getByTestId("reader-navigation-panel").boundingBox())?.width).toBe(176);
      expect((await page.getByRole("complementary", { name: "搜索侧栏" }).boundingBox())?.width).toBe(216);
      expect((await page.locator(".reading-workspace__main").boundingBox())?.width).toBe(568);
      await expectZoom("fit-width", fit);
      await page.getByRole("button", { name: "放大", exact: true }).click();
      await expectZoom("custom", fit + 0.1);
      await preset.selectOption("fit-width");
      await expectZoom("fit-width", fit);
      await command("view-zoom-out"); // 旧原生镜像应拒绝
      await expectZoom("fit-width", fit);
      await page.getByRole("button", { name: "缩小", exact: true }).click();
      await expectZoom("custom", fit - 0.1);
      await preset.selectOption("fit-width");
      await expectZoom("fit-width", fit);
      await page.getByRole("combobox", { name: "缩放预设" }).selectOption("1");
      await expectZoom("custom", 1);

      await command("go-last-page");
      await waitStatusPage(page, PAGE_COUNT);
      await command("go-first-page");
      await waitStatusPage(page, 1);
      await mode.selectOption("single");
      for (const landscape of [false, true]) {
        if (landscape) await page.getByRole("button", { name: "顺时针旋转" }).click();
        await page.getByRole("combobox", { name: "缩放预设" }).selectOption("fit-page");
        await page.waitForFunction((landscape) => {
          const scroller = document.querySelector(".reader");
          const reader = scroller?.getBoundingClientRect();
          const paper = document.querySelector('.pdf-page[data-page-number="1"]')?.getBoundingClientRect();
          return scroller && reader && paper && (paper.width > paper.height) === landscape &&
            document.querySelector(".reader__viewport")?.getAttribute("data-view-mode") === "single" &&
            scroller.scrollHeight <= scroller.clientHeight + 1 &&
            Math.abs(reader.left + reader.right - paper.left - paper.right) < 2 &&
            paper.top >= reader.top && paper.left >= reader.left && paper.bottom <= reader.bottom &&
            paper.right <= reader.right && Math.max(paper.width / reader.width, paper.height / reader.height) > 0.8;
        }, landscape);
      }
    } finally {
      await context.close();
    }
  }, 90_000);

  test("0°：混合尺寸每页容器/canvas/backing 同源（A4P/A4L/Letter/A3 真实逐页比例）", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      const measurements = await measureAllPages(page);
      assertPerPageSize(measurements, 0, 1);
    } finally {
      await context.close();
    }
  }, 120_000);

  test.each([90, 180, 270] as const)("%p° 旋转：单一变换下页面完全落在可滚动区域内，无负向横移/裁切", async (rotation) => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      await openViewSettings(page);
      await rotateClockwise(page, rotation / 90);
      const measurements = await measureAllPages(page);
      assertPerPageSize(measurements, rotation, 1);

      // 可达性：页面完全落在可滚动区域内（宽于视口的页分两步各验证一端；
      // 渲染窗口只覆盖当前 ±2 页：1-3 先 Home、4-6 先 End）
      for (const [pageNumber, navKey] of [
        [1, "Home"], [2, "Home"], [3, "Home"], [4, "End"], [5, "End"], [6, "End"],
      ] as const) {
        await page.keyboard.press(navKey);
        await delay(300);
        // 左端可达：滚到内容起点后，页面左缘 ≥ 内容左缘（无负向横移/左裁切）
        const leftCheck = await page.evaluate((target) => {
          const scroller = document.querySelector<HTMLElement>("main.reader");
          const el = document.querySelector(`.pdf-page[data-page-number="${target}"] .page-container`);
          if (!scroller || !el) return { mounted: false };
          scroller.scrollLeft = 0;
          const scrollerRect = scroller.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return { mounted: true, left: Math.round(rect.left - scrollerRect.left), scrollerLeft: Math.round(scrollerRect.left) };
        }, pageNumber);
        expect(leftCheck.mounted, `第 ${pageNumber} 页 @${rotation}° 应已挂载`).toBe(true);
        expect(leftCheck.left, `第 ${pageNumber} 页 @${rotation}° 不出现负向横移`).toBeGreaterThanOrEqual(-1);
        // 右端可达：滚到横向尽头后，页面右缘 ≤ 滚动区右缘（无右裁切）
        const rightCheck = await page.evaluate((target) => {
          const scroller = document.querySelector<HTMLElement>("main.reader");
          const el = document.querySelector(`.pdf-page[data-page-number="${target}"] .page-container`);
          if (!scroller || !el) return { mounted: false };
          scroller.scrollLeft = scroller.scrollWidth;
          const scrollerRect = scroller.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return { mounted: true, right: Math.round(rect.right - scrollerRect.right) };
        }, pageNumber);
        expect(rightCheck.mounted).toBe(true);
        expect(rightCheck.right, `第 ${pageNumber} 页 @${rotation}° 右缘应可达（≤ 滚动区右缘 +1px）`).toBeLessThanOrEqual(1);
      }
    } finally {
      await context.close();
    }
  }, 120_000);

  test("四档往返（0→90→180→270→0）不累积误差：容器 bbox 恢复原位", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      await page.keyboard.press("Home");
      await delay(500);
      const before = (await measureMountedPages(page)).find((m) => m.pageNumber === 1);
      expect(before).toBeDefined();

      await openViewSettings(page);
      await rotateClockwise(page, 4);
      await page.keyboard.press("Home");
      await delay(500);
      const after = (await measureMountedPages(page)).find((m) => m.pageNumber === 1);
      expect(after).toBeDefined();
      expect(after!.rotation).toBe("0");
      // 累计 360° 后宽高与起点一致（±2px），无逐步漂移
      expect(Math.abs(after!.container.width - before!.container.width)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(after!.container.height - before!.container.height)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(after!.canvas!.width - before!.canvas!.width)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(after!.canvas!.height - before!.canvas!.height)).toBeLessThanOrEqual(TOLERANCE_PX);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("旋转 90° → 复位 0°：水平位置回左 origin，无负向横移残留（A4L/A3 宽页）", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      await page.keyboard.press("Home");
      await delay(400);
      await openViewSettings(page);
      await rotateClockwise(page, 1);
      // 复位：逆时针 90°（与 full-chain-matrix 的旋转 → 复位链路同构）
      await page.getByRole("button", { name: "逆时针旋转" }).click();
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const pages = Array.from(document.querySelectorAll(".pdf-page[data-page-number]"));
              return pages.length > 0 && pages.every((el) => el.getAttribute("data-rotation") === "0");
            }),
          { timeout: 10_000 },
        )
        .toBe(true);
      await delay(300);

      // ① 无负向横移：复位后的当前滚动位置上，挂载页左缘 ≥ 滚动区左缘 − 1。
      //   旋转期浏览器 scroll-anchoring 平移出的 scrollLeft 若不清零，复位后
      //   会把页面推出滚动区左缘（CORE-01 known-failure 实测 left=-222）。
      const shift = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>("main.reader");
        const pages = Array.from(document.querySelectorAll<HTMLElement>(".pdf-page[data-page-number]"));
        if (!scroller) {
          return { mounted: false, bad: -1, scrollLeft: 0 };
        }
        const scrollerLeft = scroller.getBoundingClientRect().left;
        const bad = pages.filter((el) => el.getBoundingClientRect().left < scrollerLeft - 1).length;
        return { mounted: pages.length > 0, bad, scrollLeft: scroller.scrollLeft };
      });
      expect(shift.mounted, "复位后应有挂载页").toBe(true);
      expect(shift.bad, `复位后挂载页无负向横移（scrollLeft=${shift.scrollLeft}）`).toBe(0);

      // ② 宽页右端可达：横向滚到尽头后，挂载页右缘 ≤ 滚动区右缘 + 1
      //   （A4L/A3 宽于视口由横向滚动承载，两端必须都能到达）
      const reachable = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>("main.reader");
        if (!scroller) {
          return { mounted: false, bad: -1 };
        }
        scroller.scrollLeft = scroller.scrollWidth;
        const scrollerRight = scroller.getBoundingClientRect().right;
        const bad = Array.from(document.querySelectorAll<HTMLElement>(".pdf-page[data-page-number]"))
          .filter((el) => el.getBoundingClientRect().right > scrollerRight + 1).length;
        return { mounted: true, bad };
      });
      expect(reachable.mounted).toBe(true);
      expect(reachable.bad, "宽页右端可经横向滚动到达（无右裁切）").toBe(0);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("Retina DPR=2：backing store = CSS × 2（混合尺寸逐页）", async () => {
    const context = await browser!.newContext({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 2,
    });
    try {
      const page = await openMixedDoc(context);
      const measurements = await measureAllPages(page);
      assertPerPageSize(measurements, 0, 2);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("旋转 90° 后：文字拖选有效、搜索矩形覆盖正确文字（与文字层 span 对齐）", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      await openViewSettings(page);
      await rotateClockwise(page, 1);
      await page.keyboard.press("Home");
      await delay(400);

      // ① 真实拖选：在第 1 页文字层两个 span 中心之间拖动 → 选区非空
      //    （先把目标 span 滚进视口：旋转后宽页可能横向溢出，鼠标坐标会被钳到视口内）
      const spanCenters = await page.evaluate(() => {
        const section = document.querySelector('.pdf-page[data-page-number="1"]');
        const spans = section ? Array.from(section.querySelectorAll<HTMLElement>(".pdf-text-layer span")) : [];
        const textSpans = spans.filter((span) => (span.textContent ?? "").trim().length > 0);
        // 取前两个有文字的 span，滚到视口内再取中心
        const targets = textSpans.slice(0, 2);
        for (const span of targets) {
          span.scrollIntoView({ block: "center", inline: "center" });
        }
        return targets.map((span) => {
          const rect = span.getBoundingClientRect();
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            text: span.textContent,
            inViewport: rect.left >= 0 && rect.right <= window.innerWidth,
          };
        });
      });
      expect(spanCenters.length, "旋转后文字层应有可选中 span").toBeGreaterThanOrEqual(2);
      expect(spanCenters.every((span) => span.inViewport), "目标 span 应已滚入视口").toBe(true);
      await page.mouse.move(spanCenters[0].x, spanCenters[0].y);
      await page.mouse.down();
      await page.mouse.move(spanCenters[1].x, spanCenters[1].y, { steps: 6 });
      await page.mouse.up();
      const selectedText = await page.evaluate(() => window.getSelection()?.toString() ?? "");
      expect(selectedText.trim().length, "旋转 90° 后文字拖选应选中文字").toBeGreaterThan(0);

      // ② 搜索矩形覆盖正确文字：搜「PAGE 1 / 6」（页眉唯一 token）
      const box = page.getByRole("searchbox", { name: "全文搜索" });
      await box.fill("PAGE 1 / 6");
      await box.press("Enter");
      await page.locator('.pdf-page[data-page-number="1"] .page-search-rect').first().waitFor({ state: "visible", timeout: 15_000 });
      await waitCanvasPainted(page);
      const overlap = await page.evaluate(() => {
        const section = document.querySelector('.pdf-page[data-page-number="1"]');
        if (!section) return null;
        const rectEl = section.querySelector<HTMLElement>(".page-search-rect");
        const allSpans = Array.from(section.querySelectorAll<HTMLElement>(".pdf-text-layer span"));
        const spans = allSpans.filter((span) => (span.textContent ?? "").includes("PAGE 1 / 6"));
        if (!rectEl) return null;
        const rect = rectEl.getBoundingClientRect();
        if (spans.length === 0) {
          return { coverage: 0, rect, spanUnion: null, spanTexts: allSpans.slice(0, 8).map((s) => s.textContent) };
        }
        let left = Infinity;
        let top = Infinity;
        let right = -Infinity;
        let bottom = -Infinity;
        for (const span of spans) {
          const bbox = span.getBoundingClientRect();
          left = Math.min(left, bbox.left);
          top = Math.min(top, bbox.top);
          right = Math.max(right, bbox.right);
          bottom = Math.max(bottom, bbox.bottom);
        }
        const intersectionWidth = Math.max(0, Math.min(rect.right, right) - Math.max(rect.left, left));
        const intersectionHeight = Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
        const intersectionArea = intersectionWidth * intersectionHeight;
        const rectArea = Math.max(1, rect.width * rect.height);
        return {
          coverage: intersectionArea / rectArea,
          rect: { left: Math.round(rect.left), top: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
          spanUnion: { left: Math.round(left), top: Math.round(top), right: Math.round(right), bottom: Math.round(bottom) },
        };
      });
      expect(overlap, "搜索矩形与文字层都应存在").not.toBeNull();
      expect(
        overlap!.coverage,
        `搜索矩形应覆盖正确文字（交叠 ≥50%）rect=${JSON.stringify(overlap!.rect)} spanUnion=${JSON.stringify(overlap!.spanUnion)}`,
      ).toBeGreaterThanOrEqual(0.5);
    } finally {
      await context.close();
    }
  }, 180_000);

  test("单页/双页/fit-width 使用真实逐页比例（连续模式已由 0° 用例覆盖）", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openMixedDoc(context);
      await openViewSettings(page);

      // 单页：只挂当前页，容器 = 该页真实尺寸
      await page.getByRole("combobox", { name: "视图模式" }).selectOption("single");
      await delay(500);
      const single = await measureMountedPages(page);
      expect(single).toHaveLength(1);
      const expected1 = expectedCssSize(1, 0);
      expect(Math.abs(single[0].container.width - expected1.width)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(single[0].container.height - expected1.height)).toBeLessThanOrEqual(TOLERANCE_PX);

      // 双页：挂 2 页，各自真实比例（页 1 A4P 竖、页 2 A4L 横）
      await page.getByRole("combobox", { name: "视图模式" }).selectOption("double");
      await delay(500);
      const double = await measureMountedPages(page);
      expect(double).toHaveLength(2);
      const expected2 = expectedCssSize(2, 0);
      expect(Math.abs(double[0].container.width - expected1.width)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(double[1].container.width - expected2.width)).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(double[1].container.height - expected2.height)).toBeLessThanOrEqual(TOLERANCE_PX);

      // fit-width：以全卷最宽页（A4L/A3 841.89pt）为基准；每页宽 = 旋转后页宽 × fitZoom
      await page.getByRole("combobox", { name: "视图模式" }).selectOption("continuous");
      await page.getByRole("combobox", { name: "缩放预设" }).selectOption("fit-width");
      await page.waitForFunction(() => {
        const viewport = document.querySelector(".reader__viewport");
        return viewport?.getAttribute("data-view-mode") === "continuous" &&
          viewport.getAttribute("data-zoom-mode") === "fit-width";
      });
      await delay(600);
      const fit = await measureAllPages(page);
      expect(fit).toHaveLength(PAGE_COUNT);
      const fitInfo = await page.evaluate(() => {
        const viewport = document.querySelector<HTMLElement>(".reader__viewport");
        if (!viewport) return { contentWidth: 0 };
        const style = window.getComputedStyle(viewport);
        const horizontalPadding =
          Number.parseFloat(style.paddingLeft || "0") + Number.parseFloat(style.paddingRight || "0");
        // resolveEffectiveZoom 的 containerWidth 是 contentRect（不含 padding）
        return { contentWidth: viewport.clientWidth - horizontalPadding };
      });
      const maxRotatedWidthPt = 841.89; // 混合卷 0° 下最宽页宽（A4L / A3 宽同 841.89）
      const fitZoom = (fitInfo.contentWidth - 16) / maxRotatedWidthPt;
      for (const measurement of fit) {
        const spec = MIXED_SPEC[measurement.pageNumber - 1];
        const expectedWidth = Math.round(spec.width * fitZoom);
        expect(
          Math.abs(measurement.container.width - expectedWidth),
          `fit-width 第 ${measurement.pageNumber} 页宽`,
        ).toBeLessThanOrEqual(TOLERANCE_PX);
      }
    } finally {
      await context.close();
    }
  }, 120_000);
});
