# FaroPDF 任务清单

> 待处理任务、缺陷修复、技术债清理和未归属 Roadmap 的工作项。已完成的 ISS 任务卡归档到 `docs/DECISIONS.md` 的「ISS 任务归档」一节；本文件只保留活跃区、暂缓区与最短归档索引（DEC-204 三区结构）。

## 推进策略

`docs/TASKS.md` 是 FaroPDF 仓的活跃任务入口：当前正在推进、待开工或暂缓的任务保留详细任务卡；已经完成或第一版已合并的任务迁移到 `docs/DECISIONS.md` 的「ISS 任务归档」，TASKS.md 本身保持精简。

**跨仓任务边界**：FaroPDF 只追踪 Tauri 桌面应用本身的工作（PDF 阅读 / 检索 / 批注 / OCR / 页面整理 / 导出 / 表单 / 设置 / 发布工程 等）。跨仓任务示例：

- 杨卫薪律师个人主页 + 两产品展示 → 在 `cat-xierluo/cat-xierluo.github.io`（personal-site）仓的 `docs/TASKS.md` 追踪，对应 ISS-001~ISS-012（v0.1.0-alpha.8 + i18n + Legal Skills 集成已落定）。FaroPDF 仓不重复登记。
- 跨仓 cleanup（personal-site 官网占位 / README 同步等）已合到 FaroPDF `## Unreleased` 历史段（DEC-058 / DEC-062），不作为活跃任务。

### 基础状态门槛

满足以下条件后，才进入多 worktree 并行：

- Tauri v2 + React + TypeScript + Vite 应用可启动。
- `typecheck`、测试、构建命令可运行。
- PDF 阅读器主工具栏、按需左侧工具区、上下文工具条、页面管理工作台、状态栏和设置入口存在。
- `PdfDocumentState`、`PdfPageViewport`、`PdfAnnotation`、`PdfPageOperation`、`PdfExportJob`、`OcrProviderConfig`、`OcrJob`、`AppSettings` 等共享契约已落盘。
- `src/modules/` 下 reader、search、annotation、pages、export、ocr、forms、settings 模块边界已建立。
- worker 文件范围和验证命令已写入对应任务。

### 并行执行 + Worktree 分组

分支命名、worktree 路径、worker 范围隔离、PM 收口流程、Wave 调度规则等**通用规范全部见 `multi-agent-orchestration` skill**（项目级 `.claude/skills/multi-agent-orchestration/SKILL.md`）的 §3 标准流程 / §3.1 Wave-Based / §4 命名规则 / §8 收口。本文件不再重复表述，避免上下文冗余。

FaroPDF 特定的额外约束（不在 skill 里、必须保留）：

- `package.json`、锁文件、`src-tauri/`、`src/shared/`、`src/App.tsx`、全局样式和路由由 foundation 或 PM 统一收口（不随意散到各 worker）。
- 不得把 Agent skill CLI 流程原样变成 UI 逻辑；脚本只能作为算法来源、后台 bridge 或 sidecar 参考。

历史上已合并的合并组（v0.1 阶段）：

- `feat/foundation-scaffold`：ISS-001、ISS-011、ISS-012（已合并到 main）
- `feat/pdf-output-tools`：ISS-005、ISS-013
- `feat/ocr-pipeline`：ISS-007、ISS-016、ISS-017
- `feat/page-organizer-suite`：ISS-006、ISS-018
- `feat/app-distribution`：ISS-021
- `feat/settings-page`：ISS-022、ISS-023

## 活跃区

> **当前用户指令（2026-12-30）**：在批注整理版上开放同窗多标签，更新点阵应用图标。只解冻 ISS-DOC-02 的同窗部分，优先于第一阶段历史限制。仍禁止覆盖原 PDF。

> **2026-12-29 用户重排**：先完成可日用的通用阅读产品，随后再接入自有增强。ISS-CORE-12 至 19 按同一条阅读路径验收。界面采用用户指定的 Suit Agent 蓝色点阵风格。下文历史冻结线对此项让位，保留单文档、只读和独立验收边界。ISS-CORE-01 用户持续试读仍单列。许可与发布按 ISS-OSS-01 单独核实。

> **审计结论**：2026-08-29 的基础阅读阻断已逐卡修复；2026-09-03 用户手感复测又发现生产 Shell 仍暴露冻结功能、100% 缩放失真、左右栏联动错误和 WKWebView 文字层回归。2026-09-04 已完成机器侧重构与打包实机复验，ISS-CORE-01 进入 `DELIVERED`，但仍须用户以实际材料持续试用后才能标记 `DONE`；此时仍不恢复高级功能。
>
> **本轮基线证据**：`pnpm run typecheck` PASS；严格 ESLint PASS；`cargo check` PASS 但有 23 条 warning；`pnpm test` 136 文件 / 1504 用例 PASS；`pnpm run test:e2e` 8/8 PASS；`pnpm run verify:reader-e2e` PASS；`pnpm run build` PASS 但报告 3 MB 主 chunk、16.5 MB 中文字体和 Node builtin externalized warning；`pnpm run verify:prod-render` PASS。上述 PASS 只覆盖“第一页能渲染、文字层可选择、搜索矩形与 DPR”，**没有覆盖可连续读完整文档、旋转后页面仍在视口、混合页面尺寸、跨页文字层、真实 Tab 切换、Tauri 另存**。
>
> **真实失败探针**（1280×820，`dist` 产物，`tests/fixtures/expert/reference.pdf`）：
>
> - 默认 100% 连续模式只挂载第 1–3 页；滚到底 4 次后仍显示 `页码 1 / 5`、`当前渲染 1-3 / 5`，第 4、5 页不可达。
> - 顺时针旋转 90° 后第一页 canvas bbox 横向到 `x=-300`，画布明显越出页面容器；根因是 section 走 CSS rotate，而 PDF.js canvas 仍用未旋转 viewport。
> - 顶部文件输入打开第二份 PDF 后，内容已变成 `reference-form.pdf`，Tab 仍只显示 `reference.pdf`；浏览器 File 的 path 为空，被现有去重条件误判为同一 Tab，点击 Tab 也只切换 store 标记，不切换 reader 文档。
>
> **用户确认的第一完成线**：先交付一个能长期实际使用的“单文档 FaroPDF”。一次只打开一份 PDF；必须安全打开、连续读到末页、正确缩放/旋转、选择复制、全文搜索、导航、恢复阅读位置，并在真实 Tauri/WKWebView 中运行。多文档 Tab、多窗口、批注、OCR、页面整理、表单、内容编辑和高级导出暂时隐藏，不参与第一版完成声明。
>
> **冻结线**：集成交付卡（CORE-01）关闭前，暂停新增或恢复任何高级 surface、界面实现、内容编辑、OCR provider、写入工具和多文档能力。冻结表示“代码保留、生产入口不挂载”，不是批量删除。
>
> **执行顺序（第一阶段严格串行）**：ISS-AUD-01 → ISS-SEC-01 → ISS-RDR-01 → ISS-RDR-02 → ISS-RDR-03 → ISS-RDR-04 → ISS-RDR-05 → ISS-CORE-01。2026-09-05 用户明确要求继续推进并授权多 Worker，因此只在 ISS-CORE-01 的验收债内并行 ISS-CORE-02/03/04；集成验证又涌现并收口 ISS-CORE-05（测试发现边界）与 ISS-CORE-06（拖选门禁坐标），全程未恢复任何高级 surface，也不替代用户实际材料试用。共享 `src/App.tsx`、`AppShell.tsx`、`ReaderCanvas.tsx`、`src/shared/**` 和全局 CSS 始终单 owner。ISS-CORE-01 关闭后，仍须先登记反馈并重新排序，才允许从 ISS-PERF-01 / ISS-OUT-01 / ISS-ANN-01 / ISS-DOC-02 中选择**一张**恢复；禁止预先并行推进。
>
> **完成口径三层纪律（DEC-204）**：任何卡关闭时必须区分「测试通过（jsdom/单测）」「Chromium 通过（dev/preview/Playwright）」「Tauri 真机通过（打包 WKWebView）」；Tauri/WKWebView 实机证据是最高行为事实，前两层不得单独支撑完成声明。

**当前队列（机读状态以本表与各卡 `- **状态**：` 行为准）**：

| 任务 | 状态 | 依赖 / 解冻条件 |
| --- | --- | --- |
| ISS-AUD-01 | DONE | 无前置（2026-08-29 PM 验收通过，合并 `8323ec7`） |
| ISS-AUD-SCAN-20261229 | REVIEW | 扫描预处理页码约束与无覆盖发布，Rust 回归通过，真机与 Windows 待验（DEC-226） |
| ISS-AUD-OCR-KEY-20270102 | REVIEW | 联网 OCR API key 改经 curl stdin 配置传入，路径表单注入封堵（DEC-227） |
| ISS-AUD-OCR-SUPPLY-20270102 | REVIEW | 首次 OCR 安装依赖精确锁定、模型下载限时限大小、流式哈希与 basename 校验；真实首次安装流程已在隐藏 WKWebView 以干净 venv 验证（DEC-228） |
| ISS-SEC-01 | DONE | 2026-09-04 新构建 WKWebView 实机成功打开并渲染受控 PDF；安全 factory/CSP/恶意 fixture 门禁保持通过 |
| ISS-RDR-01 | DONE | 前置安全卡已交付（2026-08-30 PM 验收通过合并,红灯基线转绿;WKWebView 实机滚动 NOT_VERIFIED 留用户） |
| ISS-RDR-02 | DONE | 上一张卡已关闭（2026-08-30 PM 验收通过合并 c182242,红灯 geometry 探针转绿;缩略图真实比例一项见卡内披露,WKWebView 实机 NOT_VERIFIED） |
| ISS-RDR-03 | DONE | 上一卡已关闭（2026-08-30 PM 验收通过合并 4b19458,fixture A/B partial 聚合 e2e 实测;PM 证据块见卡内） |
| ISS-RDR-04 | DONE | 上一卡已关闭（2026-08-30 PM 验收通过合并 86fd860,lifecycle 红灯探针转绿+PM 补跑 cargo check;三失败探针全转绿;WKWebView 实机 NOT_VERIFIED） |
| ISS-RDR-05 | DONE | 上一卡已关闭（2026-08-30 PM 验收通过合并 559a01a;1662 用例+43 e2e 全绿;Tauri 实机入口项归 CORE-01 dogfood） |
| ISS-CORE-01 | DELIVERED | 2026-09-04 单一 ReadingShell、严格 surface gate、真实缩放/双栏挤压及 WKWebView 文字层修复已交付；待用户实际材料持续试用后关闭 |
| ISS-CORE-02 | DONE | 严格 lint 基线恢复；集成 `8175daa` |
| ISS-CORE-03 | DONE | 8 场景 ETV 取证与 inspector/product/infra 分类落地；集成 `5bc2bf6`、`28844a9`、`9377054` |
| ISS-CORE-04 | DONE | 无 updater 私钥的本地 `.app` 构建入口与 sidecar 快照归属落地；集成至 `cf6f4de` |
| ISS-CORE-05 | DONE | Vitest/Node 测试发现边界收口；集成 `41c9e74`，总入口真实运行 1603 + 85 + 61 条测试 |
| ISS-CORE-06 | DONE | 真实拖选 helper 改为滚动收敛后重算 bbox；集成 `e20797e`，matrix 2 隔离三遍与全量 e2e 通过 |
| ISS-CORE-07 | REVIEW | 本地候选已按 CORE-08 采用，待可见窗口实测，CORE-01 和冻结线不变 |
| ISS-CORE-08 | REVIEW | 恢复与首轮采用已验，增量候选通过本机验证，保留 CORE-01 试读 |
| ISS-CORE-09 | REVIEW | 适宽、手动步进、整页和旋转通过浏览器与隐藏 WKWebView 验证 |
| ISS-CORE-10 | REVIEW | 默认倍率输入和最近文件读回已验证 |
| ISS-CORE-11 | REVIEW | 换卷后可取消，已复测大文件解析期间的取消 |
| ISS-CORE-12 | REVIEW | 先完成阅读、查找、定位、回读的完整体验 |
| ISS-CORE-13 | REVIEW | 统一桌面选择文件入口，补齐最近文档与首页体验 |
| ISS-CORE-14 | REVIEW | 左侧本机书签与 PDF 内部页间跳转，沿同一文档导航 |
| ISS-CORE-15 | REVIEW | 修复复搜紧接回车的时序问题，清除末页调试占位和受限存储阻断 |
| ISS-CORE-16 | REVIEW | 单文档设置只呈现有效选项，最近记录可管理，快捷键可发现 |
| ISS-CORE-17 | REVIEW | 放大后回读及重开回到同一段落，保留纸面位置 |
| ISS-CORE-18 | REVIEW | 以 Suit Agent 蓝色点阵统一首页、阅读工具、设置和反馈 |
| ISS-CORE-19 | REVIEW | 恢复依赖预定义字符映射的中文正文与全文检索 |
| ISS-CORE-20 | REVIEW | 点阵阅读页批注、汇总与页面整理，安全另存并重开复核 |
| ISS-OSS-01 | REVIEW | 已核本机源码与试用候选，许可未变，公开发行未授权 |
| ISS-PERF-01 | TODO | 用户 2027-01-02 反馈大文件打开慢，解冻；先量化再优化（见 ISS-UX-24） |
| ISS-ENG-01 | BLOCKED | 集成交付卡关闭后 |
| ISS-OUT-01 | FROZEN | 集成交付卡关闭 + 用户反馈重排 |
| ISS-ANN-01 | FROZEN | 集成交付卡关闭 + 用户反馈重排 |
| ISS-DOC-02 | REVIEW | 同窗多文档、独立会话与点阵图标已在本机验收。跨窗口仍冻结 |
| ISS-UX-01 | REVIEW | 现场体验反馈与交互研究完成，已转入 ISS-UX-02 至 09 实施 |
| ISS-UX-02 | DONE | 工具栏点击区域、点阵图标可辨识性及批注位置收口 |
| ISS-UX-03 | DONE | 新建空白工作区/窗口与语言设置收口 |
| ISS-UX-04 | DONE | 鼠标/触控板缩放与页内锚点 |
| ISS-UX-05 | DONE | 整理页同卷定位、多选与编辑闭环 |
| ISS-UX-06 | DONE | OCR API/provider 配置、扫描清理和识别 |
| ISS-UX-07 | DONE | 页面 PNG/JPEG 导出 |
| ISS-UX-08 | DONE | 表单填写与签名基础体验 |
| ISS-UX-09 | DONE | 《索拉里斯星·值班记录》版本更新 PDF 与首次启动体验 |
| ISS-UX-10 | TODO | v0.4.0 现场反馈研究：多页连续滚动不触发、一二级菜单统一性、批注属性右侧栏、设置页统一与尺寸 |
| ISS-UX-11 | REVIEW | 多页文档连续滚动时后续页面不渲染/不触发；v0.4.1 真实可见窗口合成滚轮验证通过，用户触控板手感待确认 |
| ISS-UX-12 | REVIEW | 一级/二级菜单层级、分组与快捷键统一（#113 已关闭；#117/#124 落地，原生菜单四态隐窗验证通过；原生快捷键提示决定不做） |
| ISS-UX-13 | REVIEW | 批注工具属性在右侧属性栏展开（#112 已关闭；#117 落地，隐藏 WKWebView 验证通过，待用户体验） |
| ISS-UX-14 | REVIEW | 设置页 UI 统一与尺寸收敛，重排 OCR 服务设置层级（#111 已关闭；#116 落地，隐藏 WKWebView 验证通过，待用户体验） |
| ISS-UX-15 | DONE | OCR 内置化：内置双层 PDF 与纠偏能力，默认仅 RapidOCR |
| ISS-UX-16 | REVIEW | 首次 OCR 的模块下载：引导、进度、校验与离线安装；干净 venv 完整安装链路已隐窗验证 |
| ISS-UX-18 | TODO（#133） | 应用内真实升级链路验证：发现新版本 → 下载 → 验签 → 替换 → 重启（含失败恢复） |
| ISS-UX-19 | CI 候选（#134；矩阵 NOT_RUN） | 首次 OCR 模块安装在 Windows / Intel macOS / Python ≤ 3.10 的分档验证与 CI 覆盖 |
| ISS-UX-20 | TODO（#135；云端候选 PR #145） | OCR 离线模型导入与镜像已形成候选，真机及完整批次崩溃原子性未验收 |
| ISS-UX-21 | REVIEW 候选（#136，#143 已合并，原生隐窗待验证） | 把直接接线的工具栏控件纳入命令目录，补齐命令树 |
| ISS-UX-22 | TODO（#137） | 联网 OCR 真实 provider 调用验证（PaddleOCR / MinerU，含失败路径） |
| ISS-UX-23 | TODO（#138） | rapidocr 传递依赖哈希锁（pip --require-hashes 全树分平台锁） |
| ISS-UX-24 | TODO（#148） | 打开性能：先在真实链路埋点量化（IPC 读盘 / 首屏 / 可交互），再按数据优化（ISS-PERF-01 第一段） |
| ISS-UX-25 | TODO（#149） | 默认视图被「适合整页」预设劫持为单页；缩放预设与阅读模式解耦，默认连续 |
| ISS-UX-26 | TODO（#150） | 设置面板固定尺寸，切换分类不跳变；最近文件移出「常规」 |
| ISS-UX-27 | TODO（#151） | 关于页信息编排参照 Folia 重排（产品块 / 信息面板 / 更新行 / 反馈） |
| ISS-UX-28 | TODO（#152） | PaddleOCR / MinerU 接入用户本地部署服务：endpoint 探测与连通性检测 |
| ISS-UX-29 | TODO（#162） | 工具栏信息架构重构已定稿（DEC-234，依据本机调研素材 L3 五段几何）：左上三控件 → 缩放 → 五个一级模式 → ＋ → 搜索；页码/翻页/视图模式迁出顶栏 |
| ISS-UX-30 | TODO（与 #162 同 PR） | 顶栏瘦身：去掉常驻页码/翻页/缩放/视图模式控件，释放阅读区；状态栏页码段可点击跳页（依赖 ISS-UX-29 决策） |
| ISS-UX-31 | TODO（#160） | 版本简报《索拉里斯星·值班记录》贴近原著气质：海洋星球封面、值班日志口吻的分节与导语；CHANGELOG 仍是事实源 |

### 旧代码资产判定协议（每张实现卡开工前必做）

后续 Agent 不得假设“已有文件很多，所以应继续接线”，也不得假设“曾出过问题，所以全部重写”。对受影响模块逐项写回以下四类之一：

| 分类 | 判定证据 | 处理方式 |
| --- | --- | --- |
| `KEEP` | 纯函数/服务边界清楚，受控 fixture 的结果或 PDF round-trip 可复现 | 保留；只补缺失集成测试，不改公共语义 |
| `ADAPT` | 算法结果可信，但状态所有权、入口或 adapter 错误 | 保留内核，换到新的 DocumentSession/OpenCoordinator/SavePort 上 |
| `REPLACE` | 核心不变量错误，真实行为已反证，继续打补丁会保留双重真值 | 先用 characterization test 固定失败，再替换实现 |
| `FROZEN` | 不属于单文档第一完成线，或只有 UI/单测、没有真实行为证据 | 代码不删、入口不挂载、不得宣称完成；用户反馈后再决定恢复或淘汰 |

判定必须引用代码路径和验证证据；commit 数量、历史 DEC、自报或“测试很多”都不能单独证明可复用。任何删除旧模块的动作另开任务并要求引用迁移证据，本轮不做大规模清仓。

### ISS-AUD-01　恢复任务源、文档真值与 doc-curator 机械门禁　[P0][DONE 2026-08-29]

- **状态**：DONE（worker-aud 交付，PM 验收通过：scan 全量 `ok=24 hard=0` 复核、无代码越界、改动由 PM 代提交 `12b19e5`，合并 main `8323ec7`。遗留 follow-up：doc-curator 上游 3 处工具 bug 补丁待 legal-skills 仓修复——见验收证据「工具侧披露」）
- **类型**：上下文治理 / 阻塞后续 Agent 正确领取任务。
- **目标**：让 `docs/TASKS.md` 再次成为唯一、可机械验证、不会误导 Agent 的当前任务源；把“测试通过”“Chromium 通过”“Tauri 真机通过”分开表述。
- **非目标**：不改任何功能代码；不重构任务体系结构；不触碰 ISS-SEC-01 的安全升级范围；不批量重编号历史决策。
- **已确认根因 / 输入证据**：
  - `.claude/skills/doc-curator/config/faropdf.local.yaml` 缺 `schema_version: 2`，`context_sync.enabled` 和 `markdown_link_broken.enabled` 也缺失；全量 scan exit 1，业务 checker 全部失败闭合。
  - 旧 `ISS-T01 ~ T12` 仅有一张表，无完整合同；原 `## 活跃任务` 为空，却有大量完成卡残留。
  - ROADMAP 仍写 2026-07-30；M3/M5、页面剪贴板、自动更新、真实尺寸、Tauri 下载、文字选择在 README/ROADMAP/TASKS/ARCHITECTURE/DESIGN 中互相冲突。
  - DECISIONS 缺 DEC-060/122/138，重复 DEC-005/134/196，索引漏 DEC-201，且 CHANGELOG 仍引用已被 DEC-186 取代的 DEC-185。
- **允许范围**：`.claude/skills/doc-curator/config/faropdf.local.yaml`、`README.md`、`docs/TASKS.md`、`docs/ROADMAP.md`、`docs/ARCHITECTURE.md`、`docs/DESIGN.md`、`docs/DECISIONS.md`、必要的 `CHANGELOG.md` 引用纠偏。
- **禁止范围**：`src/**`、`src-tauri/**`、依赖与锁文件、任何功能修复；禁止为了补连续编号而凭空编造历史决策。
- **推进步骤**：
  1. 按 doc-curator v2 schema 修配置，显式启用 required checkers、task source contract、active zone 和 `decisions-id-unique`。
  2. 把当前任务区固定为本节；历史完成卡迁入 DECISIONS 归档或保留最短索引，冻结卡不得混入 READY 队列。
  3. 从 Git 历史核对缺失/重复 DEC；能恢复则恢复 canonical 标题，不能恢复则写明确 tombstone / supersede 关系，不直接批量重编号。
  4. 以实际 Tauri/WKWebView 证据为最高行为事实，统一 README/ROADMAP/ARCHITECTURE/DESIGN/CHANGELOG 的完成口径。
- **验收**：
  - [x] doc-curator 全量 scan 与 `--only context-sync --working-tree` 都真实执行，无配置 hard；未启用 checker 不得伪装 PASS。（exit code 见验收证据）
  - [x] TASKS 中每张 READY/IN_PROGRESS 卡都有目标、非目标、依赖、allowed/forbidden files、停止条件、行为验收和证据载体。（当前无 READY/IN_PROGRESS 卡；串行链各卡已按同字段补齐，解冻即受合同检查）
  - [x] `rg '^### ISS-' docs/TASKS.md` 的当前活跃区只返回真实可领取卡；旧完成卡不再被 Agent 误领。
  - [x] DEC 连续性、唯一性、引用同步均有可复查结果；未解决项保持 hard/blocked，不掩盖。
- **停止条件**：如果缺失 DEC 无法从 Git 历史判定，不猜测正文；记录阻塞标记和候选来源，交用户决定。（本次 DEC-060/122/138 均已从 git 历史判定，无需触发）
- **交付物**：
  1. doc-curator 配置升 schema 2（`faropdf.local.yaml` + worktree 镜像 `chore-iss-aud-01.local.yaml`），启用 5 项必需 checker + 任务源合同 + 三区 residue + `decisions-id-unique` + `context_truth` 索引范围门禁。
  2. TASKS.md 三区重组：活跃区 13 张卡（1 张待验收 + 9 张阻塞待解锁 + 3 张冻结），暂缓区保留 5 张 P2 调研卡，归档区承接全部历史批次最短索引（全文由 git 历史 `a7caf82` 版本与 DECISIONS 承载）。
  3. DECISIONS.md：DEC-060 撤销型 tombstone、DEC-122/138 从 git 恢复最小正文、DEC-005 误编降附记、DEC-134 去重、DEC-196 两段合并、主题索引补 DEC-201、新增 DEC-204。
  4. README 两处口径纠偏（自动更新分层表述、阅读位置恢复接线说明）；ROADMAP 三处（恢复页码改未完成、Playwright 口径、§5.1 导出下载口径注）；CHANGELOG 复核后无需改动（DEC-185→186 取代标注 83a2bdf 已落）。
- **验收证据**（真实执行，2026-08-29，worktree `chore-iss-aud-01`）：
  - `bash .claude/skills/doc-curator/scripts/scan.sh --repo .`（全量）：**exit 0**，summary `ok=24 hard=0 adaptive=0 soft=0`。关键 ok：config-contract（schema=2，source=skill-local-profile）、task-source-contract（识别 10 个有状态任务，检查 10 张需完整合同的任务卡）、decisions-id-unique（204 个决策标题 ID 均唯一）、decisions-dec-numbering-continuous（连续无跳号）、decisions-iss-archive-ascending、context-truth-index-sync（decisions-index-range 一致：最大编号=204）、markdown-link-broken（36 文件 / 3 本地链接 / 0 broken）、active-zone-residue（三区无同号残留）、context-sync-decision、dec-ref-sync（DEC-185 引用行已在 DEC-186 取代后同步）。
  - `bash .claude/skills/doc-curator/scripts/scan.sh --repo . --only context-sync --working-tree`：**exit 0**，summary `ok=2 hard=0 adaptive=0 soft=0`（working-tree 5 文件 / +226 / −1811 churn 2037 → 体系性改动已同步 `docs/DECISIONS.md 已记决策`）。
  - `rg '^### ISS-' docs/TASKS.md`：共 18 条 = 活跃区 13 张（1 张待验收 + 9 张阻塞待解锁 + 3 张冻结，全部真实排队卡）+ 暂缓区 5 张（ISS-015/025/056/057/058，标题带 [P2][暂缓]，不可领取）；归档区无 H3 卡，历史完成卡不再出现。
  - DEC 唯一性/连续性由 scan `decisions` checker 输出背书；git 考古（`git log -S 'DEC-060'` / `-S '## DEC-122'` / `-S '## DEC-138'`、`git show 1234d39/33acd80/71f13c7/6accedb`）结论写入 DEC-204 与各恢复条目自身。
  - Git diff 统计：`README.md 6 处变更、docs/DECISIONS.md 131 行变更、docs/ROADMAP.md 8 行变更、docs/TASKS.md 1891 行变更；合计 225 insertions / 1811 deletions（4 文件）`。CHANGELOG 复核后零改动（DEC-185→186 取代标注 83a2bdf 已存在）。
  - **工具侧披露（上游 bug，非 FaroPDF 文档问题）**：worktree 内的 doc-curator 脚本副本打了 3 个已注释标明的补丁——① `common.sh` `cfg_list_field` 补 `_cfg_ensure_flat`（原实现经 command substitution 调用时 `_CFG_FLAT` 恒空，`fields`/`index_claims` 查找全部静默返回空，任务源合同与 context-truth 实际从未生效）；② `check-dec-ref-sync.sh` 把 `{n,m}` 间隔量词展开为字符类重复（macOS BSD awk 语法错误，该 checker 在本机必崩）；③ `check-context-sync.sh` `"**"` pattern 展开为空串时回退 `"*"`（兜底规则原本静默失效、产生 not-applicable 假绿）。三处均需在 legal-skills 仓 doc-curator 上游修复后删补丁；主仓 `.claude/skills/doc-curator` symlink 指向的上游副本未修前，主仓全量 scan 的 task-source-contract / context-truth 仍会漏检（PM follow-up）。④ 主仓 scan 的 markdown-link-broken 会遍历 `node_modules/` 产生 326 条误报（worktree 补丁版已排除）；主仓读数时忽略 node_modules 条目，上游待修。
  - JSONL 全文摘要另存 `.claude/agent-sessions/worker-aud/RESULT.md`。
