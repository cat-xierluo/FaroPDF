/**
 * ISS-SEC-01（2026-08-29）：安全 factory 参数硬覆盖的单测。
 *
 * 用 vi.mock 捕获传给 pdfjs getDocument 的最终参数，证明：
 * 1. 调用方即使显式传 enableScripting:true / isEvalSupported:true，
 *    factory 在 spread 之后仍会硬性压回 false（CVE-2026-16633  mitigation
 *    的核心语义——caller 无法重新打开执行面）；
 * 2. standardFontDataUrl 始终是主线程解析后的绝对 URL（ISS-QA-02 第 3 版
 *    blob worker 相对路径修复保留）；
 * 3. loadingTask 原样透传（pdfReaderService 拿到的就是 pdfjs 返回值）。
 *
 * 真实 pdfjs 行为（带恶意 fixture 的负断言）见
 * tests/e2e/pdf-script-security.test.ts——两层互补。
 */
import { describe, expect, test, vi } from "vitest";

const { getDocumentMock, loadingTask } = vi.hoisted(() => {
  const loadingTask = { promise: Promise.resolve({ numPages: 1 }), destroy: async () => undefined };
  return { getDocumentMock: vi.fn((_params: unknown) => loadingTask), loadingTask };
});

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: getDocumentMock,
}));

import { getDocumentSecurely, PDF_SECURITY_BASELINE } from "./pdfDocumentFactory";

describe("pdfDocumentFactory（ISS-SEC-01 安全 factory）", () => {
  test("PDF_SECURITY_BASELINE 固定为全 false", () => {
    expect(PDF_SECURITY_BASELINE).toEqual({ enableScripting: false, isEvalSupported: false });
  });

  test("调用方传 enableScripting:true 也会被硬性覆盖为 false", async () => {
    await getDocumentSecurely({
      data: new Uint8Array([1, 2, 3]),
      enableScripting: true,
      isEvalSupported: true,
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(1);
    expect(getDocumentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        enableScripting: false,
        isEvalSupported: false,
      }),
    );
    // 覆盖必须发生在 spread 之后：入参其余字段不被丢弃。
    expect(getDocumentMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.any(Uint8Array) }),
    );
  });

  test("未传安全参数时同样带安全基线 + standardFontDataUrl 为绝对 URL", async () => {
    await getDocumentSecurely({ data: new Uint8Array([9]) });

    expect(getDocumentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        enableScripting: false,
        isEvalSupported: false,
      }),
    );
    const params = getDocumentMock.mock.calls[0]?.[0] as unknown as { standardFontDataUrl?: string };
    // 绝对 URL（无 base 也能解析；ISS-QA-02 第 3 版：blob worker 里相对路径会解析失败）。
    const parsed = new URL(params.standardFontDataUrl ?? "");
    expect(parsed.pathname.endsWith("/standard_fonts/")).toBe(true);
  });

  test("预定义字符映射与标准字体固定使用本地同源资源", async () => {
    await getDocumentSecurely({
      data: new Uint8Array([0]),
      cMapUrl: "https://example.invalid/maps/",
      cMapPacked: false,
      standardFontDataUrl: "https://example.invalid/fonts/",
    });
    expect(getDocumentMock).toHaveBeenLastCalledWith(expect.objectContaining({
      cMapUrl: new URL("/cmaps/", document.baseURI).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("/standard_fonts/", document.baseURI).href,
    }));
  });

  test("loadingTask 原样透传给上层", async () => {
    const result = await getDocumentSecurely({ data: new Uint8Array([1]) });
    expect(result).toBe(loadingTask as unknown as Awaited<ReturnType<typeof getDocumentSecurely>>);
  });
});
