# ISS-RDR-01 连续阅读虚拟化 · 实现设计草案

- **性质**：输入文档（不是决定）。正式 ISS-RDR-01 worker 复核后可采纳、修改或否决其中任何选型。
- **日期**：2026-08-29
- **分支**：`chore-prep-rdr01-plan`（prep 专用，本草案是该分支唯一产出）
- **上游任务卡**：`docs/TASKS.md:123-138`（ISS-RDR-01，方案约束见 `docs/TASKS.md:130`）
- **引用决策**：DEC-203（第一阶段单文档收缩，`docs/DECISIONS.md:8093`）、DEC-200（QA-02 真机收口：legacy 构建 + DPR 门禁，`docs/DECISIONS.md:8046`）。本草案不新增 DEC 编号。
- **范围红线**（来自任务卡 `docs/TASKS.md:128-129`）：允许改 `ReaderCanvas.tsx` / `virtualization.ts` / `readerState.ts` / `useReaderController.ts` / reader CSS/tests / fixtures / Playwright；禁改 `App.tsx`、`AppShell.tsx`、`Sidebar.tsx`、`src/shared/pdf/types.ts`（`PdfDocumentState` 变更需回卡交 PM，`docs/TASKS.md:137`）。本草案所有设计均在该红线内成立。

---

## 0. 结论速览

| 议题 | 推荐 | 一句话理由 |
|---|---|---|
| 全卷滚动空间 | **顶部/底部 spacer + 纯函数页布局**（方案 A） | 当前几何全卷同高（`ReaderCanvas.tsx:234`），spacer 数学精确；改动面最小，不碰单/双页模式布局 |
| 当前页判定 | **视口中心线规则**（gap 归属前页 + 两端 clamp） | 在任意缩放下唯一、稳定；与程序化跳页 `align="center"` 互为反函数，天然防振荡 |
| scroll-to-page 合同 | **跳页 = 布局纯函数算术滚动**；以「currentPage ≠ 中心线页」几何判别触发；Instant（非 smooth） | 不改 `AppShell`/`App` 的 prop 接线即可让全部 8 类调用方共用同一入口 |
| 滚动锚点 | 窗口平移零补偿（offset 恒定）+ zoom/fit-width 用 useLayoutEffect 同帧锚点重写 | 几何恒定使跨边界天然无跳变；缩放必须主动重写 scrollTop |
| 防振荡 | 窗口由**滚动位置**驱动（与 currentPage 解耦）+ gap 归属固定 + reducer 同页去重 + 程序化滚动抑制回写 | 结构上消除反馈回路，不依赖阈值/迟滞微调 |
| 状态面 | `ReaderState`/reducer **零新增字段**；新增 virtualization 纯函数 + `DocumentReader` 局部 state | `PdfDocumentState` 在 `shared/pdf/types.ts`，超出本卡允许范围（`docs/TASKS.md:137` 停止条件） |

---

## 1. 现状结构

### 1.1 DOM 层级与滚动容器

```
main.reader                       ← 真正的滚动容器（ReaderCanvas.tsx:297-302 + app.css:1471-1476：flex:1; overflow:auto）
└─ div.reader__viewport           ← flex 容器，inline flexDirection: column（continuous）/ row（double），gap: 18
   ├─ section.pdf-page [N]        ← 每个可见页（inline width: pageWidth; min-height: pageHeight）
   │  └─ div.page-container       ← 显式 width/height = pageWidth/pageHeight（ReaderCanvas.tsx:593）
   │     ├─ canvas                ← CSS 尺寸钉在 viewport（ReaderCanvas.tsx:595-601）
   │     ├─ div.pdf-text-layer    ← 文字层（ReaderCanvas.tsx:605-607）
   │     ├─ div.page-search-rects ← 搜索矩形（pt × zoom 绝对定位，ReaderCanvas.tsx:610-632）
   │     └─ div.empty-state       ← fallback 常驻 DOM（ReaderCanvas.tsx:634-649）
   ├─ section.pdf-page--empty     ← continuous 尾部状态 footer「当前渲染 X-Y / N」（ReaderCanvas.tsx:349-363，minHeight 120）
   └─ （无任何上/下占位 —— 任务卡「DOM 没有上/下占位空间」属实）
```

关键事实：

- 滚动容器是 `main.reader`（`app.css:1471-1476`），而 `containerRef` 挂在内层 `.reader__viewport`（`ReaderCanvas.tsx:195`、`ReaderCanvas.tsx:319-324`），仅用于搜索跳转 querySelector（`ReaderCanvas.tsx:208-212`）和 fit-width 的 ResizeObserver 宽度监测（`ReaderCanvas.tsx:218-232`）。**现状没有任何 scroll 监听**；实现时需给 `main.reader` 补 ref。
- `.reader__viewport` 的 padding 为 `10px 28px 28px`（`app.css:1609-1614`），annotate/edit/export/forms 模式下 padding-top 归零（`app.css:1616-1621`）；左栏展开态有 `translateX` 视差（`app.css:1624-1627`）——滚动数学须容忍内容水平位移，但垂直几何不受影响。
- 页级几何：`baseViewport = pageViewports[0] ?? {612, 792}`（`ReaderCanvas.tsx:234`），全卷共用首页尺寸（逐页几何是 ISS-RDR-02 范围，`docs/ARCHITECTURE.md:630` 已登记）。`* { box-sizing: border-box }`（`app.css:67-69`），故 section 高度恰为 `pageHeight`（含 1px 边框），布局函数可精确建模。
- 缩放链路：`renderZoom = fit-width ? effectiveZoom : effectiveZoom × PDF_EXPERT_FIXED_ZOOM_SCALE(1.728)`（`ReaderCanvas.tsx:16`、`ReaderCanvas.tsx:254-256`）；`pageHeight = round(effectivePageHeight × renderZoom)`（`ReaderCanvas.tsx:257-258`）。`effectiveZoom` 由 `resolveEffectiveZoom` 计算（`viewMode.ts:39-57`，fit-width 时 `calculateFitWidthZoom`，`viewMode.ts:8-14`）。默认设置 zoom=1、viewMode=continuous（`src/shared/settings/defaults.ts:78-79`）→ **默认"100%"实际渲染倍率是 1.728**。

