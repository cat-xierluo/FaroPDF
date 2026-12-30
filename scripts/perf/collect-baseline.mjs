#!/usr/bin/env node
// @ts-check
/* global fetch, performance */
// fetch / performance 是 Node 内置全局，但 config/eslint.config.js 的 scripts
// globals 白名单未收录 → 在文件级声明免 no-undef（config 不在 ISS-CORE-02 允许范围）。
/**
 * ISS-PERF-01 性能基线采集脚本（build 产物 + Playwright chromium）。
 *
 * 对 dist 产物（vite preview，**非 dev server**，与 verify:prod-render 同一产物层
 * 约定）逐个打开 tests/fixtures/perf/ 下的合成 fixture，采集四组指标：
 *
 *   ① open        打开首屏：状态栏就绪（1 / N）耗时、首块 canvas 非空像素耗时、
 *                 首屏 DOM 节点数、JS heap（performance.memory，Chromium）；
 *   ② scroll      连续滚动到底：按视口高度分步滚动（默认 4 视口/步），每步等
 *                 渲染窗口稳定后采样——挂载页数 / canvas 数 / DOM 节点数 /
 *                 heap 峰值 + 渲染窗口跨度峰值（footer「当前渲染 X-Y」）；
 *   ③ thumbnails  缩略图面板：打开「文档摘要」（默认缩略图 tab），列表 DOM 项数
 *                 （未虚拟化 → 应等于总页数）+ 懒加载 canvas 峰值；
 *   ④ search      搜索批次：回页首搜 PERF-NEEDLE → 首批索引出 count>0 的耗时、
 *                 分批推进到稳定的命中数 / 结果列表 DOM 项数 / 耗时。
 *
 * 用法：
 *   pnpm run build                                    # 先有 dist（脚本自检 dist/index.html）
 *   node scripts/perf/collect-baseline.mjs            # 采全部 6 个 fixture，JSON 落盘
 *   node scripts/perf/collect-baseline.mjs --out PATH.json --fixtures perf-text-20p.pdf
 *   node scripts/perf/collect-baseline.mjs --compare RUN1.json RUN2.json --out BASELINE.json
 *                                                    # 可重复性对照（计数类须全等，
 *                                                    # 时间类 ±30% 或绝对差 ≤1s），输出基线报告
 *
 * 可重复性设计：固定 viewport 1280×800 / DPR1；滚动按固定步长推进、每步等待
 * 渲染窗口两次采样一致才算稳定——挂载页/canvas/DOM 等结构性计数由窗口几何决定，
 * 与机器速度无关；时间类指标天然有抖动，对照时按容差判定。
 *
 * 环境旋钮（默认值面向本机单次 15 分钟内跑完全部 6 个 fixture）：
 *   PERF_PORT=4175  PERF_SCROLL_VIEWPORTS=4  PERF_SETTLE_CAP_MS=8000
 *   PERF_OPEN_TIMEOUT_MS=90000  PERF_SEARCH_SETTLE_CAP_MS=120000
 *   PERF_FIXTURE_TIMEOUT_MS=600000
 *
 * 本脚本是数据采集器不是门禁：单 fixture 采集中途超时会被标记 aborted 并继续
 * 其余 fixture（退出码 0）；仅基础设施失败（无 dist / preview 未就绪 / 全部
 * fixture 失败）才非零退出。1000 页档若不可采，按 PERF-01 停止条件降档披露。
 */

