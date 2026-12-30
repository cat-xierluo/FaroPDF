/**
 * ISS-RDR-03 验收 spec — 逐页文字层状态 / 混合扫描件 / 全卷可靠检索。
 *
 * fixture（tests/fixtures/rdr/，与 scripts/verify-fixture-matrix.mjs 的 SPEC 一致）：
 * - scan-then-text.pdf（fixture A）：p1 扫描图（无文字层）→ p2 文字页
 * - text-then-scan.pdf（fixture B）：p1 文字页 → p2 扫描图
 * - text-20pages.pdf：20 页全文字（全卷索引 / 跨批次命中 / 跳未渲染页）
 *
 * 全部断言跑在 production preview（dist）+ chromium 真实布局上：
 * 1. fixture A/B 的页级 badge 与文档级 partial 聚合（不再用第一页代表全卷）；
 * 2. 文字页可选（真实拖选）、扫描页无假文字层（无 .pdf-text-layer / 无假 badge）；
 * 3. 混合卷 OCR 提示为「部分页面缺少」软 banner（partial 聚合驱动）；
 * 4. 跨 text item 词组命中（"page PAGE"，页眉 section→PAGE 两个 item）产出
 *    多个字符级矩形且与文字层 span 对齐；item 内命中只覆盖命中字符段；
 * 5. 搜索自动索引到全卷（20 页文档命中页 20 的 marker——旧实现止步首批 8 页）；
 * 6. 搜索跳到未渲染页由 ISS-RDR-01 scroll-to-page 合同稳定定位（挂载 + 滚动 + active 矩形）。
 */
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";

const PROJECT_ROOT = process.cwd();
const SCAN_THEN_TEXT = resolve(PROJECT_ROOT, "tests/fixtures/rdr/scan-then-text.pdf");
const TEXT_THEN_SCAN = resolve(PROJECT_ROOT, "tests/fixtures/rdr/text-then-scan.pdf");
const TEXT_20PAGES = resolve(PROJECT_ROOT, "tests/fixtures/rdr/text-20pages.pdf");
const JUDGMENT = resolve(PROJECT_ROOT, "tests/fixtures/legal-corpus/judgment-text-300pages.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
// 独立端口：4173(char-reading)/4174(char-geometry)/4175(continuous-scroll)/4176(mixed-geometry) 已占用。
const PREVIEW_PORT = 4177;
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

async function openDoc(context: BrowserContext, pdfPath: string, expectedPageCount: number): Promise<Page> {
  const page = await context.newPage();
  await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
  await delay(1200);
  await page.getByTestId("welcome-file-input").setInputFiles(pdfPath);
  for (let i = 0; i < 40; i += 1) {
    const text = await page.evaluate(
      () => document.querySelector('[data-testid="status-bar"]')?.textContent ?? "",
    );
    if (new RegExp(`1\\s*\\/\\s*${expectedPageCount}`).test(text)) break;
    await delay(300);
  }
  return page;
}

/** 等 pageTextLayers 逐页探测完成：指定页 badge 文本变为期望值。 */
async function waitBadge(page: Page, pageNumber: number, expected: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await page.evaluate(
      ([n]) => document.querySelector(`[data-testid="text-layer-badge-${n}"]`)?.textContent ?? "",
      [pageNumber],
    );
    if (text.includes(expected)) return;
    await delay(250);
  }
  throw new Error(`第 ${pageNumber} 页 badge 未在 ${timeoutMs}ms 内变为「${expected}」`);
}

async function searchKeyword(page: Page, keyword: string): Promise<void> {
  const box = page.getByRole("searchbox", { name: "全文搜索" });
  await box.fill(keyword);
  await box.press("Enter"); // fill 只触发一次 onChange；Enter 仅为确定性收尾
  await delay(200);
}

