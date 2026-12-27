import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, WriteStream } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { NextFunction, Request, Response } from "express";

// 在导入 conf 之前锁定独立临时数据目录，绝不触碰用户 data/ 目录。
const dataDir = join(tmpdir(), `tf-share-media-${randomUUID()}`);
mkdirSync(join(dataDir, "shareMedia"), { recursive: true });
process.env.TOONFLOW_DATA_DIR = dataDir;
const hour = 60 * 60 * 1000;
const stored = (token: string, expiresAt: number, ext = "png") => `${token.repeat(48)}.${expiresAt}.${"0".repeat(64)}.${ext}`;
// 模拟上次运行留下的文件：已到期的、还有效的、中断的上传、不认识的文件。
const [leftExpired, leftValid, leftPart, leftOther] = [stored("a", Date.now() - 1000), stored("b", Date.now() + hour), `${randomUUID()}.part`, "notes.txt"];
for (const name of [leftExpired, leftValid, leftPart, leftOther]) writeFileSync(join(dataDir, "shareMedia", name), "x");

const [{ default: conf }, { errorFromCause }, { createMediaStore, mediaFreeReserve }, { sniffMedia }, { createPublicMediaLink }, { loadMediaProviderSource }, find, put, download] = await Promise.all([
  import("../src/utils/conf"),
  import("../src/lib/responseFormat"),
  import("../src/utils/share/mediaStore"),
  import("../src/utils/share/mediaType"),
  import("../src/utils/share/publicLink"),
  import("../src/utils/media/provider"),
  import("../src/routes/share/mediaLinks/find"),
  import("../src/routes/share/mediaLinks/put"),
  import("../src/routes/share/media/[name]"),
]);

const password = "共享密码-test-123";
const publicBase = "https://share.example.com";
const png = (size = 200, fill = 1) => {
  const bytes = Buffer.alloc(size, fill);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).copy(bytes);
  return bytes;
};
const mp4 = (size = 300) => {
  const bytes = Buffer.alloc(size, 2);
  Buffer.from("\0\0\0\x18ftypisom\0\0\x02\0isommp42", "latin1").copy(bytes);
  return bytes;
};
const mp3 = () => {
  const frame = Buffer.alloc(417);
  Buffer.from([0xff, 0xfb, 0x90, 0x00]).copy(frame);
  return Buffer.concat([frame, frame, frame]);
};

type Store = ReturnType<typeof createMediaStore>;
const servers: { close(): void }[] = [];
const roots: string[] = [];
const onError = (error: Error, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(error);
  const body = errorFromCause(error);
  if (body.code >= 500) console.error(error);
  res.status(body.code).json(body);
};
async function listen(app: ReturnType<typeof express>) {
  app.use(onError);
  const server = await new Promise<ReturnType<typeof app.listen>>(done => { const item = app.listen(0, "127.0.0.1", () => done(item)); });
  servers.push(server);
  return (server.address() as { port: number }).port;
}
/** 直接挂一个可注入时钟和限额的仓库；对同一目录再建一个就等于重启。 */
async function serveStore(options: Partial<Parameters<typeof createMediaStore>[0]> = {}) {
  const root = options.root ?? join(tmpdir(), `tf-share-store-${randomUUID()}`);
  if (!options.root) roots.push(root);
  const store: Store = createMediaStore({ ...options, root });
  const app = express();
  app.put("/put", async (req, res) => { res.json({ link: await store.receive(req, req.query.hash, req.query.kind) }); });
  app.get("/:name", async (req, res) => { await store.send(req, res, req.params.name); });
  const base = `http://127.0.0.1:${await listen(app)}`;
  const upload = async (body: Uint8Array, query = "") => {
    const response = await fetch(`${base}/put${query}`, { method: "PUT", body, headers: { "content-type": "application/octet-stream" } });
    return { status: response.status, body: await response.json() as { link: { name: string; expiresAt: number; mimeType: string }; message: string } };
  };
  return { root, store, base, upload };
}

