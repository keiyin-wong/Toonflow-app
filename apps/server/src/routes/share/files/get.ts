import { Router } from "express";
import { assertKey, filePath, streamFile } from "@/utils/share/host";

export default Router().get("/", async (req, res) => {
  assertKey(req);
  const { target, info } = await filePath(req.query.projectId, req.query.path);
  res.set("X-Toonflow-File-Hash", info.hash);
  await streamFile(target, res);
});
