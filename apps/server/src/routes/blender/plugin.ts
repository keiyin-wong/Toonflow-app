import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

// GET 查询 MCP for Blender 是否装好，POST 开始一键安装（后台进行，再 GET 查进度）。
const router = Router();
router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store").json(success(await u.blender.pluginStatus()));
});
router.post("/", (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (!u.workspace.isLocalWorkspaceRequest(req)) throw Object.assign(new Error("只能在运行 Toonflow 的电脑上安装 Blender 插件"), { status: 403 });
  u.blender.startPluginInstall();
  res.json(success());
});
export default router;
