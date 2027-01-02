import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ReaderState } from "../../modules/reader/readerState";
import type { PdfDocumentState } from "../../shared/pdf/types";
import {
  continuousCurrentPageFromCenterline,
  buildContinuousPageLayout,
  continuousScrollTopForPage,
} from "../../modules/reader/virtualization";
import { createReadingPositions } from "../../modules/reader/readingPositions";
import { createMemoryReaderSessionStorage } from "../../modules/reader/readerSessionStorage";
import { calculateFitWidthZoom } from "../../modules/reader/viewMode";
import { ReaderCanvas, type RenderPageToCanvasFn, type RenderTextLayerFn } from "./ReaderCanvas";

const baseDocument: PdfDocumentState = {
  documentId: "doc-1",
  path: "/case/x.pdf",
  name: "x.pdf",
  fingerprint: "fp-canvas",
  pageCount: 5,
  currentPage: 1,
  zoom: 1,
  zoomMode: "custom", viewMode: "continuous",
  rotation: 0,
  dirty: false,
  textLayerStatus: "available",
  ocrStatus: "not-needed",
};

function makeState(overrides: Partial<ReaderState> & { document?: PdfDocumentState | null } = {}): ReaderState {
  const document = overrides.document === undefined ? baseDocument : overrides.document;
  return {
    defaults: { zoomMode: "custom", viewMode: "continuous", zoom: 1 },
    document,
    errorMessage: undefined,
    pageViewports: [{ height: 792, pageIndex: 0, rotation: 0, scale: 1, width: 612 }],
    renderRange: {
      endPage: document?.pageCount ?? 0,
      pageNumbers: document ? Array.from({ length: document.pageCount }, (_, i) => i + 1) : [],
      startPage: 1,
    },
    status: "ready",
    ...overrides,
  } as ReaderState;
}

