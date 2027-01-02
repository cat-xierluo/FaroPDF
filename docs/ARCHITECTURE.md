# FaroPDF 架构文档

> 更新于 2026-12-30

> **当前安全基线**：生产锁定 `pdfjs-dist 6.2.108`，所有读取收敛到安全 factory 并硬覆盖 `enableScripting=false` / `isEvalSupported=false`；Tauri 使用最小 CSP。受控恶意 fixture 与 2026-09-04 打包 WKWebView 打开/渲染复验均通过。

## 技术栈

| 层 | 技术 | 职责 |
| --- | --- | --- |
| 桌面壳 | Tauri v2 | 文件打开、保存、系统窗口、原生菜单、文件关联、后台命令 bridge |
| 前端 | React + TypeScript + Vite | 应用界面、状态管理、渲染调度 |
| PDF 渲染 | PDF.js | 页面渲染、文本层、目录、缩略图、搜索基础 |
| PDF 操作 | pdf-lib | 页面复制、删除、重排、表单、元数据、导出保存 |
| PDF 操作引擎 | `pdfOperationEngine` 抽象 + pdf-lib 起步 | 表单扁平化、批注导出计划、页面操作真实改写、水印、页眉页脚、页码、Bates 和压缩副本 |
| OCR bridge | 本地命令 / Legal Skills / OCR API | 双层 PDF、扫描件预处理、质量检查 |
| 扫描预处理 | OpenCV / PyMuPDF / OCR bridge | 清洁校正、方向检测、倾斜校正、裁边、预处理输出 |
| 设置与凭证 | Tauri command + 本地持久化 / 系统凭证预留 | 最近文件、默认保存策略、外观偏好、OCR provider 配置 |

## 系统架构

### 当前阅读入口

生产入口为 `App → DocumentPane → ReadingShell`。同一窗口的标签顺序和活动编号由 `tabReducer` 管理。桌面多选和拖入按路径去重，优先打开选中项。每个标签持有独立的阅读、打开、检索、批注、撤销和侧栏状态。空白标签占有自己的编号，选择文件后在该槽内加载。全局设置和最近记录共享，写入排队。`文件 › 新建窗口` 通过 Tauri 创建带同一 Mac 标题栏样式的次级窗口；每窗各自 hydrate 设置。原生菜单命令与拖入事件按 `emit_to` 只送达聚焦或接收窗口，前端监听器绑定自身 `WebviewWindow` 标签（Tauri 的默认 `Any` 目标会广播到所有窗口）。设置写入后宿主向其他窗口发出 `settings-changed`，各窗口重新读取而不触碰自己的标签与草稿。历史 `AppShell` 仍冻结。

ISS-UX-21：生产阅读控件的 `AppCommandId` 与纯启用谓词在 `src/shared/app/commands.ts` 声明，Toolbar / DocumentTitlebar / ReviewModes 消费 `commandControlProps`；局部回调继续调用 Reader、书签及标签页已有业务守卫。原生菜单桥仍只接受 `ACTIVE_NATIVE_MENU_COMMAND_IDS`，不因目录加入命令而注册新的原生操作或按键。

切换前记录纸面相对坐标，退出当前画布，保留文档控制器。只有前台挂载画布、处理阅读快捷键和显示口令或错误。回切使用原视图和坐标，已消费的检索定位不重复执行。关闭解除异步请求、释放 PDF.js 文档与存储槽，迟到的回调不能改写其他标签。

| 环节 | 责任与不变量 |
| --- | --- |
| 文件选择 | `openDocumentCoordinator` 统一接收桌面选择回执、拖入、最近记录和网页文件。原生选择未结束时避免重复弹出对话框，作废的回执不能替换新文档。选择器取消或报错保留正在阅读的文件。 |
| 初始视图 | 会话按指纹恢复。无可用会话时，连续和单页默认按视口整页适配。旧设置明确写入的倍率继续有效，用户选择手动倍率后不再由自动适配覆盖。 |
| 字体与编码 | `getDocumentSecurely` 在页面线程解析同源的 `/standard_fonts/` 与 `/cmaps/`。PDF.js 按文档需求加载压缩 CMap，无需远程字体服务。Vite 从同一份依赖枚举资源，开发时匹配精确文件名，打包时跟随当前输出目录。 |
| 访问位置 | `readingPositions` 与 `usePagePosition` 记录归一化纸面坐标。主动跳转前读取离开位置，`readerState` 维护有上限的双向访问记录。被动滚动更新当前页，避免逐页挤占历史。页内离屏命中也可返回。 |
| 会话存储 | 滚动停止后保存，换卷、关闭及页面隐藏时补写。布局未就绪保留上次有效点。旧会话缺少位置时仍可按页恢复。最近文件路径与指纹会话分开存储。 |
| 内部导航 | 当前挂载页按需读取链接注释，只接受可解析为本 PDF 页号的目的地。大纲共用目的地解析。链接区域使用当前旋转后的 viewport 裁剪，跳转后支持回读。外部地址、脚本和附件不生成按钮。 |
| 检索 | `useTextSearchController` 在异步结果返回后读取当前搜索会话，避免覆盖用户刚选中的命中。`SearchResultsPanel` 负责结果和定位。结果与缩略图分别按可见范围挂载。 |
| 主题 | `MatrixIcons` 复用手绘字形路径，`MatrixBook` 只用于欢迎页。CSS 变量控制明暗与控件状态。点纹向阅读容器的背景绘制，纸张、文字层、选区、链接和命中矩形共用原来的页面坐标。 |

阅读画布通过 usePointerZoom 识别修饰键滚轮与捏合手势，复用控制器倍率和归一化纸面坐标。版本简报由 Vite 构建时从当前 CHANGELOG 生成可搜索 PDF，应用启动时按实际桌面版本与设置中的升级标记决定展示，重看入口使用同一内置资产。

最近文件、设置和会话持久化异常时仍可基本阅读。本机书签不写入 PDF。首屏阅读不加载联网 OCR，开发与生产均使用受约束的 PDF.js 读取入口。

### 当前批注与整理入口

`ReadingShell` 以 documentId 隔离单文档会话。批注、汇总和整理复用这份文档及其页面尺寸。换稿前 `openDocumentCoordinator` 询问当前会话，避免来自原生菜单、拖入和网页入口的替换丢掉未另存的修改。

| 环节 | 实现与边界 |
| --- | --- |
| 批注存储 | `tabIdentity` 分别计算内容和来源的 SHA-256，组合键用于位置和本机批注。桌面来源为路径，网页为文件名，重复打开的同名同内容文件增分独立槽。缺少新记录时读旧版位置与批注，新写入不回改旧记录。删空批注也写入空列表，阻止旧稿再次出现。`useMarkJournal` 写前复核，每个会话独立撤销重做。 |
| 纸面几何 | `PageMarks` 随页挂载。文字层按 PDF.js 的字号和行内比例渲染，选文逐段取 Range，按纸张实测框、原始 viewBox 和两种旋转反算 PDF 用户空间。高亮单独与页面叠色。纸面、预览与输出共用标记及文本换行规则。 |
| 原文与汇总 | 屏内页按需读取标准批注。打开汇总后分批扫描其它页，关闭后不再追加批次。支持的已有标记映射为只读条目，导出带批注副本时不重复添加。定位通过阅读器的归一化坐标进入双向历史。 |
| 整理稿 | `PageBoard` 延迟加载。每个页实例有独立 id、来源、原页下标和旋转增量。仅挂载可见区附近的缩略图画布。调整顺序不改变源页。提取只向输出线程传所需的来源。线程重接页面引用、常见页内链接和目录，映射本机批注，不复用原文档目录树。 |
| 输出与取消 | `reviewWriter` 仅在写出时创建模块 Worker，`pdf-writer-engine` 用 pdf-lib 生成批注副本、印入页面的副本、汇总和整理稿。生成结束或取消后释放线程。Markdown 在应用内直接编码。Vite 把写入线程作为独立入口，实际依赖同样进入打包声明。 |
| 新文件 | `saveReviewCopy` 在网页端交给浏览器下载。桌面端把成品字节和建议名交给 `save_review_copy`，Rust 在阻塞线程中打开原生保存面板，校验选择后的扩展名，同目录暂存并用 `persist_noclobber` 落盘。取消、同名、写入失败和成功分别返回。 |

检测到加密或签名时拒绝生成带标记的原文副本及整理输出。发现交互表单时拒绝整理该来源。此处只判断输出是否受支持，不检查签名有效性。原文、已有附件和行为的处理范围见 README。

### 当前文档交付与 OCR

工具菜单按需加载 ReaderImageExport、ReaderFillSign 和 ReaderOcrPanel。ReadingShell 将运行中或未保存的工作交给同一会话保护逻辑。整理稿在退出网格回读后仍保留原实例。

