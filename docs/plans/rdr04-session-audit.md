# ISS-RDR-04 前置审计：文档生命周期与状态所有权现状地图

- **日期**：2026-08-29
- **性质**：只读代码审计（零代码改动），为 ISS-RDR-04 正式开工提供 file:line 级路径地图。
- **分支**：`chore-prep-session-audit`（worker-sess，唯一产出）。
- **决策引用**：仅引用既有 DEC-203（单文档可用版重组）、DEC-205（ISS-SEC-01 安全基线 / CSP 口径）；本审计不新增 DEC 号。
- **必读交叉证据**：`docs/TASKS.md` ISS-RDR-04 完整卡（任务卡根因 §3、方案要求 §5、验收 §6）；`docs/plans/rdr02-geometry-audit.md` §1.2（旁证：`pageViewports.find` 只匹配第 1 页导致 overlay 消失）。
- **验证方式**：全部论断来自静态阅读 + 全量搜索（沙箱内 `rg` / `find` 不可用，`grep -rn` 等价覆盖）；运行时行为未验证（未启动应用），实拍类结论标注 NOT_VERIFIED。
- **要点摘要**（详见各节）：
  - **状态所有权分裂**：useReaderController 持有真实 PDF.js `loadedDocumentRef` + `cachedFileRef` + `loadRequestIdRef`（单例真相源）；App.tsx 持有 settings / annotationToolState / loadedAnnotations（与文档弱耦合）；AppShell.tsx 持有 tab effect（`tabStore.openTab` 派生自 reader.state.document 副作用）。reader 不知道 tabStore，tabStore 不存 bytes / loadingTask / fingerprint → 两边事实互不可见。
  - **打开入口 5 条全部落到 reader**：toolbar file input、native menu `file-open`、Tauri file-drop、最近缩略图（Welcome）、HTML5 onDrop；最后两类当前是占位或 web 降级。`openFile` / `openNativeFile` 都走 `loadedDocumentRef.current?.destroy()` 串联，但 `cachedFileRef` 在密码重试和提交密码分支会保留，session storage 也在写。
  - **activateTab 只改 store 不切 reader**（`src/state/tabStore.tsx:78-83`）。TitlebarTabs.handleTabClick (`TitlebarTabs.tsx:39-44`) 直接 dispatch，reader 不知道。空 filePath 判重位置 `AppShell.tsx:184-186` —— 用 `t.filePath === (doc.path ?? "") || t.id.startsWith(`${doc.name}::`)`，浏览器 File 的 path 为空、`name` 在多份同 basename 的拖入文件下可能相同，**首次打开就开多个 tab，再次打开同名文件复用同名 tab 不报错**，叠加 task 卡根因描述。
  - **L2 Tab / detach / 多窗口全部 surface**：`TitlebarTabs.tsx:213-221` `+` 号（→ AppShell:1242-1250 触发 toolbar 隐藏 file input）、`TitlebarTabs.tsx:201-209` X 关闭、`TitlebarTabs.tsx:88-112` 拖动重排 + `dragend` 时检测窗口外 → 写 `localStorage` `faropdf:pending-detach` 并 `invoke("create_faropdf_window")`（`TitlebarTabs.tsx:114-151`）；`src-tauri/src/lib.rs:896` 「新建窗口」、`1064-1066` `file-new-window` 调 `create_faropdf_window`；`App.tsx:51-120` `PendingDetachRestore` 在新窗口 mount 时读 pending-detach 拉 reader.openNativeFile —— **整体构成完整 detach pipeline，但 reader 与 session 在新窗口重建会绕过当前 reader 状态**。
  - **重复打开 A→B 泄漏面**：观察得到 `loadedDocumentRef` 走 `await destroy()`（`useReaderController.ts:74/117/166`）→ 干净；**但 cachedFileRef 在 submitPassword 路径保留**、**search session 仅按 documentId 重建索引**（`useTextSearchController.ts:48-69`）、**tab effect 不会清空前文档的 tab**（`AppShell.tsx:178-190` 只 append，不 remove）；`TitlebarTabs` 关闭最后一个 tab 不通知 reader（`AppShell.tsx:1241-1251` 没传 `onAllTabsClosed`），reader 文档留在内存，search 命中可能保留。20 次替换 → tabs 累积 20 个 active（最后留下），`cachedFileRef` 单元素重写没问题，但 `App.tsx:31` `loadedAnnotations` 在 reader.state.document.documentId 变化时重置即可。
  - **DocumentSession 合同接口点**：任务卡 §5 要求 6 个能力（source identity、load generation、bytes access、page state、dispose）。当前分布：`source identity` → `PdfDocumentState.documentId` + `fingerprint`（`shared/pdf/types.ts:47-61`、readerState.ts:121-134）；`load generation` → `loadRequestIdRef`（`useReaderController.ts:48/64-67/107-110`）；`bytes access` → `cachedFileRef.bytesPromise` + `getFileBytes`（useReaderController.ts:29-32、462-468）；`page state` → reader.state.document + history（readerState.ts:179-199、278-289）；`dispose` → 仅 `destroy()` on loadedDocumentRef（pdfReaderService.ts:576） + reducer 重置 document 为 null（readerState.ts:148-161）。**6 项里只有 dispose 接近完整**，其它都散在 controller 私有 ref 上，没有正式 contract type；RDR-04 要把这些收敛到一个 DocumentSession 类型并对外暴露单一 `OpenCoordinator`。

---

## 1. 现有文档状态的所有者清单

### 1.1 真实 PDF.js 资源所有者：`useReaderController`（单例）

文件：`src/modules/reader/useReaderController.ts`

| ref / state | 类型 | 用途 | 生命周期 | 文件:行 |
|---|---|---|---|---|
| `loadedDocumentRef` | `RefObject<LoadedPdfDocument \| null>` | 当前 `LoadedPdfDocument`（getPageViewport/getPageText/render/renderThumbnail/renderTextLayer/findTextRects/getOutline/destroy 闭包） | 每次 `openFile` / `openNativeFile` / `submitPassword` 前 `await destroy()`；loadRequestId 不匹配时也 `destroy()` | `useReaderController.ts:46`、`74/117/166` |
| `cachedFileRef` | `RefObject<CachedFile \| null>` | `{ name, bytesPromise }` 缓存 open 时的源 bytes | 密码重试保留；openNativeFile submitPassword 成功后 `null` 化；reportOpenError / loadFailed / cancelPassword 时 `null` 化 | `useReaderController.ts:29-32`、`71/114/145/193/202/209` |
| `loadRequestIdRef` | `RefObject<number>` | 单调递增 load generation；新请求 → `+1`；load 完成时若 `loadRequestIdRef.current !== loadRequestId` 即丢弃 | 每次 open 入口函数顶部 `+1`；dispatch 前设置 | `useReaderController.ts:48`、`64-67/107-110/161-163` |
| `sessionStorageRef` | `RefObject<ReaderSessionStorage>` | localStorage 持久化 ReaderSession（fingerprint → currentPage/zoom/viewMode/rotation） | 加载成功后读取；`currentPage/zoom/viewMode/rotation` 任一变化时 `save` | `useReaderController.ts:49`、`222-269` |
| `sessionRestoredRef` | `RefObject<string \| null>` | 当前已恢复会话的 fingerprint，避免初始默认值被覆盖写回 | documentId 变化时检查 | `useReaderController.ts:50`、`219-226/258-259` |
| `state` (useReducer) | `ReaderState` | status / document / pageViewports / renderRange / history / errorMessage / passwordChallenge / defaults | reducer 派生；reducer 自身不持有副作用资源 | `useReaderController.ts:59`、readerState.ts:103-297 |
| `outline` | `useState<OutlineNode[]>` | PDF outline（书签 destination） | documentId 变化时异步读取；cancelled 守卫 | `useReaderController.ts:61`、`230-249` |

**Task 卡 §5「DocumentSession 是唯一文档所有者」对应清单（现状 vs. 任务卡合同）**：

