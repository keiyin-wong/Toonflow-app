import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { cleanupTrashedLocalFiles } from "@/utils/share/client";

// 收到服务器 fileTrashed 后清理本地未引用且未改动的冗余副本。
export default Router().post("/", validateFields({
  directory: z.string().max(4096),
  items: z.array(z.strictObject({ path: z.string().max(4096), hash: z.string().max(128).optional() })).max(5000),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const directory = await u.workspace.resolveWorkspace(req, req.body.directory);
  res.json(success(await cleanupTrashedLocalFiles(directory, req.body.items)));
});
