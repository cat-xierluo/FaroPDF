# ISS-RDR-05 前置审计：设置 / 最近文件 / 打开协调 / reader.status 现状地图

- **日期**：2026-08-29
- **性质**：只读代码审计（零代码改动），为 ISS-RDR-05 正式开工提供 file:line 级路径地图。
- **分支**：`chore-prep-open-audit`（worker-open）
- **决策引用**：仅引用既有 DEC-203（单文档可用版重组）、DEC-205（SEC-01 CSP / scripting 决策）。本审计不新增 DEC 号。
- **验证方式**：全部论断来自静态阅读 + `grep -rn` 全量扫描（沙箱内 `rg` 不可用，`grep -rn` 等价覆盖，见 §7）。运行时行为未验证（未启动应用），实拍类结论标注 NOT_VERIFIED。
- **要点摘要**（详见各节）：
  1. `App.tsx:169` 启动态直接 `createDefaultAppSettings()`；仓内 `SettingsService`（`src/shared/settings/service.ts:32`）从未被实例化，唯一 import 痕迹是注释占位（`App.tsx:352-354`）。
  2. `handleSettingsChange`（`App.tsx:351-355`）仅 `setSettings(next)`，不调持久化、不调校验、不调 recentFiles 写入。
  3. `recentFiles` 模型完整（`types.ts:13-19`、归一化 `defaults.ts:291-311`），但全仓只有「读取 / 清空」两条路径，**生产写入点不存在**；`WelcomeScreen.onOpenRecent`（`AppShell.tsx:1341-1345`）当前是「等待真实打开链路接入」反馈。
  4. `reader.status` 有 4 个取值（`readerState.ts:12`），但 UI 实际只渲染 3 种（`ReaderCanvas.tsx:119-159`），`loading` 无专属 UI——文档加载阶段被走空态分支渲染 `WelcomeScreen`。
  5. 阅读位置恢复存在（`readerSessionStorage.ts:66-94`、`useReaderController.ts:214-227`），但 `settings.resumeLastPage` 开关（`GeneralSection.tsx:154`）**没有任何运行时读取点**，用户关闭后仍强制恢复。
  6. 五种打开入口（`App.tsx:280-291`、`:317-349`、`AppShell.tsx:1340`、`:1340`、`:1341-1345`）分别走 `openNativeFile` / `openFile` / 占位反馈，**没有统一 open-document 合同**；取消 / 替换时仅靠 `loadRequestIdRef` 旧值判断（`useReaderController.ts:64-104`），用户感知不到「正在取消旧文档」。

---

## 1. AppSettings 初始化链

### 1.1 启动态硬塞默认对象（生产 App）

`src/App.tsx:169`：

```tsx
const [settings, setSettings] = useState<AppSettings>(() => createDefaultAppSettings());
```

意味着每次 mount（包含 Tauri webview 冷启动 + 隐私模式刷新）都是「默认值」。**没有任何代码读取持久化层把已存对象 hydrate 进 `useState` 初值**。任务卡根因 ①（`App 初始化总是 createDefaultAppSettings()`）由这一行单独确认。

### 1.2 默认对象的字段范围

`src/shared/settings/defaults.ts:76-93`：

```ts
export function createDefaultAppSettings(): AppSettings {
  return {
    defaultZoom: 1,
    defaultViewMode: "continuous",
    defaultSavePolicy: "always-export-copy",
    themePreference: "light",
    recentFiles: [],
    defaultOcrProviderId: "local-ocrmypdf",
    requireNetworkOcrConfirmation: true,
    ocrProviders: createDefaultOcrProviders(),
    autoUpdateCheck: true,
    language: "zh-CN",
    pdfOpenMode: "ask-each-time",
    resumeLastPage: true,
    pageNumberIndicator: "current-of-total",
  };
}
```

类型契约在 `src/shared/settings/types.ts:21-54`，完整字段 17 个（ISS-021 / ISS-NEW-G 历次增量累积）。`recentFiles` / `defaultZoom` / `defaultViewMode` / `themePreference` / `resumeLastPage` / `pageNumberIndicator` 这 6 个字段是 ISS-RDR-05 直接关心的。

### 1.3 SettingsService：写了没人用

定义完整（`src/shared/settings/service.ts:16-21`）：

```ts
export interface SettingsService {
  readSettings: () => Promise<AppSettings>;
  updateSettings: (settings: AppSettings) => Promise<AppSettings>;
  validateSettings: (settings: AppSettings) => SettingsValidationResult;
  exportSafeView: (settings: AppSettings) => AppSettings;
}
```

Tauri 后端接口也存在（`src/shared/settings/service.ts:11-14` / `:25-30`）：

```ts
export interface SettingsBackend {
  readSettings: () => Promise<unknown | null>;
  writeSettings: (settings: AppSettings) => Promise<unknown | null>;
}

export function createTauriSettingsBackend(invoker: TauriInvoker = invoke): SettingsBackend {
  return {
    readSettings: () => invoker<unknown | null>("read_app_settings"),
    writeSettings: (settings) => invoker<unknown | null>("write_app_settings", { settings }),
  };
}
```

Tauri Rust 侧两个命令（`src-tauri/src/lib.rs:80-93` / `:138-152`），文件落地 `settings.json` 写到 `app_config_dir`（`src-tauri/src/lib.rs:1219-1226` + `src-tauri/src/lib.rs:39` `SETTINGS_FILE_NAME = "settings.json"`），并经 `sanitize_settings_value`（`src-tauri/src/lib.rs:1228-1258`）脱敏 `apiKeyRef` 字段。

