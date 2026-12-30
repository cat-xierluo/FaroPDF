# ISS-RDR-03 前置审计：逐页文字层状态与检索链路路径地图

- 日期：2026-08-29
- 分支：`chore-prep-textlayer-audit`（只读审计，零代码改动）
- 服务对象：ISS-RDR-03《逐页文字层状态、混合扫描件与可靠检索》（`docs/TASKS.md:158`，当前 `BLOCKED: ISS-RDR-02`）
- 背景：DEC-203（第一阶段收缩为单文档可用版）串行链上的准备任务；文字层「unknown」真机修复链见 DEC-200
- 方法：全量 `rg textLayerStatus` + 对每条生产链路逐文件精读；所有论断附 `file:line`；与任务卡根因描述逐条交叉核对（§6）

## 0. 要点摘要（RESULT 要点，本文件即唯一证据载体）

1. 根因实证：打开时文档级 `textLayerStatus` 只来自第一页探针（`src/modules/reader/pdfReaderService.ts:549` + `:558`），ReaderCanvas 用它 gate 所有页的 TextLayer（`src/components/layout/ReaderCanvas.tsx:473`、`:605`）。任务卡根因描述**逐条印证，无矛盾**。
2. 页级原料已存在但未接入：`PdfPageText.status`（`src/shared/pdf/text.ts:3-9`）与 `readPageText`（`pdfReaderService.ts:384-417`）按页产出 available/missing/unknown；文档级聚合器 `summarizeTextLayerStatus`（`src/modules/search/textSearchService.ts:177-204`）已能产 `partial`，但只活在搜索会话里，从不回写 reader 状态。
3. 死接口：reducer 动作 `reader/setTextLayerStatus`（`src/modules/reader/readerState.ts:49`、`:264-277`）**生产代码零 dispatch**（仅 `readerReducer.test.ts:92`），是 RDR-03 页级化时现成的扩展点。
4. 跨 item 命中「半通」：搜索命中列表能找到跨 item 命中（`textSearchService.ts:261-293` 在拼接文本上 indexOf），但高亮矩形是 item 级（`computeTextItemRects`，`:390-419`，注释 `:383-389` 明说跨 item 不覆盖）→ 结果列表有命中、页内画不出矩形。
5. 四个卡外事实：`poor` 聚合分支当前不可达（无 producer）；`needs-ocr` 搜索状态无 UI 消费；`indexMore`/`pendingPageCount` 续索引能力无 UI（验收 3 的「进度」面不存在）；`findTextRects` 链路**不受** `textLayerStatus` gate（与 TextLayer 选择链路行为不对称）。

---

## 1. `textLayerStatus` 的读取源头、类型定义、状态机

### 1.1 类型定义

- **状态枚举**：`src/shared/pdf/types.ts:21`
  ```ts
  export type TextLayerStatus = "unknown" | "available" | "partial" | "missing" | "poor";
  ```
- **文档级字段**：`src/shared/pdf/reader.ts:9`（`ReaderLoadedMetadata.textLayerStatus`，打开元数据）；`src/shared/pdf/types.ts:58`（`PdfDocumentState.textLayerStatus`，运行时文档状态）；`types.ts:22` 另有 `OcrStatus = "not-needed" | "needed" | "running" | "completed" | "failed"`，`types.ts:59` `PdfDocumentState.ocrStatus`。
- **页级字段**：`src/shared/pdf/text.ts:3-9`
  ```ts
  export interface PdfPageText {
    pageIndex: number; text: string; status: TextLayerStatus; itemCount: number; charCount: number;
  }
  ```
  页级复用同一枚举，但当前 producer 只会产出其中 3 个值（见 1.3）。

### 1.2 文档级探针：只读第一页（根因实证）

`src/modules/reader/pdfReaderService.ts`，`loadPdfFromBytes`：

- `:549` `const firstPage = await document.getPage(1);`
- `:558` `const textLayerStatus = await readTextLayerStatus(firstPage);`
- `:560-568` 塞进 `metadata.textLayerStatus`（`:567`），随 `loadSucceeded` 一次性进入状态机。

探针实现 `readTextLayerStatus`（`:142-157`）：

