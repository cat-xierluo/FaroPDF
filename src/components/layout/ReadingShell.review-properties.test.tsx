import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { ReadingShell } from "./ReadingShell";
import type { ReaderController, OpenDocumentCoordinator } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import type { TabHandle, TabControls } from "../../modules/reader/documentTabs";
import { createDefaultAppSettings } from "../../shared/settings/defaults";
import type { UtilityPanelId } from "./types";
import { parseAnnotationSidecar } from "../../modules/annotation/sidecar";
import type { Mark } from "../../modules/annotation/reviewModel";

// 用真实 ReadingShell / ReviewContext / ReviewBar / 属性栏和 journal；仅以确定性纸面入口替代
// 此测试环境无 Canvas/浏览器的 PDF 绘制。PDF 字典和外观的真实往返由独立 e2e 覆盖。
vi.mock("./ReaderCanvas", async () => {
  const { useCurrentReview } = await import("../review/useReview");
  const { newMark } = await import("../../modules/annotation/reviewModel");
  const { PageMarks } = await import("../review/PageMarks");
  return { ReaderCanvas() {
    const r = useCurrentReview();
    const rects = [{ x: 60, y: 100, width: 185, height: 30 }];
    const create = () => {
      const tool = r.tool;
      if (tool === "pointer" || tool === "eraser") return;
      const mark = newMark({ type: tool, pageIndex: 0, rects, ...r.appearance(tool) });
      if (tool === "note" || tool === "textbox") {
        r.choose("pointer");
        r.inspect(mark, { x: 0, y: 0 }, true, [mark]);
      } else r.commit([mark]);
    };
    return <div>
      <button type="button" onClick={create}>合成绘制</button>
      <button type="button" onClick={() => {
        const m = r.journal.local[0];
        if (m) r.inspect(m, { x: 0, y: 0 });
      }}>合成选中首条批注</button>
      <button type="button" onClick={() => r.inspect({ ...newMark({
        type: "rectangle", pageIndex: 0, rects, color: "#222832",
      }), embedded: true }, { x: 0, y: 0 })}>合成选中原文档批注</button>
      <div className="page-container"><PageMarks view={{ pageIndex: 0, width: 400, height: 600, scale: 1, rotation: 0 }} rotation={0}/></div>
      <output data-testid="synthetic-journal">{JSON.stringify(r.journal.local)}</output>
      <output data-testid="synthetic-preview">{JSON.stringify(r.draft ?? null)}</output>
    </div>;
  } };
});

