// 共享项目在本机一侧的文件同步：推送本地新文件、下载服务器上的文件、全量对账。结构文档由浏览器实时同步，这里跳过。
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import { lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeAtomic } from "@toonflow/file";
import conf from "@/utils/conf";
import { removeWorkspaceFile } from "@/utils/workspace/files";
import type { FileInfo, TombstoneEntry } from "@/utils/share/host";
import { extractBlendReferencesFromFile, extractPathsFromText, extractPathsFromValue, textContainsPath } from "@/utils/share/trash";

export const markerName = "toonflowShare.json";
const stateFolder = ".toonflowShare";
type Marker = { id: string; name: string; server: string };
type LocalState = { files: Record<string, { size: number; mtimeMs: number; hash: string; synced?: string }> };
export type SyncProgress = { running: boolean; phase: string; total: number; done: number; bytes: number; pushed: number; pulled: number; conflicts: string[]; error: string; finishedAt: number };

const jobs = new Map<string, { promise: Promise<void>; progress: SyncProgress }>();
const queues = new Map<string, Promise<unknown>>();

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

/** 同一项目的推送、下载、对账依次进行，避免同时改同一份本地状态。 */
function serial<T>(directory: string, task: () => Promise<T>) {
  const next = (queues.get(directory) ?? Promise.resolve()).then(task, task);
  queues.set(directory, next.catch(() => {}));
  return next;
}

export async function readMarker(directory: string): Promise<Marker> {
  const text = await readFile(resolve(directory, markerName), "utf8").catch(() => fail("这个项目不是共享项目", 404));
  const marker = JSON.parse(text) as Partial<Marker> & { left?: boolean };
  if (typeof marker.id !== "string" || typeof marker.server !== "string") fail("共享标记文件无效");
  // 已退出共享：标记留着以便重新加入，期间按本地项目处理，不推送也不下载。
  if (marker.left === true) fail("这个项目已退出共享", 404);
  return { id: marker.id, name: typeof marker.name === "string" ? marker.name : "", server: marker.server };
}

function remote(marker: Marker) {
  const share = conf.get("settings", {}).share as { password?: unknown } | undefined;
  const base = marker.server.replace(/\/+$/, "");
  const key = typeof share?.password === "string" ? share.password : "";
  return {
    url: (path: string, query: Record<string, string>) => `${base}/api/share/${path}?${new URLSearchParams(query)}`,
    // 密码可能含中文，请求头里统一用 URL 编码。
    headers: { "x-toonflow-share-key": encodeURIComponent(key) },
  };
}

/**
 * 请求共享服务器的超时：连接卡住时 fetch 永远不返回，而同一项目的同步是排队进行的，会卡住后面所有推送和下载。
 * 传文件按大小放宽（至少约 50 KB/s），超时后本次对账失败，下一轮（30 秒后）重试。
 */
const transferTimeout = (size = 0) => AbortSignal.timeout(60000 + Math.ceil(size / 50));
const downloadTimeout = 15 * 60000;

async function remoteJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as { code?: number; data?: T; message?: string } | null;
  if (!response.ok || body?.code !== 200) fail(body?.message || `共享服务器返回 ${response.status}`, response.status === 401 ? 401 : 502);
  return body.data as T;
}

type TrashSummary = { hash: string; hashes?: string[]; trashedAt: number; actionId: string };
type ManifestWithTrash = { files: Record<string, FileInfo>; trash: Record<string, TrashSummary>; tombstones: Record<string, TombstoneEntry>; supportsTrash: boolean };

function collectDeletedHashes(trash?: TrashSummary, tombstone?: TombstoneEntry) {
  const hashes = new Set<string>();
  if (trash?.hash) hashes.add(trash.hash);
  for (const h of trash?.hashes ?? []) if (h) hashes.add(h);
  if (tombstone?.hash) hashes.add(tombstone.hash);
  for (const h of tombstone?.hashes ?? []) if (h) hashes.add(h);
  return hashes;
}

async function manifest(marker: Marker) {
  const server = remote(marker);
  return remoteJson<Record<string, FileInfo>>(await fetch(server.url("files/manifest", { projectId: marker.id }), { headers: server.headers, signal: transferTimeout() }));
}