- 图片导出按页渲染 PDF.js viewport，允许设置像素 DPI、PNG/JPEG、页码和批注是否印入。成品经已有新文件保存 bridge 保存，取消或同名时保持原文件。
- OCR/裁边由 Rust bridge 后台任务执行，通过来源路径恢复状态，明确指定页码和新目标文件。同目录临时产物经 lopdf 校验非空后才以无覆盖方式发布；取消会终止进程组，迟到结果不发布（DEC-218/220）。
- 本机引擎只有 `rapidocr`（「RapidOCR（本机）」）：仓库内置 `scripts/ocr/faropdf_ocr` Python 包（内容流无损纠偏、透明文字层排版、RapidOCR 引擎封装、模型清单与 CLI），Rust 以 `include_str!` 嵌入全部文件并在应用数据目录 `ocr/package/` 物化，通过 `python -m faropdf_ocr run|check|models` 调用；解释器按设置覆盖 → Homebrew → /usr/local → PATH → 系统探测，`PYTHONPATH` 以受管 `ocr/python/` 目录优先。模型从受管 `ocr/models/`（或设置 `ocrModelDir`）按文件名加载，缺模型时运行时退出码 3、不下载、不产出。没有 OCRmyPDF 回退；旧 provider `local-ocrmypdf` / `legal-skills` 仅作历史映射（DEC-223）。
- PaddleOCR/MinerU 为可选联网接口：凭证由钥匙串解析后仅经 curl 子进程参数传递，要求前端与 IPC 双层整份上传同意（DEC-219），服务需兼容 `POST {endpoint}/ocr/pdf`（MinerU 为 `/mineru/ocr`）返回双层 PDF 的上传接口；输出经 lopdf 校验后才发布。
- ISS-UX-28 阶段一（局部候选）：`deployment` 目前只记录 PaddleOCR/MinerU 的部署元数据，不授予执行许可；默认云端，旧配置仅由严格的明确回环字面量、显式端口与简洁路径推断本地。保留既有 endpoint、凭据、上传确认与派发，状态未配置或先前不安全的意图不可自动激活。`ocr_probe.rs` 为未注册的独立 Rust 探针素材，仅通过 `#[cfg(test)]` 纳入既有 `cargo test --lib`；生产构建与 IPC 均不接入。只有在编译及实际受控回环测试完成后才考虑接入明确的「检测连接」动作；HTTP HEAD 2xx 仅表明传输响应，非识别、权限或数据保护证明。不会探测云端、自动检测、扫描其他端口、传递凭据或文档。
- 后续免上传同意仅可在端到端独立验证中开放：需协调 `src/shared/security/ocrPrivacy.ts`、`src/modules/ocr/service/bridge.ts`、Reader/OCR 工作区和原生命令的同意判定，现有 notice/audit 需要绑定实际 endpoint 与部署范围，明确拒绝配置变化前的迟到授权；本地实际派发须独立限制字面量、禁止代理/重定向和额外配置影响，保留整份 PDF 与页码范围限制、凭据及无覆盖/取消边界。当前没有新增免确认的执行路径，也没有接入检测按钮。

- 首次使用模块下载（`ocr_setup.rs`）：`ocr_setup_status` 运行 `check` 返回解释器、pip、依赖与三份 ONNX 模型（含 SHA-256）的就绪状态；面板在未就绪时显示引导卡，用户点击后才执行 `ocr_setup_start`：先用 `pip --target ocr/python/` 安装 rapidocr/onnxruntime/pymupdf/pillow，再以 `curl -C -` 断点续传下载模型到 `.part`，校验大小与 SHA-256 后原子改名；进度按项（已下载/总字节、当前阶段、pip 当前包）由 `ocr_setup_poll` 轮询，`ocr_setup_cancel` 终止子进程并保留断点。
- OCR 离线模型导入候选（ISS-UX-20）：设置宿主命令自行弹出本地 ONNX 多选，固定完整模型清单验证后同文件系统暂存并 no-clobber 发布，普通失败回退本批新增；文件组崩溃原子性仍待决。与在线安装共享运行互斥，不保存选中源路径、不加载或执行模型、不联网。镜像设置仅 HTTPS 前缀，宿主显示完整三份模型解析出的初始请求 URL，而非仅当前缺失模型，官方和自定义镜像均在点击时核对完整逐项一致回执再请求；旧设置无前缀仍走原清单。导入成功仅通知前端重新读取宿主环境状态，不能直接当作 OCR 就绪。
- 表单和签名面板读写 pdf-lib 支持的字段，可放置文字、手绘或导入的图形签名，另存时可扁平化字段。`placementGeometry` 按 PDF.js 同一变换把旋转页面上的显示坐标映射到用户空间（0/90/180/270 与非零 CropBox 原点），图形签名不承担数字证书签署。

### 第一阶段目标：单文档阅读内核

2026-08-29 用户确认先交付一次只阅读一份 PDF 的可用版本。生产运行时不再同时挂载“Reader 单例 + 假 Tab + 多个高级 workspace”；唯一主链如下：

```text
Tauri file/menu/settings adapters
                │
                ▼
      OpenDocumentCoordinator
      （打开、取消、替换、错误归一化）
                │
                ▼
        DocumentSession（唯一）
  source / bytes / pdfjs document / generation
  page registry / navigation / dispose
        │                       │
        ▼                       ▼
 ReaderViewport              SearchSession
 canvas + TextLayer          text index + results
 rotated viewport            jump via navigation contract
        │                       │
        └───────────┬───────────┘
                    ▼
 ReadingShell → DocumentTitlebar / Toolbar / Read Nav / Reader / Search / Status
```

第一阶段只有一个文档会话。阅读器状态为 `idle / loading / ready / error`，密码输入是 `loading` 下的 `passwordChallenge`。关闭先使在途请求失效，清空文档和字节引用并返回 `idle`。下一次解析等待旧文档销毁完成。打开 B 失败进入可恢复错误态，A 的迟到结果不能再次接管阅读区。

ISS-CORE-20 接入批注和整理子集。ISS-DOC-02 复用上述会话支持同窗多标签与独立多窗口；OCR、图片导出和填写签名以文档工具侧栏开放，通用高级导出仍按任务卡冻结。

`DocumentTitlebar` 从当前文档读取文件名，关闭操作沿用当前会话的保护逻辑。文件夹按钮单独交给 `Toolbar`。整理对话框复用相同的标题组件，不创建第二份文件状态。macOS 使用系统覆盖式标题栏，隐藏重复的系统标题。窗口拖动能力仅提供给 Mac 主窗口的本地内容，标题区域声明拖动，关闭按钮排除在外。

生产 `App.tsx` 只挂载 `ReadingShell`；历史 `AppShell` 及高级 workspace 作为冻结代码资产保留，不参与生产状态机。`ReadingShell` 固定使用 `left / main / right` 三列：阅读导航展开为 272px，搜索结果展开为 240px，两者只挤压中央 Reader，不使用 overlay 或额外页面偏移；设置通过 Portal 覆盖应用，不占三列空间。

适宽时，`ReaderCanvas` 依据全卷最宽页和阅读区内容宽度计算实际倍率，回报当前文档的 `ReaderState.fitWidthZoom`。工具栏、状态栏和手动步进读取同一值。调整窗口或侧栏不会把临时倍率写进会话。显式缩放会退出适宽并保存用户选择。“适合页面”是单次命令，进入单页布局后才测量可见区域，按当前页旋转后的宽高拟合。见 DEC-209。

阅读设置中的默认倍率以 1 表示 100%，有效范围 0.25 到 4。`ReaderSection` 将空值和越界值留在输入框，只有有效倍率能进入会话。读取存量时单独恢复异常倍率，写入时保留原值供校验。设置与最近文件共用一份存储，输入草稿不能阻断后续的整份更新。

## 数据流

```text
打开 PDF
  ↓
浏览器 File / Tauri dialog / Finder 拖入 / 最近文件
  ↓
OpenDocumentCoordinator 创建 request generation，取消过期请求
  ↓
安全读取 bytes，生成 source identity
  ↓
统一 PDF.js factory：enableScripting=false + Worker/font/CSP 配置
  ↓
DocumentSession 进入 ready；逐页按需建立 viewport/text status registry
  ↓
保留全卷空间的虚拟化阅读区请求可见页和邻近页
  ↓
同一 rotated viewport 驱动 canvas + TextLayer + search rect
  ↓
用户滚动、跳页、缩放、旋转、选择复制或搜索
  ↓
navigation contract 同步当前页、缩略图、搜索跳转和阅读位置
  ↓
替换/关闭时取消 render/text/search/loading task，destroy PDF.js document 并清空 session
```

