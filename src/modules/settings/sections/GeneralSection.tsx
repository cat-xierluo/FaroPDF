import { FileText, X } from "../../../components/layout/MatrixIcons";
import { useState } from "react";
import type {
  AppSettings,
  AppThemePreference,
  DefaultSavePolicy,
  PageNumberIndicator,
  PdfOpenMode,
  RecentPdfFile,
} from "../../../shared/settings/types";
import { useI18n } from "../../../shared/i18n/useI18n";
import type { SectionProps } from "./types";

export interface ReaderSettingsActions {
  openRecent: (file: RecentPdfFile) => void;
  removeRecent: (file: RecentPdfFile) => void;
  clearRecent: () => void;
}

interface GeneralSectionProps extends SectionProps {
  readerActions?: ReaderSettingsActions;
  /** 受控变更：直接触发 settings 草稿更新。 */
  onChange: (next: AppSettings) => void;
}

/** 单文档入口只展示已经接通的选项，旧工作台仍能读写原偏好。 */
export function GeneralSection({ settings, onChange, readerActions }: GeneralSectionProps) {
  const dict = useI18n();
  const [pendingSaveDir, setPendingSaveDir] = useState(settings.defaultSaveDirectory ?? "");
  const [pendingPdfViewer, setPendingPdfViewer] = useState(settings.defaultPdfViewer ?? "");

  function updateSavePolicy(policy: DefaultSavePolicy) {
    onChange({ ...settings, defaultSavePolicy: policy });
  }

  function updateThemePreference(themePreference: AppThemePreference) {
    onChange({ ...settings, themePreference });
  }

  function commitSaveDirectory() {
    const trimmed = pendingSaveDir.trim();
    onChange({
      ...settings,
      defaultSaveDirectory: trimmed.length === 0 ? undefined : trimmed,
    });
  }

  function commitPdfViewer() {
    const trimmed = pendingPdfViewer.trim();
    onChange({
      ...settings,
      defaultPdfViewer: trimmed.length === 0 ? undefined : trimmed,
    });
  }

  function updatePdfOpenMode(mode: PdfOpenMode) {
    onChange({ ...settings, pdfOpenMode: mode });
  }

  function updateResumeLastPage(value: boolean) {
    onChange({ ...settings, resumeLastPage: value });
  }

  function updatePageNumberIndicator(indicator: PageNumberIndicator) {
    onChange({ ...settings, pageNumberIndicator: indicator });
  }

  return (
    <section className="settings-section" aria-label={dict.settings.general.title}>
      <h2 className="settings-section__title">{dict.settings.general.title}</h2>
      <p className="settings-section__hint">{readerActions ? dict.settings.general.readingHint : dict.settings.general.hint}</p>

      <label className="settings-field" htmlFor="app-language">
        <span>{settings.language === "en" ? "Interface language" : "界面语言"}</span>
        <select id="app-language" value={settings.language}
          onChange={event => onChange({ ...settings, language: event.currentTarget.value === "en" ? "en" : "zh-CN" })}>
          <option value="zh-CN">简体中文</option>
          <option value="en">English</option>
        </select>
      </label>

      <label className="settings-field">
        <span>{settings.language === "en" ? "Show release log after an update" : "更新后显示版本简报"}</span>
        <input type="checkbox" checked={settings.showReleaseLog !== false}
          onChange={event => onChange({ ...settings, showReleaseLog: event.currentTarget.checked })}/>
      </label>

      <label className="settings-field" htmlFor="theme-preference">
        <span>{dict.settings.general.theme}</span>
        <select
          id="theme-preference"
          onChange={(event) => updateThemePreference(event.currentTarget.value as AppThemePreference)}
          value={settings.themePreference}
        >
          {(Object.keys(dict.settings.themeOptions) as AppThemePreference[]).map((themePreference) => (
            <option key={themePreference} value={themePreference}>
              {dict.settings.themeOptions[themePreference]}
            </option>
          ))}
        </select>
      </label>

      {!readerActions && (
        <>
          <label className="settings-field" htmlFor="default-save-policy">
            <span>{dict.settings.general.savePolicy}</span>
            <select
              id="default-save-policy"
              onChange={(event) => updateSavePolicy(event.currentTarget.value as DefaultSavePolicy)}
              value={settings.defaultSavePolicy}
            >
              {(Object.keys(dict.settings.savePolicyOptions) as DefaultSavePolicy[]).map((policy) => (
                <option key={policy} value={policy}>
                  {dict.settings.savePolicyOptions[policy]}
                </option>
              ))}
            </select>
          </label>

          <label className="settings-field" htmlFor="default-save-directory">
            <span>{dict.settings.general.saveDirectory}</span>
            <input
              id="default-save-directory"
              onBlur={commitSaveDirectory}
              onChange={(event) => setPendingSaveDir(event.currentTarget.value)}
              placeholder={dict.settings.general.saveDirectoryPlaceholder}
              type="text"
              value={pendingSaveDir}
            />
          </label>

          <label className="settings-field" htmlFor="default-document-author">
            <span>{dict.settings.general.documentAuthor}</span>
            <input
              id="default-document-author"
              onChange={(event) => onChange({ ...settings, documentAuthor: event.currentTarget.value })}
              placeholder={dict.settings.general.documentAuthorPlaceholder}
              type="text"
              value={settings.documentAuthor ?? ""}
            />
          </label>

          <label className="settings-field" htmlFor="default-pdf-viewer">
            <span>{dict.settings.general.defaultPdfViewer}</span>
            <input
              id="default-pdf-viewer"
              onBlur={commitPdfViewer}
              onChange={(event) => setPendingPdfViewer(event.currentTarget.value)}
              placeholder={dict.settings.general.defaultPdfViewerPlaceholder}
              type="text"
              value={pendingPdfViewer}
            />
          </label>

          <label className="settings-field" htmlFor="pdf-open-mode">
            <span>{dict.settings.general.pdfOpenMode}</span>
            <select
              id="pdf-open-mode"
              onChange={(event) => updatePdfOpenMode(event.currentTarget.value as PdfOpenMode)}
              value={settings.pdfOpenMode}
            >
              {(Object.keys(dict.settings.pdfOpenModeOptions) as PdfOpenMode[]).map((mode) => (
                <option key={mode} value={mode}>
                  {dict.settings.pdfOpenModeOptions[mode]}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      <label className="settings-field" htmlFor="resume-last-page">
        <span>{dict.settings.general.resumeLastPage}</span>
        <input
          checked={settings.resumeLastPage}
          id="resume-last-page"
          onChange={(event) => updateResumeLastPage(event.currentTarget.checked)}
          type="checkbox"
        />
      </label>

      <label className="settings-field" htmlFor="page-number-indicator">
        <span>{dict.settings.general.pageNumberIndicator}</span>
        <select
          id="page-number-indicator"
          onChange={(event) => updatePageNumberIndicator(event.currentTarget.value as PageNumberIndicator)}
          value={settings.pageNumberIndicator}
        >
          {(Object.keys(dict.settings.pageNumberIndicatorOptions) as PageNumberIndicator[]).map((indicator) => (
            <option key={indicator} value={indicator}>
              {dict.settings.pageNumberIndicatorOptions[indicator]}
            </option>
          ))}
        </select>
      </label>

      <section className="settings-recent" aria-label={dict.settings.general.recentSection}>
        <div className="settings-recent__heading">
          <h3>{dict.settings.general.recentSection}</h3>
          {readerActions && settings.recentFiles.length > 0 && (
            <button className="settings-action-button settings-recent__clear" type="button" onClick={readerActions.clearRecent}>
              {dict.welcome.clearRecent}
            </button>
          )}
        </div>
        {settings.recentFiles.length === 0 ? (
          <p className="settings-section__empty">{dict.settings.general.recentEmpty}</p>
        ) : (
          <ul className="settings-recent__list">
            {settings.recentFiles.map((file) => readerActions ? (
              <li className="settings-recent__row" key={file.path}>
                <button
                  className="settings-action-button settings-recent__open"
                  type="button"
                  title={file.name}
                  onClick={() => readerActions.openRecent(file)}
                >
                  <FileText size={16} aria-hidden="true" />
                  <span className="settings-recent__name">{file.name}</span>
                  <span className="settings-recent__meta">
                    {file.lastPage
                      ? dict.welcome.lastPage(file.lastPage)
                      : file.lastOpenedAt.slice(0, 10)}
                  </span>
                </button>
                <button
                  className="settings-action-button settings-recent__remove"
                  aria-label={dict.welcome.removeRecent(file.name)}
                  onClick={() => readerActions.removeRecent(file)}
                  type="button"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            ) : (
              <li className="settings-recent__item" key={file.path}>
                <span className="settings-recent__name">{file.name}</span>
                <span className="settings-recent__meta">
                  {file.lastOpenedAt}
                  {typeof file.lastPage === "number" ? ` · 第 ${file.lastPage} 页` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
