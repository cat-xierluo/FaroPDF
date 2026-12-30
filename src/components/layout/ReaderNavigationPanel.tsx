import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Bookmark, ChevronDown, ChevronRight, GalleryVertical, ListTree, X } from "./MatrixIcons";
import type { BookmarkController } from "../../modules/bookmarks";
import type { ReaderController } from "../../modules/reader";
import type { OutlineNode } from "../../shared/pdf/reader";
import "./ReaderNavigationPanel.css";
import { Notes } from "../review/ReviewIcons";

const navigationTabs = [
  { id: "thumbnails", label: "缩略图", icon: GalleryVertical },
  { id: "outline", label: "大纲", icon: ListTree },
  { id: "bookmarks", label: "书签", icon: Bookmark },
  { id: "annotations", label: "批注", icon: Notes },
] as const;

export type NavigationTab = (typeof navigationTabs)[number]["id"];

interface ReaderNavigationPanelProps {
  onClose: () => void;
  reader: ReaderController;
  tab: NavigationTab;
  bookmarks: BookmarkController;
  annotations?: ReactElement;
  onToggleBookmark?: () => void;
  onTabChange: (next: NavigationTab) => void;
}

export function ReaderNavigationPanel({ onClose, reader, tab, onTabChange, bookmarks, onToggleBookmark, annotations }: ReaderNavigationPanelProps) {
  const doc = reader.state.document;
  const availableTabs = annotations ? navigationTabs : navigationTabs.slice(0, 3);
  const tabs = useRef<HTMLDivElement>(null);
  return (
    <aside className="reader-navigation" aria-label="阅读导航" data-testid="reader-navigation-panel">
      <header className="reader-navigation__header">
        <div className="reader-navigation__tabs" role="tablist" aria-label="阅读导航类型" ref={tabs}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const index = availableTabs.findIndex((item) => item.id === tab);
            const delta = event.key === "ArrowRight" ? 1 : -1;
            const next = availableTabs[(index + delta + availableTabs.length) % availableTabs.length].id;
            onTabChange(next);
            tabs.current?.querySelector<HTMLButtonElement>("#reader-tab-" + next)?.focus();
          }}>
          {availableTabs.map(({ id, label, icon: Icon }) => (
            <button id={"reader-tab-" + id} key={id} aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1} title={label} onClick={() => onTabChange(id)} role="tab" type="button">
              <Icon aria-hidden="true" size={15} />
              {label}
            </button>
          ))}
        </div>
        <button aria-label="关闭阅读导航" className="reader-navigation__close" onClick={onClose} title="关闭阅读导航" type="button">
          <X aria-hidden="true" size={15} />
        </button>
      </header>
      {doc && (
        <div className="reader-navigation__content" role="tabpanel" aria-labelledby={"reader-tab-" + tab}>
          {tab === "annotations" ? annotations : tab === "thumbnails" ? (
            <Thumbnails key={doc.documentId} count={doc.pageCount} current={doc.currentPage}
              render={reader.renderThumbnail} onNavigate={reader.setCurrentPage} />
          ) : tab === "bookmarks" ? (
            <Bookmarks key={doc.documentId} current={doc.currentPage} onNavigate={reader.setCurrentPage}
              controller={bookmarks} onToggle={onToggleBookmark} />
          ) : reader.outline.length > 0 ? (
            <Outline key={doc.documentId} nodes={reader.outline} current={doc.currentPage} onNavigate={reader.setCurrentPage} />
          ) : (
            <div className="reader-navigation__empty">
              <ListTree aria-hidden="true" size={34} />
              <p>此 PDF 没有内置大纲。</p>
              <button type="button" onClick={() => onTabChange("thumbnails")}>查看页面缩略图</button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

type Navigation = { current: number; onNavigate: (page: number) => void };

function Bookmarks({ current, onNavigate, controller, onToggle }: Navigation & {
  controller: BookmarkController;
  onToggle?: () => void;
}) {
  const { bookmarks, removeBookmark } = controller;
  const marked = bookmarks.some((item) => item.pageIndex + 1 === current);
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [current, marked]);
  return (
    <>
      <div className="reader-navigation__mark">
        <button disabled={!onToggle} onClick={onToggle} type="button" aria-pressed={marked}>
          <Bookmark size={14} filled={marked} aria-hidden="true" />
          {marked ? "移除" : "添加"}第 {current} 页书签
        </button>
        <span>{onToggle ? "仅存本机，原 PDF 不变" : "无法识别此文档，书签不可用"}</span>
      </div>
      {bookmarks.length ? (
        <ol className="reader-navigation__bookmarks" aria-label="我的书签">
          {bookmarks.map((item) => {
            const page = item.pageIndex + 1;
            const selected = current === page;
            return (
              <li key={item.id} ref={selected ? active : undefined}>
                <button type="button" aria-current={selected ? "page" : undefined}
                  aria-label={"跳到书签第 " + page + " 页"} onClick={() => onNavigate(page)}>
                  <Bookmark size={14} aria-hidden="true" />
                  {item.label}
                </button>
                <button type="button" aria-label={"删除第 " + page + " 页书签"} title="移除书签"
                  onClick={() => removeBookmark(item.id)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="reader-navigation__empty">
          <Bookmark size={32} aria-hidden="true" />
          <p>暂时没有书签</p>
          {onToggle && <span>按 {/Mac/.test(navigator.platform) ? "⌘D" : "Ctrl+D"} 标记当前页</span>}
        </div>
      )}
    </>
  );
}

type RenderThumbnail = ReaderController["renderThumbnail"];
const ROW_HEIGHT = 192;
const OVERSCAN = 2;

/** 固定每行的可用空间，纸张在行内等比缩放。全卷仅挂可见行及两端少量预取行。 */
function Thumbnails({ count, current, onNavigate, render }: Navigation & { count: number; render: RenderThumbnail }) {
  const ref = useRef<HTMLOListElement>(null);
  const [first, setFirst] = useState(Math.max(0, current - 2));
  const [rows, setRows] = useState(5);

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const measure = () => {
      setRows(Math.max(1, Math.ceil(list.clientHeight / ROW_HEIGHT)) + 1);
      setFirst(Math.floor(list.scrollTop / ROW_HEIGHT));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const top = (current - 1) * ROW_HEIGHT;
    if (top < list.scrollTop || top + ROW_HEIGHT > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, top - (list.clientHeight - ROW_HEIGHT) / 2);
      setFirst(Math.floor(list.scrollTop / ROW_HEIGHT));
    }
  }, [current]);

  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(count, first + rows + OVERSCAN);
  return (
    <ol ref={ref} aria-label="页面缩略图" className="reader-navigation__thumbnails"
      onScroll={(event) => setFirst(Math.max(0, Math.min(count - 1, Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT))))}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = Math.max(1, Math.min(count, current + (event.key === "ArrowDown" ? 1 : -1)));
        onNavigate(next);
        ref.current?.querySelector<HTMLButtonElement>(`button[data-page="${next}"]`)?.focus({ preventScroll: true });
      }}>
      <li aria-hidden="true" style={{ height: start * ROW_HEIGHT }} />
      {Array.from({ length: end - start }, (_, offset) => {
        const page = start + offset + 1;
        return (
          <li aria-posinset={page} aria-setsize={count} style={{ height: ROW_HEIGHT }} key={page}>
            <button type="button" aria-current={current === page ? "page" : undefined} aria-label={`第 ${page} 页`}
              data-page={page} className="reader-navigation__thumbnail" onClick={() => onNavigate(page)}>
              <Thumbnail render={render} index={page - 1} />
              <span>{page}</span>
            </button>
          </li>
        );
      })}
      <li aria-hidden="true" style={{ height: (count - end) * ROW_HEIGHT }} />
    </ol>
  );
}

function Thumbnail({ render, index }: { render: RenderThumbnail; index: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      void render(index, canvas, 156).catch(() => {
        if (!cancelled) setFailed(true);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [index, render]);
  return (
    <span className="reader-navigation__sheet">
      {failed ? "预览不可用" : <canvas aria-label={`第 ${index + 1} 页缩略图`} ref={ref} />}
    </span>
  );
}

function Outline({ nodes, current, onNavigate }: Navigation & { nodes: OutlineNode[] }) {
  const [folded, setFolded] = useState<Set<OutlineNode>>(() => new Set());
  const active = useMemo(() => {
    let result: OutlineNode | undefined;
    function visit(items: OutlineNode[]) {
      for (const item of items) {
        if (item.pageNumber !== undefined && item.pageNumber <= current && item.pageNumber >= (result?.pageNumber ?? 0)) {
          result = item;
        }
        if (!folded.has(item)) visit(item.children);
      }
    }
    visit(nodes);
    return result;
  }, [nodes, current, folded]);
  const row = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    row.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function renderItems(items: OutlineNode[]): ReactElement[] {
    return items.map((node, index) => {
      const expandable = node.children.length > 0;
      const collapsed = folded.has(node);
      return (
        <li key={index}>
          <div className="reader-navigation__entry" style={{ paddingLeft: 4 + Math.min(node.depth, 6) * 12 }}>
            {expandable ? (
              <button type="button" aria-expanded={!collapsed} aria-label={(collapsed ? "展开 " : "折叠 ") + node.title}
                onClick={() => setFolded((old) => {
                  const next = new Set(old);
                  if (next.has(node)) next.delete(node);
                  else next.add(node);
                  return next;
                })}>
                {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </button>
            ) : <span className="reader-navigation__indent" />}
            <button type="button" className="reader-navigation__destination" title={node.title}
              ref={active === node ? row : null} aria-current={active === node ? "location" : undefined}
              disabled={node.pageNumber === undefined}
              onClick={() => node.pageNumber !== undefined && onNavigate(node.pageNumber)}>
              <span>{node.title}</span>
              {node.pageNumber !== undefined ? <span>{node.pageNumber}</span> : null}
            </button>
          </div>
          {expandable && !collapsed ? <ul>{renderItems(node.children)}</ul> : null}
        </li>
      );
    });
  }

  return <ul className="reader-navigation__outline" aria-label="PDF 大纲">{renderItems(nodes)}</ul>;
}
