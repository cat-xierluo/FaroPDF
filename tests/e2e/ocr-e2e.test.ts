/**
 * OCR 端到端编排（内存桥接 + 质量报告）。
 *
 * 真实 RapidOCR 引擎由 `builtin-ocr.test.ts` 覆盖；本文件只验证前端的
 * `OcrBridgeService` / `OcrJobController` / `OcrPostProcessor` 契约，因此不依赖
 * 外部 OCR 或 PDF 文本工具，CI 环境始终可运行。
 *
 * 覆盖：bridge 参数校验、队列状态、输出文件、错误路径脱敏、质量报告与请求默认值。
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createOcrPostProcessor } from "../../src/modules/ocr/quality/ocrPostProcessor";
import {
  createTauriOcrJobController,
  type OcrJobController,
} from "../../src/modules/ocr/service/ocrJobController";
import {
  createOcrBridgeService,
  type OcrBridgeBackend,
  type OcrBridgeService,
} from "../../src/modules/ocr/service/bridge";
import type { OcrCommandJob } from "../../src/shared/ocr/jobQueue";
import { prepareOcrRequest } from "../../src/shared/ocr/defaults";
import type { OcrProviderBridgeRequest } from "../../src/shared/ocr/types";

const PROJECT_ROOT = process.cwd();
const FIXTURE_DIR = resolve(PROJECT_ROOT, "tests/fixtures/ocr");
const FIXTURE_PDF = join(FIXTURE_DIR, "scan-only-sample.pdf");
const FIXTURE_GENERATOR = join(FIXTURE_DIR, "generate-scan-fixture.mjs");
const OUTPUT_SOURCE_PDF = resolve(PROJECT_ROOT, "tests/fixtures/expert/reference.pdf");
const LOCAL_PROVIDER_ID = "rapidocr";

async function ensureFixture(): Promise<number> {
  if (!existsSync(FIXTURE_PDF)) {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const candidates = [process.env["NODE_BINARY"], process.execPath, "node"].filter(
        (value): value is string => Boolean(value),
      );
      const command = candidates.find((candidate) => candidate === "node" || existsSync(candidate));
      if (!command) {
        rejectPromise(new Error(`未找到可执行 node：${candidates.join(", ")}`));
        return;
      }
      const child = spawn(command, [FIXTURE_GENERATOR], {
        cwd: PROJECT_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", (chunk) => process.stdout.write(`[fixture] ${chunk}`));
      child.stderr.on("data", (chunk) => process.stderr.write(`[fixture] ${chunk}`));
      child.on("error", rejectPromise);
      child.on("exit", (code) => {
        if (code === 0) resolvePromise();
        else rejectPromise(new Error(`fixture generator exit ${code}`));
      });
    });
  }
  return (await stat(FIXTURE_PDF)).size;
}

function queuedJob(
  id: string,
  request: OcrProviderBridgeRequest,
  status: OcrCommandJob["status"],
  now: string,
): OcrCommandJob {
  return {
    id,
    inputPath: request.inputPath,
    inputPathSummary: { kind: "local-pdf", fingerprint: "fixture", redacted: "[path].pdf" },
    outputPath: request.outputPath,
    outputPathSummary: { kind: "local-pdf", fingerprint: "fixture-ocr", redacted: "[path]-ocr.pdf" },
    pageRange: request.pageRange,
    backend: LOCAL_PROVIDER_ID,
    providerId: request.provider.id,
    status,
    outputStrategy: request.outputStrategy,
    progress: {
      stage: status === "completed" ? "completed" : "running-provider",
      completedPages: status === "completed" ? 2 : 0,
      totalPages: status === "completed" ? 2 : 0,
      message: status === "completed" ? "OCR 完成" : "识别中",
    },
    qualityCheck: request.qualityCheck,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: status === "completed" ? now : undefined,
    networkConsentGranted: request.networkConsentGranted,
  };
}

class InMemoryOcrState {
  private readonly records = new Map<string, OcrCommandJob>();

  upsert(job: OcrCommandJob): void {
    this.records.set(job.id, job);
  }

  get(id: string): OcrCommandJob | undefined {
    return this.records.get(id);
  }

  list(): OcrCommandJob[] {
    return Array.from(this.records.values());
  }

  cancel(id: string): OcrCommandJob | undefined {
    const job = this.records.get(id);
    if (!job || !["queued", "running"].includes(job.status)) return job;
    const cancelled: OcrCommandJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      progress: { ...job.progress, message: "已取消" },
    };
    this.records.set(id, cancelled);
    return cancelled;
  }
}

function makeInMemoryBackend(state: InMemoryOcrState): OcrBridgeBackend {
  return {
    startOcr: async (request) => {
      const id = `ocr-e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const now = new Date().toISOString();
      state.upsert(queuedJob(id, request, "running", now));
      await writeFile(request.outputPath, await readFile(OUTPUT_SOURCE_PDF));
      const completed = queuedJob(id, request, "completed", now);
      state.upsert(completed);
      return completed;
    },
  };
}

interface TestContext {
  rootDir: string;
  inputPath: string;
  outputPath: string;
  state: InMemoryOcrState;
  bridge: OcrBridgeService;
  controller: OcrJobController;
  processor: ReturnType<typeof createOcrPostProcessor>;
  inputSize: number;
}

async function setupContext(): Promise<TestContext> {
  const rootDir = await mkdtemp(join(tmpdir(), "faropdf-ocr-e2e-"));
  const inputPath = join(rootDir, "scan-input.pdf");
  const outputPath = join(rootDir, "scan-input-ocr.pdf");
  await mkdir(rootDir, { recursive: true });
  await writeFile(inputPath, await readFile(FIXTURE_PDF));
  const inputSize = (await stat(inputPath)).size;
  const state = new InMemoryOcrState();
  const bridge = createOcrBridgeService(makeInMemoryBackend(state));
  const controller = createTauriOcrJobController({
    invoker: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      switch (command) {
        case "list_ocr_jobs":
          return state.list() as unknown as T;
        case "poll_ocr_job":
          return (state.get(String(args?.["jobId"] ?? "")) ?? null) as unknown as T;
        case "cancel_ocr_job":
          return (state.cancel(String(args?.["jobId"] ?? "")) ?? null) as unknown as T;
        case "extract_ocr_text": {
          const pdfPath = String(args?.["pdfPath"] ?? "");
          if (!existsSync(pdfPath)) throw new Error("OCR 输出 PDF 缺失");
          const pages = [
            { pageIndex: 0, text: "OCR E2E 2026 line one" },
            { pageIndex: 1, text: "OCR line two E2E 2026" },
          ];
          return {
            pages,
            totalPages: pages.length,
            searchablePages: pages.length,
          } as unknown as T;
        }
        default:
          throw new Error(`unsupported command in E2E stub: ${command}`);
      }
    },
  });
  return { rootDir, inputPath, outputPath, state, bridge, controller, processor: createOcrPostProcessor(), inputSize };
}

async function teardownContext(ctx: TestContext): Promise<void> {
  await rm(ctx.rootDir, { recursive: true, force: true });
}

let fixtureSize = 0;
const contexts: TestContext[] = [];

beforeAll(async () => {
  try {
    fixtureSize = await ensureFixture();
  } catch (error) {
    throw new Error(`无法生成 OCR E2E fixture：${error instanceof Error ? error.stack : String(error)}`, { cause: error });
  }
  console.log(`[ocr-e2e] fixture=${fixtureSize}B mode=in-memory`);
});

afterAll(async () => {
  await Promise.all(contexts.splice(0).map(teardownContext));
});

const localProviderConfig = {
  id: LOCAL_PROVIDER_ID,
  type: LOCAL_PROVIDER_ID,
  displayName: "RapidOCR（本机）",
  enabled: true,
  requiresNetworkConsent: false,
} as const;

describe("OCR end-to-end (in-memory bridge + quality report)", () => {
  test("full pipeline: validate → start → poll → extract → quality report", async () => {
    const ctx = await setupContext();
    contexts.push(ctx);

    const job = await ctx.bridge.startOcr(
      {
        inputPath: ctx.inputPath,
        outputPath: ctx.outputPath,
        providerId: LOCAL_PROVIDER_ID,
        pageRange: "1-2",
        qualityCheck: { enabled: true, samplePages: [1, 2], keywords: ["OCR", "E2E", "2026"] },
      },
      { providers: [localProviderConfig] },
    );

    expect(job.status).toBe("completed");
    expect(job.progress.stage).toBe("completed");
    expect(existsSync(ctx.outputPath)).toBe(true);
    const outputSize = (await stat(ctx.outputPath)).size;
    expect(outputSize).toBeGreaterThan(0);

    const list = await ctx.controller.listOcrJobs();
    expect(list.map((j) => j.id)).toContain(job.id);
    expect((await ctx.controller.pollOcrJob(job.id))?.status).toBe("completed");

    const extraction = await ctx.controller.extractText(ctx.outputPath);
    expect(extraction.totalPages).toBe(2);
    expect(extraction.searchablePages).toBe(2);
    expect(extraction.pages[0]?.text).toContain("OCR");
    expect(extraction.pages[1]?.text).toContain("OCR");

    const report = ctx.processor.buildReport({
      pages: extraction.pages,
      totalPages: extraction.totalPages,
      keywords: ["OCR", "E2E", "2026"],
      inputFileSizeBytes: ctx.inputSize,
      outputFileSizeBytes: outputSize,
      elapsedMs: 1500,
    });
    expect(report.searchablePages).toBe(2);
    expect(report.searchablePageRatio).toBe(1);
    expect(report.keywordHitRate).toBe(1);
    expect(report.summary.matchedKeywords).toEqual(expect.arrayContaining(["OCR", "E2E", "2026"]));
    expect(report.passed).toBe(true);

    const summary = ctx.processor.toOcrQualitySummary(report);
    expect(summary.textPages).toBe(2);
    expect(summary.emptyTextPages).toBe(0);
    expect(summary.fileSizeRatio).toBeCloseTo(outputSize / ctx.inputSize, 2);
  });

  test("bridge rejects mismatched providerId before backend invocation", async () => {
    const ctx = await setupContext();
    contexts.push(ctx);

    await expect(
      ctx.bridge.startOcr(
        { inputPath: ctx.inputPath, outputPath: ctx.outputPath, providerId: "mineru" },
        { providers: [localProviderConfig] },
      ),
    ).rejects.toThrow(/OCR Provider/);
    expect(ctx.state.list()).toHaveLength(0);
    expect(existsSync(ctx.outputPath)).toBe(false);
  });

  test("controller sanitises backend errors so paths do not leak", async () => {
    const leakyError = new Error("无法读取 /tmp/faropdf-fixtures/Cases, secret/file.pdf");
    const invoker = async <T>(): Promise<T> => {
      throw leakyError;
    };
    const controller = createTauriOcrJobController({ invoker: invoker as never });
    await expect(
      controller.startOcrJob({
        id: "synthetic",
        inputPath: "/tmp/faropdf-fixtures/Cases, secret/source.pdf",
        inputPathSummary: { kind: "local-pdf", fingerprint: "x", redacted: "[path].pdf" },
        outputPath: "/tmp/faropdf-fixtures/Cases, secret/source-ocr.pdf",
        outputPathSummary: { kind: "local-pdf", fingerprint: "y", redacted: "[path]-ocr.pdf" },
        backend: LOCAL_PROVIDER_ID,
        providerId: LOCAL_PROVIDER_ID,
        status: "running",
        outputStrategy: "new-layered-pdf",
        progress: { stage: "running-provider", completedPages: 0, totalPages: 0 },
        qualityCheck: { enabled: false, samplePages: [], keywords: [] },
        createdAt: "2026-06-04T00:00:00.000Z",
        updatedAt: "2026-06-04T00:00:00.000Z",
      }),
    ).rejects.toThrow(/\[path\]/);
  });

  test("prepareOcrRequest fills outputPath and outputStrategy defaults", () => {
    const prepared = prepareOcrRequest({ inputPath: "/tmp/sample.pdf", providerId: LOCAL_PROVIDER_ID });
    expect(prepared.outputPath).toBe("/tmp/sample-ocr.pdf");
    expect(prepared.outputStrategy).toBe("new-layered-pdf");
    expect(prepared.qualityCheck.enabled).toBe(false);
  });
});