import { chromium } from "playwright";
import { spawn, execSync } from "node:child_process";
import { access, constants, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..", "..");
const FIXTURE_DIR = join(PROJECT_ROOT, "tests", "fixtures", "perf");
const DIST_INDEX = join(PROJECT_ROOT, "dist", "index.html");

const PORT = Number(process.env.PERF_PORT ?? 4175);
const URL = `http://localhost:${PORT}/`;
const VIEWPORT = { width: 1280, height: 800 };
const SCROLL_VIEWPORTS = Number(process.env.PERF_SCROLL_VIEWPORTS ?? 4);
const SETTLE_CAP_MS = Number(process.env.PERF_SETTLE_CAP_MS ?? 8000);
const OPEN_TIMEOUT_MS = Number(process.env.PERF_OPEN_TIMEOUT_MS ?? 90_000);
const SEARCH_SETTLE_CAP_MS = Number(process.env.PERF_SEARCH_SETTLE_CAP_MS ?? 120_000);
const FIXTURE_TIMEOUT_MS = Number(process.env.PERF_FIXTURE_TIMEOUT_MS ?? 600_000);
const SEARCH_QUERY = "PERF-NEEDLE";

const FIXTURE_REGISTRY = [
  { file: "perf-text-20p.pdf", expectedPages: 20 },
  { file: "perf-mixed-20p.pdf", expectedPages: 20 },
  { file: "perf-text-300p.pdf", expectedPages: 300 },
  { file: "perf-mixed-300p.pdf", expectedPages: 300 },
  { file: "perf-text-1000p.pdf", expectedPages: 1000 },
  { file: "perf-mixed-1000p.pdf", expectedPages: 1000 },
];

// ---------------------------------------------------------------------------
// CLI 解析
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { mode: "collect", out: null, fixtures: null, compare: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = resolve(argv[++i]);
    else if (a === "--fixtures") args.fixtures = String(argv[++i]).split(",").map((s) => s.trim());
    else if (a === "--compare") {
      args.mode = "compare";
      args.compare.push(resolve(argv[++i]));
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function nowIso() {
  return new Date().toISOString();
}

async function gitInfo() {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: PROJECT_ROOT }).toString().trim();
    const commit = execSync("git rev-parse --short HEAD", { cwd: PROJECT_ROOT }).toString().trim();
    return { branch, commit };
  } catch {
    return { branch: null, commit: null };
  }
}

async function serverUp() {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** 从 (x,y) 像素采样 canvas 是否真渲染（非空像素 > 100），复用 verify-prod-render 判据 */
async function firstCanvasPainted(page) {
  return page.evaluate(() => {
    const c = document.querySelector("section.pdf-page canvas");
    if (!c || !c.width || !c.height) return false; // 0×0 时 getImageData 会抛 IndexSizeError
    const ctx = c.getContext("2d");
    if (!ctx) return false;
    const d = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 400)).data;
    let nonZero = 0;
    for (let j = 0; j < d.length; j += 4) {
      if (d[j] || d[j + 1] || d[j + 2]) nonZero += 1;
    }
    return nonZero > 100;
  });
}

/** reader 滚动几何 + 状态栏页码 + footer 渲染窗口 + 结构计数 + heap */
async function readReaderState(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main.reader");
    const statusText = document.querySelector('[data-testid="status-bar"]')?.textContent ?? "";
    const pageMatch = statusText.match(/(\d+)\s*\/\s*(\d+)/);
    const footerText = document.querySelector('[data-testid="reader-status-footer"]')?.textContent ?? "";
    const windowMatch = footerText.match(/当前渲染\s*(\d+)-(\d+)\s*\/\s*(\d+)/);
    const sections = document.querySelectorAll(".reader__viewport section.pdf-page[data-page-number]");
    let canvasCount = 0;
    for (const s of sections) canvasCount += s.querySelectorAll("canvas").length;
    const heap = /** @type {any} */ (performance).memory?.usedJSHeapSize;
    return {
      scrollTop: main ? Math.round(main.scrollTop) : null,
      scrollHeight: main ? Math.round(main.scrollHeight) : null,
      clientHeight: main ? Math.round(main.clientHeight) : null,
      statusPage: pageMatch ? Number(pageMatch[1]) : null,
      total: pageMatch ? Number(pageMatch[2]) : null,
      windowStart: windowMatch ? Number(windowMatch[1]) : null,
      windowEnd: windowMatch ? Number(windowMatch[2]) : null,
      mountedPages: sections.length,
      canvasCount,
      domNodes: document.getElementsByTagName("*").length,
      heapMB: typeof heap === "number" ? Math.round((heap / 1048576) * 10) / 10 : null,
    };
  });
}

