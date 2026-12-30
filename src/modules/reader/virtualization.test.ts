import { describe, expect, test } from "vitest";
import {
  buildContinuousPageLayout,
  calculateReaderRenderRange,
  continuousBottomSpacerHeight,
  continuousCurrentPageFromCenterline,
  continuousPageAtOffset,
  continuousPageHeight,
  continuousPageTop,
  continuousPagesAbove,
  continuousPagesBottom,
  continuousScrollTopForPage,
  continuousTopSpacerHeight,
  continuousVisibleRange,
} from "./virtualization";

describe("calculateReaderRenderRange", () => {
  test("keeps continuous reading to the current page and nearby pages", () => {
    expect(
      calculateReaderRenderRange({
        pageCount: 300,
        currentPage: 40,
        viewMode: "continuous",
        overscanPages: 2,
      }),
    ).toEqual({
      startPage: 38,
      endPage: 42,
      pageNumbers: [38, 39, 40, 41, 42],
    });
  });

  test("clamps the range at document boundaries", () => {
    expect(
      calculateReaderRenderRange({
        pageCount: 3,
        currentPage: 1,
        viewMode: "single",
        overscanPages: 5,
      }),
    ).toEqual({
      startPage: 1,
      endPage: 3,
      pageNumbers: [1, 2, 3],
    });
  });

  test("includes the second page in a double-page spread before overscan", () => {
    expect(
      calculateReaderRenderRange({
        pageCount: 50,
        currentPage: 9,
        viewMode: "double",
        overscanPages: 1,
      }),
    ).toEqual({
      startPage: 8,
      endPage: 11,
      pageNumbers: [8, 9, 10, 11],
    });
  });

  test("returns an empty range for an unopened document", () => {
    expect(
      calculateReaderRenderRange({
        pageCount: 0,
        currentPage: 1,
        viewMode: "continuous",
        overscanPages: 2,
      }),
    ).toEqual({
      startPage: 0,
      endPage: 0,
      pageNumbers: [],
    });
  });
});

/* ───────────── ISS-RDR-01 连续阅读虚拟化几何（ISS-RDR-02 泛化逐页高度） ───────────── */

// 与任务卡实测口径一致的几何参数：A4 842pt × 1.728 固定倍率 × zoom 档位，
// 视口高 740px，firstPageTop = 容器 padding-top 10 + 页 marginTop 18 = 28。
function makeUniformLayout(pageCount: number, pageHeight: number, firstPageTop = 28) {
  return buildContinuousPageLayout({
    pageCount,
    pageHeights: Array<number>(pageCount).fill(pageHeight),
    pageGap: 18,
    firstPageTop,
  });
}

describe("continuousPageTop / pagesAbove / pagesBottom（等高卷回退 = RDR-01 语义）", () => {
  test("等差数列：top(i) = firstPageTop + (i-1)·(H+G)", () => {
    const layout = makeUniformLayout(20, 1455);
    expect(continuousPageTop(layout, 1)).toBe(28);
    expect(continuousPageTop(layout, 2)).toBe(28 + 1473);
    expect(continuousPageTop(layout, 20)).toBe(28 + 19 * 1473);
    expect(continuousPagesAbove(layout, 6)).toBe(5 * 1473);
    expect(continuousPagesBottom(layout)).toBe(28 + 19 * 1473 + 1455);
  });

  test("page 越界钳制到 [1, N]", () => {
    const layout = makeUniformLayout(5, 100);
    expect(continuousPageTop(layout, 0)).toBe(continuousPageTop(layout, 1));
    expect(continuousPageTop(layout, 99)).toBe(continuousPageTop(layout, 5));
    expect(continuousPageHeight(layout, 99)).toBe(100);
  });

  test("空文档 pagesBottom 退化为 firstPageTop，height=0", () => {
    const layout = makeUniformLayout(0, 100);
    expect(continuousPagesBottom(layout)).toBe(28);
    expect(continuousPageHeight(layout, 1)).toBe(0);
  });
});

