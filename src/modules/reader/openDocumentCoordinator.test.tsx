import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as desktop from "./tauriPdfFileService";
import { createElement } from "react";
import { useOpenDocumentCoordinator, type OpenDocumentCoordinator } from "./openDocumentCoordinator";
import type { NativePdfFile } from "./tauriPdfFileService";
import type { ReaderController, ReaderOpenOutcome } from "./useReaderController";
import type { RecentPdfFile } from "../../shared/settings/types";

/**
 * ISS-RDR-05：OpenDocumentCoordinator 单测。
 *
 * 覆盖任务卡验收的浏览器不可达分支（native-menu / tauri-file-drop / recent-file
 * 的路径链路在 Playwright Chromium 里无法真实读盘，收敛性在这里以 stub 验证）：
 * - 五种入口 → 同一 reader 打开调用（openFile / openNativeFile）；
 * - 路径读取失败 → reportOpenError（归一化文案）+ recent-file 来源记录 failedRecentPath；
 * - 打开成功（有原生路径）→ onUpdateRecentFiles 写 recentFiles；
 * - loading 状态（reading → parsing）与 cancel；
 * - 文档关闭 / 替换时把最终 lastPage / lastZoom 写回最近条目。
 */

type DocumentSnapshot = { documentId: string; path: string; name?: string; currentPage: number; zoom: number };

interface FakeReader {
  openFile: ReturnType<typeof vi.fn>;
  openNativeFile: ReturnType<typeof vi.fn>;
  reportOpenError: ReturnType<typeof vi.fn>;
  cancelOpen: ReturnType<typeof vi.fn>;
  state: { status: ReaderController["state"]["status"]; document: DocumentSnapshot | null };
}

function createFakeReader(): FakeReader {
  return {
    openFile: vi.fn(async (): Promise<ReaderOpenOutcome> => ({ status: "loaded" })),
    openNativeFile: vi.fn(async (): Promise<ReaderOpenOutcome> => ({ status: "loaded" })),
    reportOpenError: vi.fn(),
    cancelOpen: vi.fn(async () => undefined),
    state: { status: "idle", document: null },
  };
}

const nativeFile = (path: string, name = path.split("/").pop() ?? path): NativePdfFile => ({
  bytes: new Uint8Array([1, 2, 3]),
  name,
  path,
});

interface CoordinatorRef {
  current: OpenDocumentCoordinator | null;
}