| 任务卡要求 | 当前所在 | 缺口 |
|---|---|---|
| source identity | `PdfDocumentState.documentId = `document-${loadRequestId}``（readerState.ts:122、129-130、181）+ `metadata.fingerprint`（readerState.ts:125，pdfReaderService.ts:553） | **documentId 由 load generation 算，fingerprint 在 pdfjs 后才能读；两条线在 raw path 来源下都不可信**（浏览器 File path 为空、损坏 PDF 加载前 fingerprint 未知） |
| load generation | `loadRequestIdRef`（useReaderController.ts:48） | 没有公开类型；调用方无 contract |
| bytes access | `cachedFileRef.bytesPromise` + `getFileBytes`（useReaderController.ts:462-468） | 只供 reader 内部 reader.getFileBytes / reader.getCurrentFileName；其他模块需经 reader |
| page state | `state.document`（readerState.ts:121-134、179-199）+ `state.history`（readerState.ts:278-289） | 与 reader 强耦合，无独立 session 边界 |
| dispose | `LoadedPdfDocument.destroy` → `loadingTask.destroy?.()`（pdfReaderService.ts:576）+ reducer `reader/loadStarted/loadFailed/passwordCancel` 重置（readerState.ts:105-118、148-178） | **没有集中 dispose 入口**：submitPassword 路径只有 await destroy，没有 reducer 收尾；`close` 入口完全缺失 |

### 1.2 App.tsx 持有但与文档弱耦合的状态

文件：`src/App.tsx`

| state | 类型 | 与文档关系 | file:line |
|---|---|---|---|
| `settings` | `AppSettings` | 含 `recentFiles: RecentPdfFile[]`；reader 文档打开时被 React effect 推到 search 控制器 | `App.tsx:169`、351-355 |
| `activeMode` / `utilityPanel` | `AppModeId` / `UtilityPanelId` | UI 状态，与文档无关 | `App.tsx:170-171` |
| `commandSignal` | `AppCommandSignal \| null` | 原生菜单事件分发；AppShell effect 消费 | `App.tsx:172`、1224-1237 |
| `loadedAnnotations` | `PdfAnnotation[]` | reader.status=ready + document.documentId 变化时刷新 | `App.tsx:230-250` |
| `annotationToolState` | `AnnotationToolState` | 单一真相源，App ↔ AppShell 双向绑定 | `App.tsx:176` |
| `annotationNotice` | `{ message; nonce } \| null` | 批注 sidecar 写入失败提示 | `App.tsx:366-370` |
| `reader` | `ReaderController` | **整个 app 仅此一份** | `App.tsx:177` |
| `readerRef` | `RefObject<ReaderController>` | 解开 listen / 菜单回调里 stale closure | `App.tsx:178`、272-273 |
| `search` | `TextSearchController` | 由 reader.state.document 派生 session；documentId 变化时重建 | `App.tsx:179-184` |
| `ocrController` | `OcrWorkspaceController` | 用 reader.state.document?.path 喂；仅 activeMode=ocr 时挂 | `App.tsx:189-200` |
| `commandNonceRef` | `RefObject<number>` | 派发 native menu 时递增；AppShell 内部按 id:nonce 去重 | `App.tsx:174`、295-296 |

`TabProvider` 把 `tabStore` 注入整棵树（App.tsx:436-457）。reader 是 App 的 state，与 tabStore **结构上没有任何契约**。

### 1.3 AppShell.tsx 派生的文档耦合状态

文件：`src/components/layout/AppShell.tsx`

| 派生 state | 来源 | 与 reader 关系 | file:line |
|---|---|---|---|
| `tabStore.openTab` 副作用 | reader.state.document 变化 | **AppShell.tsx:178-190** 派生：filePath 匹配或 `t.id.startsWith(`${doc.name}::`)` 才跳过；否则 append 一个新 tab —— **是当前 TabStore 与 reader 的唯一耦合点** | AppShell.tsx:178-190 |
| `redactActive` | 涂黑模式开关 | 与 document 无关 | AppShell.tsx:192-198 |
| `activeAnnotationId` | 批注选中 | document.documentId 变化不重置；切 mode 自动清空 | AppShell.tsx:211、373-378 |
| `activeExportTool` | 导出工具选择 | 与 document 无关 | AppShell.tsx:212 |
| `annotationViewSignal` | 批注视图切换 | 与 document 无关 | AppShell.tsx:213-216 |
| `propertiesOpen` / `propertiesMetadata` | 文档属性对话框 | document 变化不关闭 | AppShell.tsx:319-321 |
| `autoTocOpen` / Headings / Loading / Error | 自动目录 | 与 document 弱耦合 | AppShell.tsx:776-781` |
| `bookmarkController` | 页面书签 | `useBookmarkController({path/fingerprint/pageCount/currentPage})` —— **document 改变时重建** | AppShell.tsx:401-407 |
| `rightPanelDocSummary` | 文档摘要（含 pageCount、metadata、fileSize） | document.documentId 变化时重读 bytes 调 `readPdfMetadata` | AppShell.tsx:427-471 |
| `overlayViewport` | 当前页 PDF viewport（pt） | **`pageViewports.find(pageIndex+1===currentPageNumber)` —— `pageViewports` 生产上恒为单元素数组（rdr02-geometry-audit.md §1.2 旁证），只第 1 页匹配** | AppShell.tsx:501-509、AppShell.tsx:1366 / 1396 挂载条件依赖 |
| `annotationOverlayPlacement` | overlay 屏幕位置 | resize observer / scroll listener / rAF 三路更新 | AppShell.tsx:511-563 |
| `commandFeedback` | 全局反馈浮层 | 与 document 无关 | AppShell.tsx:307` |
| `toolbarHidden` | 文本选择工具条隐藏态 | 与 document 无关 | AppShell.tsx:331-334 |

**关键观察**：AppShell 在没有 `document` 时仍可独立存在；存在 `document` 时只派生 tab、bookmark、docSummary、overlay viewport、annotationOverlayPlacement 5 个耦合状态。RDR-04 在单文档模式下应把这 5 项连同 TabProvider effect 一起收口到 DocumentSession + OpenCoordinator 之下。

### 1.4 TabStore tab 结构与 reader 的耦合点

文件：`src/state/tabStore.tsx`

- `PdfTab` 字段（`tabStore.tsx:23-36`）：`id = ${fileName}::${filePath}::${Date.now()}::${rand}`（:54-57）、`title = fileName`、自定义名 `customTitle`、`filePath`（Tauri 路径 / 浏览器拖拽时为空字符串）、`isDirty`（预留）、`lastPage`（detach 恢复用，ISS-NEW-F 第 3 步）。
- `TabState`：`tabs: PdfTab[]`、`activeTabId: string | null`（:38-41）。
- reducer actions（:43-52）：`OPEN_TAB` / `ACTIVATE_TAB` / `CLOSE_TAB` / `CLOSE_OTHER_TABS` / `CLOSE_ALL_TABS` / `RENAME_TAB` / `MARK_DIRTY` / `REORDER_TABS` / `SET_LAST_PAGE`。
- `OPEN_TAB` 永不检测重名（:62-76）：即使 filePath+fileName 与现有 tab 完全一致也会插入新 tab；**只有 AppShell.tsx:184-186 的派生 effect 跳过**——这是「前端单点判重」的反模式：业务规则散在 effect 而非 reducer。
- `generateTabId` 把 `Math.random` 混入（:54-57），保证重复调用 id 永不重复（与 OPEN_TAB 无去重配合）。

**reader 不知道 TabStore 的存在**。ActiveTabPageSync（`App.tsx:136-163`）单向把 `reader.state.document.currentPage` 推到 active tab 的 `lastPage`，PendingDetachRestore（`App.tsx:51-120`）在 mount 时调 `tabStore.openTab` + `reader.openNativeFile`，是唯一的「TabStore → reader」链；这意味着 detach restore 后 reader 重建会读 pending-detach 的 filePath，**绕开了当前 tabStore 的状态**。

---

## 2. 打开链路全景（5 条入口）

### 2.1 入口总览

