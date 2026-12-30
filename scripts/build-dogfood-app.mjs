#!/usr/bin/env node
// scripts/build-dogfood-app.mjs —— ISS-CORE-04：无 updater 私钥的本地体验包构建入口。
//
// 目标（docs/TASKS.md ISS-CORE-04）：为本机 dogfood 提供一个确定性构建入口——通过
// Tauri CLI 的临时 config overlay（`--config <file>`，官方 merge 机制）仅关闭
// `bundle.createUpdaterArtifacts`，使本机没有 `TAURI_SIGNING_PRIVATE_KEY` 时也能以
// 退出码 0 产出新的 `.app`。正式 `src-tauri/tauri.conf.json` 与 release/updater
// 语义完全不动；脚本从不读取、复制或落盘任何私钥值。
//
// 边界承诺：
//   1. 不修改任何工作树文件：overlay 写进 os.tmpdir() 的 mkdtemp 目录，用完即删；
//      构建前后对 tauri.conf.json 只做 stat 元数据比对（mtimeMs/size，不打开内容），
//      作为「正式配置未被改动」的机械证据。
//   2. 不读取私钥：只检查签名相关 env 是否存在（布尔事实），并在子进程 env 中剔除；
//      值不复制、不打印、不写日志。
//   3. 不发布：不 tag、不上传、不签名；产物仅为本机 dogfood 体验包，不是发行包。
//   4. child process 归脚本所有：spawn 非 detached、记录 pid；SIGINT/SIGTERM、
//      超时（默认 40 分钟）与意外错误路径都会先有界终止子进程（SIGTERM → 5s →
//      SIGKILL）再清理临时 overlay 目录。
//   5. --json 恰好一份最终报告（评审 M-1）：真实构建模式的每条返回路径——前置
//      不满足(2)、构建失败(1)、超时(1)、产物校验失败(1)、成功(0)、意外内部
//      错误(3)——都由唯一 emit helper 在外层 finally 里输出同一份 report（其
//      exitCode 字段=脚本退出码，childExitCode=tauri 子进程退出码）；dry-run
//      的 JSON 输出时机与条件保持不变。
//
// 用法：
//   node scripts/build-dogfood-app.mjs                  # 真实构建（macOS，产物 .app）
//   node scripts/build-dogfood-app.mjs --dry-run        # 只输出计划与前置检查，不写盘不执行
//   node scripts/build-dogfood-app.mjs --json           # 末尾输出恰好一份机器可读 JSON 报告（可叠加其他开关）
//   node scripts/build-dogfood-app.mjs --timeout-minutes 60
//
// 退出码：0 成功（或 dry-run 计划成立）；1 构建失败 / 产物校验失败；
//        2 用法错误或环境前置不满足（非 macOS、缺 tauri CLI 等）；3 意内部错误。
//
// 产物校验（验收口径）：
//   - `src-tauri/target/release/bundle/macos/*.app` 存在，且 mtime 严格晚于构建前
//     快照（本次新建，或 mtime 被本次构建刷新，都算「属于本次构建」）；
//   - 本次构建没有新建或刷新 `.app.tar.gz` / `.sig` updater sidecar（overlay 生效的
//     直接证据）。sidecar 与 .app 同一口径判定归属：构建前快照 + 构建后新建/mtime
//     严格变新才算本次产物；历史构建遗留、构建前后 mtime 未变的旧 sidecar 不属于
//     本次构建，不阻断（真实构建涌现缺陷：bundle/macos 里早于 startedAtEpochMs 的
//     旧 tar.gz 曾被误判为本次 sidecar 导致 exit 1）；
//   - tauri.conf.json 的 stat 元数据前后一致。
//
// DMG 说明：AGENTS.md 记录「DMG 打包脚本偶发失败不影响 .app」；dogfood 只需要
// .app，因此统一追加 `--bundles app`，保退出码确定性（不改变任何配置文件）。

import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { clearTimeout as cancelGuard, setTimeout as armGuard } from "node:timers";

