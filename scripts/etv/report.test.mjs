import test from "node:test";
import assert from "node:assert/strict";
import {
  FAILURE_KIND,
  OUTCOMES,
  SCENARIO_STATUS,
  classify,
  createReport,
  exitCodeOf,
  markInspectorReachable,
  markInspectorUnreachable,
  markScenariosSkipped,
  recordScenario,
  summarize,
} from "./report.mjs";

function passingScenario(report, name) {
  recordScenario(report, name, { status: SCENARIO_STATUS.PASS, checks: [{ name: "a", pass: true }] });
}

test("全过 → all-pass / exit 0", () => {
  const report = createReport({ cdp: "http://127.0.0.1:9222" });
  passingScenario(report, "app-boots");
  passingScenario(report, "open-pdf");
  assert.equal(classify(report), OUTCOMES.ALL_PASS);
  assert.equal(exitCodeOf(report), 0);
});

test("产品断言失败 → product-failures / exit 1", () => {
  const report = createReport({});
  passingScenario(report, "app-boots");
  recordScenario(report, "text-layer", {
    status: SCENARIO_STATUS.FAIL,
    checks: [{ name: "非 unknown", pass: false, detail: "badges=[--unknown]" }],
  });
  assert.equal(classify(report), OUTCOMES.PRODUCT_FAILURES);
  assert.equal(exitCodeOf(report), 1);
  assert.match(summarize(report), /失败=\[text-layer\]/);
});

test("inspector 不可达 → inspector-unreachable / exit 2，即使此前有场景失败", () => {
  const report = createReport({});
  recordScenario(report, "app-boots", {
    status: SCENARIO_STATUS.FAIL,
    checks: [{ name: "x", pass: false }],
  });
  markInspectorUnreachable(report, { reason: "CDP 9222 无 page target", guidance: "先 etv:dev" });
  markScenariosSkipped(report, ["open-pdf", "search"], "inspector 不可达，场景未执行（非产品失败）");
  // 分类优先级：inspector 不可达压过产品失败——两者绝不混淆
  assert.equal(classify(report), OUTCOMES.INSPECTOR_UNREACHABLE);
  assert.equal(exitCodeOf(report), 2);
  assert.equal(report.scenarios["open-pdf"].status, SCENARIO_STATUS.SKIPPED);
  assert.equal(report.scenarios["open-pdf"].kind, "inspector");
  assert.match(summarize(report), /inspector 不可达：CDP 9222 无 page target/);
});

test("infra 场景失败 → infra-error / exit 3（区别于产品失败）", () => {
  const report = createReport({});
  markInspectorReachable(report, "http://localhost:1420");
  recordScenario(report, "unexpected", {
    status: SCENARIO_STATUS.FAIL,
    kind: FAILURE_KIND.INFRA,
    checks: [{ name: "无未捕获异常", pass: false, detail: "TypeError: x" }],
  });
  assert.equal(classify(report), OUTCOMES.INFRA_ERROR);
  assert.equal(exitCodeOf(report), 3);
});

test("产品失败与 infra 失败同时存在时，infra 优先报告", () => {
  const report = createReport({});
  recordScenario(report, "search", { status: SCENARIO_STATUS.FAIL, checks: [] });
  recordScenario(report, "unexpected", { status: SCENARIO_STATUS.FAIL, kind: FAILURE_KIND.INFRA, checks: [] });
  assert.equal(classify(report), OUTCOMES.INFRA_ERROR);
});

test("markInspectorReachable 记录 targetUrl", () => {
  const report = createReport({});
  markInspectorReachable(report, "http://localhost:1420/");
  assert.deepEqual(report.inspector, { reachable: true, targetUrl: "http://localhost:1420/" });
  assert.equal(classify(report), OUTCOMES.ALL_PASS, "无场景记录时视为全过基线");
});

test("summarize 汇总通过/失败/跳过计数", () => {
  const report = createReport({});
  passingScenario(report, "app-boots");
  passingScenario(report, "open-pdf");
  recordScenario(report, "search", { status: SCENARIO_STATUS.FAIL, checks: [] });
  markScenariosSkipped(report, ["close-document"], "inspector 不可达");
  const line = summarize(report);
  assert.match(line, /2\/4 场景通过/);
  assert.match(line, /失败=\[search\]/);
  assert.match(line, /跳过=\[close-document\]/);
});
