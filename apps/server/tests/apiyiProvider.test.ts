import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 在导入任何 server 模块前锁定隔离临时数据目录，绝不触碰用户 data/ 或项目 build/。
const testDataDir = join(tmpdir(), `tf-apiyi-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
const testProvidersRoot = join(testDataDir, "providersSource");
mkdirSync(join(testProvidersRoot, "media"), { recursive: true });
process.env.TOONFLOW_DATA_DIR = testDataDir;

const apiyiSourcePath = resolve(import.meta.dirname, "../../../packages/providers/src/media/apiyi.ts");
const apiyiSource = readFileSync(apiyiSourcePath, "utf8");
// 隔离副本中只复制不含 dreamina.ts 的供应商文件，避免触及用户真实 Dreamina 登录态。
copyFileSync(apiyiSourcePath, join(testProvidersRoot, "media", "apiyi.ts"));

const [{ default: conf }, { validateMediaProviderSource, loadMediaProviderSource, listMediaProviders }, { listMediaModels, generateMedia }, { createApp }] = await Promise.all([
  import("../src/utils/conf"),
  import("../src/utils/media/provider"),
  import("../src/utils/media/generation"),
  import("../src/app"),
]);

const fakeApiKey = "sk-apiyi-mock-secret-key-00000";
const fakeAccessToken = "nap_mock_personal_access_token_00000";

type MockCall = { url: string; method: string; headers: Record<string, string>; body?: string; isBlob?: boolean };

function createMockFetch(handler: (call: MockCall) => Response | Promise<Response>) {
  const calls: MockCall[] = [];
  const mockFetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    }
    let body: string | undefined;
    let isBlob = false;
    if (init?.body instanceof Blob) {
      isBlob = true;
      body = await init.body.text();
    } else if (typeof init?.body === "string") {
      body = init.body;
    }
    const rec: MockCall = { url, method, headers, body, isBlob };
    calls.push(rec);
    return handler(rec);
  }, { preconnect: fetch.preconnect }) as typeof fetch;
  return { mockFetch, calls };
}

function jsonRes(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

afterAll(() => {
  try { rmSync(testDataDir, { recursive: true, force: true }); } catch {}
});

describe("API易 供应商源码校验与隔离副本加载", () => {
  test("源码通过 AST 校验，包含全部公开文档图像与视频模型且排除下线/无文档/实时语音/非媒体项", () => {
    const meta = validateMediaProviderSource(apiyiSource);
    expect(meta.id).toBe("apiyi");
    expect(meta.terminal).toBe(false);
    expect(meta.supportsBalance).toBe(true);
    const byType = { image: 0, video: 0, audio: 0 };
    for (const m of meta.models) {
      if (m.type === "image" || m.type === "video" || m.type === "audio") byType[m.type]++;
    }
    expect(byType.image).toBe(45);
    expect(byType.video).toBe(32);
    expect(byType.audio).toBe(0);

    const ids = new Set(meta.models.map(m => m.id));
    // 核心模型存在
    expect(ids.has("gpt-image-2.6-sunburst")).toBe(true);
    expect(ids.has("gemini-nano-banana-3")).toBe(true);
    expect(ids.has("flux-2-pro")).toBe(true);
    expect(ids.has("seedream-5-5-261028")).toBe(true);
    expect(ids.has("MAI-Image-2.7")).toBe(true);
    expect(ids.has("hy-image-v3.5-preview-2k")).toBe(true);
    expect(ids.has("muse-image-2.0")).toBe(true);
    expect(ids.has("doubao-seedance-2-6-261215")).toBe(true);
    expect(ids.has("wan3.0-video")).toBe(true);
    expect(ids.has("happywan")).toBe(true);
    expect(ids.has("wan2.7-t2v")).toBe(true);
    expect(ids.has("happyhorse-1.1-r2v")).toBe(true);
    expect(ids.has("MiniMax-H3")).toBe(true);
    expect(ids.has("MiniMax-H3-2K")).toBe(true);
    expect(ids.has("muse-video-2.0")).toBe(true);
    expect(ids.has("oxygen-1.0")).toBe(true);
    expect(ids.has("grok-imagine-video-1.5")).toBe(true);

    // 排除项不存在（下线、无文档、实时语音、聊天专用后缀、辅助入口）
    for (const excluded of [
      "gpt-image-1", "gemini-2.5-flash-image-preview", "sora-2", "veo-3.1",
      "gemini-3-pro-image-preview-1k", "gemini-3.1-flash-image-4k", "nano-banana",
      "tts-1", "tts-1-hd", "gpt-realtime-2.1", "qwen3.5-omni-plus-realtime",
    ]) {
      expect(ids.has(excluded)).toBe(false);
    }
  });

  test("隔离副本（不含 dreamina.ts）通过 createApp 自动安装并列出 apiyi 与全部 77 个模型", async () => {
    expect(existsSync(join(testProvidersRoot, "media", "dreamina.ts"))).toBe(false);
    await createApp({
      webRoot: resolve(testDataDir, "emptyWeb"),
      dataDirectory: testDataDir,
      providersRoot: testProvidersRoot,
    });
    expect(existsSync(join(testDataDir, "providers", "apiyi.ts"))).toBe(true);
    const providers = await listMediaProviders();
    const apiyi = providers.find(p => p.id === "apiyi");
    expect(apiyi).toBeDefined();
    expect(apiyi?.loadError).toBe("");
    expect(apiyi?.models.length).toBe(77);

    const models = await listMediaModels();
    const apiyiModels = models.filter(m => m.providerId === "apiyi");
    expect(apiyiModels.length).toBe(77);
  });

  test("直接对 apiyi.ts 运行严格 TypeScript 类型检查零报错", () => {
    const providersDir = resolve(import.meta.dirname, "../../../packages/providers");
    const proc = Bun.spawnSync(
      ["bun", "x", "tsc", "--ignoreConfig", "--noEmit", "--strict", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--lib", "es2022,dom", "--skipLibCheck", "src/media/apiyi.ts", "types.d.ts"],
      { cwd: providersDir, stdout: "pipe", stderr: "pipe" },
    );
    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`.trim();
    expect(output).toBe("");
    expect(proc.exitCode).toBe(0);
  });
});

