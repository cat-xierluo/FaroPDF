import { beginOpenPerf, putOpenPerf } from "./openPerformance";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export interface NativePdfFile {
  bytes: Uint8Array;
  name: string;
  path: string;
}

interface NativePdfFileResponse {
  bytes: number[];
  name: string;
  path: string;
}

export async function readPdfFileFromPath(path: string, trace = beginOpenPerf("native")): Promise<NativePdfFile> {
  try {
    const result = await invoke<NativePdfFileResponse>("read_pdf_file_from_path", { path });
    trace?.mark("source-return");
    const file = { bytes: new Uint8Array(result.bytes), name: result.name, path: result.path };
    trace?.mark("typed-array");
    putOpenPerf(file, trace);
    return file;
  } catch (error) {
    trace?.dispose();
    throw error;
  }
}

export function openNativePdfFileDialog(): Promise<string | null>;
export function openNativePdfFileDialog(multiple: true): Promise<string[] | string | null>;
export async function openNativePdfFileDialog(multiple = false): Promise<string[] | string | null> {
  const selectedPath = await open({
    directory: false,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
    multiple,
    title: "打开 PDF",
    fileAccessMode: "scoped",
  });

  if (multiple && Array.isArray(selectedPath)) return selectedPath;
  return typeof selectedPath === "string" ? selectedPath : null;
}
