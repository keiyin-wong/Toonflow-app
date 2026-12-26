// 共享服务器：保存共享项目的结构文档（按条目）与文件，转发条目改动和在线状态。见 docs/sharedProjects.md。
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import type { Request, Response } from "express";
import { createReadStream, createWriteStream, mkdir, readFile, readdir, rename, rm, stat, writeAtomic } from "@toonflow/file";
import conf from "@/utils/conf";
import {
  appendTrashLog, collectProjectReferences, deletedHashesForPath, ensureTrashState, findTrashedPathsReferencedByOps,
  moveUnusedFilesToTrash, repairPendingMoves, restoreFromTrash, summarizeTrashByPath, sweepProjectTrash,
  systemClock, trashEntriesForPath, trashRetentionMs,
  type Entries, type FileInfo, type PendingMove, type ShareClock, type TombstoneEntry, type TrashEntry, type TrashLogEntry,
} from "./trash";

export type { Entries, FileInfo, PendingMove, ShareClock, TombstoneEntry, TrashEntry, TrashLogEntry };
type Project = {
  id: string; name: string; createdAt: number; seq: number;
  docs: Record<string, Entries>; files: Record<string, FileInfo>;
  trash: Record<string, TrashEntry>; tombstones: Record<string, TombstoneEntry>; trashLog: TrashLogEntry[];
  pendingMoves?: PendingMove[];
  renamedDocs?: Record<string, string>;
  removedDocs?: Record<string, number>;
};
type Client = {
  clientId: string; token: string; projectId: string; name: string; color: string; state: unknown;
  res: Response | null; queue: string[]; lastSeen: number; removeTimer?: ReturnType<typeof setTimeout>;
};

const projects = new Map<string, Project>();
const clients = new Map<string, Client>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const projectQueues = new Map<string, Promise<unknown>>();
const trashClockState = new Map<string, { wall: number; mono: number }>();
/** 记录由 applyOps 自动恢复出来的回收站版本：若紧接着上传了同名不同内容的新文件，先把刚恢复出来的旧版放回回收站，保留满 14 天。 */
const autoRestoredEntries = new Map<string, { entry: TrashEntry; at: number }>();
const autoRestoreKeepWindowMs = 10 * 60 * 1000;
let loaded: Promise<void> | null = null;
let sweepTimer: ReturnType<typeof setInterval> | undefined;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

/** 同一共享项目的编辑、上传、移入回收站、恢复、定时清理与删除按顺序逐个执行，消除并发竞态。 */
function serialProject<T>(projectId: string, task: () => Promise<T>): Promise<T> {
  const next = (projectQueues.get(projectId) ?? Promise.resolve()).then(task, task);
  const settled = next.then(() => {}, () => {});
  projectQueues.set(projectId, settled);
  void settled.finally(() => {
    if (projectQueues.get(projectId) === settled) projectQueues.delete(projectId);
  });
  return next;
}

export const shareRoot = () => resolve(dirname(conf.path), "share");
const projectDirectory = (id: string) => resolve(shareRoot(), id);

function hostSettings() {
  const share = conf.get("settings", {}).share as { hostEnabled?: unknown; hostPassword?: unknown } | undefined;
  return { enabled: share?.hostEnabled === true && typeof share.hostPassword === "string" && !!share.hostPassword, password: typeof share?.hostPassword === "string" ? share.hostPassword : "" };
}

