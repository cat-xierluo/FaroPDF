import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import type { Locator, Page } from "playwright";
import { expect } from "vitest";
import { createScanFixture } from "../fixtures/ocr/generate-scan-fixture.mjs";
import { createMixedChineseSample, createReadingSample } from "./readingSample";

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true });
const click = (root: Page | Locator, name: string) => button(root, name).click();
const paint = (page: Page) => page.evaluate(async () => {
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
});

async function checkRows(page: Page, board = false) {
  const region = board ? page.locator(".page-board") : page.locator(".reading-shell");
  const rows = board
    ? ["[data-testid=board-titlebar]", ".board-top", ".board-controls"]
    : ["[data-testid=document-titlebar]", ".toolbar", ".review-bar"];
  await region.locator(rows[2]).waitFor();
  await paint(page);
  const measured = await region.evaluate((root, selectors) => selectors.map(selector => {
    const el = root.querySelector(selector)!;
    const rect = el.getBoundingClientRect();
    return [rect.top, rect.height, el.scrollWidth - el.clientWidth];
  }), rows);
  expect(measured).toEqual([[0, 40, 0], [40, 40, 0], [80, 42, 0]]);
  expect(await region.locator(rows[0]).locator(".document-tab__name").textContent()).toBe("同名.pdf");
  expect(await region.locator(rows[1]).textContent()).not.toContain("同名.pdf");
}

async function open(page: Page, buffer: Buffer) {
  await page.getByTestId("welcome-file-input").setInputFiles({ name: "同名.pdf", mimeType: "application/pdf", buffer });
  await page.locator('.review-layer[data-ready="true"]').first().waitFor();
  await page.locator(".pdf-text-layer span").first().waitFor();
  await paint(page);
}

async function download(page: Page, root: Page | Locator, label: string) {
  const [item] = await Promise.all([page.waitForEvent("download"), click(root, label)]);
  const path = await item.path();
  if (!path) throw new Error("未生成文件");
  return readFile(path);
}

async function darkInk(page: Page, clip: NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>) {
  const data = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] * .21 + pixels[i + 1] * .72 + pixels[i + 2] * .07 < 85) dark++;
    }
    return dark;
  }, data);
}

