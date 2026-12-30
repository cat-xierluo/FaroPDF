import { useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ChevronLeft, ChevronRight, X } from "../MatrixIcons";
import "./SearchResultsPanel.css";

export interface SearchHitItem {
  id: string;
  /** 1-based 页码 */
  pageNumber: number;
  /** 行号（1-based，仅展示；非匹配必填） */
  lineNumber: number;
  /** 命中片段（关键词已包含其中） */
  snippet: string;
}

export interface SearchResultsPanelProps {
  /** 生产阅读器在工具栏提供唯一输入框，独立面板仍可自行接收输入。 */
  externalQuery?: boolean;
  query?: string;
  results?: ReadonlyArray<SearchHitItem>;
  activeHitId?: string | null;
  onChangeQuery?: (query: string) => void;
  onSelectHit?: (hitId: string) => void;
  onJumpPrevious?: () => void;
  onJumpNext?: () => void;
  errorMessage?: string;
  ocrHint?: { visible: boolean; message: string; actionLabel: string };
  onRequestOcr?: () => void;
  /**
   * ISS-RDR-03：全卷索引进度。active=true 后台索引中（显示停止入口）；
   * active=false 且 indexed<total 显示「继续索引」恢复入口。
   */
  indexingProgress?: { indexed: number; total: number; active: boolean };
  /** ISS-RDR-03：停止后台续索引（保留已索引结果） */
  onStopIndexing?: () => void;
  /** ISS-RDR-03：恢复 / 手动续索引到全卷 */
  onIndexMore?: () => void;
  /** 收起右栏，保留已输入的搜索词。 */
  onClose?: () => void;
}

