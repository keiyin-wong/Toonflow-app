import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 在导入任何 server 模块前锁定隔离临时数据目录，绝不触碰用户 data/ 或项目 build/。
const testDataDir = join(tmpdir(), `tf-argolink-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
mkdirSync(testDataDir, { recursive: true });
process.env.TOONFLOW_DATA_DIR = testDataDir;

const providersDir = resolve(import.meta.dirname, "../../../packages/providers");
const source = readFileSync(join(providersDir, "src/media/argolink.ts"), "utf8");
const [{ default: conf }, { validateMediaProviderSource, loadMediaProviderSource, listMediaProviders }, { generateMedia }, { createApp }] = await Promise.all([
  import("../src/utils/conf"),
  import("../src/utils/media/provider"),
  import("../src/utils/media/generation"),
  import("../src/app"),
]);
const meta = validateMediaProviderSource(source);
const videoModels = meta.models.filter(model => model.type === "video");
const imageModels = meta.models.filter(model => model.type === "image");

const apiKey = "argo-mock-secret-12345";
const taskId = "vid_7Qm2Xc9LpR4vT8s";
const resultUrl = `https://argolink.io/v1/files/${taskId}.mp4?expires=1&sig=abc`;
const imageUrl = "https://argolink.io/v1/files/a.png?sig=abc";

type MockCall = { url: string; path: string; method: string; headers: Record<string, string>; body: string; redirect?: string; signal: boolean };
type Kind = "ticket" | "put" | "image" | "submit" | "poll" | "balance";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "X-Client-Request-ID": "creq_1" } });
}
const done = () => json({ request_id: taskId, status: "done", progress: 100, video: { duration: 5, url: resultUrl } });

function kindOf(url: URL, method: string): Kind {
  if (url.hostname === "storage.example") return "put";
  if (url.pathname === "/v1/media/uploads") return "ticket";
  if (url.pathname.startsWith("/v1/images/")) return "image";
  if (url.pathname === "/v1/account/balance") return "balance";
  return method === "POST" ? "submit" : "poll";
}

/** 默认按文档应答：要到上传地址、PUT 成功、提交返回 request_id、首次查询即完成。 */
async function setup(handlers: Partial<Record<Kind, (call: MockCall, count: number) => Response | Promise<Response>>> = {}, config: Record<string, unknown> = {}) {
  const calls: (MockCall & { kind: Kind })[] = [];
  const saved: unknown[] = [];
  const mockFetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
    const method = init?.method ?? "GET";
    const kind = kindOf(url, method);
    const call = {
      kind, url: String(input), path: url.pathname, method, headers, redirect: init?.redirect, signal: !!init?.signal,
      body: init?.body instanceof Blob ? await init.body.text() : String(init?.body ?? ""),
    };
    calls.push(call);
    const count = calls.filter(item => item.kind === kind).length;
    if (handlers[kind]) return handlers[kind](call, count);
    if (kind === "ticket") return json({ upload_url: `https://storage.example/put/${count}?token=t`, media_url: `https://media.argolink.io/m/${count}` });
    if (kind === "put") return new Response(null, { status: 200 });
    if (kind === "image") return json({ created: 1, data: [{ url: imageUrl }] });
    if (kind === "balance") return json({ object: "account.balance", currency: "USD", available: 12.5, held: 1, total: 13.5 });
    return kind === "submit" ? json({ request_id: taskId }) : done();
  }, { preconnect: fetch.preconnect }) as typeof fetch;
  const provider = await loadMediaProviderSource(source, { apiKey, ...config }, undefined, mockFetch, undefined, async data => { saved.push(data); });
  const of = (kind: Kind) => calls.filter(item => item.kind === kind);
  return { provider, calls, saved, of, body: () => JSON.parse((of("submit")[0] ?? of("image")[0])!.body) };
}

