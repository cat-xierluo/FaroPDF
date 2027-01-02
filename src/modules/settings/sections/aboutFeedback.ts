import { openUrl } from "@tauri-apps/plugin-opener";
import { saveReviewCopy } from "../../export/saveReviewCopy";

export const ABOUT_FEEDBACK_NAME = "FaroPDF-feedback.md";

/** Only user-authored text and the packaged app version; no workspace diagnostics. */
export function feedbackMarkdown(text: string, version: string): string {
  return `# FaroPDF 反馈\n\n应用版本：${version}\n\n## 反馈内容\n\n${text}\n`;
}

/** Never put feedback text into a URL, browser history, or a network request. */
export function feedbackIssueUrl(version: string): string {
  const url = new URL("https://github.com/cat-xierluo/FaroPDF/issues/new");
  url.searchParams.set("title", "FaroPDF 使用反馈");
  url.searchParams.set("body", `应用版本：${version}\n\n请粘贴已复制的反馈，并检查是否包含不宜公开的信息。`);
  return url.href;
}

export async function copyFeedback(markdown: string): Promise<void> {
  await navigator.clipboard.writeText(markdown);
}

export async function openFeedbackDraft(version: string): Promise<void> {
  const url = feedbackIssueUrl(version);
  if ("__TAURI_INTERNALS__" in window) {
    await openUrl(url);
  } else {
    // A browser can block a popup; this is a request, not verified navigation.
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function saveFeedback(markdown: string) {
  return saveReviewCopy(ABOUT_FEEDBACK_NAME, new TextEncoder().encode(markdown));
}