describe("API易 图像模型家族 Mock 测试", () => {
  test("GPT-Image-2 官转 / All / VIP：不传非法参数、支持 multipart 编辑、自动剥除 data: 前缀与规范化 /v1 Base URL", async () => {
    const { mockFetch, calls } = createMockFetch(req => {
      expect(req.headers.authorization).toBe(`Bearer ${fakeApiKey}`);
      if (req.url === "https://api.apiyi.com/v1/images/generations") {
        const body = JSON.parse(req.body!) as Record<string, unknown>;
        if (body.model === "gpt-image-2.6-sunburst") {
          expect(body.response_format).toBeUndefined();
          expect(body.input_fidelity).toBeUndefined();
          expect(body.complexity).toBe("high");
          expect(body.quality).toBe("xhigh");
          expect(body.size).toBe("2048x1152");
          return jsonRes({ data: [{ b64_json: "iVBORw0KGgo=" }] });
        }
        if (body.model === "gpt-image-2.5-all") {
          expect(body.size).toBeUndefined();
          expect(body.n).toBeUndefined();
          expect(body.quality).toBeUndefined();
          expect(body.aspect_ratio).toBeUndefined();
          expect(body.response_format).toBe("b64_json");
          return jsonRes({ data: [{ b64_json: "data:image/png;base64,QUJD" }] });
        }
        if (body.model === "gpt-image-2.5-vip") {
          expect(body.size).toBe("2048x1360");
          expect(body.n).toBeUndefined();
          expect(body.aspect_ratio).toBeUndefined();
          return jsonRes({ data: [{ b64_json: "R0lGODlh" }] });
        }
      }
      if (req.url === "https://api.apiyi.com/v1/images/edits") {
        expect(req.isBlob).toBe(true);
        expect(req.headers["content-type"]).toContain("multipart/form-data");
        expect(req.body).toContain('name="model"\r\n\r\ngpt-image-2.5-sunburst');
        expect((req.body!.match(/name="image\[\]"/g) ?? []).length).toBe(2);
        expect(req.body).toContain('name="mask"');
        return jsonRes({ data: [{ b64_json: "RUZHSQ==" }] });
      }
      throw new Error(`Unexpected request: ${req.method} ${req.url}`);
    });

    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey, baseUrl: "https://api.apiyi.com/v1/" }, undefined, mockFetch);

    const out1 = await provider.generateImage!({
      model: "gpt-image-2.6-sunburst",
      prompt: "cyberpunk street",
      size: "2048x1152",
      other: { quality: "xhigh", complexity: "high", extraInput: "{\"response_format\":\"url\",\"input_fidelity\":\"high\"}" },
    });
    expect(out1).toEqual([{ mediaType: "image", type: "base64", data: "iVBORw0KGgo=", mimeType: "image/png" }]);

    const out2 = await provider.generateImage!({
      model: "gpt-image-2.5-all",
      prompt: "cat",
      size: "1024x1024",
      n: 3,
      quality: "high",
    });
    expect(out2).toEqual([{ mediaType: "image", type: "base64", data: "QUJD", mimeType: "image/png" }]);

    const out3 = await provider.generateImage!({
      model: "gpt-image-2.5-vip",
      prompt: "poster",
      size: "2048x1360",
      n: 2,
    });
    expect(out3[0]?.type).toBe("base64");

    const out4 = await provider.generateImage!({
      model: "gpt-image-2.5-sunburst",
      prompt: "merge {{ref 1}} and {{ref 2}}",
      images: [
        { type: "base64", data: "AQID", mimeType: "image/jpg" },
        { type: "binary", data: new Uint8Array([1, 2, 3]), mimeType: "image/png" },
      ],
      mask: { type: "binary", data: new Uint8Array([4, 5, 6]), mimeType: "image/png" },
    });
    expect(out4[0]?.type).toBe("base64");
    expect(calls.length).toBe(4);

    // 约束校验：gpt-image-2 不支持 transparent 和 xhigh；2.6-all 不支持 webp
    await expect(provider.generateImage!({ model: "gpt-image-2", prompt: "x", other: { background: "transparent" } })).rejects.toThrow(/transparent/);
    await expect(provider.generateImage!({ model: "gpt-image-2", prompt: "x", other: { quality: "xhigh" } })).rejects.toThrow(/quality/);
    await expect(provider.generateImage!({ model: "gpt-image-2.6-all", prompt: "x", outputFormat: "webp" })).rejects.toThrow(/webp/);
  });

  test("Nano Banana / Gemini 原生同步与 NB3 异步任务提交+轮询+断点恢复", async () => {
    let nb3Polls = 0;
    const saved: ProviderTaskData[] = [];
    const { mockFetch, calls } = createMockFetch(req => {
      if (req.url === "https://api.apiyi.com/v1beta/models/gemini-2.5-flash-image:generateContent") {
        const body = JSON.parse(req.body!) as { generationConfig: { imageConfig?: Record<string, unknown> } };
        expect(body.generationConfig.imageConfig?.imageSize).toBeUndefined();
        expect(body.generationConfig.imageConfig?.aspectRatio).toBe("16:9");
        return jsonRes({
          candidates: [{
            content: {
              parts: [
                { thought: true, inlineData: { mimeType: "image/png", data: "VEhPVUdIVA==" } },
                { inlineData: { mimeType: "image/png", data: "SU5URVJN" } },
                { inlineData: { mimeType: "image/jpeg", data: "RklOQUw=" } },
              ],
            },
          }],
        });
      }
      if (req.url === "https://api.apiyi.com/v1/task/submit" && req.method === "POST") {
        const body = JSON.parse(req.body!) as { model: string; input: Record<string, unknown> };
        expect(body.model).toBe("gemini-nano-banana-3");
        expect(body.input.image_size).toBe("8K");
        expect(body.input.aspect_ratio).toBe("1:8");
        return jsonRes({ id: "task_nb3_1", status: "queued" });
      }
      if (req.url === "https://api.apiyi.com/v1/task/task_nb3_1" && req.method === "GET") {
        nb3Polls++;
        if (nb3Polls === 1) return jsonRes({ id: "task_nb3_1", status: "in_progress" });
        return jsonRes({
          id: "task_nb3_1",
          status: "completed",
          artifacts: [{ mime_type: "image/jpeg", url: "https://hdcdn.agisuitepro.com/o/nb3_8k.jpg" }],
        });
      }
      throw new Error(`Unexpected: ${req.method} ${req.url}`);
    });

    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch, undefined, async d => { saved.push(d); });

    const out25 = await provider.generateImage!({
      model: "gemini-2.5-flash-image",
      prompt: "forest",
      ratio: "16:9",
      size: "4K",
    });
    // 跳过 thought 并取最后一张最终稿
    expect(out25).toEqual([{ mediaType: "image", type: "base64", data: "RklOQUw=", mimeType: "image/jpeg" }]);

    // Lite 拒绝 2K；2.1 拒绝 512
    await expect(provider.generateImage!({ model: "gemini-3.1-flash-lite-image", prompt: "x", size: "2K" })).rejects.toThrow(/不支持分辨率/);
    await expect(provider.generateImage!({ model: "gemini-nano-banana-2.1", prompt: "x", size: "512" })).rejects.toThrow(/不支持分辨率/);

    // NB3 异步任务
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => origSetTimeout(fn, 1)) as typeof setTimeout;
    try {
      const outNb3 = await provider.generateImage!({
        model: "gemini-nano-banana-3",
        prompt: "8k mountain",
        size: "8K",
        ratio: "1:8",
        other: { executionMode: "async" },
      });
      expect(outNb3).toEqual([{ mediaType: "image", type: "url", url: "https://hdcdn.agisuitepro.com/o/nb3_8k.jpg" }]);
      expect(saved).toEqual([{ kind: "apiyi", endpointKind: "imageTask", mediaType: "image", taskId: "task_nb3_1", model: "gemini-nano-banana-3" }]);
      expect(calls.filter(c => c.method === "POST" && c.url.endsWith("/v1/task/submit")).length).toBe(1);
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
  });

  test("FLUX / Seedream / MAI-Image / Hunyuan / Muse Image / Grok Imagine Image 契约与禁止参数", async () => {
    const seen: Record<string, unknown> = {};
    const { mockFetch } = createMockFetch(req => {
      if (req.isBlob) {
        const text = req.body ?? "";
        const modelMatch = /name="model"\r\n\r\n([^\r\n]+)/.exec(text);
        const model = modelMatch?.[1] ?? "";
        seen[model] = {
          isForm: true,
          imageCount: (text.match(/name="image(?:\[\])?"/g) ?? []).length,
          hasResolution: text.includes('name="resolution"'),
          hasAspectRatio: text.includes('name="aspect_ratio"'),
        };
        return jsonRes({ data: [{ b64_json: "UE5H" }] });
      }
      const body = JSON.parse(req.body!) as Record<string, unknown>;
      seen[`${body.model}:${req.url.split("/").pop()}`] = body;
      return jsonRes({ data: [{ url: `https://cdn.apiyi.test/${body.model}.png` }] });
    });

    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    // FLUX 多图融合走 /generations + input_image/input_image_2，不传 response_format/quality
    await provider.generateImage!({
      model: "flux-2-flex",
      prompt: "fuse",
      images: [{ type: "url", url: "https://a.test/1.png" }, { type: "url", url: "https://a.test/2.png" }],
      ratio: "16:9",
      other: { steps: 30, guidance: 5, extraInput: "{\"response_format\":\"url\",\"quality\":\"high\"}" },
    });
    const fluxBody = seen["flux-2-flex:generations"] as Record<string, unknown>;
    expect(fluxBody.input_image).toBe("https://a.test/1.png");
    expect(fluxBody.input_image_2).toBe("https://a.test/2.png");
    expect(fluxBody.steps).toBe(30);
    expect(fluxBody.response_format).toBeUndefined();
    expect(fluxBody.quality).toBeUndefined();

    // Seedream 5.5 不传 sequential_image_generation / quality
    await provider.generateImage!({
      model: "seedream-5-5-261028",
      prompt: "sticker",
      size: "2K",
      other: { background: "transparent", outputFormat: "png", extraInput: "{\"sequential_image_generation\":\"disabled\",\"quality\":\"hd\"}" },
    });
    const sdBody = seen["seedream-5-5-261028:generations"] as Record<string, unknown>;
    expect(sdBody.watermark).toBe(false);
    expect(sdBody.background).toBe("transparent");
    expect(sdBody.sequential_image_generation).toBeUndefined();
    expect(sdBody.quality).toBeUndefined();

    // MAI-Image 2.7 文生图用 width+height，不发 size/response_format/seed/negative_prompt
    await provider.generateImage!({
      model: "MAI-Image-2.7",
      prompt: "coffee poster",
      size: "2048x1360",
      other: { background: "transparent", extraInput: "{\"response_format\":\"b64_json\",\"seed\":1,\"negative_prompt\":\"blur\"}" },
    });
    const maiBody = seen["MAI-Image-2.7:generations"] as Record<string, unknown>;
    expect(maiBody.width).toBe(2048);
    expect(maiBody.height).toBe(1360);
    expect(maiBody.size).toBeUndefined();
    expect(maiBody.response_format).toBeUndefined();
    expect(maiBody.seed).toBeUndefined();
    expect(maiBody.negative_prompt).toBeUndefined();
    await expect(provider.generateImage!({ model: "MAI-Image-2.6", prompt: "x", size: "2048x2048" })).rejects.toThrow(/面积/);

    // Hunyuan & Muse Image
    await provider.generateImage!({
      model: "hy-image-v3.5-preview-2k",
      prompt: "tea",
      size: "2048x1152",
      images: [{ type: "url", url: "https://a.test/ref.png" }],
    });
    expect((seen["hy-image-v3.5-preview-2k:generations"] as Record<string, unknown>).images).toEqual(["https://a.test/ref.png"]);

    await provider.generateImage!({
      model: "muse-image-2.0",
      prompt: "library",
      ratio: "16:9",
      images: [{ type: "url", url: "https://a.test/m.png" }],
    });
    expect((seen["muse-image-2.0:edits"] as Record<string, unknown>).size).toBe("16:9");

    // Grok Imagine Image 文生用 resolution + aspect_ratio 不发 size；编辑走 multipart 且不发 resolution/aspect_ratio
    await provider.generateImage!({ model: "grok-imagine-image-2.0", prompt: "cat", size: "2k", ratio: "16:9", other: { quality: "medium" } });
    const grok2Body = seen["grok-imagine-image-2.0:generations"] as Record<string, unknown>;
    expect(grok2Body.resolution).toBe("2k");
    expect(grok2Body.aspect_ratio).toBe("16:9");
    expect(grok2Body.size).toBeUndefined();
    expect(grok2Body.quality).toBe("medium");
    await expect(provider.generateImage!({ model: "grok-imagine-image-2.0", prompt: "x", images: [{ type: "url", url: "https://a.test/1.png" }] })).rejects.toThrow(/不支持参考图/);

    await provider.generateImage!({
      model: "grok-imagine-image",
      prompt: "edit",
      size: "2k",
      ratio: "16:9",
      images: [{ type: "binary", data: new Uint8Array([1, 2]), mimeType: "image/png" }],
    });
    expect(seen["grok-imagine-image"]).toMatchObject({ isForm: true, imageCount: 1, hasResolution: false, hasAspectRatio: false });
  });
});