- **证据写回**：本卡状态行 + 验收证据框 + scan JSONL 摘要（Session Context RESULT.md）+ Git diff；不另建审计报告文件。

#### ISS-AUD-SCAN-20261229　扫描预处理输出与页码安全　[P0][REVIEW]

- **状态**：REVIEW（2027-01-01 复活自 2026-12-29 云端候选，Rust 回归通过；真机与 Windows 待验）
- **基线复现**：既有输出或原件文件别名可被覆盖；指定页码仍裁剪全部页面；越界页码被当作成功。
- **修复**：仅修改扫描预处理 runner 与 PDF 输出，严格限定并去重页码、拒绝越界，验证新 PDF 后无覆盖发布，真实报告已处理页数。见 DEC-226。
- **验证**：新增 Rust 回归覆盖选页、越界、原件硬/软链接及已有输出保护、并发发布；本机 `cargo test --lib` 全量通过。

#### ISS-AUD-OCR-KEY-20270102　联网 OCR 凭证不进进程参数　[P1][REVIEW]

- **状态**：REVIEW（2027-01-02 审计修复候选，待用户合并前验收；Windows 与真实 provider NOT_VERIFIED）
- **基线问题**：`ocr_dispatch.rs` 把 `Authorization: Bearer <key>` 与 `file=@<path>` 放进 curl argv，同机进程列表可读 key；路径含 `;` 时可被 curl 解析为表单参数。
- **修复**：改 `curl -K -` 经 stdin 传配置，路径/文件名引号转义，换行凭证拒绝。见 DEC-227。

#### ISS-AUD-OCR-SUPPLY-20270102　首次 OCR 安装供应链与模型下载防护　[P1][REVIEW]

- **状态**：REVIEW（2027-01-02 #126 合并 `f767c21`；同日在隐藏 WKWebView 审计宿主（`main eded097`）以无依赖的干净 venv 完整走通首次安装：pip 精确锁定安装得到 rapidocr 3.9.2 / onnxruntime 1.32.0 / pymupdf 1.28.2 / pillow 13.0.0，三份模型按清单字节数下载并通过应用内 SHA-256 校验，36 秒后自动解锁。Windows、Intel Mac 与 Python 3.10 及以下分档仍 NOT_VERIFIED；传递依赖哈希锁仍是后续工作）
- **基线问题**：pip 依赖除 rapidocr 外为范围版本且带 `--upgrade`，不可复现；模型下载无超时/大小上限，校验整文件读入内存，清单文件名未校验可越出模型目录。
- **修复**：直接依赖精确锁定（环境标记分档）、去 `--upgrade`、下载限时限大小、流式 SHA-256、basename 校验。见 DEC-228。与 #122 同改 `ocr_setup.rs`/`CHANGELOG.md`，合并顺序见 PR 说明。

### ISS-SEC-01　封堵恶意 PDF 脚本执行并升级 PDF.js 安全基线　[P0][DONE 2026-09-04]

- **状态**：DONE（worker-sec 交付 `2b5b48a`，PM 验收 audit 零漏洞、CSP/安全 factory、恶意 fixture 与 Chromium 门禁；2026-09-04 重新清理 release crate、构建当前源码并在打包 WKWebView 实机打开 `reference.pdf`，页面 canvas 与文字层均真实渲染，补齐唯一遗留实机入口项。）
- **类型**：供应链与本地文档执行安全；**发布阻断**。
- **目标**：FaroPDF 打开 PDF 时默认不执行文档携带的 JavaScript，并升级到不受 CVE-2026-16633 / GHSA-hq66-cqwq-w95j 影响的 PDF.js 版本；在 Tauri 内建立最小 CSP，避免“本地文件即可信”的错误假设。
- **非目标**：不重写 Reader UI；不新增功能；除安全默认值外不改变产品行为语义。
- **已确认根因 / 输入证据**：
  - 2026-08-29 `pnpm audit --prod` 返回 HIGH：当前 `pdfjs-dist 6.0.227` 位于受影响区间 `>=5.6.83 <6.2.108`，修复版本为 `6.2.108`；公告说明默认 `enableScripting=true` 且没有限制 `script-src` 的 CSP 时，恶意 PDF 可在宿主上下文执行攻击者控制的 JavaScript。
  - `src-tauri/tauri.conf.json` 当前 `app.security.csp` 为 `null`，现有 reader 打开链路也没有可复查的 `enableScripting: false` 安全断言。
  - FaroPDF 面向卷宗、证据与外部来件，不能把“用户主动打开文件”当成信任边界。
- **依赖**：ISS-AUD-01 验收关闭后领取。
- **允许范围**：`package.json`、`pnpm-lock.yaml`、PDF.js worker/reader service 与 Vite 字体资产插件、`src-tauri/tauri.conf.json` 及最小 capability、安全 fixture/tests、README/CHANGELOG/DECISIONS 的真实安全说明。
- **禁止范围**：借升级顺手重写 Reader UI、降低/关闭现有测试、放宽 Tauri capability、把 CSP 设成 `*`/`unsafe-eval` 以换取通过、降回仍受影响的 PDF.js 版本。
- **推进步骤**：
  1. 先按官方公告把所有 `getDocument` 入口梳理为单一安全 factory，显式禁用 PDF scripting；确保缩略图、表单、搜索、OCR 抽取等旁路不能绕过。
  2. 将 `pdfjs-dist` 升到 `>=6.2.108`，核对 legacy build、module Worker、standard fonts 与目标 WKWebView 兼容性；移除 Vite 配置中写死 `.pnpm/pdfjs-dist@6.0.227` 的路径，改为从已解析包位置派生。
  3. 为 Tauri 配置满足现有本地资产/Worker/font 的最小 CSP；任何临时例外必须逐项说明威胁模型，不允许把 `script-src` 放开。
  4. 增加受控恶意/脚本型 PDF fixture 或官方最小复现，断言打开、搜索、缩略图等路径都不会执行 payload；测试不得联网、不得触碰用户文件。
- **验收**（PM 2026-08-29 复跑确认）：
  - [x] `pnpm audit --prod` 不再报告该 HIGH；锁文件仅包含已修复的 PDF.js 版本。（No known vulnerabilities found, exit 0）
  - [x] reader 配置与测试明确断言 `enableScripting=false`，脚本型 fixture 的全局标记、DOM、Tauri command 均没有被 payload 改写/调用。（PDF_SECURITY_BASELINE 硬覆盖 + tests/e2e/pdf-script-security.test.ts 负断言,fixture 覆盖 /JavaScript /OpenAction /Names /AA /Annots 五向量）
  - [x] CSP 非 `null`，`script-src` 不含通配符或 `unsafe-eval`；Tauri capability 仍保持最小权限。（script-src 'self'; object-src 'none'; 例外仅 worker-src blob: / connect-src ipc: / img-src data:,口径见 DEC-205）
  - [x] 正常、损坏、加密、扫描、AcroForm fixture 全部回归；`test:e2e`（10/10）、`verify:reader-e2e`、`verify:prod-render` 通过（PM 复跑）；**打包 WKWebView 实机打开 NOT_VERIFIED（留用户）**。
  - [x] standard fonts/worker 的 dev 与 build 路径不再绑定某个 pnpm store 版本字符串。（vite 从已解析包位置派生）
- **停止条件**：若安全版本在目标 WKWebView 出现兼容性问题，不得降回受影响版本或关闭 CSP；保留分支证据，将 UI 暂时 fail-closed 为“不打开 PDF”，再由 PM 决定兼容方案。
- **证据写回**：audit 输出摘要、CSP 值、脚本 fixture 负断言、各引擎测试结果和打包应用构建戳；禁止记录真实案件路径。

### ISS-RDR-01　重建连续阅读虚拟化、当前页判定与滚动锚点　[P0][DONE 2026-08-30]（worker-rdr01 交付 a971253/899e275,PM 全量复跑+红灯基线转绿,合并 main）

- **状态**：DONE（四条验收全绿:50/100/200% 滚到末页、1→10→2 跳页、docDrift=0 无跳屏、键盘/视图模式无回归;char-reading 红灯探针转绿;1542 用例+17 e2e;WKWebView 实机滚动 NOT_VERIFIED 留用户）
- **类型**：基础阅读阻断；**完成线**：behavior-complete。
- **目标**：连续模式下从第 1 页稳定滚到最后一页；跳页、搜索跳转、缩放和侧栏跳转都落到正确页面，窗口增删虚拟页时不跳屏。
- **非目标**：不修旋转几何（ISS-RDR-02）；不动 Tab / 批注 / 导出 / OCR；不做全局布局重设计。
- **根因**：`calculateReaderRenderRange` 只返回 currentPage±2；DOM 没有上/下占位空间。`PdfPage` 又用 `intersectionRatio >= 0.5` 更新 currentPage；默认 100% 时页面约 1454px 高、reader 视口约 740px，理论最大可见比例不足 0.5，currentPage 永远停在 1，渲染窗口也永远无法推进。
- **依赖**：ISS-SEC-01 关闭后领取。
- **允许范围**：`src/components/layout/ReaderCanvas.tsx`、`src/modules/reader/virtualization.ts`、`readerState.ts`、`useReaderController.ts`、reader 专属 CSS/tests、`tests/fixtures/reader/**`、Reader Playwright 验证脚本。
- **禁止范围**：`src/App.tsx`、`AppShell.tsx`、Tab、批注/导出/OCR、全局布局重设计；本卡不得顺手修旋转（ISS-RDR-02）。
- **方案约束**：使用保留全卷滚动空间的虚拟列表（顶部/底部 spacer 或等价累计 offset）；当前页以视口中心线/leading edge 等可在高缩放下成立的规则计算，不能继续依赖固定 50% intersection ratio；程序化跳页必须有显式 scroll-to-page 合同。
- **验收**：
  - [ ] 5 页与至少 20 页 fixture 在 50%/100%/200% 下均能滚到最后一页，状态栏页码与视口主页面一致。
  - [ ] 从 1→10→2 程序化跳页后目标页 bbox 在 reader 视口内；搜索/缩略图调用同一入口。
  - [ ] 渲染窗口跨边界时 scroll anchor 偏移不产生肉眼跳变；快速滚动不在相邻页之间振荡。
  - [ ] 单页/双页/fit-width 与 PageUp/PageDown/Home/End 无回归。
- **验证命令**：`pnpm run typecheck`、`pnpm exec eslint . --config config/eslint.config.js --max-warnings=0`、reader 单测、`pnpm run test:e2e`、新增 production preview Playwright 连续滚动 spec、`pnpm run verify:prod-render`。
- **停止条件**：若需要改变 `PdfDocumentState` 或 `AppShell` 公共契约，先写提案回本卡，交 PM 串行收口；不得越界直接改。
- **证据写回**：记录 fixture、每档缩放到达页码、scroll anchor DOM 测量和失败截图路径。

### ISS-RDR-02　统一逐页几何、混合页面尺寸与旋转渲染管线　[P0][DONE 2026-08-30]（worker-rdr02 交付 c182242,PM 复跑全绿+char-geometry 红灯基线独立转绿）

- **状态**：DONE（四验收全绿:混合 fixture 逐页 bbox≤1px、四档旋转无越界+360°往返不累积、旋转后拖选/搜索正确、DPR2 backing 正确;1570 用例+26 e2e;缩略图真实比例经披露项处理）
- **验收证据**（PM 2026-08-30 复跑确认）：typecheck exit 0；严格 eslint 0/0；`pnpm test` 144 文件/1570 用例全过；`test:e2e` 26 用例全过（含 mixed-geometry 8 绿）；`build` exit 0；`verify:prod-render` PASS；**char-geometry 红灯探针独立转绿**（`FAROPDF_CHAR_PROBES=1` vitest exit 0，1 passed——旋转 90° 后 bbox.left≥0 断言成立）；逐页 bbox 对照表（6 页 A4P/A4L/Letter/A3，偏差≤1px）与四档旋转 DOM 测量见 worker RESULT.md。合并 `c182242`，main 终验 26 e2e 全绿。
- **目标**：canvas、page container、TextLayer、搜索高亮、批注 overlay 在每一页、每一种 rotation 下共享同一个 viewport 几何真值。
- **非目标**：不做页面管理“写入式旋转”、涂黑写回（ISS-ANN-01）、视觉主题、Toolbar 重构。
- **根因**：ReaderCanvas 只使用 `pageViewports[0]` 计算全部页面尺寸；90/270° 通过 CSS rotate 整个 section，同时 PDF.js canvas 仍按未旋转 viewport 渲染，造成容器宽高、canvas、文字层和点击坐标分裂。
- **依赖**：ISS-RDR-01 关闭后领取。
- **允许范围**：reader service/controller/state/ReaderCanvas、相关共享 PDF viewport 类型、reader CSS/tests、混合尺寸/横竖页 fixture 与 Playwright spec。
- **禁止范围**：页面管理“写入式旋转”、涂黑写回（ISS-ANN-01）、视觉主题、Toolbar 重构。
- **推进步骤**：
  1. 建立按 pageIndex 缓存/按需读取的 viewport registry，不再把第一页尺寸复制给全卷。
  2. 明确“阅读视图旋转”进入 PDF.js `getViewport({ scale, rotation })` 或等价单一变换，移除 section/canvas 双重几何。
  3. 让容器、canvas CSS/backing store、TextLayer、search rect 读取同一 rotated viewport。
- **验收**：
  - [ ] A4 portrait + landscape + 非 A4 混合 fixture 的每页容器 bbox 与 canvas CSS bbox 宽高误差 ≤2px。
  - [ ] 0/90/180/270 四档旋转均完全落在 reader 可滚动区域内，不出现负向横移、裁切或额外空白；Retina DPR=2 backing store 仍正确。
  - [ ] 旋转后文字拖选与搜索矩形仍覆盖正确文字；来回旋转不累积误差。
  - [ ] 缩略图、单页、双页、连续模式都使用真实逐页比例。
- **验证命令**：reader service/Canvas 单测 + 新 Playwright mixed-geometry/rotation spec + `verify:reader-e2e` + `verify:prod-render`。
- **停止条件**：若 PDF.js viewport 与现有 annotation 坐标合同冲突，冻结写入类功能并把转换矩阵交 ISS-ANN-01，不在本卡猜写回坐标。

### ISS-RDR-03　逐页文字层状态、混合扫描件与可靠检索　[P0][DONE 2026-08-30]（worker-rdr03 交付 `4b19458`,PM 验收 fixture A/B 行为通过,合并 main `28ae6ad`）

- **状态**：DONE（四验收交付:fixture A/B 均实测 `partial` 聚合+页级 badge 分化、文字页真实拖选/扫描页无假文字层、每页失败可见可重试且不落卷、搜索自动索引全卷(20 页命中页 20,旧实现止步首批 8)+进度/停止/继续、跨 item 词组 `page PAGE` 产出多矩形+字符级宽度证据、跳未渲染页走 scroll-to-page 合同;7 项验证命令 exit 0,1609 单测+31 e2e 全绿;证据与精度披露见 session-context/worker-rdr03/RESULT.md;PM 2026-08-30 验收合并,WKWebView 实机项归 CORE-01 dogfood）
- **验收证据**：PM 复跑 1609 单测、31 e2e 与 7 项验证命令均通过；fixture A/B 的逐页状态、拖选、全卷搜索和字符级矩形记录见 `session-context/worker-rdr03/RESULT.md`。
- **目标**：不再用第一页代表全卷；文字型、扫描型和混合型 PDF 都能逐页选择/搜索，并给出准确 OCR 提示。
- **非目标**：不启动 OCR 任务、不做 OCR provider、不做批注写入、不动全局工具栏。
- **根因**：打开时只读第一页 `textLayerStatus`，ReaderCanvas 按文档级状态决定所有页是否渲染 TextLayer。第一页扫描、后页有文字时，后页选择会被错误禁用；第一页有文字、后页扫描时，又不会准确提示部分缺失。搜索矩形仍是 text item 级，跨 item 命中无法正确高亮。
- **依赖**：ISS-RDR-02 关闭后领取。
- **允许范围**：reader text APIs/state/controller、search service/controller/panel、ReaderCanvas 文字层与搜索层、OCR hint 聚合、相关 fixtures/tests。
- **禁止范围**：启动 OCR 任务、OCR provider、批注写入、全局工具栏。
- **验收**：
  - [ ] fixture A（第 1 页扫描、第 2 页文字）和 fixture B（第 1 页文字、第 2 页扫描）都得到 `partial` 文档聚合，文字页可选择，扫描页无假文字层。
  - [ ] 每页状态失败可见且可重试；单页异常不把整份 PDF 标成 unknown。
  - [ ] 搜索能继续索引到全卷并展示明确进度/取消；跨 text item 的词组命中有正确字符级/合并矩形。
  - [ ] 搜索跳到未渲染页时由 ISS-RDR-01 的 scroll-to-page 合同稳定定位。
- **验证命令**：search/reader 单测、mixed-text e2e、真实拖选/搜索 Playwright、`verify:reader-e2e`、`verify:prod-render`。
- **停止条件**：不要用“第一页可用”或“存在 span”作为完成证据；没有混合文档 fixture 就不得关闭。

### ISS-RDR-04　建立单文档 DocumentSession，并从第一版隐藏假 Tab　[P0][DONE 2026-08-30]（worker-rdr04 交付 86fd860,PM 复跑全绿+补验 cargo/lifecycle 探针）

- **状态**：DONE（DocumentSession 唯一所有者:fingerprint 身份修根因、load generation stale 守卫、dispose 全链;假 Tab/detach/多窗口 surface 隐藏且冻结不删;A→B/B 失败/关闭三场景+20 次足迹平坦实测）
- **验收证据**（PM 2026-08-30 复跑确认）：typecheck exit 0;eslint 0/0;`pnpm test` 1626 用例全过;`test:e2e` 37 用例全过;`build` exit 0（主 chunk 3430→3023kB,冻结面摘除）;`verify:prod-render` PASS;**PM 补跑 `cargo check` exit 0**（23 warning 为既有非本卡引入）与 **char-document-lifecycle 探针 2/2 转绿**——2026-08-29 审计三失败探针（reading/geometry/lifecycle）全部转绿。合并 `86fd860`,main 终验 37 e2e 全绿。
- **目标**：生产 App 在第一阶段只持有一个明确的 `DocumentSession`；打开新文件按“取消旧加载 → 释放旧 PDF.js 资源 → 建新 session”替换当前文档。L2 Tab bar、detach、多窗口文档同步与所有假多文档入口从第一版 UI 隐藏。
- **非目标**：不实现或修补真实多 Tab、跨窗口同步（留 ISS-DOC-02）；不动 ReaderCanvas 几何、导出、OCR、页面管理。
- **根因**：当前 App 实际只有一个 `useReaderController`，但 UI/TabStore 声称多文档；`activateTab` 不切换 reader，空 filePath 又会把不同 File 误判成同一 Tab。这是产品模型和运行模型不一致，不适合在基础 Reader 未稳定时继续补多 Tab。
- **依赖**：ISS-RDR-03 关闭后领取。
- **允许范围**：`src/App.tsx`、`AppShell.tsx`、`TitlebarTabs.tsx`、`src/state/tabStore.tsx`、reader session/lifecycle、文件打开服务、原生菜单中与 Tab/detach 相关的可见性、专属 tests/e2e。
- **禁止范围**：实现或修补真实多 Tab、跨窗口同步、ReaderCanvas 几何、导出、OCR、页面管理；不得删除 TabStore/窗口代码，以便后续 ISS-DOC-02 重新评估。
- **方案要求**：DocumentSession 是唯一文档所有者，至少包含 source identity、load generation、PDF.js document/loadingTask、bytes access、page state 和 dispose；App/Toolbar/Recent/Search 不得各自缓存另一份“当前文档”。浏览器 File path 为空时用 fingerprint/临时 source id，不得把空字符串当身份。
- **验收**：
  - [ ] 第一版没有可见 Tab bar、Tab `+`、detach 或多窗口文档同步入口；原生菜单对应动作也不制造假会话。
  - [ ] 连续打开 A→B 时，A 的 render/text/search/loading task 均取消并 dispose，B 不继承 A 的页码、搜索结果、错误或密码 challenge。
  - [ ] 打开 B 失败时行为有明确合同：保持 A 可读，或进入可恢复错误态；不得同时存在半个 A 与半个 B。
  - [ ] 关闭当前文档后释放 PDF.js document/worker、清搜索/选择状态并回 Welcome；重复 20 次替换无监听器/DOM/canvas 单调增长。
- **验证命令**：DocumentSession reducer/controller tests + production Playwright single-document replace/close lifecycle spec + Tauri 打包端菜单打开实测。
- **停止条件**：若某模块必须依赖 TabStore 才能工作，先将它分类为 ADAPT 或 FROZEN；不得为了兼容旧 UI 把 Tab 概念重新塞回 DocumentSession。

### ISS-RDR-05　统一打开链路、加载反馈、最近文件与设置持久化　[P0][DONE 2026-08-30]（worker-rdr05 交付 `559a01a`,PM 验收 1662 用例+43 e2e 全绿,合并 main `fad1136`）

- **状态**：DONE（五入口收敛单一 OpenDocumentCoordinator(经 DocumentSession);loading 屏文件名/阶段/取消/替换+abort 真实销毁 loadingTask;recentFiles 去重/置顶/上限/位置回写+失效可恢复可移除;SettingsService 接生产 App(Tauri settings.json / 浏览器 localStorage 后端)+resumeLastPage 真值生效;顺带修 PDFWorker 共享 workerPort `_pendingDestroy` 竞态——loading 中替换打开曾致新文档加载失败。1662 单测+43 e2e(新增 open-pipeline 6 条)+verify:prod-render 全绿;PM 2026-08-30 验收合并,原生菜单/拖入与打包 WKWebView settings.json 实机项归 CORE-01 dogfood。证据:session-context/worker-rdr05/RESULT.md）
- **目标**：选择文件、原生菜单、Finder 拖入、最近文件和“替换当前文档”复用同一 open-document 命令；大 PDF 打开有 loading/cancel/error；阅读相关设置在重启后真实保留。
- **非目标**：设置页视觉重做、文件关联、OCR provider 新功能、PDF 写回。
- **根因**：App 初始化总是 `createDefaultAppSettings()`；已有 `SettingsService` 未接生产 App，`handleSettingsChange` 只 setState；recentFiles 没有生产写入，最近文件点击只显示“等待真实打开链路”；`reader.status=loading` 在 ReaderCanvas 中仍渲染 Welcome，无进度或取消。
- **依赖**：ISS-RDR-04 关闭后领取。
- **允许范围**：App、AppShell、Welcome/ReaderError/loading UI、settings service/backend/defaults、reader open coordinator、recent file model/tests；全局文件打开命令契约由本卡单 owner。
- **禁止范围**：设置页视觉重做、文件关联、OCR provider 新功能、PDF 写回。
- **验收**：
  - [x] 五种入口打开同一 PDF 得到相同 document identity、错误归一化和单 DocumentSession 替换行为。（浏览器可达三入口 e2e 实测同身份同归一化；native-menu/tauri-drop 单测 stub 验证收敛,实机 NOT_VERIFIED）
  - [x] 大文件加载期间显示文件名、阶段、取消/替换入口；新打开请求能取消旧 request 且销毁过期 loadingTask。（1200 页 fixture e2e+controller 单测 signal aborted/晚到自毁）
  - [x] 打开成功写 recentFiles（去重、排序、上限、lastPage/zoom）；点击最近文件真实打开，失效路径显示可恢复错误并可移除。（模型/协调器单测+e2e 失效链路;有效路径实机 NOT_VERIFIED）
  - [x] theme/defaultZoom/defaultViewMode/resumeLastPage/pageNumberIndicator 经 SettingsService 重启持久化；`resumeLastPage=false` 时不恢复会话。OCR provider 配置保留数据兼容但第一版不显示、不作为本卡完成线。（production reload/localStorage spec;打包 WKWebView 复验留 PM——停止条件项,见 RESULT.md §7）
- **验证命令**：SettingsService integration + open coordinator tests + production Playwright reload/localStorage spec；Tauri menu/drop/recent path 走 etv 或打包实机。

### ISS-CORE-01　交付可供用户长期试用的单文档阅读版　[P0][DELIVERED 2026-09-04]（机器侧复验通过，待用户持续试用）

- **状态**：DELIVERED（2026-09-03 用户手感复测未通过后重开；2026-09-04 已用单一 `ReadingShell` 替换生产 `AppShell`，严格隐藏冻结 surface，恢复真实 100%=PDF.js scale 1、左 272px/右 240px 双栏挤压和 Portal 设置；修复 macOS 15 WKWebView 不支持 `ReadableStream` async iterator 导致的逐页文字层 `unknown`/搜索 0 命中。自动化与新构建实机代表性交互通过；尚未完成用户实际材料 30 分钟持续试用，因此不标 `DONE`。）
- **类型**：第一阶段纵向集成 / dogfood 交付门禁；**不是新增功能卡**。
- **背景**：2026-08-29 审计 + DEC-203 用户确认的单文档第一完成线；把 AUD/SEC/RDR 的结果组成一个正常运转的软件，而不是一组分别通过测试的模块。用户能够安装并持续使用它阅读真实 PDF，再以实际反馈决定下一阶段。
- **目标**：纵向集成单文档阅读版全部保留 surface，并完成打包 WKWebView dogfood。
- **非目标**：恢复高级工具、重新追求复杂界面布局、重写所有旧服务、做多 Tab、发布新营销清单。
- **依赖**：ISS-RDR-05 关闭后领取。
- **第一版保留 surface**：打开/替换/关闭文件；连续/单页/双页/适合宽度；页码跳转；缩放与 0/90/180/270 旋转；缩略图/大纲导航；文字选择复制；全文搜索；最近文件；阅读位置恢复；主题与阅读设置；loading/password/corrupt/permission 等错误恢复。
- **第一版隐藏 surface**：L2 多 Tab/新建 Tab/拖离窗口；批注；页面管理；OCR；表单；内容编辑；签名；水印/Bates/压缩/密码写入/其它高级导出。相关模块保留为 `FROZEN`，生产 bundle 不应因隐藏入口而在首屏 eager import。
- **允许范围**：单 owner 可调整 `App.tsx`、AppShell/Toolbar/Welcome/Reader/Sidebar/Search/Settings、命令 availability、原生菜单可见性、第一版专属样式和集成测试；读取被冻结模块，禁止顺手修其内部实现。
- **集成不变量**：
  1. 只有一个 DocumentSession 和一个 OpenDocumentCoordinator；所有入口共享它们。
  2. 页面几何只有逐页 rotated viewport 一个真值；Reader、TextLayer、Search 共用。
  3. 当前页、搜索跳转、缩略图和恢复位置共用一个 navigation contract。
  4. 不可信 PDF 默认不执行脚本；错误必须可见、可取消、可替换。
  5. 隐藏功能不能注册快捷键、菜单副作用、后台任务或首屏依赖。
- **行为验收**：
  - [ ] 5 页、20 页、混合横竖页、扫描/文字混合、加密、损坏 fixture 覆盖打开→阅读→搜索/选择→替换→关闭全链路。
  - [ ] 50%/100%/200% 均可到最后一页；四档旋转无裁切；搜索跳转和状态栏页码一致。
  - [ ] 真实鼠标可选中并复制文字；搜索跨页有结果、可取消；纯扫描页提示准确但不启动 OCR。
  - [ ] production Chromium 门禁通过后，必须在打包 WKWebView 中完成至少 30 分钟代表性阅读，记录构建戳、打开/滚动/搜索/旋转/替换/重启恢复结果与截图。
  - [ ] 第一版 UI 中不存在可点击但无结果的入口；被冻结模块不在首屏 bundle 中 eager 执行。
  - [ ] 用户拿到明确的试用版本和反馈入口；任务关闭只代表“可开始使用”，不代表高级功能完成。
