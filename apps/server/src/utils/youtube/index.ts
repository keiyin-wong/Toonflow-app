// YouTube 搜索与下载 MP3：yt-dlp 命令行，首次使用时自动下载到数据目录的 ytdlp 文件夹（系统 PATH 里已有也能用）。
// 剪辑面板的「YouTube」标签经这里：搜索 → 试听（直链）→ 下载为 MP3 存进音频库 → 网页导入工作区。
// 音频库在数据目录的 youtube 文件夹，各项目共用，按视频 ID 存一份，下载过的不再重复下载。
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { t } from "@/lib/i18n";
import conf from "@/utils/conf";
import { prepareWorkspaceFfmpeg } from "@/utils/ffmpeg";

const assets: Partial<Record<NodeJS.Platform, string>> = { win32: "yt-dlp.exe", darwin: "yt-dlp_macos", linux: "yt-dlp_linux" };
const asset = assets[process.platform];
const executable = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
const root = join(dirname(conf.path), "ytdlp");
const localPath = join(root, executable);
const githubPrefixes = ["", "https://ghfast.top/", "https://gh-proxy.org/"];
const workDirectory = join(tmpdir(), "toonflow-youtube");
const libraryDirectory = join(dirname(conf.path), "youtube");
const libraryIndex = join(libraryDirectory, "library.json");
const favoritesIndex = join(libraryDirectory, "favorites.json");
const videoId = /^[\w-]{11}$/;

export interface YoutubeVideo { id: string; title: string; channel: string; duration: number; views: number | null; thumbnail: string }
export interface LibraryItem { id: string; title: string; channel: string; duration: number; thumbnail: string; size: number; downloadedAt: number }
export interface FavoriteItem { id: string; title: string; channel: string; duration: number; thumbnail: string; favoredAt: number }

let installing: Promise<string> | undefined;

/** 已有的 yt-dlp：优先用数据目录里下载的那份，其次系统 PATH。 */
function existingPath() {
  if (existsSync(localPath)) return localPath;
  return Bun.which(executable) ?? Bun.which("yt-dlp") ?? null;
}

export function getStatus() {
  return { path: existingPath(), installable: !!asset, installing: !!installing };
}

async function downloadBinary() {
  if (!asset) throw Object.assign(new Error(t`这个系统不能自动安装 yt-dlp，请自己安装后放进 PATH`), { status: 400 });
  await mkdir(root, { recursive: true });
  const part = `${localPath}.part`;
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  let lastError: unknown;
  for (const prefix of githubPrefixes) {
    try {
      await rm(part, { force: true });
      const response = await fetch(prefix + url, { redirect: "follow", signal: AbortSignal.timeout(300000) });
      if (!response.ok || !response.body) throw new Error(t`下载 yt-dlp 失败：HTTP ${response.status}`);
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(part));
      // 镜像出错时可能返回网页；可执行文件开头是 MZ（Windows）/ ELF / Mach-O。
      const handle = await open(part, "r");
      const head = Buffer.alloc(4);
      try { await handle.read(head, 0, 4, 0); } finally { await handle.close(); }
      if (head.toString("latin1").startsWith("<")) throw new Error(t`下载到的 yt-dlp 文件无效`);
      if (process.platform !== "win32") await chmod(part, 0o755);
      await rm(localPath, { force: true });
      await rename(part, localPath);
      return localPath;
    } catch (error) {
      lastError = error;
    }
  }
  await rm(part, { force: true });
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** 找到或下载 yt-dlp；同时只下载一次。 */
async function ensureYtDlp() {
  const found = existingPath();
  if (found) return found;
  installing ??= downloadBinary().finally(() => { installing = undefined; });
  return installing;
}

// ACT: 新版 yt-dlp 解 YouTube 的签名需要 JS 运行时；server 本身跑在 Bun 上，直接把它交给 yt-dlp。
const runtimeArgs = () => process.versions.bun ? ["--js-runtimes", `bun:${process.execPath}`] : [];

function run(args: string[], options: { signal?: AbortSignal; onLine?: (line: string) => void } = {}) {
  return ensureYtDlp().then(command => new Promise<string>((done, fail) => {
    options.signal?.throwIfAborted();
    const child = spawn(command, [...runtimeArgs(), "--no-warnings", "--encoding", "utf-8", ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    // ACT: Windows 版 yt-dlp.exe 是启动器，真正下载的是它的子进程（还会再起 ffmpeg），取消时要结束整棵进程树。
    const abort = () => {
      if (process.platform === "win32" && child.pid) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill());
      else child.kill();
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    const output: Buffer[] = [];
    const tail: string[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output.push(chunk);
      if (!options.onLine) return;
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n|\r/);
      buffer = lines.pop() ?? "";
      lines.forEach(line => options.onLine!(line));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        tail.push(line.trim());
        if (tail.length > 4) tail.shift();
      }
    });
    child.on("error", error => { options.signal?.removeEventListener("abort", abort); fail(error); });
    child.on("close", code => {
      options.signal?.removeEventListener("abort", abort);
      if (options.signal?.aborted) fail(options.signal.reason);
      else if (code === 0) done(Buffer.concat(output).toString("utf8"));
      else fail(new Error(t`yt-dlp 失败（退出码 ${code ?? "?"}）：${tail.filter(line => line.startsWith("ERROR")).pop() ?? tail.pop() ?? ""}`));
    });
  }));
}

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

