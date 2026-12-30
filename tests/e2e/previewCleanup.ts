import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import type { Browser } from "playwright";
import { afterAll } from "vitest";

async function stopPreview(preview: ChildProcess | null) {
  if (!preview?.pid || preview.exitCode !== null || preview.signalCode !== null) return;
  const closed = once(preview, "close");
  // 只终止本测试以 detached 模式启动的预览进程组。
  try {
    if (process.platform === "win32") preview.kill("SIGTERM");
    else process.kill(-preview.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  await closed;
}

/** 两端同时开始退出。浏览器关闭慢时也能及时释放端口，关闭失败仍须判红。 */
export function registerPreviewCleanup(resources: () => {
  browser: Browser | null;
  previewProc: ChildProcess | null;
}) {
  afterAll(async () => {
    const { browser, previewProc } = resources();
    const results = await Promise.allSettled([stopPreview(previewProc), browser?.close()]);
    const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "浏览器或预览服务退出失败");
  }, 60_000);
}