function Harness({
  reader,
  coordinatorRef,
  readNativeFile,
  onUpdateRecentFiles,
}: {
  reader: FakeReader;
  coordinatorRef: CoordinatorRef;
  readNativeFile?: (path: string) => Promise<NativePdfFile>;
  onUpdateRecentFiles?: (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => void;
}) {
  const coordinator = useOpenDocumentCoordinator(reader as unknown as ReaderController, {
    ...(readNativeFile ? { readNativeFile } : {}),
    ...(onUpdateRecentFiles ? { onUpdateRecentFiles } : {}),
  });
  coordinatorRef.current = coordinator;
  return null;
}

describe("useOpenDocumentCoordinator（ISS-RDR-05 统一打开链路）", () => {
  let reader: FakeReader;
  const recentMutations: Array<(entries: RecentPdfFile[]) => RecentPdfFile[]> = [];

  beforeEach(() => {
    reader = createFakeReader();
    recentMutations.length = 0;
  });

  function renderHarness(
    overrides: {
      readNativeFile?: (path: string) => Promise<NativePdfFile>;
      onUpdateRecentFiles?: (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => void;
    } = {},
  ) {
    const { readNativeFile, onUpdateRecentFiles } = overrides;
    const coordinatorRef: CoordinatorRef = { current: null };
    const view = render(
      createElement(Harness, {
        reader,
        coordinatorRef,
        readNativeFile: readNativeFile ?? vi.fn(async (path: string) => nativeFile(path)),
        onUpdateRecentFiles:
          onUpdateRecentFiles ??
          ((mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => {
            recentMutations.push(mutate);
          }),
      }),
    );
    return { coordinatorRef, view };
  }

  /** 标准驱动：每次以新 props 重挂 Harness（reader.state.document 是可变对象，靠 rerender 刷 effect）。 */
  function rerenderHarness(
    view: ReturnType<typeof render>,
    coordinatorRef: CoordinatorRef,
    readNativeFile: (path: string) => Promise<NativePdfFile>,
  ) {
    view.rerender(
      createElement(Harness, {
        reader,
        coordinatorRef,
        readNativeFile,
        onUpdateRecentFiles: (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => {
          recentMutations.push(mutate);
        },
      }),
    );
  }

  afterEach(() => vi.restoreAllMocks());

  test("原生选择取消与失败均保留当前文档，错误提示不含路径", async () => {
    reader.state.status = "ready";
    const picker = vi.spyOn(desktop, "openNativePdfFileDialog")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("/private/example.pdf"));
    const { coordinatorRef } = renderHarness();
    await act(() => coordinatorRef.current!.chooseFile("toolbar"));
    expect(coordinatorRef.current!.pickerError).toBeNull();
    await act(() => coordinatorRef.current!.chooseFile("native-menu"));
    expect(picker).toHaveBeenCalledTimes(2);
    expect(coordinatorRef.current!.pickerError).toMatch(/无法打开文件选择器/);
    expect(coordinatorRef.current!.pickerError).not.toContain("example");
    expect(reader.cancelOpen).not.toHaveBeenCalled();
    expect(reader.openNativeFile).not.toHaveBeenCalled();
    act(() => coordinatorRef.current!.clearPickerError());
    expect(coordinatorRef.current!.pickerError).toBeNull();
  });

  test("选择器去重，拖入新文档后不再处理旧选择，下一次打开会记住真实路径", async () => {
    let accept!: (path: string) => void;
    const picker = vi.spyOn(desktop, "openNativePdfFileDialog")
      .mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }))
      .mockResolvedValueOnce("/tmp/selected.pdf");
    const read = vi.fn(async (path: string) => nativeFile(path));
    const { coordinatorRef } = renderHarness({ readNativeFile: read });
    let pending!: Promise<void>;
    act(() => { pending = coordinatorRef.current!.chooseFile("welcome"); });
    await act(() => coordinatorRef.current!.chooseFile("native-menu"));
    expect(picker).toHaveBeenCalledTimes(1);
    await act(async () => {
      await coordinatorRef.current!.open({ source: "tauri-file-drop", path: "/tmp/current.pdf" });
      accept("/tmp/stale.pdf");
      await pending;
    });
    expect(read.mock.calls).toEqual([["/tmp/current.pdf"]]);
    await act(() => coordinatorRef.current!.chooseFile("error-retry"));
    expect(read).toHaveBeenLastCalledWith("/tmp/selected.pdf");
    expect(recentMutations.at(-1)!([])[0].path).toBe("/tmp/selected.pdf");
  });

  test("浏览器 File 入口（toolbar / welcome / error-retry）收敛到 reader.openFile", async () => {
    const { coordinatorRef } = renderHarness();
    const file = new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" });

    for (const source of ["toolbar", "welcome", "error-retry"] as const) {
      await act(async () => {
        await coordinatorRef.current!.open({ source, file });
      });
    }

    expect(reader.openFile).toHaveBeenCalledTimes(3);
    expect(reader.openFile).toHaveBeenNthCalledWith(1, file);
    expect(reader.openFile).toHaveBeenNthCalledWith(2, file);
    expect(reader.openFile).toHaveBeenNthCalledWith(3, file);
    expect(reader.openNativeFile).not.toHaveBeenCalled();
    // 浏览器 File 无 path：不写 recentFiles。
    expect(recentMutations).toHaveLength(0);
  });

  test("native-menu 传入已读好的 bytes 时不重复读盘", async () => {
    const readNativeFile = vi.fn(async (path: string) => nativeFile(path));
    const { coordinatorRef } = renderHarness({ readNativeFile });
    const dialogResult = nativeFile("/docs/from-menu.pdf");

    await act(async () => {
      const outcome = await coordinatorRef.current!.open({ source: "native-menu", native: dialogResult });
      expect(outcome).toEqual({ status: "loaded" });
    });

    expect(reader.openNativeFile).toHaveBeenCalledTimes(1);
    expect(reader.openNativeFile).toHaveBeenCalledWith(dialogResult);
    expect(readNativeFile).not.toHaveBeenCalled();
  });

  test("路径入口（tauri-file-drop / recent-file）读取 bytes 后走 openNativeFile，成功写最近", async () => {
    const { coordinatorRef } = renderHarness();

    await act(async () => {
      await coordinatorRef.current!.open({ source: "tauri-file-drop", path: "/docs/dropped.pdf" });
    });
    await act(async () => {
      await coordinatorRef.current!.open({ source: "recent-file", path: "/docs/recent.pdf" });
    });

    expect(reader.openNativeFile).toHaveBeenCalledTimes(2);
    expect(reader.openNativeFile).toHaveBeenNthCalledWith(1, nativeFile("/docs/dropped.pdf"));
    expect(reader.openNativeFile).toHaveBeenNthCalledWith(2, nativeFile("/docs/recent.pdf"));

    // 两次成功打开 → 两次 recentFiles 追加（去重 / 排序 / 上限语义由 recentFiles 模型测试覆盖）
    expect(recentMutations).toHaveLength(2);
    const existing: RecentPdfFile[] = [
      { path: "/docs/other.pdf", name: "other.pdf", lastOpenedAt: "2026-08-01T00:00:00.000Z" },
    ];
    const appended = recentMutations[1]!(existing);
    expect(appended[0]?.path).toBe("/docs/recent.pdf");
    expect(appended[1]?.path).toBe("/docs/other.pdf");
  });

  test("路径读取失败：归一化错误态 + recent-file 来源记录 failedRecentPath（可移除）", async () => {
    const readNativeFile = vi.fn(async () => {
      throw new Error("FileNotFound: 文件不存在");
    });
    const { coordinatorRef } = renderHarness({ readNativeFile });

    let outcomeDrop: ReaderOpenOutcome | undefined;
    await act(async () => {
      outcomeDrop = await coordinatorRef.current!.open({ source: "tauri-file-drop", path: "/gone/drop.pdf" });
    });

    // 错误走 reportOpenError（reader 内部同一条归一化链 → ReaderErrorScreen 可恢复错误态）
    expect(outcomeDrop?.status).toBe("error");
    expect(typeof outcomeDrop === "object" && outcomeDrop.status === "error" ? outcomeDrop.errorMessage : "").toContain(
      "文件",
    );
    expect(reader.reportOpenError).toHaveBeenCalledTimes(1);
    expect(coordinatorRef.current!.failedRecentPath).toBeNull();

    let outcomeRecent: ReaderOpenOutcome | undefined;
    await act(async () => {
      outcomeRecent = await coordinatorRef.current!.open({ source: "recent-file", path: "/gone/recent.pdf" });
    });
    expect(outcomeRecent?.status).toBe("error");
    expect(coordinatorRef.current!.failedRecentPath).toBe("/gone/recent.pdf");
    // 清除（错误屏「从最近移除」流程调用）
    act(() => coordinatorRef.current!.clearFailedRecent());
    expect(coordinatorRef.current!.failedRecentPath).toBeNull();
  });

  test("loading 状态随阶段推进（reading → parsing），完成后清空", async () => {
    let resolveOpen: (() => void) | undefined;
    reader.openNativeFile.mockImplementation(
      () =>
        new Promise<ReaderOpenOutcome>((resolve) => {
          resolveOpen = () => resolve({ status: "loaded" });
        }),
    );
    // 受控读取：手动 resolve 才进入 parsing，断言不依赖微任务时序。
    let resolveRead!: (file: NativePdfFile) => void;
    const readNativeFile = vi.fn(
      (path: string) =>
        new Promise<NativePdfFile>((resolve) => {
          resolveRead = (file: NativePdfFile) => resolve(file);
          void path;
        }),
    );
    const { coordinatorRef } = renderHarness({ readNativeFile });

    let openPromise: Promise<ReaderOpenOutcome> | undefined;
    act(() => {
      openPromise = coordinatorRef.current!.open({ source: "recent-file", path: "/docs/slow.pdf" });
    });
    // 路径读取在途：reading 阶段
    expect(coordinatorRef.current!.loading).toMatchObject({
      source: "recent-file",
      fileName: "slow.pdf",
      stage: "reading",
    });

    await act(async () => {
      resolveRead(nativeFile("/docs/slow.pdf"));
    });
    // 读取完成，openNativeFile 在途：parsing 阶段
    expect(coordinatorRef.current!.loading).toMatchObject({ stage: "parsing" });

    await act(async () => {
      resolveOpen?.();
      await openPromise;
    });

    expect(coordinatorRef.current!.loading).toBeNull();
  });

  test.each(["成功", "失败"])("取消后路径读取才%s，不得打开、报错或写入最近文件", async (result) => {
    let finish!: () => void;
    const { coordinatorRef } = renderHarness({
      readNativeFile: (path) => new Promise((resolve, reject) => {
        finish = () => result === "成功" ? resolve(nativeFile(path)) : reject(new Error("gone"));
      }),
    });
    let stale!: Promise<ReaderOpenOutcome>;
    act(() => { stale = coordinatorRef.current!.open({ source: "recent-file", path: "/old.pdf" }); });
    await act(async () => { await coordinatorRef.current!.cancel(); });
    await act(async () => {
      finish();
      await expect(stale).resolves.toEqual({ status: "cancelled" });
    });
    expect(reader.openNativeFile).not.toHaveBeenCalled();
    expect(reader.reportOpenError).not.toHaveBeenCalled();
    expect(coordinatorRef.current!.failedRecentPath).toBeNull();
    expect(coordinatorRef.current!.loading).toBeNull();
    expect(recentMutations).toHaveLength(0);
  });

  test("旧路径在新文件打开后返回时，新文档与最近文件不被覆盖", async () => {
    let finish!: () => void;
    const { coordinatorRef } = renderHarness({
      readNativeFile: (path) => new Promise((resolve) => { finish = () => resolve(nativeFile(path)); }),
    });
    let stale!: Promise<ReaderOpenOutcome>;
    act(() => { stale = coordinatorRef.current!.open({ source: "tauri-file-drop", path: "/old.pdf" }); });
    await act(async () => {
      await coordinatorRef.current!.open({ source: "native-menu", native: nativeFile("/new.pdf") });
      finish();
      await expect(stale).resolves.toEqual({ status: "cancelled" });
    });
    expect(reader.openNativeFile).toHaveBeenCalledTimes(1);
    expect(recentMutations).toHaveLength(1);
    expect(recentMutations[0]([])[0].path).toBe("/new.pdf");
  });

  test("cancel 调 reader.cancelOpen 并清空 loading", async () => {
    let resolveOpen: (() => void) | undefined;
    reader.openNativeFile.mockImplementation(
      () =>
        new Promise<ReaderOpenOutcome>((resolve) => {
          resolveOpen = () => resolve({ status: "loaded" });
        }),
    );
    const readNativeFile = vi.fn(async (path: string) => nativeFile(path));
    const { coordinatorRef } = renderHarness({ readNativeFile });

    let openPromise: Promise<ReaderOpenOutcome> | undefined;
    act(() => {
      openPromise = coordinatorRef.current!.open({ source: "recent-file", path: "/docs/slow.pdf" });
    });
    // 等 open 进入 openNativeFile 在途（parsing）
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(coordinatorRef.current!.loading).not.toBeNull();

    await act(async () => {
      await coordinatorRef.current!.cancel();
    });
    expect(reader.cancelOpen).toHaveBeenCalledTimes(1);
    expect(coordinatorRef.current!.loading).toBeNull();

    await act(async () => {
      resolveOpen?.();
      await expect(openPromise).resolves.toEqual({ status: "cancelled" });
    });
    expect(recentMutations).toHaveLength(0);
  });

  test("原生加密文档等密码重试成功才写入最近，翻页不会再次写入", async () => {
    const path = "/fixtures/locked.pdf";
    const readNativeFile = vi.fn(async () => nativeFile(path));
    const { coordinatorRef, view } = renderHarness({ readNativeFile });
    reader.openNativeFile.mockResolvedValueOnce({ status: "password-challenge" });
    await act(async () => {
      await coordinatorRef.current!.open({ source: "native-menu", path });
    });
    reader.state.status = "loading";
    rerenderHarness(view, coordinatorRef, readNativeFile);
    expect(recentMutations).toHaveLength(0);
    reader.state.status = "ready";
    reader.state.document = { documentId: "d", name: "locked.pdf", path, currentPage: 1, zoom: 1 };
    rerenderHarness(view, coordinatorRef, readNativeFile);
    reader.state.document = { ...reader.state.document, currentPage: 2 };
    rerenderHarness(view, coordinatorRef, readNativeFile);
    expect(recentMutations).toHaveLength(1);
    expect(recentMutations[0]!([])[0]).toMatchObject({ path, name: "locked.pdf" });
    expect(readNativeFile).toHaveBeenCalledTimes(1);
  });

  test("文档清空（关闭 / 替换）把最终 lastPage / lastZoom 写回匹配最近条目", async () => {
    const readNativeFile = vi.fn(async (path: string) => nativeFile(path));
    const { coordinatorRef, view } = renderHarness({ readNativeFile });
    const rerender = () => rerenderHarness(view, coordinatorRef, readNativeFile);

    // 文档 A 打开并翻页（快照随渲染刷新）
    reader.state.document = { documentId: "document-1", path: "/docs/a.pdf", currentPage: 5, zoom: 1.5 };
    act(() => {
      rerender();
    });
    // 页码变化（同 id）→ 快照更新，不触发提交
    reader.state.document = { documentId: "document-1", path: "/docs/a.pdf", currentPage: 9, zoom: 2 };
    act(() => {
      rerender();
    });
    expect(recentMutations).toHaveLength(0);

    // 关闭：document 清空 → 提交最终位置
    reader.state.document = null;
    act(() => {
      rerender();
    });

    expect(recentMutations).toHaveLength(1);
    const existing: RecentPdfFile[] = [
      { path: "/docs/a.pdf", name: "a.pdf", lastOpenedAt: "2026-08-01T00:00:00.000Z", lastPage: 1, lastZoom: 1 },
      { path: "/docs/b.pdf", name: "b.pdf", lastOpenedAt: "2026-08-02T00:00:00.000Z" },
    ];
    expect(recentMutations[0]!(existing)[0]).toMatchObject({ path: "/docs/a.pdf", lastPage: 9, lastZoom: 2 });
    expect(recentMutations[0]!(existing)[1]).toMatchObject({ path: "/docs/b.pdf" });

    // 浏览器 File（无 path）打开的文档清空时不写最近
    reader.state.document = { documentId: "document-2", path: "", currentPage: 3, zoom: 1 };
    act(() => {
      rerender();
    });
    reader.state.document = null;
    act(() => {
      rerender();
    });
    expect(recentMutations).toHaveLength(1);
    void coordinatorRef;
  });
});
