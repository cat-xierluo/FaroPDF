import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { ReaderController } from "../reader";
import type { PdfAnnotationType } from "../../shared/pdf/annotation";
import { newMark, type Mark } from "./reviewModel";
import { changeReviewDefault, createReviewDefaults, markPropertyValues, newMarkAppearance, propertyKeys,
  reviseMarkProperties, reviseSelectedMark, type MarkPropertyEdit, type PropertyPatch } from "./reviewProperties";
import { reduceMarkJournal, useMarkJournal, type Journal } from "./useMarkJournal";
import { parseAnnotationSidecar } from "./sidecar";

const time = "2027-01-01T00:00:00.000Z";
const frame = { x: 40, y: 70, width: 320, height: 500, turn: 90 as const };
const mark = (type: PdfAnnotationType, extra: Partial<Mark> = {}) => newMark({
  type, pageIndex: 0, rects: [{ x: 60, y: 90, width: 185, height: 32 }],
  ...newMarkAppearance(createReviewDefaults(), type), content: "虚构说明",
  ...extra,
});
const edit = (m: Mark, patch: PropertyPatch, extra: Partial<MarkPropertyEdit> = {}): MarkPropertyEdit =>
  ({ id: m.id, type: m.type, pageIndex: m.pageIndex, patch, updatedAt: time, ...extra });
const journal = (local: Mark[]): Journal => ({ local, before: [], after: [], ready: true, changed: false });
const applied = (m: Mark, patch: PropertyPatch) => {
  const result = reviseMarkProperties(m, patch, time, frame);
  expect(result.status).toBe("changed");
  if (result.status !== "changed") throw Error("expected property change");
  return result.mark;
};

