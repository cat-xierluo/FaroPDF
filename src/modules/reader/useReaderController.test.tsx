import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useReaderController, type ReaderOpenOutcome } from "./useReaderController";
import { createDefaultAppSettings } from "../../shared/settings/defaults";
import { createMemoryReaderSessionStorage } from "./readerSessionStorage";
import type { LoadedPdfDocument } from "./pdfReaderService";
import type { ReaderLoadedMetadata } from "../../shared/pdf/reader";
import type { PdfPageText } from "../../shared/pdf/text";
import type { PdfPageViewport } from "../../shared/pdf/types";

vi.mock("./pdfReaderService", () => ({
  loadPdfFromBytes: vi.fn(),
  loadPdfFromFile: vi.fn(),
}));

import { loadPdfFromBytes, loadPdfFromFile } from "./pdfReaderService";

const loadedMetadata: ReaderLoadedMetadata = {
  fileName: "doc.pdf",
  fingerprint: "fp-test",
  pageCount: 10,
  initialViewport: { pageIndex: 0, width: 612, height: 792, rotation: 0, scale: 1 },
  textLayerStatus: "available",
};

function createLoadedDocument(overrides: Partial<ReaderLoadedMetadata> = {}): LoadedPdfDocument {
  const metadata: ReaderLoadedMetadata = { ...loadedMetadata, ...overrides };
  return {
    metadata,
    getPageViewport: vi.fn(async (pageIndex: number, scale: number = 1): Promise<PdfPageViewport> => ({
      pageIndex,
      width: 612 * scale,
      height: 792 * scale,
      rotation: 0,
      scale,
    })),
    getAllPageViewports: vi.fn(async (): Promise<PdfPageViewport[]> =>
      Array.from({ length: metadata.pageCount }, (_, pageIndex) => ({
        pageIndex,
        width: 612,
        height: 792,
        rotation: 0,
        scale: 1,
      }))),
    getPageText: vi.fn(async (pageIndex: number): Promise<PdfPageText> => ({
      pageIndex,
      text: "",
      status: "unknown",
      itemCount: 0,
      charCount: 0,
    })),
    getRawTextContent: vi.fn(async () => null),
    renderPageToCanvas: vi.fn(async () => undefined),
    renderThumbnail: vi.fn(async () => undefined),
    renderTextLayer: vi.fn(async () => undefined),
    findTextRects: vi.fn(async () => []),
    getOutline: vi.fn(async () => []),
    destroy: vi.fn(async () => undefined),
  };
}

interface ControllerRef {
  current: ReturnType<typeof useReaderController> | null;
}

