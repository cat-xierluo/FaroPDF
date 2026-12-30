#!/usr/bin/env node
// @ts-check
/**
 * 生成 PERF-01 大卷宗性能链所需的法律形态 fixture 语料（纯合成，无真实案件材料）。
 *
 * 产出（tests/fixtures/legal-corpus/，产物入库供 e2e 稳定使用）：
 *   judgment-text-300pages.pdf    A 300 页文字版判决书（标题/案号/多段正文/分页页眉，
 *                                 尾部 30 页两栏附录，覆盖多栏文字层形态）
 *   dossier-scan-60pages.pdf      B 60 页扫描模拟卷宗（每页独立程序生成灰度 PNG 铺满
 *                                 全页，零 drawText → 无文字层，模拟扫描页）
 *   dossier-mixed-100pages.pdf    C 100 页混合卷宗（前 30 扫描 + 中 50 文字 + 后 20 扫描）
 *   evidence-index-40pages.pdf    D 40 页证据目录索引卷（第 1 页目录总表 + 分节表格页）
 *
 * 设计取舍：
 *  - 全部 pdf-lib 程序生成，零外部资产依赖；扫描页沿用 build-rdr-fixtures.mjs 的
 *    自写 8bit grayscale PNG 编码器（CRC32 + zlib），但形态升级为「文档条」：
 *    页眉条 + 段落文字行（按词断开的深色短条）+ 段间距 + 节标题条，比条纹
 *    更接近扫描文书版面。每页用 pageIndex 作确定性种子，逐页内容不同。
 *  - 每页扫描图独立生成并独立嵌入（不复用 XObject）：PERF-01 测大卷宗渲染/
 *    翻页性能时，逐页独立图像才不会因对象复用吃到解码缓存而失真。
 *  - 文字层只用 StandardFonts.Helvetica（ASCII + WinAnsi em-dash）。仓库内的
 *    SourceHanSansSC-Regular.otf 为 16.5MB，pdf-lib 不支持子集化，整字体嵌入
 *    必然突破单文件 <8MB 约束 → 文字层为英文结构化标记。与真实中文卷宗的
 *    差异在 tests/fixtures/legal-corpus/README.md「局限」披露。
 *  - 确定性：LCG/mulberry32 固定种子 + 固定元数据日期，无 Date.now/Math.random。
 *    重复运行字节级一致（--verify 内含幂等断言）。
 *  - 尺寸护栏：单文件 >8MB 自动降密度重建（最多 3 次），降级事件打印到输出。
 *
 * 用法：
 *   node scripts/fixtures-gen/gen-legal-corpus.mjs            # 仅生成
 *   node scripts/fixtures-gen/gen-legal-corpus.mjs --verify   # 生成 + pdfjs 断言 + 幂等断言
 *
 * --verify 用仓内 pdfjs 基建（pdfjs-dist/legacy，Node 友好）逐页断言：
 *   A 页数 300 且每页有文字层 + 页码 marker；
 *   B 页数 60 且每页 textContent 为空；
 *   C 页数 100 且前 30 / 后 20 空、中 50 有文字 + marker；
 *   D 页数 40 且每页有文字层 + 节 marker。
 * 退出码：全绿 0；任意 fail 1。
 */

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import { deflateRawSync } from "node:zlib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 路径与常量
// ---------------------------------------------------------------------------

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..", "..");
const OUT_DIR = join(PROJECT_ROOT, "tests", "fixtures", "legal-corpus");

const A4_PORTRAIT = [595.28, 841.89];

// 固定元数据日期：保证重复运行字节级一致（幂等）
const FIXTURE_CREATED = new Date("2026-08-30T00:00:00Z");

// 单文件体积护栏（任务约束：<8MB，超了降密度）
const SIZE_LIMIT_BYTES = 8 * 1024 * 1024;
const MAX_DENSITY_DOWNGRADES = 3;

const TEXT_COLOR = rgb(0.13, 0.13, 0.13);
const MUTED_COLOR = rgb(0.42, 0.42, 0.42);
const RULE_COLOR = rgb(0.55, 0.55, 0.55);

// ---------------------------------------------------------------------------
// 生成参数（页数 / 密度可调——改这里即可重出语料；SPEC 与断言随 CONFIG 派生）
// ---------------------------------------------------------------------------

const CONFIG = {
  // A 文字版判决书
  judgment: {
    pages: 300,
    caseNo: "SYN-2026-0001", // 纯合成案号，非任何真实案件
    // 两栏附录页数（末尾连续段）：覆盖多栏文字层形态
    appendixPages: 30,
    linesPerPage: 34, // 正文每页行数（密度：小=稀疏）
    wordsPerLine: 12, // 每行平均词数上限
  },
  // B 扫描模拟卷宗
  scanDossier: {
    pages: 60,
    imgWidth: 900, // ~110dpi A4：像素量与体积的折中
    imgHeight: 1273,
    maxTextLines: 40, // 单页文字行条数上限（密度：小=页面条更少）
    wordBarMax: 26, // 词条最大像素宽（密度：小=词条更碎更稀）
  },
  // C 混合卷宗
  mixedDossier: {
    scanHead: 30,
    textMiddle: 50,
    scanTail: 20, // 总页数 = scanHead + textMiddle + scanTail = 100
    linesPerPage: 34,
  },
  // D 证据目录索引卷
  evidenceIndex: {
    pages: 40, // 第 1 页目录总表 + 39 页分节表格
    rowsPerPage: 11, // 每页表格数据行数（密度）
    sectionTopics: [
      "CONTRACTS AND AMENDMENTS",
      "INVOICES AND RECEIPTS",
      "CORRESPONDENCE",
      "BANK RECORDS",
      "PHOTOGRAPHS AND SITE PLANS",
      "EXPERT REPORTS",
      "DELIVERY NOTES",
      "INTERNAL MEMORANDA",
      "PUBLIC FILINGS",
      "WITNESS STATEMENTS",
      "CALCULATION SHEETS",
      "MISCELLANEOUS EXHIBITS",
    ],
  },
};

