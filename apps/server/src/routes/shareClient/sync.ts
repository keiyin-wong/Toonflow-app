import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { startSync, waitSync, watchProject } from "@/utils/share/client";

// 全量对账在后台进行，进度用 status 查询；wait 为 true 时等结束再返回。浏览器每 30 秒调一次，顺带续期目录监视（服务端写的文件即时推送）。
export default Router().post("/", validateFields({ directory: z.string().max(4096), from: z.string().max(64).optional(), wait: z.boolean().optional() }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const directory = await u.workspace.resolveWorkspace(req, req.body.directory);
  const progress = startSync(directory, req.body.from);
  watchProject(directory);
  res.json(success(req.body.wait ? await waitSync(directory) : progress));
});
