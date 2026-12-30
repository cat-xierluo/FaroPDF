import { buildSearchTextLayout } from "../../shared/pdf/text";
import type { PdfPageText } from "../../shared/pdf/text";
import type { TextLayerStatus } from "../../shared/pdf/types";

export type TextSearchStatus = "idle" | "indexing" | "ready" | "empty" | "needs-ocr" | "error";
export type SearchOcrHintReason = "missing-text-layer" | "partial-text-layer" | "poor-text-layer";

export interface TextSearchHit {
  id: string;
  pageIndex: number;
  pageNumber: number;
  matchIndex: number;
  range: {
    start: number;
    end: number;
  };
  matchText: string;
  snippet: string;
}

export interface TextSearchHighlight {
  id: string;
  matchText: string;
  range: TextSearchHit["range"];
  active: boolean;
}

export interface SearchOcrHint {
  visible: boolean;
  reason: SearchOcrHintReason;
  message: string;
  actionLabel: string;
}

export interface TextSearchState {
  query: string;
  normalizedQuery: string;
  status: TextSearchStatus;
  hits: TextSearchHit[];
  activeHitId?: string;
  activeHit?: TextSearchHit;
  /** 仅显式选中时生成。相同命中的再次点击也是一次新定位。 */
  navigationRequest?: { hitId: string; originPage?: number };
  indexedPageIndexes: number[];
  pendingPageCount: number;
  textLayerStatus: TextLayerStatus;
  ocrHint: SearchOcrHint | null;
  errorMessage?: string;
}

export interface TextSearchPageSource {
  pageCount: number;
  readPageText: (pageIndex: number) => Promise<PdfPageText>;
}

export interface TextSearchBatchOptions {
  batchSize?: number;
  startPageIndex?: number;
}

export interface TextSearchSession {
  getState: () => TextSearchState;
  search: (query: string, options?: TextSearchBatchOptions) => Promise<TextSearchState>;
  indexNextBatch: (options?: Pick<TextSearchBatchOptions, "batchSize">) => Promise<TextSearchState>;
  selectNextHit: (originPage?: number) => TextSearchState;
  selectPreviousHit: (originPage?: number) => TextSearchState;
  selectHit: (hitId: string, originPage?: number) => TextSearchState;
  stopIndexing: () => TextSearchState;
  reset: () => TextSearchState;
}

const DEFAULT_BATCH_SIZE = 8;
const SNIPPET_RADIUS = 18;

