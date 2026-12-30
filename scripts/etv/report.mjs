/**
 * etv 结构化报告模型 —— ISS-CORE-03 核心职责。
 *
 * 把三类失败严格分开，绝不混淆：
 *  1. inspector 不可达（WEBKIT_INSPECTOR_SERVER 不生效 / tauri dev 未启动，
 *     DEC-196 已知限制）→ outcome=inspector-unreachable，exit 2；
 *  2. 产品断言失败（WKWebView 里产品行为不符合同）→ outcome=product-failures，exit 1；
 *  3. 基础设施错误（连接建立后 CDP 请求层断裂等）→ outcome=infra-error，exit 3。
 * 全过 → all-pass，exit 0。inspector 不可达时其余场景一律标 skipped，不算产品失败。
 */

export const OUTCOMES = Object.freeze({
  ALL_PASS: "all-pass",
  PRODUCT_FAILURES: "product-failures",
  INSPECTOR_UNREACHABLE: "inspector-unreachable",
  INFRA_ERROR: "infra-error",
});

export const EXIT_CODES = Object.freeze({
  [OUTCOMES.ALL_PASS]: 0,
  [OUTCOMES.PRODUCT_FAILURES]: 1,
  [OUTCOMES.INSPECTOR_UNREACHABLE]: 2,
  [OUTCOMES.INFRA_ERROR]: 3,
});

export const SCENARIO_STATUS = Object.freeze({
  PASS: "pass",
  FAIL: "fail",
  SKIPPED: "skipped",
});

/** 场景失败归因：product = 产品断言失败；infra = CDP/脚本基础设施问题。 */
export const FAILURE_KIND = Object.freeze({
  PRODUCT: "product",
  INFRA: "infra",
});

/** @param {Record<string, unknown> | undefined} meta 报告元信息（cdp 地址、fixture、时间戳等） */
export function createReport(meta) {
  return { meta: meta ?? {}, inspector: null, scenarios: {} };
}

/** 连不上 CDP 时调用：reason 必写，guidance 给降级路径。 */
export function markInspectorUnreachable(report, { reason, guidance }) {
  report.inspector = {
    reachable: false,
    reason: String(reason),
    ...(guidance === undefined ? {} : { guidance: String(guidance) }),
  };
}

export function markInspectorReachable(report, targetUrl) {
  report.inspector = { reachable: true, ...(targetUrl === undefined ? {} : { targetUrl }) };
}

/**
 * 记录一个场景的结果。
 * @param {{ status: "pass" | "fail" | "skipped", kind?: "product" | "infra", checks?: Array<{name: string, pass: boolean, detail?: string}>, detail?: string }} result
 */
export function recordScenario(report, name, result) {
  report.scenarios[name] = {
    status: result.status,
    kind: result.kind ?? FAILURE_KIND.PRODUCT,
    checks: result.checks ?? [],
    ...(result.detail === undefined ? {} : { detail: String(result.detail) }),
  };
}

/** inspector 不可达时把剩余场景批量标记 skipped（kind=inspector，不参与产品失败计数）。 */
export function markScenariosSkipped(report, names, reason) {
  for (const name of names) {
    recordScenario(report, name, {
      status: SCENARIO_STATUS.SKIPPED,
      kind: "inspector",
      checks: [],
      detail: String(reason),
    });
  }
}

/** 全报告分类。优先级：inspector 不可达 > infra 错误 > 产品失败 > 全过。 */
export function classify(report) {
  if (report.inspector && report.inspector.reachable === false) {
    return OUTCOMES.INSPECTOR_UNREACHABLE;
  }
  const recorded = Object.values(report.scenarios);
  if (recorded.some((scenario) => scenario.status === SCENARIO_STATUS.FAIL && scenario.kind === FAILURE_KIND.INFRA)) {
    return OUTCOMES.INFRA_ERROR;
  }
  if (recorded.some((scenario) => scenario.status === SCENARIO_STATUS.FAIL)) {
    return OUTCOMES.PRODUCT_FAILURES;
  }
  return OUTCOMES.ALL_PASS;
}

/** 人读摘要行（控制台 / RESULT 用）。 */
export function summarize(report) {
  const names = Object.keys(report.scenarios);
  const passed = names.filter((name) => report.scenarios[name].status === SCENARIO_STATUS.PASS);
  const failed = names.filter((name) => report.scenarios[name].status === SCENARIO_STATUS.FAIL);
  const skipped = names.filter((name) => report.scenarios[name].status === SCENARIO_STATUS.SKIPPED);
  const parts = [`${passed.length}/${names.length} 场景通过`];
  if (failed.length > 0) parts.push(`失败=[${failed.join(", ")}]`);
  if (skipped.length > 0) parts.push(`跳过=[${skipped.join(", ")}]`);
  if (report.inspector && report.inspector.reachable === false) {
    parts.push(`inspector 不可达：${report.inspector.reason}`);
  }
  return `[etv-faropdf] ${classify(report)} — ${parts.join("；")}`;
}

/** 退出码映射（0 全过 / 1 产品失败 / 2 inspector 不可达 / 3 基础设施错误）。 */
export function exitCodeOf(report) {
  return EXIT_CODES[classify(report)];
}
