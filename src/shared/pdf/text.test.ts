import { describe, expect, test } from "vitest";
import {
  buildSearchTextLayout,
  joinTextItemsForSearch,
  summarizePageTextLayerStates,
} from "./text";

describe("buildSearchTextLayout / joinTextItemsForSearch（单一拼接实现）", () => {
  test("layout.text 与 joinTextItemsForSearch 逐字符一致（含各种分隔决策）", () => {
    const strings = [
      "Fixture A · text page",
      "PAGE 2 / 2",
      "第二个中文段落",
      "ends with space ",
      " starts with space",
      "camelCase",
      "NextItem",
      "123",
      "456",
    ];
    const layout = buildSearchTextLayout(strings);
    expect(layout.text).toBe(joinTextItemsForSearch(strings));
  });

  test("segments 的 start/length 与 separator 重建出同一文本", () => {
    const strings = ["Fixture A · text page", "PAGE 2 / 2", "中文段", "落接续"];
    const layout = buildSearchTextLayout(strings);
    let rebuilt = "";
    layout.segments.forEach((segment, index) => {
      rebuilt += segment.separator;
      expect(segment.stringIndex).toBe(index);
      expect(segment.start).toBe(rebuilt.length);
      rebuilt += strings[segment.stringIndex].slice(0, segment.length);
    });
    expect(rebuilt).toBe(layout.text);
  });

  test("空串序列产出空文本零段落；空 item 已被上游过滤", () => {
    const layout = buildSearchTextLayout([]);
    expect(layout.text).toBe("");
    expect(layout.segments).toEqual([]);
  });

  test("大小写边界插入分隔空格（page + PAGE → page PAGE）", () => {
    const layout = buildSearchTextLayout(["Fixture A · text page", "PAGE 2 / 2"]);
    expect(layout.text).toBe("Fixture A · text page PAGE 2 / 2");
  });
});

describe("summarizePageTextLayerStates（ISS-RDR-03 文档级聚合，未探测≠缺失）", () => {
  test("fixture A（扫描→文字）与 fixture B（文字→扫描）都聚合为 partial", () => {
    expect(
      summarizePageTextLayerStates(
        [{ status: "missing" }, { status: "available", charCount: 420 }],
        2,
      ),
    ).toBe("partial");
    expect(
      summarizePageTextLayerStates(
        [{ status: "available", charCount: 420 }, { status: "missing" }],
        2,
      ),
    ).toBe("partial");
  });

  test("全卷 available → available；全卷 missing → missing；全 poor → poor", () => {
    expect(
      summarizePageTextLayerStates(
        Array.from({ length: 3 }, () => ({ status: "available" as const, charCount: 10 })),
        3,
      ),
    ).toBe("available");
    expect(
      summarizePageTextLayerStates(
        Array.from({ length: 3 }, () => ({ status: "missing" as const })),
        3,
      ),
    ).toBe("missing");
    expect(
      summarizePageTextLayerStates([{ status: "poor" }, { status: "poor" }], 2),
    ).toBe("poor");
  });

  test("available 但 0 字符按 poor 口径参与聚合（与 search 侧同判据）", () => {
    expect(
      summarizePageTextLayerStates(
        [{ status: "available", charCount: 500 }, { status: "available", charCount: 0 }],
        2,
      ),
    ).toBe("partial");
  });

  test("单页探测失败不把整卷标成 unknown：混合 available + 失败页 → partial", () => {
    expect(
      summarizePageTextLayerStates(
        [{ status: "available", charCount: 100 }, { status: "unknown", errorMessage: "boom" }],
        2,
      ),
    ).toBe("partial");
  });

  test("未探测页不计缺失：available + 未探测 → partial（不误报 missing）", () => {
    expect(
      summarizePageTextLayerStates(
        [{ status: "available", charCount: 100 }, { status: "unknown" }],
        2,
      ),
    ).toBe("partial");
  });

  test("全部未探测 → unknown；空输入 → unknown", () => {
    expect(summarizePageTextLayerStates([{ status: "unknown" }, { status: "unknown" }], 2)).toBe("unknown");
    expect(summarizePageTextLayerStates([], 0)).toBe("unknown");
  });

  test("纯扫描文档首页探测后即 missing（与既有首页探针行为一致的早期信号）", () => {
    expect(
      summarizePageTextLayerStates([{ status: "missing" }, { status: "unknown" }], 2),
    ).toBe("missing");
  });
});
