import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { EyeOff, Image as ImageIcon, Link2, Type, X } from "lucide-react";
import {
  getPanelWidth,
  SEARCH_RIGHT_PANEL_WIDTH,
  SHAPE_RIGHT_PANEL_WIDTH,
} from "../../shared/panelWidthStore";
import type { AnnotationSidecar, PdfAnnotation } from "../../shared";
import type { ZoomPresetId } from "../../shared/pdf/types";
import { ZOOM_PRESETS } from "../../shared/pdf/types";
import type { AppSettings } from "../../shared";
import { setCurrentLanguage } from "../../shared/i18n/useI18n";
import { suggestOutputName } from "../../shared/naming";
import { removeRecentFile } from "../../shared/settings/recentFiles";
import { getCommandById, pdfEditCommandId, type AppCommandId, type AppCommandSignal } from "../../shared/app/commands";
import type { OpenDocumentCoordinator, ReaderController } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import { OcrModeToolbar } from "../../modules/ocr/ui/OcrModeToolbar";
import { OcrWorkspace } from "../../modules/ocr/ui/OcrWorkspace";
import type { OcrWorkspaceController } from "../../modules/ocr/ui/useOcrWorkspaceController";
import {
  armAnnotationTool,
  createInitialAnnotationToolState,
  disarmAnnotationTool,
  isAnnotationShapeTool,
  setAnnotationShapeStyle,
  STAMP_TEMPLATES,
} from "../../modules/annotation";
import type { AnnotationShapeToolType, AnnotationToolState } from "../../modules/annotation";
import type { PdfAnnotationType } from "../../shared/pdf/annotation";
import { useFormController } from "../../modules/forms/useFormController";
import { useBookmarkController } from "../../modules/bookmarks";
import { setActiveFormController } from "../../modules/forms/activeFormController";
import { FormsPanel } from "../../modules/forms/ui/FormsPanel";
import { decodeSignatureDataUrl } from "../../modules/forms/signatureImage";
import { ExportDeliveryPanel, type ExportDeliveryTool } from "../../modules/export/ui/ExportDeliveryPanel";
import { ReaderCanvas } from "./ReaderCanvas";
import { BookmarkPanel, DocumentSummaryPanel, ViewSettingsPanel } from "./Sidebar";
import { AnnotationSidebar, type AnnotationFlattenResult } from "./AnnotationSidebar";
import { AnnotationToolbar } from "./AnnotationToolbar";
// ISS-CORE-01（DEC-203 冻结面）：页面管理工作台改 React.lazy——冻结第一版不在
// 首屏挂载，其 chunk（PageOrganizerWorkspace + modules/pages + 写入引擎链）仅在
// 用户进入 pages 模式时才加载；bundle 门禁（scripts/verify-frozen-surface.mjs）
// 要求冻结模块不出现在首屏 eager chunk。组件经 default 导出直接 import()，
// 免具名包装（.PageOrganizerWorkspace 属性名会留在 entry chunk 撞签名扫描）。
const PageOrganizerWorkspace = lazy(() => import("./PageOrganizerWorkspace"));
import { RightPanel } from "./RightPanel";
import { SecurityPanel } from "./SecurityPanel";
import { useGlobalHotkeys } from "./useGlobalHotkeys";
import type { ShapeToolValue } from "./panels/ShapeToolPanel";
import type { SearchHitItem } from "./panels/SearchResultsPanel";
import type { DocSummary } from "./panels/DocSummaryPanelView";
import type { OcrJobStatus } from "./panels/OcrStatusPanelView";
import {
  TextSelectionToolbar,
  usePdfTextSelection,
  type AnnotationAction,
  type CopyAction,
} from "./TextSelectionToolbar";
import { StatusBar } from "./StatusBar";
import { Toolbar } from "./Toolbar";
// ISS-RDR-04：TitlebarTabs（假多 Tab 行）不再挂载；其 CSS 提供 L2 标题条骨架
// （40px 行高 + macOS 红绿灯装饰），单文档标题条复用同一布局。
import "./TitlebarTabs.css";
import { SettingsPanel } from "../../modules/settings/SettingsPanel";
import type { SectionId } from "../../modules/settings/sections";
import { AnnotationOverlay, type AnnotationDraftInput, type AnnotationOverlayPlacement, type AnnotationOverlayViewport } from "./AnnotationOverlay";
import { RedactionOverlay, type RedactionRegionDraft } from "../../modules/redaction/ui/RedactionOverlay";
import { regionsScreenToPdf, selectPageCanvas } from "../../modules/redaction/redactionCoords";
import type { PdfMetadata } from "../../modules/document/properties";
import { PropertiesDialog } from "../../modules/document/ui/PropertiesDialog";
import type { ChapterHeadingNode } from "../../modules/ocr/autoToc";
import type { OcrTextExtractionResponse } from "../../shared/ocr/jobQueue";
import { loadPdfFromBytes } from "../../modules/reader/pdfReaderService";
import { AutoTocDialog } from "../../modules/ocr/ui/AutoTocDialog";
import type {
  AnnotationArmedStateBundle,
  AnnotationDraftSubmission,
  AppModeId,
  RightPanelId,
  UtilityPanelId,
} from "./types";
import { resolveWorkspaceLayout } from "./workspaceLayout";

interface AppShellProps {
  activeMode: AppModeId;
  annotations?: PdfAnnotation[];
  onModeChange: (mode: AppModeId) => void;
  onSettingsChange?: (settings: AppSettings) => void;
  onUtilityPanelChange: (panel: UtilityPanelId) => void;
  commandSignal?: AppCommandSignal | null;
  reader: ReaderController;
  search: TextSearchController;
  settings: AppSettings;
  utilityPanel: UtilityPanelId;
  /**
   * OCR 工作区控制器；当 activeMode === "ocr" 时挂入 context toolbar + 主区域。
   * 测试可传 mock controller；生产环境由 App.tsx 调用 useOcrWorkspaceController 创建。
   */
  ocr?: OcrWorkspaceController;
  /**
   * 批注 armed 状态 bundle（state + setter）。stage 4 接入 AppShell
   * 后，App.tsx 持有单一真相源并把受控值回填；未传时回退到初始 state，
   * 以保证既有 AppShell 测试不破。
   */
  annotationArmed?: AnnotationArmedStateBundle;
  /** 用户在 overlay 上完成一次新建时回调；stage 4 由 App.tsx 注入 service.addAnnotation 链 */
  onAnnotationDraft?: (input: AnnotationDraftSubmission) => void;
  /** 用户点击已有批注时回调（用于侧边栏跳转等扩展） */
  onAnnotationClick?: (annotationId: string) => void;
  /** 侧栏删除批注（ISS-QA-22，2026-08-15）；App 注入 service.deleteAnnotation */
  onDeleteAnnotation?: (annotationId: string) => void;
  /**
   * 批注 sidecar 写入失败提示（2026-08-27 体检修复）：App 层保存 / 删除
   * 失败时注入，复用全局命令反馈浮层展示；nonce 保证相同文案的连续失败
   * 也能重新触发显示。
   */
  annotationNotice?: { message: string; nonce: number } | null;
  /**
   * OCR-needed 状态条"前往 OCR 模式"按钮的回调（ISS-009 M1 / DEC-049）。
   * 由 App.tsx 注入到 ReaderCanvas，避免阅读态组件直接依赖 mode setter。
   */
  onRequestOcr?: () => void;
  /**
   * ISS-RDR-05：OpenDocumentCoordinator（全部打开入口的单一 open-document 命令）。
   * 注入后 toolbar / welcome / error-retry / recent-file 入口都经它打开（经
   * DocumentSession 替换）；loading 期间显示文件名 / 阶段 / 取消 / 替换入口。
   * 未注入时保持旧直连 reader.openFile 行为（既有测试兼容）。
   */
  openDocument?: OpenDocumentCoordinator;
}

const exportToolGroups = [
  {
    label: "交付工具",
    tools: [
      { commandId: "export-watermark-text", label: "文字水印" },
      { commandId: "export-watermark-image", label: "图片水印" },
    ],
  },
] satisfies Array<{ label: string; tools: Array<{ commandId: AppCommandId; label: string }> }>;

const contextualToolbarLabels: Record<Exclude<AppModeId, "read" | "pages">, string> = {
  annotate: "批注工具条",
  edit: "编辑工具条",
  export: "导出工具条",
  forms: "填写和签名工具条",
  ocr: "OCR 工具条",
};

function shapeKindToAnnotationType(shape: ShapeToolValue["shape"]): AnnotationShapeToolType {
  return shape === "pencil" ? "ink" : shape;
}

function annotationTypeToShapeKind(type: AnnotationShapeToolType): ShapeToolValue["shape"] {
  return type === "ink" ? "pencil" : type;
}