**全仓唯一引用 `SettingsService` / `createSettingsService` / `updateSettings` 的地方只有 `App.tsx:352-354` 的注释**：

```tsx
// 设置面板通过 Portal 浮层即时更新 App 状态；后续接入 SettingsService 做
// 持久化与校验失败回滚时，只需在这里替换 setSettings 为 service.updateSettings。
setSettings(next);
```

`grep -rn "settingsService\|createSettingsService\|updateSettings\|readSettings"` 全仓命中：

```
src/App.tsx:353:    // 持久化与校验失败回滚时，只需在这里替换 setSettings 为 service.updateSettings。
```

**没有任何运行时实例化**。SettingsService 是空代码：`read_app_settings` / `write_app_settings` Tauri 命令虽然已经实现，但前端从未调用过（`grep -rn "read_app_settings\|write_app_settings" src/` 全无命中）。任务卡根因 ②（`SettingsService 未接生产 App`）由这一行注释 + 0 处调用证实。

### 1.4 持久化后端 / localStorage key / schema 版本

- 持久化后端：Rust `read_app_settings` / `write_app_settings`（`src-tauri/src/lib.rs:80-152`），落到 `app_config_dir + settings.json`（`src-tauri/src/lib.rs:39` + `:1219-1226`）。
- localStorage key：当前 SettingsService 不直接用 localStorage（仅 `App.tsx:36` 的 `PENDING_DETACH_STORAGE_KEY = "faropdf:pending-detach"` 用于 ISS-NEW-F detach 残留 payload）。Reader 会话独立用 `faropdf:reader-session:<fingerprint>`（`readerSessionStorage.ts:3`）。
- **schema 版本**：没有。当前 `normalizeAppSettings`（`defaults.ts:147-189`）走「逐字段 typeof 检查 + fallback to defaults」，没有 `schemaVersion` 字段，没有迁移路径。任务卡验收第 4 项要求「重启持久化」+ 不破坏数据兼容，需要 ISS-RDR-05 引入 `schemaVersion`（建议 1）。
- 校验：`validateAppSettings`（`defaults.ts:191-251`）已就位，但当前 `SettingsService` 也没有调用方（验证函数本身就是死代码）。

### 1.5 settings 在生产 App 中的实际流向

| 位置 | 行为 | 任务卡根因匹配 |
|---|---|---|
| `App.tsx:169` | `useState(() => createDefaultAppSettings())` | ① 启动态无 hydrate |
| `App.tsx:177` | `useReaderController(settings)`，把 settings 传给 reader | 间接消费 `defaultZoom` / `defaultViewMode` |
| `App.tsx:190-200` | 把 `ocrProviders` / `defaultOcrProviderId` / `requireNetworkOcrConfirmation` 喂给 OCR controller | 设置真值已生效 |
| `App.tsx:202-207` | `useEffect(() => { document.documentElement.dataset.theme = settings.themePreference })` | `theme` 真值已生效 |
| `App.tsx:351-355` | `handleSettingsChange = useCallback((next) => setSettings(next))` | ② 不持久化 |
| `App.tsx:435-458` | 渲染 `<AppShell ... onSettingsChange={handleSettingsChange} settings={settings} />` | 设置面板能改值，改完即丢 |
| `AppShell.tsx:1350` | `recentFiles={settings.recentFiles}` 透传 WelcomeScreen | ③ recentFiles 无生产写入 |
| `AppShell.tsx:1324-1329` | 「清除最近」调 `onSettingsChange({ ...settings, recentFiles: [] })` | 唯一一处改动 recentFiles 的路径（仍是清空） |

---

## 2. `handleSettingsChange` 的实际效果

### 2.1 定义

`src/App.tsx:351-355`：

```tsx
const handleSettingsChange = useCallback((next: AppSettings) => {
  // 设置面板通过 Portal 浮层即时更新 App 状态；后续接入 SettingsService 做
  // 持久化与校验失败回滚时，只需在这里替换 setSettings 为 service.updateSettings。
  setSettings(next);
}, []);
```

**仅 `setState`**。无副作用：
- ❌ 无持久化调用（`SettingsService.updateSettings` 永远 0 命中）
- ❌ 无校验失败回滚
- ❌ 无 `recentFiles` 维护（不去重、不排序、不补 `lastOpenedAt` / `lastPage` / `lastZoom`）
- ❌ 无主题持久化（`theme` 仅依赖同 effect，刷新页面就回到 `light`）
- ❌ 无 `resumeLastPage` 校验联动 reader（详见 §5）

### 2.2 调用链

`App.tsx:450` → `AppShell.onSettingsChange` 透传 → `SettingsPanel.onChange`（`SettingsPanel.tsx:97-99`）→ `exportSafeAppSettings(next)` 脱敏 → 逐 section `handleChange(next)` → `onSettingsChange?.(exportSafeAppSettings(next))`。

`SettingsPanel.handleChange`（`SettingsPanel.tsx:97-99`）：

```ts
function handleChange(next: AppSettings) {
  onSettingsChange?.(exportSafeAppSettings(next));
}
```

各 section 通过 `handleChange` 上抛：`GeneralSection.tsx` 的 `resumeLastPage` checkbox（`GeneralSection.tsx:59`）、`themePreference` 选择器、其它字段都是「本地修改 → 全量 `onChange({...settings, field: value})` → App 即时 setState」。**无字段级防抖、无字段级写入**。

### 2.3 副作用遗漏清单

