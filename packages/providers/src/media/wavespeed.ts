// WaveSpeedAI 作为 Toonflow 媒体模型供应商：每个模型是独立的 REST 端点（POST /api/v3/<model-id>），
// 提交后按 predictions/<id>/result 轮询；参考素材先上传到 WaveSpeed 媒体服务换取 URL。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "https://wavespeed.ai/accesskey" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://api.wavespeed.ai",
    props: { placeholder: "https://api.wavespeed.ai" },
  },
] as const;

type Input = Record<string, unknown>;
type MediaKind = "image" | "video" | "audio";
type Up = (input: MediaInput, mediaType: MediaKind) => Promise<string>;
type Task = { endpoint: string; input: Input };

const mimeExt: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a",
};

function failed(message: string): Error {
  return Object.assign(new Error(`WaveSpeed：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function cfg(context: ProviderContext) {
  const apiKey = String(context.config.apiKey ?? "").trim();
  if (!apiKey) throw new Error("WaveSpeed：请先在供应商设置中填写 API Key");
  const baseUrl = (String(context.config.baseUrl ?? "").trim() || "https://api.wavespeed.ai").replace(/\/+$/, "");
  return { apiKey, baseUrl };
}

const statusHints: Record<number, string> = {
  401: "API Key 无效", 402: "余额不足，请到 wavespeed.ai 充值", 403: "无权使用该模型", 429: "请求过于频繁，请稍后重试",
};

/** WaveSpeed 返回 { code, message, data }；HTTP 状态与正文 code 都要检查。 */
async function call<T = unknown>(context: ProviderContext, path: string, init: RequestInit = {}): Promise<T> {
  const { apiKey, baseUrl } = cfg(context);
  const response = await context.tool.fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, ...(init.body instanceof Blob ? {} : { "Content-Type": "application/json" }), ...init.headers },
  });
  const text = await response.text();
  let body: { code?: number; message?: string; data?: unknown } | undefined;
  try { body = JSON.parse(text); } catch { /* 非 JSON 正文 */ }
  const code = Number(body?.code ?? response.status);
  if (!response.ok || code !== 200) {
    const detail = [statusHints[code] ?? statusHints[response.status], body?.message].filter(Boolean).join("：") || text.slice(0, 300) || `HTTP ${response.status}`;
    throw Object.assign(new Error(`WaveSpeed：${detail}（${code}）`), { status: response.status, wsCode: code });
  }
  return body?.data as T;
}

function bytesOf(input: MediaInput) {
  if (input.type === "binary") return { data: input.data, mimeType: input.mimeType };
  const value = input.type === "base64" ? input.data : input.url;
  const dataUrl = /^data:([^;,]+)[^,]*,/.exec(value);
  const raw = dataUrl ? value.slice(dataUrl[0].length) : value;
  return { data: new Uint8Array(Buffer.from(raw.replace(/\s/g, ""), "base64")), mimeType: dataUrl?.[1] || input.mimeType || "application/octet-stream" };
}

/** 上传参考素材换取 URL；已是 HTTP 地址的直接透传。 */
async function upload(context: ProviderContext, input: MediaInput): Promise<string> {
  if (input.type === "url" && /^https?:\/\//i.test(input.url)) return input.url;
  const { data, mimeType } = bytesOf(input);
  const ext = mimeExt[mimeType.toLowerCase()] ?? mimeType.split("/")[1] ?? "bin";
  const fileName = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const boundary = `----toonflow${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const body = new Blob([
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    new Uint8Array(data),
    `\r\n--${boundary}--\r\n`,
  ]);
  const result = await call<{ download_url?: string }>(context, "/api/v3/media/upload/binary", {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
  });
  if (!result?.download_url) throw new Error("WaveSpeed：素材上传未返回地址");
  return result.download_url;
}

function extraInput(other?: Record<string, unknown>): Input {
  const raw = String(other?.extraInput ?? "").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* 下方统一报错 */ }
  throw new Error("WaveSpeed：额外参数须为 JSON 对象");
}

const kindLabel: Record<MediaKind, string> = { image: "图片", video: "视频", audio: "音频" };

async function uploadAll(up: Up, items: MediaInput[] | undefined, mediaType: MediaKind, max: number) {
  const list = items ?? [];
  if (list.length > max) throw new Error(`WaveSpeed：该模型最多支持 ${max} 个${kindLabel[mediaType]}参考`);
  const urls: string[] = [];
  for (const item of list) urls.push(await up(item, mediaType));
  return urls;
}

/** 参考标记写法因模型而异；{{ref N}} 按图片、视频、音频的顺序对应第 N 个参考。 */
type RefStyle = "spaced" | "compact" | "plain" | "character" | "text";
function cleanPrompt(prompt: unknown, style: RefStyle = "text", counts: [number, number, number] = [0, 0, 0]): string {
  return String(prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, (_marker, value: string) => {
    let index = Number(value);
    for (const [position, name] of (["Image", "Video", "Audio"] as const).entries()) {
      if (index > counts[position]) { index -= counts[position]; continue; }
      if (style === "spaced") return `@${name} ${index}`;
      if (style === "compact") return `@${name}${index}`;
      if (style === "plain") return `${name} ${index}`;
      if (style === "character") return `character${Number(value)}`;
      break;
    }
    return `reference ${value}`;
  }).trim();
}

/** 按比例和清晰度档位换算 width*height 像素，长宽取 16 的倍数。 */
function pixels(ratio: string | undefined, size: string | undefined, fallbackEdge: number) {
  const edge = ({ "1K": 1024, "1.5K": 1536, "2K": 2048, "3K": 3072, "4K": 4096 } as Record<string, number>)[String(size ?? "").toUpperCase()] ?? fallbackEdge;
  const [w, h] = ratio && /^\d+:\d+$/.test(ratio) ? ratio.split(":").map(Number) : [1, 1];
  const scale = edge / Math.sqrt(w * h);
  return `${Math.round((w * scale) / 16) * 16}*${Math.round((h * scale) / 16) * 16}`;
}

// ---------- 图片 ----------

type ImageSpec = {
  t2i: string;
  edit: string;
  maxRefs: number;
  /** resolution：传 1k/2k 档位；pixels：换算成 width*height 写入 size。 */
  size: "resolution" | "pixels";
  fallbackEdge?: number;
  formats?: string[];
  quality?: boolean;
  ratio?: boolean;
};

const imageSpecs: Record<string, ImageSpec> = {
  "nano-banana-pro": { t2i: "google/nano-banana-pro/text-to-image", edit: "google/nano-banana-pro/edit", maxRefs: 14, size: "resolution", formats: ["png", "jpeg"], ratio: true },
  "nano-banana-2": { t2i: "google/nano-banana-2/text-to-image", edit: "google/nano-banana-2/edit", maxRefs: 14, size: "resolution", formats: ["png", "jpeg"], ratio: true },
  "seedream-4.5": { t2i: "bytedance/seedream-v4.5", edit: "bytedance/seedream-v4.5/edit", maxRefs: 10, size: "pixels", fallbackEdge: 2048 },
  "seedream-5-lite": { t2i: "bytedance/seedream-v5.0-lite", edit: "bytedance/seedream-v5.0-lite/edit", maxRefs: 10, size: "pixels", fallbackEdge: 2048, formats: ["jpeg", "png"] },
  "seedream-5-pro": { t2i: "bytedance/seedream-v5.0-pro", edit: "bytedance/seedream-v5.0-pro/edit", maxRefs: 10, size: "resolution", formats: ["jpeg", "png"], ratio: true },
  "seedream-5-flash": { t2i: "bytedance/seedream-v5.0-flash", edit: "bytedance/seedream-v5.0-flash/edit", maxRefs: 10, size: "resolution", formats: ["jpeg", "png"], ratio: true },
  "seedream-5.5": { t2i: "bytedance/seedream-v5.5", edit: "bytedance/seedream-v5.5/edit", maxRefs: 10, size: "resolution", formats: ["jpeg", "png"], ratio: true },
  "gpt-image-2": { t2i: "openai/gpt-image-2/text-to-image", edit: "openai/gpt-image-2/edit", maxRefs: 16, size: "resolution", formats: ["png", "jpeg", "webp"], quality: true, ratio: true },
  "qwen-image-2.0": { t2i: "wavespeed-ai/qwen-image-2.0/text-to-image", edit: "wavespeed-ai/qwen-image-2.0/edit", maxRefs: 3, size: "pixels", fallbackEdge: 1024 },
};

function pick(value: unknown, allowed: string[], fallback: string): string {
  const text = String(value ?? "").trim().toLowerCase();
  return allowed.includes(text) ? text : fallback;
}

async function buildImage(model: string, request: ImageRequest, up: Up): Promise<Task> {
  if (model === "seedvr2-image") {
    const [image] = await uploadAll(up, request.images, "image", 1);
    if (!image) throw new Error("WaveSpeed：SeedVR2 图片放大需要一张参考图");
    return {
      endpoint: "wavespeed-ai/seedvr2/image",
      input: {
        image,
        target_resolution: pick(request.other?.targetResolution, ["2k", "4k", "8k"], "4k"),
        output_format: pick(request.other?.outputFormat, ["jpeg", "png", "webp"], "jpeg"),
      },
    };
  }
  if (model === "custom-image") {
    const endpoint = String(request.other?.wsModel ?? "").trim();
    const images = await uploadAll(up, request.images, "image", 16);
    return {
      endpoint,
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(images.length ? { images } : {}),
        ...(request.ratio && request.ratio !== "auto" ? { aspect_ratio: request.ratio } : {}),
        ...(request.size ? { resolution: request.size.toLowerCase() } : {}),
      },
    };
  }
  const spec = imageSpecs[model];
  if (!spec) throw new Error(`WaveSpeed：不支持的图片模型 ${model}`);
  const images = await uploadAll(up, request.images, "image", spec.maxRefs);
  const ratio = request.ratio && request.ratio !== "auto" ? request.ratio : undefined;
  const format = String(request.outputFormat ?? "").toLowerCase().replace("jpg", "jpeg");
  const input: Input = { prompt: cleanPrompt(request.prompt), ...(images.length ? { images } : {}) };
  if (spec.size === "pixels") input.size = pixels(ratio, request.size, spec.fallbackEdge ?? 2048);
  else if (request.size) input.resolution = request.size.toLowerCase();
  if (spec.ratio && ratio) input.aspect_ratio = ratio;
  if (spec.quality && request.quality) input.quality = request.quality;
  if (spec.formats?.includes(format)) input.output_format = format;
  return { endpoint: images.length ? spec.edit : spec.t2i, input };
}

// ---------- 视频 ----------

/** SeedVR2 每秒素材约需 10–30 秒处理，10 分钟的视频可能跑数小时，轮询上限放宽到 6 小时。 */
const seedvr2VideoEndpoint = "wavespeed-ai/seedvr2/video";
const longTaskMinutes = 360;

type VideoKind = "t2v" | "i2v" | "se" | "r2v";
type VideoSpec = {
  t2v?: string;
  i2v?: string;
  /** 首尾帧专用端点；缺省时尾帧随 i2v 的 last_image 传入。 */
  se?: string;
  r2v?: string;
  /** i2v 端点不接受 last_image 且没有 se 端点。 */
  noLast?: boolean;
  /** 参考素材字段名与数量上限，顺序为图片、视频、音频。 */
  refKeys?: [string, string, string];
  refMax?: [number, number, number];
  refStyle?: RefStyle;
  audioKey?: "generate_audio" | "sound";
  /** 各端点不接受的字段，构建后删除。 */
  omit?: Partial<Record<VideoKind, string[]>>;
  /** 字段形态特殊的模型在此改写。 */
  transform?: (kind: VideoKind, input: Input, request: VideoRequest) => Input;
};

const seedanceRefs: Pick<VideoSpec, "refKeys" | "refStyle" | "audioKey"> = { refKeys: ["reference_images", "reference_videos", "reference_audios"], refStyle: "spaced", audioKey: "generate_audio" };
function seedance(version: string, refMax: [number, number, number], omitI2vRatio = false): VideoSpec {
  return {
    t2v: `bytedance/${version}/text-to-video`, i2v: `bytedance/${version}/image-to-video`, r2v: `bytedance/${version}/reference-to-video`,
    ...seedanceRefs, refMax, omit: omitI2vRatio ? { i2v: ["aspect_ratio"] } : undefined,
  };
}

function veo(version: string, r2vRatio: boolean): VideoSpec {
  return {
    t2v: `google/${version}/text-to-video`, i2v: `google/${version}/image-to-video`, r2v: `google/${version}/reference-to-video`,
    refKeys: ["images", "", ""], refMax: [3, 0, 0], audioKey: "generate_audio",
    // 参考图模式固定 8 秒。
    omit: { r2v: ["duration", ...(r2vRatio ? [] : ["aspect_ratio"])] },
  };
}

function kling(tier: string, versionPath: string): VideoSpec {
  return {
    t2v: `kwaivgi/${versionPath}-${tier}/text-to-video`, i2v: `kwaivgi/${versionPath}-${tier}/image-to-video`,
    audioKey: "sound", omit: { t2v: ["resolution"], i2v: ["resolution", "aspect_ratio"] },
  };
}

/** Wan 2.6 文生 / 参考生用 size（width*height），图生用 resolution。 */
function wan26Size(input: Input): Input {
  const { resolution, aspect_ratio: ratio, ...rest } = input;
  const vertical = ratio === "9:16" || ratio === "3:4";
  const sizes = resolution === "1080p" ? ["1920*1080", "1080*1920"] : ["1280*720", "720*1280"];
  return { ...rest, size: vertical ? sizes[1] : sizes[0] };
}

const videoSpecs: Record<string, VideoSpec> = {
  "magi-2": {
    t2v: "sand-ai/magi-2/text-to-video", i2v: "sand-ai/magi-2/image-to-video", r2v: "sand-ai/magi-2/reference-to-video",
    refKeys: ["images", "videos", "audios"], refMax: [10, 5, 5], refStyle: "plain", audioKey: "generate_audio",
    // MAGI-2 固定 1080p，没有 resolution 字段。
    omit: { t2v: ["resolution"], i2v: ["resolution"], r2v: ["resolution"] },
  },
  "seedance-2.0": seedance("seedance-2.0", [9, 3, 3]),
  "seedance-2.0-fast": seedance("seedance-2.0-fast", [9, 3, 3]),
  "seedance-2.0-mini": seedance("seedance-2.0-mini", [9, 3, 3]),
  "seedance-2.5": seedance("seedance-2.5", [30, 10, 10], true),
  "seedance-2.5-flash": seedance("seedance-2.5-flash", [10, 5, 5], true),
  "kling-4.0": {
    t2v: "kwaivgi/kling-v4.0/text-to-video", i2v: "kwaivgi/kling-v4.0/image-to-video", r2v: "kwaivgi/kling-v4.0/reference-to-video",
    refKeys: ["images", "videos", "audios"], refMax: [10, 5, 3], refStyle: "compact",
  },
  "kling-3.0-pro": kling("pro", "kling-v3.0"),
  "kling-3.0-std": kling("std", "kling-v3.0"),
  "kling-2.6-pro": kling("pro", "kling-v2.6"),
  "veo-3.1": veo("veo3.1", false),
  "veo-3.1-fast": veo("veo3.1-fast", true),
  "veo-3.1-lite": {
    t2v: "google/veo3.1-lite/text-to-video", i2v: "google/veo3.1-lite/image-to-video", se: "google/veo3.1-lite/start-end-to-video",
    omit: { se: ["duration"] },
  },
  "hailuo-2.3-pro": {
    // Hailuo 2.3 Pro 固定 1080p / 5 秒。
    t2v: "minimax/hailuo-2.3/t2v-pro", i2v: "minimax/hailuo-2.3/i2v-pro", noLast: true,
    omit: { t2v: ["duration", "resolution", "aspect_ratio"], i2v: ["duration", "resolution", "aspect_ratio"] },
  },
  "wan-3.0": {
    t2v: "alibaba/wan-3.0/text-to-video", i2v: "alibaba/wan-3.0/image-to-video", r2v: "alibaba/wan-3.0/reference-to-video",
    refKeys: ["reference_images", "reference_videos", "reference_audios"], refMax: [10, 5, 5], refStyle: "plain", audioKey: "generate_audio",
  },
  "wan-2.6": {
    t2v: "alibaba/wan-2.6/text-to-video", i2v: "alibaba/wan-2.6/image-to-video", r2v: "alibaba/wan-2.6/reference-to-video", noLast: true,
    refKeys: ["reference_files", "reference_files", ""], refMax: [3, 3, 0], refStyle: "character",
    omit: { i2v: ["aspect_ratio"] },
    transform: (kind, input) => (kind === "i2v" ? input : wan26Size(input)),
  },
  "vidu-q3": {
    t2v: "vidu/q3/text-to-video", i2v: "vidu/q3/image-to-video", se: "vidu/q3/start-end-to-video", r2v: "vidu/q3/reference-to-video",
    refKeys: ["images", "", ""], refMax: [7, 0, 0], audioKey: "generate_audio",
    omit: { i2v: ["aspect_ratio"], se: ["aspect_ratio"] },
  },
};

async function buildVideo(model: string, request: VideoRequest, up: Up): Promise<Task> {
  if (model === "seedvr2-video") {
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!video) throw new Error("WaveSpeed：SeedVR2 视频放大需要一个参考视频（最长 10 分钟）");
    return {
      endpoint: seedvr2VideoEndpoint,
      input: { video, target_resolution: pick(request.resolution, ["720p", "1080p", "2k", "4k"], "1080p") },
    };
  }
  const custom = model === "custom-video";
  const spec: VideoSpec = custom
    ? { t2v: String(request.other?.wsModel ?? "").trim(), refKeys: ["images", "videos", "audios"], refMax: [10, 5, 5], audioKey: "generate_audio" }
    : videoSpecs[model];
  if (!spec) throw new Error(`WaveSpeed：不支持的视频模型 ${model}`);
  const base: Input = {
    ...(request.ratio && request.ratio !== "auto" && request.ratio !== "adaptive" ? { aspect_ratio: request.ratio } : {}),
    ...(request.duration ? { duration: request.duration } : {}),
    ...(request.resolution ? { resolution: request.resolution } : {}),
    ...(spec.audioKey && typeof request.generateAudio === "boolean" ? { [spec.audioKey]: request.generateAudio } : {}),
  };
  const frameMode = !!(request.firstFrame || request.lastFrame)
    || (typeof request.mode === "string" && request.mode !== "text" && !!request.images?.length);
  let kind: VideoKind;
  let input: Input;
  if (frameMode) {
    const firstInput = request.firstFrame ?? request.images?.[0];
    if (!firstInput) throw new Error("WaveSpeed：该模型需要首帧图片");
    const image = await up(firstInput, "image");
    const last = request.lastFrame ? await up(request.lastFrame, "image") : undefined;
    if (last && spec.noLast) throw new Error("WaveSpeed：该模型不支持尾帧");
    kind = last && spec.se ? "se" : "i2v";
    input = { ...base, prompt: cleanPrompt(request.prompt), image, ...(last ? { last_image: last } : {}) };
  } else {
    const [imageKey, videoKey, audioKey] = spec.refKeys ?? ["", "", ""];
    const [imageMax, videoMax, audioMax] = spec.refMax ?? [0, 0, 0];
    const images = await uploadAll(up, request.images, "image", imageMax);
    const videos = await uploadAll(up, request.videos, "video", videoMax);
    const audios = await uploadAll(up, request.audios, "audio", audioMax);
    const refs: Input = {};
    for (const [key, urls] of [[imageKey, images], [videoKey, videos], [audioKey, audios]] as const) {
      if (urls.length) refs[key] = [...((refs[key] as string[]) ?? []), ...urls];
    }
    kind = Object.keys(refs).length && spec.r2v ? "r2v" : "t2v";
    if (kind === "t2v" && Object.keys(refs).length && !custom) throw new Error("WaveSpeed：该模型不支持参考素材");
    input = { ...base, prompt: cleanPrompt(request.prompt, spec.refStyle, [images.length, videos.length, audios.length]), ...refs };
  }
  const endpoint = spec[kind] ?? spec.i2v ?? spec.t2v;
  if (!endpoint) throw new Error(`WaveSpeed：该模型不支持当前生成模式`);
  for (const key of spec.omit?.[kind] ?? []) delete input[key];
  return { endpoint, input: spec.transform ? spec.transform(kind, input, request) : input };
}

