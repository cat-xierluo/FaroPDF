import type { PdfViewMode } from "../../shared/pdf/types";

export interface ReaderRenderRangeInput {
  pageCount: number;
  currentPage: number;
  viewMode: PdfViewMode;
  overscanPages?: number;
}

export interface ReaderRenderRange {
  startPage: number;
  endPage: number;
  pageNumbers: number[];
}

const DEFAULT_OVERSCAN_PAGES = 2;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function calculateReaderRenderRange({
  pageCount,
  currentPage,
  viewMode,
  overscanPages = DEFAULT_OVERSCAN_PAGES,
}: ReaderRenderRangeInput): ReaderRenderRange {
  if (pageCount <= 0) {
    return { startPage: 0, endPage: 0, pageNumbers: [] };
  }

  const page = clamp(Math.trunc(currentPage), 1, pageCount);
  const overscan = Math.max(0, Math.trunc(overscanPages));
  const visiblePageCount = viewMode === "double" ? 2 : 1;
  const visibleEndPage = clamp(page + visiblePageCount - 1, 1, pageCount);
  const startPage = clamp(page - overscan, 1, pageCount);
  const endPage = clamp(visibleEndPage + overscan, 1, pageCount);
  const pageNumbers = Array.from({ length: endPage - startPage + 1 }, (_, index) => startPage + index);

  return { startPage, endPage, pageNumbers };
}

/* ────────────────────────────────────────────────────────────────────────────
 * ISS-RDR-01 连续阅读虚拟化几何（纯函数）；ISS-RDR-02 泛化为逐页高度
 *
 * 布局模型（continuous / fit-width 共用；scroll-to-page 合同语义不变）：
 * - 每页高度 H_i（RDR-02 起逐页真实比例，来自 viewport registry；此前全卷
 *   同高 H，由 pageViewports[0] 推出）；
 * - 相邻页垂直间距 G：DOM 上由「每页 marginTop=G + viewport flex gap=0」实现，
 *   首页也不例外（firstPageTop 已含首页自身的 marginTop）；
 * - 内容坐标系（scroll container 的内容空间）里第 i 页（1-based）顶部：
 *     top(i) = firstPageTop + Σ_{k<i}(H_k + G)        （prefix sum，O(1) 查询）
 * - 渲染窗口 [s, e] 只挂载窗口内页 + 上下 spacer 保留全卷滚动空间：
 *     topSpacerHeight    = Σ_{k<s}(H_k+G)             （s=1 时为 0）
 *     bottomSpacerHeight = Σ_{k>e}(H_k+G)             （e=N 时为 0）
 *   两式保证窗口平移时任一页的内容坐标恒定、总内容高度恒定（scrollbar 不跳）。
 *
 * 当前页判定：视口中心线 y_c = scrollTop + viewportHeight/2，落在哪个页的
 * 左闭右开区间 [top(i), top(i)+H_i+G)（gap 归属前页）即当前页；越界 clamp 到
 * [1, N]。与程序化跳页的中心对齐互为反函数，结构上防振荡。
 * ──────────────────────────────────────────────────────────────────────────── */

/** 连续滚动模式页间距（px）。与 ReaderCanvas continuous 分支的 marginTop 一致。 */
export const READER_CONTINUOUS_PAGE_GAP = 18;

/** 缩小后仍需让首尾页的中心可达。返回距离窗口边缘的总留白，包含常规页间距。 */
export function continuousEdgeInset(pageHeight: number, viewportHeight: number): number {
  return Math.max(READER_CONTINUOUS_PAGE_GAP, Math.ceil((viewportHeight - pageHeight) / 2));
}

/** 连续滚动模式渲染窗口 overscan（窗口 = 可见页 ± overscan）。 */
export const READER_CONTINUOUS_OVERSCAN_PAGES = 2;

export interface ContinuousPageLayout {
  /** 总页数 N */
  pageCount: number;
  /** 每页高度 H_i（px，已含 border 的 border-box 高；RDR-02 起逐页） */
  pageHeights: number[];
  /** 页间距 G（px） */
  pageGap: number;
  /** 第 1 页顶部在滚动容器内容空间中的坐标（含容器 padding / banner / 首页 marginTop） */
  firstPageTop: number;
  /** 派生前缀和：pageTops[i] = 第 i+1 页顶部（O(1) 查询；由 buildContinuousPageLayout 计算） */
  readonly pageTops: number[];
}

export interface ContinuousScrollMeasurement {
  layout: ContinuousPageLayout;
  scrollTop: number;
  viewportHeight: number;
}

/** 把 pageHeights 归一为恰好 pageCount 个正数：缺失/非法项沿用前一有效高度（无则 0）。 */
function normalizePageHeights(pageHeights: readonly number[], pageCount: number): number[] {
  const heights = new Array<number>(pageCount);
  let lastValid = 0;
  for (let index = 0; index < pageCount; index += 1) {
    const value = pageHeights[index];
    if (Number.isFinite(value) && value > 0) {
      lastValid = value;
    }
    heights[index] = lastValid;
  }
  return heights;
}

