#!/usr/bin/env node
// @ts-check
/**
 * 生成 ISS-RDR-01/02/03 验收链所需的 fixture 矩阵。
 *
 * 任务背景：现有 tests/fixtures 只有少量参考样本（reference.pdf 5 页、
 * reference-form.pdf、corrupt.pdf、scan-only-sample.pdf 等）。RDR 链三张卡
 * （连续阅读 ISS-RDR-01、几何 ISS-RDR-02、文字层 ISS-RDR-03）开工就需要特定
 * fixture 做断言，提前构建矩阵是纯资产工作，让卡开工即有验收弹药。
 *
 * 设计取舍：
 *  - 全部用 pdf-lib 程序生成，无外部资产依赖（OCR 那条已经验证可行）。
 *  - 扫描页用纯 JS PNG 编码器生成 8bit grayscale PNG，pdf-lib.embedPng 嵌入
 *    全页；不含任何文字层（drawText 完全不调），保证 getTextContent 为空。
 *  - 文字页用 pdf-lib 内置 Helvetica（StandardFonts，无字体文件依赖）绘制
 *    可预测的页码 / 章节文字，便于 ISS-RDR-01 的「滚到指定页」断言。
 *  - 脚本可重复运行（覆盖既有文件），不引入随机种子以保证可重复性。
 *  - 输出固定到 tests/fixtures/rdr/，由仓库 .gitignore 排除。
 *
 * 产出清单（文件名 / 页数 / 用途）：
 *   text-20pages.pdf           20 页全文字 A4 portrait       ISS-RDR-01 滚动断言
 *   mixed-sizes.pdf            6 页混合 A4/Letter/A3 portrait+landscape ISS-RDR-02 几何
 *   scan-then-text.pdf         2 页 [scan, text]              ISS-RDR-03 文字层首扫尾文
 *   text-then-scan.pdf         2 页 [text, scan]              ISS-RDR-03 文字层首文尾扫
 *
 * 局限（透明记录）：
 *  - 扫描页非真扫描设备产出，是程序生成的灰度 PNG + 无文字层。
 *    与真 OCR 测试用 scan-only-sample.pdf 等价定位：模拟「无文字层」形态。
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

// ---------------------------------------------------------------------------
// 路径与常量
// ---------------------------------------------------------------------------

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..");
const OUT_DIR = join(PROJECT_ROOT, "tests", "fixtures", "rdr");

// 页面尺寸（PDF points，72dpi）
const A4_PORTRAIT = [595.28, 841.89];
const A4_LANDSCAPE = [841.89, 595.28];
const LETTER_PORTRAIT = [612, 792];
const A3_PORTRAIT = [841.89, 1190.55];

// 字体颜色（深灰，对比度足够但不必纯黑）
const TEXT_COLOR = rgb(0.13, 0.13, 0.13);
const MUTED_COLOR = rgb(0.45, 0.45, 0.45);

// 校准日期：固定值保证生成可重复
const FIXTURE_CREATED = new Date("2026-08-29T00:00:00Z");

// ---------------------------------------------------------------------------
// 纯 JS PNG 编码器（8bit grayscale，无 filter）
//
// PDF 扫描页需要「像素图、无文字层」：用 pdf-lib.embedPng 嵌入灰度图。
// 完全自包含，无外部依赖。生成 8bit grayscale + filter type 0（None），
// pdfjs-dist 和 pdf-lib 都能解析。
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * 单个 PNG chunk：length(4) + type(4) + data + crc32(4)
 */
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput) >>> 0, 0);
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

// CRC32 查找表（PNG 用 polynomial 0xedb88320）
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 生成 8bit grayscale PNG，filter type 0（None）。
 * @param {number} width
 * @param {number} height
 * @param {(x: number, y: number) => number} pixel  返回 0..255 灰度值
 */