- **2026-09-03 重开验收增量**：
  - [x] 生产 Shell 只有文件、导航、阅读、搜索、设置五区；页面管理/批注/OCR/表单/导出/转换/更多工具在 Toolbar、Welcome 与原生菜单均不出现，不能用 disabled 代替隐藏。
  - [x] 删除显示百分比之外的固定缩放倍率；100% 对应 PDF.js scale=1，左右栏只压缩 Reader 可用宽度，不通过额外偏移或模式残留改变页面几何。
  - [x] 阅读、导航、搜索和设置由单一 reading shell 管理；搜索右栏可独立关闭，设置走 Portal，不继承或触发冻结 mode。
  - [x] 第一版 surface gate 默认严格执行，冻结入口或 eager 冻结依赖出现时直接失败，不再依赖人工设置环境变量才变红。
- **2026-09-04 修复证据**：单元/组件 141 文件、1603 用例通过；e2e 14 文件通过/3 文件按环境跳过（61 通过、5 跳过）；`verify:reader-e2e`、`verify:prod-render`、surface/连续阅读/混合几何与生命周期探针通过。新构建 `FaroPDF.app` 在 macOS WKWebView 实测 5 页 canvas、逐页文字层、`MUTUAL` 搜索 1 命中、左右栏同时挤压与关闭回收、设置四 section、页码跳转、缩放、双向旋转、四种阅读模式及关闭回 Welcome。打包最后仅因本机缺 `TAURI_SIGNING_PRIVATE_KEY` 无法生成 updater 签名，`.app` 与 DMG 已生成；这不影响本地 dogfood，但发布签名前仍不可作为正式发行包。
- **验证命令**：typecheck、严格 lint、全量 test、`test:e2e`、`verify:reader-e2e`、扩展后的 `verify:prod-render`、cargo check/test、Tauri build + WKWebView 实机 dogfood。
- **停止条件**：任何核心路径只在 jsdom/Chromium 通过、WKWebView 未验证时，保持 NOT_READY；不得用“模块此前已完成”豁免重新集成验证。
- **证据写回**：资产分类表、最终可见 surface、构建戳、fixture 矩阵、实机记录、已知限制和用户反馈入口。

### ISS-CORE-02　修复严格 lint 基线阻断　[P0][DONE 2026-09-05]

- **状态**：DONE（2026-09-05 集成 `8175daa`；只清理三份脚本的 8 个 ESLint error，不解冻 ISS-ENG-01）
- **目标**：消除当前 `pnpm run lint` 在三份 fixture/perf 脚本中的 8 个确定性错误，使严格 lint 再次成为可直接运行的机器门禁。
- **非目标**：不优化性能、不改 fixture 内容/尺寸、不重写采集流程、不处理 Rust warning 或 exhaustive-deps 存量。
- **依赖**：ISS-CORE-01 已 DELIVERED；与 CORE-03/04 文件所有权正交。
- **允许范围**：`scripts/fixtures-gen/gen-legal-corpus.mjs`、`scripts/perf/build-perf-fixtures.mjs`、`scripts/perf/collect-baseline.mjs`。
- **禁止范围**：`src/**`、`src-tauri/**`、`package.json`、锁文件、fixture 二进制、共享文档、其他脚本。
- **验收**：三文件定向 ESLint 零 error/zero warning；`pnpm run lint` 零 error；生成器/采集器的 CLI 语义与输出合同不变。
- **验证命令**：`pnpm exec eslint scripts/fixtures-gen/gen-legal-corpus.mjs scripts/perf/build-perf-fixtures.mjs scripts/perf/collect-baseline.mjs --config config/eslint.config.js --max-warnings=0`、`pnpm run lint`、三文件分别执行 `node --check`；本卡不运行会覆盖已入库 fixture 的生成命令。
- **停止条件**：若修 lint 必须改变 fixture 或性能指标语义，停止并写提案，不在本卡扩大范围。
- **证据写回**：错误规则/行位、修复方式、生成器输出摘要、完整 lint 退出码。
- **完成证据**：独立 Reviewer ACCEPT；三文件 `node --check`、定向 ESLint 与全量 `pnpm run lint` 均 exit 0，fixture/性能指标/CLI 语义未改。

### ISS-CORE-03　扩展真实 Tauri/WKWebView dogfood 自动取证　[P0][DONE 2026-09-05]

- **状态**：DONE（实现与错误分类合同完成；主体 `5bc2bf6` + reviewer 修复 `28844a9` / `9377054` 已集成；自动化不能替代用户材料试用）
- **目标**：让 `etv-faropdf` 不只证明空壳启动，而能对受控 PDF 执行打开、canvas/文字层、搜索、栏位挤压和恢复等代表性交互，并输出结构化报告/截图。
- **非目标**：不修改产品 UI/Reader 行为、不绕过 macOS WKWebView inspector 限制、不把 Chromium 结果冒充 Tauri。
- **依赖**：ISS-CORE-01 已 DELIVERED；读取受控 fixture，文件所有权与 CORE-02/04 正交。
- **允许范围**：`scripts/etv-faropdf.mjs`、新建 `scripts/etv/**` 下纯辅助/测试模块。
- **禁止范围**：`src/**`、`src-tauri/**`、`package.json`、锁文件、fixture 内容、共享文档、其他验证脚本。
- **验收**：受控 fixture 可经真实 WKWebView 输入链打开；断言 canvas 非空、文字层结束 `unknown`、搜索有结果、左右栏改变中央 Reader bbox 且关闭后回收；失败报告明确区分 inspector 不可达与产品断言失败；辅助逻辑有无外部依赖的 Node 自测。
- **验证命令**：`node --check scripts/etv-faropdf.mjs`、`node --test scripts/etv/*.test.mjs`、`pnpm exec eslint scripts/etv-faropdf.mjs scripts/etv --config config/eslint.config.js --max-warnings=0`；若本机 inspector 可达，再跑 `pnpm run etv:run`。
- **停止条件**：若必须改产品代码或放宽 CSP 才能注入 fixture，停止并保留 NOT_VERIFIED；禁止为自动化修改安全边界。
- **证据写回**：真实/模拟层分别记录，含 target URL、fixture、断言、截图/报告路径和 inspector 限制。
- **完成证据**：`node --check`、ETV Node 测试 60/60、严格 ESLint 全绿；本机 9222 仅有无关网页 target 时正确 exit 2、报告 `inspector-unreachable` 且 8 场景均 skipped，没有误连错误页面。受 DEC-196 的 wry inspector 限制，真实 FaroPDF WKWebView target 仍未暴露，因此 8 场景在真实 Tauri 上标 `NOT_VERIFIED`，不把 Chromium 结果冒充真机结果。

### ISS-CORE-04　建立无 updater 私钥的本地体验包构建入口　[P0][DONE 2026-09-05]

- **状态**：DONE（集成 `2c94f2c`、`7043a4f`、`1bdd7bd`、`cf6f4de`；不改变正式 release 签名）
- **目标**：提供一个确定性的本地 dogfood 构建脚本，仅为本机体验构建关闭 updater artifact 生成，使没有 `TAURI_SIGNING_PRIVATE_KEY` 时仍能以退出码 0 得到新的 `.app`，并校验产物与构建戳。
- **非目标**：不修改正式 `tauri.conf.json` 的 updater/release 语义、不生成或读取私钥、不发布、不覆盖现有 release workflow。
- **依赖**：ISS-CORE-01 已 DELIVERED；文件所有权与 CORE-02/03 正交。
- **允许范围**：新建 `scripts/build-dogfood-app.mjs`、新建 `scripts/build-dogfood-app.test.mjs`。
- **禁止范围**：`src/**`、`src-tauri/**`、`package.json`、`pnpm-lock.yaml`、`.github/**`、共享文档、签名密钥与 release 配置。
- **验收**：脚本以 Tauri CLI 临时 config overlay 关闭 `createUpdaterArtifacts`，不改工作树配置；支持 dry-run/self-test；真实运行后 `.app` 存在、mtime/构建戳属于本次构建，退出码 0；子进程/PID 由脚本拥有并有界清理。
- **验证命令**：`node --test scripts/build-dogfood-app.test.mjs`、`pnpm exec eslint scripts/build-dogfood-app.mjs scripts/build-dogfood-app.test.mjs --config config/eslint.config.js --max-warnings=0`、`node scripts/build-dogfood-app.mjs --dry-run`、资源允许时 `node scripts/build-dogfood-app.mjs`。
- **停止条件**：Tauri CLI 若无法用临时 overlay 保持正式配置不变，停止并写提案；不得编辑 release 配置或伪造签名成功。
- **证据写回**：实际命令、overlay、产物绝对路径、mtime/构建戳、退出码、签名/发布未执行说明。
- **完成证据**：Node 测试 25/25、严格 ESLint、dry-run JSON 全绿；PM 实跑 `node scripts/build-dogfood-app.mjs --json` exit 0，生成新 `FaroPDF.app`（可执行文件 15,798,864 bytes），`fresh=true`、`freshUpdaterArtifacts=[]`、`tauriConfUnchanged=true`。目录内旧 `FaroPDF.app.tar.gz` 前后 mtime 未变，只作为历史事实披露，不再误报为本次产物；独立 Reviewer ACCEPT。

### ISS-CORE-05　隔离 Node 原生脚本测试与 Vitest 收集边界　[P0][DONE 2026-09-05]

- **状态**：DONE（2026-09-05 集成 `41c9e74`；Vitest 不再误收集 `scripts/**/*.test.mjs`，总测试入口显式执行 Node runner）
- **目标**：让 Vitest 只收集其负责的前端/集成测试，并让全量测试命令显式运行 `scripts/**` 下的 Node 原生测试，避免“排除后漏跑”或双重收集。
- **非目标**：不改 ETV 断言语义、不改产品代码、不把 Node 测试迁写为 Vitest、不恢复任何冻结 surface。
- **依赖**：ISS-CORE-03 的 Node 原生测试已集成；同时预留 ISS-CORE-04 根级 `scripts/build-dogfood-app.test.mjs` 进入同一 Node 测试入口。
- **允许范围**：`config/vitest.config.ts`、`package.json`；如确有必要，仅可新增一个测试发现边界的轻量验证文件。
- **禁止范围**：`src/**`、`src-tauri/**`、锁文件、ETV/构建脚本实现、fixture、冻结功能、其他共享文档。
- **验收**：`pnpm test` 退出码 0；Vitest 不再收集 `scripts/**/*.test.mjs`；Node 原生入口实际运行并通过 ETV 60 条及 dogfood 构建脚本测试（集成后）；lint/typecheck 不回归。
- **验证命令**：`pnpm test`、`node --test scripts/etv/*.test.mjs`；CORE-04 集成后追加 `node --test scripts/build-dogfood-app.test.mjs scripts/etv/*.test.mjs`，并确认 package script 覆盖二者。
- **停止条件**：若需改变现有测试语义或安装依赖，停止并写提案；不得用静默跳过 Node 测试换取全量命令转绿。
- **证据写回**：记录 Vitest 收集根因、显式 Node test 入口、前端与 Node 各自用例数、全量命令退出码。
- **完成证据**：独立 Reviewer ACCEPT；`pnpm test` exit 0，依次真实运行 unit 141 文件 / 1603 用例、Node 脚本 85/85（dogfood 25 + ETV 60）、e2e 61 通过 / 5 环境跳过，没有通过排除制造假绿。

### ISS-CORE-06　修复 20 页全链矩阵回首页后的文字拖选失败　[P0][DONE 2026-09-05]

- **状态**：DONE（2026-09-05 集成 `e20797e`；根因是测试 helper 的恒假等待条件与滚动前陈旧坐标，不是 Reader 产品缺陷）
- **目标**：查清 continuous-20p 从末页/中页/搜索返回第 1 页后，真实鼠标拖选为空的原因；若为测试坐标陈旧或等待条件错误，修正 helper 并保留真实拖选强断言；若为产品文字层/滚动同步回归，提交最小产品修复。
- **非目标**：不删除或软化非空选区断言、不改 fixture、不跳过矩阵、不扩大到高级批注/编辑能力。
- **依赖**：ISS-CORE-01 ReadingShell 与文字层合同；可与 CORE-04/05 正交诊断，但若触及 Reader 产品源码须单 owner。
- **允许范围**：优先仅 `tests/e2e/full-chain-matrix.test.ts`；只有证据证明产品缺陷时，停止并由 PM 重新授予精确 `src/**` 范围。
- **禁止范围**：fixture、锁文件、Tauri 后端、冻结 surface、无证据的等待时间放大或 `test.skip`。
- **验收**：matrix 2 连续运行至少 3 次均通过；`pnpm run test:e2e` 全量通过；选区来自真实 Playwright mouse drag，非直接调用 Selection API 伪造。
- **验证命令**：`pnpm exec vitest run --config config/vitest.config.ts tests/e2e/full-chain-matrix.test.ts -t 'matrix 2' --maxWorkers=1 --no-file-parallelism`（连续 3 次）、`pnpm run test:e2e`。
- **停止条件**：若必须修改产品代码，先输出 DOM/bbox/scroll/selection 证据并回 PM 扩权；不得越过 scope guard。
- **证据写回**：失败与修复前后的目标 span bbox、滚动位置、拖动坐标、选区文本长度、隔离/全量命令退出码。
- **完成证据**：修前取证中 20 轮 `allIn` 始终 false，而两个目标均已在视口；一次第二目标中心从 x=669.0 漂到 x=384.7、`scrollTop` 71→0，旧 helper 仍用旧坐标。修复后只等待两个目标 bbox 连续收敛、拖前重算并清空旧选区，再由 `page.mouse` 真实拖动；正确过滤的 matrix 2 连续三遍均 1/1 通过，`pnpm run test:e2e` 61 通过 / 5 跳过。

### ISS-CORE-07　单文档阅读版审计与纠偏　[P0]

- **状态**：REVIEW（2026-12-29，Codex 单一负责人，分支 `fix/reader/core-audit`。候选已提交并按 CORE-08 采用，保留独立树待试读）
- **目标**：核实当前可用版本、阅读和检索链路，优先复现并修复影响日用的正确性与无效工作问题。
- **依赖**：沿 CORE-01 试用线 `5d924364198d4b35ca96b68ff75f6ae017328157`，保留原目录未提交现场。与主干及远端的差异分别核对。
- **现场核对**：审计时该基线比本地 main 领先 14 个提交，比已核远端 main 领先 107 个提交。原目录有 39 个桌面端源码及配置文件处于未暂存删除状态，一份历史统计样本已改，pnpm 虚拟仓库缺失。保留现场，使用独立工作树内的跟踪版本和冻结锁文件验证。
- **非目标 / 禁止范围**：不恢复冻结功能，不开展第二阶段性能工程，不改发行配置、依赖、原始材料或其他工作树，不代替用户验收 CORE-01。
- **允许范围**：现有单文档入口、阅读与搜索控制器、对应组件、状态与测试，以及直接相关的任务、决策、架构和变更记录。
- **行为验收**：先在受控 PDF 上复现，再回归打开、阅读、检索、替换及关闭。检查实际结果与资源调用，运行构建、类型、严格 lint、全量测试、真实 Worker 和生产渲染门禁。
- **停止条件 / 证据载体**：范围外问题只登记。分层实测与未验项写回本卡，缺本轮打包 WKWebView 证据时保留待验证状态。
- **处置范围**：沿用 PDF.js 安全工厂、逐页几何与受控 PDF。修复打开、搜索和结果定位。高级工具、CI 改造与大卷宗性能工程仍冻结。后续工程风险见 ISS-ENG-01。
- **缘由与证据**：旧版在 `scan-then-text.pdf` 中查 `lazy dog`，计数 1、结果行 0，清空后失去响应，文件读取 2 次。修正续批和失败页处理，混合提示与结果并列。原生路径读盘与解析按请求归属交付，过期成功与报错均丢弃。释放异常不再向界面抛出原始路径。见 DEC-208。
- **定位**：旧版 1280×820 下输入框仅 32px，300 页判决书末页页眉高亮上沿为 39px，阅读区始于 40px。右栏当前行在悬停时被白底覆盖。回归覆盖窄窗、远页异步挂载、重选同一项和鼠标停留时的实际选中色。
- **检索核验**：1,000 页合成文本，每页一个命中，每批 8 页。修前后均 125 批、1,000 次源页读取、1,000 个命中。逐页转小写匹配从 63,000 页次减至 1,000 页次，不能换算成同等耗时降幅。另用固定种子 20261229 组合换词、暂停与失败重试 300 轮，逐项比对 16,251 页、8,231 个命中位置。暂停后读完的成功页可复用，失败页可以重试，旧请求不发布结果。
- **回归环境**：首轮 63 条端到端用例通过，4 组在关闭浏览器时超时并遗留一项本轮预览服务，已核实归属并回收。10 个测试文件改为同时关闭浏览器与预览进程组并等待二者退出。只调整清理钩子的时限。20 次替换的 10 份样本改存 `.playwright-mcp/`，均为 117 个 DOM 节点、1 张 PDF 页和 2 个画布，已跟踪的历史记录无变化。
- **行为验收证据**：在独立树的生产预览中，扫描与文字混排示例可同时显示扫描提示、1 个命中和 1 行结果，清空后可继续输入。960～1920px 五档窗口上工具栏高 40px，搜索框宽 141～247px。300 页判决书末页、100 页混合卷第 50 个命中（第 80 页）、40 页证据目录末页，滚动停稳后高亮上沿均为 56px。60 页纯扫描卷提示文字层缺失，0 个命中。
- **生命周期验证**：用隔离的 Chromium 和弱引用追踪浏览器文件缓存，6 次打开与替换后各只保留当前一份。输入错误密码后再输入正确密码，浏览器仍只读取一次测试文件。关闭、取消密码和损坏文件报错后，垃圾回收不再保留对应缓存。此项只检查被追踪的源字节，不推断进程总内存。
- **桌面证据**：前端构建时间 `2026-12-29T06:08:40.843Z`，入口 `index-CmLyre7L.js`。隐藏 Tauri 测试宿主通过定制协议加载相同产物，在系统 WKWebView、DPR 2 下通过 8 组操作，含原生拖入事件、换卷、密码、损坏恢复、关闭和第 300 页可见性。8 次检查均隐藏且未获焦点。测试宿主为不可见窗口补发 28 帧，正式代码没有此改动。
- **交付物**：独立树中的候选改动及配套回归、同基线补丁和本机 Apple 芯片体验包。运行 `node scripts/build-dogfood-app.mjs --timeout-minutes 70 --json` 退出 0，产物为 `src-tauri/target/release/bundle/macos/FaroPDF.app`。正式配置未变，未生成更新包。仅对交付副本使用临时签名，压缩、解压后通过 `codesign --verify --deep --strict`。未使用开发者证书或公证。
- **编译和结构验证**：类型检查、零警告 ESLint、生产构建、Cargo 检查与 109 条 Rust 测试通过。193 个非测试 TypeScript 源文件共 288 条本地静态运行时依赖，未发现循环。保留原有 Rust 26 条警告和 Vite 大块提示。4 项脚本 `verify:reader-e2e`、`verify:prod-render`、`verify:continuous-scroll`、`verify:frozen-surface` 均退出 0，最后一项另有模块归属误判，见 ISS-ENG-01。
- **执行证据**：最终 `FAROPDF_CHAR_PROBES=1 pnpm test` 通过 1,622 条单元及组件测试、85 条脚本测试、69 条端到端测试，无跳过。测试前后 29 个构建资源的 SHA-256 不变，未发现本轮预览进程残留。jsdom 有未实现 canvas 的提示，像素、选区和滚动另由真实浏览器核验。完整补丁在隔离目录正向应用后 36 个文件逐字节匹配，反向应用恢复原基线。
- **文档核对**：缺少项目历史 `faropdf.local.yaml`，默认 doc-curator 未通过配置检查。用独立临时配置核任务卡、决策编号、归档和链接，0 项硬错误、5 项缺历史行数基准的提示。生产工程审计缺项目配置与 CI 检查约定，本地验证不代替远端验收。
- **NOT_VERIFIED**：正式应用可见窗口、原生系统面板、实际 Finder 拖放、用户材料持续试读与远端 CI。遵守后台测试限制，未启动正式应用，未使用客户文件，未推送。CORE-01 仍待用户试用。

### ISS-CORE-08　恢复本机项目、采用阅读优化并回看交互差距　[P0]

- **状态**：REVIEW（2026-12-29，Codex 为单一集成者，复用 `fix/reader/core-audit` 独立树，验收前保留）
- **来源**：用户反馈原目录出现 39 个删除项，要求查清缺失、保留现场，并复盘历次界面工作。
- **目标**：恢复原目录并采用 CORE-07，对照本地参考和开发记录，区分交互问题与底层能力限制。
- **输入与依赖**：原目录 `core-reading-baseline-20260905` 与候选基线均为 `5d924364198d4b35ca96b68ff75f6ae017328157`。两份仓外快照已复验，原树 40 项、候选 36 项，无跳过。保留原 index、历史样本及忽略文件。
- **允许范围**：按清单恢复缺失的桌面源码及可再生依赖，按候选差异串行采用原阅读优化及直接相关记录。回看以历史代码、设计材料和后台实测为依据。
- **非目标及停止条件**：不切换主目录分支，不覆盖并发改动，不推送或发布，不解冻多文档与高级工具。目标路径、原 HEAD 或 index 漂移时停止本次采用并重新核对。
- **行为验收**：核 39 个 blob、原有修改与依赖入口；比对候选全量路径、构建与真实阅读证据；区分已证事实、历史解释及尚待确认的设计取舍。
- **交付物**：本机恢复的桌面与依赖目录、独立分支上的审计修复、原目录工作文件、可复查差异和仓外阅读对照稿。
- **采用记录**：Codex 从独立树 `fix/reader/core-audit` 的 `38a55b40b44127985fae30f7f17630ad82501c86` 按 36 项清单采用。原目录仍在原分支与原 HEAD，暂存区字节不变，历史样本保留。独立树已跟踪新增的测试辅助文件。原目录全部 36 项与提交相同，29 项打包文件校验通过。
- **阅读对照**：同一受控文件、同一视口对照默认排版、当前可选的深色单页与历史参考。仅在离线测试页面试验一个检索输入、文件身份和按钮分组，检查命中、回读、关闭以及收栏后的实际可读宽度。试验不进入产品，不以此确定新默认值。
- **缺失取证**：原目录无稀疏检出，39 项均为未暂存删除。9 月 21 日的回执可访问该目录内打包产物。11 月 17 日 13:47 至 12 月 29 日恢复前，158 份完整目录清单均无该目录。11 月 23 日的清理回执仅涉及本项目依赖缓存，时间晚于首次确认缺失。未找到能证明桌面文件删除人、命令或精确时刻的记录。
- **恢复复核**：39 项均与原提交、原索引及三份副本一致。原有生成目录已保全，按冻结锁文件补回 pnpm 虚拟仓库后，27 个直接链接和 633 个内部链接均可解析，离线 Cargo 元数据可读。历史样本保持原字节。
- **界面与路径**：参考 DEC-173、DEC-186、DEC-187、DEC-203、DEC-206。参考窗口和浏览器内容区均取 1280 × 832，不直接比较原生标题栏。双栏分区 272 / 768 / 240 与参考相差最多 1 个逻辑像素。首页默认只见 87.7% 页高，现有单页 85% 可见整页。窄窗适宽时手动收起左栏，纸宽从 376 变为 648。离线单输入试验保留两处命中、关闭后页码和回跳。临时视觉方案未采用，下一步应从生产 ReadingShell 验证完整阅读流程。
- **验收证据**：构建时间 `2026-12-29T08:42:46.008Z`，入口 `index-BXCa7c2j.js`。Chromium 打开 8 页中文复盘，8 项大纲可见，点第 5 项跳转再检索第 7 页，1 个命中、1 个选中结果，跨 3 个文本片段的 4 个字逐字落入可见高亮。单一命中可产生多个高亮矩形。用同一组前端文件在隐藏的系统 WKWebView 测试宿主通过 14 项操作。原生读取接口的观察见 ISS-PERF-01。
- **验证边界**：测试宿主启用隔离设置、原生事件与自定义协议，禁止显示和激活。13 次检查均隐藏且未得焦点，为隐藏页面补发 57 帧。正式应用可见窗口、系统面板、实际 Finder 拖放、30 分钟业务试读和远端 CI 均为 NOT_VERIFIED。系统中旧应用未动，新旧均标记 0.2.0。
- **回归证据**：类型检查、严格 ESLint、构建及真实 Worker、生产渲染、连续滚动、冻结入口四项门禁通过。前端单测 1,634 条、脚本 85 条、端到端 72 条全部通过，未改动的 Rust 代码已通过 109 条测试。保留 Rust 既有警告和前端体积提示。文档临时配置复查无硬错误，5 条提示缺少历史行数基准。
- **本机交付**：增量涉及 20 项，连同首轮共 45 个路径。完整候选提交、采用路径和原索引复核以仓外采用回执为准。arm64 体验包解压后本机临时签名验证通过，未公证。内嵌 29 项资源中 28 项解压后逐字节相同，入口 HTML 重新序列化后 DOM 和资源引用一致。

### ISS-CORE-09　适合宽度时的缩放读数与按键　[P0]

- **状态**：REVIEW（2026-12-29，Codex 已在独立树完成针对性实测，整体验收及未覆盖范围见 CORE-08）
- **来源**：CORE-08 读回本机预览的 29 个构建文件，在 960 × 640 的双栏阅读中，纸张宽度从 595 降至 376，工具栏与状态栏仍显示 100%。对应 DESIGN §Reader 的实际倍率约束。
- **目标**：工具栏、状态栏和手动缩放均反映纸张实际尺寸。
- **输入与依赖**：单文档入口及菜单事件、五页文字样张和混合尺寸测试文件。
- **允许范围和交付物**：阅读状态、控制器、画布和倍率显示修复，附组件与混合页端到端回归。
- **非目标与停止条件**：不改默认模式、原生接口或原 PDF。若需要新增自动阅读模式或更改会话格式，停止并重新评估。
- **行为验收**：先用真实 PDF 量出变化。适宽时显示正确模式或有效倍率，按加减能看见对应方向的变化；普通缩放、侧栏开合、搜索和重新打开不回归。保留自动化断言及产物验证。
- **复现与关联入口**：适宽 376 px 时点放大后显示从 100% 到 110%，页面及画布仍为 376 / 752 px；宽窗 1208 px 时缩小也未改变纸张。同步核查原生菜单已有的放大、缩小、实际大小、适合页面命令是否走通同一缩放链。若整页命令仅改变模式，按当前页旋转后的尺寸与可用空间修正该命令。
- **首轮回归**：菜单命令只切换到单页，未拟合整页。补测量后首轮混合尺寸用例仍失败。透明占位在画布下方占 77 px，产生 41 px 额外滚动，纸张上缘位于 16 而阅读区从 40 开始。仅清除占位对布局的影响后上缘回到 57。同步检查单页是否按本页居中、适宽点击空白是否意外翻页、页内重试是否可见且不触发翻页。
- **验证结果**：Chromium 在 960 × 640、DPR 2 下双栏适宽 63% / 376 px，放大后 73% / 436 px，缩小 53% / 317 px。实际大小 100% / 595 px。单页整页命令使竖页、横页和检索跳入的第二页完全可见。WKWebView 中从 Rust 发送原生命令事件，双栏适宽 696 px，放大 756 px，缩小 637 px。整页纵横向均完整。细节见 DEC-209。

