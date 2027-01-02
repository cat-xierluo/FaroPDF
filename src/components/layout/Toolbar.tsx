import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Minus,
  PanelLeft,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  X,
} from "./MatrixIcons";
import { useRef, useState, type ChangeEvent, type CSSProperties, type RefObject } from "react";
import type { ReaderController } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import { formatZoom } from "../../modules/reader/readerLabels";
import { displayedZoom } from "../../modules/reader/readerState";
import { commandControlProps, type AppCommandId } from "../../shared/app/commands";
import type { AppModeId, RightPanelId, UtilityPanelId } from "./types";
import "./Toolbar.css";
import { macTitleRegion } from "./DocumentTitlebar";
import { PageGrid } from "../review/ReviewIcons";

interface ToolbarProps {
  /** 冻结模块仍会直接挂载 Toolbar 做单元测试；生产 reading shell 永远传 read。 */
  activeMode: AppModeId;
  onCommand: (commandId: AppCommandId) => void;
  onModeChange: (mode: AppModeId) => void;
  onRightPanelChange?: (panel: RightPanelId) => void;
  onUtilityPanelChange: (panel: UtilityPanelId) => void;
  reader: ReaderController;
  search: TextSearchController;
  utilityPanel: UtilityPanelId;
  onOpenFile?: (file: File) => void | Promise<unknown>;
  onChooseFile?: () => void;
  bookmarked?: boolean;
  onToggleBookmark?: () => void;
  fileField?: RefObject<HTMLInputElement | null>;
  pageField?: RefObject<HTMLInputElement | null>;
  /** 生产 ReadingShell 将页码/翻页移至状态栏；冻结 AppShell 保留旧控件。 */
  pageNavigationInStatus?: boolean;
  /** 仅生产 ReadingShell 接线：整理与阅读布局沿既有状态和守卫。 */
  readingNavigation?: {
    disabled: boolean;
    organizing: boolean;
    canOrganize: boolean;
    onOrganize: () => void;
  };
  searchField?: RefObject<HTMLInputElement | null>;
  searchOpen?: boolean;
  documentTools?: React.ReactNode;
  onNewWorkspace?: () => void;
}

const fileInputStyle: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  opacity: 0,
  // WKWebView otherwise lets this 1px input win hit tests at the edge of neighbouring toolbar buttons.
  pointerEvents: "none",
};

const viewModes = [
  { id: "continuous", label: "连续" },
  { id: "single", label: "单页" },
  { id: "double", label: "双页" },
  { id: "fit-width", label: "适合宽度" },
] as const;

