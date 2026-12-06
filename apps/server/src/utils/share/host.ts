// 共享服务器：保存共享项目的结构文档（按条目）与文件，转发条目改动和在线状态。见 docs/sharedProjects.md。
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import type { Request, Response } from "express";
import { createReadStream, createWriteStream, mkdir, readFile, readdir, rename, rm, stat, writeAtomic } from "@toonflow/file";
import conf from "@/utils/conf";

export type Entries = Record<string, string>;
export type FileInfo = { size: number; hash: string; version: number; updatedAt: number };
type Project = { id: string; name: string; createdAt: number; seq: number; docs: Record<string, Entries>; files: Record<string, FileInfo> };
type Client = {
  clientId: string; token: string; projectId: string; name: string; color: string; state: unknown;
  res: Response | null; queue: string[]; lastSeen: number; removeTimer?: ReturnType<typeof setTimeout>;
};

const projects = new Map<string, Project>();
const clients = new Map<string, Client>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let loaded: Promise<void> | null = null;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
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

async function load() {
  loaded ??= (async () => {
    const root = shareRoot();
    await mkdir(root, { recursive: true });
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const text = await readFile(resolve(root, entry.name, "project.json"), "utf8").catch(() => null);
      if (!text) continue;
      try {
        const project = JSON.parse(text) as Project;
        if (project.id === entry.name) projects.set(project.id, { ...project, seq: project.seq ?? 0, docs: project.docs ?? {}, files: project.files ?? {} });
      } catch (error) { console.error("共享项目读取失败：", entry.name, error); }
    }
  })();
  return loaded;
}

function scheduleSave(project: Project) {
  clearTimeout(saveTimers.get(project.id));
  saveTimers.set(project.id, setTimeout(() => {
    saveTimers.delete(project.id);
    void (async () => {
      await mkdir(projectDirectory(project.id), { recursive: true });
      await writeAtomic(resolve(projectDirectory(project.id), "project.json"), JSON.stringify(project));
    })().catch(error => console.error("共享项目保存失败：", project.id, error));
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
  const project: Project = { id: randomUUID(), name: name.trim().slice(0, 80) || "共享项目", createdAt: Date.now(), seq: 0, docs: {}, files: {} };
  for (const [path, entries] of Object.entries(docs)) project.docs[cleanPath(path)] = entries;
  projects.set(project.id, project);
  await mkdir(resolve(projectDirectory(project.id), "files"), { recursive: true });
  await writeAtomic(resolve(projectDirectory(project.id), "project.json"), JSON.stringify(project));
  return { id: project.id, name: project.name };
}

export async function removeProject(id: string) {
  const project = await getProject(id);
  // 先通知在线成员项目已删除，再断开，他们的界面据此提示转为本地项目，而不是一直重连。
  for (const client of [...clients.values()]) {
    if (client.projectId !== project.id) continue;
    send(client, { type: "projectRemoved" });
    dropClient(client, false);
  }
  projects.delete(project.id);
  clearTimeout(saveTimers.get(project.id));
  await rm(projectDirectory(project.id), { recursive: true, force: true });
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

/** 应用一批条目改动并广播给所有人（包括发送者，用于确认）；返回服务器序号。 */
export async function applyOps(token: unknown, docPath: unknown, ops: Op[], seq: number) {
  const client = clientOf(token);
  const project = await getProject(client.projectId);
  const doc = cleanPath(docPath);
  const entries = project.docs[doc] ??= {};
  for (const op of ops) {
    if (op.v === null) delete entries[op.k];
    else entries[op.k] = op.v;
  }
  project.seq++;
  scheduleSave(project);
  broadcast(project.id, { type: "ops", doc, ops, from: client.clientId, seq, n: project.seq });
  return project.seq;
}

export async function removeDoc(token: unknown, docPath: unknown) {
  const client = clientOf(token);
  const project = await getProject(client.projectId);
  const doc = cleanPath(docPath);
  delete project.docs[doc];
  project.seq++;
  scheduleSave(project);
  broadcast(project.id, { type: "docRemoved", doc, from: client.clientId });
}

export async function renameDoc(token: unknown, from: unknown, to: unknown) {
  const client = clientOf(token);
  const project = await getProject(client.projectId);
  const source = cleanPath(from);
  const target = cleanPath(to);
  if (!project.docs[source]) return;
  project.docs[target] = project.docs[source];
  delete project.docs[source];
  project.seq++;
  scheduleSave(project);
  broadcast(project.id, { type: "docRenamed", from: source, to: target, by: client.clientId });
}

// ---- 文件 ----

export async function fileManifest(projectId: unknown) {
  return (await getProject(projectId)).files;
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

/** 接收上传：边写临时文件边计算 SHA-256，与声明一致后替换；内容相同则跳过。 */
export async function putFile(req: Request, projectId: unknown, path: unknown, declaredHash: unknown, from: unknown) {
  const project = await getProject(projectId);
  const relative = cleanPath(path);
  if (typeof declaredHash === "string" && project.files[relative]?.hash === declaredHash) {
    req.resume();
    return project.files[relative];
  }
  const root = resolve(projectDirectory(project.id), "files");
  const target = resolve(root, ...relative.split("/"));
  if (!target.startsWith(root + sep)) fail("文件路径无效");
  await mkdir(dirname(target), { recursive: true });
  const temporary = resolve(projectDirectory(project.id), `upload-${randomUUID()}.tmp`);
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
    await rename(temporary, target);
    const info: FileInfo = { size, hash: digest, version: (project.files[relative]?.version ?? 0) + 1, updatedAt: Date.now() };
    project.files[relative] = info;
    scheduleSave(project);
    broadcast(project.id, { type: "fileChanged", path: relative, ...info, from: typeof from === "string" ? from : undefined });
    return info;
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
