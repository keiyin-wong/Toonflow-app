import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().min(1).max(4096).regex(/\.blend$/i) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { path } = await u.workspaceFile.resolveWorkspaceFile(req, req.body.directory, req.body.path);
  await u.blender.openDesktop(req, path);
  res.json(success());
});