// ---------- 音频 ----------

const audioEndpoints: Record<string, string> = {
  "elevenlabs-turbo-v2.5": "elevenlabs/turbo-v2.5",
  "elevenlabs-v3": "elevenlabs/eleven-v3",
  "minimax-speech-2.8-hd": "minimax/speech-2.8-hd",
};

function buildAudio(request: AudioRequest): Task {
  const endpoint = audioEndpoints[request.model];
  if (!endpoint) throw new Error(`WaveSpeed：不支持的音频模型 ${request.model}`);
  const text = String(request.text ?? request.prompt ?? "").trim();
  if (!text) throw new Error("WaveSpeed：请填写要朗读的文本");
  if (!endpoint.startsWith("minimax/")) {
    return { endpoint, input: { text, voice_id: request.voice || "EXAVITQu4vr4xnSDxMaL" } };
  }
  const format = String(request.format ?? "").toLowerCase();
  return {
    endpoint,
    input: {
      text,
      voice_id: request.voice || "Wise_Woman",
      ...(request.speed ? { speed: Math.min(Math.max(request.speed, 0.5), 2) } : {}),
      // 抽象层音量为 dB 增益，平台为线性倍率。
      ...(request.volume ? { volume: Math.min(Math.max(10 ** (request.volume / 20), 0.1), 10) } : {}),
      ...(request.pitch ? { pitch: Math.round(Math.min(Math.max(request.pitch, -12), 12)) } : {}),
      ...(request.emotion ? { emotion: request.emotion } : {}),
      ...(["mp3", "wav", "pcm", "flac"].includes(format) ? { format } : {}),
      ...(request.sampleRate ? { sample_rate: request.sampleRate } : {}),
      ...(typeof request.normalizeText === "boolean" ? { english_normalization: request.normalizeText } : {}),
    },
  };
}

