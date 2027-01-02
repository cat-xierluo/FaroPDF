import type { OpenDocumentRequest } from "../../modules/reader";
import type { TabControls, TabHandle } from "../../modules/reader/documentTabs";
import type { ReaderVisit } from "../../modules/reader/readingPositions";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ReviewContext, useReview } from "../review/useReview";
import { DocumentWorkflowBar, PendingClose, ReviewBar, ReviewModes, ReviewPopup, ReviewPropertyPanel, type DocumentWorkflow, type WorkflowFocusTarget } from "../review/ReviewTools";
import { ReviewSummary } from "../review/ReviewSummary";
import { useBookmarkController } from "../../modules/bookmarks";
import type { OpenDocumentCoordinator, ReaderController } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import type { AppCommandSignal } from "../../shared/app/commands";
import type { ReaderSettingsActions } from "../../modules/settings/sections/GeneralSection";
import { removeRecentFile } from "../../shared/settings/recentFiles";
import { nativeMenuHistoryDepth, publishNativeMenuAvailability } from "../../shared/app/nativeMenuAvailability";
import type { AppSettings } from "../../shared/settings/types";
import { SettingsPanel } from "../../modules/settings/SettingsPanel";
import type { SectionId } from "../../modules/settings/sections";
import { ReaderCanvas } from "./ReaderCanvas";
import { ReaderNavigationPanel, type NavigationTab } from "./ReaderNavigationPanel";
import { SearchResultsPanel } from "./panels/SearchResultsPanel";
import { StatusBar } from "./StatusBar";
import { Toolbar } from "./Toolbar";
import { DocumentTitlebar, macTitleRegion } from "./DocumentTitlebar";
import { useReadingShortcuts } from "./useReadingShortcuts";
import type { UtilityPanelId } from "./types";
import "./ReadingShell.css";
import "../review/Review.css";

const PageBoard = lazy(() => import("../review/PageBoard"));
const ReaderImageExport = lazy(() => import("../../modules/export/ui/ReaderImageExport"));
const ReaderFillSign = lazy(() => import("../../modules/forms/ui/ReaderFillSign"));
const ReaderOcrPanel = lazy(() => import("../../modules/ocr/ui/ReaderOcrPanel"));


interface ReadingShellProps {
  workspace?: {
    active: boolean;
    controls: TabControls;
    register: (handle: TabHandle | null) => void;
    open: (requests: OpenDocumentRequest[]) => void;
    remove: () => void;
    waiting?: string;
  };
  commandSignal?: AppCommandSignal | null;
  onOpenReleaseLog?: () => void;
  onSettingsChange: (settings: AppSettings) => void;
  onUtilityPanelChange: (panel: UtilityPanelId) => void;
  openDocument: OpenDocumentCoordinator;
  reader: ReaderController;
  search: TextSearchController;
  settings: AppSettings;
  utilityPanel: UtilityPanelId;
}

/** 编辑历史、汇总索引和整理稿严格跟随单次文档会话。 */
export function ReadingShell(props: ReadingShellProps) {
  return <ReadingSession key={props.reader.state.document?.documentId ?? "welcome"} {...props} />;
}

