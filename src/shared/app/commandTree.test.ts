import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  ACTIVE_NATIVE_MENU_COMMAND_IDS,
  APP_COMMANDS,
  getCommandById,
  getToolLauncherSections,
  type AppCommandDefinition,
} from "./commands";
import { kinds, type ReviewTool } from "../../modules/annotation/reviewModel";

/**
 * ISS-UX-12 命令树对照表：由命令目录生成 `docs/COMMANDS.md`，测试锁定内容，
 * 改动命令层级/入口/启用条件时必须同步 regenerate，避免文档与实现漂移。
 *
 *   UPDATE_COMMANDS_DOC=1 pnpm exec vitest run src/shared/app/commandTree.test.ts
 */
const DOC = resolve("docs/COMMANDS.md");
const SYSTEM_MENU_IDS = ["file-new-window", "close-window", "view-fullscreen"] as const;

/** 快捷键以 `useReadingShortcuts` 与原生菜单实际绑定为准；这里只登记能核实的映射。 */
const SHORTCUTS: Partial<Record<string, string>> = {
  "file-new-window": "⌘N",
  "file-new-workspace": "⌘T",
  "file-open": "⌘O",
  "close-window": "⌘W",
  "go-first-page": "Home",
  "go-last-page": "End",
  "view-zoom-in": "⌘+",
  "view-zoom-out": "⌘−",
  "view-actual-size": "⌘0",
  "view-fit-page": "⌘9",
  "go-back": "Alt+←",
};

/** 工具栏里直接接线、尚未进入命令目录的控件；键为 aria-label，与 Toolbar.tsx 一致。 */
const TOOLBAR_CONTROLS: ReadonlyArray<{ label: string; shortcut: string; enable: string }> = [
  { label: "缩略图与大纲", shortcut: "—", enable: "需要已打开文档" },
  { label: "添加或移除当前页书签", shortcut: "⌘D", enable: "需要已打开文档" },
  { label: "返回上一处", shortcut: "Alt+←", enable: "需要已打开文档且有历史" },
  { label: "前进到下一处", shortcut: "Alt+→", enable: "需要已打开文档且有前进历史" },
  { label: "上一页", shortcut: "↑ / ←", enable: "需要已打开文档且不在首页" },
  { label: "页码", shortcut: "⌘L", enable: "需要已打开文档" },
  { label: "下一页", shortcut: "↓ / →", enable: "需要已打开文档且不在末页" },
  { label: "缩放预设", shortcut: "—", enable: "需要已打开文档" },
  { label: "缩小", shortcut: "⌘−", enable: "需要已打开文档且未到下限" },
  { label: "放大", shortcut: "⌘+", enable: "需要已打开文档且未到上限" },
  { label: "适合整页", shortcut: "⌘9", enable: "需要已打开文档" },
  { label: "视图模式", shortcut: "—", enable: "需要已打开文档" },
  { label: "逆时针旋转", shortcut: "—", enable: "需要已打开文档" },
  { label: "顺时针旋转", shortcut: "—", enable: "需要已打开文档" },
  { label: "更多文档工具", shortcut: "—", enable: "需要已打开文档" },
  { label: "新建标签页", shortcut: "⌘T", enable: "始终可用" },
  { label: "关闭当前 PDF", shortcut: "⌘W", enable: "需要已打开文档" },
];

const LAYER_LABEL = { primary: "一级", secondary: "二级", tertiary: "三级" } as const;
const ENTRY_LABEL = { toolbar: "顶部工具栏", "context-toolbar": "上下文工具条", "more-menu": "更多菜单", "native-menu": "原生菜单", panel: "右侧面板" } as const;

const CONTEXT_TOOLS: ReadonlyArray<{ id: string; label: string; properties: string }> = [
  { id: "pointer", label: "选择与移动", properties: "—" },
  { id: "highlight", label: kinds.highlight, properties: "颜色" },
  { id: "underline", label: kinds.underline, properties: "颜色" },
  { id: "strikeout", label: kinds.strikeout, properties: "颜色" },
  { id: "ink", label: kinds.ink, properties: "颜色、线宽、不透明度" },
  { id: "eraser", label: "橡皮擦", properties: "—" },
  { id: "textbox", label: kinds.textbox, properties: "字号、颜色" },
  { id: "rectangle", label: "形状（矩形/椭圆/直线/箭头/双向箭头）", properties: "边框、填充、线宽、线型、不透明度" },
  { id: "note", label: kinds.note, properties: "颜色、内容" },
  { id: "stamp", label: kinds.stamp, properties: "图章内容、颜色" },
];

const WORKFLOW_LAUNCHER = [
  { id: "ocr", label: "扫描与 OCR", hint: "识别文字 · 清理扫描件" },
  { id: "images", label: "导出为图片", hint: "PNG / JPEG" },
  { id: "forms", label: "填写与签名", hint: "表单 · 签名" },
];

function row(cells: string[]) { return `| ${cells.join(" | ")} |`; }
function commandRow(command: AppCommandDefinition) {
  return row([
    `\`${command.id}\``, command.label, LAYER_LABEL[command.layer],
    command.entryPoints.map((entry) => ENTRY_LABEL[entry]).join("、"),
    command.requiresDocument ? "需要已打开文档" : "始终可用",
    SHORTCUTS[command.id] ?? "—",
    command.availability === "planned" ? "计划中（fail-closed）" : "已接线",
  ]);
}

