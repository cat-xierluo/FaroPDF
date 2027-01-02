/**
 * ISS-RDR-04 单文档 DocumentSession 合同测试。
 *
 * 覆盖三块：
 * 1. resolveDocumentSourceIdentity：source identity 判定（空 path 不当身份）；
 * 2. readerReducer：reader/loadStarted 的 loadGeneration/loadingFileName 与
 *    reader/sessionClosed 的全量重置（回 Welcome 空态，保留 defaults）；
 * 3. useReaderController：closeCurrentDocument 释放合同（destroy PDF.js / 清
 *    bytes / 回 idle）与「关闭时在途加载」的 generation 丢弃；A→B 替换后
 *    session.source 的浏览器 File fingerprint 身份。
 */
import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveDocumentSourceIdentity } from "./documentSession";
import { createDefaultAppSettings } from "../../shared/settings/defaults";
import { createMemoryReaderSessionStorage } from "./readerSessionStorage";
import { createInitialReaderState, readerReducer } from "./readerState";
import { useReaderController } from "./useReaderController";
import type { ReaderController } from "./useReaderController";
import type { LoadedPdfDocument } from "./pdfReaderService";
import type { ReaderLoadedMetadata } from "../../shared/pdf/reader";
import type { PdfPageText } from "../../shared/pdf/text";
import type { PdfPageViewport } from "../../shared/pdf/types";

vi.mock("./pdfReaderService", () => ({
  loadPdfFromBytes: vi.fn(),
  loadPdfFromFile: vi.fn(),
}));

import { loadPdfFromFile } from "./pdfReaderService";

const browserFileMetadata: ReaderLoadedMetadata = {
  fileName: "reference.pdf",
  fingerprint: "fp-browser-a",
  pageCount: 5,
  initialViewport: { pageIndex: 0, width: 612, height: 792, rotation: 0, scale: 1 },
  textLayerStatus: "available",
};

function createLoadedDocument(overrides: Partial<ReaderLoadedMetadata> = {}): LoadedPdfDocument {
  const metadata: ReaderLoadedMetadata = { ...browserFileMetadata, ...overrides };
  return {
    metadata,
    getPageViewport: vi.fn(async (pageIndex: number, scale: number = 1): Promise<PdfPageViewport> => ({
      pageIndex,
      width: 612 * scale,
      height: 792 * scale,
      rotation: 0,
      scale,
    })),
    getAllPageViewports: vi.fn(async (): Promise<PdfPageViewport[]> =>
      Array.from({ length: metadata.pageCount }, (_, pageIndex) => ({
        pageIndex,
        width: 612,
        height: 792,
        rotation: 0,
        scale: 1,
      }))),
    getPageText: vi.fn(async (pageIndex: number): Promise<PdfPageText> => ({
      pageIndex,
      text: "",
      status: "unknown",
      itemCount: 0,
      charCount: 0,
    })),
    getRawTextContent: vi.fn(async () => null),
    renderPageToCanvas: vi.fn(async () => undefined),
    renderThumbnail: vi.fn(async () => undefined),
    renderTextLayer: vi.fn(async () => undefined),
    findTextRects: vi.fn(async () => []),
    getOutline: vi.fn(async () => []),
    destroy: vi.fn(async () => undefined),
  };
}

describe("resolveDocumentSourceIdentity（ISS-RDR-04 source identity）", () => {
  test("Tauri 原生路径 → native-path，sourceId 用 path", () => {
    const identity = resolveDocumentSourceIdentity({
      filePath: "/case/evidence.pdf",
      fingerprint: "fp-1",
      fileName: "evidence.pdf",
      fallbackTempId: "gen-3",
    });
    expect(identity.kind).toBe("native-path");
    expect(identity.sourceId).toBe("path:/case/evidence.pdf");
    expect(identity.filePath).toBe("/case/evidence.pdf");
  });

  test("浏览器 File（path 为空字符串）→ fingerprint 身份，不把空串当身份", () => {
    const identity = resolveDocumentSourceIdentity({
      filePath: "",
      fingerprint: "fp-browser-a",
      fileName: "reference.pdf",
      fallbackTempId: "gen-3",
    });
    expect(identity.kind).toBe("browser-file");
    expect(identity.sourceId).toBe("fingerprint:fp-browser-a");
    expect(identity.filePath).toBeNull();
  });

  test("同名不同指纹的两份浏览器 File 身份不同（根因修复：不再误判同一 Tab）", () => {
    const a = resolveDocumentSourceIdentity({
      filePath: "",
      fingerprint: "fp-a",
      fileName: "reference.pdf",
      fallbackTempId: "gen-1",
    });
    const b = resolveDocumentSourceIdentity({
      filePath: "",
      fingerprint: "fp-b",
      fileName: "reference.pdf",
      fallbackTempId: "gen-2",
    });
    expect(a.sourceId).not.toBe(b.sourceId);
  });

  test("path 与 fingerprint 都缺失 → 临时 id 兜底", () => {
    const identity = resolveDocumentSourceIdentity({
      filePath: undefined,
      fingerprint: undefined,
      fileName: "x.pdf",
      fallbackTempId: "gen-7",
    });
    expect(identity.kind).toBe("temporary");
    expect(identity.sourceId).toBe("temp:gen-7");
  });
});

