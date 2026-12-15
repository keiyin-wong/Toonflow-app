import axios from "axios";
import { reloadSettings } from "@/stores/settings";

// 本机订阅代理（桌面版自带的 claude-sub-proxy）：检测 Claude Code / Gemini CLI / Codex / Antigravity 的安装与登录，
// 把能用的模型加成「本机订阅」供应商。接口见 apps/server/src/routes/subProxy。
export interface SubProxyStatus {
  running: boolean;
  legacy?: boolean;
  claude?: { installed: boolean; loggedIn: boolean };
  codex?: { loggedIn: boolean };
  gemini?: { loggedIn: boolean; ready?: boolean; problem?: string };
  agy?: { installed: boolean };
  provider: string | null;
}
export interface SubProxyAddResult { changed: boolean; providerId?: string; added?: number; reason?: "done" | "noProxy" | "exists" | "noModels" | "allAdded" }

export interface QuotaRow { name: string; window: string; remaining: number; reset: string | null }
export interface SubProxyQuota { codex?: QuotaRow[]; agy?: QuotaRow[] }

export async function readSubProxyQuota() {
  const { data } = await axios.get<{ data: SubProxyQuota }>("/api/subProxy/status", {
    params: { quota: 1 }, headers: { "x-toonflow-workspace": "1" }, timeout: 32000,
  });
  return data.data;
}

export async function readSubProxyStatus() {
  const { data } = await axios.get<{ data: SubProxyStatus }>("/api/subProxy/status", { headers: { "x-toonflow-workspace": "1" } });
  return data.data;
}

/** 添加（`auto` 为首次启动自动添加，只做一次）；有改动时重新读取设置。 */
export async function addSubProxyProvider(auto = false) {
  const { data } = await axios.post<{ data: SubProxyAddResult }>("/api/subProxy/add", { auto }, { headers: { "x-toonflow-workspace": "1" }, timeout: 60000 });
  if (data.data.changed) await reloadSettings();
  return data.data;
}
