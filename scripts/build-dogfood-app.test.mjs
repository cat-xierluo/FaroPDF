// scripts/build-dogfood-app.test.mjs —— ISS-CORE-04 脚本自测（node --test）。
//
// 覆盖脚本对外契约的纯函数部分：
//   1. overlay 内容精确性：只含 bundle.createUpdaterArtifacts=false，多一个键都不行；
//   2. 签名 env 剔除：键被删、值不外泄、原 env 对象不被改写；
//   3. CLI 参数解析：合法开关、--timeout-minutes 校验、未知参数 fail-closed；
//   4. tauri CLI 解析与构建参数形状（--config overlay + --bundles app）；
//   5. bundle 目录扫描：.app 识别、updater sidecar 探测、目录缺失容错；
//   6. 产物新鲜度判定：新建/刷新算本次构建，mtime 未变算陈旧（.app 与 sidecar
//      同一口径；历史遗留且前后未变的旧 sidecar 不属于本次构建，不阻断）；
//   7. --json 报告契约（评审 M-1）：真实构建模式每条返回路径（前置不满足/构建
//      失败/超时/产物校验失败/成功/意外内部错误）都恰好输出一份最终报告，
//      emit helper 幂等防重，dry-run 行为保留。
//
// 纪律：零 child process、零网络、只写 os.tmpdir() 临时目录并在测试后清理；
// 不读取也不需要 src-tauri/tauri.conf.json（overlay 是无条件的固定 JSON）。
// M-1 用例通过注入假 spawn（EventEmitter 形状的假子进程）驱动真实编排，
// 不启动 Tauri、不访问网络。

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers";
import {
  OVERLAY_FILENAME,
  buildOverlay,
  buildTauriArgs,
  collectArtifacts,
  createReportEmitter,
  createStrippedEnv,
  findUpdaterSidecars,
  listAppBundles,
  parseArgs,
  resolveTauriBin,
  runBuildMode,
  runDryRun,
  snapshotUpdaterSidecars,
  writeOverlayFile,
  UsageError,
} from "./build-dogfood-app.mjs";

function assertThrowsUsage(run) {
  let caught = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof UsageError, `应抛出 UsageError，实际：${caught}`);
  return caught;
}

test("overlay 只包含 bundle.createUpdaterArtifacts=false，没有任何多余键", () => {
  const overlay = buildOverlay();
  assert.deepEqual(overlay, { bundle: { createUpdaterArtifacts: false } });
  assert.deepEqual(Object.keys(overlay), ["bundle"]);
  assert.deepEqual(Object.keys(overlay.bundle), ["createUpdaterArtifacts"]);
  assert.equal(overlay.bundle.createUpdaterArtifacts, false);
});

test("overlay 落盘后可原样读回（JSON 序列化稳定）", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const overlayPath = await writeOverlayFile(dir);
  assert.equal(overlayPath, join(dir, OVERLAY_FILENAME));
  const raw = await readFile(overlayPath, "utf8");
  assert.deepEqual(JSON.parse(raw), { bundle: { createUpdaterArtifacts: false } });
});

test("createStrippedEnv 剔除签名键、值不外泄、原 env 不被改写", () => {
  const original = {
    PATH: "/usr/bin:/bin",
    TAURI_SIGNING_PRIVATE_KEY: "dummy-secret-value",
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "dummy-password",
  };
  const snapshot = { ...original };
  const { childEnv, strippedKeys } = createStrippedEnv(original);
  assert.equal(childEnv.TAURI_SIGNING_PRIVATE_KEY, undefined);
  assert.equal(childEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, undefined);
  assert.equal(childEnv.PATH, "/usr/bin:/bin");
  assert.deepEqual(strippedKeys, [
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  ]);
  assert.ok(!JSON.stringify(childEnv).includes("dummy-secret-value"));
  assert.ok(!JSON.stringify(childEnv).includes("dummy-password"));
  assert.deepEqual(original, snapshot);
});

test("createStrippedEnv 对无签名键的 env 返回空清单且内容不变", () => {
  const original = { PATH: "/usr/bin", HOME: "/fixture-home" };
  const { childEnv, strippedKeys } = createStrippedEnv(original);
  assert.deepEqual(strippedKeys, []);
  assert.deepEqual(childEnv, original);
});

