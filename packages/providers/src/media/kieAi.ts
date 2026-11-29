// kie.ai 作为 Toonflow 媒体模型供应商：统一的 Market 任务接口（createTask + recordInfo）。
// 参考素材先上传到 kie.ai 文件服务换取临时 URL（24 小时有效），生成结果保留 14 天。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "https://kie.ai/api-key" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://api.kie.ai",
    props: { placeholder: "https://api.kie.ai" },
  },
  {
    type: "input",
    field: "uploadUrl" as const,
    title: "文件上传地址",
    value: "https://kieai.redpandaai.co",
    props: { placeholder: "https://kieai.redpandaai.co" },
  },
] as const;

type Input = Record<string, unknown>;
type Up = (input: MediaInput, mediaType: "image" | "video" | "audio") => Promise<string>;
type Task = { model: string; input: Input };

const mimeExt: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a",
};

function failed(message: string): Error {
  return Object.assign(new Error(`kie.ai：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function cfg(context: ProviderContext) {
  const trim = (value: unknown, fallback: string) => (String(value ?? "").trim() || fallback).replace(/\/+$/, "");
  const apiKey = String(context.config.apiKey ?? "").trim();
  if (!apiKey) throw new Error("kie.ai：请先在供应商设置中填写 API Key");
  return {
    apiKey,
    baseUrl: trim(context.config.baseUrl, "https://api.kie.ai"),
    uploadUrl: trim(context.config.uploadUrl, "https://kieai.redpandaai.co"),
  };
}

const codeHints: Record<number, string> = {
  401: "API Key 无效", 402: "积分不足，请到 kie.ai 充值", 429: "请求过于频繁（每 10 秒最多 20 个任务），请稍后重试",
  433: "子密钥额度已用完", 455: "服务维护中", 505: "该功能已停用",
};

/** kie.ai 业务错误也以 HTTP 200 返回，须检查正文中的 code。 */
async function call<T = unknown>(context: ProviderContext, url: string, init: RequestInit = {}): Promise<T> {
  const { apiKey } = cfg(context);
  const response = await context.tool.fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, ...(init.body instanceof Blob ? {} : { "Content-Type": "application/json" }), ...init.headers },
  });
  const text = await response.text();
  let body: { code?: number; msg?: string; data?: unknown } | undefined;
  try { body = JSON.parse(text); } catch { /* 非 JSON 正文 */ }
  const code = Number(body?.code ?? response.status);
  if (!response.ok || code !== 200) {
    const detail = [codeHints[code], body?.msg].filter(Boolean).join("：") || text.slice(0, 300) || `HTTP ${response.status}`;
    throw Object.assign(new Error(`kie.ai：${detail}（${code}）`), { status: code, kieCode: code });
  }
  return body?.data as T;
}

function bytesOf(input: Exclude<MediaInput, { type: "url" }> | { type: "url"; url: string; mimeType?: string }) {
  if (input.type === "binary") return { data: input.data, mimeType: input.mimeType };
  const value = input.type === "base64" ? input.data : input.url;
  const dataUrl = /^data:([^;,]+)[^,]*,/.exec(value);
  const raw = dataUrl ? value.slice(dataUrl[0].length) : value;
  return { data: new Uint8Array(Buffer.from(raw.replace(/\s/g, ""), "base64")), mimeType: dataUrl?.[1] || input.mimeType || "application/octet-stream" };
}

/** 上传参考素材换取 URL；已是 HTTP 地址的直接透传。 */
async function upload(context: ProviderContext, input: MediaInput, mediaType: "image" | "video" | "audio"): Promise<string> {
  if (input.type === "url" && /^https?:\/\//i.test(input.url)) return input.url;
  const { uploadUrl } = cfg(context);
  const { data, mimeType } = bytesOf(input);
  const ext = mimeExt[mimeType.toLowerCase()] ?? mimeType.split("/")[1] ?? "bin";
  const fileName = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const boundary = `----toonflow${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const field = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = new Blob([
    field("uploadPath", `toonflow/${mediaType}`),
    field("fileName", fileName),
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    new Uint8Array(data),
    `\r\n--${boundary}--\r\n`,
  ]);
  const result = await call<{ downloadUrl?: string }>(context, `${uploadUrl}/api/file-stream-upload`, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
  });
  if (!result?.downloadUrl) throw new Error("kie.ai：素材上传未返回地址");
  return result.downloadUrl;
}

function cleanPrompt(prompt: unknown): string {
  return String(prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, "reference $1").trim();
}

function extraInput(other?: Record<string, unknown>): Input {
  const raw = String(other?.extraInput ?? "").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* 下方统一报错 */ }
  throw new Error("kie.ai：额外 input 参数须为 JSON 对象");
}

async function uploadAll(up: Up, items: MediaInput[] | undefined, mediaType: "image" | "video" | "audio", max: number) {
  const list = items ?? [];
  if (list.length > max) throw new Error(`kie.ai：该模型最多支持 ${max} 个${mediaType === "image" ? "图片" : mediaType === "video" ? "视频" : "音频"}参考`);
  const urls: string[] = [];
  for (const item of list) urls.push(await up(item, mediaType));
  return urls;
}

/** 首尾帧：单图模式的图片在 images[0]，帧模式在 firstFrame / lastFrame。 */
async function frameUrls(up: Up, request: VideoRequest) {
  const first = request.firstFrame ?? request.images?.[0];
  return {
    first: first ? await up(first, "image") : undefined,
    last: request.lastFrame ? await up(request.lastFrame, "image") : undefined,
  };
}

function requireImage(url: string | undefined, label: string): string {
  if (!url) throw new Error(`kie.ai：${label} 需要一张参考图`);
  return url;
}

/** Seedream 5.x：有参考图走 image-to-image；各版本的清晰度字段不同（quality 或 size），由 sizeInput 映射。 */
async function seedream5(version: string, maxRefs: number, request: ImageRequest, up: Up, sizeInput: (size: string) => Input): Promise<Task> {
  const urls = await uploadAll(up, request.images, "image", maxRefs);
  const size = String(request.size ?? "").toUpperCase();
  // 只有 5.5 图生图接受 auto 比例；3K 必须指定固定比例。
  const autoAllowed = version === "5-5" && urls.length > 0 && size !== "3K";
  const ratio = request.ratio && (request.ratio !== "auto" || autoAllowed) ? request.ratio : autoAllowed ? "auto" : "1:1";
  return {
    model: `seedream/${version}-${urls.length ? "image-to-image" : "text-to-image"}`,
    input: {
      prompt: cleanPrompt(request.prompt),
      ...(urls.length ? { image_urls: urls } : {}),
      aspect_ratio: ratio,
      ...sizeInput(size),
      output_format: /jpe?g/i.test(request.outputFormat ?? "") ? "jpeg" : "png",
    },
  };
}

const imageBuilders: Record<string, (request: ImageRequest, up: Up) => Promise<Task>> = {
  async "nano-banana-pro"(request, up) {
    const urls = await uploadAll(up, request.images, "image", 8);
    return {
      model: "nano-banana-pro",
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(urls.length ? { image_input: urls } : {}),
        aspect_ratio: request.ratio ?? (urls.length ? "auto" : "1:1"),
        resolution: request.size ?? "1K",
        output_format: /jpe?g/i.test(request.outputFormat ?? "") ? "jpg" : "png",
      },
    };
  },
  async "nano-banana-edit"(request, up) {
    const urls = await uploadAll(up, request.images, "image", 10);
    requireImage(urls[0], "Nano Banana Edit");
    return {
      model: "google/nano-banana-edit",
      input: {
        prompt: cleanPrompt(request.prompt),
        image_urls: urls,
        aspect_ratio: request.ratio ?? "auto",
        output_format: /jpe?g/i.test(request.outputFormat ?? "") ? "jpeg" : "png",
      },
    };
  },
  async "seedream-4.5"(request, up) {
    const urls = await uploadAll(up, request.images, "image", 14);
    return {
      model: urls.length ? "seedream/4.5-edit" : "seedream/4.5-text-to-image",
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(urls.length ? { image_urls: urls } : {}),
        aspect_ratio: request.ratio ?? "1:1",
        quality: String(request.size ?? "").toUpperCase() === "4K" ? "high" : "basic",
      },
    };
  },
  "seedream-5-lite": (request, up) => seedream5("5-lite", 14, request, up, size => ({ quality: { "3K": "high", "4K": "ultra" }[size] ?? "basic" })),
  "seedream-5-pro": (request, up) => seedream5("5-pro", 10, request, up, size => ({ quality: size === "2K" ? "high" : "basic" })),
  "seedream-5-flash": (request, up) => seedream5("5-flash", 10, request, up, size => ({ size: size || "1K" })),
  "seedream-5.5": (request, up) => seedream5("5-5", 10, request, up, size => ({ size: size || "2K" })),
  async "gpt-image-2"(request, up) {
    const urls = await uploadAll(up, request.images, "image", 16);
    requireImage(urls[0], "GPT Image 2");
    return {
      model: "gpt-image-2-image-to-image",
      input: { prompt: cleanPrompt(request.prompt), input_urls: urls, aspect_ratio: request.ratio ?? "auto", resolution: request.size ?? "1K" },
    };
  },
  async "qwen-image-edit"(request, up) {
    const [url] = await uploadAll(up, request.images, "image", 1);
    const sizes: Record<string, string> = {
      "1:1": "square_hd", "4:3": "landscape_4_3", "16:9": "landscape_16_9", "3:4": "portrait_4_3", "9:16": "portrait_16_9",
    };
    return {
      model: "qwen/image-edit",
      input: {
        prompt: cleanPrompt(request.prompt),
        image_url: requireImage(url, "Qwen Image Edit"),
        image_size: sizes[request.ratio ?? ""] ?? "landscape_4_3",
        num_images: String(Math.min(Math.max(request.n ?? 1, 1), 4)),
        output_format: /jpe?g/i.test(request.outputFormat ?? "") ? "jpeg" : "png",
      },
    };
  },
  async "kie-image-upscale"(request, up) {
    const [url] = await uploadAll(up, request.images, "image", 1);
    const factor = String(request.other?.upscaleFactor ?? "2");
    return {
      model: "kie/image-upscale",
      input: { image_url: requireImage(url, "Kie 图片放大"), upscale_factor: ["1", "2", "4", "8"].includes(factor) ? factor : "2" },
    };
  },
  async "custom-image"(request, up) {
    const urls = await uploadAll(up, request.images, "image", 16);
    return {
      model: String(request.other?.kieModel ?? "").trim(),
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(urls.length ? { image_urls: urls } : {}),
        ...(request.ratio ? { aspect_ratio: request.ratio } : {}),
        ...(request.size ? { resolution: request.size } : {}),
      },
    };
  },
};