### ISS-CORE-10　默认缩放输入与实际阅读不一致　[P0]

- **状态**：REVIEW（2026-12-29，Codex 已在独立树完成针对性实测，整体验收及未覆盖范围见 CORE-08）
- **来源**：CORE-08 的离线对照中误将 85% 填成倍率 85。设置面板把越界值先交给当前会话，服务之后拒绝保存。再开 5 页样张，纸张宽 2380 px（400%），工具栏和状态栏却显示 8500%。清空数字框也会把 0 交给会话。最近文件和设置共用整份写入路径。
- **目标**：越界输入不得影响当前会话、最近文件或后续合法设置。
- **输入与依赖**：倍率设置、浏览器存储及隔离的桌面设置后端。
- **允许范围和交付物**：阅读设置输入和读回修复，保留写入校验，补组件和重载回归。
- **非目标与停止条件**：不改倍率单位、全局布局或存储格式。合法旧值若被重写则停止采用。
- **行为验收**：输入越界、清空、逐字符小数、切换分类和关窗，检查有效设置、最近文件、重载及画布倍率。历史异常值只在读回时回退，直接传入的非法更新仍须拒绝。
- **验证结果**：浏览器实际输入 85 后，移除最近记录看似成功，重载后原条目回来。消费同一 0.85 设置和虚构记录，修正后纸宽 506，重载后记录为 0，两次写入错误归零。新增检查在原实现上有 8 条失败，修正后 3 个设置测试文件共 31 条通过。
- **桌面复核**：首次把同内容文件改名当作新文件，因相同指纹恢复旧 80% 横页而未命中预期。再次用两份文件分别验证，原文件改名可恢复先前视图，另一份新文档按 85% 打开，纸宽 506 px。移除最近记录后从隔离的 Rust 设置文件读回 5 条变 4 条，默认倍率仍为 0.85。

### ISS-CORE-11　加载期间换卷后继续取消　[P0]

- **状态**：REVIEW（2026-12-29，Codex 已在独立树完成针对性实测，整体验收及未覆盖范围见 CORE-08）
- **来源**：全量回归中首次打开 1200 页测试文件的取消场景出现一次失败。检查相邻的换卷入口，发现加载页在替换时设置本地 busy，未见随新请求释放的逻辑。两者分开复查。
- **目标**：换卷后仍能取消最新请求，取消后旧文件不能抢回阅读区。
- **输入与依赖**：两次可控的真实文件读取和 1200 页 PDF.js 解析过程。
- **允许范围和交付物**：现有单文档加载页的按钮可用性修复、换卷及取消回归。
- **非目标与停止条件**：不改变文件读取协议。无法复现真实加载状态或发现迟到结果重开时停止采用。
- **行为验收**：用可控读盘时序核对换卷后按钮可用、取消返回欢迎页和两次旧请求迟到不会重新打开。另核大文件正常解析中的取消与替换。
- **复现与区分**：真实浏览器读取第二个文件时取消按钮可见但被禁用。删除加载页本地 busy 状态后，按钮仍可操作，取消后按相反顺序交回两次读取结果，均不会重新打开。此前 1200 页测试在多次跨进程读取四个控件后等不到取消按钮，30 秒超时。改为在实际解析帧检查按钮尺寸和点位、文件名、阶段、替换及欢迎页互斥并点击。换卷用例另用 Playwright 指针点击。
- **验证结果**：最终前端隐藏 WKWebView 验证换卷取消及迟到结果处理。离线 Chromium 对 1200 页受控文件在解析阶段连续 6 次取消后均返回欢迎页。随后完整打开同一文件，读到 1200 页与首页文字，替换为 5 页样张并关闭。

### ISS-CORE-12　通用阅读版的工具栏、检索和回读　[P0]

- **状态**：REVIEW（2026-12-29，Codex 单一负责人，沿用独立工作树 `fix/reader/core-audit`）
- **来源**：用户确认沿上轮复盘推进，先完成可日用的通用阅读体验，再加入自有工作流。
- **目标**：用户能识别当前文档，看到合适的首屏，快速检索、定位、缩放与回读。窄窗、深浅主题、键盘和原生菜单均要可用。
- **输入与依赖**：CORE-08 至 11 的本机采用回执，基线 `5238590d2a0d7ed0066905050adc7b1fc6fc2f2e`。上一轮实测双栏和单输入试验用作对照，历史参考仅本地读取。
- **旧资产判定**：KEEP 逐页几何、会话、检索内核（CORE-07、09 的真实 Worker 与缩放实测）。ADAPT `ReadingShell`、`Toolbar`、`ReaderNavigationPanel` 和 `SearchResultsPanel`（CORE-08 中两处输入、文件名在底部、适宽后可用宽度变化）。FROZEN 旧工作台、多文档和写入工具。
- **允许范围**：应用及阅读组件、导航与搜索状态、设置、命令与样式，必要的本地菜单、测试与项目现有文档。交付独立候选、可运行体验包及本地采用回执。
- **非目标与停止条件**：不复制第三方图标和品牌，不打入参考截图，不写入原 PDF，不发布。不覆盖并发编辑，原目录索引或目标漂移时暂停采用并核对。
- **行为验收**：生产构建在标准、紧凑和高分辨率窗口实测完整阅读流程。核对文档替换、搜索唯一输入、侧栏复位、回读位置与缩放、首屏纸张、混合旋转、文字层、真实命中与无命中。记录 Chromium 和系统 WKWebView 各自的证据及未验证边界。

- **回归补项**：复核发现桌面探针仍依赖旧工具栏命中数，且两处渲染检查会接受纯白页或误取缩略图。同步修正 `scripts/etv*`、`verify-prod-render` 及对应测试，要求正文可见墨迹、单个检索框和右栏命中数。
- **交付物**：`ReadingShell`、`Toolbar`、导航与搜索侧栏，以及同一生产入口的实测脚本。
- **验证结果**：候选 19a，前端构建戳 `2026-12-29T13:31:56.045Z`。`typecheck`、零告警 lint、build、真实 Worker、生产渲染、连续滚动和冻结入口四项验证通过。启用 `FAROPDF_CHAR_PROBES=1` 全量复跑通过 1,647 项单元、87 项脚本和 81 项端到端测试。原生源码摘要不变，离线 `cargo check` 通过，库编译仍有 26 条既有告警。`cargo test` 通过 109 项。
- **行为证据**　Chromium 实测打开、换卷、缩放、单框查找、无命中、双栏和回读。隐藏 Tauri WKWebView 同构建通过 23 组检查，另测高倍率落点。日志为独立树 `tmp/audit/19a-{gates,full-bounded,wk-core-repeat,wk-points}.log` 与 `18d-rust.log`。系统文件面板、Finder 实拖、前台原生菜单和焦点、实际业务 PDF 持续试读、远程 CI 均为 `NOT_VERIFIED`。用户试读仍归 CORE-01。

### ISS-CORE-13　统一文件选择与最近阅读　[P0]

- **状态**：REVIEW（2026-12-29，Codex，和 CORE-12 在同一独立树串行工作）
- **来源与目标**：回看 `App` 和 `openDocumentCoordinator` 发现桌面菜单有路径，欢迎页和工具栏只传浏览器 File，不能从最近记录重新打开。在桌面统一使用原生选择器并给出真实最近位置。空态移除虚假页码。
- **旧资产与范围**：KEEP 已验证的原生读取和协调器打开路径。ADAPT 欢迎页、工具栏、加载与失败页、快捷键、设置说明与测试。浏览器保留原有输入和拖放。
- **行为验收**：用隔离选取回执覆盖选定、取消、错误、重复按键、旧选择迟到和重开。实测恢复页码和移除记录，不打开可见系统面板。
- **停止条件**：不扩大原生权限、不探测最近文件内容、不通过调试日志记录路径。真实系统面板单列验证。
- **交付物**：`openDocumentCoordinator` 的桌面选择入口、欢迎页和最近阅读操作。
- **验证结果**：协调器测试和生产界面模拟原生选取回执，覆盖取消、错误、重复触发、旧回执迟到和新文档替换。核对最近记录与恢复页码。系统对话框未弹出。

### ISS-CORE-14　书签与页内导航　[P1]

- **状态**：REVIEW（2026-12-29，Codex，依赖 CORE-12 生产导航入口）
- **目标与来源**：对齐参考左侧导航，提供可重开的本机书签和文档内部页间链接。分开呈现个人书签与内置大纲。
- **旧资产与范围**：ADAPT `src/modules/bookmarks/` 现有按页存储和 `pdfReaderService` 的内部目标解析。沿用单一页码与回读历史，调整阅读区、导航、键盘及测试。
- **行为验收**：添加、去重、移除、重开和换文档隔离，跨页跳转及回读，缩放和旋转后落点可用。核原 PDF 字节不变。
- **兼容性复核**：冻结的 AppShell 自带书签面板。全量测试发现工具栏额外渲染一个同名禁用按钮，两项旧用例失败。工具栏仅在宿主提供书签状态时呈现本机书签动作，保留原面板和验收断言。
- **非目标与停止条件**：不写入 PDF，不开放外部 URL、附件、脚本或文件动作。没有稳定身份时不持久化。未通过真实交互的能力不进入生产。
- **交付物**：书签导航、内部链接覆盖层与受控的三页交互样本。
- **验证结果**：`first-version-surface` 使用合成 PDF 逐项验证大纲、书签切换、重开、跨文档隔离、旋转后的内部链接和返回。外链不生成跳转按钮，原件内容不变。旧工作台的书签回归同步通过。

### ISS-CORE-15　快速检索和阅读边界　[P0]

- **状态**：REVIEW（2026-12-29，Codex，CORE-12 的实测修正）
- **来源**：隐藏 WKWebView 复搜时两次回车仍在第一项，延迟输入后可到第二项。末页读完还存在独立的“当前渲染”调试卡，浏览器存储 getter 抛错也可能阻断主页。
- **范围与旧资产**：KEEP 搜索会话与真实页面节点。ADAPT 搜索状态和快捷键、阅读区及相关验证、设置存储兜底。只处理本轮发现的可复现边界。
- **验收**：缓存命中后立刻选择结果不被先前读取覆盖，重新测试连续回车。以实际页面与 canvas 验证页尾，不保留额外的调试页。限制本地存储时应用仍能打开和阅读。
- **扩展复现**：1280×832 的 5 页样张切到 25% 后，首尾跳转分别回摆到 2 和 4，末页额外出现 120px 的调试卡。300 页受控样张搜索 PAGE 出现 300 行结果、4,293 个页面节点。按真实首尾高度留出滚动空间，限制当前渲染结果行数并验证所有结果可达。
- **交付物**：检索时序修正、结果列表虚拟化、首尾页居中和受限存储回退。
- **验证结果**：复搜后立即回车可连续选中不同结果。25% 下首页、末页保持正确。300 页搜索仍有 300 个命中，实测首屏只挂载 10 行，整页 DOM 从 4,293 降到 790 个节点，首尾命中均可到达。受限存储环境能打开、检索和阅读。

### ISS-CORE-16　单文档阅读设置　[P1]

- **状态**：REVIEW（2026-12-29，Codex）
- **来源**：生产设置仍显示保存策略、保存目录、作者、默认查看器、外部打开方式等未生效选项。页码指示符变更未传到阅读器。最近文件列表只能查看，旧记录不在欢迎页前四条时无法直接重开。
- **旧资产与范围**：KEEP 原有设置数据与冻结组件。ADAPT 生产设置的显示范围、页码显示、最近文件操作和焦点管理。不上新权限、不更改系统默认应用。
- **验收**：生产入口只显示生效的阅读设置。检验页码、最近文件选择与移除，关闭设置返回之前面板。隐藏设置只保留旧值，不静默重置。
- **界面复核**：欢迎页仍显示灰色翻页、100% 和检索框，容易让人把默认占位当作已保存的倍率。无文档时只展示打开和设置动作，有文档时恢复五区。在明暗主题上按可见控件验收。
- **交付物**：单文档设置面板、有效快捷键说明和最近记录管理。
- **验证结果**：生产界面实测设置键盘操作、面板恢复、页码样式和最近记录上限。780 × 600 下首页四条最近记录完整显示。空态只显示有效操作。

### ISS-CORE-17　核对高倍率下的阅读落点　[P1]

- **状态**：REVIEW（2026-12-29，Codex，接续 CORE-12）
- **来源**：阅读会话只持久化页码、倍率、模式和旋转。高倍下同一页可能相隔多个视口。用可量化的纸面位置检查搜索后返回以及重开是否真正读到原段。
- **范围与旧资产**：KEEP 已有页面布局、缩放、旋转、会话和指纹身份。ADAPT 连续阅读定位、页面历史、设置与测试，只修已复现的偏差。不保存正文、选区、检索词或原始文件路径。
- **验收**：在相同视口下检验放大后离开页中心的位置、跳页与回读、关闭重开、旧格式回退、禁止恢复、文档切换隔离、侧栏宽度变化。兼顾首尾页、单页与混合尺寸。不得破坏真实命中定位。
- **交付物**：`readingPositions` 与 `usePagePosition`，记录页内位置并处理旧会话。
- **验证结果**：原 300% 下离开及重开偏移达数百像素。按归一化纸面坐标记录后，隐藏 WKWebView 验证 9 个落点，单轴最大偏差 1.40 CSS px。另测旋转、单页、混合尺寸、侧栏切换及旧记录回退。

### ISS-CORE-18　Suit Agent 同系的蓝色点阵阅读界面　[P0]

- **状态**：REVIEW（2026-12-29，Codex 单一负责人，接续 CORE-12 至 17）
- **用户指令**：阅读器沿用 Suit Agent 的像素点阵风格。阅读工作流继续围绕通用阅读体验打磨，界面身份按用户本次偏好调整。以本机现用「蓝色点阵」为视觉参考。
- **范围与旧资产**：KEEP 阅读、选择、检索与回读行为和布局预算。ADAPT 欢迎页、工具栏、侧栏、状态栏、设置和反馈。自行绘制图形与点阵图标，不引入其他产品的代码、图片或许可依赖。不绘制在正文纸面和文字层上。
- **验收**：核对浅色、深色、紧凑窗口与高分辨率下的打开、最近记录、缩略图、书签、双栏检索、设置和焦点。实测可读性、命中区域和真实文档像素不受装饰影响，继续验证长卷回读和导出候选构建。

- **测试边界**：全量 Vitest 会递归收集受忽略的 `.playwright-mcp/` 预览副本，重复运行旧版本。对齐 ESLint 的临时目录排除项，并逐一比对仓内真实测试文件的收集清单。
- **交付物**：`MatrixBook`、`MatrixIcons`、明暗主题、按键反馈与点阵视觉回归。
- **验证结果**：按 DEC-210 自绘点阵图标和翻页图。生产界面 25 个场景无异常，覆盖日夜、窄窗、侧栏、检索、焦点、减少动态与高分屏。相同倍率与 DPR 2 下，样张第一页的 PDF 画布像素摘要与换肤前一致。本机 `点阵阅读版/界面/19a-visual.json` 和同期截图保留供对照，不随仓库分发。
- **回归说明**　首次全量测试收集到 7 个历史预览副本，结果废弃。排除临时目录后，仓内 160 个 Vitest 文件与收集清单相符，全部执行，另有 8 个脚本测试文件。

### ISS-CORE-19　中文阅读的本地字符映射　[P0]

- **状态**：REVIEW（2026-12-29，Codex，同一独立树）
- **来源与目标**：点阵版 18d 实测三页中英混排样张。Poppler 能提取正确中文，PDF.js 只读到英文页脚并报告缺少 `cMapUrl`。状态栏仍显示文字层可用，中文“检索”应命中三页，实测为零。
- **范围和交付物**：KEEP 现有 PDF.js 版本和禁用脚本基线。ADAPT 同包标准字体加载、Vite 资源和文档工厂，加入本地按需字符映射、授权材料、受控混排用例。复核非默认输出目录，关联 ISS-PERF-01 的既有构建记录。另在本机交付目录提供带大纲和页内链接的中文试读样张，不将试读文件写入源码或应用包。
- **验收**：真实 Worker 下验证中文正文像素、文字层、检索和跨页回读。未打开此类文档时不预取映射，离线 Web 和 macOS 隐藏窗口核对同一候选。
- **停止条件**：不联网回退、不引入系统字库文件、不改变原件，不承诺所有缺字或扫描件均可直接检索。
- **验证结果**：同一份三页样张在开发入口、离线产物与隐藏 WKWebView 均命中三页。选中标题、确认上半页有墨迹、定位第三页后回读第一页。普通英文样张未请求 CMap，中文仅取两张。非默认输出目录包含 199 个资源，默认目录摘要不变。`19a-cid-e2e`、`19a-cid-dev`、`19a-wk-cid`、`19a-other-output` 日志留在独立树。
- **复跑记录**：首次验收探针仍绑定旧入口，正确拒绝。更新绑定后有一次大纲跳转等待超时，失败记录中页码已为第 2 页。同一构建、同一脚本和超时阈值重新执行，23 组全部通过，保留初次超时记录。
- **试读交付**：本机《北岬灯塔值班簿》为五页虚构样张，独立于源码及应用。经 Poppler 逐页查看、PyMuPDF 文字提取和 pypdf 目标检查后，在同一构建中实测 12 个页间链接及返回、5 个大纲目标、“备用灯”命中 5 页。截图和交互记录存于本机 `点阵阅读版/界面/`。

### ISS-CORE-20　点阵批注、汇总与页面整理　[P0]

- **状态**：REVIEW（2026-12-30，Codex，沿用 `fix/reader/core-audit` 单一写入者。本机候选已验，待用户试读）
- **来源与目标**：用户继续推进点阵阅读器，明确恢复高亮、批注、批注汇总与页面整理，交互按统一的阅读体验验收。按选文、标记、复核、回跳、重组、另存和重开这一条路径验收。
- **边界与依赖**：以 ISS-CORE-12 至 19 的单文档会话、页面 viewport 和导航为基线。本卡独立验收 ISS-ANN-01 的批注几何子集、ISS-OUT-01 的本卡保存子集。保留其余冻结线及 CORE-01 用户试读。非目标含涂黑、编辑原文、表单、OCR、覆盖保存、多文档 Tab、云同步及对外发布。
- **旧资产**：KEEP `shared/pdf/annotation` 的 PDF 用户空间模型。ADAPT `modules/annotation`、`annotation-summary`、`pages` 的几何、分组和页面操作及 `ReadingShell` 读写边界，先做真实样本验证。FROZEN 旧 `AppShell` 及其按单页外框定位的全局 overlay，滚动容器错配已有 ISS-ANN-01 记录。旧代码保留。
- **允许范围**：`src` 内生产阅读壳、页面与选区、图标样式、批注和摘要、整理与按需输出、单文档状态，`src-tauri` 最小新文件保存能力，关联构建配置、测试和门禁、已有协作文档。禁止恢复旧全局壳或扩大文件系统权限、记录材料正文和真实路径、纳入内部参考图、动用户样本或其他在途文件。
- **行为验收**：真实 PDF 选文可快速标记、加注、改色、撤销重做并跨重开恢复。旋转、缩放、滚动、切栏和换文档不漂移或串卷。批注按页分组、筛选、定位、导出摘要。独立网格多选、拖动与键盘重排、旋转、删除、恢复、插入及提取，预览与输出一致。重开副本核对页序、角度、实际批注与文字，源文件摘要不变。取消、权限不足、冲突和不支持的 PDF 明确提示且不误报成功。
- **验证中发现**：旧文字层未消费 PDF.js 的字号和行内缩放变量。20a 中文 13 字选区实际 208 px，正确投影约 278 px，标题更明显。纳入本卡的 `src/styles/app.css` 和选区回归，验收包含字形宽度、页框偏差和落盘 QuadPoints。窄双栏下缩略图页签换行同修。
- **性能回归**：20b 产物静态检查通过，离线浏览器的请求清单却含写入包。阅读壳与写入包共享纯函数，自动分块将其归到写入包，入口带绑定静态导入。沿本卡更正分块与 `verify-frozen-surface`，并用请求断言首屏、打开、批注均不拉写入包，首次写出再加载。
- **兼容性**：20d 的七条批注与汇总通过重开计数，但 Chromium 字体检查报告 CFF offSize 为 29，Poppler 同时报告不合法的嵌入字体。修正范围仅限本次新生成的思源字体子集，复验字形与提取、原 PDF 不变。20a 旧阅读回归还暴露 960 px 搜索框只有 87 px、命中定位与页码输入框一帧差，保留原断言。
- **边界复核**：纳入文本框长行在页面及导出时截断、橡皮误选空心图形内部、未另存时的原生换稿与窗口关闭入口及预览焦点。用受控样本测原生写入、冲突、取消，检查受保护文档和整理副本不携带的文档级数据。
- **整理稿导航**：20h 页面复制能重接显式页链接，但未带入页树外的目录和命名目的地。与本卡的整理、提取同验，按输入分别映射保留页，删除的页不得因目录或链接被带回。数字签名、加密和交互表单的允许范围随 PDF 往返复核。
- **交互负载**：20i 的 300 页样本首屏只挂载 15 张缩略图。长中文汇总导出期间主线程观测到 60、91 ms 长任务。将新 PDF 生成移至独立本机 Worker，分开生成与系统另存，验证取消不出文件、再次生成及应用实包可回读。
- **回归复核**：20k 首轮全量单测发现换卷用例复用已卸载控件、页码用例未回传控制器状态、扫描页仍断言旧文案。同步验证当前文件入口、换卷不串搜索结果、页码上下界与取消、扫描页标记提示和 OCR 入口冻结。
- **旋转复核**：20k 混合尺寸文档在旋转 90° 后的连续拖选与搜索回归报错。保留真实拖动、选区非空、命中矩形与对应文字至少交叠一半的要求，另核实选文浮层和各角度的坐标。
- **选色操作**：20l 实测六个颜色按钮的可点击区域仅 16 × 16。在不放大色点的前提下调整命中区域，复核窄窗、选文浮层和形状属性。
- **Mac 标题区域**：20l 隔离 AppKit 测得系统按钮右缘 68、中心高度 15，需与 40pt 标题区域对齐。该轮欢迎页刚挂载就派发的原生拖入未打开文件，需区分监听时机与加载问题，保留失败记录并复测。
- **窄窗扫描件与选择器**：20m 新标题行使扫描页初始适配到 55%，1px 左右的细线边缘用鼠标拖动可能落空。提高屏幕上选中和擦除轮廓的容错，保持中心通透、打印线宽不变。桌面探针的源码检查也应在文档栏核对关闭按钮，并断言功能栏不再包含它。
- **试用包复核**：上次源码候选的导出名单排除了 `verify:reader-e2e` 直接调用的 `scripts/qa02-verify.mjs`。在本次源码包补入现有脚本，从解压目录执行独立安装、构建及真实 Worker 验证。沿用现有许可，ISS-OSS-01 的公开授权与发布仍待确认。
- **干净目录复测**：独立运行界面套件时，窄窗拖动用例依赖 OCR 套件提前写入被忽略的扫描件，导致 17/18 通过。改为复用同一生成器在内存中创建 PDF，保持既有命令行生成入口。以无预生成样张的独立解压目录复测。
- **文档标签位置**（2026-12-30 用户截图反馈）：20k 把文件名、替换和关闭塞入阅读功能栏，挤压正文导航和批注入口。按本地 N-CROP-READ-DEFAULT、N-ANNOTATE-TOOLBAR 和页面整理状态复核标题、阅读、上下文的顺序。单文档身份和关闭独立于功能栏，文件名不触发替换，不解冻多标签。验收含 960、1280 和更宽窗口、长中文名、点阵明暗、Mac 系统窗口控件留位、欢迎页、换卷保护和整理返回。允许改动当前工作树的标题与阅读壳层、批注和整理工具栏、对应 Tauri 窗口配置、测试与文档。目标为真实功能及分层几何验证，内部参考材料不随源码分发。
- **验证与停止条件**：单测、编译、真实 Worker 和生产交互、PDF 往返、Rust 保存边界和隐藏 WKWebView 分层记录于本卡。发现错误写入、跨文档污染、阅读退化或无法证明的导出时停止对应交付并留证。原生系统面板不得抢占用户前台，未验证部分独列。
- **交付物**：批注整理版 20n，单文档标题行、阅读功能栏、按需批注和整理工具、筛选汇总、原生另存和输出线程。参见 DEC-212。附本机 Apple 芯片应用、源码候选、虚构试读样张与界面截图。保留 0.2.0 版本号及既有许可。
- **标签复验**：以本地参考的行序和分区为准。文档名与关闭在 40px 标题行，阅读栏独占第二行 40px，批注行高 42px。960 和 1280 宽的打开按钮仅占 25 和 30px，搜索框分别有 192 和 256px。11 档宽度 × 明暗共 22 场景通过，覆盖长中文名与整理返回。隔离 AppKit 记录系统按钮右缘 68pt、中心高度 20pt、文档标签起点 86pt。证据见 `20n-title.json`、`20n-wk.log` 和 `20n-annotated.png`。
- **行为验证**：真实选文、跨行和旋转、便笺和改色、汇总筛选回跳、同内容重开、冲突提示、扫描件轮廓和多选重排通过。55% 下矩形按 37 × 35px 位移，中心不误删。300 页首次只挂载 15 个缩略图，取消生成后可重试。单次抽测三次写出时主线程最长帧间隔 10ms。见 `20n-{complete-20,edges-20,cancel-20,board-v20}.mjs.json`。这些数值只对应合成样张。
- **往返验证**：原件摘要不变。qpdf 检查原件和九份输出，PyMuPDF 核页序、链接和标记，Poppler 渲染并提取汇总中文。5 页副本含 7 个标准批注、12 个链接；11 页整理件含 8 个批注、8 个链接；前两页提取件含 6 个批注、2 个链接。目录目标分别为 1/2/3/4/5、2/1/4/11 与 2/1。扫描件印入后无新增批注对象，三处图像内容实际改变。见 `20n-pdfchecks.json`。
- **验证结果**：typecheck、lint、build、单元 1649、脚本 87、端到端 91、真实 Worker、生产 DPR=2、连续滚动、冻结模块、cargo check 与 Rust 测试 112 全过。隔离 Tauri/WKWebView 隐藏不聚焦运行，19 个检查点通过，覆盖拖入事件、关闭保护、取消、同名拒写和另存重开。20l 的早期拖入已用挂载阶段监听修正，连续三次复测通过。最终应用解包验签并逐项核对 205 份嵌入资源。独立解压源码离线安装、构建、lint、真实 Worker 与生产检查、界面 18/18、扫描件命令行生成和 Rust 112/112 均过。日志位于独立工作树 `tmp/audit/20n-*.log`，其余证据在本机交付目录的「证据」与「界面」下。
- **NOT_VERIFIED**：系统保存面板真人选址（隔离宿主替换为受控结果）、真实 Finder 拖入、前台拖动窗口及全屏、真实客户材料、其他平台与远端 CI。签名为本机临时签名，未公证、未对外发布。编译器仍提示既有未用项；用户长期试读和正式授权分别沿 CORE-01、OSS-01 跟进。

### ISS-OSS-01　通用阅读版源码和分发边界　[P0]

