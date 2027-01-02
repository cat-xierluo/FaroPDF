import { usePointerZoom } from "./usePointerZoom";
import { PageMarks } from "../review/PageMarks";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { textLayerStatusLabels } from "../../modules/reader/readerLabels";
import { getSearchHighlightsForPage, type TextItemRect, type TextSearchState } from "../../modules/search";
import type { ReaderState } from "../../modules/reader/readerState";
import { useReaderKeyboard } from "../../modules/reader/useReaderKeyboard";
import { rotatedPageSize, rotateRectToRotation } from "../../modules/reader/pageGeometry";
import { resolveEffectiveZoom } from "../../modules/reader/viewMode";
import type { PageTextLayerState } from "../../shared/pdf/text";
import {
  buildContinuousPageLayout,
  continuousBottomSpacerHeight,
  continuousCurrentPageFromCenterline,
  continuousEdgeInset,
  continuousPageHeight,
  continuousPageTop,
  continuousScrollTopForPage,
  continuousTopSpacerHeight,
  continuousVisibleRange,
  READER_CONTINUOUS_OVERSCAN_PAGES,
  READER_CONTINUOUS_PAGE_GAP,
  type ContinuousScrollMeasurement,
  type ReaderRenderRange,
} from "../../modules/reader/virtualization";
import type { PageRotation, PdfPageViewport } from "../../shared/pdf/types";
import type { RecentPdfFile } from "../../shared/settings/types";
import type { ReadPageLinks } from "../../modules/reader/internalPageLinks";
import type { ReaderPositionTracker } from "../../modules/reader/readingPositions";
import { usePagePosition } from "./usePagePosition";
import { InternalPageLinks } from "./InternalPageLinks";
import { WelcomeScreen } from "./WelcomeScreen";
import { ReaderErrorScreen } from "./ReaderErrorScreen";
import { ReaderLoadingScreen } from "./ReaderLoadingScreen";

/** 将 PDF 页面渲染到 canvas 的函数签名（ISS-RDR-02：options.rotation 为用户阅读旋转） */
export type RenderPageToCanvasFn = (
  pageIndex: number,
  canvas: HTMLCanvasElement,
  zoom: number,
  options?: { signal?: AbortSignal; rotation?: PageRotation },
) => Promise<void>;

/** 真实搜索高亮矩形查询（pt 域，UI 侧 × zoom 定位；2026-08-15 替换页内 chips） */
export type FindTextRectsFn = (
  pageIndex: number,
  query: string,
) => Promise<TextItemRect[]>;

/** ISS-QA-18：把 pdfjs TextLayer（可选中文字 span 层）渲染进容器的函数签名
 *  （ISS-RDR-02：options.rotation 与 canvas 共用同一 rotated viewport） */
export type RenderTextLayerFn = (
  pageIndex: number,
  container: HTMLDivElement,
  zoom: number,
  options?: { signal?: AbortSignal; rotation?: PageRotation },
) => Promise<void>;

interface ReaderCanvasProps {
  positions?: ReaderPositionTracker;
  onChooseFile?: () => void;
  onZoomComputed?: (kind: "fit-width" | "fit-page", zoom: number) => void;
  onPointerZoom?: (zoom: number) => void;
  /** ISS-RDR-05：回调允许返回 outcome（reader.openFile 现返回 ReaderOpenOutcome）。 */
  onOpenFile?: (file: File) => void | Promise<unknown>;
  /** ISS-NEW-M M5：加密 PDF 用户提交密码（接 reader.submitPassword）。 */
  onSubmitPassword?: (password: string) => void | Promise<unknown>;
  /** ISS-NEW-M M5：用户取消密码输入（接 reader.cancelPassword）。 */
  onCancelPassword?: () => void;
  readerState: ReaderState;
  searchState?: TextSearchState;
  /** 由 reader controller 提供的 canvas 渲染方法 */
  renderPageToCanvas?: RenderPageToCanvasFn;
  /** ISS-QA-18：由 reader controller 提供的文字层渲染方法（可选，缺省无选区） */
  renderTextLayer?: RenderTextLayerFn;
  /** 真实搜索高亮矩形查询（可选，缺省不画页内矩形） */
  findTextRects?: FindTextRectsFn;
  getPageLinks?: ReadPageLinks;
  /** ISS-RDR-03：重试单页文字层探测（pageIndex 0-based；页级 badge 的重试入口） */
  onRetryTextProbe?: (pageIndex: number) => void;
  /** 当前搜索词（画命中矩形用；来自 searchState.query） */
  searchQuery?: string;
  /** 滚动时检测当前可见页并同步到 reader state；可选，未提供时不启用滚动同步 */
  onPageVisible?: (pageNumber: number) => void;
  /** 键盘翻页回调；可选，未提供时不启用键盘监听 */
  onPageNavigate?: (nextPage: number, withinPage?: boolean) => void;
  /** OCR-needed 状态下点击"前往 OCR 模式"的回调；未提供时不显示冻结入口。 */
  onRequestOcr?: () => void;
  /**
   * ISS-NEW-G（Wave 3 W1）：最近文件列表，传给 WelcomeScreen 渲染缩略图网格。
   * 未传时退化为空数组（不渲染「最近」段）。
   */
  recentFiles?: RecentPdfFile[];
  /**
   * ISS-RDR-05：单条移除最近文件（失效路径恢复入口之一；Welcome 缩略图角标 ×）。
   */
  onRemoveRecent?: (entry: RecentPdfFile) => void;
  /**
   * ISS-RDR-05：loading 屏「取消」回调（接 OpenDocumentCoordinator.cancel——
   * 真实销毁在途 loadingTask 并回 Welcome）。
   */
  onCancelOpen?: () => void;
  /**
   * ISS-RDR-05：OpenDocumentCoordinator 的加载信息（原生路径读取阶段，
   * reader.status 尚未进入 loading 时由它兜底显示）。
   */
  openLoading?: { fileName: string; stage: "reading" | "parsing" } | null;
  /**
   * ISS-RDR-05：最近文件打开失败后的「从最近移除」回调（错误屏次按钮；
   * 仅失败来源是 recent-file 时由 AppShell 注入）。
   */
  onRemoveFailedRecent?: () => void;
  /**
   * ISS-NEW-G（Wave 3 W1）：用户点击 Welcome 屏「清除最近」时回调。
   * 由 AppShell / App 注入，连接到 settings.onSettingsChange（清空 recentFiles 字段）。
   */
  onClearRecent?: () => void;
  /**
   * ISS-NEW-G（Wave 3 W1）：用户点击 Welcome 屏最近缩略图时回调。
   * 当前 stage 占位 — 真实路径打开（reader.openFile + 路径寻址）由后续 worker 接入。
   */
  onOpenRecent?: (entry: RecentPdfFile) => void;
}

