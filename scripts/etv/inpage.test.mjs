import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SELECTORS,
  TOOLBAR_SECTIONS,
  appBootProbeExpr,
  canvasPixelProbeExpr,
  clickExpr,
  focusExpr,
  openFileExpr,
  readerSnapshotExpr,
  setSearchQueryExpr,
  textSelectionProbeExpr,
  toExpression,
} from "./inpage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const layoutDir = join(here, "..", "..", "src", "components", "layout");

/** 注入前语法自测：每个表达式必须能被 JS 引擎独立解析（不执行）。 */
function parseable(expression) {
  return new Function(`return (${expression});`);
}

test("toExpression 序列化函数并内联实参（可执行语义）", () => {
  const add = (a, b) => a + b;
  const expression = toExpression(add, 1, 2);
  assert.equal(expression, "((a, b) => a + b)(1, 2)");
  assert.equal(new Function(`return (${expression});`)(), 3);
});

test("toExpression 对含引号/反斜杠的实参做 JSON 转义", () => {
  const echo = (value) => value;
  const expression = toExpression(echo, 'MU"TUAL\\');
  assert.equal(new Function(`return (${expression});`)(), 'MU"TUAL\\');
});

test("全部页内表达式可被独立解析（注入 WKWebView 前的语法门禁）", () => {
  const expressions = [
    appBootProbeExpr(),
    readerSnapshotExpr(),
    canvasPixelProbeExpr(),
    textSelectionProbeExpr(),
    openFileExpr("JVBERi0=", "reference.pdf"),
    setSearchQueryExpr("MUTUAL"),
    setSearchQueryExpr('含"引号"的关键词'),
    clickExpr(SELECTORS.navToggle),
    focusExpr(SELECTORS.toolbarSearchInput),
  ];
  for (const expression of expressions) {
    assert.doesNotThrow(() => parseable(expression), `表达式应可解析：${expression.slice(0, 80)}…`);
  }
});

test("openFileExpr 内联 base64 与文件名且不破坏语法", () => {
  const expression = openFileExpr("JVBERi0xLjck", "my file(1).pdf");
  assert.match(expression, /JVBERi0xLjck/);
  assert.match(expression, /"my file\(1\)\.pdf"/);
  assert.doesNotThrow(() => parseable(expression));
});

test("点击/聚焦表达式内联选择器", () => {
  assert.match(clickExpr('[aria-label="关闭当前 PDF"]'), /关闭当前 PDF/);
  assert.match(focusExpr(SELECTORS.toolbarSearchInput), /toolbar-search-input/);
});

/* ─────────────── 选择器契约：产品源码漂移即红 ───────────────
 * etv 断言依赖这些选择器/aria-label。产品若改名而 etv 没跟上，真机门禁会
 * 以「产品失败」误报；这里直接对源码做契约测试，把漂移拦在 node --test 层。
 */

function sourceOf(name) {
  return readFileSync(join(layoutDir, name), "utf8");
}

test("契约：Toolbar 五段 data-section 与 etv 常量一致", () => {
  const source = sourceOf("Toolbar.tsx");
  for (const section of TOOLBAR_SECTIONS) {
    assert.ok(source.includes(`data-section="${section}"`), `Toolbar.tsx 应含 data-section="${section}"`);
  }
  // 冻结面回流（workflows/collaboration 等）不应出现在生产 Toolbar
  for (const frozen of ["workflows", "collaboration", "zoom"]) {
    assert.ok(!source.includes(`data-section="${frozen}"`), `冻结段 ${frozen} 不应回流`);
  }
});

test("契约：阅读栏打开、导航及搜索，标题栏显示文件名并关闭文档", () => {
  const source = sourceOf("Toolbar.tsx");
  for (const marker of [
    'aria-label="选择本地 PDF 文件"',
    'aria-label="缩略图与大纲"',
    'data-testid="toolbar-search-input"',
  ]) {
    assert.ok(source.includes(marker), `Toolbar.tsx 应含 ${marker}`);
  }
  const strip = sourceOf("DocumentTitlebar.tsx");
  // 只有当前文档匹配 closeDocument，后台关闭按钮必须指出将关闭的文件。
  assert.match(strip, /aria-label=\{selected\s*\?\s*"关闭当前 PDF"\s*:\s*"关闭 "\s*\+\s*title\}/);
  for (const marker of ['"关闭当前 PDF"', '"status-bar-file"', 'aria-label="新标签页打开 PDF"']) {
    assert.ok(strip.includes(marker), `文档栏应含 ${marker}`);
    assert.ok(!source.includes(marker), `阅读栏不应重复 ${marker}`);
  }
});

test("契约：ReadingShell workspace 布局锚点", () => {
  const source = sourceOf("ReadingShell.tsx");
  for (const marker of ['className="reading-workspace"', "reading-workspace__main", "data-layout="]) {
    assert.ok(source.includes(marker), `ReadingShell.tsx 应含 ${marker}`);
  }
});

test("契约：导航面板与搜索面板选择器", () => {
  const navigation = sourceOf("ReaderNavigationPanel.tsx");
  assert.ok(navigation.includes('data-testid="reader-navigation-panel"'));
  assert.ok(navigation.includes('aria-label="关闭阅读导航"'));

  const search = sourceOf(join("panels", "SearchResultsPanel.tsx"));
  assert.ok(search.includes('data-testid="search-results-panel"'));
  assert.ok(search.includes('data-testid="search-results-count"'));
  assert.ok(search.includes('data-testid="search-results-close"'));
});

