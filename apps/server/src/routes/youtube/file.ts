import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";

// 音频库里一首的 MP3（id 是视频 ID），网页取回后导入工作区，也用来在「已下载」里试听。
export default Router().get("/", validateFields({ id: z.string().min(1).max(32) }, "query"), (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store").type("audio/mpeg").sendFile(u.youtube.libraryPath(String(req.query.id)));
});