function sameStructure(a, b) {
  return (
    a.windowStart === b.windowStart &&
    a.windowEnd === b.windowEnd &&
    a.statusPage === b.statusPage &&
    a.mountedPages === b.mountedPages &&
    a.canvasCount === b.canvasCount
  );
}

/** 等待渲染窗口/结构计数连续两次采样一致（结构性稳定），超时/预算耗尽也保底返回一次采样 */
async function waitForStructuralSettle(page, capMs = SETTLE_CAP_MS) {
  const deadline = Date.now() + capMs;
  let prev = null;
  let last = null;
  while (Date.now() < deadline) {
    last = await readReaderState(page);
    if (prev && sameStructure(prev, last)) return last;
    prev = last;
    await delay(200);
  }
  return last ?? (await readReaderState(page));
}

function updatePeak(peak, s) {
  peak.mountedPages = Math.max(peak.mountedPages, s.mountedPages ?? 0);
  peak.canvasCount = Math.max(peak.canvasCount, s.canvasCount ?? 0);
  peak.windowSpan = Math.max(peak.windowSpan, (s.windowStart != null ? s.windowEnd - s.windowStart + 1 : 0));
  peak.domNodes = Math.max(peak.domNodes, s.domNodes ?? 0);
  peak.heapMB = Math.max(peak.heapMB, s.heapMB ?? 0);
}

/** 找到可滚动祖先（缩略图列表容器） */
async function scrollThumbnailsStep(page, stepPx) {
  return page.evaluate((delta) => {
    let el = /** @type {HTMLElement|null} */ (document.querySelector('[data-testid="thumbnail-list"]'));
    while (el && el.scrollHeight <= el.clientHeight + 4) el = el.parentElement;
    if (!el) return false;
    el.scrollTop += delta;
    return true;
  }, stepPx);
}

async function readThumbnailState(page) {
  return page.evaluate(() => {
    const list = document.querySelector('[data-testid="thumbnail-list"]');
    const items = document.querySelectorAll(".thumbnail-item");
    const canvases = document.querySelectorAll('[data-testid^="thumbnail-canvas-"]');
    const heap = /** @type {any} */ (performance).memory?.usedJSHeapSize;
    let scrollable = /** @type {HTMLElement|null} */ (list);
    while (scrollable && scrollable.scrollHeight <= scrollable.clientHeight + 4) {
      scrollable = scrollable.parentElement;
    }
    return {
      items: items.length,
      canvases: canvases.length,
      listScrollHeight: scrollable ? Math.round(scrollable.scrollHeight) : null,
      listClientHeight: scrollable ? Math.round(scrollable.clientHeight) : null,
      listScrollTop: scrollable ? Math.round(scrollable.scrollTop) : null,
      domNodes: document.getElementsByTagName("*").length,
      heapMB: typeof heap === "number" ? Math.round((heap / 1048576) * 10) / 10 : null,
    };
  });
}

async function readSearchCount(page) {
  return page.evaluate(() => {
    const raw = document.querySelector('[data-testid="search-results-count"]')?.textContent ?? "0";
    return parseInt(raw, 10) || 0;
  });
}

// ---------------------------------------------------------------------------
// 单 fixture 采集
// ---------------------------------------------------------------------------

