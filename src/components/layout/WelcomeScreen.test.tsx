import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { RecentPdfFile } from "../../shared/settings/types";
import { WelcomeScreen } from "./WelcomeScreen";

function makeRecent(overrides: Partial<RecentPdfFile> = {}): RecentPdfFile {
  return {
    path: "/case/sample.pdf",
    name: "sample.pdf",
    lastOpenedAt: "2026-06-21T00:00:00Z",
    ...overrides,
  };
}

describe("WelcomeScreen 渲染", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("空态：只展示打开入口，不渲染冻结转换卡", () => {
    render(<WelcomeScreen recentFiles={[]} />);

    expect(screen.queryByTestId("welcome-convert-images")).not.toBeInTheDocument();
    expect(screen.queryByTestId("welcome-convert-word")).not.toBeInTheDocument();
    expect(screen.getByTestId("welcome-dropzone")).toBeInTheDocument();
    expect(screen.getByTestId("welcome-choose-file")).toBeInTheDocument();
    expect(screen.queryByTestId("welcome-recent-grid")).not.toBeInTheDocument();
  });

  test("点击「选择文件」按钮触发隐藏 file input", async () => {
    const user = // The hidden file input is pointer-events:none (WKWebView hit-testing fix); uploads drive it programmatically.
    userEvent.setup({ pointerEventsCheck: 0 });
    const clickSpy = vi.fn();
    const { container } = render(<WelcomeScreen recentFiles={[]} />);
    const input = container.querySelector<HTMLInputElement>('[data-testid="welcome-file-input"]');
    expect(input).toBeTruthy();
    if (input) {
      input.click = clickSpy;
    }

    await user.click(screen.getByTestId("welcome-choose-file"));

    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  test("选中文件后 onOpenFile 被调用（File 来自 input）", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenFile = vi.fn();
    const { container } = render(<WelcomeScreen recentFiles={[]} onOpenFile={onOpenFile} />);
    const input = container.querySelector<HTMLInputElement>('[data-testid="welcome-file-input"]');
    expect(input).toBeTruthy();
    if (!input) {
      return;
    }
    const file = new File(["pdf-bytes"], "test.pdf", { type: "application/pdf" });
    await user.upload(input, file);

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile.mock.calls[0]?.[0]).toBe(file);
  });
});

describe("WelcomeScreen 最近段", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("最近文件 > 5 时仅显示前 5 个", () => {
    const recents: RecentPdfFile[] = Array.from({ length: 6 }, (_, i) =>
      makeRecent({ path: `/case/file-${i}.pdf`, name: `file-${i}.pdf` }),
    );
    render(<WelcomeScreen recentFiles={recents} />);

    const grid = screen.getByTestId("welcome-recent-grid");
    const tiles = within(grid).getAllByTestId("welcome-recent-tile");
    expect(tiles).toHaveLength(5);
    expect(tiles[0]).toHaveAttribute("data-recent-path", "/case/file-0.pdf");
    expect(tiles[4]).toHaveAttribute("data-recent-path", "/case/file-4.pdf");
  });

  test("点击最近缩略图触发 onOpenRecent 并传 entry", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenRecent = vi.fn();
    const recents: RecentPdfFile[] = [
      makeRecent({ path: "/case/a.pdf", name: "a.pdf" }),
      makeRecent({ path: "/case/b.pdf", name: "b.pdf" }),
    ];
    render(<WelcomeScreen recentFiles={recents} onOpenRecent={onOpenRecent} />);

    const grid = screen.getByTestId("welcome-recent-grid");
    const tiles = within(grid).getAllByTestId("welcome-recent-tile");
    await user.click(tiles[1]!);

    expect(onOpenRecent).toHaveBeenCalledTimes(1);
    expect(onOpenRecent.mock.calls[0]?.[0]?.path).toBe("/case/b.pdf");
  });

  test("单条移除不打开文件，下一条历史补齐第五位", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const recents = Array.from({ length: 6 }, (_, i) => makeRecent({ path: `/case/file-${i}.pdf`, name: `file-${i}.pdf` }));
    const open = vi.fn(), remove = vi.fn(), clear = vi.fn();
    const view = render(<WelcomeScreen recentFiles={recents} onOpenRecent={open} onRemoveRecent={remove} onClearRecent={clear} />);
    await user.click(screen.getAllByTestId("welcome-recent-remove")[1]!);
    expect(remove).toHaveBeenCalledExactlyOnceWith(recents[1]);
    expect(open).not.toHaveBeenCalled();
    const remaining = recents.filter((_, i) => i !== 1);
    view.rerender(<WelcomeScreen recentFiles={remaining} onOpenRecent={open} onRemoveRecent={remove} onClearRecent={clear} />);
    expect(screen.getAllByTestId("welcome-recent-tile")).toHaveLength(5);
    expect(screen.getAllByTestId("welcome-recent-tile")[4]).toHaveAttribute("data-recent-path", "/case/file-5.pdf");
    await user.click(screen.getByTestId("welcome-clear-recent"));
    expect(clear).toHaveBeenCalledTimes(1);
    view.rerender(<WelcomeScreen recentFiles={[]} onOpenRecent={open} onRemoveRecent={remove} onClearRecent={clear} />);
    expect(screen.queryByTestId("welcome-recent-grid")).not.toBeInTheDocument();
    expect(screen.getByTestId("welcome-dropzone")).toBeInTheDocument();
  });

  test("点击「清除最近」触发 onClearRecent", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onClearRecent = vi.fn();
    render(
      <WelcomeScreen
        recentFiles={[makeRecent()]}
        onClearRecent={onClearRecent}
      />,
    );

    await user.click(screen.getByTestId("welcome-clear-recent"));

    expect(onClearRecent).toHaveBeenCalledTimes(1);
  });

  test("最近文件名为空字符串时缩略图占位首字母为 fallback", () => {
    render(
      <WelcomeScreen
        recentFiles={[
          makeRecent({ path: "/case/x.pdf", name: "" }),
        ]}
      />,
    );
    const grid = screen.getByTestId("welcome-recent-grid");
    // 缩略图占位字符：A (因为 name.slice(0,1).toUpperCase() on "" = "")
    // 实际上空字符串 slice(0,1) = "" → 渲染为空文本节点；确认无崩溃
    expect(within(grid).getByTestId("welcome-recent-tile")).toBeInTheDocument();
  });
});