const media = (mimeType: string, text = mimeType) => ({ type: "base64" as const, data: Buffer.from(text).toString("base64"), mimeType });
const video = (model: string, extra: Record<string, unknown> = {}) => ({ model, prompt: "一辆红色电车驶上坡道", duration: 5, ratio: "16:9", resolution: undefined, ...extra }) as VideoRequest;
const image = (model: string, extra: Record<string, unknown> = {}) => ({ model, prompt: "黄昏的灯塔", ratio: "16:9", size: "1K", ...extra }) as ImageRequest;
const png = media("image/png");
const mp4 = media("video/mp4");
const mp3 = media("audio/mpeg");

afterAll(() => {
  try { rmSync(testDataDir, { recursive: true, force: true }); } catch {}
});

describe("ArgoLink 供应商源码", () => {
  test("通过 AST 校验，提供 19 个图片与 22 个视频模型", () => {
    expect([meta.id, meta.terminal, imageModels.length, videoModels.length]).toEqual(["argolink", false, 19, 22]);
  });

  test("argolink.ts 通过 strict TypeScript 检查", () => {
    const result = Bun.spawnSync([process.execPath, "x", "tsc", "--ignoreConfig", "--noEmit", "--strict", "--target", "es2022", "--module", "esnext",
      "--moduleResolution", "bundler", "--lib", "es2022,dom", "--skipLibCheck", "src/media/argolink.ts", "types.d.ts"], { cwd: providersDir });
    expect(result.stdout.toString() + result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  }, 60_000);
});

describe("ArgoLink 图片", () => {
  test("每个图片模型声明的分辨率与比例都能提交，字段符合该系列的写法", async () => {
    for (const model of imageModels) {
      const { provider, of } = await setup();
      for (const size of model.imageSizes!) for (const ratio of model.imageRatios!) {
        if (model.id === "nano-banana-2.1" && size !== "1K" && ["1:4", "4:1", "1:8", "8:1"].includes(ratio)) continue;
        await provider.generateImage!(image(model.id, { size, ratio }));
        const { path, body } = of("image").at(-1)!;
        const { prompt, ...sent } = JSON.parse(body);
        expect(path).toBe("/v1/images/generations");
        if (model.id.startsWith("gpt-")) {
          expect(sent).toEqual({ model: model.id, size: expect.stringMatching(/^\d+x\d+$/), n: 1, response_format: "url" });
          expect(prompt).toBe(`黄昏的灯塔\n\n画面比例 ${ratio}`);
        } else expect({ prompt, ...sent }).toEqual({ model: model.id, prompt: "黄昏的灯塔", aspect_ratio: ratio, resolution: size.toLowerCase(), n: 1, response_format: "url" });
      }
    }
  });

  test("参考图走 edits，本地图用 data URL，链接原样发送；不设本地超时并带幂等键", async () => {
    const { provider, body, of } = await setup();
    const assets = await provider.generateImage!(image("nano-banana-3", {
      size: "4K", prompt: "{{ref 1}}2个人站在{{ref 2}}里", images: [png, { type: "url", url: "https://cdn.example/b.jpg" }], other: { outputFormat: "png", background: "transparent" },
    }));
    expect(assets).toEqual([{ type: "url", mediaType: "image", url: imageUrl }]);
    expect(of("image")[0]).toMatchObject({ path: "/v1/images/edits", signal: false, redirect: "manual" });
    expect(of("image")[0]!.headers["idempotency-key"]!.length).toBeGreaterThan(10);
    expect(body()).toEqual({
      model: "nano-banana-3", prompt: "图1 2个人站在图2里", images: [{ image_url: `data:image/png;base64,${png.data}` }, { image_url: "https://cdn.example/b.jpg" }],
      aspect_ratio: "16:9", resolution: "4k", output_format: "png", background: "transparent", n: 1, response_format: "url",
    });
  });

  test("画质与额外参数并入请求，模型不能被覆盖；只返回 base64 时也能用", async () => {
    const { provider, body } = await setup({ image: () => json({ data: [{ b64_json: "aGk=" }] }) });
    const assets = await provider.generateImage!(image("gpt-image-2.6-flare-token", { size: "4K", other: { quality: "max", extraInput: '{"complexity":"low","model":"x"}' } }));
    expect(body()).toMatchObject({ model: "gpt-image-2.6-flare-token", size: "3840x2160", quality: "max", complexity: "low" });
    expect(assets).toEqual([{ type: "base64", mediaType: "image", data: "aGk=", mimeType: "image/png" }]);
  });

  test("超出限制的请求在本地拒绝，不发任何请求", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["seedream-5.5", { size: "4K" }, "不支持分辨率"], ["seedream-5.5", { ratio: "5:4" }, "不支持比例"], ["nano-banana-2.1", { size: "2K", ratio: "1:8" }, "只能用 1K"],
      ["nano-banana-3", { size: "8K", other: { outputFormat: "png" } }, "8K"], ["nano-banana-2", { other: { outputFormat: "png" } }, "输出格式"],
      ["gpt-image-2", { other: { quality: "max" } }, "画质"], ["grok-imagine-image-2.0", { images: Array(4).fill(png) }, "最多 3 张"], ["muse-image-2", { mask: png }, "蒙版"],
      ["seedream-5.0-pro", { images: [{ type: "binary", data: new Uint8Array(48 * 1024 * 1024 + 1), mimeType: "image/png" }] }, "48 MB"],
      ["muse-image-2", { prompt: " " }, "请填写提示词"], ["muse-image-2", { other: { extraInput: "[1]" } }, "JSON 对象"], ["nope", {}, "不支持图片模型"],
    ];
    for (const [model, extra, message] of cases) {
      const { provider, calls } = await setup();
      await expect(provider.generateImage!(image(model, extra))).rejects.toThrow(message);
      expect(calls).toHaveLength(0);
    }
  });

  test("断线或 5xx：只请求一次，提醒先核对", async () => {
    for (const reply of [() => { throw new Error("socket closed"); }, () => json({ error: { type: "server_error", message: "upstream", code: "x" } }, 502)]) {
      const { provider, of } = await setup({ image: reply });
      const error = await provider.generateImage!(image("gpt-image-2")).catch(cause => cause);
      expect(error.message).toContain("可能已受理并扣费");
      expect(of("image")).toHaveLength(1);
    }
  });
});