- **状态**：REVIEW（2026-12-29，Codex，随通用阅读候选核对）
- **目标与输入**：依据用户开源方向，核对现存 `LICENSE`、锁文件、实际制品与素材，区分现行授权、候选许可和对外发行。
- **范围及交付物**：在当前仓内完善真实使用说明、第三方材料和构建核对，审查候选清单。保留权利归属与未核项。
- **验收与停止条件**：源码和制品可溯源，文档与真实入口一致，排除私有参考与无关会话材料。涉及变更使用授权时以用户决定为准，不提交外部服务。
- **构建复核**：现有 CI 的 test 作业在安装浏览器、生成 dist 前调用默认进入 Playwright 的全量测试，另一个作业的浏览器不可共享。补齐本作业前置条件，验证构建产物与滚动路径。只改候选配置，不触发远程运行。
- **隐私复核**：控制样本的原生二进制含 Cargo 注册表缓存绝对路径，能带出本机账户名。只在本次试用包的编译进程映射目录前缀，重新核对输出路径、已嵌入的资源、签名和解包结果。保留原始构建证据，仓内原生源文件不变。
- **复核补项**：提交预检发现旧工作台中英文保存目录占位符沿用虚拟账户名。仅改为与操作系统无关的输入提示，保留原默认值、用户设置及审查规则。重建两份候选，比较界面和正文。README 的当前阅读版说明归入当前状态小节。
- **验证结果**：源码候选含 521 份文件和 549 份第三方材料，独立目录离线安装、构建、14 项真实界面用例与生产渲染通过。仅在导出副本替换两处测试示例路径。Apple 芯片试用包内 199 项前端资源逐一核对，编译路径复检无本机主目录，解压后复验签名和文件摘要。两包清单均已复核，本机保留《许可核查-源码包》和《许可核查-试用包》。
- **交付边界**　保留当前 `LICENSE`。未获授权更换许可或公开发行。上游附加通知、SDK 衍生内容与素材权利仍需复核。试用包采用本机临时签名，未经 Apple 公证，未替换已安装应用。

### ISS-PERF-01　大卷宗性能预算、按需加载与列表虚拟化　[P1][TODO]

- **状态**：TODO（2027-01-02 用户反馈「大文件打开还是有点慢」触发解冻；按 DEC-232 分两段推进：先量化建立基线（ISS-UX-24），再按数据选优化项；云端可领取量化段）
- **来源映射**：合并旧 ISS-T04/T05/T11 的性能部分。
- **目标**：在基础正确后，使 300/1000 页文档打开、滚动、缩略图和搜索有明确预算，不再靠主 chunk 与全量 DOM 硬扛。
- **非目标**：不改变产品行为语义；不做功能恢复（只防性能回归）。
- **原生读入对照（2026-12-29，CORE-08）**：`read_pdf_file_from_path` 整份读取并返回 `Vec<u8>`，在隐藏 WKWebView 内调用该命令，四份样张的返回值均为数字数组，前端再构造 `Uint8Array`。5 页文字、300 页判决、60 页扫描、100 页混合样张的数组重新序列化为紧凑 JSON 后，字符数分别为源字节的 3.39、3.44、3.45、3.45 倍。此项只说明表示成本，未测真实 IPC 字节数、时延或峰值内存。解冻后分段量读盘、传输、首屏和可检索时间，再判断是否需要改接口。
- **历史基线**：旧构建主 chunk 约 3.0 MB（gzip 1.08 MB），SourceHanSans 资产 16.5 MB。此前还记录了 Sidebar 缩略图与搜索大列表未虚拟化、auto-toc 串行全页读取。解冻后对实际入口复核。standard_fonts 版本路径由 ISS-SEC-01 负责。
- **审计补记（2026-12-29）**：CORE-07 候选入口 `index-CmLyre7L.js` 共 1,590,309 字节（gzip 495.32 kB）。解析构建产物的 JS 语法树，含 `WorkerMessageHandler` 的 PDF.js Worker 内联字符串占 1,263,311 字节（79.4%）。`pdfReaderService.ts` 静态引入 `pdfjsWorker.ts`，后者依赖 `?worker&inline`。体积占比不能推断为启动耗时占比。若选中此项，先对比延迟导入前后的欢迎页与首次打开耗时，并复验 WKWebView 下的 legacy Worker 和文字层。当前保留现有加载方式与冻结状态。
- **依赖**：ISS-CORE-01 关闭 + 用户反馈重排。
- **允许范围**：Vite chunk/asset 配置、按需 import 边界、字体 loader、Sidebar/SearchResults/auto-toc、性能脚本与 fixture；不得改变产品行为语义。
- **禁止范围**：以隐藏功能或降低渲染清晰度换性能；无 before/after 指标宣称“更快”。
- **验收**：
  - [ ] 建立 20/300/1000 页性能 fixture 与可重复采集脚本，记录打开首屏、连续滚动、缩略图、搜索批次的时间/DOM/canvas/内存指标。
  - [ ] 首屏不加载 pdf-lib/fontkit/16.5 MB 中文字体/页面整理/OCR；进入对应写入功能才加载。
  - [ ] 缩略图与搜索列表 DOM 数量受窗口上限控制；auto-toc 可取消、有进度并分批 yield。
  - [ ] ISS-SEC-01 建立的 standard_fonts 动态解析在 dev/build 中没有产生额外首屏拷贝或重复加载。
- **停止条件**：没有 before/after 指标不得声称“更快”；不以隐藏功能或降低渲染清晰度换性能。

### ISS-ENG-01　重建严格工程门禁、安全基线与发布前总验收　[P1][BLOCKED: 集成交付卡]

- **状态**：BLOCKED（集成交付卡关闭后领取）
- **来源映射**：合并旧 ISS-T03/T06/T09/T10/T11/T12 的工程部分。
- **目标**：让自动化能机械拦住本次已经发生的“1504 单测全绿但基础阅读不可达”类回归，并完成 Tauri 发行加固。
- **构建复核（2026-12-29）**：旧字体插件固定写入 `dist/standard_fonts`，隔离构建曾漏掉 16 份文件。由 ISS-CORE-19 一并修正，非默认输出目录完整性实测见该卡。性能任务的其他范围保持冻结。
- **非目标**：不新增业务功能；多 Tab / native save 分别由冻结的 ISS-DOC-02 / ISS-OUT-01 承担，不混入本卡。
- **依赖**：ISS-CORE-01 关闭后领取。
- **允许范围**：单文档 Reader/Open/Replace/Close 的 production Playwright 矩阵、CI scripts、严格 lint/Rust warnings、ISS-SEC-01 安全基线回归、包管理器统一、release workflow。
- **审计补记（2026-12-29）**：`.github/workflows/ci.yml` 的 `test` 作业执行含 Chromium 的 `pnpm test`，仅另一个隔离的 `reader-e2e` 作业显式安装浏览器。复核全新 runner 的依赖及 `verify:prod-render` 覆盖。项目历史使用的 doc-curator 本地配置在本次入口缺失，另核生产审计配置与实际 CI 的对应关系。上述门禁未在远端验证，保持冻结。
- **产物时效（2026-12-29）**：9 个生产预览测试以 `existsSync(DIST_DIR)` 判断是否跳过构建。源码变化后本地可能继续验证旧资源。当前复验先重新构建再跑浏览器用例。解冻后统一校验产物与源码版本，并用一次受控改动验证旧包不能误过。
- **首屏检查误判（2026-12-29）**：`verify:frozen-surface` 返回 0，但用 `PDFDocument` 字面量把 `pdf-Db4OFiBi.js` 误列为 pdf-lib，又因只匹配 `pdfjs-dist` 与 `pdf.worker` 而漏报入口内联 Worker。用本次构建的时间参数在内存中重建，8 个 JS 文件的名称和字节均一致，Rollup 模块清单确认该分包只有 PDF.js 渲染模块，写入引擎与 fontkit 均未打入。解冻后按模块标识和静态依赖图判断，区分内联 Worker 与延迟加载的渲染代码。
- **本地体验包（2026-12-29）**：无签名密钥构建成功，原始 arm64 应用仅有链接器临时签名，`codesign --verify --deep --strict` 报告未包含资源封装。复核交付副本的本地临时签名及解压后校验。本轮不调整发布、签名身份、自动更新或脚本。
- **禁止范围**：新增业务功能；为了绿 CI 跳过/降级断言；放宽安全基线。
- **验收**：
  - [ ] CI 增加连续滚到末页、旋转 bbox、混合尺寸/文字层、A→B 文档替换、关闭释放与最近文件的结果断言；只查元素存在不算。
  - [ ] `pnpm run lint` 自身就是零 warning 严格命令，不需要调用者猜参数；开启 `react-hooks/exhaustive-deps` 后存量清零。
  - [ ] `cargo check` 23 条 warning 分类处理或显式 allow+理由；构建大 chunk/Node externalized warning 有预算或清零。
  - [ ] 复验 ISS-SEC-01 的 Tauri CSP、`enableScripting=false`、修复版 PDF.js、blob worker、standard fonts 与 OCR allowlist；CI/发行流程不能把安全基线回退。
  - [ ] `npm`/`pnpm` 命令合同统一；release job cache/重复 install 优化不改变签名与 updater 语义。
  - [ ] verification-gate 1–8 阶段出具最终报告；阶段 6 必须是实际 WKWebView/打包应用，不能用 Chromium 类推。
- **停止条件**：任一核心 e2e 或真机路径失败，Overall 必须是 NOT READY；不得为了绿 CI 跳过/降级断言。

### ISS-OUT-01　Tauri 原生另存链路与所有 PDF 写操作 round-trip　[P1][FROZEN: ISS-CORE-01 + 用户反馈重排]

- **状态**：FROZEN（冻结，不可领取；解冻条件 = ISS-CORE-01 关闭 + 用户反馈重排选中）
- **来源映射**：取代旧 ISS-T02；**安全级别**：高。
- **目标**：所有“另存/导出”在 Tauri 打包端都通过可验证的新文件路径落盘，不依赖 WKWebView `<a download>`，且默认绝不覆盖源 PDF。
- **非目标**：不新增导出工具；不做直接覆盖原 PDF 的路径。
- **根因**：`saveUpdatedBytes` 统一创建 Blob + `<a download>`；这只在 Chromium preview 被验证，Tauri WKWebView 可能静默无响应。README 却把水印、Bates、表单、页面整理等写成已交付。
- **允许范围**：reader save port、Tauri dialog / 新建文件 command、所有 saveUpdatedBytes 调用方的适配、错误模型、round-trip tests、capability 最小权限。
- **禁止范围**：新增导出工具、直接覆盖原 PDF、宽泛 fs 权限、在日志打印真实案件路径。
- **方案要求**：Web adapter 可保留 download；Tauri adapter 必须“save dialog → 明确目标 → Rust 安全写新文件/原子写 → 返回脱敏结果”。目标已存在时默认拒绝或进入明确二次确认，不能静默覆盖。
- **验收**：
  - [ ] `另存副本 / 页面整理 / 涂黑 / 批注扁平 / 表单填写与扁平 / 水印 / Bates / 页眉页脚 / 密码 / 文档属性` 使用同一 save port。
  - [ ] 每类至少一份 fixture 在打包应用保存后，重新读取并断言页数/字段/批注或操作结果；取消对话框不写文件、不报成功。
  - [ ] 权限不足、路径存在、磁盘写失败均显示错误且不破坏原文件；临时文件不残留。
- **验证命令**：前端 adapter tests、Rust command tests、`cargo check/test`、production web fallback e2e、Tauri etv/打包真机 round-trip。
- **停止条件**：拿不到打包端真实输出文件就保持 NOT_VERIFIED，不得用 Blob 下载单测代替。

### ISS-ANN-01　批注/涂黑 overlay 的滚动、旋转与 PDF 坐标闭环　[P1][FROZEN: ISS-CORE-01 + 用户反馈重排]

- **状态**：FROZEN（冻结，不可领取；解冻条件 = ISS-CORE-01 关闭 + 用户反馈重排选中）
- **来源映射**：合并旧 ISS-T01 与本次审计发现的 scroll listener 错位。
- **目标**：任何缩放、滚动、侧栏变化和旋转下，用户看到/画到的位置与 sidecar、扁平化及涂黑输出位置一致。
- **非目标**：不改 ReaderCanvas 旋转实现、不增加批注类型、不重做批注面板。
- **根因**：AppShell 以 `.page-container` bbox 放置 overlay，却把 scroll listener 绑到不滚动的 `.reader__viewport`；真实滚动容器是 `.reader`。涂黑 `regionsScreenToPdf` 也未处理 rotation；RDR-02 前的双几何进一步放大偏差。
- **依赖**：ISS-CORE-01 关闭 + 用户反馈重排；几何真值只读依赖 ISS-RDR-02 的 viewport contract。
- **允许范围**：AppShell overlay placement、annotation/redaction coordinate modules、overlay UI、相关 tests/fixtures；只读 RDR-02 viewport contract。
- **禁止范围**：改 ReaderCanvas 旋转实现、增加批注类型、重做批注面板。
- **验收**：
  - [ ] 连续模式滚动跨页、缩放、展开左右栏后 overlay bbox 始终与当前页 canvas bbox ≤2px。
  - [ ] 0/90/180/270 矩形四角、箭头端点、ink 点列和涂黑区域 round-trip 坐标矩阵通过。
  - [ ] 涂黑输出重开后遮蔽区域覆盖目标内容；不得只用 DOM 截图证明证据安全。
  - [ ] 快速滚动/缩放时旧 overlay 取消，不捕获错误页面 pointer 事件。
- **验证命令**：坐标纯函数矩阵单测 + Playwright DOM bbox + Tauri 输出 PDF 重开/渲染像素断言。
- **停止条件**：涂黑（redaction）类证据安全功能在打包端 round-trip 未复验前不得解冻宣称可用。

### ISS-DOC-02　同窗多文档与点阵应用图标　[P0]

- **本机安装验收后续**：v0.3.0 正式版覆盖旧安装后，真实隔离 WKWebView 发现 updater.check 缺少 IPC 权限；新增限定主窗口的检查与签名下载安装 capability。0.2.0 旧批注 sidecar 按 PDF fingerprint、页数及旧存储路径查找；指纹不能证明内容一致，展示待确认恢复提示，用户确认后才写入独立新草稿，保留旧记录。本机最小权限原生复核自动、手动检查均成功；旧批注合成回归验证同指纹读回、删除后重开不复活与原记录保留。正式 v0.3.0 原生设置页实际提示 updater.check ACL 禁止。用户授权 v0.3.1 阻断热修发布并安装。

- **状态**：REVIEW（2026-12-30，Codex，`fix/reader/core-audit` 单人接续，本机候选已验，待真实材料试读）
- **交付物**：支持多标签的阅读器源码与回归用例、点阵灯塔图标和生成脚本、项目内的 macOS 应用包。本机「多标签版」目录另存 Apple 芯片安装压缩包、配套源码、界面截图与验证记录。
- **本机核验**：21f 构建，DEC-213。类型检查、零警告 lint、构建、1,655 项单元、87 项脚本、18 个文件的 92 项端到端、112 项 Rust 测试通过。原关闭文案和单文档预期已按下方场景更新。重跑真实 Worker、Retina、连续滚动和延迟加载通过，含上次超时的 20 页 25% 缩放场景。
- **交互与产物**：在 960px 宽度打开 9 个标签，切换和拖排后活动标签可见，文档栏与工具栏在 40px 交界。300% 倍率下页内定位误差小于 2px，两个副本各自保留批注和筛选，删空再开不会复活旧稿。隐藏 WKWebView 同名同内容不同路径分别停留第 1、3 页，批注、提取与整理副本重开，原件字节不变。Apple 芯片包解压后验证临时签名、205 个嵌入资源和图标。19 项图标文件已核对各尺寸与容器。
- **复核入口**：本机独立工作树的验证日志（不随公开源码分发），以 `final-e2e`、`verified-gates`、`wk`、`legacy`、`ui`、`mac` 和 `recheck` 为准。早期失败日志仍保留。本机交付目录的「多标签版/证据」保存截图测量、校验和采用记录。NOT_VERIFIED 项为 Finder 手拖、系统面板、当前前台窗口和实际业务文件。无跨窗口同步、发布或公证。
- **v0.3.0 托管构建恢复**：Mac arm64 runner 三次因容量不足取消，Windows 和 Intel 构建已通过。准备同一标签、固定本地 Apple 芯片产物摘要的恢复签名作业，引用 DEC-215。仅在原云端构建未完成时使用；签名及更新清单仍须验收。
- **跨平台发版回归**：PR #99 首次 Ubuntu Chromium 全量回归发现关闭后的画布异步释放与旋转缩放完整文字 run 的高亮边缘偏差。PDF.js 文字测量缓存清理遇到待取消任务会提前返回，补做销毁后清理。保留画布归零与原 2px 几何阈值，并让完整选区使用文字层实际边界。后续云端实测批注宽度 143.9 PDF 点正常，放大旋转时文字层因 Canvas 与 DOM 字体度量差异变窄 2.97px；按单次文字流中的 PDF advance 归一化水平文字 run 的实际宽度，并在字体与坐标校正完成前禁止选取，取消渲染时及时结束等待。待云端复跑。
- **发版审查补充**：独立复核发现最后一条批注删除时若存储失败，空列表会漏掉关闭保护。将保护条件绑定尚未持久化的编辑状态，两项生产浏览器回归已通过，涵盖存储写入失败、并发冲突、保护关闭、空列表另存及副本重开。
- **接续验收**：按用户指定范围清理四组旧编译缓存，重跑回归后将多标签与图标精确采用到原目录。脚本回归发现旧关闭按钮断言只识别固定文案，改为同时核对活动标签与后台文件的关闭名称及工具栏边界。
- **全链回归**：原矩阵 7 条和加载取消 1 条沿用单文档关闭即回欢迎的假设。增加关闭第二份后回读首份的身份、页码、搜索词和分次取消断言，最后一份关闭仍须释放画布并回到欢迎页。
- **取消密码**：原错误恢复用例等待已取消文件的错误卡。多标签沿用本轮取消打开行为，取消密码只关闭待解锁的标签。分别覆盖单份回欢迎及多份回到原文档，两种情况都不能残留密码输入或错误，损坏文件仍从错误页重选。
- **目标**：只在单文档内核稳定且用户确认多文档是下一优先级后，基于多个独立 DocumentSession 恢复真正的 Tab；不能复活旧“TabStore 改视觉、Reader 仍单例”的模型。
- **非目标**：不启用跨窗拖出、跨窗口同步、自动重开所有文件或外发。保持另存安全边界。
- **前置输入**：ISS-CORE-01 的 DocumentSession/OpenCoordinator/dispose 合同与真实使用反馈。
- **补充验收**：多份文件解析完成后按请求顺序写最近记录，避免较慢的旧写入覆盖新列表。后台标签关闭或退出时不能用空视口覆盖页内位置。切回保留批注筛选，标签排序兼容桌面拖入，同名文档编号随文件移动。
- **允许范围**：App、阅读壳与独立会话、文件入口和原生菜单、页面位置和批注隔离、点阵图标源与各平台图标、相关测试及协作文档。
- **验收底线**：每 Tab 独立文档、页码、缩放、搜索、密码态和资源生命周期；同名不同路径不串；切换与关闭经过 production e2e 和 WKWebView 实机；未实现 detach 时入口继续隐藏。
- **本轮补充验收**：从文件选择、拖入、最近记录追加，长名称和窄窗可达。用户切换后阅读点、批注和撤销栈随文档恢复；关闭后台不抢前台，关闭最后一页返回欢迎。工具栏不挪位。核实 favicon、说明页、Mac 实包及小尺寸图标。发生串卷、误关或原件改变时停止交付。

### ISS-UX-01　v0.3.x 现场体验反馈与交互研究　[P0]

- **状态**：REVIEW（2026-12-30。用户要求先研究并记录，后续统一迭代。本轮仅完成只读源码和官方产品资料核对，未改动产品代码。）
- **来源与目标**：实际使用反馈覆盖右上角部分按钮点击无效、OCR API 配置缺失、新建直接唤起打开、语言常驻状态栏、鼠标缩放缺失、整理页无法直接跳回对应页、批注位置及整理布局不合理、点阵图标不够易辨认、图片导出及填写签名与扫描识别入口缺失。保留 FaroPDF 独立蓝白点阵视觉，提升命中率、可识别性和高频操作效率。
- **研究结论**：持续阅读与文档任务工具应分区，任务模式覆盖扫描识别、批注、填写签名和导出；另有独立工具页聚合低频任务。新标签页先呈现接收文件的工作区，打开与新建空白文件属于不同命令。整理可以通过缩略图定位页；OCR 有明确语言、范围、识别结果流程；PDF 转图片和填写签名均有明确入口。Mac 具体鼠标滚轮修饰键及整理网格点击手势以用户约定和真实交互复验为准。
- **范围与边界**：以下 ISS-UX-02 至 08 是可供云端 Dot 后续领取的任务卡。该卡原始请求是研究与登记；用户随后明确要求修复全部反馈，因此启动 ISS-UX-02 至 09 的独立候选工作树实施。优先级建议为命中与核心交互 → 整理与批注效率 → OCR、图片导出、填写签名。已有 OCR 云端草稿 PR 92、96、97、98 需先核合并基线、测试和任务归属，避免重复实现；PR 93 的 PDF.js 更新和 PR 94 的 runner 固定已包含现行读者版，须对账而非另开重复任务。PR 95 的 Rust/真实 OCR 门禁是安全验收参考。
- **非目标**：界面、图标与素材全部自主设计，不扩展用户文件读写授权，不覆盖原 PDF，不把已有模块等同于当前版本可用功能，不混入 v0.3.1 热修。
- **交付物**：本组 7 张后续任务卡、当前实现定位、来源链接、复现与验收条件。
- **执行证据**：逐项源码只读核对、公开交互原则与 HIG/WCAG 指南对照；v0.3.1 生产前端合成 PDF 960/1280/1440px 三档无头诊断，每档 16 个工具栏/标签按钮、17 个批注工具按钮，取中心和边缘命中样本，未观察到命中失败，设置按钮边缘真实点击成功。原生 WKWebView 右上角现场故障未复现（NOT_VERIFIED），不预判根因。
- **验收**：逐条用户反馈均有对应任务和路径；区分已观察事实、代码线索和仍需实际复现的推断。后续统一启动时先复核每卡状态和版本，使用合成 PDF、真实 WKWebView 及无头 Chromium 数据，避免触碰真实案件文件。
- **候选整体验收**：本轮正式发布基线为 v0.3.1，独立 v0.4.0 体验候选使用 ISS-UX-02 至 09，工作树基准 ba5b83a8666bb5fa68591dab4ae7cb4b811e1d16。默认全量 E2E 曾发现 960px 搜索区不足，修正后全量 95 项通过、5 项显式探针默认跳过；最后的填写面板空草稿及自动简报焦点保护使用定向回归再次核对。最终 1686 项单元测试、87 项脚本测试、116 项 Rust 测试、8 项重点 E2E 与真实 Worker、Retina 生产渲染门禁通过。arm64 本机体验包临时签名通过，解压核验及 217 个内嵌资源对照通过。此前隐藏原生测试在合成文件拖入后超时；独立原生重试通过升级简报渲染、右侧设置命中、语言入口、工具菜单及 OCR 服务设置五项，窗口始终隐藏且不聚焦。原生拖入后的完整路径仍为 NOT_VERIFIED。正式安装、更新签名和云端发布保持 v0.3.1。

### ISS-UX-02　工具栏点击命中与点阵可识别性　[P0]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：标题栏拖动区收缩为实际留白，调整工具栏及批注布局、点击高度和常用短标签。Retina 无头 Chromium 在 960/1280/1440px 各测 34 个按钮，102 个目标中心与边缘无失败，设置边缘点击有实际动作。全量回归发现窄窗搜索输入宽度 76px，最终修正后实测 105/199/231px，工具栏无溢出。原生 WKWebView 隐窗复验又发现工具栏内 1×1 透明文件选择 input 会在相邻「缩略图与大纲」按钮边缘的 elementFromPoint 中胜出（Chromium 从未复现），已给隐藏 input 加 pointer-events:none；程序化 click() 与 setInputFiles 不受影响。修复后原生 17 个工具栏按钮边缘命中全部通过。
- **剩余范围**：使用禁止激活的独立 WKWebView 验证设置按钮右侧边缘命中，实测 30×32px，并实际打开语言设置及文档工具菜单。真实系统指针与用户现场原故障仍待复验，主观辨识性等待用户试用。
- **历史约束**：用户指定先研究记录，具体失败按钮及 native 窗口状态待现场复现；统一迭代后领取。
- **目标与当前证据**：用户报告右上角部分按钮正常点击无反应，具体按钮、窗宽和点击坐标尚未确认，不能据此断定根因。`DocumentTitlebar.tsx` 在 Mac 使用 deep 原生拖动区域，标签与关闭按钮有排除属性；Welcome 下 `Toolbar.tsx` 的 header 也带拖动区域。`Toolbar.css`、`Review.css` 使用多列网格和固定/弹性宽度，`ReviewTools.tsx` 的任务模式虽在网格单元居中，但不一定相对窗口中心，窄窗可能收缩、重叠或产生不可见命中区。以上是待验证线索，不是已确认根因。无头浏览器 3 档窗宽、每档 33 个目标的中心/边缘命中无失败、设置边缘点击成功；用户故障尚未在 native WKWebView 重现，优先核原生标题栏拖拽与真实窗口事件路径。
- **研究方向**：以 [Apple Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars) 的高频工具分组与溢出原则、[WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum) 及 [非文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast) 作为桌面可用性参考。图标维持点阵，但重要动作优先图标与短标签组合；清晰悬停、按下、选中、禁用、键盘焦点及 tooltip。建议普通桌面按钮实际点击区域约 32 CSS px，至少核 24 px 和相邻间距；含义必要的非文字图标/状态对比参考 3:1。布局采用左侧阅读导航、中间任务模式/当前任务上下文、右侧搜索设置的逻辑区域；批注常用动作和色彩集中，中低频工具按需收纳，窄窗可访问，不追求复制另一软件的图形。
- **允许范围**：toolbar、titlebar、review bar、共享图标和全局布局样式，`DESIGN.md` 及交互回归。共享布局一名 owner。非目标含 OCR/表单/导出业务实现。
- **验收**：在 960/1280/1440px、浅/深色及 Retina，用真实指针点各按钮中心与边缘、键盘可达性、DOM elementFromPoint 和窗口拖动排除区对照，右上角各可用工具只能触发一次正确动作。记录点击不响应的复现与修复证据；窄窗无重叠和幽灵入口，标题栏可拖动且不吞按钮；同一批高频动作交给用户试用复核，不用自动化代替识别性主观评价。
- **交付物**：按钮命中矩阵、交互截图、点阵组件规范调整及端到端回归。

### ISS-UX-03　独立新建工作区与语言偏好收口　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：新建空白标签、新建快捷键和原生文件菜单命令接通独立 DocumentTab 空槽；取消或未选择文件保留欢迎页，设置常规页接通语言偏好，状态栏移除语言入口。「文件 › 新建窗口」（⌘N）创建带同一 Mac 标题栏样式的独立窗口；菜单命令与拖入事件改为 `emit_to` 聚焦/接收窗口，前端监听器绑定自身窗口标签（单测覆盖标签解析与浏览器回退），设置写入后向其他窗口发出 `settings-changed` 重新读取。多标签与语言浏览器回归通过；原生隐窗打开设置并确认语言控件。
- **剩余范围**：第二个可见窗口的真实鼠标操作、两个窗口同时写设置的极端竞争仍待实机复验；自动化仅覆盖路由与同步逻辑。
- **历史约束**：用户指定下一轮统一实施；实际新窗口依赖 ISS-DOC-02 的跨窗口边界复核，空标签和语言可先做。
- **目标与证据**：`App.tsx` 的 `TabControls.add` 当前直接调用活动标签的 `choose()`，`DocumentTitlebar.tsx` 的加号即打开文件选择；用户要求先给空白窗口/工作区。`StatusBar.tsx` 负责常驻语言按钮和 i18n runtime 同步，`AppSettings.language` 已持久化，设置常规页未提供该选择。空白标签应承担接收文件的入口语义。
- **设计要求**：“新标签页”先出现独立空白欢迎页，可拖入、打开或选择最近记录；“打开 PDF”才拉起文件选择。区分实际新窗口（Cmd+N）及新标签页（Cmd+T），用户希望新建窗口为欢迎空态；现有跨窗口会话还冻结，先核本机 Tauri 窗口能力与共享进程隔离，再决定分阶段启用实际新窗口。生成空白 PDF 文件本身是不同动作。语言选项移至设置常规页，应用级语言状态与 runtime 同步不再依赖状态栏。
- **允许范围**：App、documentTabs、ReadingShell、WelcomeScreen、native menu/window adapter、SettingsPanel、GeneralSection、StatusBar、settings/i18n 和测试。非目标含无关跨窗口云同步或创建 PDF 内容。
- **验收**：点击加号/快捷键创建空标签或明确的新空窗口，不弹文件选择，取消打开后空白仍存在；旧标签的页码和批注不改变。设置切换语言全局立即更新、重启保持；状态栏只保留阅读信息，无语言常驻控件，原语言偏好照常读取。
- **交付物**：分开的命令用例、语言设置迁移测试、原生入口及多标签独立性复核。

