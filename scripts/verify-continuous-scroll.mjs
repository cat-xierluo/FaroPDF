/* global fetch */
/**
 * ISS-RDR-01 连续阅读虚拟化 · production preview Playwright 门禁。
 *
 * vite preview（build 产物）+ chromium 走真实 UI 打开多页 fixture，断言任务卡
 * 四条验收（docs/TASKS.md ISS-RDR-01）：
 *
 * ① 5 页 / 20 页 fixture 在 25%/50%/100%/200% 下均能滚到最后一页，状态栏页码
 *    与视口主页面一致（每档缩放独立开档，先选实际大小，再用缩放步进按钮）；
 * ② 搜索跳转（PAGE 10 → PAGE 02，与跳页共用 scroll-to-page 入口）后目标页
 *    bbox 与 reader 视口相交，状态栏页码同步；
 * ③ 渲染窗口跨边界前后，视口内已挂载页的 rect.top 偏移 == 滚动增量（±1px，
 *    scroll anchor 无肉眼跳变）；
 * ④ End/Home/PageDown 键盘 + 单页/双页/适合宽度/连续视图切换无回归。
 *
 * 用法：先 `pnpm run build`，再 `pnpm exec node scripts/verify-continuous-scroll.mjs`。
 * 失败截图与锚点测量 JSON 落 /tmp/faropdf-rdr01/（路径打印到 stdout）。
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, writeFile, access, constants } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function reserveFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        rejectPort(new Error("无法分配连续滚动预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
}

const PORT = process.env.CONTINUOUS_SCROLL_PORT
  ? Number(process.env.CONTINUOUS_SCROLL_PORT)
  : await reserveFreePort();
const URL = `http://127.0.0.1:${PORT}/`;
const FIXTURE_5P = resolve(process.cwd(), "tests/fixtures/reader/continuous-5p.pdf");
const FIXTURE_20P = resolve(process.cwd(), "tests/fixtures/reader/continuous-20p.pdf");
const ARTIFACT_DIR = process.env.CONTINUOUS_SCROLL_ARTIFACTS ?? join(tmpdir(), "faropdf-rdr01");

const evidence = [];
const failures = [];

async function artifactPath(name) {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  return join(ARTIFACT_DIR, name);
}

async function check(label, ok, detail) {
  evidence.push({ label, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${label} ${detail ? JSON.stringify(detail) : ""}`);
  if (!ok) failures.push(label);
}

/** 失败时附带该 page 的 console/pageerror 尾部 */
function dumpConsoleErrors(page, label) {
  const errs = pageMap.get(page) ?? [];
  if (errs.length > 0) {
    console.log(`[console:${label}] ${errs.slice(-8).join(" || ")}`);
  }
}

