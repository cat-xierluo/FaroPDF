import type { OcrProviderConfig, OcrProviderType } from "../ocr/types";
import { inferOcrServiceDeployment, isAllowedOcrEndpoint, isCredentialReference, isMaskedSecret, isSafeApiKeyRef } from "../ocr/providerSecurity";
import type { PdfViewMode, ZoomMode } from "../pdf/types";
import type {
  AppSettings,
  AppThemePreference,
  DefaultSavePolicy,
  PageNumberIndicator,
  PdfOpenMode,
  RecentPdfFile,
} from "./types";

const DEFAULT_RECENT_FILE_LIMIT = 20;
export const MIN_DEFAULT_ZOOM = 0.25;
export const MAX_DEFAULT_ZOOM = 4;

export function isValidDefaultZoom(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= MIN_DEFAULT_ZOOM && value <= MAX_DEFAULT_ZOOM;
}

const allowedViewModes = new Set<PdfViewMode>(["continuous", "single", "double"]);
function isZoomMode(value: unknown): value is ZoomMode {
  return value === "fit-width" || value === "fit-page" || value === "custom";
}
const allowedSavePolicies = new Set<DefaultSavePolicy>([
  "always-export-copy",
  "ask-each-time",
  "allow-overwrite-with-confirmation",
]);
const allowedThemePreferences = new Set<AppThemePreference>(["light", "dark"]);
const allowedPdfOpenModes = new Set<PdfOpenMode>([
  "always-external",
  "system-default",
  "ask-each-time",
]);
const allowedPageNumberIndicators = new Set<PageNumberIndicator>([
  "current-only",
  "current-of-total",
  "page-prefix",
]);
const networkProviderTypes = new Set<OcrProviderType>(["paddleocr", "mineru"]);
const localProviderTypes = new Set<OcrProviderType>(["rapidocr"]);

export interface SettingsValidationResult {
  valid: boolean;
  errors: string[];
}

function createDefaultOcrProviders(): OcrProviderConfig[] {
  return [
    {
      id: "rapidocr",
      type: "rapidocr",
      displayName: "RapidOCR（本机）",
      enabled: true,
      requiresNetworkConsent: false,
    },
    {
      id: "paddleocr",
      type: "paddleocr",
      displayName: "PaddleOCR",
      deployment: "cloud",
      endpoint: "",
      apiKeyRef: "",
      enabled: false,
      requiresNetworkConsent: true,
    },
    {
      id: "mineru",
      type: "mineru",
      displayName: "MinerU",
      deployment: "cloud",
      endpoint: "https://mineru.net/api/v4",
      apiKeyRef: "",
      enabled: false,
      requiresNetworkConsent: true,
    },
  ];
}

export function createDefaultAppSettings(): AppSettings {
  return {
    defaultZoom: 1,
    defaultZoomMode: "fit-width",
    defaultViewMode: "continuous",
    defaultSavePolicy: "always-export-copy",
    themePreference: "light",
    recentFiles: [],
    defaultOcrProviderId: "rapidocr",
    requireNetworkOcrConfirmation: true,
    ocrProviders: createDefaultOcrProviders(),
    autoUpdateCheck: true,
    showReleaseLog: true,
    language: "zh-CN",
    // ISS-NEW-G（2026-06-22 收口）：外部 PDF 打开方式偏好等 4 字段默认值。
    pdfOpenMode: "ask-each-time",
    resumeLastPage: true,
    pageNumberIndicator: "current-of-total",
  };
}

export function maskSecret(secret: string): string {
  if (secret.length === 0) {
    return "";
  }

  if (secret.length <= 4) {
    return "***";
  }

  return `${secret.slice(0, 4)}...${secret.slice(-4)}`;
}

export function sanitizeApiKeyRefForStorage(apiKeyRef: string | undefined): string | undefined {
  if (apiKeyRef === undefined) {
    return undefined;
  }

  const trimmed = apiKeyRef.trim();
  if (trimmed.length === 0) {
    return "";
  }

  if (isCredentialReference(trimmed) || isMaskedSecret(trimmed)) {
    return trimmed;
  }

  return maskSecret(trimmed);
}