export function createTextSearchSession(source: TextSearchPageSource): TextSearchSession {
  // 索引和未消费的读取按文档复用，匹配结果只缓存当前关键词。
  const indexedPages = new Map<number, PdfPageText>();
  const unindexedReads = new Map<number, Promise<PdfPageText>>();
  const hitsByPage = new Map<number, TextSearchHit[]>();
  let state = createIdleSearchState(source.pageCount);
  let generation = 0;
  let queue: number[] = [];
  let cursor = 0;

  function updateState(nextState: TextSearchState) {
    state = nextState;
    return state;
  }

  function reset() {
    generation += 1;
    queue = [];
    cursor = 0;
    hitsByPage.clear();
    return updateState(createIdleSearchState(source.pageCount));
  }

  function buildState(): TextSearchState {
    const { query, normalizedQuery } = state;
    const pages = Array.from(indexedPages.values()).sort((a, b) => a.pageIndex - b.pageIndex);
    const hits = pages.flatMap((page) => {
      let matches = hitsByPage.get(page.pageIndex);
      if (!matches) {
        matches = findPageHits(page, normalizedQuery);
        hitsByPage.set(page.pageIndex, matches);
      }
      return matches;
    });
    const activeHit = hits.find((hit) => hit.id === state.activeHitId) ?? hits[0];
    const pendingPageCount = source.pageCount - indexedPages.size;
    const textLayerStatus = summarizeTextLayerStatus(pages, source.pageCount);
    // 未读完、读取失败都不能推断为扫描件。已确认的混合卷仍须展示文字页命中。
    const ocrHint = pendingPageCount === 0 ? buildSearchOcrHint(textLayerStatus) : null;
    const status = resolveSearchStatus(cursor < queue.length, pendingPageCount, hits, ocrHint);
    return {
      query, normalizedQuery, status, hits,
      activeHitId: activeHit?.id,
      activeHit,
      navigationRequest: state.navigationRequest,
      indexedPageIndexes: pages.map((page) => page.pageIndex),
      pendingPageCount,
      textLayerStatus,
      ocrHint,
      ...(status === "error" ? { errorMessage: `有 ${pendingPageCount} 页文字读取失败，搜索结果可能不完整。` } : {}),
    };
  }

  function prepareQueue(startPageIndex = 0) {
    const first = Number.isFinite(startPageIndex) ? Math.trunc(startPageIndex) : 0;
    const start = Math.min(Math.max(first, 0), Math.max(source.pageCount - 1, 0));
    queue = [];
    cursor = 0;
    for (let offset = 0; offset < source.pageCount; offset += 1) {
      const index = (start + offset) % source.pageCount;
      if (!indexedPages.has(index)) queue.push(index);
    }
  }

  function readPage(index: number) {
    const pending = unindexedReads.get(index);
    if (pending) return pending;
    const read = source.readPageText(index);
    unindexedReads.set(index, read);
    return read;
  }

  async function runBatch(batchSize = DEFAULT_BATCH_SIZE): Promise<TextSearchState> {
    const request = ++generation;
    const size = Number.isFinite(batchSize) ? Math.max(Math.trunc(batchSize), 1) : DEFAULT_BATCH_SIZE;
    const end = Math.min(queue.length, cursor + size);
    state = { ...state, status: "indexing", errorMessage: undefined };
    while (cursor < end) {
      const index = queue[cursor];
      let page: PdfPageText | undefined;
      try {
        page = await readPage(index);
      } catch {
        // 失败页留在索引之外，本轮先查其他页，重试时重新排队。
      }
      const usablePage = page?.status === "unknown" ? undefined : page;
      // 暂停或换词后才读完的成功页，留给下一次消费，不发布旧结果。
      if (!usablePage || request === generation) unindexedReads.delete(index);
      if (request !== generation) return state;
      if (usablePage) indexedPages.set(index, usablePage);
      cursor += 1;
    }
    return updateState(buildState());
  }

  function activate(hit: TextSearchHit | undefined, originPage?: number) {
    if (!hit) return state;
    return updateState({
      ...state,
      activeHit: hit,
      activeHitId: hit.id,
      navigationRequest: { hitId: hit.id, originPage },
    });
  }

  return {
    getState: () => state,
    search: async (query, options = {}) => {
      const normalizedQuery = normalizeSearchQuery(query);
      if (!normalizedQuery) return reset();
      if (state.normalizedQuery !== normalizedQuery) {
        hitsByPage.clear();
        state = createIdleSearchState(source.pageCount);
      }
      state = { ...state, query, normalizedQuery };
      prepareQueue(options.startPageIndex);
      return runBatch(options.batchSize);
    },
    indexNextBatch: async (options = {}) => {
      if (!state.normalizedQuery || state.pendingPageCount === 0) return state;
      if (state.status === "error") prepareQueue();
      return runBatch(options.batchSize);
    },
    stopIndexing: () => {
      if (state.status !== "indexing") return state;
      generation += 1;
      return updateState({ ...buildState(), status: "ready" });
    },
    selectNextHit: (originPage) => activate(relativeHit(state, 1), originPage),
    selectPreviousHit: (originPage) => activate(relativeHit(state, -1), originPage),
    selectHit: (hitId, originPage) => activate(state.hits.find((hit) => hit.id === hitId), originPage),
    reset,
  };
}

