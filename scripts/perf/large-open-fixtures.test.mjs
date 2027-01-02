import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, truncate, writeFile, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE_PROFILE, LARGE_PROFILE, LARGE_FIXTURES, parseOpenBaselineArgs, parseInteractionArgs, fixtureById, verifyLargeManifest, verifyGeneratedFixture } from "./large-open-fixtures.mjs";
import { FIXTURES, PREFIX, STAGES, fixturesForProfile, nativeRun, segments, summarizeRuns } from "./open-baseline-report.mjs";
const fixture = LARGE_FIXTURES[0];
function manifest(f = fixture) {
  return { generator: "faro171-mixed-raster-v1", seed: 20270102, profile: f.id, filename: f.file, pages: f.pages,
    sourceBytes: f.sourceBytes, sha256: f.sha256, targetBytes: f.targetBytes, bandPercent: 12, widthPx: 800,
    heightPx: 1000, textFirstPage: true, textPageCount: f.pages / 4, scanOnlyPageCount: f.pages * 3 / 4,
    textMarkerFirst: f.marker, compression: "FlateDecode level6, real painted grayscale raster streams", pythonVersion: "3.12.16", zlibRuntime: "1.4" };
}
test("legacy four-fixture profile and CLI default remain unchanged; large profile must be explicit", () => {
  assert.equal(fixturesForProfile(), FIXTURES); assert.equal(FIXTURES.length, 4);
  assert.equal(fixturesForProfile(LARGE_PROFILE), LARGE_FIXTURES);
  assert.deepEqual(LARGE_FIXTURES.map(f => [f.pages, f.sourceBytes]), [[40, 19223329], [160, 76903392], [400, 192248824]]);
  assert.deepEqual(parseOpenBaselineArgs(["--out", "report.json"]), { profile: BASELINE_PROFILE, out: "report.json" });
  assert.deepEqual(parseOpenBaselineArgs(["--profile", LARGE_PROFILE, "--allow-large", "--out", "report.json"]), { profile: LARGE_PROFILE, out: "report.json" });
  for (const args of [["--profile", LARGE_PROFILE, "--out", "report.json"], ["--allow-large", "--out", "report.json"], ["--out", "report.json", "some.pdf"], ["--profile", "other", "--allow-large", "--out", "report.json"]]) assert.throws(() => parseOpenBaselineArgs(args));
  assert.throws(() => fixturesForProfile("other")); assert.throws(() => fixtureById("../my.pdf"));
});
test("fixed reference manifest rejects unexpected path, hash, size, seed, or text metadata", () => {
  for (const f of LARGE_FIXTURES) assert.equal(verifyLargeManifest(manifest(f), f.id), f);
  for (const patch of [{ filename: "../other.pdf" }, { sha256: "0".repeat(64) }, { sourceBytes: 1 }, { pages: 39 }, { seed: 5 }, { textFirstPage: false }, { pythonVersion: true }, { source: "other" }]) {
    assert.throws(() => verifyLargeManifest({ ...manifest(), ...patch }, fixture.id));
  }
});
test("owned temp path validation rejects foreign directory, wrong-size and same-size wrong SHA", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "faro171-validator-")));
  try {
    const owned = join(root, "owned"), foreign = join(root, "faropdf-perf171-synthetic-foreign");
    await mkdir(owned); await mkdir(foreign);
    await assert.rejects(verifyGeneratedFixture(owned, foreign, fixture.id));
    const generated = join(owned, "faropdf-perf171-synthetic-test"); await mkdir(generated);
    await writeFile(join(generated, "manifest.json"), JSON.stringify(manifest()));
    const pdf = join(generated, fixture.file); await writeFile(pdf, "synthetic wrong size");
    await assert.rejects(verifyGeneratedFixture(owned, generated, fixture.id), /byte size mismatch/);
    // Sparse synthetic test file: exact logical size, necessarily wrong known SHA. No actual PDF data.
    await truncate(pdf, fixture.sourceBytes);
    await assert.rejects(verifyGeneratedFixture(owned, generated, fixture.id), /hash or identity mismatch/);
    if (process.platform !== "win32") {
      const link = join(owned, "faropdf-perf171-synthetic-link"); await symlink(foreign, link);
      await assert.rejects(verifyGeneratedFixture(owned, link, fixture.id));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
const map = Object.fromEntries(STAGES.map((stage, index) => [stage, [0, 12, 12.1, 24, 30, 35][index]]));
const frontendLines = STAGES.map(stage => PREFIX + JSON.stringify({ id: 7, source: "native", stage, elapsedMs: map[stage] }));
const rust = (bytes = fixture.sourceBytes) => '[FaroPDF] reader-open-perf-rust ' + JSON.stringify({ readMs: 2, serializeMs: 4, sourceBytes: bytes, ipcJsonBytes: bytes * 3 });
const candidate = { fixture: fixture.id, repeat: 1, frontendLines, rustLines: [rust()], pageVerified: true, profile: LARGE_PROFILE, kind: "fresh-open", openOutcome: "loaded", fixtureSha256: fixture.sha256 };
test("large native join requires explicit loaded fresh-open, fixed bytes, one response and verified page", () => {
  const run = nativeRun(candidate); assert.equal(run.source, "native"); assert.equal(run.profile, LARGE_PROFILE); assert.equal(run.kind, "fresh-open"); assert.equal(run.sourceBytes, fixture.sourceBytes);
  for (const patch of [{ kind: "switch" }, { openOutcome: "cancelled" }, { openOutcome: undefined }, { pageVerified: false }, { fixture: "mixed80" }, { fixture: "text-300" }, { fixtureSha256: "0".repeat(64) }, { fixtureSha256: undefined }, { rustLines: [rust(20)] }, { rustLines: [rust(), rust()] }]) assert.throws(() => nativeRun({ ...candidate, ...patch }));
});
test("large summaries reject cross-profile/interaction/mixed-source evidence and incomplete repeats stay incomplete", () => {
  const runs = [1, 2, 3].map(repeat => nativeRun({ ...candidate, repeat }));
  const result = summarizeRuns(runs, LARGE_PROFILE); assert.equal(result.length, 3); assert.equal(result[0].samples, 3);
  assert.deepEqual(result[0].metrics.typedArray, { status: "NOT_AVAILABLE", samples: 3, reason: "RESOLUTION_LIMITED" });
  assert.equal(result[0].repeatabilityStatus, "NOT_AVAILABLE");
  assert.equal(result[0].coarseMetrics.selectedToReady.p50Ms, 24); assert.equal(result[0].coarseMetrics.selectedToFirstTextInteractive.p50Ms, 35);
  assert.equal(result[1].status, "INCOMPLETE"); assert.equal(summarizeRuns([runs[0], runs[0], runs[0]], LARGE_PROFILE)[0].status, "INCOMPLETE");
  for (const patch of [{ kind: "cancel" }, { kind: "switch" }, { sourceBytes: 10 }, { sourceSha256: "0".repeat(64) }, { profile: "baseline" }, { status: "CANCELLED" }, { fixture: "text-300" }, { stages: { ...map, "first-ink": "NOT_AVAILABLE" } }, { segments: { ...runs[0].segments, firstInk: 999 } }]) assert.throws(() => summarizeRuns([{ ...runs[0], ...patch }], LARGE_PROFILE));
  const browser = { fixture: fixture.id, repeat: 1, profile: LARGE_PROFILE, kind: "fresh-open", source: "browser", status: "MEASURED", sourceBytes: fixture.sourceBytes, sourceSha256: fixture.sha256, stages: map, segments: segments(map), ipcJsonBytes: "NOT_AVAILABLE", rustReadMs: "NOT_AVAILABLE", rustSerializeMs: "NOT_AVAILABLE" };
  assert.equal(summarizeRuns([browser], LARGE_PROFILE)[0].status, "INCOMPLETE");
  assert.throws(() => summarizeRuns([browser, { ...runs[0], repeat: 2 }], LARGE_PROFILE));
  assert.throws(() => summarizeRuns([{ ...browser, ipcJsonBytes: 12 }], LARGE_PROFILE));
});


test("single known tier is opt-in only, selects exactly one fixed fixture and cannot accept paths", () => {
  for (const fixture of LARGE_FIXTURES) {
    assert.deepEqual(parseOpenBaselineArgs(["--profile", LARGE_PROFILE, "--allow-large", "--fixture", fixture.id, "--out", "report.json"]), { profile: LARGE_PROFILE, fixture: fixture.id, out: "report.json" });
    assert.deepEqual(fixturesForProfile(LARGE_PROFILE, fixture.id), [fixture]);
  }
  for (const args of [
    ["--out", "report.json", "--fixture", "mixed20"],
    ["--profile", LARGE_PROFILE, "--fixture", "mixed20", "--out", "report.json"],
    ["--profile", LARGE_PROFILE, "--allow-large", "--fixture", "../mixed20.pdf", "--out", "report.json"],
    ["--profile", LARGE_PROFILE, "--allow-large", "--fixture", "mixed20.pdf", "--out", "report.json"],
    ["--profile", LARGE_PROFILE, "--allow-large", "--fixture", "other", "--out", "report.json"],
    ["--profile", LARGE_PROFILE, "--allow-large", "--fixture", "mixed20", "--fixture", "mixed80", "--out", "report.json"],
    ["--profile", LARGE_PROFILE, "--allow-large", "--fixture", "mixed20", "--out", "--fixture"],
  ]) assert.throws(() => parseOpenBaselineArgs(args));
  assert.throws(() => fixturesForProfile(BASELINE_PROFILE, "mixed20"));
  assert.equal(fixturesForProfile(BASELINE_PROFILE).length, 4);
  assert.equal(fixturesForProfile(LARGE_PROFILE).length, 3);
});

test("single-tier summary never calls the unrequested tiers measured or incomplete", () => {
  const runs = [1, 2, 3].map(repeat => nativeRun({ ...candidate, repeat }));
  const result = summarizeRuns(runs, LARGE_PROFILE, fixture.id);
  assert.equal(result[0].samples, 3);
  assert.deepEqual(result[1], { fixture: "mixed80", pages: 160, status: "NOT_RUN", samples: 0 });
  assert.deepEqual(result[2], { fixture: "mixed200", pages: 400, status: "NOT_RUN", samples: 0 });
  assert.equal(summarizeRuns([], LARGE_PROFILE, "mixed80")[1].status, "INCOMPLETE");
  assert.equal(summarizeRuns([], LARGE_PROFILE, "mixed80")[0].status, "NOT_RUN");
  assert.equal(summarizeRuns([], LARGE_PROFILE)[0].status, "INCOMPLETE");
  assert.throws(() => summarizeRuns(runs, LARGE_PROFILE, "mixed80"));
  assert.throws(() => summarizeRuns([], BASELINE_PROFILE, "mixed20"));
});

test("interaction opt-in is separate and fixed; rejects tiers and input paths", () => {
  const args = ["--profile", LARGE_PROFILE, "--allow-large", "--out", "report.json"];
  assert.deepEqual(parseInteractionArgs(args), { out: "report.json" });
  for (const invalid of [
    [], ["--out", "report.json"], args.filter(arg => arg !== "--allow-large"),
    [...args, "user.pdf"], [...args, "--fixture", "mixed20"],
    [...args.slice(0, 3), "--fixture", "mixed80", ...args.slice(3)],
    [...args.slice(0, 4), "--file"],
    ["--profile", "baseline", "--allow-large", "--out", "report.json"],
  ]) assert.throws(() => parseInteractionArgs(invalid));
});
