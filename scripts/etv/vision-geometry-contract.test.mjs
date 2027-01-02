import assert from "node:assert/strict";
import test from "node:test";
import { prepareVisionGeometry } from "./vision-geometry-contract.mjs";

const crop = [-10, 20, 100, 200];
// Effective clockwise rotation, 2 px/point, lower-left pixel convention, no letterbox.
const cases = [
  [0, [200, 400], [2, 0, 0, 2, 20, -40], [[10, 80], [50, 80], [50, 100], [10, 100]]],
  [90, [400, 200], [0, -2, 2, 0, -40, 180], [[60, 60], [60, 140], [50, 140], [50, 60]]],
  [180, [200, 400], [-2, 0, 0, -2, 180, 440], [[70, 160], [30, 160], [30, 140], [70, 140]]],
  [270, [400, 200], [0, 2, -2, 0, 440, 20], [[20, 180], [20, 100], [30, 100], [30, 180]]],
];
const observation = { text: "合成证据 ABC 4827", confidence: 0.91, box: [0.2, 0.3, 0.4, 0.1] };
for (const [rotation, raster, pdfToImage, expected] of cases) {
  test(`effective rotation ${rotation}: nonzero CropBox and oriented quad`, () => {
    const result = prepareVisionGeometry({ raster, crop, rotation, pdfToImage })(observation);
    assert.equal(result.text, observation.text);
    assert.equal(result.confidence, observation.confidence);
    result.quad.forEach((p, i) => p.forEach((n, j) => assert.ok(Math.abs(n - expected[i][j]) < 1e-10, `${i}/${j}: ${n}`)));
  });
}

test("letterbox transform uses actual raster dimensions and rejects empty borders", () => {
  const map = prepareVisionGeometry({ raster: [300, 500], crop, rotation: 0, pdfToImage: [2, 0, 0, 2, 70, 10] });
  assert.deepEqual(map({ ...observation, box: [0.2, 0.2, 0.2, 0.2] }).quad, [[-5, 45], [25, 45], [25, 95], [-5, 95]]);
  assert.throws(() => map({ ...observation, box: [0, 0, 0.2, 0.2] }), RangeError);
});

test("all selected crop corners map back without losing exact orientation", () => {
  const map = prepareVisionGeometry({ raster: [200, 400], crop, rotation: 0, pdfToImage: [2, 0, 0, 2, 20, -40] });
  assert.deepEqual(map({ ...observation, box: [0, 0, 1, 1] }).quad, [[-10, 20], [90, 20], [90, 220], [-10, 220]]);
});

test("malformed geometry, clipping, reflection, skew or unknown rotation fail closed", () => {
  const base = { raster: [200, 400], crop, rotation: 0, pdfToImage: [2, 0, 0, 2, 20, -40] };
  for (const patch of [
    { raster: [200.5, 400] }, { raster: [0, 400] }, { crop: [0, 0, 0, 20] }, { crop: [0, 0, 20, Infinity] },
    { rotation: 45 }, { rotation: 90 }, { pdfToImage: [0, 0, 0, 2, 20, -40] },
    { pdfToImage: [-2, 0, 0, 2, 180, -40] }, { pdfToImage: [2, 1, 0, 2, 20, -40] },
    { pdfToImage: [2, 0, 0, 2, 19, -40] }, { pdfToImage: [2, 0, 0, 2, NaN, -40] },
  ]) assert.throws(() => prepareVisionGeometry({ ...base, ...patch }), RangeError);
});

test("missing or malformed observations cannot create text placements", () => {
  const map = prepareVisionGeometry({ raster: [200, 400], crop, rotation: 0, pdfToImage: [2, 0, 0, 2, 20, -40] });
  for (const patch of [{ text: "  " }, { confidence: NaN }, { confidence: -1 }, { confidence: 1.01 },
    { box: [-0.1, 0.1, 0.2, 0.1] }, { box: [0.8, 0.2, 0.3, 0.1] }, { box: [0.1, 0.2, 0, 0.1] }, { box: [0.1, 0.2, 0.3, Infinity] }]) {
    assert.throws(() => map({ ...observation, ...patch }), RangeError);
  }
  assert.throws(() => map(null), RangeError);
});

test("960 synthetic crop/rotation/letterbox placements against independent quarter-turn oracle", () => {
  for (const rotation of [0, 90, 180, 270]) {
    for (let i = 1; i <= 240; i++) {
      const cx = i - 170, cy = 30 - i * 2, cw = 80 + i, ch = 120 + i * 2;
      const s = (i % 4) + 1, padX = i % 7, padY = i % 9;
      const sideways = rotation === 90 || rotation === 270;
      const width = (sideways ? ch : cw) * s + 2 * padX;
      const height = (sideways ? cw : ch) * s + 2 * padY;
      const matrices = {
        0: [s, 0, 0, s, padX - cx * s, padY - cy * s],
        90: [0, -s, s, 0, padX - cy * s, padY + (cx + cw) * s],
        180: [-s, 0, 0, -s, padX + (cx + cw) * s, padY + (cy + ch) * s],
        270: [0, s, -s, 0, padX + (cy + ch) * s, padY - cx * s],
      };
      const imageW = width - 2 * padX, imageH = height - 2 * padY;
      const fractions = [0.13, 0.28, 0.31, 0.17];
      const [x, y, w, h] = fractions;
      const box = [(padX + x * imageW) / width, (padY + y * imageH) / height, w * imageW / width, h * imageH / height];
      const geometry = { raster: [width, height], crop: [cx, cy, cw, ch], rotation, pdfToImage: matrices[rotation] };
      const result = prepareVisionGeometry(geometry)({ ...observation, box });
      const oracle = ([u, v]) => {
        const values = rotation === 0 ? [u, v] : rotation === 90 ? [1 - v, u] : rotation === 180 ? [1 - u, 1 - v] : [v, 1 - u];
        return [cx + values[0] * cw, cy + values[1] * ch];
      };
      const expected = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(oracle);
      result.quad.forEach((p, j) => p.forEach((n, k) => assert.ok(Math.abs(n - expected[j][k]) < 1e-9)));
    }
  }
});
