// ZZAI（真真AI，https://www.zzai.app / https://api.seedance.nz）作为 Toonflow 媒体模型供应商。
// 统一使用 Bearer API Key 鉴权与 /v1/files/upload 参考素材上传；覆盖公开文档中的图片、视频、语音与音乐模型，
// 并支持 /api/usage/wallet/ 余额查询、/v1/*/generations/estimate 只读估价与断点恢复轮询。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "在 https://www.zzai.app/keys 创建 sk-xxxx" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://api.seedance.nz",
    props: { placeholder: "https://api.seedance.nz（只填到域名，不要加 /v1）" },
  },
] as const;

const version = "1.0.0";

type Input = Record<string, unknown>;
type MediaKind = "image" | "video" | "audio";
type EndpointKind = "video" | "videoGen" | "minimaxV2" | "image" | "midjourney" | "audio" | "music";
type Up = (input: MediaInput, mediaType: MediaKind) => Promise<string>;
type Task = { endpointKind: EndpointKind; path: string; body: Input; estimatePath?: string };
type RefStyle = "seedance" | "plain" | "pixverse" | "picture" | "klingImage" | "krea" | "muse";
type ReferencedVideoRequest = VideoRequest & {
  referenceOrder?: ({ type: "image" | "video" | "audio"; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};

const mimeExt: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-msvideo": "avi", "video/x-matroska": "mkv",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/flac": "flac", "audio/mp4": "m4a", "audio/ogg": "ogg",
};

const statusHints: Record<number, string> = {
  401: "API Key 无效或缺失",
  402: "余额不足，请到 zzai.app 充值",
  429: "请求频率超限或容量饱和，请稍后重试",
  503: "模型不可用或暂无可用通道",
};

function failed(message: string): Error {
  return Object.assign(new Error(`ZZAI：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function cfg(context: ProviderContext) {
  const apiKey = String(context.config.apiKey ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!apiKey) throw new Error("ZZAI：请先在供应商设置中填写 API Key");
  const rawBase = String(context.config.baseUrl ?? "").trim() || "https://api.seedance.nz";
  // 文档提醒：Base URL 只填到域名层，末尾多余的 / 或 /v1 自动规范化，避免出现 /v1/v1/... 404。
  const baseUrl = rawBase.replace(/\/+$/, "").replace(/\/v1$/i, "");
  return { apiKey, baseUrl };
}

function asObject(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function extractError(context: ProviderContext, status: number, text: string, body: unknown): string {
  if (status === 403 && /error code:\s*1010/i.test(text)) {
    return "入口安全防护拦截（error code: 1010），请检查网络或 User-Agent 配置";
  }
  const parsed = asObject(body);
  const errObj = asObject(parsed.error);
  const rawDetail = context.tool.errorMessage(errObj.message ?? parsed.message ?? parsed.msg ?? parsed.fail_reason ?? body)
    || context.tool.errorMessage(text.slice(0, 300));
  const hint = statusHints[status];
  if (hint && rawDetail && !rawDetail.includes(hint)) return `${hint}：${rawDetail}`;
  return rawDetail || hint || `HTTP ${status}`;
}

async function call<T = unknown>(context: ProviderContext, path: string, init: RequestInit = {}): Promise<{ data: T; taskIdHeader: string }> {
  const { apiKey, baseUrl } = cfg(context);
  const isBlob = init.body instanceof Blob;
  const response = await context.tool.fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": "Toonflow-ZZAI/1.0",
      ...(isBlob ? {} : { "Content-Type": "application/json" }),
      ...init.headers,
    },
  });
  const taskIdHeader = response.headers.get("X-Task-Id") ?? response.headers.get("x-task-id") ?? "";
  const text = await response.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { /* 非 JSON 正文 */ }
  const obj = asObject(body);
  const codeField = typeof obj.code === "number" ? obj.code : undefined;
  const bizFailed = obj.success === false || (codeField !== undefined && codeField >= 400 && codeField < 600);
  if (!response.ok || bizFailed) {
    const code = codeField ?? response.status;
    const detail = extractError(context, response.status, text, body);
    const taskHint = taskIdHeader ? `（任务 ID：${taskIdHeader}，远端可能已受理，请勿重复提交）` : "";
    throw Object.assign(
      new Error(`ZZAI：${detail}（${code}）${taskHint}`),
      { status: response.status, zzaiCode: code, ...(taskIdHeader ? { taskId: taskIdHeader } : {}) },
    );
  }
  return { data: body as T, taskIdHeader };
}

function bytesOf(input: MediaInput) {
  if (input.type === "binary") return { data: input.data, mimeType: input.mimeType };
  const value = input.type === "base64" ? input.data : input.url;
  const dataUrl = /^data:([^;,]+)[^,]*,/.exec(value);
  const raw = dataUrl ? value.slice(dataUrl[0].length) : value;
  return {
    data: new Uint8Array(Buffer.from(raw.replace(/\s/g, ""), "base64")),
    mimeType: dataUrl?.[1] || input.mimeType || "application/octet-stream",
  };
}

/** 上传本地参考素材至 /v1/files/upload 换取 24 小时直链；已是 HTTP(S) URL 直接透传。 */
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
  const { data: result } = await call<{ url?: string; data?: { url?: string } }>(context, "/v1/files/upload", {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
  });
  const url = result?.url ?? result?.data?.url;
  if (!url || !/^https?:\/\//i.test(url)) throw new Error("ZZAI：素材上传未返回有效 URL");
  return url;
}

const kindLabel: Record<MediaKind, string> = { image: "图片", video: "视频", audio: "音频" };

async function uploadAll(up: Up, items: MediaInput[] | undefined, mediaType: MediaKind, max: number): Promise<string[]> {
  const list = items ?? [];
  if (list.length > max) throw new Error(`ZZAI：该模型最多支持 ${max} 个${kindLabel[mediaType]}参考`);
  const urls: string[] = [];
  for (const item of list) urls.push(await up(item, mediaType));
  return urls;
}

function cleanPrompt(prompt: unknown, style: RefStyle = "seedance", counts: [number, number, number] = [0, 0, 0]): string {
  return String(prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, (marker: string, value: string, offset: number, source: string) => {
    let index = Number(value);
    // 后面紧跟字母数字时加空格，避免「Image 1」与「2个人」连成「Image 12个人」。
    const gap = /^\w/.test(source.slice(offset + marker.length)) ? " " : "";
    if (style === "klingImage") return `@Image${index}${gap}`;
    if (style === "krea") return `<image-${index}>`;
    for (const [pos, label] of (["Image", "Video", "Audio"] as const).entries()) {
      if (index > counts[pos]) { index -= counts[pos]; continue; }
      if (style === "seedance") return `@${label} ${index}${gap}`;
      if (style === "plain") return `${label} ${index}${gap}`;
      if (style === "muse") return `@${label}${index}${gap}`;
      // 文档要求 PixVerse 的素材名称后留空格。
      if (style === "pixverse") return `@${label.toLowerCase()}${index}${/^\S/.test(source.slice(offset + marker.length)) ? " " : ""}`;
      if (style === "picture") return `<${label === "Image" ? "Picture" : label} ${index}>`;
    }
    return `${style === "seedance" ? "@" : ""}Image ${value}${gap}`;
  }).trim();
}

/** 画布可交错连接各类素材；按 referenceOrder 把 {{ref N}} 换成首帧、尾帧、图片、视频、音频顺序的编号，再由 cleanPrompt 转换。 */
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

function extraInput(other?: Record<string, unknown>): Input {
  const raw = String(other?.extraInput ?? "").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Input;
  } catch { /* 下方统一报错 */ }
  throw new Error("ZZAI：额外参数须为合法 JSON 对象");
}

function mergePayload(base: Input, extra: Input): Input {
  if (!Object.keys(extra).length) return base;
  const merged: Input = { ...base, ...extra };
  if (base.metadata && typeof base.metadata === "object" && !Array.isArray(base.metadata)
    && extra.metadata && typeof extra.metadata === "object" && !Array.isArray(extra.metadata)) {
    merged.metadata = { ...(base.metadata as Input), ...(extra.metadata as Input) };
  }
  return merged;
}

function pixelsForKrea(ratio: string | undefined, size: string | undefined): string {
  const edge = String(size ?? "").toUpperCase() === "2K" ? 2048 : 1024;
  const [w, h] = ratio && /^\d+:\d+$/.test(ratio) ? ratio.split(":").map(Number) : [1, 1];
  const scale = edge / Math.sqrt(w * h);
  const clamp = (n: number) => Math.max(256, Math.min(4096, Math.round(n / 16) * 16));
  return `${clamp(w * scale)}*${clamp(h * scale)}`;
}

// ---------- 图片请求构造 ----------

async function buildImage(model: string, request: ImageRequest, up: Up): Promise<Task> {
  const ratio = request.ratio && request.ratio !== "auto" ? request.ratio : undefined;
  const sizeLower = request.size ? request.size.toLowerCase() : undefined;
  const sizeUpper = request.size ? request.size.toUpperCase() : undefined;
  const format = String(request.outputFormat ?? "").toLowerCase().replace("jpg", "jpeg");

  // Midjourney 独立端点
  if (model === "midjourney-imagine") {
    const prompt = cleanPrompt(request.prompt);
    if (!prompt) throw new Error("ZZAI：Midjourney Imagine 需要填写提示词");
    const images = await uploadAll(up, request.images, "image", 4);
    return {
      endpointKind: "midjourney",
      path: "/v1/midjourney/generations",
      estimatePath: "/v1/midjourney/generations/estimate",
      body: { prompt, ...(images.length ? { image_urls: images } : {}), ...(ratio ? { size: ratio } : {}) },
    };
  }
  if (model === "midjourney-blend") {
    const images = await uploadAll(up, request.images, "image", 4);
    if (images.length < 2) throw new Error("ZZAI：Midjourney Blend 需要 2–4 张参考图");
    return {
      endpointKind: "midjourney",
      path: "/v1/midjourney/generations/blend",
      estimatePath: "/v1/midjourney/generations/estimate",
      body: { image_urls: images, ...(ratio ? { size: ratio } : {}) },
    };
  }
  if (model === "midjourney-edits") {
    const prompt = cleanPrompt(request.prompt);
    const images = await uploadAll(up, request.images, "image", 4);
    if (!prompt || !images.length) throw new Error("ZZAI：Midjourney Edits 需要提示词与 1–4 张参考图");
    return {
      endpointKind: "midjourney",
      path: "/v1/midjourney/generations/edits",
      estimatePath: "/v1/midjourney/generations/estimate",
      body: { prompt, image_urls: images, ...(ratio ? { size: ratio } : {}) },
    };
  }

  const promptStyle: RefStyle = model.startsWith("kling-v4-") ? "klingImage"
    : model.startsWith("krea-v3-") ? "krea"
    : model === "minimax-h3-image" ? "picture"
    : "plain";
  const prompt = cleanPrompt(request.prompt, promptStyle);
  const body: Input = { model };
  const metadata: Input = {};
  const finish = (): Task => {
    if (Object.keys(metadata).length) body.metadata = metadata;
    return { endpointKind: "image", path: "/v1/image/generations", estimatePath: "/v1/image/generations/estimate", body };
  };

  // Seedream 国内 & Dola 海外
  if (/^(?:dola-)?seedream-/.test(model)) {
    if (model.endsWith("-layer-decomposition")) {
      const images = await uploadAll(up, request.images, "image", 1);
      if (!images.length) throw new Error(`ZZAI：${model} 需要恰好 1 张输入图片`);
      body.images = images;
      if (prompt) body.prompt = prompt;
      if (sizeLower) metadata.resolution = sizeLower;
      if (format === "jpeg" || format === "png") metadata.output_format = format;
      return finish();
    }
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model.endsWith("-i2i")) {
      const images = await uploadAll(up, request.images, "image", 10);
      if (!images.length) throw new Error(`ZZAI：${model} 需要 1–10 张参考图`);
      body.images = images;
    }
    if (sizeLower) metadata.resolution = sizeLower;
    if (format === "jpeg" || format === "png") metadata.output_format = format;
    return finish();
  }

  // Zhenzhen Image G2（仅 1k，支持 metadata.ratio，不支持 2k / output_format）
  if (model === "zhenzhen-image-g2-t2i" || model === "zhenzhen-image-g2-i2i") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model.endsWith("-i2i")) {
      const images = await uploadAll(up, request.images, "image", 10);
      if (!images.length) throw new Error(`ZZAI：${model} 需要参考图`);
      body.images = images;
    }
    metadata.resolution = "1k";
    if (ratio) metadata.ratio = ratio;
    return finish();
  }

  // GPT Image 2.6 / 2.5 / G v2
  if (/^zhenzhen-image-g-v2(?:\.[56])?-/.test(model)) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const maxRefs = model === "zhenzhen-image-g-v2.5-lowprice" ? 15 : 16;
    const images = await uploadAll(up, request.images, "image", maxRefs);
    if (images.length) body.images = images;
    if (sizeLower) body.resolution = sizeLower;
    if (ratio) body.size = ratio;
    if (request.quality && model !== "zhenzhen-image-g-v2-lowprice") body.quality = request.quality;
    if (["png", "jpeg", "webp"].includes(format) && model !== "zhenzhen-image-g-v2-lowprice") body.output_format = format;
    if (request.n && request.n > 1) {
      const maxN = model === "zhenzhen-image-g-v2-lowprice" ? 10 : model === "zhenzhen-image-g-v2.5-lowprice" ? 1 : 4;
      body.n = Math.min(request.n, maxN);
    }
    return finish();
  }

  // Nano Banana 3 图层拆分
  if (model.startsWith("zhenzhen-image-nb-3-layer-decomposition")) {
    const images = await uploadAll(up, request.images, "image", 1);
    if (!images.length) throw new Error(`ZZAI：${model} 需要 1 张输入图片`);
    body.images = images;
    if (prompt) body.prompt = prompt;
    if (sizeUpper === "1K" || sizeUpper === "2K" || sizeUpper === "4K") metadata.resolution = sizeUpper;
    if (ratio) metadata.aspect_ratio = ratio;
    return finish();
  }

  // Nano Banana 3
  if (model === "zhenzhen-image-nb-3" || model === "zhenzhen-image-nb-3-lowprice") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 14);
    if (images.length) body.images = images;
    if (ratio) body.aspect_ratio = ratio;
    if (sizeUpper) body.resolution = sizeUpper;
    return finish();
  }

  // Nano Banana 2 / 2.1 / Pro / Flash / Lite（注意文档明示 nb-2 不支持 output_format）
  if (model.startsWith("zhenzhen-image-nb-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 14);
    if (images.length) body.images = images;
    body.size = ratio ?? "auto";
    if (sizeLower) metadata.resolution = sizeLower;
    body.n = model === "zhenzhen-image-nb-2-lite" ? Math.min(Math.max(request.n ?? 1, 1), 4) : 1;
    return finish();
  }

  // Grok Image
  if (model.startsWith("zhenzhen-image-gk-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model.endsWith("-edit")) {
      const maxRefs = model === "zhenzhen-image-gk-v2-edit" ? 3 : 5;
      const images = await uploadAll(up, request.images, "image", maxRefs);
      if (!images.length) throw new Error(`ZZAI：${model} 需要 1–${maxRefs} 张参考图`);
      body.images = images;
      if (model === "zhenzhen-image-gk-v2-edit") {
        if (ratio) body.aspect_ratio = ratio;
        if (sizeLower === "1k" || sizeLower === "2k") body.resolution = sizeLower;
      }
    } else if (ratio) {
      body.size = ratio;
    }
    if (request.n && request.n > 1) body.n = Math.min(request.n, model === "zhenzhen-image-gk-v2" ? 12 : 10);
    return finish();
  }

  // Qwen Image 3.0 & 2.1
  if (model.startsWith("qwen-image-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const isI2i = model.endsWith("-i2i");
    const maxRefs = model.startsWith("qwen-image-3.0") ? (isI2i ? 3 : 0) : model === "qwen-image-global-2.1" ? 10 : 4;
    if (maxRefs > 0) {
      const images = await uploadAll(up, request.images, "image", maxRefs);
      if (isI2i && !images.length) throw new Error(`ZZAI：${model} 需要 1–3 张参考图`);
      if (images.length) body.images = images;
    }
    if (ratio) metadata.ratio = ratio;
    if (sizeLower) metadata.resolution = sizeLower;
    if (model.startsWith("qwen-image-3.0") && request.n && request.n > 1) body.n = Math.min(request.n, 4);
    return finish();
  }

  // FLUX 3.1 & 3 Image
  if (model === "flux-3.1-image" || model.startsWith("flux-3-image")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (!model.endsWith("-t2i")) {
      const images = await uploadAll(up, request.images, "image", 10);
      if (model.endsWith("-i2i") && !images.length) throw new Error(`ZZAI：${model} 需要 1–10 张参考图`);
      if (images.length) body.images = images;
    }
    if (ratio) body.aspect_ratio = ratio;
    if (sizeUpper) body.resolution = model === "flux-3.1-image" ? sizeUpper : sizeLower;
    if (model === "flux-3.1-image" && (request.quality === "low" || request.quality === "high")) body.quality = request.quality;
    if ((model === "flux-3.1-image" || model.includes("-klein-")) && (format === "jpeg" || format === "png")) body.output_format = format;
    return finish();
  }

  // Muse Image 2 & 1
  if (model === "zhenzhen-image-muse2" || model === "zhenzhen-image-muse") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", model === "zhenzhen-image-muse2" ? 10 : 9);
    if (images.length) body.images = images;
    if (model === "zhenzhen-image-muse2") {
      if (ratio) body.aspect_ratio = ratio;
      if (sizeUpper) body.resolution = sizeUpper;
    } else if (ratio) {
      body.size = ratio;
    }
    body.n = 1;
    return finish();
  }

  // MAI Image 2.6 / 2.7（仅 1k/2k；参考图编辑忽略尺寸参数）
  if (model.startsWith("mai-image-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 5);
    if (images.length) {
      body.images = images;
    } else {
      if (ratio) body.size = ratio;
      if (sizeLower === "1k" || sizeLower === "2k") body.resolution = sizeLower;
    }
    body.n = 1;
    return finish();
  }

  // Kling Image 4
  if (model === "kling-v4-image" || model === "kling-v4-long-image") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model === "kling-v4-image") {
      const images = await uploadAll(up, request.images, "image", 10);
      if (images.length) body.images = images;
      if (ratio) body.size = ratio;
      if (request.n && request.n > 1) body.n = Math.min(request.n, 9);
      if (sizeLower === "2k" || sizeLower === "4k") body.resolution = sizeLower;
    } else {
      const skill = String(request.other?.skill ?? "ecommerce").toLowerCase() === "webpage" ? "webpage" : "ecommerce";
      body.skill = skill;
      if (skill === "ecommerce") {
        const images = await uploadAll(up, request.images, "image", 3);
        if (!images.length) throw new Error("ZZAI：kling-v4-long-image（ecommerce）需要 1–3 张商品图");
        body.images = images;
        const length = String(request.other?.length ?? "medium").toLowerCase();
        if (length === "short" || length === "medium" || length === "long") body.length = length;
      } else if (request.images?.length) {
        const images = await uploadAll(up, request.images, "image", 2);
        body.image_with_roles = images.map((url, idx) => ({ url, role: idx === 0 ? "style" : "subject" }));
      }
      if (sizeLower === "1k" || sizeLower === "2k") body.resolution = sizeLower;
    }
    return finish();
  }

  // Ideogram 4.6 & Recraft V2 & HY 3.5
  if (model === "ideogram-v4.6" || model === "ideogram-v4.6-edit" || model === "zhenzhen-ideogram-4.6") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model !== "ideogram-v4.6") {
      const maxRefs = model === "zhenzhen-ideogram-4.6" ? 6 : 5;
      const images = await uploadAll(up, request.images, "image", maxRefs);
      if (model === "ideogram-v4.6-edit" && !images.length) throw new Error(`ZZAI：${model} 需要待编辑图片`);
      if (images.length) body.images = images;
      if (model === "ideogram-v4.6-edit" && request.mask) body.mask_url = await up(request.mask, "image");
    }
    if (model === "zhenzhen-ideogram-4.6") {
      if (ratio) metadata.ratio = ratio;
      if (sizeLower) metadata.resolution = sizeLower;
    } else {
      if (ratio) body.aspect_ratio = ratio;
      if (sizeLower) body.resolution = sizeLower;
      if (request.quality) body.quality = request.quality;
    }
    return finish();
  }
  if (model === "recraft-v2") {
    if (!prompt) throw new Error("ZZAI：recraft-v2 需要填写提示词");
    body.prompt = prompt;
    if (ratio) body.aspect_ratio = ratio;
    return finish();
  }
  if (model === "zhenzhen-image-hy-v3.5-preview") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 5);
    if (images.length) body.images = images;
    if (ratio) body.size = ratio;
    if (sizeUpper) body.resolution = sizeUpper;
    body.n = 1;
    return finish();
  }

  // Wan 2.7 Image
  if (model.startsWith("wan-2.7-global-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model.includes("-i2i")) {
      const images = await uploadAll(up, request.images, "image", 9);
      if (!images.length) throw new Error(`ZZAI：${model} 需要 1–9 张参考图`);
      body.images = images;
    }
    if (model.endsWith("-pro") && sizeLower) metadata.resolution = sizeLower;
    return finish();
  }

  // MiniMax H3 Image
  if (model === "minimax-h3-image") {
    if (!prompt) throw new Error("ZZAI：minimax-h3-image 需要填写提示词");
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 16);
    if (images.length) body.images = images;
    if (ratio) metadata.ratio = ratio;
    if (sizeLower) metadata.resolution = sizeLower;
    if (format === "jpeg" || format === "png" || format === "webp") metadata.output_format = format;
    return finish();
  }

  // MOSS / Z-Image / Anima
  if (model.startsWith("moss-image") || model.startsWith("comfyui-moss-") || model === "z-image-t2i" || model.startsWith("Anima-")) {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (ratio) metadata.ratio = ratio;
    if ((model === "moss-image-jc" || model === "comfyui-moss-krea2" || model === "comfyui-moss-guanlan") && sizeLower) {
      metadata.resolution = sizeLower;
    }
    return finish();
  }

  // Krea V3
  if (model === "krea-v3-t2i" || model === "krea-v3-i2i") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (model === "krea-v3-i2i") {
      const images = await uploadAll(up, request.images, "image", 8);
      if (!images.length) throw new Error("ZZAI：krea-v3-i2i 需要 1–8 张参考图");
      body.images = images;
    }
    if (ratio || request.size) body.size = pixelsForKrea(ratio, request.size);
    if (format === "jpeg" || format === "png" || format === "webp") body.output_format = format;
    return finish();
  }

  // VOSR2 / ComfyUI 单图或多图图像工具（严格按文档区分是否接受 prompt）
  const noPromptSingleImageTools = new Set([
    "vosr2-image-upscale", "comfyui-anime-to-photo", "comfyui-ben3-background-removal",
    "comfyui-wonder-3.5", "comfyui-kandinsky-imagesr-2",
  ]);
  if (noPromptSingleImageTools.has(model)) {
    const images = await uploadAll(up, request.images, "image", 1);
    if (!images.length) throw new Error(`ZZAI：${model} 需要恰好 1 张输入图片`);
    body.images = images;
    if ((model === "comfyui-wonder-3.5" || model === "comfyui-kandinsky-imagesr-2") && (sizeLower === "2k" || sizeLower === "4k")) {
      metadata.resolution = sizeLower;
    }
    return finish();
  }
  if (model === "comfyui-flux-2-klein-inpaint" || model === "comfyui-rmbg3-background-removal") {
    const images = await uploadAll(up, request.images, "image", 1);
    if (!images.length) throw new Error(`ZZAI：${model} 需要恰好 1 张输入图片`);
    if (model === "comfyui-flux-2-klein-inpaint" && !prompt) throw new Error("ZZAI：comfyui-flux-2-klein-inpaint 需要填写重绘提示词");
    body.images = images;
    if (prompt) body.prompt = prompt;
    return finish();
  }
  if (model === "comfyui-character-card") {
    const images = await uploadAll(up, request.images, "image", 6);
    if (!images.length) throw new Error("ZZAI：comfyui-character-card 需要 1–6 张角色图片");
    body.images = images;
    return finish();
  }
  if (model === "comfyui-qwen-2511-tryon") {
    const images = await uploadAll(up, request.images, "image", 2);
    if (images.length < 2) throw new Error("ZZAI：comfyui-qwen-2511-tryon 需要 2 张输入图片（人物照 + 服装图）");
    body.images = images;
    if (prompt) body.prompt = prompt;
    return finish();
  }
  throw new Error(`ZZAI：不支持的图片模型 ${model}`);
}

// ---------- 视频请求构造 ----------

async function buildVideo(model: string, input: ReferencedVideoRequest, up: Up): Promise<Task> {
  const request = { ...input, prompt: orderedPrompt(input) };
  const ratio = request.ratio && request.ratio !== "auto" && request.ratio !== "adaptive" ? request.ratio : undefined;

  // 1. MiniMax-H3（独立 V2 接口）
  if (model === "MiniMax-H3") {
    const content: Input[] = [];
    const first = request.firstFrame ? await up(request.firstFrame, "image") : undefined;
    const last = request.lastFrame ? await up(request.lastFrame, "image") : undefined;
    const images = await uploadAll(up, request.images, "image", 9);
    const videos = await uploadAll(up, request.videos, "video", 3);
    const audios = await uploadAll(up, request.audios, "audio", 4);
    const prompt = cleanPrompt(request.prompt, "plain", [images.length, videos.length, audios.length]);
    if (!prompt) throw new Error("ZZAI：MiniMax-H3 需要填写提示词");
    content.push({ type: "text", text: prompt });
    if (first) content.push({ type: "image_url", image_url: { url: first }, role: "first_frame" });
    if (last) content.push({ type: "image_url", image_url: { url: last }, role: "last_frame" });
    for (const url of images) content.push({ type: "image_url", image_url: { url }, role: "reference_image" });
    for (const url of videos) content.push({ type: "video_url", video_url: { url }, role: "reference_video" });
    for (const url of audios) content.push({ type: "audio_url", audio_url: { url }, role: "reference_audio" });
    const hasMedia = !!(first || last || images.length || videos.length || audios.length);
    return {
      endpointKind: "minimaxV2",
      path: "/v2/video_generation",
      body: {
        model: "MiniMax-H3",
        content,
        resolution: request.resolution || "768P",
        duration: request.duration ?? 5,
        ratio: ratio ?? (hasMedia ? "adaptive" : "16:9"),
      },
    };
  }

  // 2. Midjourney Video（图生视频）
  if (model === "midjourney-video") {
    const firstInput = request.firstFrame ?? request.images?.[0];
    if (!firstInput) throw new Error("ZZAI：midjourney-video 需要首帧图片");
    const first = await up(firstInput, "image");
    const last = request.lastFrame ? await up(request.lastFrame, "image") : undefined;
    const prompt = cleanPrompt(request.prompt, "plain");
    return {
      endpointKind: "midjourney",
      path: "/v1/midjourney/generations/video",
      estimatePath: "/v1/midjourney/generations/estimate",
      body: {
        image_urls: [first],
        ...(last ? { end_url: last } : {}),
        ...(prompt ? { prompt } : {}),
        video_type: request.resolution?.toLowerCase() === "720p" ? "vid_1.1_i2v_720" : "vid_1.1_i2v_480",
      },
    };
  }

  // 通用视频参数
  if (model === "kling-elements-advanced") throw new Error("ZZAI：kling-elements-advanced 为主体创建接口，不生成视频");
  const isVideoGenPath = model === "comfyui-miaoshou-segment-video" || model === "volc-subtitle-erase"
    || model === "heygen-avatar-6" || model === "heygen-avatar-6-turbo"
    || model === "kling-v4-t2v" || model === "kling-v4-i2v" || model === "kling-v4-omni" || model === "kling-v4-flash"
    || model === "doubao-seed-audio-1.5-video-dubbing" || model === "dola-seed-audio-1.5-video-dubbing";
  const endpointKind: EndpointKind = isVideoGenPath ? "videoGen" : "video";
  const path = isVideoGenPath ? "/v1/video/generations" : "/v1/videos";
  const body: Input = { model };
  const metadata: Input = {};
  // 供自行组装请求的模型换算引用编号，避免把视频、音频引用写成图片。
  const refCounts: [number, number, number] = [
    (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0) + (request.images?.length ?? 0), request.videos?.length ?? 0, request.audios?.length ?? 0,
  ];
  const finish = (): Task => {
    if (Object.keys(metadata).length) body.metadata = metadata;
    return { endpointKind, path, estimatePath: "/v1/video/generations/estimate", body };
  };

  // 3. HeyGen Avatar 6 / Turbo（不支持 seconds、seed、ratio；必填 1 段音频 + 至少 1 张图或 1 段视频）
  if (model === "heygen-avatar-6" || model === "heygen-avatar-6-turbo") {
    const images = await uploadAll(up, request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : request.images, "image", 1);
    const videos = await uploadAll(up, request.videos, "video", 1);
    const audios = await uploadAll(up, request.audios, "audio", 1);
    if (!images.length && !videos.length) throw new Error(`ZZAI：${model} 至少需要 1 张人物照片或 1 段人物视频`);
    if (!audios.length) throw new Error(`ZZAI：${model} 需要恰好 1 段驱动语音`);
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (prompt) body.prompt = prompt;
    if (images.length) body.images = images;
    if (videos.length) metadata.video_url = videos[0];
    metadata.audio_urls = audios;
    const res = request.resolution?.toLowerCase();
    if (res === "1080p" || res === "2k") metadata.resolution = res;
    return finish();
  }

  // 4. Kling 4.0 新系列（t2v / i2v / omni 使用 image_urls / video_urls；flash 使用顶层 resolution / aspect_ratio）
  if (model === "kling-v4-t2v" || model === "kling-v4-i2v" || model === "kling-v4-omni") {
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (request.audios?.length) throw new Error(`ZZAI：${model} 不直接接收音频 URL，音色请通过 extraInput 传入 metadata.voiceIds`);
    if (model === "kling-v4-t2v") {
      if (request.images?.length || request.firstFrame || request.lastFrame || request.videos?.length) {
        throw new Error("ZZAI：kling-v4-t2v 仅支持文生视频，不接受图片或视频输入");
      }
      if (ratio) {
        if (!["21:9", "16:9", "1:1", "9:16"].includes(ratio)) throw new Error(`ZZAI：kling-v4-t2v 仅支持 21:9/16:9/1:1/9:16 比例`);
        metadata.ratio = ratio;
      }
    } else if (model === "kling-v4-i2v") {
      if (request.videos?.length) throw new Error("ZZAI：kling-v4-i2v 不支持视频输入");
      const rawFrames = [request.firstFrame, request.lastFrame].filter((item): item is MediaInput => !!item);
      const frameInputs = rawFrames.length ? rawFrames : (request.images ?? []);
      const imageUrls = await uploadAll(up, frameInputs, "image", 2);
      if (!imageUrls.length) throw new Error("ZZAI：kling-v4-i2v 需要 1–2 张首尾帧图片");
      body.image_urls = imageUrls;
      // 文档明示：kling-v4-i2v 不传比例
    } else {
      const rawImgs = [request.firstFrame, request.lastFrame, ...(request.images ?? [])].filter((item): item is MediaInput => !!item);
      const imageUrls = await uploadAll(up, rawImgs, "image", 10);
      const videoUrls = await uploadAll(up, request.videos, "video", 5);
      if (imageUrls.length) body.image_urls = imageUrls;
      if (videoUrls.length) body.video_urls = videoUrls;
      if (request.ratio === "adaptive") {
        metadata.ratio = "adaptive";
      } else if (ratio) {
        if (!["21:9", "16:9", "1:1", "9:16"].includes(ratio)) throw new Error("ZZAI：kling-v4-omni 仅支持 21:9/16:9/1:1/9:16/adaptive 比例");
        metadata.ratio = ratio;
      }
    }
    if (request.duration) {
      if (request.duration < 3 || request.duration > 30) throw new Error(`ZZAI：${model} 时长须为 3–30 秒`);
      body.seconds = String(Math.round(request.duration));
    }
    if (request.resolution) {
      const res = request.resolution.toLowerCase();
      if (res !== "720p" && res !== "1080p") throw new Error(`ZZAI：${model} 仅支持 720p / 1080p`);
      metadata.resolution = res;
    }
    return finish();
  }
  if (model === "kling-v4-flash") {
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (!prompt) throw new Error("ZZAI：kling-v4-flash 需要填写提示词");
    body.prompt = prompt;
    const rawImgs = request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : (request.images ?? []);
    const images = await uploadAll(up, rawImgs, "image", 10);
    const videos = await uploadAll(up, request.videos, "video", 5);
    if (images.length) body.images = images;
    if (videos.length) metadata.video_url = videos;
    if (request.duration) {
      if (request.duration < 3 || request.duration > 20) throw new Error("ZZAI：kling-v4-flash 时长须为 3–20 秒");
      body.seconds = String(Math.round(request.duration));
    }
    body.resolution = "720p";
    if (ratio) {
      if (!["16:9", "9:16", "1:1", "21:9"].includes(ratio)) throw new Error("ZZAI：kling-v4-flash 仅支持 16:9/9:16/1:1/21:9 比例");
      body.aspect_ratio = ratio;
    }
    return finish();
  }

  // 5. 纯视频工具 / 超分 / 去字幕 / 深度 / 翻配（严格按文档不发未支持字段）
  if (model === "zhenzhen-upscaler") {
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!video) throw new Error("ZZAI：zhenzhen-upscaler 需要 1 段输入视频");
    body.prompt = cleanPrompt(request.prompt) || "upscale";
    if (request.resolution) metadata.resolution = request.resolution.toLowerCase();
    metadata.content = [{ type: "video_url", video_url: { url: video } }];
    return finish();
  }
  if (model === "doubao-seed-audio-1.5-video-dubbing" || model === "dola-seed-audio-1.5-video-dubbing") {
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!video) throw new Error(`ZZAI：${model} 需要 1 段输入视频`);
    metadata.video_url = video;
    metadata.target_language = String(request.other?.targetLanguage ?? "en").trim() || "en";
    return finish();
  }
  if (model === "Topaz-Upscale-LowPirce") {
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!video) throw new Error("ZZAI：Topaz-Upscale-LowPirce 需要 1 段输入视频");
    metadata.video_url = [video];
    if (request.resolution) {
      const normalized = request.resolution.toLowerCase();
      metadata.resolution = normalized === "2k" ? "2K" : normalized === "4k" ? "4K" : normalized;
    }
    return finish();
  }
  if (["FlashVSR_video_upscale", "vosr2-video-upscale", "ltx-subtitle-watermark-remove",
    "aliyun-video-superres", "comfyui-flashvsr-plus-2k", "comfyui-relayvsr-x2", "volc-subtitle-erase",
    "comfyui-miaoshou-segment-video", "comfyui-depthcrafter"].includes(model)) {
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!video) throw new Error(`ZZAI：${model} 需要 1 段输入视频`);
    metadata.video_url = model === "volc-subtitle-erase" ? video : [video];
    return finish();
  }

  // 6. Animate / ComfyUI 动作迁移、音频驱动与续写工作流（独立字段契约，不用 seconds）
  if (model === "animate-motion-transfer") {
    const [img] = await uploadAll(up, request.firstFrame ? [request.firstFrame] : request.images, "image", 1);
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!img || !video) throw new Error("ZZAI：animate-motion-transfer 需要 1 张角色图和 1 段动作视频");
    body.images = [img];
    metadata.video_url = [video];
    if (request.resolution) metadata.resolution = request.resolution.toLowerCase();
    if (ratio) metadata.ratio = ratio;
    return finish();
  }
  if (model === "comfyui-wan-animate-dance" || model === "comfyui-wan-animate-motion" || model === "comfyui-h3-character-swap") {
    const maxImgs = model === "comfyui-wan-animate-dance" ? 1 : 2;
    const images = await uploadAll(up, request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : request.images, "image", maxImgs);
    const [video] = await uploadAll(up, request.videos, "video", 1);
    if (!images.length || !video) throw new Error(`ZZAI：${model} 需要角色图与 1 段源视频`);
    body.images = images;
    metadata.video_url = [video];
    if (model === "comfyui-wan-animate-motion" || model === "comfyui-h3-character-swap") {
      const extraMeta = asObject(extraInput(request.other).metadata);
      const refRes = Number(extraMeta.reference_resolution);
      const maxCap = model === "comfyui-wan-animate-motion" && (refRes === 320 || refRes === 480) ? 1080 : 720;
      const rawCap = request.other?.frame_load_cap;
      const cap = rawCap === undefined || rawCap === null || rawCap === "" ? 120 : Number(rawCap);
      if (!Number.isInteger(cap) || cap < 24 || cap > maxCap) {
        throw new Error(`ZZAI：${model} 的 frame_load_cap 须为 24–${maxCap} 的整数`);
      }
      metadata.frame_load_cap = cap;
    }
    return finish();
  }
  if (model === "comfyui-h3-selflift-avatar" || model === "comfyui-h3-selflift-dual" || model === "comfyui-h3-selflift-mv") {
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    const needImgs = model === "comfyui-h3-selflift-mv" ? 3 : 1;
    const images = await uploadAll(up, request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : request.images, "image", needImgs);
    if (images.length < needImgs) throw new Error(`ZZAI：${model} 需要 ${needImgs} 张参考图`);
    body.prompt = prompt;
    body.images = images;
    if (model !== "comfyui-h3-selflift-dual") {
      const [audio] = await uploadAll(up, request.audios, "audio", 1);
      if (!audio) throw new Error(`ZZAI：${model} 需要 1 段 WAV 音频`);
      metadata.audio_url = [audio];
    }
    return finish();
  }
  if (model === "comfyui-h3-audio" || model === "comfyui-h3-selflift-scene") {
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    const maxImgs = model === "comfyui-h3-audio" ? 9 : 2;
    const images = await uploadAll(up, request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : request.images, "image", maxImgs);
    const [audio] = await uploadAll(up, request.audios, "audio", 1);
    if (!images.length || !audio) throw new Error(`ZZAI：${model} 需要参考图与 1 段 WAV 音频`);
    body.prompt = prompt;
    body.images = images;
    metadata.audio_url = [audio];
    const maxDur = model === "comfyui-h3-audio" ? 15 : 14;
    if (request.duration) {
      metadata.start_time = 0;
      metadata.end_time = Math.min(Math.max(Math.round(request.duration), 1), maxDur);
    }
    if (request.resolution) metadata.resolution = request.resolution;
    if (ratio) metadata.ratio = ratio;
    return finish();
  }
  if (model === "comfyui-h3-continue" || model === "comfyui-h3-person-swap") {
    const prompt = cleanPrompt(request.prompt, "plain", refCounts);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    const images = await uploadAll(up, request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : request.images, "image", 9);
    if (!images.length) throw new Error(`ZZAI：${model} 至少需要 1 张参考图`);
    const videos = await uploadAll(up, request.videos, "video", model === "comfyui-h3-continue" ? 4 : 2);
    if (model === "comfyui-h3-person-swap" && !videos.length) throw new Error("ZZAI：comfyui-h3-person-swap 需要源视频");
    body.prompt = prompt;
    body.images = images;
    if (videos.length) metadata.video_url = videos;
    if (model === "comfyui-h3-continue") {
      const audios = await uploadAll(up, request.audios, "audio", 3);
      if (audios.length) metadata.audio_url = audios;
      if (ratio) metadata.ratio = ratio;
    }
    if (request.duration) metadata.duration_seconds = Math.round(request.duration);
    if (request.resolution) metadata.resolution = request.resolution;
    return finish();
  }

  // 7. Muse Video 2 & 1（顶层 aspect_ratio / duration / resolution；Muse 1 不支持视音频）
  if (model === "zhenzhen-video-muse2" || model === "zhenzhen-video-muse") {
    const isMuse2 = model === "zhenzhen-video-muse2";
    if (!isMuse2 && (request.videos?.length || request.audios?.length)) {
      throw new Error("ZZAI：zhenzhen-video-muse 不支持视频或音频参考");
    }
    const imageInputs = request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : (request.images ?? []);
    const videoOnly = !!request.videos?.length && !imageInputs.length && !request.audios?.length;
    const usage = isMuse2 ? String(request.other?.generationType ?? "auto") : "auto";
    if (usage === "extend" && !videoOnly) throw new Error("ZZAI：Muse Video 2 续拍只能连接 1 段视频，不能同时连接图片或音频");
    // 自动：只有一段视频时续拍；要改片或借用动作，须把“视频用途”选为参考。
    const extending = usage === "extend" || (usage !== "reference" && videoOnly);
    const referencing = !extending && (!!request.videos?.length || !!request.audios?.length || imageInputs.length > 1
      || (!!imageInputs.length && (usage === "reference" || Array.isArray(request.mode))));
    // 文档只允许纯文字生成超过 30 秒，单图首帧同样受限。
    if (isMuse2 && (extending || referencing || imageInputs.length) && request.duration && request.duration > 30) {
      throw new Error("ZZAI：Muse Video 2 使用图片、视频或音频时，时长须为 4–30 秒");
    }
    const imageBytes = imageInputs.reduce((total, item) =>
      total + (item.type === "url" && /^https?:\/\//i.test(item.url) ? 0 : bytesOf(item).data.byteLength), 0);
    if (imageBytes > 11 * 1024 * 1024) {
      throw new Error(`ZZAI：${model} 的参考图合计不能超过 11 MiB，当前约 ${(imageBytes / 1024 / 1024).toFixed(1)} MiB，请先压缩图片`);
    }
    const images = await uploadAll(up, imageInputs, "image", isMuse2 ? 20 : 9);
    const videos = await uploadAll(up, request.videos, "video", 1);
    const audios = await uploadAll(up, request.audios, "audio", 1);
    const prompt = cleanPrompt(request.prompt, isMuse2 ? "muse" : "plain", [images.length, videos.length, audios.length]);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (images.length) body.images = images;
    if (videos.length) metadata.video_url = videos;
    if (audios.length) metadata.audio_urls = audios;
    if (isMuse2 && (extending || referencing)) body.generation_type = extending ? "extend" : "reference";
    if (ratio) body.aspect_ratio = ratio;
    if (request.duration) body.duration = Math.round(request.duration);
    if (request.resolution) body.resolution = request.resolution.toLowerCase();
    return finish();
  }

  // 8. Seedance（2.6 / 2.5 / 2.0，multi / lowprice 使用 metadata.content）
  const isSeedance = model.startsWith("seedance-");
  const usesMetadataContent = isSeedance && (model.endsWith("-multi") || model.endsWith("-lowprice"));
  if (usesMetadataContent) {
    const isFlash = model.includes("-flash-");
    const is20 = model.startsWith("seedance-2.0-");
    if (model === "seedance-2.5-lowprice" && request.videos?.length) {
      throw new Error("ZZAI：seedance-2.5-lowprice 不支持视频参考");
    }
    const maxImages = is20 ? 9 : isFlash ? 10 : 30;
    const maxVideos = model === "seedance-2.5-lowprice" ? 0 : is20 ? 3 : isFlash ? 5 : 10;
    const maxAudios = is20 ? 3 : isFlash ? 5 : 10;
    const images = await uploadAll(up, request.images, "image", maxImages);
    const videos = await uploadAll(up, request.videos, "video", maxVideos);
    const audios = await uploadAll(up, request.audios, "audio", maxAudios);
    const prompt = cleanPrompt(request.prompt, "seedance", [images.length, videos.length, audios.length]);
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    if (request.duration) body.seconds = String(request.duration);
    if (request.resolution) metadata.resolution = request.resolution;
    if (ratio) metadata.ratio = ratio;
    if (typeof request.generateAudio === "boolean") metadata.generate_audio = request.generateAudio;
    const content: Input[] = [
      ...images.map(url => ({ type: "image_url", image_url: { url } })),
      ...videos.map(url => ({ type: "video_url", video_url: { url } })),
      ...audios.map(url => ({ type: "audio_url", audio_url: { url } })),
    ];
    if (model.endsWith("-multi") && !content.length) throw new Error(`ZZAI：${model} 至少需要 1 个参考素材`);
    if (content.length) metadata.content = content;
    return finish();
  }

  // 9. Zhenzhen Omni Video / Veo 3.1 系列
  if (model === "zhenzhen-video-v31-lite" || model === "zhenzhen-video-v31-quality" || model === "zhenzhen-video-v31-fast") {
    const prompt = cleanPrompt(request.prompt, "plain");
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    body.prompt = prompt;
    const frames = [request.firstFrame, request.lastFrame].filter((item): item is MediaInput => !!item);
    const allImages = frames.length ? frames : (request.images ?? []);
    if (model === "zhenzhen-video-v31-lite" && allImages.length) throw new Error("ZZAI：zhenzhen-video-v31-lite 仅支持文生视频，不支持传入图片");
    if (model === "zhenzhen-video-v31-quality" && (Array.isArray(request.mode) || allImages.length > 2)) {
      throw new Error("ZZAI：zhenzhen-video-v31-quality 不支持参考图模式（最多首尾帧 2 张）");
    }
    if (allImages.length) {
      const uploadedImages = await uploadAll(up, allImages, "image", model === "zhenzhen-video-v31-fast" ? 3 : 2);
      body.images = uploadedImages;
      if (model === "zhenzhen-video-v31-fast" && (Array.isArray(request.mode) || uploadedImages.length === 3)) {
        metadata.type = "reference";
      }
    }
    body.seconds = "8";
    if (request.resolution) metadata.resolution = request.resolution.toLowerCase();
    if (ratio) metadata.ratio = ratio;
    return finish();
  }
  if (model.startsWith("zhenzhen-video-g-omni-")) {
    const isFlashOrig = model === "zhenzhen-video-g-omni-flash";
    const is12 = model === "zhenzhen-video-g-omni-1.2-flash-lowprice";
    const videos = await uploadAll(up, request.videos, "video", 1);
    const maxImgs = isFlashOrig ? 16 : is12 ? (videos.length ? 5 : 7) : 3;
    const rawImgs = request.firstFrame ? [request.firstFrame, ...(request.images ?? [])] : (request.images ?? []);
    const images = await uploadAll(up, rawImgs, "image", maxImgs);
    const prompt = cleanPrompt(request.prompt, "plain", [images.length, videos.length, 0]);
    if (!isFlashOrig && !prompt) throw new Error(`ZZAI：${model} 需要填写提示词`);
    if (prompt) body.prompt = prompt;
    if (images.length) body.images = images;
    if (videos.length) metadata.video_url = videos[0];
    if (isFlashOrig) {
      // 原版 Omni Flash 时长不可指定，resolution 固定 720p 与 ratio 均位于 metadata
      metadata.resolution = "720p";
      if (ratio) metadata.ratio = ratio;
    } else {
      if (is12) {
        body.generation_type = videos.length ? "edit"
          : !images.length ? "text_to_video"
          : (images.length === 1 && !Array.isArray(request.mode)) ? "image_to_video"
          : "reference";
      } else if (Array.isArray(request.mode) && images.length && !videos.length) {
        body.generation_type = "reference";
      }
      if (!videos.length && request.duration) body.seconds = String(request.duration);
      body.resolution = is12 ? "720p" : (request.resolution?.toLowerCase() || "720p");
      if (ratio) body.aspect_ratio = ratio;
    }
    return finish();
  }

  // 10. 其余所有标准 /v1/videos 模型（Seedance t2v/i2v、HappyWan、Wan 3.0/2.7、HappyHorse、Hailuo、MiniMax H3 ComfyUI/OW、Kling 4.5/3/O3、Vidu、FLUX、MAGI-2、PixVerse、Vivix）
  const isPictureStyle = model.startsWith("minimax-h3-comfyui-") || model === "minimax-h3-turbo/se-tudou-drama";
  const isPixverse = model === "pixverse-v7";
  const refStyle: RefStyle = isPictureStyle ? "picture" : isPixverse ? "pixverse" : isSeedance ? "seedance" : model === "magi-2-per-task" ? "muse" : "plain";

  // 文档明示不支持视频输入的模型拦截
  const noVideoModels = new Set([
    "minimax-h3-comfyui-max", "minimax-h3-comfyui-max-10020", "minimax-h3-comfyui-max-10021",
    "minimax-h3-comfyui-max-10020-token", "minimax-h3-comfyui-ref-768p", "minimax-h3-comfyui-turbo-1mp",
    "minimax-h3-comfyui-wuxia-1440p", "minimax-h3-turbo/se-tudou-drama",
    "minimax-h3-comfyui-digital-human", "minimax-h3-comfyui-digital-human-token",
  ]);
  if (noVideoModels.has(model) && request.videos?.length) {
    throw new Error(`ZZAI：${model} 不支持参考视频输入`);
  }

  // 比例与输入禁区校验
  if ((model.startsWith("wan-3.0-") || model === "minimax-h3-comfyui-wenxi") && ratio === "21:9") {
    throw new Error(`ZZAI：${model} 暂不支持 21:9 比例`);
  }
  if (model === "flux-3.1-video" && request.lastFrame) {
    throw new Error("ZZAI：flux-3.1-video 不支持尾帧输入");
  }

  const hasExplicitFrames = !!(request.firstFrame || request.lastFrame);
  const frameMode = hasExplicitFrames || (typeof request.mode === "string" && request.mode !== "text" && !!request.images?.length);
  const frameInputs = hasExplicitFrames
    ? [request.firstFrame, request.lastFrame].filter((item): item is MediaInput => !!item)
    : frameMode ? (request.images ?? []).slice(0, 2) : [];
  const refImageInputs = frameMode ? [] : (request.images ?? []);
  const images = await uploadAll(up, frameMode ? frameInputs : refImageInputs, "image", 50);
  const videos = await uploadAll(up, request.videos, "video", 10);
  const audios = await uploadAll(up, request.audios, "audio", 10);
  if (model === "flux-3.1-video" && images.length + videos.length + audios.length > 8) {
    throw new Error("ZZAI：flux-3.1-video 图片、视频、音频合计最多 8 项");
  }
  const mustHaveImages = new Set([
    "minimax-h3-comfyui-max-10020-token", "minimax-h3-comfyui-max-10021-token", "minimax-h3-comfyui-wuxia-1440p",
    "minimax-h3-comfyui-digital-human", "minimax-h3-comfyui-digital-human-token",
    "minimax-h3-comfyui-charswap", "minimax-h3-comfyui-charswap-token", "minimax-h3-comfyui-charswap-fast-token",
  ]);
  if (mustHaveImages.has(model) && !images.length) {
    throw new Error(`ZZAI：${model} 必须提供参考图片`);
  }

  const prompt = cleanPrompt(request.prompt, refStyle, [images.length, videos.length, audios.length]);
  const isKlingMotion = model.startsWith("kling-v3.0-") && model.endsWith("-motion");
  const promptForbidden = model === "minimax-h3-comfyui-charswap-fast-token";
  const promptOptional = model.endsWith("-i2v") || isKlingMotion || promptForbidden;
  if (!prompt && !promptOptional) throw new Error(`ZZAI：${model} 需要填写提示词`);
  if (prompt && !promptForbidden) body.prompt = prompt;

  if (images.length) body.images = images;
  if (videos.length) {
    const singleVideo = model.startsWith("kling-") || model.startsWith("flux-3-video-");
    metadata.video_url = singleVideo ? videos[0] : videos;
  }
  if (audios.length) {
    const usesSingularAudio = model === "wan-2.7-spicy-i2v" || model === "hailuo-h3-multi" || model === "hailuo-h3-global-multi";
    if (usesSingularAudio) metadata.audio_url = model === "wan-2.7-spicy-i2v" ? audios[0] : audios;
    else metadata.audio_urls = audios;
  }

  // 模式标记（Kling 4.5 / PixVerse V7 / FLUX 3.1 / Vivix W1.2）
  if (model === "kling-v4.5-preview-i2v" && images.length) {
    metadata.generation_type = !hasExplicitFrames && (Array.isArray(request.mode) || images.length > 2) ? "reference" : "frame";
  } else if (model === "pixverse-v7" && !hasExplicitFrames && Array.isArray(request.mode) && images.length) {
    metadata.generation_type = "reference";
  } else if ((model === "flux-3.1-video" || model.startsWith("vivix-w1.2-")) && !hasExplicitFrames && Array.isArray(request.mode) && (images.length || videos.length || audios.length)) {
    metadata.generation_type = "reference";
  }

  // Kling 3.0 Motion 明确不使用通用时长、比例、分辨率参数
  if (!isKlingMotion) {
    if (request.duration) body.seconds = String(request.duration);
    if (request.resolution) metadata.resolution = request.resolution;
    const noRatioModels = new Set([
      "hailuo-h3-max-i2v",
      "hailuo-h3-max-turbo-i2v",
      "seedance-2.5-flash-i2v", "seedance-2.5-global-flash-i2v",
      "pixverse-v6-max-i2v", "pixverse-v6-max-global-i2v",
      "vidu-q4-preview-i2v", "vidu-q4-preview-global-i2v",
      "minimax-h3-comfyui-charswap-token", "minimax-h3-comfyui-charswap-fast-token",
    ]);
    if (ratio && !noRatioModels.has(model) && !(model === "kling-v4.5-preview-i2v" && metadata.generation_type === "frame")) {
      metadata.ratio = ratio;
    } else if (!ratio && (model === "hailuo-h3-max-t2v" || model === "hailuo-h3-max-turbo-t2v")) {
      metadata.ratio = "16:9";
    }
  }
  // FLUX 3.1 Video 与 MAGI-2 按次版始终生成音轨，禁止传 generate_audio=false
  if (typeof request.generateAudio === "boolean" && model !== "flux-3.1-video" && model !== "magi-2-per-task") {
    metadata.generate_audio = request.generateAudio;
  }
  return finish();
}

// ---------- 音频与音乐请求构造 ----------

async function buildAudio(model: string, request: AudioRequest, up: Up): Promise<Task> {
  const text = String(request.text ?? request.prompt ?? "").trim();
  const prompt = String(request.prompt ?? request.text ?? "").trim();
  const format = String(request.format ?? "").toLowerCase();

  // 1. Suno 系列（/v1/music/generations[/:action]）
  if (model.startsWith("suno-")) {
    const action = model === "suno-generation" ? "" : model.slice("suno-".length);
    const path = action ? `/v1/music/generations/${action}` : "/v1/music/generations";
    const body: Input = { model: "suno", version: "v6" };
    if (model === "suno-generation") {
      if (!prompt) throw new Error("ZZAI：suno-generation 需要填写提示词或歌词");
      body.custom = false;
      body.prompt = prompt;
    } else if (model === "suno-sounds") {
      if (!prompt) throw new Error("ZZAI：suno-sounds 需要填写音效描述");
      body.prompt = prompt;
      if (["mp3", "m4a", "wav"].includes(format)) body.audio_format = format;
    } else if (model === "suno-inspo") {
      const audios = await uploadAll(up, request.audios, "audio", 4);
      if (!audios.length) throw new Error("ZZAI：suno-inspo 需要 1–4 段参考音频");
      body.audio_urls = audios;
      if (prompt) body.prompt = prompt;
      if (["mp3", "m4a", "wav"].includes(format)) body.audio_format = format;
    } else if (model === "suno-upload-cover") {
      const [audioUrl] = await uploadAll(up, request.audios, "audio", 1);
      if (!audioUrl || !prompt) throw new Error("ZZAI：suno-upload-cover 需要 1 段参考音频与风格描述");
      body.audio_url = audioUrl;
      body.custom = false;
      body.gpt_description = prompt;
    } else if (model === "suno-upload-extend") {
      const [audioUrl] = await uploadAll(up, request.audios, "audio", 1);
      if (!audioUrl) throw new Error("ZZAI：suno-upload-extend 需要 1 段参考音频");
      body.audio_url = audioUrl;
      const continueAt = Number(request.other?.continueAt ?? 10);
      body.continue_at = Number.isFinite(continueAt) && continueAt >= 1 ? continueAt : 10;
      if (prompt) body.prompt = prompt;
    }
    return { endpointKind: "music", path, estimatePath: "/v1/music/generations/estimate", body };
  }

  // 2. Flow Music（/v1/music/generations，固定 model="flowmusic"）
  if (model === "flowmusic-generation") {
    if (!prompt) throw new Error("ZZAI：flowmusic-generation 需要填写风格提示词");
    return {
      endpointKind: "music",
      path: "/v1/music/generations",
      estimatePath: "/v1/music/generations/estimate",
      body: { model: "flowmusic", sound_prompt: prompt },
    };
  }

  // 3. 标准异步音频接口（/v1/audio/generations）
  const body: Input = { model };
  const metadata: Input = {};
  const finish = (): Task => {
    if (Object.keys(metadata).length) body.metadata = metadata;
    return { endpointKind: "audio", path: "/v1/audio/generations", estimatePath: "/v1/audio/generations/estimate", body };
  };

  // Doubao TTS 2.0
  if (model === "doubao-seed-tts-2.0") {
    if (!text) throw new Error("ZZAI：doubao-seed-tts-2.0 需要填写朗读文本");
    body.prompt = text;
    metadata.speaker = request.voice || "zh_female_vv_uranus_bigtts";
    if (request.prompt && request.text && request.prompt.trim() !== text) metadata.context_texts = request.prompt.trim();
    if (request.language) metadata.explicit_language = request.language;
    if (["mp3", "wav", "pcm", "ogg_opus"].includes(format)) metadata.format = format;
    if (request.sampleRate) metadata.sample_rate = String(request.sampleRate);
    if (request.speed) metadata.speech_rate = Math.round(Math.min(Math.max((request.speed - 1) * 100, -50), 100));
    return finish();
  }

  // Doubao Seed Audio 1.0 / 1.5（含 Dola 海外版）
  if (model === "doubao-seed-audio-1.0" || model === "doubao-seed-audio-1.5" || model === "dola-seed-audio-1.5") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写音频描述`);
    body.prompt = prompt;
    const images = await uploadAll(up, request.images, "image", 1);
    const audios = await uploadAll(up, request.audios, "audio", model === "doubao-seed-audio-1.0" ? 3 : 6);
    if (images.length && audios.length) throw new Error(`ZZAI：${model} 参考图与参考音频不能同时使用`);
    if (images.length) body.images = images;
    if (audios.length) metadata.audio_urls = audios;
    if (model === "doubao-seed-audio-1.0" && request.voice && !images.length && !audios.length) metadata.speaker = request.voice;
    if (["wav", "mp3", "pcm", "ogg_opus"].includes(format)) metadata.format = format;
    if (request.sampleRate) metadata.sample_rate = String(request.sampleRate);
    if (request.speed) metadata.speech_rate = Math.round(Math.min(Math.max((request.speed - 1) * 100, -50), 100));
    if (request.pitch) metadata.pitch_rate = Math.round(Math.min(Math.max(request.pitch, -12), 12));
    return finish();
  }
  if (model === "doubao-seed-audio-1.5-separation" || model === "dola-seed-audio-1.5-separation") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要描述要分出的音轨`);
    const audios = await uploadAll(up, request.audios, "audio", 1);
    if (!audios.length) throw new Error(`ZZAI：${model} 需要 1 段待分轨音频`);
    body.prompt = prompt;
    metadata.audio_urls = audios;
    if (format === "wav" || format === "mp3") metadata.format = format;
    if (request.sampleRate) metadata.sample_rate = String(request.sampleRate);
    return finish();
  }
  if (model === "doubao-seed-audio-1.5-video-voice-over" || model === "dola-seed-audio-1.5-video-voice-over") {
    if (!prompt) throw new Error(`ZZAI：${model} 需要填写配音台词`);
    const videoUrl = String(request.other?.videoUrl ?? "").trim();
    const extraMeta = asObject(extraInput(request.other).metadata);
    if (!videoUrl && typeof extraMeta.video_url !== "string") {
      throw new Error(`ZZAI：${model} 需要填写参考视频 URL（videoUrl）`);
    }
    body.prompt = prompt;
    if (videoUrl) metadata.video_url = videoUrl;
    const audios = await uploadAll(up, request.audios, "audio", 6);
    if (audios.length) metadata.audio_urls = audios;
    if (["wav", "mp3", "pcm", "ogg_opus"].includes(format)) metadata.format = format;
    if (request.sampleRate) metadata.sample_rate = String(request.sampleRate);
    if (request.speed) metadata.speech_rate = Math.round(Math.min(Math.max((request.speed - 1) * 100, -50), 100));
    if (request.pitch) metadata.pitch_rate = Math.round(Math.min(Math.max(request.pitch, -12), 12));
    return finish();
  }

  // Seed-TTS 3.0
  if (model === "bytedance-seed/seed-tts-3-0") {
    if (!text) throw new Error("ZZAI：bytedance-seed/seed-tts-3-0 需要填写朗读文本");
    body.prompt = text;
    if (request.voice) metadata.voice = request.voice;
    if (request.prompt && request.text && request.prompt.trim() !== text) metadata.instructions = request.prompt.trim();
    if (request.speed) metadata.speed = Math.min(Math.max(request.speed, 0.5), 2);
    return finish();
  }

  // Qwen Audio 3.1 TTS（Flash / Plus / Next）
  if (model.startsWith("qwen-audio-3.1-tts-")) {
    if (!text) throw new Error(`ZZAI：${model} 需要填写文本或描述`);
    body.prompt = text;
    if (model.endsWith("-next")) {
      const audios = await uploadAll(up, request.audios, "audio", 3);
      if (audios.length) metadata.audio_urls = audios;
      if (["wav", "mp3", "pcm"].includes(format)) metadata.format = format;
    } else {
      metadata.voice = request.voice || (model.endsWith("-plus") ? "longanhuan_v3.1" : "yuxiaoyun_v3.1");
      if (request.prompt && request.text && request.prompt.trim() !== text) metadata.instruction = request.prompt.trim();
      if (request.language) metadata.language_hint = request.language;
      if (["mp3", "wav", "pcm", "opus"].includes(format)) metadata.format = format;
    }
    if (request.speed) metadata.rate = Math.min(Math.max(request.speed, 0.5), 2);
    if (request.sampleRate) metadata.sample_rate = String(request.sampleRate);
    return finish();
  }

  // Qwen3 TTS（Flash / 1.7B）
  if (model === "qwen3-tts-flash" || model === "qwen/qwen3-tts-1.7b") {
    if (!text) throw new Error(`ZZAI：${model} 需要填写朗读文本`);
    body.prompt = text;
    metadata.voice = request.voice || (model === "qwen3-tts-flash" ? "Cherry" : "vivian");
    if (model === "qwen3-tts-flash" && request.language) metadata.language_type = request.language;
    return finish();
  }

  // Gemini 2.5 TTS
  if (model === "zhenzhen/gm-2.5-pro-tts" || model === "zhenzhen/gm-2.5-flash-tts") {
    if (!text) throw new Error(`ZZAI：${model} 需要填写朗读文本`);
    body.prompt = text;
    metadata.voice = request.voice || "Kore";
    if (request.prompt && request.text && request.prompt.trim() !== text) metadata.instructions = request.prompt.trim();
    return finish();
  }

  // Inworld TTS-2
  if (model === "inworld-tts-2" || model === "inworld-tts-2-flash") {
    if (!text) throw new Error(`ZZAI：${model} 需要填写朗读文本`);
    body.prompt = text;
    metadata.voice = request.voice || "Mei";
    if (model === "inworld-tts-2" && request.prompt && request.text && request.prompt.trim() !== text) metadata.instructions = request.prompt.trim();
    if (request.speed) metadata.speed = Math.min(Math.max(request.speed, 0.5), 1.5);
    return finish();
  }

  // Voxtral Mini TTS 3.1（文档明确不支持 speed / instructions）
  if (model === "voxtral-mini-tts-3.1") {
    if (!text) throw new Error("ZZAI：voxtral-mini-tts-3.1 需要填写朗读文本");
    body.prompt = text;
    metadata.voice = request.voice || "voice_3142";
    return finish();
  }

  // StepAudio 3 TTS
  if (model === "stepfun/stepaudio-3-tts") {
    if (!text) throw new Error("ZZAI：stepfun/stepaudio-3-tts 需要填写朗读文本");
    body.prompt = text;
    metadata.voice = request.voice || "lively-girl";
    if (request.speed) metadata.speed = Math.min(Math.max(request.speed, 0.5), 2);
    return finish();
  }

  // MiniMax Speech 2.8 & Music 2.6
  if (model === "minimax-speech-2.8-hd" || model === "minimax-speech-2.8-turbo") {
    if (!text) throw new Error(`ZZAI：${model} 需要填写朗读文本`);
    body.prompt = text;
    if (request.voice) metadata.voice_id = request.voice;
    return finish();
  }
  if (model === "minimax-music-2.6") {
    if (!prompt) throw new Error("ZZAI：minimax-music-2.6 需要填写音乐描述或歌词");
    body.prompt = prompt;
    if (request.text && request.prompt && request.text.trim() !== request.prompt.trim()) metadata.lyrics = request.text.trim();
    return finish();
  }

  // Kling Lip-Sync TTS
  if (model === "kling-lip-sync-tts") {
    if (!text) throw new Error("ZZAI：kling-lip-sync-tts 需要填写朗读文本");
    body.prompt = text;
    if (request.voice) metadata.voiceId = request.voice;
    if (request.language) metadata.voiceLanguage = request.language;
    if (request.speed) metadata.voiceSpeed = Math.min(Math.max(request.speed, 0.8), 2);
    return finish();
  }

  // ComfyUI 声音克隆（IndexTTS2 / VoxCPM2）
  if (model === "comfyui-indextts2" || model === "comfyui-voxcpm2") {
    const need = model === "comfyui-indextts2" ? 2 : 1;
    const audios = await uploadAll(up, request.audios, "audio", need);
    if (!text || audios.length < need) throw new Error(`ZZAI：${model} 需要朗读文本与 ${need} 段 WAV 参考音频`);
    body.prompt = text;
    metadata.audio_urls = audios;
    return finish();
  }

  // Lyria 4
  if (model === "zhenzhen/lyria-4") {
    if (!prompt) throw new Error("ZZAI：zhenzhen/lyria-4 需要填写音乐描述");
    body.prompt = prompt;
    const audios = await uploadAll(up, request.audios, "audio", 1);
    if (audios.length) metadata.audio_urls = audios;
    return finish();
  }

  // Mureka 9.5 / v9 / v8 / o2
  if (model === "mureka-v9.5-soundtrack") {
    const images = await uploadAll(up, request.images, "image", 1);
    const videoUrl = String(request.other?.videoUrl ?? "").trim();
    const extraMeta = asObject(extraInput(request.other).metadata);
    if (images.length && videoUrl) throw new Error("ZZAI：mureka-v9.5-soundtrack 仅支持 1 张图片或 1 段视频二选一");
    if (!images.length && !videoUrl && !extraMeta.video_url) {
      throw new Error("ZZAI：mureka-v9.5-soundtrack 需要 1 张图片或 1 段视频 URL（videoUrl）");
    }
    if (images.length) body.images = images;
    if (videoUrl) metadata.video_url = [videoUrl];
    if (prompt) body.prompt = prompt;
    return finish();
  }
  if (model === "mureka-v9.5-song" || model === "mureka-v9-song" || model === "mureka-o2-song") {
    if (!prompt && !text) throw new Error(`ZZAI：${model} 需要填写风格描述或歌词`);
    if (request.text && request.prompt && request.text.trim() !== request.prompt.trim()) {
      body.prompt = request.prompt.trim();
      metadata.lyrics = request.text.trim();
    } else if (model === "mureka-v9.5-song") {
      body.prompt = prompt;
    } else {
      metadata.lyrics = text;
    }
    const audios = await uploadAll(up, request.audios, "audio", 1);
    if (audios.length && model === "mureka-v9.5-song") metadata.audio_urls = audios;
    return finish();
  }
  if (model === "mureka-v9.5-instrumental" || model === "mureka-v9-bgm" || model === "mureka-v8-bgm") {
    const audios = await uploadAll(up, request.audios, "audio", 1);
    if (!prompt && !audios.length) throw new Error(`ZZAI：${model} 需要填写风格描述或参考音频`);
    if (prompt) body.prompt = prompt;
    if (audios.length && model === "mureka-v9.5-instrumental") metadata.audio_urls = audios;
    return finish();
  }
  throw new Error(`ZZAI：不支持的音频模型 ${model}`);
}

// ---------- 任务提交、轮询与恢复 ----------

function extractTaskId(result: unknown, headerId: string): string {
  const obj = asObject(result);
  if (typeof obj.id === "string" && obj.id) return obj.id;
  if (typeof obj.task_id === "string" && obj.task_id) return obj.task_id;
  if (Array.isArray(obj.data) && obj.data.length) {
    const first = asObject(obj.data[0]);
    if (typeof first.task_id === "string" && first.task_id) return first.task_id;
    if (typeof first.id === "string" && first.id) return first.id;
  }
  const inner = asObject(obj.data);
  if (typeof inner.task_id === "string" && inner.task_id) return inner.task_id;
  if (typeof inner.id === "string" && inner.id) return inner.id;
  if (headerId) return headerId;
  throw new Error("ZZAI：提交任务未返回任务 ID");
}

function queryPath(endpointKind: EndpointKind, taskId: string): string {
  const id = encodeURIComponent(taskId);
  if (endpointKind === "video") return `/v1/videos/${id}`;
  if (endpointKind === "videoGen") return `/v1/video/generations/${id}`;
  if (endpointKind === "minimaxV2") return `/v2/query/video_generation/${id}`;
  if (endpointKind === "image") return `/v1/image/generations/${id}`;
  if (endpointKind === "midjourney") return `/v1/midjourney/tasks/${id}`;
  if (endpointKind === "audio") return `/v1/audio/generations/${id}`;
  return `/v1/music/tasks/${id}`;
}

function httpUrls(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item));
}

function parsePollResult(context: ProviderContext, endpointKind: EndpointKind, mediaType: MediaKind, raw: unknown): { done: boolean; urls?: string[] } {
  const root = asObject(raw);

  // MiniMax V2: { task: { status: queued|running|succeeded|failed|cancelled, content: { url }, error } }
  if (endpointKind === "minimaxV2") {
    const task = asObject(root.task ?? root);
    const status = String(task.status ?? "").toLowerCase();
    if (status === "succeeded" || status === "completed" || status === "success") {
      const content = asObject(task.content);
      const url = typeof content.url === "string" ? content.url : typeof task.video_url === "string" ? task.video_url : "";
      if (!url) throw failed("任务已完成但未返回视频地址");
      return { done: true, urls: [url] };
    }
    if (["failed", "failure", "cancelled", "canceled"].includes(status)) {
      throw failed(context.tool.errorMessage(task.error ?? task.fail_reason ?? task) || `生成失败（${status}）`);
    }
    return { done: false };
  }

  // OpenAI Video 风格: { status: queued|in_progress|completed|failed, metadata: { url }, error: { message } }
  if (endpointKind === "video") {
    const status = String(root.status ?? asObject(root.data).status ?? "").toLowerCase();
    if (status === "completed" || status === "success" || status === "succeeded") {
      const meta = asObject(root.metadata);
      const inner = asObject(root.data);
      const content = asObject(asObject(inner.data).content);
      const multi = httpUrls(content.video_urls);
      if (multi.length) return { done: true, urls: multi };
      const single = [meta.url, content.video_url, inner.result_url, root.result_url].find(
        (item): item is string => typeof item === "string" && /^https?:\/\//i.test(item),
      );
      if (!single) throw failed("任务已完成但未返回视频地址");
      return { done: true, urls: [single] };
    }
    if (["failed", "failure", "cancelled", "canceled"].includes(status)) {
      const inner = asObject(root.data);
      throw failed(context.tool.errorMessage(root.error ?? inner.fail_reason ?? root) || `生成失败（${status}）`);
    }
    return { done: false };
  }

  // Midjourney: { status: SUCCESS|FAILURE, image_urls, grid_image_url, video_urls, video_url }
  if (endpointKind === "midjourney") {
    const data = root.status ? root : asObject(root.data);
    const status = String(data.status ?? "").toUpperCase();
    if (status === "SUCCESS" || status === "COMPLETED") {
      const urls = mediaType === "video"
        ? [...httpUrls(data.video_urls), ...(typeof data.video_url === "string" ? [data.video_url] : []), ...httpUrls(data.image_urls)]
        : [...httpUrls(data.image_urls), ...(typeof data.grid_image_url === "string" ? [data.grid_image_url] : []), ...(typeof data.image_url === "string" ? [data.image_url] : [])];
      const unique = [...new Set(urls.filter(u => /^https?:\/\//i.test(u)))];
      if (!unique.length) throw failed("Midjourney 任务已完成但未返回结果地址");
      return { done: true, urls: unique };
    }
    if (status === "FAILURE" || status === "FAILED") {
      throw failed(context.tool.errorMessage(data.fail_reason ?? data.error ?? data) || "Midjourney 任务失败");
    }
    return { done: false };
  }

  // Suno / FlowMusic: { code: 200, data: { status: pending|processing|completed|failed, result: { music: [{ audio_url, wav_url }] } } }
  if (endpointKind === "music") {
    const data = asObject(root.data ?? root);
    const status = String(data.status ?? "").toLowerCase();
    if (status === "completed" || status === "success" || status === "succeeded") {
      const result = asObject(data.result);
      const tracks = Array.isArray(result.music) ? result.music : [];
      const urls = tracks
        .map(track => {
          const item = asObject(track);
          return typeof item.audio_url === "string" ? item.audio_url : typeof item.wav_url === "string" ? item.wav_url : "";
        })
        .filter(u => /^https?:\/\//i.test(u));
      if (!urls.length) throw failed("音乐任务已完成但未返回音频地址");
      return { done: true, urls };
    }
    if (["failed", "failure", "error", "cancelled", "canceled"].includes(status)) {
      throw failed(context.tool.errorMessage(data.error ?? data.fail_reason ?? data) || `音乐生成失败（${status}）`);
    }
    return { done: false };
  }

  // 通用任务记录结构（image / audio / videoGen）: { code: "success", data: { status: NOT_START|SUBMITTED|IN_PROGRESS|SUCCESS|FAILURE, result_url, data: { content: { image_urls, audio_urls, video_urls } } } }
  const data = asObject(root.data ?? root);
  const status = String(data.status ?? "").toUpperCase();
  if (status === "SUCCESS" || status === "COMPLETED" || status === "SUCCEEDED") {
    const content = asObject(asObject(data.data).content);
    const listKey = mediaType === "image" ? "image_urls" : mediaType === "video" ? "video_urls" : "audio_urls";
    const singleKey = mediaType === "image" ? "image_url" : mediaType === "video" ? "video_url" : "audio_url";
    const multi = httpUrls(content[listKey]);
    if (multi.length) return { done: true, urls: multi };
    const single = [content[singleKey], data.result_url, root.result_url].find(
      (item): item is string => typeof item === "string" && /^https?:\/\//i.test(item),
    );
    if (!single) throw failed("任务已完成但未返回结果地址");
    return { done: true, urls: [single] };
  }
  if (status === "FAILURE" || status === "FAILED" || status === "CANCELLED" || status === "CANCELED") {
    throw failed(context.tool.errorMessage(data.fail_reason ?? data.error ?? root.error ?? data) || `生成失败（${status}）`);
  }
  return { done: false };
}

function wait(context: ProviderContext, ms: number) {
  context.signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(context.signal!.reason); };
    context.signal?.addEventListener("abort", abort, { once: true });
  });
}

async function poll(context: ProviderContext, endpointKind: EndpointKind, taskId: string, mediaType: MediaKind): Promise<MediaAsset[]> {
  const deadline = Date.now() + 30 * 60_000;
  let delay = 3_000;
  let transient = 0;
  while (true) {
    if (Date.now() > deadline) {
      // 超时不标记 MEDIA_TASK_FAILED：保留已持久化的 taskId 供恢复继续查询，防止重复提交扣费。
      throw Object.assign(
        new Error(`ZZAI：任务 ${taskId} 等待超时（30 分钟），远端可能仍在运行，请使用恢复任务继续查询，勿重复提交`),
        { taskId },
      );
    }
    let raw: unknown;
    try {
      raw = (await call(context, queryPath(endpointKind, taskId))).data;
      transient = 0;
    } catch (error) {
      context.signal?.throwIfAborted();
      const status = (error as { status?: number }).status;
      if (status === 401 || status === 403 || status === 404 || ++transient > 8) {
        const msg = error instanceof Error ? error.message : String(error);
        const withId = msg.includes(taskId) ? msg : `${msg}（任务 ID：${taskId}，远端可能仍在运行，可尝试恢复任务）`;
        throw Object.assign(new Error(withId), typeof error === "object" && error ? error : undefined, { taskId });
      }
      await wait(context, 5_000);
      continue;
    }
    const parsed = parsePollResult(context, endpointKind, mediaType, raw);
    if (parsed.done && parsed.urls?.length) {
      return parsed.urls.map(url => ({ mediaType, type: "url", url }));
    }
    await wait(context, delay);
    delay = Math.min(delay + 1_000, 5_000);
  }
}

async function runTask(context: ProviderContext, mediaType: MediaKind, task: Task, other?: Record<string, unknown>): Promise<MediaAsset[]> {
  const payload = mergePayload(task.body, extraInput(other));
  let taskId: string;
  try {
    const { data, taskIdHeader } = await call(context, task.path, { method: "POST", body: JSON.stringify(payload) });
    taskId = extractTaskId(data, taskIdHeader);
  } catch (error) {
    // 网关在提交超时/5xx 等不确定错误中附带 X-Task-Id 时，任务可能已受理：先保存再转入轮询，绝不重提。
    const headerTaskId = (error as { taskId?: unknown } | null)?.taskId;
    if (typeof headerTaskId === "string" && headerTaskId) {
      await context.saveTaskData?.({ kind: "zzai", endpointKind: task.endpointKind, mediaType, taskId: headerTaskId });
      return poll(context, task.endpointKind, headerTaskId, mediaType);
    }
    throw error;
  }
  await context.saveTaskData?.({ kind: "zzai", endpointKind: task.endpointKind, mediaType, taskId });
  return poll(context, task.endpointKind, taskId, mediaType);
}

function uploader(context: ProviderContext): Up {
  return input => upload(context, input);
}

// ---------- 只读估价与钱包余额 ----------

function buildEstimatePayload(request: ProviderPriceRequest): { path: string; body: Input } | null {
  const model = request.model;
  if (model === "MiniMax-H3") return null;
  if (request.type === "image") {
    if (model.startsWith("midjourney-")) {
      return { path: "/v1/midjourney/generations/estimate", body: { prompt: request.prompt || "preview" } };
    }
    const metadata: Input = {};
    if (request.size) metadata.resolution = request.size.toLowerCase();
    if (request.ratio && request.ratio !== "auto") metadata.ratio = request.ratio;
    return {
      path: "/v1/image/generations/estimate",
      body: { model, prompt: request.prompt || "preview", ...(Object.keys(metadata).length ? { metadata } : {}) },
    };
  }
  if (request.type === "video") {
    if (model === "midjourney-video") return null;
    const isHeygen = model === "heygen-avatar-6" || model === "heygen-avatar-6-turbo";
    const isKlingMotion = model.startsWith("kling-v3.0-") && model.endsWith("-motion");
    const isFrameCapModel = model === "comfyui-wan-animate-motion" || model === "comfyui-h3-character-swap";
    const noEstimateRatio = isHeygen || isKlingMotion || isFrameCapModel || model === "hailuo-h3-max-i2v" || model === "hailuo-h3-max-turbo-i2v";
    const metadata: Input = {};
    if (request.resolution && !isKlingMotion && !isFrameCapModel) metadata.resolution = request.resolution;
    if (request.ratio && request.ratio !== "auto" && request.ratio !== "adaptive" && !noEstimateRatio) {
      metadata.ratio = request.ratio;
    }
    if (isFrameCapModel) {
      const rawCap = request.other?.frame_load_cap;
      const cap = rawCap === undefined || rawCap === null || rawCap === "" ? 120 : Number(rawCap);
      if (Number.isInteger(cap) && cap >= 24) metadata.frame_load_cap = cap;
    }
    if (typeof request.generateAudio === "boolean" && model !== "flux-3.1-video" && model !== "magi-2-per-task") {
      metadata.generate_audio = request.generateAudio;
    }
    return {
      path: "/v1/video/generations/estimate",
      body: {
        model,
        prompt: request.prompt || "preview",
        ...(request.duration && !isHeygen && !isKlingMotion ? { seconds: String(request.duration) } : {}),
        ...(Object.keys(metadata).length ? { metadata } : {}),
      },
    };
  }
  if (model.startsWith("suno-") || model === "flowmusic-generation") {
    const body = model === "flowmusic-generation"
      ? { model: "flowmusic", sound_prompt: request.prompt || "preview" }
      : { model: "suno", version: "v6", custom: false, prompt: request.prompt || "preview" };
    return { path: "/v1/music/generations/estimate", body };
  }
  return {
    path: "/v1/audio/generations/estimate",
    body: { model, prompt: request.text || request.prompt || "preview" },
  };
}

export default {
  id: "zzai",
  label: "ZZAI（真真AI）",
  icon: "https://www.zzai.app/logo.png",
  version,
  apiUrl: "https://api.seedance.nz",
  readme: `## ZZAI（真真AI）

使用同一个 API Key 调用 ZZAI（\`https://api.seedance.nz\`）公开文档中的图片、视频、语音与音乐模型，按量计费、失败全额退款。

- **API Key 获取**：登录 [zzai.app](https://www.zzai.app/keys) →「API 令牌」新建 \`sk-xxxx\`。
- **Base URL**：默认 \`https://api.seedance.nz\`（不要附加 \`/v1\`）。
- **参考素材**：自动通过 \`POST /v1/files/upload\` 换取 24 小时直链（免费，单文件 ≤50 MB）。
- **语言 / 对话模型**：Toonflow 媒体供应商仅提供图片、视频与音频生成；如需使用 ZZAI 对话模型（Claude / GPT / Gemini / DeepSeek / Qwen / GLM / Kimi / MiniMax 等 44 个公开文档模型），请在「设置 → 语言模型 → 添加自定义供应商」选择 OpenAI 兼容协议，填写 \`https://api.seedance.nz/v1\` 与同一把 API Key。
- **未纳入价格表项说明**：3D 模型（39 个，Toonflow 暂不支持）、语音转写 ASR（6 个）、向量/决策模型（14 个）、需前置任务 ID 或不生成最终媒体的辅助/多步工具（67 个，含 \`kling-elements-advanced\` 等主体/音色创建与二次操作接口），以及未在公开文档提供参数契约的 6 个折扣版视频模型（\`seedance-2.0-discount-*\`、\`seedance-2.5-discount-*\`）。`,
  rules,
  models: [
    {"id":"Anima-base-t2i","label":"Anima-base-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"Anima-v1-t2i","label":"Anima-v1-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"comfyui-anime-to-photo","label":"comfyui-anime-to-photo","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"comfyui-ben3-background-removal","label":"comfyui-ben3-background-removal","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"comfyui-character-card","label":"comfyui-character-card","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"]},
    {"id":"comfyui-flux-2-klein-inpaint","label":"comfyui-flux-2-klein-inpaint","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"comfyui-kandinsky-imagesr-2","label":"comfyui-kandinsky-imagesr-2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["2K","4K"]},
    {"id":"comfyui-moss-guanlan","label":"comfyui-moss-guanlan","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:4","4:3","16:9","9:16"]},
    {"id":"comfyui-moss-krea2","label":"comfyui-moss-krea2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:4","4:3","16:9","9:16"]},
    {"id":"comfyui-moss-portrait","label":"comfyui-moss-portrait","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"comfyui-qwen-2511-tryon","label":"comfyui-qwen-2511-tryon","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["multiReference"]},
    {"id":"comfyui-rmbg3-background-removal","label":"comfyui-rmbg3-background-removal","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"comfyui-wonder-3.5","label":"comfyui-wonder-3.5","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["2K","4K"]},
    {"id":"dola-seedream-5.0-flash-i2i","label":"dola-seedream-5.0-flash-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.0-flash-layer-decomposition","label":"dola-seedream-5.0-flash-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.0-flash-t2i","label":"dola-seedream-5.0-flash-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.0-pro-i2i","label":"dola-seedream-5.0-pro-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"]},
    {"id":"dola-seedream-5.0-pro-layer-decomposition","label":"dola-seedream-5.0-pro-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.0-pro-t2i","label":"dola-seedream-5.0-pro-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"]},
    {"id":"dola-seedream-5.5-i2i","label":"dola-seedream-5.5-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.5-layer-decomposition","label":"dola-seedream-5.5-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"dola-seedream-5.5-t2i","label":"dola-seedream-5.5-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"flux-3-image","label":"flux-3-image","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["768sq","1K","1.5K","2K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"flux-3-image-i2i","label":"flux-3-image-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["768sq","1K","1.5K","2K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"flux-3-image-klein-i2i","label":"flux-3-image-klein-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["768sq","1K","1.5K","2K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"flux-3-image-klein-t2i","label":"flux-3-image-klein-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["768sq","1K","1.5K","2K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"flux-3-image-t2i","label":"flux-3-image-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["768sq","1K","1.5K","2K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"flux-3.1-image","label":"flux-3.1-image","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","1.5K","2K","2.5K","3.5K","4K"],"imageRatios":["21:9","2:1","16:9","3:2","7:5","4:3","5:4","1:1","4:5","3:4","5:7","2:3","9:16","1:2","9:21"]},
    {"id":"ideogram-v4.6","label":"ideogram-v4.6","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9"]},
    {"id":"ideogram-v4.6-edit","label":"ideogram-v4.6-edit","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9"]},
    {"id":"kling-v4-image","label":"kling-v4-image","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"kling-v4-long-image","label":"kling-v4-long-image","type":"image","rules":[{"type":"select","field":"skill","title":"页面类型（skill）","value":"ecommerce","options":[{"label":"电商商品详情页（ecommerce）","value":"ecommerce"},{"label":"网页设计（webpage）","value":"webpage"}]},{"type":"select","field":"length","title":"详情页长度（仅 ecommerce）","value":"medium","options":[{"label":"短（short）","value":"short"},{"label":"中（medium）","value":"medium"},{"label":"长（long）","value":"long"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"]},
    {"id":"krea-v3-i2i","label":"krea-v3-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"krea-v3-t2i","label":"krea-v3-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"mai-image-2-6","label":"mai-image-2-6","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","1:4","4:1"]},
    {"id":"mai-image-2-6-flash","label":"mai-image-2-6-flash","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","1:4","4:1"]},
    {"id":"mai-image-2-7","label":"mai-image-2-7","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","1:4","4:1"]},
    {"id":"mai-image-2-7-flash","label":"mai-image-2-7-flash","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","1:4","4:1"]},
    {"id":"midjourney-blend","label":"midjourney-blend","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["multiReference"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"midjourney-edits","label":"midjourney-edits","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["multiReference"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"midjourney-imagine","label":"midjourney-imagine","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","multiReference"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"minimax-h3-image","label":"minimax-h3-image","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9","1:3","3:1"]},
    {"id":"moss-image","label":"moss-image","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"moss-image-jc","label":"moss-image-jc","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-2.1-turbo","label":"qwen-image-2.1-turbo","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["720p","1k","2k"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-global-i2i","label":"qwen-image-3.0-global-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-global-pro-i2i","label":"qwen-image-3.0-global-pro-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-global-pro-t2i","label":"qwen-image-3.0-global-pro-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-global-t2i","label":"qwen-image-3.0-global-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-i2i","label":"qwen-image-3.0-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-pro-i2i","label":"qwen-image-3.0-pro-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-pro-t2i","label":"qwen-image-3.0-pro-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-3.0-t2i","label":"qwen-image-3.0-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"qwen-image-global-2.1","label":"qwen-image-global-2.1","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1k","2k","4k"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"recraft-v2","label":"recraft-v2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:1","1:2","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16"]},
    {"id":"seedream-v5-flash-i2i","label":"seedream-v5-flash-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5-flash-layer-decomposition","label":"seedream-v5-flash-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5-flash-t2i","label":"seedream-v5-flash-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5-pro-i2i","label":"seedream-v5-pro-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"]},
    {"id":"seedream-v5-pro-layer-decomposition","label":"seedream-v5-pro-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5-pro-t2i","label":"seedream-v5-pro-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","2K"]},
    {"id":"seedream-v5.5-i2i","label":"seedream-v5.5-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5.5-layer-decomposition","label":"seedream-v5.5-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"seedream-v5.5-t2i","label":"seedream-v5.5-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K","1.5K","2K"]},
    {"id":"vosr2-image-upscale","label":"vosr2-image-upscale","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"wan-2.7-global-i2i","label":"wan-2.7-global-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"]},
    {"id":"wan-2.7-global-i2i-pro","label":"wan-2.7-global-i2i-pro","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"]},
    {"id":"wan-2.7-global-t2i","label":"wan-2.7-global-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"z-image-t2i","label":"z-image-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-ideogram-4.6","label":"zhenzhen-ideogram-4.6","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-g-v2-lowprice","label":"zhenzhen-image-g-v2-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-g-v2.5-flare","label":"zhenzhen-image-g-v2.5-flare","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g-v2.5-lowprice","label":"zhenzhen-image-g-v2.5-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g-v2.5-sunburst","label":"zhenzhen-image-g-v2.5-sunburst","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g-v2.6-flare","label":"zhenzhen-image-g-v2.6-flare","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g-v2.6-lowprice","label":"zhenzhen-image-g-v2.6-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g-v2.6-sunburst","label":"zhenzhen-image-g-v2.6-sunburst","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","3:2","2:3","4:3","3:4","5:4","4:5","16:9","9:16","2:1","1:2","21:9","9:21","3:1","1:3"]},
    {"id":"zhenzhen-image-g2-i2i","label":"zhenzhen-image-g2-i2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-g2-t2i","label":"zhenzhen-image-g2-t2i","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageSizes":["1K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-gk-v15","label":"zhenzhen-image-gk-v15","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","16:9","9:16","3:2","2:3"]},
    {"id":"zhenzhen-image-gk-v15-edit","label":"zhenzhen-image-gk-v15-edit","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"]},
    {"id":"zhenzhen-image-gk-v2","label":"zhenzhen-image-gk-v2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9"]},
    {"id":"zhenzhen-image-gk-v2-edit","label":"zhenzhen-image-gk-v2-edit","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","multiReference"],"imageSizes":["1K","2K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-hy-v3.5-preview","label":"zhenzhen-image-hy-v3.5-preview","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-muse","label":"zhenzhen-image-muse","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9"]},
    {"id":"zhenzhen-image-muse2","label":"zhenzhen-image-muse2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4MP"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-nb-2","label":"zhenzhen-image-nb-2","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["0.5K","1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-2-lite","label":"zhenzhen-image-nb-2-lite","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-nb-2.1","label":"zhenzhen-image-nb-2.1","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-nb-2.1-lowprice","label":"zhenzhen-image-nb-2.1-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-3","label":"zhenzhen-image-nb-3","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K","8K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-3-layer-decomposition","label":"zhenzhen-image-nb-3-layer-decomposition","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-3-layer-decomposition-lowprice","label":"zhenzhen-image-nb-3-layer-decomposition-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-3-lowprice","label":"zhenzhen-image-nb-3-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K","8K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]},
    {"id":"zhenzhen-image-nb-flash","label":"zhenzhen-image-nb-flash","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-nb-pro","label":"zhenzhen-image-nb-pro","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]},
    {"id":"zhenzhen-image-nb-pro-lowprice","label":"zhenzhen-image-nb-pro-lowprice","type":"image","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","multiReference"],"imageSizes":["1K","2K","4K"],"imageRatios":["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]},
    {"id":"aliyun-video-superres","label":"aliyun-video-superres","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"animate-motion-transfer","label":"animate-motion-transfer","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["480p","720p","1080p"]}]},
    {"id":"comfyui-depthcrafter","label":"comfyui-depthcrafter","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"comfyui-flashvsr-plus-2k","label":"comfyui-flashvsr-plus-2k","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"comfyui-h3-audio","label":"comfyui-h3-audio","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","audioReference:1"]],"durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["0.5MP","1MP","1.5MP","2MP"]}]},
    {"id":"comfyui-h3-character-swap","label":"comfyui-h3-character-swap","type":"video","rules":[{"type":"inputNumber","field":"frame_load_cap","title":"帧数上限（frame_load_cap，24–720，24fps）","value":120,"props":{"min":24,"max":720,"step":1}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:2","videoReference:1"]]},
    {"id":"comfyui-h3-continue","label":"comfyui-h3-continue","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage",["imageReference:9","videoReference:4","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["0.5MP","1MP","1.5MP","2MP"]}]},
    {"id":"comfyui-h3-person-swap","label":"comfyui-h3-person-swap","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:2"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["0.5MP","1MP"]},{"duration":[5],"resolution":["1.5MP","2MP"]}]},
    {"id":"comfyui-h3-selflift-avatar","label":"comfyui-h3-selflift-avatar","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","audioReference:1"]]},
    {"id":"comfyui-h3-selflift-dual","label":"comfyui-h3-selflift-dual","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"comfyui-h3-selflift-mv","label":"comfyui-h3-selflift-mv","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:3","audioReference:1"]]},
    {"id":"comfyui-h3-selflift-scene","label":"comfyui-h3-selflift-scene","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:2","audioReference:1"]],"durationResolutionMap":[{"duration":[1,2,3,4,5],"resolution":["480p","640p","720p","832p","1024p"]},{"duration":[6,7,8,9,10,11,12,13,14],"resolution":["480p","640p","720p","832p"]}]},
    {"id":"comfyui-miaoshou-segment-video","label":"comfyui-miaoshou-segment-video","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"comfyui-relayvsr-x2","label":"comfyui-relayvsr-x2","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"comfyui-wan-animate-dance","label":"comfyui-wan-animate-dance","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]]},
    {"id":"comfyui-wan-animate-motion","label":"comfyui-wan-animate-motion","type":"video","rules":[{"type":"inputNumber","field":"frame_load_cap","title":"帧数上限（frame_load_cap，24–720；320/480 档最高 1080）","value":120,"props":{"min":24,"max":1080,"step":1}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:2","videoReference:1"]]},
    {"id":"dola-seed-audio-1.5-video-dubbing","label":"dola-seed-audio-1.5-video-dubbing","type":"video","rules":[{"type":"select","field":"targetLanguage","title":"目标语言（target_language）","value":"en","options":[{"label":"zh","value":"zh"},{"label":"en","value":"en"},{"label":"ja","value":"ja"},{"label":"ko","value":"ko"},{"label":"de","value":"de"},{"label":"fr","value":"fr"},{"label":"pt-BR","value":"pt-BR"},{"label":"th","value":"th"},{"label":"id","value":"id"},{"label":"vi","value":"vi"},{"label":"ms","value":"ms"},{"label":"fil","value":"fil"},{"label":"it","value":"it"},{"label":"ru","value":"ru"},{"label":"nl","value":"nl"},{"label":"pl","value":"pl"},{"label":"tr","value":"tr"},{"label":"sv","value":"sv"},{"label":"es-ES","value":"es-ES"},{"label":"es-MX","value":"es-MX"},{"label":"ar","value":"ar"},{"label":"pt-PT","value":"pt-PT"},{"label":"fi","value":"fi"},{"label":"da","value":"da"},{"label":"no","value":"no"},{"label":"cs","value":"cs"},{"label":"hu","value":"hu"},{"label":"el","value":"el"},{"label":"ro","value":"ro"},{"label":"hi","value":"hi"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"doubao-seed-audio-1.5-video-dubbing","label":"doubao-seed-audio-1.5-video-dubbing","type":"video","rules":[{"type":"select","field":"targetLanguage","title":"目标语言（target_language）","value":"en","options":[{"label":"zh","value":"zh"},{"label":"en","value":"en"},{"label":"ja","value":"ja"},{"label":"ko","value":"ko"},{"label":"de","value":"de"},{"label":"fr","value":"fr"},{"label":"pt-BR","value":"pt-BR"},{"label":"th","value":"th"},{"label":"id","value":"id"},{"label":"vi","value":"vi"},{"label":"ms","value":"ms"},{"label":"fil","value":"fil"},{"label":"it","value":"it"},{"label":"ru","value":"ru"},{"label":"nl","value":"nl"},{"label":"pl","value":"pl"},{"label":"tr","value":"tr"},{"label":"sv","value":"sv"},{"label":"es-ES","value":"es-ES"},{"label":"es-MX","value":"es-MX"},{"label":"ar","value":"ar"},{"label":"pt-PT","value":"pt-PT"},{"label":"fi","value":"fi"},{"label":"da","value":"da"},{"label":"no","value":"no"},{"label":"cs","value":"cs"},{"label":"hu","value":"hu"},{"label":"el","value":"el"},{"label":"ro","value":"ro"},{"label":"hi","value":"hi"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"FlashVSR_video_upscale","label":"FlashVSR_video_upscale","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"flux-3-video-global-i2v","label":"flux-3-video-global-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage",["imageReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3-video-global-t2v","label":"flux-3-video-global-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3-video-global-v2v","label":"flux-3-video-global-v2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3-video-i2v","label":"flux-3-video-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage",["imageReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3-video-t2v","label":"flux-3-video-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3-video-v2v","label":"flux-3-video-v2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]],"audio":"optional","durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["hd","fhd"]}]},
    {"id":"flux-3.1-video","label":"flux-3.1-video","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:8","videoReference:8","audioReference:8"]],"audio":true,"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["720p","1080p","2K","4K"]}]},
    {"id":"hailuo-2.3-fast-i2v","label":"hailuo-2.3-fast-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-2.3-fast-pro-i2v","label":"hailuo-2.3-fast-pro-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-2.3-i2v-pro","label":"hailuo-2.3-i2v-pro","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-2.3-i2v-standard","label":"hailuo-2.3-i2v-standard","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-2.3-t2v-pro","label":"hailuo-2.3-t2v-pro","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-2.3-t2v-standard","label":"hailuo-2.3-t2v-standard","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[6,10],"resolution":[]}]},
    {"id":"hailuo-h3-global-i2v","label":"hailuo-h3-global-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"hailuo-h3-global-multi","label":"hailuo-h3-global-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"hailuo-h3-global-t2v","label":"hailuo-h3-global-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"hailuo-h3-i2v","label":"hailuo-h3-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"hailuo-h3-max-i2v","label":"hailuo-h3-max-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480P","768P"]}]},
    {"id":"hailuo-h3-max-t2v","label":"hailuo-h3-max-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480P","768P"]}]},
    {"id":"hailuo-h3-max-turbo-i2v","label":"hailuo-h3-max-turbo-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","768p"]}]},
    {"id":"hailuo-h3-max-turbo-t2v","label":"hailuo-h3-max-turbo-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","768p"]}]},
    {"id":"hailuo-h3-multi","label":"hailuo-h3-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"hailuo-h3-t2v","label":"hailuo-h3-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768P","2K"]}]},
    {"id":"happyhorse-1.1-i2v","label":"happyhorse-1.1-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p"]}]},
    {"id":"happyhorse-1.1-r2v","label":"happyhorse-1.1-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p"]}]},
    {"id":"happyhorse-1.1-t2v","label":"happyhorse-1.1-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p"]}]},
    {"id":"happywan-global-prime-i2v","label":"happywan-global-prime-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-global-prime-r2v","label":"happywan-global-prime-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-global-prime-t2v","label":"happywan-global-prime-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-global-standard-i2v","label":"happywan-global-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p"]}]},
    {"id":"happywan-global-standard-r2v","label":"happywan-global-standard-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p"]}]},
    {"id":"happywan-global-standard-t2v","label":"happywan-global-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p"]}]},
    {"id":"happywan-prime-i2v","label":"happywan-prime-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-prime-r2v","label":"happywan-prime-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-prime-t2v","label":"happywan-prime-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-standard-i2v","label":"happywan-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-standard-r2v","label":"happywan-standard-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:50","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"happywan-standard-t2v","label":"happywan-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","720p","1080p","4k"]}]},
    {"id":"heygen-avatar-6","label":"heygen-avatar-6","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1","audioReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["1080p","2k"]}]},
    {"id":"heygen-avatar-6-turbo","label":"heygen-avatar-6-turbo","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1","audioReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["1080p","2k"]}]},
    {"id":"kling-o3-4k-i2v","label":"kling-o3-4k-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-o3-4k-r2v","label":"kling-o3-4k-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7","videoReference:1"]]},
    {"id":"kling-o3-4k-t2v","label":"kling-o3-4k-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-o3-pro-edit","label":"kling-o3-pro-edit","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1","imageReference:4"]]},
    {"id":"kling-o3-pro-i2v","label":"kling-o3-pro-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-o3-pro-r2v","label":"kling-o3-pro-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7","videoReference:1"]]},
    {"id":"kling-o3-pro-t2v","label":"kling-o3-pro-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-o3-std-edit","label":"kling-o3-std-edit","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1","imageReference:4"]]},
    {"id":"kling-o3-std-i2v","label":"kling-o3-std-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-o3-std-r2v","label":"kling-o3-std-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7","videoReference:1"]]},
    {"id":"kling-o3-std-t2v","label":"kling-o3-std-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v3-4k-i2v","label":"kling-v3-4k-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-v3-4k-t2v","label":"kling-v3-4k-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v3-turbo-pro-i2v","label":"kling-v3-turbo-pro-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-v3-turbo-pro-t2v","label":"kling-v3-turbo-pro-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v3-turbo-std-i2v","label":"kling-v3-turbo-std-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-v3-turbo-std-t2v","label":"kling-v3-turbo-std-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v3.0-4k-motion","label":"kling-v3.0-4k-motion","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]]},
    {"id":"kling-v3.0-pro-i2v","label":"kling-v3.0-pro-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-v3.0-pro-motion","label":"kling-v3.0-pro-motion","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]]},
    {"id":"kling-v3.0-pro-t2v","label":"kling-v3.0-pro-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v3.0-std-i2v","label":"kling-v3.0-std-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"]},
    {"id":"kling-v3.0-std-motion","label":"kling-v3.0-std-motion","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]]},
    {"id":"kling-v3.0-std-t2v","label":"kling-v3.0-std-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"kling-v4-flash","label":"kling-v4-flash","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:10","videoReference:5"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],"resolution":["720p"]}]},
    {"id":"kling-v4-i2v","label":"kling-v4-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}]},
    {"id":"kling-v4-omni","label":"kling-v4-omni","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:10","videoReference:5"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}]},
    {"id":"kling-v4-t2v","label":"kling-v4-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}]},
    {"id":"kling-v4.5-preview-i2v","label":"kling-v4.5-preview-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional",["imageReference:9"]],"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","1080p"]}]},
    {"id":"kling-v4.5-preview-t2v","label":"kling-v4.5-preview-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45],"resolution":["480p","1080p"]}]},
    {"id":"ltx-subtitle-watermark-remove","label":"ltx-subtitle-watermark-remove","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"magi-2","label":"magi-2","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["1080p"]}]},
    {"id":"magi-2-global","label":"magi-2-global","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["1080p"]}]},
    {"id":"magi-2-per-task","label":"magi-2-per-task","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:10","videoReference:5","audioReference:3"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["1080p"]}]},
    {"id":"midjourney-video","label":"midjourney-video","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[5],"resolution":["480p","720p"]}]},
    {"id":"MiniMax-H3","label":"MiniMax-H3","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","startFrameOptional","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-comfyui-charswap","label":"minimax-h3-comfyui-charswap","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:1"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","768p","1088p","auto"]}]},
    {"id":"minimax-h3-comfyui-charswap-fast-token","label":"minimax-h3-comfyui-charswap-fast-token","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","videoReference:1"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p"]}]},
    {"id":"minimax-h3-comfyui-charswap-token","label":"minimax-h3-comfyui-charswap-token","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:5","videoReference:1"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p"]}]},
    {"id":"minimax-h3-comfyui-digital-human","label":"minimax-h3-comfyui-digital-human","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:3","audioReference:1"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","608p","768p","1536p","auto"]}]},
    {"id":"minimax-h3-comfyui-digital-human-token","label":"minimax-h3-comfyui-digital-human-token","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:1","audioReference:1"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p"]}]},
    {"id":"minimax-h3-comfyui-max","label":"minimax-h3-comfyui-max","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","608p","768p","896p","1088p","1280p","1440p"]}]},
    {"id":"minimax-h3-comfyui-max-10020","label":"minimax-h3-comfyui-max-10020","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:6","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","608p","672p","768p"]}]},
    {"id":"minimax-h3-comfyui-max-10020-token","label":"minimax-h3-comfyui-max-10020-token","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:6","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p"]}]},
    {"id":"minimax-h3-comfyui-max-10021","label":"minimax-h3-comfyui-max-10021","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","608p","672p","768p"]}]},
    {"id":"minimax-h3-comfyui-max-10021-token","label":"minimax-h3-comfyui-max-10021-token","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:6","videoReference:1","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["768p"]}]},
    {"id":"minimax-h3-comfyui-ref-768p","label":"minimax-h3-comfyui-ref-768p","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","672p","736p","768p"]}]},
    {"id":"minimax-h3-comfyui-turbo-1mp","label":"minimax-h3-comfyui-turbo-1mp","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:6","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["672p","736p","768p"]}]},
    {"id":"minimax-h3-comfyui-wenxi","label":"minimax-h3-comfyui-wenxi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","704p","768p","928p","1088p","1440p","2160p"]}]},
    {"id":"minimax-h3-comfyui-wuxi","label":"minimax-h3-comfyui-wuxi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","704p","768p","928p","1088p","1440p","2160p"]}]},
    {"id":"minimax-h3-comfyui-wuxia-1440p","label":"minimax-h3-comfyui-wuxia-1440p","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","768p","1088p","1440p"]}]},
    {"id":"minimax-h3-ow-i2v","label":"minimax-h3-ow-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-ow-i2v-fast","label":"minimax-h3-ow-i2v-fast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-ow-r2v","label":"minimax-h3-ow-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-ow-r2v-fast","label":"minimax-h3-ow-r2v-fast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:1","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-ow-t2v","label":"minimax-h3-ow-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-ow-t2v-fast","label":"minimax-h3-ow-t2v-fast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:9","videoReference:3","audioReference:3"]],"durationResolutionMap":[{"duration":[5,10,15],"resolution":["480P","768P","1080P"]}]},
    {"id":"minimax-h3-turbo/se-tudou-drama","label":"minimax-h3-turbo/se-tudou-drama","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9","audioReference:3"]],"durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","608p","672p","704p","768p","1088p"]}]},
    {"id":"pixverse-v6-max-global-i2v","label":"pixverse-v6-max-global-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"audio":"optional","durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["360p","540p","720p","1080p"]}]},
    {"id":"pixverse-v6-max-global-t2v","label":"pixverse-v6-max-global-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["360p","540p","720p","1080p"]}]},
    {"id":"pixverse-v6-max-i2v","label":"pixverse-v6-max-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"audio":"optional","durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["360p","540p","720p","1080p"]}]},
    {"id":"pixverse-v6-max-t2v","label":"pixverse-v6-max-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["360p","540p","720p","1080p"]}]},
    {"id":"pixverse-v7","label":"pixverse-v7","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:30","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60],"resolution":["480p","720p","1080p","2k"]}]},
    {"id":"seedance-2.0-fast-i2v","label":"seedance-2.0-fast-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-fast-multi","label":"seedance-2.0-fast-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-fast-t2v","label":"seedance-2.0-fast-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-fast-i2v","label":"seedance-2.0-global-fast-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-fast-multi","label":"seedance-2.0-global-fast-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-fast-t2v","label":"seedance-2.0-global-fast-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-mini-i2v","label":"seedance-2.0-global-mini-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-mini-multi","label":"seedance-2.0-global-mini-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-mini-t2v","label":"seedance-2.0-global-mini-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-global-standard-i2v","label":"seedance-2.0-global-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.0-global-standard-multi","label":"seedance-2.0-global-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.0-global-standard-t2v","label":"seedance-2.0-global-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.0-mini-i2v","label":"seedance-2.0-mini-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-mini-multi","label":"seedance-2.0-mini-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-mini-t2v","label":"seedance-2.0-mini-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k"]}]},
    {"id":"seedance-2.0-standard-i2v","label":"seedance-2.0-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.0-standard-multi","label":"seedance-2.0-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:9","videoReference:3","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.0-standard-t2v","label":"seedance-2.0-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["480p","720p","1080p","2k","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.5-flash-i2v","label":"seedance-2.5-flash-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-flash-multi","label":"seedance-2.5-flash-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-flash-t2v","label":"seedance-2.5-flash-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-global-flash-i2v","label":"seedance-2.5-global-flash-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-global-flash-multi","label":"seedance-2.5-global-flash-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-global-flash-t2v","label":"seedance-2.5-global-flash-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"seedance-2.5-global-standard-i2v","label":"seedance-2.5-global-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.5-global-standard-multi","label":"seedance-2.5-global-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.5-global-standard-t2v","label":"seedance-2.5-global-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.5-lowprice","label":"seedance-2.5-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:30","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p"]}]},
    {"id":"seedance-2.5-standard-i2v","label":"seedance-2.5-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.5-standard-multi","label":"seedance-2.5-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.5-standard-t2v","label":"seedance-2.5-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p","2k","4k","native1080p"]}]},
    {"id":"seedance-2.6-flash-i2v","label":"seedance-2.6-flash-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}]},
    {"id":"seedance-2.6-flash-lowprice","label":"seedance-2.6-flash-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}]},
    {"id":"seedance-2.6-flash-multi","label":"seedance-2.6-flash-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}]},
    {"id":"seedance-2.6-flash-t2v","label":"seedance-2.6-flash-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","1080p"]}]},
    {"id":"seedance-2.6-global-flash-i2v","label":"seedance-2.6-global-flash-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","native1080p"]}]},
    {"id":"seedance-2.6-global-flash-multi","label":"seedance-2.6-global-flash-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","native1080p"]}]},
    {"id":"seedance-2.6-global-flash-t2v","label":"seedance-2.6-global-flash-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p","native1080p"]}]},
    {"id":"seedance-2.6-global-standard-i2v","label":"seedance-2.6-global-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.6-global-standard-multi","label":"seedance-2.6-global-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.6-global-standard-t2v","label":"seedance-2.6-global-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.6-lowprice","label":"seedance-2.6-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p"]}]},
    {"id":"seedance-2.6-standard-i2v","label":"seedance-2.6-standard-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.6-standard-multi","label":"seedance-2.6-standard-multi","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:30","videoReference:10","audioReference:10"]],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"seedance-2.6-standard-t2v","label":"seedance-2.6-standard-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["720p","1080p","4k","native1080p","native4k"]}]},
    {"id":"Topaz-Upscale-LowPirce","label":"Topaz-Upscale-LowPirce","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["720p","1080p","2K","4K"]}]},
    {"id":"vidu-q3-ad-r2v","label":"vidu-q3-ad-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7"]]},
    {"id":"vidu-q3-ad-short-play","label":"vidu-q3-ad-short-play","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"vidu-q3-drama-r2v","label":"vidu-q3-drama-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7"]]},
    {"id":"vidu-q3-drama-short-play","label":"vidu-q3-drama-short-play","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"vidu-q3-mix-r2v","label":"vidu-q3-mix-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7"]]},
    {"id":"vidu-q3-pro-fast-i2v","label":"vidu-q3-pro-fast-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"vidu-q3-pro-fast-start-end","label":"vidu-q3-pro-fast-start-end","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["startEndRequired"]},
    {"id":"vidu-q3-pro-fast-t2v","label":"vidu-q3-pro-fast-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"vidu-q3-pro-i2v","label":"vidu-q3-pro-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"vidu-q3-pro-start-end","label":"vidu-q3-pro-start-end","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["startEndRequired"]},
    {"id":"vidu-q3-pro-t2v","label":"vidu-q3-pro-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"vidu-q3-r2v","label":"vidu-q3-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:7"]]},
    {"id":"vidu-q3-turbo-i2v","label":"vidu-q3-turbo-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"]},
    {"id":"vidu-q3-turbo-start-end","label":"vidu-q3-turbo-start-end","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["startEndRequired"]},
    {"id":"vidu-q3-turbo-t2v","label":"vidu-q3-turbo-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"]},
    {"id":"vidu-q4-preview-global-i2v","label":"vidu-q4-preview-global-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16],"resolution":["540p","720p","1080p","2k","4k"]}]},
    {"id":"vidu-q4-preview-global-r2v","label":"vidu-q4-preview-global-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:15","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16],"resolution":["540p","720p","1080p","2k","4k"]}]},
    {"id":"vidu-q4-preview-i2v","label":"vidu-q4-preview-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage"],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16],"resolution":["540p","720p","1080p","2k","4k"]}]},
    {"id":"vidu-q4-preview-r2v","label":"vidu-q4-preview-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:15","audioReference:3"]],"audio":"optional","durationResolutionMap":[{"duration":[3,4,5,6,7,8,9,10,11,12,13,14,15,16],"resolution":["540p","720p","1080p","2k","4k"]}]},
    {"id":"vivix-w1.2-global","label":"vivix-w1.2-global","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:8","videoReference:4","audioReference:4"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","1440p"]}]},
    {"id":"vivix-w1.2-global-auto","label":"vivix-w1.2-global-auto","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:8","videoReference:4","audioReference:4"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","1440p"]}]},
    {"id":"vivix-w1.2-global-fast","label":"vivix-w1.2-global-fast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:8","videoReference:4","audioReference:4"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","1440p"]}]},
    {"id":"vivix-w1.2-global-ultrafast","label":"vivix-w1.2-global-ultrafast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:8","videoReference:4","audioReference:4"]],"durationResolutionMap":[{"duration":[5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p","1440p"]}]},
    {"id":"volc-subtitle-erase","label":"volc-subtitle-erase","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"vosr2-video-upscale","label":"vosr2-video-upscale","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]]},
    {"id":"wan-2.7-spicy-i2v","label":"wan-2.7-spicy-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage",["imageReference:1","audioReference:1"]],"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15],"resolution":["720p","1080p"]}]},
    {"id":"wan-3.0-global-i2v","label":"wan-3.0-global-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-global-prime-i2v","label":"wan-3.0-global-prime-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-global-prime-r2v","label":"wan-3.0-global-prime-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-global-prime-t2v","label":"wan-3.0-global-prime-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-global-r2v","label":"wan-3.0-global-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-global-t2v","label":"wan-3.0-global-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-i2v","label":"wan-3.0-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-prime-i2v","label":"wan-3.0-prime-i2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["singleImage","endFrameOptional"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-prime-r2v","label":"wan-3.0-prime-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-prime-t2v","label":"wan-3.0-prime-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-r2v","label":"wan-3.0-r2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["imageReference:10","videoReference:5","audioReference:5"]],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"wan-3.0-t2v","label":"wan-3.0-t2v","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"audio":"optional","durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480P","720P","1080P"]}]},
    {"id":"zhenzhen-upscaler","label":"zhenzhen-upscaler","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":[["videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["720p","1080p","2k","4k"]}]},
    {"id":"zhenzhen-video-g-omni-1.1-flash-lowprice","label":"zhenzhen-video-g-omni-1.1-flash-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:3","videoReference:1"]],"durationResolutionMap":[{"duration":[4,6,8,10],"resolution":["720p","1080p","4k"]}]},
    {"id":"zhenzhen-video-g-omni-1.2-flash-lowprice","label":"zhenzhen-video-g-omni-1.2-flash-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:7","videoReference:1"]],"durationResolutionMap":[{"duration":[4,6,8,10,12,15],"resolution":["720p"]}]},
    {"id":"zhenzhen-video-g-omni-flash","label":"zhenzhen-video-g-omni-flash","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:16","videoReference:1"]],"durationResolutionMap":[{"duration":[],"resolution":["720p"]}]},
    {"id":"zhenzhen-video-g-omni-flash-lowprice","label":"zhenzhen-video-g-omni-flash-lowprice","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:3","videoReference:1"]],"durationResolutionMap":[{"duration":[4,6,8,10],"resolution":["720p","1080p","4k"]}]},
    {"id":"zhenzhen-video-gk-v15","label":"zhenzhen-video-gk-v15","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:7"]],"durationResolutionMap":[{"duration":[6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"resolution":["480p","720p"]}]},
    {"id":"zhenzhen-video-muse","label":"zhenzhen-video-muse","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text",["imageReference:9"]],"audio":true,"durationResolutionMap":[{"duration":[2,3,4,5,6,7,8,9,10],"resolution":["720p"]}]},
    {"id":"zhenzhen-video-muse2","label":"zhenzhen-video-muse2","type":"video","rules":[{"type":"select","field":"generationType","title":"视频用途（generation_type）","value":"auto","options":[{"label":"自动（只连 1 段视频时续拍）","value":"auto"},{"label":"参考：改片、借用动作或运镜","value":"reference"},{"label":"续拍：只连 1 段视频","value":"extend"}]},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage",["imageReference:20","videoReference:1","audioReference:1"]],"audio":true,"durationResolutionMap":[{"duration":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60],"resolution":["720p"]}]},
    {"id":"zhenzhen-video-v31-fast","label":"zhenzhen-video-v31-fast","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional",["imageReference:3"]],"durationResolutionMap":[{"duration":[8],"resolution":["720p","1080p","4k"]}]},
    {"id":"zhenzhen-video-v31-lite","label":"zhenzhen-video-v31-lite","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text"],"durationResolutionMap":[{"duration":[8],"resolution":["720p","1080p","4k"]}]},
    {"id":"zhenzhen-video-v31-quality","label":"zhenzhen-video-v31-quality","type":"video","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"mode":["text","singleImage","endFrameOptional"],"durationResolutionMap":[{"duration":[8],"resolution":["720p","1080p","4k"]}]},
    {"id":"bytedance-seed/seed-tts-3-0","label":"bytedance-seed/seed-tts-3-0","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Sarah（默认）","voice":"multi_female_sarah_v3_uranus_bigtts"},{"title":"Tim","voice":"multi_male_tim_v3_uranus_bigtts"},{"title":"Dacey","voice":"multi_female_dacey_v3_uranus_bigtts"},{"title":"Marcus","voice":"multi_male_marcus_v3_uranus_bigtts"},{"title":"Jenny","voice":"multi_female_jenny_v3_uranus_bigtts"},{"title":"David","voice":"multi_male_david_v3_uranus_bigtts"}]},
    {"id":"comfyui-indextts2","label":"comfyui-indextts2","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"comfyui-voxcpm2","label":"comfyui-voxcpm2","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"dola-seed-audio-1.5","label":"dola-seed-audio-1.5","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"dola-seed-audio-1.5-separation","label":"dola-seed-audio-1.5-separation","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"dola-seed-audio-1.5-video-voice-over","label":"dola-seed-audio-1.5-video-voice-over","type":"audio","rules":[{"type":"input","field":"videoUrl","title":"视频 URL（metadata.video_url）","value":"","props":{"placeholder":"公开可访问的 MP4 / MOV 视频直链"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"doubao-seed-audio-1.0","label":"doubao-seed-audio-1.0","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Vivi（多语种女声）","voice":"zh_female_vv_uranus_bigtts"},{"title":"小何（多语种女声）","voice":"zh_female_xiaohe_uranus_bigtts"},{"title":"云舟（多语种男声）","voice":"zh_male_m191_uranus_bigtts"},{"title":"小天（多语种男声）","voice":"zh_male_taocheng_uranus_bigtts"},{"title":"魅力苏菲（女声）","voice":"zh_female_sophie_uranus_bigtts"},{"title":"少年梓辛（男声）","voice":"zh_male_shaonianzixin_uranus_bigtts"},{"title":"Tim（美式男声）","voice":"en_male_tim_uranus_bigtts"},{"title":"Dacey（美式女声）","voice":"en_female_dacey_uranus_bigtts"}]},
    {"id":"doubao-seed-audio-1.5","label":"doubao-seed-audio-1.5","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"doubao-seed-audio-1.5-separation","label":"doubao-seed-audio-1.5-separation","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"doubao-seed-audio-1.5-video-voice-over","label":"doubao-seed-audio-1.5-video-voice-over","type":"audio","rules":[{"type":"input","field":"videoUrl","title":"视频 URL（metadata.video_url）","value":"","props":{"placeholder":"公开可访问的 MP4 / MOV 视频直链"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"doubao-seed-tts-2.0","label":"doubao-seed-tts-2.0","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Vivi（多语种女声）","voice":"zh_female_vv_uranus_bigtts"},{"title":"小何（多语种女声）","voice":"zh_female_xiaohe_uranus_bigtts"},{"title":"云舟（多语种男声）","voice":"zh_male_m191_uranus_bigtts"},{"title":"小天（多语种男声）","voice":"zh_male_taocheng_uranus_bigtts"},{"title":"魅力苏菲（女声）","voice":"zh_female_sophie_uranus_bigtts"},{"title":"少年梓辛（男声）","voice":"zh_male_shaonianzixin_uranus_bigtts"},{"title":"Tim（美式男声）","voice":"en_male_tim_uranus_bigtts"},{"title":"Dacey（美式女声）","voice":"en_female_dacey_uranus_bigtts"}]},
    {"id":"flowmusic-generation","label":"flowmusic-generation","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"inworld-tts-2","label":"inworld-tts-2","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Mei（中文）","voice":"Mei"},{"title":"Jing（中文）","voice":"Jing"},{"title":"Ming（中文）","voice":"Ming"},{"title":"Xiaoyin（中文）","voice":"Xiaoyin"},{"title":"Xinyi（中文）","voice":"Xinyi"},{"title":"Yichen（中文）","voice":"Yichen"},{"title":"Alex（美式英语）","voice":"Alex"},{"title":"Ashley（美式英语）","voice":"Ashley"},{"title":"Sarah（美式英语）","voice":"Sarah"},{"title":"Oliver（英式英语）","voice":"Oliver"}]},
    {"id":"inworld-tts-2-flash","label":"inworld-tts-2-flash","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Mei（中文）","voice":"Mei"},{"title":"Jing（中文）","voice":"Jing"},{"title":"Ming（中文）","voice":"Ming"},{"title":"Xiaoyin（中文）","voice":"Xiaoyin"},{"title":"Xinyi（中文）","voice":"Xinyi"},{"title":"Yichen（中文）","voice":"Yichen"},{"title":"Alex（美式英语）","voice":"Alex"},{"title":"Ashley（美式英语）","voice":"Ashley"},{"title":"Sarah（美式英语）","voice":"Sarah"},{"title":"Oliver（英式英语）","voice":"Oliver"}]},
    {"id":"kling-lip-sync-tts","label":"kling-lip-sync-tts","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"minimax-music-2.6","label":"minimax-music-2.6","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"minimax-speech-2.8-hd","label":"minimax-speech-2.8-hd","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"minimax-speech-2.8-turbo","label":"minimax-speech-2.8-turbo","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-o2-song","label":"mureka-o2-song","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v8-bgm","label":"mureka-v8-bgm","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v9-bgm","label":"mureka-v9-bgm","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v9-song","label":"mureka-v9-song","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v9.5-instrumental","label":"mureka-v9.5-instrumental","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v9.5-song","label":"mureka-v9.5-song","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"mureka-v9.5-soundtrack","label":"mureka-v9.5-soundtrack","type":"audio","rules":[{"type":"input","field":"videoUrl","title":"视频 URL（metadata.video_url）","value":"","props":{"placeholder":"公开可访问的 MP4 / MOV 视频直链"}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"qwen-audio-3.1-tts-flash","label":"qwen-audio-3.1-tts-flash","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"于小云","voice":"yuxiaoyun_v3.1"},{"title":"乔小娇","voice":"qiaoxiaojiao_v3.1"},{"title":"夏小晨","voice":"xiaxiaochen_v3.1"},{"title":"安明远","voice":"anmingyuan_v3.1"},{"title":"温怀清","voice":"wenhuaiqing_v3.1"},{"title":"谢舒柔","voice":"xieshurou_v3.1"},{"title":"闻怀之","voice":"wenhuaizhi_v3.1"},{"title":"霍拙石","voice":"huozhuoshi_v3.1"},{"title":"叶清禾","voice":"yeqinghe_v3.1"},{"title":"许言初","voice":"xuyanchu_v3.1"},{"title":"Bella（中英）","voice":"loongbella_v3.1"}]},
    {"id":"qwen-audio-3.1-tts-next","label":"qwen-audio-3.1-tts-next","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"qwen-audio-3.1-tts-plus","label":"qwen-audio-3.1-tts-plus","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"龙安欢","voice":"longanhuan_v3.1"},{"title":"龙安灵心","voice":"longanlingxin_v3.1"},{"title":"龙安风悦","voice":"longanfengyue_v3.1"},{"title":"许南川","voice":"xunanchuan_v3.1"}]},
    {"id":"qwen/qwen3-tts-1.7b","label":"qwen/qwen3-tts-1.7b","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Vivian（明亮女声）","voice":"vivian"},{"title":"Serena（温柔女声）","voice":"serena"},{"title":"Uncle Fu（醇厚男声）","voice":"uncle_fu"},{"title":"Dylan（北京话男声）","voice":"dylan"},{"title":"Eric（四川话男声）","voice":"eric"},{"title":"Ryan（英语男声）","voice":"ryan"},{"title":"Aiden（美式男声）","voice":"aiden"},{"title":"Ono Anna（日语女声）","voice":"ono_anna"},{"title":"Sohee（韩语女声）","voice":"sohee"}]},
    {"id":"qwen3-tts-flash","label":"qwen3-tts-flash","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"芊悦 Cherry","voice":"Cherry"},{"title":"苏瑶 Serena","voice":"Serena"},{"title":"晨煦 Ethan","voice":"Ethan"},{"title":"千雪 Chelsie","voice":"Chelsie"},{"title":"茉兔 Momo","voice":"Momo"},{"title":"十三 Vivian","voice":"Vivian"},{"title":"月白 Moon","voice":"Moon"},{"title":"四月 Maia","voice":"Maia"},{"title":"凯 Kai","voice":"Kai"},{"title":"詹妮弗 Jennifer","voice":"Jennifer"},{"title":"甜茶 Ryan","voice":"Ryan"},{"title":"艾登 Aiden","voice":"Aiden"},{"title":"阿强 Rocky（粤语）","voice":"Rocky"},{"title":"阿清 Kiki（粤语）","voice":"Kiki"},{"title":"晴儿 Sunny（四川话）","voice":"Sunny"},{"title":"上海话 Jada","voice":"Jada"}]},
    {"id":"stepfun/stepaudio-3-tts","label":"stepfun/stepaudio-3-tts","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Lively Girl","voice":"lively-girl"},{"title":"Lively Breezy Female","voice":"livelybreezy-female"},{"title":"Elegant Gentle Female","voice":"elegantgentle-female"},{"title":"Magnetic Voiced Male","voice":"magnetic-voiced-male"},{"title":"Vibrant Youth","voice":"vibrant-youth"},{"title":"Soft Spoken Gentleman","voice":"soft-spoken-gentleman"},{"title":"自信男声","voice":"zixinnansheng"}]},
    {"id":"suno-generation","label":"suno-generation","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"suno-inspo","label":"suno-inspo","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"suno-sounds","label":"suno-sounds","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"suno-upload-cover","label":"suno-upload-cover","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"suno-upload-extend","label":"suno-upload-extend","type":"audio","rules":[{"type":"inputNumber","field":"continueAt","title":"延伸起点（秒，continue_at）","value":10,"props":{"min":1,"step":1}},{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
    {"id":"voxtral-mini-tts-3.1","label":"voxtral-mini-tts-3.1","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Mei（中文女声）","voice":"voice_3142"},{"title":"James（美式男声）","voice":"voice_3150"},{"title":"Sheila（美式女声）","voice":"voice_478"},{"title":"Hugo（英式男声）","voice":"voice_3149"},{"title":"Marie（法语女声）","voice":"voice_592"},{"title":"Haruto（日语男声）","voice":"voice_3133"},{"title":"Sung（韩语）","voice":"voice_3136"}]},
    {"id":"zhenzhen/gm-2.5-flash-tts","label":"zhenzhen/gm-2.5-flash-tts","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Zephyr","voice":"Zephyr"},{"title":"Puck","voice":"Puck"},{"title":"Charon","voice":"Charon"},{"title":"Kore","voice":"Kore"},{"title":"Fenrir","voice":"Fenrir"},{"title":"Leda","voice":"Leda"},{"title":"Orus","voice":"Orus"},{"title":"Aoede","voice":"Aoede"},{"title":"Callirrhoe","voice":"Callirrhoe"},{"title":"Autonoe","voice":"Autonoe"},{"title":"Enceladus","voice":"Enceladus"},{"title":"Iapetus","voice":"Iapetus"},{"title":"Umbriel","voice":"Umbriel"},{"title":"Algieba","voice":"Algieba"},{"title":"Despina","voice":"Despina"},{"title":"Erinome","voice":"Erinome"},{"title":"Algenib","voice":"Algenib"},{"title":"Rasalgethi","voice":"Rasalgethi"},{"title":"Laomedeia","voice":"Laomedeia"},{"title":"Achernar","voice":"Achernar"},{"title":"Alnilam","voice":"Alnilam"},{"title":"Schedar","voice":"Schedar"},{"title":"Gacrux","voice":"Gacrux"},{"title":"Pulcherrima","voice":"Pulcherrima"},{"title":"Achird","voice":"Achird"},{"title":"Zubenelgenubi","voice":"Zubenelgenubi"},{"title":"Vindemiatrix","voice":"Vindemiatrix"},{"title":"Sadachbia","voice":"Sadachbia"},{"title":"Sadaltager","voice":"Sadaltager"},{"title":"Sulafat","voice":"Sulafat"}]},
    {"id":"zhenzhen/gm-2.5-pro-tts","label":"zhenzhen/gm-2.5-pro-tts","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}],"voices":[{"title":"Zephyr","voice":"Zephyr"},{"title":"Puck","voice":"Puck"},{"title":"Charon","voice":"Charon"},{"title":"Kore","voice":"Kore"},{"title":"Fenrir","voice":"Fenrir"},{"title":"Leda","voice":"Leda"},{"title":"Orus","voice":"Orus"},{"title":"Aoede","voice":"Aoede"},{"title":"Callirrhoe","voice":"Callirrhoe"},{"title":"Autonoe","voice":"Autonoe"},{"title":"Enceladus","voice":"Enceladus"},{"title":"Iapetus","voice":"Iapetus"},{"title":"Umbriel","voice":"Umbriel"},{"title":"Algieba","voice":"Algieba"},{"title":"Despina","voice":"Despina"},{"title":"Erinome","voice":"Erinome"},{"title":"Algenib","voice":"Algenib"},{"title":"Rasalgethi","voice":"Rasalgethi"},{"title":"Laomedeia","voice":"Laomedeia"},{"title":"Achernar","voice":"Achernar"},{"title":"Alnilam","voice":"Alnilam"},{"title":"Schedar","voice":"Schedar"},{"title":"Gacrux","voice":"Gacrux"},{"title":"Pulcherrima","voice":"Pulcherrima"},{"title":"Achird","voice":"Achird"},{"title":"Zubenelgenubi","voice":"Zubenelgenubi"},{"title":"Vindemiatrix","voice":"Vindemiatrix"},{"title":"Sadachbia","voice":"Sadachbia"},{"title":"Sadaltager","voice":"Sadaltager"},{"title":"Sulafat","voice":"Sulafat"}]},
    {"id":"zhenzhen/lyria-4","label":"zhenzhen/lyria-4","type":"audio","rules":[{"type":"input","field":"extraInput","title":"额外参数（JSON）","value":"","props":{"type":"textarea","rows":2,"placeholder":"可选，合并进请求体（metadata 浅合并），例如 {\"seed\": 42}"}}]},
  ],
  async getBalance(): Promise<ProviderBalance> {
    const context = this as ProviderContext;
    const { data } = await call<{ data?: { amount?: unknown; used_amount?: unknown; display_type?: unknown } }>(context, "/api/usage/wallet/");
    const wallet = asObject(data?.data ?? data);
    const balance = Number(wallet.amount);
    if (!Number.isFinite(balance)) throw new Error("ZZAI：余额查询未返回有效金额");
    const used = Number(wallet.used_amount);
    return {
      balance,
      unit: typeof wallet.display_type === "string" && wallet.display_type ? wallet.display_type : "CNY",
      ...(Number.isFinite(used) ? { totalConsumption: used } : {}),
    };
  },
  async getPrice(request: ProviderPriceRequest): Promise<ProviderPrice | null> {
    const context = this as ProviderContext;
    if (!String(context.config.apiKey ?? "").trim()) return null;
    const target = buildEstimatePayload(request);
    if (!target) return null;
    try {
      const { data } = await call<{ estimate_available?: boolean; amount?: unknown; currency?: unknown; approximate?: boolean; range?: { low?: unknown; high?: unknown } }>(
        context,
        target.path,
        { method: "POST", body: JSON.stringify(mergePayload(target.body, extraInput(request.other))) },
      );
      if (!data?.estimate_available) return null;
      const amount = Number(data.amount);
      if (!Number.isFinite(amount)) return null;
      const currency = typeof data.currency === "string" && data.currency ? data.currency : "CNY";
      const prefix = currency === "CNY" ? "¥" : `${currency} `;
      const low = Number(data.range?.low);
      const high = Number(data.range?.high);
      const rangeTip = Number.isFinite(low) && Number.isFinite(high) && low !== high ? `区间 ${prefix}${low}–${prefix}${high}` : "";
      const tips = [data.approximate ? "预估价（按实际结算）" : "固定价", rangeTip].filter(Boolean).join("，");
      return { price: `${prefix}${amount}`, tips };
    } catch {
      return null;
    }
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const task = await buildImage(request.model, request, uploader(context));
    return runTask(context, "image", task, request.other);
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const task = await buildVideo(request.model, request, uploader(context));
    return runTask(context, "video", task, request.other);
  },
  async generateAudio(request: AudioRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const task = await buildAudio(request.model, request, uploader(context));
    return runTask(context, "audio", task, request.other);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { endpointKind, mediaType, taskId } = data;
    const validKinds: EndpointKind[] = ["video", "videoGen", "minimaxV2", "image", "midjourney", "audio", "music"];
    if (data.kind !== "zzai" || !validKinds.includes(endpointKind as EndpointKind)
      || !["image", "video", "audio"].includes(String(mediaType)) || typeof taskId !== "string" || !taskId) {
      throw failed("任务恢复数据无效");
    }
    return poll(context, endpointKind as EndpointKind, taskId, mediaType as MediaKind);
  },
} satisfies ProviderDefinition<typeof rules>;
