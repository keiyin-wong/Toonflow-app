import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

// 从音频库删掉一首；已导入项目的那份不受影响。
export default Router().post("/", validateFields({ id: z.string().min(1).max(32) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.youtube.removeFromLibrary(String(req.body.id));
  res.json(success(null));
});
