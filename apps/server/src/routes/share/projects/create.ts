import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { assertKey, createProject } from "@/utils/share/host";

export default Router().post("/", validateFields({ name: z.string().max(80), docs: z.record(z.string(), z.record(z.string(), z.string())).optional() }), async (req, res) => {
  assertKey(req);
  res.json(success(await createProject(req.body.name, req.body.docs ?? {})));
});
