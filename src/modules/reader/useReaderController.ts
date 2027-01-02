import { beginOpenPerf, takeOpenPerf, type OpenPerfTrace } from "./openPerformance";
import { sourceKey, type AcquireDocumentKey } from "./tabIdentity";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { AppSettings } from "../../shared/settings/types";
import type { OutlineNode } from "../../shared/pdf/reader";
import type { PdfPageText } from "../../shared/pdf/text";
import type { PageRotation, PdfViewMode, ZoomPresetId } from "../../shared/pdf/types";
import { loadPdfFromBytes, loadPdfFromFile, type LoadedPdfDocument, type RenderViewportOptions } from "./pdfReaderService";
import { normalizeError } from "../../shared/error";
import { friendlyMessageForCode } from "../../shared/errorMessages";
import {
  createDefaultReaderSessionStorage,
  type ReaderSessionStorage,
} from "./readerSessionStorage";
import { createReadingPositions } from "./readingPositions";
import { createInitialReaderState, readerReducer } from "./readerState";
import {
  resolveDocumentSourceIdentity,
  type DocumentSession,
} from "./documentSession";
import { applyZoomPresetId } from "./viewMode";

/**
 * ISS-NEW-M M5：识别 PDF.js 密码异常。
 * PDF.js PasswordException 带 name="PasswordException" + code（1=NEED, 2=INCORRECT）。
 * 命中返回 reason，否则 null（交由通用错误归一化处理，如损坏 PDF）。
 */
function readPasswordReason(error: unknown): number | null {
  if (error instanceof Error && error.name === "PasswordException") {
    const code = (error as Error & { code?: number }).code;
    return typeof code === "number" ? code : 1;
  }
  return null;
}

async function destroyDocument(document: LoadedPdfDocument): Promise<void> {
  try {
    await document.destroy();
  } catch {
    // 旧文档已脱离界面，销毁失败不能覆盖当前请求，也不能泄露文件路径。
    console.warn("[FaroPDF] 旧文档释放失败。");
  }
}

interface CachedFile {
  name: string;
  path?: string;
  bytes: Uint8Array;
}

interface NativeReaderFile {
  bytes: Uint8Array;
  name: string;
  path: string;
}

export interface UseReaderControllerOptions {
  tabId?: number;
  acquireKey?: AcquireDocumentKey;
  /** 注入 session 存储；测试时可传内存版 */
  sessionStorage?: ReaderSessionStorage;
}

/**
 * ISS-RDR-05：单次打开动作的结果（openFile / openNativeFile / submitPassword 返回）。
 * OpenDocumentCoordinator 据此上抛统一 outcome；「cancelled」= 被新请求抢占 /
 * 用户取消（load generation 失配的 stale 回调），不是错误。
 */
export type ReaderOpenOutcome =
  | { status: "loaded" }
  | { status: "password-challenge" }
  | { status: "error"; errorMessage: string }
  | { status: "cancelled" };

