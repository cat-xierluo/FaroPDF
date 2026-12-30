import { invoke } from "@tauri-apps/api/core";
import {
  exportSafeAppSettings,
  normalizeAppSettings,
  sanitizeAppSettingsForStorage,
  validateAppSettings,
  type SettingsValidationResult,
} from "./defaults";
import type { AppSettings } from "./types";

export interface SettingsBackend {
  readSettings: () => Promise<unknown | null>;
  writeSettings: (settings: AppSettings) => Promise<unknown | null>;
}

export interface SettingsService {
  readSettings: () => Promise<AppSettings>;
  readSettingsWithPresence: () => Promise<{ settings: AppSettings; hadPersistedSettings: boolean }>;
  updateSettings: (settings: AppSettings) => Promise<AppSettings>;
  validateSettings: (settings: AppSettings) => SettingsValidationResult;
  exportSafeView: (settings: AppSettings) => AppSettings;
}

type TauriInvoker = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export function createTauriSettingsBackend(invoker: TauriInvoker = invoke): SettingsBackend {
  return {
    readSettings: () => invoker<unknown | null>("read_app_settings"),
    writeSettings: (settings) => invoker<unknown | null>("write_app_settings", { settings }),
  };
}

/** 浏览器降级后端的 localStorage key（production reload spec 断言用）。 */
export const APP_SETTINGS_STORAGE_KEY = "faropdf:app-settings";

/**
 * ISS-RDR-05：浏览器（vite dev / Playwright / jsdom）持久化后端。
 * Tauri webview 之外没有 invoke，设置落到 localStorage，让「重启保留」
 * 在浏览器也可真实验证（reload 前后对照）。解析失败按「无存量」返回 null。
 */
export function createLocalStorageSettingsBackend(storage: Pick<Storage, "getItem" | "setItem">): SettingsBackend {
  return {
    readSettings: async () => {
      const raw = storage.getItem(APP_SETTINGS_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    },
    writeSettings: async (settings) => {
      storage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      return settings;
    },
  };
}

/** 非 Tauri、无 DOM storage 的内存后端。设置只在本次会话有效。 */
export function createMemorySettingsBackend(): SettingsBackend {
  let stored: unknown = null;
  return {
    readSettings: async () => stored,
    writeSettings: async (settings) => {
      stored = settings;
      return settings;
    },
  };
}

/**
 * ISS-RDR-05：按运行时选择持久化后端——Tauri webview 走 Rust settings.json
 * （app_config_dir），浏览器走 localStorage。App 启动 hydrate 与 updateSettings
 * 共用同一实例；两个世界的数据互不迁移（打包版不读浏览器 key）。
 */
export function createRuntimeSettingsBackend(): SettingsBackend {
  const globals = globalThis as { __TAURI_INTERNALS__?: unknown };
  if (globals.__TAURI_INTERNALS__) {
    return createTauriSettingsBackend();
  }
  const windowWithStorage = globalThis as { localStorage?: Storage };
  try {
    const storage = windowWithStorage.localStorage;
    if (storage) return createLocalStorageSettingsBackend(storage);
  } catch {
    // 隐私浏览可能禁止访问 localStorage 属性。
  }
  return createMemorySettingsBackend();
}

export function createSettingsService(backend: SettingsBackend = createTauriSettingsBackend()): SettingsService {
  // 批量打开时多个标签会先后更新最近记录。按调用顺序落盘，写入失败不阻塞下一次。
  let writes: Promise<void> = Promise.resolve();
  return {
    async readSettings() {
      const persistedSettings = await backend.readSettings();
      return exportSafeAppSettings(normalizeAppSettings(persistedSettings));
    },

    async readSettingsWithPresence() {
      const persisted = await backend.readSettings();
      return { settings: exportSafeAppSettings(normalizeAppSettings(persisted)),
        hadPersistedSettings: !!persisted && typeof persisted === "object" && !Array.isArray(persisted) };
    },

    async updateSettings(settings) {
      const storageSettings = sanitizeAppSettingsForStorage(settings);
      const validation = validateAppSettings(storageSettings);
      if (!validation.valid) {
        throw new Error(`设置校验失败：${validation.errors.join("；")}`);
      }

      const pending = writes.then(() => backend.writeSettings(storageSettings));
      writes = pending.then(() => undefined, () => undefined);
      const persistedSettings = await pending;
      return exportSafeAppSettings(normalizeAppSettings(persistedSettings ?? storageSettings));
    },

    validateSettings(settings) {
      return validateAppSettings(sanitizeAppSettingsForStorage(settings));
    },

    exportSafeView(settings) {
      return exportSafeAppSettings(settings);
    },
  };
}
