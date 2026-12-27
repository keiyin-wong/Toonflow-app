import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 在导入任何 server 模块前锁定隔离临时数据目录，绝不触碰用户 data/ 或项目 build/。
const testDataDir = join(tmpdir(), `tf-beatapi-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
mkdirSync(testDataDir, { recursive: true });
process.env.TOONFLOW_DATA_DIR = testDataDir;

const providersDir = resolve(import.meta.dirname, "../../../packages/providers");
const source = readFileSync(join(providersDir, "src/media/beatapi.ts"), "utf8");
const [{ default: conf }, { validateMediaProviderSource, loadMediaProviderSource, listMediaProviders }, { generateMedia }, { createApp }] = await Promise.all([
  import("../src/utils/conf"),
  import("../src/utils/media/provider"),
  import("../src/utils/media/generation"),
  import("../src/app"),
]);

const apiKey = "sk-beatapi-mock-secret-12345";
const taskId = "task_7Qm2Xc9LpR4vT8sKa1Nf6YbH3eWdJ0uZ";
const resultUrl = `https://media.beatapi.io/outputs/${taskId}/0.mp4`;

type MockCall = { url: string; path: string; method: string; headers: Record<string, string>; body: string; size: number; redirect?: string };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
const task = (status: string, extra: Record<string, unknown> = {}) => ({ data: { id: taskId, status, output: null, error_code: null, error_message: null, poll_after_seconds: 1, ...extra } });
const succeeded = () => json(task("succeeded", { output: { media: [{ type: "video", url: resultUrl, mime_type: "video/mp4" }], url: resultUrl } }));
const refused = (status: number, code: string, message: string) => json({ error: { code, message, retryable: status >= 500, request_id: "req_1" } }, status);

/** 默认按文档应答：上传返回 https 链接，提交返回 201，首次查询即完成。 */
async function setup(handlers: Record<string, (call: MockCall, count: number) => Response | Promise<Response>> = {}, config: Record<string, unknown> = {}) {
  const calls: MockCall[] = [];
  const saved: unknown[] = [];
  const mockFetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
    const blob = init?.body instanceof Blob ? init.body : undefined;
    const call = {
      url, path: new URL(url).pathname, method: init?.method ?? "GET", headers, redirect: init?.redirect,
      body: blob ? await blob.text() : String(init?.body ?? ""), size: blob?.size ?? 0,
    };
    calls.push(call);
    const kind = call.path === "/v1/files" ? "upload" : call.path === "/v1/videos/tasks" ? "submit" : "poll";
    const count = calls.filter(item => item.path === call.path).length;
    if (handlers[kind]) return handlers[kind](call, count);
    if (kind === "upload") return json({ data: { url: `https://files.beatapi.io/u/${count}.bin` } }, 201);
    return kind === "submit" ? json(task("queued"), 201) : succeeded();
  }, { preconnect: fetch.preconnect }) as typeof fetch;
  const provider = await loadMediaProviderSource(source, { apiKey, ...config }, undefined, mockFetch, undefined, async data => { saved.push(data); });
  const of = (path: string) => calls.filter(item => item.path === path);
  return { provider, calls, saved, uploads: () => of("/v1/files"), submits: () => of("/v1/videos/tasks"), body: () => JSON.parse(of("/v1/videos/tasks")[0]!.body) };
}

const media = (mimeType: string, text = mimeType) => ({ type: "base64" as const, data: Buffer.from(text).toString("base64"), mimeType });
const request = (extra: Record<string, unknown> = {}) => ({ model: "muse-video-2", prompt: "一辆红色电车驶上坡道", duration: 4, ratio: "16:9", resolution: "720p", ...extra }) as VideoRequest;

/** 只含 moov/mvhd 的最小 MP4，前面带一个 ftyp。 */
function mp4(seconds: number) {
  const bytes = Buffer.alloc(16 + 8 + 8 + 100);
  bytes.writeUInt32BE(16, 0); bytes.write("ftypisom", 4, "latin1");
  bytes.writeUInt32BE(116, 16); bytes.write("moov", 20, "latin1");
  bytes.writeUInt32BE(108, 24); bytes.write("mvhd", 28, "latin1");
  bytes.writeUInt32BE(1000, 32 + 12); bytes.writeUInt32BE(seconds * 1000, 32 + 16);
  return { type: "base64" as const, data: bytes.toString("base64"), mimeType: "video/mp4" };
}

afterAll(() => {
  try { rmSync(testDataDir, { recursive: true, force: true }); } catch {}
});

