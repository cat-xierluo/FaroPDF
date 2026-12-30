import type { EventTarget } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Events the native host emits for one window (`emit_to(label)`) must only reach
 * that window's listeners. Tauri's default `Any` target would deliver them to every
 * open window, so menu commands and file drops would run once per window.
 */
export function currentWindowEventTarget(): EventTarget | undefined {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return undefined;
  try {
    return { kind: "WebviewWindow", label: getCurrentWindow().label };
  } catch {
    return undefined;
  }
}

export function listenOptions(): { target: EventTarget } | undefined {
  const target = currentWindowEventTarget();
  return target ? { target } : undefined;
}
