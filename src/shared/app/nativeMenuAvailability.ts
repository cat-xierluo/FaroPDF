import { invoke } from "@tauri-apps/api/core";

export interface NativeMenuAvailability {
  hasDocument: boolean;
  /** Number of recorded browsing-history visits for the active document. */
  historyDepth: number;
}

/**
 * Mirror document and browsing-history state into the native menu.
 *
 * The menu is built once at startup, so its dynamic items are toggled in place.
 * Outside the desktop host there is nothing to update; callers must not depend on
 * a rejection to detect that case.
 */
export async function publishNativeMenuAvailability(availability: NativeMenuAvailability): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  await invoke("set_native_menu_availability", {
    hasDocument: availability.hasDocument,
    historyDepth: Math.max(0, Math.floor(availability.historyDepth)),
  });
}

/** History slots 1–5 exist in the menu; deeper history is reachable from the toolbar. */
export function nativeMenuHistoryDepth(history: ReadonlyArray<unknown> | undefined): number {
  return Math.min(5, history?.length ?? 0);
}
