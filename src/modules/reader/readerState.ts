import type { ReaderLoadedMetadata } from "../../shared/pdf/reader";
import type {
  PageRotation,
  PdfDocumentState,
  PdfPageViewport,
  PdfViewMode,
  ReaderPoint,
  ReaderSession,
  TextLayerStatus,
} from "../../shared/pdf/types";
import { summarizePageTextLayerStates, type PageTextLayerState } from "../../shared/pdf/text";
import type { ReaderVisit } from "./readingPositions";
import { clampZoom } from "./viewMode";
import { calculateReaderRenderRange, type ReaderRenderRange } from "./virtualization";

export type ReaderStatus = "idle" | "loading" | "ready" | "error";

export interface ReaderState {
  status: ReaderStatus;
  document: PdfDocumentState | null;
  /** 随阅读区变化的适宽倍率，不覆盖文档中可恢复的手动倍率。 */
  fitWidthZoom?: number;
  /** 打开时完整显示首页或手动适合整页。只在布局落定后消费一次。 */
  fitPagePending?: boolean;
  /**
   * ISS-RDR-04：当前 load generation（单调递增，随每次 open/submitPassword/close 递增）。
   * DocumentSession 合同字段——旧 generation 的加载回调必须被丢弃（useReaderController
   * 的 stale-request 守卫）；也用于派生 source identity 的临时兜底 id。
   * 测试 fixture 可省略（默认视为 0）。
   */
  loadGeneration?: number;
  /**
   * ISS-RDR-04：loading/error 期间的文件名（来自 reader/loadStarted payload）。
   * 单文档标题条在文档未就绪时用它显示「正在打开 / 打开失败」的文件名；
   * loadSucceeded / sessionClosed 清空。测试 fixture 可省略（视为 undefined）。
   */
  loadingFileName?: string;
  /**
   * ISS-RDR-05：loading 期间的阶段（loading UI 消费）。
   * "reading" = 读取源字节（File.arrayBuffer / Tauri read_pdf_file_from_path）；
   * "parsing" = PDF.js 解析。loadStarted 起点默认 "reading"（native bytes 已就绪时
   * 直接 "parsing"），controller 在进入 PDF.js 加载前 dispatch setLoadingStage；
   * loadSucceeded / loadFailed / sessionClosed 清空。测试 fixture 可省略。
   */
  loadingStage?: "reading" | "parsing";
  /**
   * ISS-RDR-02：逐页 viewport registry。加载成功先以首页 bootstrap（1 个元素），
   * controller 随后经 reader/setPageViewports 补全为全卷数组（长度 = pageCount，
   * 每页真实尺寸 / 自身 /Rotate）；ReaderCanvas / AppShell overlay 按 pageIndex 查。
   */
  pageViewports: PdfPageViewport[];
  /**
   * ISS-RDR-03：逐页文字层状态（长度 = pageCount，按 pageIndex 索引）。
   * 加载成功先以首页探针 bootstrap（页 0 = metadata.textLayerStatus，其余
   * unknown=未探测），controller 随后逐页探测经 reader/setPageTextLayer 补全；
   * document.textLayerStatus 由全卷聚合（summarizePageTextLayerStates）回写——
   * 不再用第一页代表全卷。测试 fixture 可省略（组件按文档级值兜底 = 旧行为）。
   */
  pageTextLayers?: PageTextLayerState[];
  renderRange: ReaderRenderRange;
  /** 按访问次序保存实际离开的页面和纸面位置，最多 50 项。 */
  history?: ReaderVisit[];
  /** 返回之后可按原顺序前进。只有主动跳转才开启新的历史分支。 */
  forwardHistory?: ReaderVisit[];
  /** 只在历史回读或恢复会话时生成，普通滚动不反复触发。 */
  positionRequest?: ReaderVisit;
  errorMessage?: string;
  /**
   * ISS-NEW-M M5：加密 PDF 打开时进入「等待密码」中间态。
   * `reason` 对齐 PDF.js PasswordResponses：1 = NEED_PASSWORD（未提供密码），
   * 2 = INCORRECT_PASSWORD（密码错误）。UI 据此渲染密码输入框与提示；未进入该态时为 undefined。
   * status 保持 loading，仅当 passwordChallenge 存在时 UI 优先渲染密码输入而非错误卡片。
   */
  passwordChallenge?: { reason: number };
  defaults: {
    zoom: number;
    viewMode: PdfViewMode;
    fitPageOnOpen?: boolean;
  };
}