describe("BeatAPI 供应商源码", () => {
  test("通过 AST 校验，只提供 Muse Video 2 的文字与参考模式", () => {
    const meta = validateMediaProviderSource(source);
    expect(meta.id).toBe("beatapi");
    expect(meta.terminal).toBe(false);
    expect(meta.models.map(model => model.id)).toEqual(["muse-video-2"]);
    expect(meta.models[0]!.mode).toEqual(["text", ["imageReference:20", "videoReference:5", "audioReference:5"]]);
  });

  test("beatapi.ts 通过 strict TypeScript 检查", () => {
    const result = Bun.spawnSync([process.execPath, "x", "tsc", "--ignoreConfig", "--noEmit", "--strict", "--target", "es2022", "--module", "esnext",
      "--moduleResolution", "bundler", "--lib", "es2022,dom", "--skipLibCheck", "src/media/beatapi.ts", "types.d.ts"], { cwd: providersDir });
    expect(result.stdout.toString() + result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  }, 60_000);
});

describe("BeatAPI 提交", () => {
  test("纯文字：字段与文档一致，密钥只发往设置的地址，返回结果链接", async () => {
    const { provider, calls, saved, uploads, submits, body } = await setup({}, { baseUrl: "https://gateway.example/v1/" });
    const assets = await provider.generateVideo!(request({ generateAudio: false }));
    expect(assets).toEqual([{ type: "url", mediaType: "video", url: resultUrl, mimeType: "video/mp4" }]);
    expect(body()).toEqual({ model: "muse-video-2", prompt: "一辆红色电车驶上坡道", duration: 4, aspect_ratio: "16:9", resolution: "720p", generate_audio: false });
    expect(uploads()).toHaveLength(0);
    expect(submits()[0]!.headers["idempotency-key"]!.length).toBeGreaterThan(10);
    expect(calls.map(call => call.url)).toEqual(["https://gateway.example/v1/videos/tasks", `https://gateway.example/v1/tasks/${taskId}`]);
    expect(calls.every(call => call.headers.authorization === `Bearer ${apiKey}` && call.redirect === "manual")).toBe(true);
    expect(saved).toEqual([{ kind: "beatapi", taskId }]);
  });

  test("首帧、尾帧：BeatAPI 不支持，说明原因且不发任何请求", async () => {
    for (const extra of [{ firstFrame: media("image/png") }, { lastFrame: media("image/png") }]) {
      const { provider, calls } = await setup();
      await expect(provider.generateVideo!(request(extra))).rejects.toThrow("不支持首帧或尾帧");
      expect(calls).toHaveLength(0);
    }
  });

  test("混合本地素材：先全部上传再提交，@Image/@Video/@Audio 各自编号，https 链接原样使用", async () => {
    const { provider, calls, uploads, body } = await setup();
    await provider.generateVideo!(request({
      prompt: "{{ref 1}}的动作，{{ref 2}}在{{ref 5}}旁，{{ref 3}}配音，见{{ref 4}}，{{ref 2}}2个人",
      images: [media("image/png"), { type: "url", url: "https://cdn.example/b.jpg" }],
      videos: [mp4(120)], audios: [media("audio/mpeg")],
      referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 0 }, { type: "audio", index: 0 }, { type: "text" }, { type: "image", index: 1 }],
    }));
    expect(uploads().map(call => call.headers["content-type"])).toEqual(["image/png", "video/mp4", "audio/mpeg"]);
    expect(uploads()[0]!.body).toBe("image/png");
    expect(calls.map(call => call.path).slice(0, 4)).toEqual(["/v1/files", "/v1/files", "/v1/files", "/v1/videos/tasks"]);
    expect(body()).toMatchObject({
      prompt: "@Video1的动作，@Image1在@Image2旁，@Audio1配音，见参考 4，@Image1 2个人",
      reference_images: ["https://files.beatapi.io/u/1.bin", "https://cdn.example/b.jpg"],
      reference_videos: ["https://files.beatapi.io/u/2.bin"],
      reference_audios: ["https://files.beatapi.io/u/3.bin"],
    });
    expect(calls.some(call => call.url.startsWith("https://cdn.example"))).toBe(false);
  });

  test("宿主没有传 referenceOrder 时按图片、视频、音频顺序计数", async () => {
    const { provider, body } = await setup();
    await provider.generateVideo!(request({ prompt: "{{ref 1}} {{ref 2}} {{ref 3}}", images: [media("image/webp")], videos: [mp4(5)], audios: [media("audio/wav")] }));
    expect(body().prompt).toBe("@Image1 @Video1 @Audio1");
  });

  test("一个素材上传失败：不再上传，也不提交", async () => {
    const { provider, uploads, submits } = await setup({
      upload: (_call, count) => count === 2 ? refused(503, "result_transfer_failed", "The file could not be stored on our side.") : json({ data: { url: "https://files.beatapi.io/u/1.png" } }, 201),
    });
    const images = [media("image/png"), media("image/png", "b"), media("image/png", "c")];
    await expect(provider.generateVideo!(request({ images }))).rejects.toThrow("第 2 个参考图片上传失败，任务没有提交");
    expect(uploads()).toHaveLength(2);
    expect(submits()).toHaveLength(0);
  });

  test("超出文档限制的请求在本地拒绝，不发任何请求", async () => {
    const image = media("image/png");
    const cases: [Record<string, unknown>, string][] = [
      [{ duration: 3 }, "4–30 秒"], [{ duration: 4.5 }, "4–30 秒"], [{ resolution: "1080p" }, "只支持 720p"], [{ ratio: "2:3" }, "不支持比例"],
      [{ prompt: "电".repeat(5001) }, "5000"], [{ prompt: "{{ref 1}}" }, "没有对应素材"],
      [{ images: Array(21).fill(image) }, "最多 20 个"], [{ videos: Array(6).fill(mp4(4)) }, "最多 5 个"],
      [{ images: Array(18).fill(image), audios: Array(3).fill(media("audio/wav")) }, "合计最多 20 个"],
      [{ images: [image], videos: [mp4(130)] }, "超过 120 秒"], [{ images: [media("image/gif")] }, "PNG、JPG、WebP"], [{ audios: [media("audio/flac")] }, "MP3、WAV、M4A"],
      [{ images: [{ type: "binary", data: new Uint8Array(50 * 1024 * 1024 + 1), mimeType: "image/png" }] }, "不能超过 50 MB"],
      [{ images: [{ type: "url", url: "http://example.com/a.png" }] }, "公网 https"],
    ];
    for (const [extra, message] of cases) {
      const { provider, calls } = await setup();
      await expect(provider.generateVideo!(request(extra))).rejects.toThrow(message);
      expect(calls).toHaveLength(0);
    }
  });

  test("提交时断线、5xx 或回答不完整：只提交一次，并提醒先核对", async () => {
    for (const submit of [
      () => { throw new Error("socket closed"); },
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
      () => refused(503, "processing_unavailable", "The model is unavailable."),
      () => new Response("not json", { status: 201 }),
    ]) {
      const { provider, submits, saved } = await setup({ submit });
      const error = await provider.generateVideo!(request()).catch(cause => cause);
      expect(error.message).toContain("任务可能已受理");
      expect(error.code).toBeUndefined();
      expect(submits()).toHaveLength(1);
      expect(saved).toHaveLength(0);
    }
  });

  test("明确拒绝：给出中文原因和原文，不提示可能已受理，错误里没有密钥", async () => {
    const { provider, submits } = await setup({ submit: () => refused(402, "insufficient_credits", `Balance too low for ${apiKey}`) });
    const error = await provider.generateVideo!(request()).catch(cause => cause);
    expect(error.message).toContain("余额不足");
    expect(error.message).toContain("Balance too low");
    expect(error.message).not.toContain("可能已受理");
    expect(error.message).not.toContain(apiKey);
    expect(submits()).toHaveLength(1);
  });
});

