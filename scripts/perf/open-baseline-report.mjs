/** Shared, strict summary of normal browser/native opened-file diagnostics. */
import { BASELINE_PROFILE, LARGE_PROFILE, LARGE_FIXTURES, fixtureById } from "./large-open-fixtures.mjs";
export const STAGES = ["selected", "source-return", "typed-array", "document-ready", "first-ink", "first-text-interactive"];
export const PREFIX = "[FaroPDF] reader-open-perf ";
export const FIXTURES = [
  { id: "text-300", file: "judgment-text-300pages.pdf", pages: 300, text: true },
  { id: "scan-60", file: "dossier-scan-60pages.pdf", pages: 60, text: false },
  { id: "mixed-100", file: "dossier-mixed-100pages.pdf", pages: 100, text: false },
  { id: "index-40", file: "evidence-index-40pages.pdf", pages: 40, text: true },
];

export function fixturesForProfile(profile = BASELINE_PROFILE, fixtureId) {
  if (fixtureId !== undefined && profile !== LARGE_PROFILE) throw new Error("single tier requires explicit large profile");
  if (profile === BASELINE_PROFILE) return FIXTURES;
  if (profile === LARGE_PROFILE) return fixtureId === undefined ? LARGE_FIXTURES : [fixtureById(fixtureId)];
  throw new Error("unknown open baseline profile");
}

/** Large fresh-open summaries are intentionally never a switch/cancel report. */
function validateLargeRuns(runs) {
  const sources = new Set();
  for (const run of runs) {
    const expected = fixtureById(run.fixture);
    if (run.profile !== LARGE_PROFILE || run.kind !== "fresh-open" || !["browser", "native"].includes(run.source)
        || ![1, 2, 3].includes(run.repeat) || !["INCOMPLETE", "MEASURED"].includes(run.status)) {
      throw new Error("invalid large fresh-open run");
    }
    sources.add(run.source);
    if (run.status !== "MEASURED") continue;
    if (run.sourceBytes !== expected.sourceBytes || run.sourceSha256 !== expected.sha256 || !run.stages || !run.segments) throw new Error("large source evidence missing");
    const rows = STAGES.map(stage => ({ id: 1, source: run.source, stage, elapsedMs: run.stages[stage] }));
    const map = stagesFor(rows, run.source);
    const timing = segments(map);
    const fields = run.source === "native" ? [...Object.keys(timing), "rustRead", "rustSerialize"] : Object.keys(timing);
    if (Object.keys(run.stages).length !== STAGES.length || !STAGES.every(stage => Object.hasOwn(run.stages, stage))
        || !STAGES.every(stage => Number.isFinite(run.stages[stage]))
        || Object.keys(run.segments).length !== fields.length || !fields.every(key => Object.hasOwn(run.segments, key))
        || Object.entries(timing).some(([key, value]) => run.segments[key] !== value)) throw new Error("invalid large milestone evidence");
    if (run.source === "native") {
      if (!Number.isFinite(run.rustReadMs) || run.rustReadMs < 0 || !Number.isFinite(run.rustSerializeMs) || run.rustSerializeMs < 0
          || !Number.isSafeInteger(run.ipcJsonBytes) || run.ipcJsonBytes < expected.sourceBytes
          || run.segments.rustRead !== run.rustReadMs || run.segments.rustSerialize !== run.rustSerializeMs) throw new Error("large native payload evidence missing");
    } else if ([run.ipcJsonBytes, run.rustReadMs, run.rustSerializeMs].some(value => value !== "NOT_AVAILABLE")) {
      throw new Error("browser must not report native metrics");
    }
  }
  if (sources.size > 1) throw new Error("browser and native measurements must remain separate");
}

export function parseTrace(text) {
  if (!text.startsWith(PREFIX)) return null;
  const row = JSON.parse(text.slice(PREFIX.length));
  if (!Number.isSafeInteger(row.id) || row.id <= 0 || !["native", "browser", "preloaded"].includes(row.source)
    || !STAGES.includes(row.stage)) throw new Error("invalid diagnostic identity");
  const unavailable = row.status === "NOT_AVAILABLE";
  const keys = unavailable ? ["id", "source", "stage", "status", "reason"] : ["id", "source", "stage", "elapsedMs"];
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) throw new Error("unexpected diagnostic field");
  if (unavailable ? (!["first-ink", "first-text-interactive"].includes(row.stage)
      || !["no-text", "probe-not-observed"].includes(row.reason))
    : (!Number.isFinite(row.elapsedMs) || row.elapsedMs < 0)) throw new Error("invalid diagnostic value");
  return row;
}

