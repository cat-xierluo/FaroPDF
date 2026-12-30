#!/usr/bin/env node
// @ts-check
/**
 * ISS-RDR-01 连续阅读虚拟化验收 fixture：5 页与 20 页 A4、带真实文字层。
 *
 * 目的：给「连续模式从第 1 页滚到最后一页」的滚动 / 跳页 / 缩放矩阵提供
 * 程序化、确定性的多页 PDF（tests/e2e/continuous-scroll.test.ts 的几何
 * 集成断言 + scripts/verify-continuous-scroll.mjs 的 production preview
 * Playwright 断言共用）。
 *
 * 设计取舍（与 tests/fixtures/expert/generate.mjs 同约定）：
 *  - pdf-lib 内置 Helvetica（标准 14 字体，不嵌字节、确定性输出）；
 *  - 每页中央大号 `PAGE NN` 唯一可检索 token——搜索跳页验收（1→10→2 经
 *    同一 scroll-to-page 入口）靠它把激活命中钉到指定页；
 *  - A4 595×842pt：100% UI 缩放（×1.728 固定倍率）页高 ≈1455px，重现任务卡
 *    根因里「页高 > 视口高」的高倍缩放几何；50% ≈727px / 200% ≈2910px；
 *  - 页脚 `Continuous Scroll Fixture · Page N of N` 便于缩略图与视觉核对；
 *  - 脚本可重复运行（覆盖既有文件），无随机种子。
 *
 * 范围：只写 tests/fixtures/reader/continuous-5p.pdf 与 continuous-20p.pdf。
 * 该路径不在 .gitignore 排除范围（仅 tests/fixtures/ocr/*.pdf 被排除），产物入仓。
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PAGE_WIDTH = 595; // A4 width in points
const PAGE_HEIGHT = 842; // A4 height in points

const INK = rgb(0.07, 0.09, 0.11);
const MUTED = rgb(0.4, 0.43, 0.48);
const RULE = rgb(0.72, 0.74, 0.78);

/** 导出给测试内 ensure 步骤复用（spawn 白名单不含裸 node 的环境）。 */
export const CONTINUOUS_FIXTURES = [
  { fileName: "continuous-5p.pdf", pageCount: 5 },
  { fileName: "continuous-20p.pdf", pageCount: 20 },
];

function pad2(value) {
  return String(value).padStart(2, "0");
}

function buildPage(pdfDoc, fonts, pageNo, pageCount) {
  const page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const { font, bold } = fonts;

  // 页眉：fixture 标识 + 分隔线
  const header = "CONTINUOUS SCROLL FIXTURE";
  const headerWidth = bold.widthOfTextAtSize(header, 10);
  page.drawText(header, {
    x: (PAGE_WIDTH - headerWidth) / 2,
    y: PAGE_HEIGHT - 48,
    size: 10,
    font: bold,
    color: MUTED,
  });
  page.drawRectangle({
    x: 56,
    y: PAGE_HEIGHT - 60,
    width: PAGE_WIDTH - 112,
    height: 1,
    color: RULE,
  });

  // 页面中央大号页码 token：视觉主体 + 搜索唯一命中（PAGE 07 等）
  const token = `PAGE ${pad2(pageNo)}`;
  const tokenSize = 64;
  const tokenWidth = bold.widthOfTextAtSize(token, tokenSize);
  page.drawText(token, {
    x: (PAGE_WIDTH - tokenWidth) / 2,
    y: PAGE_HEIGHT / 2 - tokenSize / 2,
    size: tokenSize,
    font: bold,
    color: INK,
  });
  const sub = `of ${pageCount} pages  ·  A4 595 x 842 pt`;
  const subWidth = font.widthOfTextAtSize(sub, 11);
  page.drawText(sub, {
    x: (PAGE_WIDTH - subWidth) / 2,
    y: PAGE_HEIGHT / 2 - tokenSize / 2 - 28,
    size: 11,
    font,
    color: MUTED,
  });

  // 与滚动几何相关的段落块：等距横线给出视觉滚动参照（每页 12 条）
  let ruleY = 120;
  for (let i = 0; i < 12; i++) {
    page.drawRectangle({
      x: 96,
      y: ruleY,
      width: PAGE_WIDTH - 192,
      height: 1,
      color: RULE,
    });
    ruleY += 28;
  }

  // 页脚：页码与总数（缩略图 / 视觉核对）
  const footer = `Continuous Scroll Fixture  ·  Page ${pageNo} of ${pageCount}`;
  const footerWidth = font.widthOfTextAtSize(footer, 9);
  page.drawText(footer, {
    x: (PAGE_WIDTH - footerWidth) / 2,
    y: 36,
    size: 9,
    font,
    color: MUTED,
  });
  return page;
}

/** 构建单个 fixture 的 PDF 字节（确定性）。 */
export async function buildContinuousFixture(pageCount) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Continuous Scroll Fixture (${pageCount} pages, ISS-RDR-01)`);
  pdfDoc.setSubject("Deterministic multi-page A4 fixture for continuous-scroll virtualization acceptance");
  pdfDoc.setProducer("tests/fixtures/reader/generate-continuous.mjs");
  pdfDoc.setCreator("faropdf-rdr01");
  pdfDoc.setCreationDate(new Date("2026-08-29T00:00:00Z"));
  pdfDoc.setModificationDate(new Date("2026-08-29T00:00:00Z"));

  const fonts = {
    font: await pdfDoc.embedFont(StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
  };
  for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
    buildPage(pdfDoc, fonts, pageNo, pageCount);
  }
  if (pdfDoc.getPageCount() !== pageCount) {
    throw new Error(`页数校验失败：期望 ${pageCount}，实际 ${pdfDoc.getPageCount()}`);
  }
  return pdfDoc.save({ useObjectStreams: false });
}

async function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  for (const { fileName, pageCount } of CONTINUOUS_FIXTURES) {
    const outputPath = join(scriptDir, fileName);
    const bytes = await buildContinuousFixture(pageCount);
    await writeFile(outputPath, bytes);
    process.stdout.write(
      `wrote ${outputPath} (${bytes.byteLength} bytes, ${pageCount} pages, A4 ${PAGE_WIDTH}x${PAGE_HEIGHT}pt, text-layer via StandardFonts)\n`,
    );
  }
}

// 直接执行时写盘；被 import 时只导出 builder（测试内 ensure 复用）。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`generate failed: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
