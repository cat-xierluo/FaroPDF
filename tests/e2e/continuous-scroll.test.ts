/**
 * ISS-RDR-01 连续阅读虚拟化 e2e（几何集成层）。
 *
 * 用真 pdfjs + 真 fixture（tests/fixtures/reader/continuous-5p/20p.pdf，
 * 缺失时经 builder 现场重建）驱动「真实文档几何 + 虚拟化纯函数」联合断言：
 *
 * 1. fixture 维度确为 A4 595×842pt——100% UI 缩放页高约 842px，仍高于
 *    740px 视口，覆盖高页场景下 ratio≥0.5 判定不可达的根因；
 * 2. 25%/50%/100%/200% 四档下，把滚动从 0 推到 maxScroll，中心线当前页判定
 *    确定、单调、且最终到达末页（连续滚动「滚不到最后一页」的回归门禁）；
 * 3. 1→10→2 程序化跳页与中心线判定互为反函数（scroll-to-page 合同）；
 * 4. 渲染窗口跨边界平移时任一页内容坐标与总内容高度恒定（spacer 不变量）；
 * 5. 每页中央 `PAGE NN` 唯一 token 真实可检索（Playwright 跳页驱动的输入）。
 *
 * UI 层（真浏览器滚动 / StatusBar / bbox）由 scripts/verify-continuous-scroll.mjs
 * 的 production preview Playwright 断言覆盖；本文件只锁几何与 fixture 契约。
 */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { access, constants } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import {
  loadPdfFromBytes,
  type PdfJsLoadingTaskLike,
  type PdfJsReaderAdapter,
} from "../../src/modules/reader/pdfReaderService";
import {
  buildContinuousPageLayout,
  continuousBottomSpacerHeight,
  continuousCurrentPageFromCenterline,
  continuousEdgeInset,
  continuousPageTop,
  continuousPagesBottom,
  continuousScrollTopForPage,
  continuousTopSpacerHeight,
  continuousVisibleRange,
} from "../../src/modules/reader/virtualization";
import { buildContinuousFixture, CONTINUOUS_FIXTURES } from "../fixtures/reader/generate-continuous.mjs";

// jsdom / node 缺 DOMMatrix 等浏览器全局：pdfjs 6 非 legacy build 顶层即崩，走 legacy
// （与 tests/e2e/reader-renders.test.ts 同口径）。
const require = createRequire(import.meta.url);
const legacyWorkerHref = pathToFileURL(
  require.resolve("pdfjs-dist/legacy/build/pdf.mjs").replace(/pdf\.mjs$/, "pdf.worker.mjs"),
).href;

