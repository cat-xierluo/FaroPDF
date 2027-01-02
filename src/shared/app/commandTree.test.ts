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
 *   UPDATE_COMMANDS_DOC=1 pnpm exec vitest run --config config/vitest.config.ts src/shared/app/commandTree.test.ts
 */
const DOC = resolve("docs/COMMANDS.md");
const SYSTEM_MENU_IDS = ["file-new-window", "close-window", "view-fullscreen"] as const;

/** 快捷键以 `useReadingShortcuts` 与原生菜单实际绑定为准；这里只登记能核实的映射。 */
const SHORTCUTS: Partial<Record<string, string>> = {
  "file-new-window": "⌘N",
  "file-open": "⌘O",
  "close-window": "⌘W",
  "go-first-page": "Home",
  "go-last-page": "End",
};

const LAYER_LABEL = { primary: "一级", secondary: "二级", tertiary: "三级" } as const;
const ENTRY_LABEL = { toolbar: "顶部工具栏", titlebar: "标签页标题栏", statusbar: "状态栏", "context-toolbar": "上下文工具条", "more-menu": "更多菜单", "native-menu": "原生菜单", panel: "右侧面板" } as const;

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
  { id: "mode-annotate", label: "批注", hint: "真实批注工具及属性" },
  { id: "mode-edit", label: "编辑", hint: "尚未接通，明确禁用" },
  { id: "mode-export", label: "导出", hint: "定位已有页面图片导出面板；其他快捷子项暂禁用" },
  { id: "mode-forms", label: "填写和签名", hint: "定位已有填写签名面板；保存、放置及其他子项沿原面板" },
  { id: "mode-ocr", label: "扫描和文本识别", hint: "定位识别与裁边设置；未接通增强/方向独立入口禁用" },
];

function row(cells: string[]) { return `| ${cells.join(" | ")} |`; }
function commandRow(command: AppCommandDefinition) {
  return row([
    `\`${command.id}\``, command.controlLabel ?? command.label, LAYER_LABEL[command.layer],
    command.entryPoints.map((entry) => ENTRY_LABEL[entry]).join("、"),
    command.enableLabel ?? (command.requiresDocument ? "需要已打开文档" : "始终可用"),
    command.shortcut ?? SHORTCUTS[command.id] ?? "—",
    command.availability === "planned" ? "计划中（fail-closed）" : "已接线",
  ]);
}

function renderCommandTree() {
  const nativeMenu = ACTIVE_NATIVE_MENU_COMMAND_IDS.map((id) => getCommandById(id)!);
  const toolbar = APP_COMMANDS.filter((command) => (command.entryPoints.includes("toolbar") || command.entryPoints.includes("titlebar") || command.entryPoints.includes("statusbar")) && command.availability !== "planned");
  const launcher = getToolLauncherSections();
  const planned = APP_COMMANDS.filter((command) => command.availability === "planned");
  const lines: string[] = [
    "# 命令树",
    "",
    "> 由 `src/shared/app/commandTree.test.ts` 从命令目录生成，不要手改。",
    "> 重新生成：`UPDATE_COMMANDS_DOC=1 pnpm exec vitest run --config config/vitest.config.ts src/shared/app/commandTree.test.ts`。",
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
    "## 2. 顶部工具栏、标签页标题栏与状态栏",
    "",
    row(["命令 id", "名称", "层级", "入口", "启用条件", "快捷键", "状态"]),
    row(["---", "---", "---", "---", "---", "---", "---"]),
    ...toolbar.map(commandRow),
    "",
    "### 2.1 文档一级工作模式",
    "",
    row(["工作流 id", "名称", "说明"]),
    row(["---", "---", "---"]),
    ...WORKFLOW_LAUNCHER.map((item) => row([`\`${item.id}\``, item.label, item.hint])),
    "",
    "一级模式只在已打开文档时出现，实际工作流互斥，未保存或正在执行的工作阻止切换；上下文工具只在对应模式激活时出现。",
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
    "## 5. 计划中命令（fail-closed，不提供可执行入口）",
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
    expect(rendered).not.toContain("未进命令目录");
  });

  test("快捷键映射只指向已接线的真实命令或已注册的系统菜单项", () => {
    const rust = readFileSync("src-tauri/src/lib.rs", "utf8");
    const shortcuts = {...SHORTCUTS, ...Object.fromEntries(APP_COMMANDS.filter(c => c.shortcut).map(c => [c.id, c.shortcut]))};
    for (const [id, shortcut] of Object.entries(shortcuts)) {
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
