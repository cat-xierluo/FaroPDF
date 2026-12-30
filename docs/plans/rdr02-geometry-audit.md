# ISS-RDR-02 前置审计：逐页几何 / 混合尺寸 / 旋转渲染链路现状地图

- **日期**：2026-08-29
- **性质**：只读代码审计（零代码改动），为 ISS-RDR-02 正式开工提供 file:line 级路径地图。
- **分支**：`chore-prep-geo-audit`（worker-geo）
- **决策引用**：仅引用既有 DEC-203（单文档可用版重组）；本审计不新增 DEC 号。
- **验证方式**：全部论断来自静态阅读 + `grep -rn` 全量扫描（沙箱内 `rg` 不可用，`grep -rn` 等价覆盖，见 §8）；运行时行为未验证（未启动应用），实拍类结论标注 NOT_VERIFIED。
- **要点摘要**（详见各节）：`pageViewports` 在生产代码里恒为**单元素数组**（只装第一页 viewport）；`ReaderCanvas` 用 `[0]` 推出全卷统一宽高；用户旋转只以 CSS `rotate()` 作用在 section 上，PDF.js 全部 6 处 `getViewport` 调用**都不传 rotation**；容器、canvas、TextLayer、搜索矩形、批注 overlay、涂黑坐标共 6 条几何链各有独立真值来源；混合尺寸文档中每页容器被复制成第一页尺寸，而 canvas/文字层实际按每页真实 viewport 出图（旋转 0° 时内容自洽、布局盒错；旋转≠0° 时内容与布局同时错）。

---

## 1. `pageViewports` 的构建与消费

### 1.1 构建：恒为单元素数组

`pageViewports` 的类型声明是数组（`src/modules/reader/readerState.ts:17`）：

```ts
pageViewports: PdfPageViewport[];
```

但生产代码只有一处赋值——文档加载成功时，装入**仅第一页**的 `initialViewport`（`src/modules/reader/readerState.ts:141`）：

```ts
pageViewports: [metadata.initialViewport],
```

`initialViewport` 在加载时只读第一页构建（`src/modules/reader/pdfReaderService.ts:549-557`）：

```ts
const firstPage = await document.getPage(1);
const firstViewport = firstPage.getViewport({ scale: 1 });
const initialViewport: PdfPageViewport = {
  pageIndex: 0,
  width: firstViewport.width,
  height: firstViewport.height,
  rotation: normalizeRotation(firstViewport.rotation ?? firstPage.rotate),
  scale: 1,
};
```

其类型为单数（`src/shared/pdf/reader.ts:8`：`initialViewport: PdfPageViewport`）。清空点：`loadStarted`（readerState.ts:112）、`loadFailed`（:153）、`passwordCancel`（:176）、初始态（:67）。

> PageOrganizerWorkspace 的注释直接印证这一现状（`src/components/layout/PageOrganizerWorkspace.tsx:563-564`）：
> "readerState.pageViewports 只含首页视口（虚拟化设计），故按页懒取"。

### 1.2 消费点全量清单（非测试代码）

| 消费点 | 位置 | 用法 | 问题定性 |
|---|---|---|---|
| ReaderCanvas 布局 | `src/components/layout/ReaderCanvas.tsx:234-236` | `const baseViewport = pageViewports[0] ?? { width: 612, height: 792, rotation: 0, scale: 1 }`，取 `width/height` 推出**全卷所有页**的 `pageWidth/pageHeight` | P0 根因本体：第一页尺寸复制给全卷（印证任务卡根因①） |
| AppShell 批注/涂黑 overlay viewport | `src/components/layout/AppShell.tsx:502` | `reader.state.pageViewports.find((v) => v.pageIndex + 1 === currentPageNumber)` | 单元素数组 ⇒ **只有第 1 页能匹配**；当前页 ≠1 时 `overlayViewport = null`，AnnotationOverlay / RedactionOverlay 整个不渲染（AppShell.tsx:1366、1396 的挂载条件）——批注功能在第 2 页起静默消失 |
| PageOrganizer 尺寸标签 | `src/components/layout/PageOrganizerWorkspace.tsx:573` | 不用 `pageViewports`，改走每页 `getPageViewport(pageNumber - 1)` 懒取 | 绕过 bug 的旁路样本：每页 viewport API 已存在且可用 |
| 控制器兜底 API | `src/modules/reader/useReaderController.ts:422-429` | `getPageViewport(pageIndex, scale)` → `loadedDocument.getPageViewport`；无文档时兜底 612×792 | RDR-02 viewport registry 的现成种子 |

