/**
 * ISS-SEC-01（2026-08-29）安全回归门禁：脚本型恶意 PDF 的负断言。
 *
 * 背景：CVE-2026-16633 / GHSA-hq66-cqwq-w95j——pdfjs-dist API 层
 * `enableScripting` 默认 true 时，恶意 PDF 可在宿主上下文执行攻击者 JS。
 * 本文件证明：走生产安全 factory（pdfDocumentFactory.getDocumentSecurely，
 * enableScripting=false / isEvalSupported=false）打开携带 /OpenAction、
 * 文档级 name tree、页面 /AA、Link 注解四类 JavaScript 向量的 fixture 时，
 * 打开 / 文字抽取 / 搜索 / 缩略图 / 主渲染 / 文字层路径都不会评估 payload：
 * - 宿主 Function/eval 编译源里不出现 payload marker；
 * - 全局标记 globalThis.__faropdfPwned__ 不被写入；
 * - Tauri IPC 入口 __TAURI_INTERNALS__ 不被触碰；
 * - DOM 不被插入 script/iframe 等新节点。
 *
 * 覆盖边界：jsdom + legacy fake worker（与 reader-renders.test.ts 同层）；
 * 真 Worker / WKWebView 层由 verify:reader-e2e（chromium 真 Worker，同一
 * loadPdfFromBytes 生产链路）与 PM 收口实机覆盖。测试不联网、不触碰用户文件。
 *
 * fixture 来源：tests/fixtures/reader/generate-malicious.mjs（确定性字节，
 * 本文件首跑时若磁盘缺失会重建，并断言已入仓产物与 builder 输出逐字节一致）。
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import {
  loadPdfFromBytes,
  type PdfJsReaderAdapter,
} from "../../src/modules/reader/pdfReaderService";
import { getDocumentSecurely } from "../../src/modules/reader/pdfDocumentFactory";
// fixture builder 是无依赖的 .mjs（repo fixture 脚本约定）；无类型声明，运行时由 vite 解析。
import { buildMaliciousScriptPdf, PAYLOAD_MARKER } from "../fixtures/reader/generate-malicious.mjs";

const fixturePath = resolve(process.cwd(), "tests/fixtures/reader/malicious-script.pdf");

const require = createRequire(import.meta.url);
const legacyWorkerHref = pathToFileURL(
  require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
).href;

/**
 * 生产 factory + jsdom 可用的 fake worker 配置。getDocument 即生产代码路径
 * （pdfDocumentFactory.getDocumentSecurely——defaultAdapter 同款），worker
 * 配置换成 fake worker 是测试环境限制（jsdom 无真 Worker），与
 * reader-renders.test.ts 的 fakeWorkerAdapter 策略一致。
 */