function Harness({ controllerRef, sessionStorage = createMemoryReaderSessionStorage() }: { controllerRef: ControllerRef; sessionStorage?: ReturnType<typeof createMemoryReaderSessionStorage> }) {
  const settings = createDefaultAppSettings();
  // 默认用 in-memory sessionStorage：避免跨测试 localStorage 污染（比如前面 test
  // 写了 zoom=0.5 会让后续 useReaderController 默认走 createDefaultReaderSessionStorage
  // 的 applySession 把 zoom 还原成 0.5，导致 zoomIn/zoomOut 等 test 失败）。
  const controller = useReaderController(settings, { sessionStorage });
  controllerRef.current = controller;
  return null;
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useReaderController 阅读深化", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromBytes).mockReset();
    vi.mocked(loadPdfFromFile).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("旋转动作正确更新 document.rotation", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    expect(ref.current?.state.document?.rotation).toBe(0);
    act(() => ref.current?.rotateClockwise());
    expect(ref.current?.state.document?.rotation).toBe(90);
    act(() => ref.current?.rotateCounterClockwise());
    expect(ref.current?.state.document?.rotation).toBe(0);
    act(() => ref.current?.setRotation(180));
    expect(ref.current?.state.document?.rotation).toBe(180);
  });

  test("ISS-RDR-02: 打开后异步补全逐页 viewport registry（首页 bootstrap → 全卷数组）", async () => {
    // registry 用手动 resolve 的 promise，确保 bootstrap 中间态可观测（不受 act 刷新时序影响）
    let resolveRegistry!: (viewports: PdfPageViewport[]) => void;
    const registryPromise = new Promise<PdfPageViewport[]>((resolve) => {
      resolveRegistry = resolve;
    });
    vi.mocked(loadPdfFromFile).mockResolvedValue({
      ...createLoadedDocument(),
      getAllPageViewports: () => registryPromise,
    });

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });

    // loadSucceeded 后先以首页 bootstrap（旧行为：单元素数组）
    expect(ref.current?.state.pageViewports).toHaveLength(1);
    expect(ref.current?.state.pageViewports[0]).toEqual(loadedMetadata.initialViewport);

    const fullRegistry = Array.from({ length: loadedMetadata.pageCount }, (_, pageIndex): PdfPageViewport => ({
      pageIndex,
      width: 612,
      height: 792,
      rotation: 0,
      scale: 1,
    }));
    await act(async () => {
      resolveRegistry(fullRegistry);
      await registryPromise;
    });
    expect(ref.current?.state.pageViewports).toHaveLength(loadedMetadata.pageCount);
    expect((ref.current?.state.pageViewports ?? []).map((viewport) => viewport.pageIndex)).toEqual(
      Array.from({ length: loadedMetadata.pageCount }, (_, index) => index),
    );
  });

  test("ISS-RDR-03: 打开后逐页探测文字层并聚合——fixture A（扫描→文字）partial", async () => {
    const getPageText = vi.fn(async (pageIndex: number): Promise<PdfPageText> =>
      pageIndex === 0
        ? { pageIndex, text: "", status: "missing", itemCount: 0, charCount: 0 }
        : { pageIndex, text: "page two text", status: "available", itemCount: 2, charCount: 13 },
    );
    vi.mocked(loadPdfFromFile).mockResolvedValue({
      ...createLoadedDocument({ pageCount: 2, textLayerStatus: "missing" }),
      getPageText,
    });

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    await act(async () => {
      await ref.current?.openFile(new File([new Uint8Array([1])], "scan-then-text.pdf", { type: "application/pdf" }));
    });
    await waitFor(() => {
      expect(getPageText).toHaveBeenCalledTimes(2);
    });
    await flushEffects();

    expect(ref.current?.state.pageTextLayers).toEqual([
      { status: "missing", charCount: 0 },
      { status: "available", charCount: 13 },
    ]);
    // 文档级聚合为 partial（不再用第一页代表全卷）
    expect(ref.current?.state.document?.textLayerStatus).toBe("partial");
  });

  test("ISS-RDR-03: 单页探测失败落页不落卷（unknown+errorMessage），retryPageTextLayer 重读成功", async () => {
    let page0Fails = true;
    const getPageText = vi.fn(async (pageIndex: number): Promise<PdfPageText> => {
      if (pageIndex === 0 && page0Fails) {
        throw new Error("textContent exploded");
      }
      return { pageIndex, text: "ok", status: "available", itemCount: 1, charCount: 2 };
    });
    vi.mocked(loadPdfFromFile).mockResolvedValue({
      ...createLoadedDocument({ pageCount: 2 }),
      getPageText,
    });

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    await act(async () => {
      await ref.current?.openFile(new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" }));
    });
    await waitFor(() => {
      expect(getPageText).toHaveBeenCalledTimes(2);
    });
    await flushEffects();

    // 失败只落第 0 页：unknown + errorMessage，可重试；整卷不被标成 unknown
    expect(ref.current?.state.pageTextLayers?.[0]).toEqual({ status: "unknown", errorMessage: "textContent exploded" });
    expect(ref.current?.state.document?.textLayerStatus).not.toBe("unknown");

    page0Fails = false;
    await act(async () => {
      ref.current?.retryPageTextLayer(0);
    });
    await flushEffects();
    expect(ref.current?.state.pageTextLayers?.[0]).toEqual({ status: "available", charCount: 2 });
    expect(ref.current?.state.document?.textLayerStatus).toBe("available");
  });

  test("openNativeFile 从 Tauri bytes 加载并保留路径", async () => {
    vi.mocked(loadPdfFromBytes).mockResolvedValue(createLoadedDocument({
      fileName: "native.pdf",
      filePath: "/case/native.pdf",
    }));

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        name: "native.pdf",
        path: "/case/native.pdf",
      });
    });

    expect(loadPdfFromBytes).toHaveBeenCalledWith(
      {
        data: expect.any(Uint8Array),
        fileName: "native.pdf",
        filePath: "/case/native.pdf",
      },
      undefined,
      // ISS-RDR-05：第三个参数是取消通道（AbortSignal；loading 取消 / 新请求抢占）
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(ref.current?.state.document).toMatchObject({
      name: "native.pdf",
      path: "/case/native.pdf",
    });
  });

  test("goToNextPage/goToPreviousPage 触发翻页并夹紧边界", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.goToNextPage());
    expect(ref.current?.state.document?.currentPage).toBe(2);
    act(() => ref.current?.goToPreviousPage());
    expect(ref.current?.state.document?.currentPage).toBe(1);
    act(() => ref.current?.goToPreviousPage());
    expect(ref.current?.state.document?.currentPage).toBe(1); // 已是最小页
    act(() => ref.current?.goToLastPage());
    expect(ref.current?.state.document?.currentPage).toBe(10);
    act(() => ref.current?.goToNextPage());
    expect(ref.current?.state.document?.currentPage).toBe(10); // 已是最大页
  });

  test("goToFirstPage 直接跳到第 1 页", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setCurrentPage(5));
    act(() => ref.current?.goToFirstPage());
    expect(ref.current?.state.document?.currentPage).toBe(1);
  });

  test("setZoomPreset 数字预设直接设置 zoom", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setZoomPreset("1.5"));
    expect(ref.current?.state.document?.zoom).toBe(1.5);
    act(() => ref.current?.setZoomPreset("0.5"));
    expect(ref.current?.state.document?.zoom).toBe(0.5);
  });

  test("setZoomPreset('fit-width') 保留阅读模式", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setZoomPreset("fit-width"));
    expect(ref.current?.state.document).toMatchObject({ viewMode: "continuous", zoomMode: "fit-width" });
  });

  test("适宽测量不污染手动会话，连续按键从最新画布倍率步进，替换后丢弃旧测量", async () => {
    const sessionStorage = createMemoryReaderSessionStorage();
    vi.mocked(loadPdfFromFile)
      .mockResolvedValueOnce(createLoadedDocument())
      .mockResolvedValueOnce(createLoadedDocument({ fingerprint: "other" }));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);
    const file = new File(["pdf"], "doc.pdf", { type: "application/pdf" });
    await act(async () => { await ref.current?.openFile(file); });
    act(() => {
      ref.current?.setZoom(1.5);
      ref.current?.setViewMode("fit-width");
    });
    const measure = ref.current!.reportMeasuredZoom;
    act(() => {
      measure("fit-width", 1.4);
      measure("fit-width", 0.63);
    });
    expect(sessionStorage.load("fp-test")).toMatchObject({ viewMode: "continuous", zoomMode: "fit-width", zoom: 1.5 });
    act(() => {
      ref.current?.zoomIn();
      ref.current?.zoomIn();
      measure("fit-width", 1.8);
    });
    expect(ref.current?.state.document?.viewMode).toBe("continuous");
    expect(ref.current?.state.document?.zoom).toBeCloseTo(0.83);
    expect(ref.current?.state.fitZoom).toBeUndefined();
    act(() => ref.current?.setViewMode("fit-width"));
    await act(async () => { await ref.current?.openFile(file); });
    act(() => {
      ref.current?.setViewMode("fit-width");
      measure("fit-width", 1.8);
    });
    expect(ref.current?.state.fitZoom).toBeUndefined();
    act(() => {
      ref.current?.reportMeasuredZoom("fit-width", 2.03);
      ref.current?.zoomOut();
    });
    expect(ref.current?.state.document?.zoom).toBeCloseTo(1.93);
    act(() => {
      ref.current?.setViewMode("fit-width");
      ref.current?.setZoom(1);
    });
    expect(ref.current?.state.document).toMatchObject({ viewMode: "continuous", zoom: 1 });
  });

  test("适合整页随测量更新实际倍率，保留布局；手动缩放取消自动缩放", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setZoomPreset("fit-page"));
    expect(ref.current?.state.document).toMatchObject({ viewMode: "continuous", zoomMode: "fit-page" });
    act(() => {
      ref.current?.reportMeasuredZoom("fit-page", Number.NaN);
      ref.current?.reportMeasuredZoom("fit-page", 0.85);
      ref.current?.reportMeasuredZoom("fit-page", 0.6);
    });
    expect(ref.current?.state.fitZoom).toBe(0.6);
    expect(ref.current?.state.document?.zoomMode).toBe("fit-page");
    act(() => ref.current?.setZoomPreset("fit-page"));
    expect(ref.current?.state.document?.zoomMode).toBe("fit-page");
    act(() => {
      ref.current?.setZoom(1);
      ref.current?.reportMeasuredZoom("fit-page", 0.6);
    });
    expect(ref.current?.state.document?.zoom).toBe(1);
    expect(ref.current?.state.document?.zoomMode).toBe("custom");
  });

  test("zoomIn/zoomOut 按 0.1 步进并夹紧", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    expect(ref.current?.state.document?.zoom).toBe(1);
    act(() => ref.current?.zoomIn());
    expect(ref.current?.state.document?.zoom).toBe(1.1);
    act(() => ref.current?.zoomOut());
    act(() => ref.current?.zoomOut());
    expect(ref.current?.state.document?.zoom).toBe(0.9);
  });

  test("文档加载后从 sessionStorage 恢复 currentPage/zoom/viewMode/rotation", async () => {
    const sessionStorage = createMemoryReaderSessionStorage();
    sessionStorage.save({
      fingerprint: "fp-test",
      currentPage: 6,
      zoom: 1.25,
      zoomMode: "custom", viewMode: "double",
      rotation: 90,
      savedAt: "2026-06-04T00:00:00.000Z",
    });
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });

    await waitFor(() => {
      expect(ref.current?.state.document).toMatchObject({
        currentPage: 6,
        zoom: 1.25,
        viewMode: "double",
        rotation: 90,
      });
    });
  });

  test("currentPage/zoom/viewMode/rotation 变化后写回 sessionStorage", async () => {
    const sessionStorage = createMemoryReaderSessionStorage();
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => {
      ref.current?.setCurrentPage(5);
      ref.current?.setZoom(1.5);
      ref.current?.setViewMode("fit-width");
      ref.current?.rotateClockwise();
    });

    await waitFor(() => {
      const saved = sessionStorage.load("fp-test");
      expect(saved).toMatchObject({
        fingerprint: "fp-test",
        currentPage: 5,
        zoom: 1.5,
        viewMode: "continuous", zoomMode: "fit-width",
        rotation: 90,
      });
    });
  });
});