function assertId(id: string) {
  if (!videoId.test(id)) throw Object.assign(new Error(t`无效的 YouTube 视频 ID`), { status: 400 });
}

/** 搜索 YouTube 的第 `page` 页（从 1 起，每页 `limit` 条），跳过直播和没有时长的条目；`hasMore` 表示后面可能还有。 */
export async function search(keyword: string, page = 1, limit = 20): Promise<{ videos: YoutubeVideo[]; hasMore: boolean }> {
  const start = (page - 1) * limit + 1;
  const end = page * limit;
  // ACT: ytsearchN 每次都从第一条翻起，后面的页会慢一些；--playlist-items 只取这一页。
  const json = await run(["--flat-playlist", "-J", "--playlist-items", `${start}:${end}`, `ytsearch${end}:${keyword}`], { signal: AbortSignal.timeout(120000) });
  const { entries = [] } = JSON.parse(json) as { entries?: Record<string, unknown>[] };
  const videos = entries
    .filter(entry => typeof entry.id === "string" && videoId.test(entry.id) && typeof entry.duration === "number" && entry.duration > 0 && !entry.live_status?.toString().includes("live"))
    .map(entry => ({
      id: entry.id as string,
      title: String(entry.title ?? entry.id),
      channel: String(entry.channel ?? entry.uploader ?? ""),
      duration: entry.duration as number,
      views: typeof entry.view_count === "number" ? entry.view_count : null,
      thumbnail: `https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg`,
    }));
  // 按原始条数判断：本页被过滤掉直播后可能不足一页，但后面仍有结果。
  return { videos, hasMore: entries.length >= limit && page < 25 };
}

/** 试听用的音频直链（googlevideo，有效期几个小时，浏览器可直接播放）。 */
export async function previewUrl(id: string) {
  assertId(id);
  const output = await run(["-g", "-f", "bestaudio[ext=m4a]/bestaudio/best", "--no-playlist", watchUrl(id)], { signal: AbortSignal.timeout(90000) });
  const url = output.split(/\r?\n/).find(line => line.startsWith("http"));
  if (!url) throw new Error(t`没有拿到试听地址`);
  return url;
}

// ---- 音频库 ----

const libraryFile = (id: string) => join(libraryDirectory, `${id}.mp3`);
let indexWrite: Promise<unknown> = Promise.resolve();

async function readIndex<T>(file: string): Promise<Record<string, T>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, T> : {};
  } catch {
    return {};
  }
}

// 索引的改写排队进行，避免两个下载同时完成时互相覆盖。
function updateIndex<T>(file: string, change: (items: Record<string, T>) => void) {
  const next = indexWrite.then(async () => {
    const items = await readIndex<T>(file);
    change(items);
    await mkdir(libraryDirectory, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(items, null, 2));
    await rename(`${file}.tmp`, file);
  });
  indexWrite = next.catch(() => undefined);
  return next;
}

const readLibrary = () => readIndex<LibraryItem>(libraryIndex);
const updateLibrary = (change: (items: Record<string, LibraryItem>) => void) => updateIndex(libraryIndex, change);

/** 音频库里的 MP3，新下载的在前；文件已被删掉的条目不列出。 */
export async function listLibrary(): Promise<LibraryItem[]> {
  const items = Object.values(await readLibrary()).filter(item => videoId.test(item.id) && existsSync(libraryFile(item.id)));
  return items.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

/** 从音频库删掉一首（已导入项目的那份不受影响）。 */
export async function removeFromLibrary(id: string) {
  assertId(id);
  await rm(libraryFile(id), { force: true });
  await updateLibrary(items => { delete items[id]; });
}

/** 音频库里一首的 MP3 路径。 */
export function libraryPath(id: string) {
  assertId(id);
  const file = libraryFile(id);
  if (!existsSync(file)) throw Object.assign(new Error(t`音频库里没有这首，请重新下载`), { status: 404 });
  return file;
}

// ---- 收藏 ----

/** 收藏的歌，新收藏的在前；只记信息，不用先下载。 */
export async function listFavorites(): Promise<FavoriteItem[]> {
  const items = Object.values(await readIndex<FavoriteItem>(favoritesIndex)).filter(item => videoId.test(item.id));
  return items.sort((a, b) => b.favoredAt - a.favoredAt);
}

/** 收藏或取消收藏一首。 */
export async function setFavorite(info: Omit<YoutubeVideo, "views" | "thumbnail">, on: boolean) {
  assertId(info.id);
  await updateIndex<FavoriteItem>(favoritesIndex, items => {
    if (!on) delete items[info.id];
    else items[info.id] ??= { id: info.id, title: info.title || info.id, channel: info.channel, duration: info.duration, thumbnail: `https://i.ytimg.com/vi/${info.id}/mqdefault.jpg`, favoredAt: Date.now() };
  });
}

// ---- 下载任务 ----

interface Job {
  id: string;
  video: string;
  phase: "running" | "completed" | "error" | "cancelled";
  label: string;
  progress: number;
  error?: string;
  controller: AbortController;
  finished: number;
}
const jobs = new Map<string, Job>();

function publicJob(job: Job) {
  return { id: job.id, video: job.video, phase: job.phase, label: job.label, progress: job.progress, error: job.error };
}

// 结束超过 10 分钟的任务清掉。
function prune() {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (job.phase !== "running" && now - job.finished >= 600000) jobs.delete(job.id);
  }
}