const initialDoc = {
  documentId: "fixture-review-properties", path: "fictional/fixture.pdf", name: "fixture.pdf",
  fingerprint: "fixture-properties-fingerprint", currentPage: 1, pageCount: 1, zoom: 1,
  viewMode: "continuous", rotation: 0, textLayerStatus: "available", ocrStatus: "not-needed", dirty: false,
};
function setup(pageCount = 1) {
  const identity = "fixture-review-properties.identity";
  const key = "faropdf.review.v1." + identity;
  localStorage.removeItem(key);
  const reader = {
    state: { status: "ready", defaults: { viewMode: "continuous", zoom: 1 }, document: { ...initialDoc, pageCount },
      pageViewports: [{ pageIndex: 0, width: 400, height: 600, scale: 1, rotation: 0 }],
      renderRange: { startPage: 0, endPage: 0, pageNumbers: [1] } },
    getReviewIdentity: async () => identity, setCurrentPage: vi.fn(), outline: [], renderThumbnail: vi.fn().mockResolvedValue(undefined),
    getFileBytes: vi.fn().mockResolvedValue(null),
    getPageViewport: vi.fn().mockResolvedValue({ width: 400, height: 600, rotation: 0 }),
    renderPageToCanvas: vi.fn().mockResolvedValue(undefined),
    goToFirstPage: vi.fn(), goToLastPage: vi.fn(), goToPreviousPage: vi.fn(), goToNextPage: vi.fn(),
    setViewMode: vi.fn(), setZoom: vi.fn(), setZoomPreset: vi.fn(), zoomIn: vi.fn(), zoomOut: vi.fn(),
    rotateCounterClockwise: vi.fn(), rotateClockwise: vi.fn(),
  } as unknown as ReaderController;
  const search = { state: { status: "idle", hits: [], query: "", indexedPageIndexes: [] },
    setQuery: vi.fn(), selectHit: vi.fn(), selectPreviousHit: vi.fn(), selectNextHit: vi.fn() } as unknown as TextSearchController;
  const remove = vi.fn(), open = vi.fn();
  const coordinator = { open: vi.fn(), chooseFile: vi.fn(), cancel: vi.fn(), guardOpen: vi.fn(),
    pickerError: null, loading: null, clearPickerError: vi.fn() } as unknown as OpenDocumentCoordinator;
  let handle: TabHandle | null = null;
  const switchTo = vi.fn();
  const controls = {
    tabs: [{ id: 1, name: "fixture.pdf", ordinal: 1, state: "ready" }, { id: 2, name: "next.pdf", ordinal: 1, state: "ready" }],
    active: 1, activate: (id: number) => { if (handle?.allowSwitch()) switchTo(id); },
    close: () => handle?.close(), move: vi.fn(), add: vi.fn(),
  } as TabControls;
  const workspace = { active: true, controls, register: (next: TabHandle | null) => { handle = next; }, open, remove };
  function Harness() {
    const [panel, setPanel] = useState<UtilityPanelId>("none");
    return <ReadingShell workspace={workspace} reader={reader} search={search} settings={createDefaultAppSettings()}
      utilityPanel={panel} onUtilityPanelChange={setPanel} onSettingsChange={vi.fn()} openDocument={coordinator}/>;
  }
  const result = render(<Harness />);
  return { ...result, key, user: userEvent.setup(), reader, switchTo, remove, open, handle: () => handle };
}
const marks = () => JSON.parse(screen.getByTestId("synthetic-journal").textContent ?? "[]") as Mark[];
const preview = () => JSON.parse(screen.getByTestId("synthetic-preview").textContent ?? "null") as Mark | null;
const panel = () => screen.getByRole("complementary", { name: "批注属性" });
const bar = () => screen.getByRole("toolbar", { name: "批注工具" });