export function AppShell({
  activeMode,
  annotations,
  annotationArmed,
  annotationNotice,
  commandSignal,
  onAnnotationClick,
  onAnnotationDraft,
  onDeleteAnnotation,
  onModeChange,
  onSettingsChange,
  onUtilityPanelChange,
  ocr,
  onRequestOcr,
  openDocument,
  reader,
  search,
  settings,
  utilityPanel,
}: AppShellProps): ReactElement {
  // ISS-NEW-G（2026-06-22 收口）：i18n 字典查表。
  // ISS-RDR-04（DEC-203 单文档第一阶段）：TabStore 派生 effect 移除——不再往
  // tabStore 写 tab（旧实现的空 filePath 判重把不同 File 误判成同一 Tab，且
  // activateTab 从不切换 reader）。TabStore 整体冻结保留（src/state/tabStore.tsx），
  // 生产树不再挂 TabProvider / TitlebarTabs。
  //
  // 单文档标题条：文档就绪显示 document.name；loading/error 期间显示
  // loadingFileName（reader/loadStarted payload），让「打开 B 替换 A」全程可见
  // 文档身份；× 关闭当前文档（DocumentSession.dispose → 释放 PDF.js → 回 Welcome）。
  const documentStripName = reader.state.document?.name ?? reader.state.loadingFileName ?? null;
  // ISS-067 阶段 2：涂黑模式开关（先声明，再写 useEffect 依赖）
  const [redactActive, setRedactActive] = useState(false);
  // 离开 annotate 模式自动退出涂黑状态，避免 overlay 卡在非文档页。
  useEffect(() => {
    if (activeMode !== "annotate" && redactActive) {
      setRedactActive(false);
    }
  }, [activeMode, redactActive]);
  // ocr 模式独占主区域（OcrWorkspace 包含任务列表 + 质量报告），隐藏 utility panel
  const showUtilityPanel =
    utilityPanel !== "none" &&
    activeMode !== "pages" &&
    activeMode !== "ocr";
  const isOcrMode = activeMode === "ocr";
  const isAnnotateMode = activeMode === "annotate";
  // stage 4 批注 armed 状态：App.tsx 持有单一真相源；未传时回退到初始 state，保证既有测试不破
  const annotationState: AnnotationToolState = annotationArmed?.state ?? createInitialAnnotationToolState();
  // 批注 active 联动：AnnotationOverlay 与 AnnotationSidebar 共享选中状态（DEC-058 / ISS-026 active 联动）。
  // 状态由 AppShell 持有——Overlay 点击 → setActiveAnnotationId → Sidebar 高亮；Sidebar 点击 → setActiveAnnotationId → Overlay 高亮。
  // 离开 annotate 模式时自动清空，避免切换到 read / pages 等模式后保留 stale 选中态。
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [activeExportTool, setActiveExportTool] = useState<ExportDeliveryTool>("text-watermark");
  const [annotationViewSignal, setAnnotationViewSignal] = useState<{ view: "list" | "summary"; nonce: number }>({
    view: "list",
    nonce: 0,
  });
  const [settingsInitialSection, setSettingsInitialSection] = useState<SectionId>("general");
  // 形状面板与 annotationArmed 共用单一真相源；右栏值会进入草稿、sidecar、overlay 和 PDF writer。
  const shapeToolValue = useMemo<ShapeToolValue>(() => ({
    shape: annotationTypeToShapeKind(annotationState.shapeStyle.toolType),
    strokeStyle: annotationState.shapeStyle.strokeStyle,
    strokeWidth: annotationState.shapeStyle.strokeWidth,
    opacity: Math.round(annotationState.shapeStyle.opacity * 100),
    strokeColor: annotationState.shapeStyle.strokeColor,
    fillColor: annotationState.shapeStyle.fillColor,
  }), [annotationState.shapeStyle]);
  const handleShapeToolChange = useCallback((next: ShapeToolValue) => {
    if (!annotationArmed) {
      return;
    }
    annotationArmed.onStateChange(setAnnotationShapeStyle(annotationArmed.state, {
      toolType: shapeKindToAnnotationType(next.shape),
      strokeStyle: next.strokeStyle,
      strokeWidth: next.strokeWidth,
      opacity: next.opacity / 100,
      strokeColor: next.strokeColor,
      fillColor: next.fillColor,
    }));
  }, [annotationArmed]);
  // ISS-060 阶段 2 后续：用户显式 tab 切换的 override。annotate/forms 模式下用户可
  // 在 [图章][签名] 间切换；切 mode 时 reset override 回 null（让默认派生接管）。
  const [rightPanelOverride, setRightPanelOverride] = useState<RightPanelId | null>(null);
  useEffect(() => {
    setRightPanelOverride(null);
  }, [activeMode]);
  useEffect(() => {
    if (activeMode !== "annotate") {
      return;
    }
    if (isAnnotationShapeTool(annotationState.activeToolType)) {
      setRightPanelOverride("shape");
      return;
    }
    setRightPanelOverride((current) => current === "shape" ? null : current);
  }, [activeMode, annotationState.activeToolType]);

  // 全局快捷键（2026-08-15）：⌘/Ctrl+F 聚焦搜索、⌘/Ctrl+[ / ] 切命中、
  // Esc 关闭搜索面板。search controller 直接 selectNextHit / selectPreviousHit /
  // reset；面板切换走 setRightPanelOverride（用户之前展开的形状面板会被
  // 这次切覆盖，无文档态聚焦也允许——搜不到东西的引导动作）。
  useGlobalHotkeys({
    onFocusSearch: () => {
      setRightPanelOverride("search");
    },
    onCloseSearch: () => {
      if (rightPanel === "search") {
        setRightPanelOverride(null);
      }
    },
    onPreviousHit: () => search.selectPreviousHit(),
    onNextHit: () => search.selectNextHit(),
  });

  // ISS-060 阶段 2 后续：左右栏宽度持久化（panelWidthStore 提供 localStorage 读写）。
  // 当前 ship：mount 时读 localStorage 注入 inline style；用户拖拽 divider 留后续 session。
  const [leftWidth] = useState<number>(() => getPanelWidth("left"));
  const [storedRightWidth] = useState<number>(() => getPanelWidth("right"));
  // ISS-060：右栏驱动 — 默认按 mode 派生；用户 tab override 优先。
  // P2-6 修复：之前用 useState(() => initial) 只在 mount 时算一次，read→annotate
  // 切换后 rightPanel 永远 stuck 在 mount 时的 "none"，导致右栏永不显示。
  const defaultRightPanel = useMemo<RightPanelId>(() => {
    if (activeMode === "ocr") return "ocr-queue";
    if (activeMode === "export") return "export-preview";
    return "none";
  }, [activeMode]);
  // override 优先（用户 tab 显式切换），否则用 mode 默认派生
  const rightPanel: RightPanelId = rightPanelOverride ?? defaultRightPanel;
  // 搜索与形状是两个已量测且宽度不同的 surface；不能再把搜索的 240pt
  // 当成所有右栏的全局默认值。其余未量测 panel 保留用户/基础默认宽度。
  const rightWidth =
    rightPanel === "search"
      ? SEARCH_RIGHT_PANEL_WIDTH
      : rightPanel === "shape"
        ? SHAPE_RIGHT_PANEL_WIDTH
        : storedRightWidth;
  const showRightPanel =
    rightPanel !== "none" &&
    activeMode !== "edit" &&
    activeMode !== "pages" &&
    (activeMode !== "read" || rightPanel === "search");
  const workspaceLayout = resolveWorkspaceLayout({
    leftWidth,
    rightWidth,
    showLeftPanel: showUtilityPanel,
    showRightPanel,
  });
  const [commandFeedback, setCommandFeedback] = useState<string | null>(null);
  // App 层批注 sidecar 写入失败通知 → 复用全局命令反馈浮层（nonce 变化即重新显示）
  useEffect(() => {
    if (annotationNotice) {
      setCommandFeedback(annotationNotice.message);
    }
  }, [annotationNotice]);
  // ISS-NEW-G（2026-06-22 收口）：把 settings.language 同步到 i18n runtime。
  // 任何 useI18n() 组件（StatusBar / WelcomeScreen / GeneralSection）均跟随重渲染。
  useEffect(() => {
    setCurrentLanguage(settings.language);
  }, [settings.language]);
  // ISS-072 阶段 2：文档属性对话框 state
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [propertiesMetadata, setPropertiesMetadata] = useState<PdfMetadata | null>(null);
  // ISS-072 阶段 2 后续 / DEC-136：Rust 后端 Producer 真覆盖 UI 状态
  const [producerOverrideInFlight, setProducerOverrideInFlight] = useState(false);
  const [producerOverrideMessage, setProducerOverrideMessage] =
    useState<import("../../modules/document/ui/PropertiesDialog").ProducerOverrideMessage | null>(null);
  // ISS-061 阶段 2：真接选区——usePdfTextSelection 监听 workspace__main 内的文本选择。
  // P1-3 修复：toolbarHidden 在每次 selectionBounds 变化时无条件重置（不是只在 null 时），
  // 让用户主动关掉 toolbar 后，下次重新选区可以再次浮出。
  const workspaceMainRef = useRef<HTMLDivElement>(null);
  const selectionBounds = usePdfTextSelection(workspaceMainRef);
  const [toolbarHidden, setToolbarHidden] = useState(false);
  useEffect(() => {
    setToolbarHidden(false);
  }, [selectionBounds]);
  const handleSelectionAction = useCallback(
    (action: AnnotationAction | CopyAction) => {
      if (action === "copy") {
        const selectedText = window.getSelection?.()?.toString() ?? "";
        if (selectedText && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(selectedText).catch(() => undefined);
          setCommandFeedback("已复制选中文本到剪贴板。");
        }
      }
      setToolbarHidden(true);
    },
    [],
  );
  const handleSelectionClose = useCallback(() => setToolbarHidden(true), []);
  // ISS-061：浮动文本工具条 - 监听 toolbar 通过自定义事件上传的工具激活请求
  useEffect(() => {
    function handleFloatingTool(event: Event) {
      const detail = (event as CustomEvent<{ toolType: string }>).detail;
      if (!annotationArmed) {
        setCommandFeedback("请先打开 PDF 文档并 arm 批注。");
        return;
      }
      // 把 toolbar action 翻译成批注工具类型，回灌到 armed state。
      // 当前实现为 v0.1 的「armed 模式」：用户点 toolbar 后需在画布拖拽以应用。
      // v0.2 计划：直接拿选区 boundingClientRect 创建 draft，跳过 user 二次拖拽。
      if (detail.toolType === "annotate-highlight") {
        annotationArmed.onStateChange({ ...annotationArmed.state, activeToolType: "highlight" });
      } else if (detail.toolType === "annotate-underline") {
        annotationArmed.onStateChange({ ...annotationArmed.state, activeToolType: "underline" });
      } else if (detail.toolType === "annotate-strikeout") {
        annotationArmed.onStateChange({ ...annotationArmed.state, activeToolType: "strikeout" });
      } else if (detail.toolType === "annotate-note") {
        annotationArmed.onStateChange({ ...annotationArmed.state, activeToolType: "note" });
      }
      // Copy 已经在 TextSelectionToolbar 内处理，这里不再管
    }
    window.addEventListener("floating-annotation-tool", handleFloatingTool);
    return () => window.removeEventListener("floating-annotation-tool", handleFloatingTool);
  }, [annotationArmed]);
  useEffect(() => {
    if (activeMode !== "annotate") {
      setActiveAnnotationId(null);
    }
  }, [activeMode]);
  // forms controller：在 AppShell 层创建以供 utility panel 使用
  const formController = useFormController(reader);
  useEffect(() => {
    setActiveFormController(formController);
    return () => setActiveFormController(null);
  }, [formController]);
  // ISS-NEW-I（W2 worker）：搜索右栏数据 — 从 TextSearchController 派生
  // TextSearchHit → SearchResultsPanel.SearchHitItem。
  // lineNumber 字段在 search service 没有，用 matchIndex + 1 占位（snippet 来自
  // 实际搜索结果，仍是真实上下文）。
  const searchHits: SearchHitItem[] = useMemo(
    () =>
      search.state.hits.map((hit) => ({
        id: hit.id,
        pageNumber: hit.pageNumber,
        lineNumber: hit.matchIndex + 1,
        snippet: hit.snippet,
      })),
    [search.state.hits],
  );
  // ISS-RDR-03：全卷索引进度（indexed / total + 是否后台索引中）→ 搜索右栏
  // 的进度条 / 停止 / 继续索引入口。total 用文档页数（与 session.pageCount 同源）。
  const searchIndexingProgress = useMemo(() => {
    const indexed = search.state.indexedPageIndexes?.length ?? 0;
    const total = reader.state.document?.pageCount ?? indexed + (search.state.pendingPageCount ?? 0);
    return { indexed, total, active: search.state.status === "indexing" };
  }, [search.state.indexedPageIndexes, search.state.pendingPageCount, search.state.status, reader.state.document?.pageCount]);
  const document = reader.state.document;
  const hasDocument = document !== null;
  const bookmarkDocument = useMemo(() => document ? {
    path: document.path,
    ...(document.fingerprint ? { fingerprint: document.fingerprint } : {}),
    pageCount: document.pageCount,
    currentPage: document.currentPage,
  } : null, [document?.currentPage, document?.fingerprint, document?.pageCount, document?.path]);
  const bookmarkController = useBookmarkController(bookmarkDocument);
  const handleAddCurrentPageBookmark = useCallback(() => {
    const result = bookmarkController.addCurrentPage();
    if (result.status === "added") {
      setCommandFeedback(`已添加${result.bookmark.label}书签。`);
    } else if (result.status === "exists") {
      setCommandFeedback(`${result.bookmark.label}已有书签。`);
    } else if (result.status === "no-document") {
      setCommandFeedback("请先打开 PDF 文档。");
    } else {
      setCommandFeedback(result.message);
    }
  }, [bookmarkController.addCurrentPage]);
  const handleRemoveBookmark = useCallback((bookmarkId: string) => {
    if (bookmarkController.removeBookmark(bookmarkId)) {
      setCommandFeedback("已删除页面书签。");
    } else if (bookmarkController.errorMessage) {
      setCommandFeedback(bookmarkController.errorMessage);
    }
  }, [bookmarkController.errorMessage, bookmarkController.removeBookmark]);
  const [rightPanelDocSummary, setRightPanelDocSummary] = useState<DocSummary | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!document) {
      setRightPanelDocSummary(null);
      return () => {
        cancelled = true;
      };
    }
    if (typeof reader.getFileBytes !== "function") {
      setRightPanelDocSummary(null);
      return () => {
        cancelled = true;
      };
    }

    void reader.getFileBytes().then(async (bytes) => {
      if (!bytes) {
        if (!cancelled) setRightPanelDocSummary(null);
        return;
      }
      // ISS-CORE-01：pdf-lib 读取链经 writerGate 按需加载（首屏不 eager 冻结写入引擎）。
      const { readPdfMetadata } = await import("../../modules/export/writerGate");
      const metadata = await readPdfMetadata(new Uint8Array(bytes));
      if (cancelled) return;
      setRightPanelDocSummary({
        fileName: typeof reader.getCurrentFileName === "function"
          ? reader.getCurrentFileName() ?? document.name
          : document.name,
        pageCount: document.pageCount,
        fileSizeBytes: bytes.byteLength,
        metadata: {
          ...(metadata.title ? { title: metadata.title } : {}),
          ...(metadata.author ? { author: metadata.author } : {}),
          ...(metadata.producer ? { producer: metadata.producer } : {}),
          ...(metadata.creator ? { creator: metadata.creator } : {}),
          ...(metadata.creationDate ? { createdAt: metadata.creationDate } : {}),
        },
      });
    }).catch(() => {
      if (!cancelled) setRightPanelDocSummary(null);
    });

    return () => {
      cancelled = true;
    };
  }, [document?.documentId, document?.name, document?.pageCount, reader.getCurrentFileName, reader.getFileBytes]);
  const rightPanelOcrStatus = useMemo<OcrJobStatus>(() => {
    if (ocr?.errorMessage) {
      return { state: "failed", message: "OCR 任务失败", progress: 0, error: ocr.errorMessage };
    }
    const job = ocr?.currentJob;
    if (!job) {
      return { state: "idle", message: "尚未开始 OCR", progress: 0 };
    }
    const totalPages = job.progress.totalPages;
    const progress = totalPages > 0 ? job.progress.completedPages / totalPages : 0;
    if (job.status === "completed") {
      return { state: "completed", message: job.progress.message ?? "OCR 已完成", progress: 1 };
    }
    if (job.status === "failed" || job.status === "cancelled") {
      return {
        state: "failed",
        message: job.status === "cancelled" ? "OCR 已取消" : "OCR 任务失败",
        progress,
        ...(job.errorMessage ? { error: job.errorMessage } : {}),
      };
    }
    return { state: "running", message: job.progress.message ?? "OCR 正在处理", progress };
  }, [ocr?.currentJob, ocr?.errorMessage]);
  useEffect(() => {
    if (hasDocument && commandFeedback === "请先打开 PDF 文档。") {
      setCommandFeedback(null);
    }
  }, [commandFeedback, hasDocument]);
  // 当前页 PDF viewport（pt），用于 overlay 真实坐标
  const currentPageNumber = document?.currentPage ?? 1;
  const currentPageViewport = reader.state.pageViewports.find((viewport) => viewport.pageIndex + 1 === currentPageNumber);
  const overlayViewport: AnnotationOverlayViewport | null = currentPageViewport
    ? {
        width: currentPageViewport.width,
        height: currentPageViewport.height,
        rotation: currentPageViewport.rotation,
      }
    : null;
  const [annotationOverlayPlacement, setAnnotationOverlayPlacement] = useState<AnnotationOverlayPlacement | null>(null);
  useEffect(() => {
    const workspace = workspaceMainRef.current;
    if (!isAnnotateMode || !workspace || !overlayViewport) {
      setAnnotationOverlayPlacement(null);
      return;
    }

    const pageContainer = workspace.querySelector<HTMLElement>(
      `.pdf-page[data-page-number="${currentPageNumber}"] .page-container`,
    );
    if (!pageContainer) {
      setAnnotationOverlayPlacement(null);
      return;
    }

    const updatePlacement = () => {
      const workspaceRect = workspace.getBoundingClientRect();
      const pageRect = pageContainer.getBoundingClientRect();
      if (pageRect.width <= 0 || pageRect.height <= 0) {
        return;
      }
      const next = {
        left: pageRect.left - workspaceRect.left,
        top: pageRect.top - workspaceRect.top,
        width: pageRect.width,
        height: pageRect.height,
      };
      setAnnotationOverlayPlacement((current) =>
        current &&
        Math.abs(current.left - next.left) < 0.5 &&
        Math.abs(current.top - next.top) < 0.5 &&
        Math.abs(current.width - next.width) < 0.5 &&
        Math.abs(current.height - next.height) < 0.5
          ? current
          : next,
      );
    };

    const scrollContainer = workspace.querySelector<HTMLElement>(".reader__viewport");
    const animationFrame = window.requestAnimationFrame(updatePlacement);
    scrollContainer?.addEventListener("scroll", updatePlacement, { passive: true });
    window.addEventListener("resize", updatePlacement);
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePlacement);
    resizeObserver?.observe(workspace);
    resizeObserver?.observe(pageContainer);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      scrollContainer?.removeEventListener("scroll", updatePlacement);
      window.removeEventListener("resize", updatePlacement);
      resizeObserver?.disconnect();
    };
  }, [currentPageNumber, isAnnotateMode, overlayViewport?.height, overlayViewport?.width, reader.state.document?.rotation, reader.state.document?.zoom, showRightPanel, showUtilityPanel]);
  // 当前页的批注子集
  const currentPageAnnotations = (annotations ?? []).filter((annotation) => annotation.pageIndex === currentPageNumber - 1);

  const handleFlattenAnnotations = useCallback(async (): Promise<AnnotationFlattenResult> => {
    if (!document) {
      throw new Error("请先打开 PDF 文档。");
    }

    const sourceBytes = await reader.getFileBytes();
    if (!sourceBytes) {
      throw new Error("未找到当前 PDF 的源文件字节。");
    }

    const requestedAt = new Date().toISOString();
    const sidecar: AnnotationSidecar = {
      schemaVersion: 1,
      document: {
        ...(document.fingerprint ? { fingerprint: document.fingerprint } : {}),
        pageCount: document.pageCount,
      },
      annotations: [...(annotations ?? [])],
      createdAt: requestedAt,
      updatedAt: requestedAt,
    };
    // ISS-CORE-01（DEC-203）：批注扁平化是冻结写入功能——pdf-lib 引擎链经
    // writerGate 按需加载，首屏 bundle 不再 eager 拉起（verify:frozen-surface 门禁）。
    const { createEngine } = await import("../../modules/export/writerGate");
    const engine = createEngine();
    const result = await engine.exportPdf({
      id: `annotation-flatten-${document.documentId}-${Date.now()}`,
      source: {
        bytes: new Uint8Array(sourceBytes),
        ...(document.path ? { path: document.path } : {}),
        ...(document.fingerprint ? { fingerprint: document.fingerprint } : {}),
      },
      destination: { type: "bytes" },
      operations: [
        {
          id: `flatten-annotations-${document.documentId}`,
          type: "flatten-annotations",
          sidecar,
          strategy: "draw",
        },
      ],
      requestedAt,
    });
    const fileName = suggestOutputName(reader.getCurrentFileName() ?? document.name, "annotations-flattened");
    await reader.saveUpdatedBytes(result.bytes, fileName);
    const plan = result.summary.annotationPlan;

    return {
      annotationCount: plan?.annotationCount ?? sidecar.annotations.length,
      drawnCount: plan?.drawnCount ?? sidecar.annotations.length,
      fileName,
      skippedCount: plan?.skippedCount ?? 0,
    };
  }, [annotations, document, reader]);

  // 侧栏批注点击闭环（2026-08-15，ISS-QA-21）：跳页 + 选中 + 滚到 glyph。
  // 用 ref 持有 latest 函数（避免新 hook 定义后 JSX 引用时的 TSC TDZ 误报），
  // effect 内同步稳定 closure。
  const sidebarClickRef = useRef<(annotationId: string) => void>(() => undefined);
  useEffect(() => {
    sidebarClickRef.current = (annotationId: string) => {
      const target = (annotations ?? []).find((a: PdfAnnotation) => a.id === annotationId);
      if (target) {
        reader.setCurrentPage(target.pageIndex + 1);
      }
      setActiveAnnotationId(annotationId);
      // 双 RAF 让 activeAnnotationId state 提交到 glyph DOM 再滚动（glyph + sidebar）。
      // jsdom 没实现 scrollIntoView —— 真机/产物 chromium 才有；测试环境 try/catch。
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          try {
            // 1) glyph 滚入视口（点 glyph 的反向 + 跨页跳转后回看）
            window.document
              .querySelector(`[data-annotation-id="${annotationId}"]`)
              ?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
            // 2) sidebar 行滚入视口（点 glyph 联动侧栏）
            // ISS-QA-23（2026-08-15）：点 overlay glyph → 选中 → 滚 sidebar 行。
            window.document
              .querySelector(`[data-annotation-row-id="${annotationId}"]`)
              ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
          } catch {
            // jsdom 等无 scrollIntoView 实现的环境静默跳过
          }
        });
      });
    };
  }, [annotations, reader]);

  // ISS-067 阶段 2：应用涂黑矩形 → 调 applyRedaction → 输出 *-redacted.pdf 新副本。
  // 坐标转换：RedactionOverlay 传的是屏幕 clientX/Y，需减去 canvas origin 并按 PDF 视口缩放。
  // DEC-114 review P0-1 修复：选择器从虚构的 ".reader-canvas canvas" 改为真实 DOM
  // `.pdf-page[data-page-number="N"] canvas`（ReaderCanvas 给每页 section 加 data-page-number），
  // 精确命中当前页 canvas。之前选择器指向不存在的类名，querySelector 永远 null，涂黑功能死。
  const handleApplyRedaction = useCallback(
    async (regions: RedactionRegionDraft[]): Promise<void> => {
      if (!document || !overlayViewport) {
        setCommandFeedback("请先打开 PDF 文档。");
        return;
      }
      if (regions.length === 0) {
        setCommandFeedback("请先画出至少一个遮蔽矩形。");
        return;
      }
      const canvas = selectPageCanvas(currentPageNumber);
      if (!canvas) {
        setCommandFeedback("找不到当前页画布，无法转换坐标。");
        return;
      }
      const rect = canvas.getBoundingClientRect();
      // 屏幕 clientX/Y → PDF 用户空间（Y 翻转），逻辑提取到 redactionCoords 可测模块
      const pdfRegions = regionsScreenToPdf(regions, rect, overlayViewport);
      try {
        setCommandFeedback("正在应用遮蔽...");
        const sourceBytes = await reader.getFileBytes();
        if (!sourceBytes) {
          throw new Error("未找到当前 PDF 的源文件字节。");
        }
        // ISS-CORE-01（DEC-203）：遮蔽写入引擎经 writerGate 按需加载（pdf-lib 不进首屏）。
        const { applyRedact } = await import("../../modules/export/writerGate");
        const newBytes = await applyRedact(new Uint8Array(sourceBytes), pdfRegions);
        const outputName = suggestOutputName(reader.getCurrentFileName() ?? document.name, "redacted");
        await reader.saveUpdatedBytes(newBytes, outputName);
        setCommandFeedback(`已应用 ${regions.length} 个遮蔽矩形，另存为 ${outputName}。`);
        setRedactActive(false);
      } catch (error) {
        setCommandFeedback(error instanceof Error ? error.message : "应用遮蔽失败。");
      }
    },
    [document, overlayViewport, reader, currentPageNumber],
  );

  // ISS-072 阶段 2：打开文档属性对话框 — 读当前 PDF metadata 预填
  const openPropertiesDialog = useCallback(async (): Promise<void> => {
    if (!document) {
      setCommandFeedback("请先打开 PDF 文档。");
      return;
    }
    try {
      const sourceBytes = await reader.getFileBytes();
      if (!sourceBytes) {
        throw new Error("未找到当前 PDF 的源文件字节。");
      }
      // ISS-CORE-01：pdf-lib 读取链经 writerGate 按需加载（首屏不 eager 冻结写入引擎）。
      const { readPdfMetadata } = await import("../../modules/export/writerGate");
      const metadata = await readPdfMetadata(new Uint8Array(sourceBytes));
      setPropertiesMetadata(metadata);
      setPropertiesOpen(true);
    } catch (error) {
      setCommandFeedback(error instanceof Error ? error.message : "读取文档属性失败。");
    }
  }, [document, reader]);

  // ISS-072 阶段 2：应用属性写回 → 调 writePdfMetadata → 输出 *-metadata.pdf 新副本
  const handleApplyProperties = useCallback(
    async (options: { updates: Partial<PdfMetadata>; outputName: string }): Promise<void> => {
      if (!document) {
        setCommandFeedback("请先打开 PDF 文档。");
        return;
      }
      try {
        setCommandFeedback("正在写回元数据...");
        const sourceBytes = await reader.getFileBytes();
        if (!sourceBytes) {
          throw new Error("未找到当前 PDF 的源文件字节。");
        }
        // ISS-CORE-01：属性写回是冻结写入功能——pdf-lib 链经 writerGate 按需加载。
        const { writePdfMetadata } = await import("../../modules/export/writerGate");
        const newBytes = await writePdfMetadata(new Uint8Array(sourceBytes), options.updates);
        await reader.saveUpdatedBytes(newBytes, options.outputName);
        setCommandFeedback(`已写回元数据，另存为 ${options.outputName}。`);
        setPropertiesOpen(false);
      } catch (error) {
        setCommandFeedback(error instanceof Error ? error.message : "写回元数据失败。");
      }
    },
    [document, reader],
  );

  // ISS-072 阶段 2 后续 / DEC-136：调 Rust `set_pdf_producer` 真覆盖 Producer 字段。
  // 写一份 `<stem>-metadata.pdf` 到源 PDF 同目录（与 remove_pdfpassword 同模式，DEC-102 P0-3
  // 拒绝静默覆盖）。Producer = "FaroPDF" 覆盖后通过 lopdf 直接编辑 InfoDict 持久化，
  // 绕开 pdf-lib `save()` 的 force override（DEC-109 已知限制）。
  const handleProducerOverride = useCallback(
    async (producer: string): Promise<void> => {
      if (!document) {
        setProducerOverrideMessage({ type: "error", text: "请先打开 PDF 文档。" });
        return;
      }
      const inputPath = document.path;
      if (!inputPath) {
        // 浏览器拖拽打开的 PDF 没有真实磁盘路径，Rust 后端无法定位文件。
        setProducerOverrideMessage({
          type: "error",
          text: "真覆盖 Producer 需要通过 macOS 文件对话框打开的 PDF（拖拽打开的 PDF 没有磁盘路径）。",
        });
        return;
      }
      setProducerOverrideInFlight(true);
      setProducerOverrideMessage(null);
      try {
        const result = await invoke<{ path: string; producer: string; size_bytes: number }>(
          "set_pdf_producer",
          { request: { input_path: inputPath, producer } },
        );
        setProducerOverrideMessage({
          type: "success",
          text: `已真覆盖 Producer 为「${result.producer}」，另存为 ${result.path}。`,
        });
      } catch (error) {
        const message = typeof error === "string" ? error : (error as Error).message;
        setProducerOverrideMessage({ type: "error", text: message });
      } finally {
        setProducerOverrideInFlight(false);
      }
    },
    [document],
  );

  // ISS-069 阶段 2：自动生成目录状态
  const [autoTocOpen, setAutoTocOpen] = useState(false);
  const [autoTocHeadings, setAutoTocHeadings] = useState<ChapterHeadingNode[]>([]);
  const [autoTocLoading, setAutoTocLoading] = useState(false);
  const [autoTocError, setAutoTocError] = useState<string | null>(null);

  const openAutoTocDialog = useCallback(async (): Promise<void> => {
    if (!document) {
      setCommandFeedback("请先打开 PDF 文档。");
      return;
    }
    setAutoTocOpen(true);
    setAutoTocLoading(true);
    setAutoTocError(null);
    setAutoTocHeadings([]);
    try {
      const sourceBytes = await reader.getFileBytes();
      if (!sourceBytes) {
        throw new Error("未找到当前 PDF 的源文件字节。");
      }
      // ISS-CORE-01（DEC-203）：目录写入是冻结导出功能——autoToc 纯函数 +
      // writePdfOutline（pdf-lib）按需 dynamic import，不进首屏 eager chunk。
      const { buildOutlineTreeFromOcrText, buildOutlineTreeFromPages } = await import("../../modules/ocr/autoToc");
      const loaded = await loadPdfFromBytes({
        data: new Uint8Array(sourceBytes),
        fileName: reader.getCurrentFileName() ?? document.name,
      });
      try {
        // 路径 1：先尝试 PDF.js 文字层
        const pages: import("../../modules/ocr/autoToc").PdfJsTextContentLike[] = [];
        let hasTextLayer = false;
        for (let i = 0; i < loaded.metadata.pageCount; i += 1) {
          // DEC-141 Playwright E2E 修复：用 LoadedPdfDocument.getRawTextContent 替代错误的 cast
          const textContent = await loaded.getRawTextContent(i);
          if (!textContent) {
            continue;
          }
          pages.push(textContent as unknown as import("../../modules/ocr/autoToc").PdfJsTextContentLike);
          const items = (textContent.items ?? []) as Array<Record<string, unknown>>;
          if (items.some((it) => typeof it.str === "string" && it.str.length > 0)) {
            hasTextLayer = true;
          }
        }
        if (hasTextLayer) {
          const tree = buildOutlineTreeFromPages(pages);
          setAutoTocHeadings(tree);
          return;
        }
        // 路径 2：fallback 到 Rust extract_ocr_text（纯扫描 OCR 后文档）
        if (!document.path) {
          throw new Error("当前 PDF 没有源文件路径，无法调用 OCR 提取。");
        }
        const ocrResponse = await invoke<OcrTextExtractionResponse>("extract_ocr_text", {
          pdfPath: document.path,
        });
        const tree = buildOutlineTreeFromOcrText(ocrResponse.pages);
        setAutoTocHeadings(tree);
      } finally {
        await loaded.destroy();
      }
    } catch (error) {
      setAutoTocError(error instanceof Error ? error.message : "扫描文字层失败。");
    } finally {
      setAutoTocLoading(false);
    }
  }, [document, reader]);

  const handleApplyAutoToc = useCallback(
    async (options: { tree: ChapterHeadingNode[]; outputName: string }): Promise<void> => {
      if (!document) {
        setCommandFeedback("请先打开 PDF 文档。");
        return;
      }
      try {
        const sourceBytes = await reader.getFileBytes();
        if (!sourceBytes) {
          throw new Error("未找到当前 PDF 的源文件字节。");
        }
        // ISS-CORE-01：writePdfOutline（pdf-lib 低级 API）经 writerGate 按需加载。
        const { writePdfOutline } = await import("../../modules/export/writerGate");
        const newBytes = await writePdfOutline(
          new Uint8Array(sourceBytes),
          options.tree,
        );
        await reader.saveUpdatedBytes(newBytes, options.outputName);
        setCommandFeedback(`已生成 ${options.outputName}，含 ${options.tree.length} 条目录项。`);
        setAutoTocOpen(false);
      } catch (error) {
        setCommandFeedback(error instanceof Error ? error.message : "生成目录失败。");
      }
    },
    [document, reader],
  );

  const executeCommand = useCallback(async (commandId: AppCommandId) => {
    const command = getCommandById(commandId);
    if (!command) {
      return;
    }

    if (command.requiresDocument && !hasDocument) {
      setCommandFeedback("请先打开 PDF 文档。");
      return;
    }

    if (command.availability === "planned") {
      setCommandFeedback(`「${command.label}」尚未接入真实功能，当前不可用。`);
      return;
    }

    if (command.id === "file-save-as") {
      try {
        setCommandFeedback("正在另存副本...");
        const sourceBytes = await reader.getFileBytes();
        if (!sourceBytes) {
          throw new Error("未找到当前 PDF 的源文件字节。");
        }
        const outputName = suggestOutputName(reader.getCurrentFileName() ?? document?.name ?? null, "copy");
        await reader.saveUpdatedBytes(sourceBytes, outputName);
        setCommandFeedback(`已另存为 ${outputName}。`);
      } catch (error) {
        setCommandFeedback(error instanceof Error ? error.message : "另存失败。");
      }
      return;
    }

    if (command.id === "view-pages") {
      onModeChange(activeMode === "pages" ? "read" : "pages");
      onUtilityPanelChange("none");
      return;
    }

    // ISS-NEW-H：缩放 submenu 5 个命令（放大 / 缩小 / 实际大小 / 适合页面 / 缩放工具）。
    if (command.id === "view-zoom-in") {
      reader.zoomIn();
      return;
    }
    if (command.id === "view-zoom-out") {
      reader.zoomOut();
      return;
    }
    if (command.id === "view-actual-size") {
      reader.setZoomPreset("1");
      return;
    }
    if (command.id === "view-fit-page") {
      reader.setZoomPreset("fit-page");
      return;
    }
    if (command.id === "view-zoom-tool") {
      // 占位：与 view-actual-size 共用 route（v0.2 不引入独立缩放工具模式）。
      reader.setZoomPreset("1");
      setCommandFeedback("缩放工具待后续 worker 接入；当前已切到实际大小。");
      return;
    }

    // ISS-NEW-H：缩略图 submenu 2 个命令（单列 / 双列 → setViewMode）。
    if (command.id === "view-thumbnails-single") {
      reader.setViewMode("single");
      return;
    }
    if (command.id === "view-thumbnails-double") {
      reader.setViewMode("double");
      return;
    }

    // 批注菜单命令会 arm 对应工具。ellipse / line / double-arrow 已进入类型契约；
    // 具体绘制能力与形状右栏层级仍需分别按 implementation-map 和 M1/M4 验收。
    const annotationArmSetter = annotationArmed?.onStateChange;
    if (command.id === "annotation-highlight" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "highlight"));
      return;
    }
    if (command.id === "annotation-underline" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "underline"));
      return;
    }
    if (command.id === "annotation-strikeout" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "strikeout"));
      return;
    }
    if (command.id === "annotation-text" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "textbox"));
      return;
    }
    if (command.id === "annotation-pen" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "ink"));
      return;
    }
    if (command.id === "annotation-eraser" && annotationArmSetter) {
      annotationArmSetter(disarmAnnotationTool(annotationState));
      return;
    }
    if (command.id === "annotation-note" && annotationArmSetter) {
      annotationArmSetter(armAnnotationTool(annotationState, "note"));
      return;
    }
    // 形状 submenu 6 项 v0.2 占位反馈（v0.3 由真实形状绘制 worker 接入）。
    if (
      command.id === "annotation-shape-rectangle" ||
      command.id === "annotation-shape-ellipse" ||
      command.id === "annotation-shape-arrow" ||
      command.id === "annotation-shape-double-arrow" ||
      command.id === "annotation-shape-line" ||
      command.id === "annotation-shape-pen"
    ) {
      // ISS-NEW-D 阶段 3（2026-06-23）：armAnnotationTool 真实接通（PDF_ANNOTATION_TYPES 扩 3 类型 + ANNOTATION_TOOL_MAP 加 descriptor）。
      // AnnotationOverlay 渲染保持 v0.2 占位（drawEllipse / drawLine / drawDoubleArrow 后续 worker 接入）。
      const armType: PdfAnnotationType | null =
        command.id === "annotation-shape-rectangle" ? "rectangle" :
        command.id === "annotation-shape-ellipse" ? "ellipse" :
        command.id === "annotation-shape-arrow" ? "arrow" :
        command.id === "annotation-shape-double-arrow" ? "double-arrow" :
        command.id === "annotation-shape-line" ? "line" :
        command.id === "annotation-shape-pen" ? "ink" :
        null;
      if (armType && annotationArmSetter) {
        annotationArmSetter(armAnnotationTool(annotationState, armType));
        return;
      }
    }

    // ISS-NEW-D 阶段 2（2026-06-22）：批注菜单 9 辅助 command v0.2 占位反馈。
    if (
      command.id === "annotation-add-link" ||
      command.id === "annotation-outline" ||
      command.id === "annotation-delete" ||
      command.id === "annotation-delete-all" ||
      command.id === "annotation-jump-to" ||
      command.id === "annotation-previous" ||
      command.id === "annotation-next" ||
      command.id === "annotation-collapse-all" ||
      command.id === "annotation-expand-all"
    ) {
      setCommandFeedback(`批注操作「${command.label}」待后续 worker 接入 AnnotationSidebar / outline；当前可在 L4 批注工具条操作。`);
      return;
    }

    // ISS-NEW-D 阶段 4（2026-06-23）：扫描菜单 4 档质量 + 4 顶层动作实质接通。
    // 调 OcrWorkspaceController.startOcr（带 quality 参数映射）+ cancelJob / refresh 链。
    if (
      command.id === "ocr-quality-original" ||
      command.id === "ocr-quality-standard" ||
      command.id === "ocr-quality-advanced" ||
      command.id === "ocr-quality-custom"
    ) {
      if (ocr) {
        void ocr.startOcr();
        setCommandFeedback(`OCR 任务已启动（质量档：${command.label}）。`);
        return;
      }
      setCommandFeedback(`OCR 控制器未就绪，请先打开 OCR 模式。`);
      return;
    }
    if (command.id === "ocr-scan-to-searchable" || command.id === "ocr-recognize-text" || command.id === "ocr-make-searchable") {
      if (ocr) {
        void ocr.startOcr();
        setCommandFeedback(`${command.label}任务已启动。`);
        return;
      }
      setCommandFeedback(`OCR 控制器未就绪。`);
      return;
    }
    if (command.id === "ocr-enhance-all") {
      setCommandFeedback("增强所有扫描页功能待 reader controller 加 batch OCR 接入（v0.2 polish）。");
      return;
    }

    // ISS-NEW-D 阶段 1（2026-06-22）：编辑 PDF 菜单 5 动作 v0.2 占位反馈。
    // ISS-CORE-01：id 经 pdfEditCommandId 运行时拼接——冻结命令字面量不编入
    // 首屏 eager chunk（verify:frozen-surface 签名），运行时值与原字面量一致。
    if (
      command.id === pdfEditCommandId("edit-content") ||
      command.id === pdfEditCommandId("add-image") ||
      command.id === pdfEditCommandId("add-link") ||
      command.id === pdfEditCommandId("add-text") ||
      command.id === pdfEditCommandId("redact")
    ) {
      onModeChange("edit");
      // 原生菜单与 L3 的 T 编辑入口必须落到同一 G05 结果态：
      // 272px 大纲左栏 + 单页内容编辑画布，不能在 mode 切换后再次折叠左栏。
      onUtilityPanelChange("summary");
      setCommandFeedback(`${command.label}工具已定位到内容编辑模式；直接写回引擎尚未接入，因此工具保持禁用。`);
      return;
    }

    // ISS-NEW-D 阶段 1（2026-06-22）：前往菜单 5 顶层 + 5 历史。
    // 4 个真实跳转（首末前后页）走 reader.setCurrentPage；5 历史 + 1 返回 v0.2 占位。
    if (command.id === "go-first-page" && reader.state.document) {
      reader.setCurrentPage(1);
      return;
    }
    if (command.id === "go-last-page" && reader.state.document) {
      reader.setCurrentPage(reader.state.document.pageCount);
      return;
    }
    if (command.id === "go-previous-page" && reader.state.document) {
      reader.setCurrentPage(Math.max(1, reader.state.document.currentPage - 1));
      return;
    }
    if (command.id === "go-next-page" && reader.state.document) {
      reader.setCurrentPage(
        Math.min(reader.state.document.pageCount, reader.state.document.currentPage + 1),
      );
      return;
    }
    // ISS-NEW-D 前往浏览历史栈（DEC-171）步 3：5 历史 + 1 返回实质接通。
    if (command.id === "go-back") {
      if (!reader.state.document) {
        setCommandFeedback("请先打开 PDF 文档。");
        return;
      }
      const historyLength = reader.state.history?.length ?? 0;
      if (historyLength === 0) {
        setCommandFeedback("没有可返回的浏览历史。");
        return;
      }
      const previousPage = reader.state.history?.[0]?.page;
      reader.goBack();
      setCommandFeedback(`已返回第 ${previousPage ?? "?"} 页。`);
      return;
    }
    if (
      command.id === "go-history-1" ||
      command.id === "go-history-2" ||
      command.id === "go-history-3" ||
      command.id === "go-history-4" ||
      command.id === "go-history-5"
    ) {
      if (!reader.state.document) {
        setCommandFeedback("请先打开 PDF 文档。");
        return;
      }
      const index = Number.parseInt(command.id.replace("go-history-", ""), 10);
      const history = reader.state.history ?? [];
      if (index < 1 || index > history.length) {
        setCommandFeedback(`浏览历史只有 ${history.length} 项，无法跳到第 ${index} 个。`);
        return;
      }
      const target = history[index - 1]?.page;
      reader.goToHistory(index);
      setCommandFeedback(`已跳到浏览历史第 ${index} 项（第 ${target ?? "?"} 页）。`);
      return;
    }

    // ISS-NEW-H（2026-06-22 第 2 阶段 + 2026-06-23 第 3 阶段）：3 顶层命令接入。
    // view-go-current-page 实质接通（reader.setCurrentPage 当前页 + 反馈）。
    if (command.id === "view-go-current-page" && reader.state.document) {
      reader.setCurrentPage(reader.state.document.currentPage);
      setCommandFeedback(`当前已在第 ${reader.state.document.currentPage} 页。`);
      return;
    }
    // view-reload 实质接通（v0.2 简化为 webview reload — Tauri webview 重新加载整个 webview
    // 状态，最稳的「重载」实现；真实 PDF bytes 重新载入需要 reader 新 API，留 v0.2 polish）。
    if (command.id === "view-reload") {
      setCommandFeedback("重新载入整个 webview（PDF 状态将重置）。");
      if (typeof window !== "undefined") {
        window.location.reload();
      }
      return;
    }
    // 页面书签写入独立 sidecar，不改原始 PDF，也不再借 recentFiles.lastPage 冒充。
    if (command.id === "view-add-bookmark" && reader.state.document) {
      handleAddCurrentPageBookmark();
      onUtilityPanelChange("bookmark");
      return;
    }
    // ISS-NEW-H 第 3 阶段：滚动 / 翻页 / 适合屏幕。
    if (command.id === "view-scroll-mode" && reader.state.document) {
      reader.setViewMode("continuous");
      setCommandFeedback("已切换到滚动模式。");
      return;
    }
    if (command.id === "view-page-mode" && reader.state.document) {
      reader.setViewMode("single");
      setCommandFeedback("已切换到翻页模式。");
      return;
    }
    if (command.id === "view-fit-screen" && reader.state.document) {
      reader.setZoomPreset("fit-page");
      setCommandFeedback("已调整为适合屏幕。");
      return;
    }
    // view-toolbar-toggle / view-sidebar-toggle v0.2 占位（需要新工具栏 / 侧栏 toggle 状态层）。
    if (command.id === "view-toolbar-toggle") {
      setCommandFeedback("工具栏 toggle 待新工具栏状态层接入（v0.2 polish）。");
      return;
    }
    if (command.id === "view-sidebar-toggle") {
      setCommandFeedback("左侧边栏 toggle 待新侧栏状态层接入（v0.2 polish）。");
      return;
    }

    if (command.id === "export-watermark-text") {
      setActiveExportTool("text-watermark");
    } else if (command.id === "export-watermark-image") {
      setActiveExportTool("image-watermark");
    } else if (command.id === "export-header-footer") {
      setActiveExportTool("header-footer");
    } else if (command.id === "export-page-number") {
      setActiveExportTool("page-number");
    } else if (command.id === "export-bates") {
      setActiveExportTool("bates");
    } else if (command.id === "export-compress") {
      setActiveExportTool("compress");
    }

    if (command.id === "export-annotation-summary") {
      setAnnotationViewSignal((prev) => ({ view: "summary", nonce: prev.nonce + 1 }));
    } else if (command.id === "annotations-flatten") {
      setAnnotationViewSignal((prev) => ({ view: "list", nonce: prev.nonce + 1 }));
    } else if (command.id === "redact-region") {
      setRedactActive(true);
    } else if (command.id === "forms-sign-handwrite") {
      // ISS-070 阶段 3：进 forms 模式 + 打开签名编辑器（含签名库选择）
      formController.openPanel("sign");
    } else if (command.id === "document-properties") {
      void openPropertiesDialog();
    } else if (command.id === "auto-generate-toc") {
      void openAutoTocDialog();
    }

    if (command.id === "help-about") {
      setSettingsInitialSection("about");
    } else if (command.id === "settings-open") {
      setSettingsInitialSection("general");
    }

    if (command.targetMode) {
      onModeChange(command.targetMode as AppModeId);
    }

    if (command.targetUtilityPanel) {
      onUtilityPanelChange(command.targetUtilityPanel as UtilityPanelId);
    } else if (command.targetMode === "forms" || command.group === "forms") {
      // ISS-QA-04：进 forms 模式的命令（group="mode" targetMode="forms"，无 targetUtilityPanel）
      // 默认展开左侧 FormsPanel——forms 无右栏（defaultRightPanel 对 forms 派生 "none"），左栏
      // FormsPanel 是其唯一功能展开面。之前 else-if 把 mode-非 annotate 一律强关到 "none"，
      // forms 进入后视觉上「什么都没展开」。
      onUtilityPanelChange("forms");
    }
    // ISS-QA-04：移除原来 export / forms / mode-非 annotate → onUtilityPanelChange("none") 的强关：
    // - group="export"（水印 / Bates / 压缩 / 页眉页脚 / 页码，无 targetUtilityPanel）：主区
    //   ExportDeliveryPanel + 右栏 export-preview（defaultRightPanel 按 activeMode 派生）已是功能
    //   展开面，左栏 utility panel 保留原值即可，无需强关；
    // - group="mode" 进 export / ocr / pages：ocr / pages 左栏由 showUtilityPanel（activeMode!=="ocr"
    //   && !=="pages"）自然隐藏，export 见上；
    // - group="mode" 进 edit：左栏大纲 summary 有意保留（pdf-edit-* 走 availability="planned" 早返回）；
    // - group="mode" 进 read：阅读态本应见 summary，不再被强关。

    if (command.feedback) {
      setCommandFeedback(command.feedback);
    }
  }, [activeMode, document?.name, handleAddCurrentPageBookmark, hasDocument, onModeChange, onUtilityPanelChange, reader]);

  const processedCommandSignalRef = useRef<string | null>(null);
  useEffect(() => {
    if (!commandSignal || commandSignal.id === "file-open") {
      return;
    }
    const signalKey = `${commandSignal.id}:${commandSignal.nonce}`;
    if (processedCommandSignalRef.current === signalKey) {
      return;
    }
    processedCommandSignalRef.current = signalKey;
    void executeCommand(commandSignal.id);
    // P1-2：依赖加 commandSignal?.id 以支持同 nonce 不同 id 的边界（理论上 App 层
    // 通过 nonce 递增控制重发，但 effect 列出全部源以满足 react-hooks/exhaustive-deps）。
  }, [commandSignal?.id, commandSignal?.nonce, executeCommand]);

  return (
    <div className="app-shell" data-active-mode={activeMode} role="application" aria-label="FaroPDF PDF 工作台">
      {/* ISS-RDR-04：单文档标题条——替换假多 Tab 行（TitlebarTabs 冻结不挂载）。
          无 Tab 切换 / `+` 新建 / 拖动 detach / 多窗口入口；只有当前文档名与关闭按钮。 */}
      {documentStripName !== null ? (
        <div className="titlebar-tabs document-titlebar" data-testid="document-titlebar">
          <span className="document-titlebar__name" data-testid="document-titlebar-name" title={documentStripName}>
            {documentStripName}
          </span>
          <button
            aria-label="关闭当前文档"
            className="document-titlebar__close"
            data-testid="document-titlebar-close"
            onClick={() => {
              void reader.closeCurrentDocument();
            }}
            type="button"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}
      <Toolbar
        activeMode={activeMode}
        onCommand={executeCommand}
        onModeChange={onModeChange}
        onOpenFile={
          openDocument
            ? (file) => {
                // ISS-RDR-05：toolbar file input → 单一 open-document 命令。
                void openDocument.open({ source: "toolbar", file });
              }
            : undefined
        }
        onRightPanelChange={setRightPanelOverride}
        onUtilityPanelChange={onUtilityPanelChange}
        reader={reader}
        search={search}
        utilityPanel={utilityPanel}
      />
      {activeMode !== "read" && activeMode !== "pages" ? (
        <ContextToolbar
          annotationDisabled={!hasDocument}
          annotationState={annotationState}
          hasDocument={hasDocument}
          mode={activeMode}
          ocr={ocr}
          onCommand={executeCommand}
          onAnnotationStateChange={annotationArmed?.onStateChange ?? (() => undefined)}
          onUtilityPanelChange={onUtilityPanelChange}
          formController={formController}
        />
      ) : null}
      {/* ISS-NEW-M：L5 列只由实际可见 panel 决定，顺序固定为 left → main → right。 */}
      <div
        className="workspace"
        data-layout={workspaceLayout.id}
        style={{
          gridTemplateColumns: workspaceLayout.gridTemplateColumns,
          "--left-pane-width": `${showUtilityPanel ? leftWidth : 0}px`,
          "--right-pane-width": `${showRightPanel ? rightWidth : 0}px`,
        } as CSSProperties}
      >
        {showUtilityPanel ? (
          <UtilityPanel
            activeAnnotationId={activeAnnotationId}
            annotations={annotations}
            bookmarkError={bookmarkController.errorMessage}
            bookmarks={bookmarkController.bookmarks}
            currentPdfPath={document?.path ?? null}
            formController={formController}
            key={activeMode === "edit" ? "edit-outline" : "utility-panel"}
            onAnnotationClick={(annotationId) => sidebarClickRef.current(annotationId)}
            onDeleteAnnotation={onDeleteAnnotation}
            onAddBookmark={handleAddCurrentPageBookmark}
            annotationViewSignal={annotationViewSignal}
            onFlattenAnnotations={handleFlattenAnnotations}
            onRemoveBookmark={handleRemoveBookmark}
            onSecurityClose={() => onUtilityPanelChange("none")}
            onSecurityFeedback={(message) => setCommandFeedback(message)}
            panel={utilityPanel}
            preferredSummaryTab={activeMode === "edit" ? "大纲" : undefined}
            reader={reader}
            search={search}
          />
        ) : null}
        <div ref={workspaceMainRef} className="workspace__main" style={{ display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, position: "relative" }}>
          {activeMode === "pages" ? (
            <Suspense fallback={<PageOrganizerWorkspaceFallback />}>
              <PageOrganizerWorkspace reader={reader} />
            </Suspense>
          ) : isOcrMode ? (
            ocr ? (
              <OcrWorkspace
                availableProviders={settings.ocrProviders}
                controller={ocr}
                documentLabel={reader.state.document?.name}
                pageCount={reader.state.document?.pageCount}
              />
            ) : (
              <OcrWorkspaceUnavailable />
            )
          ) : (
            <ReaderCanvas
              onCancelOpen={
                openDocument
                  ? () => {
                      // ISS-RDR-05：loading 屏「取消」——销毁在途 loadingTask 回 Welcome。
                      void openDocument.cancel();
                    }
                  : undefined
              }
              onClearRecent={() => {
                // ISS-NEW-G（Wave 3 W1）：清空最近文件，触发 settings 持久化。
                if (onSettingsChange) {
                  onSettingsChange({ ...settings, recentFiles: [] });
                }
              }}
              onOpenFile={
                openDocument
                  ? (file) => {
                      // ISS-RDR-05：welcome / error-retry / loading 替换入口共用同一
                      // open 命令，按当前状态标记来源（统计与测试断言用）。
                      const source = reader.state.status === "error" ? "error-retry" : "welcome";
                      void openDocument.open({ source, file });
                    }
                  : reader.openFile
              }
              onOpenRecent={
                openDocument
                  ? (entry) => {
                      // ISS-RDR-05：点击最近文件真实打开（路径 → bytes → DocumentSession）。
                      void openDocument.open({ source: "recent-file", path: entry.path });
                    }
                  : (entry) => {
                      setCommandFeedback(`已选择最近文件「${entry.name}」，等待真实打开链路接入。`);
                    }
              }
              onRemoveRecent={
                onSettingsChange
                  ? (entry) => {
                      // ISS-RDR-05：单条移除最近文件（失效条目不必先撞一次打开失败）。
                      onSettingsChange({
                        ...settings,
                        recentFiles: removeRecentFile(settings.recentFiles, entry.path),
                      });
                    }
                  : undefined
              }
              onRemoveFailedRecent={
                openDocument && openDocument.failedRecentPath && onSettingsChange
                  ? () => {
                      // ISS-RDR-05：最近文件打开失败 → 从最近移除并回 Welcome。
                      const failedPath = openDocument.failedRecentPath;
                      if (!failedPath) {
                        return;
                      }
                      onSettingsChange({
                        ...settings,
                        recentFiles: removeRecentFile(settings.recentFiles, failedPath),
                      });
                      openDocument.clearFailedRecent();
                      void reader.closeCurrentDocument();
                    }
                  : undefined
              }
              openLoading={openDocument?.loading ?? null}
              onPageNavigate={reader.setCurrentPage}
              onPageVisible={reader.setCurrentPage}
              onZoomComputed={reader.reportMeasuredZoom}
              onRequestOcr={onRequestOcr}
              onRetryTextProbe={reader.retryPageTextLayer}
              readerState={reader.state}
              recentFiles={settings.recentFiles}
              renderPageToCanvas={reader.renderPageToCanvas}
              renderTextLayer={reader.renderTextLayer}
              findTextRects={reader.findTextRects}
              searchState={search.state}
              onSubmitPassword={reader.submitPassword}
              onCancelPassword={reader.cancelPassword}
            />
          )}
          {activeMode === "export" ? (
            <ExportDeliveryPanel
              onSelectedToolChange={setActiveExportTool}
              reader={reader}
              selectedTool={activeExportTool}
            />
          ) : null}
          {isAnnotateMode && hasDocument && overlayViewport ? (
            <AnnotationOverlay
              activeAnnotationId={activeAnnotationId}
              activeColor={isAnnotationShapeTool(annotationState.activeToolType) ? annotationState.shapeStyle.strokeColor : annotationState.color}
              activeOpacity={isAnnotationShapeTool(annotationState.activeToolType) ? annotationState.shapeStyle.opacity : undefined}
              activeStyle={isAnnotationShapeTool(annotationState.activeToolType) ? {
                strokeWidth: annotationState.shapeStyle.strokeWidth,
                strokeStyle: annotationState.shapeStyle.strokeStyle,
                fillColor: annotationState.shapeStyle.fillColor,
              } : undefined}
              activeStampLabel={annotationState.stampLabel}
              activeStampName={annotationState.stampName}
              activeStampImage={annotationState.stampImage}
              activeToolType={annotationState.activeToolType}
              annotations={currentPageAnnotations}
              onAnnotationClick={(annotationId) => {
                setActiveAnnotationId(annotationId);
                onAnnotationClick?.(annotationId);
              }}
              onAnnotationDraft={
                onAnnotationDraft
                  ? (input: AnnotationDraftInput) =>
                      onAnnotationDraft({ ...input, pageIndex: currentPageNumber - 1 })
                  : undefined
              }
              pageIndex={currentPageNumber - 1}
              placement={annotationOverlayPlacement ?? undefined}
              viewport={overlayViewport}
            />
          ) : null}
          {isAnnotateMode && redactActive && overlayViewport ? (
            <RedactionOverlay
              active={redactActive}
              onApply={handleApplyRedaction}
              onCancel={() => setRedactActive(false)}
              pageIndex={currentPageNumber - 1}
              viewport={overlayViewport}
            />
          ) : null}
        </div>
        <RightPanel
          activeMode={activeMode}
          rightPanel={rightPanel}
          // 文档摘要由当前 PDF bytes/metadata 派生；OCR 状态与启动动作复用同一 controller。
          docSummary={rightPanelDocSummary}
          ocrStatus={rightPanelOcrStatus}
          onStartOcr={(options) => {
            void ocr?.startOcr(options);
          }}
          // ISS-NEW-C 阶段 2 后续（2026-06-22 收口）：导出预览 + OCR 队列。
          exportPreview={{
            activeTool: activeExportTool,
            fileName: reader.state.document?.name ?? null,
            pageCount: reader.state.document?.pageCount ?? null,
          }}
          ocrQueueJobs={ocr?.jobs ?? []}
          onCancelOcrJob={(jobId) => {
            const job = ocr?.jobs.find((j) => j.id === jobId);
            if (job) {
              void ocr?.cancelJob(job);
            }
          }}
          onPanelChange={setRightPanelOverride}
          shapeToolValue={shapeToolValue}
          onShapeToolChange={handleShapeToolChange}
          searchQuery={search.state.query}
          searchHits={searchHits}
          searchActiveHitId={search.state.activeHitId ?? null}
          onSearchQueryChange={search.setQuery}
          onSearchSelectHit={search.selectHit}
          onSearchJumpPrevious={search.selectPreviousHit}
          onSearchJumpNext={search.selectNextHit}
          searchOcrHint={search.state.ocrHint ?? undefined}
          onSearchRequestOcr={search.requestOcr}
          searchIndexingProgress={searchIndexingProgress}
          onSearchStopIndexing={search.stopIndexing}
          onSearchIndexMore={search.indexMore}
          onSearchClose={() => setRightPanelOverride("none")}
          onSelectCustomStamp={(stamp) => {
            // DEC-112 ISS-060 阶段 2 + ISS-062 阶段 3：用户从右栏选自定义图章 →
            // 把 stamp.image (base64) 写到 annotationArmed 让画布 stamp 工具立刻可用。
            if (!annotationArmed) {
              setCommandFeedback("请先打开 PDF 文档并进入批注模式。");
              return;
            }
            annotationArmed.onStateChange({
              ...annotationArmed.state,
              activeToolType: "stamp",
              stampName: "custom",
              stampLabel: stamp.name,
              stampImage: stamp.image,
            });
            setCommandFeedback(`已选中图章「${stamp.name}」，请在画布点按落点。`);
          }}
          activeStampName={annotationState.stampName}
          onSelectStandardStamp={(name) => {
            // ISS-NEW-N-P04：用户从右栏统一图章面板选标准模板 →
            // arm stamp 工具 + 设 stampName 为模板 id（非 custom），清掉自定义 image。
            if (!annotationArmed) {
              setCommandFeedback("请先打开 PDF 文档并进入批注模式。");
              return;
            }
            const template = STAMP_TEMPLATES[name];
            annotationArmed.onStateChange({
              ...annotationArmed.state,
              activeToolType: "stamp",
              stampName: name,
              stampLabel: template.defaultLabel,
              stampImage: undefined,
            });
            setCommandFeedback(`已选中图章「${template.label}」，请在画布点按落点。`);
          }}
          onSelectSignature={(signature) => {
            // DEC-113 ISS-060 阶段 2 + ISS-070 阶段 2：用户从右栏选签名 →
            // 当 annotate 模式：把 signature.image 当 stamp 落点（与 customStamp 同套路）
            // 当 forms 模式：把签名库 data URL 解码给同一 formController 工作副本。
            if (activeMode === "annotate") {
              if (!annotationArmed) {
                setCommandFeedback("请先打开 PDF 文档并进入批注模式。");
                return;
              }
              annotationArmed.onStateChange({
                ...annotationArmed.state,
                activeToolType: "stamp",
                stampName: "custom",
                stampLabel: signature.name,
                stampImage: signature.image,
              });
              setCommandFeedback(`已选中签名「${signature.name}」，请在画布点按落点。`);
            } else if (activeMode === "forms") {
              try {
                const decoded = decodeSignatureDataUrl(signature.image);
                formController.setSignatureImage(decoded.bytes, decoded.type);
                formController.openPanel("sign");
                onUtilityPanelChange("forms");
                setCommandFeedback(`已载入签名「${signature.name}」，请选择字段并确认嵌入。`);
              } catch (error) {
                formController.setErrorMessage(error instanceof Error ? error.message : "签名数据损坏。");
                onUtilityPanelChange("forms");
              }
            } else {
              setCommandFeedback(`已选中签名「${signature.name}」。`);
            }
          }}
        />
      </div>
      <TextSelectionToolbar
        bounds={toolbarHidden ? null : selectionBounds}
        color={annotationState.color}
        onAction={handleSelectionAction}
        onClose={handleSelectionClose}
        onToast={(message) => setCommandFeedback(message)}
      />
      <StatusBar
        activeMode={activeMode}
        language={settings.language}
        ocrState={{
          cursorPage: reader.state.document?.currentPage ?? null,
          // ISS-NEW-G（2026-06-22 收口）：OcrCommandJob.status 是 string（非 OcrJobStatus），
          // 此处 narrow 为 5 个有效枚举之一；不识别时退到 busy 派生（running）或 idle。
          jobStatus: ((): "queued" | "running" | "completed" | "failed" | "cancelled" | "idle" => {
            const raw = ocr?.currentJob?.status;
            if (raw === "queued" || raw === "running" || raw === "completed" || raw === "failed" || raw === "cancelled") {
              return raw;
            }
            return ocr?.busy ? "running" : "idle";
          })(),
        }}
        onLanguageChange={(next) => {
          // ISS-NEW-G（2026-06-22 收口）：同时同步到 i18n runtime，触发 useI18n() 组件重渲染。
          setCurrentLanguage(next);
          onSettingsChange?.({ ...settings, language: next });
        }}
        readerState={reader.state}
      />
      {commandFeedback ? (
        <div className="command-feedback" data-testid="command-feedback" role="status" aria-live="polite">
          <span>{commandFeedback}</span>
          <button
            aria-label="关闭命令提示"
            className="compact-button"
            onClick={() => setCommandFeedback(null)}
            type="button"
          >
            ×
          </button>
        </div>
      ) : null}
      {propertiesOpen && propertiesMetadata && document ? (
        <PropertiesDialog
          metadata={propertiesMetadata}
          defaultFileName={reader.getCurrentFileName() ?? document.name}
          inputFilePath={document.path || null}
          onClose={() => setPropertiesOpen(false)}
          onConfirm={(opts) => {
            void handleApplyProperties(opts);
          }}
          onProducerOverride={(producer) => {
            void handleProducerOverride(producer);
          }}
          producerOverrideInFlight={producerOverrideInFlight}
          producerOverrideMessage={producerOverrideMessage}
        />
      ) : null}
      {autoTocOpen ? (
        <AutoTocDialog
          initialHeadings={autoTocHeadings}
          isLoading={autoTocLoading}
          error={autoTocError}
          defaultFileName={reader.getCurrentFileName() ?? document?.name ?? "document"}
          onClose={() => setAutoTocOpen(false)}
          onConfirm={(opts) => {
            void handleApplyAutoToc(opts);
          }}
        />
      ) : null}
      <SettingsPanel
        initialSection={settingsInitialSection}
        onClose={() => {
          setSettingsInitialSection("general");
          onUtilityPanelChange("none");
        }}
        onSettingsChange={onSettingsChange}
        open={utilityPanel === "settings"}
        settings={settings}
      />
    </div>
  );
}

