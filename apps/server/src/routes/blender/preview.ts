import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";

// 用本机 Blender 在后台渲染场景的摄像机画面，返回 JPEG。
export default Router().post("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().min(1).max(4096).regex(/\.blend$/i), limit: z.number().int().min(128).max(3840).optional() }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { path } = await u.workspaceFile.resolveWorkspaceFile(req, req.body.directory, req.body.path);
  res.set("Cache-Control", "no-store").type("image/jpeg").send(await u.blender.renderPreview(path, req.body.limit));
});
