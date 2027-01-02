# 命令树

> 由 `src/shared/app/commandTree.test.ts` 从命令目录生成，不要手改。
> 重新生成：`UPDATE_COMMANDS_DOC=1 pnpm exec vitest run --config config/vitest.config.ts src/shared/app/commandTree.test.ts`。

层级固定为「菜单栏 → 顶部工具栏 → 上下文工具条 → 右侧属性栏」。同一命令只在一个层级出现，
二级入口只在对应模式激活时出现；菜单、工具栏与快捷键的命名和启用条件以本表为准。

## 1. 原生菜单栏

| 命令 id | 名称 | 层级 | 入口 | 启用条件 | 快捷键 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `file-new-workspace` | 新建标签页 / 空白工作区 | 一级 | 原生菜单、顶部工具栏、标签页标题栏 | 需要标签页接口且非忙碌 | ⌘T | 已接线 |
| `file-open` | 打开 | 一级 | 顶部工具栏、原生菜单 | 始终可用 | ⌘O | 已接线 |
| `go-first-page` | 首页 | 三级 | 原生菜单 | 需要已打开文档 | Home | 已接线 |
| `go-last-page` | 末页 | 三级 | 原生菜单 | 需要已打开文档 | End | 已接线 |
| `go-history-1` | 最近 1 | 三级 | 原生菜单 | 需要已打开文档 | — | 已接线 |
| `go-history-2` | 最近 2 | 三级 | 原生菜单 | 需要已打开文档 | — | 已接线 |
| `go-history-3` | 最近 3 | 三级 | 原生菜单 | 需要已打开文档 | — | 已接线 |
| `go-history-4` | 最近 4 | 三级 | 原生菜单 | 需要已打开文档 | — | 已接线 |
| `go-history-5` | 最近 5 | 三级 | 原生菜单 | 需要已打开文档 | — | 已接线 |
| `help-about` | 关于 FaroPDF | 三级 | 原生菜单 | 始终可用 | — | 已接线 |
| `file-new-window` | 系统角色 | — | 原生菜单 | 始终可用 | ⌘N | 由 OS 处理 |
| `close-window` | 系统角色 | — | 原生菜单 | 始终可用 | ⌘W | 由 OS 处理 |
| `view-fullscreen` | 系统角色 | — | 原生菜单 | 始终可用 | — | 由 OS 处理 |

原生菜单项的可用状态由 `set_native_menu_availability` 随文档与浏览历史同步：
`go-first-page` / `go-last-page` 需要已打开文档，`go-history-N` 还需要至少 N 条历史。

## 2. 顶部工具栏、标签页标题栏与状态栏

| 命令 id | 名称 | 层级 | 入口 | 启用条件 | 快捷键 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `go-forward` | 前进到下一处 | 一级 | 顶部工具栏 | 需要已打开文档且有前进历史 | Alt+→ | 已接线 |
| `go-page-number` | 页码 | 一级 | 状态栏 | 需要已打开文档 | ⌘L | 已接线 |
| `view-zoom-preset` | 缩放预设 | 一级 | 顶部工具栏 | 需要已打开文档 | — | 已接线 |
| `view-mode-select` | 视图模式 | 一级 | 顶部工具栏 | 需要已打开文档 | — | 已接线 |
| `view-rotate-counterclockwise` | 逆时针旋转 | 一级 | 顶部工具栏 | 需要已打开文档 | — | 已接线 |
| `view-rotate-clockwise` | 顺时针旋转 | 一级 | 顶部工具栏 | 需要已打开文档 | — | 已接线 |
| `file-close-tab` | 关闭当前 PDF | 一级 | 标签页标题栏 | 需要可关闭标签页且非忙碌（含空白或加载中标签） | ⌘W | 已接线 |
| `file-new-workspace` | 新建标签页 / 空白工作区 | 一级 | 原生菜单、顶部工具栏、标签页标题栏 | 需要标签页接口且非忙碌 | ⌘T | 已接线 |
| `file-open` | 打开 | 一级 | 顶部工具栏、原生菜单 | 始终可用 | ⌘O | 已接线 |
| `view-summary` | 综合侧栏 | 一级 | 顶部工具栏 | 需要已打开文档 | — | 已接线 |
| `view-pages` | 页面整理 | 一级 | 顶部工具栏 | 需要已打开文档且可整理 | — | 已接线 |
| `view-settings` | 视图设置 | 一级 | 顶部工具栏、原生菜单 | 始终可用 | — | 已接线 |
| `view-zoom-in` | 放大 | 一级 | 顶部工具栏 | 需要已打开文档且未到上限 | ⌘+ | 已接线 |
| `view-zoom-out` | 缩小 | 一级 | 顶部工具栏 | 需要已打开文档且未到下限 | ⌘− | 已接线 |
| `view-actual-size` | 实际大小 | 一级 | 顶部工具栏 | 需要已打开文档 | ⌘0 | 已接线 |
| `view-fit-page` | 适合整页 | 一级 | 顶部工具栏 | 需要已打开文档 | ⌘9 | 已接线 |
| `view-add-bookmark` | 添加或移除当前页书签 | 一级 | 顶部工具栏 | 需要已打开文档且可使用本机书签 | ⌘D | 已接线 |
| `go-previous-page` | 上一页 | 一级 | 状态栏 | 需要已打开文档且不在首页 | ↑ / ← | 已接线 |
| `go-next-page` | 下一页 | 一级 | 状态栏 | 需要已打开文档且不在末页 | ↓ / → | 已接线 |
| `go-back` | 返回上一处 | 一级 | 顶部工具栏 | 需要已打开文档且有返回历史 | Alt+← | 已接线 |
| `settings-open` | 设置 | 一级 | 顶部工具栏 | 始终可用 | — | 已接线 |
| `mode-annotate` | 批注 | 一级 | 顶部工具栏 | 需要已打开文档且当前操作允许 | — | 已接线 |
| `mode-export` | 导出 | 一级 | 顶部工具栏 | 需要已打开文档且当前操作允许 | — | 已接线 |
| `mode-forms` | 填写和签名 | 一级 | 顶部工具栏 | 需要已打开文档且当前操作允许 | — | 已接线 |
| `mode-ocr` | 扫描和文本识别 | 一级 | 顶部工具栏 | 需要已打开文档且当前操作允许 | — | 已接线 |

