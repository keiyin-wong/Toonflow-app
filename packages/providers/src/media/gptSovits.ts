// GPT-SoVITS（本地）作为 Toonflow 音频模型供应商：用其 UVR5 BS-Roformer 模型做人声分离。
// 与 ai-apps 的 server/separate.ts 相同：不安装任何东西，只指向用户自己的 GPT-SoVITS 文件夹，用它的 .venv Python 运行分离脚本。
// 分离脚本随请求写入宿主临时目录（tool.exec 的 inputFiles），结果从同一目录读回。

const rules = [
  {
    type: "input",
    field: "gptSovitsDir" as const,
    title: "GPT-SoVITS 文件夹",
    value: "",
    props: { placeholder: "在 设置 → 插件市场 → 人声分离 一键安装后自动填写；也可填已有的 GPT-SoVITS 文件夹" },
  },
] as const;

// 解码任意音频或视频的音轨（PyAV）为 44.1 kHz 立体声，交给 BS-Roformer 分离；输出 voice.wav、music.wav 到宿主临时目录（启动时的工作目录）。
const separateScript = `
import os
import shutil
import sys
import tempfile

root, source = sys.argv[1], os.path.abspath(sys.argv[2])
out = os.getcwd()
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
if not os.path.exists(os.path.join(weights, model + ".ckpt")):
    raise SystemExit("MODEL_MISSING " + os.path.join(weights, model + ".ckpt"))
device = "cuda" if torch.cuda.is_available() else "cpu"
print("device " + device, flush=True)
work = tempfile.mkdtemp(prefix="toonflow-separate-")
try:
    wav = os.path.join(work, "input.wav")
    sf.write(wav, decode(source), 44100, subtype="FLOAT")
    loader = Roformer_Loader(
        model_path=os.path.join(weights, model + ".ckpt"),
        config_path=os.path.join(weights, model + ".yaml"),
        device=device,
        is_half=False,
    )
    loader.run_folder(wav, os.path.join(work, "voice"), os.path.join(work, "music"), "wav")
    shutil.move(os.path.join(work, "voice", "input_vocals.wav"), os.path.join(out, "voice.wav"))
    shutil.move(os.path.join(work, "music", "input_other.wav"), os.path.join(out, "music.wav"))
finally:
    shutil.rmtree(work, ignore_errors=True)
print("done", flush=True)
`;

type Stems = { voice: Uint8Array; music: Uint8Array };

// 同一段素材的两条音轨一起算出；先取人声再取伴奏时直接用缓存，不再跑一次模型。按素材哈希缓存最近 4 段。
const stemCache = new Map<string, Stems>();
// 模型会占满显卡，一次只分离一段。
let queueTail: Promise<unknown> = Promise.resolve();

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: "MEDIA_TASK_FAILED" });
}

function settings(context: ProviderContext) {
  const root = String(context.config.gptSovitsDir ?? "").trim().replace(/[\\/]+$/, "");
  if (!root) fail("还没有安装人声分离：请到 设置 → 插件市场 → 人声分离，一键安装后再试");
  return { root, python: `${root}/.venv/Scripts/python.exe` };
}

async function bytesOf(context: ProviderContext, input: MediaInput): Promise<{ data: Uint8Array; name: string }> {
  const extension = (mimeType: string | undefined, name: string | undefined) =>
    (/\.[a-z0-9]{2,5}$/i.exec(name ?? "") ?? [])[0]?.toLowerCase()
    ?? ({ "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mp4": ".m4a", "audio/aac": ".aac", "audio/ogg": ".ogg", "audio/flac": ".flac", "audio/webm": ".webm", "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm" } as Record<string, string>)[(mimeType ?? "").toLowerCase()]
    ?? ".bin";
  if (input.type === "binary") return { data: input.data, name: `source${extension(input.mimeType, input.name)}` };
  const decode = (value: string) => Uint8Array.from(Buffer.from((value.startsWith("data:") ? value.slice(value.indexOf(",") + 1) : value).replace(/\s/g, ""), "base64"));
  if (input.type === "base64") return { data: decode(input.data), name: `source${extension(input.mimeType, input.name)}` };
  if (input.url.startsWith("data:")) return { data: decode(input.url), name: `source${extension(input.url.slice(5, input.url.indexOf(";")), input.name)}` };
  const response = await context.tool.fetch(input.url, { signal: context.signal });
  if (!response.ok) fail(`读取参考音频失败：HTTP ${response.status}`);
  const mimeType = input.mimeType || (response.headers.get("content-type") ?? "").split(";")[0].trim();
  return { data: new Uint8Array(await response.arrayBuffer()), name: `source${extension(mimeType, input.name)}` };
}