const SIGNING_ENV_KEYS = Object.freeze([
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
]);
export const OVERLAY_FILENAME = "tauri.dogfood-overlay.json";
const DEFAULT_TIMEOUT_MINUTES = 40;
const KILL_GRACE_MS = 5000;
const KILL_POLL_MS = 100;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

/** dogfood overlay 的唯一内容：仅关闭 updater artifact 生成，其余键一个都不碰。 */
export function buildOverlay() {
  return { bundle: { createUpdaterArtifacts: false } };
}

/** 把 overlay 写进指定目录（真实构建时是 mkdtemp 临时目录，绝不写进仓库）。 */
export async function writeOverlayFile(dir) {
  const overlayPath = join(dir, OVERLAY_FILENAME);
  await writeFile(overlayPath, `${JSON.stringify(buildOverlay(), null, 2)}\n`, "utf8");
  return overlayPath;
}

/**
 * 复制 env 并剔除签名相关键。只记录「哪些键存在」这一布尔事实，
 * 私钥值不进入返回值、日志或任何输出。
 */
export function createStrippedEnv(env) {
  const childEnv = { ...env };
  const strippedKeys = [];
  for (const key of SIGNING_ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(childEnv, key)) {
      strippedKeys.push(key);
      delete childEnv[key];
    }
  }
  return { childEnv, strippedKeys };
}

/** 解析 tauri CLI 路径；dogfood .app 是 macOS 产物形态，其他平台直接 fail-closed。 */
export function resolveTauriBin({ root, platform }) {
  if (platform !== "darwin") {
    return {
      ok: false,
      reason: `dogfood .app 构建仅支持 macOS（当前 platform=${platform}）`,
    };
  }
  return { ok: true, bin: join(root, "node_modules", ".bin", "tauri") };
}

/** 传给 Tauri CLI 的固定参数：build + 临时 overlay + 只打 .app（不打 DMG）。 */
export function buildTauriArgs(overlayPath) {
  return ["build", "--config", overlayPath, "--bundles", "app"];
}

export function parseArgs(argv) {
  const options = {
    dryRun: false,
    json: false,
    help: false,
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--timeout-minutes") {
      const raw = argv[i + 1];
      if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) <= 0) {
        throw new UsageError(`--timeout-minutes 需要一个正整数，收到：${raw ?? "（缺失）"}`);
      }
      options.timeoutMinutes = Number(raw);
      i += 1;
    } else {
      throw new UsageError(`未知参数：${arg}（可用 --help 查看用法）`);
    }
  }
  return options;
}

async function pathIsDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function pathIsFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** stat 元数据快照（不打开文件内容），用于证明 tauri.conf.json 前后未被改动。 */
async function statMetadata(path) {
  try {
    const info = await stat(path);
    return { mtimeMs: info.mtimeMs, sizeBytes: info.size };
  } catch {
    return null;
  }
}

/** 列出 bundle 目录下的 .app 包（目录形态），按名称排序。目录不存在时返回 []。 */
export async function listAppBundles(bundleDir) {
  let entries;
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"))
    .map((entry) => entry.name)
    .sort();
}

/** 扫描 bundle 目录里的 updater sidecar（`.app.tar.gz` / `.sig`）。 */
export async function findUpdaterSidecars(bundleDir) {
  let entries;
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith(".app.tar.gz") || entry.name.endsWith(".sig")),
    )
    .map((entry) => entry.name)
    .sort();
}

/** 构建前对 updater sidecar 做 mtime 快照（与 .app 快照同一「新建/变新」判定口径）。 */
export async function snapshotUpdaterSidecars(bundleDir) {
  const snapshot = new Map();
  for (const name of await findUpdaterSidecars(bundleDir)) {
    const info = await stat(join(bundleDir, name));
    snapshot.set(name, info.mtimeMs);
  }
  return snapshot;
}

