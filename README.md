<p align="center">
  <img src="docs/icon-128.png" alt="FaroPDF" width="128" height="128">
</p>

# FaroPDF

一款采用蓝色点阵界面的独立 PDF 阅读器。可以在同一窗口浏览缩略图、查找全文、做本机书签，再沿阅读历史回到原来的段落。点阵纹理只出现在文档外，明暗切换保留 PDF 原来的纸面和颜色。

`Faro` 取灯塔、指引之意。阅读时可以标出原文、写批注，按页回看摘录，再把需要的页面整理成一份新 PDF。

## 官方网站

- 官网：[https://cat-xierluo.github.io/faropdf/](https://cat-xierluo.github.io/faropdf/)
- 源码：[https://github.com/cat-xierluo/FaroPDF](https://github.com/cat-xierluo/FaroPDF)

## 当前状态

此处说明当前源码的功能。已发布安装包与源码候选可能有差异。历史版本与签名信息以 [GitHub Releases](https://github.com/cat-xierluo/FaroPDF/releases) 为准。当前为本机试用候选，尚未单独发版，沿用[现行许可](LICENSE)。

### 开始阅读

欢迎页的翻页图形跟随“选择文件”按钮的鼠标悬停与键盘焦点。系统开启“减少动态效果”时图形保持静止。

1. 拖入或一次选择多份 PDF。第一行是文档标签，点「＋」、阅读栏的文件夹或按 ⌘O 可继续打开。点击标签切换，左右拖动排序，点叉号关闭。最后一个标签关闭后回到欢迎页。需要口令的文件可单独重试。取消读取或密码输入只关闭该标签，其余文件继续保留。
   每份文件各自保留阅读位置、缩放、检索、批注及本次打开期间的撤销历史。桌面端再次打开相同路径时回到已有标签。同名文件用数字区分。整理页面时先返回阅读，再切换文件。
2. 新文档默认在连续或单页模式下完整显示首页。在工具栏编辑页码并按回车跳转，也可使用缩略图、大纲、页内链接和本机书签。支持双页、适合宽度、手动缩放和旋转。
3. 在工具栏搜索当前文档。结果按页分组，可以按回车定位，按 Esc 收起结果，再通过返回和前进回读。没有文字层的扫描页会给出提示，本版不识别扫描文字。
4. 在「设置」中更改主题、页码显示、默认倍率、阅读模式或关闭位置恢复。桌面端经原生路径打开的文件会进入最近列表。首页显示最近四份，其余可从常规设置打开或移除。

| 操作 | macOS 快捷键 |
| --- | --- |
| 在新标签页打开文件、关闭当前标签页 | ⌘O 或 ⌘T、⌘W |
| 上一个、下一个标签页 | ⇧⌘[、⇧⌘]，也可用 ⇧Ctrl Tab、Ctrl Tab |
| 输入页码 | ⌘L |
| 查找、下一处、上一处 | ⌘F、⌘G、⇧⌘G |
| 返回、前进 | ⌥←、⌥→ |
| 添加或移除当前页书签 | ⌘D |
| 放大、缩小、实际大小、适合整页 | ⌘+、⌘−、⌘0、⌘9 |
| 首页、末页 | Home、End |
| 高亮选文、显示批注工具 | ⇧⌘H、⇧⌘A |
| 保存正在编辑的批注、另存副本 | ⌘Enter、⌘S |
| 打开页面整理、预览选中页 | ⇧⌘P、空格 |

在其他平台可用 Ctrl 代替 ⌘，Alt 代替 ⌥。快捷键详见「设置 → 快捷键」。

### 批注与整理

1. **选文**　拖选文字后直接点颜色可高亮，也可以划线或加批注。连续标记时先点「批注」选笔。扫描页可在纸面拖出高亮区域。文本框的文字显示在纸上，便笺只占一个图标。
2. **复核**　点阅读栏的「汇总」，按页查看原文和本机批注。输入关键词，或按类型和颜色筛选。点一条跳到原页，点返回回到之前的位置。原文件已有的常见批注只读。
3. **交接**　「导出汇总」只导出当前筛选结果，支持 PDF 和 Markdown。「另存批注副本」把本机标记写成 PDF 批注。「印入页面」只固定本机标记，原有 PDF 批注保留。交接便笺或备注全文时请附上汇总。
4. **整理**　点「整理」进入缩略图网格。拖动排序，⌘ 点击多选，⇧ 点击连选，双击预览。可旋转、复制、删除、插入空白页或另一份 PDF。「提取」按当前顺序输出选中页，「另存为新 PDF」输出整份整理稿。整理稿只保留在本次阅读中。

### 文档与隐私

- 阅读、旋转、加书签和移除最近记录均不修改原 PDF。只解析同一 PDF 内的页面跳转，外部网址、脚本和附件不作为阅读按钮开放。
- 最近列表在本机记录文件路径。可识别文档的书签与阅读会话另行保留。恢复阅读时优先采用上次的页码、视图和倍率，连续及单页阅读还记录页内相对坐标。清除最近列表不会删除文件，也不会清掉书签和阅读位置。
- 网页调试模式下，浏览器选取的文件通常没有可重开的系统路径。限制本地存储会影响重启后的恢复与书签保留。
- 阅读位置和本机批注按文件内容与来源区分。另一个路径下的副本可独立标记。移动或改名后可能找不到原草稿，请先另存带批注的 PDF。旧版共用的批注保留作初始值。网页模式无法获取目录，同名且内容相同的副本在重开时按可用顺序区分。清空最近记录不会清除批注。若出现存储受限或冲突提示，关闭前请另存副本。
- 桌面端另存使用新文件名，已有文件会被拒绝。网页调试模式由浏览器发起下载。签名或加密文档可在阅读时做本机标记和导出汇总，不写回 PDF。含交互表单的输入不能整理输出。整理会重建可解析的目录和页内跳转，不迁移文档级附件和元数据。
- 当前支持同窗多标签。拖出到新窗口、正文编辑、OCR 和表单签署尚未开放。

## 技术栈

- 桌面应用使用 Tauri v2、Rust、React 19、TypeScript 和 Vite。
- PDF.js 使用锁定的 `pdfjs-dist` 6.2.108，负责渲染、文字层和文档结构。标准字体和预定义字符映射表从本地按需读取。写出副本时按需使用 pdf-lib、fontkit 和本地思源黑体。
- 当前前端构建在 `dist/THIRD-PARTY-FRONTEND.md` 生成依赖声明。字体与原生依赖还需单独核对，见[第三方材料说明](THIRD_PARTY_NOTICES.md)。

## 作者

**杨卫薪律师** —— 专注于技术类纠纷领域，包括知识产权、数据与 AI 相关争议，同时长期关注 AI 技术在法律实务、知识管理和专业写作中的应用。

FaroPDF 是我在文档处理和 AI 协作实践中沉淀出来的独立 PDF 阅读器：面向知识工作者，重点解决日常 PDF 文档的快读、批注、OCR、页面整理与签署交付。

- GitHub: [cat-xierluo](https://github.com/cat-xierluo)
- 微信：`ywxlaw`

<p>
  <img src="src/assets/wechat-qrcode.png" alt="微信二维码" width="160" height="160">
</p>

## 开发环境与验证

使用 Node.js 22、pnpm 10、Rust stable 和平台所需的 [Tauri 构建环境](https://v2.tauri.app/start/prerequisites/)。macOS 需要 Xcode 或相应的命令行工具。Tauri CLI 随项目安装。

```bash
pnpm install --frozen-lockfile
pnpm dev                   # 只调试前端
# 或运行 pnpm tauri dev 启动桌面应用
```

首次验证需要准备 Chromium。先构建生产前端，保证真实页面测试读取同一份产物。

```bash
pnpm exec playwright install chromium
pnpm run typecheck
pnpm run lint --max-warnings=0
pnpm run build
FAROPDF_CHAR_PROBES=1 pnpm test
pnpm run verify:reader-e2e
pnpm run verify:prod-render
pnpm run verify:continuous-scroll
pnpm run verify:frozen-surface
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

前端交互测试使用合成 PDF。Chromium 的浏览器验证覆盖真实 Worker、画布像素、文字层、面板和缩放。系统 WebView 仍需单独验证。OCR 工具等外部依赖未安装时，相关测试可能跳过。

## 本机构建

应用图标已随源码提供。需要重新生成时，在 macOS 安装 librsvg 的 `rsvg-convert` 后运行 `pnpm run icons:build`。图形和不同尺寸的细节定义在 `scripts/matrix-icons.mjs`。

macOS 本机试用可使用仓内脚本。它只打包 .app，不生成更新包，不需要发布签名密钥。为避免重新使用旧前端，使用全新的 Cargo 构建目录，或仅在独立开发副本中刷新本项目缓存。

```bash
node scripts/build-dogfood-app.mjs --dry-run
node scripts/build-dogfood-app.mjs
```

默认输出目录为 `src-tauri/target/release/bundle/macos/`。正式发布和自动更新需要另外准备签名与发行配置。本机测试包没有 Apple 公证，请先确认包的来源。

## 贡献与文档

欢迎通过 Issue 或 Pull Request 反馈，复现时请使用脱敏或合成 PDF。完整仓库中的 `AGENTS.md` 说明协作规范，`docs/ARCHITECTURE.md` 和 `docs/DESIGN.md` 说明当前架构与界面约束。独立源码包只包含构建、测试和使用所需材料，省略内部工作记录。

## 许可

> **本项目为「源码可见（Source-Available）」项目，非 OSI 开源协议。**

- **个人非商业使用免费**：个人用于学习、研究、自用项目和私人实验，无需授权。
- **组织生产环境或任何商业用途需另行获取商业授权**：包括企业/机构内部部署、付费咨询或交付、面向客户或受监管的业务流程、托管服务 / SaaS / OEM 集成、再分发等。
- 商业授权请联系微信：`ywxlaw`。

完整协议见 [`LICENSE`](LICENSE)。
