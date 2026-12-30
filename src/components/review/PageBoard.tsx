import {
  useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type ReactNode,
} from "react";
import { loadPdfFromBytes } from "../../modules/reader/pdfReaderService";
import { openNativePdfFileDialog, readPdfFileFromPath } from "../../modules/reader/tauriPdfFileService";
import { boardReducer, chosenPages, sourceSheets, startBoard, type Sheet } from "../../modules/pages/pageBoard";
import { parsePageRange } from "../../modules/pages/pageRange";
import { runReviewJob } from "../../modules/export/reviewWriter";
import { ArrowLeft, ChevronLeft, ChevronRight, FolderOpen, RotateCcw, RotateCw, X } from "../layout/MatrixIcons";
import { DocumentTitlebar } from "../layout/DocumentTitlebar";
import { Copy, Export, Insert, Paste, Redo, Save, Trash, Undo } from "./ReviewIcons";
import { SheetGrid, SheetImage, type Attachment } from "./SheetGrid";
import { useCurrentReview } from "./useReview";
import "./PageBoard.css";

function Surface({ children, escape }: { children: ReactNode; escape: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog className="page-board review-ui" ref={dialog} aria-label="页面整理"
    onCancel={e => { e.preventDefault(); escape(); }}>{children}</dialog>;
}

export default function PageBoard() {
  const r = useCurrentReview();
  const { document: doc, pageViewports, status } = r.reader.state;
  if (!doc) return null;
  if (pageViewports.length !== doc.pageCount || !r.journal.ready) {
    return r.organizing ? <Surface escape={r.closeBoard}><div className="board-wait" role="status">
      {status === "error" || r.reader.viewportFailed ? "无法读取完整页面尺寸。" : "正在读入页面尺寸和批注…"}
      {r.reader.viewportFailed && <button type="button" onClick={() => r.reader.retryViewports()}>重试</button>}
      <button type="button" onClick={r.closeBoard}>返回阅读</button></div></Surface> : null;
  }
  return <BoardEditor/>;
}

function BoardEditor() {
  const r = useCurrentReview();
  const doc = r.reader.state.document!;
  const [s, dispatch] = useReducer(boardReducer, undefined, () => startBoard(r.reader.state.pageViewports, doc.currentPage));
  const [saved, setSaved] = useState<Sheet[] | null>(null);
  const [range, setRange] = useState("");
  const [scale, setScale] = useState(212);
  const [preview, show] = useState<number | null>(null);
  const [inserting, setInserting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const files = useRef(new Map<string, Attachment>());
  const picker = useRef<HTMLInputElement>(null);
  const live = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const dirty = s.pages !== s.original.pages && s.pages !== saved;
  const busy = r.busy || inserting;
  const n = s.pages.length;
  const selected = new Set(s.selected);
  const left = s.pages.findIndex(p => selected.has(p.id));
  const right = n - 1 - [...s.pages].reverse().findIndex(p => selected.has(p.id));
  const amount = selected.size;
  const active = preview === null ? null : s.pages[preview];
  const [cursor, setCursor] = useState(left);
  useEffect(() => {
    const pool = files.current;
    live.current = true;
    return () => {
      live.current = false;
      for (const { pdf } of pool.values()) void pdf.destroy().catch(() => undefined);
      pool.clear();
    };
  }, []);
  useEffect(() => { r.setBoardDirty(dirty); }, [dirty, r.setBoardDirty]);
  useEffect(() => { setCursor(left); }, [s.pages, left]);
  const overlay = preview !== null || confirm;
  const restoreFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (overlay) {
      const target = panel.current?.querySelector<HTMLElement>('[data-sheet="' + cursor + '"]');
      if (target) restoreFocus.current = target;
      panel.current?.querySelector<HTMLButtonElement>(".board-confirm button:not(.danger), .sheet-preview [aria-label=关闭预览]")?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current.focus({ preventScroll: true });
      restoreFocus.current = null;
    }
  }, [overlay]);
  if (!r.organizing) return null;

  function exit() {
    if (busy) return;
    if (preview !== null) show(null);
    else if (confirm) setConfirm(false);
    else if (dirty) setConfirm(true);
    else r.closeBoard();
  }
  function visitOriginal(index: number) {
    const page = s.pages[index];
    if (busy || !page) return;
    if (page.source !== "original") { show(index); return; }
    show(null);
    setConfirm(false);
    // PageBoard stays mounted via boardUsed. The staged sequence and selection survive reading.
    r.closeBoard();
    r.reader.setCurrentPage(page.pageIndex + 1);
  }

  async function insert(file?: File) {
    if (busy) return;
    setInserting(true);
    r.tell("");
    let pdf;
    try {
      let input;
      if (file) input = { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name };
      else {
        const path = await openNativePdfFileDialog();
        if (!path || !live.current) return;
        input = await readPdfFileFromPath(path);
      }
      if (!live.current) return;
      const { name, bytes } = input;
      pdf = await loadPdfFromBytes({ data: bytes.slice(), fileName: name });
      const views = await pdf.getAllPageViewports();
      if (!live.current || views.length !== pdf.metadata.pageCount) throw new Error();
      const id = "insert-" + (files.current.size + 1);
      const pages = sourceSheets(id, views);
      files.current.set(id, { pdf, bytes, name });
      dispatch({ type: "insert", pages });
      r.tell("已插入 " + pages.length + " 页");
    } catch {
      if (pdf) void pdf.destroy().catch(() => undefined);
      if (live.current) r.tell("无法插入此 PDF，请检查文件是否损坏或受密码保护。", true);
    } finally { setInserting(false); }
  }

  async function write(extract = false, leave = false) {
    if (busy) return;
    setConfirm(false);
    const pages = extract ? chosenPages(s) : s.pages;
    const ok = await r.output(extract ? "extract" : "arrange", r.journal.local, async signal => {
      const required = new Set(pages.map(p => p.source));
      const sources = new Map<string, Uint8Array>();
      if (required.has("original")) {
        const original = await r.reader.getFileBytes();
        if (!original || !live.current) throw new Error("文档已关闭。");
        sources.set("original", original);
      }
      for (const [key, file] of files.current) if (required.has(key)) sources.set(key, file.bytes);
      const marks = r.journal.local.filter(m => required.has("original") && !m.embedded);
      return runReviewJob({ kind: "pages", plan: { type: "page-operations", mode: "execute", pages, sources, marks } }, signal);
    });
    if (ok && !extract) {
      setSaved(s.pages);
      if (leave) r.closeBoard();
    }
  }

  function move(delta: number) {
    dispatch({ type: "move", at: delta < 0 ? left - 1 : right + 2 });
  }
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || busy || confirm ||
      (e.target as HTMLElement).matches("input, select, textarea")) return;
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    if (preview !== null) {
      if (key === "arrowleft") show(Math.max(0, preview - 1));
      else if (key === "arrowright") show(Math.min(n - 1, preview + 1));
      else if (key === " ") show(null);
      else return;
    } else if (mod && key === "a") dispatch({ type: "all" });
    else if (mod && key === "z") dispatch({ type: e.shiftKey ? "redo" : "undo" });
    else if (mod && key === "y") dispatch({ type: "redo" });
    else if (mod && key === "c") { dispatch({ type: "copy" }); r.tell("已复制 " + amount + " 页"); }
    else if (mod && key === "v") dispatch({ type: "paste" });
    else if (mod && key === "d") dispatch({ type: "duplicate" });
    else if (mod && key === "s") void write();
    else if (key === "delete" || key === "backspace") dispatch({ type: "delete" });
    else if (!mod && key === "r") dispatch({ type: "rotate", amount: e.shiftKey ? 270 : 90 });
    else if (e.altKey && ["arrowleft", "arrowright"].includes(key)) move(key === "arrowleft" ? -1 : 1);
    else if (key === " " && (e.target as HTMLElement).closest("[data-sheet]")) show(cursor);
    else if (["arrowleft", "arrowright", "arrowup", "arrowdown", "home", "end"].includes(key)) {
      const grid = panel.current?.querySelector<HTMLElement>(".sheet-grid");
      if (!grid) return;
      const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
      const delta = key === "arrowdown" ? columns : key === "arrowup" ? -columns : key === "arrowleft" ? -1 : 1;
      const at = key === "home" ? 0 : key === "end" ? n - 1 : Math.max(0, Math.min(n - 1, cursor + delta));
      dispatch({ type: "select", id: s.pages[at].id, extend: e.shiftKey });
      setCursor(at);
      grid.querySelector<HTMLElement>('[data-sheet="' + at + '"]')?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return <Surface escape={exit}>
    <div className="board-body" ref={panel} onKeyDown={keys}>
      <div className="board-body" inert={overlay}>
      <DocumentTitlebar name={doc.name}/>
      <header className="board-top">
        <button type="button" onClick={exit} disabled={busy}><ArrowLeft/>返回阅读</button><i/>
        <strong>页面整理</strong>
        <small>{n} 页{dirty ? " · 未另存" : saved === s.pages ? " · 已输出" : ""}</small>
        <button type="button" title="撤销整理（⌘Z）" aria-label="撤销整理" disabled={!s.undo.length || busy}
          onClick={() => dispatch({ type: "undo" })}><Undo/></button>
        <button type="button" title="重做整理（⌘⇧Z）" aria-label="重做整理" disabled={!s.redo.length || busy}
          onClick={() => dispatch({ type: "redo" })}><Redo/></button>
        <button type="button" disabled={s.pages === s.original.pages || busy}
          onClick={() => dispatch({ type: "reset" })}>还原</button>
        <button className="primary" type="button" onClick={() => void write()} disabled={busy}><Save/>另存为新 PDF</button>
      </header>
      <div className="board-controls" role="toolbar" aria-label="页面操作">
        <button type="button" title="选中页后插入同尺寸空白页" disabled={busy} onClick={() => dispatch({ type: "blank" })}><Insert/>插入空白页</button>
        <input type="file" hidden ref={picker} aria-label="选择插入文件" accept="application/pdf,.pdf" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void insert(file);
        }}/>
        <button type="button" title="在所选页之后插入另一份 PDF" disabled={busy}
          onClick={() => "__TAURI_INTERNALS__" in window ? void insert() : picker.current?.click()}><FolderOpen/>插入 PDF</button>
        <i/>
        <button type="button" aria-label="逆时针旋转所选页" title="逆时针旋转（⇧R）" disabled={busy}
          onClick={() => dispatch({ type: "rotate", amount: 270 })}><RotateCcw/></button>
        <button type="button" aria-label="顺时针旋转所选页" title="顺时针旋转（R）" disabled={busy}
          onClick={() => dispatch({ type: "rotate", amount: 90 })}><RotateCw/>旋转</button>
        <i/>
        <button type="button" aria-label="前移所选页" title="前移（⌥←）" disabled={busy || left === 0} onClick={() => move(-1)}><ChevronLeft/>前移</button>
        <button type="button" aria-label="后移所选页" title="后移（⌥→）" disabled={busy || right === n - 1} onClick={() => move(1)}>后移<ChevronRight/></button>
        <i/>
        <button type="button" title="复制到本次整理的剪贴板（⌘C）" disabled={busy}
          onClick={() => { dispatch({ type: "copy" }); r.tell("已复制 " + amount + " 页"); }}><Copy/>复制</button>
        <button type="button" disabled={busy || !s.clipboard.length} title="粘贴到所选页之后（⌘V）"
          onClick={() => dispatch({ type: "paste" })}><Paste/>粘贴</button>
        <button type="button" title="按当前顺序将所选页另存为 PDF" disabled={busy} onClick={() => void write(true)}><Export/>提取</button>
        <button type="button" className="danger" title={amount === n ? "至少保留一页" : "从整理稿删除，可撤销"}
          disabled={busy || amount === n} onClick={() => dispatch({ type: "delete" })}><Trash/>删除</button>
      </div>
      <SheetGrid state={s} dispatch={dispatch} attachments={files.current} scale={scale} show={show} visit={visitOriginal} draggingDisabled={busy}/>
      <footer className="board-bottom">
        <strong>已选 {amount} / {n} 页</strong>
        <button type="button" onClick={() => dispatch({ type: "all" })} disabled={busy}>全选</button>
        <form onSubmit={e => {
          e.preventDefault();
          try {
            const indexes = parsePageRange(range.replaceAll("，", ","), n);
            if (!indexes.length) throw new Error();
            dispatch({ type: "range", indexes });
            r.tell("");
            panel.current?.querySelector<HTMLElement>('[data-sheet="' + indexes[0] + '"]')?.scrollIntoView({ block: "nearest" });
          } catch { r.tell("页码超出范围或格式错误，可输入 1, 3-5。", true); }
        }}>
          <input value={range} onChange={e => setRange(e.target.value)} placeholder="如 1, 3-5" aria-label="选择页码范围" disabled={busy}/>
          <button type="submit" disabled={!range.trim() || busy}>选取</button>
        </form>
        <span title="按保留页面重建目录与内部链接，文档级附件和元数据不迁入新文件">点缩略图阅读 · 点页码选择 · ⌘ 多选 · ⇧ 连选 · 拖动排序</span>
        <label>缩略图<input aria-label="调整缩略图大小" type="range" value={scale} min={130} max={330} step={2}
          onChange={e => setScale(+e.target.value)}/></label>
      </footer>
      </div>
      {(r.notice || busy) && <div className="review-toast" role={r.notice?.error ? "alert" : "status"}>
        {inserting ? "正在插入 PDF…" : r.generating ? "正在生成 PDF…" : r.busy ? "正在另存…" : r.notice?.text}
        {r.generating && <button type="button" onClick={r.cancelOutput}>取消生成</button>}
        {r.notice?.error && <button type="button" onClick={() => r.tell("")}>关闭</button>}
      </div>}
      {preview !== null && active && <div className="sheet-preview" role="dialog" aria-modal="true" aria-label="页面预览" onDoubleClick={() => show(null)}>
        <header><strong>第 {preview + 1} / {n} 页</strong>
          <button type="button" disabled={!preview} aria-label="预览上一页" onClick={() => show(preview - 1)}><ChevronLeft/></button>
          <button type="button" disabled={preview === n - 1} aria-label="预览下一页" onClick={() => show(preview + 1)}><ChevronRight/></button>
          {active.source === "original" && <button type="button" onClick={() => visitOriginal(preview)}>阅读原页</button>}
          <button autoFocus type="button" aria-label="关闭预览" onClick={() => show(null)}><X/></button>
        </header>
        <SheetImage key={active.id} sheet={active} attachment={active.source ? files.current.get(active.source) : undefined} preview/>
      </div>}
      {confirm && <div className="board-confirm">
        <section role="alertdialog" aria-modal="true" aria-label="未另存的页面整理">
          <strong>整理稿还没有另存</strong>
          <p>原 PDF 保持不变。放弃将清除本次页序、旋转和插页，原文档的本机批注会保留。</p>
          <div>
            <button type="button" className="danger" onClick={r.discardBoard}>放弃整理</button>
            <button autoFocus type="button" onClick={() => setConfirm(false)}>继续整理</button>
            <button type="button" className="primary" onClick={() => void write(false, true)}>另存后返回</button>
          </div>
        </section>
      </div>}
    </div>
  </Surface>;
}
