import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StatusBar } from "./StatusBar";
import type { ReaderState } from "../../modules/reader/readerState";

function makeReaderState(overrides: Partial<ReaderState> = {}): ReaderState {
  return {
    status: "ready",
    defaults: { viewMode: "continuous", zoom: 1 },
    document: null,
    pageViewports: [],
    renderRange: { startPage: 0, endPage: 0, pageNumbers: [] },
    errorMessage: undefined,
    ...overrides,
  } as unknown as ReaderState;
}

describe("StatusBar language toggle (ISS-NEW-G)", () => {
  test("默认 language=zh-CN 时「简体中文」按钮 active + 「English」可点", () => {
    render(<StatusBar readerState={makeReaderState()} language="zh-CN" onLanguageChange={() => undefined} />);
    const zh = screen.getByTestId("status-bar-language-zh-CN");
    const en = screen.getByTestId("status-bar-language-en");
    expect(zh).toHaveAttribute("aria-pressed", "true");
    expect(en).toHaveAttribute("aria-pressed", "false");
    expect(zh).toBeDisabled();
    expect(en).toBeEnabled();
  });

  test("language=en 时「English」active + 「简体中文」可点", () => {
    render(<StatusBar readerState={makeReaderState()} language="en" onLanguageChange={() => undefined} />);
    expect(screen.getByTestId("status-bar-language-en")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("status-bar-language-zh-CN")).toBeEnabled();
  });

  test("点击非当前语言 → 调 onLanguageChange 传对应 id", () => {
    const onLanguageChange = vi.fn();
    render(<StatusBar readerState={makeReaderState()} language="zh-CN" onLanguageChange={onLanguageChange} />);
    fireEvent.click(screen.getByTestId("status-bar-language-en"));
    expect(onLanguageChange).toHaveBeenCalledWith("en");
    expect(onLanguageChange).toHaveBeenCalledTimes(1);
  });

  test("无 onLanguageChange 时两个 toggle 都 disabled（纯展示）", () => {
    render(<StatusBar readerState={makeReaderState()} language="zh-CN" />);
    expect(screen.getByTestId("status-bar-language-zh-CN")).toBeDisabled();
    expect(screen.getByTestId("status-bar-language-en")).toBeDisabled();
  });

  test("未传 language 时默认 zh-CN", () => {
    render(<StatusBar readerState={makeReaderState()} onLanguageChange={() => undefined} />);
    expect(screen.getByTestId("status-bar-language-zh-CN")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("StatusBar OCR 模式状态栏（ISS-NEW-G 2026-06-22 收口）", () => {
  test("activeMode='ocr' 时渲染光标位置 + 状态文字，不渲染 read 模式 5 标签", () => {
    render(
      <StatusBar
        activeMode="ocr"
        ocrState={{ cursorPage: 3, jobStatus: "running" }}
        readerState={makeReaderState()}
      />,
    );
    expect(screen.getByTestId("status-bar")).toHaveAttribute("data-mode", "ocr");
    expect(screen.getByTestId("status-bar-ocr-cursor")).toHaveTextContent(/光标位置：第 3 页/);
    expect(screen.getByTestId("status-bar-ocr-status")).toHaveTextContent(/运行中/);
    // read 模式专属 5 标签不渲染
    expect(screen.queryByText(/^页码：/)).toBeNull();
    expect(screen.queryByText(/^缩放：/)).toBeNull();
    expect(screen.queryByText(/^视图：/)).toBeNull();
  });

  test("ocrState.cursorPage=null 时显示「-」占位", () => {
    render(
      <StatusBar
        activeMode="ocr"
        ocrState={{ cursorPage: null, jobStatus: "idle" }}
        readerState={makeReaderState()}
      />,
    );
    expect(screen.getByTestId("status-bar-ocr-cursor")).toHaveTextContent(/-$/);
  });

  test("ocrState.jobStatus='idle' 时状态文字为「空闲」", () => {
    render(
      <StatusBar
        activeMode="ocr"
        ocrState={{ cursorPage: 1, jobStatus: "idle" }}
        readerState={makeReaderState()}
      />,
    );
    expect(screen.getByTestId("status-bar-ocr-status")).toHaveTextContent(/空闲/);
  });

  test("OCR 状态 6 枚举（queued/running/completed/failed/cancelled）正确查表", () => {
    const cases = [
      { status: "queued" as const, expected: /排队中/ },
      { status: "running" as const, expected: /运行中/ },
      { status: "completed" as const, expected: /已完成/ },
      { status: "failed" as const, expected: /已失败/ },
      { status: "cancelled" as const, expected: /已取消/ },
    ];
    for (const { status, expected } of cases) {
      const { unmount } = render(
        <StatusBar
          activeMode="ocr"
          ocrState={{ cursorPage: 1, jobStatus: status }}
          readerState={makeReaderState()}
        />,
      );
      expect(screen.getByTestId("status-bar-ocr-status")).toHaveTextContent(expected);
      unmount();
    }
  });

  test("activeMode=read 时不渲染 OCR 字段（默认行为保留）", () => {
    render(<StatusBar readerState={makeReaderState()} />);
    expect(screen.queryByTestId("status-bar-ocr-cursor")).toBeNull();
    expect(screen.queryByTestId("status-bar-ocr-status")).toBeNull();
    expect(screen.getByTestId("status-bar")).not.toHaveAttribute("data-mode", "ocr");
  });

  test("activeMode=ocr 但 ocrState 未传时退化为 idle 状态（防御）", () => {
    render(<StatusBar activeMode="ocr" readerState={makeReaderState()} />);
    expect(screen.getByTestId("status-bar-ocr-status")).toHaveTextContent(/空闲/);
    expect(screen.getByTestId("status-bar-ocr-cursor")).toHaveTextContent(/-$/);
  });

  test("OCR 模式仍显示语言 toggle（与 read 模式共享）", () => {
    render(
      <StatusBar
        activeMode="ocr"
        language="en"
        ocrState={{ cursorPage: 2, jobStatus: "running" }}
        readerState={makeReaderState()}
      />,
    );
    expect(screen.getByTestId("status-bar-language-en")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("status-bar-ocr-status")).toHaveTextContent(/Running/);
  });
});

describe("生产状态栏页码入口", () => {
  function readerAt(page: number, documentId = "page-fixture") {
    return makeReaderState({ document: {
      documentId, name: "合成.pdf", currentPage: page, pageCount: 5, viewMode: "continuous",
      zoom: 1, zoomMode: "fit-width", textLayerStatus: "available", dirty: false,
    } as ReaderState["document"] });
  }

  test("仅展开时渲染同一个页码输入，提交/取消及组外失焦不重复跳转", async () => {
    const user = userEvent.setup();
    const navigation = { enabled: true, request: 0, onPage: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn() };
    render(<><button>其他焦点</button><StatusBar readerState={readerAt(2)} pageNavigation={navigation}/></>);
    const trigger = screen.getByRole("button", { name: "跳转页码" });
    expect(trigger).toHaveTextContent("页码：2 / 5");
    expect(screen.queryByRole("spinbutton", { name: "页码" })).not.toBeInTheDocument();
    await user.click(trigger);
    const input = screen.getByRole("spinbutton", { name: "页码" });
    expect(input).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.clear(input);
    await user.type(input, "9{Enter}");
    expect(navigation.onPage.mock.calls).toEqual([[5]]);
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    await user.click(trigger);
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "4{Escape}");
    expect(navigation.onPage).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "3");
    await user.click(screen.getByRole("button", { name: "其他焦点" }));
    expect(navigation.onPage.mock.calls).toEqual([[5], [3]]);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "2.5{Enter}");
    expect(navigation.onPage).toHaveBeenCalledTimes(2);
  });

  test("同组翻页不先兑现输入稿；首末页谓词保留，失焦不重复", async () => {
    const user = userEvent.setup();
    const navigation = { enabled: true, request: 0, onPage: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn() };
    const f = render(<StatusBar readerState={readerAt(1)} pageNavigation={navigation}/>);
    await user.click(screen.getByRole("button", { name: "跳转页码" }));
    const group = screen.getByRole("group", { name: "页码导航" });
    expect(within(group).getByRole("button", { name: "上一页" })).toBeDisabled();
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "4");
    await user.click(within(group).getByRole("button", { name: "下一页" }));
    expect(navigation.onNext).toHaveBeenCalledTimes(1);
    expect(navigation.onPage).not.toHaveBeenCalled();
    expect(group).toBeInTheDocument();
    f.rerender(<StatusBar readerState={readerAt(5)} pageNavigation={navigation}/>);
    expect(within(group).getByRole("button", { name: "下一页" })).toBeDisabled();
    expect(screen.getByRole("spinbutton")).toHaveValue(5);
    await user.click(within(group).getByRole("button", { name: "上一页" }));
    expect(navigation.onPrevious).toHaveBeenCalledTimes(1);
    expect(navigation.onPage).not.toHaveBeenCalled();
  });

  test("快捷键请求仅当前文档消费，阻塞或换文档丢弃未提交稿", async () => {
    const user = userEvent.setup();
    const navigation = { enabled: true, request: 0, onPage: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn() };
    const f = render(<StatusBar readerState={readerAt(2)} pageNavigation={navigation}/>);
    f.rerender(<StatusBar readerState={readerAt(2)} pageNavigation={{ ...navigation, request: 1 }}/>);
    expect(screen.getByRole("spinbutton")).toHaveFocus();
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "4");
    f.rerender(<StatusBar readerState={readerAt(2)} pageNavigation={{ ...navigation, request: 1, enabled: false }}/>);
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(navigation.onPage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "跳转页码" })).toBeDisabled();
    f.rerender(<StatusBar readerState={readerAt(2)} pageNavigation={{ ...navigation, request: 2, enabled: false }}/>);
    f.rerender(<StatusBar readerState={readerAt(2)} pageNavigation={{ ...navigation, request: 2 }}/>);
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    f.rerender(<StatusBar readerState={readerAt(2)} pageNavigation={{ ...navigation, request: 3 }}/>);
    expect(screen.getByRole("spinbutton")).toHaveFocus();
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "5");
    f.rerender(<StatusBar readerState={readerAt(1, "another-doc")} pageNavigation={{ ...navigation, request: 3 }}/>);
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(navigation.onPage).not.toHaveBeenCalled();
  });
});
