import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../../App";
import type { PdfPageText } from "../../shared/pdf/text";
import type { TextLayerStatus } from "../../shared/pdf/types";
import { loadPdfFromFile } from "../reader/pdfReaderService";

vi.mock("../reader/pdfReaderService", () => ({
  loadPdfFromFile: vi.fn(),
}));

function pageText(pageIndex: number, text: string, status: PdfPageText["status"] = "available"): PdfPageText {
  return {
    pageIndex,
    text,
    status,
    itemCount: text ? 1 : 0,
    charCount: text.length,
  };
}

function mockLoadedPdf({
  pages,
  textLayerStatus,
  fingerprint = "search-fixture",
}: {
  pages: PdfPageText[];
  textLayerStatus: TextLayerStatus;
  fingerprint?: string;
}) {
  const getPageText = vi.fn(async (pageIndex: number) => pages[pageIndex]);

  vi.mocked(loadPdfFromFile).mockImplementation(async (file: File) => ({
    metadata: {
      fileName: file.name,
      fingerprint,
      pageCount: pages.length,
      initialViewport: {
        pageIndex: 0,
        width: 612,
        height: 792,
        rotation: 0,
        scale: 1,
      },
      textLayerStatus,
    },
    getPageViewport: vi.fn(),
    getAllPageViewports: vi.fn(async () =>
      pages.map((_, pageIndex) => ({ pageIndex, width: 612, height: 792, rotation: 0 as const, scale: 1 }))),
    getPageText,
    getRawTextContent: vi.fn(async () => null),
    renderPageToCanvas: vi.fn(async () => undefined),
    renderThumbnail: vi.fn(async () => undefined),
      renderTextLayer: vi.fn(async () => undefined),
      findTextRects: vi.fn(async () => []),
    getOutline: vi.fn(async () => []),
    destroy: vi.fn(async () => undefined),
  }));

  return getPageText;
}

