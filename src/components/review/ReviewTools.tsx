import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { colors, isMarkup, kinds, strokes, type Mark, type ReviewTool } from "../../modules/annotation/reviewModel";
import { STAMP_TEMPLATES } from "../../modules/annotation/stamps";
import { X } from "../layout/MatrixIcons";
import { markIcons, Pointer, Erase, Notes, Save, Undo, Redo, Trash, Copy, ReviewPen, PageGrid } from "./ReviewIcons";
import { useCurrentReview } from "./useReview";

const tools = { ...kinds, pointer: "选择与移动", eraser: "橡皮擦" };
const icons = { ...markIcons, pointer: Pointer, eraser: Erase };
const shapes = ["rectangle", "ellipse", "line", "arrow", "double-arrow"] as const;
const markup = ["highlight", "underline", "strikeout"] as const;

function Palette({ chosen, onChange, ink = false, label = "批注颜色" }: {
  chosen: string; onChange: (value: string) => void; ink?: boolean; label?: string;
}) {
  return <div className="review-palette" role="group" aria-label={label}>
    {(ink ? strokes : colors).map(([value, name]) => <button type="button" key={value} aria-label={name}
      title={name} aria-pressed={value === chosen} onClick={() => onChange(value)}>
      <span aria-hidden="true" style={{ backgroundColor: value }}/>
    </button>)}
  </div>;
}

export type DocumentWorkflow = "ocr" | "images" | "forms";

export function ReviewModes({ workflow, onWorkflow, blocked = false }: {
  workflow?: DocumentWorkflow | null;
  onWorkflow?: (mode: DocumentWorkflow) => void;
  blocked?: boolean;
} = {}) {
  const r = useCurrentReview();
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!toolsOpen) return;
    const dismiss = (e: PointerEvent) => { if (!toolsRef.current?.contains(e.target as Node)) setToolsOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setToolsOpen(false); };
    window.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", dismiss, true); window.removeEventListener("keydown", key, true); };
  }, [toolsOpen]);
  return <div className="review-modes" role="group" aria-label="文档工具">
    <button type="button" className="compact-button" aria-label="批注" title="批注工具（⌘⇧A）" aria-pressed={r.enabled}
      onClick={r.toggle} disabled={!r.journal.ready || !!workflow || blocked}><ReviewPen size={16}/><span>批注</span></button>
    <button type="button" className="compact-button" aria-label="批注汇总" title="批注汇总" aria-pressed={r.summary}
      onClick={r.toggleSummary} disabled={!!workflow || blocked}><Notes size={16}/><span>汇总</span></button>
    <button type="button" className="compact-button" aria-label="页面整理" title="页面整理（⌘⇧P）"
      data-dirty={r.boardDirty} onClick={r.openBoard} disabled={!!workflow || blocked}><PageGrid size={15}/><span>整理</span></button>
    {onWorkflow && <div className="workflow-launcher" ref={toolsRef}>
      <button type="button" className="compact-button" aria-label="更多文档工具" title="扫描识别、图片导出、填写签名" aria-expanded={toolsOpen}
        aria-pressed={!!workflow} onClick={() => setToolsOpen(v => !v)}><PageGrid size={16}/><span>工具</span></button>
      {toolsOpen && <div className="workflow-launcher__menu" role="group" aria-label="更多文档工具">
        {[["ocr","扫描与 OCR","识别文字 · 清理扫描件"],["images","导出为图片","PNG / JPEG"],["forms","填写与签名","表单 · 签名"]].map(([id,label,hint]) =>
          <button key={id} type="button" aria-pressed={workflow === id} onClick={() => { setToolsOpen(false); onWorkflow(id as DocumentWorkflow); }}>
            <strong>{label}</strong><small>{hint}</small>
          </button>)}
      </div>}
    </div>}
  </div>;
}

function Tool({ id, caption }: { id: ReviewTool; caption?: string }) {
  const r = useCurrentReview();
  const Icon = icons[id];
  const name = tools[id];
  return <button type="button" aria-label={name} title={name + (id === "highlight" ? "（⌘⇧H）" : "")}
    aria-pressed={r.tool === id} onClick={() => r.choose(r.tool === id ? "pointer" : id)}>
    <Icon size={17}/>{caption && <span>{caption}</span>}
  </button>;
}

