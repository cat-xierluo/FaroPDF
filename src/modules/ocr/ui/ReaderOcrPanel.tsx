import { useEffect, useRef, useState } from "react";
import type { ReaderController } from "../../reader/useReaderController";
import type { AppSettings } from "../../../shared/settings/types";
import type { OcrJob, OcrLanguage } from "../../../shared/ocr/types";
import { prepareOcrRequest, suggestOcrOutputPath, sanitizeOcrError, validateOcrRequest } from "../../../shared/ocr/defaults";
import type { OcrRequest } from "../../../shared/ocr/types";
import type { OcrPrivacyNotice } from "../../../shared/security/types";
import { createOcrNetworkConsentDecision, createOcrPrivacyNotice } from "../../../shared/security/ocrPrivacy";
import { createOcrBridgeService } from "../service/bridge";
import { commandJobToOcrJob, createTauriOcrJobController } from "../service/ocrJobController";
import { createScanPreprocessService } from "../../preprocess/scanPreprocessService";
import { createDefaultScanPreprocessOptions, suggestScanPreprocessOutputPath, validateScanPreprocessRequest } from "../../../shared/preprocess/defaults";
import type { ScanPreprocessJob } from "../../../shared/preprocess/types";
import "./readerOcrPanel.css";

export interface ReaderOcrPanelProps {
  reader: ReaderController;
  settings: AppSettings;
  onOpen: (path: string) => void;
  onClose: () => void;
  onSettings: () => void;
}

function isLocalProvider(provider: AppSettings["ocrProviders"][number]) {
  return (provider.type === "local-ocrmypdf" || provider.type === "legal-skills") && !provider.requiresNetworkConsent;
}

function isRapidOcrProvider(provider: AppSettings["ocrProviders"][number]) {
  return provider.type === "legal-skills";
}

// Cloud dispatch uploads the whole PDF to a compatible HTTP endpoint (DEC-219).
function isCloudProvider(provider: AppSettings["ocrProviders"][number]) {
  return provider.type === "paddleocr" || provider.type === "mineru";
}

function isConfiguredCloudProvider(provider: AppSettings["ocrProviders"][number]) {
  return isCloudProvider(provider) && Boolean(provider.endpoint?.trim()) && Boolean(provider.apiKeyRef?.trim());
}

function cloudUploadPath(provider: AppSettings["ocrProviders"][number]) {
  return (provider.endpoint ?? "").trim().replace(/\/+$/, "") + (provider.type === "mineru" ? "/mineru/ocr" : "/ocr/pdf");
}

function validRange(value: string, count: number): boolean {
  if (!value.trim()) return true;
  return value.split(",").every((segment) => {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(segment.trim());
    if (!match) return false;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && start <= end && end <= count;
  });
}

