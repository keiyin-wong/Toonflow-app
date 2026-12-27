import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 在导入任何 server 模块前锁定隔离临时数据目录，绝不触碰用户 data/ 或项目 build/。
const testDataDir = join(tmpdir(), `tf-zzai-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
mkdirSync(testDataDir, { recursive: true });
process.env.TOONFLOW_DATA_DIR = testDataDir;

const zzaiSourcePath = resolve(import.meta.dirname, "../../../packages/providers/src/media/zzai.ts");
const zzaiSource = readFileSync(zzaiSourcePath, "utf8");

const [{ validateMediaProviderSource, loadMediaProviderSource, listMediaProviders }, { listMediaModels }, { createApp }] = await Promise.all([
  import("../src/utils/media/provider"),
  import("../src/utils/media/generation"),
  import("../src/app"),
]);

const fakeApiKey = "sk-zzai-mock-secret-key-99999";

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

describe("ZZAI 供应商源码校验与隔离副本自动加载", () => {
  test("源码通过 AST 校验并包含全部公开文档图片、视频、音频模型", () => {
    const meta = validateMediaProviderSource(zzaiSource);
    expect(meta.id).toBe("zzai");
    expect(meta.supportsPrice).toBe(true);
    expect(meta.supportsBalance).toBe(true);
    const byType = { image: 0, video: 0, audio: 0 };
    for (const m of meta.models) {
      if (m.type === "image" || m.type === "video" || m.type === "audio") byType[m.type]++;
    }
    expect(byType.image).toBeGreaterThanOrEqual(90);
    expect(byType.video).toBeGreaterThanOrEqual(200);
    expect(byType.audio).toBeGreaterThanOrEqual(35);
    const ids = new Set(meta.models.map(m => m.id));
    expect(ids.has("seedream-v5.5-t2i")).toBe(true);
    expect(ids.has("seedance-2.6-standard-multi")).toBe(true);
    expect(ids.has("MiniMax-H3")).toBe(true);
    expect(ids.has("doubao-seed-tts-2.0")).toBe(true);
    expect(ids.has("suno-generation")).toBe(true);
    expect(ids.has("flowmusic-generation")).toBe(true);
    // 未在公开文档说明参数契约的折扣版模型不猜测纳入
    expect(ids.has("seedance-2.0-discount-t2v")).toBe(false);
    expect(ids.has("seedance-2.5-discount-t2v")).toBe(false);
  });

  test("隔离副本 createApp 自动安装 zzai.ts 并可通过 listMediaProviders / listMediaModels 列出", async () => {
    await createApp({
      webRoot: resolve(testDataDir, "emptyWeb"),
      dataDirectory: testDataDir,
      providersRoot: resolve(import.meta.dirname, "../../../packages/providers/src"),
    });
    expect(existsSync(join(testDataDir, "providers", "zzai.ts"))).toBe(true);
    const providers = await listMediaProviders();
    const zzai = providers.find(p => p.id === "zzai");
    expect(zzai).toBeDefined();
    expect(zzai?.loadError).toBe("");
    expect(zzai?.models.length).toBeGreaterThan(300);

    const models = await listMediaModels();
    const zzaiModels = models.filter(m => m.providerId === "zzai");
    expect(zzaiModels.length).toBe(zzai?.models.length);
    expect(zzaiModels.some(m => m.type === "image" && m.modelId === "zhenzhen-image-nb-3")).toBe(true);
    expect(zzaiModels.some(m => m.type === "video" && m.modelId === "seedance-2.6-standard-t2v")).toBe(true);
    expect(zzaiModels.some(m => m.type === "audio" && m.modelId === "doubao-seed-tts-2.0")).toBe(true);
  });
});

describe("ZZAI Mock API 请求、轮询、恢复、余额、估价与错误处理", () => {
  test("图片生成：Seedream 规范化 /v1 Base URL、轮询、图层拆分多图上传、nb-2 不传 output_format 与 Midjourney", async () => {
    let pollCount = 0;
    const { mockFetch, calls } = createMockFetch(req => {
      expect(req.headers.authorization).toBe(`Bearer ${fakeApiKey}`);
      expect(req.headers["user-agent"]).toBe("Toonflow-ZZAI/1.0");
      if (req.url === "https://api.seedance.nz/v1/files/upload") {
        expect(req.isBlob).toBe(true);
        return jsonRes({ url: "https://cdn.zzai.test/uploaded-ref.png", file_type: "image", size: 12, expires_in: 86400 });
      }
      if (req.url === "https://api.seedance.nz/v1/image/generations" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        if (body.model === "seedream-v5.5-t2i") {
          expect(body.metadata).toEqual({ resolution: "2k", output_format: "png" });
          return jsonRes({ id: "task_img_1", task_id: "task_img_1", status: "queued" });
        }
        if (body.model === "seedream-v5.5-layer-decomposition") {
          expect(body.images).toEqual(["https://cdn.zzai.test/uploaded-ref.png"]);
          return jsonRes({ id: "task_img_layers", status: "queued" });
        }
        if (body.model === "zhenzhen-image-nb-2") {
          expect(body.output_format).toBeUndefined();
          expect(body.metadata?.output_format).toBeUndefined();
          expect(body.metadata?.resolution).toBe("2k");
          return jsonRes({ id: "task_nb2", status: "queued" });
        }
      }
      if (req.url === "https://api.seedance.nz/v1/image/generations/task_img_1") {
        pollCount++;
        if (pollCount === 1) return jsonRes({ code: "success", data: { task_id: "task_img_1", status: "IN_PROGRESS" } });
        return jsonRes({ code: "success", data: { task_id: "task_img_1", status: "SUCCESS", result_url: "https://cdn.zzai.test/out1.png" } });
      }
      if (req.url === "https://api.seedance.nz/v1/image/generations/task_img_layers") {
        return jsonRes({
          code: "success",
          data: {
            task_id: "task_img_layers",
            status: "SUCCESS",
            result_url: "https://cdn.zzai.test/base.jpg",
            data: { content: { image_urls: ["https://cdn.zzai.test/base.jpg", "https://cdn.zzai.test/layer1.png"] } },
          },
        });
      }
      if (req.url === "https://api.seedance.nz/v1/image/generations/task_nb2") {
        return jsonRes({ code: "success", data: { task_id: "task_nb2", status: "SUCCESS", result_url: "https://cdn.zzai.test/nb2.png" } });
      }
      if (req.url === "https://api.seedance.nz/v1/midjourney/generations" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        expect(body.prompt).toBe("sunset mountain");
        expect(body.size).toBe("16:9");
        return jsonRes({ id: "task_mj_1", status: "SUBMITTED" });
      }
      if (req.url === "https://api.seedance.nz/v1/midjourney/tasks/task_mj_1") {
        return jsonRes({ id: "task_mj_1", status: "SUCCESS", image_urls: ["https://cdn.zzai.test/mj0.png", "https://cdn.zzai.test/mj1.png"] });
      }
      return jsonRes({ error: { message: `unexpected ${req.method} ${req.url}` } }, 404);
    });

    // 刻意在 baseUrl 末尾加 /v1/，验证自动规整不出现 /v1/v1/...
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey, baseUrl: "https://api.seedance.nz/v1/" }, undefined, mockFetch);

    const img1 = await provider.generateImage!({ model: "seedream-v5.5-t2i", prompt: "ceramic teapot", size: "2K", outputFormat: "png" });
    expect(img1).toEqual([{ mediaType: "image", type: "url", url: "https://cdn.zzai.test/out1.png" }]);
    expect(pollCount).toBe(2);

    const layers = await provider.generateImage!({
      model: "seedream-v5.5-layer-decomposition",
      prompt: "",
      images: [{ type: "binary", data: new Uint8Array([137, 80, 78, 71]), mimeType: "image/png" }],
    });
    expect(layers).toEqual([
      { mediaType: "image", type: "url", url: "https://cdn.zzai.test/base.jpg" },
      { mediaType: "image", type: "url", url: "https://cdn.zzai.test/layer1.png" },
    ]);

    const nb2 = await provider.generateImage!({ model: "zhenzhen-image-nb-2", prompt: "cat", size: "2K", outputFormat: "png" });
    expect(nb2).toEqual([{ mediaType: "image", type: "url", url: "https://cdn.zzai.test/nb2.png" }]);

    const mj = await provider.generateImage!({ model: "midjourney-imagine", prompt: "sunset mountain", ratio: "16:9" });
    expect(mj).toEqual([
      { mediaType: "image", type: "url", url: "https://cdn.zzai.test/mj0.png" },
      { mediaType: "image", type: "url", url: "https://cdn.zzai.test/mj1.png" },
    ]);
    expect(calls.length).toBeGreaterThan(0);
  }, 15_000);

  test("视频生成：Seedance 多模态 metadata.content、MiniMax-H3 V2、Wan 3.0 拒绝 21:9 与 resumeTask", async () => {
    const savedTasks: Record<string, unknown>[] = [];
    let submitCount = 0;
    const { mockFetch } = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/v1/videos" && req.method === "POST") {
        submitCount++;
        const body = JSON.parse(req.body!);
        if (body.model === "seedance-2.6-standard-multi") {
          expect(body.prompt).toBe("把 @Video 1 中的人物换成 @Image 1");
          expect(body.images).toBeUndefined();
          expect(body.seconds).toBe("8");
          expect(body.metadata.resolution).toBe("1080p");
          expect(body.metadata.content).toEqual([
            { type: "image_url", image_url: { url: "https://cdn.example.com/p.png" } },
            { type: "video_url", video_url: { url: "https://cdn.example.com/v.mp4" } },
          ]);
          return jsonRes({ id: "task_vid_1", object: "video", status: "queued" });
        }
        if (body.model === "flux-3.1-video") {
          expect(body.metadata?.generate_audio).toBeUndefined();
          return jsonRes({ id: "task_flux_v", status: "queued" });
        }
      }
      if (req.url === "https://api.seedance.nz/v1/videos/task_vid_1") {
        return jsonRes({ id: "task_vid_1", status: "completed", metadata: { url: "https://cdn.zzai.test/vid1.mp4" } });
      }
      if (req.url === "https://api.seedance.nz/v1/videos/task_flux_v") {
        return jsonRes({ id: "task_flux_v", status: "completed", metadata: { url: "https://cdn.zzai.test/flux.mp4" } });
      }
      if (req.url === "https://api.seedance.nz/v2/video_generation" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        expect(body.model).toBe("MiniMax-H3");
        expect(body.resolution).toBe("768P");
        expect(body.duration).toBe(5);
        expect(body.content).toEqual([
          { type: "text", text: "自然过渡" },
          { type: "image_url", image_url: { url: "https://cdn.example.com/start.jpg" }, role: "first_frame" },
          { type: "image_url", image_url: { url: "https://cdn.example.com/end.jpg" }, role: "last_frame" },
        ]);
        return jsonRes({ task_id: "task_mm_v2" });
      }
      if (req.url === "https://api.seedance.nz/v2/query/video_generation/task_mm_v2") {
        return jsonRes({ task: { status: "succeeded", content: { url: "https://cdn.zzai.test/mm.mp4" } } });
      }
      return jsonRes({ error: { message: `unexpected ${req.method} ${req.url}` } }, 404);
    });

    const provider = await loadMediaProviderSource(
      zzaiSource,
      { apiKey: fakeApiKey },
      undefined,
      mockFetch,
      undefined,
      async data => { savedTasks.push(data); },
    );

    const v1 = await provider.generateVideo!({
      model: "seedance-2.6-standard-multi",
      prompt: "把 {{ref 2}} 中的人物换成 {{ref 1}}",
      images: [{ type: "url", url: "https://cdn.example.com/p.png" }],
      videos: [{ type: "url", url: "https://cdn.example.com/v.mp4" }],
      duration: 8,
      resolution: "1080p",
    });
    expect(v1).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/vid1.mp4" }]);
    expect(savedTasks[0]).toEqual({ kind: "zzai", endpointKind: "video", mediaType: "video", taskId: "task_vid_1" });

    // resumeTask 只轮询，不重复 POST 提交
    const beforeResume = submitCount;
    const resumed = await provider.resumeTask!(savedTasks[0] as ProviderTaskData);
    expect(resumed).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/vid1.mp4" }]);
    expect(submitCount).toBe(beforeResume);

    // MiniMax-H3 V2 首尾帧
    const mm = await provider.generateVideo!({
      model: "MiniMax-H3",
      prompt: "自然过渡",
      firstFrame: { type: "url", url: "https://cdn.example.com/start.jpg" },
      lastFrame: { type: "url", url: "https://cdn.example.com/end.jpg" },
      resolution: "768P",
      duration: 5,
    });
    expect(mm).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/mm.mp4" }]);

    // FLUX 3.1 不传 generate_audio: false
    const flux = await provider.generateVideo!({ model: "flux-3.1-video", prompt: "river", generateAudio: false });
    expect(flux).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/flux.mp4" }]);

    // Wan 3.0 拒绝 21:9
    await expect(provider.generateVideo!({ model: "wan-3.0-t2v", prompt: "rain", ratio: "21:9" })).rejects.toThrow("21:9");
  });

  test("音频与音乐：Doubao TTS 2.0、Voxtral 不传 speed/instructions、Suno 与 FlowMusic", async () => {
    const { mockFetch } = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/v1/audio/generations" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        if (body.model === "doubao-seed-tts-2.0") {
          expect(body.prompt).toBe("欢迎使用");
          expect(body.metadata.speaker).toBe("zh_female_vv_uranus_bigtts");
          expect(body.metadata.format).toBe("mp3");
          expect(body.metadata.speech_rate).toBe(20);
          return jsonRes({ id: "task_aud_1", status: "queued" });
        }
        if (body.model === "voxtral-mini-tts-3.1") {
          expect(body.metadata.voice).toBe("voice_3142");
          expect(body.metadata.speed).toBeUndefined();
          expect(body.metadata.instructions).toBeUndefined();
          return jsonRes({ id: "task_vox_1", status: "queued" });
        }
      }
      if (req.url === "https://api.seedance.nz/v1/audio/generations/task_aud_1") {
        return jsonRes({ code: "success", data: { task_id: "task_aud_1", status: "SUCCESS", result_url: "https://cdn.zzai.test/tts.mp3" } });
      }
      if (req.url === "https://api.seedance.nz/v1/audio/generations/task_vox_1") {
        return jsonRes({ code: "success", data: { task_id: "task_vox_1", status: "SUCCESS", result_url: "https://cdn.zzai.test/vox.wav" } });
      }
      if (req.url === "https://api.seedance.nz/v1/music/generations" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        if (body.model === "suno") {
          expect(body.version).toBe("v6");
          return jsonRes({ code: 200, data: [{ status: "submitted", task_id: "task_suno_1" }] });
        }
        if (body.model === "flowmusic") {
          expect(body.sound_prompt).toBe("lo-fi piano");
          return jsonRes({ code: 200, data: [{ status: "submitted", task_id: "task_fm_1" }] });
        }
      }
      if (req.url === "https://api.seedance.nz/v1/music/tasks/task_suno_1") {
        return jsonRes({
          code: 200,
          data: {
            status: "completed",
            result: { music: [{ audio_url: "https://cdn.zzai.test/suno-a.mp3" }, { audio_url: "https://cdn.zzai.test/suno-b.mp3" }] },
          },
        });
      }
      if (req.url === "https://api.seedance.nz/v1/music/tasks/task_fm_1") {
        return jsonRes({ code: 200, data: { status: "completed", result: { music: [{ audio_url: "https://cdn.zzai.test/fm.m4a" }] } } });
      }
      return jsonRes({ error: { message: `unexpected ${req.method} ${req.url}` } }, 404);
    });

    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    const tts = await provider.generateAudio!({
      model: "doubao-seed-tts-2.0",
      text: "欢迎使用",
      voice: "zh_female_vv_uranus_bigtts",
      format: "mp3",
      speed: 1.2,
    });
    expect(tts).toEqual([{ mediaType: "audio", type: "url", url: "https://cdn.zzai.test/tts.mp3" }]);

    const vox = await provider.generateAudio!({ model: "voxtral-mini-tts-3.1", text: "你好", speed: 1.5, prompt: "温柔" });
    expect(vox).toEqual([{ mediaType: "audio", type: "url", url: "https://cdn.zzai.test/vox.wav" }]);

    const suno = await provider.generateAudio!({ model: "suno-generation", prompt: "warm acoustic guitar" });
    expect(suno).toEqual([
      { mediaType: "audio", type: "url", url: "https://cdn.zzai.test/suno-a.mp3" },
      { mediaType: "audio", type: "url", url: "https://cdn.zzai.test/suno-b.mp3" },
    ]);

    const fm = await provider.generateAudio!({ model: "flowmusic-generation", prompt: "lo-fi piano" });
    expect(fm).toEqual([{ mediaType: "audio", type: "url", url: "https://cdn.zzai.test/fm.m4a" }]);
  });

  test("余额查询、只读估价与各类错误处理（含密钥脱敏与 MEDIA_TASK_FAILED）", async () => {
    const { mockFetch } = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/api/usage/wallet/") {
        return jsonRes({ code: true, message: "ok", data: { amount: 12.5, used_amount: 3.2, display_type: "CNY" } });
      }
      if (req.url === "https://api.seedance.nz/v1/video/generations/estimate") {
        return jsonRes({ estimate_available: true, amount: 5.38, currency: "CNY", approximate: true, range: { low: 5.0, high: 5.8 } });
      }
      if (req.url === "https://api.seedance.nz/v1/videos" && req.method === "POST") {
        const body = JSON.parse(req.body!);
        if (body.prompt === "auth-err") return jsonRes({ error: { message: `Invalid key ${fakeApiKey}` } }, 401);
        if (body.prompt === "cf-1010") return new Response("error code: 1010", { status: 403 });
        if (body.prompt === "fail-poll") return jsonRes({ id: "task_fail_1", status: "queued" });
      }
      if (req.url === "https://api.seedance.nz/v1/videos/task_fail_1") {
        return jsonRes({ id: "task_fail_1", status: "failed", error: { code: "video_generation_failed", message: "内容安全未通过" } });
      }
      return jsonRes({ error: { message: "No available channel" } }, 503);
    });

    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    // 余额查询
    const bal = await provider.getBalance!();
    expect(bal).toEqual({ balance: 12.5, unit: "CNY", totalConsumption: 3.2 });

    // 只读估价
    const price = await provider.getPrice!({ type: "video", model: "wan-3.0-r2v", prompt: "纸船", duration: 10, resolution: "720p" });
    expect(price).toEqual({ price: "¥5.38", tips: "预估价（按实际结算），区间 ¥5–¥5.8" });
    expect(await provider.getPrice!({ type: "video", model: "MiniMax-H3", prompt: "test" })).toBeNull();

    // 401 错误 + 密钥脱敏
    let authErr: Error | undefined;
    try { await provider.generateVideo!({ model: "seedance-2.0-mini-t2v", prompt: "auth-err" }); }
    catch (e) { authErr = e as Error; }
    expect(authErr?.message).toContain("API Key 无效");
    expect(authErr?.message).not.toContain(fakeApiKey);

    // 403 error code: 1010 明确提示
    await expect(provider.generateVideo!({ model: "seedance-2.0-mini-t2v", prompt: "cf-1010" })).rejects.toThrow("1010");

    // 轮询终态失败抛出 MEDIA_TASK_FAILED
    let failErr: (Error & { code?: string }) | undefined;
    try { await provider.generateVideo!({ model: "seedance-2.0-mini-t2v", prompt: "fail-poll" }); }
    catch (e) { failErr = e as Error & { code?: string }; }
    expect(failErr?.code).toBe("MEDIA_TASK_FAILED");
    expect(failErr?.message).toContain("内容安全未通过");
  });
});

describe("ZZAI 复审 7 项缺陷专项回归", () => {
  test("(1) 轮询 30 分钟超时保留 taskId、不标 MEDIA_TASK_FAILED、提示仍在运行且可 resumeTask 取回", async () => {
    const savedTasks: Record<string, unknown>[] = [];
    let submitCount = 0;
    let pollCount = 0;
    // 仅缩放测试副本的轮询超时/间隔常量以在毫秒内触达真实的 30 分钟超时分支，不改变任何逻辑
    const fastPollSource = zzaiSource
      .replace("30 * 60_000", "40")
      .replace("let delay = 3_000;", "let delay = 25;");

    const { mockFetch } = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/v1/videos" && req.method === "POST") {
        submitCount++;
        return jsonRes({ id: "task_timeout_1", status: "queued" });
      }
      if (req.url === "https://api.seedance.nz/v1/videos/task_timeout_1") {
        pollCount++;
        if (pollCount <= 3) return jsonRes({ id: "task_timeout_1", status: "in_progress" });
        return jsonRes({ id: "task_timeout_1", status: "completed", metadata: { url: "https://cdn.zzai.test/after-resume.mp4" } });
      }
      return jsonRes({ error: { message: `unexpected ${req.method} ${req.url}` } }, 404);
    });

    const provider = await loadMediaProviderSource(
      fastPollSource,
      { apiKey: fakeApiKey },
      undefined,
      mockFetch,
      undefined,
      async data => { savedTasks.push(data); },
    );

    let timeoutErr: (Error & { code?: string; taskId?: string }) | undefined;
    try {
      await provider.generateVideo!({ model: "seedance-2.0-mini-t2v", prompt: "long video" });
    } catch (e) {
      timeoutErr = e as Error & { code?: string; taskId?: string };
    }
    expect(timeoutErr).toBeDefined();
    expect(timeoutErr?.code).not.toBe("MEDIA_TASK_FAILED");
    expect(timeoutErr?.message).toContain("task_timeout_1");
    expect(timeoutErr?.message).toMatch(/仍在运行|继续查询|恢复/);
    expect(savedTasks).toEqual([{ kind: "zzai", endpointKind: "video", mediaType: "video", taskId: "task_timeout_1" }]);
    expect(submitCount).toBe(1);

    // 恢复同一个任务：绝不重新提交 POST，直接取回成片
    const resumed = await provider.resumeTask!(savedTasks[0] as ProviderTaskData);
    expect(resumed).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/after-resume.mp4" }]);
    expect(submitCount).toBe(1);
  });

  test("(2) 错误响应中的 X-Task-Id 响应头不被丢弃：持久化并查询已受理任务，出错时仍保留 taskId", async () => {
    const savedA: Record<string, unknown>[] = [];
    let submitA = 0;
    const mockA = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/v2/video_generation" && req.method === "POST") {
        submitA++;
        return jsonRes({ type: "error", error: { message: "gateway timeout" } }, 502, { "X-Task-Id": "task_header_502" });
      }
      if (req.url === "https://api.seedance.nz/v2/query/video_generation/task_header_502") {
        return jsonRes({ task: { status: "succeeded", content: { url: "https://cdn.zzai.test/recovered-502.mp4" } } });
      }
      return jsonRes({ error: { message: `unexpected ${req.url}` } }, 404);
    });
    const providerA = await loadMediaProviderSource(
      zzaiSource,
      { apiKey: fakeApiKey },
      undefined,
      mockA.mockFetch,
      undefined,
      async data => { savedA.push(data); },
    );
    const outA = await providerA.generateVideo!({ model: "MiniMax-H3", prompt: "test 502 header", duration: 5, resolution: "768P" });
    expect(outA).toEqual([{ mediaType: "video", type: "url", url: "https://cdn.zzai.test/recovered-502.mp4" }]);
    expect(submitA).toBe(1);
    expect(savedA).toEqual([{ kind: "zzai", endpointKind: "minimaxV2", mediaType: "video", taskId: "task_header_502" }]);

    // 若后续查询返回 404，依然已保存 taskId 且错误保留 X-Task-Id，不标 MEDIA_TASK_FAILED
    const savedB: Record<string, unknown>[] = [];
    const mockB = createMockFetch(req => {
      if (req.url === "https://api.seedance.nz/v1/videos" && req.method === "POST") {
        return jsonRes({ error: { message: "upstream timeout" } }, 408, { "X-Task-Id": "task_header_408" });
      }
      return jsonRes({ error: { message: "not ready yet" } }, 404, { "X-Task-Id": "task_header_408" });
    });
    const providerB = await loadMediaProviderSource(
      zzaiSource,
      { apiKey: fakeApiKey },
      undefined,
      mockB.mockFetch,
      undefined,
      async data => { savedB.push(data); },
    );
    let errB: (Error & { code?: string; taskId?: string }) | undefined;
    try {
      await providerB.generateVideo!({ model: "seedance-2.0-mini-t2v", prompt: "test 408" });
    } catch (e) {
      errB = e as Error & { code?: string; taskId?: string };
    }
    expect(savedB).toEqual([{ kind: "zzai", endpointKind: "video", mediaType: "video", taskId: "task_header_408" }]);
    expect(errB?.code).not.toBe("MEDIA_TASK_FAILED");
    expect(errB?.message).toContain("task_header_408");
  });

  test("(3) Kling 4 具备文档规定的 duration/resolution，且 i2v/omni 发送 image_urls（omni 另发 video_urls，i2v 不发 ratio）", async () => {
    const meta = validateMediaProviderSource(zzaiSource);
    const byId = new Map(meta.models.map(m => [m.id, m]));
    for (const id of ["kling-v4-t2v", "kling-v4-i2v", "kling-v4-omni"]) {
      const m = byId.get(id)!;
      expect(m).toBeDefined();
      expect(m.durationResolutionMap?.[0]?.duration).toEqual(Array.from({ length: 28 }, (_, i) => i + 3));
      expect(m.durationResolutionMap?.[0]?.resolution).toEqual(["720p", "1080p"]);
    }
    const flash = byId.get("kling-v4-flash")!;
    expect(flash.durationResolutionMap?.[0]?.duration).toEqual(Array.from({ length: 18 }, (_, i) => i + 3));
    expect(flash.durationResolutionMap?.[0]?.resolution).toEqual(["720p"]);
    expect(byId.get("kling-v4-t2v")?.mode).toEqual(["text"]);

    const posted: Record<string, Record<string, unknown>> = {};
    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        const body = JSON.parse(req.body!) as Record<string, unknown>;
        posted[String(body.model)] = body;
        return jsonRes({ id: `task_${body.model}`, status: "queued" });
      }
      const id = req.url.split("/").pop()!;
      return jsonRes({ code: "success", data: { task_id: id, status: "SUCCESS", result_url: `https://cdn.zzai.test/${id}.mp4` } });
    });
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    await provider.generateVideo!({
      model: "kling-v4-i2v",
      prompt: "cat smiles",
      firstFrame: { type: "url", url: "https://cdn.example.com/start.png" },
      lastFrame: { type: "url", url: "https://cdn.example.com/end.png" },
      duration: 6,
      resolution: "1080p",
      ratio: "16:9",
    });
    expect(posted["kling-v4-i2v"]?.image_urls).toEqual(["https://cdn.example.com/start.png", "https://cdn.example.com/end.png"]);
    expect(posted["kling-v4-i2v"]?.images).toBeUndefined();
    expect((posted["kling-v4-i2v"]?.metadata as Record<string, unknown> | undefined)?.ratio).toBeUndefined();
    expect(posted["kling-v4-i2v"]?.seconds).toBe("6");

    await provider.generateVideo!({
      model: "kling-v4-omni",
      prompt: "combine",
      images: [{ type: "url", url: "https://cdn.example.com/ref.png" }],
      videos: [{ type: "url", url: "https://cdn.example.com/clip.mp4" }],
      duration: 8,
      resolution: "720p",
      ratio: "9:16",
    });
    expect(posted["kling-v4-omni"]?.image_urls).toEqual(["https://cdn.example.com/ref.png"]);
    expect(posted["kling-v4-omni"]?.video_urls).toEqual(["https://cdn.example.com/clip.mp4"]);
    expect(posted["kling-v4-omni"]?.images).toBeUndefined();
    expect((posted["kling-v4-omni"]?.metadata as Record<string, unknown> | undefined)?.video_url).toBeUndefined();
  });

  test("(4) 不生成视频的模型 kling-elements-advanced 已从视频模型列表移除", () => {
    const meta = validateMediaProviderSource(zzaiSource);
    const ids = new Set(meta.models.map(m => m.id));
    expect(ids.has("kling-elements-advanced")).toBe(false);
  });

  test("(5) minimax-h3-comfyui-max-10020 等不支持视频输入的模型移除 videoReference 并拒绝视频输入", async () => {
    const meta = validateMediaProviderSource(zzaiSource);
    const byId = new Map(meta.models.map(m => [m.id, m]));
    for (const id of [
      "minimax-h3-comfyui-max",
      "minimax-h3-comfyui-max-10020",
      "minimax-h3-comfyui-max-10021",
      "minimax-h3-comfyui-max-10020-token",
      "minimax-h3-comfyui-ref-768p",
      "minimax-h3-comfyui-turbo-1mp",
      "minimax-h3-comfyui-wuxia-1440p",
      "minimax-h3-turbo/se-tudou-drama",
    ]) {
      const m = byId.get(id)!;
      expect(m).toBeDefined();
      const hasVideoRef = (m.mode ?? []).some(item => Array.isArray(item) && item.some(x => x.startsWith("videoReference:")));
      expect(hasVideoRef).toBe(false);
    }

    const { mockFetch } = createMockFetch(() => jsonRes({ id: "should-not-call" }));
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await expect(provider.generateVideo!({
      model: "minimax-h3-comfyui-max-10020",
      prompt: "test",
      videos: [{ type: "url", url: "https://cdn.example.com/v.mp4" }],
    })).rejects.toThrow(/不支持.*视频/);
  });

  test("(6) heygen-avatar-6 与 turbo 不声明 duration 且不发送 seconds 和 ratio", async () => {
    const meta = validateMediaProviderSource(zzaiSource);
    const byId = new Map(meta.models.map(m => [m.id, m]));
    for (const id of ["heygen-avatar-6", "heygen-avatar-6-turbo"]) {
      const m = byId.get(id)!;
      expect(m.durationResolutionMap).toEqual([{ duration: [], resolution: ["1080p", "2k"] }]);
    }

    let capturedBody: Record<string, unknown> | undefined;
    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        capturedBody = JSON.parse(req.body!) as Record<string, unknown>;
        return jsonRes({ id: "task_hg_1", status: "queued" });
      }
      return jsonRes({ code: "success", data: { task_id: "task_hg_1", status: "SUCCESS", result_url: "https://cdn.zzai.test/hg.mp4" } });
    });
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await provider.generateVideo!({
      model: "heygen-avatar-6",
      prompt: "speaks warmly",
      images: [{ type: "url", url: "https://cdn.example.com/presenter.jpg" }],
      audios: [{ type: "url", url: "https://cdn.example.com/voice.mp3" }],
      duration: 5,
      ratio: "16:9",
      resolution: "2k",
    });
    expect(capturedBody?.seconds).toBeUndefined();
    expect((capturedBody?.metadata as Record<string, unknown> | undefined)?.ratio).toBeUndefined();
    expect((capturedBody?.metadata as Record<string, unknown> | undefined)?.resolution).toBe("2k");
  });

  test("(7) 直接对 zzai.ts 运行严格 TypeScript 类型检查无报错", () => {
    const providersDir = resolve(import.meta.dirname, "../../../packages/providers");
    const proc = Bun.spawnSync(
      ["bun", "x", "tsc", "--ignoreConfig", "--noEmit", "--strict", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--lib", "es2022,dom", "--skipLibCheck", "src/media/zzai.ts", "types.d.ts"],
      { cwd: providersDir, stdout: "pipe", stderr: "pipe" },
    );
    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`.trim();
    expect(output).toBe("");
    expect(proc.exitCode).toBe(0);
  });

  test("(8) hailuo-h3-max-i2v 传入 ratio 9:16 时不发送 metadata.ratio", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        capturedBody = JSON.parse(req.body!) as Record<string, unknown>;
        return jsonRes({ id: "task_hailuo_i2v", status: "queued" });
      }
      return jsonRes({ code: "success", data: { task_id: "task_hailuo_i2v", status: "SUCCESS", result_url: "https://cdn.zzai.test/hailuo.mp4" } });
    });
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    await provider.generateVideo!({
      model: "hailuo-h3-max-i2v",
      prompt: "camera pans slowly",
      firstFrame: { type: "url", url: "https://cdn.example.com/start.png" },
      duration: 5,
      resolution: "768P",
      ratio: "9:16",
    });
    expect(capturedBody?.model).toBe("hailuo-h3-max-i2v");
    expect(capturedBody?.seconds).toBe("5");
    expect(capturedBody?.images).toEqual(["https://cdn.example.com/start.png"]);
    expect((capturedBody?.metadata as Record<string, unknown> | undefined)?.resolution).toBe("768P");
    expect((capturedBody?.metadata as Record<string, unknown> | undefined)?.ratio).toBeUndefined();
  });

  test("(9) comfyui-wan-animate-motion 与 comfyui-h3-character-swap 声明并发送 metadata.frame_load_cap", async () => {
    const meta = validateMediaProviderSource(zzaiSource);
    const byId = new Map(meta.models.map(m => [m.id, m]));

    const motionRule = byId.get("comfyui-wan-animate-motion")?.rules?.find(r => r.field === "frame_load_cap");
    expect(motionRule?.value).toBe(120);
    expect(motionRule?.props).toMatchObject({ min: 24, max: 1080 });

    const swapRule = byId.get("comfyui-h3-character-swap")?.rules?.find(r => r.field === "frame_load_cap");
    expect(swapRule?.value).toBe(120);
    expect(swapRule?.props).toMatchObject({ min: 24, max: 720 });

    const posted: Record<string, Record<string, unknown>[]> = {};
    const { mockFetch } = createMockFetch(req => {
      if (req.method === "POST") {
        const body = JSON.parse(req.body!) as Record<string, unknown>;
        const key = String(body.model);
        (posted[key] ??= []).push(body);
        return jsonRes({ id: `task_${key}_${posted[key].length}`, status: "queued" });
      }
      const id = req.url.split("/").pop()!;
      return jsonRes({ code: "success", data: { task_id: id, status: "SUCCESS", result_url: `https://cdn.zzai.test/${id}.mp4` } });
    });
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);

    const baseReq = {
      images: [{ type: "url" as const, url: "https://cdn.example.com/actor.png" }],
      videos: [{ type: "url" as const, url: "https://cdn.example.com/portrait.mp4" }],
    };

    // 默认 120 与显式指定值
    await provider.generateVideo!({ ...baseReq, model: "comfyui-wan-animate-motion" });
    await provider.generateVideo!({ ...baseReq, model: "comfyui-wan-animate-motion", other: { frame_load_cap: 240 } });
    await provider.generateVideo!({
      ...baseReq,
      model: "comfyui-wan-animate-motion",
      other: { frame_load_cap: 960, extraInput: "{\"metadata\":{\"reference_resolution\":480}}" },
    });
    await provider.generateVideo!({ ...baseReq, model: "comfyui-h3-character-swap" });
    await provider.generateVideo!({ ...baseReq, model: "comfyui-h3-character-swap", other: { frame_load_cap: 360 } });

    expect((posted["comfyui-wan-animate-motion"]?.[0]?.metadata as Record<string, unknown>)?.frame_load_cap).toBe(120);
    expect((posted["comfyui-wan-animate-motion"]?.[1]?.metadata as Record<string, unknown>)?.frame_load_cap).toBe(240);
    expect((posted["comfyui-wan-animate-motion"]?.[2]?.metadata as Record<string, unknown>)?.frame_load_cap).toBe(960);
    expect((posted["comfyui-h3-character-swap"]?.[0]?.metadata as Record<string, unknown>)?.frame_load_cap).toBe(120);
    expect((posted["comfyui-h3-character-swap"]?.[1]?.metadata as Record<string, unknown>)?.frame_load_cap).toBe(360);

    // 越界拦截
    await expect(provider.generateVideo!({ ...baseReq, model: "comfyui-h3-character-swap", other: { frame_load_cap: 721 } }))
      .rejects.toThrow(/24–720/);
    await expect(provider.generateVideo!({ ...baseReq, model: "comfyui-wan-animate-motion", other: { frame_load_cap: 800 } }))
      .rejects.toThrow(/24–720/);
    await expect(provider.generateVideo!({ ...baseReq, model: "comfyui-wan-animate-motion", other: { frame_load_cap: 12 } }))
      .rejects.toThrow(/24–720/);
  });
});

