import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ReadingShell } from "./components/layout/ReadingShell";
import type { UtilityPanelId } from "./components/layout/types";
import { useOpenDocumentCoordinator, useReaderController, type ReaderController, type OpenDocumentRequest } from "./modules/reader";
import { registerReadModeTools } from "./modules/reader/readerModeTools";
import { readPdfFileFromPath } from "./modules/reader/tauriPdfFileService";
import { useTextSearchController } from "./modules/search";
import { isActiveNativeMenuCommandId, type AppCommandSignal } from "./shared/app/commands";
import { subscribeNativeMenuCommands } from "./shared/app/nativeMenuBridge";
import { listenOptions } from "./shared/app/windowTarget";
import { normalizeError } from "./shared/error";
import { friendlyMessageForCode } from "./shared/errorMessages";
import type { RecentPdfFile } from "./shared/settings/types";
import type { AppSettings } from "./shared/settings/types";
import { createDefaultAppSettings } from "./shared/settings/defaults";
import { createRuntimeSettingsBackend, createSettingsService } from "./shared/settings/service";
import "./styles/app.css";
import { setCurrentLanguage } from "./shared/i18n/useI18n";
import { readAppMetadata } from "./shared/app/metadata";
import { compareReleaseVersions, loadReleaseLog, shouldShowReleaseLog } from "./shared/app/releaseLog";
import { createDocumentKeys, type AcquireDocumentKey } from "./modules/reader/tabIdentity";
import { initialDeck, tabReducer, type DocumentTab, type TabControls, type TabHandle } from "./modules/reader/documentTabs";
import { useTabStore } from "./state/tabStore";

/** ISS-NEW-F 第 3 步（2026-06-24）步 3：源窗口 tab 拖离后写入 localStorage 的待恢复 payload。 */
interface PendingDetachPayload {
  filePath: string;
  fileName: string;
  lastPage: number;
}

const PENDING_DETACH_STORAGE_KEY = "faropdf:pending-detach";

/**
 * ISS-NEW-F 第 3 步（2026-06-24）步 3：新窗口 mount 时尝试恢复源窗口拖离的 tab。
 *
 * 【FROZEN · ISS-RDR-04】生产 App 第一阶段（单文档，DEC-203）不再挂载本组件
 * （连同 TabProvider / ActiveTabPageSync）——detach/多窗口入口从第一版 UI 隐藏，
 * 代码冻结保留供 ISS-DOC-02 重新评估；单测仍直接 mount 验证冻结行为。
 *
 * 流程：
 * 1. 读 localStorage `faropdf:pending-detach`；命中即尝试恢复
 * 2. 调 Rust `read_pdf_file_from_path` 拿 bytes（避免在 localStorage 存大对象）
 * 3. 调 `tabStore.openTab` 在新窗口的 tab store 注册该 tab（沿用源 filePath / fileName）
 * 4. 调 `reader.openNativeFile` 加载文档，load 完成后调 `reader.setCurrentPage(lastPage)` 跳页
 * 5. 完成后清掉 localStorage key（无论成功失败），避免下次启动误恢复
 *
 * 实现位置：作为 TabProvider 子节点，确保能调 `useTabStore()`。
 * 仅运行一次（restoredRef 守卫 + React StrictMode 双调用安全）。
 */
