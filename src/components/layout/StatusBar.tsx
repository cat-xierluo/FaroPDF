import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n, setCurrentLanguage } from "../../shared/i18n/useI18n";
import { formatZoom } from "../../modules/reader/readerLabels";
import { displayedZoom, type ReaderState } from "../../modules/reader/readerState";
import type { AppLanguage, PageNumberIndicator } from "../../shared/settings/types";
import type { OcrJobStatus } from "../../shared/ocr/types";
import type { AppModeId } from "./types";
import { commandControlProps } from "../../shared/app/commands";
import { ChevronLeft, ChevronRight } from "./MatrixIcons";

interface StatusPageNavigation {
  enabled: boolean;
  /** 由当前 ReadingSession 的跳页快捷键产生；同一请求只消费一次。 */
  request: number;
  onPage: (page: number) => void;
  onPrevious: () => void;
  onNext: () => void;
}

export interface StatusBarOcrState {
  /** 当前阅读器光标所在页码（0-based 或 1-based，由调用方决定）；null 表示无文档。 */
  cursorPage: number | null;
  /** 当前 OCR 任务状态；"idle" 表示无任务或已结束。 */
  jobStatus: OcrJobStatus | "idle";
}

interface StatusBarProps {
  fileInToolbar?: boolean;
  pageNumberIndicator?: PageNumberIndicator;
  readerState: ReaderState;
  pageNavigation?: StatusPageNavigation;
  /** ISS-NEW-G：当前界面语言（来自 appSettings.language）。 */
  language?: AppLanguage;
  /** ISS-NEW-G：用户点击语言 toggle 时回调（外部持久化到 appSettings）。 */
  onLanguageChange?: (next: AppLanguage) => void;
  /** Current ReadingShell places the language selector in Settings. */
  showLanguageControls?: boolean;
  /**
   * ISS-NEW-G（2026-06-22 收口）：当前 app 模式。当 activeMode === "ocr" 时状态栏切到
   * OCR 模式布局（光标位置 + 状态文字），其余模式仍按 read 模式渲染。
   */
  activeMode?: AppModeId;
  /**
   * ISS-NEW-G（2026-06-22 收口）：OCR 模式专用状态。activeMode === "ocr" 时必传，
   * 其他模式可省略。StatusBar 不直接读 OCR controller — 由 AppShell 计算后注入。
   */
  ocrState?: StatusBarOcrState;
}

const LANGUAGE_OPTIONS: ReadonlyArray<{ id: AppLanguage; label: string }> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
];

