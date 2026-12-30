import { useMemo, useState } from "react";
import { searchAnnotations } from "../../modules/annotation/search";
import { pageGroups } from "../../modules/annotation-summary/service/reviewDigest";
import { colors, kinds, strokes, type Mark } from "../../modules/annotation/reviewModel";
import { Search, X } from "../layout/MatrixIcons";
import { Export, Notes, ReviewPen, Save, Trash, markIcons } from "./ReviewIcons";
import { useCurrentReview } from "./useReview";

export function ReviewSummary() {
  const r = useCurrentReview();
  const { journal: j, reader } = r;
  const count = reader.state.document?.pageCount ?? 0;
  const { query: [query, setQuery], color: [color, setColor], type: [type, setType] } = r.filters;
  const [choice, setChoice] = useState<"export" | "flat" | null>(null);
  const filtered = useMemo(() => {
    const result = searchAnnotations(j.all, { color, types: type ? [type as Mark["type"]] : undefined });
    if (!query.trim()) return result;
    const found = new Set(searchAnnotations(result, { query }).map(m => m.id));
    return result.filter(m => found.has(m.id) || kinds[m.type].includes(query.trim()));
  }, [j.all, color, type, query]);
  const groups = useMemo(() => pageGroups(filtered), [filtered]);
  const types = [...new Set(j.all.map(m => m.type))];
  const palette = [...new Set(j.all.map(m => m.color))];
  const scanning = j.scanned < count;
  const limited = !!(color || type || query.trim());
  function reset() { setQuery(""); setType(""); setColor(""); }
  return <section className="review-summary review-ui" aria-label="批注汇总">
    <header><strong>批注汇总</strong>
      <small>{limited ? filtered.length + " / " : ""}{j.all.length} 条</small>
      {limited && <button type="button" onClick={reset}>清除筛选</button>}
    </header>
    <div className="review-filter">
      <label><Search size={14}/><input type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="搜索摘录和备注" aria-label="搜索批注"/></label>
      <div>
        <select aria-label="批注类型" value={type} onChange={e => setType(e.target.value)}>
          <option value="">全部类型</option>
          {[...new Set([...types, ...(type ? [type as Mark["type"]] : [])])].map(id => <option value={id} key={id}>{kinds[id]}</option>)}
        </select>
        <select aria-label="筛选颜色" value={color} onChange={e => setColor(e.target.value)}>
          <option value="">全部颜色</option>
          {[...new Set([...palette, ...(color ? [color] : [])])].map(v =>
            <option key={v} value={v}>{[...colors, ...strokes].find(([c]) => c === v)?.[1] ?? v}</option>)}
        </select>
      </div>
    </div>
    {scanning && <small role="status">查找原文批注 · {j.scanned} / {count} 页</small>}
    {!!j.failed && <small role="alert">{j.failed} 页无法读取，以下为已读批注。</small>}
    <div className="review-list">
      {groups.map(({ pageIndex, marks }) => <section key={pageIndex}>
        <h3>第 {pageIndex + 1} 页 <span>{marks.length}</span></h3>
        {marks.map(m => {
          const Icon = markIcons[m.type];
          const label = kinds[m.type];
          const text = m.quote || m.stamp?.label || m.content;
          return <article key={m.id} data-selected={r.activeId === m.id}>
            <button type="button" className="review-entry" aria-label={"定位第 " + (pageIndex + 1) + " 页" + label + " " + (text ?? "")}
              title="跳转到批注" onClick={() => void r.visit(m)}>
              <b style={{ backgroundColor: m.color }}/>
              <span><Icon size={13}/>{label}{m.embedded && <small>原文档</small>}</span>
              {m.quote && <q>{m.quote}</q>}
              {m.stamp?.label && <em>{m.stamp.label}</em>}
              {m.content && <p>{m.content}</p>}
            </button>
            <div className="review-entry-actions">
              <button type="button" aria-label={m.embedded ? "查看原文档批注" : "编辑批注"} title={m.embedded ? "只读详情" : "编辑备注"}
                onClick={event => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  r.inspect(m, { x: rect.right + 140, y: rect.top }, !m.embedded);
                }}>{m.embedded ? <Notes size={14}/> : <ReviewPen size={14}/>}</button>
              {!m.embedded && <button type="button" className="danger" aria-label="删除批注" title="删除（可撤销）"
                onClick={() => r.remove(m)}><Trash size={13}/></button>}
            </div>
          </article>;
        })}
      </section>)}
      {!groups.length && !scanning && <div className="review-empty">
        <Notes size={30}/>
        <strong>{limited ? "没有匹配的批注" : "还没有批注"}</strong>
        {limited ? <button type="button" onClick={reset}>显示全部</button> :
          <p>选中原文即可高亮，<br/>也可以在纸面上添加便笺。</p>}
      </div>}
    </div>
    {(!!j.local.length || j.unsaved || !!filtered.length || j.undo || j.redo) && <footer>
      {choice && <div className="review-export" role="group" aria-label="输出选项">
        <header><strong>{choice === "flat" ? "将本机批注印入页面" : "导出 " + filtered.length + " 条批注"}</strong>
          <button type="button" title="取消" aria-label="取消导出" onClick={() => setChoice(null)}><X size={13}/></button></header>
        {choice === "flat" ? <>
          <p>本机标记将固定在新 PDF 中。便笺只印图标，备注全文请另导出汇总。原件和本机草稿保留。</p>
          <button type="button" className="primary" disabled={!j.local.length || r.busy} onClick={() => { setChoice(null); void r.output("flat"); }}>确认另存</button>
        </> : <>
          <p>{limited ? "仅包含当前筛选结果" : "按原文页码排列，保留完整摘录和备注"}</p>
          {(["pdf", "md"] as const).map(id => <button key={id} type="button" disabled={!filtered.length || r.busy || scanning}
            onClick={() => { setChoice(null); void r.output(id, filtered); }}>{id === "pdf" ? "PDF 汇总" : "Markdown 汇总"}</button>)}
        </>}
      </div>}
      <div className="review-actions">
        {!!filtered.length && <button type="button" className="accent" disabled={r.busy || scanning}
          onClick={() => setChoice(choice === "export" ? null : "export")}><Export size={14}/>导出汇总</button>}
        {!!j.local.length && <button type="button" disabled={r.busy} title="将本机批注印入页面"
          onClick={() => setChoice(choice === "flat" ? null : "flat")}>印入页面</button>}
        {!r.enabled && j.undo && <button type="button" onClick={() => r.history("undo")}>撤销</button>}
        {!r.enabled && j.redo && <button type="button" onClick={() => r.history("redo")}>重做</button>}
      </div>
      {(!!j.local.length || j.unsaved) && <button type="button" className="primary" disabled={r.busy} onClick={() => void r.output("copy")}>
        <Save size={15}/>另存批注副本</button>}
    </footer>}
  </section>;
}
