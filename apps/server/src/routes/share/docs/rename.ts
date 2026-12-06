import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { renameDoc } from "@/utils/share/host";

export default Router().post("/", validateFields({ token: z.string().max(64), from: z.string().max(4096), to: z.string().max(4096) }), async (req, res) => {
  await renameDoc(req.body.token, req.body.from, req.body.to);
  res.json(success(null));
});
