/**
 * ISS-RDR-05 验收 spec：统一打开链路 / loading 反馈 / 最近文件 / 设置持久化（production preview）。
 *
 * 覆盖任务卡四验收在浏览器可达的部分（dist 构建 + vite preview + Chromium）：
 *   1. 多入口打开同一 PDF 得到相同 document 身份与错误归一化
 *      （toolbar input / welcome input / error-retry；native-menu 与 tauri-file-drop
 *      依赖 Tauri 运行时，浏览器不可达——收敛性由 openDocumentCoordinator.test.tsx
 *      stub 验证，实机留 etv / PM，见 RESULT.md 的 NOT_VERIFIED 披露）；
 *   2. 大文件 loading 屏（文件名 / 阶段 / 取消 / 打开入口），最后一份取消回 Welcome；
 *      加载期间另开文档，保留旧标签并将焦点移到新标签；
 *   3. 点击最近文件真实发起打开；失效路径显示可恢复错误且可移除（错误屏入口 + 缩略图角标 ×）；
 *   4. theme / defaultZoom / resumeLastPage 经 SettingsService 重启持久化
 *      （浏览器降级后端 localStorage `faropdf:app-settings`，reload 前后对照）。
 *
 * 大文件 fixture：测试运行时用 pdf-lib 生成 1200 页 A4（os.tmpdir，不入仓），
 * 在页面内捕捉解析期间的加载状态，无需 CPU 节流。
 *
 * 端口：只监听 127.0.0.1，由系统分配临时端口。
 */
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";
import { buildContinuousFixture } from "../fixtures/reader/generate-continuous.mjs";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const CORRUPT_PDF = resolve(PROJECT_ROOT, "tests/fixtures/reader/corrupt.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");

const TOP_FILE_INPUT = 'input[type="file"][aria-label="选择本地 PDF 文件"]';

/** 大文件 loading fixture：1200 页（运行时生成，临时目录，不入仓）。 */
const BIG_PDF_PAGE_COUNT = 1200;
let BIG_PDF = "";

let previewProc: ChildProcess | null = null;
let browser: Browser | null = null;
let previewUrl = "";

async function isPreviewUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function buildIfNeeded(): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    if (existsSync(DIST_DIR)) {
      resolveBuild();
      return;
    }
    const build = spawn(VITE_BIN, ["build", "--config", "config/vite.config.ts"], {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "inherit", "inherit"],
    });
    build.on("exit", (code) => {
      if (code === 0) resolveBuild();
      else rejectBuild(new Error(`vite build 退出码 ${code}`));
    });
    build.on("error", rejectBuild);
  });
}

function reserveFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        rejectPort(new Error("无法分配 open-pipeline 预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
}

async function startPreview(): Promise<void> {
  const port = await reserveFreePort();
  previewUrl = `http://127.0.0.1:${port}/`;
  previewProc = spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: PROJECT_ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  for (let i = 0; i < 40; i += 1) {
    if (await isPreviewUp(previewUrl)) return;
    await delay(250);
  }
  throw new Error(`vite preview 未在临时端口 ${port} 就绪`);
}

/** 轮询状态栏直到匹配（默认 20s）。 */
async function waitForStatus(page: Page, expectStatus: RegExp, timeoutMs = 20_000): Promise<string> {
  let statusText = "";
  for (let i = 0; i < timeoutMs / 250; i += 1) {
    statusText = (await page.getByTestId("status-bar").innerText().catch(() => "")).trim();
    if (expectStatus.test(statusText)) return statusText;
    await delay(250);
  }
  // 失败诊断：当前停在哪个屏（loading 文件名 / 错误文案 / Welcome）。
  const loadingName = (await page.getByTestId("reader-loading-file-name").innerText().catch(() => "")).trim();
  const errorMessage = (await page.getByTestId("reader-error-message").innerText().catch(() => "")).trim();
  const screens = {
    loading: await page.getByTestId("reader-loading-screen").count(),
    error: await page.getByTestId("reader-error-screen").count(),
    welcome: await page.getByTestId("welcome-dropzone").count(),
    loadingName,
    errorMessage,
  };
  throw new Error(
    `状态栏未在 ${timeoutMs}ms 内匹配 ${expectStatus}；实际为 ${JSON.stringify(statusText)}；屏幕=${JSON.stringify(screens)}`,
  );
}

/** 轮询直到 testid 元素数量等于 expected（默认 10s）。 */
async function waitForCount(page: Page, testId: string, expected: number, timeoutMs = 10_000): Promise<void> {
  for (let i = 0; i < timeoutMs / 200; i += 1) {
    if ((await page.getByTestId(testId).count()) === expected) return;
    await delay(200);
  }
  const actual = await page.getByTestId(testId).count();
  throw new Error(`[data-testid=${testId}] 数量未达到 ${expected}；实际 ${actual}`);
}

/** 轮询直到 testid 元素文本包含 fragment（默认 10s）。 */
async function waitForTextIncludes(page: Page, testId: string, fragment: string, timeoutMs = 10_000): Promise<void> {
  let actual = "";
  for (let i = 0; i < timeoutMs / 200; i += 1) {
    actual = (await page.getByTestId(testId).first().innerText().catch(() => "")).trim();
    if (actual.includes(fragment)) return;
    await delay(200);
  }
  throw new Error(`[data-testid=${testId}] 文本未包含 ${JSON.stringify(fragment)}；实际 ${JSON.stringify(actual)}`);
}

async function newPage(): Promise<Page> {
  if (!browser) throw new Error("browser 未就绪");
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
  await delay(1000);
  return page;
}

/** 种子持久化设置（浏览器后端 localStorage；等价于「上一次会话写入的 settings.json」）。 */
async function seedSettings(page: Page, settings: Record<string, unknown>): Promise<void> {
  await page.evaluate((payload) => {
    window.localStorage.setItem("faropdf:app-settings", JSON.stringify(payload));
  }, settings);
  await page.reload({ waitUntil: "domcontentloaded" });
  await delay(1000);
}

beforeAll(async () => {
  // 大文件 fixture 先生成（pdf-lib 1200 页，确定性输出）
  const tmpDir = await mkdtemp(resolve(tmpdir(), "faropdf-rdr05-"));
  BIG_PDF = resolve(tmpDir, "rdr05-big.pdf");
  const bytes = await buildContinuousFixture(BIG_PDF_PAGE_COUNT);
  await writeFile(BIG_PDF, bytes);

  await buildIfNeeded();
  await startPreview();
  browser = await chromium.launch();
}, 240_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

describe("ISS-RDR-05 统一打开链路（production）", () => {
  test("验收 1：toolbar / welcome / error-retry 打开同一 PDF 得到相同身份与错误归一化", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
          const root = document.documentElement;
          root.dataset.pdfReads = String(Number(root.dataset.pdfReads ?? 0) + 1);
          return read.call(this);
        };
      });
      // 入口 A：toolbar file input
      await page.locator(TOP_FILE_INPUT).setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      await waitForTextIncludes(page, "status-bar-file", "reference.pdf");
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      const toolbarIdentity = (await page.getByTestId("status-bar-file").innerText()).trim();

      // 入口 B：关闭后经 Welcome 屏 file input
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      const welcomeIdentity = (await page.getByTestId("status-bar-file").innerText()).trim();

      // 入口 C：损坏 PDF → 归一化错误态 → error-retry 重开同一文件
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.getByTestId("welcome-file-input").setInputFiles(CORRUPT_PDF);
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      await waitForTextIncludes(page, "reader-error-message", "损坏");
      await waitForTextIncludes(page, "status-bar-file", "corrupt.pdf");

      await page.getByTestId("reader-error-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      const retryIdentity = (await page.getByTestId("status-bar-file").innerText()).trim();

      // 三个入口得到相同 document 身份（单 DocumentSession，无残留）
      expect(toolbarIdentity).toBe("reference.pdf");
      expect(welcomeIdentity).toBe(toolbarIdentity);
      expect(retryIdentity).toBe(toolbarIdentity);
      expect(await page.getByTestId("status-bar-file").count()).toBe(1);
      // 3 次正常打开 + 1 次损坏 PDF，每次只读取一次完整文件。
      expect(await page.evaluate(() => document.documentElement.dataset.pdfReads)).toBe("4");
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("验收 2：大文件 loading 屏显示文件名/阶段/取消，取消回 Welcome（非错误态）", async () => {
    const page = await newPage();
    try {
      // 多次跨进程读取 DOM 后，1200 页也可能已经加载完成。在首个能操作的解析帧内
      // 取证并点击，仍由真实 PDF.js Worker 解析，另一个受控读取用例覆盖指针点击。
      const [snapshot] = await Promise.all([
        page.waitForFunction(() => {
          const screen = document.querySelector('[data-testid="reader-loading-screen"]');
          const stage = screen?.querySelector('[data-testid="reader-loading-stage"]')?.textContent;
          const cancel = screen?.querySelector<HTMLButtonElement>('[data-testid="reader-loading-cancel"]');
          if (!screen || !stage?.includes("解析") || !cancel || cancel.disabled) return false;
          const rect = cancel.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          if (!rect.width || !rect.height || !cancel.contains(hit)) return false;
          const state = {
            name: screen.querySelector('[data-testid="reader-loading-file-name"]')?.textContent,
            stage,
            cancelCount: screen.querySelectorAll('[data-testid="reader-loading-cancel"]').length,
            replaceCount: screen.querySelectorAll('[data-testid="reader-loading-replace"]:enabled').length,
            welcomeCount: document.querySelectorAll('[data-testid="welcome-dropzone"]').length,
          };
          cancel.click();
          return state;
        }, undefined, { timeout: 8_000 }),
        page.getByTestId("welcome-file-input").setInputFiles(BIG_PDF),
      ]);
      expect(await snapshot.jsonValue()).toEqual({
        name: "rdr05-big.pdf", stage: expect.stringContaining("解析"),
        cancelCount: 1, replaceCount: 1, welcomeCount: 0,
      });
      await snapshot.dispose();
      await waitForCount(page, "welcome-dropzone", 1, 45_000);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 180_000);

  test("验收 2b：加载期间另开文档，旧标签保留，新文件正常显示", async () => {
    const page = await newPage();
    try {
      await page.getByTestId("welcome-file-input").setInputFiles(BIG_PDF);
      await waitForCount(page, "reader-loading-screen", 1, 8_000);

      // 后台继续加载大文件，前台状态只属于新文件。
      await page.locator(TOP_FILE_INPUT).setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/, 45_000);
      await waitForTextIncludes(page, "status-bar-file", "reference.pdf");
      expect(await page.getByRole("tab").count()).toBe(2);
      expect(await page.getByRole("tab", { selected: true }).textContent()).toBe("reference.pdf");
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 180_000);

  test("最近文件仍在读盘时取消或替换，迟到的 IPC 不得重开文件或遮住新文档", async () => {
    const page = await newPage();
    try {
      const path = "/fixtures/slow.pdf";
      await seedSettings(page, {
        recentFiles: [{ path, name: "slow.pdf", lastOpenedAt: "2026-08-29T10:00:00.000Z" }],
      });
      await waitForCount(page, "welcome-recent-tile", 1);
      // 只替换原生字节传输。React、协调器、PDF.js 及 UI 全部走构建产物。
      await page.evaluate(({ path, bytes }) => {
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            invoke: (cmd: string) => {
              if (cmd !== "read_pdf_file_from_path") throw new Error(cmd);
              return new Promise((resolve, reject) => {
                window.addEventListener("fixture-read", (event) => {
                  event.preventDefault();
                  if ((event as CustomEvent<boolean>).detail) resolve({ path, name: "slow.pdf", bytes });
                  else reject(new Error("读取失败"));
                }, { once: true });
              });
            },
          },
        });
      }, { path, bytes: [...await readFile(REFERENCE_PDF)] });
      const settle = (success: boolean) => page.evaluate(async (ok) => {
        const pending = !window.dispatchEvent(new CustomEvent("fixture-read", { detail: ok, cancelable: true }));
        if (!pending) throw new Error("未发起预期的文件读取请求");
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, success);
      await page.getByTestId("welcome-recent-tile").click();
      await page.getByTestId("reader-loading-cancel").click();
      await waitForCount(page, "welcome-dropzone", 1);
      await settle(true);
      expect(await page.getByTestId("welcome-dropzone").count()).toBe(1);
      expect(await page.getByTestId("reader-loading-screen").count()).toBe(0);

      await page.getByTestId("welcome-recent-tile").click();
      await page.getByTestId("reader-loading-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      await settle(false);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.getByTestId("status-bar-file").innerText()).toContain("reference.pdf");
      await page.getByTestId("toolbar-search-input").fill("MUTUAL");
      await waitForCount(page, "search-results-item", 1);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("两份文件加载中分别取消，第二份关闭回到第一份，迟到结果不会重开", async () => {
    const page = await newPage();
    try {
      // 使用真正的文件读取，只控制两份字节交回应用的时机。
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        const ready: Array<() => void> = [];
        File.prototype.arrayBuffer = async function () {
          const bytes = await read.call(this);
          await new Promise<void>((resolve) => {
            ready.push(resolve);
            document.documentElement.dataset.pendingReads = String(ready.length);
          });
          return bytes;
        };
        window.addEventListener("release-test-reads", () => {
          File.prototype.arrayBuffer = read;
          ready.reverse().forEach((release) => release());
        }, { once: true });
      });
      const buffer = await readFile(REFERENCE_PDF);
      await page.getByTestId("welcome-file-input").setInputFiles({ name: "first.pdf", mimeType: "application/pdf", buffer });
      await page.waitForFunction(() => document.documentElement.dataset.pendingReads === "1");
      await waitForTextIncludes(page, "reader-loading-file-name", "first.pdf");
      const cancel = page.getByTestId("reader-loading-cancel");
      expect(await cancel.isEnabled()).toBe(true);
      await page.getByTestId("reader-loading-file-input").setInputFiles({ name: "second.pdf", mimeType: "application/pdf", buffer });
      await page.waitForFunction(() => document.documentElement.dataset.pendingReads === "2");
      await waitForTextIncludes(page, "reader-loading-file-name", "second.pdf");
      expect(await cancel.isEnabled()).toBe(true);
      expect(await page.getByRole("tab").count()).toBe(2);
      await cancel.click();
      await waitForTextIncludes(page, "reader-loading-file-name", "first.pdf");
      expect(await page.getByRole("tab").count()).toBe(1);
      expect(await page.getByRole("tab", { selected: true }).textContent()).toContain("first.pdf");
      await cancel.click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.evaluate(async () => {
        window.dispatchEvent(new Event("release-test-reads"));
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      expect(await page.getByTestId("welcome-dropzone").count()).toBe(1);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
      expect(await page.locator(".pdf-page").count()).toBe(0);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      expect(await page.getByTestId("status-bar-file").innerText()).toBe("reference.pdf");
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("验收 3：点击最近文件真实发起打开；失效路径可恢复错误且可移除", async () => {
    const page = await newPage();
    try {
      // 种子两条最近记录（路径在浏览器运行时不可读 → 走失效路径）
      await seedSettings(page, {
        recentFiles: [
          { path: "/moved/gone.pdf", name: "gone.pdf", lastOpenedAt: "2026-08-29T10:00:00.000Z" },
          { path: "/case/kept.pdf", name: "kept.pdf", lastOpenedAt: "2026-08-29T09:00:00.000Z", lastPage: 2 },
        ],
      });

      // hydrate：Welcome 显示种子的最近文件（持久化 → 运行时）
      await waitForCount(page, "welcome-recent-tile", 2);

      // 点击最近缩略图：真实发起打开（浏览器无 Tauri 读取通道 → 归一化可恢复错误）
      await page.locator('[data-testid="welcome-recent-tile"][data-recent-path="/moved/gone.pdf"]').click();
      await waitForCount(page, "reader-error-screen", 1, 20_000);
      // 可恢复：保留「重新选择文件」入口；且提供「从最近文件移除」
      expect(await page.getByTestId("reader-error-retry").count()).toBe(1);
      expect(await page.getByTestId("reader-error-remove-recent").count()).toBe(1);

      // 移除失效条目 → 回 Welcome，只剩 kept.pdf
      await page.getByTestId("reader-error-remove-recent").click();
      await waitForCount(page, "welcome-dropzone", 1, 10_000);
      await waitForCount(page, "welcome-recent-tile", 1);
      expect(await page.locator('[data-testid="welcome-recent-tile"][data-recent-path="/case/kept.pdf"]').count()).toBe(1);

      // 移除同步落盘（localStorage recentFiles 只剩 1 条）
      const persisted = await page.evaluate(() => window.localStorage.getItem("faropdf:app-settings"));
      expect(persisted).toContain("/case/kept.pdf");
      expect(persisted).not.toContain("/moved/gone.pdf");

      // 缩略图角标 × 也能直接移除（不必先撞一次打开失败）
      expect(await page.getByTestId("welcome-recent-remove").count()).toBe(1);
      await page.getByTestId("welcome-recent-remove").click();
      await waitForCount(page, "welcome-recent-tile", 0);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("验收 4：theme / defaultZoom 经 SettingsService 持久化，reload 后保留", async () => {
    const page = await newPage();
    try {
      // 初始：默认浅色
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");

      // 打开设置 → 常规 → 深色
      await page.locator('button[aria-label="设置"]').first().click();
      await waitForCount(page, "settings-overlay", 1);
      await page.selectOption("#theme-preference", "dark");
      for (let i = 0; i < 50; i += 1) {
        const theme = await page.evaluate(() => document.documentElement.dataset.theme);
        if (theme === "dark") break;
        await delay(100);
      }
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

      // 阅读 section → 默认缩放 2
      await page.getByRole("tab", { name: "阅读" }).click();
      await page.locator("#default-zoom").waitFor({ state: "visible", timeout: 10_000 });
      await page.locator("#default-zoom").fill("2");

      // 持久化落盘（localStorage 浏览器后端；锚点 = production reload spec 同一 key）
      let persisted = "";
      for (let i = 0; i < 50; i += 1) {
        persisted = (await page.evaluate(() => window.localStorage.getItem("faropdf:app-settings"))) ?? "";
        if (persisted.includes('"dark"') && persisted.includes('"defaultZoom":2')) break;
        await delay(100);
      }
      expect(persisted).toContain('"themePreference":"dark"');
      expect(persisted).toContain('"defaultZoom":2');

      // 关闭面板 → reload（重启）→ hydrate：主题与默认缩放真实保留
      await page.locator('button[aria-label="关闭设置"]').click();
      await page.reload({ waitUntil: "domcontentloaded" });
      await delay(1200);
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

      // 重开后新文档应用持久化的 defaultZoom=2（状态栏 200%）
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /缩放：\s*200%/);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("默认倍率越界不会改变新文档显示，移除最近记录后重载仍生效", async () => {
    const page = await newPage();
    try {
      await seedSettings(page, {
        defaultZoom: 85,
        recentFiles: [{ path: "/fixture/old.pdf", name: "old.pdf", lastOpenedAt: "2026-08-29T10:00:00.000Z" }],
      });
      await waitForCount(page, "welcome-recent-remove", 1);
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("tab", { name: "阅读", exact: true }).click();
      const zoom = page.locator("#default-zoom");
      expect(await zoom.inputValue()).toBe("1");
      await zoom.fill("");
      await zoom.pressSequentially("0.85");
      await zoom.blur();
      expect(await zoom.inputValue()).toBe("0.85");
      await zoom.fill("85");
      expect(await zoom.getAttribute("aria-invalid")).toBe("true");
      expect(await page.locator("#default-zoom-hint").innerText()).toContain("85%");
      await page.getByRole("tab", { name: "常规", exact: true }).click();
      await page.getByRole("tab", { name: "阅读", exact: true }).click();
      expect(await zoom.inputValue()).toBe("0.85");
      await zoom.fill("");
      await page.getByRole("button", { name: "关闭设置", exact: true }).click();
      await page.getByTestId("welcome-recent-remove").click();
      await waitForCount(page, "welcome-recent-tile", 0);
      await page.waitForFunction(() => {
        const saved = JSON.parse(localStorage.getItem("faropdf:app-settings") || "{}");
        return saved.defaultZoom === 0.85 && saved.recentFiles?.length === 0;
      });
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /缩放：\s*85%/);
      await page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(".pdf-page canvas");
        return canvas && Math.abs(canvas.width / devicePixelRatio - 506) <= 1;
      });
      expect(await page.locator(".zoom-control").innerText()).toBe("85%");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("welcome-dropzone").waitFor();
      expect(await page.getByTestId("status-bar").innerText()).not.toContain("缩放");
      expect(await page.getByTestId("welcome-recent-tile").count()).toBe(0);
      // 用另一份从未打开过的 PDF 检查读回的默认倍率，排除之前的文档会话影响。
      await page.getByTestId("welcome-file-input").setInputFiles(resolve(PROJECT_ROOT, "tests/fixtures/forms/reference-form.pdf"));
      await waitForStatus(page, /缩放：\s*85%/);
      await page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(".pdf-page canvas");
        return !!canvas && Math.abs(canvas.width / devicePixelRatio - 506) <= 1;
      });
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("验收 4b：resumeLastPage 开关真实生效（true 恢复 / false 不恢复）", async () => {
    const page = await newPage();
    try {
      // 默认 true：打开 → 翻到第 3 页 → 关闭 → 重开恢复第 3 页
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      await page.locator("body").press("PageDown");
      await page.locator("body").press("PageDown");
      await waitForStatus(page, /页码：\s*3\s*\/\s*5/);
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*3\s*\/\s*5/);

      // 关掉「回到上次阅读位置」→ 关闭 → 重开不恢复（第 1 页）
      await page.locator('button[aria-label="设置"]').first().click();
      await waitForCount(page, "settings-overlay", 1);
      await page.locator("#resume-last-page").uncheck();
      let persisted = "";
      for (let i = 0; i < 50; i += 1) {
        persisted = (await page.evaluate(() => window.localStorage.getItem("faropdf:app-settings"))) ?? "";
        if (persisted.includes('"resumeLastPage":false')) break;
        await delay(100);
      }
      expect(persisted).toContain('"resumeLastPage":false');
      await page.locator('button[aria-label="关闭设置"]').click();

      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForCount(page, "welcome-dropzone", 1);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);

      // 重启后开关也保留（hydrate 后仍为 false）
      await page.reload({ waitUntil: "domcontentloaded" });
      await delay(1200);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
    } finally {
      await page.context().close();
    }
  }, 180_000);
});
