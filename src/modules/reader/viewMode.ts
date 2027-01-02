import type { PdfViewMode, ZoomMode, ZoomPresetId } from "../../shared/pdf/types";

/** 适合宽度：按页面宽度匹配容器宽度。预留 16px 边距防止水平滚动条抖动。 */
const FIT_WIDTH_PADDING_PX = 16;

/** 计算"适合宽度"模式下的缩放：保证页面宽度不超过容器宽度。
 *  容器宽度无效（≤ 0）时返回 1 兜底，避免渲染出极小图。 */
export function calculateFitWidthZoom(pageWidth: number, containerWidth: number): number {
  if (containerWidth <= 0 || pageWidth <= 0) {
    return 1;
  }
  const safeContainer = containerWidth - FIT_WIDTH_PADDING_PX;
  return Math.max(0.25, Math.min(4, safeContainer / pageWidth));
}

/** 计算"适合页面"模式下的缩放：保证页面整体（宽和高）都不超过容器。
 *  容器尺寸或页面尺寸无效时返回 1 兜底。 */
export function calculateFitPageZoom(
  pageWidth: number,
  pageHeight: number,
  containerWidth: number,
  containerHeight: number,
): number {
  if (pageWidth <= 0 || pageHeight <= 0 || containerWidth <= 0 || containerHeight <= 0) {
    return 1;
  }
  const safeContainerWidth = containerWidth - FIT_WIDTH_PADDING_PX;
  const safeContainerHeight = containerHeight - FIT_WIDTH_PADDING_PX;
  const zoom = Math.min(safeContainerWidth / pageWidth, safeContainerHeight / pageHeight);
  return Math.max(0.25, Math.min(4, zoom));
}

/** 将预设值归一化到有效范围 [0.25, 4] */
export function clampZoom(zoom: number): number {
  return Math.min(Math.max(zoom, 0.25), 4);
}

/** Resolve a page or spread's automatic scale from the measured available content area. */
export function resolveEffectiveZoom({
  zoomMode, manualZoom, pageWidth, pageHeight, containerWidth, containerHeight,
}: {
  zoomMode: ZoomMode; manualZoom: number; pageWidth: number; pageHeight: number;
  containerWidth: number; containerHeight: number;
}): number {
  if (containerWidth <= 0) return clampZoom(manualZoom);
  if (zoomMode === "fit-width") return calculateFitWidthZoom(pageWidth, containerWidth);
  if (zoomMode === "fit-page" && containerHeight > 0) {
    return calculateFitPageZoom(pageWidth, pageHeight, containerWidth, containerHeight);
  }
  return clampZoom(manualZoom);
}

/** Zoom presets never change the reading layout. Invalid input is a no-op. */
export function applyZoomPresetId(
  presetId: ZoomPresetId,
  currentViewMode: PdfViewMode,
  currentZoom: number,
  currentZoomMode: ZoomMode = "custom",
): { viewMode: PdfViewMode; zoom: number; zoomMode: ZoomMode } {
  if (presetId === "fit-width" || presetId === "fit-page") {
    return { viewMode: currentViewMode, zoom: currentZoom, zoomMode: presetId };
  }
  const value = Number(presetId);
  if (Number.isFinite(value) && value > 0) {
    return { viewMode: currentViewMode, zoom: clampZoom(value), zoomMode: "custom" };
  }
  return { viewMode: currentViewMode, zoom: currentZoom, zoomMode: currentZoomMode };
}
