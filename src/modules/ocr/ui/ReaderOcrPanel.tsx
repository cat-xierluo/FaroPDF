import { useCallback, useEffect, useRef, useState } from "react";
import type { ReaderController } from "../../reader/useReaderController";
import type { AppSettings } from "../../../shared/settings/types";
import { getDefaultOcrProvider, hasOcrProviderConfiguration, isOcrRuntimeReportForSettings, ocrRuntimeConfigKey } from "../../../shared/settings/defaults";
import { createSettingsService } from "../../../shared/settings/service";
import type { OcrJob } from "../../../shared/ocr/types";
import { prepareOcrRequest, suggestOcrOutputPath, sanitizeOcrError, validateOcrRequest } from "../../../shared/ocr/defaults";
import type { OcrRequest } from "../../../shared/ocr/types";
import type { OcrPrivacyNotice } from "../../../shared/security/types";
import { createOcrNetworkConsentDecision, createOcrPrivacyNotice } from "../../../shared/security/ocrPrivacy";
import { createOcrBridgeService } from "../service/bridge";
import { commandJobToOcrJob, createTauriOcrJobController } from "../service/ocrJobController";
import { createScanPreprocessService } from "../../preprocess/scanPreprocessService";
import { createDefaultScanPreprocessOptions, suggestScanPreprocessOutputPath, validateScanPreprocessRequest } from "../../../shared/preprocess/defaults";
import type { ScanPreprocessJob } from "../../../shared/preprocess/types";
import { createTauriOcrSetupController, formatMegabytes, getOcrSetupModelUrls, isOcrEnvironment, OCR_MODELS_IMPORTED_EVENT } from "../service/ocrSetup";
import type { OcrEnvironment, OcrSetupProgress } from "../service/ocrSetup";
import "./readerOcrPanel.css";

export interface ReaderOcrPanelProps {
  reader: ReaderController;
  settings: AppSettings;
  onOpen: (path: string) => void;
  onClose: () => void;
  onSettings: () => void;
  onToolsReady?: (ready: boolean) => void;
}

function isLocalProvider(provider: AppSettings["ocrProviders"][number]) {
  return provider.type === "rapidocr" && !provider.requiresNetworkConsent;
}

// Cloud dispatch uploads the whole PDF to a compatible HTTP endpoint (DEC-219).
function isCloudProvider(provider: AppSettings["ocrProviders"][number]) {
  return provider.type === "paddleocr" || provider.type === "mineru";
}