/** 第一阶段唯一生产工具栏：文件、导航、阅读、搜索、设置五区。 */
export function Toolbar(props: ToolbarProps) {
  const {
    onRightPanelChange,
    onUtilityPanelChange,
    reader,
    search,
    utilityPanel,
    onOpenFile,
    readingNavigation,
  } = props;
  const localFile = useRef<HTMLInputElement>(null);
  const localSearch = useRef<HTMLInputElement>(null);
  const fileInputRef = props.fileField ?? localFile;
  const searchInputRef = props.searchField ?? localSearch;
  const cancelJump = useRef(false);
  const document = reader.state.document;
  const zoom = displayedZoom(reader.state);
  const viewMode = document?.viewMode ?? reader.state.defaults.viewMode;
  const [draft, setDraft] = useState<string | null>(null);
  const pageDraft = draft ?? String(document?.currentPage ?? 1);
  const openPdf = onOpenFile ?? reader.openFile;
  const commandState = {
    hasDocument: !!document,
    currentPage: document?.currentPage,
    pageCount: document?.pageCount,
    zoom,
    canGoBack: !!document && !!reader.state.history?.some((visit) => visit.page !== document.currentPage || visit.withinPage),
    canGoForward: !!document && !!reader.state.forwardHistory?.some((visit) => visit.page !== document.currentPage || visit.withinPage),
    canBookmark: !!props.onToggleBookmark,
    canAddTab: !!props.onNewWorkspace,
  };
  const control = (id: AppCommandId) => commandControlProps(id, commandState);

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void openPdf(file);
      event.target.value = "";
    }
  }

  function commitPageDraft() {
    if (!document || control("go-page-number").disabled) return;
    setDraft(null);
    const parsed = Number(pageDraft);
    if (cancelJump.current || !pageDraft.trim() || !Number.isInteger(parsed)) {
      cancelJump.current = false;
      return;
    }
    const target = Math.min(Math.max(parsed, 1), document.pageCount);
    if (target !== document.currentPage) reader.setCurrentPage(target);
  }

  function toggleNavigation() {
    if (readingNavigation?.disabled) return;
    onUtilityPanelChange(utilityPanel === "summary" ? "none" : "summary");
  }

  return (
    <header className="toolbar" data-testid="app-toolbar" data-has-document={!!document}
      >
      <div className="toolbar__section toolbar__section--file" data-section="file" role="group" aria-label="文件">
        <input
          accept="application/pdf,.pdf"
          aria-label="选择本地 PDF 文件"
          onChange={handleFileChange}
          ref={fileInputRef}
          tabIndex={-1}
          style={fileInputStyle}
          type="file" multiple
        />
        <button
          aria-label={document ? "在新标签页打开 PDF" : "打开 PDF"}
          className="tool-button toolbar__open"
          onClick={props.onChooseFile ?? (() => fileInputRef.current?.click())}
          title={document ? "在新标签页打开 PDF (⌘O / Ctrl+O)" : "打开 PDF (⌘O / Ctrl+O)"}
          type="button"
        >
          <FolderOpen aria-hidden="true" size={16} />
          {!document && <span>打开 PDF</span>}
        </button>
      </div>

      {!document && props.onNewWorkspace && <button type="button" className="tool-button toolbar__new-workspace" {...control("file-new-workspace")} onClick={props.onNewWorkspace}
        title="新建空白工作区 (⌘T / Ctrl+T)" aria-label="新建工作区">＋ 新建</button>}
      <div className="toolbar__section toolbar__section--navigation" data-section="navigation" role="group" aria-label="页面导航">
        {readingNavigation ? <div className="toolbar__navigation-entries" role="group" aria-label="布局、整理与综合侧栏">
          <select aria-label="视图模式" title="阅读布局（独立于缩放）"
            className="toolbar__view" {...control("view-mode-select")}
            disabled={control("view-mode-select").disabled || readingNavigation.disabled}
            value={viewMode}
            onChange={event => {
              const mode = event.currentTarget.value;
              if (!readingNavigation.disabled && !control("view-mode-select").disabled &&
                (mode === "continuous" || mode === "single" || mode === "double")) reader.setViewMode(mode);
            }}>
            {viewModes.filter(option => option.id !== "fit-width").map(option =>
              <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          <button type="button" className="compact-button" aria-label="页面整理" title="页面整理（⌘⇧P）"
            {...commandControlProps("view-pages", { hasDocument: !!document, busy: !readingNavigation.canOrganize })}
            aria-pressed={readingNavigation.organizing}
            onClick={() => { if (document && readingNavigation.canOrganize) readingNavigation.onOrganize(); }}>
            <PageGrid aria-hidden="true" size={16}/>
          </button>
          <button type="button" className="compact-button" aria-label="综合侧栏"
            aria-pressed={utilityPanel === "summary"} title="缩略图、大纲、书签与批注"
            {...control("view-summary")} disabled={control("view-summary").disabled || readingNavigation.disabled}
            onClick={toggleNavigation}><PanelLeft aria-hidden="true" size={17}/></button>
        </div> : <>
        <button
          aria-label="缩略图与大纲"
          aria-pressed={utilityPanel === "summary"}
          className="compact-button"
          {...control("view-summary")}
          onClick={toggleNavigation}
          title="缩略图、大纲与书签"
          type="button"
        >
          <PanelLeft aria-hidden="true" size={17} />
        </button>
        </>}
        {props.bookmarked !== undefined && (
          <button
            aria-label={props.bookmarked ? "移除当前页书签" : "添加当前页书签"}
            aria-pressed={!!props.bookmarked}
            className="compact-button"
            {...control("view-add-bookmark")}
            onClick={props.onToggleBookmark}
            title={props.bookmarked ? "移除本机书签 (⌘D / Ctrl+D)" : "添加本机书签 (⌘D / Ctrl+D)"}
            type="button"
          >
            <Bookmark aria-hidden="true" size={16} filled={props.bookmarked} />
          </button>
        )}
        <div className="toolbar__pair toolbar__history" role="group" aria-label="浏览历史">
          <button aria-label="返回上一处" className="compact-button"
            {...control("go-back")}
            onClick={reader.goBack} title="返回上一处 (Alt+←)" type="button">
            <ArrowLeft aria-hidden="true" size={16} />
          </button>
          <button aria-label="前进到下一处" className="compact-button"
            {...control("go-forward")}
            onClick={reader.goForward} title="前进到下一处 (Alt+→)" type="button">
            <ArrowRight aria-hidden="true" size={16} />
          </button>
        </div>
        {!props.pageNavigationInStatus && <>
        <button aria-label="上一页" className="compact-button" {...control("go-previous-page")} onClick={reader.goToPreviousPage} title="上一页" type="button">
          <ChevronLeft aria-hidden="true" size={15} />
        </button>
        <label className="page-control" aria-label="页码跳转">
          <input
            aria-label="页码"
            ref={props.pageField}
            title="跳转页码 (⌘L / Ctrl+L)"
            {...control("go-page-number")}
            inputMode="numeric"
            min={1}
            max={document?.pageCount ?? 1}
            onBlur={commitPageDraft}
            onFocus={(event) => {
              cancelJump.current = false;
              event.currentTarget.select();
            }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && (event.key === "Enter" || event.key === "Escape")) {
                event.preventDefault();
                cancelJump.current = event.key === "Escape";
                event.currentTarget.blur();
              }
            }}
            type="number"
            value={document ? pageDraft : ""}
          />
          <span>{document ? `/ ${document.pageCount}` : "—"}</span>
        </label>
        <button aria-label="下一页" className="compact-button" {...control("go-next-page")} onClick={reader.goToNextPage} title="下一页" type="button">
          <ChevronRight aria-hidden="true" size={15} />
        </button>
        </>}
      </div>

      <div className="toolbar__section toolbar__section--reading" data-section="reading" role="group" aria-label="阅读视图">
        <label className="toolbar__zoom" title="缩放预设">
          <span className="zoom-control" aria-label={`缩放 ${formatZoom(zoom)}`}>{formatZoom(zoom)}<ChevronDown aria-hidden="true" size={13} /></span>
          <select
            aria-label="缩放预设"
            {...control("view-zoom-preset")}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (control("view-zoom-preset").disabled) return;
              if (value === "fit-width" || value === "fit-page") {
                if (value !== "fit-page" || !control("view-fit-page").disabled) reader.setZoomPreset(value);
              } else if (value && (value !== "1" || !control("view-actual-size").disabled)) reader.setZoom(Number(value));
            }}
            value=""
          >
            <option disabled value="">当前 {formatZoom(zoom)}</option>
            <option {...control("view-fit-page")} value="fit-page">适合整页 (⌘9 / Ctrl+9)</option>
            <option value="fit-width">适合宽度</option>
            <option {...control("view-actual-size")} value="1">实际大小 (100%, ⌘0 / Ctrl+0)</option>
            {[0.5, 0.75, 1.25, 1.5, 2, 3, 4].map((value) => (
              <option key={value} value={value}>{value * 100} %</option>
            ))}
          </select>
        </label>
        <div className="toolbar__pair toolbar__steps">
          <button aria-label="缩小" className="compact-button" {...control("view-zoom-out")} onClick={reader.zoomOut} title="缩小" type="button">
            <Minus aria-hidden="true" size={17} />
          </button>
          <button aria-label="放大" className="compact-button" {...control("view-zoom-in")} onClick={reader.zoomIn} title="放大" type="button">
            <Plus aria-hidden="true" size={17} />
          </button>
        </div>
        {!readingNavigation && <select aria-label="视图模式" className="toolbar__view" {...control("view-mode-select")} onChange={(event) => reader.setViewMode(event.target.value as typeof viewMode)} value={viewMode}>
          {viewModes.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>}
        <button aria-label="逆时针旋转" className="compact-button" {...control("view-rotate-counterclockwise")} onClick={reader.rotateCounterClockwise} title="逆时针旋转" type="button">
          <RotateCcw aria-hidden="true" size={15} />
        </button>
        <button aria-label="顺时针旋转" className="compact-button" {...control("view-rotate-clockwise")} onClick={reader.rotateClockwise} title="顺时针旋转" type="button">
          <RotateCw aria-hidden="true" size={15} />
        </button>
      </div>

      {document && props.documentTools}
      <div className="toolbar__section toolbar__section--search" data-section="search" role="group" aria-label="全文搜索">
        <div className="toolbar-search">
          <Search aria-hidden="true" size={15} />
          <input
            aria-label="全文搜索"
            aria-controls={props.searchOpen ? "reader-search-results" : undefined}
            aria-keyshortcuts="Meta+F Control+F"
            ref={searchInputRef}
            disabled={!document}
            onChange={(event) => {
              search.setQuery(event.target.value);
              onRightPanelChange?.("search");
            }}
            onFocus={() => onRightPanelChange?.("search")}
            onClick={() => onRightPanelChange?.("search")}
            spellCheck={false}
            autoComplete="off"
            placeholder={document ? "搜索当前文档" : "打开后搜索"}
            type="search"
            value={search.state.query}
            data-testid="toolbar-search-input"
          />
          {document && search.state.query ? (
            <button
              aria-label="清空搜索"
              title="清空搜索"
              className="toolbar-search__clear"
              onClick={() => {
                search.setQuery("");
                searchInputRef.current?.focus();
              }}
              type="button"
            >
              <X aria-hidden="true" size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {!document && macTitleRegion && <span className="toolbar-drag-space" data-tauri-drag-region={macTitleRegion} aria-hidden="true"/>}
      <div className="toolbar__section toolbar__section--application" data-section="application" role="group" aria-label="应用">
        <button
          aria-label="设置"
          aria-pressed={utilityPanel === "settings"}
          className="compact-button"
          onClick={() => onUtilityPanelChange("settings")}
          title="设置"
          type="button"
        >
          <Settings aria-hidden="true" size={15} />
        </button>
      </div>
    </header>
  );
}