function highlightSnippet(snippet: string, query: string): ReactElement {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    return <>{snippet}</>;
  }
  // 当前本地高亮实现。
  const lower = snippet.toLowerCase();
  const needle = trimmed.toLowerCase();
  const segments: Array<{ text: string; matched: boolean }> = [];
  let cursor = 0;
  while (cursor < snippet.length) {
    const found = lower.indexOf(needle, cursor);
    if (found === -1) {
      segments.push({ text: snippet.slice(cursor), matched: false });
      break;
    }
    if (found > cursor) {
      segments.push({ text: snippet.slice(cursor, found), matched: false });
    }
    segments.push({ text: snippet.slice(found, found + needle.length), matched: true });
    cursor = found + needle.length;
  }
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark key={index} className="search-panel__hit-mark" data-testid="search-hit-mark">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function SearchResultsPanel({
  externalQuery = false,
  query = "",
  results = [],
  activeHitId = null,
  onChangeQuery,
  onSelectHit,
  onJumpPrevious,
  onJumpNext,
  errorMessage,
  ocrHint,
  onRequestOcr,
  indexingProgress,
  onStopIndexing,
  onIndexMore,
  onClose,
}: SearchResultsPanelProps): ReactElement {
  const hitCount = results.length;
  const activeIndex = useMemo(
    () => (activeHitId ? results.findIndex((hit) => hit.id === activeHitId) : -1),
    [activeHitId, results],
  );
  const close = (
    <button aria-label="关闭搜索结果" className="search-panel__query-close"
      data-testid="search-results-close" onClick={onClose} title="关闭搜索结果 (Esc)" type="button">
      <X size={15} aria-hidden="true" />
    </button>
  );

  return (
    <section className="search-panel" data-testid="search-results-panel" aria-label="搜索结果">
      {/* 段 1：header */}
      <header className="search-panel__header">
        <div className="search-panel__header-nav" aria-label="搜索命中导航" role="toolbar">
          <button aria-label="上一个命中" disabled={hitCount === 0} onClick={() => onJumpPrevious?.()} title="上一个命中 (Shift+Enter)" type="button">
            <ChevronLeft aria-hidden="true" size={14} />
          </button>
          <button aria-label="下一个命中" disabled={hitCount === 0} onClick={() => onJumpNext?.()} title="下一个命中 (Enter)" type="button">
            <ChevronRight aria-hidden="true" size={14} />
          </button>
        </div>
        <span aria-live="polite" aria-atomic="true" className="search-panel__summary">
          {externalQuery && activeIndex >= 0 ? <span>{activeIndex + 1} / </span> : "已找到 "}
          <span className="search-panel__count" data-testid="search-results-count">{hitCount}</span> 项
        </span>
        {externalQuery ? close : null}
      </header>

      {/* 段 2：输入框 + X 关闭 */}
      {!externalQuery ? <div className="search-panel__query">
        <input
          aria-label="搜索关键词"
          className="search-panel__query-input"
          data-testid="search-results-query"
          onChange={(event) => onChangeQuery?.(event.target.value)}
          placeholder="输入关键词..."
          type="search"
          value={query}
        />
        {close}
      </div> : null}

      {/* 段 2.5：全卷索引进度（ISS-RDR-03）——索引中可停止；停在全卷前可恢复。
          索引完成后（indexed ≥ total）不渲染，避免常驻噪音。 */}
      {query.trim() && indexingProgress && indexingProgress.indexed < indexingProgress.total ? (
        <div className="search-panel__index-progress" data-testid="search-index-progress">
          <span data-testid="search-index-count">
            {indexingProgress.active ? "索引中" : "已索引"} {indexingProgress.indexed} / {indexingProgress.total} 页
          </span>
          <div
            aria-hidden="true"
            className="search-panel__index-progress-bar"
            data-testid="search-index-progress-bar"
            style={{
              background: "var(--border)",
              borderRadius: 999,
              flex: 1,
              height: 4,
              minWidth: 48,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                background: "currentColor",
                borderRadius: 999,
                height: "100%",
                opacity: 0.6,
                transition: "width 120ms linear",
                width: `${Math.round((indexingProgress.indexed / indexingProgress.total) * 100)}%`,
              }}
            />
          </div>
          {indexingProgress.active ? (
            <button
              aria-label="停止索引"
              data-testid="search-index-stop"
              onClick={() => onStopIndexing?.()}
              type="button"
            >
              停止
            </button>
          ) : (
            <button
              aria-label={errorMessage ? "重试读取失败的页面" : "继续索引全卷"}
              data-testid="search-index-more"
              onClick={() => onIndexMore?.()}
              type="button"
            >
              {errorMessage ? "重试" : "继续索引"}
            </button>
          )}
        </div>
      ) : null}

      {/* 部分页面不可检索时，提示与可点击的文字页命中同时保留。 */}
      {errorMessage ? (
        <div className="search-panel__ocr-hint" role="status">{errorMessage}</div>
      ) : ocrHint?.visible ? (
        <div className="search-panel__ocr-hint">
          <p>{ocrHint.message}</p>
          {onRequestOcr ? <button type="button" onClick={onRequestOcr}>{ocrHint.actionLabel}</button> : null}
        </div>
      ) : null}
      {hitCount === 0 && !ocrHint?.visible && !errorMessage ? (
        <p className="search-panel__empty" data-testid="search-results-empty">
          {!query.trim() ? "在上方输入关键词开始搜索" : indexingProgress?.active ? "正在搜索…" : "暂无命中"}
        </p>
      ) : null}
      {hitCount > 0 ? (
        <SearchHits query={query} results={results} activeIndex={activeIndex} onSelect={onSelectHit} />
      ) : null}

      {/* 段 4：footer — 回到第 1 项 + 页码导航 */}
      {!externalQuery && hitCount > 0 ? (
        <footer aria-hidden="true" className="search-panel__footer">
          <button
            className="search-panel__footer-button search-panel__footer-button--primary"
            data-testid="search-results-jump-first"
            disabled={hitCount === 0}
            onClick={() => {
              const first = results[0];
              if (first) onSelectHit?.(first.id);
            }}
            type="button"
          >
            回到第 1 项
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              aria-label="上一个命中"
              className="search-panel__footer-button"
              data-testid="search-results-prev"
              disabled={hitCount === 0}
              onClick={() => onJumpPrevious?.()}
              type="button"
            >
              <ChevronLeft size={12} aria-hidden="true" />
            </button>
            <span data-testid="search-results-position">
              {activeIndex >= 0 ? `${activeIndex + 1} / ${hitCount}` : `0 / ${hitCount}`}
            </span>
            <button
              aria-label="下一个命中"
              className="search-panel__footer-button"
              data-testid="search-results-next"
              disabled={hitCount === 0}
              onClick={() => onJumpNext?.()}
              type="button"
            >
              <ChevronRight size={12} aria-hidden="true" />
            </button>
          </div>
        </footer>
      ) : null}
    </section>
  );
}