export function PendingDetachRestore({ reader }: { reader: ReaderController }): null {
  const tabStore = useTabStore();
  const restoredRef = useRef(false);

  useEffect(() => {
    if (restoredRef.current) {
      return;
    }
    restoredRef.current = true;

    let raw: string | null;
    try {
      raw = window.localStorage.getItem(PENDING_DETACH_STORAGE_KEY);
    } catch (error) {
      console.error("[ISS-NEW-F] localStorage read failed:", error);
      return;
    }

    if (!raw) {
      return;
    }

    let payload: PendingDetachPayload;
    try {
      const parsed = JSON.parse(raw) as Partial<PendingDetachPayload>;
      if (
        typeof parsed.filePath !== "string" ||
        typeof parsed.fileName !== "string" ||
        typeof parsed.lastPage !== "number" ||
        !Number.isInteger(parsed.lastPage) ||
        parsed.lastPage < 1
      ) {
        console.error("[ISS-NEW-F] pending-detach payload 字段缺失或类型错误", parsed);
        window.localStorage.removeItem(PENDING_DETACH_STORAGE_KEY);
        return;
      }
      payload = {
        filePath: parsed.filePath,
        fileName: parsed.fileName,
        lastPage: parsed.lastPage,
      };
    } catch (error) {
      console.error("[ISS-NEW-F] pending-detach JSON 解析失败:", error);
      window.localStorage.removeItem(PENDING_DETACH_STORAGE_KEY);
      return;
    }

    const { filePath, fileName, lastPage } = payload;
    tabStore.openTab(filePath, fileName);

    void readPdfFileFromPath(filePath)
      .then((file) => reader.openNativeFile(file).then(() => reader.setCurrentPage(lastPage)))
      .catch((error: unknown) => {
        // ISS-NEW-M M5：Tauri 读文件失败（权限不足 / 文件不存在等）走归一化中文错误态，
        // 不再只 console.error。Rust 返回 AppError（含 code），normalizeError 识别后
        // friendlyMessageForCode 按 code（PermissionDenied/FileNotFound/...）给中文文案。
        console.error("[ISS-NEW-F] pending-detach restore failed:", error);
        reader.reportOpenError(friendlyMessageForCode(normalizeError(error)));
      })
      .finally(() => {
        try {
          window.localStorage.removeItem(PENDING_DETACH_STORAGE_KEY);
        } catch (error) {
          console.error("[ISS-NEW-F] localStorage cleanup failed:", error);
        }
      });
  }, [reader, tabStore]);

  return null;
}

/**
 * ISS-NEW-F 第 3 步（2026-06-24）步 2：把 reader 的当前页码同步到 active tab 的 lastPage。
 *
 * 【FROZEN · ISS-RDR-04】生产 App 第一阶段不再挂载（见 PendingDetachRestore 注释）。
 *
 * 当前架构里 reader 单例在 App.tsx，tabStore 在 TabProvider 内。两个组件各持一份 state，
 * 这里用 useEffect + tabStoreRef 解耦：reader.currentPage 或 document.path 变化时，
 * 找到 active tab 并 dispatch SET_LAST_PAGE，让 TitlebarTabs.handleDragEnd 拿到的
 * tab.lastPage 始终是真实页码。
 *
 * 边界：
 * - document 为 null → 不动（无 PDF 可同步）
 * - active tab.filePath !== document.path → 不动（用户在别的 tab，不能写错位置）
 * - active tab 未找到 → 不动
 * - 当前 lastPage === currentPage → 不动（避免无意义 dispatch）
 */
export function ActiveTabPageSync({ reader }: { reader: ReaderController }): null {
  const tabStore = useTabStore();

  // 直接读 tabStore（不走 ref）。tabStore.state 变化（开 / 关 tab / setLastPage）会让 effect 重跑，
  // 内部 `if (lastPage !== currentPage)` 守卫确保不会无限循环。
  useEffect(() => {
    const document = reader.state.document;
    if (!document) {
      return;
    }
    const activeTab = tabStore.state.tabs.find((tab) => tab.id === tabStore.state.activeTabId);
    if (!activeTab || activeTab.filePath !== document.path) {
      return;
    }
    if (activeTab.lastPage !== document.currentPage) {
      tabStore.setLastPage(activeTab.id, document.currentPage);
    }
  }, [
    reader,
    reader.state.document?.currentPage,
    reader.state.document?.path,
    tabStore,
    tabStore.state.activeTabId,
    tabStore.state.tabs,
  ]);

  return null;
}

/** 在应用启动时一次性注册阅读模式工具集（旋转 + 适合页面）。 */
registerReadModeTools();

