import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTrace, segments, stagesFor, statistics, summarizeRuns, PREFIX } from "./open-baseline-report.mjs";

const row = (stage, elapsedMs, id = 1) => ({ id, source: "browser", stage, elapsedMs });
const rows = [
  row("selected", 1), row("source-return", 5), row("typed-array", 6),
  row("document-ready", 15), row("first-text-interactive", 19), row("first-ink", 23),
];
test("accepts only fixed diagnostics; no arbitrary fields or stale identities", () => {
  assert.equal(parseTrace("unrelated message"), null);
  assert.deepEqual(parseTrace(PREFIX + JSON.stringify(rows[0])), rows[0]);
  assert.throws(() => parseTrace(PREFIX + JSON.stringify({ ...rows[0], path: "synthetic" })));
  assert.throws(() => stagesFor([...rows, row("selected", 24)], "browser"));
  assert.throws(() => stagesFor([...rows.slice(0, 5), row("first-ink", 24, 2)], "browser"));
});
test("ink/text are independent parallel post-document intervals", () => {
  assert.deepEqual(segments(stagesFor(rows, "browser")), {
    sourceReturn: 4, typedArray: 1, getDocument: 9, firstInk: 8, firstTextInteractive: 4,
  });
  const scan = [
    ...rows.slice(0, 4), rows[5],
    { id: 1, source: "browser", stage: "first-text-interactive", status: "NOT_AVAILABLE", reason: "no-text" },
  ];
  assert.equal(segments(stagesFor(scan, "browser")).firstTextInteractive, "NOT_AVAILABLE");
  assert.throws(() => stagesFor(rows.slice(0, 5), "browser"));
});
test("p95 is max of three; missing metrics never become zeros", () => {
  const result = statistics([1, 2, 3]);
  assert.equal(result.p50Ms, 2);
  assert.equal(result.p95Ms, 3);
  assert.equal(result.repeatableUnder20Percent, false);
  assert.equal(statistics([100, 101, 99]).repeatableUnder20Percent, true);
  assert.deepEqual(statistics([1, "NOT_AVAILABLE", 3]), { status: "NOT_AVAILABLE", samples: 2 });
  assert.equal(summarizeRuns([]).every(group => group.status === "INCOMPLETE"), true);
});

test("Rust record contains only numeric durations and actual payload lengths", async () => {
  const { parseRustTrace } = await import("./open-baseline-report.mjs");
  const row = { readMs: 2, serializeMs: 3, sourceBytes: 20, ipcJsonBytes: 65 };
  const prefix = "[FaroPDF] reader-open-perf-rust ";
  assert.deepEqual(parseRustTrace(prefix + JSON.stringify(row)), row);
  assert.throws(() => parseRustTrace(prefix + JSON.stringify({ ...row, name: "synthetic.pdf" })));
});

test("native join requires one isolated Rust response and verified synthetic page", async () => {
  const { nativeRun } = await import("./open-baseline-report.mjs");
  const frontendLines = rows.map(row => PREFIX + JSON.stringify({ ...row, source: "native" }));
  const rustLines = ['[FaroPDF] reader-open-perf-rust {"readMs":2,"serializeMs":3,"sourceBytes":20,"ipcJsonBytes":65}'];
  const input = { fixture: "text-300", repeat: 1, frontendLines, rustLines, pageVerified: true };
  assert.equal(nativeRun(input).ipcJsonBytes, 65);
  assert.equal(nativeRun(input).segments.rustRead, 2);
  assert.equal(nativeRun(input).rustSerializeMs, 3);
  assert.throws(() => nativeRun({ ...input, rustLines: [...rustLines, ...rustLines] }));
  assert.throws(() => nativeRun({ ...input, pageVerified: false }));
});

test("constant/coarse heap is unavailable; repeated sample labels do not count as three runs", async () => {
  const { usableSampledHeap } = await import("./open-baseline-report.mjs");
  assert.equal(usableSampledHeap({ min: 10000000, peak: 10000000, samples: 20 }), "NOT_AVAILABLE");
  assert.equal(usableSampledHeap({ min: 10, peak: 20, samples: 1 }), "NOT_AVAILABLE");
  assert.equal(usableSampledHeap({ min: 10, peak: 20, samples: 3 }), 20);
  const run = { fixture: "text-300", repeat: 1, status: "MEASURED", segments: segments(stagesFor(rows, "browser")) };
  assert.equal(summarizeRuns([run, run, run])[0].status, "INCOMPLETE");
});