// ISS-NEW-D 前往浏览历史栈（DEC-171）步 2 端到端测试：goBack + goToHistory API
describe("useReaderController 浏览历史栈", () => {
  let sessionStorage: ReturnType<typeof createMemoryReaderSessionStorage>;

  beforeEach(() => {
    vi.mocked(loadPdfFromFile).mockReset();
    // 用内存 session storage 避免 jsdom localStorage 跨测试污染（其他测试存了 fp-test 7 页）
    sessionStorage = createMemoryReaderSessionStorage();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("setCurrentPage 跳页 → state.history 累计；goBack 弹回", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();
    expect(ref.current?.state.document?.currentPage).toBe(1);

    // 跳 1 → 5 → 7
    act(() => ref.current?.setCurrentPage(5));
    act(() => ref.current?.setCurrentPage(7));
    expect(ref.current?.state.document?.currentPage).toBe(7);
    expect(ref.current?.state.history).toEqual([{ page: 5 }, { page: 1 }]);

    // goBack 弹 history[0] (=5)，不再 push
    act(() => ref.current?.goBack());
    expect(ref.current?.state.document?.currentPage).toBe(5);
    expect(ref.current?.state.history).toEqual([{ page: 1 }]);

    // 再 goBack → currentPage=1, history=[]
    act(() => ref.current?.goBack());
    expect(ref.current?.state.document?.currentPage).toBe(1);
    expect(ref.current?.state.history).toEqual([]);

    // 再 goBack (历史空) → no-op
    act(() => ref.current?.goBack());
    expect(ref.current?.state.document?.currentPage).toBe(1);
  });

  test("滚动不灌入跳转栈，返回后可前进，改跳另一页会清空前进栈", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);
    await act(async () => {
      await ref.current!.openFile(new File([new Uint8Array([1])], "history.pdf"));
    });
    act(() => ref.current!.reportVisiblePage(3));
    expect(ref.current!.state.history).toEqual([]);
    act(() => ref.current!.setCurrentPage(5));
    act(() => ref.current!.setCurrentPage(7));
    act(() => ref.current!.goBack());
    expect(ref.current!.state.document?.currentPage).toBe(5);
    expect(ref.current!.state.forwardHistory).toEqual([{ page: 7 }]);
    act(() => ref.current!.goForward());
    expect(ref.current!.state.document?.currentPage).toBe(7);
    expect(ref.current!.state.history).toEqual([{ page: 5 }, { page: 3 }]);
    act(() => ref.current!.reportVisiblePage(5));
    act(() => ref.current!.goBack());
    expect(ref.current!.state.document?.currentPage).toBe(3);
    act(() => ref.current!.setCurrentPage(2));
    act(() => ref.current!.goForward());
    expect(ref.current!.state.document?.currentPage).toBe(2);
    expect(ref.current!.state.forwardHistory).toEqual([]);
  });

  test("goToHistory(1) 跳到 history[0] 不 push（避免循环）", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setCurrentPage(5));
    act(() => ref.current?.setCurrentPage(7));
    expect(ref.current?.state.history).toEqual([{ page: 5 }, { page: 1 }]);

    // 跳到 history[0] = 5，跳页不应 push
    act(() => ref.current?.goToHistory(1));
    expect(ref.current?.state.document?.currentPage).toBe(5);
    expect(ref.current?.state.history).toEqual([{ page: 5 }, { page: 1 }]); // 不变
  });

  test("goToHistory(N) 越界 → no-op", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setCurrentPage(5));
    expect(ref.current?.state.history).toEqual([{ page: 1 }]);

    // 越界：history 只有 1 项，goToHistory(5) 应 no-op
    act(() => ref.current?.goToHistory(5));
    expect(ref.current?.state.document?.currentPage).toBe(5); // 不变

    // 非整数：no-op
    act(() => ref.current?.goToHistory(1.5));
    expect(ref.current?.state.document?.currentPage).toBe(5);

    // 0 / 负数：no-op
    act(() => ref.current?.goToHistory(0));
    act(() => ref.current?.goToHistory(-1));
    expect(ref.current?.state.document?.currentPage).toBe(5);
  });

  test("goToHistory(2) 跳到 history[1] = 1（跳回最早的访问）", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    await flushEffects();

    act(() => ref.current?.setCurrentPage(5));
    act(() => ref.current?.setCurrentPage(7));
    // history=[5, 1], currentPage=7
    // goToHistory(2) 跳到 history[1] = 1
    act(() => ref.current?.goToHistory(2));
    expect(ref.current?.state.document?.currentPage).toBe(1);
    expect(ref.current?.state.history).toEqual([{ page: 5 }, { page: 1 }]); // 不变
  });

  test("openFile 新文档 → 清空 history（跨文档不串台）", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} sessionStorage={sessionStorage} />);

    const file1 = new File([new Uint8Array([1])], "doc1.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file1);
    });
    await flushEffects();
    act(() => ref.current?.setCurrentPage(5));
    expect(ref.current?.state.history).toEqual([{ page: 1 }]);

    // 打开第二个文档（不同 fingerprint）
    vi.mocked(loadPdfFromFile).mockResolvedValueOnce(
      createLoadedDocument({
        fileName: "doc2.pdf",
        fingerprint: "fp-doc2",
      }),
    );
    const file2 = new File([new Uint8Array([2])], "doc2.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file2);
    });
    await flushEffects();
    expect(ref.current?.state.history).toEqual([]);
  });
});

