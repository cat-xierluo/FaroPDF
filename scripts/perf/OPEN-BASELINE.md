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

## #171 大体积混合卷宗：独立 opt-in profile（Chromium 部分实测）

原四份 fixture / 每份三次 / 默认 CLI、报表字段保持不变。大文件 profile `large-mixed-v1` 明确独立，必须本人确认资源后同时给出 `--profile large-mixed-v1 --allow-large`；不接受任意输入 PDF 路径。仅支持固定生成器、seed 20270102、800×1000 灰阶 Flate 真实绘制图像流、每四页一页可选文字（首页有文字），没有真实资料或无引用填充。页数和字节一同变化，不能因此独立归因。精确源文件验收为：

|ID|页数|字节|SHA-256|
|---|---:|---:|---|
|mixed20|40|19223329|`dbc713b34029acd9c8e83afc0e12993ca757ba64f560f468d475ccdd69cf1071`|
|mixed80|160|76903392|`189fe647f871dbccf989689004575ef13997bdd7b4128cffb9c528c78c0dbe3a`|
|mixed200|400|192248824|`9fdcf5c2a8c3095ffc8be5a628ff871fb70f3e5fa9e5e430fc0c27271ffd1d97`|

已分档生成三份合成件并用独立 PDFInfo / PyMuPDF 核验实际页数、每页真实图像、明确文字/纯扫描页以及首页与第二页实际栅格墨迹；随后删除全部生成 PDF。合成 smoke 四页两次哈希完全一致。实际生成环境 Python3.12.16、zlib runtime1.4；其他压缩运行时即使生成同样页面也须匹配固定哈希，否则拒绝采集，不接受近似替代或手工修改锁定参考。生产源码不包含 PDF。生成器默认只生成小 smoke，其他 profile 必须显式 `--allow-large`，独立目录独占创建，有字节上限并验证大小区间。

复现命令（仅在隔离、本人批准的资源预算下运行）：

```bash
# 原有报告 + 大 profile 独立纯逻辑/临时文件拒绝测试（无浏览器）
node --test scripts/perf/open-baseline-report.test.mjs scripts/perf/large-open-fixtures.test.mjs
# 在已核实的隔离测试机、已构建真实产物上，批准资源后才运行：
node scripts/perf/collect-open-baseline.mjs --profile large-mixed-v1 --allow-large --fixture mixed20 --out /tmp/faropdf-large-open-mixed20.json
# 成功且资源允许后，另行决定是否用同一参数组合只运行 mixed80 或 mixed200。
# 已知全档profile（同样须批准资源；不指定fixture）保持原来三档依次运行。
node scripts/perf/collect-open-baseline.mjs --profile large-mixed-v1 --allow-large --out /tmp/faropdf-large-open-baseline.json
```

指定固定 `--fixture mixed20|mixed80|mixed200` 时仅测三次该档，`requestedFixture` 标明选定档，其他两档在摘要标 `NOT_RUN`，不称完成或失败；不允许传文件路径/多个档位。采集器每档生成一个固定合成 PDF 于本仓 gitignored `tmp/reader-open-perf-*` 自有临时目录，不落 Git、不保留生成 PDF。每档真实生产页面三个独立 context、1280×800/DPR1，开前核生成器 manifest/真实字节/流式 SHA，开后重核，实际状态栏页数、首页 canvas 深色墨迹及真实可选文字标记才记 MEASURED。每一轮保留检查点；若生成、打开、摘要或事后源文件校验失败，记录 INCOMPLETE 并停止升级下一档。每档结束清掉自己生成目录，不清理任何外部文件。文件 hash 预校验有 OS 缓存影响，fresh context 不称 cold cache；锁定小档先验收后再启动高内存档，不得在日常桌面/真实卷宗环境执行。浏览器样本不具备 Rust/IPC 测量；JS heap 缺失或恒定仍 NOT_AVAILABLE，进程峰值内存 NOT_AVAILABLE 直到独立 OS 采样方案核准。

