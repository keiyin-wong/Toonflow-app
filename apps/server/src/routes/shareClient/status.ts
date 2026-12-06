import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";
import { syncStatus } from "@/utils/share/client";

export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const directory = await u.workspace.resolveWorkspace(req, String(req.query.directory ?? ""));
  res.set("Cache-Control", "no-store").json(success(syncStatus(directory)));
});
