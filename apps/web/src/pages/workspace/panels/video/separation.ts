// 剪辑面板的人声分离接口：调用服务端用 GPT-SoVITS 的 BS-Roformer 把素材分成人声与伴奏（设置 → 插件市场 → 人声分离 安装）。

import axios from "axios";
import { settings } from "@/stores/settings";

const headers = { "x-toonflow-workspace": "1" };
interface Job { id: string; phase: "running" | "completed" | "error" | "cancelled"; progress: number; label: string; voice?: string; music?: string; error?: string }

async function call<T>(request: Promise<{ data: { code: number; data: T; message?: string } }>) {
  const { data } = await request;
  if (data.code !== 200) throw new Error(data.message || "请求失败");
  return data.data;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); fail(signal.reason); }, { once: true });
});

/** 插件市场里启用的分离文件夹（GPT-SoVITS 供应商设置）；未设置时服务端用默认安装位置。 */
function separationRoot() {
  const configs = settings.value.mediaProviderConfigs as Record<string, Record<string, unknown>> | undefined;
  return String(configs?.gptSovits?.gptSovitsDir ?? "").trim() || undefined;
}

/** 分离工作区文件，返回人声与伴奏 WAV 的工作区路径。服务端按文件缓存，同一素材第二次立即返回。 */
export async function separateFile(directory: string, path: string, signal?: AbortSignal, onProgress?: (progress: number, label: string) => void) {
  let job = await call<Job>(axios.post("/api/vocalSeparation/separate", { directory, path, root: separationRoot() }, { headers, signal }));
  const stop = () => void axios.post("/api/vocalSeparation/separateStop", { id: job.id }, { headers }).catch(() => {});
  signal?.addEventListener("abort", stop, { once: true });
  try {
    while (job.phase === "running") {
      onProgress?.(job.progress, job.label);
      await sleep(1000, signal);
      job = await call<Job>(axios.get("/api/vocalSeparation/separateJob", { headers, params: { id: job.id }, signal }));
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (job.phase !== "completed" || !job.voice || !job.music) throw new Error(job.error || "人声分离已取消");
  return { voice: job.voice, music: job.music };
}
