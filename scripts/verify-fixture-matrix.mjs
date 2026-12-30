#!/usr/bin/env node
// @ts-check
/**
 * 校验 scripts/build-rdr-fixtures.mjs 产出的 RDR fixture 矩阵属性。
 *
 * 任务背景：ISS-RDR-01/02/03 三张卡的验收脚本要拿 fixture 做断言——
 * 滚动到指定页、识别混合尺寸、区分扫描/文字页。提前做 fixture 矩阵的属性
 * 校验，让 RDR 链开工就有干净的弹药；本脚本是这层弹药是否「对得上 RDR 卡
 * 需求」的硬证据。
 *
 * 校验项：
 *  - 每个 fixture 的页数（pageCount）匹配预期。
 *  - 每页 viewport 的 width/height（PDF 原始坐标系，scale=1, rotation=0）
 *    与 fixtures/build-rdr-fixtures.mjs 的绘制尺寸完全一致。
 *  - 每页 getTextContent 是否为空：扫描页应为空（items.length === 0），
 *    文字页应有非空文字项（items.length > 0 且拼接文本含可识别的页码 marker）。
 *
 * 用法：先跑 `node scripts/build-rdr-fixtures.mjs` 生成 fixture，再跑本脚本。
 * 退出码：所有 fixture 通过 → 0；任何不匹配 → 1。
 *
 * 实现说明：
 *  - 用 pdfjs-dist/legacy/build/pdf.mjs（Node 友好，无 DOM 全局依赖，跟既有
 *    tests/e2e/reader-renders.test.ts 同款）。
 *  - 在 node 里 ESM 加载 worker 需用 require.resolve + pathToFileURL（jsdom
 *    / node 同坑，Vitest 那条用例已记录）。
 *  - 输出 Markdown 表 → 终端 + 退出码；任何 fail 行用 ✗ 标记并打印原因。
 */

import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 期望属性表（与 build-rdr-fixtures.mjs 的设计一一对应，名字 / 顺序固定）
//
// 任意一边改了都需要同步另一边的 SPEC（脚本本身不带自检漂移逻辑——靠
// 人工同步，避免脚本静默放宽断言）。改 fixture 设计时同时改这张表。
// ---------------------------------------------------------------------------

/** @type {Record<string, {pageCount: number, sizes: [number, number][], textPattern?: RegExp[]}>} */
const SPEC = {
  "text-20pages.pdf": {
    pageCount: 20,
    sizes: Array(20).fill([595.28, 841.89]),
    textPattern: [/RDR-MARKER-\d+/, /Chapter\s+\d+\s+—\s+Section\s+\d+/],
  },
  "mixed-sizes.pdf": {
    pageCount: 6,
    sizes: [
      [595.28, 841.89], // A4 portrait
      [841.89, 595.28], // A4 landscape
      [612, 792], // Letter portrait
      [841.89, 1190.55], // A3 portrait
      [841.89, 595.28], // A4 landscape
      [595.28, 841.89], // A4 portrait
    ],
    textPattern: [/PAGE \d+ \/ 6/],
  },
  "scan-then-text.pdf": {
    pageCount: 2,
    sizes: [
      [595.28, 841.89], // scan (image only, expect empty text)
      [595.28, 841.89], // text page
    ],
  },
  "text-then-scan.pdf": {
    pageCount: 2,
    sizes: [
      [595.28, 841.89], // text page
      [595.28, 841.89], // scan (image only, expect empty text)
    ],
  },
};

const EXPECTED_TEXT_PAGE_FOR_SCAN_FIXTURES = /PAGE \d+ \/ 2/;

const FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "tests",
  "fixtures",
  "rdr",
);

// ---------------------------------------------------------------------------
// pdfjs-dist 初始化
// ---------------------------------------------------------------------------

const workerHref = pathToFileURL(
  require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
).href;

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
pdfjs.GlobalWorkerOptions.workerSrc = workerHref;

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

/**
 * 用 pdfjs 读 fixture，逐页校验尺寸 + 文字内容。
 * @param {string} name
 * @param {Uint8Array} bytes
 */
