import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const configDir = decodeURIComponent(new URL(".", import.meta.url).pathname).replace(/\/$/, "");
const worktreeMarker = "/.claude/worktrees/";
// Vitest config 位于 config/ 子目录；非 worktree 场景下 projectRoot 是 config/ 的父目录
const projectRoot = configDir.includes(worktreeMarker)
  ? configDir.slice(0, configDir.indexOf(worktreeMarker))
  : configDir.replace(/\/config$/, "");

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      allow: Array.from(new Set([configDir, projectRoot])),
    },
  },
  test: {
    environment: "jsdom",
    // scripts/** 下的 *.test.mjs 基于 node:test（ISS-CORE-05）：node:test 是
    // Node 内建模块，Vite/jsdom 管线无法 bundle，收集即失败。它们改由
    // `pnpm run test:scripts`（node --test）执行，已挂进 `pnpm test` 全量链，
    // 排除不是为了漏跑，而是让每类测试走自己的正确入口。
    // 注：Vitest 4 的 CLI --exclude 是追加语义（cliExclude push 进本数组），
    // test:unit 传的 --exclude 'tests/e2e/**' 不会覆盖这里的边界。
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.claude/worktrees/**",
      "**/.playwright-mcp/**", // 本地浏览器预览和桌面验证的临时副本
      "**/src-tauri/target/**",
      "scripts/**/*.test.mjs",
    ],
    globals: true,
    setupFiles: ["src/test/setup.ts"],
    // 一部分用例会真实生成、解析或渲染 PDF；4 workers 并行时在 CI / 低负载
    // 机器上可能合理超过 Vitest 默认 5 秒。15 秒仍能 fail-closed 地拦住挂起，
    // 同时避免把 5.x 秒的有效执行误判为失败。
    testTimeout: 15_000,
  },
});
