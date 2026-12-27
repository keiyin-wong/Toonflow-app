// 把本机素材变成临时公网链接：上传到 设置 › 工作区与共享 里填写的共享服务器，24 小时后由服务器删除。见 docs/sharedProjects.md「临时公网素材」。
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { readFile, stat } from "@toonflow/file";
import conf from "@/utils/conf";
import { isEnabled } from "@/utils/multiTenant/mode";
import { resolveWorkspacePath } from "@/utils/workspace/files";
import { sniffLength, sniffMedia, type MediaKind } from "./mediaType";

const maxFileSize = 100 * 1024 * 1024;
const settingsHint = "设置 › 工作区与共享";

export type PublicLinkInput =
  | { type: "url"; url: string }
  | { type: "base64"; data: string; mimeType?: string }
  | { type: "binary"; data: Uint8Array; mimeType?: string }
  | { type: "file"; path: string; mimeType?: string };
type RemoteLink = { name: string; mimeType: string; size: number; expiresAt: number };

const uploads = new Map<string, Promise<string>>();

/** 错误里从不带共享密码；status 不用 401，避免被当成模型服务的密钥问题。 */
function fail(message: string, status = 422): never {
  throw Object.assign(new Error(message), { status, code: "PUBLIC_MEDIA_LINK" });
}

/** 内网、本机地址模型服务访问不到。 */
function isPrivateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)) return true;
  if (isIP(host) === 4) return /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
  if (isIP(host) === 6) return host === "::" || host === "::1" || /^(?:f[cd]|fe[89ab])/.test(host) || host.startsWith("::ffff:");
  return !host.includes(".");
}

function mediaServer() {
  if (isEnabled()) fail("多租户模式下不能把本地素材变成临时公网链接", 403);
  const share = conf.get("settings", {}).share as { server?: unknown; password?: unknown } | undefined;
  const server = typeof share?.server === "string" ? share.server.trim().replace(/\/+$/, "") : "";
  const password = typeof share?.password === "string" ? share.password : "";
  if (!server || !password) fail(`这个模型只接受公网链接，本地素材要先传到你的共享服务器。请先在 ${settingsHint} 填写共享服务器地址和密码`);
  const url = URL.canParse(server) ? new URL(server) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || isPrivateHost(url.hostname)) {
    fail(`共享服务器地址不是公网 https 地址，模型服务取不到素材。请在 ${settingsHint} 改成 https:// 开头的公网地址`);
  }
  return { base: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, password };
}