### ISS-UX-04　鼠标和触控板的定位缩放　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：阅读区新增 usePointerZoom，支持修饰键滚轮和捏合，跟随 Paper 坐标，普通滚轮仍然滚动。production e2e 验证 Ctrl/Cmd 滚轮倍率、纸面位置和多标签独立恢复。
- **剩余范围**：真实触控板及实体鼠标手势 NOT_VERIFIED。
- **历史约束**：用户指定下一轮统一实施；先用真实鼠标/触控板复现并核对阅读锚点契约。
- **当前证据与目标**：`ReaderCanvas`、`useReaderController` 已有按钮/快捷键缩放及页内锚点；全仓 Wheel/gesture 检查未找到阅读画布用于连续缩放的公开 handler（`DocumentTitlebar.tsx` 有横向标签滚动）。缩放操作应覆盖拟合与自定倍率，Mac 的具体滚轮手势以本机实测为准。
- **设计建议**：在 PDF 阅读区域实现 Mac/Windows 适配的修饰键+滚轮缩放以及触控板捏合（实际行为待本机确认），普通滚轮保持翻页/连续滚动；仅命中缩放手势时拦截默认浏览器缩放。使用现有范围、实际缩放值、页内坐标与阅读位置机制，尽量以鼠标所在纸面点为锚，工具栏读数同步，不在设置、打开对话框或批注弹窗误触。注意隐藏窗口下的设备差异。
- **允许范围**：ReaderCanvas、reader 控制器/输入手势、readingPositions、测试、相应 DESIGN 交互；非目标含新的文档渲染引擎。
- **验收**：真实鼠标/触控板在页面内多档放大缩小后锚点稳定、搜索/批注矩形同步；极限倍率、普通滚动、快速换标签及旋转不误触或覆盖其他会话。检查真实设备而非仅程序化设置 zoom。
- **交付物**：输入手势说明及 macOS/Windows 后台能核验项与实际设备待验项。

### ISS-UX-05　页面整理的同卷定位与编辑效率　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：普通点击原页缩略图返回当前文档对应页，点击页码标签或修饰键选择，暂存整理稿保留。production e2e 覆盖预览、拖动、复制页、范围提取、另存重开和放弃整理。
- **剩余范围**：原生真实指针及用户整理效率待复验。
- **历史约束**：用户指定下一轮统一实施；先确定缩略图跳页与选择分离、未保存整理稿保留规则。
- **当前证据**：`SheetGrid.tsx` 当前卡片点击选择、双击调用 show(i)；`PageBoard.tsx` 的 show 显示独立预览对话层，其中另设回原页动作。用户希望点对应页直接回到原阅读文档而不是出现新页面。页面整理与页导航应支持通过缩略图定位页；具体整理点击手势需按本项目使用场景确定。
- **设计建议**：缩略图内容区域直接定位同一标签的对应原页，选框或明确多选动作承担选择，保留范围选择、拖排、旋转、提取、删除；不因点页新建文档/标签。未保存页序时保留整理稿和选择，不静默丢弃；插入文件页、空白页与删除页无对应原页时给明确预览/禁用理由。已另存结果需可按新页序重开定位。页卡显示原/当前页和旋转状态，操作栏层级与批注工具居中方案（UX-02）协调。
- **允许范围**：PageBoard、SheetGrid、页面工作台、同卷导航与页序映射，测试及设计文档；涉及全局壳由同一 owner。非目标：放松另存安全或新增窗口。
- **验收**：从整理点原页直接在同一 PDF 标签定位可见页并能返回保有的整理稿；切换选择模式可连续多选和拖动；插入与空白页提示明确；小窗口和混合尺寸旋转后页序、保存、重开不串页不丢原件。用实际 PDF round-trip 验证。
- **交付物**：整理交互原型、页映射和 native/生产 e2e。

### ISS-UX-06　OCR provider/API 设置、扫描清理及识别闭环　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：扫描与 OCR 从工具菜单打开；公开本地识别语言与页码范围，恢复队列任务和目标路径。云端草稿 PR 92/97/98 以原提交合入（DEC-218/219/220）：输出经 lopdf 校验后无覆盖发布、指定页联网请求前后端双层拒绝、任务真实取消并阻止迟到结果。按用户方向，本机默认引擎采用 RapidOCR，支持内容流纠偏与双层文字层写入，按页识别并输出报告；真实本机集成测试对合成扫描件第 2 页生成可检索文字层（pdftotext 抽出 "line"），第 1 页保持无文字层，原件不变，越界页码拒绝。PaddleOCR/MinerU 通过可选 API 接口调用，凭证仅经环境变量传递，面板显示整份上传确认块后才派发，取消按钮接通后端。Rust 125 项、面板 9 项单测通过。原生隐窗回归：默认服务为本机识别，RapidOCR 真实任务在 4.4s 内完成，输出第 2 页含可检索文字、第 1 页保持无文字层；联网确认块与取消边界由面板单测覆盖。
- **剩余范围**：真实 PaddleOCR/MinerU 服务调用仍 NOT_VERIFIED（未使用用户凭证）；本机运行目录与 Python 解释器默认探测 Homebrew 与系统路径，其他安装方式需在设置中指定。
- **历史约束**：OCR 生产入口当前冻结，先对账云端 92/95/96/97/98 草稿与安全测试，用户统一安排后复活。
- **当前证据**：`SettingsPanel.tsx` 只呈现常规、阅读、快捷键、关于，明确冻结 OCR provider；`OcrProviderSection.tsx` 已有默认 provider、启用/凭据引用字段，`AppSettings.ocrProviders`、`modules/ocr/service`、Rust OCR 队列/`ocr_credentials.rs` 已有边界，当前 ReadingShell 未开放 OCR 生产入口。因此用户看不到 API 配置属真实产品缺口，不等同于没有后端代码。云端 PR 92（安全输出）、96（扫描预处理）、97（指定页传输）、98（真实取消，依赖 92）及 95（Rust 门禁）仍是草稿，须先逐项对账版本与测试，不重复派工。
- **目标与设计**：提供清晰的扫描与 OCR 工作流。设置中提供易发现的 OCR 页面：明确本地/联网 provider、启用/默认、服务地址/模型或该 provider 必需字段、语言及安全凭证管理；API 密钥存 Keychain 或明确环境引用，显示状态而不展示原值、不入明文 JSON 日志。测试连接使用合成样本，不上传真实法律 PDF，用户知情确认后才联网。主界面独立“扫描与 OCR”高频任务入口，识别语言和指定页范围、预览、扫描清理、后台进度、取消及失败重试；输出为新的可检索 PDF，保留原件。设备物理扫描接入作为后续子项，先完成已存在扫描 PDF 的本地预处理/识别。
- **允许范围**：modules/ocr、settings provider UI、src-tauri OCR/scan/credential 边界、ReadingShell 模式接入、fixture/test。禁止未经授权联网传输、明文保存密钥及恢复未核的入口。
- **验收**：无凭证明确禁用云 OCR 或引导完成配置；本地无文字层样本能识别、选择、搜索并在新 PDF 重开；联网仅在选择 provider/范围与隐私确认后处理给定页；取消不被迟到任务覆盖；错误、安全输出和凭据脱敏验证通过。扫描清洁前后预览，不覆盖原文件。真实 native provider/受控合成材料实测；物理设备限制标明未验。
- **交付物**：provider 配置交互、扫描/OCR 任务面板、round-trip 与安全门禁。引用 ISS-ENG-01/ISS-OUT-01。

### ISS-UX-07　导出 PDF 页面为图片　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：工具菜单打开页面 PNG/JPEG 导出侧栏，范围、DPI、旋转、批注印入和逐页另存。production e2e 实际下载 72 DPI PNG，验证文件签名及 595×842 像素；单测覆盖输出和选择边界。
- **剩余范围**：原生保存面板及批注印入后的真实图片视觉结果 NOT_VERIFIED。
- **历史约束**：用户指定下一轮统一实施；依赖安全另存、页面/render port 和输出范围确认。
- **当前证据**：`PdfExportJobType` 尚无页面 PNG/JPEG 输出类型，`modules/export` 中的 jpeg 处理用于压缩，图片文件输入主要作水印；`pdfReaderService.renderPageToCanvas` 已有真实页面渲染，可复用为按页像素输出的底层。将 PDF 每页导出为独立图片，并与提取 PDF 内嵌图片保持为不同功能。
- **目标与范围**：恢复清晰可达的导出/工具入口，选择当前页、所选页、自定义范围或全卷，PNG/JPEG、分辨率/质量、输出目录和文件命名；提出是否包含当前批注的明确选项。以安全另存、后台任务、进度取消为边界，长卷逐页限内存。允许 reader 渲染 port、export 模块、原生保存路径、任务 UI、测试；高阶内嵌图片提取与 Office 转换不在本卡。
- **验收**：实际合成 PDF 可按指定页输出非空图像，宽高/像素与目标 DPI、旋转、透明度、格式和页序匹配；混合页、扫描页、中文及批注包含/排除各有样例；多页生成目录/命名无覆盖，取消有明确结果，原 PDF 字节不变。
- **交付物**：图片导出模块、交互与真实落纸式像素核验。关联 ISS-OUT-01、ISS-PERF-01。

### ISS-UX-08　填写表单与签名基础体验　[P1]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；剩余 NOT_VERIFIED 项见下）
- **本轮实施及证据**：工具菜单进入填写签名，支持既有字段、文字、手绘/导入/库中的图形签名、调整位置尺寸、撤销和表单扁平化。production e2e 填写真实 AcroForm、导入点阵合成签名图片、另存重开并验证实际图像资源，原件字段未变，空面板直接关闭且有修改时验证未保存保护；PDF round-trip 及组件测试通过。新增 `placementGeometry`：按 PDF.js 同一变换把旋转页面的显示坐标映射到用户空间，0/90/180/270 与非零 CropBox 原点均有单测，并用 PyMuPDF 独立渲染核对四种旋转下签名位置与朝向一致。原生隐窗回归完成填写面板放置与原生另存，另存副本含放置内容；同时修复扫描件文字层状态更新时预览被中止的问题。
- **剩余范围**：实际原生保存面板、纸面直接拖动及更广泛签章样式待后续迭代。
- **历史约束**：填写与签名尚未接入当前生产壳；旧资产与原生导出契约须在下一轮核验。
- **当前证据与目标**：`modules/forms` 已有 `formService.ts`、`FormsPanel`、`signatureStore.ts` 等旧资产和测试；当前生产 ReadingShell/ReviewModes 没有完整 Fill & Sign 接入，用户感知的缺口需补。填写表单与签名采用职责分离的交互。
- **设计建议及范围**：独立填写/签名任务模式，支持 AcroForm 文本、勾选、单选、下拉等已核验字段；无交互字段的扫描/扁平 PDF 可放置文字、日期、勾叉与由用户创建的签名。签名可键入/画/导入图片，保存或一次性选择、位置和大小调整、删除撤销、明确另存；本机签名存储最小暴露、不默认同步。不宣称手写图形签名等同于数字证书验证。允许 forms、review/reader 坐标与输出 port、安全另存、相关 UI/测试；XFA 复杂和证书签名另议。
- **验收**：受控 AcroForm 和扁平 fixture 实际填好、签名、移动缩放撤销，保存新 PDF 后字段或绘制内容正确，可选择扁平化副本；原 PDF 未改，旋转/缩放/多标签隔离正确，签名数据不出本机。原生体验与 PDF round-trip 同时通过。
- **交付物**：可用填写签名模式、签名管理 UI、字段/非字段验证与导出回归。引用 ISS-ANN-01、ISS-OUT-01。


### ISS-UX-09　《索拉里斯星·值班记录》版本更新 PDF　[P2]

- **状态**：DONE（2026-12-30，随 v0.4.0 发布；2027-01-02 本机从 v0.4.0 升级到 v0.4.1 后首次启动，在真实可见窗口自动打开《索拉里斯星·值班记录 v0.4.1.pdf》2 页，封面点阵插画与正文渲染正常、文字层可用，`lastReleaseLogVersion` 由 0.4.0 更新为 0.4.1）
- **本轮实施及证据**：Vite 从当前 CHANGELOG 生成点阵原创《索拉里斯星·值班记录》内置 PDF；设置常规页可开关，关于可重看。production e2e 模拟旧版 Tauri 设置，自动展示一次，重载保留最近记录和偏好；手工入口同样可读、可选取。
- **剩余范围**：原生隔离隐窗使用合成旧版本设置成功自动打开内置简报并渲染了有效文字层和画布。实际升级安装、回退流程及数据迁移仍需复验。当前 v0.4.0 本地候选尚未正式发布。
- **历史约束**：用户希望以后升级时弹出版本 PDF，待后续统一安排；依赖 ISS-UX-03 的空白工作区/多标签启动语义、语言偏好，以及发布流水线的真实版本信息。
- **来源与目标**：用户喜欢本机合成示范 PDF《北岬灯塔值班簿》的点阵插图和文档气质，希望每次更新之后自动呈现类似的 PDF，让使用者通过阅读了解 release，并进一步提出将主题命名为《索拉里斯星·值班记录》。设计原创科幻值班日志系列，保持 FaroPDF 自有点阵视觉和真实 PDF 阅读体验，不取用既有小说、影片的文字、角色或美术素材。
- **内容设计建议**：每个正式版本对应一期，封面标明版本与日期，正文用简洁的值班记录说明本次新增、修复、使用步骤以及确实存在的兼容提示。以已确认 CHANGELOG / 发布说明作为事实源，内容可选择、搜索，提供页码/目录/内部链接。适量原创点阵插图与可交互的合成演示页；重点说明操作，避免仅装饰。可像普通 PDF 一样浏览、缩放、试用阅读和批注，示范页不得引用真实案件数据。
- **交互建议**：从已安装版本成功升级后，在欢迎或恢复阅读会话完成时独立打开本版简报 PDF 标签；不覆盖、不替换正在阅读的任何用户文件，不阻断启动。按实际版本持久化展示记录，同一版本默认只显示一次；用户直接关闭即可，设置中提供“更新后显示版本简报”选项，关于页保留手动打开本版简报入口。首次安装与降级/回退的展示规则需独立明确，不能按每次启动弹出。
- **实现边界**：版本简报作为同一受验收发布产物的本地 PDF 资源优先随安装包分发（不依赖联网，或下载时要求可信发布资产与完整性确认）；生成与校对衔接现有 CHANGELOG/release 流程。需要批注示范时打开可编辑副本，原内置简报保持只读。允许：启动版本判断、AppSettings、关于/欢迎与标签入口、原创 PDF 资源生成/打包、相关测试及 DESIGN。禁止外发个人文件、静默改写用户资料、捆绑未经授权的音乐及第三方受保护文本/图像。
- **验收**：受控旧版本数据升级后仅当对应新版成功首次启动且开关开启时，自动出现正确版本简报；关闭后重启不再弹出；原文档、阅读位置、批注与最近记录不变。手动进入“关于”能重新查看；离线也可读、选择、搜索与跳转；明确模拟更新失败/回退、资料未丢失和小窗表现。发布清单中的版本号、要点及 PDF 实际文字逐项核对，使用独立账户/合成资料做 native 体验复核。
- **交付物**：原创《索拉里斯星·值班记录》版本简报模板、每版本生成与验收机制、首次启动与关闭/手动重看交互回归。

### ISS-UX-10　v0.4.0 现场反馈研究（第二轮）　[P0]

- **状态**：TODO（2026-12-31 用户要求只记录、不推进；待统一安排迭代）
- **来源与目标**：v0.4.0 实际使用反馈：多页连续滚动时后续页面不触发；一二级菜单层级、分组和交互不统一；批注画笔颜色等属性应在右侧展开，而不是放在次级功能栏；设置页 UI 不统一且页面偏大；OCR 不依赖外部处理技能，应内置双层 PDF 构建与倾斜校正能力，默认仅 RapidOCR；PaddleOCR / MinerU 的设置位置偏下，需要重新思考设置页的信息架构。
- **研究边界**：以下 ISS-UX-11～16 为可领取任务卡。本轮只登记，不改产品代码、不发版。设计细节以 用户反馈与本机受控素材为准，统一交互逻辑，界面、图标和素材全部自主设计。
- **交付物**：六张任务卡及现状定位。
- **验收**：用户逐条反馈都有对应任务与路径；实施前先复核 v0.4.0 之后的代码位置是否变化。

### ISS-UX-11　多页文档连续滚动时后续页面不触发　[P0]

- **状态**：REVIEW（2026-12-31 已修复；2027-01-02 在已安装的 v0.4.1 真实可见 WKWebView 窗口以合成滚轮事件验证：5 页 `reference.pdf` 连续向下 1→2→3→4→5 每步页码与状态栏同步、后续页持续挂载、末页签名区真实绘制，向上滚回第 1 页亦正常；2 页值班记录简报同样正常。用户本人触控板手感仍待确认）
- **根因与修复**：v0.4.0 的 `usePointerZoom` 在阅读容器常驻非 passive `wheel` 监听；WebKit 因此把该容器的滚轮事件改为主线程同步处理，PDF.js 渲染新页期间主线程繁忙，滚轮事件排队，表现为连续滚动「不触发」。Chromium（含 Playwright WebKit）滚动管线复现均正常，与用户仅在原生应用看到的现象一致。改为 keydown 检测到 ⌘/Ctrl 时才临时挂载监听、keyup/失焦即移除，捏合仍走 gesture 事件。单测覆盖挂载/移除，缩放与连续滚动 e2e 22 项通过。
- **现象**：用户在 v0.4.0 阅读多页 PDF 时，连续滚动到后续页面「不会触发」——具体表现待复现：可能是后续页不渲染、当前页码不更新、或滚动事件未到达容器。用户未提供文件与窗宽，先按受控 fixture 复现。
- **当前代码线索**：`ReaderCanvas.tsx` 按视口中心线同步当前页并只渲染可见范围附近的页（`effectiveWindow` / `renderRange`）；ISS-RDR-01 已重建连续阅读虚拟化，但 `tests/e2e/char-reading.test.ts` 仍保留「滚到底页码/renderRange 不更新」的 characterization 探针且默认跳过。v0.4.0 新增的 `usePointerZoom`（修饰键滚轮缩放）与标题栏拖动留白都在滚轮事件路径上，需排除是否吞掉了普通滚动或改变了命中容器。
- **复现要求**：用 `tests/fixtures/rdr/continuous-20p.pdf`、`expert/reference.pdf` 与 300 页长卷，分别在 960/1280/1440px、单页/连续、默认倍率与高倍率下用真实滚轮事件滚动到底，记录当前页、renderRange、canvas 像素与状态栏；同时在真实 WKWebView 复现一次，因为 Chromium 全绿不等于原生滚动正常。
- **验收**：连续模式下滚轮与触控板滚动到任意页，页面按需渲染且当前页、页码输入框、缩略图高亮同步；首尾边界可达；缩放手势不吞掉普通滚动；修复后 characterization 探针转绿并纳入默认测试链。
- **交付物**：复现记录、根因、修复与 e2e（含真实 WKWebView 证据）。

### ISS-UX-12　一级/二级菜单层级、分组与快捷键统一　[P1]

- **状态**：REVIEW（2027-01-01：原生「前往」菜单实时可用状态已接通并在真实 WKWebView 验证，命令树对照表生成至 `docs/COMMANDS.md` 并由测试锁定；剩余把直接接线控件纳入命令目录）。原生菜单快捷键提示决定不做：accelerator 会让 macOS 菜单系统接管按键而不再送达 WebView，等于把快捷键处理迁到原生并绕过前端 `settingsOpen` 等守卫，隐藏窗口也无法发送真实按键验证，盲改有重复触发风险；快捷键仍由前端命令目录统一处理并在 `docs/COMMANDS.md` 标注）
- **现象与目标**：v0.4.0 的一级工具栏、「工具」弹出菜单（`.workflow-launcher__menu`，只列扫描与 OCR / 导出为图片 / 填写与签名三项）、批注次级工具条与 macOS 原生菜单（文件 / 编辑 / 视图 / 窗口 / 帮助）之间缺少统一规则：同类命令在不同层级重复或缺失，二级菜单的分组、命名、快捷键与图标风格不一致。用户要求建立统一、明确的一二级菜单命令模型。
- **研究要求**：结合用户反馈与 `docs/reference/reader-reference/` 本机素材，列出一棵完整的「菜单栏 → 顶部工具栏 → 上下文工具条 → 右侧属性栏」命令树，标明每个命令的层级、分组、快捷键与启用条件，再与本项目 `src/shared/app/commands.ts`、`ReviewModes`、`ReviewBar`、`src-tauri/src/lib.rs` 菜单构建逐项对账，得出差异表。
- **允许范围**：Toolbar、ReviewModes、ReviewBar、原生菜单、command catalog、DESIGN.md §10/§12；不新增未接通功能的入口，未实现项 fail-closed。
- **验收**：命令树与对照表经用户确认后实施；同一命令只在一个层级出现，二级菜单只在对应模式激活时出现，菜单/工具栏/快捷键三处命名与启用状态一致；原生菜单与前端命令 id 一一对应；e2e 覆盖菜单打开、选择、关闭与键盘导航。
- **交付物**：命令树对照表、DESIGN 规范修订、实现与回归。
- **阶段边界**：2027-01-01 已确认严格单入口；阅读/设置切片候选收敛原生阅读镜像、生产桥许可清单及顶栏缩放预设。文件入口、原生实时禁用状态、启动器焦点及 #112 属性栏接续处理；完成线仍需真实 E2E 和原生验收。直接必要扩展：ReadingShell、App、nativeMenuBridge、相关单测及 mixed-geometry E2E。
- **原生验证证据**（2027-01-01，隐藏 WKWebView 审计宿主，`main 04aa88c`，窗口全程不可见不聚焦）：通过只读回读 `MenuItem::is_enabled()` 断言四态全部成立——① 无文档时 `go-first-page` / `go-last-page` / `go-history-1..5` 全部禁用；② 打开文档后首页与末页启用、历史项仍禁用；③ 真实点击「下一页」产生一条浏览历史后，`go-history-1` 启用而 2–5 保持禁用；④ 关闭文档后全部重新禁用。启用状态逻辑由 NOT_VERIFIED 转为已验证，菜单灰显的视觉观感仍需人工确认。

### ISS-UX-13　批注工具属性在右侧属性栏展开　[P1]

- **状态**：REVIEW（2027-01-02 #117 合并 `2340637`，#112 关闭；隐藏 WKWebView 审计宿主验证：选择工具时右栏收起，选画笔后 `aside[aria-label="批注属性"]` 在右侧展开（left 1040、宽 240，含线宽、不透明度与颜色），切图章后属性随之切换，切回选择工具后收起；`main eded097` 复验通过。待用户实际手感与窄窗观感确认）
- **现象与目标**：画笔颜色、线宽、不透明度等属性目前放在批注次级工具条 `ReviewBar`（`ReviewTools.tsx` 的 `Palette`、笔宽/字号下拉、图章下拉）里，用户认为顶部只应保留工具本身，选中工具后在其右侧展开属性面板。现有形状工具已经有一个 `aside` 属性面板（线宽、实/虚线、不透明度、边框/填充色），可作为统一容器，但画笔、文本框、图章、高亮仍散落在工具条。
- **设计要求**：所有批注工具共用同一个右侧属性栏：选中工具时自动展开，切回选择工具时收起；属性随工具变化（高亮/下划线/删除线→颜色；画笔→颜色、线宽、不透明度；形状→边框、填充、线宽、线型、不透明度；文本框→字体大小、颜色；图章→图章内容与颜色）。属性值写入同一份 `style` 状态与 sidecar，不只在控件里保存；右栏出现时压缩阅读区而不移动工具栏，左右栏可同时打开；窄窗下属性栏可折叠为图标行。
- **允许范围**：ReviewTools、useReview、AnnotationOverlay 样式状态、Review.css、DESIGN.md §13。
- **验收**：每种工具的属性在右栏可见且立即作用于已有与新建批注；撤销/重做覆盖属性变更；另存 PDF 的颜色、线宽、透明度与右栏一致；960px 下无重叠；e2e 以 DOM bbox 与 PDF round-trip 验证。
- **交付物**：统一属性栏组件、样式状态合并、回归。
- **阶段候选**：统一属性域与当前阅读壳右栏、实际 PageMarks 创建入口已接续，默认/选中/只读及明确保存取消分离；未完成真实 Chromium 960px、原生窗口与最终集成验收。保留开放状态，不以合成 DOM 或 PDF 字典回读替代真实交互。

### ISS-UX-14　设置页 UI 统一与尺寸收敛，重排 OCR 服务设置　[P1]

- **状态**：REVIEW（2027-01-02 #116 合并 `f579cdc`，#111 关闭；隐藏 WKWebView 审计宿主在 1280×820 下验证设置面板宽 744px、深色按钮最低对比度 6.91、浅色 6.05，OCR 页三引擎单选卡片默认 RapidOCR 且本机路径字段就位；`main eded097` 复验通过。待用户在 960×640 与真实窗口下的观感确认）
- **现象与目标**：v0.4.0 设置面板 `width: min(960px, 100%)`，在 1280 窗口下占据大半屏幕，视觉偏重；各 section 的控件高度、分组标题、说明文字与间距不统一（常规、阅读、快捷键、OCR 服务、关于由不同时期迭代而来）。OCR 服务页先列四个 provider 的启用/端点/密钥，再往下才是「本机识别模块」目录与解释器，用户反馈 PaddleOCR / MinerU 设置位置偏下、不好找。
- **信息架构建议**：面板宽度收敛到约 720–760px 并按内容自适应高度；页面顶部为搜索/分类，左侧分类保持「常规 / 阅读 / OCR / 快捷键 / 关于」。OCR 页按使用顺序重排：① 识别引擎（RapidOCR 本机 / PaddleOCR / MinerU 单选卡片，默认 RapidOCR，每张卡片一行说明是否离线）；② 当前引擎的配置（本机只显示模型与 Python 环境状态，不暴露脚本目录；联网显示服务地址与钥匙串凭据）；③ 高级折叠区（自定义 Python 路径等）。引擎切换即保存为默认，不再有独立的「启用/默认」两处开关。
- **允许范围**：SettingsPanel 及 sections、settings/defaults.ts 的 provider 模型、CSS token、DESIGN.md §11。
- **验收**：设置页在 1280×820 与 960×640 下不遮挡主要阅读区且无需滚动即可看到当前引擎的主要配置；所有 section 的控件高度、标题层级、间距一致；OCR 三种引擎在首屏可见并可一键切换；旧设置迁移后默认引擎与凭据不丢；组件测试与截图对照。
- **交付物**：设置页设计稿、组件与样式收敛、迁移测试。

