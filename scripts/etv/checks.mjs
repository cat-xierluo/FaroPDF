/**
 * etv 结构化断言原语 —— 判定结果全部是数据，不是异常路径。
 *
 * 每条断言返回 { name, pass, detail } 结构体，由场景层聚合进报告；这样
 * 「产品断言失败」永远是可落盘的结构化结果，报告不会被一条 throw 截断。
 * ISS-CORE-03 验收要求「失败报告明确区分 inspector 不可达与产品断言失败」，
 * 本模块只承载后者（产品断言），前者由 report.mjs 分类。
 */

/**
 * 单条断言。
 * @param {string} name 断言名（进报告 / 控制台）
 * @param {boolean} pass 是否通过（会被显式 Boolean 化）
 * @param {string | undefined} detail 失败排查用的实测值描述
 */
export function check(name, pass, detail) {
  return { name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail: String(detail) }) };
}

/** 数值近似断言：|actual - expected| ≤ tolerance。 */
export function checkNear(name, actual, expected, tolerance = 0) {
  const numericActual = Number(actual);
  const numericExpected = Number(expected);
  const delta = Math.abs(numericActual - numericExpected);
  const pass = Number.isFinite(numericActual) && Number.isFinite(numericExpected) && delta <= tolerance;
  return check(name, pass, `actual=${actual} expected=${expected}±${tolerance} delta=${Number.isFinite(delta) ? delta.toFixed(2) : delta}`);
}

/** 全部通过才视为场景通过。 */
export function allPass(checks) {
  return checks.every((entry) => entry.pass);
}

/** 失败断言清单（用于失败场景的 detail 聚合）。 */
export function failedChecks(checks) {
  return checks.filter((entry) => !entry.pass);
}
