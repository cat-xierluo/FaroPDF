import { useLayoutEffect, useRef, type RefObject } from "react";
import { rotateRectToRotation } from "../../modules/reader/pageGeometry";
import type { ReaderPositionTracker, ReaderVisit } from "../../modules/reader/readingPositions";
import type { PageRotation, PdfViewMode, ReaderPoint, ZoomMode } from "../../shared/pdf/types";

// 用相对纸面坐标隔离倍率、窗口大小、侧栏和设备像素比。PDF 自带旋转已体现在页面尺寸里。
function rotate(point: ReaderPoint, angle: PageRotation): ReaderPoint {
  const { x, y } = rotateRectToRotation({ ...point, width: 0, height: 0 }, 1, 1, angle);
  return { x, y };
}

function pageBox(element: HTMLElement, page: number) {
  const rect = element.querySelector(`.pdf-page[data-page-number="${page}"]`)?.getBoundingClientRect();
  return rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
}

function relativeCenter(element: HTMLElement, page: DOMRect): ReaderPoint {
  const view = element.getBoundingClientRect();
  return {
    x: (view.left + element.clientWidth / 2 - page.left) / page.width,
    y: (view.top + element.clientHeight / 2 - page.top) / page.height,
  };
}

interface PagePositionOptions {
  scroller: RefObject<HTMLElement | null>;
  tracker?: ReaderPositionTracker;
  request?: ReaderVisit;
  page: number;
  rotation: PageRotation;
  mode: PdfViewMode;
  zoomMode: ZoomMode;
  ready: boolean;
  scrollToY: (target: number) => void;
}

/** 在虚拟窗口已挂载、目标纸张尺寸就绪后，把同一个阅读点对回视口中心。 */
export function usePagePosition({ scroller, tracker, request, page, rotation, mode, zoomMode, ready, scrollToY }: PagePositionOptions) {
  const applied = useRef<ReaderVisit | undefined>(undefined);
  const previous = useRef<{ width: number; page: number; rotation: number } | null>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !tracker || mode === "double") return;
    const detach = tracker.attach((number) => {
      // 目标窗口可能在第二次布局才挂载。此时视口仍在页首，不能拿占位几何覆盖原记录。
      if (request?.point && request.page === number && applied.current !== request) return request.point;
      if (!ready) return;
      const box = pageBox(element, number);
      if (!box) return;
      const center = relativeCenter(element, box);
      if (center.x < 0 || center.x > 1 || center.y < 0 || center.y > 1) return;
      return rotate(center, ((360 - rotation) % 360) as PageRotation);
    });
    element.addEventListener("scroll", tracker.onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", tracker.onScroll);
      detach();
    };
  }, [mode, ready, request, rotation, scroller, tracker]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !tracker || !ready || mode === "double") {
      previous.current = null;
      return;
    }
    const width = element.clientWidth;
    const before = previous.current;
    previous.current = { width, page, rotation };
    if (!request?.point || request.page !== page || applied.current === request) {
      // 展开侧栏后横向视野变窄，宽页上保持同一列文字。
      if (before && before.width !== width && before.page === page && before.rotation === rotation &&
          element.scrollWidth > width && zoomMode !== "fit-width") {
        element.scrollLeft += (before.width - width) / 2;
      }
      return;
    }
    const box = pageBox(element, page);
    if (!box) return;
    applied.current = request;
    const point = rotate(request.point, rotation);
    const center = relativeCenter(element, box);
    element.scrollLeft += (point.x - center.x) * box.width;
    const top = element.scrollTop + (point.y - center.y) * box.height;
    if (mode === "single") element.scrollTop = top;
    else scrollToY(top);
  });
}