function generateGrayscalePng(width, height, pixel) {
  // IHDR: width(4) + height(4) + bitDepth(1)=8 + colorType(1)=0(grayscale)
  //        + compression(1)=0 + filter(1)=0 + interlace(1)=0
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8); // bit depth
  ihdrData.writeUInt8(0, 9); // color type: grayscale
  ihdrData.writeUInt8(0, 10); // compression: deflate
  ihdrData.writeUInt8(0, 11); // filter: None
  ihdrData.writeUInt8(0, 12); // interlace: none

  // 像素数据：每行 1 byte filter byte (0) + width 个像素字节
  const rowBytes = 1 + width;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowBytes;
    raw[rowOffset] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      raw[rowOffset + 1 + x] = pixel(x, y) & 0xff;
    }
  }
  // zlib 头（CMF=0x78, FLG=0x01 = deflate, no compression preset）
  // deflateRawSync 输出 raw deflate stream（无 zlib 头尾），需要手动包。
  const compressed = deflateRawSync(raw);
  const zlibHeader = Buffer.from([0x78, 0x01]);
  const adler = adler32(raw);
  const adlerBuf = Buffer.alloc(4);
  adlerBuf.writeUInt32BE(adler, 0);
  const idatData = Buffer.concat([zlibHeader, compressed, adlerBuf]);

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdrData),
    pngChunk("IDAT", idatData),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function adler32(buf) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------------------------------------------------------------------------
// 两种区分度高的扫描图（A=水平条纹、B=垂直条纹）
//
// 完全确定性（无 Math.random / Date.now）：用 LCG 散点 + 固定周期条纹。
// 视觉上区分 fixture A / B 各自的扫描页，方便人工肉眼抽查。
// ---------------------------------------------------------------------------

const SCAN_PNG_BYTES_A = generateGrayscalePng(600, 800, (x) => {
  // 偶数 y 偶数 x 加暗点；亮灰底 + 周期性暗点模拟扫描噪点
  const base = 240;
  const dot = (x % 7 === 0 || x % 11 === 0) ? 60 : 0;
  const grain = (x * 1103515245 + 12345) % 17;
  return Math.max(0, Math.min(255, base - dot - grain));
});

const SCAN_PNG_BYTES_B = generateGrayscalePng(600, 800, (x) => {
  // 暗竖条 + 散粒，区分 fixture B
  const base = 235;
  const colStripe = x % 18 === 0 ? 70 : 0;
  const grain = (x * 2654435761) % 13;
  return Math.max(0, Math.min(255, base - colStripe - grain));
});

// ---------------------------------------------------------------------------
// 文字页/扫描页绘制
// ---------------------------------------------------------------------------

/**
 * 绘制可预测的页码头 + 章节内容 + 页脚页码。RDR 链用页码断言「滚到第 N 页」。
 *
 * @param {import("pdf-lib").PDFPage} page
 * @param {import("pdf-lib").PDFFont} font
 * @param {import("pdf-lib").PDFFont} bold
 * @param {{pageNum: number, totalPages: number, section: string}} opts
 */