export function ReviewBar() {
  const r = useCurrentReview();
  const { journal: j, tool, style } = r;
  if (!r.enabled) return null;
  const pen = tool === "underline" || tool === "strikeout";
  const stroke = !isMarkup(tool) && !["pointer", "note", "eraser"].includes(tool);
  return <div role="toolbar" aria-label="批注工具" className="review-bar review-ui">
    <div className="review-tools">
      <Tool id="pointer"/>
      <i/>
      <Tool id="highlight" caption="高亮"/>
      <Tool id="underline"/>
      <Tool id="strikeout"/>
      <i/>
      <Tool id="ink"/>
      <Tool id="eraser"/>
      <Tool id="textbox"/>
      <Tool id={r.shapes ? tool : "rectangle"} caption="形状"/>
      <Tool id="note" caption="便笺"/>
      <Tool id="stamp"/>
      <i/>
      {!r.shapes && tool !== "eraser" && <Palette chosen={pen ? r.pen : stroke ? style.color : r.marker}
        ink={pen || stroke} onChange={v => pen ? r.setPen(v) : stroke ? r.setStyle({ ...style, color: v }) : r.setMarker(v)} />}
      {tool === "stamp" && <select aria-label="图章内容" value={style.stamp}
        onChange={e => r.setStyle({ ...style, stamp: e.target.value as typeof style.stamp })}>
        {(["reviewed", "important", "todo", "evidence"] as const).map(id =>
          <option key={id} value={id}>{STAMP_TEMPLATES[id].label}</option>)}
      </select>}
      {(tool === "ink" || tool === "textbox") && <select aria-label={tool === "ink" ? "笔宽" : "字号"}
        value={tool === "ink" ? style.width : style.size}
        onChange={e => r.setStyle({ ...style, [tool === "ink" ? "width" : "size"]: Number(e.target.value) })}>
        {(tool === "ink" ? [1, 2, 3, 4, 5, 6, 7, 8] : [10, 12, 14, 16, 20, 24]).map(v =>
          <option key={v} value={v}>{v} pt</option>)}
      </select>}
    </div>
    <div className="review-actions">
      {(!!j.local.length || j.unsaved) && <small>{j.error ? "仅本次" : "本机已存"} · {j.local.length}</small>}
      <button type="button" aria-label="撤销批注" title="撤销批注（⌘Z）" disabled={!j.undo} onClick={() => r.history("undo")}><Undo/></button>
      <button type="button" aria-label="重做批注" title="重做批注（⌘⇧Z）" disabled={!j.redo} onClick={() => r.history("redo")}><Redo/></button>
      <i/>
      <button type="button" aria-label="另存批注副本" title="保留可识别的 PDF 批注（⌘S）" className="accent"
        disabled={(!j.local.length && !j.unsaved) || r.busy} onClick={() => void r.output("copy")}><Save/>另存副本</button>
      <button type="button" onClick={r.toggle}>完成</button>
    </div>
  </div>;
}

export function ShapeProperties() {
  const r = useCurrentReview();
  const { tool, style: p, setStyle: set } = r;
  const Icon = icons[tool];
  const filled = tool === "rectangle" || tool === "ellipse";
  return <aside aria-label="形状工具" className="shape-controls review-ui">
    <header><strong>形状工具</strong><button type="button" title="关闭形状工具" aria-label="关闭形状工具"
      onClick={() => r.choose("pointer")}><X/></button></header>
    <div className="shape-preview" style={{ color: p.color }}>
      <svg viewBox="0 0 140 80" aria-hidden="true"><g opacity={p.opacity} fill={p.fill || "none"} stroke={p.color}
        strokeWidth={p.width} strokeDasharray={p.dashed ? "5 3" : undefined}>
        {tool === "rectangle" ? <rect x="26" y="12" width="88" height="56" /> :
          tool === "ellipse" ? <ellipse cx="70" cy="40" rx="44" ry="29" /> :
            <><path d="M24 60L116 20"/>{tool !== "line" && <path d="M97 18L116 20L104 36" strokeDasharray="none" fill="none"/>}
              {tool === "double-arrow" && <path d="M36 44L24 60L43 62" strokeDasharray="none" fill="none"/>}</>}
      </g></svg>
    </div>
    <div className="review-tools">{shapes.map(id => <Tool key={id} id={id}/>)}</div>
    <label>线宽 <span>{p.width} pt</span>
      <input aria-label="线宽" type="range" min="1" max="8" value={p.width} onChange={e => set({ ...p, width: +e.target.value })}/>
    </label>
    <div className="review-tools">
      <button type="button" aria-pressed={!p.dashed} onClick={() => set({ ...p, dashed: false })}>实线</button>
      <button type="button" aria-pressed={p.dashed} onClick={() => set({ ...p, dashed: true })}>虚线</button>
    </div>
    <label>不透明度 <span>{Math.round(p.opacity * 100)}%</span>
      <input aria-label="不透明度" type="range" min="10" max="100" step="5" value={Math.round(p.opacity * 100)}
        onChange={e => set({ ...p, opacity: +e.target.value / 100 })}/>
    </label>
    <p>边框颜色</p>
    <Palette ink chosen={p.color} onChange={color => set({ ...p, color })} label="边框颜色"/>
    {filled && <>
      <p>填充颜色</p>
      <div className="review-tools">
        <button className="shape-no-fill" type="button" aria-pressed={!p.fill} title="无填充"
          aria-label="无填充" onClick={() => set({ ...p, fill: "" })}><X size={13}/></button>
        <Palette chosen={p.fill} onChange={fill => set({ ...p, fill })} label="填充颜色"/>
      </div>
    </>}
    <footer><Icon/> 拖动画出{kinds[tool as Mark["type"]]}</footer>
  </aside>;
}

