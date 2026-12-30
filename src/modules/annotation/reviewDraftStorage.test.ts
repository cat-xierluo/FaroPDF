import { describe, expect, test } from "vitest";
import type { PdfAnnotation } from "../../shared/pdf/annotation";
import { createLocalStorageAnnotationStorage } from "./repository";
import { buildAnnotationSidecar, deriveAnnotationSidecarPath } from "./sidecar";
import { readReviewDraft } from "./reviewDraftStorage";

const document = { path: "/fixture/sample.pdf", name: "sample.pdf", fingerprint: "synthetic-pdf-id", pageCount: 2 };
const identity = "content-digest.source-digest";
const mark: PdfAnnotation = {
  id: "synthetic-highlight", type: "highlight", pageIndex: 0,
  rects: [{ x: 10, y: 20, width: 40, height: 10 }], color: "#ffd34f",
  createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z",
};
const fixture = () => {
  const map = new Map<string, string>();
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
  return { map, storage, legacy: createLocalStorageAnnotationStorage(storage) };
};

describe("legacy annotation draft migration", () => {
  test.each([document.path, document.name])("reads the 0.2.0 draft from %s without rewriting its original record", async path => {
    const { storage, legacy, map } = fixture();
    const old = JSON.stringify(buildAnnotationSidecar({ document, annotations: [mark] }));
    await legacy.writeText(deriveAnnotationSidecarPath({ ...document, path }), old);
    const before = [...map];
    const loaded = await readReviewDraft(storage, identity, document);
    expect(loaded.key).toBe("faropdf.review.v1." + identity);
    expect(loaded.raw).toBeNull();
    expect(loaded.data).toBeNull();
    expect(loaded.legacyCandidate).toEqual([mark]);
    expect([...map]).toEqual(before);
  });

  test("a different content identity with the same weak fingerprint is only a pending recovery candidate", async () => {
    const { storage, legacy, map } = fixture();
    await legacy.writeText(deriveAnnotationSidecarPath(document), JSON.stringify(buildAnnotationSidecar({ document, annotations: [mark] })));
    const before = [...map];
    const loaded = await readReviewDraft(storage, "different-content.different-source", { ...document, name: "different.pdf", path: "/fixture/different.pdf" });
    expect(loaded.data).toBeNull();
    expect(loaded.legacyCandidate).toEqual([mark]);
    expect([...map]).toEqual(before);
  });

  test("an intentionally empty new draft does not resurrect an old highlight", async () => {
    const { storage, legacy } = fixture();
    await legacy.writeText(deriveAnnotationSidecarPath(document), JSON.stringify(buildAnnotationSidecar({ document, annotations: [mark] })));
    const empty = JSON.stringify(buildAnnotationSidecar({ document: { ...document, fingerprint: identity }, annotations: [] }));
    storage.setItem("faropdf.review.v1." + identity, empty);
    const loaded = await readReviewDraft(storage, identity, document);
    expect(loaded.raw).toBe(empty);
    expect(loaded.data?.annotations).toEqual([]);
    expect(loaded.legacyCandidate).toEqual([]);
  });

  test("the existing content-only draft takes precedence over the 0.2.0 record", async () => {
    const { storage, legacy } = fixture();
    await legacy.writeText(deriveAnnotationSidecarPath(document), JSON.stringify(buildAnnotationSidecar({ document, annotations: [mark] })));
    storage.setItem("faropdf.review.v1.content-digest", JSON.stringify(buildAnnotationSidecar({ document: { ...document, fingerprint: "content-digest" }, annotations: [] })));
    expect((await readReviewDraft(storage, identity, document)).data?.annotations).toEqual([]);
  });

  test("refuses a legacy record with mismatched document identification", async () => {
    const { storage, legacy } = fixture();
    await legacy.writeText(deriveAnnotationSidecarPath(document), JSON.stringify(buildAnnotationSidecar({ document: { ...document, fingerprint: "different" }, annotations: [mark] })));
    await expect(readReviewDraft(storage, identity, document)).rejects.toThrow("PDF 不匹配");
  });
});