describe("ArgoLink 视频提交", () => {
  test("每个视频模型声明的模式、时长、分辨率都能提交，字段符合文档", async () => {
    for (const model of videoModels) {
      const map = model.durationResolutionMap![0] as { duration: number[]; resolution: string[] };
      const modes = model.mode as (string | string[])[];
      const motion = model.id === "kling-3.0-motion-control";
      const grok = model.id === "grok-imagine-video-1.5";
      const { provider, of } = await setup();
      for (const resolution of map.resolution) for (const duration of map.duration.length ? [map.duration[0], map.duration.at(-1)] : [undefined]) for (const mode of modes) {
        if (grok && resolution === "1080p" && !["text", "singleImage"].includes(String(mode))) continue;
        const refs = Array.isArray(mode) ? Object.fromEntries(mode.map(item => {
          const [kind, count] = item.split("Reference:");
          return [`${kind}s`, Array(Math.min(Number(count), 2)).fill(kind === "image" ? png : kind === "video" ? mp4 : mp3)];
        })) : {};
        await provider.generateVideo!(video(model.id, {
          mode, duration: duration ?? 5, resolution, generateAudio: true, ...refs,
          ...(mode === "singleImage" ? { images: [png] } : {}),
          ...(mode === "startEndRequired" ? { firstFrame: png, lastFrame: png } : {}),
          ...(mode === "endFrameOptional" ? { firstFrame: png } : {}),
          ...(mode === "startFrameOptional" ? { lastFrame: png } : {}),
        }));
        const sent = JSON.parse(of("submit").at(-1)!.body);
        const frames = typeof mode === "string" && mode !== "text";
        expect(Object.keys(sent).sort()).toEqual([
          "model", "prompt", "resolution",
          ...(motion ? ["character_orientation"] : ["duration"]),
          ...(motion || (grok && ["singleImage", "startEndRequired", "endFrameOptional"].includes(String(mode))) ? [] : ["aspect_ratio"]),
          ...(model.audio === "optional" ? ["generate_audio"] : []),
          ...(Array.isArray(mode) ? mode.map(item => `reference_${item.split("Reference:")[0]}s`) : []),
          ...(frames && mode !== "startFrameOptional" ? [grok ? "image" : "start_image"] : []),
          ...(["startEndRequired", "startFrameOptional"].includes(String(mode)) ? [grok ? "last_frame" : "end_image"] : []),
        ].sort());
        if (frames && !grok) expect(sent.aspect_ratio).toBe("adaptive");
        expect(sent.resolution).toBe(resolution);
      }
    }
  }, 30_000);

  test("混合本地素材：先取上传地址再 PUT，密钥不发给文件服务，@Image/@Video/@Audio 各自编号", async () => {
    const { provider, calls, of, body, saved } = await setup({}, { baseUrl: "https://argolink.io/v1/" });
    const assets = await provider.generateVideo!(video("seedance-2.5", {
      prompt: "{{ref 1}}的动作，{{ref 2}}在{{ref 5}}旁，{{ref 3}}配音，见{{ref 4}}，{{ref 2}}2个人", duration: 10, resolution: "720p", generateAudio: false,
      images: [png, { type: "url", url: "https://cdn.example/b.jpg" }], videos: [mp4], audios: [media("audio/x-wav")],
      referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 0 }, { type: "audio", index: 0 }, { type: "text" }, { type: "image", index: 1 }],
    }));
    expect(calls.map(call => call.kind)).toEqual(["ticket", "put", "ticket", "put", "ticket", "put", "submit", "poll"]);
    expect(of("ticket").map(call => JSON.parse(call.body))).toEqual([
      { model: "seedance-2.5", type: "image", content_type: "image/png", size_bytes: 9 },
      { model: "seedance-2.5", type: "video", content_type: "video/mp4", size_bytes: 9 },
      { model: "seedance-2.5", type: "audio", content_type: "audio/wav", size_bytes: 11 },
    ]);
    expect(of("put")[0]).toMatchObject({ method: "PUT", url: "https://storage.example/put/1?token=t", body: "image/png" });
    expect(of("put").every(call => !call.headers.authorization && !JSON.stringify(call).includes(apiKey))).toBe(true);
    expect(body()).toEqual({
      model: "seedance-2.5", prompt: "@Video 1的动作，@Image 1在@Image 2旁，@Audio 1配音，见参考 4，@Image 1 2个人",
      reference_images: [{ url: "https://media.argolink.io/m/1" }, { url: "https://cdn.example/b.jpg" }],
      reference_videos: [{ url: "https://media.argolink.io/m/2" }], reference_audios: [{ url: "https://media.argolink.io/m/3" }],
      duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: false,
    });
    expect(of("submit")[0]).toMatchObject({ url: "https://argolink.io/v1/videos", redirect: "manual" });
    expect(of("submit")[0]!.headers["idempotency-key"]!.length).toBeGreaterThan(10);
    expect(of("poll")[0]!.url).toBe(`https://argolink.io/v1/videos/${taskId}`);
    expect(saved).toEqual([{ kind: "argolink", taskId }]);
    expect(assets).toEqual([{ type: "url", mediaType: "video", url: resultUrl }]);
  });

  test("首帧提示词标记、固定比例裁切与 WebP 转 PNG", async () => {
    const webp = await new Bun.Image(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")).webp().buffer();
    const { provider, body, of } = await setup();
    await provider.generateVideo!(video("seedance-2.0", {
      prompt: "从{{ref 1}}到{{ref 2}}", firstFrame: { type: "base64", data: Buffer.from(webp).toString("base64"), mimeType: "image/webp" }, lastFrame: png,
      referenceOrder: [{ type: "firstFrame" }, { type: "lastFrame" }], other: { aspectRatio: "9:16" },
    }));
    expect(JSON.parse(of("ticket")[0]!.body).content_type).toBe("image/png");
    expect(body()).toMatchObject({ prompt: "从首帧画面到尾帧画面", aspect_ratio: "9:16", start_image: { url: "https://media.argolink.io/m/1" }, end_image: { url: "https://media.argolink.io/m/2" } });
  });

  test("编辑不发时长与比例，续拍只发时长", async () => {
    for (const [taskType, keys] of [["edit", []], ["extend", ["duration"]]] as const) {
      const { provider, body } = await setup();
      await provider.generateVideo!(video("wan-3", { videos: [mp4], other: { taskType, extraInput: '{"seed":42}' } }));
      const sent = body();
      expect(sent).toMatchObject({ omni_reference_task_type: taskType, seed: 42, resolution: "720p" });
      expect(["duration", "aspect_ratio"].filter(key => key in sent)).toEqual([...keys]);
    }
  });

  test("Grok 用自己的字段名与从 0 开始的标记，图片直接随请求发送；动作控制带人物朝向", async () => {
    const grok = await setup();
    await grok.provider.generateVideo!(video("grok-imagine-video-1.5", { prompt: "{{ref 2}}走路", images: [png, png], resolution: "720p" }));
    expect(grok.body()).toMatchObject({ prompt: "<IMAGE_1>走路", reference_images: Array(2).fill({ url: `data:image/png;base64,${png.data}` }) });
    expect(grok.of("ticket")).toHaveLength(0);
    const motion = await setup();
    await motion.provider.generateVideo!(video("kling-3.0-motion-control", { images: [png], videos: [mp4], other: { characterOrientation: "image" } }));
    expect(motion.body()).toEqual({
      model: "kling-3.0-motion-control", prompt: "一辆红色电车驶上坡道", reference_images: [{ url: "https://media.argolink.io/m/1" }], reference_videos: [{ url: "https://media.argolink.io/m/2" }],
      resolution: "720p", character_orientation: "image",
    });
  });

  test("上传失败时不提交，并说明是哪一个素材", async () => {
    for (const handlers of [
      { ticket: (_call: MockCall, count: number) => count === 2 ? json({ error: { message: "unsupported type", code: "invalid_input" } }, 400) : json({ upload_url: "https://storage.example/1", media_url: "https://media.argolink.io/m/1" }) },
      { put: (_call: MockCall, count: number) => new Response("denied", { status: count === 2 ? 403 : 200 }) },
    ]) {
      const { provider, of } = await setup(handlers);
      await expect(provider.generateVideo!(video("seedance-2.6", { images: [png, png, png] }))).rejects.toThrow("第 2 个参考图片上传失败，任务没有提交");
      expect(of("submit")).toHaveLength(0);
    }
  });

  test("超出限制的请求在本地拒绝，不发任何请求", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["seedance-2.0", { duration: 16 }, "4–15 秒"], ["seedance-2.6", { resolution: "480p" }, "不支持分辨率"], ["kling-3.0", { ratio: "4:3" }, "不支持比例"],
      ["kling-3.0", { images: [png, png] }, "不支持参考素材"], ["kling-4.0", { audios: [mp3], images: [png] }, "不支持参考音频"], ["muse-video-2", { firstFrame: png, lastFrame: png }, "不支持尾帧"],
      ["wan-3-prime", { firstFrame: png }, "不支持首帧"], ["seedance-2.5", { firstFrame: png, videos: [mp4] }, "不能和参考素材一起用"], ["seedance-2.5", { lastFrame: png }, "必须同时提供首帧"],
      ["seedance-2.6", { audios: [mp3] }, "不能只用参考音频"], ["minimax-h3", { images: Array(9).fill(png), videos: Array(3).fill(mp4), audios: [mp3] }, "合计最多 12 个"],
      ["minimax-h3", { generateAudio: false }, "不能关闭"], ["seedance-2.5", { other: { taskType: "edit" } }, "需要连接参考视频"], ["seedance-2.0", { videos: [mp4], other: { taskType: "extend" } }, "不支持续拍"],
      ["grok-imagine-video-1.5", { images: [png, png], resolution: "1080p" }, "720p"], ["kling-3.0-motion-control", { images: [png] }, "动作视频"], ["seedance-2.5", { images: [media("image/gif")] }, "PNG、JPG、WebP"],
      ["seedance-2.5", { audios: [media("audio/mp4")] }, "MP3、WAV"], ["seedance-2.5", { images: [{ type: "binary", data: new Uint8Array(20 * 1024 * 1024 + 1), mimeType: "image/png" }] }, "20 MB"],
      ["seedance-2.5", { images: [{ type: "url", url: "http://example.com/a.png" }] }, "公网 https"], ["minimax-h3", { prompt: "电".repeat(7001) }, "7000"], ["seedance-2.5", { prompt: "{{ref 1}}" }, "没有对应素材"],
    ];
    for (const [model, extra, message] of cases) {
      const { provider, calls } = await setup();
      await expect(provider.generateVideo!(video(model, extra))).rejects.toThrow(message);
      expect(calls).toHaveLength(0);
    }
  });

  test("断线、5xx 或没有任务 ID：只提交一次，提醒先核对；明确拒绝时给出两种错误体的中文原因且不含密钥", async () => {
    for (const reply of [() => { throw new Error("socket closed"); }, () => new Response("<html>Bad gateway</html>", { status: 502 }), () => json({})]) {
      const { provider, of, saved } = await setup({ submit: reply });
      const error = await provider.generateVideo!(video("seedance-2.5")).catch(cause => cause);
      expect(error.message).toContain("已受理并扣费");
      expect(error.code).toBeUndefined();
      expect([of("submit").length, saved.length]).toEqual([1, 0]);
    }
    for (const [reply, hint] of [
      [() => json({ code: "INSUFFICIENT_BALANCE", message: `no funds for ${apiKey}` }, 403), "余额不足"],
      [() => json({ error: { type: "invalid_request_error", message: "seed is not supported", code: "bad" } }, 400), "seed is not supported"],
      [() => json({ error: { type: "billing", message: "hold exceeds balance", code: "hold" } }, 402), "余额不够预扣"],
    ] as const) {
      const { provider } = await setup({ submit: reply });
      const error = await provider.generateVideo!(video("seedance-2.5")).catch(cause => cause);
      expect(error.message).toContain(hint);
      expect(error.message).toContain("creq_1");
      expect(error.message).not.toContain("已受理");
      expect(error.message).not.toContain(apiKey);
    }
  });
});

