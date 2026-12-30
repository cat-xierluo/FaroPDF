import { kinds, sortMarks, type Mark } from "../../annotation/reviewModel";

export function pageGroups(list: Mark[]) {
  const pages = new Map<number, Mark[]>();
  for (const mark of sortMarks(list)) {
    if (!pages.has(mark.pageIndex)) pages.set(mark.pageIndex, []);
    pages.get(mark.pageIndex)!.push(mark);
  }
  return [...pages].map(([pageIndex, marks]) => ({ pageIndex, marks }));
}

export function markDetails(m: Mark) {
  return [m.stamp?.label, m.quote && "「" + m.quote + "」", m.content?.trim()].filter((s): s is string => !!s);
}

// 防止 PDF 原文中的链接、图片地址或 HTML 在 Markdown 预览里被执行或发出请求。
function literal(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_{}[\]()!#|~]/g, "\\$&").replace(/\r?\n/g, "\n  ");
}

export function reviewMarkdown(name: string, list: Mark[]) {
  const pages = pageGroups(list);
  const out = ["# 批注汇总", "", literal(name), "", list.length + " 条批注 · 涉及 " + pages.length + " 页"];
  for (const { pageIndex, marks } of pages) {
    out.push("", "## 第 " + (pageIndex + 1) + " 页", "");
    for (const m of marks) {
      out.push("- **" + kinds[m.type] + "** · " + m.color + (m.embedded ? " · 原文档" : " · 本机"));
      for (const line of markDetails(m)) out.push("  " + literal(line), "");
    }
  }
  return out.join("\n") + "\n";
}
