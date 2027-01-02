import { afterEach, expect, test, vi } from "vitest";
import { createReadingPositions } from "./readingPositions";
import { createMemoryReaderSessionStorage } from "./readerSessionStorage";

afterEach(() => vi.useRealTimers());

test("滚动合并写入，立即换卷保存最后位置，上一卷回调不覆盖下一卷", () => {
  vi.useFakeTimers();
  const storage = createMemoryReaderSessionStorage();
  const save = vi.spyOn(storage, "save");
  const tracker = createReadingPositions(storage);
  const view = { currentPage: 3, zoom: 3, rotation: 90, zoomMode: "custom", viewMode: "continuous" } as const;
  let point = { x: 0.3, y: 0.6 };
  const detach = tracker.attach(() => point);
  tracker.update({ ...view, fingerprint: "first" });
  for (let i = 0; i < 10; i++) {
    point = { x: 0.3, y: i / 10 };
    tracker.onScroll();
    vi.advanceTimersByTime(20);
  }
  expect(save).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(200);
  expect(save).toHaveBeenCalledTimes(2);
  expect(storage.load("first")?.point).toEqual({ x: 0.3, y: 0.9 });
  point = { x: 0.1, y: 0.7 };
  tracker.onScroll();
  tracker.finish();
  tracker.attach(() => ({ x: 0.8, y: 0.4 }));
  detach();
  tracker.update({ ...view, fingerprint: "second" });
  vi.advanceTimersByTime(500);
  expect(save).toHaveBeenCalledTimes(4);
  expect(storage.load("first")?.point).toEqual(point);
  expect(storage.load("second")?.point).toEqual({ x: 0.8, y: 0.4 });
});

test("切到后台后，窗口和标签关闭不会用空坐标覆盖最后阅读点", () => {
  const storage = createMemoryReaderSessionStorage();
  const tracker = createReadingPositions(storage);
  const point = { x: 0.62, y: 0.31 };
  const detach = tracker.attach(() => point);
  tracker.update({ currentPage: 3, zoom: 3, rotation: 0, zoomMode: "custom", viewMode: "continuous", fingerprint: "A" });
  tracker.flush();
  detach();
  tracker.flush();
  tracker.finish();
  expect(storage.load("A")?.point).toEqual(point);
});