/**
 * 收集构建后的产物状态：
 * - apps[].fresh：本次新建（before 快照里没有）或 mtime 严格变新 → 属于本次构建；
 * - updaterArtifacts：构建后仍存在的全部 sidecar（含历史遗留，仅作报告事实）；
 * - freshUpdaterArtifacts：其中属于本次构建的 sidecar（新建或 mtime 严格变新），
 *   非空即说明 overlay 没生效（dogfood 构建不该产生签名产物）。构建前已在快照
 *   里且 mtime 未变的旧 sidecar 不属于本次构建，不进此列表。未提供 sidecar
 *   快照时按 fail-closed 全部视为本次产生（与旧版行为一致）。
 */
export async function collectArtifacts(
  bundleDir,
  beforeAppMtimeByName,
  beforeSidecarMtimeByName = new Map(),
) {
  const names = await listAppBundles(bundleDir);
  const apps = [];
  for (const name of names) {
    const appPath = join(bundleDir, name);
    const info = await stat(appPath);
    const before = beforeAppMtimeByName.get(name);
    const app = {
      name,
      path: appPath,
      mtimeMs: info.mtimeMs,
      fresh: before === undefined || info.mtimeMs > before,
      executable: null,
    };
    const macosDir = join(appPath, "Contents", "MacOS");
    try {
      const binaries = await readdir(macosDir, { withFileTypes: true });
      const firstBinary = binaries.find((entry) => entry.isFile());
      if (firstBinary) {
        const binaryPath = join(macosDir, firstBinary.name);
        const binaryInfo = await stat(binaryPath);
        app.executable = {
          path: binaryPath,
          mtimeMs: binaryInfo.mtimeMs,
          sizeBytes: binaryInfo.size,
        };
      }
    } catch {
      app.executable = null;
    }
    apps.push(app);
  }
  const updaterArtifacts = [];
  const freshUpdaterArtifacts = [];
  for (const name of await findUpdaterSidecars(bundleDir)) {
    updaterArtifacts.push(name);
    const info = await stat(join(bundleDir, name));
    const before = beforeSidecarMtimeByName.get(name);
    if (before === undefined || info.mtimeMs > before) {
      freshUpdaterArtifacts.push(name);
    }
  }
  return { apps, updaterArtifacts, freshUpdaterArtifacts };
}

async function snapshotBundle(bundleDir) {
  const snapshot = new Map();
  for (const name of await listAppBundles(bundleDir)) {
    const info = await stat(join(bundleDir, name));
    snapshot.set(name, info.mtimeMs);
  }
  return snapshot;
}

function say(message) {
  console.log(`[dogfood] ${message}`);
}

function warn(message) {
  console.error(`[dogfood] ${message}`);
}

/**
 * `--json` 的唯一出口（评审 M-1）：创建一次性报告发射器。闭包守卫保证重复
 * 调用只输出第一份——机械保证「整个进程至多一份最终机器可读报告」；writeLine
 * 可注入，测试用捕获函数替代真实 stdout。
 */
export function createReportEmitter(writeLine = (line) => console.log(line)) {
  let emitted = false;
  return (report) => {
    if (emitted) {
      return;
    }
    emitted = true;
    writeLine(JSON.stringify(report, null, 2));
  };
}

async function preparePlan(root) {
  const platform = process.platform;
  const binResult = resolveTauriBin({ root, platform });
  const srcTauriDir = join(root, "src-tauri");
  const srcTauriOk = await pathIsDirectory(srcTauriDir);
  const tauriConfPath = join(srcTauriDir, "tauri.conf.json");
  const tauriConfBefore = await statMetadata(tauriConfPath);
  const bundleDir = join(srcTauriDir, "target", "release", "bundle", "macos");
  const existingApps = await listAppBundles(bundleDir);
  const { childEnv, strippedKeys } = createStrippedEnv(process.env);
  let binReady = false;
  if (binResult.ok) {
    binReady = await pathIsFile(binResult.bin);
  }
  return {
    root,
    platform,
    bin: binResult.ok ? binResult.bin : null,
    binReady,
    planError: binResult.ok
      ? null
      : binResult.reason,
    srcTauriOk,
    tauriConfPath,
    tauriConfBefore,
    bundleDir,
    existingApps,
    childEnv,
    strippedKeys,
  };
}