/** 模型原生支持出多张的，不再按 n 拆成多个任务。 */
const nativeBatchImageModels = new Set(["qwen-image-edit", "kie-image-upscale"]);

type SeedanceSpec = { images: number; videos: number; audios: number; ratio: string; framesAdaptive?: boolean };
const seedanceSpecs: Record<string, SeedanceSpec> = {
  "bytedance/seedance-2": { images: 9, videos: 3, audios: 3, ratio: "16:9" },
  "bytedance/seedance-2-fast": { images: 9, videos: 3, audios: 3, ratio: "16:9" },
  "bytedance/seedance-2-mini": { images: 9, videos: 3, audios: 3, ratio: "16:9" },
  "bytedance/seedance-2-5": { images: 30, videos: 10, audios: 10, ratio: "adaptive" },
  // 2.5 Flash 的首帧 / 首尾帧请求只支持 adaptive 比例。
  "bytedance/seedance-2-5-flash": { images: 10, videos: 5, audios: 5, ratio: "adaptive", framesAdaptive: true },
};

async function seedance(model: string, request: VideoRequest, up: Up): Promise<Task> {
  const spec = seedanceSpecs[model];
  const base: Input = {
    prompt: cleanPrompt(request.prompt),
    generate_audio: request.generateAudio ?? true,
    resolution: request.resolution ?? "720p",
    aspect_ratio: request.ratio ?? spec.ratio,
    duration: request.duration ?? 5,
    // 2.5 草稿只出 480p，任务 ID 7 天内可交给「Draft 精修」出 1080p / 4k。
    ...(model === "bytedance/seedance-2-5" && request.other?.draft === "on" ? { draft: true, resolution: "480p" } : {}),
  };
  // 首尾帧与多模态参考互斥：有显式首尾帧走图生视频，否则所有素材按参考处理。
  if (request.firstFrame || request.lastFrame) {
    const { first, last } = await frameUrls(up, request);
    return {
      model,
      input: {
        ...base,
        ...(spec.framesAdaptive ? { aspect_ratio: "adaptive" } : {}),
        ...(first ? { first_frame_url: first } : {}),
        ...(last ? { last_frame_url: last } : {}),
      },
    };
  }
  const images = await uploadAll(up, request.images, "image", spec.images);
  const videos = await uploadAll(up, request.videos, "video", spec.videos);
  const audios = await uploadAll(up, request.audios, "audio", spec.audios);
  return {
    model,
    input: {
      ...base,
      ...(images.length ? { reference_image_urls: images } : {}),
      ...(videos.length ? { reference_video_urls: videos } : {}),
      ...(audios.length ? { reference_audio_urls: audios } : {}),
    },
  };
}

