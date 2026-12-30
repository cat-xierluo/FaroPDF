import type { PdfPoint, PdfRect } from "../../shared/pdf/annotation";
import type { PageRotation, PdfPageViewport } from "../../shared/pdf/types";

export interface PageFrame extends PdfRect { turn: PageRotation }

export function pageFrame(view: PdfPageViewport, extra = 0): PageFrame {
  const sideways = view.rotation % 180 !== 0;
  const [x, y, right, top] = view.viewBox ?? [0, 0,
    (sideways ? view.height : view.width) / view.scale,
    (sideways ? view.width : view.height) / view.scale];
  return { x, y, width: right - x, height: top - y, turn: ((view.rotation + extra) % 360) as PageRotation };
}

function rotate({ x, y }: PdfPoint, turn: number): PdfPoint {
  if (turn === 90) return { x: 1 - y, y: x };
  if (turn === 180) return { x: 1 - x, y: 1 - y };
  if (turn === 270) return { x: y, y: 1 - x };
  return { x, y };
}

export function toFraction(frame: PageFrame, p: PdfPoint) {
  return rotate({ x: (p.x - frame.x) / frame.width, y: 1 - (p.y - frame.y) / frame.height }, frame.turn);
}

const unit = (n: number) => Math.max(0, Math.min(1, n));

/** DOM 坐标只使用纸面实测框，避免 DPR、缩放、滚动条以及页面 /UserUnit 的二次换算。 */
export function paperPoint(f: PageFrame, box: DOMRect, x: number, y: number): PdfPoint {
  const p = rotate({ x: unit((x - box.left) / box.width), y: unit((y - box.top) / box.height) }, 360 - f.turn);
  return { x: f.x + p.x * f.width, y: f.y + (1 - p.y) * f.height };
}

export function bounds(a: PdfPoint, b: PdfPoint): PdfRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function inside(f: PageFrame, center: PdfPoint, w: number, h: number): PdfRect {
  const width = Math.min(f.width, w);
  const height = Math.min(f.height, h);
  return { x: Math.max(f.x, Math.min(f.x + f.width - width, center.x - width / 2)),
    y: Math.max(f.y, Math.min(f.y + f.height - height, center.y - height / 2)), width, height };
}

export function midpoint(r: PdfRect) {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function pageMatrix(f: PageFrame) {
  const { x, y, width, height, turn } = f;
  switch (turn) {
    case 90: return "matrix(0 1 1 0 " + -y + " " + -x + ")";
    case 180: return "matrix(-1 0 0 1 " + (width + x) + " " + -y + ")";
    case 270: return "matrix(0 -1 -1 0 " + (height + y) + " " + (width + x) + ")";
    default: return "matrix(1 0 0 -1 " + -x + " " + (height + y) + ")";
  }
}
