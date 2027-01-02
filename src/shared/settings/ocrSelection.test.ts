import { describe, expect, test } from "vitest";
import {
  createDefaultAppSettings, normalizeAppSettings, selectOcrProvider, hasOcrProviderConfiguration,
  saveOcrProviderConfiguration, validateAppSettings,
} from "./defaults";
import { createMemorySettingsBackend, createSettingsService } from "./service";

describe("OCR 默认意图与可执行状态", () => {
  test("未配置联网服务的默认意图可落盘，仍禁用执行", async () => {
    const backend = createMemorySettingsBackend();
    const writer = createSettingsService(backend);
    const pending = { ...createDefaultAppSettings(), defaultOcrProviderId: "paddleocr" };
    await writer.updateSettings(pending);
    const reloaded = await createSettingsService(backend).readSettings();
    expect(reloaded.defaultOcrProviderId).toBe("paddleocr");
    expect(reloaded.ocrProviders.find(p => p.id === "paddleocr")?.enabled).toBe(false);
  });

  test("只认可内置 provider 标识，不把被移除的配置当作默认", () => {
    expect(normalizeAppSettings({
      defaultOcrProviderId: "unrecognized-provider",
      ocrProviders: [{ id: "unrecognized-provider" }],
    }).defaultOcrProviderId).toBe("rapidocr");
  });

  test("选择未配置引擎不激活、保留未选端点与引用，重读保持选择", async () => {
    const initial = createDefaultAppSettings();
    initial.ocrProviders = initial.ocrProviders.map(p => p.id === "mineru" ? { ...p, endpoint: "https://fixture.example.test/api", apiKeyRef: "env:FIXTURE_OCR" } : p);
    const backend = createMemorySettingsBackend();
    const service = createSettingsService(backend);
    const pending = selectOcrProvider(initial, "paddleocr");
    expect(pending.ocrProviders.every(p => !p.enabled)).toBe(true);
    await service.updateSettings(pending);
    const reloaded = await createSettingsService(backend).readSettings();
    expect(reloaded.defaultOcrProviderId).toBe("paddleocr");
    expect(reloaded.ocrProviders.find(p => p.id === "mineru")).toMatchObject({
      endpoint: "https://fixture.example.test/api", apiKeyRef: "env:FIXTURE_OCR", enabled: false,
    });
    expect(selectOcrProvider(reloaded, "rapidocr").ocrProviders.find(p => p.id === "rapidocr")?.enabled).toBe(true);
  });

  test("旧禁用配置在归一化时不自行激活，旧默认及引用保留", () => {
    const legacy = createDefaultAppSettings();
    legacy.defaultOcrProviderId = "mineru";
    legacy.ocrProviders = legacy.ocrProviders.map(p => p.id === "mineru" ? { ...p, apiKeyRef: "keychain:mineru:configured", enabled: false } : p);
    const restored = normalizeAppSettings(legacy);
    expect(restored.defaultOcrProviderId).toBe("mineru");
    expect(restored.ocrProviders.find(p => p.id === "mineru")).toMatchObject({ apiKeyRef: "keychain:mineru:configured", enabled: false });
  });

  test.each(["", "mask...tail", "credential:fixture", "keychain:mineru:configured", "keychain:paddleocr", "env:"])("不把不可解析引用 %s 视为可执行配置", ref => {
    const provider = createDefaultAppSettings().ocrProviders.find(p => p.id === "paddleocr")!;
    expect(hasOcrProviderConfiguration({ ...provider, endpoint: "https://fixture.example.test", apiKeyRef: ref })).toBe(false);
  });

  test("明确保存配置才可启用当前已选且配置完整的服务，迟到非当前保存保持禁用", () => {
    const pending = selectOcrProvider(createDefaultAppSettings(), "paddleocr");
    const patch = { endpoint: "https://fixture.example.test", apiKeyRef: "env:FIXTURE_OCR" };
    const enabled = saveOcrProviderConfiguration(pending, "paddleocr", patch);
    expect(enabled.ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({ enabled: true, ...patch });
    expect(saveOcrProviderConfiguration(selectOcrProvider(pending, "rapidocr"), "paddleocr", patch).ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({ enabled: false, ...patch });
    const invalid = { ...enabled, ocrProviders: enabled.ocrProviders.map(p => p.id === "paddleocr" ? { ...p, endpoint: "http://fixture.example.test" } : p) };
    expect(validateAppSettings(invalid).valid).toBe(false);
    expect(saveOcrProviderConfiguration(pending, "paddleocr", { ...patch, endpoint: "http://fixture.example.test" }).ocrProviders.find(p => p.id === "paddleocr")?.enabled).toBe(false);
  });
});

describe("OCR 本地部署迁移仅记录元数据（ISS-UX-28 阶段一）", () => {
  test("默认云端、RapidOCR 与原始默认选择不变", () => {
    const defaults = createDefaultAppSettings();
    expect(defaults.defaultOcrProviderId).toBe("rapidocr");
    expect(defaults.ocrProviders.find(p => p.id === "rapidocr")).toMatchObject({ enabled: true, requiresNetworkConsent: false });
    for (const id of ["paddleocr", "mineru"]) {
      expect(defaults.ocrProviders.find(p => p.id === id)).toMatchObject({ deployment: "cloud", enabled: false, requiresNetworkConsent: true });
    }
  });

  test("旧规范回环仅推断本地元数据，保持地址/凭据/禁用与上传确认", () => {
    const settings = normalizeAppSettings({ defaultOcrProviderId: "mineru", ocrProviders: [
      { id: "mineru", endpoint: "http://127.0.0.1:8888/api/", apiKeyRef: "env:FIXTURE_OCR", enabled: false },
    ] });
    expect(settings.defaultOcrProviderId).toBe("mineru");
    expect(settings.ocrProviders.find(p => p.id === "mineru")).toMatchObject({
      deployment: "local", endpoint: "http://127.0.0.1:8888/api/", apiKeyRef: "env:FIXTURE_OCR", enabled: false, requiresNetworkConsent: true,
    });
    expect(JSON.stringify(normalizeAppSettings(settings))).toBe(JSON.stringify(settings));
  });

  test("明确云端不迁移；不合法本地意图或旧无同意标记不自动激活", () => {
    const settings = normalizeAppSettings({ ocrProviders: [
      { id: "paddleocr", deployment: "local", endpoint: "https://fixture.example.test", enabled: true, requiresNetworkConsent: false },
      { id: "mineru", deployment: "cloud", endpoint: "http://127.0.0.1:8888", enabled: false },
    ] });
    expect(settings.ocrProviders.find(p => p.id === "paddleocr")).toMatchObject({ deployment: "cloud", enabled: false, requiresNetworkConsent: true });
    expect(settings.ocrProviders.find(p => p.id === "mineru")).toMatchObject({ deployment: "cloud", enabled: false, requiresNetworkConsent: true });
  });

  test("编辑已迁移本地配置至 HTTPS 时不保留过时本地标签或移除确认", () => {
    const initial = normalizeAppSettings({ defaultOcrProviderId: "mineru", ocrProviders: [
      { id: "mineru", endpoint: "http://127.0.0.1:8888", enabled: false },
    ] });
    const next = saveOcrProviderConfiguration(initial, "mineru", { endpoint: "https://fixture.example.test/api", apiKeyRef: "env:FIXTURE_OCR" });
    expect(next.ocrProviders.find(p => p.id === "mineru")).toMatchObject({ deployment: "cloud", requiresNetworkConsent: true, enabled: true });
  });
});

test("旧设置无镜像字段，明确合法前缀往返且非法值不落盘", async () => {
  expect(normalizeAppSettings({}).ocrModelDownloadPrefix).toBeUndefined();
  const service = createSettingsService(createMemorySettingsBackend());
  const initial = { ...createDefaultAppSettings(), ocrModelDownloadPrefix: "https://mirror.example.test/models" };
  await service.updateSettings(initial);
  expect((await service.readSettings()).ocrModelDownloadPrefix).toBe(initial.ocrModelDownloadPrefix);
  for (const prefix of ["http://mirror.example.test", "https://fixture:secret@mirror.example.test", "https://@mirror.example.test", "https://mirror.example.test/?token=fixture", "https://mirror.example.test/#part"]) {
    await expect(service.updateSettings({ ...initial, ocrModelDownloadPrefix: prefix })).rejects.toThrow("模型下载地址前缀");
    expect((await service.readSettings()).ocrModelDownloadPrefix).toBe(initial.ocrModelDownloadPrefix);
  }
  await service.updateSettings({ ...initial, ocrModelDownloadPrefix: undefined });
  expect((await service.readSettings()).ocrModelDownloadPrefix).toBeUndefined();
});