### 打开和释放文档

原生菜单选择、拖入和最近文件共用协调器的路径读取入口。协调器在每次异步返回后检查请求身份，取消时放弃尚未返回的读盘结果。原生 IPC 读取本身可能仍会完成。原生路径只在文档加载成功后写入最近文件，密码挑战期间保留待确认的路径。

浏览器 `File` 只调用一次 `arrayBuffer()`。传给 PDF.js Worker 的字节与会话缓存分离，以便重试密码和提供独立字节副本。PDF.js 初始化队列只持有完成信号。解析、读首页或探测文字层期间取消或失败，由加载服务销毁任务。成功后销毁责任转给阅读控制器。

### WKWebView 文字流兼容层

`pdfjs-dist 6` 的 `PDFPageProxy.getTextContent()` 内部使用 `for await` 消费 `ReadableStream`。macOS 15 WKWebView 支持 `ReadableStream#getReader()`，但未暴露 `Symbol.asyncIterator`，会在真机抛出 `undefined is not a function`，继而使逐页文字层保持 `unknown`、全文搜索为 0 命中。`pdfReaderService` 因此优先调用 `streamTextContent()`，通过 `reader.read()` 汇总 items/styles/lang；仅当 adapter 没有 stream API 时回退 `getTextContent()`。canvas、文字层、搜索和元数据探测共用该兼容入口，禁止各自直接消费流而再次分叉。

历史通用写入链路保留为冻结资产。当前受支持的输出类型仅经前述批注和整理入口传入写入线程。

### 原生菜单桥接

> 第一阶段原生菜单只暴露打开/替换、关闭、阅读导航、搜索、设置和窗口系统动作。下列批注、页面、表单、OCR、导出命令描述是历史能力清单；ISS-CORE-01 前必须隐藏或 fail-closed，不能因 handler 仍存在而宣称可用。

macOS 原生菜单由 `src-tauri/src/lib.rs` 使用 Tauri v2 `MenuBuilder` / `SubmenuBuilder` 创建。需要进入 PDF 业务工作流的自定义菜单项 id 与 `src/shared/app/commands.ts` 的 `AppCommandId` 保持一致；系统窗口动作留在 Rust 侧直接处理：

- `file-new-window`：Rust 菜单事件直接用 `WebviewWindowBuilder` 创建新的 FaroPDF 窗口，不进入前端 command catalog。
- `file-open` 经 `faropdf://command` 和 `nativeMenuBridge` 转给 `App.tsx`。Tauri 对话框返回选中的路径，协调器负责调用 `read_pdf_file_from_path`。
- `file-save-as`：前端复用当前 reader 缓存的源 PDF bytes，通过 `reader.saveUpdatedBytes` 保存 `*-copy.pdf` 新副本，不覆盖原始 PDF。
- `export-page-number` / `export-bates` / `export-header-footer` / 水印 / 压缩：Rust 只发 `{ id }` 事件，前端复用同一 command model 进入导出模式和 `ExportDeliveryPanel`。
- `export-annotation-summary`：工具启动器复用同一 command model 进入批注模式和 `AnnotationSidebar` 摘要视图，不进入导出面板。
- `forms-flatten`：Rust 只发 `{ id }` 事件，前端复用同一 command model 进入填写和签名模式并打开 `FormsPanel`，由面板承载字段读取和扁平化导出确认。
- `help-about`：Rust 发出 `faropdf://command`，前端打开设置浮层并定位到 `关于` section，不显示占位 feedback。
- `view-fullscreen` / `close-window`：由 Rust 直接调用窗口 API 处理，不进入前端业务状态。

该桥接避免在 Rust 菜单、右侧工具启动器和 AppShell 之间维护三套命令分支。

### 工具启动器与上下文工具条

前端业务命令统一由 `src/shared/app/commands.ts` 描述。第一阶段增加比 `availability` 更靠前的产品 surface allowlist：只允许文件打开/替换、阅读导航、缩放/旋转、搜索、侧栏与设置进入生产 Shell；其它命令即使历史上标为 `ready`，也统一视为 `FROZEN`，不渲染入口、不注册副作用。L2 Tab bar 隐藏，L3 不再为了保存完整功能地图固定展示五段高级工作流。

下列 mode/workspace 描述保留为第二阶段代码资产地图，不是 ISS-CORE-01 的可见界面合同：

进入任务模式后，`AppShell` 按 `activeMode` 渲染第二行上下文工具条或独立工作台：

- `read`：不渲染 L4，L5c 使用所有未被显式侧栏占用的空间。
- `annotate`：显示批注上下文工具条和批注 overlay。
- `edit`：由 `T 编辑` 进入；L5c 保持单页 ReaderCanvas，L4 为文本/图像/链接/隐藏。直接内容编辑未接通时工具显式禁用。
- `pages`：由独立“页面管理”入口进入；L5c 挂载 `PageOrganizerWorkspace`，不激活 `T 编辑`。
- `export`：显示导出上下文工具条，并挂右侧 `ExportDeliveryPanel`。
- `forms`：显示填写和签名上下文工具条，扁平化等低频动作进入 FormsPanel。
- `ocr`：独占主工作区，显示 OCR 工具条和 OCR 任务 / 质量报告工作台。

`src/components/layout/workspaceLayout.ts` 是 L5 列计算的单一入口。它只根据实际可见的左右栏生成 `main-only / left-main / main-right / left-main-right` 四种布局；AppShell DOM 固定按 L5a → L5c → L5b 排列，避免 RightPanel 抢占中央弹性列。该结果目前只达到 geometry-verified；证据等级、缺口和验收门禁位于 `docs/reference/reader-reference/`。

## 核心接口

### DocumentSessionState（第一阶段目标合同）

```ts
export type TextLayerStatus = 'unknown' | 'available' | 'partial' | 'missing' | 'poor';
export type DocumentSessionPhase =
  | 'idle'
  | 'loading'
  | 'password-required'
  | 'ready'
  | 'error'
  | 'closing';

export interface DocumentSourceIdentity {
  sourceId: string;
  path?: string;
  name: string;
  fingerprint?: string;
}

export interface DocumentSessionState {
  generation: number;
  phase: DocumentSessionPhase;
  source?: DocumentSourceIdentity;
  pageCount: number;
  currentPage: number;
  zoom: number;
  viewMode: 'continuous' | 'single' | 'double';
  rotation: 0 | 90 | 180 | 270;
  pageViewports: Record<number, PdfPageViewport>;
  pageTextLayerStatus: Record<number, TextLayerStatus>;
  textLayerStatus: TextLayerStatus;
  error?: AppError;
}
```

`AppSettings`、`RecentFileEntry`、OCR 配置和写入任务不得再嵌入文档会话。DocumentSession 只描述“一份正在阅读的 PDF”；应用偏好由 SettingsService 持有，最近文件由 OpenDocumentCoordinator 成功提交后写入，搜索状态由 SearchSession 持有。这个拆分是第一阶段重组的目标边界，而非要求一次性删除旧共享类型。

### PDF 打开安全基线（ISS-SEC-01 / DEC-205）

reader 模块的唯一 `getDocument` 出口是 `src/modules/reader/pdfDocumentFactory.ts` 的 `getDocumentSecurely`：`enableScripting=false` / `isEvalSupported=false` 由双层保证（调用方参数下发 + factory 在 spread 之后硬覆盖，caller 无法重新打开执行面）。reader 打开、缩略图、表单、搜索、OCR 抽取所有路径共用该 factory，生产代码不得另行 import pdfjs 的 `getDocument`。Tauri 侧以最小 CSP 兜底（`script-src 'self'`，例外项威胁模型见 DEC-205）。恶意 fixture 负断言门禁位于 `tests/e2e/pdf-script-security.test.ts`。

### PdfPageViewport

```ts
export interface PdfPageViewport {
  pageIndex: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  scale: number;
}
```

### PdfPageText

```ts
export interface PdfPageText {
  pageIndex: number;
  text: string;
  status: TextLayerStatus;
  itemCount: number;
  charCount: number;
}
```

搜索模块通过阅读服务按页获取 `PdfPageText`。非空查询从当前页开始，每批最多读取 8 页，末页后回到首页。一个文档内复用已索引文本和正在读取的页面，每个关键词只匹配一次已成功读取的页面。换词清除旧命中，停止或清空使旧请求失效，切换文档则丢弃整个搜索会话。搜索词、结果和索引只保留在前端内存中。

只有 `indexing` 状态自动续批。`pendingPageCount` 包括未读页与失败页，单凭计数不能决定是否继续。失败页不阻塞后续页面，本轮结束后提示结果可能不全，用户重试时仅重新读取失败页。全部页面读完后才给出扫描提示，混合卷同时展示命中和提示。

