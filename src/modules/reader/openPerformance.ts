/** Opt-in, release-visible opened-file diagnostics. No document identity, content or paths. */
export const OPEN_PERF_FLAG = "faropdf.reader-open-perf";
export type OpenPerfSource = "browser" | "native" | "preloaded";
export type OpenPerfStage = "selected" | "source-return" | "typed-array" | "document-ready" | "first-ink" | "first-text-interactive";
const traces = new WeakMap<object, OpenPerfTrace>();
let sequence = 0;

export class OpenPerfTrace {
  private readonly started = performance.now();
  private readonly marks = new Set<OpenPerfStage>();
  private closed = false;
  readonly id = ++sequence;
  constructor(readonly source: OpenPerfSource) { this.mark("selected"); }

  mark(stage: OpenPerfStage) {
    if (this.closed || this.marks.has(stage)) return;
    this.marks.add(stage);
    try {
      performance.mark(`faropdf:open:${this.id}:${stage}`);
      console.info("[FaroPDF] reader-open-perf", JSON.stringify({
        id: this.id, source: this.source, stage, elapsedMs: performance.now() - this.started,
      }));
    } catch { /* diagnostics must not change the operation */ }
  }

  unavailable(stage: "first-ink" | "first-text-interactive", reason: "no-text" | "probe-not-observed") {
    if (this.closed || this.marks.has(stage)) return;
    this.marks.add(stage);
    try {
      console.info("[FaroPDF] reader-open-perf", JSON.stringify({ id: this.id, source: this.source, stage, status: "NOT_AVAILABLE", reason }));
    } catch { /* diagnostics only */ }
  }

  has(stage: OpenPerfStage) { return this.closed || this.marks.has(stage); }

  dispose() {
    this.closed = true;
    try {
      for (const stage of this.marks) performance.clearMarks(`faropdf:open:${this.id}:${stage}`);
    } catch { /* diagnostics only */ }
  }
}

export function beginOpenPerf(source: OpenPerfSource): OpenPerfTrace | undefined {
  try {
    if (globalThis.sessionStorage?.getItem(OPEN_PERF_FLAG) === "1") return new OpenPerfTrace(source);
  } catch { /* disabled in environments where storage is unavailable */ }
}

export function putOpenPerf(file: object, trace?: OpenPerfTrace) {
  if (trace) traces.set(file, trace);
}
export function takeOpenPerf(file: object) {
  const trace = traces.get(file);
  traces.delete(file);
  return trace;
}

/** Small in-memory pixel probe, only in explicitly enabled diagnostics, no retained image. */
export function observeFirstInk(trace: OpenPerfTrace | undefined, canvas: HTMLCanvasElement, signal?: AbortSignal) {
  if (!trace || trace.has("first-ink") || signal?.aborted) return;
  try {
    if (!canvas.isConnected || !canvas.width || !canvas.height) return;
    const probe = canvas.ownerDocument.createElement("canvas");
    probe.width = probe.height = 64;
    const ctx = probe.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(canvas, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0, 0, 64, 64).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 0 && Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 248) {
        trace.mark("first-ink");
        return;
      }
    }
    // A blank or very light page is not claimed as an observed ink milestone.
    trace.unavailable("first-ink", "probe-not-observed");
  } catch { trace.unavailable("first-ink", "probe-not-observed"); }
}

/** Wait for the caller's pending-layout attribute to clear, without modifying its behavior. */
export function observeFirstText(trace: OpenPerfTrace | undefined, container: HTMLDivElement, signal?: AbortSignal) {
  if (!trace || trace.has("first-text-interactive") || signal?.aborted) return;
  let attempts = 0;
  const observe = () => {
    if (trace.has("first-text-interactive") || signal?.aborted || !container.isConnected) return;
    try {
      if (container.dataset.layoutPending !== "true") {
        const span = container.querySelector("span:not(.markedContent):not([role='img'])");
        if (span) {
          const rect = span.getBoundingClientRect();
          const style = container.ownerDocument.defaultView?.getComputedStyle(span);
          if (rect.width > 0 && rect.height > 0 && style?.visibility !== "hidden" && style?.userSelect === "text" && style.pointerEvents !== "none") {
            trace.mark("first-text-interactive");
            return;
          }
        }
      }
    } catch { /* diagnostics only */ }
    if (++attempts < 10) setTimeout(observe, 16);
    else trace.unavailable("first-text-interactive", "probe-not-observed");
  };
  setTimeout(observe, 0);
}
