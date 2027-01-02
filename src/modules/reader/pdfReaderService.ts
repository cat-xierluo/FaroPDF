import { observeFirstInk, observeFirstText, type OpenPerfTrace } from "./openPerformance";
import { internalPageLinks, resolveDestination, type ReadPageLinks } from "./internalPageLinks";
import { computeTextItemRects, type TextItemRect } from "../search/textSearchService";
import type { OutlineNode, ReaderByteLoadInput, ReaderLoadedMetadata } from "../../shared/pdf/reader";
import { joinTextItemsForSearch } from "../../shared/pdf/text";
import type { PdfPageText } from "../../shared/pdf/text";
import type { PageRotation, PdfPageViewport, TextLayerStatus } from "../../shared/pdf/types";
import { configurePdfjsWorker } from "./pdfjsWorker";
import { getDocumentSecurely, PDF_SECURITY_BASELINE, type SecurePdfDocumentParams } from "./pdfDocumentFactory";

/**
 * ISS-SEC-01：getDocument 参数统一走安全 factory 的类型（含 enableScripting /
 * isEvalSupported 本地补声明）。任何 adapter 都必须接受并尊重该基线。
 */
type PdfDocumentInit = SecurePdfDocumentParams;

interface PdfJsViewportLike {
  viewBox?: readonly number[];
  userUnit?: number;
  convertToViewportPoint?: (x: number, y: number) => number[];
  width: number;
  height: number;
  rotation?: number;
  /** viewport 缩放（getViewport({ scale }) 的入参回显）；ISS-QA-18 文字层用 */
  scale?: number;
}

interface PdfJsTextContentLike {
  items?: unknown[];
  styles?: Record<string, unknown>;
  lang?: string | null;
}

interface PdfJsPageLike {
  getAnnotations?: (options: { intent: "display" }) => Promise<unknown[]>;
  rotate: number;
  getViewport(params: { scale: number; rotation?: number }): PdfJsViewportLike;
  getTextContent?: () => Promise<PdfJsTextContentLike>;
  streamTextContent?: () => ReadableStream<PdfJsTextContentLike>;
}

/** render / 文字层调用的可选参数：中止信号 + ISS-RDR-02 用户阅读旋转。 */
export interface RenderViewportOptions {
  signal?: AbortSignal;
  rotation?: PageRotation;
}

interface PdfJsRenderTaskLike {
  promise: Promise<void>;
  cancel?: () => void;
}

