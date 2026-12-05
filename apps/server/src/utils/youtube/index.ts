// YouTube 搜索与下载 MP3：yt-dlp 命令行，首次使用时自动下载到数据目录的 ytdlp 文件夹（系统 PATH 里已有也能用）。
// 剪辑面板的「YouTube」标签经这里：搜索 → 试听（直链）→ 下载为 MP3 后由网页导入工作区。
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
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
const videoId = /^[\w-]{11}$/;

export interface YoutubeVideo { id: string; title: string; channel: string; duration: number; views: number | null; thumbnail: string }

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

/** 搜索 YouTube，跳过直播和没有时长的条目。 */
export async function search(keyword: string, limit = 20): Promise<YoutubeVideo[]> {
  const json = await run(["--flat-playlist", "-J", `ytsearch${limit}:${keyword}`], { signal: AbortSignal.timeout(90000) });
  const { entries = [] } = JSON.parse(json) as { entries?: Record<string, unknown>[] };
  return entries
    .filter(entry => typeof entry.id === "string" && videoId.test(entry.id) && typeof entry.duration === "number" && entry.duration > 0 && !entry.live_status?.toString().includes("live"))
    .map(entry => ({
      id: entry.id as string,
      title: String(entry.title ?? entry.id),
      channel: String(entry.channel ?? entry.uploader ?? ""),
      duration: entry.duration as number,
      views: typeof entry.view_count === "number" ? entry.view_count : null,
      thumbnail: `https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg`,
    }));
}

/** 试听用的音频直链（googlevideo，有效期几个小时，浏览器可直接播放）。 */
export async function previewUrl(id: string) {
  assertId(id);
  const output = await run(["-g", "-f", "bestaudio[ext=m4a]/bestaudio/best", "--no-playlist", watchUrl(id)], { signal: AbortSignal.timeout(90000) });
  const url = output.split(/\r?\n/).find(line => line.startsWith("http"));
  if (!url) throw new Error(t`没有拿到试听地址`);
  return url;
}

interface Job {
  id: string;
  video: string;
  phase: "running" | "completed" | "error" | "cancelled";
  label: string;
  progress: number;
  error?: string;
  file?: string;
  controller: AbortController;
  finished: number;
}
const jobs = new Map<string, Job>();

function publicJob(job: Job) {
  return { id: job.id, video: job.video, phase: job.phase, label: job.label, progress: job.progress, error: job.error };
}

// 结束超过 10 分钟的任务连同临时文件一起清掉。
function prune() {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (job.phase === "running" || now - job.finished < 600000) continue;
    jobs.delete(job.id);
    if (job.file) void rm(job.file, { force: true });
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
  job.file = file;
}

/** 开始把一个视频的音频下载成 MP3；需要 FFmpeg（没有时抛 424，网页会提示去插件市场安装）。 */
export async function startDownload(video: string) {
  assertId(video);
  prune();
  const { ffmpeg } = await prepareWorkspaceFfmpeg();
  const job: Job = { id: randomUUID(), video, phase: "running", label: t`准备`, progress: 0, controller: new AbortController(), finished: 0 };
  jobs.set(job.id, job);
  void runJob(job, ffmpeg).then(() => {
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

/** 网页取走 MP3 后删掉临时文件和任务。 */
export function releaseJob(id: string) {
  const job = jobs.get(id);
  if (!job || job.phase === "running") return;
  jobs.delete(id);
  if (job.file) void rm(job.file, { force: true });
}

/** 已完成任务的 MP3 路径。 */
export function jobFile(id: string) {
  const job = findJob(id);
  if (job.phase !== "completed" || !job.file || !existsSync(job.file)) throw Object.assign(new Error(t`MP3 还没准备好`), { status: 409 });
  return job.file;
}