测试 fixture 一律手工构造 `pageViewports`（如 `ReaderCanvas.test.tsx:29`、`AppShell.test.tsx:270/312/852/1053` 传入多页数组），**生产链路从不产生多页数组**——测试覆盖形态与运行时真实形态脱节，这解释了为什么"首页复制"未被抓过。

### 1.3 每页 viewport 的真实来源已存在

服务层已有逐页读取能力（`src/modules/reader/pdfReaderService.ts:159-170`）：

```ts
async function readPageViewport(document, pageIndex, scale = 1): Promise<PdfPageViewport> {
  const page = await document.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale });
  return { pageIndex, width: viewport.width, height: viewport.height,
           rotation: normalizeRotation(viewport.rotation ?? page.rotate), scale };
}
```

在 `loadPdfFromBytes` 返回值上暴露为 `getPageViewport`（pdfReaderService.ts:569）。注意 `rotation` 字段记录的是**页面自身 /Rotate**（PDF.js `getViewport` 不传 rotation 时默认用 `page.rotate`），不是用户阅读旋转。

## 2. 旋转实现链

### 2.1 状态来源：文档级 reducer，与 PDF.js 无关

```
Toolbar 旋转按钮 (readerModeTools.ts:20-37, onClick → reader.rotateClockwise/CounterClockwise)
RightPanel「视图」设置 (AppShell.tsx:1654-1660, onRotate)
  → useReaderController.rotateClockwise/rotateCounterClockwise/setRotation (useReaderController.ts:328-338)
  → dispatch "reader/rotate" / "reader/setRotation"
  → readerReducer 只改 document.rotation（readerState.ts:224-243；rotateBy 四档归一 :89-93；加载初值 rotation: 0 :130）
  → 会话持久化含 rotation（useReaderController.ts:252-276；ReaderSession.rotation 类型 shared/pdf/types.ts:69）
```

`PageRotation = 0 | 90 | 180 | 270`（`src/shared/pdf/types.ts:23`）；`PdfDocumentState.rotation`（types.ts:56）。

### 2.2 唯一作用点：CSS transform 作用于整个 section

`document.rotation` 在渲染层的**唯一**消费点是每页 section 的内联样式（`src/components/layout/ReaderCanvas.tsx:591`）：

```tsx
style={{ ...pageStyle, transform: rotation ? `rotate(${rotation}deg)` : undefined, transformOrigin: "center center" }}
```

CSS 文件里没有任何 `rotate(` 规则（grep 0 命中）；`data-rotation` 属性（ReaderCanvas.tsx:588）无 CSS 消费方。**旋转不进入任何 PDF.js 调用。**

### 2.3 PDF.js `getViewport` 调用点：6 处，全部不传 rotation

生产代码全部 `getViewport` 调用集中在 `pdfReaderService.ts`（grep 全量核verified）：

| # | 位置 | 调用 | 用途 | 是否含用户旋转 |
|---|---|---|---|---|
| 1 | pdfReaderService.ts:161 | `getViewport({ scale })` | `readPageViewport` → `pageViewports`/`getPageViewport` | 否 |
| 2 | pdfReaderService.ts:183 | `getViewport({ scale: zoom })` | `renderPageToCanvas` 主渲染 | **否——canvas 按未旋转 viewport 出图的直接证据** |
| 3 | pdfReaderService.ts:225 | `getViewport({ scale: 1 })` | `renderThumbnail` 算 scale | 否 |
| 4 | pdfReaderService.ts:228 | `getViewport({ scale })` | `renderThumbnail` 出图 | 否 |
| 5 | pdfReaderService.ts:273 | `getViewport({ scale: zoom })` | `renderTextLayer` 文字层 | 否 |
| 6 | pdfReaderService.ts:550 | `getViewport({ scale: 1 })` | 首页 `initialViewport` | 否 |

