import {
  PDFDocument, PDFHexString, PDFString, PDFDict, PDFArray, PDFName, StandardFonts, EncryptedPDFError,
  drawObject, pushGraphicsState, popGraphicsState, type PDFFont, type PDFPage,
} from "pdf-lib";
import type { PdfAnnotationType, PdfPoint, PdfRect } from "../../shared/pdf/annotation";
import { createReviewFont, finishReviewFont } from "../../shared/pdf/reviewFont";
import { arrowHead, isMarkup, kinds, markBox, textLines, type Mark } from "./reviewModel";

const subtypes: Record<PdfAnnotationType, string> = {
  highlight: "Highlight", underline: "Underline", strikeout: "StrikeOut", note: "Text",
  textbox: "FreeText", rectangle: "Square", ellipse: "Circle", arrow: "Line",
  "double-arrow": "Line", line: "Line", ink: "Ink", stamp: "Stamp",
};
const num = (n: number) => {
  if (!Number.isFinite(n)) throw new Error("批注坐标无效，请检查标记。");
  return String(Math.round(n * 1000) / 1000);
};
const xy = (p: PdfPoint) => num(p.x) + " " + num(p.y);
const box = (r: PdfRect) => [r.x, r.y, r.x + r.width, r.y + r.height];
const rect = (r: PdfRect) => [r.x, r.y, r.width, r.height].map(num).join(" ") + " re";
const hex = (s: string) => {
  if (!/^#[a-f\d]{6}$/i.test(s)) throw new Error("无效的批注颜色。");
  return [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16) / 255);
};
const rgb = (s: string) => hex(s).map(num).join(" ");
const quad = ({ x, y, width: w, height: h }: PdfRect) => [x, y + h, x + w, y + h, x, y, x + w, y];
const line = (a: PdfPoint, b: PdfPoint) => xy(a) + " m " + xy(b) + " l S";

function ellipse(r: PdfRect) {
  const w = r.width / 2, h = r.height / 2;
  const x = r.x + w, y = r.y + h;
  const p = (u: number, v: number) => xy({ x: x + u * w, y: y + v * h });
  const k = .552285;
  return [p(1, 0), "m", p(1, k), p(k, 1), p(0, 1), "c", p(-k, 1), p(-1, k), p(-1, 0), "c",
    p(-1, -k), p(-k, -1), p(0, -1), "c", p(k, -1), p(1, -k), p(1, 0), "c h"].join(" ");
}

function paint(mark: Mark, width: number, font?: PDFFont) {
  const { type, style, color, rects } = mark;
  const r = rects[0];
  const ops = ["q /GS gs", rgb(color) + " RG", rgb(color) + " rg", num(width) + " w 1 J 1 j"];
  if (style?.strokeStyle === "dashed") ops.push("[5 3] 0 d");
  if (isMarkup(type)) {
    for (const part of rects) {
      if (type === "highlight") ops.push(rect(part) + " f");
      else {
        const y = part.y + part.height * (type === "underline" ? .09 : .48);
        ops.push(line({ x: part.x, y }, { x: part.x + part.width, y }));
      }
    }
  } else if (type === "rectangle" || type === "ellipse") {
    if (style?.fillColor) ops.push(rgb(style.fillColor) + " rg");
    ops.push(type === "rectangle" ? rect(r) : ellipse(r), style?.fillColor ? "B" : "S");
  } else if (mark.line) {
    const { start, end } = mark.line;
    ops.push(line(start, end), "[] 0 d");
    if (type !== "line") arrowHead(start, end, width).forEach(p => ops.push(line(p, end)));
    if (type === "double-arrow") arrowHead(end, start, width).forEach(p => ops.push(line(p, start)));
  } else if (mark.ink) {
    for (const stroke of mark.ink.strokes) {
      ops.push(stroke.map((p, i) => xy(p) + (i ? " l" : " m")).join(" ") + " S");
    }
  } else if (type === "note") {
    ops.push(rect(r) + " f", "0.15 0.18 0.28 RG 1 w");
    for (const ratio of [.36, .54, .72]) {
      const y = r.y + r.height * ratio;
      ops.push(line({ x: r.x + r.width * .21, y }, { x: r.x + r.width * (ratio < .4 ? .54 : .79), y }));
    }
  } else if ((type === "textbox" || type === "stamp") && font) {
    const size = style?.fontSize ?? 14;
    const text = mark.stamp?.label ?? mark.content ?? "";
    if (type === "stamp") ops.push(rect(r) + " S");
    ops.push(rect(r) + " W n");
    textLines(text, r.width - 8, size).forEach((part, index) => {
      const y = r.y + r.height - 4 - size - index * size * 1.3;
      const x = type === "stamp" ? r.x + (r.width - font.widthOfTextAtSize(part, size)) / 2 : r.x + 4;
      ops.push("BT /F0 " + num(size) + " Tf " + num(x) + " " + num(y) + " Td " + font.encodeText(part).toString() + " Tj ET");
    });
  } else throw new Error("无法写入该批注，请检查样式。");
  return [...ops, "Q"].join("\n");
}

