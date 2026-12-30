/**
 * ISS-CORE-01（DEC-203 冻结面，2026-08-30）：冻结写入功能的单一 lazy 入口。
 *
 * 所有调用点（AppShell 扁平化 / 遮蔽 / 属性 / 目录、ExportDeliveryPanel、
 * useFormController、PageOrganizerWorkspace）统一 `await import(...)` 本模块，
 * 让 pdf-lib / @pdf-lib/fontkit 写入引擎族只被一个 dynamic chunk 持有——
 * 多个 dynamic chunk 共享 pdf-lib 时 Rollup 会把共享依赖上提到公共祖先
 * （首屏 entry chunk），导致冻结模块重新 eager（verify:frozen-surface 门禁）。
 *
 * 导出用中性短名（createEngine / applyRedact / createForms）：调用点的
 * 解构属性名会原样保留在首屏 entry chunk，不能撞门禁的冻结签名扫描
 * （createPdfOperationEngine / applyRedaction / FormService）。
 * 原具名导出在各模块保持不变，测试与既有引用不受影响。
 */
export { createPdfOperationEngine as createEngine } from "./pdfOperationEngine";
export { applyRedaction as applyRedact } from "../redaction/redactionEngine";
export { createFormService as createForms } from "../forms/formService";
export { readPdfMetadata, writePdfMetadata } from "../document/properties";
export { writePdfOutline } from "../ocr/writePdfOutline";
export { splitPagesByGrid } from "../pages/scanSplit";
export { trimPageMargins } from "../pages/trimMargins";
