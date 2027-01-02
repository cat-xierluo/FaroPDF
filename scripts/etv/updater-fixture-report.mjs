/** #133 evidence-contract rehearsal only. No app, updater, key, network or user data. */
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, isAbsolute, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const SCENARIOS = Object.freeze(["success", "signature-mismatch", "download-interrupted", "prepare-failed"]);
const oldBytes = Buffer.from("synthetic old executable marker\n");
const newBytes = Buffer.from("synthetic candidate executable marker\n");
const settings = Buffer.from('{"fixture":"synthetic-settings"}\n');
const annotations = Buffer.from('{"fixture":"synthetic-annotations"}\n');
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const expected = Object.freeze({
  old: digest(oldBytes), candidate: digest(newBytes), partial: digest(newBytes.subarray(0, 7)),
  settings: digest(settings), annotations: digest(annotations),
});
const fileNames = Object.freeze({
  old: "install/fixture-executable.txt", candidate: "fixture/candidate.txt",
  stage: "install/fixture-staged.txt", settings: "data/settings.json", annotations: "data/annotations.json",
});
const scenarios = {
  success: ["observed-fixture", "complete-fixture", "mock-pass", "mock-pass", "synthetic-replaced", "synthetic-marker", "candidate-and-data-match"],
  "signature-mismatch": ["observed-fixture", "complete-fixture", "mock-fail", "skipped", "skipped", "skipped", "old-and-data-retained"],
  "download-interrupted": ["observed-fixture", "mock-interrupted", "skipped", "skipped", "skipped", "skipped", "old-and-data-retained"],
  "prepare-failed": ["observed-fixture", "complete-fixture", "mock-pass", "mock-fail", "skipped", "skipped", "old-and-data-retained"],
};
const stageNames = ["check", "download", "signature", "prepare", "replace", "restart", "integrity"];

function within(parent, child) {
  const path = relative(parent, child);
  return path.length > 0 && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Only private, generated temp roots; never accept a data or app path from a caller. */
async function withFixture(run) {
  const temp = await realpath(tmpdir());
  const home = await realpath(homedir()).catch(() => resolve(homedir()));
  if (temp === home || within(home, temp) || temp === "/Applications" || within("/Applications", temp)) {
    throw new Error("Refusing a non-isolated temporary directory");
  }
  const root = await mkdtemp(join(temp, "faropdf-updater-fixture-"));
  try {
    if (!within(temp, await realpath(root)) || (await realpath(root)) !== root) throw new Error("Invalid fixture root");
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || (process.platform !== "win32" && ((rootInfo.mode & 0o077) !== 0 || rootInfo.uid !== process.getuid()))) {
      throw new Error("Fixture root is not private");
    }
    for (const directory of ["install", "fixture", "data"]) await mkdir(join(root, directory), { mode: 0o700 });
    async function pathFor(name, existing) {
      const relativeName = fileNames[name];
      if (!Object.hasOwn(fileNames, name)) throw new Error("Unknown fixture file");
      const path = join(root, relativeName);
      const parent = join(root, relativeName.split("/")[0]);
      if (!within(root, path) || (await realpath(parent)) !== parent) throw new Error("Invalid fixture path");
      if (existing) {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (await realpath(path)) !== path) throw new Error("Invalid fixture file");
      }
      return path;
    }
    const write = async (name, bytes) => writeFile(await pathFor(name, false), bytes, { flag: "wx", mode: 0o600 });
    const read = async (name) => readFile(await pathFor(name, true));
    await write("old", oldBytes); await write("candidate", newBytes);
    await write("settings", settings); await write("annotations", annotations);
    await run({ write, read, replace: async () => rename(await pathFor("stage", true), await pathFor("old", true)) });
  } finally {
    // Only this function's newly created fixture root is removed; no caller-provided paths.
    await rm(root, { recursive: true, force: true });
  }
}

const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Validate this fixed synthetic report only. Cannot assert native ETV even with plausible stage values. */
export function validateSyntheticReport(report) {
  if (!exactKeys(report, ["mode", "nativeETV", "scenario", "isolation", "directoryMode", "stages", "download", "before", "after", "rollback"]) ||
      !exactKeys(report.download, ["expectedBytes", "expectedSha256", "receivedBytes", "receivedSha256"]) ||
      !exactKeys(report.before, ["executable", "settings", "annotations"]) ||
      !exactKeys(report.after, ["executable", "settings", "annotations"]) || report.mode !== "synthetic-contract-only" || report.nativeETV !== "NOT_VERIFIED" ||
      !SCENARIOS.includes(report.scenario) || report.isolation !== "generated-temp-fixture" || !["owner-only-mode-verified", "acl-not-verified"].includes(report.directoryMode) ||
      report.rollback !== (report.scenario === "success" ? "not-applicable" : "not-exercised-old-fixture-retained")) return false;
  const stages = scenarios[report.scenario];
  if (!Array.isArray(report.stages) || report.stages.length !== stageNames.length ||
      !report.stages.every((stage, i) => exactKeys(stage, ["name", "status"]) && stage.name === stageNames[i] && stage.status === stages[i])) return false;
  const success = report.scenario === "success", interrupted = report.scenario === "download-interrupted";
  return report.download?.expectedBytes === newBytes.length &&
    report.download?.expectedSha256 === expected.candidate &&
    report.download?.receivedBytes === (interrupted ? 7 : newBytes.length) &&
    report.download?.receivedSha256 === (interrupted ? expected.partial : expected.candidate) &&
    report.before?.executable === expected.old && report.after?.executable === (success ? expected.candidate : expected.old) &&
    report.before?.settings === expected.settings && report.after?.settings === expected.settings &&
    report.before?.annotations === expected.annotations && report.after?.annotations === expected.annotations;
}

export async function rehearseSyntheticReport(scenario) {
  if (!SCENARIOS.includes(scenario)) throw new Error("Unknown synthetic scenario");
  let report;
  await withFixture(async ({ write, read, replace }) => {
    const snapshot = async () => ({ executable: digest(await read("old")), settings: digest(await read("settings")), annotations: digest(await read("annotations")) });
    const before = await snapshot();
    const candidate = await read("candidate");
    const received = scenario === "download-interrupted" ? candidate.subarray(0, 7) : candidate;
    if (scenario === "success") {
      // This swaps a tiny inert marker inside the temporary fixture, not an application bundle.
      await write("stage", received);
      await replace();
    }
    report = {
      mode: "synthetic-contract-only", nativeETV: "NOT_VERIFIED", scenario, isolation: "generated-temp-fixture",
      directoryMode: process.platform === "win32" ? "acl-not-verified" : "owner-only-mode-verified",
      stages: stageNames.map((name, i) => ({ name, status: scenarios[scenario][i] })),
      download: { expectedBytes: candidate.length, expectedSha256: digest(candidate), receivedBytes: received.length, receivedSha256: digest(received) },
      before, after: await snapshot(), rollback: scenario === "success" ? "not-applicable" : "not-exercised-old-fixture-retained",
    };
  });
  if (!validateSyntheticReport(report)) throw new Error("Synthetic report is inconsistent");
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [scenario, ...args] = process.argv.slice(2);
  if (args.length || !SCENARIOS.includes(scenario)) {
    console.log(JSON.stringify({ mode: "synthetic-contract-only", nativeETV: "NOT_VERIFIED", error: "unsupported-arguments" }));
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await rehearseSyntheticReport(scenario))); }
    catch { console.log(JSON.stringify({ mode: "synthetic-contract-only", nativeETV: "NOT_VERIFIED", error: "fixture-contract-failed" })); process.exitCode = 1; }
  }
}
