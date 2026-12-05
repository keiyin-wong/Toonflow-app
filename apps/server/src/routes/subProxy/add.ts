import u from "@/utils";
import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { addSubProxyProvider } from "@/utils/subProxy";
import { t } from "@/lib/i18n";

const router = Router();

// 把本机订阅里登录好的模型加成「本机订阅」供应商；`auto` 为首次启动自动添加（只做一次）。
export default router.post("/", validateFields({ auto: z.boolean().optional() }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) throw Object.assign(new Error(t`多租户模式下不能添加本机订阅`), { status: 403 });
  res.json(success(await addSubProxyProvider(req.body.auto === true)));
});
