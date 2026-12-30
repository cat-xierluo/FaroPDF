import type { PdfPageViewport } from "../../shared/pdf/types";
import type { PdfRect } from "../../shared/pdf/annotation";
import { bounds, pageFrame, paperPoint } from "./pageFrame";

export interface TextPick {
  x: number;
  y: number;
  pages: { pageIndex: number; rects: PdfRect[]; quote: string }[];
}

/** 只接受鼠标实际点中的文字。不得把页边空白、链接或形状吸附到最近一段文字。 */
export function textEndpoint(e: PointerEvent) {
  if (e.pointerType !== "mouse" || !e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
  const span = e.target.closest(".pdf-text-layer span");
  if (!span || span.closest('.pdf-text-layer[data-layout-pending="true"]')) return;
  const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const range = !caret ? document.caretRangeFromPoint?.(e.clientX, e.clientY) : null;
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset;
  if (!(node instanceof Text) || !span.contains(node) || offset === undefined) return;
  return { node, offset, x: e.clientX, y: e.clientY, pointer: e.pointerId };
}

/** 旋转或非整数缩放时，浏览器偶尔把拖动起点跟随到了终点。只修复这一次折叠选区。 */
export function recoverTextDrag(root: HTMLElement, start: ReturnType<typeof textEndpoint>, e: PointerEvent) {
  const selection = window.getSelection();
  if (!start || start.pointer !== e.pointerId || !selection?.isCollapsed ||
      Math.hypot(start.x - e.clientX, start.y - e.clientY) < 4 ||
      !root.contains(start.node) || start.offset > start.node.length) return;
  const end = textEndpoint(e);
  if (!end || !root.contains(end.node) || end.node === start.node && end.offset === start.offset) return;
  selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
}

function joinRun(out: PdfRect[], rect: PdfRect) {
  if (rect.width < .05 || rect.height < .05) return;
  const last = out.at(-1);
  if (last && Math.abs(last.height - rect.height) < 1 &&
      Math.abs(last.y - rect.y) < 1 && rect.x <= last.x + last.width + 1.5 && last.x <= rect.x + rect.width + 1.5) {
    const right = Math.max(last.x + last.width, rect.x + rect.width);
    last.x = Math.min(last.x, rect.x);
    last.width = right - last.x;
    return;
  }
  out.push(rect);
}

/** 仅截取 PDF 文字节点。跨页 Range 本身的 rect 还会含整页 canvas、已选中批注和页间距。 */
export function selectedText(root: HTMLElement, views: PdfPageViewport[], rotation: number): TextPick | null {
  const s = window.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return null;
  const selected = s.getRangeAt(0);
  const result: TextPick = { x: 0, y: 0, pages: [] };
  const area = root.getBoundingClientRect();
  for (const layer of root.querySelectorAll<HTMLElement>(".pdf-page .pdf-text-layer")) {
    if (!selected.intersectsNode(layer)) continue;
    if (layer.dataset.layoutPending === "true") return null;
    const page = layer.closest<HTMLElement>(".pdf-page")!;
    const pageIndex = Number(page.dataset.pageNumber) - 1;
    const view = views[pageIndex];
    const paper = layer.closest(".page-container")?.getBoundingClientRect();
    if (!view || !paper?.width || !paper.height) return null;
    const frame = pageFrame(view, rotation);
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const parts: string[] = [], rects: PdfRect[] = [];
    const slice = document.createRange();
    let lastLine: number | undefined;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!selected.intersectsNode(node)) continue;
      slice.selectNodeContents(node);
      if (node === selected.startContainer) slice.setStart(node, selected.startOffset);
      if (node === selected.endContainer) slice.setEnd(node, selected.endOffset);
      if (slice.collapsed) continue;
      const text = slice.toString();
      const element = node.parentElement?.closest("span");
      const span = element?.getBoundingClientRect();
      const run = span && bounds(paperPoint(frame, paper, span.left, span.top), paperPoint(frame, paper, span.right, span.bottom));
      const boxes = Array.from(slice.getClientRects());
      // PDF.js 的单个 span 是完整文字 run。完整选中时，以 span 实测框为准，
      // 避免不同平台 Range 字体度量产生的边缘偏差，旋转和缩放后仍能对齐。
      const fullRun = element?.childNodes.length === 1 && element.firstChild === node &&
        slice.startContainer === node && slice.endContainer === node &&
        slice.startOffset === 0 && slice.endOffset === node.textContent?.length &&
        boxes.length > 0 && run && run.width > 0 && run.height > 0;
      let first: PdfRect | undefined;
      // 同一完整文字 run 在混合字体回退时可能返回多个 Range 矩形。
      // 已有精确的行框，完整选区只输出一次该矩形。
      for (const box of fullRun ? [span!] : boxes) {
        if (!box.width || !box.height) continue;
        const r = fullRun ? { ...run } : bounds(paperPoint(frame, paper, box.left, box.top), paperPoint(frame, paper, box.right, box.bottom));
        if (r.width < .05 || r.height < .05) continue;
        // 浏览器会把中文字体的上下留白算入 Range。在未旋转的 PDF 空间内按文字层行高收紧，
        // 保留局部选字宽度，避免高亮跨行、下划线落到下一行。
        if (run && run.height > 0 && r.height > run.height && r.height < run.height * 1.8) {
          r.y = run.y;
          r.height = run.height;
        }
        if (!first) first = r;
        joinRun(rects, r);
        if (box.top < area.bottom && box.bottom > area.top) {
          result.x = (box.left + box.right) / 2;
          result.y = box.top;
        }
      }
      if (!first) continue;
      if (lastLine !== undefined && Math.abs(first.y - lastLine) > first.height * .6) parts.push("\n");
      lastLine = first.y;
      parts.push(text);
    }
    const quote = parts.join("").trim();
    if (quote && rects.length) result.pages.push({ pageIndex, rects, quote });
  }
  return result.pages.length ? result : null;
}