接口签名层面旋转就传不进来：`getViewport` 的 mock 类型只收 `{ scale }`（pdfReaderService.ts:24）；`LoadedPdfDocument.renderPageToCanvas / renderTextLayer` 签名（pdfReaderService.ts:74-94）与控制器直通实现（useReaderController.ts:394-407、443-456）均无 rotation 参数。`PdfJsViewportLike.rotation`（:14-15）只有 readPageViewport:167 读过一次。

## 3. 双重几何：六条几何链各自的"真值来源"

以 90° 旋转 + A4 竖版首页（612×792pt）+ 100% 缩放为例（`PDF_EXPERT_FIXED_ZOOM_SCALE = 1.728`，ReaderCanvas.tsx:16；非 fit-width 时 `renderZoom = effectiveZoom × 1.728`，ReaderCanvas.tsx:254-256）：

| 几何链 | 真值来源 | 90° 时的实际尺寸 | 证据位置 |
|---|---|---|---|
| **容器（section + .page-container）** | `pageViewports[0]` 宽高经 `isRotatedSideways` **预对调**（effectivePageWidth=792, effectivePageHeight=612）× renderZoom | 布局盒 1369×1057px（横版） | ReaderCanvas.tsx:239-241（对调）、257-258（round）、277-284（pageStyle）、593（page-container 内联 width/height） |
| **canvas JSX 属性** | 与容器同源的 `pageWidth/pageHeight` | 属性 1369×1057（横版） | ReaderCanvas.tsx:596-601（`width={pageWidth} height={pageHeight}`） |
| **canvas 实际 backing store + CSS** | `renderPageToCanvas` 命令式覆写：**未旋转** viewport × zoom（× dpr） | CSS 1057×1369px（竖版）、backing × dpr | pdfReaderService.ts:183（viewport）、191-194（覆写 canvas.width/height/style） |
| **TextLayer** | `.pdf-text-layer` `position:absolute; inset:0` 填满容器（= 对调后横版盒）；内部 span 坐标由 pdfjs TextLayer 按**未旋转** viewport transform 计算，`--total-scale-factor = viewport.scale`（=zoom） | 盒是横版、span 排版是竖版域 | app.css:1913-1927（inset:0, overflow:clip）、pdfReaderService.ts:273-280 |
| **搜索高亮矩形** | pt 域矩形（左上原点）× zoom 直接定位；pt 来自**逐页真实** text item transform + 逐页 `readPageViewport(pageIndex, 1).height`（这一点是逐页正确的） | 与 canvas 内容同域（未旋转域），随 section 一起被 CSS 旋转 | textSearchService.ts:390-419（computeTextItemRects）、pdfReaderService.ts:583-584（逐页 height）、ReaderCanvas.tsx:616-630（`rect.x * zoom` 定位）、app.css:1955-1960（.page-search-rects inset:0） |
| **批注 overlay / 涂黑** | 两个来源拼的：pt 域 = `pageViewports.find(当前页)`（实际上只有第 1 页有值）；屏幕域 = `.page-container` 的 `getBoundingClientRect()`（**含 CSS 旋转变换后的包围盒**） | 第 1 页 + 90° 时：pt 是未旋转 612×792，屏幕 rect 是对调后横版盒的旋转 bbox，两轴缩放映射互错 | AppShell.tsx:502-509（viewport）、511-563（placement 用 pageRect）、AnnotationOverlay.tsx:134-143（localPoint 按 viewport.width/rect.width 缩放）、516-521（百分比定位 + y 翻转）、AppShell.tsx:657-674 + redactionCoords.ts:39-54（涂黑 screen→pdf 用 canvas rect） |

**结构性结论**：旋转 ≠0 时至少三套互相矛盾的几何同时存在——
1. 容器布局盒：对调后尺寸 + CSS rotate（transform 不改变布局盒，布局仍按横版参与 flex/滚动/IntersectionObserver）；
2. canvas/文字 span/搜索矩形：未旋转域的内容，随 section 一起视觉旋转（三者内部互相对齐）；
3. 批注/涂黑的屏幕↔pt 映射：拿变换后的屏幕盒去映射未旋转 pt 域，90/270 时轴互换，系统性错位。

点击几何同样分裂：`handlePageClick` 用 `getBoundingClientRect()` 后按屏幕宽度对半分左右翻页（ReaderCanvas.tsx:553-580），90/270 时 rect 是旋转包围盒，"左半 = 上一页"的语义错位；当前页判定 `IntersectionObserver ≥ 0.5`（ReaderCanvas.tsx:522-543）观察的是 section 布局盒（该问题归 ISS-RDR-01 重建，见 docs/TASKS.md:123-138）。