describe("BeatAPI 查询与恢复", () => {
  test("查询时断线和 503 后继续查同一任务，不重新提交", async () => {
    const { provider, submits } = await setup({
      poll: (_call, count) => {
        if (count === 1) throw new Error("socket closed");
        if (count === 2) return refused(503, "service_unavailable", "Try again later.");
        return count === 3 ? json(task("processing")) : succeeded();
      },
    });
    expect(await provider.generateVideo!(request())).toHaveLength(1);
    expect(submits()).toHaveLength(1);
  }, 40_000);

  test("恢复任务只查询：不上传也不提交", async () => {
    const { provider, calls } = await setup();
    expect(await provider.resumeTask!({ kind: "beatapi", taskId })).toEqual([{ type: "url", mediaType: "video", url: resultUrl, mimeType: "video/mp4" }]);
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([`GET /v1/tasks/${taskId}`]);
  });

  test("任务失败：标记为最终失败，说明原因、扣费与任务 ID", async () => {
    const { provider } = await setup({
      poll: () => json(task("failed", { error_code: "content_policy_violation", error_message: "The prompt was refused.", usage: { credits_charged: 0 } })),
    });
    const error = await provider.generateVideo!(request()).catch(cause => cause);
    expect(error.code).toBe("MEDIA_TASK_FAILED");
    expect(error.message).toContain("没有通过内容审核");
    expect(error.message).toContain("The prompt was refused.");
    expect(error.message).toContain("扣费 $0");
    expect(error.message).toContain(taskId);
  });

  test("密钥在查询时失效：停止查询，任务保留可恢复", async () => {
    const { provider, calls } = await setup({ poll: () => refused(401, "invalid_api_key", "The key is disabled.") });
    const error = await provider.resumeTask!({ kind: "beatapi", taskId }).catch(cause => cause);
    expect(error.code).toBeUndefined();
    expect(error.message).toContain("请恢复任务继续查询");
    expect(calls).toHaveLength(1);
  });

  test("余额读取 /v1/usage 的 credit_balance", async () => {
    const { provider } = await setup({ poll: () => json({ data: { object: "usage", credit_balance: 21.6 } }) });
    expect(await provider.getBalance!()).toEqual({ balance: 21.6, unit: "USD" });
  });
});