function drawTextPage(page, font, bold, { pageNum, totalPages, section }) {
  const { width, height } = page.getSize();
  const margin = 60;

  // 页眉：左 section，右 PAGE x / N
  page.drawText(section, {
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

  // 主体：模拟多行文本（固定字符串，无随机性，便于断言）
  const lines = [
    `This is page ${pageNum} of the RDR acceptance fixture.`,
    `Section: ${section}.`,
    "",
    "The quick brown fox jumps over the lazy dog.",
    "Pack my box with five dozen liquor jugs.",
    "Sphinx of black quartz, judge my vow.",
    "",
    `Page marker token: RDR-MARKER-${pageNum}`,
    "Use the page number to assert continuous-reading and",
    "geometry alignment in the RDR verification chain.",
  ];
  let y = height - margin - 40;
  for (const line of lines) {
    page.drawText(line, {
      x: margin,
      y,
      size: 12,
      font,
      color: TEXT_COLOR,
    });
    y -= 20;
  }

  // 页脚：居中页码（数字本身）
  page.drawText(String(pageNum), {
    x: width / 2 - 6,
    y: margin / 2,
    size: 10,
    font,
    color: MUTED_COLOR,
  });
}

/**
 * async 扫描页绘制：仅嵌入 PNG 铺满整页，不画任何文字。
 * 关键：完全不走 drawText，保证 pdfjs getTextContent 返回空。
 */
async function drawScanPageAsync(pdfDoc, page, pngBytes) {
  const png = await pdfDoc.embedPng(pngBytes);
  const { width, height } = page.getSize();
  page.drawImage(png, { x: 0, y: 0, width, height });
}

// ---------------------------------------------------------------------------
// Fixture 1：20 页文字型 PDF（A4 portrait，规则页码分布）
// ---------------------------------------------------------------------------

async function buildTwentyPageText() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle("RDR fixture: 20-page text");
  pdf.setProducer("scripts/build-rdr-fixtures.mjs");
  pdf.setCreator("faropdf-rdr-fixtures");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);

  for (let i = 1; i <= 20; i++) {
    const page = pdf.addPage(A4_PORTRAIT);
    drawTextPage(page, font, bold, {
      pageNum: i,
      totalPages: 20,
      section: `Chapter ${Math.ceil(i / 5)} — Section ${i}`,
    });
  }

  return await pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// Fixture 2：混合尺寸 PDF（A4 portrait/landscape + Letter portrait + A3 portrait）
//
// 排列（共 6 页）：A4P / A4L / Letter / A3 / A4L / A4P
// 每页都带页码文字，便于 ISS-RDR-02 几何断言（每页 viewport 宽高不同）。
// ---------------------------------------------------------------------------

async function buildMixedSizes() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle("RDR fixture: mixed page sizes");
  pdf.setProducer("scripts/build-rdr-fixtures.mjs");
  pdf.setCreator("faropdf-rdr-fixtures");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);

  const layout = [
    { size: A4_PORTRAIT, label: "A4 portrait" },
    { size: A4_LANDSCAPE, label: "A4 landscape" },
    { size: LETTER_PORTRAIT, label: "Letter portrait" },
    { size: A3_PORTRAIT, label: "A3 portrait" },
    { size: A4_LANDSCAPE, label: "A4 landscape" },
    { size: A4_PORTRAIT, label: "A4 portrait" },
  ];

  for (let i = 0; i < layout.length; i++) {
    const { size, label } = layout[i];
    const page = pdf.addPage(size);
    drawTextPage(page, font, bold, {
      pageNum: i + 1,
      totalPages: layout.length,
      section: `${label} · page ${i + 1}`,
    });
  }

  return await pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// Fixture A：第 1 页扫描图 + 第 2 页文字
// ---------------------------------------------------------------------------

async function buildScanThenText() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle("RDR fixture A: scan then text");
  pdf.setProducer("scripts/build-rdr-fixtures.mjs");
  pdf.setCreator("faropdf-rdr-fixtures");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);

  const p1 = pdf.addPage(A4_PORTRAIT);
  await drawScanPageAsync(pdf, p1, SCAN_PNG_BYTES_A);

  const p2 = pdf.addPage(A4_PORTRAIT);
  drawTextPage(p2, font, bold, {
    pageNum: 2,
    totalPages: 2,
    section: "Fixture A · text page",
  });

  return await pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// Fixture B：第 1 页文字 + 第 2 页扫描图
// ---------------------------------------------------------------------------

async function buildTextThenScan() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle("RDR fixture B: text then scan");
  pdf.setProducer("scripts/build-rdr-fixtures.mjs");
  pdf.setCreator("faropdf-rdr-fixtures");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);

  const p1 = pdf.addPage(A4_PORTRAIT);
  drawTextPage(p1, font, bold, {
    pageNum: 1,
    totalPages: 2,
    section: "Fixture B · text page",
  });

  const p2 = pdf.addPage(A4_PORTRAIT);
  await drawScanPageAsync(pdf, p2, SCAN_PNG_BYTES_B);

  return await pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const jobs = [
    { name: "text-20pages.pdf", build: buildTwentyPageText },
    { name: "mixed-sizes.pdf", build: buildMixedSizes },
    { name: "scan-then-text.pdf", build: buildScanThenText },
    { name: "text-then-scan.pdf", build: buildTextThenScan },
  ];

  for (const job of jobs) {
    const bytes = await job.build();
    const out = join(OUT_DIR, job.name);
    await writeFile(out, bytes);
    process.stdout.write(
      `[build-rdr-fixtures] wrote ${out} (${bytes.byteLength} bytes)\n`,
    );
  }

  process.stdout.write(
    `[build-rdr-fixtures] done · ${jobs.length} fixtures under ${OUT_DIR}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`build-rdr-fixtures failed: ${error?.stack ?? error}\n`);
  process.exit(1);
});