function App() {
  // ISS-RDR-05：设置持久化——SettingsService 接生产 App。
  // 后端按运行时选择：Tauri webview → Rust settings.json（app_config_dir）；
  // 浏览器（dev / Playwright）→ localStorage（production reload spec 可验证）。
  const settingsService = useMemo(() => createSettingsService(createRuntimeSettingsBackend()), []);
  const [settings, setSettings] = useState<AppSettings>(() => createDefaultAppSettings());
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const hadPreviousSettings = useRef(false);
  // render 期镜像：异步回调（打开成功写最近 / 阅读位置回写）读最新 settings，
  // 避免闭包过期导致连续两次写入互相覆盖。
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // 启动 hydrate：把持久化设置灌回 App 状态（失败 / 空配置回退默认值）。
  useEffect(() => {
    let disposed = false;
    settingsService
      .readSettingsWithPresence()
      .then(({ settings: hydrated, hadPersistedSettings }) => {
        if (disposed) {
          return;
        }
        hadPreviousSettings.current = hadPersistedSettings;
        settingsRef.current = hydrated;
        setSettings(hydrated);
        setSettingsLoaded(true);
      })
      .catch((error: unknown) => {
        // 读失败（后端 IO 异常）：保持默认值运行，不阻断启动。
        console.error("[FaroPDF] 读取持久化设置失败，使用默认设置。", error);
      });
    return () => {
      disposed = true;
    };
  }, [settingsService]);
  // Another window saved shared preferences or recent files: adopt them without
  // touching this window's tabs, drafts or pending writes.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("faropdf://settings-changed", () => {
      if (disposed) return;
      void settingsService.readSettings().then((next) => {
        if (disposed) return;
        settingsRef.current = next;
        setSettings(next);
      }).catch(() => undefined);
    }, listenOptions()).then((nextUnlisten) => {
      if (disposed) nextUnlisten();
      else unlisten = nextUnlisten;
    }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [settingsService]);
  const [acquireKey] = useState(createDocumentKeys);
  const [deck, dispatch] = useReducer(tabReducer, initialDeck);
  const handles = useRef(new Map<number, TabHandle>());
  const [commandSignal, setCommandSignal] = useState<(AppCommandSignal & { tab: number }) | null>(null);
  const commandNonceRef = useRef(0);
  const current = useRef(deck);
  current.current = deck;
  const controls: TabControls = {
    ...deck,
    activate(id) {
      const { active, tabs } = current.current;
      if (active !== id && tabs.some(t => t.id === id) && handles.current.get(active)?.allowSwitch()) {
        dispatch({ type: "activate", id });
      }
    },
    close: id => handles.current.get(id)?.close(),
    move: (id, to) => dispatch({ type: "move", id, to }),
    add: () => {
      if (!document.querySelector('[data-testid="settings-overlay"]') && handles.current.get(current.current.active)?.allowSwitch()) dispatch({ type: "new" });
    },
  };
  const open = useCallback((requests: OpenDocumentRequest[]) => {
    const { active, tabs } = current.current;
    if (!requests.length || !handles.current.get(active)?.allowSwitch()) return false;
    const failed = tabs.find(t => t.id === active && (t.state === "error" || t.state === "empty"));
    dispatch({ type: "open", requests, replace: failed?.id });
    return true;
  }, []);

  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      const index = deck.tabs.findIndex(t => t.id === deck.active);
      if (deck.tabs.length && (event.ctrlKey && key === "tab" || mod && event.shiftKey && ["[", "]", "{", "}"].includes(key))) {
        const back = key === "tab" ? event.shiftKey : (key === "[" || key === "{");
        controls.activate(deck.tabs[(index + (back ? -1 : 1) + deck.tabs.length) % deck.tabs.length].id);
      } else if (mod && !event.shiftKey && key === "w") {
        controls.close(deck.active);
      } else if (mod && !event.shiftKey && (key === "t" || key === "n")) {
        controls.add();
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });

  useEffect(() => {
    document.documentElement.dataset.theme = settings.themePreference;
    return () => {
      document.documentElement.removeAttribute("data-theme");
    };
  }, [settings.themePreference]);
  useEffect(() => {
    setCurrentLanguage(settings.language);
    document.documentElement.lang = settings.language;
  }, [settings.language]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void subscribeNativeMenuCommands((id) => {
      if (disposed || !isActiveNativeMenuCommandId(id)) return;
      if (id === "file-new-workspace") {
        if (handles.current.get(current.current.active)?.allowSwitch()) dispatch({ type: "new" });
        return;
      }
      if (id === "file-open") {
        handles.current.get(current.current.active)?.choose(true);
        return;
      }

      commandNonceRef.current += 1;
      setCommandSignal({ id, tab: current.current.active, nonce: commandNonceRef.current });
    }).then((nextUnlisten) => {
      if (disposed) {
        nextUnlisten();
      } else {
        unlisten = nextUnlisten;
      }
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 原生拖入保留文件顺序，也兼容只发送一个 path 的旧宿主。
  useLayoutEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void listen<{ path?: string; paths?: string[] }>("faropdf://file-drop", (event) => {
      if (disposed) return;
      const paths = event.payload?.paths ?? (event.payload?.path ? [event.payload.path] : []);
      open(paths.filter(Boolean).map(path => ({ source: "tauri-file-drop", path })));
    }, listenOptions()).then((nextUnlisten) => {
      if (disposed) {
        nextUnlisten();
      } else {
        unlisten = nextUnlisten;
      }
    }).catch(() => undefined);
    // ^ 非 Tauri 运行时（浏览器 dev / vitest jsdom）无 __TAURI_INTERNALS__，
    //   listen 会 reject（transformCallback undefined）——静默降级到 HTML5
    //   onDrop（上方注释的 web 降级路径），不留 unhandled rejection 噪音。

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleSettingsChange = useCallback(
    (next: AppSettings) => {
      // ISS-RDR-05：设置面板改动即时生效并经 SettingsService 持久化（重启保留）。
      // 持久化失败保留当前会话值（用户可继续用，下次启动回到上一次成功写入）；
      // 回写带 stale 守卫——若期间又有更新落地，旧持久化结果不覆盖新值。
      setSettings(next);
      settingsRef.current = next;
      void settingsService
        .updateSettings(next)
        .then((persisted) => {
          if (settingsRef.current === next) {
            settingsRef.current = persisted;
            setSettings(persisted);
          }
        })
        .catch((error: unknown) => {
          console.error("[FaroPDF] 设置持久化失败（当前会话保留新值）", error);
        });
    },
    [settingsService],
  );

  // ISS-RDR-05：recentFiles 写入通道（打开成功追加 / 关闭替换回写位置）。
  // 经 settingsRef 读最新值再整体持久化，与 handleSettingsChange 同一条链。
  const updateRecentFiles = useCallback(
    (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => {
      const next: AppSettings = {
        ...settingsRef.current,
        recentFiles: mutate(settingsRef.current.recentFiles),
      };
      settingsRef.current = next;
      setSettings(next);
      void settingsService
        .updateSettings(next)
        .then((persisted) => {
          if (settingsRef.current === next) {
            settingsRef.current = persisted;
            setSettings(persisted);
          }
        })
        .catch((error: unknown) => {
          console.error("[FaroPDF] 最近文件持久化失败（当前会话保留新值）", error);
        });
    },
    [settingsService],
  );

  const releaseVersion = readAppMetadata().version;
  const fetchingLog = useRef(false);
  const releaseChecked = useRef(false);
  const [releaseLogError, setReleaseLogError] = useState("");
  const openReleaseLog = useCallback(async (automatic = false) => {
    if (fetchingLog.current) return false;
    fetchingLog.current = true;
    try {
      const file = await loadReleaseLog(releaseVersion);
      if (automatic && current.current.tabs.length) return false;
      return open([{ source: "welcome", file }]);
    } catch {
      setReleaseLogError("无法打开本版本的值班记录，请稍后从关于页面重试。");
      return false;
    } finally { fetchingLog.current = false; }
  }, [open, releaseVersion]);

  useEffect(() => {
    if (!settingsLoaded || releaseChecked.current || !/^\d+\.\d+\.\d+$/.test(releaseVersion)) return;
    // Browser previews are used for isolated document tests. A production desktop tracks its own upgrade history.
    if (!("__TAURI_INTERNALS__" in window) || deck.tabs.length || !handles.current.get(deck.active)) return;
    const previous = settingsRef.current.lastReleaseLogVersion;
    releaseChecked.current = true;
    const remember = () => {
      const current = settingsRef.current;
      if (!current.lastReleaseLogVersion || compareReleaseVersions(current.lastReleaseLogVersion, releaseVersion) < 0) {
        handleSettingsChange({ ...current, lastReleaseLogVersion: releaseVersion });
      }
    };
    // Versions before the log feature had no marker. Existing persisted settings
    // identify an upgrade. A fresh install remembers its version without a popup.
    const baseline = previous ?? (hadPreviousSettings.current ? "0.0.0" : undefined);
    void import("@tauri-apps/api/app").then(api => api.getVersion()).then(actual => {
      if (actual !== releaseVersion) return;
      if (shouldShowReleaseLog(baseline, releaseVersion, settingsRef.current.showReleaseLog !== false)) {
        if (!current.current.tabs.length) void openReleaseLog(true).then(opened => { if (opened) remember(); });
      } else remember();
    }).catch(() => undefined);
  }, [settingsLoaded, deck.tabs.length, deck.active, releaseVersion, handleSettingsChange, openReleaseLog]);

  // 限制同时解析的文件数，前台优先；未显示的会话不挂载页面画布。
  const pending = deck.tabs.filter(t => t.state === "loading");
  const starters = new Set([deck.active, ...pending.slice(0, 2).map(t => t.id)]);
  const panes: (DocumentTab | null)[] = deck.tabs.length ? deck.tabs : [null];
  return <>{releaseLogError && <div className="release-log-error reading-notice" role="alert">{releaseLogError}<button onClick={() => setReleaseLogError("")}>关闭</button></div>}{panes.map(tab => {
    const id = tab?.id ?? 0;
    return <DocumentPane key={id} acquireKey={acquireKey} tab={tab} controls={controls} start={starters.has(id)}
      command={commandSignal?.tab === id ? commandSignal : null}
      settings={settings} onSettingsChange={handleSettingsChange} updateRecentFiles={updateRecentFiles}
      open={open} onOpenReleaseLog={() => void openReleaseLog()} register={handle => {
        if (handle) handles.current.set(id, handle);
        else handles.current.delete(id);
      }}
      remove={() => dispatch({ type: "close", id })}
      report={state => dispatch({ type: "state", id, state })}/>;
  })}</>;
}

interface PaneProps {
  acquireKey: AcquireDocumentKey;
  tab: DocumentTab | null;
  controls: TabControls;
  start: boolean;
  command: AppCommandSignal | null;
  settings: AppSettings;
  onSettingsChange: (settings: AppSettings) => void;
  updateRecentFiles: (mutate: (entries: RecentPdfFile[]) => RecentPdfFile[]) => void;
  open: (requests: OpenDocumentRequest[]) => void;
  onOpenReleaseLog: () => void;
  register: (handle: TabHandle | null) => void;
  remove: () => void;
  report: (state: DocumentTab["state"]) => void;
}

function DocumentPane({ acquireKey, tab, controls, start, settings, onSettingsChange, updateRecentFiles,
  open, register, remove, report, command, onOpenReleaseLog }: PaneProps) {
  const [panel, setPanel] = useState<UtilityPanelId>("none");
  const reader = useReaderController(settings, { tabId: tab?.id, acquireKey });
  const search = useTextSearchController({
    document: reader.state.document,
    readPageText: reader.getPageText,
    onRequestOcr: () => undefined,
    onSelectPage: reader.setCurrentPage,
  });
  const coordinator = useOpenDocumentCoordinator(reader, {
    onUpdateRecentFiles: updateRecentFiles, onChoosePaths: open,
  });
  const request = tab?.request;
  const launch = useRef(coordinator.open);
  launch.current = coordinator.open;
  const started = useRef(false);
  useEffect(() => {
    if (!request || !start || started.current) return;
    let live = true;
    // StrictMode 的试挂载在发起文件 IO 前即可撤销。
    queueMicrotask(() => {
      if (!live) return;
      started.current = true;
      void launch.current(request);
    });
    return () => { live = false; };
  }, [request, start]);
  const status = reader.state.status;
  useLayoutEffect(() => {
    if (!tab || tab.state === "empty") return;
    const state = reader.state.document ? "ready" : reader.state.passwordChallenge ? "password"
      : status === "error" ? "error" : "loading";
    if (tab.state !== state) report(state);
  }, [status, tab, reader.state.document, reader.state.passwordChallenge, report]);

  return <ReadingShell commandSignal={command} openDocument={coordinator}
    onSettingsChange={onSettingsChange} onUtilityPanelChange={setPanel}
    reader={reader} search={search} settings={settings} utilityPanel={panel} onOpenReleaseLog={onOpenReleaseLog}
    workspace={{ active: (tab?.id ?? 0) === controls.active, controls, register, remove, open,
      waiting: tab && tab.state !== "empty" && status === "idle" ? tab.name : undefined }}/>
}

export default App;
