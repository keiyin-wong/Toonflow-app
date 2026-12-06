import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { assertKey, removeProject } from "@/utils/share/host";

export default Router().post("/", validateFields({ id: z.string().max(64) }), async (req, res) => {
  assertKey(req);
  await removeProject(req.body.id);
  res.json(success(null, "共享项目已删除"));
});
