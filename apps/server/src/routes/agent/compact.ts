import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { thinkingLevels } from "@/lib/modelReasoning";

const inputSchema = z.object({
  directory: z.string().min(1).max(4096),
  sessionFile: z.string().regex(/^[\w-]+\.jsonl$/),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevel: z.enum(thinkingLevels).optional(),
  instructions: z.string().max(4000).optional(),
});

// 手动压缩对话上下文；用户关闭页面或断开连接时取消压缩，原上下文不变。
export default Router().post("/", validateFields(inputSchema.shape), async (req, res) => {
  const { directory, sessionFile, ...options } = req.body as z.infer<typeof inputSchema>;
  const controller = new AbortController();
  const cancel = () => { if (!res.writableEnded) controller.abort(); };
  res.once("close", cancel);
  const { directory: cwd, path } = await u.workspaceFile.resolveWorkspaceFile(req, directory, `.agent/sessions/${sessionFile}`);
  const { path: sessionsDir } = await u.workspaceFile.resolveWorkspacePath(cwd, ".agent/sessions", true);
  res.json(success(await u.agent.compactAgentSession({ cwd, sessionsDir, sessionPath: path, ...options, signal: controller.signal })));
});
