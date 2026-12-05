import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";

// 已完成任务的 MP3，网页取回后导入工作区。
export default Router().get("/", validateFields({ id: z.string().min(1).max(64) }, "query"), (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const id = String(req.query.id);
  res.set("Cache-Control", "no-store").type("audio/mpeg").sendFile(u.youtube.jobFile(id), error => {
    if (!error) u.youtube.releaseJob(id);
  });
});
