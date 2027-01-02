// #146 geometry reference only: no Vision call, PDF I/O, or production provider.
// Coordinates are PDF page user space and the *actual* upright raster's lower-left pixel space.
const EPS = 1e-7;
const finite = (values) => values.every(Number.isFinite);
const bounds = ([x, y, w, h]) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const invalid = () => { throw new RangeError("无效或未支持的 Vision 坐标契约。"); };

// Clockwise effective PDF rotations only. Preserve a proper (not reflected) transform.
const signs = new Map([[0, [1, 0, 0, 1]], [90, [0, -1, 1, 0]], [180, [-1, 0, 0, -1]], [270, [0, 1, -1, 0]]]);

export function prepareVisionGeometry(geometry) {
  if (!geometry || typeof geometry !== "object") invalid();
  const { raster, crop, rotation, pdfToImage } = geometry;
  if (!Array.isArray(raster) || raster.length !== 2 ||
      !raster.every((n) => Number.isSafeInteger(n) && n > 0) ||
      !Array.isArray(crop) || crop.length !== 4 || !finite(crop) || crop[2] <= 0 || crop[3] <= 0 ||
      !Array.isArray(pdfToImage) || pdfToImage.length !== 6 || !finite(pdfToImage) || !signs.has(rotation)) invalid();
  const [width, height] = raster;
  const [cropX, cropY, cropW, cropH] = crop;
  const [a, b, c, d, tx, ty] = pdfToImage;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  const expected = signs.get(rotation);
  if (!scale || ![a, b, c, d].every((v, i) => expected[i] === 0
    ? Math.abs(v) <= scale * 1e-10
    : Math.sign(v) === expected[i] && Math.abs(v) > scale * 1e-10)) invalid();
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || determinant <= 0) invalid();
  const forward = ([x, y]) => [a * x + c * y + tx, b * x + d * y + ty];
  const imageCorners = bounds(crop).map(forward);
  if (imageCorners.some((p) => !finite(p) || p[0] < -EPS || p[1] < -EPS || p[0] > width + EPS || p[1] > height + EPS)) invalid();
  const imageMinX = Math.min(...imageCorners.map((p) => p[0]));
  const imageMaxX = Math.max(...imageCorners.map((p) => p[0]));
  const imageMinY = Math.min(...imageCorners.map((p) => p[1]));
  const imageMaxY = Math.max(...imageCorners.map((p) => p[1]));
  if (imageMaxX - imageMinX < 1 || imageMaxY - imageMinY < 1) invalid();
  // This reference accepts the entire selected crop with optional letterbox pixels,
  // not a clipped subset, skewed transform or an observation in the letterbox.
  const inverse = ([x, y]) => [(d * (x - tx) - c * (y - ty)) / determinant, (-b * (x - tx) + a * (y - ty)) / determinant];
  return (observation) => {
    if (!observation || typeof observation.text !== "string" || !observation.text.trim() ||
        !Number.isFinite(observation.confidence) || observation.confidence < 0 || observation.confidence > 1 ||
        !Array.isArray(observation.box) || observation.box.length !== 4 || !finite(observation.box)) invalid();
    const [x, y, w, h] = observation.box;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1) invalid();
    const pixels = bounds([x * width, y * height, w * width, h * height]);
    const quad = pixels.map((p) => {
      if (p[0] < imageMinX - EPS || p[0] > imageMaxX + EPS || p[1] < imageMinY - EPS || p[1] > imageMaxY + EPS) invalid();
      const result = inverse(p);
      const actual = forward(result);
      if (!finite(result) || !finite(actual) || Math.abs(actual[0] - p[0]) > EPS || Math.abs(actual[1] - p[1]) > EPS) invalid();
      // Check the inverse actually lies in the original crop. Never silently clamp text.
      const tolerance = EPS / Math.min(Math.hypot(a, b), Math.hypot(c, d));
      if (result[0] < cropX - tolerance || result[0] > cropX + cropW + tolerance || result[1] < cropY - tolerance || result[1] > cropY + cropH + tolerance) invalid();
      return result;
    });
    // Pixel bottom-left, bottom-right, top-right, top-left order is maintained even for
    // rotated pages; an axis-aligned PDF envelope would lose reading direction.
    return { text: observation.text, confidence: observation.confidence, quad };
  };
}
