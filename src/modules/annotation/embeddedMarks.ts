import type { PdfAnnotationType, PdfRect } from "../../shared/pdf/annotation";
import { bounds } from "./pageFrame";
import type { Mark } from "./reviewModel";
import type { PdfRawTextContent } from "../reader/pdfReaderService";

const supported = new Map<string, PdfAnnotationType>([
  ["Highlight", "highlight"], ["Underline", "underline"], ["StrikeOut", "strikeout"],
  ["Text", "note"], ["FreeText", "textbox"], ["Ink", "ink"], ["Square", "rectangle"],
  ["Circle", "ellipse"], ["Line", "line"], ["Stamp", "stamp"],
]);

function numbers(raw: unknown) {
  return Array.isArray(raw) || ArrayBuffer.isView(raw)
    ? Array.from(raw as ArrayLike<number>) : [];
}
function stringValue(value: unknown) {
  if (!value || typeof value !== "object" || !("str" in value)) return "";
  return typeof value.str === "string" ? value.str.trim() : "";
}
function markupRects(points: number[]): PdfRect[] {
  const result = [];
  for (let i = 0; i + 7 < points.length; i += 8) {
    const q = points.slice(i, i + 8);
    if (!q.every(Number.isFinite)) continue;
    const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
    result.push(bounds({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) }));
  }
  return result;
}

/** 仅读取普通标记的有限字段。页面链接、动作、附件、弹窗及富文本都不进入批注模型。 */
export function embeddedMarks(raw: unknown[], pageIndex: number): Mark[] {
  const marks: Mark[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    const subtype = supported.get(String(a.subtype));
    if (!subtype || (Number(a.annotationFlags) & (1 | 2 | 32))) continue;
    const box = numbers(a.rect);
    if (box.length !== 4 || !box.every(Number.isFinite)) continue;
    const rects = markupRects(numbers(a.quadPoints));
    if (!rects.length) rects.push(bounds({ x: box[0], y: box[1] }, { x: box[2], y: box[3] }));
    const rgb = numbers(a.color);
    const color = rgb.length === 3 ? "#" + rgb.map(v => (v & 255).toString(16).padStart(2, "0")).join("").toUpperCase() : "#FFE052";
    const ends = Array.isArray(a.lineEndings) ? a.lineEndings : [];
    const arrows = ends.filter(e => /Arrow/.test(String(e))).length;
    const type = subtype === "line" && arrows ? (arrows === 2 ? "double-arrow" : "arrow") : subtype;
    const contents = stringValue(a.contentsObj);
    const author = stringValue(a.titleObj);
    const quote = author === "FaroPDF" && contents.startsWith("「") ? /^「([\s\S]*?)」(?:\n|$)/.exec(contents) : null;
    marks.push({ pageIndex, type, rects, color, embedded: true, id: "embedded-" + pageIndex + "-" + (a.id ?? marks.length),
      content: quote ? contents.slice(quote[0].length).trim() : contents, quote: quote?.[1],
      author: { displayName: author }, createdAt: "", updatedAt: "" });
  }
  return marks;
}

/** 外部高亮常常只有 QuadPoints。按字形基线和被覆盖的字符范围补摘录，保留已有备注。 */
export function fillQuotes(marks: Mark[], text: PdfRawTextContent) {
  for (const mark of marks) {
    if (mark.quote || !["highlight", "underline", "strikeout"].includes(mark.type)) continue;
    const pieces: string[] = [];
    for (const item of text.items) {
      const t = item.transform;
      if (!item.str || !t || !item.width || Math.abs(t[1]) > .01 || t[0] <= 0) continue;
      const chars = Array.from(item.str);
      const y = t[5] + Math.abs(t[3]) * .35;
      const step = item.width / chars.length;
      const part = chars.filter((_, i) => {
        const x = t[4] + (i + .5) * step;
        return mark.rects.some(r => y >= r.y && y <= r.y + r.height && x >= r.x && x <= r.x + r.width);
      }).join("");
      if (part) pieces.push(part);
    }
    mark.quote = pieces.join(" ").trim() || undefined;
  }
}