// 任务的临时文件（下载中的 .webm / .m4a 和转换好的 .mp3）都以任务 id 开头。
async function removeJobFiles(id: string) {
  const names = await readdir(workDirectory).catch(() => [] as string[]);
  await Promise.all(names.filter(name => name.startsWith(id)).map(name => rm(join(workDirectory, name), { force: true })));
}

// 上次运行没取走或被中断的临时文件（server 重启后任务已丢失），超过一小时就清掉。
let swept = false;
async function sweepLeftovers() {
  if (swept) return;
  swept = true;
  const names = await readdir(workDirectory).catch(() => [] as string[]);
  for (const name of names) {
    const file = join(workDirectory, name);
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 3600000) await rm(file, { force: true }).catch(() => undefined);
  }
}

async function runJob(job: Job, ffmpeg: string) {
  await mkdir(workDirectory, { recursive: true });
  void sweepLeftovers();
  if (!existingPath()) job.label = t`首次使用，正在下载 yt-dlp`;
  await ensureYtDlp();
  job.label = t`正在下载音频`;
  await run([
    "-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0",
    "--ffmpeg-location", dirname(ffmpeg), "--no-playlist", "--newline", "--no-part",
    "-o", join(workDirectory, `${job.id}.%(ext)s`), watchUrl(job.video),
  ], {
    signal: job.controller.signal,
    onLine: line => {
      const percent = /^\[download\]\s+([\d.]+)%/.exec(line);
      if (percent) job.progress = Math.min(0.95, Number(percent[1]) / 100 * 0.95);
      else if (line.startsWith("[ExtractAudio]")) { job.label = t`正在转换为 MP3`; job.progress = 0.95; }
    },
  });
  const file = join(workDirectory, `${job.id}.mp3`);
  if (!existsSync(file)) throw new Error(t`没有生成 MP3 文件`);
  await mkdir(libraryDirectory, { recursive: true });
  // 临时目录和数据目录可能不在同一个盘，rename 失败时改为复制。
  await rename(file, libraryFile(job.video)).catch(async () => {
    await copyFile(file, libraryFile(job.video));
    await rm(file, { force: true });
  });
}

/** 开始把一个视频的音频下载成 MP3 存进音频库；库里已有就直接返回完成的任务。需要 FFmpeg（没有时抛 424，网页会提示去插件市场安装）。 */
export async function startDownload(info: Omit<YoutubeVideo, "views" | "thumbnail">) {
  const video = info.id;
  assertId(video);
  prune();
  const base = { id: randomUUID(), video, controller: new AbortController() };
  if (existsSync(libraryFile(video))) {
    const job: Job = { ...base, phase: "completed", label: t`音频库里已有`, progress: 1, finished: Date.now() };
    jobs.set(job.id, job);
    return publicJob(job);
  }
  // 同一首正在下载时共用那个任务。
  const running = [...jobs.values()].find(job => job.video === video && job.phase === "running");
  if (running) return publicJob(running);
  const { ffmpeg } = await prepareWorkspaceFfmpeg();
  const job: Job = { ...base, phase: "running", label: t`准备`, progress: 0, finished: 0 };
  jobs.set(job.id, job);
  void runJob(job, ffmpeg).then(async () => {
    const size = (await stat(libraryFile(video))).size;
    await updateLibrary(items => {
      items[video] = { id: video, title: info.title || video, channel: info.channel, duration: info.duration, thumbnail: `https://i.ytimg.com/vi/${video}/mqdefault.jpg`, size, downloadedAt: Date.now() };
    });
    job.phase = "completed";
    job.label = t`下载完成`;
    job.progress = 1;
  }).catch((error: unknown) => {
    job.phase = job.controller.signal.aborted ? "cancelled" : "error";
    job.label = job.phase === "cancelled" ? t`已取消` : t`下载失败`;
    if (job.phase === "error") job.error = error instanceof Error ? error.message : String(error);
    // 进程树被结束后文件句柄要过一会儿才释放，稍等再删。
    setTimeout(() => void removeJobFiles(job.id), 1500);
  }).finally(() => { job.finished = Date.now(); });
  return publicJob(job);
}

function findJob(id: string) {
  const job = jobs.get(id);
  if (!job) throw Object.assign(new Error(t`下载任务不存在或已过期`), { status: 404 });
  return job;
}

export const getJob = (id: string) => publicJob(findJob(id));

export function cancelJob(id: string) {
  const job = findJob(id);
  job.controller.abort(new Error(t`已取消`));
  return publicJob(job);
}