describe("批注属性域", () => {
  test("各工具只接受明确属性；不同默认颜色、笔宽与透明度不串工具", () => {
    const base = createReviewDefaults();
    let next = changeReviewDefault(base, "rectangle", {
      color: "#222832", strokeWidth: 8, strokeStyle: "dashed", opacity: .35, fillColor: "#FFE052",
    });
    next = changeReviewDefault(next, "ink", { color: "#175CE8", strokeWidth: 5, opacity: .6 });
    next = changeReviewDefault(next, "highlight", { color: "#89DD9C" });
    next = changeReviewDefault(next, "textbox", { fontSize: 20 });
    next = changeReviewDefault(next, "stamp", { stampName: "evidence" });
    expect(newMarkAppearance(next, "rectangle")).toEqual({
      color: "#222832", opacity: .35, style: { strokeWidth: 8, strokeStyle: "dashed", fillColor: "#FFE052" },
    });
    expect(newMarkAppearance(next, "ink")).toEqual({ color: "#175CE8", opacity: .6, style: { strokeWidth: 5 } });
    expect(newMarkAppearance(next, "highlight")).toEqual({ color: "#89DD9C", opacity: .52 });
    expect(newMarkAppearance(next, "underline")).toEqual({ color: base.underline.color, opacity: 1, style: { strokeWidth: 1.4 } });
    expect(newMarkAppearance(next, "strikeout")).toEqual(newMarkAppearance(base, "strikeout"));
    expect(newMarkAppearance(next, "note")).toEqual(newMarkAppearance(base, "note"));
    for (const type of ["ellipse", "line", "arrow", "double-arrow"] as const)
      expect(newMarkAppearance(next, type)).toEqual(newMarkAppearance(base, type));
    expect(newMarkAppearance(next, "textbox")).toEqual({ color: base.textbox.color, opacity: 1, style: { fontSize: 20 } });
    expect(newMarkAppearance(next, "stamp")).toEqual({
      color: base.stamp.color, opacity: 1, style: { fontSize: 17, strokeWidth: 2 }, stamp: { name: "evidence", label: "证据" },
    });
    expect(changeReviewDefault(next, "ink", { strokeStyle: "dashed" })).toBe(next);
    expect(changeReviewDefault(next, "arrow", { fillColor: "#FFE052" })).toBe(next);
    expect(changeReviewDefault(next, "ink", { strokeWidth: Number.NaN })).toBe(next);
    expect(changeReviewDefault(next, "ink", { color: "#175ce8" })).toBe(next);
    expect(propertyKeys("note")).toEqual(["color"]);
    expect(propertyKeys("stamp")).toEqual(["color", "stampName"]);
    expect(base.rectangle.strokeWidth).toBe(2);
  });

  test("已有批注读取实际历史样式而不是新建默认值；只修改支持字段，保留其它数据", () => {
    const old = mark("rectangle", { style: { strokeWidth: 9, strokeStyle: "dashed", fillColor: "#89dd9c", fontFamily: "Fixture" },
      author: { displayName: "合成作者" }, quote: "原摘录", opacity: .42 });
    expect(markPropertyValues(old)).toEqual({ color: old.color, strokeWidth: 9, strokeStyle: "dashed",
      fillColor: "#89dd9c", opacity: .42 });
    const changed = applied(old, { color: "#175CE8", fillColor: "" });
    expect(changed).toEqual({ ...old, color: "#175CE8", updatedAt: time,
      style: { strokeWidth: 9, strokeStyle: "dashed", fontFamily: "Fixture" } });
    expect(changed.rects).toBe(old.rects);
    expect(old.style?.fillColor).toBe("#89dd9c");
    const oldInk = mark("ink", { style: { strokeWidth: 4, strokeStyle: "dashed" } });
    expect(applied(oldInk, { opacity: .4 }).style).toEqual(oldInk.style);
    expect(reviseMarkProperties(oldInk, { strokeStyle: "solid" }, time).status).toBe("unsupported");
    expect(reviseMarkProperties(old, { color: old.color.toLowerCase() }, time).status).toBe("unchanged");
    expect(reviseMarkProperties(old, { color: "not a color" }, time).status).toBe("invalid");
    expect(reviseMarkProperties(old, { opacity: 1.1 }, time).status).toBe("invalid");
    expect(reviseMarkProperties(old, { strokeWidth: 0 }, time).status).toBe("invalid");
    expect(reviseMarkProperties(old, { color: "#175CE8" }, "invalid timestamp").status).toBe("invalid");
  });

  test("文本框字号改变才重排；无页框、放不下、嵌入批注拒绝修改", () => {
    const m = mark("textbox", { content: "合成说明\n第二行", rects: [{ x: 60, y: 75, width: 185, height: 24 }] });
    const changed = applied(m, { fontSize: 24 });
    expect(changed.style?.fontSize).toBe(24);
    expect(changed.content).toBe(m.content);
    expect(changed.rects[0].height).toBeCloseTo(8 + 2 * 24 * 1.3);
    expect(changed.rects[0].y).toBe(frame.y);
    expect(applied(m, { color: "#175CE8" }).rects).toBe(m.rects);
    expect(reviseMarkProperties(m, { fontSize: 24 }, time).status).toBe("needs-frame");
    expect(reviseMarkProperties(m, { fontSize: 24 }, time, { ...frame, width: NaN }).status).toBe("needs-frame");
    expect(reviseMarkProperties({ ...m, content: m.content!.repeat(500) }, { fontSize: 24 }, time, frame).status).toBe("overflow");
    expect(reviseMarkProperties({ ...m, embedded: true }, { color: "#175CE8" }, time).status).toBe("readonly");
    expect(m.style?.fontSize).toBe(14);
  });

  test("图章模板名和标签原子变更；不隐式降级历史或自定义图章", () => {
    const m = mark("stamp");
    const changed = applied(m, { stampName: "important" });
    expect(changed.stamp).toEqual({ name: "important", label: "重点" });
    expect(changed.color).toBe(m.color);
    const custom = { ...m, stamp: { name: "custom" as const, label: "合成章", image: "data:image/png;base64,AA==" } };
    expect(reviseMarkProperties(custom, { stampName: "todo" }, time).status).toBe("unsupported");
    expect(applied(custom, { color: "#175CE8" }).stamp).toBe(custom.stamp);
    const historical = { ...m, stamp: { name: "forReview" as const, label: "FOR REVIEW" } };
    expect(reviseMarkProperties(historical, { stampName: "reviewed" }, time).status).toBe("unsupported");
  });

  test("journal 采用同一 ID 最新正文、类型和页码；只选中项进历史，无变化保留 redo", () => {
    const a = mark("rectangle"), b = mark("rectangle");
    const initial = journal([a, b]);
    const concurrent = { ...a, content: "最新正文" };
    const updatedJournal = reduceMarkJournal(initial, { type: "put", items: [concurrent] });
    const changed = reduceMarkJournal(updatedJournal, { type: "properties", edit: edit(a, { strokeWidth: 6 }) });
    expect(changed.local.find(m => m.id === a.id)).toMatchObject({ content: "最新正文", style: { strokeWidth: 6 } });
    expect(changed.local.find(m => m.id === b.id)).toBe(b);
    expect(changed.before.length).toBe(updatedJournal.before.length + 1);
    const undone = reduceMarkJournal(changed, { type: "undo" });
    expect(undone.local).toEqual(updatedJournal.local);
    expect(reduceMarkJournal(undone, { type: "properties", edit: edit(a, { strokeWidth: 2 }) })).toBe(undone);
    expect(reduceMarkJournal(undone, { type: "properties", edit: edit(a, { fontSize: 14 }) })).toBe(undone);
    expect(reduceMarkJournal(undone, { type: "redo" }).local).toEqual(changed.local);
    expect(reviseSelectedMark([b], edit(a, { color: "#175CE8" })).status).toBe("missing");
    expect(reviseSelectedMark([{ ...a, type: "note" }], edit(a, { color: "#175CE8" })).status).toBe("stale-type");
    expect(reviseSelectedMark([{ ...a, pageIndex: 1 }], edit(a, { color: "#175CE8" })).status).toBe("stale-page");
    expect(reviseSelectedMark([{ ...a, embedded: true }], edit(a, { color: "#175CE8" })).status).toBe("readonly");
  });

  test("属性提交仍遵守已有侧车并发写保护，保留本次窗口修改且不覆盖另一窗口", async () => {
    const identity = "fixture-properties-conflict.new";
    const key = "faropdf.review.v1." + identity;
    localStorage.removeItem(key);
    const reader = {
      state: { document: { name: "fixture.pdf", path: "fictional/fixture.pdf", pageCount: 1 } },
      getReviewIdentity: async () => identity,
    } as unknown as ReaderController;
    const hook = renderHook(() => useMarkJournal(reader, false));
    try {
      await waitFor(() => expect(hook.result.current.ready).toBe(true));
      const a = mark("rectangle");
      act(() => hook.result.current.dispatch({ type: "put", items: [a] }));
      const external = localStorage.getItem(key)! + "\n";
      localStorage.setItem(key, external);
      act(() => hook.result.current.dispatch({ type: "properties", edit: edit(a, { strokeWidth: 7 }) }));
      expect(localStorage.getItem(key)).toBe(external);
      expect(hook.result.current.local.find(m => m.id === a.id)?.style?.strokeWidth).toBe(7);
      expect(hook.result.current.unsaved).toBe(true);
      expect(hook.result.current.error).toContain("另一窗口");
    } finally { hook.unmount(); localStorage.removeItem(key); }
  });

  test("真实 journal hook 属性修改、复开、撤销重做、同一手势单条历史及 no-op 不写侧车", async () => {
    const identity = "fixture-properties-document.new";
    const key = "faropdf.review.v1." + identity;
    localStorage.removeItem(key);
    const reader = {
      state: { document: { name: "fixture.pdf", path: "fictional/fixture.pdf", pageCount: 1 } },
      getReviewIdentity: async () => identity,
    } as unknown as ReaderController;
    const hook = renderHook(() => useMarkJournal(reader, false));
    try {
      await waitFor(() => expect(hook.result.current.ready).toBe(true));
      const a = mark("rectangle"), b = mark("ink");
      act(() => hook.result.current.dispatch({ type: "put", items: [a, b] }));
      const rawBefore = localStorage.getItem(key)!;
      act(() => hook.result.current.dispatch({ type: "properties", edit: edit(a, { strokeWidth: 7, opacity: .45 }) }));
      const rawAfter = localStorage.getItem(key)!;
      const parsed = parseAnnotationSidecar(rawAfter);
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.annotations.find(m => m.id === a.id)).toMatchObject({ opacity: .45, style: { strokeWidth: 7 } });
      expect(parsed.annotations.find(m => m.id === b.id)).toEqual(b);
      expect(rawBefore).not.toBe(rawAfter);
      act(() => hook.result.current.dispatch({ type: "properties", edit: edit(a, { strokeWidth: 7, opacity: .45 }) }));
      expect(localStorage.getItem(key)).toBe(rawAfter);
      act(() => hook.result.current.dispatch({ type: "undo" }));
      expect(hook.result.current.local.find(m => m.id === a.id)).toEqual(a);
      expect(hook.result.current.redo).toBe(true);
      act(() => hook.result.current.dispatch({ type: "redo" }));
      expect(hook.result.current.local.find(m => m.id === a.id)?.style?.strokeWidth).toBe(7);
      hook.unmount();
      const reopened = renderHook(() => useMarkJournal(reader, false));
      try {
        await waitFor(() => expect(reopened.result.current.ready).toBe(true));
        expect(reopened.result.current.local).toEqual(parseAnnotationSidecar(localStorage.getItem(key)!).annotations);
        expect(reopened.result.current.undo).toBe(false);
      } finally { reopened.unmount(); }
    } finally { hook.unmount(); localStorage.removeItem(key); }
  });
});