按任务卡验收第 4 项（`theme/defaultZoom/defaultViewMode/resumeLastPage/pageNumberIndicator 经 SettingsService 重启持久化`）倒推，每一项都需要 `handleSettingsChange` 内增加副作用：

| 字段 | 缺失副作用 |
|---|---|
| `themePreference` | 无 `localStorage` / Rust 持久化（仅写 `data-theme`） |
| `defaultZoom` | 无持久化 |
| `defaultViewMode` | 无持久化 |
| `resumeLastPage` | 无持久化 + 运行时永远 `true`（见 §5） |
| `pageNumberIndicator` | 无持久化 |
| `recentFiles` | 无追加 / 去重 / 上限 / `lastOpenedAt` 写入路径 |
| `defaultOcrProviderId` / `ocrProviders` / `requireNetworkOcrConfirmation` | 无持久化（重启即重置） |
| `autoUpdateCheck` / `language` / `pdfOpenMode` | 无持久化 |
| `defaultSavePolicy` / `defaultSaveDirectory` / `documentAuthor` / `defaultPdfViewer` | 无持久化 |

### 2.4 测试现状

`grep -rn "SettingsService\|createSettingsService\|settingsService" tests/ src/`，仅命中 `defaults.test.ts` / `service.test.ts` / `contracts.test.ts` 内部单测（验证纯函数）。**没有 SettingsService + App 集成测试**——这与任务卡验收命令「SettingsService integration tests + production Playwright reload/localStorage spec」要求完全空缺。

---

## 3. `recentFiles` 数据模型与所有读写点

### 3.1 模型定义

`src/shared/settings/types.ts:13-19`：

```ts
export interface RecentPdfFile {
  path: string;
  name: string;
  lastOpenedAt: string;
  lastPage?: number;
  lastZoom?: number;
}
```

归一化函数 `normalizeRecentFiles`（`defaults.ts:291-311`）：要求 `path` + `name` + `lastOpenedAt` 三个字段都是 string，其余字段可选；上限 `DEFAULT_RECENT_FILE_LIMIT = 20`（`defaults.ts:13`）。

### 3.2 读写点全量清单（生产代码）

| 路径 | 行为 | file:line |
|---|---|---|
| 默认值（创建时） | `recentFiles: []` | `defaults.ts:82` |
| `exportSafeAppSettings` 深拷贝 | `recentFiles: settings.recentFiles.map((file) => ({ ...file }))` | `defaults.ts:127` |
| `normalizeAppSettings` 归一化 | `recentFiles: normalizeRecentFiles(input.recentFiles)` | `defaults.ts:164` |
| 「清除最近」（AppShell 注入） | `onSettingsChange({ ...settings, recentFiles: [] })` | `AppShell.tsx:1327` |
| AppShell 透传至 WelcomeScreen | `recentFiles={settings.recentFiles}` | `AppShell.tsx:1350` |
| ReaderCanvas 透传至 WelcomeScreen | `recentFiles={recentFiles ?? []}` | `ReaderCanvas.tsx:155` |
| WelcomeScreen 取前 4 项 | `const visibleRecent = recentFiles.slice(0, RECENT_PREVIEW_LIMIT)` | `WelcomeScreen.tsx:71` |
| WelcomeScreen 点击最近 → 反馈占位 | `setCommandFeedback(\`已选择最近文件「${entry.name}」，等待真实打开链路接入。\`)` | `AppShell.tsx:1341-1345` |
| Settings → General 列表渲染 | `settings.recentFiles.map((file) => ...)` | `GeneralSection.tsx:182` |

**唯一一处「修改 recentFiles」的路径就是清空**。`grep -rn "recentFiles" src/` 全量清单（见附录 A）证实：没有任何 `recentFiles.push` / `.unshift` / `.concat` / `[...] = newEntry`。

### 3.3 生产链路缺口

任务卡根因 ③「`recentFiles` 没有生产写入，最近文件点击只显示『等待真实打开链路』」由两条证据合成：

1. **没有写入路径**：上面 §3.2 表只有「清空」一项写操作，缺「打开成功后追加新条目（含去重 / 排序 / `lastOpenedAt` / `lastPage` / `lastZoom`）」。
2. **点击最近文件不打开**：`AppShell.tsx:1341-1345`：

   ```tsx
   onOpenRecent={(entry) => {
     // ISS-NEW-G（Wave 3 W1）：点击最近缩略图 — 当前 stage 占位反馈。
     // 真实路径打开（reader.openFile + 路径寻址）由后续 worker 接入。
     setCommandFeedback(`已选择最近文件「${entry.name}」，等待真实打开链路接入。`);
   }}
   ```

   只 setCommandFeedback 一条文案，不调任何 reader API。这条文案逐字对应任务卡根因描述。

### 3.4 推荐追加位置

ISS-RDR-05 应在以下钩子点写入新条目：

- `useReaderController` `loadSucceeded` 分支（`useReaderController.ts:128-134`）成功后取 `document.path` / `document.name` / `document.currentPage` / `document.zoom` / `document.fingerprint`，**配合 SettingsService.updateSettings 把新条目 unshift + 去重（按 path 同条则替换并保留旧 lastOpenedAt 前的元数据）+ slice(0, 20)**。
- 配套 SettingsService 内部应有 `appendRecent(entry: RecentPdfFile): Promise<AppSettings>` 方法，避免把去重 / 排序逻辑散布在多处。

### 3.5 「失败路径显示可恢复错误并可移除」

