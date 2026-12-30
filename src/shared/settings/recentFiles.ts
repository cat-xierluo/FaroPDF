import type { RecentPdfFile } from "./types";

/**
 * ISS-RDR-05：recentFiles 生产写入模型（纯函数，供 open coordinator 调用）。
 *
 * 合同（对齐 normalizeRecentFiles 的归一化约束）：
 * - 去重键是 `path`（native-path 打开的稳定身份；浏览器 File 无 path，不写最近）；
 * - 新条目 unshift 到队首并刷新 lastOpenedAt（排序 = 最近打开在前）；
 * - 上限 RECENT_FILE_LIMIT（20），超出截断；
 * - 追加时若新条目缺 lastPage/lastZoom，沿用同 path 旧条目的值（重开不丢历史位置）。
 */

/** 最近文件上限（与 defaults.ts 的 normalizeRecentFiles slice 上限一致）。 */
export const RECENT_FILE_LIMIT = 20;

export interface AppendRecentFileInput {
  path: string;
  name: string;
  lastOpenedAt: string;
  lastPage?: number;
  lastZoom?: number;
}

/** 打开成功后追加最近条目：去重（按 path）→ 置顶 → 刷新 lastOpenedAt → 截断上限。 */
export function appendRecentFile(entries: RecentPdfFile[], input: AppendRecentFileInput): RecentPdfFile[] {
  const previous = entries.find((entry) => entry.path === input.path);
  const next: RecentPdfFile = {
    path: input.path,
    name: input.name,
    lastOpenedAt: input.lastOpenedAt,
    ...(input.lastPage != null ? { lastPage: input.lastPage } : previous?.lastPage != null ? { lastPage: previous.lastPage } : {}),
    ...(input.lastZoom != null ? { lastZoom: input.lastZoom } : previous?.lastZoom != null ? { lastZoom: previous.lastZoom } : {}),
  };
  return [next, ...entries.filter((entry) => entry.path !== input.path)].slice(0, RECENT_FILE_LIMIT);
}

/** 从最近列表移除指定 path 的条目（失效路径 / 用户手动移除）。 */
export function removeRecentFile(entries: RecentPdfFile[], path: string): RecentPdfFile[] {
  return entries.filter((entry) => entry.path !== path);
}

/**
 * 文档关闭 / 替换时把最终阅读位置写回匹配条目（path 不匹配的条目不动）。
 * lastPage/lastZoom 归一为正整数 / 正数，非法值跳过该字段。
 */
export function updateRecentPosition(
  entries: RecentPdfFile[],
  path: string,
  lastPage: number,
  lastZoom: number,
): RecentPdfFile[] {
  return entries.map((entry) => {
    if (entry.path !== path) {
      return entry;
    }
    return {
      ...entry,
      lastPage: Number.isFinite(lastPage) && lastPage >= 1 ? Math.trunc(lastPage) : entry.lastPage,
      lastZoom: Number.isFinite(lastZoom) && lastZoom > 0 ? lastZoom : entry.lastZoom,
    };
  });
}
