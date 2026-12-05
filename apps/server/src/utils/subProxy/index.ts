import conf from "@/utils/conf";
import { providerSchema } from "@/utils/ai";
import { t } from "@/lib/i18n";

// ACT: 本机订阅代理（claude-sub-proxy，桌面版随应用启动，见 apps/desktop/src/subProxy.ts）把 Claude Code、Gemini CLI、
// Codex、Antigravity 的登录态转成 Anthropic Messages API。这里只读它的检测结果，并把能用的模型加成一个自定义供应商。
export const subProxyUrl = process.env.TOONFLOW_SUB_PROXY_URL ?? "http://127.0.0.1:3470";
const providerId = "claudeSub";

export interface SubProxyStatus {
  /** 代理是否在运行。 */
  running: boolean;
  /** 旧版代理没有 /status，只知道在运行。 */
  legacy?: boolean;
  claude?: { installed: boolean; loggedIn: boolean };
  codex?: { loggedIn: boolean };
  /** `ready`：Gemini CLI 已完成初始化（有 Code Assist 项目），只登录不够。 */
  gemini?: { loggedIn: boolean; ready?: boolean; problem?: string };
  agy?: { installed: boolean };
}

const sameUrl = (value: unknown) => typeof value === "string" && value.replace(/\/+$/, "") === subProxyUrl;

export async function readSubProxyStatus(): Promise<SubProxyStatus> {
  try {
    const response = await fetch(`${subProxyUrl}/status`, { signal: AbortSignal.timeout(10000) });
    if (response.status === 404) return { running: true, legacy: true };
    if (!response.ok) return { running: false };
    return { running: true, ...(await response.json() as Omit<SubProxyStatus, "running">) };
  } catch {
    return { running: false };
  }
}

/** 已有指向本机代理的供应商（用户手动加的也算），返回其 id。 */
export function existingSubProxyProvider(): string | null {
  const providers = conf.get("settings", {}).customProviders;
  if (!Array.isArray(providers)) return null;
  const found = providers.find(item => sameUrl(item?.apiUrl) && item?.protocol === "anthropic-messages");
  return typeof found?.id === "string" ? found.id : null;
}

/** 按检测结果筛出这台电脑真正能用的模型：Claude / Codex / Gemini 都由 Claude Code 运行，Antigravity 由 agy 运行。 */
function usable(status: SubProxyStatus, id: string) {
  const claude = status.legacy || (status.claude?.installed && status.claude.loggedIn);
  if (id.startsWith("agy:")) return status.legacy || !!status.agy?.installed;
  if (id.startsWith("codex:")) return claude && (status.legacy || !!status.codex?.loggedIn);
  if (id.startsWith("gemini:")) return claude && (status.legacy || !!(status.gemini?.ready ?? status.gemini?.loggedIn));
  return !!claude;
}

async function readModels(status: SubProxyStatus) {
  // ACT: 列 Claude 模型时代理会启动一次 Claude Code，首次可能要十几秒。
  const response = await fetch(`${subProxyUrl}/v1/models`, { signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(t`本机订阅代理返回 ${response.status}`);
  const { data } = await response.json() as { data: { id: string; display_name?: string }[] };
  return data.filter(model => usable(status, model.id)).map(model => ({ id: model.id, label: model.display_name || model.id }));
}

/** `reason`：done 已自动添加过、noProxy 没有代理、exists 已有供应商、noModels 没有登录好的订阅、allAdded 模型都已添加。 */
export interface AddResult { changed: boolean; providerId?: string; added?: number; reason?: "done" | "noProxy" | "exists" | "noModels" | "allAdded" }

/**
 * 把本机订阅的可用模型加成「本机订阅」供应商。`auto` 为首次启动自动添加：每个数据目录只做一次，
 * 之后用户删掉供应商也不再自动加回；已有指向代理的供应商时不动它。手动添加时把缺的模型补进已有供应商。
 */
export async function addSubProxyProvider(auto: boolean): Promise<AddResult> {
  if (auto && conf.get("subProxyAutoAdded", false)) return { changed: false, reason: "done" };
  const status = await readSubProxyStatus();
  if (!status.running) return { changed: false, reason: "noProxy" };
  const existing = existingSubProxyProvider();
  if (auto && existing) {
    conf.set("subProxyAutoAdded", true);
    return { changed: false, providerId: existing, reason: "exists" };
  }
  const models = await readModels(status);
  if (!models.length) return { changed: false, reason: "noModels" };
  // ACT: 读模型可能要十几秒，期间用户可能保存过设置；写入前重新读取最新设置。
  const settings = conf.get("settings", {});
  const providers = Array.isArray(settings.customProviders) ? [...settings.customProviders] : [];
  const index = providers.findIndex(item => sameUrl(item?.apiUrl) && item?.protocol === "anthropic-messages");
  let added = models.length;
  let id = providerId;
  if (index >= 0) {
    const current = providers[index] as { id: string; models: { id: string; label: string }[] };
    const fresh = models.filter(model => !current.models.some(item => item.id === model.id));
    added = fresh.length;
    id = current.id;
    if (!added) return { changed: false, providerId: id, reason: "allAdded" };
    providers[index] = { ...current, models: [...current.models, ...fresh] };
  } else {
    while (providers.some(item => item?.id === id)) id = `${providerId}${providers.length}`;
    providers.push({ id, label: t`本机订阅（Claude / Gemini）`, ...providerSchema.parse({ apiUrl: subProxyUrl, apiKey: "local", protocol: "anthropic-messages", models }) });
  }
  conf.set("settings", { ...settings, customProviders: providers });
  conf.set("subProxyAutoAdded", true);
  return { changed: true, providerId: id, added };
}
