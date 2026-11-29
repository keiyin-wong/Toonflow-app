import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({ directory: z.string().min(1).max(500), device: z.enum(["cuda", "cpu"]) }), (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.json(success(u.vocalSeparation.startInstall(req.body.directory, req.body.device)));
});
