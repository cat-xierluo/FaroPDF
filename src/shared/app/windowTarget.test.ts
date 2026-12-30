import { afterEach, expect, test } from "vitest";
import { listenOptions } from "./windowTarget";

afterEach(() => { delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });

test("browser previews keep Tauri's default target", () => {
  expect(listenOptions()).toBeUndefined();
});

test("desktop listeners bind to their own window so emit_to never fans out", () => {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "faropdf-window-42" }, currentWebview: { label: "faropdf-window-42" } },
  };
  expect(listenOptions()).toEqual({ target: { kind: "WebviewWindow", label: "faropdf-window-42" } });
});

test("incomplete Tauri metadata falls back to the default instead of throwing", () => {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  expect(listenOptions()).toBeUndefined();
});
