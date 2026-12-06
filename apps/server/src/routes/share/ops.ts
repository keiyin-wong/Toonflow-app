import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { applyOps } from "@/utils/share/host";

export default Router().post("/", validateFields({
  token: z.string().max(64), doc: z.string().max(4096), seq: z.number().int().min(0),
  ops: z.array(z.object({ k: z.string().max(4096), v: z.string().nullable() })).max(100000),
}), async (req, res) => {
  res.json(success({ n: await applyOps(req.body.token, req.body.doc, req.body.ops, req.body.seq) }));
});
