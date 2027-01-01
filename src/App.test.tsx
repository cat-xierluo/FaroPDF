import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { listen, type Event } from "@tauri-apps/api/event";
import App, { ActiveTabPageSync, PendingDetachRestore } from "./App";
import type { ReaderController } from "./modules/reader";
import type { NativePdfFile } from "./modules/reader/tauriPdfFileService";
import { TabProvider, useTabStore } from "./state/tabStore";
import type { ReactElement } from "react";

const appMocks = vi.hoisted(() => ({
  nativeMenuHandler: null as null | ((id: string) => void),
  openNativePdfFileDialog: vi.fn(async () => null as string | string[] | null),
  readPdfFileFromPath: vi.fn(async (_path: string) => null as NativePdfFile | null),
  subscribeNativeMenuCommands: vi.fn(async (handler: (id: string) => void) => {
    appMocks.nativeMenuHandler = handler;
    return () => undefined;
  }),
}));

vi.mock("./shared/app/nativeMenuBridge", () => ({
  subscribeNativeMenuCommands: appMocks.subscribeNativeMenuCommands,
}));

vi.mock("./modules/reader/tauriPdfFileService", () => ({
  openNativePdfFileDialog: appMocks.openNativePdfFileDialog,
  readPdfFileFromPath: appMocks.readPdfFileFromPath,
}));

// App.tsx 顶层 `listen("faropdf://file-drop", …)` 走真实 Tauri API，jsdom 环境不可用会
// unhandled rejection 污染测试运行。mock 成返回 no-op unlisten。
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

async function emitNativeCommand(commandId: string) {
  await act(async () => {
    appMocks.nativeMenuHandler?.(commandId);
  });
}

