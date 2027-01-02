import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { colors, kinds, strokes, type ReviewTool } from "../../modules/annotation/reviewModel";
import { STAMP_TEMPLATES } from "../../modules/annotation/stamps";
import { propertyKeys, REVIEW_FONT_SIZES, REVIEW_STAMP_CHOICES } from "../../modules/annotation/reviewProperties";
import { commandControlProps, type AppCommandId } from "../../shared/app/commands";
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
      title={name} aria-pressed={value.toUpperCase() === chosen.toUpperCase()} onClick={() => onChange(value)}>
      <span aria-hidden="true" style={{ backgroundColor: value }}/>
    </button>)}
  </div>;
}

export type DocumentWorkflow = "ocr" | "images" | "forms";

export function ReviewModes({ workflow, onWorkflow, blocked = false, hasDocument = false, navigationInToolbar = false, primaryModes }: {
  workflow?: DocumentWorkflow | null;
  onWorkflow?: (mode: DocumentWorkflow) => void;
  blocked?: boolean;
  hasDocument?: boolean;
  navigationInToolbar?: boolean;
  primaryModes?: { blocked: boolean; workflowBlocked: boolean; onAnnotate: () => void };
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
  if (primaryModes) {
    const mode = r.enabled && !workflow ? "mode-annotate" : workflow === "images" ? "mode-export" :
      workflow === "forms" ? "mode-forms" : workflow === "ocr" ? "mode-ocr" : null;
    const entries: ReadonlyArray<{ id: AppCommandId; label: string; activate?: () => void }> = [
      { id: "mode-annotate", label: "批注", activate: primaryModes.onAnnotate },
      { id: "mode-edit", label: "编辑" },
      { id: "mode-export", label: "导出", activate: () => onWorkflow?.("images") },
      { id: "mode-forms", label: "填写和签名", activate: () => onWorkflow?.("forms") },
      { id: "mode-ocr", label: "扫描和文本识别", activate: () => onWorkflow?.("ocr") },
    ];
    return <div className="review-modes review-modes--primary" role="group" aria-label="文档工作模式">
      <div className="review-mode-entries" role="group" aria-label="一级模式">
        {entries.map(({ id, label, activate }) => {
          const control = commandControlProps(id, { hasDocument, canAnnotate: r.journal.ready,
            busy: primaryModes.blocked || (id !== "mode-annotate" && primaryModes.workflowBlocked) });
          return <button key={id} type="button" className="compact-button" {...control}
            disabled={control.disabled || !activate} aria-pressed={mode === id} aria-label={label}
            title={id === "mode-edit" ? "编辑功能尚未接通" : label}
            onClick={() => { if (!control.disabled) activate?.(); }}>{label}</button>;
        })}
      </div>
      <button type="button" className="compact-button" aria-label="批注汇总" title="批注汇总" aria-pressed={r.summary}
        onClick={r.toggleSummary} disabled={!!workflow || blocked || primaryModes.blocked}><Notes size={16}/><span>汇总</span></button>
    </div>;
  }
  return <div className="review-modes" role="group" aria-label="文档工具">
    <button type="button" className="compact-button" aria-label="批注" title="批注工具（⌘⇧A）" aria-pressed={r.enabled}
      onClick={r.toggle} disabled={!r.journal.ready || !!workflow || blocked}><ReviewPen size={16}/><span>批注</span></button>
    <button type="button" className="compact-button" aria-label="批注汇总" title="批注汇总" aria-pressed={r.summary}
      onClick={r.toggleSummary} disabled={!!workflow || blocked}><Notes size={16}/><span>汇总</span></button>
    {!navigationInToolbar && <button type="button" className="compact-button" aria-label="页面整理" title="页面整理（⌘⇧P）"
      data-dirty={r.boardDirty} onClick={r.openBoard} disabled={!!workflow || blocked}><PageGrid size={15}/><span>整理</span></button>}
    {onWorkflow && <div className="workflow-launcher" ref={toolsRef}>
      <button type="button" className="compact-button" aria-label="更多文档工具" title="扫描识别、图片导出、填写签名" aria-expanded={toolsOpen}
        aria-pressed={!!workflow} {...commandControlProps("document-tools", { hasDocument, canOpenTools: !!onWorkflow })} onClick={() => setToolsOpen(v => !v)}><PageGrid size={16}/><span>工具</span></button>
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
  const { journal: j, tool } = r;
  if (!r.enabled) return null;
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
      <select aria-label="选择形状工具" title="形状工具" value={r.shapes ? tool : ""}
        onChange={e => r.choose(e.target.value as ReviewTool)}>
        <option value="" disabled>形状</option>
        {shapes.map(id => <option key={id} value={id}>{kinds[id]}</option>)}
      </select>
      <Tool id="note" caption="便笺"/>
      <Tool id="stamp"/>
    </div>
    <div className="review-actions">
      {(!!j.local.length || j.unsaved) && <small>{j.error ? "仅本次" : "本机已存"} · {j.local.length}</small>}
      <button type="button" aria-label="撤销批注" title="撤销批注（⌘Z）" disabled={!j.undo || r.pendingDraft} onClick={() => r.history("undo")}><Undo/></button>
      <button type="button" aria-label="重做批注" title="重做批注（⌘⇧Z）" disabled={!j.redo || r.pendingDraft} onClick={() => r.history("redo")}><Redo/></button>
      <i/>
      <button type="button" aria-label="另存批注副本" title="保留可识别的 PDF 批注（⌘S）" className="accent"
        disabled={(!j.local.length && !j.unsaved) || r.busy || r.pendingDraft} onClick={() => void r.output("copy")}><Save/>另存副本</button>
      <button type="button" onClick={r.toggle}>完成</button>
    </div>
  </div>;
}

export function ReviewPropertyPanel({ collapsed, onCollapse }: { collapsed: boolean; onCollapse: () => void }) {
  const r = useCurrentReview();
  const { propertyType: type, properties: p, setProperties: set } = r;
  if (!type || !p) return null;
  const keys = propertyKeys(type);
  const selected = r.selected;
  const readOnly = !!selected?.embedded;
  const editing = !!r.pop?.editing;
  const isCreate = !!r.pop?.create;
  const required = type === "note" || type === "textbox";
  const ink = type !== "highlight" && type !== "note";
  const strokeLabel = ["rectangle", "ellipse", "line", "arrow", "double-arrow"].includes(type) ? "边框颜色" : "颜色";
  const stampEditable = !selected || (REVIEW_STAMP_CHOICES.some(id => id === selected.stamp?.name) && !selected.stamp?.image);
  const optionsWithCurrent = (options: readonly number[], current?: number) =>
    current !== undefined && !options.includes(current) ? [current, ...options] : options;
  const scope = isCreate ? "新建批注草稿" : selected ? readOnly ? "原文档批注 · 只读" : "已选批注" : "新建批注默认值";
  const title = kinds[type] + (selected ? " · 第 " + (selected.pageIndex + 1) + " 页" : "");
  return <aside aria-label="批注属性" className="review-properties review-ui" data-collapsed={collapsed}>
    <header><strong>{collapsed ? "属性" : "批注属性"}</strong>
      <button type="button" aria-label={collapsed ? "展开批注属性" : "折叠批注属性"} title={collapsed ? "展开" : "折叠"}
        aria-expanded={!collapsed} aria-controls="review-property-content" onClick={onCollapse}>{collapsed ? "›" : "‹"}</button>
      {!collapsed && <button type="button" aria-label="关闭批注属性" title="关闭属性" onClick={r.closeProperties}><X/></button>}
    </header>
    <div className="review-property-content" id="review-property-content" hidden={collapsed}>{!collapsed && <>
      <p className="review-property-scope">{scope}</p>
      <h3>{title}</h3>
      {selected?.quote && <blockquote>{selected.quote}</blockquote>}
      {readOnly ? <>
        <p role="status">原文档内的批注不会被修改。</p>
        <p>颜色：{selected.color}</p>
        {selected.opacity !== undefined && <p>不透明度：{Math.round(selected.opacity * 100)}%</p>}
        {selected.style?.strokeWidth !== undefined && <p>线宽：{selected.style.strokeWidth} pt</p>}
        {selected.style?.fontSize !== undefined && <p>字号：{selected.style.fontSize} pt</p>}
        {selected.stamp?.label && <p>图章内容：{selected.stamp.label}</p>}
      </> : <>
        <p>{strokeLabel} <small>{p.color}</small></p>
        <Palette ink={ink} chosen={p.color} onChange={color => set({ color })} label={strokeLabel}/>
        {keys.includes("strokeWidth") && <label>线宽
          <select aria-label="线宽" value={p.strokeWidth} onChange={e => set({ strokeWidth: Number(e.target.value) })}>
            {optionsWithCurrent([1, 2, 3, 4, 5, 6, 7, 8], p.strokeWidth).map(v =>
              <option key={v} value={v}>{v} pt</option>)}
          </select>
        </label>}
        {keys.includes("strokeStyle") && <div className="review-tools" role="group" aria-label="线型">
          <button type="button" aria-pressed={p.strokeStyle === "solid"} onClick={() => set({ strokeStyle: "solid" })}>实线</button>
          <button type="button" aria-pressed={p.strokeStyle === "dashed"} onClick={() => set({ strokeStyle: "dashed" })}>虚线</button>
        </div>}
        {keys.includes("opacity") && <label>不透明度 <span>{Math.round((p.opacity ?? 1) * 100)}%</span>
          <input aria-label="不透明度" type="range" min="10" max="100" step="5" value={Math.round((p.opacity ?? 1) * 100)}
            onChange={e => set({ opacity: Number(e.target.value) / 100 })}/>
        </label>}
        {keys.includes("fillColor") && <>
          <p>填充颜色</p>
          <div className="review-tools"><button className="shape-no-fill" type="button" aria-pressed={!p.fillColor}
            title="无填充" aria-label="无填充" onClick={() => set({ fillColor: "" })}><X size={13}/></button>
            <Palette chosen={p.fillColor ?? ""} onChange={fillColor => set({ fillColor })} label="填充颜色"/></div>
        </>}
        {keys.includes("fontSize") && <label>字号
          <select aria-label="字号" value={p.fontSize} onChange={e => set({ fontSize: Number(e.target.value) })}>
            {optionsWithCurrent(REVIEW_FONT_SIZES, p.fontSize).map(v => <option key={v} value={v}>{v} pt</option>)}
          </select>
        </label>}
        {keys.includes("stampName") && (stampEditable ? <label>图章内容
          <select aria-label="图章内容" value={p.stampName} onChange={e => {
            const stampName = REVIEW_STAMP_CHOICES.find(id => id === e.target.value);
            if (stampName) set({ stampName });
          }}>
            {REVIEW_STAMP_CHOICES.map(id => <option key={id} value={id}>{STAMP_TEMPLATES[id].label}</option>)}
          </select>
        </label> : <p>原有图章内容：{selected?.stamp?.label ?? "未记录"}（保留原模板）</p>)}
      </>}
      {editing ? <>
        <textarea autoFocus spellCheck={false} value={r.value} aria-label="批注内容"
          placeholder={type === "textbox" ? "输入纸面文字" : "写下批注…"} onChange={e => r.setValue(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
            e.preventDefault(); r.saveProperties();
          } }}/>
      </> : selected?.content && <p>{selected.content}</p>}
      {r.overflow && <p role="alert">文字无法按当前字号完整放入页面。请缩小字号、缩短文字或取消修改。</p>}
      {!readOnly && selected && <footer className="review-actions">
        {r.pendingDraft ? <>
          <button type="button" onClick={r.dismiss}>取消修改</button>
          {editing && r.overflow && !!r.value.trim() && <button type="button" onClick={r.asNote}>转为便笺</button>}
          <button type="button" className="primary" disabled={r.overflow || (!!editing && required && !r.value.trim())}
            onClick={r.saveProperties}>{editing ? "保存批注" : "保存属性"}</button>
        </> : <>
          <button type="button" onClick={() => r.inspect(selected, { x: 0, y: 0 }, true)}>{type === "textbox" ? "编辑文字" : type === "note" ? "编辑便笺" : selected.content ? "编辑备注" : "加备注"}</button>
          <button type="button" className="danger" aria-label="删除批注" onClick={() => r.remove(selected)}><Trash size={15}/></button>
        </>}
      </footer>}
      {!selected && <p className="review-property-scope">仅影响之后新建的批注，不修改已有标记。</p>}
    </>} </div>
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
  const { pick } = r;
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
  </Float>;
  return null;
}

export type WorkflowFocusTarget = "images" | "forms" | "ocr" | "crop";
export function DocumentWorkflowBar({ workflow, ready, blocked, onFocus }: {
  workflow: DocumentWorkflow; ready: boolean; blocked: boolean; onFocus: (target: WorkflowFocusTarget) => void;
}) {
  const tools: ReadonlyArray<{ label: string; target?: WorkflowFocusTarget; unavailable?: string }> =
    workflow === "images" ? [
      { label: "页面图片", target: "images" },
      { label: "填写结果另存", unavailable: "请在填写和签名面板另存" },
      { label: "批注扁平化", unavailable: "请在批注汇总里确认另存" },
      { label: "文本层", unavailable: "请在扫描和文本识别面板生成文本层" },
    ] : workflow === "forms" ? [
      { label: "表单字段", target: "forms" },
      { label: "文字签名", unavailable: "请在右侧填写和签名面板选择文字" },
      { label: "图形签名", unavailable: "请在右侧填写和签名面板选择签名" },
      { label: "扁平化另存", unavailable: "请在右侧面板确认另存时的扁平化选项" },
    ] : [
      { label: "增强扫描", unavailable: "增强扫描独立入口尚未接通" },
      { label: "裁剪", target: "crop" },
      { label: "方向校正", unavailable: "方向校正独立入口尚未接通" },
      { label: "识别文本", target: "ocr" },
    ];
  return <div role="toolbar" aria-label="当前模式工具" className="review-bar review-ui document-workflow-bar">
    <div className="review-tools">{tools.map(({ label, target, unavailable }) =>
      <button key={label} type="button" disabled={!ready || blocked || !target} aria-label={unavailable ? label + "（" + unavailable + "）" : label} title={unavailable ?? ("定位" + label + "设置")}
        onClick={() => { if (target && ready && !blocked) onFocus(target); }}>{label}</button>)}</div>
  </div>;
}