export type ReaderAction =
  | { type: "reader/loadStarted"; payload: { fileName: string; loadGeneration?: number; stage?: "reading" | "parsing" } }
  | { type: "reader/loadSucceeded"; payload: { documentId: string; metadata: ReaderLoadedMetadata } }
  | { type: "reader/loadFailed"; payload: { errorMessage: string } }
  | { type: "reader/setLoadingStage"; payload: { stage: "reading" | "parsing" } }
  | { type: "reader/setDefaults"; payload: { zoom?: number; viewMode?: PdfViewMode; fitPageOnOpen?: boolean } }
  | { type: "reader/passwordPrompt"; payload: { reason: number } }
  | { type: "reader/passwordCancel" }
  | { type: "reader/sessionClosed" }
  | { type: "reader/setCurrentPage"; payload: { currentPage: number; skipHistoryPush?: boolean; from?: ReaderPoint; target?: ReaderVisit; withinPage?: boolean } }
  | { type: "reader/setZoom"; payload: { zoom: number } | { delta: number } }
  | { type: "reader/zoomMeasured"; payload: { kind: "fit-page" | "fit-width"; zoom: number; generation?: number } }
  | { type: "reader/setViewMode"; payload: { viewMode: PdfViewMode; fitPage?: boolean } }
  | { type: "reader/setRotation"; payload: { rotation: PageRotation } }
  | { type: "reader/rotate"; payload: { direction: "clockwise" | "counter-clockwise" } }
  | { type: "reader/applySession"; payload: { session: ReaderSession } }
  | { type: "reader/setTextLayerStatus"; payload: { textLayerStatus: TextLayerStatus } }
  | { type: "reader/setPageTextLayer"; payload: { pageIndex: number; status: TextLayerStatus; charCount?: number; errorMessage?: string } }
  | { type: "reader/setPageViewports"; payload: { viewports: PdfPageViewport[] } }
  | { type: "reader/goBack"; from?: ReaderPoint }
  | { type: "reader/goForward"; from?: ReaderPoint }
  | { type: "reader/clearHistory" };

export interface ReaderStateDefaults {
  defaultZoom?: number;
  fitPageOnOpen?: boolean;
  defaultViewMode?: PdfViewMode;
}

const HISTORY_LIMIT = 50;

export function createInitialReaderState({
  defaultZoom = 1,
  fitPageOnOpen = false,
  defaultViewMode = "continuous",
}: ReaderStateDefaults = {}): ReaderState {
  return {
    status: "idle",
    document: null,
    loadGeneration: 0,
    loadingFileName: undefined,
    loadingStage: undefined,
    pageViewports: [],
    renderRange: calculateReaderRenderRange({
      pageCount: 0,
      currentPage: 1,
      viewMode: defaultViewMode,
    }),
    history: [],
    defaults: {
      zoom: defaultZoom,
      fitPageOnOpen,
      viewMode: defaultViewMode,
    },
  };
}

function clampPage(currentPage: number, pageCount: number) {
  return Math.min(Math.max(Math.trunc(currentPage), 1), Math.max(pageCount, 1));
}

/** 工具栏、状态栏和下一次手动步进共享画布的实际倍率。 */
export function displayedZoom(state: ReaderState): number {
  const doc = state.document;
  if (!doc) return state.defaults.zoom;
  return doc.viewMode === "fit-width" ? state.fitWidthZoom ?? doc.zoom : doc.zoom;
}

function rotateBy(currentRotation: PageRotation, direction: "clockwise" | "counter-clockwise"): PageRotation {
  const step = direction === "clockwise" ? 90 : -90;
  const next = ((currentRotation + step) % 360 + 360) % 360;
  return next as PageRotation;
}

function updateRenderRange(document: PdfDocumentState | null): ReaderRenderRange {
  return calculateReaderRenderRange({
    pageCount: document?.pageCount ?? 0,
    currentPage: document?.currentPage ?? 1,
    viewMode: document?.viewMode ?? "continuous",
  });
}