function planChecks(plan) {
  return [
    {
      label: "platform 为 macOS（.app 产物形态）",
      ok: plan.platform === "darwin",
    },
    {
      label: "src-tauri/ 目录存在",
      ok: plan.srcTauriOk,
    },
    {
      label: "tauri CLI 就绪（node_modules/.bin/tauri）",
      ok: Boolean(plan.bin && plan.binReady),
    },
    {
      label: "src-tauri/tauri.conf.json 存在（仅做 stat 比对，不读内容）",
      ok: plan.tauriConfBefore !== null,
    },
  ];
}

async function terminateChild(child) {
  if (!child || (child.exitCode !== null || child.signalCode !== null)) {
    return;
  }
  warn(`终止构建子进程 pid=${child.pid ?? "unknown"}（SIGTERM，${KILL_GRACE_MS}ms 后升级 SIGKILL）`);
  child.kill("SIGTERM");
  const deadline = Date.now() + KILL_GRACE_MS;
  while (
    Date.now() < deadline &&
    child.exitCode === null &&
    child.signalCode === null
  ) {
    await delay(KILL_POLL_MS);
  }
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
}

let activeChild = null;
let activeTmpDir = null;
let shuttingDown = false;

async function shutdown(exitCode, signalName) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  if (activeChild) {
    await terminateChild(activeChild);
  }
  if (activeTmpDir) {
    await rm(activeTmpDir, { recursive: true, force: true }).catch(() => {});
  }
  if (signalName) {
    warn(`收到 ${signalName}，已终止构建子进程并清理临时 overlay（退出码 ${exitCode}）`);
  }
  process.exit(exitCode);
}

function printHelp() {
  console.log(`[dogfood] 用法：
  node scripts/build-dogfood-app.mjs                  # 真实构建（macOS，产物 .app）
  node scripts/build-dogfood-app.mjs --dry-run        # 只输出计划与前置检查
  node scripts/build-dogfood-app.mjs --json           # 末尾输出恰好一份机器可读 JSON 报告
  node scripts/build-dogfood-app.mjs --timeout-minutes 60

行为：
  - 通过 Tauri CLI --config 临时 overlay 只关闭 bundle.createUpdaterArtifacts；
    正式 tauri.conf.json 不被修改（脚本只做 stat 元数据前后比对）。
  - 子进程 env 中剔除 TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PASSWORD；
    私钥值从不读取、从不输出。
  - 构建后校验 .app 存在且 mtime 属于本次构建，且本次构建未新建/刷新 updater sidecar
    （构建前已存在、前后未变的旧 sidecar 不阻断）。
  - 子进程归脚本所有：SIGINT/SIGTERM/超时都会先有界终止子进程再清理临时目录。

退出码：0 成功；1 构建/产物校验失败；2 用法或环境前置不满足；3 意外内部错误。`);
}

export async function runDryRun(plan, options, report, deps = {}) {
  const emitReport = deps.emitReport ?? createReportEmitter();
  say("=== dry-run：只输出计划，不写盘、不执行构建 ===");
  say(`root: ${plan.root}`);
  say(`platform: ${plan.platform}`);
  say(`tauri CLI: ${plan.bin ?? "（不可用）"}`);
  say(`overlay（真实构建时写入 <os.tmpdir>/faropdf-dogfood-XXXX/${OVERLAY_FILENAME}）:`);
  console.log(JSON.stringify(buildOverlay(), null, 2)
    .split("\n")
    .map((line) => `[dogfood]   ${line}`)
    .join("\n"));
  say(`子进程命令: ${plan.bin ?? "<tauri CLI>"} build --config <overlay> --bundles app`);
  say(
    `将剔除的签名 env: ${plan.strippedKeys.length > 0 ? plan.strippedKeys.join(", ") : "（当前 env 未设置，无）"}` +
      "（值从不读取）",
  );
  say(
    `bundle 目录现有 .app（构建后必须比它们更新）: ` +
      `${plan.existingApps.length > 0 ? plan.existingApps.join(", ") : "（暂无）"}`,
  );

  const checks = planChecks(plan);
  let allOk = true;
  for (const check of checks) {
    say(`${check.ok ? "✓" : "✗"} ${check.label}`);
    if (!check.ok) {
      allOk = false;
    }
  }
  report.checks = checks;
  report.ok = allOk;
  if (options.json) {
    emitReport(report);
  }
  if (!allOk) {
    warn("dry-run 前置检查未全部通过（退出码 2）");
    return 2;
  }
  say("dry-run 计划成立（退出码 0）");
  return 0;
}