export function exportSafeAppSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    ocrModelDownloadPrefix: normalizeOcrModelDownloadPrefix(settings.ocrModelDownloadPrefix),
    recentFiles: settings.recentFiles.map((file) => ({ ...file })),
    ocrProviders: settings.ocrProviders.map((provider) => ({
      ...provider,
      apiKeyRef: sanitizeApiKeyRefForDisplay(provider.apiKeyRef),
    })),
  };
}

export function sanitizeAppSettingsForStorage(settings: AppSettings): AppSettings {
  const normalized = normalizeAppSettings(settings);

  return {
    ...normalized,
    // 读回可修复旧数据。写入仍校验调用方的原值，不能用默认值掩盖非法提交。
    defaultZoom: settings.defaultZoom,
    defaultZoomMode: settings.defaultZoomMode,
    defaultViewMode: settings.defaultViewMode,
    ocrModelDownloadPrefix: settings.ocrModelDownloadPrefix?.trim() || undefined,
    ocrProviders: normalized.ocrProviders.map((provider) => ({
      ...provider,
      apiKeyRef: sanitizeApiKeyRefForStorage(provider.apiKeyRef),
    })),
  };
}

/** Valid mirrors are explicit HTTPS directory prefixes, without userinfo, query or fragment. */
export function normalizeOcrModelDownloadPrefix(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const prefix = value.trim();
  const authority = prefix.slice(8).split(/[/?#]/)[0];
  if (!prefix.startsWith("https://") || /[\\\s]/.test(prefix) || !authority || authority.includes("@")) return undefined;
  try {
    const url = new URL(prefix);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || prefix.includes("?") || prefix.includes("#")) return undefined;
    return prefix;
  } catch { return undefined; }
}

export function normalizeAppSettings(input: unknown): AppSettings {
  const defaults = createDefaultAppSettings();
  if (!isRecord(input)) {
    return defaults;
  }

  const legacyFitPage = !isZoomMode(input.defaultZoomMode) && input.fitPageOnOpen === true && input.defaultViewMode !== "double";
  return {
    defaultSaveDirectory:
      typeof input.defaultSaveDirectory === "string" ? input.defaultSaveDirectory : defaults.defaultSaveDirectory,
    defaultZoom: isValidDefaultZoom(input.defaultZoom) ? input.defaultZoom : defaults.defaultZoom,
    // Legacy fit-width was a layout alias. The old automatic fit-page flag
    // moves to continuous + readable fit-width; only an explicit old manual
    // fitPageOnOpen=false with a valid multiplier becomes custom. New explicit
    // zoom/layout modes (including optional fit-page) are preserved.
    defaultZoomMode: input.defaultViewMode === "fit-width" ? "fit-width"
      : isZoomMode(input.defaultZoomMode) ? input.defaultZoomMode
      : input.fitPageOnOpen === false && isValidDefaultZoom(input.defaultZoom) ? "custom" : defaults.defaultZoomMode,
    defaultViewMode: legacyFitPage || input.defaultViewMode === "fit-width" ? defaults.defaultViewMode
      : isPdfViewMode(input.defaultViewMode) ? input.defaultViewMode : defaults.defaultViewMode,
    defaultSavePolicy: isDefaultSavePolicy(input.defaultSavePolicy)
      ? input.defaultSavePolicy
      : defaults.defaultSavePolicy,
    themePreference: isAppThemePreference(input.themePreference)
      ? input.themePreference
      : defaults.themePreference,
    recentFiles: normalizeRecentFiles(input.recentFiles),
    defaultOcrProviderId:
      typeof input.defaultOcrProviderId === "string" &&
      defaults.ocrProviders.some(provider => provider.id === input.defaultOcrProviderId)
        ? input.defaultOcrProviderId
        : defaults.defaultOcrProviderId,
    ocrModelDownloadPrefix: normalizeOcrModelDownloadPrefix(input.ocrModelDownloadPrefix),
    ocrModelDir: typeof input.ocrModelDir === "string" && input.ocrModelDir.trim() ? input.ocrModelDir : undefined,
    ocrPythonPath: typeof input.ocrPythonPath === "string" && input.ocrPythonPath.trim() ? input.ocrPythonPath : undefined,
    ocrProviders: normalizeOcrProviders(input.ocrProviders),
    requireNetworkOcrConfirmation:
      typeof input.requireNetworkOcrConfirmation === "boolean"
        ? input.requireNetworkOcrConfirmation
        : defaults.requireNetworkOcrConfirmation,
    autoUpdateCheck:
      typeof input.autoUpdateCheck === "boolean" ? input.autoUpdateCheck : defaults.autoUpdateCheck,
    showReleaseLog: typeof input.showReleaseLog === "boolean" ? input.showReleaseLog : true,
    lastReleaseLogVersion: typeof input.lastReleaseLogVersion === "string" && /^\d+\.\d+\.\d+$/.test(input.lastReleaseLogVersion) ? input.lastReleaseLogVersion : undefined,
    language:
      input.language === "en" || input.language === "zh-CN" ? input.language : defaults.language,
    documentAuthor:
      typeof input.documentAuthor === "string" ? input.documentAuthor : undefined,
    defaultPdfViewer:
      typeof input.defaultPdfViewer === "string" ? input.defaultPdfViewer : undefined,
    pdfOpenMode: isPdfOpenMode(input.pdfOpenMode)
      ? input.pdfOpenMode
      : defaults.pdfOpenMode,
    resumeLastPage:
      typeof input.resumeLastPage === "boolean" ? input.resumeLastPage : defaults.resumeLastPage,
    pageNumberIndicator: isPageNumberIndicator(input.pageNumberIndicator)
      ? input.pageNumberIndicator
      : defaults.pageNumberIndicator,
  };
}

export function validateAppSettings(settings: AppSettings): SettingsValidationResult {
  const errors: string[] = [];

  if (settings.ocrModelDownloadPrefix && !normalizeOcrModelDownloadPrefix(settings.ocrModelDownloadPrefix)) {
    errors.push("模型下载地址前缀必须为无凭据的 HTTPS 地址。");
  }

  if (!isValidDefaultZoom(settings.defaultZoom)) {
    errors.push(`默认缩放必须在 ${MIN_DEFAULT_ZOOM} 到 ${MAX_DEFAULT_ZOOM} 之间。`);
  }

  if (!isZoomMode(settings.defaultZoomMode)) errors.push("默认缩放模式无效。");

  if (!allowedViewModes.has(settings.defaultViewMode)) {
    errors.push("默认阅读模式无效。");
  }

  if (!allowedSavePolicies.has(settings.defaultSavePolicy)) {
    errors.push("默认保存策略无效。");
  }

  if (!allowedThemePreferences.has(settings.themePreference)) {
    errors.push("外观偏好无效。");
  }

  const providerIds = new Set(settings.ocrProviders.map((provider) => provider.id));
  const defaultProvider = settings.ocrProviders.find((provider) => provider.id === settings.defaultOcrProviderId);
  if (settings.defaultOcrProviderId && !providerIds.has(settings.defaultOcrProviderId)) {
    errors.push("默认 OCR 后端不存在。");
  }
  // 已选择但未完成联网配置是可持久化的意图，不是执行许可。
  // 本机默认仍须启用，已启用的联网 provider 继续接受下面的严格校验。
  if (defaultProvider && !defaultProvider.enabled && !networkProviderTypes.has(defaultProvider.type)) {
    errors.push("默认本机 OCR 后端必须先启用。");
  }

  for (const provider of settings.ocrProviders) {
    if (provider.id.trim().length === 0) {
      errors.push("OCR Provider 缺少 id。");
    }
    if (provider.displayName.trim().length === 0) {
      errors.push(`${provider.id} 缺少显示名称。`);
    }
    if (networkProviderTypes.has(provider.type) && !provider.requiresNetworkConsent) {
      errors.push(`${provider.displayName} 必须标记为需要联网确认。`);
    }
    if (localProviderTypes.has(provider.type) && provider.requiresNetworkConsent) {
      errors.push(`${provider.displayName} 不应要求联网确认。`);
    }
    if (provider.apiKeyRef && !isSafeApiKeyRef(provider.apiKeyRef)) {
      errors.push(`${provider.displayName} 的 apiKeyRef 必须使用凭证引用或脱敏占位。`);
    }
    if (!provider.enabled || !networkProviderTypes.has(provider.type)) {
      continue;
    }

    if (!isAllowedOcrEndpoint(provider.endpoint)) {
      errors.push(`${provider.displayName} 需要配置 HTTPS endpoint，本机调试可使用 localhost HTTP。`);
    }
    if (!provider.apiKeyRef || provider.apiKeyRef.trim().length === 0) {
      errors.push(`${provider.displayName} 需要配置 apiKeyRef 或已脱敏密钥占位。`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function sanitizeApiKeyRefForDisplay(apiKeyRef: string | undefined): string | undefined {
  if (!apiKeyRef) {
    return apiKeyRef;
  }

  const trimmed = apiKeyRef.trim();
  if (isCredentialReference(trimmed) || isMaskedSecret(trimmed)) {
    return trimmed;
  }

  return maskSecret(trimmed);
}

/** OCR 状态由宿主读取持久化路径；前端需核对请求前后读回及明确指定路径。 */
export function ocrRuntimeConfigKey(settings: Pick<AppSettings, "ocrModelDir" | "ocrPythonPath" | "ocrModelDownloadPrefix">): string {
  return JSON.stringify([settings.ocrModelDir?.trim() ?? "", settings.ocrPythonPath?.trim() ?? "", settings.ocrModelDownloadPrefix?.trim() ?? ""]);
}

export function isOcrRuntimeReportForSettings(
  settings: Pick<AppSettings, "ocrModelDir" | "ocrPythonPath" | "ocrModelDownloadPrefix">,
  report: { model_dir: string; python: string | null; model_download_prefix?: string | null },
): boolean {
  const model = settings.ocrModelDir?.trim();
  const python = settings.ocrPythonPath?.trim();
  return (!model || report.model_dir === model) && (!python || report.python === python)
    && (settings.ocrModelDownloadPrefix?.trim() ?? "") === (report.model_download_prefix ?? "");
}

/** 保存的默认意图独立于可执行状态；不存在的旧标识只回到内置本机项。 */
export function getDefaultOcrProvider(settings: AppSettings): OcrProviderConfig | undefined {
  return settings.ocrProviders.find(provider => provider.id === settings.defaultOcrProviderId)
    ?? settings.ocrProviders.find(provider => provider.type === "rapidocr");
}

/** 仅识别宿主实际支持的引用形式；这不是读取钥匙串或验证服务连接。 */
export function isOcrProviderCredentialReference(provider: OcrProviderConfig, reference = provider.apiKeyRef): boolean {
  const value = reference?.trim() ?? "";
  if (!isCredentialReference(value)) return false;
  if (/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return true;
  const prefix = `keychain:${provider.id}:`;
  return value.startsWith(prefix) && value.length > prefix.length;
}

export function hasOcrProviderConfiguration(provider: OcrProviderConfig): boolean {
  if (localProviderTypes.has(provider.type)) return !provider.requiresNetworkConsent;
  return networkProviderTypes.has(provider.type) && provider.requiresNetworkConsent
    && isAllowedOcrEndpoint(provider.endpoint) && isOcrProviderCredentialReference(provider);
}

/** 仅由用户明确选择卡片触发；不会改变未选服务的地址/引用，也不会联网。 */
export function selectOcrProvider(settings: AppSettings, providerId: string): AppSettings {
  if (!settings.ocrProviders.some(provider => provider.id === providerId)) return settings;
  return {
    ...settings,
    defaultOcrProviderId: providerId,
    ocrProviders: settings.ocrProviders.map(provider => ({
      ...provider,
      enabled: provider.id === providerId && hasOcrProviderConfiguration(provider),
    })),
  };
}

/** 仅由明确的配置保存触发；未选服务不能被迟到的保存激活。 */
export function saveOcrProviderConfiguration(
  settings: AppSettings,
  providerId: string,
  patch: Pick<OcrProviderConfig, "endpoint" | "apiKeyRef">,
): AppSettings {
  return {
    ...settings,
    ocrProviders: settings.ocrProviders.map(provider => {
      if (provider.id !== providerId || !networkProviderTypes.has(provider.type)) return provider;
      const next = { ...provider, ...patch, deployment: inferOcrServiceDeployment(patch.endpoint, provider.deployment), requiresNetworkConsent: true };
      next.enabled = settings.defaultOcrProviderId === providerId && hasOcrProviderConfiguration(next);
      return next;
    }),
  };
}

function normalizeOcrProviders(input: unknown): OcrProviderConfig[] {
  const defaults = createDefaultOcrProviders();
  if (!Array.isArray(input)) {
    return defaults;
  }

  return defaults.map((defaultProvider) => {
    const incoming = input.find((provider) => isRecord(provider) && provider.id === defaultProvider.id);
    if (!isRecord(incoming)) {
      return defaultProvider;
    }

    const endpoint = typeof incoming.endpoint === "string" ? incoming.endpoint : defaultProvider.endpoint;
    const network = networkProviderTypes.has(defaultProvider.type);
    const deployment = network ? inferOcrServiceDeployment(endpoint, incoming.deployment) : undefined;
    const invalidLocalIntent = network && incoming.deployment === "local" && deployment !== "local";
    const invalidNetworkConsent = network && incoming.requiresNetworkConsent === false;
    return {
      ...defaultProvider,
      ...(network ? { deployment } : {}),
      endpoint,
      apiKeyRef: typeof incoming.apiKeyRef === "string" ? incoming.apiKeyRef : defaultProvider.apiKeyRef,
      enabled: !invalidLocalIntent && !invalidNetworkConsent && (typeof incoming.enabled === "boolean" ? incoming.enabled : defaultProvider.enabled),
      // Deployment metadata never waives existing cloud/loopback upload confirmation.
      requiresNetworkConsent: network ? true :
        typeof incoming.requiresNetworkConsent === "boolean"
          ? incoming.requiresNetworkConsent
          : defaultProvider.requiresNetworkConsent,
    };
  });
}

function normalizeRecentFiles(input: unknown): RecentPdfFile[] {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .filter((file): file is RecentPdfFile => {
      if (!isRecord(file)) {
        return false;
      }
      return typeof file.path === "string" && typeof file.name === "string" && typeof file.lastOpenedAt === "string";
    })
    .slice(0, DEFAULT_RECENT_FILE_LIMIT)
    .map((file) => ({
      path: file.path,
      name: file.name,
      lastOpenedAt: file.lastOpenedAt,
      lastPage: typeof file.lastPage === "number" ? file.lastPage : undefined,
      lastZoom: typeof file.lastZoom === "number" ? file.lastZoom : undefined,
    }));
}

function isPdfViewMode(value: unknown): value is PdfViewMode {
  return typeof value === "string" && allowedViewModes.has(value as PdfViewMode);
}

function isDefaultSavePolicy(value: unknown): value is DefaultSavePolicy {
  return typeof value === "string" && allowedSavePolicies.has(value as DefaultSavePolicy);
}

function isAppThemePreference(value: unknown): value is AppThemePreference {
  return typeof value === "string" && allowedThemePreferences.has(value as AppThemePreference);
}

function isPdfOpenMode(value: unknown): value is PdfOpenMode {
  return typeof value === "string" && allowedPdfOpenModes.has(value as PdfOpenMode);
}

function isPageNumberIndicator(value: unknown): value is PageNumberIndicator {
  return typeof value === "string" && allowedPageNumberIndicators.has(value as PageNumberIndicator);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
