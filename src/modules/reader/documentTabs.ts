import type { OpenDocumentRequest } from "./openDocumentCoordinator";

export interface DocumentTab {
  id: number;
  name: string;
  ordinal: number;
  request?: OpenDocumentRequest;
  state: "empty" | "loading" | "ready" | "error" | "password";
}

export interface TabDeck {
  tabs: DocumentTab[];
  active: number;
  next: number;
}

export const initialDeck: TabDeck = { tabs: [], active: 0, next: 1 };
export type TabAction =
  | { type: "open"; requests: OpenDocumentRequest[]; replace?: number }
  | { type: "new" }
  | { type: "activate" | "close"; id: number }
  | { type: "state"; id: number; state: DocumentTab["state"] }
  | { type: "move"; id: number; to: number };

export function tabReducer(deck: TabDeck, action: TabAction): TabDeck {
  if (action.type === "new") {
    const id = deck.next;
    return { tabs: [...deck.tabs, { id, name: "新标签页", ordinal: 1, state: "empty" }], active: id, next: id + 1 };
  }
  if (action.type === "open") {
    const replacingIndex = deck.tabs.findIndex(t => t.id === action.replace);
    const tabs = deck.tabs.filter(t => t.id !== action.replace);
    let insertAt = replacingIndex < 0 ? tabs.length : replacingIndex;
    let next = deck.next;
    let selected: number | undefined;
    for (const request of action.requests) {
      const path = request.path ?? request.native?.path;
      const name = request.file?.name || request.native?.name || path?.split(/[\\/]/).pop();
      if (!name) continue;
      // 浏览器不会公开本地路径。不得按文件名合并来自不同目录的材料。
      const existing = path && tabs.find(t => (t.request?.path ?? t.request?.native?.path) === path);
      if (existing) {
        selected ??= existing.id;
      } else {
        selected ??= next;
        const taken = new Set(tabs.filter(t => t.name === name).map(t => t.ordinal));
        let ordinal = 1;
        while (taken.has(ordinal)) ordinal++;
        tabs.splice(insertAt++, 0, { id: next++, name, ordinal, request, state: "loading" });
      }
    }
    return selected ? { tabs, next, active: selected } : deck;
  }
  const index = deck.tabs.findIndex(t => t.id === action.id);
  if (index < 0) return deck;
  const tabs = deck.tabs.slice();
  const tab = tabs[index];
  if (action.type === "state") {
    if (tab.state === action.state) return deck;
    tabs[index] = { ...tab, state: action.state };
    return { ...deck, tabs };
  }
  if (action.type === "activate") return { ...deck, active: tab.id };
  tabs.splice(index, 1);
  if (action.type === "move") {
    tabs.splice(Math.max(0, Math.min(tabs.length, action.to)), 0, tab);
    return { ...deck, tabs };
  }
  const active = tab.id === deck.active ? (tabs[index] ?? tabs[index - 1])?.id ?? 0 : deck.active;
  return { ...deck, active, tabs };
}

export interface TabControls {
  tabs: DocumentTab[];
  active: number;
  activate: (id: number) => void;
  close: (id: number) => void;
  move: (id: number, to: number) => void;
  add: () => void;
}

export interface TabHandle {
  allowSwitch: () => boolean;
  close: () => void;
  choose: (menu?: boolean) => void;
}