### 1.2 virtualization.ts 现算法

- `calculateReaderRenderRange`（`virtualization.ts:22-41`）：`startPage = clamp(page − overscan)`、`endPage = clamp(page + visiblePageCount − 1 + overscan)`（`virtualization.ts:36-37`），`DEFAULT_OVERSCAN_PAGES = 2`（`virtualization.ts:16`）。即任务卡所说「currentPage±2」（`docs/TASKS.md:127`），以 `pageNumbers` 数组返回。
- 消费方：continuous 模式的 `visiblePageNumbers`（`ReaderCanvas.tsx:260-269`）→ 只挂载这 5 个页 section + footer（`ReaderCanvas.tsx:325-363`）。single/double 不走 renderRange（`ReaderCanvas.tsx:261-267`）。footer 文案直接读 `renderRange.startPage/endPage`（`ReaderCanvas.tsx:359`）。
- 唯一单测：`virtualization.test.ts:5-63`（4 个纯函数用例，窗口裁剪语义不变式可沿用）。

### 1.3 readerState 状态字段与动作

- `ReaderState`（`readerState.ts:14-35`）：`status` / `document` / `pageViewports` / `renderRange` / `history?` / `errorMessage?` / `passwordChallenge?` / `defaults`。**没有任何滚动位置、滚动意图或布局字段。**
- `loadSucceeded` 把 `pageViewports` 置为 `[metadata.initialViewport]`（`readerState.ts:141`）——首页 1:1 viewport 来自 `getViewport({scale:1})`（`pdfReaderService.ts:550-557`）。
- `setCurrentPage` reducer（`readerState.ts:179-198`）：clamp（184）→ **同页 no-op（185-187）**（防重复渲染/防 history 污染的关键不变式，保留）→ 旧页 push history（194-196，DEC-171）→ 重算 renderRange（198）。
- `setZoom` 不重算 renderRange（`readerState.ts:200-211`）；`setViewMode`/`applySession`/`goBack` 会重算（`readerState.ts:222`、`readerState.ts:262`、`readerState.ts:289`）。
- **会话恢复没有滚动语义**：`applySession` 只改 `currentPage`（`readerState.ts:244-263`），controller 在文档加载后 dispatch（`useReaderController.ts:214-227`），DOM 仍只挂首页附近 → 恢复到第 N 页时**不滚动**。新 scroll-to-page 合同会把这一路径顺带修好（见 §4.3）。

### 1.4 useReaderController 交互入口

全部编程式跳页最终都汇入 `dispatch({type:"reader/setCurrentPage"})`：

| 入口 | 位置 | 备注 |
|---|---|---|
| `setCurrentPage` | `useReaderController.ts:278-280` | 唯一漏斗 |
| `goBack` / `goToHistory` | `useReaderController.ts:285-310`（skipHistoryPush 306） | |
| `goToNextPage` 等 4 个 | `useReaderController.ts:355-381` | |
| 会话恢复 | `useReaderController.ts:214-227` | `applySession` |
| 页面渲染/缩略图/文字层/viewport | `useReaderController.ts:394-429,443-456` | `getPageViewport`（422-429）是现成的按页 viewport 查询，RDR-02 可复用 |

Controller 是纯状态层，**没有任何 DOM/滚动能力** —— 滚动只能发生在 `ReaderCanvas`（`DocumentReader` 持有容器 ref）。

### 1.5 跳页调用方盘点（scroll-to-page 合同必须全覆盖）

| 调用方 | 接线点 | 页码进制 |
|---|---|---|
| AppShell ReaderCanvas `onPageNavigate`（键盘）/`onPageVisible`（滚动同步） | `AppShell.tsx:1346-1347` | 1-based |
| 键盘 PageUp/Down/Home/End/方向键/Space | `ReaderCanvas.tsx:111-117` → `useReaderKeyboard.ts:88-104`（double 步进 2） | 1-based |
| 前往菜单 首末前后页 / 历史栈 / view-go-current-page | `AppShell.tsx:1057-1074`、`AppShell.tsx:1086-1110`、`AppShell.tsx:1116-1118` | 1-based |
| Tab 拖离恢复 | `App.tsx:102`（`openNativeFile().then(() => setCurrentPage(lastPage))`） | 1-based |
| 搜索命中激活 | `App.tsx:183` → `useTextSearchController.ts:121-130`（`onSelectPage(activeHit.pageNumber)`）；页内滚动目前靠 querySelector + `scrollIntoView`（`ReaderCanvas.tsx:200-215`），**目标页未挂载时 target 为 null、静默不滚** | 1-based |
| 书签 / 大纲 / 摘要面板 | `AppShell.tsx:1713`、`AppShell.tsx:1728-1730`；Sidebar 书签 `Sidebar.tsx:322-324`、大纲 `Sidebar.tsx:124` | 1-based |
| 批注侧栏行点击 | `AppShell.tsx:627`（`pageIndex + 1`，转换正确）+ 双 RAF `scrollIntoView`（`AppShell.tsx:632-648`） | 1-based |
| **缩略图点击 / 批注列表面板** | `Sidebar.tsx:488-490`（`onSelectPage?.(pageNumber − 1)`）、`Sidebar.tsx:653`（`onSelectPage?.(annotation.pageIndex)`） | **0-based 直传入 1-based 的 setCurrentPage —— 现存 off-by-one 缺陷**（详见 §8「范围外缺陷登记」） |

