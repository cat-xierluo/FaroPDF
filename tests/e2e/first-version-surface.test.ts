/**
 * ISS-CORE-01 验收弹药 · 第一版 surface 门禁（e2e）。
 *
 * 与 scripts/verify-frozen-surface.mjs（bundle eager 门禁，对应验收条目
 * 「被冻结模块不在首屏 bundle 中 eager 执行」）配对，本文件覆盖：
 *
 *   - 「第一版 UI 中不存在可点击但无结果的入口」
 *     —— Toolbar / 工具启动器 / UtilityPanel / 模式 workspace / PageOrganizer 等
 *        可见 DOM 节点中，冻结条目（A 批注 / 页面管理 / OCR / 填写签名 /
 *        T 编辑 / 签名 / 水印 / Bates / 压缩 / 密码 / Tab 切换 / 新建 Tab /
 *        detach）必须直接缺省，不能以禁用占位的方式进入第一版界面。
 *
 * 默认链行为（pnpm run test:e2e 默认）：
 *   - describe.bundleCheck —— 默认必跑；冻结模块进入首屏 eager chunk 直接失败。
 *   - describe.surfaceGate —— 默认必跑；只有显式 FAROPDF_SURFACE_GATE=0 才跳过。
 *
 * 验收条目对应（CORE-01 卡片）：
 *   卡片条目 1：被冻结模块不在首屏 bundle 中 eager 执行 —— describe.bundleCheck
 *              + scripts/verify-frozen-surface.mjs
 *   卡片条目 2：第一版 UI 中不存在可点击但无结果的入口 —— describe.surfaceGate
 *   DEC-203 冻结面（多 Tab / 新建 Tab / 拖离窗口 / 批注 / 页面管理 / OCR / 表单
 *   / 内容编辑 / 签名 / 水印 / Bates / 压缩 / 密码写入 / 高级导出）—— 两者覆盖：
 *   - 多 Tab / 新建 Tab / 拖离窗口：surfaceGate.tabBar / .newTab / .detach 断言
 *     （对应 ISS-RDR-04 已隐藏，复验）。
 *   - 其余冻结条目：surfaceGate.toolbarAnnotations / .toolbarPages / .toolbarOcr
 *     / .toolbarForms / .toolbarEdit / .toolbarSignAndWatermark 等断言。
 */
import { execFile } from "node:child_process";
import { access, constants, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { degrees, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { createMixedChineseSample, createReadingSample } from "./readingSample";
import { exerciseBoard, exerciseReview, exerciseThinStroke, exerciseVolatile, exercisePropertyLayout } from "./reviewInteractions";
import { registerPreviewCleanup } from "./previewCleanup";
import { sourceKey } from "../../src/modules/reader/tabIdentity";
import { chromium, type Browser } from "playwright";

const PROJECT_ROOT = process.cwd();
const REFERENCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const VERIFY_SCRIPT = resolve(PROJECT_ROOT, "scripts/verify-frozen-surface.mjs");
const VITE_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/vite");
let previewPort = 0;
let previewUrl = "";

const RUN_SURFACE_GATE = process.env.FAROPDF_SURFACE_GATE !== "0";

async function distReady(): Promise<boolean> {
  try {
    await access(resolve(PROJECT_ROOT, "dist/index.html"), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * describe.bundleCheck —— 默认链必跑、必绿。
 *
 * spawn 现有 verify 脚本拿 stdout 透传；exit 非 0 直接让 vitest 变红。
 */
describe("CORE-01 bundle eager check · scripts/verify-frozen-surface.mjs", () => {
  test(
    "exit 0 + 输出模块→chunk 映射",
    { timeout: 60_000 },
    async () => {
      if (!(await distReady())) {
        await buildIfNeeded();
      }
      await new Promise<void>((resolveDone, rejectDone) => {
        execFile(
          process.execPath,
          [VERIFY_SCRIPT],
          { cwd: PROJECT_ROOT, env: { ...process.env } },
          (err, stdout, stderr) => {
            const combined = `${stdout ?? ""}${stderr ?? ""}`;
            // 透传 verify 脚本输出（证据链）
            console.log(combined);
            if (err && err.code !== 0) {
              rejectDone(err);
              return;
            }
            resolveDone();
          },
        );
      });
    },
  );
});

// ============================================================
// surfaceGate — production preview + chromium 真实 UI 断言
// ============================================================

let previewProc: ChildProcess | null = null;
let browser: Browser | null = null;

async function isPreviewUp(): Promise<boolean> {
  try {
    const res = await fetch(previewUrl, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}
async function waitForPreview(timeoutMs = 60_000): Promise<void> {
  for (let i = 0; i < timeoutMs / 500; i += 1) {
    if (await isPreviewUp()) return;
    await delay(500);
  }
  throw new Error(`vite preview 未在 ${timeoutMs}ms 内就绪：${previewUrl}`);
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
        rejectPort(new Error("无法分配预览端口"));
        return;
      }
      const port = address.port;
      server.close((error) => error ? rejectPort(error) : resolvePort(port));
    });
  });
}
function buildIfNeeded(): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    const child = spawn(VITE_BIN, ["build", "--config", "config/vite.config.ts"], {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("exit", (code) => {
      if (code === 0) resolveBuild();
      else rejectBuild(new Error(`vite build 退出码 ${code}`));
    });
    child.on("error", rejectBuild);
  });
}
function spawnPreview(): ChildProcess {
  return spawn(
    VITE_BIN,
    ["preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
    { cwd: PROJECT_ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
}

beforeAll(async () => {
  if (!RUN_SURFACE_GATE) return;
  previewPort = await reserveFreePort();
  previewUrl = `http://127.0.0.1:${previewPort}/`;
  const ready = await distReady();
  if (!ready) {
    await buildIfNeeded();
  }
  previewProc = spawnPreview();
  await waitForPreview();
  browser = await chromium.launch();
}, 240_000);

registerPreviewCleanup(() => ({ browser, previewProc }));

describe.skipIf(!RUN_SURFACE_GATE)(
  "CORE-01 surface gate · production preview · 冻结入口完全缺省",
  () => {
    test("Welcome 屏 Toolbar 无冻结活入口（A 批注 / 页面管理 / OCR / 填写签名 / T 编辑 / 工具启动器高级）", async () => {
      if (!browser) throw new Error("browser 未就绪");
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await delay(1500);
        const sections = await page.locator('[data-testid="app-toolbar"] [data-section]').evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-section")),
        );
        expect(sections).toEqual(["file", "navigation", "reading", "search", "application"]);
        const toolbar = page.getByTestId("app-toolbar");
        expect(await toolbar.locator("[data-section]:visible").evaluateAll(nodes =>
          nodes.map(node => node.getAttribute("data-section")),
        )).toEqual(["file", "application"]);
        expect(await toolbar.locator(".zoom-control").isVisible()).toBe(false);
        for (const name of ["A 批注", "页面管理", "扫描和文本识别", "填写和签名", "T 编辑", "导出", "工具"]) {
          expect(await page.getByRole("button", { name }).count(), `冻结项「${name}」不应出现`).toBe(0);
        }
      } finally {
        await context.close();
      }
    }, 60_000);

    test("顶部文件选择 input 存在；无 Tab 切换 / 新建 Tab / detach 入口（ISS-RDR-04 复验）", async () => {
      if (!browser) throw new Error("browser 未就绪");
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await delay(1500);
        // 顶部 file input 必须存在（RDR-05 统一打开入口）
        const topInput = page.locator('input[type="file"][aria-label="选择本地 PDF 文件"]');
        expect(await topInput.count()).toBeGreaterThan(0);

        // Tab 切换 / 新建 Tab / detach 必须不出现（ISS-RDR-04 复验）
        // TitlebarTabs 已冻结不挂载，data-testid="titlebar-tabs" 不应存在。
        const titlebarTabs = page.getByTestId("titlebar-tabs");
        expect(await titlebarTabs.count()).toBe(0);
        // 新建 Tab / detach 等 button 不应出现
        for (const name of ["新建标签", "新建 Tab", "detach", "拖离窗口", "新窗口"]) {
          const c = await page.getByRole("button", { name }).count();
          expect(c, `冻结项「${name}」不应作为可见 button 出现`).toBe(0);
        }
      } finally {
        await context.close();
      }
    }, 60_000);

    test("高级交付入口在第一版 DOM 中完全缺省", async () => {
      if (!browser) throw new Error("browser 未就绪");
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await delay(1500);
        for (const adv of ["文字水印", "图片水印", "Bates 编号", "压缩", "设置密码", "移除密码", "添加页码", "页眉页脚", "签名"] as const) {
          expect(await page.getByRole("button", { name: adv }).count(), `冻结项「${adv}」不应出现`).toBe(0);
        }
      } finally {
        await context.close();
      }
    }, 60_000);

    test("左右面板通过 grid 挤压阅读区，关闭后宽度原样恢复", async () => {
      if (!browser) throw new Error("browser 未就绪");
      const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
      const page = await context.newPage();
      try {
        await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
        await page.getByTestId("status-bar-file").filter({ hasText: "reference.pdf" }).waitFor({ state: "visible" });

        const main = page.locator(".reading-workspace__main");
        const initial = await main.boundingBox();
        expect(initial).not.toBeNull();

        await page.getByRole("button", { name: "缩略图与大纲" }).click();
        const left = page.getByTestId("reader-navigation-panel");
        await left.waitFor({ state: "visible" });
        const withLeftMain = await main.boundingBox();
        const leftBox = await left.boundingBox();
        expect(leftBox).not.toBeNull();
        expect(withLeftMain).not.toBeNull();
        expect(Math.abs((leftBox?.width ?? 0) - 272)).toBeLessThanOrEqual(1);
        expect(Math.abs((withLeftMain?.x ?? 0) - ((leftBox?.x ?? 0) + (leftBox?.width ?? 0)))).toBeLessThanOrEqual(1);
        expect(Math.abs((initial?.width ?? 0) - (withLeftMain?.width ?? 0) - 272)).toBeLessThanOrEqual(1);

        await page.getByRole("searchbox", { name: "全文搜索" }).focus();
        const right = page.locator(".reading-workspace__search");
        await right.waitFor({ state: "visible" });
        const withBothMain = await main.boundingBox();
        const rightBox = await right.boundingBox();
        expect(rightBox).not.toBeNull();
        expect(withBothMain).not.toBeNull();
        expect(Math.abs((rightBox?.width ?? 0) - 240)).toBeLessThanOrEqual(1);
        expect(Math.abs((rightBox?.x ?? 0) - ((withBothMain?.x ?? 0) + (withBothMain?.width ?? 0)))).toBeLessThanOrEqual(1);
        expect(Math.abs((withLeftMain?.width ?? 0) - (withBothMain?.width ?? 0) - 240)).toBeLessThanOrEqual(1);

        await page.getByRole("button", { name: "关闭搜索结果" }).click();
        expect(Math.abs(((await main.boundingBox())?.width ?? 0) - (withLeftMain?.width ?? 0))).toBeLessThanOrEqual(1);
        await page.getByRole("button", { name: "关闭阅读导航" }).click();
        expect(Math.abs(((await main.boundingBox())?.width ?? 0) - (initial?.width ?? 0))).toBeLessThanOrEqual(1);
      } finally {
        await context.close();
      }
    }, 60_000);
  },
);