export function readerReducer(state: ReaderState, action: ReaderAction): ReaderState {
  switch (action.type) {
    case "reader/loadStarted":
      return {
        ...state,
        fitWidthZoom: undefined,
        fitPagePending: false,
        status: "loading",
        errorMessage: undefined,
        passwordChallenge: undefined,
        document: null,
        loadGeneration: action.payload.loadGeneration ?? state.loadGeneration,
        loadingFileName: action.payload.fileName,
        loadingStage: action.payload.stage ?? "reading",
        pageViewports: [],
        pageTextLayers: [],
        renderRange: calculateReaderRenderRange({
          pageCount: 0,
          currentPage: 1,
          viewMode: state.defaults.viewMode,
        }),
      };
    case "reader/loadSucceeded": {
      const { documentId, metadata } = action.payload;
      const document: PdfDocumentState = {
        documentId,
        path: metadata.filePath ?? "",
        name: metadata.fileName,
        fingerprint: metadata.fingerprint,
        pageCount: metadata.pageCount,
        currentPage: 1,
        zoom: state.defaults.zoom,
        viewMode: state.defaults.viewMode,
        rotation: 0,
        dirty: false,
        textLayerStatus: metadata.textLayerStatus,
        ocrStatus: metadata.textLayerStatus === "missing" ? "needed" : "not-needed",
      };

      // ISS-NEW-D 前往浏览历史栈（DEC-171）：新文档加载清空历史栈，避免跨文档串台。
      // pageViewports 先以首页 bootstrap；全卷逐页 registry 由 controller 异步补全
      // （reader/setPageViewports，ISS-RDR-02）。pageTextLayers 同模式（ISS-RDR-03）：
      // 页 0 用首页探针值，其余 unknown=未探测，controller 逐页探测补全并聚合回写。
      return {
        ...state,
        status: "ready",
        document,
        fitPagePending: !!state.defaults.fitPageOnOpen && (document.viewMode === "single" || document.viewMode === "continuous"),
        loadingFileName: undefined,
        loadingStage: undefined,
        pageViewports: [metadata.initialViewport],
        pageTextLayers: Array.from({ length: metadata.pageCount }, (_, pageIndex) =>
          pageIndex === 0 ? { status: metadata.textLayerStatus } : { status: "unknown" as const },
        ),
        renderRange: updateRenderRange(document),
        history: [],
        forwardHistory: [],
        positionRequest: undefined,
        errorMessage: undefined,
        passwordChallenge: undefined,
      };
    }
    case "reader/loadFailed":
      return {
        ...state,
        status: "error",
        document: null,
        loadingStage: undefined,
        pageViewports: [],
        pageTextLayers: [],
        renderRange: calculateReaderRenderRange({
          pageCount: 0,
          currentPage: 1,
          viewMode: state.defaults.viewMode,
        }),
        errorMessage: action.payload.errorMessage,
        passwordChallenge: undefined,
      };
    case "reader/setLoadingStage":
      // ISS-RDR-05：仅在 loading 期间有意义；其它状态（ready/error/idle）忽略。
      if (state.status !== "loading") {
        return state;
      }
      return { ...state, loadingStage: action.payload.stage };
    case "reader/setDefaults":
      // ISS-RDR-05：设置 hydrate / 面板改动后的默认 zoom / viewMode 同步。
      // 只影响后续 loadSucceeded 的新文档与空态 renderRange，不改当前文档的值。
      return {
        ...state,
        defaults: {
          zoom: action.payload.zoom ?? state.defaults.zoom,
          fitPageOnOpen: action.payload.fitPageOnOpen ?? state.defaults.fitPageOnOpen,
          viewMode: action.payload.viewMode ?? state.defaults.viewMode,
        },
        renderRange: state.document
          ? state.renderRange
          : calculateReaderRenderRange({
              pageCount: 0,
              currentPage: 1,
              viewMode: action.payload.viewMode ?? state.defaults.viewMode,
            }),
      };
    case "reader/passwordPrompt":
      // 加密 PDF：保留 status=loading 语义（文档仍在尝试打开），UI 据此渲染密码输入。
      return {
        ...state,
        passwordChallenge: { reason: action.payload.reason },
        errorMessage: undefined,
      };
    case "reader/passwordCancel":
      // 用户放弃输入密码：回到 error 态，提示需要密码。
      return {
        ...state,
        status: "error",
        passwordChallenge: undefined,
        document: null,
        loadingStage: undefined,
        pageViewports: [],
        pageTextLayers: [],
        errorMessage: "已取消密码输入，无法打开加密 PDF。",
      };
    case "reader/sessionClosed":
      // ISS-RDR-04：用户显式关闭当前文档（DocumentSession.dispose）。
      // controller 在 dispatch 前已解除引用并开始销毁，下一次解析须等待销毁完成。
      // 这里把全部会话状态回到初始（保留 defaults 与单调递增的 loadGeneration），
      // UI 回 Welcome 空态。bytes/搜索/选择/页码/历史/错误/密码 challenge 全部清空。
      return {
        ...state,
        status: "idle",
        document: null,
        fitWidthZoom: undefined,
        fitPagePending: false,
        loadingFileName: undefined,
        loadingStage: undefined,
        pageViewports: [],
        pageTextLayers: [],
        renderRange: calculateReaderRenderRange({
          pageCount: 0,
          currentPage: 1,
          viewMode: state.defaults.viewMode,
        }),
        history: [],
        forwardHistory: [],
        positionRequest: undefined,
        errorMessage: undefined,
        passwordChallenge: undefined,
      };
    case "reader/setCurrentPage": {
      if (!state.document) {
        return state;
      }

      const newPage = clampPage(action.payload.currentPage, state.document.pageCount);
      if (newPage === state.document.currentPage && !action.payload.target?.point) {
        if (!action.payload.withinPage || !action.payload.from) return state;
        const visit = { page: newPage, point: action.payload.from, withinPage: true };
        return { ...state, history: [visit, ...(state.history ?? [])].slice(0, HISTORY_LIMIT), forwardHistory: [] };
      }

      const oldPage = state.document.currentPage;
      const document = { ...state.document, currentPage: newPage };

      // ISS-NEW-D 前往浏览历史栈（DEC-171）：跳页前把旧页 push 到 history 顶部。
      // goToHistory 等「直接跳到历史项」场景传 skipHistoryPush=true，避免循环。
      const newHistory = action.payload.skipHistoryPush
        ? (state.history ?? [])
        : [{ page: oldPage, point: action.payload.from, ...(newPage === oldPage && { withinPage: true }) },
            ...(state.history ?? [])].slice(0, HISTORY_LIMIT);

      return {
        ...state, document, history: newHistory,
        positionRequest: action.payload.target,
        forwardHistory: action.payload.skipHistoryPush ? state.forwardHistory : [],
        renderRange: updateRenderRange(document),
      };
    }
    case "reader/zoomMeasured": {
      const { generation, kind, zoom } = action.payload;
      if (!state.document || generation !== state.loadGeneration || !Number.isFinite(zoom) || zoom <= 0) return state;
      if (kind === "fit-width") {
        if (state.document.viewMode !== "fit-width" || state.fitWidthZoom === zoom) return state;
        return { ...state, fitWidthZoom: zoom };
      }
      if (!state.fitPagePending || !["single", "continuous"].includes(state.document.viewMode)) return state;
      return { ...state, document: { ...state.document, zoom: clampZoom(zoom) }, fitPagePending: false };
    }
    case "reader/setZoom": {
      if (!state.document) {
        return state;
      }

      const zoom = "delta" in action.payload ? displayedZoom(state) + action.payload.delta : action.payload.zoom;
      const document: PdfDocumentState = {
        ...state.document,
        zoom: clampZoom(zoom),
        // 适宽使用连续滚动。显式缩放应保留滚动方式，并退出自动适宽。
        viewMode: state.document.viewMode === "fit-width" ? "continuous" : state.document.viewMode,
      };

      return { ...state, document, fitWidthZoom: undefined, fitPagePending: false, renderRange: updateRenderRange(document) };
    }
    case "reader/setViewMode": {
      if (!state.document) {
        return state;
      }

      const document = {
        ...state.document,
        viewMode: action.payload.viewMode,
      };

      return {
        ...state, document, renderRange: updateRenderRange(document),
        fitWidthZoom: document.viewMode === "fit-width" ? state.fitWidthZoom : undefined,
        fitPagePending: document.viewMode === "single" && action.payload.fitPage === true,
      };
    }
    case "reader/setRotation": {
      if (!state.document) {
        return state;
      }

      return {
        ...state,
        document: { ...state.document, rotation: action.payload.rotation },
      };
    }
    case "reader/rotate": {
      if (!state.document) {
        return state;
      }

      return {
        ...state,
        document: { ...state.document, rotation: rotateBy(state.document.rotation, action.payload.direction) },
      };
    }
    case "reader/applySession": {
      if (!state.document) {
        return state;
      }
      const { session } = action.payload;
      // 仅当 fingerprint 匹配才应用，防止跨文档串台
      if (state.document.fingerprint && state.document.fingerprint !== session.fingerprint) {
        return state;
      }

      const document = {
        ...state.document,
        currentPage: clampPage(session.currentPage, state.document.pageCount),
        zoom: clampZoom(session.zoom),
        viewMode: session.viewMode,
        rotation: session.rotation,
      };

      return {
        ...state, document, renderRange: updateRenderRange(document), fitWidthZoom: undefined, fitPagePending: false,
        positionRequest: session.point && session.currentPage === document.currentPage
          ? { page: document.currentPage, point: session.point }
          : undefined,
      };
    }
    case "reader/setTextLayerStatus": {
      if (!state.document) {
        return state;
      }

      return {
        ...state,
        document: {
          ...state.document,
          textLayerStatus: action.payload.textLayerStatus,
          ocrStatus: action.payload.textLayerStatus === "missing" ? "needed" : state.document.ocrStatus,
        },
      };
    }
    case "reader/setPageTextLayer": {
      // ISS-RDR-03：逐页探测回写——更新单页状态并用全卷聚合刷新文档级
      // textLayerStatus / ocrStatus（partial 精确判定；单页失败不污染整卷）。
      const doc = state.document;
      if (!doc) {
        return state;
      }
      const { pageIndex, status, charCount, errorMessage } = action.payload;
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= doc.pageCount) {
        return state;
      }
      const current = state.pageTextLayers;
      const nextPages: PageTextLayerState[] = current && current.length === doc.pageCount
        ? [...current]
        : Array.from({ length: doc.pageCount }, (_, index) =>
            index === 0 ? { status: doc.textLayerStatus } : { status: "unknown" as const },
          );
      nextPages[pageIndex] = errorMessage
        ? { status, errorMessage }
        : { status, ...(charCount != null ? { charCount } : {}) };
      const aggregate = summarizePageTextLayerStates(nextPages, doc.pageCount);
      return {
        ...state,
        pageTextLayers: nextPages,
        document: {
          ...doc,
          textLayerStatus: aggregate,
          ocrStatus: aggregate === "missing" ? "needed" : doc.ocrStatus,
        },
      };
    }
    case "reader/setPageViewports": {
      // ISS-RDR-02：viewport registry 补全（逐页真实尺寸替换「首页复制全卷」）。
      // 只接受恰好覆盖当前文档页数的完整数组，防陈旧 dispatch 与跨文档串台。
      if (!state.document || action.payload.viewports.length !== state.document.pageCount) {
        return state;
      }
      return { ...state, pageViewports: action.payload.viewports };
    }
    case "reader/goBack":
    case "reader/goForward": {
      if (!state.document) return state;
      const forward = action.type === "reader/goForward";
      const from = (forward ? state.forwardHistory : state.history) ?? [];
      const to = (forward ? state.history : state.forwardHistory) ?? [];
      const current = state.document.currentPage;
      // 视口被动滚到栈顶页或菜单直达该页时，不要求用户再按一次。
      const index = from.findIndex((visit) => visit.page !== current || visit.withinPage);
      if (index < 0) return state;
      const rest = from.slice(index + 1);
      const departed: ReaderVisit = { page: current, point: action.from };
      if (from[index].page === current && action.from) departed.withinPage = true;
      const inverse = [departed, ...to].slice(0, HISTORY_LIMIT);
      const document = { ...state.document, currentPage: clampPage(from[index].page, state.document.pageCount) };
      return {
        ...state, document,
        positionRequest: from[index],
        history: forward ? inverse : rest,
        forwardHistory: forward ? rest : inverse,
        renderRange: updateRenderRange(document),
      };
    }
    case "reader/clearHistory": {
      return { ...state, history: [], forwardHistory: [] };
    }
    default:
      return state;
  }
}