// ISS-NEW-M M5：加载失败归一化闭环。
// 损坏 / 加密 PDF 在 mock 层抛 PDF.js 异常（按 error.name），验证 dispatch loadFailed 后
// errorMessage 走中文友好文案而非 PDF.js 英文原文。
describe("useReaderController 加载失败归一化（ISS-NEW-M M5）", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromBytes).mockReset();
    vi.mocked(loadPdfFromFile).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("openNativeFile 喂入损坏 PDF（InvalidPDFException）→ status error + 中文损坏文案", async () => {
    const invalidPdf = new Error("Invalid PDF structure.");
    invalidPdf.name = "InvalidPDFException";
    vi.mocked(loadPdfFromBytes).mockRejectedValue(invalidPdf);

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        name: "corrupt.pdf",
        path: "/case/corrupt.pdf",
      });
    });

    expect(ref.current?.state.status).toBe("error");
    expect(ref.current?.state.document).toBeNull();
    expect(ref.current?.state.errorMessage).toBe(
      "PDF 解析失败，文件可能已损坏或不是有效 PDF。",
    );
  });

  test("openFile 抛普通 Error（非 PDF.js 异常）→ status error + 原始 message 兜底", async () => {
    vi.mocked(loadPdfFromFile).mockRejectedValue(new Error("network timeout"));

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });

    expect(ref.current?.state.status).toBe("error");
    // 非 PDF.js 异常落 Unknown，friendlyMessageForCode 回退到原 message
    expect(ref.current?.state.errorMessage).toBe("network timeout");
  });
});