### ISS-UX-15　OCR 内置化：内置双层 PDF 与纠偏能力，默认仅 RapidOCR　[P1]

- **状态**：DONE（2026-12-31）
- **实施与证据**：`scripts/ocr/faropdf_ocr/` 内置 Python 包（skew/deskew/textlayer/rapid/models/runner，许可见 `scripts/ocr/LICENSE-MIT.txt`），Rust 以 `include_str!` 嵌入并在应用数据目录物化；解释器按设置 → Homebrew → /usr/local → PATH → 系统探测，`pip --target` 受管目录优先加入 PYTHONPATH；模型目录受管（可设置 `ocrModelDir`），RapidOCR 通过 `Global.model_root_dir` 从该目录加载。provider 收敛为 `rapidocr` / `paddleocr` / `mineru`，旧 provider 仅作历史映射；真实集成测试 `tests/e2e/builtin-ocr.test.ts`（4 项）与 Rust `full_ocr_pipeline_runs_builtin_rapidocr…` 通过；在全新目录安装运行库并下载模型后，整套运行时可用。
- **现象与目标**：v0.4.0 的本机 OCR 仍依赖外部处理目录和脚本，设置页也暴露外部目录与名称。本轮要求把需要的双层 PDF 构建、页面方向与倾斜校正及 RapidOCR 结果解析迁入 FaroPDF 自身，界面和文档不再出现外部依赖名称；默认引擎只保留 RapidOCR，PaddleOCR/MinerU 仅作为可选接口。
- **实现要求**：把内容流无损纠偏与只接受变直的校验、文字块排版与插入、RapidOCR 结果解析与引擎封装迁入 FaroPDF 内置模块，保留许可与仓内来源记录，并补充单元测试；Rust 侧不再探测外部目录，只在设置中保留可选的 Python 解释器覆盖；provider 模型收敛为 `rapidocr`（本机默认）、`paddleocr`、`mineru`，旧设置迁移时把默认引擎映射到 `rapidocr`；RapidOCR 不可用时给出安装提示并停止，不自动回退。
- **依赖**：与 ISS-UX-14 的设置重排同批实施；需确认迁入代码的许可允许并入本项目许可（LicenseRef-FaroPDF-Source-Available）。
- **验收**：全新机器无需安装外部处理技能即可完成按页识别、纠偏与双层 PDF 生成；代码、界面与公开文档不出现外部技能名或旧 OCR 工具入口；合成扫描件 e2e、旋转/倾斜页样例与取消用例通过；升级后旧设置不会导致面板不可用。
- **交付物**：内置模块与许可记录、provider 收敛、迁移与回归。

### ISS-UX-16　首次 OCR 的模块下载：引导、进度、校验与离线安装　[P1]

- **状态**：REVIEW（2026-12-31 已实现；2027-01-01 隐藏 WKWebView 隔离实测下载三份模型并校验通过，发现并修复完成后按钮不解锁的竞态（#120）；2027-01-02 在 `main eded097` 以无 rapidocr 的干净 venv 作为解释器完整走通 pip 锁定版本安装 → 三模型下载校验 → 36 秒后自动解锁，未点「重新检查」；待用户在真实机器上的首次安装体验确认，本地文件导入界面与镜像地址字段仍未实现）
- **实施与证据**：Rust `ocr_setup.rs` 提供环境检查与安装任务：`pip install --target <应用数据>/ocr/python/` 安装 rapidocr/onnxruntime/pymupdf/pillow（解析 pip 输出显示当前包），`curl -C -` 断点续传下载三份模型到 `.part`，校验大小与 SHA-256 后原子改名；`ocr_setup_poll` 返回阶段、当前项、已下载/总字节，`ocr_setup_cancel` 终止子进程并保留断点。面板引导卡列出运行库与模型大小，点击才开始，下载中显示百分比与暂停，失败后「重试并继续」。组件测试覆盖未就绪拦截、开始、进度、完成解锁；用与 Rust 相同的命令实测 `pip --target` 空目录安装与 ModelScope 下载校验。离线安装：设置中可指定模型目录；未实现本地文件导入界面与镜像地址字段（见剩余范围）。
- **现状与目标**：RapidOCR 3.9.2 在首次识别时自行从 ModelScope 下载 ONNX 模型到 Python 包目录，没有任何界面提示：默认中文配置需要检测模型 `PP-OCRv6_det_small.onnx`（约 9.5 MB）、识别模型 `PP-OCRv6_rec_small.onnx`（约 20 MB）与方向分类器 `ch_ppocr_mobile_v2.0_cls_mobile.onnx`（约 0.6 MB），加上 pip 安装 `rapidocr`、`onnxruntime`、`opencv-python`、`numpy` 等运行依赖（数十到上百 MB）。用户在 v0.4.0 里只会看到「识别进行中」很久没有反馈，失败时也只有一行错误。目标：首次使用时明确告知需要下载什么、多大、从哪里来，展示下载与安装进度，可取消、可重试、可校验，并支持离线安装。
- **设计要求**：
  - 触发：OCR 面板打开时做环境检查（Python 解释器、`rapidocr`/`onnxruntime` 可导入、三个模型文件存在且 SHA256 匹配）。缺任何一项时，面板顶部出现状态卡「首次使用需下载识别模块（约 xx MB）」，列出每一项与大小，并说明模型只下载一次、识别在本机离线完成、不上传文档。点击「下载并安装」才开始，不自动静默下载。
  - 进度：复用现有 OCR 任务队列新增 `setup` 阶段（`downloading` / `installing` / `verifying`），逐项显示已下载/总字节、当前文件名与速度；下载由 Rust 侧执行（`reqwest` 流式写入临时目录，支持 Range 续传），完成后校验 SHA256 再原子移动到模型目录；pip 依赖安装通过子进程并解析进度。整个过程中阅读、批注、其他标签不受影响，可随时取消并清理半成品。
  - 失败与重试：网络中断、校验失败、磁盘不足、权限不足分别给出可操作的提示；已完成的文件不重复下载；「重试」从断点继续。
  - 离线与自定义：设置里提供「模型目录」与「从本地文件安装」入口，允许用户指定已下载的 `.onnx` 文件或离线包；企业/无网环境可预置模型目录后直接使用。
  - 模型来源：优先使用 RapidOCR 官方 ModelScope 地址；若该地址不可达，提供可配置的镜像地址（设置中），并在下载前显示最终 URL。
- **允许范围**：Rust 新增模块下载命令与队列阶段、`ReaderOcrPanel` 的状态卡与进度 UI、设置页「模型目录/离线安装」、`faropdf_pdf_processor_bridge.py` 的环境检查报告、相关测试与 DESIGN。
- **验收**：全新机器（无 rapidocr、无模型）首次打开 OCR 面板看到引导卡且不会自动联网；点击下载后三项模型与依赖逐项显示进度，可取消并从断点续传；校验失败的文件不会进入模型目录；完成后同一面板直接开始识别且不再提示；断网/代理错误可见并可重试；离线安装后 `rg` 环境检查通过且不发起网络请求；模型与依赖就绪的机器不出现引导卡。
- **交付物**：模块下载命令、setup 阶段与进度 UI、引导卡与设置入口、真实下载与本机 HTTP fixture 的集成测试。

### ISS-UX-18　应用内真实升级链路验证　[P1]

- **状态**：TODO（GitHub #133；2027-01-02 登记；可云端领取，需本机安装目录隔离的验证宿主）
- **背景**：v0.4.1 发布后真机只验证了「已是最新版本」分支（DEC-229）。「发现新版本 → 下载 → 验签 → 替换 → 重启 → 数据兼容」这条链路，包括 v0.4.0 在内，从未在任何版本上真实验证过；本机两次安装均为覆盖安装。release-workflow `updater-hotfix.md` 要求逐阶段留证。
- **目标**：建立可重复的升级验证流程，并在下一次有新版本可用时跑通；若发现缺陷则修复。
- **实施要求**：
  - 用隔离安装目录与隔离数据根（`FAROPDF_AUDIT_DIR` 或等效机制）放一份旧版 `.app`，不改 `/Applications`，不扫真实 HOME。
  - 用本机 HTTP fixture 提供受控 `latest.json` 与候选包（签名用测试密钥对，公钥写进验证宿主配置），分别模拟：有新版本、签名不匹配、下载中断、prepare 失败。
  - 按阶段记录：检查 → 下载字节与 SHA → 验签 → prepare/备份 → 替换 → 重启后版本与数据 → 失败时旧 bundle 与数据可恢复。
  - 若暴露产品缺陷（例如 helper 未回收、备份不完整），在独立 PR 修复并补 Rust/前端测试。
- **验收**：每阶段有结构化报告与退出码；成功路径替换后二进制哈希与候选一致、用户设置与批注逐字节保留；三类失败注入均能恢复且错误在界面可见。真实公开 Release 的升级由用户在下一个版本确认。
- **非目标**：不改 updater 协议与公钥；不公证；不在本任务内发布新版本。

### ISS-UX-19　首次 OCR 模块安装的分平台验证与 CI 覆盖　[P2]

- **状态**：CI 候选已实现（GitHub #134；2027-01-02）；三平台 × 四解释器共 12 组合实际 CI 全部 NOT_RUN，未达到验收，不关闭任务。
- **背景**：#126 把 pip 直接依赖精确锁定并按 Python 版本与 Intel macOS 分档，但只在 macOS arm64 + Python 3.14.7 实测过（DEC-228）。Windows、Intel macOS、Python 3.10 及以下分档均为 NOT_VERIFIED；现有 Rust CI 只跑 ubuntu-24.04。
- **目标**：让首次安装链路在受支持的平台/解释器组合上可重复验证，分档选择有机械证据。
- **实施要求**：
  - 新增 CI workflow（`ocr-setup-matrix.yml`），矩阵至少含 windows-latest、macos-15-intel、macos-15（arm64），Python 3.9/3.10/3.11/3.14 各取代表组合；用 `ocr_setup.rs` 同一份 `PIP_PACKAGES` 列表（从源码解析或导出，禁止在 workflow 里复制粘贴版本号）执行 `pip install --target` 到临时目录，并校验 `rapidocr`、`onnxruntime`、`pymupdf`、`pillow` 可导入且版本与锁定一致。
  - 用 `scripts/ocr/fetch_models.py` 下载三份模型并校验 SHA-256，证明模型源在各平台可达。
  - 任一分档无 wheel 或安装失败时 CI 红灯，并在 PR 里调整分档（不在 CI 里静默跳过）。
