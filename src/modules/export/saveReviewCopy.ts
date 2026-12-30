import { invoke } from "@tauri-apps/api/core";

export type SavedCopy = "saved" | "download" | "cancelled";

export function reviewFileName(source: string, label: string, extension: "pdf" | "md" | "png" | "jpg" = "pdf") {
  const base = source.split(/[\\/]/).pop()?.replace(/\.pdf$/i, "")
    .replace(/[:*?"<>|]/g, "_").replace(/^\.+/, "").trim() || "文档";
  const clean = Array.from(base).filter(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
  return clean.slice(0, 48).join("") + "-" + label + "." + extension;
}

/** 原生只把建议名送进系统面板。浏览器仅能证明发起了下载。 */
export async function saveReviewCopy(name: string, bytes: Uint8Array): Promise<SavedCopy> {
  if (!bytes.byteLength || !/\.(pdf|md|png|jpg)$/.test(name)) throw new Error("输出为空或文件格式不受支持。");
  if ("__TAURI_INTERNALS__" in window) {
    try {
      const ok = await invoke<boolean>("save_review_copy", bytes, {
        headers: { "x-faro-output": new URLSearchParams({ name }).toString() },
      });
      if (typeof ok !== "boolean") throw new Error();
      return ok ? "saved" : "cancelled";
    } catch (reason) {
      throw new Error(typeof reason === "string" && reason.includes("文件已存在")
        ? "文件已存在。为保留原件，请使用新的文件名。"
        : "保存失败。请检查文件名、扩展名、磁盘空间和写入权限。", { cause: reason });
    }
  }
  const mime = name.endsWith(".pdf") ? "application/pdf" : name.endsWith(".png") ? "image/png" : name.endsWith(".jpg") ? "image/jpeg" : "text/markdown;charset=utf-8";
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return "download";
}
