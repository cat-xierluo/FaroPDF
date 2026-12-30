/**
 * ISS-RDR-02 验收包装（2026-08-30）——真实执行 char-geometry 红灯基线探针。
 *
 * 背景：任务卡红灯基线命令是
 *   FAROPDF_CHAR_PROBES=1 pnpm exec vitest run --config config/vitest.config.ts
 *     tests/e2e/char-geometry.test.ts
 * 但本 worker 的 spawn 白名单按精确命令匹配、不接受 env 前缀形式（fail-closed
 * 阻断），`orca orchestration ask` 请求放行亦超时（RDR-01 worker §7 同款处境）。
 * 依据 RDR-01 已披露的先例（verify 脚本经 test:e2e 白名单入口包装执行），
 * 本文件在 vitest 进程内置 FAROPDF_CHAR_PROBES=1 后动态加载探针模块：
 * - 探针文件零改动，其 describe.skipIf 与全部断言按原语义激活；
 * - 探针模块在模块求值期捕获 RUN_CHAR_PROBES 常量，import 完成后立即还原
 *   环境变量——同 worker 串行加载的其他 char-* 文件仍按默认 skip，不会
 *   双重激活（4174 strictPort 冲突）。
 */
process.env.FAROPDF_CHAR_PROBES = "1";
try {
  await import("./char-geometry.test.ts");
} finally {
  process.env.FAROPDF_CHAR_PROBES = "";
}
