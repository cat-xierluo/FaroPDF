#!/usr/bin/env node
// @ts-check
/**
 * 生成 ISS-PERF-01 性能基线弹药：20/300/1000 页 × 两类形态的合成 PDF。
 *
 * 背景：PERF-01 验收第一条要求「20/300/1000 页性能 fixture + 可重复采集脚本 +
 * main 基线数据」。本脚本只产 fixture（采集脚本见 scripts/perf/collect-baseline.mjs）。
 *
 * 设计取舍（与 scripts/build-rdr-fixtures.mjs 同一路数）：
 *  - 全部用仓内既有依赖 pdf-lib 程序生成，零新增依赖、零外部资产。
 *  - 两类形态：
 *      perf-text-*.pdf    纯文字页（全 A4 portrait），每页 ~16 行可检索文本；
 *      perf-mixed-*.pdf   混合尺寸页（A4P/A4L/Letter/A3P/Legal 五种循环），
 *                         同样带文字层——考察不同 viewport 宽高下的布局/渲染开销。
 *  - 文字层用 StandardFonts.Helvetica（无字体文件依赖，与 rdr/ocr fixture 一致）。
 *  - 每页含 `PAGE N / M` 页眉 + `PERF-MARKER-N` token（滚动/跳页断言用）；
 *    搜索锚词 `PERF-NEEDLE` 固定落在第 3、13、23…页（每 10 页一个）：
 *    首批索引（第 1-8 页）必含第 3 页命中（首屏即可出 count>0），
 *    1000 页全量 100 个命中（可观察分批索引推进）。
 *  - 完全确定性：无 Math.random / Date.now（创建日期固定常量），可重复覆盖生成。
 *  - 体积预算：单文件 < 8MB（1000 页文字 PDF 实测 ~1-2MB 量级）。
 *
 * 用法：node scripts/perf/build-perf-fixtures.mjs [--out tests/fixtures/perf]
 * 产物清单（6 个）：
 *   perf-text-20p.pdf / perf-text-300p.pdf / perf-text-1000p.pdf
 *   perf-mixed-20p.pdf / perf-mixed-300p.pdf / perf-mixed-1000p.pdf
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..", "..");
const OUT_DIR = join(PROJECT_ROOT, "tests", "fixtures", "perf");

// 页面尺寸（PDF points，72dpi）
const A4_PORTRAIT = [595.28, 841.89];
const A4_LANDSCAPE = [841.89, 595.28];
const LETTER_PORTRAIT = [612, 792];
const LEGAL_PORTRAIT = [612, 1008];
const A3_PORTRAIT = [841.89, 1190.55];

// 混合尺寸循环（覆盖 portrait/landscape + 小/大页面）
const MIXED_CYCLE = [A4_PORTRAIT, A4_LANDSCAPE, LETTER_PORTRAIT, A3_PORTRAIT, LEGAL_PORTRAIT];

const TEXT_COLOR = rgb(0.13, 0.13, 0.13);
const MUTED_COLOR = rgb(0.45, 0.45, 0.45);
const FIXTURE_CREATED = new Date("2026-08-30T00:00:00Z"); // 固定值保证确定性

const BODY_LINES = [
  "The quick brown fox jumps over the lazy dog.",
  "Pack my box with five dozen liquor jugs.",
  "Sphinx of black quartz, judge my vow.",
  "How vexingly quick daft zebras jump!",
  "The job requires extra pluck and zeal from every young wage earner.",
  "A wizard's job is to vex chumps quickly in fog.",
  "Bright vixens jump; dozy fowl quack.",
  "Jackdaws love my big sphinx of quartz.",
  "The five boxing wizards jump quickly.",
  "Quick zephyrs blow, vexing daft Jim.",
  "Two driven jocks help fax my big quiz.",
  "Five quacking zephyrs jolt my wax bed.",
];

/**
 * 绘制一页文字内容。所有 PERF 形态共用，保证两类 fixture 的文字层规模一致，
 * 页面尺寸成为唯一变量（mixed vs text 的性能差异可归因）。
 */
