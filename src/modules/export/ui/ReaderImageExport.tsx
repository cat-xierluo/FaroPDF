import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReaderController } from "../../reader";
import type { Mark } from "../../annotation/reviewModel";
import type { LoadedPdfDocument } from "../../reader/pdfReaderService";
import { reviewFileName, saveReviewCopy } from "../saveReviewCopy";
import "./ReaderTaskPanel.css";

/** 输入是 1-based 页码，结果保持输入次序且不重复。 */
export function parseImagePages(input: string, count: number): number[] {
  const pages: number[] = [];
  const seen = new Set<number>();
  for (const part of input.split(/[,，]/)) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match) throw new Error("请输入页码或范围，例如 1,3-5。");
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count) throw new Error("页码范围超出文档或顺序有误。");
    for (let page = start; page <= end; page++) {
      if (!seen.has(page)) { seen.add(page); pages.push(page); }
    }
  }
  return pages;
}

export default function ReaderImageExport({ reader, onClose, onBusyChange, onToolsReady, marks = [] }: { reader: ReaderController; onClose: () => void; onBusyChange?: (busy: boolean) => void; onToolsReady?: (ready: boolean) => void; marks?: Mark[] }) {
  useEffect(() => { onToolsReady?.(true); return () => onToolsReady?.(false); }, [onToolsReady]);
  const document = reader.state.document;
  const [range, setRange] = useState("current");
  const [custom, setCustom] = useState("");
  const [format, setFormat] = useState<"png" | "jpg">("png");
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(90);
  const [includeMarks, setIncludeMarks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const abort = useRef<AbortController | null>(null);
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useLayoutEffect(() => { onBusyRef.current?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => { onBusyRef.current?.(false); }, []);
  useEffect(() => () => abort.current?.abort(), [document?.documentId]);

  async function run() {
    if (!document || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    let completed = 0;
    let flattened: LoadedPdfDocument | undefined;
    try {
      const pages = range === "current" ? [document.currentPage] : range === "all"
        ? Array.from({ length: document.pageCount }, (_, i) => i + 1)
        : parseImagePages(custom, document.pageCount);
      if (!Number.isFinite(dpi) || dpi < 36 || dpi > 600 || !Number.isFinite(quality) || quality < 1 || quality > 100) throw new Error("DPI 须为 36–600，质量须为 1–100。");
      setBusy(true);
      if (includeMarks && marks.length) {
        setMessage("正在准备包含本机批注的临时副本…");
        const data = await reader.getFileBytes();
        if (!data) throw new Error("无法读取原 PDF。");
        const { runReviewJob } = await import("../reviewWriter");
        const bytes = await runReviewJob({ kind: "flat", data: data.slice(), marks }, controller.signal);
        const { loadPdfFromBytes } = await import("../../reader/pdfReaderService");
        flattened = await loadPdfFromBytes({ data: bytes, fileName: document.name }, undefined, { signal: controller.signal });
      }
      const renderer = flattened ?? reader;
      for (const page of pages) {
        controller.signal.throwIfAborted();
        setMessage(`正在处理第 ${page} 页（${completed}/${pages.length}）`);
        const canvas = window.document.createElement("canvas");
        // reader 渲染器自行乘 DPR；缩放时抵消以确保实际像素对应目标 DPI。
        const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
        const viewport = await renderer.getPageViewport(page - 1, dpi / 72);
        if (viewport.width * viewport.height > 100_000_000) throw new Error("该页在此分辨率下过大，请降低 DPI。");
        await renderer.renderPageToCanvas(page - 1, canvas, dpi / 72 / dpr, { signal: controller.signal, rotation: document.rotation });
        controller.signal.throwIfAborted();
        if (!canvas.width || !canvas.height) throw new Error("页面渲染失败。");
        const mime = format === "png" ? "image/png" : "image/jpeg";
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality / 100));
        if (!blob || blob.type !== mime) throw new Error("图片编码失败。");
        controller.signal.throwIfAborted();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        controller.signal.throwIfAborted();
        const result = await saveReviewCopy(reviewFileName(document.name, `第${page}页`, format), bytes);
        if (result === "cancelled") { setMessage(`已取消，已处理 ${completed} 页。`); return; }
        completed++;
        canvas.width = canvas.height = 0;
      }
      setMessage(`已处理 ${completed} 页。${"__TAURI_INTERNALS__" in window ? "" : "浏览器已发起下载。"}`);
    } catch (error) {
      setMessage(controller.signal.aborted ? `已取消，已处理 ${completed} 页。` : error instanceof Error ? error.message : "导出失败。");
    } finally {
      await flattened?.destroy().catch(() => undefined);
      if (abort.current === controller) abort.current = null;
      setBusy(false);
    }
  }
  return <aside aria-label="页面导出图片" className="forms-panel reader-task-panel" data-layout="utility-panel">
    <header className="forms-panel__header"><h2 tabIndex={-1} data-workflow-focus="images">导出页面图片</h2><button type="button" disabled={busy} onClick={onClose}>关闭</button></header>
    <p>逐页另存；包含 PDF 内置内容，原文档保持不变。</p>
    <label>页范围 <select value={range} disabled={busy} onChange={e => setRange(e.target.value)}><option value="current">当前页</option><option value="all">全部页面</option><option value="custom">指定页</option></select></label>
    {range === "custom" && <label>页码 <input value={custom} disabled={busy} onChange={e => setCustom(e.target.value)} placeholder="1,3-5" /></label>}
    <label><input type="checkbox" checked={includeMarks} disabled={busy || !marks.length} onChange={e => setIncludeMarks(e.target.checked)}/> 包含本机批注</label>
    <label>格式 <select value={format} disabled={busy} onChange={e => setFormat(e.target.value as "png" | "jpg")}><option value="png">PNG</option><option value="jpg">JPEG</option></select></label>
    <label>分辨率 DPI <input type="number" min="36" max="600" value={dpi} disabled={busy} onChange={e => setDpi(Number(e.target.value))} /></label>
    {format === "jpg" && <label>质量 <input type="number" min="1" max="100" value={quality} disabled={busy} onChange={e => setQuality(Number(e.target.value))} /></label>}
    <button type="button" disabled={busy || !document} onClick={() => void run()}>逐页另存图片</button>
    {busy && <button type="button" onClick={() => abort.current?.abort()}>取消</button>}
    {message && <p role="status">{message}</p>}
  </aside>;
}