## 4. 混合页面尺寸场景：非第一页会发生什么

以"第 1 页 A4 竖版、第 2 页 A4 横版"为例，rotation=0：

- **容器**：第 2 页 section/.page-container 的 `pageStyle` 宽高与第 1 页**完全相同**——`DocumentReader` 只算一次 `pageWidth/pageHeight`（ReaderCanvas.tsx:257-258），同一份 `pageStyle` 传给 `visiblePageNumbers.map` 里的每个 `PdfPage`（ReaderCanvas.tsx:325-348）。即**宽高是复制，不是"错误计算"**——横版第 2 页被塞进竖版第 1 页的布局盒。
- **canvas 内容**：`renderPageToCanvas` 按第 2 页**真实** viewport 出图并覆写 canvas CSS（pdfReaderService.ts:181-194），CSS 尺寸是横版 → 溢出竖版容器（`.page-container` 无 overflow 裁剪），`.pdf-page` 的边框/阴影框（app.css:1629-1635）仍是竖版。
- **文字层/搜索矩形**：span 与 pt 矩形都来自第 2 页真实 viewport/text item（pdfReaderService.ts:273、583-584），与 canvas 内容互相对齐——但都被装在错误尺寸的容器里。
- **内建旋转的页**（页面 /Rotate=90 而首页 /Rotate=0）：`initialViewport` 只存首页（pdfReaderService.ts:549-557），该页真实宽高从未进入 `pageViewports`；canvas 虽按含 /Rotate 的 viewport 渲染（getViewport 默认用 page.rotate），布局盒仍是首页的——同类复制问题，只是"旋转"来自文件而非用户。
- **结论**：混合尺寸文档现在表现为"所有页布局盒 = 首页尺寸；每页渲染内容按真实尺寸溢出或留白；页边框、点击翻页对半线、IntersectionObserver、批注 overlay（第 ≥2 页直接不渲染）全部失真"。

## 5. DPR / Retina backing store 处理点

- **主渲染**（pdfReaderService.ts:184-205）：`dpr = devicePixelRatio > 0 ? dpr : 1`；backing = `Math.floor(viewport.width * dpr)` / 同高；CSS 钉在 `Math.floor(viewport)`；`page.render` 传 `transform: [dpr,0,0,dpr,0,0]`。这是 ISS-QA-17 的修复点（注释 :184-187），与 RDR-02 验收"Retina DPR=2 backing store 仍正确"直接相关——RDR-02 把 viewport 换成 rotated viewport 时此模式需原样保留。
- **缩略图**（pdfReaderService.ts:229-241）：同样 backing × dpr，但**不写 canvas.style**（注释 :211-217：显示尺寸归调用方 CSS 所有）。
- **TextLayer**：矢量 span，不受 DPR 影响（pdfReaderService.ts:249-253 注释明确）。
- **隐患点**：ReaderCanvas JSX 给 canvas 的 `width/height` 属性（:598-600）是 DPR 无感知的对调值，渲染成功前有一帧按该尺寸占位，渲染后被服务层命令式覆写——RDR-02 重构时应让 JSX 不再预设 canvas 尺寸（或与 registry 同源）。
- 另有一个 ≤1px 的 round/floor 差异：容器用 `Math.round(effective × renderZoom)`（ReaderCanvas.tsx:257-258），canvas CSS 用 `Math.floor`（pdfReaderService.ts:193-194）——在 ≤2px 验收容差内，但统一后更干净。

## 6. RDR-02 需要动的接口点清单（按验收反推）

对照 docs/TASKS.md:140-156 的推进步骤与验收条目：