describe.skipIf(!RUN_SURFACE_GATE)("点阵批注和整理 · 构建产物", () => {
  test("窄窗扫描件可拖动细轮廓，橡皮不误删空心图形", async () => {
    const page = await browser!.newPage({ viewport: { width: 960, height: 662 }, deviceScaleFactor: 2 });
    try {
      await page.goto(previewUrl);
      await exerciseThinStroke(page);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("预览、拖动复制页、范围提取、另存重开与放弃整理", async () => {
    const page = await browser!.newPage({ viewport: { width: 1140, height: 760 } });
    try {
      await page.goto(previewUrl);
      await exerciseBoard(page);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("本地存储受限或文本框超出页面时保留修改，可转成便笺另存", async () => {
    const page = await browser!.newPage({ viewport: { width: 960, height: 660 } });
    try {
      await page.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          get() { throw new DOMException("Storage disabled", "SecurityError"); },
        });
      });
      await page.goto(previewUrl);
      await exerciseVolatile(page);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("文字层校正前禁止选取，完成后可建立真实批注", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 840 } });
    try {
      await page.addInitScript(() => {
        const fonts = document.fonts;
        const ready = fonts.ready;
        let release!: () => void;
        const barrier = new Promise<void>(resolve => { release = resolve; });
        Reflect.set(window, "__releaseFaroTextLayout", release);
        Object.defineProperty(fonts, "ready", {
          configurable: true,
          get: () => document.querySelector('.pdf-text-layer[data-layout-pending="true"] span')
            ? ready.then(() => barrier).then(() => fonts) : ready,
        });
      });
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles({
        name: "校正测试.pdf", buffer: await createMixedChineseSample(), mimeType: "application/pdf",
      });
      const pending = page.locator('.pdf-text-layer[data-layout-pending="true"] span').filter({ hasText: "全文检索目录" }).first();
      await pending.waitFor({ state: "attached" });
      const box = await pending.evaluate(el => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
          visibility: style.visibility, select: style.userSelect, pointer: style.pointerEvents };
      });
      expect(box.visibility).toBe("hidden");
      expect(box.select).toBe("none");
      expect(box.pointer).toBe("none");
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
      expect(await page.locator(".review-pop").count()).toBe(0);
      await page.evaluate(() => Reflect.get(window, "__releaseFaroTextLayout")());
      const title = page.locator('.pdf-text-layer:not([data-layout-pending]) span').filter({ hasText: "全文检索目录" }).first();
      await title.waitFor();
      const done = (await title.boundingBox())!;
      await page.mouse.move(done.x + 1, done.y + done.height / 2);
      await page.mouse.down();
      await page.mouse.move(done.x + done.width - 1, done.y + done.height / 2, { steps: 10 });
      await page.mouse.up();
      await page.getByRole("button", { name: "加批注", exact: true }).click();
      await page.getByLabel("批注内容").fill("校正后批注");
      await page.getByRole("button", { name: "保存批注", exact: true }).click();
      await page.locator('[data-mark-type="highlight"] rect').first().waitFor();
    } finally { await page.close(); }
  }, 90_000);

  test("960px 双栏属性区压缩纸面而不移动工具栏，键盘折叠仍可达", async () => {
    const page = await browser!.newPage({ viewport: { width: 960, height: 640 } });
    try {
      await page.goto(previewUrl);
      await exercisePropertyLayout(page);
    } finally { await page.close(); }
  }, 90_000);

  test("拖选中文、改色、旋转、检索、筛选导出及换稿重读", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
    try {
      await page.goto(previewUrl);
      await exerciseReview(page);
    } finally {
      await page.close();
    }
  }, 90_000);
});

