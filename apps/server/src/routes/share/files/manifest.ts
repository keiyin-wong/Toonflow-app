import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { assertKey, fileManifest } from "@/utils/share/host";

export default Router().get("/", async (req, res) => {
  assertKey(req);
  res.set("Cache-Control", "no-store").json(success(await fileManifest(req.query.projectId)));
});
