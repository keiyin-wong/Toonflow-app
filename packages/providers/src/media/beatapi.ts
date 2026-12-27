// BeatAPI（https://beatapi.io，接口 https://api.beatapi.io）作为 Toonflow 媒体模型供应商；与 Freebeat、Openbeat 无关。
// 只接入 Muse Video 2。字段依据 https://beatapi.io/docs/api-reference/video-api/muse-video-2，
// 上传、轮询与保留时间依据 https://beatapi.io/docs/quick-guide，错误码依据 https://beatapi.io/docs/errors。

const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "在 https://beatapi.io/dashboard/apikeys 创建" },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "API 地址",
    value: "https://api.beatapi.io",
    props: { placeholder: "https://api.beatapi.io（不要加 /v1）" },
  },
] as const;

type Input = Record<string, unknown>;
type MediaKind = "image" | "video" | "audio";
type ReferencedVideoRequest = VideoRequest & {
  referenceOrder?: ({ type: MediaKind; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};
type Reference = { url: string } | { data: Uint8Array; mimeType: string };

const maxFileSize = 50 * 1024 * 1024;
const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
const kinds: Record<MediaKind, { label: string; tag: string; max: number; mimeTypes: string[]; formats: string }> = {
  image: { label: "图片", tag: "@Image", max: 20, mimeTypes: ["image/png", "image/jpeg", "image/webp"], formats: "PNG、JPG、WebP" },
  video: { label: "视频", tag: "@Video", max: 5, mimeTypes: ["video/mp4", "video/quicktime"], formats: "MP4、MOV" },
  // 模型还接受 OGG、FLAC 链接，但上传接口不收；上传接口收 AAC，但模型不收。
  audio: { label: "音频", tag: "@Audio", max: 5, mimeTypes: ["audio/mpeg", "audio/wav", "audio/mp4"], formats: "MP3、WAV、M4A" },
};

const errorHints: Record<string, string> = {
  bad_request: "请求参数或素材不符合要求",
  content_policy_violation: "提示词、素材或结果没有通过内容审核，请修改后再试",
  missing_api_key: "没有发送 API Key",
  invalid_api_key: "API Key 无效、过期、已停用或额度用完",
  insufficient_credits: "余额不足，请充值或缩短时长",
  forbidden: "没有权限；新账号要先充值一次才能使用付费模型",
  rate_limit_exceeded: "请求太频繁，请稍后再试",
  processing_unavailable: "模型暂时不可用",
  processing_timeout: "处理超时",
  processing_failed: "BeatAPI 处理失败",
  result_transfer_failed: "BeatAPI 没能保存文件",
  task_cancelled: "任务在排队时被取消",
};

function failed(message: string) {
  return Object.assign(new Error(`BeatAPI：${message}`), { code: "MEDIA_TASK_FAILED" });
}

function asObject(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function cfg(context: ProviderContext) {
  const apiKey = String(context.config.apiKey ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!apiKey) throw new Error("BeatAPI：请先在供应商设置中填写 API Key");
  const baseUrl = (String(context.config.baseUrl ?? "").trim() || "https://api.beatapi.io").replace(/\/+$/, "").replace(/\/v1$/i, "");
  if (!/^https:\/\/[^/]/i.test(baseUrl)) throw new Error("BeatAPI：API 地址须以 https:// 开头");
  return { apiKey, baseUrl };
}

/** 单次请求，从不自动重试；收到明确的 HTTP 错误时错误带 status，连接中断时没有。 */
async function call(context: ProviderContext, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Input> {
  const { apiKey, baseUrl } = cfg(context);
  let response: Response;
  let text: string;
  try {
    response = await context.tool.fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${apiKey}`, "User-Agent": "Toonflow-BeatAPI/1.0", ...init.headers as Record<string, string> },
      // 不跟随跳转，避免把密钥带到别的地址。
      redirect: "manual",
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
    text = await response.text();
  } catch (error) {
    context.signal?.throwIfAborted();
    throw new Error(`BeatAPI：连接中断或超时：${context.tool.errorMessage(error) || "网络错误"}`);
  }
  let body: Input = {};
  try { body = asObject(JSON.parse(text)); } catch { /* 网络边缘的错误页不是 JSON，下面按状态码说明。 */ }
  if (!response.ok) {
    const info = asObject(body.error);
    const code = String(info.code ?? "");
    const detail = [errorHints[code], context.tool.errorMessage(info.message)].filter(Boolean).join("：") || "请求失败";
    const ids = [`HTTP ${response.status}`, code, info.request_id ? `request_id: ${info.request_id}` : ""].filter(Boolean).join("，");
    throw Object.assign(new Error(`BeatAPI：${detail}（${ids}）`), { status: response.status });
  }
  return asObject(body.data);
}

/** 读 MP4/MOV 的 moov/mvhd 时长；读不出时返回 undefined，由 BeatAPI 在扣费前检查。 */
function videoSeconds(data: Uint8Array): number | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const find = (type: string, from: number, to: number): [number, number] | undefined => {
    for (let at = from; at + 16 <= to;) {
      const short = view.getUint32(at);
      const head = short === 1 ? 16 : 8;
      const size = short === 1 ? Number(view.getBigUint64(at + 8)) : short || to - at;
      if (size < head) return undefined;
      if (String.fromCharCode(...data.subarray(at + 4, at + 8)) === type) return [at + head, Math.min(at + size, to)];
      at += size;
    }
    return undefined;
  };
  const moov = find("moov", 0, data.byteLength);
  const mvhd = moov && find("mvhd", ...moov);
  if (!mvhd || mvhd[1] - mvhd[0] < 32) return undefined;
  const long = data[mvhd[0]] === 1;
  const scale = view.getUint32(mvhd[0] + (long ? 20 : 12));
  const duration = long ? Number(view.getBigUint64(mvhd[0] + 24)) : view.getUint32(mvhd[0] + 16);
  // 全 1 表示时长未知。
  return scale && duration < (long ? 2 ** 63 : 0xffffffff) ? duration / scale : undefined;
}

/** 本地检查一个参考素材；公网 https 链接原样使用，其余解码成待上传的字节。 */
function readReference(input: MediaInput, kind: MediaKind, index: number): Reference {
  const { label, mimeTypes, formats } = kinds[kind];
  const name = `第 ${index + 1} 个参考${label}`;
  let data: Uint8Array;
  let mimeType = input.mimeType ?? "";
  if (input.type === "binary") data = input.data;
  else {
    const value = input.type === "base64" ? input.data : input.url;
    if (/^https:\/\//i.test(value)) return { url: value };
    const prefix = /^data:([^;,]+)[^,]*;base64,/i.exec(value);
    if (input.type === "url" && !prefix) throw new Error(`BeatAPI：${name}须为公网 https 链接或本地文件`);
    data = new Uint8Array(Buffer.from(prefix ? value.slice(prefix[0].length) : value, "base64"));
    mimeType = prefix?.[1] ?? mimeType;
  }
  mimeType = mimeType.split(";")[0].trim().toLowerCase();
  if (!mimeTypes.includes(mimeType)) throw new Error(`BeatAPI：${name}的格式（${mimeType || "未知"}）不支持，本地${label}只能用 ${formats}`);
  if (!data.byteLength) throw new Error(`BeatAPI：${name}是空文件`);
  if (data.byteLength > maxFileSize) throw new Error(`BeatAPI：${name}有 ${(data.byteLength / 1024 / 1024).toFixed(1)} MB，单个文件不能超过 50 MB`);
  // 不足 1 秒的误差交给 BeatAPI 判断。
  if (kind === "video" && (videoSeconds(data) ?? 0) >= 121) throw new Error(`BeatAPI：${name}超过 120 秒`);
  return { data, mimeType };
}

/** POST /v1/files 接受原始文件正文；返回的 https 链接至少保留 72 小时。 */
async function upload(context: ProviderContext, reference: Reference): Promise<string> {
  if ("url" in reference) return reference.url;
  const { url } = await call(context, "/v1/files", {
    method: "POST",
    headers: { "Content-Type": reference.mimeType },
    // Blob 自带长度；接口拒绝没有 Content-Length 的分块上传。
    body: new Blob([new Uint8Array(reference.data)], { type: reference.mimeType }),
    // 按至少约 50 KB/s 放宽。
  }, 60_000 + Math.ceil(reference.data.byteLength / 50));
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) throw new Error("BeatAPI：素材上传后没有返回 https 链接");
  return url;
}

/**
 * 把 {{ref N}} 换成 @Image1、@Video1、@Audio1：每类素材各自从 1 编号，顺序与 reference_images / videos / audios 数组一致。
 * 画布可交错连接各类素材，须由宿主传入 referenceOrder；缺省时按图片、视频、音频的顺序计数。
 */
function referencePrompt(request: ReferencedVideoRequest): string {
  const order = request.referenceOrder ?? (["image", "video", "audio"] as const)
    .flatMap(type => (request[`${type}s`] ?? []).map((_item, index) => ({ type, index })));
  return String(request.prompt ?? "").replace(/\{\{ref (\d+)\}\}/g, (marker: string, value: string, offset: number, source: string) => {
    const reference = order[Number(value) - 1];
    if (!reference) throw new Error(`BeatAPI：引用标记 ${marker} 没有对应素材，请重新选择引用`);
    if (!("index" in reference)) return `参考 ${value}`;
    // 后面紧跟字母数字时加空格，避免 @Image1 与“2 个人”连成 @Image12。
    return `${kinds[reference.type].tag}${reference.index + 1}${/^\w/.test(source.slice(offset + marker.length)) ? " " : ""}`;
  }).trim();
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
  const deadline = Date.now() + 30 * 60_000;
  let errors = 0;
  while (true) {
    let task: Input;
    try {
      task = await call(context, `/v1/tasks/${encodeURIComponent(taskId)}`, {}, 60_000);
      if (!["queued", "processing", "succeeded", "failed"].includes(String(task.status))) throw new Error("BeatAPI：任务状态无法识别");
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
    if (task.status === "failed") {
      const code = String(task.error_code ?? "");
      const charged = asObject(task.usage).credits_charged;
      const detail = [errorHints[code], context.tool.errorMessage(task.error_message)].filter(Boolean).join("：") || "没有说明原因";
      throw failed(`生成失败：${detail}（${[code, typeof charged === "number" ? `BeatAPI 标明扣费 $${charged}` : "", `任务 ID：${taskId}`].filter(Boolean).join("，")}）`);
    }
    if (task.status === "succeeded") {
      const output = asObject(task.output);
      const url = (Array.isArray(output.media) ? output.media : []).map(asObject).find(item => item.type === "video")?.url ?? output.url;
      if (typeof url !== "string" || !/^https:\/\//i.test(url)) throw new Error(`BeatAPI：任务已完成，但没有返回视频链接（任务 ID：${taskId}）`);
      // 宿主拿到链接后立即下载保存，下载时不带密钥。
      return [{ type: "url", mediaType: "video", url, mimeType: "video/mp4" }];
    }
    if (Date.now() > deadline) {
      // 不标记 MEDIA_TASK_FAILED：任务仍可恢复查询。
      throw Object.assign(new Error(`BeatAPI：任务 ${taskId} 等待超过 30 分钟，远端可能仍在运行，请恢复任务继续查询，不要重新提交`), { taskId });
    }
    const seconds = Number(task.poll_after_seconds);
    await wait(context, (seconds > 0 ? Math.min(Math.max(seconds, 1), 60) : 8) * 1000);
  }
}

async function submit(context: ProviderContext, body: Input): Promise<string> {
  let reason = "没有返回任务 ID";
  try {
    const { id } = await call(context, "/v1/videos/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // 网络层若重发同一请求，BeatAPI 按此键返回原任务，不会再建一个。
        "Idempotency-Key": `toonflow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`,
      },
      body: JSON.stringify(body),
      // 不设本地超时：中途放弃时任务可能已受理。
    });
    if (typeof id === "string" && id) return id;
  } catch (error) {
    context.signal?.throwIfAborted();
    const { status, message } = error as { status?: number; message: string };
    if (status !== undefined && status < 500 && status !== 408) throw error;
    reason = message.replace(/^BeatAPI：/, "");
  }
  throw new Error(`BeatAPI：${reason}。没有自动重试；任务可能已受理并扣费，请先在 BeatAPI 控制台核对，再决定是否重新生成`);
}

export default {
  id: "beatapi",
  label: "BeatAPI",
  icon: "https://beatapi.io/favicon.ico",
  version: "1.0.0",
  apiUrl: "https://api.beatapi.io",
  readme: `## BeatAPI

使用 [BeatAPI](https://beatapi.io)（\`https://api.beatapi.io\`）生成 Muse Video 2 视频。它与 Freebeat、Openbeat 等名字相近的服务无关。

- **获取 API Key**：登录 beatapi.io，在 [API Keys](https://beatapi.io/dashboard/apikeys) 页面创建。新账号要先充值一次才能使用付费模型。
- **先试一次**：第一次请只生成一条 4 秒的视频，再到控制台核对实际扣费。
- **价格与退款**：BeatAPI 自称每秒 $0.01、失败全额退款。这些只是它自己的说法，没有人核实过，请以控制台的扣费记录为准。
- **本地文件怎么传**：本地参考素材会先上传到 BeatAPI 自己的文件服务（\`POST /v1/files\`），得到一个 https 链接后再提交任务。BeatAPI 说至少保留 72 小时，没有写明何时删除，也没有说明链接是否受保护，请当作拿到链接的人都能打开。不经过你的共享服务器。已经是公网 https 链接的素材直接使用。
- **参考素材**：图片最多 20 张、视频最多 5 段（每段不超过 120 秒）、音频最多 5 段，三类合计不超过 20 个，每个文件不超过 50 MB。本地文件支持 PNG、JPG、WebP、MP4、MOV、MP3、WAV、M4A。
- **首帧和尾帧**：BeatAPI 的 Muse Video 2 不支持。可以把图片作为参考图使用，并在提示词里说明用途，但不保证与首尾画面完全一致。
- **输出**：4–30 秒整数，仅 720p，可关闭声音；没有选择比例时为 16:9。
- **任务中断**：断线后请用“恢复任务”继续查询，不要重新提交。结果链接至少保留 72 小时，Toonflow 会在完成后立即下载。
`,
  rules,
  models: [
    {
      id: "muse-video-2",
      label: "Muse Video 2",
      type: "video",
      mode: ["text", ["imageReference:20", "videoReference:5", "audioReference:5"]],
      audio: "optional",
      durationResolutionMap: [{
        duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
        resolution: ["720p"],
      }],
    },
  ],
  async getBalance(): Promise<ProviderBalance> {
    const { credit_balance: balance } = await call(this as ProviderContext, "/v1/usage", {}, 60_000);
    if (typeof balance !== "number") throw new Error("BeatAPI：没有返回余额");
    return { balance, unit: "USD" };
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const { model, duration, ratio, resolution } = request;
    cfg(context);
    if (model !== "muse-video-2") throw new Error(`BeatAPI：不支持模型 ${model}`);
    if (request.firstFrame || request.lastFrame) throw new Error("BeatAPI：Muse Video 2 在 BeatAPI 上不支持首帧或尾帧，请改用参考模式，把图片作为参考图");
    if (duration !== undefined && (!Number.isInteger(duration) || duration < 4 || duration > 30)) throw new Error("BeatAPI：时长须为 4–30 秒的整数");
    if (resolution && resolution.toLowerCase() !== "720p") throw new Error("BeatAPI：Muse Video 2 只支持 720p");
    const aspectRatio = ratio && !["auto", "adaptive"].includes(ratio) ? ratio : undefined;
    if (aspectRatio && !ratios.includes(aspectRatio)) throw new Error(`BeatAPI：不支持比例 ${aspectRatio}，可用 ${ratios.join("、")}`);
    const prompt = referencePrompt(request);
    if (!prompt) throw new Error("BeatAPI：请填写提示词");
    const length = [...prompt].length;
    if (length > 5000) throw new Error(`BeatAPI：提示词有 ${length} 个字符，不能超过 5000 个`);

    // 先在本地查完全部素材，再逐个上传；任何一步失败都不会提交任务。
    const read = (items: MediaInput[] | undefined, kind: MediaKind) => {
      const { label, max } = kinds[kind];
      if ((items?.length ?? 0) > max) throw new Error(`BeatAPI：参考${label}最多 ${max} 个`);
      return (items ?? []).map((item, index) => readReference(item, kind, index));
    };
    const references = { image: read(request.images, "image"), video: read(request.videos, "video"), audio: read(request.audios, "audio") };
    const total = references.image.length + references.video.length + references.audio.length;
    if (total > 20) throw new Error(`BeatAPI：参考素材合计最多 20 个，现在有 ${total} 个`);
    const urls: Input = {};
    for (const kind of ["image", "video", "audio"] as const) {
      const list: string[] = [];
      for (const [index, reference] of references[kind].entries()) {
        try { list.push(await upload(context, reference)); }
        catch (error) {
          context.signal?.throwIfAborted();
          const { status, message } = error as { status?: number; message: string };
          throw Object.assign(new Error(`BeatAPI：第 ${index + 1} 个参考${kinds[kind].label}上传失败，任务没有提交：${message.replace(/^BeatAPI：/, "")}`), status ? { status } : {});
        }
      }
      // 接口不接受空数组。
      if (list.length) urls[`reference_${kind}s`] = list;
    }

    const taskId = await submit(context, {
      model, prompt, ...urls,
      ...(duration !== undefined ? { duration } : {}),
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      ...(resolution ? { resolution: "720p" } : {}),
      ...(typeof request.generateAudio === "boolean" ? { generate_audio: request.generateAudio } : {}),
    });
    await context.saveTaskData?.({ kind: "beatapi", taskId });
    return poll(context, taskId);
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    if (data.kind !== "beatapi" || typeof data.taskId !== "string" || !data.taskId) throw failed("任务恢复数据无效");
    return poll(this as ProviderContext, data.taskId);
  },
} satisfies ProviderDefinition<typeof rules>;
