import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ReaderController } from "../../modules/reader";
import type { PdfAnnotationType, PdfPoint, PdfStampName } from "../../shared/pdf/annotation";
import { colors, strokes, fitTextBox, isMarkup, isShape, newMark, type Mark, type ReviewTool } from "../../modules/annotation/reviewModel";
import { useMarkJournal } from "../../modules/annotation/useMarkJournal";
import { inside, midpoint, pageFrame, toFraction } from "../../modules/annotation/pageFrame";
import { recoverTextDrag, selectedText, textEndpoint, type TextPick } from "../../modules/annotation/selection";
import { saveReviewCopy, reviewFileName } from "../../modules/export/saveReviewCopy";
import { runReviewJob } from "../../modules/export/reviewWriter";
import { reviewMarkdown } from "../../modules/annotation-summary/service/reviewDigest";

export type Output = "copy" | "flat" | "pdf" | "md" | "arrange" | "extract";
const names = { copy: "批注", flat: "批注印入页面", pdf: "批注汇总", md: "批注汇总", arrange: "已整理", extract: "提取页面" };
const defaultStyle = { color: strokes[0][0] as string, width: 2, dashed: false, opacity: 1,
  fill: "", size: 14, stamp: "reviewed" as PdfStampName };

interface Pop extends PdfPoint {
  mark: Mark;
  editing: boolean;
  create?: Mark[];
}

interface ReviewOptions {
  reader: ReaderController;
  root: RefObject<HTMLDivElement | null>;
  settings: boolean;
  summary: boolean;
  toggleSummary: () => void;
  closeSearch: () => void;
  externalBusy?: boolean;
}