describe("readerReducer ISS-RDR-04（loadStarted / sessionClosed）", () => {
  const loadedMetadata: ReaderLoadedMetadata = {
    fileName: "evidence.pdf",
    filePath: "/case/evidence.pdf",
    fingerprint: "fingerprint-a",
    pageCount: 12,
    initialViewport: { pageIndex: 0, width: 612, height: 792, rotation: 0, scale: 1 },
    textLayerStatus: "available",
  };

  test("loadStarted 记录 loadGeneration 与 loadingFileName", () => {
    const state = readerReducer(createInitialReaderState(), {
      type: "reader/loadStarted",
      payload: { fileName: "b.pdf", loadGeneration: 4 },
    });
    expect(state.status).toBe("loading");
    expect(state.loadGeneration).toBe(4);
    expect(state.loadingFileName).toBe("b.pdf");
  });

  test("sessionClosed 从 ready 全量重置回初始空态（保留 defaults）", () => {
    const initial = createInitialReaderState({ defaultZoom: 1.5, defaultViewMode: "double" });
    const loaded = readerReducer(initial, {
      type: "reader/loadSucceeded",
      payload: { documentId: "document-1", metadata: loadedMetadata },
    });
    const navigated = readerReducer(loaded, {
      type: "reader/setCurrentPage",
      payload: { currentPage: 9, from: { x: 0.4, y: 0.6 } },
    });
    expect(navigated.document?.currentPage).toBe(9);
    expect(navigated.history).toEqual([{ page: 1, point: { x: 0.4, y: 0.6 } }]);

    const returned = readerReducer(navigated, { type: "reader/goBack" });
    expect(returned.positionRequest).toEqual({ page: 1, point: { x: 0.4, y: 0.6 } });
    expect(returned.forwardHistory).toHaveLength(1);
    const closed = readerReducer(returned, { type: "reader/sessionClosed" });
    expect(closed.status).toBe("idle");
    expect(closed.document).toBeNull();
    expect(closed.pageViewports).toEqual([]);
    expect(closed.pageTextLayers).toEqual([]);
    expect(closed.history).toEqual([]);
    expect(closed.forwardHistory).toEqual([]);
    expect(closed.positionRequest).toBeUndefined();
    expect(closed.errorMessage).toBeUndefined();
    expect(closed.passwordChallenge).toBeUndefined();
    expect(closed.loadingFileName).toBeUndefined();
    // defaults 保留（下次打开仍用默认 zoom/viewMode）
    expect(closed.defaults).toEqual({ zoom: 1.5, viewMode: "double", zoomMode: "fit-width" });
  });

  test("sessionClosed 也清密码 challenge 与 loading 态（加密 PDF 打开中关闭）", () => {
    const prompting = readerReducer(createInitialReaderState(), {
      type: "reader/loadStarted",
      payload: { fileName: "enc.pdf", loadGeneration: 2 },
    });
    const withChallenge = readerReducer(prompting, {
      type: "reader/passwordPrompt",
      payload: { reason: 1 },
    });
    const closed = readerReducer(withChallenge, { type: "reader/sessionClosed" });
    expect(closed.status).toBe("idle");
    expect(closed.passwordChallenge).toBeUndefined();
  });
});

interface ControllerRef {
  current: ReaderController | null;
}

function Harness({ controllerRef }: { controllerRef: ControllerRef }) {
  const settings = createDefaultAppSettings();
  const controller = useReaderController(settings, {
    sessionStorage: createMemoryReaderSessionStorage(),
  });
  controllerRef.current = controller;
  return null;
}