点击结果或选择上一个、下一个命中时，搜索会话创建一次定位请求。阅读器先按页码挂载目标页，等对应关键词的高亮矩形就绪后再滚动到原文。后续索引批次和虚拟页重新挂载不会重复执行同一请求。

### TextSearchState

```ts
export interface TextSearchState {
  query: string;
  status: 'idle' | 'indexing' | 'ready' | 'empty' | 'needs-ocr' | 'error';
  hits: Array<{
    id: string;
    pageIndex: number;
    pageNumber: number;
    matchIndex: number;
    snippet: string;
  }>;
  activeHitId?: string;
  navigationRequest?: { hitId: string };
  pendingPageCount: number;
  errorMessage?: string;
  textLayerStatus: TextLayerStatus;
  ocrHint: null | {
    visible: boolean;
    reason: 'missing-text-layer' | 'partial-text-layer' | 'poor-text-layer';
    message: string;
    actionLabel: string;
  };
}
```

### PdfAnnotation

```ts
export type PdfAnnotationType =
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'note'
  | 'textbox'
  | 'rectangle'
  | 'arrow'
  | 'ink'
  | 'stamp';

export interface PdfAnnotation {
  id: string;
  type: PdfAnnotationType;
  pageIndex: number;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  color: string;
  opacity?: number;
  content?: string;
  quote?: string;
  author?: { id?: string; displayName?: string };
  style?: { strokeWidth?: number; fontSize?: number; fontFamily?: string; fillColor?: string };
  line?: { start: { x: number; y: number }; end: { x: number; y: number } };
  ink?: { strokes: Array<Array<{ x: number; y: number }>> };
  stamp?: { label: string; name: 'reviewed' | 'important' | 'todo' | 'evidence' | 'custom' };
  createdAt: string;
  updatedAt: string;
}
```

### AnnotationSidecar

批注第一版采用可编辑 sidecar，不直接写回原始 PDF。当前 App 使用按文档 key 隔离的 `localStorage` adapter 持久化，并在存储不可用时回退到内存；未来桌面文件 adapter 可写入原 PDF 同目录的 `.faropdf/annotations/`：

- 有 PDF fingerprint 时使用 fingerprint 派生安全文件名。
- 无 fingerprint 时使用源路径哈希兜底，不把真实文件名写进 sidecar 文件名。
- sidecar 内容只保存 `fingerprint`、`pageCount`、schema version、时间戳和批注数组，不保存源 PDF 文件名。
- 形状样式使用 `PdfAnnotationStyle.strokeWidth / strokeStyle / fillColor` 与 annotation `opacity`；`AnnotationToolState.shapeStyle` 是右栏和 overlay 的单一真相源，sidecar 重开后可直接回显。
- AnnotationOverlay 以当前页 `.page-container` 相对 workspace 的真实 bbox 定位；事件坐标从 DOM 左上原点翻转为 PDF 左下用户空间，因此 overlay 与 pdf-lib writer 共用同一套几何值。
- Markdown / HTML 批注摘要使用 `PDF <fingerprint>` 或通用标签，不包含真实用户文件名。

```ts
export interface AnnotationSidecar {
  schemaVersion: 1;
  document: {
    fingerprint?: string;
    pageCount?: number;
  };
  annotations: PdfAnnotation[];
  createdAt: string;
  updatedAt: string;
}
```

### BookmarkSidecar

个人页面书签与 PDF 自带 outline 分开建模。`src/modules/bookmarks/` 负责添加、幂等去重、排序、删除和持久化；L5a 摘要栏、独立书签面板与 `view-add-bookmark` 命令共用同一 controller。第一版只保存 sidecar，不改写原始 PDF：

- 有 fingerprint 时按 fingerprint 派生文档身份，无 fingerprint 时用 path 兜底；localStorage key 始终只保留身份哈希。
- sidecar value 只保存 fingerprint、页数、书签页索引 / 标签和时间戳，不保存 PDF 路径或文件名。
- 同页重复添加返回既有书签，不产生重复记录；加载时剔除超出当前页数的旧记录。
- localStorage 不可用时回退进程内存；写入失败在 UI 显示错误，不伪装成功。

```ts
export interface BookmarkSidecar {
  schemaVersion: 1;
  document: {
    fingerprint?: string;
    pageCount: number;
  };
  bookmarks: Array<{
    id: string;
    pageIndex: number;
    label: string;
    createdAt: string;
    updatedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}
```

### PdfPageOperation

```ts
export type PdfPageOperationType =
  | 'rotate'
  | 'delete'
  | 'reorder'
  | 'insert'
  | 'extract'
  | 'merge'
  | 'crop'
  | 'split-scan'
  | 'number';

export interface PdfPageOperation {
  id: string;
  type: PdfPageOperationType;
  pageIndexes: number[];
  payload: Record<string, unknown>;
  createdAt: string;
}
```

### PdfPageOrganizerState

页面整理第一版在 `src/shared/pdf/pageOrganizer.ts` 记录可回退的页面工作台状态，不直接改写原始 PDF。`src/modules/pages/pageOrganizer.ts` 以纯函数方式更新状态，供后续 UI、导出服务和后台任务复用。

```ts
export interface PdfPageOrganizerPage {
  id: string;
  originalPageIndex: number;
  originalPageNumber: number;
  orderIndex: number;
  rotation: 0 | 90 | 180 | 270;
  deleted: boolean;
}

export interface PdfPageOrganizerState {
  id: string;
  document: {
    pageCount: number;
    sourcePath?: string;
    fingerprint?: string;
  };
  pages: PdfPageOrganizerPage[];
  actions: Array<{
    id: string;
    type: 'rotate' | 'delete' | 'reorder' | 'restore';
    pageIds: string[];
    pageIndexes: number[];
    payload: Record<string, unknown>;
    createdAt: string;
  }>;
  undoStack: Array<{
    pages: PdfPageOrganizerPage[];
    actions: PdfPageOrganizerState['actions'];
    updatedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}
```

当前导出入口生成 `PdfPageOperationsExportOperation`、`PdfExportFileRequest`，页面管理工作台也可直接复用 operation 进行 bytes 另存：

- 默认输出路径为 `*-organized.pdf`。
- 输出路径必须不同于原始 PDF，`../` 等等价路径会被归一化后拒绝。
- `execute` 模式通过 `pdfOperationEngine` 真实改写页面顺序、旋转和删除；`plan-only` 仅作为显式兼容模式保留。

### PdfExportJob

`PdfExportJob` 记录队列型任务状态；实际导出执行使用 `PdfExportRequest` / `PdfExportResult`，确保目标是 bytes 结果或不同于原始文件的新输出路径。

```ts
export type PdfExportJobType =
  | 'flatten-annotations'
  | 'flatten-form'
  | 'watermark'
  | 'page-number'
  | 'bates-number'
  | 'compress'
  | 'page-operations';

export type PdfExportJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface PdfExportJob {
  id: string;
  type: PdfExportJobType;
  inputPath: string;
  outputPath?: string;
  status: PdfExportJobStatus;
  payload: Record<string, unknown>;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}
```

### PdfExportRequest

```ts
export type PdfExportDestination =
  | { type: 'bytes' }
  | { type: 'file'; outputPath: string };

export type PdfExportOperation =
  | { id: string; type: 'flatten-annotations'; sidecar: AnnotationSidecar; strategy?: 'plan-only' | 'draw' }
  | { id: string; type: 'flatten-form' }
  | { id: string; type: 'page-operations'; operations: PdfPageOperation[]; mode?: 'plan-only' | 'execute' }
  | { id: string; type: 'watermark'; pageIndexes?: number[]; watermark: TextOrImageWatermark }
  | { id: string; type: 'page-number'; pageIndexes?: number[]; format?: string; startNumber?: number }
  | { id: string; type: 'bates-number'; pageIndexes?: number[]; prefix?: string; suffix?: string; startNumber: number; digits?: number }
  | { id: string; type: 'compress'; pageIndexes?: number[]; preset: 'screen' | 'ebook' | 'print' | 'court-upload' | 'court-5mb' | 'court-10mb' | 'court-20mb' | 'court-50mb'; mode?: 'plan-only' | 'apply' };

export interface PdfExportRequest {
  id: string;
  source: {
    bytes: Uint8Array;
    path?: string;
    fingerprint?: string;
  };
  destination: PdfExportDestination;
  operations: PdfExportOperation[];
  requestedAt: string;
}

export interface PdfExportResult {
  id: string;
  bytes: Uint8Array;
  destination: PdfExportDestination;
  summary: PdfExportSummary;
  completedAt: string;
}
```