async function veo(variant: "veo3_fast" | "veo3" | "veo3_lite", request: VideoRequest, up: Up): Promise<Task> {
  const input: Input = {
    prompt: cleanPrompt(request.prompt),
    model: variant,
    aspect_ratio: request.ratio ?? "16:9",
    resolution: request.resolution ?? "720p",
    duration: request.duration ?? 8,
  };
  if (request.firstFrame || request.lastFrame) {
    const { first, last } = await frameUrls(up, request);
    return { model: "veo-3-1", input: { ...input, generation_type: "FIRST_AND_LAST_FRAMES_2_VIDEO", image_urls: [first, last].filter(Boolean) } };
  }
  const refs = await uploadAll(up, request.images, "image", 3);
  if (refs.length) {
    if (variant === "veo3") throw new Error("kie.ai：Veo 3.1 Quality 不支持参考图模式，请改用 Fast 或 Lite");
    // 参考图模式仅支持 8 秒。
    return { model: "veo-3-1", input: { ...input, generation_type: "REFERENCE_2_VIDEO", image_urls: refs, duration: 8 } };
  }
  return { model: "veo-3-1", input: { ...input, generation_type: "TEXT_2_VIDEO" } };
}

const videoBuilders: Record<string, (request: VideoRequest, up: Up) => Promise<Task>> = {
  "seedance-2": (request, up) => seedance("bytedance/seedance-2", request, up),
  "seedance-2-fast": (request, up) => seedance("bytedance/seedance-2-fast", request, up),
  "seedance-2-mini": (request, up) => seedance("bytedance/seedance-2-mini", request, up),
  "seedance-2.5": (request, up) => seedance("bytedance/seedance-2-5", request, up),
  "seedance-2.5-flash": (request, up) => seedance("bytedance/seedance-2-5-flash", request, up),
  async "seedance-2.5-draft-refine"(request) {
    const draftTaskId = String(request.other?.draftTaskId ?? "").trim();
    if (!draftTaskId) throw new Error("kie.ai：请在模型参数里填写 Seedance 2.5 草稿的任务 ID");
    return {
      model: "bytedance/seedance-2-5-draft",
      input: { draft_task_id: draftTaskId, resolution: request.resolution === "4k" ? "4k" : "1080p" },
    };
  },
  async "seedance-1-pro-i2v"(request, up) {
    const { first } = await frameUrls(up, request);
    return {
      model: "bytedance/v1-pro-image-to-video",
      input: { prompt: cleanPrompt(request.prompt), image_url: requireImage(first, "Seedance 1.0 Pro"), resolution: request.resolution ?? "720p", duration: String(request.duration ?? 5) },
    };
  },
  async "magi-2"(request, up) {
    const { first, last } = await frameUrls(up, request);
    const input: Input = {
      prompt: cleanPrompt(request.prompt),
      duration: request.duration ?? 5,
      resolution: "1080p",
      generate_audio: request.generateAudio ?? true,
    };
    if (!first) return { model: "magi-2/text-to-video", input: { ...input, aspect_ratio: request.ratio ?? "16:9" } };
    return { model: "magi-2/image-to-video", input: { ...input, first_frame_url: first, ...(last ? { last_frame_url: last } : {}) } };
  },
  async "kling-3.0"(request, up) {
    const { first, last } = await frameUrls(up, request);
    const images = [first, last].filter(Boolean);
    return {
      model: "kling-3.0/video",
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(images.length ? { image_urls: images } : { aspect_ratio: request.ratio ?? "16:9" }),
        sound: request.generateAudio ?? false,
        duration: String(request.duration ?? 5),
        mode: request.resolution ?? "std",
        multi_shots: false,
      },
    };
  },
  async "kling-2.6-i2v"(request, up) {
    const { first } = await frameUrls(up, request);
    return {
      model: "kling-2.6/image-to-video",
      input: { prompt: cleanPrompt(request.prompt), image_urls: [requireImage(first, "Kling 2.6")], sound: request.generateAudio ?? false, duration: String(request.duration ?? 5) },
    };
  },
  "veo-3.1-fast": (request, up) => veo("veo3_fast", request, up),
  "veo-3.1-quality": (request, up) => veo("veo3", request, up),
  "veo-3.1-lite": (request, up) => veo("veo3_lite", request, up),
  async "hailuo-2.3-pro-i2v"(request, up) {
    const { first } = await frameUrls(up, request);
    const resolution = request.resolution ?? "768P";
    const duration = String(request.duration ?? 6);
    if (resolution === "1080P" && duration === "10") throw new Error("kie.ai：Hailuo 1080P 仅支持 6 秒");
    return {
      model: "hailuo/2-3-image-to-video-pro",
      input: { prompt: cleanPrompt(request.prompt), image_url: requireImage(first, "Hailuo 2.3"), duration, resolution },
    };
  },
  async "wan-2.6-i2v"(request, up) {
    const { first } = await frameUrls(up, request);
    return {
      model: "wan/2-6-image-to-video",
      input: { prompt: cleanPrompt(request.prompt), image_urls: [requireImage(first, "Wan 2.6")], duration: String(request.duration ?? 5), resolution: request.resolution ?? "1080p" },
    };
  },
  async "kie-video-upscale"(request, up) {
    const [url] = await uploadAll(up, request.videos, "video", 1);
    if (!url) throw new Error("kie.ai：Kie 视频放大需要一个参考视频（≤60 秒、≤50MB，MP4/MOV/MKV）");
    const resolution = String(request.resolution ?? "2K").toUpperCase();
    return {
      model: "video/upscale",
      input: { video_url: url, resolution: ["1080P", "2K", "4K"].includes(resolution) ? resolution : "2K" },
    };
  },
  async "custom-video"(request, up) {
    const { first, last } = await frameUrls(up, request);
    const images = request.firstFrame || request.lastFrame ? [first, last].filter(Boolean) : await uploadAll(up, request.images, "image", 9);
    const videos = await uploadAll(up, request.videos, "video", 3);
    const audios = await uploadAll(up, request.audios, "audio", 3);
    return {
      model: String(request.other?.kieModel ?? "").trim(),
      input: {
        prompt: cleanPrompt(request.prompt),
        ...(images.length ? { image_urls: images } : {}),
        ...(videos.length ? { video_urls: videos } : {}),
        ...(audios.length ? { audio_urls: audios } : {}),
        ...(request.ratio ? { aspect_ratio: request.ratio } : {}),
        ...(request.resolution ? { resolution: request.resolution } : {}),
        ...(request.duration ? { duration: request.duration } : {}),
        ...(typeof request.generateAudio === "boolean" ? { generate_audio: request.generateAudio } : {}),
      },
    };
  },
};

