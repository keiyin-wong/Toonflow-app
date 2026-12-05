// 人声分离组件的一键安装：在用户选择的文件夹里装好 GPT-SoVITS 中人声分离需要的部分（Python 环境、torch、UVR5 BS-Roformer 代码与模型）。
// 目录结构与完整的 GPT-SoVITS 一致（.venv、tools/uvr5），GPT-SoVITS（本地）供应商可直接使用，也兼容用户已有的完整 GPT-SoVITS。
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import conf from "@/utils/conf";

// 代码固定到 GPT-SoVITS 的一个提交，避免上游改动后与模型或脚本不兼容。
const codeCommit = "6d51ffceafbf240145619af4c92408a6e54b7924";
const codeFiles = [
  "tools/uvr5/bsroformer.py",
  "tools/uvr5/bs_roformer/__init__.py",
  "tools/uvr5/bs_roformer/attend.py",
  "tools/uvr5/bs_roformer/bs_roformer.py",
  "tools/uvr5/bs_roformer/mel_band_roformer.py",
];
const modelName = "model_bs_roformer_ep_317_sdr_12.9755.ckpt";
// 单独的模型文件只在 UVR5 权重包里有 GPT-SoVITS 使用的版本；下载整包后只解压这一个文件。
const weightsUrl = "https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/main/uvr5_weights.zip";
const uvUrl = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
const packages = ["numpy<2", "librosa==0.10.2", "soundfile", "av", "einops", "rotary_embedding_torch", "pyyaml", "tqdm", "packaging"];
// Windows 自带的 bsdtar 能解 zip；PATH 里可能先找到 Git 的 GNU tar，它把 C: 当成远程主机。
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const torchIndex = { cuda: "https://download.pytorch.org/whl/cu128", cpu: "https://download.pytorch.org/whl/cpu" } as const;

type Device = "cuda" | "cpu";
type Phase = "idle" | "running" | "completed" | "error" | "cancelled";
interface InstallState {
  phase: Phase;
  directory: string;
  device?: Device;
  step: number;
  steps: number;
  label: string;
  received: number;
  total?: number;
  log: string[];
  error?: string;
}

const steps = ["准备文件夹", "准备 uv", "准备 Python 环境", "安装 torch", "安装依赖", "下载分离代码", "下载模型", "检查安装"];
let state: InstallState = { phase: "idle", directory: "", step: 0, steps: steps.length, label: "", received: 0, log: [] };
let controller: AbortController | undefined;

export const supported = process.platform === "win32" && process.arch === "x64";
export const defaultDirectory = join(dirname(conf.path), "vocalSeparation");

function layout(directory: string) {
  return {
    python: join(directory, ".venv", "Scripts", "python.exe"),
    model: join(directory, "tools", "uvr5", "uvr5_weights", modelName),
    code: join(directory, "tools", "uvr5", "bsroformer.py"),
  };
}

function normalize(directory: unknown) {
  const value = String(directory ?? "").trim();
  if (!value) return "";
  const expanded = value === "~" || value.startsWith("~/") || value.startsWith("~\\") ? join(homedir(), value.slice(1)) : value;
  if (!isAbsolute(expanded)) throw Object.assign(new Error("请填写完整的文件夹路径，例如 D:/Toonflow/人声分离"), { status: 400 });
  return resolve(expanded);
}

export function check(directory: unknown) {
  const path = normalize(directory);
  if (!path) return { directory: "", python: false, model: false, code: false, ready: false };
  const files = layout(path);
  const result = { python: existsSync(files.python), model: existsSync(files.model), code: existsSync(files.code) };
  return { directory: path, ...result, ready: result.python && result.model && result.code };
}

export function getProgress() {
  return { ...state, log: state.log.slice(-12) };
}

export async function getStatus(directory: unknown) {
  return { supported, defaultDirectory, gpu: await hasNvidiaGpu(), check: check(directory), install: getProgress() };
}

function log(line: string) {
  const text = line.trim();
  if (!text) return;
  state.log.push(text.length > 300 ? `${text.slice(0, 300)}…` : text);
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
}

function begin(index: number) {
  state.step = index + 1;
  state.label = steps[index];
  state.received = 0;
  state.total = undefined;
  log(`== ${state.step}/${steps.length} ${state.label}`);
}

// 运行命令并把输出逐行记入日志；取消时结束整个进程树（uv 会再启动子进程）。
function run(command: string, args: string[], signal: AbortSignal, env: Record<string, string> = {}) {
  return new Promise<void>((done, fail) => {
    signal.throwIfAborted();
    const child = spawn(command, args, { windowsHide: true, env: { ...process.env, ...env } });
    const abort = () => { if (child.pid) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true }); };
    signal.addEventListener("abort", abort, { once: true });
    let buffer = "";
    const read = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n|\r/);
      buffer = lines.pop() ?? "";
      lines.forEach(log);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", error => { signal.removeEventListener("abort", abort); fail(error); });
    child.on("close", code => {
      signal.removeEventListener("abort", abort);
      log(buffer);
      if (signal.aborted) fail(signal.reason);
      else if (code === 0) done();
      else fail(new Error(`${command.split(/[\\/]/).pop()} 失败（退出码 ${code}）：${state.log.slice(-2).join(" ")}`));
    });
  });
}