export function validateEditable(doc: PDFDocument, arranging = false) {
  if (doc.isEncrypted) throw new Error("加密 PDF 仅支持本机批注和导出汇总。");
  const key = PDFName.of;
  const form = doc.catalog.lookup(key("AcroForm"));
  const seen = new Set<PDFDict>();
  let fields = form instanceof PDFDict && form.has(key("XFA"));
  function check(object: PDFDict) {
    if (seen.has(object)) return;
    seen.add(object);
    if ((object.lookup(key("FT")) === key("Sig") && object.has(key("V"))) ||
        object.lookup(key("Type")) === key("Sig") || object.has(key("ByteRange")) && object.has(key("Contents"))) {
      throw new Error("此 PDF 带有数字签名。为保留签名有效性，请导出批注汇总。");
    }
    if (object.lookup(key("Subtype")) === key("Widget")) fields = true;
  }
  for (const [, item] of doc.context.enumerateIndirectObjects()) {
    if (item instanceof PDFDict) check(item);
  }
  // 字段树和页内 Widget 也可直接嵌在字典中，不一定各自拥有间接引用。
  const pending = form instanceof PDFDict ? [form.lookup(key("Fields"))] : [];
  const visited = new Set<PDFArray>();
  while (pending.length) {
    const list = pending.pop();
    if (!(list instanceof PDFArray) || visited.has(list)) continue;
    visited.add(list);
    if (list.size()) fields = true;
    for (let i = 0; i < list.size(); i++) {
      const field = list.lookup(i);
      if (field instanceof PDFDict) {
        check(field);
        pending.push(field.lookup(key("Kids")));
      }
    }
  }
  for (const page of doc.getPages()) {
    const list = page.node.Annots();
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const item = list.lookup(i);
      if (item instanceof PDFDict) check(item);
    }
  }
  if (arranging && fields) throw new Error("此文档含交互表单。为避免字段丢失，暂不支持整理输出。");
}

export async function openForCopy(bytes: Uint8Array, arranging = false) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false }).catch(reason => {
    // pdf-lib 的 ES5 构建在部分引擎中返回普通 Error，使用同版本错误常量兜底。
    if (reason instanceof EncryptedPDFError || reason?.message === new EncryptedPDFError().message) {
      throw new Error("加密 PDF 仅支持本机批注和导出汇总。");
    }
    throw new Error("无法安全写入 PDF，请检查源文件。");
  });
  validateEditable(doc, arranging);
  return doc;
}