// ISS-NEW-M M5：加密 PDF 密码输入闭环。
// 模拟 PDF.js PasswordException（name + code），验证 passwordPrompt 态、submitPassword
// 重试循环（错密码再 prompt / 对密码 loadSucceeded）与 cancelPassword 回 error。
describe("useReaderController 加密 PDF 密码闭环（ISS-NEW-M M5）", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromBytes).mockReset();
    vi.mocked(loadPdfFromFile).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makePasswordException(code: number, message: string): Error {
    const err = new Error(message);
    err.name = "PasswordException";
    (err as Error & { code?: number }).code = code;
    return err;
  }

  test("openNativeFile 加载加密 PDF（code=1）→ 进入 passwordPrompt 态，不清除 cachedFileRef", async () => {
    vi.mocked(loadPdfFromBytes).mockRejectedValueOnce(makePasswordException(1, "No password given"));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        name: "encrypted.pdf",
        path: "/case/encrypted.pdf",
      });
    });

    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 1 });
    // 未进 error 态，document 仍 null
    expect(ref.current?.state.status).not.toBe("error");
    expect(ref.current?.state.document).toBeNull();
  });

  test("openFile 加密 PDF（code=1）→ passwordPrompt（openFile 链路同样识别）", async () => {
    vi.mocked(loadPdfFromFile).mockRejectedValueOnce(makePasswordException(1, "No password given"));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    const file = new File([new Uint8Array([1])], "enc.pdf", { type: "application/pdf" });
    await act(async () => {
      await ref.current?.openFile(file);
    });
    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 1 });
  });

  test("submitPassword 正确密码 → loadSucceeded，清除 passwordChallenge", async () => {
    // 第一次（openNativeFile）抛 NEED_PASSWORD，第二次（submitPassword 带密码）成功
    vi.mocked(loadPdfFromBytes)
      .mockRejectedValueOnce(makePasswordException(1, "No password given"))
      .mockResolvedValueOnce(createLoadedDocument({ fileName: "encrypted.pdf", filePath: "/case/encrypted.pdf" }));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({ bytes: new Uint8Array([1]), name: "encrypted.pdf", path: "/case/encrypted.pdf" });
    });
    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 1 });

    await act(async () => {
      await ref.current?.submitPassword("test123");
    });

    expect(ref.current?.state.passwordChallenge).toBeUndefined();
    expect(ref.current?.state.status).toBe("ready");
    expect(ref.current?.state.document?.name).toBe("encrypted.pdf");
    // 第二次调用带 password（ISS-RDR-05 起第三参还携带 AbortSignal 取消通道）
    const lastCall = vi.mocked(loadPdfFromBytes).mock.calls.at(-1);
    expect(lastCall?.[0].filePath).toBe("/case/encrypted.pdf");
    expect(lastCall?.[2]).toEqual(expect.objectContaining({ password: "test123" }));
  });

  test("submitPassword 错误密码（code=2）→ 再次 passwordPrompt，可继续重试", async () => {
    vi.mocked(loadPdfFromBytes)
      .mockRejectedValueOnce(makePasswordException(1, "No password given"))
      .mockRejectedValueOnce(makePasswordException(2, "Incorrect Password"))
      .mockResolvedValueOnce(createLoadedDocument({ fileName: "encrypted.pdf" }));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({ bytes: new Uint8Array([1]), name: "encrypted.pdf", path: "/e.pdf" });
    });
    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 1 });

    // 错密码 → reason 变 2
    await act(async () => {
      await ref.current?.submitPassword("wrong");
    });
    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 2 });

    // 对密码 → 成功
    await act(async () => {
      await ref.current?.submitPassword("test123");
    });
    expect(ref.current?.state.status).toBe("ready");
    expect(ref.current?.state.passwordChallenge).toBeUndefined();
  });

  test("cancelPassword → 回到 error 态，清除 passwordChallenge", async () => {
    vi.mocked(loadPdfFromBytes).mockRejectedValueOnce(makePasswordException(1, "No password given"));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current?.openNativeFile({ bytes: new Uint8Array([1]), name: "encrypted.pdf", path: "/e.pdf" });
    });
    expect(ref.current?.state.passwordChallenge).toEqual({ reason: 1 });

    act(() => ref.current?.cancelPassword());
    expect(ref.current?.state.passwordChallenge).toBeUndefined();
    expect(ref.current?.state.status).toBe("error");
    expect(ref.current?.state.errorMessage).toContain("取消");
  });

  test("submitPassword 未处于密码态（无 cachedFileRef）→ no-op", async () => {
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    await act(async () => {
      await ref.current?.submitPassword("test123");
    });
    // 无异常、无状态变化
    expect(ref.current?.state.passwordChallenge).toBeUndefined();
    expect(loadPdfFromBytes).not.toHaveBeenCalled();
  });
});

