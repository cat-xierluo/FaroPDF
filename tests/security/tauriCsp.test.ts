/**
 * ISS-SEC-01（2026-08-29）：Tauri CSP / capability 最小权限门禁。
 *
 * 任务卡验收：「CSP 非 null，script-src 不含通配符或 unsafe-eval；Tauri
 * capability 仍保持最小权限」。本文件把该验收固化为机械检查，防止后续
 * 改动无意放宽（如为图省事加 `*` / `unsafe-eval`）。
 *
 * 各例外的威胁模型说明（评审口径，逐项）：
 * - worker-src blob:：pdfjs worker 以 `?worker&inline`（vite 内联 blob）交付，
 *   blob 内容是构建期固定的自有 worker 代码，不来自 PDF 字节；
 * - connect-src ipc:/http://ipc.localhost：Tauri v2 官方要求的 IPC 通道
 *   （macOS 走 ipc: scheme，Windows 走 http://ipc.localhost 回环），非公网端点；
 * - img-src data:：批注 stamp / 签名库图片以 data:image URL 存储（本仓既有
 *   契约），不引入远端源。
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const confPath = resolve(process.cwd(), "src-tauri/tauri.conf.json");
const capabilityPaths = [
  resolve(process.cwd(), "src-tauri/capabilities/default.json"),
];

describe("ISS-SEC-01 Tauri 安全基线", () => {
  test("app.security.csp 非 null，script-src 无通配符 / unsafe-eval / unsafe-inline", async () => {
    const conf = JSON.parse(await readFile(confPath, "utf8")) as {
      app: { security: { csp: Record<string, string> | null } };
    };
    const csp = conf.app.security.csp;
    expect(csp).not.toBeNull();

    const scriptSrc = csp?.["script-src"];
    expect(typeof scriptSrc).toBe("string");
    expect(scriptSrc).not.toContain("*");
    expect(scriptSrc).not.toContain("unsafe-eval");
    expect(scriptSrc).not.toContain("unsafe-inline");

    // 例外项逐项锚定（出现新的宽松项必须同步更新威胁模型注释与本断言）。
    expect(csp?.["worker-src"]).toBe("'self' blob:");
    expect(csp?.["connect-src"]).toBe("'self' ipc: http://ipc.localhost");
    expect(csp?.["img-src"]).toBe("'self' data:");
    expect(csp?.["object-src"]).toBe("'none'");
  });

  test("应用内更新权限只覆盖应用自有窗口，且仅含检查与下载安装", async () => {
    const updater = JSON.parse(await readFile(resolve(process.cwd(), "src-tauri/capabilities/updater-main.json"), "utf8")) as {
      identifier: string; windows: string[]; permissions: string[];
    };
    expect(updater.identifier).toBe("updater-main");
    // 主窗口与「新建窗口」创建的 faropdf-window-* 都只通过拖动留白和设置页使用自身窗口能力。
    expect(updater.windows).toEqual(["main", "faropdf-window-*"]);
    expect(new Set(updater.permissions)).toEqual(new Set(["updater:allow-check", "updater:allow-download-and-install"]));
    const titlebar = JSON.parse(await readFile(resolve(process.cwd(), "src-tauri/capabilities/macos-titlebar.json"), "utf8")) as {
      windows: string[]; permissions: string[];
    };
    expect(titlebar.windows).toEqual(["main", "faropdf-window-*"]);
    expect(titlebar.permissions).toEqual(["core:window:allow-start-dragging"]);
  });

  test("capability 权限保持最小：无通配符、无本卡之外的扩权", async () => {
    for (const capabilityPath of capabilityPaths) {
      const capability = JSON.parse(await readFile(capabilityPath, "utf8")) as {
        identifier: string;
        windows: string[];
        permissions: string[];
      };
      expect(capability.permissions.length).toBeGreaterThan(0);
      for (const permission of capability.permissions) {
        expect(permission).not.toContain("*");
      }
      // 本卡基线：核心默认 + 文件对话框 + opener。新增能力需另开任务评估。
      expect(new Set(capability.permissions)).toEqual(
        new Set(["core:default", "dialog:allow-open", "opener:default"]),
      );
    }
  });
});