describe("API易 视频模型家族 Mock 测试与严格参数校验", () => {
  test("Seedance / Wan3 / HappyWan / Wan2.7 / HappyHorse / MiniMax-H3 / Pro / Muse / Oxygen / Grok Video", async () => {
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => origSetTimeout(fn, 1)) as typeof setTimeout;
    let wanEmptyOnce = true;
    const posted: { path: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];

    const { mockFetch } = createMockFetch(req => {
      const path = new URL(req.url).pathname;
      if (req.method === "POST") {
        const body = JSON.parse(req.body!) as Record<string, unknown>;
        posted.push({ path, headers: req.headers, body });
        if (path === "/seedance/api/v3/contents/generations/tasks") {
          expect(req.headers["accept-encoding"]).toBe("identity");
          return jsonRes({ id: `cgt_${body.model}` });
        }
        if (path === "/wan/api/v1/services/aigc/video-generation/video-synthesis") {
          expect(req.headers["x-dashscope-async"]).toBe("enable");
          return jsonRes({ output: { task_id: `wan_${body.model}`, task_status: "PENDING" } });
        }
        if (path === "/hailuo/v2/video_generation" || path === "/hailuo-pro/v2/video_generation") {
          return jsonRes({ task_id: `hl_${body.model}` });
        }
        if (path === "/v1/videos") {
          return jsonRes({ id: `vid_${body.model}`, status: "queued" });
        }
      }
      if (path.startsWith("/seedance/api/v3/contents/generations/tasks/")) {
        return jsonRes({ id: path.split("/").pop(), status: "succeeded", content: { video_url: "https://tos.test/sd.mp4" } });
      }
      if (path.startsWith("/v1/tasks/")) {
        const id = path.split("/").pop()!;
        if (id === "wan_wan2.7-i2v" && wanEmptyOnce) {
          wanEmptyOnce = false;
          // 模拟刚完成时 result_url 暂时为空，必须继续轮询不能判失败
          return jsonRes({ task_id: id, status: "completed", result_url: "" });
        }
        if (id === "wan_happyhorse-1.1-t2v") {
          // 模拟相对路径受控地址，应带 Authorization 下载二进制
          return jsonRes({ task_id: id, status: "completed", result_url: "/v1/video-objects/obj_1/content" });
        }
        return jsonRes({ task_id: id, status: "completed", result_url: `https://oss.test/${id}.mp4` });
      }
      if (path === "/v1/video-objects/obj_1/content") {
        expect(req.headers.authorization).toBe(`Bearer ${fakeApiKey}`);
        return new Response(new Uint8Array([0, 1, 2, 3]), { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      if (path.startsWith("/hailuo/v2/query/video_generation/") || path.startsWith("/hailuo-pro/v2/query/video_generation/")) {
        return jsonRes({ task: { id: path.split("/").pop(), status: "succeeded", content: { url: "https://hailuo.test/out.mp4" } } });
      }
      if (path === "/v1/videos/vid_grok-imagine-video") {
        return jsonRes({ id: "vid_grok-imagine-video", status: "completed", seconds: "4" });
      }
      if (path === "/v1/videos/vid_grok-imagine-video/content") {
        expect(req.headers.authorization).toBe(`Bearer ${fakeApiKey}`);
        return new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      if (path.startsWith("/v1/videos/")) {
        return jsonRes({ id: path.split("/").pop(), status: "completed", video_url: `https://cdn.test/${path.split("/").pop()}.mp4` });
      }
      throw new Error(`Unexpected: ${req.method} ${req.url}`);
    });

    try {
      const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

      // 1. Seedance 2.6 首尾帧强制 adaptive，且拒绝 480p
      await expect(provider.generateVideo!({ model: "doubao-seedance-2-6-261215", prompt: "test", resolution: "480p", duration: 5 })).rejects.toThrow(/不支持分辨率/);
      const rSd = await provider.generateVideo!({
        model: "doubao-seedance-2-6-261215",
        prompt: "smooth transition",
        firstFrame: { type: "url", url: "https://a.test/f1.png" },
        lastFrame: { type: "url", url: "https://a.test/f2.png" },
        ratio: "16:9",
        resolution: "1080p",
        duration: 6,
      });
      expect(rSd[0]).toEqual({ mediaType: "video", type: "url", url: "https://tos.test/sd.mp4" });
      expect(posted.at(-1)?.body.ratio).toBe("adaptive");

      // 2. Wan 3.0 首帧忽略 ratio，使用 /v1/videos 嵌套体且无 X-DashScope-Async
      await provider.generateVideo!({
        model: "wan3.0-video",
        prompt: "cat turns",
        firstFrame: { type: "url", url: "https://a.test/cat.png" },
        ratio: "16:9",
        resolution: "720P",
        duration: 5,
      });
      const wan3Req = posted.at(-1)!;
      expect(wan3Req.path).toBe("/v1/videos");
      expect(wan3Req.headers["x-dashscope-async"]).toBeUndefined();
      expect((wan3Req.body.parameters as Record<string, unknown>).ratio).toBeUndefined();

      // 3. Wan 2.7 i2v（不发 ratio、空链自动续查）& HappyHorse t2v（不发 ratio、相对路径二进制下载）& videoedit（不发 duration 和 ratio）
      const rWanI2v = await provider.generateVideo!({
        model: "wan2.7-i2v",
        prompt: "singing",
        firstFrame: { type: "url", url: "https://a.test/face.png" },
        audios: [{ type: "url", url: "https://a.test/rap.mp3" }],
        ratio: "9:16",
        resolution: "720P",
        duration: 6,
      });
      expect(rWanI2v[0]).toEqual({ mediaType: "video", type: "url", url: "https://oss.test/wan_wan2.7-i2v.mp4" });
      expect((posted.at(-1)?.body.parameters as Record<string, unknown>).ratio).toBeUndefined();

      const rHh = await provider.generateVideo!({
        model: "happyhorse-1.1-t2v",
        prompt: "running cat",
        ratio: "16:9",
        resolution: "720P",
        duration: 5,
      });
      expect(rHh[0]?.type).toBe("binary");
      expect((posted.at(-1)?.body.parameters as Record<string, unknown>).ratio).toBeUndefined();

      await provider.generateVideo!({
        model: "happyhorse-1.0-video-edit",
        prompt: "change clothes",
        videos: [{ type: "url", url: "https://a.test/src.mp4" }],
        images: [{ type: "url", url: "https://a.test/cloth.png" }],
        ratio: "9:16",
        duration: 10,
      });
      const hhEditParams = posted.at(-1)?.body.parameters as Record<string, unknown>;
      expect(hhEditParams.ratio).toBeUndefined();
      expect(hhEditParams.duration).toBeUndefined();
      await expect(provider.generateVideo!({
        model: "happyhorse-1.1-i2v",
        prompt: "x",
        firstFrame: { type: "url", url: "https://a.test/1.png" },
        audios: [{ type: "url", url: "https://a.test/a.mp3" }],
      })).rejects.toThrow(/driving_audio/);

      // 4. MiniMax-H3（纯文本禁 adaptive、禁 seed/generate_audio）& Pro（/hailuo-pro 支持 seed、禁纯音频）
      await provider.generateVideo!({
        model: "MiniMax-H3",
        prompt: "lighthouse",
        ratio: "adaptive",
        duration: 5,
        generateAudio: false,
        other: { extraInput: "{\"seed\":42,\"generate_audio\":false}" },
      });
      const hlBody = posted.at(-1)!.body;
      expect(hlBody.ratio).toBe("16:9");
      expect(hlBody.resolution).toBe("768P");
      expect(hlBody.seed).toBeUndefined();
      expect(hlBody.generate_audio).toBeUndefined();

      await provider.generateVideo!({
        model: "MiniMax-H3-2K",
        prompt: "city",
        ratio: "16:9",
        duration: 5,
        other: { seed: 123 },
      });
      expect(posted.at(-1)!.path).toBe("/hailuo-pro/v2/video_generation");
      expect(posted.at(-1)!.body.seed).toBe(123);
      expect(posted.at(-1)!.body.resolution).toBe("2K");
      await expect(provider.generateVideo!({
        model: "MiniMax-H3-1080P",
        prompt: "x",
        audios: [{ type: "url", url: "https://a.test/a.wav" }],
      })).rejects.toThrow(/纯音频/);

      // 5. Muse Video 2.0
      await provider.generateVideo!({
        model: "muse-video-2.0",
        prompt: "bamboo {{ref 1}}",
        images: [{ type: "url", url: "https://a.test/b.png" }],
        ratio: "21:9",
        duration: 6,
        other: { muteVoice: true },
      });
      expect(posted.at(-1)!.body.prompt).toBe("bamboo @Image1");
      expect(posted.at(-1)!.body.size).toBe("21:9");
      expect(posted.at(-1)!.body.mute_voice).toBe(true);

      // 6. Oxygen 1.0：高级参数放进 input_reference JSON 字符串，顶层无泄漏，信封无 duration
      await provider.generateVideo!({
        model: "oxygen-1.0",
        prompt: "dissolve",
        firstFrame: { type: "url", url: "https://a.test/f1.png" },
        lastFrame: { type: "url", url: "https://a.test/f2.png" },
        resolution: "768p",
        ratio: "16:9",
        duration: 5,
        other: { quality: "normal", promptEnhance: "none" },
      });
      const oxBody = posted.at(-1)!.body;
      expect(oxBody.size).toBe("1792x1024");
      expect(oxBody.last_image).toBeUndefined();
      expect(oxBody.resolution).toBeUndefined();
      const env = JSON.parse(String(oxBody.input_reference)) as Record<string, unknown>;
      expect(env.images).toEqual(["https://a.test/f1.png"]);
      expect(env.last_image).toBe("https://a.test/f2.png");
      expect(env.resolution).toBe("768p");
      expect(env.duration).toBeUndefined();
      await expect(provider.generateVideo!({ model: "oxygen-1.0", prompt: "x", resolution: "320p", duration: 5 })).rejects.toThrow(/480p \/ 768p/);

      // 7. Grok Imagine Video：/v1/videos/{id}/content 二进制下载、图生不发 aspect_ratio、拒绝 1080p
      await expect(provider.generateVideo!({ model: "grok-imagine-video", prompt: "x", resolution: "1080p", duration: 4 })).rejects.toThrow(/不支持分辨率/);
      const rGrok = await provider.generateVideo!({
        model: "grok-imagine-video",
        prompt: "wave",
        firstFrame: { type: "url", url: "https://a.test/f.png" },
        ratio: "16:9",
        resolution: "720p",
        duration: 4,
      });
      expect(rGrok[0]?.type).toBe("binary");
      expect(posted.at(-1)!.body.aspect_ratio).toBeUndefined();
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
  });
});

describe("API易 余额查询与防重复提交/轮询超限/审核拦截回归测试", () => {
  test("余额查询：使用 nap_ 个人访问令牌裸传 GET /api/user/self 按 500000 换算 USD；缺省明确报错", async () => {
    const { mockFetch, calls } = createMockFetch(req => {
      expect(req.url).toBe("https://api.apiyi.com/api/user/self");
      expect(req.headers.authorization).toBe(fakeAccessToken);
      return jsonRes({ success: true, data: { quota: 25_000_000, used_quota: 5_000_000 } });
    });

    const noTokenProvider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await expect(noTokenProvider.getBalance!()).rejects.toThrow(/nap_/);
    expect(calls.length).toBe(0);

    const provider = await loadMediaProviderSource(apiyiSource, { accessToken: fakeAccessToken }, undefined, mockFetch);
    const bal = await provider.getBalance!();
    expect(bal).toEqual({ balance: 50, unit: "USD", totalConsumption: 10 });
  });

  test("(防坑 1) 轮询达到等待上限不标 MEDIA_TASK_FAILED、保留 taskId、可通过 resumeTask 恢复且绝不重提", async () => {
    const fastPollSource = apiyiSource
      .replaceAll("30 * 60_000", "35")
      .replace("let delay = endpointKind === \"imageTask\" ? 3_000 : 5_000;", "let delay = 15;")
      .replace("delay = Math.min(delay + 1_000, 10_000);", "delay = 15;");
    let pollCalls = 0;
    let postCalls = 0;
    const saved: ProviderTaskData[] = [];

    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        postCalls++;
        return jsonRes({ id: "task_slow_1", status: "queued" });
      }
      pollCalls++;
      if (pollCalls <= 3) return jsonRes({ id: "task_slow_1", status: "in_progress" });
      return jsonRes({ id: "task_slow_1", status: "completed", video_url: "https://cdn.test/slow_done.mp4" });
    });

    const provider = await loadMediaProviderSource(fastPollSource, { apiKey: fakeApiKey }, undefined, mockFetch, undefined, async d => { saved.push(d); });
    let err: (Error & { code?: string; taskId?: string }) | undefined;
    try {
      await provider.generateVideo!({ model: "wan3.0-video", prompt: "slow job", resolution: "480P", duration: 5 });
    } catch (e) {
      err = e as Error & { code?: string; taskId?: string };
    }
    expect(err).toBeDefined();
    expect(err?.code).not.toBe("MEDIA_TASK_FAILED");
    expect(err?.taskId).toBe("task_slow_1");
    expect(err?.message).toContain("task_slow_1");
    expect(err?.message).toContain("仍在运行");
    expect(saved).toEqual([{ kind: "apiyi", endpointKind: "videos", mediaType: "video", taskId: "task_slow_1", model: "wan3.0-video" }]);
    expect(postCalls).toBe(1);

    // 恢复任务仅发 GET，绝不二次 POST
    const resumed = await provider.resumeTask!(saved[0]);
    expect(resumed).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.test/slow_done.mp4" }]);
    expect(postCalls).toBe(1);
  });

  test("(防坑 2) 408/5xx/断连/同步超时绝不二次提交；错误携带 x-task-id 时直接转轮询；无 taskId 时保留 x-request-id", async () => {
    // 场景 A：提交返回 408 但响应头带 x-task-id -> 保存并转入轮询，不重提
    let postA = 0;
    const savedA: ProviderTaskData[] = [];
    const { mockFetch: fetchA } = createMockFetch(req => {
      if (req.method === "POST") {
        postA++;
        return jsonRes({ error: { message: "gateway timeout" } }, 408, { "x-task-id": "task_408_ok" });
      }
      return jsonRes({ id: "task_408_ok", status: "completed", video_url: "https://cdn.test/408_ok.mp4" });
    });
    const providerA = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, fetchA, undefined, async d => { savedA.push(d); });
    const outA = await providerA.generateVideo!({ model: "oxygen-1.0", prompt: "test 408", duration: 5, resolution: "480p" });
    expect(outA).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.test/408_ok.mp4" }]);
    expect(postA).toBe(1);
    expect(savedA[0]?.taskId).toBe("task_408_ok");

    // 场景 B：提交返回 502 无 taskId，但有 x-request-id -> 不重提，保留 requestId 与原文
    let postB = 0;
    const { mockFetch: fetchB } = createMockFetch(() => {
      postB++;
      return jsonRes({ error: { message: "upstream bad gateway detail" } }, 502, { "x-request-id": "req_502_xyz" });
    });
    const providerB = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, fetchB);
    let errB: (Error & { requestId?: string }) | undefined;
    try {
      await providerB.generateVideo!({ model: "oxygen-1.0", prompt: "test 502", duration: 5, resolution: "480p" });
    } catch (e) {
      errB = e as Error & { requestId?: string };
    }
    expect(postB).toBe(1);
    expect(errB?.requestId).toBe("req_502_xyz");
    expect(errB?.message).toContain("req_502_xyz");
    expect(errB?.message).toContain("upstream bad gateway detail");
    expect(errB?.message).toContain("勿重复提交");

    // 场景 C：同步生图断连/超时 -> 不自动重试，明确提示可能已计费
    let postC = 0;
    const { mockFetch: fetchC } = createMockFetch(() => {
      postC++;
      return Promise.reject(new Error("ECONNRESET"));
    });
    const providerC = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, fetchC);
    await expect(providerC.generateImage!({ model: "gpt-image-2.6-flare", prompt: "timeout test" })).rejects.toThrow(/未自动重试/);
    expect(postC).toBe(1);

    // 场景 D：Grok Video completed + moderation_blocked 判定为 MEDIA_TASK_FAILED
    const { mockFetch: fetchD } = createMockFetch(req => {
      if (req.method === "POST") return jsonRes({ id: "task_grok_mod", status: "queued" });
      return jsonRes({ id: "task_grok_mod", status: "completed", error: { code: "moderation_blocked", message: "blocked by safety" } });
    });
    const providerD = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, fetchD);
    let errD: (Error & { code?: string }) | undefined;
    try {
      await providerD.generateVideo!({ model: "grok-imagine-video-1.5", prompt: "blocked", duration: 4, resolution: "480p" });
    } catch (e) {
      errD = e as Error & { code?: string };
    }
    expect(errD?.code).toBe("MEDIA_TASK_FAILED");
    expect(errD?.message).toContain("blocked by safety");
  });
});

