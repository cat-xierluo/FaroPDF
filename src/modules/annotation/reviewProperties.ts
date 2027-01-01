import type { PdfAnnotationType, PdfAnnotationInput, PdfAnnotationStrokeStyle, PdfStampName } from "../../shared/pdf/annotation";
import type { PageFrame } from "./pageFrame";
import { colors, fitTextBox, strokes, type Mark } from "./reviewModel";
import { STAMP_TEMPLATES } from "./stamps";

/** 属性是工具的默认值或一条已有批注的局部修改，不是创建或选择批注的命令。 */
export interface ReviewProperties {
  color: string;
  strokeWidth?: number;
  strokeStyle?: PdfAnnotationStrokeStyle;
  opacity?: number;
  fillColor?: string;
  fontSize?: number;
  stampName?: PdfStampName;
}

export type PropertyPatch = Partial<ReviewProperties>;
export type ReviewDefaults = Record<PdfAnnotationType, ReviewProperties>;

const fillable = { color: strokes[0][0], strokeWidth: 2, strokeStyle: "solid", opacity: 1, fillColor: "" } as const;
const line = { color: strokes[0][0], strokeWidth: 2, strokeStyle: "solid", opacity: 1 } as const;
export const REVIEW_STAMP_CHOICES = ["reviewed", "important", "todo", "evidence"] as const;
export const REVIEW_FONT_SIZES = [10, 12, 14, 16, 20, 24] as const;

export function createReviewDefaults(): ReviewDefaults {
  return {
    highlight: { color: colors[0][0] }, underline: { color: strokes[0][0] }, strikeout: { color: strokes[0][0] },
    note: { color: colors[0][0] },
    ink: { color: strokes[0][0], strokeWidth: 2, opacity: 1 },
    rectangle: { ...fillable }, ellipse: { ...fillable },
    line: { ...line }, arrow: { ...line }, "double-arrow": { ...line },
    textbox: { color: strokes[0][0], fontSize: 14 },
    stamp: { color: strokes[0][0], stampName: "reviewed" },
  };
}

const keysByType: Record<PdfAnnotationType, readonly (keyof ReviewProperties)[]> = {
  highlight: ["color"], underline: ["color"], strikeout: ["color"], note: ["color"],
  ink: ["color", "strokeWidth", "opacity"],
  rectangle: ["color", "strokeWidth", "strokeStyle", "opacity", "fillColor"],
  ellipse: ["color", "strokeWidth", "strokeStyle", "opacity", "fillColor"],
  line: ["color", "strokeWidth", "strokeStyle", "opacity"],
  arrow: ["color", "strokeWidth", "strokeStyle", "opacity"],
  "double-arrow": ["color", "strokeWidth", "strokeStyle", "opacity"],
  textbox: ["color", "fontSize"], stamp: ["color", "stampName"],
};

export function propertyKeys(type: PdfAnnotationType) { return keysByType[type]; }

const colorValue = (value: unknown): value is string => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
const supportedStamp = (value: unknown): value is (typeof REVIEW_STAMP_CHOICES)[number] =>
  REVIEW_STAMP_CHOICES.some(name => name === value);

function validation(type: PdfAnnotationType, patch: PropertyPatch): "unsupported" | "invalid" | undefined {
  for (const [key, value] of Object.entries(patch)) {
    if (!propertyKeys(type).some(k => k === key)) return "unsupported";
    const valid =
      key === "color" ? colorValue(value) :
      key === "fillColor" ? value === "" || colorValue(value) :
      key === "strokeWidth" ? typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 8 :
      key === "opacity" ? typeof value === "number" && Number.isFinite(value) && value >= .1 && value <= 1 :
      key === "strokeStyle" ? value === "solid" || value === "dashed" :
      key === "fontSize" ? REVIEW_FONT_SIZES.some(size => value === size) :
      key === "stampName" ? supportedStamp(value) : false;
    if (!valid) return "invalid";
  }
}

function sameValue(key: string, a: unknown, b: unknown) {
  return a === b || ((key === "color" || key === "fillColor") && colorValue(a) && colorValue(b) &&
    a.toUpperCase() === b.toUpperCase());
}

/** 修改新建默认值，不接触已有批注或其历史。错误、无变化均返回原对象。 */
export function changeReviewDefault(defaults: ReviewDefaults, type: PdfAnnotationType, patch: PropertyPatch): ReviewDefaults {
  if (validation(type, patch) || Object.entries(patch).every(([key, value]) =>
    sameValue(key, defaults[type][key as keyof ReviewProperties], value))) return defaults;
  return { ...defaults, [type]: { ...defaults[type], ...patch } };
}