describe("ReaderCanvas 阅读深化", () => {
  let originalResizeObserver: typeof ResizeObserver | undefined;
  beforeEach(() => {
    // jsdom 没有 ResizeObserver；注入一个空实现以满足 useLayoutEffect
    originalResizeObserver = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
      observe() {
        return;
      }
      unobserve() {
        return;
      }
      disconnect() {
        return;
      }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = originalResizeObserver;
  });

  test("fit-width 缩放在 data-zoom-mode 上标记，effective 缩放由容器宽度驱动", () => {
    const state = makeState({ document: { ...baseDocument, viewMode: "continuous", zoomMode: "fit-width", zoom: 0.5 } });
    render(<ReaderCanvas readerState={state} />);

    const viewport = document.querySelector(".reader__viewport");
    expect(viewport).toHaveAttribute("data-zoom-mode", "fit-width");
  });

  test("fit-page 在 OCR 提示条挂载完成的同次布局即扣除其高度，后续不延迟改变文字层倍率", () => {
    const onZoomComputed = vi.fn();
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("reader") ? 716 : 0;
    });
    const originalRect = Element.prototype.getBoundingClientRect;
    const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.classList.contains("reader__status-banner") ? new DOMRect(0, 0, 1200, 60) : originalRect.call(this);
    });
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains("reader__viewport")) {
          // A stable viewport width; adding the banner changes only the available height.
          this.callback([{ target, contentRect: new DOMRect(0, 0, 1200, 0) } as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const document = { ...baseDocument, pageCount: 2, zoomMode: "fit-page" as const };
      const initial = makeState({ document, pageTextLayers: [{ status: "available" }, { status: "unknown" }] });
      const { rerender } = render(<ReaderCanvas readerState={initial} onZoomComputed={onZoomComputed} />);
      const before = onZoomComputed.mock.lastCall?.[1] as number;
      expect(before).toBeGreaterThan(0);
      rerender(<ReaderCanvas readerState={makeState({
        document: { ...document, textLayerStatus: "partial", ocrStatus: "needed" },
        pageTextLayers: [{ status: "available" }, { status: "missing" }],
      })} onZoomComputed={onZoomComputed} />);
      expect(screen.getByText("部分页面缺少可搜索文字层（扫描页）。")).toBeInTheDocument();
      const after = onZoomComputed.mock.lastCall?.[1] as number;
      expect(before - after).toBeCloseTo(60 / 792, 5);
      // An unrelated state render must not be required to finally apply the banner height.
      const calls = onZoomComputed.mock.calls.length;
      rerender(<ReaderCanvas readerState={makeState({
        document: { ...document, dirty: true, textLayerStatus: "partial", ocrStatus: "needed" },
        pageTextLayers: [{ status: "available" }, { status: "missing" }],
      })} onZoomComputed={onZoomComputed} />);
      expect(onZoomComputed.mock.calls.length).toBe(calls);
    } finally {
      height.mockRestore();
      box.mockRestore();
    }
  });

  test("double 模式按 viewMode=double 渲染", () => {
    const state = makeState({
      document: { ...baseDocument, viewMode: "double", currentPage: 3 },
      renderRange: { endPage: 4, pageNumbers: [3, 4], startPage: 3 },
    });
    render(<ReaderCanvas readerState={state} />);

    expect(document.querySelector(".reader__viewport")).toHaveAttribute("data-view-mode", "double");
  });

  test("single 模式只渲染当前页", () => {
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 2 },
      renderRange: { endPage: 5, pageNumbers: [1, 2, 3, 4, 5], startPage: 1 },
    });
    render(<ReaderCanvas readerState={state} />);

    const pages = screen.getAllByLabelText(/^第 \d+ 页$/);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toHaveAttribute("data-page-number", "2");
  });

  test("rotation 通过 data-rotation 暴露，并作为单一变换传给渲染管线（无 CSS rotate）", async () => {
    const renderPageToCanvas = vi.fn<RenderPageToCanvasFn>(async () => undefined);
    const renderTextLayer = vi.fn<RenderTextLayerFn>(async () => undefined);
    const state = makeState({ document: { ...baseDocument, rotation: 90, viewMode: "single", currentPage: 1 } });
    render(
      <ReaderCanvas
        renderPageToCanvas={renderPageToCanvas}
        renderTextLayer={renderTextLayer}
        readerState={state}
      />,
    );
    const page1 = screen.getByLabelText("第 1 页");
    expect(page1).toHaveAttribute("data-rotation", "90");
    // ISS-RDR-02：旋转进入 PDF.js getViewport({scale,rotation}) 单一变换，
    // section 不再挂 CSS rotate（容器/canvas/文字层共享同一 rotated viewport）。
    expect(page1.style.transform).toBe("");
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(renderPageToCanvas).toHaveBeenCalled();
        const renderOptions = renderPageToCanvas.mock.calls[0]?.[3] as { rotation?: number } | undefined;
        expect(renderOptions?.rotation).toBe(90);
        const textLayerOptions = renderTextLayer.mock.calls[0]?.[3] as { rotation?: number } | undefined;
        expect(textLayerOptions?.rotation).toBe(90);
        resolve();
      }, 0);
    });
  });

  test("rotation=90 时容器宽高对调（rotated viewport 布局盒，612×792 → 792×612 × 倍率）", () => {
    const state = makeState({ document: { ...baseDocument, rotation: 90 } });
    render(<ReaderCanvas readerState={state} />);
    const page1 = screen.getByLabelText("第 1 页");
    const container = page1.querySelector<HTMLElement>(".page-container");
    expect(container).not.toBeNull();
    const expectedWidth = 792;
    const expectedHeight = 612;
    expect(container?.style.width).toBe(`${expectedWidth}px`);
    expect(container?.style.height).toBe(`${expectedHeight}px`);
  });

  test("旋转变化清零水平 scrollLeft；缩放变化不清零（宽页旋转复位无负向横移残留）", () => {
    const state = makeState();
    const { rerender } = render(<ReaderCanvas readerState={state} />);
    const main = readerMain();
    // 模拟旋转期浏览器 scroll-anchoring 遗留的水平偏移（src 中无别处写 scrollLeft）
    main.scrollLeft = 250;
    rerender(<ReaderCanvas readerState={makeState({ document: { ...baseDocument, rotation: 90 } })} />);
    expect(main.scrollLeft, "旋转（含复位）链路上水平位置必须回左 origin").toBe(0);

    // 缩放不改页面纵横比：水平位置不归属旋转残留清除，保持用户偏移
    main.scrollLeft = 120;
    rerender(
      <ReaderCanvas readerState={makeState({ document: { ...baseDocument, rotation: 90, zoom: 2 } })} />,
    );
    expect(main.scrollLeft, "缩放变化不得清零水平 scrollLeft").toBe(120);
  });

  test("混合尺寸：逐页 viewport registry 驱动每页容器真实宽高（不再首页复制全卷）", () => {
    const state = makeState({
      document: { ...baseDocument, pageCount: 3, zoomMode: "custom", viewMode: "continuous" },
      pageViewports: [
        { pageIndex: 0, width: 595.28, height: 841.89, rotation: 0, scale: 1 },
        { pageIndex: 1, width: 841.89, height: 595.28, rotation: 0, scale: 1 },
        { pageIndex: 2, width: 612, height: 792, rotation: 0, scale: 1 },
      ],
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    render(<ReaderCanvas readerState={state} />);
    const containerFor = (pageNumber: number) =>
      document.querySelector<HTMLElement>(`.pdf-page[data-page-number="${pageNumber}"] .page-container`);
    const scale = 1;
    expect(containerFor(1)?.style.width).toBe(`${Math.round(595.28 * scale)}px`);
    expect(containerFor(1)?.style.height).toBe(`${Math.round(841.89 * scale)}px`);
    expect(containerFor(2)?.style.width).toBe(`${Math.round(841.89 * scale)}px`);
    expect(containerFor(2)?.style.height).toBe(`${Math.round(595.28 * scale)}px`);
    expect(containerFor(3)?.style.width).toBe(`${Math.round(612 * scale)}px`);
    expect(containerFor(3)?.style.height).toBe(`${Math.round(792 * scale)}px`);
  });

  test("registry 未就绪时（单元素 pageViewports）以首页尺寸兜底全卷（降级 = 旧行为）", () => {
    const state = makeState({
      document: { ...baseDocument, pageCount: 3 },
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    render(<ReaderCanvas readerState={state} />);
    const scale = 1;
    for (const pageNumber of [1, 2, 3]) {
      const container = document.querySelector<HTMLElement>(`.pdf-page[data-page-number="${pageNumber}"] .page-container`);
      expect(container?.style.width).toBe(`${Math.round(612 * scale)}px`);
      expect(container?.style.height).toBe(`${Math.round(792 * scale)}px`);
    }
  });

  test("键盘 PageDown 调用 onPageNavigate(currentPage + 1)", async () => {
    const onPageNavigate = vi.fn();
    const state = makeState({ document: { ...baseDocument, currentPage: 2 } });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);

    await userEvent.keyboard("{PageDown}");
    expect(onPageNavigate).toHaveBeenCalledWith(3);
  });

  test("键盘 PageUp 调用 onPageNavigate(currentPage - 1)", async () => {
    const onPageNavigate = vi.fn();
    const state = makeState({ document: { ...baseDocument, currentPage: 2 } });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);

    await userEvent.keyboard("{PageUp}");
    expect(onPageNavigate).toHaveBeenCalledWith(1);
  });

  test("键盘 ArrowRight 在 double 模式下步进 2 页", async () => {
    const onPageNavigate = vi.fn();
    const state = makeState({ document: { ...baseDocument, viewMode: "double", currentPage: 2 } });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);

    await userEvent.keyboard("{ArrowRight}");
    expect(onPageNavigate).toHaveBeenCalledWith(4);
  });

  test("renderPageToCanvas 在每个 PdfPage 渲染时被调用", () => {
    const renderPageToCanvas = vi.fn<RenderPageToCanvasFn>(async () => undefined);
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1, zoom: 1.5 },
      renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
    });
    render(<ReaderCanvas renderPageToCanvas={renderPageToCanvas} readerState={state} />);
    // canvas 渲染发生在 useEffect 内；通过 setTimeout 推到下一帧
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(renderPageToCanvas).toHaveBeenCalled();
        expect(renderPageToCanvas.mock.calls[0]?.[2]).toBeCloseTo(1.5);
        resolve();
      }, 0);
    });
  });

  test("重新渲染同一页时中止上一轮 canvas 渲染", async () => {
    const firstRender = new Promise<void>(() => undefined);
    const renderPageToCanvas = vi.fn(() => firstRender) as unknown as ReturnType<typeof vi.fn> & RenderPageToCanvasFn;
    const firstState = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1, zoom: 1 },
      renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
    });
    const nextState = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1, zoom: 1.25 },
      renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
    });

    const { rerender } = render(<ReaderCanvas renderPageToCanvas={renderPageToCanvas} readerState={firstState} />);
    await vi.waitFor(() => expect(renderPageToCanvas).toHaveBeenCalledTimes(1));
    const firstOptions = renderPageToCanvas.mock.calls[0]?.[3] as { signal?: AbortSignal } | undefined;

    rerender(<ReaderCanvas renderPageToCanvas={renderPageToCanvas} readerState={nextState} />);

    await vi.waitFor(() => expect(renderPageToCanvas).toHaveBeenCalledTimes(2));
    expect(firstOptions?.signal?.aborted).toBe(true);
    const secondOptions = renderPageToCanvas.mock.calls[1]?.[3] as { signal?: AbortSignal } | undefined;
    expect(secondOptions?.signal?.aborted).toBe(false);
  });

  test.each(["continuous", "single"] as const)("%s 模式只挂载文档页，末尾不附调试卡", (viewMode) => {
    render(<ReaderCanvas readerState={makeState({ document: { ...baseDocument, viewMode } })} />);
    expect(mountedPageNumbers().length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".pdf-page")).toHaveLength(mountedPageNumbers().length);
    expect(screen.queryByText(/当前渲染/)).not.toBeInTheDocument();
  });

  test("ocrStatus=needed 时显示 OCR-needed 提示条，onRequestOcr 回调被调用", async () => {
    const onRequestOcr = vi.fn();
    const state = makeState({
      document: { ...baseDocument, ocrStatus: "needed" },
    });
    render(<ReaderCanvas onRequestOcr={onRequestOcr} readerState={state} />);

    const banner = screen.getByRole("status");
    expect(banner).toHaveClass("reader__status-banner--ocr-needed");
    const button = within(banner).getByRole("button", { name: "前往 OCR 模式" });
    await userEvent.click(button);
    expect(onRequestOcr).toHaveBeenCalledTimes(1);
  });

  test("ocrStatus=not-needed 时不显示 OCR-needed 提示条", () => {
    const state = makeState({ document: { ...baseDocument, ocrStatus: "not-needed" } });
    render(<ReaderCanvas readerState={state} />);
    expect(document.querySelector(".reader__status-banner--ocr-needed")).toBeNull();
  });

  test("ocrStatus=needed 但未传 onRequestOcr 时不暴露冻结入口", () => {
    const state = makeState({ document: { ...baseDocument, ocrStatus: "needed" } });
    render(<ReaderCanvas readerState={state} />);
    expect(screen.queryByRole("button", { name: "前往 OCR 模式" })).not.toBeInTheDocument();
    expect(screen.getByText("本文档需要 OCR 后才能搜索和复制文字。")).toBeInTheDocument();
    expect(screen.getByText("可在“批注”中拖动高亮笔标记区域，或添加便笺。需要文字层时请先用外部工具处理副本。")).toBeInTheDocument();
  });

  test("每个 PdfPage 渲染 text-layer-badge 徽章", () => {
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1 },
      renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
    });
    render(<ReaderCanvas readerState={state} />);
    const badge = screen.getByTestId("text-layer-badge-1");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass("pdf-page__text-layer-badge--available");
  });

  /* ───────── ISS-RDR-03 逐页文字层状态 / 混合扫描件 ───────── */

  describe("ISS-RDR-03 逐页文字层 gate（fixture A：页 1 扫描、页 2 文字）", () => {
    test("文字页渲染 TextLayer，扫描页无假文字层（页级 gate 取代文档级）", async () => {
      const renderTextLayer = vi.fn<RenderTextLayerFn>(async () => undefined);
      const state = makeState({
        document: { ...baseDocument, pageCount: 2, textLayerStatus: "partial" },
        pageTextLayers: [{ status: "missing" }, { status: "available", charCount: 420 }],
        renderRange: { endPage: 2, pageNumbers: [1, 2], startPage: 1 },
      });
      render(
        <ReaderCanvas
          renderPageToCanvas={vi.fn(async () => undefined)}
          renderTextLayer={renderTextLayer}
          readerState={state}
        />,
      );
      const page1 = screen.getByLabelText("第 1 页");
      const page2 = screen.getByLabelText("第 2 页");
      // 扫描页：无文字层 DOM、无假「可用」badge
      expect(page1.querySelector(".pdf-text-layer")).toBeNull();
      expect(screen.getByTestId("text-layer-badge-1")).toHaveTextContent("缺失");
      // 文字页：文字层容器挂载，渲染函数以页 2 的 pageIndex 调用
      expect(page2.querySelector(".pdf-text-layer")).not.toBeNull();
      expect(screen.getByTestId("text-layer-badge-2")).toHaveTextContent("可用");
      await vi.waitFor(() => {
        expect(renderTextLayer).toHaveBeenCalledWith(1, expect.any(HTMLElement), expect.any(Number), expect.anything());
      });
      expect(renderTextLayer).not.toHaveBeenCalledWith(0, expect.any(HTMLElement), expect.any(Number), expect.anything());
    });

    test("页级状态缺省时回退文档级值（旧行为兼容：available 文档所有页渲染文字层）", async () => {
      const renderTextLayer = vi.fn<RenderTextLayerFn>(async () => undefined);
      const state = makeState({
        document: { ...baseDocument, pageCount: 2 },
        renderRange: { endPage: 2, pageNumbers: [1, 2], startPage: 1 },
      });
      render(
        <ReaderCanvas
          renderPageToCanvas={vi.fn(async () => undefined)}
          renderTextLayer={renderTextLayer}
          readerState={state}
        />,
      );
      expect(screen.getByTestId("text-layer-badge-1")).toHaveTextContent("可用");
      expect(screen.getByTestId("text-layer-badge-2")).toHaveTextContent("可用");
      await vi.waitFor(() => {
        expect(renderTextLayer).toHaveBeenCalledTimes(2);
      });
    });

    test("探测失败页 badge 变重试按钮，点击触发 onRetryTextProbe(pageIndex)", async () => {
      const onRetryTextProbe = vi.fn();
      const state = makeState({
        document: { ...baseDocument, viewMode: "single", currentPage: 1, textLayerStatus: "partial" },
        pageTextLayers: [{ status: "unknown", errorMessage: "boom" }],
        renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
      });
      const onPageNavigate = vi.fn();
      render(<ReaderCanvas onRetryTextProbe={onRetryTextProbe} onPageNavigate={onPageNavigate} readerState={state} renderPageToCanvas={vi.fn(async () => undefined)} />);
      const badge = screen.getByTestId("text-layer-badge-1");
      expect(badge).toBeVisible();
      expect(badge).toHaveTextContent("读取失败 · 重试");
      await userEvent.click(badge);
      expect(onRetryTextProbe).toHaveBeenCalledWith(0);
      expect(onPageNavigate).not.toHaveBeenCalled();
    });

    test("TextLayer 渲染失败页内可见且可重试（nonce 重触发渲染）", async () => {
      let shouldFail = true;
      const renderTextLayer = vi.fn<RenderTextLayerFn>(async () => {
        if (shouldFail) {
          throw new Error("textlayer render failed");
        }
      });
      const state = makeState({
        document: { ...baseDocument, viewMode: "single", currentPage: 1 },
        renderRange: { endPage: 1, pageNumbers: [1], startPage: 1 },
      });
      render(
        <ReaderCanvas
          renderPageToCanvas={vi.fn(async () => undefined)}
          renderTextLayer={renderTextLayer}
          readerState={state}
        />,
      );
      const errorChip = await screen.findByTestId("text-layer-error-1");
      expect(errorChip).toHaveTextContent("文字层渲染失败");
      expect(renderTextLayer).toHaveBeenCalledTimes(1);

      shouldFail = false;
      await userEvent.click(screen.getByTestId("text-layer-render-retry-1"));
      await vi.waitFor(() => {
        expect(renderTextLayer).toHaveBeenCalledTimes(2);
      });
      await vi.waitFor(() => {
        expect(screen.queryByTestId("text-layer-error-1")).not.toBeInTheDocument();
      });
    });

    test("聚合 partial（探测完成）显示部分缺失 OCR banner；纯 missing 仍是强 banner", () => {
      const partialState = makeState({
        document: { ...baseDocument, pageCount: 2, textLayerStatus: "partial", ocrStatus: "needed" },
        pageTextLayers: [{ status: "missing" }, { status: "available", charCount: 420 }],
        renderRange: { endPage: 2, pageNumbers: [1, 2], startPage: 1 },
      });
      const { unmount } = render(<ReaderCanvas readerState={partialState} />);
      const partialBanner = screen.getByRole("status");
      expect(partialBanner).toHaveClass("reader__status-banner--ocr-partial");
      expect(partialBanner).toHaveTextContent("部分页面缺少可搜索文字层");
      unmount();

      const missingState = makeState({
        document: { ...baseDocument, textLayerStatus: "missing", ocrStatus: "needed" },
      });
      render(<ReaderCanvas readerState={missingState} />);
      expect(screen.getByRole("status")).toHaveClass("reader__status-banner--ocr-needed");
    });

    test("探测未完成时不显示 partial banner（避免正常文档开卷闪烁误导）", () => {
      const state = makeState({
        document: { ...baseDocument, pageCount: 2, textLayerStatus: "partial" },
        // 页 2 仍 unknown 且无 errorMessage → 探测进行中
        pageTextLayers: [{ status: "available", charCount: 10 }, { status: "unknown" }],
        renderRange: { endPage: 2, pageNumbers: [1, 2], startPage: 1 },
      });
      render(<ReaderCanvas readerState={state} />);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
  });

  test("active hit 对应页加 data-active-hit=true，其他页不加", () => {
    const state = makeState({ document: { ...baseDocument, zoomMode: "custom", viewMode: "continuous", currentPage: 2 } });
    const searchState = {
      query: "foo",
      normalizedQuery: "foo",
      status: "ready" as const,
      hits: [],
      indexedPageIndexes: [0, 1, 2, 3, 4],
      pendingPageCount: 0,
      textLayerStatus: "available" as const,
      ocrHint: null,
      activeHitId: "hit-2",
      activeHit: { id: "hit-2", pageIndex: 1, pageNumber: 2, matchIndex: 0, range: { start: 0, end: 3 }, matchText: "foo", snippet: "foo bar" },
    };
    // 使用包含 2 页的 renderRange
    const stateWith2 = {
      ...state,
      renderRange: { endPage: 2, pageNumbers: [1, 2], startPage: 1 },
    };
    render(<ReaderCanvas readerState={stateWith2} searchState={searchState} />);
    const page1 = screen.getByLabelText("第 1 页");
    const page2 = screen.getByLabelText("第 2 页");
    expect(page1).not.toHaveAttribute("data-active-hit");
    expect(page2).toHaveAttribute("data-active-hit", "true");
  });
});