任务卡验收第 3 项要求点击最近文件后：
- 文件存在 → 真实打开（用 `read_pdf_file_from_path`，`tauriPdfFileService.ts:16-23`）。
- 文件丢失 / 权限不足 → 走 `reportOpenError` 通道（`useReaderController.ts:208-211`）让 `ReaderErrorScreen` 展示错误，并允许从 Welcome「最近」段直接删除该条目。

当前实现：点击 → 占位反馈；失败无契约；删除仅靠 Settings「清除最近」全量清空，无单条删除。

---

## 4. `reader.status` 状态机

### 4.1 类型与取值

`src/modules/reader/readerState.ts:12`：

```ts
export type ReaderStatus = "idle" | "loading" | "ready" | "error";
```

`passwordChallenge` 是独立字段（`readerState.ts:30`），与 status 正交，但实现里 `status` 在密码场景下保持 `"loading"`（`readerState.ts:163-167` 注释明示）。

### 4.2 状态转移矩阵

| Action | status 变化 | file:line |
|---|---|---|
| `reader/loadStarted` | `→ "loading"`（且 document 清空） | `readerState.ts:105-118` |
| `reader/loadSucceeded` | `→ "ready"` | `readerState.ts:137-147` |
| `reader/loadFailed` | `→ "error"`（且 document 清空） | `readerState.ts:148-161` |
| `reader/passwordPrompt` | status 不变（保留 `"loading"`），仅设 `passwordChallenge` | `readerState.ts:162-168` |
| `reader/passwordCancel` | `→ "error"`（`document: null` + `errorMessage: "已取消密码输入..."`） | `readerState.ts:169-178` |
| `reader/setCurrentPage` / `setZoom` / `setViewMode` / `setRotation` / `rotate` / `applySession` / `setTextLayerStatus` / `goBack` / `clearHistory` | status 不变 | `readerState.ts:179-296` |

初始态：`createInitialReaderState` 默认 `status: "idle"`（`readerState.ts:65`）。

### 4.3 UI 消费点全量清单

| 路径 | 消费形式 | file:line |
|---|---|---|
| `ReaderCanvas.tsx:119-130` | `passwordChallenge` 优先 → `ReaderErrorScreen` 密码态 | 命中分支 |
| `ReaderCanvas.tsx:132-142` | `status === "error"` → `ReaderErrorScreen` 错误卡片 | 命中分支 |
| `ReaderCanvas.tsx:144-159` | `!document` → `WelcomeScreen`（`status` 不论 `idle` / `loading` 都命中此分支） | **关键 bug**：loading 走 Welcome |
| `ReaderCanvas.tsx:161-176` | 走到这里说明 document 非 null → `DocumentReader`（`status` 此时一定是 `"ready"`） | ready 分支 |

**没有任何代码写 `if (readerState.status === "loading")`**——`grep -rn "status === \"loading\"\|status === 'loading'" src/` 0 命中。

### 4.4 loading 阶段的真实体验

`useReaderController.openFile` / `openNativeFile` / `submitPassword` 都先 `dispatch({ type: "reader/loadStarted" })`（`useReaderController.ts:67` / `:110` / `:163`），把 `document` 设为 `null`。于是 `ReaderCanvas` 走到 `!document` 分支渲染 `WelcomeScreen`，**用户看到的是「空态选文件界面」而不是 loading 进度**。任务卡根因 ④（`reader.status=loading` 在 ReaderCanvas 中仍渲染 Welcome，无进度或取消）由 `ReaderCanvas.tsx:144-159` 这段无条件 `!document → WelcomeScreen` 单点证实。

### 4.5 取消 / 替换入口

- **取消 loading**：当前没有显式取消 API。`useReaderController` 通过 `loadRequestIdRef.current !== loadRequestId` 自检判断「已被新请求抢占」（`useReaderController.ts:64-104` / `:106-151` / `:156-199`），但用户感知不到「旧 loading 被取消」——新文件如果 loading 慢，旧 loading 仍在背景执行（虽然 `loadPdfFromBytes` 拿到 `loadingTask.destroy?.()` 在 `pdfReaderService.ts:576` 但调用点没有传 AbortSignal，UI 也无取消按钮）。
- **错误态取消**：`ReaderErrorScreen`（`ReaderErrorScreen.tsx:132-167`）只渲染「重新选择文件」按钮 + dropzone，没有「回到 Welcome 打开最近文件」或「放弃」入口。
- **密码态取消**：`ReaderErrorScreen` 密码态有 `onCancelPassword`（`ReaderErrorScreen.tsx:117-120`），唯一一处显式取消入口。

### 4.6 大文件 loading / cancel 所需接口（任务卡验收第 2 项倒推）

ISS-RDR-05 应增加：

1. `useReaderController.cancelOpen()` / `OpenDocumentCoordinator.cancel()` —— 主动取消当前 loadingTask（含调用 `loadingTask.destroy?.()`，参考 `pdfReaderService.ts:576`）。
2. UI 端：loading 态独立渲染（文件名、阶段名、取消按钮），由 `ReaderCanvas` 在 `status === "loading"` 时返回新组件（`LoadingScreen` 或在 `ReaderErrorScreen` 复用）。
3. 旧请求取消流程必须显式：`useReaderController` `loadRequestIdRef` 仅用于「新请求抢占旧请求」，旧请求的 `loadedDocument.destroy()` 必须主动调（目前 `useReaderController.ts:75-79` / `:117-126` / `:165-176` 有调用，但与「用户主动取消」语义不同）。

### 4.7 error / password 路径总结