test("parseArgs 默认值与合法开关", () => {
  assert.deepEqual(parseArgs([]), {
    dryRun: false,
    json: false,
    help: false,
    timeoutMinutes: 40,
  });
  assert.equal(parseArgs(["--dry-run"]).dryRun, true);
  assert.equal(parseArgs(["--json"]).json, true);
  assert.equal(parseArgs(["-h"]).help, true);
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["--dry-run", "--json", "--timeout-minutes", "60"]).timeoutMinutes, 60);
});

test("parseArgs 对非法输入 fail-closed", () => {
  assertThrowsUsage(() => parseArgs(["--timeout-minutes"]));
  assertThrowsUsage(() => parseArgs(["--timeout-minutes", "0"]));
  assertThrowsUsage(() => parseArgs(["--timeout-minutes", "-5"]));
  assertThrowsUsage(() => parseArgs(["--timeout-minutes", "abc"]));
  assertThrowsUsage(() => parseArgs(["--unknown"]));
  assertThrowsUsage(() => parseArgs(["build"]));
});

test("resolveTauriBin：macOS 给出 bin 路径，其他平台 fail-closed", () => {
  const ok = resolveTauriBin({ root: "/repo", platform: "darwin" });
  assert.equal(ok.ok, true);
  assert.equal(ok.bin, join("/repo", "node_modules", ".bin", "tauri"));

  for (const platform of ["linux", "win32"]) {
    const blocked = resolveTauriBin({ root: "/repo", platform });
    assert.equal(blocked.ok, false);
    assert.ok(blocked.reason.length > 0);
    assert.equal(blocked.bin, undefined);
  }
});

test("buildTauriArgs 固定为 build + --config overlay + --bundles app", () => {
  assert.deepEqual(buildTauriArgs("/tmp/x/overlay.json"), [
    "build",
    "--config",
    "/tmp/x/overlay.json",
    "--bundles",
    "app",
  ]);
});

test("listAppBundles 只认 .app 目录并按名称排序", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "FaroPDF.app"), { recursive: true });
  await mkdir(join(dir, "Another.app"), { recursive: true });
  await mkdir(join(dir, "NotAnApp.dir"), { recursive: true });
  await writeFile(join(dir, "notes.txt"), "not a bundle", "utf8");
  assert.deepEqual(await listAppBundles(dir), ["Another.app", "FaroPDF.app"]);
});

test("collectArtifacts：新建即 fresh、mtime 未变即陈旧、sidecar 按同一口径判归属", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const appDir = join(dir, "FaroPDF.app");
  await mkdir(join(appDir, "Contents", "MacOS"), { recursive: true });
  await writeFile(join(appDir, "Contents", "MacOS", "faropdf"), "binary-bytes", "utf8");
  await writeFile(join(dir, "FaroPDF.app.tar.gz"), "updater-payload", "utf8");
  await writeFile(join(dir, "FaroPDF.app.tar.gz.sig"), "signature", "utf8");

  const actualMtimeMs = (await stat(appDir)).mtimeMs;
  const sidecarMtimeMs = (await stat(join(dir, "FaroPDF.app.tar.gz"))).mtimeMs;

  const fresh = await collectArtifacts(dir, new Map());
  assert.equal(fresh.apps.length, 1);
  assert.equal(fresh.apps[0].name, "FaroPDF.app");
  assert.equal(fresh.apps[0].fresh, true, "before 快照为空 → 视为本次新建");
  assert.ok(fresh.apps[0].executable);
  assert.equal(fresh.apps[0].executable.sizeBytes, "binary-bytes".length);
  assert.deepEqual(fresh.updaterArtifacts, ["FaroPDF.app.tar.gz", "FaroPDF.app.tar.gz.sig"]);
  assert.deepEqual(
    fresh.freshUpdaterArtifacts,
    ["FaroPDF.app.tar.gz", "FaroPDF.app.tar.gz.sig"],
    "未提供 sidecar 快照 → fail-closed 全部视为本次产生（与旧版阻断行为一致）",
  );

  const stale = await collectArtifacts(
    dir,
    new Map([["FaroPDF.app", actualMtimeMs]]),
    new Map([
      ["FaroPDF.app.tar.gz", sidecarMtimeMs],
      ["FaroPDF.app.tar.gz.sig", (await stat(join(dir, "FaroPDF.app.tar.gz.sig"))).mtimeMs],
    ]),
  );
  assert.equal(stale.apps[0].fresh, false, "mtime 与构建前相同 → 不是本次构建的产物");
  assert.deepEqual(
    stale.freshUpdaterArtifacts,
    [],
    "sidecar 在快照里且 mtime 未变 → 历史遗留，不属于本次构建",
  );

  const older = await collectArtifacts(
    dir,
    new Map([["FaroPDF.app", actualMtimeMs - 1]]),
    new Map([
      ["FaroPDF.app.tar.gz", sidecarMtimeMs - 1],
      ["FaroPDF.app.tar.gz.sig", (await stat(join(dir, "FaroPDF.app.tar.gz.sig"))).mtimeMs],
    ]),
  );
  assert.equal(older.apps[0].fresh, true, "mtime 严格变新 → 属于本次构建");
  assert.deepEqual(
    older.freshUpdaterArtifacts,
    ["FaroPDF.app.tar.gz"],
    "sidecar mtime 严格变新 → 属于本次构建；快照内未变的 .sig 仍算历史遗留",
  );
});

