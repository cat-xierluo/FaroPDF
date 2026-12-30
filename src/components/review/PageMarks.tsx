import { useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointer } from "react";
import type { PdfPoint } from "../../shared/pdf/annotation";
import type { PdfPageViewport } from "../../shared/pdf/types";
import { inside, pageFrame, pageMatrix, paperPoint, type PageFrame } from "../../modules/annotation/pageFrame";
import { arrowHead, drawnMark, isLine, isMarkup, markBox, moveMark, newMark, textLines, type Mark } from "../../modules/annotation/reviewModel";
import { STAMP_TEMPLATES } from "../../modules/annotation/stamps";
import { ReviewContext, type Review } from "./useReview";

function Figure({ m, hit = false }: { m: Mark; hit?: boolean }) {
  const { type, color, style } = m;
  const r = m.rects[0];
  const width = style?.strokeWidth ?? 1.4;
  const line = { fill: "none", stroke: hit ? "transparent" : color, strokeWidth: hit ? 8 : width,
    vectorEffect: hit ? "non-scaling-stroke" : undefined, strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const, strokeDasharray: !hit && style?.strokeStyle === "dashed" ? "5 3" : undefined };
  const fill = hit ? "none" : style?.fillColor ?? "none";
  if (type === "note") {
    return <g transform={"translate(" + r.x + " " + r.y + ") scale(" + r.width / 22 + " " + r.height / 22 + ")"}>
      <path d="M0 0V22H22V6L16 0Z" fill={color} stroke="#142751" strokeWidth=".65" />
      <path d="M16 0V6H22" stroke="#142751" strokeWidth=".75" fill="#fff" opacity=".72" />
      <path d="M5 16H17M5 12H17M5 8H12" stroke="#1A2840" strokeWidth="1.5" />
    </g>;
  }
  if (m.embedded) return null;
  if (isMarkup(type)) return m.rects.map((area, i) => {
    if (type === "highlight") return <rect key={i} {...area} fill={color} />;
    const y = area.y + area.height * (type === "underline" ? .09 : .48);
    return <line key={i} {...line} x1={area.x} y1={y} x2={area.x + area.width} y2={y}/>;
  });
  if (type === "ellipse") return <ellipse {...line} cx={r.x + r.width / 2} cy={r.y + r.height / 2}
    rx={r.width / 2} ry={r.height / 2} fill={fill} />;
  if (type === "rectangle") return <rect {...r} {...line} fill={fill} />;
  if (m.ink) return m.ink.strokes.map((stroke, i) => <polyline {...line} key={i} points={stroke.map(p => p.x + "," + p.y).join(" ")} />);
  if (m.line) {
    const { start, end } = m.line;
    const heads = (a: PdfPoint, b: PdfPoint) => arrowHead(a, b, width).map((p, i) =>
      <line key={i} {...line} strokeDasharray="none" x1={p.x} y1={p.y} x2={b.x} y2={b.y} />);
    return <>
      <line {...line} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />
      {type !== "line" && heads(start, end)}
      {type === "double-arrow" && heads(end, start)}
    </>;
  }
  const size = style?.fontSize ?? 14;
  const stamp = type === "stamp";
  const lines = textLines(m.stamp?.label ?? m.content ?? "", r.width - 8, size);
  return <g transform={"translate(" + r.x + " " + (r.y + r.height) + ") scale(1 -1)"}>
    <rect width={r.width} height={r.height} fill="transparent" stroke={stamp ? color : "none"} strokeWidth={width} />
    {lines.map((text, i) => 4 + size * (i * 1.3 + 1) <= r.height &&
      <text key={i} x={stamp ? r.width / 2 : 4} y={4 + size + i * size * 1.3} textAnchor={stamp ? "middle" : "start"}
        fontSize={size} fill={color}>{text}</text>)}
  </g>;
}

export function MarkDrawing({ mark, active, interactive }: { mark: Mark; active?: boolean; interactive?: boolean }) {
  const r = markBox(mark);
  const outline = mark.type === "rectangle" || mark.type === "ellipse" || !!mark.line || !!mark.ink;
  return <g data-mark-id={mark.id} data-mark-type={mark.type} data-embedded={!!mark.embedded}
    data-active={!!active} data-text-mark={isMarkup(mark.type)}>
    <g opacity={mark.opacity ?? 1}><Figure m={mark}/></g>
    {/* 扩展轮廓的鼠标命中区域，缩小纸面时仍能抓住细线。空心区域和 PDF 输出不变。 */}
    {interactive && outline && !mark.embedded && <Figure m={mark} hit/>}
    {active && <rect x={r.x - 3} y={r.y - 3} width={r.width + 6} height={r.height + 6} stroke="#2666F6"
      strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="none" pointerEvents="none" strokeDasharray="4 2"/>}
  </g>;
}

