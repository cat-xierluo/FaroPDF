#!/usr/bin/env node
/**
 * verify:frozen-surface — ISS-CORE-01 验收弹药（bundle eager 门禁）。
 *
 * 背景：DEC-203 / DEC-205 冻结第一版 UI 表面与首屏 bundle。第一阶段产品
 * 不应 eager load 任何冻结模块（pdf-lib / @pdf-lib/fontkit / OCR pipeline /
 * 页面管理 / 批注写入 / 表单 / 签名 / 水印 / Bates / 压缩 / 密码 / 内容编辑），
 * 允许 dynamic import / 路由分包存在。
 *
 * 工作：
 *   1. 读 dist/index.html，提取入口 script（type="module" / modulepreload）
 *   2. 列 dist/assets/*.js，对每个 chunk 内容搜索冻结模块签名（经 minify 仍
 *      保留的字符串：bare module specifier、错误消息、URL 路径等）。
 *   3. 输出"模块 → 所在 chunks → 是否首屏 eager"映射表。
 *
 * 退出码：
 *   0 — 映射生成成功且无冻结模块进入首屏 eager chunk
 *   1 — 检测到冻结模块进入首屏 eager chunk
 *   2 — dist 缺失（请先 pnpm run build）
 *
 * 用法：
 *   node scripts/verify-frozen-surface.mjs
 */
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { URL } from "node:url";
import ts from "typescript";

const PROJECT_ROOT = process.cwd();
const DIST = resolve(PROJECT_ROOT, "dist");
const ASSETS = resolve(DIST, "assets");
const INDEX_HTML = resolve(DIST, "index.html");

/**
 * 冻结模块签名。
 * 签名 = 在产物 chunk 中能可靠识别该模块是否被打包的字符串集合。
 * 选择标准：经 minify 不被改写、出现在模块产物代码或注释里的字符串。
 */
const FROZEN_SIGNATURES = [
  {
    name: "pdf-lib",
    label: "PDF 写入引擎（导出/扁平化/水印/批注写入/表单扁平化）",
    signatures: ["pdf-lib", "PDFDocument"],
  },
  {
    name: "@pdf-lib/fontkit",
    label: "PDF 字体嵌入（导出引擎子依赖）",
    signatures: ["@pdf-lib/fontkit", "fontkit"],
  },
  {
    name: "pdfjs-dist (legacy worker)",
    label: "PDF 渲染/文字层解析（Reader 实际依赖，必须 eager）",
    signatures: ["pdfjs-dist", "pdf.worker"],
    /** pdfjs 是 Reader 渲染必须，单独 chunk 是预期，不是缺陷。 */
    expectedLazy: true,
  },
  {
    name: "OCR pipeline",
    label: "扫描件 OCR 引擎（OcrBridge / OcrJobController / OcrPostProcessor）",
    signatures: ["OcrBridge", "OcrJobController", "OcrPostProcessor"],
  },
  {
    name: "页面管理 (PageOrganizer)",
    label: "页面网格（旋转/删除/重排，独立 workspace）",
    signatures: ["PageOrganizer", "page-organizer"],
  },
  {
    name: "批注写入 / AnnotationService",
    label: "批注 sidecar 持久化（AnnotationService / AnnotationRepository）",
    signatures: ["AnnotationService", "AnnotationRepository", "annotation/AnnotationService"],
  },
  {
    name: "Forms (formService)",
    label: "AcroForm 字段读写 / 签名 / 扁平化",
    signatures: ["formService", "FormService", "useFormController"],
  },
  {
    name: "导出引擎 (pdfOperationEngine)",
    label: "PDF 写回引擎（导出/扁平化/水印/密码的 orchestration）",
    signatures: ["pdfOperationEngine", "createPdfOperationEngine"],
  },
  {
    name: "遮蔽引擎 (redactionEngine)",
    label: "涂黑矩形 / 坐标转换",
    signatures: ["redactionEngine", "applyRedaction", "regionsScreenToPdf"],
  },
  {
    name: "内容编辑 (pdf-edit-content / pdf-add-image)",
    label: "PDF 文字/图像/链接编辑占位功能",
    signatures: ["pdf-edit-content", "pdf-add-image", "pdf-add-text"],
  },
];