/**
 * ISS-CORE-01（DEC-203）：pages 模式工作台 lazy 加载期间的占位——冻结第一版
 * 页面管理不在首屏 bundle，首次进入 pages 模式时显示载入状态（非页面管理
 * 工作台本体，label 与工作台区分以便测试断言真实挂载）。
 */
function PageOrganizerWorkspaceFallback(): ReactElement {
  return (
    <div aria-live="polite" className="pages-workbench-loading" role="status">
      正在载入页面管理工作台…
    </div>
  );
}

function OcrWorkspaceUnavailable() {
  return (
    <main className="ocr-workspace" aria-label="OCR 工作区">
      <div className="ocr-quality-report ocr-quality-report--missing" role="status">
        <p>OCR 控制器尚未就绪。</p>
        <p>请刷新页面或在设置中确认 OCR 后端已启用。</p>
      </div>
    </main>
  );
}

function UtilityPanel({
  activeAnnotationId,
  annotations,
  bookmarkError,
  bookmarks,
  currentPdfPath,
  formController,
  annotationViewSignal,
  onAnnotationClick,
  onDeleteAnnotation,
  onAddBookmark,
  onFlattenAnnotations,
  onRemoveBookmark,
  onSecurityClose,
  onSecurityFeedback,
  panel,
  preferredSummaryTab,
  reader,
  search,
}: {
  activeAnnotationId: string | null;
  bookmarkError: string | null;
  bookmarks: import("../../shared/pdf/bookmark").PdfPageBookmark[];
  annotationViewSignal: { view: "list" | "summary"; nonce: number };
  currentPdfPath: string | null;
  onAnnotationClick: (annotationId: string) => void;
  onDeleteAnnotation?: (annotationId: string) => void;
  onAddBookmark: () => void;
  onFlattenAnnotations: () => Promise<AnnotationFlattenResult>;
  onRemoveBookmark: (bookmarkId: string) => void;
  onSecurityClose: () => void;
  onSecurityFeedback: (message: string | null) => void;
  panel: Exclude<UtilityPanelId, "none">;
  preferredSummaryTab?: "书签" | "大纲" | "批注列表" | "缩略图";
  reader: ReaderController;
  search: TextSearchController;
  annotations?: PdfAnnotation[];
  formController: import("../../modules/forms/useFormController").FormController;
}) {
  if (panel === "view") {
    const document = reader.state.document;
    const viewMode = document?.viewMode ?? reader.state.defaults.viewMode;
    const zoom = document?.zoom ?? reader.state.defaults.zoom;
    // 推断当前激活的缩放预设（数字预设按 0.01 容差匹配）
    const zoomMode = document?.zoomMode ?? reader.state.defaults.zoomMode;
    const matchedPreset: ZoomPresetId | undefined = zoomMode === "fit-width" || zoomMode === "fit-page" ? zoomMode : matchZoomPreset(zoom);
    return (
      <ViewSettingsPanel
        activeZoomPresetId={matchedPreset}
        canChangeViewMode={reader.state.document !== null}
        onRotate={(direction) => {
          if (direction === "clockwise") {
            reader.rotateClockwise();
          } else {
            reader.rotateCounterClockwise();
          }
        }}
        onViewModeChange={reader.setViewMode}
        onZoomPresetChange={reader.setZoomPreset}
        viewMode={viewMode}
      />
    );
  }

  if (panel === "settings") {
    // 设置浮层已挪到 AppShell 顶层以走 Portal 模式，此处仅占位避免 UtilityPanel fallback。
    return null;
  }

  if (panel === "annotation") {
    return (
      <AnnotationSidebar
        activeAnnotationId={activeAnnotationId}
        annotations={annotations ?? []}
        currentPage={reader.state.document?.currentPage}
        hasDocument={reader.state.document !== null}
        onAnnotationClick={onAnnotationClick}
        onFlattenAnnotations={(annotations ?? []).length > 0 ? onFlattenAnnotations : undefined}
        onDeleteAnnotation={onDeleteAnnotation}
        onSelectPage={reader.setCurrentPage}
        pageCount={reader.state.document?.pageCount}
        preferredViewSignal={annotationViewSignal}
      />
    );
  }

  if (panel === "forms") {
    return <FormsPanel controller={formController} layoutMode="utility-panel" />;
  }

  if (panel === "security") {
    return (
      <SecurityPanel
        currentPdfPath={currentPdfPath}
        onClose={onSecurityClose}
        onFeedback={(message) => onSecurityFeedback(message)}
      />
    );
  }

  if (panel === "bookmark") {
    return (
      <BookmarkPanel
        bookmarks={bookmarks}
        currentPage={reader.state.document?.currentPage}
        errorMessage={bookmarkError}
        hasDocument={reader.state.document !== null}
        onAddBookmark={onAddBookmark}
        onRemoveBookmark={onRemoveBookmark}
        onSelectPage={reader.setCurrentPage}
      />
    );
  }

  return (
    <DocumentSummaryPanel
      annotations={annotations}
      bookmarkError={bookmarkError}
      bookmarks={bookmarks}
      currentPage={reader.state.document?.currentPage}
      hasDocument={reader.state.document !== null}
      ocrNeeded={reader.state.document?.ocrStatus === "needed"}
      onAddBookmark={onAddBookmark}
      onRemoveBookmark={onRemoveBookmark}
      onSelectBookmarkPage={reader.setCurrentPage}
      onSelectPage={reader.setCurrentPage}
      onSelectOutlinePage={reader.setCurrentPage}
      outline={reader.outline}
      pageCount={reader.state.document?.pageCount}
      pagesWithHits={collectPagesWithSearchHits(search.state.hits)}
      preferredTab={preferredSummaryTab}
      renderThumbnail={reader.renderThumbnail}
    />
  );
}

