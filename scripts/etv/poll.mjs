/* global setTimeout */
/**
 * etv 有界轮询等待 —— horseMD CDP 踩坑 #2 的对策。
 *
 * WKWebView 窗口被遮挡时 requestAnimationFrame 会被节流，等待一律用固定
 * setTimeout 间隔 + 显式 DOM 锚点谓词，绝不靠 rAF 计数。所有轮询都有界
 * （timeoutMs + attemptsMax 双保险），挂死不可能超过预算。
 *
 * probe 语义：返回非 null/undefined 视为就绪（值原样带回）；抛异常视为
 * 本轮未就绪并记录 lastError（等待失败时可区分「一直没等到」和「探测炸了」）。
 */

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @template T
 * @param {() => Promise<T | null | undefined> | T | null | undefined} probe
 * @param {{ timeoutMs?: number, intervalMs?: number, sleep?: (ms: number) => Promise<void>, attemptsMax?: number }} [options]
 * @returns {Promise<{ ok: boolean, value: T | null, attempts: number, elapsedMs: number, lastError?: string }>}
 */
export async function waitFor(probe, options = {}) {
  const { timeoutMs = 15000, intervalMs = 400, sleep = defaultSleep, attemptsMax = 500 } = options;
  const startedAt = Date.now();
  let attempts = 0;
  let lastError;
  while (attempts < attemptsMax && Date.now() - startedAt <= timeoutMs) {
    attempts += 1;
    try {
      const value = await probe();
      if (value !== null && value !== undefined) {
        return { ok: true, value, attempts, elapsedMs: Date.now() - startedAt };
      }
      lastError = undefined;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(intervalMs);
  }
  return {
    ok: false,
    value: null,
    attempts,
    elapsedMs: Date.now() - startedAt,
    ...(lastError === undefined ? {} : { lastError }),
  };
}
