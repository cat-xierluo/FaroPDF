import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFObjectCopier, PDFHexString, degrees,
  type PDFPage,
} from "pdf-lib";
import type { Sheet } from "./pageBoard";
import { bindPageNavigation, writeOutlines, type OutlineBranch } from "./pageNavigation";
import { addReviewMarks, openForCopy } from "../annotation/reviewPdf";
import type { Mark } from "../annotation/reviewModel";

export interface PageAssembly {
  type: "page-operations";
  mode: "execute";
  pages: Sheet[];
  sources: Map<string, Uint8Array>;
  marks: Mark[];
}

const key = PDFName.of;

interface CopiedPage {
  page: PDFPage;
  source: PDFPage;
  sheet: Sheet;
  annotations?: PDFArray;
}

/** 先映射输出页，再重接本卷显式目的地。避免 /P 或 /Dest 递归带回被排除的原页。 */
function copyAnnotations(items: CopiedPage[], output: PDFDocument, navigation: ReturnType<typeof bindPageNavigation>) {
  if (!items.length) return;
  const copier = PDFObjectCopier.for(items[0].source.doc.context, output.context);
  for (const { page, source, annotations, sheet } of items) {
    if (!annotations) continue;
    for (let i = 0; i < annotations.size(); i++) {
      const dict = annotations.lookupMaybe(i, PDFDict);
      if (!dict || dict.get(key("Subtype")) === key("Popup")) continue;
      const copy = dict.clone();
      // 所有页引用只指向本次输出。附属弹框由阅读器据标记 Contents 重建。
      for (const name of ["P", "Popup", "Parent", "IRT", "Dest", "A", "AA", "StructParent"]) copy.delete(key(name));
      const action = dict.lookupMaybe(key("A"), PDFDict);
      if (dict.get(key("Subtype")) === key("Link")) {
        const dest = navigation.destination(dict, { page, source });
        if (dest) {
          const link = copier.copy(copy);
          link.set(key("Dest"), dest);
          link.set(key("P"), page.ref);
          page.node.addAnnot(output.context.register(link));
          continue;
        } else if (action?.get(key("S")) === key("URI")) {
          const direct = action.clone();
          direct.delete(key("Next"));
          copy.set(key("A"), direct);
        } else continue;
      }
      const copied = copier.copy(copy);
      copied.set(key("P"), page.ref);
      copied.set(key("NM"), PDFHexString.fromText(sheet.id + "-" + i));
      page.node.addAnnot(output.context.register(copied));
    }
  }
}

/** 仅在另存时解析源字节。每个输入按批复制共享字体/图片，同一源页可产生多个独立实例。 */
export async function executePageAssembly(plan: PageAssembly) {
  if (plan.mode !== "execute" || plan.type !== "page-operations" || !plan.pages.length ||
      new Set(plan.pages.map(p => p.id)).size !== plan.pages.length) {
    throw new Error("请至少保留一页，并检查页序。");
  }
  const output = await PDFDocument.create();
  const results = new Map<string, PDFPage>();
  const outlines: OutlineBranch[] = [];
  const sources = new Set(plan.pages.map(p => p.source));
  for (const id of sources) {
    if (id === null) continue;
    const data = plan.sources.get(id);
    if (!data) throw new Error("插入的文件不可用，请重新插入。");
    const input = await openForCopy(data, true);
    const pages = plan.pages.filter(p => p.source === id);
    const originals = input.getPages();
    const annots = new Map<number, PDFArray | undefined>();
    for (const p of pages) {
      const source = originals[p.pageIndex];
      if (!source || !Number.isInteger(p.pageIndex)) throw new Error("选择的页面超出源文件范围。");
      if (!annots.has(p.pageIndex)) {
        annots.set(p.pageIndex, source.node.Annots());
        source.node.delete(key("Annots"));
        source.node.delete(key("AA"));
      }
    }
    const copies = await output.copyPages(input, pages.map(s => s.pageIndex));
    const items = copies.map((page, i) => {
      const sheet = pages[i], source = originals[sheet.pageIndex];
      results.set(sheet.id, page);
      return { page, source, sheet, annotations: annots.get(sheet.pageIndex) };
    });
    const navigation = bindPageNavigation(input, output, items);
    copyAnnotations(items, output, navigation);
    for (const branch of navigation.outlines) outlines.push(branch);
  }
  const local = new Map<number, Mark[]>();
  for (const m of plan.marks) {
    if (m.embedded) continue;
    if (!local.has(m.pageIndex)) local.set(m.pageIndex, []);
    local.get(m.pageIndex)!.push(m);
  }
  const remapped: Mark[] = [];
  plan.pages.forEach((p, i) => {
    const page = p.source === null ? output.addPage([p.width, p.height]) : output.addPage(results.get(p.id)!);
    page.setRotation(degrees((page.getRotation().angle + p.rotation + 360) % 360));
    if (p.source === "original") {
      for (const m of local.get(p.pageIndex) ?? []) remapped.push({ ...m, id: m.id + "-" + p.id, pageIndex: i });
    }
  });
  writeOutlines(output, outlines);
  await addReviewMarks(output, remapped);
  return output.save({ updateFieldAppearances: false });
}