function writeMark(doc: PDFDocument, page: PDFPage, m: Mark, flat: boolean, font?: PDFFont) {
  const { context } = doc;
  const r = markBox(m);
  const width = m.style?.strokeWidth ?? 1.4;
  const pad = m.type === "highlight" || m.type === "note" || m.type === "textbox" ? 0 : width + .2;
  const area = box({ x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 });
  const opacity = m.opacity ?? (m.type === "highlight" ? .52 : 1);
  const state = { Type: "ExtGState", CA: opacity, ca: opacity, BM: m.type === "highlight" ? "Multiply" : "Normal" };
  // 外观和 Rect 共享绝对用户空间。旋转交给页面自身，阅读视图的临时旋转不会写入 PDF。
  const appearance = context.register(context.flateStream(paint(m, width, font), {
    Type: "XObject", Subtype: "Form", BBox: area,
    Resources: { ExtGState: { GS: state }, ...(font && { Font: { F0: font.ref } }) },
  }));
  if (flat) {
    const name = page.node.newXObject("Faro", appearance);
    page.pushOperators(pushGraphicsState(), drawObject(name), popGraphicsState());
    return;
  }
  const note = [m.quote && "「" + m.quote + "」", m.stamp?.label, m.content].filter(Boolean).join("\n");
  const annotation = context.obj({
    Type: "Annot", Subtype: subtypes[m.type], Rect: area, P: page.ref, F: 4,
    T: PDFHexString.fromText("FaroPDF"), Subj: PDFHexString.fromText(kinds[m.type]),
    NM: PDFHexString.fromText(m.id), Contents: PDFHexString.fromText(note),
    M: PDFString.fromDate(new Date(m.updatedAt)), CreationDate: PDFString.fromDate(new Date(m.createdAt)),
    C: hex(m.color), CA: opacity, AP: { N: appearance },
    BS: { W: width, S: m.style?.strokeStyle === "dashed" ? "D" : "S", D: [5, 3] },
    ...(isMarkup(m.type) && { QuadPoints: m.rects.flatMap(quad) }),
    ...(m.style?.fillColor && { IC: hex(m.style.fillColor) }),
    ...(m.line && { L: [m.line.start.x, m.line.start.y, m.line.end.x, m.line.end.y],
      LE: [m.type === "double-arrow" ? "OpenArrow" : "None", m.type === "line" ? "None" : "OpenArrow"] }),
    ...(m.ink && { InkList: m.ink.strokes.map(stroke => stroke.flatMap(p => [p.x, p.y])) }),
    ...(m.type === "note" && { Name: "Comment", Open: false }),
    ...(m.type === "textbox" && { DA: PDFString.of("/F0 " + (m.style?.fontSize ?? 14) + " Tf " + rgb(m.color) + " rg") }),
  });
  page.node.addAnnot(context.register(annotation));
}

export async function addReviewMarks(doc: PDFDocument, marks: Mark[], flat = false) {
  const local = marks.filter(m => !m.embedded);
  const visibleText = local.filter(m => m.type === "stamp" || m.type === "textbox")
    .map(m => m.stamp?.label ?? m.content ?? "").join("");
  const chinese = Array.from(visibleText).some(c => c.charCodeAt(0) > 127);
  const font = !visibleText ? undefined : chinese
    ? await createReviewFont(doc, visibleText) : await doc.embedFont(StandardFonts.Helvetica);
  for (const mark of local) {
    if (!Number.isInteger(mark.pageIndex) || mark.pageIndex < 0 || mark.pageIndex >= doc.getPageCount() || !mark.rects.length) {
      throw new Error("批注页码或区域无效，未保存。");
    }
    writeMark(doc, doc.getPage(mark.pageIndex), mark, flat, font);
  }
  if (chinese && font) await finishReviewFont(doc, font);
}

export async function annotatedCopy(bytes: Uint8Array, marks: Mark[], flat: boolean) {
  const doc = await openForCopy(bytes);
  await addReviewMarks(doc, marks, flat);
  return doc.save({ updateFieldAppearances: false });
}
