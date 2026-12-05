import u from "@/utils";
import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { existingSubProxyProvider, readSubProxyStatus } from "@/utils/subProxy";

const router = Router();

// 本机订阅代理的检测结果（Claude Code、Gemini CLI、Codex、Antigravity 是否安装与登录），以及是否已有对应供应商。
export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) return res.json(success({ running: false, provider: null }));
  res.json(success({ ...(await readSubProxyStatus()), provider: existingSubProxyProvider() }));
});
