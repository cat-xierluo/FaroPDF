import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { nativeMenuHistoryDepth, publishNativeMenuAvailability } from "./nativeMenuAvailability";

describe("nativeMenuAvailability", () => {
  const runtime = (window as unknown as { __TAURI_INTERNALS__?: unknown });
  let previous: unknown;
  beforeEach(() => { previous = runtime.__TAURI_INTERNALS__; runtime.__TAURI_INTERNALS__ = {}; invoke.mockClear(); });
  afterEach(() => { if (previous === undefined) delete runtime.__TAURI_INTERNALS__; else runtime.__TAURI_INTERNALS__ = previous; });

  test("caps reported history depth at the five native menu slots", () => {
    expect(nativeMenuHistoryDepth(undefined)).toBe(0);
    expect(nativeMenuHistoryDepth([])).toBe(0);
    expect(nativeMenuHistoryDepth([1, 2, 3])).toBe(3);
    expect(nativeMenuHistoryDepth([1, 2, 3, 4, 5, 6, 7])).toBe(5);
  });

  test("publishes document and history state to the host", async () => {
    invoke.mockResolvedValue(undefined);
    await publishNativeMenuAvailability({ hasDocument: true, historyDepth: 3 });
    expect(invoke).toHaveBeenCalledWith("set_native_menu_availability", { hasDocument: true, historyDepth: 3 });
  });

  test("normalizes negative or fractional depth", async () => {
    invoke.mockResolvedValue(undefined);
    await publishNativeMenuAvailability({ hasDocument: false, historyDepth: -2.7 });
    expect(invoke).toHaveBeenCalledWith("set_native_menu_availability", { hasDocument: false, historyDepth: 0 });
  });

  test("does nothing outside the Tauri runtime", async () => {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    invoke.mockClear();
    try {
      await publishNativeMenuAvailability({ hasDocument: true, historyDepth: 1 });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      if (internals !== undefined) (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = internals;
    }
  });
});
