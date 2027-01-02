/** Shared, strict summary of normal browser/native opened-file diagnostics. */
export const STAGES = ["selected", "source-return", "typed-array", "document-ready", "first-ink", "first-text-interactive"];
export const PREFIX = "[FaroPDF] reader-open-perf ";
export const FIXTURES = [
  { id: "text-300", file: "judgment-text-300pages.pdf", pages: 300, text: true },
  { id: "scan-60", file: "dossier-scan-60pages.pdf", pages: 60, text: false },
  { id: "mixed-100", file: "dossier-mixed-100pages.pdf", pages: 100, text: false },
  { id: "index-40", file: "evidence-index-40pages.pdf", pages: 40, text: true },
];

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

export function summarizeRuns(runs) {
  return FIXTURES.map(fixture => {
    const group = runs.filter(run => run.fixture === fixture.id);
    const ok = group.filter(run => run.status === "MEASURED");
    if (group.length !== 3 || ok.length !== 3 || new Set(ok.map(run => run.repeat)).size !== 3 || ok.some(run => ![1, 2, 3].includes(run.repeat))) return { fixture: fixture.id, status: "INCOMPLETE", samples: ok.length };
    const metrics = Object.fromEntries(Object.keys(ok[0].segments).map(key => [
      key, statistics(ok.map(run => run.segments[key])),
    ]));
    const available = Object.values(metrics).filter(metric => Object.hasOwn(metric, "repeatableUnder20Percent"));
    const repeatabilityStatus = !available.length ? "NOT_AVAILABLE" : available.every(metric => metric.repeatableUnder20Percent) ? "MET" : "NOT_MET";
    return { fixture: fixture.id, pages: fixture.pages, samples: 3, repeatabilityStatus, metrics };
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

export function nativeRun({ fixture, repeat, frontendLines, rustLines, pageVerified, sampledJsHeapPeakBytes = "NOT_AVAILABLE" }) {
  const expected = FIXTURES.find(item => item.id === fixture);
  if (!expected || ![1, 2, 3].includes(repeat) || pageVerified !== true) throw new Error("native synthetic fixture not verified");
  const traces = frontendLines.map(parseTrace).filter(Boolean);
  const rust = rustLines.map(parseRustTrace).filter(Boolean);
  if (rust.length !== 1) throw new Error("native run must have exactly one isolated Rust record");
  const map = stagesFor(traces, "native");
  if (!Number.isFinite(map["first-ink"]) || (expected.text ? !Number.isFinite(map["first-text-interactive"]) : map["first-text-interactive"] !== "NOT_AVAILABLE")) {
    throw new Error("native first-page evidence missing");
  }
  if (sampledJsHeapPeakBytes !== "NOT_AVAILABLE" && (!Number.isFinite(sampledJsHeapPeakBytes) || sampledJsHeapPeakBytes < 0)) throw new Error("invalid sampled heap");
  return {
    fixture, repeat, status: "MEASURED", stages: map,
    segments: { ...segments(map), rustRead: rust[0].readMs, rustSerialize: rust[0].serializeMs },
    rustReadMs: rust[0].readMs, rustSerializeMs: rust[0].serializeMs,
    sourceBytes: rust[0].sourceBytes, ipcJsonBytes: rust[0].ipcJsonBytes, sampledJsHeapPeakBytes,
  };
}