describe("混合页高（ISS-RDR-02 逐页真实尺寸）", () => {
  // mixed-sizes.pdf 的渲染形态：A4P/A4L/Letter/A3P 高度交错（zoom=1、1.728 倍率）
  const mixedHeights = [1455, 1028, 1369, 2057, 1028, 1455];
  const layout = buildContinuousPageLayout({ pageCount: 6, pageHeights: mixedHeights, pageGap: 18, firstPageTop: 28 });

  test("top(i) = 前缀和：Σ_{k<i}(H_k+G)", () => {
    expect(continuousPageTop(layout, 1)).toBe(28);
    expect(continuousPageTop(layout, 2)).toBe(28 + 1455 + 18);
    expect(continuousPageTop(layout, 3)).toBe(28 + (1455 + 18) + (1028 + 18));
    expect(continuousPageTop(layout, 6)).toBe(
      28 + (1455 + 1028 + 1369 + 2057 + 1028) + 5 * 18,
    );
    expect(continuousPageHeight(layout, 4)).toBe(2057);
    expect(continuousPagesBottom(layout)).toBe(continuousPageTop(layout, 6) + 1455);
  });

  test("pageHeights 不足时以后一有效高度补齐（registry 未就绪降级）", () => {
    const padded = buildContinuousPageLayout({ pageCount: 4, pageHeights: [100], pageGap: 0, firstPageTop: 0 });
    expect(padded.pageHeights).toEqual([100, 100, 100, 100]);
    const zeroStart = buildContinuousPageLayout({ pageCount: 2, pageHeights: [], pageGap: 0, firstPageTop: 5 });
    expect(zeroStart.pageHeights).toEqual([0, 0]);
    expect(continuousPagesBottom(zeroStart)).toBe(5);
  });

  test("spacer = 窗口外逐页累计（此消彼长，总高恒定）", () => {
    const totalWindowed = (startPage: number, endPage: number) =>
      continuousTopSpacerHeight(layout, startPage) +
      mixedHeights.slice(startPage - 1, endPage).reduce((sum, height) => sum + height, 0) +
      (endPage - startPage) * 18 +
      continuousBottomSpacerHeight(layout, endPage);
    const fullHeight = mixedHeights.reduce((sum, height) => sum + height, 0) + 5 * 18;
    for (const [s, e] of [[1, 3], [2, 5], [4, 6], [6, 6]] as const) {
      expect(totalWindowed(s, e)).toBe(fullHeight);
    }
    expect(continuousTopSpacerHeight(layout, 1)).toBe(0);
    expect(continuousBottomSpacerHeight(layout, 6)).toBe(0);
  });

  test("atOffset 二分：gap 归前页 + 两端 clamp", () => {
    // 页 1 区间 [28, 28+1455+18)；页 2 顶 = 28+1473
    expect(continuousPageAtOffset(layout, 28)).toBe(1);
    expect(continuousPageAtOffset(layout, 28 + 1455 + 17.9)).toBe(1);
    expect(continuousPageAtOffset(layout, 28 + 1473)).toBe(2);
    expect(continuousPageAtOffset(layout, -50)).toBe(1);
    expect(continuousPageAtOffset(layout, continuousPagesBottom(layout) + 500)).toBe(6);
  });

  test("跳页中心对齐与中心线判定互为反函数（混合高度）", () => {
    const viewportHeight = 740;
    for (const page of [1, 2, 3, 4, 5, 6]) {
      const scrollTop = continuousScrollTopForPage(layout, page, viewportHeight);
      expect(scrollTop).toBe(continuousPageTop(layout, page) + mixedHeights[page - 1] / 2 - viewportHeight / 2);
      if (page < 6) {
        // 末页前不触底（末页目标由调用方钳制到 maxScroll）
        expect(continuousCurrentPageFromCenterline(layout, scrollTop, viewportHeight)).toBe(page);
      }
    }
  });
});