function renderCommandTree() {
  const nativeMenu = ACTIVE_NATIVE_MENU_COMMAND_IDS.map((id) => getCommandById(id)!);
  const toolbar = APP_COMMANDS.filter((command) => command.entryPoints.includes("toolbar") && command.availability !== "planned");
  const launcher = getToolLauncherSections();
  const planned = APP_COMMANDS.filter((command) => command.availability === "planned");
  const lines: string[] = [
    "# 命令树",
    "",
    "> 由 `src/shared/app/commandTree.test.ts` 从命令目录生成，不要手改。",
    "> 重新生成：`UPDATE_COMMANDS_DOC=1 pnpm exec vitest run src/shared/app/commandTree.test.ts`。",
    "",
    "层级固定为「菜单栏 → 顶部工具栏 → 上下文工具条 → 右侧属性栏」。同一命令只在一个层级出现，",
    "二级入口只在对应模式激活时出现；菜单、工具栏与快捷键的命名和启用条件以本表为准。",
    "",
    "## 1. 原生菜单栏",
    "",
    row(["命令 id", "名称", "层级", "入口", "启用条件", "快捷键", "状态"]),
    row(["---", "---", "---", "---", "---", "---", "---"]),
    ...nativeMenu.map(commandRow),
    ...SYSTEM_MENU_IDS.map((id) => row([`\`${id}\``, "系统角色", "—", "原生菜单", "始终可用", SHORTCUTS[id] ?? "—", "由 OS 处理"])),
    "",
    "原生菜单项的可用状态由 `set_native_menu_availability` 随文档与浏览历史同步：",
    "`go-first-page` / `go-last-page` 需要已打开文档，`go-history-N` 还需要至少 N 条历史。",
    "",
    "## 2. 顶部工具栏",
    "",
    row(["命令 id", "名称", "层级", "入口", "启用条件", "快捷键", "状态"]),
    row(["---", "---", "---", "---", "---", "---", "---"]),
    ...toolbar.map(commandRow),
    "",
    "### 2.1 直接接线控件（未进命令目录）",
    "",
    "这些控件在 `Toolbar.tsx` / `DocumentTitlebar.tsx` 直接绑定行为，尚无 `AppCommandId`。",
    "把它们纳入命令目录是后续切片；在此之前本表如实列出，避免命令树漏项。",
    "",
    row(["控件（aria-label）", "快捷键", "启用条件"]),
    row(["---", "---", "---"]),
    ...TOOLBAR_CONTROLS.map((control) => row([control.label, control.shortcut, control.enable])),
    "",
    "### 2.2 文档工具弹出菜单（工具按钮）",
    "",
    row(["工作流 id", "名称", "说明"]),
    row(["---", "---", "---"]),
    ...WORKFLOW_LAUNCHER.map((item) => row([`\`${item.id}\``, item.label, item.hint])),
    "",
    "弹出菜单只在已打开文档时出现；运行中的工作流会禁用其他工作流与批注入口。",
    "",
    "## 3. 批注上下文工具条",
    "",
    "工具条只保留工具本身，属性在右侧属性栏展开；切回选择工具时属性栏收起。",
    "",
    row(["工具 id", "名称", "右侧属性"]),
    row(["---", "---", "---"]),
    ...CONTEXT_TOOLS.map((tool) => row([`\`${tool.id}\``, tool.label, tool.properties])),
    "",
    "## 4. 更多菜单分组（历史功能地图）",
    "",
    row(["分组", "命令 id 列表"]),
    row(["---", "---"]),
    ...launcher.map((section) => row([section.label, section.commands.map((command) => `\`${command.id}\``).join("、")])),
    "",
    "## 5. 计划中命令（fail-closed，不在生产入口出现）",
    "",
    ...planned.map((command) => `- \`${command.id}\` ${command.label}：${command.description ?? "无描述"}`),
    "",
  ];
  return lines.join("\n");
}

describe("ISS-UX-12 命令树对照表", () => {
  test("docs/COMMANDS.md 与命令目录一致", () => {
    const rendered = renderCommandTree();
    if (process.env.UPDATE_COMMANDS_DOC === "1") {
      writeFileSync(DOC, rendered, "utf8");
    }
    expect(readFileSync(DOC, "utf8")).toBe(rendered);
  });

  test("快捷键映射只指向已接线的真实命令或已注册的系统菜单项", () => {
    const rust = readFileSync("src-tauri/src/lib.rs", "utf8");
    for (const [id, shortcut] of Object.entries(SHORTCUTS)) {
      const command = getCommandById(id as AppCommandDefinition["id"]);
      if (command) {
        expect(command.availability, `${id} is planned`).not.toBe("planned");
        continue;
      }
      // Rust-only menu items must be registered in the native menu builder.
      expect((SYSTEM_MENU_IDS as readonly string[]).includes(id), `shortcut ${shortcut} → ${id}`).toBe(true);
      expect(rust, `${id} registered in Rust`).toContain(`"${id}"`);
    }
  });

  test("上下文工具条覆盖全部批注工具且无重复", () => {
    const ids = CONTEXT_TOOLS.map((tool) => tool.id);
    expect(new Set(ids).size).toBe(ids.length);
    const shapeIds = ["rectangle", "ellipse", "line", "arrow", "double-arrow"];
    const expected: ReviewTool[] = ["pointer", "eraser", ...Object.keys(kinds).filter((id) => !shapeIds.includes(id)) as ReviewTool[], "rectangle"];
    expect(ids.sort()).toEqual(expected.sort());
    const shapeRow = CONTEXT_TOOLS.find((tool) => tool.id === "rectangle")!;
    for (const shape of shapeIds) expect(shapeRow.label).toContain(kinds[shape as keyof typeof kinds]);
  });
});
