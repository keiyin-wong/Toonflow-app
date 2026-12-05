import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

// 音频库：下载过的 MP3，各项目共用。
export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store").json(success(await u.youtube.listLibrary()));
});
