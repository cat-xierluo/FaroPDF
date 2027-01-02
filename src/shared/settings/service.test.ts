import { beforeEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "./defaults";
import {
  APP_SETTINGS_STORAGE_KEY,
  createLocalStorageSettingsBackend,
  createRuntimeSettingsBackend,
  createSettingsService,
  type SettingsBackend,
} from "./service";

describe("settings service", () => {
  test("升级判断可以区分无设置的新安装和未保存版本标记的旧安装", async () => {
    const readSettings = vi.fn(async (): Promise<unknown> => null);
    const writeSettings = vi.fn(async () => null);
    const service = createSettingsService({ readSettings, writeSettings });

    expect((await service.readSettingsWithPresence()).hadPersistedSettings).toBe(false);
    readSettings.mockResolvedValueOnce({ themePreference: "dark" });
    const oldInstallation = await service.readSettingsWithPresence();
    expect(oldInstallation.hadPersistedSettings).toBe(true);
    expect(oldInstallation.settings.themePreference).toBe("dark");
    expect(oldInstallation.settings.lastReleaseLogVersion).toBeUndefined();
  });

  test("并发更新按序落盘，较早写入失败也能继续保存下一个标签的设置", async () => {
    let fail!: () => void;
    const writeSettings = vi.fn<SettingsBackend["writeSettings"]>()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error("busy")); }))
      .mockResolvedValueOnce(null);
    const service = createSettingsService({ readSettings: async () => null, writeSettings });
    const first = service.updateSettings(createDefaultAppSettings());
    const next = service.updateSettings({ ...createDefaultAppSettings(), defaultZoom: 2 });
    await Promise.resolve();
    expect(writeSettings).toHaveBeenCalledTimes(1);
    fail();
    await expect(first).rejects.toThrow("busy");
    await expect(next).resolves.toMatchObject({ defaultZoom: 2 });
    expect(writeSettings).toHaveBeenCalledTimes(2);
  });

  test("localStorage 属性不可读时可在当前会话更改阅读设置", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true, get() { throw new Error("blocked"); },
      });
      const backend = createRuntimeSettingsBackend();
      const settings = { ...createDefaultAppSettings(), defaultZoom: 1.5, defaultZoomMode: "custom" as const };
      await backend.writeSettings(settings);
      expect(await backend.readSettings()).toEqual(settings);
    } finally {
      Object.defineProperty(globalThis, "localStorage", descriptor);
    }
  });

  let backend: SettingsBackend;

  beforeEach(() => {
    backend = {
      readSettings: vi.fn(),
      writeSettings: vi.fn(),
    };
  });

  test("reads default settings when no persisted settings exist", async () => {
    vi.mocked(backend.readSettings).mockResolvedValue(null);
    const service = createSettingsService(backend);

    const settings = await service.readSettings();

    expect(settings.defaultSavePolicy).toBe("always-export-copy");
    expect(settings.themePreference).toBe("light");
    expect(settings.defaultOcrProviderId).toBe("rapidocr");
    expect(settings.requireNetworkOcrConfirmation).toBe(true);
    expect(settings.autoUpdateCheck).toBe(true);
  });

  test("preserves persisted autoUpdateCheck=false across readSettings", async () => {
    // ISS-021 follow-up（DEC-056）：用户切到 false 持久化后，重新读取不应当被
    // 默认值覆盖。模拟 0.1.0-alpha.10 之前 release 的旧持久化数据无该字段时
    // 才退回默认 true。
    vi.mocked(backend.readSettings).mockResolvedValue({ autoUpdateCheck: false });
    const service = createSettingsService(backend);

    const settings = await service.readSettings();

    expect(settings.autoUpdateCheck).toBe(false);
  });

  test("falls back to default autoUpdateCheck=true when persisted payload omits the field", async () => {
    // 旧版本 release 没有 autoUpdateCheck 字段，读取时按默认值补齐。
    vi.mocked(backend.readSettings).mockResolvedValue({});
    const service = createSettingsService(backend);

    const settings = await service.readSettings();

    expect(settings.autoUpdateCheck).toBe(true);
  });

  test("preserves persisted dark theme preference across readSettings", async () => {
    vi.mocked(backend.readSettings).mockResolvedValue({ themePreference: "dark" });
    const service = createSettingsService(backend);

    const settings = await service.readSettings();

    expect(settings.themePreference).toBe("dark");
  });

  test("updates settings through a sanitized storage view", async () => {
    const rawKey = "paddle-secret-123456";
    vi.mocked(backend.writeSettings).mockImplementation(async (settings) => settings);
    const service = createSettingsService(backend);
    const settings = createDefaultAppSettings();
    settings.defaultOcrProviderId = "paddleocr";
    settings.ocrProviders = settings.ocrProviders.map((provider) =>
      provider.id === "paddleocr"
        ? {
            ...provider,
            enabled: true,
            endpoint: "https://ocr.example.test/paddle",
            apiKeyRef: rawKey,
          }
        : provider,
    );

    const updated = await service.updateSettings(settings);

    expect(backend.writeSettings).toHaveBeenCalledTimes(1);
    const stored = vi.mocked(backend.writeSettings).mock.calls[0]?.[0];
    expect(JSON.stringify(stored)).not.toContain(rawKey);
    expect(stored?.ocrProviders.find((provider) => provider.id === "paddleocr")?.apiKeyRef).toBe("padd...3456");
    expect(JSON.stringify(updated)).not.toContain(rawKey);
  });

  test.each([0, 0.24, 4.01, 85, NaN, Infinity])("异常倍率 %s 读回时单独复原，写入时仍拒绝", async (defaultZoom) => {
    const service = createSettingsService(backend);
    const invalid = { ...createDefaultAppSettings(), defaultZoom, themePreference: "dark" as const };
    vi.mocked(backend.readSettings).mockResolvedValue(invalid);
    expect(await service.readSettings()).toMatchObject({ defaultZoom: 1, themePreference: "dark" });
    expect(service.validateSettings(invalid).valid).toBe(false);
    await expect(service.updateSettings(invalid)).rejects.toThrow("默认缩放");
    expect(backend.writeSettings).not.toHaveBeenCalled();
  });

  test.each([0.25, 0.85, 4])("合法倍率 %s 在读写时保持不变", async (defaultZoom) => {
    const service = createSettingsService(backend);
    const valid = { ...createDefaultAppSettings(), defaultZoom };
    vi.mocked(backend.readSettings).mockResolvedValue(valid);
    expect((await service.readSettings()).defaultZoom).toBe(defaultZoom);
    expect((await service.updateSettings(valid)).defaultZoom).toBe(defaultZoom);
    expect(backend.writeSettings).toHaveBeenCalledOnce();
  });

  test("rejects invalid settings without leaking raw keys", async () => {
    const rawKey = "mineru-secret-abcdef";
    const service = createSettingsService(backend);
    const settings = createDefaultAppSettings();
    settings.defaultOcrProviderId = "mineru";
    settings.ocrProviders = settings.ocrProviders.map((provider) =>
      provider.id === "mineru"
        ? {
            ...provider,
            enabled: true,
            endpoint: "",
            apiKeyRef: rawKey,
          }
        : provider,
    );

    await expect(service.updateSettings(settings)).rejects.toThrow("设置校验失败");

    try {
      await service.updateSettings(settings);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(rawKey);
    }
    expect(backend.writeSettings).not.toHaveBeenCalled();
  });
});

