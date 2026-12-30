import { expect, test } from "vitest";
import { placedImageGeometry } from "./placementGeometry";

const box = { x: 20, y: 30, width: 400, height: 600 };
const mark = { x: 0.25, y: 0.5, width: 100 };

test("unrotated pages keep the display position and anchor the bottom-left corner", () => {
  expect(placedImageGeometry(0, box, mark, 2)).toEqual({ x: 120, y: 30 + 600 - 300 - 50, width: 100, height: 50, rotate: 0 });
});

test("quarter turns swap the display axes and rotate the image so it stays upright", () => {
  // Display of a /Rotate 90 page is 600 wide and 400 tall; the image top-left sits at (150, 200).
  expect(placedImageGeometry(90, box, mark, 2)).toEqual({ x: 20 + 200 + 50, y: 30 + 150, width: 100, height: 50, rotate: 90 });
  expect(placedImageGeometry(270, box, mark, 2)).toEqual({ x: 20 + 400 - 200 - 50, y: 30 + 600 - 150, width: 100, height: 50, rotate: 270 });
  expect(placedImageGeometry(-90, box, mark, 2)).toEqual(placedImageGeometry(270, box, mark, 2));
});

test("half turns mirror both display axes", () => {
  expect(placedImageGeometry(180, box, mark, 2)).toEqual({ x: 20 + 400 - 100, y: 30 + 300 + 50, width: 100, height: 50, rotate: 180 });
});

test("images are clamped to the visible page and invalid geometry is rejected", () => {
  const clamped = placedImageGeometry(0, box, { x: 0.95, y: 0.95, width: 500 }, 1);
  expect(clamped.width).toBe(20);
  expect(clamped.x + clamped.width).toBeCloseTo(420);
  expect(clamped.y).toBeCloseTo(40);
  expect(clamped.y + clamped.height).toBeCloseTo(60);
  expect(() => placedImageGeometry(45, box, mark, 2)).toThrow(/90°/);
  expect(() => placedImageGeometry(0, box, mark, 0)).toThrow(/几何/);
  expect(() => placedImageGeometry(0, box, { x: Number.NaN, y: 0, width: 10 }, 2)).toThrow(/几何/);
});
