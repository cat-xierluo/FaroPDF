import type { SectionProps } from "./types";

interface ShortcutRow {
  keys: string;
  description: string;
  group: "阅读翻页" | "缩放与旋转" | "工具切换" | "批注" | "页面整理";
}

const SHORTCUT_ROWS: ReadonlyArray<ShortcutRow> = [
  { group: "阅读翻页", keys: "PageDown / Space / ↓ / →", description: "下一页（双页模式步进 2 页）" },
  { group: "阅读翻页", keys: "PageUp / ↑ / ←", description: "上一页（双页模式步进 2 页）" },
  { group: "阅读翻页", keys: "Home", description: "跳到第一页" },
  { group: "阅读翻页", keys: "End", description: "跳到最后一页" },
  { group: "缩放与旋转", keys: "工具栏 · 顺时针 / 逆时针", description: "旋转当前文档 90°" },
  { group: "阅读翻页", keys: "⌘ L", description: "输入页码，回车跳转" },
  { group: "阅读翻页", keys: "Alt + ← / →", description: "返回 / 前进" },
  { group: "缩放与旋转", keys: "⌘ + / ⌘ −", description: "放大 / 缩小" },
  { group: "缩放与旋转", keys: "⌘ 0 / ⌘ 9", description: "实际大小 / 适合整页" },
  { group: "工具切换", keys: "⌘ O / ⌘ T", description: "在新标签页打开 PDF" },
  { group: "工具切换", keys: "⌘ W", description: "关闭当前 PDF" },
  { group: "工具切换", keys: "Ctrl Tab / ⇧ Ctrl Tab", description: "下一个或上一个标签页" },
  { group: "工具切换", keys: "⇧ ⌘ [ / ⇧ ⌘ ]", description: "上一个或下一个标签页" },
  { group: "工具切换", keys: "⌘ D", description: "添加或移除当前页书签" },
  { group: "工具切换", keys: "⌘ F", description: "全文搜索" },
  { group: "工具切换", keys: "Enter / Shift + Enter", description: "搜索框内定位下一处 / 上一处" },
  { group: "工具切换", keys: "⌘ G / ⇧ ⌘ G", description: "定位下一处 / 上一处" },
  { group: "工具切换", keys: "⌘ [ / ⌘ ]", description: "上一条 / 下一条搜索结果" },
  { group: "工具切换", keys: "Esc", description: "收起搜索结果，留在当前页" },
  { group: "批注", keys: "⇧ ⌘ A", description: "显示或收起批注工具" },
  { group: "批注", keys: "⇧ ⌘ H", description: "高亮选文，未选文字时启用高亮笔" },
  { group: "批注", keys: "⌘ Enter", description: "保存正在编辑的批注" },
  { group: "批注", keys: "⌘ Z / ⇧ ⌘ Z", description: "撤销或重做本机批注" },
  { group: "批注", keys: "⌘ S", description: "另存带批注的新 PDF" },
  { group: "页面整理", keys: "⇧ ⌘ P", description: "打开页面整理" },
  { group: "页面整理", keys: "Space", description: "预览选中页，再按一次收起" },
  { group: "页面整理", keys: "⇧ + 方向键", description: "连续选择页面" },
  { group: "页面整理", keys: "Option + ← / →", description: "前移或后移所选页" },
  { group: "页面整理", keys: "R / ⇧ R", description: "顺时针或逆时针旋转所选页" },
  { group: "页面整理", keys: "⌘ C / ⌘ V / ⌘ D", description: "复制、粘贴或直接创建页面副本" },
  { group: "页面整理", keys: "⌘ Z / ⇧ ⌘ Z", description: "撤销或重做页面整理" },
  { group: "页面整理", keys: "⌘ S", description: "另存整理后的新 PDF" },
];

function groupByGroup(rows: ReadonlyArray<ShortcutRow>): ReadonlyArray<{
  group: ShortcutRow["group"];
  rows: ReadonlyArray<ShortcutRow>;
}> {
  const order: ShortcutRow["group"][] = ["阅读翻页", "缩放与旋转", "工具切换", "批注", "页面整理"];
  return order.map((group) => ({ group, rows: rows.filter((row) => row.group === group) }));
}

/**
 * 「快捷键」section（只读）。当前仅展示内置快捷键，不暴露编辑入口；
 * 可编辑快捷键配置将留待后续 ISS。
 */
export function ShortcutSection(_props: SectionProps) {
  // 仅展示用，onChange 形参被有意忽略。
  void _props;
  const grouped = groupByGroup(SHORTCUT_ROWS);

  return (
    <section className="settings-section" aria-label="快捷键">
      <h2 className="settings-section__title">快捷键</h2>
      <p className="settings-section__hint">Mac 使用 ⌘ 和 Option，其他平台使用 Ctrl 和 Alt。⇧ 表示 Shift。</p>

      {grouped.map((entry) => (
        <section className="settings-shortcut-group" key={entry.group}>
          <h3>{entry.group}</h3>
          <dl className="settings-shortcut-list">
            {entry.rows.map((row) => (
              <div className="settings-shortcut-row" key={row.keys}>
                <dt>
                  <kbd>{row.keys}</kbd>
                </dt>
                <dd>{row.description}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </section>
  );
}
