// 逐词转写组件（服务端 whisper.cpp）的接口：安装状态、一键安装、提交转写并轮询结果。

import axios from "axios";
import { ref, watch } from "vue";
import type { Word } from "./transcript";

const headers = { "x-toonflow-workspace": "1" };

export interface WhisperModel { id: string; file: string; size: string; note: string; ready: boolean }
export interface WhisperStatus {
  installable: boolean;
  version: string;
  directory: string;
  cli: string | null;
  models: WhisperModel[];
  install: { phase: "idle" | "running" | "completed" | "error" | "cancelled"; label: string; model?: string; received: number; total?: number; error?: string };
}
interface Job { id: string; phase: "running" | "completed" | "error" | "cancelled"; progress: number; label: string; words?: Word[]; language?: string; error?: string }

export const whisperLanguages = [
  { value: "auto", label: "自动识别" }, { value: "zh", label: "中文" }, { value: "en", label: "英语" }, { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" }, { value: "yue", label: "粤语" }, { value: "fr", label: "法语" }, { value: "de", label: "德语" }, { value: "es", label: "西班牙语" },
];

function stored(key: string, fallback: string) {
  const value = ref(localStorage.getItem(`toonflow.video.${key}`) ?? fallback);
  watch(value, next => localStorage.setItem(`toonflow.video.${key}`, next));
  return value;
}
/** 面板与 Agent 共用的转写设置；模型为空时用已安装的第一个。 */
export const whisperModel = stored("whisperModel", "");
export const whisperLanguage = stored("whisperLanguage", "auto");
/** 按对白生成字幕时用的样式预设（presets.ts 的 captionPresets）与是否逐词高亮。 */
export const captionPreset = stored("captionPreset", "drama");
export const captionKaraoke = stored("captionKaraoke", "1");

async function call<T>(request: Promise<{ data: { code: number; data: T; message?: string } }>) {
  const { data } = await request;
  if (data.code !== 200) throw new Error(data.message || "请求失败");
  return data.data;
}

export const whisperStatus = () => call<WhisperStatus>(axios.get("/api/whisper/status", { headers }));
export const installWhisper = (model: string) => call<WhisperStatus>(axios.post("/api/whisper/install", { model }, { headers }));
export const cancelWhisperInstall = () => call<WhisperStatus>(axios.post("/api/whisper/cancel", {}, { headers }));

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); fail(signal.reason); }, { once: true });
});

/** 转写工作区文件，返回逐词结果（源文件秒）。服务端按文件内容缓存，重复转写同一文件立即返回。 */
export async function transcribeFile(directory: string, path: string, options: { model?: string; language?: string } = {}, signal?: AbortSignal, onProgress?: (progress: number, label: string) => void) {
  const body = { directory, path, model: options.model || whisperModel.value || undefined, language: options.language || whisperLanguage.value };
  let job = await call<Job>(axios.post("/api/whisper/transcribe", body, { headers, signal }));
  const stop = () => void axios.post("/api/whisper/stop", { id: job.id }, { headers }).catch(() => {});
  signal?.addEventListener("abort", stop, { once: true });
  try {
    while (job.phase === "running") {
      onProgress?.(job.progress, job.label);
      await sleep(800, signal);
      job = await call<Job>(axios.get("/api/whisper/job", { headers, params: { id: job.id }, signal }));
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (job.phase !== "completed" || !job.words) throw new Error(job.error || "转写已取消");
  return { words: job.words, language: job.language };
}
