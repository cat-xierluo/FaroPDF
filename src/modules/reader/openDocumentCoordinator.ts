import { beginOpenPerf, putOpenPerf, type OpenPerfTrace } from "./openPerformance";
import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeError } from "../../shared/error";
import { friendlyMessageForCode } from "../../shared/errorMessages";
import { appendRecentFile, updateRecentPosition } from "../../shared/settings/recentFiles";
import type { RecentPdfFile } from "../../shared/settings/types";
import { openNativePdfFileDialog, readPdfFileFromPath, type NativePdfFile } from "./tauriPdfFileService";
import type { ReaderController, ReaderOpenOutcome } from "./useReaderController";

/**
 * ISS-RDR-05：OpenDocumentCoordinator——全部打开入口共用的单一 open-document 命令。
 *
 * 五种入口（toolbar / welcome / error-retry / native-menu / tauri-file-drop，
 * 外加 recent-file）都收敛到 `open(request)`：
 * - file（浏览器 File）→ reader.openFile；path（原生路径）→ 先 readPdfFileFromPath
 *   再 reader.openNativeFile；native（调用方已读好 bytes）→ 直接
 *   reader.openNativeFile。文档身份 / 错误归一化 / 单 DocumentSession 替换语义
 *   全部由 useReaderController + DocumentSession 承载，本协调器不另起炉灶。
 * - loading 期间 `loading` 状态（来源 / 文件名 / 阶段）给 loading UI 消费；
 *   `cancel()` 取消当前打开（销毁在途 loadingTask，回 Welcome）。
 * - 打开成功且有原生路径 → 经 onUpdateRecentFiles 写 recentFiles（去重 / 排序 /
 *   上限在 recentFiles 模型纯函数里）；浏览器 File 没有 path，不写最近条目。
 * - 文档关闭 / 替换时把最终 lastPage / lastZoom 写回匹配的最近条目。
 *
 * 与 ISS-RDR-04 的边界：DocumentSession 是「文档」，本协调器是「打开动作」。
 */

/** 打开入口来源（loading UI / 统计 / 测试断言用）。 */
export type OpenDocumentSource =
  | "toolbar"
  | "welcome"
  | "error-retry"
  | "native-menu"
  | "tauri-file-drop"
  | "recent-file";

export interface OpenDocumentRequest {
  source: OpenDocumentSource;
  /** 浏览器 File（toolbar / welcome / error-retry 的 file input 与 HTML5 drop）。 */
  file?: File;
  /** 原生路径（native-menu / tauri-file-drop / recent-file；协调器负责读 bytes）。 */
  path?: string;
  /** 已在调用方读好 bytes 的原生文件，不再重复读盘。 */
  native?: NativePdfFile;
}

/** loading UI 消费的加载信息（文件名 + 阶段；来源用于归因）。 */
export interface OpenDocumentLoadingState {
  source: OpenDocumentSource;
  fileName: string;
  stage: "reading" | "parsing";
}

export type OpenDocumentOutcome = ReaderOpenOutcome;

export interface OpenDocumentCoordinator {
  /** 会话在切换前可拒绝替换当前文档，菜单、原生拖入和浏览器入口共用。 */
  guardOpen?: (guard: () => boolean) => () => void;
  chooseFile: (source: "toolbar" | "welcome" | "error-retry" | "native-menu") => Promise<void>;
  pickerError: string | null;
  clearPickerError: () => void;
  /** 唯一打开入口：file / path / native 三选一。 */
  open: (request: OpenDocumentRequest) => Promise<OpenDocumentOutcome>;
  /** 用户取消当前打开（销毁在途 loadingTask，回 Welcome 空态）。 */
  cancel: () => Promise<void>;
  /** 当前加载信息；无在途打开时 null。 */
  readonly loading: OpenDocumentLoadingState | null;
  /** 最近一次从 recent-file 打开且读取失败的路径（错误屏「移除」入口用）。 */
  readonly failedRecentPath: string | null;
  /** 清除 failedRecentPath（移除完成 / 新打开发起时调用）。 */
  clearFailedRecent: () => void;
}

