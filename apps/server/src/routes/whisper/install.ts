import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({ model: z.string().min(1).max(64) }), (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.json(success(u.whisper.startInstall(req.body.model)));
});
