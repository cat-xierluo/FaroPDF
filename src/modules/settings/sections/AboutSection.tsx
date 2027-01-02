import { useEffect, useMemo, useRef, useState } from "react";
import { readAppMetadata } from "../../../shared/app/metadata";
import {
  createTauriUpdateClient,
  type AppUpdateClient,
  type AppUpdateProgress,
  type AppUpdateStatus,
} from "../../../shared/update";
import type { SectionProps } from "./types";
import { copyFeedback, feedbackIssueUrl, feedbackMarkdown, openFeedbackDraft, saveFeedback } from "./aboutFeedback";
import "./AboutSection.css";

// Vite 在构建时把 PNG 资源处理为 URL 字符串；该文件位于 src-tauri 目录，
// 但 vite/client 类型声明覆盖了所有图片导入。
import appIconUrl from "../../../../src-tauri/icons/128x128.png";

export interface AboutSectionProps extends SectionProps {
  onOpenReleaseLog?: () => void;
  /**
   * 可选依赖：让测试可以注入 mock client（参见 AboutSection.test.tsx）。
   * 生产路径不传，组件内部用 `createTauriUpdateClient()` 兜底。
   */
  updateClient?: AppUpdateClient;
}

interface AvailableState {
  availableVersion: string;
  currentVersion: string;
  releaseNotes?: string;
}

const STATUS_LABELS: Record<AppUpdateStatus, string> = {
  idle: "未检查",
  checking: "正在检查更新…",
  latest: "已是最新版本",
  available: "检测到新版本",
  downloading: "正在下载更新…",
  downloaded: "更新已下载",
  installing: "正在安装更新…",
  unsupported: "当前环境不支持自动更新",
  error: "检查更新失败",
  fallback: "正在回退到完整安装…",
};

/**
 * 「关于」section：app icon、版本号、官网 / GitHub 链接、检查更新按钮、作者卡。
 *
 * ISS-021：检查更新按钮接 `tauri-plugin-updater`（via `createTauriUpdateClient`）；
 * 仅在 Tauri WebView 内 + 端点已配置时才允许进入「检查 → 下载 → 安装」流程。
 *
 * ISS-021 follow-up（DEC-056）：`autoUpdateCheck` 设置项在 About 挂载时按值决定
 * 是否自动调 `checkForAppUpdate`；手动按钮始终可用。`AppSettings.autoUpdateCheck`
 * 默认 `true`；切换通过 `onChange` 走 SettingsPanel → App 实时持久化。
 */
