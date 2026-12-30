/* global clearTimeout, fetch, URL, setTimeout, WebSocket */
/**
 * etv 裸 WebSocket CDP transport（horseMD 风格，零 playwright/puppeteer 依赖）。
 *
 * horseMD 4 个 CDP 踩坑中本模块负责 #3 / #4：
 *  - 不调用 `/json/new`（Tauri 2 + wry 多数版本禁用）——从现有 page targets
 *    里挑主窗口复用，绝不新建 target；
 *  - 只走 Runtime / Page 这些稳定 domain。
 *
 * target 选择 fail-closed（ISS-CORE-03 实机教训）：9222 上可能挂着无关应用的
 * page target（如浏览器调试端口），盲取 pages[0] 会把外部页面误报成产品失败。
 * 因此默认只认 FaroPDF 已知 dev/prod origin（FAROPDF_TARGET_ORIGINS），特殊环境
 * 用 FAROPDF_CDP_TARGET 显式追加；只有无关 target 时重试耗尽后仍抛
 * CdpUnreachableError（inspector 不可达，绝不进产品断言），错误里披露脱敏
 * origin（去 path/query，防敏感参数外泄）。
 *
 * 连接层失败（端口没起 / 无可认 target / WebSocket 拒连或握手悬挂超时）抛
 * CdpUnreachableError，由主脚本归类为「inspector 不可达」（区别于产品断言失败）。
 * 所有 await 路径都有界（target 轮询 / 握手 / 请求层），不存在零报告挂死路径；
 * 传输层与超时失败统一归一为 { error } 对象，evaluate 契约「不抛异常」成立。
 *
 * fetch / WebSocket / sleep 全部可注入 —— node:test 用假实现自测消息路由、
 * 异常映射与重试逻辑，不真连 9222。
 */

/** CDP 连接层不可达（inspector 未启动或 DEC-196 限制）——不是产品失败。 */
export class CdpUnreachableError extends Error {
  /**
   * @param {string} message 面向操作者的原因说明
   * @param {string} guidance 降级路径（etv:dev 指引 / DEC-196 证据链）
   */
  constructor(message, guidance) {
    super(message);
    this.name = "CdpUnreachableError";
    this.guidance = guidance;
  }
}

/**
 * FaroPDF 已知 dev/prod target origin（fail-closed allowlist 的默认根）。
 * dev = tauri.conf.json devUrl（Vite dev server）；prod = Tauri 2 各平台默认 origin。
 */
export const FAROPDF_TARGET_ORIGINS = Object.freeze([
  "http://localhost:1420",
  "http://127.0.0.1:1420",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);

/**
 * URL → origin 比对键（`protocol//host` 小写，host 含显式端口）。
 * 不用 URL.origin（tauri: 非特殊 scheme 的 origin 是 "null"）；不可解析返回 null。
 * 结果只含 scheme/host，天然不带 path/query——错误披露复用同一脱敏。
 * @param {string} rawUrl 任意 target URL
 * @returns {string | null}
 */
export function targetOriginKey(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * FAROPDF_CDP_TARGET 显式覆盖：逗号分隔 origin 或完整 URL（只取 origin 部分），
 * 追加进 allowlist，用于特殊环境（自定义端口 / prod 产物自检）。
 * 畸形条目抛 CdpUnreachableError——fail-closed：宁可明确不可达，不静默退回默认集。
 * @param {string | undefined} raw 环境变量原始值
 * @returns {string[]} origin 比对键列表
 */
export function parseTargetOverride(raw) {
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const key = targetOriginKey(entry);
      if (!key) {
        throw new CdpUnreachableError(
          `FAROPDF_CDP_TARGET 含不可解析的条目：${JSON.stringify(entry)}（期望 origin 形如 http://localhost:1420 或 tauri://localhost，多个用英文逗号分隔）`,
          DEFAULT_GUIDANCE,
        );
      }
      return key;
    });
}

