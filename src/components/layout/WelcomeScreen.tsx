import { useRef, type ChangeEvent, type CSSProperties, type DragEvent } from "react";
import { FileText, FolderOpen, X } from "./MatrixIcons";
import { MatrixBook } from "./MatrixBook";
import type { RecentPdfFile } from "../../shared/settings/types";
import { useI18n } from "../../shared/i18n/useI18n";
import "./WelcomeScreen.css";

/**
 * ISS-NEW-G（Wave 3 W1 / 2026-06-22 收口）：Welcome 屏（无 PDF 空态）。
 *
 * 第一阶段只承担打开/拖入当前 PDF 与最近文件；转换属于冻结 surface，不渲染占位。
 *
 * 2026-06-22 收口：所有用户可见字符串从 useI18n() 字典查表，支持 zh-CN / en 切换。
 */

export interface WelcomeScreenProps {
  onChooseFile?: () => void;
  /** 最近文件列表（来自 settings.recentFiles）。空数组时隐藏「最近」段。 */
  recentFiles: RecentPdfFile[];
  /** 用户通过「选择文件」按钮 / drop zone 选中或拖入文件时回调。 */
  onOpenFile?: (file: File) => void | Promise<unknown>;
  /** 用户点击最近记录时通过原生路径打开文件。 */
  onOpenRecent?: (entry: RecentPdfFile) => void;
  /**
   * ISS-RDR-05：用户点击缩略图角标 × 时回调（单条移除该最近文件；
   * 失效路径不点击也能直接清掉，不必先撞一次打开失败）。
   */
  onRemoveRecent?: (entry: RecentPdfFile) => void;
  /** 用户点击「清除最近」时回调。 */
  onClearRecent?: () => void;
}

const fileInputStyle: CSSProperties = {
  height: 1,
  opacity: 0,
  pointerEvents: "none",
  position: "absolute",
  width: 1,
};

/** Welcome 屏最近文件区最大展示数量 */
const RECENT_PREVIEW_LIMIT = 5;

export function WelcomeScreen({
  onChooseFile,
  recentFiles,
  onOpenFile,
  onOpenRecent,
  onRemoveRecent,
  onClearRecent,
}: WelcomeScreenProps) {
  const dict = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void onOpenFile?.(file);
      event.target.value = "";
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const file = Array.from(event.dataTransfer.files).find(
      (droppedFile) =>
        droppedFile.type === "application/pdf" || droppedFile.name.toLowerCase().endsWith(".pdf"),
    );
    if (file) {
      void onOpenFile?.(file);
    }
  }

  const visibleRecent = recentFiles.slice(0, RECENT_PREVIEW_LIMIT);
  const hasRecent = visibleRecent.length > 0;

  return (
    <section className="welcome" aria-label="Welcome 屏" onDragOver={(event) => event.preventDefault()} onDrop={handleDrop}>
      {/* 主入口：drop zone + 选择文件。 */}
      <section
        className="welcome__dropzone"
        aria-label={dict.welcome.openDocument}
        data-testid="welcome-dropzone"
      >
        <input
          ref={fileInputRef}
          tabIndex={-1}
          accept="application/pdf,.pdf"
          aria-label={dict.welcome.fileInputAria}
          data-testid="welcome-file-input"
          onChange={handleFileChange}
          style={fileInputStyle}
          type="file" multiple
        />
        <MatrixBook />
        <h2 className="welcome__wordmark" lang="en">Faro<span>PDF</span></h2>
        <p className="welcome__dropzone-hint">{dict.welcome.dropHint}</p>
        <button
          className="welcome__primary-button"
          data-testid="welcome-choose-file"
          onClick={onChooseFile ?? (() => fileInputRef.current?.click())}
          type="button"
        >
          <FolderOpen aria-hidden="true" size={17} />
          {dict.welcome.chooseFile}
          <kbd aria-hidden="true">{/Mac/.test(navigator.platform) ? "⌘O" : "Ctrl O"}</kbd>
        </button>
      </section>

      {/* 最近记录只展示已保存的名称与页码，不在欢迎页自动打开文件生成预览。 */}
      {hasRecent ? (
        <section className="welcome__recent" aria-label={dict.welcome.recentSection}>
          <header className="welcome__recent-header">
            <h3 className="welcome__recent-title">{dict.welcome.recentSection}</h3>
            <button
              className="welcome__recent-clear"
              data-testid="welcome-clear-recent"
              onClick={onClearRecent}
              type="button"
            >
              {dict.welcome.clearRecent}
            </button>
          </header>
          <ul className="welcome__recent-grid" data-testid="welcome-recent-grid">
            {visibleRecent.map((entry) => (
              <li key={entry.path} className="welcome-recent-tile">
                <button
                  className="welcome-recent-tile__button"
                  data-testid="welcome-recent-tile"
                  data-recent-path={entry.path}
                  onClick={() => onOpenRecent?.(entry)}
                  type="button"
                >
                  <FileText size={21} aria-hidden="true" />
                  <span className="welcome-recent-tile__name" title={entry.path}>
                    {entry.name || entry.path.split(/[\\/]/).pop()}
                  </span>
                  {entry.lastPage ? <span className="welcome-recent-tile__position">{dict.welcome.lastPage(entry.lastPage)}</span> : null}
                </button>
                {onRemoveRecent ? (
                  <button
                    aria-label={dict.welcome.removeRecent(entry.name)}
                    className="welcome-recent-tile__remove"
                    data-testid="welcome-recent-remove"
                    onClick={() => onRemoveRecent(entry)}
                    type="button"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
