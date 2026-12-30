import { useCallback, useEffect, useRef, useState } from "react";
import type { PdfDocumentState } from "../../shared/pdf/types";
import type { PdfPageText } from "../../shared/pdf/text";
import {
  createIdleSearchState,
  createTextSearchSession,
  type TextSearchSession,
  type TextSearchState,
} from "./textSearchService";

interface TextSearchControllerOptions {
  document: PdfDocumentState | null;
  readPageText: (pageIndex: number) => Promise<PdfPageText>;
  onRequestOcr: () => void;
  onSelectPage: (pageNumber: number) => void;
}

export interface TextSearchController {
  state: TextSearchState;
  setQuery: (query: string) => void;
  indexMore: () => void;
  /** ISS-RDR-03：停止后台续索引（保留已索引结果；indexMore 可恢复）。 */
  stopIndexing: () => void;
  selectHit: (hitId: string) => void;
  selectNextHit: () => void;
  selectPreviousHit: () => void;
  requestOcr: () => void;
  reset: () => void;
}

const SEARCH_BATCH_SIZE = 8;

export function useTextSearchController({
  document,
  readPageText,
  onRequestOcr,
  onSelectPage,
}: TextSearchControllerOptions): TextSearchController {
  const pageCount = document?.pageCount ?? 0;
  const currentPageIndex = Math.max((document?.currentPage ?? 1) - 1, 0);
  const documentId = document?.documentId ?? "no-document";
  const activeDocumentIdRef = useRef(documentId);
  const sessionRef = useRef<TextSearchSession | null>(null);
  const requestIdRef = useRef(0);
  const [state, setState] = useState(() => createIdleSearchState(pageCount));

  activeDocumentIdRef.current = documentId;

  useEffect(() => {
    requestIdRef.current += 1;

    if (pageCount === 0) {
      sessionRef.current = null;
      setState(createIdleSearchState(0));
      return;
    }

    const session = createTextSearchSession({
      pageCount,
      readPageText: (pageIndex) => {
        if (activeDocumentIdRef.current !== documentId) {
          return Promise.reject(new Error("文档已切换，搜索索引已重置。"));
        }
        return readPageText(pageIndex);
      },
    });
    sessionRef.current = session;
    setState(session.getState());
    return () => {
      requestIdRef.current += 1;
      session.reset();
      sessionRef.current = null;
    };
  }, [documentId, pageCount, readPageText]);

  // 只有 indexing 会自动续批。idle/已停止/读取失败都可能有未索引页。
  const runSearch = useCallback(async (session: TextSearchSession, firstBatch: Promise<TextSearchState>) => {
    const requestId = ++requestIdRef.current;
    setState(session.getState());
    await firstBatch;
    while (requestIdRef.current === requestId) {
      // 已索引的页可以同步产生命中。用户可能在 Promise 回执前就选择了某一项，
      // 回到事件循环后只读会话当前值，避免旧批次快照撤销刚发生的导航。
      const next = session.getState();
      setState(next);
      if (next.status !== "indexing") return;
      await session.indexNextBatch({ batchSize: SEARCH_BATCH_SIZE });
    }
  }, []);

  const setQuery = useCallback(
    (query: string) => {
      const session = sessionRef.current;
      if (!session) return;
      void runSearch(session, session.search(query, {
        batchSize: SEARCH_BATCH_SIZE,
        startPageIndex: currentPageIndex,
      }));
    },
    [currentPageIndex, runSearch],
  );

  const indexMore = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const current = session.getState();
    if (!current.normalizedQuery || current.status === "indexing" || !current.pendingPageCount) return;
    void runSearch(session, session.indexNextBatch({ batchSize: SEARCH_BATCH_SIZE }));
  }, [runSearch]);

  const stopIndexing = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    requestIdRef.current += 1;
    setState(session.stopIndexing());
  }, []);

  const activateState = useCallback(
    (nextState: TextSearchState) => {
      setState(nextState);

      if (nextState.activeHit) {
        onSelectPage(nextState.activeHit.pageNumber);
      }
    },
    [onSelectPage],
  );

  const selectHit = useCallback(
    (hitId: string) => {
      const nextState = sessionRef.current?.selectHit(hitId, document?.currentPage);

      if (nextState) {
        activateState(nextState);
      }
    },
    [activateState, document?.currentPage],
  );

  const selectNextHit = useCallback(() => {
    const nextState = sessionRef.current?.selectNextHit(document?.currentPage);

    if (nextState) {
      activateState(nextState);
    }
  }, [activateState, document?.currentPage]);

  const selectPreviousHit = useCallback(() => {
    const nextState = sessionRef.current?.selectPreviousHit(document?.currentPage);

    if (nextState) {
      activateState(nextState);
    }
  }, [activateState, document?.currentPage]);

  const reset = useCallback(() => {
    requestIdRef.current += 1;
    const nextState = sessionRef.current?.reset() ?? createIdleSearchState(pageCount);
    setState(nextState);
  }, [pageCount]);

  return {
    state,
    setQuery,
    indexMore,
    stopIndexing,
    selectHit,
    selectNextHit,
    selectPreviousHit,
    requestOcr: onRequestOcr,
    reset,
  };
}