function Float({ x, y, label, children }: { x: number; y: number; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const layout = () => {
      const { width, height } = el.getBoundingClientRect();
      el.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, x - width / 2)) + "px";
      el.style.top = Math.max(8, Math.min(window.innerHeight - height - 8, y > height + 88 ? y - height - 12 : y + 24)) + "px";
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(el);
    window.addEventListener("resize", layout);
    return () => { observer.disconnect(); window.removeEventListener("resize", layout); };
  }, [x, y]);
  return <div className="review-pop review-ui" role="group" aria-label={label} ref={ref}
    onMouseDown={e => { if ((e.target as Element).closest("button")) e.preventDefault(); }}>{children}</div>;
}

export function PendingClose({ stay, close }: { stay: () => void; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label="保护未保存的批注" className="review-close review-ui"
    onCancel={e => { e.preventDefault(); stay(); }}>
    <strong>本机批注未能保存</strong>
    <p>关闭会丢失当前窗口的修改。请确认需要的批注已经另存到副本。</p>
    <div className="review-actions">
      <button type="button" className="danger" onClick={close}>放弃本次修改并关闭</button>
      <button type="button" autoFocus className="primary" onClick={stay}>返回阅读</button>
    </div>
  </dialog>;
}

export function ReviewPopup() {
  const r = useCurrentReview();
  const { pick, pop } = r;
  if (!r.available) return null;
  if (pick) return <Float x={pick.x} y={pick.y} label="选文工具">
    <div className="review-tools">
      {markup.map(type => {
        const Icon = markIcons[type];
        return <button key={type} type="button" title={kinds[type]} aria-label={kinds[type]}
          onClick={() => r.selectText(type)}><Icon/>{kinds[type]}</button>;
      })}
      <i/>
      <button type="button" onClick={() => r.selectText("highlight", pick, r.marker, true)}><Notes/>加批注</button>
      <button type="button" aria-label="复制选文" title="复制选文" onClick={async () => {
        try {
          await navigator.clipboard.writeText(pick.pages.map(p => p.quote).join("\n"));
          r.dismiss();
          r.tell("已复制选文");
        } catch { r.tell("无法自动复制，可按 ⌘C 或 Ctrl+C 复制选区。", true); }
      }}><Copy size={15}/></button>
    </div>
    <Palette chosen={r.marker} onChange={c => { r.setMarker(c); r.selectText("highlight", pick, c); }}/>
  </Float>;
  if (!pop) return null;
  const { mark: m, editing } = pop;
  const required = m.type === "note" || m.type === "textbox";
  const ink = m.type !== "highlight" && m.type !== "note";
  const label = kinds[m.type] + " · 第 " + (m.pageIndex + 1) + " 页";
  return <Float x={pop.x} y={pop.y} label="批注详情">
    <header><strong><b style={{ background: editing ? r.editColor : m.color }}/>{label}</strong>
      {m.embedded && <small>原文档 · 只读</small>}
      <button type="button" title="关闭" aria-label="关闭批注详情" onClick={r.dismiss}><X size={13}/></button></header>
    {m.quote && <blockquote>{m.quote}</blockquote>}
    {editing ? <>
      <textarea autoFocus spellCheck={false} value={r.value} aria-label="批注内容" placeholder={m.type === "textbox" ? "输入纸面文字" : "写下批注…"}
        onChange={e => r.setValue(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            r.saveComment();
          }
        }}/>
      <Palette chosen={r.editColor} ink={ink} onChange={r.setEditColor}/>
      {r.overflow && <p role="alert">文字超出页面，请缩短或转为便笺保留全文。</p>}
      <div className="review-actions">
        {!pop.create && <button type="button" className="danger" onClick={() => r.remove(m)}><Trash size={14}/>删除</button>}
        <button type="button" onClick={r.dismiss}>取消</button>
        {r.overflow ? <button type="button" className="primary" disabled={!r.value.trim()} onClick={r.asNote}>转为便笺</button>
          : <button type="button" className="primary" disabled={required && !r.value.trim()} onClick={r.saveComment}>保存批注</button>}
      </div>
    </> : <>
      {m.content && <p>{m.content}</p>}
      {!m.embedded && <div className="review-actions">
        <Palette chosen={m.color} ink={ink}
          onChange={color => r.commit([{ ...m, color }])} />
        <button type="button" onClick={() => r.inspect(m, pop, true)}>{m.content ? "编辑" : "加备注"}</button>
        <button type="button" className="danger" aria-label="删除批注" title="删除批注" onClick={() => r.remove(m)}><Trash size={15}/></button>
      </div>}
    </>}
  </Float>;
}