async function runFixture(browser, fixture) {
  const fixturePath = join(FIXTURE_DIR, fixture.file);
  const startedAt = nowIso();
  const deadline = Date.now() + FIXTURE_TIMEOUT_MS;
  const budgetLeft = () => deadline - Date.now();
  const result = {
    file: fixture.file,
    expectedPages: fixture.expectedPages,
    bytes: (await stat(fixturePath)).size,
    startedAt,
    aborted: null, // { phase, reason } 采集中途放弃时记录
    open: null,
    scroll: null,
    thumbnails: null,
    search: null,
    consoleErrors: 0,
  };

  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("pageerror", () => { result.consoleErrors += 1; });
  page.on("console", (m) => { if (m.type() === "error") result.consoleErrors += 1; });

  try {
    /* ── ① 打开首屏 ── */
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await delay(1200);
    const tOpen0 = Date.now();
    await page.getByTestId("welcome-file-input").setInputFiles(fixturePath);
    let statusReadyMs = null;
    let firstPaintMs = null;
    let firstWindowState = null;
    while (Date.now() - tOpen0 < OPEN_TIMEOUT_MS && budgetLeft() > 0) {
      const st = await readReaderState(page);
      if (statusReadyMs === null && st.statusPage === 1 && st.total === fixture.expectedPages) {
        statusReadyMs = Date.now() - tOpen0;
      }
      if (firstPaintMs === null && (await firstCanvasPainted(page))) {
        firstPaintMs = Date.now() - tOpen0;
      }
      if (statusReadyMs !== null && firstPaintMs !== null) break;
      await delay(300);
    }
    if (statusReadyMs === null) {
      result.aborted = { phase: "open", reason: `状态栏未在 ${OPEN_TIMEOUT_MS}ms 内就绪（1 / ${fixture.expectedPages}）` };
      return result;
    }
    await delay(1000); // 首屏稳定（文字层 span 挂载完成）
    firstWindowState = await readReaderState(page);
    result.open = {
      statusReadyMs,
      firstPaintMs,
      firstScreen: {
        mountedPages: firstWindowState.mountedPages,
        canvasCount: firstWindowState.canvasCount,
        domNodes: firstWindowState.domNodes,
        heapMB: firstWindowState.heapMB,
      },
    };

    /* ── ② 连续滚动到底 ── */
    const tScroll0 = Date.now();
    const stepPx = Math.max(200, Math.round((firstWindowState.clientHeight ?? VIEWPORT.height) * SCROLL_VIEWPORTS));
    const samples = [];
    const peak = { mountedPages: 0, canvasCount: 0, windowSpan: 0, domNodes: 0, heapMB: 0 };
    let finalState = firstWindowState;
    for (let i = 0; i < 4000; i++) {
      const before = await readReaderState(page);
      if (
        before.scrollHeight && before.clientHeight &&
        before.scrollTop + before.clientHeight >= before.scrollHeight - 4
      ) {
        finalState = before;
        break;
      }
      await page.evaluate((delta) => {
        const el = document.querySelector("main.reader");
        if (el) el.scrollTop += delta;
      }, stepPx);
      const after = await waitForStructuralSettle(page, Math.min(SETTLE_CAP_MS, budgetLeft()));
      const sample = {
        step: i + 1,
        scrollTop: after.scrollTop,
        statusPage: after.statusPage,
        windowStart: after.windowStart,
        windowEnd: after.windowEnd,
        mountedPages: after.mountedPages,
        canvasCount: after.canvasCount,
        domNodes: after.domNodes,
        heapMB: after.heapMB,
      };
      samples.push(sample);
      updatePeak(peak, after);
      finalState = after;
      if (after.statusPage != null && after.total != null && after.statusPage === after.total) break;
      if (budgetLeft() <= 0) {
        result.aborted = { phase: "scroll", reason: `fixture 预算 ${FIXTURE_TIMEOUT_MS}ms 用尽（第 ${i + 1} 步，页 ${after.statusPage}/${after.total}）` };
        return result;
      }
    }
    result.scroll = {
      totalMs: Date.now() - tScroll0,
      stepViewportMultiplier: SCROLL_VIEWPORTS,
      stepPx,
      steps: samples.length,
      finalStatusPage: finalState.statusPage,
      finalWindow: finalState.windowStart != null ? `${finalState.windowStart}-${finalState.windowEnd}` : null,
      scrollHeight: finalState.scrollHeight,
      peak,
      samples,
    };

    /* ── 回页首（search 从第 1 页起索引，保证两次运行起点一致）── */
    await page.evaluate(() => {
      const el = document.querySelector("main.reader");
      if (el) el.scrollTop = 0;
    });
    let topState = null;
    const topDeadline = Date.now() + 10_000;
    while (Date.now() < topDeadline) {
      topState = await readReaderState(page);
      if (topState.statusPage === 1) break;
      await delay(200);
    }
    if (!topState || topState.statusPage !== 1) {
      result.aborted = { phase: "return-top", reason: `回页首失败（状态栏页码 ${topState?.statusPage}）` };
      return result;
    }
    await delay(500);

    /* ── ③ 缩略图面板 ── */
    const tThumb0 = Date.now();
    await page.getByRole("button", { name: "文档摘要" }).click();
    await page.waitForSelector('[data-testid="thumbnail-list"]', { timeout: 15_000 });
    await delay(600);
    const thumbInitial = await readThumbnailState(page);
    let thumbPeak = thumbInitial.canvases;
    let thumbLast = thumbInitial;
    for (let i = 0; i < 400; i++) {
      const moved = await scrollThumbnailsStep(page, Math.max(300, thumbInitial.listClientHeight ?? 600));
      if (!moved) break;
      await delay(400);
      if (budgetLeft() <= 0) break;
      thumbLast = await readThumbnailState(page);
      thumbPeak = Math.max(thumbPeak, thumbLast.canvases);
      const bottomed = thumbLast.listScrollHeight != null && thumbLast.listScrollTop != null &&
        thumbLast.listScrollTop + thumbLast.listClientHeight >= thumbLast.listScrollHeight - 4;
      if (bottomed) break;
    }
    result.thumbnails = {
      panelOpenMs: Date.now() - tThumb0,
      items: thumbInitial.items,
      canvasesAtOpen: thumbInitial.canvases,
      canvasesPeak: thumbPeak,
      canvasesAtListBottom: thumbLast.canvases,
      listScrollHeight: thumbLast.listScrollHeight,
      domNodes: thumbLast.domNodes,
      heapMB: thumbLast.heapMB,
    };

    /* ── ④ 搜索批次 ── */
    const box = page.getByRole("searchbox", { name: "全文搜索" });
    await box.fill(SEARCH_QUERY, { timeout: 10_000 });
    const tSearch0 = Date.now();
    await box.press("Enter");
    let firstBatchMs = null;
    let firstBatchCount = 0;
    while (Date.now() - tSearch0 < 60_000 && budgetLeft() > 0) {
      const c = await readSearchCount(page);
      if (c > 0) {
        firstBatchMs = Date.now() - tSearch0;
        firstBatchCount = c;
        break;
      }
      await delay(250);
    }
    if (firstBatchMs === null) {
      result.search = { query: SEARCH_QUERY, firstBatchMs: null, note: `60s 内未出首批命中` };
    } else {
      // 分批推进直到计数稳定（连续 3 秒不变）或到预算上限
      let lastCount = firstBatchCount;
      let stableRounds = 0;
      let settled = false;
      while (Date.now() - tSearch0 < SEARCH_SETTLE_CAP_MS && budgetLeft() > 0) {
        await delay(1000);
        const c = await readSearchCount(page);
        if (c === lastCount) {
          stableRounds += 1;
          if (stableRounds >= 3) { settled = true; break; }
        } else {
          stableRounds = 0;
          lastCount = c;
        }
      }
      const resultItems = await page.evaluate(
        () => document.querySelectorAll('[data-testid="search-results-item"]').length,
      );
      const heap = await page.evaluate(() => {
        const h = /** @type {any} */ (performance).memory?.usedJSHeapSize;
        return typeof h === "number" ? Math.round((h / 1048576) * 10) / 10 : null;
      });
      result.search = {
        query: SEARCH_QUERY,
        firstBatchMs,
        firstBatchCount,
        settled,
        settleMs: Date.now() - tSearch0,
        finalCount: lastCount,
        resultItemsDom: resultItems,
        heapMB: heap,
      };
    }
  } catch (error) {
    result.aborted = { phase: result.scroll ? "thumbnails/search" : "open", reason: String(error).slice(0, 300) };
  } finally {
    await context.close().catch(() => undefined);
  }
  return result;
}