### 1.6 当前页同步现状（根因链最后一环）

`PdfPage` 每页一个 IntersectionObserver，`threshold: [0.5]`，`entry.intersectionRatio >= 0.5` 时调 `onVisible(pageNumber)`（`ReaderCanvas.tsx:522-543`，阈值判断在 531、537）；`onVisible` 即 `reader.setCurrentPage`（`AppShell.tsx:1347`）。observer 无 root（相对最近滚动链裁剪），每挂载页各一个。

---

## 2. 全卷滚动空间方案选型

**任务卡约束**：使用保留全卷滚动空间的虚拟列表（顶部/底部 spacer 或等价累计 offset）（`docs/TASKS.md:130`）。

两个候选：

### 方案 A：顶部/底部 spacer（flex 流内）

DOM 变为：`[topSpacer(高 = 首个窗口页之前的全部高度)] + [窗口内页 sections] + [bottomSpacer]`，两端 spacer 高度由布局纯函数给出，窗口平移时此消彼长、**总内容高度恒定**。

- 优点：
  - 改动面最小：只动 `DocumentReader` 渲染块（插入两个 div）+ `virtualization.ts` 增纯函数；flex column、`gap:18`、页宽 `min(100%,760px)`（`app.css:1629-1635`）等既有 CSS 全部保留，single/double 分支零风险（验收要求单/双页/fit-width 无回归，`docs/TASKS.md:135`）。
  - 保留正常文档流：文字选择、focus 顺序、find-in-page、a11y 阅读顺序不受绝对定位影响。
  - 当前几何下**数学精确**：全卷同高 `pageHeight`（`ReaderCanvas.tsx:234,257-258`），任一页的文档偏移 `top(i) = padding + (i−1)·(H+gap)` 是确定性常量，窗口移动不改变任何一页的绝对偏移 → 跨边界天然零跳变。
- 缺点/注意：
  - flex `gap:18` 会作用在 spacer 与相邻页之间，布局函数必须把 gap 纳入 slot 节距建模（推荐做法：continuous 模式改用「每页 marginTop（首页除外）」替代 flex gap，spacer 高度才与 `top(i)` 公式严格一致——实现细节，正式 worker 定夺）。
  - spacer 高度来自估算时（未来混合页高，RDR-02）需要「测量→校正→scrollTop 补偿」循环；本卡全卷同高，无此问题。

### 方案 B：累计 offset / 绝对定位

容器 `position:relative` + 显式总高，每页 wrapper `position:absolute; top: top(i)`。

- 优点：页偏移是一等数据，scroll-to-page 与布局天然同源；窗口增删兄弟节点对其他页零影响。
- 缺点：`DocumentReader` 布局层重写——放弃 flex 居中（需 `left:50%/translateX` 或内层 margin auto）、double 模式两个页共享同一 `top` 需要成对定位逻辑、与 `.pdf-page` 既有 CSS 及全局模式叠加（annotate padding-top 归零、left-main 位移 `app.css:1616-1627`）的交互回归面显著大于方案 A；四个视图模式的视觉回归风险集中在一次改动里。

### 推荐：方案 A（spacer），布局数学独立成 `virtualization.ts` 纯函数

理由：本卡完成线是 behavior-complete（`docs/TASKS.md:125`），风险预算应花在「当前页判定 + scroll 合同」这两个行为断言上，而不是布局层重写。同时把 `buildPageLayout/pageTop/totalHeight` 做成纯函数，使 **spacer 高度、scroll-to-page 目标值、中心线反解三者共用同一几何源**（一致性由构造保证）；ISS-RDR-02 引入逐页真实尺寸时，同一组函数把 `uniformHeight` 换成 `pageHeights[]` 即可，不必推翻合同层。

---

## 3. 当前页判定规则选型（含数学推导）

**任务卡约束**：以视口中心线/leading edge 等可在高缩放下成立的规则计算，不能继续依赖固定 50% intersection ratio（`docs/TASKS.md:130`）。

### 3.1 先量化现状为什么失效

设视口内容高 `V`（任务卡实测 ≈740px；代码不可推导，取决于窗口与工具栏/状态栏高度）、页高 `H(z) = round(H_pt · z · 1.728)`（`ReaderCanvas.tsx:16,254-258`）。页面比视口高时，单页 intersectionRatio 的理论上限 `= V / H(z)`：

