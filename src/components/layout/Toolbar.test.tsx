import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { ReaderController } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import { Toolbar } from "./Toolbar";
import { DocumentTitlebar } from "./DocumentTitlebar";

function makeReader(loaded = false): ReaderController {
  return {
    state: {
      status: "ready",
      defaults: { viewMode: "continuous", zoom: 1 },
      document: loaded ? {
        documentId: "doc-toolbar-test",
        path: "/case/contract.pdf",
        fingerprint: "fp-toolbar-test",
        name: "contract.pdf",
        currentPage: 2,
        pageCount: 10,
        zoom: 1.5,
        viewMode: "continuous",
        rotation: 0,
        textLayerStatus: "available",
        ocrStatus: "not-needed",
        dirty: false,
      } : null,
      pageViewports: [],
      renderRange: { startPage: 0, endPage: 0, pageNumbers: [] },
      errorMessage: undefined,
    },
    openFile: vi.fn(),
    closeCurrentDocument: vi.fn(),
    goToPreviousPage: vi.fn(),
    goToNextPage: vi.fn(),
    setCurrentPage: vi.fn(),
    zoomOut: vi.fn(),
    zoomIn: vi.fn(),
    setViewMode: vi.fn(),
    setZoom: vi.fn(),
    setZoomPreset: vi.fn(),
    rotateCounterClockwise: vi.fn(),
    rotateClockwise: vi.fn(),
  } as unknown as ReaderController;
}

function makeSearch(): TextSearchController {
  return {
    state: {
      status: "idle",
      hits: [],
      query: "",
    },
    setQuery: vi.fn(),
  } as unknown as TextSearchController;
}

function renderToolbar({
  loaded = false,
  reader = makeReader(loaded),
  search = makeSearch(),
  utilityPanel = "none" as const,
  onRightPanelChange = vi.fn(),
  onUtilityPanelChange = vi.fn(),
} = {}) {
  const toolbar = (currentReader: ReaderController) => (
    <Toolbar
      activeMode="read"
      onCommand={vi.fn()}
      onModeChange={vi.fn()}
      onRightPanelChange={onRightPanelChange}
      onUtilityPanelChange={onUtilityPanelChange}
      reader={currentReader}
      search={search}
      utilityPanel={utilityPanel}
    />
  );
  const result = render(toolbar(reader));
  const updateReader = (next: ReaderController) => result.rerender(toolbar(next));
  return { ...result, onRightPanelChange, onUtilityPanelChange, reader, search, updateReader };
}