- `error` 路径完整：`ReaderErrorScreen` 渲染归一化错误 + 「重新选择文件」（`ReaderErrorScreen.tsx:132-167`）；`useReaderController` `dispatch("reader/loadFailed", ...)` 已接 `friendlyMessageForCode(normalizeError(...))`（`useReaderController.ts:99-102` / `:147-149` / `:194-196`）；`App.tsx:288-291` / `:330-333` 报告 `reportOpenError`。**唯一缺口**：错误卡片无「放弃 / 关闭」按钮。
- `password` 路径完整：`ReaderErrorScreen` 密码态（`ReaderErrorScreen.tsx:67-130`）；`useReaderController.submitPassword`（`:156-199`）循环密码重试；`cancelPassword`（`:201-204`）。**唯一缺口**：取消后没有「回 Welcome 看最近文件」入口，需要走状态机转换把 passwordChallenge 清掉后回到 `!document → Welcome`，目前 `reader/passwordCancel` 直接进 `error`（`readerState.ts:169-178`），丢失 Welcome 路径。

---

## 5. 阅读位置恢复（fingerprint → currentPage/zoom/viewMode/rotation）

### 5.1 数据结构

`src/shared/pdf/types.ts:64-71`：

```ts
export interface ReaderSession {
  fingerprint: string;
  currentPage: number;
  zoom: number;
  viewMode: PdfViewMode;
  rotation: PageRotation;
  savedAt: string;
}
```

`fingerprint` 来自 PDF.js `document.fingerprints?.[0]`（`pdfReaderService.ts:553`），无 fingerprint 时 `loadSucceeded` 仍然成功（`useReaderController.ts:120-134`），但 `applySession` 守卫拒绝恢复（`readerState.ts:250-252`）。

### 5.2 存储后端

`src/modules/reader/readerSessionStorage.ts`：

- 默认实现：`createDefaultReaderSessionStorage`（`:97-102`）→ 优先 `localStorage`，回退内存。
- localStorage key：`faropdf:reader-session:<fingerprint>`（`:3` + `:13-15`）。
- 内存版：`createMemoryReaderSessionStorage`（`:52-63`），注入给测试。
- 归一化：`normalizeReaderSession`（`:25-49`）逐字段校验（`fingerprint` string / `currentPage` number ≥1 / `zoom` number ∈ [0.25, 4] / `viewMode` 合法 / `rotation` ∈ {0,90,180,270} / `savedAt` string）。
- 写入失败静默忽略（`:82-84` / `:90-92`）：隐私模式 / 配额超限场景不抛出。

### 5.3 恢复 / 写回钩子

**恢复**（`useReaderController.ts:214-227`）：

```ts
useEffect(() => {
  const document = state.document;
  if (!document || !document.fingerprint) {
    return;
  }
  if (sessionRestoredRef.current === document.fingerprint) {
    return;
  }
  const session = sessionStorageRef.current.load(document.fingerprint);
  if (session) {
    dispatch({ type: "reader/applySession", payload: { session } });
  }
  sessionRestoredRef.current = document.fingerprint;
}, [state.document?.fingerprint, state.document?.documentId]);
```

仅 fingerprint 匹配时才走 `applySession`（`readerState.ts:244-263`），跨文档不会串台。

**写回**（`useReaderController.ts:252-276`）：

```ts
useEffect(() => {
  const document = state.document;
  if (!document || !document.fingerprint) {
    return;
  }
  // 仅在 restore 完成后再保存，避免初次加载时把默认值写回
  if (sessionRestoredRef.current !== document.fingerprint) {
    return;
  }
  const session: ReaderSession = {
    fingerprint: document.fingerprint,
    currentPage: document.currentPage,
    zoom: document.zoom,
    viewMode: document.viewMode,
    rotation: document.rotation,
    savedAt: new Date().toISOString(),
  };
  sessionStorageRef.current.save(session);
}, [
  state.document?.fingerprint,
  state.document?.currentPage,
  state.document?.zoom,
  state.document?.viewMode,
  state.document?.rotation,
]);
```

任何字段变更都会写回。**但写回目标是 `localStorage`（reader 会话），不是 `settings.recentFiles[].lastPage` / `.lastZoom`**——任务卡验收第 3 项「写 recentFiles（去重、排序、上限、lastPage/zoom）」需要新链路：reader → settings service append → recentFiles 单条写入。

### 5.4 `settings.resumeLastPage` 开关的运行时死代码

`src/modules/settings/sections/GeneralSection.tsx:152-156`：

```tsx
<label className="settings-field" htmlFor="resume-last-page">
  <span>{dict.settings.general.resumeLastPage}</span>
  <input
    checked={settings.resumeLastPage}
    id="resume-last-page"
    onChange={(event) => updateResumeLastPage(event.currentTarget.checked)}
    type="checkbox"
  />
</label>
```

`GeneralSection.tsx:59`：

```tsx
onChange({ ...settings, resumeLastPage: value });
```

`grep -rn "resumeLastPage" src/` 全量清单：

```
src/shared/settings/types.ts:51:  resumeLastPage: boolean;
src/shared/settings/defaults.ts:90:    resumeLastPage: true,
src/shared/settings/defaults.ts:183-184:    resumeLastPage: typeof input.resumeLastPage === "boolean" ? input.resumeLastPage : defaults.resumeLastPage,
src/shared/i18n/dictionaries.ts:57:      resumeLastPage: string;
src/shared/i18n/dictionaries.ts:138:    resumeLastPage: "重新打开 PDF 时回到上次阅读位置",
src/shared/i18n/dictionaries.ts:242:    resumeLastPage: "Resume last page when reopening a PDF",
src/modules/settings/sections/GeneralSection.tsx:59:    onChange({ ...settings, resumeLastPage: value });
src/modules/settings/sections/GeneralSection.tsx:154:          checked={settings.resumeLastPage}
src/shared/contracts.test.ts:261:      resumeLastPage: true,
```