`nativeRun` 对大 profile 必须明确 `profile: "large-mixed-v1"`、`kind: "fresh-open"`、`openOutcome: "loaded"`、实际独立验证 `fixtureSha256`（打开前后由固定 fixture 校验器确认）以及既有 `pageVerified`、六节点和恰好一个 Rust 记录。Rust `sourceBytes` 必须等于该固定源字节；三个完整不同 repeat 才汇总，不能混 browser/native 或其他 profile。新 profile 单独提供 selected→ready/ink/text 的粗粒度统计；三次都小于 1ms 标记 resolution-limited 而不因取整误称稳定，原始节点/段落保留。p95（n=3）等于最大值；不要把 source-return 中的 Rust 读/序列化子项重复算为端到端额外段落，typed-array→ready 也不能归为纯 PDF.js 解析（还可能有 worker/缓存副本/队列/旧文档释放等）。

切换/取消另做交互采集，不纳入 fresh-open 的三次统计；各档原始报表仍标示 switching/cancellation: NOT_RUN。复现固定 mixed20 + 程序生成的双页 smoke（不同文字标记），只尝试一次真实取消，不接受外部文件路径、无模拟或人为减速：

```bash
node scripts/perf/collect-open-interaction.mjs --profile large-mixed-v1 --allow-large --out /tmp/faropdf-open-interaction.json
```

交互报告 VERIFIED / NOT_VERIFIED，绝不记为 fresh-open MEASURED；未证取消单独报告尝试阶段并返回非零，不推定已中止 Rust 读盘。仅自有临时目录，完成后清理。以下真实交互来自独立隔离下同场景初版脚本；最终仓库复现脚本增加固定参数、目录/端口校验及取消阶段状态，完成语法与参数纯测试，未重复浏览器测试。

### Linux Chromium 实测（2027-01-02）

基础源码 185937fccf3a53ccf06d494862c44847b624a8bf，实际构建与浏览器测试候选 Git tree c7d8d6cfa4df3433491becde02f21f60ce5f31f8，冻结 pnpm lock SHA-256 47783f6d555063f94d51fa5b8ac936f9489972f174f6c239611e074022efb1b7；Chrome for Testing 148.0.7778.96、Playwright 1.60.0；Node 24.24.0、pnpm 11.25.0、Python3.12.16/zlib1.4。实际生产构建通过；三档依次独立执行，各三次 fresh context，9/9 MEASURED。实际页数、首屏非白墨迹、固定文字标记和真实选区、源文件字节/哈希开前开后均通过。未保留 PDF。仅 Chromium Browser File，不等于原生。哈希预校验可能暖 OS 缓存；不称冷启动。

各轮原始六节点相对时间（ms，显示至 0.1ms，不表示计时精度）：

|档/轮|selected|source-return|typed-array|document-ready|first-ink|first-text-interactive|
|---|---:|---:|---:|---:|---:|---:|
|mixed20/1|0.2|56.8|56.9|387.1|570.6|654.0|
|mixed20/2|0.3|108.8|108.9|523.8|665.6|759.6|
|mixed20/3|0.1|137.2|137.5|715.2|985.1|1130.3|
|mixed80/1|0.0|457.6|457.9|1283.1|1496.2|1696.7|
|mixed80/2|0.1|206.1|206.2|1322.4|1633.9|1702.7|
|mixed80/3|0.3|263.6|263.8|1211.5|1420.4|1509.3|
|mixed200/1|0.1|981.0|981.2|3601.5|3844.9|3945.8|
|mixed200/2|0.1|325.1|325.5|1773.2|1965.6|2051.5|
|mixed200/3|0.9|874.4|875.2|3068.5|3315.7|3446.3|

各段及粗粒度统计（每格 p50 / p95 ms / CV%；每档 n=3，nearest-rank p95 等于本档最大值，不代表稳定总体百分位）：