```ts
const textContent = await page.getTextContent();
return extractTextItems(textContent).length > 0 ? "available" : "missing";
// catch → console.warn + return "unknown"（:150-156，DEC-200 链路加的诊断）
```

- 判据只有「非空 text item 数 > 0」，无质量维度；`getTextContent` 抛错一律 `unknown`（真机根因见 `:114-127` 注释：standardFontDataUrl 缺失/解析失败，DEC-200 修复）。
- 除首页外**没有任何其他页参与文档级状态**。

### 1.3 页级 producer：readPageText（已存在，未被文档级状态消费）

`pdfReaderService.ts:384-417`：

- `:397-407` 正常路径：`status: textItems.length > 0 && text.length > 0 ? "available" : "missing"`，附 `itemCount`/`charCount`；
- `:387-394` 页对象无 `getTextContent` → `unknown`；`:408-416` 抛错 → `unknown`。
- **定性**：页级永不产出 `partial`/`poor`；「失败」与「真无文字」在页级都坍缩成 `unknown`/`missing`，验收 2「单页异常不把整份 PDF 标成 unknown」和「失败可见」需要在这里先区分 error 与语义 missing。

### 1.4 状态机（readerState）

`src/modules/reader/readerState.ts`：

- **初始写入**：`loadSucceeded`（`:119-147`）→ `document.textLayerStatus = metadata.textLayerStatus`（`:132`）；派生 `ocrStatus: metadata.textLayerStatus === "missing" ? "needed" : "not-needed"`（`:133`）。
- **运行时更新动作**：`reader/setTextLayerStatus`（类型 `:49`，case `:264-277`）——文档级覆盖 `textLayerStatus`，并把 `missing` 派生为 `ocrStatus:"needed"`（`:274`）。**rg 全仓验证：生产代码无任何 dispatch 点**，唯一调用在 `readerReducer.test.ts:92`。这是死接口。
- **无页级存储**：`ReaderState`（`:14-35`）只有 `document: PdfDocumentState` + `pageViewports: PdfPageViewport[]` + `renderRange`，没有任何 per-page 文字层状态容器。

---

## 2. 组件层消费：文档级 vs 页级（TextLayer 渲染条件链）

### 2.1 状态传递链

`AppShell.tsx:1349`（`readerState={reader.state}`）→ `ReaderCanvas.tsx:344` `textLayerStatus={document.textLayerStatus}` → 每个 `PdfPage` 的 props（`ReaderCanvas.tsx:380`）。**所有页拿到的是同一个文档级值**。

### 2.2 TextLayer 渲染条件链（两处硬 gate）

- **effect gate**：`ReaderCanvas.tsx:471-491`
  ```ts
  if (!container || !renderTextLayer || textLayerStatus !== "available" || renderFailed) return;
  ```
  非 `available` 直接早退；渲染失败走 `console.warn` + `container.replaceChildren()`（`:484-486`），fail-closed、无重试 UI、不落任何页级状态。
- **DOM gate**：`ReaderCanvas.tsx:605`
  ```tsx
  {showCanvas && renderTextLayer && textLayerStatus === "available" && (
    <div className="pdf-text-layer" ref={textLayerRef} />
  )}
  ```
- TextLayer 渲染本体在 `pdfReaderService.ts:257-295`（pdfjs `TextLayer` + `streamTextContent`，支持 AbortSignal；页对象不支持流式时抛错由调用方 fail-closed）。

### 2.3 文字选择与翻页点击对 TextLayer 的依赖

- `PdfPage.handlePageClick`（`ReaderCanvas.tsx:553-580`）：点击落在 `textLayerRef` 内（`:564-570`）不翻页——扫描页无 span，点「文字位置」会被当成空白翻页。
- 拖选能力完全来自 TextLayer span；文档级 gate 非 available 时所有页无 span → 任务卡「后页选择会被错误禁用」的机制落点。

### 2.4 文档级状态的其他 UI 表面

