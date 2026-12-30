import { useRef, type ChangeEvent, type CSSProperties, type DragEvent } from "react";
import { FileText } from "./MatrixIcons";
import { useI18n } from "../../shared/i18n/useI18n";
import "./ReaderLoadingScreen.css";

/**
 * ISS-RDR-05：loading 屏（大文件打开反馈）。
 *
 * reader.status=loading（或 open coordinator 读取路径阶段）时渲染，替代旧的
 * 「loading 走 Welcome 空态」行为。四要素（任务卡验收 2）：
 * - 文件名（loadingFileName / 协调器读取阶段的路径名）；
 * - 阶段（读取文件 / 解析文档，reader.state.loadingStage）；
 * - 取消（onCancel → OpenDocumentCoordinator.cancel，真实销毁在途 loadingTask）；
 * - 替换入口（「选择其他文件」按钮 + 隐藏 input + drop zone → 新 open 抢占旧请求）。
 */
export interface ReaderLoadingScreenProps {
  onChooseFile?: () => void;
  /** 正在打开的文件名。 */
  fileName: string;
  /** 加载阶段（读取源字节 / PDF.js 解析）。 */
  stage: "reading" | "parsing";
  /** 用户点击「取消」时回调（接 OpenDocumentCoordinator.cancel）。 */
  onCancel?: () => void;
  /** 用户通过「选择其他文件」/ drop zone 选择文件时回调（替换本次打开）。 */
  onOpenFile?: (file: File) => void | Promise<unknown>;
}

const fileInputStyle: CSSProperties = {
  height: 1,
  opacity: 0,
  position: "absolute",
  width: 1,
};

export function ReaderLoadingScreen({ fileName, stage, onCancel, onOpenFile, onChooseFile }: ReaderLoadingScreenProps) {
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

  const stageText = stage === "parsing" ? dict.readerLoading.stageParsing : dict.readerLoading.stageReading;

  return (
    <main className="reader" aria-label="PDF 阅读区">
      <section
        aria-live="polite"
        className="reader-loading"
        data-testid="reader-loading-screen"
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        role="status"
      >
        <span className="reader-loading__icon" aria-hidden="true">
          <FileText size={40} />
        </span>
        <span className="reader-loading__spinner" aria-hidden="true" data-testid="reader-loading-spinner" />
        <h2 className="reader-loading__title">
          {dict.readerLoading.title}「<span data-testid="reader-loading-file-name">{fileName}</span>」
        </h2>
        <p className="reader-loading__stage" data-testid="reader-loading-stage">
          {stageText}
        </p>
        <input
          ref={fileInputRef}
          tabIndex={-1}
          accept="application/pdf,.pdf"
          aria-label={dict.readerLoading.fileInputAria}
          data-testid="reader-loading-file-input"
          disabled={!onOpenFile}
          onChange={handleFileChange}
          style={fileInputStyle}
          type="file" multiple
        />
        <div className="reader-loading__actions">
          <button
            className="reader-loading__cancel"
            data-testid="reader-loading-cancel"
            disabled={!onCancel}
            onClick={() => onCancel?.()}
            type="button"
          >
            {dict.readerLoading.cancelButton}
          </button>
          <button
            className="reader-loading__replace"
            data-testid="reader-loading-replace"
            disabled={!onOpenFile}
            onClick={onChooseFile ?? (() => fileInputRef.current?.click())}
            type="button"
          >
            {dict.readerLoading.replaceButton}
          </button>
        </div>
        <p className="reader-loading__hint">{dict.readerLoading.dropHint}</p>
      </section>
    </main>
  );
}