导出引擎第一版边界：

- `pdfOperationEngine` 不写文件，只返回新 PDF bytes；`pdfExportService` 在路径型导出时拒绝 `outputPath === inputPath`。
- `flatten-form` 使用 pdf-lib `form.flatten()`，可生成不可编辑表单提交版 bytes；UI 入口归属填写和签名面板，不进入导出二级工具条。
- Forms controller 首次从 `reader.getFileBytes()` 建立内存工作副本；字段填写、勾选、签名和扁平化依次消费上一操作的 bytes。每一步可下载新副本，但不会把下载动作误当成 reader 原始 bytes 已更新，也不会覆盖源 PDF。
- `flatten-annotations` 支持 `plan-only` 摘要模式和 `draw` 真实绘制模式；批注侧栏的 `扁平化导出` 走 `draw`，默认保存 `*-annotations-flattened.pdf` 新副本，不覆盖原始 PDF。
- 批注 draw writer 覆盖 12 类批注；矩形/椭圆支持填充和虚线，直线/单向箭头/双向箭头共享线型和线宽，铅笔复用同一 stroke style。creator/producer/annotation-count 元数据必须在 `save()` 前写入。
- `page-operations` 支持 `execute` 真实改写页面顺序、旋转和删除；裁剪、插入和合并仍待后续导出深化接入。
- `watermark`、`page-number`、`bates-number` 使用 pdf-lib 写入新 PDF bytes；CJK 文本通过 Source Han Sans 字体路径嵌入。页眉页脚复用两个 text watermark operation，页眉映射到 `top-left` / `top-center` / `top-right`，页脚映射到 `bottom-left` / `bottom-center` / `bottom-right`，应用范围通过 `PdfWatermarkOperation.pageIndexes` 支持全部页面 / 奇数页 / 偶数页。
- 导出模式 UI 通过 `ExportDeliveryPanel` 复用 `reader.getFileBytes()` 和 `reader.saveUpdatedBytes()` 调用 `watermark` / `page-number` / `bates-number` / `compress` operation，默认下载 `*-text-watermarked.pdf` / `*-image-watermarked.pdf` / `*-header-footer.pdf` / `*-page-numbered.pdf` / `*-bates.pdf` / `*-compressed.pdf`，不覆盖原始 PDF。
- `compress mode=apply` 调用 `compressionService` 生成压缩后 PDF，并把返回 bytes 重新加载为后续导出工作副本；当前支持对象流保存、JPEG DCTDecode 图像重编码和目标体积检查，DPI 降采样仍留给后续后台 bridge。

### OcrJob

```ts
export type OcrBackend = 'local-ocrmypdf' | 'legal-skills' | 'paddleocr' | 'mineru';
export type OcrJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type OcrOutputStrategy = 'new-layered-pdf' | 'text-sidecar' | 'quality-check-only';

export interface OcrQualityCheckRequest {
  enabled: boolean;
  samplePages: number[];
  keywords: string[];
  minTextPageRatio?: number;
  maxFileSizeRatio?: number;
}

export interface OcrJobProgress {
  stage:
    | 'queued'
    | 'validating'
    | 'dispatching-provider'
    | 'running-provider'
    | 'writing-output'
    | 'quality-check'
    | 'completed'
    | 'failed';
  completedPages: number;
  totalPages: number;
  message?: string;
}

export interface OcrJob {
  id: string;
  inputPath: string;
  pageRange?: string;
  backend: OcrBackend;
  providerId?: string;
  status: OcrJobStatus;
  outputStrategy?: OcrOutputStrategy;
  outputPath?: string;
  progress: OcrJobProgress;
  qualityCheck?: OcrQualityCheckRequest;
  quality?: {
    searchedKeywords: string[];
    matchedKeywords: string[];
    textPages: number;
    emptyTextPages: number;
    fileSizeRatio?: number;
    elapsedMs?: number;
  };
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}
```

OCR 质量检查第一版单独提供纯逻辑报告模型：

```ts
export interface OcrQualityReport {
  totalPages: number;
  searchablePages: number;
  searchablePageRatio: number;
  keywordTotal: number;
  keywordHitRate: number | null;
  cer: number | null;
  fileSizeRatio: number | null;
  elapsedMs: number | null;
  checks: OcrQualityCheckResult[];
  problemPages: OcrQualityProblemPage[];
  passed: boolean;
  summary: OcrQualitySummary;
}
```

`OcrQualityReport` 的输入来自 OCR 后页面文本、关键词、输入/输出文件体积、耗时和可选参考文本。当前不直接解析真实 PDF，也不执行 OCR provider；后续真实 OCR 任务完成后把提取出的页面文本和统计数据传入 `ocrQualityCheckService`。

### ScanPreprocessJob

```ts
export type ScanPreprocessJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type ScanPreprocessOutputMode = 'preprocess-only';

export interface ScanPreprocessOptions {
  enhanceScans: boolean;
  detectOrientation: boolean;
  deskew: boolean;
  splitPages: boolean;
  cropPages: boolean;
  trimBlankEdges: boolean;
  outputMode: ScanPreprocessOutputMode;
  dpi: number;
  jpegQuality: number;
  skewThresholdDegrees: number;
  rotationConfidence: number;
  maxDeskewDegrees: number;
  blankEdgeMarginPx: number;
  blankEdgeThreshold: number;
  parallelJobs: number;
  chunkPages: number;
  preserveOriginalPageSize: boolean;
}

export interface ScanPreprocessJob {
  id: string;
  inputPath: string;
  outputPath: string;
  pageRange?: string;
  status: ScanPreprocessJobStatus;
  options: ScanPreprocessOptions;
  progress: {
    stage: 'queued' | 'validating' | 'preprocessing' | 'writing-output' | 'completed' | 'failed';
    completedPages: number;
    totalPages: number;
    message?: string;
  };
  summary?: {
    totalPages: number;
    processedPages: number;
    rotatedPages: number;
    deskewedPages: number;
    splitPages: number;
    croppedPages: number;
    blankEdgesClearedPages: number;
    elapsedMs: number;
    outputPath: string;
    preprocessOnly: boolean;
  };
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}
```

### AppSettings 与 OcrProviderConfig

```ts
export type OcrProviderType = 'local-ocrmypdf' | 'legal-skills' | 'paddleocr' | 'mineru';

export interface OcrProviderConfig {
  id: string;
  type: OcrProviderType;
  displayName: string;
  endpoint?: string;
  apiKeyRef?: string;
  enabled: boolean;
  requiresNetworkConsent: boolean;
}

export interface AppSettings {
  defaultSaveDirectory?: string;
  defaultZoom: number;
  defaultViewMode: 'continuous' | 'single' | 'double';
  defaultZoomMode: 'fit-width' | 'fit-page' | 'custom';
  defaultSavePolicy: 'always-export-copy' | 'ask-each-time' | 'allow-overwrite-with-confirmation';
  themePreference: 'light' | 'dark';
  recentFiles: Array<{ path: string; name: string; lastOpenedAt: string }>;
  defaultOcrProviderId?: string;
  ocrProviders: OcrProviderConfig[];
  requireNetworkOcrConfirmation: boolean;
}
```

## 已落地目录边界

Foundation Gate 已落地以下边界，后续 worker 默认只修改自己任务声明的模块目录：

| 目录 | 职责 |
| --- | --- |
| `src/components/layout/` | 基础阅读器 Shell、主工具栏、按需左侧工具区、上下文工具条、阅读区、页面管理工作台和状态栏 |
| `src/styles/` | 全局布局与设计 token |
| `src/shared/pdf/` | PDF 文档、页面视口、批注、页面整理、页面操作和导出任务契约 |
| `src/shared/ocr/` | OCR provider、OCR job 和质量摘要契约 |
| `src/shared/security/` | 联网 OCR 隐私提示、consent decision、脱敏路径摘要、API key 引用脱敏和审计记录契约 |
| `src/shared/preprocess/` | 扫描预处理参数、job、进度、统计、默认值和校验 |
| `src/shared/settings/` | AppSettings、默认设置和密钥遮罩 |
| `src/shared/foundation/` | 多 worktree worker 的模块边界声明 |
| `src/modules/*/README.md` | reader、search、annotation、pages、export、preprocess、ocr、forms、settings 的模块职责 |
| `tests/fixtures/` | 可提交测试夹具规则，不放真实法律材料 |

## 已落地服务

### Reader

`src/modules/reader/` 已建立 PDF.js 阅读底座：

