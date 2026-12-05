// 本地逐词转写：whisper.cpp 命令行 + ggml 模型，装在数据目录的 whisper 文件夹。
// 剪辑面板的「文稿」与 Agent 的 transcribeVideo 都经这里，结果按文件内容缓存在工作区 .toonflowVideo/cache。
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import conf from "@/utils/conf";
import { prepareWorkspaceFfmpeg } from "@/utils/ffmpeg";
import { wordsFromWhisper, type WhisperWord } from "./words";

export type { WhisperWord } from "./words";

const version = "v1.9.2";
// 校验值来自 GitHub Release API（ggml-org/whisper.cpp v1.9.2 的 whisper-bin-x64.zip）。
const binary = { asset: "whisper-bin-x64.zip", bytes: 8_194_445, sha256: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a" };
const githubPrefixes = ["", "https://ghfast.top/", "https://gh-proxy.org/"];
const modelHosts = ["https://huggingface.co", "https://hf-mirror.com"];
export const models = [
  { id: "base", file: "ggml-base.bin", size: "148 MB", note: "速度快，中文准确度一般" },
  { id: "small", file: "ggml-small.bin", size: "488 MB", note: "推荐，速度与准确度均衡" },
  { id: "large-v3-turbo-q5_0", file: "ggml-large-v3-turbo-q5_0.bin", size: "574 MB", note: "最准，CPU 上较慢" },
] as const;
export type ModelId = typeof models[number]["id"];

const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const root = join(dirname(conf.path), "whisper");
const binDirectory = join(root, "bin");
const modelDirectory = join(root, "models");
const executable = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
export const installable = process.platform === "win32" && (process.arch === "x64" || process.arch === "arm64");

type Phase = "idle" | "running" | "completed" | "error" | "cancelled";
interface InstallState { phase: Phase; label: string; model?: ModelId; received: number; total?: number; error?: string }
let install: InstallState = { phase: "idle", label: "", received: 0 };
let installer: AbortController | undefined;

function cliPath() {
  const local = join(binDirectory, executable);
  if (existsSync(local)) return local;
  return Bun.which(executable) ?? null;
}

function modelPath(id: string) {
  const model = models.find(item => item.id === id);
  return model ? join(modelDirectory, model.file) : null;
}

export function getStatus() {
  return {
    installable, version, directory: root, cli: cliPath(),
    models: models.map(model => ({ ...model, ready: existsSync(join(modelDirectory, model.file)) })),
    install: { ...install },
  };
}

async function download(urls: string[], target: string, signal: AbortSignal, check: (file: string) => Promise<void>) {
  const part = `${target}.part`;
  let lastError: unknown;
  for (const url of urls) {
    try {
      await rm(part, { force: true });
      const response = await fetch(url, { signal, redirect: "follow" });
      if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}（${url}）`);
      install.received = 0;
      install.total = Number(response.headers.get("content-length")) || undefined;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, output) { install.received += chunk.byteLength; output.enqueue(chunk); },
      });
      await pipeline(Readable.fromWeb(response.body.pipeThrough(counter) as never), createWriteStream(part), { signal });
      await check(part);
      await rm(target, { force: true });
      await rename(part, target);
      return;
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    }
  }
  await rm(part, { force: true });
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function run(command: string, args: string[], signal: AbortSignal, onLine?: (line: string) => void) {
  return new Promise<void>((done, fail) => {
    signal.throwIfAborted();
    const child = spawn(command, args, { windowsHide: true });
    const abort = () => child.kill();
    signal.addEventListener("abort", abort, { once: true });
    const tail: string[] = [];
    let buffer = "";
    const read = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n|\r/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        tail.push(line);
        if (tail.length > 6) tail.shift();
        onLine?.(line);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", error => { signal.removeEventListener("abort", abort); fail(error); });
    child.on("close", code => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) fail(signal.reason);
      else if (code === 0) done();
      else fail(new Error(`${command.split(/[\\/]/).pop()} 失败（退出码 ${code}）：${tail.slice(-2).join(" ")}`));
    });
  });
}

async function installAll(model: ModelId, signal: AbortSignal) {
  await mkdir(modelDirectory, { recursive: true });
  if (!existsSync(join(binDirectory, executable))) {
    install.label = "下载 whisper.cpp";
    const zip = join(root, binary.asset);
    const url = `https://github.com/ggml-org/whisper.cpp/releases/download/${version}/${binary.asset}`;
    await download(githubPrefixes.map(prefix => prefix + url), zip, signal, async file => {
      const bytes = await readFile(file);
      if (bytes.byteLength !== binary.bytes || createHash("sha256").update(bytes).digest("hex") !== binary.sha256) {
        throw new Error("whisper.cpp 文件校验失败");
      }
    });
    install.label = "解压 whisper.cpp";
    const staging = join(root, ".unpack");
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    await run(tar, ["-xf", zip, "-C", staging], signal);
    // 压缩包里是 Release 文件夹；只需要命令行和它依赖的 dll。
    const unpacked = existsSync(join(staging, "Release")) ? join(staging, "Release") : staging;
    const names = await readdir(unpacked);
    if (!names.includes(executable)) throw new Error("压缩包中没有 whisper-cli");
    await rm(binDirectory, { recursive: true, force: true });
    await mkdir(binDirectory, { recursive: true });
    for (const name of names.filter(name => name === executable || name.endsWith(".dll"))) {
      await rename(join(unpacked, name), join(binDirectory, name));
    }
    await rm(staging, { recursive: true, force: true });
    await rm(zip, { force: true });
  }
  const target = modelPath(model)!;
  if (!existsSync(target)) {
    const file = models.find(item => item.id === model)!.file;
    install.label = `下载模型 ${model}`;
    await download(modelHosts.map(host => `${host}/ggerganov/whisper.cpp/resolve/main/${file}`), target, signal, async part => {
      // ggml 模型以小端 0x67676d6c（"lmgg"）开头；镜像返回的错误页不会通过。
      const handle = await open(part, "r");
      try {
        const head = Buffer.alloc(4);
        await handle.read(head, 0, 4, 0);
        if (head.toString("latin1") !== "lmgg") throw new Error("模型文件无效");
      } finally { await handle.close(); }
    });
  }
}

export function startInstall(model: unknown) {
  if (!installable) throw Object.assign(new Error("一键安装目前只支持 Windows；其他系统请把 whisper-cli 放进 PATH，并把模型放到 " + modelDirectory), { status: 400 });
  if (installer) throw Object.assign(new Error("正在安装，请等待完成或取消后再试"), { status: 409 });
  const chosen = models.find(item => item.id === model)?.id ?? "small";
  const active = new AbortController();
  installer = active;
  install = { phase: "running", label: "准备", model: chosen, received: 0 };
  void installAll(chosen, active.signal).then(() => {
    install = { phase: "completed", label: "安装完成", model: chosen, received: 0 };
  }).catch((error: unknown) => {
    install = active.signal.aborted
      ? { phase: "cancelled", label: "已取消", model: chosen, received: 0 }
      : { phase: "error", label: "安装失败", model: chosen, received: 0, error: error instanceof Error ? error.message : String(error) };
  }).finally(() => { installer = undefined; });
  return getStatus();
}

export function cancelInstall() {
  installer?.abort(new Error("已取消安装"));
  return getStatus();
}

interface Job {
  id: string;
  phase: "running" | "completed" | "error" | "cancelled";
  progress: number;
  label: string;
  words?: WhisperWord[];
  language?: string;
  error?: string;
  controller: AbortController;
  finished: number;
}
const jobs = new Map<string, Job>();

function publicJob(job: Job) {
  const { controller: _controller, finished: _finished, ...rest } = job;
  return rest;
}

export interface TranscribeInput { cwd: string; file: string; model?: string; language?: string }

async function transcribe(job: Job, input: TranscribeInput) {
  const signal = job.controller.signal;
  const cli = cliPath();
  const model = models.find(item => item.id === input.model)?.id
    ?? models.find(item => existsSync(join(modelDirectory, item.file)))?.id;
  if (!cli || !model || !existsSync(modelPath(model)!)) {
    throw Object.assign(new Error("还没有安装逐词转写组件，请先在剪辑面板「文稿」里安装 whisper"), { code: "WHISPER_REQUIRED", status: 424 });
  }
  const language = input.language && input.language !== "auto" ? input.language : "auto";
  const info = await stat(input.file);
  const cacheDirectory = join(input.cwd, ".toonflowVideo", "cache");
  const key = createHash("sha1").update([relative(input.cwd, input.file), info.size, info.mtimeMs, model, language, 1].join("|")).digest("hex").slice(0, 16);
  const cache = join(cacheDirectory, `transcript-${key}.json`);
  if (existsSync(cache)) {
    const saved = JSON.parse(await readFile(cache, "utf8")) as { words: WhisperWord[]; language?: string };
    job.words = saved.words;
    job.language = saved.language;
    return;
  }
  await mkdir(cacheDirectory, { recursive: true });
  // whisper.cpp 在 Windows 上未必能打开含中文的路径，中间文件放系统临时目录。
  const scratch = join(tmpdir(), `toonflow-whisper-${job.id}`);
  try {
    job.label = "提取音频";
    const { ffmpeg } = await prepareWorkspaceFfmpeg(signal);
    await run(ffmpeg, ["-v", "error", "-y", "-i", input.file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", `${scratch}.wav`], signal);
    job.label = "识别语音";
    const threads = Math.max(1, Math.min(8, cpus().length - 1));
    const args = ["-m", modelPath(model)!, "-f", `${scratch}.wav`, "-l", language, "-t", String(threads), "-ojf", "-of", scratch, "-pp"];
    // 不加提示时普通话常输出繁体且没有标点。
    if (language === "zh") args.push("--prompt", "以下是普通话的句子，使用简体中文，带标点。");
    await run(cli, args, signal, line => {
      const progress = /progress\s*=\s*(\d+)%/.exec(line);
      if (progress) job.progress = Math.min(99, Number(progress[1]));
      const detected = /auto-detected language:\s*(\w+)/.exec(line);
      if (detected) job.language = detected[1];
    });
    job.words = wordsFromWhisper(await readFile(`${scratch}.json`));
    job.language ??= language;
    await writeFile(cache, JSON.stringify({ model, language: job.language, words: job.words }));
  } finally {
    await rm(`${scratch}.wav`, { force: true });
    await rm(`${scratch}.json`, { force: true });
  }
}

export function startTranscribe(input: TranscribeInput) {
  const now = Date.now();
  for (const [id, job] of jobs) if (job.finished && now - job.finished > 10 * 60 * 1000) jobs.delete(id);
  const job: Job = { id: randomUUID(), phase: "running", progress: 0, label: "准备", controller: new AbortController(), finished: 0 };
  jobs.set(job.id, job);
  void transcribe(job, input).then(() => {
    job.phase = "completed";
    job.progress = 100;
    job.label = "完成";
  }).catch((error: unknown) => {
    job.phase = job.controller.signal.aborted ? "cancelled" : "error";
    job.error = job.controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
  }).finally(() => { job.finished = Date.now(); });
  return publicJob(job);
}

export function getJob(id: unknown) {
  const job = jobs.get(String(id));
  if (!job) throw Object.assign(new Error("转写任务不存在或已过期"), { status: 404 });
  return publicJob(job);
}

export function cancelJob(id: unknown) {
  const job = jobs.get(String(id));
  job?.controller.abort(new Error("已取消转写"));
  return job ? publicJob(job) : null;
}