const DEFAULT_GUIDANCE =
  "降级路径（AGENTS.md §验证体系 / DEC-196）：\n" +
  "  1. 先 `pnpm run etv:dev`（WEBKIT_INSPECTOR_SERVER=127.0.0.1:9222 tauri dev）再 `pnpm run etv:run`\n" +
  "  2. 若 wry 当前 macOS 版本 WEBKIT_INSPECTOR_SERVER 不生效（DEC-196 已知限制），\n" +
  "     用 `pnpm run tauri build` 产物实机手测 + `pnpm run verify:reader-e2e` 证据链替代，\n" +
  "     不允许把真机层静默跳过。\n" +
  `  3. target 选择 fail-closed：默认只认 FaroPDF origin（${FAROPDF_TARGET_ORIGINS.join(" / ")}）；\n` +
  "     特殊环境用 `FAROPDF_CDP_TARGET=http://<host>:<port>[,...]` 显式追加。";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function defaultFetchJson(url, timeoutMs = 1500) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * @param {{
 *   baseUrl?: string,
 *   fetchJson?: (url: string) => Promise<Array<{ type: string, webSocketDebuggerUrl: string, url: string }>>,
 *   wsFactory?: (url: string) => { send(data: string): void, close(): void },
 *   sleep?: (ms: number) => Promise<void>,
 *   connectRetries?: number,
 *   retryIntervalMs?: number,
 *   requestTimeoutMs?: number,
 *   connectTimeoutMs?: number,
 *   allowedOrigins?: string[],
 * }} [options]
 */