- `pdfReaderService`：懒加载 `pdfjs-dist`，配置独立 PDF.js worker，读取 PDF 页数、指纹、首页尺寸和文字层初始状态。
- `renderPageToCanvas`：接收可选 `AbortSignal`，在页面重新渲染、模式切换或卸载时取消 PDF.js render task，避免同一 canvas 并发渲染。
- `readerState`：维护打开状态、页码、缩放、视图模式、文字层状态和错误信息。
- `virtualization`：按当前页、总页数、视图模式和 overscan 计算应渲染页范围。
- `useReaderController`：连接文件输入、PDF 加载和阅读状态。

当前 UI 已能使用 PDF.js canvas 渲染第一页及邻近页，但 2026-08-29 行为审计推翻了“连续阅读和页级几何已接入”的旧结论：

- `virtualization` 只裁出 currentPage 邻近数组，没有为未挂载页保留累计滚动空间；高缩放时固定 50% IntersectionObserver 阈值不可达，currentPage 与 renderRange 会卡住。
- `ReaderState.pageViewports` 实际只保存首页 viewport，ReaderCanvas 把首页宽高用于全卷；混合横竖页和非 A4 页面没有逐页几何真值。
- 阅读旋转由 section CSS transform 完成，PDF.js canvas/TextLayer/search 仍以未旋转 viewport 工作，四层几何不一致。
- `textLayerStatus` 在打开时只探测第一页，却作为全卷 TextLayer 开关；混合扫描/文字 PDF 会误判。

修复目标不是继续给现有分支打补丁，而是按 ISS-RDR-01～03 建立“全卷空间模型 → 逐页 viewport registry → 逐页文字层状态”的单向依赖。只有 production Playwright 能滚到末页、旋转 bbox 和混合 fixture 通过后，才能恢复“基础阅读已完成”表述。

### Settings

`src/shared/settings/` 与 `src/modules/settings/` 已建立设置和 OCR provider 配置底座：

- `createDefaultAppSettings`：提供默认保存策略、默认缩放、默认视图、浅色外观偏好、最近文件数组、本地 OCR provider、PaddleOCR 和 MinerU provider。
- `validateAppSettings`：校验缩放范围、外观偏好、默认 OCR provider、联网 provider endpoint、apiKeyRef 和联网确认策略。
- `sanitizeAppSettingsForStorage` / `exportSafeAppSettings`：保存和展示前对 API Key 引用脱敏。
- `createSettingsService`：通过 Tauri command 读取、校验和写入设置。
- `SettingsPanel`：默认 OCR 意图与内部 `enabled` 执行门分离；明确选择卡片即时持久化，未配置联网服务可保存默认但保持禁用。保存选中服务配置才根据合法 endpoint 与宿主支持的凭据引用开放执行；未选端点、引用保留，旧禁用值不在归一化中自行激活。真实凭据仅在调度边界解析且上传仍需确认。
- `ReaderOcrPanel`：首次选择保存意图，保留手选及恢复的运行任务；本机状态请求前后核对已落盘模型/解释器配置与回执的明确路径，未知或不一致时禁止启动。联网确认绑定当前文档、服务配置和目标路径，变化后需重新确认。

生产 `App.tsx` 通过 `createSettingsService(createRuntimeSettingsBackend())` 启动读回并串行保存；宿主使用 `read_app_settings` / `write_app_settings`，浏览器使用 localStorage。界面会话设定即时生效，写入失败仍保留当前会话值；关键 OCR 就绪回执另核持久读回，不能仅依赖乐观界面值。

### Scan Preprocess

`src/shared/preprocess/` 与 `src/modules/preprocess/` 已建立扫描预处理第一版 job bridge：

- `createDefaultScanPreprocessOptions`：从作者自有的 PDF 预处理实现吸收保守默认值，默认 preprocess-only、300 DPI、JPEG 90、旋转置信度 0.5、倾斜阈值 0.3 度、最大微倾斜 5 度、串行处理、不分块、不默认裁剪。
- `validateScanPreprocessRequest`：校验 PDF 输入输出、页码范围、DPI、JPEG 质量、旋转置信度、倾斜阈值、并行数、分块页数和清边参数；错误信息不包含完整本地路径。
- `suggestScanPreprocessOutputPath`：默认生成 `*-preprocessed.pdf`，不覆盖原始 PDF。
- `createScanPreprocessService`：准备请求、调用 `start_scan_preprocess_job`，并脱敏 bridge 错误。
- `src-tauri/src/lib.rs`：提供 `start_scan_preprocess_job` command stub，返回 queued job、0 页进度和安全输出路径；真实 OpenCV/PyMuPDF/Python bridge 后续接入。

### Pages

`src/shared/pdf/pageOrganizer.ts` 与 `src/modules/pages/` 已建立页面整理状态底座：

- `createPageOrganizerState`：按 PDF 页数创建页面项，记录原始页码、当前顺序、旋转角和删除状态。
- `rotateOrganizerPages` / `deleteOrganizerPages` / `reorderOrganizerPages` / `restoreOrganizerPages`：以稳定 page id 更新页面状态，并为每次高风险操作压入撤销栈。
- `undoPageOrganizer`：恢复上一个页面整理快照，确保旋转、删除和重排都可回退。
- `createPageOrganizerExportOperation`：生成可供前端 bytes 另存复用的 `page-operations execute` operation。
- `createPageOrganizerExportRequest`：生成路径型页面整理导出请求，默认 `*-organized.pdf` 新输出路径，并拒绝等价覆盖原始 PDF 的路径。

页面管理工作台已接入状态机：上移 / 下移重排、旋转、删除和撤销会更新页面网格，另存时调用 `pdfOperationEngine` 输出新 PDF bytes。插入/合并/裁剪、A4 标准化和页级 manifest 后续接入。

### 证据图片 A4 编排（imagePack）

`src/shared/pdf/imagePack.ts` 与 `src/modules/pages/imagePack/imagePackPlanner.ts` 已建立证据图片 A4 编排第一版 plan-only 底座（ISS-018）：

- 共享契约：`ImagePackInputItem`（`image` / `pdf-page` 两种 source，含 `width` / `height` / `sourcePath` / `sourcePageIndex` / `label`）、`ImagePackLayoutOptions`（`itemsPerPage` / `orientation` / `margin` / `sort`）、`ImagePackPlan`（含 `pages` / `cells` / `summary` / `warnings`），以及 A4 尺寸常量 `A4_PORTRAIT_SIZE_PT` / `A4_LANDSCAPE_SIZE_PT`。
- `createImagePackPlan`：纯函数规划器，校验条目、归一化选项、按 `sort` 排序、解析 `itemsPerPage=auto`、生成单元格布局、建议 `*-evidence-pack.pdf` 输出路径并拒绝与输入 `sourcePath` 等价的输出。
- `suggestImagePackOutputPath`：根据第一个输入 `sourcePath` 生成 `*-evidence-pack.pdf`，无路径时回退 `evidence-pack.pdf`。
- 边界：当前是 plan-only，不读取真实图片或 PDF、不渲染像素、不向 `pdfOperationEngine` 提交 operation、不引入新依赖；不修改 `package.json` / 锁文件 / `src-tauri/` / `src/App.tsx` / `src/styles/`。

## 模块规划

| 模块 | 职责 |
| --- | --- |
| `fileService` | 打开、另存、导出 PDF 和 sidecar |
| `pdfDocumentService` | PDF.js 文档加载、页数、目录、页面尺寸 |
| `pdfRenderScheduler` | 页面虚拟化、渲染队列、取消不可见页渲染 |
| `pdfTextService` | 文本层检测、按需全文索引、搜索命中 |
| `annotationService` | sidecar 批注模型、编辑、导出摘要 |
| `bookmarkService` | 按文档隔离的个人页面书签 sidecar、添加 / 删除 / 跳页与刷新恢复 |
| `pdfExportService` | 路径型导出安全校验、仅新建写入、批注/页面操作计划和表单导出 |
| `pdfOperationEngine` | 抽象 PDF 写入能力，第一版用 pdf-lib 起步复制 PDF、扁平化表单、写入水印/页码/Bates 并生成导出计划，预留更强引擎替换空间 |
| `formService` | AcroForm 字段读取、填写、签名图片写入、表单扁平化和批量表单操作 |
| `pageOrganizerService` | 页面整理状态、旋转、删除、重排、恢复、撤销和 plan-only 导出请求 |
| `scanPreprocessService` | 扫描件清洁、90 度方向检测、微倾斜校正、裁边和预处理输出 |
| `compressionService` | PDF 图像资源重编码、法院上传压缩档位、目标体积检查和压缩统计；由 `compress mode=apply` 在导出引擎内调用 |
| `ocrBridgeService` | 调用本地或云端 OCR 后端，管理任务状态 |
| `ocrPrivacyConsentGuard` | 校验联网 OCR 本次 consent，生成脱敏隐私审计记录 |
| `ocrQualityCheckService` | OCR 可检索页比例、关键词命中、体积比、耗时、CER、阈值结果和问题页报告 |
| `documentOrganizerService` | 页级检查索引、文书边界 manifest、规范命名和 A4 标准化 |
| `imagePackService` | 图片或 PDF 页面按 A4 多图编排为证据 PDF |
| `settingsService` | 最近文件、默认缩放、阅读布局、默认保存策略、OCR provider 设置 |

