# #148 / ISS-UX-24：打开链路基线采集（无优化）

此采集仅测量现有打开链路，不改变 IPC 消息结构、PDF 加载策略或用户设置。必须区分 Chromium 文件输入与 Tauri 系统文件打开，不以浏览器结果替代真实 WKWebView 或用户卷宗。

## 六个节点

通过隔离页面 `sessionStorage.setItem("faropdf.reader-open-perf", "1")` 显式启用，默认关闭；产物构建也支持。每次打开按本 WebView 内递增匿名诊断号记 `performance.mark("faropdf:open:<id>:<stage>")`，并打印仅含诊断号、来源、固定节点与相对毫秒的 `[FaroPDF] reader-open-perf`。不打印文件名、路径、文本、指纹、页内容或用户资料；标记按本次载入销毁清除。不要在真实材料会话中开启采集，使用隔离合成测试窗口。

1. selected：打开协调器确认接受已选择文件（不含操作系统文件选择器交互等待）。
2. source-return：原生 invoke 已返回前端（包括读盘、序列化及 IPC）；浏览器为 File.arrayBuffer 已返回。
3. typed-array：由数字数组或 ArrayBuffer 构造 Uint8Array 完成。
4. document-ready：PDF.js loadingTask.promise 已完成（不是首页渲染已完成）。
5. first-ink：首页 canvas 的渲染完成且在小窗口像素探测中观察到非白墨迹；空白或未观察到的页标 NOT_AVAILABLE。不会保留像素。
6. first-text-interactive：首页文字层有实际可选中几何 span、样式允许选择、布局 pending 清除；首页无文字层标 NOT_AVAILABLE（no-text），不因后续页有字而填造首页耗时。

首页 canvas 与文字层从 document-ready 并行计算，不将两者误当串行阶段。完成像素探测表示 canvas backing store，不等于用户眼睛看到合成帧；浏览器采集另查合成首页像素、页数、文字层实际选区。开启诊断产生少量开销，不能作为无诊断运行的精确基准。

## Chromium（已提交的四份程序合成 fixture）

`tests/fixtures/legal-corpus/README.md` 和 `scripts/fixtures-gen/gen-legal-corpus.mjs` 说明这四份 PDF 完全程序生成，无真实案件数据；仅允许脚本内四个固定合成 fixture，不接受任意文件参数。可按 README 重建并校验它们。每份独立 Chromium context 打开 3 次，每轮固定 1280×800、DPR1，按同一浏览器 File 输入打开，输出 checkpoint JSON。先构建产物再执行：

```bash
pnpm run build
node scripts/perf/collect-open-baseline.mjs --out /tmp/faropdf-open-baseline.json
node --test scripts/perf/open-baseline-report.test.mjs
```

报告用 nearest-rank p50/p95（三样本的 p95 即最大值）；重复性报告相对标准差 CV = 总体标准差／均值 ×100%，每个有完整数据的段单独判断是否 <20%。缺失节点不填 0，不宣称通过。内存仅为 20ms 间隔采样的 Chromium JS heap 峰值；不可用或采样恒定（可能为隐私取整占位）时 NOT_AVAILABLE，不是系统进程内存峰值。浏览器不存在 Rust IPC，因此 ipcJsonBytes、rustReadMs、rustSerializeMs 均 NOT_AVAILABLE。该脚本不会生成原生数据。

## 隐藏原生窗口：待本机 Agent 实测（NOT_VERIFIED）

由现有隐藏 WKWebView 审计宿主在用户授权后另行适配，不在本脚本启动真实原生应用。启动隔离测试进程时设置 `FAROPDF_OPEN_PERF=1`；隐藏 WebView 端仅在合成采集会话设置上述 sessionStorage 开关。原生调用仍返回同一 JSON 字段与数字数组；Rust 在实际序列化响应时测量一次 compact JSON UTF-8 字节数及读盘、序列化耗时，不额外序列化内容，不修改接口，不估算数字数组倍数。stderr 固定行 `[FaroPDF] reader-open-perf-rust` 仅含 readMs、serializeMs、sourceBytes、ipcJsonBytes。这里测量的是 Rust JSON 响应体，不含操作系统/桥接的外层封装字节或实际分配内存。

每个隐藏窗口只打开一个经确认的合成 fixture，一次完整原生窗口验证恰好匹配一个 Rust 数字记录。不得跨窗口或并发猜测关联；绝不粘贴普通 Console/日志或真实卷宗资料。使用 `open-baseline-report.mjs` 中的 `nativeRun` 和 `summarizeRuns` 验证匿名诊断、每轮真实页证据及每个合成 fixture 三次结果；没有对应原生记录或真实页面独立断言即拒绝生成成功结果。WKWebView JS heap 若无可靠 API 明确 NOT_AVAILABLE；不得用 Chromium heap 代替。原生运行、原生峰值内存、真实卷宗、重复性及由此得出的前三项候选优化均未验收。

## 结果登记

当前 [Chromium 部分实测报告](../../docs/reader-open-baseline-chromium-20270102.md) 独立保存，不改在途 DEC-232。数据齐全后再回填 DEC-232：实际基准提交、四组/三次原生 + Chromium 数据、有数据支撑的前三项段落瓶颈及候选优化/预期收益/风险。仅测量，不做优化，不宣称已变快。没有原生/重复实测则不得关闭本任务。
