/* global queueMicrotask */
import test from "node:test";
import assert from "node:assert/strict";
import { CdpUnreachableError, createCdpClient } from "./cdp.mjs";

const instantSleep = async () => undefined;

const PAGE_TARGET = {
  type: "page",
  webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/abc",
  url: "http://localhost:1420/",
};

/** 无关应用的 page target：query 里带敏感参数，用于断言披露脱敏。 */
const UNRELATED_TARGET = {
  type: "page",
  webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/external",
  url: "https://wenshu.court.gov.cn/?sessionToken=super-secret-123",
};

/** 假 WebSocket：responder 按 id 回包；不真连网络。 */
class FakeWebSocket {
  static responder = () => undefined;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = new Map();
    this.closed = false;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  send(data) {
    const message = JSON.parse(data);
    this.sent.push(message);
    const reply = FakeWebSocket.responder(message);
    if (reply !== undefined) {
      queueMicrotask(() => this.listeners.get("message")?.({ data: JSON.stringify(reply) }));
    }
  }

  close() {
    this.closed = true;
  }
}

function makeClient({ fetchJson, responder, ...rest } = {}) {
  FakeWebSocket.instances = [];
  FakeWebSocket.responder = responder ?? ((message) => ({ id: message.id, result: {} }));
  return createCdpClient({
    baseUrl: "http://127.0.0.1:9222",
    fetchJson: fetchJson ?? (async () => [PAGE_TARGET]),
    wsFactory: (url) => new FakeWebSocket(url),
    sleep: instantSleep,
    connectRetries: 2,
    retryIntervalMs: 1,
    ...rest,
  });
}

test("connect 复用现有 page target，targetUrl 带回", async () => {
  const client = makeClient();
  const conn = await client.connect();
  assert.equal(conn.targetUrl, "http://localhost:1420/");
});

test("send 按 id 关联请求与响应", async () => {
  const client = makeClient({
    responder: (message) => ({ id: message.id, result: { echo: message.params } }),
  });
  const conn = await client.connect();
  const response = await conn.send("Page.captureScreenshot", { format: "png" });
  assert.deepEqual(response.result.echo, { format: "png" });
  // 第二个请求 id 递增，不串线
  const second = await conn.send("Runtime.enable");
  assert.deepEqual(second.result.echo, {});
});

test("evaluate 正常值按 returnByValue 带回", async () => {
  const client = makeClient({
    responder: (message) => ({ id: message.id, result: { result: { value: { layout: "left-right", w: 488 } } } }),
  });
  const conn = await client.connect();
  const value = await conn.evaluate("(() => 1)()");
  assert.deepEqual(value, { layout: "left-right", w: 488 });
});

test("evaluate 把页面异常映射为 __error（不抛异常）", async () => {
  const client = makeClient({
    responder: (message) => ({
      id: message.id,
      result: { result: {}, exceptionDetails: { exception: { description: "ReferenceError: x is not defined" }, text: "引用错误" } },
    }),
  });
  const conn = await client.connect();
  const value = await conn.evaluate("(() { broken)()");
  assert.equal(value.__error, "ReferenceError: x is not defined");
});