// ---------------------------------------------------------------------------
// 确定性伪随机（mulberry32；固定种子 → 幂等）
// ---------------------------------------------------------------------------

/** @param {number} seed */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {() => number} rnd @param {number} min @param {number} max */
function randInt(rnd, min, max) {
  return min + Math.floor(rnd() * (max - min + 1));
}

/** @param {() => number} rnd @param {string[]} arr */
function pick(rnd, arr) {
  return arr[Math.floor(rnd() * arr.length) % arr.length];
}

// ---------------------------------------------------------------------------
// 纯 JS PNG 编码器（8bit grayscale；与 build-rdr-fixtures.mjs 同款底座）
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @param {string} type @param {Buffer} data */
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput) >>> 0, 0);
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 8;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Buffer} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {Buffer} buf */
function adler32(buf) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * 生成 8bit grayscale PNG。fillRow(y, row) 逐行填充（row 不含 filter 字节），
 * 行驱动比逐像素回调更快，也更容易保持大面积平色（deflate 友好，体积小）。
 * @param {number} width
 * @param {number} height
 * @param {(y: number, row: Uint8Array) => void} fillRow
 */
function encodeGrayscalePng(width, height, fillRow) {
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8); // bit depth
  ihdrData.writeUInt8(0, 9); // color type: grayscale
  ihdrData.writeUInt8(0, 10); // compression: deflate
  ihdrData.writeUInt8(0, 11); // filter: None
  ihdrData.writeUInt8(0, 12); // interlace: none

  const rowBytes = 1 + width;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowBytes;
    raw[rowOffset] = 0; // filter type None
    fillRow(y, raw.subarray(rowOffset + 1, rowOffset + 1 + width));
  }

  const compressed = deflateRawSync(raw);
  const zlibHeader = Buffer.from([0x78, 0x01]);
  const adlerBuf = Buffer.alloc(4);
  adlerBuf.writeUInt32BE(adler32(raw), 0);

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdrData),
    pngChunk("IDAT", Buffer.concat([zlibHeader, compressed, adlerBuf])),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// 扫描页「文档条」形态：页眉条 + 段落词条 + 节标题条 + 页脚码条
// ---------------------------------------------------------------------------

/** @param {number} gray 0..255 */
function clampGray(gray) {
  return gray < 0 ? 0 : gray > 255 ? 255 : gray;
}

/**
 * 生成一页扫描模拟图（确定性：seed=pageIndex）。
 * 形态 = 纸底 + 顶部标题条 + 若干段落（每段 3..8 行，每行按词断开的深色短条）
 * + 偶发节标题长条 + 底部页码短条。词间距受 density 控制。
 * @param {{width: number, height: number, maxTextLines: number, wordBarMax: number}} cfg
 * @param {number} pageIndex 从 1 开始
 * @param {number} density 0..1（>8MB 降级时调小）
 */
