/**
 * ISS-SEC-01（2026-08-29）：全仓唯一允许触碰 pdfjs `getDocument` 的安全 factory。
 *
 * 背景：CVE-2026-16633 / GHSA-hq66-cqwq-w95j——pdfjs-dist 5.6.83 ~ 6.2.107
 * 区间内，API 层 `enableScripting` 默认为 true；宿主页面若再没有限制
 * `script-src` 的 CSP，恶意 PDF 携带的 JavaScript 会在宿主上下文执行。
 * FaroPDF 面向卷宗、证据与外部来件，「用户主动打开文件」不是信任边界。
 *
 * 收敛规则（评审约束，禁止绕过）：
 * 1. 生产代码不得另行 import pdfjs 的 `getDocument`——reader 打开、缩略图、
 *    表单、搜索、OCR 抽取等所有路径共用本 factory（经 pdfReaderService 的
 *    defaultAdapter / loadPdfFromBytes，旁路不得自行建 loadingTask）。
 * 2. `enableScripting` / `isEvalSupported` 在 spread **之后**硬性覆盖为
 *    false：调用方即使传入 true 也会被压掉（caller 无法重新打开执行面）。
 *    - `enableScripting=false`：不初始化 PDF JavaScript 评估（CVE 主向量）；
 *    - `isEvalSupported=false`：禁用字体 PostScript → Function 编译路径
 *      （CVE-2024-4367 同族），旧字体走解释器，性能影响可忽略。
 * 3. `standardFontDataUrl` 必须在主线程（页面 origin）解析成绝对 URL 再
 *    传给 pdfjs（ISS-QA-02 第 3 版：blob worker 内相对路径以 blob: 为 base
 *    解析失败 → 字体拿不到 → getTextContent 抛错）。
 */
import type { PdfJsLoadingTaskLike } from "./pdfReaderService";

type PdfJsDist = typeof import("pdfjs-dist");

/** pdfjs getDocument 的原生参数类型（pdfjs-dist 6.x）。 */
type PdfJsGetDocumentParams = NonNullable<Parameters<PdfJsDist["getDocument"]>[0]>;

/**
 * pdfjs-dist 6.x 的 `DocumentInitParameters` 类型未暴露 `enableScripting` /
 * `isEvalSupported`，但运行时读取它们（GHSA-hq66-cqwq-w95j 明示
 * `enableScripting` 默认 true）。本地补声明，避免各调用点散装 cast。
 */
export type SecurePdfDocumentParams = PdfJsGetDocumentParams & {
  enableScripting?: boolean;
  isEvalSupported?: boolean;
};

/** 安全开关的固定值：loadPdfFromBytes 与测试共同断言这份基线。 */
export const PDF_SECURITY_BASELINE = {
  enableScripting: false,
  isEvalSupported: false,
} as const;

/**
 * 以安全基线打开 PDF：全仓唯一 getDocument 出口。
 *
 * 返回 pdfjs 的 loadingTask（含 promise / destroy），供 loadPdfFromBytes
 * 统一拿 document 句柄。恶意 PDF 中的 /JavaScript action、/OpenAction 脚本、
 * 文档级 name tree 脚本在本基线下不会被评估（配套负断言见
 * tests/e2e/pdf-script-security.test.ts）。
 */
export async function getDocumentSecurely(params: SecurePdfDocumentParams): Promise<PdfJsLoadingTaskLike> {
  // ISS-QA-02 第 4 版（2026-08-15）：全线使用 legacy 构建——现代构建用
  // `Map.prototype.getOrInsertComputed`（Safari 26 才有），macOS 15 WKWebView
  // 下 render/getTextContent 直接 TypeError（DEC-200）。worker 与主线程 API
  // 必须同构建版本。
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // 预定义中文编码依赖本地 CMap。只提供资源目录，具体表由 PDF.js 按需加载。
  const assetUrl = (path: string) =>
    typeof document !== "undefined" ? new URL(path, document.baseURI).href : path;
  return getDocument({
    ...params,
    standardFontDataUrl: assetUrl("/standard_fonts/"),
    cMapUrl: assetUrl("/cmaps/"),
    cMapPacked: true,
    // 安全基线硬覆盖：任何调用方都不能打开脚本执行面。
    ...PDF_SECURITY_BASELINE,
  }) as unknown as PdfJsLoadingTaskLike;
}
