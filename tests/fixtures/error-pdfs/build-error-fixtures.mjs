/**
 * 错误恢复验收 fixture 生成器（CORE-01 弹药卡：error-recovery e2e 专用）。
 *
 * 用途：运行时生成三类错误 PDF 到临时目录（os.tmpdir，不入仓，与
 * tests/fixtures/reader/generate-continuous.mjs 的运行时模式一致），
 * 供 tests/e2e/error-recovery.test.ts 在 beforeAll 中使用：
 *
 *   1. encrypted-user-password.pdf —— 加密 PDF（user password）。
 *      pdf-lib 不支持加密（save() 无加密参数），沿用仓内既有基建：
 *      复制 tests/fixtures/reader/encrypted.pdf（pdf-lib 生成明文 + 系统
 *      qpdf AES-256 加密的入仓产物，生成脚本见同目录 generate-encrypted.mjs），
 *      密码常量直接 import 其 ENCRYPTED_FIXTURE_PASSWORD，单一事实来源。
 *   2. truncated.pdf —— 截断损坏 PDF：pdf-lib 生成合法 3 页 PDF 后取前半字节
 *      （丢 xref / trailer / %%EOF），PDF.js 稳定抛 InvalidPDFException
 *      （与 reader/generate-corrupt.mjs 同策略，此处独立生成便于控制页数）。
 *   3. fake.pdf —— 伪 PDF：扩展名 .pdf 但内容为纯文本，非 PDF 结构。
 *   4. empty.pdf —— 空文件：0 字节。
 *
 * 全程只用仓内依赖（pdf-lib）与 Node 内置模块，零新依赖、零外部进程。
 */

import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/**
 * 加密 fixture 的 user password。
 *
 * 与 tests/fixtures/reader/generate-encrypted.mjs 的 ENCRYPTED_FIXTURE_PASSWORD
 * 保持一致（该脚本即加密产物的生成源）。**不可 import 那个脚本取常量**：它是
 * 带顶层副作用的生成脚本（pdf-lib 生成 + qpdf 加密 + process.exit），import
 * 会在测试进程里直接执行并杀掉 worker。
 */
export const FIXTURE_PASSWORD = "test123";

const READER_ENCRYPTED_PDF = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../reader/encrypted.pdf",
);

/** pdf-lib 生成确定性合法 PDF（3 页 A4，每页带可区分文字），返回 Uint8Array。 */
async function buildValidThreePagePdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle("FaroPDF Error-Ammo Valid Base");
  pdf.setProducer("error-recovery fixture generator");
  const font = await pdf.embedFont(StandardFonts.Helvetica);

  for (let pageNumber = 1; pageNumber <= 3; pageNumber += 1) {
    const page = pdf.addPage([595.28, 841.89]);
    page.drawText(`Error fixture base page ${pageNumber} of 3.`, {
      x: 48,
      y: 780,
      size: 14,
      font,
      color: rgb(0.1, 0.15, 0.18),
    });
  }

  // 不用 object streams：截断后头部仍是经典 xref 风格结构，PDF.js 头部可识别。
  return pdf.save({ useObjectStreams: false });
}

/**
 * 生成错误恢复 e2e 全套 fixture 到 outDir（不存在则创建）。
 *
 * @param {string} outDir 输出目录（e2e 侧传 os.tmpdir 下的 mkdtemp 结果）
 * @returns {Promise<{encryptedPdf: string, truncatedPdf: string, fakePdf: string, emptyPdf: string}>}
 *   各 fixture 绝对路径。
 */
export async function buildErrorFixtures(outDir) {
  await mkdir(outDir, { recursive: true });

  // 1. 加密 PDF：既有基建产物原样复制（qpdf AES-256，user password 见 FIXTURE_PASSWORD）。
  const encryptedPdf = join(outDir, "encrypted-user-password.pdf");
  await copyFile(READER_ENCRYPTED_PDF, encryptedPdf);

  // 2. 截断损坏 PDF：合法 PDF 前半字节（丢 xref / trailer）。
  const validBytes = await buildValidThreePagePdf();
  const truncatedPdf = join(outDir, "truncated.pdf");
  await writeFile(truncatedPdf, validBytes.subarray(0, Math.floor(validBytes.length / 2)));

  // 3. 伪 PDF：.pdf 扩展名 + 非 PDF 内容。
  const fakePdf = join(outDir, "fake.pdf");
  await writeFile(fakePdf, "This is definitely not a PDF document, just plain text.", "utf8");

  // 4. 空文件：0 字节。
  const emptyPdf = join(outDir, "empty.pdf");
  await writeFile(emptyPdf, new Uint8Array(0));

  return { encryptedPdf, truncatedPdf, fakePdf, emptyPdf };
}
