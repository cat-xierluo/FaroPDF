import test from "node:test";
import assert from "node:assert/strict";
import { allPass, check, checkNear, failedChecks } from "./checks.mjs";

test("check 产出结构化结果并 Boolean 化", () => {
  const pass = check("存在 canvas", true, "canvasCount=1");
  assert.equal(pass.name, "存在 canvas");
  assert.equal(pass.pass, true);
  assert.equal(pass.detail, "canvasCount=1");

  const falsy = check("有内容", 0);
  assert.equal(falsy.pass, false);
  assert.equal("detail" in falsy, false, "未传 detail 时不落空字段");
});

test("allPass / failedChecks 聚合", () => {
  const checks = [check("a", true), check("b", false, "实测=0"), check("c", true)];
  assert.equal(allPass(checks), false);
  assert.equal(allPass(checks.slice(0, 1).concat(checks.slice(2))), true);
  assert.deepEqual(
    failedChecks(checks).map((entry) => entry.name),
    ["b"],
  );
});

test("checkNear 容差判定", () => {
  assert.equal(checkNear("挤压 272", 272.4, 272, 16).pass, true);
  assert.equal(checkNear("挤压 272", 240, 272, 16).pass, false);
  assert.equal(checkNear("回收", 1000, 1005, 8).pass, true);
  assert.equal(checkNear("回收", 1000, 1009.01, 8).pass, false);
});

test("checkNear 对非数值 fail 而不是 NaN 通过", () => {
  const result = checkNear("宽度", Number.NaN, 272, 16);
  assert.equal(result.pass, false);
  const missing = checkNear("宽度", null, 272, 16);
  assert.equal(missing.pass, false);
});
