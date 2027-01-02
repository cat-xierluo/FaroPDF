import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { PdfDocumentState } from "../../shared/pdf/types";
import type { PdfPageText } from "../../shared/pdf/text";
import { useTextSearchController } from "./useTextSearchController";

/**
 * ISS-RDR-03：全卷索引控制器行为——
 * 1. setQuery 后自动续索引到全卷（修复「只索引首批 8 页、跨批次目标页静默无命中」）；
 * 2. stopIndexing 停止续索引且保留已索引结果；
 * 3. indexMore 恢复续索引到全卷。
 */

const baseDocument: PdfDocumentState = {
  documentId: "doc-search",
  path: "/case/x.pdf",
  name: "x.pdf",
  fingerprint: "fp-search",
  pageCount: 20,
  currentPage: 1,
  zoom: 1,
  zoomMode: "custom", viewMode: "continuous",
  rotation: 0,
  dirty: false,
  textLayerStatus: "available",
  ocrStatus: "not-needed",
};

interface Deferred {
  resolve: (page: PdfPageText) => void;
  promise: Promise<PdfPageText>;
}

/** 手动放行的逐页读取源：测试按需 resolve，精确控制索引进度。 */
function createGatedSource() {
  const deferreds = new Map<number, Deferred>();
  const readPageText = vi.fn((pageIndex: number): Promise<PdfPageText> => {
    let deferred = deferreds.get(pageIndex);
    if (!deferred) {
      let resolve!: (page: PdfPageText) => void;
      const promise = new Promise<PdfPageText>((settle) => {
        resolve = settle;
      });
      deferred = { resolve, promise };
      deferreds.set(pageIndex, deferred);
    }
    return deferred.promise;
  });
  const resolvePage = (pageIndex: number, text: string) => {
    deferreds.get(pageIndex)?.resolve({
      pageIndex,
      text,
      status: text ? "available" : "missing",
      itemCount: text ? 1 : 0,
      charCount: text.length,
    });
  };
  return { readPageText, resolvePage };
}

function renderSearchController(readPageText: (pageIndex: number) => Promise<PdfPageText>, pageCount = baseDocument.pageCount) {
  const onSelectPage = vi.fn();
  const controller = renderHook(() =>
    useTextSearchController({
      document: { ...baseDocument, pageCount },
      readPageText,
      onRequestOcr: () => undefined,
      onSelectPage,
    }),
  );
  return { controller, onSelectPage };
}

/**
 * 逐页放行：等 session 真正请求到该页的读取再 resolve（不受微任务深度影响）。
 * session 串行逐页读，所以 from→to 顺序放行即可推进整个索引链。
 */
async function resolveSequentially(
  source: ReturnType<typeof createGatedSource>,
  from: number,
  to: number,
  textFor: (pageIndex: number) => string,
) {
  for (let pageIndex = from; pageIndex < to; pageIndex += 1) {
    await waitFor(() => {
      expect(source.readPageText).toHaveBeenCalledWith(pageIndex);
    });
    source.resolvePage(pageIndex, textFor(pageIndex));
  }
}