describe("ReaderCanvas 加载失败错误态（ISS-NEW-M M5）", () => {
  test("status==='error' 渲染 ReaderErrorScreen 而非 WelcomeScreen dropzone", () => {
    const state = makeState({
      document: null,
      status: "error",
      errorMessage: "PDF 解析失败，文件可能已损坏或不是有效 PDF。",
    });
    render(<ReaderCanvas readerState={state} />);

    expect(screen.getByTestId("reader-error-screen")).toBeInTheDocument();
    expect(screen.getByText("无法打开此 PDF")).toBeInTheDocument();
    // 不渲染空态 WelcomeScreen 的 dropzone
    expect(screen.queryByTestId("welcome-dropzone")).not.toBeInTheDocument();
  });

  test("status==='error' 时 errorMessage 回退到兜底文案", () => {
    const state = makeState({ document: null, status: "error", errorMessage: undefined });
    render(<ReaderCanvas readerState={state} />);
    expect(screen.getByTestId("reader-error-message")).toHaveTextContent("无法打开此 PDF。");
  });

  test("status==='error' 时「重新选择文件」按钮点击触发 file input", () => {
    const onOpenFile = vi.fn();
    const state = makeState({
      document: null,
      status: "error",
      errorMessage: "损坏",
    });
    render(<ReaderCanvas onOpenFile={onOpenFile} readerState={state} />);
    const input = screen.getByTestId("reader-error-file-input") as HTMLInputElement;
    const clickSpy = vi.spyOn(input, "click");
    fireEvent.click(screen.getByTestId("reader-error-retry"));
    expect(clickSpy).toHaveBeenCalledOnce();
  });
});

