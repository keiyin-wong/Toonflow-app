import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", (req, res) => {
  u.mcpControl.assertAppRequest(req);
  u.blender.startInstall();
  res.json(success());
});