export function AboutSection({ settings, onChange, updateClient, onOpenReleaseLog }: AboutSectionProps) {
  const metadata = readAppMetadata();
  const [status, setStatus] = useState<AppUpdateStatus>("idle");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [available, setAvailable] = useState<AvailableState | null>(null);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackCopied, setFeedbackCopied] = useState(false);
  const feedbackPending = useRef(false);

  // 组件内默认 client 用 useMemo 缓存；测试可通过 props 注入 mock 覆盖。
  const client = useMemo<AppUpdateClient>(
    () => updateClient ?? createTauriUpdateClient(),
    [updateClient],
  );

  // 防止组件卸载后 setState（在 user 点击 check 后快速切走 section）。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ISS-021 follow-up（DEC-056）：About 首次挂载时按 `autoUpdateCheck` 决定是否
  // 自动跑一次 `checkForAppUpdate`。用 ref 做一次性 guard，避免 React 18+ strict
  // mode 下的双调用或后续 settings 变更触发重复检查。仅在 mount 时评估一次；
  // 运行期切到 true 仍以手动按钮触发，符合「mount 时自动检查 / 手动按钮始终可用」
  // 的契约。
  const autoCheckTriggeredRef = useRef(false);
  useEffect(() => {
    if (autoCheckTriggeredRef.current) {
      return;
    }
    autoCheckTriggeredRef.current = true;
    if (settings.autoUpdateCheck) {
      void handleCheckUpdate();
    }
  }, []);

  function handleAutoUpdateToggle(next: boolean) {
    onChange({ ...settings, autoUpdateCheck: next });
  }

  function setSafeStatus(next: AppUpdateStatus, detail: string | null = null) {
    if (!mountedRef.current) {
      return;
    }
    setStatus(next);
    setStatusDetail(detail);
  }

  async function handleCheckUpdate() {
    if (isWorking) {
      return;
    }
    setIsWorking(true);
    setSafeStatus("checking");
    setProgress(null);
    try {
      const outcome = await client.checkForAppUpdate();
      if (!mountedRef.current) {
        return;
      }
      switch (outcome.kind) {
        case "latest":
          setAvailable(null);
          setSafeStatus("latest", `当前版本 ${outcome.currentVersion}`);
          break;
        case "available":
          setAvailable({
            availableVersion: outcome.availableVersion,
            currentVersion: outcome.currentVersion,
            releaseNotes: outcome.releaseNotes,
          });
          setSafeStatus(
            "available",
            `可从 ${outcome.currentVersion} 升级到 ${outcome.availableVersion}`,
          );
          break;
        case "unsupported":
          setAvailable(null);
          setSafeStatus("unsupported", outcome.reason);
          break;
        case "error":
          setAvailable(null);
          setSafeStatus("error", outcome.message);
          break;
      }
    } catch (error) {
      setSafeStatus("error", error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) {
        setIsWorking(false);
      }
    }
  }

  async function handleInstallUpdate() {
    if (isWorking) {
      return;
    }
    setIsWorking(true);
    setSafeStatus("downloading");
    setProgress({ downloadedBytes: 0 });
    try {
      const result = await client.downloadAndInstallUpdate((p) => {
        if (mountedRef.current) {
          setProgress(p);
        }
      });
      if (!mountedRef.current) {
        return;
      }
      switch (result.kind) {
        case "installed":
          setSafeStatus("downloaded", "更新已下载，请按系统提示重启应用。");
          break;
        case "cancelled":
          setSafeStatus("available", "已取消安装。");
          break;
        case "error":
          setSafeStatus("error", result.message);
          break;
        case "fallback":
          setSafeStatus("fallback", result.message);
          break;
      }
    } catch (error) {
      setSafeStatus("error", error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current) {
        setIsWorking(false);
      }
    }
  }

  async function handleFeedback(action: "issue" | "save") {
    if (!feedback.trim() || feedbackPending.current) return;
    feedbackPending.current = true;
    setFeedbackBusy(true);
    setFeedbackMessage("");
    setFeedbackCopied(false);
    const markdown = feedbackMarkdown(feedback, metadata.version);
    try {
      if (action === "issue") {
        try {
          await copyFeedback(markdown);
        } catch {
          if (mountedRef.current) setFeedbackMessage("复制失败，您可以另存为 Markdown 或手动复制文本。未请求打开 GitHub。");
          return;
        }
        // Do not open a new window after the user has left this section.
        if (!mountedRef.current) return;
        setFeedbackCopied(true);
        try {
          await openFeedbackDraft(metadata.version);
          if (mountedRef.current) setFeedbackMessage("反馈已复制，已请求打开 GitHub 草稿。请粘贴、核对后自行提交。");
        } catch {
          if (mountedRef.current) setFeedbackMessage("反馈已复制；无法打开 GitHub 草稿，请点击下方链接或另存为 Markdown。");
        }
      } else {
        const result = await saveFeedback(markdown);
        if (mountedRef.current) setFeedbackMessage(result === "saved" ? "Markdown 已另存。" : result === "download" ? "已请求下载 Markdown，请检查浏览器下载记录。" : "已取消另存，反馈仍保留。");
      }
    } catch {
      if (mountedRef.current) setFeedbackMessage("另存失败，反馈仍保留，请重试或手动复制文本。");
    } finally {
      feedbackPending.current = false;
      if (mountedRef.current) setFeedbackBusy(false);
    }
  }

  const showInstallButton = status === "available" && available !== null;
  const showFallbackLink = status === "fallback";
  const checkButtonDisabled = isWorking || status === "checking" || status === "downloading";
  const progressText = renderProgress(progress);

  return (
    <section className="settings-section about-section" aria-label="关于">
      <h2 className="settings-section__title">关于</h2>
      <div className="about-product" data-testid="about-app">
        <img alt="FaroPDF 应用图标" className="about-product__icon" height={54} src={appIconUrl} width={54} />
        <div className="about-product__identity">
          <h3>{metadata.name}</h3>
          <p className="settings-section__hint">{metadata.description?.trim() || "独立 PDF 阅读器，用于日常阅读、批注、OCR 与页面整理。"}</p>
        </div>
      </div>

      <div className="about-info-panel" data-testid="about-info-panel" aria-label="应用版本与更新">
        <div className="about-info-row">
          <span className="about-info-label">版本</span>
          <code className="about-version">{metadata.version}</code>
        </div>
        <div className="about-info-row about-info-row--update">
          <span className="about-info-label">更新</span>
          <div className="about-update-content">
            <div className="about-update-status" role="status" aria-live="polite">
              <span data-status={status}>{STATUS_LABELS[status]}</span>
              {statusDetail && <small>{statusDetail}</small>}
              {progressText && <small>{progressText}</small>}
            </div>
            <div className="about-update-actions">
              <label className="about-auto-toggle" data-testid="about-auto-update-toggle" htmlFor="auto-update-check">
                <input checked={settings.autoUpdateCheck} id="auto-update-check" onChange={(event) => handleAutoUpdateToggle(event.currentTarget.checked)} type="checkbox" />
                <span>自动检查更新</span>
              </label>
              <button className="settings-action-button about-check-primary" data-testid="about-check-update" disabled={checkButtonDisabled} onClick={handleCheckUpdate} type="button">
                {status === "checking" ? "正在检查更新…" : "检查更新"}
              </button>
              {showInstallButton && <button className="settings-action-button" data-testid="about-install-update" disabled={isWorking} onClick={handleInstallUpdate} type="button">下载并安装</button>}
            </div>
            {showFallbackLink && <a className="about-link" data-testid="about-fallback-releases-link" href="https://github.com/cat-xierluo/FaroPDF/releases" rel="noreferrer" target="_blank">去 GitHub Releases 手动下载</a>}
            <small className="about-update-hint">开启后进入关于页时自动检查；关闭后仅手动检查，切换实时保存。</small>
          </div>
        </div>
      </div>

      <nav className="about-links" data-testid="about-links" aria-label="产品链接">
        {metadata.homepage && <a className="about-link" href={metadata.homepage} rel="noreferrer" target="_blank">官网</a>}
        {metadata.repositoryUrl && <a className="about-link" href={metadata.repositoryUrl} rel="noreferrer" target="_blank">GitHub 仓库</a>}
        {onOpenReleaseLog && <button className="about-link" type="button" onClick={onOpenReleaseLog}>索拉里斯星·值班记录</button>}
      </nav>

      <section className="about-feedback" data-testid="about-feedback" aria-labelledby="about-feedback-title">
        <h3 id="about-feedback-title">使用反馈</h3>
        <p id="about-feedback-hint">请勿填写案件材料、个人信息或密钥。只复制或另存您输入的文本及应用版本；GitHub 草稿不自动提交。</p>
        <textarea aria-label="反馈内容" aria-describedby="about-feedback-hint" placeholder="描述遇到的问题、复现步骤或改进建议…" rows={3} maxLength={10000} value={feedback} disabled={feedbackBusy} onChange={(event) => { setFeedback(event.currentTarget.value); setFeedbackMessage(""); setFeedbackCopied(false); }} />
        <div className="about-feedback-actions">
          <button className="settings-action-button" type="button" disabled={feedbackBusy || !feedback.trim()} onClick={() => void handleFeedback("issue")}>复制并打开 issue</button>
          <button className="settings-action-button" type="button" disabled={feedbackBusy || !feedback.trim()} onClick={() => void handleFeedback("save")}>另存为 Markdown</button>
        </div>
        {feedbackMessage && <p className="about-feedback-message" role="status">{feedbackMessage}</p>}
        {feedbackCopied && <a className="about-link" href={feedbackIssueUrl(metadata.version)} rel="noreferrer" target="_blank">手动打开 GitHub 草稿</a>}
      </section>

      <footer className="about-footer" data-testid="about-author">
        <span>作者：{metadata.authorName || "作者信息未配置"}</span>
        <a className="about-link" href="https://github.com/cat-xierluo" rel="noreferrer" target="_blank">GitHub</a>
        <a className="about-link" href="https://github.com/cat-xierluo/FaroPDF/blob/main/src/assets/wechat-qrcode.png" rel="noreferrer" target="_blank">微信公众号</a>
      </footer>
    </section>
  );
}

function renderProgress(progress: AppUpdateProgress | null): string | null {
  if (!progress) {
    return null;
  }
  if (typeof progress.totalBytes === "number" && progress.totalBytes > 0) {
    const percent = Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100));
    return `${percent}% · ${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`;
  }
  return formatBytes(progress.downloadedBytes);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