test("实际工具栏仅提供工具；属性默认/选中隔离、预览、明确保存、撤销重做和折叠", async () => {
  const f = setup();
  try {
    await waitFor(() => expect(screen.getByRole("button", { name: "批注" })).toBeEnabled());
    await f.user.click(screen.getByRole("button", { name: "批注" }));
    expect(screen.queryByRole("complementary", { name: "批注属性" })).not.toBeInTheDocument();
    expect(within(bar()).queryByLabelText("线宽")).not.toBeInTheDocument();
    await f.user.selectOptions(within(bar()).getByLabelText("选择形状工具"), "rectangle");
    expect(within(panel()).getByText("新建批注默认值")).toBeInTheDocument();
    await f.user.selectOptions(within(panel()).getByLabelText("线宽"), "7");
    await f.user.click(within(panel()).getByRole("button", { name: "虚线" }));
    fireEvent.change(within(panel()).getByLabelText("不透明度"), { target: { value: "45" } });
    expect(marks()).toHaveLength(0);
    expect(localStorage.getItem(f.key)).toBeNull();
    await f.user.click(screen.getByRole("button", { name: "合成绘制" }));
    expect(marks()[0]).toMatchObject({ type: "rectangle", opacity: .45, style: { strokeWidth: 7, strokeStyle: "dashed" } });
    expect(within(panel()).getByText("新建批注默认值")).toBeInTheDocument();
    await f.user.click(within(bar()).getByRole("button", { name: "画笔" }));
    expect(within(panel()).getByLabelText("线宽")).toHaveValue("2");
    expect(within(panel()).getByLabelText("不透明度")).toHaveValue("100");
    expect(within(panel()).queryByRole("group", { name: "线型" })).not.toBeInTheDocument();
    await f.user.click(within(bar()).getByRole("button", { name: "选择与移动" }));
    expect(screen.queryByRole("complementary", { name: "批注属性" })).not.toBeInTheDocument();
    await f.user.click(screen.getByRole("button", { name: "合成选中首条批注" }));
    expect(within(panel()).getByText("已选批注")).toBeInTheDocument();
    const before = localStorage.getItem(f.key);
    await f.user.selectOptions(within(panel()).getByLabelText("线宽"), "3");
    expect(preview()?.style?.strokeWidth).toBe(3);
    expect(marks()[0].style?.strokeWidth).toBe(7);
    expect(localStorage.getItem(f.key)).toBe(before);
    await f.user.click(within(panel()).getByRole("button", { name: "折叠批注属性" }));
    expect(within(panel()).getByRole("button", { name: "展开批注属性" })).toHaveAttribute("aria-expanded", "false");
    expect(within(panel()).queryByLabelText("线宽")).not.toBeInTheDocument();
    expect(f.container.querySelector(".reading-workspace")?.getAttribute("style")).toContain("48px");
    await f.user.click(within(panel()).getByRole("button", { name: "展开批注属性" }));
    expect(within(panel()).getByLabelText("线宽")).toHaveValue("3");
    await f.user.click(within(panel()).getByRole("button", { name: "保存属性" }));
    expect(marks()[0].style?.strokeWidth).toBe(3);
    expect(parseAnnotationSidecar(localStorage.getItem(f.key)!).annotations[0].style?.strokeWidth).toBe(3);
    await f.user.click(within(bar()).getByRole("button", { name: "撤销批注" }));
    expect(marks()[0].style?.strokeWidth).toBe(7);
    await f.user.click(within(bar()).getByRole("button", { name: "重做批注" }));
    expect(marks()[0].style?.strokeWidth).toBe(3);
    await f.user.selectOptions(within(bar()).getByLabelText("选择形状工具"), "rectangle");
    expect(within(panel()).getByLabelText("线宽")).toHaveValue("7");
    await f.user.click(within(bar()).getByRole("button", { name: "选择与移动" }));
    await f.user.click(screen.getByRole("button", { name: "合成选中原文档批注" }));
    expect(within(panel()).getByText("原文档批注 · 只读")).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "删除批注" })).not.toBeInTheDocument();
    expect(within(panel()).queryByLabelText("线宽")).not.toBeInTheDocument();
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});

test("正文草稿及属性草稿在搜索、设置、工作流、换标签和关闭时不自动提交，明确取消才离开", async () => {
  const f = setup();
  try {
    await waitFor(() => expect(screen.getByRole("button", { name: "批注" })).toBeEnabled());
    await f.user.click(screen.getByRole("button", { name: "批注" }));
    await f.user.click(within(bar()).getByRole("button", { name: "文本框" }));
    await f.user.click(screen.getByRole("button", { name: "合成绘制" }));
    expect(within(panel()).getByText("新建批注草稿")).toBeInTheDocument();
    await f.user.type(within(panel()).getByLabelText("批注内容"), "虚构文字");
    await f.user.selectOptions(within(panel()).getByLabelText("字号"), "20");
    expect(marks()).toHaveLength(0);
    expect(preview()?.style?.fontSize).toBe(20);
    await f.user.click(screen.getByRole("searchbox", { name: "全文搜索" }));
    expect(screen.queryByRole("complementary", { name: "搜索侧栏" })).not.toBeInTheDocument();
    await f.user.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.queryByRole("dialog", { name: "设置对话框" })).not.toBeInTheDocument();
    const exportMode = screen.getByRole("button", { name: "导出", exact: true });
    expect(exportMode).toBeDisabled();
    await f.user.click(exportMode);
    expect(screen.queryByRole("complementary", { name: "页面导出图片" })).not.toBeInTheDocument();
    expect(within(panel()).getByLabelText("批注内容")).toHaveValue("虚构文字");
    screen.getByRole("tab", { name: "next.pdf" }).focus();
    await f.user.keyboard("{Enter}");
    expect(f.switchTo).not.toHaveBeenCalled();
    act(() => f.handle()?.close());
    expect(f.remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(f.key)).toBeNull();
    expect(marks()).toHaveLength(0);
    await f.user.click(within(panel()).getByRole("button", { name: "保存批注" }));
    expect(marks()[0]).toMatchObject({ type: "textbox", content: "虚构文字", style: { fontSize: 20 } });
    const saved = localStorage.getItem(f.key);
    await f.user.click(screen.getByRole("button", { name: "合成选中首条批注" }));
    await f.user.selectOptions(within(panel()).getByLabelText("字号"), "24");
    expect(within(panel()).getByRole("button", { name: "保存属性" })).toBeEnabled();
    expect(marks()[0].style?.fontSize).toBe(20);
    await f.user.click(screen.getByRole("searchbox", { name: "全文搜索" }));
    expect(localStorage.getItem(f.key)).toBe(saved);
    await f.user.click(within(panel()).getByRole("button", { name: "取消修改" }));
    expect(marks()[0].style?.fontSize).toBe(20);
    expect(localStorage.getItem(f.key)).toBe(saved);
    await f.user.click(screen.getByRole("searchbox", { name: "全文搜索" }));
    expect(screen.getByRole("complementary", { name: "搜索侧栏" })).toBeInTheDocument();
    screen.getByRole("tab", { name: "next.pdf" }).focus();
    await f.user.keyboard("{Enter}");
    expect(f.switchTo).toHaveBeenCalledWith(2);
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});