function generateScanPagePng(cfg, pageIndex, density) {
  const width = cfg.imgWidth;
  const height = cfg.imgHeight;
  const { wordBarMax } = cfg;
  const rnd = mulberry32(0x5ca1 + pageIndex * 7919);
  const marginX = Math.round(width * 0.09);
  const contentRight = width - marginX;

  /** @type {{y0: number, y1: number, gray: number, segs: [number, number][]}[]} */
  const bands = [];
  const addBand = (y0, y1, gray, segs) => bands.push({ y0, y1, gray, segs });

  // 纸底灰度：页面间轻微差异（236..240），行内平色 → deflate 压得动
  const baseGray = 236 + (pageIndex % 5);
  const inkGray = 62 + (pageIndex % 4) * 8;

  // 顶部标题条（两条，模拟文书抬头）
  const headerY = Math.round(height * 0.055);
  addBand(headerY, headerY + 7, inkGray, [
    [marginX, marginX + Math.round((contentRight - marginX) * 0.52)],
  ]);
  addBand(headerY + 13, headerY + 18, inkGray - 12, [
    [marginX, marginX + Math.round((contentRight - marginX) * 0.3)],
  ]);

  // 正文段落
  const linePitch = Math.max(14, Math.round(19 / Math.max(0.4, density)));
  const paraGap = Math.round(linePitch * 1.35);
  const bodyTop = headerY + 46;
  const bodyBottom = height - Math.round(height * 0.06);
  let y = bodyTop;
  let linesInPara = 0;
  const linesPerPara = Math.max(
    2,
    Math.round((3 + Math.floor(rnd() * 6)) * (0.5 + density / 2)),
  );

  while (y + linePitch < bodyBottom) {
    const isLastLineOfPara = linesInPara + 1 >= linesPerPara;
    // 该行词条：从左缘开始排词条，直到行尾；段末行提前收（模拟短行）
    /** @type {[number, number][]} */
    const segs = [];
    let x = marginX;
    const lineRight = isLastLineOfPara
      ? marginX + Math.round((contentRight - marginX) * (0.4 + rnd() * 0.5))
      : contentRight - Math.round(rnd() * 8);
    while (x < lineRight) {
      const barW = Math.max(6, Math.round((6 + rnd() * wordBarMax) * density));
      if (x + barW > lineRight) break;
      segs.push([x, x + barW]);
      x += barW + Math.max(3, Math.round((4 + rnd() * 9) / Math.max(0.5, density)));
      // 句末：额外大间隙
      if (rnd() < 0.08) x += Math.round(8 * density) + 4;
    }
    addBand(y, y + 6, inkGray - randInt(rnd, 0, 10), segs);
    linesInPara += 1;
    if (linesInPara >= linesPerPara) {
      linesInPara = 0;
      y += linePitch + paraGap;
      // 偶发节标题长条（加粗、独立行）
      if (rnd() < 0.14 && y + linePitch * 2 < bodyBottom) {
        addBand(y, y + 9, inkGray, [
          [marginX, marginX + Math.round((contentRight - marginX) * 0.45)],
        ]);
        y += Math.round(linePitch * 1.6);
      }
    } else {
      y += linePitch;
    }
  }

  // 底部页码短条（居中）
  const footerY = height - Math.round(height * 0.035);
  addBand(footerY, footerY + 5, inkGray - 20, [
    [Math.round(width / 2) - 12, Math.round(width / 2) + 12],
  ]);

  // 降序排列（扫描自上而下）；行填充时按指针推进
  bands.sort((a, b) => a.y0 - b.y0);

  return encodeGrayscalePng(width, height, (yRow, row) => {
    row.fill(baseGray);
    for (const band of bands) {
      if (yRow < band.y0 || yRow >= band.y1) continue;
      const g = clampGray(band.gray);
      for (const [x0, x1] of band.segs) {
        row.fill(g, x0, Math.min(x1, row.length));
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 英文合成文本素材（法律文书味，全部原创模板句，无真实文书内容）
// ---------------------------------------------------------------------------

const CLAUSES = [
  "the parties executed the master agreement on the closing date",
  "the agreed delivery schedule was recorded in annex two",
  "payment obligations fell due thirty days after invoice date",
  "the defendant disputed the invoiced quantities in writing",
  "the audit report identified variances in the ledgers",
  "the warehouse receipts did not match the manifested volumes",
  "the parties exchanged notices through registered mail",
  "the service levels were measured on a quarterly basis",
  "liquidated damages were capped at the contractual limit",
  "the escrow agent released the retained amount in two tranches",
  "the manufacturer certified conformity with the specification",
  "the carrier issued clean bills of lading for each shipment",
  "the correspondence shows repeated requests for clarification",
  "the termination notice cited persistent material breach",
  "the parties attempted mediation without reaching settlement",
  "the expert appointed jointly prepared a consolidated report",
  "the ledger entries were reconciled against bank statements",
  "the price adjustment mechanism referenced the published index",
  "the confidentiality undertakings survived the termination",
  "the governing law clause designated the forum of the seat",
];

const OPENINGS = [
  "It is common ground that",
  "The record establishes that",
  "On the evidence before the court,",
  "The contemporaneous documents show that",
  "As reflected in the annexed exhibits,",
  "The uncontroverted testimony indicates that",
];

/**
 * 生成一段合成正文（固定种子 → 幂等）。
 * @param {() => number} rnd
 * @param {number} sentences
 */
function makeParagraph(rnd, sentences) {
  /** @type {string[]} */
  const parts = [];
  for (let i = 0; i < sentences; i++) {
    const opener = rnd() < 0.4 ? `${pick(rnd, OPENINGS)} ` : "";
    parts.push(`${opener}${pick(rnd, CLAUSES)}.`);
  }
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// 文字绘制工具
// ---------------------------------------------------------------------------

/**
 * 按词换行绘制一段文字，返回结束 y。
 * @param {import("pdf-lib").PDFPage} page
 * @param {import("pdf-lib").PDFFont} font
 * @param {string} text
 * @param {{x: number, y: number, width: number, size: number, lineHeight: number, font?: import("pdf-lib").PDFFont, color?: import("pdf-lib").RGB}} opts
 */
function drawWrapped(page, font, text, opts) {
  const { x, width, size, lineHeight } = opts;
  const drawFont = opts.font ?? font;
  const color = opts.color ?? TEXT_COLOR;
  const words = text.split(/\s+/);
  let line = "";
  let y = opts.y;
  /** @param {string} l */
  const flush = (l) => {
    if (l) {
      page.drawText(l, { x, y, size, font: drawFont, color });
      y -= lineHeight;
    }
  };
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (drawFont.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate;
    } else {
      flush(line);
      line = word;
    }
  }
  flush(line);
  return y;
}

/**
 * 画简单表格（表头横线 + 数据行 + 竖向分隔），返回结束 y。
 * @param {import("pdf-lib").PDFPage} page
 * @param {import("pdf-lib").PDFFont} font
 * @param {import("pdf-lib").PDFFont} bold
 * @param {{x: number, y: number, width: number, colWidths: number[], header: string[], rows: string[][], rowHeight: number, size: number}} opts
 */
function drawTable(page, font, bold, opts) {
  const { x, colWidths, header, rows, rowHeight, size } = opts;
  const width = opts.width;
  let y = opts.y;

  /** @param {string[]} cells @param {import("pdf-lib").PDFFont} cellFont */
  const drawRow = (cells, cellFont) => {
    let cx = x;
    cells.forEach((cell, i) => {
      const w = colWidths[i];
      const text = cell.length > 0 ? cell : "";
      // 单元格内截断（Helvetica 宽度实测），保证不出列
      let safe = text;
      while (safe.length > 1 && cellFont.widthOfTextAtSize(safe, size) > w - 8) {
        safe = safe.slice(0, -1);
      }
      page.drawText(safe, { x: cx + 5, y, size, font: cellFont, color: TEXT_COLOR });
      cx += w;
    });
  };

  drawRow(header, bold);
  y -= rowHeight;
  page.drawLine(
    { start: { x, y: y + rowHeight / 2 - 3 }, end: { x: x + width, y: y + rowHeight / 2 - 3 }, thickness: 0.8, color: RULE_COLOR },
  );
  for (const row of rows) {
    drawRow(row, font);
    y -= rowHeight;
  }
  // 表底横线
  page.drawLine(
    { start: { x, y: y + rowHeight - 8 }, end: { x: x + width, y: y + rowHeight - 8 }, thickness: 0.8, color: RULE_COLOR },
  );
  return y;
}

/**
 * @param {PDFDocumentLike} pdf
 * @param {string} title
 */
function setSyntheticMetadata(pdf, title) {
  pdf.setTitle(title);
  pdf.setSubject("Synthetic legal-corpus fixture - no real case material");
  pdf.setProducer("scripts/fixtures-gen/gen-legal-corpus.mjs");
  pdf.setCreator("faropdf-legal-corpus-fixture");
  pdf.setCreationDate(FIXTURE_CREATED);
  pdf.setModificationDate(FIXTURE_CREATED);
}

/** @typedef {import("pdf-lib").PDFDocument} PDFDocumentLike */

// ---------------------------------------------------------------------------
// A：文字版判决书（300 页，含两栏附录）
// ---------------------------------------------------------------------------

/**
 * @param {typeof CONFIG.judgment} cfg
 */
async function buildJudgmentText(cfg) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  setSyntheticMetadata(pdf, "Synthetic judgment - text corpus fixture");

  const margin = 60;
  const headerY = A4_PORTRAIT[1] - 46;
  const { pages, caseNo, appendixPages, linesPerPage } = cfg;
  const bodyPages = pages - appendixPages;

  for (let n = 1; n <= pages; n++) {
    const page = pdf.addPage(A4_PORTRAIT);
    const { width, height } = page.getSize();
    const rnd = mulberry32(0x1a4e + n * 104729);

    // 分页页眉：左 = 卷宗标识，右 = PAGE n / N（每页都有，供逐页 marker 断言）
    page.drawText(`LEGAL-JUDGMENT ${caseNo}`, {
      x: margin, y: headerY, size: 9, font: bold, color: MUTED_COLOR,
    });
    page.drawText(`PAGE ${n} / ${pages}`, {
      x: width - margin - 70, y: headerY, size: 9, font, color: MUTED_COLOR,
    });
    page.drawLine({
      start: { x: margin, y: headerY - 8 }, end: { x: width - margin, y: headerY - 8 },
      thickness: 0.6, color: RULE_COLOR,
    });

    let y = headerY - 34;

    if (n === 1) {
      // 首页：标题 + 案号 + 当事人（合成主体）+ 合成声明
      const titleFontWidth = bold.widthOfTextAtSize("CIVIL JUDGMENT", 22);
      page.drawText("CIVIL JUDGMENT", {
        x: (width - titleFontWidth) / 2, y: height - 150, size: 22, font: bold,
      });
      const caseLine = `CASE NO. ${caseNo}`;
      page.drawText(caseLine, {
        x: (width - font.widthOfTextAtSize(caseLine, 13)) / 2,
        y: height - 180, size: 13, font,
      });
      y = height - 230;
      y = drawWrapped(page, bold, "BETWEEN: PHOENIX COMPONENTS LTD. (CLAIMANT)", {
        x: margin, y, width: width - margin * 2, size: 12, lineHeight: 18,
      });
      y -= 8;
      y = drawWrapped(page, font, "and MERIDIAN LOGISTICS CO. (DEFENDANT)", {
        x: margin, y, width: width - margin * 2, size: 12, lineHeight: 18,
      });
      y -= 16;
      y = drawWrapped(
        page, font,
        "SYNTHETIC TEST FIXTURE. This document was generated by scripts/fixtures-gen/gen-legal-corpus.mjs for performance testing. It contains no real case material.",
        { x: margin, y, width: width - margin * 2, size: 9, lineHeight: 13, color: MUTED_COLOR },
      );
      y -= 12;
    } else if (n === Math.floor(pages * 0.3)) {
      page.drawText("II. FINDINGS OF FACT", { x: margin, y, size: 14, font: bold });
      y -= 26;
    } else if (n === Math.floor(pages * 0.6)) {
      page.drawText("III. REASONING", { x: margin, y, size: 14, font: bold });
      y -= 26;
    } else if (n === bodyPages + 1) {
      page.drawText("IV. APPENDIX - FINDINGS MATRIX (TWO COLUMNS)", {
        x: margin, y, size: 14, font: bold,
      });
      y -= 26;
    } else if (n === bodyPages + 2) {
      page.drawText("V. DISPOSAL", { x: margin, y, size: 14, font: bold });
      y -= 26;
    }

    // 正文段落：每行 wordsPerLine 词上限折行，每页 linesPerPage 行密度
    const isAppendix = n > bodyPages;
    if (isAppendix) {
      // 两栏排版：多栏文字层形态（pdfjs 提取顺序与视觉顺序可能不同，是真实难点）
      const gutter = 24;
      const colWidth = (width - margin * 2 - gutter) / 2;
      const startY = y;
      let leftY = startY;
      let rightY = startY;
      const paragraphsPerPage = Math.max(3, Math.round(linesPerPage / 8));
      for (let p = 0; p < paragraphsPerPage; p++) {
        const para = makeParagraph(rnd, randInt(rnd, 3, 5));
        leftY = drawWrapped(page, font, para, {
          x: margin, y: leftY, width: colWidth, size: 10.5, lineHeight: 14.5,
        }) - 8;
        const para2 = makeParagraph(rnd, randInt(rnd, 3, 5));
        rightY = drawWrapped(page, font, para2, {
          x: margin + colWidth + gutter, y: rightY, width: colWidth, size: 10.5, lineHeight: 14.5,
        }) - 8;
      }
    } else {
      const maxTextWidth = width - margin * 2;
      const lineBudget = n === 1 ? linesPerPage - 14 : linesPerPage;
      let drawn = 0;
      let guard = 0;
      while (drawn < lineBudget && guard < 200) {
        guard += 1;
        const para = makeParagraph(rnd, randInt(rnd, 2, 4));
        const before = y;
        y = drawWrapped(page, font, para, {
          x: margin, y, width: maxTextWidth, size: 11, lineHeight: 15.5,
        }) - 9;
        drawn += Math.max(1, Math.round((before - y) / 15.5));
        if (y < margin + 20) break;
      }
      // 正文页脚页码（数字）
      page.drawText(String(n), {
        x: width / 2 - 4, y: margin / 2, size: 9, font, color: MUTED_COLOR,
      });
    }
  }

  return pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// 扫描页添加（B / C 共用）
// ---------------------------------------------------------------------------

/**
 * @param {PDFDocumentLike} pdf
 * @param {{width: number, height: number, maxTextLines: number, wordBarMax: number}} cfg
 * @param {number} pageIndex 从 1 开始的全局页码
 * @param {number} density
 */
async function addScanPage(pdf, cfg, pageIndex, density) {
  const page = pdf.addPage(A4_PORTRAIT);
  const pngBytes = generateScanPagePng(cfg, pageIndex, density);
  const png = await pdf.embedPng(pngBytes);
  const { width, height } = page.getSize();
  page.drawImage(png, { x: 0, y: 0, width, height });
  // 关键：扫描页不调任何 drawText → getTextContent 恒为空
}

// ---------------------------------------------------------------------------
// B：扫描模拟卷宗（60 页）
// ---------------------------------------------------------------------------

/**
 * @param {typeof CONFIG.scanDossier} cfg
 * @param {number} density
 */
async function buildDossierScan(cfg, density) {
  const pdf = await PDFDocument.create();
  setSyntheticMetadata(pdf, "Synthetic scanned dossier - no text layer");
  for (let n = 1; n <= cfg.pages; n++) {
    await addScanPage(pdf, cfg, n, density);
  }
  return pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// C：混合卷宗（前 30 扫描 + 中 50 文字 + 后 20 扫描）
// ---------------------------------------------------------------------------

/**
 * @param {typeof CONFIG.mixedDossier} cfg
 * @param {typeof CONFIG.scanDossier} scanCfg
 * @param {number} density
 */
async function buildMixedDossier(cfg, scanCfg, density) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  setSyntheticMetadata(pdf, "Synthetic mixed dossier - scan/text interleaved");

  const total = cfg.scanHead + cfg.textMiddle + cfg.scanTail;
  const margin = 60;

  for (let n = 1; n <= total; n++) {
    const inScanHead = n <= cfg.scanHead;
    const inScanTail = n > cfg.scanHead + cfg.textMiddle;
    if (inScanHead || inScanTail) {
      // 种子加 1000 偏移，避免与 B 卷宗前几页图像完全一致
      await addScanPage(pdf, scanCfg, n + 1000, density);
      continue;
    }

    const page = pdf.addPage(A4_PORTRAIT);
    const { width, height } = page.getSize();
    const headerY = height - 46;
    const localNo = n - cfg.scanHead;
    page.drawText(`MIXED DOSSIER TEXT SECTION ${localNo}/${cfg.textMiddle}`, {
      x: margin, y: headerY, size: 9, font: bold, color: MUTED_COLOR,
    });
    page.drawText(`MIXED-TEXT-PAGE ${n}`, {
      x: width - margin - 110, y: headerY, size: 9, font, color: MUTED_COLOR,
    });
    page.drawLine({
      start: { x: margin, y: headerY - 8 }, end: { x: width - margin, y: headerY - 8 },
      thickness: 0.6, color: RULE_COLOR,
    });

    const rnd = mulberry32(0x2b7d + n * 7717);
    let y = headerY - 34;
    const maxTextWidth = width - margin * 2;
    let drawn = 0;
    let guard = 0;
    while (drawn < cfg.linesPerPage && guard < 200) {
      guard += 1;
      const para = makeParagraph(rnd, randInt(rnd, 2, 4));
      const before = y;
      y = drawWrapped(page, font, para, {
        x: margin, y, width: maxTextWidth, size: 11, lineHeight: 15.5,
      }) - 9;
      drawn += Math.max(1, Math.round((before - y) / 15.5));
      if (y < margin + 20) break;
    }
  }
  return pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// D：证据目录索引卷（第 1 页目录总表 + 分节表格页）
// ---------------------------------------------------------------------------

/**
 * @param {typeof CONFIG.evidenceIndex} cfg
 */
async function buildEvidenceIndex(cfg) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  setSyntheticMetadata(pdf, "Synthetic evidence index volume");

  const margin = 56;
  const width = A4_PORTRAIT[0];
  const headerY = A4_PORTRAIT[1] - 46;
  const topics = cfg.sectionTopics;
  const sectionPages = cfg.pages - 1;
  const sectionsPerPage = 4; // 每节占 4 页；40 页卷容纳 10 节（39 页 → ceil(39/4)）
  const tocSections = topics.slice(0, Math.ceil(sectionPages / sectionsPerPage));

  for (let n = 1; n <= cfg.pages; n++) {
    const page = pdf.addPage(A4_PORTRAIT);
    const rnd = mulberry32(0x3e5d + n * 6151);
    page.drawText(`EVIDENCE INDEX VOLUME - SYNTHETIC FIXTURE`, {
      x: margin, y: headerY, size: 9, font: bold, color: MUTED_COLOR,
    });
    page.drawText(`PAGE ${n} / ${cfg.pages}`, {
      x: width - margin - 70, y: headerY, size: 9, font, color: MUTED_COLOR,
    });
    page.drawLine({
      start: { x: margin, y: headerY - 8 }, end: { x: width - margin, y: headerY - 8 },
      thickness: 0.6, color: RULE_COLOR,
    });

    const colWidths = [70, 250, 80, 83];
    const tableX = margin;
    const tableWidth = colWidths.reduce((a, b) => a + b, 0);

    if (n === 1) {
      // 目录总表：SEC | SCOPE | EXHIBITS | PAGES
      let y = headerY - 50;
      page.drawText("TABLE OF CONTENTS", { x: margin, y, size: 16, font: bold });
      y -= 30;
      /** @type {string[][]} */
      const rows = [];
      for (let s = 0; s < tocSections.length; s++) {
        const startPage = 2 + s * sectionsPerPage;
        const endPage = Math.min(cfg.pages, 1 + (s + 1) * sectionsPerPage);
        rows.push([
          `SEC-${String(s + 1).padStart(2, "0")}`,
          tocSections[s],
          `E-${String(s * 20 + 1).padStart(3, "0")}+`,
          `${String(startPage).padStart(3, "0")}-${String(endPage).padStart(3, "0")}`,
        ]);
      }
      drawTable(page, font, bold, {
        x: tableX, y, width: tableWidth, colWidths: [70, 250, 80, 83],
        header: ["SEC", "SCOPE", "EXHIBITS", "PAGES"],
        rows, rowHeight: 18, size: 9.5,
      });
    } else {
      // 分节表格页：节标题 + 证据条目表
      const sectionIdx = Math.min(
        topics.length - 1,
        Math.floor((n - 2) / sectionsPerPage),
      );
      const secNo = sectionIdx + 1;
      let y = headerY - 44;
      page.drawText(`EVID SEC-${String(secNo).padStart(2, "0")} - ${topics[sectionIdx]}`, {
        x: margin, y, size: 13, font: bold,
      });
      y -= 26;

      const exhibitBase = sectionIdx * 20;
      /** @type {string[][]} */
      const rows = [];
      for (let r = 0; r < cfg.rowsPerPage; r++) {
        const no = exhibitBase + ((n - 2) % sectionsPerPage) * cfg.rowsPerPage + r + 1;
        rows.push([
          `E-${String(no).padStart(3, "0")}`,
          `${pick(rnd, ["COPY OF", "ORIGINAL", "CERTIFIED COPY OF", "EXCERPT OF"])} ${pick(rnd, [
            "supply agreement schedule",
            "commercial invoice",
            "delivery note",
            "bank transfer advice",
            "email thread",
            "site photograph log",
            "technical report annex",
            "ledger extract",
          ])}`,
          `p.${randInt(rnd, 1, 40)}`,
          pick(rnd, ["admitted", "objected", "reserved", "admitted"]),
        ]);
      }
      drawTable(page, font, bold, {
        x: tableX, y, width: tableWidth, colWidths,
        header: ["NO.", "DESCRIPTION", "REF", "STATUS"],
        rows, rowHeight: 30, size: 9.5,
      });
      y -= 26;
      // 尾注是本页最后一次绘制，返回值不再参与后续排版 → 不接 y
      drawWrapped(
        page, font,
        "Note: entries are programmatically generated placeholders for performance testing and correspond to no real evidence.",
        { x: margin, y, width: width - margin * 2, size: 8.5, lineHeight: 12, color: MUTED_COLOR },
      );
    }
  }
  return pdf.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// 生成任务表（文件名 ↔ 构建器 ↔ 密度降级）
// ---------------------------------------------------------------------------

/** @typedef {{file: string, build: (density: number) => Promise<Buffer>, label: string}} FixtureJob */

/** @type {FixtureJob[]} */
const JOBS = [
  {
    file: "judgment-text-300pages.pdf",
    label: "A 文字版判决书",
    build: async (density) =>
      Buffer.from(
        await buildJudgmentText({
          ...CONFIG.judgment,
          linesPerPage: Math.max(8, Math.round(CONFIG.judgment.linesPerPage * density)),
        }),
      ),
  },
  {
    file: "dossier-scan-60pages.pdf",
    label: "B 扫描模拟卷宗",
    build: (density) => buildDossierScan(CONFIG.scanDossier, density),
  },
  {
    file: "dossier-mixed-100pages.pdf",
    label: "C 混合卷宗",
    build: (density) => buildMixedDossier(CONFIG.mixedDossier, CONFIG.scanDossier, density),
  },
  {
    file: "evidence-index-40pages.pdf",
    label: "D 证据目录索引卷",
    build: async (density) =>
      Buffer.from(
        await buildEvidenceIndex({
          ...CONFIG.evidenceIndex,
          rowsPerPage: Math.max(4, Math.round(CONFIG.evidenceIndex.rowsPerPage * density)),
        }),
      ),
  },
];

// ---------------------------------------------------------------------------
// pdfjs 验证（仓内基建：pdfjs-dist/legacy + worker pathToFileURL）
// ---------------------------------------------------------------------------

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
  require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
).href;
// 已知噪音：不提供 standardFontDataUrl 时 pdfjs 对 StandardFonts 刷少量
// UnknownError 警告（Node 下 file:// 无法作为 fetch 目标，无法消除）。
// 与 scripts/verify-fixture-matrix.mjs 行为一致；纯装饰性，不影响断言。

/**
 * 读一个 fixture 的每页文字层摘要。
 * @param {string} file
 * @returns {Promise<{pageCount: number, pages: {page: number, textItems: number, text: string, width: number, height: number}[]}>}
 */
async function inspectFixture(file) {
  const bytes = new Uint8Array(await readFile(join(OUT_DIR, file)));
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false }).promise;
  /** @type {{page: number, textItems: number, text: string, width: number, height: number}[]} */
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const tc = await page.getTextContent();
    pages.push({
      page: i,
      textItems: tc.items.length,
      text: tc.items.map((/** @type {{str?: string}} */ it) => it.str ?? "").join(" "),
      width: viewport.width,
      height: viewport.height,
    });
  }
  const result = { pageCount: doc.numPages, pages };
  if (typeof doc.destroy === "function") await doc.destroy();
  else if (typeof doc.cleanup === "function") await doc.cleanup();
  return result;
}

/**
 * SPEC：与 CONFIG 派生的期望形态（build/verify 同源，改 CONFIG 自动联动）。
 * @param {string} file
 */
function expectedSpec(file) {
  switch (file) {
    case "judgment-text-300pages.pdf":
      return {
        pageCount: CONFIG.judgment.pages,
        /** @param {{page: number, textItems: number, text: string}} p */
        checkPage: (p) => {
          if (p.textItems === 0) return "文字页 textContent 为空";
          if (!new RegExp(`PAGE ${p.page} / ${CONFIG.judgment.pages}`).test(p.text)) {
            return `缺页眉 marker PAGE ${p.page} / ${CONFIG.judgment.pages}`;
          }
          return null;
        },
      };
    case "dossier-scan-60pages.pdf":
      return {
        pageCount: CONFIG.scanDossier.pages,
        /** @param {{page: number, textItems: number}} p */
        checkPage: (p) =>
          p.textItems !== 0 ? `扫描页应有空文字层，items=${p.textItems}` : null,
      };
    case "dossier-mixed-100pages.pdf": {
      const headEnd = CONFIG.mixedDossier.scanHead;
      const textEnd = headEnd + CONFIG.mixedDossier.textMiddle;
      return {
        pageCount: CONFIG.mixedDossier.scanHead + CONFIG.mixedDossier.textMiddle + CONFIG.mixedDossier.scanTail,
        /** @param {{page: number, textItems: number, text: string}} p */
        checkPage: (p) => {
          if (p.page <= headEnd) {
            return p.textItems !== 0 ? `前段扫描页(≤${headEnd})应无文字层，items=${p.textItems}` : null;
          }
          if (p.page <= textEnd) {
            if (p.textItems === 0) return `中段文字页(${headEnd + 1}..${textEnd})应有文字层`;
            if (!p.text.includes("MIXED-TEXT-PAGE")) return "中段文字页缺 MIXED-TEXT-PAGE marker";
            return null;
          }
          return p.textItems !== 0 ? `后段扫描页(>${textEnd})应无文字层，items=${p.textItems}` : null;
        },
      };
    }
    case "evidence-index-40pages.pdf":
      return {
        pageCount: CONFIG.evidenceIndex.pages,
        /** @param {{page: number, textItems: number, text: string}} p */
        checkPage: (p) => {
          if (p.textItems === 0) return "索引页 textContent 为空";
          if (p.page === 1 && !p.text.includes("TABLE OF CONTENTS")) return "第 1 页缺目录总表";
          if (p.page > 1 && !/EVID SEC-\d{2}/.test(p.text)) return `第 ${p.page} 页缺 EVID SEC marker`;
          return null;
        },
      };
    default:
      throw new Error(`SPEC 未定义 ${file}`);
  }
}

// ---------------------------------------------------------------------------
// 主流程：生成（含体积护栏降密度）→ 幂等重建断言 → pdfjs 逐页断言
// ---------------------------------------------------------------------------

async function main() {
  const verify = process.argv.includes("--verify");
  await mkdir(OUT_DIR, { recursive: true });

  /** @type {string[]} */
  const lines = [];
  /** @type {Record<string, {bytes: number, pages: number, density: number, idempotent: boolean | null, fails: string[]}>} */
  const report = {};
  let totalFails = 0;

  for (const job of JOBS) {
    // 1) 生成 + 体积护栏（>8MB 自动降密度重建）
    let density = 1;
    let bytes = Buffer.from(await job.build(density));
    let downgraded = false;
    for (let attempt = 0; bytes.byteLength > SIZE_LIMIT_BYTES && attempt < MAX_DENSITY_DOWNGRADES; attempt++) {
      density *= 0.6;
      downgraded = true;
      process.stdout.write(
        `[gen-legal-corpus] ${job.file} ${(bytes.byteLength / 1048576).toFixed(2)}MB > 8MB → 降密度重建 density=${density.toFixed(2)}\n`,
      );
      bytes = Buffer.from(await job.build(density));
    }
    if (bytes.byteLength > SIZE_LIMIT_BYTES) {
      throw new Error(
        `${job.file} 在 ${MAX_DENSITY_DOWNGRADES} 次降密度后仍超 8MB（${(bytes.byteLength / 1048576).toFixed(2)}MB）`,
      );
    }
    await writeFile(join(OUT_DIR, job.file), bytes);

    // 2) 幂等断言：同参数重建应字节级一致（固定种子 + 固定元数据日期）
    let idempotent = null;
    if (verify) {
      const rebuilt = Buffer.from(await job.build(density));
      idempotent = rebuilt.equals(bytes);
      if (!idempotent) {
        totalFails += 1;
        process.stdout.write(
          `[gen-legal-corpus] ✗ ${job.file} 幂等断言失败：重建字节与落盘不一致\n`,
        );
      }
    }

    process.stdout.write(
      `[gen-legal-corpus] wrote ${join(OUT_DIR, job.file)} (${(bytes.byteLength / 1024).toFixed(1)} KB` +
        `${downgraded ? `, density downgraded to ${density.toFixed(2)}` : ""})\n`,
    );
    report[job.file] = { bytes: bytes.byteLength, pages: 0, density, idempotent, fails: [] };
    lines.push(`${job.file}: ${(bytes.byteLength / 1024).toFixed(1)} KB density=${density.toFixed(2)}${downgraded ? " (downgraded)" : ""}`);
  }

  if (!verify) {
    process.stdout.write(
      `[gen-legal-corpus] 生成完成（${JOBS.length} 个 fixture）。加 --verify 跑 pdfjs 断言。\n`,
    );
    return;
  }

  // 3) pdfjs 逐页断言（从磁盘读回 → 验证「落盘页数正确」）
  lines.push("");
  lines.push("pdfjs verification (pdfjs-dist/legacy):");
  for (const job of JOBS) {
    const spec = expectedSpec(job.file);
    const path = join(OUT_DIR, job.file);
    const fileStat = await stat(path);
    if (fileStat.size === 0) throw new Error(`${job.file} 落盘为 0 字节`);

    let inspected;
    try {
      inspected = await inspectFixture(job.file);
    } catch (error) {
      totalFails += 1;
      report[job.file].fails.push(`inspect failed: ${/** @type {Error} */ (error).message}`);
      lines.push(`  ✗ ${job.file}: inspect failed (${/** @type {Error} */ (error).message})`);
      continue;
    }

    const fails = report[job.file].fails;
    if (inspected.pageCount !== spec.pageCount) {
      fails.push(`pageCount=${inspected.pageCount} ≠ 期望 ${spec.pageCount}`);
    }
    for (const p of inspected.pages) {
      const reason = spec.checkPage(p);
      if (reason) {
        fails.push(`p${p.page}: ${reason}`);
        if (fails.length > 8) break; // 每文件最多报 8 条，避免刷屏
      }
    }
    // 页面几何抽查：全部 A4 portrait（容差 0.5pt）
    for (const p of inspected.pages) {
      if (Math.abs(p.width - A4_PORTRAIT[0]) > 0.5 || Math.abs(p.height - A4_PORTRAIT[1]) > 0.5) {
        fails.push(`p${p.page}: 尺寸 ${p.width.toFixed(1)}x${p.height.toFixed(1)} ≠ A4`);
        break;
      }
    }

    totalFails += fails.length > 0 ? 1 : 0;
    report[job.file].pages = inspected.pageCount;
    const status = fails.length === 0 ? "✓" : `✗ (${fails.length} 页/项 fail)`;
    const idemStr = report[job.file].idempotent === null ? "" : report[job.file].idempotent ? " idempotent=✓" : " idempotent=✗";
    lines.push(`  ${status} ${job.file}: pages=${inspected.pageCount}/${spec.pageCount} bytes=${(report[job.file].bytes / 1024).toFixed(1)}KB${idemStr}`);
    for (const f of fails) lines.push(`      - ${f}`);
  }

  lines.push("");
  lines.push(
    totalFails === 0
      ? "SUMMARY: ✓ all 4 legal-corpus fixtures match SPEC (pages / text-layer morphology / size / idempotency)."
      : `SUMMARY: ✗ ${totalFails} fixture(s) failed - see above.`,
  );
  process.stdout.write(`${lines.join("\n")}\n`);
  process.exit(totalFails === 0 ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(`gen-legal-corpus failed: ${error?.stack ?? error}\n`);
  process.exit(2);
});