export function buildContinuousPageLayout({
  pageCount,
  pageHeights,
  pageGap = READER_CONTINUOUS_PAGE_GAP,
  firstPageTop,
}: {
  pageCount: number;
  pageHeights: readonly number[];
  pageGap?: number;
  firstPageTop: number;
}): ContinuousPageLayout {
  const count = Math.max(0, Math.trunc(pageCount));
  const heights = normalizePageHeights(pageHeights, count);
  const tops = new Array<number>(count);
  let cursor = firstPageTop;
  for (let index = 0; index < count; index += 1) {
    tops[index] = cursor;
    cursor += heights[index] + pageGap;
  }
  return { pageCount: count, pageHeights: heights, pageGap, firstPageTop, pageTops: tops };
}

/** 第 page 页（1-based）之前的累计内容高度（含各自页尾 gap）= top(page) − firstPageTop。 */
export function continuousPagesAbove(layout: ContinuousPageLayout, page: number): number {
  if (layout.pageCount <= 0) {
    return 0;
  }
  const index = clamp(Math.trunc(page), 1, layout.pageCount) - 1;
  return layout.pageTops[index] - layout.firstPageTop;
}

/** 第 page 页（1-based）顶部的内容坐标；page 越界时按边界钳制。 */
export function continuousPageTop(layout: ContinuousPageLayout, page: number): number {
  if (layout.pageCount <= 0) {
    return layout.firstPageTop;
  }
  const index = clamp(Math.trunc(page), 1, layout.pageCount) - 1;
  return layout.pageTops[index];
}

/** 第 page 页的高度（px）；越界钳制。空文档 → 0。 */
export function continuousPageHeight(layout: ContinuousPageLayout, page: number): number {
  if (layout.pageCount <= 0) {
    return 0;
  }
  const index = clamp(Math.trunc(page), 1, layout.pageCount) - 1;
  return layout.pageHeights[index];
}

/** 最后一页底部的内容坐标（页区总高；footer 在其后 G 处开始）。空文档返回 firstPageTop。 */
export function continuousPagesBottom(layout: ContinuousPageLayout): number {
  if (layout.pageCount <= 0) {
    return layout.firstPageTop;
  }
  return layout.pageTops[layout.pageCount - 1] + layout.pageHeights[layout.pageCount - 1];
}

/** 顶部 spacer 高度：承载窗口首页之前的全部未挂载页。 */
export function continuousTopSpacerHeight(layout: ContinuousPageLayout, startPage: number): number {
  return continuousPagesAbove(layout, startPage);
}

/** 底部 spacer 高度：承载窗口末页之后的全部未挂载页。 */
export function continuousBottomSpacerHeight(layout: ContinuousPageLayout, endPage: number): number {
  if (layout.pageCount <= 0) {
    return 0;
  }
  const index = clamp(Math.trunc(endPage), 1, layout.pageCount) - 1;
  const windowBottom = layout.pageTops[index] + layout.pageHeights[index];
  return Math.max(0, continuousPagesBottom(layout) - windowBottom);
}

/**
 * 内容坐标 y 落在哪一页（gap 归属前页；二分前缀和）；
 * y < firstPageTop → 1；y ≥ 末页底部 → pageCount；空文档 → 0。
 */
export function continuousPageAtOffset(layout: ContinuousPageLayout, y: number): number {
  if (layout.pageCount <= 0) {
    return 0;
  }
  if (y < layout.firstPageTop) {
    return 1;
  }
  // 二分找最后一个 top(i) ≤ y 的页（gap 归前页：[top(i), top(i)+H_i+G) 属页 i）
  let low = 0;
  let high = layout.pageCount - 1;
  let found = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (layout.pageTops[mid] <= y) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found + 1;
}

/** 视口中心线规则：任意缩放下与页高无关的当前页判定。空文档 → 0。 */
export function continuousCurrentPageFromCenterline(
  layout: ContinuousPageLayout,
  scrollTop: number,
  viewportHeight: number,
): number {
  return continuousPageAtOffset(layout, scrollTop + viewportHeight / 2);
}

/**
 * 程序化跳页目标 scrollTop：把第 page 页中心对到视口中心。
 * 与 continuousCurrentPageFromCenterline 互为反函数（未触 maxScroll 钳制时）。
 */
export function continuousScrollTopForPage(
  layout: ContinuousPageLayout,
  page: number,
  viewportHeight: number,
): number {
  if (layout.pageCount <= 0) {
    return 0;
  }
  const index = clamp(Math.trunc(page), 1, layout.pageCount) - 1;
  return layout.pageTops[index] + layout.pageHeights[index] / 2 - viewportHeight / 2;
}

/**
 * 渲染窗口：与 [scrollTop, scrollTop + viewportHeight] 相交的页 ± overscanPages。
 * 与 currentPage 状态解耦，直接由滚动位置推导，滚动到哪里窗口跟到哪里。
 */
export function continuousVisibleRange(
  layout: ContinuousPageLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPages = READER_CONTINUOUS_OVERSCAN_PAGES,
): { startPage: number; endPage: number } {
  if (layout.pageCount <= 0) {
    return { startPage: 0, endPage: 0 };
  }
  const overscan = Math.max(0, Math.trunc(overscanPages));
  const firstVisible = continuousPageAtOffset(layout, scrollTop);
  const lastVisible = continuousPageAtOffset(layout, scrollTop + Math.max(viewportHeight - 1, 0));
  const startPage = clamp(firstVisible - overscan, 1, layout.pageCount);
  const endPage = clamp(lastVisible + overscan, 1, layout.pageCount);
  return { startPage, endPage: Math.max(endPage, startPage) };
}
