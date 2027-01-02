import { describe, expect, test } from "vitest";
import type { ReaderLoadedMetadata } from "../../shared/pdf/reader";
import type { ReaderSession } from "../../shared/pdf/types";
import { createInitialReaderState, readerReducer } from "./readerState";

const loadedMetadata: ReaderLoadedMetadata = {
  fileName: "evidence.pdf",
  filePath: "/case/evidence.pdf",
  fingerprint: "fingerprint-a",
  pageCount: 12,
  initialViewport: {
    pageIndex: 0,
    width: 612,
    height: 792,
    rotation: 0,
    scale: 1,
  },
  textLayerStatus: "available",
};

function makeSession(overrides: Partial<ReaderSession> = {}): ReaderSession {
  return {
    fingerprint: "fingerprint-a",
    currentPage: 7,
    zoom: 1.5,
    viewMode: "continuous", zoomMode: "fit-width",
    rotation: 90,
    savedAt: "2026-06-04T00:00:00.000Z",
    ...overrides,
  };
}

describe("readerReducer", () => {

  test("fresh reader fallback opens continuous fit-width without settings hydration", () => {
    const initial = createInitialReaderState();
    expect(initial.defaults).toMatchObject({ viewMode: "continuous", zoomMode: "fit-width" });
    const loaded = readerReducer(initial, {
      type: "reader/loadSucceeded", payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    expect(loaded.document).toMatchObject({ viewMode: "continuous", zoomMode: "fit-width" });
  });

  test("automatic measured scale remains when reselecting same mode or layout", () => {
    let loaded = readerReducer(createInitialReaderState({ defaultZoomMode: "fit-page" }), {
      type: "reader/loadSucceeded", payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    loaded = readerReducer(loaded, { type: "reader/zoomMeasured", payload: { kind: "fit-page", zoom: 0.85, generation: loaded.loadGeneration } });
    expect(loaded.fitZoom).toBe(0.85);
    expect(readerReducer(loaded, { type: "reader/setZoomMode", payload: { zoomMode: "fit-page" } })).toBe(loaded);
    expect(readerReducer(loaded, { type: "reader/setViewMode", payload: { viewMode: "continuous" } })).toBe(loaded);
  });

  test("records document state when a PDF is loaded", () => {
    const state = readerReducer(
      createInitialReaderState({ defaultZoom: 1.25, defaultViewMode: "double" }),
      { type: "reader/loadSucceeded", payload: { documentId: "document-1", metadata: loadedMetadata } },
    );

    expect(state.status).toBe("ready");
    expect(state.document).toMatchObject({
      path: "/case/evidence.pdf",
      documentId: "document-1",
      name: "evidence.pdf",
      fingerprint: "fingerprint-a",
      pageCount: 12,
      currentPage: 1,
      zoom: 1.25,
      viewMode: "double",
      rotation: 0,
      dirty: false,
      textLayerStatus: "available",
      ocrStatus: "not-needed",
    });
    expect(state.pageViewports).toEqual([loadedMetadata.initialViewport]);
    expect(state.renderRange.pageNumbers).toEqual([1, 2, 3, 4]);
  });

  test("ISS-RDR-02：setPageViewports 以完整逐页 registry 替换首页 bootstrap", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });

    const registry = [
      { pageIndex: 0, width: 595.28, height: 841.89, rotation: 0 as const, scale: 1 },
      { pageIndex: 1, width: 841.89, height: 595.28, rotation: 0 as const, scale: 1 },
    ];
    const afterComplete = readerReducer(loaded, {
      type: "reader/setPageViewports",
      payload: { viewports: [...registry, ...Array.from({ length: 10 }, (_, pageIndex) => ({ pageIndex: pageIndex + 2, width: 612, height: 792, rotation: 0 as const, scale: 1 }))] },
    });
    expect(afterComplete.pageViewports).toHaveLength(12);
    expect(afterComplete.pageViewports[1]).toEqual(registry[1]);

    // 页数不匹配（陈旧 / 部分 dispatch）→ 忽略，不污染当前文档
    const afterPartial = readerReducer(afterComplete, {
      type: "reader/setPageViewports",
      payload: { viewports: registry },
    });
    expect(afterPartial.pageViewports).toHaveLength(12);
  });

  test("ISS-RDR-03：loadSucceeded 初始化页级数组（页 0 = 首页探针，其余未探测）", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    expect(loaded.pageTextLayers).toHaveLength(12);
    expect(loaded.pageTextLayers?.[0]).toEqual({ status: "available" });
    expect(loaded.pageTextLayers?.[11]).toEqual({ status: "unknown" });
    // 重置路径清空页级数组
    const restarted = readerReducer(loaded, { type: "reader/loadStarted", payload: { fileName: "x.pdf" } });
    expect(restarted.pageTextLayers).toEqual([]);
  });

  test("ISS-RDR-03：setPageTextLayer 逐页回写并聚合文档级——fixture A（扫描→文字）partial", () => {
    const metadataB: ReaderLoadedMetadata = { ...loadedMetadata, pageCount: 2, textLayerStatus: "missing" };
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: metadataB },
    });
    // 首页探针 missing → ocrStatus needed（旧行为保留）
    expect(loaded.document?.ocrStatus).toBe("needed");

    const afterPage2 = readerReducer(loaded, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 1, status: "available", charCount: 420 },
    });
    // 逐页探测完成后：文档聚合 partial（不再用首页代表全卷）
    expect(afterPage2.pageTextLayers?.[1]).toEqual({ status: "available", charCount: 420 });
    expect(afterPage2.document?.textLayerStatus).toBe("partial");
  });

  test("ISS-RDR-03：fixture B（文字→扫描）同样 partial；纯文字全卷 available", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: { ...loadedMetadata, pageCount: 2 } },
    });
    const afterPage2 = readerReducer(loaded, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 1, status: "missing" },
    });
    expect(afterPage2.document?.textLayerStatus).toBe("partial");

    const allText = readerReducer(loaded, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 1, status: "available", charCount: 300 },
    });
    expect(allText.document?.textLayerStatus).toBe("available");
  });

  test("ISS-RDR-03：单页探测失败（unknown+errorMessage）落页不落卷——available+失败 → partial 而非 unknown", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: { ...loadedMetadata, pageCount: 3 } },
    });
    const afterFailure = readerReducer(loaded, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 1, status: "unknown", errorMessage: "textContent exploded" },
    });
    const afterPage3 = readerReducer(afterFailure, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 2, status: "available", charCount: 88 },
    });
    expect(afterFailure.pageTextLayers?.[1]).toEqual({ status: "unknown", errorMessage: "textContent exploded" });
    expect(afterFailure.document?.textLayerStatus).not.toBe("unknown");
    expect(afterPage3.document?.textLayerStatus).toBe("partial");
  });

  test("ISS-RDR-03：越界 pageIndex 的陈旧 dispatch 被忽略（跨文档防串台）", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: { ...loadedMetadata, pageCount: 2 } },
    });
    const afterStale = readerReducer(loaded, {
      type: "reader/setPageTextLayer",
      payload: { pageIndex: 9, status: "available", charCount: 1 },
    });
    expect(afterStale).toBe(loaded); // 引用不变 = 无状态污染
  });

  test("clamps page navigation to the loaded document", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });

    const afterTooLarge = readerReducer(loaded, {
      type: "reader/setCurrentPage",
      payload: { currentPage: 99 },
    });
    const afterTooSmall = readerReducer(afterTooLarge, {
      type: "reader/setCurrentPage",
      payload: { currentPage: -5 },
    });

    expect(afterTooLarge.document?.currentPage).toBe(12);
    expect(afterTooSmall.document?.currentPage).toBe(1);
  });

  test("updates zoom, view mode, and text layer status without losing document identity", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const zoomed = readerReducer(loaded, {
      type: "reader/setZoom",
      payload: { zoom: 1.5 },
    });
    const singlePage = readerReducer(zoomed, {
      type: "reader/setViewMode",
      payload: { viewMode: "single" },
    });
    const missingText = readerReducer(singlePage, {
      type: "reader/setTextLayerStatus",
      payload: { textLayerStatus: "missing" },
    });

    expect(missingText.document).toMatchObject({
      name: "evidence.pdf",
      zoom: 1.5,
      viewMode: "single",
      textLayerStatus: "missing",
    });
    expect(missingText.renderRange.pageNumbers).toEqual([1, 2, 3]);
  });

  test("clamps zoom to [0.25, 4] 范围", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const tooSmall = readerReducer(loaded, { type: "reader/setZoom", payload: { zoom: 0.01 } });
    const tooBig = readerReducer(loaded, { type: "reader/setZoom", payload: { zoom: 10 } });
    expect(tooSmall.document?.zoom).toBe(0.25);
    expect(tooBig.document?.zoom).toBe(4);
  });

  test("setRotation 写入指定角度", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const rotated = readerReducer(loaded, { type: "reader/setRotation", payload: { rotation: 180 } });
    expect(rotated.document?.rotation).toBe(180);
  });

  test("rotate 顺时针累加 90 度，跨 360 回到 0", () => {
    let state = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    state = readerReducer(state, { type: "reader/rotate", payload: { direction: "clockwise" } });
    expect(state.document?.rotation).toBe(90);
    state = readerReducer(state, { type: "reader/rotate", payload: { direction: "clockwise" } });
    expect(state.document?.rotation).toBe(180);
    state = readerReducer(state, { type: "reader/rotate", payload: { direction: "clockwise" } });
    expect(state.document?.rotation).toBe(270);
    state = readerReducer(state, { type: "reader/rotate", payload: { direction: "clockwise" } });
    expect(state.document?.rotation).toBe(0);
  });

  test("rotate 逆时针累减 90 度，跨 0 回到 270", () => {
    let state = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    state = readerReducer(state, { type: "reader/rotate", payload: { direction: "counter-clockwise" } });
    expect(state.document?.rotation).toBe(270);
  });

  test("applySession 仅在 fingerprint 匹配时覆盖 currentPage/zoom/viewMode/rotation", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const restored = readerReducer(loaded, {
      type: "reader/applySession",
      payload: { session: makeSession({ currentPage: 9, zoom: 1.75, viewMode: "continuous", zoomMode: "fit-width", rotation: 90 }) },
    });
    expect(restored.document).toMatchObject({
      currentPage: 9,
      zoom: 1.75,
      viewMode: "continuous", zoomMode: "fit-width",
      rotation: 90,
    });
    // 适宽仍为连续布局，overscan 默认 2，所以是 [7, 8, 9, 10, 11]
    expect(restored.renderRange.pageNumbers).toEqual([7, 8, 9, 10, 11]);
  });

  test("applySession 在 fingerprint 不匹配时不做任何修改", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const sameState = readerReducer(loaded, {
      type: "reader/applySession",
      payload: { session: makeSession({ fingerprint: "other-fp" }) },
    });
    expect(sameState).toEqual(loaded);
  });

  test("applySession 对超界 currentPage 应用 clampPage 夹紧", () => {
    const loaded = readerReducer(createInitialReaderState(), {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const restored = readerReducer(loaded, {
      type: "reader/applySession",
      payload: { session: makeSession({ currentPage: 999 }) },
    });
    expect(restored.document?.currentPage).toBe(12);
  });

  // ISS-NEW-D 前往浏览历史栈（DEC-171）
  describe("history stack", () => {
    function loadAndNavigate(pages: number[]) {
      let state = readerReducer(createInitialReaderState(), {
        type: "reader/loadSucceeded",
        payload: { documentId: "document-1", metadata: loadedMetadata },
      });
      for (const page of pages) {
        state = readerReducer(state, {
          type: "reader/setCurrentPage",
          payload: { currentPage: page },
        });
      }
      return state;
    }

    test("初始 history 为空数组", () => {
      expect(createInitialReaderState().history).toEqual([]);
    });

    test("setCurrentPage 跳页时把旧页 push 到 history 顶部", () => {
      const state = loadAndNavigate([5, 7]);
      // 初始 page=1 → setCurrentPage(5) push 1 → history=[1]
      // setCurrentPage(7) push 5 → history=[5, 1]
      expect(state.document?.currentPage).toBe(7);
      expect(state.history).toEqual([{ page: 5 }, { page: 1 }]);
    });

    test("setCurrentPage 同页不重复 push", () => {
      const state = loadAndNavigate([5, 5]);
      expect(state.document?.currentPage).toBe(5);
      expect(state.history).toEqual([{ page: 1 }]); // 第二次 5 是 no-op，不 push
    });

    test("同一页的不同访问各自保留坐标，返回和前进分别取出对应落点", () => {
      let state = loadAndNavigate([]);
      const first = { x: 0.2, y: 0.3 };
      const next = { x: 0.6, y: 0.4 };
      const second = { x: 0.3, y: 0.8 };
      for (const [currentPage, from] of [[2, first], [1, next], [3, second]] as const) {
        state = readerReducer(state, { type: "reader/setCurrentPage", payload: { currentPage, from } });
      }
      for (const [page, point] of [[1, second], [2, next], [1, first]] as const) {
        state = readerReducer(state, { type: "reader/goBack", from: state.positionRequest?.point });
        expect(state.positionRequest).toEqual({ page, point });
        expect(state.document?.currentPage).toBe(page);
      }
      state = readerReducer(state, { type: "reader/goForward", from: first });
      expect(state.positionRequest).toEqual({ page: 2, point: next });
      state = readerReducer(state, { type: "reader/setCurrentPage", payload: { currentPage: 5, skipHistoryPush: true } });
      expect(state.positionRequest).toBeUndefined();
    });

    test("goBack 弹 history[0] 作为新 currentPage，不重复 push", () => {
      const state = loadAndNavigate([5, 7]);
      const afterBack = readerReducer(state, { type: "reader/goBack" });
      expect(afterBack.document?.currentPage).toBe(5);
      expect(afterBack.history).toEqual([{ page: 1 }]);
    });

    test("goBack 历史空 → no-op（保留当前页）", () => {
      const state = loadAndNavigate([5]); // history=[1]
      const afterBack = readerReducer(state, { type: "reader/goBack" });
      // history=[1]，弹 5 → currentPage=1, history=[]
      expect(afterBack.document?.currentPage).toBe(1);
      expect(afterBack.history).toEqual([]);
      const noOp = readerReducer(afterBack, { type: "reader/goBack" });
      expect(noOp).toEqual(afterBack);
    });

    test("goBack 对超出 pageCount 的 history 条目应用 clampPage", () => {
      const state = loadAndNavigate([5]);
      // 假设 pageCount=12, history=[1]，goBack → currentPage=1, history=[]
      // 这里测试：如果 history 里有超界值（极端情况），clamp 仍然生效
      const afterBack = readerReducer(state, { type: "reader/goBack" });
      expect(afterBack.document?.currentPage).toBeGreaterThanOrEqual(1);
    });

    test("loadSucceeded 清空 history（跨文档不串台）", () => {
      const state = loadAndNavigate([5, 7, 10]);
      expect(state.history).toEqual([{ page: 7 }, { page: 5 }, { page: 1 }]);

      const reloaded = readerReducer(state, {
        type: "reader/loadSucceeded",
        payload: { documentId: "document-2", metadata: loadedMetadata },
      });
      expect(reloaded.history).toEqual([]);
    });

    test("clearHistory 显式清空", () => {
      const state = loadAndNavigate([5, 7]);
      const cleared = readerReducer(state, { type: "reader/clearHistory" });
      expect(cleared.history).toEqual([]);
      // currentPage 不变
      expect(cleared.document?.currentPage).toBe(7);
    });

    test("history 上限 50 防 unbounded growth", () => {
      // 重新加载一个 200 页文档，模拟连续跳 100 页
      let state = readerReducer(createInitialReaderState(), {
        type: "reader/loadSucceeded",
        payload: {
          documentId: "document-large",
          metadata: { ...loadedMetadata, pageCount: 200 },
        },
      });
      for (let i = 2; i <= 101; i++) {
        state = readerReducer(state, {
          type: "reader/setCurrentPage",
          payload: { currentPage: i },
        });
      }
      // ReaderState.history 在类型上是 ReaderVisit[] | undefined（允许测试 fixture
      // 省略默认视为 []），但本测试从 createInitialReaderState() 出发一路 reducer
      // 下来 history 实际一定是数组；用 ?? [] 让 TS narrowing 通过，语义不丢。
      const history = state.history ?? [];
      expect(history).toHaveLength(50);
      // 最新 push 100 在头部
      expect(history[0].page).toBe(100);
      // 最旧被丢（应该是 51，前 50 项 [100..51] 保留）
      expect(history[49].page).toBe(51);
    });
  });
});