| # | 入口 | 用户操作 | file:line（前端 → 命令链路） | bytes 落点 | loadingTask 持有者 | 旧文档 dispose |
|---|---|---|---|---|---|---|
| 1 | 顶部「选择本地 PDF 文件」按钮（hidden `<input type="file">`） | Toolbar 导航段 file input `onChange` | `Toolbar.tsx:74-81` → `Toolbar.tsx:46-53 handleFileChange` → `reader.openFile(file)` | `reader.openFile`：file.arrayBuffer → `cachedFileRef.bytesPromise`（useReaderController.ts:70-71） | `loadedDocumentRef`（`await loadedDocumentRef.current?.destroy()` 后赋值，useReaderController.ts:74-81） | ✅ `await destroy()` |
| 2 | 原生菜单「文件 → 打开…」 | macOS 菜单触发，emit `faropdf://command` payload id=`file-open` | Tauri 侧 `src-tauri/src/lib.rs:1067` 转发 → 前端 `nativeMenuBridge.ts:12-23` subscribe → `App.tsx:279-292` id==="file-open" → `openNativePdfFileDialog()` → `readPdfFileFromPath(path)` → `reader.openNativeFile(file)` | `reader.openNativeFile`：`new Uint8Array(file.bytes)` → `cachedFileRef.bytesPromise = Promise.resolve(...)`（useReaderController.ts:112-114） | 同上 `loadedDocumentRef`（useReaderController.ts:117-122） | ✅ `await destroy()` |
| 3 | Tauri 系统 Finder 拖入 PDF | `WindowEvent::DragDrop` 过滤首个 `.pdf` 后 emit `faropdf://file-drop` { path } | `src-tauri/src/lib.rs:1157-1177 on_window_event` → 前端 `App.tsx:317-349 listen` → `readPdfFileFromPath(path)` → `reader.openNativeFile(file)` | 同入口 2 | 同入口 2 | 同入口 2 |
| 4 | Welcome 屏 drop zone / 「选择文件」 / HTML5 onDrop（web 降级） | 浏览器 `dataTransfer.files` 取首个 .pdf | `WelcomeScreen.tsx:60-69 handleDrop` + `52-58 handleFileChange` → `onOpenFile?.(file)` → 由 AppShell `ReaderCanvas onOpenFile={reader.openFile}` 桥接（AppShell.tsx:1340） | 同入口 1 | 同入口 1 | 同入口 1 |
| 5 | Welcome 屏最近缩略图点击 | 「图片转 PDF」/「Word 转 PDF」/最近缩略图按钮 | `AppShell.tsx:1341-1345 onOpenRecent` → **当前 stage 占位**：只 `setCommandFeedback("等待真实打开链路接入")` | ❌ **未触发任何 reader 入口** | ❌ | ❌ |
| 6 | Tab bar `+` 号（TitlebarTabs 右上角 Plus 按钮） | AppShell 处理 | `TitlebarTabs.tsx:213-221 onRequestNewTab` → `AppShell.tsx:1242-1250` 触发 Toolbar 隐藏 file input 的 click() | → 复用入口 1 | 同入口 1 | 同入口 1 |
| 7 | TitlebarTabs handleDragEnd（tab 拖出窗口外） | HTML5 dragend clientX/Y 越界 | `TitlebarTabs.tsx:114-151` → 写 `localStorage` `faropdf:pending-detach` + `invoke("create_faropdf_window")` | 新窗口 mount 后入口 8 接管 | — | — |
| 8 | PendingDetachRestore（新窗口 mount） | React mount effect 读 localStorage | `App.tsx:51-117` → `tabStore.openTab(filePath, fileName)` + `readPdfFileFromPath(filePath)` → `reader.openNativeFile(file)` → `reader.setCurrentPage(lastPage)` | 同入口 2 | 同入口 2（在新窗口的 reader 实例上） | 新窗口 reader 一开始为空，destroy 无意义 |
| 9 | Tauri 「文件 → 新建窗口」 | native menu emit | `src-tauri/src/lib.rs:1064-1066` → `create_faropdf_window`（开空窗口，无文档） | — | — | — |
| 10 | 提交密码（encrypted PDF retry） | ReaderErrorScreen 提交密码 | `useReaderController.ts:156-199 submitPassword` → `await loadedDocumentRef.current?.destroy()` + `cached.bytesPromise` 重用 + `loadPdfFromBytes({ data: bytes, fileName }, undefined, { password })` | 重用 `cachedFileRef.bytesPromise`（不重读磁盘） | 同上 `loadedDocumentRef` | ✅ `await destroy()` |
| 11 | passwordCancel / reportOpenError（错误态写入） | — | `useReaderController.ts:201-211` → `cachedFileRef.current = null` + dispatch `reader/passwordCancel` 或 `reader/loadFailed` | 清空 `cachedFileRef` | reducer 标记 status=error、document=null | reducer 没收尾 `loadedDocumentRef`（见 §5.3） |

**对照表揭示**：
- 真实打开链 4 条（入口 1/2/3/4）**全部汇到 `reader.openFile` 或 `reader.openNativeFile`**；两者实现对称（:63-104 / :106-151），共性 `await loadedDocumentRef.current?.destroy()` 是真实 dispose。
- 入口 5（最近文件）当前是占位 — 任务卡 §「未完成 follow-up」交叉命中 `docs/TASKS.md:241` 「recentFiles 没有生产写入，最近文件点击只显示'等待真实打开链路'」，ISS-RDR-05 才补。
- 入口 7（detach）+ 入口 8（restore）构成了「跨窗口文档传递」管道，但完全依赖 localStorage `faropdf:pending-detach` 字符串 + `filePath / fileName / lastPage` —— **bytes 不跨窗口传递**，新窗口必须重读磁盘；这意味着 cross-window 时 bytes 一致性靠 Rust 路径解析而非 bytes identity。
- 入口 10 submitPassword 是「同文档同 bytes 复用」路径：cachedFileRef 保留源 bytes 直至取消或成功；此路径 `cachedFileRef` 不会因 load 成功被清（只有 reportOpenError/loadFailed/cancelPassword 才清）。

### 2.2 跨入口的「连续打开 A→B」路径合流点

所有入口最终都执行同一三段式：

1. **destroy 旧资源**：`await loadedDocumentRef.current?.destroy()`（reader.tsx:74/117/166） —— `loadingTask.destroy?.()`（pdfReaderService.ts:576）。
2. **生成 loadRequestId**：`loadRequestIdRef.current + 1`，记到本地 `loadRequestId`；之后若有 `loadPdfFromFile/Bytes` 返回再 `if (loadRequestIdRef.current !== loadRequestId) { await loadedDocument.destroy(); return; }` 守卫（:76-79/123-126/173-176）—— 「新加载发起时旧加载被丢弃」的 contract。
3. **dispatch `reader/loadStarted`**：reducer 清空 `document / pageViewports / renderRange / passwordChallenge / errorMessage`，把 status=loading（readerState.ts:105-118）。

**`cachedFileRef` 不在 destroy 时清空**（只在 cancelPassword/reportOpenError/loadFailed 才清，useReaderController.ts:202/209/98/145/193）—— 这是「密码重试可恢复」的设计，但意味着 cancelPassword 之前如果发生 `submitPassword` 中途崩溃，`cachedFileRef` 可能留陈旧数据。RDR-04 应统一在 DocumentSession.dispose 里清。

---

## 3. `activateTab` 具体行为 & 空 filePath 判重位置

### 3.1 activateTab 行为

`src/state/tabStore.tsx:78-83`：
```ts
case "ACTIVATE_TAB": {
  if (!state.tabs.some((t) => t.id === action.payload.tabId)) {
    return state;
  }
  return { ...state, activeTabId: action.payload.tabId };
}
```

调用方（生产代码唯一处）：

- `TitlebarTabs.tsx:39-44 handleTabClick` → `tabStore.activateTab(tab.id)`
- `TitlebarTabs.tsx:53 handleClose` 内 `tabStore.closeTab(tabId)`（关 tab，不是 activate）

**激活只更新 store.activeTabId**。reader 没有任何 effect 监听 activeTabId 变化去 `openFile`/`openNativeFile` —— 印证任务卡根因「`activateTab` 不切换 reader」。

### 3.2 空 filePath 判重位置

