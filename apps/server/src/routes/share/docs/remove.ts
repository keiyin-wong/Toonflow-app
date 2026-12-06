import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { removeDoc } from "@/utils/share/host";

export default Router().post("/", validateFields({ token: z.string().max(64), doc: z.string().max(4096) }), async (req, res) => {
  await removeDoc(req.body.token, req.body.doc);
  res.json(success(null));
});