function makeFile(name: string): File {
  return new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], name, { type: "application/pdf" });
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useReaderController ISS-RDR-04（closeCurrentDocument / session）", () => {
  beforeEach(() => {
    vi.mocked(loadPdfFromFile).mockReset();
  });

  test("closeCurrentDocument：destroy PDF.js、清 bytes、回 idle，session 同步关闭", async () => {
    const document = createLoadedDocument();
    vi.mocked(loadPdfFromFile).mockResolvedValue(document);

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current!.openFile(makeFile("reference.pdf"));
    });
    await flushEffects();
    expect(ref.current!.state.status).toBe("ready");
    expect(ref.current!.state.document?.name).toBe("reference.pdf");
    expect(ref.current!.session.isOpen).toBe(true);
    expect(ref.current!.session.source?.sourceId).toBe("fingerprint:fp-browser-a");

    await act(async () => {
      await ref.current!.closeCurrentDocument();
    });
    await flushEffects();

    expect(document.destroy).toHaveBeenCalledTimes(1);
    expect(ref.current!.state.status).toBe("idle");
    expect(ref.current!.state.document).toBeNull();
    expect(ref.current!.state.loadingFileName).toBeUndefined();
    expect(ref.current!.session.isOpen).toBe(false);
    expect(ref.current!.session.source).toBeNull();
    await expect(ref.current!.getFileBytes()).resolves.toBeNull();
    expect(ref.current!.getCurrentFileName()).toBeNull();
    expect(ref.current!.session.getBytes()).resolves.toBeNull();
  });

  test("关闭时在途加载：close 后 resolve 的加载被 generation 守卫丢弃并自毁", async () => {
    let resolveLoad: ((document: LoadedPdfDocument) => void) | undefined;
    vi.mocked(loadPdfFromFile).mockImplementation(
      () => new Promise<LoadedPdfDocument>((resolve) => {
        resolveLoad = resolve;
      }),
    );

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    let openPromise: Promise<unknown> | undefined;
    act(() => {
      openPromise = ref.current!.openFile(makeFile("slow.pdf"));
    });
    await flushEffects();
    expect(ref.current!.state.status).toBe("loading");
    expect(ref.current!.state.loadingFileName).toBe("slow.pdf");

    await act(async () => {
      await ref.current!.closeCurrentDocument();
    });

    // 在途加载此刻 resolve → generation 已因 close 递增 → 文档自毁，不写回状态
    const lateDocument = createLoadedDocument({ fileName: "slow.pdf" });
    await act(async () => {
      resolveLoad?.(lateDocument);
      await openPromise;
    });
    await flushEffects();

    expect(lateDocument.destroy).toHaveBeenCalledTimes(1);
    expect(ref.current!.state.status).toBe("idle");
    expect(ref.current!.state.document).toBeNull();
  });

  test("A→B 替换：session 身份切到 B；B 不继承 A 的页码", async () => {
    const documentA = createLoadedDocument({ fingerprint: "fp-a", pageCount: 5, fileName: "a.pdf" });
    const documentB = createLoadedDocument({ fingerprint: "fp-b", pageCount: 1, fileName: "b.pdf" });
    vi.mocked(loadPdfFromFile).mockResolvedValueOnce(documentA).mockResolvedValueOnce(documentB);

    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);

    await act(async () => {
      await ref.current!.openFile(makeFile("a.pdf"));
    });
    await flushEffects();
    expect(ref.current!.session.source?.sourceId).toBe("fingerprint:fp-a");
    expect(ref.current!.state.loadGeneration).toBe(1);

    await act(async () => {
      await ref.current!.openFile(makeFile("b.pdf"));
    });
    await flushEffects();

    expect(documentA.destroy).toHaveBeenCalledTimes(1);
    expect(ref.current!.session.source?.sourceId).toBe("fingerprint:fp-b");
    expect(ref.current!.session.document?.pageCount).toBe(1);
    expect(ref.current!.session.document?.currentPage).toBe(1);
    expect(ref.current!.state.loadGeneration).toBe(2);
  });

  test("closeCurrentDocument 空态调用为 no-op（不抛错、不破坏初始状态）", async () => {
    const ref: ControllerRef = { current: null };
    render(<Harness controllerRef={ref} />);
    await act(async () => {
      await ref.current!.closeCurrentDocument();
    });
    expect(ref.current!.state.status).toBe("idle");
    await waitFor(() => expect(ref.current!.state.document).toBeNull());
  });
});