async function manifestWithTrash(marker: Marker): Promise<ManifestWithTrash> {
  const server = remote(marker);
  const response = await fetch(server.url("files/manifest", { projectId: marker.id, withTrash: "1" }), { headers: server.headers, signal: transferTimeout() });
  const supportsTrash = response.headers.get("x-toonflow-share-trash") === "1";
  if (supportsTrash) {
    const data = await remoteJson<{ files: Record<string, FileInfo>; trash?: Record<string, TrashSummary>; tombstones?: Record<string, TombstoneEntry> }>(response);
    return { files: data.files ?? {}, trash: data.trash ?? {}, tombstones: data.tombstones ?? {}, supportsTrash: true };
  }
  const files = await remoteJson<Record<string, FileInfo>>(response);
  return { files: files ?? {}, trash: {}, tombstones: {}, supportsTrash: false };
}

const localTextDocExt = /\.(?:md|markdown|txt|json|yaml|yml|xml|html|htm|csv|srt|vtt|ass)$/i;

/** 扫描本机工作区内的结构文档、文本文档与活跃 `.blend` 场景文件引用（定点循环，消除遍历顺序依赖）；若任一文档或场景无法读取/解析，返回 ok: false 以阻止删除任何本地副本。 */
async function scanLocalReferences(directory: string): Promise<{ ok: true; isReferenced(path: string): boolean } | { ok: false }> {
  const activeNodeIds = new Set<string>();
  const referencedLower = new Set<string>();
  const blendAbsolutePaths = new Set<string>();
  const blendBasenames = new Set<string>();
  const blendFilenamePatterns: RegExp[] = [];
  const blendPathPatterns: RegExp[] = [];
  const normalizedTexts: string[] = [];
  const scanCandidates: string[] = [];

  const walk = async (folder: string) => {
    for (const entry of await readdir(absolute(directory, folder || "."), { withFileTypes: true }).catch(() => [])) {
      const path = cleanPath(folder ? `${folder}/${entry.name}` : entry.name);
      if (!path) continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && path !== markerName) {
        if (await isDocument(absolute(directory, path))) {
          const text = await readFile(absolute(directory, path), "utf8").catch(() => null);
          if (text === null) throw new Error("read_doc_failed");
          const parsed = JSON.parse(text) as { toonflowCanvas?: unknown; toonflowVideo?: unknown; nodes?: unknown[] };
          if (parsed?.toonflowCanvas !== true && parsed?.toonflowVideo !== true) throw new Error("unknown_doc");
          if (Array.isArray(parsed.nodes)) {
            for (const node of parsed.nodes) {
              if (node && typeof node === "object" && typeof (node as { id?: unknown }).id === "string") {
                activeNodeIds.add((node as { id: string }).id.toLowerCase());
              }
            }
          }
          const paths = new Set<string>();
          const texts: string[] = [];
          const walked = extractPathsFromValue(parsed, paths, texts);
          if (walked.depthExceeded) throw new Error("depth_exceeded");
          for (const found of paths) referencedLower.add(found.toLowerCase());
          for (const piece of texts) normalizedTexts.push(piece.replaceAll("\\", "/").toLowerCase());
        } else if (localTextDocExt.test(path) || /\.blend$/i.test(path)) {
          scanCandidates.push(path);
        }
      }
    }
  };

  const isReferenced = (path: string) => {
    const lower = path.replaceAll("\\", "/").toLowerCase();
    if (referencedLower.has(lower)) return true;
    const parts = lower.split("/");
    if (parts[0] === "assets" && parts.length >= 3 && activeNodeIds.has(parts[1]!)) return true;
    const suffix = `/${lower}`;
    for (const abs of blendAbsolutePaths) {
      if (abs === lower || abs.endsWith(suffix)) return true;
    }
    const base = posix.basename(lower);
    if (blendBasenames.has(base)) return true;
    if (blendPathPatterns.some(re => re.test(lower))) return true;
    if (blendFilenamePatterns.some(re => re.test(base))) return true;
    const encoded = lower.split("/").map(part => encodeURIComponent(part)).join("/");
    for (const text of normalizedTexts) {
      if (textContainsPath(text, lower)) return true;
      if (encoded !== lower && textContainsPath(text, encoded)) return true;
    }
    return false;
  };

  const isActiveFile = (path: string) => {
    const lower = path.replaceAll("\\", "/").toLowerCase();
    return lower.split("/")[0] !== "assets" || isReferenced(path);
  };

  try {
    await walk("");
    const scanned = new Set<string>();
    let progress = true;
    while (progress) {
      progress = false;
      for (const path of scanCandidates) {
        if (scanned.has(path)) continue;
        if (!isActiveFile(path)) continue;
        scanned.add(path);
        progress = true;
        if (/\.blend$/i.test(path)) {
          const blendRefs = await extractBlendReferencesFromFile(absolute(directory, path), path);
          if (!blendRefs.ok) return { ok: false };
          for (const found of blendRefs.relativePaths) referencedLower.add(found);
          for (const abs of blendRefs.absolutePaths) blendAbsolutePaths.add(abs);
          for (const base of blendRefs.basenames) blendBasenames.add(base);
          blendFilenamePatterns.push(...blendRefs.filenamePatterns);
          blendPathPatterns.push(...blendRefs.pathPatterns);
        } else {
          const info = await stat(absolute(directory, path)).catch(() => null);
          if (!info?.isFile() || info.size > 2 * 1024 * 1024) return { ok: false };
          const text = await readFile(absolute(directory, path), "utf8");
          if (/\.json$/i.test(path) && text.trim()) {
            const paths = new Set<string>();
            const texts: string[] = [];
            const walked = extractPathsFromValue(JSON.parse(text), paths, texts);
            if (walked.depthExceeded) return { ok: false };
            for (const found of paths) referencedLower.add(found.toLowerCase());
            for (const piece of texts) normalizedTexts.push(piece.replaceAll("\\", "/").toLowerCase());
          } else {
            normalizedTexts.push(text.replaceAll("\\", "/").toLowerCase());
            for (const found of extractPathsFromText(text)) referencedLower.add(found.toLowerCase());
          }
        }
      }
    }
  } catch {
    return { ok: false };
  }

  return { ok: true, isReferenced };
}