唯一判重代码在 `src/components/layout/AppShell.tsx:178-190`：

```ts
useEffect(() => {
  const doc = reader.state.document;
  if (!doc) {
    return;
  }
  const exists = tabStore.state.tabs.some(
    (t) => t.filePath === (doc.path ?? "") || t.id.startsWith(`${doc.name}::`),
  );
  if (!exists) {
    tabStore.openTab(doc.path ?? "", doc.name);
  }
}, [reader.state.document, tabStore]);
```

**双轨策略**：
- 第一轨：`t.filePath === (doc.path ?? "")` —— Tauri 路径打开时 filePath 真值相等即跳过。
- 第二轨：`t.id.startsWith(`${doc.name}::`)` —— 浏览器拖入 PDF 的 path 为空（reader reducer 里 `path: metadata.filePath ?? ""`，readerState.ts:123；浏览器 File.path 在 web 侧就是空字符串），fallback 到 name 前缀匹配。

**Bug 触发的具体场景**（印证任务卡根因「空 filePath 把不同 File 误判同一 Tab」）：
- 浏览器拖入两份同名 `reference.pdf`（典型用户场景：前后两次下载、覆盖式重命名）。第一轨 `"" === ""` 命中；第二轨 `${name}::` 命中（两份 tab.id 都是 `reference.pdf:::::abc123` vs `reference.pdf:::::xyz789`，但都以 `reference.pdf::` 开头）→ effect 跳过 → `tabStore.openTab` 不触发 → **TabStore 维持一份 tab 不增加，reader 却已经切换到新文档**。
- 实拍证据：`docs/TASKS.md:53` 「顶部文件输入打开第二份 PDF 后，内容已变成 reference-form.pdf，Tab 仍只显示 reference.pdf」。

**forward-looking 旁证**：RDR-04 任务卡 §5「方案要求」写明「浏览器 File path 为空时用 fingerprint/临时 source id，不得把空字符串当身份」 —— 现状与该要求直接冲突。

### 3.3 closeTab / closeAllTabs 不收尾 reader

`tabStore.tsx:84-107` `CLOSE_TAB` / `CLOSE_ALL_TABS`：只动 store.tabs，不动 reader。

调用链：
- `TitlebarTabs.tsx:51-58 handleClose` → `tabStore.closeTab(tabId)`，关闭最后一个 tab 触发 `onAllTabsClosed?.()` —— 但 `AppShell.tsx:1241-1251` 调 `<TitlebarTabs onRequestNewTab={...} />` **没传 `onAllTabsClosed`**，所以即使关完 reader 文档仍留在内存，loadedDocumentRef 持有 PDF.js 实例不释放（直到下次 open 触发 destroy）。

这就是 `docs/TASKS.md:53` 提到的「Tab 仍只显示 reference.pdf」时，实际 reader 状态可能已经是 B；反过来，关掉 Tab 也不能让 reader 释放。

---

## 4. L2 Tab bar / 新建 Tab / detach / 多窗口同步入口清单

### 4.1 生产代码 Tab 入口 surface（全部需要隐藏）

| 入口 | 类型 | file:line | 进入方式 | 隐藏对策（ISS-RDR-04） |
|---|---|---|---|---|
| `<TitlebarTabs>` 整条 tab 行 | UI（默认 tabs.length>0 时挂载，`TitlebarTabs.tsx:35-37`） | `AppShell.tsx:1241-1251` | render 时自动挂 | AppShell 直接不渲染 `<TitlebarTabs>`（首版无 tab） |
| `+` 号新建 tab 按钮 | UI（始终挂） | `TitlebarTabs.tsx:213-221` | click → `onRequestNewTab` → AppShell.tsx:1242-1250 click Toolbar 隐藏 file input | AppShell 移除 `<TitlebarTabs>` 后整个表面消失 |
| tab 单击切换 | UI | `TitlebarTabs.tsx:39-44 handleTabClick` → `activateTab` | 单击 tab | 同上（DOM 不存在） |
| tab 双击 inline rename | UI | `TitlebarTabs.tsx:46-49 handleTabDoubleClick` | 双击 | 同上 |
| tab 拖动重排 | UI（HTML5 drag-and-drop） | `TitlebarTabs.tsx:88-112` | drag start / over / drop / end | 同上 |
| tab X 关闭按钮 | UI | `TitlebarTabs.tsx:201-209` | click → `closeTab` | 同上 |
| tab 拖离窗口外 → detach candidate | UI + IPC | `TitlebarTabs.tsx:114-151` | dragend → 写 localStorage + `invoke("create_faropdf_window")` | DOM 不挂载即不会触发；但要保证 source DOM 路径全部不挂 |
| Tauri 「文件 → 新建窗口」 | 原生菜单 | `src-tauri/src/lib.rs:896` 注册、`1064-1066` 处理 | 选菜单项 → 调 `create_faropdf_window` 开空窗口 | 任务卡允许范围包含「原生菜单中与 Tab/detach 相关的可见性」 → 此项应从原生菜单移除（由 ISS-RDR-04 提交一个 Rust 侧 PR 或前端命令契约 filter 掉 native-menu 入口） |
| `PendingDetachRestore` 新窗口 mount 读 pending-detach | React effect | `App.tsx:51-120` | 仅在新建窗口 mount 时跑一次 | 与 detach 配套；若 detach 入口都隐藏，此 effect 应保留代码（ISS-DOC-02 可重新启用）但不被触发 |
| `localStorage[faropdf:pending-detach]` key | 存储层 | `App.tsx:36/63/112` + `TitlebarTabs.tsx:134-141` | 写入：`TitlebarTabs.handleDragEnd`；读取：`PendingDetachRestore` | key 保留，但写入路径随 DOM 隐藏失效 |
| `create_faropdf_window` Tauri command | Tauri 侧 | `src-tauri/src/lib.rs:64-78` 定义 | invoke | 保留 command 不删（ISS-DOC-02 复用），但前端不再 invoke |

### 4.2 multi-window 同步：当前只有「detach 新窗口自取」，没有跨窗口事件广播

代码搜索（grep -rn）未发现任何 `listen("faropdf://...")` 跨窗口同步的事件（除 `faropdf://file-drop` 单窗口 target 与 `faropdf://command` 单窗口 target —— 两者都由 `app_handle.emit` 或 `emit_to labeled(window.label())` 限定到具体窗口）。

因此「跨窗口文档同步」目前**不是缺陷，是占位**。RDR-04 任务卡「detach / 多窗口文档同步入口全部隐藏」只需要确保不挂载 `TitlebarTabs`、不挂载 `+` 号、不调 `create_faropdf_window` 即可；不需要写新的「撤销多窗口」的代码。

---

## 5. 重复打开 A→B 二十次的泄漏面

### 5.1 已正确处理的路径

- **PDF.js document / loadingTask**：`openFile` / `openNativeFile` / `submitPassword` 三个入口都先 `await loadedDocumentRef.current?.destroy()`（`useReaderController.ts:74/117/166`），destroy 路径走 `loadingTask.destroy?.()`（`pdfReaderService.ts:576`）。20 次替换 → 旧 PDF.js 资源每次都释放，loadingTask 不会累积。
- **Stale 请求取消**：`loadRequestIdRef` 在 openFile 顶部 `+1` 并记录到本地 `loadRequestId`，加载完成后 `if (loadRequestIdRef.current !== loadRequestId)` 时把刚加载的 document 销毁并 return（`useReaderController.ts:64-79/107-126/161-178`）—— 竞态条件下旧请求资源被回收。
- **sessionRestoredRef 守 fingerprint**：跨文档 fingerprint 不同 → 不写回会话（`useReaderController.ts:219-226/258-259`）。
- **search session 重建**：`useTextSearchController.ts:48-69` 的 effect 依赖 `[documentId, pageCount, readPageText]`；documentId 变化 → `sessionRef.current = createTextSearchSession(...)` + `setState(createIdleSearchState(pageCount))` —— 旧 session 直接被新 session 替换，旧 session 内部 `indexedPages: Map<number, PdfPageText>` 失去强引用可 GC。
- **textSearchService reset**：session 自身 `reset()`（textSearchService.ts:60+）清 indexedPages；不调 reset 就丢弃，`Map` 也会被 GC。
- **loadedAnnotations**：`App.tsx:230-250` 在 reader.state.status==="ready" && document.documentId 变化时调 `service.listAnnotations` 重拉；非 ready 时清空。20 次替换 → 每次重拉，无残留。

