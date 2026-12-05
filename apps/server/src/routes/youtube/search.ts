import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { t } from "@/lib/i18n";
import u from "@/utils";

// 剪辑面板的 YouTube 标签：搜索视频，按页加载（首次使用会先下载 yt-dlp）。多租户模式下不在服务器上运行 yt-dlp。
export default Router().post("/", validateFields({ keyword: z.string().trim().min(1).max(200), page: z.number().int().min(1).max(25).optional() }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) throw Object.assign(new Error(t`多租户模式下不能使用 YouTube 下载`), { status: 403 });
  res.set("Cache-Control", "no-store").json(success(await u.youtube.search(String(req.body.keyword), Number(req.body.page) || 1)));
});
