import type { PageRotation } from "../../shared/pdf/types";

/**
 * ISS-RDR-02 逐页几何纯函数：阅读旋转下的页面尺寸与矩形变换。
 *
 * 语义约定（与 PDF.js `getViewport({ rotation })` 一致，rotation 为绝对值、
 * 顺时针）：页面默认 viewport（只含页面自身 /Rotate）宽高为 W×H 时，
 * 叠加用户阅读旋转 R 后：
 * - R=90/270：布局宽高对调（H×W）；
 * - R=180：宽高不变；
 * - 默认域（左上原点）矩形随内容顺时针旋转到用户视角。
 */

export interface PageSizePt {
  width: number;
  height: number;
}

export interface PageRectPt {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 90/270 时宽高对调，其余保持（rotated viewport 的布局尺寸语义）。 */
export function rotatedPageSize(size: PageSizePt, rotation: PageRotation): PageSizePt {
  if (rotation === 90 || rotation === 270) {
    return { width: size.height, height: size.width };
  }
  return { width: size.width, height: size.height };
}

/**
 * 把默认 viewport 域（左上原点）的矩形旋转到用户视角（顺时针，与 canvas 一致）。
 * pageWidthPt / pageHeightPt 为默认 viewport 尺寸（pt，任意 scale——比例因子会在
 * 消费侧 × zoom 时统一施加，这里只做旋转）。
 */
export function rotateRectToRotation(
  rect: PageRectPt,
  pageWidthPt: number,
  pageHeightPt: number,
  rotation: PageRotation,
): PageRectPt {
  switch (rotation) {
    case 90:
      // 顺时针 90°：旧左上角 → 新右上角；(x, y) → (H − y, x)
      return { x: pageHeightPt - rect.y - rect.height, y: rect.x, width: rect.height, height: rect.width };
    case 180:
      return {
        x: pageWidthPt - rect.x - rect.width,
        y: pageHeightPt - rect.y - rect.height,
        width: rect.width,
        height: rect.height,
      };
    case 270:
      // 逆时针 90°（= 顺时针 270°）：(x, y) → (y, W − x)
      return { x: rect.y, y: pageWidthPt - rect.x - rect.width, width: rect.height, height: rect.width };
    default:
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }
}
