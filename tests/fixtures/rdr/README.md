# RDR fixture matrix

ISS-RDR-01/02/03 验收链的 fixture 弹药库（2026-08-29）。

## 用途

提前构建的 fixture 矩阵，让 RDR 三张卡（连续阅读 / 几何 / 文字层）
开工即有验收弹药，不用等卡领了再手搓夹具。

## 矩阵

| fixture | 页数 | 用途 | 关键属性 |
|---|---|---|---|
| `text-20pages.pdf` | 20 | ISS-RDR-01 连续阅读 / 滚动定位 | 全 A4 portrait，每页页眉 `PAGE N / 20`、正文 `RDR-MARKER-N` |
| `mixed-sizes.pdf`   | 6  | ISS-RDR-02 几何尺寸断言 | A4P / A4L / Letter / A3 / A4L / A4P 交错，每页 `PAGE N / 6` |
| `scan-then-text.pdf`| 2  | ISS-RDR-03 文字层首扫尾文 | p1 扫描图（无文字层）→ p2 文字页 |
| `text-then-scan.pdf`| 2  | ISS-RDR-03 文字层首文尾扫 | p1 文字页 → p2 扫描图（无文字层） |

## 生成

```bash
node scripts/build-rdr-fixtures.mjs
```

自包含：纯 pdf-lib 程序生成，扫描页用自写 8bit grayscale PNG 编码器
生成 600×800 像素图，无外部资源依赖。

## 校验

```bash
node scripts/verify-fixture-matrix.mjs
```

读每个 fixture，逐页断言：
- `pageCount` 与 SPEC 表一致；
- `getViewport({ scale: 1, rotation: 0 }).{width,height}` 与 SPEC 表一致（容差 0.5pt）；
- 扫描页 `getTextContent().items.length === 0`；
- 文字页能匹配到页码 marker（fixture-specific regex）。

退出码：全绿 0；任意 fail 1。

## 局限

- 扫描页非真扫描设备产出，是程序生成的灰度图。功能定位与既有
  `tests/fixtures/ocr/scan-only-sample.pdf` 等价：模拟「无文字层」
  形态，覆盖 OCR 探测与文字层可用性判断。
- 字体固定 `StandardFonts.Helvetica` / `HelveticaBold`，与既有 OCR
  / form fixture 一致；不测字体子集化路径。