/** 项目根目录的 exports 只留在本机；本地扫描、远端清单和单文件传输共用此规则。 */
function cleanPath(value: string) {
  const parts = value.replaceAll("\\", "/").split("/").filter(part => part && part !== ".");
  if (!parts.length || parts[0]!.toLowerCase() === "exports" || value.startsWith("/") || /^[a-z]:/i.test(value) || parts.some(part => part === ".." || part.startsWith("."))) return null;
  return parts.join("/");
}

const absolute = (directory: string, path: string) => resolve(directory, ...path.split("/"));

async function hashFile(path: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

/** 结构文档（画布、剪辑工程）由浏览器按条目同步，不当作文件传。 */
async function isDocument(path: string) {
  if (!/\.json$/i.test(path)) return false;
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return false;
  try {
    const buffer = Buffer.alloc(80);
    const { bytesRead } = await handle.read(buffer, 0, 80, 0);
    return /^﻿?\s*\{\s*"toonflow(?:Canvas|Video)"\s*:\s*true/.test(buffer.toString("utf8", 0, bytesRead));
  } finally { await handle.close(); }
}

async function readState(directory: string): Promise<LocalState> {
  const text = await readFile(resolve(directory, stateFolder, "state.json"), "utf8").catch(() => "");
  try { return text ? JSON.parse(text) as LocalState : { files: {} }; } catch { return { files: {} }; }
}

async function writeState(directory: string, state: LocalState) {
  await mkdir(resolve(directory, stateFolder), { recursive: true });
  await writeAtomic(resolve(directory, stateFolder, "state.json"), JSON.stringify(state));
}

/** 本地文件当前的哈希；大小与修改时间没变时用缓存。 */
async function localHash(directory: string, state: LocalState, path: string) {
  const info = await stat(absolute(directory, path)).catch(() => null);
  if (!info?.isFile()) return null;
  const cached = state.files[path];
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.hash;
  const hash = await hashFile(absolute(directory, path));
  state.files[path] = { ...cached, size: info.size, mtimeMs: info.mtimeMs, hash };
  return hash;
}

async function scan(directory: string) {
  const found: string[] = [];
  const walk = async (folder: string) => {
    for (const entry of await readdir(absolute(directory, folder || "."), { withFileTypes: true }).catch(() => [])) {
      const path = cleanPath(folder ? `${folder}/${entry.name}` : entry.name);
      if (!path) continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && path !== markerName && !await isDocument(absolute(directory, path))) found.push(path);
    }
  };
  await walk("");
  return found;
}

async function upload(directory: string, marker: Marker, path: string, hash: string, from?: string) {
  const server = remote(marker);
  const file = Bun.file(absolute(directory, path));
  const response = await fetch(server.url("files/put", { projectId: marker.id, path, hash, ...(from ? { from } : {}) }), {
    method: "PUT",
    // 新版客户端仅对未同步过的新增/重加文件或本地已引用文件发起上传，带协议头告知服务端不要当作旧版垃圾忽略。
    headers: { ...server.headers, "Content-Type": "application/octet-stream", "x-toonflow-share-trash": "1" },
    body: file,
    signal: transferTimeout(file.size),
  });
  return remoteJson<FileInfo>(response);
}

async function download(directory: string, marker: Marker, path: string) {
  const server = remote(marker);
  const response = await fetch(server.url("files/get", { projectId: marker.id, path }), { headers: server.headers, signal: AbortSignal.timeout(downloadTimeout) });
  if (!response.ok) return remoteJson<never>(response);
  const target = absolute(directory, path);
  await mkdir(dirname(target), { recursive: true });
  const temporary = resolve(directory, stateFolder, `download-${randomUUID()}.tmp`);
  await mkdir(dirname(temporary), { recursive: true });
  try {
    const size = await Bun.write(temporary, response);
    await rename(temporary, target);
    return size;
  } finally { await rm(temporary, { force: true }); }
}

/** 两边都改过的文件：本地那份另存为 名字.conflict-时间.扩展名，再下载服务器版本。 */
async function keepConflict(directory: string, path: string) {
  const dot = path.lastIndexOf(".");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  const copy = dot > path.lastIndexOf("/") ? `${path.slice(0, dot)}.conflict-${stamp}${path.slice(dot)}` : `${path}.conflict-${stamp}`;
  await rename(absolute(directory, path), absolute(directory, copy));
  return copy;
}

function progressOf(directory: string) {
  return jobs.get(directory)?.progress;
}

/** 推送指定文件（文档里刚出现的路径）：本地有、服务器没有或内容不同时上传。 */
export function pushFiles(directory: string, paths: string[], from?: string) {
  return serial(directory, async () => {
    const marker = await readMarker(directory);
    const state = await readState(directory);
    const files = await manifest(marker);
    const pushed: string[] = [];
    for (const raw of paths) {
      const path = cleanPath(raw);
      if (!path || path === markerName || await isDocument(absolute(directory, path))) continue;
      const hash = await localHash(directory, state, path);
      if (!hash) continue;
      if (files[path]?.hash !== hash) await upload(directory, marker, path, hash, from);
      state.files[path]!.synced = hash;
      pushed.push(path);
    }
    await writeState(directory, state);
    return { pushed };
  });
}

/** 下载指定文件（服务器通知改动、或文档引用了本地没有的路径）。 */
export function pullFiles(directory: string, paths: string[]) {
  return serial(directory, async () => {
    const marker = await readMarker(directory);
    const state = await readState(directory);
    const files = await manifest(marker);
    const pulled: string[] = [];
    const conflicts: string[] = [];
    for (const raw of paths) {
      const path = cleanPath(raw);
      const info = path ? files[path] : undefined;
      if (!path || !info) continue;
      const hash = await localHash(directory, state, path);
      if (hash === info.hash) { state.files[path]!.synced = hash; continue; }
      if (hash && hash !== state.files[path]?.synced) conflicts.push(await keepConflict(directory, path));
      await download(directory, marker, path);
      await localHash(directory, state, path);
      state.files[path]!.synced = info.hash;
      pulled.push(path);
    }
    await writeState(directory, state);
    return { pulled, conflicts };
  });
}

/** 全量对账（后台任务）：服务器有、本地没有或较旧的下载；本地新增或修改的上传；已移入服务器回收站且本地未引用未改动的冗余副本不再上传并安全清理。 */
export function startSync(directory: string, from?: string) {
  const running = jobs.get(directory);
  if (running?.progress.running) return running.progress;
  const progress: SyncProgress = { running: true, phase: "对比文件", total: 0, done: 0, bytes: 0, pushed: 0, pulled: 0, conflicts: [], error: "", finishedAt: 0 };
  const promise = serial(directory, async () => {
    const marker = await readMarker(directory);
    const state = await readState(directory);
    const { files, trash, tombstones } = await manifestWithTrash(marker);
    const local = await scan(directory);
    const remotePaths = Object.keys(files).filter(path => cleanPath(path) === path);
    const paths = [...new Set([...local, ...remotePaths])];
    const hasDeletedRecords = Object.keys(trash).length > 0 || Object.keys(tombstones).length > 0;
    const localRefs = hasDeletedRecords ? await scanLocalReferences(directory) : null;
    progress.total = paths.length;
    progress.phase = "同步文件";
    let lastSave = Date.now();
    // 单个文件失败（被播放器占用、还在写入、传输中断）跳过，下一轮再试，不挡住后面的文件。
    const failed: string[] = [];
    let lastError: unknown;
    for (const path of paths) {
      try {
        const info = files[path];
        const hash = await localHash(directory, state, path);
        const synced = state.files[path]?.synced;
        const deletedHashes = !info ? collectDeletedHashes(trash[path], tombstones[path]) : null;
        if (hash && hash === info?.hash) state.files[path]!.synced = hash;
        else if (hash && deletedHashes?.has(hash) && synced === hash) {
          // 仅当本机曾同步过这个已删除版本（synced === hash）时按已删处理；若本机从未同步过（用户重新添加的文件），走下方正常上传，绝不删除本地副本。
          if (localRefs?.ok && localRefs.isReferenced(path)) {
            await upload(directory, marker, path, hash, from);
            state.files[path]!.synced = hash;
            progress.pushed++;
            progress.bytes += state.files[path]!.size;
          } else if (localRefs?.ok) {
            await rm(absolute(directory, path), { force: true });
            delete state.files[path];
          }
        } else if (hash && (!info || synced === info.hash)) {
          // 服务器没有，或服务器自上次同步后没变：本地较新，上传。
          await upload(directory, marker, path, hash, from);
          state.files[path]!.synced = hash;
          progress.pushed++;
          progress.bytes += state.files[path]!.size;
        } else if (info) {
          if (hash && hash !== synced) progress.conflicts.push(await keepConflict(directory, path));
          progress.bytes += await download(directory, marker, path);
          await localHash(directory, state, path);
          state.files[path]!.synced = info.hash;
          progress.pulled++;
        }
      } catch (error) {
        // 密码错、项目已删除时每个文件都会失败，直接结束。
        if ([401, 404].includes((error as { status?: number }).status ?? 0)) throw error;
        failed.push(path);
        lastError = error;
      }
      progress.done++;
      if (Date.now() - lastSave > 5000) { await writeState(directory, state); lastSave = Date.now(); }
    }
    await writeState(directory, state);
    if (failed.length) {
      const reason = lastError instanceof Error ? lastError.message : String(lastError);
      console.warn(`共享对账有 ${failed.length} 个文件没同步，下一轮重试`, directory, failed.slice(0, 5), reason);
      throw new Error(`${failed.length} 个文件没同步（${failed[0]}${failed.length > 1 ? " 等" : ""}）：${reason}`);
    }
  }).then(() => { progress.phase = "完成"; }, error => {
    progress.error = error instanceof Error ? error.message : String(error);
    progress.phase = "失败";
  }).finally(() => {
    progress.running = false;
    progress.finishedAt = Date.now();
  });
  jobs.set(directory, { promise, progress });
  return progress;
}

/** 收到服务器 fileTrashed 事件后，在本地确认无文档引用且未改动的前提下安全清理冗余副本。 */
export function cleanupTrashedLocalFiles(directory: string, items: { path: string; hash?: string }[]) {
  return serial(directory, async () => {
    await readMarker(directory);
    if (!items.length) return { removed: [] as string[], kept: [] as string[] };
    const refs = await scanLocalReferences(directory);
    if (!refs.ok) return { removed: [] as string[], kept: items.map(item => item.path) };
    const state = await readState(directory);
    const removed: string[] = [];
    const kept: string[] = [];
    for (const item of items) {
      const path = cleanPath(item.path);
      if (!path) continue;
      if (refs.isReferenced(path)) { kept.push(path); continue; }
      const hash = await localHash(directory, state, path);
      if (!hash) { delete state.files[path]; continue; }
      const synced = state.files[path]?.synced;
      // 仅当本机确实同步过该版本（synced === hash）且与服务器移入回收站的版本哈希一致时才删除本地冗余副本。
      if (item.hash && hash === item.hash && synced === hash) {
        await rm(absolute(directory, path), { force: true });
        delete state.files[path];
        removed.push(path);
      } else {
        kept.push(path);
      }
    }
    await writeState(directory, state);
    return { removed, kept };
  });
}

/**
 * 删除工作区文件或目录：非共享项目保持原行为；共享项目的普通文件先请求共享服务器校验引用并移入 14 天回收站。
 * 仍有画布、节点、剪辑或文档引用，或项目文档不可读时拒绝删除并保留文件。
 */
export async function removeSharedWorkspaceFile(directory: string, targetPath: string, recursive = false, reason = "fileDelete") {
  const marker = await readMarker(directory).catch(() => null);
  if (!marker) return removeWorkspaceFile(directory, targetPath, recursive);

  const rel = cleanPath(relative(directory, targetPath));
  if (!rel || rel === markerName) return removeWorkspaceFile(directory, targetPath, recursive);

  const info = await lstat(targetPath);
  if (info.isFile() && await isDocument(targetPath)) {
    return removeWorkspaceFile(directory, targetPath, recursive);
  }
  if (info.isDirectory() && !recursive) {
    return removeWorkspaceFile(directory, targetPath, false);
  }

  // 收集要删除的普通文件相对路径（跳过隐藏目录、exports 与结构文档）。
  const candidates: string[] = [];
  const collect = async (abs: string, currentRel: string) => {
    const entryInfo = await lstat(abs);
    if (entryInfo.isDirectory()) {
      for (const child of await readdir(abs, { withFileTypes: true })) {
        const nextRel = cleanPath(`${currentRel}/${child.name}`);
        if (!nextRel || nextRel === markerName) continue;
        await collect(resolve(abs, child.name), nextRel);
      }
    } else if (entryInfo.isFile() && !await isDocument(abs)) {
      candidates.push(currentRel);
    }
  };
  await collect(targetPath, rel);

  if (candidates.length) {
    const server = remote(marker);
    const response = await fetch(server.url("files/trash", {}), {
      method: "POST",
      headers: { ...server.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: marker.id, paths: candidates, reason }),
      signal: transferTimeout(),
    });
    const result = await remoteJson<{ actionId: string; trashed: string[]; kept: string[]; blocked?: string }>(response);
    if (result.blocked) fail(`共享项目存在无法读取的文档，已中止删除：${result.blocked}`, 409);
    if (result.kept.length) {
      fail(`以下文件仍被共享项目使用，已保留：${result.kept.slice(0, 5).join("、")}${result.kept.length > 5 ? " 等" : ""}`, 409);
    }
  }

  await removeWorkspaceFile(directory, targetPath, recursive);
  if (candidates.length) {
    await serial(directory, async () => {
      const state = await readState(directory);
      for (const path of candidates) delete state.files[path];
      await writeState(directory, state);
    }).catch(() => {});
  }
}