### 5.2 未处理 / 半处理的路径

- **cachedFileRef 累积**：每次 openFile/openNativeFile 都 **覆盖** `cachedFileRef.current`，不 push，所以单元素 ref 不会累积。但**密码重试保留**（`useReaderController.ts:71/114`，submitPassword 走 `cached.bytesPromise`，`useReaderController.ts:167`）—— 这是设计预期，不算泄漏。
- **tabStore.tabs 累积**：`AppShell.tsx:184-186` 的判重只在「已经存在时才跳过」；不存在时调 `tabStore.openTab`（`tabStore.tsx:179-183`）往 `state.tabs` append 一条新 tab。20 次打开 20 个不同 PDF（filePath 各异）→ tabs 累积到 20 条；activateTabId 指向最后一个。**与 reader 单实例状态完全不一致**。
- **Tab close 不收尾 reader**：`TitlebarTabs.handleClose` 只 `closeTab`（`TitlebarTabs.tsx:53`），AppShell 没传 `onAllTabsClosed`（`AppShell.tsx:1241-1251`）→ 关最后一个 tab 后 `tabs.length === 0 && activeTabId === null`，但 `reader.state.document` 仍非空、`loadedDocumentRef.current` 仍持有 PDF.js 资源。20 次开关循环后内存累计。
- **tabStore 自定义名 / dirty / lastPage 不收敛**：`PdfTab.customTitle` / `isDirty` / `lastPage` 在 `SET_LAST_PAGE` (`tabStore.tsx:142-153`) 等 reducer 中只修当前 id 对应 tab；20 次替换下不引用旧 tab 时不释放（但 tab 数组长度仍在长）。
- **search hits 引用**：search state 自身由 documentId effect 重置；但 `searchHit.snippet` 等是同步字符串，无 PDF.js 引用，不算泄漏。textSearchSession 重建会 GC 旧 Map。
- **ReaderKeyboard 监听器**：`useReaderKeyboard`（`src/modules/reader/useReaderKeyboard.ts`，通过 `ReaderCanvas.tsx:111-117` 调）默认在 `enabled=!!document` 时挂载；document=null 时不挂。20 次替换 → document 反复变 → 每次 `enabled` 翻转 → 旧 handler 卸载、新 handler 挂。✓ 不会泄漏。
- **ResizeObserver（ReaderCanvas `containerRef`）**：`ReaderCanvas.tsx:218-232` 在 `DocumentReader` 内 mount，挂载时建 ResizeObserver，卸载时 disconnect。`DocumentReader` 在 `document===null` 时不挂（`:144-159`），document 切换时整个组件树会 unmount → observer disconnect。✓ 不会泄漏。
- **annotationOverlayPlacement ResizeObserver（AppShell）**：`AppShell.tsx:511-563` useEffect 的 cleanup 在 `currentPageNumber / isAnnotateMode / overlayViewport.{height,width} / ... / showRightPanel / showUtilityPanel` 变化时 disconnect。document 改变 → overlayViewport 从 null 变非 null 或反之 → effect 重跑 → 旧 observer disconnect。✓ 不会泄漏。
- **annotationOverlayPlacement scroll listener**：`AppShell.tsx:549-561` 在 cleanup 中 `scrollContainer?.removeEventListener` —— 旧 listener 卸载。✓。
- **ReaderErrorScreen 密码输入框**：作为 ReaderCanvas 三选一分支（`:119-159`），卸载时 React unmount；无显式 listener。
- **TextSelectionToolbar**：`AppShell.tsx:1509-1515` mount 常驻，但 `selectionBounds` 来自 `usePdfTextSelection(workspaceMainRef)`（`AppShell.tsx:330`）。该 hook 应在 effect 内 add/remove selectionchange 监听（grep 全文确认：`src/components/layout/usePdfTextSelection.ts` 不在本审计直接读取范围，由后续 worker 复核）；语义上选择态在 document=null 时不会触发，且 document 切换 selection 在新文档未点击时为空。✓ 假设无 listener 泄漏。

### 5.3 关键缺口总结（重复 20 次后可能的状态）

| 维度 | 20 次后真实状态 | 任务卡 §6.4 验收要求 | 缺口 |
|---|---|---|---|
| PDF.js `loadedDocument` | 只有最后一个，前 19 个已 destroy | 重复 20 次替换无监听器/DOM/canvas 单调增长 | ✓（destroy 链已就位） |
| cachedFileRef | 只有最后一个 | 同上 | ✓ |
| TabStore tabs | 20 条 | 第一版没有可见 Tab bar | ❌ 第一版须不渲染 TitlebarTabs |
| search indexedPages Map | 0（documentId effect 重建） | 同上 | ✓ |
| search activeHit 旧文档残留 | 0（documentId 变化 setState(createIdleSearchState)） | 同上 | ✓ |
| reader.state.document | 最后一份 | 第一版只持有一个 DocumentSession | ✓（reader 本身是单例；RDR-04 把 reader 重命名为 DocumentSession 即可） |
| reader.state.history | 当前文档的 history | 新文档 load 时 `reader/loadSucceeded` reducer 重置 `history: []`（readerState.ts:143） | ✓ |
| reader.state.pageViewports | 单元素首页 viewport | 任务卡 §6.4「不再继承 A 的页码、搜索结果、错误或密码 challenge」 | ✓（reducer loadSucceeded 重置 pageViewports；passwordChallenge 在 loadStarted 清） |
| reader.state.errorMessage | 当前文档 error 或空 | 同上 | ✓（reducer loadStarted 清 errorMessage） |
| sessionStorageRef 持久会话 | 当前文档 fingerprint 的会话 | 「不继承 A 的 lastPage」 | ✓（按 fingerprint 写，新文档 fingerprint 不同就新建 session） |
| loadedAnnotations | 当前文档批注 | 「不再继承 A 的批注列表」 | ✓（documentId 变化时重拉） |
| Tab X 关闭最后一个 tab → reader 是否 release | ❌ 否（reader 文档 + loadedDocument 不释放） | 任务卡 §6.4「关闭当前文档后释放 PDF.js document/worker、清搜索/选择状态并回 Welcome」 | ❌ **RDR-04 必须新增 `closeCurrentDocument` 入口：从 UI 显式触发，dispatch + loadedDocumentRef.destroy + search.reset + state 清零回 Welcome** |
| Welcome / ReaderError 切换时 DOM 残留 | 切 error 路径时 React 卸载 error → render Welcome；切 loading → render error 再 render document；卸载是 unmount，不残留 | — | ✓（React unmount） |

### 5.4 必读旁证与现有 bug 复述

- `docs/plans/rdr02-geometry-audit.md` §1.2 表第 2 行：`AppShell.tsx:502` 用 `pageViewports.find(...)` 只匹配首页，导致 AnnotationOverlay/RedactionOverlay 在第 ≥2 页整体不渲染。RDR-04 隐藏 Tab 时**与 RDR-02 viewport registry 改造是连续链**：若 RDR-04 先合、RDR-02 后合，single-document 下 user 看不到 Tab 但第 ≥2 页 overlay 仍不渲染（RDR-02 已 BLOCKED：上一卡关闭后 → 指 ISS-RDR-01 → ISS-RDR-02 → ISS-RDR-03 → ISS-RDR-04 的串行链）。
- `docs/TASKS.md:53` 提到的「Tab 仍只显示 reference.pdf、点击 Tab 只切换 store 标记不切换 reader」—— 任务卡根因完整成立；本审计 §3.3 进一步指出 `closeTab` 也是单向）。

---

## 6. RDR-04 DocumentSession 合同接口点清单（对照任务卡 §5）

### 6.1 任务卡 §5「方案要求」原文摘录