describe("ReaderCanvas 单/双页点击翻页守卫（ISS-QA-24）", () => {
  let originalResizeObserver: typeof ResizeObserver | undefined;
  beforeEach(() => {
    originalResizeObserver = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
      observe() {
        return;
      }
      unobserve() {
        return;
      }
      disconnect() {
        return;
      }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  function mockSelection(collapsed: boolean) {
    const getSelection = vi.fn(() => ({ isCollapsed: collapsed, rangeCount: collapsed ? 0 : 1 }));
    Object.defineProperty(window, "getSelection", { configurable: true, value: getSelection });
    return getSelection;
  }

  test("适合宽度属于连续滚动，点击空白不翻页", () => {
    mockSelection(true);
    const onPageNavigate = vi.fn();
    const state = makeState({ document: { ...baseDocument, viewMode: "continuous", zoomMode: "fit-width", currentPage: 1 } });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);
    fireEvent.click(screen.getByLabelText("第 1 页"));
    expect(onPageNavigate).not.toHaveBeenCalled();
  });

  test("single 模式点击空白仍翻页（右半 → 下一页）", () => {
    mockSelection(true);
    const onPageNavigate = vi.fn();
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1 },
      renderRange: { endPage: 5, pageNumbers: [1, 2, 3, 4, 5], startPage: 1 },
    });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);
    fireEvent.click(screen.getByLabelText("第 1 页"));
    expect(onPageNavigate).toHaveBeenCalledWith(2);
  });

  test("single 模式刚完成文字拖选时点击不翻页（选区保护）", () => {
    mockSelection(false);
    const onPageNavigate = vi.fn();
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1 },
      renderRange: { endPage: 5, pageNumbers: [1, 2, 3, 4, 5], startPage: 1 },
    });
    render(<ReaderCanvas onPageNavigate={onPageNavigate} readerState={state} />);
    fireEvent.click(screen.getByLabelText("第 1 页"));
    expect(onPageNavigate).not.toHaveBeenCalled();
  });

  test("点击落在 pdfjs 文字层 span 上不翻页（交给文字选择）", () => {
    mockSelection(true);
    const onPageNavigate = vi.fn();
    const renderTextLayer = vi.fn(async () => undefined);
    const state = makeState({
      document: { ...baseDocument, viewMode: "single", currentPage: 1 },
      renderRange: { endPage: 5, pageNumbers: [1, 2, 3, 4, 5], startPage: 1 },
    });
    render(
      <ReaderCanvas
        onPageNavigate={onPageNavigate}
        readerState={state}
        renderPageToCanvas={vi.fn(async () => undefined)}
        renderTextLayer={renderTextLayer}
      />,
    );
    const page = screen.getByLabelText("第 1 页");
    const layer = page.querySelector(".pdf-text-layer");
    expect(layer).not.toBeNull();
    // 点击事件 target 模拟落在文字层容器内（span 的父级）
    fireEvent.click(page, { target: layer });
    expect(onPageNavigate).not.toHaveBeenCalled();
  });
});

