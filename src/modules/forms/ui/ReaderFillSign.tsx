import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReaderController } from "../../reader";
import type { PdfFormField } from "../../../shared/pdf/form";
import { reviewFileName, saveReviewCopy } from "../../export/saveReviewCopy";
import { decodeSignatureDataUrl } from "../signatureImage";
import { placedImageGeometry } from "../placementGeometry";
import { SignaturePad } from "./SignaturePad";
import { SignatureLibraryPicker } from "./SignatureLibraryPicker";
import "./FormsPanel.css";
import "../../export/ui/ReaderTaskPanel.css";

type Placement = { page: number; x: number; y: number; width: number; image: string };

export default function ReaderFillSign({ reader, onClose, onBusyChange, onToolsReady }: { reader: ReaderController; onClose: () => void; onBusyChange?: (busy: boolean) => void; onToolsReady?: (ready: boolean) => void }) {
  useEffect(() => { onToolsReady?.(true); return () => onToolsReady?.(false); }, [onToolsReady]);
  const doc = reader.state.document;
  const [fields, setFields] = useState<PdfFormField[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [savedKey, setSavedKey] = useState(() => JSON.stringify([{}, [], false]));
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [text, setText] = useState("");
  const [signature, setSignature] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [mode, setMode] = useState<"text" | "signature">("text");
  const [width, setWidth] = useState(120);
  const [page, setPage] = useState(doc?.currentPage ?? 1);
  const [busy, setBusy] = useState(false);
  const [flattenFields, setFlattenFields] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [message, setMessage] = useState("");
  const [supportedPage, setSupportedPage] = useState(false);
  const [pageWidth, setPageWidth] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef(0);
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  const revision = JSON.stringify([values, placements, flattenFields]);
  const dirty = revision !== savedKey || text.length > 0 || signature.length > 0 || drawing;
  useLayoutEffect(() => { onBusyRef.current?.(busy || dirty); }, [busy, dirty, onBusyChange]);
  useEffect(() => () => { onBusyRef.current?.(false); }, []);
  useEffect(() => {
    const token = ++session.current;
    setFields([]); setValues({}); setPlacements([]); setFlattenFields(false);
    setSavedKey(JSON.stringify([{}, [], false])); setText(""); setSignature(""); setDrawing(false);
    setPage(doc?.currentPage ?? 1); setMessage(""); setBusy(false); setConfirmDiscard(false);
    if (doc) void (async () => {
      try {
        const bytes = await reader.getFileBytes();
        if (!bytes) throw new Error("无法读取原 PDF。");
        const { createForms, createEngine } = await import("../../export/writerGate");
        const result = await createForms({ engine: createEngine() }).readFormFields(bytes);
        if (session.current === token) setFields(result.fields);
      } catch (e) { if (session.current === token) setMessage(e instanceof Error ? e.message : "读取字段失败。"); }
    })();
    return () => { session.current++; };
  }, [doc?.documentId]); // reader 方法绑定当前文档；文档身份变化时重新读取
  // Reader callbacks change identity while text-layer detection settles; the preview
  // must only restart for a new document or page, never abandon a finished render.
  const readerRef = useRef(reader);
  readerRef.current = reader;
  useEffect(() => {
    const controller = new AbortController();
    setSupportedPage(false);
    if (!doc || !canvas.current) return () => controller.abort();
    void (async () => {
      try {
        const viewport = await readerRef.current.getPageViewport(page - 1);
        if (viewport.rotation % 90 !== 0) {
          if (!controller.signal.aborted) setMessage("此页旋转角度不是 90° 的倍数，暂不支持放置内容。");
          return;
        }
        await readerRef.current.renderPageToCanvas(page - 1, canvas.current!, 300 / viewport.width / (window.devicePixelRatio || 1), { signal: controller.signal });
        if (!controller.signal.aborted) { setPageWidth(viewport.width); setSupportedPage(true); setMessage(""); }
      } catch (e) { if (!controller.signal.aborted) setMessage(e instanceof Error ? e.message : "页面预览失败。"); }
    })();
    return () => controller.abort();
  }, [doc?.documentId, page]);

  function place(event: React.MouseEvent<HTMLCanvasElement>) {
    if (!supportedPage || !canvas.current) return;
    let image = signature;
    if (mode === "text") {
      if (!text.trim()) { setMessage("请先输入文字。"); return; }
      const c = window.document.createElement("canvas");
      const ctx = c.getContext("2d");
      if (!ctx) { setMessage("无法绘制文字。"); return; }
      ctx.font = "32px sans-serif";
      c.width = Math.ceil(ctx.measureText(text).width + 8); c.height = 48;
      const context = c.getContext("2d")!; context.font = "32px sans-serif"; context.fillStyle = "black"; context.textBaseline = "middle"; context.fillText(text, 4, 24);
      image = c.toDataURL("image/png");
    }
    if (!image) { setMessage("请先创建或选择签名。"); return; }
    const bounds = canvas.current.getBoundingClientRect();
    if (mode === "text") setText(""); else setSignature("");
    setPlacements(current => [...current, { page, x: Math.max(0, Math.min(.99, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(.99, (event.clientY - bounds.top) / bounds.height)), width, image }]);
  }

  async function save() {
    if (!doc || busy) return;
    const token = session.current;
    setBusy(true); setMessage("");
    try {
      let bytes = await reader.getFileBytes();
      if (!bytes) throw new Error("无法读取原 PDF。");
      const { createForms, createEngine } = await import("../../export/writerGate");
      const service = createForms({ engine: createEngine() });
      for (const [fieldId, value] of Object.entries(values)) bytes = await service.fillFormField(bytes, { fieldId, value });
      const { PDFDocument, degrees } = await import("pdf-lib");
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      for (const mark of placements) {
        const target = pdf.getPage(mark.page - 1);
        const decoded = decodeSignatureDataUrl(mark.image);
        const image = decoded.type === "png" ? await pdf.embedPng(decoded.bytes) : await pdf.embedJpg(decoded.bytes);
        const placed = placedImageGeometry(target.getRotation().angle, target.getCropBox(), mark, image.width / image.height);
        target.drawImage(image, { x: placed.x, y: placed.y, width: placed.width, height: placed.height, rotate: degrees(placed.rotate) });
      }
      let output = await pdf.save();
      if (flattenFields && fields.length) output = (await service.flattenForm(output)).bytes;
      if (session.current !== token) return;
      const result = await saveReviewCopy(reviewFileName(doc.name, "填写签名"), output);
      if (session.current === token) {
        if (result === "saved") {
          setSavedKey(revision); setConfirmDiscard(false);
        }
        setMessage(result === "cancelled" ? "已取消另存，草稿仍保留。" : result === "download" ? "已发起下载；浏览器无法确认文件已保存，草稿仍保留。" : "已另存新 PDF。");
      }
    } catch (e) { if (session.current === token) setMessage(e instanceof Error ? e.message : "导出失败。"); }
    finally { if (session.current === token) setBusy(false); }
  }
  return <aside aria-label="填写和签名" className="forms-panel reader-task-panel" data-layout="utility-panel">
    <header className="forms-panel__header"><h2 tabIndex={-1} data-workflow-focus="forms">填写和签名</h2><button type="button" disabled={busy} onClick={() => dirty ? setConfirmDiscard(true) : onClose()}>关闭</button></header>
    {confirmDiscard && <div role="alert"><p>还有未保存的修改。请先另存，或放弃修改并关闭。</p><button type="button" disabled={busy} onClick={() => { setValues({}); setPlacements([]); setText(""); setSignature(""); setDrawing(false); setConfirmDiscard(false); onBusyRef.current?.(false); onClose(); }}>放弃修改并关闭</button><button type="button" onClick={() => setConfirmDiscard(false)}>继续编辑</button></div>}
    <fieldset disabled={busy} className="reader-task-panel__fields">
    <p>图形签名不是数字证书签名。所有修改另存为新文件。</p>
    {fields.map(field => <label key={field.id}>{field.name} {field.readOnly ? "（只读）" : ""}
      {field.type === "checkbox" ? <input type="checkbox" disabled={field.readOnly || busy} checked={(values[field.id] ?? field.value) === "true"} onChange={e => setValues(v => ({ ...v, [field.id]: String(e.target.checked) }))} /> :
      field.type === "dropdown" || field.type === "radio" ? <select disabled={field.readOnly || busy} value={values[field.id] ?? field.value ?? ""} onChange={e => setValues(v => ({ ...v, [field.id]: e.target.value }))}><option value="">请选择</option>{field.choices.map(option => <option key={option}>{option}</option>)}</select> :
      field.type === "text" ? <input disabled={field.readOnly || busy} value={values[field.id] ?? field.value ?? ""} onChange={e => setValues(v => ({ ...v, [field.id]: e.target.value }))} /> : <span>此字段暂不支持编辑</span>}</label>)}
    {!fields.length && <p>未发现可识别的交互字段，可在页面放置文字或签名。</p>}
    <label>页面 <input type="number" min="1" max={doc?.pageCount ?? 1} value={page} disabled={busy} onChange={e => setPage(Math.max(1, Math.min(doc?.pageCount ?? 1, Number(e.target.value) || 1)))} /></label>
    <label>放置内容 <select value={mode} disabled={busy} onChange={e => setMode(e.target.value as "text" | "signature")}><option value="text">文字</option><option value="signature">签名</option></select></label>
    {mode === "text" ? <label>文字 <input value={text} onChange={e => setText(e.target.value)} /></label> : <><button type="button" onClick={() => setDrawing(true)}>手绘签名</button>{drawing && <SignaturePad width={300} height={100} onSave={data => { setSignature(data); setDrawing(false); }} onCancel={() => setDrawing(false)} />}<SignatureLibraryPicker onSelect={setSignature} />{signature && <button type="button" onClick={() => setSignature("")}>清除待放置签名</button>}<label>导入签名图片 <input type="file" accept="image/png,image/jpeg" onChange={e => { const file = e.target.files?.[0]; if (file) { const token = session.current; const r = new FileReader(); setBusy(true); r.onload = () => { if (session.current !== token) return; try { const data = String(r.result); decodeSignatureDataUrl(data); setSignature(data); } catch { setMessage("签名图片无效。"); } finally { setBusy(false); } }; r.onerror = () => { if (session.current === token) { setMessage("无法读取签名图片。"); setBusy(false); } }; r.readAsDataURL(file); } }} /></label></>}
    <label>宽度（pt）<input type="number" min="10" max="500" value={width} onChange={e => setWidth(Math.max(10, Math.min(500, Number(e.target.value) || 10)))} /></label>
    <p>点击预览页面放置；可调整位置和宽度。</p><div style={{ position: "relative", width: "fit-content", maxWidth: "100%" }}><canvas ref={canvas} onClick={place} aria-label="点击页面放置" style={{ display: "block", maxWidth: "100%", height: "auto", cursor: supportedPage ? "crosshair" : "not-allowed" }} />{placements.filter(mark => mark.page === page).map((mark, i) => <img key={i} src={mark.image} alt="已放置内容" style={{ position: "absolute", left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, width: `${Math.min(mark.width / pageWidth, 1 - mark.x) * 100}%`, pointerEvents: "none" }} />)}</div>
    {placements.map((mark, index) => <div key={index}>第 {mark.page} 页：<label>横向 % <input type="number" min="0" max="99" value={Math.round(mark.x * 100)} onChange={e => setPlacements(p => p.map((m, i) => i === index ? { ...m, x: Math.max(0, Math.min(0.99, Number(e.target.value) / 100)) } : m))} /></label><label>纵向 % <input type="number" min="0" max="99" value={Math.round(mark.y * 100)} onChange={e => setPlacements(p => p.map((m, i) => i === index ? { ...m, y: Math.max(0, Math.min(0.99, Number(e.target.value) / 100)) } : m))} /></label><label>宽度 pt <input type="number" min="10" max="500" value={mark.width} onChange={e => setPlacements(p => p.map((m, i) => i === index ? { ...m, width: Math.max(10, Math.min(500, Number(e.target.value) || 10)) } : m))} /></label><button type="button" onClick={() => setPlacements(p => p.filter((_, i) => i !== index))}>删除</button></div>)}
    <p>已放置 {placements.length} 项</p><button type="button" disabled={busy || !placements.length} onClick={() => setPlacements(p => p.slice(0, -1))}>撤销放置</button>
    {fields.length > 0 && <label><input type="checkbox" checked={flattenFields} disabled={busy} onChange={e => setFlattenFields(e.target.checked)}/> 另存时扁平化表单字段</label>}
    <button type="button" disabled={busy || !doc || (!placements.length && !Object.keys(values).length && !(flattenFields && fields.length))} onClick={() => void save()}>另存新 PDF</button>
    </fieldset>
    {message && <p role="status">{message}</p>}
  </aside>;
}