async function runBuild(plan, options, report, deps = {}) {
  const spawnChild = deps.spawnChild ?? spawn;
  const notReady = planChecks(plan).find((check) => !check.ok) ?? null;
  if (notReady) {
    warn(`环境前置不满足：${notReady.label}（退出码 2）`);
    return 2;
  }

  activeTmpDir = await mkdtemp(join(tmpdir(), "faropdf-dogfood-"));
  try {
    const overlayPath = await writeOverlayFile(activeTmpDir);
    const before = await snapshotBundle(plan.bundleDir);
    const beforeSidecars = await snapshotUpdaterSidecars(plan.bundleDir);
    const args = buildTauriArgs(overlayPath);
    say(`overlay: ${overlayPath} → ${JSON.stringify(buildOverlay())}`);
    say(`正式配置不动：${plan.tauriConfPath}（仅 stat 比对）`);
    if (plan.strippedKeys.length > 0) {
      say(`已从子进程 env 剔除签名键（值未读取）: ${plan.strippedKeys.join(", ")}`);
    } else {
      say("当前 env 本就无签名键，dogfood 构建不会签名");
    }
    say(`启动构建子进程: ${plan.bin} ${args.join(" ")}`);

    const startedAtEpochMs = Date.now();
    report.startedAtEpochMs = startedAtEpochMs;
    const child = spawnChild(plan.bin, args, {
      cwd: plan.root,
      env: plan.childEnv,
      stdio: "inherit",
    });
    activeChild = child;
    report.childPid = child.pid ?? null;
    say(`构建子进程 pid=${child.pid ?? "unknown"}`);

    let timedOut = false;
    const guard = armGuard(() => {
      timedOut = true;
      warn(`构建超过 ${options.timeoutMinutes} 分钟上限，开始有界终止`);
      void terminateChild(child);
    }, options.timeoutMinutes * 60 * 1000);

    let settled = false;
    const exitCode = await new Promise((resolveExit) => {
      child.on("error", (error) => {
        if (settled) {
          return;
        }
        settled = true;
        warn(`构建子进程启动失败: ${error.message}`);
        resolveExit(1);
      });
      child.on("exit", (code, signalName) => {
        if (settled) {
          return;
        }
        settled = true;
        resolveExit(code ?? (signalName === "SIGINT" ? 130 : 143));
      });
    });
    cancelGuard(guard);
    activeChild = null;

    const endedAtEpochMs = Date.now();
    report.endedAtEpochMs = endedAtEpochMs;
    report.durationMs = endedAtEpochMs - startedAtEpochMs;
    report.childExitCode = exitCode;
    report.timedOut = timedOut;
    if (shuttingDown) {
      return 130;
    }

    const after = await collectArtifacts(plan.bundleDir, before, beforeSidecars);
    const freshApps = after.apps.filter((app) => app.fresh);
    const tauriConfAfter = await statMetadata(plan.tauriConfPath);
    const confUnchanged =
      tauriConfAfter !== null &&
      plan.tauriConfBefore !== null &&
      tauriConfAfter.mtimeMs === plan.tauriConfBefore.mtimeMs &&
      tauriConfAfter.sizeBytes === plan.tauriConfBefore.sizeBytes;

    report.artifacts = after.apps;
    report.updaterArtifacts = after.updaterArtifacts;
    report.freshUpdaterArtifacts = after.freshUpdaterArtifacts;
    report.tauriConfUnchanged = confUnchanged;
    report.ok =
      !timedOut && exitCode === 0 && freshApps.length > 0 &&
      after.freshUpdaterArtifacts.length === 0 && confUnchanged;

    if (timedOut) {
      warn(`构建超过 ${options.timeoutMinutes} 分钟上限被终止（退出码 1）`);
      return 1;
    }
    if (exitCode !== 0) {
      warn(`tauri build 失败：退出码 ${exitCode}（退出码 1）`);
      return 1;
    }
    for (const app of after.apps) {
      say(
        `${app.fresh ? "✓" : "✗"} 产物: ${app.path} ` +
          `(mtimeMs=${app.mtimeMs}, fresh=${app.fresh}` +
          `${app.executable ? `, 可执行文件 ${app.executable.sizeBytes} bytes` : ""})`,
      );
    }
    if (freshApps.length === 0) {
      warn("没有 mtime 属于本次构建的 .app（若 bundler 跳过重建，删除 src-tauri/target/release/bundle 后重试）（退出码 1）");
      return 1;
    }
    if (after.freshUpdaterArtifacts.length > 0) {
      warn(`检测到本次构建产生的 updater sidecar（overlay 未生效？）: ${after.freshUpdaterArtifacts.join(", ")}（退出码 1）`);
      return 1;
    }
    const staleSidecars = after.updaterArtifacts.filter(
      (name) => !after.freshUpdaterArtifacts.includes(name),
    );
    if (staleSidecars.length > 0) {
      say(
        `✓ updater sidecar: ${staleSidecars.length} 个历史遗留 sidecar 构建前后未变化` +
          `（不属于本次构建，不阻断）: ${staleSidecars.join(", ")}`,
      );
    } else {
      say("✓ updater sidecar: 无（createUpdaterArtifacts overlay 生效）");
    }
    if (!confUnchanged) {
      warn("tauri.conf.json 的 stat 元数据发生变化——正式配置可能被外部改动（退出码 1）");
      return 1;
    }
    say(`✓ tauri.conf.json 未改动（mtime/size 前后一致）`);
    say(`构建成功：退出码 0，用时 ${Math.round(report.durationMs / 1000)}s`);
    return 0;
  } finally {
    if (activeTmpDir) {
      await rm(activeTmpDir, { recursive: true, force: true }).catch(() => {});
      activeTmpDir = null;
    }
  }
}