describe("ArgoLink 查询与恢复", () => {
  test("断线、503 与 pending 后继续查同一任务，不重新提交", async () => {
    const { provider, of } = await setup({
      poll: (_call, count) => {
        if (count === 1) throw new Error("socket closed");
        if (count === 2) return json({ error: { message: "busy" } }, 503);
        return count === 3 ? json({ request_id: taskId, status: "pending", progress: 40 }) : done();
      },
    });
    expect(await provider.generateVideo!(video("seedance-2.5"))).toHaveLength(1);
    expect(of("submit")).toHaveLength(1);
  }, 60_000);

  test("恢复任务只查询；失败与过期标记为最终失败；密钥失效时任务保留可恢复", async () => {
    const resumed = await setup();
    expect(await resumed.provider.resumeTask!({ kind: "argolink", taskId })).toHaveLength(1);
    expect(resumed.calls.map(call => call.kind)).toEqual(["poll"]);
    for (const [reply, text] of [
      [{ status: "failed", error: { code: "invalid_input", message: "clip too long" } }, "clip too long"], [{ status: "failed", error: { reason: 1 } }, "没有说明原因"], [{ status: "expired" }, "任务已过期"],
    ] as const) {
      const { provider } = await setup({ poll: () => json(reply) });
      const error = await provider.resumeTask!({ kind: "argolink", taskId }).catch(cause => cause);
      expect(error.code).toBe("MEDIA_TASK_FAILED");
      expect(error.message).toContain(text);
      expect(error.message).toContain(taskId);
    }
    const denied = await setup({ poll: () => json({ code: "API_KEY_DISABLED", message: "disabled" }, 401) });
    const error = await denied.provider.resumeTask!({ kind: "argolink", taskId }).catch(cause => cause);
    expect(error.code).toBeUndefined();
    expect(error.message).toContain("请恢复任务继续查询");
    expect(denied.calls).toHaveLength(1);
  });

  test("余额读取 available", async () => {
    const { provider } = await setup();
    expect(await provider.getBalance!()).toEqual({ balance: 12.5, unit: "USD" });
  });
});

