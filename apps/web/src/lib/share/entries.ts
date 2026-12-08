// 共享文档的条目编码：顶层数组里带 id 的对象各占一条（`nodes/<id>`），另有顺序条目（`nodes#`）；其他顶层字段各占一条。
// 条目值是 JSON 文本，按条目比较差异，同步时只发送变化的条目。见 docs/sharedProjects.md。

export type Entries = Map<string, string>;
export type Op = { k: string; v: string | null };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** 数组里每一项都是带唯一字符串 id 的对象时按条目拆开。 */
function keyedArray(value: unknown): value is { id: string }[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

export function encode(doc: Record<string, unknown>, skip: (key: string, item: Record<string, unknown>) => Record<string, unknown> = (_key, item) => item) {
  const entries: Entries = new Map();
  for (const [key, value] of Object.entries(doc)) {
    if (value === undefined) continue;
    if (keyedArray(value)) {
      entries.set(`${key}#`, JSON.stringify(value.map(item => item.id)));
      for (const item of value) entries.set(`${key}/${item.id}`, JSON.stringify(skip(key, item as Record<string, unknown>)));
    } else entries.set(key, JSON.stringify(value));
  }
  return entries;
}

export function decode(entries: Entries) {
  const doc: Record<string, unknown> = {};
  const lists = new Map<string, Map<string, unknown>>();
  for (const [key, text] of entries) {
    const slash = key.indexOf("/");
    if (slash > 0) {
      const list = key.slice(0, slash);
      if (!lists.has(list)) lists.set(list, new Map());
      lists.get(list)!.set(key.slice(slash + 1), JSON.parse(text));
    } else if (!key.endsWith("#")) doc[key] = JSON.parse(text);
  }
  for (const [key, text] of entries) {
    if (!key.endsWith("#")) continue;
    const list = key.slice(0, -1);
    const items = lists.get(list) ?? new Map<string, unknown>();
    // 两人同时增加条目时顺序条目以后到者为准，另一人新增的条目补在末尾，不会丢。
    const order = (JSON.parse(text) as string[]).filter(id => items.has(id));
    const seen = new Set(order);
    doc[list] = [...order, ...[...items.keys()].filter(id => !seen.has(id))].map(id => items.get(id));
  }
  for (const [list, items] of lists) if (!(list in doc)) doc[list] = [...items.values()];
  return doc;
}

export function diff(before: Entries, after: Entries): Op[] {
  const ops: Op[] = [];
  for (const [k, v] of after) if (before.get(k) !== v) ops.push({ k, v });
  for (const k of before.keys()) if (!after.has(k)) ops.push({ k, v: null });
  return ops;
}

/** 条目值里出现的工作区相对文件路径（图片、视频、音频等），用于推送和下载文件。 */
export function filePaths(values: Iterable<string>) {
  const found = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 8) return;
    if (typeof value === "string") {
      const path = value.replaceAll("\\", "/");
      if (path.length < 400 && /^[^:?#*<>|"]+\.[a-z0-9]{2,5}$/i.test(path) && !path.startsWith("/") && !path.split("/").some(part => part === ".." || part.startsWith("."))) found.add(path);
    } else if (Array.isArray(value)) for (const item of value) visit(item, depth + 1);
    else if (isRecord(value)) for (const item of Object.values(value)) visit(item, depth + 1);
  };
  for (const text of values) {
    try { visit(JSON.parse(text), 0); } catch { /* 非 JSON 条目跳过 */ }
  }
  return found;
}

/**
 * 把条目改动直接应用到已解码的文档上：只替换变化的条目，其余对象保持原引用。
 * 用于把别人的改动并进本地内容和撤销历史（rebase），撤销时只退回自己的改动。
 */
export function patchDoc<T extends object>(doc: T, ops: Op[]): T {
  const next = { ...doc } as Record<string, unknown>;
  const lists = new Map<string, { items: Map<string, unknown>; order?: string[] }>();
  const listOf = (name: string) => {
    let list = lists.get(name);
    if (!list) {
      const current = keyedArray(next[name]) ? next[name] as { id: string }[] : [];
      list = { items: new Map(current.map(item => [item.id, item])) };
      lists.set(name, list);
    }
    return list;
  };
  for (const { k, v } of ops) {
    const slash = k.indexOf("/");
    if (slash > 0) {
      const list = listOf(k.slice(0, slash));
      if (v === null) list.items.delete(k.slice(slash + 1));
      else list.items.set(k.slice(slash + 1), JSON.parse(v));
    } else if (k.endsWith("#")) listOf(k.slice(0, -1)).order = v === null ? [] : JSON.parse(v);
    else if (v === null) delete next[k];
    else next[k] = JSON.parse(v);
  }
  for (const [name, list] of lists) {
    const order = (list.order ?? (keyedArray(next[name]) ? (next[name] as { id: string }[]).map(item => item.id) : [])).filter(id => list.items.has(id));
    const seen = new Set(order);
    next[name] = [...order, ...[...list.items.keys()].filter(id => !seen.has(id))].map(id => list.items.get(id));
  }
  return next as T;
}
