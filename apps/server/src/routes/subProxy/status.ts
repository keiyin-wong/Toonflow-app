import u from "@/utils";
import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { existingSubProxyProvider, readSubProxyStatus, subProxyUrl } from "@/utils/subProxy";

const router = Router();

// 本机订阅代理的检测结果（Claude Code、Gemini CLI、Codex、Antigravity 是否安装与登录），以及是否已有对应供应商。
export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  if (u.multiTenant.isEnabled()) return res.json(success({ running: false, provider: null }));
  if (req.query.quota === "1") {
    res.set("Cache-Control", "no-store");
    try {
      const response = await fetch(`${subProxyUrl}/quota`, { signal: AbortSignal.timeout(30000), redirect: "error" });
      if (response.ok) {
        const quota = await response.json() as { codex?: unknown; agy?: unknown };
        if (Array.isArray(quota.codex) && Array.isArray(quota.agy)) return res.json(success({ codex: quota.codex, agy: quota.agy }));
      }
    } catch { /* 旧版代理或查询超时，不影响登录状态。 */ }
    return res.json(success({}));
  }
  res.json(success({ ...(await readSubProxyStatus()), provider: existingSubProxyProvider() }));
});