## 性能策略

- 首屏只加载应用 shell、文件服务和阅读容器。
- PDF.js worker、缩略图、全文搜索、批注列表、页面整理和 OCR bridge 按需加载。
- 阅读区只保留可见页和邻近页 canvas；远离视口的页面释放 canvas。
- 缩略图低分辨率渲染，并按滚动位置懒加载。
- 全文索引按页分批建立，优先索引当前页附近。
- OCR、合并、压缩、水印和导出等后台任务不得阻塞主线程和阅读滚动。

## 保存策略

- 原始 PDF 默认不可变。
- 批注默认保存到 sidecar，导出时再写入新 PDF。
- 个人页面书签默认保存到独立 sidecar，不写入原 PDF，也不与 PDF outline 混用。
- 页面整理、OCR、压缩、扁平化表单默认输出新 PDF。
- 水印、Bates 编号、页码和批注扁平化默认输出新 PDF。
- 覆盖原文件必须由用户显式选择并二次确认。

扫描预处理仅对请求选择的有效页码执行实际页面改写，保留全卷页数；报告分别记录总页数和处理页数。输出通过同目录临时 PDF 重开及页数校验后无覆盖发布（DEC-213）。

## OCR bridge

OCR 不直接内置到前端。前端 `src/modules/ocr/service/bridge.ts` 通过 `createTauriOcrBridgeBackend()` 调 `invoke("start_ocr_job", { request })`；后端 `src-tauri/src/ocr_dispatch.rs` 真实 spawn `ocrmypdf` 子进程（`OcrDispatchBackend::LocalOcrMyPdf`）并按 provider 分发到 PaddleOCR / MinerU HTTPS endpoint（DEC-095 / 修订自 DEC-050 之前的 bridge/stub 描述）。已落地边界：

- `src/shared/ocr/` 定义 `OcrRequest`、页码范围、`new-layered-pdf` 输出策略、任务进度和质量抽查入口；`text-sidecar`、`quality-check-only` 仅作为后续策略类型，第一版校验会拒绝执行。
- `src/shared/security/` 定义联网 OCR notice、consent decision、脱敏路径摘要和 `OcrPrivacyAuditRecord`；提示可展示 provider、页码范围、输出路径、是否联网、不会覆盖原 PDF 和 API key 引用，audit/consent 不保留完整本地 PDF 路径或真实密钥。notice 带一次性 nonce、签发时间和有效期，consent 绑定输入文件指纹、输出路径指纹、provider、页码范围、输出策略和 API key 引用。
- `src/modules/ocr/privacy/consentGuard.ts` 负责校验云端 OCR 的本次 notice/consent 是否与当前输入文件、provider、页码范围、输出路径、输出策略和有效期匹配；本地 provider 不要求联网 consent，旧布尔 consent 标记不能绕过 guard。
- `src/modules/ocr/service/bridge.ts` 负责准备请求、校验输入/输出 PDF、拒绝覆盖原始 PDF、查找 provider，并通过 adapter 边界区分本地命令和云端 API；`createTauriOcrBridgeBackend` 调 `invoke("start_ocr_job")`。
- `src/modules/ocr/quality/qualityCheckService.ts` 负责把 OCR 后页面文本和统计数据转换为质量报告，覆盖可检索页比例、关键词命中率、文件体积比、耗时和可选 CER；输入为空或页数无效时直接拒绝，避免把空结果误判为通过。
- 联网 OCR 当前发送整份输入 PDF，指定页码请求必须在前端与 Rust IPC 双层拒绝；先导出选页为独立 PDF 后，方可按整份文件重新授权（DEC-219）。本地 OCR 仍支持页码范围。
- Adapter 覆盖 `local-ocrmypdf`、`legal-skills`、`paddleocr`、`mineru`；云端 provider 必须有用户本次明确 consent、安全 apiKeyRef 和 HTTPS endpoint，本机调试仅允许 `localhost`、真实 127.0.0.0/8 IPv4 和 `::1` loopback HTTP；真实密钥串、远端明文 HTTP、伪装成 `127.*` 的域名和非法 endpoint 不会调用 Tauri command。bridge 请求会携带脱敏 `privacyAuditRecord`。
- 端到端覆盖：`tests/e2e/ocr-e2e.test.ts`（前端 fixture + 真实 ocrmypdf + 真实 pdftotext + 真实质量报告）+ `src-tauri/src/lib.rs` `mod ocr_bridge_tests`（Rust 集成测试 + 真实 OCR + 任务队列持久化）。缺工具时静默跳过。
- 历史（不再适用）：`docs/ARCHITECTURE.md` 之前表述 "当前第一版只建立 bridge/stub，不执行真实 OCR"，与代码实情不符（ISS-007 E2E 联调 worker 已在 0.1.0-alpha.10 落实真实接入，DEC-050 / PR #27）。DEC-095 修订此处。
- `src-tauri/src/lib.rs` 提供真实 `start_ocr_job` command，Rust 侧重复校验 provider、页码范围、输出策略、默认 `*-ocr.pdf` 新输出路径和云端 OCR 的 `privacyAuditRecord.consentStatus=granted`，随后分发本地进程或云端 provider 并维护任务队列。
- 错误信息不包含完整敏感 PDF 路径，带逗号或中文标点的 PDF 路径也会在展示前脱敏；API Key 只使用引用或脱敏占位，不写入日志或错误报告。

外部 OCR provider 的 endpoint、模型参数和密钥引用由设置页管理。API Key 不写入公开仓库，不在 UI 中完整展示，不在日志或错误报告中输出。

OCR 派发统一将产物写入目标目录的临时 PDF，验证可解析且具有页面后才无覆盖发布；已有目标和并发同名写入都拒绝覆盖（DEC-218）。失败不形成可误用的结果文件。

OCR 取消轮询本地工具进程状态并终止运行；队列状态锁同时保护临时产物的最终发布，迟到结果不能覆盖取消终态。联网取消仅终止本地请求，已上传数据不可撤回，远端处理状态未知（DEC-220）。

任务输出必须记录：

- 使用的后端。
- 输入文件摘要和页码范围。
- 输出文件路径；审计记录只保留脱敏路径摘要和指纹。
- 错误原因或回退路径。
- OCR 后搜索质量检查结果，包括阈值结果和问题页原因。

本地 `ocrmypdf`、双层 PDF 输出、`pdftotext` 提取和质量报告已由真实 E2E 覆盖；PaddleOCR/MinerU 仍需在用户明确 consent 和有效 provider 配置下逐环境验收。

## PDF 算法来源

FaroPDF 可复用本机 `legal-skills` 中成熟 PDF 脚本的算法，但不直接把 Agent skill 工作流当作产品实现。具体算法素材、候选议题和任务归属以 `docs/TASKS.md` 为唯一来源。

当前吸收范围：

- 作者自有的 PDF 预处理实现：扫描预处理、纠偏、压缩、OCR provider、OCR 质量检查。
- `pdf-organizer`：文字层检测、页级检查、文书边界 manifest、A4 标准化。
- `img2pdf`：证据图片和 PDF 页面 A4 多图编排。

### 复用脚本与归属

下表列出每个来源提供的关键脚本、可复用能力和当前归属的 ISS。脚本不直接进产品，只作为 Tauri 后台 bridge、sidecar 或未来算法移植来源；UI 只调用统一 job model。

| 来源 | 重点脚本 | 可复用能力 | 当前归属 |
| --- | --- | --- | --- |
| 作者自有实现 | `pdf-preprocess-core.py`、`pdf_preprocess_skew.py`、`pdf-preprocess-ocr.py` | 扫描清洁、90 度方向检测、微倾斜校正、裁边、分块/并行预处理 | ISS-016 |
| 作者自有实现 | `pdf-compress.py` | PyMuPDF 图像资源重编码、降采样、保留文字层/批注/书签的压缩统计 | ISS-013 |
| 作者自有 MIT 实现（已内置） | `scripts/ocr/faropdf_ocr/{skew,deskew,textlayer,rapid,models,runner}.py` | 倾斜检测与内容流纠偏、透明文字层排版、RapidOCR 引擎与模型清单 | ISS-UX-15 |
| 作者自有实现 | `pdf-ocr-quality-check.py` | 可检索页比例、关键词命中率、体积比、耗时、可选 CER | ISS-017 |
| `pdf-organizer` | `pdf_organizer.py` | 文字层检测、页级检查、文书边界信号、manifest、A4 标准化、拆分/合并/命名 | ISS-006、ISS-019 |
| `img2pdf` | `img_to_pdf.py` | 图片或 PDF 页面按 A4 1/2/3/4 张每页编排 | ISS-018 |

