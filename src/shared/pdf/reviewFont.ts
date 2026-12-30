import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, type PDFDocument, type PDFFont } from "pdf-lib";
import { getFontkit, loadChineseFontBytes } from "./fontLoader";

let sourceBytes: Promise<Uint8Array> | undefined;

/**
 * 思源黑体按字形区分多个字体字典。当前 fontkit 生成 FDSelect 时把最近添加的
 * 字典当成当前字典。按字典分组预登记所需字形，避免中西文交替时错用局部子程序。
 * 这里只读本包自带的思源字体。文档、字体子集、已用字形均不跨会话缓存。
 */
export async function createReviewFont(doc: PDFDocument, text: string) {
  sourceBytes ??= loadChineseFontBytes().catch(error => {
    sourceBytes = undefined;
    throw error;
  });
  const [kit, bytes] = await Promise.all([getFontkit(), sourceBytes]);
  const source = kit.create(bytes);
  const cff = Reflect.get(source, "CFF ") as { fdForGlyph?: (id: number) => number } | undefined;
  if (!cff?.fdForGlyph) throw new Error("无法读取本地字体字典。");
  const groups = new Map<number, string[]>([[cff.fdForGlyph(0), []]]);
  for (const ch of new Set(text)) {
    if (ch.charCodeAt(0) < 32) continue;
    const glyph = source.glyphForCodePoint(ch.codePointAt(0)!);
    if (!glyph.id) throw new Error("本机字体缺少部分字符，建议使用 Markdown 汇总保留原文。");
    const id = cff.fdForGlyph(glyph.id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(ch);
  }
  doc.registerFontkit({ create: (input, name) => input === bytes ? source : kit.create(input, name) });
  const font = await doc.embedFont(bytes, { subset: true, features: { liga: false, clig: false, calt: false } });
  for (const group of groups.values()) for (const char of group) font.encodeText(char);
  return font;
}

/**
 * @pdf-lib/fontkit 1.1.1 的 CFFSubset 用原表 length 写入头部 offSize，思源黑体会变成 29。
 * 只访问本次新嵌入的字体引用。CFF1 头的绝对偏移量可用 4 字节表达，索引各有独立宽度。
 */
export async function finishReviewFont(doc: PDFDocument, font: PDFFont) {
  await font.embed();
  const key = PDFName.of;
  const root = doc.context.lookup(font.ref, PDFDict);
  const descendant = root.lookup(key("DescendantFonts"), PDFArray).lookup(0, PDFDict);
  const descriptor = descendant.lookup(key("FontDescriptor"), PDFDict);
  const ref = descriptor.get(key("FontFile3"));
  if (!(ref instanceof PDFRef)) return;
  const stream = doc.context.lookup(ref);
  if (!(stream instanceof PDFRawStream) || stream.dict.get(key("Subtype")) !== key("CIDFontType0C")) return;
  const bytes = decodePDFRawStream(stream).decode();
  if (bytes[0] !== 1 || bytes[2] !== 4 || bytes.length < 5) throw new Error("中文字体子集格式异常，未输出文件。");
  if (bytes[3] >= 1 && bytes[3] <= 4) return;
  bytes[3] = 4;
  doc.context.assign(ref, doc.context.flateStream(bytes, { Subtype: "CIDFontType0C" }));
}