test("evaluate 把 CDP 层错误映射为 __error", async () => {
  const client = makeClient({
    responder: (message) => ({ id: message.id, error: { message: "'Page.foo' wasn't found" } }),
  });
  const conn = await client.connect();
  const value = await conn.evaluate("1");
  assert.match(value.__error, /wasn't found/);
});

test("请求超时 resolve 为错误对象（连接不死锁）", async () => {
  const client = makeClient({ responder: () => undefined, requestTimeoutMs: 20 });
  const conn = await client.connect();
  const response = await conn.send("Runtime.evaluate");
  assert.match(response.error.message, /CDP 请求超时/);
});

test("无 page target（重试耗尽）→ CdpUnreachableError，带降级指引", async () => {
  const client = makeClient({ fetchJson: async () => [] });
  await assert.rejects(() => client.connect(), (error) => {
    assert.ok(error instanceof CdpUnreachableError);
    assert.match(error.message, /没有 page target/);
    assert.match(error.guidance, /etv:dev/);
    return true;
  });
});

test("fetch 一直失败 → CdpUnreachableError 带最后一次原因", async () => {
  const client = makeClient({
    fetchJson: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  await assert.rejects(() => client.connect(), (error) => {
    assert.match(error.message, /ECONNREFUSED/);
    return true;
  });
});

test("target 列表先空后有（tauri dev 启动窗口期）→ 重试内成功", async () => {
  let calls = 0;
  const client = makeClient({
    fetchJson: async () => {
      calls += 1;
      return calls < 2 ? [] : [PAGE_TARGET];
    },
    connectRetries: 3,
  });
  const conn = await client.connect();
  assert.equal(conn.targetUrl, "http://localhost:1420/");
  assert.equal(calls, 2);
});

/* ─────────────── target 选择 fail-closed（ISS-CORE-03：9222 挂无关页面） ─────────────── */

test("第一项无关、第二项是 FaroPDF → 跳过无关项选到 FaroPDF", async () => {
  const client = makeClient({ fetchJson: async () => [UNRELATED_TARGET, PAGE_TARGET] });
  const conn = await client.connect();
  assert.equal(conn.targetUrl, "http://localhost:1420/");
  assert.equal(FakeWebSocket.instances[0].url, PAGE_TARGET.webSocketDebuggerUrl);
});

test("只有无关 page target（重试耗尽）→ CdpUnreachableError，披露脱敏 origin 且不泄露 query", async () => {
  const client = makeClient({ fetchJson: async () => [UNRELATED_TARGET] });
  await assert.rejects(() => client.connect(), (error) => {
    assert.ok(error instanceof CdpUnreachableError);
    assert.match(error.message, /没有 FaroPDF target/);
    assert.match(error.message, /https:\/\/wenshu\.court\.gov\.cn/); // 披露 origin 便于辨认挂的是谁
    assert.doesNotMatch(error.message, /super-secret-123/); // 绝不泄露敏感 query
    assert.match(error.guidance, /FAROPDF_CDP_TARGET/); // 降级指引说明显式覆盖通道
    return true;
  });
});

test("FAROPDF_CDP_TARGET 显式覆盖：放行默认 allowlist 之外的自定义 origin", async () => {
  process.env.FAROPDF_CDP_TARGET = "http://localhost:5173";
  try {
    const custom = {
      type: "page",
      webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/custom",
      url: "http://localhost:5173/?preview=1",
    };
    const client = makeClient({ fetchJson: async () => [custom] });
    const conn = await client.connect();
    assert.equal(conn.targetUrl, "http://localhost:5173/?preview=1");
  } finally {
    delete process.env.FAROPDF_CDP_TARGET;
  }
});

test("FAROPDF_CDP_TARGET 畸形条目 → fail-closed 构造期同步抛 CdpUnreachableError（不静默退回默认集）", async () => {
  process.env.FAROPDF_CDP_TARGET = "::not-a-url::";
  try {
    assert.throws(() => makeClient(), (error) => {
      assert.ok(error instanceof CdpUnreachableError);
      assert.match(error.message, /FAROPDF_CDP_TARGET/);
      return true;
    });
  } finally {
    delete process.env.FAROPDF_CDP_TARGET;
  }
});

test("无关 target 在前、FaroPDF target 后来才出现 → 重试内选到", async () => {
  let calls = 0;
  const client = makeClient({
    fetchJson: async () => {
      calls += 1;
      return calls < 3 ? [UNRELATED_TARGET] : [UNRELATED_TARGET, PAGE_TARGET];
    },
    connectRetries: 4,
  });
  const conn = await client.connect();
  assert.equal(conn.targetUrl, "http://localhost:1420/");
  assert.equal(calls, 3);
});

test("多个 FaroPDF target 命中 → 确定性取列表序第一个并披露候选", async () => {
  const second = {
    type: "page",
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/def",
    url: "http://localhost:1420/?window=second",
  };
  const client = makeClient({ fetchJson: async () => [PAGE_TARGET, second] });
  const conn = await client.connect();
  assert.equal(conn.targetUrl, "http://localhost:1420/");
  assert.equal(FakeWebSocket.instances[0].url, PAGE_TARGET.webSocketDebuggerUrl);
  assert.deepEqual(conn.targetCandidates, ["http://localhost:1420", "http://localhost:1420"]);
});

test("origin 边界：相似端口 14201 不因前缀相似误匹配 1420", async () => {
  const nearMiss = {
    type: "page",
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/near",
    url: "http://localhost:14201/",
  };
  const client = makeClient({ fetchJson: async () => [nearMiss] });
  await assert.rejects(() => client.connect(), (error) => {
    assert.ok(error instanceof CdpUnreachableError);
    assert.match(error.message, /http:\/\/localhost:14201/);
    return true;
  });
});

/* ─────────────── 连接层有界性（reviewer F2/F7/F8） ─────────────── */

/** 永不 open 也不 error 的假 socket：模拟端口接受 TCP 但 upgrade 悬挂。 */
class HangingWebSocket {
  constructor(url) {
    this.url = url;
    this.closed = false;
  }

  addEventListener() {}

  send() {
    throw new Error("WebSocket is not open");
  }

  close() {
    this.closed = true;
  }
}

test("WebSocket 握手悬挂 → connectTimeoutMs 内以 CdpUnreachableError 拒绝并清理 socket（F2）", async () => {
  const hanging = new HangingWebSocket("ws://127.0.0.1:9222/devtools/page/abc");
  const client = makeClient({ wsFactory: () => hanging, connectTimeoutMs: 20 });
  await assert.rejects(() => client.connect(), (error) => {
    assert.ok(error instanceof CdpUnreachableError);
    assert.match(error.message, /握手超时/);
    assert.match(error.guidance, /etv:dev/);
    return true;
  });
  assert.equal(hanging.closed, true);
});

test("socket 已关闭时 send 同步 throw → 归一为 { error }，不 reject 不悬空（F7）", async () => {
  const client = makeClient();
  const conn = await client.connect();
  FakeWebSocket.instances[0].send = () => {
    throw new Error("WebSocket is already in CLOSING or CLOSED state");
  };
  const response = await conn.send("Runtime.evaluate");
  assert.match(response.error.message, /WebSocket 发送失败/);
  const value = await conn.evaluate("1");
  assert.match(value.__error, /WebSocket 发送失败/);
});

test("close() 清空未决请求：立即以 { error } 收尾，不空等超时（F8）", async () => {
  const client = makeClient({ responder: () => undefined });
  const conn = await client.connect();
  const pending = conn.send("Runtime.evaluate");
  conn.close();
  const response = await pending;
  assert.match(response.error.message, /已关闭/);
  assert.equal(FakeWebSocket.instances[0].closed, true);
});

test("close 幂等（已断开不抛）", async () => {
  const client = makeClient();
  const conn = await client.connect();
  conn.close();
  conn.close();
  assert.equal(FakeWebSocket.instances[0].closed, true);
});
