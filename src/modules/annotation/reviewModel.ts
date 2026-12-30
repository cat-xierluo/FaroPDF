import type { PdfAnnotation, PdfAnnotationInput, PdfAnnotationType, PdfPoint, PdfRect } from "../../shared/pdf/annotation";
import { bounds, inside, type PageFrame } from "./pageFrame";

export const kinds = {
  highlight: "高亮", underline: "下划线", strikeout: "删除线", note: "便笺", textbox: "文本框",
  rectangle: "矩形", ellipse: "椭圆", line: "直线", arrow: "箭头", "double-arrow": "双向箭头",
  ink: "画笔", stamp: "图章",
} satisfies Record<PdfAnnotationType, string>;
export const colors = [
  ["#FFE052", "黄色"], ["#89DD9C", "绿色"], ["#6BBEFF", "蓝色"],
  ["#FF91BC", "粉色"], ["#FFAB53", "橙色"], ["#B19BFF", "紫色"],
] as const;
export const strokes = [
  ["#E24343", "红色"], ["#175CE8", "蓝色"], ["#159461", "绿色"],
  ["#E88618", "橙色"], ["#8755DC", "紫色"], ["#222832", "黑色"],
] as const;
export type ReviewTool = PdfAnnotationType | "pointer" | "eraser";
export const isMarkup = (tool: ReviewTool) => tool === "highlight" || tool === "underline" || tool === "strikeout";
export const isShape = (tool: ReviewTool) => ["rectangle", "ellipse", "line", "arrow", "double-arrow"].includes(tool);
export const isLine = (tool: ReviewTool) => ["line", "arrow", "double-arrow"].includes(tool);
export type Mark = PdfAnnotation & { embedded?: boolean };

let next = 0;
export function newMark(input: PdfAnnotationInput): Mark {
  const now = new Date().toISOString();
  return { ...input, id: "faro-" + (globalThis.crypto?.randomUUID?.() ?? (Date.now() + "-" + ++next)),
    createdAt: now, updatedAt: now };
}

export function sortMarks(list: Mark[]) {
  return [...list].sort((a, b) => a.pageIndex - b.pageIndex ||
    (b.rects[0].y + b.rects[0].height) - (a.rects[0].y + a.rects[0].height) ||
    a.rects[0].x - b.rects[0].x || a.id.localeCompare(b.id));
}

export function markBox(m: Mark): PdfRect {
  return m.rects.reduce((a, b) => {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x,
      height: Math.max(a.y + a.height, b.y + b.height) - y };
  });
}

export function moveMark(m: Mark, f: PageFrame, from: PdfPoint, to: PdfPoint): Mark {
  const r = markBox(m);
  const dx = Math.max(f.x - r.x, Math.min(f.x + f.width - r.x - r.width, to.x - from.x));
  const dy = Math.max(f.y - r.y, Math.min(f.y + f.height - r.y - r.height, to.y - from.y));
  const shift = <T extends PdfPoint>(p: T) => ({ ...p, x: p.x + dx, y: p.y + dy });
  return { ...m, rects: m.rects.map(shift),
    line: m.line && { start: shift(m.line.start), end: shift(m.line.end) },
    ink: m.ink && { strokes: m.ink.strokes.map(s => s.map(shift)) } };
}

export function drawnMark(m: Mark, start: PdfPoint, end: PdfPoint): Mark {
  if (m.ink) {
    const p = m.ink.strokes[0];
    const prev = p[p.length - 1];
    if (Math.hypot(prev.x - end.x, prev.y - end.y) < 0.35) return m;
    const rect = m.rects[0];
    const x = Math.min(rect.x, end.x), y = Math.min(rect.y, end.y);
    return { ...m, ink: { strokes: [[...p, end]] }, rects: [{ x, y,
      width: Math.max(rect.x + rect.width, end.x) - x, height: Math.max(rect.y + rect.height, end.y) - y }] };
  }
  return { ...m, rects: [bounds(start, end)], ...(isLine(m.type) && { line: { start, end } }) };
}

export function arrowHead(a: PdfPoint, b: PdfPoint, width: number) {
  const length = Math.min(Math.hypot(b.y - a.y, b.x - a.x) * 0.46, 6 + 2 * width);
  const angle = Math.atan2(a.y - b.y, a.x - b.x);
  return [-0.45, 0.45].map(offset => ({ x: b.x + Math.cos(angle + offset) * length,
    y: b.y + Math.sin(angle + offset) * length }));
}

// 写入和屏幕预览共用行宽及行距，换行时不切开代理对。
export function textLines(text: string, width: number, size: number): string[] {
  const lines: string[] = [];
  for (const part of text.split(/\r?\n/)) {
    let line = "", used = 0;
    for (const char of part) {
      const advance = (/[a-lno-vx-z0-9 .,!?'-]/.test(char) ? .62 : /[A-LN-VXZ]/.test(char) ? .8 : 1) * size;
      if (used + advance > width && line) { lines.push(line); line = ""; used = 0; }
      used += advance;
      line += char;
    }
    lines.push(line);
  }
  return lines;
}

/** 从原左上角向下排版，靠边时整框平移。整页也容不下时保留草稿供改写或转为便笺。 */
export function fitTextBox(m: Mark, frame: PageFrame): Mark | null {
  const origin = m.rects[0];
  const size = m.style?.fontSize ?? 14;
  for (const width of [Math.min(origin.width, frame.width), frame.width]) {
    if (width < size + 8) continue;
    const height = textLines(m.content ?? "", width - 8, size).length * size * 1.3 + 8;
    if (height > frame.height) continue;
    const rect = inside(frame, { x: origin.x + width / 2, y: origin.y + origin.height - height / 2 }, width, height);
    return { ...m, rects: [rect] };
  }
  return null;
}