describe("ArgoLink 接入 Toonflow", () => {
  test("启动时自动安装；画布混合引用经 generation.ts 指向正确的素材，生图结果能落盘", async () => {
    // 只放 argolink.ts，不安装会使用本机登录的供应商。
    const providersRoot = join(testDataDir, "providersSource");
    mkdirSync(join(providersRoot, "media"), { recursive: true });
    writeFileSync(join(providersRoot, "media/argolink.ts"), source);
    await createApp({ webRoot: join(testDataDir, "emptyWeb"), dataDirectory: testDataDir, providersRoot });
    expect(existsSync(join(testDataDir, "providers/argolink.ts"))).toBe(true);
    const provider = (await listMediaProviders()).find(item => item.id === "argolink");
    expect([provider?.loadError, provider?.models.length]).toEqual(["", 41]);

    const workspace = join(testDataDir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const pngFile = (tag: string) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), Buffer.from(`IHDR${tag}`.padEnd(20, "_"))]);
    const videoFile = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom", "latin1"), Buffer.alloc(40)]);
    writeFileSync(join(workspace, "a.png"), pngFile("a"));
    writeFileSync(join(workspace, "b.png"), pngFile("b"));
    writeFileSync(join(workspace, "v.mp4"), videoFile);
    conf.set("settings", { ...conf.get("settings", {}), mediaProviderConfigs: { argolink: { apiKey } } });

    const realFetch = globalThis.fetch;
    const submitted: Record<string, any>[] = [];
    let tickets = 0;
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) === resultUrl) return new Response(new Uint8Array(videoFile), { headers: { "Content-Type": "video/mp4" } });
      if (String(input) === imageUrl) return new Response(new Uint8Array(pngFile("r")), { headers: { "Content-Type": "image/png" } });
      const kind = kindOf(new URL(String(input)), init?.method ?? "GET");
      if (kind === "ticket") return json({ upload_url: `https://storage.example/${++tickets}`, media_url: `https://media.argolink.io/m/${tickets}` });
      if (kind === "put") return new Response(null);
      if (kind === "poll") return done();
      submitted.push(JSON.parse(String(init?.body)));
      return kind === "image" ? json({ data: [{ url: imageUrl }] }) : json({ request_id: taskId });
    }, { preconnect: fetch.preconnect }) as typeof fetch;
    try {
      const files = await generateMedia(workspace, "video", {
        providerId: "argolink", modelId: "seedance-2.6", duration: 5, ratio: "16:9", resolution: "720p", prompt: "{{ref 1}}的动作，{{ref 2}}在{{ref 3}}旁",
        images: [{ path: "a.png", mimeType: "image/png" }, { path: "b.png", mimeType: "image/png" }], videos: [{ path: "v.mp4", mimeType: "video/mp4" }],
        referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 1 }, { type: "image", index: 0 }],
      });
      expect(files).toHaveLength(1);
      expect(submitted[0]!.prompt).toBe("@Video 1的动作，@Image 2在@Image 1旁");
      const pictures = await generateMedia(workspace, "image", { providerId: "argolink", modelId: "nano-banana-pro", prompt: "灯塔", size: "2K", ratio: "16:9", images: [{ path: "a.png", mimeType: "image/png" }] });
      expect(pictures).toHaveLength(1);
      expect(submitted[1]).toMatchObject({ model: "nano-banana-pro", resolution: "2k", images: [{ image_url: expect.stringMatching(/^data:image\/png;base64,/) }] });
    } finally { globalThis.fetch = realFetch; }
  }, 60_000);
});