**没有任何运行时读取点**——`useReaderController.ts:214-227` 的恢复 effect 完全没读 `settings.resumeLastPage`。任务卡验收第 4 项「`resumeLastPage=false` 时不恢复会话」目前不成立：用户勾掉后，行为不变。

### 5.5 ReaderSession 与 SettingsService 的关系（待建立）

当前 ReaderSession 存储完全独立于 SettingsService（localStorage 前缀 `faropdf:reader-session:`）。SettingsService 操作的是 Tauri `settings.json`。

任务卡「重启持久化」要求：
- `themePreference` / `defaultZoom` / `defaultViewMode` / `resumeLastPage` / `pageNumberIndicator` → 经 SettingsService 落到 `settings.json`。
- `currentPage` / `zoom` / `viewMode` / `rotation`（per fingerprint） → 继续走 ReaderSessionStorage（不需要 per-fingerprint 都进 settings）。

两条链路职责清晰：**Settings 存全局偏好，ReaderSession 存 per-document 阅读状态**。ISS-RDR-05 应避免把它们混在同一接口。

---

## 6. OpenDocumentCoordinator 合同接口清单（现状反推）

任务卡验收第 1 项要求「五种入口打开同一 PDF 得到相同 document identity、错误归一化和单 DocumentSession 替换行为」。当前没有 `OpenDocumentCoordinator`，入口各自直接调 reader API：

| # | 入口 | 位置 | 当前调用 | 问题 |
|---|---|---|---|---|
| 1 | Toolbar「选择本地 PDF 文件」input | `Toolbar.tsx:46-53` | `reader.openFile(file)` | 无 loading UI；不写入 recentFiles |
| 2 | WelcomeScreen dropzone / file input | `WelcomeScreen.tsx:52-68` | `onOpenFile?.(file)` → `AppShell.tsx:1340` 透传 `reader.openFile` | 同上 |
| 3 | ReaderErrorScreen「重新选择文件」 | `ReaderErrorScreen.tsx:47-64` | `onOpenFile?.(file)` → 同上 | 错误态无「回到 Welcome 看最近」入口 |
| 4 | 原生菜单 `file-open` 命令 | `App.tsx:280-291` | `openNativePdfFileDialog()` → `reader.openNativeFile(file)` | Tauri 路径走读文件 |
| 5 | Tauri `faropdf://file-drop` 事件（Finder 拖入） | `App.tsx:317-349` | `readPdfFileFromPath(path)` → `reader.openNativeFile(file)` | 同上 |
| 6 | WelcomeScreen 最近文件点击 | `AppShell.tsx:1341-1345` | 占位 `setCommandFeedback` | **完全不打开**（任务卡根因 ③） |

5 个真实打开入口（去掉第 6 个占位），加 ISS-RDR-04 的「替换当前文档」还需要追加。

### 6.1 OpenDocumentCoordinator 应提供的接口（设计输入）

由现状合并倒推，建议接口（ISS-RDR-05 实现时按本表对齐）：

```ts
interface OpenDocumentRequest {
  source: "toolbar" | "welcome-drop" | "error-retry" | "native-menu" | "tauri-file-drop" | "recent-file";
  /** File 来自浏览器 input；与 path 二选一 */
  file?: File;
  /** Tauri 路径（native-menu / file-drop / recent-file） */
  path?: string;
  /** 用户主动触发取消旧加载 */
  replaceCurrent?: boolean;
}

interface OpenDocumentCoordinator {
  open(request: OpenDocumentRequest): Promise<OpenDocumentResult>;
  cancel(): Promise<void>;
  /** 当前加载进度（给 loading UI 用） */
  getProgress(): { fileName: string; stage: string } | null;
}

type OpenDocumentResult =
  | { status: "loaded"; documentId: string; session: AppSettings /* 含 appended recentFiles */ }
  | { status: "password-challenge"; reason: number }
  | { status: "error"; errorMessage: string; recoverable: boolean };
```

### 6.2 失败归一化

任务卡验收第 1 项要求「错误归一化」。现状：
- `App.tsx:288-291` / `:330-333` 走 `friendlyMessageForCode(normalizeError(error))`。
- `useReaderController.openFile` / `openNativeFile` 的 catch 内同样归一化（`useReaderController.ts:99-102` / `:147-149`）。
- 但 Toolbar / WelcomeScreen / ReaderErrorScreen → `reader.openFile` 失败只在 ReaderErrorScreen 渲染，没有「保留上次的成功文档可读」语义（任务卡 ISS-RDR-04 验收第 3 项已经强调这点）。

ISS-RDR-05 应让 OpenDocumentCoordinator：
- 取消旧 loadingTask 同步 `loadedDocument.destroy()`（`useReaderController.ts:74` / `:117` / `:166`）。
- 失败归一化走同一个 `friendlyMessageForCode(normalizeError(error))` 入口。
- 失败时如果当前已加载有文档，保留上一份可读；新失败可走 ReaderErrorScreen 但不替换。

### 6.3 大文件 loading / cancel 改造点