describe("spacer 高度（等高卷）", () => {
  test("topSpacer = (s-1)·pitch，s=1 时为 0；bottomSpacer = (N-e)·pitch，e=N 时为 0", () => {
    const layout = makeUniformLayout(20, 100);
    expect(continuousTopSpacerHeight(layout, 1)).toBe(0);
    expect(continuousTopSpacerHeight(layout, 6)).toBe(5 * 118);
    expect(continuousBottomSpacerHeight(layout, 20)).toBe(0);
    expect(continuousBottomSpacerHeight(layout, 11)).toBe(9 * 118);
  });

  test("窗口平移不变量：任一页内容坐标与总内容高度恒定", () => {
    const layout = makeUniformLayout(20, 100);
    const top = (page: number) => continuousPageTop(layout, page);
    // 窗口 [1,5] 与窗口 [6,10]：页 6 的坐标都应等于同一常量
    // （窗口 [1,5] 时页 6 的“未来位置”= pagesBottom(5) + gap）
    const page6Top = top(6);
    // 窗口 [s,e] 的内容总占用 = topSpacer + (e-s+1)·H + 窗口内 gap + bottomSpacer
    for (const [s, e] of [[1, 5], [6, 10], [16, 20], [3, 7]] as const) {
      const height =
        continuousTopSpacerHeight(layout, s) + (e - s) * 18 + (e - s + 1) * 100 + continuousBottomSpacerHeight(layout, e);
      const fullHeight = 20 * 100 + 19 * 18;
      expect(height).toBe(fullHeight);
    }
    expect(page6Top).toBe(28 + 5 * 118);
  });
});

describe("continuousPageAtOffset（gap 归属前页）", () => {
  const layout = makeUniformLayout(10, 100); // pitch 118, top(1)=28

  test("y 落在页 i 的 [top, top+H+G) 内 → i（含页尾 gap）", () => {
    expect(continuousPageAtOffset(layout, 28)).toBe(1);
    expect(continuousPageAtOffset(layout, 28 + 99)).toBe(1);
    expect(continuousPageAtOffset(layout, 28 + 100)).toBe(1); // gap 区间归前页
    expect(continuousPageAtOffset(layout, 28 + 117.9)).toBe(1);
    expect(continuousPageAtOffset(layout, 28 + 118)).toBe(2);
  });

  test("两端 clamp：firstPageTop 之前 → 1；末页底之后（footer 区）→ N", () => {
    expect(continuousPageAtOffset(layout, -50)).toBe(1);
    expect(continuousPageAtOffset(layout, 0)).toBe(1);
    const bottom = continuousPagesBottom(layout);
    expect(continuousPageAtOffset(layout, bottom)).toBe(10);
    expect(continuousPageAtOffset(layout, bottom + 500)).toBe(10);
  });

  test("空文档 → 0", () => {
    expect(continuousPageAtOffset(makeUniformLayout(0, 100), 100)).toBe(0);
  });
});

describe("continuousCurrentPageFromCenterline（任意缩放确定性）", () => {
  // §3.1 三档实测几何：H = round(842 × zoom × 1.728)，V = 740
  const cases = [
    { label: "50%", pageHeight: 727 },
    { label: "100%", pageHeight: 1455 },
    { label: "200%", pageHeight: 2910 },
  ] as const;

  test.each(cases)("zoom $label（H=$pageHeight）：全滚动域扫描确定、单调、可达末页", ({ pageHeight }) => {
    const viewportHeight = 740;
    const layout = makeUniformLayout(5, pageHeight);
    const maxScroll = continuousPagesBottom(layout) + 18 + 120 + 28 - viewportHeight;
    let lastPage = 0;
    for (let scrollTop = 0; scrollTop <= maxScroll; scrollTop += Math.max(1, Math.round(maxScroll / 500))) {
      const page = continuousCurrentPageFromCenterline(layout, scrollTop, viewportHeight);
      expect(Number.isFinite(page)).toBe(true);
      expect(page).toBeGreaterThanOrEqual(1);
      expect(page).toBeLessThanOrEqual(5);
      expect(page).toBeGreaterThanOrEqual(lastPage); // 单调不回摆
      lastPage = page;
    }
    // 滚到底 → 第 5 页
    expect(continuousCurrentPageFromCenterline(layout, maxScroll, viewportHeight)).toBe(5);
  });

  test("中心线落在 gap 区间时归前页（无抖动边界）", () => {
    const layout = makeUniformLayout(3, 100);
    // 页 1 底部 + 5px（gap 内）→ 仍是页 1
    expect(continuousCurrentPageFromCenterline(layout, 28 + 100 + 5 - 50, 100)).toBe(1);
    // 页 2 顶部刚过 → 页 2
    expect(continuousCurrentPageFromCenterline(layout, 28 + 118 - 50, 100)).toBe(2);
  });
});