interface PdfJsDocumentLike {
  numPages: number;
  fingerprints?: Array<string | null>;
  getPage(pageNumber: number): Promise<PdfJsPageLike>;
  // ISS-NEW-M M4：outline 读取 + destination → pageIndex 解析
  getOutline?(): Promise<unknown[] | null>;
  getDestination?(name: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
}

/** ISS-069 端到端发现：auto-toc 算法需要 PDF.js 原始 TextContent（带 items 位置/字号）。
 * LoadedPdfDocument.getPageText 返回扁平 string，丢失字号 / 位置，算法无法聚类。
 * 暴露 raw TextContent 给 OCR 路径专用。 */
export interface PdfRawTextContent {
  items: ReadonlyArray<{
    str?: string;
    width?: number;
    height?: number;
    transform?: ReadonlyArray<number>;
    fontName?: string;
    hasEOL?: boolean;
  }>;
}

export interface PdfJsLoadingTaskLike {
  promise: Promise<PdfJsDocumentLike>;
  destroy?: () => Promise<void>;
}

export interface PdfJsReaderAdapter {
  configureWorker: () => void | Promise<void>;
  getDocument: (params: PdfDocumentInit) => PdfJsLoadingTaskLike | Promise<PdfJsLoadingTaskLike>;
}

export interface LoadedPdfDocument {
  getPageLinks?: ReadPageLinks;
  getPageAnnotations?: (pageIndex: number) => Promise<unknown[]>;
  metadata: ReaderLoadedMetadata;
  getPageViewport: (pageIndex: number, scale?: number) => Promise<PdfPageViewport>;
  /**
   * ISS-RDR-02：全卷逐页 viewport（按 pageIndex 升序，长度 = pageCount）。
   * 打开文档后按需补全（每页一次 getPage，服务层缓存），供布局 / 虚拟化 /
   * 批注 overlay 共享同一几何真值；读取失败由调用方兜底（首页尺寸降级）。
   */
  getAllPageViewports: () => Promise<PdfPageViewport[]>;
  getPageText: (pageIndex: number) => Promise<PdfPageText>;
  /** 暴露 PDF.js 原始 TextContent（含 items / 字号 / transform）。auto-toc 等需要位置感知的算法使用。 */
  getRawTextContent: (pageIndex: number) => Promise<PdfRawTextContent | null>;
  /** 将指定页渲染到 canvas 上（ISS-RDR-02：rotation 为用户阅读旋转，与页面自身 /Rotate 合成单一变换） */
  renderPageToCanvas: (
    pageIndex: number,
    canvas: HTMLCanvasElement,
    zoom: number,
    options?: RenderViewportOptions,
  ) => Promise<void>;
  /** 将指定页以缩略图尺寸渲染到 canvas；maxWidth 约束最长边。失败时抛出错误。 */
  renderThumbnail: (pageIndex: number, canvas: HTMLCanvasElement, maxWidth: number) => Promise<void>;
  /**
   * ISS-QA-18（2026-08-15）：把指定页的 pdfjs TextLayer（透明可选中文字 span）
   * 渲染进 container，与 canvas 的 CSS 尺寸同域对齐（--total-scale-factor =
   * viewport.scale，CSS px；canvas backing store 的 DPR 放大不影响本层）。
   * 页面无文字层（纯扫描）或 pdfjs 页对象不支持 streamTextContent 时抛错，
   * 由调用方 fail-closed 跳过（阅读区仍可看 canvas）。
   * ISS-RDR-02：接受 rotation，span 与 canvas 共用同一 rotated viewport。
   */
  renderTextLayer: (
    pageIndex: number,
    container: HTMLDivElement,
    zoom: number,
    options?: RenderViewportOptions,
  ) => Promise<void>;
  /**
   * 真实搜索高亮矩形（2026-08-15）：在指定页的原始 text items 里匹配 query，
   * 返回 pt 域命中包围盒（页面左上原点）。ISS-RDR-03 起为**字符级**匹配，
   * 跨 item 词组命中产出多个同 matchIndex 矩形；空 query / 无文字层返回空数组。
   */
  findTextRects: (pageIndex: number, query: string) => Promise<TextItemRect[]>;
  /** ISS-NEW-M M4：读取 PDF outline（书签 destination）并归一化为树。无 outline 时返回空数组。 */
  getOutline: () => Promise<OutlineNode[]>;
  destroy: () => Promise<void>;
}

const defaultAdapter: PdfJsReaderAdapter = {
  configureWorker: configurePdfjsWorker,
  // ISS-SEC-01（2026-08-29）：getDocument 收敛到 pdfDocumentFactory 的安全
  // factory（全仓唯一出口）：enableScripting / isEvalSupported 硬性 false，
  // standardFontDataUrl 主线程绝对 URL（ISS-QA-02 第 3 版修复保留在 factory 内）。
  getDocument: (params) => getDocumentSecurely(params),
};

function normalizeRotation(rotation: number): PdfPageViewport["rotation"] {
  const normalized = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }

  return 0;
}

/**
 * ISS-RDR-02：把页面自身 /Rotate 与用户阅读旋转合成传给 PDF.js 的绝对 rotation。
 * PDF.js `getViewport({ rotation })` 的 rotation 是绝对值（缺省 = page.rotate），
 * 因此叠加用户旋转必须显式传 (page.rotate + userRotation) mod 360，
 * 旋转在 PDF.js 单一变换内完成——容器 / canvas / 文字层共享同一 rotated viewport。
 */
function composeViewportRotation(pageRotate: number, userRotation: number): PdfPageViewport["rotation"] {
  return normalizeRotation(pageRotate + userRotation);
}

