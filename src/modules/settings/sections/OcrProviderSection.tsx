import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import type { OcrProviderConfig } from "../../../shared";
import { sanitizeApiKeyRefForStorage } from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import type { SectionProps } from "./types";

interface OcrProviderSectionProps extends SectionProps {
  onChange: (next: AppSettings) => void;
}

/**
 * 「OCR provider」section：默认后端、联网确认开关、provider 启用 / 禁
 * 用、网络 provider 的 endpoint + apiKeyRef。所有变更走 onChange 提交草稿。
 */
export function OcrProviderSection({ settings, onChange }: OcrProviderSectionProps) {
  const [pendingApiKeyRefs, setPendingApiKeyRefs] = useState<Record<string, string>>({});
  const [pendingSecrets, setPendingSecrets] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [keyMessage, setKeyMessage] = useState("");
  const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const latest = useRef(settings);
  latest.current = settings;

  async function saveProviderKey(providerId: string) {
    if (savingKey || !desktop || !pendingSecrets[providerId]?.trim()) return;
    setSavingKey(providerId); setKeyMessage("");
    try {
      const apiKeyRef = await invoke<string>("store_ocr_provider_key", {providerId, secret: pendingSecrets[providerId].trim()});
      if (apiKeyRef !== `keychain:${providerId}:configured`) throw Error("Invalid credential reference");
      onChange({ ...latest.current, ocrProviders: latest.current.ocrProviders.map(p => p.id === providerId ? { ...p, apiKeyRef } : p) });
      setKeyMessage("已保存到本机钥匙串。");
    } catch { setKeyMessage("无法保存到系统钥匙串，请检查访问权限。"); }
    finally {
      setPendingSecrets(previous => ({ ...previous, [providerId]: "" }));
      setSavingKey(null);
    }
  }

  const defaultProvider = settings.defaultOcrProviderId ?? settings.ocrProviders[0]?.id ?? "";

  function updateSettings(patch: Partial<AppSettings>) {
    onChange({ ...settings, ...patch });
  }

  function updateProvider(providerId: string, patch: Partial<OcrProviderConfig>) {
    onChange({
      ...settings,
      ocrProviders: settings.ocrProviders.map((provider) =>
        provider.id === providerId ? { ...provider, ...patch } : provider,
      ),
    });
  }

  function commitApiKeyRef(providerId: string) {
    const pendingValue = pendingApiKeyRefs[providerId]?.trim();
    if (!pendingValue) {
      return;
    }
    updateProvider(providerId, {
      apiKeyRef: sanitizeApiKeyRefForStorage(pendingValue),
    });
    setPendingApiKeyRefs((current) => ({
      ...current,
      [providerId]: "",
    }));
  }

  return (
    <section className="settings-section" aria-label="OCR provider">
      <h2 className="settings-section__title">OCR 服务与 API 配置</h2>
      <p className="settings-section__hint">配置本地识别与联网服务。可通过系统钥匙串保存密钥，也可填写环境变量或钥匙串引用；联网执行须在传输范围、安全输出与取消校验完成后开放。</p>

      <label className="settings-field" htmlFor="default-ocr-provider">
        <span>默认 OCR 后端</span>
        <select
          id="default-ocr-provider"
          onChange={(event) => updateSettings({ defaultOcrProviderId: event.currentTarget.value })}
          value={defaultProvider}
        >
          {settings.ocrProviders.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.displayName}
            </option>
          ))}
        </select>
      </label>

      <label className="settings-row" htmlFor="network-ocr-confirmation">
        <input
          checked={settings.requireNetworkOcrConfirmation}
          id="network-ocr-confirmation"
          onChange={(event) =>
            updateSettings({ requireNetworkOcrConfirmation: event.currentTarget.checked })
          }
          type="checkbox"
        />
        <span>联网 OCR 需要确认</span>
      </label>

      <div className="settings-list" aria-label="OCR provider 列表">
        {settings.ocrProviders.map((provider) => (
          <div className="settings-list__row" key={provider.id}>
            <label htmlFor={`${provider.id}-enabled`}>
              <input
                checked={provider.enabled}
                id={`${provider.id}-enabled`}
                onChange={(event) => updateProvider(provider.id, { enabled: event.currentTarget.checked })}
                type="checkbox"
              />
              <span>启用 {provider.displayName}</span>
            </label>
            <span>{provider.requiresNetworkConsent ? "联网" : "本地"}</span>
            <span>{provider.enabled ? "已启用" : "未启用"}</span>
          </div>
        ))}
      </div>

      {settings.ocrProviders
        .filter((provider) => provider.requiresNetworkConsent)
        .map((provider) => (
          <section aria-label={`${provider.displayName} 配置`} key={provider.id} className="settings-provider-config">
            <h3>{provider.displayName}</h3>
            <label className="settings-field" htmlFor={`${provider.id}-endpoint`}>
              <span>{provider.displayName} Endpoint</span>
              <input
                id={`${provider.id}-endpoint`}
                onChange={(event) => updateProvider(provider.id, { endpoint: event.currentTarget.value })}
                placeholder={
                  provider.id === "paddleocr"
                    ? "自部署 aistudio app URL（https://aistudio.baidu.com/paddleocr/task）"
                    : "https://ocr.example/api"
                }
                type="url"
                value={provider.endpoint ?? ""}
              />
            </label>
            <label className="settings-field" htmlFor={`${provider.id}-api-key-ref`}>
              <span>{provider.displayName} API Key 引用</span>
              <input
                autoComplete="off"
                id={`${provider.id}-api-key-ref`}
                onBlur={() => commitApiKeyRef(provider.id)}
                onChange={(event) => {
                  const nextValue = event.currentTarget.value;
                  setPendingApiKeyRefs((current) => ({
                    ...current,
                    [provider.id]: nextValue,
                  }));
                }}
                placeholder={provider.apiKeyRef || "env:OCR_API_KEY 或 keychain:providerId:keyName"}
                type="password"
                value={pendingApiKeyRefs[provider.id] ?? ""}
              />
            </label>
            {desktop && (provider.id === "paddleocr" || provider.id === "mineru") && <>
              <label className="settings-field">
                <span>{provider.displayName} API Key（存入钥匙串）</span>
                <input type="password" autoComplete="new-password" disabled={!!savingKey}
                  value={pendingSecrets[provider.id] ?? ""}
                  onChange={(event) => {
                    const nextValue = event.currentTarget.value;
                    setPendingSecrets(previous => ({ ...previous, [provider.id]: nextValue }));
                  }}/>
              </label>
              <button type="button" disabled={!!savingKey || !pendingSecrets[provider.id]?.trim()}
                onClick={() => void saveProviderKey(provider.id)}>保存到钥匙串</button>
            </>}
          </section>
        ))}
      {settings.ocrProviders.some((provider) => provider.type === "rapidocr") && <section aria-label="本机识别模块" className="settings-provider-config">
        <h3>本机识别模块</h3>
        <p>RapidOCR 在本机离线识别，首次使用时在「扫描与 OCR」面板下载运行库与模型（只下载一次）。PaddleOCR / MinerU 为可选的联网接口，走兼容的 HTTP 上传接口。</p>
        <label className="settings-field" htmlFor="ocr-model-dir">
          <span>模型目录</span>
          <input id="ocr-model-dir" onChange={(event) => updateSettings({ ocrModelDir: event.currentTarget.value })} placeholder="默认：应用数据目录/ocr/models" value={settings.ocrModelDir ?? ""} />
        </label>
        <label className="settings-field" htmlFor="ocr-python-path">
          <span>Python 3 解释器（高级）</span>
          <input id="ocr-python-path" onChange={(event) => updateSettings({ ocrPythonPath: event.currentTarget.value })} placeholder="自动探测 Homebrew / /usr/local / PATH / 系统" value={settings.ocrPythonPath ?? ""} />
        </label>
      </section>}
      {keyMessage && <p role="status">{keyMessage}</p>}
    </section>
  );
}