| 表面 | 位置 | 说明 |
|---|---|---|
| 每页 badge（视觉页级、实为文档级） | `ReaderCanvas.tsx:639-648`，`data-testid=text-layer-badge-${pageNumber}`，class 按同一 status | 混合文档里扫描页也显示「文字层可用」 |
| 状态栏文字层标签 | `StatusBar.tsx:55`（`document?.textLayerStatus ?? "unknown"`）+ `:96` | 唯一状态栏表面，文档级 |
| OCR banner | `ReaderCanvas.tsx:303-318`，`document.ocrStatus === "needed"` | 文档级全文横幅「需要 OCR 后才能搜索和复制」 |
| 缩略图 OCR 标记 | `AppShell.tsx:1725` `ocrNeeded={document?.ocrStatus === "needed"}` → `Sidebar.tsx:88,204,401,534,554`（`ThumbnailStatusMarkers`） | 每页缩略图打同一标记 |
| 标签字典 | `src/modules/reader/readerLabels.ts:10-16`；`src/shared/i18n/dictionaries.ts:69,170,274` | 五态中文名已备齐（部分/较差 均有词条） |

### 2.5 定性

- 组件层是「单值多页」结构：`PdfPage` 的 props/дом 都已按页实例化，唯一缺的是**页级状态输入**。改造成本集中在数据面（§1.4），不在组件结构面。

---

## 3. 搜索索引构建链路

### 3.1 会话与索引构建

`src/modules/search/textSearchService.ts`：

- 会话：`createTextSearchSession`（`:71-171`），`indexedPages: Map<number, PdfPageText>`（`:72`）。
- 索引：`indexPages`（`:110-116`）逐页调 `source.readPageText(pageIndex)` —— 即 `reader.getPageText`（`useReaderController.ts:383-391`）→ `loadedDocument.getPageText` → `readPageText`（§1.3）。
- 批次：`resolveSearchBatch`（`:304-317`），默认 `batchSize=8`（`:68`），`startPageIndex` 从当前页开始环形铺开。
- 控制器：`useTextSearchController.ts`——首批 `search`（`:90-99`，带 `startPageIndex: currentPageIndex`）；续索引 `indexMore`（`:104-119`）；文档切换防护（`:48-69`，切文档后旧 readPageText 抛错丢弃）。文档打开入口：`App.tsx:179-184`。
- **进度面缺失**：`indexMore`/`pendingPageCount`/`indexedPageIndexes` 在生产组件零消费（rg 仅命中 `ReaderCanvas.test.tsx:225-226`、`Toolbar.test.tsx:66` 的 fixture/mock）。验收 3 要求的「明确进度/取消」目前**没有 UI 载体**；`reset()`（`textSearchService.ts:169`、`useTextSearchController.ts:159-163`）是仅有的取消语义。

### 3.2 命中：跨 item 命中能进结果列表

`findSearchHits`（`textSearchService.ts:261-293`）：在**拼接后的页文本**（`page.text`，由 `joinTextItemsForSearch` `pdfReaderService.ts:431-443` 生成，含跨 item 空格决策 `:445-467`）上做归一化 `indexOf`（`normalizeSearchQuery` `:173-175`），命中以**字符区间** `range:{start,end}` 记录。→ **跨 item 词组命中在搜索结果列表里是完整可用的**。

### 3.3 高亮矩形：item 级，跨 item 不覆盖

- 生产函数 `computeTextItemRects`（`textSearchService.ts:390-419`），注释（`:383-389`）明确：
  > v1 为 **item 级**高亮（整个 text run 一个矩形…）；跨 item 的命中不覆盖（搜索引擎的拼接命中仍进结果列表，只是页内不画矩形）。
- 实现：`item.str.toLowerCase().includes(normalized)`（`:401`）→ 命中整个 item 的包围盒；`transform[4]/[5]` + `width/height` 翻转 y（`:408-416`），输出 PDF pt 域、页面左上原点。
- 数据链：`pdfReaderService.findTextRects`（`:575-585`，按页重读 raw items → `computeTextItemRects`）→ `useReaderController.findTextRects`（`:432-440`）→ `AppShell.tsx:1353` → `PdfPage` effect（`ReaderCanvas.tsx:433-455`，`highlights.length > 0` 才调）→ 渲染层 `:610-631`（`rect.x * zoom` 定位）。
- **缺陷定性（关键）**：跨 item 命中会生成 `highlights`（`:435` 通过）→ 触发 `findTextRects` → `computeTextItemRects` 对这些命中返回 `[]` → active hit 靠 `data-active-hit` 页框滚动（`:201-215`）与矩形级 `scrollIntoView`（`:458-466`，此时无矩形可滚）定位到页，但**页内无高亮矩形**。用户感知为「列表说有、页面找不到」。

