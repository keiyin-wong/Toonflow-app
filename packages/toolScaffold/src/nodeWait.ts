/** 节点函数和页面命令的默认时限（毫秒）。 */
const callTimeout = 120000;

// ACT: 默认值低于 Codex 与 MCP SDK 的 60 秒默认超时；上限低于 Claude Code 对 HTTP 服务的 5 分钟无响应限制。
export const defaultNodeWaitSeconds = 50;
export const maxNodeWaitSeconds = 240;

/** 只读等待的时长（毫秒），其他调用返回 undefined；等待不修改节点，因此不占用页面命令，也不锁定节点。name 可以是节点函数名，或带节点函数参数的画布操作 nodeTools。 */
export function getNodeWait(name: string, args: Record<string, unknown>): number | undefined {
  if (name === "nodeTools") {
    return typeof args.name === "string" && args.args && typeof args.args === "object" ? getNodeWait(args.name, args.args as Record<string, unknown>) : undefined;
  }
  if (name !== "node:getGenerationStatus") return;
  const seconds = args.waitSeconds ?? defaultNodeWaitSeconds;
  if (args.wait === false || (args.wait !== true && args.waitSeconds === undefined)) return;
  // 无效时长由节点函数的参数校验报错，按普通调用处理。
  return Number.isInteger(seconds) && (seconds as number) >= 1 && (seconds as number) <= maxNodeWaitSeconds ? (seconds as number) * 1000 : undefined;
}

/** 等待调用额外留出 8 秒回传结果。 */
export function getNodeCallTimeout(name: string, args: Record<string, unknown>) {
  const wait = getNodeWait(name, args);
  return wait === undefined ? callTimeout : wait + 8000;
}
