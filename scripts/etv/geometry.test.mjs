import test from "node:test";
import assert from "node:assert/strict";
import { RAIL_WIDTHS, parseDataLayout, railSqueeze, recovered } from "./geometry.mjs";

test("parseDataLayout 解析 ReadingShell 四种布局", () => {
  assert.deepEqual(parseDataLayout("no-left-no-right"), { left: false, right: false });
  assert.deepEqual(parseDataLayout("left-no-right"), { left: true, right: false });
  assert.deepEqual(parseDataLayout("no-left-right"), { left: false, right: true });
  assert.deepEqual(parseDataLayout("left-right"), { left: true, right: true });
});

test("parseDataLayout 对非法输入返回 null", () => {
  assert.equal(parseDataLayout(null), null);
  assert.equal(parseDataLayout(""), null);
  assert.equal(parseDataLayout("left"), null);
  assert.equal(parseDataLayout("left-no-up"), null);
  assert.equal(parseDataLayout("workflow-collaboration"), null);
});

test("railSqueeze：开左栏压缩 ≈272px", () => {
  const result = railSqueeze(1000, 728, "left");
  assert.equal(result.pass, true);
  assert.equal(result.expected, RAIL_WIDTHS.left);
  assert.equal(result.delta, 272);
});

test("railSqueeze：容差内通过，越界失败", () => {
  assert.equal(railSqueeze(1000, 744, "left").pass, true, "16px 容差边界");
  assert.equal(railSqueeze(1000, 745, "left").pass, false, "超容差");
  assert.equal(railSqueeze(1000, 760, "right").pass, true, "右栏 240");
  // 「开栏没挤压」（delta≈0）必须失败——这是 CORE-01 的核心断言
  assert.equal(railSqueeze(1000, 998, "left").pass, false, "未挤压视为失败");
});

test("railSqueeze：非数值 fail-closed", () => {
  assert.equal(railSqueeze(Number.NaN, 700, "left").pass, false);
  assert.equal(railSqueeze(1000, null, "left").pass, false);
  assert.equal(railSqueeze(1000, 700, "middle").pass, false, "未知栏名失败");
});

test("recovered：关栏回收到基线（±8px）", () => {
  assert.equal(recovered(1000, 1000).pass, true);
  assert.equal(recovered(1000, 1006).pass, true);
  assert.equal(recovered(1000, 1009).pass, false);
  assert.equal(recovered(1000, 728).pass, false, "明显未回收（仍被挤压）");
  assert.equal(recovered(Number.NaN, 1000).pass, false);
});
