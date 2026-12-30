// ArgoLink（https://argolink.io）作为 Toonflow 媒体模型供应商，接入其图片与视频模型。
// 通用规则依据 https://argolink.io/en/docs；各模型字段与上限依据 https://argolink.io/en/models/{模型 ID}（2026-12-30 核对）。
// 图片：POST /v1/images/generations、/v1/images/edits，同步返回；视频：POST /v1/videos 提交，GET /v1/videos/{request_id} 查询。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "在 ArgoLink 控制台的 API Keys 页面创建" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://argolink.io",
    props: { placeholder: "https://argolink.io（不要加 /v1）" },
  },
] as const;

type Input = Record<string, unknown>;
type MediaKind = "image" | "video" | "audio";
type ReferencedVideoRequest = VideoRequest & {
  referenceOrder?: ({ type: MediaKind; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};
type Reference = { url: string } | { data: Uint8Array; mimeType: string };

interface VideoSpec {
  resolutions: string[];
  /** 时长范围（整数秒）；缺省表示时长跟随输入视频，不发送。 */
  seconds?: [number, number];
  ratios: string[];
  /** 只有带参考素材时才能用的比例。 */
  referenceRatios?: string[];
  /** 支持的首尾帧数量：1 仅首帧，2 首帧加尾帧。 */
  frames?: 1 | 2;
  /** 首帧模式也接受固定比例（会裁切首帧）；缺省只接受 adaptive。 */
  cropFrames?: boolean;
  /** 参考图片、视频、音频各自的上限，以及合计上限。 */
  references?: [number, number, number, number];
  audioAlone?: boolean;
  tasks?: ("edit" | "extend")[];
  maxPrompt?: number;
  alwaysAudio?: boolean;
}

interface ImageSpec {
  /** pixels：size 传实际像素；ratio：传 aspect_ratio 与 resolution。 */
  frame: "pixels" | "ratio";
  sizes: string[];
  ratios: string[];
  maxImages: number;
  /** 参考图合计上限（MB）；文档没写的按请求体 100 MB 折算 base64 后取 70。 */
  maxTotalMb: number;
  qualities?: string[];
  formats?: string[];
  transparent?: boolean;
}

const wideRatios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
const klingRatios = ["21:9", "16:9", "1:1", "9:16"];

const videoSpecs: Record<string, VideoSpec> = {
  "seedance-2.6": { resolutions: ["720p", "1080p", "4k"], seconds: [4, 30], ratios: wideRatios, frames: 2, references: [30, 10, 10, 50], tasks: ["edit", "extend"] },
  "seedance-2.6-flash": { resolutions: ["720p", "1080p"], seconds: [4, 30], ratios: wideRatios, frames: 2, references: [10, 5, 5, 20], tasks: ["edit", "extend"], maxPrompt: 15_000 },
  "seedance-2.5": { resolutions: ["480p", "720p", "1080p", "4k"], seconds: [4, 30], ratios: wideRatios, frames: 2, references: [30, 10, 10, 50], audioAlone: true, tasks: ["edit", "extend"] },
  "seedance-2.5-flash": { resolutions: ["480p", "720p"], seconds: [4, 30], ratios: wideRatios, frames: 2, references: [10, 5, 5, 20], audioAlone: true, tasks: ["edit", "extend"] },
  "seedance-2.0": { resolutions: ["480p", "720p", "1080p", "4k"], seconds: [4, 15], ratios: wideRatios, frames: 2, cropFrames: true, references: [9, 3, 3, 15] },
  "seedance-2.0-fast": { resolutions: ["480p", "720p"], seconds: [4, 15], ratios: wideRatios, frames: 2, cropFrames: true, references: [9, 3, 3, 15] },
  "seedance-2.0-mini": { resolutions: ["480p", "720p"], seconds: [4, 15], ratios: wideRatios, frames: 2, cropFrames: true, references: [9, 3, 3, 15] },
  "muse-video-2": { resolutions: ["720p"], seconds: [4, 30], ratios: wideRatios, referenceRatios: ["adaptive"], frames: 1, cropFrames: true, references: [20, 5, 5, 30] },
  "happywan": { resolutions: ["480p", "720p", "1080p"], seconds: [2, 45], ratios: [...wideRatios, "adaptive"], frames: 2, cropFrames: true, references: [50, 10, 10, 70], audioAlone: true, tasks: ["edit", "extend"], maxPrompt: 25_000 },
  // 首帧能否用固定比例，模型页前后说法不一，按更严的一种处理。
  "happywan-prime": { resolutions: ["480p", "720p", "1080p", "4k"], seconds: [2, 45], ratios: [...wideRatios, "adaptive"], frames: 2, references: [50, 10, 10, 70], audioAlone: true, tasks: ["edit", "extend"], maxPrompt: 25_000 },
  "wan-3": { resolutions: ["480p", "720p", "1080p"], seconds: [2, 30], ratios: [...wideRatios, "adaptive"], frames: 2, cropFrames: true, references: [10, 5, 5, 20], audioAlone: true, tasks: ["edit", "extend"], maxPrompt: 20_000 },
  "wan-3-prime": { resolutions: ["480p", "720p", "1080p"], seconds: [4, 30], ratios: ["16:9", "1:1", "9:16"], referenceRatios: ["4:3", "3:4", "adaptive"], references: [10, 5, 5, 20], maxPrompt: 20_000 },
  "kling-4.5-preview": { resolutions: ["1080p"], seconds: [4, 45], ratios: wideRatios, frames: 2, cropFrames: true },
  "kling-4.0": { resolutions: ["720p", "1080p"], seconds: [3, 30], ratios: klingRatios, referenceRatios: ["adaptive"], frames: 2, references: [10, 5, 0, 15], tasks: ["edit"], maxPrompt: 26_000 },
  "kling-4.0-flash": { resolutions: ["720p"], seconds: [3, 20], ratios: klingRatios, referenceRatios: ["adaptive"], frames: 1, references: [10, 5, 0, 15], tasks: ["edit"], maxPrompt: 26_000 },
  "kling-3.0": { resolutions: ["720p", "1080p", "4k"], seconds: [3, 15], ratios: ["16:9", "1:1", "9:16"], frames: 2 },
  "kling-3.0-motion-control": { resolutions: ["720p", "1080p"], ratios: [], references: [1, 1, 0, 2], maxPrompt: 2_500 },
  "minimax-h3": { resolutions: ["768p", "2k"], seconds: [4, 15], ratios: wideRatios, referenceRatios: ["adaptive"], frames: 2, references: [9, 3, 3, 12], maxPrompt: 7_000, alwaysAudio: true },
  "pixverse-v7": { resolutions: ["480p", "720p", "1080p", "2k"], seconds: [3, 60], ratios: [...wideRatios, "3:2", "2:3"], referenceRatios: ["adaptive"], frames: 1, references: [30, 5, 5, 40], maxPrompt: 20_000 },
  "magi-2": { resolutions: ["1080p"], seconds: [4, 30], ratios: wideRatios, frames: 2, cropFrames: true, references: [10, 5, 5, 20], audioAlone: true, maxPrompt: 15_000 },
  "gemini-omni-1.2-flash": { resolutions: ["720p", "1080p", "4k"], seconds: [3, 15], ratios: ["16:9", "9:16"], frames: 2, cropFrames: true, references: [10, 3, 0, 13], tasks: ["edit"], maxPrompt: 5_000 },
  // 字段名与其他视频模型不同，见 grokBody；模型页没写参考图上限，这里保守取 7 张。
  "grok-imagine-video-1.5": { resolutions: ["480p", "720p", "1080p"], seconds: [1, 15], ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3"], frames: 2, references: [7, 0, 0, 7] },
};

/** GPT Image 的 size 要传实际像素；档位与比例的对应关系取自 ArgoLink 的模型目录。 */
const pixelSizes: Record<string, Record<string, string>> = {
  "1K": { "1:1": "1024x1024", "3:4": "768x1024", "4:3": "1024x768", "2:3": "682x1024", "3:2": "1024x682", "9:16": "576x1024", "16:9": "1024x576", "21:9": "1024x439", "5:2": "1024x410" },
  "2K": { "1:1": "1440x1440", "3:4": "1440x1920", "4:3": "1920x1440", "2:3": "1152x1728", "3:2": "1728x1152", "9:16": "1152x2048", "16:9": "2048x1152", "21:9": "2048x878", "5:2": "2048x819" },
  "4K": { "1:1": "2160x2160", "3:4": "2160x2880", "4:3": "2880x2160", "2:3": "2160x3240", "3:2": "3240x2160", "9:16": "2160x3840", "16:9": "3840x2160", "21:9": "3840x1646", "5:2": "3840x1536" },
};

const gptImage: ImageSpec = { frame: "pixels", sizes: ["1K", "2K", "4K"], ratios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "5:2"], maxImages: 16, maxTotalMb: 70, qualities: ["auto", "low", "medium", "high"] };
const gptImage26Token: ImageSpec = { ...gptImage, qualities: ["auto", "low", "medium", "high", "xhigh", "max"], formats: ["png", "jpeg", "webp"] };
const nanoRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9"];
const nanoBanana: ImageSpec = { frame: "ratio", sizes: ["1K", "2K", "4K"], ratios: [...nanoRatios, "1:4", "4:1", "1:8", "8:1"], maxImages: 14, maxTotalMb: 48 };
const seedream: ImageSpec = { frame: "ratio", sizes: ["1K", "2K"], ratios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "2:1", "1:2", "9:21"], maxImages: 8, maxTotalMb: 48 };

const imageSpecs: Record<string, ImageSpec> = {
  "gpt-image-2.6-sunburst": gptImage,
  "gpt-image-2.6-flare": gptImage,
  "gpt-image-2.6-sunburst-token": gptImage26Token,
  "gpt-image-2.6-flare-token": gptImage26Token,
  "gpt-image-2.5-sunburst": gptImage,
  "gpt-image-2.5-flare": gptImage,
  "gpt-image-2.5-sunburst-token": gptImage,
  "gpt-image-2.5-flare-token": gptImage,
  "gpt-image-2": gptImage,
  "nano-banana-3": { ...nanoBanana, sizes: ["1K", "2K", "4K", "8K"], formats: ["jpeg", "png"], transparent: true },
  "nano-banana-2.1": nanoBanana,
  "nano-banana-2": nanoBanana,
  "nano-banana-2-lite": { ...nanoBanana, sizes: ["1K"], ratios: nanoRatios },
  "nano-banana-pro": { ...nanoBanana, ratios: nanoRatios, formats: ["jpeg", "png"] },
  "seedream-5.5": { ...seedream, transparent: true },
  "seedream-5.0-pro": seedream,
  "seedream-5.0-flash": seedream,
  "muse-image-2": { ...seedream, maxImages: 10, formats: ["png", "jpeg"] },
  // 模型页还列出 1.5k，但价目里没有这一档，不提供。
  "grok-imagine-image-2.0": { frame: "ratio", sizes: ["1K", "2K"], ratios: ["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2", "19.5:9", "9:19.5", "20:9", "9:20", "21:9", "5:2"], maxImages: 3, maxTotalMb: 70, qualities: ["auto", "low", "medium"] },
};

const kinds: Record<MediaKind, { label: string; tag: string; maxBytes: number; limit: string; mimeTypes: string[]; formats: string }> = {
  image: { label: "图片", tag: "Image", maxBytes: 20 * 1024 * 1024, limit: "20 MB", mimeTypes: ["image/png", "image/jpeg"], formats: "PNG、JPG、WebP" },
  video: { label: "视频", tag: "Video", maxBytes: 100 * 1024 * 1024, limit: "100 MB", mimeTypes: ["video/mp4", "video/quicktime"], formats: "MP4、MOV" },
  audio: { label: "音频", tag: "Audio", maxBytes: 15_000_000, limit: "15 MB", mimeTypes: ["audio/mpeg", "audio/wav"], formats: "MP3、WAV" },
};
const mimeAliases: Record<string, string> = { "image/jpg": "image/jpeg", "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav" };

const errorHints: Record<string, string> = {
  API_KEY_REQUIRED: "没有发送 API Key",
  INVALID_API_KEY: "API Key 无效",
  API_KEY_DISABLED: "API Key 已停用",
  API_KEY_EXPIRED: "API Key 已过期",
  API_KEY_READ_ONLY: "这个 API Key 只能查余额，不能生成，请换一个标准权限的",
  API_KEY_QUOTA_EXHAUSTED: "这个 API Key 的额度用完了",
  INSUFFICIENT_BALANCE: "余额不足，请先充值",
  ACCESS_DENIED: "没有权限，请检查 API Key 的 IP 白名单",
  rate_limit_exceeded: "请求太频繁，请稍后再试",
  invalid_input: "参考素材的格式、大小或时长不符合要求",
};
const statusHints: Record<number, string> = {
  401: "API Key 无效",
  402: "余额不够预扣这条视频的费用，请充值或缩短时长",
  404: "模型、任务或接口不存在",
  413: "请求超过 100 MB，请减少或压缩参考素材",
  429: "请求太频繁或额度用完，请稍后再试",
};

function failed(message: string) {
  return Object.assign(new Error(`ArgoLink：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function asObject(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function plain(message: string) {
  return message.replace(/^ArgoLink：/, "");
}

function cfg(context: ProviderContext) {
  const apiKey = String(context.config.apiKey ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!apiKey) throw new Error("ArgoLink：请先在供应商设置中填写 API Key");
  const baseUrl = (String(context.config.baseUrl ?? "").trim() || "https://argolink.io").replace(/\/+$/, "").replace(/\/v1$/i, "");
  if (!/^https:\/\/[^/]/i.test(baseUrl)) throw new Error("ArgoLink：API 地址须以 https:// 开头");
  return { apiKey, baseUrl };
}

/** 单次请求，从不自动重试；收到明确的 HTTP 错误时错误带 status，连接中断时没有。 */
async function call(context: ProviderContext, path: string, init: { method?: string; body?: Input; idempotent?: boolean; timeoutMs?: number } = {}): Promise<Input> {
  const { apiKey, baseUrl } = cfg(context);
  let response: Response;
  let text: string;
  try {
    response = await context.tool.fetch(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        // 网络层若重发同一请求，ArgoLink 按此键返回原结果，不会重复生成；不支持的模型会忽略。
        ...(init.idempotent ? { "Idempotency-Key": `toonflow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}` } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      // 不跟随跳转，避免把密钥带到别的地址。
      redirect: "manual",
      // 提交与同步生图不设本地超时：文档要求至少等 600 秒，中途放弃仍可能扣费。
      ...(init.timeoutMs ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
    });
    text = await response.text();
  } catch (error) {
    context.signal?.throwIfAborted();
    throw new Error(`ArgoLink：连接中断或超时：${context.tool.errorMessage(error) || "网络错误"}`);
  }
  let body: Input = {};
  try { body = asObject(JSON.parse(text)); } catch { /* 网络边缘的错误页不是 JSON，下面按状态码说明。 */ }
  if (!response.ok) {
    // 密钥、余额、限流错误是 { code, message }，其余是 { error: { code, message } }。
    const info = body.error ? asObject(body.error) : body;
    const code = String(info.code ?? "");
    const detail = [errorHints[code] ?? statusHints[response.status], context.tool.errorMessage(info.message ?? body.error)].filter(Boolean).join("：") || "请求失败";
    const requestId = response.headers.get("x-client-request-id");
    const ids = [`HTTP ${response.status}`, code, requestId ? `请求 ID：${requestId}` : ""].filter(Boolean).join("，");
    throw Object.assign(new Error(`ArgoLink：${detail}（${ids}）`), { status: response.status });
  }
  return body;
}

/** 提交会扣费的请求；结果不明时提醒先核对，明确拒绝时原样抛出。 */
async function submit(context: ProviderContext, path: string, body: Input): Promise<Input> {
  try { return await call(context, path, { method: "POST", body, idempotent: true }); }
  catch (error) {
    context.signal?.throwIfAborted();
    const { status, message } = error as { status?: number; message: string };
    if (status !== undefined && status < 500 && status !== 408) throw error;
    throw Object.assign(new Error(`${message}。没有自动重试；远端可能已受理并扣费，请先在 ArgoLink 控制台的生成记录核对，再决定是否重新生成`), status ? { status } : {});
  }
}

function extraInput(other: Input): Input {
  const raw = other.extraInput;
  if (typeof raw !== "string" || !raw.trim()) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { /* 下面统一说明。 */ }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("ArgoLink：额外参数须为 JSON 对象，例如 {\"seed\": 42}");
  // 模型由节点选择，不允许覆盖。
  const { model: _model, ...extra } = parsed as Input;
  return extra;
}

function option(other: Input, field: string): string {
  return typeof other[field] === "string" ? other[field].trim() : "";
}

function decode(input: MediaInput, name: string): Reference {
  if (input.type === "binary") return { data: input.data, mimeType: mimeOf(input.mimeType) };
  const value = input.type === "base64" ? input.data : input.url;
  if (/^https:\/\//i.test(value)) return { url: value };
  const prefix = /^data:([^;,]+)[^,]*;base64,/i.exec(value);
  if (input.type === "url" && !prefix) throw new Error(`ArgoLink：${name}须为公网 https 链接或本地文件`);
  return { data: new Uint8Array(Buffer.from(prefix ? value.slice(prefix[0].length) : value, "base64")), mimeType: mimeOf(prefix?.[1] ?? input.mimeType) };
}

function mimeOf(value: string | undefined) {
  const mimeType = (value ?? "").split(";")[0]!.trim().toLowerCase();
  return mimeAliases[mimeType] ?? mimeType;
}

/** 本地检查一个视频用素材；公网 https 链接原样使用，WebP 等图片转成 PNG，因为视频接口只收 JPG 和 PNG。 */
async function readReference(context: ProviderContext, input: MediaInput, kind: MediaKind, name: string): Promise<Reference> {
  const { mimeTypes, formats, maxBytes, limit } = kinds[kind];
  let reference = decode(input, name);
  if ("url" in reference) return reference;
  if (!reference.data.byteLength) throw new Error(`ArgoLink：${name}是空文件`);
  if (kind === "image" && reference.mimeType === "image/webp") {
    const source = { type: "binary" as const, ...reference };
    const { width } = await context.tool.media.inspectImage(source);
    reference = decode(await context.tool.media.resizeImage(source, { width, format: "png" }), name) as { data: Uint8Array; mimeType: string };
  }
  if (!mimeTypes.includes(reference.mimeType)) throw new Error(`ArgoLink：${name}的格式（${reference.mimeType || "未知"}）不支持，只能用 ${formats}`);
  if (reference.data.byteLength > maxBytes) throw new Error(`ArgoLink：${name}有 ${(reference.data.byteLength / 1024 / 1024).toFixed(1)} MB，不能超过 ${limit}`);
  return reference;
}

function dataUrl(reference: Reference) {
  return "url" in reference ? reference.url : `data:${reference.mimeType};base64,${Buffer.from(reference.data).toString("base64")}`;
}

/** 先向 /v1/media/uploads 要上传地址，再 PUT 文件；返回的 media_url 7 天内可读。 */
async function upload(context: ProviderContext, model: string, reference: Reference, kind: MediaKind): Promise<string> {
  if ("url" in reference) return reference.url;
  const { data, mimeType } = reference;
  const ticket = await call(context, "/v1/media/uploads", {
    method: "POST",
    body: { model, type: kind, content_type: mimeType, size_bytes: data.byteLength },
    timeoutMs: 60_000,
  });
  const { upload_url: uploadUrl, media_url: mediaUrl } = ticket;
  if (![uploadUrl, mediaUrl].every(url => typeof url === "string" && /^https:\/\//i.test(url))) throw new Error("ArgoLink：没有返回上传地址");
  let response: Response;
  try {
    // 上传地址自带授权，不能把 API Key 发给它。
    response = await context.tool.fetch(uploadUrl as string, {
      method: "PUT",
      headers: { "Content-Type": mimeType },
      body: new Blob([new Uint8Array(data)], { type: mimeType }),
      redirect: "manual",
      // 按至少约 50 KB/s 放宽，不超过上传地址的 15 分钟有效期。
      signal: AbortSignal.timeout(Math.min(60_000 + Math.ceil(data.byteLength / 50), 15 * 60_000)),
    });
  } catch (error) {
    context.signal?.throwIfAborted();
    throw new Error(`ArgoLink：连接中断或超时：${context.tool.errorMessage(error) || "网络错误"}`);
  }
  if (!response.ok) throw Object.assign(new Error(`ArgoLink：文件服务拒绝了上传（HTTP ${response.status}）`), { status: response.status });
  return mediaUrl as string;
}

/**
 * 把 {{ref N}} 换成 @Image 1、@Video 1、@Audio 1：每类素材各自从 1 编号，顺序与 reference_images / videos / audios 数组一致。
 * 画布可交错连接各类素材，须由宿主传入 referenceOrder；缺省时按图片、视频、音频的顺序计数。
 */
function videoPrompt(request: ReferencedVideoRequest, usesFrames: boolean): string {
  const order = request.referenceOrder ?? (["image", "video", "audio"] as const)
    .flatMap(type => (request[`${type}s`] ?? []).map((_item, index) => ({ type, index })));
  return String(request.prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, (marker: string, value: string, offset: number, source: string) => {
    const reference = order[Number(value) - 1];
    if (!reference) throw new Error(`ArgoLink：引用标记 ${marker} 没有对应素材，请重新选择引用`);
    if (reference.type === "text") return `参考 ${value}`;
    if (reference.type === "lastFrame") return "尾帧画面";
    if (reference.type === "firstFrame" || usesFrames) return "首帧画面";
    if (!("index" in reference)) return marker;
    const { tag } = kinds[reference.type];
    // Grok 从 0 编号；Gemini Omni 与动作控制的页面没有 @ 写法，用普通文字。
    if (request.model === "grok-imagine-video-1.5") return `<${tag.toUpperCase()}_${reference.index}>`;
    const at = ["gemini-omni-1.2-flash", "kling-3.0-motion-control"].includes(request.model) ? "" : "@";
    // 后面紧跟字母数字时加空格，避免 @Image 1 与“2 个人”连成 @Image 12。
    return `${at}${tag} ${reference.index + 1}${/^\w/.test(source.slice(offset + marker.length)) ? " " : ""}`;
  }).trim();
}

/** 选出 aspect_ratio；返回 undefined 时不发送，由 ArgoLink 决定。 */
function aspectRatio(request: VideoRequest, spec: VideoSpec, override: string, usesFrames: boolean, hasReferences: boolean): string | undefined {
  if (!spec.ratios.length) return undefined;
  // 首帧模式默认跟随首帧，避免节点上的通用比例把首帧裁掉。
  if (usesFrames) return spec.cropFrames && spec.ratios.includes(override) ? override : "adaptive";
  const ratio = override || (request.ratio === "auto" ? "" : request.ratio);
  if (!ratio) return undefined;
  const allowed = hasReferences ? [...spec.ratios, ...spec.referenceRatios ?? []] : spec.ratios;
  if (!allowed.includes(ratio)) throw new Error(`ArgoLink：${request.model} 在当前模式下不支持比例 ${ratio}，可用 ${allowed.join("、")}`);
  return ratio;
}

/** Grok 的首帧、尾帧与参考图字段不同，也没有上传接口的说明；图片可直接用 data URL。 */
function grokBody(resolution: string, firstFrame?: Reference, lastFrame?: Reference, images: Reference[] = []): Input {
  if ((lastFrame || images.length) && resolution === "1080p") throw new Error("ArgoLink：Grok 使用尾帧或参考图时最高 720p，请改分辨率");
  return {
    ...(firstFrame ? { image: { url: dataUrl(firstFrame) } } : {}),
    ...(lastFrame ? { last_frame: { url: dataUrl(lastFrame) } } : {}),
    ...(images.length ? { reference_images: images.map(item => ({ url: dataUrl(item) })) } : {}),
  };
}

function wait(context: ProviderContext, ms: number) {
  context.signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(context.signal!.reason); };
    context.signal?.addEventListener("abort", abort, { once: true });
  });
}

async function poll(context: ProviderContext, taskId: string): Promise<MediaAsset[]> {
  const deadline = Date.now() + 60 * 60_000;
  let errors = 0;
  while (true) {
    let task: Input;
    try {
      task = await call(context, `/v1/videos/${encodeURIComponent(taskId)}`, { timeoutMs: 60_000 });
      if (!["pending", "done", "failed", "expired"].includes(String(task.status))) throw new Error("ArgoLink：任务状态无法识别");
      errors = 0;
    } catch (error) {
      context.signal?.throwIfAborted();
      const { status, message } = error as { status?: number; message: string };
      // 429、5xx 与断线不代表任务失败；其余 4xx 重查也没有用。
      const permanent = status !== undefined && status < 500 && status !== 408 && status !== 429;
      if (permanent || ++errors > 8) {
        throw Object.assign(new Error(`${message}（任务 ID：${taskId}，远端可能仍在运行，请恢复任务继续查询，不要重新提交）`), { taskId, ...(status ? { status } : {}) });
      }
      await wait(context, Math.min(errors * 5_000, 30_000));
      continue;
    }
    if (task.status === "failed" || task.status === "expired") {
      const code = String(asObject(task.error).code ?? "");
      const detail = [errorHints[code], context.tool.errorMessage(task.error)].filter(Boolean).join("：") || (task.status === "expired" ? "任务已过期" : "没有说明原因");
      throw failed(`生成失败：${detail}（${[code, `任务 ID：${taskId}`].filter(Boolean).join("，")}）。ArgoLink 文档写明失败和过期的任务不扣费`);
    }
    if (task.status === "done") {
      const { url } = asObject(task.video);
      if (typeof url !== "string" || !/^https:\/\//i.test(url)) throw new Error(`ArgoLink：任务已完成，但没有返回视频链接（任务 ID：${taskId}）`);
      // 链接 7 天内不带密钥即可打开；宿主拿到后立即下载保存。
      return [{ type: "url", mediaType: "video", url }];
    }
    if (Date.now() > deadline) {
      // 不标记 MEDIA_TASK_FAILED：任务仍可恢复查询。
      throw Object.assign(new Error(`ArgoLink：任务 ${taskId} 等待超过 60 分钟，远端可能仍在运行，请恢复任务继续查询，不要重新提交`), { taskId });
    }
    // 文档要求每 10–15 秒查询一次。
    await wait(context, 10_000);
  }
}

export default {
  id: "argolink",
  label: "ArgoLink",
  icon: "https://argolink.io/app/assets/site-mark.png",
  version: "1.0.0",
  apiUrl: "https://argolink.io",
  readme: `## ArgoLink

使用 [ArgoLink](https://argolink.io) 的图片与视频模型。它是第三方中转服务，价格、可用性与数据处理以它的网站为准。

- **获取 API Key**：登录 ArgoLink 控制台，在 **API Keys** 页面选 **Issue Key**，权限选标准（Standard）。只读的 Key 只能查余额。Key 只显示一次，可以顺便设美元额度上限。
- **先试一次**：第一次请先生成一张图片，再生成一条最短的低分辨率视频，到控制台核对实际扣费。
- **价格**：看 [ArgoLink 的模型页](https://argolink.io/en/models)。编辑、续拍和带参考视频的任务，多数模型会把参考视频的时长也算进费用。
- **本地文件怎么传**：视频模型的参考素材会先上传到 ArgoLink，得到一个 7 天内可读的链接再提交任务，请当作拿到链接的人都能打开；Grok 视频和图片模型则直接随请求发送。都不经过你的共享服务器。
- **素材格式**：视频模型的图片支持 PNG、JPG、WebP（自动转 PNG），每张不超过 20 MB；视频支持 MP4、MOV，每段不超过 100 MB；音频支持 MP3、WAV，每段不超过 15 MB。
- **引用素材**：在提示词里用引用标记即可，会自动换成 ArgoLink 的 @Image 1、@Video 1、@Audio 1 写法。
- **首帧和尾帧**：不能和参考素材一起用。画面比例默认跟随首帧；部分模型可在“比例”里指定固定比例，会裁切首帧。
- **编辑和续拍**：在“视频用途”里选，处理的是第 1 段参考视频。编辑沿用原视频的时长和比例；续拍的时长是新增部分的长度。
- **Kling 3.0 动作控制**：连接 1 张人物图片和 1 段动作视频，时长跟随动作视频。
- **额外参数**：填 JSON 会直接并入请求，例如 Wan 3.0 的 {"seed": 42}。
- **任务中断**：视频断线后请用“恢复任务”继续查询，不要重新提交。图片是同步返回的，断线后无法恢复，请先到控制台的生成记录查看，再决定是否重新生成。
`,
  rules,
  models: [
    // ---- 图片（19）----
    {"id":"gpt-image-2.6-sunburst","label":"GPT Image 2.6 Sunburst","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.6-flare","label":"GPT Image 2.6 Flare","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.6-sunburst-token","label":"GPT Image 2.6 Sunburst（按 Token 计费）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"","options":[{"label":"默认","value":""},{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.6-flare-token","label":"GPT Image 2.6 Flare（按 Token 计费）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"},{"label":"xhigh","value":"xhigh"},{"label":"max","value":"max"}]},{"type":"select","field":"outputFormat","title":"输出格式","value":"","options":[{"label":"默认","value":""},{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"},{"label":"webp","value":"webp"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.5-sunburst","label":"GPT Image 2.5 Sunburst","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.5-flare","label":"GPT Image 2.5 Flare","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.5-sunburst-token","label":"GPT Image 2.5 Sunburst（按 Token 计费）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2.5-flare-token","label":"GPT Image 2.5 Flare（按 Token 计费）","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gpt-image-2","label":"GPT Image 2","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"},{"label":"high","value":"high"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"nano-banana-3","label":"Nano Banana 3","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K","8K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9","1:4","4:1","1:8","8:1"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"","options":[{"label":"默认","value":""},{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"select","field":"background","title":"背景","value":"","options":[{"label":"默认","value":""},{"label":"透明（PNG）","value":"transparent"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"nano-banana-2.1","label":"Nano Banana 2.1","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9","1:4","4:1","1:8","8:1"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"nano-banana-2","label":"Nano Banana 2","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9","1:4","4:1","1:8","8:1"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"nano-banana-2-lite","label":"Nano Banana 2 Lite","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"nano-banana-pro","label":"Nano Banana Pro","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"","options":[{"label":"默认","value":""},{"label":"jpeg","value":"jpeg"},{"label":"png","value":"png"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedream-5.5","label":"Seedream 5.5","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","2:1","1:2","9:21"],"rules":[{"type":"select","field":"background","title":"背景","value":"","options":[{"label":"默认","value":""},{"label":"透明（PNG）","value":"transparent"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedream-5.0-pro","label":"Seedream 5.0 Pro","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","2:1","1:2","9:21"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedream-5.0-flash","label":"Seedream 5.0 Flash","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","2:1","1:2","9:21"],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"muse-image-2","label":"Muse Image 2","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","2:1","1:2","9:21"],"rules":[{"type":"select","field":"outputFormat","title":"输出格式","value":"","options":[{"label":"默认","value":""},{"label":"png","value":"png"},{"label":"jpeg","value":"jpeg"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"grok-imagine-image-2.0","label":"Grok Imagine Image 2.0","type":"image","mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["auto","1:1","16:9","9:16","4:3","3:4","3:2","2:3","2:1","1:2","19.5:9","9:19.5","20:9","9:20","21:9","5:2"],"rules":[{"type":"select","field":"quality","title":"画质","value":"auto","options":[{"label":"auto","value":"auto"},{"label":"low","value":"low"},{"label":"medium","value":"medium"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    // ---- 视频（22）----
    {"id":"seedance-2.6","label":"Seedance 2.6","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.6-flash","label":"Seedance 2.6 Flash","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.5","label":"Seedance 2.5","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","4k"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.5-flash","label":"Seedance 2.5 Flash","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.0","label":"Seedance 2.0","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","4k"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.0-fast","label":"Seedance 2.0 Fast","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"seedance-2.0-mini","label":"Seedance 2.0 Mini","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"muse-video-2","label":"Muse Video 2","type":"video","mode":["text","singleImage",["imageReference:20","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"happywan","label":"HappyWan","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"happywan-prime","label":"HappyWan Prime","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"wan-3","label":"Wan 3.0","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"},{"label":"续拍第 1 段参考视频","value":"extend"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"wan-3-prime","label":"Wan 3.0 Prime","type":"video","mode":["text",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"kling-4.5-preview","label":"Kling 4.5 Preview","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["1080p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"kling-4.0","label":"Kling 4.0","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"kling-4.0-flash","label":"Kling 4.0 Flash","type":"video","mode":["text","singleImage",["imageReference:10","videoReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["720p"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"kling-3.0","label":"Kling 3.0","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","4k"]}],"rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"kling-3.0-motion-control","label":"Kling 3.0 Motion Control（动作控制）","type":"video","mode":[["imageReference:1","videoReference:1"]],"audio":"optional","durationResolutionMap":[{"duration":[],"resolution":["720p","1080p"]}],"rules":[{"type":"select","field":"characterOrientation","title":"人物朝向","value":"video","options":[{"label":"跟随动作视频（3–30 秒）","value":"video"},{"label":"跟随人物图片（动作视频 3–10 秒）","value":"image"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"minimax-h3","label":"MiniMax H3","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p","2k"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"pixverse-v7","label":"PixVerse V7","type":"video","mode":["text","singleImage",["imageReference:30","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60],"resolution":["480p","720p","1080p","2k"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"3:2","value":"3:2"},{"label":"2:3","value":"2:3"},{"label":"自适应素材","value":"adaptive"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"magi-2","label":"MAGI-2","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["1080p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"21:9","value":"21:9"},{"label":"16:9","value":"16:9"},{"label":"4:3","value":"4:3"},{"label":"1:1","value":"1:1"},{"label":"3:4","value":"3:4"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"gemini-omni-1.2-flash","label":"Gemini Omni 1.2 Flash","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional",["imageReference:10","videoReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","4k"]}],"rules":[{"type":"select","field":"taskType","title":"视频用途","value":"","options":[{"label":"普通生成 / 参考","value":""},{"label":"编辑第 1 段参考视频","value":"edit"}]},{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"16:9","value":"16:9"},{"label":"9:16","value":"9:16"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
    {"id":"grok-imagine-video-1.5","label":"Grok Imagine Video 1.5","type":"video","mode":["text","singleImage","startEndRequired","endFrameOptional","startFrameOptional",["imageReference:7"]],"audio":"optional","durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p"]}],"rules":[{"type":"select","field":"aspectRatio","title":"比例（优先于通用比例）","value":"","options":[{"label":"按通用比例，首帧模式跟随首帧","value":""},{"label":"3:2","value":"3:2"},{"label":"2:3","value":"2:3"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，直接并入请求，字段见 ArgoLink 的模型页"}}]},
  ],
  async getBalance(): Promise<ProviderBalance> {
    const { available } = await call(this as ProviderContext, "/v1/account/balance", { timeoutMs: 60_000 });
    const balance = typeof available === "string" && available.trim() ? Number(available) : available;
    if (typeof balance !== "number" || !Number.isFinite(balance)) throw new Error("ArgoLink：没有返回余额");
    return { balance, unit: "USD" };
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { model } = request;
    cfg(context);
    const spec = Object.hasOwn(imageSpecs, model) ? imageSpecs[model] : undefined;
    if (!spec) throw new Error(`ArgoLink：不支持图片模型 ${model}`);
    if (request.mask) throw new Error("ArgoLink：暂不支持蒙版，请把标注图作为参考图");
    const other = request.other ?? {};
    const extra = extraInput(other);
    const size = String(request.size || spec.sizes[0]).toUpperCase();
    if (!spec.sizes.includes(size)) throw new Error(`ArgoLink：${model} 不支持分辨率 ${request.size}，可用 ${spec.sizes.join("、")}`);
    const ratio = request.ratio || (spec.ratios.includes("16:9") ? "16:9" : spec.ratios[0]!);
    if (!spec.ratios.includes(ratio)) throw new Error(`ArgoLink：${model} 不支持比例 ${ratio}，可用 ${spec.ratios.join("、")}`);
    if (model === "nano-banana-2.1" && size !== "1K" && ["1:4", "4:1", "1:8", "8:1"].includes(ratio)) throw new Error(`ArgoLink：Nano Banana 2.1 的 ${ratio} 只能用 1K`);
    const quality = option(other, "quality") || request.quality;
    if (quality && !spec.qualities?.includes(quality)) throw new Error(`ArgoLink：${model} 不支持画质 ${quality}`);
    const outputFormat = option(other, "outputFormat") || request.outputFormat;
    if (outputFormat && !spec.formats?.includes(outputFormat)) throw new Error(`ArgoLink：${model} 不支持输出格式 ${outputFormat}`);
    const transparent = option(other, "background") === "transparent";
    if (transparent && !spec.transparent) throw new Error(`ArgoLink：${model} 不支持透明背景`);
    if (transparent && outputFormat === "jpeg") throw new Error("ArgoLink：透明背景只能输出 PNG");
    if (size === "8K" && (transparent || outputFormat === "png")) throw new Error("ArgoLink：8K 不支持 PNG 或透明背景，请选 4K 以下");

    const inputs = request.images ?? [];
    if (inputs.length > spec.maxImages) throw new Error(`ArgoLink：${model} 最多 ${spec.maxImages} 张参考图，现在有 ${inputs.length} 张`);
    const images = inputs.map((item, index) => decode(item, `第 ${index + 1} 张参考图`));
    const empty = images.findIndex(item => "data" in item && !item.data.byteLength);
    if (empty >= 0) throw new Error(`ArgoLink：第 ${empty + 1} 张参考图是空文件`);
    const totalMb = images.reduce((sum, item) => sum + ("data" in item ? item.data.byteLength : 0), 0) / 1024 / 1024;
    if (totalMb > spec.maxTotalMb) throw new Error(`ArgoLink：参考图合计 ${totalMb.toFixed(1)} MB，不能超过 ${spec.maxTotalMb} MB`);

    // 图片接口按顺序识别参考图，没有专用标记；空格避免“图1”与“2 个人”连成“图12”。
    const prompt = String(request.prompt ?? "").replace(/\{\{ref (\d+)\}\}(?=(\w)?)/g, (_marker: string, value: string, next?: string) => `图${value}${next ? " " : ""}`).trim();
    if (!prompt) throw new Error("ArgoLink：请填写提示词");
    const body = await submit(context, images.length ? "/v1/images/edits" : "/v1/images/generations", {
      model,
      // 文档要求 GPT Image 把比例写进提示词，像素写进 size。
      prompt: spec.frame === "pixels" ? `${prompt}\n\n画面比例 ${ratio}` : prompt,
      ...(images.length ? { images: images.map(item => ({ image_url: dataUrl(item) })) } : {}),
      ...(spec.frame === "pixels" ? { size: pixelSizes[size]![ratio] } : { aspect_ratio: ratio, resolution: size.toLowerCase() }),
      ...(quality ? { quality } : {}),
      ...(outputFormat ? { output_format: outputFormat } : {}),
      ...(transparent ? { background: "transparent" } : {}),
      n: 1,
      // 链接保留 7 天；4K 图的 base64 有几十 MB。
      response_format: "url",
      ...extra,
    });
    const assets = (Array.isArray(body.data) ? body.data : []).map(asObject).flatMap((item): MediaAsset[] => {
      if (typeof item.url === "string" && /^https:\/\//i.test(item.url)) return [{ type: "url", mediaType: "image", url: item.url }];
      if (typeof item.b64_json === "string" && item.b64_json) return [{ type: "base64", mediaType: "image", data: item.b64_json, mimeType: `image/${outputFormat || "png"}` }];
      return [];
    });
    if (!assets.length) throw new Error("ArgoLink：请求成功，但没有返回图片；可能已扣费，请在 ArgoLink 控制台的生成记录查看");
    return assets;
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { model, duration } = request;
    cfg(context);
    const spec = Object.hasOwn(videoSpecs, model) ? videoSpecs[model] : undefined;
    if (!spec) throw new Error(`ArgoLink：不支持视频模型 ${model}`);
    const other = request.other ?? {};
    const extra = extraInput(other);
    const isGrok = model === "grok-imagine-video-1.5";
    const isMotion = model === "kling-3.0-motion-control";
    const taskType = option(other, "taskType");
    if (taskType && !spec.tasks?.some(item => item === taskType)) throw new Error(`ArgoLink：${model} 不支持${taskType === "extend" ? "续拍" : "编辑"}视频`);

    let { firstFrame, lastFrame, images = [] } = request;
    const { videos = [], audios = [] } = request;
    // 只连一张图并选“单图参考”时作为首帧，与其他供应商一致。
    const singleFirst = request.mode === "singleImage" && !!spec.frames && !firstFrame && !lastFrame && images.length === 1 && !videos.length && !audios.length;
    if (singleFirst) { firstFrame = images[0]; images = []; }
    const usesFrames = !!(firstFrame || lastFrame);
    const total = images.length + videos.length + audios.length;
    if (usesFrames) {
      if (total) throw new Error("ArgoLink：首帧、尾帧不能和参考素材一起用");
      if (!spec.frames) throw new Error(`ArgoLink：${model} 不支持首帧或尾帧，请改用混合参考`);
      if (lastFrame && spec.frames < 2) throw new Error(`ArgoLink：${model} 不支持尾帧`);
      if (!firstFrame && !isGrok) throw new Error("ArgoLink：使用尾帧时必须同时提供首帧");
    }
    if (total) {
      const [maxImages, maxVideos, maxAudios, maxTotal] = spec.references ?? [0, 0, 0, 0];
      if (!maxTotal) throw new Error(`ArgoLink：${model} 不支持参考素材，只能用文字或首尾帧`);
      for (const [items, kind, max] of [[images, "image", maxImages], [videos, "video", maxVideos], [audios, "audio", maxAudios]] as const) {
        if (items.length > max) throw new Error(`ArgoLink：${model} ${max ? `最多 ${max} 个` : "不支持"}参考${kinds[kind].label}`);
      }
      if (total > maxTotal) throw new Error(`ArgoLink：参考素材合计最多 ${maxTotal} 个，现在有 ${total} 个`);
      if (audios.length === total && !spec.audioAlone) throw new Error("ArgoLink：不能只用参考音频，请再加一张图片或一段视频");
    }
    if (taskType && !videos.length) throw new Error(`ArgoLink：${taskType === "extend" ? "续拍" : "编辑"}视频需要连接参考视频，第 1 段是要处理的视频`);
    if (isMotion && (images.length !== 1 || videos.length !== 1)) throw new Error("ArgoLink：动作控制需要 1 张人物图片和 1 段动作视频");
    // 编辑沿用原视频的时长和比例，续拍沿用比例。
    const sendsDuration = !!spec.seconds && taskType !== "edit";
    if (sendsDuration && duration !== undefined && (!Number.isInteger(duration) || duration < spec.seconds![0] || duration > spec.seconds![1])) {
      throw new Error(`ArgoLink：${model} 的时长须为 ${spec.seconds!.join("–")} 秒的整数`);
    }
    const resolution = String(request.resolution || (spec.resolutions.includes("720p") ? "720p" : spec.resolutions[0])).toLowerCase();
    if (!spec.resolutions.includes(resolution)) throw new Error(`ArgoLink：${model} 不支持分辨率 ${request.resolution}，可用 ${spec.resolutions.join("、")}`);
    if (model === "happywan-prime" && taskType && resolution === "4k") throw new Error("ArgoLink：HappyWan Prime 编辑和续拍最高 1080p");
    const ratio = taskType || (isGrok && firstFrame) ? undefined : aspectRatio(request, spec, option(other, "aspectRatio"), usesFrames && !isGrok, total > 0);
    if (spec.alwaysAudio && request.generateAudio === false) throw new Error(`ArgoLink：${model} 总会生成声音，不能关闭`);
    const prompt = videoPrompt(request, singleFirst);
    if (!prompt && !isMotion) throw new Error("ArgoLink：请填写提示词");
    const length = [...prompt].length;
    if (spec.maxPrompt && length > spec.maxPrompt) throw new Error(`ArgoLink：提示词有 ${length} 个字符，${model} 不能超过 ${spec.maxPrompt} 个`);

    // 先在本地查完全部素材，再逐个上传；任何一步失败都不会提交任务。
    const read = async (items: MediaInput[], kind: MediaKind) => {
      const result: Reference[] = [];
      for (const [index, item] of items.entries()) result.push(await readReference(context, item, kind, `第 ${index + 1} 个参考${kinds[kind].label}`));
      return result;
    };
    const first = firstFrame && await readReference(context, firstFrame, "image", "首帧");
    const last = lastFrame && await readReference(context, lastFrame, "image", "尾帧");
    const references = { image: await read(images, "image"), video: await read(videos, "video"), audio: await read(audios, "audio") };
    const media: Input = isGrok ? grokBody(resolution, first, last, references.image) : {};
    if (!isGrok) {
      const send = async (reference: Reference, kind: MediaKind, name: string) => {
        try { return { url: await upload(context, model, reference, kind) }; }
        catch (error) {
          context.signal?.throwIfAborted();
          const { status, message } = error as { status?: number; message: string };
          throw Object.assign(new Error(`ArgoLink：${name}上传失败，任务没有提交：${plain(message)}`), status ? { status } : {});
        }
      };
      if (first) media.start_image = await send(first, "image", "首帧");
      if (last) media.end_image = await send(last, "image", "尾帧");
      for (const kind of ["image", "video", "audio"] as const) {
        const list: { url: string }[] = [];
        for (const [index, reference] of references[kind].entries()) list.push(await send(reference, kind, `第 ${index + 1} 个参考${kinds[kind].label}`));
        if (list.length) media[`reference_${kind}s`] = list;
      }
    }

    const { request_id: taskId } = await submit(context, "/v1/videos", {
      model,
      ...(prompt ? { prompt } : {}),
      ...media,
      ...(taskType ? { omni_reference_task_type: taskType } : {}),
      ...(sendsDuration && duration !== undefined ? { duration } : {}),
      resolution,
      ...(ratio ? { aspect_ratio: ratio } : {}),
      ...(typeof request.generateAudio === "boolean" && !spec.alwaysAudio ? { generate_audio: request.generateAudio } : {}),
      ...(isMotion ? { character_orientation: option(other, "characterOrientation") || "video" } : {}),
      ...extra,
    });
    if (typeof taskId !== "string" || !taskId) throw new Error("ArgoLink：没有返回任务 ID。没有自动重试；任务可能已受理并扣费，请先在 ArgoLink 控制台的生成记录核对，再决定是否重新生成");
    await context.saveTaskData?.({ kind: "argolink", taskId });
    return poll(context, taskId);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    if (data.kind !== "argolink" || typeof data.taskId !== "string" || !data.taskId) throw failed("任务恢复数据无效");
    return poll(this as ProviderContext, data.taskId);
  },
} satisfies ProviderDefinition<typeof rules>;