/**
 * 真实构建模式的报告收口（评审 M-1）：runBuild 的每条返回路径（前置不满足 2 /
 * 构建失败 1 / 超时 1 / 产物校验失败 1 / 成功 0）以及意外抛错（按 3 口径）都在
 * 外层 finally 里先把脚本退出码写进 report.exitCode，再在 --json 下经唯一 emit
 * helper 恰好输出一份最终报告；退出码语义不变，异常继续向上抛给 main 的 catch。
 */
export async function runBuildMode(plan, options, report, deps = {}) {
  const emitReport = deps.emitReport ?? createReportEmitter();
  let exitCode = 3;
  try {
    exitCode = await runBuild(plan, options, report, deps);
    return exitCode;
  } finally {
    report.exitCode = exitCode;
    if (options.json) {
      emitReport(report);
    }
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    warn(error instanceof UsageError ? error.message : `参数解析失败: ${error.message}`);
    printHelp();
    return 2;
  }
  if (options.help) {
    printHelp();
    return 0;
  }

  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const plan = await preparePlan(root);
  const report = {
    ok: false,
    mode: options.dryRun ? "dry-run" : "build",
    root: plan.root,
    platform: plan.platform,
    overlay: buildOverlay(),
    command: plan.bin,
    args: plan.bin ? buildTauriArgs("<overlay>") : null,
    strippedEnv: plan.strippedKeys,
    childPid: null,
  };
  const emitReport = createReportEmitter();
  if (options.dryRun) {
    return runDryRun(plan, options, report, { emitReport });
  }
  return runBuildMode(plan, options, report, { emitReport });
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.on("SIGINT", () => {
    void shutdown(130, "SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown(143, "SIGTERM");
  });
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      warn(`意外错误: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 3;
    });
}
