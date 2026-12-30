import test from "node:test";
import assert from "node:assert/strict";
import { loadFixture } from "./payload.mjs";

/** 最小合法 PDF 头 fixture（内容不进断言，头校验用）。 */
const pdfBytes = Buffer.from("%PDF-1.7\n%fake-but-shaped-like-a-pdf\n", "latin1");

test("合法 PDF fixture 装载出 base64 payload 与文件名", () => {
  const result = loadFixture(() => pdfBytes, "tests/fixtures/expert/reference.pdf");
  assert.equal(result.ok, true);
  assert.equal(result.fileName, "reference.pdf");
  assert.equal(result.byteLength, pdfBytes.length);
  assert.equal(Buffer.from(result.base64, "base64").equals(pdfBytes), true, "base64 可无损还原");
});

test("fixture 不可读 → 明确 reason，不抛异常", () => {
  const result = loadFixture(() => {
    throw new Error("ENOENT: no such file");
  }, "tests/fixtures/expert/missing.pdf");
  assert.equal(result.ok, false);
  assert.match(result.reason, /fixture 不可读：ENOENT/);
});

test("空文件与非 PDF 头 fail-closed", () => {
  assert.match(loadFixture(() => Buffer.alloc(0), "x.pdf").reason, /空文件/);
  assert.match(loadFixture(() => Buffer.from("<html>not a pdf</html>"), "x.pdf").reason, /缺 %PDF- 头/);
});

test("只有 %PDF- 前缀的 5 字节也不误判为空", () => {
  const result = loadFixture(() => Buffer.from("%PDF-", "latin1"), "tiny.pdf");
  assert.equal(result.ok, true);
  assert.equal(result.fileName, "tiny.pdf");
});