// ISS-RDR-05：统一打开链路的 controller 侧合同——打开结果 outcome、取消（真实
// 销毁在途加载）、新请求抢占（abort 旧信号）、loading 阶段、resumeLastPage 开关
// 与 hydrate 后的 defaults 同步。
describe("useReaderController 打开结果 / 取消 / 抢占（ISS-RDR-05）", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromBytes).mockReset();
    vi.mocked(loadPdfFromFile).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** 发起 open 后刷微任务，让 File.arrayBuffer → destroy 链走完、loadPdfFromFile 真正被调用。 */
  async function advanceToLoadStart() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  test("openFile 成功 / 失败 → 返回 loaded / error outcome；密码异常 → password-challenge", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValueOnce(createLoadedDocument({ fileName: "ok.pdf" }));
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    let outcome = await ref.current!.openFile(new File([new Uint8Array([1])], "ok.pdf", { type: "application/pdf" }));
    expect(outcome).toEqual({ status: "loaded" });

    vi.mocked(loadPdfFromFile).mockRejectedValueOnce(new Error("network timeout"));
    outcome = await ref.current!.openFile(new File([new Uint8Array([1])], "bad.pdf", { type: "application/pdf" }));
    expect(outcome).toEqual({ status: "error", errorMessage: "network timeout" });

    const passwordError = new Error("No password given");
    passwordError.name = "PasswordException";
    (passwordError as Error & { code?: number }).code = 1;
    vi.mocked(loadPdfFromFile).mockRejectedValueOnce(passwordError);
    outcome = await ref.current!.openFile(new File([new Uint8Array([1])], "enc.pdf", { type: "application/pdf" }));
    expect(outcome).toEqual({ status: "password-challenge" });
  });

  test("旧文档释放期间连续替换和关闭，只释放一次，最终只加载最后一个请求", async () => {
    const oldDocument = createLoadedDocument({ fileName: "old.pdf" });
    let finish!: () => void;
    vi.mocked(oldDocument.destroy).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const lastDocument = createLoadedDocument({ fileName: "last.pdf" });
    vi.mocked(loadPdfFromFile).mockResolvedValueOnce(oldDocument).mockResolvedValueOnce(lastDocument);
    const ref: ControllerRef = { current: null };
    const view = render(<Harness controllerRef={ref} />);
    await act(async () => { await ref.current!.openFile(new File([], "old.pdf")); });
    let abandoned!: Promise<ReaderOpenOutcome>;
    let closing!: Promise<void>;
    let replacement!: Promise<ReaderOpenOutcome>;
    act(() => {
      abandoned = ref.current!.openFile(new File([], "abandoned.pdf"));
      closing = ref.current!.closeCurrentDocument();
      replacement = ref.current!.openFile(new File([], "last.pdf"));
    });
    expect(oldDocument.destroy).toHaveBeenCalledTimes(1);
    expect(loadPdfFromFile).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await expect(abandoned).resolves.toEqual({ status: "cancelled" });
      await closing;
      await expect(replacement).resolves.toEqual({ status: "loaded" });
    });
    expect(loadPdfFromFile).toHaveBeenCalledTimes(2);
    expect(ref.current!.state.document?.name).toBe("last.pdf");
    view.unmount();
    expect(lastDocument.destroy).toHaveBeenCalledTimes(1);
  });

  test("销毁文档失败也能安全关闭，不对外传播旧文件的路径", async () => {
    const pdf = createLoadedDocument();
    vi.mocked(pdf.destroy).mockRejectedValueOnce(new Error("/fixtures/private.pdf"));
    vi.mocked(loadPdfFromFile).mockResolvedValueOnce(pdf);
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    await act(async () => { await ref.current!.openFile(new File([], "doc.pdf")); });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await act(async () => { await ref.current!.closeCurrentDocument(); });
      expect(ref.current!.state.status).toBe("idle");
      expect(ref.current!.session.getPdfDocument()).toBeNull();
      expect(warning).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private.pdf");
    } finally {
      warning.mockRestore();
    }
  });

  test("loading 阶段：openFile 先 reading，进入 PDF.js 前切 parsing；成功后清空", async () => {
    let resolveLoad!: (document: LoadedPdfDocument) => void;
    vi.mocked(loadPdfFromFile).mockImplementation(
      (_file, _adapter, options) =>
        new Promise<LoadedPdfDocument>((resolve) => {
          options?.onSourceRead?.(new Uint8Array([1]));
          resolveLoad = resolve;
        }),
    );
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    let openPromise: Promise<unknown> | undefined;
    act(() => {
      openPromise = ref.current!.openFile(new File([new Uint8Array([1])], "slow.pdf", { type: "application/pdf" }));
    });
    expect(ref.current!.state.status).toBe("loading");
    expect(ref.current!.state.loadingStage).toBe("reading");
    await advanceToLoadStart();
    // 进入 PDF.js 解析阶段（controller dispatch setLoadingStage("parsing")）
    expect(ref.current!.state.loadingStage).toBe("parsing");

    await act(async () => {
      resolveLoad(createLoadedDocument({ fileName: "slow.pdf" }));
      await openPromise;
    });
    await flushEffects();
    expect(ref.current!.state.status).toBe("ready");
    expect(ref.current!.state.loadingStage).toBeUndefined();
  });

  test("cancelOpen：在途加载 abort（signal aborted）→ 回 idle，不进 error；晚到 resolve 被守卫丢弃并自毁", async () => {
    let resolveLoad!: (document: LoadedPdfDocument) => void;
    vi.mocked(loadPdfFromFile).mockImplementation(
      () =>
        new Promise<LoadedPdfDocument>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    let openPromise: Promise<unknown> | undefined;
    act(() => {
      openPromise = ref.current!.openFile(new File([new Uint8Array([1])], "slow.pdf", { type: "application/pdf" }));
    });
    await advanceToLoadStart();
    const inFlightSignal = vi.mocked(loadPdfFromFile).mock.calls[0]?.[2]?.signal;
    expect(inFlightSignal?.aborted).toBe(false);

    await act(async () => {
      await ref.current!.cancelOpen();
    });

    // 取消即 abort 在途加载通道（pdfReaderService 侧 destroy loadingTask 的触发器）
    expect(inFlightSignal?.aborted).toBe(true);
    expect(ref.current!.state.status).toBe("idle");
    expect(ref.current!.state.errorMessage).toBeUndefined();

    const lateDocument = createLoadedDocument({ fileName: "slow.pdf" });
    await act(async () => {
      resolveLoad(lateDocument);
      await openPromise;
    });
    await flushEffects();
    // generation 已递增：晚到文档自毁、不写回状态
    expect(lateDocument.destroy).toHaveBeenCalledTimes(1);
    expect(ref.current!.state.status).toBe("idle");
    expect(ref.current!.state.document).toBeNull();
  });

  test("新打开请求抢占旧请求：旧 signal 被 abort，旧文档 resolve 后自毁", async () => {
    const pendingLoads: Array<(document: LoadedPdfDocument) => void> = [];
    vi.mocked(loadPdfFromFile).mockImplementation(
      () =>
        new Promise<LoadedPdfDocument>((resolve) => {
          pendingLoads.push(resolve);
        }),
    );
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    let firstPromise: Promise<unknown> | undefined;
    act(() => {
      firstPromise = ref.current!.openFile(new File([new Uint8Array([1])], "a.pdf", { type: "application/pdf" }));
    });
    await advanceToLoadStart();
    const firstSignal = vi.mocked(loadPdfFromFile).mock.calls[0]?.[2]?.signal;

    let secondPromise: Promise<unknown> | undefined;
    act(() => {
      secondPromise = ref.current!.openFile(new File([new Uint8Array([2])], "b.pdf", { type: "application/pdf" }));
    });
    await advanceToLoadStart();

    // 新请求一发起就取消旧 request（真实销毁旧在途 loadingTask 的通道）
    expect(firstSignal?.aborted).toBe(true);

    const lateA = createLoadedDocument({ fileName: "a.pdf" });
    await act(async () => {
      pendingLoads[0]!(lateA);
      await firstPromise;
    });
    expect(lateA.destroy).toHaveBeenCalledTimes(1);
    expect(ref.current!.state.loadingFileName).toBe("b.pdf");

    await act(async () => {
      pendingLoads[1]!(createLoadedDocument({ fileName: "b.pdf" }));
      await secondPromise;
    });
    await flushEffects();
    expect(ref.current!.state.document?.name).toBe("b.pdf");
  });
});

