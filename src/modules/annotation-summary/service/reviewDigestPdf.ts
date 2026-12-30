import { PDFDocument, rgb } from "pdf-lib";
import { createReviewFont, finishReviewFont } from "../../../shared/pdf/reviewFont";
import { kinds, type Mark } from "../../annotation/reviewModel";
import { markDetails, pageGroups } from "./reviewDigest";

/** 汇总独立生成。只写筛选出的标记及来源页码，不复制原 PDF 或在末尾截断长备注。 */
export async function reviewDigestPdf(name: string, list: Mark[]) {
  const pdf = await PDFDocument.create();
  const font = await createReviewFont(pdf, [
    "FaroPDF / 批注汇总·条批注涉及页原文第原文档本机0123456789", name,
    ...list.flatMap(m => [kinds[m.type], ...markDetails(m)]),
  ].join(" "));
  const blue = rgb(.08, .32, .84), ink = rgb(.1, .15, .26), muted = rgb(.32, .38, .49);
  const width = 595, height = 842;
  const groups = pageGroups(list);
  const title = name.replace(/[\r\n\t]/g, " ");
  pdf.setTitle("批注汇总 · " + title);
  let current = 0;
  function addPage() {
    const page = pdf.addPage([width, height]);
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
      page.drawCircle({ x: 47 + 4 * col, y: 799 - 4 * row, size: 1.5, color: blue });
    }
    page.drawText("FaroPDF    /    批注汇总", { x: 67, y: 791, size: 11, font, color: blue });
    page.drawText(list.length + " 条批注    ·    涉及 " + groups.length + " 页", { x: 416, y: 791, size: 10, font, color: muted });
    page.drawLine({ start: { x: 46, y: 775 }, end: { x: 548, y: 775 }, thickness: .6, color: blue });
    page.drawText(String(pdf.getPageCount()).padStart(2, "0"), { x: 526, y: 30, size: 10, font, color: muted });
    if (current) page.drawText("原文第 " + current + " 页", { x: 46, y: 30, size: 10, font, color: muted });
    return page;
  }
  let page = addPage(), y = 748;
  function room(space: number) {
    if (y - space >= 44) return;
    page = addPage();
    y = 748;
  }
  function paragraph(text: string, size: number, x: number, color: typeof ink) {
    const draw = (line: string) => {
      room(size + 6);
      page.drawText(line, { font, size, x, y, color });
      y -= size + 6;
    };
    for (const block of text.replace(/\t/g, "  ").split(/\r\n?|\n/)) {
      let line = "", taken = 0;
      for (const c of block) {
        const advance = font.widthOfTextAtSize(c, size);
        if (taken + advance > 546 - x) {
          draw(line);
          line = "";
          taken = 0;
        }
        line += c;
        taken += advance;
      }
      draw(line);
    }
  }
  paragraph(title, 16, 46, ink);
  for (const { pageIndex, marks } of groups) {
    current = pageIndex + 1;
    room(82);
    y -= 9;
    paragraph("第 " + current + " 页    /    " + marks.length + " 条", 12, 46, blue);
    for (const mark of marks) {
      room(46);
      y -= 4;
      const [r, g, b] = [1, 3, 5].map(i => parseInt(mark.color.slice(i, i + 2), 16) / 255);
      page.drawRectangle({ x: 48, y: y - 1, width: 9, height: 9, color: rgb(r, g, b) });
      paragraph(kinds[mark.type] + (mark.embedded ? "    ·    原文档" : "    ·    本机"), 10, 68, muted);
      for (const detail of markDetails(mark)) paragraph(detail, 11, 68, ink);
      y -= 5;
    }
  }
  await finishReviewFont(pdf, font);
  return pdf.save();
}
