/**
 * ISS-RDR-01 连续滚动 · production preview Playwright 门禁（vitest 包装）。
 *
 * 真实执行 scripts/verify-continuous-scroll.mjs（vite preview **build 产物** +
 * chromium 真实 UI 滚动 / 搜索跳页 / 锚点测量 / 键盘与视图模式），把任务卡
 * 「新增 production preview Playwright 连续滚动 spec」纳入 `pnpm run test:e2e`
 * 可跑的测试面。独立入口：`pnpm run verify:continuous-scroll`（等价，直接跑
 * 同一脚本；spec 内用独立端口 4175 避免与手动执行撞车）。
 *
 * dist 未 build 时跳过（提示先 `pnpm run build`）——本门禁验证的是产物层行为，
 * dev 源码层由单元/组件测试覆盖；CI 需要本门禁时应先 build。
 */
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);

async function distReady() {
  try {
    await access(resolve(process.cwd(), "dist/index.html"), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

describe("ISS-RDR-01 连续滚动 production preview Playwright 门禁", () => {
  test(
    "滚动矩阵 / 搜索跳页 bbox / 锚点稳定 / 键盘与视图模式 四条验收全绿",
    { timeout: 240_000 },
    async () => {
      const ready = await distReady();
      if (!ready) {
        console.warn("[continuous-scroll-ui] dist/index.html 不存在——先 pnpm run build 再跑本门禁；本次跳过。");
        return;
      }
      const script = resolve(process.cwd(), "scripts/verify-continuous-scroll.mjs");
      try {
        const { stdout, stderr } = await execFileAsync(process.execPath, [script], {
          cwd: process.cwd(),
          env: { ...process.env, CONTINUOUS_SCROLL_PORT: "4175" },
          timeout: 220_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        // 把门禁的逐项判定转发给测试输出（证据链）
        console.log(stdout);
        if (stderr.trim()) console.error(stderr);
        expect(stdout).toContain("=== PASS");
      } catch (error) {
        const err = error as { stdout?: string; stderr?: string; message?: string };
        console.error(err.stdout ?? "");
        console.error(err.stderr ?? "");
        throw new Error(`verify-continuous-scroll 门禁未通过：${err.message ?? "unknown"}`, { cause: error });
      }
    },
  );
});
