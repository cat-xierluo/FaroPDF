import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings, exportSafeAppSettings } from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import { OcrProviderSection } from "./OcrProviderSection";
import { ControlledHarness } from "./testUtils";

function settingsWithRawPaddleKey(): AppSettings {
  const settings = createDefaultAppSettings();
  settings.ocrProviders = settings.ocrProviders.map((provider) =>
    provider.id === "paddleocr"
      ? {
          ...provider,
          enabled: true,
          endpoint: "https://ocr.example.test/paddle",
          apiKeyRef: "paddle-secret-123456",
        }
      : provider,
  );
  // 与生产 SettingsPanel 容器一致：进入 section 前先 exportSafe 脱敏 apiKeyRef 占位。
  return exportSafeAppSettings(settings);
}

describe("OcrProviderSection", () => {
  test("renders default backend, provider list and masked API key placeholder", () => {
    render(<OcrProviderSection settings={settingsWithRawPaddleKey()} onChange={() => undefined} />);

    expect(screen.getByLabelText("默认 OCR 后端")).toBeInTheDocument();
    expect(screen.getByLabelText("PaddleOCR API Key 引用")).toHaveAttribute("placeholder", "padd...3456");
    expect(screen.queryByDisplayValue("paddle-secret-123456")).not.toBeInTheDocument();
    expect(screen.queryByText("paddle-secret-123456")).not.toBeInTheDocument();
  });

  test("edits provider enablement, endpoint, key reference and network confirmation", async () => {
    const user = userEvent.setup();
    const lastChange = vi.fn<(settings: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <OcrProviderSection
            settings={settings}
            onChange={(next) => {
              lastChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    await user.click(screen.getByLabelText("启用 PaddleOCR"));
    await user.type(screen.getByLabelText("PaddleOCR Endpoint"), "https://ocr.example.test/paddle");
    await user.type(screen.getByLabelText("PaddleOCR API Key 引用"), "paddle-secret-123456");
    await user.tab();
    await user.click(screen.getByLabelText("联网 OCR 需要确认"));

    const lastSettings = lastChange.mock.calls.at(-1)?.[0];
    const paddleocr = lastSettings?.ocrProviders.find((provider) => provider.id === "paddleocr");

    expect(paddleocr?.enabled).toBe(true);
    expect(paddleocr?.endpoint).toBe("https://ocr.example.test/paddle");
    expect(paddleocr?.apiKeyRef).toBe("padd...3456");
    expect(JSON.stringify(lastSettings)).not.toContain("paddle-secret-123456");
    expect(lastSettings?.requireNetworkOcrConfirmation).toBe(false);
  });

  test("desktop keychain actions use the settings button baseline when disabled", () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    try {
      render(<OcrProviderSection settings={createDefaultAppSettings()} onChange={() => undefined} />);
      const buttons = screen.getAllByRole("button", { name: "保存到钥匙串" });
      expect(buttons).toHaveLength(2);
      for (const button of buttons) {
        expect(button).toHaveClass("settings-action-button");
        expect(button).toBeDisabled();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("switches default OCR provider via select", async () => {
    const user = userEvent.setup();
    const lastChange = vi.fn<(settings: AppSettings) => void>();
    render(
      <ControlledHarness initial={createDefaultAppSettings()}>
        {(settings, setSettings) => (
          <OcrProviderSection
            settings={settings}
            onChange={(next) => {
              lastChange(next);
              setSettings(next);
            }}
          />
        )}
      </ControlledHarness>,
    );

    await user.selectOptions(screen.getByLabelText("默认 OCR 后端"), "paddleocr");

    const lastCall = lastChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.defaultOcrProviderId).toBe("paddleocr");
  });
});
