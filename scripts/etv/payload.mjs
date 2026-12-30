/**
 * etv 受控 fixture 装载 —— 把仓内 fixture 读成可注入 WKWebView 的 payload。
 *
 * 走真实输入链（Toolbar `<input type="file">` + DataTransfer + change 事件），
 * fixture 字节在 Node 侧读出、base64 后随 Runtime.evaluate 参数进页面；
 * 页面内重组为 File。装载校验（存在 / 非空 / %PDF 头）在连接 CDP 之前完成，
 * 避免把「fixture 问题」误报成「inspector 或产品问题」。
 */
import { basename } from "node:path";

/**
 * @param {(path: string) => Buffer} readFileSync 可注入（node:test 用假 fs）
 * @param {string} fixturePath
 * @returns {{ ok: true, byteLength: number, fileName: string, base64: string } | { ok: false, reason: string }}
 */
export function loadFixture(readFileSync, fixturePath) {
  let bytes;
  try {
    bytes = readFileSync(fixturePath);
  } catch (error) {
    return { ok: false, reason: `fixture 不可读：${error instanceof Error ? error.message : String(error)}` };
  }
  if (!bytes || bytes.length === 0) {
    return { ok: false, reason: "fixture 是空文件" };
  }
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { ok: false, reason: "fixture 不是 PDF（缺 %PDF- 头）" };
  }
  return {
    ok: true,
    byteLength: bytes.length,
    fileName: basename(fixturePath),
    base64: bytes.toString("base64"),
  };
}