/** 只将当前工具支持的属性投影为现有 schema；非本工具属性不会从别的默认值泄漏。 */
export function newMarkAppearance(defaults: ReviewDefaults, type: PdfAnnotationType):
Pick<PdfAnnotationInput, "color" | "opacity" | "style" | "stamp"> {
  const p = defaults[type];
  const keys = propertyKeys(type);
  const style: NonNullable<PdfAnnotationInput["style"]> = {};
  if (keys.includes("strokeWidth")) style.strokeWidth = p.strokeWidth;
  else if (type === "underline" || type === "strikeout") style.strokeWidth = 1.4;
  if (keys.includes("strokeStyle")) style.strokeStyle = p.strokeStyle;
  if (keys.includes("fillColor") && p.fillColor) style.fillColor = p.fillColor;
  if (keys.includes("fontSize")) style.fontSize = p.fontSize;
  if (type === "stamp") { style.fontSize = 17; style.strokeWidth = 2; }
  return {
    color: p.color,
    opacity: type === "highlight" ? .52 : keys.includes("opacity") ? p.opacity : 1,
    ...(Object.keys(style).length && { style }),
    ...(type === "stamp" && supportedStamp(p.stampName) && {
      stamp: { name: p.stampName, label: STAMP_TEMPLATES[p.stampName].label },
    }),
  };
}

/** 读取已有批注的实际值（含旧稿缺省值），绝不以新建工具默认值替代。 */
export function markPropertyValues(mark: Mark): ReviewProperties {
  const keys = propertyKeys(mark.type);
  return {
    color: mark.color,
    ...(keys.includes("strokeWidth") && { strokeWidth: mark.style?.strokeWidth ?? 1.4 }),
    ...(keys.includes("strokeStyle") && { strokeStyle: mark.style?.strokeStyle ?? "solid" }),
    ...(keys.includes("opacity") && { opacity: mark.opacity ?? 1 }),
    ...(keys.includes("fillColor") && { fillColor: mark.style?.fillColor ?? "" }),
    ...(keys.includes("fontSize") && { fontSize: mark.style?.fontSize ?? 14 }),
    ...(keys.includes("stampName") && { stampName: mark.stamp?.name }),
  };
}

export type PropertyResult =
  | { status: "changed"; mark: Mark }
  | { status: "unchanged" | "unsupported" | "invalid" | "readonly" | "missing" | "needs-frame" | "overflow" | "stale-type" | "stale-page" };

/** 既有批注仅由明确的局部属性 patch 更新；原有正文、几何、标识和创建时间保持不动。
 * 字号变化是唯一必要的几何重排，放不下时不提交，交由编辑器保留草稿。 */
export function reviseMarkProperties(mark: Mark, patch: PropertyPatch, updatedAt: string, frame?: PageFrame): PropertyResult {
  if (mark.embedded) return { status: "readonly" };
  const invalid = validation(mark.type, patch);
  if (invalid) return { status: invalid };
  const values = markPropertyValues(mark);
  const changes = Object.entries(patch).filter(([key, value]) => !sameValue(key, values[key as keyof ReviewProperties], value));
  if (!changes.length) return { status: "unchanged" };
  // 非当前可创建图章（包括自定义图片）不能在属性栏隐式转换为另一模板。
  if (changes.some(([key]) => key === "stampName") && (!supportedStamp(mark.stamp?.name) || mark.stamp?.image)) {
    return { status: "unsupported" };
  }
  if (!Number.isFinite(Date.parse(updatedAt))) return { status: "invalid" };
  let next: Mark = { ...mark, updatedAt };
  for (const [key, value] of changes) {
    if (key === "color") next.color = value as string;
    else if (key === "opacity") next.opacity = value as number;
    else if (key === "stampName" && supportedStamp(value)) {
      next.stamp = { name: value, label: STAMP_TEMPLATES[value].label };
    } else {
      const style = { ...next.style };
      if (key === "strokeWidth") style.strokeWidth = value as number;
      else if (key === "strokeStyle") style.strokeStyle = value as PdfAnnotationStrokeStyle;
      else if (key === "fontSize") style.fontSize = value as number;
      else if (key === "fillColor") {
        if (value === "") delete style.fillColor;
        else style.fillColor = value as string;
      }
      next.style = style;
    }
  }
  if (changes.some(([key]) => key === "fontSize")) {
    if (!frame || ![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) ||
      frame.width <= 0 || frame.height <= 0) return { status: "needs-frame" };
    const fit = fitTextBox(next, frame);
    if (!fit) return { status: "overflow" };
    next = fit;
  }
  return { status: "changed", mark: next };
}

export interface MarkPropertyEdit {
  id: string;
  type: PdfAnnotationType;
  pageIndex: number;
  patch: PropertyPatch;
  updatedAt: string;
  frame?: PageFrame;
}

/** 在提交时从同一会话最新 journal local 读取目标，不携带可能过期的完整 Mark。 */
export function reviseSelectedMark(local: readonly Mark[], edit: MarkPropertyEdit): PropertyResult {
  const mark = local.find(m => m.id === edit.id);
  if (!mark) return { status: "missing" };
  if (mark.type !== edit.type) return { status: "stale-type" };
  if (mark.pageIndex !== edit.pageIndex) return { status: "stale-page" };
  return reviseMarkProperties(mark, edit.patch, edit.updatedAt, edit.frame);
}