export function stagesFor(rows, source) {
  if (!rows.length || new Set(rows.map(row => row.id)).size !== 1 || rows.some(row => row.source !== source)) {
    throw new Error("ambiguous open trace");
  }
  const map = Object.fromEntries(rows.map(row => [row.stage, row.status === "NOT_AVAILABLE" ? row.status : row.elapsedMs]));
  if (Object.keys(map).length !== rows.length) throw new Error("duplicate milestone");
  for (const stage of STAGES.slice(0, 4)) if (!Number.isFinite(map[stage])) throw new Error("incomplete open trace");
  for (let i = 1; i < 4; i++) if (map[STAGES[i]] < map[STAGES[i - 1]]) throw new Error("unordered source stages");
  for (const stage of STAGES.slice(4)) {
    if (map[stage] !== "NOT_AVAILABLE" && (!Number.isFinite(map[stage]) || map[stage] < map["document-ready"])) throw new Error("incomplete first-page trace");
  }
  return map;
}

export function segments(map) {
  // Ink and text are parallel branches after getDocument; never subtract one from the other.
  return {
    sourceReturn: map["source-return"] - map.selected,
    typedArray: map["typed-array"] - map["source-return"],
    getDocument: map["document-ready"] - map["typed-array"],
    firstInk: Number.isFinite(map["first-ink"]) ? map["first-ink"] - map["document-ready"] : "NOT_AVAILABLE",
    firstTextInteractive: Number.isFinite(map["first-text-interactive"]) ? map["first-text-interactive"] - map["document-ready"] : "NOT_AVAILABLE",
  };
}

export function statistics(values) {
  if (values.some(value => !Number.isFinite(value))) return { status: "NOT_AVAILABLE", samples: values.filter(Number.isFinite).length };
  if (values.length !== 3) return { status: "INCOMPLETE", samples: values.length };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, x) => sum + x, 0) / values.length;
  const cvPercent = mean === 0 ? (values.every(x => x === 0) ? 0 : null)
    : Math.sqrt(values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / values.length) / mean * 100;
  return { samples: 3, p50Ms: sorted[1], p95Ms: sorted[2], cvPercent,
    repeatableUnder20Percent: cvPercent !== null && cvPercent < 20 };
}

export function usableSampledHeap({ min, peak, samples }) {
  // Browser privacy rounding can return a constant placeholder. Such a reading
  // cannot establish a meaningful sampled peak, so leave it unavailable.
  return Number.isFinite(min) && Number.isFinite(peak) && peak > min && min > 0
    && Number.isSafeInteger(samples) && samples >= 2 ? peak : "NOT_AVAILABLE";
}

function largeStatistics(values) {
  // A complete sub-millisecond group cannot establish repeatability at coarse WebView clock granularity.
  if (values.length === 3 && values.every(value => Number.isFinite(value) && value >= 0 && value < 1)) {
    return { status: "NOT_AVAILABLE", samples: 3, reason: "RESOLUTION_LIMITED" };
  }
  return statistics(values);
}