export function useReview(options: ReviewOptions) {
  const { reader, root, settings, summary, toggleSummary, closeSearch, externalBusy } = options;
  const journal = useMarkJournal(reader, summary);
  const doc = reader.state.document;
  const filters = { query: useState(""), color: useState(""), type: useState("") };
  const [enabled, setEnabled] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [boardUsed, setBoardUsed] = useState(false);
  const [boardDirty, setBoardDirty] = useState(false);
  const [tool, setTool] = useState<ReviewTool>("pointer");
  const [style, setStyle] = useState(defaultStyle);
  const [marker, setMarker] = useState<string>(colors[0][0]);
  const [pen, setPen] = useState<string>(strokes[0][0]);
  const [pick, setPick] = useState<TextPick | null>(null);
  const dragStart = useRef<ReturnType<typeof textEndpoint>>(undefined);
  const [activeId, setActive] = useState("");
  const [pop, setPop] = useState<Pop | null>(null);
  const [value, setValue] = useState("");
  const [editColor, setEditColor] = useState("");
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const task = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const inFlight = useRef(false);
  const alive = useRef(false);
  const reveal = useRef(0);
  const available = !!doc && !settings && !organizing;
  const shapes = enabled && isShape(tool);
  const editing = pop?.editing ? pop.mark : undefined;
  const editView = editing && reader.state.pageViewports[editing.pageIndex];
  const edited = editing && { ...editing, content: value.trim(), color: editColor };
  const draft = edited?.type === "textbox" ? (editView && fitTextBox(edited, pageFrame(editView))) : edited;
  const overflow = !!editing && !draft;
  const unsaved = externalBusy ? "请先完成或放弃当前文档工具的修改。" : boardDirty ? "请先返回阅读，另存或放弃当前整理稿。"
    : editing && (editColor !== editing.color || value.trim() !== (editing.content ?? "")) ? "请先保存或取消正在编辑的批注。"
    : journal.unsaved ? "本机批注未保存。请先另存副本，再关闭当前 PDF。"
    : busy ? "正在输出副本，请稍后再关闭。" : "";
  useEffect(() => {
    if (!unsaved) return;
    // 只在有丢失风险的期间拦下关窗。处理完稿件后恢复系统原本的关闭行为。
    if (!("__TAURI_INTERNALS__" in window)) {
      const warn = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = true;
      };
      window.addEventListener("beforeunload", warn);
      return () => window.removeEventListener("beforeunload", warn);
    }
    let done = false;
    let release: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested(event => {
      event.preventDefault();
      if (!done) tell(unsaved, true);
    }).then(stop => { if (done) stop(); else release = stop; }).catch(() => {
      if (!done) tell("无法拦截关窗，请先保存修改。", true);
    });
    return () => { done = true; release?.(); };
  }, [unsaved]);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; task.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timeout = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function tell(text: string, error = false) { setNotice(text ? { text, error } : null); }
  function dismiss() {
    setPop(null);
    setPick(null);
    setActive("");
  }
  function commit(items: Mark[]) {
    const updatedAt = new Date().toISOString();
    journal.dispatch({ type: "put", items: items.map(m => ({ ...m, updatedAt })) });
    setPick(null);
    setPop(null);
    setActive(items[0]?.id ?? "");
    window.getSelection()?.removeAllRanges();
  }
  function remove(m: Mark) {
    if (m.embedded) return;
    journal.dispatch({ type: "remove", id: m.id });
    dismiss();
  }
  function history(type: "undo" | "redo") {
    dismiss();
    journal.dispatch({ type });
  }
  function choose(next: ReviewTool) {
    dismiss();
    window.getSelection()?.removeAllRanges();
    setTool(next);
    if (isShape(next)) closeSearch();
  }
  function toggle() {
    choose("pointer");
    setEnabled(!enabled);
  }
  function openBoard() {
    dismiss();
    setBoardUsed(true);
    setOrganizing(true);
  }
  function discardBoard() {
    setBoardUsed(false);
    setBoardDirty(false);
    setOrganizing(false);
    tell("");
  }
  function inspect(mark: Mark, at: PdfPoint, editing = false, create?: Mark[]) {
    setActive(mark.id);
    setPick(null);
    setPop({ x: at.x, y: at.y, mark, editing: editing && !mark.embedded, create });
    setEditColor(mark.color);
    setValue(mark.content ?? "");
  }
  function asNote() {
    if (!edited || !editView || !edited.content) return;
    const { x, y, height } = edited.rects[0];
    commit([{ ...edited, type: "note", color: marker,
      rects: [inside(pageFrame(editView), { x: x + 11, y: y + height - 11 }, 22, 22)] }]);
  }
  function saveComment() {
    if (!pop?.editing || !draft) return;
    const content = draft.content;
    if (!content && ["note", "textbox"].includes(pop.mark.type)) { dismiss(); return; }
    if (!pop.create && editColor === pop.mark.color && content === (pop.mark.content ?? "")) { setPop(null); return; }
    commit([draft, ...(pop.create?.slice(1) ?? []).map(m => ({ ...m, color: editColor }))]);
  }
  function selectText(type: PdfAnnotationType, selection = pick, color = type === "highlight" ? marker : pen, comment = false) {
    if (!selection || !journal.ready) return;
    const marks = selection.pages.map(p => newMark({ ...p, type, color,
      opacity: type === "highlight" ? .52 : 1, style: { strokeWidth: 1.4 } }));
    if (comment) {
      window.getSelection()?.removeAllRanges();
      inspect(marks[0], selection, true, marks);
    } else commit(marks);
  }
  async function visit(m: Mark) {
    const token = ++reveal.current;
    const view = reader.state.pageViewports[m.pageIndex] ?? await reader.getPageViewport(m.pageIndex);
    if (!alive.current || token !== reveal.current) return;
    dismiss();
    setActive(m.id);
    reader.setCurrentPage(m.pageIndex + 1, true, toFraction(pageFrame(view), midpoint(m.rects[0])));
    root.current?.focus({ preventScroll: true });
  }

  async function output(kind: Output, entries = journal.local, generate?: (signal: AbortSignal) => Promise<Uint8Array>) {
    if (!doc || inFlight.current) return false;
    const controller = new AbortController();
    const signal = controller.signal;
    task.current = controller;
    inFlight.current = true;
    setBusy(true);
    setGenerating(true);
    tell("");
    try {
      let bytes: Uint8Array;
      if (generate) bytes = await generate(signal);
      else if (kind === "md") bytes = new TextEncoder().encode(reviewMarkdown(doc.name, entries));
      else if (kind === "pdf") bytes = await runReviewJob({ kind: "summary", title: doc.name, marks: entries }, signal);
      else if (kind === "copy" || kind === "flat") {
        const data = await reader.getFileBytes();
        if (!data) throw new Error("原文件已关闭。");
        bytes = await runReviewJob({ kind, data, marks: entries }, signal);
      } else {
        throw new Error("请先选择需要输出的页面。");
      }
      signal.throwIfAborted();
      if (!alive.current) return false;
      setGenerating(false);
      task.current = null;
      const name = reviewFileName(doc.name, names[kind], kind === "md" ? "md" : "pdf");
      const outcome = await saveReviewCopy(name, bytes);
      if (outcome === "cancelled") { tell("已取消，未写入文件"); return false; }
      tell(outcome === "saved" ? "已另存新文件，原件未改动" : "已发起下载 · " + name);
      return true;
    } catch (reason) {
      if (signal.aborted) { tell("已取消生成，未写入文件"); return false; }
      const message = reason instanceof Error && /^[\u3400-\u9fff]/u.test(reason.message)
        ? reason.message : "未生成副本。请检查文档状态、字体和可用空间。";
      tell(message, true);
      return false;
    } finally {
      task.current = null;
      inFlight.current = false;
      setGenerating(false);
      setBusy(false);
    }
  }

  useLayoutEffect(() => {
    if (!available || !journal.ready) return;
    const area = root.current;
    let selecting = false;
    const fromPaper = (e: Event) => e.target instanceof Element && area?.contains(e.target) && e.target.closest(".page-container");
    const read = () => area && selectedText(area, reader.state.pageViewports, doc.rotation);
    function outside(event: PointerEvent) {
      dragStart.current = undefined;
      if (!(event.target instanceof Element) || event.target.closest(".review-pop")) return;
      if (overflow) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (pop?.editing) saveComment();
      else if (pop || pick) { setPick(null); setPop(null); }
      if (fromPaper(event) && !event.target.closest("[data-mark-id]")) setActive("");
      selecting = !!fromPaper(event) && event.button === 0;
      if (selecting && !event.shiftKey && (tool === "pointer" || isMarkup(tool))) {
        dragStart.current = textEndpoint(event);
      }
    }
    function keepDraft(e: Event) {
      if (!overflow || !(e.target instanceof Element) || e.target.closest(".review-pop")) return;
      e.preventDefault();
      e.stopPropagation();
    }
    function finished(e: PointerEvent) {
      const start = dragStart.current;
      dragStart.current = undefined;
      if (overflow) return;
      if (!selecting && !fromPaper(e)) return;
      selecting = false;
      if (area && start) recoverTextDrag(area, start, e);
      const text = read();
      if (!text) return;
      if (isMarkup(tool)) selectText(tool as PdfAnnotationType, text);
      else if (tool === "pointer") setPick(text);
    }
    function keyUp(e: KeyboardEvent) {
      if (e.shiftKey && /^(Arrow|Home|End)/.test(e.key)) setPick(read() || null);
    }
    function scrolled() {
      if (pick) setPick(null);
      if (pop && !pop.editing) setPop(null);
    }
    function shortcuts(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input,textarea,select,[contenteditable=true],[role=dialog],dialog") && !target.closest(".review-pop")) return;
      if (key === "escape" && (pick || pop || activeId || tool !== "pointer" || enabled)) {
        if (pick || pop || activeId) { dismiss(); window.getSelection()?.removeAllRanges(); }
        else if (tool !== "pointer") choose("pointer");
        else toggle();
      } else if (target?.closest("input,textarea,select") || e.altKey) return;
      else if (mod && key === "z") history(e.shiftKey ? "redo" : "undo");
      else if (mod && key === "y") history("redo");
      else if (mod && key === "s" && (journal.local.length || journal.unsaved)) void output("copy");
      else if (mod && e.shiftKey && key === "a") toggle();
      else if (mod && e.shiftKey && key === "p") openBoard();
      else if (mod && e.shiftKey && key === "h") {
        const text = pick ?? read();
        if (text) selectText("highlight", text);
        else { setEnabled(true); choose("highlight"); }
      } else if (activeId && (key === "backspace" || key === "delete")) {
        const mark = journal.local.find(m => m.id === activeId);
        if (mark) remove(mark);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("click", keepDraft, true);
    document.addEventListener("pointerup", finished);
    document.addEventListener("keyup", keyUp);
    window.addEventListener("keydown", shortcuts, true);
    area?.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", scrolled);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("click", keepDraft, true);
      document.removeEventListener("pointerup", finished);
      document.removeEventListener("keyup", keyUp);
      window.removeEventListener("keydown", shortcuts, true);
      area?.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", scrolled);
    };
  });
  return { reader, enabled, toggle, tool, choose, style, setStyle, marker, setMarker, activeId, setActive,
    pen, setPen, draft, editColor, setEditColor, overflow, asNote, discardBoard,
    generating, cancelOutput: () => task.current?.abort(),
    shapes, journal, filters, available, summary, toggleSummary, pick, pop, value, setValue, selectText, commit, remove,
    dismiss, history, inspect, saveComment, visit, output, busy, notice, tell, boardUsed, organizing, openBoard,
    closeBoard: () => setOrganizing(false), boardDirty, setBoardDirty };
}

export type Review = ReturnType<typeof useReview>;
export const ReviewContext = createContext<Review | null>(null);
export function useCurrentReview() {
  const review = useContext(ReviewContext);
  if (!review) throw new Error("缺少文档批注会话");
  return review;
}
