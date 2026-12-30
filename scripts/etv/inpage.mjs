/* global DataTransfer, Event, File, HTMLInputElement, atob */
/**
 * etv 页内探针 / 操作片段 —— 注入 WKWebView 的代码统一在这里以「函数 +
 * 序列化」维护（不是手写字符串模板），Node 侧 node --check / eslint 直接
 * 覆盖语法；inpage.test.mjs 再用 new Function 做一次注入前语法自测。
 *
 * 选择器契约（与产品源码一一对应，漂移由 inpage.test.mjs 契约测试拦）：
 *  - WelcomeScreen.tsx：<main class="welcome"> 空态根类、
 *    [data-testid="welcome-file-input"]
 *  - Toolbar.tsx：.toolbar（按钮统计）、
 *    input[aria-label="选择本地 PDF 文件"]、[data-section]、
 *    [aria-label="缩略图与大纲"]、
 *    [data-testid="toolbar-search-input"]
 *  - DocumentTitlebar.tsx：[aria-label="关闭当前 PDF"]、[data-testid="status-bar-file"]
 *  - ReadingShell.tsx：.reading-workspace[data-layout]、.reading-workspace__main
 *  - ReaderNavigationPanel.tsx：[data-testid="reader-navigation-panel"]、
 *    .reader-navigation__thumbnails、[aria-label="关闭阅读导航"]
 *  - SearchResultsPanel.tsx：[data-testid="search-results-panel"]、
 *    [data-testid="search-results-count"]、[data-testid="search-results-close"]
 *  - ReaderCanvas.tsx：.pdf-page[data-page-number]、.pdf-text-layer span、
 *    .pdf-page__text-layer-badge、.page-search-rect
 *  - StatusBar.tsx：[data-testid="status-bar"]、[data-testid="status-bar-file"]
 *
 * aria-label 类锚点随语言设置变化，主脚本侧改用语言无关断言另行收敛；
 * 契约测试只对 CSS 类 / data-testid 这类稳定锚点做源码钉住。
 */

/** Toolbar（第一阶段生产工具栏）的五个 data-section 契约。 */
export const TOOLBAR_SECTIONS = ["file", "navigation", "reading", "search", "application"];

export const SELECTORS = Object.freeze({
  fileInput: 'input[type="file"][aria-label="选择本地 PDF 文件"]',
  toolbarSearchInput: '[data-testid="toolbar-search-input"]',
  navToggle: '[aria-label="缩略图与大纲"]',
  navClose: '[aria-label="关闭阅读导航"]',
  searchClose: '[data-testid="search-results-close"]',
  closeDocument: '[aria-label="关闭当前 PDF"]',
  mainWorkspace: ".reading-workspace__main",
  workspace: ".reading-workspace",
});

/** 把（无闭包依赖的）函数 + 实参序列化成可直接 Runtime.evaluate 的表达式。 */
export function toExpression(fn, ...args) {
  const body = Function.prototype.toString.call(fn);
  const argList = args.map((arg) => JSON.stringify(arg)).join(", ");
  return argList.length > 0 ? `(${body})(${argList})` : `(${body})()`;
}

/* ─────────────── 探针（只读） ─────────────── */

const appBootProbe = () => ({
  readyState: document.readyState,
  sections: Array.from(document.querySelectorAll("[data-section]")).map((el) => el.dataset.section),
  // 空态首选锚点是 WelcomeScreen 的 <main class="welcome"> 根类；宽匹配仅兜底。
  hasWelcome: Boolean(document.querySelector(".welcome, [class*='welcome' i]")),
  hasCanvas: Boolean(document.querySelector(".pdf-page canvas")),
  toolbarButtonCount: document.querySelectorAll(".toolbar button").length,
  bodyText: ((document.body && document.body.innerText) || "").slice(0, 120),
});

/**
 * Reader 全量快照：单次 CDP 往返取回所有场景要断言的字段（WKWebView 往返
 * 代价高，探针按「一网打尽」设计，场景各自取子集断言）。
 */
const readerSnapshot = () => {
  // CDP 只序列化当前函数，辅助函数必须跟随快照一起进入页面。
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const workspace = document.querySelector(".reading-workspace");
  const main = document.querySelector(".reading-workspace__main");
  const firstCanvas = document.querySelector(".pdf-page canvas");
  const textOf = (el) => (el ? el.textContent || "" : "");
  const badgeClasses = Array.from(document.querySelectorAll(".pdf-page__text-layer-badge")).map((el) => el.className);
  const resultsCount = document.querySelector('[data-testid="search-results-count"]');
  const statusSpans = Array.from(document.querySelectorAll('[data-testid="status-bar"] span'));
  return {
    statusTexts: statusSpans.map((el) => textOf(el).trim()),
    fileName: textOf(document.querySelector('[data-testid="status-bar-file"]')).trim(),
    layout: workspace ? workspace.getAttribute("data-layout") : null,
    mainRect: main ? rectOf(main) : null,
    leftPanelOpen: Boolean(document.querySelector('[data-testid="reader-navigation-panel"]')),
    leftThumbCount: document.querySelectorAll(".reader-navigation__thumbnails canvas").length,
    rightPanelOpen: Boolean(document.querySelector('[data-testid="search-results-panel"]')),
    pageNumbers: Array.from(document.querySelectorAll(".pdf-page[data-page-number]")).map((el) => Number(el.dataset.pageNumber)),
    canvasCount: document.querySelectorAll(".pdf-page canvas").length,
    canvasSize: firstCanvas ? { w: firstCanvas.width, h: firstCanvas.height } : null,
    dpr: window.devicePixelRatio,
    textLayerSpans: document.querySelectorAll(".pdf-text-layer span").length,
    badgeClasses,
    unknownBadges: badgeClasses.filter((name) => name.includes("--unknown")).length,
    availableBadges: badgeClasses.filter((name) => name.includes("--available")).length,
    searchInputCount: document.querySelectorAll('input[type="search"]').length,
    searchResultsCount: resultsCount ? Number(textOf(resultsCount).trim()) : null,
    searchRects: document.querySelectorAll(".page-search-rect").length,
    hasWelcomeFileInput: Boolean(document.querySelector('[data-testid="welcome-file-input"]')),
  };
};

