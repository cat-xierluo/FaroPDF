import type { Mark } from "../annotation/reviewModel";
import type { PageAssembly } from "../pages/executePageAssembly";
import workerUrl from "./pdf-writer-engine.ts?url";

export type ReviewJob =
  | { kind: "copy" | "flat"; data: Uint8Array; marks: Mark[] }
  | { kind: "summary"; title: string; marks: Mark[] }
  | { kind: "pages"; plan: PageAssembly };

export type ReviewResult = { bytes: Uint8Array } | { error: string };

/** 每次写出用一个独立线程，完成或取消就释放源字节、字体及对象树。
 * 只转移 getFileBytes() 生成的副本，保留阅读缓存与插入稿，取消后可立即重试。 */
export async function runReviewJob(job: ReviewJob, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(workerUrl, { type: "module", name: "FaroPDF 另存副本" });
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<ReviewResult>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data.bytes);
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error("无法启动输出线程，请重新打开文档后重试。"));
      const original = job.kind === "pages" ? job.plan.sources.get("original") :
        job.kind === "summary" ? undefined : job.data;
      worker.postMessage(job, original?.buffer instanceof ArrayBuffer ? [original.buffer] : []);
    });
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
