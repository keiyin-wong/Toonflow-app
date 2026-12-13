// 剪辑面板的人声分离：用一键安装的（或用户已有的）GPT-SoVITS 文件夹里的 UVR5 BS-Roformer，把工作区里的音视频分成人声与伴奏两个 WAV。
// 结果写进工作区 assets/videoEditor/stems，文件名带内容指纹，同一素材再次分离直接返回已有文件。
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, relative } from "node:path";
import { check, defaultDirectory } from "./index";

// 解码任意音频或视频的音轨（PyAV）为 44.1 kHz 立体声，交给 BS-Roformer；输出 voice.wav、music.wav 到第三个参数指定的文件夹。
const script = `
import os, shutil, sys, tempfile
root, source, out = sys.argv[1], os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3])
uvr5 = os.path.join(root, "tools", "uvr5")
sys.path.insert(0, uvr5)
os.chdir(root)
import av
import numpy as np
import soundfile as sf
import torch
from bsroformer import Roformer_Loader

def decode(path):
    chunks = []
    with av.open(path) as container:
        if not container.streams.audio:
            raise SystemExit("NO_AUDIO_STREAM")
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=44100)
        for frame in container.decode(container.streams.audio[0]):
            for item in resampler.resample(frame):
                chunks.append(item.to_ndarray())
        for item in resampler.resample(None):
            chunks.append(item.to_ndarray())
    if not chunks:
        raise SystemExit("NO_AUDIO_STREAM")
    return np.concatenate(chunks, axis=1).T

model = "model_bs_roformer_ep_317_sdr_12.9755"
weights = os.path.join(uvr5, "uvr5_weights")
device = "cuda" if torch.cuda.is_available() else "cpu"
print("device " + device, flush=True)
work = tempfile.mkdtemp(prefix="toonflow-separate-")
try:
    wav = os.path.join(work, "input.wav")
    sf.write(wav, decode(source), 44100, subtype="FLOAT")
    print("decoded", flush=True)
    loader = Roformer_Loader(model_path=os.path.join(weights, model + ".ckpt"), config_path=os.path.join(weights, model + ".yaml"), device=device, is_half=False)
    loader.run_folder(wav, os.path.join(work, "voice"), os.path.join(work, "music"), "wav")
    shutil.move(os.path.join(work, "voice", "input_vocals.wav"), os.path.join(out, "voice.wav"))
    shutil.move(os.path.join(work, "music", "input_other.wav"), os.path.join(out, "music.wav"))
finally:
    shutil.rmtree(work, ignore_errors=True)
print("done", flush=True)
`;

interface Job {
  id: string;
  phase: "running" | "completed" | "error" | "cancelled";
  progress: number;
  label: string;
  voice?: string;
  music?: string;
  error?: string;
  controller: AbortController;
  finished: number;
}
const jobs = new Map<string, Job>();
// 模型会占满显卡，一次只分离一段。
let queue: Promise<unknown> = Promise.resolve();

const publicJob = ({ controller: _controller, finished: _finished, ...rest }: Job) => rest;

export interface SeparateInput { cwd: string; file: string; root?: string }

function python(job: Job, executable: string, args: string[], cwd: string) {
  const signal = job.controller.signal;
  return new Promise<string>((done, fail) => {
    signal.throwIfAborted();
    const child = spawn(executable, args, { cwd, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    const abort = () => { if (child.pid) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true }); };
    signal.addEventListener("abort", abort, { once: true });
    let log = "";
    const read = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      log = (log + text).slice(-8000);
      if (text.includes("decoded")) { job.label = "分离人声"; job.progress = Math.max(job.progress, 10); }
      // tqdm 进度：解码占 10%，模型占 10–98%。
      const percent = [...text.matchAll(/(\d{1,3})%\|/g)].pop();
      if (percent) job.progress = Math.max(job.progress, Math.min(98, 10 + Number(percent[1]) * 0.88));
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", error => { signal.removeEventListener("abort", abort); fail(error); });
    child.on("close", code => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) fail(signal.reason);
      else if (code === 0) done(log);
      else if (log.includes("NO_AUDIO_STREAM")) fail(new Error("素材里没有声音"));
      else fail(new Error(log.trim().split(/\r?\n/).slice(-3).join("\n") || `分离失败（退出码 ${code}）`));
    });
  });
}

