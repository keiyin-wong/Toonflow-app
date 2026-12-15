export const subProxyUrl = (process.env.TOONFLOW_SUB_PROXY_URL ?? "http://127.0.0.1:3470").replace(/\/+$/, "");

export function isSubProxy(apiUrl: unknown, protocol: unknown) {
  return protocol === "anthropic-messages" && typeof apiUrl === "string" && apiUrl.replace(/\/+$/, "").replace(/\/v1$/, "") === subProxyUrl;
}

export function validWindow(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// 只供单机直连的同一个本机代理使用；不读取用户凭据，也不按同名模型匹配其他供应商。
const windows = new Map<string, number>();
const checkedAfterStream = new Set<string>();
let refreshAt = 0;
let pending: Promise<void> | undefined;

async function refreshWindows() {
  // 不能用 /v1/models 轮询：它可能启动 CLI。失败时旧版代理仍沿用配置或模型目录。
  const previous = new Map(windows);
  try {
    const response = await fetch(`${subProxyUrl}/context-windows`, { signal: AbortSignal.timeout(1000), redirect: "error" });
    if (!response.ok) return;
    const result = await response.json() as { windows: Record<string, unknown> };
    for (const [id, value] of Object.entries(result.windows)) {
      if (validWindow(value) && previous.get(id) === windows.get(id)) windows.set(id, value);
    }
  } catch { /* 代理不可用不影响读取会话。 */ }
}

export async function getSubProxyWindow(id: string, afterStream = false) {
  // AGY 可能在首个流开始后才得知窗口，即使刚查过也允许该模型补查一次。
  const expired = Date.now() >= refreshAt;
  if (expired) {
    checkedAfterStream.clear();
    refreshAt = Date.now() + 60000;
  }
  if (expired || (afterStream && !checkedAfterStream.has(id))) {
    if (afterStream) checkedAfterStream.add(id);
    pending ??= refreshWindows().finally(() => { pending = undefined; });
  }
  await pending;
  return windows.get(id);
}

export function readSubProxyWindow(id: string, headers: Headers) {
  const value = Number(headers.get("x-toonflow-context-window"));
  if (!validWindow(value)) return;
  windows.set(id, value);
  return value;
}