async function createTask(context: ProviderContext, task: Task, other?: Record<string, unknown>): Promise<string> {
  if (!task.model) throw new Error("kie.ai：请在模型参数中填写 kie.ai 模型 ID");
  const { baseUrl } = cfg(context);
  const data = await call<{ taskId?: string }>(context, `${baseUrl}/api/v1/jobs/createTask`, {
    method: "POST",
    body: JSON.stringify({ model: task.model, input: { ...task.input, ...extraInput(other) } }),
  });
  if (!data?.taskId) throw new Error("kie.ai：创建任务未返回 taskId");
  return data.taskId;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function urlList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item)) : [];
}

/** Veo 1080p/4k 的成片在 data.result_urls（data.origin_urls 为 720p），优先取它。 */
function resultUrls(record: Record<string, unknown>): string[] {
  const result = (parseJson(record.resultJson) ?? {}) as Record<string, unknown>;
  const response = (record.response ?? {}) as Record<string, unknown>;
  const nested = (result.data ?? {}) as Record<string, unknown>;
  for (const candidate of [nested.result_urls, result.resultUrls, result.result_urls, response.resultUrls, response.result_urls]) {
    const urls = urlList(candidate);
    if (urls.length) return urls;
  }
  return [];
}

function wait(context: ProviderContext, ms: number) {
  context.signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(context.signal!.reason); };
    context.signal?.addEventListener("abort", abort, { once: true });
  });
}