/* ───────────── ISS-RDR-01 连续阅读虚拟化（spacer / 滚动窗口 / 中心线 / 跳页合同） ───────────── */

/**
 * jsdom 无布局：以「虚拟滚动引擎」模拟真实浏览器的滚动几何 ——
 * 页面按布局公式定位（rect.top = 内容坐标 − scrollTop），scroller 暴露
 * clientHeight / scrollHeight / scrollTop（带钳制）。组件的测量、窗口推导、
 * 跳页写 scrollTop 都走这套数据，验证的是接线而非公式本身（公式在 virtualization.test.ts）。
 */
function installVirtualScroller(
  scroller: HTMLElement,
  { pageCount, pageHeight, pageHeights }: {
    pageCount: number;
    pageHeight?: number;
    pageHeights?: number[];
  },
) {
  const gap = 18;
  // 逐页高度：显式传入用 pageHeights（ISS-RDR-02 混合尺寸），否则统一 pageHeight。
  const heights = pageHeights ?? Array<number>(pageCount).fill(pageHeight ?? 0);
  const viewportHeight = 740;
  const firstPageTop = Math.max(gap, Math.ceil((viewportHeight - heights[0]) / 2));
  const tops = new Array<number>(pageCount);
  {
    let cursor = firstPageTop;
    for (let index = 0; index < pageCount; index += 1) {
      tops[index] = cursor;
      cursor += heights[index] + gap;
    }
  }
  const pagesBottom = pageCount > 0 ? tops[pageCount - 1] + heights[pageCount - 1] : firstPageTop;
  const scrollHeight = pagesBottom + Math.max(gap, Math.ceil((viewportHeight - heights[pageCount - 1]) / 2));
  const maxScroll = Math.max(0, scrollHeight - viewportHeight);
  let virtualScroll = 0;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewportHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => virtualScroll,
    set: (value: number) => {
      virtualScroll = Math.min(Math.max(value, 0), maxScroll);
    },
  });
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this === scroller) {
      return makeRect(0, viewportHeight);
    }
    const pageNumber = Number(this.dataset?.pageNumber);
    if (Number.isFinite(pageNumber) && pageNumber >= 1 && pageNumber <= pageCount) {
      return makeRect(tops[pageNumber - 1] - virtualScroll, heights[pageNumber - 1]);
    }
    return makeRect(0, 0);
  });
  return {
    firstPageTop,
    heights,
    pageHeight: heights[0],
    viewportHeight,
    layout: buildContinuousPageLayout({ pageCount, pageHeights: heights, pageGap: gap, firstPageTop }),
    maxScroll,
    rectSpy,
    setScroll(value: number) {
      scroller.scrollTop = value;
      scroller.dispatchEvent(new Event("scroll"));
    },
  };
}