let port = 0;
let api = "";
const auth = (key = password) => ({ "x-toonflow-share-key": encodeURIComponent(key), "content-type": "application/octet-stream" });
const realFetch = globalThis.fetch;
const errors = spyOn(console, "error");
const logs = () => errors.mock.calls.flat().map(item => item instanceof Error ? `${item.message}\n${item.stack}` : String(item)).join("\n");

beforeAll(async () => {
  const app = express();
  app.use("/api/share/mediaLinks/find", find.default);
  app.use("/api/share/mediaLinks/put", put.default);
  app.use("/api/share/media/:name", download.default);
  port = await listen(app);
  api = `http://127.0.0.1:${port}/api/share`;
});
beforeEach(() => {
  errors.mockClear();
  conf.set("settings", { share: { hostEnabled: true, hostPassword: password, server: publicBase, password, name: "" } });
});
afterEach(() => { globalThis.fetch = realFetch; });
afterAll(() => {
  servers.forEach(server => server.close());
  errors.mockRestore();
  for (const path of [...roots, dataDir]) rmSync(path, { recursive: true, force: true });
});

describe("共享服务器：上传与下载", () => {
  test("进程启动就清掉上次运行到期的文件和中断的上传，未到期的仍可下载", async () => {
    await Bun.sleep(50);
    const names = readdirSync(join(dataDir, "shareMedia"));
    expect(names).toContain(leftValid);
    expect(names).toContain(leftOther);
    expect(names).not.toContain(leftExpired);
    expect(names).not.toContain(leftPart);
    expect((await realFetch(`${api}/media/${"b".repeat(48)}.png`)).status).toBe(200);
    expect((await realFetch(`${api}/media/${"a".repeat(48)}.png`)).status).toBe(404);
  });

  test("密码正确才能上传；下载不需要密码，带正确类型和安全响应头", async () => {
    const send = (headers: Record<string, string>) => realFetch(`${api}/mediaLinks/put`, { method: "PUT", body: png(), headers });
    expect((await send({ "content-type": "application/octet-stream" })).status).toBe(401);
    expect((await send({ ...auth("wrong"), "x-forwarded-for": "198.51.100.1" })).status).toBe(401);
    expect((await realFetch(`${api}/mediaLinks/find?hash=x`)).status).toBe(401);
    const response = await send(auth());
    expect(response.status).toBe(200);
    const { data } = await response.json() as { data: { link: { name: string; expiresAt: number } } };
    expect(data.link.name).toMatch(/^[0-9a-f]{48}\.png$/);
    expect(Math.abs(data.link.expiresAt - Date.now() - 24 * hour)).toBeLessThan(10000);

    const url = `${api}/media/${data.link.name}`;
    const got = await realFetch(url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    expect(got.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await got.arrayBuffer()).equals(png())).toBe(true);

    const head = await realFetch(url, { method: "HEAD" });
    expect([head.status, head.headers.get("content-length"), head.headers.get("accept-ranges")]).toEqual([200, "200", "bytes"]);
    const range = await realFetch(url, { headers: { range: "bytes=0-7" } });
    expect([range.status, range.headers.get("content-range")]).toEqual([206, "bytes 0-7/200"]);
    expect(Buffer.from(await range.arrayBuffer()).equals(png().subarray(0, 8))).toBe(true);
    const bad = await realFetch(url, { headers: { range: "bytes=900-" } });
    expect([bad.status, bad.headers.get("content-type")?.split(";")[0]]).toEqual([416, "application/json"]);

    conf.set("settings.share.hostEnabled", false);
    expect((await realFetch(url)).status).toBe(404);
    expect((await send(auth())).status).toBe(403);
    expect(logs()).not.toContain(data.link.name.slice(0, 48));
  });

  test("同一地址连续输错密码后暂时拒绝，换正确密码也要等；不影响别的地址", async () => {
    const attempt = (key: string, from: string) => realFetch(`${api}/mediaLinks/find?hash=x`, { headers: { ...auth(key), "x-forwarded-for": `203.0.113.200, ${from}` } });
    for (let i = 0; i < 10; i += 1) expect((await attempt("guess", "198.51.100.7")).status).toBe(401);
    const blocked = await attempt(password, "198.51.100.7");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await attempt(password, "198.51.100.8")).status).toBe(200);
  });

  test("按内容拒绝网页、脚本、SVG 和伪装的文件，不留下任何文件", async () => {
    const { root, upload } = await serveStore();
    const cases: Record<string, Buffer> = {
      html: Buffer.from("<!doctype html><script>alert(1)</script>".padEnd(200)),
      svg: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>".padEnd(200)),
      js: Buffer.from("alert(document.cookie)".padEnd(200)),
      zip: Buffer.from("PK\x03\x04".padEnd(200)),
      id3Text: Buffer.from("ID3 is a tag format".padEnd(200)),
      utf16Text: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<script>alert(1)</script>".padEnd(200), "utf16le")]),
      heic: Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic".padEnd(200), "latin1"),
    };
    for (const [name, body] of Object.entries(cases)) {
      for (const kind of ["", "?kind=image", "?kind=audio"]) expect([name, (await upload(body, kind)).status]).toEqual([name, 415]);
    }
    expect((await upload(new Uint8Array())).status).toBe(400);
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  test("识别常见格式；kind 只在同一容器内区分音视频", async () => {
    const type = (bytes: Buffer, kind?: "image" | "video" | "audio") => sniffMedia(bytes, bytes.length, kind)?.mimeType;
    expect(type(png())).toBe("image/png");
    expect(type(mp4())).toBe("video/mp4");
    expect(type(mp4(), "audio")).toBe("audio/mp4");
    expect(type(mp3())).toBe("audio/mpeg");
    expect(type(Buffer.from("RIFF\0\0\0\0WAVEfmt ".padEnd(60), "latin1"))).toBe("audio/wav");
    expect(type(Buffer.from("\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x84webm".padEnd(60), "latin1"))).toBe("video/webm");
    expect(type(png(), "audio")).toBe("image/png");
  });

  test("单个文件和总量都有上限；没有长度的上传同样受限", async () => {
    const { root, store, base, upload } = await serveStore({ maxFileSize: 1000, maxTotalSize: 1500 });
    expect((await upload(png(1001))).status).toBe(413);
    const chunked = await realFetch(`${base}/put`, {
      method: "PUT", headers: { "content-type": "application/octet-stream" },
      body: new ReadableStream({ async start(controller) { for (let i = 0; i < 5; i += 1) { controller.enqueue(png(400)); await Bun.sleep(5); } controller.close(); } }),
    });
    expect(chunked.status).toBe(413);
    expect((await upload(png(1000))).status).toBe(200);
    expect((await upload(png(501))).status).toBe(507);
    expect((await upload(png(500))).status).toBe(200);
    expect(store.usage()).toEqual({ used: 1500, reserved: 0, count: 2 });
    // 重启后总量按目录重新计算。
    const again = await serveStore({ root, maxFileSize: 1000, maxTotalSize: 1500 });
    expect((await again.upload(png(16))).status).toBe(507);
    expect(readdirSync(root).length).toBe(2);
  });

  test("并发上传先占额度，合计不会超出总量", async () => {
    const { store, upload } = await serveStore({ maxTotalSize: 1000 });
    const results = await Promise.all([1, 2, 3, 4].map(fill => upload(png(400, fill))));
    expect(results.filter(item => item.status === 200).length).toBe(2);
    expect(store.usage().used).toBe(800);
  });

  test("满 24 小时即拒绝下载并删除文件，重启后也一样", async () => {
    let time = Date.now();
    const { root, store, base, upload } = await serveStore({ now: () => time });
    const first = (await upload(png())).body.link;
    time += 24 * hour - 1000;
    expect((await realFetch(`${base}/${first.name}`)).status).toBe(200);
    time += 1000;
    expect((await realFetch(`${base}/${first.name}`)).status).toBe(404);
    expect(readdirSync(root).length).toBe(1);
    await store.sweep();
    expect(readdirSync(root)).toEqual([]);
    expect(store.usage().used).toBe(0);

    const second = (await upload(png())).body.link;
    writeFileSync(join(root, leftPart), "partial");
    time += 23 * hour;
    const restarted = await serveStore({ root, now: () => time });
    expect((await realFetch(`${restarted.base}/${second.name}`)).status).toBe(200);
    expect(readdirSync(root).length).toBe(1);
    time += hour;
    const late = await serveStore({ root, now: () => time });
    expect((await realFetch(`${late.base}/${second.name}`)).status).toBe(404);
    await late.store.sweep();
    expect(readdirSync(root)).toEqual([]);
  });

  test("到期时仍在下载的连接会断开，不拖住删除", async () => {
    const { root, store, base, upload } = await serveStore({ retentionMs: 400 });
    const { link } = (await upload(png(30 * 1024 * 1024))).body;
    const socket = connect(Number(new URL(base).port), "127.0.0.1");
    socket.on("error", () => {});
    socket.write(`GET /${link.name} HTTP/1.1\r\nHost: x\r\n\r\n`);
    socket.pause();
    await Bun.sleep(500);
    await store.sweep();
    expect(readdirSync(root)).toEqual([]);
    socket.destroy();
  });

  test("中断和卡住的上传不留临时文件，也不占额度", async () => {
    const { root, store, base } = await serveStore({ idleMs: 300 });
    const open = () => {
      const socket = connect(Number(new URL(base).port), "127.0.0.1");
      socket.on("error", () => {});
      socket.write("PUT /put HTTP/1.1\r\nHost: x\r\nContent-Type: application/octet-stream\r\nContent-Length: 5000\r\n\r\n");
      socket.write(png(1000));
      return socket;
    };
    const broken = open();
    await Bun.sleep(100);
    expect(store.usage().reserved).toBe(5000);
    broken.destroy();
    await Bun.sleep(100);
    expect([store.usage().reserved, readdirSync(root).length]).toEqual([0, 0]);
    const stuck = open();
    await Bun.sleep(600);
    expect([store.usage().reserved, readdirSync(root).length]).toEqual([0, 0]);
    stuck.destroy();
  });

  test("磁盘剩余空间不足时不再接收，正在上传的预留也算在内", async () => {
    let free = mediaFreeReserve + 1000;
    const { root, store, upload } = await serveStore({ freeBytes: async () => free });
    expect((await upload(png(1001))).status).toBe(507);
    const results = await Promise.all([1, 2, 3].map(fill => upload(png(600, fill))));
    expect(results.filter(item => item.status === 200).length).toBeLessThan(3);
    free = 0;
    expect((await upload(png(16))).status).toBe(507);
    expect(store.usage().reserved).toBe(0);
    expect(readdirSync(root).length).toBe(store.usage().count);
  });

  test("最后落盘时才报磁盘已满：不给链接，不留文件", async () => {
    const { root, store, upload } = await serveStore();
    const realEnd = WriteStream.prototype.end;
    const end = spyOn(WriteStream.prototype, "end").mockImplementation(function (this: WriteStream, ...args: unknown[]) {
      const done = args.find(item => typeof item === "function") as (error: Error) => void;
      return realEnd.call(this, () => done(Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" })));
    } as never);
    try { expect((await upload(png())).status).toBe(500); } finally { end.mockRestore(); }
    expect(readdirSync(root)).toEqual([]);
    expect(store.usage()).toEqual({ used: 0, reserved: 0, count: 0 });
    expect(logs()).not.toMatch(/\.part/);
  });

  test("等待期间对方已断开：立即放掉名额，不等到超时", async () => {
    let release = () => {};
    const gate = new Promise<void>(done => { release = done; });
    const { root, store, base } = await serveStore({ freeBytes: async () => { await gate; return Infinity; } });
    const socket = connect(Number(new URL(base).port), "127.0.0.1");
    socket.on("error", () => {});
    socket.write("PUT /put HTTP/1.1\r\nHost: x\r\nContent-Type: application/octet-stream\r\nContent-Length: 5000\r\n\r\n");
    await Bun.sleep(100);
    socket.destroy();
    await Bun.sleep(100);
    release();
    await Bun.sleep(100);
    expect([store.usage().reserved, readdirSync(root).length]).toEqual([0, 0]);
  });

  test("内容与声明的哈希不符时拒绝", async () => {
    const { root, upload } = await serveStore();
    expect((await upload(png(), `?hash=${"0".repeat(64)}`)).status).toBe(400);
    expect(readdirSync(root)).toEqual([]);
  });

  test("猜名字、越出目录、直接用磁盘文件名都取不到东西", async () => {
    const { root, base, upload } = await serveStore();
    const { link } = (await upload(png())).body;
    writeFileSync(join(root, "..", "tf-secret.png"), png());
    roots.push(join(root, "..", "tf-secret.png"));
    const token = link.name.slice(0, 48);
    for (const name of [
      "..%2Ftf-secret.png", "..%5Ctf-secret.png", "%2e%2e%2ftf-secret.png", "%2Fetc%2Fpasswd", "C:%5Cwindows%5Cwin.ini", "%00", ".",
      readdirSync(root)[0]!, token, `${token}.mp4`, `${token}.html`, `${token}.png%00.html`, `${token.toUpperCase()}.png`, `${"c".repeat(48)}.png`, "__proto__",
    ]) expect([name, (await realFetch(`${base}/${name}`)).status]).toEqual([name, 404]);
    expect((await realFetch(`${api}/media/`)).status).toBe(404);
  });
});

describe("本机：把素材变成公网链接", () => {
  let requests: string[] = [];
  /** 公网地址转到本机测试服务器；其余请求视为发给模型服务。 */
  const route = (target = port) => {
    requests = [];
    globalThis.fetch = Object.assign((input: string | URL | globalThis.Request, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return realFetch(url.replace(publicBase, `http://127.0.0.1:${target}`), init);
    }, { preconnect: realFetch.preconnect }) as typeof fetch;
  };
  const base64 = (bytes: Buffer, mimeType: string) => ({ type: "base64" as const, data: bytes.toString("base64"), mimeType });

  test("Base64、二进制、data 地址、工作区文件都得到可下载的链接，同一文件只传一次", async () => {
    route();
    const bytes = mp4(5000);
    const url = await createPublicMediaLink(base64(bytes, "video/mp4"));
    expect(url).toMatch(/^https:\/\/share\.example\.com\/api\/share\/media\/[0-9a-f]{48}\.mp4$/);
    expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(bytes)).toBe(true);
    const workspace = join(dataDir, "未共享的项目");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "参考.mp4"), bytes);
    route();
    expect(await createPublicMediaLink({ type: "binary", data: bytes, mimeType: "video/mp4" })).toBe(url);
    expect(await createPublicMediaLink({ type: "url", url: `data:video/mp4;base64,${bytes.toString("base64")}` })).toBe(url);
    expect(await createPublicMediaLink({ type: "file", path: "参考.mp4" }, { cwd: workspace })).toBe(url);
    expect(requests.some(item => item.startsWith("PUT"))).toBe(false);
    await expect(createPublicMediaLink({ type: "file", path: "../settings.json" }, { cwd: workspace })).rejects.toThrow("文件路径无效");

    route();
    const audio = base64(mp3(), "audio/mpeg");
    const links = await Promise.all([1, 2, 3].map(() => createPublicMediaLink(audio)));
    expect(new Set(links).size).toBe(1);
    expect(requests.filter(item => item.startsWith("PUT")).length).toBe(1);
    // 同一容器按音频使用时另给一个音频链接。
    expect(await createPublicMediaLink(base64(bytes, "audio/mp4"))).toMatch(/\.m4a$/);
  });

  test("剩余时间不够的旧链接不复用", async () => {
    let time = Date.now();
    const { store, upload } = await serveStore({ now: () => time });
    const { link } = (await upload(png())).body;
    const hash = new Bun.CryptoHasher("sha256").update(png()).digest("hex");
    time += 12 * hour;
    expect((await store.find(hash))?.name).toBe(link.name);
    expect(await store.find(hash, "video")).toBeNull();
    time += 1;
    expect(await store.find(hash)).toBeNull();
  });

  test("公网 https 链接原样返回，不需要服务器", async () => {
    conf.set("settings", {});
    route();
    expect(await createPublicMediaLink({ type: "url", url: "https://cdn.example.com/a.png" })).toBe("https://cdn.example.com/a.png");
    await expect(createPublicMediaLink({ type: "url", url: "http://cdn.example.com/a.png" })).rejects.toThrow("公网 https");
    expect(requests).toEqual([]);
  });

  test("没有服务器、地址不公开、密码不对、旧版本、连不上时给出中文说明", async () => {
    const input = base64(png(300, 9), "image/png");
    const message = async () => createPublicMediaLink(input).then(() => "", (error: Error) => `${error.message}\n${error.stack}`);
    route();
    conf.set("settings", {});
    expect(await message()).toContain("请先在 设置 › 工作区与共享 填写共享服务器地址和密码");
    for (const server of ["http://share.example.com", "https://localhost:3000", "https://192.168.1.20", "https://[::1]", "https://nas", "随便写的"]) {
      conf.set("settings", { share: { server, password } });
      expect(await message()).toContain("不是公网 https 地址");
    }
    expect(requests).toEqual([]);
    conf.set("settings", { share: { hostEnabled: true, hostPassword: password, server: publicBase, password: "旧密码-secret" } });
    const wrong = await message();
    expect(wrong).toContain("共享密码不正确");
    expect(wrong).not.toContain("secret");
    conf.set("settings.share.password", password);
    conf.set("settings.share.hostEnabled", false);
    expect(await message()).toContain("没有开启共享服务器");

    const old = express();
    old.use("/api/share/info", (_req, res) => { res.json({ code: 200 }); });
    route(await listen(old));
    expect(await message()).toContain("请先更新服务器");
    const site = express();
    site.use((_req, res) => { res.status(401).send("login"); });
    route(await listen(site));
    expect(await message()).toContain("网站登录");
    route(1);
    expect(await message()).toContain("连不上共享服务器");
    await expect(createPublicMediaLink(base64(Buffer.from("<svg/>".padEnd(100)), "image/png"))).rejects.toThrow("不是支持的");
  });

  test("供应商经 this.tool.publicUrl 使用；没有服务器时不向模型服务发任何请求", async () => {
    const source = `export default {
      id: "linkTest", label: "测试", rules: [], models: [],
      async generateVideo(request) {
        const url = await this.tool.publicUrl(request.videos[0]);
        await this.tool.fetch("https://model.example.com/submit", { method: "POST", body: url });
        return [{ type: "url", url, mediaType: "video" }];
      },
    };`;
    const request = { type: "video" as const, model: "m", prompt: "p", videos: [base64(mp4(700), "video/mp4")] };
    const submitted: string[] = [];
    const modelFetch = Object.assign(async (_input: unknown, init?: RequestInit) => { submitted.push(String(init?.body)); return Response.json({}); }, { preconnect: realFetch.preconnect }) as unknown as typeof fetch;
    route();
    const provider = await loadMediaProviderSource(source, {}, undefined, modelFetch);
    const [asset] = await provider.generateVideo!(request);
    expect(submitted).toEqual([(asset as { url: string }).url]);
    expect(submitted[0]).toStartWith(`${publicBase}/api/share/media/`);
    submitted.length = 0;
    conf.set("settings", {});
    await expect(provider.generateVideo!(request)).rejects.toThrow("请先在 设置 › 工作区与共享");
    await Bun.sleep(20);
    expect(submitted).toEqual([]);
  });

  test("取消后不再上传", async () => {
    route();
    const controller = new AbortController();
    controller.abort();
    await expect(createPublicMediaLink(base64(png(), "image/png"), { signal: controller.signal })).rejects.toThrow();
    expect(requests).toEqual([]);
  });
});
