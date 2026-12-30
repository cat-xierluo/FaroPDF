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
const stored = (patch: Record<string, unknown> = {}) => ({ id: "job-1", inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/result.pdf", backend: "local-ocrmypdf", providerId: "local-ocrmypdf", status: "completed", outputStrategy: "new-layered-pdf", progress: { stage: "completed", completedPages: 1, totalPages: 1 }, qualityCheck: { enabled: false, samplePages: [], keywords: [] }, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...patch });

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
    expect(screen.getByLabelText("识别语言")).toHaveValue("chi_sim+eng");
    fireEvent.change(screen.getByLabelText("识别语言"), { target: { value: "eng" } });
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "1,3" } });
    fireEvent.change(screen.getByLabelText("输出新文件路径"), { target: { value: "/tmp/result.pdf" } });
    fireEvent.click(screen.getByRole("button", { name: "开始本地识别" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_ocr_job", expect.objectContaining({ request: expect.objectContaining({ inputPath: "/tmp/synthetic.pdf", outputPath: "/tmp/result.pdf", pageRange: "1,3", language: "eng", networkConsentGranted: false }) })));
    fireEvent.click(await screen.findByRole("button", { name: "打开识别后的 PDF" }));
    expect(onOpen).toHaveBeenCalledWith("/tmp/result.pdf");
  });

  test("blocks cloud, invalid ranges and original output", async () => {
    mount(); await ready();
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "paddleocr" } });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("识别服务"), { target: { value: "local-ocrmypdf" } });
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "4" } });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("识别页码"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("输出新文件路径"), { target: { value: "/tmp/./synthetic.pdf" } });
    expect(screen.getByRole("button", { name: "开始本地识别" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("start_ocr_job", expect.anything());
  });

  test("restores only current document local job, favors running, polls, and disables cancellation", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "list_ocr_jobs") return [stored({id:"other",inputPath:"/tmp/other.pdf",createdAt:"2029"}), stored({id:"cloud",backend:"paddleocr",createdAt:"2030"}), stored({id:"done",createdAt:"2028"}), stored({id:"running",status:"running",createdAt:"2026"})];
      if (command === "list_scan_preprocess_jobs") return [];
      if (command === "poll_ocr_job") return stored({ id: "running", status: "completed" });
      throw new Error("unexpected command");
    });
    mount();
    expect(await screen.findByText(/无法可靠取消/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消任务" })).toBeDisabled();
    expect(await screen.findByRole("button", { name: "打开识别后的 PDF" }, { timeout: 4000 })).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("poll_ocr_job", { jobId: "running" });
    expect(invoke).not.toHaveBeenCalledWith("cancel_ocr_job", expect.anything());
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
