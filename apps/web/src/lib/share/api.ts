// 共享服务器与本机文件同步接口。共享服务器直接从浏览器访问（跨域已开放），文件传输由本机 Toonflow 完成。
import axios from "axios";
import { settings } from "@/stores/settings";

export type ShareSettings = { hostEnabled: boolean; hostPassword: string; server: string; password: string; name: string };
/** left：本机已退出共享，标记留着以便「重新加入」，期间按本地项目处理。 */
export type ShareMarker = { id: string; name: string; server: string; left?: boolean };
export type ShareProject = { id: string; name: string; createdAt: number; docs: number; files: number; online: number };
export type SyncProgress = { running: boolean; phase: string; total: number; done: number; bytes: number; pushed: number; pulled: number; conflicts: string[]; error: string; finishedAt: number };
export const markerName = "toonflowShare.json";

export function shareSettings(): ShareSettings {
  const raw = settings.value.share;
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<ShareSettings> : {};
  return {
    hostEnabled: value.hostEnabled === true,
    hostPassword: typeof value.hostPassword === "string" ? value.hostPassword : "",
    server: typeof value.server === "string" ? value.server.trim().replace(/\/+$/, "") : "",
    password: typeof value.password === "string" ? value.password : "",
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : "",
  };
}

/** 本浏览器的显示颜色：按名字取固定色，同一个人在各处颜色一致。 */
export function colorOf(name: string) {
  const palette = ["#e8590c", "#2f9e44", "#1971c2", "#c2255c", "#7048e8", "#0c8599", "#e67700", "#5c940d", "#d6336c", "#4263eb"];
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return palette[Math.abs(hash) % palette.length]!;
}

export async function hostRequest<T>(server: string, password: string, path: string, init: RequestInit = {}): Promise<T> {
  if (!server) throw new Error("请先在 设置 › 工作区与共享 填写共享服务器地址");
  let response: Response;
  try {
    response = await fetch(`${server.replace(/\/+$/, "")}/api/share/${path}`, {
      ...init, headers: { "x-toonflow-share-key": encodeURIComponent(password), ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    });
  } catch {
    throw new Error(`连不上共享服务器 ${server}，请检查地址和网络`);
  }
  const body = await response.json().catch(() => null) as { code?: number; data?: T; message?: string } | null;
  // 共享服务器明确回答 404（带说明）表示项目已被删除；没有说明的 404 多半是地址不对或版本太旧。
  if (!response.ok || body?.code !== 200) throw Object.assign(new Error(body?.message || `共享服务器返回 ${response.status}`), { status: response.status, gone: response.status === 404 && !!body?.message });
  return body.data as T;
}

export function shareHost<T>(path: string, init: RequestInit = {}) {
  const { server, password } = shareSettings();
  return hostRequest<T>(server, password, path, init);
}

const local = axios.create({ baseURL: "/api/shareClient", headers: { "x-toonflow-workspace": "1" } });

export async function pushFiles(directory: string, paths: string[], from?: string) {
  const { data } = await local.post<{ data: { pushed: string[] } }>("/push", { directory, paths, from });
  return data.data.pushed;
}

export async function pullFiles(directory: string, paths: string[]) {
  const { data } = await local.post<{ data: { pulled: string[]; conflicts: string[] } }>("/pull", { directory, paths });
  return data.data;
}

export async function cleanupTrashedFiles(directory: string, items: { path: string; hash?: string }[]) {
  const { data } = await local.post<{ data: { removed: string[]; kept: string[] } }>("/cleanup", { directory, items });
  return data.data;
}

export async function startSync(directory: string, from?: string, wait = false) {
  const { data } = await local.post<{ data: SyncProgress | null }>("/sync", { directory, from, wait });
  return data.data;
}

export async function syncStatus(directory: string) {
  const { data } = await local.get<{ data: SyncProgress | null }>("/status", { params: { directory } });
  return data.data;
}

export function errorText(error: unknown, fallback: string) {
  return axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || error.message : error instanceof Error ? error.message : fallback;
}