async function request(server: ReturnType<typeof mediaServer>, path: string, query: Record<string, string>, signal: AbortSignal | undefined, body?: Uint8Array) {
  // 上传按至少约 50 KB/s 放宽，与共享项目传文件一致。
  const timeout = AbortSignal.timeout(body ? 60000 + Math.ceil(body.byteLength / 50) : 20000);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${server.base}/api/share/mediaLinks/${path}?${new URLSearchParams(query)}`, {
      method: body ? "PUT" : "GET",
      headers: { "x-toonflow-share-key": encodeURIComponent(server.password), ...(body ? { "content-type": "application/octet-stream" } : {}) },
      ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
      // 不跟随跳转，避免把密码带到别的地址。
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    text = await response.text();
  } catch {
    signal?.throwIfAborted();
    fail(timeout.aborted ? "上传素材到共享服务器超时，请检查网络后重试" : `连不上共享服务器，本地素材没有上传。请检查网络，或在 ${settingsHint} 点「测试连接」`, 502);
  }
  let result: { code?: number; message?: string; data?: { link?: RemoteLink | null } } | null = null;
  try { result = JSON.parse(text); } catch { /* 不是 Toonflow 的回答，下面按状态码说明。 */ }
  if (response.ok && result?.code === 200 && result.data && "link" in result.data) return result.data.link ?? null;
  if (typeof result?.code !== "number") {
    if (response.status === 401 || response.status === 403) fail("共享服务器前面还有一道网站登录，素材传不上去。请让 /api/share/ 不经过网站登录", 502);
    if (response.status === 413) fail("共享服务器前面的网站程序限制了上传大小，素材传不上去", 502);
    if (response.ok || response.status === 404 || response.status === 405) fail("共享服务器上的 Toonflow 版本较旧，还不能生成临时素材链接，请先更新服务器", 502);
    fail(`共享服务器暂时不可用（HTTP ${response.status}），本地素材没有上传`, 502);
  }
  if (response.status === 401) fail(`共享密码不正确，本地素材没有上传。请在 ${settingsHint} 检查密码`);
  fail(`素材没有传到共享服务器：${result.message || `HTTP ${response.status}`}`, response.status >= 500 ? 502 : 422);
}

async function readInput(input: Exclude<PublicLinkInput, { type: "url" }>, cwd: string | undefined, signal: AbortSignal | undefined): Promise<Uint8Array> {
  const tooLarge = () => fail("素材超过 100 MB，不能生成临时公网链接");
  if (input.type === "file") {
    if (!cwd) fail("当前操作没有工作目录，不能读取本地文件");
    const { path } = await resolveWorkspacePath(cwd, String(input.path));
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) fail("找不到素材文件");
    if (info.size > maxFileSize) tooLarge();
    return readFile(path, { signal });
  }
  if (input.type === "binary") {
    // 供应商沙箱与宿主分属不同 realm，不能用 instanceof。
    const view = input.data as unknown;
    if (!ArrayBuffer.isView(view)) fail("素材数据无效");
    if (view.byteLength > maxFileSize) tooLarge();
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (typeof input.data !== "string") fail("素材数据无效");
  const data = input.data.startsWith("data:") ? input.data.slice(input.data.indexOf(",") + 1) : input.data;
  if (data.length > maxFileSize * 1.4) tooLarge();
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > maxFileSize) tooLarge();
  return bytes;
}

/** 返回可公开下载的 https 链接。已是公网 https 链接的原样返回；同内容文件的链接还够用时不重复上传。 */
export async function createPublicMediaLink(source: PublicLinkInput, { cwd, signal }: { cwd?: string; signal?: AbortSignal } = {}): Promise<string> {
  signal?.throwIfAborted();
  if (!source || typeof source !== "object") fail("素材数据无效");
  let input: Exclude<PublicLinkInput, { type: "url" }>;
  if (source.type === "url") {
    const url = String(source.url);
    if (/^https:\/\//i.test(url)) return url;
    if (!/^data:[^,]*;base64,/i.test(url)) fail("素材链接须为公网 https 地址");
    input = { type: "base64", data: url, mimeType: /^data:([^;,]*)/i.exec(url)![1] };
  } else input = source;
  const server = mediaServer();
  const bytes = await readInput(input, cwd, signal);
  if (!bytes.byteLength) fail("素材是空文件");
  const claimed = /^(image|video|audio)\//.exec(String(input.mimeType ?? ""))?.[1] as MediaKind | undefined;
  // 与服务器用同一套识别，不支持的文件不白传。
  const type = sniffMedia(bytes.subarray(0, sniffLength), bytes.byteLength, claimed);
  if (!type) fail("这个素材不是支持的图片、视频或音频格式，不能生成临时公网链接");
  const kind = type.mimeType.split("/")[0]!;
  const hash = createHash("sha256").update(bytes).digest("hex");
  signal?.throwIfAborted();

  const create = async () => {
    const link = await request(server, "find", { hash, kind }, signal) ?? await request(server, "put", { hash, kind }, signal, bytes);
    if (!link || !/^[0-9a-f]{48}\.[a-z0-9]{2,5}$/.test(link.name)) fail("共享服务器返回的临时链接无效", 502);
    return `${server.base}/api/share/media/${link.name}`;
  };
  // 同一文件同时用在几处时只传一次；前一个调用被取消或失败时，后面的自己重来。
  const key = `${server.base}\0${server.password}\0${kind}\0${hash}`;
  const running = uploads.get(key);
  if (running) {
    const shared = await running.catch(() => null);
    signal?.throwIfAborted();
    if (shared) return shared;
  }
  const task = create();
  uploads.set(key, task);
  try { return await task; } finally { if (uploads.get(key) === task) uploads.delete(key); }
}
