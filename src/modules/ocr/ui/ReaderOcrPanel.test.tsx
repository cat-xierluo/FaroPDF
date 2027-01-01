import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createDefaultAppSettings } from "../../../shared/settings/defaults";
import type { ReaderController } from "../../reader/useReaderController";
import ReaderOcrPanel from "./ReaderOcrPanel";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const reader = { state: { status: "ready", document: { documentId: "doc", path: "/tmp/synthetic.pdf", name: "synthetic.pdf", pageCount: 3 } } } as unknown as ReaderController;
const settings = createDefaultAppSettings();
const onOpen = vi.fn();
const hostReady = { python: "/fixture/python3", python_source: "fixture", model_dir: "/fixture/models", pip_available: true, deps_ok: true, missing_dependencies: [], models: [], models_ok: true, ready: true };
const stored = (patch: Record<string, unknown> = {}) => ({ id: "job-1", inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/result.pdf", backend: "rapidocr", providerId: "rapidocr", status: "completed", outputStrategy: "new-layered-pdf", progress: { stage: "completed", completedPages: 1, totalPages: 1 }, qualityCheck: { enabled: false, samplePages: [], keywords: [] }, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...patch });

beforeEach(() => { invoke.mockReset(); onOpen.mockReset(); invoke.mockImplementation(async (command: string) => { if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return hostReady; if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return []; throw new Error("unexpected command"); }); });
function mount() { return render(<ReaderOcrPanel reader={reader} settings={settings} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />); }
async function ready() { await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled()); }

describe("ReaderOcrPanel", () => {
  test("submits local bridge with selected pages and opens completed copy", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return hostReady;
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
    await waitFor(() => expect(screen.getByLabelText("识别服务")).toBeEnabled());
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
      if (command === "read_app_settings") return {};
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
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return hostReady;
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
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return hostReady;
      if (command === "start_scan_preprocess_job") return { id: "scan", ...args.request, status: "completed", summary: { croppedPages: 3 } };
      throw new Error("unexpected command");
    });
    mount(); await ready();
    fireEvent.click(screen.getByRole("button", { name: "裁边并另存" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_scan_preprocess_job", expect.objectContaining({request: expect.objectContaining({inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/synthetic-preprocessed.pdf", options: expect.objectContaining({trimBlankEdges: true, blankEdgeMarginPx: 10, deskew: false, detectOrientation: false})})})));
    fireEvent.click(await screen.findByRole("button", { name: "打开裁边副本检查" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/synthetic-preprocessed.pdf");
  });

  test("保存的未配置联网默认在首次打开时可见，禁止回退或自动处理", async () => {
    const pending = { ...settings, defaultOcrProviderId: "paddleocr" };
    render(<ReaderOcrPanel reader={reader} settings={pending} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    expect(screen.getByLabelText("识别服务")).toHaveValue("paddleocr");
    expect(screen.getByRole("button", { name: "上传整份 PDF 并识别" })).toBeDisabled();
    expect(screen.getByText(/请在 OCR 服务设置中保存有效/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("识别服务")).toBeEnabled());
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_start");
  });

  test("本机状态不可读时不启动，成功重查后开放", async () => {
    let available = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") { if (!available) throw new Error("fixture unavailable"); return hostReady; }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw new Error("unexpected command");
    });
    mount();
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await waitFor(() => expect(screen.getByLabelText("识别服务")).toBeEnabled());
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
    available = true;
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await ready();
  });

  test("已配置默认只展示隐私确认；手动选引擎后不被设置重读或旧确认覆盖", async () => {
    const configured = { ...settings, defaultOcrProviderId: "paddleocr", ocrProviders: settings.ocrProviders.map(p => p.id === "paddleocr" ? { ...p, enabled: true, endpoint: "https://fixture.example.test", apiKeyRef: "env:FIXTURE_OCR" } : p) };
    const view = render(<ReaderOcrPanel reader={reader} settings={configured} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    expect(screen.getByLabelText("识别服务")).toHaveValue("paddleocr");
    const cloud = screen.getByRole("button", { name: "上传整份 PDF 并识别" });
    await waitFor(() => expect(cloud).toBeEnabled());
    fireEvent.click(cloud);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "rapidocr" } });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    view.rerender(<ReaderOcrPanel reader={reader} settings={{ ...configured, defaultOcrProviderId: "mineru" }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    expect(screen.getByLabelText("识别服务")).toHaveValue("rapidocr");
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("解释器路径改变后，较早就绪回执不能解锁新配置", async () => {
    const replies: ((value: unknown) => void)[] = [];
    let persisted: unknown = {};
    invoke.mockImplementation((command: string) => {
      if (command === "read_app_settings") return Promise.resolve(persisted);
      if (command === "ocr_setup_status") return new Promise(resolve => replies.push(resolve));
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return Promise.resolve([]);
      return Promise.reject(new Error("unexpected command"));
    });
    const view = mount();
    await waitFor(() => expect(replies).toHaveLength(1));
    persisted = { ocrPythonPath: "/fixture/changed-python" };
    view.rerender(<ReaderOcrPanel reader={reader} settings={{ ...settings, ocrPythonPath: "/fixture/changed-python" }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    await waitFor(() => expect(replies).toHaveLength(2));
    await act(async () => replies[0](hostReady));
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await act(async () => replies[1]({ ...hostReady, python: "/fixture/changed-python" }));
    await ready();
  });

  test("切换默认不会替换正在恢复的原任务引擎", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs") return [stored({ backend: "mineru", providerId: "mineru", status: "running" })];
      if (command === "list_scan_preprocess_jobs") return [];
      throw new Error("unexpected command");
    });
    const view = mount();
    await screen.findByText(/识别进行中/);
    expect(screen.getByLabelText("识别服务")).toHaveValue("mineru");
    expect(screen.getByLabelText("识别服务")).toBeDisabled();
    view.rerender(<ReaderOcrPanel reader={reader} settings={{ ...settings, defaultOcrProviderId: "paddleocr" }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    expect(screen.getByLabelText("识别服务")).toHaveValue("mineru");
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("待确认上传时更新服务地址使旧确认失效", async () => {
    const configured = { ...settings, defaultOcrProviderId: "paddleocr", ocrProviders: settings.ocrProviders.map(p => p.id === "paddleocr" ? { ...p, enabled: true, endpoint: "https://fixture.example.test", apiKeyRef: "env:FIXTURE_OCR" } : p) };
    const view = render(<ReaderOcrPanel reader={reader} settings={configured} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    const upload = screen.getByRole("button", { name: "上传整份 PDF 并识别" });
    await waitFor(() => expect(upload).toBeEnabled());
    fireEvent.click(upload);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("fixture.example.test");
    view.rerender(<ReaderOcrPanel reader={reader} settings={{ ...configured, ocrProviders: configured.ocrProviders.map(p => p.id === "paddleocr" ? { ...p, endpoint: "https://changed.example.test" } : p) }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("乐观设置尚未落盘或宿主实际路径不同，旧就绪报告不得开放", async () => {
    let persisted: unknown = {};
    let reportedModel = "/fixture/models";
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return persisted;
      if (command === "ocr_setup_status") return { ...hostReady, model_dir: reportedModel };
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw new Error("unexpected command");
    });
    render(<ReaderOcrPanel reader={reader} settings={{ ...settings, ocrModelDir: "/fixture/new-models" }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText("识别服务")).toBeEnabled());
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_status");
    persisted = { ocrModelDir: "/fixture/new-models" };
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("ocr_setup_status"));
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    reportedModel = "/fixture/new-models";
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await ready();
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_start");
  });

  test("同一配置重新检查期间撤销旧就绪回执，旧回复不能启动新任务", async () => {
    let checks = 0;
    let resolve!: (value: unknown) => void;
    invoke.mockImplementation((command: string) => {
      if (command === "read_app_settings") return Promise.resolve({});
      if (command === "ocr_setup_status") {
        checks++;
        if (checks === 1) return Promise.resolve(hostReady);
        return new Promise(resolver => { resolve = resolver; });
      }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return Promise.resolve([]);
      return Promise.reject(new Error("unexpected command"));
    });
    mount();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await waitFor(() => expect(checks).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "开始本地识别" }));
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
    await act(async () => resolve(hostReady));
    await ready();
  });


  const incompleteEnvironment = { ...hostReady, models_ok: false, ready: false };
  const setupProgress = (status: string, error: string | null = null) => ({
    status, stage: status, title: "测试模块安装", detail: "", received: 0, total: 0, items: [], error,
  });

  test("安装完成后暂时无法核验时自动有界重试，核验成功才解锁", async () => {
    let status = "idle";
    let postInstallChecks = 0;
    let completedAt = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (status !== "done") return incompleteEnvironment;
        postInstallChecks++;
        if (postInstallChecks === 1) throw new Error("fixture transient IPC failure");
        if (postInstallChecks === 2) return incompleteEnvironment;
        return hostReady;
      }
      if (command === "ocr_setup_start") { status = "running"; return setupProgress(status); }
      if (command === "ocr_setup_poll") {
        if (status === "running") { status = "done"; completedAt = performance.now(); }
        return setupProgress(status);
      }
      throw new Error("unexpected command");
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(postInstallChecks).toBe(1));
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(screen.getByText(/正在确认本机 OCR 环境/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled(), { timeout: 2000 });
    expect(postInstallChecks).toBe(3);
    expect(completedAt).toBeGreaterThan(0);
    expect(performance.now() - completedAt).toBeLessThan(2000);
    expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("重开面板恢复进行中的安装，失败重试到上限后仍禁用且可手动核验", async () => {
    let checksAfterCompletion = 0;
    let status = "running";
    let available = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (status === "running") return incompleteEnvironment;
        checksAfterCompletion++;
        if (!available) throw new Error("fixture environment unavailable");
        return hostReady;
      }
      if (command === "ocr_setup_poll") return setupProgress(status);
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByRole("button", { name: "暂停下载" })).toBeInTheDocument();
    status = "done";
    await waitFor(() => expect(checksAfterCompletion).toBe(3), { timeout: 2000 });
    await waitFor(() => expect(screen.getByText(/本机 OCR 环境尚未确认就绪/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    expect(checksAfterCompletion).toBe(3);
    available = true;
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await ready();
    expect(checksAfterCompletion).toBe(4);
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_start");
  });

  test("重开已完成安装的面板时遇到暂时失败也自动核验", async () => {
    let checks = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") { checks++; if (checks < 3) throw new Error("fixture transient failure"); return hostReady; }
      if (command === "ocr_setup_poll") return setupProgress("done");
      throw new Error("unexpected command");
    });
    mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled(), { timeout: 2000 });
    expect(checks).toBe(3);
    expect(invoke).not.toHaveBeenCalledWith("ocr_setup_start");
  });

  test("安装失败且环境状态暂时不可读时仍显示失败并禁用识别", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") throw new Error("fixture environment unavailable");
      if (command === "ocr_setup_poll") return setupProgress("failed", "模型校验失败");
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText("模型校验失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("重开暂停的安装可继续，完成后再自动核验", async () => {
    let status = "cancelled";
    let doneChecks = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (status !== "done") return incompleteEnvironment;
        if (++doneChecks === 1) throw new Error("fixture transient failure");
        return hostReady;
      }
      if (command === "ocr_setup_start") { status = "running"; return setupProgress(status); }
      if (command === "ocr_setup_poll") { if (status === "running") status = "done"; return setupProgress(status); }
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText("已暂停，可从断点继续。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试并继续" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled(), { timeout: 2000 });
    expect(doneChecks).toBe(2);
  });


  test("安装成功的旧配置核验不得解锁更换后的模型目录", async () => {
    let status = "idle";
    let persisted: Record<string, string> = {};
    let oldChecks = 0;
    let resolveOld!: (value: unknown) => void;
    let newChecks = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return persisted;
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (persisted.ocrModelDir) {
          newChecks++;
          return { ...incompleteEnvironment, model_dir: persisted.ocrModelDir };
        }
        if (status === "done") {
          oldChecks++;
          return new Promise(resolve => { resolveOld = resolve; });
        }
        return incompleteEnvironment;
      }
      if (command === "ocr_setup_start") { status = "running"; return setupProgress(status); }
      if (command === "ocr_setup_poll") { if (status === "running") status = "done"; return setupProgress(status); }
      throw new Error("unexpected command");
    });
    const view = mount();
    fireEvent.click(await screen.findByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(oldChecks).toBe(1));
    persisted = { ocrModelDir: "/fixture/changed-models" };
    view.rerender(<ReaderOcrPanel reader={reader} settings={{ ...settings, ...persisted }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    await waitFor(() => expect(newChecks).toBeGreaterThan(0));
    await act(async () => resolveOld(hostReady));
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await waitFor(() => expect(screen.getByText(/本机 OCR 环境尚未确认就绪/)).toBeInTheDocument(), { timeout: 2000 });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(screen.getByTestId("ocr-setup-card")).toHaveTextContent("安装已完成，仍需确认运行环境。");
    expect(oldChecks).toBe(1);
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("关闭面板取消剩余自动核验，旧定时器不再调用宿主", async () => {
    let status = "idle";
    let completionChecks = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (status !== "done") return incompleteEnvironment;
        completionChecks++;
        throw new Error("fixture unavailable");
      }
      if (command === "ocr_setup_start") { status = "running"; return setupProgress(status); }
      if (command === "ocr_setup_poll") { if (status === "running") status = "done"; return setupProgress(status); }
      throw new Error("unexpected command");
    });
    const view = mount();
    fireEvent.click(await screen.findByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(completionChecks).toBe(1));
    view.unmount();
    const start = invoke.mock.calls.length;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 800)); });
    expect(completionChecks).toBe(1);
    expect(invoke.mock.calls.length).toBe(start);
  });


  test("安装失败快照不会因随后报告就绪而自动解锁，手动重查可确认恢复", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") return hostReady;
      if (command === "ocr_setup_poll") return setupProgress("failed", "模型校验失败");
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText("模型校验失败")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/本机 OCR 环境尚未确认就绪/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await ready();
    expect(screen.queryByText("模型校验失败")).not.toBeInTheDocument();
  });


  test("安装后设置首次未落盘、随后读回改变时不采用旧回执，最终一致后自动开放", async () => {
    let status = "idle";
    let doneReads = 0;
    let doneChecks = 0;
    const expected = { ocrModelDir: "/fixture/models" };
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") {
        if (status !== "done") return expected;
        doneReads++;
        return doneReads === 1 || doneReads === 3 ? { ocrModelDir: "/fixture/not-persisted" } : expected;
      }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") {
        if (status !== "done") return incompleteEnvironment;
        doneChecks++;
        return hostReady;
      }
      if (command === "ocr_setup_start") { status = "running"; return setupProgress(status); }
      if (command === "ocr_setup_poll") { if (status === "running") status = "done"; return setupProgress(status); }
      throw new Error("unexpected command");
    });
    render(<ReaderOcrPanel reader={reader} settings={{ ...settings, ...expected }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(doneReads).toBe(1));
    expect(doneChecks).toBe(0);
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await waitFor(() => expect(doneReads).toBe(3));
    expect(doneChecks).toBe(1);
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled(), { timeout: 2000 });
    expect(doneReads).toBe(5);
    expect(doneChecks).toBe(2);
  });
});