async function separate(context: ProviderContext, source: { data: Uint8Array; name: string }): Promise<Stems> {
  const key = String(context.tool.hash(source.data));
  const cached = stemCache.get(key);
  if (cached) return cached;
  const { root, python } = settings(context);
  const run = async () => {
    let result: Awaited<ReturnType<ProviderTools["exec"]>>;
    try {
      result = await context.tool.exec({
        executable: python,
        args: ["-u", "{{file:0}}", root, "{{file:1}}"],
        inputFiles: [{ data: new TextEncoder().encode(separateScript), name: "separate.py" }, source],
        readOutputs: true,
        timeoutMs: 30 * 60_000,
      });
    } catch (error) {
      const message = context.tool.errorMessage(error);
      if (/ENOENT|not found|找不到|no such file/i.test(message)) fail(`找不到 GPT-SoVITS 的 Python：${python}（请到 设置 → 插件市场 → 人声分离 检查安装，或确认文件夹所在的盘已连接）`);
      throw error;
    }
    const log = `${result.stderr}\n${result.stdout}`;
    if (log.includes("NO_AUDIO_STREAM")) fail("参考素材里没有音轨");
    const missing = /MODEL_MISSING (.+)/.exec(log);
    if (missing) fail(`缺少 BS-Roformer 模型：${missing[1].trim()}`);
    const voice = result.outputs?.find(item => item.name === "voice.wav")?.data;
    const music = result.outputs?.find(item => item.name === "music.wav")?.data;
    if (result.exitCode !== 0 || !voice?.length || !music?.length) {
      fail(`人声分离失败（exit ${result.exitCode}）：${log.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400)}`);
    }
    const stems = { voice, music };
    stemCache.set(key, stems);
    while (stemCache.size > 4) stemCache.delete(stemCache.keys().next().value!);
    return stems;
  };
  const job = queueTail.then(() => stemCache.get(key) ?? run(), () => stemCache.get(key) ?? run());
  queueTail = job.catch(() => undefined);
  return job;
}

export default {
  id: "gptSovits",
  label: "GPT-SoVITS（本地）",
  version: "1.1.0",
  readme: `## GPT-SoVITS（本地人声分离）

用本机 GPT-SoVITS 自带的 UVR5 BS-Roformer 模型把一段音频分成「人声」和「伴奏（其余声音）」，在本地显卡上运行，不扣费。

### 安装

- 到 设置 → 插件市场 → 人声分离，选一个文件夹，点「一键安装」（显卡版约 5 GB，CPU 版约 1.4 GB），装好后自动启用；
- 已经装有完整 GPT-SoVITS 的，在同一页选它的文件夹，点「使用此文件夹」即可。

### 用法

- 音频节点引用一段音频，选模型「人声分离」，在模型设置里选输出人声或伴奏；提示词随便填（不会使用）；
- 同一段音频的人声与伴奏一起算出，先取一种再取另一种时直接用缓存，不会再跑一次；
- 输出 44.1 kHz 立体声 WAV；输出格式选 mp3 时转为 320 kbps MP3。`,
  rules,
  models: [
    {
      id: "uvr5_bs_roformer",
      label: "人声分离（BS-Roformer）",
      type: "audio",
      rules: [
        {
          type: "select",
          field: "stem",
          title: "输出",
          value: "voice",
          options: [
            { label: "人声", value: "voice" },
            { label: "伴奏（去人声）", value: "music" },
          ],
        },
      ],
    },
  ] satisfies ProviderModel[],
  async getPrice(request: ProviderPriceRequest): Promise<ProviderPrice | null> {
    if (request.type !== "audio") return null;
    return { price: "免费", tips: "在本机 GPT-SoVITS 上运行，不扣费" };
  },
  async generateAudio(request: AudioRequest): Promise<MediaAsset[]> {
    const context = this as ProviderContext;
    const input = request.audios?.[0];
    if (!input) fail("人声分离需要引用一段音频");
    const stems = await separate(context, await bytesOf(context, input));
    const stem = request.other?.stem === "music" ? "music" : "voice";
    const name = stem === "voice" ? "人声" : "伴奏";
    if (request.format === "mp3") {
      const converted = await context.tool.audio.convert(stems[stem], { format: "mp3", bitrateKbps: 320 });
      return [{ mediaType: "audio", type: "binary", data: converted.data, mimeType: converted.mimeType, name: `${name}.mp3` }];
    }
    return [{ mediaType: "audio", type: "binary", data: stems[stem], mimeType: "audio/wav", name: `${name}.wav` }];
  },
} satisfies ProviderDefinition<typeof rules>;