beforeAll(async () => {
  await buildIfNeeded();
  previewProc = spawnPreview();
  await waitForPreview();
  browser = await chromium.launch();
}, 180_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

describe("ISS-RDR-03 mixed-text（production preview + chromium）", () => {
  test("长卷末页页眉命中在小窗口内完整可见，移开后重选同一条仍能定位", async () => {
    const context = await browser!.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 2 });
    try {
      const page = await openDoc(context, JUDGMENT, 300);
      const reader = page.getByRole("main", { name: "PDF 阅读区" });
      const item = page.getByTestId("search-results-item");
      const active = page.locator('.pdf-page[data-page-number="300"] .page-search-rect.is-active');
      const inView = () => active.evaluate((el) => {
        const hit = el.getBoundingClientRect();
        const box = el.closest("main")!.getBoundingClientRect();
        return hit.width > 0 && hit.height > 0 && hit.top >= box.top && hit.bottom <= box.bottom &&
          hit.left >= box.left && hit.right <= box.right;
      });
      await page.getByTestId("toolbar-search-input").fill("PAGE 300 / 300");
      await item.waitFor({ timeout: 30_000 });
      expect(await active.count()).toBe(0);
      await item.click();
      await active.waitFor({ state: "attached", timeout: 15_000 });
      await expect.poll(inView, { timeout: 5000 }).toBe(true);
      // 适合整页时末页全部可见，已经滚到底。切到实际大小，保证页眉能移出视口。
      await page.getByRole("combobox", { name: "缩放预设" }).selectOption("1");
      await page.waitForFunction(() => document.querySelector(".zoom-control")?.textContent === "100%");
      await item.click();
      await expect.poll(inView, { timeout: 5000 }).toBe(true);
      await reader.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect.poll(inView).toBe(false);
      await item.click();
      await expect.poll(inView, { timeout: 5000 }).toBe(true);
      expect(await page.getByTestId("status-bar").innerText()).toMatch(/300\s*\/\s*300/);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("混合卷提示与命中并存，清空搜索后仍可输入、跳页", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, SCAN_THEN_TEXT, 2);
      await waitBadge(page, 2, "可用");
      const search = page.getByTestId("toolbar-search-input");
      await search.focus();
      expect(await page.getByTestId("search-index-more").count()).toBe(0);
      await search.fill("lazy dog");
      const panel = page.getByTestId("search-results-panel");
      await panel.locator(".search-panel__ocr-hint").waitFor({ state: "visible" });
      const item = panel.getByTestId("search-results-item");
      expect(await item.count()).toBe(1);
      expect(await item.getByTestId("search-hit-mark").textContent()).toBe("lazy dog");
      for (const width of [1280, 960]) {
        await page.setViewportSize({ width, height: 820 });
        const dims = await page.getByTestId("app-toolbar").evaluate((el) => {
          const input = el.querySelector<HTMLInputElement>("input[type=search]")!;
          return { width: input.clientWidth, overflow: el.scrollWidth - el.clientWidth, height: el.clientHeight };
        });
        expect(dims.width).toBeGreaterThanOrEqual(100);
        expect(dims.overflow).toBe(0);
        expect(dims.height).toBeLessThanOrEqual(40);
      }
      const activeColor = await item.evaluate((el) => getComputedStyle(el).backgroundColor);
      await item.click();
      expect(await item.getAttribute("aria-pressed")).toBe("true");
      expect(await item.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(activeColor);
      await expect.poll(() => statusBarText(page)).toMatch(/页码：\s*2\s*\/\s*2/);
      await page.locator('.pdf-page[data-page-number="2"] .page-search-rect.is-active').waitFor({ state: "visible" });
      await search.fill("", { timeout: 5000 });
      await expect.poll(() => item.count()).toBe(0);
      expect(await panel.getByTestId("search-index-progress").count()).toBe(0);
      expect(await page.getByRole("searchbox").count()).toBe(1);
      expect(await panel.locator("input").count()).toBe(0);
      expect(await search.inputValue()).toBe("");
      await search.fill("page PAGE");
      await expect.poll(() => item.count()).toBe(1);
      expect(await search.inputValue()).toBe("page PAGE");
    } finally {
      await context.close();
    }
  }, 90_000);

  test("fixture A（p1 扫描 → p2 文字）：页级 badge 分化、partial 聚合、扫描页无假文字层、文字页可选", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, SCAN_THEN_TEXT, 2);

      // ① 页级 badge：扫描页「缺失」、文字页「可用」（逐页探测，非文档级单值）
      await waitBadge(page, 1, "缺失");
      await waitBadge(page, 2, "可用");

      // ② 文档级聚合 partial（状态栏「文字层：部分」）+ 软 OCR banner（部分页面缺少）
      await expect
        .poll(async () => statusBarText(page), { timeout: 15_000 })
        .toContain("文字层：部分");
      const banner = page.locator(".reader__status-banner--ocr-partial");
      await banner.waitFor({ state: "visible", timeout: 15_000 });
      expect(await banner.textContent()).toContain("部分页面缺少可搜索文字层");

      // ③ 扫描页无假文字层（无 .pdf-text-layer DOM）；文字页有 span 层
      const hasLayer = await page.evaluate(
        (n) => {
          const section = document.querySelector(`.pdf-page[data-page-number="${n}"]`);
          return {
            layer: !!section?.querySelector(".pdf-text-layer"),
            spans: section?.querySelectorAll(".pdf-text-layer span").length ?? 0,
          };
        },
        1,
      );
      expect(hasLayer.layer, "扫描页不得有假文字层").toBe(false);
      await waitBadge(page, 2, "可用");
      const page2 = await page.evaluate(
        (n) => {
          const section = document.querySelector(`.pdf-page[data-page-number="${n}"]`);
          return {
            layer: !!section?.querySelector(".pdf-text-layer"),
            spans: section?.querySelectorAll(".pdf-text-layer span").length ?? 0,
          };
        },
        2,
      );
      expect(page2.layer, "文字页应有文字层容器").toBe(true);
      expect(page2.spans, "文字页应有可选中 span").toBeGreaterThan(0);

      // ④ 文字页真实拖选（两个 span 中心拖动 → 选区非空）。先把目标 span 滚进
      //    视口（A4 @1.728× 下页高超出 820px 视口，Playwright 鼠标坐标会被钳制）
      const spanCenters = await page.evaluate(() => {
        const section = document.querySelector('.pdf-page[data-page-number="2"]');
        const spans = section
          ? Array.from(section.querySelectorAll<HTMLElement>(".pdf-text-layer span")).filter(
              (span) => (span.textContent ?? "").trim().length > 0,
            )
          : [];
        const targets = spans.slice(0, 2);
        for (const span of targets) {
          span.scrollIntoView({ block: "center", inline: "center" });
        }
        return targets.map((span) => {
          const rect = span.getBoundingClientRect();
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          };
        });
      });
      expect(spanCenters.length).toBeGreaterThanOrEqual(2);
      expect(spanCenters.every((span) => span.inViewport), "目标 span 应已滚入视口").toBe(true);
      await page.mouse.move(spanCenters[0].x, spanCenters[0].y);
      await page.mouse.down();
      await page.mouse.move(spanCenters[1].x, spanCenters[1].y, { steps: 6 });
      await page.mouse.up();
      const selectedText = await page.evaluate(() => window.getSelection()?.toString() ?? "");
      expect(selectedText.trim().length, "文字页拖选应选中文字").toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  }, 180_000);

  test("fixture A：跨 text item 词组命中（page PAGE）→ 多个字符级矩形且与文字层 span 对齐", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, SCAN_THEN_TEXT, 2);
      await waitBadge(page, 2, "可用");

      // 页眉两个 item："Fixture A · text page" + "PAGE 2 / 2"（拼接插空格 → "page PAGE"）
      await searchKeyword(page, "page PAGE");
      const panel = page.getByTestId("search-results-panel");
      await panel.waitFor({ state: "visible", timeout: 15_000 });
      await expect
        .poll(async () => page.getByTestId("search-results-count").textContent(), { timeout: 15_000 })
        .toBe("1");

      // 跨 item 命中：页 2 有 ≥2 个矩形（v1 item 级实现在此为 0 个）。
      // 对齐断言口径：fixture 用 StandardFonts（不内嵌），浏览器 TextLayer span 的
      // 替身字体排版与 pdfjs item.width 有 ~10-16% 横向缩放差——字符级矩形的
      // 真值域是 pdfjs item 几何（= canvas 渲染域）。因此这里断言结构性锚点：
      // ① 两矩形都在页眉行（y 对齐）；② item2 侧矩形左缘锚定其 span 左缘（精确）；
      // ③ item1 侧矩形右缘=est item 右缘，与 span 右缘偏差有界（<45px @1.728×）；
      // ④ 两矩形横跨两个 item 的区间（跨 item 覆盖）。精确数学在单测锁定。
      await page.locator('[data-testid="page-search-rects-2"] .page-search-rect').first().waitFor({ state: "visible", timeout: 15_000 });
      const crossItem = await page.evaluate(() => {
        const section = document.querySelector('.pdf-page[data-page-number="2"]');
        if (!section) return null;
        const round = (v: number) => Math.round(v * 10) / 10;
        const rects = Array.from(section.querySelectorAll<HTMLElement>(".page-search-rect")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
        });
        const spans = Array.from(section.querySelectorAll<HTMLElement>(".pdf-text-layer span")).map((span) => {
          const r = span.getBoundingClientRect();
          return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), text: span.textContent ?? "" };
        });
        const sectionSpan = spans.find((span) => span.text.includes("text page")) ?? null;
        const headerSpan = spans.find((span) => span.text.includes("PAGE 2 / 2")) ?? null;
        return { rectCount: rects.length, rects, sectionSpan, headerSpan };
      });
      expect(crossItem, "页 2 应有搜索矩形层").not.toBeNull();
      expect(crossItem!.rectCount, "跨 item 词组命中应产出多个矩形").toBeGreaterThanOrEqual(2);
      expect(crossItem!.sectionSpan, "页眉 section span 应存在").not.toBeNull();
      expect(crossItem!.headerSpan, "页眉 PAGE span 应存在").not.toBeNull();
      const [rect1, rect2] = crossItem!.rects;
      // ① 行对齐：两矩形与页眉行垂直重叠 ≥ 矩形高的 50%
      for (const rect of crossItem!.rects) {
        const overlapTop = Math.max(rect.top, crossItem!.sectionSpan!.top);
        const overlapBottom = Math.min(rect.bottom, crossItem!.sectionSpan!.bottom);
        expect(overlapBottom - overlapTop, "矩形应在页眉行内（y 对齐）").toBeGreaterThanOrEqual(rect.height * 0.5);
      }
      // ② item2 侧：矩形左缘锚定 PAGE span 左缘（±8px；矩形自 item 左缘起）
      expect(Math.abs(rect2.left - crossItem!.headerSpan!.left)).toBeLessThanOrEqual(8);
      expect(rect2.right, "item2 侧矩形应落在 PAGE span 区间附近").toBeLessThanOrEqual(crossItem!.headerSpan!.right + 8);
      // ③ item1 侧：矩形右缘 = est item 右缘（边界合并），与 span 右缘偏差有界
      expect(rect1.right).toBeGreaterThan(crossItem!.sectionSpan!.left);
      expect(rect1.right - crossItem!.sectionSpan!.right, "item1 侧矩形右缘漂移有界（字体替身缩放差内）").toBeLessThan(45);
      expect(rect1.left).toBeGreaterThan(crossItem!.sectionSpan!.left);
      // ④ 跨 item 覆盖：两矩形分属两个 item 区间（rect1 在 section 侧、rect2 在 PAGE 侧）
      expect(rect1.left).toBeLessThan(rect2.left);
      expect(rect2.left - rect1.right).toBeGreaterThan(0);

      // item 内命中（"lazy dog" 8/44 字符）：矩形宽度 < 整 span 宽的 50%（字符级，非整 item）
      await searchKeyword(page, "lazy dog");
      await expect
        .poll(async () => page.getByTestId("search-results-count").textContent(), { timeout: 15_000 })
        .toBe("1");
      await page.locator('[data-testid="page-search-rects-2"] .page-search-rect').first().waitFor({ state: "visible", timeout: 15_000 });
      const charLevel = await page.evaluate(() => {
        const section = document.querySelector('.pdf-page[data-page-number="2"]');
        if (!section) return null;
        const rectEl = section.querySelector<HTMLElement>(".page-search-rect");
        const spans = Array.from(section.querySelectorAll<HTMLElement>(".pdf-text-layer span")).filter((span) =>
          (span.textContent ?? "").includes("lazy dog"),
        );
        if (!rectEl || spans.length === 0) return null;
        const rect = rectEl.getBoundingClientRect();
        let spanWidth = 0;
        for (const span of spans) spanWidth = Math.max(spanWidth, span.getBoundingClientRect().width);
        return { rectWidth: rect.width, spanWidth };
      });
      expect(charLevel, "矩形与包含命中词的 span 都应存在").not.toBeNull();
      expect(charLevel!.rectWidth).toBeLessThan(charLevel!.spanWidth * 0.5);
    } finally {
      await context.close();
    }
  }, 180_000);

  test("fixture B（p1 文字 → p2 扫描）：同样 partial 聚合，文字页可选、扫描页无假文字层", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, TEXT_THEN_SCAN, 2);
      await waitBadge(page, 1, "可用");
      await waitBadge(page, 2, "缺失");
      await expect
        .poll(async () => statusBarText(page), { timeout: 15_000 })
        .toContain("文字层：部分");
      // 首页文字页 badge 不再被扫描页拖成「缺失」；扫描页无假层
      const layers = await page.evaluate(() => ({
        page1: {
          layer: !!document.querySelector('.pdf-page[data-page-number="1"] .pdf-text-layer'),
          spans: document.querySelectorAll('.pdf-page[data-page-number="1"] .pdf-text-layer span').length,
        },
        page2Layer: !!document.querySelector('.pdf-page[data-page-number="2"] .pdf-text-layer'),
      }));
      expect(layers.page1.layer).toBe(true);
      expect(layers.page1.spans).toBeGreaterThan(0);
      expect(layers.page2Layer, "扫描页不得有假文字层").toBe(false);

      // 页 1 文字可搜索且命中矩形可见（首页文字页不被扫描页拖累）
      await searchKeyword(page, "RDR-MARKER-1");
      await expect
        .poll(async () => page.getByTestId("search-results-count").textContent(), { timeout: 15_000 })
        .toBe("1");
      await page.locator('[data-testid="page-search-rects-1"] .page-search-rect').first().waitFor({ state: "visible", timeout: 15_000 });
    } finally {
      await context.close();
    }
  }, 180_000);

  test("全卷索引：20 页文档命中页 20 的 marker（旧实现止步首批 8 页），完成后无进度残留", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, TEXT_20PAGES, 20);
      await searchKeyword(page, "RDR-MARKER-20");
      // 索引到全卷后命中页 20（自动续索引，无手动「继续索引」）
      await expect
        .poll(async () => page.getByTestId("search-results-count").textContent(), { timeout: 30_000 })
        .toBe("1");
      const hitPage = await page.evaluate(
        () => document.querySelector('[data-testid="search-results-item"]')?.closest(".search-panel__page-group")?.querySelector("span")?.textContent ?? "",
      );
      expect(hitPage).toContain("20");
      // 全卷索引完成：进度区收起（indexed ≥ total 不渲染）
      await expect
        .poll(async () => (await page.locator('[data-testid="search-index-progress"]').count()) === 0, { timeout: 15_000 })
        .toBe(true);
    } finally {
      await context.close();
    }
  }, 240_000);

  test("搜索跳未渲染页：命中页 18 经 ISS-RDR-01 scroll-to-page 挂载并滚入视口，active 矩形可见", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const page = await openDoc(context, TEXT_20PAGES, 20);
      // 初始窗口在页 1 附近——页 18 未挂载
      const mountedBefore = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".reader__viewport section.pdf-page[data-page-number]")).map(
          (el) => Number((el as HTMLElement).dataset.pageNumber),
        ),
      );
      expect(mountedBefore).not.toContain(18);

      await searchKeyword(page, "RDR-MARKER-18");
      await expect
        .poll(async () => page.getByTestId("search-results-count").textContent(), { timeout: 30_000 })
        .toBe("1");
      await page.getByTestId("search-results-item").first().click();

      // scroll-to-page 合同：目标页先挂载，再程序化滚动到视口中心
      await page.locator('.pdf-page[data-page-number="18"]').waitFor({ state: "attached", timeout: 15_000 });
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const el = document.querySelector('.pdf-page[data-page-number="18"]');
              if (!el) return null;
              const rect = el.getBoundingClientRect();
              return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
            }),
          { timeout: 15_000 },
        )
        .not.toBeNull();
      const rect18 = await page.evaluate(() => {
        const el = document.querySelector('.pdf-page[data-page-number="18"]');
        const rect = el!.getBoundingClientRect();
        return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
      });
      // 页 18 与视口 [0, 820] 相交（已滚入；中心对齐后 top 可能略负）
      expect(rect18.top).toBeLessThan(820);
      expect(rect18.bottom).toBeGreaterThan(0);
      // active 命中矩形渲染在目标页（findTextRects 异步完成后）
      await page.locator('.pdf-page[data-page-number="18"] .page-search-rect.is-active').waitFor({ state: "visible", timeout: 15_000 });
    } finally {
      await context.close();
    }
  }, 240_000);
});

/** 状态栏当前文本。 */
function statusBarText(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('[data-testid="status-bar"]')?.textContent ?? "");
}
