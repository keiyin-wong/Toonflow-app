import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { stat } from "@toonflow/file";
import { createAgentResources } from "@/agent/runtime/resources";
import { createAgentModel } from "@/agent/runtime/model";
import { configureAgentRequests } from "@/agent/runtime/requests";
import { getActiveAgentSession, getAgentContext, getAgentStats } from "@/agent/runtime/sessions";
import { lockWorkspaceFiles } from "@/utils/workspace/files";
import type { ThinkingLevel } from "@/lib/modelReasoning";

type CompactOptions = {
  cwd: string;
  sessionsDir: string;
  sessionPath: string;
  providerId: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  instructions?: string;
  signal?: AbortSignal;
};

// 用户手动压缩上下文：只在对话空闲时运行，和自动压缩共用 SDK 的摘要逻辑，结果追加到会话文件。
export async function compactAgentSession({ cwd, sessionsDir, sessionPath, providerId, modelId, thinkingLevel, instructions, signal }: CompactOptions) {
  if (getActiveAgentSession(sessionPath)) throw Object.assign(new Error("对话正在运行，请等回复结束后再压缩"), { status: 409 });
  const file = await stat(sessionPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw Object.assign(new Error("会话不存在，请重新打开对话"), { status: 404 });
    throw error;
  });
  if (!file.isFile()) throw Object.assign(new Error("会话必须是普通文件"), { status: 400 });
  const { runtime, runtimeModel, effectiveThinkingLevel } = await createAgentModel(providerId, modelId, thinkingLevel);
  signal?.throwIfAborted();
  // ACT: 锁住会话文件，压缩期间发送新消息会被拒绝，避免两边同时写入。
  const release = lockWorkspaceFiles([sessionPath]);
  try {
    const history = SessionManager.open(sessionPath, sessionsDir, cwd);
    const before = getAgentContext(history, runtimeModel.contextWindow)?.tokens;
    const resources = await createAgentResources(cwd, []);
    const { session } = await createAgentSession({
      cwd, ...resources, modelRuntime: runtime, model: runtimeModel, thinkingLevel: effectiveThinkingLevel,
      sessionManager: history, tools: [], customTools: [],
    });
    try {
      configureAgentRequests(session, undefined, signal);
      const streamFunction = session.agent.streamFunction;
      session.agent.streamFunction = async (...args) => {
        const stream = await streamFunction(...args);
        const response = await stream.result();
        if (response.stopReason === "stop" && !response.content.some(part => part.type === "text" && part.text.trim())) {
          throw new Error("模型返回了空摘要，已保留原上下文");
        }
        return stream;
      };
      const abort = () => session.abortCompaction();
      signal?.addEventListener("abort", abort, { once: true });
      try {
        await session.compact(instructions?.trim() || undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Nothing to compact/i.test(message)) throw Object.assign(new Error("对话内容太少，暂时不需要压缩"), { status: 400 });
        if (/Already compacted/i.test(message)) throw Object.assign(new Error("对话刚压缩过，没有新的内容可以压缩"), { status: 400 });
        if (signal?.aborted || /cancelled/i.test(message)) throw Object.assign(new Error("已取消压缩，原上下文保持不变"), { status: 499 });
        throw Object.assign(new Error(`上下文压缩失败：${message}`), { status: 500 });
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      const contextUsage = getAgentContext(history, session.model?.contextWindow ?? runtimeModel.contextWindow);
      return { tokensBefore: before, tokensAfter: contextUsage?.tokens, stats: getAgentStats(history), contextUsage };
    } finally {
      session.dispose();
    }
  } finally {
    release();
  }
}