|指标|mixed20|mixed80|mixed200|
|---|---:|---:|---:|
|selected→source-return|108.5 / 137.1 / 33.1%|263.3 / 457.6 / 34.8%|873.5 / 980.9 / 39.5%|
|source-return→typed-array|NOT_AVAILABLE（分辨率受限）|NOT_AVAILABLE（分辨率受限）|NOT_AVAILABLE（分辨率受限）|
|typed-array→document-ready|414.9 / 577.7 / 23.3%|947.7 / 1116.2 / 12.4%|2193.3 / 2620.3 / 23.2%|
|ready→ink|183.5 / 269.9 / 26.9%|213.1 / 311.5 / 19.4%|243.4 / 247.2 / 11.0%|
|ready→text|266.9 / 415.1 / 25.6%|380.3 / 413.6 / 13.4%|344.3 / 377.8 / 12.4%|
|selected→ready|523.5 / 715.1 / 24.8%|1283.1 / 1322.3 / 3.6%|3067.6 / 3601.4 / 27.3%|
|selected→ink|665.3 / 985.0 / 24.0%|1496.2 / 1633.8 / 5.8%|3314.8 / 3844.8 / 26.0%|
|selected→text|759.3 / 1130.2 / 24.1%|1696.7 / 1702.6 / 5.5%|3445.4 / 3945.7 / 25.5%|

三档整体重复性均 NOT_MET，各档可测指标 CV <20% 分别 0/7、6/7、2/7（合计 8/21）；source-return 每档 CV 33.1%、34.8%、39.5%，高变异。仅描述性观察：固定合成文件上 source-return 与 typed-array→document-ready 的 p50 随档位增加，ready→ink 和 ready→text 仍为数百毫秒量级。页数和字节共变，不能独立归因；ready 间隔包括 worker/启动、配置、队列、缓存和解析，并非纯 PDF.js 解析时间。首页墨迹和文字层并行，不相加。不能稳定排列瓶颈，不能外推真实卷宗、预测收益或宣称优化。下一阶段可分别隔离读盘/传输与序列化、worker/文档准备、首页渲染与文字层；若六节点仍不能区分来源，仅考虑一个同页数不同体积（或同体积不同页数）的合成对照，不铺大矩阵。具体优化顺序待可重复原生数据。

### 真实切换/取消与内存范围

独立真实浏览器交互：40 页 mixed20.pdf → 2 页 smoke-switch.pdf → 点击 40 页标签 → 点击 2 页标签，四次活动标签/标题、页数、首屏墨迹和各自实际可选文字标记均通过（零页面错误），本合成交互范围 switching: VERIFIED。之后关闭 40 页标签，从保留的 2 页标签重新打开 40 页，尝试真实取消按钮（1s 可见/常规点击窗口）；操作或后续稳定状态等待超时，初版采集未区分子阶段，cancellation: NOT_VERIFIED。没有重复尝试、人工减速或强制点击；不是确认的取消通过，也不是确认的产品故障。原生中止、后台读盘/worker 回收均未测。

JS heap 缺失/恒定取整，进程峰值内存未取得，Rust 读/序列化与 IPC bytes 不存在于 Chromium Browser File，均 NOT_AVAILABLE；WKWebView NOT_RUN。峰值内存方案须另行批准：仅隔离自己的测试应用/浏览器进程树，确认 PID 与生命周期；开始前采独立静置基线，从接受文件到稳定首页、换档或明确取消后回落，以固定间隔采集各 PID 的 OS RSS，记间隔、实际进程集合、漏采与退出；分别报各进程采样峰值及回落，不把共享页重复计算的 RSS 简单和称唯一内存。WKWebView WebContent 为独立进程，宿主 RSS 不代替整体；隔离审计窗口只有可明确归属宿主和其 WebContent PID 时分别记录，不盲加全机 WebKit。无法归属或无可靠采样权限就 NOT_AVAILABLE，JS heap 另列；采样可能扰动时间，另行确认。真实 IPC/Rust 数值使用上一节原生标记，不模拟或比例估算。本次仅资源安全查看 OS 可用内存，未当作峰值数据。

本阶段交付可复现采集资产和实际浏览器部分结果，不代表 #171 整项关闭、原生或重复性验收，不改 IPC/架构/共享 reader 代码。