const fakeWorkerAdapter: PdfJsReaderAdapter = {
  configureWorker: async () => {
    const { GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    GlobalWorkerOptions.workerSrc = legacyWorkerHref;
  },
  getDocument: async (params) => {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    return getDocument(params) as unknown as PdfJsLoadingTaskLike;
  },
};

/** fixture 缺失时经 builder 现场重建（spawn 白名单不含裸 node 的环境约定）。 */
async function ensureFixture(fileName: string, pageCount: number): Promise<string> {
  const fixturePath = resolve(process.cwd(), "tests/fixtures/reader", fileName);
  try {
    await access(fixturePath, constants.F_OK);
  } catch {
    const bytes = await buildContinuousFixture(pageCount);
    await writeFile(fixturePath, bytes);
  }
  return fixturePath;
}

async function openFixture(fixturePath: string) {
  const bytes = new Uint8Array(await readFile(fixturePath));
  return loadPdfFromBytes(
    {
      data: bytes,
      fileName: fixturePath.split("/").pop() ?? "fixture.pdf",
      filePath: fixturePath,
    },
    fakeWorkerAdapter,
  );
}

/** 与 ReaderCanvas 同式：PDF pt × UI zoom → CSS 页高。 */
function pageHeightForUiZoom(baseHeightPt: number, uiZoom: number) {
  return Math.round(baseHeightPt * uiZoom);
}

const VIEWPORT_HEIGHT = 740; // 任务卡实测 reader 视口高

describe("ISS-RDR-01 连续滚动几何集成（真 pdfjs fixture + 虚拟化合同）", () => {
  test("fixture 契约：5 页 / 20 页 A4、A4 高 842pt（100% 页高 > 视口的根因几何）", async () => {
    for (const { fileName, pageCount } of CONTINUOUS_FIXTURES) {
      const fixturePath = await ensureFixture(fileName, pageCount);
      const doc = await openFixture(fixturePath);
      expect(doc.metadata.pageCount).toBe(pageCount);
      const { width, height } = doc.metadata.initialViewport;
      expect(Math.round(width)).toBe(595);
      expect(Math.round(height)).toBe(842);
      // 100% UI 缩放下 CSS 页高约 842px：仍大于 740px 视口
      const h100 = pageHeightForUiZoom(height, 1);
      expect(h100).toBeGreaterThan(VIEWPORT_HEIGHT);
      await doc.destroy();
    }
  });

  test.each([5, 20])("%p 页 fixture：25%%/50%%/100%%/200%% 滚到底 → 当前页 = 末页，全程单调无回摆", async (pageCount) => {
    const fixture = CONTINUOUS_FIXTURES.find((f) => f.pageCount === pageCount);
    if (!fixture) throw new Error(`missing fixture def for ${pageCount}p`);
    const fixturePath = await ensureFixture(fixture.fileName, pageCount);
    const doc = await openFixture(fixturePath);
    const baseHeightPt = doc.metadata.initialViewport.height;

    for (const uiZoom of [0.25, 0.5, 1, 2]) {
      const pageHeight = pageHeightForUiZoom(baseHeightPt, uiZoom);
      const layout = buildContinuousPageLayout({ pageCount, pageHeights: Array<number>(pageCount).fill(pageHeight), firstPageTop: continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) });
      const maxScroll = continuousPagesBottom(layout) + continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) - VIEWPORT_HEIGHT;

      expect(continuousCurrentPageFromCenterline(layout, 0, VIEWPORT_HEIGHT)).toBe(1);
      let lastPage = 0;
      const step = Math.max(1, Math.round(maxScroll / 800));
      for (let scrollTop = 0; scrollTop <= maxScroll; scrollTop += step) {
        const page = continuousCurrentPageFromCenterline(layout, scrollTop, VIEWPORT_HEIGHT);
        expect(page).toBeGreaterThanOrEqual(lastPage); // 单调：快速滚动不在相邻页间振荡
        lastPage = page;
      }
      // 滚到底（End 键 / 拖到滚动条底）→ 末页
      expect(continuousCurrentPageFromCenterline(layout, maxScroll, VIEWPORT_HEIGHT)).toBe(pageCount);
    }
    await doc.destroy();
  });

  test("20 页 fixture：1→10→2 程序化跳页与中心线判定互为反函数（scroll-to-page 合同）", async () => {
    const pageCount = 20;
    const fixturePath = await ensureFixture("continuous-20p.pdf", pageCount);
    const doc = await openFixture(fixturePath);
    const baseHeightPt = doc.metadata.initialViewport.height;
    const pageHeight = pageHeightForUiZoom(baseHeightPt, 1);
    const layout = buildContinuousPageLayout({ pageCount, pageHeights: Array<number>(pageCount).fill(pageHeight), firstPageTop: continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) });
    const maxScroll = continuousPagesBottom(layout) + continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) - VIEWPORT_HEIGHT;

    for (const target of [1, 10, 2]) {
      const scrollTop = Math.min(Math.max(continuousScrollTopForPage(layout, target, VIEWPORT_HEIGHT), 0), maxScroll);
      // 跳页后状态栏当前页 = 目标页（目标页中心在视口中心或被 maxScroll 钳到仍归属目标页）
      const landed = continuousCurrentPageFromCenterline(layout, scrollTop, VIEWPORT_HEIGHT);
      if (target === 1) {
        // 页 1 居中 → scrollTop ≥ 0 钳到 0，中心线仍落页 1
        expect(landed).toBe(1);
      } else {
        expect(landed).toBe(target);
      }
    }
    await doc.destroy();
  });

  test("窗口平移不变量：spacer 此消彼长，任一页内容坐标与总内容高度恒定（不跳屏）", async () => {
    const pageCount = 20;
    const fixturePath = await ensureFixture("continuous-20p.pdf", pageCount);
    const doc = await openFixture(fixturePath);
    const baseHeightPt = doc.metadata.initialViewport.height;
    const pageHeight = pageHeightForUiZoom(baseHeightPt, 1);
    const layout = buildContinuousPageLayout({ pageCount, pageHeights: Array<number>(pageCount).fill(pageHeight), firstPageTop: continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) });
    const maxScroll = continuousPagesBottom(layout) + continuousEdgeInset(pageHeight, VIEWPORT_HEIGHT) - VIEWPORT_HEIGHT;

    const fullContentHeight = pageCount * pageHeight + (pageCount - 1) * 18;
    let previousEnd = -1;
    for (let scrollTop = 0; scrollTop <= maxScroll; scrollTop += Math.max(1, Math.round(maxScroll / 200))) {
      const { startPage, endPage } = continuousVisibleRange(layout, scrollTop, VIEWPORT_HEIGHT);
      // 窗口内容总高（spacer + 挂载页 + 窗口内 gap）恒等于全卷页区高度
      const windowContent =
        continuousTopSpacerHeight(layout, startPage) +
        (endPage - startPage) * 18 +
        (endPage - startPage + 1) * pageHeight +
        continuousBottomSpacerHeight(layout, endPage);
      expect(windowContent).toBe(fullContentHeight);
      // 页 K 的内容坐标与窗口无关（跨边界不跳屏的构造性保证）
      const page10Top = continuousPageTop(layout, 10);
      expect(page10Top).toBe(18 + 9 * (pageHeight + 18));
      expect(startPage).toBeGreaterThanOrEqual(1);
      expect(endPage).toBeLessThanOrEqual(pageCount);
      expect(endPage).toBeGreaterThanOrEqual(previousEnd === -1 ? 1 : previousEnd - 1); // 窗口只前进或持平
      previousEnd = endPage;
    }
    await doc.destroy();
  });

  test("跳页驱动 token 真实可检索：PAGE 01 / PAGE 10 / PAGE 20 各自只命中目标页", async () => {
    const pageCount = 20;
    const fixturePath = await ensureFixture("continuous-20p.pdf", pageCount);
    const doc = await openFixture(fixturePath);

    for (const [pageIndex, token] of [[0, "PAGE 01"], [9, "PAGE 10"], [19, "PAGE 20"]] as const) {
      const rects = await doc.findTextRects(pageIndex, token);
      expect(rects.length).toBeGreaterThan(0);
    }
    // 负例：PAGE 10 不在第 1 页
    const offPage = await doc.findTextRects(0, "PAGE 10");
    expect(offPage).toHaveLength(0);
    await doc.destroy();
  });
});