const watchers = new Map<string, { close(): void; expires: number }>();
// 浏览器每 30 秒对账一次即续期；页面关掉后约 90 秒停止盯目录。
setInterval(() => {
  for (const [directory, entry] of watchers) if (Date.now() > entry.expires) { entry.close(); watchers.delete(directory); }
}, 30000).unref();

/**
 * 共享项目在浏览器里开着时盯住项目目录：服务端写入的文件（Agent 改文件、生成结果落盘）立即推送，不等下一次对账。
 * 页面经工作区接口写的文件浏览器已经推过，这里再推一次时哈希相同会跳过；下载回来的文件同理。
 */
export function watchProject(directory: string) {
  const existing = watchers.get(directory);
  if (existing) { existing.expires = Date.now() + 90000; return; }
  const paths = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = async () => {
    const ready: string[] = [];
    // 还在写的文件（导出视频）等写完再推：修改时间 2 秒内的留到下一轮。
    for (const path of paths) {
      const info = await stat(absolute(directory, path)).catch(() => null);
      if (!info?.isFile()) paths.delete(path);
      else if (Date.now() - info.mtimeMs >= 2000) { ready.push(path); paths.delete(path); }
    }
    if (paths.size) timer = setTimeout(() => void flush(), 2000);
    // 已转为本地项目（没有标记文件）时不再推送。
    if (ready.length) await pushFiles(directory, ready).catch(error => { if ((error as { status?: number }).status !== 404) console.error("共享文件推送失败", directory, error); });
  };
  let watcher: ReturnType<typeof watch>;
  try { watcher = watch(directory, { recursive: true }); } catch { return; }
  watcher.on("change", (_type, name) => {
    const path = typeof name === "string" ? cleanPath(name) : null;
    if (!path || path === markerName) return;
    paths.add(path);
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), 2000);
  });
  const close = () => { clearTimeout(timer); watcher.close(); };
  watcher.on("error", () => { close(); watchers.delete(directory); });
  watchers.set(directory, { close, expires: Date.now() + 90000 });
}

export function syncStatus(directory: string) {
  return progressOf(directory) ?? null;
}

/** 等待对账结束（拉取项目时用）。 */
export async function waitSync(directory: string) {
  await jobs.get(directory)?.promise;
  return progressOf(directory) ?? null;
}