describe("useTextSearchController 全卷索引（ISS-RDR-03）", () => {
  test("读取失败后停止自动重试，保留跨批命中，手动恢复能完成", async () => {
    // 一次性失败使旧实现也能有限结束，避免无界重试卡住测试进程。
    const read = vi.fn(async (pageIndex: number): Promise<PdfPageText> => ({
      pageIndex, text: "案号", status: "available", itemCount: 1, charCount: 2,
    }));
    read.mockRejectedValueOnce(new Error("单页读取失败"));
    const { controller } = renderSearchController(read, 10);
    await act(async () => { controller.result.current.setQuery("案号"); });
    expect(read).toHaveBeenCalledTimes(10);
    expect(controller.result.current.state).toMatchObject({ status: "error", pendingPageCount: 1 });
    expect(controller.result.current.state.hits).toHaveLength(9);
    await act(async () => { controller.result.current.indexMore(); });
    expect(read).toHaveBeenCalledTimes(11);
    expect(controller.result.current.state).toMatchObject({ status: "ready", pendingPageCount: 0 });
    expect(controller.result.current.state.hits).toHaveLength(10);
  });

  test("快速改词只读取一次同一页，停止后立即恢复也不让旧批再发请求", async () => {
    const source = createGatedSource();
    const { controller } = renderSearchController(source.readPageText, 2);
    act(() => {
      controller.result.current.setQuery("甲");
      controller.result.current.setQuery("乙");
      controller.result.current.stopIndexing();
      controller.result.current.indexMore();
    });
    await resolveSequentially(source, 0, 2, (pageIndex) => pageIndex === 0 ? "甲" : "乙");
    await waitFor(() => expect(controller.result.current.state.pendingPageCount).toBe(0));
    expect(source.readPageText.mock.calls.flat()).toEqual([0, 1]);
    expect(controller.result.current.state.query).toBe("乙");
    expect(controller.result.current.state.hits.map((hit) => hit.pageNumber)).toEqual([2]);
  });

  test("setQuery 自动续索引到全卷：20 页文档命中页 20 的 marker（旧实现止步首批 8 页）", async () => {
    const source = createGatedSource();
    // 每页都有 "padding"，目标词只在页 20
    const { controller } = renderSearchController(source.readPageText);

    act(() => {
      controller.result.current.setQuery("needle-page-20");
    });

    // 全部放行（20 页 = 首批 8 + 自动续 12，无需手动 indexMore）
    await resolveSequentially(source, 0, 20, (pageIndex) =>
      pageIndex === 19 ? "unique needle-page-20" : "padding text",
    );

    await waitFor(() => {
      expect(controller.result.current.state.pendingPageCount).toBe(0);
    });
    expect(controller.result.current.state.indexedPageIndexes).toHaveLength(20);
    expect(controller.result.current.state.hits.map((hit) => hit.pageNumber)).toEqual([20]);
    // 全卷索引完成 → 不再报 indexing
    expect(controller.result.current.state.status).not.toBe("indexing");
  });

  test("stopIndexing 停止续索引且保留已索引结果；未决页不推进", async () => {
    const source = createGatedSource();
    const { controller } = renderSearchController(source.readPageText);

    act(() => {
      controller.result.current.setQuery("needle");
    });

    // 只放行首批 8 页
    await resolveSequentially(source, 0, 8, () => "padding text");
    await waitFor(() => {
      expect(controller.result.current.state.indexedPageIndexes).toHaveLength(8);
    });
    // session 已开始读页 8（挂起中）——此时用户点停止
    await waitFor(() => {
      expect(source.readPageText).toHaveBeenCalledWith(8);
    });
    act(() => {
      controller.result.current.stopIndexing();
    });
    expect(controller.result.current.state.status).toBe("ready");
    expect(controller.result.current.state.pendingPageCount).toBe(12);

    // 停止后放行页 8：循环被停止闸挂起在页 9 的读取上，索引数不再前进
    source.resolvePage(8, "padding text");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(controller.result.current.state.indexedPageIndexes).toHaveLength(8);
  });

  test("indexMore 恢复续索引并跑到全卷", async () => {
    const source = createGatedSource();
    const { controller } = renderSearchController(source.readPageText, 10);

    act(() => {
      controller.result.current.setQuery("needle");
    });
    await resolveSequentially(source, 0, 8, () => "padding text");
    await waitFor(() => {
      expect(source.readPageText).toHaveBeenCalledWith(8);
    });
    act(() => {
      controller.result.current.stopIndexing();
    });

    // 恢复：放行剩余页
    act(() => {
      controller.result.current.indexMore();
    });
    await resolveSequentially(source, 8, 10, (pageIndex) => (pageIndex === 9 ? "the needle" : "padding"));
    await waitFor(() => {
      expect(controller.result.current.state.pendingPageCount).toBe(0);
    });
    expect(controller.result.current.state.hits.map((hit) => hit.pageNumber)).toEqual([10]);
  });
});

test("复搜命中缓存时，批次回执不得覆盖同一轮立即选择的结果", async () => {
  const { controller, onSelectPage } = renderSearchController(async (pageIndex) => ({
    pageIndex, text: "alpha beta", status: "available", itemCount: 1, charCount: 10,
  }), 2);
  await act(async () => controller.result.current.setQuery("alpha"));
  expect(controller.result.current.state.hits).toHaveLength(2);
  act(() => controller.result.current.setQuery("beta"));
  const target = controller.result.current.state.hits[1];
  act(() => controller.result.current.selectHit(target.id));
  expect(onSelectPage).toHaveBeenLastCalledWith(2);
  await act(async () => { await Promise.resolve(); });
  expect(controller.result.current.state.activeHitId).toBe(target.id);
  expect(controller.result.current.state.navigationRequest?.hitId).toBe(target.id);
});