describe.skipIf(!RUN_SURFACE_GATE)("单文档阅读路径 · 构建产物", () => {
  test("未嵌入中文字体的混排文档按需读取本地映射，正文可见、可选择并能回读", async () => {
    const page = await browser!.newPage({ viewport: { width: 1100, height: 760 } });
    const requests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith(".bcmap")) requests.push(url);
    });
    try {
      await page.goto(previewUrl);
      const open = page.locator('input[type="file"][aria-label="选择本地 PDF 文件"]');
      await open.setInputFiles(REFERENCE_PDF);
      await page.locator(".pdf-text-layer span").first().waitFor();
      expect(requests).toHaveLength(0);
      await open.setInputFiles({
        name: "中文样张.pdf", mimeType: "application/pdf", buffer: await createMixedChineseSample(),
      });
      const first = page.locator('.pdf-page[data-page-number="1"]');
      const title = first.locator(".pdf-text-layer span").filter({ hasText: "全文检索目录" });
      await title.waitFor();
      expect(await title.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return selection.toString();
      })).toContain("全文检索目录");
      // 只检验纸面上半部。空白的中文主体不能借助英文页脚通过。
      expect(await first.locator("canvas").first().evaluate((canvas: HTMLCanvasElement) => {
        const rgba = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height / 2).data;
        let ink = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i + 3] > 200 && rgba[i] < 160 && rgba[i + 1] < 160 && rgba[i + 2] < 160) ink++;
        }
        return ink;
      })).toBeGreaterThan(100);
      expect(requests.map((url) => url.pathname)).toContain("/cmaps/UniGB-UCS2-H.bcmap");
      expect(requests.every((url) => url.origin === new URL(previewUrl).origin)).toBe(true);
      await page.getByRole("searchbox").fill("检索");
      await page.getByTestId("search-results-item").nth(2).click();
      await page.locator('.pdf-page[data-page-number="3"] .page-search-rect.is-active').first().waitFor();
      expect(await page.locator('input[aria-label="页码"]').inputValue()).toBe("3");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Alt+ArrowLeft");
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === "1");
    } finally {
      await page.close();
    }
  }, 90_000);

  test("工具面板接入：图片真实下载、表单另存与未保存保护、OCR 服务设置", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    try {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([595,842]);
      pdf.getForm().createTextField("fixture_name").addToPage(sheet,{x:50,y:700,width:150,height:22});
      sheet.drawText("SYNTHETIC FORM",{x:50,y:750});
      const input = Buffer.from(await pdf.save());
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles({ name:"delivery-fixture.pdf",mimeType:"application/pdf",buffer:input });
      await page.locator(".pdf-page canvas").first().waitFor();
      const showTool = async (name: RegExp) => {
        await page.getByRole("button",{name:"更多文档工具",exact:true}).click();
        await page.getByRole("button",{name}).click();
      };
      await showTool(/导出为图片/);
      const imagePanel = page.getByRole("complementary",{name:"页面导出图片"});
      await imagePanel.waitFor();
      await imagePanel.getByLabel("分辨率 DPI").fill("72");
      const png = page.waitForEvent("download");
      await imagePanel.getByRole("button",{name:"逐页另存图片"}).click();
      const image = await png;
      const imagePath=await image.path();
      if(!imagePath)throw Error("未下载页面图片");
      const raster=await readFile(imagePath);
      expect(raster.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
      expect([raster.readUInt32BE(16),raster.readUInt32BE(20)]).toEqual([595,842]);
      await imagePanel.getByRole("button",{name:"关闭",exact:true}).click();

      await showTool(/填写与签名/);
      const form = page.getByRole("complementary",{name:"填写和签名"});
      await form.getByLabel(/fixture_name/).waitFor();
      await form.getByRole("button",{name:"关闭",exact:true}).click();
      await form.waitFor({state:"detached"});
      await showTool(/填写与签名/);
      await form.getByLabel(/fixture_name/).fill("Verification");
      await form.getByLabel("放置内容").selectOption("signature");
      const syntheticSignature = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 100; canvas.height = 40;
        const ctx = canvas.getContext("2d")!;
        ctx.strokeStyle = "#142541"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(8, 30); ctx.lineTo(35, 8); ctx.lineTo(68, 26); ctx.lineTo(93, 12); ctx.stroke();
        return canvas.toDataURL("image/png").split(",")[1];
      });
      await form.getByLabel("导入签名图片").setInputFiles({
        name: "synthetic-signature.png", mimeType: "image/png", buffer: Buffer.from(syntheticSignature, "base64"),
      });
      await form.getByRole("button", { name: "清除待放置签名" }).waitFor();
      await form.getByLabel("点击页面放置").click({ position: { x: 30, y: 60 } });
      await form.getByText("已放置 1 项").waitFor();
      await page.getByRole("button",{name:"新建标签页",exact:true}).click();
      expect(await page.getByRole("tab",{name:"delivery-fixture.pdf",selected:true}).count()).toBe(1);
      const saved = page.waitForEvent("download");
      await form.getByRole("button",{name:"另存新 PDF"}).click();
      const output = await saved;const path=await output.path();
      if(!path)throw Error("未下载填写副本");
      const reopened = await PDFDocument.load(new Uint8Array(await readFile(path)));
      expect(reopened.getForm().getTextField("fixture_name").getText()).toBe("Verification");
      const imageResources = reopened.getPage(0).node.Resources()?.lookup(PDFName.of("XObject"), PDFDict);
      expect(imageResources?.keys().length).toBeGreaterThan(0);
      expect((await PDFDocument.load(new Uint8Array(input))).getForm().getTextField("fixture_name").getText()).toBeUndefined();
      await form.getByRole("button",{name:"关闭",exact:true}).click();
      await form.getByRole("button",{name:"放弃修改并关闭"}).click();
      await form.waitFor({state:"detached"});
      await showTool(/扫描与 OCR/);
      await page.getByRole("complementary",{name:"扫描与 OCR"}).getByRole("button",{name:"OCR 服务设置"}).click();
      await page.getByRole("tabpanel",{name:"OCR 服务"}).waitFor();
      await page.getByRole("radio", { name: "PaddleOCR" }).check();
      await page.getByLabel("PaddleOCR API Key 引用（可选）").waitFor();
    } finally { await page.close(); }
  }, 90_000);

  test("旋转页面上放置的文字按显示坐标写入 PDF，重开后位置一致", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    try {
      const pdf = await PDFDocument.create();
      pdf.addPage([595, 842]).drawText("PAGE ONE", { x: 50, y: 750 });
      const rotated = pdf.addPage([595, 842]);
      rotated.setRotation(degrees(90));
      rotated.drawText("PAGE TWO", { x: 50, y: 750 });
      pdf.getForm().createTextField("fixture_name").addToPage(rotated, { x: 300, y: 600, width: 150, height: 22 });
      const input = Buffer.from(await pdf.save());
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles({ name: "rotated-form.pdf", mimeType: "application/pdf", buffer: input });
      await page.locator('.pdf-page[data-page-number="2"] canvas').first().waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "更多文档工具", exact: true }).click();
      await page.getByRole("button", { name: /填写与签名/ }).click();
      const form = page.getByRole("complementary", { name: "填写和签名" });
      await form.getByLabel(/fixture_name/).waitFor();
      await form.getByLabel("页面", { exact: true }).fill("2");
      await form.getByLabel("放置内容").selectOption("text");
      await form.getByLabel("文字", { exact: true }).fill("SIGNED");
      const canvas = form.getByLabel("点击页面放置");
      await canvas.waitFor();
      await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => node.width), { timeout: 20000 }).toBeGreaterThan(0);
      const box = (await canvas.boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
      await form.getByText("已放置 1 项").waitFor();
      const downloaded = page.waitForEvent("download");
      await form.getByRole("button", { name: "另存新 PDF" }).click();
      const path = (await (await downloaded).path())!;
      const output = await PDFDocument.load(new Uint8Array(await readFile(path)));
      expect(output.getPage(1).getRotation().angle).toBe(90);
      const imageResources = output.getPage(1).node.Resources()?.lookup(PDFName.of("XObject"), PDFDict);
      expect(imageResources?.keys().length).toBeGreaterThan(0);

      // Browser downloads cannot confirm persistence, so the draft stays protected until it is discarded.
      await form.getByRole("button", { name: "关闭", exact: true }).click();
      await form.getByRole("button", { name: "放弃修改并关闭" }).click();
      await form.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "新建标签页", exact: true }).click();
      await page.getByTestId("welcome-file-input").setInputFiles(path);
      await page.locator('.pdf-page[data-page-number="2"] canvas').first().waitFor({ timeout: 20000 });
      const sampleInk = () => page.locator('.pdf-page[data-page-number="2"] canvas').first().evaluate((node: HTMLCanvasElement) => {
        const rect = node.getBoundingClientRect();
        const scale = node.width / rect.width;
        const count = (fx: number, fy: number, fw: number, fh: number) => {
          const data = node.getContext("2d")!.getImageData(Math.round(fx * node.width), Math.round(fy * node.height), Math.round(fw * node.width), Math.round(fh * node.height)).data;
          let dark = 0;
          for (let index = 0; index < data.length; index += 4) if (data[index] < 100 && data[index + 1] < 100 && data[index + 2] < 100) dark += 1;
          return dark;
        };
        return { scale, placed: count(0.31, 0.61, 0.12, 0.06), control: count(0.08, 0.88, 0.12, 0.06) };
      });
      // PDF.js paints asynchronously (requestAnimationFrame); wait for the reopened page to finish rendering.
      await expect.poll(async () => (await sampleInk()).placed, { timeout: 20_000 }).toBeGreaterThan(20);
      const ink = await sampleInk();
      expect(ink.placed).toBeGreaterThan(ink.scale * 20);
      expect(ink.control).toBeLessThan(ink.scale * 5);
    } finally { await page.close(); }
  }, 90_000);

  test("语言偏好在设置中切换，版本简报离线新标签可读", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    try {
      await page.goto(previewUrl);
      await page.getByTestId("welcome-dropzone").waitFor();
      expect(await page.locator(".status-bar__language").count()).toBe(0);
      await page.getByRole("button",{name:"设置",exact:true}).click();
      const language=page.locator("#app-language");
      await language.selectOption("en");
      await page.waitForFunction(()=>document.documentElement.lang==="en");
      await language.selectOption("zh-CN");
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");
      await page.getByRole("tab",{name:"关于",exact:true}).click();
      await page.getByRole("button",{name:"索拉里斯星·值班记录",exact:true}).click();
      await page.locator(".pdf-text-layer span").filter({hasText:"索拉里斯星"}).first().waitFor({timeout:20000});
      expect(await page.getByRole("tab",{name:/索拉里斯星.*值班记录/,selected:true}).count()).toBe(1);
      expect(await page.locator(".pdf-page canvas").first().evaluate((c:HTMLCanvasElement)=>c.width>0 && c.height>0)).toBe(true);
      await page.getByRole("button",{name:"关闭当前 PDF",exact:true}).click();
      await page.getByTestId("welcome-dropzone").waitFor();
      expect(await page.getByTestId("welcome-recent-tile").count()).toBe(0);
    } finally { await page.close(); }
  }, 90_000);

  test("旧版本升级时自动打开简报一次，保留已有偏好和最近文档", async () => {
    const page = await browser!.newPage();
    try {
      const version = JSON.parse(await readFile(resolve(PROJECT_ROOT, "package.json"), "utf8")).version;
      await page.addInitScript((currentVersion) => {
        const key = "fixture:release-settings";
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
          language: "zh-CN", themePreference: "dark", defaultSavePolicy: "ask-each-time",
          recentFiles: [{ name: "existing.pdf", path: "/fixtures/existing.pdf", lastOpenedAt: "2026-06-01T02:00:00.000Z" }],
        }));
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command.startsWith("plugin:event|")) return 1;
              if (command === "plugin:app|version") return currentVersion;
              if (command === "read_app_settings") return JSON.parse(localStorage.getItem(key)!);
              if (command === "write_app_settings") {
                localStorage.setItem(key, JSON.stringify(args.settings));
                return args.settings;
              }
              throw new Error("unexpected IPC: " + command);
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        });
      }, version);
      await page.goto(previewUrl);
      await page.getByRole("tab", { name: /索拉里斯星.*值班记录/, selected: true }).waitFor();
      await page.locator(".pdf-text-layer span").filter({ hasText: "索拉里斯星" }).first().waitFor();
      await page.waitForFunction(v => JSON.parse(localStorage.getItem("fixture:release-settings")!).lastReleaseLogVersion === v, version);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("fixture:release-settings")!));
      expect(saved.themePreference).toBe("dark");
      expect(saved.recentFiles.map((item: { name: string }) => item.name)).toEqual(["existing.pdf"]);
      await page.reload();
      await page.getByTestId("welcome-recent-tile").filter({ hasText: "existing.pdf" }).waitFor();
      expect(await page.getByRole("tab", { name: /索拉里斯星.*值班记录/ }).count()).toBe(0);
      expect(await page.getByTestId("welcome-recent-tile").count()).toBe(1);
    } finally { await page.close(); }
  }, 90_000);

  test("点阵阅读界面在明暗两色下保留键盘焦点、选中对比和纸面像素", async () => {
    const page = await browser!.newPage({
      viewport: { width: 960, height: 640 },
      deviceScaleFactor: 1,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    try {
      await page.goto(previewUrl);
      const book = page.locator(".matrix-book");
      await book.waitFor();
      const choose = page.getByTestId("welcome-choose-file");
      await choose.hover();
      expect(await book.locator(".matrix-book__turn").evaluate((el) => getComputedStyle(el).transform)).toBe("none");
      expect(await book.getAttribute("aria-hidden")).toBe("true");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      const paper = page.locator('.pdf-page[data-page-number="1"]');
      await paper.locator(".pdf-text-layer span").first().waitFor();
      const signature = async () => paper.locator("canvas").evaluate(async (canvas: HTMLCanvasElement) => {
        const { width, height } = canvas;
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data.buffer)));
      });

      const toggle = button("缩略图与大纲");
      await toggle.click();
      await page.getByTestId("reader-navigation-panel").waitFor();
      await page.getByRole("searchbox").focus();
      await page.getByTestId("search-results-panel").waitFor();
      const initial = await signature();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") {
          await button("设置").click();
          await page.locator("#theme-preference").selectOption("dark");
          await button("关闭设置").click();
          await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
        }
        await toggle.hover();
        expect(await toggle.getAttribute("aria-pressed")).toBe("true");
        const colors = await toggle.evaluate((el) => {
          const buttonStyle = getComputedStyle(el);
          const icon = el.querySelector(".matrix-icon")!;
          const luminance = (css: string) => {
            const [r, g, b] = css.match(/\d+/g)!.map(Number).map((n) => n / 255)
              .map((s) => s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
            return r * 0.2126 + g * 0.7152 + b * 0.0722;
          };
          const fg = luminance(getComputedStyle(icon).fill);
          const bg = luminance(buttonStyle.backgroundColor);
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        });
        expect(colors).toBeGreaterThanOrEqual(3);
        await page.keyboard.press("Control+f");
        expect(await page.getByRole("searchbox").evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await paper.evaluate((el) => {
          const style = getComputedStyle(el);
          return [style.backgroundColor, style.backgroundImage, el.querySelectorAll(".matrix-icon").length];
        })).toEqual(["rgb(255, 255, 255)", "none", 0]);
        expect(await signature()).toEqual(initial);
      }
    } finally {
      await page.close();
    }
  }, 90_000);

  test("首屏适配与键盘查找、跳页、返回、前进共用同一位置", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 832 }, deviceScaleFactor: 2 });
    try {
      await page.goto(previewUrl);
      const welcome = await page.getByTestId("welcome-dropzone").boundingBox();
      expect(Math.abs(welcome!.y + welcome!.height / 2 - 416)).toBeLessThan(24);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await page.locator(".pdf-text-layer span").first().waitFor();
      // Fresh opening uses the approved continuous fit-width default. Keep
      // the old whole-page geometry assertions as an explicit fit-page check.
      const viewport = page.locator(".reader__viewport");
      const scroller = page.locator("main.reader");
      const preset = page.getByRole("combobox", { name: "缩放预设" });
      expect(await viewport.getAttribute("data-view-mode")).toBe("continuous");
      expect(await viewport.getAttribute("data-zoom-mode")).toBe("fit-width");
      await page.waitForFunction(() => {
        const view = document.querySelector("main.reader");
        const paper = view?.querySelector('.pdf-page[data-page-number="1"] .page-container')?.getBoundingClientRect();
        return view && paper && paper.width > view.clientWidth * .85 && paper.width <= view.clientWidth + 2 &&
          paper.height > view.clientHeight && view.scrollHeight > view.clientHeight;
      });
      expect(await scroller.evaluate(node => node.scrollTop)).toBeLessThanOrEqual(2);
      expect(await page.locator('input[aria-label="页码"]').inputValue()).toBe("1");
      await preset.selectOption("fit-page");
      await page.waitForFunction(() => {
        const view = document.querySelector(".reader__viewport");
        const reader = document.querySelector("main.reader")?.getBoundingClientRect();
        const sheet = view?.querySelector('.pdf-page[data-page-number="1"]')?.getBoundingClientRect();
        return view?.getAttribute("data-zoom-mode") === "fit-page" && reader && sheet &&
          sheet.top > reader.top && sheet.bottom < reader.bottom && sheet.height > reader.height * .9;
      });
      const rect = await page.locator(".pdf-page").first().boundingBox();
      const reader = await page.locator(".reader").boundingBox();
      expect(rect!.y).toBeGreaterThan(reader!.y);
      expect(rect!.y + rect!.height).toBeLessThan(reader!.y + reader!.height);
      expect(rect!.height).toBeGreaterThan(reader!.height * 0.9);
      await preset.selectOption("fit-width");
      await page.waitForFunction(() => document.querySelector(".reader__viewport")?.getAttribute("data-zoom-mode") === "fit-width");
      expect(await page.getByTestId("document-titlebar").getByTestId("status-bar-file").textContent()).toBe("reference.pdf");
      const atPage = (num: number) => page.waitForFunction((target) =>
        document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === String(target), num);
      await page.keyboard.press("Meta+f");
      const field = page.getByRole("searchbox");
      await page.getByTestId("search-results-panel").waitFor();
      expect(await field.count()).toBe(1);
      expect(await field.evaluate((input) => document.activeElement === input)).toBe(true);
      await field.fill("Purpose");
      await page.getByTestId("search-results-item").nth(1).waitFor();
      await field.press("Enter");
      await field.press("Enter");
      await atPage(2);
      await page.locator('.pdf-page[data-page-number="2"] .page-search-rect.is-active').first().waitFor();
      await field.press("Escape");
      await page.getByTestId("search-results-panel").waitFor({ state: "detached" });
      await atPage(2);
      await page.keyboard.press("Alt+ArrowLeft");
      await atPage(1);
      await page.keyboard.press("Alt+ArrowRight");
      await atPage(2);
      await page.keyboard.press("Control+l");
      const number = page.locator('input[aria-label="页码"]');
      expect(await number.evaluate((input) => document.activeElement === input)).toBe(true);
      await number.fill("4");
      await number.press("Escape");
      await atPage(2);
      await page.keyboard.press("Control+f");
      expect(await field.evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!)).toBe(7);
      await field.fill("definitely-no-such-phrase-7289");
      await page.getByTestId("search-results-empty").waitFor();
      expect(await page.getByTestId("search-results-count").textContent()).toBe("0");
      await atPage(2);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("原生选择器的各入口共用路径，取消与错误保留文档，最近记录可恢复和移除", async () => {
    const page = await browser!.newPage();
    try {
      await page.addInitScript((bytes) => {
        let picks = 0;
        const path = "/fixtures/example.pdf";
        let saved: unknown = null;
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command.startsWith("plugin:event|")) return 1;
              if (command === "read_app_settings") return saved;
              if (command === "write_app_settings") return (saved = args.settings);
              if (command === "plugin:dialog|open") {
                picks++;
                if (picks === 2) return null;
                if (picks === 3) throw new Error(path);
                return path;
              }
              if (command === "read_pdf_file_from_path" && args.path === path) {
                return { name: "example.pdf", path, bytes };
              }
              throw new Error("unexpected IPC");
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
          countPicks: () => picks,
        });
      }, Array.from(await readFile(REFERENCE_PDF)));
      await page.goto(previewUrl);
      await page.getByTestId("welcome-choose-file").click();
      await page.locator(".pdf-text-layer span").first().waitFor();
      const number = page.locator('input[aria-label="页码"]');
      await number.fill("4");
      await number.press("Enter");
      await page.getByRole("button", { name: "在新标签页打开 PDF" }).click();
      await page.keyboard.press("Control+o");
      await page.getByRole("alert").filter({ hasText: "无法打开文件选择器" }).waitFor();
      expect(await page.locator(".reading-notice").textContent()).not.toContain("/fixtures");
      expect(await number.inputValue()).toBe("4");
      await page.getByRole("button", { name: "关闭提示" }).click();
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      const recent = page.getByTestId("welcome-recent-tile");
      await recent.filter({ hasText: "上次读到第 4 页" }).waitFor();
      await recent.click();
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === "4");
      expect(await page.evaluate(() => (window as Window & { countPicks?: () => number }).countPicks!())).toBe(3);
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await page.getByTestId("welcome-recent-remove").click();
      await recent.waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  }, 90_000);

  test("高倍率阅读可以回到原段，检索同页与跨页可逐步返回，重开和禁用恢复互不干扰", async () => {
    const page = await browser!.newPage({ viewport: { width: 1120, height: 748 } });
    const referenceFingerprint = await sourceKey(new Uint8Array(await readFile(REFERENCE_PDF)), "reference.pdf");
    const referenceSessionKey = `faropdf:reader-session:${referenceFingerprint}`;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const scroller = page.locator("main.reader");
    const number = page.locator('input[aria-label="页码"]');
    const open = async () => {
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await page.locator(".pdf-text-layer span").first().waitFor();
    };
    const go = async (target: number) => {
      await number.fill(String(target));
      await number.press("Enter");
      await page.locator(`.pdf-page[data-page-number="${target}"] .pdf-text-layer span`).first().waitFor();
    };
    type Point = { n: number; x: number; y: number };
    const move = (point: Point) => scroller.evaluate((area, { n, x, y }) => {
      const sheet = area.querySelector(`.pdf-page[data-page-number="${n}"]`)!.getBoundingClientRect();
      const viewport = area.getBoundingClientRect();
      area.scrollLeft += sheet.left - viewport.left + x * sheet.width - area.clientWidth / 2;
      area.scrollTop += sheet.top - viewport.top + y * sheet.height - area.clientHeight / 2;
    }, point);
    const check = async (point: Point) => {
      await expect.poll(() => scroller.evaluate((area, { n, x, y }) => {
        const sheet = area.querySelector(`.pdf-page[data-page-number="${n}"]`)?.getBoundingClientRect();
        if (!sheet || sheet.width < 1600 || document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value !== String(n)) return Infinity;
        const viewport = area.getBoundingClientRect();
        return Math.max(
          Math.abs(sheet.left - viewport.left + x * sheet.width - area.clientWidth / 2),
          Math.abs(sheet.top - viewport.top + y * sheet.height - area.clientHeight / 2),
        );
      }, point), { timeout: 15_000 }).toBeLessThan(2);
    };
    try {
      await page.goto(previewUrl);
      await open();
      await page.locator('select[aria-label="缩放预设"]').selectOption("3");
      const third = { n: 3, x: 0.63, y: 0.24 };
      const last = { n: 5, x: 0.4, y: 0.79 };
      await go(3);
      await move(third);
      await check(third);
      await page.locator('input[aria-label="选择本地 PDF 文件"]').first()
        .setInputFiles(resolve(PROJECT_ROOT, "tests/fixtures/forms/reference-form.pdf"));
      await page.getByRole("tab", { name: "reference-form.pdf", exact: true, selected: true }).waitFor();
      await page.getByRole("tab", { name: "reference.pdf", exact: true }).click();
      await check(third);
      await button("关闭 reference-form.pdf").click();
      await check(third);
      await go(5);
      await move(last);
      await check(last);
      await button("返回上一处").click();
      await check(third);
      await button("前进到下一处").click();
      await check(last);
      await button("关闭当前 PDF").click();
      await open();
      await check(last);
      await button("缩略图与大纲").click();
      await check(last);
      await button("关闭阅读导航").click();
      await check(last);
      const origin = { n: 1, x: 0.42, y: 0.73 };
      await go(1);
      await move(origin);
      await button("关闭当前 PDF").click();
      const savedPoint = () => page.evaluate((key) => {
        const record = JSON.parse(window.localStorage.getItem(key)!);
        if (!record) throw new Error("当前文档的阅读记录没有写入");
        return { x: record.point?.x, y: record.point?.y, currentPage: record.currentPage };
      }, referenceSessionKey);
      const before = await savedPoint();
      expect(before.currentPage).toBe(1);
      expect(before.x).toBeCloseTo(origin.x, 3);
      expect(before.y).toBeCloseTo(origin.y, 3);
      await open();
      await check(origin);
      expect((await savedPoint()).y).toBeCloseTo(origin.y, 3);
      await page.keyboard.press("Meta+f");
      const search = page.getByRole("searchbox");
      await search.fill("Purpose");
      await page.getByTestId("search-results-item").nth(1).waitFor();
      await search.press("Enter");
      const first = page.locator('.pdf-page[data-page-number="1"] .page-search-rect.is-active').first();
      await expect.poll(() => first.evaluate(el => el.getBoundingClientRect().top), { timeout: 10_000 })
        .toBeGreaterThanOrEqual(39);
      await search.press("Enter");
      await page.locator('.pdf-page[data-page-number="2"] .page-search-rect.is-active').first().waitFor();
      await search.press("Escape");
      await button("返回上一处").click();
      expect(await number.inputValue()).toBe("1");
      await button("返回上一处").click();
      await check(origin);
      await go(3);
      await button("设置").click();
      await page.locator("#resume-last-page").uncheck();
      await button("关闭设置").click();
      await button("关闭当前 PDF").click();
      await open();
      expect(await number.inputValue()).toBe("1");
      // Disabling resume restores the user-approved fresh fit-width default,
      // not the old saved manual 300% zoom or the former fit-page default.
      const viewport = page.locator(".reader__viewport");
      expect(await viewport.getAttribute("data-view-mode")).toBe("continuous");
      expect(await viewport.getAttribute("data-zoom-mode")).toBe("fit-width");
      await page.waitForFunction(() => {
        const reader = document.querySelector("main.reader");
        const paper = reader?.querySelector('.pdf-page[data-page-number="1"] .page-container')?.getBoundingClientRect();
        return reader && paper && paper.height > reader.clientHeight &&
          paper.width > reader.clientWidth * .85 && paper.width <= reader.clientWidth + 2 &&
          reader.scrollHeight > reader.clientHeight;
      });
      expect(await scroller.evaluate(node => node.scrollTop)).toBeLessThanOrEqual(2);
      expect(await scroller.evaluate(node => node.scrollLeft)).toBeLessThanOrEqual(2);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("300 页的缩略图与命中只渲染一小段，鼠标和键盘都能到达首尾", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 832 } });
    try {
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles(
        resolve(PROJECT_ROOT, "tests/fixtures/legal-corpus/judgment-text-300pages.pdf"),
      );
      const atPage = (number: number) => page.waitForFunction((num) =>
        document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === String(num), number);
      await atPage(1);
      await page.getByRole("button", { name: "缩略图与大纲" }).click();
      const thumbnails = page.locator(".reader-navigation__thumbnails");
      await thumbnails.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await thumbnails.locator('[data-page="300"]').click();
      await atPage(300);
      await page.locator('.pdf-page[data-page-number="300"] .pdf-text-layer span').first().waitFor();
      expect(await thumbnails.locator("button").count()).toBeLessThanOrEqual(12);
      await page.keyboard.press("Control+f");
      const search = page.getByRole("searchbox");
      await search.fill("PAGE");
      await page.waitForFunction(() =>
        !document.querySelector('[data-testid="search-index-progress"]')
        && document.querySelector('[data-testid="search-results-count"]')?.textContent === "300",
      undefined, { timeout: 80_000 });
      const results = page.getByRole("list", { name: "搜索命中列表" });
      expect(await results.getByTestId("search-results-item").count()).toBeLessThanOrEqual(20);
      await results.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await results.locator('[aria-posinset="300"] button').click();
      await page.locator('.pdf-page[data-page-number="300"] .page-search-rect.is-active').first().waitFor();
      await page.keyboard.press("Control+g");
      await atPage(1);
      await results.locator('[aria-posinset="1"] button[aria-pressed="true"]').waitFor();
      await search.press("Shift+Enter");
      await atPage(300);
      await results.locator('[aria-posinset="300"] button[aria-pressed="true"]').waitFor();
      await search.press("Enter");
      await atPage(1);
      await search.fill("no-match-1836");
      await page.getByTestId("search-results-empty").waitFor();
      expect(await page.getByTestId("search-results-item").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 150_000);

  test("浏览器拒绝本地存储时仍可阅读、切页和使用临时书签", async () => {
    const page = await browser!.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.name));
    try {
      await page.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          get() { throw new DOMException("Storage disabled", "SecurityError"); },
        });
      });
      await page.goto(previewUrl);
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await page.locator(".pdf-text-layer span").first().waitFor();
      await page.keyboard.press("Control+d");
      await page.getByRole("button", { name: "移除当前页书签" }).waitFor();
      const number = page.locator('input[aria-label="页码"]');
      await number.fill("5");
      await number.press("Enter");
      await page.locator('.pdf-page[data-page-number="5"] .pdf-text-layer span').first().waitFor();
      expect(await number.inputValue()).toBe("5");
      await page.getByRole("button", { name: "关闭当前 PDF" }).click();
      await page.getByTestId("welcome-dropzone").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("设置不含最近文件，欢迎页可重开第五条、移除和清空，不丢失旧设置", async () => {
    const page = await browser!.newPage();
    try {
      const sample = await PDFDocument.create();
      sample.addPage([595, 842]).drawText("SYNTHETIC RECENT FILE", { x: 40, y: 740 });
      await page.addInitScript((bytes) => {
        const recentFiles = Array.from({ length: 6 }, (_, index) => ({
          name: "sample-" + (index + 1) + ".pdf",
          path: "/fixtures/sample-" + (index + 1) + ".pdf",
          lastOpenedAt: "2026-06-0" + (6 - index) + "T02:00:00.000Z",
        }));
        let saved: unknown = { recentFiles, documentAuthor: "Reader", defaultSavePolicy: "ask-each-time" };
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command.startsWith("plugin:event|")) return 1;
              if (command === "read_app_settings") return saved;
              if (command === "write_app_settings") return (saved = args.settings);
              if (command === "read_pdf_file_from_path" && args.path === recentFiles[4].path) {
                return { name: recentFiles[4].name, path: args.path, bytes };
              }
              throw new Error("unexpected IPC");
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
          savedSettings: () => saved,
        });
      }, Array.from(await sample.save()));
      await page.goto(previewUrl);
      const recent = page.getByTestId("welcome-recent-tile");
      await recent.nth(4).waitFor();
      expect(await recent.count()).toBe(5);
      expect(await recent.nth(4).getAttribute("data-recent-path")).toBe("/fixtures/sample-5.pdf");
      expect(await recent.filter({ hasText: "sample-6.pdf" }).count()).toBe(0);
      const recentRemove = page.getByTestId("welcome-recent-remove");
      await recentRemove.nth(1).click();
      await recent.filter({ hasText: "sample-6.pdf" }).waitFor();
      expect(await recent.count()).toBe(5);
      expect(await recent.filter({ hasText: "sample-2.pdf" }).count()).toBe(0);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const settings = button("设置");
      const dialog = page.getByRole("dialog");
      await settings.click();
      expect(await dialog.locator(".settings-recent").count()).toBe(0);
      expect(await dialog.getByText(/最近文件|最近记录|sample-5\.pdf/).count()).toBe(0);
      expect(await dialog.locator("#default-save-policy, #default-save-directory, #default-document-author, #default-pdf-viewer, #pdf-open-mode").count()).toBe(0);
      await page.keyboard.press("Shift+Tab");
      expect(await dialog.locator("#page-number-indicator").evaluate(el => el === document.activeElement)).toBe(true);
      await page.keyboard.press("Tab");
      expect(await button("关闭设置").evaluate(el => el === document.activeElement)).toBe(true);
      await dialog.locator("#page-number-indicator").selectOption("page-prefix");
      await button("关闭设置").click();
      await dialog.waitFor({ state: "detached" });
      await recent.filter({ hasText: "sample-5.pdf" }).click();
      await page.locator(".pdf-text-layer span").first().waitFor();
      expect(await page.getByTestId("document-titlebar").getByTestId("status-bar-file").textContent()).toBe("sample-5.pdf");
      await page.getByTestId("status-bar").getByText("第 1 页", { exact: true }).waitFor();
      await button("缩略图与大纲").click();
      const thumbnails = page.locator(".reader-navigation__thumbnails");
      await thumbnails.waitFor();
      await settings.click();
      await dialog.locator("#page-number-indicator").selectOption("current-only");
      expect(await dialog.locator(".settings-recent").count()).toBe(0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await thumbnails.waitFor();
      await page.getByTestId("status-bar").getByText("1", { exact: true }).waitFor();
      expect(await settings.evaluate(el => el === document.activeElement)).toBe(true);
      await button("关闭当前 PDF").click();
      await recent.first().waitFor();
      await page.getByTestId("welcome-clear-recent").click();
      await recent.first().waitFor({ state: "detached" });
      expect(await page.getByTestId("welcome-dropzone").isVisible()).toBe(true);
      await page.waitForFunction(() => {
        const get = (window as Window & { savedSettings: () => { recentFiles: unknown[] } }).savedSettings;
        return get().recentFiles.length === 0;
      });
      expect(await page.evaluate(() => (window as Window & { savedSettings: () => unknown }).savedSettings())).toMatchObject({
        defaultSavePolicy: "ask-each-time", documentAuthor: "Reader", pageNumberIndicator: "current-only", recentFiles: [],
      });
    } finally {
      await page.close();
    }
  }, 90_000);

  // ISS-UX-17: actual Chromium computed colors, not jsdom or token-only assertions.
  test.each(["light", "dark"])("设置按钮的 %s 主题文字、边框和键盘焦点对比度", async (theme) => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 820 } });
    try {
      // Synthetic settings and local IPC only: never check for updates or persist credentials.
      await page.addInitScript((themePreference) => {
        let saved: unknown = {
          themePreference, showReleaseLog: false, autoUpdateCheck: false,
          recentFiles: [{ name: "example.pdf", path: "/fixtures/example.pdf", lastOpenedAt: "2026-06-01T00:00:00.000Z" }],
        };
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command.startsWith("plugin:event|")) return 1;
              if (command === "read_app_settings") return saved;
              if (command === "write_app_settings") return (saved = args.settings);
              throw new Error("unexpected fixture IPC");
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        });
      }, theme);
      await page.route("**/*", route => route.request().url().startsWith(previewUrl) ? route.continue() : route.abort());
      await page.goto(previewUrl);
      await page.getByTestId("welcome-recent-tile").first().waitFor();
      await page.getByRole("button", { name: "设置", exact: true }).click();
      const dialog = page.getByRole("dialog");
      async function measure(section: string, state: string) {
        const rows = await dialog.locator(".settings-overlay__panel button:visible").evaluateAll(buttons => {
          // Use Chromium's canvas color parsing for computed colors, including color-mix.
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext("2d")!;
          type RGB = number[];
          function rgba(value: string): RGB {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = "transparent";
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);
            return Array.from(ctx.getImageData(0, 0, 1, 1).data);
          }
          function blend(front: RGB, back: RGB): RGB {
            const alpha = front[3] / 255;
            return [0, 1, 2].map(i => front[i] * alpha + back[i] * (1 - alpha)).concat(255);
          }
          function background(node: Element | null): RGB {
            if (!node) return [255, 255, 255, 255];
            return blend(rgba(getComputedStyle(node).backgroundColor), background(node.parentElement));
          }
          function luminance(color: RGB) {
            return color.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
              .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
          }
          function contrast(a: RGB, b: RGB) {
            const x = luminance(a), y = luminance(b);
            return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
          }
          return buttons.map(node => {
            const el = node as HTMLButtonElement;
            const css = getComputedStyle(el);
            const bg = background(el);
            const parent = background(el.parentElement);
            const textNodes = [el, ...el.querySelectorAll("span")].filter(child => child.textContent?.trim());
            const textRatio = Math.min(...(textNodes.length ? textNodes : [el]).map(child => contrast(blend(rgba(getComputedStyle(child).color), bg), bg)));
            const flatTab = el.getAttribute("role") === "tab";
            return {
              label: el.getAttribute("aria-label") || el.textContent?.trim(),
              textRatio, disabled: el.disabled, cursor: css.cursor, borderStyle: css.borderTopStyle,
              borderRatio: flatTab ? null : contrast(blend(rgba(css.borderTopColor), parent), parent),
              focus: el.matches(":focus-visible"), outlineStyle: css.outlineStyle,
              outlineWidth: parseFloat(css.outlineWidth), outlineRatio: contrast(blend(rgba(css.outlineColor), parent), parent),
            };
          });
        });
        expect(rows.length).toBeGreaterThan(5);
        if (state === "default") console.log(`[settings contrast] ${theme}/${section}`, rows);
        for (const row of rows) {
          expect(row.textRatio, `${theme}/${section}/${state}/${row.label} text`).toBeGreaterThanOrEqual(4.5);
          if (row.borderRatio !== null) expect(row.borderRatio, `${theme}/${section}/${state}/${row.label} border`).toBeGreaterThanOrEqual(3);
          if (row.disabled) {
            expect(row.cursor).toBe("not-allowed");
            expect(row.borderStyle).toBe("dashed");
          }
          if (row.focus) {
            expect(row.outlineStyle).toBe("solid");
            expect(row.outlineWidth).toBeGreaterThanOrEqual(2);
            expect(row.outlineRatio).toBeGreaterThanOrEqual(3);
          }
        }
      }
      for (const section of ["常规", "阅读", "OCR 服务", "快捷键", "关于"]) {
        await dialog.getByRole("tab", { name: section, exact: true }).click();
        await dialog.getByRole("tabpanel", { name: section }).locator(".settings-section").waitFor();
        if (section === "常规") expect(await dialog.locator(".settings-recent").count()).toBe(0);
        if (section === "OCR 服务") {
          await dialog.getByRole("radio", { name: "PaddleOCR" }).check();
          await dialog.getByRole("button", { name: "保存到钥匙串" }).first().waitFor();
          expect(await dialog.getByRole("button", { name: "保存到钥匙串" }).first().isDisabled()).toBe(true);
        }
        if (section === "关于") await dialog.getByTestId("about-check-update").waitFor();
        await page.mouse.move(0, 0);
        await measure(section, "default");
        const buttons = dialog.locator(".settings-overlay__panel button:visible:enabled");
        const count = await buttons.count();
        for (let index = 0; index < count; index++) {
          await buttons.nth(index).hover();
          await measure(section, `hover-${index}`);
        }
        const close = dialog.getByRole("button", { name: "关闭设置" });
        // Hold a real action down, then release over the noninteractive title to avoid closing.
        await close.hover();
        await page.mouse.down();
        try {
          expect(await close.evaluate(node => node.matches(":active"))).toBe(true);
          await measure(section, "pressed");
        } finally {
          await dialog.locator(".settings-overlay__title").hover();
          await page.mouse.up();
        }
        await page.mouse.move(0, 0);
        await close.focus();
        const seen = new Set<number>();
        for (let index = 0; index < 100 && seen.size < count; index++) {
          await page.keyboard.press("Tab");
          const focused = await buttons.evaluateAll(nodes => nodes.findIndex(node => node === document.activeElement));
          if (focused !== -1) {
            expect(await buttons.nth(focused).evaluate(node => node.matches(":focus-visible"))).toBe(true);
            seen.add(focused);
            await measure(section, `keyboard-${focused}`);
          }
        }
        expect(seen.size).toBe(count);
      }
    } finally {
      await page.close();
    }
  }, 120_000);

  // ISS-UX-26: fixed external dimensions, independent content scroll and actual browser geometry.
  test.each([{ width: 1280, height: 820 }, { width: 960, height: 640 }])("设置外框尺寸固定与独立滚动 $width×$height", async (viewport) => {
    const page = await browser!.newPage({ viewport });
    try {
      await page.addInitScript(() => {
        let saved: unknown = {
          themePreference: "light", autoUpdateCheck: false, showReleaseLog: false,
          recentFiles: [{ name: "example.pdf", path: "/fixtures/example.pdf", lastOpenedAt: "2026-06-01T00:00:00.000Z" }],
        };
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command.startsWith("plugin:event|")) return 1;
              if (command === "read_app_settings") return saved;
              if (command === "write_app_settings") return (saved = args.settings);
              throw new Error("unexpected fixture IPC");
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        });
      });
      await page.route("**/*", route => route.request().url().startsWith(previewUrl) ? route.continue() : route.abort());
      await page.goto(previewUrl);
      await page.getByTestId("welcome-recent-tile").first().waitFor();
      const settings = page.getByRole("button", { name: "设置", exact: true });
      await settings.click();
      const dialog = page.getByRole("dialog");
      const panel = dialog.getByTestId("settings-panel");
      const directory = await mkdtemp(resolve(tmpdir(), "faropdf-settings-layout-"));
      const fixedBounds = { x: (viewport.width - 744) / 2, y: (viewport.height - 600) / 2, width: 744, height: 600 };
      for (const section of ["常规", "阅读", "OCR 服务", "快捷键", "关于"]) {
        await dialog.getByRole("tab", { name: section, exact: true }).click();
        const content = dialog.getByRole("tabpanel", { name: section });
        await content.locator(".settings-section").waitFor();
        const bounds = await panel.boundingBox();
        const header = await panel.locator(".settings-overlay__header").boundingBox();
        const nav = await panel.getByRole("tablist").boundingBox();
        const body = await content.boundingBox();
        expect(bounds).not.toBeNull(); expect(header).not.toBeNull(); expect(nav).not.toBeNull(); expect(body).not.toBeNull();
        expect(bounds).toEqual(fixedBounds);
        const rect = await panel.evaluate(el => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        });
        expect(rect).toEqual(fixedBounds);
        expect(await dialog.locator(".settings-recent").count()).toBe(0);
        expect(await dialog.getByText("example.pdf", { exact: true }).count()).toBe(0);
        expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
        expect(header!.y + header!.height).toBeLessThanOrEqual(body!.y + 1);
        expect(nav!.x + nav!.width).toBeLessThanOrEqual(body!.x + 1);
        expect(body!.width).toBeGreaterThan(450);
        const metrics = await content.evaluate((el) => ({
          clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight, scrollTop: el.scrollTop,
          title: getComputedStyle(el.querySelector(".settings-section__title")!).fontSize,
          hint: getComputedStyle(el.querySelector(".settings-section__hint")!).fontSize,
          controls: Array.from(el.querySelectorAll(".settings-field input:not([type=checkbox]), .settings-field select"), node => node.getBoundingClientRect().height).filter(height => height > 0),
          actions: Array.from(el.querySelectorAll(".settings-action-button"), node => node.getBoundingClientRect().height).filter(height => height > 0),
        }));
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
        expect(metrics.scrollTop).toBe(0);
        expect(metrics.title).toBe("16px"); expect(metrics.hint).toBe("12px");
        for (const height of metrics.controls) expect(height).toBeCloseTo(34, 0);
        for (const height of metrics.actions) expect(height).toBeGreaterThanOrEqual(34);
        if (section === "常规" || section === "OCR 服务") {
          const screenshot = resolve(directory, `settings-${section === "常规" ? "general" : "ocr"}-${viewport.width}x${viewport.height}.png`);
          await panel.screenshot({ path: screenshot, animations: "disabled" });
          console.log("[settings layout screenshot]", screenshot);
        }
        if (section === "OCR 服务") {
          const engines = content.getByRole("radio");
          expect(await engines.count()).toBe(3);
          expect(await content.getByRole("radio", { name: "RapidOCR（本机）" }).isChecked()).toBe(true);
          expect(await content.locator("details").evaluate(el => (el as HTMLDetailsElement).open)).toBe(false);
          const localConfig = await content.getByLabel("本机环境状态").boundingBox();
          const localBody = await content.boundingBox();
          expect(localConfig).not.toBeNull();
          expect(localConfig!.y).toBeGreaterThanOrEqual(localBody!.y - 1);
          expect(localConfig!.y + localConfig!.height).toBeLessThanOrEqual(localBody!.y + localBody!.height + 1);
          for (const engine of ["PaddleOCR", "MinerU"]) {
            await content.getByRole("radio", { name: engine }).check();
            await content.getByRole("region", { name: `${engine} 配置` }).waitFor();
            const bodyBounds = await content.boundingBox();
            const currentConfig = content.getByRole("region", { name: `${engine} 配置` });
            const majorControls = [content.locator(".settings-ocr-engines"), currentConfig.getByLabel(`${engine} 服务地址`),
              currentConfig.getByLabel(`${engine} API Key（存入钥匙串）`), currentConfig.getByRole("button", { name: "保存服务配置" })];
            for (const locator of majorControls) {
              const rect = await locator.boundingBox();
              expect(rect).not.toBeNull();
              expect(rect!.y).toBeGreaterThanOrEqual(bodyBounds!.y - 1);
              expect(rect!.y + rect!.height).toBeLessThanOrEqual(bodyBounds!.y + bodyBounds!.height + 1);
            }
            expect(await content.evaluate(el => el.scrollTop)).toBe(0);
            expect(await panel.boundingBox()).toEqual(fixedBounds);
            await expect.poll(async () => page.evaluate(async () => {
              const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string) => Promise<{defaultOcrProviderId: string; ocrProviders: Array<{id: string; enabled: boolean}>}> } }).__TAURI_INTERNALS__;
              const settings = await host.invoke("read_app_settings");
              return { id: settings.defaultOcrProviderId, enabled: settings.ocrProviders.find(p => p.id === settings.defaultOcrProviderId)?.enabled };
            })).toEqual({ id: engine.toLowerCase(), enabled: false });
            const screenshot = resolve(directory, `settings-ocr-${engine.toLowerCase()}-${viewport.width}x${viewport.height}.png`);
            await panel.screenshot({ path: screenshot, animations: "disabled" });
            console.log("[settings OCR screenshot]", screenshot);
          }
          await content.getByRole("radio", { name: "RapidOCR（本机）" }).check();
        }
        if (section === "快捷键") {
          expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
          await content.focus();
          await page.keyboard.press("PageDown");
          await page.waitForFunction(() => document.querySelector('.settings-overlay__content')!.scrollTop > 0);
          const moved = await content.evaluate(el => el.scrollTop);
          expect(moved).toBeGreaterThan(0);
          expect(await panel.locator(".settings-overlay__header").boundingBox()).toEqual(header);
          expect(await panel.getByRole("tablist").boundingBox()).toEqual(nav);
          expect(await panel.boundingBox()).toEqual(fixedBounds);
          await page.keyboard.press("Tab");
          expect(await dialog.getByRole("button", { name: "关闭设置" }).evaluate(el => el === document.activeElement)).toBe(true);
        }
      }
      // Resize the open portal; preserve the same 16 px margins in both directions.
      await page.setViewportSize({ width: 720, height: 500 });
      const compact = dialog.getByTestId("settings-panel");
      await compact.locator(".settings-overlay__topnav").waitFor();
      const compactHeader = await compact.locator(".settings-overlay__header").boundingBox();
      const compactNav = await compact.getByRole("tablist").boundingBox();
      const compactBody = await compact.getByRole("tabpanel").boundingBox();
      expect(compactHeader!.y + compactHeader!.height).toBeLessThanOrEqual(compactNav!.y + 1);
      expect(compactNav!.y + compactNav!.height).toBeLessThanOrEqual(compactBody!.y + 1);
      const compactBounds = { x: 16, y: 16, width: 688, height: 468 };
      expect(await compact.boundingBox()).toEqual(compactBounds);
      for (const section of ["常规", "阅读", "OCR 服务", "快捷键", "关于"]) {
        await compact.getByRole("tab", { name: section, exact: true }).click();
        await compact.getByRole("tabpanel", { name: section }).locator(".settings-section").waitFor();
        expect(await compact.boundingBox()).toEqual(compactBounds);
      }
      await page.setViewportSize(viewport);
      await compact.locator(".settings-overlay__nav").waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(await settings.evaluate(el => el === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("ISS-UX-21 目录控件绑定实际读者状态、触发与原有快捷键守卫", async () => {
    const page = await browser!.newPage({ viewport: { width: 1280, height: 840 } });
    try {
      await page.goto(previewUrl);
      const control = (id: string) => page.locator(`[data-command-id="${id}"]`);
      const toolbar = page.getByTestId("app-toolbar");
      const current = (num: number) => page.waitForFunction((n) =>
        document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === String(n), num);
      const zoom = (percent: string) => page.waitForFunction((value) =>
        document.querySelector(".zoom-control")?.textContent === value, percent);
      const docControls = ["view-summary", "view-add-bookmark", "go-back", "go-forward", "go-previous-page",
        "go-page-number", "go-next-page", "view-zoom-preset", "view-zoom-in", "view-zoom-out",
        "view-fit-page", "view-actual-size", "view-mode-select", "view-rotate-counterclockwise",
        "view-rotate-clockwise"];
      for (const id of docControls) {
        const item = toolbar.locator(`[data-command-id="${id}"]`);
        expect(await item.count(), id).toBe(1);
        expect(await item.isDisabled(), id).toBe(true);
      }
      expect(await control("document-tools").count()).toBe(0);
      const bytes = await createReadingSample();
      await page.getByTestId("welcome-file-input").setInputFiles({ name: "catalog-fixture.pdf", mimeType: "application/pdf", buffer: bytes });
      await page.locator(".pdf-page-link").waitFor();
      await current(1);
      expect(await control("go-previous-page").isDisabled()).toBe(true);
      expect(await control("go-back").isDisabled()).toBe(true);
      expect(await control("go-forward").isDisabled()).toBe(true);
      for (const id of docControls.filter(id => !["go-previous-page", "go-back", "go-forward"].includes(id))) {
        expect(await control(id).isEnabled(), id).toBe(true);
      }
      await control("view-mode-select").selectOption("single");
      await page.waitForFunction(() => document.querySelector(".reader__viewport")?.getAttribute("data-view-mode") === "single");
      await control("go-next-page").click();
      await current(2);
      await control("go-previous-page").click();
      await current(1);
      await control("go-page-number").fill("3");
      await control("go-page-number").press("Enter");
      await current(3);
      expect(await control("go-next-page").isDisabled()).toBe(true);
      expect(await control("go-back").isEnabled()).toBe(true);
      await control("go-back").click();
      await current(1);
      expect(await control("go-forward").isEnabled()).toBe(true);
      await control("go-forward").click();
      await current(3);
      await control("view-add-bookmark").click();
      await page.getByRole("button", { name: "移除当前页书签" }).waitFor();
      await control("view-add-bookmark").click();
      await page.getByRole("button", { name: "添加当前页书签" }).waitFor();
      await control("view-summary").click();
      await page.getByTestId("reader-navigation-panel").waitFor();
      await control("view-summary").click();
      await page.getByTestId("reader-navigation-panel").waitFor({ state: "hidden" });
      await control("view-zoom-preset").selectOption("1");
      await zoom("100%");
      await control("view-zoom-in").click();
      await zoom("110%");
      await control("view-zoom-out").click();
      await zoom("100%");
      await control("view-zoom-preset").selectOption("4");
      await zoom("400%");
      expect(await control("view-zoom-in").isDisabled()).toBe(true);
      await control("view-zoom-preset").selectOption("fit-page");
      expect(await control("view-fit-page").isEnabled()).toBe(true);
      await page.waitForFunction(() => document.querySelector(".zoom-control")?.textContent !== "400%");
      await control("view-zoom-preset").selectOption("1");
      await zoom("100%");
      await control("view-rotate-clockwise").click();
      await page.locator('.pdf-page[data-page-number="3"][data-rotation="90"]').waitFor();
      await control("view-rotate-counterclockwise").click();
      await page.locator('.pdf-page[data-page-number="3"][data-rotation="0"]').waitFor();
      await control("document-tools").click();
      await page.getByRole("button", { name: "扫描与 OCR", exact: false }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "扫描与 OCR", exact: false }).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Control+Equal");
      await page.keyboard.press("Alt+ArrowLeft");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await zoom("100%");
      await current(3);
      const titlebar = page.getByTestId("document-titlebar");
      const addTab = titlebar.locator('[data-command-id="file-new-workspace"]');
      expect(await addTab.isEnabled()).toBe(true);
      await addTab.click();
      await page.getByTestId("welcome-dropzone").waitFor();
      await titlebar.getByRole("tab", { name: "catalog-fixture.pdf" }).click();
      await current(3);
      const close = titlebar.getByRole("button", { name: "关闭当前 PDF" });
      expect(await close.getAttribute("data-command-id")).toBe("file-close-tab");
      await close.click();
      await page.getByTestId("welcome-dropzone").waitFor();
    } finally { await page.close(); }
  }, 120_000);

  test("目录与内部链接可返回，旋转缩放后仍对齐，书签重开可用且不串卷", async () => {
    const bytes = await createReadingSample();
    const page = await browser!.newPage({ viewport: { width: 960, height: 680 }, deviceScaleFactor: 2 });
    try {
      const openSample = () => page.getByTestId("welcome-file-input").setInputFiles({
        name: "jump.pdf", mimeType: "application/pdf", buffer: bytes,
      });
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const current = (pageNumber: number) => page.waitForFunction((num) =>
        document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === String(num), pageNumber);
      await page.goto(previewUrl);
      await openSample();
      const link = page.locator(".pdf-page-link");
      await link.waitFor();
      expect(await link.count()).toBe(1);
      expect(await link.getAttribute("aria-label")).toBe("跳到第 3 页");
      await page.keyboard.press("Control+0");
      await button("顺时针旋转").click();
      await button("放大").click();
      const check = await link.evaluate((node) => {
        const r = node.getBoundingClientRect();
        const parent = node.closest(".page-container")!.getBoundingClientRect();
        return [r.x - parent.x, r.y - parent.y, r.width, r.height];
      });
      // 400 × 600 页面，顺时针后 (448, 40, 22, 120)，再放大至 110%。
      [448, 40, 22, 120].forEach((value, i) => expect(Math.abs(check[i] - value * 1.1)).toBeLessThan(1));
      await link.click();
      await current(3);
      await page.keyboard.press("Meta+d");
      await button("移除当前页书签").waitFor();
      await button("返回上一处").click();
      await current(1);
      await button("缩略图与大纲").click();
      await page.getByRole("tab", { name: "大纲" }).click();
      await page.getByRole("button", { name: /Second section/ }).click();
      await current(2);
      await page.getByRole("tab", { name: "书签" }).click();
      await button("跳到书签第 3 页").click();
      await current(3);
      await button("关闭当前 PDF").click();
      await page.getByTestId("welcome-file-input").setInputFiles(REFERENCE_PDF);
      await current(1);
      await button("添加当前页书签").waitFor();
      await button("缩略图与大纲").click();
      await page.getByRole("tab", { name: "书签" }).click();
      expect(await button("跳到书签第 3 页").count()).toBe(0);
      await button("关闭当前 PDF").click();
      await openSample();
      await current(3);
      await button("移除当前页书签").waitFor();
      await button("缩略图与大纲").click();
      await page.getByRole("tab", { name: "书签" }).click();
      await button("删除第 3 页书签").click();
      await button("添加当前页书签").waitFor();
      await button("关闭当前 PDF").click();
      await openSample();
      await current(3);
      await button("添加当前页书签").waitFor();
      const stored = await page.evaluate(() => Object.entries(localStorage)
        .filter(([key]) => key.startsWith("faropdf:bookmark-sidecar:")).map(([, value]) => JSON.parse(value)));
      expect(stored).toHaveLength(1);
      expect(stored[0].bookmarks).toEqual([]);
      expect(JSON.stringify(stored)).not.toContain("jump.pdf");
    } finally {
      await page.close();
    }
  }, 90_000);
});
