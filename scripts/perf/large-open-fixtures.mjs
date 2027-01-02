/** Fixed #171 synthetic profile. It never accepts a PDF path from the CLI. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const LARGE_PROFILE = "large-mixed-v1";
export const BASELINE_PROFILE = "baseline";
export const LARGE_FIXTURES = Object.freeze([
  { id: "mixed20", file: "mixed20.pdf", pages: 40, text: true, targetBytes: 20_000_000, sourceBytes: 19_223_329, sha256: "dbc713b34029acd9c8e83afc0e12993ca757ba64f560f468d475ccdd69cf1071" },
  { id: "mixed80", file: "mixed80.pdf", pages: 160, text: true, targetBytes: 80_000_000, sourceBytes: 76_903_392, sha256: "189fe647f871dbccf989689004575ef13997bdd7b4128cffb9c528c78c0dbe3a" },
  { id: "mixed200", file: "mixed200.pdf", pages: 400, text: true, targetBytes: 200_000_000, sourceBytes: 192_248_824, sha256: "9fdcf5c2a8c3095ffc8be5a628ff871fb70f3e5fa9e5e430fc0c27271ffd1d97" },
].map(fixture => Object.freeze({ ...fixture, marker: "FARO PERF SYNTHETIC PAGE 0001" })));

export function parseOpenBaselineArgs(args) {
  if (args.length === 2 && args[0] === "--out" && args[1] && !args[1].startsWith("--")) return { profile: BASELINE_PROFILE, out: args[1] };
  if (args.length === 5 && args[0] === "--profile" && args[1] === LARGE_PROFILE
      && args[2] === "--allow-large" && args[3] === "--out" && args[4] && !args[4].startsWith("--")) {
    return { profile: LARGE_PROFILE, out: args[4] };
  }
  if (args.length === 7 && args[0] === "--profile" && args[1] === LARGE_PROFILE
      && args[2] === "--allow-large" && args[3] === "--fixture" && args[5] === "--out"
      && args[6] && !args[6].startsWith("--")) {
    return { profile: LARGE_PROFILE, fixture: fixtureById(args[4]).id, out: args[6] };
  }
  throw new Error("usage: collect-open-baseline.mjs [--profile large-mixed-v1 --allow-large [--fixture mixed20|mixed80|mixed200]] --out report.json");
}

/** Separate interaction-only scenario; fixed mixed20 and generated tiny smoke. */
export function parseInteractionArgs(args) {
  if (args.length === 5 && args[0] === "--profile" && args[1] === LARGE_PROFILE
      && args[2] === "--allow-large" && args[3] === "--out" && args[4] && !args[4].startsWith("--")) {
    return { out: args[4] };
  }
  throw new Error("usage: collect-open-interaction.mjs --profile large-mixed-v1 --allow-large --out report.json");
}

export function fixtureById(id) {
  const fixture = LARGE_FIXTURES.find(item => item.id === id);
  if (!fixture) throw new Error("unknown large synthetic fixture");
  return fixture;
}

export function verifyLargeManifest(input, id) {
  const expected = fixtureById(id);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid large synthetic manifest");
  const fixed = {
    generator: "faro171-mixed-raster-v1", seed: 20270102, profile: expected.id, filename: expected.file,
    pages: expected.pages, sourceBytes: expected.sourceBytes, sha256: expected.sha256, targetBytes: expected.targetBytes,
    bandPercent: 12, widthPx: 800, heightPx: 1000, textFirstPage: true, textPageCount: expected.pages / 4,
    scanOnlyPageCount: expected.pages * 3 / 4, textMarkerFirst: expected.marker,
    compression: "FlateDecode level6, real painted grayscale raster streams",
  };
  const keys = [...Object.keys(fixed), "pythonVersion", "zlibRuntime"];
  if (Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))
      || Object.entries(fixed).some(([key, value]) => input[key] !== value)
      || !/^\d+\.\d+\.\d+$/.test(input.pythonVersion) || typeof input.pythonVersion !== "string"
      || !/^\d+\.\d+(?:\.\d+)?$/.test(input.zlibRuntime) || typeof input.zlibRuntime !== "string") {
    throw new Error("generated fixture manifest does not match fixed reference");
  }
  return expected;
}

async function regularChild(root, name) {
  const path = join(root, name);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error("synthetic fixture not a regular child");
  return { path, info };
}

/** Verify only an owned generated directory and its fixed reference; no external fixture input. */
export async function verifyGeneratedFixture(ownedRoot, generatedRoot, id) {
  const fixture = fixtureById(id);
  const parent = await realpath(ownedRoot);
  const root = await realpath(generatedRoot);
  if (root !== generatedRoot || dirname(root) !== parent || !basename(root).startsWith("faropdf-perf171-synthetic-")
      || !(await lstat(root)).isDirectory() || (await lstat(generatedRoot)).isSymbolicLink()) {
    throw new Error("generated fixture outside owned temporary directory");
  }
  const manifest = await regularChild(root, "manifest.json");
  if (manifest.info.size > 4096) throw new Error("oversized synthetic manifest");
  verifyLargeManifest(JSON.parse(await readFile(manifest.path, "utf8")), id);
  const file = await regularChild(root, fixture.file);
  if (file.info.size !== fixture.sourceBytes) throw new Error("synthetic fixture byte size mismatch");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file.path)) hash.update(chunk);
  const after = await lstat(file.path);
  if (after.size !== file.info.size || after.ino !== file.info.ino || after.dev !== file.info.dev
      || after.mtimeMs !== file.info.mtimeMs || after.ctimeMs !== file.info.ctimeMs || !after.isFile()
      || hash.digest("hex") !== fixture.sha256) throw new Error("synthetic fixture hash or identity mismatch");
  return file.path;
}