/** 首个正文 canvas 像素级探针（防「白屏 / 伪渲染」，口径同 verify-prod-render）。 */
export const canvasPixelProbe = () => {
  const canvas = document.querySelector(".pdf-page canvas");
  if (!canvas) {
    return null;
  }
  const rect = canvas.getBoundingClientRect();
  const info = { w: canvas.width, h: canvas.height, cssW: Math.round(rect.width), dpr: window.devicePixelRatio };
  const ctx = canvas.getContext("2d");
  if (!ctx || !canvas.width || !canvas.height) {
    return { ...info, hasCtx: Boolean(ctx), inkPixels: 0 };
  }
  // 合成到白纸上后至少一个通道低于 230。逐条带采样，达到门槛就停止，避免复制整张 Retina 画布。
  let inkPixels = 0;
  for (let top = 0; top < canvas.height && inkPixels <= 100; top += 128) {
    const rows = Math.min(128, canvas.height - top);
    const data = ctx.getImageData(0, top, canvas.width, rows).data;
    for (let i = 0; i < data.length; i += 4) {
      const darkest = Math.min(data[i], data[i + 1], data[i + 2]);
      if ((255 - darkest) * data[i + 3] > 25 * 255) inkPixels += 1;
    }
  }
  return { ...info, hasCtx: true, inkPixels };
};

/** 文字层选择探针：程序化框选首个 span，断言 Selection 真能取到文字。 */
const textSelectionProbe = () => {
  const span = document.querySelector(".pdf-text-layer span");
  if (!span) {
    return { spanCount: 0, selectedText: "" };
  }
  const range = document.createRange();
  range.selectNodeContents(span);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return {
    spanCount: document.querySelectorAll(".pdf-text-layer span").length,
    selectedText: selection ? selection.toString() : "",
    preview: (span.textContent || "").slice(0, 40),
  };
};

/* ─────────────── 操作（真实输入链） ─────────────── */

/**
 * 受控 PDF 经真实输入链打开：页面内把 base64 重组为 File，经 DataTransfer
 * 赋给 Toolbar 文件 input，派发 change —— 走产品自己的 handleFileChange →
 * OpenDocumentCoordinator（与原生文件对话框同一处理函数，不改产品代码、
 * 不放宽 CSP）。
 */
const openFileInPage = (base64, fileName) => {
  const input = document.querySelector('input[type="file"][aria-label="选择本地 PDF 文件"]');
  if (!input) {
    return { dispatched: false, reason: "Toolbar 文件 input 不存在" };
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const file = new File([bytes], fileName, { type: "application/pdf" });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return { dispatched: true, fileSize: bytes.length };
};

/** React 受控 input 的真实键入路径：native value setter + input 事件。 */
const setSearchQueryInPage = (needle) => {
  const input = document.querySelector('[data-testid="toolbar-search-input"]');
  if (!input) {
    return { ok: false, reason: "搜索输入框不存在" };
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, needle);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return { ok: true, value: input.value };
};

const clickInPage = (selector) => {
  const el = document.querySelector(selector);
  if (!el) {
    return { ok: false, reason: `选择器无匹配：${selector}` };
  }
  el.click();
  return { ok: true };
};

/** 聚焦元素（toolbar 搜索框 onFocus 开右栏；.click() 不保证 focus）。 */
const focusInPage = (selector) => {
  const el = document.querySelector(selector);
  if (!el || typeof el.focus !== "function") {
    return { ok: false, reason: `选择器无匹配或不可聚焦：${selector}` };
  }
  el.focus();
  return { ok: true };
};

/* ─────────────── 表达式构建（主脚本消费） ─────────────── */

export function appBootProbeExpr() {
  return toExpression(appBootProbe);
}

export function readerSnapshotExpr() {
  return toExpression(readerSnapshot);
}

export function canvasPixelProbeExpr() {
  return toExpression(canvasPixelProbe);
}

export function textSelectionProbeExpr() {
  return toExpression(textSelectionProbe);
}

export function openFileExpr(base64, fileName) {
  return toExpression(openFileInPage, base64, fileName);
}

export function setSearchQueryExpr(needle) {
  return toExpression(setSearchQueryInPage, needle);
}

export function clickExpr(selector) {
  return toExpression(clickInPage, selector);
}

export function focusExpr(selector) {
  return toExpression(focusInPage, selector);
}
