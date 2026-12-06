import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { assertKey, join } from "@/utils/share/host";

export default Router().post("/", validateFields({ projectId: z.string().max(64), name: z.string().max(40), color: z.string().max(16) }), async (req, res) => {
  assertKey(req);
  res.set("Cache-Control", "no-store").json(success(await join(req.body.projectId, req.body.name, req.body.color)));
});