function extractEntryScriptPaths(html) {
  // 抓 <script type="module" src="/assets/..."> + <link rel="modulepreload" href="/assets/...">
  const patterns = [
    /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+\.js)"/g,
    /<link[^>]+rel="modulepreload"[^>]+href="(\/assets\/[^"]+\.js)"/g,
    /<script[^>]+src="(\/assets\/[^"]+\.js)"/g,
  ];
  const found = new Set();
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      found.add(match[1]);
    }
  }
  return [...found];
}

async function fileExists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (!(await fileExists(INDEX_HTML))) {
    console.error(
      `[verify:frozen-surface] dist/index.html 不存在 — 请先 pnpm run build`,
    );
    process.exit(2);
  }
  const html = await readFile(INDEX_HTML, "utf8");
  const entryPaths = extractEntryScriptPaths(html);
  if (entryPaths.length === 0) {
    console.error(
      `[verify:frozen-surface] 未能从 index.html 提取入口 script`,
    );
    process.exit(2);
  }

  const files = (await readdir(ASSETS)).filter(
    (f) => f.endsWith(".js") && !f.startsWith("__vite-browser-external"),
  );
  /** fileName -> rawContent */
  const chunks = new Map();
  for (const file of files) {
    const content = await readFile(resolve(ASSETS, file), "utf8");
    chunks.set(file, content);
  }

  // HTML 不一定列出所有同步依赖，尤其是具名 import 和转出。只遍历静态边，
  // 不把 Vite 的动态 import 预加载映射当成首屏依赖。
  const eager = new Set(entryPaths);
  for (const path of eager) {
    const code = chunks.get(path.slice("/assets/".length));
    if (code === undefined) throw new Error("缺少入口依赖 " + path);
    const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const dep = new URL(specifier.text, "https://bundle.invalid" + path);
      if (dep.pathname.startsWith("/assets/") && dep.pathname.endsWith(".js")) eager.add(dep.pathname);
    }
  }
  // 对每个 FROZEN_SIGNATURES，扫所有 chunks
  const mapping = [];
  for (const frozen of FROZEN_SIGNATURES) {
    const presentIn = [];
    for (const [fileName, content] of chunks.entries()) {
      const matched = frozen.signatures.some((sig) =>
        content.includes(sig),
      );
      if (matched) presentIn.push(fileName);
    }
    const eagerInEntry = presentIn.filter((f) =>
      eager.has(`/assets/${f}`),
    );
    mapping.push({
      name: frozen.name,
      label: frozen.label,
      chunks: presentIn,
      eagerInEntry,
      expectedLazy: frozen.expectedLazy === true,
    });
  }

  // 输出
  const title = "=== 冻结模块 → chunk 映射（CORE-01 验收弹药 #2）===";
  console.log(title);
  console.log(`首屏入口脚本：${[...eager].join(", ")}`);
  console.log("");
  console.log("模块 | 所在 chunks | 首屏 eager | 期望");
  console.log("--- | --- | --- | ---");
  for (const m of mapping) {
    const eagerMark =
      m.eagerInEntry.length === 0
        ? "✅ no"
        : m.expectedLazy
          ? `⚠️ lazy expected (实际 eager: ${m.eagerInEntry.join(", ")})`
          : `❌ YES（${m.eagerInEntry.join(", ")}）`;
    const expected = m.expectedLazy ? "（应 lazy）" : "（应 not eager）";
    console.log(`${m.name} | ${m.chunks.join(", ") || "(无)"} | ${eagerMark} | ${expected}`);
  }
  console.log("");

  const violations2 = mapping.filter((m) => m.eagerInEntry.length > 0 && !m.expectedLazy);
  const lazyExpectedButEager = mapping.filter((m) => m.eagerInEntry.length > 0 && m.expectedLazy);
  if (violations2.length > 0) {
    console.error(
      `❌ FAIL：${violations2.length} 个冻结模块出现在首屏 eager chunk：` +
        violations2.map((m) => m.name).join("、"),
    );
  }
  if (lazyExpectedButEager.length > 0) {
    console.warn(
      `⚠️  WARNING：${lazyExpectedButEager.length} 个预期 lazy 模块实际 eager：` +
        lazyExpectedButEager.map((m) => m.name).join("、"),
    );
  }
  if (violations2.length === 0 && lazyExpectedButEager.length === 0) {
    console.log("✅ PASS：所有冻结模块不在首屏 eager chunk。");
  }

  if (violations2.length > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("[verify:frozen-surface] 异常:", err);
  process.exit(2);
});
