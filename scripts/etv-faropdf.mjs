#!/usr/bin/env node
/**
 * etv-faropdf —— FaroPDF 真实 Tauri 桌面验证（end-to-end verification，真机门禁）。
 *
 * 参照 Folia `scripts/etv-folia.mjs`（CDP 直连模式，源自 horseMD etv.mjs）：
 * 连接一个已经在跑的 `tauri dev` 实例（macOS WKWebView 暴露 9222），通过裸
 * WebSocket CDP 协议直接断言真实桌面端行为，绕过 vite dev server 的浏览器路径。
 *
 * ISS-CORE-03 起不止证明空壳启动：对受控 fixture（默认
 * `tests/fixtures/expert/reference.pdf`）走真实输入链执行打开 → canvas 像素 →
 * 文字层 → 全文搜索 → 左右栏挤压/回收 → 关闭文档的代表性交互，输出结构化
 * 报告（`.playwright-mcp/etv-faropdf-report.json`）+ 截图。纯辅助/判定模块
 * 在 `scripts/etv/` 下并带 `node --test` 自测。
 *
 * 启动方式：
 *   1. `npm run etv:dev`
 *      （= WEBKIT_INSPECTOR_SERVER=127.0.0.1:9222 tauri dev；Linux/Windows
 *       用对应 GTK / WebView2 环境变量。）
 *   2. 另一个终端：`npm run etv:run` → 本脚本。
 *
 * 退出码（报告分类，绝不混淆）：
 *   0  all-pass                全部场景通过
 *   1  product-failures        产品断言失败（WKWebView 行为不符合同）
 *   2  inspector-unreachable   inspector 不可达（未启动 / DEC-196 限制）
 *   3  infra-error             脚本基础设施错误（fixture / CDP 请求层）
 *
 * 不进 GitHub Actions：macOS WKWebView 在 Linux/Windows runner 跑不动；
 * 仅供开发者本地复测真实 Tauri WebView 行为（AGENTS.md §验证体系「真实桌面 etv」）。
 *
 * ⚠️ 已知限制（DEC-196，2026-08-05 实测）：`WEBKIT_INSPECTOR_SERVER` 在 wry
 * 当前 macOS 版本可能不生效（Safari 开发菜单列不出 WKWebView target）。此时
 * 本脚本在 CDP 连接阶段明确失败（exit 2）并给出降级指引——这本身就是门禁语义：
 * 「真机层无法取证」不允许被静默跳过。降级路径：`npm run tauri build` 产物
 * 实机手测 + `npm run verify:reader-e2e`（chromium 真 Worker）作证据链。
 *
 * ── horseMD 4 个 CDP 踩坑（Folia 沉淀，防止重犯）────────────────────
 * 1. 合成拖拽（Input.dispatchMouseEvent）不驱动 Tauri 选区 / Finder 拖放
 *    → 系统级拖入必须走 Rust DragDrop 事件链（FaroPDF ISS-QA-01），
 *      e2e 用 mock `faropdf://file-drop`；本脚本不模拟 Finder 拖入，
 *      打开走 Toolbar 文件 input 的 DataTransfer + change 真实处理链。
 * 2. `requestAnimationFrame` 在 WKWebView 窗口遮挡时被节流
 *    → 等待用固定 setTimeout 间隔 + 显式 DOM 锚点（scripts/etv/poll.mjs），
 *      不用 rAF 计数。
 * 3. `/json/new`（CDP 新建 target）在 Tauri 2 + wry 多数版本被禁
 *    → 不调用 browser.newContext()；从现有 page targets 里挑主窗口复用。
 *      且 target 匹配 fail-closed：只认 FaroPDF origin（localhost:1420 / tauri://…），
 *      9222 上只有无关页面时 exit 2 inspector-unreachable，绝不误做产品断言
 *      （特殊环境用 FAROPDF_CDP_TARGET 显式追加 origin）。
 * 4. CDP 协议版本兼容 → 只走 Runtime / Page 这些稳定 domain。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CdpUnreachableError, createCdpClient } from "./etv/cdp.mjs";
import {
  appBootProbeExpr,
  canvasPixelProbeExpr,
  clickExpr,
  focusExpr,
  openFileExpr,
  readerSnapshotExpr,
  setSearchQueryExpr,
  textSelectionProbeExpr,
  TOOLBAR_SECTIONS,
} from "./etv/inpage.mjs";
import { loadFixture } from "./etv/payload.mjs";
import { waitFor } from "./etv/poll.mjs";
import { RAIL_WIDTHS, parseDataLayout, railSqueeze, recovered } from "./etv/geometry.mjs";
import { allPass, check, checkNear, failedChecks } from "./etv/checks.mjs";
import {
  FAILURE_KIND,
  SCENARIO_STATUS,
  classify,
  createReport,
  exitCodeOf,
  markInspectorReachable,
  markInspectorUnreachable,
  markScenariosSkipped,
  recordScenario,
  summarize,
} from "./etv/report.mjs";

/* ─────────────── 配置（环境变量可覆盖） ─────────────── */
const CDP_BASE = process.env.FAROPDF_CDP_URL || "http://127.0.0.1:9222";
const FIXTURE_PATH = resolve(process.cwd(), process.env.FAROPDF_ETV_FIXTURE || "tests/fixtures/expert/reference.pdf");
const NEEDLE = process.env.FAROPDF_ETV_NEEDLE || "MUTUAL";
const RAW_EXPECTED_PAGES = process.env.FAROPDF_ETV_PAGES;
const EXPECTED_PAGES = RAW_EXPECTED_PAGES ? Number(RAW_EXPECTED_PAGES) : 5;
const ARTIFACT_DIR = resolve(process.cwd(), ".playwright-mcp");
mkdirSync(ARTIFACT_DIR, { recursive: true });