// ---------- 任务 ----------

async function submit(context: ProviderContext, task: Task, other?: Record<string, unknown>): Promise<string> {
  if (!task.endpoint) throw new Error("WaveSpeed：请在模型参数中填写 WaveSpeed 模型 ID");
  const endpoint = task.endpoint.replace(/^\/+|\/+$/g, "");
  const data = await call<{ id?: string }>(context, `/api/v3/${endpoint}`, {
    method: "POST",
    body: JSON.stringify({ ...task.input, ...extraInput(other) }),
  });
  if (!data?.id) throw new Error("WaveSpeed：提交任务未返回 id");
  return data.id;
}

function wait(context: ProviderContext, ms: number) {
  context.signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(context.signal!.reason); };
    context.signal?.addEventListener("abort", abort, { once: true });
  });
}

function outputUrls(outputs: unknown): string[] {
  if (!Array.isArray(outputs)) return [];
  return outputs
    .map(item => (typeof item === "string" ? item : (item as { url?: unknown })?.url))
    .filter((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item));
}

async function poll(context: ProviderContext, id: string, mediaType: MediaKind, minutes = 90): Promise<MediaAsset[]> {
  const deadline = Date.now() + minutes * 60_000;
  let delay = 2_000;
  let transient = 0;
  while (true) {
    if (Date.now() > deadline) throw failed(`任务 ${id} 等待超时（${minutes} 分钟）`);
    let record: { status?: string; outputs?: unknown; error?: string };
    try {
      record = (await call<typeof record>(context, `/api/v3/predictions/${encodeURIComponent(id)}/result`)) ?? {};
      transient = 0;
    } catch (error) {
      context.signal?.throwIfAborted();
      const status = (error as { status?: number }).status;
      if (status === 401 || status === 404 || ++transient > 8) throw error;
      await wait(context, 10_000);
      continue;
    }
    const status = String(record.status ?? "");
    if (status === "completed") {
      const urls = outputUrls(record.outputs);
      if (!urls.length) throw failed("任务已完成但未返回结果地址");
      return urls.map(url => ({ mediaType, type: "url", url }));
    }
    if (["failed", "cancelled", "timeout", "deleted"].includes(status)) {
      throw failed(`生成失败（${status}）${record.error ? `：${record.error}` : ""}`);
    }
    await wait(context, delay);
    delay = Math.min(delay + 2_000, 10_000);
  }
}

