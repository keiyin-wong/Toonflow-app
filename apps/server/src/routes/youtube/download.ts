import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { t } from "@/lib/i18n";
import u from "@/utils";

// 开始把视频的音频下载成 MP3 存进音频库，返回任务；进度用 job 查询，完成后用 file 取文件。
export default Router().post("/", validateFields({
  id: z.string().min(1).max(32),
  title: z.string().max(500).default(""),
  channel: z.string().max(200).default(""),
  duration: z.number().min(0).default(0),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) throw Object.assign(new Error(t`多租户模式下不能使用 YouTube 下载`), { status: 403 });
  const { id, title, channel, duration } = req.body as { id: string; title?: string; channel?: string; duration?: number };
  res.json(success(await u.youtube.startDownload({ id: String(id), title: String(title ?? ""), channel: String(channel ?? ""), duration: Number(duration) || 0 })));
});
