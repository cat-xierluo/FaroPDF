import { describe, expect, test, vi } from "vitest";
import { internalPageLinks, resolveDestination } from "./internalPageLinks";

const viewport = {
  width: 400,
  height: 600,
  convertToViewportPoint: (x: number, y: number) => [x, 600 - y],
};
const base = { subtype: "Link", dest: [1], rect: [150, 505, 50, 485] };

describe("PDF 内部页间跳转", () => {
  test("命名目标、对象引用和页索引转换为有效展示页码，单一损坏项不影响其余项", async () => {
    const doc = {
      numPages: 3,
      getPageIndex: vi.fn(async () => 2),
      getDestination: vi.fn(async (name: string) => {
        if (name === "invalid") throw new Error("bad ref");
        return [{ num: 24, gen: 0 }];
      }),
    };
    const links = await internalPageLinks(doc, viewport, [
      { ...base, dest: "invalid" }, base,
      { ...base, dest: "named", rect: [-5, 610, 128, 590] },
    ]);
    expect(links).toEqual([
      { x: 50, y: 95, width: 100, height: 20, pageNumber: 2 },
      { x: 0, y: 0, width: 128, height: 10, pageNumber: 3 },
    ]);
    expect(doc.getPageIndex).toHaveBeenCalledOnce();
    for (const dest of [[3], [-1], [1.5], [null], {}, [], null]) {
      expect(await resolveDestination(doc, dest)).toBeUndefined();
    }
  });

  test("不为动作、外链、隐藏链接、越界或无效区域产生按钮，取消后不解析目标", async () => {
    const doc = { numPages: 3, getDestination: vi.fn(async () => [0]) };
    const items = [
      { url: "https://example.invalid" }, { unsafeUrl: "file:sample" },
      { js: "ignored" }, { actions: {} }, { action: "Print" }, { attachment: {} },
      { annotationFlags: 2 }, { annotationFlags: 32 }, { annotationFlags: 1 },
      { subtype: "Text" }, { rect: [0, 3, 1, 3] }, { rect: [4, 5, NaN, 2] },
      { rect: [500, 3, 520, 42] }, { rect: [] },
    ].map((item) => ({ ...base, dest: "unused", ...item }));
    expect(await internalPageLinks(doc, viewport, [null, ...items])).toEqual([]);
    const controller = new AbortController();
    controller.abort();
    expect(await internalPageLinks(doc, viewport, [{ ...base, dest: "unused" }], controller.signal)).toEqual([]);
    expect(doc.getDestination).not.toHaveBeenCalled();
  });
});