describe("useReaderController resumeLastPage / defaults 同步（ISS-RDR-05）", () => {
  function SettingsHarness({
    controllerRef,
    settings,
    sessionStorage,
  }: {
    controllerRef: ControllerRef;
    settings: ReturnType<typeof createDefaultAppSettings>;
    sessionStorage: ReturnType<typeof createMemoryReaderSessionStorage>;
  }) {
    const controller = useReaderController(settings, { sessionStorage });
    controllerRef.current = controller;
    return null;
  }

  beforeEach(() => {
    vi.mocked(loadPdfFromBytes).mockReset();
    vi.mocked(loadPdfFromFile).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("resumeLastPage=true（默认）：同 fingerprint 会话恢复到上次页码", async () => {
    const sessionStorage = createMemoryReaderSessionStorage();
    sessionStorage.save({
      fingerprint: "fp-test",
      currentPage: 4,
      zoom: 1.5,
      zoomMode: "custom", viewMode: "continuous",
      rotation: 90,
      savedAt: "2026-08-29T00:00:00.000Z",
    });
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const settings = createDefaultAppSettings();
    settings.resumeLastPage = true;

    const ref: ControllerRef = { current: null };
    render(<SettingsHarness controllerRef={ref} settings={settings} sessionStorage={sessionStorage} />);
    await act(async () => {
      await ref.current!.openFile(new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" }));
    });
    await flushEffects();

    expect(ref.current!.state.document?.currentPage).toBe(4);
    expect(ref.current!.state.document?.rotation).toBe(90);
  });

  test("resumeLastPage=false：不恢复会话（停留第 1 页），开关真实生效", async () => {
    const sessionStorage = createMemoryReaderSessionStorage();
    sessionStorage.save({
      fingerprint: "fp-test",
      currentPage: 4,
      zoom: 1.5,
      zoomMode: "custom", viewMode: "continuous",
      rotation: 90,
      savedAt: "2026-08-29T00:00:00.000Z",
    });
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const settings = createDefaultAppSettings();
    settings.resumeLastPage = false;

    const ref: ControllerRef = { current: null };
    render(<SettingsHarness controllerRef={ref} settings={settings} sessionStorage={sessionStorage} />);
    await act(async () => {
      await ref.current!.openFile(new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" }));
    });
    await flushEffects();

    expect(ref.current!.state.document?.currentPage).toBe(1);
    expect(ref.current!.state.document?.rotation).toBe(0);
  });

  test("设置 defaults 变化（hydrate）→ state.defaults 同步，后续打开的文档应用新默认", async () => {
    vi.mocked(loadPdfFromFile).mockResolvedValue(createLoadedDocument());
    const settings = createDefaultAppSettings();
    const ref: ControllerRef = { current: null };
    const { rerender } = render(
      <SettingsHarness controllerRef={ref} settings={settings} sessionStorage={createMemoryReaderSessionStorage()} />,
    );

    // 模拟启动 hydrate：defaultZoom 2 / defaultViewMode single 之后才到位
    const hydrated = createDefaultAppSettings();
    hydrated.defaultZoom = 2;
    hydrated.defaultZoomMode = "custom";
    hydrated.defaultViewMode = "single";
    await act(async () => {
      rerender(
        <SettingsHarness controllerRef={ref} settings={hydrated} sessionStorage={createMemoryReaderSessionStorage()} />,
      );
    });
    await flushEffects();
    expect(ref.current!.state.defaults).toEqual({ zoom: 2, viewMode: "single", zoomMode: "custom" });

    await act(async () => {
      await ref.current!.openFile(new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" }));
    });
    await flushEffects();
    expect(ref.current!.state.document?.zoom).toBe(2);
    expect(ref.current!.state.document?.viewMode).toBe("single");
    expect(ref.current!.state.document?.zoomMode).toBe("custom");
  });
});
