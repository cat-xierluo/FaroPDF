import { describe, expect, test } from "vitest";
import {
  applyZoomPresetId,
  calculateFitPageZoom,
  calculateFitWidthZoom,
  clampZoom,
  resolveEffectiveZoom,
} from "./viewMode";

describe("calculateFitWidthZoom", () => {
  test("页面宽度 612、容器 800 时返回约 1.28", () => {
    expect(calculateFitWidthZoom(612, 800)).toBeCloseTo((800 - 16) / 612, 5);
  });

  test("页面宽度大于容器时缩放小于 1", () => {
    const zoom = calculateFitWidthZoom(1200, 800);
    expect(zoom).toBeLessThan(1);
    expect(zoom).toBeCloseTo((800 - 16) / 1200, 5);
  });

  test("容器宽度为 0 或负数时返回 1 兜底", () => {
    expect(calculateFitWidthZoom(612, 0)).toBe(1);
    expect(calculateFitWidthZoom(612, -10)).toBe(1);
  });
});

describe("calculateFitPageZoom", () => {
  test("页面宽高均小于容器时按较紧维度计算缩放（可大于 1）", () => {
    // 400 x 500 放入 800 x 1000，宽度限制 (800-16)/400 = 1.96，高度限制 (1000-16)/500 = 1.968
    // 取较小值 1.96
    expect(calculateFitPageZoom(400, 500, 800, 1000)).toBeCloseTo(1.96, 2);
  });

  test("按较窄维度计算，保证页面整体可见", () => {
    // 612 x 792 放入 1000 x 600，宽度限制 (1000-16)/612 ≈ 1.607，高度限制 (600-16)/792 ≈ 0.738
    // 取较小值 0.738
    const zoom = calculateFitPageZoom(612, 792, 1000, 600);
    expect(zoom).toBeCloseTo(0.738, 2);
  });

  test("页面尺寸异常时返回 1 兜底", () => {
    expect(calculateFitPageZoom(0, 0, 800, 600)).toBe(1);
  });

  test("容器尺寸异常时返回 1 兜底", () => {
    expect(calculateFitPageZoom(400, 500, 0, 0)).toBe(1);
  });
});

describe("clampZoom", () => {
  test("将超出 [0.25, 4] 的值夹紧", () => {
    expect(clampZoom(0.1)).toBe(0.25);
    expect(clampZoom(5)).toBe(4);
    expect(clampZoom(1.5)).toBe(1.5);
  });
});

describe("orthogonal zoom and layout", () => {
  test("fit width, fit page and custom use the same measured dimensions", () => {
    const dimensions = { containerWidth: 800, containerHeight: 600, manualZoom: 1.5, pageWidth: 612, pageHeight: 792 };
    expect(resolveEffectiveZoom({ ...dimensions, zoomMode: "fit-width" })).toBeCloseTo(784 / 612);
    expect(resolveEffectiveZoom({ ...dimensions, zoomMode: "fit-page" })).toBeCloseTo(584 / 792);
    expect(resolveEffectiveZoom({ ...dimensions, zoomMode: "custom" })).toBe(1.5);
    expect(resolveEffectiveZoom({ ...dimensions, containerHeight: 0, zoomMode: "fit-page" })).toBe(1.5);
  });

  for (const viewMode of ["continuous", "single", "double"] as const) {
    for (const currentZoomMode of ["custom", "fit-width", "fit-page"] as const) {
      test(`${viewMode} + ${currentZoomMode}: all zoom presets preserve layout`, () => {
        expect(applyZoomPresetId("fit-width", viewMode, 1, currentZoomMode)).toEqual({ viewMode, zoom: 1, zoomMode: "fit-width" });
        expect(applyZoomPresetId("fit-page", viewMode, 1, currentZoomMode)).toEqual({ viewMode, zoom: 1, zoomMode: "fit-page" });
        expect(applyZoomPresetId("1.5", viewMode, 1, currentZoomMode)).toEqual({ viewMode, zoom: 1.5, zoomMode: "custom" });
        expect(applyZoomPresetId("bogus" as never, viewMode, 1, currentZoomMode)).toEqual({ viewMode, zoom: 1, zoomMode: currentZoomMode });
      });
    }
  }
});
