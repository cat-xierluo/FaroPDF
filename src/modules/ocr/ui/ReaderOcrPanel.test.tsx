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
const fixtureFiles = ["PP-OCRv6_det_small.onnx", "PP-OCRv6_rec_small.onnx", "ch_ppocr_mobile_v2.0_cls_mobile.onnx"];
const fixtureModels = (prefix = "https://official.example.test/models", missing = 0) => fixtureFiles.map((file, i) => ({
  id: ["det", "rec", "cls"][i], name: file, file, url: prefix + "/" + file, sha256: "0".repeat(64), bytes: 1000,
  present: i >= missing, ok: i >= missing, size: i >= missing ? 1000 : null,
}));
const hostReady = { python: "/fixture/python3", python_source: "fixture", model_dir: "/fixture/models", pip_available: true, deps_ok: true, missing_dependencies: [], models: fixtureModels(), models_ok: true, ready: true };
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
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("ocr_setup_start", { expectedModelUrls: ["det", "rec", "cls"].map(id => "https://modelscope.example/" + id + ".onnx") }));
    await screen.findByText(/30%/);
    expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument(), { timeout: 4000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled());
  });

  test.each([
    { prefix: undefined, missing: 0 }, { prefix: undefined, missing: 1 },
    { prefix: "https://mirror.example.test/models", missing: 0 },
    { prefix: "https://mirror.example.test/models", missing: 1 },
  ])("complete explicit model URL receipt for $prefix and $missing missing models", async ({ prefix, missing }) => {
    const models = fixtureModels(prefix, missing);
    const urls = models.map(model => model.url);
    const environment = { ...hostReady, deps_ok: false, ready: false, models_ok: missing === 0, models, model_download_prefix: prefix };
    let accepted = false;
    invoke.mockImplementation(async (command: string, args?: { expectedModelUrls?: string[] }) => {
      if (command === "read_app_settings") return { ocrModelDownloadPrefix: prefix };
      if (command === "ocr_setup_status") return environment;
      if (command === "ocr_setup_poll") return { status: "idle", items: [] };
      if (command === "ocr_setup_start") {
        // Synthetic host compares the entire receipt before accepting any install work.
        if (!accepted) throw "模型下载地址已变化，请重新核验显示的完整下载地址。";
        expect(args?.expectedModelUrls).toEqual(urls);
        return { status: "running", items: [] };
      }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw Error("unexpected IPC");
    });
    render(<ReaderOcrPanel reader={reader} settings={{ ...settings, ocrModelDownloadPrefix: prefix }} onOpen={onOpen} onClose={vi.fn()} onSettings={vi.fn()} />);
    const list = await screen.findByRole("list", { name: "模型下载地址（初始 HTTPS 请求）" });
    expect(Array.from(list.querySelectorAll("li"), node => node.textContent)).toEqual(urls);
    expect(screen.getByText(prefix ? /来源 自定义镜像/ : /来源 ModelScope/)).toBeInTheDocument();
    expect(screen.getByText(missing ? /当前缺失模型合计约/ : /当前未检测到缺失模型/)).toBeInTheDocument();
    expect(invoke.mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    await screen.findByText(/模型下载地址已变化/);
    expect(invoke).toHaveBeenCalledWith("ocr_setup_start", { expectedModelUrls: urls });
    expect(screen.queryByRole("button", { name: "暂停下载" })).not.toBeInTheDocument();
    accepted = true;
    fireEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument());
  });

  test("incomplete model URL receipt blocks install before any host request", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return { ...hostReady, ready: false, models_ok: false, models: fixtureModels().slice(0, 2) };
      if (command === "ocr_setup_poll") return { status: "idle", items: [] };
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw Error("unexpected IPC");
    });
    mount();
    await screen.findByText("完整模型下载地址尚未确认，请重新检查环境。");
    const button = screen.getByRole("button", { name: "下载并安装" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(invoke.mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
  });

  test("offline import notification requires fresh host readiness before OCR unlocks", async () => {
    let ready = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") return { ...hostReady, ready, models_ok: ready };
      if (command === "ocr_setup_poll") return { status: "idle", items: [] };
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw Error("unexpected IPC");
    });
    mount();
    await screen.findByTestId("ocr-setup-card");
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    ready = true;
    act(() => window.dispatchEvent(new Event("faropdf:ocr-models-imported")));
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled());
    expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument();
    expect(invoke.mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
  });

  test("终态快照带回宿主确认的环境时直接解锁，不再发起第二次环境检查", async () => {
    const model = (id: string, ok: boolean) => ({ id, name: id, file: id + ".onnx", url: "https://modelscope.example/" + id + ".onnx", sha256: "0".repeat(64), bytes: 1000, present: ok, ok, size: ok ? 1000 : null });
    const pending = { python: "/opt/homebrew/bin/python3", python_source: "Homebrew", model_dir: "/data/ocr/models", pip_available: true, deps_ok: true, missing_dependencies: [], models: [model("det", false), model("rec", true), model("cls", true)], models_ok: false, ready: false };
    const ready = { ...pending, models: [model("det", true), model("rec", true), model("cls", true)], models_ok: true, ready: true };
    let statusCalls = 0;
    let started = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") { statusCalls += 1; return pending; }
      if (command === "ocr_setup_start") { started = true; return { status: "running", stage: "models", title: "下载识别模型", detail: "", received: 0, total: 0, items: [], error: null }; }
      if (command === "ocr_setup_poll") return started
        ? { status: "done", stage: "done", title: "识别模块就绪", detail: "可以开始识别", received: 0, total: 0, items: [], error: null, environment: ready }
        : { status: "idle", stage: "", title: "", detail: "", received: 0, total: 0, items: [], error: null };
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      throw new Error("unexpected command " + command);
    });
    mount();
    await screen.findByTestId("ocr-setup-card");
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    const statusBeforeDone = statusCalls;
    fireEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument(), { timeout: 4000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled());
    // 采用快照环境后不再调用 ocr_setup_status；避免与安装收尾竞态。
    expect(statusCalls).toBe(statusBeforeDone);
  });

  test("环境检查首次失败时自动重试并解锁，无需手动重新检查", async () => {
    const model = (id: string, ok: boolean) => ({ id, name: id, file: id + ".onnx", url: "https://modelscope.example/" + id + ".onnx", sha256: "0".repeat(64), bytes: 1000, present: ok, ok, size: ok ? 1000 : null });
    const ready = { python: "/opt/homebrew/bin/python3", python_source: "Homebrew", model_dir: "/data/ocr/models", pip_available: true, deps_ok: true, missing_dependencies: [], models: [model("det", true), model("rec", true), model("cls", true)], models_ok: true, ready: true };
    let statusCalls = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "ocr_setup_status") { statusCalls += 1; if (statusCalls === 1) throw new Error("transient host error"); return ready; }
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs" || command === "ocr_setup_poll") return [];
      throw new Error("unexpected command " + command);
    });
    mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "开始本地识别" })).toBeEnabled(), { timeout: 4000 });
    expect(statusCalls).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument();
  });

  const setupProgress = (status: string, error: string | null = null) => ({
    status, stage: status, title: "测试模块安装", detail: "", received: 0, total: 0, items: [], error,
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
    // 失败快照不会被误当成安装成功；但宿主环境已核验就绪时识别入口仍可用，错误保持可见。
    await ready();
    expect(screen.getByText("模型校验失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "重试并继续" })).toBeInTheDocument());
  });

  test("重开暂停的安装可继续，完成后再自动核验", async () => {
    let phase: "cancelled" | "running" | "done" = "cancelled";
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") return phase === "done" ? hostReady : { ...hostReady, models_ok: false, ready: false };
      if (command === "ocr_setup_poll") return setupProgress(phase);
      if (command === "ocr_setup_start") { phase = "running"; return setupProgress("running"); }
      throw new Error("unexpected command");
    });
    mount();
    await screen.findByText(/已暂停，可从断点继续/);
    fireEvent.click(screen.getByRole("button", { name: "重试并继续" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument());
    phase = "done";
    await waitFor(() => expect(screen.queryByTestId("ocr-setup-card")).not.toBeInTheDocument(), { timeout: 4000 });
    await ready();
  });

  test("关闭面板取消剩余自动核验，旧定时器不再调用宿主", async () => {
    let statusCalls = 0;
    let phase: "running" | "done" = "running";
    invoke.mockImplementation(async (command: string) => {
      if (command === "read_app_settings") return {};
      if (command === "list_ocr_jobs" || command === "list_scan_preprocess_jobs") return [];
      if (command === "ocr_setup_status") { statusCalls += 1; return phase === "done" ? hostReady : { ...hostReady, models_ok: false, ready: false }; }
      if (command === "ocr_setup_poll") return setupProgress(phase);
      if (command === "ocr_setup_start") { phase = "running"; return setupProgress("running"); }
      throw new Error("unexpected command");
    });
    const view = mount();
    await screen.findByTestId("ocr-setup-card");
    fireEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "关闭扫描与 OCR" }));
    view.unmount();
    const afterClose = statusCalls;
    phase = "done";
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(statusCalls).toBe(afterClose);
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
    expect(invoke.mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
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
    expect(invoke.mock.calls.some(([command]) => command === "ocr_setup_start")).toBe(false);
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
});
