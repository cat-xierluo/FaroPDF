import type { TextLayerStatus } from "./types";

export interface PdfPageText {
  pageIndex: number;
  text: string;
  status: TextLayerStatus;
  itemCount: number;
  charCount: number;
  /**
   * ISS-RDR-03：本页文字层读取失败时的错误信息（status=unknown 时区分
   * 「读取失败可重试」与「语义上无法判定」）。正常路径无此字段。
   */
  errorMessage?: string;
}

/**
 * ISS-RDR-03：页级文字层状态（reader 状态机里的逐页探测结果投影）。
 * - status=unknown 且无 errorMessage → 尚未探测（探测进行中的中间态）；
 * - status=unknown 且有 errorMessage → 探测失败（UI 提供重试入口）；
 * - 其余值为探测结论（available / missing / partial / poor）。
 */
export interface PageTextLayerState {
  status: TextLayerStatus;
  /** available 页的字符数（poor 判定：available 但 0 字符） */
  charCount?: number;
  /** 探测失败信息（status=unknown 时才有） */
  errorMessage?: string;
}

/**
 * ISS-RDR-03：文档级文字层聚合（reader 侧，输入为全卷页级探测结果）。
 *
 * 与 search 模块 summarizeTextLayerStatus 的关键差异（审计 §3.4 坑 A/B）：
 * 「未探测」与「确认缺失」必须区分——未探测页不把聚合推向 missing；
 * 单页失败不把整份 PDF 标成 unknown（验收 2），有可用页时至少 partial。
 */
export function summarizePageTextLayerStates(
  pageStates: ReadonlyArray<PageTextLayerState>,
  expectedPageCount: number,
): TextLayerStatus {
  if (pageStates.length === 0 || expectedPageCount <= 0) {
    return "unknown";
  }

  let available = 0;
  let missing = 0;
  let poor = 0;
  let failed = 0;
  for (const page of pageStates) {
    if (page.status === "available") {
      // available 但零字符 → 与 search 侧 poor 判定同口径
      if ((page.charCount ?? 1) > 0) {
        available += 1;
      } else {
        poor += 1;
      }
    } else if (page.status === "missing") {
      missing += 1;
    } else if (page.status === "poor") {
      poor += 1;
    } else if (page.status === "partial") {
      // 页级 producer 不产 partial；防御性归为可用侧（不推翻既有结论）
      available += 1;
    } else if (page.errorMessage) {
      failed += 1;
    }
    // status=unknown 且无 errorMessage → 未探测：不计入任何桶
  }

  const confirmed = available + missing + poor;
  if (confirmed === 0) {
    return "unknown";
  }
  if (available === 0 && missing > 0 && missing + poor === confirmed) {
    return "missing";
  }
  if (available === 0 && poor > 0 && poor === confirmed) {
    return "poor";
  }
  if (available > 0) {
    // 全卷确认可用 → available；存在缺失/较差/失败页或还有未探测页 → partial
    const hasGaps = missing + poor + failed > 0 || available < expectedPageCount;
    return hasGaps ? "partial" : "available";
  }
  return "unknown";
}

/** 文本项字符串序列（已过滤空串）拼成搜索用页文本的段落映射。 */
export interface SearchTextLayoutSegment {
  /** 该段在 strings 数组中的下标（geometry 查找回 raw items 用） */
  stringIndex: number;
  /** 该段文字在拼接文本中的起始 offset */
  start: number;
  /** 该段自身字符数（不含拼接时插入的分隔空格） */
  length: number;
  /** 拼接时在该段之前插入的分隔（"" 或 " "） */
  separator: "" | " ";
}

export interface SearchTextLayout {
  /** 拼接后的页文本（与 readPageText 的 PdfPageText.text 严格同源） */
  text: string;
  /** 每个 text item 在 text 中的落点（ISS-RDR-03 字符级矩形的 offset↔item 映射） */
  segments: SearchTextLayoutSegment[];
}

/**
 * 把 text item 字符串序列拼接成搜索用页文本，同时产出 offset↔item 映射。
 *
 * 拼接规则与 joinTextItemsForSearch 逐字符一致（单一实现，两处消费：
 * readPageText 产 PdfPageText.text；computeTextItemRects 把命中字符区间
 * 映射回 item 几何——审计 §5 3c「避免两处实现漂移」的落点）。
 */
export function buildSearchTextLayout(strings: ReadonlyArray<string>): SearchTextLayout {
  let text = "";
  const segments: SearchTextLayoutSegment[] = [];
  strings.forEach((item, stringIndex) => {
    let separator: "" | " " = "";
    if (text) {
      if (!hasVisibleBoundaryWhitespace(text, item) && shouldSeparateTextItems(text, item)) {
        separator = " ";
      }
    }
    if (separator) {
      text += " ";
    }
    segments.push({ stringIndex, start: text.length, length: item.length, separator });
    text += item;
  });
  return { text, segments };
}

/** 拼接 text items 为搜索文本（buildSearchTextLayout 的纯文本视图）。 */
export function joinTextItemsForSearch(textItems: ReadonlyArray<string>): string {
  return textItems.reduce((text, item) => {
    if (!text) {
      return item;
    }

    if (hasVisibleBoundaryWhitespace(text, item) || !shouldSeparateTextItems(text, item)) {
      return `${text}${item}`;
    }

    return `${text} ${item}`;
  }, "");
}

function hasVisibleBoundaryWhitespace(left: string, right: string) {
  return /\s$/.test(left) || /^\s/.test(right);
}

function shouldSeparateTextItems(left: string, right: string) {
  const leftChar = left.trimEnd().at(-1) ?? "";
  const rightChar = right.trimStart().at(0) ?? "";

  if (!leftChar || !rightChar) {
    return false;
  }

  if (!isAsciiWordChar(leftChar) || !isAsciiWordChar(rightChar)) {
    return false;
  }

  return (
    /\d/.test(leftChar) ||
    /\d/.test(rightChar) ||
    (/[a-z]/.test(leftChar) && /[A-Z]/.test(rightChar)) ||
    (/[A-Z]/.test(leftChar) && /[A-Z]/.test(rightChar))
  );
}

function isAsciiWordChar(character: string) {
  return /^[A-Za-z0-9]$/.test(character);
}