async function pollTask(context: ProviderContext, taskId: string, mediaType: "image" | "video" | "audio"): Promise<MediaAsset[]> {
  const { baseUrl } = cfg(context);
  const deadline = Date.now() + 90 * 60_000;
  let delay = 3_000;
  let transient = 0;
  while (true) {
    if (Date.now() > deadline) throw failed(`任务 ${taskId} 等待超时（90 分钟）`);
    let record: Record<string, unknown>;
    try {
      record = (await call<Record<string, unknown>>(context, `${baseUrl}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`)) ?? {};
      transient = 0;
    } catch (error) {
      context.signal?.throwIfAborted();
      const code = (error as { kieCode?: number }).kieCode;
      if (code === 401 || ++transient > 8) throw error;
      await wait(context, 10_000);
      continue;
    }
    const state = String(record.state ?? "");
    if (state === "success") {
      const urls = resultUrls(record);
      if (!urls.length) throw failed("任务已完成但未返回结果地址");
      return urls.map(url => ({ mediaType, type: "url", url }));
    }
    if (state === "fail") throw failed(`生成失败${record.failMsg ? `：${record.failMsg}` : ""}${record.failCode ? `（${record.failCode}）` : ""}`);
    await wait(context, delay);
    delay = Math.min(delay + 2_000, 15_000);
  }
}

async function runTasks(context: ProviderContext, mediaType: "image" | "video" | "audio", tasks: Task[], other?: Record<string, unknown>) {
  const taskIds: string[] = [];
  for (const task of tasks) taskIds.push(await createTask(context, task, other));
  await context.saveTaskData?.({ kind: "kie", mediaType, taskIds });
  return (await Promise.all(taskIds.map(id => pollTask(context, id, mediaType)))).flat();
}

function uploader(context: ProviderContext): Up {
  return (input, mediaType) => upload(context, input, mediaType);
}

// ---------- 估价 ----------
// kie.ai 没有价格查询接口，以下单价抄自 kie.ai/pricing 和各模型页（2026-11），1 积分 ≈ $0.005。
// 只收录官方写明的价格；查不到的情况返回 null（界面显示「无法计算价格」），不做猜测。

type Quote = { credits: number; tips?: string };
const priceTips = "按 kie.ai 公开价格表估算（不扣费）；实际扣费以 kie.ai 后台记录为准";

/** Seedance 按秒计费：[带参考视频单价, 无参考视频单价]；带参考视频时按（参考视频秒数 + 输出秒数）计。 */
const seedanceRates: Record<string, Record<string, [number | undefined, number]>> = {
  "seedance-2.5": { "480p": [17, 28], "720p": [38, 63], "1080p": [95, 158], "4k": [155, 251] },
  "seedance-2.5-flash": { "480p": [11.5, 18.5], "720p": [25.5, 41] },
  "seedance-2": { "480p": [11.5, 19], "720p": [undefined, 41], "1080p": [undefined, 102], "4k": [undefined, 208] },
  "seedance-2-fast": { "480p": [6.8, 11.7], "720p": [15, 24.8] },
  "seedance-2-mini": { "480p": [2.4, 3.8], "720p": [5, 8.2] },
};

/** 参考素材时长都已知才返回总秒数，否则 undefined（未知不能当 0）。 */
function totalDuration(items: ProviderPriceReference[] | undefined): number | undefined {
  let sum = 0;
  for (const item of items ?? []) {
    if (typeof item.duration !== "number" || !Number.isFinite(item.duration)) return undefined;
    sum += item.duration;
  }
  return sum;
}

function videoQuote(request: Extract<ProviderPriceRequest, { type: "video" }>): Quote | null {
  const res = String(request.resolution ?? "").toLowerCase();
  const audio = request.generateAudio;
  const seedanceTable = seedanceRates[request.model];
  if (seedanceTable) {
    if (request.model === "seedance-2.5" && request.other?.draft === "on") return null; // 480p 草稿单价官方未公布
    // 首尾帧与参考互斥：选了首尾帧时参考视频不会发送，也不计费。
    const videos = request.firstFrame || request.lastFrame ? [] : request.videos ?? [];
    const rate = seedanceTable[res || "720p"];
    if (!rate) return null;
    const output = request.duration ?? 5;
    if (!videos.length) return { credits: rate[1] * output };
    const input = totalDuration(videos);
    if (rate[0] === undefined || input === undefined) return null;
    return { credits: rate[0] * (input + output), tips: "带参考视频：按（参考视频总时长 + 输出时长）计费" };
  }
  switch (request.model) {
    case "seedance-1-pro-i2v": {
      const rate = ({ "480p": 2.8, "720p": 6, "1080p": 14 } as Record<string, number>)[res || "720p"];
      return rate ? { credits: rate * (request.duration ?? 5) } : null;
    }
    case "kling-3.0": {
      const mode = res || "std";
      const rate = mode === "4k" ? 75.5 : mode === "pro" ? (audio ? 30.2 : 20.2) : mode === "std" ? (audio ? 22.7 : 15.1) : undefined;
      return rate ? { credits: rate * (request.duration ?? 5) } : null;
    }
    case "kling-2.6-i2v": {
      const duration = request.duration ?? 5;
      if (duration !== 5 && duration !== 10) return null;
      return { credits: (duration === 5 ? 63 : 126) * (audio ? 2 : 1) };
    }
    case "veo-3.1-fast":
    case "veo-3.1-quality":
    case "veo-3.1-lite": {
      const table: Record<string, Record<string, number>> = {
        "veo-3.1-lite": { "720p": 30, "1080p": 35, "4k": 150 },
        "veo-3.1-fast": { "720p": 60, "1080p": 65, "4k": 180 },
        "veo-3.1-quality": { "720p": 250, "1080p": 255, "4k": 370 },
      };
      const credits = table[request.model][res || "720p"];
      return credits ? { credits, tips: "Veo 3.1 按条计费" } : null;
    }
    case "hailuo-2.3-pro-i2v": {
      const key = `${res || "768p"}:${request.duration ?? 6}`;
      const credits = ({ "768p:6": 45, "768p:10": 90, "1080p:6": 80 } as Record<string, number>)[key];
      return credits ? { credits } : null;
    }
    case "wan-2.6-i2v": {
      const rate = ({ "720p": 14, "1080p": 21 } as Record<string, number>)[res || "1080p"];
      return rate ? { credits: rate * (request.duration ?? 5) } : null;
    }
    case "kie-video-upscale": {
      const rate = ({ "1080p": 1.5, "2k": 3, "4k": 6 } as Record<string, number>)[res || "2k"];
      const input = totalDuration(request.videos);
      if (!rate || !request.videos?.length || input === undefined) return null;
      return { credits: rate * input, tips: "按参考视频时长计费" };
    }
    default:
      return null; // MAGI-2、Draft 精修、自定义模型：官方没有可推算的单价
  }
}