const SCENARIO_NAMES = [
  "app-boots",
  "open-pdf",
  "canvas-nonempty",
  "text-layer",
  "search",
  "sidebar-squeeze",
  "close-document",
  "screenshot",
];

/* 语言无关断言锚点（reviewer F1）：App 语言仅 zh-CN / en（src/shared/i18n/dictionaries.ts）。
 * 页码用数字形态正则（「页码：1 / N」与「Page 1 / N」通吃）；文字层状态项按双语言前缀
 * 识别——都未命中时给显式「前缀漂移」detail，绝不把健康产品误报成失败。 */
const STATUS_PAGE_PATTERN = new RegExp(`(^|\\D)1\\s*/\\s*${EXPECTED_PAGES}(?!\\d)`);
const STATUS_TEXT_LAYER_PREFIXES = ["文字层：", "Text layer:"];
const STATUS_UNKNOWN_PATTERN = /(未知|Unknown)/;

const REPORT = createReport({
  cdp: CDP_BASE,
  fixture: FIXTURE_PATH,
  needle: NEEDLE,
  expectedPages: EXPECTED_PAGES,
  ts: new Date().toISOString(),
  node: process.version,
});
REPORT.meta.screenshots = [];
/** 截图 CDP 层失败收集（reviewer F4）：场景 8 据此把失败归 infra 而非产品。 */
REPORT.meta.screenshotErrors = [];

/* ─────────────── 配置校验（reviewer F6：非法 env 明确 infra，不落产品断言） ─────────────── */
if (!Number.isInteger(EXPECTED_PAGES) || EXPECTED_PAGES < 1) {
  const reason = `FAROPDF_ETV_PAGES 非法：${JSON.stringify(RAW_EXPECTED_PAGES ?? null)}（需要正整数）`;
  console.error(`[etv-faropdf] ${reason}`);
  recordScenario(REPORT, "config", {
    status: SCENARIO_STATUS.FAIL,
    kind: FAILURE_KIND.INFRA,
    checks: [check("FAROPDF_ETV_PAGES 为正整数", false, reason)],
  });
  markScenariosSkipped(REPORT, SCENARIO_NAMES, `配置非法：${reason}`);
  writeReportAndExit();
}

/** 连接句柄；fixture 阶段就要可引用（writeReportAndExit 里判空关闭）。 */
let cdpConn = null;