| 档位（A4, H_pt=842） | H(z) | ratio_max = 740/H | 结论 |
|---|---|---|---|
| 50%（z=0.5） | ≈727px | ≥1（整页可见） | 现规则可用 |
| 100%（z=1） | ≈1455px（≈任务卡 1454） | **≈0.509** | 名义过线但余量 1.3%，边框/视口高度波动即失效 → 实际表现「不可靠」 |
| 200%（z=2） | ≈2910px | **≈0.254** | 结构性不可达 → currentPage 卡死 |

Letter（612×792，`ReaderCanvas.tsx:234` 兜底/测试 fixture）对应 100% → 1369px（ratio ≈0.541）、200% → 2738px（ratio ≈0.270），结论同向。结构性失效阈值是 `H(z) > 2V`：V=740 时 A4 文档约 z > 102%——即**任何超过 100% 的缩放都已结构性卡死**，视口更高（V 更大）时阈值相应上移。叠加窗口天花板：renderRange 只随 currentPage 每次 +1 推进（`virtualization.ts:36-37`），任何一次 ratio 未过线即断链，滚动窗口永远无法前进到尾页。**根因成立，但精确边界见 §8 条目 4（任务卡「不足 0.5」的口径需一条注记）。**

任何「threshold 规则」都随 `H(z) → ∞` 失效；必须换成与 H 无关的**点几何规则**。

### 3.2 候选一：视口中心线（推荐）

定义：`y_c = scrollTop + V/2`；currentPage = 唯一满足 `top(i) ≤ y_c < top(i+1)` 的页，其中 `top(i+1) = top(i) + H + gap`——即 **gap 区间归属前页**（floor 语义自动实现）；`y_c < top(1)` clamp 到第 1 页，`y_c ≥ 最后一页底`（落 footer/底部 padding，footer `minHeight:120`，`ReaderCanvas.tsx:354`）clamp 到第 N 页。

数学性质（对 50%/100%/200% 一致）：
- 唯一性：`y_c` 是单点，命中且仅命中一个左闭右开区间 → 任意缩放下确定。
- 稳定性：页面间切换点固定在 `top(i+1)`（即下一页顶越过中心线那一刻），与 H 无关；200% 下从页 i 滚到页 i+1 需要滚 `H+gap`，切换时机稳定。
- 端点行为：End 跳页 = `scrollTop = maxScroll` → `y_c` 落在尾页或 footer → clamp 得 N，与验收「滚到最后一页状态栏一致」吻合；Home 同理得 1。

### 3.3 候选二：leading edge（视口顶缘）

定义：currentPage = 最大的满足 `top(i) ≤ scrollTop + ε` 的页。

- 优点：指示器在「下一页顶刚越过视口顶」时立即切换，翻页感更敏锐；公式同样与 H 无关。
- 缺点：200% 下页顶每越过一次视口顶就翻页，此时上一页仍占据约 100% 屏幕，指示器「翻得比看到早」；切换点紧贴跳页常用锚位（align=start 时目标页 top 恰在 scrollTop 处，`ε` 取值直接决定抖动）→ 需要额外死区才能防振荡；搜索 `scrollIntoView block:center` 锚在页中心，与 top 缘规则不同源，两套几何并存。

### 3.4 推荐：中心线，理由三条

1. **与程序化跳页互为反函数**：跳页 `align="center"` 把目标页中心对到视口中心 → 中心线规则下 `y_c` 必然落在目标页内 → 状态收敛，无第二次校正；leading edge 与 center 锚不同源。
2. 与搜索既有 `block:"center"` 锚（`ReaderCanvas.tsx:212`）、跳页验收「目标页 bbox 在视口内」（`docs/TASKS.md:133`）同语义。
3. 主流 viewer（Firefox PDF.js / Chrome 内置）均为中心类规则，用户心智一致。

保留 leading edge 作为备选：若 dogfood 反馈「页码指示滞后于视线」，可加「指示器提前量」（把 `y_c` 上移 `k·V`，k∈[0,0.5)）平滑过渡到 top 缘语义——同一套公式加一个偏移参数即可，不需要换实现。

---

## 4. scroll-to-page 合同

**任务卡约束**：程序化跳页必须有显式 scroll-to-page 合同（`docs/TASKS.md:130`）；验收要求 1→10→2 跳页后目标页 bbox 在视口内、搜索/缩略图同一入口（`docs/TASKS.md:133`）。

### 4.1 接口签名建议

几何层（`virtualization.ts`，纯函数、可单测）：

```ts
export interface PageLayout {
  pageCount: number;
  uniformPageHeight: number;   // v1 全卷同高；RDR-02 演进为 pageHeights[]
  gap: number;                 // 页间垂直间距（现 flex gap 18，ReaderCanvas.tsx:274）
  firstPageTop: number;        // 首页顶 = .reader__viewport padding-top（10 或 0，app.css:1609-1621）
}
export function pageTop(layout: PageLayout, page: number): number;
export function totalContentHeight(layout: PageLayout): number;       // 不含 footer/bottom padding
export function scrollTopForPage(
  layout: PageLayout, page: number,
  align: "start" | "center" | "end",
  viewportHeight: number,
): number;   // start: top − firstPageTop 基准；center: top + H/2 − V/2；end: 交给 maxScroll 兜底
export function pageAtOffset(layout: PageLayout, y: number): number;  // 区间反解，含两端 clamp
export function currentPageFromCenterline(
  layout: PageLayout, scrollTop: number, viewportHeight: number,
): number;   // = pageAtOffset(scrollTop + viewportHeight/2)
export function visiblePageRange(
  layout: PageLayout, scrollTop: number, viewportHeight: number, overscanPages: number,
): { startPage: number; endPage: number };   // 渲染窗口：与 [scrollTop, scrollTop+V] 相交的页 ± overscan
```