1. **viewport registry（验收：每页容器 bbox 与 canvas bbox 误差 ≤2px；缩略图/单页/双页/连续用真实逐页比例）**
   - `loadPdfFromBytes`：`initialViewport`（pdfReaderService.ts:549-557）→ 逐页 registry（可复用 :159-170 `readPageViewport` + :569 `getPageViewport`，加按 pageIndex 缓存）。
   - `ReaderLoadedMetadata.initialViewport` 单数类型（shared/pdf/reader.ts:8）与 `ReaderState.pageViewports`（readerState.ts:17）的语义需要改为"逐页数组/注册表"。
   - `ReaderCanvas.tsx:234-258`：删除 `pageViewports[0]` 推导，按 `pageNumber` 查 registry；`pageStyle`（:277-284）逐页生成。
   - `AppShell.tsx:502` 的 `find` 在 registry 落地后自动修复（批注 overlay 第 ≥2 页消失的 bug 一并了结）。
   - 测试形态修正：`ReaderCanvas.test.tsx:29` 等单元素 fixture 需换成混合尺寸多页 fixture（任务卡允许范围含 fixtures/tests）。
2. **单一变换入口（验收：0/90/180/270 全部落在可滚动区域内、来回旋转不累积误差）**
   - `LoadedPdfDocument.renderPageToCanvas / renderTextLayer` 签名加 rotation（pdfReaderService.ts:74-94），控制器直通层同步（useReaderController.ts:394-407、443-456），`getViewport({ scale, rotation })` 传入合成值：`document.rotation`（用户旋转，readerState.ts:224-243）+ 页面自身 `page.rotate`（`readPageViewport` :167 已记录，需确认叠加语义——PDF.js 的 rotation 参数是绝对值，需合成 document.rotation 与 page.rotate 后取模）。
   - 删除 ReaderCanvas.tsx:591 的 section CSS rotate 与 :239-241 的 `isRotatedSideways` 手工对调——宽高对调交还给 rotated viewport 本身；`data-rotation`（:588）可保留为测试锚。
   - fit-width 的 `effectivePageWidth` 输入（ReaderCanvas.tsx:243-256 → viewMode.ts:39-57）改为旋转后真实页宽；`resolveEffectiveZoom` 本身签名不用动。
   - 旋转持久化（ReaderSession.rotation，useReaderController.ts:252-276 / types.ts:69）不受影响，但恢复会话后同样走新管线。
3. **TextLayer / search 同源（验收：旋转后拖选与搜索矩形覆盖正确文字）**
   - `renderTextLayer`（pdfReaderService.ts:257-295）接受 rotated viewport 后 span 自然对齐；`.pdf-text-layer` inset:0（app.css:1913-1915）继续贴容器即可。
   - `computeTextItemRects` 产出未旋转 pt 矩形（textSearchService.ts:390-419）；ReaderCanvas.tsx:616-630 的 `× zoom` 定位需改为"rotated viewport 的变换结果"（或由 registry 提供旋转后矩形），不能继续用未旋转 pt × zoom。
4. **批注/涂黑坐标合同（停止条件相关）**
   - `AnnotationOverlayViewport`（AnnotationOverlay.tsx:16-20）的 `rotation` 字段目前无人消费；`localPoint`（:134-143）与 `regionsScreenToPdf`（redactionCoords.ts:39-54）需要拿到统一变换矩阵。
   - 按 docs/TASKS.md:156 停止条件：若与 annotation 写回坐标合同冲突，冻结写入类功能、把转换矩阵移交 ISS-ANN-01，不在 RDR-02 内猜写回坐标。
5. **四档旋转不越界（滚动域）**
   - 滚动容器 `.reader`（app.css:1471-1474 `overflow:auto`）、居中 `.reader__viewport`（app.css:1609-1614）、布局盒来源 `.page-container`（ReaderCanvas.tsx:593）——旋转进入 viewport 后，布局盒 = rotated viewport 尺寸，负向横移的根源（布局盒宽于视口 + CSS rotate 视觉盒分裂）随之消失。
   - 回归风险点：`workspace[data-layout="left-main"] .reader__viewport` 还有一个全局 `translateX`（app.css:1624-1627），与 per-page transform 无关但属同容器 transform 链，验证时别混淆。
6. **外围一致性（验收"缩略图/单页/双页/连续用真实比例"）**
   - 缩略图已是逐页真实比例（renderThumbnail 每页 getViewport），但两个**硬编码 A4 竖版 aspect 容器**要在混合尺寸下修正：Sidebar.tsx:514 `aspectRatio: "210 / 297"`、Welcome 最近文件 `aspect-ratio: 3 / 4`（app.css:1596-1598）。
   - `calculateFitPageZoom`（viewMode.ts:18-31）生产无调用方（仅 index.ts:13 再导出 + 测试）；"适合页面"按钮（readerModeTools.ts:39-48）实际只切 viewMode=single 不算 zoom，viewMode.ts:62 注释引用的 `onZoomComputed` 回写机制在 ReaderCanvas 中**不存在**——RDR-02 若接管 fit-page 需先补该合同或明确剔除。