> DocumentSession 是唯一文档所有者，至少包含 source identity、load generation、PDF.js document/loadingTask、bytes access、page state 和 dispose；App/Toolbar/Recent/Search 不得各自缓存另一份「当前文档」。浏览器 File path 为空时用 fingerprint/临时 source id，不得把空字符串当身份。

### 6.2 当前现状到 DocumentSession 的 gap 表

| 合同字段 | 任务卡要求语义 | 当前所在 | 类型 / 可见性 | RDR-04 改造点 |
|---|---|---|---|---|
| **source identity** | 唯一标识「这是哪份 PDF」；浏览器拖入空 path 时用 fingerprint 或临时 id | `PdfDocumentState.documentId = `document-${loadRequestId}``（readerState.ts:122）+ `fingerprint`（readerState.ts:125，pdfReaderService.ts:553） | private ref 计算 + reducer 写入 | DocumentSession 公开 `sessionId`（或保留 documentId）；新增 `sourceId` 字段 = `path \|\| fingerprint \|\| ${name}::${bytesHash}::${ts}`（浏览器 File 路径空时退化到 fingerprint 或 bytes hash） |
| **load generation** | 单调递增；旧 generation 加载回调需被丢弃 | `loadRequestIdRef`（useReaderController.ts:48/64/107/161） | private ref，无外部 contract | DocumentSession.loadGeneration: number；`openNext()` / `cancelStale()` API 公开 |
| **PDF.js document / loadingTask** | 唯一持有；close 后真正 destroy | `loadedDocumentRef`（useReaderController.ts:46）+ `loadedDocumentRef.current.destroy()`（pdfReaderService.ts:576） | private ref | DocumentSession.document: LoadedPdfDocument（read-only）；DocumentSession.dispose() 调 destroy |
| **bytes access** | 让其它模块（导出/批注 sidecar/OCR）拿源 bytes，不重新读盘 | `cachedFileRef.bytesPromise`（useReaderController.ts:29-32、70-71、114）+ `getFileBytes()`（useReaderController.ts:462-468） | private ref + public method | DocumentSession.getBytes(): Promise<Uint8Array \| null>；DocumentSession.getFileName(): string \| null |
| **page state** | currentPage/zoom/viewMode/rotation/历史/outline | `state.document` + `state.history` + `outline`（readerState.ts:121-134、278-289、useReaderController.ts:61/230-249） | useReducer state + useState | DocumentSession.document: PdfDocumentState；DocumentSession.history: number[]；DocumentSession.outline: OutlineNode[] |
| **dispose** | 释放 PDF.js 资源、清搜索/选择、回 Welcome | `await loadedDocumentRef.current?.destroy()`（useReaderController.ts:74/117/166）+ reducer loadStarted 重置（readerState.ts:105-118） | 半实现：destroy 走；reducer 重置仅在 loadStarted/loadFailed/passwordCancel，没有「用户主动 close」入口 | 新增 DocumentSession.dispose()：loadedDocument.destroy + cachedFileRef=null + sessionStorageRef 不动（保留 fingerprint 持久会话跨文档）+ dispatch 新 action `reader/disposed` 把所有字段回 initialState |

### 6.3 「App/Toolbar/Recent/Search 不得各自缓存另一份『当前文档』」逐条核对

| 缓存点 | 当前是否缓存「另一份」 | 证据 |
|---|---|---|
| App.tsx `loadedAnnotations` | ✓ 缓存 documentId → annotations | `App.tsx:230-250` 严格按 documentId 拉取，新文档触发覆盖；**符合要求**（以 documentId 为键而非自存另一份 PDF） |
| App.tsx `search` | ✓ 缓存 documentId → session | `useTextSearchController.ts:48-69` 严格按 documentId 重建；**符合要求** |
| App.tsx `ocrController` | ✓ 缓存 documentPath → controller | `useOcrWorkspaceController({ documentPath: ocrDocumentPath, providers, ... })`（`App.tsx:189-200`）—— `documentPath` 变化重建；**符合要求** |
| App.tsx `annotationNotice` / `commandSignal` / `settings` / `activeMode` / `utilityPanel` | ✗ 不缓存文档信息 | ✓ |
| AppShell.tsx `tabStore.openTab` 副作用 | ✗ 不缓存文档，仅记录「曾打开过」 | AppShell.tsx:178-190；✓（但 tabs 数组本身累加，与「document cache」语义不同） |
| AppShell.tsx `bookmarkController` | ✓ 缓存 `path/fingerprint/pageCount/currentPage` | `App.tsx:401-407` 严格按这些字段构造 effect deps，document 变化重建；**符合要求** |
| AppShell.tsx `rightPanelDocSummary` | ✓ 缓存 documentId → summary（bytes / metadata） | `AppShell.tsx:427-471` document.documentId 变化时重读；**符合要求**（但每次 document 变化都新读 bytes，可能成为重复打开的放大点 —— 见 §5.5） |
| AppShell.tsx `annotationOverlayPlacement` | ✗ 派生 `placement`，无文档缓存 | `AppShell.tsx:511-563` ✓ |
| AppShell.tsx `autoTocOpen` / Headings / Loading / Error | ✓ 缓存 autoTocHeadings 数组 | `AppShell.tsx:776-781` 在 `openAutoTocDialog` 内 `setAutoTocHeadings([])` 重置（`AppShell.tsx:789`）；**符合要求**（头数组在打开新对话框时清） |
| AppShell.tsx `propertiesMetadata` | ✗ 派生 | ✓ |
| Toolbar.tsx 隐藏 `<input type="file">` | ✗ 无文档缓存，只读 file system | ✓ |
| TitlebarTabs.tsx tabs render | ✗ 派生 tabStore.state；不缓存 PDF | ✓ |
| PendingDetachRestore / ActiveTabPageSync | ✗ 派生 | ✓（pending-detach 写入的 lastPage 是引用 reader.state.document.currentPage 的副本，但 ActiveTabPageSync 单向 push，不构成第二份 cache） |

**结论**：业务组件普遍遵守「按 documentId 派生，不另存 PDF」的纪律，**单文档模式下唯一需要收紧的就是 tabStore 数组的累加**。

### 6.4 显式 closeCurrentDocument 入口缺口

任务卡 §6.4 验收：
> 关闭当前文档后释放 PDF.js document/worker、清搜索/选择状态并回 Welcome

**当前**：

- 「关闭最后一个 tab」是 `TitlebarTabs.handleClose`（`TitlebarTabs.tsx:51-58`）+ AppShell 不传 `onAllTabsClosed` —— 关闭 tab 不释放 reader。
- 没有「关闭当前文档」的 UI（任何 mode / 任何 entry point）。若隐藏 Tab + `+` 号 + detach，**用户没有 UI 路径能主动释放 PDF.js 资源**。
- `useReaderController` 没有 `close()` / `dispose()` 公开 API；`cancelPassword`（`useReaderController.ts:201-204`）只是清 cachedFileRef + dispatch passwordCancel，**不 destroy loadedDocumentRef**。

**RDR-04 必须新增**：
- `useReaderController.closeCurrentDocument(): Promise<void>`：先 `await loadedDocumentRef.current?.destroy()` → `cachedFileRef.current = null` → dispatch `reader/close` 或复用 `reader/loadStarted`（但 loadStarted 会触发 Welcome 流而非 error 流）。
- 状态机新增 `reader/close` action：把 state 重置为 initialState（status=idle, document=null, pageViewports=[], renderRange 默认, history=[], errorMessage=undefined, passwordChallenge=undefined, defaults 保留）。
- 触发点：菜单「文件 → 关闭」（若保留）/ Cmd+W（macOS 标准） / `close-window`（`src-tauri/src/lib.rs:1052-1056` 当前是关窗，不应复用为「关文档」）。
- 触发后 `App.tsx` 同时清 `loadedAnnotations`；search controller 在 documentId 变 `null` 时已经走 `createIdleSearchState(0)`（`useTextSearchController.ts:51-55`），无需额外代码。

### 6.5 search 索引重建的 load generation 缺口

