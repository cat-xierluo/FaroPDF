import test from "node:test";
import assert from "node:assert/strict";
import { waitFor } from "./poll.mjs";

/** 注入立即返回的 sleep：测试不真等。 */
const instantSleep = async () => undefined;

test("waitFor 在谓词满足时带回值与尝试次数", async () => {
  let calls = 0;
  const result = await waitFor(
    async () => {
      calls += 1;
      return calls >= 3 ? { ready: true } : null;
    },
    { timeoutMs: 5000, intervalMs: 1, sleep: instantSleep },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { ready: true });
  assert.equal(result.attempts, 3);
});

test("waitFor 超时有界：返回 ok=false 并带尝试次数", async () => {
  const result = await waitFor(() => null, { timeoutMs: 5, intervalMs: 1, sleep: instantSleep });
  assert.equal(result.ok, false);
  assert.equal(result.value, null);
  assert.ok(result.attempts >= 1, "至少探测一次");
  assert.ok(result.elapsedMs <= 5000, "不越过测试预算");
});

test("waitFor 捕获探测异常为 lastError，且异常后仍可成功", async () => {
  let calls = 0;
  const result = await waitFor(
    () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("evaluate 失败：页面导航中");
      }
      return calls >= 2 ? "ok" : null;
    },
    { timeoutMs: 5000, intervalMs: 1, sleep: instantSleep },
  );
  assert.equal(result.ok, true);
  assert.equal(result.value, "ok");
});

test("waitFor 超时时保留最后一次探测异常", async () => {
  const result = await waitFor(() => {
    throw new Error("一直炸");
  }, { timeoutMs: 3, intervalMs: 1, sleep: instantSleep });
  assert.equal(result.ok, false);
  assert.equal(result.lastError, "一直炸");
});

test("waitFor 尊重 attemptsMax 上限（双保险之一）", async () => {
  let calls = 0;
  const result = await waitFor(
    () => {
      calls += 1;
      return null;
    },
    { timeoutMs: 60_000, intervalMs: 1, sleep: instantSleep, attemptsMax: 4 },
  );
  assert.equal(result.ok, false);
  assert.equal(calls, 4, "attemptsMax 到顶即停，不吃满 timeoutMs");
});
