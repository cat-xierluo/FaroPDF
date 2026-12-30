import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type PointerEvent } from "react";
import type { LoadedPdfDocument } from "../../modules/reader/pdfReaderService";
import { sheetSize, type Sheet, type Board, type BoardAction } from "../../modules/pages/pageBoard";
import { useCurrentReview } from "./useReview";
import { MarkPreview } from "./PageMarks";

export interface Attachment {
  pdf: LoadedPdfDocument;
  bytes: Uint8Array;
  name: string;
}

function formatSize(sheet: Sheet) {
  const size = sheetSize(sheet);
  const w = Math.round(size.width * 25.4 / 72), h = Math.round(size.height * 25.4 / 72);
  return ([w, h].sort((a, b) => a - b).join() === "210,297" ? "A4 · " : "") + w + " × " + h + " mm";
}

export function SheetImage({ sheet: p, attachment, preview = false }: {
  sheet: Sheet; attachment?: Attachment; preview?: boolean;
}) {
  const { reader, journal } = useCurrentReview();
  const slot = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState(false);
  const render = attachment?.pdf.renderThumbnail ?? reader.renderThumbnail;
  const view = reader.state.pageViewports[p.pageIndex];
  const marks = p.source === "original" && journal.byPage.get(p.pageIndex);
  useEffect(() => {
    const node = slot.current;
    if (!p.source || !node) return;
    let canvas: HTMLCanvasElement | undefined;
    const update = (show: boolean) => {
      if (!show) {
        canvas?.remove();
        canvas = undefined;
        return;
      }
      if (canvas) return;
      const element = document.createElement("canvas");
      canvas = element;
      setFailed(false);
      render(p.pageIndex, element, preview ? 1024 : 250).then(() => {
        if (canvas === element) node.prepend(element);
      }, () => { if (canvas === element) setFailed(true); });
    };
    const observer = new IntersectionObserver(([entry]) => update(entry.isIntersecting), { rootMargin: "220px" });
    observer.observe(node);
    return () => { observer.disconnect(); update(false); };
  }, [p.source, p.pageIndex, preview, render]);
  const { width, height } = sheetSize(p);
  const turned = p.rotation % 180 !== 0;
  return <span className="sheet-fit">
    <span className="sheet-paper" style={{ width: Math.min(100, 100 * width / height) + "%",
      aspectRatio: width + "/" + height }}>
      <span ref={slot} className="sheet-content" style={{
        width: turned ? 100 * height / width + "%" : "100%",
        height: turned ? 100 * width / height + "%" : "100%",
        transform: "translate(-50%, -50%) rotate(" + p.rotation + "deg)",
      }}>
        {marks && marks.length > 0 && view && <MarkPreview marks={marks} view={view}/>}
      </span>
      {failed && <em>无法预览</em>}
    </span>
  </span>;
}

interface Props {
  state: Board;
  dispatch: Dispatch<BoardAction>;
  attachments: Map<string, Attachment>;
  scale: number;
  show: (index: number) => void;
  visit: (index: number) => void;
  draggingDisabled: boolean;
}

export function SheetGrid({ state, dispatch, attachments, scale, show, visit, draggingDisabled }: Props) {
  const { pages, selected } = state;
  const grid = useRef<HTMLDivElement>(null);
  const ids = new Set(selected);
  const origin = useRef<{ pointer: number; index: number; x: number; y: number; moved: boolean } | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const lastSlot = useRef<number | null>(null);
  const skipClick = useRef(false);
  const lastPages = useRef<Sheet[] | null>(null);
  useLayoutEffect(() => {
    if (!grid.current || lastPages.current === pages) return;
    const target = grid.current.querySelector<HTMLElement>('[aria-selected="true"]');
    target?.scrollIntoView({ block: lastPages.current ? "nearest" : "center" });
    lastPages.current = pages;
  }, [pages]);

  function point(e: PointerEvent<HTMLDivElement>) {
    const d = origin.current;
    if (!d || d.pointer !== e.pointerId || !grid.current) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
    if (!d.moved) {
      d.moved = true;
      skipClick.current = true;
      const id = pages[d.index].id;
      if (!ids.has(id)) dispatch({ type: "select", id });
      grid.current.setPointerCapture(e.pointerId);
    }
    const area = grid.current.getBoundingClientRect();
    if (e.clientY < area.top + 38) grid.current.scrollTop -= 20;
    if (e.clientY > area.bottom - 38) grid.current.scrollTop += 20;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-sheet]");
    const at = over && grid.current.contains(over) ? Number(over.dataset.sheet) +
      (e.clientX > over.getBoundingClientRect().left + over.offsetWidth / 2 ? 1 : 0) : null;
    lastSlot.current = at;
    setSlot(at);
  }
  function stop(accept: boolean) {
    if (accept && origin.current?.moved && lastSlot.current !== null) dispatch({ type: "move", at: lastSlot.current });
    lastSlot.current = null;
    origin.current = null;
    setSlot(null);
  }

  return <div className="sheet-grid" ref={grid} role="listbox" aria-label="整理页序" aria-multiselectable="true"
    data-dragging={slot !== null} style={{ gridTemplateColumns: "repeat(auto-fill, minmax(" + scale + "px, 1fr))" }}
    onPointerMove={point} onPointerUp={() => stop(true)} onPointerCancel={() => stop(false)} onLostPointerCapture={() => stop(false)}>
    {pages.map((p, i) => {
      const attachment = p.source ? attachments.get(p.source) : undefined;
      const source = p.source === "original" ? "原第 " + (p.pageIndex + 1) + " 页" :
        p.source === null ? "空白页" : (attachment?.name ?? "插入") + " · " + (p.pageIndex + 1);
      const rotation = p.rotation ? " · +" + p.rotation + "°" : "";
      return <button key={p.id} type="button" className="sheet-card" role="option" data-sheet={i} data-id={p.id}
        data-original={p.pageIndex + 1} data-rotation={p.rotation} aria-selected={ids.has(p.id)}
        tabIndex={p.id === state.anchor ? 0 : -1} aria-label={"第 " + (i + 1) + " 页 · " + source + rotation}
        data-drop={slot === i ? "left" : slot === pages.length && i === pages.length - 1 ? "right" : undefined}
        title={source + rotation + " · 点缩略图阅读 · 点页码选择"} disabled={draggingDisabled}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          skipClick.current = false;
          origin.current = { pointer: e.pointerId, index: i, x: e.clientX, y: e.clientY, moved: false };
        }}
        onClick={e => {
          if (skipClick.current && e.detail) { skipClick.current = false; return; }
          const paper = e.target instanceof Element && e.target.closest(".sheet-fit");
          if (paper && p.source === "original" && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.detail) {
            visit(i);
            return;
          }
          dispatch({ type: "select", id: p.id, extend: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
        }} onDoubleClick={() => p.source === "original" ? visit(i) : show(i)}>
        <SheetImage sheet={p} attachment={attachment}/>
        <span className="sheet-label"><strong>{i + 1}</strong>
          <span>{formatSize(p)}</span>
        </span>
        <small>{p.source !== "original" || p.pageIndex !== i || p.rotation ? source + rotation : ""}</small>
      </button>;
    })}
  </div>;
}