DOM 层（`ReaderCanvas.tsx` 的 `DocumentReader` 内部实现，不对外新增 prop）：

```ts
// 伪代码
function scrollToPage(page: number, align: Align = "center", behavior: "auto" = "auto") {
  const layout = buildLayout(...);                    // 与 spacer 同源
  const targetWindow = visiblePageRange(layout, /* 预解目标 scrollTop */, viewportHeight, OVERSCAN);
  setLocalWindow(targetWindow);                       // 同一 React commit 先挂载目标页
  pendingScrollRef.current = { scrollTop: scrollTopForPage(layout, page, align, viewportHeight) };
  // useLayoutEffect 在 commit 后同步写 mainReaderRef.current.scrollTop → 无中间帧、无白屏
}
```

### 4.2 触发判别：不动 `AppShell`/`App` 接线的最小合同

难点：`onPageNavigate`（编程式）与 `onPageVisible`（滚动同步）绑的是同一个 `reader.setCurrentPage`（`AppShell.tsx:1346-1347`），而 `AppShell.tsx`/`App.tsx` 是禁改文件 → 无法靠「换回调」区分来源。合同因此定义为**几何自反判别**：

> `document.currentPage` 变化后，若 `currentPage === currentPageFromCenterline(当前 scrollTop)` → 视为滚动同步产物，不滚；否则 → 视为编程式跳页，执行 `scrollToPage(currentPage, "center")`。

- 滚动同步路径：中心线先动 → onVisible 上报（`ReaderCanvas.tsx:531` 处改为由 scroll handler 计算，见 §5.4）→ reducer 落页 → effect 复查中心线页相同 → 跳过。零自触发。
- 编程式路径（8 类调用方，§1.5 全表）：状态先动 → 中心线页 ≠ 目标页 → 滚动。全部调用方**无需一行改动**即获得合同。
- reducer 同页 no-op（`readerState.ts:185-187`）保证重复上报不产生重复 effect；`view-go-current-page`（`AppShell.tsx:1116-1118`）语义本来就是「已在当前页」→ 天然 no-op，行为不变。
- 兜底（若测试发现竞态，如 IO 延迟窗口内连续两次跳页）：在 DocumentReader 增加 `lastProgrammaticTargetRef`，effect 里再比一次「≠ 上次编程目标」，双保险；初版可以不做。

### 4.3 各调用方行为归一

| 调用方 | 合同后行为 |
|---|---|
| 键盘 PageDown/Up/Home/End（`useReaderKeyboard.ts:88-104`） | setCurrentPage → 中心滚动到目标页 center；步进语义不变（double 步 2） |
| 前往菜单/历史（`AppShell.tsx:1057-1110`） | 同上；历史栈语义（DEC-171）不受影响（只读 `skipHistoryPush`，`useReaderController.ts:306`） |
| 会话恢复 / Tab 拖离恢复（`useReaderController.ts:214-227`；`App.tsx:102`） | applySession/setCurrentPage 落到第 N 页 → 首次出现「恢复即滚动」，修复现状恢复不滚（§1.3） |
| 搜索命中（`useTextSearchController.ts:126`） | 页级锚定改走 `scrollToPage(hit.pageNumber, "center")`（替换 `ReaderCanvas.tsx:200-215` 的 querySelector，消除「目标页未挂载 → 不滚」）；**页内 active 矩形**继续用既有 DOM `scrollIntoView(block:nearest)`（`ReaderCanvas.tsx:458-466`），因为它需要真实文字 span 几何，且此时页必已挂载 |
| 书签/大纲/摘要/批注侧栏（`AppShell.tsx:1683,1713,1728-1730,627`） | 自动继承；批注 glyph 的双 RAF `scrollIntoView`（`AppShell.tsx:632-648`）在页挂载后照常工作 |
| 缩略图/批注列表（`Sidebar.tsx:488-490,653`） | 机制上继承，但**0-based 入参 bug 使目标页错一页**——本卡禁改 `Sidebar.tsx`，见 §8「范围外缺陷登记」 |
| 页边点击翻页（`ReaderCanvas.tsx:553-580`） | 仅 single/double 生效（continuous 554-556 早退），不涉及本合同 |

**对齐策略**：默认 `align:"center"`；`Home → "start"`；`End → maxScroll`（`scrollTop = scroller.scrollHeight − clientHeight`，保证尾页底部可达，验收「滚到最后一页」）。程序化跳页一律 `behavior:"auto"`（instant）：验收只要求 bbox 在视口内（`docs/TASKS.md:133`），instant 还根除 smooth 滚动中途逐页触发同步的振荡源（§5.3）。

### 4.4 渲染窗口驱动方式（与 currentPage 解耦）

continuous 渲染窗口改由 `visiblePageRange(layout, scrollTop, viewportHeight, OVERSCAN=2)` 从滚动位置直接推导（scroll listener + rAF 节流，写入 `DocumentReader` 局部 state，仅当窗口 `[startPage,endPage]` 标识变化才 setState）。现状「窗口 = currentPage±2」的间接推导（`virtualization.ts:36-37`）废弃于 continuous 路径；`calculateReaderRenderRange` 与 reducer 内 renderRange 保留服务 single/double/初始帧（首帧 scroll 测量前先按 currentPage±2 渲染，`readerState.ts:68-72`），footer 文案（`ReaderCanvas.tsx:359`）改读窗口 state。每页一个 IntersectionObserver（`ReaderCanvas.tsx:522-543`）随之整体移除——当前页判定与窗口计算同源于 scroll handler，不再需要 observer，也消除逐页 observer 建/拆开销。

