/**
 * ISS-RDR-04：单文档 DocumentSession 合同。
 *
 * 生产 App 第一阶段只持有一个明确的 DocumentSession（DEC-203 单文档可用版）。
 * 本文件定义「唯一文档所有者」的公开 contract：
 * - source identity：这是哪份 PDF。Tauri 原生路径打开用 path；浏览器 File 没有
 *   path（不能把空字符串当身份），用 PDF.js fingerprint；两者都拿不到时才退化到
 *   临时 id（load generation 派生，仅限同一次加载内使用）。
 * - load generation：单调递增。新 open 发起时旧 generation 的加载回调必须被丢弃
 *   （useReaderController 的 stale-request 守卫）。
 * - PDF.js document / loadingTask：由 reader controller 唯一持有，经 getPdfDocument
 *   只读暴露；dispose 时真正 destroy（loadingTask.destroy → 释放 worker 资源）。
 * - bytes access：源文件字节（不重新读盘），供导出 / 批注 sidecar / OCR 复用。
 * - page state：currentPage / zoom / viewMode / rotation / history / outline 等
 *   页面状态（PdfDocumentState），随 session 生灭。
 * - dispose：关闭当前文档——取消在途加载 → 释放 PDF.js 资源 → 清搜索 / 选择 /
 *   页码 / 错误 / 密码 challenge → 回 Welcome 空态。
 *
 * App / Toolbar / Recent / Search 不得各自缓存另一份「当前文档」；需要文档信息时
 * 一律从这个 contract（或其派生 effect，按 documentId 重建）读取。
 */
import type { PdfDocumentState } from "../../shared/pdf/types";
import type { LoadedPdfDocument } from "./pdfReaderService";
import type { ReaderStatus } from "./readerState";

/** 文档来源分类：原生路径（Tauri）/ 浏览器 File（无 path）/ 临时（加载中兜底）。 */
export type DocumentSourceKind = "native-path" | "browser-file" | "temporary";

/**
 * 「这是哪份 PDF」的唯一身份。sourceId 是判重 / 对比的稳定键：
 * - native-path：`path:<filePath>`；
 * - browser-file：`fingerprint:<fingerprint>`（不同 File 即使同名也不同身份）；
 * - temporary：`temp:<fallbackTempId>`（仅在指纹也未知的边界场景使用）。
 */
export interface DocumentSourceIdentity {
  readonly sourceId: string;
  readonly kind: DocumentSourceKind;
  readonly fileName: string;
  readonly filePath: string | null;
  readonly fingerprint: string | null;
}

/**
 * 单文档会话 contract。实例由 useReaderController 构建并随 state 派生；
 * dispose 即「关闭当前文档」（closeCurrentDocument）。
 */
export interface DocumentSession {
  /** 会话 id（= state.document.documentId，`document-${loadGeneration}`）。 */
  readonly sessionId: string | null;
  /** 当前 load generation（单调递增；旧 generation 的回调必须被丢弃）。 */
  readonly loadGeneration: number;
  readonly status: ReaderStatus;
  /** 来源身份；无活跃文档时为 null。 */
  readonly source: DocumentSourceIdentity | null;
  /** 页面状态（唯一所有者视角的 PdfDocumentState）；无文档时为 null。 */
  readonly document: PdfDocumentState | null;
  /** 是否有已加载完成的文档。 */
  readonly isOpen: boolean;
  /** 底层 PDF.js document（只读访问；不要缓存返回值跨 session 使用）。 */
  getPdfDocument(): LoadedPdfDocument | null;
  /** 当前文档源字节（无文档返回 null；复用 open 时缓存的 bytes，不重读盘）。 */
  getBytes(): Promise<Uint8Array | null>;
  /** 当前文档源文件名（无文档返回 null）。 */
  getFileName(): string | null;
  /**
   * 关闭并释放当前文档：取消在途加载、destroy PDF.js document/loadingTask、
   * 清 bytes 缓存与全部页面 / 搜索 / 选择 / 错误 / 密码状态，回到 Welcome 空态。
   */
  dispose(): Promise<void>;
}

export interface ResolveDocumentSourceIdentityInput {
  /** Tauri 原生路径；浏览器 File 为空字符串（不得当身份用）。 */
  filePath: string | null | undefined;
  /** PDF.js document fingerprint；加载完成后可用。 */
  fingerprint?: string | null;
  fileName: string;
  /** fingerprint 也不可得时的临时兜底 id（调用方用 load generation 派生）。 */
  fallbackTempId: string;
}

/**
 * 解析文档来源身份。优先级：非空 path → fingerprint → 临时 id。
 * 浏览器 File 的空 path 永远不会成为 sourceId（ISS-RDR-04 根因修复）。
 */
export function resolveDocumentSourceIdentity(
  input: ResolveDocumentSourceIdentityInput,
): DocumentSourceIdentity {
  const filePath = input.filePath && input.filePath.length > 0 ? input.filePath : null;
  const fingerprint = input.fingerprint && input.fingerprint.length > 0 ? input.fingerprint : null;

  if (filePath) {
    return {
      sourceId: `path:${filePath}`,
      kind: "native-path",
      fileName: input.fileName,
      filePath,
      fingerprint,
    };
  }
  if (fingerprint) {
    return {
      sourceId: `fingerprint:${fingerprint}`,
      kind: "browser-file",
      fileName: input.fileName,
      filePath: null,
      fingerprint,
    };
  }
  return {
    sourceId: `temp:${input.fallbackTempId}`,
    kind: "temporary",
    fileName: input.fileName,
    filePath: null,
    fingerprint: null,
  };
}