/** 请求头里的共享密码（客户端统一 URL 编码，可含中文）。 */
function requestKey(req: Request) {
  const raw = req.get("x-toonflow-share-key");
  if (raw === undefined) return undefined;
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function hostInfo(req: Request) {
  const { enabled, password } = hostSettings();
  const key = requestKey(req);
  return { enabled, authorized: enabled && key !== undefined && sameSecret(key, password) };
}

function sameSecret(a: string, b: string) {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/** 校验共享密码（请求头 x-toonflow-share-key）。 */
export function assertKey(req: Request) {
  const { enabled, password } = hostSettings();
  if (!enabled) fail("这台 Toonflow 没有开启共享服务器", 403);
  if (!sameSecret(requestKey(req) ?? "", password)) fail("共享密码不正确", 401);
}

/** 项目内相对路径：统一为 / 分隔，拒绝绝对路径、上级目录与隐藏项。 */
export function cleanPath(value: unknown) {
  if (typeof value !== "string" || !value.trim()) fail("缺少文件路径");
  const parts = value.replaceAll("\\", "/").split("/").filter(part => part && part !== ".");
  if (!parts.length || /^[a-z]:$/i.test(parts[0]!) || value.startsWith("/") || parts.some(part => part === ".." || part.startsWith(".") || /[\u0000-\u001f<>:"|?*]/.test(part))) {
    fail("文件路径无效");
  }
  return parts.join("/");
}

async function saveProjectNow(project: Project) {
  clearTimeout(saveTimers.get(project.id));
  saveTimers.delete(project.id);
  await mkdir(projectDirectory(project.id), { recursive: true });
  await writeAtomic(resolve(projectDirectory(project.id), "project.json"), JSON.stringify(project));
}

/** 收集在线成员正在编辑或生成中的节点 ID，保护其目录不被竞态移入回收站或清理。 */
function activeEditingNodeIds(projectId: string) {
  const ids = new Set<string>();
  for (const client of clients.values()) {
    if (client.projectId !== projectId || !client.state || typeof client.state !== "object") continue;
    const editing = (client.state as { editing?: unknown }).editing;
    const list = Array.isArray(editing) ? editing : editing ? [editing] : [];
    for (const item of list) {
      const key = item && typeof item === "object" ? (item as { key?: unknown }).key : undefined;
      if (typeof key === "string" && key.startsWith("node:")) ids.add(key.slice("node:".length));
    }
  }
  return ids;
}

async function load() {
  loaded ??= (async () => {
    const root = shareRoot();
    await mkdir(root, { recursive: true });
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const text = await readFile(resolve(root, entry.name, "project.json"), "utf8").catch(() => null);
      if (!text) continue;
      try {
        const raw = JSON.parse(text) as Partial<Project>;
        if (raw.id === entry.name) {
          const project: Project = ensureTrashState({
            id: raw.id, name: raw.name ?? "共享项目", createdAt: raw.createdAt ?? Date.now(),
            seq: raw.seq ?? 0, docs: raw.docs ?? {}, files: raw.files ?? {},
            trash: raw.trash, tombstones: raw.tombstones, trashLog: raw.trashLog,
            pendingMoves: Array.isArray(raw.pendingMoves) ? raw.pendingMoves : undefined,
            renamedDocs: raw.renamedDocs && typeof raw.renamedDocs === "object" ? raw.renamedDocs : undefined,
            removedDocs: raw.removedDocs && typeof raw.removedDocs === "object" ? raw.removedDocs : undefined,
          });
          // 启动时修复上次崩溃前未完成的移入回收站或恢复操作，确保不会留下缺失清单项或孤立文件。
          const repair = await repairPendingMoves(project, projectDirectory(project.id));
          projects.set(project.id, project);
          if (repair.repaired) await saveProjectNow(project);
        }
      } catch (error) { console.error("共享项目读取失败：", entry.name, error); }
    }
    if (!sweepTimer) {
      // 启动后稍候执行一次，之后每小时推进计时并清理满 14 天的回收站文件。
      setTimeout(() => void sweepAllTrash().catch(error => console.error("共享回收站清理失败：", error)), 10_000).unref();
      sweepTimer = setInterval(() => void sweepAllTrash().catch(error => console.error("共享回收站清理失败：", error)), 60 * 60 * 1000);
      sweepTimer.unref();
    }
  })();
  return loaded;
}

function scheduleSave(project: Project) {
  clearTimeout(saveTimers.get(project.id));
  saveTimers.set(project.id, setTimeout(() => {
    saveTimers.delete(project.id);
    void serialProject(project.id, async () => {
      if (projects.get(project.id) !== project) return;
      await mkdir(projectDirectory(project.id), { recursive: true });
      await writeAtomic(resolve(projectDirectory(project.id), "project.json"), JSON.stringify(project));
    }).catch(error => console.error("共享项目保存失败：", project.id, error));
  }, 500));
}

async function getProject(id: unknown) {
  await load();
  const project = typeof id === "string" ? projects.get(id) : undefined;
  if (!project) fail("共享项目不存在，可能已被删除", 404);
  return project;
}

export async function listProjects() {
  await load();
  return [...projects.values()].sort((a, b) => b.createdAt - a.createdAt).map(project => ({
    id: project.id, name: project.name, createdAt: project.createdAt,
    docs: Object.keys(project.docs).length, files: Object.keys(project.files).length,
    online: [...clients.values()].filter(client => client.projectId === project.id && client.res).length,
  }));
}

export async function createProject(name: string, docs: Record<string, Entries>) {
  await load();
  const project: Project = {
    id: randomUUID(), name: name.trim().slice(0, 80) || "共享项目", createdAt: Date.now(),
    seq: 0, docs: {}, files: {}, trash: {}, tombstones: {}, trashLog: [],
  };
  for (const [path, entries] of Object.entries(docs)) project.docs[cleanPath(path)] = entries;
  projects.set(project.id, project);
  await mkdir(resolve(projectDirectory(project.id), "files"), { recursive: true });
  await writeAtomic(resolve(projectDirectory(project.id), "project.json"), JSON.stringify(project));
  return { id: project.id, name: project.name };
}

export async function removeProject(id: string) {
  const target = await getProject(id);
  await serialProject(target.id, async () => {
    const project = projects.get(target.id);
    if (!project) return;
    // 先通知在线成员项目已删除，再断开，他们的界面据此提示转为本地项目，而不是一直重连。
    for (const client of [...clients.values()]) {
      if (client.projectId !== project.id) continue;
      send(client, { type: "projectRemoved" });
      dropClient(client, false);
    }
    projects.delete(project.id);
    trashClockState.delete(project.id);
    for (const key of [...autoRestoredEntries.keys()]) {
      if (key.startsWith(`${project.id}\0`)) autoRestoredEntries.delete(key);
    }
    clearTimeout(saveTimers.get(project.id));
    saveTimers.delete(project.id);
    await rm(projectDirectory(project.id), { recursive: true, force: true });
  });
}

// ---- 成员与事件 ----

function send(client: Client, event: unknown) {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  if (client.res && !client.res.destroyed) client.res.write(line);
  else if (client.queue.length < 5000) client.queue.push(line);
}

function broadcast(projectId: string, event: unknown, except?: string) {
  for (const client of clients.values()) if (client.projectId === projectId && client.clientId !== except) send(client, event);
}

const peer = (client: Client) => ({ clientId: client.clientId, name: client.name, color: client.color, state: client.state });

function dropClient(client: Client, notify: boolean) {
  clearTimeout(client.removeTimer);
  clients.delete(client.token);
  if (client.res && !client.res.destroyed) client.res.end();
  if (notify) broadcast(client.projectId, { type: "leave", clientId: client.clientId });
}

export function clientOf(token: unknown) {
  const client = typeof token === "string" ? clients.get(token) : undefined;
  if (!client) fail("共享连接已失效，请重新连接", 410);
  client.lastSeen = Date.now();
  return client;
}

export async function join(projectId: string, name: string, color: string) {
  const project = await getProject(projectId);
  const client: Client = {
    clientId: randomUUID(), token: randomUUID(), projectId: project.id, name: name.trim().slice(0, 40) || "成员", color: /^#[0-9a-f]{6}$/i.test(color) ? color : "#409eff",
    state: null, res: null, queue: [], lastSeen: Date.now(),
  };
  clients.set(client.token, client);
  // 加入后一直没有接上事件流的连接按断线处理。
  client.removeTimer = setTimeout(() => dropClient(client, true), 60000);
  return {
    clientId: client.clientId, token: client.token, name: project.name, seq: project.seq, docs: project.docs, files: project.files,
    renamedDocs: { ...(project.renamedDocs ?? {}) },
    removedDocs: { ...(project.removedDocs ?? {}) },
    peers: [...clients.values()].filter(item => item.projectId === project.id && item !== client).map(peer),
  };
}

/** 事件流：断开后保留 60 秒，期间的事件排队，重新接上后补发。 */
export function attachEvents(req: Request, res: Response) {
  const client = clientOf(req.query.token);
  clearTimeout(client.removeTimer);
  if (client.res && !client.res.destroyed) client.res.end();
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  res.write(": connected\n\n");
  client.res = res;
  for (const line of client.queue.splice(0)) res.write(line);
  broadcast(client.projectId, { type: "presence", ...peer(client) }, client.clientId);
  const heartbeat = setInterval(() => { if (!res.destroyed) res.write(": keepalive\n\n"); }, 15000);
  const socket = req.socket;
  const close = () => {
    clearInterval(heartbeat);
    res.off("close", close);
    socket.off("close", close);
    if (client.res !== res) return;
    client.res = null;
    client.removeTimer = setTimeout(() => dropClient(client, true), 60000);
  };
  res.once("close", close);
  socket.once("close", close);
}

export function leave(token: unknown) {
  const client = typeof token === "string" ? clients.get(token) : undefined;
  if (client) dropClient(client, true);
}

export function setPresence(token: unknown, state: unknown) {
  const client = clientOf(token);
  client.state = state;
  broadcast(client.projectId, { type: "presence", ...peer(client) }, client.clientId);
}

// ---- 结构文档 ----

export type Op = { k: string; v: string | null };

function isDocCreationOps(ops: Op[]) {
  return ops.some(op => (op.k === "toonflowCanvas" || op.k === "toonflowVideo") && op.v === "true");
}

const maxTrackedDocHistory = 500;

function trimMap<T>(record: Record<string, T>) {
  const keys = Object.keys(record);
  if (keys.length <= maxTrackedDocHistory) return;
  for (const key of keys.slice(0, keys.length - maxTrackedDocHistory)) delete record[key];
}

function sameDocPath(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

function clearTrackedDoc<T>(record: Record<string, T> | undefined, doc: string) {
  if (!record) return;
  for (const key of Object.keys(record)) {
    if (sameDocPath(key, doc)) delete record[key];
  }
}

function findTrackedValue<T>(record: Record<string, T> | undefined, doc: string): T | undefined {
  if (!record) return undefined;
  if (Object.prototype.hasOwnProperty.call(record, doc)) return record[doc];
  for (const [key, value] of Object.entries(record)) {
    if (sameDocPath(key, doc)) return value;
  }
  return undefined;
}

function resolveRenamedDoc(project: Project, doc: string): string | null {
  const map = project.renamedDocs;
  if (!map) return null;
  let current = doc;
  const visited = new Set<string>();
  while (!visited.has(current.toLowerCase())) {
    visited.add(current.toLowerCase());
    const next = findTrackedValue(map, current);
    if (!next) break;
    current = next;
  }
  if (sameDocPath(current, doc)) return null;
  if (project.docs[current]) return current;
  for (const existingKey of Object.keys(project.docs)) {
    if (sameDocPath(existingKey, current)) return existingKey;
  }
  return null;
}

export type ApplyOpsResult = { n: number; doc?: string; rejected?: "missing" | "removed" };

/**
 * 应用一批条目改动并广播给所有人（包括发送者，用于确认）。
 * - 命中已重命名文档的并发编辑自动重定向到新文档路径；
 * - 命中不存在文档且不含类型标记的局部编辑：绝不伪造 docRemoved 删除作者画布，仅返回 rejected 原因供客户端安全处理；
 * - 若改动重新引用了回收站文件则自动恢复。
 */
export async function applyOps(token: unknown, docPath: unknown, ops: Op[], seq: number): Promise<ApplyOpsResult> {
  const client = clientOf(token);
  const requestedDoc = cleanPath(docPath);
  return serialProject(client.projectId, async () => {
    const project = await getProject(client.projectId);
    let doc = requestedDoc;
    let existing = project.docs[doc];
    if (!existing && !isDocCreationOps(ops)) {
      const renamedTarget = resolveRenamedDoc(project, doc);
      if (renamedTarget) {
        doc = renamedTarget;
        existing = project.docs[doc];
      } else {
        const rejected: "missing" | "removed" = findTrackedValue(project.removedDocs, doc) ? "removed" : "missing";
        return { n: project.seq, rejected };
      }
    }
    if (!existing) {
      // 旧名称再次作为新画布存在时，立即清除旧的删除/重命名追踪记录（含大小写变体）。
      clearTrackedDoc(project.removedDocs, doc);
      clearTrackedDoc(project.renamedDocs, doc);
    }
    const entries = existing ?? (project.docs[doc] = {});
    for (const op of ops) {
      if (op.v === null) {
        if ((op.k === "toonflowCanvas" || op.k === "toonflowVideo")) {
          const other = op.k === "toonflowCanvas" ? "toonflowVideo" : "toonflowCanvas";
          if (entries[other] !== "true") continue;
        }
        delete entries[op.k];
      } else {
        entries[op.k] = op.v;
      }
    }
    project.seq++;
    const revivedPaths = findTrashedPathsReferencedByOps(project, ops);
    const revived = revivedPaths.length
      ? (await restoreFromTrash(project, projectDirectory(project.id), {
        paths: revivedPaths, reason: "autoRestore", actor: client.name, persist: () => saveProjectNow(project),
      })).restored
      : [];
    if (!revived.length) scheduleSave(project);
    broadcast(project.id, { type: "ops", doc, ops, from: client.clientId, seq, n: project.seq });
    for (const { path, info, entry } of revived) {
      autoRestoredEntries.set(`${project.id}\0${path}`, { entry, at: Date.now() });
      // 自动恢复不设置 from，让触发撤销或重连的成员也同步拉取/确认本地副本。
      broadcast(project.id, { type: "fileChanged", path, ...info });
    }
    return doc !== requestedDoc ? { n: project.seq, doc } : { n: project.seq };
  });
}

export async function removeDoc(token: unknown, docPath: unknown) {
  const client = clientOf(token);
  const doc = cleanPath(docPath);
  await serialProject(client.projectId, async () => {
    const project = await getProject(client.projectId);
    delete project.docs[doc];
    project.removedDocs ??= {};
    clearTrackedDoc(project.removedDocs, doc);
    project.removedDocs[doc] = Date.now();
    trimMap(project.removedDocs);
    if (project.renamedDocs) {
      clearTrackedDoc(project.renamedDocs, doc);
      for (const [oldPath, newPath] of Object.entries(project.renamedDocs)) {
        if (sameDocPath(newPath, doc)) delete project.renamedDocs[oldPath];
      }
    }
    project.seq++;
    scheduleSave(project);
    broadcast(project.id, { type: "docRemoved", doc, from: client.clientId });
  });
}

export async function renameDoc(token: unknown, from: unknown, to: unknown) {
  const client = clientOf(token);
  const source = cleanPath(from);
  const target = cleanPath(to);
  await serialProject(client.projectId, async () => {
    const project = await getProject(client.projectId);
    if (!project.docs[source]) return;
    project.docs[target] = project.docs[source];
    delete project.docs[source];
    if (!sameDocPath(source, target)) {
      project.renamedDocs ??= {};
      for (const [oldPath, mapped] of Object.entries(project.renamedDocs)) {
        if (sameDocPath(mapped, source)) project.renamedDocs[oldPath] = target;
      }
      clearTrackedDoc(project.renamedDocs, source);
      project.renamedDocs[source] = target;
      clearTrackedDoc(project.renamedDocs, target);
      trimMap(project.renamedDocs);
      clearTrackedDoc(project.removedDocs, target);
    }
    project.seq++;
    scheduleSave(project);
    broadcast(project.id, { type: "docRenamed", from: source, to: target, by: client.clientId });
  });
}

// ---- 文件 ----

export async function fileManifest(projectId: unknown) {
  return { ...(await getProject(projectId)).files };
}

export async function fileManifestWithTrash(projectId: unknown) {
  const project = await getProject(projectId);
  return { files: { ...project.files }, trash: summarizeTrashByPath(project), tombstones: { ...project.tombstones } };
}

export async function trashFiles(
  projectId: unknown,
  options: { token?: unknown; paths?: unknown[]; prefixes?: unknown[]; reason: string; actionId?: string; actor?: string },
) {
  const client = typeof options.token === "string" && options.token ? clients.get(options.token) : undefined;
  const resolvedProject = await getProject(client?.projectId ?? projectId);
  const paths = (options.paths ?? []).flatMap(item => {
    try { return [cleanPath(item)]; } catch { return []; }
  });
  const prefixes = (options.prefixes ?? []).flatMap(item => {
    try { return [cleanPath(item)]; } catch { return []; }
  });
  const actor = client?.name ?? options.actor;
  return serialProject(resolvedProject.id, async () => {
    const project = await getProject(resolvedProject.id);
    const result = await moveUnusedFilesToTrash(project, projectDirectory(project.id), {
      paths, prefixes, reason: options.reason, actionId: options.actionId, actor,
      extraActiveNodeIds: activeEditingNodeIds(project.id),
      persist: () => saveProjectNow(project),
    });
    if (result.blocked) console.warn("共享回收站已中止清理：", project.id, result.blocked);
    for (const path of result.trashed) {
      const entry = trashEntriesForPath(project, path)[0];
      if (entry) broadcast(project.id, { type: "fileTrashed", path, hash: entry.hash, actionId: entry.actionId, from: client?.clientId });
    }
    return result;
  });
}

export async function listTrash(projectId: unknown) {
  const project = await getProject(projectId);
  const items = Object.values(project.trash)
    .sort((a, b) => b.trashedAt - a.trashedAt)
    .map(entry => ({ ...entry, remainingMs: Math.max(0, trashRetentionMs - entry.elapsedMs) }));
  return { items, log: [...project.trashLog].reverse(), retentionMs: trashRetentionMs };
}

export async function restoreTrash(
  projectId: unknown,
  options: { trashIds?: unknown[]; paths?: unknown[]; actionId?: string; since?: number; actor?: string },
) {
  const resolvedProject = await getProject(projectId);
  const trashIds = options.trashIds?.filter((item): item is string => typeof item === "string" && !!item.trim());
  const paths = options.paths?.map(item => cleanPath(item));
  if (!trashIds?.length && !paths?.length && !options.actionId && options.since === undefined) {
    fail("请指定要恢复的回收站版本 trashIds、文件路径 paths、删除批次 actionId 或起始时间 since");
  }
  return serialProject(resolvedProject.id, async () => {
    const project = await getProject(resolvedProject.id);
    const result = await restoreFromTrash(project, projectDirectory(project.id), {
      trashIds, paths, actionId: options.actionId, since: options.since, reason: "manualRestore", actor: options.actor,
      persist: () => saveProjectNow(project),
    });
    for (const { path, info } of result.restored) {
      broadcast(project.id, { type: "fileChanged", path, ...info });
    }
    return { restored: result.restored.map(item => item.path), missing: result.missing };
  });
}

export async function sweepAllTrash(clock: ShareClock = systemClock) {
  await load();
  for (const projectId of [...projects.keys()]) {
    await serialProject(projectId, async () => {
      const project = projects.get(projectId);
      if (!project) return;
      const result = await sweepProjectTrash(project, projectDirectory(project.id), trashClockState, {
        extraActiveNodeIds: activeEditingNodeIds(project.id),
        clock,
        persist: () => saveProjectNow(project),
      });
      if (result.blocked) console.warn("共享回收站定期清理已中止：", project.id, result.blocked);
      for (const { path, info } of result.restored) {
        broadcast(project.id, { type: "fileChanged", path, ...info });
      }
    });
  }
}

export async function filePath(projectId: unknown, path: unknown) {
  const project = await getProject(projectId);
  const relative = cleanPath(path);
  if (!project.files[relative]) fail("共享服务器上没有这个文件", 404);
  const root = resolve(projectDirectory(project.id), "files");
  const target = resolve(root, ...relative.split("/"));
  if (!target.startsWith(root + sep)) fail("文件路径无效");
  return { target, info: project.files[relative] };
}

/**
 * 接收上传：边写临时文件边计算 SHA-256，与声明一致后进入项目串行队列原子提交。
 * - 仅当文件不在活跃区、上传内容的真实哈希等于已删除哈希且当前无引用时，静默吸收（兼容旧版客户端重传垃圾）。
 * - 同名新文件内容（哈希不同）即使尚未被引用也会正常保存；且保留回收站中同路径的所有旧版本满 14 天。
 */
export async function putFile(req: Request, projectId: unknown, path: unknown, declaredHash: unknown, from: unknown) {
  const initialProject = await getProject(projectId);
  const relative = cleanPath(path);
  const projectDir = projectDirectory(initialProject.id);
  const root = resolve(projectDir, "files");
  const target = resolve(root, ...relative.split("/"));
  if (!target.startsWith(root + sep)) fail("文件路径无效");
  await mkdir(projectDir, { recursive: true });
  const temporary = resolve(projectDir, `upload-${randomUUID()}.tmp`);
  const hash = createHash("sha256");
  let size = 0;
  try {
    await new Promise<void>((done, reject) => {
      const output = createWriteStream(temporary);
      req.on("data", (chunk: Buffer) => { hash.update(chunk); size += chunk.length; });
      req.on("error", reject);
      output.on("error", reject);
      output.on("finish", () => done());
      req.pipe(output);
    });
    const digest = hash.digest("hex");
    if (typeof declaredHash === "string" && declaredHash && declaredHash !== digest) fail("上传的文件不完整，请重试");

    return await serialProject(initialProject.id, async () => {
      const project = await getProject(initialProject.id);
      if (project.files[relative]?.hash === digest) return project.files[relative];

      const deletedHashes = deletedHashesForPath(project, relative);
      const existingTrashVersions = trashEntriesForPath(project, relative);
      const clientSupportsTrash = req.get("x-toonflow-share-trash") === "1" || req.query.readd === "1";
      // 仅当旧版客户端重传（不带新协议标记）、真实哈希严格等于已删除哈希、引用扫描成功且确认无引用时，才静默吸收垃圾。
      // 若扫描失败（文档不可读）或新版客户端主动重新添加文件，则正常保存，绝不丢弃上传。
      if (!project.files[relative] && deletedHashes.has(digest)) {
        if (!clientSupportsTrash) {
          const scan = await collectProjectReferences(project, projectDir, activeEditingNodeIds(project.id));
          if (scan.ok && !scan.isReferenced(relative)) {
            const matchedTrash = existingTrashVersions.find(item => item.hash === digest) ?? existingTrashVersions[0];
            return {
              size: matchedTrash?.size ?? size,
              hash: digest,
              version: matchedTrash?.version ?? 0,
              updatedAt: Date.now(),
            };
          }
        }
        const matchingTrash = existingTrashVersions.find(item => item.hash === digest);
        if (matchingTrash && !clientSupportsTrash) {
          const { restored } = await restoreFromTrash(project, projectDir, {
            trashIds: [matchingTrash.trashId], reason: "autoRestoreOnUpload", persist: () => saveProjectNow(project),
          });
          if (restored.length) {
            broadcast(project.id, { type: "fileChanged", path: relative, ...restored[0]!.info });
            return restored[0]!.info;
          }
        }
      }

      await mkdir(dirname(target), { recursive: true });
      // 若目标文件刚由 applyOps 从回收站自动恢复，而被同名不同内容的新上传覆盖，先把旧版本原样放回回收站，保留其原本的 14 天计时。
      const autoKey = `${project.id}\0${relative}`;
      const autoRestored = autoRestoredEntries.get(autoKey);
      if (autoRestored) {
        autoRestoredEntries.delete(autoKey);
        if (
          Date.now() - autoRestored.at <= autoRestoreKeepWindowMs &&
          project.files[relative]?.hash === autoRestored.entry.hash &&
          autoRestored.entry.hash !== digest
        ) {
          const trashRoot = resolve(projectDir, "trash");
          await mkdir(trashRoot, { recursive: true });
          const restoreTrashTarget = resolve(trashRoot, autoRestored.entry.trashId);
          await rename(target, restoreTrashTarget).catch(() => {});
          if (await stat(restoreTrashTarget).then(s => s.isFile()).catch(() => false)) {
            project.trash[autoRestored.entry.trashId] = autoRestored.entry;
          }
        }
      }
      await rename(temporary, target);
      const maxVersion = Math.max(
        project.files[relative]?.version ?? 0,
        ...existingTrashVersions.map(item => item.version),
      );
      const info: FileInfo = { size, hash: digest, version: maxVersion + 1, updatedAt: Date.now() };
      project.files[relative] = info;
      // 绝不删除回收站中同路径的历史版本，让旧版本完整保留满 14 天。
      if (deletedHashes.has(digest)) {
        appendTrashLog(project, { at: info.updatedAt, event: "restored", path: relative, reason: "reuploadReferenced" });
        await saveProjectNow(project);
      } else if (deletedHashes.size > 0) {
        await saveProjectNow(project);
      } else {
        scheduleSave(project);
      }
      broadcast(project.id, { type: "fileChanged", path: relative, ...info, from: typeof from === "string" ? from : undefined });
      return info;
    });
  } finally {
    await rm(temporary, { force: true });
  }
}

export function streamFile(target: string, res: Response) {
  return stat(target).then(info => {
    res.set({ "Content-Type": "application/octet-stream", "Content-Length": String(info.size), "Cache-Control": "no-store" });
    createReadStream(target).pipe(res);
  });
}