- **候选实现**：新增 `.github/workflows/ocr-setup-matrix.yml`，仅相关 OCR 源/CI 脚本变化的 main push/PR 触发；12 组合全部保留，失败不停止其他组合。CI 辅助脚本解析 Rust 原数组并用同一 pip 环境标记计算目标版本；公共 PyPI wheel-only 临时安装，独立解释器不借用全局 site-packages，验证目标目录导入及实际版本，再单独下载官方清单三份模型并复核大小和 SHA-256。wheel-only 是 CI 对缺 wheel 锁定的附加约束，不改变运行时安装策略。
- **已知待核缺口**：PyPI [onnxruntime 1.23.2 官方发行文件](https://pypi.org/project/onnxruntime/1.23.2/#files) 的 Intel macOS wheel 不含 CPython 3.14；现有 Rust 分档会选该版本，预期这一组合因缺 wheel 红灯（尚非实际 CI 结果）。不得静默排除或自动更新锁定版本；需明确分档决策后才能验收。其余组合能否安装、导入及下载尚未实际验证。
- **验收**：矩阵全绿；`PIP_PACKAGES` 与 workflow 用例同源（修改一处另一处自动跟随，由测试锁定）；把实际跑过的组合写回 DEC-228。
- **非目标**：不跑真实 OCR 识别；不改运行时 Python 包。

### ISS-UX-20　OCR 离线安装：本地模型导入与自定义镜像　[P2]

- **状态**：TODO（GitHub #135；2027-01-02 登记；可云端领取）
- **背景**：ISS-UX-16 的设计要求含「从本地文件安装」与「可配置镜像地址」，当前只实现了「模型目录」字段（`ocrModelDir`）；无网/企业环境只能手工把三份 `.onnx` 放进目录，且下载源固定为 ModelScope。
- **目标**：提供不联网也能完成首次安装的路径，以及在 ModelScope 不可达时切换镜像的能力。
- **实施要求**：
  - 设置页 OCR › 高级：新增「从本地文件安装」入口（原生文件多选，限定 `.onnx`），按清单 `bytes` + `sha256` 校验后原子移动到模型目录；校验失败不落盘并给出明确错误。
  - 新增「模型下载地址前缀」字段（默认空 = ModelScope 官方地址），下载前在卡片上显示最终 URL；前缀只接受 `https://`，拒绝含凭据的 URL。
  - Rust 侧新增 `ocr_setup_import_models` 命令与单测（正确文件、错误哈希、错误大小、越界文件名、目标已存在时不覆盖）。
  - 两个新字段进入 settings schema 与迁移测试，旧设置无字段时默认行为不变。
- **验收**：断网环境下用本地三份文件完成安装并 `ocr_setup_status.ready == true`；镜像前缀生效且卡片 URL 与实际请求一致；组件测试覆盖导入与镜像 UI；文档更新 DEC-228 与 CHANGELOG。
- **云端候选边界（2027-01-02）**：原生多选由 Rust 命令内发起，不接受前端传入磁盘路径；固定三份清单名称与完整字节数、SHA-256 验证后才提交，新文件以同文件系统 no-clobber 原子落盘，普通提交失败回退本批新增文件。模型源文件不删除、不上传；不将选中文件的路径保存为设置。仅持久化无凭据、无查询和片段的 HTTPS 前缀（留空仍为官方清单），安装卡片始终显示完整三份模型的初始请求 URL（即使当前缺失字节估计为零）；官方与自定义镜像都必须逐项核对完全一致的回执才启动下载，重新校验后变化的缺失集合不能引入未展示的请求地址，重定向限定 HTTPS。Python 运行库必要时仍需另行安装。
- **云端验证**：锁定共享依赖直接 TypeScript 检查 0 退出，合成 settings/组件完整 URL 回执复审三文件 49/49 通过（含零/部分缺失、官方/镜像、过时回执拒绝及不完整清单禁用）；锁定 Rust 1.101.0 Linux x86_64 隔离 GTK/WebKit cargo check 退出 0（7.62s，28 项既有警告），独立合成 Rust 源码夹具 7/7（四项原子无覆盖/普通失败回退，三项镜像及完整回执验证），Vite 生产构建完成（21.48s，原分包警告）。Rust／真机／真实模型验收不得由合成组件测试替代。整批提交在进程崩溃、外部并发写入或回退 I/O 失败时不保证文件组原子性，保留 TODO；隐藏 WKWebView 文件选择、真实三份模型导入及离线 ready、镜像实际网络请求均 NOT_VERIFIED。
- **非目标**：不做离线 pip 包安装；不做多模型源聚合。

### ISS-UX-21　直接接线控件纳入命令目录　[P2]

- **状态**：REVIEW 候选（GitHub #136；原生菜单四态 WKWebView 隐窗复验 NOT_VERIFIED，未关闭）
- **背景**：原 `docs/COMMANDS.md` §2.1 实际列出 17 行（任务最初称 14 个）在 `Toolbar.tsx` / `DocumentTitlebar.tsx` 直接绑定行为、尚无 `AppCommandId` 的控件（书签、历史、翻页、页码、缩放、视图模式、旋转等）。这使命令树的「同一命令只在一个层级出现」与启用条件一致性无法机械校验。
- **目标**：把这些控件接入 `src/shared/app/commands.ts` 命令目录，让启用条件、快捷键与命名只有一处定义。
- **实施要求**：
  - 为每个控件补 `AppCommandId`、`enabled` 谓词与快捷键声明；Toolbar 改为从目录渲染或至少从目录读取启用条件，删除散落的 `disabled=` 手写判断。
  - 原生菜单与前端命令 id 保持一一对应；不新增 accelerator（DEC：原生接管按键会绕过前端 `settingsOpen` 守卫）。
  - 更新 `docs/COMMANDS.md` 生成器与锁定测试，§2.1 清空；e2e 覆盖每条命令的启用/禁用状态与触发。
- **验收**：命令目录测试断言原表 17 行（及实际大小选项）全部有 id 与启用谓词；COMMANDS.md 不再有「未进命令目录」小节；现有 22 项缩放/翻页 e2e 与原生菜单四态隐窗验证不回归。
- **非目标**：不改快捷键绑定本身；不新增功能。

- **候选实施**：17 行全部补入现有命令目录，并登记已实际出现的「实际大小」选项。复用原 ID，8 个缺失 ID 单独注册；生产控件从目录读取真实启用谓词。已有阅读操作、工作流确认、书签 sidecar 以及快捷键监听保持不变。原生菜单许可清单和 Rust 代码均未修改。
- **边界**：标签页关闭包括空白及加载中标签，忙碌时禁用；新建标签不需要文档。既有空白工作区及原生文件入口保留。无文档时文档工具不出现；更多工具按钮与原有工作流选择确认分开，不改变任务执行。
- **未关闭条件**：实际新产物的 macOS WKWebView 隐窗菜单四态复验以及适用的原生编译门禁仍需完成。

### ISS-UX-22　联网 OCR 真实 provider 调用验证　[P2]

- **状态**：TODO（GitHub #137；2027-01-02 登记；需用户提供测试凭证或在有凭证的机器执行；云端可做协议层）
- **背景**：PaddleOCR / MinerU 派发只经本机 HTTP fixture 验证（含 #128 的 stdin 配置与表单注入防护），从未对真实服务调用；ISS-UX-07 与 DEC-229 均标 NOT_VERIFIED。
- **目标**：在不写入真实凭证到仓库的前提下，验证真实 provider 的成功、鉴权失败、超时与大文件路径。
- **实施要求**：
  - 提供一个仅本机运行的验证脚本（读环境变量里的 endpoint/key，不落盘、不打印），对 PaddleOCR 与 MinerU 各跑：小 PDF 成功并产出可解析双层 PDF、错误 key 返回可读错误、超时被 `--max-time` 截断且不留半成品、取消能终止 curl。
  - 脚本与结果模板入库，凭证不入库；把「实际跑过的 provider、日期、结果」写回 DEC。
  - 若协议与 fixture 不一致（字段名、返回结构），修 `ocr_dispatch.rs` 并补 fixture 测试。
- **验收**：两家 provider 各至少一次真实成功记录（可由用户在有凭证的机器执行后回填）；四类异常路径有结构化结果；仓库无凭证。
- **非目标**：不默认开启联网 OCR；不改上传前逐次确认流程。

### ISS-UX-23　rapidocr 传递依赖哈希锁　[P3]

- **状态**：TODO（GitHub #138；2027-01-02 登记；可云端领取）
- **背景**：DEC-228 只锁定了直接依赖版本，`rapidocr` 的传递依赖（opencv、numpy、onnxruntime 的平台轮子等）仍由 pip 解析；`--require-hashes` 需要整棵依赖树的全平台哈希锁，当时未落地。
- **目标**：让首次安装的 Python 运行库字节级可复现。
- **实施要求**：
  - 用 `pip-compile --generate-hashes` 或 `uv pip compile` 生成覆盖 macOS arm64/x86_64、Windows x64、Linux x64 与 Python 3.9–3.14 的锁文件（按平台/版本拆多个文件亦可），提交到 `scripts/ocr/locks/`。
  - `ocr_setup.rs` 的 `run_pip` 改为 `pip install --require-hashes --no-deps -r <lock>`，按 `sys_platform`/`platform_machine`/`python_version` 选锁；`PIP_PACKAGES` 常量退役或改为从锁文件派生，保持现有测试同源。
  - CI（ISS-UX-19 的矩阵）在 `--require-hashes` 下全绿。
- **验收**：连续两次干净安装得到的 `site-packages` 文件哈希清单一致；锁文件有生成脚本与更新说明；DEC-228 的残余风险关闭。
- **非目标**：不升级依赖大版本；不改模型清单。

### ISS-UX-24　打开性能：真实链路埋点量化与基线　[P1]

- **状态**：TODO（GitHub #148；2027-01-02 登记；可云端领取量化段；优化项待基线数据后再派）
- **背景**：用户反馈大文件打开慢。现有打开链路没有任何计时埋点。ISS-PERF-01 的 CORE-08 观察指出 `read_pdf_file_from_path` 把整个 PDF 以 JSON 数字数组经 IPC 传给前端，300 页判决的表示成本是源字节的 3.44 倍，但**从未测过真实时延、IPC 字节与峰值内存**，不能据此下结论。仓库已有 `tests/fixtures/legal-corpus/` 四份样张（5/40/60/100/300 页）与 `tests/fixtures/perf/README.md`。
- **目标**：在真实 WKWebView 链路上建立可重复的打开性能基线，定位时间花在哪一段，再决定优化项。
- **交付物**：
  1. 埋点：在「选择文件 → Rust 读盘返回 → 前端构造 Uint8Array → pdfjs getDocument 完成 → 首页 canvas 有墨迹 → 首页文字层可交互」六个节点打 `performance.mark`，用现有 `[FaroPDF]` console 诊断行输出，release 构建可见。
  2. 采集脚本：隐藏 WKWebView 审计宿主（复用 `原生隐窗` 机制）对四份样张各跑 3 次，输出每段 p50/p95、IPC 实际字节（Rust 侧记录序列化后长度）、峰值内存（`performance.memory` 不可用时标 NOT_AVAILABLE）。Chromium 跑同一脚本作为对照。
  3. 报告写入 `docs/DECISIONS.md`，按段排序给出前三项瓶颈，每项附「证据 → 候选优化 → 预期收益 → 风险」。
- **验收**：脚本可在干净环境重复运行且结果方差 < 20%；基线表覆盖四份样张；优化建议全部有数据支撑。
- **非目标**：本卡不改任何产品代码路径（埋点除外）；不做优化。优化项由本地 Agent 按基线拆成独立 Issue。
- **依赖**：无。ISS-PERF-01 其余验收项等本卡结论。

### ISS-UX-25　默认视图被缩放预设劫持为单页　[P0]

- **状态**：TODO（GitHub #149；2027-01-02 登记；可云端领取）
- **基准**：main `11c4e2a`；用户在 v0.4.1 真实卷宗上复现。
- **根因（已核实）**：`src/modules/reader/viewMode.ts` 的 `applyZoomPresetId` 把 `fit-page` 硬编码返回 `viewMode: "single"`；同时 `settings.defaults.fitPageOnOpen` 默认 `true`，打开文档时走 `fitPagePending` 路径。两者叠加导致**默认打开即单页**，用户必须用左右翻页，与 `defaultViewMode: "continuous"` 的设置自相矛盾。`fit-width` 同样会把模式切成 `fit-width`，使「连续/单页/双页」这个三态与「适合宽度/适合整页」两个缩放预设混在同一个枚举里。
- **设计决策（本地已定）**：阅读模式（连续 / 单页 / 双页）与缩放预设（适合宽度 / 适合整页 / 固定倍率）是两个正交维度，必须解耦：
  - `PdfViewMode` 只保留 `continuous | single | double`；
  - 新增 `ZoomMode = "fit-width" | "fit-page" | "custom"`，与 `zoom` 一起存在文档状态里；
  - 「适合整页」= `ZoomMode: fit-page` + 保持当前阅读模式；「连续 + 适合整页」是合法且默认的组合（每页缩放到视口高度，纵向连续滚动）；
  - 打开文档时：阅读模式取会话 → 设置默认 → `continuous`；缩放取会话 → 设置默认 → `fit-page`。默认即「连续 + 适合整页」。
- **允许修改**：`src/shared/pdf/types.ts`、`src/modules/reader/viewMode.ts`、`readerState.ts`、`useReaderController.ts`、`ReaderCanvas.tsx`（测量与布局）、设置页阅读 section 的默认视图选项、相关单测与 e2e、`docs/DESIGN.md` §3、`docs/ARCHITECTURE.md` 数据流、会话迁移（旧 `viewMode: "fit-width"` 会话映射为 `viewMode: "continuous" + zoomMode: "fit-width"`）。
- **验收**：
  - 新建会话默认 `continuous + fit-page`，上下滚动可连续经过多页；
  - 选「单页」后上下滚动翻页、不连续；选「双页」同理；「适合整页」不再改变阅读模式；
  - 旧会话（`viewMode: "fit-width"` / `"single"`）迁移后行为与迁移前视觉一致；
  - 单测覆盖预设 × 模式全组合；e2e 在 Chromium 与隐藏 WKWebView 各跑一次「打开 → 连续滚 3 页 → 切单页 → 切回连续」。
- **非目标**：不改快捷键绑定；不改工具栏布局（由 ISS-UX-29/30 处理）。

### ISS-UX-26　设置面板固定尺寸与「最近文件」归属　[P1]

- **状态**：TODO（GitHub #150；2027-01-02 登记；可云端领取）
- **基准**：main `11c4e2a`；用户在 v0.4.1 真实窗口复现。
- **现象与根因**：
  1. `SettingsPanel.css` 的 `.settings-overlay__panel` 注释写明「内容决定高度」，只有 `max-height`，没有固定 `height`；五个 section 内容高度不同，切换分类时面板整体跳变。
  2. 「最近文件」渲染在 `GeneralSection.tsx`，与界面语言、外观等偏好混在一起。
- **设计决策（本地已定）**：
  - 面板固定为 `744 × 600`（窗口小于此则 `calc(100% - 32px)`），内容区独立滚动，标题与导航永远不动；切换分类时外框零位移。
  - 「最近文件」从「常规」移出，作为欢迎页（未打开文档时）的一个区块，放在拖放区下方，列最近 5 份，带「清除最近」。设置页不再出现最近文件。
- **允许修改**：`SettingsPanel.css`、`SettingsPanel.tsx`、`GeneralSection.tsx`、欢迎页组件（`Welcome*`）、相关组件测试与 e2e、`docs/DESIGN.md` §9 空态与 §11。
- **验收**：组件测试断言五个 section 切换时 `getBoundingClientRect()` 的 `top/height` 完全一致；欢迎页显示最近文件且能打开、能移除、能清除；设置页搜索「最近」无结果。
- **非目标**：不改 section 内容本身（关于页见 ISS-UX-27）。

### ISS-UX-27　关于页信息编排参照 Folia 重排　[P2]

- **状态**：TODO（GitHub #151；2027-01-02 登记；可云端领取）
- **基准**：main `11c4e2a`。
- **参照**：同机 Folia 仓库 `src/components/settings/AboutSection.tsx`（v0.8.6，用户自有项目，非公开依赖）。云端 Agent 读取本机路径不便，本地已提炼要点写入本卡，**不要求访问该路径**。
- **Folia 的编排要点**：① 顶部产品块：54px 图标 + 产品名 + 一句定位；② 独立信息面板（`about-info-panel`），每行左标签右值：版本号一行；「更新」一行左侧状态文案、右侧操作区（自动更新开关 + 「检查更新」按钮，下载失败时多一个「重试下载」）；③ 反馈区：文本框 + 「复制并打开 issue」+ 「另存为 Markdown」兜底；④ 作者/链接放在产品块或页脚，不与版本信息抢位置。
- **FaroPDF 现状问题**：版本与更新状态用 `description list` 右对齐漂在卡片里；「检查更新」「官网」「GitHub 仓库」「值班记录」四个按钮平铺一行，主次不分；作者 + 微信公众号二维码占了一大块。
- **交付物**：按 Folia 结构重排 `AboutSection.tsx`：产品块 → 信息面板（版本 / 更新行含开关与主按钮）→ 链接行（官网、仓库、值班记录为次级链接样式）→ 反馈区（复用 Folia 的「预填 issue + 另存 Markdown」两段式，issue 模板指向本仓库）→ 页脚作者一行（含公众号入口折叠为链接，不再常驻大二维码）。点阵风格沿用现有 token。
- **验收**：组件测试覆盖更新状态四态（检查中 / 最新 / 有新版本 / 失败）与反馈两路径；1280×820 下关于页无滚动；截图对照 Folia 结构逐块存在。
- **非目标**：不改更新服务逻辑；不做微信扫码。

### ISS-UX-28　PaddleOCR / MinerU 接入用户本地部署服务　[P2]

- **状态**：TODO（GitHub #152；2027-01-02 登记；可云端领取）
- **背景**：用户指出 PaddleOCR 与 MinerU 都有本地部署形态（PaddleOCR 本地 Python 推理服务、MinerU 本地 `magic-pdf` 服务），希望像 RapidOCR 一样能接入本机模型。当前 provider 模型把二者视为纯云端接口：`requiresNetworkConsent: true`，endpoint 校验虽已允许 `http://127.0.0.1`（`providerSecurity.ts`），但没有「这是本机服务」的表达，也没有连通性检测。
- **设计决策（本地已定）**：
  - provider 配置新增 `deployment: "cloud" | "local"`（默认 `cloud`，迁移时按 endpoint 是否 loopback 推断）；
  - `deployment: "local"` 时：卡片文案改「本地服务」、`requiresNetworkConsent` 视为 false（不出上传确认）、endpoint 默认填该引擎常见本地端口（PaddleOCR `http://127.0.0.1:8080`、MinerU `http://127.0.0.1:8888`，仅为默认值可改）；
  - 设置页每个 provider 卡片加「检测连接」按钮：Rust 新增 `ocr_probe_provider` 命令，对 endpoint 发轻量请求（GET 健康路径或 OPTIONS，3 秒超时），返回 `reachable / wrong-path / timeout / refused` 四态与耗时；结果只用于提示，不自动改配置；
  - 本地服务的请求体与云端完全相同（`/ocr/pdf`、`/mineru/ocr`），用户若用官方本地服务需自行对齐路径，卡片上显示最终请求 URL。
- **允许修改**：`src/shared/ocr/types.ts`、`providerSecurity.ts`、`defaults.ts`（迁移）、`OcrProviderSection.tsx`、`src-tauri/src/ocr_dispatch.rs` 或新 `ocr_probe.rs`、`lib.rs` 命令注册、相关单测与 e2e、`docs/ARCHITECTURE.md`。
- **验收**：迁移测试覆盖旧设置 → `deployment` 推断；本机起一个回环 HTTP fixture 分别模拟四态，前端显示对应文案；`deployment: local` 时 OCR 任务不弹上传确认；`privacy_check` 通过。
- **非目标**：不在应用内安装或管理本地模型；不改云端 provider 协议。

### ISS-UX-29　工具栏信息架构重构　[P0][TODO]

- **状态**：TODO（GitHub #162，与 ISS-UX-30 同 PR；2027-01-02 用户指示「按之前的调研贴近实现」后定稿，DEC-234；等 #143 命令目录与 #157 阅读模式解耦合并后开工）
- **依据（本机调研素材，不上传）**：`docs/reference/reader-reference/` 的 `measurements.json` L3 五段几何、`captures/cropped/G01-read-default-a.png` 与 `N-CROP-L3-search-a.png`、`state-matrix.md`、`acceptance-contract.md`。2026-07-30 用户已明确不要求像素级复刻，目标是信息架构、模式语义与面板联动一一对应。
- **参照实测（1280 逻辑宽）**：L3 高 40pt，五段从左到右：
  - navigation：x=8，宽 108，**三个图标**——① 侧边栏（面板 + 列表线）② 页面整理（四格）③ 大纲/书签（两栏列表）；
  - zoom：x=128，宽 150——「48% ▾」下拉 + 「− / +」步进；
  - workflows：x=314，宽 618——**五个一级模式**：`A 批注`、`T 编辑`、`导出`、`填写和签名`、`扫描和文本识别`，之后是「＋」；
  - collaboration：x=946（本项目无对应功能，不做）；
  - search：x=1053，宽 219——唯一搜索框。
  - **没有**：打开文件按钮、页码、翻页、视图模式下拉、旋转、适合整页按钮。页码在状态栏；视图模式在「布局」或 View 菜单。
- **FaroPDF 目标结构**：
  - 第一行（标签行 40px）：系统窗口按钮区 → 文档标签 → 「＋」（新建标签页）→ 拖动区 → 设置。无文件按钮。
  - 第二行（L3，40px），按参照五段：
    1. **navigation**：三个图标按钮——「侧边栏」（切换 L5a 主侧栏，顶部用分段控件切 缩略图 / 大纲 / 书签 / 批注 四个分区）、「页面整理」（进入 pages 独立状态，与 edit 独立）、「大纲/书签」（直接打开 L5a 并定位到大纲分区；已有书签时优先书签）。
    2. **zoom**：当前倍率下拉（含 适合宽度 / 适合整页 / 50 / 100 / 150 / 200 / 300%）+ 「−」「+」。**不放**视图模式。
    3. **workflows**：五个一级模式，单选互斥，激活态有底色。点击模式 → 挂载对应 **L4 上下文工具条（约 43px）** 与必要的右栏；再次点击或 Esc 退出回 read。`T 编辑` 当前无实现：**保留入口但 fail-closed 禁用**，悬停提示「编辑功能即将推出」，不进入假编辑态（沿用 ISS-NEW-T 既有决策）。
       - 批注 → L4：选择/高亮/下划线/删除线/画笔/形状/文本/图章；属性在右栏（ISS-UX-13 已落地）。
       - 导出 → L4：页面图片 / 填写结果另存 / 批注扁平化 / 文本层；全部 PDF 另存归「文件」菜单，不在此。
       - 填写和签名 → L4：表单字段列表 / 文字签名 / 图形签名 / 扁平化另存。
       - 扫描和文本识别 → L4：增强扫描 / 裁剪 / 方向校正 / 识别文本（5 项，与参照一致）；右侧 OCR 面板（ISS-UX-16 已落地）。
    4. 「＋」：新建标签页（与第一行「＋」同命令；参照把它放 L3，本项目两处都保留会重复，**只保留第一行标签行的「＋」**，L3 不放）。
    5. **search**：唯一全文搜索框，结果在 L5b 右栏（240px）。
  - **迁出顶栏的控件去向**：页码 + 翻页 → 状态栏页码段可点击展开（ISS-UX-30）；视图模式（连续/单页/双页）→ 「布局」下拉放进 navigation 第三位 **或** 原生「视图」菜单——按参照，缩放下拉旁不放，放原生菜单并给 ⌘1/⌘2/⌘3；旋转 → 原生「视图」菜单；缩略图/书签/历史 → 侧边栏分区与原生「前往」菜单。
- **允许修改**：`Toolbar.tsx/.css`、`ReviewTools.tsx`、`AppShell.tsx`（L3/L4 挂载与行数）、`Sidebar.tsx`（分段控件）、`StatusBar.tsx/.css`（页码可点击）、原生菜单 `native_menu.rs`、命令目录 `commands.ts`、相关 e2e、`docs/DESIGN.md` §3/§10、`docs/COMMANDS.md`。
- **验收**：
  - 几何：1280×820 下 L3 五段 x 坐标与参照偏差 ≤ 16px（navigation ≤ 120 宽、zoom 起点在 120–136、workflows 起点在 300–330、search 右对齐宽 210–230）；
  - 行为：五模式单选互斥，激活挂载 L4，Esc 退出；`T 编辑` 禁用且不进入假态；
  - 顶栏不含页码/翻页/视图模式/旋转/打开文件；
  - 阅读区高度 ≥ 现状 + 40px（无模式激活时）；
  - 命令目录测试全覆盖；原生菜单四态隐窗验证不回归；Chromium + 隐藏 WKWebView 各一次五模式切换 e2e。
- **非目标**：不实现编辑引擎；不做 collaboration；不改快捷键绑定；不做像素级视觉复刻。
- **依赖**：#143（命令目录）与 #157（阅读模式解耦）先合并。

### ISS-UX-30　顶栏瘦身　[P1]

- **状态**：TODO（2027-01-02 登记；依赖 ISS-UX-29 决策与 #143 合并；可云端领取）
- **目标**：按 ISS-UX-29 定稿执行顶栏瘦身：L3 收敛为参照五段，无模式激活时不渲染 L4，阅读区高度 ≥ 现状 + 40px；页码 + 翻页迁到状态栏页码段（点击原位展开输入与前后翻页，失焦收起，⌘L 聚焦同一输入）；视图模式与旋转迁到原生「视图」菜单（⌘1/⌘2/⌘3 切连续/单页/双页）。与 ISS-UX-29 可同一 PR 实施，本卡只负责「迁出」部分的验收。
- **允许修改**：`Toolbar.tsx/.css`、`ReviewTools.tsx`、`AppShell.tsx`（布局行数）、`StatusBar.tsx/.css`（页码段可点击展开）、原生菜单（视图模式迁入）、相关 e2e 与 `docs/DESIGN.md` §3/§10、`docs/COMMANDS.md`。
- **验收**：1280×820 下阅读区高度增加 ≥ 40px；状态栏页码段点击展开输入、输入跳页、失焦收起，⌘L 聚焦同一输入；所有迁出控件的命令仍可从快捷键或菜单到达，命令目录测试全覆盖；原生菜单四态隐窗验证不回归。
- **非目标**：不改阅读内核。

### ISS-UX-31　《索拉里斯星·值班记录》贴近索拉里斯星本身的气质　[P2]

- **状态**：TODO（GitHub #160；2027-01-02 登记；可云端领取；最终观感由用户确认）
- **用户反馈（原话要点）**：希望版本简报更贴近索拉里斯星本身的风格。「新增、调整、修复」这种语气可以向科幻片靠近——索拉里斯星的主角就是一天一天记日志。封面右侧的图标也可以调整：那颗星球几乎全是海，整个星球是一个实体，不该画成带环的土星样子。
- **现状（本地已核实）**：`config/releaseLog.ts` 在 Vite 构建时从 CHANGELOG 生成 PDF。封面用点阵球 + 70 个点组成的椭圆轨道环（视觉上接近土星）；分节标题固定映射 `Added→新增 / Changed→调整 / Fixed→修复 / Security→安全`；条目正文原样搬 CHANGELOG 句子；封面副题「本次更新 · 版本实况」，页脚「索拉里斯星观测站 · FaroPDF / x.y.z」。ISS-UX-09 既有约束仍有效：原创、不取用小说或影片的文字/角色/美术素材；内容可选择、搜索；示范页不引用真实案件数据。
- **设计方向（本地拟定，交云端实施）**：
  1. **封面图形**：去掉轨道环。改为「海洋行星」——用点阵画一颗表面有流动波纹的球体（点的大小/透明度按两三个叠加正弦场起伏，暗示潮汐与涌动），球体边缘用稀疏的点淡淡晕开，表达「星球被海洋包裹、边界在呼吸」。配色沿用钴蓝 token，不新增色相。保持原创，不模仿任何电影海报。
  2. **口吻**：CHANGELOG 保持工程准确性不动。生成器加一层「值班日志叙事模板」：
     - 分节标题改为值班记录语义：`Added → 本班次新增` / `Changed → 本班次调整` / `Fixed → 本班次修复` / `Security → 本班次安全通报`；
     - 每版自动生成一段 2–3 行的导语，模板化填入版本号、日期与条目计数，例如「值班记录 v0.4.1 · 第 N 期。本班次共登记 X 项：新增 a、调整 b、修复 c。以下为观测站实录。」——计数从 CHANGELOG 条目机械得出，**不得让模板编造内容**；
     - 条目正文仍逐字取自 CHANGELOG（事实源不变），只在每条前加值班记录式的时间戳前缀会引入虚假信息，**不加**；
     - 页脚改为「索拉里斯星观测站 · 值班记录 · 第 N 期 / FaroPDF x.y.z」，N 由版本序号或发布日期机械推出，不手工维护。
  3. **阅读实验页**文案同步改为值班口吻（「本页可直接操作：试着搜索「值班记录」……」保留操作指引，语气微调）。
  4. **约束**：字体、版式、页数控制不变；导语与标题的字符必须能在现有嵌入字体中渲染（CJK 已覆盖，不要引入生僻字）；`src/shared/app/releaseLog.test.ts` 扩展断言：分节标题映射、导语计数与 CHANGELOG 一致、封面不含轨道环绘制调用。
- **允许修改**：`config/releaseLog.ts`、`src/shared/app/releaseLog.test.ts`、`docs/DESIGN.md` 相关小节、CHANGELOG 不动。
- **验收**：单测通过；`pnpm build` 后 `dist/release-log.pdf` 用 `pdftotext` 能读出新标题与导语且计数正确；封面截图由用户确认观感；文字层仍可选取、搜索「值班记录」命中。
- **非目标**：不改 CHANGELOG 结构与措辞；不做交互式/动态 PDF；不引入外部图片素材。
- **依赖**：无。可在任何版本前合入，下一个版本自动生效。

## 暂缓区

明确不进入第一阶段关键路径的调研 / 工具链 / 后期能力。本区任务不算活跃任务，Agent 不得领取；需要恢复时，必须在 ISS-CORE-01 dogfood 后根据用户反馈形成新决策并迁入活跃区，不能只由 PM 口头解除。

### ISS-015 直接编辑 PDF 原有文字、图片和链接　[P2][暂缓]

- 优先级：P2
- 类型：高级编辑
- 状态：暂缓
- 建议分支：`research/pdf-direct-editing`
- 依赖：ISS-005
- 范围：`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`、技术调研材料
- 目标：调研 通用 PDF 阅读器类直接编辑文字、图片、链接和对象的实现成本，以及是否需要商业 SDK、Rust 后端或其他 PDF 引擎。
- 验收：形成技术取舍记录；不在 v0.1 阻塞阅读、批注、OCR、页面整理和导出工具。

### ISS-025 Agent 集成（Q&A 抽屉 + OCR 后处理 + 跨卷宗分析）　[P2][暂缓]

- 优先级：P2
- 类型：Agent / 工程
- 状态：暂缓（v0.3 不进入关键路径；设计已归档到 `docs/plans/2026-06-03-agent-integration-design.md`）
- 建议分支：`feat/agent-integration`
- 依赖：ISS-007、ISS-009、ISS-021、ISS-022
- 范围（预留）：`src/modules/agent/`、`src/shared/agent/`、`src-tauri/src/agent/`、`src/components/agent/AgentDrawer.tsx`、设置页 Agent section
- 目标：把本机 Claude Code CLI 作为 sidecar 一次性 spawn，提供 PDF 问答 / 摘要、OCR 后处理 / 文字层修正、跨文档案卷分析 / 证据链整理三类能力；批注在左、agent 抽屉在右，采用无常驻 Inspector 的布局；走全局开关 consent。
- 回归条件：v0.3 整体收口或用户在第二阶段反馈选中；后续回到这个方向时从设计文档 §6 / §7 / §8 切入。

### ISS-056 computer-use skill 路径 A：AXPress 优先 + 真实光标存/恢复　[P2][暂缓]

- 优先级：P2
- 类型：工具链调研 / skill 内部升级
- 状态：暂缓（待综合评估后选定一条或多条并行）
- 来源：2026-06-15 `computer-use` skill 调研。背景：当前 SKILL.md 走 `osascript` + `System Events`，底层是 `CGEventPost` 全局路径，会动真实鼠标光标；想达到 Codex / Operator 的“独立光标 + 不抢焦点”体验，最低成本是先在 skill 内部改造。
- 目标：
  1. 在 `computer-use` skill 的“阶段 2：循环操作”前置一个 AX tree 解析层（`osascript` 拉 AX 元素，匹配描述/标题），命中时优先用 `AXPress` 触发，失败再降级到现有 click button / keystroke。
  2. 阶段 0.5 用 `cliclick p` 缓存真实光标位置，阶段 2.3 之后用 `cliclick m:原x,原y` 移回去，减少“光标跳”感。
  3. 阶段 2.4 之后比对新旧 AX tree，触发态变化才算“操作成功”，未变化回退一次 keystroke。
  4. 输出不变，仍是截图 + README 索引表 + DESIGN.md 对照。
- 关键文件：`.claude/skills/computer-use/SKILL.md`
- 验收：
  - [ ] 复测 `research/reader-reference/` 13 张截图，AXPress 路径覆盖至少 5 个原 keystroke 步骤。
  - [ ] 操作前后真实光标位置一致（`cliclick p` 对比）。
  - [ ] README 索引表新增“操作方式”列（AXPress / click / keystroke）。
  - [ ] 失败回退有明确日志（哪个 AX 解析失败 → 降级到哪条路径）。

### ISS-057 computer-use skill 路径 B：装 `minghinmatthewlam/computer-use-mcp` 验证 Codex 体验　[P2][暂缓]

- 优先级：P2
- 类型：工具链调研 / MCP 集成
- 状态：暂缓（待综合评估）
- 来源：2026-06-15 调研。该项目是 macOS 14+ Swift 原生 Computer Use MCP，实现路径（AXPress → per-window event → per-pid event → opt-in global cursor + 自绘 agent cursor 覆盖层）正是 Codex 那种“独立光标 + 不抢焦点”机制。
- 目标：
  1. 在**专用空 macOS 账户**或 VM 内（不要在生产账户）安装 `computer-use-mcp`，授权 Accessibility + Screen Recording。
  2. 在 Claude Code 注册为 stdio MCP，复用 `computer-use` skill 的 operation 配置跑一次产品界面截图任务。
  3. 验证：(a) 真实光标不动 / 不抢焦点 / 用户可并行操作；(b) 自绘 agent cursor 显示在正确位置；(c) AXPress 解析速度与纯 osascript 路径对比。
  4. 记录权限授权的“宿主进程绑定”问题（TCC 把权限绑到启动 server 的 terminal/agent app，签名 / notarize 需评估）。
- 关键文件：`.claude/settings.local.json` 或 `.mcp.json`（MCP 注册）、`.claude/skills/computer-use/SKILL.md`
- 验收：
  - [ ] 在隔离账户 / VM 内 `computer-use-mcp serve` 跑通，`doctor --prompt` 授权成功。
  - [ ] 同样 13 张截图任务在 MCP 路径下产出截图 + AX tree dump。
  - [ ] 主观评估“独立光标体验”是否达到 Codex 水平（不是 / 一般 / 接近 / 超过）。
  - [ ] 安全评估：是否需要 Developer ID 签名 + notarytool 公证，签名前后对权限绑定的影响。
- 风险：项目新、Stars 少、Swift 原生二进制需要 Accessibility 权限，不要在生产/含敏感数据的 macOS 账户跑。

### ISS-058 computer-use skill 路径 C：clone `anthropic-quickstarts/computer-use-best-practices` 学架构　[P2][暂缓]

- 优先级：P2
- 类型：工具链调研 / 架构学习
- 状态：暂缓（待综合评估）
- 来源：2026-06-15 调研。Anthropic 官方 quickstart 是 macOS 原生 Computer Use 参考实现，强调 “run it in a VM!”，展示 explicit tool definitions / image sizing & pruning / prompt caching / server-side compaction / batched tool calls / sandboxed shell / trajectory recording。我们的 `computer-use` skill 离生产可用差的就是这三件事的明确分层。
- 目标：
  1. `git clone --depth 1 https://github.com/anthropics/anthropic-quickstarts`，只读 `computer-use-best-practices/` 源码。
  2. 提炼**不抄代码、只抄心智模型**的三件事：explicit tool definitions（operation schema 化）、trajectory recording（截图 + 命令 + 时间戳的 JSON 记录）、verification 闭环（多模态 prompt 模板）。
  3. 把这三件事并到 `computer-use` skill SKILL.md，不重复造 quickstart 已经做好的事。
- 关键文件：`.claude/skills/computer-use/SKILL.md`、`research/reader-reference/README.md`（现成的 13 张图做 case study）
- 验收：
  - [ ] 一份 **1-2 页的笔记**（`docs/notes/computer-use-quickstart-mental-model.md`），说明 quickstart 怎么把“显式工具 + 轨迹 + 验证”组织成一个 skill，我们怎么学。
  - [ ] SKILL.md 决定保留 operations 配置 + 加 trajectory.json 输出 + 加多模态验收 prompt 模板。
  - [ ] 至少在一个新截图任务里跑通 trajectory.json → contact sheet → 多模态 prompt 闭环。

### 综合评估（ISS-056 / 057 / 058 共用）

三条路径不互斥。综合评估的目标是确定：

- **当前阶段**（v0.1.x）：用哪条 / 哪几条？轻量改进先上 ISS-056，重型验证后做。
- **下一阶段**（v0.2）：是否把 `computer-use` skill 升级到 v2（封装 MCP + trajectory + verification）？
- **绝对不要**：在 v0.1.x 内把 ISS-057 装到生产账户；ISS-058 不得拖慢 v0.1.x 收口。

## 归档区

已合并到 main 或第一版已发布的功能，详细任务卡归档在 `docs/DECISIONS.md` 的「ISS 任务归档」一节；2026-08-29 三区重组（DEC-204）移出的历史批次全文见 git 历史（重组前版本 `docs/TASKS.md`，即 commit `a7caf82` 版本）与对应 DEC。索引按领域分组：

- **发布 / 工程**：ISS-021、ISS-022、ISS-027、**ISS-036**（2026-08-14 仓库公开闭环，DEC-197）
- **OCR 输出安全**：ISS-AUD-OCR-20261229（DEC-218，随 v0.4.0 候选合入，云端草稿 PR 92）
- **联网 OCR 传输范围**：ISS-AUD-CLOUD-RANGE-20261229（DEC-219，随 v0.4.0 候选合入，云端草稿 PR 97）
- **OCR 真实取消**：ISS-AUD-OCR-CANCEL-20261229（DEC-220，随 v0.4.0 候选合入，云端草稿 PR 98）
- **工程基础**：ISS-001、ISS-011、ISS-012
- **阅读核心**：ISS-002
- **检索**：ISS-003
- **批注**：ISS-004
- **导出 / 法律材料**：ISS-005、ISS-013
- **页面管理 / 证据材料**：ISS-006、ISS-018
- **OCR / 质量**：ISS-007（含 E2E 联调 worker）、ISS-010、ISS-017
- **扫描预处理**：ISS-016
- **设置 / OCR Provider**：ISS-014、ISS-024（doc-curator 部署）
- **表单 / 签署**：ISS-008
- **设计系统 / UI 整合**：ISS-009、ISS-023
- **批注深化**：ISS-026
- **法律材料整理**：ISS-019
- **品牌 / UI**：ISS-020、ISS-029
- **UI 信息架构 / 导出面板**：ISS-039、ISS-040、ISS-041、ISS-042、ISS-048、ISS-055
- **v0.1 UI 收口批次（2026-06-07~09，2026-07-31 批量归档）**：ISS-030~035、ISS-037~038、ISS-039~055（共 24 张已收口卡，详见 DECISIONS「ISS 任务归档」区）
- **verification gate（2026-08-14 收口，DEC-198）**：ISS-VERIF-01——`verify:reader-e2e` / etv / CI / verification-gate skill 四件套落地。
- **2026-08-04 实机回归批次 1（历史边界，DEC-203 后不可直接领取）**：ISS-QA-01（拖拽打开，修复见 CHANGELOG 未发版段）、ISS-QA-02（损坏文件误报，DEC-196/DEC-200 收口）、ISS-QA-03（emoji 清理）、ISS-QA-04（工作流入口展开 + stub fail-closed）、ISS-QA-05（侧栏配色）、ISS-QA-06（设置入口恢复）；排查证据归档于 git 历史版本。
- **2026-08-15 实机回归批次 3**：ISS-QA-17（Retina 模糊）、ISS-QA-18（文字层落地）、ISS-QA-19（搜索高亮矩形）、ISS-QA-20（全局快捷键）、ISS-QA-21/22/23（批注侧栏闭环）均收口（DEC-199/DEC-201 及 CHANGELOG 未发版段）；ISS-QA-24 真机确认仍开放（代码已落，WKWebView 实拍待用户，见 CHANGELOG Known Issues）。
- **2026-08-27 体检迭代映射（停止直接领取）**：旧 ISS-T01→ISS-ANN-01；T02→ISS-OUT-01；T03/T06/T09/T10/T12→ISS-ENG-01；T04/T05/T11 性能部分→ISS-PERF-01；T07/T08→ISS-DOC-02。未被新卡覆盖的细节写入对应卡的涌现任务，不得恢复旧表并行派工。
- **界面实现历史批次（全部冻结，不可领取）**：ISS-059~065（视觉对照复检）、ISS-066~072（PDF-Guru 调研能力候选）、ISS-NEW-A~J（UI 旧拆解）、ISS-NEW-K/L（feature-extract skill）、ISS-NEW-M（M0~M5 实现门禁，DEC-187 起降级为功能框架参考）、ISS-NEW-N（raw 面板修正 + 补采）、ISS-NEW-O（doc-curator 扫描范围维护，由本卡 DEC-204 承接）。恢复任一项须走 DEC-203 用户反馈重排。
- **ISS-022 updater 闭环启用（2026-08-14 代码合入，DEC-197）**：`tauri.conf.json` updater 四件套 + release.yml 签名 secret + keypair 脚本齐备（PR #91）；剩余验收 = 下一次 tag 发版验证三平台 `.sig` + `latest.json` + 应用内检查更新端到端。
- **跨仓协调**：personal-site `ISS-005`（Folio 仓 PR-A / FaroPDF 仓 PR-B 联动，FaroPDF 仓侧见 DEC-058 docs-only 同步）
- **跨仓交付**：personal-site `ISS-001~012`（仓 `cat-xierluo/cat-xierluo.github.io`，v0.1.0-alpha.8 + i18n + 微信二维码真实化 + URL 去 subpath + Legal Skills 集成已落定；FaroPDF 仓不重复登记，见 § 推进策略 > 跨仓任务边界 + DEC-072）

需要恢复为活跃任务时，先在 `docs/DECISIONS.md` 的归档条目下加“恢复”标注，再回到本文件活跃区新增任务卡。

## 进度日志

> 依照 AGENTS.md 与 doc-curator 门禁，本节只保留最近 5 条摘要；它不是任务入口。领取任务只看本文件顶部「活跃区」，完整历史见 `docs/DECISIONS.md`。

- 2026-08-29：ISS-AUD-01 收口——doc-curator 配置升 schema 2 并启用 5 项机械门禁；TASKS 重组为活跃区/暂缓区/归档区三区；DEC-060/122/138 缺号、DEC-005/134/196 重复、索引漏 DEC-201 按 git 考古落定，新增 DEC-204。
- 2026-07-30：DEC-195 M3 页面剪贴板——同文档复制/粘贴闭环（写剪贴板 + 克隆副本插入 + 撤销 + 导出重开页数正确），M3 纵向闭环核心行为全部完成。
- 2026-07-30：DEC-194 M5 异常态收尾——权限不足（read_pdf_file_from_path 迁移 AppError + 前端归一化）与 OCR 失败（OcrDispatchError 7 变体单测）合并，M5 四项异常态全部 behavior-complete。
- 2026-07-30：DEC-193 加密 PDF 密码输入闭环；密码中间态 + 提交/重试/取消 + qpdf 加密 fixture，Playwright 实机往返通过。
- 2026-07-30：DEC-192 损坏 PDF 不再 silent failure；归一化错误码后中文错误卡片与「重新选择文件」入口闭环，新增 corrupt fixture。

较早进度均已由 `docs/DECISIONS.md` 的对应 DEC 与工作日志承接，不再重复留在唯一任务源中。