### 3.4 搜索侧的文档级状态与 needs-ocr

- `summarizeTextLayerStatus`（`textSearchService.ts:177-204`）：对**已索引页**聚合——`:184` `poorPages = status==="poor" || (status==="available" && charCount===0)`；`:187-203` 优先级 missing → poor → partial → available → partial/unknown。
  - **坑 A**：`expectedPageCount = source.pageCount`（`:195-197` `availablePages < expectedPageCount → partial`），未索引页也被计入 → 索引中途大文档几乎必然先报 `partial`。RDR-03 做「文档级 partial 判定」时必须区分「未索引」与「确认缺失」。
  - **坑 B**：页级 producer（§1.3）永不产 `poor`，`available && charCount===0` 在 `:404` 的判据下也不可能 → **`poor` 分支当前不可达**（rg 验证 `src/modules/ocr`、`src/modules/preprocess` 无 `"poor"` producer）。
- `needs-ocr` 状态：`resolveSearchStatus`（`:319-345`，`:336-338` `missing-text-layer && hits===0 → "needs-ocr"`）——**无生产 UI 消费**（`SearchResultsPanelProps` 无 status 字段，`SearchResultsPanel.tsx:21-33`）；面板靠 `ocrHint` 呈现同类信息。

---

## 4. OCR hint 聚合点

- **唯一文案聚合点**：`buildSearchOcrHint(textLayerStatus)`（`textSearchService.ts:206-235`），输入是 §3.4 聚合出的文档级 status，产出三种提示：`missing-text-layer`（`:207-214`「缺少可搜索文字层，建议先 OCR」）/ `poor-text-layer`（`:216-223`）/ `partial-text-layer`（`:225-233`「部分页面缺少…」）。
- **消费链**：`buildState`（`:85-86`）→ `TextSearchState.ocrHint`（`:44`）→ `AppShell.tsx:1438` `searchOcrHint={search.state.ocrHint}` → `RightPanel.tsx:272` → `SearchResultsPanel.tsx:143-147` 渲染 message + 按钮 → `requestOcr` → `App.tsx:182` `setActiveMode("ocr")`。
- **独立第二条链（非 search 模块）**：`metadata.textLayerStatus === "missing"` → `ocrStatus:"needed"`（`readerState.ts:133`）→ 阅读区 banner（`ReaderCanvas.tsx:303-318`）+ 缩略图标记（`AppShell.tsx:1725` → `Sidebar.tsx`）。**两条链的输入都最终源自第一页探针**。
- OCR 模块本身（`src/modules/ocr`）不读 `textLayerStatus`（rg 验证零命中）；「纯扫描提示」在纯扫描文档（首页 missing）下由 banner + hint 双面呈现，混合文档下两条链都可能失真（§6）。

---

## 5. RDR-03 需要动的接口点清单（按验收反推）

### 验收 1：fixture A/B 得 `partial` 聚合；文字页可选、扫描页无假文字层

| # | 接口点 | 现状证据 | 需要的动作类型 |
|---|---|---|---|
| 1a | `pdfReaderService.ts:549-567` 打开链 | 只探首页 | 逐页（或懒）探针；`ReaderLoadedMetadata`（`reader.ts:3-10`）需增页级状态载体 |
| 1b | `ReaderState`（`readerState.ts:14-35`）/ `PdfDocumentState`（`types.ts:47-61`） | 无 per-page 状态容器 | 新增页级 map/数组；`readPageText`（`:384-417`）已是天然数据源 |
| 1c | `reader/setTextLayerStatus`（`readerState.ts:49,264-277`） | 文档级、生产零 dispatch 的死接口 | 扩展为页级 action 或并排新增；聚合回写复用此通道 |
| 1d | `ReaderCanvas.tsx:344,473,605` | gate 吃文档级单值 | `PdfPage` 改吃页级值；badge（`:639-648`）随之变真页级 |
| 1e | `ocrStatus` 派生（`readerState.ts:133,274`） | 只认文档级 `missing` | 改为聚合判定；可复用 `summarizeTextLayerStatus`（注意 §3.4 坑 A/B；该函数在 search 模块，reader 侧复用需处理模块方向，先例见 `textSearchService.ts:366` 注释的解耦意图与 `contracts.test.ts:335-350` 模块边界合同） |

