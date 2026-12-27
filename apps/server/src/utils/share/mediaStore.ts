// 临时公网素材：持共享密码的人上传图片、视频、音频，得到不可猜测的下载地址，24 小时后删除。见 docs/sharedProjects.md「临时公网素材」。
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { statfs } from "node:fs/promises";
import type { Request, Response } from "express";
import { createWriteStream, mkdir, readdir, rename, rm, stat } from "@toonflow/file";
import { sendFile } from "@/utils/fileHttp";
import { extensionMimeTypes, sniffMedia, sniffLength, type MediaKind } from "./mediaType";

export const mediaRetentionMs = 24 * 60 * 60 * 1000;
export const maxMediaFileSize = 100 * 1024 * 1024;
export const maxMediaTotalSize = 5 * 1024 * 1024 * 1024;
/** 磁盘剩余空间低于这个数就不再接收，给系统和共享项目留地方。 */
export const mediaFreeReserve = 1024 * 1024 * 1024;
/** 同内容文件的旧链接至少还剩这么久才复用，够视频模型排队后再来下载。 */
export const mediaReuseMs = 12 * 60 * 60 * 1000;
/** 服务器时间被调慢后，文件最多多留这么久。 */
const clockSlackMs = 5 * 60 * 1000;
const uploadIdleMs = 60 * 1000;
const uploadMaxMs = 60 * 60 * 1000;
const maxUploads = 8;

// 令牌、到期时间、内容哈希都在文件名里：没有索引文件，重启后按目录恢复，写到一半断电也不会对不上。
const storedPattern = /^([0-9a-f]{48})\.(\d{13})\.([0-9a-f]{64})\.([a-z0-9]{2,5})$/;
const partPattern = /^[0-9a-f-]{36}\.part$/;
const linkPattern = /^([0-9a-f]{48})\.([a-z0-9]{2,5})$/;