function ReadingSession({
  workspace,
  commandSignal,
  onOpenReleaseLog,
  onSettingsChange,
  onUtilityPanelChange,
  openDocument,
  reader,
  search,
  settings,
  utilityPanel,
}: ReadingShellProps) {
  const active = workspace?.active ?? true;
  const parked = useRef<{ target: ReaderVisit; prior?: ReaderVisit; search: typeof search.state.navigationRequest } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [propertyCollapsed, setPropertyCollapsed] = useState(false);
  const [workflow, setWorkflow] = useState<DocumentWorkflow | null>(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [workflowReady, setWorkflowReady] = useState(false);
  const shellRoot = useRef<HTMLDivElement>(null);
  const [navigationTab, setNavigationTab] = useState<NavigationTab>("thumbnails");
  const [beforeSettings, setBeforeSettings] = useState<"summary" | "none">("none");
  const searchField = useRef<HTMLInputElement>(null);
  const [pageJumpRequest, setPageJumpRequest] = useState(0);
  const fileField = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const [settingsSection, setSettingsSection] = useState<SectionId>("general");
  const handledCommandRef = useRef<string | null>(null);
  const document = reader.state.document;
  const bookmarkDocument = document?.fingerprint || document?.path ? document : null;
  const bookmarks = useBookmarkController(bookmarkDocument);
  const currentBookmark = bookmarks.bookmarks.find((item) => item.pageIndex + 1 === document?.currentPage);
  function toggleBookmark() {
    if (!bookmarkDocument) return;
    if (currentBookmark) bookmarks.removeBookmark(currentBookmark.id);
    else bookmarks.addCurrentPage();
  }
  const navigationPanel = utilityPanel === "settings" ? beforeSettings : utilityPanel;
  const desktop = "__TAURI_INTERNALS__" in window;
  const chooseFile = desktop ? () => { if (review.guardDraft()) void openDocument.chooseFile("toolbar"); } : undefined;

  function requestOpen(request: OpenDocumentRequest) {
    if (!review.guardDraft()) return;
    if (workspace) workspace.open([request]);
    else void openDocument.open(request);
  }
  function close() {
    if (workspace) {
      reader.positions?.flush();
      workspace.remove();
    }
    else void openDocument.cancel();
  }
  const recentActions: ReaderSettingsActions = {
    openRecent(entry) {
      if (utilityPanel === "settings") onUtilityPanelChange("none");
      requestOpen({ source: "recent-file", path: entry.path });
    },
    removeRecent(entry) {
      onSettingsChange({ ...settings, recentFiles: removeRecentFile(settings.recentFiles, entry.path) });
    },
    clearRecent() {
      onSettingsChange({ ...settings, recentFiles: [] });
    },
  };

  function closeSearch() {
    setSearchOpen(false);
    main.current?.focus({ preventScroll: true });
  }

  function openSettings(section: SectionId) {
    if (!review.guardDraft()) return;
    if (utilityPanel !== "settings") setBeforeSettings(utilityPanel === "summary" ? "summary" : "none");
    setSettingsSection(section);
    onUtilityPanelChange("settings");
  }

  const summary = navigationPanel === "summary" && navigationTab === "annotations";
  const review = useReview({
    reader, root: main, summary: summary && active, settings: !active || utilityPanel === "settings" || !!workflow, closeSearch, externalBusy: workflowBusy,
    toggleSummary: () => {
      setNavigationTab("annotations");
      onUtilityPanelChange(summary ? "none" : "summary");
    },
  });
  useEffect(() => setPropertyCollapsed(false), [review.propertyType, review.selected?.id]);
  const [leaving, setLeaving] = useState(false);
  const volatile = review.journal.unsaved;
  function chooseWorkflow(next: DocumentWorkflow) {
    if (!active || utilityPanel === "settings" || review.organizing || leaving || reader.state.passwordChallenge ||
      workflowBusy || review.busy || review.journal.unsaved || review.pendingDraft) { review.tell("请先保存或完成当前修改。", true); return; }
    review.dismiss();
    if (review.enabled) review.toggle();
    setSearchOpen(false);
    setWorkflowReady(false);
    setWorkflow(previous => previous === next ? null : next);
  }
  function chooseAnnotation() {
    if (!active || utilityPanel === "settings" || review.organizing || review.busy || leaving ||
      workflowBusy || reader.state.passwordChallenge || !review.journal.ready || !review.guardDraft()) return;
    if (workflow) {
      setWorkflowReady(false);
      setWorkflow(null);
    }
    review.toggle();
  }
  function focusWorkflowTool(target: WorkflowFocusTarget) {
    if (!workflowReady || !active || workflowBusy || review.busy || utilityPanel === "settings") return;
    const item = shellRoot.current?.querySelector<HTMLElement>(`[data-workflow-focus="${target}"]`);
    if (!item?.isConnected) return;
    item.focus({ preventScroll: true });
    item.scrollIntoView?.({ block: "nearest" });
  }
  useEffect(() => {
    if (!active || !workflow || utilityPanel === "settings" || review.organizing || review.busy || leaving) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.isContentEditable || target?.matches("input, select, textarea") ||
        target?.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') ||
        shellRoot.current?.querySelector('[role="alertdialog"]') ||
        workflowBusy || review.pendingDraft || review.journal.unsaved) return;
      event.preventDefault();
      setWorkflowReady(false);
      setWorkflow(null);
    }
    window.document.addEventListener("keydown", escape);
    return () => window.document.removeEventListener("keydown", escape);
  }, [active, workflow, utilityPanel, review.organizing, review.busy, leaving, workflowBusy, review.pendingDraft, review.journal.unsaved]);

  function allowed() {
    if (workflowBusy) { review.tell("请先完成或放弃当前文档工具的修改。", true); return false; }
    if (review.busy || leaving) return false;
    if (review.organizing) review.tell("请先返回阅读。要合并 PDF，请使用“插入 PDF”。");
    else if (review.boardDirty) review.tell("整理稿仍保留，请返回页面整理并另存或放弃后再换文档。", true);
    else if (review.pendingDraft) review.tell("请先保存或取消正在编辑的批注。");
    else if (volatile) review.tell("本机批注未保存。请先另存副本，再关闭当前 PDF。", true);
    else return true;
    return false;
  }
  useLayoutEffect(() => openDocument.guardOpen?.(allowed));
  useLayoutEffect(() => {
    if (!workspace) return;
    workspace.register({
      allowSwitch() {
        if (!active || !allowed()) return false;
        if (document) {
          parked.current = {
            target: { page: document.currentPage, point: reader.positions?.capture() },
            prior: reader.state.positionRequest, search: search.state.navigationRequest,
          };
          reader.positions?.flush();
          review.dismiss();
          window.getSelection()?.removeAllRanges();
        }
        return true;
      },
      close() {
        if (utilityPanel === "settings" || review.organizing || review.busy || leaving || workflowBusy || !review.guardDraft()) return;
        if (review.boardDirty) {
          review.openBoard();
          review.tell("请先另存或放弃页面整理稿。");
          return;
        }
        if (volatile) setLeaving(true);
        else if (allowed()) close();
      },
      choose(menu) {
        if (!active || utilityPanel === "settings" || !allowed()) return;
        if (menu || desktop) void openDocument.chooseFile(menu ? "native-menu" : "toolbar");
        else fileField.current?.click();
      },
    });
    return () => workspace.register(null);
  });
  function showResults() {
    if (!review.guardDraft()) return;
    if (workflowBusy) { review.tell("请先完成当前工具的编辑或导出。", true); return; }
    setWorkflow(null);
    if (review.propertyOpen) review.choose("pointer");
    setSearchOpen(true);
  }

  const readingBlocked = !active || utilityPanel === "settings" || review.organizing || leaving || review.busy || !!review.pendingDraft || !!workflow;
  const pageNavigationEnabled = !readingBlocked && !workflowBusy && !reader.state.passwordChallenge;
  const leftNavigationBlocked = !active || utilityPanel === "settings" || review.organizing || leaving ||
    review.busy || !!review.pendingDraft || workflowBusy || !!reader.state.passwordChallenge;
  const canOrganize = !leftNavigationBlocked && !workflow;
  useReadingShortcuts({
    reader, search, requestPageJump: () => {
      if (pageNavigationEnabled && document) setPageJumpRequest(value => value + 1);
    }, searchField, searchOpen, settingsOpen: readingBlocked,
    showSearch: showResults, closeSearch,
    toggleBookmark,
    openFile: chooseFile ?? (() => fileField.current?.click()),
  });

  useEffect(() => {
    if (!document) {
      setSearchOpen(false);
      setNavigationTab("thumbnails");
      setBeforeSettings("none");
      if (utilityPanel === "summary" || utilityPanel === "view") onUtilityPanelChange("none");
    }
  }, [document, onUtilityPanelChange, utilityPanel]);

  useEffect(() => {
    const id = commandSignal?.id;
    if (!id) return;
    const signalKey = `${id}:${commandSignal.nonce}`;
    if (handledCommandRef.current === signalKey) return;
    handledCommandRef.current = signalKey;
    // 信号只消费一次：已失焦/阻塞的命令不在恢复后重新执行。
    if (!active || review.organizing || leaving || review.busy || review.pendingDraft || workflowBusy || reader.state.passwordChallenge) return;
    if (id === "help-about") {
      openSettings("about");
      return;
    }
    if (utilityPanel === "settings" || !document || workflow) return;
    if (id === "go-first-page" && document.currentPage > 1) {
      reader.goToFirstPage();
    } else if (id === "go-last-page" && document.currentPage < document.pageCount) {
      reader.goToLastPage();
    } else if (id.startsWith("go-history-")) {
      const index = Number(id.slice(-1));
      if (index >= 1 && index <= 5 && reader.state.history?.[index - 1]) reader.goToHistory(index);
    }
  }, [commandSignal?.id, commandSignal?.nonce, onUtilityPanelChange, reader, utilityPanel]);

  const searchHits = useMemo(() => search.state.hits.map((hit) => ({
    id: hit.id,
    pageNumber: hit.pageNumber,
    lineNumber: hit.matchIndex + 1,
    snippet: hit.snippet,
  })), [search.state.hits]);
  const showNavigation = navigationPanel === "summary" && document !== null;
  const showSearch = searchOpen && document !== null;
  const showProperties = !!document && review.propertyOpen && !workflow;
  const showRight = showSearch || showProperties || !!workflow;

  // ISS-UX-12：原生「前往」菜单项随当前会话的文档与浏览历史启用/禁用；
  // 非活动标签不上报，避免后台会话覆盖前台菜单状态。
  const historyDepth = nativeMenuHistoryDepth(reader.state.history);
  useEffect(() => {
    if (!active) return;
    void publishNativeMenuAvailability({ hasDocument: document !== null, historyDepth }).catch(() => undefined);
  }, [active, document !== null, historyDepth]);

  if (!active) return null;
  const saved = parked.current;
  const restored = saved && saved.prior === reader.state.positionRequest && saved.target.page === document?.currentPage;
  const tabs = workspace?.controls;
  const title = document?.name ?? tabs?.tabs.find(t => t.id === tabs.active)?.name;
  function batch(files: FileList) {
    if (review.pendingDraft) { review.guardDraft(); return true; }
    if (!workspace || review.organizing || workflowBusy || files.length < 2) return false;
    const requests = Array.from(files).filter(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name))
      .map(file => ({ file, source: document ? "toolbar" as const : "welcome" as const }));
    if (requests.length) workspace.open(requests);
    return true;
  }
  return (
    <ReviewContext.Provider value={review}>
    <div ref={shellRoot} className="app-shell reading-shell" data-active-mode="read" data-mac-titlebar={macTitleRegion}
      onChangeCapture={e => {
        const input = e.target;
        if (input instanceof HTMLInputElement && input.type === "file" && input.files && batch(input.files)) {
          e.stopPropagation();
          input.value = "";
        }
      }}
      onDropCapture={e => {
        if (batch(e.dataTransfer.files)) { e.preventDefault(); e.stopPropagation(); }
      }}
      role="application" aria-label="FaroPDF PDF 工作台">
      {title && <DocumentTitlebar name={title} tabs={tabs} busy={review.busy || review.organizing}
        onClose={() => {
          if (!review.guardDraft()) return;
          if (workflowBusy) { review.tell("请先完成或放弃当前文档工具的修改。", true); return; }
          if (review.boardDirty) { review.openBoard(); review.tell("请先另存或放弃页面整理稿。"); return; }
          if (volatile) setLeaving(true);
          else close();
        }}/>}
      <Toolbar
        activeMode="read"
        documentTools={<ReviewModes hasDocument={!!document} workflow={workflow} onWorkflow={chooseWorkflow} blocked={workflowBusy} navigationInToolbar
          primaryModes={{ blocked: leftNavigationBlocked, workflowBlocked: review.journal.unsaved, onAnnotate: chooseAnnotation }}/>}
        onNewWorkspace={tabs ? () => { if (review.guardDraft()) tabs.add(); } : undefined}
        fileField={fileField}
        onChooseFile={chooseFile}
        searchField={searchField}
        pageNavigationInStatus
        readingNavigation={{
          disabled: leftNavigationBlocked,
          organizing: review.organizing,
          canOrganize,
          onOrganize: () => { if (canOrganize && review.guardDraft()) review.openBoard(); },
        }}
        searchOpen={showSearch}
        bookmarked={!!currentBookmark}
        onToggleBookmark={bookmarkDocument ? toggleBookmark : undefined}
        onCommand={() => undefined}
        onModeChange={() => undefined}
        onOpenFile={(file) => requestOpen({ source: "toolbar", file })}
        onRightPanelChange={(panel) => panel === "search" ? showResults() : closeSearch()}
        onUtilityPanelChange={(panel) => {
          if (panel === "settings") openSettings("general");
          else onUtilityPanelChange(panel);
        }}
        reader={reader}
        search={search}
        utilityPanel={utilityPanel}
      />
      {document && !workflow && <ReviewBar/>}
      {document && workflow && <DocumentWorkflowBar workflow={workflow} ready={workflowReady}
        blocked={leftNavigationBlocked} onFocus={focusWorkflowTool}/>}
      {document && review.journal.pendingLegacyCount > 0 && (
        <div className="reading-notice" role="status">
          <span>发现 {review.journal.pendingLegacyCount} 条可能对应的旧版批注。请确认这是原 PDF，再恢复到本文件。</span>
          <button type="button" onClick={() => review.journal.decideLegacy(true)}>恢复旧版批注</button>
          <button type="button" onClick={() => review.journal.decideLegacy(false)}>暂不恢复</button>
        </div>
      )}
      {document && review.journal.error && (review.enabled || review.journal.unsaved || summary) &&
        <div role="alert" className="reading-notice">{review.journal.error}</div>}
      {openDocument.pickerError ? (
        <div className="reading-notice" role="alert">
          <span>{openDocument.pickerError}</span>
          <button type="button" onClick={openDocument.clearPickerError}>关闭提示</button>
        </div>
      ) : null}
      {document && bookmarks.errorMessage ? (
        <div className="reading-notice" role="alert">无法读写本机书签，请检查本机存储空间和权限。</div>
      ) : null}
      <div
        className="reading-workspace"
        data-layout={`${showNavigation ? "left" : "no-left"}-${showRight ? "right" : "no-right"}`}
        style={{
          gridTemplateColumns: `${showNavigation ? "var(--navigation-width) " : ""}minmax(0, 1fr)${showRight ? showProperties && propertyCollapsed ? " 48px" : " var(--results-width)" : ""}`,
        }}
      >
        {showNavigation ? (
          <ReaderNavigationPanel
            annotations={<ReviewSummary/>}
            tab={navigationTab}
            bookmarks={bookmarks}
            onToggleBookmark={bookmarkDocument ? toggleBookmark : undefined}
            onTabChange={setNavigationTab}
            onClose={() => onUtilityPanelChange("none")}
            reader={reader}
          />
        ) : null}
        <div className="reading-workspace__main" ref={main} tabIndex={-1}>
          <ReaderCanvas
            onChooseFile={desktop ? () => void openDocument.chooseFile(reader.state.status === "error" ? "error-retry" : "welcome") : undefined}
            findTextRects={reader.findTextRects}
            getPageLinks={reader.getPageLinks}
            onCancelOpen={close}
            onClearRecent={recentActions.clearRecent}
            onOpenFile={(file) => requestOpen({ source: reader.state.status === "error" ? "error-retry" : "welcome", file })}
            onOpenRecent={recentActions.openRecent}
            onPageNavigate={utilityPanel === "settings" || review.organizing ? undefined : reader.setCurrentPage}
            onPageVisible={reader.reportVisiblePage}
            positions={reader.positions}
            onZoomComputed={reader.reportMeasuredZoom}
            onPointerZoom={review.busy || workflowBusy || utilityPanel === "settings" || review.organizing ? undefined : reader.setZoom}
            onRequestOcr={document ? () => chooseWorkflow("ocr") : undefined}
            onRemoveFailedRecent={openDocument.failedRecentPath ? () => {
              onSettingsChange({ ...settings, recentFiles: removeRecentFile(settings.recentFiles, openDocument.failedRecentPath!) });
              openDocument.clearFailedRecent();
              close();
            } : undefined}
            onRemoveRecent={recentActions.removeRecent}
            onRetryTextProbe={reader.retryPageTextLayer}
            onSubmitPassword={reader.submitPassword}
            onCancelPassword={workspace ? close : reader.cancelPassword}
            openLoading={openDocument.loading ?? (workspace?.waiting ? { fileName: workspace.waiting, stage: "reading" } : null)}
            readerState={restored ? { ...reader.state, positionRequest: saved.target } : reader.state}
            recentFiles={settings.recentFiles}
            renderPageToCanvas={reader.renderPageToCanvas}
            renderTextLayer={reader.renderTextLayer}
            searchQuery={search.state.query}
            searchState={saved?.search && saved.search === search.state.navigationRequest
              ? { ...search.state, navigationRequest: undefined } : search.state}
          />
        </div>
        {workflow && document ? <Suspense fallback={<aside className="reading-workspace__search" role="status">正在加载文档工具…</aside>}>
          {workflow === "ocr" && <ReaderOcrPanel reader={reader} settings={settings} onToolsReady={setWorkflowReady}
            onOpen={path => { setWorkflow(null); requestOpen({ source: "toolbar", path }); }}
            onClose={() => setWorkflow(null)} onSettings={() => openSettings("ocr")}/>}
          {workflow === "images" && <ReaderImageExport reader={reader} onToolsReady={setWorkflowReady} marks={review.journal.local} onBusyChange={setWorkflowBusy} onClose={() => setWorkflow(null)}/>}
          {workflow === "forms" && <ReaderFillSign reader={reader} onToolsReady={setWorkflowReady} onBusyChange={setWorkflowBusy} onClose={() => setWorkflow(null)}/>}
        </Suspense> : showProperties ? <ReviewPropertyPanel collapsed={propertyCollapsed} onCollapse={() => setPropertyCollapsed(v => !v)}/> : showSearch ? (
          <aside className="reading-workspace__search" aria-label="搜索侧栏" id="reader-search-results">
            <SearchResultsPanel
              activeHitId={search.state.activeHitId ?? null}
              errorMessage={search.state.errorMessage}
              indexingProgress={{
                active: search.state.status === "indexing",
                indexed: search.state.indexedPageIndexes.length,
                total: document?.pageCount ?? 0,
              }}
              onClose={closeSearch}
              externalQuery
              onIndexMore={search.indexMore}
              onJumpNext={search.selectNextHit}
              onJumpPrevious={search.selectPreviousHit}
              onSelectHit={search.selectHit}
              onStopIndexing={search.stopIndexing}
              ocrHint={search.state.ocrHint ?? undefined}
              query={search.state.query}
              results={searchHits}
            />
          </aside>
        ) : null}
      </div>
      <StatusBar
        fileInToolbar={!!title}
        pageNumberIndicator={settings.pageNumberIndicator}
        language={settings.language}
        showLanguageControls={false}
        readerState={reader.state}
        pageNavigation={{
          enabled: pageNavigationEnabled,
          request: pageJumpRequest,
          onPage: reader.setCurrentPage,
          onPrevious: reader.goToPreviousPage,
          onNext: reader.goToNextPage,
        }}
      />
      <SettingsPanel
        initialSection={settingsSection}
        onOpenReleaseLog={onOpenReleaseLog ? () => { onUtilityPanelChange(document ? beforeSettings : "none"); onOpenReleaseLog(); } : undefined}
        readerActions={recentActions}
        onClose={() => onUtilityPanelChange(document ? beforeSettings : "none")}
        onSettingsChange={onSettingsChange}
        open={utilityPanel === "settings"}
        settings={settings}
      />
      {document && <>
        <ReviewPopup/>
        {!review.organizing && (review.notice || review.busy) && <div className="review-toast"
          role={review.notice?.error ? "alert" : "status"}>{review.generating ? "正在生成副本…" : review.busy ? "正在另存…" : review.notice?.text}
          {review.generating && <button type="button" onClick={review.cancelOutput}>取消生成</button>}
          {review.notice?.error && <button type="button" onClick={() => review.tell("")}>关闭</button>}</div>}
        {leaving && <PendingClose stay={() => setLeaving(false)} close={close}/>}
        {review.boardUsed && <Suspense fallback={<div className="review-toast" role="status">正在载入页面整理…</div>}>
          <PageBoard/>
        </Suspense>}
      </>}
    </div>
    </ReviewContext.Provider>
  );
}