### 验收 2：每页失败可见可重试；单页异常不污染整卷

| # | 接口点 | 现状证据 | 需要的动作类型 |
|---|---|---|---|
| 2a | `readTextLayerStatus` catch（`pdfReaderService.ts:150-156`）、`readPageText` catch（`:408-416`） | 失败 → `unknown`，与「无文字」不可区分 | 页级引入 error 语义（枚举或伴生字段），失败落页不落卷 |
| 2b | TextLayer 失败路径（`ReaderCanvas.tsx:479-487`） | console.warn + 清容器，无用户可见反馈 | 页级失败 UI + 重试入口；`renderTextLayer` 已支持 signal（`pdfReaderService.ts:257-295`），重试 = 重新触发 effect |
| 2c | 状态回写通道 | 死 action（§5 1c） | 重试成功后回写页级状态走同一 action 族 |

### 验收 3：全卷索引 + 明确进度/取消；跨 item 命中字符级/合并矩形

| # | 接口点 | 现状证据 | 需要的动作类型 |
|---|---|---|---|
| 3a | `indexMore`/`pendingPageCount`（`useTextSearchController.ts:104-119`、`textSearchService.ts:87`） | 能力已备、UI 缺位（§3.1） | `SearchResultsPanelProps`（`SearchResultsPanel.tsx:21-33`）增进度/续索引/取消 props；取消可基于 `reset`（`useTextSearchController.ts:159-163`）定义合同 |
| 3b | `computeTextItemRects`（`textSearchService.ts:390-419`） | item 级整块矩形；跨 item 返回 `[]` | 字符级推进 + 跨 item 合并；注释 `:387` 已点名「pdf.js viewer 的字符级推进算法留后续」 |
| 3c | 字符 offset ↔ item 几何映射 | 拼接语义在 `joinTextItemsForSearch`（`pdfReaderService.ts:431-443`，含 `:445-467` 空格决策） | 命中 `range`（拼接文本坐标）必须与 item 边界对齐——需要同一份拼接日志或把拼接逻辑下沉共用，避免两处实现漂移 |
| 3d | 矩形渲染层（`ReaderCanvas.tsx:610-631`） | 吃 `TextItemRect[]`、`× zoom` 定位 | 合并矩形输出同构即无需改 UI 层 |

### 验收 4：跳未渲染页按 ISS-RDR-01 scroll-to-page 合同定位

- 现有滚动实现：active hit → `scrollIntoView`（`ReaderCanvas.tsx:201-215`，`data-page-number` + `data-active-hit`）；active 矩形 → `:458-466`。RDR-03 只需对齐 RDR-01 落地后的合同；本审计不展开。

---

## 6. 与 `docs/TASKS.md` ISS-RDR-03 根因描述交叉核对（`docs/TASKS.md:158-170`）

