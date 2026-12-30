# Legal corpus fixtures（法律形态合成卷宗）

PERF-01 大卷宗性能链的 fixture 弹药库（2026-08-30）。全部**纯程序合成**，
不含任何真实案件材料、真实文书细节或用户文件。

## 矩阵

| fixture | 页数 | 大小 | 文字层形态 | 用途 |
|---|---|---|---|---|
| `judgment-text-300pages.pdf` | 300 | 787.9 KB | 每页有文字层：分页页眉 `PAGE n / 300` + 多段正文；末 30 页两栏附录 | 长文字卷宗：打开/滚动/搜索性能、多栏文字层提取 |
| `dossier-scan-60pages.pdf` | 60 | 1269.5 KB | 每页**无**文字层：程序生成灰度「文档条」PNG 铺满全页 | 纯扫描卷宗：无文字层形态、缩放/渲染性能 |
| `dossier-mixed-100pages.pdf` | 100 | 1151.1 KB | 前 30 页无 + 中 50 页有（`MIXED-TEXT-PAGE n`）+ 后 20 页无 | 扫描/文字混合卷宗：文字层探测与分段渲染 |
| `evidence-index-40pages.pdf` | 40 | 121.7 KB | 每页有：第 1 页目录总表 + 分节表格页（`EVID SEC-nn`） | 表格/目录形态：文本选择、检索、批量缩略图 |

页面统一 A4 portrait（595.28 × 841.89 pt）。

## 生成

```bash
node scripts/fixtures-gen/gen-legal-corpus.mjs            # 仅生成
node scripts/fixtures-gen/gen-legal-corpus.mjs --verify   # 生成 + pdfjs 断言 + 幂等断言
```

- 自包含：pdf-lib + 自写 8bit grayscale PNG 编码器（同 `scripts/build-rdr-fixtures.mjs`
  底座），无外部资源依赖。
- 生成参数在脚本头部 `CONFIG`：页数、每页行数/词数（文字密度）、扫描图像素
  与词条密度、混合卷分段、表格行数，改后重跑即重出语料（断言 SPEC 随
  CONFIG 派生，自动联动）。
- 体积护栏：单文件 >8MB 自动降密度重建（最多 3 次），降级事件打印到输出。
  当前参数下四类文件最大 1.27MB，未触发降级。
- 幂等：固定 mulberry32 种子 + 固定元数据日期，重复运行字节级一致
  （已用「生成 → git add → 再生成 → git status 零 diff」验证）。

## 校验

`--verify` 用仓内 pdfjs 基建（`pdfjs-dist/legacy`，Node 友好）**从磁盘读回**
逐页断言，任一 fail 退出码 1：

- A：页数 300；每页 `getTextContent` 非空且含 `PAGE n / 300` 页眉 marker。
- B：页数 60；每页 `getTextContent().items.length === 0`。
- C：页数 100；前 30 页空 / 中 50 页非空且含 `MIXED-TEXT-PAGE` / 后 20 页空。
- D：页数 40；每页非空；第 1 页含 `TABLE OF CONTENTS`，其余页含 `EVID SEC-nn`。
- 全部：页面尺寸 A4（容差 0.5pt）；单文件 ≤8MB；同参数重建字节级一致。

## 局限（与真实卷宗的差异，透明披露）

- **文字层为英文结构标记，非中文**：仓库 `assets/fonts/SourceHanSansSC-Regular.otf`
  为 16.5MB，pdf-lib 不支持字体子集化，整字体嵌入必然突破单文件 <8MB 约束，
  故文字层只用 `StandardFonts.Helvetica`（ASCII）。中文文书的字体度量、
  CJK 字形宽度等维度不在本矩阵覆盖内；待字体子集化路径落地后再补。
- **扫描页非真扫描设备产出**：程序生成的灰度「文档条」图（页眉条 + 按词
  断开的段落条 + 节标题条），无真实扫描噪声/偏斜/透印。定位等价
  `tests/fixtures/ocr/scan-only-sample.pdf`：模拟「无文字层像素页」形态。
- **多栏附录为视觉两栏**：pdfjs 文字提取顺序与视觉阅读顺序的差异因此可测，
  但真实判决书双栏版式（栏间分隔线、跨栏标题）未模拟。
- **pdfjs 校验输出含 6 条 `standardFontDataUrl` 警告**：Node 下 `file://`
  无法作为 fetch 目标，StandardFonts 度量数据加载不了；纯装饰性噪音
  （与 `scripts/verify-fixture-matrix.mjs` 行为一致），不影响断言。