describe("第一阶段生产工具栏", () => {
  test("只渲染文件、页面导航、阅读视图、全文搜索、应用五段", () => {
    const { container } = renderToolbar();
    const sections = Array.from(container.querySelectorAll<HTMLElement>("[data-section]"));

    expect(sections.map((section) => section.dataset.section)).toEqual([
      "file",
      "navigation",
      "reading",
      "search",
      "application",
    ]);
    expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual([
      "文件",
      "页面导航",
      "阅读视图",
      "全文搜索",
      "应用",
    ]);
  });

  test("冻结工作流既不启用，也不以禁用按钮露出", () => {
    renderToolbar({ loaded: true });

    for (const name of [
      "页面管理",
      "A 批注",
      "T 编辑",
      "导出",
      "填写和签名",
      "扫描和文本识别",
      "工具",
      "摘要面板",
      "导出与交付",
    ]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  test("未打开文档时仅文件打开与设置可操作", () => {
    renderToolbar();

    expect(screen.getByRole("button", { name: "打开 PDF" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "设置" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "关闭当前 PDF" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "缩略图与大纲" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "页码" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "缩小" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "放大" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "视图模式" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "逆时针旋转" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "顺时针旋转" })).toBeDisabled();
    expect(screen.getByRole("searchbox", { name: "全文搜索" })).toBeDisabled();
  });

  test("打开文档后页面、缩放、视图与旋转都调用真实 reader 动作", async () => {
    const user = userEvent.setup();
    const reader = makeReader(true);
    renderToolbar({ loaded: true, reader });

    expect(screen.getByRole("button", { name: "在新标签页打开 PDF" })).toBeEnabled();
    expect(screen.getByText("150%")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "页码" })).toHaveValue(2);
    expect(screen.getByText("/ 10")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "上一页" }));
    await user.click(screen.getByRole("button", { name: "下一页" }));
    await user.click(screen.getByRole("button", { name: "缩小" }));
    await user.click(screen.getByRole("button", { name: "放大" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "视图模式" }), "single");
    await user.click(screen.getByRole("button", { name: "逆时针旋转" }));
    await user.click(screen.getByRole("button", { name: "顺时针旋转" }));

    expect(reader.goToPreviousPage).toHaveBeenCalledTimes(1);
    expect(reader.goToNextPage).toHaveBeenCalledTimes(1);
    expect(reader.zoomOut).toHaveBeenCalledTimes(1);
    expect(reader.zoomIn).toHaveBeenCalledTimes(1);
    expect(reader.setViewMode).toHaveBeenCalledWith("single");
    expect(reader.rotateCounterClockwise).toHaveBeenCalledTimes(1);
    expect(reader.rotateClockwise).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "关闭当前 PDF" })).not.toBeInTheDocument();
    expect(screen.queryByText("contract.pdf")).not.toBeInTheDocument();
  });

  test("适合整页与实际大小仅通过缩放预设选择，分别派发一次", async () => {
    const user = userEvent.setup();
    const reader = makeReader(true);
    renderToolbar({ loaded: true, reader });
    expect(screen.queryByRole("button", { name: "适合整页" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "缩放预设" }), "fit-page");
    expect(reader.setZoomPreset).toHaveBeenCalledExactlyOnceWith("fit-page");
    await user.selectOptions(screen.getByRole("combobox", { name: "缩放预设" }), "1");
    expect(reader.setZoom).toHaveBeenCalledExactlyOnceWith(1);
  });

  test("文件名是独立文档标签，只有关闭按钮能关闭文档", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    const { rerender } = render(<DocumentTitlebar name="contract.pdf" onClose={close}/>);
    await user.click(screen.getByText("contract.pdf"));
    expect(close).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "关闭当前 PDF" }));
    expect(close).toHaveBeenCalledTimes(1);
    rerender(<DocumentTitlebar name="contract.pdf" onClose={close} busy/>);
    expect(screen.getByRole("button", { name: "关闭当前 PDF" })).toBeDisabled();
  });

  test("页码输入按文档边界收敛并提交", async () => {
    const user = userEvent.setup();
    const reader = makeReader(true);
    const { updateReader } = renderToolbar({ loaded: true, reader });
    // 与控制器的实际行为一致，提交后由文档状态回传当前页。
    vi.mocked(reader.setCurrentPage).mockImplementation((currentPage) => {
      updateReader({
        ...reader,
        state: { ...reader.state, document: { ...reader.state.document!, currentPage } },
      });
    });
    const pageInput = screen.getByRole("spinbutton", { name: "页码" });

    await user.clear(pageInput);
    await user.type(pageInput, "99{Enter}");
    expect(reader.setCurrentPage).toHaveBeenCalledWith(10);
    expect(pageInput).toHaveValue(10);

    await user.clear(pageInput);
    await user.type(pageInput, "0{Enter}");
    expect(reader.setCurrentPage).toHaveBeenLastCalledWith(1);
    expect(pageInput).toHaveValue(1);

    await user.clear(pageInput);
    await user.type(pageInput, "7{Escape}");
    expect(reader.setCurrentPage).toHaveBeenCalledTimes(2);
    expect(pageInput).toHaveValue(1);
  });

  test("导航、搜索与设置只控制对应面板", async () => {
    const user = userEvent.setup();
    const reader = makeReader(true);
    const search = makeSearch();
    const onRightPanelChange = vi.fn();
    const onUtilityPanelChange = vi.fn();
    renderToolbar({ loaded: true, reader, search, onRightPanelChange, onUtilityPanelChange });

    await user.click(screen.getByRole("button", { name: "缩略图与大纲" }));
    const input = screen.getByRole("searchbox", { name: "全文搜索" });
    await user.click(input);
    await user.type(input, "证据");
    await user.click(screen.getByRole("button", { name: "设置" }));

    expect(onUtilityPanelChange).toHaveBeenNthCalledWith(1, "summary");
    expect(onRightPanelChange).toHaveBeenCalledWith("search");
    expect(search.setQuery).toHaveBeenLastCalledWith("据");
    expect(onUtilityPanelChange).toHaveBeenLastCalledWith("settings");
  });
});