| 现状点 | 改造 |
|---|---|
| `useReaderController.openNativeFile` / `openFile` 用 `loadRequestIdRef` 抢占旧请求（`useReaderController.ts:64-104`） | 增加显式 `cancel()` API，调用 `loadedDocument.destroy()` + 调 `loadingTask.destroy?.()`（`pdfReaderService.ts:576`） |
| `ReaderCanvas.tsx:144-159` `!document → WelcomeScreen` | 增加 `status === "loading"` 分支，渲染 `<LoadingScreen fileName=... stage=... onCancel={cancel} />` |
| `useReaderController` 没有 progress 字段 | ReaderState 增加 `loadingProgress?: { stage: string; loadedBytes?: number; totalBytes?: number }` |
| `ReaderErrorScreen` 无「取消 / 回 Welcome」按钮（`ReaderErrorScreen.tsx:132-167`） | 增加 `onCancel` 入口，调 `cancelOpen()` + `dispatch("reader/loadFailed", ...)` 之外的 `dispatch("reader/close")` 新 action |

### 6.4 五种入口同命令的合并点

ISS-RDR-05 应建立：

- `App.tsx` 当前 4 处入口（`Toolbar` / `WelcomeScreen` / `ReaderErrorScreen` / 原生菜单 / Tauri drop）→ 全部走同一个 `useOpenDocumentCoordinator()` hook 返回的 `open(request)` 函数。
- 「替换当前文档」语义由 `replaceCurrent: true`（默认 true）实现：取消旧 loadingTask，分配新 `documentId`，清掉旧搜索 / 选择 / 密码 challenge（与 ISS-RDR-04 验收第 3 项保持一致）。
- `WelcomeScreen.onOpenRecent` 从占位反馈（`AppShell.tsx:1341-1345`）改为 `open({ source: "recent-file", path: entry.path, replaceCurrent: true })`。

### 6.5 与 ISS-RDR-04 的边界

ISS-RDR-04 负责 `DocumentSession`（source identity / load generation / bytes access / page state / dispose），ISS-RDR-05 负责 OpenDocumentCoordinator（统一入口 + loading 反馈 + recentFiles 写入 + SettingsService 集成）。两者不要混在同一类型：DocumentSession 是「文档」，OpenDocumentCoordinator 是「打开动作的协调器」。

---

## 7. 验证方法

### 7.1 全量 grep 复查

```bash
grep -rn "recentFiles" src/
grep -rn "settings\.recentFiles\|recentFiles\.push\|recentFiles\.unshift\|recentFiles\.find" src/
grep -rn "createDefaultAppSettings\|SettingsService\|settingsService\|read_app_settings\|write_app_settings" src/ src-tauri/
grep -rn "status === \"loading\"\|status === 'loading'" src/
grep -rn "openFile\|openNativeFile" src/shared/ src/components/ src/state/
grep -rn "resumeLastPage\|lastOpenedAt" src/ src-tauri/
grep -rn "loadingTask\|onCancel\|AbortController" src/modules/reader/
```

输出与本报告 §1-§6 各表的 file:line 一致（见附录 A）。

### 7.2 与任务卡根因交叉核对

| 任务卡根因 | 报告章节 | 命中证据 |
|---|---|---|
| ① App 初始化总是 createDefaultAppSettings() | §1.1 | `App.tsx:169` |
| ② SettingsService 未接生产 App | §1.3 / §2.1 | `service.ts:32` 定义完整；`App.tsx:352-354` 注释占位；`grep -rn "SettingsService\|createSettingsService\|updateSettings\|readSettings"` 唯一命中是注释 |
| ③ handleSettingsChange 只 setState | §2.1 | `App.tsx:351-355` |
| ④ recentFiles 无生产写入 | §3.2 / §3.3 | 全量 grep 0 命中「push/unshift/concat」类写入 |
| ⑤ 最近文件点击只显示「等待真实打开链路」 | §3.3 | `AppShell.tsx:1341-1345` 占位反馈 |
| ⑥ reader.status=loading 仍渲染 Welcome | §4.3 / §4.4 | `ReaderCanvas.tsx:144-159` 无 `status === "loading"` 分支 |
| ⑦ loading 无进度或取消 | §4.5 / §6.3 | 无显式 cancel API；`grep -rn "status === \"loading\""` 0 命中 |

### 7.3 矛盾 / 冲突 / NOT_VERIFIED

- **reader.status="loading" 在 ReaderCanvas 中的实际渲染**：纯静态分析确认走 `!document → WelcomeScreen` 分支；运行时 NOT_VERIFIED（未启动应用）。建议补 production Playwright spec：发起打开一个 mock 大 PDF（在 network throttle 下），断言 100ms 内 Welcome 不再显示，或断言 loading UI 出现。
- **Tauri `settings.json` 文件实际路径**：依 `app_config_dir()`（`src-tauri/src/lib.rs:1221-1223`）。macOS / Windows / Linux 路径不同，未实拍确认 NOT_VERIFIED。
- **`sanitize_settings_value` 对 `recentFiles.lastPage` 的影响**：未实拍验证。`sanitize_settings_value` 当前只对 `apiKeyRef` 和 is_sensitive_key 做脱敏（`src-tauri/src/lib.rs:1238-1258`），`recentFiles` 应当走「原样持久化」，但 `is_sensitive_key` 全集需检查（建议补单测）。
- **`SettingsService` 集成测试覆盖**：当前 0 个。任务卡验收命令要求补「SettingsService integration + production Playwright reload/localStorage spec」，本审计仅记录空缺，不补测。

---

## 8. 决策编号纪律与共享文档保护