function dimensions(f: PageFrame) {
  return f.turn % 180 === 0 ? f.width + " " + f.height : f.height + " " + f.width;
}

/** SVG 内部的混合只会看到透明背景。把高亮单独与下方 PDF 合成，不影响其它标记的颜色。 */
function Highlights({ marks, frame, active, preview }: {
  marks: Mark[]; frame: PageFrame; active?: string; preview?: boolean;
}) {
  const highlighters = marks.filter(m => m.type === "highlight" && (!m.embedded || m.id === active));
  if (!highlighters.length) return null;
  return <svg className={(preview ? "mark-preview" : "review-layer") + " review-highlights"}
    viewBox={"0 0 " + dimensions(frame)} preserveAspectRatio="none" aria-hidden="true">
    <g transform={pageMatrix(frame)}>
      {highlighters.map(m => <MarkDrawing key={m.id} mark={m} active={m.id === active}/>)}
    </g>
  </svg>;
}

export function MarkPreview({ view, marks }: { view: PdfPageViewport; marks: Mark[] }) {
  const f = pageFrame(view);
  return <>
    <Highlights marks={marks} frame={f} preview/>
    <svg className="mark-preview" viewBox={"0 0 " + dimensions(f)} preserveAspectRatio="none" aria-hidden="true">
      <g transform={pageMatrix(f)}>{marks.map(m => m.type !== "highlight" && <MarkDrawing key={m.id} mark={m}/>)}</g>
    </svg>
  </>;
}

interface Drag {
  id: number;
  start: PdfPoint;
  mark: Mark;
  moving: boolean;
  box: DOMRect;
}