export function ReaderCanvas({
  onChooseFile,
  onZoomComputed,
  onPointerZoom,
  positions,
  onOpenFile,
  onSubmitPassword,
  onCancelPassword,
  onPageNavigate,
  onPageVisible,
  onRequestOcr,
  readerState,
  searchState,
  renderPageToCanvas,
  renderTextLayer,
  findTextRects,
  getPageLinks,
  onRetryTextProbe,
  searchQuery,
  recentFiles,
  onClearRecent,
  onOpenRecent,
  onRemoveRecent,
  onCancelOpen,
  openLoading,
  onRemoveFailedRecent,
}: ReaderCanvasProps) {
  const document = readerState.document;

  useReaderKeyboard({
    currentPage: document?.currentPage ?? 1,
    enabled: !!document && !!onPageNavigate,
    onPageChange: onPageNavigate ?? (() => undefined),
    pageCount: document?.pageCount ?? 0,
    viewMode: document?.viewMode ?? "continuous",
  });

  if (readerState.passwordChallenge) {
    // ISS-NEW-M M5：加密 PDF 打开进入「等待密码」中间态，优先于错误 / 空态判断。
    // reason=1（需要密码）/ reason=2（密码错误）由 ReaderErrorScreen 据此切换提示文案。
    return (
      <ReaderErrorScreen
        errorMessage=""
        onCancelPassword={onCancelPassword}
        onSubmitPassword={onSubmitPassword}
        passwordChallenge={readerState.passwordChallenge}
      />
    );
  }

  if (readerState.status === "error") {
    // ISS-NEW-M M5：PDF 加载失败（损坏 / 加密等）状态。
    // 在此之前 errorMessage 无任何 UI 消费方，损坏 PDF 落到 silent failure（只渲染 WelcomeScreen）。
    // 现在展示归一化后的中文错误卡片与「重新选择文件」入口，错误态优先于 idle 空态判断。
    return (
      <ReaderErrorScreen
        errorMessage={readerState.errorMessage ?? "无法打开此 PDF。"}
        onChooseFile={onChooseFile}
        onOpenFile={onOpenFile}
        onRemoveFromRecent={onRemoveFailedRecent}
      />
    );
  }

  // ISS-RDR-05：loading 专属 UI（此前 loading 期间错误地走 Welcome 空态）。
  // 覆盖两段：reader.status=loading（PDF.js 解析），以及 OpenDocumentCoordinator
  // 的原生路径读取阶段（status 仍是 ready/idle，openLoading 兜底）。
  // 阶段取 reader.state.loadingStage（controller 在进入 PDF.js 前切到 parsing），
  // reader 未进入 loading 时退回 openLoading.stage。
  if (readerState.status === "loading" || openLoading) {
    const loadingFileName = readerState.loadingFileName ?? openLoading?.fileName ?? "";
    const loadingStage =
      readerState.status === "loading" ? (readerState.loadingStage ?? "reading") : (openLoading?.stage ?? "reading");
    return (
      <ReaderLoadingScreen
        onChooseFile={onChooseFile}
        fileName={loadingFileName}
        stage={loadingStage}
        onCancel={onCancelOpen}
        onOpenFile={onOpenFile}
      />
    );
  }

  if (!document) {
    // 第一阶段空态只展示打开/拖入与最近文件，不挂载冻结转换入口。
    return (
      <main className="reader" aria-label="PDF 阅读区">
        <WelcomeScreen
          onChooseFile={onChooseFile}
          onClearRecent={onClearRecent}
          onOpenFile={onOpenFile}
          onOpenRecent={onOpenRecent}
          onRemoveRecent={onRemoveRecent}
          recentFiles={recentFiles ?? []}
        />
      </main>
    );
  }

  return (
    <DocumentReader
      key={document.documentId}
      document={document}
      positions={positions}
      positionRequest={readerState.positionRequest}
      onZoomComputed={onZoomComputed}
      onPointerZoom={onPointerZoom}
      onOpenFile={onOpenFile}
      onPageNavigate={onPageNavigate}
      onPageVisible={onPageVisible}
      onRequestOcr={onRequestOcr}
      pageTextLayers={readerState.pageTextLayers}
      pageViewports={readerState.pageViewports}
      onRetryTextProbe={onRetryTextProbe}
      renderPageToCanvas={renderPageToCanvas}
      renderTextLayer={renderTextLayer}
      findTextRects={findTextRects}
      getPageLinks={getPageLinks}
      searchQuery={searchQuery}
      renderRange={readerState.renderRange}
      searchState={searchState}
    />
  );
}

interface DocumentReaderProps {
  positions?: ReaderPositionTracker;
  positionRequest?: ReaderState["positionRequest"];
  document: NonNullable<ReaderState["document"]>;
  onZoomComputed?: ReaderCanvasProps["onZoomComputed"];
  onPointerZoom?: ReaderCanvasProps["onPointerZoom"];
  pageViewports: NonNullable<ReaderState["pageViewports"]>;
  /** ISS-RDR-03：逐页文字层状态（可选；缺省时各页回退文档级值 = 旧行为） */
  pageTextLayers?: ReadonlyArray<PageTextLayerState>;
  renderRange: ReaderState["renderRange"];
  searchState?: TextSearchState;
  renderPageToCanvas?: RenderPageToCanvasFn;
  renderTextLayer?: RenderTextLayerFn;
  findTextRects?: FindTextRectsFn;
  getPageLinks?: ReadPageLinks;
  searchQuery?: string;
  onOpenFile?: (file: File) => void | Promise<unknown>;
  onPageVisible?: (pageNumber: number) => void;
  onPageNavigate?: (nextPage: number, withinPage?: boolean) => void;
  onRequestOcr?: () => void;
  /** ISS-RDR-03：重试单页文字层探测（pageIndex 0-based） */
  onRetryTextProbe?: (pageIndex: number) => void;
}

/** ISS-RDR-01：连续滚动渲染窗口（DocumentReader 局部 state，不进 reducer）。
 *  null = 尚无真实滚动测量（jsdom / 首帧），回退 reducer 的 renderRange。 */
interface ContinuousWindowState {
  startPage: number;
  endPage: number;
  pageNumbers: number[];
}

/** 程序化滚动后抑制滚动回写的兜底时长（正常情况滚动一帧内到位即解除）。 */
const PROGRAMMATIC_SCROLL_SETTLE_MS = 400;

function buildContinuousWindow(startPage: number, endPage: number): ContinuousWindowState {
  const pageNumbers = Array.from({ length: endPage - startPage + 1 }, (_, index) => startPage + index);
  return { startPage, endPage, pageNumbers };
}

function clampFraction(value: number) {
  return Math.min(Math.max(value, 0), 1);
}

