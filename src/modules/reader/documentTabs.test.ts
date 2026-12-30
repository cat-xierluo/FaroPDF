import { expect, test } from "vitest";
import { initialDeck, tabReducer } from "./documentTabs";
import { createDocumentKeys, sourceKey } from "./tabIdentity";

const paths = ["/a/材料.pdf", "/b/材料.pdf", "/a/材料.pdf", "/c/清单.pdf"];
const requests = paths.map(path => ({ path, source: "tauri-file-drop" as const }));

test("同路径激活原页，同名不同路径不合并，排序与后台关闭保持前台和编号", () => {
  let d = tabReducer(initialDeck, { type: "open", requests });
  expect(d.tabs.map(t => [t.id, t.ordinal])).toEqual([[1, 1], [2, 2], [3, 1]]);
  expect(d.active).toBe(1);
  d = tabReducer(d, { type: "open", requests: [requests[1]] });
  expect(d.active).toBe(2);
  d = tabReducer(d, { type: "move", id: 2, to: 0 });
  expect(d.tabs.map(t => [t.id, t.ordinal])).toEqual([[2, 2], [1, 1], [3, 1]]);
  d = tabReducer(d, { type: "close", id: 1 });
  expect(d.active).toBe(2);
  expect(tabReducer(d, { type: "state", id: 1, state: "ready" })).toBe(d);
  d = tabReducer(d, { type: "close", id: 2 });
  expect(d.active).toBe(3);
  expect(tabReducer(d, { type: "close", id: 3 })).toMatchObject({ active: 0, next: 4, tabs: [] });
});

test("来源、字节任一变化都独立保存，同时打开同名副本不复用活动槽", async () => {
  const bytes = new Uint8Array([1, 2]);
  const key = await sourceKey(bytes, paths[0]);
  expect(key).toMatch(/^[0-9a-f]{64}\.[0-9a-f]{64}$/);
  expect(await sourceKey(bytes, paths[1])).not.toBe(key);
  expect(await sourceKey(bytes.slice(1), paths[0])).not.toBe(key);
  const acquire = createDocumentKeys();
  const first = acquire(key!), other = acquire(key!);
  expect(other.key).not.toBe(first.key);
  first.release();
  expect(acquire(key!).key).toBe(first.key);
  expect(acquire(key!).key).not.toBe(other.key);
});


test("新建空白标签保留原文档，打开文件只替换空标签", () => {
  let d = tabReducer(initialDeck, {type:"open", requests:[requests[0]]});
  const previous = d.active;
  d = tabReducer(d, {type:"new"});
  expect(d.tabs.map(t=>t.state)).toEqual(["loading","empty"]);
  expect(d.tabs[1].request).toBeUndefined();
  d = tabReducer(d, {type:"open", requests:[requests[1]], replace:d.active});
  expect(d.tabs.map(t=>t.request?.path)).toEqual([paths[0],paths[1]]);
  expect(d.tabs[0].id).toBe(previous);
  expect(d.active).toBe(d.tabs[1].id);
});
