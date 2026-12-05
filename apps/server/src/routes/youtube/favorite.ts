import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

// 收藏（on 为 true）或取消收藏一首；只记信息，不下载。
export default Router().post("/", validateFields({
  id: z.string().min(1).max(32),
  title: z.string().max(500).default(""),
  channel: z.string().max(200).default(""),
  duration: z.number().min(0).default(0),
  on: z.boolean(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { id, title, channel, duration, on } = req.body as { id: string; title?: string; channel?: string; duration?: number; on: boolean };
  await u.youtube.setFavorite({ id: String(id), title: String(title ?? ""), channel: String(channel ?? ""), duration: Number(duration) || 0 }, on === true);
  res.json(success(null));
});
