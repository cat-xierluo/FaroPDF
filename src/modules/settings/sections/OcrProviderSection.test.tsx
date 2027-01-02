import { invoke } from "@tauri-apps/api/core";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings, exportSafeAppSettings } from "../../../shared/settings/defaults";
import { createMemorySettingsBackend, createSettingsService } from "../../../shared/settings/service";
import type { AppSettings } from "../../../shared/settings/types";
import { OcrProviderSection } from "./OcrProviderSection";
import { ControlledHarness } from "./testUtils";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function mount(initial = createDefaultAppSettings()) {
  const service = createSettingsService(createMemorySettingsBackend());
  const writes: Promise<AppSettings>[] = [];
  const lastChange = vi.fn<(settings: AppSettings) => void>();
  render(<ControlledHarness initial={initial}>
    {(settings, setSettings) => <OcrProviderSection settings={settings} onChange={next => {
      lastChange(next);
      setSettings(next);
      writes.push(service.updateSettings(next));
    }} />}
  </ControlledHarness>);
  return { service, writes, lastChange };
}

describe("OcrProviderSection", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

  test("shows three engine cards and only the selected engine; advanced local paths are collapsed", async () => {
    const user = userEvent.setup();
    const { lastChange } = mount();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("radio", { name: "RapidOCR（本机）" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "PaddleOCR" })).not.toBeChecked();
    expect(screen.getByRole("region", { name: "本机识别模块" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "PaddleOCR 配置" })).not.toBeInTheDocument();
    const details = screen.getByText("高级配置").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await user.click(screen.getByText("高级配置"));
    await user.type(screen.getByLabelText("模型目录"), "/fixture/models");
    expect(lastChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存高级配置" }));
    expect(lastChange.mock.calls.at(-1)?.[0].ocrModelDir).toBe("/fixture/models");
    expect(invoke).not.toHaveBeenCalled();
  });

  test("mirror only saves explicitly, native selection cancellation and failure are visible", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const initial = createDefaultAppSettings();
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "read_app_settings") return {} as never;
      if (command === "ocr_setup_status") return { python: "/fixture/python", deps_ok: false, models: [], missing_dependencies: [], models_ok: false, ready: false } as never;
      if (command === "ocr_setup_import_models") return false as never;
      throw Error("unexpected IPC");
    });
    const user = userEvent.setup();
    const { lastChange } = mount(initial);
    await user.click(screen.getByText("高级配置"));
    const field = screen.getByLabelText("模型下载地址前缀");
    await user.type(field, "http://mirror.example.test");
    await user.click(screen.getByRole("button", { name: "保存高级配置" }));
    expect(screen.getByRole("status")).toHaveTextContent("HTTPS");
    expect(lastChange).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, "https://mirror.example.test/models");
    expect(screen.getByRole("button", { name: "从本地文件安装" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "保存高级配置" }));
    expect(lastChange.mock.calls.at(-1)?.[0].ocrModelDownloadPrefix).toBe("https://mirror.example.test/models");
    // Host readback still reflects the old settings, so neither picker nor installation can run.
    await user.click(screen.getByRole("button", { name: "从本地文件安装" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("尚未确认落盘"));
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_import_models");
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
  });

  test("native picker uses no file path IPC; cancellation and host failure do not report success", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    let outcome: "cancel" | "failed" | "done" = "cancel";
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "read_app_settings") return {} as never;
      if (command === "ocr_setup_status") return { python: "/fixture/python", deps_ok: false, models: [], missing_dependencies: [], models_ok: false, ready: false } as never;
      if (command === "ocr_setup_import_models") {
        if (outcome === "failed") throw "模型 SHA-256 校验失败";
        return (outcome === "done") as never;
      }
      throw Error("unexpected IPC");
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText("高级配置"));
    await user.click(screen.getByRole("button", { name: "从本地文件安装" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已取消"));
    expect(invoke).toHaveBeenCalledWith("ocr_setup_import_models");
    outcome = "failed";
    await user.click(screen.getByRole("button", { name: "从本地文件安装" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("SHA-256 校验失败"));
    const updated = vi.fn();
    window.addEventListener("faropdf:ocr-models-imported", updated);
    try {
      outcome = "done";
      await user.click(screen.getByRole("button", { name: "从本地文件安装" }));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("模型已导入"));
      expect(updated).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("faropdf:ocr-models-imported", updated); }
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
  });

  test("persists pending selection, explicit config save and switching with all existing refs retained", async () => {
    const user = userEvent.setup();
    const initial = createDefaultAppSettings();
    initial.ocrProviders = initial.ocrProviders.map(p => p.id === "mineru" ? { ...p, apiKeyRef: "keychain:mineru:configured", endpoint: "https://fixture.example.test/mineru" } : p);
    const { service, writes, lastChange } = mount(initial);
    await user.click(screen.getByRole("radio", { name: "PaddleOCR" }));
    await Promise.all(writes);
    const pending = await service.readSettings();
    expect(pending.defaultOcrProviderId).toBe("paddleocr");
    expect(pending.ocrProviders.find(p => p.id === "paddleocr")?.enabled).toBe(false);
    expect(screen.queryByRole("region", { name: "本机识别模块" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "MinerU 配置" })).not.toBeInTheDocument();
    const before = lastChange.mock.calls.length;
    await user.type(screen.getByLabelText("PaddleOCR 服务地址"), "https://fixture.example.test/paddle");
    await user.type(screen.getByLabelText("PaddleOCR API Key 引用（可选）"), "env:FIXTURE_OCR");
    expect(lastChange).toHaveBeenCalledTimes(before);
    const save = screen.getByRole("button", { name: "保存服务配置" });
    expect(save).toHaveClass("settings-action-button");
    await user.click(save);
    await Promise.all(writes);
    expect((await service.readSettings()).ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({
      enabled: true, endpoint: "https://fixture.example.test/paddle", apiKeyRef: "env:FIXTURE_OCR",
    });
    await user.click(screen.getByRole("radio", { name: "MinerU" }));
    await Promise.all(writes);
    const next = await service.readSettings();
    expect(next.defaultOcrProviderId).toBe("mineru");
    expect(next.ocrProviders.find(p => p.id === "mineru")).toMatchObject({ enabled: true, apiKeyRef: "keychain:mineru:configured" });
    expect(next.ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({ enabled: false, apiKeyRef: "env:FIXTURE_OCR", endpoint: "https://fixture.example.test/paddle" });
    expect(invoke).not.toHaveBeenCalled();
  });

  test("raw or unsupported reference does not replace preserved credential or activate a provider", async () => {
    const user = userEvent.setup();
    const initial = createDefaultAppSettings();
    initial.defaultOcrProviderId = "paddleocr";
    initial.ocrProviders = initial.ocrProviders.map(p => p.id === "paddleocr" ? { ...p, apiKeyRef: "fixture-raw-only-text" } : p);
    const { lastChange } = mount(exportSafeAppSettings(initial));
    const field = screen.getByLabelText("PaddleOCR API Key 引用（可选）");
    expect(field).toHaveValue("");
    expect(screen.queryByDisplayValue("fixture-raw-only-text")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("PaddleOCR 服务地址"), "https://fixture.example.test");
    await user.type(field, "credential:fixture");
    await user.click(screen.getByRole("button", { name: "保存服务配置" }));
    expect(screen.getByRole("status")).toHaveTextContent("请输入有效");
    expect(lastChange).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  test("local status is a read-only host receipt, not installation", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.mocked(invoke).mockImplementation(async command => command === "read_app_settings" ? {} as never : { python: "/fixture/python", deps_ok: true, models: [], missing_dependencies: [], models_ok: true, ready: true } as never);
    mount();
    await waitFor(() => expect(screen.getByLabelText("本机环境状态")).toHaveTextContent("已就绪"));
    expect(invoke).toHaveBeenCalledWith("ocr_setup_status");
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
  });

  test("keychain late response updates captured provider only after changing default", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    let resolve!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "store_ocr_provider_key") return new Promise(resolver => { resolve = resolver; });
      return Promise.reject(new Error("fixture unavailable"));
    });
    const user = userEvent.setup();
    const initial = { ...createDefaultAppSettings(), defaultOcrProviderId: "paddleocr" };
    const { service, writes, lastChange } = mount(initial);
    const input = screen.getByLabelText("PaddleOCR API Key（存入钥匙串）");
    const synthetic = "fixture-only-text";
    await user.type(input, synthetic);
    expect(input).toHaveValue(synthetic);
    expect(lastChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存到钥匙串" }));
    await user.click(screen.getByRole("radio", { name: "MinerU" }));
    await act(async () => resolve("keychain:paddleocr:configured"));
    await Promise.all(writes);
    const next = await service.readSettings();
    expect(next.defaultOcrProviderId).toBe("mineru");
    expect(next.ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({ apiKeyRef: "keychain:paddleocr:configured", enabled: false });
    expect(next.ocrProviders.find(p => p.id === "mineru")?.apiKeyRef).toBe("");
    expect(JSON.stringify(next)).not.toContain(synthetic);
    expect(invoke).toHaveBeenCalledWith("store_ocr_provider_key", { providerId: "paddleocr", secret: synthetic });
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("selected desktop keychain action retains the disabled shared button style", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const user = userEvent.setup();
    mount({ ...createDefaultAppSettings(), defaultOcrProviderId: "paddleocr" });
    expect(screen.getByRole("button", { name: "保存到钥匙串" })).toHaveClass("settings-action-button");
    expect(screen.getByRole("button", { name: "保存到钥匙串" })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "MinerU" }));
    expect(screen.getByRole("button", { name: "保存到钥匙串" })).toHaveClass("settings-action-button");
    expect(screen.getByRole("button", { name: "保存到钥匙串" })).toBeDisabled();
  });
});