/**
 * 收集 PDF.js 文字流，兼容不支持 `ReadableStream[Symbol.asyncIterator]` 的
 * WKWebView。
 *
 * pdfjs-dist 6 的 `PDFPageProxy.getTextContent()` 内部使用
 * `for await (const value of readableStream)`。macOS 15 的 WKWebView 虽然支持
 * ReadableStream#getReader，却没有把 ReadableStream 暴露为 async iterable，
 * 因而真机直接抛 `undefined is not a function (near '...i of e...')`。这里优先
 * 使用同一条 `streamTextContent()` 数据流，但通过 reader.read() 明确泵取；
 * 没有 stream API 的测试 adapter / 旧实现再回退 getTextContent。
 */
async function readTextContentCompat(page: PdfJsPageLike): Promise<PdfJsTextContentLike> {
  if (typeof page.streamTextContent === "function") {
    const stream = page.streamTextContent();
    const reader = stream.getReader();
    const textContent: Required<PdfJsTextContentLike> = {
      items: [],
      styles: Object.create(null) as Record<string, unknown>,
      lang: null,
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value) {
          continue;
        }
        if (Array.isArray(value.items)) {
          textContent.items.push(...value.items);
        }
        if (value.styles) {
          Object.assign(textContent.styles, value.styles);
        }
        textContent.lang ??= value.lang ?? null;
      }
    } finally {
      reader.releaseLock();
    }
    return textContent;
  }

  if (typeof page.getTextContent === "function") {
    return page.getTextContent();
  }
  throw new Error("pdfjs 页对象不支持文字层读取");
}

