import {
  beginText, endText, moveText, PDFDocument, PDFHexString, PDFName, PDFString, rgb, setFontAndSize, showText,
} from "pdf-lib";

/** 只给出预定义编码，不嵌入字形或 ToUnicode。英文页脚会让仅测文字层的断言误判。 */
export async function createMixedChineseSample() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const font = "STSong-Light";
  const descendant = context.register(context.obj({
    Type: "Font", Subtype: "CIDFontType0", BaseFont: font, DW: 1000,
    CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("GB1"), Supplement: 0 },
    FontDescriptor: {
      Type: "FontDescriptor", FontName: font, Flags: 6, FontBBox: [0, -250, 1000, 880],
      ItalicAngle: 0, Ascent: 750, Descent: -250, CapHeight: 730, StemV: 60,
    },
  }));
  const ref = context.register(context.obj({
    Type: "Font", Subtype: "Type0", BaseFont: font,
    Encoding: "UniGB-UCS2-H", DescendantFonts: [descendant],
  }));
  const key = PDFName.of("Chinese");
  for (const title of ["目录", "附件", "回执"]) {
    const page = pdf.addPage([400, 600]);
    page.drawText("Sample", { x: 40, y: 40, size: 12 });
    page.node.setFontDictionary(key, ref);
    const encoded = Buffer.from("全文检索" + title, "utf16le").swap16().toString("hex");
    page.pushOperators(
      beginText(), setFontAndSize(key, 24), moveText(40, 500), showText(PDFHexString.of(encoded)), endText(),
    );
  }
  return Buffer.from(await pdf.save());
}

/** 在测试进程内创建，既不引用真实卷宗，也不触发网络或本地文件动作。 */
export async function createReadingSample() {
  const pdf = await PDFDocument.create();
  const pages = Array.from({ length: 3 }, () => pdf.addPage([400, 600]));
  pages.forEach((page, index) => {
    page.drawText("Section " + (index + 1), { x: 40, y: 532, size: 22 });
  });
  const first = pages[0];
  first.drawText("View Section 3", { x: 40, y: 455, size: 13, color: rgb(0.1, 0.3, 0.7) });
  first.drawText("External example", { x: 40, y: 395, size: 13 });
  const object = (fields: Record<string, unknown>) => pdf.context.register(pdf.context.obj({
    Type: "Annot", Subtype: "Link", Border: [0, 0, 0], ...fields,
  }));
  const direct = object({ Rect: [40, 448, 160, 470], Dest: [pages[2].ref, "Fit"] });
  const external = object({
    Rect: [40, 388, 160, 410],
    A: { S: "URI", URI: PDFString.of("https://example.invalid/fixture") },
  });
  first.node.set(PDFName.of("Annots"), pdf.context.obj([direct, external]));
  const outlines = pdf.context.nextRef();
  const item = pdf.context.register(pdf.context.obj({
    Title: PDFString.of("Second section"), Parent: outlines, Dest: [pages[1].ref, "Fit"],
  }));
  pdf.context.assign(outlines, pdf.context.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
  pdf.catalog.set(PDFName.of("Outlines"), outlines);
  return Buffer.from(await pdf.save());
}