const productionFactoryAdapter: PdfJsReaderAdapter = {
  configureWorker: async () => {
    const { GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // vitest 下 import.meta.url 是 http:（vite serve），node ESM loader 只支持
    // file:/data:。用 require.resolve 拿 worker 真路径转 file: URL，fake worker
    // 才能 import（同 reader-renders.test.ts）。
    GlobalWorkerOptions.workerSrc = legacyWorkerHref;
  },
  getDocument: (params) => getDocumentSecurely(params),
};

beforeAll(async () => {
  if (!existsSync(fixturePath)) {
    await writeFile(fixturePath, buildMaliciousScriptPdf());
  }
});

describe("ISS-SEC-01 恶意脚本 PDF 负断言", () => {
  test("fixture 自证：结构合法（可被 pdfjs 打开）且确实携带脚本 payload", async () => {
    const bytes = new Uint8Array(await readFile(fixturePath));
    const raw = Buffer.from(bytes).toString("latin1");

    // 字节层面携带四类向量 + marker（防 fixture 漂移成无害文档，让负断言空转）。
    expect(raw).toContain("%PDF-");
    expect(raw).toContain("/JavaScript");
    expect(raw).toContain("/OpenAction");
    expect(raw).toContain("/Names");
    expect(raw).toContain("/AA");
    expect(raw).toContain("/Annots");
    expect(raw).toContain(PAYLOAD_MARKER);

    // 已入仓产物与 builder 输出逐字节一致（确定性构建的 tamper 检查）。
    expect(Buffer.compare(Buffer.from(bytes), Buffer.from(buildMaliciousScriptPdf()))).toBe(0);
  });

  test("打开 / 文字抽取 / 搜索 / 缩略图 / 渲染全路径不执行 payload（宿主上下文无副作用）", async () => {
    const bytes = new Uint8Array(await readFile(fixturePath));

    // ---- 宿主观察哨兵安装 ----
    // 1) Function / eval 编译源记录（pdfjs scripting 沙箱与字体 PostScript
    //    编译最终都落到这两个口子）。包装而非替换语义：其余代码不受影响，
    //    只断言「marker 相关源码从未被编译」。
    const compiledSources: string[] = [];
    const OriginalFunction = globalThis.Function;
    const originalEval = globalThis.eval;
    // 包装而非替换语义：`new Function(...)`（构造）走 Reflect.construct 委托，
    // 普通调用走原 Function——合法使用者不受影响，仅记录编译源供 marker 断言。
    function FunctionSentinel(this: unknown, ...args: string[]) {
      compiledSources.push(args[ args.length - 1 ] ?? "");
      if (new.target) {
        return Reflect.construct(OriginalFunction, args, new.target) as (...fnArgs: never[]) => unknown;
      }
      return OriginalFunction(...args);
    }
    // 语义透明性关键（2026-08-29 实跑教训）：pdfjs 6.2.108 legacy 构建内联
    // core-js，模块初始化会读 `Function.prototype.call/.bind`——sentinel 的
    // 默认 prototype 是普通对象（无 call/bind），会把无关库直接炸掉。把
    // prototype 与原型链都指回原 Function，属性读取与 instanceof 完全透明。
    Object.setPrototypeOf(FunctionSentinel, OriginalFunction);
    FunctionSentinel.prototype = OriginalFunction.prototype;
    (globalThis as { Function: FunctionConstructor }).Function =
      FunctionSentinel as unknown as FunctionConstructor;
    (globalThis as { eval?: (source: string) => unknown }).eval = (source: string) => {
      compiledSources.push(source);
      return originalEval.call(globalThis, source);
    };

    // 2) Tauri IPC 入口触碰检测：任何宿主侧 payload 想借 __TAURI_INTERNALS__
    //    调 Rust command 都会先读取该属性。
    let tauriInternalsAccessed = false;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get() {
        tauriInternalsAccessed = true;
        return undefined;
      },
    });

    // 3) DOM 基线快照（负断言：除我们自建的 canvas/container 外无新增节点）。
    const bodyChildrenBefore = document.body.childNodes.length;
    const allowListTags = new Set(["CANVAS", "DIV"]);

    try {
      const doc = await loadPdfFromBytes(
        { data: bytes, fileName: "malicious-script.pdf", filePath: fixturePath },
        productionFactoryAdapter,
      );

      // 文档正常打开：安全基线不是「拒开」，而是「可读不执行」。
      expect(doc.metadata.pageCount).toBe(1);
      expect(doc.metadata.textLayerStatus).not.toBe("unknown");

      // 文字抽取（搜索索引 / OCR raw 输入同路径）。
      const pageText = await doc.getPageText(0);
      expect(pageText.text).toContain("FAROPDF SEC benign searchable text");
      const rawContent = await doc.getRawTextContent(0);
      expect(rawContent).not.toBeNull();

      // 搜索几何路径。
      const rects = await doc.findTextRects(0, "benign");
      expect(rects.length).toBeGreaterThan(0);

      // 缩略图路径（jsdom 无 2d context：宽度已被写入，渲染安全早退）。
      const thumbCanvas = document.createElement("canvas");
      await doc.renderThumbnail(0, thumbCanvas, 120);
      expect(thumbCanvas.width).toBeGreaterThan(0);

      // 主渲染路径。
      const pageCanvas = document.createElement("canvas");
      document.body.appendChild(pageCanvas);
      await doc.renderPageToCanvas(0, pageCanvas, 1);

      // 文字层路径（条件执行）：jsdom 没有 canvas 2d context 时，pdfjs 6.2.108
      // TextLayer 内部 WeakMap 以 null ctx 为 key 直接抛 TypeError，且该异步
      // 不经返回 promise 传播（产生 unhandled rejection 并挂起测试）——环境
      // 缺口不是安全信号，此路径的真实覆盖在 verify:reader-e2e（chromium 真
      // 浏览器 + 真 Worker，qa02-verify.mjs 断言 textLayer span 渲染成功）。
      const hasCanvas2d = document.createElement("canvas").getContext("2d") !== null;
      if (hasCanvas2d) {
        const textLayerContainer = document.createElement("div");
        document.body.appendChild(textLayerContainer);
        await doc.renderTextLayer(0, textLayerContainer, 1).catch(() => undefined);
      }

      // outline 路径（无 /Outlines → 空树）。
      expect(await doc.getOutline()).toEqual([]);

      await doc.destroy();

      // ---- 负断言 ----
      const compiled = compiledSources.join("\n---\n");
      expect(compiled).not.toContain(PAYLOAD_MARKER);
      expect(compiled).not.toContain("__faropdfPwned__");
      expect((globalThis as Record<string, unknown>).__faropdfPwned__).toBeUndefined();
      expect(tauriInternalsAccessed).toBe(false);

      // DOM：除我们自建的 canvas/div 外无新增节点（无 script/iframe 注入）。
      const added = Array.from(document.body.childNodes).slice(bodyChildrenBefore);
      for (const node of added) {
        expect(allowListTags.has(node.nodeName)).toBe(true);
      }
      expect(document.querySelectorAll("script[src], iframe, object, embed").length).toBe(0);
    } finally {
      // ---- 哨兵拆除 ----
      (globalThis as { Function: FunctionConstructor }).Function = OriginalFunction;
      (globalThis as { eval?: (source: string) => unknown }).eval = originalEval;
      delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
    // 单测试覆盖「打开 + 文字 + 搜索 + 缩略图 + 渲染 + outline」全路径，
    // pdfjs 加载 + fake worker 冷启动在 CI 负载下可超 vitest 默认 5s，给 30s。
  }, 30_000);
});