/** 复用首版生产预览。真实指针、真实 worker 和浏览器下载，不注入业务状态。 */
export async function exerciseReview(page: Page) {
  const logs: string[] = [], urls: string[] = [];
  page.on("pageerror", e => logs.push(e.name));
  page.on("request", r => urls.push(r.url()));
  page.on("console", m => { if (/failed to decode downloaded font|ots parsing error/i.test(m.text())) logs.push(m.text()); });
  const sample = await createMixedChineseSample();
  await open(page, sample);
  const title = page.locator(".pdf-text-layer span").filter({ hasText: "全文检索目录" }).first();
  const paper = page.locator(".pdf-page .page-container").first();
  const pageBox = (await paper.boundingBox())!;
  const box = (await title.boundingBox())!;
  expect(Math.abs(box.width - pageBox.width * 144 / 400)).toBeLessThan(2);
  const ink = await darkInk(page, box);
  expect(ink).toBeGreaterThan(60);
  await page.mouse.move(box.x + 1, box.y + box.height * .48);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height * .48, { steps: 10 });
  await page.mouse.up();
  const originalSelection = await page.evaluate(() => {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    return {
      start: range.startOffset, end: range.endOffset,
      text: range.toString(), startLength: range.startContainer.textContent?.length,
      endLength: range.endContainer.textContent?.length,
      rangeRects: Array.from(range.getClientRects(), r => r.toJSON()),
    };
  });
  const pop = page.locator(".review-pop"), properties = page.getByRole("complementary", { name: "批注属性" });
  await click(pop, "加批注");
  await page.getByLabel("批注内容").fill("回查原件");
  await click(properties, "绿色");
  await click(properties, "保存批注");
  const rect = paper.locator('[data-mark-type="highlight"] rect').first();
  await rect.waitFor();
  await page.keyboard.press("Escape");
  await paint(page);
  // Saving and closing the properties panel can preserve the reading anchor
  // at a different scrollTop in fit-width. Measure the same title again,
  // not the stale pre-panel viewport rectangle (which can now be blank).
  const currentBox = (await title.boundingBox())!;
  const currentReader = (await page.locator("main.reader").boundingBox())!;
  expect(Math.abs(currentBox.width - box.width)).toBeLessThan(2);
  expect(Math.abs(currentBox.height - box.height)).toBeLessThan(2);
  expect(currentBox.x).toBeGreaterThanOrEqual(currentReader.x);
  expect(currentBox.y).toBeGreaterThanOrEqual(currentReader.y);
  expect(currentBox.x + currentBox.width).toBeLessThanOrEqual(currentReader.x + currentReader.width);
  expect(currentBox.y + currentBox.height).toBeLessThanOrEqual(currentReader.y + currentReader.height);
  expect(await darkInk(page, currentBox)).toBeGreaterThan(ink * .85);
  async function aligned() {
    await paint(page);
    // 缩放时文字层异步重建，等待真实对齐（保留 2px 上限）。
    try {
      await page.waitForFunction(() => {
        const target = Array.from(document.querySelectorAll(".pdf-text-layer span"))
          .find(el => el.textContent?.includes("全文检索目录"));
        const mark = document.querySelector(".pdf-page .page-container [data-mark-type=highlight] rect");
        if (!target || !mark) return false;
        const a = target.getBoundingClientRect(), b = mark.getBoundingClientRect();
        return (["x", "y", "width", "height"] as const).every(key => Math.abs(a[key] - b[key]) < 2);
      }, undefined, { timeout: 5000 });
    } catch (error) {
      const detail = await page.evaluate(() => {
        const target = Array.from(document.querySelectorAll(".pdf-text-layer span"))
          .find(el => el.textContent?.includes("全文检索目录"));
        const mark = document.querySelector(".pdf-page .page-container [data-mark-type=highlight] rect");
        const paper = document.querySelector(".pdf-page .page-container");
        const style = target ? getComputedStyle(target) : null;
        return {
          target: target?.getBoundingClientRect().toJSON(),
          mark: mark?.getBoundingClientRect().toJSON(),
          paper: paper?.getBoundingClientRect().toJSON(),
          rotation: target?.closest(".pdf-text-layer")?.getAttribute("data-main-rotation"),
          markGeometry: mark ? ["x", "y", "width", "height"].map(k => mark.getAttribute(k)) : null,
          font: style ? { size: style.fontSize, lineHeight: style.lineHeight, transform: style.transform } : null,
        };
      });
      throw new Error(`高亮几何超出2px：${JSON.stringify({ originalSelection, detail })}`, { cause: error });
    }
    const target = (await title.boundingBox())!, mark = (await rect.boundingBox())!;
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(target[key] - mark[key]), `高亮 ${key} 对齐`).toBeLessThan(2);
    }
  }
  await aligned();
  await click(page, "顺时针旋转");
  await paper.locator('.pdf-text-layer[data-main-rotation="90"] span').filter({ hasText: "全文检索目录" }).first().waitFor();
  const rotatedWidth = (await paper.boundingBox())!.width;
  const priorZoom = await page.locator(".zoom-control").innerText();
  await click(page, "放大");
  await page.waitForFunction(({ width, zoom }) => {
    const paper = document.querySelector(".pdf-page .page-container");
    const level = document.querySelector(".zoom-control");
    return !!paper?.querySelector('.pdf-text-layer[data-main-rotation="90"] span') &&
      paper.getBoundingClientRect().width > width + 1 && level?.textContent?.trim() !== zoom.trim();
  }, { width: rotatedWidth, zoom: priorZoom }, { timeout: 5000 });
  await aligned();
  const rotatedPaper = (await paper.boundingBox())!;
  const rotatedTitle = (await title.boundingBox())!;
  expect(Math.abs(rotatedTitle.height - rotatedPaper.height * 144 / 400),
    "旋转后文字层 advance 仍应对应 PDF 原始宽度").toBeLessThan(2);
  await click(page, "逆时针旋转");
  await click(page, "批注");
  await click(page, "批注汇总");
  const bar = page.locator(".review-bar"), summary = page.locator(".review-summary");
  await checkRows(page);
  await click(bar, "高亮");
  const green = button(properties, "绿色");
  expect(await button(bar, "绿色").count()).toBe(0);
  expect(await green.boundingBox()).toMatchObject({ width: 24, height: 24 });
  expect(await green.locator("span").boundingBox()).toMatchObject({ width: 16, height: 16 });
  await green.click({ position: { x: 2, y: 12 } });
  expect(await green.getAttribute("aria-pressed")).toBe("true");
  const entries = summary.locator(".review-entry");
  await click(bar, "撤销批注");
  await entries.waitFor({ state: "detached" });
  await click(bar, "重做批注");
  await entries.waitFor();
  expect(await entries.innerText()).toContain("回查原件");
  expect(await entries.locator("q").innerText()).toContain("全文检索目录");
  await click(bar, "文本框");
  const area = (await paper.boundingBox())!;
  const lines = "核对纸面文本的实际换行与导出的批注全文。\n最后一行也必须显示";
  await page.mouse.click(area.x + area.width * .3, area.y + area.height * .58);
  await page.getByLabel("批注内容").fill(lines);
  await click(properties, "保存批注");
  const visible = paper.locator('[data-mark-type="textbox"] text');
  await visible.last().waitFor();
  expect((await visible.allTextContents()).join("")).toBe(lines.replace("\n", ""));
  await page.getByLabel("批注类型").selectOption("highlight");
  await page.getByLabel("筛选颜色").selectOption("#89DD9C");
  await page.getByLabel("搜索批注").fill("回查");
  expect(await entries.count()).toBe(1);
  const field = page.locator('input[aria-label="页码"]');
  await field.fill("3");
  await field.press("Enter");
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === "3");
  await entries.click();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="页码"]')?.value === "1");
  expect(urls.some(url => /writer-engine|PageBoard|\.otf$/.test(url))).toBe(false);
  await click(summary, "导出汇总");
  const md = (await download(page, summary, "Markdown 汇总")).toString("utf8");
  expect(md).toContain("回查原件");
  expect(md).not.toContain("最后一行");
  await click(summary, "清除筛选");
  await click(summary, "导出汇总");
  const digest = await download(page, summary, "PDF 汇总");
  const copy = await download(page, summary, "另存批注副本");
  expect(urls.some(url => url.includes("writer-engine"))).toBe(true);
  expect((await PDFDocument.load(new Uint8Array(copy))).getPage(0).node.Annots()?.size()).toBe(2);
  await click(page, "关闭当前 PDF");
  await open(page, await createReadingSample());
  await click(page, "批注汇总");
  await summary.getByText("还没有批注").waitFor();
  await click(page, "关闭当前 PDF");
  await open(page, sample);
  await click(page, "批注汇总");
  await entries.nth(1).waitFor();
  expect(await entries.locator("small").count()).toBe(0);
  await click(page, "关闭当前 PDF");
  await open(page, copy);
  await click(page, "批注汇总");
  await entries.nth(1).waitFor();
  expect(await entries.locator("small").count()).toBe(2);
  expect(await summary.innerText()).toContain("最后一行");
  await click(page, "关闭当前 PDF");
  await open(page, digest);
  expect(await page.locator(".pdf-text-layer").first().textContent()).toContain("回查原件");
  expect(logs).toEqual([]);
}

