import { useState } from "react";
import { isValidDefaultZoom, MAX_DEFAULT_ZOOM, MIN_DEFAULT_ZOOM } from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import type { PdfViewMode, ZoomMode } from "../../../shared/pdf/types";
import type { SectionProps } from "./types";

const viewModeLabels: Record<PdfViewMode, string> = {
  continuous: "连续",
  single: "单页",
  double: "双页",
};

interface ReaderSectionProps extends SectionProps {
  onChange: (next: AppSettings) => void;
}

/** 设置即时应用。清空、输入小数的中间态和越界值只能留在输入框里。 */
export function ReaderSection({ settings, onChange }: ReaderSectionProps) {
  const [invalidDraft, setInvalidDraft] = useState<string | null>(null);

  return (
    <section className="settings-section" aria-label="阅读">
      <h2 className="settings-section__title">阅读</h2>
      <p className="settings-section__hint">以下设置用于新文档。恢复阅读时，优先沿用上次的位置和倍率。</p>
      <label className="settings-field" htmlFor="default-zoom-mode">
        <span>默认缩放模式</span>
        <select id="default-zoom-mode" value={settings.defaultZoomMode}
          onChange={event => onChange({ ...settings, defaultZoomMode: event.currentTarget.value as ZoomMode })}>
          <option value="fit-page">适合整页</option>
          <option value="fit-width">适合宽度</option>
          <option value="custom">固定缩放</option>
        </select>
      </label>
      <p className="settings-section__hint">缩放方式独立于阅读模式。修改下方倍率会切换为固定缩放。</p>

      <label className="settings-field" htmlFor="default-zoom">
        <span>默认缩放（{MIN_DEFAULT_ZOOM} – {MAX_DEFAULT_ZOOM} 倍）</span>
        <input
          aria-describedby="default-zoom-hint"
          aria-invalid={invalidDraft !== null}
          id="default-zoom"
          max={MAX_DEFAULT_ZOOM}
          min={MIN_DEFAULT_ZOOM}
          onBlur={() => setInvalidDraft(null)}
          onChange={(event) => {
            const { value, valueAsNumber } = event.currentTarget;
            if (!isValidDefaultZoom(valueAsNumber)) {
              setInvalidDraft(value);
              return;
            }
            setInvalidDraft(null);
            if (valueAsNumber !== settings.defaultZoom || settings.defaultZoomMode !== "custom") {
              onChange({ ...settings, defaultZoom: valueAsNumber, defaultZoomMode: "custom" });
            }
          }}
          step="0.05"
          type="number"
          value={invalidDraft ?? settings.defaultZoom}
        />
      </label>
      <p aria-live="polite" className="settings-section__hint" id="default-zoom-hint">
        {invalidDraft === null
          ? "输入倍率，例如 0.85 表示 85%。"
          : `请输入 ${MIN_DEFAULT_ZOOM} 到 ${MAX_DEFAULT_ZOOM} 之间的倍率。当前仍为 ${Math.round(settings.defaultZoom * 100)}%。`}
      </p>

      <label className="settings-field" htmlFor="default-view-mode">
        <span>默认阅读模式</span>
        <select
          id="default-view-mode"
          onChange={(event) =>
            onChange({ ...settings, defaultViewMode: event.currentTarget.value as PdfViewMode })
          }
          value={settings.defaultViewMode}
        >
          {(Object.keys(viewModeLabels) as PdfViewMode[]).map((viewMode) => (
            <option key={viewMode} value={viewMode}>
              {viewModeLabels[viewMode]}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}
