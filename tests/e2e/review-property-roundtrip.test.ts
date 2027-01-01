import { createHash } from "node:crypto";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber,
  PDFRawStream, PDFString } from "pdf-lib";
import { expect, test } from "vitest";
import type { PdfAnnotationType } from "../../src/shared/pdf/annotation";
import { newMark, type Mark } from "../../src/modules/annotation/reviewModel";
import { createReviewDefaults, newMarkAppearance, type PropertyPatch } from "../../src/modules/annotation/reviewProperties";
import { reduceMarkJournal, type Journal } from "../../src/modules/annotation/useMarkJournal";
import { annotatedCopy } from "../../src/modules/annotation/reviewPdf";
import { buildAnnotationSidecar, parseAnnotationSidecar } from "../../src/modules/annotation/sidecar";

const time = "2027-01-01T12:00:00.000Z";
const name = PDFName.of;
const numbers = (dict: PDFDict, key: string) => {
  const items = dict.lookup(name(key), PDFArray);
  return Array.from({ length: items.size() }, (_, i) => items.lookup(i, PDFNumber).asNumber());
};
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const paint = (hex: string) => rgb(hex).map(n => String(Math.round(n * 1000) / 1000)).join(" ");
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const make = (type: PdfAnnotationType, extra: Partial<Mark> = {}) => newMark({
  type, pageIndex: 0, rects: [{ x: 50, y: 110, width: 185, height: 40 }],
  ...newMarkAppearance(createReviewDefaults(), type), ...extra,
});

test("新建和既有批注属性从 journal、schema 1 侧车到实际 PDF 批注及外观往返一致", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const originalMark = make("note", { content: "已有批注" });
  const source = await annotatedCopy(await pdf.save(), [originalMark], false);
  const before = hash(source);
  const rows: [Mark, PropertyPatch][] = [
    [make("highlight", { quote: "Fixture text" }), { color: "#89DD9C" }],
    [make("underline"), { color: "#175CE8" }],
    [make("strikeout"), { color: "#222832" }],
    [make("note", { content: "合成便笺" }), { color: "#FF91BC" }],
    [make("ink", { ink: { strokes: [[{ x: 50, y: 110 }, { x: 100, y: 130 }]] } }),
      { color: "#175CE8", strokeWidth: 5, opacity: .45 }],
    [make("rectangle"), { color: "#222832", strokeWidth: 7, strokeStyle: "dashed", opacity: .6, fillColor: "#89DD9C" }],
    [make("ellipse"), { color: "#159461", strokeWidth: 3, strokeStyle: "dashed", opacity: .8, fillColor: "#FFAB53" }],
    ...(["line", "arrow", "double-arrow"] as const).map((type): [Mark, PropertyPatch] => [
      make(type, { line: { start: { x: 50, y: 110 }, end: { x: 235, y: 150 } } }),
      { color: "#8755DC", strokeWidth: 4, strokeStyle: "dashed", opacity: .7 },
    ]),
    [make("textbox", { content: "虚构说明\n另一行" }), { color: "#175CE8", fontSize: 20 }],
    [make("stamp"), { color: "#222832", stampName: "important" }],
  ];
  const marks = rows.map(([m]) => m);
  let journal: Journal = { local: marks, before: [], after: [], ready: true, changed: false };
  const frame = { x: 0, y: 0, width: 400, height: 600, turn: 0 as const };
  for (const [m, patch] of rows) {
    journal = reduceMarkJournal(journal, { type: "properties", edit: {
      id: m.id, type: m.type, pageIndex: m.pageIndex, patch, updatedAt: time, frame,
    } });
  }
  expect(journal.before).toHaveLength(rows.length);
  const undo = reduceMarkJournal(journal, { type: "undo" });
  expect(undo.local.find(m => m.type === "stamp")?.stamp?.name).toBe("reviewed");
  const redo = reduceMarkJournal(undo, { type: "redo" });
  expect(redo.local).toEqual(journal.local);

  const sidecar = parseAnnotationSidecar(JSON.stringify(buildAnnotationSidecar({
    document: { path: "", fingerprint: "fictional-roundtrip", pageCount: 1 }, annotations: redo.local,
  })));
  expect(sidecar.schemaVersion).toBe(1);
  const output = await annotatedCopy(source, sidecar.annotations, false);
  expect(hash(source)).toBe(before);
  const read = await PDFDocument.load(output);
  const annotations = read.getPage(0).node.Annots()!;
  expect(annotations.size()).toBe(rows.length + 1);
  const byId = new Map<string, PDFDict>();
  for (let i = 0; i < annotations.size(); i++) {
    const annotation = annotations.lookup(i, PDFDict);
    byId.set(annotation.lookup(name("NM"), PDFHexString).decodeText(), annotation);
  }
  const embedded = byId.get(originalMark.id)!;
  expect(embedded.lookup(name("Contents"), PDFHexString).decodeText()).toBe("已有批注");
  expect(numbers(embedded, "C")).toEqual(rgb(originalMark.color));

  for (const mark of sidecar.annotations) {
    const dict = byId.get(mark.id)!;
    expect(numbers(dict, "C")).toEqual(rgb(mark.color));
    expect(dict.lookup(name("CA"), PDFNumber).asNumber()).toBe(mark.opacity);
    const border = dict.lookup(name("BS"), PDFDict);
    expect(border.lookup(name("W"), PDFNumber).asNumber()).toBe(mark.style?.strokeWidth ?? 1.4);
    expect(border.lookup(name("S"), PDFName)).toBe(name(mark.style?.strokeStyle === "dashed" ? "D" : "S"));
    if (mark.style?.strokeStyle === "dashed") expect(numbers(border, "D")).toEqual([5, 3]);
    if (mark.style?.fillColor) expect(numbers(dict, "IC")).toEqual(rgb(mark.style.fillColor));
    else expect(dict.has(name("IC"))).toBe(false);
    if (mark.type === "textbox") {
      expect(dict.lookup(name("DA"), PDFString).decodeText()).toContain("20 Tf");
      expect(dict.lookup(name("Contents"), PDFHexString).decodeText()).toBe("虚构说明\n另一行");
    }
    if (mark.type === "stamp") expect(dict.lookup(name("Contents"), PDFHexString).decodeText()).toBe("重点");
    const appearance = dict.lookup(name("AP"), PDFDict).lookup(name("N"), PDFRawStream);
    const state = appearance.dict.lookup(name("Resources"), PDFDict)
      .lookup(name("ExtGState"), PDFDict).lookup(name("GS"), PDFDict);
    expect(state.lookup(name("CA"), PDFNumber).asNumber()).toBe(mark.opacity);
    expect(state.lookup(name("ca"), PDFNumber).asNumber()).toBe(mark.opacity);
    const operators = new TextDecoder().decode(decodePDFRawStream(appearance).decode());
    expect(operators).toContain(paint(mark.color) + " RG");
    expect(operators).toContain((mark.style?.strokeWidth ?? 1.4) + " w");
    if (mark.style?.strokeStyle === "dashed") expect(operators).toContain("[5 3] 0 d");
    else expect(operators).not.toContain("[5 3] 0 d");
    if (mark.style?.fillColor) expect(operators).toContain(paint(mark.style.fillColor) + " rg");
    if (mark.type === "textbox") expect(operators).toContain("20 Tf");
    if (mark.type === "stamp") expect(operators).toContain("17 Tf");
  }
}, 30_000);