function InteractiveMarks({ view, rotation, review }: { view: PdfPageViewport; rotation: number; review: Review }) {
  const { journal, tool, style, marker, activeId } = review;
  const { indexPage } = journal;
  const pageIndex = view.pageIndex;
  const marks = journal.byPage.get(pageIndex) ?? [];
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const [ghost, setGhost] = useState<Mark | null>(null);
  const f = pageFrame(view, rotation);
  const capture = tool !== "pointer" && !isMarkup(tool);
  useEffect(() => { void indexPage(pageIndex); }, [indexPage, pageIndex]);
  useLayoutEffect(() => {
    drag.current = null;
    setGhost(null);
  }, [tool, pageIndex, rotation, view.width, view.height]);

  function start(e: ReactPointer<SVGSVGElement> | PointerEvent) {
    if (e.button !== 0 || !e.isPrimary || !review.available || !journal.ready || !svg.current) return;
    const box = svg.current.getBoundingClientRect();
    const point = paperPoint(f, box, e.clientX, e.clientY);
    const element = e.target instanceof Element ? e.target.closest<SVGGElement>("[data-mark-id]") : null;
    let mark = marks.find(m => m.id === element?.dataset.markId);
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const at = { x: e.clientX, y: e.clientY };
    if (tool === "eraser") {
      mark ??= hitText(point);
      if (mark && !mark.embedded) review.remove(mark);
      return;
    }
    if (tool === "pointer" && (mark?.embedded || !mark || isMarkup(mark.type))) {
      if (mark) review.inspect(mark, at);
      return;
    }
    const moving = tool === "pointer" && !!mark;
    if (!moving && tool !== "pointer") {
      const note = tool === "note", text = tool === "textbox", stamp = tool === "stamp";
      const size = stamp ? 17 : style.size;
      const width = note ? 22 : stamp ? 80 : text ? 185 : 0;
      const height = note ? 22 : stamp ? 30 : text ? size * 1.3 + 8 : 0;
      const rect = inside(f, text ? { x: point.x + width / 2, y: point.y - height / 2 } : point, width, height);
      const fillable = tool === "rectangle" || tool === "ellipse";
      mark = newMark({ type: tool, pageIndex, rects: [rect],
        color: note || tool === "highlight" ? marker : isMarkup(tool) ? review.pen : style.color,
        opacity: tool === "highlight" ? .52 : note || text || isMarkup(tool) ? 1 : style.opacity,
        style: { strokeWidth: style.width, strokeStyle: style.dashed ? "dashed" : "solid",
          ...(fillable && style.fill ? { fillColor: style.fill } : {}), ...(text || stamp ? { fontSize: size } : {}) },
        ...(stamp && { stamp: { name: style.stamp, label: STAMP_TEMPLATES[style.stamp].label } }),
        ...(tool === "ink" && { ink: { strokes: [[point]] } }) });
      if (note || text || stamp) {
        review.choose("pointer");
        if (stamp) review.commit([mark]);
        else review.inspect(mark, at, true, [mark]);
        return;
      }
    }
    if (!mark) return;
    drag.current = { id: e.pointerId, mark, start: point, box, moving };
    svg.current.setPointerCapture(e.pointerId);
    setGhost(mark);
  }

  function hitText(point: PdfPoint) {
    return [...marks].reverse().find(m => (isMarkup(m.type) || m.embedded) && m.rects.some(r => point.x >= r.x - 1 && point.x <= r.x + r.width + 1 &&
      point.y >= r.y - 1 && point.y <= r.y + r.height + 1));
  }

  // 文字标记不挡选区。点按命中现有高亮才打开编辑器，点击空白页可手画标记扫描件。
  useLayoutEffect(() => {
    const paper = svg.current?.parentElement;
    if (!paper || !review.available) return;
    function down(e: PointerEvent) {
      if (!isMarkup(tool) || !(e.target instanceof Element) || e.target.closest(".pdf-text-layer span,button")) return;
      start(e);
    }
    function click(e: MouseEvent) {
      if (tool !== "pointer") { e.stopPropagation(); return; }
      if (e.target instanceof Element && e.target.closest("button,svg,[data-mark-id]")) return;
      if (!window.getSelection()?.isCollapsed || !svg.current) return;
      const mark = hitText(paperPoint(f, svg.current.getBoundingClientRect(), e.clientX, e.clientY));
      if (!mark) return;
      e.stopPropagation();
      review.inspect(mark, { x: e.clientX, y: e.clientY });
    }
    paper.addEventListener("pointerdown", down, true);
    paper.addEventListener("click", click, true);
    return () => {
      paper.removeEventListener("pointerdown", down, true);
      paper.removeEventListener("click", click, true);
    };
  });

  function cancel() {
    drag.current = null;
    setGhost(null);
  }
  function move(e: ReactPointer<SVGSVGElement>, done: boolean) {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const now = e.currentTarget.getBoundingClientRect();
    if (["width", "height", "left", "top"].some(k => Math.abs(now[k as keyof DOMRectReadOnly] as number -
        (d.box[k as keyof DOMRectReadOnly] as number)) > 2)) { cancel(); return; }
    const end = paperPoint(f, now, e.clientX, e.clientY);
    const mark = d.moving ? moveMark(d.mark, f, d.start, end) : drawnMark(d.mark, d.start, end);
    if (!done) {
      if (mark.ink) d.mark = mark;
      setGhost(mark);
      return;
    }
    cancel();
    const r = mark.rects[0];
    if (d.moving && Math.hypot(end.x - d.start.x, end.y - d.start.y) < 1.5) {
      review.inspect(mark, { x: e.clientX, y: e.clientY }, mark.type === "note" || mark.type === "textbox");
    } else if (d.moving || (mark.ink || isLine(mark.type) ? Math.hypot(r.width, r.height) > 1 : r.width > 1 && r.height > 1)) {
      review.commit([mark]);
    }
  }
  const draft = review.draft?.pageIndex === pageIndex ? review.draft : review.pop?.create?.slice(1).find(m => m.pageIndex === pageIndex);
  const visible = marks.filter(m => m.id !== ghost?.id && m.id !== draft?.id);
  if (ghost) visible.push(ghost);
  if (draft) visible.push({ ...draft, color: review.editColor });
  const active = draft?.id ?? activeId;
  return <>
  <Highlights marks={visible} frame={f} active={active}/>
  <svg className="review-layer" aria-hidden="true" ref={svg}
    viewBox={"0 0 " + dimensions(f)} preserveAspectRatio="none" data-tool={tool} data-capture={capture}
    data-ready={journal.ready && review.available} onPointerDown={start}
    onPointerMove={e => move(e, false)} onPointerUp={e => move(e, true)} onPointerCancel={cancel}
    onLostPointerCapture={cancel} onClick={e => e.stopPropagation()}>
    <g transform={pageMatrix(f)}>
      {visible.map(m => m.type !== "highlight" && <MarkDrawing key={m.id} mark={m} active={active === m.id}
        interactive={tool === "pointer" || tool === "eraser"}/>)}
    </g>
  </svg>
  </>;
}

export function PageMarks({ view, rotation }: { view: PdfPageViewport; rotation: number }) {
  const review = useContext(ReviewContext);
  return review ? <InteractiveMarks review={review} view={view} rotation={rotation}/> : null;
}
