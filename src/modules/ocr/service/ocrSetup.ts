import { invoke } from "@tauri-apps/api/core";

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
  start: () => Promise<OcrSetupProgress>;
  poll: () => Promise<OcrSetupProgress>;
  cancel: () => Promise<OcrSetupProgress>;
}

/** Guards against unexpected IPC payloads (older hosts, test doubles) so the panel never renders a broken card. */
export function isOcrEnvironment(value: unknown): value is OcrEnvironment {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<OcrEnvironment>;
  return typeof candidate.ready === "boolean" && typeof candidate.deps_ok === "boolean" && Array.isArray(candidate.models) && Array.isArray(candidate.missing_dependencies);
}

export function createTauriOcrSetupController(): OcrSetupController {
  return {
    status: async () => {
      const value = await invoke<OcrEnvironment>("ocr_setup_status");
      if (!isOcrEnvironment(value)) throw new Error("OCR 环境报告无效");
      return value;
    },
    start: () => invoke<OcrSetupProgress>("ocr_setup_start"),
    poll: () => invoke<OcrSetupProgress>("ocr_setup_poll"),
    cancel: () => invoke<OcrSetupProgress>("ocr_setup_cancel"),
  };
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}
