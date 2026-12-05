import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { t } from "@/lib/i18n";
import u from "@/utils";

// 开始把视频的音频下载成 MP3，返回任务；进度用 job 查询，完成后用 file 取文件。
export default Router().post("/", validateFields({ id: z.string().min(1).max(32) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) throw Object.assign(new Error(t`多租户模式下不能使用 YouTube 下载`), { status: 403 });
  res.json(success(await u.youtube.startDownload(String(req.body.id))));
});