---

## 5. 跨边界 scroll anchor 保持与防振荡

### 5.1 窗口跨边界（滚动驱动）——零补偿

方案 A 下页偏移是常量：窗口前移时 topSpacer 增量 == bottomSpacer 减量，任何一页的文档坐标不变，commit 前后视口内内容逐像素不动 → **无需任何补偿**。这是把「几何一致性」从运行时技巧变成构造性质的核心收益。Playwright 验收即测这一点：窗口跨越边界 commit 前后，取视口内某页 `getBoundingClientRect().top` 差值应 ≤1px（`docs/TASKS.md:134`）。

- CSS scroll anchoring：保持默认（不加 `overflow-anchor:none`）。理由：本设计的 commit 对内容位置是零位移，浏览器锚定补偿量应为 0、无副作用；而它还能顺带吸收 OCR banner 插拔（`ReaderCanvas.tsx:303-318`）造成的内容位移。若 Playwright/真机观察到 Chromium/WKWebView 对 spacer 尺寸变化误锚定（表现为 ±18/±120px 抖动），再切 `overflow-anchor:none` + banner 插拔时手动补偿——把该决定留给实现期的测量证据。

### 5.2 缩放 / fit-width / 视图模式切换——显式锚点重写

页面高度整体变化时 scrollTop 不会自动跟随，视口将落到「另一个内容点」。策略：`useLayoutEffect`（paint 前同步）比较 `pageHeight` 前后值：

1. 变更前记录锚：`anchorPage = currentPageFromCenterline(...)`、`f = (scrollTop + V/2 − top(anchorPage)) / H_old`（页内相对位置 ∈[0,1]）。
2. 布局提交后：`scrollTop = top_new(anchorPage) + f · H_new − V/2`，写回 `main.reader.scrollTop`。

fit-width 由 ResizeObserver 驱动（`ReaderCanvas.tsx:218-232`）、zoom 由 reducer 驱动（`readerState.ts:200-211`），两者都收敛到这一条路径；single/double/fit-width 模式切换（`readerState.ts:212-223`）复用同一锚点函数（跨布局锚到页级即可，不追求像素级）。用户视点「缩放前后看同一段内容」，消除现状的缩放跳屏。

### 5.3 程序化跳页的防振荡

- instant 滚动（§4.3）+ commit 后同帧写 scrollTop：不存在 smooth 中间态，不会逐页触发同步。
- 兜底抑制：`isProgrammaticScrollRef` 置位后，忽略 scroll handler 的 currentPage 回写直到 scrollTop 稳定（scroll 事件静默 ~150ms 或 |scrollTop − target| < 1）——**不使用 `scrollend`**（WKWebView/Safari 18 支持性未确认，NOT_VERIFIED；DEC-200 的引擎代差教训见 `pdfjsWorker.ts:7-15`）。
- 结构性保证：滚动是唯一的状态来源（状态不回写滚动，除编程式跳页），回路在拓扑上不存在；中心线的 gap 归属（§3.2）消除边界抖动；reducer 同页去重（`readerState.ts:185-187`）消除重复渲染。不需要阈值迟滞参数。

### 5.4 滚动同步的节流

scroll handler：`passive: true` + rAF 合帧；每帧先算窗口（对比标识，多数帧无变化零渲染），再算中心线页（变化才 dispatch）。滚动期间 React 工作量 ≈ 0，满足「快速滚动不在相邻页之间振荡」（`docs/TASKS.md:134`）。

---

## 6. 状态字段与测试断言点清单

### 6.1 状态面（最小化）

- **`ReaderState`/reducer：零新增字段**。理由：滚动几何是 UI 瞬态，入 reducer 会以 60Hz 频率打穿整个 App 树重渲染；窗口用 `DocumentReader` 局部 state（标识不变不触发）。
- **`PdfDocumentState`：零改动**。它在 `src/shared/pdf/types.ts:47-61`，超出本卡允许范围；「需改公共契约先回卡」（`docs/TASKS.md:137`）——本设计不需要。
- `readerState.renderRange`：保留（single/double/初始帧 + 现有 reducer 语义全不变），continuous 稳态窗口改读 DocumentReader 局部 state。
- `useReaderController`：现有方法签名全部不变（调用方接线零改动的前提）；可不加任何新 API。若正式 worker 倾向显式合同，可加 `scrollToPage(page, align)`（内部仍 dispatch setCurrentPage），但注意 `AppShell` 现有绑定不会自动迁移，收益有限——**默认不加**。
- 新增常量建议放 `virtualization.ts`：`READER_CONTINUOUS_OVERSCAN_PAGES = 2`（语义沿用 `DEFAULT_OVERSCAN_PAGES`，`virtualization.ts:16`）、跳页稳定计时等。

### 6.2 测试断言点