async function readTextLayerStatus(page: PdfJsPageLike): Promise<TextLayerStatus> {
  if (!page.getTextContent && !page.streamTextContent) {
    return "unknown";
  }

  try {
    const textContent = await readTextContentCompat(page);
    return extractTextItems(textContent).length > 0 ? "available" : "missing";
  } catch (error) {
    // ISS-QA-02 诊断：textLayer 探测失败的真因（如有）打到 console，
    // 替代静默返回 unknown（导致 textLayerStatus 不可解释）。
    const msg = `[FaroPDF] textLayer 状态读取失败，标记 unknown：${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
    console.warn(msg, error);
    return "unknown";
  }
}

async function readPageViewport(document: PdfJsDocumentLike, pageIndex: number, scale = 1): Promise<PdfPageViewport> {
  const page = await document.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale });

  return {
    pageIndex,
    ...(viewport.viewBox && { viewBox: [...viewport.viewBox] }),
    width: viewport.width,
    height: viewport.height,
    rotation: normalizeRotation(viewport.rotation ?? page.rotate),
    scale,
  };
}

/**
 * ISS-RDR-02 viewport registry：按 pageIndex 缓存的逐页几何真值。
 * - 缓存 scale=1 的默认 viewport（含页面自身 /Rotate）；其他 scale 由线性缩放
 *   派生（PDF.js viewport 宽高与 scale 严格线性）。
 * - getPageViewport 单页按需（页面管理等已有消费方）；
 *   getAllPageViewports 一次性补全全卷（阅读布局 / 虚拟化 / overlay 用）。
 */
function createViewportRegistry(document: PdfJsDocumentLike) {
  const cache = new Map<number, PdfPageViewport>();

  async function readCached(pageIndex: number): Promise<PdfPageViewport> {
    const cached = cache.get(pageIndex);
    if (cached) {
      return cached;
    }
    const viewport = await readPageViewport(document, pageIndex, 1);
    cache.set(pageIndex, viewport);
    return viewport;
  }

  return {
    getPageViewport: async (pageIndex: number, scale: number = 1): Promise<PdfPageViewport> => {
      if (scale === 1) {
        return readCached(pageIndex);
      }
      const base = await readCached(pageIndex);
      return { ...base, width: base.width * scale, height: base.height * scale, scale };
    },
    getAllPageViewports: async (): Promise<PdfPageViewport[]> => {
      const viewports: PdfPageViewport[] = [];
      for (let pageIndex = 0; pageIndex < document.numPages; pageIndex += 1) {
        viewports.push(await readCached(pageIndex));
      }
      return viewports;
    },
  };
}

/** 将 PDF 页面渲染到 canvas 元素 */
async function renderPageToCanvas(
  document: PdfJsDocumentLike,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  zoom: number,
  options: RenderViewportOptions = {},
): Promise<void> {
  throwIfAborted(options.signal);
  const page = await document.getPage(pageIndex + 1);
  throwIfAborted(options.signal);
  const viewport = page.getViewport({
    scale: zoom,
    rotation: composeViewportRotation(page.rotate, options.rotation ?? 0),
  });
  // Retina/HiDPI（ISS-QA-17，2026-08-15 真机反馈「渲染成模糊图片」）：
  // backing store 按 devicePixelRatio 放大 + pdfjs render transform 同步缩放，
  // CSS 尺寸钉在 viewport（CSS px）。否则 1x 位图被浏览器拉伸显示，Retina 真
  // 机上发糊——chromium 门禁默认 DPR=1 不可复现（verify:prod-render 已加 DPR=2 断言）。
  const dpr = typeof globalThis.devicePixelRatio === "number" && globalThis.devicePixelRatio > 0
    ? globalThis.devicePixelRatio
    : 1;
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  // PDF.js 渲染接口：page.render 接受 canvasContext 和 viewport；
  // transform 把 PDF 坐标系映射到放大后的 backing store。
  const renderContext = {
    canvasContext: context,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
  };
  // page.render() 返回包含 promise 属性的对象
  const renderResult = (page as unknown as { render(ctx: typeof renderContext): PdfJsRenderTaskLike }).render(renderContext);
  await waitForRenderTask(renderResult, options.signal);
}

/** 将指定页以缩略图尺寸渲染到 canvas，maxWidth 约束最长边像素。
 *  scale = maxWidth / pageViewport.width；canvas 的 width/height 同步设置。
 *  ISS-QA-17 同源修复（2026-08-15）：backing store 按 devicePixelRatio 等比
 *  放大（宽高同乘，比例不变）。三个调用方（Sidebar 缩略图 / 页面管理页卡 /
 *  Welcome 最近文件）都用 CSS 约束显示尺寸（width:100% / 固定 174px +
 *  object-fit），属性等比放大只提升清晰度、不改布局；因此这里**不写
 *  canvas.style**——显示尺寸归调用方所有。 */
async function renderThumbnail(
  document: PdfJsDocumentLike,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  maxWidth: number,
): Promise<void> {
  const page = await document.getPage(pageIndex + 1);
  const baseViewport = page.getViewport({ scale: 1 });
  const safeMaxWidth = Math.max(1, maxWidth);
  const scale = safeMaxWidth / Math.max(1, baseViewport.width);
  const viewport = page.getViewport({ scale });
  const dpr = typeof globalThis.devicePixelRatio === "number" && globalThis.devicePixelRatio > 0
    ? globalThis.devicePixelRatio
    : 1;
  canvas.width = Math.round(viewport.width * dpr);
  canvas.height = Math.round(viewport.height * dpr);
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  const renderContext = {
    canvasContext: context,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
  };
  const renderResult = (page as unknown as { render(ctx: typeof renderContext): { promise: Promise<void> } }).render(renderContext);
  await renderResult.promise;
}

/**
 * ISS-QA-18（2026-08-15）：渲染 pdfjs TextLayer（透明可选中的文字 span 层）。
 *
 * - 几何域：span 定位 / 字号由 `--total-scale-factor`（= viewport.scale，CSS px）
 *   驱动，与 canvas 的 CSS 尺寸同域对齐；Retina backing store 的 DPR 放大不影响
 *   本层（文字是矢量 span，天然清晰）。
 * - textContentSource 用 `page.streamTextContent()`（流式），TextLayer 内部按
 *   viewport.rawDims 计算 transform；无文字页（纯扫描）产出零 span，不抛错。
 * - 页对象不支持 streamTextContent（单测 mock）时抛错，调用方 fail-closed 跳过。
 */
/** PDF.js 用 Canvas 字体度量计算横向压缩比，Chromium 的 DOM 字体回退
 * 可能采用不同度量。根据同一文字项的 PDF advance 复核实际 span 宽度，
 * 使阅读器选区、搜索以及已保存的 PDF 批注在旋转和缩放后使用同一几何。 */
function normalizeHorizontalTextAdvances(
  container: HTMLDivElement,
  spans: readonly HTMLElement[],
  advances: readonly (number | null)[],
  scale: number,
  sideways: boolean,
): void {
  if (!container.isConnected || !Number.isFinite(scale) || scale <= 0) return;
  const corrections: { span: HTMLElement; value: number }[] = [];
  // 先集中读取布局，再写入 transform，避免逐行触发重复重排。
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i], advance = advances[i];
    if (!advance || !span.isConnected) continue;
    const box = span.getBoundingClientRect();
    const actual = sideways ? box.height : box.width;
    const expected = advance * scale;
    if (actual <= 0 || Math.abs(expected - actual) < .25) continue;
    const existing = Number.parseFloat(span.style.getPropertyValue("--scale-x") || "1");
    const ratio = expected / actual;
    if (!Number.isFinite(existing) || existing <= 0 || ratio < .75 || ratio > 1.25) continue;
    corrections.push({ span, value: existing * ratio });
  }
  for (const { span, value } of corrections) span.style.setProperty("--scale-x", String(value));
}

// PDF.js 的文字测量 canvas 是共享缓存。销毁遇到待取消的 TextLayer 时
// cleanup 会提前返回；由最后一个被销毁文档的渲染任务补做清理。
const releasedTextDocuments = new WeakSet<PdfJsDocumentLike>();

async function renderTextLayer(
  document: PdfJsDocumentLike,
  pageIndex: number,
  container: HTMLDivElement,
  zoom: number,
  options: RenderViewportOptions = {},
): Promise<void> {
  throwIfAborted(options.signal);
  const page = await document.getPage(pageIndex + 1);
  throwIfAborted(options.signal);
  const streamTextContent = (page as unknown as {
    streamTextContent?: () => ReadableStream<unknown>;
  }).streamTextContent;
  if (typeof streamTextContent !== "function") {
    throw new Error("pdfjs 页对象不支持 streamTextContent，无法渲染文字层");
  }
  const viewport = page.getViewport({
    scale: zoom,
    rotation: composeViewportRotation(page.rotate, options.rotation ?? 0),
  });
  container.style.setProperty("--total-scale-factor", String((viewport.scale ?? zoom) * (viewport.userUnit ?? 1)));
  const { TextLayer } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  throwIfAborted(options.signal);
  const advances: (number | null)[] = [];
  const verticalFonts = new Set<string>();
  // 在同一条 PDF.js 文字流提取 advance 顺序，避免重读整页文字。
  const source = streamTextContent.call(page).pipeThrough(new TransformStream<unknown, unknown>({
    transform(value, controller) {
      const chunk = value as PdfJsTextContentLike;
      for (const [name, style] of Object.entries(chunk.styles ?? {})) {
        if ((style as { vertical?: boolean })?.vertical) verticalFonts.add(name);
      }
      for (const raw of chunk.items ?? []) {
        const item = raw as { str?: string; width?: number; transform?: number[]; fontName?: string };
        if (typeof item.str !== "string") continue;
        const a = item.transform?.[0], b = item.transform?.[1];
        const horizontal = typeof a === "number" && typeof b === "number" && a > 0 &&
          Math.abs(b) < a * .001 && !verticalFonts.has(item.fontName ?? "");
        const advance = item.width;
        advances.push(horizontal && item.str.length > 1 && typeof advance === "number" &&
          Number.isFinite(advance) && advance > 0 ? advance : null);
      }
      controller.enqueue(value);
    },
  }));
  const textLayer = new TextLayer({
    textContentSource: source,
    container,
    viewport: viewport as never,
  });
  // signal 中止时取消进行中的 TextLayer，避免其向已脱离 DOM 的容器继续写 span
  //（zoom / 翻页快速连续触发时的 CPU 浪费与内存滞留）。
  const signal = options.signal;
  if (signal?.aborted) {
    textLayer.cancel();
    throwIfAborted(signal);
  }
  const handleAbort = () => textLayer.cancel();
  signal?.addEventListener("abort", handleAbort);
  try {
    await textLayer.render();
    const fontsReady = container.ownerDocument.fonts?.ready;
    if (fontsReady) await waitForRenderTask({ promise: fontsReady.then(() => undefined) }, signal);
    throwIfAborted(signal);
    normalizeHorizontalTextAdvances(container, textLayer.textDivs, advances,
      (viewport.scale ?? zoom) * (viewport.userUnit ?? 1),
      (viewport.rotation ?? composeViewportRotation(page.rotate, options.rotation ?? 0)) % 180 !== 0);
  } finally {
    signal?.removeEventListener("abort", handleAbort);
    if (releasedTextDocuments.has(document)) TextLayer.cleanup();
  }
}

/** 读取原始 TextContent（auto-toc / 搜索高亮矩形共用）。 */
async function readRawTextContent(
  document: PdfJsDocumentLike,
  pageIndex: number,
): Promise<PdfRawTextContent | null> {
  const page = await document.getPage(pageIndex + 1);
  if (!page.getTextContent && !page.streamTextContent) {
    return null;
  }
  return (await readTextContentCompat(page)) as PdfRawTextContent;
}

/**
 * ISS-NEW-M M4：把 PDF.js outline item（含 title / dest / items）递归归一化为 OutlineNode。
 * dest 可能是命名 string（需 getDestination）或 explicit array（[pageRef, ...]）；
 * 解析失败（无 dest / getPageIndex 不可用 / dest 损坏）时 pageNumber 为 undefined。
 */
interface PdfJsOutlineItemLike {
  title?: string;
  dest?: string | unknown[];
  items?: PdfJsOutlineItemLike[];
}

async function readOutlineTree(
  document: PdfJsDocumentLike,
): Promise<OutlineNode[]> {
  if (!document.getOutline) {
    return [];
  }
  const rawOutline = await document.getOutline();
  if (!Array.isArray(rawOutline) || rawOutline.length === 0) {
    return [];
  }

  async function buildNodes(
    items: PdfJsOutlineItemLike[],
    depth: number,
  ): Promise<OutlineNode[]> {
    const nodes: OutlineNode[] = [];
    for (const item of items) {
      const pageNumber = await resolveDestination(document, item.dest);
      const children = Array.isArray(item.items) && item.items.length > 0
        ? await buildNodes(item.items, depth + 1)
        : [];
      nodes.push({
        title: (item.title ?? "").trim() || "未命名",
        pageNumber,
        depth,
        children,
      });
    }
    return nodes;
  }

  return buildNodes(rawOutline as PdfJsOutlineItemLike[], 0);
}

async function readPageText(document: PdfJsDocumentLike, pageIndex: number): Promise<PdfPageText> {
  const page = await document.getPage(pageIndex + 1);

  if (!page.getTextContent && !page.streamTextContent) {
    return {
      pageIndex,
      text: "",
      status: "unknown",
      itemCount: 0,
      charCount: 0,
    };
  }

  try {
    const textItems = extractTextItems(await readTextContentCompat(page));
    const text = joinTextItemsForSearch(textItems);

    return {
      pageIndex,
      text,
      status: textItems.length > 0 && text.length > 0 ? "available" : "missing",
      itemCount: textItems.length,
      charCount: text.length,
    };
  } catch (error) {
    // ISS-RDR-03：单页读取失败带上错误信息——与「本页无文字」（missing）区分，
    // 页级 UI 据此展示「读取失败 · 可重试」，且失败只落在本页不污染整卷。
    return {
      pageIndex,
      text: "",
      status: "unknown",
      itemCount: 0,
      charCount: 0,
      errorMessage: error instanceof Error ? error.message : "本页文字层读取失败",
    };
  }
}

function extractTextItems(textContent: PdfJsTextContentLike) {
  return (textContent.items ?? [])
    .map((item) => {
      if (typeof item === "object" && item !== null && "str" in item && typeof item.str === "string") {
        return item.str;
      }

      return "";
    })
    .filter((text) => text.length > 0);
}

async function waitForRenderTask(renderTask: PdfJsRenderTaskLike, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await renderTask.promise;
    return;
  }

  throwIfAborted(signal);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener("abort", handleAbort);
    };
    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      callback();
    };
    const handleAbort = () => {
      renderTask.cancel?.();
      settle(() => reject(createAbortError()));
    };

    signal.addEventListener("abort", handleAbort, { once: true });
    renderTask.promise.then(
      () => settle(resolve),
      (error: unknown) => {
        if (signal.aborted) {
          settle(() => reject(createAbortError()));
          return;
        }
        settle(() => reject(error));
      },
    );
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function createAbortError(): DOMException {
  if (typeof DOMException !== "undefined") {
    return new DOMException("PDF 页面渲染已取消。", "AbortError");
  }

  const error = new Error("PDF 页面渲染已取消。") as Error & { name: string };
  error.name = "AbortError";

  return error as unknown as DOMException;
}

function createLoadAbortError(): DOMException {
  if (typeof DOMException !== "undefined") {
    return new DOMException("PDF 文档加载已取消。", "AbortError");
  }

  const error = new Error("PDF 文档加载已取消。") as Error & { name: string };
  error.name = "AbortError";

  return error as unknown as DOMException;
}

/** 文档加载的可选中止参数（ISS-RDR-05：loading 取消 / 新请求抢占旧加载）。 */
export interface LoadPdfOptions {
  password?: string;
  openPerf?: OpenPerfTrace;
  /**
   * abort 时销毁在途 loadingTask（PDF.js worker 侧解析立即终止并释放资源），
   * loadingTask.promise 的 reject 归一为 AbortError。已 resolve 后的余下步骤
   * （首页 / 文字层探测）同样检查 signal，取消不再产出半成品 document。
   */
  signal?: AbortSignal;
}

/**
 * 共享 workerPort 在异步销毁期间不能创建下一份文档。队列只保存完成信号，
 * 不能把上一次返回的 LoadedPdfDocument 及其缓存一直留到下一次打开。
 */
let loadCriticalChain: Promise<void> = Promise.resolve();

export function loadPdfFromBytes(
  input: ReaderByteLoadInput,
  adapter: PdfJsReaderAdapter = defaultAdapter,
  options: LoadPdfOptions = {},
): Promise<LoadedPdfDocument> {
  const run = loadCriticalChain.then(() => performLoadPdfFromBytes(input, adapter, options));
  loadCriticalChain = run.then(() => undefined, () => undefined);
  return run;
}

async function performLoadPdfFromBytes(
  input: ReaderByteLoadInput,
  adapter: PdfJsReaderAdapter = defaultAdapter,
  options: LoadPdfOptions = {},
): Promise<LoadedPdfDocument> {
  const { signal } = options;
  if (signal?.aborted) throw createLoadAbortError();
  await adapter.configureWorker();
  if (signal?.aborted) throw createLoadAbortError();
  // ISS-SEC-01：安全基线随参数显式下发——即使调用方换用自定义 adapter，
  // 也必须拿到 enableScripting=false / isEvalSupported=false（defaultAdapter
  // 侧的 factory 还会做最终硬覆盖，双层防线）。
  const loadingTask = await adapter.getDocument({
    data: input.data,
    ...(options.password ? { password: options.password } : {}),
    ...PDF_SECURITY_BASELINE,
  });
  // 销毁 PDF.js 任务后，解析或首页读取的 Promise 可能不再结算。
  // 取消须覆盖整个初始化阶段；仅在成功交付后才把销毁责任交给控制器。
  let onAbort: (() => void) | undefined;
  try {
    const preparing = prepareDocument(input, loadingTask, signal, options.openPerf);
    if (!signal) return await preparing;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(createLoadAbortError());
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const loaded = await Promise.race([preparing, aborted]);
    if (signal.aborted) throw createLoadAbortError();
    return loaded;
  } catch (error) {
    // 在本次队列项内等待释放，避免下一次 getDocument 撞上 _pendingDestroy。
    try {
      await loadingTask.destroy?.();
    } catch {
      console.warn("[FaroPDF] 未完成的 PDF 加载任务释放失败。");
    }
    if (signal?.aborted) throw createLoadAbortError();
    throw error;
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

async function prepareDocument(
  input: ReaderByteLoadInput,
  loadingTask: PdfJsLoadingTaskLike,
  signal?: AbortSignal,
  trace?: OpenPerfTrace,
): Promise<LoadedPdfDocument> {
  const document = await loadingTask.promise;
  if (signal?.aborted) throw createLoadAbortError();
  trace?.mark("document-ready");
  const firstPage = await document.getPage(1);
  if (signal?.aborted) throw createLoadAbortError();
  const firstViewport = firstPage.getViewport({ scale: 1 });
  const initialViewport: PdfPageViewport = {
    pageIndex: 0,
    width: firstViewport.width,
    height: firstViewport.height,
    rotation: normalizeRotation(firstViewport.rotation ?? firstPage.rotate),
    scale: 1,
  };
  const textLayerStatus = await readTextLayerStatus(firstPage);
  if (signal?.aborted) throw createLoadAbortError();
  if (textLayerStatus === "missing") trace?.unavailable("first-text-interactive", "no-text");
  // ISS-RDR-02：逐页 viewport registry（按 pageIndex 缓存；首屏仍用 initialViewport，
  // 全卷尺寸由 controller 打开后异步补全，避免大文档阻塞首帧）。
  const viewportRegistry = createViewportRegistry(document);

  return {
    metadata: {
      fileName: input.fileName,
      filePath: input.filePath,
      fingerprint: document.fingerprints?.[0] ?? undefined,
      pageCount: document.numPages,
      initialViewport,
      textLayerStatus,
    },
    getPageViewport: (pageIndex, scale = 1) => viewportRegistry.getPageViewport(pageIndex, scale),
    getAllPageViewports: () => viewportRegistry.getAllPageViewports(),
    getPageText: (pageIndex) => readPageText(document, pageIndex),
    getRawTextContent: (pageIndex) => readRawTextContent(document, pageIndex),
    renderPageToCanvas: trace ? async (pageIndex, canvas, zoom, options) => {
      await renderPageToCanvas(document, pageIndex, canvas, zoom, options);
      if (pageIndex === 0) observeFirstInk(trace, canvas, options?.signal);
    } : (pageIndex, canvas, zoom, options) => renderPageToCanvas(document, pageIndex, canvas, zoom, options),
    renderThumbnail: (pageIndex, canvas, maxWidth) => renderThumbnail(document, pageIndex, canvas, maxWidth),
    renderTextLayer: trace ? async (pageIndex, container, zoom, options) => {
      await renderTextLayer(document, pageIndex, container, zoom, options);
      if (pageIndex === 0) observeFirstText(trace, container, options?.signal);
    } : (pageIndex, container, zoom, options) => renderTextLayer(document, pageIndex, container, zoom, options),
    findTextRects: async (pageIndex, query) => {
      if (!query.trim()) {
        return [];
      }
      const content = await readRawTextContent(document, pageIndex);
      if (!content) {
        return [];
      }
      const viewportPt = await readPageViewport(document, pageIndex, 1);
      return computeTextItemRects(content.items, query, viewportPt.height);
    },
    getPageLinks: async (pageIndex, signal) => {
      if (signal?.aborted) return [];
      const page = await document.getPage(pageIndex + 1);
      if (signal?.aborted || !page.getAnnotations) return [];
      const items = await page.getAnnotations({ intent: "display" });
      if (!items?.length || signal?.aborted) return [];
      return internalPageLinks(document, page.getViewport({ scale: 1 }), items, signal);
    },
    getPageAnnotations: async (pageIndex) => {
      const page = await document.getPage(pageIndex + 1);
      return page.getAnnotations?.({ intent: "display" }) ?? [];
    },
    getOutline: () => readOutlineTree(document),
    destroy: () => {
      trace?.dispose();
      releasedTextDocuments.add(document);
      return loadingTask.destroy?.() ?? Promise.resolve();
    },
  };
}

export async function loadPdfFromFile(
  file: File,
  adapter: PdfJsReaderAdapter = defaultAdapter,
  options: LoadPdfOptions & { onSourceRead?: (bytes: Uint8Array) => void } = {},
): Promise<LoadedPdfDocument> {
  if (options.signal?.aborted) throw createLoadAbortError();
  const buffer = await file.arrayBuffer();
  if (!options.signal?.aborted) options.openPerf?.mark("source-return");
  const data = new Uint8Array(buffer);
  if (options.signal?.aborted) throw createLoadAbortError();
  options.openPerf?.mark("typed-array");
  // PDF.js 会把 data 转移至 Worker。缓存独立副本供密码重试，文件只读一次。
  options.onSourceRead?.(data.slice());

  return loadPdfFromBytes(
    {
      data,
      fileName: file.name,
    },
    adapter,
    options,
  );
}
