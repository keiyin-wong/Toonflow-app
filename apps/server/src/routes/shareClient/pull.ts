import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { pullFiles } from "@/utils/share/client";

// 下载共享服务器上的指定文件；本机已有相同内容的跳过。
export default Router().post("/", validateFields({ directory: z.string().max(4096), paths: z.array(z.string().max(4096)).max(5000) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const directory = await u.workspace.resolveWorkspace(req, req.body.directory);
  res.json(success(await pullFiles(directory, req.body.paths)));
});