describe("search UI integration", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromFile).mockReset();
  });

  test("searches a loaded PDF on demand and navigates between hits", async () => {
    const user = // The hidden file input is pointer-events:none (WKWebView hit-testing fix); uploads drive it programmatically.
    userEvent.setup({ pointerEventsCheck: 0 });
    const getPageText = mockLoadedPdf({
      textLayerStatus: "available",
      pages: [
        pageText(0, "合同第一页约定付款义务。"),
        pageText(1, "附件目录没有关键词。"),
        pageText(2, "第三页记录合同履行情况。"),
      ],
    });
    render(<App />);

    const file = new File([new Uint8Array([1, 2, 3])], "search-fixture.pdf", {
      type: "application/pdf",
    });
    await user.upload(screen.getByLabelText("选择本地 PDF 文件"), file);

    await waitFor(() => expect(loadPdfFromFile).toHaveBeenCalledWith(file, undefined, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    // ISS-RDR-03：打开后 reader 侧逐页探测文字层（pageTextLayers），getPageText
    // 不再「只在搜索时」被调用；搜索会话独立建索引（复用同一 readPageText mock）。
    await waitFor(() => expect(getPageText).toHaveBeenCalledTimes(3));

    await user.type(screen.getByRole("searchbox", { name: "全文搜索" }), "合同");

    const searchResults = await screen.findByRole("region", { name: "搜索结果" });
    expect(searchResults).toBeInTheDocument();
    expect(within(searchResults).getByTestId("search-results-count")).toHaveTextContent("2");
    expect(within(searchResults).getAllByTestId("search-results-item")).toHaveLength(2);
    expect(within(searchResults).getAllByText("Line 1")).toHaveLength(2);
    // 2026-08-15：页内高亮从文字 chips 换成真实矩形层（.page-search-rects）。
    // 本测试的 reader mock findTextRects 返回空数组 → 容器渲染但矩形数 0；
    // 真实几何断言在 tests/e2e/reader-renders（真 pdfjs）与 verify:prod-render。
    const rectsLayers = screen.getAllByTestId(/^page-search-rects-\d+$/);
    expect(rectsLayers.length).toBeGreaterThan(0);
    expect(screen.queryByText(/搜索命中|当前页高亮/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一个命中" }));

    expect(await screen.findByText("页码：3 / 3")).toBeInTheDocument();
  });

  test("shows an OCR hint when searching a scanned PDF without text layer", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLoadedPdf({
      textLayerStatus: "missing",
      pages: [pageText(0, "", "missing"), pageText(1, "", "missing")],
    });
    render(<App />);

    const file = new File([new Uint8Array([1, 2, 3])], "scan-fixture.pdf", {
      type: "application/pdf",
    });
    await user.upload(screen.getByLabelText("选择本地 PDF 文件"), file);
    await user.type(screen.getByRole("searchbox", { name: "全文搜索" }), "案号");

    expect(await screen.findByText("当前 PDF 缺少可搜索文字层，建议先进行 OCR 后再搜索。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "转到 OCR" })).not.toBeInTheDocument();
  });

  test("resets search state when switching same-page PDFs without fingerprints", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let resolveFirstSearch!: (page: PdfPageText) => void;
    const firstSearchResult = new Promise<PdfPageText>((resolve) => {
      resolveFirstSearch = resolve;
    });
    const firstGetPageText = vi.fn(async () => firstSearchResult);
    const secondGetPageText = vi.fn(async () => pageText(0, "第二份 PDF 只有目录。"));

    vi.mocked(loadPdfFromFile).mockImplementation(async (file: File) => ({
      metadata: {
        fileName: file.name,
        fingerprint: undefined,
        pageCount: 1,
        initialViewport: {
        pageIndex: 0,
        width: 612,
        height: 792,
        rotation: 0,
        scale: 1,
      },
      textLayerStatus: "available" as const,
    },
    getPageViewport: vi.fn(async () => ({
      pageIndex: 0,
      width: 612,
      height: 792,
      rotation: 0 as const,
      scale: 1,
    })),
    getAllPageViewports: vi.fn(async () => [{ pageIndex: 0, width: 612, height: 792, rotation: 0 as const, scale: 1 }]),
    getPageText: firstGetPageText,
    getRawTextContent: vi.fn(async () => null),
    renderPageToCanvas: vi.fn(async () => undefined),
    renderThumbnail: vi.fn(async () => undefined),
      renderTextLayer: vi.fn(async () => undefined),
      findTextRects: vi.fn(async () => []),
    getOutline: vi.fn(async () => []),
    destroy: vi.fn(async () => undefined),
  }));
    render(<App />);

    const fileInput = screen.getByLabelText("选择本地 PDF 文件");
    await user.upload(fileInput, new File([new Uint8Array([1])], "first.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(loadPdfFromFile).toHaveBeenCalledTimes(1));

    await user.type(screen.getByRole("searchbox", { name: "全文搜索" }), "Alpha");
    await waitFor(() => expect(firstGetPageText).toHaveBeenCalled());

    // 首次载入后阅读会话重建，换卷必须操作当前工具栏的输入框。
    await user.upload(screen.getByLabelText("选择本地 PDF 文件"), new File([new Uint8Array([2])], "second.pdf", { type: "application/pdf" }));
    expect(await screen.findAllByText("second.pdf")).not.toHaveLength(0);
    expect(loadPdfFromFile).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByRole("searchbox", { name: "全文搜索" })).toHaveValue(""));

    await act(async () => {
      resolveFirstSearch(pageText(0, "Alpha snippet from first PDF."));
      await firstSearchResult;
    });

    expect(screen.getByRole("searchbox", { name: "全文搜索" })).toHaveValue("");
    expect(screen.queryByText(/命中 \d+ 处/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Alpha snippet/)).not.toBeInTheDocument();
    // ISS-RDR-03：reader 侧对新文档也会做逐页文字层探测（pageTextLayers），
    // 但搜索会话仍不自动建索引（无 query）——secondGetPageText 哨兵保持零调用。
    expect(secondGetPageText).not.toHaveBeenCalled();
  });
});