| 任务卡论断（`:161`） | 审计结论 | 证据 |
|---|---|---|
| 「打开时只读第一页 `textLayerStatus`」 | **印证** | `pdfReaderService.ts:549`（`getPage(1)`）、`:558`（`readTextLayerStatus(firstPage)`）、`:567`（入 metadata） |
| 「ReaderCanvas 按文档级状态决定所有页是否渲染 TextLayer」 | **印证** | `ReaderCanvas.tsx:344`（文档级下发）、`:473`（effect gate）、`:605`（DOM gate） |
| 「第一页扫描、后页有文字时，后页选择会被错误禁用」 | **印证**（机制精确化，见下注） | `readerState.ts:133`（missing→needed）、`ReaderCanvas.tsx:473/605`（全部页无 span）、选择依赖 span（`:553-580`） |
| 「第一页有文字、后页扫描时，又不会准确提示部分缺失」 | **印证** | 文档级=`available` → `ocrStatus:"not-needed"`（`readerState.ts:133`）、状态栏「可用」（`StatusBar.tsx:55,96`）、badge 全「可用」（`ReaderCanvas.tsx:639-648`）；`partial` 在 reader 侧**无任何 producer**（只有 search 侧 `summarizeTextLayerStatus:195-197` 产出且不回写） |
| 「搜索矩形仍是 text item 级，跨 item 命中无法正确高亮」 | **印证** | `textSearchService.ts:390-419` + 自述注释 `:383-389`；用户可见症状链见 §3.3 |
| （停止条件 `:170`：「不要用『第一页可用』或『存在 span』作为完成证据」） | 与现状呼应：现有探针判据恰是「item 数 > 0」（`pdfReaderService.ts:149`） | — |

**矛盾记录：未发现代码与任务卡矛盾。** 两条卡外补充事实（不推翻卡片，但影响方案设计）：

1. **搜索链路不受文档级 gate**：`findTextRects` 调用条件只有 `highlights.length > 0`（`ReaderCanvas.tsx:435`），不看 `textLayerStatus`。即 fixture A（首页扫描、后页有文字）里，后页命中**其实能画出 item 级矩形**——被禁用的只有 TextLayer 选择/点击语义。任务卡「后页选择会被错误禁用」限定在选择，表述准确；实施时勿误以为搜索矩形也全灭。
2. **§3.4 坑 A**：`summarizeTextLayerStatus` 的 `expectedPageCount` 语义会把「还没索引到」算成「缺」，直接复用会得到索引期假 `partial`。

## 7. rg 完整性验证：`textLayerStatus` 全消费点清单

`rg -n "textLayerStatus"`（全仓，排除 node_modules）逐条归类，生产代码消费点**已全部覆盖于 §1-§4**：

- **producer**：`src/modules/reader/pdfReaderService.ts`（`:142-157` 探针、`:384-417` 页级、`:549-567` 文档级、`:575-585` findTextRects）
- **状态机**：`src/modules/reader/readerState.ts`（`:49` action、`:132-133`、`:264-277` case）
- **组件**：`src/components/layout/ReaderCanvas.tsx`（`:344,407,473,491,605,640,644,647`）、`src/components/layout/StatusBar.tsx`（`:55,96`）
- **search 聚合**：`src/modules/search/textSearchService.ts`（`:43,85,105,206-235,256`）
- **i18n/标签**：`src/modules/reader/readerLabels.ts:10`、`src/shared/i18n/dictionaries.ts:69,170,274`
- **shared 合同 fixture**：`src/shared/contracts.test.ts:57`
- **test fixtures（不影响生产行为）**：`AppShell.test.tsx`、`ReaderCanvas.test.tsx`、`Toolbar.test.tsx`、`searchUi.test.tsx`、`ExportDeliveryPanel.test.tsx`、`PageOrganizerWorkspace.test.tsx`、`useReaderController.test.tsx`、`pdfReaderService.test.ts`、`readerReducer.test.ts`、`readerUi.test.tsx`、`readerModeTools.test.ts`、`textSearchService.test.ts`
- `App.tsx` / `AppShell.tsx` 不直接读 `textLayerStatus`（仅透传 `reader.state` / `search.state`）；`src/modules/ocr`、`src/modules/preprocess` 零引用。

---

## 附：引用与边界

- 引用决策（既有号，未新增）：DEC-203（第一阶段单文档可用版收缩，`docs/DECISIONS.md:8093`）、DEC-200（QA-02 真机收口/legacy 构建/standard_fonts——「文字层未知」修复链，`docs/DECISIONS.md:8046`）。
- 本文件为纯审计产物：零代码改动；未修改 `docs/TASKS.md`、`README.md`、`CHANGELOG.md`、`docs/DECISIONS.md` 及 `docs/plans/` 其他文件。
- 未验证范围：本审计为静态代码审读，未运行应用做行为复现（任务性质为只读路径地图，无运行时断言要求）。
