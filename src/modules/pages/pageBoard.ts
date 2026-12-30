import type { PageRotation, PdfPageViewport } from "../../shared/pdf/types";
import { createPageOrganizerState } from "./pageOrganizer";

/** id 是整理稿里的页实例。source + pageIndex 指向未改动的输入页，不能用它们标识副本。 */
export interface Sheet {
  id: string;
  source: string | null;
  pageIndex: number;
  rotation: PageRotation;
  width: number;
  height: number;
}
interface Frame {
  pages: Sheet[];
  selected: string[];
  anchor: string;
}
export interface Board extends Frame {
  original: Frame;
  clipboard: Sheet[];
  serial: number;
  undo: Frame[];
  redo: Frame[];
}

export function sourceSheets(source: string, views: PdfPageViewport[]): Sheet[] {
  const state = createPageOrganizerState({ pageCount: views.length });
  return state.pages.map(p => {
    const { width, height, pageIndex } = views[p.originalPageIndex];
    return { id: source + "-" + p.id, source, pageIndex, width, height, rotation: p.rotation };
  });
}

export function startBoard(views: PdfPageViewport[], current: number): Board {
  const pages = sourceSheets("original", views);
  const anchor = (pages[current - 1] ?? pages[0]).id;
  const original = { pages, selected: [anchor], anchor };
  return { ...original, original, serial: 0, undo: [], redo: [], clipboard: [] };
}

export function sheetSize(p: Sheet) {
  return p.rotation % 180 === 0 ? { width: p.width, height: p.height } : { width: p.height, height: p.width };
}

export function chosenPages(state: Board) {
  const ids = new Set(state.selected);
  return state.pages.filter(p => ids.has(p.id));
}

export type BoardAction =
  | { type: "select"; id: string; extend?: boolean; toggle?: boolean }
  | { type: "range"; indexes: number[] }
  | { type: "insert"; pages: Sheet[]; at?: number }
  | { type: "move"; at: number }
  | { type: "rotate"; amount: 90 | 270 }
  | { type: "undo" | "redo" | "all" | "delete" | "copy" | "paste" | "duplicate" | "blank" | "reset" };

function frame({ pages, selected, anchor }: Board): Frame {
  return { pages, selected, anchor };
}

function commit(s: Board, pages: Sheet[], selected: string[] = s.selected, anchor = selected[0]): Board {
  if (!pages.length || !selected.length || (pages.length === s.pages.length && pages.every((p, i) => p === s.pages[i]))) return s;
  return { ...s, pages, selected, anchor, undo: [...s.undo.slice(-49), frame(s)], redo: [] };
}

export function boardReducer(s: Board, a: BoardAction): Board {
  const { pages, selected, anchor } = s;
  const chosen = new Set(selected);
  const first = pages.findIndex(p => chosen.has(p.id));
  const end = pages.length - [...pages].reverse().findIndex(p => chosen.has(p.id));
  switch (a.type) {
    case "select": {
      const index = pages.findIndex(p => p.id === a.id);
      if (index < 0) return s;
      if (a.extend) {
        const i = pages.findIndex(p => p.id === anchor);
        const ids = pages.slice(Math.min(i, index), Math.max(i, index) + 1).map(p => p.id);
        return { ...s, selected: a.toggle ? [...new Set(selected.concat(ids))] : ids };
      }
      if (a.toggle && chosen.has(a.id)) {
        const ids = selected.filter(id => id !== a.id);
        return ids.length ? { ...s, selected: ids, anchor: ids[0] } : s;
      }
      return { ...s, selected: a.toggle ? [...selected, a.id] : [a.id], anchor: a.id };
    }
    case "range": {
      const indexes = new Set(a.indexes);
      const ids = pages.filter((_, i) => indexes.has(i)).map(p => p.id);
      return ids.length ? { ...s, selected: ids, anchor: ids[0] } : s;
    }
    case "all":
      return { ...s, selected: pages.map(p => p.id) };
    case "undo":
      return s.undo.length ? { ...s, ...s.undo.at(-1), undo: s.undo.slice(0, -1), redo: [...s.redo, frame(s)] } : s;
    case "redo":
      return s.redo.length ? { ...s, ...s.redo.at(-1), undo: [...s.undo, frame(s)], redo: s.redo.slice(0, -1) } : s;
    case "reset":
      return commit(s, s.original.pages, s.original.selected);
    case "copy":
      return { ...s, clipboard: chosenPages(s) };
    case "rotate":
      return commit(s, pages.map(p => !chosen.has(p.id) ? p :
        { ...p, rotation: ((p.rotation + a.amount) % 360) as PageRotation }), selected, anchor);
    case "delete": {
      const remaining = pages.filter(p => !chosen.has(p.id));
      return remaining.length ? commit(s, remaining, [remaining[Math.min(first, remaining.length - 1)].id]) : s;
    }
    case "move": {
      if (!Number.isInteger(a.at) || a.at < 0 || a.at > pages.length) return s;
      const rest = (p: Sheet) => !chosen.has(p.id);
      return commit(s, [...pages.slice(0, a.at).filter(rest), ...chosenPages(s), ...pages.slice(a.at).filter(rest)], selected, anchor);
    }
    case "insert":
    case "blank":
    case "duplicate":
    case "paste": {
      const at = a.type === "insert" ? (a.at ?? end) : end;
      if (!Number.isInteger(at) || at < 0 || at > pages.length) return s;
      const base = sheetSize(pages[end - 1]);
      const batch: Sheet[] = a.type === "blank"
        ? [{ ...base, source: null, pageIndex: 0, rotation: 0, id: "" }]
        : a.type === "insert" ? a.pages : a.type === "paste" ? s.clipboard : chosenPages(s);
      if (!batch.length) return s;
      let serial = s.serial;
      const added = batch.map(p => ({ ...p, id: "sheet-" + ++serial }));
      return { ...commit(s, [...pages.slice(0, at), ...added, ...pages.slice(at)], added.map(p => p.id)), serial };
    }
  }
}
