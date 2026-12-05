import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

const fields = { directory: z.string().min(1).max(4096), path: z.string().min(1).max(4096), root: z.string().max(4096).optional() };

// 剪辑面板：把工作区里的音视频分成人声与伴奏，返回任务，用 separateJob 轮询。
export default Router().post("/", validateFields(fields), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { directory, path } = await u.workspaceFile.resolveWorkspaceFile(req, req.body.directory, req.body.path);
  res.json(success(u.vocalSeparation.startSeparate({ cwd: directory, file: path, root: req.body.root || undefined })));
});
