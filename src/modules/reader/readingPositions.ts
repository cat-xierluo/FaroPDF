import type { ReaderPoint, ReaderSession } from "../../shared/pdf/types";
import type { ReaderSessionStorage } from "./readerSessionStorage";

export interface ReaderVisit {
  page: number;
  point?: ReaderPoint;
  /** 明确跨过一个视口的同页跳转，也应能返回。 */
  withinPage?: boolean;
}

type CurrentView = Pick<ReaderSession, "fingerprint" | "currentPage" | "rotation" | "zoom" | "viewMode" | "zoomMode">;
type MeasurePage = (page: number) => ReaderPoint | undefined;

/** 滚动不驱动 React 重绘。跳转前即时读位置，静止后写本机，换卷前同步落下最后一次滚动。 */
export function createReadingPositions(storage: ReaderSessionStorage) {
  let view: CurrentView | undefined;
  let measure: MeasurePage | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function capture() {
    return view && measure?.(view.currentPage);
  }

  function save() {
    clearTimeout(timer);
    timer = undefined;
    if (!view?.fingerprint) return;
    const point = capture();
    storage.save({ ...view, ...(point && { point }), savedAt: new Date().toISOString() });
  }

  function finish() {
    if (view && measure) save();
    clearTimeout(timer);
    timer = undefined;
    view = undefined;
    measure = undefined;
  }

  return {
    capture,
    finish,
    update(next: CurrentView) {
      view = next;
      save();
    },
    attach(read: MeasurePage) {
      measure = read;
      return () => {
        if (measure === read) measure = undefined;
      };
    },
    onScroll() {
      if (!view?.fingerprint) return;
      clearTimeout(timer);
      timer = setTimeout(save, 200);
    },
    // 没有前台视口的会话已在切换时写入，后台关闭和 pagehide 不再覆盖它。
    flush() { if (measure) save(); },
  };
}

export type ReaderPositionTracker = ReturnType<typeof createReadingPositions>;
