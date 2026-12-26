import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { assertKey, trashFiles } from "@/utils/share/host";

export default Router().post("/", validateFields({
  projectId: z.string().max(128).optional(),
  token: z.string().max(64).optional(),
  paths: z.array(z.string().max(4096)).max(5000).optional(),
  prefixes: z.array(z.string().max(4096)).max(1000).optional(),
  reason: z.string().min(1).max(64).default("delete"),
  actionId: z.string().max(128).optional(),
  actor: z.string().max(80).optional(),
}), async (req, res) => {
  assertKey(req);
  res.json(success(await trashFiles(req.body.projectId, {
    token: req.body.token,
    paths: req.body.paths,
    prefixes: req.body.prefixes,
    reason: req.body.reason || "delete",
    actionId: req.body.actionId,
    actor: req.body.actor,
  })));
});
