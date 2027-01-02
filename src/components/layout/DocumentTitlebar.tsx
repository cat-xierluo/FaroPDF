import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { TabControls } from "../../modules/reader/documentTabs";
import { commandControlProps } from "../../shared/app/commands";
import { ChevronLeft, ChevronRight, FileText, Plus, X } from "./MatrixIcons";
import "./DocumentTitlebar.css";

// 只有桌面 Mac 使用覆盖式标题栏。其余平台由系统继续管理窗口。
export const macTitleRegion = typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in window && navigator.platform.startsWith("Mac") ? "deep" : undefined;

interface DocumentTitlebarProps {
  name: string;
  busy?: boolean;
  onClose?: () => void;
  tabs?: TabControls;
}

const states = { empty: "", loading: "正在打开", ready: "", password: "等待密码", error: "打开失败" };


export function DocumentTitlebar({ name, onClose, busy, tabs }: DocumentTitlebarProps) {
  const rail = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const drag = useRef<{ x: number; from: number; to?: number } | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const rows = tabs?.tabs ?? [{ id: 0, name, ordinal: 1, state: "ready" as const }];
  const active = tabs?.active ?? 0;
  const order = rows.map(t => t.id).join(",");
  const index = rows.findIndex(t => t.id === active);
  const commandState = { hasDocument: rows.some(t => t.state === "ready"), canAddTab: !!tabs, canCloseTab: !!onClose, busy };

  useLayoutEffect(() => {
    const node = rail.current;
    if (!node) return;
    function measure() {
      if (!node) return;
      setOverflow(node.scrollWidth > node.clientWidth + 1);
      const item = node.querySelector<HTMLElement>(".document-tab.is-active");
      if (!item) return;
      const box = item.getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      if (box.left < bounds.left) node.scrollLeft -= bounds.left - box.left;
      if (box.right > bounds.right) node.scrollLeft += box.right - bounds.right;
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, order, overflow]);

  function activateAt(i: number, focus = false) {
    if (!tabs) return;
    tabs.activate(rows[(i + rows.length) % rows.length].id);
    if (focus) requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('.document-tab.is-active [role="tab"]')?.focus({ preventScroll: true }));
  }
  function navigate(e: KeyboardEvent) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: rows.length - 1 }[e.key];
    if (next === undefined && e.key !== "Delete") return;
    e.stopPropagation();
    e.preventDefault();
    if (next !== undefined) activateAt(next, true);
    else if (!busy) tabs?.close(active);
  }

  return <div className="document-strip" data-testid={onClose ? "document-titlebar" : "board-titlebar"}
      role="group" aria-label="文档栏">
    <div ref={rail} className="document-rail" role={tabs ? "tablist" : undefined} aria-label={tabs ? "打开的 PDF" : undefined}
      data-tauri-drag-region="false"
      onWheel={e => { if (overflow && Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; }}>
      {rows.map((tab, i) => {
        const selected = tab.id === active;
        const duplicate = tab.ordinal;
        const title = tab.name + (duplicate > 1 ? " · " + duplicate : "");
        const label = title + (states[tab.state] ? " · " + states[tab.state] : "");
        return <div key={tab.id} className={"document-tab" + (selected ? " is-active" : "")}
          data-state={tab.state} data-drop={target === i ? (i > (drag.current?.from ?? index) ? "after" : "before") : undefined}
          title={label}
          onAuxClick={e => { if (e.button === 1 && !busy) tabs?.close(tab.id); }}>
          <button className="document-tab__select" type="button" role={tabs ? "tab" : undefined}
            aria-selected={tabs ? selected : undefined} aria-label={label} tabIndex={selected ? 0 : -1}
            onKeyDown={navigate}
            onPointerDown={e => {
              if (rows.length < 2 || e.button !== 0) return;
              drag.current = { x: e.clientX, from: i };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
              // 桌面端由系统接管文件拖入。标签排序只用指针事件，避免触发打开文件。
              const p = drag.current;
              const node = rail.current;
              if (!p || !node || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              if (p.to === undefined && Math.abs(e.clientX - p.x) < 5) return;
              const box = node.getBoundingClientRect();
              if (e.clientX < box.left + 18) node.scrollLeft -= 14;
              if (e.clientX > box.right - 18) node.scrollLeft += 14;
              const over = Array.from(node.children).findIndex(child => e.clientX <= child.getBoundingClientRect().right);
              p.to = over < 0 ? rows.length - 1 : over;
              setTarget(p.to === p.from ? null : p.to);
            }}
            onPointerUp={() => {
              const p = drag.current;
              if (p?.to !== undefined && p.from !== p.to) tabs?.move(tab.id, p.to);
              setTarget(null);
            }}
            onPointerCancel={() => { drag.current = null; setTarget(null); }}
            onClick={e => {
              if (e.detail === 0 || drag.current?.to === undefined) tabs?.activate(tab.id);
              drag.current = null;
            }}>
            <FileText size={16} aria-hidden="true"/>
            <bdi className="document-tab__name" data-testid={selected && onClose ? "status-bar-file" : undefined}>{tab.name}</bdi>
            {duplicate > 1 && <span className="document-tab__suffix">{duplicate}</span>}
          </button>
          {onClose && <button type="button" className="document-tab__close"
            aria-label={selected ? "关闭当前 PDF" : "关闭 " + title} title={selected ? "关闭当前 PDF (⌘W / Ctrl+W)" : "关闭 " + title}
            data-tauri-drag-region="false" {...commandControlProps("file-close-tab", commandState)} onClick={() => tabs ? tabs.close(tab.id) : onClose()}>
            <X size={14} aria-hidden="true" />
          </button>}
        </div>;
      })}
    </div>
    {overflow && <div className="document-step" data-tauri-drag-region="false">
      <button type="button" aria-label="上一个标签页" onClick={() => activateAt(index - 1)}><ChevronLeft size={14}/></button>
      <button type="button" aria-label="下一个标签页" onClick={() => activateAt(index + 1)}><ChevronRight size={14}/></button>
    </div>}
    {tabs && <button className="document-add" type="button" aria-label="新建标签页" title="新建空白标签页 (⌘T / Ctrl+T)"
      data-tauri-drag-region="false" onClick={tabs.add} {...commandControlProps("file-new-workspace", commandState)}><Plus size={15}/></button>}
    {macTitleRegion && <span className="document-drag-space" data-tauri-drag-region={macTitleRegion} aria-hidden="true"/>}
  </div>;
}
