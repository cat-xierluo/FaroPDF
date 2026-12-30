export interface PageBox { x: number; y: number; width: number; height: number }

export interface PlacedMark {
  /** Normalised position of the image's top-left in the rotated display. */
  x: number;
  y: number;
  /** Image width in display units (PDF points). */
  width: number;
}

export interface ImagePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Counter-clockwise rotation applied around (x, y) in PDF user space. */
  rotate: 0 | 90 | 180 | 270;
}

/**
 * Map a position on the rotated page the reader sees to PDF user space.
 * The anchor is the image's unrotated bottom-left corner, which pdf-lib rotates
 * around. Coordinates follow the same transform PDF.js uses for its viewport.
 */
export function placedImageGeometry(
  pageRotation: number,
  box: PageBox,
  mark: PlacedMark,
  aspectRatio: number,
): ImagePlacement {
  if (!(aspectRatio > 0) || ![box.width, box.height, mark.x, mark.y, mark.width].every(Number.isFinite)) {
    throw new Error("页面几何无效，无法放置内容。");
  }
  const rotation = ((Math.round(pageRotation / 90) * 90) % 360 + 360) % 360 as 0 | 90 | 180 | 270;
  if (Math.abs(pageRotation - Math.round(pageRotation / 90) * 90) > 1e-6) {
    throw new Error("页面旋转角度不是 90° 的倍数，暂不支持放置内容。");
  }
  const quarterTurned = rotation === 90 || rotation === 270;
  const displayWidth = quarterTurned ? box.height : box.width;
  const displayHeight = quarterTurned ? box.width : box.height;
  const left = Math.min(Math.max(mark.x, 0), 0.99) * displayWidth;
  const top = Math.min(Math.max(mark.y, 0), 0.99) * displayHeight;
  const width = Math.min(mark.width, displayWidth - left, (displayHeight - top) * aspectRatio);
  if (width <= 0) throw new Error("内容超出页面范围。");
  const height = width / aspectRatio;
  const { x: originX, y: originY, width: fullWidth, height: fullHeight } = box;
  switch (rotation) {
    case 0:
      return { x: originX + left, y: originY + fullHeight - top - height, width, height, rotate: 0 };
    case 90:
      return { x: originX + top + height, y: originY + left, width, height, rotate: 90 };
    case 180:
      return { x: originX + fullWidth - left, y: originY + top + height, width, height, rotate: 180 };
    case 270:
      return { x: originX + fullWidth - top - height, y: originY + fullHeight - left, width, height, rotate: 270 };
  }
}
