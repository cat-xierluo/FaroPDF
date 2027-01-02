import { invoke } from "@tauri-apps/api/core";

/** Same-window notification: subscribers must re-read the actual host environment. */
export const OCR_MODELS_IMPORTED_EVENT = "faropdf:ocr-models-imported";

/** Environment report from the host: Python runtime, pip, dependencies and model integrity. */
export interface OcrModelStatus {
  id: string;
  name: string;
  file: string;
  url: string;
  sha256: string;
  bytes: number;
  present: boolean;
  ok: boolean;
  size: number | null;
}

export interface OcrEnvironment {
  python: string | null;
  python_source: string;
  model_dir: string;
  pip_available: boolean;
  deps_ok: boolean;
  missing_dependencies: string[];
  models: OcrModelStatus[];
  models_ok: boolean;
  ready: boolean;
  model_download_prefix?: string;
  model_download_error?: string;
}

export interface OcrSetupItem {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  received: number;
  total: number;
  error: string | null;
}

export interface OcrSetupProgress {
  status: "idle" | "running" | "done" | "failed" | "cancelled";
  stage: string;
  title: string;
  detail: string;
  received: number;
  total: number;
  items: OcrSetupItem[];
  error: string | null;
  /** Host-captured ready environment on a terminal `done` snapshot; absent otherwise. */
  environment?: OcrEnvironment | null;
}

export interface OcrSetupController {
  status: () => Promise<OcrEnvironment>;
  start: (expectedModelUrls: string[]) => Promise<OcrSetupProgress>;
  importModels: () => Promise<boolean>;
  poll: () => Promise<OcrSetupProgress>;
  cancel: () => Promise<OcrSetupProgress>;
}

/** Guards against unexpected IPC payloads (older hosts, test doubles) so the panel never renders a broken card. */
export function isOcrEnvironment(value: unknown): value is OcrEnvironment {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<OcrEnvironment>;
  return typeof candidate.ready === "boolean" && typeof candidate.deps_ok === "boolean" && Array.isArray(candidate.models) && Array.isArray(candidate.missing_dependencies);
}

/** The complete displayed model-request receipt, independent of the current missing-byte estimate. */
export function getOcrSetupModelUrls(environment: OcrEnvironment): string[] | null {
  const urls = environment.models.map(model => model.url);
  if (urls.length !== 3 || urls.some(url => typeof url !== "string" || !url.startsWith("https://")) || new Set(urls).size !== urls.length) return null;
  return urls;
}

export function createTauriOcrSetupController(): OcrSetupController {
  return {
    status: async () => {
      const value = await invoke<OcrEnvironment>("ocr_setup_status");
      if (!isOcrEnvironment(value)) throw new Error("OCR 环境报告无效");
      return value;
    },
    start: expectedModelUrls => invoke<OcrSetupProgress>("ocr_setup_start", { expectedModelUrls }),
    importModels: () => invoke<boolean>("ocr_setup_import_models"),
    poll: () => invoke<OcrSetupProgress>("ocr_setup_poll"),
    cancel: () => invoke<OcrSetupProgress>("ocr_setup_cancel"),
  };
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}
