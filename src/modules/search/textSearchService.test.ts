import { describe, expect, test, vi } from "vitest";
import type { PdfPageText } from "../../shared/pdf/text";
import {
  computeTextItemRects,
  createTextSearchSession,
  getSearchHighlightsForPage,
  summarizeTextLayerStatus,
} from "./textSearchService";

function pageText(pageIndex: number, text: string, status: PdfPageText["status"] = "available"): PdfPageText {
  return {
    pageIndex,
    text,
    status,
    itemCount: text ? 1 : 0,
    charCount: text.length,
  };
}

describe("textSearchService", () => {
  test("builds the text index only when a query requests a batch", async () => {
    const readPageText = vi.fn(async (pageIndex: number) =>
      [
        pageText(0, "合同第一页约定付款义务。"),
        pageText(1, "第二页是附件目录。"),
        pageText(2, "判决书再次提到合同履行。"),
      ][pageIndex],
    );
    const session = createTextSearchSession({
      pageCount: 3,
      readPageText,
    });

    expect(readPageText).not.toHaveBeenCalled();

    const firstBatch = await session.search("合同", { batchSize: 1, startPageIndex: 0 });

    expect(readPageText).toHaveBeenCalledTimes(1);
    expect(firstBatch.indexedPageIndexes).toEqual([0]);
    expect(firstBatch.pendingPageCount).toBe(2);
    expect(firstBatch.hits).toHaveLength(1);
    expect(firstBatch.hits[0]).toMatchObject({
      pageIndex: 0,
      pageNumber: 1,
      matchText: "合同",
    });

    const complete = await session.indexNextBatch({ batchSize: 2 });

    expect(readPageText).toHaveBeenCalledTimes(3);
    expect(complete.indexedPageIndexes).toEqual([0, 1, 2]);
    expect(complete.pendingPageCount).toBe(0);
    expect(complete.hits.map((hit) => hit.pageNumber)).toEqual([1, 3]);
  });

  test("默认命中不触发滚动，续批保留同一次定位，重选和换词分别更新与清除定位", async () => {
    const session = createTextSearchSession({
      pageCount: 2,
      readPageText: async (index) => pageText(index, "合同附件"),
    });
    const first = await session.search("合同", { batchSize: 1 });
    expect(first.navigationRequest).toBeUndefined();
    const id = first.hits[0]!.id;
    const request = session.selectHit(id).navigationRequest;
    expect(request).toEqual({ hitId: id });
    expect((await session.indexNextBatch()).navigationRequest).toBe(request);
    expect(session.selectHit(id).navigationRequest).not.toBe(request);
    expect(session.selectNextHit().navigationRequest?.hitId).toBe("p1-m0");
    expect(session.selectPreviousHit().navigationRequest?.hitId).toBe(id);
    expect((await session.search("附件")).navigationRequest).toBeUndefined();
  });

  test("tracks active hits and current page highlights", async () => {
    const session = createTextSearchSession({
      pageCount: 2,
      readPageText: async (pageIndex) =>
        [
          pageText(0, "合同甲方签署，合同乙方签署。"),
          pageText(1, "裁判理由未再出现关键词。"),
        ][pageIndex],
    });

    const searched = await session.search("合同", { batchSize: 2, startPageIndex: 0 });

    expect(searched.hits).toHaveLength(2);
    expect(getSearchHighlightsForPage(searched, 0)).toEqual([
      expect.objectContaining({ matchText: "合同", active: true }),
      expect.objectContaining({ matchText: "合同", active: false }),
    ]);

    const next = session.selectNextHit();

    expect(next.activeHit?.matchIndex).toBe(1);
    expect(getSearchHighlightsForPage(next, 0)).toEqual([
      expect.objectContaining({ active: false }),
      expect.objectContaining({ active: true }),
    ]);

    const previous = session.selectPreviousHit();

    expect(previous.activeHit?.matchIndex).toBe(0);
  });

  test("扫描页开头的文档在索引完成前不下全卷缺失结论", async () => {
    const session = createTextSearchSession({
      pageCount: 100,
      readPageText: async (pageIndex) => pageText(pageIndex, "", "missing"),
    });

    const partial = await session.search("案号", { batchSize: 2, startPageIndex: 0 });
    expect(partial.status).toBe("indexing");
    expect(partial.pendingPageCount).toBe(98);
    expect(partial.ocrHint).toBeNull();

    const state = await session.indexNextBatch({ batchSize: 98 });
    expect(state.status).toBe("needs-ocr");
    expect(state.textLayerStatus).toBe("missing");
    expect(state.pendingPageCount).toBe(0);
    expect(state.ocrHint).toEqual({
      visible: true,
      reason: "missing-text-layer",
      message: "当前 PDF 缺少可搜索文字层，建议先进行 OCR 后再搜索。",
      actionLabel: "转到 OCR",
    });
  });

  test("换词复用在途读取，重置后迟到的结果不会恢复查询或启动下一页", async () => {
    let release!: (value: PdfPageText) => void;
    const first = new Promise<PdfPageText>((resolve) => { release = resolve; });
    const readPageText = vi.fn(async (index: number) => index === 0 ? first : pageText(index, "附件"));
    const session = createTextSearchSession({ pageCount: 2, readPageText });
    const oldQuery = session.search("合同");
    const newQuery = session.search("附件");
    const calls = readPageText.mock.calls.length;
    session.reset();
    release(pageText(0, "合同"));
    await Promise.all([oldQuery, newQuery]);
    expect(calls).toBe(1);
    expect(readPageText).toHaveBeenCalledTimes(1);
    expect(session.getState()).toMatchObject({ query: "", status: "idle", hits: [] });
  });

  test("暂停期间读完的页面等恢复时才参与匹配，且只提取一次", async () => {
    const readPageText = vi.fn(async (index: number) => pageText(index, "证据"));
    const session = createTextSearchSession({ pageCount: 2, readPageText });
    const indexing = session.search("证据");
    const stopped = session.stopIndexing();
    await indexing;
    expect(session.getState()).toBe(stopped);
    expect(stopped.hits).toHaveLength(0);
    expect(stopped.pendingPageCount).toBe(2);
    expect(readPageText.mock.calls.flat()).toEqual([0]);
    const resumed = await session.indexNextBatch();
    expect(resumed.hits.map((hit) => hit.pageNumber)).toEqual([1, 2]);
    expect(readPageText.mock.calls.flat()).toEqual([0, 1]);
  });

  test("暂停期间失败的读取不缓存，恢复时可重新提取本页", async () => {
    const readPageText = vi.fn(async () => pageText(0, "证据"))
      .mockResolvedValueOnce(pageText(0, "", "unknown"))
      .mockRejectedValueOnce(new Error("读取失败"));
    const session = createTextSearchSession({ pageCount: 1, readPageText });
    for (let i = 0; i < 2; i += 1) {
      const indexing = session.search("证据");
      session.stopIndexing();
      await indexing;
    }
    expect((await session.indexNextBatch()).hits).toHaveLength(1);
    expect(readPageText).toHaveBeenCalledTimes(3);
  });

  test("失败页不阻挡后续结果，手动重试仅处理失败页并按页码合并", async () => {
    const readPageText = vi.fn(async (index: number) => pageText(index, "合同"));
    readPageText.mockRejectedValueOnce(new Error("私有路径"))
      .mockResolvedValueOnce({ ...pageText(1, "", "unknown"), errorMessage: "读取失败" });
    const session = createTextSearchSession({ pageCount: 4, readPageText });
    const state = await session.search("合同");
    expect(state.status).toBe("error");
    expect(state.errorMessage).not.toContain("私有路径");
    expect(state.hits.map((hit) => hit.pageNumber)).toEqual([3, 4]);
    expect(state.pendingPageCount).toBe(2);
    const retry = await session.indexNextBatch();
    expect(readPageText.mock.calls.flat()).toEqual([0, 1, 2, 3, 0, 1]);
    expect(retry.status).toBe("ready");
    expect(retry.errorMessage).toBeUndefined();
    expect(retry.hits.map((hit) => hit.pageNumber)).toEqual([1, 2, 3, 4]);
  });

  test("批量参数不是有限数时仍从有效页推进，避免空批反复调度", async () => {
    const readPageText = vi.fn(async (index: number) => pageText(index, "附件"));
    const session = createTextSearchSession({ pageCount: 2, readPageText });
    const result = await session.search("附件", { batchSize: NaN, startPageIndex: NaN });
    expect(result.status).toBe("ready");
    expect(readPageText.mock.calls.flat()).toEqual([0, 1]);
  });

  test("同一查询续批不重复匹配旧页，换词重算命中但不重读 PDF", async () => {
    const first = pageText(0, "合同附件");
    const getText = vi.fn(() => "合同附件");
    Object.defineProperty(first, "text", { get: getText });
    const readPageText = vi.fn(async (index: number) => index === 0 ? first : pageText(index, "合同"));
    const session = createTextSearchSession({ pageCount: 3, readPageText });
    await session.search("合同", { batchSize: 1 });
    getText.mockClear();
    const next = await session.indexNextBatch();
    expect(next.hits).toHaveLength(3);
    expect(getText).not.toHaveBeenCalled();
    expect((await session.search("附件")).hits.map((hit) => hit.pageNumber)).toEqual([1]);
    expect(readPageText).toHaveBeenCalledTimes(3);
  });

  test("reports empty only after all indexed text pages have no hits", async () => {
    const session = createTextSearchSession({
      pageCount: 2,
      readPageText: async (pageIndex) =>
        [
          pageText(0, "第一页只有目录。"),
          pageText(1, "第二页只有附录。"),
        ][pageIndex],
    });

    const state = await session.search("合同", { batchSize: 2, startPageIndex: 0 });

    expect(state.status).toBe("empty");
    expect(state.hits).toHaveLength(0);
    expect(state.ocrHint).toBeNull();
  });

  test("summarizes mixed text layer quality without treating partial scans as fully searchable", () => {
    expect(summarizeTextLayerStatus([pageText(0, "合同"), pageText(1, "", "missing")], 2)).toBe("partial");
    expect(summarizeTextLayerStatus([pageText(0, "", "missing"), pageText(1, "", "missing")], 2)).toBe("missing");
    expect(summarizeTextLayerStatus([pageText(0, ""), pageText(1, "")], 2)).toBe("poor");
  });
});

