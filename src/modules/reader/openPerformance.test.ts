import { afterEach, describe, expect, test, vi } from "vitest";
import { beginOpenPerf, OPEN_PERF_FLAG, putOpenPerf, takeOpenPerf } from "./openPerformance";

afterEach(() => {
  sessionStorage.removeItem(OPEN_PERF_FLAG);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("reader open diagnostics", () => {
  test("disabled by default", () => {
    expect(beginOpenPerf("native")).toBeUndefined();
  });
  test("each trace has fixed sanitized fields, deduplicates and clears only own marks", () => {
    sessionStorage.setItem(OPEN_PERF_FLAG, "1");
    let now = 0;
    const mark = vi.fn(), clearMarks = vi.fn();
    vi.stubGlobal("performance", { now: () => ++now, mark, clearMarks });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const a = beginOpenPerf("native")!, b = beginOpenPerf("browser")!;
    const file = { path: "/synthetic-private/test.pdf" };
    putOpenPerf(file, a);
    expect(takeOpenPerf(file)).toBe(a);
    expect(takeOpenPerf(file)).toBeUndefined();
    a.mark("source-return");
    a.mark("source-return");
    a.unavailable("first-text-interactive", "no-text");
    a.dispose();
    a.mark("typed-array");
    b.mark("typed-array");
    const payloads = log.mock.calls.map(([prefix, json]) => {
      expect(prefix).toBe("[FaroPDF] reader-open-perf");
      expect(json).not.toContain("synthetic-private");
      return JSON.parse(json as string);
    });
    expect(payloads.filter(row => row.id === a.id).map(row => row.stage)).toEqual(["selected", "source-return", "first-text-interactive"]);
    expect(payloads.find(row => row.stage === "first-text-interactive")).toEqual({
      id: a.id, source: "native", stage: "first-text-interactive", status: "NOT_AVAILABLE", reason: "no-text",
    });
    expect(payloads.filter(row => row.id === b.id).map(row => row.stage)).toEqual(["selected", "typed-array"]);
    expect(clearMarks.mock.calls.every(([name]) => name.includes(`:${a.id}:`))).toBe(true);
    expect(mark.mock.calls.filter(([name]) => name === `faropdf:open:${a.id}:source-return`)).toHaveLength(1);
  });
});
