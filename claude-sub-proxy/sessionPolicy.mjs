import { isDeepStrictEqual } from 'node:util';

// Keep this constant: changing canvas state and tool results belong in the conversation, not the cached prefix.
export const roundsNote = `\n\n【Toonflow 工具调用】
同一轮发出彼此独立的只读查询，优先使用工具已有的批量接口。只读需要的剧本段落、分镜范围和资产；已有完整结果且内容未变时不要重复读取或索取相同图片。需要依赖前一步结果、修改同一画布或涉及付费生成时，按依赖顺序执行，先确认已有任务状态，不要重复提交。依据工具返回的结果汇报，不要为了汇报重跑已完成的操作。`;

export function bridgeTools(tools) {
  if (!Array.isArray(tools)) return [];
  // The bridge registers its own MCP definitions. A moving Anthropic cache marker is not a tool change.
  return tools.filter((t) => typeof t?.name === 'string' && t.name && !t.type?.startsWith?.('web_'))
    .map(({ cache_control, ...tool }) => tool)
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

// ACP approvals and HTTP MCP calls may arrive in different orders. Do not assign an ambiguous result by position.
export function approvedCallIndex(calls, name, args) {
  const { toolSummary, ...input } = args ?? {};
  return calls.findIndex((call) => call.name === name && isDeepStrictEqual(call.input, input));
}

export function roundStats(session, usage) {
  session.rounds = (session.rounds ?? 0) + 1;
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  const total = (usage.input_tokens ?? 0) + read + written;
  const rate = total ? `${(100 * read / total).toFixed(1)}%` : '-';
  return `round=${session.rounds} input=${total} cacheRead=${read} cacheWrite=${written} hit=${rate} output=${usage.output_tokens ?? 0}`;
}