export function normalizeSearchQuery(query: string) {
  return query.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export function summarizeTextLayerStatus(pages: PdfPageText[], expectedPageCount: number): TextLayerStatus {
  if (pages.length === 0) {
    return "unknown";
  }

  const availablePages = pages.filter((page) => page.status === "available" && page.charCount > 0).length;
  const missingPages = pages.filter((page) => page.status === "missing").length;
  const poorPages = pages.filter((page) => page.status === "poor" || (page.status === "available" && page.charCount === 0)).length;
  const indexedPageCount = pages.length;

  if (availablePages === 0 && missingPages > 0 && missingPages + poorPages === indexedPageCount) {
    return "missing";
  }

  if (availablePages === 0 && poorPages === indexedPageCount) {
    return "poor";
  }

  if (availablePages > 0 && availablePages < expectedPageCount) {
    return "partial";
  }

  if (availablePages === expectedPageCount) {
    return "available";
  }

  return missingPages > 0 || poorPages > 0 ? "partial" : "unknown";
}

export function buildSearchOcrHint(textLayerStatus: TextLayerStatus): SearchOcrHint | null {
  if (textLayerStatus === "missing") {
    return {
      visible: true,
      reason: "missing-text-layer",
      message: "当前 PDF 缺少可搜索文字层，建议先进行 OCR 后再搜索。",
      actionLabel: "转到 OCR",
    };
  }

  if (textLayerStatus === "poor") {
    return {
      visible: true,
      reason: "poor-text-layer",
      message: "当前 PDF 文字层质量较差，搜索可能不完整，建议进行 OCR 质量检查。",
      actionLabel: "查看 OCR",
    };
  }

  if (textLayerStatus === "partial") {
    return {
      visible: true,
      reason: "partial-text-layer",
      message: "部分页面缺少可搜索文字层，未命中的扫描页可能需要 OCR。",
      actionLabel: "查看 OCR",
    };
  }

  return null;
}

export function getSearchHighlightsForPage(state: TextSearchState, pageIndex: number): TextSearchHighlight[] {
  return state.hits
    .filter((hit) => hit.pageIndex === pageIndex)
    .map((hit) => ({
      id: hit.id,
      matchText: hit.matchText,
      range: hit.range,
      active: hit.id === state.activeHitId,
    }));
}

export function createIdleSearchState(pageCount: number): TextSearchState {
  return {
    query: "",
    normalizedQuery: "",
    status: "idle",
    hits: [],
    indexedPageIndexes: [],
    pendingPageCount: pageCount,
    textLayerStatus: "unknown",
    ocrHint: null,
  };
}

function findPageHits({ text, pageIndex }: PdfPageText, normalizedQuery: string): TextSearchHit[] {
  const hits: TextSearchHit[] = [];
  const normalizedText = text.toLocaleLowerCase();
  let fromIndex = 0;
  while (fromIndex < normalizedText.length) {
    const start = normalizedText.indexOf(normalizedQuery, fromIndex);
    if (start === -1) break;
    const end = start + normalizedQuery.length;
    const matchIndex = hits.length;
    hits.push({
      id: `p${pageIndex}-m${matchIndex}`,
      pageIndex,
      pageNumber: pageIndex + 1,
      matchIndex,
      range: { start, end },
      matchText: text.slice(start, end),
      snippet: createSnippet(text, start, end),
    });
    fromIndex = end;
  }

  return hits;
}

function createSnippet(text: string, start: number, end: number) {
  const snippetStart = Math.max(start - SNIPPET_RADIUS, 0);
  const snippetEnd = Math.min(end + SNIPPET_RADIUS, text.length);
  const prefix = snippetStart > 0 ? "..." : "";
  const suffix = snippetEnd < text.length ? "..." : "";

  return `${prefix}${text.slice(snippetStart, snippetEnd)}${suffix}`;
}

function resolveSearchStatus(
  hasUnread: boolean,
  pendingPageCount: number,
  hits: TextSearchHit[],
  ocrHint: SearchOcrHint | null,
): TextSearchStatus {
  if (hasUnread) return "indexing";
  if (pendingPageCount > 0) return "error";
  if (hits.length > 0) return "ready";
  return ocrHint?.reason === "missing-text-layer" ? "needs-ocr" : "empty";
}

function relativeHit(state: TextSearchState, direction: 1 | -1): TextSearchHit | undefined {
  if (state.hits.length === 0) return undefined;
  const activeIndex = Math.max(
    state.hits.findIndex((hit) => hit.id === state.activeHitId),
    0,
  );
  const nextIndex = (activeIndex + direction + state.hits.length) % state.hits.length;
  return state.hits[nextIndex];
}

/** 文本项几何（pdfjs TextItem 的结构化子集；纯函数解耦，避免 search→reader 反向依赖） */
export interface TextItemGeometry {
  str?: string;
  width?: number;
  height?: number;
  /** pdfjs transform [a,b,c,d,e,f]：e/f 为基线起点（PDF 用户空间，y 向上） */
  transform?: ReadonlyArray<number>;
}

/** 搜索命中矩形（PDF pt 域，y 已翻转为页面左上原点；UI 侧 × zoom 定位） */
export interface TextItemRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** ISS-RDR-03：该矩形属于本页第几个命中（与 TextSearchHit.matchIndex 同序，
   *  一处命中跨 item 时产出多个同 matchIndex 矩形；UI 据此标 active） */
  matchIndex: number;
}