// 结果按页号和命中位置排好序。分组标题和正文行都计入总高度，跳到窗口外
// 的命中时可直接算位置，无需先挂载或测量前面的所有按钮。
const RESULT_HEIGHT = 76;
const PAGE_LABEL_HEIGHT = 32;

function searchLayout(results: readonly SearchHitItem[]) {
  let height = 0;
  const counts = new Map<number, number>();
  const rows = results.map((hit, index) => {
    const top = height;
    const heading = results[index - 1]?.pageNumber !== hit.pageNumber;
    if (heading) height += PAGE_LABEL_HEIGHT;
    height += RESULT_HEIGHT;
    counts.set(hit.pageNumber, (counts.get(hit.pageNumber) ?? 0) + 1);
    return { top, bottom: height, heading, hit, index };
  });
  return { height, rows, counts };
}

function SearchHits({ query, results, activeIndex, onSelect }: {
  query: string;
  results: readonly SearchHitItem[];
  activeIndex: number;
  onSelect?: (id: string) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(720);
  const layout = useMemo(() => searchLayout(results), [results]);
  const target = layout.rows[activeIndex];

  useLayoutEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !target || !element.clientHeight) return;
    if (target.top < element.scrollTop) element.scrollTop = target.top;
    else if (target.bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = target.bottom - element.clientHeight;
    }
    setTop(element.scrollTop);
  }, [target?.top, target?.bottom, target?.hit.id, height, query]);

  const buffer = RESULT_HEIGHT * 2;
  const start = Math.max(0, Math.min(top, layout.height - height) - buffer);
  let first = 0;
  let last = layout.rows.length;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (layout.rows[middle].bottom <= start) first = middle + 1;
    else last = middle;
  }
  while (last < layout.rows.length && layout.rows[last].top < start + height + buffer * 2) last++;
  const before = layout.rows[first]?.top ?? 0;
  const after = layout.height - (layout.rows[last - 1]?.bottom ?? 0);

  return (
    <ol ref={list} className="search-panel__hits" aria-label="搜索命中列表"
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}>
      {before > 0 && <li aria-hidden="true" style={{ height: before }} />}
      {layout.rows.slice(first, last).map(({ index, hit, heading }) => (
        <li key={hit.id} className="search-panel__page-group" aria-posinset={index + 1} aria-setsize={results.length}>
          {heading && (
            <header className="search-panel__page-header" style={{ height: PAGE_LABEL_HEIGHT }}>
              <span>第 {hit.pageNumber} 页</span>
              <span>{layout.counts.get(hit.pageNumber)} 处</span>
            </header>
          )}
          <button
            aria-pressed={index === activeIndex}
            aria-label={`第 ${hit.pageNumber} 页，${hit.snippet}`}
            title={hit.snippet}
            className={"search-panel__hit" + (index === activeIndex ? " search-panel__hit--active" : "")}
            data-hit-id={hit.id}
            data-testid="search-results-item"
            style={{ height: RESULT_HEIGHT }}
            onClick={() => onSelect?.(hit.id)}
            type="button"
          >
            <span className="search-panel__hit-line">Line {hit.lineNumber}</span>
            <span className="search-panel__hit-snippet">{highlightSnippet(hit.snippet, query)}</span>
          </button>
        </li>
      ))}
      {after > 0 && <li aria-hidden="true" style={{ height: after }} />}
    </ol>
  );
}