/** 场景收口：写报告 + 控制台 ✓/✗（失败时列具体失败断言）。 */
function finishScenario(name, checks, extra = {}) {
  const pass = allPass(checks);
  recordScenario(REPORT, name, {
    status: pass ? SCENARIO_STATUS.PASS : SCENARIO_STATUS.FAIL,
    kind: extra.kind ?? FAILURE_KIND.PRODUCT,
    checks,
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  });
  const failed = failedChecks(checks);
  const detail = failed.length > 0 ? failed.map((entry) => `${entry.name}（${entry.detail ?? "?"}）`).join("；") : extra.detail;
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  return pass;
}

/* ─────────────── fixture 装载（连接前完成，问题早暴露） ─────────────── */
const fixture = loadFixture((path) => readFileSync(path), FIXTURE_PATH);
if (!fixture.ok) {
  console.error(`[etv-faropdf] ${fixture.reason}`);
  recordScenario(REPORT, "fixture", {
    status: SCENARIO_STATUS.FAIL,
    kind: FAILURE_KIND.INFRA,
    checks: [check("fixture 可读", false, fixture.reason)],
  });
  markScenariosSkipped(REPORT, SCENARIO_NAMES, `fixture 装载失败：${fixture.reason}`);
  writeReportAndExit();
}

/* ─────────────── CDP 连接（失败 = inspector 不可达，不是产品失败） ─────────────── */
/* target 选择 fail-closed（scripts/etv/cdp.mjs）：默认只认 FaroPDF dev/prod origin，
 * FAROPDF_CDP_TARGET 可显式追加；只有无关 target（或 FAROPDF_CDP_TARGET 畸形，
 * 构造期即抛）都归入 inspector 不可达，绝不拿着外部页面进产品断言。 */
try {
  const cdp = createCdpClient({ baseUrl: CDP_BASE });
  cdpConn = await cdp.connect();
} catch (error) {
  const reason = error instanceof CdpUnreachableError ? error.message : String(error);
  const guidance = error instanceof CdpUnreachableError ? error.guidance : undefined;
  console.error(`[etv-faropdf] inspector 不可达：${reason}`);
  if (guidance) {
    console.error(guidance);
  }
  markInspectorUnreachable(REPORT, { reason, ...(guidance ? { guidance } : {}) });
  markScenariosSkipped(REPORT, SCENARIO_NAMES, "inspector 不可达，场景未执行（非产品失败）");
  writeReportAndExit();
}
markInspectorReachable(REPORT, cdpConn.targetUrl);
console.log(`[etv-faropdf] connected: ${cdpConn.targetUrl}`);
if (cdpConn.targetCandidates && cdpConn.targetCandidates.length > 1) {
  console.log(
    `[etv-faropdf] 多个 FaroPDF target 命中（${cdpConn.targetCandidates.join(", ")}），按 /json/list 列表序取第一个`,
  );
}

const evaluate = cdpConn.evaluate;

/** 快照探针：evaluate 异常（__error）时抛出，让 waitFor 记录 lastError。 */
async function snapshot() {
  const value = await evaluate(readerSnapshotExpr());
  if (value && typeof value === "object" && typeof value.__error === "string") {
    throw new Error(`evaluate 失败：${value.__error}`);
  }
  return value;
}

/** 等待快照满足谓词；失败时带最后一次真实快照/错误做 detail。 */
async function waitSnapshot(predicate, options = {}) {
  const result = await waitFor(() => snapshot().then((s) => (predicate(s) ? s : null)), options);
  if (result.ok) {
    return result;
  }
  let lastState;
  try {
    const value = await evaluate(readerSnapshotExpr());
    lastState =
      value && typeof value.__error === "string" ? `evaluate 错误：${value.__error}` : JSON.stringify(value);
  } catch (error) {
    lastState = `快照补采失败：${error instanceof Error ? error.message : String(error)}`;
  }
  return { ...result, lastState };
}

async function runClick(selector) {
  const value = await evaluate(clickExpr(selector));
  if (!value || typeof value !== "object") {
    return { ok: false, reason: `click 无返回（${selector}）` };
  }
  return value;
}