test("bundle 目录不存在时扫描结果为空且不抛错", async () => {
  const missing = join(tmpdir(), "faropdf-dogfood-test-does-not-exist");
  assert.deepEqual(await listAppBundles(missing), []);
  assert.deepEqual(await findUpdaterSidecars(missing), []);
  const sidecarSnapshot = await snapshotUpdaterSidecars(missing);
  assert.equal(sidecarSnapshot.size, 0);
  const collected = await collectArtifacts(missing, new Map());
  assert.deepEqual(collected, { apps: [], updaterArtifacts: [], freshUpdaterArtifacts: [] });
});

test("snapshotUpdaterSidecars：记录现存 sidecar 的 mtime 快照", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "FaroPDF.app.tar.gz"), "updater-payload", "utf8");
  const expectedMtimeMs = (await stat(join(dir, "FaroPDF.app.tar.gz"))).mtimeMs;
  const snapshot = await snapshotUpdaterSidecars(dir);
  assert.equal(snapshot.size, 1);
  assert.ok(snapshot.has("FaroPDF.app.tar.gz"));
  assert.equal(snapshot.get("FaroPDF.app.tar.gz"), expectedMtimeMs);
});

// ---------- 评审 M-1：--json 恰好一份最终报告 ----------

/** 报告捕获器：记录 emit helper 实际收到的 report 对象，替代真实 stdout。 */
function reportSink() {
  const reports = [];
  return { reports, emitReport: (report) => reports.push(report) };
}

/** 构造 runBuildMode/runDryRun 直接可用的 plan；bundle 目录与 tauri.conf.json 都落在测试临时目录。 */
async function makePlan(root, { platform = "darwin" } = {}) {
  const confPath = join(root, "tauri.conf.json");
  let tauriConfBefore = null;
  if (platform === "darwin") {
    await writeFile(confPath, "{}\n", "utf8");
    const info = await stat(confPath);
    tauriConfBefore = { mtimeMs: info.mtimeMs, sizeBytes: info.size };
  }
  return {
    root,
    platform,
    bin: join(root, "tauri-bin"),
    binReady: true,
    planError: null,
    srcTauriOk: true,
    tauriConfPath: confPath,
    tauriConfBefore,
    bundleDir: join(root, "bundle", "macos"),
    existingApps: [],
    childEnv: {},
    strippedKeys: [],
  };
}

/** 与 main() 构造的 report 同形状，便于断言最终 JSON 的字段。 */
function baseReport(plan, mode = "build") {
  return {
    ok: false,
    mode,
    root: plan.root,
    platform: plan.platform,
    overlay: buildOverlay(),
    command: plan.bin,
    args: plan.bin ? buildTauriArgs("<overlay>") : null,
    strippedEnv: plan.strippedKeys,
    childPid: null,
  };
}

function buildOptions({ json = true, timeoutMinutes = 40 } = {}) {
  return { dryRun: false, json, help: false, timeoutMinutes };
}

/**
 * 假构建子进程：满足 runBuild 依赖的 child 形状（pid/exitCode/signalCode/kill/
 * exit|error 事件），零真实进程。exitCode=null 表示永不自行退出（超时场景），
 * 只在被 kill 后以信号退出。
 */
function fakeChild({ exitCode = 0, delayMs = 5 } = {}) {
  const child = new EventEmitter();
  child.pid = 424242;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = (signalName) => {
    child.signalCode = signalName;
    // queueMicrotask 是全局 API、无 Node 标准库导出；Promise 微任务与其语义等价（同一微任务队列 FIFO）
    void Promise.resolve().then(() => child.emit("exit", null, signalName));
  };
  if (exitCode !== null) {
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.emit("exit", exitCode, null);
      }
    }, delayMs);
  }
  return child;
}

