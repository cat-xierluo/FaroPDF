/** ISS-DOC-02 同窗多文档的生产构建回归，含 ISS-RDR-04 会话释放与错误恢复。 */
import { createMixedChineseSample } from "./readingSample";
import { existsSync } from "node:fs";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright";
import { beforeAll, describe, expect, test } from "vitest";
import { registerPreviewCleanup } from "./previewCleanup";
import { createLocalStorageAnnotationStorage } from "../../src/modules/annotation/repository";
import { buildAnnotationSidecar, deriveAnnotationSidecarPath } from "../../src/modules/annotation/sidecar";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const FORM_PDF = resolve(PROJECT_ROOT, "tests/fixtures/forms/reference-form.pdf");
const CORRUPT_PDF = resolve(PROJECT_ROOT, "tests/fixtures/reader/corrupt.pdf");
const ENCRYPTED_PDF = resolve(PROJECT_ROOT, "tests/fixtures/reader/encrypted.pdf");
const DIST_DIR = resolve(PROJECT_ROOT, "dist");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
const TOP_FILE_INPUT = 'input[type="file"][aria-label="选择本地 PDF 文件"]';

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
        rejectPort(new Error("无法分配 single-document-session 预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
}

/** 启动本 spec 独占的临时端口，避免误连其他 worktree 的 preview。 */
async function startPreview(): Promise<void> {
  const port = await reserveFreePort();
  previewUrl = `http://127.0.0.1:${port}/`;
  const proc = spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: PROJECT_ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  previewProc = proc;
  for (let i = 0; i < 40; i += 1) {
    if (await isPreviewUp(previewUrl)) return;
    await delay(250);
  }
  throw new Error(`vite preview 未在临时端口 ${port} 就绪`);
}

/** 打开页面并经 Welcome 屏 file input 加载一份 PDF，等到状态栏出现期望页码（失败重试一次）。 */
async function openWithFile(filePath: string, expectStatus: RegExp): Promise<Page> {
  if (!browser) throw new Error("browser 未就绪");
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
  await delay(1200);
  await page.getByTestId("welcome-file-input").setInputFiles(filePath);
  try {
    await waitForStatus(page, expectStatus);
  } catch (error) {
    // 多 worktree 并行 / 机器负载下偶发首开超时：reload 一次再喂（防御性重试，
    // 不改变断言语义；二次失败按真实失败抛出）。
    await page.reload({ waitUntil: "domcontentloaded" });
    await delay(1500);
    await page.getByTestId("welcome-file-input").setInputFiles(filePath);
    await waitForStatus(page, expectStatus, 30_000);
    void error;
  }
  return page;
}

/** 轮询状态栏直到匹配（默认 20s）。 */
async function waitForStatus(page: Page, expectStatus: RegExp, timeoutMs = 20_000): Promise<string> {
  let statusText = "";
  for (let i = 0; i < timeoutMs / 250; i += 1) {
    statusText = (await page.getByTestId("status-bar").innerText().catch(() => "")).trim();
    if (expectStatus.test(statusText)) return statusText;
    await delay(250);
  }
  throw new Error(`状态栏未在 ${timeoutMs}ms 内匹配 ${expectStatus}；实际为 ${JSON.stringify(statusText)}`);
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

/** 轮询直到 testid 元素文本等于 expected（默认 10s）。 */
async function waitForText(page: Page, testId: string, expected: string, timeoutMs = 10_000): Promise<void> {
  let actual = "";
  for (let i = 0; i < timeoutMs / 200; i += 1) {
    actual = (await page.getByTestId(testId).first().innerText().catch(() => "")).trim();
    if (actual === expected) return;
    await delay(200);
  }
  throw new Error(`[data-testid=${testId}] 文本未达到 ${JSON.stringify(expected)}；实际 ${JSON.stringify(actual)}`);
}

interface DomFootprint {
  totalNodes: number;
  canvases: number;
  pdfPages: number;
  textLayers: number;
}

async function measureDomFootprint(page: Page): Promise<DomFootprint> {
  return page.evaluate(() => ({
    totalNodes: document.getElementsByTagName("*").length,
    canvases: document.querySelectorAll("canvas").length,
    pdfPages: document.querySelectorAll(".pdf-page[data-page-number]").length,
    textLayers: document.querySelectorAll(".textLayer").length,
  }));
}

beforeAll(async () => {
  await buildIfNeeded();
  await startPreview();
  browser = await chromium.launch();
}, 180_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

describe("ISS-DOC-02 多文档 DocumentSession 生命周期（production）", () => {
  test("验收 1：文档标签独立于阅读工具栏，可新增但没有拖离和多窗口入口", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      await waitForText(page, "status-bar-file", "reference.pdf");
      const title = page.getByTestId("document-titlebar");
      expect(await title.count()).toBe(1);
      const identity = title.getByTestId("status-bar-file");
      expect(await identity.textContent()).toBe("reference.pdf");
      expect(await identity.locator("xpath=ancestor::button[@role='tab']").count()).toBe(1);
      const opened: string[] = [];
      page.on("filechooser", () => opened.push("picker"));
      await identity.click();
      expect(opened).toEqual([]);
      expect(await title.getByRole("button", { name: "关闭当前 PDF" }).count()).toBe(1);
      const tools = page.getByTestId("app-toolbar");
      expect(await tools.getByTestId("status-bar-file").count()).toBe(0);
      expect(await tools.getByRole("button", { name: "在新标签页打开 PDF" }).count()).toBe(1);
      for (const width of [960, 1041, 1211, 1280, 1512]) {
        await page.setViewportSize({ width, height: 820 });
        const rects = await page.evaluate(() => [
          ".document-strip", ".document-tab", ".toolbar", ".toolbar__section--file",
          ".toolbar__section--navigation", ".toolbar__section--reading", ".review-modes", ".toolbar-search",
        ].map(selector => {
          const el = document.querySelector(selector)!;
          const { left, right, top, bottom, width } = el.getBoundingClientRect();
          return { left, right, top, bottom, width, overflow: el.scrollWidth - el.clientWidth };
        }));
        const [strip, tab, row, file, nav, view, review, search] = rects;
        expect([strip.top, strip.bottom, row.top, row.bottom]).toEqual([0, 40, 40, 80]);
        expect(tab.bottom).toBeLessThanOrEqual(row.top);
        expect(tab.width).toBeGreaterThanOrEqual(240);
        expect(file.width).toBeLessThanOrEqual(32);
        expect(search.width).toBeGreaterThanOrEqual(width <= 1240 ? 100 : 180);
        expect(rects.every(r => r.overflow <= 1 && r.right <= width && r.left >= 0), JSON.stringify({width,rects})).toBe(true);
        expect(file.right <= nav.left && nav.right <= view.left && view.right <= review.left &&
          review.right <= search.left).toBe(true);
      }
      // 假多文档 surface 全部不存在
      expect(await page.locator(".titlebar-tab").count()).toBe(0);
      expect(await page.getByTestId("titlebar-tabs-add").count()).toBe(0);
      expect(await title.getByRole("tablist").count()).toBe(1);
      expect(await title.getByRole("tab", { selected: true }).count()).toBe(1);
      expect(await title.getByRole("button", { name: "新建标签页" }).count()).toBe(1);
      // 新建独立空白标签，不立即触发文件选择。
      await title.getByRole("button", { name: "新建标签页" }).click();
      await page.getByTestId("welcome-dropzone").waitFor();
      expect(opened).toEqual([]);
      expect(await title.getByRole("tab", { name: /新标签页/, selected: true }).count()).toBe(1);
      await title.getByRole("tab", { name: "reference.pdf" }).click();
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      await title.getByRole("button", { name: "关闭 新标签页" }).click();
      // 当前文档只提供一个关闭入口。
      expect(await page.getByRole("button", { name: "关闭当前 PDF" }).count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("验收 2：A→B→A 切换仅前台挂载画布，返回后恢复原页码", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      // A 内导航到第 3 页（键盘 PageDown x2，验证 B 不继承页码）
      await page.locator("body").press("PageDown");
      await page.locator("body").press("PageDown");
      await waitForStatus(page, /页码：\s*3\s*\/\s*5/);
      await waitForText(page, "status-bar-file", "reference.pdf");

      await page.getByRole("searchbox").fill("Purpose");
      await page.getByTestId("search-results-item").first().waitFor();
      // 打开 B，保留 A 的检索与视口

      await page.locator(TOP_FILE_INPUT).setInputFiles(FORM_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*1/);
      await waitForText(page, "status-bar-file", "reference-form.pdf");
      expect(await page.getByRole("searchbox").inputValue()).toBe("");
      // B 的 DOM 属于 B（1 页文档只有自身页面结构，无 A 残留 5 页）
      const footprint = await measureDomFootprint(page);
      expect(footprint.pdfPages).toBe(1);
      await page.getByRole("tab", { name: "reference.pdf", exact: true }).click();
      await waitForStatus(page, /页码：\s*3\s*\/\s*5/);
      expect(await page.getByRole("searchbox").inputValue()).toBe("Purpose");
      await page.getByTestId("search-results-item").first().waitFor();
      await page.getByRole("button", { name: "关闭 reference-form.pdf" }).click();
      expect(await page.getByRole("tab", { selected: true }).textContent()).toContain("reference.pdf");
      // 无错误 / 密码残留
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("旧版 localStorage 批注需确认恢复，删空后重开不复活且保留旧记录", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    const buffer = await readFile(REFERENCE_PDF);
    const name = "legacy-review-fixture.pdf";
    // 使用同一个合成 PDF 的真实 PDF.js fingerprint，而非伪造文档身份。
    const metadata = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
      'import fs from "node:fs";import {getDocument} from "pdfjs-dist/legacy/build/pdf.mjs"; const task=getDocument({data:new Uint8Array(fs.readFileSync(process.argv[1])),useSystemFonts:false,disableFontFace:true,verbosity:0}); const doc=await task.promise; console.log(JSON.stringify({fingerprint:doc.fingerprints[0],pageCount:doc.numPages})); await task.destroy();',
      REFERENCE_PDF], { cwd: PROJECT_ROOT, encoding: "utf8" }).trim()) as { fingerprint: string; pageCount: number };
    const document = { path: name, ...metadata };
    const old = JSON.stringify(buildAnnotationSidecar({ document, annotations: [{
      id: "legacy-synthetic-note", type: "highlight", pageIndex: 0,
      rects: [{x: 80, y: 640, width: 120, height: 15}], color: "#ffd34f",
      quote: "旧格式测试摘录", content: "旧格式保留测试",
      createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z",
    }]}));
    const map = new Map<string, string>();
    const legacy = createLocalStorageAnnotationStorage({ getItem: k => map.get(k) ?? null, setItem: (k,v) => { map.set(k,v); } });
    await legacy.writeText(deriveAnnotationSidecarPath(document), old);
    const entries = [...map];
    await page.addInitScript(records => { for (const [k,v] of records) localStorage.setItem(k,v); }, entries);
    const click = (label: string) => page.getByRole("button",{name:label,exact:true}).click();
    const open = async (recover = false) => {
      await page.getByTestId("welcome-file-input").setInputFiles({name,buffer,mimeType:"application/pdf"});
      if (recover) {
        await page.getByRole("button",{name:"恢复旧版批注",exact:true}).waitFor();
        expect(await page.locator('[data-mark-type="highlight"] rect').count()).toBe(0);
        await click("恢复旧版批注");
      }
      await page.locator('.review-layer[data-ready="true"]').first().waitFor();
      await click("批注汇总");
    };
    try {
      await page.goto(previewUrl);
      await open(true);
      const draft = page.locator(".review-entry");
      await draft.first().waitFor();
      expect(await draft.count()).toBe(1);
      expect(await draft.first().innerText()).toContain("旧格式保留测试");
      await click("删除批注");
      await draft.waitFor({state:"detached"});
      await click("关闭当前 PDF");
      await page.getByTestId("welcome-file-input").waitFor({state:"attached"});
      await open();
      expect(await draft.count()).toBe(0);
      expect(await page.evaluate(k=>localStorage.getItem(k),entries[0][0])).toBe(old);
    } finally { await page.context().close(); }
  }, 90_000);

  test("Ctrl/Cmd 滚轮只缩放阅读画布，纸面定位保持稳定", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      await page.locator(".pdf-page .page-container").first().waitFor();
      const surface = page.locator(".pdf-page .page-container").first();
      // 使用视口中心附近的纸面位置而非窗口外的未挂载页。
      const rect = (await surface.boundingBox())!;
      const x = rect.x + rect.width * .55, y = Math.min(rect.y + rect.height * .40, 650);
      const prior = await page.locator(".zoom-control").innerText();
      await page.mouse.move(x,y);
      await page.keyboard.down("Control");
      try { await page.mouse.wheel(0,-130); } finally { await page.keyboard.up("Control"); }
      await page.waitForFunction(prior=>document.querySelector(".zoom-control")?.textContent?.trim()!==prior.trim(),prior);
      await page.waitForFunction(before=>document.querySelector(".pdf-page .page-container")!.getBoundingClientRect().width>before,rect.width);
      const next = (await surface.boundingBox())!;
      expect(next.width).toBeGreaterThan(rect.width);
      // 如果纸张尚窄于视口，横向受限于居中布局；纵向可保持原点。
      const projectedY = next.y + (y - rect.y) / rect.height * next.height;
      expect(Math.abs(projectedY-y)).toBeLessThan(24);
      const newZoom = await page.locator(".zoom-control").innerText();
      await page.mouse.wheel(0,60);
      expect(await page.locator(".zoom-control").innerText()).toBe(newZoom);
    } finally { await page.context().close(); }
  }, 60_000);

  test("同字节的两份 PDF 各自保存批注、筛选、缩放和撤销历史，重开可恢复", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    const buffer = await createMixedChineseSample();
    const copies = ["甲卷.pdf", "乙卷.pdf"].map(name => ({ name, buffer, mimeType: "application/pdf" }));
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const entries = page.locator(".review-entry");
    const filter = page.locator(".review-summary input[type=search]");
    const ready = async (name: string) => {
      await page.getByRole("tab", { name, selected: true, exact: true }).waitFor();
      await page.locator('.review-layer[data-ready="true"]').first().waitFor();
      await page.locator(".pdf-text-layer span").filter({ hasText: "全文检索目录" }).first().waitFor();
    };
    async function annotate(note: string) {
      const title = page.locator(".pdf-text-layer span").filter({ hasText: "全文检索目录" }).first();
      await title.scrollIntoViewIfNeeded();
      const b = (await title.boundingBox())!;
      await page.mouse.move(b.x + 1, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2, { steps: 12 });
      await page.mouse.up();
      await click("加批注");
      await page.getByLabel("批注内容").fill(note);
      await click("保存批注");
      await page.locator('[data-mark-type="highlight"] rect').first().waitFor();
      await page.keyboard.press("Escape");
      await click("批注");
      await click("批注汇总");
      expect(await entries.innerText()).toContain(note);
    }
    try {
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles(copies);
      await ready("甲卷.pdf");
      await annotate("核对签名");
      await filter.fill("签名");
      await page.locator('select[aria-label="缩放预设"]').selectOption("3");
      expect(await page.locator(".zoom-control").innerText()).toBe("300%");
      await page.keyboard.press("Control+Tab");
      await ready("乙卷.pdf");
      expect(await page.locator("[data-mark-id]").count()).toBe(0);
      expect(await page.locator(".zoom-control").innerText()).not.toBe("300%");
      await annotate("核对日期");
      await page.keyboard.press("Control+Shift+Tab");
      await ready("甲卷.pdf");
      expect(await page.locator(".zoom-control").innerText()).toBe("300%");
      expect(await filter.inputValue()).toBe("签名");
      await filter.fill("");
      expect(await entries.innerText()).toContain("核对签名");
      await click("撤销批注");
      await entries.waitFor({ state: "detached" });
      await page.getByRole("tab", { name: "乙卷.pdf" }).click();
      expect(await entries.innerText()).toContain("核对日期");
      await page.keyboard.press("Meta+w");
      await ready("甲卷.pdf");
      await click("重做批注");
      expect(await entries.innerText()).toContain("核对签名");
      await page.keyboard.press("Meta+w");
      await page.getByTestId("welcome-file-input").setInputFiles(copies);
      for (const [i, note] of ["核对签名", "核对日期"].entries()) {
        if (i) await page.keyboard.press("Control+Tab");
        await ready(copies[i].name);
        await click("批注汇总");
        expect(await entries.innerText()).toContain(note);
        expect(await entries.count()).toBe(1);
      }
    } finally { await page.close(); }
  }, 90_000);

  test.each(["write-failure", "concurrent-write"])("删除最后批注未落盘时保护关闭（%s）", async failure => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const sample = { name: "删除测试.pdf", buffer: await createMixedChineseSample(), mimeType: "application/pdf" };
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    try {
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles(sample);
      await page.locator('.review-layer[data-ready="true"]').first().waitFor();
      const title = page.locator(".pdf-text-layer span").filter({ hasText: "全文检索目录" }).first();
      await title.waitFor();
      await title.scrollIntoViewIfNeeded();
      const box = (await title.boundingBox())!;
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 12 });
      await page.mouse.up();
      await click("加批注");
      await page.getByLabel("批注内容").fill("待删除");
      await click("保存批注");
      await page.locator('[data-mark-type="highlight"] rect').first().waitFor();
      await page.keyboard.press("Escape");
      await click("批注");
      await click("批注汇总");
      const entries = page.locator(".review-entry");
      expect(await entries.count()).toBe(1);
      const stored = await page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.startsWith("faropdf.review.v1."));
        if (!key) throw new Error("无本机批注草稿");
        return { key, value: localStorage.getItem(key)! };
      });
      await page.evaluate(({ failure, stored }) => {
        if (failure === "concurrent-write") {
          localStorage.setItem(stored.key, stored.value + " ");
        } else {
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key: string, value: string) {
            if (key === stored.key) throw new DOMException("测试存储失败", "QuotaExceededError");
            return set.call(this, key, value);
          };
        }
      }, { failure, stored });
      await click("删除批注");
      await entries.waitFor({ state: "detached" });
      await page.getByRole("alert").filter({ hasText: /本机批注未能保存|另一窗口已更新本机批注/ }).waitFor();
      const copy = page.getByRole("button", { name: "另存批注副本", exact: true }).first();
      expect(await copy.isEnabled()).toBe(true);
      const download = page.waitForEvent("download");
      await copy.click();
      const savedFile = await download;
      expect(await savedFile.failure()).toBeNull();
      const filePath = await savedFile.path();
      if (!filePath) throw new Error("未生成批注副本");
      const copyBytes = await readFile(filePath);
      expect(copyBytes.subarray(0, 5).toString()).toBe("%PDF-");
      // 对应浏览器关窗事件，由实际 useReview 注册的保护阻止默认行为。
      await page.waitForFunction(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      await click("关闭当前 PDF");
      const dialog = page.getByRole("dialog", { name: "保护未保存的批注" });
      await dialog.waitFor();
      await click("返回阅读");
      await dialog.waitFor({ state: "hidden" });
      expect(await page.getByRole("tab", { name: sample.name, selected: true }).count()).toBe(1);
      expect(await entries.count()).toBe(0);
      // 放弃须由用户明确选择，草稿仍保有之前已保存的内容。
      await click("关闭当前 PDF");
      await dialog.waitFor();
      await click("放弃本次修改并关闭");
      await page.getByTestId("welcome-file-input").waitFor({ state: "attached" });
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).annotations.length, stored.key)).toBe(1);
      await page.getByTestId("welcome-file-input").setInputFiles({
        name: "删除测试-副本.pdf", buffer: copyBytes, mimeType: "application/pdf",
      });
      await page.locator('.review-layer[data-ready="true"]').first().waitFor();
      await click("批注汇总");
      await page.getByText("0 条", { exact: true }).waitFor();
      expect(await entries.count()).toBe(0);
    } finally { await context.close(); }
  }, 90_000);

  test("验收 2b：A 加密 → 打开 B 不继承密码 challenge", async () => {
    if (!browser) throw new Error("browser 未就绪");
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    try {
      await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
      await delay(1200);
      await page.getByTestId("welcome-file-input").setInputFiles(ENCRYPTED_PDF);
      // A 进入密码 challenge 态
      await waitForCount(page, "reader-error-password-input", 1, 20_000);

      // 打开 B 后 A 的密码状态仍保留，不能占用 B 的正文。
      await page.locator(TOP_FILE_INPUT).setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      expect(await page.getByTestId("reader-error-password-input").count()).toBe(0);
      await page.getByRole("tab", { name: /encrypted.pdf/ }).click();
      await waitForCount(page, "reader-error-password-input", 1);
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("验收 3：打开 B 失败 → 可恢复错误态，不出现半个 A + 半个 B", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      // A 就绪后有画布
      expect((await measureDomFootprint(page)).canvases).toBeGreaterThan(0);

      // B = corrupt.pdf → 归一化错误态
      await page.locator(TOP_FILE_INPUT).setInputFiles(CORRUPT_PDF);
      await waitForCount(page, "reader-error-screen", 1, 20_000);

      // 「不得半个 A + 半个 B」：错误态下 A 的页面画布已全部释放
      const footprint = await measureDomFootprint(page);
      expect(footprint.canvases).toBe(0);
      expect(footprint.pdfPages).toBe(0);
      // 错误态保留明确文件身份，可关闭回 Welcome。
      await waitForText(page, "status-bar-file", "corrupt.pdf");

      // 可恢复：错误屏重开入口 → 重新打开 A 成功
      await page.getByTestId("reader-error-file-input").setInputFiles(REFERENCE_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*5/);
      expect(await page.getByTestId("reader-error-screen").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("验收 4：关闭当前文档 → 释放回 Welcome（无画布 / 无标题条）", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      // 回 Welcome：dropzone 出现、文件身份复位、画布全部释放
      await waitForCount(page, "welcome-dropzone", 1);
      await waitForText(page, "status-bar-file", "未打开文档");
      // Welcome 与 PDF.js 异步清理属不同阶段；最终必须释放所有画布。
      await page.waitForFunction(() => document.querySelectorAll("canvas").length === 0, undefined, { timeout: 5000 });
      const footprint = await measureDomFootprint(page);
      expect(footprint.canvases).toBe(0);
      expect(footprint.pdfPages).toBe(0);
      // 关闭后仍可再次打开（会话可复用）
      await page.getByTestId("welcome-file-input").setInputFiles(FORM_PDF);
      await waitForStatus(page, /页码：\s*1\s*\/\s*1/);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  test("验收 4b：重复 20 次打开并关闭原标签无 DOM/canvas 单调增长", async () => {
    const page = await openWithFile(REFERENCE_PDF, /页码：\s*1\s*\/\s*5/);
    try {
      const topInput = page.locator(TOP_FILE_INPUT);
      let earlyFootprint: DomFootprint | null = null;
      const samples: Array<{ iteration: number; footprint: DomFootprint }> = [];

      for (let iteration = 1; iteration <= 20; iteration += 1) {
        // 偶数次开 B（1 页），奇数次开 A（5 页）；测量统一在 B 就绪后做同构对比
        const next = iteration % 2 === 0 ? FORM_PDF : REFERENCE_PDF;
        await topInput.setInputFiles(next);
        await page.locator('.document-tab:not(.is-active) .document-tab__close').click();
        expect(await page.locator(".document-tab").count()).toBe(1);
        await waitForStatus(page, iteration % 2 === 0 ? /页码：\s*1\s*\/\s*1/ : /页码：\s*1\s*\/\s*5/);
        if (iteration % 2 === 0) {
          await delay(400); // 等异步收尾（text layer / outline / viewport registry）
          const footprint = await measureDomFootprint(page);
          samples.push({ iteration, footprint });
          if (iteration === 2) earlyFootprint = footprint;
        }
      }
      if (!earlyFootprint) throw new Error("earlyFootprint 缺失");
      const finalFootprint = samples[samples.length - 1]!.footprint;

      // 每次运行只更新本地取证目录，保留仓库里的历史样本。
      const output = resolve(PROJECT_ROOT, ".playwright-mcp");
      await mkdir(output, { recursive: true });
      await writeFile(resolve(output, "leak-20x-samples.json"), `${JSON.stringify(samples, null, 2)}\n`);

      // 断言：canvas / pdf-page / textLayer 数量与第 2 次完全一致（无单调增长）；
      // 总节点数允许小幅抖动（React 内部节点 / 异步探测文案），不得持续增长。
      expect(finalFootprint.canvases).toBe(earlyFootprint.canvases);
      expect(finalFootprint.pdfPages).toBe(earlyFootprint.pdfPages);
      expect(finalFootprint.textLayers).toBe(earlyFootprint.textLayers);
      const nodeGrowth = finalFootprint.totalNodes - earlyFootprint.totalNodes;
      expect(
        Math.abs(nodeGrowth),
        `总节点数抖动过大：early=${earlyFootprint.totalNodes} final=${finalFootprint.totalNodes}`,
      ).toBeLessThanOrEqual(Math.max(30, earlyFootprint.totalNodes * 0.05));
    } finally {
      await page.context().close();
    }
  }, 240_000);
});