export function createCdpClient(options = {}) {
  const {
    baseUrl = "http://127.0.0.1:9222",
    fetchJson = defaultFetchJson,
    wsFactory,
    sleep = defaultSleep,
    connectRetries = 30,
    retryIntervalMs = 500,
    requestTimeoutMs = 30000,
    connectTimeoutMs = 5000,
    allowedOrigins,
  } = options;
  // target allowlist：显式注入优先；默认 = 已知 FaroPDF origin + FAROPDF_CDP_TARGET 覆盖。
  const allowedKeys = allowedOrigins ?? [...FAROPDF_TARGET_ORIGINS, ...parseTargetOverride(process.env.FAROPDF_CDP_TARGET)];

  function openSocket(url) {
    if (typeof WebSocket === "undefined") {
      throw new CdpUnreachableError(
        "当前 Node 运行时没有全局 WebSocket（需 Node 22+ 或 --experimental-websocket）。",
        "换 Node 22+ 跑 etv:run；这是脚本运行环境问题，不是产品问题。",
      );
    }
    return new WebSocket(url);
  }

  /**
   * 轮询 /json/list 直到出现 FaroPDF origin 的 page target（tauri dev 启动有窗口期）。
   * 无关 page target 不算就绪——重试耗尽后抛 CdpUnreachableError（披露脱敏 origin），
   * 绝不返回外部页面让上层误做产品断言。
   * @returns {Promise<Array<{ type: string, webSocketDebuggerUrl: string, url: string }>>}
   */
  async function listPageTargets() {
    let lastError = "未知错误";
    for (let attempt = 0; attempt < connectRetries; attempt += 1) {
      try {
        const targets = await fetchJson(`${baseUrl}/json/list`);
        const pages = (Array.isArray(targets) ? targets : []).filter((target) => target.type === "page");
        if (pages.length > 0) {
          const matched = pages.filter((target) => {
            const key = targetOriginKey(target.url);
            return key !== null && allowedKeys.includes(key);
          });
          if (matched.length > 0) {
            return matched;
          }
          // 披露脱敏 origin（protocol//host，无 path/query），便于辨认「挂的是谁」。
          const unrelated = pages.map((target) => targetOriginKey(target.url) ?? "<不可解析>").join(", ");
          lastError = `CDP 可达，但没有 FaroPDF target（${pages.length} 个 page 均为无关 origin：${unrelated}）`;
        } else {
          lastError = "CDP 可达但没有 page target";
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      await sleep(retryIntervalMs);
    }
    throw new CdpUnreachableError(
      `CDP ${baseUrl} 上找不到 FaroPDF page target（${connectRetries} 次 × ${retryIntervalMs}ms）：${lastError}`,
      DEFAULT_GUIDANCE,
    );
  }

  /**
   * 建立到主窗口的 CDP 会话。
   * 多个 FaroPDF target 命中时取 /json/list 列表序第一个（确定性策略），
   * 候选 origin 经 targetCandidates 披露给调用方。
   * @returns {Promise<{
   *   targetUrl: string,
   *   targetCandidates: string[],
   *   send: (method: string, params?: Record<string, unknown>) => Promise<{ result?: unknown, error?: { message: string } }>,
   *   evaluate: (expression: string) => Promise<unknown>,
   *   close: () => void,
   * }>}
   */
  async function connect() {
    const pages = await listPageTargets();
    // 确定性策略：allowlist 命中项保持 /json/list 原序，取第一个为主窗口。
    const main = pages[0];
    const ws = (wsFactory ?? openSocket)(main.webSocketDebuggerUrl);
    const pending = new Map();
    let nextId = 0;
    ws.addEventListener?.("message", (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message && message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      }
    });
    // 握手必须有界（reviewer F2）：端口接受 TCP 但 upgrade 悬挂、onopen/onerror
    // 都不触发时，无界 await 会让 connect() 永不返回——零报告零退出。
    let handshakeReject;
    const handshake = new Promise((resolve, reject) => {
      handshakeReject = reject;
      ws.onopen = resolve;
      ws.onerror = () => reject(new CdpUnreachableError(`WebSocket 连接 ${main.webSocketDebuggerUrl} 失败`, DEFAULT_GUIDANCE));
    });
    const handshakeTimer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* 未完成握手时 close 可能抛，忽略 */
      }
      handshakeReject(
        new CdpUnreachableError(`WebSocket 握手超时（${connectTimeoutMs}ms，端口可能接受 TCP 但未完成 upgrade）：${main.webSocketDebuggerUrl}`, DEFAULT_GUIDANCE),
      );
    }, connectTimeoutMs);
    try {
      await handshake;
    } finally {
      clearTimeout(handshakeTimer);
    }

    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = (nextId += 1);
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ error: { message: `CDP 请求超时（${requestTimeoutMs}ms）：${method}` } });
        }, requestTimeoutMs);
        pending.set(id, { resolve, timer });
        // 传输层失败归一（reviewer F7）：socket CLOSING/CLOSED 时 ws.send 同步 throw，
        // 归一为超时同款 { error } 对象，守住「evaluate 不抛异常」契约。
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          resolve({
            error: { message: `WebSocket 发送失败（连接可能已关闭）：${error instanceof Error ? error.message : String(error)}` },
          });
        }
      });

    /**
     * 求值表达式（returnByValue + awaitPromise）。
     * 页面侧异常 / CDP 层错误都映射为 { __error }（延续旧 etv-faropdf 语义），
     * 不抛异常——调用方据此区分「evaluate 失败」与「断言失败」。
     */
    const evaluate = async (expression) => {
      const response = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (response.error) {
        return { __error: response.error.message };
      }
      const result = response.result;
      if (result?.exceptionDetails) {
        return { __error: result.exceptionDetails.exception?.description || result.exceptionDetails.text };
      }
      return result?.result?.value;
    };

    const close = () => {
      // 未决请求立即归一收尾（reviewer F8）：不清 pending 时每个请求各自等满超时，
      // 今日仅被 process.exit 掩盖；close 语义 = 连接终止，不应留悬空定时器。
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve({ error: { message: "CDP 连接已关闭，未决请求不再等待" } });
      }
      pending.clear();
      try {
        ws.close();
      } catch {
        /* 已断开则忽略 */
      }
    };

    return { targetUrl: main.url, targetCandidates: pages.map((page) => targetOriginKey(page.url) ?? "<不可解析>"), send, evaluate, close };
  }

  return { connect, listPageTargets };
}