export interface UseOpenDocumentCoordinatorOptions {
  onChoosePaths?: (requests: OpenDocumentRequest[]) => void;
  /** 路径 → bytes 读取（测试注入替身；生产默认 Tauri read_pdf_file_from_path）。 */
  readNativeFile?: (path: string, trace?: OpenPerfTrace) => Promise<NativePdfFile>;
  /** recentFiles 写入通道（App 注入，落 SettingsService 持久化）。 */
  onUpdateRecentFiles?: (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => void;
}

function basenameOfPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const slashIndex = normalized.lastIndexOf("/");
  const backslashIndex = normalized.lastIndexOf("\\");
  const cut = Math.max(slashIndex, backslashIndex);
  return cut >= 0 ? normalized.slice(cut + 1) : normalized;
}

export function useOpenDocumentCoordinator(
  reader: ReaderController,
  options: UseOpenDocumentCoordinatorOptions = {},
): OpenDocumentCoordinator {
  const [loading, setLoading] = useState<OpenDocumentLoadingState | null>(null);
  const [failedRecentPath, setFailedRecentPath] = useState<string | null>(null);
  // 所有 await 边界都检查请求归属，阻止过期 IPC 的成功和失败覆盖新文档。
  const activeRequest = useRef<symbol | null>(null);
  const activePicker = useRef<symbol | null>(null);
  const guard = useRef<(() => boolean) | null>(null);
  const guardOpen = useCallback((fn: () => boolean) => {
    guard.current = fn;
    return () => { if (guard.current === fn) guard.current = null; };
  }, []);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const pendingPasswordPath = useRef<string | null>(null);
  useEffect(() => () => {
    activeRequest.current = null;
    activePicker.current = null;
  }, []);
  // render 期镜像：effect / 异步回调里读最新注入，避免闭包过期。
  const readNativeFileRef = useRef(options.readNativeFile ?? readPdfFileFromPath);
  readNativeFileRef.current = options.readNativeFile ?? readPdfFileFromPath;
  const updateRecentRef = useRef(options.onUpdateRecentFiles);
  updateRecentRef.current = options.onUpdateRecentFiles;

  const remember = useCallback((path: string, name: string) => {
    const lastOpenedAt = new Date().toISOString();
    updateRecentRef.current?.((entries) => appendRecentFile(entries, { path, name, lastOpenedAt }));
  }, []);

  const needsClose = reader.state.status !== "idle";
  const open = useCallback(
    async (request: OpenDocumentRequest): Promise<OpenDocumentOutcome> => {
      if (guard.current && !guard.current()) return { status: "cancelled" };
      if (!request.file && !request.native && !request.path) {
        return { status: "error", errorMessage: "打开请求缺少文件或路径。" };
      }
      const previousPending = activeRequest.current !== null;
      activePicker.current = null;
      setPickerError(null);
      const token = Symbol();
      activeRequest.current = token;
      const isCurrent = () => activeRequest.current === token;
      const trace = request.native ? undefined : beginOpenPerf(request.file ? "browser" : "native");
      pendingPasswordPath.current = null;
      setFailedRecentPath(null);
      try {
        if (request.file) {
          setLoading({ source: request.source, fileName: request.file.name, stage: "reading" });
          putOpenPerf(request.file, trace);
          const outcome = await reader.openFile(request.file);
          if (outcome.status !== "loaded") trace?.dispose();
          return isCurrent() ? outcome : { status: "cancelled" };
        }

        let native = request.native;
        if (!native && request.path) {
          const path = request.path;
          setLoading({ source: request.source, fileName: basenameOfPath(path), stage: "reading" });
          // 路径读取可能比旧文档的解析更慢，选定新文件时就使旧加载失效。
          if (previousPending || needsClose) {
            await reader.cancelOpen();
            if (!isCurrent()) return { status: "cancelled" };
          }
          try {
            native = trace ? await readNativeFileRef.current(path, trace) : await readNativeFileRef.current(path);
          } catch (error) {
            trace?.dispose();
            if (!isCurrent()) return { status: "cancelled" };
            const message = friendlyMessageForCode(normalizeError(error));
            reader.reportOpenError(message);
            if (request.source === "recent-file") setFailedRecentPath(path);
            return { status: "error", errorMessage: message };
          }
          if (!isCurrent()) return { status: "cancelled" };
        }

        if (!native) return { status: "error", errorMessage: "打开请求缺少文件或路径。" };
        setLoading({ source: request.source, fileName: native.name, stage: "parsing" });
        const outcome = await reader.openNativeFile(native);
        if (outcome.status !== "loaded") trace?.dispose();
        if (!isCurrent()) return { status: "cancelled" };
        if (outcome.status === "loaded" && native.path) remember(native.path, native.name);
        if (outcome.status === "password-challenge") pendingPasswordPath.current = native.path;
        return outcome;
      } finally {
        if (!isCurrent()) trace?.dispose();
        if (isCurrent()) {
          activeRequest.current = null;
          setLoading(null);
        }
      }
    },
    [reader.openFile, reader.openNativeFile, reader.reportOpenError, reader.cancelOpen, needsClose, remember],
  );

  // 系统选择器可能在上一份文件读完后才返回。使用此时的会话，不在选择前关闭文档。
  const openRef = useRef(open);
  openRef.current = open;
  const choosePaths = useRef(options.onChoosePaths);
  choosePaths.current = options.onChoosePaths;
  const chooseFile = useCallback<OpenDocumentCoordinator["chooseFile"]>(async (source) => {
    if (activePicker.current || (guard.current && !guard.current())) return;
    const token = Symbol();
    activePicker.current = token;
    setPickerError(null);
    let path: string | string[] | null;
    try {
      path = choosePaths.current ? await openNativePdfFileDialog(true) : await openNativePdfFileDialog();
    } catch {
      if (activePicker.current === token) {
        activePicker.current = null;
        setPickerError("无法打开文件选择器，请重试或将 PDF 拖入窗口。");
      }
      return;
    }
    if (activePicker.current !== token) return;
    activePicker.current = null;
    if (path && choosePaths.current) {
      choosePaths.current((Array.isArray(path) ? path : [path]).map(p => ({ source, path: p })));
    } else if (typeof path === "string" && path) await openRef.current({ source, path });
  }, []);

  const cancel = useCallback(async () => {
    activeRequest.current = null;
    activePicker.current = null;
    setPickerError(null);
    pendingPasswordPath.current = null;
    setFailedRecentPath(null);
    setLoading(null);
    await reader.cancelOpen();
  }, [reader.cancelOpen]);

  const clearFailedRecent = useCallback(() => {
    setFailedRecentPath(null);
  }, []);

  // 文档关闭 / 替换 / 出错清空时，把上一份文档的最终 lastPage / lastZoom 写回
  // 匹配的最近条目（path 匹配；浏览器 File 无 path 不写）。快照随每次渲染刷新，
  // 提交只在 documentId 变化或 document 清空时发生——逐页阅读不触发持久化写。
  const lastDocumentSnapshotRef = useRef<{ id: string; path: string; page: number; zoom: number } | null>(null);
  useEffect(() => {
    const document = reader.state.document;
    if (!document) {
      const snapshot = lastDocumentSnapshotRef.current;
      lastDocumentSnapshotRef.current = null;
      if (snapshot && snapshot.path) {
        updateRecentRef.current?.((entries) =>
          updateRecentPosition(entries, snapshot.path, snapshot.page, snapshot.zoom),
        );
      }
      return;
    }
    // 密码输入在 reader 内部重试，仅在目标文档真正打开后记录一次。
    if (document.path && pendingPasswordPath.current === document.path) {
      pendingPasswordPath.current = null;
      remember(document.path, document.name);
    }
    const previous = lastDocumentSnapshotRef.current;
    if (previous && previous.id !== document.documentId && previous.path) {
      updateRecentRef.current?.((entries) =>
        updateRecentPosition(entries, previous.path, previous.page, previous.zoom),
      );
    }
    lastDocumentSnapshotRef.current = {
      id: document.documentId,
      path: document.path ?? "",
      page: document.currentPage,
      zoom: document.zoom,
    };
  }, [reader.state.document?.documentId, reader.state.document?.currentPage, reader.state.document?.zoom, remember]);

  useEffect(() => () => {
    const last = lastDocumentSnapshotRef.current;
    if (last?.path) updateRecentRef.current?.(entries =>
      updateRecentPosition(entries, last.path, last.page, last.zoom));
  }, []);

  return { open, chooseFile, guardOpen, pickerError, clearPickerError: () => setPickerError(null), cancel, loading, failedRecentPath, clearFailedRecent };
}