test("真实 PageMarks 指针路径使用分工具默认属性，既有选中使用实际持久化样式", async () => {
  const f = setup();
  try {
    await waitFor(() => expect(screen.getByRole("button", { name: "批注" })).toBeEnabled());
    await f.user.click(screen.getByRole("button", { name: "批注" }));
    const layer = f.container.querySelector<SVGSVGElement>(".review-layer")!;
    const box = { x: 0, y: 0, width: 400, height: 600, left: 0, top: 0, right: 400, bottom: 600 } as DOMRect;
    vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(box);
    Object.defineProperty(layer, "setPointerCapture", { value: vi.fn() });
    const draw = (target: Element, from: [number, number], to: [number, number]) => {
      const event = (point: [number, number]) => ({ pointerId: 1, isPrimary: true, button: 0,
        clientX: point[0], clientY: point[1], pointerType: "mouse" });
      fireEvent.pointerDown(target, event(from));
      fireEvent.pointerMove(layer, event(to));
      fireEvent.pointerUp(layer, event(to));
    };
    await f.user.selectOptions(within(bar()).getByLabelText("选择形状工具"), "rectangle");
    await f.user.selectOptions(within(panel()).getByLabelText("线宽"), "8");
    await f.user.click(within(panel()).getByRole("button", { name: "虚线" }));
    fireEvent.change(within(panel()).getByLabelText("不透明度"), { target: { value: "40" } });
    draw(layer, [50, 75], [150, 130]);
    expect(marks()[0]).toMatchObject({ type: "rectangle", opacity: .4, style: { strokeWidth: 8, strokeStyle: "dashed" } });
    await f.user.click(within(bar()).getByRole("button", { name: "画笔" }));
    draw(layer, [80, 200], [120, 230]);
    expect(marks()[1]).toMatchObject({ type: "ink", opacity: 1, style: { strokeWidth: 2 } });
    expect(marks()[1].style?.strokeStyle).toBeUndefined();
    await f.user.click(within(bar()).getByRole("button", { name: "选择与移动" }));
    const rectangle = layer.querySelector('[data-mark-type="rectangle"] rect')!;
    draw(rectangle, [50, 75], [50, 75]);
    expect(within(panel()).getByText("已选批注")).toBeInTheDocument();
    expect(within(panel()).getByLabelText("线宽")).toHaveValue("8");
    await f.user.selectOptions(within(panel()).getByLabelText("线宽"), "4");
    expect(marks()[0].style?.strokeWidth).toBe(8);
    expect(layer.querySelector('[data-mark-type="rectangle"] rect')).toHaveAttribute("stroke-width", "4");
    await f.user.click(within(panel()).getByRole("button", { name: "保存属性" }));
    expect(marks()[0].style?.strokeWidth).toBe(4);
    expect(marks()[1].style?.strokeWidth).toBe(2);
    await f.user.click(within(bar()).getByRole("button", { name: "便笺" }));
    draw(layer, [180, 300], [180, 300]);
    await f.user.type(within(panel()).getByLabelText("批注内容"), "虚构便笺");
    await f.user.click(within(panel()).getByRole("button", { name: "保存批注" }));
    const note = layer.querySelector('[data-mark-type="note"] path')!;
    draw(note, [180, 300], [180, 300]);
    expect(within(panel()).getByText("已选批注")).toBeInTheDocument();
    expect(within(panel()).queryByLabelText("批注内容")).not.toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "编辑便笺" })).toBeEnabled();
    await f.user.click(screen.getByRole("searchbox", { name: "全文搜索" }));
    expect(screen.getByRole("complementary", { name: "搜索侧栏" })).toBeInTheDocument();
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});