describe("API易 复核回归：Toonflow 只传 Base64 素材、文档禁止参数与可能已受理的任务", () => {
  type AnyError = Error & { code?: string; taskId?: string };
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  // 与 generation.ts 的 readReference 一致：参考素材一律为 Base64，name 为工作区相对路径。
  const b64 = (mimeType: string, name = "assets/参考 1.png") => ({ type: "base64" as const, data: png, mimeType, name });
  const models = validateMediaProviderSource(apiyiSource).models;
  const modesOf = (id: string) => models.find(m => m.id === id)!.mode as (string | string[])[];
  const refsOf = (id: string) => modesOf(id).filter(Array.isArray).flat();

  // 供应商沙箱在加载时取得 setTimeout，因此在本组测试期间整体替换，让轮询等待立即结束。
  const originalSetTimeout = globalThis.setTimeout;
  beforeAll(() => {
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, _ms?: number, ...args: unknown[]) => originalSetTimeout(fn, 0, ...args)) as typeof setTimeout;
  });
  afterAll(() => { globalThis.setTimeout = originalSetTimeout; });
  async function errorOf(run: () => Promise<unknown>): Promise<AnyError> {
    try { await run(); } catch (error) { return error as AnyError; }
    throw new Error("应当抛出错误");
  }
  const posts = (calls: MockCall[]) => calls.filter(item => item.method === "POST");
  async function videoBody(request: Record<string, unknown>) {
    const { mockFetch, calls } = createMockFetch(req => req.method === "POST"
      ? jsonRes({ id: "task_b", output: { task_id: "task_b" }, status: "queued" })
      : jsonRes({ id: "task_b", status: req.url.includes("/seedance/") ? "succeeded" : "completed", content: { video_url: "https://cdn.test/v.mp4" }, video_url: "https://cdn.test/v.mp4", result_url: "https://cdn.test/v.mp4" }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await provider.generateVideo!(request as unknown as VideoRequest);
    return JSON.parse(posts(calls)[0]!.body!) as { input: Record<string, any>; parameters: Record<string, any>; model: string };
  }

  test("需公网链接的参考模式已按文档全部开放，Muse 标明参考视频未确认，readme 写明共享服务器与 24 小时过期", () => {
    const meta = validateMediaProviderSource(apiyiSource);
    expect(meta.readme).toContain("共享服务器");
    expect(meta.readme).toContain("24 小时");
    expect(meta.readme).toContain("未实测确认");

    const muse = models.find(m => m.id === "muse-video-2.0")!;
    expect(muse.label).toContain("参考视频未确认");
    expect(muse.mode).toEqual(["text", "singleImage", "startEndRequired", "endFrameOptional", ["imageReference:20", "videoReference:5", "audioReference:5"]]);
    expect(muse.durationResolutionMap).toEqual([{ duration: Array.from({ length: 27 }, (_, i) => i + 4), resolution: ["720p"] }]);

    for (const id of ["MiniMax-H3", "MiniMax-H3-768P", "MiniMax-H3-1080P", "MiniMax-H3-2K"]) {
      expect(modesOf(id)).toEqual(["text", "singleImage", "startEndRequired", "endFrameOptional", ["imageReference:9", "videoReference:3", "audioReference:3"]]);
    }
    for (const id of ["wan3.0-video", "wan3.0-video-prime"]) expect(refsOf(id)).toEqual(["imageReference:10", "videoReference:5", "audioReference:5"]);
    for (const id of ["happywan", "happywan-prime"]) expect(refsOf(id)).toEqual(["imageReference:50", "videoReference:10", "audioReference:10"]);
    expect(refsOf("oxygen-1.0")).toEqual(["imageReference:9", "videoReference:3", "audioReference:3"]);
    expect(modesOf("wan2.7-i2v")).toEqual(["singleImage", ["imageReference:1", "audioReference:1"]]);
    expect(modesOf("wan2.6-i2v")).toEqual(["singleImage"]);
    expect(modesOf("happyhorse-1.1-i2v")).toEqual(["singleImage"]);
    for (const id of ["doubao-seedance-2-6-261215", "doubao-seedance-2-6-flash-261215", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115"]) {
      expect(refsOf(id)).toEqual(["imageReference:30", "videoReference:10", "audioReference:10"]);
    }
    for (const id of ["doubao-seedance-2-0-260128", "doubao-seedance-2-0-fast-260128", "doubao-seedance-2-0-mini-260615"]) {
      expect(refsOf(id)).toEqual(["imageReference:9", "videoReference:3", "audioReference:3"]);
    }
    // 参考生视频没有「只有首帧」的用法。
    for (const id of ["wan2.7-r2v", "wan2.6-r2v", "wan2.6-r2v-flash"]) expect(modesOf(id)).not.toContain("singleImage");
  });

  test("HappyHorse / Seedance 图片以 Data URI 发出；文档要求公网链接的 Wan 2.x 素材与全部参考视频没有共享服务器时不提交", async () => {
    const image = `data:image/png;base64,${png}`;
    const i2v = await videoBody({ model: "happyhorse-1.1-i2v", prompt: "x", firstFrame: b64("image/png"), ratio: "9:16", duration: 5, resolution: "720P" });
    expect(i2v.input.media).toEqual([{ type: "first_frame", url: image }]);
    expect(i2v.parameters.ratio).toBeUndefined();
    const seedance = await videoBody({ model: "doubao-seedance-2-0-260128", prompt: "x", images: [b64("image/png")], ratio: "9:16", duration: 5, resolution: "720p" });
    expect((seedance as any).content[1].image_url.url).toBe(image);
    conf.set("settings", { ...conf.get("settings", {}), share: {} });
    const { mockFetch, calls } = createMockFetch(() => jsonRes({ id: "never" }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    for (const request of [
      { model: "wan2.7-i2v", firstFrame: b64("image/png"), duration: 5 },
      { model: "wan2.6-r2v", images: [b64("image/png")], duration: 5 },
      { model: "wan2.7-videoedit", images: [b64("image/png")], videos: [b64("video/mp4")] },
      { model: "happyhorse-1.0-video-edit", images: [b64("image/png")], videos: [b64("video/mp4")] },
      { model: "doubao-seedance-2-0-260128", videos: [b64("video/mp4")], duration: 5 },
    ]) await expect(provider.generateVideo!({ prompt: "x", resolution: "720P", ...request } as unknown as VideoRequest)).rejects.toThrow(/共享服务器/);
    expect(calls).toEqual([]);
  });

  test("引用标记后紧跟数字时留出空格，不会连成别的编号", async () => {
    const images = [b64("image/png"), b64("image/png", "b.png")];
    const wan = await videoBody({ model: "wan3.0-video", prompt: "{{ref 1}}2个人，{{ref 2}}旁", images, duration: 5, resolution: "720P" });
    expect(wan.input.prompt).toBe("图1 2个人，图2旁");
    const seedance = await videoBody({ model: "doubao-seedance-2-0-260128", prompt: "{{ref 2}}2个人", images, duration: 5, resolution: "720p" });
    expect((seedance as any).content[0].text).toBe("@图像2 2个人");
  });

  test("Wan 2.x 不支持尾帧时明确报错而不是静默忽略", async () => {
    await expect(videoBody({ model: "wan2.7-i2v", prompt: "x", firstFrame: b64("image/png"), lastFrame: b64("image/png"), duration: 5, resolution: "720P" })).rejects.toThrow(/尾帧/);
  });

  test("HappyWan 不发送文档禁止的 negative_prompt / prompt_extend / seed", async () => {
    const body = await videoBody({ model: "happywan", prompt: "x", ratio: "9:16", duration: 5, resolution: "720P", other: { negativePrompt: "no", promptExtend: true, seed: "7" } });
    expect(body.input).toEqual({ prompt: "x" });
    expect(body.parameters).toEqual({ resolution: "720P", ratio: "9:16", duration: 5 });
    for (const id of ["happywan", "happywan-prime"]) {
      const fields = (models.find(m => m.id === id)!.rules ?? []).map(rule => rule.field);
      for (const field of ["negativePrompt", "promptExtend", "seed", "referenceTaskType"]) expect(fields).not.toContain(field);
    }
  });

  test("额外参数不能改写 model / stream；multipart 同名字段覆盖而非重复，文件名不带路径与引号", async () => {
    const { mockFetch, calls } = createMockFetch(() => jsonRes({ data: [{ b64_json: png }] }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const other = { extraInput: JSON.stringify({ model: "other", stream: true, quality: "low" }) };
    await provider.generateImage!({ model: "gpt-image-2", prompt: "x", other } as unknown as ImageRequest);
    const json = JSON.parse(calls[0]!.body!);
    expect(json.model).toBe("gpt-image-2");
    expect(json.stream).toBeUndefined();
    await provider.generateImage!({ model: "gpt-image-2", prompt: "x", images: [b64("image/png", 'C:\\work\\a"\r\nX-Evil: 1.png')], other: { ...other, quality: "high" } } as unknown as ImageRequest);
    const form = calls[1]!.body!;
    expect(form.match(/name="model"/g)?.length).toBe(1);
    expect(form.match(/name="quality"/g)?.length).toBe(1);
    expect(form).not.toContain('name="stream"');
    expect(form).not.toContain("\r\nX-Evil");
    expect(form).not.toContain("work");
  });

  test("FLUX 文档列出的 1920x1080 可用", async () => {
    const { mockFetch, calls } = createMockFetch(() => jsonRes({ data: [{ b64_json: png }] }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await provider.generateImage!({ model: "flux-2-pro", prompt: "x", size: "1920x1080", ratio: "16:9" });
    expect(JSON.parse(calls[0]!.body!).size).toBe("1920x1080");
  });

  test("Nano Banana 3 的进阶任务在同步设置下也走异步端点；放大校验先于提交；不提供 Toonflow 无法保存的 SVG", async () => {
    const { mockFetch, calls } = createMockFetch(req => req.method === "POST"
      ? jsonRes({ id: "task_nb3", status: "queued" })
      : jsonRes({ id: "task_nb3", status: "completed", outputs: ["https://cdn.test/a.png"] }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const run = (extra: Record<string, unknown>, other: Record<string, unknown>) => provider.generateImage!(
      { model: "gemini-nano-banana-3", prompt: "x", ratio: "16:9", ...extra, other: { executionMode: "sync", ...other } } as unknown as ImageRequest);
    await run({ size: "4K", images: [b64("image/png")] }, { task: "UPSCALE" });
    await run({ size: "2K", images: [b64("image/png")] }, { layers: true });
    const sent = posts(calls);
    expect(sent.map(item => new URL(item.url).pathname)).toEqual(["/v1/task/submit", "/v1/task/submit"]);
    expect(JSON.parse(sent[0]!.body!).input.task).toBe("UPSCALE");
    expect(JSON.parse(sent[1]!.body!).input.layers).toBe(true);
    await expect(run({ size: "1K", images: [b64("image/png")] }, { task: "UPSCALE" })).rejects.toThrow(/2K/);
    await expect(run({ size: "2K" }, { task: "UPSCALE" })).rejects.toThrow(/1 张/);
    expect(posts(calls).length).toBe(2);
    expect(JSON.stringify(models.find(m => m.id === "gemini-nano-banana-3")!.rules)).not.toContain("SVG_LAYERING");
  });

  const videoRequest = { model: "oxygen-1.0", prompt: "x", duration: 5, resolution: "480p" } as unknown as VideoRequest;

  test("提交响应正文中断、200 无任务 ID：只提交一次并提示可能已受理，不标为失败", async () => {
    const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error("socket closed")); } }), { status: 200 });
    for (const respond of [broken, () => jsonRes({ ok: 1 }), () => new Response("", { status: 200 })]) {
      const { mockFetch, calls } = createMockFetch(respond);
      const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
      const error = await errorOf(() => provider.generateVideo!(videoRequest));
      expect(error.message).toMatch(/可能已受理/);
      expect(error.code).not.toBe("MEDIA_TASK_FAILED");
      expect(calls.length).toBe(1);
    }
    const { mockFetch } = createMockFetch(broken);
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    expect((await errorOf(() => provider.generateImage!({ model: "gpt-image-2", prompt: "x" }))).message).toMatch(/可能已生成并计费/);
  });

  test("同步生图 408 / 5xx 提示可能已计费，400 不提示", async () => {
    for (const [status, warned] of [[408, true], [502, true], [400, false]] as const) {
      const { mockFetch, calls } = createMockFetch(() => jsonRes({ error: { message: "boom" } }, status));
      const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
      const error = await errorOf(() => provider.generateImage!({ model: "gpt-image-2", prompt: "x" }));
      expect(/可能已生成并计费/.test(error.message)).toBe(warned);
      expect(calls.length).toBe(1);
    }
  });

  test("明确的 4xx 拒绝直接报错，不去轮询错误体里的无关 id", async () => {
    const { mockFetch, calls } = createMockFetch(() => jsonRes({ id: "err_123", task_id: "task_x", error: { message: "bad param" } }, 400));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    expect((await errorOf(() => provider.generateVideo!(videoRequest))).message).toContain("bad param");
    expect(calls.length).toBe(1);
    const second = createMockFetch(() => jsonRes({ id: "err_123", error: { message: "bad gateway" } }, 502));
    const other = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, second.mockFetch);
    expect((await errorOf(() => other.generateVideo!(videoRequest))).message).toMatch(/请勿重复提交/);
    expect(second.calls.length).toBe(1);
  });

  test("任务数据保存失败仍继续取回已付费结果；取不回时错误带任务 ID", async () => {
    let done = true;
    const { mockFetch, calls } = createMockFetch(req => {
      if (req.method === "POST") return jsonRes({ id: "task_save" });
      return done ? jsonRes({ status: "completed", video_url: "https://cdn.test/v.mp4" }) : jsonRes({ error: { message: "no" } }, 401);
    });
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch, undefined, async () => { throw new Error("disk full"); });
    expect(await provider.generateVideo!(videoRequest)).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.test/v.mp4" }]);
    done = false;
    const error = await errorOf(() => provider.generateVideo!(videoRequest));
    expect(error.message).toContain("task_save");
    expect(error.message).toContain("disk full");
    expect(posts(calls).length).toBe(2);
  });

  test("未知状态不会一直轮询：有限次后带任务 ID 告知用户，且可恢复", async () => {
    const { mockFetch, calls } = createMockFetch(req => req.method === "POST" ? jsonRes({ output: { task_id: "task_u" } }) : jsonRes({ status: "UNKNOWN" }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const error = await errorOf(() => provider.generateVideo!({ model: "wan2.7-t2v", prompt: "x", duration: 5, resolution: "720P" }));
    expect(error.message).toContain("task_u");
    expect(error.message).toContain("UNKNOWN");
    expect(error.code).not.toBe("MEDIA_TASK_FAILED");
    expect(calls.length).toBeLessThan(40);
  }, 5000);

  test("提交后短暂的 404 会重试；持续 404 带任务 ID 报错", async () => {
    let missing = 2;
    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") return jsonRes({ id: "task_404" });
      return missing-- > 0 ? jsonRes({ error: { message: "not found" } }, 404) : jsonRes({ status: "completed", video_url: "https://cdn.test/v.mp4" });
    });
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    expect((await provider.generateVideo!(videoRequest)).length).toBe(1);
    missing = 99;
    const error = await errorOf(() => provider.generateVideo!(videoRequest));
    expect(error.message).toContain("task_404");
    expect(error.code).not.toBe("MEDIA_TASK_FAILED");
  });

  test("成品下载失败会重试；仍失败时带任务 ID 且可恢复", async () => {
    let failures = 1;
    const { mockFetch, calls } = createMockFetch(req => {
      if (req.method === "POST") return jsonRes({ id: "task_dl" });
      if (req.url.endsWith("/content")) return failures-- > 0 ? jsonRes({ error: { message: "not ready" } }, 400) : new Response(new Uint8Array([1]), { headers: { "content-type": "video/mp4" } });
      return jsonRes({ status: "completed" });
    });
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const request = { model: "grok-imagine-video", prompt: "x", duration: 4, resolution: "480p" } as unknown as VideoRequest;
    expect((await provider.generateVideo!(request))[0]?.type).toBe("binary");
    failures = 99;
    const error = await errorOf(() => provider.generateVideo!(request));
    expect(error.message).toContain("task_dl");
    expect(error.code).not.toBe("MEDIA_TASK_FAILED");
    expect(posts(calls).length).toBe(2);
  });

  test("查询请求带超时，挂起的连接不会让轮询永远等待", async () => {
    let signal: AbortSignal | undefined | null;
    const { mockFetch } = createMockFetch(() => jsonRes({ status: "completed", video_url: "https://cdn.test/v.mp4" }));
    const spy = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => { signal = init?.signal; return mockFetch(input, init); }, { preconnect: fetch.preconnect }) as typeof fetch;
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, spy);
    await provider.resumeTask!({ kind: "apiyi", endpointKind: "videos", mediaType: "video", taskId: "t", model: "oxygen-1.0" });
    expect(signal).toBeTruthy();
  });

  test("Grok 审核拦截的提示说明仍会计费", async () => {
    const { mockFetch } = createMockFetch(req => req.method === "POST" ? jsonRes({ id: "t" }) : jsonRes({ status: "completed", error: { code: "moderation_blocked", message: "blocked" } }));
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const error = await errorOf(() => provider.generateVideo!({ model: "grok-imagine-video", prompt: "x", duration: 4, resolution: "480p" }));
    expect(error.code).toBe("MEDIA_TASK_FAILED");
    expect(error.message).toContain("照常计费");
  });
});