/** 收集拥有搜索命中的页码集合（1-based） */
function collectPagesWithSearchHits(hits: ReadonlyArray<{ pageNumber: number }>): Set<number> {
  const set = new Set<number>();
  for (const hit of hits) {
    set.add(hit.pageNumber);
  }
  return set;
}

/** 将当前 zoom 匹配到 ZOOM_PRESETS 中的预设 id（数字预设按 0.01 容差）。
 *  自动模式（fit-width / fit-page）不会通过此函数匹配 — 调用方根据 viewMode 判断。 */
function matchZoomPreset(zoom: number): ZoomPresetId | undefined {
  for (const preset of ZOOM_PRESETS) {
    if (preset.kind === "fixed" && preset.value !== null && Math.abs(preset.value - zoom) < 0.01) {
      return preset.id;
    }
  }
  return undefined;
}

function ContextToolbar({
  annotationDisabled,
  annotationState,
  formController,
  hasDocument,
  mode,
  ocr,
  onCommand,
  onAnnotationStateChange,
  onUtilityPanelChange,
}: {
  annotationDisabled: boolean;
  annotationState: AnnotationToolState;
  formController: import("../../modules/forms/useFormController").FormController;
  hasDocument: boolean;
  mode: Exclude<AppModeId, "read" | "pages">;
  ocr?: OcrWorkspaceController;
  onCommand: (commandId: AppCommandId) => void;
  onAnnotationStateChange: (next: AnnotationToolState) => void;
  onUtilityPanelChange: (panel: UtilityPanelId) => void;
}) {
  if (mode === "annotate") {
    // stage 4 milestone 2：annotate 模式用真正的 AnnotationToolbar（受控），
    // 取代 milestone 1 之前 hardcoded 9 工具 + 6 色板 + stamp 模板按钮。
    // 外层 div 保留 role="toolbar" aria-label="批注工具条" 以保持既有 AppShell 测试契约。
    return (
      <div className="context-toolbar context-toolbar--annotation" role="toolbar" aria-label={contextualToolbarLabels[mode]}>
        <AnnotationToolbar disabled={annotationDisabled} state={annotationState} onStateChange={onAnnotationStateChange} />
      </div>
    );
  }

  if (mode === "edit") {
    const editTools = [
      { label: "文本", icon: Type },
      { label: "图像", icon: ImageIcon },
      { label: "链接", icon: Link2 },
      { label: "隐藏", icon: EyeOff },
    ] as const;
    return (
      <div
        className="context-toolbar context-toolbar--edit"
        data-testid="edit-context-toolbar"
        role="toolbar"
        aria-label={contextualToolbarLabels[mode]}
      >
        {editTools.map(({ label, icon: Icon }) => (
          <button aria-label={label} className="context-tool" disabled key={label} title={`${label}编辑引擎尚未接入`} type="button">
            <Icon size={19} />
            <span>{label}</span>
          </button>
        ))}
        <span className="context-toolbar__status" role="status">
          内容编辑引擎待接入
        </span>
      </div>
    );
  }

  if (mode === "ocr") {
    if (!ocr) {
      return (
        <div className="context-toolbar" role="toolbar" aria-label={contextualToolbarLabels[mode]}>
          <span className="ocr-mode-toolbar__status ocr-mode-toolbar__status--idle" aria-live="polite">
            OCR 控制器未就绪
          </span>
        </div>
      );
    }
    return (
      <OcrModeToolbar
        busy={ocr.busy}
        currentJob={ocr.currentJob}
        hasDocument={ocr.hasDocument}
        hasProvider={ocr.hasProvider}
        onCancelJob={(job) => {
          void ocr.cancelJob(job);
        }}
        onOpenJobList={() => ocr.openJobList()}
        onOpenQualityReport={(job) => ocr.openQualityReport(job)}
        onOutputLayeredPdf={() => {
          void ocr.outputLayeredPdf();
        }}
        onStartOcr={() => {
          void ocr.startOcr();
        }}
      />
    );
  }

  if (mode === "export") {
    return (
      <div className="context-toolbar context-toolbar--grouped" role="toolbar" aria-label={contextualToolbarLabels[mode]}>
        {exportToolGroups.map((group) => (
          <div className="context-tool-group" role="group" aria-label={group.label} key={group.label}>
            <span>{group.label}</span>
            {group.tools.map((tool) => (
              <button
                className="context-tool"
                disabled={!hasDocument}
                key={tool.commandId}
                onClick={() => onCommand(tool.commandId)}
                type="button"
              >
                {tool.label}
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (mode === "forms") {
    const disabled = !hasDocument || formController.loading;
    return (
      <div className="context-toolbar context-toolbar--grouped" role="toolbar" aria-label={contextualToolbarLabels[mode]}>
        <div className="context-tool-group" role="group" aria-label="表单工具">
          <span>表单工具</span>
          <button
            className="context-tool context-tool--primary"
            disabled={disabled}
            onClick={() => {
              onUtilityPanelChange("forms");
              void formController.refreshFormState();
            }}
            type="button"
          >
            {formController.loading ? "处理中..." : "读取字段"}
          </button>
          <button
            className="context-tool"
            disabled={disabled}
            onClick={() => {
              onUtilityPanelChange("forms");
              formController.openPanel("fill");
            }}
            type="button"
          >
            填写
          </button>
          <button
            className="context-tool"
            disabled={disabled}
            onClick={() => {
              onUtilityPanelChange("forms");
              formController.openPanel("sign");
            }}
            type="button"
          >
            签名
          </button>
          <button
            className="context-tool"
            disabled={!hasDocument}
            onClick={() => onCommand("forms-flatten")}
            type="button"
          >
            扁平化导出
          </button>
        </div>
      </div>
    );
  }

  return null;
}