describe("BeatAPI 接入 Toonflow", () => {
  test("启动时自动安装；画布混合引用经 generation.ts 指向正确的素材，越界引用不提交", async () => {
    // 只放 beatapi.ts，不安装会使用本机登录的供应商。
    const providersRoot = join(testDataDir, "providersSource");
    mkdirSync(join(providersRoot, "media"), { recursive: true });
    writeFileSync(join(providersRoot, "media/beatapi.ts"), source);
    await createApp({ webRoot: join(testDataDir, "emptyWeb"), dataDirectory: testDataDir, providersRoot });
    expect(existsSync(join(testDataDir, "providers/beatapi.ts"))).toBe(true);
    const provider = (await listMediaProviders()).find(item => item.id === "beatapi");
    expect([provider?.loadError, provider?.models.length]).toEqual(["", 1]);

    const workspace = join(testDataDir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const png = (tag: string) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), Buffer.from(`IHDR${tag}`.padEnd(20, "_"))]);
    const video = Buffer.from(mp4(5).data, "base64");
    writeFileSync(join(workspace, "a.png"), png("a"));
    writeFileSync(join(workspace, "b.png"), png("b"));
    writeFileSync(join(workspace, "v.mp4"), video);
    writeFileSync(join(workspace, "s.wav"), Buffer.from("RIFF\x24\0\0\0WAVEfmt ".padEnd(60, "\0"), "latin1"));
    conf.set("settings", { ...conf.get("settings", {}), mediaProviderConfigs: { beatapi: { apiKey } } });

    const realFetch = globalThis.fetch;
    const uploaded: string[] = [];
    const submitted: Record<string, any>[] = [];
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === "/v1/files") {
        uploaded.push(new Headers(init?.headers).get("content-type")!);
        return json({ data: { url: `https://files.beatapi.io/u/${uploaded.length}.bin` } }, 201);
      }
      if (path === "/v1/videos/tasks") {
        submitted.push(JSON.parse(String(init?.body)));
        return json(task("queued"), 201);
      }
      if (path.startsWith("/v1/tasks/")) return succeeded();
      if (String(input) === resultUrl) return new Response(new Uint8Array(video), { headers: { "Content-Type": "video/mp4" } });
      throw new Error(`Unexpected fetch: ${path}`);
    }, { preconnect: fetch.preconnect }) as typeof fetch;
    const base = { providerId: "beatapi", modelId: "muse-video-2", duration: 5, ratio: "16:9", resolution: "720p" };
    try {
      const files = await generateMedia(workspace, "video", {
        ...base, prompt: "{{ref 1}}的动作，{{ref 2}}在{{ref 4}}旁，{{ref 3}}配音",
        images: [{ path: "a.png", mimeType: "image/png" }, { path: "b.png", mimeType: "image/png" }],
        videos: [{ path: "v.mp4", mimeType: "video/mp4" }], audios: [{ path: "s.wav", mimeType: "audio/wav" }],
        referenceOrder: [{ type: "video", index: 0 }, { type: "image", index: 1 }, { type: "audio", index: 0 }, { type: "image", index: 0 }],
      });
      expect(files).toHaveLength(1);
      expect(uploaded).toEqual(["image/png", "image/png", "video/mp4", "audio/wav"]);
      expect(submitted).toHaveLength(1);
      expect(submitted[0]!.prompt).toBe("@Video1的动作，@Image2在@Image1旁，@Audio1配音");
      await expect(generateMedia(workspace, "video", {
        ...base, prompt: "{{ref 9}}", images: [{ path: "a.png", mimeType: "image/png" }], referenceOrder: [{ type: "image", index: 0 }],
      })).rejects.toThrow("{{ref 9}}");
      expect(submitted).toHaveLength(1);
    } finally { globalThis.fetch = realFetch; }
  }, 60_000);
});
