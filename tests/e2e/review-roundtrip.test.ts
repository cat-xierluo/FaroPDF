import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { PDFDocument, PDFName, PDFDict, PDFString, degrees } from "pdf-lib";
import { describe, expect, test } from "vitest";
import { loadPdfFromBytes, type PdfJsLoadingTaskLike } from "../../src/modules/reader/pdfReaderService";
import { pageFrame, paperPoint, toFraction } from "../../src/modules/annotation/pageFrame";
import { embeddedMarks } from "../../src/modules/annotation/embeddedMarks";
import { fitTextBox, newMark, textLines } from "../../src/modules/annotation/reviewModel";
import { annotatedCopy } from "../../src/modules/annotation/reviewPdf";
import { startBoard, boardReducer, sourceSheets } from "../../src/modules/pages/pageBoard";
import { executePageAssembly } from "../../src/modules/pages/executePageAssembly";
import { createReadingSample } from "./readingSample";

const require = createRequire(import.meta.url);
const views = [0, 1, 2].map(pageIndex => ({ pageIndex, width: 400, height: 600, scale: 1, rotation: 0 as const }));
const base = { pageIndex: 0, rects: [{ x: 40, y: 529, width: 88, height: 20 }], color: "#FFE052" };
const highlight = newMark({ ...base, type: "highlight", quote: "Section 1", content: "核对原件" });
const note = newMark({ ...base, type: "note", content: "中文便笺", pageIndex: 2 });
const open = (data: Uint8Array) => loadPdfFromBytes({ data, fileName: "review.pdf" }, {
  async configureWorker() {
    const { GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  },
  async getDocument(params) {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    return getDocument(params) as unknown as PdfJsLoadingTaskLike;
  },
});

describe("点阵阅读器的 PDF 往返", () => {
  test("靠近裁剪框底部时自动平移文本框，整页也放不下则不提交截断文本", () => {
    const frame = pageFrame({ ...views[0], viewBox: [39, 70, 380, 650] });
    const m = newMark({ ...base, type: "textbox", content: "校对原件中的第一行\n第二行\n末行",
      rects: [{ x: 192, y: 76, width: 185, height: 26.2 }], style: { fontSize: 14 } });
    const fitted = fitTextBox(m, frame)!;
    expect(fitted.rects[0].y).toBe(70);
    expect(fitted.rects[0].height).toBeCloseTo(8 + 14 * 1.3 * 3);
    expect(textLines(fitted.content!, 177, 14)).toHaveLength(3);
    expect(fitTextBox({ ...m, content: m.content!.repeat(100) }, frame)).toBeNull();
  });

  test("带签名、加密和交互表单的输入在不支持的输出步骤停下，源字节不变", async () => {
    const signed = await PDFDocument.create();
    const p = signed.addPage();
    p.node.addAnnot(signed.context.register(signed.context.obj({
      Subtype: "Widget", FT: "Sig", V: { Type: "Sig" },
    })));
    const source = await signed.save();
    const encrypted = new Uint8Array(await readFile("tests/fixtures/reader/encrypted.pdf"));
    const form = new Uint8Array(await readFile("tests/fixtures/forms/reference-form.pdf"));
    for (const [input, reason] of [[source, /数字签名/], [encrypted, /加密/], [form, /表单/]] as const) {
      const original = input.slice();
      if (input !== form) await expect(annotatedCopy(input, [highlight], false)).rejects.toThrow(reason);
      await expect(executePageAssembly({ type: "page-operations", mode: "execute", pages: startBoard(views, 1).pages.slice(0, 1),
        sources: new Map([["original", input]]), marks: [] })).rejects.toThrow(reason);
      expect(input).toEqual(original);
    }
  });

  test("整理后同名目标分卷解析，目录层级、重复页自链接及部分提取能按新页序重开", async () => {
    const key = PDFName.of;
    const sample = async (name: string, target: number) => {
      const pdf = await PDFDocument.load(new Uint8Array(await createReadingSample()));
      const { context } = pdf;
      const pages = pdf.getPages();
      const named = PDFString.of("anchor");
      pdf.catalog.set(key("Names"), context.obj({ Dests: { Kids: [{ Names: [
        named, { D: [pages[target].ref, "XYZ", 55, 430, null] },
      ] }] } }));
      pdf.catalog.set(key("Dests"), context.obj({ home: [pages[0].ref, "Fit"] }));
      pages[0].node.set(key("Annots"), context.obj([
        context.register(context.obj({ Type: "Annot", Subtype: "Link", Rect: [40, 450, 110, 470], A: { S: "GoTo", D: named } })),
        context.register(context.obj({ Type: "Annot", Subtype: "Link", Rect: [40, 400, 110, 420], Dest: "home" })),
      ]));
      const root = context.nextRef(), group = context.nextRef(), child = context.nextRef();
      context.assign(root, context.obj({ Type: "Outlines", First: group, Last: group, Count: 2 }));
      context.assign(group, context.obj({ Title: PDFString.of(name), Dest: [pages[0].ref, "Fit"],
        Parent: root, First: child, Last: child, Count: 1 }));
      context.assign(child, context.obj({ Title: PDFString.of("Entry"), Parent: group, Dest: named }));
      pdf.catalog.set(key("Outlines"), root);
      return pdf.save();
    };
    const a = sourceSheets("original", views), b = sourceSheets("extra", views);
    const plan = { type: "page-operations", mode: "execute", marks: [], sources: new Map([
      ["original", await sample("Book A", 1)], ["extra", await sample("Book B", 2)],
    ]) } as const;
    const arranged = await executePageAssembly({ ...plan, marks: [], pages: [b[0], a[1], a[0], b[2], { ...b[0], id: "again" }] });
    const doc = await open(arranged.slice());
    try {
      const outlines = await doc.getOutline();
      expect(outlines.map(o => [o.title, o.pageNumber, o.children[0].pageNumber])).toEqual([["Book B", 1, 4], ["Book A", 3, 2]]);
      expect((await doc.getPageLinks!(0)).map(l => l.pageNumber)).toEqual([4, 1]);
      expect((await doc.getPageLinks!(2)).map(l => l.pageNumber)).toEqual([2, 3]);
      expect((await doc.getPageLinks!(4)).map(l => l.pageNumber)).toEqual([4, 5]);
    } finally { await doc.destroy(); }
    const single = await executePageAssembly({ ...plan, marks: [], pages: [a[0]] });
    const parsed = await PDFDocument.load(single);
    expect(parsed.getPage(0).node.Annots()?.size()).toBe(1);
    expect(parsed.context.enumerateIndirectObjects().filter(([, obj]) =>
      obj instanceof PDFDict && obj.get(key("Type")) === key("Page"))).toHaveLength(1);
    const excerpt = await open(single.slice());
    try {
      const items = await excerpt.getOutline();
      expect(items[0]).toMatchObject({ title: "Book A", pageNumber: 1, children: [] });
    } finally { await excerpt.destroy(); }
  }, 30_000);

  test("内置旋转、非零裁剪框及阅读旋转组合后仍回到同一用户坐标", () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const extra of [0, 90, 180, 270]) {
        const frame = pageFrame({ ...views[0], rotation, viewBox: [-20, 91, 505, 877] }, extra);
        const p = { x: 89.1, y: 508.4 };
        const pos = toFraction(frame, p);
        const actual = paperPoint(frame, { left: 142, top: -360, width: 801, height: 556 } as DOMRect,
          142 + pos.x * 801, -360 + pos.y * 556);
        expect(actual.x).toBeCloseTo(p.x);
        expect(actual.y).toBeCloseTo(p.y);
      }
    }
  });

  test("PDF.js 重读实际批注、原文与备注，原文件不变，印入页面时不重复保留批注", async () => {
    const source = new Uint8Array(await createReadingSample()), before = source.slice();
    const extra = [
      newMark({ ...base, type: "underline" }),
      newMark({ ...base, type: "strikeout" }),
      newMark({ ...base, type: "rectangle" }),
      newMark({ ...base, type: "ellipse" }),
      newMark({ ...base, type: "ink", ink: { strokes: [[{ x: 40, y: 530 }, { x: 100, y: 540 }]] } }),
      newMark({ ...base, type: "arrow", line: { start: { x: 41, y: 530 }, end: { x: 119, y: 544 } } }),
      newMark({ ...base, type: "textbox", content: "请复核" }),
      newMark({ ...base, type: "stamp", stamp: { name: "important", label: "重点" } }),
    ];
    const data = await annotatedCopy(source, [highlight, note, ...extra], false);
    const loaded = await open(data);
    try {
      const marks = embeddedMarks(await loaded.getPageAnnotations!(0), 0);
      expect(marks).toHaveLength(extra.length + 1);
      expect(marks.find(m => m.type === "highlight")).toMatchObject({
        quote: "Section 1", content: "核对原件", rects: base.rects, embedded: true,
      });
      expect(marks.find(m => m.type === "textbox")?.content).toBe("请复核");
      expect(embeddedMarks(await loaded.getPageAnnotations!(2), 2)[0].content).toBe("中文便笺");
      expect((await loaded.getPageLinks!(0)).length).toBe(1);
    } finally { await loaded.destroy(); }
    const flat = await open(await annotatedCopy(source, [highlight], true));
    try {
      expect(embeddedMarks(await flat.getPageAnnotations!(0), 0)).toEqual([]);
      expect(await flat.getPageLinks!(0)).toHaveLength(1);
    } finally { await flat.destroy(); }
    expect(source).toEqual(before);
  }, 30000);

  test("复制后独立旋转、删除、重排、撤销和选页提取。保留源旋转并重接内部链接", async () => {
    const pdf = await PDFDocument.load(new Uint8Array(await createReadingSample()));
    pdf.getPage(0).setRotation(degrees(90));
    const data = await annotatedCopy(await pdf.save(), [highlight], false);
    let state = startBoard(views, 1);
    const reduce = (a: Parameters<typeof boardReducer>[1]) => { state = boardReducer(state, a); };
    reduce({ type: "duplicate" });
    reduce({ type: "rotate", amount: 90 });
    reduce({ type: "move", at: 4 });
    reduce({ type: "select", id: state.pages[1].id });
    reduce({ type: "delete" });
    reduce({ type: "undo" });
    expect(state.pages).toHaveLength(4);
    reduce({ type: "redo" });
    reduce({ type: "all" });
    reduce({ type: "delete" });
    expect(state.pages.map(p => p.pageIndex)).toEqual([0, 2, 0]);
    const plan = { type: "page-operations", mode: "execute", sources: new Map([["original", data]]),
      pages: state.pages, marks: [note] } as const;
    const result = await executePageAssembly(plan);
    const loaded = await open(result.slice());
    try {
      expect((await loaded.getAllPageViewports()).map(p => p.rotation)).toEqual([90, 0, 180]);
      for (const [i, original] of [1, 3, 1].entries()) {
        expect((await loaded.getPageText(i)).text).toContain("Section " + original);
        const marks = embeddedMarks(await loaded.getPageAnnotations!(i), i);
        expect(marks.map(m => m.type)).toEqual([i === 1 ? "note" : "highlight"]);
      }
      const links = await loaded.getPageLinks!(0);
      expect(links).toHaveLength(1);
      expect(links[0].pageNumber).toBe(2);
    } finally { await loaded.destroy(); }
    const extract = await PDFDocument.load(await executePageAssembly({ ...plan, pages: [state.pages[0]] }));
    expect(extract.getPageCount()).toBe(1);
    const pages = extract.context.enumerateIndirectObjects().filter(([, o]) =>
      "get" in o && o.get(PDFName.of("Type")) === PDFName.of("Page"));
    expect(pages).toHaveLength(1);
  });
});