async function up() {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// 产物就绪检查：preview 服务的是 build 产物，先确认 dist 存在
try {
  await access(resolve(process.cwd(), "dist/index.html"), constants.F_OK);
} catch {
  console.error("dist/index.html 不存在：先运行 pnpm run build 再执行本门禁。");
  process.exit(2);
}

const preview = spawn(
  "npx",
  ["vite", "preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdio: ["ignore", "ignore", "inherit"], detached: true },
);
for (let i = 0; i < 60 && !(await up()); i++) await delay(500);
if (!(await up())) {
  console.error(`preview server 未就绪（${PORT}）`);
  process.exit(2);
}

const browser = await chromium.launch();

/** 打开文档并等到状态栏出现「1 / N」 */
async function openDoc(context, fixturePath, expectedPages) {
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push(`[pageerror] ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`[console.error] ${m.text()}`);
  });
  pageMap.set(page, consoleErrors);
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await delay(1200);
  await page.getByTestId("welcome-file-input").setInputFiles(fixturePath);
  for (let i = 0; i < 40; i++) {
    const info = await readReader(page);
    if (info.statusPage === 1 && info.total === expectedPages) return page;
    await delay(300);
  }
  throw new Error(`文档未在预期时间内打开（期望 1 / ${expectedPages}）`);
}

/** 页面级 console/pageerror 收集（失败诊断用） */
const pageMap = new Map();

/** 直接读实际挂载的页面与状态栏，不依赖额外的调试页。 */
async function readReader(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main.reader");
    const status = document.querySelector('[data-testid="status-bar"]');
    const statusText = status?.textContent ?? "";
    const pageMatch = statusText.match(/(\d+)\s*\/\s*(\d+)/);
    const pages = Array.from(document.querySelectorAll(".pdf-page[data-page-number]"),
      (page) => Number(page.dataset.pageNumber));
    return {
      scrollTop: main ? Math.round(main.scrollTop) : null,
      scrollHeight: main ? Math.round(main.scrollHeight) : null,
      clientHeight: main ? Math.round(main.clientHeight) : null,
      statusPage: pageMatch ? Number(pageMatch[1]) : null,
      total: pageMatch ? Number(pageMatch[2]) : null,
      statusText,
      windowStart: pages.at(0) ?? null,
      windowEnd: pages.at(-1) ?? null,
    };
  });
}

async function waitForStatusPage(page, expected, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readReader(page);
    if (last.statusPage === expected) return last;
    await delay(150);
  }
  return last;
}

/** 从实际大小出发，用工具栏步进按钮到达目标档位（50% = 5×缩小，200% = 10×放大） */
async function zoomTo(page, targetPercent) {
  await page.getByRole("combobox", { name: "缩放预设" }).selectOption("1");
  await page.waitForFunction(() => document.querySelector(".zoom-control")?.textContent === "100%");
  const clicks = Math.round(Math.abs(targetPercent - 100) / 10);
  const label = targetPercent < 100 ? "缩小" : "放大";
  for (let i = 0; i < clicks; i++) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await delay(60);
  }
  // 等状态栏缩放文本到达目标档（formatZoom 取整）
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const text = await page.evaluate(() => document.querySelector('[data-testid="status-bar"]')?.textContent ?? "");
    if (text.includes(`${targetPercent}%`)) return true;
    await delay(150);
  }
  return false;
}

async function scrollToBottom(page) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => {
      const el = document.querySelector("main.reader");
      if (el) el.scrollTop = el.scrollHeight;
    });
    await delay(250);
  }
}

/** 目标页 bbox 是否与 reader 视口相交（含已挂载检查） */
async function pageBboxInView(page, pageNumber) {
  return page.evaluate((target) => {
    const main = document.querySelector("main.reader");
    const section = document.querySelector(`.reader__viewport section.pdf-page[data-page-number="${target}"]`);
    if (!main || !section) return { mounted: false, intersects: false };
    const m = main.getBoundingClientRect();
    const r = section.getBoundingClientRect();
    const intersects = r.bottom > m.top + 1 && r.top < m.bottom - 1 && r.right > m.left + 1 && r.left < m.right - 1;
    return {
      mounted: true,
      intersects,
      pageRect: { top: Math.round(r.top), bottom: Math.round(r.bottom) },
      viewportRect: { top: Math.round(m.top), bottom: Math.round(m.bottom) },
    };
  }, pageNumber);
}

async function failShot(page, name) {
  const path = await artifactPath(`${name}.png`);
  await page.screenshot({ path, fullPage: false }).catch(() => undefined);
  console.log(`[截图] ${path}`);
  return path;
}

/* ── 场景①：25%/50%/100%/200% 滚到最后一页（5 页 + 20 页 fixture） ── */
async function scenarioScrollMatrix() {
  for (const [fixtureLabel, fixturePath, pageCount] of [
    ["5p", FIXTURE_5P, 5],
    ["20p", FIXTURE_20P, 20],
  ]) {
    for (const zoomPercent of [25, 50, 100, 200]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const label = `滚动矩阵 ${fixtureLabel}@${zoomPercent}%`;
      try {
        const page = await openDoc(context, fixturePath, pageCount);
        const zoomOk = await zoomTo(page, zoomPercent);
        if (!zoomOk) await check(`${label} 缩放到达`, false, { zoomPercent });
        if (zoomPercent === 25) {
          await delay(450);
          const initial = await readReader(page);
          await check(`${label} 首页`, initial.statusPage === 1 && initial.windowStart === 1, initial);
        }
        await scrollToBottom(page);
        const final = await waitForStatusPage(page, pageCount);
        const inWindow =
          final.windowStart != null && final.windowEnd != null &&
          final.windowStart <= pageCount && final.windowEnd === pageCount;
        await check(
          `${label} 滚到底`,
          final.statusPage === pageCount && final.total === pageCount && inWindow,
          {
            statusPage: final.statusPage,
            total: final.total,
            window: final.windowStart != null ? `${final.windowStart}-${final.windowEnd}` : null,
            scrollTop: final.scrollTop,
            scrollHeight: final.scrollHeight,
            clientHeight: final.clientHeight,
          },
        );
        if (final.statusPage !== pageCount) dumpConsoleErrors(page, label);
        await page.close();
      } catch (error) {
        await check(label, false, { error: String(error).slice(0, 160) });
      } finally {
        await context.close();
      }
    }
  }
}

/* ── 场景②：搜索跳转 1→5→10→2（与跳页共用 scroll-to-page 入口），目标页 bbox 在视口内 ──
 * 现状搜索 UI 只索引「当前页起第一批 8 页」（indexMore 无 UI 接线，全卷索引是
 * ISS-RDR-03 范围），因此用批次可达的 token 链驱动：PAGE 05（页 5，在首页起
 * 第一批）→ PAGE 10（从页 5 起第二批覆盖 5-12）→ PAGE 02（页 2 已在累计索引
 * 集内）。命中激活（下一个命中）→ onSelectPage → setCurrentPage → 本卡
 * scroll-to-page 合同，即「搜索/跳页共用同一入口」的验收驱动方式。 */
async function scenarioSearchJump() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await openDoc(context, FIXTURE_20P, 20);
  const results = {};
  try {
    for (const [token, expectedPage] of [["PAGE 05", 5], ["PAGE 10", 10], ["PAGE 02", 2]]) {
      const box = page.getByRole("searchbox", { name: "全文搜索" });
      await box.fill(token, { timeout: 5000 });
      await box.press("Enter");
      // 等搜索面板命中计数 > 0（索引按批推进，20 页全量需要分批，这里只等本批）
      const indexDeadline = Date.now() + 15000;
      let indexed = false;
      while (Date.now() < indexDeadline) {
        indexed = await page.evaluate(() => {
          const count = document.querySelector(".search-panel__count")?.textContent ?? "";
          return (parseInt(count, 10) || 0) > 0;
        });
        if (indexed) break;
        await delay(300);
      }
      // 激活命中（下一个命中 → activateState → onSelectPage）驱动程序化跳页。
      // 面板 footer 按钮可能被 OCR 提示条挤出可视区，用 header 导航按钮。
      if (indexed) {
        await page.locator('.search-panel__header-nav button[aria-label="下一个命中"]').click({ timeout: 4000 });
      }
      const final = await waitForStatusPage(page, expectedPage, 10000);
      await delay(400); // 跳页滚动 + 命中矩形挂载
      const bbox = await pageBboxInView(page, expectedPage);
      results[`page${expectedPage}`] = { statusPage: final.statusPage, indexed, bbox };
      await check(
        `搜索跳转 ${token} → 第 ${expectedPage} 页`,
        final.statusPage === expectedPage && bbox.intersects,
        { statusPage: final.statusPage, indexed, bbox },
      );
    }
  } catch (error) {
    await failShot(page, "search-jump-fail");
    await check("搜索跳转", false, { error: String(error).slice(0, 160) });
  } finally {
    await context.close();
  }
  return results;
}

/* ── 场景③：窗口跨边界 scroll anchor 不跳变（rect.top 偏移 == 滚动增量 ±1px） ── */
async function scenarioAnchorStability() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await openDoc(context, FIXTURE_20P, 20);
  try {
    // 滚到页 5 附近（远离首尾窗口边界）
    await page.evaluate(() => {
      const el = document.querySelector("main.reader");
      if (el) el.scrollTop = el.scrollHeight * 0.2;
    });
    await delay(500);
    const before = await readReader(page);
    const anchorPage = Math.max(3, before.statusPage ?? 3);
    const measure = () =>
      page.evaluate((target) => {
        const main = document.querySelector("main.reader");
        const section = document.querySelector(`.reader__viewport section.pdf-page[data-page-number="${target}"]`);
        if (!main || !section) return null;
        return {
          scrollTop: Math.round(main.scrollTop),
          rectTop: Math.round(section.getBoundingClientRect().top),
        };
      }, anchorPage);

    const start = await measure();
    // 小步下滚直到渲染窗口跨过边界（挂载的实际页号变化）
    let crossed = false;
    for (let i = 0; i < 60 && !crossed; i++) {
      await page.evaluate(() => {
        const el = document.querySelector("main.reader");
        if (el) el.scrollTop += 60;
      });
      await delay(120);
      const info = await readReader(page);
      if (info.windowStart !== before.windowStart || info.windowEnd !== before.windowEnd) crossed = true;
    }
    await delay(350); // 等 React commit + 布局稳定
    const end = await measure();
    if (!start || !end) {
      await check("窗口跨边界锚点", false, { anchorPage, start, end });
    } else {
      // 不跳变不变量：页面文档坐标恒定 → 视口坐标位移 == −滚动增量
      // （rectDelta = docDelta − scrollDelta，docDelta 应为 0）
      const scrollDelta = end.scrollTop - start.scrollTop;
      const rectDelta = end.rectTop - start.rectTop;
      const docDrift = rectDelta + scrollDelta;
      await check(
        "窗口跨边界锚点（页面文档坐标漂移 |docDrift| ≤ 1px）",
        crossed && Math.abs(docDrift) <= 1,
        {
          anchorPage,
          crossed,
          scrollDelta,
          rectDelta,
          docDrift,
          windowBefore: `${before.windowStart}-${before.windowEnd}`,
          windowAfter: (await readReader(page)).windowStart,
        },
      );
    }
    const anchorJson = await artifactPath("anchor-measurement.json");
    await writeFile(anchorJson, JSON.stringify({ before, start, end, anchorPage }, null, 2));
    console.log(`[锚点测量] ${anchorJson}`);
  } catch (error) {
    await failShot(page, "anchor-fail");
    await check("窗口跨边界锚点", false, { error: String(error).slice(0, 160) });
  } finally {
    await context.close();
  }
}

/* ── 场景④：键盘 End/Home/PageDown + 单页/双页/适合宽度/连续视图切换冒烟 ── */
async function scenarioKeyboardAndViewModes() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await openDoc(context, FIXTURE_20P, 20);
  try {
    await page.keyboard.press("End");
    let info = await waitForStatusPage(page, 20);
    const endOk = info.statusPage === 20;
    const endBbox = await pageBboxInView(page, 20);
    await check("键盘 End → 末页（页 20 bbox 在视口）", endOk && endBbox.intersects, {
      statusPage: info.statusPage,
      bbox: endBbox,
    });

    await page.keyboard.press("Home");
    info = await waitForStatusPage(page, 1);
    await check("键盘 Home → 首页", info.statusPage === 1, { statusPage: info.statusPage });

    await page.keyboard.press("PageDown");
    info = await waitForStatusPage(page, 2);
    await check("键盘 PageDown → 下一页", info.statusPage === 2, { statusPage: info.statusPage });

    // 视图模式在唯一工具栏的受控 select 中切换。
    const viewMode = page.getByRole("combobox", { name: "视图模式" });
    await viewMode.selectOption("single");
    await delay(400);
    await page.keyboard.press("PageDown");
    info = await waitForStatusPage(page, 3);
    await check("单页模式 PageDown 步进", info.statusPage === 3, { statusPage: info.statusPage });

    await viewMode.selectOption("double");
    await delay(400);
    const doubleInfo = await readReader(page);
    const doublePages = await page.evaluate(
      () => document.querySelectorAll(".reader__viewport section.pdf-page[data-page-number]").length,
    );
    await check("双页模式挂载 2 页", doublePages === 2, { doublePages, statusPage: doubleInfo.statusPage });

    await viewMode.selectOption("continuous");
    await page.getByRole("combobox", { name: "缩放预设" }).selectOption("fit-width");
    await page.waitForFunction(() => {
      const viewport = document.querySelector(".reader__viewport");
      return viewport?.getAttribute("data-view-mode") === "continuous" &&
        viewport.getAttribute("data-zoom-mode") === "fit-width";
    });
    await delay(500);
    await page.keyboard.press("End");
    info = await waitForStatusPage(page, 20);
    const fwInfo = await readReader(page);
    await check("适合宽度 End → 末页可达", info.statusPage === 20, {
      statusPage: info.statusPage,
      window: fwInfo.windowStart != null ? `${fwInfo.windowStart}-${fwInfo.windowEnd}` : null,
    });

    await viewMode.selectOption("continuous");
    await delay(400);
    const contInfo = await readReader(page);
    await check("切回连续模式仍末页", contInfo.statusPage === 20, {
      statusPage: contInfo.statusPage,
      window: contInfo.windowStart != null ? `${contInfo.windowStart}-${contInfo.windowEnd}` : null,
    });
  } catch (error) {
    await failShot(page, "keyboard-viewmodes-fail");
    await check("键盘 + 视图模式冒烟", false, { error: String(error).slice(0, 200) });
  } finally {
    await context.close();
  }
}

await scenarioScrollMatrix();
await scenarioSearchJump();
await scenarioAnchorStability();
await scenarioKeyboardAndViewModes();

await browser.close();
try {
  process.kill(-preview.pid, "SIGTERM");
} catch {
  // preview 进程已自行退出则无需清理。
}

const evidencePath = await artifactPath("evidence.json");
await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
console.log(`[证据] ${evidencePath}`);
const ok = failures.length === 0;
console.log(
  `\n=== ${ok ? "PASS：连续阅读虚拟化四条验收（滚动矩阵 / 搜索跳页 bbox / 锚点稳定 / 键盘与视图模式）全部通过" : `FAIL：${failures.length} 项未过——${failures.join("、")}`} ===`,
);
process.exit(ok ? 0 : 1);
