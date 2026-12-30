import { annotatedCopy } from "../annotation/reviewPdf";
import { reviewDigestPdf } from "../annotation-summary/service/reviewDigestPdf";
import { executePageAssembly } from "../pages/executePageAssembly";
import type { ReviewJob, ReviewResult } from "./reviewWriter";

async function render(job: ReviewJob) {
  if (job.kind === "pages") return executePageAssembly(job.plan);
  if (job.kind === "summary") return reviewDigestPdf(job.title, job.marks);
  return annotatedCopy(job.data, job.marks, job.kind === "flat");
}

// 主线程掌握保存权限。这里仅接收内存中的文档副本并交回生成物。
const channel = self as unknown as {
  onmessage: (event: MessageEvent<ReviewJob>) => void;
  postMessage: (value: ReviewResult, transfer?: Transferable[]) => void;
};

channel.onmessage = async ({ data }) => {
  try {
    const bytes = await render(data);
    channel.postMessage({ bytes }, [bytes.buffer as ArrayBuffer]);
  } catch (error) {
    const message = error instanceof Error && /^[\u3400-\u9fff]/u.test(error.message)
      ? error.message : "未生成副本。请检查文档状态、字体和可用空间。";
    channel.postMessage({ error: message });
  }
};
