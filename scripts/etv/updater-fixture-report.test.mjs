import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { SCENARIOS, rehearseSyntheticReport, validateSyntheticReport } from "./updater-fixture-report.mjs";

for (const scenario of SCENARIOS) test(`synthetic ${scenario} remains not native ETV`, async () => {
  const report = await rehearseSyntheticReport(scenario);
  assert.equal(report.nativeETV, "NOT_VERIFIED");
  assert.equal(validateSyntheticReport(report), true);
  assert.equal(report.before.settings, report.after.settings);
  assert.equal(report.before.annotations, report.after.annotations);
  assert.equal(report.before.executable === report.after.executable, scenario !== "success");
  assert.equal(report.rollback, scenario === "success" ? "not-applicable" : "not-exercised-old-fixture-retained");
  assert.doesNotMatch(JSON.stringify(report), /\/Applications|\/Users\/|\/tmp\/|https?:\/\//);
});

test("incomplete or contradictory reports cannot be treated as valid or native evidence", async () => {
  const original = await rehearseSyntheticReport("signature-mismatch");
  for (const mutate of [
    (r) => { r.nativeETV = "PASS"; },
    (r) => { r.nativeEvidence = "unexpected"; },
    (r) => { r.stages.pop(); },
    (r) => { r.stages[4].status = "synthetic-replaced"; },
    (r) => { r.after.executable = "changed"; },
    (r) => { r.after.annotations = "changed"; },
    (r) => { r.download.receivedBytes = 0; },
    (r) => { r.rollback = "verified"; },
  ]) {
    const report = globalThis.structuredClone(original); mutate(report);
    assert.equal(validateSyntheticReport(report), false);
  }
  assert.equal(validateSyntheticReport(undefined), false);
});

test("CLI gives exactly one structured report and refuses arbitrary arguments", () => {
  const script = new URL("./updater-fixture-report.mjs", import.meta.url);
  for (const [args, code] of [[["success"], 0], [["success", "extra"], 2], [["unknown"], 2]]) {
    const result = spawnSync(process.execPath, [fileURLToPath(script), ...args], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, code, result.stderr);
    assert.equal(JSON.parse(result.stdout).nativeETV, "NOT_VERIFIED");
    assert.equal(result.stdout.trim().split("\n").length, 1);
  }
});


test("fixture fails closed when its temporary parent is the supplied synthetic home", async (t) => {
  const fakeHome = await mkdtemp(join(tmpdir(), "faropdf-updater-fake-home-"));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./updater-fixture-report.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "success"], {
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, TMPDIR: fakeHome, TMP: fakeHome, TEMP: fakeHome },
    encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).nativeETV, "NOT_VERIFIED");
  assert.deepEqual(await readdir(fakeHome), []);
});