| 层 | 文件 | 断言点 |
|---|---|---|
| 纯函数 | `virtualization.test.ts`（扩展） | `pageTop/totalContentHeight` 等差数列与两端 clamp；`scrollTopForPage` start/center/end 三档；`pageAtOffset` gap 归属前页、页 1/页 N 边界、空文档；`currentPageFromCenterline` 用 §3.1 三档实参（H=1455/727/2910，V=740）断言任意 scrollTop 都有确定页；`visiblePageRange` overscan 裁剪 |
| reducer（回归） | `readerReducer.test.ts` | `setCurrentPage` 同页 no-op、history push/skip 不变量不被本次改动破坏（`readerState.ts:184-198`） |
| 组件（jsdom） | `ReaderCanvas.test.tsx` | ① DOM 存在 topSpacer/bottomSpacer 且高度 = 布局函数预期值；② 窗口页 `data-page-number` 集合随模拟 scrollTop 变化；③ 编程式页变化 → scroller.scrollTop 被写为 `scrollTopForPage` 预期值（jsdom 直接断言属性）；④ 模拟「滚动同步落页」→ scrollTop 不被改写；⑤ footer 文案跟随窗口（`ReaderCanvas.tsx:359` 改造后）；⑥ single/double 分支 DOM 与现状一致（回归）；⑦ centerline 判别不依赖 jsdom 布局——逻辑全部下沉纯函数后组件测试只测接线 |
| E2E（新增，production preview Playwright，卡片验证命令 `docs/TASKS.md:136`） | `tests/e2e/` 新 spec + `tests/fixtures/reader/` 5 页与 ≥20 页生成器（沿用 `generate-corrupt.mjs` 模式，pdf-lib 已在依赖 `package.json:44`） | ① 50%/100%/200% 滚到底，StatusBar 页码（`StatusBar.tsx:93` 读 `document.currentPage`）== 视口主页面；② 1→10→2 后目标页 bbox 与 reader 视口相交断言；③ 窗口跨边界 commit 前后页 top 差 ≤1px（§5.1）；④ 快速滚动 300ms 窗口内无 A-B-A 页码回摆；⑤ PageUp/PageDown/Home/End（`useReaderKeyboard.ts:88-104`）与 single/double/fit-width 冒烟；⑥ 会话恢复落页滚动生效 |

---

## 7. 风险清单（含 ISS-SEC-01 交互）

1. **执行顺序硬依赖**：ISS-SEC-01 关闭前 RDR-01 保持 BLOCKED（`docs/TASKS.md:59,106`）。SEC-01 将把 `pdfjs-dist 6.0.227 → ≥6.2.108`（`package.json:45` → `docs/TASKS.md:103,111`）并改写 worker/字体资产链路（`config/vite.config.ts:23` 写死的 `.pnpm/pdfjs-dist@6.0.227` 路径、`pdfjsWorker.ts:17` legacy inline worker、`pdfReaderService.ts:113` legacy 构建 import 与 `:128` standardFontDataUrl）。本卡开工时先 rebase 到 SEC-01 后的锁文件，跑 reader 单测 + `verify:reader-e2e` 确认基线，pnpm-lock 冲突预期存在。
2. **RDR-01 依赖的 pdfjs 表面全部经 `pdfReaderService.ts`**：`getViewport({scale})`（`pdfReaderService.ts:161,183,225-228,273,550`）、`viewport.width/height/rotation/scale`（`pdfReaderService.ts:163-169,274,550-557`）、`page.rotate`（167）、`render({canvasContext,viewport,transform})`（201-207）、`TextLayer` + `streamTextContent`（267-280）。这些是 pdfjs 6.x 稳定公共 API，预期 6.2.108 不变；**未经 6.2.108 changelog 核对，NOT_VERIFIED**——本设计新增代码不直接触 pdfjs（虚拟化纯 DOM/算术），即使有 API 漂移也局限在 SEC-01 已回归的链路内（其验收含全引擎回归，`docs/TASKS.md:118`）。
3. **WKWebView 引擎约束（DEC-200）**：禁用 `scrollend`、`Array.prototype.at` 等新引擎 API 的候选清单入实现 checklist；滚动稳定检测用计时器兜底（§5.3）。虚拟化本身不新增 pdfjs 引擎面。
4. **CSP 加固（SEC-01 步骤 3，`docs/TASKS.md:112`）**：本设计大量使用 inline `style` 属性（spacer 高度、页定位）——与现状同模式（`ReaderCanvas.tsx:271-284` 已全量 inline style），若 SEC-01 采用严格 `style-src` 需覆盖 style-attr 哈希；登记给 SEC-01 owner，RDR-01 不自行处理。
5. **性能双向**：窗口外页面不再挂 canvas/文字层/observer（现状 5 页窗口已较小，本设计保持 ±2 overscan 不放大窗口）；风险点是 jump-then-mount 一帧空窗（§4.1 的「先 setState 窗口、layoutEffect 写 scrollTop」次序消解）。6.2.108 渲染成本变化未知（NOT_VERIFIED），虚拟化使同时渲染页数有界，方向上对冲。
6. **`overflow-anchor` 行为的引擎差异**：§5.1 选择「默认开启 + 证据驱动切换」，若 WKWebView 的 scroll anchoring 对 spacer 尺寸变化误补偿，需按 §5.1 降级路径处理；该风险在 Playwright（chromium）与打包 WKWebView 双环境各测一次（对应 SEC-01 后的 `verify:prod-render` 门禁，`docs/TASKS.md:136`）。
7. **fit-width 与虚拟化的反馈**：fit-width 页高随容器宽变化（`viewMode.ts:8-14`，含 16px 防抖 padding），ResizeObserver 抖动会放大为全卷高度抖动；沿用现有 16px padding + §5.2 锚点重写，必要时对 containerWidth 做取整降噪（实现期观察）。