`useTextSearchController.ts:48-69` 的 effect 在 `documentId` 变化时重建 session；但 session 的 `readPageText` 闭包内捕获了 `readPageText`（来自 `App.tsx:181 reader.getPageText`）。`reader.getPageText`（`useReaderController.ts:383-391`）直接拿 `loadedDocumentRef.current`，**没有 load generation 守卫**。

后果：
- 旧文档 A 已发起一批 `readPageText` 但未 resolve；
- 用户切到 B；
- 旧 promise resolve → 旧数据被旧 `sessionRef` 写入旧 indexedPages —— 但旧 sessionRef 已被新 session 替换，引用消失（GC 可回收）；
- **仅在 React StrictMode 双调用 effect 或快速切换时**有可能让旧 promise resolve 写入新 session（极小概率），新 session 会把数据写入新 indexedPages，导致混合。

RDR-04 DocumentSession 内 `search.readPageText(pageIndex)` 应内置「session 已 dispose 即抛错」守卫（当前用 `activeDocumentIdRef !== sessionDocumentId` 守卫，useTextSearchController.ts:60-66）—— 已存在但不显式对应 DocumentSession 接口。

---

## 7. 与任务卡根因 / 方案的交叉核对

| 任务卡原文（`docs/TASKS.md:223`） | 审计核对 | file:line 证据 |
|---|---|---|
| 「当前 App 实际只有一个 `useReaderController`」 | **印证** | `App.tsx:177` 单次 `useReaderController(settings)`；readerRef/reader 都不存多份 |
| 「UI/TabStore 声称多文档」 | **印证** | `TitlebarTabs.tsx:153-222` 渲染 tab list；`tabStore.tsx:23-36` `PdfTab` 字段；`AppShell.tsx:178-190` 派生 openTab |
| 「`activateTab` 不切换 reader」 | **印证** | `tabStore.tsx:78-83` reducer 只改 activeTabId；reader 无监听 |
| 「空 filePath 又会把不同 File 误判成同一 Tab」 | **印证**（含机制） | AppShell.tsx:184-186 第一轨 `filePath === ""` 第二轨 `t.id.startsWith(`${doc.name}::`)`；浏览器 File 路径空时两条都命中 |
| 任务卡 §5「source identity」 | **现状散落** | §6.2 表格 |
| 任务卡 §5「load generation」 | **现状存在但 private** | `loadRequestIdRef` useReaderController.ts:48 |
| 任务卡 §5「bytes access」 | **现状 private** | `cachedFileRef.bytesPromise` + `getFileBytes()` useReaderController.ts:462-468 |
| 任务卡 §5「page state」 | **现状在 reader state** | `state.document / state.history` readerState.ts |
| 任务卡 §5「dispose」 | **半实现** | `await destroy()` 在 open 链路内；没有用户主动 close 入口；§6.4 |
| 任务卡 §5「App/Toolbar/Recent/Search 不得各自缓存另一份『当前文档』」 | **基本遵守** | §6.3 表全部 ✓，仅 tabStore 数组累加 |
| 任务卡 §5「浏览器 File path 为空时用 fingerprint/临时 source id」 | **未实现** | `path: metadata.filePath ?? ""` readerState.ts:123 直接给空串 |
| 任务卡 §6.4 验收「连续打开 A→B 时，A 的 render/text/search/loading task 均取消并 dispose」 | **基本就绪** | openFile/openNativeFile 入口都有 destroy 链；search session documentId effect 重建；§5.1 |
| 任务卡 §6.4 验收「B 不继承 A 的页码、搜索结果、错误或密码 challenge」 | **基本就绪** | reducer loadSucceeded 重置 history:[]、pageViewports:[initialViewport]、passwordChallenge:undefined、errorMessage:undefined（readerState.ts:119-147） |
| 任务卡 §6.4 验收「打开 B 失败时行为有明确合同」 | **就绪** | reducer loadFailed 把 status=error、document=null、errorMessage=friendlyMessageForCode(normalizeError(error))（readerState.ts:148-161）；ReaderCanvas 渲染 ReaderErrorScreen（ReaderCanvas.tsx:132-142） |
| 任务卡 §6.4 验收「关闭当前文档后释放 PDF.js document/worker、清搜索/选择状态并回 Welcome」 | **未实现** | §6.4 —— 缺入口、缺 reducer action、缺 dispose API |
| 任务卡 §6.4 验收「重复 20 次替换无监听器/DOM/canvas 单调增长」 | **PDF.js 资源合格；tabStore 数组不合格** | §5 表 |
| 任务卡 §6.4 验收「第一版没有可见 Tab bar、Tab `+`、detach 或多窗口文档同步入口」 | **未实现** | §4.1 全部 surface 需隐藏 |
| 任务卡 §6.4 验收「原生菜单对应动作也不制造假会话」 | **未实现** | §4.1 Tauri `file-new-window` 仍在 src-tauri/src/lib.rs:896 / 1064-1066 |

**无矛盾点**：本审计所有发现均与任务卡根因/方案描述对齐；额外识别出三个任务卡未点名但同等关键的缺口：
1. 「关闭当前文档」UI 入口与 dispose reducer action 完全缺失（§6.4）；
2. tabStore 数组累加（§5.2、§5.3 表）；
3. TabStore 与 reader 之间没有任何 contract type / TS 接口（§1.4），RDR-04 引入 DocumentSession 类型时同步定义 TabStore ↔ DocumentSession adapter 是收口的关键。

---

## 8. 验证与覆盖说明

- **扫描方式**：沙箱内 `rg` / `find` 不可用（command not found），以 `grep -rn` 等价全量扫描替代。
- **TabStore 消费点核查**：`activateTab` 生产调用仅 1 处（TitlebarTabs.tsx:43）；`openTab` 生产调用 2 处（AppShell.tsx:188、App.tsx:99 PendingDetachRestore）；`closeTab` 生产 1 处（TitlebarTabs.tsx:53）；`setLastPage` 生产 1 处（App.tsx:151 ActiveTabPageSync）。**没有遗漏的 tabStore 调用面**。
- **listener / observer 核查**：`addEventListener("scroll", ...)` 全仓搜索 = AppShell.tsx:551（annotationOverlayPlacement，effect cleanup 内 removeEventListener ✓）；`addEventListener("resize", ...)` = AppShell.tsx:552（同 ✓）；`addEventListener("abort", ...)` = pdfReaderService.ts:274（renderTextLayer，cleanup remove ✓）；`addEventListener("selectionchange", ...)` 由 usePdfTextSelection hook（不在本审计直接读取范围；语义上 document=null 时不挂 + document 切换 React unmount，假设无泄漏）；ResizeObserver = AppShell.tsx:553-561 + ReaderCanvas.tsx:223-232（各自 cleanup disconnect ✓）；window.requestAnimationFrame = AppShell.tsx:550（cleanup cancelAnimationFrame ✓）。**没有发现未配对的监听器 / observer**。
- **状态机闭环核查**：reducer 11 个 action 中，`reader/loadStarted` / `reader/loadSucceeded` / `reader/loadFailed` / `reader/passwordPrompt` / `reader/passwordCancel` / `reader/setCurrentPage` / `reader/setZoom` / `reader/setViewMode` / `reader/setRotation` / `reader/rotate` / `reader/applySession` / `reader/setTextLayerStatus` / `reader/goBack` / `reader/clearHistory` —— **没有一个对应「用户主动 close」**（readerState.ts:103-297）。RDR-04 须新增 `reader/close` 或 `reader/disposed` action（§6.4）。
- **NOT_VERIFIED 项**：所有运行时行为 —— 本审计为静态阅读，未启动应用复现。
- **审计未覆盖的源代码区域**（后续 worker 必须读）：
  - `src/components/layout/usePdfTextSelection.ts`（selectionchange 监听生命周期）；
  - `src/components/layout/useGlobalHotkeys.ts`（全局快捷键注册）；
  - `src/modules/forms/useFormController.ts`（FormController 是否有 document 派生缓存）；
  - `src/modules/ocr/useOcrWorkspaceController.ts`（documentPath 派生控制器生命周期）；
  - `src/modules/bookmarks/useBookmarkController.ts`（bookmark 与 document 的解绑策略）；
  - `src/modules/annotation/AnnotationRepository.ts`（sidecar 读写是否清理旧 path 缓存）；
  - `src/components/layout/AnnotationOverlay.tsx` 与 `RedactionOverlay.tsx` 内部 listener / observer（如有）；
  - `src/components/layout/AnnotationToolbar.tsx` 是否在 document=null 时 disarm / 清 armed 状态。
  这些与 RDR-04 「清理 replace/close 路径残留」直接相关，建议 ISS-RDR-04 正式 worker 把这 7 个文件加入读取清单。

