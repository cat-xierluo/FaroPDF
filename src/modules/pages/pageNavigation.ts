import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString,
  type PDFDocument, type PDFObject, type PDFPage,
} from "pdf-lib";

const key = PDFName.of;
const dict = (obj?: PDFObject) => obj instanceof PDFDict ? obj : undefined;
const nameOf = (obj?: PDFObject) =>
  obj instanceof PDFName || obj instanceof PDFString || obj instanceof PDFHexString ? obj.decodeText() : undefined;

/** 只解析所属输入的名称树。同名目标在不同输入之间不能串页。 */
function names(doc: PDFDocument) {
  const byName = new Map<string, PDFObject>();
  const legacy = dict(doc.catalog.lookup(key("Dests")));
  for (const [name] of legacy?.entries() ?? []) {
    const value = legacy?.lookup(name);
    if (value) byName.set(name.decodeText(), value);
  }
  const root = dict(doc.catalog.lookup(key("Names")))?.lookup(key("Dests"));
  const stack = [root], seen = new Set<PDFDict>();
  while (stack.length) {
    const node = dict(stack.pop());
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const kids = node.lookup(key("Kids"));
    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size(); i++) stack.push(kids.lookup(i));
    }
    const pairs = node.lookup(key("Names"));
    if (!(pairs instanceof PDFArray)) continue;
    for (let i = 0; i + 1 < pairs.size(); i += 2) {
      const name = nameOf(pairs.lookup(i)), value = pairs.lookup(i + 1);
      if (name && value) byName.set(name, value);
    }
  }
  return byName;
}

export interface OutlineBranch {
  title: string;
  dest?: PDFArray;
  children: OutlineBranch[];
  expanded: boolean;
}

export function bindPageNavigation(input: PDFDocument, output: PDFDocument,
  copies: { page: PDFPage; source: PDFPage }[]) {
  const mapping = new Map<PDFRef, PDFRef>();
  for (const { page, source } of copies) {
    if (!mapping.has(source.ref)) mapping.set(source.ref, page.ref);
  }
  let targets: ReturnType<typeof names> | undefined;
  function destination(item: PDFDict, instance?: { page: PDFPage; source: PDFPage }) {
    const action = dict(item.lookup(key("A")));
    let value = item.lookup(key("Dest")) ??
      (action?.get(key("S")) === key("GoTo") ? action.lookup(key("D")) : undefined);
    const name = nameOf(value);
    if (name) value = (targets ??= names(input)).get(name);
    if (value instanceof PDFDict) value = value.lookup(key("D"));
    if (!(value instanceof PDFArray) || value.size() < 2) return;
    const source = value.get(0);
    if (!(source instanceof PDFRef)) return;
    const target = instance && source === instance.source.ref ? instance.page.ref : mapping.get(source);
    if (!target) return;
    // 只复制视图参数，不递归复制指向的旧页面。重复页的自链接仍指向它自己。
    const mode = value.lookup(1);
    if (!(mode instanceof PDFName) || !/^(XYZ|Fit|FitB|FitH|FitV|FitBH|FitBV|FitR)$/.test(mode.decodeText())) {
      return output.context.obj([target, "Fit"]);
    }
    const dest = output.context.obj([target, mode]);
    for (let i = 2; i < Math.min(6, value.size()); i++) {
      const n = value.lookup(i);
      dest.push(n instanceof PDFNumber ? n : PDFNull);
    }
    return dest;
  }

  const visited = new Set<PDFDict>();
  function branches(parent?: PDFDict, depth = 0): OutlineBranch[] {
    const list: OutlineBranch[] = [];
    if (!parent || depth > 100) return list;
    let item = dict(parent.lookup(key("First")));
    while (item && !visited.has(item)) {
      visited.add(item);
      const title = nameOf(item.lookup(key("Title")))?.trim();
      const dest = destination(item);
      const children = branches(item, depth + 1);
      const count = item.lookup(key("Count"));
      if (title && (dest || children.length)) {
        list.push({ title, dest, children, expanded: !(count instanceof PDFNumber && count.asNumber() < 0) });
      } else {
        for (const child of children) list.push(child);
      }
      item = dict(item.lookup(key("Next")));
    }
    return list;
  }
  return { destination, outlines: branches(dict(input.catalog.lookup(key("Outlines")))) };
}

/** 重新生成父子和前后引用。原来的父节点若在删页中，仅保留仍有子项的分组。 */
export function writeOutlines(doc: PDFDocument, roots: OutlineBranch[]) {
  if (!roots.length) return;
  const { context } = doc;
  const root = context.obj({ Type: "Outlines" });
  const ref = context.register(root);
  function link(parent: PDFDict, parentRef: PDFRef, list: OutlineBranch[]) {
    const refs = list.map(() => context.nextRef());
    let visible = list.length;
    list.forEach(({ title, dest, children, expanded }, index) => {
      const node = context.obj({ Title: PDFHexString.fromText(title), Parent: parentRef });
      context.assign(refs[index], node);
      if (dest) node.set(key("Dest"), dest);
      if (index > 0) node.set(key("Prev"), refs[index - 1]);
      if (index + 1 < list.length) node.set(key("Next"), refs[index + 1]);
      if (children.length) {
        const count = link(node, refs[index], children);
        node.set(key("Count"), PDFNumber.of(expanded ? count : -count));
        if (expanded) visible += count;
      }
    });
    parent.set(key("First"), refs[0]);
    parent.set(key("Last"), refs[refs.length - 1]);
    return visible;
  }
  root.set(key("Count"), PDFNumber.of(link(root, ref, roots)));
  doc.catalog.set(key("Outlines"), ref);
}
