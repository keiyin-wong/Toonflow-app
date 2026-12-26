import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { assertKey, restoreTrash } from "@/utils/share/host";

export default Router().post("/", validateFields({
  projectId: z.string().min(1).max(128),
  trashIds: z.array(z.string().min(1).max(128)).max(5000).optional(),
  paths: z.array(z.string().max(4096)).max(5000).optional(),
  actionId: z.string().min(1).max(128).optional(),
  since: z.number().finite().optional(),
  actor: z.string().max(80).optional(),
}), async (req, res) => {
  assertKey(req);
  res.json(success(await restoreTrash(req.body.projectId, {
    trashIds: req.body.trashIds,
    paths: req.body.paths,
    actionId: req.body.actionId,
    since: req.body.since,
    actor: req.body.actor,
  })));
});
