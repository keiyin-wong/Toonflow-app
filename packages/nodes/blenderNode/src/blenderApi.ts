export type BlenderStatus = {
  installed: boolean;
  version: string;
  bytes: number;
  install: { phase: "idle" | "running" | "error"; received: number; total: number; error?: string };
  /** 服务与浏览器在同一台电脑且装有 Blender，可以直接启动。 */
  desktop: boolean;
};

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/blender/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-toonflow-workspace": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => undefined) as { message?: string; data: T } | undefined;
  if (!response.ok || !result) throw new Error(response.status === 404 && !result ? "当前 Toonflow 服务还不支持 Blender，请重启服务后再试" : result?.message || `请求失败（${response.status}）`);
  return result.data;
}

export type PluginStatus = {
  blender: boolean;
  version?: string;
  /** uv、插件、白模积木都装好，且 MCP 服务已启用。 */
  ready?: boolean;
  install: { phase: "idle" | "running" | "error"; step?: "uv" | "addon" | "blockout" | "enable" | "mcp"; error?: string };
};

export const getStatus = () => request<BlenderStatus>("status");
export const getPlugin = () => request<PluginStatus>("plugin");
export const installPlugin = () => request<void>("plugin", {});

/** 本机 Blender 在后台渲染已保存场景的摄像机画面（JPEG）。 */
export async function renderPreview(directory: string, path: string, limit?: number) {
  const response = await fetch("/api/blender/preview", {
    method: "POST", headers: { "x-toonflow-workspace": "1", "Content-Type": "application/json" }, body: JSON.stringify({ directory, path, limit }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => undefined) as { message?: string } | undefined)?.message || `渲染画面失败（${response.status}）`);
  return response.arrayBuffer();
}
export const startInstall = () => request<void>("install", {});
export const openDesktop = (directory: string, path: string) => request<{ path: string }>("open", { directory, path });

/** 文件的当前版本标识；不存在时返回空字符串。用来发现桌面版 Blender 或其他人保存了新内容。 */
export async function getFileRevision(directory: string, path: string) {
  const response = await fetch(`/api/workspaces/files/read?${new URLSearchParams({ directory, path })}`, { method: "HEAD", headers: { "x-toonflow-workspace": "1" }, cache: "no-store" });
  if (response.status === 404) return "";
  if (!response.ok) throw new Error(`读取场景文件状态失败（${response.status}）`);
  return `${response.headers.get("last-modified")}|${response.headers.get("etag")}`;
}

export function downloadFile(content: BlobPart, name: string) {
  const url = URL.createObjectURL(new Blob([content]));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
