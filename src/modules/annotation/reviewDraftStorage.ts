import type { PdfDocumentState } from "../../shared/pdf/types";
import { createLocalStorageAnnotationStorage } from "./repository";
import { deriveAnnotationSidecarPath, parseAnnotationSidecar } from "./sidecar";

type SourceDocument = Pick<PdfDocumentState, "path" | "name" | "fingerprint" | "pageCount">;

/** 只在新草稿不存在时读取旧格式；保留旧记录，后续修改写入新身份的独立草稿。 */
export async function readReviewDraft(
  storage: Pick<Storage, "getItem" | "setItem">,
  identity: string,
  document: SourceDocument,
) {
  const key = "faropdf.review.v1." + identity;
  const raw = storage.getItem(key);
  const contentIdentity = identity.split(".")[0];
  let initial = raw;
  let expectedFingerprint = identity;
  let fromLegacySidecar = false;
  if (initial === null && contentIdentity !== identity) {
    initial = storage.getItem("faropdf.review.v1." + contentIdentity);
    expectedFingerprint = contentIdentity;
  }
  // 0.2.0 的批注使用 PDF.js fingerprint 和 sidecar 路径哈希。原生路径优先；
  // 旧浏览器文件输入仅有文件名，在确认相同 PDF fingerprint 和页数后才能兼容读取。
  if (initial === null && document.fingerprint) {
    const legacy = createLocalStorageAnnotationStorage(storage);
    for (const path of new Set([document.path, document.name].filter(Boolean))) {
      const previous = await legacy.readText(deriveAnnotationSidecarPath({
        path, fingerprint: document.fingerprint, pageCount: document.pageCount,
      }));
      if (previous !== undefined) {
        initial = previous;
        expectedFingerprint = document.fingerprint;
        fromLegacySidecar = true;
        break;
      }
    }
  }
  const data = initial === null ? null : parseAnnotationSidecar(initial);
  if (data && (data.document.fingerprint !== expectedFingerprint || data.document.pageCount !== document.pageCount ||
    data.annotations.some(m => !m.rects.length || !Number.isInteger(m.pageIndex) || m.pageIndex < 0 ||
      m.pageIndex >= document.pageCount || !/^#[0-9a-f]{6}$/i.test(m.color) ||
      (m.style?.fillColor && !/^#[0-9a-f]{6}$/i.test(m.style.fillColor))))) {
    throw new Error("本机批注草稿与当前 PDF 不匹配");
  }
  // PDF.js fingerprint 与页数不能证明两个文件的字节相同。旧格式记录仅作为
  // 待确认候选；新格式及完整内容摘要对应的记录才可自动加载。
  return { key, raw, data: fromLegacySidecar ? null : data,
    legacyCandidate: fromLegacySidecar ? data?.annotations ?? [] : [] };
}