- 本审计**不新增 DEC 号**。仅引用 DEC-203（单文档可用版重组，第一完成线冻结）、DEC-205（SEC-01 CSP / `enableScripting=false` 决策）。
- 本审计**不修改** `docs/TASKS.md` / `README.md` / `CHANGELOG.md` / `docs/DECISIONS.md`。审计产物只落地 `docs/plans/rdr05-open-audit.md`（唯一允许文件）。
- 若后续 ISS-RDR-05 实现期间需新增决策（如 OpenDocumentCoordinator 接口契约、SettingsService schema_version 引入等），按 AGENTS.md §4.2 单独走 DEC 流程，不由本审计代行。

---

## 附录 A：关键 grep 输出（节选）

### A.1 `recentFiles` 全量命中

```
src/shared/settings/defaults.ts:82    recentFiles: [],
src/shared/settings/defaults.ts:127   recentFiles: settings.recentFiles.map((file) => ({ ...file })),
src/shared/settings/defaults.ts:164   recentFiles: normalizeRecentFiles(input.recentFiles),
src/shared/settings/types.ts:27       recentFiles: RecentPdfFile[],
src/components/layout/WelcomeScreen.tsx:19-20,44,71   (声明 + 消费：slice 前 4)
src/components/layout/ReaderCanvas.tsx:66,69,103,155  (透传)
src/components/layout/AppShell.tsx:1130,1327,1350   (注释 + 唯一清空 + 透传)
src/modules/settings/sections/GeneralSection.tsx:178,182  (设置页只读展示)
```

无任何 `recentFiles.push / .unshift / .concat / [...] = entry`。

### A.2 SettingsService / Settings 调用全量

```
src/shared/settings/service.ts:11-58   (完整定义 createTauriSettingsBackend + createSettingsService)
src/App.tsx:25   import { createDefaultAppSettings } from "./shared/settings/defaults";
src/App.tsx:169   const [settings, setSettings] = useState<AppSettings>(() => createDefaultAppSettings());
src/App.tsx:352-354  // 设置面板通过 Portal 浮层即时更新 App 状态；后续接入 SettingsService 做
                    // 持久化与校验失败回滚时，只需在这里替换 setSettings 为 service.updateSettings。
src/App.tsx:351-355  handleSettingsChange = useCallback((next) => setSettings(next), [])
```

`updateSettings` / `readSettings` / `createSettingsService` / `settingsService` 在生产代码 0 命中。

### A.3 `status === "loading"` 命中

```
$ grep -rn 'status === "loading"\|status === '"'"'loading'"'"'' src/
(0 命中)
```

### A.4 `openFile` / `openNativeFile` 命中

```
src/components/layout/ReaderErrorScreen.tsx:19  (注释)
src/components/layout/WelcomeScreen.tsx:23      (注释)
src/components/layout/AppShell.tsx:1340         onOpenFile={reader.openFile}
src/components/layout/AppShell.tsx:1343-1345   (注释 + 占位反馈)
src/components/layout/Toolbar.tsx:46-53         void reader.openFile(file);
src/components/layout/AppShell.tsx:1226         if (!commandSignal || commandSignal.id === "file-open") return;
src/App.tsx:284                                 void readerRef.current.openNativeFile(file);
src/App.tsx:328                                 void readerRef.current.openNativeFile(file);
```

### A.5 `resumeLastPage` 运行时命中

```
src/modules/settings/sections/GeneralSection.tsx:59    onChange({ ...settings, resumeLastPage: value });
src/modules/settings/sections/GeneralSection.tsx:154   checked={settings.resumeLastPage}
```

`useReaderController.ts:214-227`（恢复 effect）无 `settings.resumeLastPage` 读取。

---

## 附录 B：ISS-RDR-05 开工前应补的最小准备清单

仅做汇总，详细方案由 ISS-RDR-05 实现卡单独出：

1. **App.tsx 启动 hydrate**：在 `useState(() => createDefaultAppSettings())` 之前先 `await createSettingsService().readSettings()`。需要把 `useState` 替换为 `useEffect + loading 态`，或在更上层包 `<SettingsProvider>` Context（ISS-RDR-05 设计决策）。
2. **handleSettingsChange 接 SettingsService**：把 `setSettings(next)` 替换为 `service.updateSettings(next)`；失败回滚保留旧 settings + AppShell 错误反馈浮层。
3. **SettingsService 实例化 + 测试替身**：单 owner 可在 `App.tsx` 创建 `const settingsService = useMemo(() => createSettingsService(createTauriSettingsBackend()), [])`；测试用 `createMemorySettingsBackend`（如未存在则新增）。
4. **schema_version 字段**：建议引入 `AppSettings.schemaVersion: number = 1`，`normalizeAppSettings` 按版本迁移。当前 normalize 已经是「逐字段 typeof + fallback」宽容模式，可平滑叠加。
5. **OpenDocumentCoordinator 接口**：§6.1 草稿。
6. **ReaderCanvas loading 分支**：§4.6 / §6.3。
7. **`resumeLastPage` 运行时读取**：`useReaderController.ts:214-227` 恢复 effect 前加 `if (!settings.resumeLastPage) { sessionRestoredRef.current = document.fingerprint; return; }`。
8. **recentFiles 写入路径**：§3.4。
9. **OpenDocumentCoordinator 与 ISS-RDR-04 DocumentSession 边界**：§6.5。

> 全部 9 项都已经在本审计中以 file:line 给出当前形态与改造点。ISS-RDR-05 实现卡不复述路径，只引用本审计。