async function inspectFixture(name, bytes) {
  const spec = SPEC[name];
  if (!spec) {
    throw new Error(`SPEC 未定义 fixture ${name}——build/verify 同步漂移`);
  }

  const loadingTask = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    useSystemFonts: false,
  });
  const doc = await loadingTask.promise;
  const pageCount = doc.numPages;

  /** @type {{page: number, expectedSize: [number, number], actualWidth: number, actualHeight: number, textItems: number, textSample: string, status: "OK" | "FAIL", reasons: string[]}[]} */
  const rows = [];

  for (let i = 1; i <= pageCount; i++) {
    const page = await doc.getPage(i);
    // scale=1, rotation=0 → PDF 原始坐标系的 viewport 宽高
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const textContent = await page.getTextContent();
    const textItems = textContent.items.length;
    const textSample = textContent.items
      .map((item) => /** @type {{str?: string}} */ (item).str ?? "")
      .join("")
      .slice(0, 80);

    const expectedSize = spec.sizes[i - 1];
    const reasons = [];

    if (pageCount !== spec.pageCount) {
      reasons.push(`pageCount=${pageCount} ≠ expected ${spec.pageCount}`);
    }
    if (!expectedSize) {
      reasons.push(`expectedSize missing for page ${i} (SPEC drift?)`);
    } else {
      const dw = Math.abs(viewport.width - expectedSize[0]);
      const dh = Math.abs(viewport.height - expectedSize[1]);
      // pdf-lib 内部用 72dpi 精度；pdfjs viewport 用 72dpi 浮点；容差 0.5pt。
      if (dw > 0.5) {
        reasons.push(
          `width=${viewport.width.toFixed(3)} ≠ expected ${expectedSize[0]} (Δ=${dw.toFixed(3)})`,
        );
      }
      if (dh > 0.5) {
        reasons.push(
          `height=${viewport.height.toFixed(3)} ≠ expected ${expectedSize[1]} (Δ=${dh.toFixed(3)})`,
        );
      }
    }

    // 文字内容断言：扫描页空，文字页非空。
    const isScanExpected =
      (name === "scan-then-text.pdf" && i === 1) ||
      (name === "text-then-scan.pdf" && i === 2);

    if (isScanExpected) {
      if (textItems !== 0) {
        reasons.push(`扫描页应无文字层，items.length=${textItems}`);
      }
    } else {
      if (textItems === 0) {
        reasons.push("文字页 getTextContent 为空，期望有文字");
      } else if (name === "scan-then-text.pdf" || name === "text-then-scan.pdf") {
        // 双页 fixture 的文字页必须有可识别的页码 marker
        if (!EXPECTED_TEXT_PAGE_FOR_SCAN_FIXTURES.test(textSample)) {
          reasons.push(
            `文字页缺页码 marker（sample="${textSample.slice(0, 40)}"）`,
          );
        }
      } else if (spec.textPattern) {
        const matched = spec.textPattern.some((re) => re.test(textSample));
        if (!matched) {
          reasons.push(
            `文字页缺预期 marker（patterns=${spec.textPattern.map((r) => r.source).join(", ")}）`,
          );
        }
      }
    }

    rows.push({
      page: i,
      expectedSize: expectedSize ?? [0, 0],
      actualWidth: viewport.width,
      actualHeight: viewport.height,
      textItems,
      textSample,
      status: reasons.length === 0 ? "OK" : "FAIL",
      reasons,
    });
  }

  // pdfjs-dist legacy 构建下 `Document.destroy` 不存在；用 cleanup 兼容现代/legacy 两种构建
  if (typeof doc.destroy === "function") {
    await doc.destroy();
  } else if (typeof doc.cleanup === "function") {
    await doc.cleanup();
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const lines = [];
  const allRows = [];

  lines.push("# RDR fixture matrix property table");
  lines.push("");
  lines.push(`fixtures dir: \`${FIXTURE_DIR}\``);
  lines.push("");
  lines.push(
    "| fixture | page | expected size | actual (w × h) | text items | sample | status |",
  );
  lines.push(
    "|---|---|---|---|---|---|---|",
  );

  let totalFails = 0;

  for (const name of Object.keys(SPEC)) {
    const path = join(FIXTURE_DIR, name);
    let bytes;
    try {
      const fileStat = await stat(path);
      if (fileStat.size === 0) {
        throw new Error("文件大小为 0，未生成");
      }
      bytes = new Uint8Array(await readFile(path));
    } catch (error) {
      totalFails += 1;
      lines.push(
        `| \`${name}\` | — | — | — | — | — | ✗ missing (${/** @type {Error} */ (error).message}) |`,
      );
      continue;
    }

    let rows;
    try {
      rows = await inspectFixture(name, bytes);
    } catch (error) {
      totalFails += 1;
      lines.push(
        `| \`${name}\` | — | — | — | — | — | ✗ inspect failed (${/** @type {Error} */ (error).message}) |`,
      );
      continue;
    }

    for (const row of rows) {
      const expStr = `${row.expectedSize[0].toFixed(2)}×${row.expectedSize[1].toFixed(2)}`;
      const actStr = `${row.actualWidth.toFixed(2)}×${row.actualHeight.toFixed(2)}`;
      const sample = row.textSample.replace(/\|/g, "\\|").slice(0, 30);
      const mark = row.status === "OK" ? "✓" : "✗";
      const reasonSuffix =
        row.status === "FAIL"
          ? `<br>${row.reasons.map((r) => `✗ ${r}`).join("<br>")}`
          : "";
      lines.push(
        `| \`${name}\` | ${row.page} | ${expStr} | ${actStr} | ${row.textItems} | \`${sample}\` | ${mark}${reasonSuffix} |`,
      );
      if (row.status === "FAIL") totalFails += 1;
      allRows.push({ fixture: name, ...row });
    }
  }

  lines.push("");
  lines.push(
    totalFails === 0
      ? "**SUMMARY**: ✓ all fixtures match SPEC."
      : `**SUMMARY**: ✗ ${totalFails} row(s) failed — see table above.`,
  );

  process.stdout.write(`${lines.join("\n")}\n`);

  // 退出码：任意行 FAIL → 1
  process.exit(totalFails === 0 ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(`verify-fixture-matrix failed: ${error?.stack ?? error}\n`);
  process.exit(2);
});