// 临时文件夹在系统盘，工作区可能在别的盘（G 盘、网盘同步目录）：跨盘不能直接改名，先复制成 .part 再改名。
async function move(source: string, target: string) {
  try { await rename(source, target); return; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error; }
  const part = `${target}.part`;
  try {
    await copyFile(source, part);
    await rename(part, target);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
  await rm(source, { force: true });
}

async function separate(job: Job, input: SeparateInput) {
  const root = [input.root, defaultDirectory].flatMap(item => (item ? [check(item)] : [])).find(item => item.ready)?.directory;
  if (!root) throw Object.assign(new Error("还没有安装人声分离：请到 设置 → 插件市场 → 人声分离 一键安装"), { code: "SEPARATION_REQUIRED", status: 424 });
  const info = await stat(input.file);
  const key = createHash("sha1").update([relative(input.cwd, input.file), info.size, info.mtimeMs, 1].join("|")).digest("hex").slice(0, 8);
  const folder = join(input.cwd, "assets", "videoEditor", "stems");
  const name = basename(input.file, extname(input.file)).replace(/[<>:"|?*\\/]/g, "_").slice(0, 60);
  const voice = join(folder, `${name}-人声-${key}.wav`);
  const music = join(folder, `${name}-伴奏-${key}.wav`);
  const result = () => { job.voice = relative(input.cwd, voice).replace(/\\/g, "/"); job.music = relative(input.cwd, music).replace(/\\/g, "/"); };
  if (existsSync(voice) && existsSync(music)) return result();
  job.label = "排队等待显卡";
  const previous = queue;
  let release!: () => void;
  queue = new Promise<void>(done => { release = done; });
  try {
    await previous.catch(() => {});
    job.controller.signal.throwIfAborted();
    job.label = "解码音频";
    const scratch = join(tmpdir(), `toonflow-stems-${job.id}`);
    await mkdir(scratch, { recursive: true });
    try {
      await writeFile(join(scratch, "separate.py"), script);
      await python(job, join(root, ".venv", "Scripts", "python.exe"), ["-u", join(scratch, "separate.py"), root, input.file, scratch], root);
      await mkdir(folder, { recursive: true });
      await move(join(scratch, "voice.wav"), voice);
      await move(join(scratch, "music.wav"), music);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    result();
  } finally {
    release();
  }
}

export function startSeparate(input: SeparateInput) {
  const now = Date.now();
  for (const [id, job] of jobs) if (job.finished && now - job.finished > 10 * 60 * 1000) jobs.delete(id);
  const job: Job = { id: randomUUID(), phase: "running", progress: 0, label: "准备", controller: new AbortController(), finished: 0 };
  jobs.set(job.id, job);
  void separate(job, input).then(() => {
    job.phase = "completed";
    job.progress = 100;
    job.label = "完成";
  }).catch((error: unknown) => {
    job.phase = job.controller.signal.aborted ? "cancelled" : "error";
    job.error = job.controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
  }).finally(() => { job.finished = Date.now(); });
  return publicJob(job);
}

export function getSeparateJob(id: unknown) {
  const job = jobs.get(String(id));
  if (!job) throw Object.assign(new Error("分离任务不存在或已过期"), { status: 404 });
  return publicJob(job);
}

export function cancelSeparateJob(id: unknown) {
  const job = jobs.get(String(id));
  job?.controller.abort(new Error("已取消分离"));
  return job ? publicJob(job) : null;
}