type Entry = { file: string; token: string; ext: string; hash: string; size: number; expiresAt: number; removing?: boolean };
export type MediaLink = { name: string; mimeType: string; size: number; expiresAt: number };
export type MediaStoreOptions = {
  root: string; now?: () => number; retentionMs?: number; maxFileSize?: number; maxTotalSize?: number; reuseMs?: number; idleMs?: number;
  freeBytes?: () => Promise<number>;
};

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export function createMediaStore({
  root, now = Date.now, retentionMs = mediaRetentionMs, maxFileSize = maxMediaFileSize, maxTotalSize = maxMediaTotalSize, reuseMs = mediaReuseMs, idleMs = uploadIdleMs,
  freeBytes = async () => { const disk = await statfs(root); return disk.bavail * disk.bsize; },
}: MediaStoreOptions) {
  const entries = new Map<string, Entry>();
  let loading: Promise<void> | null = null;
  /** 已落盘的字节（删除成功才减）和正在上传的预留字节，合计不超过总量。 */
  let used = 0;
  let reserved = 0;
  let uploads = 0;

  const expired = (entry: Entry) => {
    const left = entry.expiresAt - now();
    return left <= 0 || left > retentionMs + clockSlackMs;
  };

  const link = (entry: Entry): MediaLink => ({
    name: `${entry.token}.${entry.ext}`, mimeType: extensionMimeTypes[entry.ext]!, size: entry.size, expiresAt: entry.expiresAt,
  });

  function load() {
    loading ??= (async () => {
      const files = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      for (const file of files) {
        if (!file.isFile()) continue;
        const path = resolve(root, file.name);
        // 上次运行中断的上传。
        if (partPattern.test(file.name)) {
          await rm(path, { force: true }).catch(() => {});
          continue;
        }
        const match = storedPattern.exec(file.name);
        if (!match || !extensionMimeTypes[match[4]!] || entries.has(match[1]!)) continue;
        const { size } = await stat(path);
        entries.set(match[1]!, { file: file.name, token: match[1]!, ext: match[4]!, hash: match[3]!, size, expiresAt: Number(match[2]) });
        used += size;
      }
    })().catch(error => {
      loading = null;
      entries.clear();
      used = 0;
      // 原错误带完整文件名（含链接令牌），不能进日志。
      throw Object.assign(new Error(`读取临时素材目录失败（${(error as NodeJS.ErrnoException).code ?? "未知原因"}）`), { status: 500 });
    });
    return loading;
  }

  async function remove(entry: Entry) {
    if (entry.removing) return;
    entry.removing = true;
    try {
      await rm(resolve(root, entry.file), { force: true });
      if (entries.get(entry.token) === entry) {
        entries.delete(entry.token);
        used -= entry.size;
      }
    } catch {
      // 文件正被占用（多见于 Windows）：下载已按到期拒绝，下一轮再删。
      entry.removing = false;
    }
  }

  /** 删除到期文件。 */
  async function sweep() {
    await load();
    await Promise.all([...entries.values()].filter(expired).map(remove));
  }

  /** 同内容且剩余时间足够的旧链接。 */
  async function find(hash: unknown, kind?: unknown): Promise<MediaLink | null> {
    await load();
    for (const entry of entries.values()) {
      if (entry.hash !== hash || entry.removing || expired(entry) || entry.expiresAt - now() < Math.min(reuseMs, retentionMs)) continue;
      if (typeof kind === "string" && kind && !extensionMimeTypes[entry.ext]!.startsWith(`${kind}/`)) continue;
      if (await stat(resolve(root, entry.file)).then(info => info.isFile() && info.size === entry.size, () => false)) return link(entry);
    }
    return null;
  }

  /** 边收边写到临时文件；出错时不销毁连接，让上传方能收到原因。 */
  function writeBody(req: Request, path: string) {
    const hash = createHash("sha256");
    const head: Buffer[] = [];
    let headSize = 0;
    let size = 0;
    return new Promise<{ size: number; digest: string; head: Buffer }>((done, reject) => {
      // 等待期间对方已断开时不会再有事件，不能占着名额等到超时。
      if (req.destroyed) return reject(Object.assign(new Error("上传中断，请重试"), { status: 400 }));
      const output = createWriteStream(path, { flags: "wx" });
      let settled = false;
      let idle: ReturnType<typeof setTimeout>;
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => finish(Object.assign(new Error("上传超时，请重试"), { status: 408 })), idleMs);
      };
      const overall = setTimeout(() => finish(Object.assign(new Error("上传超时，请重试"), { status: 408 })), uploadMaxMs);
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(idle);
        clearTimeout(overall);
        req.off("data", onData);
        // 磁盘写满时错误可能到最后落盘才出现，不能把不完整的文件当成功。
        if (!error) return void output.end((failure?: Error | null) => failure ? reject(unsaved(failure)) : done({ size, digest: hash.digest("hex"), head: Buffer.concat(head) }));
        // 剩下的正文丢弃一小会儿，仍不结束就断开，不让对方一直占着连接。
        if (!req.readableEnded && !req.destroyed) {
          req.resume();
          const cut = setTimeout(() => req.destroy(), 5000);
          req.once("close", () => clearTimeout(cut));
        }
        output.once("close", () => reject(error));
        output.destroy();
      };
      const onData = (chunk: Buffer) => {
        touch();
        size += chunk.length;
        if (size > maxFileSize) return finish(tooLarge());
        hash.update(chunk);
        if (headSize < sniffLength) {
          head.push(chunk.subarray(0, sniffLength - headSize));
          headSize += chunk.length;
        }
        if (!output.write(chunk)) {
          req.pause();
          output.once("drain", () => req.resume());
        }
      };
      const broken = () => finish(Object.assign(new Error("上传中断，请重试"), { status: 400 }));
      output.on("error", error => { if (settled) reject(unsaved(error)); else finish(unsaved(error)); });
      req.on("data", onData);
      req.once("end", () => finish());
      req.once("error", broken);
      req.once("aborted", broken);
      req.once("close", broken);
      touch();
    });
  }

  // 原错误带服务器上的完整路径，不发给对方也不进日志。
  const unsaved = (error: NodeJS.ErrnoException) => Object.assign(new Error(`保存临时素材失败（${error.code ?? "未知原因"}）`), { status: 500 });
  const tooLarge = () => Object.assign(new Error(`文件超过 ${Math.floor(maxFileSize / 1024 / 1024)} MB，不能生成临时链接`), { status: 413 });

  /** 接收上传；调用前必须已校验共享密码。类型和后缀只看内容，不看上传方报的名字。 */
  async function receive(req: Request, declaredHash?: unknown, kind?: unknown): Promise<MediaLink> {
    await sweep();
    await mkdir(root, { recursive: true });
    // 查不到剩余空间时仍受总量限制。
    const free = await freeBytes().catch(() => Infinity);
    if (req.readableEnded) fail("上传的正文须为文件原始字节（application/octet-stream）");
    const length = req.get("content-length");
    const declared = length === undefined ? undefined : Number(length);
    if (declared === 0) fail("文件是空的");
    if (declared !== undefined && !(declared <= maxFileSize)) throw tooLarge();
    if (uploads >= maxUploads) fail("同时上传的文件太多，请稍后再试", 429);
    const reservation = declared ?? maxFileSize;
    if (used + reserved + reservation > maxTotalSize) fail("共享服务器上的临时素材已满，请等旧文件到期删除后再试", 507);
    if (free - reserved - reservation < mediaFreeReserve) fail("共享服务器的磁盘空间不足，不能再上传临时素材", 507);
    reserved += reservation;
    uploads += 1;
    const part = resolve(root, `${randomUUID()}.part`);
    try {
      const { size, digest, head } = await writeBody(req, part);
      if ((await stat(part)).size !== size) fail("保存临时素材失败，请重试", 500);
      if (!size) fail("文件是空的");
      if ((declared !== undefined && size !== declared) || (typeof declaredHash === "string" && declaredHash && declaredHash !== digest)) fail("上传的文件不完整，请重试");
      const type = sniffMedia(head, size, kind as MediaKind | undefined);
      if (!type) fail("只支持常见格式的图片、视频和音频文件（按内容识别）", 415);
      const token = randomBytes(24).toString("hex");
      const expiresAt = now() + retentionMs;
      const entry: Entry = { file: `${token}.${expiresAt}.${digest}.${type.ext}`, token, ext: type.ext, hash: digest, size, expiresAt };
      await rename(part, resolve(root, entry.file)).catch(error => { throw unsaved(error); });
      entries.set(token, entry);
      used += size;
      return link(entry);
    } finally {
      reserved -= reservation;
      uploads -= 1;
      await rm(part, { force: true }).catch(() => {});
    }
  }

  /** 下载不需要密码；不存在、到期、名字不对都是同一个回答。 */
  async function send(req: Request, res: Response, name: unknown) {
    await load();
    const match = linkPattern.exec(typeof name === "string" ? name : "");
    const entry = match ? entries.get(match[1]!) : undefined;
    if (!entry || entry.ext !== match![2] || entry.removing || expired(entry)) fail("链接不存在或已过期", 404);
    res.set({
      "Content-Type": extensionMimeTypes[entry.ext]!,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    });
    // 到期时还没下完的也断开，否则占着文件删不掉。
    const cut = setTimeout(() => res.destroy(), Math.max(0, entry.expiresAt - now()));
    cut.unref?.();
    try {
      await sendFile(res, entry.file, { root, dotfiles: "allow", cacheControl: false });
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { status?: number };
      if (!res.headersSent) res.removeHeader("Content-Type");
      if (failure.code === "ENOENT" || failure.status === 404) fail("链接不存在或已过期", 404);
      // 范围无效时保留 416 和 Content-Range；其余错误不带文件名，避免地址进日志。
      if (failure.status === 416) fail("请求的范围无效", 416);
      fail("读取临时素材失败", 500);
    } finally { clearTimeout(cut); }
  }

  return { find, receive, send, sweep, usage: () => ({ used, reserved, count: entries.size }) };
}