/** 单张图片的价格；张数由调用方乘上。 */
function imageQuote(request: Extract<ProviderPriceRequest, { type: "image" }>): Quote | null {
  const size = String(request.size ?? "").toUpperCase();
  const refs = request.images?.length ?? 0;
  switch (request.model) {
    case "nano-banana-pro": return { credits: size === "4K" ? 24 : 18 };
    case "nano-banana-edit": return { credits: 4 };
    case "seedream-4.5": return { credits: 6.5 };
    case "seedream-5-lite": return { credits: 5.5 };
    case "seedream-5-pro":
      return { credits: (size === "2K" ? 14 : 7) + Math.max(refs - 1, 0) * 0.5, ...(refs > 1 ? { tips: "第二张起每张参考图加 0.5 积分" } : {}) };
    case "seedream-5-flash": return { credits: 3.24 };
    case "seedream-5.5": {
      const credits = ({ "1K": 3.6, "1.5K": 3.6, "2K": 6.3, "3K": 14.2 } as Record<string, number>)[size || "2K"];
      if (!credits) return null;
      return { credits, ...(refs ? { tips: "参考图另行计费，官方未公布单价，未计入" } : {}) };
    }
    case "gpt-image-2": {
      const credits = ({ "1K": 6, "2K": 10, "4K": 16 } as Record<string, number>)[size || "1K"];
      return credits ? { credits } : null;
    }
    case "qwen-image-edit": {
      const credits = ({ "1:1": 3.5, "4:3": 2.5, "3:4": 2.5, "16:9": 2, "9:16": 2 } as Record<string, number>)[request.ratio ?? "4:3"];
      return credits ? { credits, tips: "Qwen 按百万像素计费，各页面单价不一致，仅供参考" } : null;
    }
    case "kie-image-upscale": {
      const factor = Number(request.other?.upscaleFactor ?? 2);
      const image = request.images?.[0];
      if (factor === 1 || !image?.width || !image.height) return null; // 1x 按输入尺寸分档，档位未公布
      const megapixels = image.width * image.height * factor * factor / 1_000_000;
      if (megapixels > 67.11) return null; // 超限会被拒绝，不扣费
      return {
        credits: megapixels <= 4.19 ? 1.5 : megapixels <= 16.78 ? 4 : 12,
        tips: `输出约 ${Math.round(image.width * factor)}×${Math.round(image.height * factor)}`,
      };
    }
    default:
      return null;
  }
}

function formatQuote(quote: Quote | null): ProviderPrice | null {
  if (!quote || !Number.isFinite(quote.credits)) return null;
  const credits = Math.round(quote.credits * 100) / 100;
  const usd = credits * 0.005;
  return { price: `≈${credits} 积分（$${usd.toFixed(usd < 0.1 ? 3 : 2)}）`, tips: [quote.tips, priceTips].filter(Boolean).join("；") };
}