## 7. 与 TASKS.md ISS-RDR-02 根因描述的交叉核对

任务卡根因（docs/TASKS.md:143）逐句核对：

| 任务卡表述 | 核对结果 | 证据 |
|---|---|---|
| "ReaderCanvas 只使用 `pageViewports[0]` 计算全部页面尺寸" | **印证** | ReaderCanvas.tsx:234；且更彻底：`pageViewports` 生产上恒为单元素数组（readerState.ts:141），`[0]` 不是"取第一个"而是"只有这一个" |
| "90/270° 通过 CSS rotate 整个 section" | **印证** | ReaderCanvas.tsx:591；全 CSS 无 rotate 规则，此为唯一旋转作用点 |
| "PDF.js canvas 仍按未旋转 viewport 渲染" | **印证（需一处精确化）** | pdfReaderService.ts:183 `getViewport({ scale: zoom })` 不传 rotation。"未旋转"的准确含义是：只含页面自身 /Rotate、不含用户阅读旋转。另注意 canvas 元素的 JSX width/height 属性其实是"对调后"尺寸（ReaderCanvas.tsx:598-600），渲染时被服务层按未旋转 viewport 覆写（pdfReaderService.ts:191-194）——双重几何同时存在于 JSX 属性层和命令式覆写层 |
| "造成容器宽高、canvas、文字层和点击坐标分裂" | **印证** | 见 §3 六条几何链表格：容器=对调后布局盒、canvas CSS=未旋转、TextLayer 盒=容器/span=未旋转、点击=旋转后屏幕包围盒对半分 |
| （任务背景）"审计实拍：旋转 90 度后第一页 canvas bbox 横向到 x=-300" | **机制一致，数值 NOT_VERIFIED** | 静态审计未启动应用，无法复现实测值。机制上成立：100% 缩放下布局盒宽 = 792×1.728 ≈ 1369px，宽于典型阅读视口，flex 居中后布局盒两端越出视口为负 x；rotate 后视觉盒与布局盒分裂使 canvas 实测 bbox 出现大幅负 x 属同一机制产物 |

**无矛盾点**：未发现与任务卡根因描述相抵触的代码事实；任务卡的根因定性在代码层完整成立，且实际问题面比根因句更宽（批注 overlay 在第 ≥2 页整体不渲染、TextLayer/搜索矩形在混合尺寸下容器失真、两个硬编码 aspect 容器——这些是根因的衍生后果，方向一致）。

## 8. 验证与覆盖说明

- **扫描方式**：沙箱内 `rg` 不可用（command not found），以 `grep -rn` 等价全量扫描替代。
- **viewport 消费点无遗漏核查**：`pageViewports` 全仓 37 处命中，非测试生产代码消费点 = §1.2 表列 4 处（ReaderCanvas / AppShell / PageOrganizerWorkspace 注释 / useReaderController），其余为 readerState 构建与测试 fixture；`initialViewport` 全仓 14 处，生产消费仅 readerState.ts:141；`getViewport` 全仓命中均列于 §2.3 表（生产 6 处全部在 pdfReaderService.ts）。
- **旋转消费点核查**：`rotateClockwise/rotateCounterClockwise/setRotation` 调用链全列于 §2.1（生产入口仅 readerModeTools.ts:26/36 与 AppShell.tsx:1654-1660 两处）；CSS `rotate(` 0 命中；`data-rotation` 无 CSS 消费。
- **NOT_VERIFIED 项**：所有运行时行为（含 x=-300 实拍、实际滚动/点击表现）——本审计为静态阅读，未启动应用复现。
- **边界**：`textLayerStatus` 文档级只读首页（pdfReaderService.ts:558）与 `calculateReaderRenderRange` currentPage±2（virtualization.ts:22-41）分属 ISS-RDR-03 / ISS-RDR-01 根因（docs/TASKS.md:161、127），本审计仅标注相邻关系，不展开。