test("createReportEmitter 幂等：重复调用只输出第一份 JSON", () => {
  const lines = [];
  const emitReport = createReportEmitter((line) => lines.push(line));
  emitReport({ ok: true, exitCode: 0 });
  emitReport({ ok: false, exitCode: 1 });
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), { ok: true, exitCode: 0 });
});

test("真实构建：前置不满足 → 退出码 2，恰好一份报告且 ok=false/exitCode=2", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir, { platform: "linux" });
  const sink = reportSink();
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
  });
  assert.equal(code, 2);
  assert.equal(sink.reports.length, 1, "前置失败也必须恰好输出一份报告");
  assert.equal(sink.reports[0].mode, "build");
  assert.equal(sink.reports[0].ok, false);
  assert.equal(sink.reports[0].exitCode, 2);
});

test("真实构建：tauri 构建失败 → 退出码 1，恰好一份报告且 childExitCode 透传", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => fakeChild({ exitCode: 1 });
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 1);
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.childExitCode, 1);
  assert.equal(report.timedOut, false);
});

test("真实构建：超时被有界终止 → 退出码 1，恰好一份报告且 timedOut=true", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => fakeChild({ exitCode: null });
  const code = await runBuildMode(
    plan,
    buildOptions({ timeoutMinutes: 0.001 }),
    baseReport(plan),
    { emitReport: sink.emitReport, spawnChild },
  );
  assert.equal(code, 1);
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.timedOut, true);
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
});

test("真实构建：产物校验失败（无新 .app）→ 退出码 1，恰好一份报告", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => fakeChild({ exitCode: 0 });
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 1);
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.childExitCode, 0);
  assert.deepEqual(report.artifacts, []);
});

test("真实构建：产物校验失败（本次构建新建 updater sidecar）→ 退出码 1，恰好一份报告", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => {
    const appDir = join(plan.bundleDir, "FaroPDF.app");
    mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(appDir, "Contents", "MacOS", "faropdf"), "bin");
    writeFileSync(join(plan.bundleDir, "FaroPDF.app.tar.gz"), "updater-payload");
    writeFileSync(join(plan.bundleDir, "FaroPDF.app.tar.gz.sig"), "signature");
    return fakeChild({ exitCode: 0 });
  };
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 1);
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.updaterArtifacts, [
    "FaroPDF.app.tar.gz",
    "FaroPDF.app.tar.gz.sig",
  ]);
  assert.deepEqual(report.freshUpdaterArtifacts, [
    "FaroPDF.app.tar.gz",
    "FaroPDF.app.tar.gz.sig",
  ], "构建后新建的 sidecar 必须被判为本次产物（不得忽略）");
});

test("真实构建：历史遗留旧 sidecar 构建前后未变 → 不阻断（exit 0），freshUpdaterArtifacts 为空", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  // 构建前就存在的历史遗留 sidecar（backdate 一天，模拟 mtime 早于 startedAtEpochMs 的旧产物）
  await mkdir(plan.bundleDir, { recursive: true });
  const oldTar = join(plan.bundleDir, "FaroPDF.app.tar.gz");
  const oldSig = join(plan.bundleDir, "FaroPDF.app.tar.gz.sig");
  await writeFile(oldTar, "stale-updater-payload", "utf8");
  await writeFile(oldSig, "stale-signature", "utf8");
  const backdated = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await utimes(oldTar, backdated, backdated);
  await utimes(oldSig, backdated, backdated);
  const sink = reportSink();
  const spawnChild = () => {
    // 构建只产出新 .app，不触碰旧 sidecar
    const appDir = join(plan.bundleDir, "FaroPDF.app");
    mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(appDir, "Contents", "MacOS", "faropdf"), "bin");
    return fakeChild({ exitCode: 0 });
  };
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 0, "旧 sidecar 前后未变不得阻断本次构建");
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.tauriConfUnchanged, true);
  assert.deepEqual(report.updaterArtifacts, [
    "FaroPDF.app.tar.gz",
    "FaroPDF.app.tar.gz.sig",
  ], "旧 sidecar 仍如实出现在报告事实里");
  assert.deepEqual(report.freshUpdaterArtifacts, [], "旧 sidecar 不属于本次构建");
  assert.equal(report.artifacts.length, 1);
  assert.equal(report.artifacts[0].fresh, true);
});

