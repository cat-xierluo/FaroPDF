import { describe, expect, test } from "vitest";
import {
  appendRecentFile,
  removeRecentFile,
  RECENT_FILE_LIMIT,
  updateRecentPosition,
  type AppendRecentFileInput,
} from "./recentFiles";
import type { RecentPdfFile } from "./types";

function entry(path: string, overrides: Partial<RecentPdfFile> = {}): RecentPdfFile {
  return { path, name: path.split("/").pop() ?? path, lastOpenedAt: `2026-08-30T00:00:0${path.length % 10}Z`, ...overrides };
}

function input(path: string, overrides: Partial<AppendRecentFileInput> = {}): AppendRecentFileInput {
  return { path, name: path.split("/").pop() ?? path, lastOpenedAt: "2026-08-30T12:00:00.000Z", ...overrides };
}

describe("appendRecentFile（ISS-RDR-05 最近文件写入模型）", () => {
  test("新条目 unshift 到队首并刷新 lastOpenedAt", () => {
    const entries = [entry("/docs/a.pdf"), entry("/docs/b.pdf")];

    const next = appendRecentFile(entries, input("/docs/c.pdf"));

    expect(next.map((file) => file.path)).toEqual(["/docs/c.pdf", "/docs/a.pdf", "/docs/b.pdf"]);
    expect(next[0]?.lastOpenedAt).toBe("2026-08-30T12:00:00.000Z");
  });

  test("重开同 path 去重：置顶 + 刷新时间 + 沿用旧 lastPage/lastZoom", () => {
    const entries = [
      entry("/docs/a.pdf", { lastPage: 7, lastZoom: 1.75 }),
      entry("/docs/b.pdf"),
      entry("/docs/a (copy).pdf"),
    ];

    const next = appendRecentFile(entries, input("/docs/a.pdf"));

    expect(next.filter((file) => file.path === "/docs/a.pdf")).toHaveLength(1);
    expect(next[0]?.path).toBe("/docs/a.pdf");
    expect(next[0]?.lastPage).toBe(7);
    expect(next[0]?.lastZoom).toBe(1.75);
    expect(next.map((file) => file.path)).toEqual(["/docs/a.pdf", "/docs/b.pdf", "/docs/a (copy).pdf"]);
  });

  test("重开时显式 lastPage/lastZoom 覆盖旧值", () => {
    const entries = [entry("/docs/a.pdf", { lastPage: 7, lastZoom: 1.75 })];

    const next = appendRecentFile(entries, input("/docs/a.pdf", { lastPage: 2, lastZoom: 1 }));

    expect(next[0]?.lastPage).toBe(2);
    expect(next[0]?.lastZoom).toBe(1);
  });

  test("超出上限截断到 RECENT_FILE_LIMIT", () => {
    const entries = Array.from({ length: RECENT_FILE_LIMIT }, (_, index) => entry(`/docs/old-${index}.pdf`));

    const next = appendRecentFile(entries, input("/docs/new.pdf"));

    expect(next).toHaveLength(RECENT_FILE_LIMIT);
    expect(next[0]?.path).toBe("/docs/new.pdf");
    expect(next[next.length - 1]?.path).toBe(`/docs/old-${RECENT_FILE_LIMIT - 2}.pdf`);
  });
});

describe("removeRecentFile", () => {
  test("按 path 移除单条，其余保持原序", () => {
    const entries = [entry("/docs/a.pdf"), entry("/docs/b.pdf"), entry("/docs/c.pdf")];

    const next = removeRecentFile(entries, "/docs/b.pdf");

    expect(next.map((file) => file.path)).toEqual(["/docs/a.pdf", "/docs/c.pdf"]);
  });

  test("path 不存在时原样返回", () => {
    const entries = [entry("/docs/a.pdf")];

    expect(removeRecentFile(entries, "/docs/missing.pdf")).toEqual(entries);
  });
});

describe("updateRecentPosition", () => {
  test("把最终 lastPage/lastZoom 写回匹配条目，其它条目不动", () => {
    const entries = [
      entry("/docs/a.pdf", { lastPage: 1, lastZoom: 1 }),
      entry("/docs/b.pdf", { lastPage: 4, lastZoom: 2 }),
    ];

    const next = updateRecentPosition(entries, "/docs/a.pdf", 5, 1.5);

    expect(next[0]).toMatchObject({ path: "/docs/a.pdf", lastPage: 5, lastZoom: 1.5 });
    expect(next[1]).toMatchObject({ path: "/docs/b.pdf", lastPage: 4, lastZoom: 2 });
  });

  test("非法值（非正页码 / 非正缩放）跳过该字段，不写脏数据", () => {
    const entries = [entry("/docs/a.pdf", { lastPage: 3, lastZoom: 1.25 })];

    expect(updateRecentPosition(entries, "/docs/a.pdf", 0, 1.5)[0]).toMatchObject({ lastPage: 3, lastZoom: 1.5 });
    expect(updateRecentPosition(entries, "/docs/a.pdf", 2, Number.NaN)[0]).toMatchObject({ lastPage: 2, lastZoom: 1.25 });
  });

  test("path 无匹配时原样返回", () => {
    const entries = [entry("/docs/a.pdf")];

    expect(updateRecentPosition(entries, "/docs/other.pdf", 5, 2)).toEqual(entries);
  });
});
