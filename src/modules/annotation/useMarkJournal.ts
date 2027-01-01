import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ReaderController } from "../reader";
import { buildAnnotationSidecar } from "./sidecar";
import { readReviewDraft } from "./reviewDraftStorage";
import { embeddedMarks, fillQuotes } from "./embeddedMarks";
import { isMarkup, sortMarks, type Mark } from "./reviewModel";
import { reviseSelectedMark, type MarkPropertyEdit } from "./reviewProperties";

export interface Journal {
  local: Mark[];
  before: Mark[][];
  after: Mark[][];
  ready: boolean;
  changed: boolean;
}
type Edit = { type: "load" | "put" | "restore"; items: Mark[] } | { type: "remove"; id: string } | { type: "undo" | "redo" | "pending" } | { type: "properties"; edit: MarkPropertyEdit };

export function reduceMarkJournal(s: Journal, edit: Edit): Journal {
  if (edit.type === "pending") return empty;
  if (edit.type === "load") return { ...empty, ready: true, local: edit.items };
  if (edit.type === "restore") return { ...empty, ready: true, changed: true, local: edit.items, before: [[]] };
  if (!s.ready) return s;
  const { before, local, after } = s;
  if (edit.type === "undo") return before.length ? { ...s, changed: true,
    local: before.at(-1)!, before: before.slice(0, -1), after: [...after, local] } : s;
  if (edit.type === "redo") return after.length ? { ...s, changed: true,
    local: after.at(-1)!, after: after.slice(0, -1), before: [...before, local] } : s;
  let next = local;
  if (edit.type === "properties") {
    const result = reviseSelectedMark(local, edit.edit);
    // No-op, invalid and stale selections do not touch undo/redo or sidecar.
    if (result.status !== "changed") return s;
    next = local.map(m => m.id === result.mark.id ? result.mark : m);
  }
  if (edit.type === "remove") next = local.filter(m => m.id !== edit.id);
  if (edit.type === "put") {
    const incoming = new Map(edit.items.filter(m => !m.embedded).map(m => [m.id, m]));
    next = [...local.filter(m => !incoming.has(m.id)), ...incoming.values()];
  }
  return { ...s, changed: true, local: next, before: [...before.slice(-49), local], after: [] };
}

const warning = "本机批注未能保存。请在关闭前另存批注副本。";
const empty: Journal = { local: [], before: [], after: [], ready: false, changed: false };

/** ReadingSession 按 documentId 重建。编辑历史不跨文档，落盘前检查其他窗口是否已改同一稿。 */
export function useMarkJournal(reader: ReaderController, scanAll: boolean) {
  const [s, dispatch] = useReducer(reduceMarkJournal, empty);
  const [error, setError] = useState("");
  const [pendingLegacy, setPendingLegacy] = useState<Mark[]>([]);
  const saved = useRef<{ key: string; identity: string; raw: string | null } | null>(null);
  const document = reader.state.document;
  const pageCount = document?.pageCount ?? 0;
  const path = document?.path ?? "";
  const name = document?.name ?? "";
  const fingerprint = document?.fingerprint;
  const getIdentity = reader.getReviewIdentity;
  useEffect(() => {
    if (!pageCount) return;
    let active = true;
    saved.current = null;
    setPendingLegacy([]);
    setError("");
    dispatch({ type: "pending" });
    async function load() {
      try {
        const identity = await getIdentity();
        if (!active) return;
        if (!identity) throw new Error();
        const { key, raw, data, legacyCandidate } = await readReviewDraft(localStorage, identity, { path, name, fingerprint, pageCount });
        if (!active) return;
        saved.current = { key, raw, identity };
        if (legacyCandidate.length) setPendingLegacy(legacyCandidate);
        else dispatch({ type: "load", items: data?.annotations ?? [] });
      } catch {
        if (!active) return;
        setError("本机批注存储不可用或已有草稿损坏。新标记只在本次阅读中保留，请另存副本。");
        dispatch({ type: "load", items: [] });
      }
    }
    void load();
    return () => { active = false; };
  }, [getIdentity, pageCount, path, name, fingerprint]);

  function decideLegacy(restore: boolean) {
    if (!pendingLegacy.length || !saved.current) return;
    dispatch({ type: restore ? "restore" : "load", items: restore ? pendingLegacy : [] });
    setPendingLegacy([]);
  }

  useLayoutEffect(() => {
    const entry = saved.current;
    if (!entry || !s.changed) return;
    try {
      if (localStorage.getItem(entry.key) !== entry.raw) {
        setError("另一窗口已更新本机批注。为保留两份修改，请先另存本窗口的副本。");
        return;
      }
      const raw = s.local.length || entry.identity.includes(".") ? JSON.stringify(buildAnnotationSidecar({
        document: { path: "", fingerprint: entry.identity, pageCount }, annotations: s.local,
      })) : null;
      if (raw === null) localStorage.removeItem(entry.key);
      else localStorage.setItem(entry.key, raw);
      entry.raw = raw;
      setError("");
    } catch { setError(warning); }
  }, [pageCount, s.changed, s.local]);

  // 屏内页按需读取。仅打开汇总才顺序扫全卷，取消汇总后不继续启动新的后台页。
  const pdf = reader.session?.getPdfDocument?.();
  const [embedded, setEmbedded] = useState<Mark[]>([]);
  const [scanned, setScanned] = useState(0);
  const [failed, setFailed] = useState(0);
  const tasks = useRef(new Map<number, Promise<void>>());
  const indexPage = useCallback((pageIndex: number) => {
    if (!pdf?.getPageAnnotations) return Promise.resolve();
    const pending = tasks.current.get(pageIndex);
    if (pending) return pending;
    const task = pdf.getPageAnnotations(pageIndex).then(async rows => {
      const marks = embeddedMarks(rows, pageIndex);
      if (marks.some(m => isMarkup(m.type) && !m.quote)) {
        const raw = await pdf.getRawTextContent(pageIndex).catch(() => null);
        if (raw) fillQuotes(marks, raw);
      }
      if (marks.length) setEmbedded(previous => [...previous, ...marks]);
    }).catch(() => setFailed(n => n + 1));
    tasks.current.set(pageIndex, task);
    return task;
  }, [pdf]);
  useEffect(() => {
    if (!scanAll || !pageCount) return;
    let active = true;
    async function scan() {
      for (let i = 0; i < pageCount && active; i += 6) {
        const count = Math.min(6, pageCount - i);
        await Promise.all(Array.from({ length: count }, (_, offset) => indexPage(i + offset)));
        if (!active) return;
        setScanned(i + count);
      }
    }
    if (scanned < pageCount) void scan();
    return () => { active = false; };
  }, [scanAll, pageCount, indexPage, scanned < pageCount]);

  const all = useMemo(() => sortMarks([...s.local, ...embedded]), [s.local, embedded]);
  const byPage = useMemo(() => {
    const entries = new Map<number, Mark[]>();
    for (const mark of all) {
      if (!entries.has(mark.pageIndex)) entries.set(mark.pageIndex, []);
      entries.get(mark.pageIndex)!.push(mark);
    }
    return entries;
  }, [all]);
  return { local: s.local, ready: s.ready, undo: s.before.length > 0, redo: s.after.length > 0,
    dispatch, error, unsaved: s.changed && !!error, pendingLegacyCount: pendingLegacy.length, decideLegacy,
    all, byPage, indexPage, scanned, failed };
}