describe("settings service × localStorage backend（ISS-RDR-05 浏览器持久化）", () => {
  /** 最小 localStorage 模拟（jsdom 之外也可运行）。 */
  function createFakeStorage(): Pick<Storage, "getItem" | "setItem"> & { dump(): Map<string, string> } {
    const store = new Map<string, string>();
    return {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      dump: () => store,
    };
  }

  test("空存储读取返回 null → readSettings 走默认值", async () => {
    const storage = createFakeStorage();
    const service = createSettingsService(createLocalStorageSettingsBackend(storage));

    const settings = await service.readSettings();

    expect(settings.themePreference).toBe("light");
    expect(settings.recentFiles).toEqual([]);
  });

  test("updateSettings → 新 service 实例 readSettings 还原（重启持久化）", async () => {
    const storage = createFakeStorage();
    const writer = createSettingsService(createLocalStorageSettingsBackend(storage));

    const next = createDefaultAppSettings();
    next.themePreference = "dark";
    next.defaultZoom = 2;
    next.defaultViewMode = "single";
    next.resumeLastPage = false;
    next.pageNumberIndicator = "page-prefix";
    next.recentFiles = [
      { path: "/docs/a.pdf", name: "a.pdf", lastOpenedAt: "2026-08-30T00:00:00.000Z", lastPage: 3, lastZoom: 1.5 },
    ];
    await writer.updateSettings(next);

    // 模拟「重启」：新 App 创建新 service 实例读同一存储。
    const reader = createSettingsService(createLocalStorageSettingsBackend(storage));
    const restored = await reader.readSettings();

    expect(restored.themePreference).toBe("dark");
    expect(restored.defaultZoom).toBe(2);
    expect(restored.defaultViewMode).toBe("single");
    expect(restored.resumeLastPage).toBe(false);
    expect(restored.pageNumberIndicator).toBe("page-prefix");
    expect(restored.recentFiles).toEqual(next.recentFiles);
    // 落盘 key 与格式（production reload spec 同一锚点）
    expect(storage.dump().has(APP_SETTINGS_STORAGE_KEY)).toBe(true);
    expect(storage.dump().get(APP_SETTINGS_STORAGE_KEY)).toContain("/docs/a.pdf");
  });

  test("损坏 JSON 按「无存量」处理，不抛错", async () => {
    const storage = createFakeStorage();
    storage.setItem(APP_SETTINGS_STORAGE_KEY, "{not-json");
    const service = createSettingsService(createLocalStorageSettingsBackend(storage));

    const settings = await service.readSettings();

    expect(settings.themePreference).toBe("light");
  });
});