describe("ZZAI 引用编号与 Muse Video", () => {
  type VideoInput = Parameters<NonNullable<Awaited<ReturnType<typeof loadMediaProviderSource>>["generateVideo"]>>[0];
  const link = (name: string) => ({ type: "url" as const, url: `https://cdn.example.com/${name}` });

  /** 提交一次并返回请求体；referenceOrder 由宿主附加，不在公共请求类型里。 */
  async function submit(request: VideoInput & { referenceOrder?: unknown }) {
    const { mockFetch, calls } = createMockFetch(req => req.url.endsWith("/v1/files/upload")
      ? jsonRes({ url: "https://cdn.zzai.test/upload.png" })
      : req.method === "POST"
        ? jsonRes({ id: "task_ref", status: "queued" })
        : jsonRes({ status: "completed", metadata: { url: "https://cdn.zzai.test/out.mp4" }, data: { status: "SUCCESS", result_url: "https://cdn.zzai.test/out.mp4" } }));
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    await provider.generateVideo!(request);
    const posts = calls.filter(call => call.method === "POST" && !call.url.endsWith("/v1/files/upload"));
    expect(posts.length).toBe(1);
    return JSON.parse(posts[0].body!) as Record<string, unknown> & { metadata?: Record<string, unknown> };
  }

  // 画布连接顺序：视频、图片 1、音频、文字、图片 2
  const mixed = {
    prompt: "{{ref 1}}|{{ref 2}}|{{ref 3}}|{{ref 4}}|{{ref 5}}",
    images: [link("a.png"), link("b.png")], videos: [link("v.mp4")], audios: [link("s.wav")],
    referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 0 }, { type: "audio", index: 0 }, { type: "text" }, { type: "image", index: 1 }],
  };

  test("Muse Video 2 交错连接时编号与素材字段一致，没有顺序时按图片、视频、音频计数", async () => {
    const mode = ["imageReference:20", "videoReference:1", "audioReference:1"];
    const body = await submit({ ...mixed, model: "zhenzhen-video-muse2", mode } as VideoInput);
    expect(body.prompt).toBe("@Video1|@Image1|@Audio1|参考 4|@Image2");
    expect(body.images).toEqual([mixed.images[0].url, mixed.images[1].url]);
    expect(body.metadata).toEqual({ video_url: [mixed.videos[0].url], audio_urls: [mixed.audios[0].url] });
    expect(body.generation_type).toBe("reference");
    const unordered = await submit({ ...mixed, model: "zhenzhen-video-muse2", mode, prompt: "{{ref 2}}|{{ref 3}}|{{ref 4}}", referenceOrder: undefined } as VideoInput);
    expect(unordered.prompt).toBe("@Image2|@Video1|@Audio1");
  });

  test("Muse Video 2 视频用途：自动、参考、续拍与单图首帧", async () => {
    const base = { model: "zhenzhen-video-muse2", prompt: "继续", duration: 5 };
    const video = { ...base, videos: [link("v.mp4")] };
    expect((await submit(video as VideoInput)).generation_type).toBe("extend");
    expect((await submit({ ...video, other: { generationType: "reference" } } as VideoInput)).generation_type).toBe("reference");
    expect((await submit({ ...video, other: { generationType: "extend" } } as VideoInput)).generation_type).toBe("extend");
    expect((await submit({ ...base, firstFrame: link("a.png"), mode: "singleImage" } as VideoInput)).generation_type).toBeUndefined();
    await expect(submit({ ...video, images: [link("a.png")], other: { generationType: "extend" } } as VideoInput)).rejects.toThrow(/续拍只能连接 1 段视频/);
  });

  test("Muse 参考图原始大小合计超过 11 MiB 时不上传也不提交", async () => {
    const { mockFetch, calls } = createMockFetch(() => jsonRes({}, 500));
    const provider = await loadMediaProviderSource(zzaiSource, { apiKey: fakeApiKey }, undefined, mockFetch);
    const half = { type: "binary" as const, data: new Uint8Array(6 * 1024 * 1024), mimeType: "image/png" };
    for (const model of ["zhenzhen-video-muse2", "zhenzhen-video-muse"]) {
      await expect(provider.generateVideo!({ model, prompt: "x", images: [half, half] })).rejects.toThrow(/11 MiB/);
    }
    expect(calls.length).toBe(0);
  });

  test("Muse Video 2 只有纯文字可以超过 30 秒，单图首帧也不行", async () => {
    const base = { model: "zhenzhen-video-muse2", prompt: "海浪", duration: 45 };
    expect((await submit(base as VideoInput)).duration).toBe(45);
    await expect(submit({ ...base, videos: [link("v.mp4")] } as VideoInput)).rejects.toThrow(/4–30 秒/);
    await expect(submit({ ...base, firstFrame: link("a.png"), mode: "singleImage" } as VideoInput)).rejects.toThrow(/4–30 秒/);
  });

  test("只接收部分素材类型的模型也把视频、音频引用写成对应类型", async () => {
    const visual = { ...mixed, audios: undefined, prompt: "{{ref 1}}|{{ref 2}}|{{ref 3}}", referenceOrder: [mixed.referenceOrder[0], mixed.referenceOrder[1], mixed.referenceOrder[4]] };
    for (const model of ["kling-v4-omni", "kling-v4-flash", "comfyui-h3-continue", "comfyui-h3-person-swap"]) {
      expect((await submit({ ...visual, model } as VideoInput)).prompt).toBe("Video 1|Image 1|Image 2");
    }
    const sound = { images: mixed.images, audios: mixed.audios, prompt: "{{ref 1}}|{{ref 2}}|{{ref 3}}", referenceOrder: [mixed.referenceOrder[2], mixed.referenceOrder[1], mixed.referenceOrder[4]] };
    for (const model of ["comfyui-h3-audio", "comfyui-h3-selflift-scene"]) {
      expect((await submit({ ...sound, model } as VideoInput)).prompt).toBe("Audio 1|Image 1|Image 2");
    }
    const avatar = { images: [mixed.images[0]], audios: mixed.audios, prompt: "{{ref 1}}|{{ref 2}}", referenceOrder: [mixed.referenceOrder[2], mixed.referenceOrder[1]] };
    for (const model of ["comfyui-h3-selflift-avatar", "heygen-avatar-6"]) {
      expect((await submit({ ...avatar, model } as VideoInput)).prompt).toBe("Audio 1|Image 1");
    }
  });

  test("引用标记后紧跟数字时留出空格，不会连成别的编号", async () => {
    const prompt = "{{ref 2}}2个人";
    expect((await submit({ ...mixed, prompt, model: "zhenzhen-video-muse2", mode: ["imageReference:20", "videoReference:1", "audioReference:1"] } as VideoInput)).prompt).toBe("@Image1 2个人");
    const visual = { ...mixed, audios: undefined, prompt, referenceOrder: mixed.referenceOrder.slice(0, 2) };
    expect((await submit({ ...visual, model: "kling-v4-omni" } as VideoInput)).prompt).toBe("Image 1 2个人");
  });

  test("magi-2-per-task 与 pixverse-v7 使用文档规定的引用写法", async () => {
    expect((await submit({ ...mixed, model: "magi-2-per-task" } as VideoInput)).prompt).toBe("@Video1|@Image1|@Audio1|参考 4|@Image2");
    expect((await submit({ ...mixed, model: "pixverse-v7", prompt: "{{ref 2}}走向{{ref 1}} 停下" } as VideoInput)).prompt).toBe("@image1 走向@video1 停下");
  });
});