function drawPerfPage(page, font, bold, { pageNum, totalPages }) {
  const { width, height } = page.getSize();
  const margin = 60;

  // 页眉：章节 + PAGE N / M（可检索、可断言）
  page.drawText(`PERF fixture · Chapter ${Math.ceil(pageNum / 25)}`, {
    x: margin,
    y: height - margin,
    size: 11,
    font: bold,
    color: TEXT_COLOR,
  });
  page.drawText(`PAGE ${pageNum} / ${totalPages}`, {
    x: width - margin - 130,
    y: height - margin,
    size: 11,
    font,
    color: MUTED_COLOR,
  });

  // 搜索锚词行（每 10 页一个，第 3 页起）：首批索引（1-8）含页 3，可测首批评迟；
  // 全量索引须走完整个文档，可观察分批推进。
  let y = height - margin - 36;
  if ((pageNum - 3) % 10 === 0) {
    page.drawText(`PERF-NEEDLE anchor hit on page ${pageNum}`, {
      x: margin,
      y,
      size: 12,
      font: bold,
      color: rgb(0.7, 0.1, 0.1),
    });
    y -= 20;
  }

  // 正文 12 行固定句料 + 页专属 marker 行（文字层 span 规模每页一致）
  page.drawText(`PERF-MARKER-${pageNum}`, {
    x: margin,
    y,
    size: 12,
    font: bold,
    color: TEXT_COLOR,
  });
  y -= 20;
  for (let i = 0; i < BODY_LINES.length; i++) {
    page.drawText(`${pageNum}.${i + 1} ${BODY_LINES[i]}`, {
      x: margin,
      y,
      size: 11,
      font,
      color: TEXT_COLOR,
    });
    y -= 18;
  }

  // 页脚居中页码
  page.drawText(String(pageNum), {
    x: width / 2 - 6,
    y: margin / 2,
    size: 10,
    font,
    color: MUTED_COLOR,
  });
}

/**
 * @param {number} pageCount
 * @param {"text" | "mixed"} variant
 */
async function buildFixture(pageCount, variant) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle(`FaroPDF perf fixture: ${variant} ${pageCount}p`);
  pdf.setProducer("scripts/perf/build-perf-fixtures.mjs");
  pdf.setCreator("faropdf-perf-fixtures");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);

  for (let i = 1; i <= pageCount; i++) {
    const size = variant === "mixed" ? MIXED_CYCLE[(i - 1) % MIXED_CYCLE.length] : A4_PORTRAIT;
    const page = pdf.addPage(size);
    drawPerfPage(page, font, bold, { pageNum: i, totalPages: pageCount });
  }

  return await pdf.save({ useObjectStreams: false });
}

async function main() {
  const pageCountList = [20, 300, 1000];
  /** @type {{ name: string, pageCount: number, variant: "text" | "mixed" }[]} */
  const jobs = [];
  for (const pageCount of pageCountList) {
    jobs.push({ name: `perf-text-${pageCount}p.pdf`, pageCount, variant: "text" });
    jobs.push({ name: `perf-mixed-${pageCount}p.pdf`, pageCount, variant: "mixed" });
  }

  await mkdir(OUT_DIR, { recursive: true });
  for (const job of jobs) {
    const bytes = await buildFixture(job.pageCount, job.variant);
    const out = join(OUT_DIR, job.name);
    await writeFile(out, bytes);
    const mb = (bytes.byteLength / 1024 / 1024).toFixed(2);
    process.stdout.write(
      `[build-perf-fixtures] wrote ${out} (${bytes.byteLength} bytes / ${mb} MB, ${job.variant} ${job.pageCount}p)\n`,
    );
    if (bytes.byteLength >= 8 * 1024 * 1024) {
      process.stderr.write(
        `[build-perf-fixtures] FAIL: ${job.name} 超过 8MB 体积预算——需降页密度后重试（spec 要求）。\n`,
      );
      process.exit(1);
    }
  }
  process.stdout.write(`[build-perf-fixtures] done · ${jobs.length} fixtures under ${OUT_DIR}\n`);
}

main().catch((error) => {
  process.stderr.write(`build-perf-fixtures failed: ${error?.stack ?? error}\n`);
  process.exit(1);
});