export function summarizeRuns(runs, profile = BASELINE_PROFILE, fixtureId) {
  const selected = fixturesForProfile(profile, fixtureId);
  const fixtures = fixturesForProfile(profile);
  if (profile === LARGE_PROFILE) validateLargeRuns(runs);
  if (fixtureId !== undefined && runs.some(run => run.fixture !== fixtureId)) throw new Error("run does not match requested tier");
  return fixtures.map(fixture => {
    if (!selected.includes(fixture)) return { fixture: fixture.id, pages: fixture.pages, status: "NOT_RUN", samples: 0 };
    const group = runs.filter(run => run.fixture === fixture.id);
    const ok = group.filter(run => run.status === "MEASURED");
    if (group.length !== 3 || ok.length !== 3 || new Set(ok.map(run => run.repeat)).size !== 3 || ok.some(run => ![1, 2, 3].includes(run.repeat))) return { fixture: fixture.id, status: "INCOMPLETE", samples: ok.length };
    const metric = profile === LARGE_PROFILE ? largeStatistics : statistics;
    const metrics = Object.fromEntries(Object.keys(ok[0].segments).map(key => [
      key, metric(ok.map(run => run.segments[key])),
    ]));
    const available = Object.values(metrics).filter(metric => Object.hasOwn(metric, "repeatableUnder20Percent"));
    const repeatabilityStatus = !available.length ? "NOT_AVAILABLE"
      : available.some(metric => !metric.repeatableUnder20Percent) ? "NOT_MET"
      : profile === LARGE_PROFILE && available.length !== Object.keys(metrics).length ? "NOT_AVAILABLE" : "MET";
    const coarseMetrics = profile === LARGE_PROFILE ? Object.fromEntries([
      ["selectedToReady", "document-ready"], ["selectedToFirstInk", "first-ink"], ["selectedToFirstTextInteractive", "first-text-interactive"],
    ].map(([name, stage]) => [name, metric(ok.map(run => run.stages[stage] - run.stages.selected))])) : undefined;
    return { fixture: fixture.id, pages: fixture.pages, samples: 3, repeatabilityStatus, metrics, ...(coarseMetrics ? { coarseMetrics } : {}) };
  });
}

/** Native host must provide exactly one Rust payload record for one isolated real open. */
export function parseRustTrace(text) {
  const prefix = "[FaroPDF] reader-open-perf-rust ";
  if (!text.startsWith(prefix)) return null;
  const row = JSON.parse(text.slice(prefix.length));
  const keys = ["readMs", "serializeMs", "sourceBytes", "ipcJsonBytes"];
  if (Object.keys(row).length !== keys.length || !keys.every(k => Number.isFinite(row[k]) && row[k] >= 0)
    || !Number.isSafeInteger(row.sourceBytes) || !Number.isSafeInteger(row.ipcJsonBytes) || row.ipcJsonBytes < row.sourceBytes) {
    throw new Error("invalid Rust diagnostic");
  }
  return row;
}

export function nativeRun({ fixture, repeat, frontendLines, rustLines, pageVerified, sampledJsHeapPeakBytes = "NOT_AVAILABLE", profile = BASELINE_PROFILE, kind, openOutcome, fixtureSha256 }) {
  const expected = fixturesForProfile(profile).find(item => item.id === fixture);
  if (profile === LARGE_PROFILE && (kind !== "fresh-open" || openOutcome !== "loaded")) throw new Error("large native run must be a successful fresh open");
  if (!expected || ![1, 2, 3].includes(repeat) || pageVerified !== true) throw new Error("native synthetic fixture not verified");
  const traces = frontendLines.map(parseTrace).filter(Boolean);
  const rust = rustLines.map(parseRustTrace).filter(Boolean);
  if (rust.length !== 1) throw new Error("native run must have exactly one isolated Rust record");
  if (profile === LARGE_PROFILE && (rust[0].sourceBytes !== expected.sourceBytes || fixtureSha256 !== expected.sha256)) throw new Error("large native source bytes or hash mismatch");
  const map = stagesFor(traces, "native");
  if (!Number.isFinite(map["first-ink"]) || (expected.text ? !Number.isFinite(map["first-text-interactive"]) : map["first-text-interactive"] !== "NOT_AVAILABLE")) {
    throw new Error("native first-page evidence missing");
  }
  if (sampledJsHeapPeakBytes !== "NOT_AVAILABLE" && (!Number.isFinite(sampledJsHeapPeakBytes) || sampledJsHeapPeakBytes < 0)) throw new Error("invalid sampled heap");
  return {
    ...(profile === LARGE_PROFILE ? { profile, kind: "fresh-open", source: "native", sourceSha256: expected.sha256 } : {}),
    fixture, repeat, status: "MEASURED", stages: map,
    segments: { ...segments(map), rustRead: rust[0].readMs, rustSerialize: rust[0].serializeMs },
    rustReadMs: rust[0].readMs, rustSerializeMs: rust[0].serializeMs,
    sourceBytes: rust[0].sourceBytes, ipcJsonBytes: rust[0].ipcJsonBytes, sampledJsHeapPeakBytes,
  };
}