function isConfiguredCloudProvider(provider: AppSettings["ocrProviders"][number]) {
  return isCloudProvider(provider) && hasOcrProviderConfiguration(provider);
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

function OcrSetupCard({ environment, setup, onStart, onCancel }: { environment: OcrEnvironment; setup: OcrSetupProgress | null; onStart: () => void; onCancel: () => void }) {
  const running = setup?.status === "running";
  const missingModels = environment.models.filter((model) => !model.ok);
  const modelBytes = missingModels.reduce((sum, model) => sum + model.bytes, 0);
  const requestUrls = getOcrSetupModelUrls(environment);
  const items = setup?.items ?? [];
  const current = items.find((item) => item.status === "running");
  const percent = current && current.total > 0 ? Math.min(100, Math.round(current.received / current.total * 100)) : null;
  const missingRuntime = !environment.python || (!environment.deps_ok && !environment.pip_available);
  const blocked = missingRuntime || Boolean(environment.model_download_error) || !requestUrls;
  return <section aria-label="首次使用需下载识别模块" className="reader-ocr-panel__setup" data-testid="ocr-setup-card">
    <h3>首次使用需下载识别模块</h3>
    <p>识别在本机离线完成，不会上传文档。模块只下载一次，之后可直接使用。</p>
    <ul>
      {!environment.deps_ok && <li>Python 运行库（rapidocr、onnxruntime、pymupdf，约 100 MB）{environment.python ? "" : " · 未找到 Python 3"}{environment.python && !environment.pip_available ? " · 该解释器缺少 pip" : ""}</li>}
      {missingModels.map((model) => <li key={model.id}>{model.name} · {formatMegabytes(model.bytes)}</li>)}
      {environment.deps_ok && missingModels.length === 0 && <li>模块文件需要重新校验</li>}
    </ul>
    <p>{modelBytes > 0 ? `当前缺失模型合计约 ${formatMegabytes(modelBytes)}` : "当前未检测到缺失模型"}，来源 {environment.model_download_prefix ? "自定义镜像" : "ModelScope"}。</p>
    <p>安装时将重新校验全部模型，可能请求以下任一地址；当前缺失大小仅供估计。</p>
    {requestUrls ? <ul className="reader-ocr-panel__model-urls" aria-label="模型下载地址（初始 HTTPS 请求）">{requestUrls.map(url => <li key={url}>{url}</li>)}</ul> : <p role="alert">完整模型下载地址尚未确认，请重新检查环境。</p>}
    {environment.model_download_error && <p role="alert">{environment.model_download_error}</p>}
    {items.length > 0 && <ol className="reader-ocr-panel__setup-items" aria-live="polite">
      {items.map((item) => <li key={item.id} data-status={item.status}>
        <span>{item.label}</span>
        <small>{({ pending: "等待", running: "进行中", done: "完成", failed: "失败" })[item.status]}{item.total > 0 && item.status !== "pending" ? ` · ${formatMegabytes(item.received)} / ${formatMegabytes(item.total)}` : ""}</small>
        {item.error && <em role="alert">{item.error}</em>}
      </li>)}
    </ol>}
    {running && <div className="reader-ocr-panel__setup-progress" role="status">
      <div className="reader-ocr-panel__setup-bar"><span style={{ width: percent == null ? "100%" : `${percent}%`, opacity: percent == null ? 0.35 : 1 }} /></div>
      <p>{setup?.title}{setup?.detail ? ` · ${setup.detail}` : ""}{percent != null ? ` · ${percent}%` : ""}</p>
    </div>}
    {setup?.status === "failed" && <p role="alert">{setup.error || "模块安装失败，请重试。"}</p>}
    {setup?.status === "cancelled" && <p role="status">已暂停，可从断点继续。</p>}
    {setup?.status === "done" && <p role="status">模块已就绪。</p>}
    {missingRuntime && <p role="alert">请先在 OCR 服务设置中指定可用的 Python 3 解释器（需要 pip），或安装 Homebrew Python。</p>}
    <div className="reader-ocr-panel__setup-actions">
      <button type="button" disabled={running || blocked} onClick={onStart}>{setup?.status === "failed" || setup?.status === "cancelled" ? "重试并继续" : "下载并安装"}</button>
      {running && <button type="button" onClick={onCancel}>暂停下载</button>}
    </div>
  </section>;
}

export default function ReaderOcrPanel({ reader, settings, onOpen, onClose, onSettings, onToolsReady }: ReaderOcrPanelProps) {
  useEffect(() => { onToolsReady?.(true); return () => onToolsReady?.(false); }, [onToolsReady]);
  const document = reader.state.status === "ready" ? reader.state.document : null;
  const inputPath = document?.path ?? "";
  const inputIsAbsolute = /^(?:\/|[A-Za-z]:[\\/])/.test(inputPath);
  const defaultProvider = getDefaultOcrProvider(settings);
  const [providerId, setProviderId] = useState(defaultProvider?.id ?? "");
  const manualProvider = useRef(false);
  const [range, setRange] = useState("");
  const [outputPath, setOutputPath] = useState(() => inputPath ? suggestOcrOutputPath(inputPath) : "");
  const [job, setJob] = useState<OcrJob | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [restoring, setRestoring] = useState(Boolean(inputPath));
  const [restoreError, setRestoreError] = useState("");
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [pendingConsent, setPendingConsent] = useState<{ request: OcrRequest; notice: OcrPrivacyNotice; binding: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const environmentKey = ocrRuntimeConfigKey(settings);
  const currentEnvironmentKey = useRef(environmentKey);
  currentEnvironmentKey.current = environmentKey;
  const environmentGeneration = useRef(0);
  const [environmentReport, setEnvironmentReport] = useState<{ key: string; value: OcrEnvironment } | null>(null);
  const environment = environmentReport?.key === environmentKey ? environmentReport.value : null;
  const [setup, setSetup] = useState<OcrSetupProgress | null>(null);
  const settingsReader = useRef(createSettingsService());
  const setupController = useRef(createTauriOcrSetupController());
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
  const outputValid = Boolean(inputPath && (/^(?:\/|[A-Za-z]:[\\/])/.test(outputPath.trim())) && validateOcrRequest({ inputPath, outputPath, providerId: providerId || "rapidocr" }).valid);
  const cloud = Boolean(provider && isCloudProvider(provider));
  // 未获得与当前解释器/模型路径对应的宿主就绪回执时，不开放本机启动。
  const runtimeReady = !provider || !isLocalProvider(provider)
    || (environment?.ready === true && environment.deps_ok && environment.models_ok && Boolean(environment.python));
  const usable = Boolean(inputIsAbsolute && document && provider?.enabled && (isLocalProvider(provider) || isConfiguredCloudProvider(provider)) && runtimeReady && rangeValid && outputValid && !active && !restoring && !restoreError);

  const consentBinding = JSON.stringify([document?.documentId, inputPath, outputPath.trim(), provider?.id,
    provider?.endpoint, provider?.apiKeyRef, provider?.enabled, provider?.requiresNetworkConsent]);
  const consentCurrent = pendingConsent?.binding === consentBinding && usable;
  const runtimePaths = useRef({ model: settings.ocrModelDir?.trim(), python: settings.ocrPythonPath?.trim(), mirror: settings.ocrModelDownloadPrefix?.trim() });
  runtimePaths.current = { model: settings.ocrModelDir?.trim(), python: settings.ocrPythonPath?.trim(), mirror: settings.ocrModelDownloadPrefix?.trim() };
  /** 宿主在安装终态带回的环境回执：与当前配置一致时直接采用，不再发起第二次 IPC。 */
  const adoptEnvironment = useCallback((value: unknown): boolean => {
    if (!isOcrEnvironment(value) || currentEnvironmentKey.current !== environmentKey) return false;
    if (!isOcrRuntimeReportForSettings({ ocrModelDir: runtimePaths.current.model, ocrPythonPath: runtimePaths.current.python, ocrModelDownloadPrefix: runtimePaths.current.mirror }, value)) return false;
    setEnvironmentReport({ key: environmentKey, value });
    return true;
  }, [environmentKey]);

  const refreshEnvironment = useCallback(async () => {
    if (currentEnvironmentKey.current !== environmentKey) return;
    const generation = ++environmentGeneration.current;
    // 同一配置重新核验时也先撤销旧就绪回执，不能在等待中继续启动新任务。
    setEnvironmentReport(null);
    // 安装收尾或设置落盘期间宿主可能短暂回报不一致；有界重试，而不是把面板留在未就绪。
    for (let attempt = 0; attempt < 3; attempt++) {
      if (generation !== environmentGeneration.current || currentEnvironmentKey.current !== environmentKey) return;
      try {
        const before = await settingsReader.current.readSettings();
        if (ocrRuntimeConfigKey(before) !== environmentKey) throw new Error("OCR 路径尚未确认落盘");
        const value = await setupController.current.status();
        const after = await settingsReader.current.readSettings();
        if (ocrRuntimeConfigKey(after) !== environmentKey || !isOcrRuntimeReportForSettings(before, value)) {
          throw new Error("OCR 运行环境与已选配置不一致");
        }
        if (generation === environmentGeneration.current && currentEnvironmentKey.current === environmentKey) {
          setEnvironmentReport({ key: environmentKey, value });
        }
        return;
      } catch {
        if (attempt === 2) break;
        await new Promise((resolve) => window.setTimeout(resolve, 400));
      }
    }
    if (generation === environmentGeneration.current && currentEnvironmentKey.current === environmentKey) {
      setEnvironmentReport(null);
    }
  }, [environmentKey]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Re-open the panel while a background setup is still running, or restore a
      // paused/failed setup so the user can continue from the last downloaded byte.
      const next = await setupController.current.poll().catch(() => null);
      if (cancelled) return;
      if (next && typeof next.status === "string" && next.status !== "idle") setSetup(next);
      // 已完成的后台安装带有宿主确认的环境，直接采用；否则重新核验。
      if (!(next?.status === "done" && adoptEnvironment(next.environment))) void refreshEnvironment();
    })();
    return () => { cancelled = true; environmentGeneration.current += 1; };
  }, [refreshEnvironment, adoptEnvironment]);

  useEffect(() => {
    if (setup?.status !== "running") return;
    let stopped = false;
    const timer = window.setInterval(() => {
      void setupController.current.poll().then((next) => {
        if (stopped) return;
        // 终态快照已带回宿主确认的环境时直接采用，避免第二次 IPC 与安装收尾竞态。
        const adopted = next.status === "done" && adoptEnvironment(next.environment);
        setSetup(next);
        if (next.status !== "running" && !adopted) void refreshEnvironment();
      }).catch((reason: unknown) => { if (!stopped) { setError(sanitizeOcrError(String(reason))); void refreshEnvironment(); } });
    }, 500);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [setup?.status, adoptEnvironment, refreshEnvironment]);

  useEffect(() => {
    const refreshAfterImport = () => {
      setSetup(current => current?.status === "running" ? current : null);
      void refreshEnvironment();
    };
    window.addEventListener(OCR_MODELS_IMPORTED_EVENT, refreshAfterImport);
    return () => window.removeEventListener(OCR_MODELS_IMPORTED_EVENT, refreshAfterImport);
  }, [refreshEnvironment]);

  async function startSetup() {
    setError("");
    try {
      if (!environment || currentEnvironmentKey.current !== environmentKey || environment.model_download_error) return;
      const expectedUrls = getOcrSetupModelUrls(environment);
      if (!expectedUrls) return;
      setSetup(await setupController.current.start(expectedUrls));
    }
    catch (reason) { setError(sanitizeOcrError(reason instanceof Error ? reason.message : String(reason))); }
  }

  useEffect(() => {
    if (active || restoring) return;
    if (!manualProvider.current || !settings.ocrProviders.some(candidate => candidate.id === providerId)) {
      setProviderId(defaultProvider?.id ?? "");
    }
  }, [settings.ocrProviders, defaultProvider?.id, providerId, active, restoring]);

  useEffect(() => {
    if (pendingConsent && !consentCurrent) setPendingConsent(null);
  }, [pendingConsent, consentCurrent]);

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
      const matches = jobs.filter((candidate) => candidate.inputPath === inputPath && ["rapidocr", "local-ocrmypdf", "legal-skills", "paddleocr", "mineru"].includes(candidate.backend ?? "")
        && ["queued", "running", "completed"].includes(candidate.status)
        && /^(?:\/|[A-Za-z]:[\\/])/.test(candidate.outputPath ?? "")
        && validateOcrRequest({ inputPath, outputPath: candidate.outputPath, providerId: candidate.providerId || "rapidocr" }).valid);
      matches.sort((a, b) => {
        const activeA = a.status === "queued" || a.status === "running";
        const activeB = b.status === "queued" || b.status === "running";
        return Number(activeB) - Number(activeA) || b.createdAt.localeCompare(a.createdAt);
      });
      const selected = matches[0];
      if (selected) {
        setJob(commandJobToOcrJob(selected));
        if (selected.status === "queued" || selected.status === "running") {
          const activeProviderId = selected.backend === "local-ocrmypdf" || selected.backend === "legal-skills"
            ? "rapidocr" : selected.providerId || selected.backend;
          if (activeProviderId) {
            manualProvider.current = true;
            setProviderId(activeProviderId);
          }
        }
      }
      const matchingScans = scans.filter((candidate) => candidate.inputPath === inputPath
        && ["queued", "running", "completed"].includes(candidate.status)
        && /^(?:\/|[A-Za-z]:[\\/])/.test(candidate.outputPath ?? "")
        && validateOcrRequest({ inputPath, outputPath: candidate.outputPath, providerId: "rapidocr" }).valid);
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
    return { inputPath, outputPath: outputPath.trim(), providerId, pageRange: range.trim() || undefined, outputStrategy: "new-layered-pdf" };
  }

  function requestStart() {
    if (!usable || !provider) return;
    if (isCloudProvider(provider)) {
      const notice = createOcrPrivacyNotice({ request: prepareOcrRequest(requestFor(provider.id)), provider });
      setPendingConsent({ request: requestFor(provider.id), notice, binding: consentBinding });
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
    <header><h2 tabIndex={-1} data-workflow-focus="ocr">扫描与 OCR</h2><button type="button" onClick={onClose} aria-label="关闭扫描与 OCR">关闭</button></header>
    <p>{document ? `${document.name} · ${document.pageCount} 页` : "请先打开本地 PDF。"}</p>
    {document && !inputIsAbsolute && <p role="status">此文档没有可验证的本地绝对路径，请从本机重新打开。</p>}
    <label>识别服务<select value={providerId} onChange={(e) => {
      manualProvider.current = true;
      setPendingConsent(null);
      setProviderId(e.currentTarget.value);
    }} disabled={Boolean(active) || restoring}>
      {!providerId && <option value="">请选择识别服务</option>}
      {settings.ocrProviders.map((p) => <option key={p.id} value={p.id}>{p.displayName}{isLocalProvider(p) ? "（本地）" : isConfiguredCloudProvider(p) ? "（联网）" : "（未配置）"}{p.enabled ? "" : "（未启用）"}</option>)}
    </select></label>
    <button type="button" onClick={onSettings}>OCR 服务设置</button>
    {provider && cloud && (!provider.enabled || !isConfiguredCloudProvider(provider)) && <p role="status">已选择 {provider.displayName}，请在 OCR 服务设置中保存有效服务地址及凭据引用后再识别。</p>}
    {provider && cloud && provider.enabled && isConfiguredCloudProvider(provider) && <p role="status">联网识别会把整份 PDF 上传到 {cloudUploadPath(provider)}，由该服务识别后返回新 PDF；原始 PDF 不改。服务需兼容该上传接口。</p>}
    {provider && !cloud && !provider.enabled && <p role="status">请在 OCR 服务设置中选择本机 RapidOCR。</p>}
    {provider && isLocalProvider(provider) && <p role="status">{runtimeReady ? "本机 OCR 环境已就绪。" : "本机 OCR 环境尚未确认就绪。"}<button type="button" disabled={Boolean(active)} onClick={() => void refreshEnvironment()}>重新检查</button></p>}
    {cloud ? <p>联网服务使用其自身的语言配置。</p> : provider && isLocalProvider(provider) && <p>本机 RapidOCR 使用内置中英文模型，识别前自动校正页面方向与轻微倾斜；已有文字层的页面会跳过，全程不离本机。</p>}
    {provider && isLocalProvider(provider) && environment && (!environment.ready || (setup && setup.status !== "idle" && setup.status !== "done")) && <OcrSetupCard environment={environment} setup={setup} onStart={() => void startSetup()} onCancel={() => { void setupController.current.cancel().then(setSetup); }} />}
    <label>识别页码<input value={range} disabled={Boolean(active) || cloud} onChange={(e) => setRange(e.currentTarget.value)} placeholder="留空为全部，例如 1,3-5" /></label>
    {cloud && <p role="status">联网识别总是上传整份文档。只需部分页面时，请先在「页面整理」中提取所选页另存，再对副本识别。</p>}
    {!rangeValid && <p role="alert">请输入文档内的页码或区间，例如 1,3-5。</p>}
    <label>输出新文件路径<input value={outputPath} disabled={!document || Boolean(active)} onChange={(e) => setOutputPath(e.currentTarget.value)} /></label>
    {!outputValid && document && <p role="alert">请输入不同于原文件的 PDF 输出路径。</p>}
    <p>若文件已存在，任务会失败，原文件及已有输出不会被覆盖。</p>
    <section aria-label="扫描裁边">
      <h3 tabIndex={-1} data-workflow-focus="crop">扫描裁边</h3>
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
    {pendingConsent && consentCurrent && provider && <section role="alertdialog" aria-label="联网识别隐私确认" className="reader-ocr-panel__consent">
      <h3>上传前请确认</h3>
      <ul>{pendingConsent.notice.summaryLines.map((line) => <li key={line}>{line}</li>)}</ul>
      <p>请求会携带 Bearer API Key 发送到 {cloudUploadPath(provider)}。请仅对有权上传的材料继续。</p>
      <button type="button" disabled={starting} onClick={() => { if (consentCurrent) void start(pendingConsent.request, pendingConsent.notice); }}>同意并上传</button>
      <button type="button" disabled={starting} onClick={() => setPendingConsent(null)}>暂不上传</button>
    </section>}
    {(starting || job?.status === "queued" || job?.status === "running") && <p role="status">{job?.providerId && job.providerId !== "rapidocr" ? "识别进行中；取消只会停止本机请求，已经上传的内容无法撤回。" : "识别进行中。"}<button type="button" disabled={cancelling || !job || starting} onClick={() => void cancel()}>取消任务</button></p>}
    {job && <div aria-live="polite"><p>任务状态：{({ queued: "排队中", running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消" })[job.status]}</p>
      {job.status === "failed" && <p role="alert">{job.errorMessage || "识别失败，请检查本地 OCR 环境后重试。"}</p>}
      {job.status === "completed" && job.outputPath && <button type="button" onClick={() => onOpen(job.outputPath!)}>打开识别后的 PDF</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </aside>;
}
