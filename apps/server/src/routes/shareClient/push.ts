import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { pushFiles } from "@/utils/share/client";

// 文档里刚出现的文件路径：本机有就立即上传到共享服务器。
export default Router().post("/", validateFields({ directory: z.string().max(4096), paths: z.array(z.string().max(4096)).max(5000), from: z.string().max(64).optional() }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const directory = await u.workspace.resolveWorkspace(req, req.body.directory);
  res.json(success(await pushFiles(directory, req.body.paths, req.body.from)));
});