产品化原则：

- 纯算法能力优先拆入 FaroPDF 模块，例如压缩、A4 编排、页码/Bates、水印、文字层检测、页级 manifest。
- 重依赖能力走后台 bridge，例如 OpenCV 预处理、`ocrmypdf`、PaddleOCR API、MinerU API。
- UI 层只调用统一 job model，不直接解析脚本 stdout。
- 外部 API 和密钥由设置页管理；联网 OCR 必须主动确认。
- 所有处理默认输出新 PDF，不覆盖原始材料。

## 参考阅读器视觉对齐架构现状

现行证据、状态矩阵和完成门禁位于 `docs/reference/reader-reference/`。被忽略的 `research/reader-reference/` 与本节旧版本仅是历史材料，不能直接驱动实现。

### 证据层

- `captures/raw/` 保存原始采集；其中存在误标和失败画面。
- `manifest.json` 记录 observed state、可信度和禁止推论。
- `golden/` 当前没有 accepted 图片。
- G01–G05 已建立固定 `1280×832` window-only crop、人工 bbox 与 reference a/b 稳定性 diff；accepted-golden、FaroPDF 对参考图的图像回归和完整状态覆盖仍未建立。

### UI 运行时

| 模块 | 代码资产事实 | 第一阶段处置 |
| --- | --- | --- |
| Shell | L2/L3/L4 与多个 workflow 已存在 | `ADAPT`：隐藏 Tab/L4/高级 workflow，重组为单文档 Toolbar + Read Sidebar/Search + Status |
| Read | PDF.js 第一页 canvas/文字层可在 Chromium 产物渲染 | `REPLACE/ADAPT`：连续空间与旋转几何替换；安全加载、渲染取消等可证服务保留；见 ISS-RDR-01～03 |
| Sidebar | 缩略图、大纲、书签及多个 panel 已存在 | `ADAPT`：第一阶段只接缩略图/大纲/可选书签；annotations/OCR 等标记与 panel 冻结 |
| Edit / Page management | 独立 mode、页面操作和部分 bytes 引擎存在 | `FROZEN`：不进入第一阶段 Shell；以后按用户反馈重新做 round-trip 验收 |
| RightPanel | summary、OCR、shape、签名、图章、搜索等状态混合 | `ADAPT/FROZEN`：第一阶段只允许 SearchSession，其他 surface 不挂载 |
| Search | 内存索引、结果列表和高亮模块存在 | `ADAPT`：接逐页文字状态和统一 navigation contract，补跨 item/取消/未渲染页跳转 |
| Annotation / Forms / Export / OCR | sidecar、writer、bridge 与部分真实 bytes 输出存在 | `FROZEN`：不进入第一阶段；存在模块不等于可用，恢复时逐项分类和真机验证 |
| Validation | typecheck/test/build、第一页渲染/文字选择/搜索/DPR 的 Chromium 门禁存在 | `REPLACE/EXPAND`：增加末页、旋转、混合页、A→B 替换、关闭释放及 WKWebView dogfood |

逐组件等级与 placeholder 以 `docs/reference/reader-reference/implementation-map.md` 为准。

### 不变量与待量测项

- 当前代码不变量：L5a → L5c → L5b，中央列始终是弹性列。
- 第一阶段目标不变量：生产 App 只有一个 DocumentSession；Tab/edit/pages/annotate/forms/export/OCR 不挂载。
- 页面管理网格必须响应式且使用真实缩略图；当前 1280px measured 状态为五卡同排，未量测断点不得解释为全局固定五列。
- 已量测：`1280×832` 参考窗口、L2/L3/L4 高度、outline/search/shape 栏宽与页面卡片近似尺寸；待 M1 复核或补量测：accepted-golden crop 一致性、页面卡片断点、其他面板、字体、颜色、图标和动画。
- 架构变更必须先写资产分类和失败证据；下一步顺序由 `docs/TASKS.md` 的 2026-08-29 单文档活跃区定义，ISS-NEW-M 只作历史来源。

## 文档健康监控（doc-curator）

FaroPDF 的项目级文档（`docs/TASKS.md` / `docs/DECISIONS.md` / `docs/ROADMAP.md` / `docs/DESIGN.md` / `docs/ARCHITECTURE.md` / `CHANGELOG.md` / `README.md` / `AGENTS.md`）在多 ISS 并行推进时容易膨胀：进度日志堆叠、归档条目散落、ISS 与 DEC 编号跳号、活跃任务与已完成任务边界模糊。`doc-curator` 是部署在 `.claude/skills/doc-curator/` 的项目级文档瘦身 subagent。

### 角色

- **体检**：定期扫描上述文件，输出 JSON 行 + markdown 报告；覆盖硬性（hard）、自适应（adaptive）、软提示（soft）三档。
- **维护**：发现 `docs/TASKS.md` 进度日志 > 5 条、ISS 归档条目未升序、DEC 编号跳号、各文件行数超过基线 × 1.5 等情况，自动 trim / 补指针 / 提 maintenance PR。
- **隔离**：不修改 `src/` / `src-tauri/` / `tests/`；不写 `CHANGELOG.md`（由 `release-workflow` 维护）；不直接 push 到 main。

### 触发流程

```text
Agent 流程（git-workflow）
  ↓
gh pr create / gh pr merge 成功
  ↓
Agent 主动调起 doc-curator subagent
  ↓
scan.sh → JSON 行 + markdown 报告
  ↓
解析报告：
  ├─ 全部 ok → 结束
  ├─ soft 提示 → 写入 PR 描述跟进项，不动作
  └─ hard / adaptive 告警 →
       ├─ 工作区干净 → maintenance-pr.sh
       │     ├─ 创建 chore/doc-curator-<date> 分支
       │     ├─ 机械 trim / 补指针
       │     ├─ 推 + gh pr create（标签 automated,docs,maintenance）
       │     └─ 结束
       └─ 工作区不干净 → 仅报告，让用户处理
```

触发时机（详见 `.claude/skills/git-workflow/SKILL.md` v1.3.0「## 4. PR 工作流」末尾两个小节）：

- `gh pr create` 成功后：调起 subagent 关注「本次变更带来的影响」。
- `gh pr merge` 成功后：调起 subagent 关注「main 整体健康度」。

### 阈值与基线

- **硬性规则**（不缩）：进度日志 ≤ 5、ISS 归档条目升序、DEC 编号连续、归档指针必须指向 `DECISIONS.md`。
- **自适应规则**：`docs/TASKS.md` 活跃任务数、`docs/TASKS.md` / `docs/DECISIONS.md` / `docs/ROADMAP.md` / `docs/DESIGN.md` / `docs/ARCHITECTURE.md` / `AGENTS.md` 的总行数；阈值 = 首跑基线 × 1.5。
- **软提示**：`CHANGELOG.md` 最近 release entry 是否存在、`README.md`「当前状态」段是否同步。
- 首跑由 `first-baseline.sh` 测量各文件大小并写入 `state.json`；后续 scan 自动按新基线判定。

### 与其他 Skill 的关系

| Skill | 关系 |
| --- | --- |
| `git-workflow` v1.3.0 | 在 `gh pr create` / `gh pr merge` 成功后由 Agent 主动调起 doc-curator；不依赖 hooks。 |
| `release-workflow` | `CHANGELOG.md` 由该 Skill 维护；doc-curator 对 CHANGELOG 只做软提示。 |
| `cross-agent-coordination` / `multi-agent-orchestration` | maintenance PR 的归属和状态由这些 Skill 协调。 |
| `git-batch-commit` | maintenance PR 的 commit 标题和拆分粒度遵循该 Skill 的 `chore` 规则。 |

### 退出码

| 退出码 | 含义 | 调用方处理 |
| --- | --- | --- |
| 0 | 全部 ok | 不动作 |
| 1 | hard 失败 | 必须提 maintenance PR |
| 2 | adaptive 警告 | 建议提 maintenance PR |
| 3 | soft 提示 | 可忽略 |

### 配置文件

- 监控文件清单与阈值：`.claude/skills/doc-curator/config/faropdf.yaml`。
- 基线与历史：`.claude/skills/doc-curator/state.json`。
- 修改阈值：编辑 `config/faropdf.yaml`，下次 scan 自动生效。
- 重置基线：删除 `state.json` 的 `baselines` 字段后跑 `first-baseline.sh`。
