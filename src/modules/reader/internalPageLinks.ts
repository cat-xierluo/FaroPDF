import type { PageRectPt } from "./pageGeometry";

/** 只把本 PDF 内的目标页和默认 viewport 几何传给界面。 */
export interface InternalPageLink extends PageRectPt {
  pageNumber: number;
}

export type ReadPageLinks = (pageIndex: number, signal?: AbortSignal) => Promise<InternalPageLink[]>;

interface Destinations {
  numPages: number;
  getDestination?(name: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
}

/** 大纲与页内链接共用。目标数组首项可以是对象引用，也可以是零基页号。 */
export async function resolveDestination(document: Destinations, dest: unknown): Promise<number | undefined> {
  try {
    const target = typeof dest === "string" ? await document.getDestination?.(dest) : dest;
    if (!Array.isArray(target) || target[0] == null) return;
    const ref: unknown = target[0];
    const index = typeof ref === "number" ? ref
      : typeof ref === "object" ? await document.getPageIndex?.(ref) : undefined;
    if (index !== undefined && Number.isInteger(index) && index >= 0 && index < document.numPages) {
      return index + 1;
    }
  } catch {
    // 单个损坏的命名目标或引用不能使整个大纲或链接层失效。
  }
}

interface LinkViewport {
  width: number;
  height: number;
  convertToViewportPoint?: (x: number, y: number) => number[];
}

function readLinkRect(viewport: LinkViewport, source: unknown): PageRectPt | null {
  if (!Array.isArray(source) || source.length !== 4 || !source.every(Number.isFinite)) return null;
  // 让 PDF.js 处理 CropBox、UserUnit、固有 /Rotate 及 PDF 的左下原点。
  if (!viewport.convertToViewportPoint) return null;
  const [x1, y1] = viewport.convertToViewportPoint(source[0], source[1]);
  const [x2, y2] = viewport.convertToViewportPoint(source[2], source[3]);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const x = Math.max(0, Math.min(x1, x2));
  const y = Math.max(0, Math.min(y1, y2));
  const width = Math.min(viewport.width, Math.max(x1, x2)) - x;
  const height = Math.min(viewport.height, Math.max(y1, y2)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export async function internalPageLinks(
  document: Destinations,
  viewport: LinkViewport,
  annotations: unknown[],
  signal?: AbortSignal,
): Promise<InternalPageLink[]> {
  const links: InternalPageLink[] = [];
  for (const annotation of annotations) {
    if (signal?.aborted) return [];
    if (!annotation || typeof annotation !== "object") continue;
    const item = annotation as Record<string, unknown>;
    if (item.subtype !== "Link" || item.dest == null ||
      item.url || item.unsafeUrl || item.action || item.actions || item.attachment ||
      item.js || item.isTooltipOnly || item.setOCGState || item.resetForm ||
      (typeof item.annotationFlags === "number" && (item.annotationFlags & 0x23))) continue;
    const rect = readLinkRect(viewport, item.rect);
    if (!rect) continue;
    const pageNumber = await resolveDestination(document, item.dest);
    if (pageNumber) links.push({ ...rect, pageNumber });
  }
  return links;
}
