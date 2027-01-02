import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { OcrProviderConfig } from "../../../shared";
import { isAllowedOcrEndpoint } from "../../../shared/ocr/providerSecurity";
import {
  getDefaultOcrProvider,
  hasOcrProviderConfiguration,
  isOcrProviderCredentialReference,
  isOcrRuntimeReportForSettings,
  ocrRuntimeConfigKey,
  normalizeOcrModelDownloadPrefix,
  saveOcrProviderConfiguration,
  selectOcrProvider,
} from "../../../shared/settings/defaults";
import type { AppSettings } from "../../../shared/settings/types";
import { createSettingsService } from "../../../shared/settings/service";
import { createTauriOcrSetupController, OCR_MODELS_IMPORTED_EVENT, type OcrEnvironment } from "../../ocr/service/ocrSetup";
import type { SectionProps } from "./types";

interface OcrProviderSectionProps extends SectionProps {
  onChange: (next: AppSettings) => void;
}

/** 选择保存默认意图；当前服务配置另有明确保存动作，不触发联网或安装。 */
export function OcrProviderSection({ settings, onChange }: OcrProviderSectionProps) {
  const [pendingEndpoints, setPendingEndpoints] = useState<Record<string, string>>({});
  const [pendingApiKeyRefs, setPendingApiKeyRefs] = useState<Record<string, string>>({});
  const [pendingSecrets, setPendingSecrets] = useState<Record<string, string>>({});
  const [keyMessage, setKeyMessage] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const savingKeyGuard = useRef(false);
  const [modelDir, setModelDir] = useState<string | undefined>();
  const [pythonPath, setPythonPath] = useState<string | undefined>();
  const [mirror, setMirror] = useState<string | undefined>();
  const [localMessage, setLocalMessage] = useState("");
  const [importing, setImporting] = useState(false);
  const importGuard = useRef(false);
  const [localReport, setLocalReport] = useState<{ key: string; environment: OcrEnvironment; attempt: number } | null>(null);
  const [localAttempt, setLocalAttempt] = useState(0);
  const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const latest = useRef(settings);
  latest.current = settings;
  const provider = getDefaultOcrProvider(settings);
  const local = provider?.type === "rapidocr";
  const localKey = ocrRuntimeConfigKey(settings);
  const environment = localReport?.key === localKey && localReport.attempt === localAttempt ? localReport.environment : null;

  useEffect(() => {
    if (!local || !desktop) return;
    let stopped = false;
    const reader = createSettingsService();
    void (async () => {
      const before = await reader.readSettings();
      if (ocrRuntimeConfigKey(before) !== localKey) throw new Error("OCR 路径尚未确认落盘");
      const result = await createTauriOcrSetupController().status();
      const after = await reader.readSettings();
      if (ocrRuntimeConfigKey(after) !== localKey || !isOcrRuntimeReportForSettings(before, result)) {
        throw new Error("OCR 环境与已选配置不一致");
      }
      if (!stopped) setLocalReport({ key: localKey, environment: result, attempt: localAttempt });
    })().catch(() => { if (!stopped) setLocalReport(null); });
    return () => { stopped = true; };
  }, [local, desktop, localKey, localAttempt]);

  function publish(next: AppSettings) {
    latest.current = next;
    onChange(next);
  }

  function chooseProvider(providerId: string) {
    if (providerId === "rapidocr" && latest.current.defaultOcrProviderId !== providerId) setLocalAttempt(attempt => attempt + 1);
    publish(selectOcrProvider(latest.current, providerId));
  }

  function message(providerId: string, value: string) {
    setKeyMessage(current => ({ ...current, [providerId]: value }));
  }

  async function saveProviderKey(providerId: string) {
    const secret = pendingSecrets[providerId]?.trim();
    if (savingKeyGuard.current || !desktop || !secret) return;
    savingKeyGuard.current = true;
    setSavingKey(providerId);
    message(providerId, "");
    try {
      const apiKeyRef = await invoke<string>("store_ocr_provider_key", { providerId, secret });
      if (apiKeyRef !== `keychain:${providerId}:configured`) throw Error("Invalid credential reference");
      const current = latest.current;
      // 存钥匙串只更新凭据引用。即使切换引擎，迟到回执也不会改默认或激活服务。
      publish({
        ...current,
        ocrProviders: current.ocrProviders.map(p => p.id === providerId ? { ...p, apiKeyRef } : p),
      });
      setPendingApiKeyRefs(previous => ({ ...previous, [providerId]: "" }));
      message(providerId, "凭据已保存到本机钥匙串，请保存服务配置。");
    } catch {
      message(providerId, "无法保存到系统钥匙串，请检查访问权限。");
    } finally {
      setPendingSecrets(previous => ({ ...previous, [providerId]: "" }));
      savingKeyGuard.current = false;
      setSavingKey(null);
    }
  }

  function saveCloudConfiguration(providerId: string) {
    const current = latest.current;
    const configured = current.ocrProviders.find(p => p.id === providerId);
    if (!configured || current.defaultOcrProviderId !== providerId || savingKeyGuard.current) return;
    const endpoint = (pendingEndpoints[providerId] ?? configured.endpoint ?? "").trim();
    const newReference = pendingApiKeyRefs[providerId]?.trim() ?? "";
    if (endpoint && !isAllowedOcrEndpoint(endpoint)) {
      message(providerId, "请填写有效的 HTTPS 服务地址（本机调试可用 localhost HTTP）。");
      return;
    }
    if (newReference && !isOcrProviderCredentialReference(configured, newReference)) {
      message(providerId, "请输入有效的环境变量或当前服务的钥匙串引用；原始密钥请保存到钥匙串。");
      return;
    }
    const next = saveOcrProviderConfiguration(current, providerId, {
      endpoint,
      apiKeyRef: newReference || configured.apiKeyRef || "",
    });
    publish(next);
    setPendingEndpoints(previous => { const result = { ...previous }; delete result[providerId]; return result; });
    setPendingApiKeyRefs(previous => ({ ...previous, [providerId]: "" }));
    message(providerId, next.ocrProviders.find(p => p.id === providerId)?.enabled
      ? "服务配置已保存；识别前仍需确认上传，尚未测试连接。"
      : "默认选择已保留，请补齐服务地址及凭据引用。");
  }

  function saveLocalConfiguration() {
    const prefix = (mirror ?? latest.current.ocrModelDownloadPrefix ?? "").trim();
    if (prefix && !normalizeOcrModelDownloadPrefix(prefix)) {
      setLocalMessage("请填写无凭据、查询或片段的 HTTPS 模型下载地址前缀。");
      return;
    }
    publish({
      ...latest.current,
      ocrModelDir: (modelDir ?? latest.current.ocrModelDir ?? "").trim() || undefined,
      ocrPythonPath: (pythonPath ?? latest.current.ocrPythonPath ?? "").trim() || undefined,
      ocrModelDownloadPrefix: prefix || undefined,
    });
    setModelDir(undefined);
    setPythonPath(undefined);
    setMirror(undefined);
    setLocalMessage("高级配置已提交保存。");
  }

  async function importLocalModels() {
    if (!desktop || importGuard.current || modelDir !== undefined || pythonPath !== undefined || mirror !== undefined) return;
    importGuard.current = true;
    setImporting(true);
    setLocalMessage("");
    const key = ocrRuntimeConfigKey(latest.current);
    try {
      const persisted = await createSettingsService().readSettings();
      if (ocrRuntimeConfigKey(persisted) !== key || ocrRuntimeConfigKey(latest.current) !== key) {
        throw new Error("高级配置尚未确认落盘，请重新检查。");
      }
      const imported = await createTauriOcrSetupController().importModels();
      if (typeof imported !== "boolean") throw new Error("模型导入回执无效。");
      setLocalMessage(imported ? "模型已导入，请核实本机环境；运行库仍需单独安装。" : "已取消模型导入。");
      if (imported) {
        setLocalAttempt(attempt => attempt + 1);
        window.dispatchEvent(new Event(OCR_MODELS_IMPORTED_EVENT));
      }
    } catch (error) {
      setLocalMessage(typeof error === "string" ? error : error instanceof Error ? error.message : "模型导入失败。");
    } finally {
      importGuard.current = false;
      setImporting(false);
    }
  }

  function providerDescription(item: OcrProviderConfig) {
    return item.type === "rapidocr" ? "本机离线" : "联网服务";
  }

  return (
    <section className="settings-section" aria-label="OCR provider">
      <h2 className="settings-section__title">OCR 服务与 API 配置</h2>
      <p className="settings-section__hint">选择默认引擎；联网识别仍须逐次确认上传。</p>

      <fieldset className="settings-ocr-engines" aria-label="默认 OCR 引擎">
        <legend>识别引擎</legend>
        <div className="settings-ocr-engines__cards">
          {settings.ocrProviders.map(item => (
            <label key={item.id} className="settings-ocr-engine" data-selected={item.id === provider?.id}>
              <input type="radio" name="ocr-engine" value={item.id} aria-label={item.displayName}
                checked={item.id === provider?.id}
                onChange={() => chooseProvider(item.id)} />
              <span><strong>{item.displayName}</strong><small>{providerDescription(item)}</small></span>
            </label>
          ))}
        </div>
      </fieldset>

      {local && <section aria-label="本机识别模块" className="settings-provider-config">
        <h3>本机识别模块</h3>
        <p className="settings-section__hint">识别全程离线；首次使用时在扫描与 OCR 面板下载运行库与模型。</p>
        <div className="settings-ocr-status" aria-label="本机环境状态">
          <span>Python 环境：{!environment ? "尚未核实" : environment.python ? "已找到解释器" : "未找到解释器"}</span>
          <span>模型与运行库：{!environment ? "尚未核实" : environment.ready && environment.deps_ok && environment.models_ok && environment.python ? "已就绪" : "待安装或校验"}</span>
        </div>
        {desktop && !environment && <button type="button" className="settings-action-button" onClick={() => setLocalAttempt(attempt => attempt + 1)}>重新检查环境</button>}
        {!provider?.enabled && <button type="button" className="settings-action-button" onClick={() => chooseProvider(provider!.id)}>重新选择本机引擎</button>}
        <details className="settings-ocr-advanced">
          <summary>高级配置</summary>
          <label className="settings-field" htmlFor="ocr-model-dir">
            <span>模型目录</span>
            <input id="ocr-model-dir" placeholder="默认：应用数据目录/ocr/models"
              value={modelDir ?? settings.ocrModelDir ?? ""}
              onChange={event => setModelDir(event.currentTarget.value)} />
          </label>
          <label className="settings-field" htmlFor="ocr-python-path">
            <span>Python 3 解释器</span>
            <input id="ocr-python-path" placeholder="自动探测 Homebrew / /usr/local / PATH / 系统"
              value={pythonPath ?? settings.ocrPythonPath ?? ""}
              onChange={event => setPythonPath(event.currentTarget.value)} />
          </label>
          <label className="settings-field" htmlFor="ocr-model-mirror">
            <span>模型下载地址前缀</span>
            <input id="ocr-model-mirror" type="url" autoComplete="off" placeholder="留空：官方 ModelScope 地址"
              value={mirror ?? settings.ocrModelDownloadPrefix ?? ""}
              onChange={event => setMirror(event.currentTarget.value)} />
          </label>
          <p className="settings-section__hint">仅 HTTPS 文件目录地址；安装时将显示每个模型的完整请求地址。不会自动下载。</p>
          <button type="button" className="settings-action-button" disabled={importing} onClick={saveLocalConfiguration}>保存高级配置</button>
          <button type="button" className="settings-action-button" disabled={!desktop || importing || modelDir !== undefined || pythonPath !== undefined || mirror !== undefined} onClick={() => void importLocalModels()}>从本地文件安装</button>
          <p className="settings-section__hint">保存高级配置后，可从本机选择全部三份 ONNX 模型。不会覆盖已有模型或安装 Python 运行库。</p>
          {localMessage && <p role="status">{localMessage}</p>}
        </details>
      </section>}

      {provider && !local && (
        <section aria-label={`${provider.displayName} 配置`} className="settings-provider-config">
          <h3>{provider.displayName} 配置</h3>
          <p className="settings-section__hint">{provider.enabled && hasOcrProviderConfiguration(provider)
            ? "配置已保存，连接尚未验证。"
            : "已选为默认，待配置服务地址与有效凭据引用。"}</p>
          <label className="settings-field" htmlFor={`${provider.id}-endpoint`}>
            <span>{provider.displayName} 服务地址</span>
            <input id={`${provider.id}-endpoint`} type="url"
              value={pendingEndpoints[provider.id] ?? provider.endpoint ?? ""}
              placeholder="https://ocr.example/api"
              onChange={(event) => {
                const value = event.currentTarget.value;
                setPendingEndpoints(previous => ({ ...previous, [provider.id]: value }));
              }} />
          </label>
          <label className="settings-field" htmlFor={`${provider.id}-api-key-ref`}>
            <span>{provider.displayName} API Key 引用（可选）</span>
            <input autoComplete="off" id={`${provider.id}-api-key-ref`} type="password"
              placeholder={provider.apiKeyRef ? "已保存引用或脱敏值；留空保留" : "env:OCR_API_KEY 或 keychain:providerId:keyName"}
              value={pendingApiKeyRefs[provider.id] ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setPendingApiKeyRefs(previous => ({ ...previous, [provider.id]: value }));
              }} />
          </label>
          {desktop && (provider.id === "paddleocr" || provider.id === "mineru") && (
            <div className="settings-ocr-keychain">
              <label className="settings-field">
                <span>{provider.displayName} API Key（存入钥匙串）</span>
                <input type="password" autoComplete="new-password" disabled={!!savingKey}
                  value={pendingSecrets[provider.id] ?? ""}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setPendingSecrets(previous => ({ ...previous, [provider.id]: value }));
                  }} />
              </label>
              <button type="button" className="settings-action-button" disabled={!!savingKey || !pendingSecrets[provider.id]?.trim()}
                onClick={() => void saveProviderKey(provider.id)}>保存到钥匙串</button>
            </div>
          )}
          {(pendingEndpoints[provider.id] !== undefined || pendingApiKeyRefs[provider.id]?.trim()) && <p className="settings-section__hint">未保存修改不影响已保存的服务配置。</p>}
          <button type="button" className="settings-action-button" disabled={!!savingKey}
            onClick={() => saveCloudConfiguration(provider.id)}>保存服务配置</button>
          {keyMessage[provider.id] && <p role="status" className="settings-section__hint">{keyMessage[provider.id]}</p>}
        </section>
      )}
    </section>
  );
}