describe("computeTextItemRects（真实搜索高亮矩形；ISS-RDR-03 字符级 + 跨 item）", () => {
  const items = [
    // A4 页（595x842pt）顶部一行：基线 y=800（PDF 空间 y 向上），宽 200 高 10
    { str: "MUTUAL NON-DISCLOSURE AGREEMENT", transform: [10, 0, 0, 10, 60, 800], width: 200, height: 10 },
    { str: "reference fixture", transform: [10, 0, 0, 10, 60, 780], width: 80, height: 8 },
    { str: "无关键词行", transform: [10, 0, 0, 10, 60, 760], width: 60, height: 8 },
  ];

  test("item 内命中只覆盖命中字符段（字符级，非整 item 包围盒）", () => {
    const rects = computeTextItemRects(items, "non-disclosure", 842);
    expect(rects).toHaveLength(1);
    const charWidth = 200 / "MUTUAL NON-DISCLOSURE AGREEMENT".length; // 30 字符均匀推进
    const matchStart = "MUTUAL NON-DISCLOSURE AGREEMENT".toLowerCase().indexOf("non-disclosure");
    expect(rects[0].matchIndex).toBe(0);
    expect(rects[0].y).toBe(842 - 800 - 10);
    expect(rects[0].height).toBe(10);
    expect(rects[0].x).toBeCloseTo(60 + matchStart * charWidth, 6);
    expect(rects[0].width).toBeCloseTo("non-disclosure".length * charWidth, 6);
    // 字符级证据：矩形明显窄于整 item 宽 200
    expect(rects[0].width).toBeLessThan(200 * 0.75);
  });

  test("大小写不敏感；多命中逐项返回且 matchIndex 与命中序对齐", () => {
    const both = computeTextItemRects(
      [
        { str: "Contract A", transform: [1, 0, 0, 1, 10, 700], width: 50, height: 10 },
        { str: "contract B", transform: [1, 0, 0, 1, 10, 600], width: 50, height: 10 },
      ],
      "CONTRACT",
      842,
    );
    expect(both).toHaveLength(2);
    expect(both.map((rect) => rect.matchIndex)).toEqual([0, 1]);
    // 每个命中只覆盖 "contract" 8/10 字符 → 宽 40（整 item 50）
    expect(both[0].width).toBeCloseTo(40, 6);
    expect(both[1].width).toBeCloseTo(40, 6);
    expect(both[0].x).toBe(10);
  });

  test("跨 item 词组命中：每个涉及的 item 各出一个同 matchIndex 矩形（拼接空格不产矩形）", () => {
    const rects = computeTextItemRects(
      [
        // 拼接后 "Fixture A · text page PAGE 2 / 2"（两 item 之间插入分隔空格）
        { str: "Fixture A · text page", transform: [1, 0, 0, 1, 60, 800], width: 110, height: 12 },
        { str: "PAGE 2 / 2", transform: [1, 0, 0, 1, 400, 800], width: 60, height: 12 },
      ],
      "page PAGE",
      842,
    );
    expect(rects).toHaveLength(2);
    expect(rects.every((rect) => rect.matchIndex === 0)).toBe(true);
    // item 1 尾部 "page"（4/21 字符，从左端 60 起）
    const charWidth1 = 110 / 21;
    expect(rects[0].x).toBeCloseTo(60 + 17 * charWidth1, 6);
    expect(rects[0].width).toBeCloseTo(4 * charWidth1, 6);
    // item 2 头部 "PAGE"（4/10 字符，从左端 400 起）
    expect(rects[1].x).toBe(400);
    expect(rects[1].width).toBeCloseTo(4 * (60 / 10), 6);
  });

  test("跨 item 命中跨行时按各自基线产出矩形（不同 y）", () => {
    const rects = computeTextItemRects(
      [
        { str: "end of line one", transform: [1, 0, 0, 1, 60, 780], width: 90, height: 10 },
        { str: "line two starts", transform: [1, 0, 0, 1, 60, 760], width: 84, height: 10 },
      ],
      // 拼接判定：leftChar "e"（a-z）+ rightChar "l"（a-z）→ 无分隔空格，
      // joined = "end of line oneline two starts"，跨 item 命中 "oneline"
      "oneline",
      842,
    );
    expect(rects).toHaveLength(2);
    expect(rects[0].y).not.toBe(rects[1].y);
    expect(rects[0].y).toBe(842 - 780 - 10);
    expect(rects[1].y).toBe(842 - 760 - 10);
  });

  test("命中在 item 中段跨界时，延续侧扩展到 item 边界（合并矩形，抗比例字体偏差）", () => {
    // joined = "Fixture A · text page PAGE 2 / 2"；命中 "e PAGE" 起于 item1 中段、
    // 止于 item2 中段：item1 侧矩形从 est(字符20) 延伸到 item1 末端（宽 1 字符），
    // item2 侧矩形从 item2 左端延伸到 est(字符4)（"PAGE" 4 字符）。
    const rects = computeTextItemRects(
      [
        { str: "Fixture A · text page", transform: [1, 0, 0, 1, 60, 800], width: 110, height: 12 },
        { str: "PAGE 2 / 2", transform: [1, 0, 0, 1, 400, 800], width: 60, height: 12 },
      ],
      "e PAGE",
      842,
    );
    expect(rects).toHaveLength(2);
    const charWidth1 = 110 / 21;
    expect(rects[0].x).toBeCloseTo(60 + 20 * charWidth1, 6);
    expect(rects[0].width).toBeCloseTo(1 * charWidth1, 6); // 到 item1 右边界
    expect(rects[1].x).toBe(400); // item2 左边界
    expect(rects[1].width).toBeCloseTo(4 * (60 / 10), 6);
    expect(rects.every((rect) => rect.matchIndex === 0)).toBe(true);
  });

  test("无命中 / 空 query / 缺几何（transform/width/height 不全）跳过或返回空", () => {
    expect(computeTextItemRects(items, "不存在的词", 842)).toEqual([]);
    expect(computeTextItemRects(items, "  ", 842)).toEqual([]);
    expect(
      computeTextItemRects([{ str: "有词但缺 transform", width: 10, height: 5 }], "有词", 842),
    ).toEqual([]);
  });

  test("命中区间与 findSearchHits 同序：matchIndex 与页内命中序一致（rect↔hit 对齐合同）", () => {
    // 同一 items 上重复命中：page PAGE 的两个 "page" 各成一个 matchIndex
    const rects = computeTextItemRects(
      [
        { str: "Fixture A · text page", transform: [1, 0, 0, 1, 60, 800], width: 110, height: 12 },
        { str: "PAGE 2 / 2", transform: [1, 0, 0, 1, 400, 800], width: 60, height: 12 },
      ],
      "page",
      842,
    );
    expect(rects.map((rect) => rect.matchIndex)).toEqual([0, 1]);
  });
});