---

## 9. 任务收口 checklist（移交 ISS-RDR-04 正式 worker）

- [ ] 决定是否新建 `src/state/documentSession.ts`（DocumentSession reducer / 类型）还是扩展现有 `readerState.ts`（新增 `reader/close` action）。建议前者 —— 任务卡 §5「DocumentSession 是唯一文档所有者」语义上不与 useReaderController 共生。
- [ ] 决定 TabStore.tsx 是否保留（建议保留为 FROZEN 子系统，AppShell 不再读 useTabStore()）。
- [ ] 实现 §6.4 的 `closeCurrentDocument`：reader API + reducer action + UI 入口（如隐藏所有 Tab 后用「文件 → 关闭」菜单 / Cmd+W / close-window 同时关文档并最小化窗口）。
- [ ] 实现 §6.2 DocumentSession 6 个字段的公开 contract type，把 useReaderController 现有 private ref 收敛。
- [ ] 在 AppShell 中把 `<TitlebarTabs>` 注释/删除；让 TabProvider 仅在 multi-doc ISS-DOC-02 解冻时挂载（保留代码，不挂 UI）。
- [ ] 与 RDR-02 viewport registry 改造排期协同：若 RDR-04 先合，RDR-02 viewport find bug 必须先修，否则单文档下 user 看不到 Tab 但第 ≥2 页批注 overlay 仍不渲染。
- [ ] 移除原生菜单 `file-new-window`（`src-tauri/src/lib.rs:896` + 处理 `1064-1066`），按任务卡允许范围由前端命令契约或 Rust 侧修改实现。
- [ ] 删除 Tauri 侧对 `create_faropdf_window` 的 invoke 调用方（App.tsx PendingDetachRestore 调用 `invoke("create_faropdf_window")` 已经从 TitlebarTabs dragend 路径触发，dragend 路径不挂时 invoke 不发 —— 但 Rust command 仍保留以备 ISS-DOC-02）。
- [ ] recentFiles 点击打开（入口 5）—— ISS-RDR-04 不应顺手实现（任务卡 §6.4 验收未列），但应在审计文档里交叉引用 ISS-RDR-05 的对应范围。

---

## 附录 A · 关键 file:line 速查表（移交用）

| 主题 | file:line |
|---|---|
| `useReaderController` 入口声明 | `src/App.tsx:177` |
| `loadedDocumentRef` | `src/modules/reader/useReaderController.ts:46` |
| `cachedFileRef` | `src/modules/reader/useReaderController.ts:29-32, 47` |
| `loadRequestIdRef` | `src/modules/reader/useReaderController.ts:48` |
| `openFile` | `src/modules/reader/useReaderController.ts:63-104` |
| `openNativeFile` | `src/modules/reader/useReaderController.ts:106-151` |
| `submitPassword` | `src/modules/reader/useReaderController.ts:156-199` |
| `cancelPassword` / `reportOpenError` | `src/modules/reader/useReaderController.ts:201-211` |
| `closeCurrentDocument`（缺失） | — |
| `PdfDocumentState` | `src/shared/pdf/types.ts:47-61` |
| `ReaderState` | `src/modules/reader/readerState.ts:14-35` |
| `readerReducer` | `src/modules/reader/readerState.ts:103-297` |
| `LoadedPdfDocument.destroy` | `src/modules/reader/pdfReaderService.ts:107, 576` |
| `loadingTask.destroy` | `src/modules/reader/pdfReaderService.ts:576` |
| `TabProvider` | `src/state/tabStore.tsx:176-237` |
| `PdfTab` | `src/state/tabStore.tsx:23-36` |
| `OPEN_TAB` reducer | `src/state/tabStore.tsx:61-77` |
| `ACTIVATE_TAB` reducer | `src/state/tabStore.tsx:78-83` |
| `CLOSE_TAB` reducer | `src/state/tabStore.tsx:84-101` |
| `CLOSE_ALL_TABS` reducer | `src/state/tabStore.tsx:106-107` |
| `generateTabId` | `src/state/tabStore.tsx:54-57` |
| App.tsx 文件打开入口总览 | `src/App.tsx:177, 275-349` |
| App.tsx `PendingDetachRestore` | `src/App.tsx:51-120` |
| App.tsx `ActiveTabPageSync` | `src/App.tsx:136-163` |
| AppShell 派生 tab effect | `src/components/layout/AppShell.tsx:178-190` |
| AppShell TitlebarTabs 挂载 | `src/components/layout/AppShell.tsx:1241-1251` |
| AppShell reader 桥接到 ReaderCanvas | `src/components/layout/AppShell.tsx:1322-1357` |
| AppShell overlayViewport find | `src/components/layout/AppShell.tsx:501-509`（rdr02-geometry-audit.md §1.2 旁证） |
| TitlebarTabs `+` 号 | `src/components/layout/TitlebarTabs.tsx:213-221` |
| TitlebarTabs `activateTab` | `src/components/layout/TitlebarTabs.tsx:39-44` |
| TitlebarTabs `closeTab` | `src/components/layout/TitlebarTabs.tsx:51-58` |
| TitlebarTabs 重排 | `src/components/layout/TitlebarTabs.tsx:88-112` |
| TitlebarTabs dragend detach | `src/components/layout/TitlebarTabs.tsx:114-151` |
| Toolbar file input | `src/components/layout/Toolbar.tsx:74-81, 46-53` |
| ReaderCanvas 文件输入桥接 | `src/components/layout/ReaderCanvas.tsx:286-294, 139-156` |
| ReaderErrorScreen 入口 | `src/components/layout/ReaderCanvas.tsx:119-142` |
| WelcomeScreen drop zone | `src/components/layout/WelcomeScreen.tsx:60-69, 52-58` |
| WelcomeScreen 最近缩略图（占位） | `src/components/layout/WelcomeScreen.tsx:151-167` + `src/components/layout/AppShell.tsx:1341-1345` |
| 原生菜单 bridge | `src/shared/app/nativeMenuBridge.ts:12-36` |
| 原生菜单 file-open 处理 | `src/App.tsx:279-303` |
| 原生菜单 file-drop 处理 | `src/App.tsx:317-349` |
| Tauri file-new-window 菜单注册 | `src-tauri/src/lib.rs:896` |
| Tauri file-new-window 处理 | `src-tauri/src/lib.rs:1064-1066` |
| Tauri file-drop emit | `src-tauri/src/lib.rs:1157-1177` |
| Tauri create_faropdf_window | `src-tauri/src/lib.rs:64-78` |
| Tauri close-window | `src-tauri/src/lib.rs:1052-1056` |
| Tauri file-open → faropdf://command emit | `src-tauri/src/lib.rs:1067` |
| search controller documentId 重建 | `src/modules/search/useTextSearchController.ts:48-69` |
| search session Map GC | `src/modules/search/textSearchService.ts:71-100` |
| localStorage pending-detach key | `src/App.tsx:36, 63, 112` + `src/components/layout/TitlebarTabs.tsx:134-141` |

---

## 附录 B · 决策与证据契约

- 本审计不新增 DEC 号（任务卡允许范围仅「引用既有 DEC-203/205」）。
- 不修改 `docs/TASKS.md` / `README.md` / `CHANGELOG.md` / `docs/DECISIONS.md`（任务卡共享文档纪律）。
- 报告本体即证据载体；`.claude/agent-sessions/worker-sess/RESULT.md` 只放 3 句执行摘要（what / found / left），不复制本审计正文。

---

**审计完成日期**：2026-08-29
**审计者**：worker-sess（chore-prep-session-audit 分支）
**验证状态**：静态代码审计完成；运行时 NOT_VERIFIED（未启动应用）。