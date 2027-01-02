import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ReaderController } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";

interface ReadingShortcuts {
  reader: ReaderController;
  search: TextSearchController;
  searchField: RefObject<HTMLInputElement | null>;
  requestPageJump: () => void;
  settingsOpen: boolean;
  searchOpen: boolean;
  showSearch: () => void;
  closeSearch: () => void;
  openFile: () => void;
  toggleBookmark: () => void;
}

/** 只给生产阅读器接线。输入法、设置弹窗和文本编辑保留自己的键盘语义。 */
export function useReadingShortcuts(options: ReadingShortcuts) {
  const { reader, search, settingsOpen, searchOpen, searchField, requestPageJump, showSearch, closeSearch, openFile, toggleBookmark } = options;
  const documentId = reader.state.document?.documentId;
  const pending = useRef<{ documentId: string; query: string; backward: boolean } | null>(null);

  // 快速输入后可能在第一批文字返回前按了回车。只兑现同一文档、同一词的显式操作。
  useEffect(() => {
    const request = pending.current;
    if (!request) return;
    if (!searchOpen || settingsOpen || request.documentId !== documentId || request.query !== search.state.query) {
      pending.current = null;
    } else if (search.state.activeHitId) {
      pending.current = null;
      if (request.backward) search.selectPreviousHit();
      else search.selectHit(search.state.activeHitId);
    } else if (search.state.status !== "indexing") {
      pending.current = null;
    }
  }, [documentId, searchOpen, settingsOpen, search]);

  useLayoutEffect(() => {
    if (settingsOpen) return;
    function jump(backward: boolean) {
      showSearch();
      const { activeHitId, navigationRequest, query, status } = search.state;
      if (!activeHitId) {
        if (documentId && status === "indexing") pending.current = { documentId, query, backward };
        return;
      }
      if (backward) search.selectPreviousHit();
      else if (!navigationRequest) search.selectHit(activeHitId);
      else search.selectNextHit();
    }

    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('[role="dialog"], [aria-modal="true"]')) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const inSearch = target !== null && target === searchField.current;
      const editing = target?.isContentEditable || target?.matches("input, select, textarea");
      if (mod && !event.shiftKey && !event.altKey && key === "o") {
        event.preventDefault();
        if (!event.repeat && !reader.state.passwordChallenge) openFile();
        return;
      }
      if (!documentId) return;

      if (event.key === "Escape" && searchOpen && (inSearch || !editing)) {
        event.preventDefault();
        pending.current = null;
        closeSearch();
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && (key === "f" || key === "l")) {
        event.preventDefault();
        if (key === "f") {
          showSearch();
          searchField.current?.focus();
          searchField.current?.select();
        } else {
          requestPageJump();
        }
        return;
      }
      if (editing && !inSearch) return;
      if (mod && !event.shiftKey && !event.altKey && key === "d") {
        event.preventDefault();
        if (!event.repeat) toggleBookmark();
        return;
      }
      if (!event.altKey && ((inSearch && key === "enter" && !mod) || (mod && key === "g") || key === "f3")) {
        event.preventDefault();
        if (!search.state.query.trim()) {
          showSearch();
          searchField.current?.focus();
        } else jump(event.shiftKey);
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && (key === "[" || key === "]")) {
        event.preventDefault();
        if (search.state.hits.length) {
          showSearch();
          if (key === "[") search.selectPreviousHit();
          else search.selectNextHit();
        }
        return;
      }
      if (mod && !event.altKey) {
        if (key === "+" || key === "=") reader.zoomIn();
        else if (key === "-") reader.zoomOut();
        else if (key === "0") reader.setZoom(1);
        else if (key === "9") reader.setZoomPreset("fit-page");
        else return;
      } else if (editing || mod || event.shiftKey) {
        return;
      } else if (event.altKey) {
        if (key === "arrowleft") reader.goBack();
        else if (key === "arrowright") reader.goForward();
        else return;
      } else {
        // 翻页和双页步进统一由 useReaderKeyboard 处理。
        return;
      }
      event.preventDefault();
    }
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [documentId, searchOpen, settingsOpen, reader, search, searchField, requestPageJump, showSearch, closeSearch, openFile, toggleBookmark]);
}