---

## 8. 现状与任务卡描述的差异记录（停止条件项，两说并列交 PM）

任务卡根因（`docs/TASKS.md:127`）四项论断的逐条复核：

1. **「calculateReaderRenderRange 只返回 currentPage±2」** —— 属实（`virtualization.ts:16,36-37`，continuous 下窗口 5 页）。
2. **「DOM 没有上/下占位空间」** —— 属实（`ReaderCanvas.tsx:325-363` 仅挂窗口页 + footer，无 spacer）。
3. **「PdfPage 用 intersectionRatio>=0.5 更新 currentPage」** —— 属实（`ReaderCanvas.tsx:531,537`）。
4. **「默认 100% 时页面约 1454px 高、reader 视口约 740px，理论最大可见比例不足 0.5，currentPage 永远停 1」** —— **方向属实、精确口径需一条注记**：
   - 1454px 对应 **A4**（842pt×1.728≈1455）；测试 fixture/兜底是 Letter 612×792（`ReaderCanvas.tsx:234`、`readerUi.test.tsx:14-18`），100% 时 1369px。不影响结论方向。
   - 若视口恰为 740px，A4@100% 的 ratio_max = 740/1455 ≈ **0.509，名义上 ≥ 0.5**——「永远停 1」在 100% 档并非数学必然，而是「零余量、不可靠」（2px 边框已含在 border-box 高度内，但视口高度、`translateX` 布局态、ratio 浮点阈值都会吃掉这 1.3%）；200% 档 ratio ≈ 0.254，才是结构性卡死；结构性失效阈值是 `H(z) > 2V`（V=740 时 A4 约 z > 102%，见 §3.1）。
   - 且 740px 视口值来自任务卡实测，代码无法推导（NOT_VERIFIED，取决于窗口/工具栏/状态栏实际高度）。
   - **两说并列**：任务卡口径（<0.5、永远停 1）在 125% 及以上（V=740 时 ratio ≤0.407）或更矮视口下严格成立；恰在 100%/740px 下 ratio ≈0.509 名义过线，表现为「偶发可推进但链式不可靠」（每次同步只能推进 1 页，一次未过线即断链）。最终行为一致——连续滚动不可用。PM 可据此决定验收矩阵是否要加 125%/150% 边界档（预设里有 1.25/1.5，`src/shared/pdf/types.ts:40-41`）。
5. **滚动容器归属**：任务卡说「reader 视口」，实现语义上的滚动容器是 `main.reader`（`app.css:1471-1476`），`containerRef` 在内层 `.reader__viewport`（`ReaderCanvas.tsx:319-324`）——补 ref 即可，无矛盾，仅提示。

### 范围外缺陷登记（不在本卡修，建议 PM 另行派卡）

- **缩略图/批注列表 off-by-one**：`Sidebar.tsx:488-490` 传 `pageNumber − 1`、`Sidebar.tsx:653` 传 `annotation.pageIndex`（0-based）给 1-based 的 `setCurrentPage`（`AppShell.tsx:1729`、`Sidebar.tsx:197-206` 接线）——点第 N 页缩略图实际落到第 N−1 页。修复需改 `Sidebar.tsx`，超出 RDR-01 允许范围（`docs/TASKS.md:128-129`）；scroll-to-page 合同落地后该缺陷表现不变，建议随 ISS-RDR-03（搜索/侧栏链路卡，`docs/TASKS.md:158-170`）一并收口，并把「页码进制统一为 1-based」写进本合同 §4.3 的约束。

---

## 9. 建议实施切分（供正式 worker 参考，非任务分派）

1. **P1 几何纯函数**：`virtualization.ts` 新增 `PageLayout/pageTop/totalContentHeight/pageAtOffset/scrollTopForPage/currentPageFromCenterline/visiblePageRange` + 单测（§6.2 第一行）。纯增量，先行合入无风险。
2. **P2 spacer 布局 + 滚动窗口**：`DocumentReader` 插 topSpacer/bottomSpacer、continuous 窗口改 scroll 驱动、footer 改读窗口、gap 建模进 slot 节距（§2/§4.4）。
3. **P3 中心线当前页**：scroll handler（rAF 节流）替代每页 IntersectionObserver；移除 `ReaderCanvas.tsx:522-543`。
4. **P4 scroll-to-page 合同**：§4.1/§4.2/§4.3，含搜索页级锚定切换与恢复链路修复。
5. **P5 锚点保持 + 防振荡**：§5.2 zoom/fit-width 锚点重写、§5.3 抑制兜底。
6. **P6 门禁**：fixtures（5/20+ 页生成器）+ production preview Playwright spec + 卡片全部验证命令（`docs/TASKS.md:136`：typecheck / eslint `--max-warnings=0` / reader 单测 / `test:e2e` / 新 spec / `verify:prod-render`）。

验收映射：P2+P3 → 验收①（滚到末页、状态栏一致，`docs/TASKS.md:132`）；P4 → 验收②（跳页 bbox、搜索/缩略图同入口，`docs/TASKS.md:133`）；P2+P5 → 验收③（无肉眼跳变、无振荡，`docs/TASKS.md:134`）；P6 → 验收④（单/双/fit-width 与键盘无回归，`docs/TASKS.md:135`）。