describe("API易 临时公网素材链接与混合媒体引用映射", () => {
  const realFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const shareBase = "https://share.example.com";
  const sharePassword = "mock-share-password";

  const makePng = (tag: string) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from(tag.padEnd(12, "_"))]);
  const makeMp4 = (tag: string) => Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypisom\0\0\0\0isom"), Buffer.from(tag.padEnd(12, "_"))]);
  const makeWav = (tag: string) => Buffer.concat([Buffer.from("RIFF"), Buffer.from([36, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.from(tag.padEnd(12, "_"))]);
  const localImg = (tag: string) => ({ type: "base64" as const, data: makePng(tag).toString("base64"), mimeType: "image/png", name: `${tag}.png` });
  const localVid = (tag: string) => ({ type: "base64" as const, data: makeMp4(tag).toString("base64"), mimeType: "video/mp4", name: `${tag}.mp4` });
  const localAud = (tag: string) => ({ type: "base64" as const, data: makeWav(tag).toString("base64"), mimeType: "audio/wav", name: `${tag}.wav` });

  beforeAll(() => {
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, _ms?: number, ...args: unknown[]) => originalSetTimeout(fn, 0, ...args)) as typeof setTimeout;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = originalSetTimeout;
  });

  function setupMockShare(options: { failOnPutIndex?: number; onEvent?: (ev: string) => void } = {}) {
    conf.set("settings", {
      ...conf.get("settings", {}),
      share: { server: shareBase, password: sharePassword },
    });
    let putCount = 0;
    const uploaded: { kind: string; hash: string; url: string }[] = [];
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(`${shareBase}/api/share/mediaLinks/`)) {
        throw new Error(`Unexpected global fetch: ${url}`);
      }
      const parsed = new URL(url);
      const kind = parsed.searchParams.get("kind") ?? "image";
      const hash = parsed.searchParams.get("hash") ?? "";
      if (parsed.pathname.endsWith("/find")) {
        return jsonRes({ code: 200, data: { link: null } });
      }
      if (parsed.pathname.endsWith("/put")) {
        putCount++;
        options.onEvent?.(`upload:${kind}:${putCount}`);
        if (options.failOnPutIndex && putCount === options.failOnPutIndex) {
          return jsonRes({ code: 500, message: "disk error" }, 500);
        }
        const ext = kind === "video" ? "mp4" : kind === "audio" ? "wav" : "png";
        const name = `${hash.slice(0, 48).padEnd(48, "0")}.${ext}`;
        const publicUrl = `${shareBase}/api/share/media/${name}`;
        uploaded.push({ kind, hash, url: publicUrl });
        return jsonRes({ code: 200, data: { link: { name, mimeType: `${kind}/${ext}`, size: 32, expiresAt: Date.now() + 86_400_000 } } });
      }
      throw new Error(`Unexpected share path: ${parsed.pathname}`);
    }, { preconnect: fetch.preconnect }) as typeof fetch;
    return { uploaded, getPutCount: () => putCount };
  }

  test("Muse Video 2.0：多张本地图 + 1 段视频 + 5 段音频 + 已有 https 链接，先全部上传再提交，{{ref N}} 精准映射且 taskData 不含链接", async () => {
    const timeline: string[] = [];
    const { uploaded, getPutCount } = setupMockShare({ onEvent: ev => timeline.push(ev) });
    const saved: ProviderTaskData[] = [];
    let submittedBody: Record<string, unknown> | undefined;
    let postCalls = 0;

    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        postCalls++;
        timeline.push("submit");
        submittedBody = JSON.parse(req.body!) as Record<string, unknown>;
        return jsonRes({ id: "muse_task_1", status: "queued" });
      }
      return jsonRes({ id: "muse_task_1", status: "completed", video_url: "https://cdn.apiyi.test/muse_out.mp4" });
    });

    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch, undefined, async d => { saved.push(d); });
    const existingHttps = "https://cdn.existing.example/keep-me.png";
    const result = await provider.generateVideo!({
      model: "muse-video-2.0",
      prompt: "动作学 {{ref 1}}，主角 {{ref 3}} 和 {{ref 4}}，场景 {{ref 7}}，声音 {{ref 2}} {{ref 5}} {{ref 6}} {{ref 8}} {{ref 9}}",
      images: [localImg("muse-i1"), { type: "url", url: existingHttps }, localImg("muse-i3")],
      videos: [localVid("muse-v1")],
      audios: [localAud("muse-a1"), localAud("muse-a2"), localAud("muse-a3"), localAud("muse-a4"), localAud("muse-a5")],
      ratio: "21:9",
      duration: 10,
      referenceOrder: [
        { type: "video", index: 0 },
        { type: "audio", index: 0 },
        { type: "image", index: 0 },
        { type: "image", index: 1 },
        { type: "audio", index: 1 },
        { type: "audio", index: 2 },
        { type: "image", index: 2 },
        { type: "audio", index: 3 },
        { type: "audio", index: 4 },
      ],
    } as unknown as VideoRequest);

    expect(result).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.apiyi.test/muse_out.mp4" }]);
    expect(postCalls).toBe(1);
    // 2 张本地图（第 2 张已是 https 原样复用）+ 1 段视频 + 5 段音频 = 8 次上传，且全部早于 submit
    expect(getPutCount()).toBe(8);
    expect(timeline.indexOf("submit")).toBe(8);

    const refImages = submittedBody!.reference_images as string[];
    const refVideos = submittedBody!.reference_videos as string[];
    const refAudios = submittedBody!.reference_audios as string[];
    expect(refImages.length).toBe(3);
    expect(refImages[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/[0-9a-f]{48}\.png$/);
    expect(refImages[1]).toBe(existingHttps);
    expect(refImages[2]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/[0-9a-f]{48}\.png$/);
    expect(refVideos.length).toBe(1);
    expect(refVideos[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/[0-9a-f]{48}\.mp4$/);
    expect(refAudios.length).toBe(5);
    for (const u of refAudios) expect(u).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/[0-9a-f]{48}\.wav$/);
    expect(JSON.stringify(submittedBody)).not.toContain("data:");
    expect(submittedBody!.prompt).toBe("动作学 @Video1，主角 @Image1 和 @Image2，场景 @Image3，声音 @Audio1 @Audio2 @Audio3 @Audio4 @Audio5");
    expect(submittedBody!.size).toBe("21:9");
    expect(submittedBody!.seconds).toBe(10);

    // 持久化恢复数据中绝不保存临时公网链接
    expect(saved.length).toBe(1);
    expect(JSON.stringify(saved)).not.toContain(shareBase);
    expect(uploaded.length).toBe(8);

    // 恢复任务不重新上传、不重复提交
    const resumed = await provider.resumeTask!(saved[0]!);
    expect(resumed).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.apiyi.test/muse_out.mp4" }]);
    expect(getPutCount()).toBe(8);
    expect(postCalls).toBe(1);
  });

  test("上传失败或未配置共享服务器时不提交任何任务；参数非法时不触发上传", async () => {
    let postCalls = 0;
    const { mockFetch } = createMockFetch(() => {
      postCalls++;
      return jsonRes({ id: "should_not_submit" });
    });
    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    // 1. 未配置共享服务器 -> 抛出清晰中文错误，0 提交
    conf.set("settings", { ...conf.get("settings", {}), share: {} });
    await expect(provider.generateVideo!({
      model: "muse-video-2.0",
      prompt: "test no share",
      images: [localImg("no-share-1")],
      duration: 4,
    })).rejects.toThrow(/共享服务器/);
    expect(postCalls).toBe(0);

    // 2. 多素材上传到第 2 个失败 -> 抛错，0 提交
    const shareFail = setupMockShare({ failOnPutIndex: 2 });
    await expect(provider.generateVideo!({
      model: "muse-video-2.0",
      prompt: "test fail second",
      images: [localImg("fail-i1"), localImg("fail-i2")],
      duration: 4,
    })).rejects.toThrow(/disk error/);
    expect(shareFail.getPutCount()).toBe(2);
    expect(postCalls).toBe(0);

    // 3. 参数校验失败（时长超 30 秒）-> 先于上传报错，0 上传 0 提交
    const shareUnused = setupMockShare();
    await expect(provider.generateVideo!({
      model: "muse-video-2.0",
      prompt: "bad duration",
      images: [localImg("bad-dur-1")],
      duration: 31,
    })).rejects.toThrow(/4–30/);
    expect(shareUnused.getPutCount()).toBe(0);
    expect(postCalls).toBe(0);
  });

  test("Base64 模型零上传；混合模态模型仅上传要求公网链接的素材且引用映射准确", async () => {
    // 即使清空共享服务器设置，纯 Base64 用法仍全部成功且 0 次上传
    conf.set("settings", { ...conf.get("settings", {}), share: {} });
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    const { mockFetch } = createMockFetch(req => {
      const path = new URL(req.url).pathname;
      if (req.method === "POST") {
        const body = req.isBlob ? { multipart: true } : JSON.parse(req.body!) as Record<string, unknown>;
        posted.push({ path, body });
        if (path.startsWith("/v1/images/")) return jsonRes({ data: [{ b64_json: makePng("out").toString("base64") }] });
        if (path.includes("/seedance/")) return jsonRes({ id: "t_sd" });
        if (path.includes("/hailuo")) return jsonRes({ task_id: "t_hl" });
        if (path.includes("/wan/")) return jsonRes({ output: { task_id: "t_wan" } });
        return jsonRes({ id: "t_vid", status: "queued" });
      }
      if (path.includes("/seedance/")) return jsonRes({ id: "t_sd", status: "succeeded", content: { video_url: "https://cdn.test/sd.mp4" } });
      if (path.includes("/hailuo")) return jsonRes({ task: { id: "t_hl", status: "succeeded", content: { url: "https://cdn.test/hl.mp4" } } });
      if (path.startsWith("/v1/tasks/")) return jsonRes({ task_id: "t_wan", status: "completed", result_url: "https://cdn.test/wan.mp4" });
      return jsonRes({ id: "t_vid", status: "completed", video_url: "https://cdn.test/v.mp4" });
    });

    const provider = await loadMediaProviderSource(apiyiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    // Base64 图像、Seedance 图、HappyWan 图+音频、Oxygen 图均不触碰共享服务器
    await provider.generateImage!({ model: "flux-2-pro", prompt: "x", images: [localImg("b64-flux")], ratio: "16:9" });
    await provider.generateVideo!({ model: "doubao-seedance-2-6-261215", prompt: "x", images: [localImg("b64-sd-i")], duration: 5, resolution: "720p" });
    await provider.generateVideo!({ model: "happywan", prompt: "x", images: [localImg("b64-hw-i")], audios: [localAud("b64-hw-a")], duration: 5, resolution: "720P" });
    await provider.generateVideo!({ model: "oxygen-1.0", prompt: "x", images: [localImg("b64-ox-i")], duration: 5, resolution: "480p" });
    expect(posted.length).toBe(4);

    // 现在启用共享服务器，验证各混合/全公网模型的按需上传与引用语法
    const { getPutCount } = setupMockShare();

    // 1. Seedance 2.6：图保留 Base64，视频+音频上传（+2）
    await provider.generateVideo!({
      model: "doubao-seedance-2-6-261215",
      prompt: "听 {{ref 1}}，用 {{ref 2}} 和 {{ref 3}}",
      images: [localImg("mix-sd-i")],
      videos: [localVid("mix-sd-v")],
      audios: [localAud("mix-sd-a")],
      duration: 5,
      resolution: "720p",
      referenceOrder: [{ type: "audio", index: 0 }, { type: "video", index: 0 }, { type: "image", index: 0 }],
    } as unknown as VideoRequest);
    const sdContent = posted.at(-1)!.body.content as Record<string, any>[];
    expect(sdContent[0].text).toBe("听 @音频1，用 @视频1 和 @图像1");
    expect(sdContent[1].image_url.url).toMatch(/^data:image\/png;base64,/);
    expect(sdContent[2].video_url.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect(sdContent[3].audio_url.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);
    expect(getPutCount()).toBe(2);

    // 2. Wan 3.0：图保留 Base64，视频+音频上传（+2 -> 4）
    await provider.generateVideo!({
      model: "wan3.0-video",
      prompt: "看 {{ref 1}} 配 {{ref 2}} 图 {{ref 3}}",
      images: [localImg("mix-w3-i")],
      videos: [localVid("mix-w3-v")],
      audios: [localAud("mix-w3-a")],
      duration: 5,
      resolution: "720P",
      referenceOrder: [{ type: "video", index: 0 }, { type: "audio", index: 0 }, { type: "image", index: 0 }],
    } as unknown as VideoRequest);
    const w3Input = posted.at(-1)!.body.input as { prompt: string; media: { type: string; url: string }[] };
    expect(w3Input.prompt).toBe("看 视频1 配 音频1 图 图1");
    expect(w3Input.media[0]).toMatchObject({ type: "reference_image" });
    expect(w3Input.media[0]!.url).toMatch(/^data:image\/png;base64,/);
    expect(w3Input.media[1]!.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect(w3Input.media[2]!.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);
    expect(getPutCount()).toBe(4);

    // 3. HappyWan：图+音频保留 Base64，仅视频上传（+1 -> 5）
    await provider.generateVideo!({
      model: "happywan",
      prompt: "参考 {{ref 1}}",
      images: [localImg("mix-hw-i")],
      videos: [localVid("mix-hw-v")],
      audios: [localAud("mix-hw-a")],
      duration: 5,
      resolution: "720P",
    });
    const hwMedia = (posted.at(-1)!.body.input as { media: { type: string; url: string }[] }).media;
    expect(hwMedia[0]!.url).toMatch(/^data:image\/png;base64,/);
    expect(hwMedia[1]!.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect(hwMedia[2]!.url).toMatch(/^data:audio\/wav;base64,/);
    expect(getPutCount()).toBe(5);

    // 4. Wan 2.7 i2v：首帧与 driving_audio 都上传（+2 -> 7）
    await provider.generateVideo!({
      model: "wan2.7-i2v",
      prompt: "对口型",
      images: [localImg("mix-w27-i")],
      audios: [localAud("mix-w27-a")],
      duration: 5,
      resolution: "720P",
    });
    const w27Media = (posted.at(-1)!.body.input as { media: { type: string; url: string }[] }).media;
    expect(w27Media[0]).toMatchObject({ type: "first_frame" });
    expect(w27Media[0]!.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.png$/);
    expect(w27Media[1]).toMatchObject({ type: "driving_audio" });
    expect(w27Media[1]!.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);
    expect(getPutCount()).toBe(7);

    // Wan 参考生视频与编辑的图、视频都上传，HappyHorse 图片可用 Base64（+5 -> 12）
    const media = () => (posted.at(-1)!.body.input as { media: { type: string; url: string }[] }).media.map(item => `${item.type} ${item.url.slice(0, 5)}`);
    await provider.generateVideo!({ model: "wan2.7-r2v", prompt: "x", images: [localImg("mix-r2v-i")], videos: [localVid("mix-r2v-v")], duration: 5, resolution: "720P" });
    expect(media()).toEqual(["reference_image https", "reference_video https"]);
    await provider.generateVideo!({ model: "happyhorse-1.0-video-edit", prompt: "x", images: [localImg("mix-r2v-i")], videos: [localVid("mix-hh-v")], resolution: "720P" });
    expect(media()).toEqual(["video https", "reference_image data:"]);
    await provider.generateVideo!({ model: "wan2.7-videoedit", prompt: "x", images: [localImg("mix-edit-i")], videos: [localVid("mix-hh-v")], resolution: "720P" });
    expect(media()).toEqual(["video https", "reference_image https"]);
    expect(getPutCount()).toBe(12);

    // 5. MiniMax-H3 Pro：图/视频/音频全部上传（+3 -> 15），singleImage 发 first_frame（+1 -> 16）
    await provider.generateVideo!({
      model: "MiniMax-H3-1080P",
      prompt: "{{ref 2}} 按 {{ref 1}} 动作随 {{ref 3}} 节奏",
      images: [localImg("mix-h3-i")],
      videos: [localVid("mix-h3-v")],
      audios: [localAud("mix-h3-a")],
      duration: 5,
      referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 0 }, { type: "audio", index: 0 }],
    } as unknown as VideoRequest);
    const h3Content = posted.at(-1)!.body.content as Record<string, any>[];
    expect(h3Content[0].text).toBe("<Picture 1> 按 <Video 1> 动作随 <Audio 1> 节奏");
    expect(h3Content[1].image_url.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.png$/);
    expect(h3Content[2].video_url.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect(h3Content[3].audio_url.url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);
    expect(getPutCount()).toBe(15);

    await provider.generateVideo!({
      model: "MiniMax-H3",
      mode: "singleImage",
      prompt: "首帧起舞",
      images: [localImg("mix-h3-single")],
      duration: 5,
    });
    const h3Single = posted.at(-1)!.body.content as Record<string, any>[];
    expect(h3Single[1].role).toBe("first_frame");
    expect(getPutCount()).toBe(16);

    // 6. Oxygen 1.0：图保留 Base64，视频+音频上传（+2 -> 18）
    await provider.generateVideo!({
      model: "oxygen-1.0",
      prompt: "{{ref 2}} with {{ref 1}} and {{ref 3}}",
      images: [localImg("mix-ox-i")],
      videos: [localVid("mix-ox-v")],
      audios: [localAud("mix-ox-a")],
      duration: 5,
      resolution: "480p",
      referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 0 }, { type: "audio", index: 0 }],
    } as unknown as VideoRequest);
    const oxBody = posted.at(-1)!.body;
    expect(oxBody.prompt).toBe("Image 1 with Video 1 and Audio 1");
    const oxEnv = JSON.parse(String(oxBody.input_reference)) as Record<string, string[]>;
    expect(oxEnv.reference_images[0]).toMatch(/^data:image\/png;base64,/);
    expect(oxEnv.reference_videos[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect(oxEnv.reference_audios[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);
    expect(getPutCount()).toBe(18);
  });

  test("generation.ts 将 referenceOrder 传给 apiyi，混合媒体端到端生成指向正确且拦截越界引用", async () => {
    const workspace = join(testDataDir, "workspace-gen");
    mkdirSync(join(workspace, "assets"), { recursive: true });
    writeFileSync(join(workspace, "assets/char.png"), makePng("gen-img"));
    writeFileSync(join(workspace, "assets/move.mp4"), makeMp4("gen-vid"));
    writeFileSync(join(workspace, "assets/voice.wav"), makeWav("gen-aud"));

    conf.set("settings", {
      ...conf.get("settings", {}),
      share: { server: shareBase, password: sharePassword },
      mediaProviderConfigs: { apiyi: { apiKey: fakeApiKey, baseUrl: "https://api.apiyi.com" } },
    });

    let capturedSubmit: Record<string, unknown> | undefined;
    const outputVideo = makeMp4("gen-result-video");
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url);
      if (url.startsWith(`${shareBase}/api/share/mediaLinks/find`)) return jsonRes({ code: 200, data: { link: null } });
      if (url.startsWith(`${shareBase}/api/share/mediaLinks/put`)) {
        const kind = parsed.searchParams.get("kind") ?? "image";
        const hash = parsed.searchParams.get("hash") ?? "";
        const ext = kind === "video" ? "mp4" : kind === "audio" ? "wav" : "png";
        const name = `${hash.slice(0, 48).padEnd(48, "0")}.${ext}`;
        return jsonRes({ code: 200, data: { link: { name, mimeType: `${kind}/${ext}`, size: 32, expiresAt: Date.now() + 86_400_000 } } });
      }
      if (url === "https://api.apiyi.com/v1/videos" && (init?.method ?? "GET").toUpperCase() === "POST") {
        capturedSubmit = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonRes({ id: "gen_muse_1", status: "queued" });
      }
      if (url === "https://api.apiyi.com/v1/videos/gen_muse_1") {
        return jsonRes({ id: "gen_muse_1", status: "completed", video_url: "https://cdn.apiyi.test/gen_out.mp4" });
      }
      if (url === "https://cdn.apiyi.test/gen_out.mp4") {
        return new Response(outputVideo, { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      throw new Error(`Unexpected fetch in generation e2e: ${url}`);
    }, { preconnect: fetch.preconnect }) as typeof fetch;

    const generated = await generateMedia(workspace, "video", {
      providerId: "apiyi",
      modelId: "muse-video-2.0",
      prompt: "声音 {{ref 1}}，动作 {{ref 2}}，角色 {{ref 3}}",
      images: [{ path: "assets/char.png", mimeType: "image/png" }],
      videos: [{ path: "assets/move.mp4", mimeType: "video/mp4" }],
      audios: [{ path: "assets/voice.wav", mimeType: "audio/wav" }],
      referenceOrder: [
        { type: "audio", index: 0 },
        { type: "video", index: 0 },
        { type: "image", index: 0 },
      ],
      duration: 6,
      ratio: "16:9",
      resolution: "720p",
    });

    expect(generated.length).toBe(1);
    expect(capturedSubmit?.prompt).toBe("声音 @Audio1，动作 @Video1，角色 @Image1");
    expect((capturedSubmit?.reference_images as string[])?.[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.png$/);
    expect((capturedSubmit?.reference_videos as string[])?.[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.mp4$/);
    expect((capturedSubmit?.reference_audios as string[])?.[0]).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/.+\.wav$/);

    // 越界引用标记应被 generation.ts 直接拦截
    await expect(generateMedia(workspace, "video", {
      providerId: "apiyi",
      modelId: "muse-video-2.0",
      prompt: "引用不存在 {{ref 9}}",
      images: [{ path: "assets/char.png", mimeType: "image/png" }],
      referenceOrder: [{ type: "image", index: 0 }],
      duration: 4,
      ratio: "16:9",
    })).rejects.toThrow(/\{\{ref 9\}\}/);
  });
});
