// API易（APIYI，https://apiyi.com / https://api.apiyi.com）作为 Toonflow 媒体模型供应商。
// 模型调用使用 Bearer sk-xxxx 鉴权；余额查询使用个人访问令牌（nap_xxxx）调用 GET /api/user/self。
// 覆盖公开文档中有完整参数契约的图像（45 个）与视频（32 个）模型；异步任务支持持久化 taskId 与断点恢复。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "在 https://api.apiyi.com/token 创建 sk-xxxx" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://api.apiyi.com",
    props: { placeholder: "https://api.apiyi.com（备用 https://b.apiyi.com，不要加 /v1）" },
  },
  {
    type: "input",
    field: "accessToken" as const,
    title: "个人访问令牌（查余额，可选）",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "在 https://api.apiyi.com/account/profile 创建 nap_xxxx（勾选个人资料·读取）" },
  },
] as const;

const version = "1.0.0";

type Input = Record<string, unknown>;
type MediaKind = "image" | "video";
type EndpointKind = "imageTask" | "seedance" | "videos" | "videosContent" | "wanTask" | "hailuo" | "hailuoPro";
type RefStyle = "zh" | "seedance" | "hailuo" | "muse" | "en";
type ReferencedVideoRequest = VideoRequest & {
  referenceOrder?: ({ type: "image" | "video" | "audio"; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};

const mimeExt: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
};

const statusHints: Record<number, string> = {
  401: "API Key 无效、过期或缺少 Bearer 前缀",
  403: "权限不足、令牌分组未开通或余额不足以覆盖预扣上限",
  404: "接口路径或模型 ID 不存在，请检查 Base URL（勿重复 /v1）与模型大小写/点号",
  429: "请求频率超限或余额不足，请检查余额后稍后重试",
  503: "当前令牌分组无可用渠道或模型暂不可用，请检查控制台令牌分组与按量计费模式",
};

const gptImage2OfficialIds = new Set([
  "gpt-image-2.6-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-sunburst-2026-09-08",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2",
]);

const gptImage2AllIds = new Set(["gpt-image-2.6-all", "gpt-image-2.5-all", "gpt-image-2-all"]);
const gptImage2VipIds = new Set(["gpt-image-2.5-vip", "gpt-image-2.5-sunburst-vip", "gpt-image-2.5-flare-vip", "gpt-image-2-vip"]);

const geminiImageSpecs: Record<string, { sizes?: string[]; ratios: string[]; thinking?: string[]; supportsBg?: boolean; supportsAsync?: boolean }> = {
  "gemini-2.5-flash-image": {
    ratios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
  },
  "gemini-3-pro-image": {
    sizes: ["1K", "2K", "4K"],
    ratios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
  },
  "gemini-3-pro-image-preview": {
    sizes: ["1K", "2K", "4K"],
    ratios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
  },
  "gemini-3.1-flash-image": {
    sizes: ["512", "1K", "2K", "4K"],
    ratios: ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    thinking: ["minimal", "High"],
  },
  "gemini-3.1-flash-image-preview": {
    sizes: ["512", "1K", "2K", "4K"],
    ratios: ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    thinking: ["minimal", "High"],
  },
  "gemini-3.1-flash-lite-image": {
    sizes: ["1K"],
    ratios: ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
  },
  "gemini-nano-banana-2.1": {
    sizes: ["1K", "2K", "4K"],
    ratios: ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    thinking: ["minimal", "medium", "high"],
  },
  "gemini-nano-banana-3": {
    sizes: ["1K", "2K", "4K", "8K"],
    ratios: ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    thinking: ["minimal", "medium", "high"],
    supportsBg: true,
    supportsAsync: true,
  },
};

const fluxMaxRefs: Record<string, number> = {
  "flux-2-max": 8,
  "flux-2-pro": 8,
  "flux-2-flex": 8,
  "flux-kontext-max": 1,
  "flux-kontext-pro": 1,
  "flux-dev": 1,
};

const seedreamSpecs: Record<string, { sizes: string[]; formats: string[]; supportsBg: boolean; supportsLayers: boolean; supportsSeq: boolean; supportsStream: boolean }> = {
  "seedream-5-5-261028": { sizes: ["1K", "1.5K", "2K"], formats: ["png", "jpeg"], supportsBg: true, supportsLayers: true, supportsSeq: false, supportsStream: true },
  "doubao-seedream-5-5-261028": { sizes: ["1K", "1.5K", "2K"], formats: ["png", "jpeg"], supportsBg: true, supportsLayers: true, supportsSeq: false, supportsStream: true },
  "seedream-5-0-pro-260628": { sizes: ["1K", "2K"], formats: ["png", "jpeg"], supportsBg: false, supportsLayers: false, supportsSeq: false, supportsStream: false },
  "seedream-5-0-flash-260915": { sizes: ["1K", "1.5K", "2K"], formats: ["png", "jpeg"], supportsBg: false, supportsLayers: true, supportsSeq: false, supportsStream: false },
  "seedream-5-0-260128": { sizes: ["2K", "3K"], formats: ["png", "jpeg"], supportsBg: false, supportsLayers: false, supportsSeq: true, supportsStream: true },
  "seedream-4-5-251128": { sizes: ["2K", "4K"], formats: ["jpeg"], supportsBg: false, supportsLayers: false, supportsSeq: true, supportsStream: true },
  "seedream-4-0-250828": { sizes: ["1K", "2K", "4K"], formats: ["jpeg"], supportsBg: false, supportsLayers: false, supportsSeq: true, supportsStream: true },
};

const maiImageSpecs: Record<string, { maxArea: number; supportsTransparent: boolean }> = {
  "MAI-Image-2.7": { maxArea: 4_194_304, supportsTransparent: true },
  "MAI-Image-2.7-Flash": { maxArea: 4_194_304, supportsTransparent: true },
  "MAI-Image-2.6": { maxArea: 2_359_296, supportsTransparent: false },
  "MAI-Image-2.6-Flash": { maxArea: 2_359_296, supportsTransparent: false },
};

const hunyuanImageSpecs: Record<string, { maxArea: number; defaultSize: string }> = {
  "hy-image-v3.5-preview-2k": { maxArea: 4_194_304, defaultSize: "2048x2048" },
  "hy-image-v3.5-preview-4k": { maxArea: 16_777_216, defaultSize: "4096x4096" },
};

const grokImageIds = new Set(["grok-imagine-image", "grok-imagine-image-quality", "grok-imagine-image-2.0"]);

const seedanceSpecs: Record<string, {
  resolutions: string[];
  minSec: number;
  maxSec: number;
  maxImages: number;
  maxVideos: number;
  maxAudios: number;
  audioAlone: boolean;
  isV25Plus: boolean;
  supportsDraft: boolean;
}> = {
  "doubao-seedance-2-6-261215": { resolutions: ["720p", "1080p", "4k"], minSec: 4, maxSec: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, audioAlone: true, isV25Plus: true, supportsDraft: false },
  "doubao-seedance-2-6-flash-261215": { resolutions: ["480p", "720p", "1080p"], minSec: 4, maxSec: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, audioAlone: true, isV25Plus: true, supportsDraft: false },
  "doubao-seedance-2-5-260628": { resolutions: ["480p", "720p", "1080p", "4k"], minSec: 4, maxSec: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, audioAlone: true, isV25Plus: true, supportsDraft: true },
  "doubao-seedance-2-5-flash-261115": { resolutions: ["480p", "720p"], minSec: 4, maxSec: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, audioAlone: true, isV25Plus: true, supportsDraft: false },
  "doubao-seedance-2-0-260128": { resolutions: ["480p", "720p", "1080p", "4k"], minSec: 4, maxSec: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, audioAlone: false, isV25Plus: false, supportsDraft: false },
  "doubao-seedance-2-0-fast-260128": { resolutions: ["480p", "720p"], minSec: 4, maxSec: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, audioAlone: false, isV25Plus: false, supportsDraft: false },
  "doubao-seedance-2-0-mini-260615": { resolutions: ["480p", "720p"], minSec: 4, maxSec: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, audioAlone: false, isV25Plus: false, supportsDraft: false },
};

const wan27TaskIds = new Set([
  "wan2.7-t2v", "wan2.7-i2v", "wan2.7-r2v", "wan2.7-videoedit",
  "wan2.6-t2v", "wan2.6-i2v", "wan2.6-r2v", "wan2.6-r2v-flash",
  "happyhorse-1.1-t2v", "happyhorse-1.1-i2v", "happyhorse-1.1-r2v", "happyhorse-1.0-video-edit",
]);

const hailuoProResolutions: Record<string, string> = {
  "MiniMax-H3-768P": "768P",
  "MiniMax-H3-1080P": "1080P",
  "MiniMax-H3-2K": "2K",
};

const grokVideoResolutions: Record<string, string[]> = {
  "grok-imagine-video": ["480p", "720p"],
  "grok-imagine-video-1.5": ["480p", "720p", "1080p"],
  "grok-imagine-video-1.5-lite": ["480p", "720p", "1080p"],
};

const vipSizes = new Set([
  "auto",
  "1280x1280", "848x1280", "1280x848", "960x1280", "1280x960", "1024x1280", "1280x1024", "720x1280", "1280x720", "1280x544",
  "2048x2048", "1360x2048", "2048x1360", "1536x2048", "2048x1536", "1632x2048", "2048x1632", "1152x2048", "2048x1152", "2048x864",
  "2880x2880", "2336x3520", "3520x2336", "2480x3312", "3312x2480", "2560x3216", "3216x2560", "2160x3840", "3840x2160", "3840x1632",
]);

function failed(message: string): Error {
  return Object.assign(new Error(`API易：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function baseUrlOf(context: ProviderContext): string {
  const rawBase = String(context.config.baseUrl ?? "").trim() || "https://api.apiyi.com";
  return rawBase.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function cfg(context: ProviderContext) {
  const apiKey = String(context.config.apiKey ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!apiKey) throw new Error("API易：请先在供应商设置中填写 API Key（sk-xxxx）");
  const baseUrl = baseUrlOf(context);
  const accessToken = String(context.config.accessToken ?? "").trim().replace(/^Bearer\s+/i, "");
  return { apiKey, baseUrl, accessToken };
}

function asObject(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function normalizeMime(mime: string | undefined, fallback = "image/png"): string {
  const clean = (mime ?? "").trim().toLowerCase().split(";")[0];
  if (!clean) return fallback;
  if (clean === "image/jpg") return "image/jpeg";
  return clean;
}

function parseExtraInput(other?: Record<string, unknown>): Input {
  const raw = other?.extraInput;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("必须是 JSON 对象");
    // 模型由节点选择；流式响应无法解析，一律不允许覆盖。
    const { model: _model, stream: _stream, ...extra } = parsed as Input;
    return extra;
  } catch (error) {
    throw new Error(`API易：额外参数（JSON）格式无效：${error instanceof Error ? error.message : String(error)}`);
  }
}

function mergePayload(base: Input, extra: Input): Input {
  if (!Object.keys(extra).length) return base;
  const out: Input = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (
      value && typeof value === "object" && !Array.isArray(value)
      && out[key] && typeof out[key] === "object" && !Array.isArray(out[key])
    ) {
      out[key] = { ...(out[key] as Input), ...(value as Input) };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** multipart 编辑接口的额外参数：同名字段覆盖而不是重复发送。 */
function appendExtraFields(fields: [string, string][], extra: Input, skip: string[] = []) {
  for (const [key, value] of Object.entries(extra)) {
    if (skip.includes(key) || value === undefined || value === null) continue;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const existing = fields.find(([name]) => name === key);
    if (existing) existing[1] = text;
    else fields.push([key, text]);
  }
}

function extractTaskIdFromPayload(body: unknown, headerTaskId = ""): string {
  if (headerTaskId) return headerTaskId;
  const obj = asObject(body);
  const output = asObject(obj.output);
  const data = asObject(obj.data);
  const task = asObject(obj.task);
  for (const candidate of [obj.task_id, obj.id, output.task_id, output.id, data.task_id, data.id, task.id]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function extractErrorDetail(context: ProviderContext, status: number, text: string, body: unknown): string {
  const parsed = asObject(body);
  const errObj = asObject(parsed.error);
  const rawDetail = context.tool.errorMessage(
    errObj.message ?? parsed.message ?? parsed.msg ?? parsed.fail_reason ?? body,
  ) || context.tool.errorMessage(text.slice(0, 2000));
  const hint = statusHints[status];
  if (hint && rawDetail && !rawDetail.includes(hint)) return `${hint}：${rawDetail}`;
  return rawDetail || hint || `HTTP ${status}`;
}

type MultipartFile = { field: string; data: Uint8Array; fileName: string; mimeType: string };

/** 去掉会破坏 multipart 头的字符。 */
function headerSafe(value: string): string {
  return value.replace(/["\r\n]/g, "_");
}

function buildMultipart(fields: [string, string][], files: MultipartFile[]): { body: Blob; contentType: string } {
  const boundary = `----toonflowApiyi${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts: BlobPart[] = [];
  for (const [name, value] of fields) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${headerSafe(name)}"\r\n\r\n${value}\r\n`);
  }
  for (const file of files) {
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${headerSafe(file.fileName.split(/[\\/]/).pop() || "file")}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`,
      new Uint8Array(file.data),
      "\r\n",
    );
  }
  parts.push(`--${boundary}--\r\n`);
  return { body: new Blob(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

const queryTimeoutMs = 2 * 60_000;
const downloadTimeoutMs = 10 * 60_000;

async function call<T = unknown>(
  context: ProviderContext,
  path: string,
  init: RequestInit = {},
  options: { authToken?: string; bareAuth?: boolean; isSubmit?: boolean; isSyncMedia?: boolean } = {},
): Promise<{ data: T; requestId: string; taskIdHeader: string }> {
  const baseUrl = baseUrlOf(context);
  const token = options.authToken ?? cfg(context).apiKey;
  const isBlob = init.body instanceof Blob;
  const extraHeaders = init.headers && !Array.isArray(init.headers) ? init.headers as Record<string, string> : {};
  const headers: Record<string, string> = {
    Authorization: options.bareAuth ? token : `Bearer ${token}`,
    ...(isBlob ? {} : { "Content-Type": "application/json" }),
    ...extraHeaders,
  };
  // 提交与同步生图不设本地超时（中途放弃仍可能计费）；查询必须有上限，否则挂起的连接会让轮询永远等待。
  const signals = [
    ...(context.signal ? [context.signal] : []),
    ...(options.isSubmit || options.isSyncMedia ? [] : [AbortSignal.timeout(queryTimeoutMs)]),
  ];
  let response: Response;
  let text: string;
  try {
    response = await context.tool.fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    });
    // 成功响应的正文中断同样属于「可能已受理」；错误响应读不到正文时仍按状态码处理。
    text = response.ok ? await response.text() : await response.text().catch(() => "");
  } catch (error) {
    context.signal?.throwIfAborted();
    const raw = error instanceof Error ? error.message : String(error);
    if (options.isSyncMedia) {
      throw new Error(`API易：同步生图连接中断或超时（未自动重试，远端可能已生成并计费）：${raw}`);
    }
    if (options.isSubmit) {
      throw new Error(`API易：提交任务连接中断或超时（未自动重试，远端可能已受理并计费，请核对控制台异步任务）：${raw}`);
    }
    throw new Error(`API易：网络请求失败：${raw}`);
  }

  const requestId = response.headers.get("x-request-id") ?? response.headers.get("X-Request-Id") ?? "";
  const taskIdHeader = response.headers.get("x-task-id") ?? response.headers.get("X-Task-Id") ?? "";
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { /* 保留原始文本 */ }
  const obj = asObject(body);
  const bizFailed = obj.success === false;
  if (!response.ok || bizFailed) {
    const detail = extractErrorDetail(context, response.status, text, body);
    // 错误体里的通用 id 可能只是错误编号：只认响应头与明确的 task_id。
    const taskId = [taskIdHeader, obj.task_id, asObject(obj.output).task_id, asObject(obj.data).task_id]
      .find((item): item is string => typeof item === "string" && !!item.trim())?.trim() ?? "";
    // 408 / 5xx 等不确定响应可能已受理；明确的 4xx 是拒绝。
    const uncertain = response.ok ? !!taskId : response.status === 408 || response.status >= 500;
    const ids: string[] = [];
    if (requestId) ids.push(`request_id: ${requestId}`);
    if (taskId) ids.push(`task_id: ${taskId}`);
    const idNote = ids.length ? `（${ids.join("，")}）` : "";
    const submitWarn = !uncertain
      ? ""
      : options.isSubmit
        ? "，远端可能已受理，请勿重复提交，先核对控制台异步任务"
        : options.isSyncMedia
          ? "，未自动重试，远端可能已生成并计费，请先核对控制台日志"
          : "";
    throw Object.assign(
      new Error(`API易：${detail}（HTTP ${response.status}）${idNote}${submitWarn}`),
      {
        status: response.status,
        ...(requestId ? { requestId } : {}),
        ...(taskId && uncertain ? { taskId } : {}),
      },
    );
  }
  return { data: body as T, requestId, taskIdHeader };
}

function stripDataPrefix(value: string): { data: string; mimeType?: string } {
  const match = /^data:([^;,]+)[^,]*,/.exec(value);
  if (!match) return { data: value.replace(/\s/g, "") };
  return {
    data: value.slice(match[0].length).replace(/\s/g, ""),
    mimeType: normalizeMime(match[1]),
  };
}

function decodeInputBase64(input: MediaInput): { base64: string; mimeType: string; data: Uint8Array } {
  if (input.type === "binary") {
    const mimeType = normalizeMime(input.mimeType);
    return { base64: Buffer.from(input.data).toString("base64"), mimeType, data: input.data };
  }
  const raw = input.type === "base64" ? input.data : input.url;
  const parsed = stripDataPrefix(raw);
  const mimeType = normalizeMime(parsed.mimeType ?? input.mimeType);
  return { base64: parsed.data, mimeType, data: new Uint8Array(Buffer.from(parsed.data, "base64")) };
}

async function toFile(context: ProviderContext, field: string, input: MediaInput, index: number): Promise<MultipartFile> {
  if (input.type === "url" && /^https?:\/\//i.test(input.url)) {
    const response = await context.tool.fetch(input.url, { signal: context.signal });
    if (!response.ok) throw new Error(`API易：下载参考素材失败（HTTP ${response.status}）`);
    const mimeType = normalizeMime(response.headers.get("content-type") ?? input.mimeType);
    const data = new Uint8Array(await response.arrayBuffer());
    const ext = mimeExt[mimeType] ?? "png";
    return { field, data, fileName: input.name || `image_${index}.${ext}`, mimeType };
  }
  const decoded = decodeInputBase64(input);
  const ext = mimeExt[decoded.mimeType] ?? "png";
  return { field, data: decoded.data, fileName: input.name || `image_${index}.${ext}`, mimeType: decoded.mimeType };
}

function toUrlOrDataUri(input: MediaInput): string {
  if (input.type === "url" && (/^https?:\/\//i.test(input.url) || /^asset:\/\//i.test(input.url) || /^data:/i.test(input.url))) {
    return input.url;
  }
  const decoded = decodeInputBase64(input);
  return `data:${decoded.mimeType};base64,${decoded.base64}`;
}

async function toPublicUrl(context: ProviderContext, input: MediaInput, allowAsset = false): Promise<string> {
  if (input.type === "url") {
    if (/^https:\/\//i.test(input.url)) return input.url;
    if (allowAsset && /^asset:\/\//i.test(input.url)) return input.url;
  }
  if (typeof context.tool?.publicUrl !== "function") {
    throw new Error("API易：当前版本不支持将本地素材生成临时公网链接，请更新 Toonflow 后重试");
  }
  return context.tool.publicUrl(input);
}

async function uploadPublicUrls(context: ProviderContext, items: MediaInput[], allowAsset = false): Promise<string[]> {
  const urls: string[] = [];
  for (const item of items) urls.push(await toPublicUrl(context, item, allowAsset));
  return urls;
}

function parseWxH(size: string): { width: number; height: number } | null {
  const match = /^(\d+)[xX](\d+)$/.exec(size.trim());
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function cleanPrompt(prompt: unknown, style: RefStyle = "zh", counts: [number, number, number] = [0, 0, 0]): string {
  return String(prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, (marker: string, value: string, offset: number, source: string) => {
    let index = Number(value);
    // 后面紧跟字母数字时加空格，避免「图1」与「2个人」连成「图12个人」。
    const gap = /^\w/.test(source.slice(offset + marker.length)) ? " " : "";
    const labels: [string, string, string] = style === "seedance"
      ? ["@图像", "@视频", "@音频"]
      : style === "hailuo"
        ? ["Picture", "Video", "Audio"]
        : style === "muse"
          ? ["@Image", "@Video", "@Audio"]
          : style === "en"
            ? ["Image ", "Video ", "Audio "]
            : ["图", "视频", "音频"];
    for (let pos = 0; pos < 3; pos++) {
      if (counts[pos] > 0 && index <= counts[pos]) {
        if (style === "hailuo") return `<${labels[pos]} ${index}>`;
        return `${labels[pos]}${index}${gap}`;
      }
      index -= counts[pos];
    }
    if (style === "hailuo") return `<Picture ${value}>`;
    if (style === "muse") return `@Image${value}${gap}`;
    if (style === "seedance") return `@图像${value}${gap}`;
    if (style === "en") return `Image ${value}${gap}`;
    return `图${value}${gap}`;
  }).trim();
}

function orderedPrompt(request: ReferencedVideoRequest): string {
  const order = request.referenceOrder;
  if (!order) return request.prompt;
  const lastFrame = request.firstFrame ? 2 : 1;
  const image = lastFrame + (request.lastFrame ? 1 : 0);
  const video = image + (request.images?.length ?? 0);
  const starts = { firstFrame: 1, lastFrame, image, video, audio: video + (request.videos?.length ?? 0) };
  return request.prompt.replace(/\{\{ref (\d+)\}\}/g, (marker, value: string) => {
    const reference = order[Number(value) - 1];
    if (!reference) return marker;
    if (reference.type === "text") return `参考 ${value}`;
    return `{{ref ${starts[reference.type] + ("index" in reference ? reference.index : 0)}}}`;
  });
}

function parseOpenAiImageAssets(body: unknown, defaultFormat = "png"): MediaAsset[] {
  const root = asObject(body);
  const list = Array.isArray(root.data) ? root.data : [];
  const defaultMime = defaultFormat === "jpeg" || defaultFormat === "jpg"
    ? "image/jpeg"
    : defaultFormat === "webp"
      ? "image/webp"
      : defaultFormat === "gif"
        ? "image/gif"
        : "image/png";
  const assets: MediaAsset[] = [];
  for (const entry of list) {
    const item = asObject(entry);
    if (typeof item.b64_json === "string" && item.b64_json.trim()) {
      const stripped = stripDataPrefix(item.b64_json);
      assets.push({ mediaType: "image", type: "base64", data: stripped.data, mimeType: stripped.mimeType ?? defaultMime });
    } else if (typeof item.url === "string" && /^https?:\/\//i.test(item.url)) {
      assets.push({ mediaType: "image", type: "url", url: item.url });
    }
  }
  if (!assets.length) throw failed("接口返回成功但未包含图片数据");
  return assets;
}

// ---------- 图像模型请求实现 ----------

async function generateGptImage2Official(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const isV26 = model.startsWith("gpt-image-2.6-");
  const isV25 = model.startsWith("gpt-image-2.5-");
  const isBaseV2 = model === "gpt-image-2";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const prompt = cleanPrompt(request.prompt, "zh", [request.images?.length ?? 0, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const allowedQuality = isBaseV2
    ? ["low", "medium", "high", "auto"]
    : ["low", "medium", "high", "xhigh", "max", "auto"];
  const quality = typeof other.quality === "string" && other.quality
    ? other.quality
    : (request.quality && allowedQuality.includes(request.quality) ? request.quality : undefined);
  if (quality && !allowedQuality.includes(quality)) {
    throw new Error(`API易：${model} 不支持 quality="${quality}"，可选：${allowedQuality.join(" / ")}`);
  }

  const outputFormat = (typeof other.outputFormat === "string" && other.outputFormat)
    || request.outputFormat
    || undefined;
  if (outputFormat && !["png", "jpeg", "webp"].includes(outputFormat)) {
    throw new Error(`API易：${model} 仅支持 png / jpeg / webp 输出格式`);
  }

  const background = typeof other.background === "string" && other.background ? other.background : undefined;
  if (background === "transparent") {
    if (isBaseV2) throw new Error("API易：gpt-image-2 不支持 transparent 透明背景，请使用 2.5 或 2.6 系列");
    if (outputFormat === "jpeg") throw new Error("API易：transparent 透明背景仅支持 png 或 webp，不能与 jpeg 组合");
  }

  const complexity = isV26 && typeof other.complexity === "string" && other.complexity ? other.complexity : undefined;
  const moderation = typeof other.moderation === "string" && other.moderation ? other.moderation : undefined;
  const compression = other.outputCompression !== undefined && other.outputCompression !== ""
    ? Number(other.outputCompression)
    : undefined;
  const size = request.size && request.size !== "auto" ? request.size : undefined;

  const images = request.images ?? [];
  if (images.length > 16) throw new Error(`API易：${model} 最多支持 16 张参考图`);

  if (images.length > 0) {
    const fields: [string, string][] = [["model", model], ["prompt", prompt]];
    if (size) fields.push(["size", size]);
    if (quality) fields.push(["quality", quality]);
    if (outputFormat) fields.push(["output_format", outputFormat]);
    if (background && background !== "auto") fields.push(["background", background]);
    if (complexity) fields.push(["complexity", complexity]);
    if (moderation && moderation !== "auto") fields.push(["moderation", moderation]);
    if (compression !== undefined && Number.isFinite(compression) && (outputFormat === "jpeg" || outputFormat === "webp")) {
      fields.push(["output_compression", String(compression)]);
    }
    appendExtraFields(fields, extra, ["response_format", "input_fidelity"]);
    const files: MultipartFile[] = [];
    for (let i = 0; i < images.length; i++) files.push(await toFile(context, "image[]", images[i], i + 1));
    if (request.mask) files.push(await toFile(context, "mask", request.mask, 0));
    const mp = buildMultipart(fields, files);
    const { data } = await call(
      context,
      "/v1/images/edits",
      { method: "POST", headers: { "Content-Type": mp.contentType }, body: mp.body },
      { isSyncMedia: true },
    );
    return parseOpenAiImageAssets(data, outputFormat ?? "png");
  }

  const body: Input = { model, prompt };
  if (size) body.size = size;
  if (quality) body.quality = quality;
  if (outputFormat) body.output_format = outputFormat;
  if (background && background !== "auto") body.background = background;
  if (complexity) body.complexity = complexity;
  if (moderation && moderation !== "auto") body.moderation = moderation;
  if (compression !== undefined && Number.isFinite(compression) && (outputFormat === "jpeg" || outputFormat === "webp")) {
    body.output_compression = compression;
  }
  const merged = mergePayload(body, extra);
  delete merged.response_format;
  delete merged.input_fidelity;
  if (!isV25 && !isV26) delete merged.complexity;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, outputFormat ?? "png");
}

async function generateGptImage2All(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const isV26 = model === "gpt-image-2.6-all";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const prompt = cleanPrompt(request.prompt, "zh", [request.images?.length ?? 0, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "url" ? "url" : "b64_json";
  const outputFormat = isV26
    ? ((typeof other.outputFormat === "string" && other.outputFormat) || request.outputFormat || undefined)
    : undefined;
  if (outputFormat && !["png", "jpeg"].includes(outputFormat)) {
    throw new Error("API易：gpt-image-2.6-all 不支持 webp，仅支持 png / jpeg");
  }
  const quality = isV26 && typeof other.quality === "string" && other.quality
    ? other.quality
    : (isV26 && request.quality ? request.quality : undefined);
  if (quality && !["auto", "medium", "high"].includes(quality)) {
    throw new Error("API易：gpt-image-2.6-all 仅支持 auto / medium / high 画质（不支持 low / hd）");
  }
  const background = isV26 && typeof other.background === "string" && other.background && other.background !== "auto"
    ? other.background
    : undefined;
  const size = isV26 && request.size && request.size !== "auto" ? request.size : undefined;
  const n = isV26 && request.n && request.n > 1 ? Math.min(4, Math.floor(request.n)) : undefined;

  const images = request.images ?? [];
  if (images.length > 0) {
    const fields: [string, string][] = [["model", model], ["prompt", prompt], ["response_format", responseFormat]];
    if (size) fields.push(["size", size]);
    if (quality) fields.push(["quality", quality]);
    if (outputFormat) fields.push(["output_format", outputFormat]);
    if (background) fields.push(["background", background]);
    if (n) fields.push(["n", String(n)]);
    appendExtraFields(fields, extra, isV26 ? [] : ["size", "n", "quality", "aspect_ratio"]);
    const files: MultipartFile[] = [];
    for (let i = 0; i < images.length; i++) files.push(await toFile(context, "image", images[i], i + 1));
    if (isV26 && request.mask) files.push(await toFile(context, "mask", request.mask, 0));
    const mp = buildMultipart(fields, files);
    const { data } = await call(
      context,
      "/v1/images/edits",
      { method: "POST", headers: { "Content-Type": mp.contentType }, body: mp.body },
      { isSyncMedia: true },
    );
    return parseOpenAiImageAssets(data, outputFormat ?? "png");
  }

  const body: Input = { model, prompt, response_format: responseFormat };
  if (size) body.size = size;
  if (quality) body.quality = quality;
  if (outputFormat) body.output_format = outputFormat;
  if (background) body.background = background;
  if (n) body.n = n;
  const merged = mergePayload(body, extra);
  if (!isV26) {
    delete merged.size;
    delete merged.n;
    delete merged.quality;
    delete merged.aspect_ratio;
  }
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, outputFormat ?? "png");
}

async function generateGptImage2Vip(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const isV25 = model !== "gpt-image-2-vip";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const prompt = cleanPrompt(request.prompt, "zh", [request.images?.length ?? 0, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "url" ? "url" : "b64_json";
  const allowedQuality = isV25
    ? ["auto", "low", "medium", "high", "xhigh", "max"]
    : ["auto", "low", "medium", "high"];
  const quality = typeof other.quality === "string" && other.quality
    ? other.quality
    : (request.quality && allowedQuality.includes(request.quality) ? request.quality : undefined);
  if (quality && !allowedQuality.includes(quality)) {
    throw new Error(`API易：${model} 不支持 quality="${quality}"，可选：${allowedQuality.join(" / ")}`);
  }
  const size = request.size && request.size !== "auto" ? request.size : undefined;
  if (size && !vipSizes.has(size) && !parseWxH(size)) {
    throw new Error(`API易：${model} 尺寸格式无效（${size}），请使用文档 30 档之一如 2048x1360`);
  }

  const images = request.images ?? [];
  if (images.length > 0) {
    const fields: [string, string][] = [["model", model], ["prompt", prompt], ["response_format", responseFormat]];
    if (size) fields.push(["size", size]);
    if (quality && quality !== "auto") fields.push(["quality", quality]);
    appendExtraFields(fields, extra, ["n", "aspect_ratio"]);
    const files: MultipartFile[] = [];
    for (let i = 0; i < images.length; i++) files.push(await toFile(context, "image", images[i], i + 1));
    const mp = buildMultipart(fields, files);
    const { data } = await call(
      context,
      "/v1/images/edits",
      { method: "POST", headers: { "Content-Type": mp.contentType }, body: mp.body },
      { isSyncMedia: true },
    );
    return parseOpenAiImageAssets(data, "png");
  }

  const body: Input = { model, prompt, response_format: responseFormat };
  if (size) body.size = size;
  if (quality && quality !== "auto") body.quality = quality;
  const merged = mergePayload(body, extra);
  delete merged.n;
  delete merged.aspect_ratio;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, "png");
}

function parseGeminiImageAssets(body: unknown, returnAll: boolean): MediaAsset[] {
  const root = asObject(body);
  const candidates = Array.isArray(root.candidates) ? root.candidates : [];
  const images: MediaAsset[] = [];
  const textUrls: string[] = [];
  for (const cand of candidates) {
    const content = asObject(asObject(cand).content);
    const parts = Array.isArray(content.parts) ? content.parts : [];
    for (const partItem of parts) {
      const part = asObject(partItem);
      if (part.thought === true) continue;
      const inline = asObject(part.inlineData ?? part.inline_data);
      if (typeof inline.data === "string" && inline.data.trim()) {
        const stripped = stripDataPrefix(inline.data);
        const mimeType = normalizeMime(
          typeof inline.mimeType === "string" ? inline.mimeType : typeof inline.mime_type === "string" ? inline.mime_type : stripped.mimeType,
          "image/png",
        );
        images.push({ mediaType: "image", type: "base64", data: stripped.data, mimeType });
      } else if (typeof part.text === "string") {
        for (const match of part.text.matchAll(/https?:\/\/[^\s)"'<>]+/g)) {
          if (/\.(?:png|jpe?g|webp)(?:\?|$)/i.test(match[0])) textUrls.push(match[0]);
        }
      }
    }
  }
  if (images.length) {
    // 文档说明：Gemini 3 思考模式可能附带中间稿，最后一张 inlineData 为最终稿；分层拆解时保留全部。
    return returnAll ? images : [images[images.length - 1]];
  }
  if (textUrls.length) {
    const unique = [...new Set(textUrls)];
    return (returnAll ? unique : [unique[unique.length - 1]]).map(url => ({ mediaType: "image", type: "url", url }));
  }
  const first = asObject(candidates[0]);
  const reason = typeof first.finishReason === "string" ? first.finishReason : "";
  throw failed(reason ? `未返回图片（finishReason: ${reason}）` : "接口返回成功但未包含图片数据");
}

async function generateGeminiImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const spec = geminiImageSpecs[model];
  if (!spec) throw new Error(`API易：不支持的 Gemini 图像模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > 14) throw new Error(`API易：${model} 最多支持 14 张参考图`);

  const prompt = cleanPrompt(request.prompt, "zh", [images.length, 0, 0]);
  const taskMode = spec.supportsAsync && typeof other.task === "string" && other.task ? other.task : undefined;
  if (!prompt && taskMode !== "UPSCALE") throw new Error("API易：提示词不能为空");

  // 放大、图层拆解、显式不透明与蒙版只在异步端点按文档字段发送，选了同步也走异步，避免被静默忽略后按普通生图计费。
  const useAsync = spec.supportsAsync
    && (other.executionMode === "async" || !!taskMode || other.layers === true || other.background === "OPAQUE" || !!request.mask);
  if (taskMode === "UPSCALE") {
    if (images.length !== 1) throw new Error("API易：UPSCALE 放大要求恰好传入 1 张参考图");
    if (!["2K", "4K", "8K"].includes(request.size ?? "")) throw new Error("API易：UPSCALE 放大仅支持 2K / 4K / 8K");
  }

  // Nano Banana 3 支持官方异步任务端点 POST /v1/task/submit + GET /v1/task/{id}（适合 4K/8K 与断点恢复）
  if (useAsync) {
    const input: Input = {};
    if (prompt) input.prompt = prompt;
    if (images.length) input.images = images.map(img => toUrlOrDataUri(img));
    if (request.mask) {
      if (images.length !== 1) throw new Error("API易：gemini-nano-banana-3 异步蒙版编辑要求恰好传入 1 张参考图");
      input.mask = toUrlOrDataUri(request.mask);
    }
    if (!request.mask) {
      if (request.size) {
        if (!spec.sizes?.includes(request.size)) {
          throw new Error(`API易：${model} 不支持分辨率 ${request.size}，可选：${spec.sizes?.join(" / ")}`);
        }
        input.image_size = request.size;
      }
      if (request.ratio && request.ratio !== "auto" && taskMode !== "UPSCALE") {
        if (!spec.ratios.includes(request.ratio)) {
          throw new Error(`API易：${model} 不支持宽高比 ${request.ratio}`);
        }
        input.aspect_ratio = request.ratio;
      }
      if (typeof other.background === "string" && other.background && other.background !== "AUTO") {
        input.background = other.background;
      }
      if (taskMode) input.task = taskMode;
    }
    if (other.layers === true) input.layers = true;
    if (typeof other.thinkingLevel === "string" && other.thinkingLevel) input.thinking_level = other.thinkingLevel;
    if (request.outputFormat === "png" || request.outputFormat === "jpeg") {
      input.output_mime_type = request.outputFormat === "png" ? "image/png" : "image/jpeg";
    }
    if (request.n && request.n > 1) input.n = Math.min(4, Math.floor(request.n));
    const payload = mergePayload({ model, input }, extra);
    return submitAndPoll(context, "imageTask", "image", "/v1/task/submit", payload, model);
  }

  // Gemini 原生同步端点 POST /v1beta/models/{model}:generateContent
  const parts: Input[] = [];
  if (prompt) parts.push({ text: prompt });
  for (const img of images) {
    if (img.type === "url" && /^https?:\/\//i.test(img.url)) {
      parts.push({ fileData: { fileUri: img.url, mimeType: normalizeMime(img.mimeType, "image/png") } });
    } else {
      const decoded = decodeInputBase64(img);
      parts.push({ inlineData: { mimeType: decoded.mimeType, data: decoded.base64 } });
    }
  }

  const imageConfig: Input = {};
  if (request.ratio && request.ratio !== "auto") {
    if (!spec.ratios.includes(request.ratio)) {
      throw new Error(`API易：${model} 不支持宽高比 ${request.ratio}`);
    }
    imageConfig.aspectRatio = request.ratio;
  }
  if (request.size) {
    if (!spec.sizes) {
      // 文档警告：gemini-2.5-flash-image 不支持 imageSize，必须省略
    } else {
      if (!spec.sizes.includes(request.size)) {
        throw new Error(`API易：${model} 不支持分辨率 ${request.size}，可选：${spec.sizes.join(" / ")}`);
      }
      imageConfig.imageSize = request.size;
    }
  }
  if (spec.supportsBg && typeof other.background === "string" && other.background === "TRANSPARENT") {
    imageConfig.background = "TRANSPARENT";
  }

  const generationConfig: Input = { responseModalities: ["IMAGE"] };
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;
  if (spec.thinking && typeof other.thinkingLevel === "string" && other.thinkingLevel) {
    if (!spec.thinking.includes(other.thinkingLevel)) {
      throw new Error(`API易：${model} 不支持 thinkingLevel="${other.thinkingLevel}"，可选：${spec.thinking.join(" / ")}`);
    }
    generationConfig.thinkingConfig = { thinkingLevel: other.thinkingLevel };
  }

  const body = mergePayload({ contents: [{ role: "user", parts }], generationConfig }, extra);
  const { data } = await call(
    context,
    `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { method: "POST", body: JSON.stringify(body) },
    { isSyncMedia: true },
  );
  return parseGeminiImageAssets(data, false);
}

async function generateFluxImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const maxRefs = fluxMaxRefs[model] ?? 1;
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > maxRefs) throw new Error(`API易：${model} 最多支持 ${maxRefs} 张参考图`);

  const prompt = cleanPrompt(request.prompt, "en", [images.length, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const body: Input = { model, prompt };
  if (images.length > 0) {
    images.forEach((img, idx) => {
      body[idx === 0 ? "input_image" : `input_image_${idx + 1}`] = toUrlOrDataUri(img);
    });
    if (request.ratio && request.ratio !== "auto") body.aspect_ratio = request.ratio;
  } else if (request.size && request.size !== "auto") {
    const dim = parseWxH(request.size);
    // 1920x1080 不是 16 的倍数，但文档明确列为可用尺寸。
    if (request.size !== "1920x1080" && (!dim || dim.width % 16 !== 0 || dim.height % 16 !== 0 || dim.width < 64 || dim.height < 64 || dim.width * dim.height > 4_194_304)) {
      throw new Error("API易：FLUX 尺寸宽高须均为 16 的倍数、≥64 且总像素 ≤ 4MP（如 1024x1024、2048x2048）");
    }
    body.size = request.size.toLowerCase();
  }

  const outputFormat = (typeof other.outputFormat === "string" && other.outputFormat) || request.outputFormat;
  if (outputFormat) {
    if (!["jpeg", "png"].includes(outputFormat)) throw new Error("API易：FLUX 仅支持 jpeg / png 输出格式");
    body.output_format = outputFormat;
  }
  if (other.safetyTolerance !== undefined && other.safetyTolerance !== "") {
    const tol = Number(other.safetyTolerance);
    if (Number.isInteger(tol) && tol >= 0 && tol <= 6) body.safety_tolerance = tol;
  }
  if (other.seed !== undefined && other.seed !== "") {
    const seed = Number(other.seed);
    if (Number.isInteger(seed)) body.seed = seed;
  }
  if (model.startsWith("flux-2-") && typeof other.promptUpsampling === "boolean") {
    body.prompt_upsampling = other.promptUpsampling;
  }
  if (model === "flux-2-flex") {
    if (other.steps !== undefined && other.steps !== "") {
      const steps = Number(other.steps);
      if (Number.isInteger(steps) && steps >= 1 && steps <= 50) body.steps = steps;
    }
    if (other.guidance !== undefined && other.guidance !== "") {
      const guidance = Number(other.guidance);
      if (Number.isFinite(guidance) && guidance >= 1.5 && guidance <= 10) body.guidance = guidance;
    }
  }

  const merged = mergePayload(body, extra);
  delete merged.response_format;
  delete merged.quality;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, outputFormat ?? "jpeg");
}

async function generateSeedreamImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const spec = seedreamSpecs[model];
  if (!spec) throw new Error(`API易：不支持的 Seedream 模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > 10) throw new Error(`API易：${model} 最多支持 10 张参考图`);

  const layerDecomp = spec.supportsLayers && other.layerDecomposition === true;
  if (layerDecomp && images.length !== 1) {
    throw new Error(`API易：${model} 图层拆分模式要求恰好传入 1 张参考图`);
  }
  const prompt = cleanPrompt(request.prompt, "zh", [images.length, 0, 0]);
  if (!prompt && !layerDecomp) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "b64_json" ? "b64_json" : "url";
  const body: Input = {
    model,
    prompt,
    response_format: responseFormat,
    watermark: other.watermark === true,
  };
  if (images.length) body.image = images.map(img => toUrlOrDataUri(img));
  if (request.size && request.size !== "auto") {
    if (!spec.sizes.includes(request.size) && !parseWxH(request.size)) {
      throw new Error(`API易：${model} 不支持尺寸 ${request.size}，可选预设：${spec.sizes.join(" / ")} 或合法 WxH`);
    }
    body.size = request.size;
  }
  const outputFormat = (typeof other.outputFormat === "string" && other.outputFormat) || request.outputFormat;
  if (outputFormat) {
    if (!spec.formats.includes(outputFormat)) {
      throw new Error(`API易：${model} 仅支持 ${spec.formats.join(" / ")} 输出格式`);
    }
    body.output_format = outputFormat;
  }
  if (layerDecomp) {
    body.layer_decomposition = true;
    const maxImages = Number(other.layerMaxImages);
    if (Number.isInteger(maxImages) && maxImages >= 2 && maxImages <= 100) {
      body.layer_decomposition_options = { max_images: maxImages };
    }
  } else if (spec.supportsBg && typeof other.background === "string" && other.background && other.background !== "auto") {
    if (other.background === "transparent" && body.output_format === "jpeg") {
      throw new Error("API易：Seedream 5.5 透明背景必须配合 png 输出格式");
    }
    body.background = other.background;
  }
  if (spec.supportsSeq && other.sequential === true) {
    body.sequential_image_generation = "auto";
    if (request.n && request.n > 1) {
      body.sequential_image_generation_options = { max_images: Math.min(15 - images.length, Math.floor(request.n)) };
    }
  }

  const merged = mergePayload(body, extra);
  delete merged.quality;
  if (!spec.supportsSeq) {
    delete merged.sequential_image_generation;
    delete merged.sequential_image_generation_options;
  }
  if (!spec.supportsStream) delete merged.stream;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, outputFormat ?? spec.formats[0]);
}

async function generateMaiImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const spec = maiImageSpecs[model];
  if (!spec) throw new Error(`API易：不支持的 MAI-Image 模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > 5) throw new Error(`API易：${model} 最多支持 5 张参考图`);
  if (request.mask) throw new Error(`API易：${model} 不支持 mask 局部重绘`);

  const prompt = cleanPrompt(request.prompt, "zh", [images.length, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  let width: number | undefined;
  let height: number | undefined;
  if (request.size && request.size !== "auto") {
    const dim = parseWxH(request.size);
    if (!dim) throw new Error(`API易：${model} 尺寸须为 WxH 格式（如 1024x1024）`);
    if (dim.width < 768 || dim.height < 768) throw new Error(`API易：${model} 宽和高均不能小于 768`);
    if (dim.width * dim.height > spec.maxArea) {
      throw new Error(`API易：${model} 像素面积不能超过 ${spec.maxArea}`);
    }
    width = Math.floor(dim.width / 16) * 16;
    height = Math.floor(dim.height / 16) * 16;
  }
  const transparent = spec.supportsTransparent && other.background === "transparent";

  if (images.length > 0) {
    const fields: [string, string][] = [["model", model], ["prompt", prompt]];
    if (width && height) {
      fields.push(["width", String(width)], ["height", String(height)]);
    }
    if (transparent) fields.push(["background", "transparent"]);
    if (request.n && request.n > 1) fields.push(["n", String(Math.floor(request.n))]);
    appendExtraFields(fields, extra, ["response_format", "seed", "negative_prompt", "size", "mask"]);
    const fieldName = images.length === 1 ? "image" : "image[]";
    const files: MultipartFile[] = [];
    for (let i = 0; i < images.length; i++) files.push(await toFile(context, fieldName, images[i], i + 1));
    const mp = buildMultipart(fields, files);
    const { data } = await call(
      context,
      "/v1/images/edits",
      { method: "POST", headers: { "Content-Type": mp.contentType }, body: mp.body },
      { isSyncMedia: true },
    );
    return parseOpenAiImageAssets(data, "png");
  }

  const body: Input = { model, prompt };
  if (width && height) {
    body.width = width;
    body.height = height;
  }
  if (transparent) body.background = "transparent";
  const merged = mergePayload(body, extra);
  delete merged.response_format;
  delete merged.seed;
  delete merged.negative_prompt;
  delete merged.size;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, "png");
}

async function generateHunyuanImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const spec = hunyuanImageSpecs[model];
  if (!spec) throw new Error(`API易：不支持的混元图像模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > 20) throw new Error(`API易：${model} 最多支持 20 张参考图`);

  const prompt = cleanPrompt(request.prompt, "zh", [images.length, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "url" ? "url" : "b64_json";
  const body: Input = { model, prompt, response_format: responseFormat };
  if (request.size && request.size !== "auto") {
    const dim = parseWxH(request.size);
    if (!dim || dim.width < 256 || dim.height < 256 || dim.width > 8192 || dim.height > 8192 || dim.width * dim.height > spec.maxArea) {
      throw new Error(`API易：${model} 尺寸须为 256–8192 且面积 ≤ ${spec.maxArea}`);
    }
    body.size = `${dim.width}x${dim.height}`;
  }
  if (images.length) body.images = images.map(img => toUrlOrDataUri(img));
  const merged = mergePayload(body, extra);
  delete merged.quality;
  delete merged.style;
  delete merged.output_format;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, "png");
}

async function generateMuseImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (images.length > 20) throw new Error("API易：muse-image-2.0 最多支持 20 张参考图");

  const prompt = cleanPrompt(request.prompt, "en", [images.length, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "url" ? "url" : "b64_json";
  const outputFormat = (typeof other.outputFormat === "string" && other.outputFormat) || request.outputFormat || "webp";
  if (!["webp", "png", "jpeg"].includes(outputFormat)) {
    throw new Error("API易：muse-image-2.0 仅支持 webp / png / jpeg 输出格式");
  }
  const body: Input = {
    model: "muse-image-2.0",
    prompt,
    output_format: outputFormat,
    response_format: responseFormat,
    n: 1,
  };
  const sizeVal = request.ratio && request.ratio !== "auto" ? request.ratio : (request.size && request.size !== "auto" ? request.size : undefined);
  if (sizeVal) body.size = sizeVal;
  if (other.background === "transparent") {
    body.background = "transparent";
    body.output_format = "png";
  }
  if (typeof other.style === "string" && other.style.trim()) body.style = other.style.trim();
  if (typeof other.negativePrompt === "string" && other.negativePrompt.trim()) body.negative_prompt = other.negativePrompt.trim();
  if (other.seed !== undefined && other.seed !== "" && Number.isInteger(Number(other.seed))) body.seed = Number(other.seed);
  if (images.length) body.images = images.map(img => toUrlOrDataUri(img));

  const path = images.length ? "/v1/images/edits" : "/v1/images/generations";
  const { data } = await call(context, path, { method: "POST", body: JSON.stringify(mergePayload(body, extra)) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, String(body.output_format));
}

async function generateGrokImage(context: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = request.model;
  const isV2 = model === "grok-imagine-image-2.0";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  if (isV2 && images.length > 0) {
    throw new Error("API易：grok-imagine-image-2.0（GrokOfficial 官转）当前仅支持文生图，不支持参考图编辑");
  }
  if (images.length > 4) throw new Error(`API易：${model} 最多支持 4 张参考图`);

  const prompt = cleanPrompt(request.prompt, "en", [images.length, 0, 0]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const responseFormat = other.responseFormat === "b64_json" ? "b64_json" : "url";
  if (images.length > 0) {
    const fields: [string, string][] = [["model", model], ["prompt", prompt], ["response_format", responseFormat]];
    if (request.n && request.n > 1) fields.push(["n", String(Math.min(10, Math.floor(request.n)))]);
    const fieldName = images.length === 1 ? "image" : "image[]";
    const files: MultipartFile[] = [];
    for (let i = 0; i < images.length; i++) files.push(await toFile(context, fieldName, images[i], i + 1));
    // 文档明确：编辑端点 resolution 与 aspect_ratio 不生效且不发 size
    const mp = buildMultipart(fields, files);
    const { data } = await call(
      context,
      "/v1/images/edits",
      { method: "POST", headers: { "Content-Type": mp.contentType }, body: mp.body },
      { isSyncMedia: true },
    );
    return parseOpenAiImageAssets(data, "png");
  }

  const body: Input = { model, prompt, response_format: responseFormat };
  if (request.size) {
    const res = request.size.toLowerCase();
    if (!["1k", "1.5k", "2k"].includes(res)) {
      throw new Error(`API易：${model} 仅支持 1k / 1.5k / 2k 分辨率（不支持 ${request.size}）`);
    }
    body.resolution = res;
  }
  if (request.ratio && request.ratio !== "auto") {
    const allowedRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
    if (!allowedRatios.includes(request.ratio)) {
      throw new Error(`API易：${model} 不支持宽高比 ${request.ratio}`);
    }
    body.aspect_ratio = request.ratio;
  }
  if (isV2) {
    const quality = (typeof other.quality === "string" && other.quality) || request.quality;
    if (quality) {
      if (!["low", "medium"].includes(quality)) {
        throw new Error("API易：grok-imagine-image-2.0 仅支持 low / medium 画质（不支持 high / auto）");
      }
      body.quality = quality;
    }
    body.n = 1;
  } else if (request.n && request.n > 1) {
    body.n = Math.min(10, Math.floor(request.n));
  }
  const merged = mergePayload(body, extra);
  delete merged.size;
  const { data } = await call(context, "/v1/images/generations", { method: "POST", body: JSON.stringify(merged) }, { isSyncMedia: true });
  return parseOpenAiImageAssets(data, body.resolution === "2k" ? "png" : "jpeg");
}

// ---------- 视频模型请求构造 ----------

async function buildSeedanceVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
  headers: Record<string, string>;
}> {
  const model = request.model;
  const spec = seedanceSpecs[model];
  if (!spec) throw new Error(`API易：不支持的 Seedance 模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);

  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const hasFrames = Boolean(request.firstFrame || request.lastFrame);
  const hasRefs = images.length > 0 || videos.length > 0 || audios.length > 0;
  if (hasFrames && hasRefs) {
    throw new Error("API易：Seedance 首尾帧模式与多模态参考模式互斥，不能同时传入");
  }
  if (images.length > spec.maxImages) throw new Error(`API易：${model} 最多支持 ${spec.maxImages} 张参考图`);
  if (videos.length > spec.maxVideos) throw new Error(`API易：${model} 最多支持 ${spec.maxVideos} 段参考视频`);
  if (audios.length > spec.maxAudios) throw new Error(`API易：${model} 最多支持 ${spec.maxAudios} 段参考音频`);
  if (!spec.audioAlone && audios.length > 0 && images.length === 0 && videos.length === 0) {
    throw new Error(`API易：${model} 不支持纯音频参考，请至少搭配一张参考图或一段参考视频`);
  }

  const prompt = cleanPrompt(orderedPrompt(request), "seedance", [
    (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + images.length,
    videos.length,
    audios.length,
  ]);
  if (!prompt && !hasFrames && !hasRefs) throw new Error("API易：请提供提示词或参考素材");

  const taskType = spec.isV25Plus && typeof other.omniTaskType === "string" && other.omniTaskType !== "auto"
    ? other.omniTaskType
    : undefined;
  const resolution = (request.resolution ?? "720p").toLowerCase();
  if (!spec.resolutions.includes(resolution)) {
    throw new Error(`API易：${model} 不支持分辨率 ${request.resolution}，可选：${spec.resolutions.join(" / ")}`);
  }
  let duration: number | undefined;
  if (taskType !== "edit") {
    if (request.duration !== undefined) {
      const sec = Math.round(request.duration);
      if (sec !== -1 && (sec < spec.minSec || sec > spec.maxSec)) {
        throw new Error(`API易：${model} 时长须为 ${spec.minSec}–${spec.maxSec} 秒整数`);
      }
      duration = sec;
    } else {
      duration = 5;
    }
  }

  // 文档：参考视频内联 Base64 最容易让提交超时（无法判断是否已受理），须用公网链接。
  const videoUrls = await uploadPublicUrls(context, videos, true);
  const audioUrls = await uploadPublicUrls(context, audios, true);

  const content: Input[] = [];
  if (prompt) content.push({ type: "text", text: prompt });
  if (request.firstFrame) {
    content.push({ type: "image_url", image_url: { url: toUrlOrDataUri(request.firstFrame) }, role: "first_frame" });
  }
  if (request.lastFrame) {
    content.push({ type: "image_url", image_url: { url: toUrlOrDataUri(request.lastFrame) }, role: "last_frame" });
  }
  for (const img of images) {
    content.push({ type: "image_url", image_url: { url: toUrlOrDataUri(img) }, role: "reference_image" });
  }
  for (const url of videoUrls) {
    content.push({ type: "video_url", video_url: { url }, role: "reference_video" });
  }
  for (const url of audioUrls) {
    content.push({ type: "audio_url", audio_url: { url }, role: "reference_audio" });
  }

  const body: Input = { model, content, resolution };
  if (taskType === "edit") {
    body.omni_reference_task_type = "edit";
    body.ratio = "adaptive";
    body.duration = -1;
  } else {
    if (taskType === "extend") body.omni_reference_task_type = "extend";
    // 文档硬约束：2.5/2.6 首帧/首尾帧/编辑/延长任务必须传 ratio: "adaptive"
    if (spec.isV25Plus && (hasFrames || taskType === "extend")) {
      body.ratio = "adaptive";
    } else if (request.ratio) {
      const allowedRatios = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"];
      if (allowedRatios.includes(request.ratio)) body.ratio = request.ratio;
    }
    body.duration = duration;
  }

  if (typeof request.generateAudio === "boolean") body.generate_audio = request.generateAudio;
  if (typeof request.watermark === "boolean") body.watermark = request.watermark;
  if (spec.isV25Plus && (other.outputFormat === "mp4" || other.outputFormat === "mov")) {
    body.output_format = other.outputFormat;
  }
  if (other.seed !== undefined && other.seed !== "" && Number.isInteger(Number(other.seed))) {
    body.seed = Number(other.seed);
  }
  return {
    endpointKind: "seedance",
    path: "/seedance/api/v3/contents/generations/tasks",
    body: mergePayload(body, extra),
    headers: { "Accept-Encoding": "identity" },
  };
}

async function buildWan3OrHappyWanVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
}> {
  const model = request.model;
  const isHappyWan = model === "happywan" || model === "happywan-prime";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);

  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const hasFrames = Boolean(request.firstFrame || request.lastFrame);
  const hasRefs = images.length > 0 || videos.length > 0 || audios.length > 0;
  if (hasFrames && hasRefs) {
    throw new Error(`API易：${model} 首尾帧（first_frame / last_frame）不能与参考素材混用`);
  }
  const maxImages = isHappyWan ? 50 : 10;
  const maxVideos = isHappyWan ? 10 : 5;
  const maxAudios = isHappyWan ? 10 : 5;
  const maxDuration = isHappyWan ? 45 : 30;
  const maxPromptLen = isHappyWan ? 25_000 : 20_000;
  if (images.length > maxImages) throw new Error(`API易：${model} 最多支持 ${maxImages} 张参考图`);
  if (videos.length > maxVideos) throw new Error(`API易：${model} 最多支持 ${maxVideos} 段参考视频`);
  if (audios.length > maxAudios) throw new Error(`API易：${model} 最多支持 ${maxAudios} 段参考音频`);

  const prompt = cleanPrompt(orderedPrompt(request), "zh", [
    (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + images.length,
    videos.length,
    audios.length,
  ]);
  if (!prompt) throw new Error("API易：提示词不能为空");
  if (prompt.length > maxPromptLen) {
    throw new Error(`API易：${model} 提示词长度不能超过 ${maxPromptLen} 字符`);
  }

  const resolution = (request.resolution ?? "720P").toUpperCase();
  if (!["480P", "720P", "1080P"].includes(resolution)) {
    throw new Error(`API易：${model} 仅支持 480P / 720P / 1080P 分辨率`);
  }
  const sec = request.duration !== undefined ? Math.round(request.duration) : 5;
  if (sec !== -1 && (sec < 2 || sec > maxDuration)) {
    throw new Error(`API易：${model} 时长须为 2–${maxDuration} 秒整数`);
  }

  const videoUrls = await uploadPublicUrls(context, videos);
  const audioUrls = isHappyWan ? audios.map(aud => toUrlOrDataUri(aud)) : await uploadPublicUrls(context, audios);

  const media: Input[] = [];
  if (request.firstFrame) media.push({ type: "first_frame", url: toUrlOrDataUri(request.firstFrame) });
  if (request.lastFrame) media.push({ type: "last_frame", url: toUrlOrDataUri(request.lastFrame) });
  for (const img of images) media.push({ type: "reference_image", url: toUrlOrDataUri(img) });
  for (const url of videoUrls) media.push({ type: "reference_video", url });
  for (const url of audioUrls) media.push({ type: "reference_audio", url });

  const input: Input = { prompt };
  // 文档：HappyWan 传 negative_prompt / prompt_extend / seed 会返回 400。
  if (!isHappyWan && typeof other.negativePrompt === "string" && other.negativePrompt.trim()) {
    input.negative_prompt = other.negativePrompt.trim();
  }
  if (media.length) input.media = media;

  const parameters: Input = { resolution };

  if (!hasFrames && request.ratio) {
    const allowedRatios = isHappyWan
      ? ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]
      : ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4"];
    if (allowedRatios.includes(request.ratio)) parameters.ratio = request.ratio;
  }
  parameters.duration = sec;

  if (typeof request.generateAudio === "boolean") parameters.audio = request.generateAudio;
  if (typeof request.watermark === "boolean") parameters.watermark = request.watermark;
  if (!isHappyWan && typeof other.promptExtend === "boolean") parameters.prompt_extend = other.promptExtend;
  if (isHappyWan && (other.outputFormat === "mp4" || other.outputFormat === "mov")) {
    parameters.output_format = other.outputFormat;
  }
  if (!isHappyWan && other.seed !== undefined && other.seed !== "" && Number.isInteger(Number(other.seed))) {
    parameters.seed = Number(other.seed);
  }

  return {
    endpointKind: "videos",
    path: "/v1/videos",
    body: mergePayload({ model, input, parameters }, extra),
  };
}

async function buildWan27OrHappyHorseVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
  headers: Record<string, string>;
}> {
  const model = request.model;
  const isHappyHorse = model.startsWith("happyhorse-");
  const isT2v = model.endsWith("-t2v");
  const isI2v = model.endsWith("-i2v");
  const isR2v = model.includes("-r2v");
  const isEdit = model === "wan2.7-videoedit" || model === "happyhorse-1.0-video-edit";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);

  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const prompt = cleanPrompt(orderedPrompt(request), "zh", [
    (request.firstFrame ? 1 : 0) + images.length,
    videos.length,
    audios.length,
  ]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  if (request.lastFrame) throw new Error(`API易：${model} 不支持尾帧图`);

  const resolution = (request.resolution ?? "720P").toUpperCase();
  if (!["720P", "1080P"].includes(resolution)) {
    throw new Error(`API易：${model} 仅支持 720P / 1080P 分辨率`);
  }
  let duration: number | undefined;
  if (!isEdit) {
    const maxSec = !isHappyHorse && isR2v && videos.length > 0 ? 10 : 15;
    const sec = request.duration !== undefined ? Math.round(request.duration) : 5;
    if (sec < 2 || sec > maxSec) {
      throw new Error(`API易：${model} 时长须为 2–${maxSec} 秒整数`);
    }
    duration = sec;
  }

  const media: Input[] = [];
  // 文档：Wan 2.x 的素材只接受公网链接；HappyHorse 的图片也支持 Base64，视频不要转 Base64。
  const imageUrl = async (input: MediaInput) => isHappyHorse ? toUrlOrDataUri(input) : toPublicUrl(context, input);

  if (isT2v) {
    if (request.firstFrame || images.length || videos.length || audios.length) {
      throw new Error(`API易：${model} 为纯文生视频模型，不接受媒体输入`);
    }
  } else if (isI2v) {
    const first = request.firstFrame ?? images[0];
    if (!first) throw new Error(`API易：${model} 必须提供 1 张首帧图`);
    if (images.length > (request.firstFrame ? 0 : 1)) throw new Error(`API易：${model} 仅支持 1 张首帧图`);
    if (videos.length) throw new Error(`API易：${model} 不支持参考视频输入`);
    if (audios.length > 1) throw new Error(`API易：${model} 最多支持 1 段驱动音频`);
    if (audios.length && model !== "wan2.7-i2v") {
      throw new Error(`API易：${model} 不支持 driving_audio 音频驱动，请使用 wan2.7-i2v`);
    }
    media.push({ type: "first_frame", url: await imageUrl(first) });
    if (audios.length) media.push({ type: "driving_audio", url: await toPublicUrl(context, audios[0]) });
  } else if (isR2v) {
    if (isHappyHorse) {
      if (videos.length || audios.length) throw new Error("API易：happyhorse-1.1-r2v 仅支持 1–9 张参考图，不支持视频或音频输入");
      const allImgs = [...(request.firstFrame ? [request.firstFrame] : []), ...images];
      if (!allImgs.length || allImgs.length > 9) throw new Error("API易：happyhorse-1.1-r2v 需要 1–9 张参考图");
      for (const img of allImgs) media.push({ type: "reference_image", url: toUrlOrDataUri(img) });
    } else {
      if (audios.length) throw new Error(`API易：${model} 不支持独立音频输入`);
      if (images.length + videos.length === 0) throw new Error(`API易：${model} 需要至少 1 个参考图或参考视频`);
      if (images.length + videos.length > 5) throw new Error(`API易：${model} 参考图与参考视频合计最多 5 个`);
      if (request.firstFrame) media.push({ type: "first_frame", url: await imageUrl(request.firstFrame) });
      for (const img of images) media.push({ type: "reference_image", url: await imageUrl(img) });
      for (const vid of videos) media.push({ type: "reference_video", url: await toPublicUrl(context, vid) });
    }
  } else if (isEdit) {
    if (videos.length !== 1) throw new Error(`API易：${model} 必须传入 1 段待编辑视频`);
    if (images.length < 1 || images.length > 5) throw new Error(`API易：${model} 必须传入 1–5 张参考图`);
    media.push({ type: "video", url: await toPublicUrl(context, videos[0]) });
    for (const img of images) media.push({ type: "reference_image", url: await imageUrl(img) });
  }

  const input: Input = { prompt };
  if (media.length) input.media = media;
  if (!isHappyHorse && typeof other.negativePrompt === "string" && other.negativePrompt.trim()) {
    input.negative_prompt = other.negativePrompt.trim();
  }

  const parameters: Input = { resolution };

  // 文档红线：HappyHorse 全系与 Wan i2v / videoedit 不发 ratio；视频编辑不发 duration
  if (!isHappyHorse && (isT2v || (isR2v && !request.firstFrame)) && request.ratio) {
    const allowedRatios = ["16:9", "9:16", "1:1", "4:3", "3:4"];
    if (allowedRatios.includes(request.ratio)) parameters.ratio = request.ratio;
  }
  if (!isEdit && duration !== undefined) parameters.duration = duration;
  if (typeof other.promptExtend === "boolean") parameters.prompt_extend = other.promptExtend;
  if (typeof request.watermark === "boolean") parameters.watermark = request.watermark;
  if (other.seed !== undefined && other.seed !== "" && Number.isInteger(Number(other.seed))) {
    parameters.seed = Number(other.seed);
  }

  return {
    endpointKind: "wanTask",
    path: "/wan/api/v1/services/aigc/video-generation/video-synthesis",
    body: mergePayload({ model, input, parameters }, extra),
    headers: { "X-DashScope-Async": "enable" },
  };
}

async function buildHailuoVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
  maxWaitMs: number;
}> {
  const model = request.model;
  const isPro = model in hailuoProResolutions;
  const fixedRes = isPro ? hailuoProResolutions[model] : "768P";
  const other = request.other ?? {};
  const extra = parseExtraInput(other);

  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const hasFrames = Boolean(request.firstFrame || request.lastFrame);
  const hasRefs = images.length > 0 || videos.length > 0 || audios.length > 0;
  if (hasFrames && hasRefs) {
    throw new Error(`API易：${model} 首尾帧与参考素材互斥，不能混用`);
  }
  if (images.length > 9) throw new Error(`API易：${model} 最多支持 9 张参考图`);
  if (videos.length > 3) throw new Error(`API易：${model} 最多支持 3 段参考视频`);
  if (audios.length > 3) throw new Error(`API易：${model} 最多支持 3 段参考音频`);
  const mediaCount = (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + images.length + videos.length + audios.length;
  if (mediaCount > 12) throw new Error(`API易：${model} 媒体总数不能超过 12 项`);
  if (isPro && audios.length > 0 && images.length === 0 && videos.length === 0) {
    throw new Error(`API易：${model} 不支持纯音频参考，必须搭配至少 1 张参考图或 1 段参考视频`);
  }

  const prompt = cleanPrompt(orderedPrompt(request), "hailuo", [
    (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + images.length,
    videos.length,
    audios.length,
  ]);
  if (!prompt || prompt.length > 7000) {
    throw new Error(`API易：${model} 提示词必填且长度须在 1–7000 字符`);
  }

  const duration = request.duration !== undefined ? Math.round(request.duration) : 5;
  if (duration < 4 || duration > 15) throw new Error(`API易：${model} 时长须为 4–15 秒整数`);

  const singleFirst = !hasFrames && request.mode === "singleImage" && images.length === 1 && videos.length === 0 && audios.length === 0;
  const firstFrameInput = request.firstFrame ?? (singleFirst ? images[0] : undefined);
  const refImageInputs = singleFirst ? [] : images;

  const firstFrameUrl = firstFrameInput ? await toPublicUrl(context, firstFrameInput) : undefined;
  const lastFrameUrl = request.lastFrame ? await toPublicUrl(context, request.lastFrame) : undefined;
  const refImageUrls = await uploadPublicUrls(context, refImageInputs);
  const videoUrls = await uploadPublicUrls(context, videos);
  const audioUrls = await uploadPublicUrls(context, audios);

  const content: Input[] = [{ type: "text", text: prompt }];
  if (firstFrameUrl) content.push({ type: "image_url", image_url: { url: firstFrameUrl }, role: "first_frame" });
  if (lastFrameUrl) content.push({ type: "image_url", image_url: { url: lastFrameUrl }, role: "last_frame" });
  for (const url of refImageUrls) content.push({ type: "image_url", image_url: { url }, role: "reference_image" });
  for (const url of videoUrls) content.push({ type: "video_url", video_url: { url }, role: "reference_video" });
  for (const url of audioUrls) content.push({ type: "audio_url", audio_url: { url }, role: "reference_audio" });

  const hasVisual = hasFrames || images.length > 0 || videos.length > 0;
  const fixedRatios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
  let ratio = request.ratio && [...fixedRatios, "adaptive"].includes(request.ratio) ? request.ratio : "16:9";
  // 文档红线：纯文本或纯音频请求严禁传 adaptive
  if (!hasVisual && ratio === "adaptive") ratio = "16:9";

  const body: Input = {
    model,
    content,
    resolution: fixedRes,
    duration,
    ratio,
  };
  if (isPro && other.seed !== undefined && other.seed !== "") {
    const seed = Number(other.seed);
    if (Number.isInteger(seed) && seed >= 0 && seed <= 2_147_483_647) body.seed = seed;
  }
  const merged = mergePayload(body, extra);
  delete merged.generate_audio;
  if (!isPro) delete merged.seed;
  return {
    endpointKind: isPro ? "hailuoPro" : "hailuo",
    path: isPro ? "/hailuo-pro/v2/video_generation" : "/hailuo/v2/video_generation",
    body: merged,
    maxWaitMs: !isPro && videos.length > 0 ? 120 * 60_000 : 30 * 60_000,
  };
}

async function buildMuseVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
}> {
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const allImages = [
    ...(request.firstFrame ? [request.firstFrame] : []),
    ...(request.lastFrame ? [request.lastFrame] : []),
    ...(request.images ?? []),
  ];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  if (allImages.length > 20) throw new Error("API易：muse-video-2.0 最多支持 20 张参考图（含首尾帧）");
  if (videos.length > 5) throw new Error("API易：muse-video-2.0 最多支持 5 段参考视频");
  if (audios.length > 5) throw new Error("API易：muse-video-2.0 最多支持 5 段参考音频");

  const prompt = cleanPrompt(orderedPrompt(request), "muse", [allImages.length, videos.length, audios.length]);
  if (!prompt || prompt.length > 12_000) throw new Error("API易：muse-video-2.0 提示词必填且不超过 12,000 字符");

  const seconds = request.duration !== undefined ? Math.round(request.duration) : 4;
  if (seconds < 4 || seconds > 30) throw new Error("API易：muse-video-2.0 时长须为 4–30 秒整数");

  const imageUrls = await uploadPublicUrls(context, allImages);
  const videoUrls = await uploadPublicUrls(context, videos);
  const audioUrls = await uploadPublicUrls(context, audios);

  const allowedRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
  const size = request.ratio && allowedRatios.includes(request.ratio) ? request.ratio : "16:9";
  const body: Input = { model: "muse-video-2.0", prompt, seconds, size };
  if (imageUrls.length) body.reference_images = imageUrls;
  if (videoUrls.length) body.reference_videos = videoUrls;
  if (audioUrls.length) body.reference_audios = audioUrls;
  if (typeof other.previousVideo === "string" && other.previousVideo.trim()) {
    body.previous_video = other.previousVideo.trim();
  }
  if (other.muteVoice === true) body.mute_voice = true;
  if (typeof other.cameraMotion === "string" && other.cameraMotion.trim()) body.camera_motion = other.cameraMotion.trim();
  if (typeof other.negativePrompt === "string" && other.negativePrompt.trim()) body.negative_prompt = other.negativePrompt.trim();
  if (other.seed !== undefined && other.seed !== "" && Number.isInteger(Number(other.seed))) body.seed = Number(other.seed);

  return {
    endpointKind: "videos",
    path: "/v1/videos",
    body: mergePayload(body, extra),
  };
}

async function buildOxygenVideo(context: ProviderContext, request: ReferencedVideoRequest): Promise<{
  endpointKind: EndpointKind;
  path: string;
  body: Input;
}> {
  const other = request.other ?? {};
  const extra = parseExtraInput(other);
  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const hasFrames = Boolean(request.firstFrame || request.lastFrame);
  const hasRefs = images.length > 0 || videos.length > 0 || audios.length > 0;
  if (hasFrames && hasRefs) throw new Error("API易：oxygen-1.0 首尾帧与参考素材互斥，不能混用");
  if (images.length > 9) throw new Error("API易：oxygen-1.0 最多支持 9 张参考图");
  if (videos.length > 3) throw new Error("API易：oxygen-1.0 最多支持 3 段参考视频");
  if (audios.length > 3) throw new Error("API易：oxygen-1.0 最多支持 3 段参考音频");
  if (audios.length > 0 && images.length === 0) {
    throw new Error("API易：oxygen-1.0 参考音频必须搭配至少 1 张参考图（否则上游报 400407）");
  }

  const prompt = cleanPrompt(orderedPrompt(request), "en", [
    (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + images.length,
    videos.length,
    audios.length,
  ]);
  if (!prompt) throw new Error("API易：提示词不能为空");

  const seconds = request.duration !== undefined ? Math.round(request.duration) : 5;
  if (seconds < 4 || seconds > 15) throw new Error("API易：oxygen-1.0 时长须为 4–15 秒整数");

  const resolution = (request.resolution ?? "480p").toLowerCase();
  if (!["480p", "768p"].includes(resolution)) {
    throw new Error("API易：oxygen-1.0 仅支持 480p / 768p（320p 已下线）");
  }
  const ratio = request.ratio && ["16:9", "9:16", "1:1"].includes(request.ratio) ? request.ratio : "16:9";
  const size = resolution === "768p"
    ? (ratio === "9:16" ? "1024x1792" : "1792x1024")
    : (ratio === "9:16" ? "720x1280" : "1280x720");

  const videoUrls = hasRefs ? await uploadPublicUrls(context, videos) : [];
  const audioUrls = hasRefs ? await uploadPublicUrls(context, audios) : [];

  const envelope: Input = {};
  if (request.firstFrame && request.lastFrame) {
    envelope.images = [toUrlOrDataUri(request.firstFrame)];
    envelope.last_image = toUrlOrDataUri(request.lastFrame);
  } else if (request.lastFrame) {
    envelope.last_image = toUrlOrDataUri(request.lastFrame);
  } else if (hasRefs) {
    if (images.length) envelope.reference_images = images.map(img => toUrlOrDataUri(img));
    if (videoUrls.length) envelope.reference_videos = videoUrls;
    if (audioUrls.length) envelope.reference_audios = audioUrls;
  }
  if (!hasFrames && ratio === "1:1") envelope.aspect_ratio = "1:1";
  if (resolution === "768p" && Object.keys(envelope).length > 0) envelope.resolution = "768p";
  if (other.quality === "normal" || other.quality === "high") envelope.quality = other.quality;
  if (other.promptEnhance === "none" || other.promptEnhance === "format" || other.promptEnhance === "refine") {
    envelope.prompt_enhance = other.promptEnhance;
  }

  const body: Input = {
    model: "oxygen-1.0",
    prompt,
    seconds: String(seconds),
    size,
  };
  if (Object.keys(envelope).length > 0) {
    if (request.firstFrame && !envelope.images) envelope.images = [toUrlOrDataUri(request.firstFrame)];
    delete envelope.duration;
    body.input_reference = JSON.stringify(envelope);
  } else if (request.firstFrame) {
    body.input_reference = toUrlOrDataUri(request.firstFrame);
  }

  return {
    endpointKind: "videos",
    path: "/v1/videos",
    body: mergePayload(body, extra),
  };
}

function buildGrokVideo(request: ReferencedVideoRequest): {
  endpointKind: EndpointKind;
  path: string;
  body: Input;
} {
  const model = request.model;
  const allowedRes = grokVideoResolutions[model];
  if (!allowedRes) throw new Error(`API易：不支持的 Grok 视频模型 ${model}`);
  const other = request.other ?? {};
  const extra = parseExtraInput(other);

  const first = request.firstFrame ?? request.images?.[0];
  if ((request.images?.length ?? 0) > 1 || request.lastFrame || (request.videos?.length ?? 0) > 0 || (request.audios?.length ?? 0) > 0) {
    throw new Error(`API易：${model} 仅支持文生视频或单张首帧图生视频`);
  }
  const prompt = cleanPrompt(orderedPrompt(request), "en", [first ? 1 : 0, 0, 0]);
  if (!prompt && !first) throw new Error("API易：提示词不能为空");

  const seconds = request.duration !== undefined ? Math.round(request.duration) : 5;
  if (seconds < 1 || seconds > 15) throw new Error(`API易：${model} 时长须为 1–15 秒整数`);

  const resolution = (request.resolution ?? "480p").toLowerCase();
  if (!allowedRes.includes(resolution)) {
    throw new Error(`API易：${model} 不支持分辨率 ${request.resolution}，可选：${allowedRes.join(" / ")}`);
  }

  const body: Input = {
    model,
    prompt,
    seconds: String(seconds),
    resolution,
  };
  if (first) {
    body.input_reference = toUrlOrDataUri(first);
  } else if (request.ratio && ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"].includes(request.ratio)) {
    body.aspect_ratio = request.ratio;
  }

  return {
    endpointKind: "videosContent",
    path: "/v1/videos",
    body: mergePayload(body, extra),
  };
}

// ---------- 异步任务提交、轮询与断点恢复 ----------

function queryPath(endpointKind: EndpointKind, taskId: string): string {
  const id = encodeURIComponent(taskId);
  if (endpointKind === "imageTask") return `/v1/task/${id}`;
  if (endpointKind === "seedance") return `/seedance/api/v3/contents/generations/tasks/${id}`;
  if (endpointKind === "wanTask") return `/v1/tasks/${id}`;
  if (endpointKind === "hailuo") return `/hailuo/v2/query/video_generation/${id}`;
  if (endpointKind === "hailuoPro") return `/hailuo-pro/v2/query/video_generation/${id}`;
  return `/v1/videos/${id}`;
}

function queryHeaders(endpointKind: EndpointKind): Record<string, string> {
  return endpointKind === "seedance" ? { "Accept-Encoding": "identity" } : {};
}

async function fetchAuthorizedBinary(context: ProviderContext, path: string, mediaType: MediaKind, mimeType: string): Promise<MediaAsset> {
  const { apiKey, baseUrl } = cfg(context);
  // 密钥只发往用户设置的 API 地址，path 不接受绝对地址。
  const timeout = AbortSignal.timeout(downloadTimeoutMs);
  const response = await context.tool.fetch(`${baseUrl}${path.startsWith("/") ? path : `/${path}`}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: context.signal ? AbortSignal.any([context.signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`API易：下载成品失败（HTTP ${response.status}）：${context.tool.errorMessage(text.slice(0, 500))}`);
  }
  const ct = normalizeMime(response.headers.get("content-type") ?? mimeType, mimeType);
  return { mediaType, type: "binary", data: new Uint8Array(await response.arrayBuffer()), mimeType: ct };
}

const pendingStatuses = new Set(["queued", "submitted", "pending", "in_progress", "running", "processing"]);

async function parsePollResult(
  context: ProviderContext,
  endpointKind: EndpointKind,
  mediaType: MediaKind,
  taskId: string,
  raw: unknown,
): Promise<{ done: boolean; emptyUrl?: boolean; unknownStatus?: string; assets?: MediaAsset[] }> {
  const root = asObject(raw);
  const pendingOf = (value: unknown) => {
    const name = String(value ?? "");
    return { done: false, ...(pendingStatuses.has(name.toLowerCase()) ? {} : { unknownStatus: name || "空" }) };
  };

  if (endpointKind === "imageTask") {
    const status = String(root.status ?? "").toLowerCase();
    if (status === "completed" || status === "succeeded") {
      const urls: string[] = [];
      if (Array.isArray(root.artifacts)) {
        for (const item of root.artifacts) {
          const u = asObject(item).url;
          if (typeof u === "string" && /^https?:\/\//i.test(u)) urls.push(u);
        }
      }
      if (!urls.length && Array.isArray(root.outputs)) {
        for (const u of root.outputs) {
          if (typeof u === "string" && /^https?:\/\//i.test(u)) urls.push(u);
        }
      }
      if (!urls.length) return { done: false, emptyUrl: true };
      return { done: true, assets: [...new Set(urls)].map(url => ({ mediaType: "image", type: "url", url })) };
    }
    if (status === "failed" || status === "expired" || status === "cancelled" || status === "canceled") {
      throw failed(context.tool.errorMessage(root.error ?? root) || `图片异步任务失败（${status}）`);
    }
    return pendingOf(root.status);
  }

  if (endpointKind === "seedance") {
    const status = String(root.status ?? "").toLowerCase();
    if (status === "succeeded") {
      const url = asObject(root.content).video_url;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return { done: false, emptyUrl: true };
      return { done: true, assets: [{ mediaType: "video", type: "url", url }] };
    }
    if (status === "failed" || status === "expired" || status === "cancelled" || status === "canceled") {
      throw failed(context.tool.errorMessage(root.error ?? root) || `Seedance 任务失败（${status}）`);
    }
    return pendingOf(root.status);
  }

  if (endpointKind === "wanTask") {
    const status = String(root.status ?? "").toLowerCase();
    if (status === "completed" || status === "succeeded") {
      const url = typeof root.result_url === "string" ? root.result_url.trim() : "";
      if (!url) return { done: false, emptyUrl: true };
      if (/^https?:\/\//i.test(url)) {
        return { done: true, assets: [{ mediaType: "video", type: "url", url }] };
      }
      const asset = await fetchAuthorizedBinary(context, url, "video", "video/mp4");
      return { done: true, assets: [asset] };
    }
    if (status === "failed" || status === "expired" || status === "cancelled" || status === "canceled") {
      throw failed(context.tool.errorMessage(root.error ?? root.fail_reason ?? root) || `视频任务失败（${status}）`);
    }
    return pendingOf(root.status);
  }

  if (endpointKind === "hailuo" || endpointKind === "hailuoPro") {
    const task = asObject(root.task ?? root);
    const status = String(task.status ?? "").toLowerCase();
    if (status === "succeeded" || status === "success" || status === "completed") {
      const url = asObject(task.content).url;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return { done: false, emptyUrl: true };
      return { done: true, assets: [{ mediaType: "video", type: "url", url }] };
    }
    if (status === "failed" || status === "failure" || status === "expired" || status === "cancelled" || status === "canceled") {
      throw failed(context.tool.errorMessage(task.error ?? root.error ?? task) || `MiniMax-H3 任务失败（${status}）`);
    }
    return pendingOf(task.status);
  }

  // OpenAI Videos 兼容端点（videos / videosContent）
  const status = String(root.status ?? "").toLowerCase();
  if (status === "completed" || status === "succeeded") {
    // Grok Imagine Video 审核拦截时 status 仍为 completed 但带 error.code: "moderation_blocked"
    if (root.error) {
      const detail = context.tool.errorMessage(root.error) || "视频被内容审核拦截，无可用成片";
      throw failed(asObject(root.error).code === "moderation_blocked" ? `${detail}（内容审核拦截，平台照常计费，请修改提示词或首帧后再生成）` : detail);
    }
    const directUrl = [root.video_url, root.url].find(
      (item): item is string => typeof item === "string" && /^https?:\/\//i.test(item),
    );
    if (directUrl) {
      return { done: true, assets: [{ mediaType: "video", type: "url", url: directUrl }] };
    }
    if (endpointKind === "videosContent") {
      const asset = await fetchAuthorizedBinary(context, `/v1/videos/${encodeURIComponent(taskId)}/content`, "video", "video/mp4");
      return { done: true, assets: [asset] };
    }
    return { done: false, emptyUrl: true };
  }
  if (status === "failed" || status === "expired" || status === "cancelled" || status === "canceled") {
    throw failed(context.tool.errorMessage(root.error ?? root) || `视频生成失败（${status}）`);
  }
  return pendingOf(root.status);
}

function wait(context: ProviderContext, ms: number) {
  context.signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(context.signal!.reason); };
    context.signal?.addEventListener("abort", abort, { once: true });
  });
}

async function poll(
  context: ProviderContext,
  endpointKind: EndpointKind,
  taskId: string,
  mediaType: MediaKind,
  maxWaitMs = 30 * 60_000,
): Promise<MediaAsset[]> {
  const deadline = Date.now() + maxWaitMs;
  let delay = endpointKind === "imageTask" ? 3_000 : 5_000;
  let transient = 0;
  let emptyUrlChecks = 0;
  let unknownChecks = 0;
  let downloadErrors = 0;
  const giveUp = (error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    const withId = msg.includes(taskId) ? msg : `${msg}（任务 ID：${taskId}，远端可能仍在运行，可尝试恢复任务，请勿重复提交）`;
    return Object.assign(new Error(withId), typeof error === "object" && error ? error : undefined, { taskId });
  };
  while (true) {
    if (Date.now() > deadline) {
      // 轮询超时不标 MEDIA_TASK_FAILED：保留已持久化的 taskId 供 resumeTask 继续查询，绝不重复提交。
      const minutes = Math.max(1, Math.round(maxWaitMs / 60_000));
      throw Object.assign(
        new Error(`API易：任务 ${taskId} 等待超时（${minutes} 分钟），远端可能仍在运行，请使用恢复任务继续查询，勿重复提交`),
        { taskId },
      );
    }
    let raw: unknown;
    try {
      raw = (await call(context, queryPath(endpointKind, taskId), { headers: queryHeaders(endpointKind) })).data;
      transient = 0;
    } catch (error) {
      context.signal?.throwIfAborted();
      const status = (error as { status?: number }).status;
      // 刚提交的任务可能短暂查不到，404 多给几次机会；鉴权错误重试无意义。
      if (status === 401 || status === 403 || ++transient > (status === 404 ? 4 : 8)) throw giveUp(error);
      await wait(context, 5_000);
      continue;
    }
    let parsed: Awaited<ReturnType<typeof parsePollResult>>;
    try {
      parsed = await parsePollResult(context, endpointKind, mediaType, taskId, raw);
    } catch (error) {
      context.signal?.throwIfAborted();
      // 真正失败的任务直接结束；其余为成品下载失败，任务已完成且已计费，重试下载。
      if ((error as { code?: string }).code === "MEDIA_TASK_FAILED") throw error;
      if (++downloadErrors > 4) throw giveUp(error);
      await wait(context, 5_000);
      continue;
    }
    if (parsed.done && parsed.assets?.length) return parsed.assets;
    if (parsed.emptyUrl && ++emptyUrlChecks > 12) {
      throw Object.assign(
        new Error(`API易：任务 ${taskId} 已完成但暂未返回有效成片地址，请稍后使用恢复任务重新查询`),
        { taskId },
      );
    }
    unknownChecks = parsed.unknownStatus ? unknownChecks + 1 : 0;
    if (unknownChecks > 12) {
      throw Object.assign(
        new Error(`API易：任务 ${taskId} 持续返回未知状态 ${parsed.unknownStatus}，可能已超过查询有效期；请在控制台核对异步任务，或稍后使用恢复任务，勿重复提交`),
        { taskId },
      );
    }
    await wait(context, delay);
    delay = Math.min(delay + 1_000, 10_000);
  }
}

async function submitAndPoll(
  context: ProviderContext,
  endpointKind: EndpointKind,
  mediaType: MediaKind,
  path: string,
  payload: Input,
  model: string,
  extraHeaders: Record<string, string> = {},
  maxWaitMs = 30 * 60_000,
): Promise<MediaAsset[]> {
  let taskId: string;
  try {
    const { data, taskIdHeader, requestId } = await call(
      context,
      path,
      { method: "POST", headers: extraHeaders, body: JSON.stringify(payload) },
      { isSubmit: true },
    );
    taskId = extractTaskIdFromPayload(data, taskIdHeader);
    if (!taskId) {
      const detail = asObject(data).error ? `：${context.tool.errorMessage(asObject(data).error)}` : "";
      throw new Error(`API易：提交响应没有任务 ID${detail}${requestId ? `（request_id: ${requestId}）` : ""}，远端可能已受理并计费，请先核对控制台异步任务，请勿重复提交`);
    }
  } catch (error) {
    // 408 / 5xx 等不确定响应若携带 taskId，说明远端可能已受理：持久化后直接转入轮询，绝不二次提交。
    const recoveredId = (error as { taskId?: unknown } | null)?.taskId;
    if (typeof recoveredId !== "string" || !recoveredId) throw error;
    taskId = recoveredId;
  }
  let saveError = "";
  try {
    await context.saveTaskData?.({ kind: "apiyi", endpointKind, mediaType, taskId, model });
  } catch (error) {
    // 任务已受理：保存失败不能丢下已付费的结果，继续轮询取回。
    context.signal?.throwIfAborted();
    saveError = error instanceof Error ? error.message : String(error);
  }
  try {
    return await poll(context, endpointKind, taskId, mediaType, maxWaitMs);
  } catch (error) {
    context.signal?.throwIfAborted();
    if (!saveError || (error as { code?: string }).code === "MEDIA_TASK_FAILED") throw error;
    const msg = error instanceof Error ? error.message : String(error);
    throw Object.assign(new Error(`${msg}（任务 ID 未能保存，无法自动恢复，请在控制台查找任务 ${taskId}：${saveError}）`), { taskId });
  }
}

export default {
  id: "apiyi",
  label: "API易（APIYI）",
  icon: "https://static.apiyi.com/apiyi-logo.png",
  version,
  apiUrl: "https://api.apiyi.com",
  readme: `## API易（APIYI）

使用同一个 API易 令牌调用公开文档中的图像与视频生成模型（主节点 \`https://api.apiyi.com\`，备用节点 \`https://b.apiyi.com\`；\`api-cf.apiyi.com\` 仅限文本，请勿用于图像/视频）。

- **API Key 获取**：登录 [api.apiyi.com/token](https://api.apiyi.com/token) 创建 \`sk-xxxx\`。
  - **分组说明**：Seedance 系列需勾选 \`SeeDance2\` 分组；Wan / HappyWan / HappyHorse 需勾选 \`Wan&HappyHorse\` 分组；Nano Banana 3 需勾选 \`NanoBanana3\` 分组（按量优先）；Grok Imagine 系列需向客服申请 \`GrokOfficial\` / \`Grok_imagine_Reverse\` 分组；其余主流模型在 \`default\` / \`svip\` 分组直接可用。视频模型计费模式均须选择「按量优先」或「按量计费」。
- **余额查询**：普通 \`sk-\` 密钥不可查询余额；如需在 Toonflow 查询余额，请在 [api.apiyi.com/account/profile](https://api.apiyi.com/account/profile) 创建**个人访问令牌**（\`nap_xxxx\`，勾选「个人资料 · 读取」）填入设置，按 \`500,000 额度 = $1 USD\` 换算。
- **语言 / 对话模型**：Toonflow 媒体供应商仅提供图像与视频生成。如需使用 API易 的 170+ 对话模型（GPT / Claude / Gemini / Grok / DeepSeek / Qwen / Kimi / GLM / MiniMax 等），请在「设置 → 语言模型 → 添加自定义供应商」填写：
  - OpenAI 兼容协议：\`https://api.apiyi.com/v1\`
  - Anthropic 原生协议：\`https://api.apiyi.com\`（不要加 \`/v1\`）
  - Gemini 原生协议：\`https://api.apiyi.com\`（\`api_version: v1beta\`）
- **链接有效期**：FLUX 图片链接仅约 **10 分钟**有效；Seedream / Nano Banana 3 异步 / Seedance / Wan / HappyWan / HappyHorse / Oxygen 视频链接约 **24 小时**有效；Toonflow 会在生成完成后自动保存至工作区。
- **参考素材与临时链接**：支持 Base64 的素材（多数图像模型，以及 Seedance / Wan 3.0 / Oxygen / HappyHorse 图片、HappyWan 图片/音频）继续直接以 Base64 提交；仅接受公网链接的参考素材（Muse Video 2.0 全部参考素材、MiniMax-H3 全系图片/视频/音频、Seedance / Wan 3.0 / Oxygen 参考视频与音频、HappyWan 参考视频、HappyHorse 待编辑视频、Wan 2.x 全部素材）会上传到你在「设置 › 工作区与共享」填写的自有共享服务器，生成临时公网 HTTPS 链接，链接 **24 小时后自动过期删除**（已是公网 HTTPS 链接的素材直接使用）。注：\`muse-video-2.0\` 的参考视频功能文档有记载但尚未实测确认。
- **Grok Imagine 图像**：1.5k 与 3:2 / 2:3 仅 \`GrokOfficial\` 分组可用；参考图编辑仅 \`Grok_imagine_Reverse\` 分组可用。
- **FLUX**：文生图按「尺寸」出图，带参考图时按「比例」出图。
- **未纳入项说明**：
  - 实时语音（\`gpt-realtime-2.1\` / \`-mini\`、\`qwen3.5-omni-*-realtime\`）为 WebSocket 双向实时对话，不属于离线音频生成；\`tts-1\` / \`tts-1-hd\` 在公开文档中无端点与参数说明，未猜测纳入。
  - 已下线/暂停模型：Veo 3.1（官转/官逆）、Sora 2（官转/官逆）、\`gpt-image-1\`、\`gemini-2.5-flash-image-preview\`、\`sora_image\`、\`gpt-4o-image\`。
  - Nano Banana 3 的 \`SVG_LAYERING\`：输出 SVG，Toonflow 无法保存为图片结果。
  - 仅聊天客户端用的后缀/别名（\`gemini-3-pro-image-preview-1k/2k/4k\`、\`gemini-3.1-flash-image-4k\`、\`nano-banana\` 等）及未在实时目录在架的旧版（\`gpt-image-1-mini/1.5\`、\`flux-2-klein-*\`、\`flux-pro*\`）未纳入。`,
  rules,
  models: [
    // ---- 图像：GPT-Image-2 官转（7）----
    {"id":"gpt-image-2.6-sunburst","label":"gpt-image-2.6-sunburst（官转精细）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"complexity","title":"规划复杂度（complexity）","value":"","options":[{"label":"默认（high）","value":""},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2.6-flare","label":"gpt-image-2.6-flare（官转快速）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"complexity","title":"规划复杂度（complexity）","value":"","options":[{"label":"默认（high）","value":""},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2.5-sunburst","label":"gpt-image-2.5-sunburst（官转精细）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2.5-sunburst-2026-09-08","label":"gpt-image-2.5-sunburst-2026-09-08","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2.5-flare","label":"gpt-image-2.5-flare（官转快速）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2.5-flare-2026-09-08","label":"gpt-image-2.5-flare-2026-09-08","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"透明（transparent，仅 png/webp）","value":"transparent"},{"label":"不透明（opaque）","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    {"id":"gpt-image-2","label":"gpt-image-2（官转）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1024x1024","1536x1024","1024x1536","2048x2048","2048x1152","3840x2160","2160x3840"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，例如 {\"moderation\":\"low\"}"}}]},
    // ---- 图像：GPT-Image-2-All 官逆（3）----
    {"id":"gpt-image-2.6-all","label":"gpt-image-2.6-all（官逆）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","512x512","768x768","1024x1024","1536x1536","1024x768","1536x1152","768x1024","1152x1536","1536x1024","1024x1536","1280x720","1536x864","720x1280","864x1536","2048x2048","2048x1152","2048x1536","1920x1080","2880x2880","3840x2160"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"透明（transparent，建议 ≤2K）","value":"transparent"},{"label":"opaque","value":"opaque"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url（24h 链接）","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gpt-image-2.5-all","label":"gpt-image-2.5-all（官逆，prompt 控尺寸）","type":"image","mode":["text","singleImage","multiReference"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gpt-image-2-all","label":"gpt-image-2-all（官逆，prompt 控尺寸）","type":"image","mode":["text","singleImage","multiReference"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：GPT-Image-2-VIP 官逆（4）----
    {"id":"gpt-image-2.5-vip","label":"gpt-image-2.5-vip（官逆 30 档锁尺寸）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1280x1280","848x1280","1280x848","960x1280","1280x960","1024x1280","1280x1024","720x1280","1280x720","1280x544","2048x2048","1360x2048","2048x1360","1536x2048","2048x1536","1632x2048","2048x1632","1152x2048","2048x1152","2048x864","2880x2880","2336x3520","3520x2336","2480x3312","3312x2480","2560x3216","3216x2560","2160x3840","3840x2160","3840x1632"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gpt-image-2.5-sunburst-vip","label":"gpt-image-2.5-sunburst-vip（官逆）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1280x1280","848x1280","1280x848","960x1280","1280x960","1024x1280","1280x1024","720x1280","1280x720","1280x544","2048x2048","1360x2048","2048x1360","1536x2048","2048x1536","1632x2048","2048x1632","1152x2048","2048x1152","2048x864","2880x2880","2336x3520","3520x2336","2480x3312","3312x2480","2560x3216","3216x2560","2160x3840","3840x2160","3840x1632"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gpt-image-2.5-flare-vip","label":"gpt-image-2.5-flare-vip（官逆）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1280x1280","848x1280","1280x848","960x1280","1280x960","1024x1280","1280x1024","720x1280","1280x720","1280x544","2048x2048","1360x2048","2048x1360","1536x2048","2048x1536","1632x2048","2048x1632","1152x2048","2048x1152","2048x864","2880x2880","2336x3520","3520x2336","2480x3312","3312x2480","2560x3216","3216x2560","2160x3840","3840x2160","3840x1632"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gpt-image-2-vip","label":"gpt-image-2-vip（官逆）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["auto","1280x1280","848x1280","1280x848","960x1280","1280x960","1024x1280","1280x1024","720x1280","1280x720","1280x544","2048x2048","1360x2048","2048x1360","1536x2048","2048x1536","1632x2048","2048x1632","1152x2048","2048x1152","2048x864","2880x2880","2336x3520","3520x2336","2480x3312","3312x2480","2560x3216","3216x2560","2160x3840","3840x2160","3840x1632"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：Nano Banana / Gemini 原生（8）----
    {"id":"gemini-nano-banana-3","label":"gemini-nano-banana-3（Nano Banana 3，需 NanoBanana3 分组）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K","8K"],"imageRatios":["1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"select","field":"executionMode","title":"调用模式","value":"sync","options":[{"label":"同步（Gemini 原生 :generateContent）","value":"sync"},{"label":"异步任务（/v1/task/submit，推荐 4K/8K）","value":"async"}]},{"type":"select","field":"thinkingLevel","title":"思考深度（thinkingLevel）","value":"","options":[{"label":"默认（medium）","value":""},{"label":"minimal","value":"minimal"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"select","field":"background","title":"背景（background）","value":"AUTO","options":[{"label":"默认（AUTO）","value":"AUTO"},{"label":"透明（TRANSPARENT）","value":"TRANSPARENT"},{"label":"不透明（OPAQUE，仅异步）","value":"OPAQUE"}]},{"type":"select","field":"task","title":"进阶任务（仅异步）","value":"","options":[{"label":"常规生图/编辑","value":""},{"label":"UPSCALE（放大）","value":"UPSCALE"}]},{"type":"switch","field":"layers","title":"多图层拆解（layers）","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-nano-banana-2.1","label":"gemini-nano-banana-2.1（Nano Banana 2.1）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"select","field":"thinkingLevel","title":"思考深度（thinkingLevel）","value":"","options":[{"label":"默认（medium）","value":""},{"label":"minimal","value":"minimal"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-3-pro-image","label":"gemini-3-pro-image（Nano Banana Pro）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-3-pro-image-preview","label":"gemini-3-pro-image-preview（Nano Banana Pro）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-3.1-flash-image","label":"gemini-3.1-flash-image（Nano Banana 2）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["512","1K","2K","4K"],"imageRatios":["1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"select","field":"thinkingLevel","title":"思考深度（thinkingLevel）","value":"","options":[{"label":"默认（minimal）","value":""},{"label":"minimal","value":"minimal"},{"label":"High","value":"High"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-3.1-flash-image-preview","label":"gemini-3.1-flash-image-preview（Nano Banana 2）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["512","1K","2K","4K"],"imageRatios":["1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"select","field":"thinkingLevel","title":"思考深度（thinkingLevel）","value":"","options":[{"label":"默认（minimal）","value":""},{"label":"minimal","value":"minimal"},{"label":"High","value":"High"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-3.1-flash-lite-image","label":"gemini-3.1-flash-lite-image（Nano Banana 2 Lite）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K"],"imageRatios":["1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"gemini-2.5-flash-image","label":"gemini-2.5-flash-image（Nano Banana 一代）","type":"image","mode":["text","singleImage","multiReference"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：FLUX（6）----
    {"id":"flux-2-max","label":"flux-2-max","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1024x1536","1536x1024","1440x2048","1920x1080","2048x2048"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"switch","field":"promptUpsampling","title":"自动扩写提示词","value":false},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"flux-2-pro","label":"flux-2-pro","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1024x1536","1536x1024","1440x2048","1920x1080","2048x2048"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"switch","field":"promptUpsampling","title":"自动扩写提示词","value":false},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"flux-2-flex","label":"flux-2-flex","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1024x1536","1536x1024","1440x2048","1920x1080","2048x2048"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"inputNumber","field":"steps","title":"迭代步数（1–50）","value":50,"props":{"min":1,"max":50,"step":1}},{"type":"inputNumber","field":"guidance","title":"引导强度（1.5–10）","value":4.5,"props":{"min":1.5,"max":10,"step":0.5}},{"type":"switch","field":"promptUpsampling","title":"自动扩写提示词","value":false},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"flux-kontext-max","label":"flux-kontext-max","type":"image","mode":["text","singleImage"],"imageSizes":["1024x1024","1024x1536","1536x1024","1440x2048","1920x1080","2048x2048"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"flux-kontext-pro","label":"flux-kontext-pro","type":"image","mode":["text","singleImage"],"imageSizes":["1024x1024","1024x1536","1536x1024","1440x2048","1920x1080","2048x2048"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"flux-dev","label":"flux-dev","type":"image","mode":["text","singleImage"],"imageSizes":["1024x1024","1024x1536","1536x1024","1920x1080"],"imageRatios":["1:1","16:9","9:16","4:3","3:2"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"jpeg","options":[{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"inputNumber","field":"safetyTolerance","title":"审核宽松度（0–6）","value":2,"props":{"min":0,"max":6,"step":1}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：Seedream（7）----
    {"id":"seedream-5-5-261028","label":"seedream-5-5-261028（海外 BytePlus）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"透明（transparent，需 png）","value":"transparent"},{"label":"opaque","value":"opaque"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url（24h 直链）","value":"url"},{"label":"b64_json（经 API易 网关加速）","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"layerDecomposition","title":"图层拆分（仅单图）","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedream-5-5-261028","label":"doubao-seedream-5-5-261028（国内火山引擎）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"透明（transparent，需 png）","value":"transparent"},{"label":"opaque","value":"opaque"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url（24h 直链）","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"layerDecomposition","title":"图层拆分（仅单图）","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"seedream-5-0-pro-260628","label":"seedream-5-0-pro-260628","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"seedream-5-0-flash-260915","label":"seedream-5-0-flash-260915","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"layerDecomposition","title":"图层拆分（仅单图）","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"seedream-5-0-260128","label":"seedream-5-0-260128","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["2K","3K"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"png","options":[{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"sequential","title":"启用批量序列出图","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"seedream-4-5-251128","label":"seedream-4-5-251128","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["2K","4K"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"sequential","title":"启用批量序列出图","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"seedream-4-0-250828","label":"seedream-4-0-250828","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"switch","field":"watermark","title":"添加水印","value":false},{"type":"switch","field":"sequential","title":"启用批量序列出图","value":false},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：MAI-Image（4）----
    {"id":"MAI-Image-2.7","label":"MAI-Image-2.7","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1536x1536","2048x2048","1536x1024","1024x1536","2048x1360","1360x2048","1792x1008","1008x1792","2048x1152","1152x2048","3072x768","4096x1024"],"rules":[{"type":"select","field":"background","title":"背景（background）","value":"","options":[{"label":"默认（不透明）","value":""},{"label":"透明（transparent）","value":"transparent"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MAI-Image-2.7-Flash","label":"MAI-Image-2.7-Flash","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1536x1536","2048x2048","1536x1024","1024x1536","2048x1360","1360x2048","1792x1008","1008x1792","2048x1152","1152x2048","3072x768","4096x1024"],"rules":[{"type":"select","field":"background","title":"背景（background）","value":"","options":[{"label":"默认（不透明）","value":""},{"label":"透明（transparent）","value":"transparent"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MAI-Image-2.6","label":"MAI-Image-2.6","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1536x1536","1536x1024","1024x1536","1792x1008","1008x1792","3072x768"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MAI-Image-2.6-Flash","label":"MAI-Image-2.6-Flash","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","1536x1536","1536x1024","1024x1536","1792x1008","1008x1792","3072x768"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：Hunyuan Image（2）----
    {"id":"hy-image-v3.5-preview-2k","label":"hy-image-v3.5-preview-2k（混元 2K）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1024x1024","2048x2048","2048x1152","1152x2048","2560x1440"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"hy-image-v3.5-preview-4k","label":"hy-image-v3.5-preview-4k（混元 4K）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["2048x2048","3840x2160","4096x4096","5461x3072","8192x2048"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：Muse Image（1）----
    {"id":"muse-image-2.0","label":"muse-image-2.0","type":"image","mode":["text","singleImage","multiReference"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"webp","options":[{"label":"webp","value":"webp"},{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"select","field":"background","title":"背景（background）","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"透明（transparent，输出 png）","value":"transparent"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"b64_json","options":[{"label":"b64_json","value":"b64_json"},{"label":"url","value":"url"}]},{"type":"input","field":"style","title":"视觉风格（style）","value":"","props":{"placeholder":"如 photorealistic / cinematic / anime / 3d"}},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 图像：Grok Imagine（3，需申请分组）----
    {"id":"grok-imagine-image","label":"grok-imagine-image（需申请 Grok 分组）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1k","1.5k","2k"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"grok-imagine-image-quality","label":"grok-imagine-image-quality（需申请 Grok 分组）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1k","1.5k","2k"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"rules":[{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"grok-imagine-image-2.0","label":"grok-imagine-image-2.0（需申请 GrokOfficial 分组）","type":"image","mode":["text"],"imageSizes":["1k","1.5k","2k"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"rules":[{"type":"select","field":"quality","title":"画质（quality）","value":"low","options":[{"label":"low","value":"low"},{"label":"medium","value":"medium"}]},{"type":"select","field":"responseFormat","title":"返回格式","value":"url","options":[{"label":"url","value":"url"},{"label":"b64_json","value":"b64_json"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Seedance（7，需 SeeDance2 分组）----
    {"id":"doubao-seedance-2-6-261215","label":"doubao-seedance-2-6-261215（Seedance 2.6）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k"]}],"rules":[{"type":"select","field":"omniTaskType","title":"全模态任务类型","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"视频编辑（edit）","value":"edit"},{"label":"视频延长（extend）","value":"extend"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-6-flash-261215","label":"doubao-seedance-2-6-flash-261215（Seedance 2.6 Flash）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"select","field":"omniTaskType","title":"全模态任务类型","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"视频编辑（edit）","value":"edit"},{"label":"视频延长（extend）","value":"extend"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-5-260628","label":"doubao-seedance-2-5-260628（Seedance 2.5）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","4k"]}],"rules":[{"type":"select","field":"omniTaskType","title":"全模态任务类型","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"视频编辑（edit）","value":"edit"},{"label":"视频延长（extend）","value":"extend"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-5-flash-261115","label":"doubao-seedance-2-5-flash-261115（Seedance 2.5 Flash）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}],"rules":[{"type":"select","field":"omniTaskType","title":"全模态任务类型","value":"auto","options":[{"label":"自动（auto）","value":"auto"},{"label":"视频编辑（edit）","value":"edit"},{"label":"视频延长（extend）","value":"extend"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-0-260128","label":"doubao-seedance-2-0-260128（Seedance 2.0）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","4k"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-0-fast-260128","label":"doubao-seedance-2-0-fast-260128（Seedance 2.0 Fast）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"doubao-seedance-2-0-mini-260615","label":"doubao-seedance-2-0-mini-260615（Seedance 2.0 Mini）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Wan 3.0（2，需 Wan&HappyHorse 分组）----
    {"id":"wan3.0-video","label":"wan3.0-video（通义万相 3.0）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词（prompt_extend）","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan3.0-video-prime","label":"wan3.0-video-prime（通义万相 3.0 优速版）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词（prompt_extend）","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：HappyWan / Wan 4.0（2，需 Wan&HappyHorse 分组）----
    {"id":"happywan","label":"happywan（Wan 4.0 标准版）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480P","720P","1080P"]}],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"happywan-prime","label":"happywan-prime（Wan 4.0 优速版）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480P","720P","1080P"]}],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"mp4","options":[{"label":"mp4","value":"mp4"},{"label":"mov","value":"mov"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Wan 2.7 & 2.6（8，需 Wan&HappyHorse 分组）----
    {"id":"wan2.7-t2v","label":"wan2.7-t2v","type":"video","mode":["text"],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.7-i2v","label":"wan2.7-i2v","type":"video","mode":["singleImage",["imageReference:1","audioReference:1"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.7-r2v","label":"wan2.7-r2v","type":"video","mode":[["imageReference:5","videoReference:5"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.7-videoedit","label":"wan2.7-videoedit","type":"video","mode":[["imageReference:5","videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.6-t2v","label":"wan2.6-t2v","type":"video","mode":["text"],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.6-i2v","label":"wan2.6-i2v","type":"video","mode":["singleImage"],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.6-r2v","label":"wan2.6-r2v","type":"video","mode":[["imageReference:5","videoReference:5"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"wan2.6-r2v-flash","label":"wan2.6-r2v-flash","type":"video","mode":[["imageReference:5","videoReference:5"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选，≤500 字符"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：HappyHorse（4，需 Wan&HappyHorse 分组）----
    {"id":"happyhorse-1.1-t2v","label":"happyhorse-1.1-t2v","type":"video","mode":["text"],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"happyhorse-1.1-i2v","label":"happyhorse-1.1-i2v","type":"video","mode":["singleImage"],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"happyhorse-1.1-r2v","label":"happyhorse-1.1-r2v","type":"video","mode":[["imageReference:9"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"happyhorse-1.0-video-edit","label":"happyhorse-1.0-video-edit","type":"video","mode":[["imageReference:5","videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["720P","1080P"]}],"rules":[{"type":"switch","field":"promptExtend","title":"智能改写提示词","value":true},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：MiniMax-H3 & Pro（4）----
    {"id":"MiniMax-H3","label":"MiniMax-H3（768P 自部署）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P"]}],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MiniMax-H3-768P","label":"MiniMax-H3-768P（Pro 高性能）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MiniMax-H3-1080P","label":"MiniMax-H3-1080P（Pro 高性能）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["1080P"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"MiniMax-H3-2K","label":"MiniMax-H3-2K（Pro 高性能）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["2K"]}],"rules":[{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"0–2147483647"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Muse Video 2.0（1）----
    {"id":"muse-video-2.0","label":"muse-video-2.0（参考视频未确认）","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:20","videoReference:5","audioReference:5"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p"]}],"rules":[{"type":"switch","field":"muteVoice","title":"去除人物配音保留环境音（mute_voice）","value":false},{"type":"input","field":"cameraMotion","title":"运镜指令（camera_motion）","value":"","props":{"placeholder":"如 pan_left / zoom_in / orbit / tracking_shot / static"}},{"type":"input","field":"previousVideo","title":"续写源视频 URL（previous_video）","value":"","props":{"placeholder":"可选公网 HTTPS 视频链接"}},{"type":"input","field":"negativePrompt","title":"负向提示词","value":"","props":{"placeholder":"可选"}},{"type":"input","field":"seed","title":"随机种子（seed）","value":"","props":{"placeholder":"可选整数"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Oxygen（1）----
    {"id":"oxygen-1.0","label":"oxygen-1.0","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","768p"]}],"rules":[{"type":"select","field":"quality","title":"画质档（quality）","value":"high","options":[{"label":"high","value":"high"},{"label":"normal","value":"normal"}]},{"type":"select","field":"promptEnhance","title":"提示词增强（prompt_enhance）","value":"refine","options":[{"label":"refine（润色扩写）","value":"refine"},{"label":"format（规整格式）","value":"format"},{"label":"none（原样使用）","value":"none"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    // ---- 视频：Grok Imagine Video（3，需申请 GrokOfficial 分组）----
    {"id":"grok-imagine-video","label":"grok-imagine-video（需申请 GrokOfficial 分组）","type":"video","mode":["text","singleImage"],"audio":true,"durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p"]}],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"grok-imagine-video-1.5","label":"grok-imagine-video-1.5（需申请 GrokOfficial 分组）","type":"video","mode":["text","singleImage"],"audio":true,"durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
    {"id":"grok-imagine-video-1.5-lite","label":"grok-imagine-video-1.5-lite（需申请 GrokOfficial 分组）","type":"video","mode":["text","singleImage"],"audio":true,"durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选"}}]},
  ],
  async getBalance(): Promise<ProviderBalance> {
    const context = this as ProviderContext;
    const accessToken = String(context.config.accessToken ?? "").trim().replace(/^Bearer\s+/i, "");
    if (!accessToken) {
      throw new Error("API易：普通 sk- 密钥不支持查余额，请在供应商设置中填写个人访问令牌（nap_xxxx，于 api.apiyi.com/account/profile 创建并勾选「个人资料 · 读取」）");
    }
    const { data } = await call<{ data?: { quota?: unknown; used_quota?: unknown } }>(
      context,
      "/api/user/self",
      { method: "GET", headers: { Accept: "application/json" } },
      { authToken: accessToken, bareAuth: true },
    );
    const info = asObject(data?.data ?? data);
    const quota = Number(info.quota);
    if (!Number.isFinite(quota)) throw new Error("API易：余额查询未返回有效 quota 字段");
    const usedQuota = Number(info.used_quota);
    return {
      balance: Number((quota / 500_000).toFixed(4)),
      unit: "USD",
      ...(Number.isFinite(usedQuota) ? { totalConsumption: Number((usedQuota / 500_000).toFixed(4)) } : {}),
    };
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const model = request.model;
    if (gptImage2OfficialIds.has(model)) return generateGptImage2Official(context, request);
    if (gptImage2AllIds.has(model)) return generateGptImage2All(context, request);
    if (gptImage2VipIds.has(model)) return generateGptImage2Vip(context, request);
    if (model in geminiImageSpecs) return generateGeminiImage(context, request);
    if (model in fluxMaxRefs) return generateFluxImage(context, request);
    if (model in seedreamSpecs) return generateSeedreamImage(context, request);
    if (model in maiImageSpecs) return generateMaiImage(context, request);
    if (model in hunyuanImageSpecs) return generateHunyuanImage(context, request);
    if (model === "muse-image-2.0") return generateMuseImage(context, request);
    if (grokImageIds.has(model)) return generateGrokImage(context, request);
    throw new Error(`API易：不支持的图像模型 ${model}`);
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const req = request as ReferencedVideoRequest;
    const model = req.model;
    if (model in seedanceSpecs) {
      const task = await buildSeedanceVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model, task.headers);
    }
    if (model === "wan3.0-video" || model === "wan3.0-video-prime" || model === "happywan" || model === "happywan-prime") {
      const task = await buildWan3OrHappyWanVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model);
    }
    if (wan27TaskIds.has(model)) {
      const task = await buildWan27OrHappyHorseVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model, task.headers);
    }
    if (model === "MiniMax-H3" || model in hailuoProResolutions) {
      const task = await buildHailuoVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model, {}, task.maxWaitMs);
    }
    if (model === "muse-video-2.0") {
      const task = await buildMuseVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model);
    }
    if (model === "oxygen-1.0") {
      const task = await buildOxygenVideo(context, req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model);
    }
    if (model in grokVideoResolutions) {
      const task = buildGrokVideo(req);
      return submitAndPoll(context, task.endpointKind, "video", task.path, task.body, model);
    }
    throw new Error(`API易：不支持的视频模型 ${model}`);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { endpointKind, mediaType, taskId } = data;
    const validKinds: EndpointKind[] = ["imageTask", "seedance", "videos", "videosContent", "wanTask", "hailuo", "hailuoPro"];
    if (
      data.kind !== "apiyi"
      || !validKinds.includes(endpointKind as EndpointKind)
      || (mediaType !== "image" && mediaType !== "video")
      || typeof taskId !== "string"
      || !taskId
    ) {
      throw failed("任务恢复数据无效");
    }
    return poll(context, endpointKind as EndpointKind, taskId, mediaType);
  },
} satisfies ProviderDefinition<typeof rules>;