export default {
  id: "kieAi",
  label: "kie.ai",
  icon: "https://kie.ai/favicon.ico",
  version: "1.4.1",
  apiUrl: "https://kie.ai",
  readme: `## kie.ai

通过 [kie.ai](https://kie.ai) 的统一任务接口调用 Seedance、MAGI-2、Kling、Veo、Hailuo、Wan、Nano Banana、Seedream、GPT Image、Qwen、ElevenLabs 等模型，按 kie.ai 账号积分计费。

### 准备

1. 在 [kie.ai/api-key](https://kie.ai/api-key) 创建 API Key，填到本供应商设置；
2. 余额可在模型设置里查询，价格见 [kie.ai/pricing](https://kie.ai/pricing)，实际扣费以 kie.ai 后台记录为准；
3. 生成前显示的估价按 kie.ai 公开价格表写在供应商里（kie.ai 没有价格查询接口），涨价后需要更新；MAGI-2、Seedance 2.5 草稿、Draft 精修和自定义模型官方没有可推算的单价，不显示估价。

### 说明

- 参考图、视频、音频会先上传到 kie.ai 临时文件服务（24 小时后删除）；生成结果保留 14 天，Toonflow 会下载到工作区；
- Seedance 2.0 / 2.5 的首尾帧与多模态参考互斥：选了首尾帧就不能再带参考图 / 视频 / 音频；2.5 Flash 用首尾帧时比例固定为 adaptive；
- Seedance 2.5 草稿：在 Seedance 2.5 的模型参数里开启「草稿模式」先出 480p 草稿；满意后到 kie.ai 后台任务记录复制该任务 ID，填进「Seedance 2.5 Draft 精修」，选 1080p 或 4k 出成片（提示词不生效，时长沿用草稿，草稿 7 天内有效）；
- Seedream 5.0 Pro 的 1K / 2K、Lite 的 2K / 3K / 4K 对应 kie.ai 的 quality 档位；Seedream 5.5 的 3K 需要指定固定比例；
- Veo 3.1 参考图模式固定 8 秒，Quality 版不支持参考图；
- Kie 图片放大：放一张参考图，选 1x（原尺寸增强）/ 2x / 4x / 8x，输出不超过约 8192×8192；Kie 视频放大：放一个参考视频（≤60 秒、≤50MB，MP4/MOV/MKV），选 1080P / 2K / 4K，保持比例和原音轨。两者提示词不生效，但 Toonflow 要求填写，随便写即可；
- 每个模型都有「额外 input 参数（JSON）」，可补充 seed、nsfw_checker、camera_fixed 等字段，同名字段会覆盖；
- 「自定义 kie.ai 图片 / 视频模型」可填任意 Market 模型 ID（见 [docs.kie.ai](https://docs.kie.ai)）。通用字段按 prompt、image_urls、aspect_ratio、resolution、duration 传入，不对的字段用额外参数覆盖；
- kie.ai 限流为每 10 秒 20 个新任务。`,
  rules,
  models: [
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
        "auto",
        "1:1",
        "2:3",
        "3:2",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "nano-banana-edit",
      "label": "Nano Banana Edit",
      "type": "image",
      "mode": [
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "auto",
        "1:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "21:9"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "2:3",
        "3:2",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
        "auto",
        "1:1",
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "2:3",
        "3:2",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "2:3",
        "3:2",
        "21:9"
      ],
      "imageSizes": [
        "1K",
        "2K"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "2:3",
        "3:2",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
        "4:3",
        "3:4",
        "16:9",
        "9:16",
        "2:3",
        "3:2",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "gpt-image-2",
      "label": "GPT Image 2（图生图）",
      "type": "image",
      "mode": [
        "singleImage",
        "multiReference"
      ],
      "imageRatios": [
        "auto",
        "1:1",
        "3:2",
        "2:3",
        "4:3",
        "3:4",
        "5:4",
        "4:5",
        "16:9",
        "9:16",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "qwen-image-edit",
      "label": "Qwen Image Edit",
      "type": "image",
      "mode": [
        "singleImage"
      ],
      "imageRatios": [
        "1:1",
        "4:3",
        "16:9",
        "3:4",
        "9:16"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kie-image-upscale",
      "label": "Kie 图片放大",
      "type": "image",
      "mode": [
        "singleImage"
      ],
      "rules": [
        {
          "type": "select",
          "field": "upscaleFactor",
          "title": "放大倍数",
          "value": "2",
          "options": [
            {
              "label": "1x（原尺寸增强）",
              "value": "1"
            },
            {
              "label": "2x",
              "value": "2"
            },
            {
              "label": "4x",
              "value": "4"
            },
            {
              "label": "8x",
              "value": "8"
            }
          ]
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "custom-image",
      "label": "自定义 kie.ai 图片模型",
      "type": "image",
      "mode": [
        "text",
        "singleImage",
        "multiReference"
      ],
      "rules": [
        {
          "type": "input",
          "field": "kieModel",
          "title": "kie.ai 模型 ID",
          "value": "",
          "props": {
            "placeholder": "例如 wan/2-6-text-to-video、hailuo/02-text-to-video-pro"
          }
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
      "imageRatios": [
        "adaptive",
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9"
      ],
      "rules": [
        {
          "type": "select",
          "field": "draft",
          "title": "草稿模式",
          "value": "off",
          "options": [
            {
              "label": "关闭：直接出成片",
              "value": "off"
            },
            {
              "label": "开启：先出 480p 草稿（便宜），满意后用「Draft 精修」出高清",
              "value": "on"
            }
          ]
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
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
            "720p"
          ]
        }
      ],
      "imageRatios": [
        "adaptive",
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2.5-draft-refine",
      "label": "Seedance 2.5 Draft 精修",
      "type": "video",
      "mode": [
        "text"
      ],
      "durationResolutionMap": [
        {
          "duration": [],
          "resolution": [
            "1080p",
            "4k"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "draftTaskId",
          "title": "草稿任务 ID",
          "value": "",
          "props": {
            "placeholder": "Seedance 2.5 草稿模式生成的 kie.ai 任务 ID（7 天内有效），可在 kie.ai 后台任务记录里复制"
          }
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2",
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
      "imageRatios": [
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9",
        "adaptive"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2-fast",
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
            "720p"
          ]
        }
      ],
      "imageRatios": [
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9",
        "adaptive"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-2-mini",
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
            "720p"
          ]
        }
      ],
      "imageRatios": [
        "adaptive",
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "seedance-1-pro-i2v",
      "label": "Seedance 1.0 Pro（图生视频）",
      "type": "video",
      "mode": [
        "singleImage"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            5,
            10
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "magi-2",
      "label": "MAGI-2",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "endFrameOptional"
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
      "imageRatios": [
        "16:9",
        "9:16",
        "21:9",
        "4:3",
        "3:4",
        "1:1"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-3.0",
      "label": "Kling 3.0",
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
            "std",
            "pro",
            "4K"
          ]
        }
      ],
      "imageRatios": [
        "16:9",
        "9:16",
        "1:1"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kling-2.6-i2v",
      "label": "Kling 2.6（图生视频）",
      "type": "video",
      "audio": "optional",
      "mode": [
        "singleImage"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            5,
            10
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1-fast",
      "label": "Veo 3.1 Fast",
      "type": "video",
      "audio": true,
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
      "imageRatios": [
        "16:9",
        "9:16",
        "Auto"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1-quality",
      "label": "Veo 3.1 Quality",
      "type": "video",
      "audio": true,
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
            "1080p",
            "4k"
          ]
        }
      ],
      "imageRatios": [
        "16:9",
        "9:16",
        "Auto"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "veo-3.1-lite",
      "label": "Veo 3.1 Lite",
      "type": "video",
      "audio": true,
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
      "imageRatios": [
        "16:9",
        "9:16",
        "Auto"
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "hailuo-2.3-pro-i2v",
      "label": "Hailuo 2.3 Pro（图生视频）",
      "type": "video",
      "mode": [
        "singleImage"
      ],
      "durationResolutionMap": [
        {
          "duration": [
            6,
            10
          ],
          "resolution": [
            "768P"
          ]
        },
        {
          "duration": [
            6
          ],
          "resolution": [
            "1080P"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "wan-2.6-i2v",
      "label": "Wan 2.6（图生视频）",
      "type": "video",
      "mode": [
        "singleImage"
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "kie-video-upscale",
      "label": "Kie 视频放大",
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
            "1080P",
            "2K",
            "4K"
          ]
        }
      ],
      "rules": [
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "custom-video",
      "label": "自定义 kie.ai 视频模型",
      "type": "video",
      "audio": "optional",
      "mode": [
        "text",
        "singleImage",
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
            "480p",
            "720p",
            "1080p"
          ]
        }
      ],
      "imageRatios": [
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "1:1",
        "21:9"
      ],
      "rules": [
        {
          "type": "input",
          "field": "kieModel",
          "title": "kie.ai 模型 ID",
          "value": "",
          "props": {
            "placeholder": "例如 wan/2-6-text-to-video、hailuo/02-text-to-video-pro"
          }
        },
        {
          "type": "input",
          "field": "extraInput",
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    },
    {
      "id": "elevenlabs-tts-turbo-2.5",
      "label": "ElevenLabs TTS Turbo 2.5",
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
          "title": "额外 input 参数（JSON）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 3,
            "placeholder": "可选，合并进 input，同名字段覆盖，例如 {\"seed\": 42}"
          }
        }
      ]
    }
  ],
  async getPrice(request: ProviderPriceRequest): Promise<ProviderPrice | null> {
    if (request.type === "video") return formatQuote(videoQuote(request));
    if (request.type === "image") {
      const quote = imageQuote(request);
      // 放大固定一张；qwen 一个任务出 n 张、按张计费；其余按 n 拆成多个任务。
      const count = request.model === "kie-image-upscale" ? 1 : Math.min(Math.max(request.n ?? 1, 1), 4);
      return formatQuote(quote && { ...quote, credits: quote.credits * count });
    }
    if (request.model !== "elevenlabs-tts-turbo-2.5") return null;
    const text = String(request.text ?? request.prompt ?? "");
    return formatQuote({ credits: Math.max(text.length, 1) * 6 / 1000, tips: "按每 1000 字 6 积分估算（价格表里 ElevenLabs 的最低档）" });
  },
  async getBalance(): Promise<ProviderBalance> {
    const context = this as ProviderContext;
    const balance = Number(await call(context, `${cfg(context).baseUrl}/api/v1/chat/credit`));
    if (!Number.isFinite(balance)) throw new Error("kie.ai：余额查询未返回数值");
    return { balance, unit: "积分" };
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const build = imageBuilders[request.model];
    if (!build) throw new Error(`kie.ai：不支持的图片模型 ${request.model}`);
    const task = await build(request, uploader(context));
    const count = nativeBatchImageModels.has(request.model) ? 1 : Math.min(Math.max(request.n ?? 1, 1), 4);
    return runTasks(context, "image", Array.from({ length: count }, () => task), request.other);
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const build = videoBuilders[request.model];
    if (!build) throw new Error(`kie.ai：不支持的视频模型 ${request.model}`);
    return runTasks(context, "video", [await build(request, uploader(context))], request.other);
  },
  async generateAudio(request: AudioRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    if (request.model !== "elevenlabs-tts-turbo-2.5") throw new Error(`kie.ai：不支持的音频模型 ${request.model}`);
    const text = String(request.text ?? request.prompt ?? "").trim();
    if (!text) throw new Error("kie.ai：请填写要朗读的文本");
    if (text.length > 5000) throw new Error("kie.ai：ElevenLabs 单次最多 5000 字");
    const input: Input = {
      text,
      voice: request.voice || "EXAVITQu4vr4xnSDxMaL",
      ...(request.speed ? { speed: Math.min(Math.max(request.speed, 0.7), 1.2) } : {}),
      ...(request.language ? { language_code: request.language.split(/[-_]/)[0].toLowerCase() } : {}),
    };
    return runTasks(context, "audio", [{ model: "elevenlabs/text-to-speech-turbo-2-5", input }], request.other);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { mediaType, taskIds } = data;
    if (data.kind !== "kie" || !["image", "video", "audio"].includes(String(mediaType)) || !Array.isArray(taskIds) || !taskIds.length
      || !taskIds.every(id => typeof id === "string" && id)) {
      throw failed("任务恢复数据无效");
    }
    const type = mediaType as "image" | "video" | "audio";
    return (await Promise.all((taskIds as string[]).map(id => pollTask(context, id, type)))).flat();
  },
} satisfies ProviderDefinition<typeof rules>;