async function runTasks(context: ProviderContext, mediaType: MediaKind, tasks: Task[], other?: Record<string, unknown>) {
  const ids: string[] = [];
  for (const task of tasks) ids.push(await submit(context, task, other));
  const minutes = tasks.some(task => task.endpoint === seedvr2VideoEndpoint) ? longTaskMinutes : undefined;
  await context.saveTaskData?.({ kind: "wavespeed", mediaType, ids, ...(minutes ? { minutes } : {}) });
  return (await Promise.all(ids.map(id => poll(context, id, mediaType, minutes)))).flat();
}

function uploader(context: ProviderContext): Up {
  return input => upload(context, input);
}

export default {
  id: "wavespeed",
  label: "WaveSpeedAI",
  icon: "https://wavespeed.ai/favicon.ico",
  version: "1.1.1",
  apiUrl: "https://wavespeed.ai",
  readme: `## WaveSpeedAI

通过 [WaveSpeedAI](https://wavespeed.ai) 调用 MAGI-2、Seedance、Kling、Veo、Wan、Vidu、Hailuo、Nano Banana、Seedream、GPT Image、Qwen Image、SeedVR2 放大、ElevenLabs、MiniMax Speech 等模型，按 WaveSpeed 账户余额（美元）计费。

### 准备

1. 在 [wavespeed.ai/accesskey](https://wavespeed.ai/accesskey) 创建 API Key，填到本供应商设置；
2. 余额可在模型设置里查询，各模型价格见模型页（[wavespeed.ai/models](https://wavespeed.ai/models)），实际扣费以 WaveSpeed 后台记录为准。

### 说明

- 每个 Toonflow 模型会按输入自动选择 WaveSpeed 端点：无参考走文生视频，选了首帧（可带尾帧）走图生视频，带参考图 / 视频 / 音频走参考生视频；
- MAGI-2：固定 1080p，4–30 秒，默认同步生成音频；参考模式最多 10 张图、5 段视频、5 段音频，提示词里的引用会写成 Image 1 / Video 1 / Audio 1；
- Seedance 的首尾帧与多模态参考互斥：选了首尾帧就不能再带参考素材；
- Veo 3.1 参考图模式固定 8 秒；Veo 3.1 Lite 选了尾帧会走首尾帧端点；Hailuo 2.3 Pro 固定 1080p / 5 秒；
- SeedVR2 视频放大：放一个参考视频（最长 10 分钟），选 720p / 1080p / 2k / 4k；按输入时长计费，每秒约 $0.02 / $0.04 / $0.06 / $0.08，不足 3 秒按 3 秒；约 10–30 秒处理 1 秒素材，长视频要等较久；
- SeedVR2 图片放大：放一张参考图，在模型参数里选目标分辨率 2k / 4k / 8k 和输出格式，每次 $0.01；
- 两个 SeedVR2 放大模型不看提示词，但 Toonflow 要求填写，随便写即可；
- 每个模型都有「额外参数（JSON）」，可补充 seed、negative_prompt、enable_prompt_expansion 等字段，同名字段会覆盖；
- 「自定义 WaveSpeed 图片 / 视频模型」可填任意模型 ID（如 \`alibaba/wan-2.7/text-to-video\`，见各模型页的 llms.txt）。通用字段按 prompt、images、videos、audios、aspect_ratio、resolution、duration 传入，不对的字段用额外参数覆盖。`,
  rules,
  models: [
    {
      "id": "magi-2",
      "label": "MAGI-2",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:10",
          "videoReference:5",
          "audioReference:5"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.5",
      "label": "Seedance 2.5",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:30",
          "videoReference:10",
          "audioReference:10"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.5-flash",
      "label": "Seedance 2.5 Flash",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:10",
          "videoReference:5",
          "audioReference:5"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.0",
      "label": "Seedance 2.0",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:9",
          "videoReference:3",
          "audioReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.0-fast",
      "label": "Seedance 2.0 Fast",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:9",
          "videoReference:3",
          "audioReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.0-mini",
      "label": "Seedance 2.0 Mini",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:9",
          "videoReference:3",
          "audioReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-4.0",
      "label": "Kling 4.0",
      "type": "video",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:10",
          "videoReference:5",
          "audioReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-3.0-pro",
      "label": "Kling 3.0 Pro",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15
          ],
          "resolution": [
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-3.0-std",
      "label": "Kling 3.0 Std",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15
          ],
          "resolution": [
            "720p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-2.6-pro",
      "label": "Kling 2.6 Pro",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            5,
            10
          ],
          "resolution": [
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1",
      "label": "Veo 3.1",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            6,
            8
          ],
          "resolution": [
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1-fast",
      "label": "Veo 3.1 Fast",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            6,
            8
          ],
          "resolution": [
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1-lite",
      "label": "Veo 3.1 Lite",
      "type": "video",
      "mode": [
        "text",
        "endFrameOptional"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            4,
            6,
            8
          ],
          "resolution": [
            "720p",
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "wan-3.0",
      "label": "Wan 3.0",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:10",
          "videoReference:5",
          "audioReference:5"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            2,
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "480p",
            "720p",
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "wan-2.6",
      "label": "Wan 2.6",
      "type": "video",
      "mode": [
        "text",
        "singleImage",
        [
          "imageReference:3"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            5,
            10,
            15
          ],
          "resolution": [
            "720p",
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "vidu-q3",
      "label": "Vidu Q3",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:7"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            1,
            2,
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16
          ],
          "resolution": [
            "540p",
            "720p",
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "hailuo-2.3-pro",
      "label": "Hailuo 2.3 Pro",
      "type": "video",
      "mode": [
        "text",
        "singleImage"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            5
          ],
          "resolution": [
            "1080p"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedvr2-video",
      "label": "SeedVR2 视频放大",
      "type": "video",
      "mode": [
        [
          "videoReference:1"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [],
          "resolution": [
            "720p",
            "1080p",
            "2k",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖"
          }
        }
      ]
    },
    {
      "id": "custom-video",
      "label": "自定义 WaveSpeed 视频模型",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional",
        [
          "imageReference:10",
          "videoReference:5",
          "audioReference:5"
        ]
      ],
      "durationResolutionMap": [
        {
          "duration": [
            1,
            2,
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30
          ],
          "resolution": [
            "480p",
            "540p",
            "720p",
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "wsModel",
          "title": "WaveSpeed 模型 ID",
          "value": "",
          "props": {
            "placeholder": "例如 alibaba/wan-2.7/text-to-video"
          }
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "nano-banana-pro",
      "label": "Nano Banana Pro",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "3:2",
        "2:3",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "2K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "nano-banana-2",
      "label": "Nano Banana 2",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "3:2",
        "2:3",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "21:9",
        "1:4",
        "4:1",
        "1:8",
        "8:1"
      ],
      "imageSizes": [
        "0.5K",
        "1K",
        "2K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedream-5.5",
      "label": "Seedream 5.5",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "1.5K",
        "2K",
        "3K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedream-5-pro",
      "label": "Seedream 5.0 Pro",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "1.5K",
        "2K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedream-5-flash",
      "label": "Seedream 5.0 Flash",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "1.5K",
        "2K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedream-5-lite",
      "label": "Seedream 5.0 Lite",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "2K",
        "3K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedream-4.5",
      "label": "Seedream 4.5",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "2K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "gpt-image-2",
      "label": "GPT Image 2",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "2K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "qwen-image-2.0",
      "label": "Qwen Image 2.0",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "3:2",
        "2:3"
      ],
      "imageSizes": [
        "1K",
        "2K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedvr2-image",
      "label": "SeedVR2 图片放大",
      "type": "image",
      "mode": [
        "singleImage"
      ],
      "rules": [
        {
          "type": "select",
          "field": "targetResolution",
          "title": "目标分辨率",
          "value": "4k",
          "options": [
            {
              "label": "2k",
              "value": "2k"
            },
            {
              "label": "4k",
              "value": "4k"
            },
            {
              "label": "8k",
              "value": "8k"
            }
          ]
        },
        {
          "type": "select",
          "field": "outputFormat",
          "title": "输出格式",
          "value": "jpeg",
          "options": [
            {
              "label": "JPEG",
              "value": "jpeg"
            },
            {
              "label": "PNG",
              "value": "png"
            },
            {
              "label": "WebP",
              "value": "webp"
            }
          ]
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖"
          }
        }
      ]
    },
    {
      "id": "custom-image",
      "label": "自定义 WaveSpeed 图片模型",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "1:1",
        "1:2",
        "2:1",
        "1:3",
        "3:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "9:21",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "2K",
        "4K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "wsModel",
          "title": "WaveSpeed 模型 ID",
          "value": "",
          "props": {
            "placeholder": "例如 x-ai/grok-imagine-image/text-to-image"
          }
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "elevenlabs-turbo-v2.5",
      "label": "ElevenLabs Turbo v2.5",
      "type": "audio",
      "voices": [
        {
          "title": "Sarah",
          "voice": "EXAVITQu4vr4xnSDxMaL"
        },
        {
          "title": "Alice",
          "voice": "Xb7hH8MSUJpSbSDYk0k2"
        },
        {
          "title": "Bella",
          "voice": "hpp4J3VqNfWAUOO0d1Us"
        },
        {
          "title": "Jessica",
          "voice": "cgSgspJ2msm6clMCkdW9"
        },
        {
          "title": "Laura",
          "voice": "FGY2WhTYpPnrIDTdsKH5"
        },
        {
          "title": "Lily",
          "voice": "pFZP5JQG7iQjIQuC4Bku"
        },
        {
          "title": "Matilda",
          "voice": "XrExE9yKIg1WjnnlVkGX"
        },
        {
          "title": "River",
          "voice": "SAz9YHcvj6GT2YYXdXww"
        },
        {
          "title": "Adam",
          "voice": "pNInz6obpgDQGcFmaJgB"
        },
        {
          "title": "Bill",
          "voice": "pqHfZKP75CvOlQylNhV4"
        },
        {
          "title": "Brian",
          "voice": "nPczCjzI2devNBz1zQrb"
        },
        {
          "title": "Callum",
          "voice": "N2lVS1w4EtoT3dr4eOWO"
        },
        {
          "title": "Charlie",
          "voice": "IKne3meq5aSn9XLyUdCD"
        },
        {
          "title": "Chris",
          "voice": "iP95p4xoKVk53GoZ742B"
        },
        {
          "title": "Daniel",
          "voice": "onwK4e9ZLuTAKqWW03F9"
        },
        {
          "title": "Eric",
          "voice": "cjVigY5qzO86Huf0OWal"
        },
        {
          "title": "George",
          "voice": "JBFqnCBsd6RMkjVDRZzb"
        },
        {
          "title": "Harry",
          "voice": "SOYHLrjzK2X1ezoPC6cr"
        },
        {
          "title": "Liam",
          "voice": "TX3LPaxmHKxFdv7VOQHJ"
        },
        {
          "title": "Roger",
          "voice": "CwhRBWXzGAHq8TQ4Fs17"
        },
        {
          "title": "Will",
          "voice": "bIHbv24MWmeRgasZH58o"
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "elevenlabs-v3",
      "label": "ElevenLabs v3",
      "type": "audio",
      "voices": [
        {
          "title": "Sarah",
          "voice": "EXAVITQu4vr4xnSDxMaL"
        },
        {
          "title": "Alice",
          "voice": "Xb7hH8MSUJpSbSDYk0k2"
        },
        {
          "title": "Bella",
          "voice": "hpp4J3VqNfWAUOO0d1Us"
        },
        {
          "title": "Jessica",
          "voice": "cgSgspJ2msm6clMCkdW9"
        },
        {
          "title": "Laura",
          "voice": "FGY2WhTYpPnrIDTdsKH5"
        },
        {
          "title": "Lily",
          "voice": "pFZP5JQG7iQjIQuC4Bku"
        },
        {
          "title": "Matilda",
          "voice": "XrExE9yKIg1WjnnlVkGX"
        },
        {
          "title": "River",
          "voice": "SAz9YHcvj6GT2YYXdXww"
        },
        {
          "title": "Adam",
          "voice": "pNInz6obpgDQGcFmaJgB"
        },
        {
          "title": "Bill",
          "voice": "pqHfZKP75CvOlQylNhV4"
        },
        {
          "title": "Brian",
          "voice": "nPczCjzI2devNBz1zQrb"
        },
        {
          "title": "Callum",
          "voice": "N2lVS1w4EtoT3dr4eOWO"
        },
        {
          "title": "Charlie",
          "voice": "IKne3meq5aSn9XLyUdCD"
        },
        {
          "title": "Chris",
          "voice": "iP95p4xoKVk53GoZ742B"
        },
        {
          "title": "Daniel",
          "voice": "onwK4e9ZLuTAKqWW03F9"
        },
        {
          "title": "Eric",
          "voice": "cjVigY5qzO86Huf0OWal"
        },
        {
          "title": "George",
          "voice": "JBFqnCBsd6RMkjVDRZzb"
        },
        {
          "title": "Harry",
          "voice": "SOYHLrjzK2X1ezoPC6cr"
        },
        {
          "title": "Liam",
          "voice": "TX3LPaxmHKxFdv7VOQHJ"
        },
        {
          "title": "Roger",
          "voice": "CwhRBWXzGAHq8TQ4Fs17"
        },
        {
          "title": "Will",
          "voice": "bIHbv24MWmeRgasZH58o"
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "minimax-speech-2.8-hd",
      "label": "MiniMax Speech 2.8 HD",
      "type": "audio",
      "voices": [
        {
          "title": "Wise Woman",
          "voice": "Wise_Woman"
        },
        {
          "title": "Friendly Person",
          "voice": "Friendly_Person"
        },
        {
          "title": "Inspirational girl",
          "voice": "Inspirational_girl"
        },
        {
          "title": "Deep Voice Man",
          "voice": "Deep_Voice_Man"
        },
        {
          "title": "Calm Woman",
          "voice": "Calm_Woman"
        },
        {
          "title": "Casual Guy",
          "voice": "Casual_Guy"
        },
        {
          "title": "Lively Girl",
          "voice": "Lively_Girl"
        },
        {
          "title": "Patient Man",
          "voice": "Patient_Man"
        },
        {
          "title": "Young Knight",
          "voice": "Young_Knight"
        },
        {
          "title": "Determined Man",
          "voice": "Determined_Man"
        },
        {
          "title": "Lovely Girl",
          "voice": "Lovely_Girl"
        },
        {
          "title": "Decent Boy",
          "voice": "Decent_Boy"
        },
        {
          "title": "Imposing Manner",
          "voice": "Imposing_Manner"
        },
        {
          "title": "Elegant Man",
          "voice": "Elegant_Man"
        },
        {
          "title": "Abbess",
          "voice": "Abbess"
        },
        {
          "title": "Sweet Girl 2",
          "voice": "Sweet_Girl_2"
        },
        {
          "title": "Exuberant Girl",
          "voice": "Exuberant_Girl"
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进请求体，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    }
  ],
  async getBalance(): Promise<ProviderBalance> {
    const context = this as ProviderContext;
    const data = await call<{ balance?: unknown }>(context, "/api/v3/balance");
    const balance = Number(data?.balance);
    if (!Number.isFinite(balance)) throw new Error("WaveSpeed：余额查询未返回数值");
    return { balance, unit: "USD" };
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const task = await buildImage(request.model, request, uploader(context));
    // 放大一次只出一张，不按 n 重复提交扣费。
    const count = request.model === "seedvr2-image" ? 1 : Math.min(Math.max(request.n ?? 1, 1), 4);
    return runTasks(context, "image", Array.from({ length: count }, () => task), request.other);
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    return runTasks(context, "video", [await buildVideo(request.model, request, uploader(context))], request.other);
  },
  async generateAudio(request: AudioRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    return runTasks(context, "audio", [buildAudio(request)], request.other);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { mediaType, ids } = data;
    if (data.kind !== "wavespeed" || !["image", "video", "audio"].includes(String(mediaType)) || !Array.isArray(ids) || !ids.length
      || !ids.every(id => typeof id === "string" && id)) {
      throw failed("任务恢复数据无效");
    }
    const minutes = data.minutes === longTaskMinutes ? longTaskMinutes : undefined;
    return (await Promise.all((ids as string[]).map(id => poll(context, id, mediaType as MediaKind, minutes)))).flat();
  },
} satisfies ProviderDefinition<typeof rules>;
