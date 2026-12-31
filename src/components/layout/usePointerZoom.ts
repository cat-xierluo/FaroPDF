import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

type Anchor = { page: string; fx: number; fy: number; x: number; y: number; zoom: number };
const limit = (value: number) => Math.min(4, Math.max(.25, value));
const relative = (value: number) => Math.min(1, Math.max(0, value));

function locate(scroller: HTMLElement, x: number, y: number, zoom: number): Anchor | undefined {
  const pages = Array.from(scroller.querySelectorAll<HTMLElement>(".pdf-page[data-page-number]"));
  const boxes = pages.flatMap(page => {
    const paper = page.querySelector<HTMLElement>(".page-container");
    const bounds = paper?.getBoundingClientRect();
    if (!bounds || !bounds.width || !bounds.height || !page.dataset.pageNumber) return [];
    const dx = Math.max(bounds.left - x, 0, x - bounds.right);
    const dy = Math.max(bounds.top - y, 0, y - bounds.bottom);
    return [{ page: page.dataset.pageNumber, bounds, distance: dx * dx + dy * dy }];
  }).sort((a, b) => a.distance - b.distance);
  const best = boxes[0];
  if (!best) return;
  return {
    page: best.page,
    fx: relative((x - best.bounds.left) / best.bounds.width),
    fy: relative((y - best.bounds.top) / best.bounds.height),
    x, y, zoom,
  };
}

/** Only consume deliberate modified-wheel / Safari trackpad pinch events inside the paper view. */
export function usePointerZoom(
  scroller: RefObject<HTMLElement | null>,
  zoom: number,
  onZoom?: (next: number) => void,
  scrollY?: (target: number) => void,
) {
  const pending = useRef<Anchor | undefined>(undefined);
  const latest = useRef(zoom);
  const zoomHandler = useRef(onZoom);
  zoomHandler.current = onZoom;
  latest.current = pending.current?.zoom ?? zoom;
  useEffect(() => {
    const element = scroller.current;
    if (!element || !zoomHandler.current) return;
    function change(x: number, y: number, factor: number) {
      if (!zoomHandler.current || !Number.isFinite(factor) || factor <= 0) return false;
      const next = limit(latest.current * factor);
      if (Math.abs(next - latest.current) < .0001) return false;
      pending.current = locate(element!, x, y, next);
      latest.current = next;
      zoomHandler.current(next);
      return true;
    }
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      if (event.target instanceof Element && event.target.closest("input,select,textarea,button,.review-pop")) return;
      event.preventDefault();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 160 : 1;
      const delta = Math.max(-180, Math.min(180, event.deltaY * units));
      change(event.clientX, event.clientY, Math.exp(-delta / 260));
    }
    // A non-passive wheel listener on the scroll container forces WebKit to route every
    // trackpad/mouse scroll through the busy main thread, which stalls while PDF.js renders
    // new pages. Attach it only while ⌘/Ctrl is held; ordinary scrolling never touches it.
    let modified = false;
    const sync = (down: boolean) => {
      if (down === modified) return;
      modified = down;
      if (down) element.addEventListener("wheel", wheel, { passive: false });
      else element.removeEventListener("wheel", wheel);
    };
    const key = (event: KeyboardEvent) => sync(event.metaKey || event.ctrlKey);
    const release = () => sync(false);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", release);
    let pinchScale = 1;
    const start = (event: Event) => { event.preventDefault(); pinchScale = 1; };
    const gesture = (event: Event) => {
      const e = event as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof e.scale !== "number" || e.scale <= 0) return;
      event.preventDefault();
      const box = element!.getBoundingClientRect();
      change(e.clientX ?? box.left + box.width / 2, e.clientY ?? box.top + box.height / 2, e.scale / pinchScale);
      pinchScale = e.scale;
    };
    element.addEventListener("gesturestart", start, { passive: false });
    element.addEventListener("gesturechange", gesture, { passive: false });
    return () => {
      release();
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", release);
      element.removeEventListener("gesturestart", start);
      element.removeEventListener("gesturechange", gesture);
    };
  }, [scroller, !!onZoom]);

  useLayoutEffect(() => {
    const anchor = pending.current;
    const element = scroller.current;
    if (!anchor || !element || Math.abs(anchor.zoom - zoom) > .002) return;
    const paper = element.querySelector<HTMLElement>(`.pdf-page[data-page-number="${anchor.page}"] .page-container`);
    if (!paper) return;
    const rect = paper.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pending.current = undefined;
    element.scrollLeft += rect.left + rect.width * anchor.fx - anchor.x;
    const targetY = element.scrollTop + rect.top + rect.height * anchor.fy - anchor.y;
    if (scrollY) scrollY(targetY);
    else element.scrollTop = targetY;
  }, [scroller, zoom, scrollY]);
}