function DocumentReader({ document, positions, positionRequest, onZoomComputed, onPointerZoom, pageViewports, pageTextLayers, renderRange, searchState, renderPageToCanvas, renderTextLayer, findTextRects, getPageLinks, onOpenFile, onPageVisible, onPageNavigate, onRequestOcr, onRetryTextProbe }: DocumentReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(0);
  const activeHitPageNumber = searchState?.activeHit?.pageNumber;
  // 虚拟页可反复挂载。一次显式定位只滚动一次，后台索引和手动滚动不会抢回视口。
  const navigationRequest = searchState?.navigationRequest;
  const lastRevealed = useRef<TextSearchState["navigationRequest"]>(undefined);
  const revealHit = useCallback((node: HTMLElement) => {
    if (!navigationRequest || lastRevealed.current === navigationRequest) return;
    lastRevealed.current = navigationRequest;
    const area = scrollerRef.current?.getBoundingClientRect();
    const hit = node.getBoundingClientRect();
    if (area && navigationRequest.originPage === document.currentPage &&
        (hit.top < area.top || hit.bottom > area.bottom || hit.left < area.left || hit.right > area.right)) {
      onPageNavigate?.(document.currentPage, true);
    }
    // 快速连按下一项时，回读栈必须记录上一个命中，不能捕获滚动动画中途的坐标。
    node.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
  }, [navigationRequest, document.currentPage, onPageNavigate]);

  // ── ISS-RDR-03 逐页文字层状态 ───────────────────────────────────────
  // 页级 gate 取代文档级单值：文字页渲染 TextLayer（可选），扫描页无假文字层。
  // pageTextLayers 缺省（测试 fixture / 旧状态）时回退文档级值（旧行为）。
  const pageTextLayerFor = useCallback(
    (pageNumber: number): PageTextLayerState =>
      pageTextLayers?.[pageNumber - 1] ?? { status: document.textLayerStatus },
    [pageTextLayers, document.textLayerStatus],
  );
  /** 逐页探测是否完成（无「未探测」页）。缺省数组时视为已完成（文档级值即终值）。 */
  const textLayerProbeComplete =
    !pageTextLayers ||
    pageTextLayers.length !== document.pageCount ||
    pageTextLayers.every((page) => page.status !== "unknown" || page.errorMessage != null);

  // ── ISS-RDR-01 连续阅读虚拟化局部状态 ──────────────────────────────
  /** 渲染窗口：null = 未测量（首帧 / jsdom），回退 renderRange */
  const [windowRange, setWindowRange] = useState<ContinuousWindowState | null>(null);
  /** rAF 句柄（number；rAF 不可用时退化为 setTimeout id） */
  const rafRef = useRef<number | null>(null);
  /** 跳页两段式提交：目标 scrollTop，等目标窗口 commit 后由 effect 写入 */
  const pendingScrollRef = useRef<number | null>(null);
  /** 程序化滚动抑制回写窗口（防与滚动同步互相触发） */
  const suppressSyncRef = useRef<{ target: number; until: number } | null>(null);
  /** 程序化滚动后的兜底收敛定时器：即使 scrollTop 不再变化（无后续 scroll
   *  事件），也在抑制过期后主动补一次滚动同步，保证 currentPage 最终收敛 */
  const postProgrammaticSyncTimerRef = useRef<number | null>(null);
  /** 缩放 / fit-width 前的阅读锚点（页 + 页内比例），几何变化后重写 scrollTop 用 */
  const anchorRef = useRef<{ page: number; fraction: number } | null>(null);
  /** 本 effect 上次消化到的 currentPage / 视图模式（只在 effect 内维护，绝不预写） */
  const lastSeenPageRef = useRef<number | null>(null);
  const lastModeKeyRef = useRef<string | null>(null);
  /** 上一帧几何签名（检测缩放 / fit-width / 旋转 / registry 补全引起的几何变化） */
  const prevGeometryRef = useRef<{ pageHeights: number[]; rotation: number; viewportHeight: number; availableHeight: number } | null>(null);

  const isContinuousLike = document.viewMode !== "single" && document.viewMode !== "double";

  // ISS-RDR-03 OCR 提示分级：聚合 partial（探测完成）→ 软提示「部分页面缺少」；
  // 其余 needs 场景（missing / unknown+needed）→ 原整卷强提示。混合文档不再
  // 用首页代表全卷后，文字+扫描混合卷展示的是部分缺失而非「全文不可搜索」。
  const showPartialOcrBanner = document.textLayerStatus === "partial" && textLayerProbeComplete;
  const showFullOcrBanner = !showPartialOcrBanner && document.ocrStatus === "needed";


  // active 命中的页级定位（ISS-RDR-01 起由 scroll-to-page 合同承载）：
  // 搜索激活 → App 侧 onSelectPage(activeHit.pageNumber) → setCurrentPage →
  // 本组件的程序化跳页分支挂载目标页并把页中心对到视口中心；
  // 页内位置等 PdfPage 的命中矩形挂载后由 revealHit 微调。

  // Measure the committed layout, never the previous DOM during render.
  // In mixed scans the OCR banner is mounted when probing finishes. If its
  // height is read one render late, a later scroll/selection update can rescale
  // the visible paper and destroy text spans in the middle of a real drag.
  useLayoutEffect(() => {
    const node = containerRef.current;
    const scroller = scrollerRef.current;
    if (!node || !scroller) return;
    const banner = node.previousElementSibling;
    const measureHeight = () => {
      const height = scroller.clientHeight;
      const style = getComputedStyle(node);
      setViewportHeight(height);
      setAvailableHeight(Math.max(0, height - (banner?.getBoundingClientRect().height ?? 0)
        - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0)
        - (isContinuousLike ? READER_CONTINUOUS_PAGE_GAP : 0)));
    };
    measureHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === node) setContainerWidth(entry.contentRect.width);
      }
      measureHeight();
    });
    observer.observe(node);
    observer.observe(scroller);
    if (banner) observer.observe(banner);
    return () => {
      observer.disconnect();
    };
  }, [isContinuousLike, showFullOcrBanner, showPartialOcrBanner]);

  // ── ISS-RDR-02 逐页几何真值 ─────────────────────────────────────────
  // 旧版用 pageViewports[0] 推全卷统一宽高（registry 缺失时下面仍以首页兜底，
  // 行为等同旧版）；registry 补全后每页用自身真实 viewport。旋转统一进入
  // PDF.js getViewport({ scale, rotation }) 单一变换——布局盒、canvas、文字层、
  // 搜索矩形全部读同一 rotated viewport，不再有 section CSS rotate 双重几何。
  const rotation = document.rotation;
  const viewportsByIndex = useMemo(() => {
    const map = new Map<number, PdfPageViewport>();
    for (const viewport of pageViewports) {
      map.set(viewport.pageIndex, viewport);
    }
    return map;
  }, [pageViewports]);
  const fallbackViewport = useMemo<PdfPageViewport>(
    () => pageViewports[0] ?? { pageIndex: 0, width: 612, height: 792, rotation: 0, scale: 1 },
    [pageViewports],
  );
  const viewportForPage = useCallback(
    (pageNumber: number): PdfPageViewport =>
      viewportsByIndex.get(pageNumber - 1) ?? fallbackViewport,
    [viewportsByIndex, fallbackViewport],
  );

  /** 每页应用阅读旋转后的 pt 尺寸（90/270 宽高对调由 rotated viewport 语义提供）。 */
  const rotatedSizeForPage = useCallback(
    (pageNumber: number) => rotatedPageSize(
      { width: viewportForPage(pageNumber).width, height: viewportForPage(pageNumber).height },
      rotation,
    ),
    [viewportForPage, rotation],
  );

  /** fit-width 以全卷最宽页为基准（混合尺寸下任何页都不横向溢出视口）。 */
  const maxEffectivePageWidth = useMemo(() => {
    let maxWidth = rotatedPageSize(
      { width: fallbackViewport.width, height: fallbackViewport.height },
      rotation,
    ).width;
    for (let pageNumber = 1; pageNumber <= document.pageCount; pageNumber += 1) {
      const viewport = viewportsByIndex.get(pageNumber - 1);
      if (viewport) {
        maxWidth = Math.max(
          maxWidth,
          rotatedPageSize({ width: viewport.width, height: viewport.height }, rotation).width,
        );
      }
    }
    return maxWidth;
  }, [viewportsByIndex, fallbackViewport, rotation, document.pageCount]);

  // Fit-page uses each upright page's actual dimensions in continuous mode.
  // A two-page spread shares one scale that fits its combined width and tallest page.
  const zoomMode = document.zoomMode;
  // Fit-width initially falls back to the manual scale until the reading
  // width is measured. That provisional paper is not a reading position:
  // carrying its center into the first fitted layout would scroll a newly
  // opened document into the middle of page one. Other modes keep their
  // existing geometry lifecycle.
  const continuousGeometryReady = zoomMode !== "fit-width" || containerWidth > 0;
  const spreadZoom = useMemo(() => {
    if (document.viewMode !== "double") return undefined;
    const pages = [document.currentPage, document.currentPage + 1].filter(page => page <= document.pageCount);
    const sizes = pages.map(rotatedSizeForPage);
    return resolveEffectiveZoom({
      zoomMode, manualZoom: document.zoom,
      pageWidth: sizes.reduce((sum, size) => sum + size.width, 0),
      pageHeight: Math.max(...sizes.map(size => size.height)),
      containerWidth: containerWidth - (pages.length > 1 ? 18 : 0),
      containerHeight: availableHeight,
    });
  }, [document.viewMode, document.currentPage, document.pageCount, document.zoom, zoomMode, rotatedSizeForPage, containerWidth, availableHeight]);
  const zoomForPage = useCallback((pageNumber: number) => {
    if (spreadZoom !== undefined) return spreadZoom;
    const size = rotatedSizeForPage(pageNumber);
    return resolveEffectiveZoom({
      zoomMode, manualZoom: document.zoom,
      pageWidth: isContinuousLike && zoomMode === "fit-width" ? maxEffectivePageWidth : size.width,
      pageHeight: size.height,
      containerWidth, containerHeight: availableHeight,
    });
  }, [spreadZoom, rotatedSizeForPage, zoomMode, document.zoom, isContinuousLike, maxEffectivePageWidth, containerWidth, availableHeight]);

  // Toolbar reports the active page's scale; each page uses its own matching
  // scale for layout, canvas and text geometry.
  const renderZoom = zoomForPage(document.currentPage);
  useLayoutEffect(() => {
    if (zoomMode !== "custom" && containerWidth > 0 && (zoomMode === "fit-width" || availableHeight > 0)) {
      onZoomComputed?.(zoomMode, renderZoom);
    }
  }, [document.viewMode, zoomMode, containerWidth, availableHeight, renderZoom, onZoomComputed]);

  const pagePixelSizes = useMemo(() => {
    const sizes: Array<{ width: number; height: number }> = [];
    for (let pageNumber = 1; pageNumber <= document.pageCount; pageNumber += 1) {
      const size = rotatedSizeForPage(pageNumber);
      const scale = zoomForPage(pageNumber);
      sizes.push({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) });
    }
    return sizes;
  }, [rotatedSizeForPage, zoomForPage, document.pageCount]);
  const pageHeights = useMemo(() => pagePixelSizes.map((size) => size.height), [pagePixelSizes]);
  const pixelSizeForPage = useCallback(
    (pageNumber: number) => pagePixelSizes[pageNumber - 1] ?? { width: 0, height: 0 },
    [pagePixelSizes],
  );

  /** spacer / 反解 firstPageTop 用的零基布局（与 firstPageTop 无关的前缀几何）。 */
  const spacerLayout = useMemo(
    () => buildContinuousPageLayout({
      pageCount: document.pageCount,
      pageHeights,
      pageGap: READER_CONTINUOUS_PAGE_GAP,
      firstPageTop: 0,
    }),
    [document.pageCount, pageHeights],
  );

  // 连续系渲染窗口：已测量用滚动窗口，否则回退 reducer renderRange（首帧 / jsdom）
  const effectiveWindow: ContinuousWindowState | ReaderRenderRange = isContinuousLike && windowRange
    ? windowRange
    : renderRange;

  const visiblePageNumbers = useMemo(() => {
    if (document.viewMode === "single") {
      return [document.currentPage];
    }
    if (document.viewMode === "double") {
      return [document.currentPage, document.currentPage + 1]
        .filter((pageNumber) => pageNumber <= document.pageCount);
    }
    return effectiveWindow.pageNumbers;
  }, [document.currentPage, document.pageCount, document.viewMode, effectiveWindow.pageNumbers]);

  // ── 滚动几何测量（真实 DOM；jsdom 无布局时返回 null，整套机制退化为旧行为） ──
  const measureContinuousScroll = useCallback((): ContinuousScrollMeasurement | null => {
    const scroller = scrollerRef.current;
    const viewport = containerRef.current;
    if (!scroller || !viewport || !isContinuousLike || !continuousGeometryReady) {
      return null;
    }
    const viewportHeight = scroller.clientHeight;
    if (viewportHeight <= 0) {
      return null;
    }
    // 从首个已挂载页反解 firstPageTop（自适应 OCR banner / annotate 模式 padding 归零等容器差异）
    const firstPage = viewport.querySelector<HTMLElement>(".pdf-page[data-page-number]");
    if (!firstPage) {
      return null;
    }
    const firstPageNumber = Number(firstPage.dataset.pageNumber ?? "1");
    if (!Number.isFinite(firstPageNumber) || firstPageNumber < 1) {
      return null;
    }
    const scrollerTop = scroller.getBoundingClientRect().top;
    const firstPageTop =
      firstPage.getBoundingClientRect().top - scrollerTop + scroller.scrollTop - continuousPageTop(spacerLayout, firstPageNumber);
    return {
      layout: buildContinuousPageLayout({
        pageCount: document.pageCount,
        pageHeights,
        pageGap: READER_CONTINUOUS_PAGE_GAP,
        firstPageTop,
      }),
      scrollTop: scroller.scrollTop,
      viewportHeight,
    };
  }, [isContinuousLike, continuousGeometryReady, spacerLayout, pageHeights, document.pageCount]);

  const applyWindowFromMeasurement = useCallback((m: ContinuousScrollMeasurement, scrollTopOverride?: number) => {
    const scrollTop = scrollTopOverride ?? m.scrollTop;
    const next = continuousVisibleRange(m.layout, scrollTop, m.viewportHeight, READER_CONTINUOUS_OVERSCAN_PAGES);
    setWindowRange((prev) => {
      if (prev && prev.startPage === next.startPage && prev.endPage === next.endPage) {
        return prev;
      }
      return buildContinuousWindow(next.startPage, next.endPage);
    });
  }, []);

  const recordAnchor = useCallback((m: ContinuousScrollMeasurement, pageOverride?: number) => {
    const page = pageOverride ?? continuousCurrentPageFromCenterline(m.layout, m.scrollTop, m.viewportHeight);
    const top = continuousPageTop(m.layout, page);
    const fraction = clampFraction((m.scrollTop + m.viewportHeight / 2 - top) / Math.max(1, continuousPageHeight(m.layout, page)));
    anchorRef.current = { page, fraction };
  }, []);

  // ── 滚动同步：rAF 合帧 → 窗口推导 + 中心线当前页回写 ──
  const handleScrollSync = useCallback(() => {
    const m = measureContinuousScroll();
    if (!m) {
      return;
    }
    const suppression = suppressSyncRef.current;
    if (suppression) {
      const settled = Math.abs(m.scrollTop - suppression.target) < 2;
      if (!settled && performance.now() <= suppression.until) {
        // 程序化滚动途中：只跟随窗口，不回写 currentPage
        applyWindowFromMeasurement(m);
        recordAnchor(m);
        return;
      }
      suppressSyncRef.current = null;
    }
    applyWindowFromMeasurement(m);
    const centerPage = continuousCurrentPageFromCenterline(m.layout, m.scrollTop, m.viewportHeight);
    recordAnchor(m, centerPage);
    if (centerPage !== document.currentPage) {
      onPageVisible?.(centerPage);
    }
  }, [measureContinuousScroll, applyWindowFromMeasurement, recordAnchor, document.currentPage, onPageVisible]);

  const cancelScheduledSync = useCallback(() => {
    if (rafRef.current == null) {
      return;
    }
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
    } else {
      clearTimeout(rafRef.current);
    }
    rafRef.current = null;
  }, []);

  const scheduleScrollSync = useCallback(() => {
    if (rafRef.current != null) {
      return;
    }
    const run = () => {
      rafRef.current = null;
      handleScrollSync();
    };
    if (typeof requestAnimationFrame === "function") {
      rafRef.current = requestAnimationFrame(run);
    } else {
      rafRef.current = setTimeout(run, 16) as unknown as number;
    }
  }, [handleScrollSync]);

  /** 写入程序化滚动目标并开启短期回写抑制；抑制过期后主动补一次滚动同步，
   *  避免「最后一次滚动被抑制、scrollTop 不再变化 → 无 scroll 事件 →
   *  currentPage 永不收敛」的静默吞掉（ISS-RDR-01 50% 缩放实测发现）。 */
  const applyProgrammaticScroll = useCallback((targetUnclamped: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return null;
    }
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const target = Math.min(Math.max(targetUnclamped, 0), maxScroll);
    const until = performance.now() + PROGRAMMATIC_SCROLL_SETTLE_MS;
    suppressSyncRef.current = { target, until };
    if (postProgrammaticSyncTimerRef.current != null) {
      clearTimeout(postProgrammaticSyncTimerRef.current);
    }
    postProgrammaticSyncTimerRef.current = setTimeout(() => {
      postProgrammaticSyncTimerRef.current = null;
      scheduleScrollSync();
    }, PROGRAMMATIC_SCROLL_SETTLE_MS + 60) as unknown as number;
    scroller.scrollTop = target;
    return target;
  }, [scheduleScrollSync]);

  // 卸载时清理兜底收敛定时器
  useEffect(() => {
    return () => {
      if (postProgrammaticSyncTimerRef.current != null) {
        clearTimeout(postProgrammaticSyncTimerRef.current);
        postProgrammaticSyncTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const onScroll = () => scheduleScrollSync();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelScheduledSync();
    };
  }, [scheduleScrollSync, cancelScheduledSync]);

  // ── 缩放 / fit-width / 旋转 / registry 补全锚点保持：几何变化前后看同一段内容 ──
  useLayoutEffect(() => {
    const prev = prevGeometryRef.current;
    prevGeometryRef.current = { pageHeights, rotation, viewportHeight, availableHeight };
    const scroller = scrollerRef.current;
    if (!scroller || !isContinuousLike || pendingScrollRef.current != null) {
      return;
    }
    if (
      !prev ||
      (prev.pageHeights === pageHeights && prev.rotation === rotation && prev.viewportHeight === viewportHeight) ||
      prev.pageHeights.length !== pageHeights.length // 文档切换：无锚可保
    ) {
      return;
    }
    const m = measureContinuousScroll();
    const anchor = anchorRef.current;
    if (!m || !anchor) {
      return;
    }
    // The late partial-OCR banner reduces the available height even in
    // fit-width, where the paper itself has not changed size. At an untouched
    // page-one origin, keep the banner visible instead of following a center
    // anchor into page content. An actual scroll or saved reading point keeps
    // the existing content-anchor behavior.
    if (zoomMode === "fit-width" && showPartialOcrBanner && document.currentPage === 1 &&
        !positionRequest?.point && m.scrollTop === 0 && anchor.page === 1 &&
        prev.availableHeight > availableHeight && prev.rotation === rotation &&
        prev.viewportHeight === viewportHeight && prev.pageHeights.every((height, index) => height === pageHeights[index])) {
      recordAnchor(m);
      return;
    }
    const anchorPageTop = continuousPageTop(m.layout, anchor.page);
    const targetRaw = anchorPageTop + anchor.fraction * continuousPageHeight(m.layout, anchor.page) - m.viewportHeight / 2;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const target = Math.min(Math.max(targetRaw, 0), maxScroll);
    const applied = applyProgrammaticScroll(target);
    if (applied != null) {
      applyWindowFromMeasurement(m, applied);
      recordAnchor(m, anchor.page);
    }
  }, [pageHeights, rotation, viewportHeight, availableHeight, isContinuousLike, zoomMode, showPartialOcrBanner, document.currentPage, positionRequest, measureContinuousScroll, applyProgrammaticScroll, applyWindowFromMeasurement, recordAnchor]);

  // ── 旋转的水平轴残留清除（CORE-01 known-failure 根因）──
  // 垂直轴由上面的锚点保持 effect 承载；水平轴从无人管理（scrollLeft 在 src 中
  // 别无写入点）。旋转 90/270 时页容器纵横互换，宽页（A4L/A3 在固定倍率下
  // 1455px 级 > 阅读区宽）撑大 scrollWidth，浏览器 scroll-anchoring 会平移
  // scrollLeft；复位 0° 后该偏移失去意义却原样残留，把挂载页推出滚动区左缘
  // （负向横移：实测 mixed-sizes 复位后 scrollLeft=250、页面 left=-222）。
  // 旋转改变的是页面纵横比——水平位置没有可保持的内容锚点，统一回左 origin
  // （flex-start 布局的规范起点）；zoom / registry 补全不改纵横比，不触发。
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.scrollLeft === 0) {
      return;
    }
    scroller.scrollLeft = 0;
  }, [rotation]);

  // ── scroll-to-page 合同（ISS-RDR-01）──
  // 判别规则（两层，均在 effect 内消化，滚动 handler 绝不预写标记）：
  // 1) currentPage / 视图模式自上次消化后未变（滚动滑窗、缩放锚点等重跑）→ 只刷新窗口；
  // 2) 变了再看几何：与视口中心线页一致 → 滚动同步产物，不反滚；不一致 →
  //    程序化跳页（键盘 / 前往菜单 / 历史 / 会话恢复 / 搜索 / 书签全部经
  //    setCurrentPage 共用此入口），先挂目标窗口，commit 后写 scrollTop。
  useLayoutEffect(() => {
    // Do not consume a requested page against the provisional geometry.
    // Once measured, the normal page-jump and saved-position paths still run.
    if (isContinuousLike && !continuousGeometryReady) return;
    const modeKey = isContinuousLike ? "continuous" : document.viewMode;
    const pageChanged = document.currentPage !== lastSeenPageRef.current;
    const modeChanged = lastModeKeyRef.current !== null && lastModeKeyRef.current !== modeKey;
    lastSeenPageRef.current = document.currentPage;
    lastModeKeyRef.current = modeKey;

    if (!isContinuousLike) {
      setWindowRange((prev) => (prev == null ? prev : null));
      return;
    }
    if (pendingScrollRef.current != null) {
      return; // 跳页两段式提交进行中，等窗口 commit effect 写 scrollTop
    }
    const m = measureContinuousScroll();
    if (!m) {
      return;
    }
    const centerPage = continuousCurrentPageFromCenterline(m.layout, m.scrollTop, m.viewportHeight);
    if ((!pageChanged && !modeChanged) || centerPage === document.currentPage) {
      // 滚动同步产物 / 窗口或几何驱动的重跑：不反滚，仅刷新窗口与锚点
      applyWindowFromMeasurement(m);
      recordAnchor(m, centerPage);
      return;
    }
    // 程序化跳页：目标页中心对到视口中心（Instant，杜绝 smooth 中间态逐页回写）
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const targetRaw = continuousScrollTopForPage(m.layout, document.currentPage, m.viewportHeight);
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const target = Math.min(Math.max(targetRaw, 0), maxScroll);
    anchorRef.current = { page: document.currentPage, fraction: 0.5 };
    const next = continuousVisibleRange(m.layout, target, m.viewportHeight, READER_CONTINUOUS_OVERSCAN_PAGES);
    const windowChanged =
      !windowRange || windowRange.startPage !== next.startPage || windowRange.endPage !== next.endPage;
    if (windowChanged) {
      // 两段式：同一 React commit 先挂载目标窗口，layout effect 再写 scrollTop，无白屏中间帧
      pendingScrollRef.current = target;
      setWindowRange(buildContinuousWindow(next.startPage, next.endPage));
    } else {
      applyProgrammaticScroll(target);
      applyWindowFromMeasurement(m, target);
    }
  }, [
    document.currentPage,
    document.viewMode,
    document.ocrStatus,
    document.pageCount,
    isContinuousLike,
    continuousGeometryReady,
    pageHeights,
    windowRange,
    measureContinuousScroll,
    applyProgrammaticScroll,
    applyWindowFromMeasurement,
    recordAnchor,
  ]);

  // 两段式提交的第二段：目标窗口 commit 后同步写 scrollTop（paint 前，无跳变帧）
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (pending == null) {
      return;
    }
    pendingScrollRef.current = null;
    const applied = applyProgrammaticScroll(pending);
    if (applied != null) {
      const m = measureContinuousScroll();
      if (m) {
        applyWindowFromMeasurement(m, applied);
        recordAnchor(m);
      }
    }
  }, [windowRange, applyProgrammaticScroll, measureContinuousScroll, applyWindowFromMeasurement, recordAnchor]);

  usePagePosition({
    scroller: scrollerRef, tracker: positions, request: positionRequest,
    page: document.currentPage, rotation, mode: document.viewMode, zoomMode: document.zoomMode,
    ready: containerWidth > 0 && viewportsByIndex.has(document.currentPage - 1),
    scrollToY(target) {
      // 恢复后马上更新锚点。全卷尺寸可能在 scroll 事件前补齐，旧锚点不能把阅读区拉回页首。
      if (applyProgrammaticScroll(target) == null) return;
      const measurement = measureContinuousScroll();
      if (measurement) {
        recordAnchor(measurement);
        applyWindowFromMeasurement(measurement);
      }
    },
  });

  // Single-page layout never stacks other pages. A vertical wheel gesture at a
  // page edge turns one page; zoomed pages scroll normally until the edge.
  // Keep the gesture latch across re-renders so trackpad inertia cannot skip pages.
  const singleWheel = useRef({ time: 0, direction: 0, distance: 0, consumed: false });
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || document.viewMode !== "single" || !onPageNavigate) {
      singleWheel.current = { time: 0, direction: 0, distance: 0, consumed: false };
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const direction = Math.sign(event.deltaY);
      const now = performance.now();
      const gesture = singleWheel.current;
      if (now - gesture.time > 180 || direction !== gesture.direction) {
        gesture.distance = 0;
        gesture.consumed = false;
      }
      gesture.time = now;
      gesture.direction = direction;
      if (gesture.consumed) { event.preventDefault(); return; }
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (direction > 0 ? scroller.scrollTop < max - 1 : scroller.scrollTop > 1) {
        gesture.distance = 0;
        return;
      }
      const next = document.currentPage + direction;
      if (next < 1 || next > document.pageCount) return;
      event.preventDefault();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
      gesture.distance += Math.abs(event.deltaY) * units;
      if (gesture.distance >= 48) {
        gesture.consumed = true;
        onPageNavigate(next);
      }
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [document.viewMode, document.currentPage, document.pageCount, onPageNavigate]);

  usePointerZoom(scrollerRef, renderZoom, onPointerZoom, target => {
    if (applyProgrammaticScroll(target) == null) return;
    const measurement = measureContinuousScroll();
    if (measurement) {
      recordAnchor(measurement);
      applyWindowFromMeasurement(measurement);
    }
  });

  // 对齐方式（ISS-RDR-02）：页面宽于视口内容宽时退化为 flex-start——左缘可达、
  // 横向滚动承载宽页（旋转 90/270 / 高倍缩放不再负向横移/裁切）。CSS 的
  // `safe center` 在 Chromium flexbox 不可用（仅 grid），故按测量宽度在 JS 判定。
  // containerWidth ≤ 0（未测量 / jsdom）时保持 center（与旧行为一致）。
  const widestPageWidth = useMemo(
    () => pagePixelSizes.reduce((max, size) => Math.max(max, size.width), 0),
    [pagePixelSizes],
  );
  const layoutWidth = document.viewMode === "single" ? pixelSizeForPage(document.currentPage).width : widestPageWidth;
  const pagesFitHorizontally = containerWidth <= 0 || layoutWidth <= containerWidth;
  const isRowLayout = document.viewMode === "double";
  const viewportStyle: CSSProperties = {
    // 列布局（continuous/single/fit-width）横向居中在 alignItems；双页行布局在 justifyContent
    alignItems: isRowLayout || pagesFitHorizontally ? "center" : "flex-start",
    flexDirection: isRowLayout ? "row" : "column",
    // 连续系间距由每页 marginTop 提供（spacer 数学与 top(i) 公式严格一致）；单/双页保留 flex gap
    gap: isContinuousLike ? 0 : 18,
    justifyContent: isRowLayout && !pagesFitHorizontally ? "flex-start" : "center",
    // 宽页横向溢出时禁用 left-main 的「窗口中心线补偿」translateX（app.css）：
    // flex-start 布局下该补偿会把页面左缘推出滚动区原点（负向横移、左侧不可达）。
    // 页面收纳在容器内（居中）时保留补偿（参考态视觉不变）。
    ...(pagesFitHorizontally ? {} : { transform: "none" as const }),
  };

  // 每页 section 布局样式：宽高 = 该页 rotated viewport × renderZoom（ISS-RDR-02
  // 逐页真实比例）。不再设 maxWidth:100%——旋转/宽页的溢出由容器 safe center +
  // 横向滚动承载；也不再有 CSS rotate（旋转已进 PDF.js 单一变换）。
  const buildPageStyle = useCallback(
    (pageNumber: number): CSSProperties => {
      const size = pixelSizeForPage(pageNumber);
      return {
        alignItems: "center",
        display: "flex",
        justifyContent: "center",
        minHeight: size.height,
        marginTop: isContinuousLike ? READER_CONTINUOUS_PAGE_GAP : undefined,
        width: size.width,
      };
    },
    [pixelSizeForPage, isContinuousLike],
  );

  // spacer 保留全卷滚动空间：窗口平移时此消彼长，任一页内容坐标与总高度恒定
  const topSpacerHeight = isContinuousLike
    ? continuousTopSpacerHeight(spacerLayout, effectiveWindow.startPage)
      + continuousEdgeInset(pageHeights[0] ?? 0, viewportHeight) - READER_CONTINUOUS_PAGE_GAP
    : 0;
  const bottomSpacerHeight = isContinuousLike
    ? continuousBottomSpacerHeight(spacerLayout, effectiveWindow.endPage)
      + continuousEdgeInset(pageHeights.at(-1) ?? 0, viewportHeight) - READER_CONTINUOUS_PAGE_GAP
    : 0;

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const file = Array.from(event.dataTransfer.files).find(
      (droppedFile) => droppedFile.type === "application/pdf" || droppedFile.name.toLowerCase().endsWith(".pdf"),
    );
    if (file) {
      void onOpenFile?.(file);
    }
  }

  return (
    <main
      aria-label="PDF 阅读区"
      className="reader"
      onDragOver={(event) => event.preventDefault()}
      onDrop={handleDrop}
      ref={scrollerRef}
    >
      {showFullOcrBanner ? (
        <div className="reader__status-banner reader__status-banner--ocr-needed" role="status" aria-live="polite">
          <div className="reader__status-banner-body">
            <strong>本文档需要 OCR 后才能搜索和复制文字。</strong>
            <span>可在“批注”中拖动高亮笔标记区域，或添加便笺。需要文字层时请先用外部工具处理副本。</span>
          </div>
          {onRequestOcr ? (
            <button className="tool-button tool-button--primary" onClick={onRequestOcr} type="button">
              前往 OCR 模式
            </button>
          ) : null}
        </div>
      ) : showPartialOcrBanner ? (
        <div className="reader__status-banner reader__status-banner--ocr-partial" role="status" aria-live="polite">
          <div className="reader__status-banner-body">
            <strong>部分页面缺少可搜索文字层（扫描页）。</strong>
            <span>文字页可直接选择与搜索；扫描页需 OCR 后才能搜索。</span>
          </div>
          {onRequestOcr ? (
            <button className="tool-button tool-button--primary" onClick={onRequestOcr} type="button">
              前往 OCR 模式
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        className="reader__viewport"
        data-view-mode={document.viewMode}
        data-zoom-mode={document.zoomMode}
        ref={containerRef}
        style={viewportStyle}
      >
        {isContinuousLike ? (
          <div aria-hidden="true" data-testid="reader-top-spacer" style={{ flex: "none", height: topSpacerHeight, width: "100%" }} />
        ) : null}
        {visiblePageNumbers.map((pageNumber) => {
          const pixelSize = pixelSizeForPage(pageNumber);
          const highlights = searchState ? getSearchHighlightsForPage(searchState, pageNumber - 1) : [];
          return (
            <PdfPage
              activeHit={activeHitPageNumber === pageNumber}
              key={pageNumber}
              highlights={highlights}
              activeRectIndex={highlights.findIndex((hit) => hit.active)}
              onRevealHit={navigationRequest && navigationRequest.hitId === searchState?.activeHitId &&
                pageNumber === document.currentPage ? revealHit : undefined}
              onPageNavigate={onPageNavigate}
              pageHeight={pixelSize.height}
              pageNumber={pageNumber}
              pageStyle={buildPageStyle(pageNumber)}
              pageTextLayer={pageTextLayerFor(pageNumber)}
              pageViewport={viewportForPage(pageNumber)}
              pageWidth={pixelSize.width}
              renderPageToCanvas={renderPageToCanvas}
              renderTextLayer={renderTextLayer}
              findTextRects={findTextRects}
              getPageLinks={getPageLinks}
              searchQuery={searchState?.query ?? ""}
              rotation={rotation}
              onRetryTextProbe={onRetryTextProbe}
              viewMode={document.viewMode}
              zoom={zoomForPage(pageNumber)}
            />
          );
        })}
        {isContinuousLike ? (
          <div aria-hidden="true" data-testid="reader-bottom-spacer" style={{ flex: "none", height: bottomSpacerHeight, width: "100%" }} />
        ) : null}
      </div>
    </main>
  );
}

/** 单页渲染组件：管理 canvas 引用，渲染失败时回退到文本占位符 */
interface PdfPageProps {
  pageNumber: number;
  /** 该页旋转后的渲染像素尺寸（容器 / canvas JSX 同源，ISS-RDR-02 逐页） */
  pageWidth: number;
  pageHeight: number;
  pageStyle: CSSProperties;
  /** 该页默认 viewport（pt，含页面自身 /Rotate；搜索矩形旋转与 overlay 坐标域用） */
  pageViewport: PdfPageViewport;
  /** ISS-RDR-03：本页文字层状态（页级 gate；缺省回退文档级） */
  pageTextLayer: PageTextLayerState;
  zoom: number;
  rotation: 0 | 90 | 180 | 270;
  highlights: Array<{ id: string; active: boolean; matchText: string }>;
  /** 当前页搜索命中列表中 active 命中的下标（= 命中 matchIndex；无 active = -1） */
  activeRectIndex: number;
  onRevealHit?: (node: HTMLElement) => void;
  viewMode: ReaderState["document"] extends infer Doc
    ? Doc extends { viewMode: infer V }
      ? V
      : never
    : never;
  renderPageToCanvas?: RenderPageToCanvasFn;
  renderTextLayer?: RenderTextLayerFn;
  findTextRects?: FindTextRectsFn;
  getPageLinks?: ReadPageLinks;
  searchQuery?: string;
  /** 单页/双页模式下点击页边时翻页 */
  onPageNavigate?: (nextPage: number, withinPage?: boolean) => void;
  /** 当前页是否为搜索的 active hit；用于外框高亮 + 自动滚动 */
  activeHit?: boolean;
  /** ISS-RDR-03：重试本页文字层探测（pageIndex 0-based） */
  onRetryTextProbe?: (pageIndex: number) => void;
}

function PdfPage({
  pageNumber,
  pageWidth,
  pageHeight,
  pageStyle,
  pageViewport,
  pageTextLayer,
  zoom,
  rotation,
  highlights,
  activeRectIndex,
  onRevealHit,
  viewMode,
  renderPageToCanvas,
  renderTextLayer,
  findTextRects,
  getPageLinks,
  searchQuery,
  onPageNavigate,
  activeHit = false,
  onRetryTextProbe,
}: PdfPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  // 渲染失败标记，用于决定是否隐藏 fallback
  const [renderFailed, setRenderFailed] = useState(false);
  // 真实搜索命中矩形（pt 域，2026-08-15 替换页内文字 chips 占位）
  const [geometry, setGeometry] = useState<{ query: string; rects: TextItemRect[] } | null>(null);
  const searchRects = geometry && geometry.query === searchQuery ? geometry.rects : null;
  // active 命中矩形 DOM ref（active 变化时 scrollIntoView；2026-08-15）
  const activeRectRef = useRef<HTMLSpanElement>(null);
  // ISS-RDR-03：本页 TextLayer 渲染失败（可见 + 可重试），重试 nonce 触发 effect 重跑
  const [textLayerRenderFailed, setTextLayerRenderFailed] = useState(false);
  const [textLayerRetryNonce, setTextLayerRetryNonce] = useState(0);
  const textLayerStatus = pageTextLayer.status;
  /** 探测失败（unknown + errorMessage）≠ 未探测：badge 变重试按钮 */
  const textLayerProbeFailed = textLayerStatus === "unknown" && pageTextLayer.errorMessage != null;

  // 页码、缩放或旋转变化时重置失败状态，以便重新尝试渲染
  useEffect(() => {
    setRenderFailed(false);
  }, [pageNumber, zoom, rotation]);

  // 页码变化时清掉上一页的 TextLayer 失败标记（zoom/rotation 变化本身会重跑渲染）
  useEffect(() => {
    setTextLayerRenderFailed(false);
  }, [pageNumber]);

  // 真实搜索命中矩形：本页有命中且有查询词时按页取 pt 域矩形；失败清空。
  useEffect(() => {
    const query = searchQuery ?? "";
    if (!findTextRects || !query.trim() || highlights.length === 0) {
      setGeometry(null);
      return;
    }
    let cancelled = false;
    findTextRects(pageNumber - 1, query)
      .then((rects) => {
        if (!cancelled) {
          setGeometry({ query, rects });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGeometry(null);
        }
      });
    return () => {
      cancelled = true;
    };
    // zoom 不入依赖：矩形是 pt 域，渲染时 × zoom 定位
  }, [pageNumber, searchQuery, highlights.length, findTextRects]);

  // 矩形晚于跳页请求生成。等对应查询的实际节点就绪，才能完成页内定位。
  useEffect(() => {
    const node = activeRectRef.current;
    if (node && searchRects && activeRectIndex >= 0) onRevealHit?.(node);
  }, [activeRectIndex, onRevealHit, searchRects]);

  // ISS-QA-18：canvas 渲染成功后渲染 pdfjs 文字层（透明可选中 span）。
  // ISS-RDR-03：gate 从文档级改为**页级**——只有本页探测为 available 才渲染
  //（混合文档里文字页可选、扫描页无假文字层）；渲染失败页内可见并可重试
  //（nonce 重触发），不再静默 console.warn 了事。
  // ISS-RDR-02：rotation 进 renderTextLayer——span 与 canvas 共用同一 rotated viewport。
  useLayoutEffect(() => {
    const container = textLayerRef.current;
    if (!container || !renderTextLayer || textLayerStatus !== "available" || renderFailed) {
      return;
    }
    const pageIndex = pageNumber - 1;
    const abortController = new AbortController();
    container.dataset.layoutPending = "true";
    container.replaceChildren();
    renderTextLayer(pageIndex, container, zoom, { signal: abortController.signal, rotation }).then(
      () => {
        if (!abortController.signal.aborted) {
          delete container.dataset.layoutPending;
          setTextLayerRenderFailed(false);
        }
      },
      (error: unknown) => {
        if (isAbortError(error) || abortController.signal.aborted) {
          return;
        }
        console.warn(`[FaroPDF] 第 ${pageNumber} 页文字层渲染跳过：`, error);
        container.replaceChildren();
        delete container.dataset.layoutPending;
        setTextLayerRenderFailed(true);
      },
    );
    return () => {
      abortController.abort();
    };
  }, [pageNumber, zoom, rotation, renderTextLayer, textLayerStatus, renderFailed, textLayerRetryNonce]);

  // 在 renderRange 页面变化或 zoom/rotation 变化时触发 canvas 渲染
  // （ISS-RDR-02：rotation 随调用传入，PDF.js 内完成单一旋转变换）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !renderPageToCanvas) {
      return;
    }
    const pageIndex = pageNumber - 1; // PDF.js 页码为 1-based
    const abortController = new AbortController();
    renderPageToCanvas(pageIndex, canvas, zoom, { signal: abortController.signal, rotation })
      .then(() => {
        if (!abortController.signal.aborted) {
          setRenderFailed(false);
        }
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          return;
        }
        if (!abortController.signal.aborted) {
          console.error(`[FaroPDF] 渲染第 ${pageNumber} 页失败:`, error);
          setRenderFailed(true);
        }
      });
    return () => {
      abortController.abort();
    };
  }, [pageNumber, zoom, rotation, renderPageToCanvas]);

  // ISS-RDR-01：当前页判定移至 DocumentReader 的滚动中心线规则（任意缩放可用），
  // 每页一个 IntersectionObserver（threshold 0.5，高倍缩放下结构性失效）已移除。

  const showCanvas = !!renderPageToCanvas && !renderFailed;

  // 单页/双页模式下，点击页边空白时翻到下一页（点击左半 → 上一页，右半 → 下一页）。
  // 两种情况不翻页（ISS-QA-24）：
  // 1) 刚完成文字拖选（mouseup 后的 click）——翻页立即销毁选区，体感「选不中文字」；
  // 2) 点击落在 pdfjs 文字层 span 上——点文字交给选择/定位，只让空白区域翻页。
  function handlePageClick(event: React.MouseEvent<HTMLElement>) {
    if (viewMode !== "single" && viewMode !== "double") {
      return;
    }
    if (event.target instanceof Element && event.target.closest("button")) {
      return;
    }
    if (!onPageNavigate) {
      return;
    }
    const selection = typeof window === "undefined" ? undefined : window.getSelection?.();
    if (selection && !selection.isCollapsed) {
      return;
    }
    if (
      textLayerRef.current &&
      event.target instanceof Node &&
      textLayerRef.current.contains(event.target)
    ) {
      return;
    }
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const step = viewMode === "double" ? 2 : 1;
    if (x < rect.width / 2) {
      onPageNavigate(Math.max(1, pageNumber - step));
    } else {
      onPageNavigate(pageNumber + step);
    }
  }

  // ISS-RDR-02：搜索矩形随阅读旋转到用户视角（与 canvas 同一 rotated viewport 域），
  // 再 × zoom 定位；pt 域缓存不动，旋转在渲染期变换——来回旋转不累积误差。
  // ISS-RDR-03：rotateRectToRotation 只回几何字段，matchIndex 随行携带——
  // 跨 item 命中产出多个同 matchIndex 矩形，active 按 matchIndex 标记。
  const rotatedSearchRects = useMemo(
    () => (searchRects ?? []).map((rect) => ({
      matchIndex: rect.matchIndex,
      rect: rotateRectToRotation(rect, pageViewport.width, pageViewport.height, rotation),
    })),
    [searchRects, pageViewport, rotation],
  );
  const firstActiveRectIndex = rotatedSearchRects.findIndex((r) => r.matchIndex === activeRectIndex);

  return (
    <section
      aria-label={`第 ${pageNumber} 页`}
      className="pdf-page"
      data-active-hit={activeHit ? "true" : undefined}
      data-page-number={pageNumber}
      data-rotation={rotation}
      onClick={handlePageClick}
      ref={sectionRef}
      style={pageStyle}
    >
      <div className="page-container" style={{ width: pageWidth, height: pageHeight, position: "relative", zIndex: 0 }}>
        {/* 真实 PDF canvas 渲染层。不预设 width/height 属性（ISS-RDR-02，审计 §5
            隐患）：尺寸（backing × DPR + CSS px）完全由 pdfReaderService 渲染时
            命令式写入——若 JSX 预设，registry 补全引起的重渲染会把 React 属性值
            重新写回 canvas.width，清掉 Retina 的 ×DPR backing store。 */}
        {showCanvas && (
          <canvas
            ref={canvasRef}
            style={{ display: "block", zIndex: 0, position: "relative" }}
          />
        )}
        {/* ISS-QA-18：pdfjs 文字层（透明可选中 span），与 canvas CSS 尺寸同域对齐；
            ISS-RDR-03：页级 gate——本页 textLayerStatus=available 才渲染
            （扫描页 fail-closed 不出层，混合文档文字页仍可选）。 */}
        {showCanvas && renderTextLayer && textLayerStatus === "available" && (
          <div className="pdf-text-layer" ref={textLayerRef} />
        )}
        {showCanvas && pageViewport.pageIndex === pageNumber - 1 &&
          <PageMarks view={pageViewport} rotation={rotation} />}
        {showCanvas && getPageLinks && onPageNavigate && (
          <InternalPageLinks read={getPageLinks} pageIndex={pageNumber - 1} viewport={pageViewport}
            rotation={rotation} zoom={zoom} onNavigate={onPageNavigate} />
        )}
        {/* ISS-RDR-03：本页 TextLayer 渲染失败——页内可见 + 重试入口（单页失败
            不拖垮阅读；重试 = 清失败标记 + nonce 重触发渲染 effect）。 */}
        {textLayerRenderFailed && showCanvas && renderTextLayer && textLayerStatus === "available" ? (
          <div
            className="pdf-page__text-layer-error"
            data-testid={`text-layer-error-${pageNumber}`}
            role="status"
            style={{
              alignItems: "center",
              background: "rgba(120, 60, 10, 0.92)",
              borderRadius: 6,
              bottom: 8,
              color: "#fff",
              columnGap: 8,
              display: "flex",
              fontSize: 12,
              left: "50%",
              padding: "4px 10px",
              position: "absolute",
              transform: "translateX(-50%)",
              zIndex: 3,
            }}
          >
            <span>第 {pageNumber} 页文字层渲染失败</span>
            <button
              aria-label={`重试第 ${pageNumber} 页文字层渲染`}
              data-testid={`text-layer-render-retry-${pageNumber}`}
              onClick={() => {
                setTextLayerRenderFailed(false);
                setTextLayerRetryNonce((nonce) => nonce + 1);
              }}
              type="button"
            >
              重试
            </button>
          </div>
        ) : null}
        {/* 真实搜索命中矩形层（pt × zoom 定位；ISS-RDR-03 字符级 + 跨 item 多矩形，
            matchIndex 与命中列表对齐）。在文字层之下：高亮垫底、透明文字与选区叠加其上。 */}
        {highlights.length > 0 && (
          <div
            aria-label={`第 ${pageNumber} 页搜索高亮`}
            className="page-search-rects"
            data-testid={`page-search-rects-${pageNumber}`}
          >
            {rotatedSearchRects.map(({ matchIndex, rect }, index) => {
              const active = matchIndex === activeRectIndex;
              // activeRectRef 挂在 active 命中的首个矩形上（跨 item 命中多矩形只滚第一个）
              return (
                <span
                  aria-current={active ? "true" : undefined}
                  className={"page-search-rect" + (active ? " is-active" : "")}
                  key={`${pageNumber}-rect-${index}`}
                  ref={index === firstActiveRectIndex ? activeRectRef : null}
                  style={{
                    height: rect.height * zoom,
                    left: rect.x * zoom,
                    position: "absolute",
                    top: rect.y * zoom,
                    width: rect.width * zoom,
                  }}
                />
              );
            })}
          </div>
        )}
        {/* 透明但仍在画布下方的占位会撑大滚动范围。成功时退出布局，失败重试留在纸张内。 */}
        <div
          className="empty-state"
          hidden={showCanvas && !textLayerProbeFailed}
          style={showCanvas && textLayerProbeFailed ? { position: "absolute", bottom: 8, insetInline: 0, zIndex: 3 } : undefined}
        >
          {!showCanvas && (
            <>
              <p className="empty-state__title">第 {pageNumber} 页</p>
              <p className="empty-state__body">
                {pageWidth} x {pageHeight} · 文字层{textLayerStatusLabels[textLayerStatus]}
              </p>
            </>
          )}
          {/* ISS-RDR-03：真·页级 badge——混合文档里扫描页显示缺失、文字页显示可用；
              探测失败（读取异常）时 badge 变重试按钮，失败可见且可重试。 */}
          {textLayerProbeFailed ? (
            <button
              aria-label={`重试读取第 ${pageNumber} 页文字层状态`}
              className={`pdf-page__text-layer-badge pdf-page__text-layer-badge--${textLayerStatus}`}
              data-testid={`text-layer-badge-${pageNumber}`}
              disabled={!onRetryTextProbe}
              onClick={() => onRetryTextProbe?.(pageNumber - 1)}
              title={pageTextLayer.errorMessage}
              type="button"
            >
              读取失败 · 重试
            </button>
          ) : (
            <p
              aria-label={`第 ${pageNumber} 页文字层状态`}
              className={`pdf-page__text-layer-badge pdf-page__text-layer-badge--${textLayerStatus}`}
              data-testid={`text-layer-badge-${pageNumber}`}
            >
              {textLayerStatusLabels[textLayerStatus]}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}