### 2.1 文档一级工作模式

| 工作流 id | 名称 | 说明 |
| --- | --- | --- |
| `mode-annotate` | 批注 | 真实批注工具及属性 |
| `mode-edit` | 编辑 | 尚未接通，明确禁用 |
| `mode-export` | 导出 | 定位已有页面图片导出面板；其他快捷子项暂禁用 |
| `mode-forms` | 填写和签名 | 定位已有填写签名面板；保存、放置及其他子项沿原面板 |
| `mode-ocr` | 扫描和文本识别 | 定位识别与裁边设置；未接通增强/方向独立入口禁用 |

一级模式只在已打开文档时出现，实际工作流互斥，未保存或正在执行的工作阻止切换；上下文工具只在对应模式激活时出现。

## 3. 批注上下文工具条

工具条只保留工具本身，属性在右侧属性栏展开；切回选择工具时属性栏收起。

| 工具 id | 名称 | 右侧属性 |
| --- | --- | --- |
| `pointer` | 选择与移动 | — |
| `highlight` | 高亮 | 颜色 |
| `underline` | 下划线 | 颜色 |
| `strikeout` | 删除线 | 颜色 |
| `ink` | 画笔 | 颜色、线宽、不透明度 |
| `eraser` | 橡皮擦 | — |
| `textbox` | 文本框 | 字号、颜色 |
| `rectangle` | 形状（矩形/椭圆/直线/箭头/双向箭头） | 边框、填充、线宽、线型、不透明度 |
| `note` | 便笺 | 颜色、内容 |
| `stamp` | 图章 | 图章内容、颜色 |

## 4. 更多菜单分组（历史功能地图）

| 分组 | 命令 id 列表 |
| --- | --- |
| 组织页面 | `view-pages` |
| 交付导出 | `mode-export`、`file-save-as`、`export-watermark-text`、`export-watermark-image`、`export-header-footer`、`export-page-number`、`export-bates`、`export-compress`、`export-set-password`、`export-remove-password`、`document-properties`、`auto-generate-toc` |
| 标注填写 | `mode-annotate`、`export-annotation-summary`、`annotations-flatten`、`redact-region`、`annotation-translate`、`annotation-tts`、`mode-forms`、`forms-flatten`、`forms-sign-handwrite` |
| 扫描 OCR | `mode-ocr` |

## 5. 计划中命令（fail-closed，不提供可执行入口）

- `view-zoom-tool` 缩放工具：v0.2 占位：复用实际大小命令，后续接入独立工具模式。
- `view-reload` 重新载入：v0.2 占位：从磁盘重新读取当前 PDF。
- `annotation-add-link` 链接：v0.2 占位：在选中文本区域添加超链接。
- `annotation-outline` 内容表：v0.2 占位：打开 PDF 内容表（outline / bookmarks）。
- `annotation-delete` 删除：v0.2 占位：删除当前选中的批注。
- `annotation-delete-all` 删除全部：v0.2 占位：删除当前 PDF 所有批注。
- `annotation-jump-to` 跳到批注：v0.2 占位：跳到当前选中的批注。
- `annotation-previous` 上一项：v0.2 占位：跳到上一个批注。
- `annotation-next` 下一项：v0.2 占位：跳到下一个批注。
- `annotation-collapse-all` 全部折叠：v0.2 占位：折叠 AnnotationSidebar 列表。
- `annotation-expand-all` 全部展开：v0.2 占位：展开 AnnotationSidebar 列表。
- `ocr-enhance-all` 增强所有扫描页：v0.2 占位：对当前 PDF 所有扫描页一次性跑增强 + OCR。
- `pdf-edit-content` 编辑：v0.2 占位：直接编辑 PDF 文字 / 图像内容。
- `pdf-add-image` 添加图像：v0.2 占位：在 PDF 当前页插入外部图像。
- `pdf-add-link` 添加链接：v0.2 占位：在 PDF 选中区域添加超链接。
- `pdf-add-text` 添加文字：v0.2 占位：在 PDF 当前页插入文本框。
- `pdf-redact` 隐藏：v0.2 占位：选中区域涂抹遮蔽（ISS-067 已有遮蔽 UI）。
- `view-toolbar-toggle` 工具栏：v0.2 占位：toggle L2/L3 工具条显示（ISS-NEW-A 5 段架构 + TitlebarTabs）。
- `view-sidebar-toggle` 左侧边栏：v0.2 占位：toggle 左侧 utilityPanel（bookmark / summary / view）。
- `mode-edit` 编辑：无描述
- `annotation-translate` 翻译：把选中文本翻译占位写入剪贴板（v0.2 占位，待接入翻译 API）。
