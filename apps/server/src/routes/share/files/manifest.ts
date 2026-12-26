import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { assertKey, fileManifest, fileManifestWithTrash } from "@/utils/share/host";

export default Router().get("/", async (req, res) => {
  assertKey(req);
  if (req.query.withTrash === "1") {
    res.set({ "Cache-Control": "no-store", "x-toonflow-share-trash": "1" }).json(success(await fileManifestWithTrash(req.query.projectId)));
    return;
  }
  res.set("Cache-Control", "no-store").json(success(await fileManifest(req.query.projectId)));
});
