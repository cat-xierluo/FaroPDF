import { describe, expect, test } from "vitest";
import { rotateRectToRotation, rotatedPageSize } from "./pageGeometry";

describe("rotatedPageSize（rotated viewport 布局尺寸语义）", () => {
  test("0/180 保持宽高，90/270 对调", () => {
    const size = { width: 595.28, height: 841.89 };
    expect(rotatedPageSize(size, 0)).toEqual(size);
    expect(rotatedPageSize(size, 180)).toEqual(size);
    expect(rotatedPageSize(size, 90)).toEqual({ width: 841.89, height: 595.28 });
    expect(rotatedPageSize(size, 270)).toEqual({ width: 841.89, height: 595.28 });
  });
});

describe("rotateRectToRotation（默认域矩形 → 用户视角，顺时针与 PDF.js 一致）", () => {
  // A4 竖版页面，页眉附近的横向文字条
  const pageW = 595.28;
  const pageH = 841.89;
  const rect = { x: 100, y: 40, width: 200, height: 20 };

  test("0°：恒等", () => {
    expect(rotateRectToRotation(rect, pageW, pageH, 0)).toEqual(rect);
  });

  test("90°：旧左上 → 新右上；(x,y) → (H−y, x)，宽高互换", () => {
    expect(rotateRectToRotation(rect, pageW, pageH, 90)).toEqual({
      x: pageH - 40 - 20,
      y: 100,
      width: 20,
      height: 200,
    });
    // 角点守恒：旧 (0,0)（页面左上角）旋转后是新盒右上角 (H, 0)
    const corner = rotateRectToRotation({ x: 0, y: 0, width: 0, height: 0 }, pageW, pageH, 90);
    expect(corner).toEqual({ x: pageH, y: 0, width: 0, height: 0 });
  });

  test("180°：(x,y) → (W−x, H−y)，宽高不变", () => {
    expect(rotateRectToRotation(rect, pageW, pageH, 180)).toEqual({
      x: pageW - 100 - 200,
      y: pageH - 40 - 20,
      width: 200,
      height: 20,
    });
  });

  test("270°：(x,y) → (y, W−x)，宽高互换", () => {
    expect(rotateRectToRotation(rect, pageW, pageH, 270)).toEqual({
      x: 40,
      y: pageW - 100 - 200,
      width: 20,
      height: 200,
    });
  });

  test("四档累计 360°：矩形恢复原位（不累积误差；每步用当前域尺寸）", () => {
    let current = rect;
    let dims = { width: pageW, height: pageH };
    for (const rotation of [90, 90, 90, 90] as const) {
      current = rotateRectToRotation(current, dims.width, dims.height, rotation);
      dims = rotatedPageSize(dims, rotation);
    }
    expect(current).toEqual(rect);
    // 组件内的真实路径：pt 域缓存每次从零变换（无链式累积）
    const fromCache = rotateRectToRotation(rect, pageW, pageH, 270);
    const backToCache = rotateRectToRotation(fromCache, 841.89, 595.28, 90);
    expect(backToCache).toEqual(rect);
  });
});