/** 真实浏览器门禁：960px 双栏下的属性位置、命中与键盘折叠。 */
export async function exercisePropertyLayout(page: Page) {
  await open(page, await createReadingSample());
  await click(page, "批注");
  await click(page, "批注汇总");
  const bar = page.getByRole("toolbar", { name: "批注工具" });
  const navigation = page.getByTestId("reader-navigation-panel");
  const main = page.locator(".reading-workspace__main");
  const properties = page.getByRole("complementary", { name: "批注属性" });
  await paint(page);
  const before = (await bar.boundingBox())!;
  const wide = (await main.boundingBox())!;
  await bar.getByLabel("选择形状工具").selectOption("rectangle");
  await properties.waitFor();
  await paint(page);
  const top = (await bar.boundingBox())!, left = (await navigation.boundingBox())!;
  const center = (await main.boundingBox())!, right = (await properties.boundingBox())!;
  expect(top).toEqual(before);
  expect(left.x + left.width).toBeLessThanOrEqual(center.x + 1);
  expect(center.x + center.width).toBeLessThanOrEqual(right.x + 1);
  expect(top.y + top.height).toBeLessThanOrEqual(right.y + 1);
  expect(center.width).toBeLessThan(wide.width);
  expect(right.x + right.width).toBeLessThanOrEqual(960);
  expect(await bar.getByLabel("线宽").count()).toBe(0);
  await properties.getByLabel("线宽").selectOption("5");
  await properties.getByRole("button", { name: "折叠批注属性" }).focus();
  await page.keyboard.press("Enter");
  expect(await properties.getByRole("button", { name: "展开批注属性" }).getAttribute("aria-expanded")).toBe("false");
  await paint(page);
  expect((await properties.boundingBox())!.width).toBeLessThan(right.width);
  expect((await main.boundingBox())!.width).toBeGreaterThan(center.width);
  await properties.getByRole("button", { name: "展开批注属性" }).focus();
  await page.keyboard.press("Enter");
  expect(await properties.getByLabel("线宽").inputValue()).toBe("5");
  await click(bar, "选择与移动");
  await properties.waitFor({ state: "detached" });
}