export function StatusBar({
  fileInToolbar = false,
  pageNumberIndicator,
  readerState,
  pageNavigation,
  language = "zh-CN",
  onLanguageChange,
  showLanguageControls = true,
  activeMode = "read",
  ocrState,
}: StatusBarProps) {
  const dict = useI18n();
  // ISS-NEW-G（2026-06-22 收口）：StatusBar 内部同步 language prop → i18n runtime，
  // 让单测 / 单组件使用时也能正确查表（不依赖外部 AppShell useEffect）。
  useEffect(() => {
    setCurrentLanguage(language);
  }, [language]);
  const document = readerState.document;
  const zoom = displayedZoom(readerState);
  const viewMode = document?.viewMode ?? readerState.defaults.viewMode;
  const textLayerStatus = document?.textLayerStatus ?? "unknown";
  const fileName = document?.name ?? readerState.loadingFileName ?? "未打开文档";

  const languageToggle = (
    <span className="status-bar__language" aria-label={dict.statusBar.languageToggle}>
      {LANGUAGE_OPTIONS.map((option) => (
        <button
          aria-pressed={language === option.id}
          className={"status-bar__language-toggle" + (language === option.id ? " status-bar__language-toggle--active" : "")}
          data-language={option.id}
          data-testid={`status-bar-language-${option.id}`}
          disabled={!onLanguageChange || language === option.id}
          key={option.id}
          onClick={() => onLanguageChange?.(option.id)}
          title={`切换到${option.label}`}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </span>
  );

  if (activeMode === "ocr") {
    const state: StatusBarOcrState = ocrState ?? { cursorPage: null, jobStatus: "idle" };
    const statusText = state.jobStatus === "idle"
      ? dict.ocrStatusBar.statusIdle
      : dict.ocrStatusBar.statusOptions[state.jobStatus];
    return (
      <footer className="status-bar" data-mode="ocr" data-testid="status-bar">
        <span data-testid="status-bar-ocr-cursor">{dict.ocrStatusBar.cursorPage(state.cursorPage)}</span>
        <span data-testid="status-bar-ocr-status">{dict.ocrStatusBar.statusLabel}{statusText}</span>
        {showLanguageControls && languageToggle}
      </footer>
    );
  }

  return (
    <footer className="status-bar" data-testid="status-bar">
      {!fileInToolbar ? <span className="status-bar__file" data-testid="status-bar-file" title={fileName}>{fileName}</span> : null}
      {document && <>
        {pageNavigation ? <StatusPageControl key={document.documentId}
          navigation={pageNavigation} current={document.currentPage} count={document.pageCount}
          label={dict.statusBar.pageNumber(document.currentPage, document.pageCount, pageNumberIndicator)}
          language={language}/> : <span>{dict.statusBar.pageNumber(document.currentPage, document.pageCount, pageNumberIndicator)}</span>}
        <span>{dict.statusBar.zoom(formatZoom(zoom))}</span>
        <span>{dict.statusBar.viewMode}{dict.reader.viewModeOptions[viewMode]}</span>
        <span>{dict.statusBar.textLayer}{dict.reader.textLayerStatusOptions[textLayerStatus]}</span>
        {document.dirty && <span>{dict.statusBar.save(true)}</span>}
      </>}
      {showLanguageControls && languageToggle}
    </footer>
  );
}

/** 状态栏唯一页码入口。输入稿只属于本次文档；收起时不会再次兑现旧回调。 */
function StatusPageControl({ navigation, current, count, label, language }: {
  navigation: StatusPageNavigation; current: number; count: number; label: string; language: AppLanguage;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const expandedRef = useRef(false);
  const draftRef = useRef<string | null>(null);
  const seenRequest = useRef(navigation.request);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popupId = useId();
  const controlState = { hasDocument: navigation.enabled, currentPage: current, pageCount: count };
  const jump = commandControlProps("go-page-number", controlState);
  const previous = commandControlProps("go-previous-page", controlState);
  const next = commandControlProps("go-next-page", controlState);
  const zh = language === "zh-CN";

  function clearDraft() {
    draftRef.current = null;
    setDraft(null);
  }
  function open() {
    if (jump.disabled) return;
    expandedRef.current = true;
    setExpanded(true);
    input.current?.focus();
    input.current?.select();
  }
  function close(commit: boolean, restoreFocus = false) {
    if (!expandedRef.current) return;
    expandedRef.current = false;
    const value = draftRef.current;
    clearDraft();
    setExpanded(false);
    if (commit && !jump.disabled && value !== null && value.trim()) {
      const parsed = Number(value);
      if (Number.isInteger(parsed)) {
        const target = Math.min(Math.max(parsed, 1), count);
        if (target !== current) navigation.onPage(target);
      }
    }
    if (restoreFocus) trigger.current?.focus();
  }

  useLayoutEffect(() => {
    if (seenRequest.current === navigation.request) return;
    seenRequest.current = navigation.request;
    if (!navigation.enabled) return;
    expandedRef.current = true;
    setExpanded(true);
    input.current?.focus();
    input.current?.select();
  }, [navigation.request, navigation.enabled]);

  useLayoutEffect(() => {
    if (!navigation.enabled && expandedRef.current) {
      expandedRef.current = false;
      draftRef.current = null;
      setDraft(null);
      setExpanded(false);
    }
  }, [navigation.enabled]);

  useLayoutEffect(() => {
    if (expanded && navigation.enabled) {
      input.current?.focus();
      input.current?.select();
    }
  }, [expanded, navigation.enabled]);

  return <div className="status-page-control" data-testid="status-page-control"
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(true);
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (expanded && (event.key === "Escape" || (event.key === "Enter" && event.target === input.current))) {
        event.preventDefault();
        event.stopPropagation();
        close(event.key === "Enter", true);
      }
    }}>
    <button ref={trigger} type="button" className="status-page-control__trigger"
      {...jump} aria-expanded={expanded} aria-controls={expanded ? popupId : undefined}
      aria-label={zh ? "跳转页码" : "Go to page"} aria-keyshortcuts="Meta+L Control+L"
      title={zh ? "跳转页码 (⌘L / Ctrl+L)" : "Go to page (⌘L / Ctrl+L)"}
      onPointerDown={event => { if (expandedRef.current) event.preventDefault(); }}
      onClick={() => expandedRef.current ? close(true, true) : open()}>{label}</button>
    {expanded && navigation.enabled && <div role="group" aria-label={zh ? "页码导航" : "Page navigation"}
      className="status-page-control__popup" id={popupId}>
      <button type="button" {...previous} aria-label={zh ? "上一页" : "Previous page"}
        onPointerDown={event => event.preventDefault()}
        onClick={() => { if (!previous.disabled) { clearDraft(); navigation.onPrevious(); } }}>
        <ChevronLeft aria-hidden="true" size={15}/>
      </button>
      <input ref={input} type="number" inputMode="numeric" min={1} max={count}
        aria-label={zh ? "页码" : "Page number"} value={draft ?? String(current)}
        onFocus={event => event.currentTarget.select()}
        onChange={event => { draftRef.current = event.target.value; setDraft(event.target.value); }}/>
      <span>/ {count}</span>
      <button type="button" {...next} aria-label={zh ? "下一页" : "Next page"}
        onPointerDown={event => event.preventDefault()}
        onClick={() => { if (!next.disabled) { clearDraft(); navigation.onNext(); } }}>
        <ChevronRight aria-hidden="true" size={15}/>
      </button>
    </div>}
  </div>;
}