/**
 * 真实搜索高亮矩形（2026-08-15 建立；ISS-RDR-03 升级为字符级 + 跨 item）：
 *
 * 在与 readPageText 相同拼接规则（buildSearchTextLayout，单一实现）产出的页文本上
 * 做与 findSearchHits 同序的大小写不敏感匹配，再把每个命中的字符区间按
 * offset↔item 映射切成「item 内字符级子矩形」：
 * - item 内命中 → 只覆盖命中的那段字符（字符宽 = item.width / str.length 的
 *   均匀推进，与 pdf.js viewer 的 find 高亮同一近似）；
 * - 跨 item 词组命中 → 每个涉及的 item 各出一个矩形（同 matchIndex），
 *   修复 v1「列表有命中、页内无矩形」的缺口（审计 §3.3）。
 */
export function computeTextItemRects(
  items: ReadonlyArray<TextItemGeometry>,
  query: string,
  pageHeightPt: number,
): TextItemRect[] {
  const normalized = normalizeSearchQuery(query);
  if (!normalized) {
    return [];
  }

  // 与 extractTextItems 同口径：只保留非空 str 的 item，几何与字符串平行对齐
  const strings: string[] = [];
  const geometries: TextItemGeometry[] = [];
  for (const item of items) {
    if (typeof item.str === "string" && item.str.length > 0) {
      strings.push(item.str);
      geometries.push(item);
    }
  }
  if (strings.length === 0) {
    return [];
  }

  const layout = buildSearchTextLayout(strings);
  const lowerText = layout.text.toLocaleLowerCase();
  const rects: TextItemRect[] = [];
  let matchIndex = 0;
  let fromIndex = 0;
  while (fromIndex <= lowerText.length) {
    const start = lowerText.indexOf(normalized, fromIndex);
    if (start === -1) {
      break;
    }
    const end = start + normalized.length;
    for (const rect of rectsForRange(layout, geometries, start, end, pageHeightPt)) {
      rects.push({ ...rect, matchIndex });
    }
    matchIndex += 1;
    fromIndex = end;
  }
  return rects;
}

/**
 * 把拼接文本上的一个命中字符区间映射为若干 item 内矩形（升序）。
 *
 * 字符定位用「均匀字符宽 = item.width / str.length」近似（与 pdf.js viewer 同一
 * 手法；getTextContent 无逐字符 advance）。比例字体下该近似有横向偏差，因此
 * 对跨 item 命中做**边界合并**：命中在本 item 内继续延伸的一侧扩展到 item 边界
 * ——只有命中的首/尾 item 做字符级裁剪，中间 item 取整宽。这样首尾矩形至少
 * 完整覆盖命中侧的剩余文字，近似偏差不再把矩形推出正确文字之外。
 */
function rectsForRange(
  layout: ReturnType<typeof buildSearchTextLayout>,
  geometries: ReadonlyArray<TextItemGeometry>,
  rangeStart: number,
  rangeEnd: number,
  pageHeightPt: number,
): Array<Omit<TextItemRect, "matchIndex">> {
  const rects: Array<Omit<TextItemRect, "matchIndex">> = [];
  for (const segment of layout.segments) {
    const segmentStart = segment.start;
    const segmentEnd = segment.start + segment.length;
    if (segmentEnd <= rangeStart || segmentStart >= rangeEnd) {
      continue;
    }
    const geometry = geometries[segment.stringIndex];
    const transform = geometry.transform;
    if (!transform || transform.length < 6 || !geometry.width || !geometry.height) {
      continue; // 缺几何的 item 跳过（与 v1 行为一致：宁缺勿错画）
    }
    const charWidth = geometry.width / Math.max(1, segment.length);
    // 命中区间与本 item 的交集（item 内字符下标）；命中跨出本 item 的方向
    // 扩展到 item 边界（见上：边界合并降低比例字体近似偏差）
    const hitContinuesLeft = rangeStart < segmentStart; // 命中始于更早的 item → 左侧取整宽
    const hitContinuesRight = rangeEnd > segmentEnd; // 命中延续到更晚的 item → 右侧取整宽
    const charStart = hitContinuesLeft ? 0 : Math.max(0, rangeStart - segmentStart);
    const charEnd = hitContinuesRight ? segment.length : Math.min(segment.length, rangeEnd - segmentStart);
    if (charEnd <= charStart) {
      continue;
    }
    const x = transform[4] + charStart * charWidth;
    const baselineY = transform[5];
    // PDF 用户空间 y 向上、基线为原点 → 页面左上原点：top = pageH - (baseline + ascent 高度)
    rects.push({
      x,
      y: pageHeightPt - baselineY - geometry.height,
      width: (charEnd - charStart) * charWidth,
      height: geometry.height,
    });
  }
  return rects;
}