// ---------------------------------------------------------------------------
// collect 模式
// ---------------------------------------------------------------------------

async function collect() {
  const distStat = await stat(join(PROJECT_ROOT, "dist")).catch(() => null);
  try {
    await access(DIST_INDEX, constants.F_OK);
  } catch {
    console.error("dist/index.html 不存在：先运行 pnpm run build 再执行采集。");
    process.exit(2);
  }

  let registry = FIXTURE_REGISTRY;
  if (args.fixtures) {
    registry = FIXTURE_REGISTRY.filter((f) => args.fixtures.includes(f.file));
    const missing = args.fixtures.filter((name) => !FIXTURE_REGISTRY.some((f) => f.file === name));
    if (missing.length > 0) {
      console.error(`未知 fixture（不在注册表中，先用 build-perf-fixtures.mjs 生成）：${missing.join(", ")}`);
      process.exit(2);
    }
  }
  const present = [];
  for (const f of registry) {
    try {
      await access(join(FIXTURE_DIR, f.file), constants.F_OK);
      present.push(f);
    } catch {
      console.warn(`[skip] fixture 缺失：${f.file}（先跑 node scripts/perf/build-perf-fixtures.mjs）`);
    }
  }
  if (present.length === 0) {
    console.error("没有任何可用 fixture，退出。");
    process.exit(2);
  }

  const preview = spawn(
    "npx",
    ["vite", "preview", "--config", "config/vite.config.ts", "--port", String(PORT), "--strictPort"],
    { cwd: PROJECT_ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  for (let i = 0; i < 60 && !(await serverUp()); i++) await delay(500);
  if (!(await serverUp())) {
    console.error(`preview server 未就绪（${PORT}）`);
    process.exit(2);
  }

  const browser = await chromium.launch();
  const fixtures = [];
  for (const fixture of present) {
    console.log(`\n=== 采集 ${fixture.file}（${fixture.expectedPages} 页）===`);
    const t0 = Date.now();
    const result = await runFixture(browser, fixture);
    fixtures.push(result);
    const abortNote = result.aborted ? ` · ABORTED@${result.aborted.phase}: ${result.aborted.reason}` : "";
    console.log(
      `[${fixture.file}] open=${result.open?.statusReadyMs ?? "?"}ms paint=${result.open?.firstPaintMs ?? "?"}ms` +
      ` scrollPeakMounted=${result.scroll?.peak?.mountedPages ?? "?"} canvas=${result.scroll?.peak?.canvasCount ?? "?"}` +
      ` thumbs=${result.thumbnails?.items ?? "?"} search1st=${result.search?.firstBatchMs ?? "?"}ms` +
      ` 共 ${Date.now() - t0}ms${abortNote}`,
    );
  }
  await browser.close();
  try {
    process.kill(-preview.pid, "SIGTERM");
  } catch {
    // preview 进程已自行退出则无需清理。
  }

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const outPath = args.out ?? join(FIXTURE_DIR, `perf-run-${stamp}.json`);
  await mkdir(dirname(outPath), { recursive: true });
  const report = {
    schema: "faropdf-perf-run/1",
    kind: "perf-run",
    runStartedAt: fixtures[0]?.startedAt ?? nowIso(),
    runFinishedAt: nowIso(),
    git: await gitInfo(),
    app: { distMtimeMs: distStat?.mtimeMs ?? null, url: URL },
    env: {
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      scrollViewportsPerStep: SCROLL_VIEWPORTS,
      settleCapMs: SETTLE_CAP_MS,
      openTimeoutMs: OPEN_TIMEOUT_MS,
      searchSettleCapMs: SEARCH_SETTLE_CAP_MS,
      fixtureTimeoutMs: FIXTURE_TIMEOUT_MS,
      userAgent: `node ${process.version}`,
    },
    fixtures,
  };
  await writeFile(outPath, JSON.stringify(report, null, 2));
  const abortedCount = fixtures.filter((f) => f.aborted).length;
  console.log(`\n[collect] ${fixtures.length} 个 fixture 完成（aborted ${abortedCount}）→ ${outPath}`);
  process.exit(abortedCount === fixtures.length ? 1 : 0);
}

// ---------------------------------------------------------------------------
// compare 模式：两次 run → 基线报告 + 可重复性判定
// ---------------------------------------------------------------------------

const TIMING_TOLERANCE_RATIO = 0.3;
const TIMING_TOLERANCE_ABS_MS = 1000;

/** 时间类判定：±30% 或绝对差 ≤1s（小数值场景 30% 过严） */
function timingOk(a, b) {
  if (a == null || b == null) return a === b;
  return Math.abs(a - b) <= TIMING_TOLERANCE_ABS_MS || Math.abs(a - b) <= Math.max(a, b) * TIMING_TOLERANCE_RATIO;
}

function diffMetric(label, a, b, kind) {
  const entry = { metric: label, kind, run1: a, run2: b };
  if (kind === "count") entry.equal = a === b;
  else if (kind === "time") {
    entry.deltaMs = a != null && b != null ? b - a : null;
    entry.withinTolerance = timingOk(a, b);
  } else {
    // soft：只记录偏差，不参与判定
    entry.deltaPct = a != null && b != null && a !== 0 ? Math.round(((b - a) / a) * 1000) / 10 : null;
  }
  return entry;
}

function compareRuns(run1, run2) {
  const fixtures = [];
  const byFile1 = Object.fromEntries(run1.fixtures.map((f) => [f.file, f]));
  const byFile2 = Object.fromEntries(run2.fixtures.map((f) => [f.file, f]));
  const files = [...new Set([...Object.keys(byFile1), ...Object.keys(byFile2)])];

  for (const file of files) {
    const f1 = byFile1[file];
    const f2 = byFile2[file];
    if (!f1 || !f2) {
      fixtures.push({ file, missingIn: f1 ? "run2" : "run1", verdict: "FAIL" });
      continue;
    }
    const m = [];
    m.push(diffMetric("open.statusReadyMs", f1.open?.statusReadyMs, f2.open?.statusReadyMs, "time"));
    m.push(diffMetric("open.firstPaintMs", f1.open?.firstPaintMs, f2.open?.firstPaintMs, "time"));
    m.push(diffMetric("open.firstScreen.mountedPages", f1.open?.firstScreen?.mountedPages, f2.open?.firstScreen?.mountedPages, "count"));
    m.push(diffMetric("scroll.totalMs", f1.scroll?.totalMs, f2.scroll?.totalMs, "time"));
    m.push(diffMetric("scroll.steps", f1.scroll?.steps, f2.scroll?.steps, "count"));
    m.push(diffMetric("scroll.finalStatusPage", f1.scroll?.finalStatusPage, f2.scroll?.finalStatusPage, "count"));
    m.push(diffMetric("scroll.peak.mountedPages", f1.scroll?.peak?.mountedPages, f2.scroll?.peak?.mountedPages, "count"));
    m.push(diffMetric("scroll.peak.canvasCount", f1.scroll?.peak?.canvasCount, f2.scroll?.peak?.canvasCount, "count"));
    m.push(diffMetric("scroll.peak.windowSpan", f1.scroll?.peak?.windowSpan, f2.scroll?.peak?.windowSpan, "count"));
    m.push(diffMetric("thumbnails.items", f1.thumbnails?.items, f2.thumbnails?.items, "count"));
    m.push(diffMetric("thumbnails.canvasesPeak", f1.thumbnails?.canvasesPeak, f2.thumbnails?.canvasesPeak, "count"));
    m.push(diffMetric("thumbnails.panelOpenMs", f1.thumbnails?.panelOpenMs, f2.thumbnails?.panelOpenMs, "time"));
    m.push(diffMetric("search.firstBatchMs", f1.search?.firstBatchMs, f2.search?.firstBatchMs, "time"));
    m.push(diffMetric("search.firstBatchCount", f1.search?.firstBatchCount, f2.search?.firstBatchCount, "count"));
    // finalCount 只在两次都 settled 时才算结构性指标（分批索引推进是时间相关的）
    const bothSettled = f1.search?.settled === true && f2.search?.settled === true;
    m.push(diffMetric("search.finalCount" + (bothSettled ? "" : "（soft：未双双 settled）"), f1.search?.finalCount, f2.search?.finalCount, bothSettled ? "count" : "soft"));
    m.push(diffMetric("open.firstScreen.domNodes", f1.open?.firstScreen?.domNodes, f2.open?.firstScreen?.domNodes, "soft"));
    m.push(diffMetric("scroll.peak.domNodes", f1.scroll?.peak?.domNodes, f2.scroll?.peak?.domNodes, "soft"));
    m.push(diffMetric("thumbnails.domNodes", f1.thumbnails?.domNodes, f2.thumbnails?.domNodes, "soft"));
    m.push(diffMetric("search.resultItemsDom", f1.search?.resultItemsDom, f2.search?.resultItemsDom, f1.search?.resultItemsDom != null && f2.search?.resultItemsDom != null ? "count" : "soft"));
    m.push(diffMetric("scroll.peak.heapMB", f1.scroll?.peak?.heapMB, f2.scroll?.peak?.heapMB, "soft"));
    m.push(diffMetric("aborted.phase", f1.aborted?.phase ?? null, f2.aborted?.phase ?? null, "count"));

    const structuralOk = m.every((e) => e.kind !== "count" || e.equal === true);
    const timingOkAll = m.every((e) => e.kind !== "time" || e.withinTolerance === true);
    fixtures.push({ file, metrics: m, structuralEqual: structuralOk, timingWithinTolerance: timingOkAll, verdict: structuralOk && timingOkAll ? "PASS" : "FAIL" });
  }

  const pass = fixtures.every((f) => f.verdict === "PASS");
  return { fixtures, pass };
}

async function compare() {
  const [p1, p2] = args.compare;
  if (!p1 || !p2 || args.compare.length !== 2) {
    console.error("用法：--compare RUN1.json RUN2.json [--out BASELINE.json]");
    process.exit(2);
  }
  const run1 = JSON.parse(await readFile(p1, "utf8"));
  const run2 = JSON.parse(await readFile(p2, "utf8"));
  const repeatability = compareRuns(run1, run2);

  const baselineDate = new Date().toISOString().slice(0, 10);
  const outPath = args.out ?? join(FIXTURE_DIR, `baseline-main-${baselineDate}.json`);
  await mkdir(dirname(outPath), { recursive: true });
  const baseline = {
    schema: "faropdf-perf-baseline/1",
    kind: "perf-baseline",
    baselineDate,
    generatedBy: `scripts/perf/collect-baseline.mjs --compare ${p1.split("/").pop()} ${p2.split("/").pop()}`,
    git: run1.git,
    environment: run1.env,
    app: run1.app,
    // 基线自包含：两轮原始指标全量内嵌，PERF-01 开工只看这一份文件即可
    runs: { run1: { file: p1, finishedAt: run1.runFinishedAt, fixtures: run1.fixtures }, run2: { file: p2, finishedAt: run2.runFinishedAt, fixtures: run2.fixtures } },
    repeatability: {
      rules: { counts: "完全一致", times: "±30% 或绝对差 ≤1s", soft: "DOM/heap 只记录偏差不判定" },
      verdict: repeatability.pass ? "PASS" : "FAIL",
      fixtures: repeatability.fixtures,
    },
  };
  await writeFile(outPath, JSON.stringify(baseline, null, 2));

  for (const f of repeatability.fixtures) {
    console.log(`[${f.file}] ${f.verdict}` +
      (f.metrics ? ` 结构一致=${f.structuralEqual} 时间容差=${f.timingWithinTolerance}` : ""));
    if (f.metrics) {
      for (const e of f.metrics) {
        if (e.kind === "count" && !e.equal) console.log(`  ✗ COUNT ${e.metric}: ${e.run1} vs ${e.run2}`);
        if (e.kind === "time" && !e.withinTolerance) console.log(`  ✗ TIME ${e.metric}: ${e.run1} vs ${e.run2} (Δ${e.deltaMs}ms)`);
      }
    }
  }
  console.log(`\n[compare] 可重复性=${repeatability.pass ? "PASS" : "FAIL"} → ${outPath}`);
  process.exit(repeatability.pass ? 0 : 1);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

if (args.mode === "compare") {
  await compare();
} else {
  await collect();
}