describe("continuousScrollTopForPage（跳页合同）", () => {
  test("center 对齐与中心线判定互为反函数（未触底时）", () => {
    const layout = makeUniformLayout(20, 1455);
    const viewportHeight = 740;
    for (const page of [1, 2, 10, 15, 18]) {
      const scrollTop = continuousScrollTopForPage(layout, page, viewportHeight);
      expect(scrollTop).toBeGreaterThanOrEqual(0);
      expect(continuousCurrentPageFromCenterline(layout, scrollTop, viewportHeight)).toBe(page);
    }
  });

  test("页 1 目标 = top(1)+H/2−V/2（≥0，页 1 居中）；末页目标 > 0 由调用方钳制到 maxScroll", () => {
    const layout = makeUniformLayout(20, 1455);
    expect(continuousScrollTopForPage(layout, 1, 740)).toBe(28 + 1455 / 2 - 740 / 2);
    expect(continuousScrollTopForPage(layout, 20, 740)).toBeGreaterThan(0);
  });

  test("空文档 → 0", () => {
    expect(continuousScrollTopForPage(makeUniformLayout(0, 100), 1, 740)).toBeLessThanOrEqual(0);
  });
});

describe("continuousVisibleRange（滚动驱动窗口）", () => {
  const layout = makeUniformLayout(20, 1455);
  const viewportHeight = 740;

  test("窗口 = 可见页 ± overscan，边界钳制", () => {
    // scrollTop=0：可见 [1..1]（中心线页 1，首屏只见页 1 上半）→ 窗口 [1, 3]
    expect(continuousVisibleRange(layout, 0, viewportHeight)).toEqual({ startPage: 1, endPage: 3 });
    // 页 5 顶部（28 + 4·1473 = 5920）：可见页 5（部分 4）→ 窗口 [3, 7]
    expect(continuousVisibleRange(layout, 5920, viewportHeight)).toEqual({ startPage: 3, endPage: 7 });
    // 很大的 scrollTop（footer 区）→ 钳到末页窗口
    const bottom = continuousPagesBottom(layout) + 500;
    expect(continuousVisibleRange(layout, bottom, viewportHeight)).toEqual({ startPage: 18, endPage: 20 });
  });

  test("混合页高下窗口跟随滚动推导", () => {
    const mixed = buildContinuousPageLayout({
      pageCount: 6,
      pageHeights: [1455, 1028, 1369, 2057, 1028, 1455],
      pageGap: 18,
      firstPageTop: 28,
    });
    // 滚到页 4 中心：窗口以中心线页 ±2 钳制到 [2, 6]
    const scrollTop = continuousScrollTopForPage(mixed, 4, 740);
    expect(continuousVisibleRange(mixed, scrollTop, 740)).toEqual({ startPage: 2, endPage: 6 });
  });

  test("空文档 → 空 window", () => {
    expect(continuousVisibleRange(makeUniformLayout(0, 100), 0, 740)).toEqual({ startPage: 0, endPage: 0 });
  });
});