export async function exerciseThinStroke(page: Page) {
  const { bytes } = await createScanFixture();
  await page.getByTestId("welcome-file-input").setInputFiles({
    name: "scan-only-sample.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  const paper = page.locator('.pdf-page[data-page-number="1"] .page-container');
  await paper.locator('.review-layer[data-ready="true"]').waitFor();
  expect(await paper.locator(".pdf-text-layer span").count()).toBe(0);
  await click(page, "批注");
  const bar = page.locator(".review-bar");
  await bar.getByLabel("选择形状工具").selectOption("rectangle");
  await paint(page);
  const { x, y, width, height } = (await paper.boundingBox())!;
  const drag = async (left: number, top: number, dx: number, dy: number) => {
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(left + dx, top + dy, { steps: 12 });
    await page.mouse.up();
    await paint(page);
  };
  await drag(x + width * .38, y + height * .34, width * .25, height * .12);
  const outline = paper.locator('[data-mark-type="rectangle"] rect').first();
  await outline.waitFor();
  await click(bar, "选择与移动");
  await paint(page);
  const before = (await outline.boundingBox())!;
  await drag(before.x + before.width / 2, before.y - 2, 37, 35);
  const after = (await outline.boundingBox())!;
  expect(Math.abs(after.x - before.x - 37)).toBeLessThan(1.4);
  expect(Math.abs(after.y - before.y - 35)).toBeLessThan(1.4);
  await click(bar, "橡皮擦");
  await page.mouse.click(after.x + after.width / 2, after.y + after.height / 2);
  expect(await outline.count()).toBe(1);
  await page.mouse.click(after.x + after.width / 2, after.y + 2);
  await outline.waitFor({ state: "detached" });
  await click(bar, "撤销批注");
  await outline.waitFor();
}

export async function exerciseBoard(page: Page) {
  const sample = await createReadingSample();
  await open(page, sample);
  const board = page.locator(".page-board");
  const cards = board.locator(".sheet-card");
  const state = () => cards.evaluateAll(nodes => nodes.map(el => [
    el.getAttribute("data-original"), el.getAttribute("data-rotation"),
  ]));
  await click(page, "页面整理");
  await cards.first().locator("canvas").waitFor();
  await checkRows(page, true);
  await cards.nth(1).locator(".sheet-fit").click();
  await board.waitFor({ state: "detached" });
  await page.getByTestId("status-bar").getByText(/页码：\s*2\s*\/\s*3/).waitFor();
  expect(await page.getByRole("dialog", { name: "页面预览" }).count()).toBe(0);
  await click(page, "页面整理");
  await cards.nth(1).locator(".sheet-label").click();
  await click(board, "复制");
  await click(board, "粘贴");
  await click(board, "顺时针旋转所选页");
  const a = (await cards.nth(2).boundingBox())!, b = (await cards.first().boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * .2, b.y + b.height / 2, { steps: 15 });
  await page.mouse.up();
  expect(await state()).toEqual([["2", "90"], ["1", "0"], ["2", "0"], ["3", "0"]]);
  await click(board, "全选");
  expect(await button(board, "删除").isDisabled()).toBe(true);
  await page.keyboard.press("Backspace");
  expect(await cards.count()).toBe(4);
  await cards.nth(3).locator(".sheet-label").click();
  await click(board, "删除");
  expect(await cards.count()).toBe(3);
  await click(board, "撤销整理");
  expect(await cards.count()).toBe(4);
  await click(board, "重做整理");
  await click(board, "插入空白页");
  await board.getByLabel("选择插入文件").setInputFiles({
    name: "插入.pdf", mimeType: "application/pdf", buffer: await createMixedChineseSample(),
  });
  await cards.nth(6).waitFor();
  await board.getByLabel("选择页码范围").fill("1，3-4");
  await click(board, "选取");
  expect(await cards.evaluateAll(list => list.map(el => el.ariaSelected))).toEqual(
    ["true", "false", "true", "true", "false", "false", "false"]);
  // 只延迟写入线程的首次加载，稳定覆盖取消，随后使用同一整理稿真正提取。
  let release: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const downloads: string[] = [];
  const watch = (file: { suggestedFilename: () => string }) => downloads.push(file.suggestedFilename());
  page.on("download", watch);
  await page.context().route("**/assets/pdf-writer-engine-*.js", async route => {
    await hold;
    await route.continue();
  }, { times: 1 });
  try {
    const requested = page.context().waitForEvent("request", req => req.url().includes("pdf-writer-engine-"));
    await click(board, "提取");
    await requested;
    await click(board, "取消生成");
    await board.getByText("已取消生成，未写入文件").waitFor();
    expect(await cards.count()).toBe(7);
  } finally {
    release!();
    page.off("download", watch);
  }
  expect(downloads).toEqual([]);
  const part = await download(page, board, "提取");
  const partial = await PDFDocument.load(new Uint8Array(part));
  expect(partial.getPages().map(p => p.getRotation().angle)).toEqual([90, 0, 0]);
  const all = await download(page, board, "另存为新 PDF");
  expect((await PDFDocument.load(new Uint8Array(all))).getPageCount()).toBe(7);
  await click(board, "返回阅读");
  await click(page, "页面整理");
  expect(await cards.count()).toBe(7);
  await cards.first().locator(".sheet-label").click();
  await page.keyboard.press("Control+d");
  expect(await cards.count()).toBe(8);
  await click(board, "返回阅读");
  await page.getByRole("alertdialog").waitFor();
  expect(await cards.first().evaluate(node => !!node.closest("[inert]"))).toBe(true);
  await click(board, "放弃整理");
  await click(page, "页面整理");
  await cards.first().waitFor();
  expect(await state()).toEqual([["1", "0"], ["2", "0"], ["3", "0"]]);
  expect(await button(board, "撤销整理").isDisabled()).toBe(true);
  await click(board, "返回阅读");
  await click(page, "关闭当前 PDF");
  await open(page, all);
  expect(await page.locator(".pdf-text-layer").first().textContent()).toContain("Section 2");
  const first = (await page.locator(".pdf-page .page-container").first().boundingBox())!;
  expect(first.width).toBeGreaterThan(first.height);
}

export async function exerciseVolatile(page: Page) {
  await open(page, await createReadingSample());
  await click(page, "批注");
  const tools = page.locator(".review-bar"), properties = page.getByRole("complementary", { name: "批注属性" });
  await click(tools, "文本框");
  const paper = page.locator(".page-container").first();
  // The same physical paper point (.5, .6) may be below the viewport in
  // fit-width. Navigate the reader, not the PDF scale or the annotation point.
  await paper.evaluate(node => {
    const reader = node.closest<HTMLElement>("main.reader")!;
    const sheet = node.getBoundingClientRect(), view = reader.getBoundingClientRect();
    reader.scrollLeft += sheet.x + sheet.width * .5 - (view.x + reader.clientWidth / 2);
    reader.scrollTop += sheet.y + sheet.height * .6 - (view.y + reader.clientHeight / 2);
  });
  await paint(page);
  const point = await paper.evaluate(node => {
    const reader = node.closest<HTMLElement>("main.reader")!;
    const sheet = node.getBoundingClientRect(), view = reader.getBoundingClientRect();
    const x = sheet.x + sheet.width * .5, y = sheet.y + sheet.height * .6;
    const hit = document.elementFromPoint(x, y);
    return { x, y, visible: x >= view.left && x < view.left + reader.clientWidth &&
      y >= view.top && y < view.top + reader.clientHeight,
      reviewHit: !!hit && node.contains(hit) && !!hit.closest(".review-layer") };
  });
  expect(point.visible).toBe(true);
  expect(point.reviewHit).toBe(true);
  await page.mouse.click(point.x, point.y);
  const text = "未保存的批注原文。\n".repeat(75).trim();
  await page.getByLabel("批注内容").fill(text);
  await properties.getByRole("alert").waitFor();
  await page.mouse.click(5, 5);
  expect(await page.getByLabel("批注内容").inputValue()).toBe(text);
  await click(properties, "转为便笺");
  expect(await page.locator('[data-mark-type="note"]').count()).toBe(1);
  await click(page, "关闭当前 PDF");
  const dialog = page.getByRole("dialog", { name: "保护未保存的批注" });
  await click(dialog, "返回阅读");
  const bytes = await download(page, tools, "另存批注副本");
  await click(page, "关闭当前 PDF");
  await click(dialog, "放弃本次修改并关闭");
  await open(page, bytes);
  await click(page, "批注汇总");
  await page.locator(".review-entry small").waitFor();
  expect(await page.locator(".review-entry p").textContent()).toBe(text);
}
