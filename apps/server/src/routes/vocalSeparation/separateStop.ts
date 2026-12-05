import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({ id: z.string().min(1).max(64) }), (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.json(success(u.vocalSeparation.cancelSeparateJob(req.body.id)));
});