async function captureScreenshot(label) {
  const response = await cdpConn.send("Page.captureScreenshot", { format: "png" });
  if (response.error) {
    // CDP/Page 域失败不是产品断言失败（reviewer F4）：收集进报告，场景 8 归 infra。
    REPORT.meta.screenshotErrors.push({ label, reason: `CDP 层错误：${response.error.message}` });
    return null;
  }
  const data = response.result?.data;
  if (!data) {
    REPORT.meta.screenshotErrors.push({ label, reason: "响应缺 data 字段" });
    return null;
  }
  const file = resolve(ARTIFACT_DIR, `etv-faropdf-${label}-${Date.now()}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  REPORT.meta.screenshots.push({ label, file });
  return file;
}

/* ─────────────── 场景序列（总兜底：意外异常记 infra 失败，报告永远落盘） ─────────────── */
try {
/* ─────────────── 场景 1 · app-boots：真实 WKWebView 里应用 shell 真的渲染 ─────────────── */
{
  const result = await waitFor(
    () => evaluate(appBootProbeExpr()).then((value) =>
      value && !value.__error && (value.sections?.length ?? 0) > 0 ? value : null,
    ),
    { timeoutMs: 20000 },
  );
  const checks = [];
  if (!result.ok) {
    checks.push(check("应用 shell 已挂载", false, "20s 内未见任何 data-section（React 未挂载或白屏）"));
    finishScenario("app-boots", checks);
  } else {
    const boot = result.value;
    const sections = boot.sections ?? [];
    const missing = TOOLBAR_SECTIONS.filter((section) => !sections.includes(section));
    const frozenDrift = sections.filter((section) => !TOOLBAR_SECTIONS.includes(section));
    checks.push(check("readyState=complete", boot.readyState === "complete", `readyState=${boot.readyState}`));
    checks.push(
      check(
        `Toolbar 五段契约 [${TOOLBAR_SECTIONS.join(",")}]`,
        missing.length === 0 && frozenDrift.length === 0,
        `实际=[${sections.join(",")}]${missing.length ? ` 缺=[${missing.join(",")}]` : ""}${frozenDrift.length ? ` 冻结面回流=[${frozenDrift.join(",")}]` : ""}`,
      ),
    );
    checks.push(check("空态 Welcome 或已打开文档", Boolean(boot.hasWelcome || boot.hasCanvas)));
    finishScenario("app-boots", checks, { detail: `text="${String(boot.bodyText ?? "").slice(0, 40)}"` });
  }
}

/* ─────────────── 场景 2 · open-pdf：受控 PDF 经真实输入链打开 ─────────────── */
{
  const dispatch = await evaluate(openFileExpr(fixture.base64, fixture.fileName));
  const checks = [
    check(
      "Toolbar 文件输入链已派发 change",
      Boolean(dispatch && dispatch.dispatched),
      dispatch && dispatch.reason ? dispatch.reason : JSON.stringify(dispatch),
    ),
  ];
  const result = await waitSnapshot(
    (s) => s.fileName === fixture.fileName && s.pageNumbers.length > 0 && s.canvasCount > 0,
    { timeoutMs: 20000 },
  );
  if (!result.ok) {
    checks.push(check("文档打开完成（状态栏文件名 + 页面挂载）", false, result.lastState ?? "20s 超时"));
    finishScenario("open-pdf", checks);
  } else {
    const snap = result.value;
    checks.push(check("状态栏文件名正确", snap.fileName === fixture.fileName, `fileName=${snap.fileName}`));
    checks.push(
      check("pdf-page 已挂载", snap.pageNumbers.length > 0, `pages=[${snap.pageNumbers.join(",")}]`),
    );
    checks.push(check("canvas 已挂载", snap.canvasCount > 0, `canvasCount=${snap.canvasCount}`));
    checks.push(
      check(
        `状态栏页码 1 / ${EXPECTED_PAGES}`,
        snap.statusTexts.some((text) => STATUS_PAGE_PATTERN.test(text)),
        `statusTexts=${JSON.stringify(snap.statusTexts)}`,
      ),
    );
    finishScenario("open-pdf", checks, { detail: `${fixture.fileName} ${fixture.byteLength}B → ${snap.pageNumbers.length} 页挂载` });
  }
}

/* ─────────────── 场景 3 · canvas-nonempty：像素级真渲染（防白屏/伪渲染） ─────────────── */
{
  const result = await waitFor(
    () => evaluate(canvasPixelProbeExpr()).then((value) => (value && !value.__error && value.hasCtx && value.inkPixels > 100 ? value : null)),
    { timeoutMs: 20000 },
  );
  const checks = [];
  if (!result.ok) {
    const raw = await evaluate(canvasPixelProbeExpr());
    checks.push(check("正文可见墨迹（inkPixels>100）", false, raw && raw.__error ? `evaluate 错误：${raw.__error}` : JSON.stringify(raw)));
    finishScenario("canvas-nonempty", checks);
  } else {
    const px = result.value;
    checks.push(check("正文可见墨迹（inkPixels>100）", px.inkPixels > 100, `inkPixels=${px.inkPixels}`));
    checks.push(check("backing store 非零", px.w > 0 && px.h > 0, `backing=${px.w}x${px.h} cssW=${px.cssW} dpr=${px.dpr}`));
    finishScenario("canvas-nonempty", checks, { detail: `backing=${px.w}x${px.h} dpr=${px.dpr} inkPixels=${px.inkPixels}` });
  }
}

/* ─────────────── 场景 4 · text-layer：逐页探测收敛且文字可选中 ─────────────── */
{
  const result = await waitSnapshot(
    (s) => s.badgeClasses.length > 0 && s.unknownBadges === 0 && s.availableBadges > 0 && s.textLayerSpans > 0,
    { timeoutMs: 20000 },
  );
  const checks = [];
  if (!result.ok) {
    checks.push(check("文字层探测离开 unknown 且 span 渲染", false, result.lastState ?? "20s 超时"));
    finishScenario("text-layer", checks);
  } else {
    const snap = result.value;
    const statusText =
      snap.statusTexts.find((text) => STATUS_TEXT_LAYER_PREFIXES.some((prefix) => text.startsWith(prefix))) ?? "";
    checks.push(check("无 unknown 文字层页", snap.unknownBadges === 0, `badges=[${snap.badgeClasses.join(" | ")}]`));
    checks.push(check("第 1 页文字层 available", String(snap.badgeClasses[0] ?? "").includes("--available")));
    checks.push(
      check(
        "状态栏文字层非「未知」",
        statusText !== "" && !STATUS_UNKNOWN_PATTERN.test(statusText),
        statusText === ""
          ? `未找到文字层状态项（期望前缀 ${STATUS_TEXT_LAYER_PREFIXES.join(" / ")}，语言漂移？）；statusTexts=${JSON.stringify(snap.statusTexts)}`
          : `statusText="${statusText}"`,
      ),
    );
    const selection = await evaluate(textSelectionProbeExpr());
    checks.push(
      check(
        "文字层 span 可选中",
        Boolean(selection && !selection.__error && selection.spanCount > 0 && (selection.selectedText ?? "").trim().length > 0),
        selection && selection.__error ? `evaluate 错误：${selection.__error}` : JSON.stringify(selection),
      ),
    );
    finishScenario("text-layer", checks, { detail: `spans=${snap.textLayerSpans} status="${statusText}"` });
    await captureScreenshot("doc-open");
  }
}

/* ─────────────── 场景 5 · search：真实键入 → 命中 + 页内矩形 + 右栏 ─────────────── */
{
  const typed = await evaluate(setSearchQueryExpr(NEEDLE));
  const checks = [
    check("搜索输入已键入（native setter + input 事件）", Boolean(typed && typed.ok), typed && typed.reason ? typed.reason : JSON.stringify(typed)),
  ];
  const result = await waitSnapshot(
    (s) => s.rightPanelOpen && (s.searchResultsCount ?? 0) >= 1 && s.searchRects >= 1,
    { timeoutMs: 25000 },
  );
  if (!result.ok) {
    checks.push(check(`搜索「${NEEDLE}」有结果`, false, result.lastState ?? "25s 超时"));
    finishScenario("search", checks);
  } else {
    const snap = result.value;
    const layout = parseDataLayout(snap.layout);
    checks.push(check("检索框唯一", snap.searchInputCount === 1, `inputs=${snap.searchInputCount}`));
    checks.push(check("右栏命中 ≥1", (snap.searchResultsCount ?? 0) >= 1, `results=${snap.searchResultsCount}`));
    checks.push(check("页内命中矩形 ≥1", snap.searchRects >= 1, `rects=${snap.searchRects}`));
    checks.push(check("右栏搜索面板展开", snap.rightPanelOpen && Boolean(layout?.right), `layout=${snap.layout}`));
    finishScenario("search", checks, { detail: `「${NEEDLE}」→ ${snap.searchResultsCount} 命中 / ${snap.searchRects} 矩形` });
  }
}

/* ─────────────── 场景 6 · sidebar-squeeze：左右栏真实挤压 + 关闭回收 ─────────────── */
{
  const checks = [];
  // 0) 关闭双栏 → 基线 no-left-no-right
  if ((await snapshot()).rightPanelOpen) {
    await runClick('[data-testid="search-results-close"]');
  }
  if ((await snapshot()).leftPanelOpen) {
    await runClick('[aria-label="关闭阅读导航"]');
  }
  const baseline = await waitSnapshot((s) => s.layout === "no-left-no-right" && !s.leftPanelOpen && !s.rightPanelOpen, { timeoutMs: 10000 });
  if (!baseline.ok) {
    checks.push(check("基线：双栏关闭", false, baseline.lastState ?? "10s 超时"));
    finishScenario("sidebar-squeeze", checks);
  } else {
    const baseWidth = baseline.value.mainRect?.w;
    checks.push(check("基线：双栏关闭", true, `layout=${baseline.value.layout} mainW=${baseWidth}`));

    // 1) 开左栏（缩略图与大纲）→ 中央 Reader 压缩 ≈272px
    const leftOpen = await runClick('[aria-label="缩略图与大纲"]');
    const leftState = await waitSnapshot((s) => s.layout === "left-no-right" && s.leftPanelOpen, { timeoutMs: 10000 });
    if (!leftOpen.ok || !leftState.ok) {
      checks.push(check("开左栏（data-layout=left-no-right）", false, leftState.lastState ?? leftOpen.reason ?? "10s 超时"));
    } else {
      const leftWidth = leftState.value.mainRect?.w;
      const squeeze = railSqueeze(baseWidth, leftWidth, "left");
      checks.push(check("开左栏（data-layout=left-no-right）", true, `mainW=${baseWidth}→${leftWidth}`));
      checks.push(
        checkNear("左栏挤压 ≈272px", squeeze.delta, RAIL_WIDTHS.left, 16),
      );
    }

    // 2) 聚焦搜索框开右栏 → 再压缩 ≈240px（双栏 left-right）
    const rightOpen = await evaluate(focusExpr('[data-testid="toolbar-search-input"]'));
    const bothState = await waitSnapshot((s) => s.layout === "left-right" && s.leftPanelOpen && s.rightPanelOpen, { timeoutMs: 10000 });
    if (!rightOpen || rightOpen.__error || !rightOpen.ok || !bothState.ok) {
      checks.push(check("开右栏（data-layout=left-right）", false, bothState.lastState ?? (rightOpen && rightOpen.reason) ?? "10s 超时"));
    } else {
      const leftWidth = leftState.value?.mainRect?.w;
      const bothWidth = bothState.value.mainRect?.w;
      const squeeze = railSqueeze(leftWidth, bothWidth, "right");
      checks.push(check("开右栏（data-layout=left-right）", true, `mainW=${leftWidth}→${bothWidth}`));
      checks.push(checkNear("右栏再挤压 ≈240px", squeeze.delta, RAIL_WIDTHS.right, 16));
    }

    // 3) 关左栏 → 回收 272px（此时右栏还开着）
    if (leftState.ok) {
      await runClick('[aria-label="关闭阅读导航"]');
      const afterLeftClose = await waitSnapshot((s) => s.layout === "no-left-right" && !s.leftPanelOpen, { timeoutMs: 10000 });
      if (!afterLeftClose.ok) {
        checks.push(check("关左栏（data-layout=no-left-right）", false, afterLeftClose.lastState ?? "10s 超时"));
      } else {
        checks.push(
          checkNear("关左栏后主区回收 ≈基线−240", afterLeftClose.value.mainRect?.w, (baseline.value.mainRect?.w ?? 0) - RAIL_WIDTHS.right, 16),
        );
      }
    }

    // 4) 关右栏 → 中央宽度完全回收（±8px）
    await runClick('[data-testid="search-results-close"]');
    const final = await waitSnapshot((s) => s.layout === "no-left-no-right" && !s.rightPanelOpen && !s.leftPanelOpen, { timeoutMs: 10000 });
    if (!final.ok) {
      checks.push(check("关右栏回到基线", false, final.lastState ?? "10s 超时"));
    } else {
      const rec = recovered(baseWidth, final.value.mainRect?.w);
      checks.push(check("关闭后中央 Reader 宽度回收（±8px）", rec.pass, `base=${baseWidth} final=${final.value.mainRect?.w} Δ=${rec.delta.toFixed(1)}`));
    }
    finishScenario("sidebar-squeeze", checks);
  }
}

/* ─────────────── 场景 7 · close-document：关闭当前 PDF 回 Welcome ─────────────── */
{
  await runClick('[aria-label="关闭当前 PDF"]');
  const result = await waitSnapshot(
    (s) => s.hasWelcomeFileInput && s.canvasCount === 0 && s.pageNumbers.length === 0 && s.layout === "no-left-no-right",
    { timeoutMs: 15000 },
  );
  const checks = [];
  if (!result.ok) {
    checks.push(check("关闭后回 Welcome", false, result.lastState ?? "15s 超时"));
    finishScenario("close-document", checks);
  } else {
    const snap = result.value;
    checks.push(check("Welcome 回归（无 canvas / 无 pdf-page）", snap.hasWelcomeFileInput && snap.canvasCount === 0 && snap.pageNumbers.length === 0));
    checks.push(check("状态栏回未打开态", snap.fileName === "未打开文档", `fileName=${snap.fileName}`));
    checks.push(check("双栏已收（layout=no-left-no-right）", snap.layout === "no-left-no-right", `layout=${snap.layout}`));
    finishScenario("close-document", checks);
  }
  await captureScreenshot("welcome");
}

/* ─────────────── 场景 8 · screenshot：截图存档（人工核对用） ─────────────── */
{
  const shots = REPORT.meta.screenshots;
  const shotErrors = REPORT.meta.screenshotErrors;
  const checks = shots.map((shot) => check(`截图 ${shot.label}`, true, shot.file));
  for (const entry of shotErrors) {
    // CDP/Page 域失败归 infra（reviewer F4）：exit 3，不冒充产品失败。
    checks.push(check(`截图 ${entry.label}（CDP Page.captureScreenshot）`, false, entry.reason));
  }
  const infraFailed = shotErrors.length > 0;
  if (shots.length === 0 && !infraFailed) {
    checks.push(check("截图存档", false, "本轮未产出任何截图"));
  }
  finishScenario("screenshot", checks, {
    kind: infraFailed ? FAILURE_KIND.INFRA : FAILURE_KIND.PRODUCT,
    detail: [...shots.map((shot) => `${shot.label}→${shot.file}`), ...shotErrors.map((entry) => `${entry.label}→${entry.reason}`)].join("；"),
  });
}

} catch (error) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error(`[etv-faropdf] 场景序列意外中断（infra）：${message}`);
  recordScenario(REPORT, "unexpected", {
    status: SCENARIO_STATUS.FAIL,
    kind: FAILURE_KIND.INFRA,
    checks: [check("场景序列无未捕获异常", false, message)],
  });
}

/* ─────────────── 收口 ─────────────── */
writeReportAndExit();

function writeReportAndExit() {
  const reportFile = resolve(ARTIFACT_DIR, "etv-faropdf-report.json");
  writeFileSync(reportFile, JSON.stringify(REPORT, null, 2));
  console.log(`\n${summarize(REPORT)}`);
  console.log(`[etv-faropdf] report: ${reportFile}`);
  console.log(`[etv-faropdf] outcome: ${classify(REPORT)}`);
  if (cdpConn) {
    cdpConn.close();
  }
  process.exit(exitCodeOf(REPORT));
}
