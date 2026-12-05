import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { t } from "@/lib/i18n";
import u from "@/utils";

// 试听：返回音频直链，浏览器直接播放。
export default Router().post("/", validateFields({ id: z.string().min(1).max(32) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) throw Object.assign(new Error(t`多租户模式下不能使用 YouTube 下载`), { status: 403 });
  res.set("Cache-Control", "no-store").json(success({ url: await u.youtube.previewUrl(String(req.body.id)) }));
});
