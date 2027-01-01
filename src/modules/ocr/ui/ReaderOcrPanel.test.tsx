import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import type { ReaderController } from "../../reader/useReaderController";
import ReaderOcrPanel from "./ReaderOcrPanel";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const reader = { state: { status: "ready", document: { documentId: "doc", path: "/tmp/synthetic.pdf", name: "synthetic.pdf", pageCount: 3 } } } as unknown as ReaderController;
const settings = createDefaultAppSettings();
const onOpen = vi.fn();
const stored = (patch: Record<string, unknown> = {}) => ({ id: "job-1", inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/result.pdf", backend: "rapidocr", providerId: "rapidocr", status: "completed", outputStrategy: "new-layered-pdf", progress: { stage: "completed", completedPages: 1, totalPages: 1 }, qualityCheck: { enabled: false, samplePages: [], keywords: [] }, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...patch });

beforeEach(() => { invoke.mockReset(); onOpen.mockReset(); invoke.mockImplementation(async (command: string) => { if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return []; throw new Error("unexpected command"); }); });
function mount() { return render(<ReaderOcrPanel reader={reader} settings={settings} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />); }
async function ready() { await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled()); }

describe("ReaderOcrPanel", () => {
  test("submits local bridge with selected pages and opens completed copy", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "start_ocr_job") return { id: "job-1", status: "completed", outputPath: "/tmp/result.pdf" };
      throw new Error("unexpected command");
    });
    mount(); await ready();
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "1,3" } });
    fireEvent.change(screen.getByLabelText("输出新文件路径"), { target: { value: "/tmp/result.pdf" } });
    fireEvent.click(screen.getByRole("button", { name: "开始本地识别" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_ocr_job", expect.objectContaining({ request: expect.objectContaining({ inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/result.pdf", pageRange: "1,3", networkConsentGranted: false }) })));
    fireEvent.click(await screen.findByRole("button", { name: "打开识别后的 PDF" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/result.pdf");
  });

  test("blocks unconfigured cloud, invalid ranges and original output", async () => {
    mount(); await ready();
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "paddleocr" } });
    expect(screen.getByRole("button", { name: "上传整份 PDF 并识别" })).toBeDisabled();
    expect(screen.getByLabelText("识别页码")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "rapidocr" } });
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "4" } });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("输出新文件路径"), { target: { value: "/tmp/./synthetic.pdf" } });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("configured cloud provider requires an explicit upload consent and never sends a page range", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "start_ocr_job") return { id: "cloud-job", status: "completed", outputPath: "/tmp/result.pdf", providerId: "paddleocr" };
      throw new Error("unexpected command");
    });
    const configured = { ...settings, ocrProviders: settings.ocrProviders.map((p) => p.id === "paddleocr" ? { ...p, enabled: true, endpoint: "https://ocr.example.test/", apiKeyRef: "keychain:paddleocr:configured" } : p) };
    render(<ReaderOcrPanel reader={reader} settings={configured} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "paddleocr" } });
    fireEvent.change(screen.getByLabelText("输出新文件路径"), { target: { value: "/tmp/result.pdf" } });
    const upload = screen.getByRole("button", { name: "上传整份 PDF 并识别" });
    await waitFor(() => expect(upload).toBeEnabled());
    expect(screen.getByText(/https:\/\/ocr.example.test\/ocr\/pdf/)).toBeInTheDocument();
    fireEvent.click(upload);
    const consent = await screen.findByRole("alertdialog", { name: "联网识别隐私确认" });
    expect(consent).toHaveTextContent("联网处理：是");
    expect(consent).toHaveTextContent("发送整份输入 PDF");
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "暂不上传" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
    fireEvent.click(upload);
    fireEvent.click(await screen.findByRole("button", { name: "同意并上传" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_ocr_job", expect.objectContaining({ request: expect.objectContaining({
      providerId: "paddleocr", pageRange: undefined, networkConsentGranted: true,
      privacyConsent: expect.objectContaining({ granted: true }), privacyAuditRecord: expect.objectContaining({ consentStatus: "granted" }),
    }) })));
    fireEvent.click(await screen.findByRole("button", { name: "打开识别后的 PDF" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/result.pdf");
  });

  test("restores only current document jobs, favors running, polls, and cancels through the backend", async () => {
    invoke.mockImplementation(async (command: string, args: { jobId?: string }) => {
      if (command === "list_ocr_jobs") return [stored({id:"other",inputPath:"/tmp/other.pdf",createdAt:"2029"}), stored({id:"cloud",backend:"paddleocr",createdAt:"2030"}), stored({id:"done",createdAt:"2028"}), stored({id:"running",status:"running",createdAt:"2026"})];
      if (command === "list_scan_preprocess_jobs") return [];
      if (command === "cancel_ocr_job") return stored({ id: args.jobId ?? "", status: "cancelled" });
      if (command === "poll_ocr_job") return stored({ id: "running", status: "running" });
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText(/识别进行中/)).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: "取消任务" });
    await waitFor(() => expect(cancel).toBeEnabled());
    fireEvent.click(cancel);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("cancel_ocr_job", { jobId: "running" }));
    expect(await screen.findByText(/任务状态：已取消/)).toBeInTheDocument();
  });

  test("首次使用显示模块下载卡，下载期间展示逐项进度，完成后解锁识别", async () => {
    const model = (id: string, name: string, bytes: number) => ({ id, name, file: id + ".onnx", url: "https://modelscope.example/" + id + ".onnx", sha256: "0".repeat(64), bytes, present: false, ok: false, size: null });
    let environment: unknown = { python: "/opt/homebrew/bin/python3", python_source: "Homebrew", model_dir: "/data/ocr/models", pip_available: true, deps_ok: false, missing_dependencies: ["rapidocr"], models: [model("det", "文字检测模型", 9_929_594), model("rec", "文字识别模型（中英文）", 21_234_383), model("cls", "方向分类模型", 585_532)], models_ok: false, ready: false };
    let progress: unknown = { status: "idle", stage: "", title: "", detail: "", received: 0, total: 0, items: [], error: null };
    invoke.mockImplementation(async (command: string) => {
      if (command === "ocr_setup_status") return environment;
      if (command === "ocr_setup_start") { progress = { status: "running", stage: "models", title: "下载识别模型", detail: "正在下载 文字检测模型", received: 3_000_000, total: 9_929_594, items: [{ id: "deps", label: "Python 运行库", status: "done", received: 0, total: 0, error: null }, { id: "det", label: "文字检测模型", status: "running", received: 3_000_000, total: 9_929_594, error: null }], error: null }; return progress; }
      if (command === "ocr_setup_poll") {
        if ((progress as { status: string }).status === "running") {
          progress = { ...(progress as object), status: "done", stage: "done", title: "识别模块就绪", detail: "可以开始识别", items: [{ id: "deps", label: "Python 运行库", status: "done", received: 0, total: 0, error: null }, { id: "det", label: "文字检测模型", status: "done", received: 9_929_594, total: 9_929_594, error: null }] } as object;
          environment = { ...(environment as object), deps_ok: true, missing_dependencies: [], models: [model("det", "文字检测模型", 9_929_594), model("rec", "文字识别模型（中英文）", 21_234_383), model("cls", "方向分类模型", 585_532)].map(m => ({ ...m, present: true, ok: true })), models_ok: true, ready: true } as object;
        }
        return progress;
      }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw new Error("unexpected command " + command);
    });
    mount();
    const card = await screen.findByTestId("ocr-setup-card");
    expect(card).toHaveTextContent("文字检测模型 · 9.5 MB");
    expect(card).toHaveTextContent("Python 运行库");
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("ocr_setup_start"));
    await screen.findByText(/30%/);
    expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument(), { timeout: 4000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled());
  });

  test("restores completed result on reopen", async () => {
    invoke.mockImplementation(async (command: string) => command === "list_ocr_jobs" ? [stored()] : []);
    const first = mount();
    expect(await screen.findByRole("button", { name: "打开识别后的 PDF" })).toBeInTheDocument();
    first.unmount(); mount();
    fireEvent.click(await screen.findByRole("button", { name: "打开识别后的 PDF" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/result.pdf");
  });

  test("ignores a late queue response after changing documents", async () => {
    let resolve!: (value: unknown) => void;
    invoke.mockImplementation((command: string) => command === "list_ocr_jobs" ? new Promise((r) => { if (!resolve) resolve = r; else r([]); }) : Promise.resolve([]));
    const view = mount();
    const another = { state: { status: "ready", document: { documentId: "next", path: "/tmp/next.pdf", name: "next.pdf", pageCount: 1 } } } as unknown as ReaderController;
    view.rerender(<ReaderOcrPanel reader={another} settings={settings} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    resolve([stored()]);
    await waitFor(() => expect(screen.getByDisplayValue("/tmp/next-ocr.pdf")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "打开识别后的 PDF" })).not.toBeInTheDocument();
  });

  test("restores the current document scan result but ignores another document", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs") return [];
      if (command === "list_scan_preprocess_jobs") return [
        { id: "other-scan", inputPath: "/tmp/other.pdf", outputPath: "/tmp/other-out.pdf", status: "completed", createdAt: "2030" },
        { id: "scan", inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/crop.pdf", status: "completed", createdAt: "2026", summary: { croppedPages: 3 } },
      ];
      throw new Error("unexpected command");
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "打开裁边副本检查" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/crop.pdf");
  });

  test("fails closed if either queue cannot be read and retries", async () => {
    let fail = true;
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs") return [];
      if (command === "list_scan_preprocess_jobs") { if (fail) throw new Error("unavailable"); return []; }
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText(/无法读取本地任务队列/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "裁边并另存" })).toBeDisabled();
    fail = false; fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await ready();
  });

  test("runs fixed cropping on all pages with only trim enabled", async () => {
    invoke.mockImplementation(async (command: string, args: {request?: Record<string, unknown>}) => {
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "start_scan_preprocess_job") return { id: "scan", ...args.request, status: "completed", summary: { croppedPages: 3 } };
      throw new Error("unexpected command");
    });
    mount(); await ready();
    fireEvent.click(screen.getByRole("button", { name: "裁边并另存" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_scan_preprocess_job", expect.objectContaining({request: expect.objectContaining({inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/synthetic-preprocessed.pdf", options: expect.objectContaining({trimBlankEdges: true, blankEdgeMarginPx: 10, deskew: false, detectOrientation: false})})})));
    fireEvent.click(await screen.findByRole("button", { name: "打开裁边副本检查" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/synthetic-preprocessed.pdf");
  });
});