function succeeds(command: string, args: string[]) {
  return new Promise<boolean>(done => {
    const child = spawn(command, args, { windowsHide: true, stdio: "ignore" });
    child.on("error", () => done(false));
    child.on("close", code => done(code === 0));
  });
}

let gpuCache: boolean | undefined;
async function hasNvidiaGpu() {
  if (!supported) return false;
  gpuCache ??= await succeeds("nvidia-smi", ["-L"]);
  return gpuCache;
}

// 断点续传下载：已下载的部分保留在 .part 文件中，重试时从断点继续。
async function download(url: string, target: string, signal: AbortSignal) {
  const part = `${target}.part`;
  const existing = await stat(part).then(item => item.size, () => 0);
  const response = await fetch(url, { signal, headers: existing ? { Range: `bytes=${existing}-` } : {} });
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}（${url}）`);
  const resumed = response.status === 206;
  const length = Number(response.headers.get("content-length")) || 0;
  state.received = resumed ? existing : 0;
  state.total = length ? length + state.received : undefined;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, output) { state.received += chunk.byteLength; output.enqueue(chunk); },
  });
  await pipeline(Readable.fromWeb(response.body.pipeThrough(counter) as never), createWriteStream(part, { flags: resumed ? "a" : "w" }), { signal });
  await rm(target, { force: true });
  await rename(part, target);
}

async function install(directory: string, device: Device, signal: AbortSignal) {
  const files = layout(directory);
  const uvEnv = { UV_PYTHON_INSTALL_DIR: join(directory, "python"), UV_LINK_MODE: "copy", UV_NO_CACHE: "1" };

  begin(0);
  await mkdir(join(directory, "tools", "uvr5", "uvr5_weights"), { recursive: true });
  await mkdir(join(directory, "tools", "uvr5", "bs_roformer"), { recursive: true });

  begin(1);
  let uv = "uv";
  if (!(await succeeds(uv, ["--version"]))) {
    uv = join(directory, "uv", "uv.exe");
    if (!existsSync(uv)) {
      await mkdir(join(directory, "uv"), { recursive: true });
      const zip = join(directory, "uv", "uv.zip");
      await download(uvUrl, zip, signal);
      await run(tar, ["-xf", zip, "-C", join(directory, "uv")], signal);
      await rm(zip, { force: true });
    }
  }

  begin(2);
  if (!existsSync(files.python)) await run(uv, ["venv", "--python", "3.10", join(directory, ".venv")], signal, uvEnv);

  begin(3);
  const torchReady = await succeeds(files.python, ["-c", device === "cuda" ? "import torch;assert torch.cuda.is_available()" : "import torch"]);
  if (!torchReady) await run(uv, ["pip", "install", "--python", files.python, "--reinstall", "torch", "--index-url", torchIndex[device]], signal, uvEnv);

  begin(4);
  await run(uv, ["pip", "install", "--python", files.python, ...packages], signal, uvEnv);

  begin(5);
  for (const file of codeFiles) {
    const response = await fetch(`https://raw.githubusercontent.com/RVC-Boss/GPT-SoVITS/${codeCommit}/${file}`, { signal });
    if (!response.ok) throw new Error(`下载分离代码失败：HTTP ${response.status}（${file}）`);
    await writeFile(join(directory, ...file.split("/")), new Uint8Array(await response.arrayBuffer()));
  }

  begin(6);
  if (!existsSync(files.model)) {
    const zip = join(directory, "uvr5_weights.zip");
    if (!existsSync(zip)) await download(weightsUrl, zip, signal);
    // exFAT 等文件系统上 tar 会因无法恢复时间戳返回非 0，以模型文件是否解出为准。
    await run(tar, ["-xf", zip, "-C", join(directory, "tools", "uvr5"), `uvr5_weights/${modelName}`], signal).catch(() => undefined);
    if (!existsSync(files.model)) throw new Error("模型解压失败：权重包中没有找到 BS-Roformer 模型");
    await rm(zip, { force: true });
  }

  begin(7);
  await run(files.python, ["-c", "import torch, librosa, soundfile, av, einops, rotary_embedding_torch, yaml; print('torch', torch.__version__, 'cuda', torch.cuda.is_available())"], signal);
}

export function startInstall(directory: unknown, device: unknown) {
  if (!supported) throw Object.assign(new Error("一键安装目前只支持 Windows x64"), { status: 400 });
  if (controller) throw Object.assign(new Error("正在安装，请等待完成或取消后再试"), { status: 409 });
  const path = normalize(directory);
  if (!path) throw Object.assign(new Error("请先选择安装文件夹"), { status: 400 });
  const chosen: Device = device === "cpu" ? "cpu" : "cuda";
  const active = new AbortController();
  controller = active;
  state = { phase: "running", directory: path, device: chosen, step: 0, steps: steps.length, label: "", received: 0, log: [] };
  void install(path, chosen, active.signal).then(() => {
    state.phase = "completed";
    state.label = "安装完成";
  }).catch((error: unknown) => {
    state.phase = active.signal.aborted ? "cancelled" : "error";
    state.error = active.signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
  }).finally(() => { controller = undefined; });
  return getProgress();
}

export function cancelInstall() {
  controller?.abort(new Error("已取消安装"));
  return getProgress();
}
export { cancelSeparateJob, getSeparateJob, startSeparate } from "./separate";
