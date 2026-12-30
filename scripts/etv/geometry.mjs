/**
 * etv 左右栏挤压几何判定（ISS-CORE-01 契约，ISS-CORE-03 取证）。
 *
 * ReadingShell 的 workspace 是 grid：`272px minmax(0,1fr) 240px`，无 gap。
 * 开左/右栏只能压缩中央 Reader 宽度（data-layout 同步 `left-right` 之类），
 * 关闭后中央宽度必须回收。本模块只做纯数学判定，DOM 采样在 inpage.mjs。
 */

/** 栏宽契约（ReadingShell.tsx gridTemplateColumns）。 */
export const RAIL_WIDTHS = { left: 272, right: 240 };

/** 挤压判定容差：无 gap，允许取整 / 滚动条抖动。 */
export const SQUEEZE_TOLERANCE_PX = 16;

/** 回收判定容差：关栏后应回到基线，容差更紧。 */
export const RECOVERY_TOLERANCE_PX = 8;

/** data-layout 全部合法值（ReadingShell 模板 `${left}-${right}` 的四种组合）。 */
const LAYOUTS = Object.freeze({
  "no-left-no-right": Object.freeze({ left: false, right: false }),
  "left-no-right": Object.freeze({ left: true, right: false }),
  "no-left-right": Object.freeze({ left: false, right: true }),
  "left-right": Object.freeze({ left: true, right: true }),
});

/**
 * 解析 `.reading-workspace` 的 data-layout 属性。
 * 注意不能用 split("-")——`no-left` / `no-right` 自身含连字符，会拆成 4 段。
 * @returns {{ left: boolean, right: boolean } | null} 非法输入返回 null
 */
export function parseDataLayout(attr) {
  if (typeof attr !== "string") {
    return null;
  }
  return LAYOUTS[attr] ?? null;
}

/**
 * 开栏挤压量判定：before − after 应 ≈ 栏宽契约。
 * @param {number} beforeWidth 开栏前中央 Reader 宽度（px）
 * @param {number} afterWidth 开栏后中央 Reader 宽度（px）
 * @param {"left" | "right"} rail
 * @param {number} [tolerance]
 * @returns {{ delta: number, expected: number, pass: boolean }}
 */
export function railSqueeze(beforeWidth, afterWidth, rail, tolerance = SQUEEZE_TOLERANCE_PX) {
  const expected = RAIL_WIDTHS[rail];
  const numericBefore = Number(beforeWidth);
  const numericAfter = Number(afterWidth);
  if (typeof expected !== "number" || !Number.isFinite(numericBefore) || !Number.isFinite(numericAfter)) {
    return { delta: Number.NaN, expected: typeof expected === "number" ? expected : Number.NaN, pass: false };
  }
  const delta = numericBefore - numericAfter;
  return { delta, expected, pass: Math.abs(delta - expected) <= tolerance };
}

/**
 * 关栏回收判定：after 应回到 before 基线。
 * @returns {{ delta: number, pass: boolean }}
 */
export function recovered(beforeWidth, afterWidth, tolerance = RECOVERY_TOLERANCE_PX) {
  const numericBefore = Number(beforeWidth);
  const numericAfter = Number(afterWidth);
  if (!Number.isFinite(numericBefore) || !Number.isFinite(numericAfter)) {
    return { delta: Number.NaN, pass: false };
  }
  const delta = numericAfter - numericBefore;
  return { delta, pass: Math.abs(delta) <= tolerance };
}