test("真实构建：旧 sidecar 被 mtime 刷新 → 仍判为本次产物并失败（exit 1）", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  // 构建前的旧 sidecar；spawn 时被本次构建重写 → mtime 严格变新
  await mkdir(plan.bundleDir, { recursive: true });
  const oldTar = join(plan.bundleDir, "FaroPDF.app.tar.gz");
  await writeFile(oldTar, "stale-updater-payload", "utf8");
  const backdated = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await utimes(oldTar, backdated, backdated);
  const sink = reportSink();
  const spawnChild = () => {
    writeFileSync(oldTar, "rewritten-by-this-build");
    const appDir = join(plan.bundleDir, "FaroPDF.app");
    mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(appDir, "Contents", "MacOS", "faropdf"), "bin");
    return fakeChild({ exitCode: 0 });
  };
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 1, "mtime 被本次构建刷新的 sidecar 必须阻断");
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.updaterArtifacts, ["FaroPDF.app.tar.gz"]);
  assert.deepEqual(report.freshUpdaterArtifacts, ["FaroPDF.app.tar.gz"]);
});

test("真实构建：成功 → 退出码 0，恰好一份报告且 ok=true/exitCode=0/产物非空", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => {
    // 在 before 快照之后（spawn 时）才落盘产物 → fresh=true
    const appDir = join(plan.bundleDir, "FaroPDF.app");
    mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(appDir, "Contents", "MacOS", "faropdf"), "bin");
    return fakeChild({ exitCode: 0 });
  };
  const code = await runBuildMode(plan, buildOptions(), baseReport(plan), {
    emitReport: sink.emitReport,
    spawnChild,
  });
  assert.equal(code, 0);
  assert.equal(sink.reports.length, 1);
  const report = sink.reports[0];
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.childExitCode, 0);
  assert.equal(report.timedOut, false);
  assert.equal(report.tauriConfUnchanged, true);
  assert.deepEqual(report.updaterArtifacts, []);
  assert.deepEqual(report.freshUpdaterArtifacts, []);
  assert.equal(report.artifacts.length, 1);
  assert.equal(report.artifacts[0].name, "FaroPDF.app");
  assert.equal(report.artifacts[0].fresh, true);
});

test("真实构建：runBuild 抛出意外错误 → 仍恰好一份报告（exitCode=3），异常继续上抛", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const spawnChild = () => {
    throw new Error("boom（测试注入）");
  };
  await assert.rejects(
    runBuildMode(plan, buildOptions(), baseReport(plan), {
      emitReport: sink.emitReport,
      spawnChild,
    }),
    /boom/,
  );
  assert.equal(sink.reports.length, 1, "意外错误路径也必须恰好输出一份报告");
  assert.equal(sink.reports[0].ok, false);
  assert.equal(sink.reports[0].exitCode, 3);
});

test("真实构建：未开 --json → 退出码不变，零报告输出", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir, { platform: "linux" });
  const sink = reportSink();
  const code = await runBuildMode(plan, buildOptions({ json: false }), baseReport(plan), {
    emitReport: sink.emitReport,
  });
  assert.equal(code, 2);
  assert.equal(sink.reports.length, 0);
});

test("dry-run：--json 恰好一份报告，成功时 ok=true（行为保留）", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir);
  const sink = reportSink();
  const code = await runDryRun(
    plan,
    { dryRun: true, json: true, help: false, timeoutMinutes: 40 },
    baseReport(plan, "dry-run"),
    { emitReport: sink.emitReport },
  );
  assert.equal(code, 0);
  assert.equal(sink.reports.length, 1);
  assert.equal(sink.reports[0].mode, "dry-run");
  assert.equal(sink.reports[0].ok, true);
  assert.ok(Array.isArray(sink.reports[0].checks));
});

test("dry-run：前置检查未过 → 退出码 2，仍恰好一份报告；未开 --json 零输出", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await makePlan(dir, { platform: "linux" });
  const jsonSink = reportSink();
  const code = await runDryRun(
    plan,
    { dryRun: true, json: true, help: false, timeoutMinutes: 40 },
    baseReport(plan, "dry-run"),
    { emitReport: jsonSink.emitReport },
  );
  assert.equal(code, 2);
  assert.equal(jsonSink.reports.length, 1);
  assert.equal(jsonSink.reports[0].ok, false);

  const quietSink = reportSink();
  const quietCode = await runDryRun(
    plan,
    { dryRun: true, json: false, help: false, timeoutMinutes: 40 },
    baseReport(plan, "dry-run"),
    { emitReport: quietSink.emitReport },
  );
  assert.equal(quietCode, 2);
  assert.equal(quietSink.reports.length, 0);
});