test("实际 ReadingShell 只在状态栏提供跳页，快捷键打开同一个输入且设置中不可跳页", async () => {
  const f = setup(5);
  try {
    const toolbar = screen.getByTestId("app-toolbar");
    expect(within(toolbar).queryByRole("spinbutton", { name: "页码" })).not.toBeInTheDocument();
    expect(within(toolbar).queryByRole("button", { name: "上一页" })).not.toBeInTheDocument();
    expect(within(toolbar).queryByRole("button", { name: "下一页" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "页码" })).not.toBeInTheDocument();
    await f.user.keyboard("{Control>}l{/Control}");
    const status = screen.getByTestId("status-bar");
    const input = within(status).getByRole("spinbutton", { name: "页码" });
    expect(input).toHaveFocus();
    await f.user.clear(input);
    await f.user.type(input, "3{Enter}");
    expect(f.reader.setCurrentPage).toHaveBeenCalledTimes(1);
    expect(f.reader.setCurrentPage).toHaveBeenCalledWith(3);
    expect(within(status).queryByRole("spinbutton")).not.toBeInTheDocument();
    await f.user.click(within(status).getByRole("button", { name: "跳转页码" }));
    await f.user.click(within(status).getByRole("button", { name: "下一页" }));
    expect(f.reader.goToNextPage).toHaveBeenCalledTimes(1);
    await f.user.keyboard("{Escape}");
    await f.user.click(screen.getByRole("button", { name: "设置" }));
    expect(within(status).getByRole("button", { name: "跳转页码" })).toBeDisabled();
    await f.user.keyboard("{Control>}l{/Control}");
    expect(within(status).queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(f.reader.setCurrentPage).toHaveBeenCalledTimes(1);
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});

test("生产左三入口唯一真实接线：三态布局不改缩放，综合侧栏四分区，整理独立于批注", async () => {
  const f = setup(5);
  try {
    const group = screen.getByRole("group", { name: "布局、整理与综合侧栏" });
    const layout = within(group).getByRole("combobox", { name: "视图模式" });
    const organize = within(group).getByRole("button", { name: "页面整理" });
    const sidebar = within(group).getByRole("button", { name: "综合侧栏" });
    expect(screen.getAllByRole("combobox", { name: "视图模式" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "页面整理" })).toHaveLength(1);
    expect(within(layout).getAllByRole("option").map(option => (option as HTMLOptionElement).value))
      .toEqual(["continuous", "single", "double"]);
    await f.user.selectOptions(layout, "double");
    expect(f.reader.setViewMode).toHaveBeenCalledTimes(1);
    expect(f.reader.setViewMode).toHaveBeenCalledWith("double");
    expect(f.reader.setZoomPreset).not.toHaveBeenCalled();
    expect(f.reader.setZoom).not.toHaveBeenCalled();
    await f.user.click(sidebar);
    const panel = screen.getByTestId("reader-navigation-panel");
    expect(within(panel).getAllByRole("tab").map(tab => tab.textContent)).toEqual(["缩略图", "大纲", "书签", "批注"]);
    await f.user.click(within(panel).getByRole("tab", { name: "大纲" }));
    expect(within(panel).getByText("此 PDF 没有内置大纲。")).toBeInTheDocument();
    await f.user.click(within(panel).getByRole("tab", { name: "书签" }));
    expect(within(panel).getByRole("button", { name: "添加第 1 页书签" })).toBeEnabled();
    await f.user.click(within(panel).getByRole("tab", { name: "批注" }));
    expect(within(panel).getByRole("tab", { name: "批注" })).toHaveAttribute("aria-selected", "true");
    await f.user.click(sidebar);
    expect(screen.queryByTestId("reader-navigation-panel")).not.toBeInTheDocument();
    await f.user.click(organize);
    expect(organize).toHaveAttribute("aria-pressed", "true");
    expect(organize).toBeDisabled();
    expect(screen.queryByRole("toolbar", { name: "批注工具" })).not.toBeInTheDocument();
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});

test("五个一级模式复用实际面板、上下文定位、互斥、明确禁用与表单草稿守卫", async () => {
  const f = setup(5);
  try {
    const modes = screen.getByRole("group", { name: "一级模式" });
    const mode = (name: string) => within(modes).getByRole("button", { name, exact: true });
    expect(within(modes).getAllByRole("button")).toHaveLength(5);
    expect(mode("编辑")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "更多文档工具" })).not.toBeInTheDocument();
    await waitFor(() => expect(mode("批注")).toBeEnabled());
    await f.user.click(mode("批注"));
    expect(mode("批注")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("toolbar", { name: "批注工具" })).toBeInTheDocument();
    await f.user.click(mode("导出"));
    const imagePanel = await screen.findByRole("complementary", { name: "页面导出图片" });
    const tools = screen.getByRole("toolbar", { name: "当前模式工具" });
    const imageTool = within(tools).getByRole("button", { name: "页面图片" });
    await waitFor(() => expect(imageTool).toBeEnabled());
    await f.user.click(imageTool);
    expect(within(imagePanel).getByRole("heading", { name: "导出页面图片" })).toHaveFocus();
    expect(mode("批注")).toHaveAttribute("aria-pressed", "false");
    expect(mode("导出")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("toolbar", { name: "批注工具" })).not.toBeInTheDocument();
    await f.user.click(mode("填写和签名"));
    const form = await screen.findByRole("complementary", { name: "填写和签名" });
    expect(imagePanel).not.toBeInTheDocument();
    expect(mode("填写和签名")).toHaveAttribute("aria-pressed", "true");
    expect(mode("导出")).toHaveAttribute("aria-pressed", "false");
    await f.user.type(within(form).getByRole("textbox", { name: "文字" }), "合成未保存");
    expect(mode("导出")).toBeDisabled();
    expect(mode("批注")).toBeDisabled();
    expect(mode("扫描和文本识别")).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(within(form).getByRole("textbox", { name: "文字" })).toHaveValue("合成未保存");
    await f.user.click(within(form).getByRole("button", { name: "关闭", exact: true }));
    await f.user.click(within(form).getByRole("button", { name: "继续编辑" }));
    expect(within(form).getByRole("textbox", { name: "文字" })).toHaveValue("合成未保存");
    await f.user.click(within(form).getByRole("button", { name: "关闭", exact: true }));
    await f.user.click(within(form).getByRole("button", { name: "放弃修改并关闭" }));
    expect(screen.queryByRole("toolbar", { name: "当前模式工具" })).not.toBeInTheDocument();
    await f.user.click(mode("扫描和文本识别"));
    const ocr = await screen.findByRole("complementary", { name: "扫描与 OCR" });
    const scanTools = screen.getByRole("toolbar", { name: "当前模式工具" });
    expect(within(scanTools).getByRole("button", { name: /增强扫描/ })).toBeDisabled();
    expect(within(scanTools).getByRole("button", { name: /方向校正/ })).toBeDisabled();
    const crop = within(scanTools).getByRole("button", { name: "裁剪" });
    await waitFor(() => expect(crop).toBeEnabled());
    await f.user.click(crop);
    expect(within(ocr).getByRole("heading", { name: "扫描裁边" })).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "扫描与 OCR" })).not.toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: "当前模式工具" })).not.toBeInTheDocument();
  } finally { f.unmount(); localStorage.removeItem(f.key); }
});
