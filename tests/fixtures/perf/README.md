# PERF fixture 矩阵（ISS-PERF-01 弹药）

性能预算基线用的合成卷宗 + 基线数据，全部可由脚本确定性重建（无随机源、创建日期固定）。

## 文件清单

| 文件 | 页数 | 形态 | 搜索锚词 PERF-NEEDLE 命中 |
|---|---|---|---|
| `perf-text-20p.pdf` | 20 | 纯文字页（全 A4 portrait，每页 ~16 行文本） | 2（页 3、13） |
| `perf-mixed-20p.pdf` | 20 | 混合尺寸页（A4P/A4L/Letter/A3/Legal 五种循环，同规模文字层） | 2 |
| `perf-text-300p.pdf` | 300 | 纯文字页 | 30 |
| `perf-mixed-300p.pdf` | 300 | 混合尺寸页 | 30 |
| `perf-text-1000p.pdf` | 1000 | 纯文字页 | 100 |
| `perf-mixed-1000p.pdf` | 1000 | 混合尺寸页 | 100 |

单文件体积预算 <8MB（1000 页文字 PDF 实际 ~1-2MB 量级；生成器超预算会自动失败退出）。

## 生成 / 采集

```bash
# 1) 生成 fixture（确定性，可重复覆盖运行）
node scripts/perf/build-perf-fixtures.mjs

# 2) 先有产物，再采集（采集器走 vite preview 的 build 产物层，非 dev server）
pnpm run build
node scripts/perf/collect-baseline.mjs --out tests/fixtures/perf/run-1.json   # 可重复性：连跑两次
node scripts/perf/collect-baseline.mjs --out tests/fixtures/perf/run-2.json
node scripts/perf/collect-baseline.mjs --compare tests/fixtures/perf/run-1.json tests/fixtures/perf/run-2.json \
  --out tests/fixtures/perf/baseline-main-<date>.json
```

采集口径、可重复性判定规则（计数类完全一致 / 时间类 ±30% 或绝对差 ≤1s）见
`scripts/perf/collect-baseline.mjs` 头注释与 `baseline-main-<date>.json` 内嵌的
`repeatability.rules`。

## 设计约定

- 每页含 `PAGE N / M` 页眉 + `PERF-MARKER-N` token（滚动 / 跳页断言用）。
- `PERF-NEEDLE` 固定落在第 3、13、23…页：首批索引（1-8 页）必含页 3 命中
  （首屏即可出 count>0），全量索引须走完整个文档（可观察分批推进）。
- 两类形态的文字层规模一致——text vs mixed 的性能差异可归因于页面尺寸多样性。
- 字体仅 StandardFonts.Helvetica/HelveticaBold（无字体文件依赖）。

## 基线数据

`baseline-main-<date>.json` = 当前 main 的 before 指标（两轮采集 + 可重复性对照
全量内嵌，PERF-01 开工只看这一份）。