/** 等待 rAF（或其 setTimeout 兜底）里的滚动同步在 act 内落地 */
async function flushReaderFrame() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 32));
  });
}

function makeRect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Letter 792pt 在指定 UI zoom 下的页高（与组件计算同式） */
function pageHeightForZoom(zoom: number) {
  return Math.round(792 * zoom);
}

function renderedReader(state: ReaderState) {
  return render(<ReaderCanvas readerState={state} />);
}

function readerMain() {
  const main = document.querySelector("main.reader");
  expect(main).not.toBeNull();
  return main as HTMLElement;
}

function mountedPageNumbers() {
  return Array.from(document.querySelectorAll<HTMLElement>(".reader__viewport > section.pdf-page[data-page-number]"))
    .map((node) => Number(node.dataset.pageNumber))
    .sort((a, b) => a - b);
}

describe("ReaderCanvas 连续阅读虚拟化（ISS-RDR-01）", () => {
  let originalResizeObserver: typeof ResizeObserver | undefined;
  beforeEach(() => {
    originalResizeObserver = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
      observe() {
        return;
      }
      unobserve() {
        return;
      }
      disconnect() {
        return;
      }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  test.each([{ startingTop: 0, restored: false }, { startingTop: 200, restored: false },
    { startingTop: 0, restored: true }, { startingTop: 200, restored: true }])("delayed partial OCR banner preserves origin or reading point ($startingTop px, restored=$restored)", async ({ startingTop, restored }) => {
    const viewportHeight = 740;
    const bannerHeight = 54;
    let width = 850;
    let resizeViewport: (() => void) | undefined;
    let top = 0;
    const originalTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get() { return this.classList.contains("reader") ? top : originalTop?.get?.call(this) ?? 0; },
      set(value: number) { if (this.classList.contains("reader")) top = Math.max(0, value); else originalTop?.set?.call(this, value); },
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("reader") ? viewportHeight : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("reader") ? width : 0;
    });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(6000);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("reader")) return new DOMRect(0, 0, width, viewportHeight);
      if (this.classList.contains("reader__status-banner")) return makeRect(-top, bannerHeight);
      const n = Number(this.dataset.pageNumber);
      if (n > 0) {
        const h = parseFloat(this.style.minHeight);
        const banner = this.closest(".reader")?.querySelector(".reader__status-banner") ? bannerHeight : 0;
        return new DOMRect(0, banner + 28 + (n - 1) * (h + 18) - top, parseFloat(this.style.width), h);
      }
      return makeRect(0, 0);
    });
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains("reader__viewport")) {
          resizeViewport = () => this.callback([{ target, contentRect: new DOMRect(0, 0, width, 0) } as ResizeObserverEntry], this as unknown as ResizeObserver);
          resizeViewport();
        }
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const document = { ...baseDocument, pageCount: 2, zoomMode: "fit-width" as const };
      const expectedHeight = Math.round(792 * calculateFitWidthZoom(612, width));
      const positions = restored ? createReadingPositions(createMemoryReaderSessionStorage()) : undefined;
      const positionRequest = restored ? { page: 1, point: { x: 0.5, y: (viewportHeight / 2 + startingTop - 28) / expectedHeight } } : undefined;
      const initial = makeState({ document, positionRequest, pageTextLayers: [{ status: "available" }, { status: "unknown" }] });
      const { rerender } = render(<ReaderCanvas positions={positions} readerState={initial} />);
      const main = readerMain();
      expect(main.scrollTop).toBeCloseTo(restored ? startingTop : 0, 0);
      if (startingTop && !restored) {
        main.scrollTop = startingTop;
        fireEvent.scroll(main);
        await flushReaderFrame();
      }
      const paper = main.querySelector<HTMLElement>(".pdf-page[data-page-number='1']")!;
      const paperHeight = paper.getBoundingClientRect().height;
      expect(paperHeight).toBeGreaterThan(viewportHeight);
      expect(main.scrollTop).toBeCloseTo(startingTop, 0);
      rerender(<ReaderCanvas positions={positions} readerState={{ ...initial, document: { ...document, textLayerStatus: "partial" },
        pageTextLayers: [{ status: "available" }, { status: "missing" }] }} />);
      await flushReaderFrame();
      const banner = screen.getByRole("status");
      expect(banner).toHaveClass("reader__status-banner--ocr-partial");
      expect(paper.getBoundingClientRect().height).toBe(paperHeight);
      const hasReadingPoint = restored || startingTop > 0;
      expect(main.scrollTop).toBeCloseTo(hasReadingPoint ? startingTop + bannerHeight : 0, 0);
      if (!hasReadingPoint) expect(banner.getBoundingClientRect().top).toBeCloseTo(0, 0);
      // Removing the banner also keeps a genuine reading point, not the old absolute pixel offset.
      rerender(<ReaderCanvas positions={positions} readerState={initial} />);
      await flushReaderFrame();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(main.scrollTop).toBeCloseTo(startingTop, 0);
      // A real change of page width still uses the existing content anchor.
      if (startingTop > 0) {
        const fractionBefore = (main.scrollTop + viewportHeight / 2 - 28) / paperHeight;
        width = 1000;
        act(() => resizeViewport?.());
        await flushReaderFrame();
        const resizedHeight = paper.getBoundingClientRect().height;
        expect(resizedHeight).toBeGreaterThan(paperHeight);
        expect((main.scrollTop + viewportHeight / 2 - 28) / resizedHeight).toBeCloseTo(fractionBefore, 4);
      }
    } finally {
      if (originalTop) Object.defineProperty(Element.prototype, "scrollTop", originalTop);
    }
  });

  test("continuous 渲染 spacer 高度 = 未挂载页占位（窗口外整卷滚动空间保留）", () => {
    // jsdom 无测量 → 回退 renderRange 窗口 [2..4]，spacer 按公式占位
    const state = makeState({
      document: { ...baseDocument, pageCount: 10 },
      renderRange: { endPage: 4, pageNumbers: [2, 3, 4], startPage: 2 },
    });
    renderedReader(state);
    const pitch = pageHeightForZoom(1) + 18;
    expect(screen.getByTestId("reader-top-spacer").style.height).toBe(`${1 * pitch}px`);
    expect(screen.getByTestId("reader-bottom-spacer").style.height).toBe(`${6 * pitch}px`);
  });

  test("single 模式不渲染 spacer（布局分支不受虚拟化影响）", () => {
    const state = makeState({ document: { ...baseDocument, viewMode: "single" } });
    renderedReader(state);
    expect(screen.queryByTestId("reader-top-spacer")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reader-bottom-spacer")).not.toBeInTheDocument();
  });

  test("滚动驱动窗口 + 中心线回写：滚到页 3 区域 → onPageVisible(3)、实际挂载窗口跟随", async () => {
    const onPageVisible = vi.fn();
    const document20 = { ...baseDocument, pageCount: 20 };
    const state = makeState({
      document: document20,
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    const { rerender } = render(<ReaderCanvas onPageVisible={onPageVisible} readerState={state} />);
    const main = readerMain();
    const pageHeight = pageHeightForZoom(1);
    const v = installVirtualScroller(main, { pageCount: 20, pageHeight });

    // 初始：中心线页 1，窗口收敛到 [1..3]
    await vi.waitFor(() => {
      expect(mountedPageNumbers()).toEqual([1, 2, 3]);
    });

    // 滚到页 3 中心；滚动同步 dispatch 与窗口 setState 在真实 App 里是同一 batch，
    // 这里以 rerender(currentPage=3) 模拟闭环
    const target = continuousScrollTopForPage(v.layout, 3, v.viewportHeight);
    v.setScroll(target);
    await flushReaderFrame();
    await vi.waitFor(() => {
      expect(onPageVisible).toHaveBeenCalledWith(3);
    });
    rerender(
      <ReaderCanvas
        onPageVisible={onPageVisible}
        readerState={makeState({
          document: { ...document20, currentPage: 3 },
          renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
        })}
      />,
    );
    // 窗口跟随：可见页 3 ± 2；不反滚
    await vi.waitFor(() => {
      expect(mountedPageNumbers()).toEqual([1, 2, 3, 4, 5]);
    });
    expect(main.scrollTop).toBe(target);
    expect(continuousCurrentPageFromCenterline(v.layout, main.scrollTop, v.viewportHeight)).toBe(3);
  });

  test("程序化跳页合同：currentPage 1→10 → 目标窗口先挂载、scrollTop = 中心对齐目标", async () => {
    const document20 = { ...baseDocument, pageCount: 20 };
    const state = makeState({
      document: document20,
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    const { rerender } = render(<ReaderCanvas readerState={state} />);
    const main = readerMain();
    const pageHeight = pageHeightForZoom(1);
    const v = installVirtualScroller(main, { pageCount: 20, pageHeight });
    await vi.waitFor(() => {
      expect(mountedPageNumbers()).toEqual([1, 2, 3]);
    });

    rerender(
      <ReaderCanvas
        readerState={makeState({
          document: { ...document20, currentPage: 10 },
          renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
        })}
      />,
    );
    const expected = continuousScrollTopForPage(v.layout, 10, v.viewportHeight);
    await vi.waitFor(() => {
      expect(main.scrollTop).toBe(expected);
    });
    // 目标窗口已挂载（跳页先挂页再滚动）
    expect(mountedPageNumbers()).toContain(10);
    expect(continuousCurrentPageFromCenterline(v.layout, main.scrollTop, v.viewportHeight)).toBe(10);
  });

  test("滚动同步产物不反滚：onPageVisible 回写 currentPage 后 scrollTop 不被改写", async () => {
    const onPageVisible = vi.fn((page: number) => page);
    const document20 = { ...baseDocument, pageCount: 20 };
    const state = makeState({
      document: document20,
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    const { rerender } = render(<ReaderCanvas onPageVisible={onPageVisible} readerState={state} />);
    const main = readerMain();
    const v = installVirtualScroller(main, { pageCount: 20, pageHeight: pageHeightForZoom(1) });
    await vi.waitFor(() => {
      expect(mountedPageNumbers()).toEqual([1, 2, 3]);
    });

    const target = continuousScrollTopForPage(v.layout, 4, v.viewportHeight);
    v.setScroll(target);
    await vi.waitFor(() => {
      expect(onPageVisible).toHaveBeenCalledWith(4);
    });
    // App 侧把 currentPage 同步为 4（滚动同步产物）
    rerender(
      <ReaderCanvas
        onPageVisible={onPageVisible}
        readerState={makeState({
          document: { ...document20, currentPage: 4 },
          renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
        })}
      />,
    );
    // 不反滚：scrollTop 保持在滚动同步位置
    expect(main.scrollTop).toBe(target);
    expect(continuousCurrentPageFromCenterline(v.layout, main.scrollTop, v.viewportHeight)).toBe(4);
  });

  test("缩放锚点保持：zoom 1→2 后中心线仍落在缩放前的页面与页内位置", async () => {
    const onPageVisible = vi.fn();
    const document20 = { ...baseDocument, pageCount: 20 };
    const state = makeState({
      document: document20,
      renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
    });
    const { rerender } = render(<ReaderCanvas onPageVisible={onPageVisible} readerState={state} />);
    const main = readerMain();
    const h1 = pageHeightForZoom(1);
    const v1 = installVirtualScroller(main, { pageCount: 20, pageHeight: h1 });
    await vi.waitFor(() => {
      expect(mountedPageNumbers()).toEqual([1, 2, 3]);
    });

    // 滚到页 2 内 30% 处（中心线），滚动同步把 currentPage 记为 2（模拟 App 批处理闭环）
    const page2Top = v1.firstPageTop + v1.heights[0] + 18;
    const scrollBefore = page2Top + 0.3 * h1 - v1.viewportHeight / 2;
    v1.setScroll(scrollBefore);
    await flushReaderFrame();
    await vi.waitFor(() => {
      expect(onPageVisible).toHaveBeenCalledWith(2);
    });
    rerender(
      <ReaderCanvas
        onPageVisible={onPageVisible}
        readerState={makeState({
          document: { ...document20, currentPage: 2 },
          renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
        })}
      />,
    );
    expect(continuousCurrentPageFromCenterline(v1.layout, main.scrollTop, v1.viewportHeight)).toBe(2);

    // 换 zoom 2：mock 同步切到新几何（真实浏览器中布局自动重排）
    const h2 = pageHeightForZoom(2);
    const v2 = installVirtualScroller(main, { pageCount: 20, pageHeight: h2 });
    rerender(
      <ReaderCanvas
        onPageVisible={onPageVisible}
        readerState={makeState({
          document: { ...document20, currentPage: 2, zoom: 2 },
          renderRange: { endPage: 3, pageNumbers: [1, 2, 3], startPage: 1 },
        })}
      />,
    );
    const page2TopZoomed = v2.firstPageTop + v2.heights[0] + 18;
    const expected = page2TopZoomed + 0.3 * h2 - v2.viewportHeight / 2;
    await vi.waitFor(() => {
      expect(main.scrollTop).toBeCloseTo(expected, 0);
    });
    // 中心线仍在页 2 的 30% 处（视点内容不变）
    const centerOffset = main.scrollTop + v2.viewportHeight / 2 - page2TopZoomed;
    expect(centerOffset / h2).toBeCloseTo(0.3, 2);
  });
});