test("契约：ReaderCanvas 页面/文字层/搜索矩形锚点", () => {
  const source = sourceOf("ReaderCanvas.tsx");
  for (const marker of ['className="pdf-page"', "data-page-number", 'className="pdf-text-layer"', "pdf-page__text-layer-badge", "page-search-rect"]) {
    assert.ok(source.includes(marker), `ReaderCanvas.tsx 应含 ${marker}`);
  }
});

test("契约：StatusBar 状态栏锚点", () => {
  const source = sourceOf("StatusBar.tsx");
  assert.ok(source.includes('data-testid="status-bar"'));
  assert.ok(source.includes('data-testid="status-bar-file"'));
});

/* ─────────────── F3 补钉：主脚本依赖但此前未钉住的语言无关锚点 ───────────────
 * readerSnapshot / appBootProbe 依赖的 CSS 类与 data-testid 此前没有契约：
 * 产品改名而 etv 未跟上时，真机门禁会以「产品失败」误报。钉法是两端都查——
 * 先断言序列化后的页内表达式真的引用该锚点（主脚本侧依赖证据），再断言产品
 * 源码真的提供它（产品侧存在证据）；不复制 SELECTORS 常量自证。
 * 刻意不新增 aria-label 文案钉住：它随语言设置变化，由主脚本改为语言无关
 * 断言的修复线收敛（本测试只钉 CSS 类 / data-testid 稳定锚点）。
 */

test("契约：Welcome 屏空态锚点（语言无关）", () => {
  const source = sourceOf("WelcomeScreen.tsx");
  const snapshot = readerSnapshotExpr();
  assert.ok(
    snapshot.includes('[data-testid="welcome-file-input"]'),
    'readerSnapshot 应查询 [data-testid="welcome-file-input"]（hasWelcomeFileInput 探针）',
  );
  assert.ok(source.includes('data-testid="welcome-file-input"'), 'WelcomeScreen.tsx 应含 welcome-file-input');

  // 空态根类：产品 <main> 实际是 className="welcome"；历史探针写 .welcome-screen
  // 从未命中过（靠 [class*='welcome' i] 兜底），契约钉住后此类死分支会立刻红。
  assert.ok(
    appBootProbeExpr().includes('".welcome'),
    "appBootProbe 空态探针应首选产品真实根类 .welcome",
  );
  assert.ok(
    !appBootProbeExpr().includes(".welcome-screen"),
    "appBootProbe 不应引用产品源码不存在的 .welcome-screen 死类",
  );
  assert.ok(source.includes('className="welcome"'), 'WelcomeScreen.tsx 根元素应含 className="welcome"');
});

test("独立执行阅读区快照不依赖外部闭包", () => {
  const run = new Function("document", "window", `return (${readerSnapshotExpr()});`);
  const main = { getBoundingClientRect: () => ({ x: 192, y: 40, width: 700, height: 632 }) };
  const snap = run({
    querySelector: (selector) => selector === ".reading-workspace__main" ? main : null,
    querySelectorAll: () => [],
  }, { devicePixelRatio: 2 });
  assert.deepEqual(snap.mainRect, { x: 192, y: 40, w: 700, h: 632 });
});

test("正文探针排除缩略图、白纸及透明画布，识别有墨迹的页脚", () => {
  const run = new Function("document", "window", `return (${canvasPixelProbeExpr()});`);
  const probe = (rgba) => run({
    querySelector(selector) {
      assert.equal(selector, ".pdf-page canvas");
      return {
        width: 16, height: 144,
        getBoundingClientRect: () => ({ width: 8 }),
        getContext: () => ({
          getImageData: (_x, y, w, h) => {
            const pixel = y === 128 ? rgba : [255, 255, 255, 255];
            return { data: new Uint8ClampedArray(Array(w * h).fill(pixel).flat()) };
          },
        }),
      };
    },
  }, { devicePixelRatio: 2 });
  assert.equal(probe([255, 255, 255, 255]).inkPixels, 0);
  assert.equal(probe([0, 0, 0, 0]).inkPixels, 0);
  assert.equal(probe([0, 0, 0, 1]).inkPixels, 0);
  assert.equal(probe([0, 0, 0, 255]).inkPixels, 256);
});

test("契约：右栏命中数、唯一搜索框与按钮容器锚点", () => {
  const source = sourceOf("Toolbar.tsx");
  const panel = sourceOf(join("panels", "SearchResultsPanel.tsx"));
  assert.ok(readerSnapshotExpr().includes('input[type="search"]'));
  assert.ok(readerSnapshotExpr().includes("search-results-count"));
  assert.ok(panel.includes('data-testid="search-results-count"'));

  assert.ok(
    appBootProbeExpr().includes('".toolbar button"'),
    "appBootProbe 应统计 .toolbar button（toolbarButtonCount 探针）",
  );
  assert.ok(source.includes('className="toolbar"'), 'Toolbar.tsx 根元素应含 className="toolbar"');
});

test("契约：导航面板缩略图列表锚点（语言无关）", () => {
  const source = sourceOf("ReaderNavigationPanel.tsx");
  assert.ok(
    readerSnapshotExpr().includes('".reader-navigation__thumbnails canvas"'),
    "readerSnapshot 应统计 .reader-navigation__thumbnails canvas（leftThumbCount 探针）",
  );
  assert.ok(
    source.includes('className="reader-navigation__thumbnails"'),
    "ReaderNavigationPanel.tsx 应含 reader-navigation__thumbnails 列表类",
  );
});