export function useReaderController(settings: AppSettings, options: UseReaderControllerOptions = {}) {
  const loadedDocumentRef = useRef<LoadedPdfDocument | null>(null);
  const cachedFileRef = useRef<CachedFile | null>(null);
  const loadRequestIdRef = useRef(0);
  // ISS-RDR-05：当前在途加载的取消通道——abort 即销毁在途 loadingTask
  // （pdfReaderService 把 signal 接到 loadingTask.destroy），新 open 前与
  // cancelOpen 都会触发。
  const openAbortRef = useRef<AbortController | null>(null);
  const { acquireKey, tabId } = options;
  const scope = useRef<ReturnType<AcquireDocumentKey> | null>(null);
  const [storage] = useState(() => options.sessionStorage ?? createDefaultReaderSessionStorage());
  const [positions] = useState(() => createReadingPositions(storage));
  const resumeOnOpen = useRef(settings.resumeLastPage);
  resumeOnOpen.current = settings.resumeLastPage;
  const initialState = useMemo(
    () =>
      createInitialReaderState({
        defaultZoom: settings.defaultZoom,
        defaultZoomMode: settings.defaultZoomMode,
        defaultViewMode: settings.defaultViewMode,
      }),
    [settings.defaultViewMode, settings.defaultZoom, settings.defaultZoomMode],
  );
  const [state, dispatch] = useReducer(readerReducer, initialState);
  // ISS-NEW-M M4：PDF outline（书签 destination）随文档加载异步读取并暂存。
  const [outline, setOutline] = useState<OutlineNode[]>([]);

  // 先取走旧文档，连续替换/取消只销毁一次。共享 worker 须等销毁完成再加载。
  const destroyingRef = useRef<Promise<void> | null>(null);
  const releaseDocument = useCallback(() => {
    scope.current?.release();
    scope.current = null;
    const previous = loadedDocumentRef.current;
    loadedDocumentRef.current = null;
    if (previous) {
      destroyingRef.current = destroyDocument(previous).finally(() => { destroyingRef.current = null; });
    }
    return destroyingRef.current;
  }, []);

  const loadSource = useCallback(async (source: File | CachedFile, password?: string, trace?: OpenPerfTrace): Promise<ReaderOpenOutcome> => {
    const loadRequestId = ++loadRequestIdRef.current;
    const isCurrent = () => loadRequestIdRef.current === loadRequestId;
    positions.finish();
    openAbortRef.current?.abort();
    const abortController = new AbortController();
    const { signal } = abortController;
    openAbortRef.current = abortController;
    const fromFile = "arrayBuffer" in source;
    cachedFileRef.current = fromFile ? null : source;
    dispatch({
      type: "reader/loadStarted",
      payload: { fileName: source.name, loadGeneration: loadRequestId, stage: fromFile ? "reading" : "parsing" },
    });

    let identity: Promise<string | null> | undefined;
    const identify = (file: CachedFile) => {
      if (acquireKey) identity = sourceKey(file.bytes, file.path ?? file.name).catch(() => null);
    };
    try {
      await releaseDocument();
      if (!fromFile) identify(source);
      if (!isCurrent()) { trace?.dispose(); return { status: "cancelled" }; }
      const loadedDocument = fromFile
        ? await loadPdfFromFile(source, undefined, {
            signal,
            ...(trace ? { openPerf: trace } : {}),
            onSourceRead: (bytes) => {
              if (!isCurrent()) return;
              cachedFileRef.current = { name: source.name, bytes };
              identify(cachedFileRef.current);
              dispatch({ type: "reader/setLoadingStage", payload: { stage: "parsing" } });
            },
          })
        : await loadPdfFromBytes(
            { data: source.bytes.slice(), fileName: source.name, filePath: source.path },
            undefined,
            { password, signal, ...(trace ? { openPerf: trace } : {}) },
          );
      const key = await identity;
      if (!isCurrent()) {
        await destroyDocument(loadedDocument);
        return { status: "cancelled" };
      }
      if (key && acquireKey) scope.current = acquireKey(key);
      loadedDocumentRef.current = loadedDocument;
      dispatch({
        type: "reader/loadSucceeded",
        payload: { documentId: tabId ? `tab-${tabId}-${loadRequestId}` : `document-${loadRequestId}`, metadata: loadedDocument.metadata },
      });
      // 加载和恢复在同一次渲染提交，防止首页覆盖旧会话或先闪到首页。
      const fingerprint = loadedDocument.metadata.fingerprint;
      const positionKey = scope.current?.key ?? fingerprint;
      if (positionKey && resumeOnOpen.current) {
        const previous = storage.load(positionKey) ??
          (fingerprint && fingerprint !== positionKey ? storage.load(fingerprint) : null);
        if (previous && (previous.fingerprint === positionKey || previous.fingerprint === fingerprint)) {
          dispatch({ type: "reader/applySession", payload: {
            session: { ...previous, fingerprint: fingerprint ?? positionKey },
          } });
        }
      }
      return { status: "loaded" };
    } catch (error) {
      trace?.dispose();
      if (!isCurrent()) return { status: "cancelled" };
      const reason = readPasswordReason(error);
      if (reason !== null) {
        dispatch({ type: "reader/passwordPrompt", payload: { reason } });
        return { status: "password-challenge" };
      }
      cachedFileRef.current = null;
      const errorMessage = friendlyMessageForCode(normalizeError(error));
      dispatch({ type: "reader/loadFailed", payload: { errorMessage } });
      return { status: "error", errorMessage };
    }
  }, [positions, releaseDocument, storage, acquireKey, tabId]);

  const openFile = useCallback((file: File) => loadSource(file, undefined, takeOpenPerf(file) ?? beginOpenPerf("browser")), [loadSource]);
  const openNativeFile = useCallback((file: NativeReaderFile) =>
    loadSource({ name: file.name, path: file.path, bytes: new Uint8Array(file.bytes) }, undefined, takeOpenPerf(file) ?? beginOpenPerf("preloaded")), [loadSource]);

  const submitPassword = useCallback(async (password: string): Promise<ReaderOpenOutcome> => {
    const cached = cachedFileRef.current;
    if (!cached) return { status: "error", errorMessage: "当前没有等待密码的文档。" };
    return loadSource(cached, password);
  }, [loadSource]);

  const cancelPassword = useCallback(() => {
    cachedFileRef.current = null;
    dispatch({ type: "reader/passwordCancel" });
  }, []);

  const invalidateOpen = useCallback(() => {
    loadRequestIdRef.current += 1;
    openAbortRef.current?.abort();
    openAbortRef.current = null;
    cachedFileRef.current = null;
    positions.finish();
    return releaseDocument();
  }, [positions, releaseDocument]);

  // 路径读取失败也使前一次解析失效，否则迟到的旧文档会覆盖错误界面。
  const reportOpenError = useCallback((errorMessage: string) => {
    void invalidateOpen();
    setOutline([]);
    dispatch({ type: "reader/loadFailed", payload: { errorMessage } });
  }, [invalidateOpen]);

  const closeCurrentDocument = useCallback(async () => {
    const released = invalidateOpen();
    setOutline([]);
    // 在等待销毁之前完成状态切换，避免异步收尾清掉随后打开的文档。
    dispatch({ type: "reader/sessionClosed" });
    await released;
  }, [invalidateOpen]);
  const cancelOpen = closeCurrentDocument;

  useEffect(() => () => {
    void invalidateOpen();
  }, [invalidateOpen]);

  // ISS-RDR-04：单文档 DocumentSession contract 视图在 return 前构建（见下方
  // session = useMemo(...)，需引用此处之后定义的 getFileBytes / closeCurrentDocument）。

  // ISS-RDR-05：设置 hydrate / 面板改动后的默认 zoom / viewMode 同步进 reader
  // state.defaults（useReducer 初值只在 mount 生效，异步 hydrate 需要显式补写；
  // 只影响后续打开的文档，不改动当前文档的 zoom / viewMode）。
  useEffect(() => {
    dispatch({
      type: "reader/setDefaults",
      payload: { zoom: settings.defaultZoom, viewMode: settings.defaultViewMode, zoomMode: settings.defaultZoomMode },
    });
  }, [settings.defaultZoom, settings.defaultViewMode, settings.defaultZoomMode]);

  useEffect(() => {
    window.addEventListener("pagehide", positions.flush);
    return () => window.removeEventListener("pagehide", positions.flush);
  }, [positions]);

  // ISS-NEW-M M4：文档加载成功后异步读取 PDF outline（书签 destination），失败时静默置空。
  useEffect(() => {
    const document = state.document;
    if (!document) {
      setOutline([]);
      return;
    }
    let cancelled = false;
    loadedDocumentRef.current?.getOutline().then((nodes) => {
      if (!cancelled) {
        setOutline(nodes);
      }
    }).catch(() => {
      if (!cancelled) {
        setOutline([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [state.document?.documentId]);

  // 尺寸读取失败时保留阅读兜底。整理、插页和按页写入必须等真实尺寸，可在原会话重试。
  const [viewportFailure, setViewportFailure] = useState<string | null>(null);
  const [viewportAttempt, retryViewports] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const doc = state.document;
    if (!doc) return;
    let cancelled = false;
    setViewportFailure(null);
    loadedDocumentRef.current?.getAllPageViewports().then((viewports) => {
      if (cancelled) return;
      if (viewports.length !== doc.pageCount) setViewportFailure(doc.documentId);
      else dispatch({ type: "reader/setPageViewports", payload: { viewports } });
    }).catch(() => {
      if (!cancelled) setViewportFailure(doc.documentId);
    });
    return () => {
      cancelled = true;
    };
  }, [state.document?.documentId, viewportAttempt]);

  // ISS-RDR-03：当前活跃 documentId 的 ref 镜像——异步探测回写前核对，
  // 丢弃跨文档的过期结果（文档切换后旧 getPageText 才 resolve 的场景）。
  const activeDocumentIdRef = useRef<string | null>(null);
  activeDocumentIdRef.current = state.document?.documentId ?? null;

  /** 探测单页文字层并回写（失败也回写 unknown+errorMessage，供重试）。 */
  const probePageTextLayer = useCallback(async (pageIndex: number, expectedDocumentId?: string) => {
    const loadedDocument = loadedDocumentRef.current;
    if (!loadedDocument) {
      return;
    }
    const isStale = () => (expectedDocumentId ? expectedDocumentId !== activeDocumentIdRef.current : false);
    try {
      const pageText = await loadedDocument.getPageText(pageIndex);
      if (isStale()) {
        return;
      }
      dispatch({
        type: "reader/setPageTextLayer",
        payload: {
          pageIndex,
          status: pageText?.status ?? "unknown",
          charCount: pageText?.charCount ?? 0,
          ...(pageText?.errorMessage ? { errorMessage: pageText.errorMessage } : {}),
        },
      });
    } catch (error) {
      if (isStale()) {
        return;
      }
      dispatch({
        type: "reader/setPageTextLayer",
        payload: {
          pageIndex,
          status: "unknown",
          errorMessage: error instanceof Error ? error.message : "本页文字层读取失败",
        },
      });
    }
  }, []);

  // ISS-RDR-03：文档加载成功后逐页探测文字层状态（readPageText 按页产出
  // available/missing/unknown），经 reader/setPageTextLayer 回写页级数组并
  // 聚合文档级状态——不再用第一页代表全卷。串行逐页（打开时先探页 1 附近
  // 的可视范围），单页失败只落该页（unknown + errorMessage，UI 可重试），
  // 不阻断后续页，也不把整卷标成 unknown。
  useEffect(() => {
    const document = state.document;
    if (!document) {
      return;
    }
    let cancelled = false;
    const probeDocumentId = document.documentId;
    void (async () => {
      const loadedDocument = loadedDocumentRef.current;
      if (!loadedDocument) {
        return;
      }
      for (let pageIndex = 0; pageIndex < document.pageCount; pageIndex += 1) {
        if (cancelled) {
          return;
        }
        await probePageTextLayer(pageIndex, probeDocumentId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.document?.documentId, probePageTextLayer]);

  /** ISS-RDR-03：用户重试单页文字层探测（页级 badge 的「重试」入口）。 */
  const retryPageTextLayer = useCallback((pageIndex: number) => {
    void probePageTextLayer(pageIndex);
  }, [probePageTextLayer]);

  // 文档离散状态即时落盘，滚动位置由同一会话合并写入。
  useLayoutEffect(() => {
    const document = state.document;
    const fingerprint = scope.current?.key ?? document?.fingerprint;
    if (!document || !fingerprint) return;
    const { currentPage, zoom, viewMode, zoomMode, rotation } = document;
    positions.update({ fingerprint, currentPage, zoom, viewMode, zoomMode, rotation });
  }, [
    positions,
    state.document?.fingerprint,
    state.document?.currentPage,
    state.document?.zoom,
    state.document?.viewMode,
    state.document?.zoomMode,
    state.document?.rotation,
  ]);

  const setCurrentPage = useCallback((currentPage: number, withinPage = false, point?: { x: number; y: number }) => {
    dispatch({ type: "reader/setCurrentPage", payload: { currentPage, from: positions.capture(), withinPage,
      ...(point && { target: { page: currentPage, point } }) } });
  }, [positions]);

  // ISS-NEW-D 前往浏览历史栈（DEC-171）步 2：
  // 弹 history[0] 作为新 currentPage；不再 push（避免循环）。
  // 无历史时 no-op。
  const goBack = useCallback(() => {
    dispatch({ type: "reader/goBack", from: positions.capture() });
  }, [positions]);

  const goForward = useCallback(() => {
    dispatch({ type: "reader/goForward", from: positions.capture() });
  }, [positions]);

  const reportVisiblePage = useCallback((currentPage: number) => {
    dispatch({ type: "reader/setCurrentPage", payload: { currentPage, skipHistoryPush: true } });
  }, []);

  // 直接跳到 history[N-1]（1-indexed），不改变 history 栈（避免循环）。
  // N 越界（>= history.length）时 no-op。
  const goToHistory = useCallback(
    (oneBasedIndex: number) => {
      const history = state.history ?? [];
      if (!state.document) {
        return;
      }
      if (!Number.isInteger(oneBasedIndex) || oneBasedIndex < 1 || oneBasedIndex > history.length) {
        return;
      }
      const target = history[oneBasedIndex - 1];
      if (target === undefined) {
        return;
      }
      dispatch({
        type: "reader/setCurrentPage",
        payload: { currentPage: target.page, skipHistoryPush: true, target: { ...target } },
      });
    },
    [state.document, state.history],
  );

  const setZoom = useCallback((zoom: number) => {
    dispatch({ type: "reader/setZoom", payload: { zoom } });
  }, []);

  const zoomIn = useCallback(() => {
    dispatch({ type: "reader/setZoom", payload: { delta: 0.1 } });
  }, []);

  const zoomOut = useCallback(() => {
    dispatch({ type: "reader/setZoom", payload: { delta: -0.1 } });
  }, []);

  const reportMeasuredZoom = useCallback((kind: "fit-width" | "fit-page", zoom: number) => {
    dispatch({ type: "reader/zoomMeasured", payload: { kind, zoom, generation: state.loadGeneration } });
  }, [state.loadGeneration]);

  const setViewMode = useCallback((viewMode: PdfViewMode | "fit-width") => {
    // Input-only alias for the existing toolbar option. Stored layout has three modes.
    if (viewMode === "fit-width") {
      dispatch({ type: "reader/setViewMode", payload: { viewMode: "continuous" } });
      dispatch({ type: "reader/setZoomMode", payload: { zoomMode: "fit-width" } });
    } else {
      dispatch({ type: "reader/setViewMode", payload: { viewMode } });
    }
  }, []);

  const setRotation = useCallback((rotation: PageRotation) => {
    dispatch({ type: "reader/setRotation", payload: { rotation } });
  }, []);

  const rotateClockwise = useCallback(() => {
    dispatch({ type: "reader/rotate", payload: { direction: "clockwise" } });
  }, []);

  const rotateCounterClockwise = useCallback(() => {
    dispatch({ type: "reader/rotate", payload: { direction: "counter-clockwise" } });
  }, []);

  /** 缩放预设独立于阅读布局。 */
  const setZoomPreset = useCallback(
    (presetId: ZoomPresetId) => {
      const document = state.document;
      if (!document) return;
      const result = applyZoomPresetId(presetId, document.viewMode, document.zoom, document.zoomMode);
      dispatch({ type: "reader/setZoomMode", payload: { ...(result.zoomMode === "custom" ? { zoom: result.zoom } : {}), zoomMode: result.zoomMode } });
    },
    [state.document],
  );

  const goToNextPage = useCallback(() => {
    const document = state.document;
    if (!document) {
      return;
    }
    setCurrentPage(document.currentPage + 1);
  }, [state.document, setCurrentPage]);

  const goToPreviousPage = useCallback(() => {
    const document = state.document;
    if (!document) {
      return;
    }
    setCurrentPage(document.currentPage - 1);
  }, [state.document, setCurrentPage]);

  const goToFirstPage = useCallback(() => {
    setCurrentPage(1);
  }, [setCurrentPage]);

  const goToLastPage = useCallback(() => {
    const document = state.document;
    if (!document) {
      return;
    }
    setCurrentPage(document.pageCount);
  }, [state.document, setCurrentPage]);

  const getPageText = useCallback(async (pageIndex: number): Promise<PdfPageText> => {
    const loadedDocument = loadedDocumentRef.current;

    if (!loadedDocument) {
      throw new Error("尚未打开 PDF");
    }

    return loadedDocument.getPageText(pageIndex);
  }, []);

  /** 将 PDF 页面渲染到 canvas 元素（ISS-RDR-02：options.rotation 为用户阅读旋转） */
  const renderPageToCanvas = useCallback(async (
    pageIndex: number,
    canvas: HTMLCanvasElement,
    zoom: number,
    options?: RenderViewportOptions,
  ) => {
    const loadedDocument = loadedDocumentRef.current;

    if (!loadedDocument) {
      return;
    }

    return loadedDocument.renderPageToCanvas(pageIndex, canvas, zoom, options);
  }, []);

  /** 将指定页以缩略图尺寸渲染到 canvas，maxWidth 约束最长边像素。文档未打开时 no-op。 */
  const renderThumbnail = useCallback(async (pageIndex: number, canvas: HTMLCanvasElement, maxWidth: number) => {
    const loadedDocument = loadedDocumentRef.current;

    if (!loadedDocument) {
      return;
    }

    return loadedDocument.renderThumbnail(pageIndex, canvas, maxWidth);
  }, []);

  /** 按页取视口（PDF pt，pageIndex 0-based）。文档未打开时返回首页兜底尺寸。
   *  M3 真实尺寸标签（2026-08-15）等按页需要真实 viewport 的 UI 使用。 */
  const getPageViewport = useCallback(async (pageIndex: number, scale: number = 1) => {
    const loadedDocument = loadedDocumentRef.current;

    if (loadedDocument) {
      return loadedDocument.getPageViewport(pageIndex, scale);
    }
    return { pageIndex, width: 612, height: 792, rotation: 0, scale } as const;
  }, []);

  /** 真实搜索高亮矩形（pt 域）。文档未打开时返回空数组。 */
  const getPageLinks = useCallback(async (pageIndex: number, signal?: AbortSignal) => {
    const pdf = loadedDocumentRef.current;
    const links = await pdf?.getPageLinks?.(pageIndex, signal);
    return pdf === loadedDocumentRef.current && !signal?.aborted ? links ?? [] : [];
  }, []);

  const findTextRects = useCallback(async (pageIndex: number, query: string) => {
    const loadedDocument = loadedDocumentRef.current;

    if (!loadedDocument) {
      return [];
    }

    return loadedDocument.findTextRects(pageIndex, query);
  }, []);

  /** ISS-QA-18：渲染 pdfjs TextLayer（可选中文字 span 层）到容器。文档未打开时 no-op。
   *  ISS-RDR-02：options.rotation 为用户阅读旋转，span 与 canvas 共用同一 rotated viewport。 */
  const renderTextLayer = useCallback(async (
    pageIndex: number,
    container: HTMLDivElement,
    zoom: number,
    options?: RenderViewportOptions,
  ) => {
    const loadedDocument = loadedDocumentRef.current;

    if (!loadedDocument) {
      return;
    }

    return loadedDocument.renderTextLayer(pageIndex, container, zoom, options);
  }, []);

  /**
   * 每次返回独立副本，调用方修改或转移字节都不会影响密码重试和后续读取。
   */
  const getFileBytes = useCallback(async (): Promise<Uint8Array | null> => {
    const cached = cachedFileRef.current;
    if (!cached) {
      return null;
    }
    return cached.bytes.slice();
  }, []);

  /** 返回当前打开的源文件名（仅用于导出时的默认命名），无文档时返回 null。 */
  const getCurrentFileName = useCallback((): string | null => {
    return cachedFileRef.current?.name ?? null;
  }, []);

  // PDF 的 trailer ID 可由多个修订版共用。可编辑批注只跟完整字节相同的文档关联。
  const getReviewIdentity = useCallback(async () => {
    if (acquireKey) return scope.current?.key ?? null;
    const file = cachedFileRef.current;
    if (!file || !globalThis.crypto?.subtle) return null;
    const hash = await crypto.subtle.digest("SHA-256", file.bytes as Uint8Array<ArrayBuffer>);
    if (file !== cachedFileRef.current) return null;
    return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  }, [acquireKey]);

  /**
   * 把处理后的 PDF 字节保存为新文件。默认走浏览器 `<a download>`，不依赖 Tauri；
   * 调用方负责提供 suggestedFileName（建议形如 `<原名>-<操作>.pdf`）。
   */
  const saveUpdatedBytes = useCallback(async (bytes: Uint8Array, suggestedFileName: string): Promise<void> => {
    if (typeof document === "undefined" || typeof URL === "undefined") {
      throw new Error("当前环境不支持浏览器下载，无法保存更新后的 PDF。");
    }
    const blob = new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedFileName;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, []);

  // ISS-RDR-04：单文档 DocumentSession contract 视图（state 派生 + 稳定访问器）。
  // App / Toolbar / Recent / Search 需要文档信息时读这里，不自存另一份「当前文档」。
  // getFileBytes / closeCurrentDocument 均为 useCallback([]) 稳定引用；此处必须
  // 放在它们声明之后（useMemo 回包在 render 期立即执行，避免 TDZ）。
  const session = useMemo<DocumentSession>(() => {
    const document = state.document;
    const source = document
      ? resolveDocumentSourceIdentity({
          filePath: document.path,
          fingerprint: document.fingerprint,
          fileName: document.name,
          fallbackTempId: `gen-${state.loadGeneration}`,
        })
      : null;
    return {
      sessionId: document?.documentId ?? null,
      loadGeneration: state.loadGeneration ?? 0,
      status: state.status,
      source,
      document,
      isOpen: document !== null,
      getPdfDocument: () => loadedDocumentRef.current,
      getBytes: getFileBytes,
      getFileName: () => cachedFileRef.current?.name ?? null,
      dispose: closeCurrentDocument,
    };
  }, [state.document, state.loadGeneration, state.status, closeCurrentDocument, getFileBytes]);

  return {
    state,
    viewportFailed: viewportFailure !== null && viewportFailure === state.document?.documentId,
    retryViewports,
    outline,
    session,
    positions,
    closeCurrentDocument,
    openFile,
    openNativeFile,
    submitPassword,
    cancelPassword,
    cancelOpen,
    reportOpenError,
    setCurrentPage,
    reportVisiblePage,
    goBack,
    goForward,
    goToHistory,
    setZoom,
    zoomIn,
    zoomOut,
    reportMeasuredZoom,
    setViewMode,
    setRotation,
    rotateClockwise,
    rotateCounterClockwise,
    setZoomPreset,
    goToNextPage,
    goToPreviousPage,
    goToFirstPage,
    goToLastPage,
    getPageText,
    retryPageTextLayer,
    renderPageToCanvas,
    renderThumbnail,
    renderTextLayer,
    getPageViewport,
    findTextRects,
    getPageLinks,
    getFileBytes,
    getCurrentFileName,
    getReviewIdentity,
    saveUpdatedBytes,
  };
}

export type ReaderController = ReturnType<typeof useReaderController>;
