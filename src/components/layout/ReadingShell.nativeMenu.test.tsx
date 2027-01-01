import { render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ReadingShell } from "./ReadingShell";
import type { ReaderController, OpenDocumentCoordinator } from "../../modules/reader";
import type { TextSearchController } from "../../modules/search";
import { createDefaultAppSettings } from "../../shared/settings/defaults";

const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./ReaderCanvas", () => ({ ReaderCanvas: () => <div data-testid="reader-canvas" /> }));

const baseDoc = {
  documentId: "fixture-native-menu", path: "/tmp/faropdf-fixtures/native-menu.pdf", name: "native-menu.pdf",
  fingerprint: "fixture-native-menu-fingerprint", currentPage: 2, pageCount: 5, zoom: 1,
  viewMode: "continuous", rotation: 0, textLayerStatus: "available", ocrStatus: "not-needed", dirty: false,
};
const visit = { page: 1 };

function readerWith(hasDocument: boolean, history: Array<{ page: number }>) {
  return {
    state: { status: "ready", defaults: { viewMode: "continuous", zoom: 1 }, document: hasDocument ? baseDoc : null,
      history, forwardHistory: [], pageViewports: [{ pageIndex: 0, width: 400, height: 600, scale: 1, rotation: 0 }],
      renderRange: { startPage: 0, endPage: 0, pageNumbers: [1] } },
    getReviewIdentity: async () => "fixture-native-menu.identity", setCurrentPage: vi.fn(),
    goToFirstPage: vi.fn(), goToLastPage: vi.fn(), goToPreviousPage: vi.fn(), goToNextPage: vi.fn(),
    setViewMode: vi.fn(), setZoom: vi.fn(), setZoomPreset: vi.fn(), zoomIn: vi.fn(), zoomOut: vi.fn(),
    rotateCounterClockwise: vi.fn(), rotateClockwise: vi.fn(),
  } as unknown as ReaderController;
}
const search = { state: { status: "idle", hits: [], query: "", indexedPageIndexes: [] },
  setQuery: vi.fn(), selectHit: vi.fn(), selectPreviousHit: vi.fn(), selectNextHit: vi.fn() } as unknown as TextSearchController;
const coordinator = { open: vi.fn(), chooseFile: vi.fn(), cancel: vi.fn(), guardOpen: vi.fn(),
  pickerError: null, loading: null, clearPickerError: vi.fn() } as unknown as OpenDocumentCoordinator;

test("打开文档与历史变化时同步原生「前往」菜单的可用状态", async () => {
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  invoke.mockClear();
  const view = render(<ReadingShell reader={readerWith(true, [visit, visit])} search={search}
    settings={createDefaultAppSettings()} utilityPanel="none" onUtilityPanelChange={vi.fn()}
    onSettingsChange={vi.fn()} openDocument={coordinator} />);
  try {
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_native_menu_availability", { hasDocument: true, historyDepth: 2 }));
    invoke.mockClear();
    view.rerender(<ReadingShell reader={readerWith(true, [visit, visit, visit, visit])} search={search}
      settings={createDefaultAppSettings()} utilityPanel="none" onUtilityPanelChange={vi.fn()}
      onSettingsChange={vi.fn()} openDocument={coordinator} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_native_menu_availability", { hasDocument: true, historyDepth: 4 }));
    invoke.mockClear();
    view.rerender(<ReadingShell reader={readerWith(false, [])} search={search}
      settings={createDefaultAppSettings()} utilityPanel="none" onUtilityPanelChange={vi.fn()}
      onSettingsChange={vi.fn()} openDocument={coordinator} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_native_menu_availability", { hasDocument: false, historyDepth: 0 }));
  } finally {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  }
});