describe("FaroPDF app shell", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("data-theme");
    appMocks.nativeMenuHandler = null;
    // mockReset 清掉实现 + 调用记录，置回默认（null 返回值）
    appMocks.openNativePdfFileDialog.mockReset();
    appMocks.openNativePdfFileDialog.mockResolvedValue(null);
    appMocks.readPdfFileFromPath.mockReset();
    appMocks.readPdfFileFromPath.mockResolvedValue(null as NativePdfFile | null);
    appMocks.subscribeNativeMenuCommands.mockClear();
    window.localStorage.clear();
  });

  test("routes native File > Open to the Tauri PDF picker service", async () => {
    render(<App />);

    await act(async () => {
      appMocks.nativeMenuHandler?.("file-open");
    });

    expect(appMocks.openNativePdfFileDialog).toHaveBeenCalledTimes(1);
  });

  test("首次显示即监听原生拖入，卸载后迟到的事件不会读取下一份文件", async () => {
    let drop!: (event: Event<{ path: string }>) => void;
    const detach = vi.fn();
    vi.mocked(listen).mockImplementationOnce(async (name, handler) => {
      expect(name).toBe("faropdf://file-drop");
      drop = handler as typeof drop;
      return detach;
    });
    appMocks.readPdfFileFromPath.mockImplementationOnce(() => new Promise(() => {}));
    const { unmount } = render(<App />);
    const emit = (path: string) => drop({ event: "faropdf://file-drop", id: 1, payload: { path } });
    await act(async () => emit("/fixtures/instant.pdf"));
    expect(screen.getByTestId("reader-loading-file-name")).toHaveTextContent("instant.pdf");
    expect(appMocks.readPdfFileFromPath).toHaveBeenCalledWith("/fixtures/instant.pdf");
    unmount();
    await act(async () => emit("/fixtures/obsolete.pdf"));
    expect(appMocks.readPdfFileFromPath).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledOnce();
  });

  test("原生菜单一次选择多份 PDF，重复打开只激活原标签", async () => {
    appMocks.openNativePdfFileDialog.mockResolvedValueOnce(["/a/卷.pdf", "/b/卷.pdf"])
      .mockResolvedValueOnce(["/b/卷.pdf"]);
    appMocks.readPdfFileFromPath.mockImplementation(() => new Promise(() => {}));
    render(<App />);
    await emitNativeCommand("file-open");
    expect(appMocks.openNativePdfFileDialog).toHaveBeenCalledWith(true);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    await emitNativeCommand("file-open");
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("卷.pdf2");
    expect(appMocks.readPdfFileFromPath).toHaveBeenCalledTimes(2);
  });

  test("原生批量拖入有序去重，关闭后台后迟到的读盘失败不抢前台", async () => {
    let drop!: (event: Event<{ paths: string[] }>) => void;
    vi.mocked(listen).mockImplementationOnce(async (_, handler) => {
      drop = handler as typeof drop;
      return () => undefined;
    });
    let fail!: (error: Error) => void;
    appMocks.readPdfFileFromPath
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(<App />);
    const paths = ["/fixtures/a.pdf", "/fixtures/b.pdf", "/fixtures/a.pdf"];
    await act(async () => drop({ event: "faropdf://file-drop", id: 2, payload: { paths } }));
    expect(appMocks.readPdfFileFromPath.mock.calls).toEqual([[paths[0]], [paths[1]]]);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    await userEvent.setup().click(screen.getByRole("button", { name: "关闭 b.pdf" }));
    await act(async () => fail(new Error("文件已移动")));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByTestId("reader-loading-file-name")).toHaveTextContent("a.pdf");
    expect(screen.queryByTestId("reader-error-screen")).not.toBeInTheDocument();
  });

  test("原生菜单选定路径即可取消读盘，过期失败不进入错误页", async () => {
    const user = userEvent.setup();
    let rejectRead!: (error: Error) => void;
    appMocks.openNativePdfFileDialog.mockResolvedValueOnce("/fixtures/slow.pdf");
    appMocks.readPdfFileFromPath.mockImplementationOnce(() => new Promise((_, reject) => { rejectRead = reject; }));
    render(<App />);
    await emitNativeCommand("file-open");
    expect(appMocks.readPdfFileFromPath).toHaveBeenCalledWith("/fixtures/slow.pdf");
    expect(screen.getByTestId("reader-loading-file-name")).toHaveTextContent("slow.pdf");
    await user.click(screen.getByTestId("reader-loading-cancel"));
    await act(async () => { rejectRead(new Error("读取失败")); });
    expect(screen.getByTestId("welcome-dropzone")).toBeInTheDocument();
    expect(screen.queryByTestId("reader-error-screen")).not.toBeInTheDocument();
  });

  test("renders a reading workspace as the first screen", () => {
    render(<App />);

    expect(
      screen.getByRole("application", { name: "FaroPDF PDF 工作台" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开 PDF" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByRole("main", { name: "PDF 阅读区" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "全文搜索" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "打开 PDF 文档" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择文件" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "图片转成 PDF" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Word 转成 PDF" })).not.toBeInTheDocument();
    // ISS-034：无真实最近文件时"最近"区域不显示
    expect(screen.queryByRole("region", { name: "最近文件" })).not.toBeInTheDocument();
    expect(screen.getByTestId("status-bar-file")).toHaveTextContent("未打开文档");
    expect(screen.getByTestId("status-bar")).not.toHaveTextContent(/文字层|缩放|页码/);
    for (const name of ["工具", "页面管理", "A 批注", "T 编辑", "导出", "填写和签名", "扫描和文本识别"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  test("ignores frozen workflow commands instead of mounting stale workspaces", async () => {
    render(<App />);

    for (const command of ["mode-annotate", "mode-edit", "mode-pages", "mode-export", "mode-forms", "mode-ocr"]) {
      await emitNativeCommand(command);
    }

    expect(screen.getByRole("main", { name: "PDF 阅读区" })).toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: /工具条/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("main", { name: /工作区/ })).not.toBeInTheDocument();
  });

  test("opens reader settings and app settings with OCR configuration", async () => {
    const user = userEvent.setup();
    render(<App />);

    await emitNativeCommand("view-settings");
    await emitNativeCommand("settings-open");
    expect(screen.queryByRole("dialog", { name: "设置对话框" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "设置" }));
    const dialog = screen.getByRole("dialog", { name: "设置对话框" });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "设置" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("tab", { name: "阅读" }));
    expect(within(dialog).getByRole("tab", { name: "阅读" })).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("tab", { name: "OCR 服务" })).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "关闭设置" }));
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(within(screen.getByRole("dialog", { name: "设置对话框" })).getByRole("tab", { name: "常规" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("页码指示符")).toBeEnabled();
    expect(screen.queryByLabelText("默认 PDF 查看应用")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("外部 PDF 打开方式")).not.toBeInTheDocument();
  });

  test("关于保留原生帮助入口，但冻结/移除命令不打开设置", async () => {
    render(<App />);
    await emitNativeCommand("export-bates");
    await emitNativeCommand("view-settings");
    expect(screen.queryByRole("dialog", { name: "设置对话框" })).not.toBeInTheDocument();
    await emitNativeCommand("help-about");
    const dialog = screen.getByRole("dialog", { name: "设置对话框" });
    expect(within(dialog).getByRole("tab", { name: "关于" })).toHaveAttribute("aria-selected", "true");
  });

  test("applies theme preference from settings without adding toolbar noise", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(screen.queryByRole("button", { name: "深色模式" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "设置" }));
    const dialog = screen.getByRole("dialog", { name: "设置对话框" });
    await user.selectOptions(within(dialog).getByLabelText("外观"), "dark");

    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(screen.queryByRole("button", { name: "深色模式" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置" })).toBeInTheDocument();
  });
});

// ISS-NEW-F 第 3 步（2026-06-24）步 2：ActiveTabPageSync 把 reader.currentPage 同步到 active tab.lastPage。
// 用最小 reader mock（只暴露 ActiveTabPageSync 实际读到的 state.document），通过重新
// 渲染驱动 effect 重跑（reader prop 引用变化 → effect 重新执行）。
describe("ActiveTabPageSync (ISS-NEW-F 第 3 步 第 2 块)", () => {
  function makeReader(document: ReaderController["state"]["document"]): ReaderController {
    return { state: { document } } as unknown as ReaderController;
  }

  function makeDoc(path: string, currentPage: number): ReaderController["state"]["document"] {
    return {
      path,
      name: path.split("/").pop() ?? path,
      pageCount: 10,
      currentPage,
      fingerprint: `fp-${path}`,
      documentId: `doc-${path}`,
    } as ReaderController["state"]["document"];
  }

  test("active tab 与 reader.document.path 一致 → currentPage 同步到 lastPage", async () => {
    let storeApi: ReturnType<typeof useTabStore> | null = null;
    function CaptureStore(): ReactElement {
      storeApi = useTabStore();
      return <></>;
    }

    const { rerender } = render(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(null)} />
      </TabProvider>,
    );
    expect(storeApi).not.toBeNull();

    // 开一个 tab，path 匹配后续 document.path
    act(() => {
      storeApi!.openTab("/case/a.pdf", "a.pdf");
    });
    const tabId = storeApi!.state.tabs[0]!.id;
    expect(storeApi!.state.tabs[0]!.lastPage).toBe(1);

    // 模拟 reader 加载文档（currentPage=5）
    rerender(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(makeDoc("/case/a.pdf", 5))} />
      </TabProvider>,
    );
    await waitFor(() => expect(storeApi!.state.tabs[0]!.lastPage).toBe(5));

    // currentPage 跳到 12
    rerender(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(makeDoc("/case/a.pdf", 12))} />
      </TabProvider>,
    );
    await waitFor(() => expect(storeApi!.state.tabs[0]!.lastPage).toBe(12));

    void tabId;
  });

  test("active tab 与 reader.document.path 不一致 → 不动 lastPage（避免 stale 同步）", async () => {
    let storeApi: ReturnType<typeof useTabStore> | null = null;
    function CaptureStore(): ReactElement {
      storeApi = useTabStore();
      return <></>;
    }

    const { rerender } = render(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(null)} />
      </TabProvider>,
    );

    act(() => {
      storeApi!.openTab("/case/a.pdf", "a.pdf");
    });
    expect(storeApi!.state.tabs[0]!.lastPage).toBe(1);

    // reader 加载了 b.pdf，但 active tab 是 a.pdf → 不应同步
    rerender(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(makeDoc("/case/b.pdf", 7))} />
      </TabProvider>,
    );
    // 等一拍确认没动
    await new Promise((r) => setTimeout(r, 50));
    expect(storeApi!.state.tabs[0]!.lastPage).toBe(1);
  });

  test("reader.document 为 null → 不动", async () => {
    let storeApi: ReturnType<typeof useTabStore> | null = null;
    function CaptureStore(): ReactElement {
      storeApi = useTabStore();
      return <></>;
    }

    render(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(null)} />
      </TabProvider>,
    );

    act(() => {
      storeApi!.openTab("/case/a.pdf", "a.pdf");
    });
    expect(storeApi!.state.tabs[0]!.lastPage).toBe(1);
    // 不抛错即可
    expect(storeApi!.state.tabs).toHaveLength(1);
  });

  test("currentPage 跳到与 lastPage 相同 → 不写回（避免循环 dispatch）", async () => {
    // 当前实现：effect 内 if (activeTab.lastPage !== document.currentPage) 才 dispatch。
    // 这里直接验证同步后 lastPage 是 currentPage；后续 reader.currentPage 不变时，
    // 即使 reader prop 引用变化，也不会触发 setLastPage（reducer 内值相同 → state 引用不变）。
    let storeApi: ReturnType<typeof useTabStore> | null = null;
    function CaptureStore(): ReactElement {
      storeApi = useTabStore();
      return <></>;
    }

    const { rerender } = render(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(makeDoc("/case/a.pdf", 7))} />
      </TabProvider>,
    );

    act(() => {
      storeApi!.openTab("/case/a.pdf", "a.pdf");
    });
    await waitFor(() => expect(storeApi!.state.tabs[0]!.lastPage).toBe(7));

    // 再次渲染时 document 引用变化但 currentPage 不变（lastPage 也是 7）
    // effect 重跑，activeTab.lastPage === document.currentPage → 不 dispatch。
    rerender(
      <TabProvider>
        <CaptureStore />
        <ActiveTabPageSync reader={makeReader(makeDoc("/case/a.pdf", 7))} />
      </TabProvider>,
    );
    // 等一拍确认没动（仍为 7）
    await new Promise((r) => setTimeout(r, 50));
    expect(storeApi!.state.tabs[0]!.lastPage).toBe(7);
  });
});

