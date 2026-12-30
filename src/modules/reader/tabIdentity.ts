// 卷内指纹可能在另存时原样保留。按完整字节与来源的摘要区分副本，存储键不含路径。
function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

export async function sourceKey(bytes: Uint8Array, source: string) {
  if (!globalThis.crypto?.subtle) return null;
  const [content, origin] = await Promise.all([
    crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)),
  ]);
  return hex(content) + "." + hex(origin);
}

// 浏览器 File 不公开目录。同名同字节再次打开时分配独立位置和批注槽，关闭后释放。
export function createDocumentKeys() {
  const live = new Set<string>();
  return (base: string) => {
    let key = base;
    let suffix = 2;
    while (live.has(key)) key = base + "." + suffix++;
    live.add(key);
    return { key, release: () => { live.delete(key); } };
  };
}
export type AcquireDocumentKey = ReturnType<typeof createDocumentKeys>;
