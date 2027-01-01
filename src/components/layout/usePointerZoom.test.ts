import { act, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { expect, test, vi } from "vitest";
import { usePointerZoom } from "./usePointerZoom";

test("普通滚动不经过非 passive 滚轮监听，按住 ⌘/Ctrl 时才临时挂载并缩放", () => {
  const element = document.createElement("div");
  document.body.append(element);
  const zoom = vi.fn();
  const hook = renderHook(() => {
    const scroller = useRef<HTMLElement | null>(element);
    usePointerZoom(scroller, 1, zoom);
  });
  const fire = (ctrlKey: boolean) => {
    const event = new WheelEvent("wheel", { deltaY: -120, ctrlKey, clientX: 10, clientY: 10, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const key = (type: string, init: KeyboardEventInit) => {
    act(() => { window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init })); });
  };
  // 未按修饰键：监听不存在，滚轮事件不被拦截，也不会触发缩放。
  expect(fire(true)).toBe(false);
  expect(zoom).not.toHaveBeenCalled();
  key("keydown", { metaKey: true });
  expect(fire(false)).toBe(false);
  expect(fire(true)).toBe(true);
  key("keyup", {});
  expect(fire(true)).toBe(false);
  key("keydown", { ctrlKey: true });
  expect(fire(true)).toBe(true);
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(fire(true)).toBe(false);
  hook.unmount();
  element.remove();
});
