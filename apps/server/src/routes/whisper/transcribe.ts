import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

const fields = {
  directory: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096),
  model: z.string().min(1).max(64).optional(),
  language: z.string().min(2).max(8).optional(),
};

export default Router().post("/", validateFields(fields), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { directory, path } = await u.workspaceFile.resolveWorkspaceFile(req, req.body.directory, req.body.path);
  res.json(success(u.whisper.startTranscribe({ cwd: directory, file: path, model: req.body.model, language: req.body.language })));
});
