import { invoke } from "@tauri-apps/api/core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import { OcrProviderSection } from "./OcrProviderSection";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("OCR 钥匙串输入", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

  test("桌面输入可逐字编辑，仅保存引用到设置", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.mocked(invoke).mockResolvedValue("keychain:paddleocr:configured");
    const user = userEvent.setup();
    const onChange = vi.fn();
    const settings = { ...createDefaultAppSettings(), defaultOcrProviderId: "paddleocr" };
    render(<OcrProviderSection settings={settings} onChange={onChange} />);
    const field = screen.getByLabelText("PaddleOCR API Key（存入钥匙串）");
    const button = screen.getByRole("button", { name: "保存到钥匙串" });
    const synthetic = "fixture-only-text";
    expect(button).toBeDisabled();
    await user.type(field, synthetic);
    expect(field).toHaveValue(synthetic);
    expect(invoke).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("store_ocr_provider_key", { providerId: "paddleocr", secret: synthetic }));
    await screen.findByRole("status");
    expect(field).toHaveValue("");
    expect(button).toBeDisabled();
    const updated = onChange.mock.calls.at(-1)?.[0];
    expect(updated?.ocrProviders.find((p: { id: string }) => p.id === "paddleocr")?.apiKeyRef).toBe("keychain:paddleocr:configured");
    expect(JSON.stringify(updated)).not.toContain(synthetic);
  });
});