// ISS-NEW-F 第 3 步（2026-06-24）步 3：PendingDetachRestore 在新窗口 mount 时读
// localStorage `faropdf:pending-detach`，调用 readPdfFileFromPath + openNativeFile +
// setCurrentPage，然后清掉 key。
// 直接 mount PendingDetachRestore 而不是 <App />，避免 App 级其它 effect / useEffect 干扰。
describe("PendingDetachRestore (ISS-NEW-F 第 3 步 第 3 块)", () => {
  // 最小 reader mock：只暴露 PendingDetachRestore 实际用到的 setCurrentPage
  // (openNativeFile 走真正 mock 的 readPdfFileFromPath result)。
  function makeReader(): {
    reader: ReaderController;
    setCurrentPageSpy: ReturnType<typeof vi.fn>;
    openNativeFileSpy: ReturnType<typeof vi.fn>;
  } {
    const setCurrentPageSpy = vi.fn();
    const openNativeFileSpy = vi.fn(async () => undefined);
    // reportOpenError 也需 mock：readPdfFileFromPath 失败时 PendingDetachRestore 的
    // catch 会调用它（否则 unhandled rejection 污染测试运行）。
    const reportOpenErrorSpy = vi.fn();
    const reader = {
      state: { document: null },
      setCurrentPage: setCurrentPageSpy,
      openNativeFile: openNativeFileSpy,
      reportOpenError: reportOpenErrorSpy,
    } as unknown as ReaderController;
    return { reader, setCurrentPageSpy, openNativeFileSpy };
  }

  function RestoreHarness({ reader }: { reader: ReaderController }): ReactElement {
    return (
      <TabProvider>
        <PendingDetachRestore reader={reader} />
      </TabProvider>
    );
  }

  test("mount 时 localStorage 有有效 payload → 调 readPdfFileFromPath + setCurrentPage + 清 key", async () => {
    window.localStorage.setItem(
      "faropdf:pending-detach",
      JSON.stringify({
        filePath: "/case/detached.pdf",
        fileName: "detached.pdf",
        lastPage: 7,
      }),
    );
    appMocks.readPdfFileFromPath.mockResolvedValueOnce({
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      name: "detached.pdf",
      path: "/case/detached.pdf",
    });

    const { setCurrentPageSpy, openNativeFileSpy } = makeReader();
    const { reader } = { reader: makeReader().reader };
    void reader;
    const { setCurrentPageSpy: cur, openNativeFileSpy: open } = {
      setCurrentPageSpy,
      openNativeFileSpy,
    };

    // 用第一次创建的 reader 实例（openNativeFile / setCurrentPage 由 spies 拦截）
    const r = makeReader();
    render(<RestoreHarness reader={r.reader} />);

    await waitFor(() =>
      expect(appMocks.readPdfFileFromPath).toHaveBeenCalledWith("/case/detached.pdf"),
    );
    await waitFor(() =>
      expect(window.localStorage.getItem("faropdf:pending-detach")).toBeNull(),
    );
    expect(r.openNativeFileSpy).toHaveBeenCalledTimes(1);
    expect(r.setCurrentPageSpy).toHaveBeenCalledWith(7);
    void cur;
    void open;
  });

  test("mount 时 localStorage 字段缺失或类型错 → 清掉 key，不调 readPdfFileFromPath", async () => {
    window.localStorage.setItem(
      "faropdf:pending-detach",
      JSON.stringify({ filePath: "/case/a.pdf" }), // 缺 fileName / lastPage
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { reader } = makeReader();
    render(<RestoreHarness reader={reader} />);

    await waitFor(() =>
      expect(window.localStorage.getItem("faropdf:pending-detach")).toBeNull(),
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("mount 时 localStorage 是非法 JSON → 清掉 key", async () => {
    window.localStorage.setItem("faropdf:pending-detach", "{not-json");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { reader } = makeReader();
    render(<RestoreHarness reader={reader} />);

    await waitFor(() =>
      expect(window.localStorage.getItem("faropdf:pending-detach")).toBeNull(),
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("mount 时 localStorage 无 key → 不报错", async () => {
    const { reader } = makeReader();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<RestoreHarness reader={reader} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("readPdfFileFromPath 失败 → 仍清掉 key（避免下次启动误恢复）", async () => {
    window.localStorage.setItem(
      "faropdf:pending-detach",
      JSON.stringify({ filePath: "/case/a.pdf", fileName: "a.pdf", lastPage: 3 }),
    );
    appMocks.readPdfFileFromPath.mockRejectedValueOnce(new Error("file not found"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { reader } = makeReader();
    render(<RestoreHarness reader={reader} />);

    await waitFor(() =>
      expect(window.localStorage.getItem("faropdf:pending-detach")).toBeNull(),
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