export default function ReaderOcrPanel({ reader, settings, onOpen, onClose, onSettings }: ReaderOcrPanelProps) {
  const document = reader.state.status === "ready" ? reader.state.document : null;
  const inputPath = document?.path ?? "";
  const inputIsAbsolute = /^(?:\/|[A-Za-z]:[\\/])/.test(inputPath);
  const local = settings.ocrProviders.find((p) => p.id === settings.defaultOcrProviderId && p.enabled && isLocalProvider(p))
    ?? settings.ocrProviders.find((p) => p.enabled && isLocalProvider(p));
  const [providerId, setProviderId] = useState(local?.id ?? "");
  const [range, setRange] = useState("");
  const [language, setLanguage] = useState<OcrLanguage>("chi_sim+eng");
  const [outputPath, setOutputPath] = useState(() => inputPath ? suggestOcrOutputPath(inputPath) : "");
  const [job, setJob] = useState<OcrJob | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [restoring, setRestoring] = useState(Boolean(inputPath));
  const [restoreError, setRestoreError] = useState("");
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [pendingConsent, setPendingConsent] = useState<{ request: OcrRequest; notice: OcrPrivacyNotice } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [scanJob, setScanJob] = useState<ScanPreprocessJob | null>(null);
  const [scanStarting, setScanStarting] = useState(false);
  const [scanPath, setScanPath] = useState(() => inputPath ? suggestScanPreprocessOutputPath(inputPath) : "");
  const generation = useRef(0);
  const bridge = useRef(createOcrBridgeService());
  const controller = useRef(createTauriOcrJobController());
  const scanService = useRef(createScanPreprocessService());
  const provider = settings.ocrProviders.find((p) => p.id === providerId);
  const scanActive = scanStarting || scanJob?.status === "queued" || scanJob?.status === "running";
  const active = starting || job?.status === "queued" || job?.status === "running" || scanActive;
  const rangeValid = validRange(range, document?.pageCount ?? 0);
  const outputValid = Boolean(inputPath && (/^(?:\/|[A-Za-z]:[\\/])/.test(outputPath.trim())) && validateOcrRequest({ inputPath, outputPath, providerId: providerId || "local-ocrmypdf" }).valid);
  const cloud = Boolean(provider && isCloudProvider(provider));
  const usable = Boolean(inputIsAbsolute && document && provider?.enabled && (isLocalProvider(provider) || isConfiguredCloudProvider(provider)) && rangeValid && outputValid && !active && !restoring && !restoreError);

  useEffect(() => {
    if (!settings.ocrProviders.some((candidate) => candidate.id === providerId)) setProviderId(local?.id ?? "");
  }, [settings.ocrProviders, providerId, local?.id]);

  // Cloud dispatch always uploads the whole document; never forward a stale page range.
  useEffect(() => { if (cloud) setRange(""); }, [cloud]);

  useEffect(() => {
    generation.current += 1;
    setJob(null); setError(""); setStarting(false); setRange(""); setOutputPath(inputPath ? suggestOcrOutputPath(inputPath) : "");
    setScanJob(null); setScanStarting(false); setScanPath(inputPath ? suggestScanPreprocessOutputPath(inputPath) : "");
    return () => { generation.current += 1; };
  }, [inputPath, document?.documentId]);

  useEffect(() => {
    let stopped = false;
    setRestoreError("");
    if (!inputIsAbsolute) { setRestoring(false); return; }
    setRestoring(true);
    void Promise.all([controller.current.listOcrJobs(), scanService.current.listPreprocessJobs()]).then(([jobs, scans]) => {
      if (stopped) return;
      const matches = jobs.filter((candidate) => candidate.inputPath === inputPath && ["local-ocrmypdf", "legal-skills", "paddleocr", "mineru"].includes(candidate.backend ?? "")
        && ["queued", "running", "completed"].includes(candidate.status)
        && /^(?:\/|[A-Za-z]:[\\/])/.test(candidate.outputPath ?? "")
        && validateOcrRequest({ inputPath, outputPath: candidate.outputPath, providerId: candidate.providerId || "local-ocrmypdf" }).valid);
      matches.sort((a, b) => {
        const activeA = a.status === "queued" || a.status === "running";
        const activeB = b.status === "queued" || b.status === "running";
        return Number(activeB) - Number(activeA) || b.createdAt.localeCompare(a.createdAt);
      });
      const selected = matches[0];
      if (selected) setJob(commandJobToOcrJob(selected));
      const matchingScans = scans.filter((candidate) => candidate.inputPath === inputPath
        && ["queued", "running", "completed"].includes(candidate.status)
        && /^(?:\/|[A-Za-z]:[\\/])/.test(candidate.outputPath ?? "")
        && validateOcrRequest({ inputPath, outputPath: candidate.outputPath, providerId: "local-ocrmypdf" }).valid);
      matchingScans.sort((a, b) => {
        const activeA = a.status === "queued" || a.status === "running";
        const activeB = b.status === "queued" || b.status === "running";
        return Number(activeB) - Number(activeA) || b.createdAt.localeCompare(a.createdAt);
      });
      if (matchingScans[0]) setScanJob(matchingScans[0]);
    }).catch((reason: unknown) => { if (!stopped) setRestoreError(sanitizeOcrError(String(reason))); })
      .finally(() => { if (!stopped) setRestoring(false); });
    return () => { stopped = true; };
  }, [inputPath, inputIsAbsolute, document?.documentId, restoreAttempt]);

  useEffect(() => {
    if (!scanJob || (scanJob.status !== "queued" && scanJob.status !== "running")) return;
    let stopped = false;
    const id = scanJob.id;
    const timer = window.setInterval(() => {
      void scanService.current.pollPreprocessJob(id).then((next) => {
        if (!stopped && next?.id === id && next.inputPath === inputPath && next.outputPath === scanJob.outputPath) setScanJob(next);
      }).catch((reason: unknown) => { if (!stopped) setError(sanitizeOcrError(String(reason))); });
    }, 1500);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [scanJob?.id, scanJob?.status, scanJob?.outputPath, inputPath]);

  useEffect(() => {
    if (!job || (job.status !== "queued" && job.status !== "running")) return;
    let stopped = false;
    const id = job.id;
    const timer = window.setInterval(() => {
      void controller.current.pollOcrJob(id).then((next) => {
        if (!stopped && next && next.id === id) {
          if (["queued", "running", "completed", "failed", "cancelled"].includes(next.status)) {
            setJob((old) => old?.id === id ? { ...old, status: next.status as OcrJob["status"], errorMessage: next.errorMessage, progress: { ...old.progress, completedPages: next.progress.completedPages, totalPages: next.progress.totalPages, message: next.progress.message } } : old);
          }
        }
      }).catch((reason: unknown) => { if (!stopped) setError(sanitizeOcrError(String(reason))); });
    }, 1500);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [job?.id, job?.status]);

  function requestFor(providerId: string): OcrRequest {
    return { inputPath, outputPath: outputPath.trim(), providerId, pageRange: range.trim() || undefined, language, outputStrategy: "new-layered-pdf" };
  }

  function requestStart() {
    if (!usable || !provider) return;
    if (isCloudProvider(provider)) {
      const notice = createOcrPrivacyNotice({ request: prepareOcrRequest(requestFor(provider.id)), provider });
      setPendingConsent({ request: requestFor(provider.id), notice });
      return;
    }
    void start(requestFor(provider.id));
  }

  async function start(request: OcrRequest, privacy?: OcrPrivacyNotice) {
    const current = generation.current;
    setStarting(true); setError(""); setJob(null); setPendingConsent(null);
    try {
      const targetPath = request.outputPath!;
      const consent = privacy ? { privacyNotice: privacy, privacyConsent: createOcrNetworkConsentDecision({ notice: privacy, granted: true, decidedAt: new Date().toISOString() }) } : { networkConsentGranted: false };
      const next = await bridge.current.startOcr({ ...request, ...consent }, { providers: settings.ocrProviders });
      if (generation.current === current) setJob({ ...next, outputPath: targetPath });
    } catch (reason) {
      if (generation.current === current) setError(sanitizeOcrError(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      if (generation.current === current) setStarting(false);
    }
  }

  async function cancel() {
    if (!job || cancelling) return;
    const current = generation.current;
    setCancelling(true); setError("");
    try {
      const next = await controller.current.cancelOcrJob(job.id);
      if (generation.current === current && next) {
        setJob((old) => old?.id === job.id ? { ...old, status: commandJobToOcrJob(next).status, errorMessage: next.errorMessage ?? undefined } : old);
      }
    } catch (reason) {
      if (generation.current === current) setError(sanitizeOcrError(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      if (generation.current === current) setCancelling(false);
    }
  }

  const scanOptions = { ...createDefaultScanPreprocessOptions(), enhanceScans: false, detectOrientation: false, deskew: false, trimBlankEdges: true, blankEdgeMarginPx: 10, preserveOriginalPageSize: false };
  const scanValid = Boolean(inputIsAbsolute && /^(?:\/|[A-Za-z]:[\\/])/.test(scanPath.trim()) && validateScanPreprocessRequest({ inputPath, outputPath: scanPath, options: scanOptions }).valid);
  async function startScan() {
    if (!document || !scanValid || active || restoring || restoreError) return;
    const current = generation.current;
    setScanStarting(true); setError(""); setScanJob(null);
    try {
      const targetPath = scanPath.trim();
      const next = await scanService.current.startPreprocess({ inputPath, outputPath: targetPath, options: scanOptions });
      if (generation.current === current) setScanJob({ ...next, inputPath, outputPath: targetPath });
    } catch (reason) {
      if (generation.current === current) setError(sanitizeOcrError(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      if (generation.current === current) setScanStarting(false);
    }
  }

  return <aside className="reader-ocr-panel" aria-label="扫描与 OCR">
    <header><h2>扫描与 OCR</h2><button type="button" onClick={onClose} aria-label="关闭扫描与 OCR">关闭</button></header>
    <p>{document ? `${document.name} · ${document.pageCount} 页` : "请先打开本地 PDF。"}</p>
    {document && !inputIsAbsolute && <p role="status">此文档没有可验证的本地绝对路径，请从本机重新打开。</p>}
    <label>识别服务<select value={providerId} onChange={(e) => setProviderId(e.currentTarget.value)} disabled={Boolean(active)}>
      {!providerId && <option value="">请选择识别服务</option>}
      {settings.ocrProviders.map((p) => <option key={p.id} value={p.id}>{p.displayName}{isLocalProvider(p) ? "（本地）" : isConfiguredCloudProvider(p) ? "（联网）" : "（未配置）"}{p.enabled ? "" : "（未启用）"}</option>)}
    </select></label>
    <button type="button" onClick={onSettings}>OCR 服务设置</button>
    {provider && cloud && !isConfiguredCloudProvider(provider) && <p role="status">请在 OCR 服务设置中填写 {provider.displayName} 的服务地址，并把 API Key 保存到钥匙串。</p>}
    {provider && cloud && isConfiguredCloudProvider(provider) && <p role="status">联网识别会把整份 PDF 上传到 {cloudUploadPath(provider)}，由该服务识别后返回新 PDF；原始 PDF 不改。服务需兼容该上传接口。</p>}
    {!local && !cloud && <p role="status">请在 OCR 服务设置中启用本地 RapidOCR（PDF Processor）或 OCRmyPDF。</p>}
    <label>识别语言<select value={language} disabled={Boolean(active) || cloud} onChange={(event) => setLanguage(event.currentTarget.value as OcrLanguage)}>
      <option value="chi_sim+eng">简体中文 + 英文</option>
      <option value="chi_sim">简体中文</option>
      <option value="chi_tra+eng">繁体中文 + 英文</option>
      <option value="eng">英文</option>
    </select></label>
    {cloud ? <p>联网服务使用其自身的语言配置。</p> : provider && isRapidOcrProvider(provider) ? <p>RapidOCR 使用内置中英文模型，识别前会自动校正页面方向与轻微倾斜；已有文字层的页面会跳过。语言选项仅对 OCRmyPDF 生效。</p> : <p>需安装所选语言的 Tesseract 语言包；已有文字层的页面会跳过。任务队列不记录语言，此选择用于新任务。</p>}
    <label>识别页码<input value={range} disabled={Boolean(active) || cloud} onChange={(e) => setRange(e.currentTarget.value)} placeholder="留空为全部，例如 1,3-5" /></label>
    {cloud && <p role="status">联网识别总是上传整份文档。只需部分页面时，请先在「页面整理」中提取所选页另存，再对副本识别。</p>}
    {!rangeValid && <p role="alert">请输入文档内的页码或区间，例如 1,3-5。</p>}
    <label>输出新文件路径<input value={outputPath} disabled={!document || Boolean(active)} onChange={(e) => setOutputPath(e.currentTarget.value)} /></label>
    {!outputValid && document && <p role="alert">请输入不同于原文件的 PDF 输出路径。</p>}
    <p>若文件已存在，任务会失败，原文件及已有输出不会被覆盖。</p>
    <section aria-label="扫描裁边">
      <h3>扫描裁边</h3>
      <p>对全部页面四边各裁去 7.5 磅；不会检测空白，可能裁掉内容。请打开新文件对照原件检查。</p>
      <label>裁边输出路径<input value={scanPath} disabled={!document || Boolean(active)} onChange={(e) => setScanPath(e.currentTarget.value)} /></label>
      {!scanValid && document && <p role="alert">请输入不同于原文件的裁边 PDF 输出路径。</p>}
      <button type="button" disabled={!document || !scanValid || Boolean(active) || restoring || Boolean(restoreError)} onClick={() => void startScan()}>裁边并另存</button>
      {scanActive && <p role="status">裁边进行中；暂不能可靠取消。</p>}
      {scanJob?.status === "failed" && <p role="alert">{scanJob.errorMessage || "裁边失败。"}</p>}
      {scanJob?.status === "completed" && <><p>已裁边 {scanJob.summary?.croppedPages ?? 0} 页；请逐页检查副本。</p><button type="button" onClick={() => onOpen(scanJob.outputPath)}>打开裁边副本检查</button></>}
    </section>
    {restoring && <p role="status">正在恢复当前文档的 OCR 和裁边任务…</p>}
    {restoreError && <p role="alert">无法读取本地任务队列，暂不能启动新任务。<button type="button" onClick={() => setRestoreAttempt((n) => n + 1)}>重试</button></p>}
    <button type="button" disabled={!usable} onClick={requestStart}>{cloud ? "上传整份 PDF 并识别" : "开始本地识别"}</button>
    {pendingConsent && provider && <section role="alertdialog" aria-label="联网识别隐私确认" className="reader-ocr-panel__consent">
      <h3>上传前请确认</h3>
      <ul>{pendingConsent.notice.summaryLines.map((line) => <li key={line}>{line}</li>)}</ul>
      <p>请求会携带 Bearer API Key 发送到 {cloudUploadPath(provider)}。请仅对有权上传的材料继续。</p>
      <button type="button" disabled={starting} onClick={() => void start(pendingConsent.request, pendingConsent.notice)}>同意并上传</button>
      <button type="button" disabled={starting} onClick={() => setPendingConsent(null)}>暂不上传</button>
    </section>}
    {(starting || job?.status === "queued" || job?.status === "running") && <p role="status">{job?.providerId && job.providerId !== "local-ocrmypdf" ? "识别进行中；取消只会停止本机请求，已经上传的内容无法撤回。" : "识别进行中。"}<button type="button" disabled={cancelling || !job || starting} onClick={() => void cancel()}>取消任务</button></p>}
    {job && <div aria-live="polite"><p>任务状态：{({ queued: "排队中", running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消" })[job.status]}</p>
      {job.status === "failed" && <p role="alert">{job.errorMessage || "识别失败，请检查本地 OCR 环境后重试。"}</p>}
      {job.status === "completed" && job.outputPath && <button type="button" onClick={() => onOpen(job.outputPath!)}>打开识别后的 PDF</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </aside>;
}
