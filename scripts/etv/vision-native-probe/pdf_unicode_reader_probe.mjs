// #146 independent reader probe. Test harness passes generated PDF bytes on stdin.
// No paths, URLs, actual app or provider requests. Uses an installed PDF.js test reader.
import { readFileSync } from "node:fs";
import { getDocument, Util, version } from "pdfjs-dist/legacy/build/pdf.mjs";

const task = getDocument({
  data: new Uint8Array(readFileSync(0)),
  useSystemFonts: false, disableFontFace: true, isEvalSupported: false,
});
try {
  const document = await task.promise;
  const pages = [];
  for (let index = 1; index <= document.numPages; index++) {
    const page = await document.getPage(index);
    const viewport = page.getViewport({ scale: 1 });
    const result = await page.getTextContent();
    const items = [];
    for (const item of result.items) {
      if (!item.str) continue;
      const transform = Util.transform(viewport.transform, item.transform);
      const style = result.styles[item.fontName];
      // This probe expects horizontal displayed text on both generated sample pages.
      // A sideways/unknown transform is an error, not an invented bounding rectangle.
      if (!(transform[0] > 0 && transform[3] < 0 && Math.abs(transform[1]) < 1e-7 && Math.abs(transform[2]) < 1e-7 &&
          item.width > 0 && item.height > 0 && Number.isFinite(style?.ascent) && Number.isFinite(style?.descent))) {
        throw new Error("unexpected synthetic reader text geometry");
      }
      const [x, y] = transform.slice(4);
      items.push({ text: item.str, baseline: [x, y],
        box: [x, y - style.ascent * item.height, x + item.width, y - style.descent * item.height] });
    }
    pages.push({ rotation: page.rotate, display: [viewport.width, viewport.height], items });
  }
  process.stdout.write(JSON.stringify({ mode: "synthetic-reader-only", version, pages }) + "\n");
} finally {
  await task.destroy();
}
